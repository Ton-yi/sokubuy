import {
  fetchTweetImagesSafe,
  parseStrictTweetUrl,
  scrapeTweetWithFallback,
  sniffStrictCatalogImageMime,
} from '../tweet-ai-autofill/scraper.ts';
import {
  buildGeminiThinkingConfig,
  encodeGeminiModelPath,
  normalizePlatformAiSettings,
  resolveTweetAiProviderRoutes,
  type TweetAiProviderEnv,
} from '../tweet-ai-autofill/providers.ts';
import { SOKUBUY_KNOWLEDGE_PROMPT, VALID_COPILOT_ROUTES, type CopilotNavRoute } from './knowledge.ts';

const MAX_BODY_BYTES = 18 * 1024 * 1024;
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_IMAGE_BYTES = 12 * 1024 * 1024;
const TOTAL_BUDGET_MS = 52_000;
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VALID_PRIORITIES = new Set(['must', 'high', 'normal', 'low', 'casual']);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

type RpcOutcome = { data: unknown; error: { code?: string; message?: string } | null };

export type CopilotSupabaseLike = {
  auth: {
    getUser(jwt: string): PromiseLike<{
      data: { user?: { id?: string; is_anonymous?: boolean } | null } | null;
      error: unknown;
    }>;
  };
  rpc(fn: string, params?: Record<string, unknown>): PromiseLike<RpcOutcome>;
};

export type SokubuyCopilotHandlerDeps = {
  service: Pick<CopilotSupabaseLike, 'rpc'> | null;
  caller: (jwt: string) => CopilotSupabaseLike;
  env?: TweetAiProviderEnv;
  fetchImpl?: typeof fetch;
};

type InlineImage = { mimeType: 'image/jpeg' | 'image/png' | 'image/webp'; dataBase64: string; sourceUrl?: string };

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS_HEADERS });

async function safeRpc(client: Pick<CopilotSupabaseLike, 'rpc'>, fn: string, params?: Record<string, unknown>): Promise<RpcOutcome> {
  try { return await client.rpc(fn, params); }
  catch (err) { return { data: null, error: { code: 'RPC_THROW', message: err instanceof Error ? err.message : 'RPC failed' } }; }
}

async function readJsonCapped(request: Request): Promise<Record<string, unknown>> {
  const rawLen = request.headers.get('content-length');
  if (rawLen !== null && Number.isFinite(Number(rawLen)) && Number(rawLen) > MAX_BODY_BYTES) {
    throw new HttpError(413, 'payload_too_large', 'Request payload exceeds 18 MiB limit.');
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
        throw new HttpError(413, 'payload_too_large', 'Request payload exceeds 18 MiB limit.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { combined.set(c, offset); offset += c.byteLength; }
  let parsed: unknown;
  try { parsed = JSON.parse(new TextDecoder().decode(combined)); }
  catch { throw new HttpError(400, 'invalid_json', 'Malformed JSON body.'); }
  if (!isRecord(parsed)) throw new HttpError(400, 'invalid_request', 'Request body must be a JSON object.');
  return parsed;
}

function decodeBase64Bytes(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}

function validateInputImages(raw: unknown): { images: InlineImage[]; totalBytes: number } {
  if (!Array.isArray(raw)) return { images: [], totalBytes: 0 };
  const out: InlineImage[] = [];
  let totalBytes = 0;
  for (const item of raw.slice(0, MAX_IMAGES)) {
    if (!isRecord(item) || typeof item.mimeType !== 'string' || typeof item.dataBase64 !== 'string') {
      throw new HttpError(400, 'invalid_request', 'Invalid image entry.');
    }
    const mimeType = item.mimeType.trim().toLowerCase();
    if (!ALLOWED_MIMES.has(mimeType)) throw new HttpError(415, 'unsupported_media_type', 'Only JPEG, PNG, and WebP images are supported.');
    const dataBase64 = item.dataBase64.replace(/\s+/g, '');
    if (!dataBase64 || dataBase64.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 16) {
      throw new HttpError(413, 'image_too_large', 'Attached image exceeds 4 MiB limit.');
    }
    const bytes = decodeBase64Bytes(dataBase64);
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new HttpError(400, 'invalid_request', 'Malformed base64 image.');
    }
    const sniffed = sniffStrictCatalogImageMime(bytes);
    if (!sniffed) throw new HttpError(415, 'unsupported_media_type', 'Unrecognized image signature.');
    if (totalBytes + bytes.byteLength > MAX_TOTAL_IMAGE_BYTES) {
      throw new HttpError(413, 'payload_too_large', 'Combined attached images exceed 12 MiB limit.');
    }
    totalBytes += bytes.byteLength;
    out.push({ mimeType: sniffed, dataBase64 });
  }
  return { images: out, totalBytes };
}

function sanitizeHttpUrl(raw: unknown): string | null {
  const cleaned = cleanText(raw, 1000);
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function cleanText(v: unknown, maxLen: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ').trim().slice(0, maxLen);
}

const COPILOT_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    reply: { type: 'STRING' },
    navActions: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          label: { type: 'STRING' },
          route: { type: 'STRING', enum: [...VALID_COPILOT_ROUTES] },
          teamId: { type: 'STRING' },
          eventId: { type: 'STRING' },
        },
        required: ['label', 'route'],
      },
    },
    proposal: {
      type: 'OBJECT',
      nullable: true,
      properties: {
        kind: { type: 'STRING', enum: ['task_batch_proposal'] },
        teamId: { type: 'STRING' },
        eventId: { type: 'STRING' },
        eventName: { type: 'STRING' },
        eventDay: { type: 'STRING' },
        hallName: { type: 'STRING' },
        boothCode: { type: 'STRING' },
        boothName: { type: 'STRING' },
        boothInfoUrl: { type: 'STRING' },
        customerName: { type: 'STRING' },
        priority: { type: 'STRING', enum: ['must', 'high', 'normal', 'low', 'casual'] },
        orderNote: { type: 'STRING' },
        items: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              itemName: { type: 'STRING' },
              quantity: { type: 'INTEGER' },
              unitPriceMinor: { type: 'INTEGER', nullable: true },
              maxUnitPriceMinor: { type: 'INTEGER', nullable: true },
              imageIndex: { type: 'INTEGER', nullable: true },
              cropBox: {
                type: 'OBJECT',
                nullable: true,
                properties: {
                  x: { type: 'NUMBER' },
                  y: { type: 'NUMBER' },
                  width: { type: 'NUMBER' },
                  height: { type: 'NUMBER' },
                },
                required: ['x', 'y', 'width', 'height'],
              },
            },
            required: ['itemName', 'quantity'],
          },
        },
      },
      required: ['kind', 'items'],
    },
  },
  required: ['reply', 'navActions'],
};

function sanitizeCropBox(raw: unknown): { x: number; y: number; width: number; height: number } | null {
  if (!isRecord(raw)) return null;
  const x = Number(raw.x), y = Number(raw.y), w = Number(raw.width), h = Number(raw.height);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  if (x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1.001 || y + h > 1.001) return null;
  return {
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
    width: Math.max(0.01, Math.min(1 - Math.max(0, x), w)),
    height: Math.max(0.01, Math.min(1 - Math.max(0, y), h)),
  };
}

function sanitizeCopilotResponse(
  rawText: string,
  authorizedEventMap: ReadonlyMap<string, { teamId: string; name: string; canManage: boolean }>,
  imageCount: number,
  scrapedTweetUrl: string | null,
) {
  const cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const parsed = JSON.parse(cleaned);
  if (!isRecord(parsed)) throw new Error('Malformed Copilot JSON output.');

  const replyText = cleanText(parsed.reply, 8000);
  if (!replyText) throw new Error('Empty Copilot reply.');

  const navActions: Array<{ label: string; route: CopilotNavRoute; teamId?: string; eventId?: string }> = [];
  if (Array.isArray(parsed.navActions)) {
    for (const item of parsed.navActions.slice(0, 4)) {
      if (!isRecord(item) || typeof item.label !== 'string' || typeof item.route !== 'string') continue;
      const route = item.route.trim() as CopilotNavRoute;
      if (!VALID_COPILOT_ROUTES.has(route)) continue;
      const label = cleanText(item.label, 48);
      if (!label) continue;
      const eventId = typeof item.eventId === 'string' && authorizedEventMap.has(item.eventId) ? item.eventId : undefined;
      const teamId = eventId
        ? authorizedEventMap.get(eventId)!.teamId
        : (typeof item.teamId === 'string' && UUID_RE.test(item.teamId) ? item.teamId : undefined);
      navActions.push({ label, route, ...(teamId ? { teamId } : {}), ...(eventId ? { eventId } : {}) });
    }
  }

  let proposal: Record<string, unknown> | null = null;
  if (isRecord(parsed.proposal) && parsed.proposal.kind === 'task_batch_proposal' && Array.isArray(parsed.proposal.items)) {
    const rawItems = parsed.proposal.items
      .filter((it): it is Record<string, unknown> => isRecord(it) && typeof it.itemName === 'string' && it.itemName.trim().length > 0)
      .slice(0, 30)
      .map(it => {
        const qtyRaw = Number(it.quantity);
        const quantity = Number.isInteger(qtyRaw) && qtyRaw >= 1 && qtyRaw <= 999 ? qtyRaw : 1;
        const unitRaw = it.unitPriceMinor === null || it.unitPriceMinor === undefined ? null : Number(it.unitPriceMinor);
        const unitPriceMinor = unitRaw !== null && Number.isInteger(unitRaw) && unitRaw >= 0 && unitRaw <= 10_000_000 ? unitRaw : null;
        const maxRaw = it.maxUnitPriceMinor === null || it.maxUnitPriceMinor === undefined ? null : Number(it.maxUnitPriceMinor);
        const maxUnitPriceMinor = maxRaw !== null && Number.isInteger(maxRaw) && maxRaw >= 0 && maxRaw <= 10_000_000 ? maxRaw : null;
        const idxRaw = it.imageIndex === null || it.imageIndex === undefined ? null : Number(it.imageIndex);
        const imageIndex = idxRaw !== null && Number.isInteger(idxRaw) && idxRaw >= 0 && idxRaw < imageCount ? idxRaw : null;
        const cropBox = imageIndex !== null ? sanitizeCropBox(it.cropBox) : null;
        return {
          itemName: cleanText(it.itemName, 200),
          quantity,
          unitPriceMinor,
          ...(maxUnitPriceMinor !== null ? { maxUnitPriceMinor } : {}),
          ...(imageIndex !== null ? { imageIndex } : {}),
          ...(cropBox ? { cropBox } : {}),
        };
      });

    if (rawItems.length > 0) {
      const candidateEventId = typeof parsed.proposal.eventId === 'string' && authorizedEventMap.has(parsed.proposal.eventId)
        ? parsed.proposal.eventId
        : null;
      const evMeta = candidateEventId ? authorizedEventMap.get(candidateEventId)! : null;
      const rawDay = cleanText(parsed.proposal.eventDay, 16);
      const priorityRaw = cleanText(parsed.proposal.priority, 16);
      const mappedPriority = priorityRaw === 'urgent' ? 'must' : priorityRaw === 'optional' ? 'casual' : priorityRaw;
      proposal = {
        kind: 'task_batch_proposal',
        teamId: evMeta?.teamId ?? null,
        eventId: candidateEventId,
        eventName: evMeta?.name ?? (cleanText(parsed.proposal.eventName, 200) || null),
        canManageEvent: evMeta?.canManage ?? false,
        eventDay: ISO_DAY_RE.test(rawDay) ? rawDay : null,
        hallName: cleanText(parsed.proposal.hallName, 120) || null,
        boothCode: cleanText(parsed.proposal.boothCode, 60) || null,
        boothName: cleanText(parsed.proposal.boothName, 200) || null,
        boothInfoUrl: sanitizeHttpUrl(parsed.proposal.boothInfoUrl) || sanitizeHttpUrl(scrapedTweetUrl) || null,
        customerName: cleanText(parsed.proposal.customerName, 120) || null,
        priority: VALID_PRIORITIES.has(mappedPriority) ? mappedPriority : 'normal',
        orderNote: cleanText(parsed.proposal.orderNote, 500) || null,
        items: rawItems,
      };
    }
  }

  return { reply: replyText, navActions, proposal };
}

export function createSokubuyCopilotHandler({
  service,
  caller,
  env = { get: () => undefined },
  fetchImpl = globalThis.fetch,
}: SokubuyCopilotHandlerDeps) {
  return async function handle(request: Request): Promise<Response> {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (request.method !== 'POST') return reply({ error: 'method_not_allowed', message: 'Use POST.' }, 405);

    let reservationId: string | null = null;
    let shouldFinalize = false;
    try {
      if (!service) throw new HttpError(503, 'unavailable', 'Copilot service is unavailable.');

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
      const message = cleanText(body.message, 8000);
      const { images, totalBytes: initialImageBytes } = validateInputImages(body.images);
      if (!message && images.length === 0) {
        throw new HttpError(400, 'invalid_request', 'Provide a message or at least one image.');
      }
      const activeTeamId = typeof body.activeTeamId === 'string' && UUID_RE.test(body.activeTeamId.trim()) ? body.activeTeamId.trim() : null;
      const activeEventId = typeof body.activeEventId === 'string' && UUID_RE.test(body.activeEventId.trim()) ? body.activeEventId.trim() : null;
      const locale = body.locale === 'ja' || body.locale === 'en' ? body.locale : 'zh-CN';
      const history = Array.isArray(body.history)
        ? body.history
          .filter((m): m is Record<string, unknown> => isRecord(m) && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-10)
          .map(m => ({ role: m.role as 'user' | 'assistant', content: cleanText(m.content, 2000) }))
        : [];

      // 1. Read strictly caller-authorized workspace summary (also enforces non-suspended via member_actor())
      const { data: summaryData, error: summaryErr } = await safeRpc(callerClient, 'ai_copilot_read_workspace_summary', {
        p_team_id: activeTeamId,
        p_event_id: activeEventId,
      });
      if (summaryErr || !isRecord(summaryData)) {
        if (summaryErr?.code === '42501') throw new HttpError(403, 'forbidden', 'Account cannot access Copilot.');
        throw new HttpError(503, 'unavailable', 'Unable to load workspace context.');
      }

      const authorizedEventMap = new Map<string, { teamId: string; name: string; canManage: boolean; status: string }>();
      let teamOpenScope: { teamId: string; eventId: string } | null = null;
      let anyOpenScope: { teamId: string; eventId: string } | null = null;
      let teamAnyScope: { teamId: string; eventId: string } | null = null;
      let anyScope: { teamId: string; eventId: string } | null = null;
      if (Array.isArray(summaryData.events)) {
        for (const ev of summaryData.events) {
          if (!isRecord(ev) || typeof ev.id !== 'string' || typeof ev.teamId !== 'string') continue;
          const status = typeof ev.status === 'string' ? ev.status : '';
          const meta = {
            teamId: ev.teamId,
            name: typeof ev.name === 'string' ? ev.name : '',
            canManage: ev.canManage === true,
            status,
          };
          authorizedEventMap.set(ev.id, meta);
          const isOpen = status === 'active' || status === 'prepared' || status === 'draft';
          const matchesTeam = activeTeamId !== null && ev.teamId === activeTeamId;
          if (!teamOpenScope && matchesTeam && isOpen) teamOpenScope = { teamId: ev.teamId, eventId: ev.id };
          if (!anyOpenScope && isOpen) anyOpenScope = { teamId: ev.teamId, eventId: ev.id };
          if (!teamAnyScope && matchesTeam) teamAnyScope = { teamId: ev.teamId, eventId: ev.id };
          if (!anyScope) anyScope = { teamId: ev.teamId, eventId: ev.id };
        }
      }
      const quotaScope: { teamId: string; eventId: string } | null = (activeEventId && authorizedEventMap.has(activeEventId))
        ? { teamId: authorizedEventMap.get(activeEventId)!.teamId, eventId: activeEventId }
        : (teamOpenScope ?? anyOpenScope ?? teamAnyScope ?? anyScope);

      // Fail closed when caller belongs to zero authorized events so Gemini cannot be called unmetered.
      if (!quotaScope) {
        throw new HttpError(403, 'policy_disabled', 'An authorized event workspace is required to use AI Copilot.');
      }

      // 2. Fail-closed platform AI settings & team quota governance
      const { data: settingsData, error: settingsErr } = await safeRpc(service, 'tweet_ai_get_platform_settings');
      if (settingsErr || !isRecord(settingsData)) {
        throw new HttpError(503, 'unavailable', 'Platform AI settings are unavailable.');
      }
      const platformSettings = normalizePlatformAiSettings(settingsData);
      if (!platformSettings.enabledModels.includes('gemini')) {
        throw new HttpError(403, 'model_disabled', 'Gemini AI is disabled in platform settings.');
      }
      const routes = resolveTweetAiProviderRoutes('gemini', env, { platformSettings });
      if (routes.length === 0) throw new HttpError(503, 'misconfigured', 'No Gemini route configured.');

      // Scrape embedded tweet URL if present in message (under budget, SSRF-safe)
      const budgetSignal = AbortSignal.timeout(TOTAL_BUDGET_MS);
      let scrapedTweetContext = '';
      let scrapedTweetUrl: string | null = null;
      const activeImages: InlineImage[] = [...images];
      const urlMatch = message.match(/https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/[^\s"'<>]+/i);
      if (urlMatch) {
        const parsedTweet = parseStrictTweetUrl(urlMatch[0]);
        if (parsedTweet) {
          const scraped = await scrapeTweetWithFallback(parsedTweet.statusId, {
            fetchImpl,
            xBearerToken: env.get('X_BEARER_TOKEN')?.trim() || undefined,
            timeoutMs: 5_000,
            signal: budgetSignal,
          });
          if (scraped) {
            scrapedTweetUrl = scraped.url || parsedTweet.canonicalUrl;
            scrapedTweetContext = `Scraped Tweet (${scrapedTweetUrl}, author: ${scraped.authorName ?? scraped.authorHandle ?? 'unknown'}):\n${scraped.text.slice(0, 1500)}`;
            const room = MAX_IMAGES - activeImages.length;
            if (room > 0 && scraped.mediaUrls.length > 0) {
              const fetched = await fetchTweetImagesSafe(scraped.mediaUrls.slice(0, room), {
                fetchImpl,
                maxImages: room,
                maxBytesPerImage: MAX_IMAGE_BYTES,
                timeoutMs: 7_000,
                signal: budgetSignal,
              });
              let runningBytes = initialImageBytes;
              for (const img of fetched) {
                const decodedBytes = typeof img.byteSize === 'number' && img.byteSize > 0
                  ? img.byteSize
                  : Math.floor((img.dataBase64.length * 3) / 4);
                if (runningBytes + decodedBytes > MAX_TOTAL_IMAGE_BYTES) continue;
                runningBytes += decodedBytes;
                activeImages.push({ mimeType: img.mimeType, dataBase64: img.dataBase64, sourceUrl: img.sourceUrl });
              }
            }
          }
        }
      }

      if (quotaScope) {
        const { data: ctxData, error: ctxErr } = await safeRpc(service, 'tweet_ai_resolve_context', {
          p_actor_kind: 'member',
          p_actor_user_id: user.id,
          p_team_id: quotaScope.teamId,
          p_event_id: quotaScope.eventId,
          p_portal_token: null,
        });
        if (ctxErr || !isRecord(ctxData)) throw new HttpError(503, 'unavailable', 'Team AI governance context unavailable.');
        const allowed = Array.isArray(ctxData.allowedModels) ? ctxData.allowedModels : [];
        if (ctxData.canUseAi !== true || !allowed.includes('gemini') || (activeImages.length > 0 && ctxData.allowVision !== true)) {
          throw new HttpError(403, 'policy_disabled', 'AI Copilot is disabled by team or platform policy.');
        }
        const { data: resv, error: resvErr } = await safeRpc(service, 'tweet_ai_reserve_quota', {
          p_actor_kind: 'member',
          p_actor_user_id: user.id,
          p_team_id: quotaScope.teamId,
          p_event_id: quotaScope.eventId,
          p_portal_token: null,
          p_model_id: 'gemini',
          p_include_vision: activeImages.length > 0,
        });
        if (resvErr) {
          if (resvErr.code === '23514') throw new HttpError(429, 'quota_exceeded', 'Team AI quota exceeded.');
          if (resvErr.code === '42501') throw new HttpError(403, 'policy_disabled', 'AI policy denied request.');
          throw new HttpError(503, 'unavailable', 'Unable to reserve AI quota.');
        }
        if (isRecord(resv) && typeof resv.reservationId === 'string') reservationId = resv.reservationId;
      }

      // 3. Build Gemini conversation & call provider
      const localeNote = locale === 'ja' ? 'Reply strictly in Japanese (use スペース, never ブース).'
        : locale === 'en' ? 'Reply strictly in clear English.'
          : 'Reply strictly in Simplified Chinese (use 暗号, never 口令 or 合言葉).';
      const serializedContext = JSON.stringify({
        activeEvent: summaryData.activeEvent ?? null,
        teams: Array.isArray(summaryData.teams) ? summaryData.teams.slice(0, 15) : [],
        events: Array.isArray(summaryData.events) ? summaryData.events.slice(0, 20) : [],
      });
      const systemText = `${SOKUBUY_KNOWLEDGE_PROMPT}\n\n${localeNote}\n\nAuthorized Workspace Summary JSON:\n${serializedContext.slice(0, 14000)}`;

      const contents: Array<Record<string, unknown>> = history.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
      const userParts: Array<Record<string, unknown>> = [
        { text: [message, scrapedTweetContext].filter(Boolean).join('\n\n') || 'Analyze the attached catalog image(s) and draft a task batch proposal.' },
      ];
      for (const img of activeImages) {
        userParts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } });
      }
      contents.push({ role: 'user', parts: userParts });

      let rawOutput = '';
      let lastErr = 'Copilot AI upstream failed.';
      for (const route of routes) {
        const attemptSignal = AbortSignal.any([budgetSignal, AbortSignal.timeout(26_000)]);
        const endpoint = `${route.baseUrl}/models/${encodeGeminiModelPath(route.model)}:generateContent`;
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          'x-goog-api-key': route.apiKey,
          ...(route.authMode === 'gemini_and_bearer' ? { authorization: `Bearer ${route.apiKey}` } : {}),
        };
        const generationConfig: Record<string, unknown> = {
          temperature: 0.2,
          maxOutputTokens: 8192,
          responseMimeType: 'application/json',
          responseSchema: COPILOT_RESPONSE_SCHEMA,
        };
        const thinkingConfig = buildGeminiThinkingConfig(route.model);
        if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;
        try {
          const res = await fetchImpl(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemText }] },
              contents,
              generationConfig,
            }),
            signal: attemptSignal,
          });
          if (!res.ok) { lastErr = `Upstream HTTP ${res.status} (${route.channel})`; continue; }
          const json = await res.json();
          const text = json?.candidates?.[0]?.content?.parts
            ?.map((p: Record<string, unknown>) => (typeof p?.text === 'string' ? p.text : ''))
            .join('').trim();
          if (text) { rawOutput = text; break; }
          lastErr = `Empty response (${route.channel})`;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : 'Upstream failed';
        }
      }
      if (!rawOutput) throw new Error(lastErr);

      // Only client-uploaded images can be indexed by client-side cropBox execution.
      const result = sanitizeCopilotResponse(rawOutput, authorizedEventMap, images.length, scrapedTweetUrl);

      // Verify target team's AI policy before returning a cross-team proposal.
      if (result.proposal && typeof result.proposal.teamId === 'string' && typeof result.proposal.eventId === 'string'
        && result.proposal.teamId !== quotaScope.teamId) {
        const targetCtx = await safeRpc(service, 'tweet_ai_resolve_context', {
          p_actor_kind: 'member',
          p_actor_user_id: user.id,
          p_team_id: result.proposal.teamId,
          p_event_id: result.proposal.eventId,
          p_portal_token: null,
        });
        const targetAllowed = isRecord(targetCtx.data) && Array.isArray(targetCtx.data.allowedModels)
          ? targetCtx.data.allowedModels
          : [];
        if (targetCtx.error || !isRecord(targetCtx.data) || targetCtx.data.canUseAi !== true || !targetAllowed.includes('gemini')) {
          result.proposal = null;
        }
      }

      // 4. Read-only booth alignment via tweet_ai_match_booth when proposal targets an authorized event & boothCode
      if (result.proposal && typeof result.proposal.teamId === 'string' && typeof result.proposal.eventId === 'string'
        && typeof result.proposal.boothCode === 'string' && result.proposal.boothCode) {
        const matchRes = await safeRpc(service, 'tweet_ai_match_booth', {
          p_team_id: result.proposal.teamId,
          p_event_id: result.proposal.eventId,
          p_hall_id: null,
          p_event_day: typeof result.proposal.eventDay === 'string' ? result.proposal.eventDay : null,
          p_booth_code: result.proposal.boothCode,
          p_actor_kind: 'member',
          p_actor_user_id: user.id,
        });
        if (!matchRes.error && isRecord(matchRes.data) && matchRes.data.matched === true) {
          result.proposal.boothMatch = {
            matched: true,
            boothId: matchRes.data.boothId ?? null,
            joinedBoothId: matchRes.data.joinedBoothId ?? null,
            hallId: matchRes.data.hallId ?? null,
            hallName: matchRes.data.hallName ?? result.proposal.hallName,
            eventDay: matchRes.data.eventDay ?? result.proposal.eventDay,
            boothCode: matchRes.data.boothCode ?? result.proposal.boothCode,
            existingBoothName: matchRes.data.existingBoothName ?? null,
          };
          if (typeof matchRes.data.hallName === 'string' && matchRes.data.hallName) result.proposal.hallName = matchRes.data.hallName;
          if (typeof matchRes.data.eventDay === 'string' && matchRes.data.eventDay) result.proposal.eventDay = matchRes.data.eventDay;
          if (!result.proposal.boothName && typeof matchRes.data.existingBoothName === 'string') {
            result.proposal.boothName = matchRes.data.existingBoothName;
          }
        }
      }

      let quotaPayload: unknown = null;
      if (reservationId) {
        const fin = await safeRpc(service, 'tweet_ai_finalize_quota', { p_reservation_id: reservationId });
        if (fin.error) {
          throw new HttpError(503, 'unavailable', 'Unable to finalize AI quota.');
        }
        quotaPayload = fin.data;
        shouldFinalize = true;
        reservationId = null;
      } else {
        shouldFinalize = true;
      }

      return reply({
        reply: result.reply,
        navActions: result.navActions,
        proposal: result.proposal,
        quota: quotaPayload,
      });
    } catch (err) {
      if (err instanceof HttpError) return reply({ error: err.code, message: err.message }, err.status);
      return reply({ error: 'copilot_failed', message: err instanceof Error ? err.message : 'Copilot request failed.' }, 502);
    } finally {
      if (reservationId && !shouldFinalize && service) {
        await safeRpc(service, 'tweet_ai_refund_quota', { p_reservation_id: reservationId });
      }
    }
  };
}
