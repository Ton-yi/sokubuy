import type { PublicDnsResolver } from '../tweet-ai-autofill/scraper.ts';
import { normalizePlatformAiSettings, resolvePlatformFeatureConfig } from '../tweet-ai-autofill/providers.ts';
import { createCatalogWaterfall, type CatalogCandidateImage, type CatalogSourceTier } from './sources.ts';
import { verifyCandidatesWithGeminiVision, type VisionJudgeResult } from './vision.ts';

const MAX_BODY_BYTES = 128 * 1024;
const TOTAL_BUDGET_MS = 52_000;
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

type RpcOutcome = { data: unknown; error: { code?: string; message?: string } | null };

export type CatalogFinderSupabaseLike = {
  auth: {
    getUser(jwt: string): PromiseLike<{
      data: { user?: { id?: string; is_anonymous?: boolean } | null } | null;
      error: unknown;
    }>;
  };
  rpc(fn: string, params?: Record<string, unknown>): PromiseLike<RpcOutcome>;
};

export type CatalogFinderEnvLike = { get(name: string): string | undefined };

export type BoothCatalogFinderHandlerDeps = {
  service: Pick<CatalogFinderSupabaseLike, 'rpc'> | null;
  caller: (jwt: string) => CatalogFinderSupabaseLike;
  env?: CatalogFinderEnvLike;
  fetchImpl?: typeof fetch;
  resolveDns?: PublicDnsResolver;
};

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS_HEADERS });

async function safeRpc(
  client: Pick<CatalogFinderSupabaseLike, 'rpc'>,
  fn: string,
  params?: Record<string, unknown>,
): Promise<RpcOutcome> {
  try {
    return await client.rpc(fn, params);
  } catch (err) {
    return { data: null, error: { code: 'RPC_THROW', message: err instanceof Error ? err.message : 'RPC failed' } };
  }
}

// The refund RPC is idempotent. A dropped acknowledgement may already have released this reservation.
async function refundReservation(service: Pick<CatalogFinderSupabaseLike, 'rpc'>, id: string): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { data, error } = await safeRpc(service, 'tweet_ai_refund_quota', { p_reservation_id: id });
    if (!error && isRecord(data) && data.reservationId === id && data.status === 'refunded') return true;
    if (error?.code === '23514' || error?.code === '42501') break;
  }
  return false;
}

const refundUnconfirmed = () => reply({
  error: 'quota_refund_unconfirmed', message: 'Unable to confirm the release of the reserved AI quota.',
}, 503);

async function readJsonCapped(request: Request): Promise<Record<string, unknown>> {
  const rawLen = request.headers.get('content-length');
  if (rawLen !== null) {
    const len = Number(rawLen);
    if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
      throw new HttpError(413, 'payload_too_large', 'Request payload too large.');
    }
  }
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, 'invalid_request', 'Missing request body.');
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new HttpError(413, 'payload_too_large', 'Request payload too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder().decode(combined)); }
  catch { throw new HttpError(400, 'invalid_json', 'Malformed JSON body.'); }
  if (!isRecord(parsed)) throw new HttpError(400, 'invalid_request', 'Request body must be a JSON object.');
  return parsed;
}

function cleanStr(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/[\u0000-\u001f\u007f]/gu, ' ').trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

function noResultReason(locale: string): string {
  if (locale === 'ja') return '公開されているお品書き画像が見つかりませんでした。スペースURLまたはイベント検索キーワードを追加すると精度が上がります。';
  if (locale === 'en') return 'No public catalog image was found. Adding a booth URL or event search aliases may help.';
  return '暂未找到公开的品书图，可补充摊位链接或活动搜索关键词后重试。';
}

export function createBoothCatalogFinderHandler({
  service,
  caller,
  env = { get: () => undefined },
  fetchImpl = globalThis.fetch,
  resolveDns,
}: BoothCatalogFinderHandlerDeps) {
  return async function handle(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (request.method !== 'POST') return reply({ error: 'method_not_allowed', message: 'Use POST.' }, 405);

    let reservationId: string | null = null;
    try {
      if (!service) throw new HttpError(503, 'unavailable', 'Catalog finder service is unavailable.');

      const authHeader = request.headers.get('authorization') ?? '';
      const jwt = /^Bearer\s+(\S+)$/i.exec(authHeader)?.[1];
      if (!jwt) throw new HttpError(401, 'unauthorized', 'Authentication required.');

      const callerClient = caller(jwt);
      const { data: userData, error: userErr } = await callerClient.auth.getUser(jwt);
      const user = userData?.user;
      if (userErr || !user?.id || user.is_anonymous === true) {
        throw new HttpError(401, 'unauthorized', 'A signed-in non-anonymous account is required.');
      }

      const body = await readJsonCapped(request);
      const teamId = typeof body.teamId === 'string' ? body.teamId.trim() : '';
      const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : '';
      if (!UUID_RE.test(teamId) || !UUID_RE.test(eventId)) {
        throw new HttpError(400, 'invalid_request', 'Valid teamId and eventId are required.');
      }
      const boothCode = cleanStr(body.boothCode, 80);
      if (!boothCode) {
        throw new HttpError(400, 'invalid_request', 'boothCode is required.');
      }
      const boothName = cleanStr(body.boothName, 200);
      const hallName = cleanStr(body.hallName, 120);
      const rawDay = cleanStr(body.eventDay, 16);
      const eventDay = rawDay && ISO_DAY_RE.test(rawDay) ? rawDay : null;
      const boothInfoUrl = cleanStr(body.boothInfoUrl, 1000);
      const existingItems = Array.isArray(body.existingItems)
        ? body.existingItems.map(v => cleanStr(v, 100)).filter((v): v is string => Boolean(v)).slice(0, 10)
        : [];
      const locale = body.locale === 'ja' || body.locale === 'en' ? body.locale : 'zh-CN';

      // 1. Verify caller has event task-management write permission (also rejects suspended accounts)
      const { data: accessData, error: accessErr } = await safeRpc(callerClient, 'booth_catalog_finder_check_access', {
        p_team_id: teamId,
        p_event_id: eventId,
      });
      if (accessErr || !isRecord(accessData) || accessData.canWriteTasks !== true) {
        throw new HttpError(403, 'forbidden', 'Activity manager task-write permission is required.');
      }

      const eventName = cleanStr(accessData.eventName, 200) ?? cleanStr(body.eventName, 200) ?? '';
      const searchKeywords = cleanStr(accessData.searchKeywords, 300);

      // 2. Fail-closed platform AI settings & team AI quota governance
      const { data: settingsData, error: settingsErr } = await safeRpc(service, 'tweet_ai_get_platform_settings');
      if (settingsErr || !isRecord(settingsData)) {
        throw new HttpError(503, 'unavailable', 'Platform AI settings are unavailable.');
      }
      const platformSettings = normalizePlatformAiSettings(settingsData);
      const visionConfig = resolvePlatformFeatureConfig('catalog_finder_vision', env, platformSettings);
      const groundingConfig = resolvePlatformFeatureConfig('catalog_finder_grounding', env, platformSettings);
      if (!visionConfig.enabled) {
        throw new HttpError(403, 'model_disabled', 'Catalog finder vision model is disabled in platform AI settings.');
      }

      const visionRoutes = visionConfig.routes;
      if (visionRoutes.length === 0) {
        throw new HttpError(503, 'misconfigured', 'Catalog finder vision API route is not configured.');
      }

      const { data: ctxData, error: ctxErr } = await safeRpc(service, 'tweet_ai_resolve_context', {
        p_actor_kind: 'member',
        p_actor_user_id: user.id,
        p_team_id: teamId,
        p_event_id: eventId,
        p_portal_token: null,
      });
      if (ctxErr || !isRecord(ctxData)) {
        throw new HttpError(503, 'unavailable', 'Team AI governance context is unavailable.');
      }
      const allowedModels = Array.isArray(ctxData.allowedModels)
        ? ctxData.allowedModels.filter((m): m is string => typeof m === 'string')
        : [];
      if (ctxData.canUseAi !== true || ctxData.allowVision !== true || !allowedModels.includes(visionConfig.modelId)) {
        throw new HttpError(403, 'policy_disabled', 'AI vision is disabled by team or platform policy.');
      }

      const groundingAllowed = groundingConfig.enabled
        && allowedModels.includes(groundingConfig.modelId)
        && groundingConfig.routes.length > 0;
      const budgetSignal = AbortSignal.any([request.signal, AbortSignal.timeout(TOTAL_BUDGET_MS)]);
      const queryCtx = { eventName, searchKeywords, eventDay, hallName, boothCode, boothName, boothInfoUrl, existingItems };
      const waterfall = createCatalogWaterfall(queryCtx, {
        env, fetchImpl, resolveDns, signal: budgetSignal,
        allowDirectGrounding: groundingAllowed,
        groundingModel: groundingAllowed ? groundingConfig.routes[0]?.model : undefined,
      });
      if (!waterfall.hasSearchSource) {
        throw new HttpError(503, 'search_unavailable', 'No search source is configured. Provide a direct catalog link.');
      }

      request.signal.throwIfAborted();
      const { data: resv, error: resvErr } = await safeRpc(service, 'tweet_ai_reserve_quota', {
        p_actor_kind: 'member',
        p_actor_user_id: user.id,
        p_team_id: teamId,
        p_event_id: eventId,
        p_portal_token: null,
        p_model_id: visionConfig.modelId,
        p_include_vision: true,
      });
      if (resvErr) {
        if (resvErr.code === '23514' && resvErr.message === 'Member hourly AI rate limit exceeded.') {
          throw new HttpError(429, 'rate_limited', 'Member hourly AI rate limit exceeded.');
        }
        if (resvErr.code === '23514') throw new HttpError(429, 'quota_exceeded', 'Team AI quota exceeded.');
        if (resvErr.code === '42501') throw new HttpError(403, 'policy_disabled', 'AI vision is disabled by policy.');
        throw new HttpError(503, 'unavailable', 'Unable to reserve team AI quota.');
      }
      if (!isRecord(resv) || typeof resv.reservationId !== 'string') {
        throw new HttpError(503, 'unavailable', 'Invalid quota reservation response.');
      }
      reservationId = resv.reservationId;

      // 3. Execute staged 4-tier retrieval + Gemini Vision verification waterfall under total server budget
      const finalizeQuotaOrThrow = async (): Promise<unknown> => {
        const fin = await safeRpc(service, 'tweet_ai_finalize_quota', { p_reservation_id: reservationId });
        if (fin.error || !isRecord(fin.data) || fin.data.reservationId !== reservationId || fin.data.status !== 'committed') {
          throw new HttpError(503, 'unavailable', 'Unable to finalize AI quota accounting.');
        }
        reservationId = null;
        return fin.data;
      };

      let matchedVerdict: VisionJudgeResult | null = null;
      let matchedCandidates: CatalogCandidateImage[] = [];
      let rejectedVerdict: VisionJudgeResult | null = null;
      let visionCallCount = 0;

      while (!budgetSignal.aborted) {
        const stage = await waterfall.nextBatch();
        if (!stage) break;
        if (stage.candidates.length === 0) continue;

        let verdict: VisionJudgeResult;
        try {
          verdict = await verifyCandidatesWithGeminiVision(
            queryCtx,
            stage.candidates,
            locale,
            visionRoutes,
            fetchImpl,
            budgetSignal,
            visionConfig.modelId,
          );
        } catch (visionErr) {
          // If an earlier stage already completed Vision, preserve its verdict and finalize quota cleanly.
          if (visionCallCount > 0) break;
          throw visionErr;
        }
        visionCallCount += 1;

        if (verdict.selectedIndices.length > 0 && verdict.confidence !== 'none') {
          matchedVerdict = verdict;
          matchedCandidates = stage.candidates;
          break;
        }
        if (!rejectedVerdict || (!rejectedVerdict.editionMismatch && verdict.editionMismatch)) {
          rejectedVerdict = verdict;
        }
        if (stage.isExplicitDirectLink && verdict.editionMismatch) {
          break;
        }
      }

      request.signal.throwIfAborted();
      const state = waterfall.getState();

      if (!matchedVerdict) {
        if (visionCallCount === 0 && !state.usedGrounding) {
          if (state.groundingFailed) throw new HttpError(502, 'grounding_unavailable', 'Search grounding upstream failed.');
          if (state.xSearchFailed) throw new HttpError(502, 'search_unavailable', 'X search upstream failed.');
          if (budgetSignal.aborted) throw new HttpError(504, 'search_timeout', 'Search timed out.');
        }
        let quotaPayload: unknown = null;
        if (visionCallCount > 0 || state.usedGrounding) {
          quotaPayload = await finalizeQuotaOrThrow();
        } else {
          if (!await refundReservation(service, reservationId)) return refundUnconfirmed();
          reservationId = null;
        }
        return reply({
          confidence: 'none',
          boothCodeVerified: false,
          circleVerified: false,
          effectiveSearchTerms: waterfall.effectiveSearchTerms,
          reason: rejectedVerdict?.reason || noResultReason(locale),
          sourceUrl: null,
          sourceTier: 'none',
          detectedEventLabel: rejectedVerdict?.detectedEventLabel ?? null,
          editionMismatch: rejectedVerdict?.editionMismatch ?? false,
          images: [],
          searchedTiers: state.searchedTiers,
          quota: quotaPayload,
        });
      }

      const quotaPayload = await finalizeQuotaOrThrow();

      const selectedImages = matchedVerdict.selectedIndices
        .map(idx => matchedCandidates[idx])
        .filter((img): img is NonNullable<typeof img> => Boolean(img))
        .slice(0, 3)
        .map((img, i) => ({
          index: i,
          sourceUrl: img.sourceUrl,
          mimeType: img.mimeType,
          byteSize: img.byteSize,
          dataBase64: img.dataBase64,
        }));

      const primaryTier: CatalogSourceTier | 'none' = matchedVerdict.selectedIndices.length > 0
        ? (matchedCandidates[matchedVerdict.selectedIndices[0]!]?.sourceTier ?? 'none')
        : 'none';

      return reply({
        confidence: selectedImages.length > 0 ? matchedVerdict.confidence : 'none',
        boothCodeVerified: matchedVerdict.boothCodeVerified,
        circleVerified: matchedVerdict.circleVerified,
        effectiveSearchTerms: waterfall.effectiveSearchTerms,
        reason: matchedVerdict.reason || noResultReason(locale),
        sourceUrl: selectedImages.length > 0 ? matchedVerdict.sourceUrl : null,
        sourceTier: selectedImages.length > 0 ? primaryTier : 'none',
        detectedEventLabel: matchedVerdict.detectedEventLabel,
        editionMismatch: matchedVerdict.editionMismatch,
        images: selectedImages,
        searchedTiers: state.searchedTiers,
        quota: quotaPayload,
      });
    } catch (err) {
      if (reservationId && service && !await refundReservation(service, reservationId)) return refundUnconfirmed();
      if (request.signal.aborted) return reply({ error: 'request_aborted', message: 'Request was cancelled.' }, 499);
      if (err instanceof HttpError) {
        return reply({ error: err.code, message: err.message }, err.status);
      }
      const message = err instanceof Error ? err.message : 'Unexpected catalog finder failure.';
      return reply({ error: 'catalog_finder_failed', message }, 502);
    }
  };
}
