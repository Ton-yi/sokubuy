import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.118.0';
import { refundAiReservation } from './quota.ts';
import {
  fetchTweetImagesSafe,
  parseStrictTweetUrl,
  scrapeGenericPublicUrl,
  scrapeTweetWithFallback,
  sniffStrictCatalogImageMime,
  validatePbsImageUrl,
  validatePublicHttpUrl,
  type FetchedTweetImage,
  type GenericScrapeTier,
  type ParsedTweetUrl,
  type PublicDnsResolver,
  type ScrapedTweet,
  type TweetScrapeTier,
} from './scraper.ts';
import {
  callTweetAiProvider,
  getConfiguredTweetAiProviders,
  hasOutOfScopeAiLocation,
  isTweetAiModelId,
  normalizeParsedDraft,
  normalizePlatformAiSettings,
  probeTweetAiChannelStatus,
  resolveTweetAiAutofillRoutes,
  TweetAiProviderError,
  type PlatformAiSettings,
  type TweetAiHallContext,
  type TweetAiModelId,
  type TweetAiParsedDraft,
  type TweetAiPromptImage,
  type TweetAiProviderEnv,
} from './providers.ts';

const MAX_CAPABILITIES_BODY_BYTES = 128 * 1024;
const MAX_PARSE_BODY_BYTES = 20 * 1024 * 1024;
const MAX_MANUAL_TEXT_LENGTH = 8000;
const MAX_USER_NOTE_LENGTH = 2000;
const MAX_MANUAL_IMAGES = 4;
const MAX_MANUAL_IMAGE_BYTES = 15 * 1024 * 1024;
const CACHE_TTL_SECONDS = 86400;
const PARSE_END_TO_END_TIMEOUT_MS = 75_000;
const SCRAPE_TIER_TIMEOUT_MS = 5_000;
const SCRAPE_STAGE_MAX_MS = 15_000;
const IMAGE_FETCH_TIMEOUT_MS = 8_000;
const IMAGE_STAGE_MAX_MS = 15_000;
const MAX_PROVIDER_TIMEOUT_MS = 45_000;
const MIN_STAGE_TIMEOUT_MS = 1_000;

const PORTAL_TOKEN_RE = /^[0-9a-f]{64}$/i;
const UUID_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VALID_SCRAPE_TIERS = new Set<TweetScrapeTier>(['fxtwitter', 'syndication', 'vxtwitter', 'x_api_v2']);

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, apikey, authorization, x-client-info, x-customer-portal-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

const MSG_UNAVAILABLE = 'AI autofill service is temporarily unavailable.';
const MSG_PORTAL_DENIED = 'This share link is invalid, expired, or has been revoked.';
const MSG_UNAUTHORIZED = 'Authentication required.';
const MSG_SCRAPE_UNAVAILABLE = 'Unable to fetch tweet automatically. Paste tweet text or catalog image instead.';
const MSG_GENERIC_SCRAPE_NO_IMAGES =
  '未能从该网页提取到有效品书图片（目标页面可能不含图片、需要登录或限制外链）。原链接已保留，请直接上传或粘贴品书截图后重新解析。';
const MSG_PROVIDER_FAILED = 'AI parsing failed. Quota was not charged.';

type Actor =
  | { kind: 'member'; userId: string }
  | { kind: 'customer_portal'; token: string };

type TweetAiQuotaSummary = {
  monthlyLimit: number;
  usedCalls: number;
  remainingCalls: number;
  usageYm: string;
  hourlyLimit: number;
  hourlyUsed: number;
  totalLimit: number | null;
  totalUsed: number | null;
};

type ResolvedContext = {
  actorKind: 'member' | 'customer_portal';
  teamId: string;
  eventId: string;
  eventName: string | null;
  eventStatus: string;
  portalLinkId: string | null;
  canUseAi: boolean;
  denyReason: string | null;
  aiEnabled: boolean;
  allowedModels: TweetAiModelId[];
  allowVision: boolean;
  allowCatalogImageUpload: boolean;
  days: string[];
  halls: TweetAiHallContext[];
  contextHash: string;
  hasPlatformGovernance: boolean;
  quota: TweetAiQuotaSummary;
};

type TweetAiBoothMatch = {
  matched: boolean;
  boothId: string | null;
  joinedBoothId: string | null;
  hallId: string | null;
  hallName: string | null;
  eventDay: string | null;
  boothCode: string | null;
  existingBoothName: string | null;
  existingBoothInfoUrl: string | null;
  hasCatalogImages: boolean;
};

type PublicTweetMeta = {
  statusId: string;
  url: string;
  authorName: string | null;
  authorHandle: string | null;
  text: string;
};

type ScrapeSourceTierWire = TweetScrapeTier | GenericScrapeTier | 'cache' | 'manual';

export type TweetAiAutofillHandlerDeps = {
  service: SupabaseClient | null;
  caller: (jwt: string) => SupabaseClient;
  env?: TweetAiProviderEnv;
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

function reply(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: CORS_HEADERS });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonNegInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function readNullableNonNegInt(value: unknown, fallback: number | null): number | null {
  if (value === null) return null;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback;
}

function readOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

async function readBodyBytesCapped(request: Request, maxBytes: number): Promise<Uint8Array> {
  const rawLength = request.headers.get('content-length');
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new HttpError(413, 'payload_too_large', 'Request payload exceeds the size limit.');
    }
  }
  const reader = request.body?.getReader();
  if (!reader) {
    throw new HttpError(400, 'invalid_request', 'Missing request body.');
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        throw new HttpError(413, 'payload_too_large', 'Request payload exceeds the size limit.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function authenticateRequest(
  request: Request,
  caller: (jwt: string) => SupabaseClient,
): Promise<Actor> {
  if (request.headers.has('x-customer-portal-token')) {
    const rawToken = request.headers.get('x-customer-portal-token') ?? '';
    if (!PORTAL_TOKEN_RE.test(rawToken)) {
      throw new HttpError(403, 'access_denied', MSG_PORTAL_DENIED);
    }
    return { kind: 'customer_portal', token: rawToken.toLowerCase() };
  }

  const authHeader = request.headers.get('authorization') ?? '';
  const jwt = /^Bearer\s+(\S+)$/i.exec(authHeader)?.[1];
  if (!jwt) {
    throw new HttpError(401, 'unauthorized', MSG_UNAUTHORIZED);
  }

  let userId: string | null = null;
  try {
    const callerClient = caller(jwt);
    const { data, error } = await callerClient.auth.getUser(jwt);
    if (!error && data?.user?.id && typeof data.user.id === 'string') {
      userId = data.user.id;
    }
  } catch {
    throw new HttpError(401, 'unauthorized', MSG_UNAUTHORIZED);
  }

  if (!userId) {
    throw new HttpError(401, 'unauthorized', MSG_UNAUTHORIZED);
  }
  return { kind: 'member', userId };
}

function decodeStrictManualImage(raw: unknown): TweetAiPromptImage {
  if (!isRecord(raw)) {
    throw new HttpError(400, 'invalid_request', 'Invalid manual image entry.');
  }
  const mimeType = typeof raw.mimeType === 'string' ? raw.mimeType.trim().toLowerCase() : '';
  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    throw new HttpError(415, 'unsupported_media_type', 'Only JPEG, PNG, and WebP images are supported.');
  }
  if (typeof raw.dataBase64 !== 'string') {
    throw new HttpError(400, 'invalid_request', 'Invalid manual image payload.');
  }
  const cleaned = raw.dataBase64.replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new HttpError(400, 'invalid_request', 'Invalid base64 image encoding.');
  }

  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0;
  const estimatedBytes = Math.floor((cleaned.length * 3) / 4) - padding;
  if (estimatedBytes <= 0) {
    throw new HttpError(400, 'invalid_request', 'Manual image is empty.');
  }
  if (estimatedBytes > MAX_MANUAL_IMAGE_BYTES) {
    throw new HttpError(413, 'file_too_large', 'Image exceeds the 15 MiB limit.');
  }

  let binary: string;
  try {
    binary = atob(cleaned);
  } catch {
    throw new HttpError(400, 'invalid_request', 'Invalid base64 image encoding.');
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  if (bytes.byteLength === 0) {
    throw new HttpError(400, 'invalid_request', 'Manual image is empty.');
  }
  if (bytes.byteLength > MAX_MANUAL_IMAGE_BYTES) {
    throw new HttpError(413, 'file_too_large', 'Image exceeds the 15 MiB limit.');
  }

  const sniffed = sniffStrictCatalogImageMime(bytes);
  if (!sniffed || sniffed !== mimeType) {
    throw new HttpError(415, 'unsupported_media_type', 'Image content does not match the declared media type.');
  }

  return {
    mimeType: sniffed,
    dataBase64: cleaned,
  };
}

function normalizeQuota(raw: unknown): TweetAiQuotaSummary {
  const q = isRecord(raw) ? raw : {};
  const monthlyLimit = readNonNegInt(q.monthlyLimit, 0);
  const usedCalls = readNonNegInt(q.usedCalls, 0);
  const remainingCalls = readNonNegInt(q.remainingCalls, Math.max(0, monthlyLimit - usedCalls));
  const usageYm = typeof q.usageYm === 'string' && /^\d{4}-\d{2}$/.test(q.usageYm) ? q.usageYm : '';
  const hourlyLimit = readNonNegInt(q.hourlyLimit, 0);
  const hourlyUsed = readNonNegInt(q.hourlyUsed, 0);
  const totalLimit = readNullableNonNegInt(q.totalLimit, null);
  const totalUsed = totalLimit === null ? null : readNullableNonNegInt(q.totalUsed, 0);
  return {
    monthlyLimit,
    usedCalls,
    remainingCalls,
    usageYm,
    hourlyLimit,
    hourlyUsed,
    totalLimit,
    totalUsed,
  };
}

function codePointLength(value: string): number {
  return Array.from(value).length;
}

async function computeFallbackContextHash(days: readonly string[], halls: readonly TweetAiHallContext[]): Promise<string> {
  const canonical = JSON.stringify({
    days: [...days].sort(),
    halls: [...halls]
      .map((hall) => ({
        id: hall.id,
        day: hall.day,
        name: hall.name,
        prefixes: [...(hall.prefixes ?? [])].sort(),
      }))
      .sort((a, b) => a.id.localeCompare(b.id) || (a.day ?? '').localeCompare(b.day ?? '')),
  });
  return sha256Hex(canonical);
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function isQuotaExhausted(quota: TweetAiQuotaSummary): { exhausted: boolean; code: 'quota_exceeded' | 'rate_limited' } {
  if (quota.remainingCalls <= 0 || quota.usedCalls >= quota.monthlyLimit) {
    return { exhausted: true, code: 'quota_exceeded' };
  }
  if (quota.hourlyLimit > 0 && quota.hourlyUsed >= quota.hourlyLimit) {
    return { exhausted: true, code: 'rate_limited' };
  }
  if (quota.totalLimit !== null && (quota.totalUsed ?? 0) >= quota.totalLimit) {
    return { exhausted: true, code: 'quota_exceeded' };
  }
  return { exhausted: false, code: 'quota_exceeded' };
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

async function normalizeContext(raw: unknown): Promise<ResolvedContext> {
  if (!isRecord(raw) || typeof raw.teamId !== 'string' || typeof raw.eventId !== 'string') {
    throw new HttpError(503, 'unavailable', MSG_UNAVAILABLE);
  }
  const allowedModels: TweetAiModelId[] = [];
  if (Array.isArray(raw.allowedModels)) {
    for (const item of raw.allowedModels) {
      if (isTweetAiModelId(item) && !allowedModels.includes(item)) {
        allowedModels.push(item);
      }
    }
  }
  const days = Array.isArray(raw.days)
    ? raw.days.filter((d): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
    : [];
  const halls: TweetAiHallContext[] = [];
  if (Array.isArray(raw.halls)) {
    for (const item of raw.halls) {
      if (!isRecord(item) || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
      const prefixes = Array.isArray(item.prefixes)
        ? item.prefixes.filter((p): p is string => typeof p === 'string')
        : [];
      halls.push({
        id: item.id,
        name: item.name,
        venueName: readOptionalString(item.venueName),
        day: readOptionalString(item.day),
        numbering: item.numbering ?? null,
        prefixes,
      });
    }
  }
  const rawContextHash = readOptionalString(raw.contextHash);
  const contextHash = rawContextHash && rawContextHash.length <= 64
    ? rawContextHash
    : await computeFallbackContextHash(days, halls);

  return {
    actorKind: raw.actorKind === 'customer_portal' ? 'customer_portal' : 'member',
    teamId: raw.teamId,
    eventId: raw.eventId,
    eventName: readOptionalString(raw.eventName),
    eventStatus: typeof raw.eventStatus === 'string' ? raw.eventStatus : 'active',
    portalLinkId: readOptionalString(raw.portalLinkId),
    canUseAi: Boolean(raw.canUseAi),
    denyReason: readOptionalString(raw.denyReason),
    aiEnabled: Boolean(raw.aiEnabled),
    allowedModels,
    allowVision: Boolean(raw.allowVision),
    allowCatalogImageUpload: Boolean(raw.allowCatalogImageUpload),
    days,
    halls,
    contextHash,
    hasPlatformGovernance: Object.hasOwn(raw, 'platformAiGovernanceVersion'),
    quota: normalizeQuota(raw.quota),
  };
}

function safeDenyError(denyReason: string | null): HttpError {
  const code = denyReason && /^[a-z0-9_]{1,64}$/.test(denyReason) ? denyReason : 'access_denied';
  switch (code) {
    case 'event_closed':
      return new HttpError(403, code, 'AI autofill is unavailable because this event is closed.');
    case 'read_only':
      return new HttpError(403, code, 'This share link is read-only.');
    case 'policy_disabled':
    case 'ai_disabled':
    case 'allow_add_disabled':
      return new HttpError(403, code, 'AI autofill is disabled for this link or team.');
    case 'locked':
    case 'cutoff_locked':
      return new HttpError(403, code, 'This activity is currently locked for edits.');
    default:
      return new HttpError(403, code, 'AI autofill access is denied.');
  }
}

function handleResolveContextRpcError(error: { code?: string; message?: string }, actorKind: Actor['kind']): never {
  if (error.code === '42501') {
    throw new HttpError(403, 'access_denied', actorKind === 'customer_portal' ? MSG_PORTAL_DENIED : 'Access denied.');
  }
  if (error.code === '22023' || error.code === '22P02') {
    throw new HttpError(400, 'invalid_request', 'Invalid request parameters.');
  }
  throw new HttpError(503, 'unavailable', MSG_UNAVAILABLE);
}

function handleReserveQuotaRpcError(error: { code?: string; message?: string }): never {
  if (error.code === '42501') {
    throw new HttpError(403, 'access_denied', 'AI autofill access is denied.');
  }
  if (error.code === '23514') {
    const msg = error.message ?? '';
    if (/rate limit/i.test(msg)) {
      throw new HttpError(429, 'rate_limited', 'AI autofill rate limit exceeded. Please try again later.');
    }
    if (/quota/i.test(msg)) {
      throw new HttpError(429, 'quota_exceeded', 'AI autofill quota exceeded.');
    }
    if (/disabled|not allowed|vision/i.test(msg)) {
      throw new HttpError(403, 'policy_disabled', 'AI autofill is disabled by current policy.');
    }
    throw new HttpError(403, 'locked', 'AI autofill is currently unavailable for this event.');
  }
  if (error.code === '22023' || error.code === '22P02') {
    throw new HttpError(400, 'invalid_request', 'Invalid AI autofill request.');
  }
  throw new HttpError(503, 'unavailable', MSG_UNAVAILABLE);
}

function decodeScrapeCache(raw: unknown, parsedUrl: ParsedTweetUrl): ScrapedTweet | null {
  if (!isRecord(raw)) return null;
  const payload = isRecord(raw.payload) ? raw.payload : raw;
  const text = typeof payload.text === 'string' ? payload.text : '';
  const rawMedia = Array.isArray(payload.mediaUrls) ? payload.mediaUrls : [];
  const mediaUrls: string[] = [];
  const seen = new Set<string>();
  for (const item of rawMedia) {
    if (typeof item !== 'string') continue;
    const valid = validatePbsImageUrl(item);
    if (!valid || seen.has(valid.href)) continue;
    seen.add(valid.href);
    mediaUrls.push(valid.href);
    if (mediaUrls.length >= 4) break;
  }
  if (!text.trim() && mediaUrls.length === 0) return null;

  const rawTier = raw.sourceTier ?? raw.source_tier ?? payload.sourceTier;
  const sourceTier: TweetScrapeTier = typeof rawTier === 'string' && VALID_SCRAPE_TIERS.has(rawTier as TweetScrapeTier)
    ? (rawTier as TweetScrapeTier)
    : 'fxtwitter';

  return {
    statusId: parsedUrl.statusId,
    url: typeof payload.url === 'string' && parseStrictTweetUrl(payload.url)
      ? parseStrictTweetUrl(payload.url)!.canonicalUrl
      : parsedUrl.canonicalUrl,
    authorName: readOptionalString(payload.authorName),
    authorHandle: readOptionalString(payload.authorHandle),
    text,
    mediaUrls,
    sourceTier,
  };
}

function toPublicTweetMeta(tweet: ScrapedTweet): PublicTweetMeta {
  return {
    statusId: tweet.statusId,
    url: tweet.url,
    authorName: tweet.authorName,
    authorHandle: tweet.authorHandle,
    text: tweet.text,
  };
}

function normalizeBoothMatch(raw: unknown): TweetAiBoothMatch | null {
  if (!isRecord(raw)) return null;
  return {
    matched: Boolean(raw.matched),
    boothId: readOptionalString(raw.boothId),
    joinedBoothId: readOptionalString(raw.joinedBoothId),
    hallId: readOptionalString(raw.hallId),
    hallName: readOptionalString(raw.hallName),
    eventDay: readOptionalString(raw.eventDay),
    boothCode: readOptionalString(raw.boothCode),
    existingBoothName: readOptionalString(raw.existingBoothName),
    existingBoothInfoUrl: readOptionalString(raw.existingBoothInfoUrl),
    hasCatalogImages: Boolean(raw.hasCatalogImages),
  };
}

function isMissingRpc(code?: string): boolean {
  return code === 'PGRST202' || code === '42883';
}

async function bestEffortMatchBooth(
  service: SupabaseClient,
  actor: Actor,
  teamId: string,
  eventId: string,
  draft: TweetAiParsedDraft,
  portalLinkId: string | null = null,
): Promise<TweetAiBoothMatch | null> {
  if (!draft.boothCode || hasOutOfScopeAiLocation(draft)) return null;
  const portal = actor.kind === 'customer_portal';
  if (portal && !portalLinkId) return null;
  try {
    const args = {
      p_team_id: teamId,
      p_event_id: eventId,
      p_hall_id: draft.hallId,
      p_event_day: draft.eventDay,
      p_booth_code: draft.boothCode,
      p_actor_kind: actor.kind,
      p_actor_user_id: actor.kind === 'member' ? actor.userId : null,
    };
    // A stale PostgREST schema must not downgrade a scoped portal request to an unscoped match.
    const result = await service.rpc('tweet_ai_match_booth', portal ? { ...args, p_portal_link_id: portalLinkId } : args);
    return result.error || !result.data ? null : normalizeBoothMatch(result.data);
  } catch {
    return null;
  }
}

async function refundQuota(service: SupabaseClient, reservationId: string): Promise<void> {
  if (!await refundAiReservation(reservationId, () => service.rpc('tweet_ai_refund_quota', { p_reservation_id: reservationId }))) {
    throw new HttpError(503, 'quota_refund_pending', 'AI quota refund could not be confirmed.');
  }
}

function mergeUpdatedQuota(
  baseQuota: TweetAiQuotaSummary,
  reserveData: unknown,
  finalizeData: unknown,
): TweetAiQuotaSummary {
  const res = isRecord(reserveData) ? reserveData : {};
  const fin = isRecord(finalizeData) ? finalizeData : {};
  const monthlyLimit = readNonNegInt(fin.monthlyLimit ?? res.monthlyLimit, baseQuota.monthlyLimit);
  const usedCalls = readNonNegInt(fin.usedCalls ?? res.usedCalls, baseQuota.usedCalls + 1);
  const remainingCalls = readNonNegInt(
    fin.remainingCalls ?? res.remainingCalls,
    Math.max(0, monthlyLimit - usedCalls),
  );
  const rawYm = fin.usageYm ?? res.usageYm;
  const usageYm = typeof rawYm === 'string' && /^\d{4}-\d{2}$/.test(rawYm) ? rawYm : baseQuota.usageYm;
  const hourlyLimit = readNonNegInt(fin.hourlyLimit ?? res.hourlyLimit, baseQuota.hourlyLimit);
  const hourlyUsed = readNonNegInt(fin.hourlyUsed ?? res.hourlyUsed, baseQuota.hourlyUsed + 1);
  const totalLimit = baseQuota.totalLimit;
  const totalUsed = totalLimit === null
    ? null
    : readNonNegInt(fin.totalUsed ?? res.totalUsed, (baseQuota.totalUsed ?? 0) + 1);

  return {
    monthlyLimit,
    usedCalls,
    remainingCalls,
    usageYm,
    hourlyLimit,
    hourlyUsed,
    totalLimit,
    totalUsed,
  };
}

type RawPlatformAiSettings = { ok: true; data: unknown } | { ok: false; code?: string };

async function fetchRawPlatformAiSettings(service: SupabaseClient): Promise<RawPlatformAiSettings> {
  try {
    const { data, error } = await service.rpc('tweet_ai_get_platform_settings');
    return error ? { ok: false, code: error.code } : { ok: true, data };
  } catch {
    return { ok: false };
  }
}

function resolvePlatformAiSettingsResult(raw: RawPlatformAiSettings, hasPlatformGovernance: boolean): PlatformAiSettings | null {
  if (!raw.ok && !hasPlatformGovernance && isMissingRpc(raw.code)) return null;
  if (!raw.ok || !isRecord(raw.data)) {
    throw new HttpError(503, 'unavailable', MSG_UNAVAILABLE);
  }
  return normalizePlatformAiSettings(raw.data);
}

async function fetchRawScrapeCache(service: SupabaseClient, parsedTweetUrl: ParsedTweetUrl | null): Promise<ScrapedTweet | null> {
  if (!parsedTweetUrl) return null;
  try {
    const { data, error } = await service.rpc('tweet_ai_get_scrape_cache', {
      p_tweet_status_id: parsedTweetUrl.statusId,
    });
    return error || !data ? null : decodeScrapeCache(data, parsedTweetUrl);
  } catch {
    return null;
  }
}

export function createTweetAiAutofillHandler({
  service,
  caller,
  env = { get: () => undefined },
  fetchImpl: injectedFetch,
  resolveDns,
}: TweetAiAutofillHandlerDeps) {
  const fetchImpl = injectedFetch ?? fetch;
  return async (request: Request): Promise<Response> => {
    try {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      if (request.method !== 'POST') {
        throw new HttpError(405, 'method_not_allowed', 'Method not allowed.');
      }

      const contentType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (contentType !== 'application/json') {
        throw new HttpError(415, 'unsupported_media_type', 'Content-Type must be application/json.');
      }

      if (!service) {
        throw new HttpError(503, 'unavailable', MSG_UNAVAILABLE);
      }

      const actor = await authenticateRequest(request, caller);

      const resolveContext = async (
        teamId: string | null,
        eventId: string | null,
      ): Promise<ResolvedContext> => {
        const { data, error } = await service.rpc('tweet_ai_resolve_context', {
          p_actor_kind: actor.kind,
          p_actor_user_id: actor.kind === 'member' ? actor.userId : null,
          p_team_id: teamId,
          p_event_id: eventId,
          p_portal_token: actor.kind === 'customer_portal' ? actor.token : null,
        });
        if (error) handleResolveContextRpcError(error, actor.kind);
        return await normalizeContext(data);
      };

      // Resolve header-only portal sessions BEFORE buffering up to 20 MiB of JSON/image data.
      let preResolvedPortalContext: ResolvedContext | null = null;
      if (actor.kind === 'customer_portal') {
        preResolvedPortalContext = await resolveContext(null, null);
      }

      const rawBytes = await readBodyBytesCapped(request, MAX_PARSE_BODY_BYTES);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBytes));
      } catch {
        throw new HttpError(400, 'invalid_request', 'Invalid JSON request body.');
      }

      if (
        !isRecord(body)
        || (body.action !== 'capabilities' && body.action !== 'parse' && body.action !== 'platform_channel_status')
      ) {
        throw new HttpError(400, 'invalid_request', 'Unsupported action.');
      }

      const hasRawManualImages = Array.isArray(body.manualImages) && body.manualImages.length > 0;
      if ((body.action !== 'parse' || !hasRawManualImages) && rawBytes.byteLength > MAX_CAPABILITIES_BODY_BYTES) {
        throw new HttpError(413, 'payload_too_large', 'Request payload exceeds the size limit.');
      }

      if (body.action === 'platform_channel_status') {
        if (actor.kind !== 'member') {
          throw new HttpError(403, 'access_denied', 'Platform super admin access required.');
        }
        let isSuperAdmin = false;
        try {
          const { data, error } = await service.rpc('tweet_ai_check_platform_super_admin', {
            p_user_id: actor.userId,
          });
          if (!error && data === true) {
            isSuperAdmin = true;
          }
        } catch {
          isSuperAdmin = false;
        }
        if (!isSuperAdmin) {
          throw new HttpError(403, 'access_denied', 'Platform super admin access required.');
        }
        const platformSettings = resolvePlatformAiSettingsResult(await fetchRawPlatformAiSettings(service), true);
        const channelStatus = probeTweetAiChannelStatus(env, platformSettings);
        return reply({
          status: 'ok',
          tokenRouterKeyConfigured: channelStatus.tokenRouterKeyConfigured,
          slots: channelStatus.slots,
          features: channelStatus.features,
        });
      }

      let requestedTeamId: string | null = null;
      let requestedEventId: string | null = null;
      if (actor.kind === 'member') {
        if (
          typeof body.teamId !== 'string' || !UUID_RE.test(body.teamId)
          || typeof body.eventId !== 'string' || !UUID_RE.test(body.eventId)
        ) {
          throw new HttpError(400, 'invalid_request', 'Valid teamId and eventId are required.');
        }
        requestedTeamId = body.teamId;
        requestedEventId = body.eventId;
      }

      // Capture failures so parallel reads cannot change the precedence of access errors.
      const getContext = async () => {
        try {
          const context = preResolvedPortalContext ?? await resolveContext(requestedTeamId, requestedEventId);
          return { ok: true, context } as const;
        } catch (error) {
          return { ok: false, error } as const;
        }
      };

      if (body.action === 'capabilities') {
        const [contextResult, rawSettings] = await Promise.all([getContext(), fetchRawPlatformAiSettings(service)]);
        if (!contextResult.ok) throw contextResult.error;
        const { context } = contextResult;
        const platformSettings = resolvePlatformAiSettingsResult(rawSettings, context.hasPlatformGovernance);
        const configuredProviders = getConfiguredTweetAiProviders(env, { platformSettings });
        const allowedSet = new Set(context.allowedModels);
        const models = configuredProviders.filter((provider) => allowedSet.has(provider.id));
        const enabled = Boolean(context.canUseAi && models.length > 0);
        const denyReason = !context.canUseAi
          ? (context.denyReason ?? 'access_denied')
          : (models.length === 0 ? 'no_models_configured' : null);

        return reply({
          enabled,
          denyReason,
          allowVision: Boolean(context.allowVision),
          allowCatalogImageUpload: Boolean(context.allowCatalogImageUpload),
          models,
          quota: context.quota,
        });
      }

      // action === 'parse'
      const parseDeadlineAt = Date.now() + PARSE_END_TO_END_TIMEOUT_MS;
      const remainingBudgetMs = (capMs: number): number => {
        if (request.signal?.aborted) {
          throw new HttpError(499, 'request_aborted', 'Request was cancelled.');
        }
        const left = parseDeadlineAt - Date.now();
        if (left < MIN_STAGE_TIMEOUT_MS) {
          throw new HttpError(504, 'timeout', 'AI parsing timed out. Quota was not charged.');
        }
        return Math.min(capMs, left);
      };

      if (!isTweetAiModelId(body.modelId)) {
        throw new HttpError(400, 'invalid_request', 'Invalid AI model selection.');
      }
      const modelId: TweetAiModelId = body.modelId;

      if (body.includeVision !== undefined && typeof body.includeVision !== 'boolean') {
        throw new HttpError(400, 'invalid_request', 'Invalid includeVision flag.');
      }
      const requestedIncludeVision = body.includeVision ?? true;

      let parsedTweetUrl: ParsedTweetUrl | null = null;
      let genericPublicUrl: string | null = null;
      if (body.tweetUrl !== undefined && body.tweetUrl !== null) {
        if (typeof body.tweetUrl !== 'string') {
          throw new HttpError(400, 'invalid_tweet_url', 'Invalid URL.');
        }
        const trimmedUrl = body.tweetUrl.trim();
        if (trimmedUrl.length > 0) {
          parsedTweetUrl = parseStrictTweetUrl(trimmedUrl);
          if (!parsedTweetUrl) {
            const validatedPublic = validatePublicHttpUrl(trimmedUrl);
            if (!validatedPublic) {
              throw new HttpError(
                400,
                'invalid_tweet_url',
                'Only public http(s) URLs (X/Twitter, Booth, Melonbooks, Pixiv, Circle.ms, webpages, or direct images) are supported.',
              );
            }
            genericPublicUrl = validatedPublic.href;
          }
        }
      }

      let manualText = '';
      if (body.manualText !== undefined && body.manualText !== null) {
        if (typeof body.manualText !== 'string' || codePointLength(body.manualText) > MAX_MANUAL_TEXT_LENGTH) {
          throw new HttpError(400, 'invalid_request', 'Manual text must be at most 8000 characters.');
        }
        manualText = body.manualText.trim();
      }
      const hasManualText = manualText.length > 0;

      let userPurchaseNote = '';
      if (body.userPurchaseNote !== undefined && body.userPurchaseNote !== null) {
        if (typeof body.userPurchaseNote !== 'string' || codePointLength(body.userPurchaseNote) > MAX_USER_NOTE_LENGTH) {
          throw new HttpError(400, 'invalid_request', 'Purchase note must be at most 2000 characters.');
        }
        userPurchaseNote = body.userPurchaseNote.trim();
      }
      const hasUserNote = userPurchaseNote.length > 0;

      const manualImages: TweetAiPromptImage[] = [];
      if (body.manualImages !== undefined && body.manualImages !== null) {
        if (!Array.isArray(body.manualImages) || body.manualImages.length > MAX_MANUAL_IMAGES) {
          throw new HttpError(400, 'invalid_request', 'At most 4 manual images are allowed.');
        }
        for (const item of body.manualImages) {
          manualImages.push(decodeStrictManualImage(item));
        }
      }
      const hasCustomImages = manualImages.length > 0;

      if (!parsedTweetUrl && !genericPublicUrl && !hasManualText && !hasCustomImages) {
        throw new HttpError(400, 'invalid_request', 'Provide a public URL, manual text, or catalog image.');
      }

      const [contextResult, rawSettings, cachedScrape] = await Promise.all([
        getContext(),
        fetchRawPlatformAiSettings(service),
        fetchRawScrapeCache(service, parsedTweetUrl),
      ]);
      if (!contextResult.ok) throw contextResult.error;
      const { context } = contextResult;
      if (!context.canUseAi) {
        throw safeDenyError(context.denyReason);
      }

      const platformSettings = resolvePlatformAiSettingsResult(rawSettings, context.hasPlatformGovernance);
      const routes = resolveTweetAiAutofillRoutes(modelId, env, { platformSettings });
      if (!context.allowedModels.includes(modelId)
        || (platformSettings && !platformSettings.enabledModels.includes(modelId))
        || !routes.length) {
        throw new HttpError(400, 'model_unavailable', 'Selected AI model is not available.');
      }

      const effectiveIncludeVision = Boolean(requestedIncludeVision) && Boolean(context.allowVision);
      const canUseParseCache = Boolean(parsedTweetUrl) && !hasUserNote && !hasCustomImages && !hasManualText;
      const budgetStatus = isQuotaExhausted(context.quota);

      if (!canUseParseCache && budgetStatus.exhausted) {
        throw new HttpError(
          429,
          budgetStatus.code,
          budgetStatus.code === 'rate_limited'
            ? 'AI autofill rate limit exceeded. Please try again later.'
            : 'AI autofill quota exceeded.',
        );
      }

      let scraped: ScrapedTweet | null = null;
      let scrapedMeta: PublicTweetMeta | null = null;
      let scrapeSourceTier: ScrapeSourceTierWire = 'manual';
      // Reserve slots for explicitly supplied manual images before fetching auto-scraped images
      // so user-provided catalog scans are never silently dropped and crop indices align.
      const remainingAutoImageSlots = Math.max(0, MAX_MANUAL_IMAGES - manualImages.length);
      let fetchedImages: FetchedTweetImage[] = [];

      if (parsedTweetUrl) {
        if (cachedScrape) {
          scraped = cachedScrape;
          scrapeSourceTier = 'cache';
        } else {
          const scrapeBudget = remainingBudgetMs(SCRAPE_STAGE_MAX_MS);
          const fresh = await scrapeTweetWithFallback(parsedTweetUrl.statusId, {
            fetchImpl,
            xBearerToken: budgetStatus.exhausted ? null : (env.get('X_BEARER_TOKEN') ?? null),
            timeoutMs: Math.min(SCRAPE_TIER_TIMEOUT_MS, scrapeBudget),
            deadlineAt: Math.min(parseDeadlineAt, Date.now() + scrapeBudget),
            signal: request.signal,
          });
          if (fresh) {
            scraped = fresh;
            scrapeSourceTier = fresh.sourceTier;
            try {
              await service.rpc('tweet_ai_put_scrape_cache', {
                p_tweet_status_id: fresh.statusId,
                p_source_tier: fresh.sourceTier,
                p_payload: {
                  statusId: fresh.statusId,
                  url: fresh.url,
                  authorName: fresh.authorName,
                  authorHandle: fresh.authorHandle,
                  text: fresh.text,
                  mediaUrls: fresh.mediaUrls,
                  sourceTier: fresh.sourceTier,
                },
                p_ttl_seconds: CACHE_TTL_SECONDS,
              });
            } catch {
              // Best-effort cache write must not fail the parse flow.
            }
          }
        }

        if (!scraped && !hasManualText && !hasCustomImages) {
          return reply({
            status: 'scrape_unavailable',
            tweetUrl: parsedTweetUrl.canonicalUrl,
            tweetStatusId: parsedTweetUrl.statusId,
            scrapeError: MSG_SCRAPE_UNAVAILABLE,
            quota: context.quota,
          });
        }

        if (scraped) {
          scrapedMeta = toPublicTweetMeta(scraped);
        }

        if (effectiveIncludeVision && scraped && scraped.mediaUrls.length > 0 && remainingAutoImageSlots > 0) {
          const imageStageBudget = remainingBudgetMs(IMAGE_STAGE_MAX_MS);
          const rawFetched = await fetchTweetImagesSafe(scraped.mediaUrls, {
            fetchImpl,
            maxImages: remainingAutoImageSlots,
            timeoutMs: Math.min(IMAGE_FETCH_TIMEOUT_MS, imageStageBudget),
            deadlineAt: Math.min(parseDeadlineAt, Date.now() + imageStageBudget),
            signal: request.signal,
          });
          fetchedImages = manualImages.length === 0
            ? rawFetched
            : rawFetched.map((img, i) => ({ ...img, index: manualImages.length + i }));
        }
      } else if (genericPublicUrl) {
        if (!effectiveIncludeVision && !hasCustomImages && !hasManualText) {
          return reply({
            status: 'scrape_unavailable',
            tweetUrl: genericPublicUrl,
            tweetStatusId: '',
            scrapeError: MSG_GENERIC_SCRAPE_NO_IMAGES,
            quota: context.quota,
          });
        }

        const genericBudget = remainingBudgetMs(SCRAPE_STAGE_MAX_MS + IMAGE_STAGE_MAX_MS);
        const genericResult = await scrapeGenericPublicUrl(genericPublicUrl, {
          fetchImpl: injectedFetch,
          resolveDns,
          maxImages: effectiveIncludeVision ? remainingAutoImageSlots : 0,
          maxBytesPerImage: MAX_MANUAL_IMAGE_BYTES,
          timeoutMs: Math.min(IMAGE_FETCH_TIMEOUT_MS, genericBudget),
          deadlineAt: Math.min(parseDeadlineAt, Date.now() + genericBudget),
          signal: request.signal,
        });

        if (genericResult.status === 'ssrf_blocked') {
          throw new HttpError(400, 'invalid_tweet_url', 'Target URL or redirect points to a blocked address.');
        }

        if (genericResult.status === 'ok') {
          const rawFetched = genericResult.fetchedImages;
          if (rawFetched.length === 0 && !hasCustomImages && !hasManualText) {
            return reply({
              status: 'scrape_unavailable',
              tweetUrl: genericResult.url || genericPublicUrl,
              tweetStatusId: '',
              scrapeError: MSG_GENERIC_SCRAPE_NO_IMAGES,
              quota: context.quota,
            });
          }

          fetchedImages = manualImages.length === 0
            ? rawFetched
            : rawFetched.map((img, i) => ({ ...img, index: manualImages.length + i }));
          scrapeSourceTier = rawFetched.length > 0 ? genericResult.sourceTier : 'manual';
          scrapedMeta = {
            statusId: '',
            url: genericResult.url,
            authorName: genericResult.authorName,
            authorHandle: null,
            text: genericResult.text,
          };
        } else if (!hasCustomImages && !hasManualText) {
          return reply({
            status: 'scrape_unavailable',
            tweetUrl: genericResult.url || genericPublicUrl,
            tweetStatusId: '',
            scrapeError: MSG_GENERIC_SCRAPE_NO_IMAGES,
            quota: context.quota,
          });
        }
      }

      const promptImages: TweetAiPromptImage[] = effectiveIncludeVision
        ? [
          ...manualImages,
          ...fetchedImages.map((img) => ({ mimeType: img.mimeType, dataBase64: img.dataBase64 })),
        ]
        : [];

      const hasUsableText = Boolean(scrapedMeta?.text.trim()) || hasManualText;
      if (!hasUsableText && promptImages.length === 0) {
        if (parsedTweetUrl) {
          return reply({
            status: 'scrape_unavailable',
            tweetUrl: parsedTweetUrl.canonicalUrl,
            tweetStatusId: parsedTweetUrl.statusId,
            scrapeError: MSG_SCRAPE_UNAVAILABLE,
            quota: context.quota,
          });
        }
        if (genericPublicUrl) {
          return reply({
            status: 'scrape_unavailable',
            tweetUrl: scrapedMeta?.url || genericPublicUrl,
            tweetStatusId: '',
            scrapeError: MSG_GENERIC_SCRAPE_NO_IMAGES,
            quota: context.quota,
          });
        }
        throw new HttpError(400, 'invalid_request', 'No readable text or images available to parse.');
      }

      const validHallIds = context.halls.map((hall) => hall.id);
      const validDays = context.days;
      const fetchedSourceUrls = fetchedImages.map((img) => img.sourceUrl);
      // Slots can change upstream model through environment settings alone.
      // The database already keys on modelId and effectiveIncludeVision.
      const parseContextHash = canUseParseCache
        ? await sha256Hex(JSON.stringify([context.contextHash, platformSettings?.version,
          routes.map(({ channel, model, baseUrl }) => [channel, model, baseUrl])]))
        : context.contextHash;

      if (canUseParseCache && parsedTweetUrl) {
        let cachedDraftRaw: unknown = null;
        try {
          const parseCacheRes = await service.rpc('tweet_ai_get_parse_cache', {
            p_team_id: context.teamId,
            p_event_id: context.eventId,
            p_tweet_status_id: parsedTweetUrl.statusId,
            p_model_id: modelId,
            p_include_vision: effectiveIncludeVision,
            p_has_user_note: hasUserNote,
            p_has_custom_images: hasCustomImages,
            p_context_hash: parseContextHash,
          });
          if (!parseCacheRes.error && parseCacheRes.data) {
            cachedDraftRaw = isRecord(parseCacheRes.data) && isRecord(parseCacheRes.data.payload)
              ? parseCacheRes.data.payload
              : parseCacheRes.data;
          }
        } catch {
          cachedDraftRaw = null;
        }

        if (isRecord(cachedDraftRaw)) {
          const rawCachedUrls = Array.isArray(cachedDraftRaw._imageSourceUrls)
            && cachedDraftRaw._imageSourceUrls.every((u): u is string => typeof u === 'string')
            ? cachedDraftRaw._imageSourceUrls
            : null;
          const imageSetMatches = rawCachedUrls !== null
            ? sameStringList(rawCachedUrls, fetchedSourceUrls)
            : (!effectiveIncludeVision || fetchedSourceUrls.length === 0);

          if (imageSetMatches) {
            const draft = normalizeParsedDraft(cachedDraftRaw, {
              imageCount: promptImages.length,
              hasUserPurchaseNote: false,
              validHallIds,
              validDays,
            });
            const boothMatch = await bestEffortMatchBooth(service, actor, context.teamId, context.eventId, draft, context.portalLinkId);
            return reply({
              status: 'ok',
              cacheHit: true,
              scrapeSourceTier,
              modelId,
              includeVision: effectiveIncludeVision,
              tweet: scraped ? toPublicTweetMeta(scraped) : null,
              draft,
              boothMatch,
              fetchedImages,
              quota: context.quota,
            });
          }
        }
      }

      remainingBudgetMs(MAX_PROVIDER_TIMEOUT_MS);

      const reserveRes = await service.rpc('tweet_ai_reserve_quota', {
        p_actor_kind: actor.kind,
        p_actor_user_id: actor.kind === 'member' ? actor.userId : null,
        p_team_id: context.teamId,
        p_event_id: context.eventId,
        p_portal_token: actor.kind === 'customer_portal' ? actor.token : null,
        p_model_id: modelId,
        p_include_vision: effectiveIncludeVision,
      });
      if (reserveRes.error) {
        handleReserveQuotaRpcError(reserveRes.error);
      }
      const reservationId = isRecord(reserveRes.data) ? readOptionalString(reserveRes.data.reservationId) : null;
      if (!reservationId) {
        throw new HttpError(503, 'unavailable', MSG_UNAVAILABLE);
      }

      let draft: TweetAiParsedDraft;
      let usedFallback = false;
      try {
        // The reservation can wait on the database. Start the provider only with the time still available.
        const providerTimeoutMs = remainingBudgetMs(MAX_PROVIDER_TIMEOUT_MS);
        draft = await callTweetAiProvider({
          onFallback: () => { usedFallback = true; },
          modelId,
          env,
          eventName: context.eventName,
          days: context.days,
          halls: context.halls,
          tweetUrl: scrapedMeta?.url ?? parsedTweetUrl?.canonicalUrl ?? genericPublicUrl ?? null,
          tweetAuthorName: scrapedMeta?.authorName ?? null,
          tweetAuthorHandle: scrapedMeta?.authorHandle ?? null,
          tweetText: scrapedMeta?.text ?? null,
          manualText: hasManualText ? manualText : null,
          userPurchaseNote: hasUserNote ? userPurchaseNote : null,
          images: promptImages,
          includeVision: effectiveIncludeVision,
          platformSettings,
          fetchImpl,
          timeoutMs: providerTimeoutMs,
          signal: request.signal,
        });
      } catch (providerErr) {
        await refundQuota(service, reservationId);
        if (providerErr instanceof HttpError) throw providerErr;
        const diagnostics = providerErr instanceof TweetAiProviderError
          ? providerErr.diagnostics
          : [{ stage: 'unknown' }];
        console.error('[tweet-ai-autofill] provider call failed', { modelId, diagnostics });
        if (request.signal?.aborted) {
          throw new HttpError(499, 'request_aborted', 'Request was cancelled.');
        }
        throw new HttpError(502, 'ai_provider_failed', MSG_PROVIDER_FAILED);
      }

      if (request.signal?.aborted) {
        await refundQuota(service, reservationId);
        throw new HttpError(499, 'request_aborted', 'Request was cancelled.');
      }

      const cachedPayload = canUseParseCache && !usedFallback
        ? {
          ...draft,
          _imageSourceUrls: fetchedSourceUrls,
          ...(hasOutOfScopeAiLocation(draft) ? { _outOfScopeLocation: true } : {}),
        }
        : null;

      const finalizeRes = await Promise.resolve().then(() => service.rpc('tweet_ai_finalize_quota', {
        p_reservation_id: reservationId,
        p_tweet_status_id: canUseParseCache && parsedTweetUrl ? parsedTweetUrl.statusId : null,
        p_has_user_note: hasUserNote,
        p_has_custom_images: hasCustomImages,
        p_parse_payload: cachedPayload,
        p_cache_ttl_seconds: CACHE_TTL_SECONDS,
        p_context_hash: parseContextHash,
      })).catch(() => null);
      if (!finalizeRes || finalizeRes.error || !isRecord(finalizeRes.data)
          || finalizeRes.data.reservationId !== reservationId || finalizeRes.data.status !== 'committed') {
        await refundQuota(service, reservationId);
        throw new HttpError(503, 'unavailable', MSG_UNAVAILABLE);
      }

      const updatedQuota = mergeUpdatedQuota(context.quota, reserveRes.data, finalizeRes.data);
      const boothMatch = await bestEffortMatchBooth(service, actor, context.teamId, context.eventId, draft, context.portalLinkId);

      return reply({
        status: 'ok',
        cacheHit: false,
        scrapeSourceTier,
        modelId,
        includeVision: effectiveIncludeVision,
        tweet: scrapedMeta,
        draft,
        boothMatch,
        fetchedImages,
        quota: updatedQuota,
      });
    } catch (cause) {
      const error = cause instanceof HttpError ? cause : new HttpError(503, 'unavailable', MSG_UNAVAILABLE);
      return reply({ code: error.code, error: error.message }, error.status);
    }
  };
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  const { createClient } = await import('npm:@supabase/supabase-js@2.118.0');
  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const auth = { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false };
  const service = url && serviceKey && anonKey ? createClient(url, serviceKey, { auth }) : null;
  Deno.serve(createTweetAiAutofillHandler({
    service,
    caller: (jwt: string) => createClient(url!, anonKey!, {
      auth,
      global: { headers: { Authorization: `Bearer ${jwt}` } },
    }),
    env: Deno.env,
  }));
}
