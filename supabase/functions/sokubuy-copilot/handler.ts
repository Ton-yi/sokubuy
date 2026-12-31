import {
  fetchTweetImagesSafe,
  parseStrictTweetUrl,
  scrapeTweetWithFallback,
  sniffStrictCatalogImageMime,
} from '../tweet-ai-autofill/scraper.ts';
import {
  buildGeminiThinkingConfig,
  encodeGeminiModelPath,
  extractGeminiContentText,
  extractJsonFromLlmText,
  extractOpenAiContentText,
  isOpenAiReasoningModel,
  normalizePlatformAiSettings,
  queueModelFallback,
  readAllowlistedUpstreamErrorCode,
  resolvePlatformFeatureConfig,
  shouldSendTemperature,
  type TweetAiModelId,
  type TweetAiProviderEnv,
} from '../tweet-ai-autofill/providers.ts';
import { SOKUBUY_KNOWLEDGE_PROMPT, VALID_COPILOT_ROUTES, type CopilotNavRoute } from './knowledge.ts';
import { guardBoothAgainstEventHalls, sanitizeBoothAndCircleFields, type CopilotHallSummary } from './booth-guard.ts';
import { readWorkspaceEvents, resolveBillingEvent, resolveProposalTarget, type EventMeta } from './workspace.ts';

const MAX_BODY_BYTES = 18 * 1024 * 1024;
const MAX_IMAGES = 8;
const MAX_PROPOSALS = 8;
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

const BOOTH_CODE = /(?<![a-z])[a-z]\s*-\s*\d+[ab]*|(?<![a-z])[a-z]\d{2}[ab]*(?![a-z0-9])|[ぁ-んァ-ヶ]\s*-?\s*\d+[ab]*|[东東西南北]\s*\d+\s*(?:馆|館|ホール)?\s*[a-z]\d+/iu;
const PRICE = /[¥￥]\s*\d|\d+\s*(?:円|日元|块|元|jpy)|单价|价格上限/i;
const DRAFT_REQUEST = /拆单|建单|下单|录入|帮.{0,12}[记录]|记到|记一下|添加任务|新增任务|加任务|创建任务|草稿|品书|新刊|既刊|立牌|徽章|挂画|色纸|画集|套装|要\s*\d+|(?:×|(?<![a-z])x)\s*\d+|\d+\s*[套本份个张枚点]|登録|追加|下書き|お品書き|タスク作成|注文|依頼|\b(?:create|add|draft|import|log|record)\s+(?:a\s+)?(?:task|tasks|order|orders|proposal|booth|item|items)\b/iu;

function hasDraftSignals(text: string): boolean {
  return /https?:\/\//i.test(text) || BOOTH_CODE.test(text) || PRICE.test(text) || DRAFT_REQUEST.test(text);
}

function historyHasDraftingContext(history: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>): boolean {
  return history.slice(-4).some(({ content }) => {
    const text = content.normalize('NFKC');
    return hasDraftSignals(text) || /task_batch_proposal|确认入库|确认写入|摊位|スペース|お品書き|\bproposal\b|\bdraft\b/iu.test(text);
  });
}

export function isLightweightCopilotQuery(message: string, imageCount: number): boolean {
  const text = message.trim();
  if (imageCount !== 0 || !text || text.length > 220 || text.split(/\r\n?|\n/, 3).length > 2) return false;
  return !hasDraftSignals(text.normalize('NFKC'));
}

async function workspaceSummary(client: CopilotSupabaseLike, args: Record<string, unknown>, skip: boolean): Promise<RpcOutcome> {
  const rpc = 'ai_copilot_read_workspace_summary';
  if (!skip) return safeRpc(client, rpc, args);
  const result = await safeRpc(client, rpc, { ...args, p_skip_hall_prefixes: true });
  if (result.error?.code !== 'PGRST202' && result.error?.code !== '42883') return result;
  const legacy = await safeRpc(client, rpc, args);
  const data = legacy.data;
  if (!isRecord(data) || !isRecord(data.activeEvent) || !Array.isArray(data.activeEvent.halls)) return legacy;
  const halls = data.activeEvent.halls.map(hall => isRecord(hall) ? { ...hall, prefixes: [] } : hall);
  return { ...legacy, data: { ...data, activeEvent: { ...data.activeEvent, halls } } };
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
  if (raw.length > MAX_IMAGES) throw new HttpError(413, 'payload_too_large', 'Attach at most 8 images.');
  const out: InlineImage[] = [];
  let totalBytes = 0;
  for (const item of raw) {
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

const proposalDayOrdinals = new WeakMap<Record<string, unknown>, number>();

function sanitizeCopilotResponse(
  rawText: string,
  events: ReadonlyMap<string, EventMeta>,
  selected: EventMeta | undefined,
  imageCount: number,
  scrapedTweetUrl: string | null,
) {
  const parsed = extractJsonFromLlmText(rawText);
  if (!isRecord(parsed)) throw new Error('Malformed Copilot JSON output.');

  const replyText = cleanText(parsed.reply, 8000);
  if (!replyText) throw new Error('Empty Copilot reply.');

  const navActions: Array<{ label: string; route: CopilotNavRoute; teamId?: string; eventId?: string }> = [];
  if (Array.isArray(parsed.navActions)) {
    for (const item of parsed.navActions) {
      if (navActions.length === 4) break;
      if (!isRecord(item) || typeof item.label !== 'string' || typeof item.route !== 'string') continue;
      const route = item.route.trim() as CopilotNavRoute;
      if (!VALID_COPILOT_ROUTES.has(route)) continue;
      const label = cleanText(item.label, 48);
      if (!label) continue;
      if (route === 'directory') {
        navActions.push({ label, route });
        continue;
      }
      const ev = typeof item.eventId === 'string' && item.eventId ? events.get(item.eventId) : selected;
      if (!ev || ev.preview || (item.teamId && item.teamId !== ev.teamId)) continue;
      if (!ev.canManage && (route === 'tasks' || route === 'reconciliation' || route === 'portal')) continue;
      navActions.push({ label, route, teamId: ev.teamId, eventId: ev.id });
    }
  }

  const entries: unknown[] = Array.isArray(parsed.proposals) && parsed.proposals.length
    ? parsed.proposals
    : parsed.proposal ? [parsed.proposal] : [];
  if (entries.length > MAX_PROPOSALS) throw new Error('Too many Copilot proposals.');
  const proposals: Array<Record<string, unknown>> = [];
  for (const entry of entries) {
    if (!isRecord(entry) || entry.kind !== 'task_batch_proposal' || !Array.isArray(entry.items)) continue;
    const rawItems = entry.items
      .filter((it): it is Record<string, unknown> => isRecord(it) && typeof it.itemName === 'string' && it.itemName.trim().length > 0)
      .slice(0, 30)
      .map(it => {
        const qtyRaw = Number(it.quantity);
        const quantity = Number.isInteger(qtyRaw) && qtyRaw >= 1 && qtyRaw <= 999 ? qtyRaw : 1;
        const unitRaw = it.unitPriceMinor === null || it.unitPriceMinor === undefined ? null : Number(it.unitPriceMinor);
        const unitPriceMinor = unitRaw !== null && Number.isInteger(unitRaw) && unitRaw >= 0 && unitRaw <= 10_000_000 ? unitRaw : null;
        const maxRaw = it.maxUnitPriceMinor === null || it.maxUnitPriceMinor === undefined ? null : Number(it.maxUnitPriceMinor);
        const maxUnitPriceMinor = maxRaw !== null && Number.isInteger(maxRaw) && maxRaw >= 0 && maxRaw <= 10_000_000 ? maxRaw : null;
        const idxRaw = typeof it.imageIndex === 'number' ? it.imageIndex : null;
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
    if (!rawItems.length) continue;

    const target = resolveProposalTarget(entry, events, selected);
    const rawDay = cleanText(entry.eventDay, 16);
    const priorityRaw = cleanText(entry.priority, 16);
    const priority = priorityRaw === 'urgent' ? 'must' : priorityRaw === 'optional' ? 'casual' : priorityRaw;
    const imageIndices = new Set<number>();
    if (Array.isArray(entry.imageIndices)) {
      for (const index of entry.imageIndices) {
        if (Number.isInteger(index) && index >= 0 && index < imageCount) imageIndices.add(index);
      }
    } else if (entries.length === 1) {
      // Legacy single-booth replies used every user upload as a catalog source.
      for (let i = 0; i < imageCount; i++) imageIndices.add(i);
    }
    for (const item of rawItems) {
      if (item.imageIndex !== undefined) imageIndices.add(item.imageIndex);
    }
    const fields = sanitizeBoothAndCircleFields({
      boothCode: cleanText(entry.boothCode, 200) || null,
      circleName: cleanText(entry.circleName ?? entry.boothName, 200) || null,
      hallName: cleanText(entry.hallName, 120) || null,
    });
    const proposalObj: Record<string, unknown> = {
      kind: 'task_batch_proposal',
      ...target,
      eventName: target.eventName ?? (cleanText(entry.eventName, 200) || null),
      eventDay: ISO_DAY_RE.test(rawDay) ? rawDay : null,
      hallName: fields.hallName,
      boothCode: cleanText(fields.boothCode, 60) || null,
      boothName: fields.circleName,
      ...(fields.circleName !== null ? { circleName: fields.circleName } : {}),
      boothInfoUrl: sanitizeHttpUrl(entry.boothInfoUrl) ?? (entries.length === 1 ? sanitizeHttpUrl(scrapedTweetUrl) : null),
      customerName: cleanText(entry.customerName, 120) || null,
      priority: target.priorityMode !== 'off' && VALID_PRIORITIES.has(priority) ? priority : 'normal',
      orderNote: cleanText(entry.orderNote, 500) || null,
      imageIndices: [...imageIndices],
      items: rawItems,
    };
    if (fields.dayOrdinal !== null) proposalDayOrdinals.set(proposalObj, fields.dayOrdinal);
    proposals.push(proposalObj);
  }

  return { reply: replyText, navActions, proposals };
}

async function alignBooth(
  service: Pick<CopilotSupabaseLike, 'rpc'>, userId: string, proposal: Record<string, unknown>,
  halls: readonly CopilotHallSummary[],
) {
  if (proposal.targetEventAccess !== 'writable' || (!proposal.boothCode && !proposal.boothName)) return;
  const dayOrdinal = proposalDayOrdinals.get(proposal) ?? null;
  const guard = guardBoothAgainstEventHalls({
    boothCode: typeof proposal.boothCode === 'string' ? proposal.boothCode : null,
    hallName: typeof proposal.hallName === 'string' ? proposal.hallName : null,
    eventDay: typeof proposal.eventDay === 'string' ? proposal.eventDay : null,
    dayOrdinal,
  }, halls);
  proposal.boothCode = guard.normalizedBoothCode;
  proposal.hallName ??= guard.resolvedHallName;
  if (!proposal.eventDay && guard.resolvedDay) proposal.eventDay = guard.resolvedDay;
  if (guard.unresolvedDay) return;
  const lookup = async (boothCode: unknown, hallId: string | null, day: string | null) => {
    const base = {
      p_team_id: proposal.teamId,
      p_event_id: proposal.eventId,
      p_hall_id: hallId,
      p_event_day: day,
      p_booth_code: boothCode,
      p_actor_kind: 'member',
      p_actor_user_id: userId,
    };
    const res = await safeRpc(service, 'tweet_ai_match_booth', {
      ...base,
      p_circle_name: proposal.boothName ?? proposal.circleName ?? null,
    });
    if (res.error?.code === 'PGRST202' || res.error?.code === '42883') {
      return safeRpc(service, 'tweet_ai_match_booth', base);
    }
    return res;
  };
  const matchRes = await lookup(proposal.boothCode, guard.resolvedHallId, guard.resolvedDay);
  if (matchRes.error || !isRecord(matchRes.data)) return;
  if (matchRes.data.matched === true) {
    proposal.boothMatch = {
      matched: true,
      boothId: matchRes.data.boothId ?? null,
      joinedBoothId: matchRes.data.joinedBoothId ?? null,
      hallId: matchRes.data.hallId ?? null,
      hallName: matchRes.data.hallName ?? proposal.hallName,
      eventDay: matchRes.data.eventDay ?? proposal.eventDay,
      boothCode: matchRes.data.boothCode ?? proposal.boothCode,
      existingBoothName: matchRes.data.existingBoothName ?? null,
    };
    if (typeof matchRes.data.boothCode === 'string' && matchRes.data.boothCode) proposal.boothCode = matchRes.data.boothCode;
    if (typeof matchRes.data.hallName === 'string' && matchRes.data.hallName) proposal.hallName = matchRes.data.hallName;
    if (typeof matchRes.data.eventDay === 'string' && matchRes.data.eventDay) proposal.eventDay = matchRes.data.eventDay;
    if (!proposal.boothName && typeof matchRes.data.existingBoothName === 'string') {
      proposal.boothName = matchRes.data.existingBoothName;
      proposal.circleName = matchRes.data.existingBoothName;
    }
    return;
  }

  const candidates: Record<string, unknown>[] = [];
  function append(row: Record<string, unknown>) {
    if (candidates.length >= 3 || typeof row.boothId !== 'string' || !row.boothId
      || typeof row.boothCode !== 'string' || !row.boothCode) return;
    const joinedBoothId = row.joinedBoothId ?? null;
    if (candidates.some(c => c.boothId === row.boothId && c.joinedBoothId === joinedBoothId)) return;
    candidates.push({
      boothId: row.boothId, joinedBoothId, boothCode: row.boothCode, hallId: row.hallId ?? null,
      hallName: row.hallName ?? null, eventDay: row.eventDay ?? null,
      existingBoothName: row.existingBoothName ?? null, reason: row.reason,
    });
  }
  if (Array.isArray(matchRes.data.candidates)) {
    for (const item of matchRes.data.candidates) if (isRecord(item)) append(item);
  }
  // A visual probe can only supply a suggestion, never a confirmed identity.
  for (const probe of guard.homoglyphProbes) {
    if (candidates.length === 3) break;
    const { data, error } = await lookup(probe.boothCode, probe.hallId, probe.eventDay);
    if (!error && isRecord(data) && data.matched === true) {
      append({ ...probe, ...data, reason: 'homoglyph' });
    }
  }
  if (candidates.length) proposal.boothCandidates = candidates;
}

function allowsCopilot(ctx: unknown, vision: boolean, modelId: TweetAiModelId) {
  return isRecord(ctx) && ctx.canUseAi === true && Array.isArray(ctx.allowedModels)
    && ctx.allowedModels.includes(modelId) && (!vision || ctx.allowVision === true);
}

function readId(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !UUID_RE.test(raw.trim())) {
    throw new HttpError(400, 'invalid_request', 'Invalid workspace identifier.');
  }
  return raw.trim().toLowerCase();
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
      const activeTeamId = readId(body.activeTeamId);
      const activeEventId = readId(body.activeEventId);
      const previewEventId = readId(body.previewEventId);
      const locale = body.locale === 'ja' || body.locale === 'en' ? body.locale : 'zh-CN';
      const history = Array.isArray(body.history)
        ? body.history
          .filter((m): m is Record<string, unknown> => isRecord(m) && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-10)
          .map(m => ({ role: m.role as 'user' | 'assistant', content: cleanText(m.content, 2000) }))
        : [];

      const draftingHistory = historyHasDraftingContext(history);
      const lightweightQuery = !draftingHistory && isLightweightCopilotQuery(message, images.length);
      const skipHallPrefixes = body.skipHallPrefixes === true
        || (body.skipHallPrefixes !== false && lightweightQuery);
      // Only the caller-scoped summary can authorize the speculative context.
      const member = { p_actor_kind: 'member', p_actor_user_id: user.id, p_portal_token: null };
      const canSpeculateContext = Boolean(activeTeamId && activeEventId && !previewEventId);
      const [{ data: summaryData, error: summaryErr }, settings, speculative] = await Promise.all([
        workspaceSummary(callerClient, { p_team_id: activeTeamId, p_event_id: activeEventId ?? previewEventId }, skipHallPrefixes),
        safeRpc(service, 'tweet_ai_get_platform_settings'),
        canSpeculateContext ? safeRpc(service, 'tweet_ai_resolve_context', {
          ...member, p_team_id: activeTeamId, p_event_id: activeEventId,
        }) : null,
      ]);
      if (summaryErr || !isRecord(summaryData)) {
        if (summaryErr?.code === '42501') throw new HttpError(403, 'forbidden', 'Account cannot access Copilot.');
        throw new HttpError(503, 'unavailable', 'Unable to load workspace context.');
      }

      const events = readWorkspaceEvents(summaryData);
      const quotaScope = resolveBillingEvent(events, activeTeamId, activeEventId, previewEventId);
      if ('error' in quotaScope) return reply(quotaScope, 403);

      // 2. Fail-closed platform AI settings & team quota governance
      const { data: settingsData, error: settingsErr } = settings;
      if (settingsErr || !isRecord(settingsData)) {
        throw new HttpError(503, 'unavailable', 'Platform AI settings are unavailable.');
      }
      const platformSettings = normalizePlatformAiSettings(settingsData);
      const featureConfig = resolvePlatformFeatureConfig('copilot', env, platformSettings);
      if (!featureConfig.enabled) {
        throw new HttpError(403, 'model_disabled', 'Copilot AI model is disabled in platform settings.');
      }
      const routes = featureConfig.routes;
      if (routes.length === 0) throw new HttpError(503, 'misconfigured', 'No Copilot AI route configured.');

      const billing = { ...member, p_team_id: quotaScope.teamId, p_event_id: quotaScope.eventId };
      const { data: ctxData, error: ctxErr } = canSpeculateContext && speculative
        && quotaScope.teamId === activeTeamId && quotaScope.eventId === activeEventId
        ? speculative : await safeRpc(service, 'tweet_ai_resolve_context', billing);
      if (ctxErr || !isRecord(ctxData)) throw new HttpError(503, 'unavailable', 'Team AI governance context unavailable.');
      if (!allowsCopilot(ctxData, images.length > 0, featureConfig.modelId)) {
        throw new HttpError(403, 'policy_disabled', 'AI Copilot is disabled by team or platform policy.');
      }

      // Scrape embedded tweet URL if present in message (only after AI policy passes, under budget, SSRF-safe)
      const budgetSignal = AbortSignal.any([request.signal, AbortSignal.timeout(TOTAL_BUDGET_MS)]);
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
            if (room > 0 && scraped.mediaUrls.length > 0 && allowsCopilot(ctxData, true, featureConfig.modelId)) {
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

      const vision = activeImages.length > 0;
      const isLightweight = !vision && !scrapedTweetUrl && lightweightQuery;
      const thinkingBudget = isLightweight ? 0 : 512;
      if (!allowsCopilot(ctxData, vision, featureConfig.modelId)) {
        throw new HttpError(403, 'policy_disabled', 'AI Copilot is disabled by team or platform policy.');
      }
      request.signal.throwIfAborted();
      const { data: resv, error: resvErr } = await safeRpc(service, 'tweet_ai_reserve_quota', {
        ...billing, p_model_id: featureConfig.modelId, p_include_vision: vision,
      });
      if (resvErr?.code === '23514') {
        if (resvErr.message === 'Member hourly AI rate limit exceeded.') {
          return reply({ error: 'rate_limited', limitKind: 'member_hourly', message: resvErr.message }, 429);
        }
        const monthly = resvErr.message === 'Team monthly AI quota exceeded.';
        return reply({
          error: 'quota_exceeded', limitKind: monthly ? 'team_monthly' : 'unknown',
          message: monthly ? 'Team monthly AI quota exceeded.' : 'AI quota exceeded.',
        }, 429);
      }
      if (resvErr?.code === '42501') throw new HttpError(403, 'policy_disabled', 'AI policy denied request.');
      if (resvErr || !isRecord(resv) || typeof resv.reservationId !== 'string' || !UUID_RE.test(resv.reservationId)) {
        throw new HttpError(503, 'unavailable', 'Unable to reserve AI quota.');
      }
      reservationId = resv.reservationId;

      // 3. Build Gemini conversation & call provider
      const localeNote = locale === 'ja' ? 'Reply strictly in Japanese (use スペース, never ブース).'
        : locale === 'en' ? 'Reply strictly in clear English.'
          : 'Reply strictly in Simplified Chinese (use 暗号, never 口令 or 合言葉).';
      const previews = Array.isArray(summaryData.previewEvents) ? summaryData.previewEvents : [];
      const teams = Array.isArray(summaryData.teams) ? summaryData.teams : [];
      const serializedContext = JSON.stringify({
        activeTeamId: quotaScope.teamId, activeEventId, previewEventId, userImageCount: images.length,
        activeEvent: summaryData.activeEvent ?? null,
        previewEvents: previews.filter(ev => ev?.teamId === quotaScope.teamId).slice(0, 25),
        events: Array.isArray(summaryData.events) ? summaryData.events.slice(0, 25) : [],
        teams: teams.filter(isRecord).slice(0, 15).map(({ id, name }) => ({ id, name })),
      });
      const systemText = `${SOKUBUY_KNOWLEDGE_PROMPT}\n\n${localeNote}\n\nAuthorized Workspace Summary JSON:\n${serializedContext}`;

      const userText = [message, scrapedTweetContext].filter(Boolean).join('\n\n')
        || 'Analyze the attached catalog image(s) and draft a task batch proposal.';
      const contents: Array<Record<string, unknown>> = history.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
      const userParts: Array<Record<string, unknown>> = [{ text: userText }];
      for (const img of activeImages) {
        userParts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } });
      }
      contents.push({ role: 'user', parts: userParts });

      let result: ReturnType<typeof sanitizeCopilotResponse> | null = null;
      let lastErr = 'Copilot AI upstream failed.';
      for (const [routeIndex, route] of routes.entries()) {
        if (budgetSignal.aborted) break;
        const isNonGeminiReasoning = route.format !== 'gemini_rest' && (featureConfig.modelId === 'kimi'
          || (featureConfig.modelId === 'openai' && isOpenAiReasoningModel(route.model)));
        const applyLightweightProfile = isLightweight && !isNonGeminiReasoning;
        const timeoutMs = applyLightweightProfile ? (routeIndex === 0 ? 10_000 : 14_000) : 22_000;
        const maxOutputTokens = isNonGeminiReasoning ? 8192 : applyLightweightProfile ? 2048
          : vision || message.length >= 800 ? 8192 : 4096;
        const attemptSignal = AbortSignal.any([budgetSignal, AbortSignal.timeout(timeoutMs)]);
        try {
          let res: Response;
          if (route.format === 'gemini_rest') {
            const endpoint = `${route.baseUrl}/models/${encodeGeminiModelPath(route.model)}:generateContent`;
            const headers: Record<string, string> = {
              'content-type': 'application/json',
              'x-goog-api-key': route.apiKey,
              ...(route.authMode === 'gemini_and_bearer' ? { authorization: `Bearer ${route.apiKey}` } : {}),
            };
            // Use JSON mode with prompt schema contract (matching tweet-ai-autofill) instead of a huge duplicated
            // responseSchema FSM that triggers 400/state-limit failures on Gemini v1beta.
            const generationConfig: Record<string, unknown> = {
              temperature: 0.2,
              maxOutputTokens,
              responseMimeType: 'application/json',
            };
            const thinkingConfig = buildGeminiThinkingConfig(route.model, { thinkingBudget });
            if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;
            res = await fetchImpl(endpoint, {
              method: 'POST', redirect: 'error',
              headers,
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemText }] },
                contents,
                generationConfig,
              }),
              signal: attemptSignal,
            });
          } else {
            const endpoint = `${route.baseUrl}/chat/completions`;
            const oaUserContent = activeImages.length > 0
              ? [
                { type: 'text', text: userText },
                ...activeImages.map(img => ({
                  type: 'image_url',
                  image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}`, detail: 'high' },
                })),
              ]
              : userText;
            const requestBody: Record<string, unknown> = {
              model: route.model,
              response_format: { type: 'json_object' },
              messages: [
                { role: 'system', content: systemText },
                ...history.map(m => ({ role: m.role, content: m.content })),
                { role: 'user', content: oaUserContent },
              ],
            };
            if (featureConfig.modelId === 'openai' && isOpenAiReasoningModel(route.model)) {
              requestBody.max_completion_tokens = maxOutputTokens;
            } else {
              requestBody.max_tokens = maxOutputTokens;
            }
            if (shouldSendTemperature(featureConfig.modelId, route.model)) {
              requestBody.temperature = 0.2;
            }
            res = await fetchImpl(endpoint, {
              method: 'POST', redirect: 'error',
              headers: { 'content-type': 'application/json', authorization: `Bearer ${route.apiKey}` },
              body: JSON.stringify(requestBody),
              signal: attemptSignal,
            });
          }

          if (!res.ok) {
            const errCode = await readAllowlistedUpstreamErrorCode(res);
            queueModelFallback(routes, route, res.status, errCode);
            lastErr = `Upstream HTTP ${res.status} (${route.channel}${errCode ? `/${errCode}` : ''})`;
            console.error('[sokubuy-copilot] route_http_error', {
              slot: featureConfig.modelId, channel: route.channel, model: route.model, status: res.status, errorCode: errCode ?? null,
            });
            continue;
          }

          const json = await res.json();
          const text = route.format === 'gemini_rest'
            ? extractGeminiContentText(json)
            : extractOpenAiContentText(json);
          // Validate & parse inside the route loop so malformed/truncated JSON on primary channel falls back cleanly.
          result = sanitizeCopilotResponse(text, events, quotaScope.selected, images.length, scrapedTweetUrl);
          break;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : 'Upstream failed';
          console.error('[sokubuy-copilot] route_failed', {
            slot: featureConfig.modelId, channel: route.channel, model: route.model,
            errorName: err instanceof Error ? err.name : 'unknown',
          });
        }
      }
      if (!result) throw new Error(lastErr);

      // A different event may be settled or closed even when it shares the billing team.
      // Check each target once, including the vision policy, before any booth lookup.
      const targetIds = new Set(result.proposals.map(p => p.eventId)
        .filter((id): id is string => typeof id === 'string' && id !== quotaScope.eventId));
      const permitted = new Set([quotaScope.eventId]);
      await Promise.all([...targetIds].map(async eventId => {
        const event = events.get(eventId);
        if (!event || event.preview) return;
        const target = await safeRpc(service, 'tweet_ai_resolve_context', {
          ...member, p_team_id: event.teamId, p_event_id: eventId,
        });
        if (!target.error && allowsCopilot(target.data, vision, featureConfig.modelId)) permitted.add(eventId);
      }));
      const proposals = result.proposals.filter(proposal => {
        if (proposal.previewEventId) return proposal.teamId === quotaScope.teamId;
        return !proposal.eventId || permitted.has(String(proposal.eventId));
      });
      const active = isRecord(summaryData.activeEvent) ? summaryData.activeEvent : null;
      const halls = Array.isArray(active?.halls) ? active.halls.filter((h): h is CopilotHallSummary =>
        isRecord(h) && typeof h.name === 'string' && Array.isArray(h.prefixes)) : [];
      const hallEventId = active?.eventId ?? active?.id ?? activeEventId;
      await Promise.all(proposals.map(proposal => alignBooth(service, member.p_actor_user_id, proposal,
        !hallEventId || hallEventId === proposal.eventId ? halls : [])));

      request.signal.throwIfAborted();
      const fin = await safeRpc(service, 'tweet_ai_finalize_quota', { p_reservation_id: reservationId });
      if (fin.error || !isRecord(fin.data) || fin.data.status !== 'committed' || fin.data.reservationId !== reservationId) {
        throw new HttpError(503, 'unavailable', 'Unable to finalize AI quota.');
      }
      reservationId = null;
      return reply({
        reply: result.reply, navActions: result.navActions,
        proposal: proposals[0] ?? null, proposals, quota: fin.data,
      });
    } catch (err) {
      if (reservationId && service) {
        // Refund is idempotent for an already-refunded reservation. A lost acknowledgement
        // can be retried, but an unconfirmed outcome must not be reported as a refund.
        const refund = () => safeRpc(service, 'tweet_ai_refund_quota', { p_reservation_id: reservationId });
        const first = await refund();
        const outcome = first.error ? await refund() : first;
        if (outcome.error || !isRecord(outcome.data) || outcome.data.status !== 'refunded'
          || outcome.data.reservationId !== reservationId) {
          return reply({ error: 'quota_refund_pending', message: 'AI quota refund could not be confirmed.' }, 503);
        }
      }
      if (request.signal.aborted) return reply({ error: 'request_aborted', message: 'Request was cancelled.' }, 499);
      if (err instanceof HttpError) return reply({ error: err.code, message: err.message }, err.status);
      return reply({ error: 'copilot_failed', message: err instanceof Error ? err.message : 'Copilot request failed.' }, 502);
    }
  };
}
