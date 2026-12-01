import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeBoothInfoUrl } from './booth-info-url.ts';
import { parseCloudConfig } from './cloud-config.ts';
import { withFieldRequestDeadline } from './field-operations.ts';

export const TWEET_AI_FUNCTION = 'tweet-ai-autofill';
export const TWEET_AI_MODELS = ['agnes', 'gemini', 'openai', 'kimi'] as const;
export type TweetAiModelId = (typeof TWEET_AI_MODELS)[number];
export const TWEET_AI_MODEL_LABELS: Readonly<Record<TweetAiModelId, string>> = Object.freeze({
  agnes: 'Agnes AI',
  gemini: 'Gemini Flash',
  openai: 'GPT-4.1 mini',
  kimi: 'Kimi Vision',
});

export type TweetAiImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type TweetAiScrapeSourceTier = 'fxtwitter' | 'syndication' | 'vxtwitter' | 'x_api_v2' | 'cache' | 'manual';

export type ParsedTweetAutofillUrl = {
  statusId: string;
  canonicalUrl: string;
  username: string | null;
};

export type TweetAiCropBox = {
  imageIndex: number;
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
};

export type TweetAiModelOption = {
  id: TweetAiModelId;
  label: string;
  supportsVision: boolean;
};

export type TweetAiQuotaSummary = {
  monthlyLimit: number;
  usedCalls: number;
  remainingCalls: number;
  usageYm: string;
  hourlyLimit: number;
  hourlyUsed: number;
  totalLimit: number | null;
  totalUsed: number | null;
};

export type TweetAiCapabilities = {
  enabled: boolean;
  denyReason: string | null;
  allowVision: boolean;
  allowCatalogImageUpload: boolean;
  models: TweetAiModelOption[];
  quota: TweetAiQuotaSummary;
};

export type TweetAiParsedProduct = {
  name: string;
  referenceUnitPriceMinor: number | null;
  purchaseLimitText: string | null;
  selected: boolean;
  quantity: number;
  cropBox: TweetAiCropBox | null;
};

export type TweetAiParsedDraft = {
  eventDay: string | null;
  hallId: string | null;
  hallName: string | null;
  boothCode: string | null;
  circleName: string | null;
  boothNotice: string | null;
  products: TweetAiParsedProduct[];
};

export type TweetAiBoothMatch = {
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

export type TweetAiFetchedImage = {
  index: number;
  sourceUrl: string;
  mimeType: TweetAiImageMimeType;
  byteSize: number;
  dataBase64: string;
};

export type TweetAiScrapedTweetMeta = {
  statusId: string;
  url: string;
  authorName: string | null;
  authorHandle: string | null;
  text: string;
};

export type TweetAiParseResult =
  | {
      status: 'ok';
      cacheHit: boolean;
      scrapeSourceTier: TweetAiScrapeSourceTier;
      modelId: TweetAiModelId;
      includeVision: boolean;
      tweet: TweetAiScrapedTweetMeta | null;
      draft: TweetAiParsedDraft;
      boothMatch: TweetAiBoothMatch | null;
      fetchedImages: TweetAiFetchedImage[];
      quota: TweetAiQuotaSummary;
    }
  | {
      status: 'scrape_unavailable';
      tweetUrl: string;
      tweetStatusId: string;
      scrapeError: string;
      quota: TweetAiQuotaSummary;
    };

export type TweetAiAuthScope =
  | { kind: 'member'; teamId: string; eventId: string; accessToken?: string }
  | { kind: 'customer_portal'; token: string };

export type TweetAiManualImageInput = {
  mimeType: TweetAiImageMimeType;
  dataBase64: string;
  name?: string;
};

export type TweetAiParseInput = {
  modelId: TweetAiModelId;
  includeVision?: boolean;
  tweetUrl?: string | null;
  manualText?: string | null;
  manualImages?: readonly TweetAiManualImageInput[];
  userPurchaseNote?: string | null;
};

export class TweetAiAutofillError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'TweetAiAutofillError';
    this.code = code;
    this.status = status;
  }
}

const MAX_URL_LENGTH = 2048;
const MAX_FETCHED_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_FETCHED_IMAGES = 4;
const MAX_MANUAL_TEXT_CHARS = 8000;
const MAX_PURCHASE_NOTE_CHARS = 2000;
const MAX_PRODUCTS = 50;
const MIN_CROP_SPAN = 10;

const CONTROL_OR_SURROGATE_RE = /[\u0000-\u001F\u007F-\u009F\uD800-\uDFFF]/u;
const INVALID_URL_CHARS_RE = /[\s\u3000\u0000-\u001F\u007F-\u009F\uD800-\uDFFF\\]/u;
const HTTP_AUTHORITY_RE = /^https?:\/\/([^/?#]+)(?:[/?#]|$)/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_TOKEN_RE = /^[0-9a-fA-F]{64}$/;
const STATUS_ID_RE = /^\d{1,30}$/;
const X_USERNAME_RE = /^[A-Za-z0-9_]{1,30}$/;
const USAGE_YM_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const CALENDAR_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const BASE64_LINEAR_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_IMAGE_BASE64_LENGTH = Math.ceil(MAX_FETCHED_IMAGE_BYTES / 3) * 4;

const ALLOWED_TWEET_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
]);

const RESERVED_X_USERNAMES = new Set([
  'home',
  'explore',
  'search',
  'notifications',
  'messages',
  'i',
  'intent',
  'share',
  'settings',
  'compose',
  'hashtag',
  'login',
  'signup',
  'tos',
  'privacy',
  'jobs',
  'about',
]);

const SCRAPE_SOURCE_TIERS = new Set<TweetAiScrapeSourceTier>([
  'fxtwitter',
  'syndication',
  'vxtwitter',
  'x_api_v2',
  'cache',
  'manual',
]);

const IMAGE_MIME_EXTENSIONS: Readonly<Record<TweetAiImageMimeType, string>> = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
});

const aiCloudConfig = parseCloudConfig({
  VITE_SUPABASE_URL: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_SUPABASE_URL
    : undefined,
  VITE_SUPABASE_PUBLISHABLE_KEY: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
    : undefined,
  VITE_APP_ENVIRONMENT: typeof import.meta.env === 'object' && import.meta.env !== null
    ? import.meta.env.VITE_APP_ENVIRONMENT
    : undefined,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(message);
  return value;
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

function isCalendarDay(value: unknown): value is string {
  if (typeof value !== 'string' || !CALENDAR_DAY_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value && !value.startsWith('0000');
}

function isAllowedImageMime(value: unknown): value is TweetAiImageMimeType {
  return value === 'image/jpeg' || value === 'image/png' || value === 'image/webp';
}

function isSafePbsImageUrl(value: string): boolean {
  if (!value || value.length > MAX_URL_LENGTH || INVALID_URL_CHARS_RE.test(value)) return false;
  const match = HTTP_AUTHORITY_RE.exec(value);
  if (!match || match[1].includes('@') || match[1].includes(':')) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'pbs.twimg.com' || parsed.port !== '') {
    return false;
  }
  if (parsed.username || parsed.password) return false;
  if (/(?:^|\/)\.\.(?:\/|$)/i.test(value) || /%2e/i.test(parsed.pathname)) return false;
  return parsed.pathname.startsWith('/media/')
    || parsed.pathname.startsWith('/tweet_video_thumb/')
    || parsed.pathname.startsWith('/ext_tw_video_thumb/')
    || parsed.pathname.startsWith('/amplify_video_thumb/');
}

function isValidCompactBase64(compact: string): boolean {
  if (compact.length === 0 || compact.length % 4 !== 0 || compact.length > MAX_IMAGE_BASE64_LENGTH) {
    return false;
  }
  return BASE64_LINEAR_RE.test(compact);
}

function isValidBase64Payload(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0) return false;
  const compact = value.replace(/\s+/g, '');
  return isValidCompactBase64(compact);
}

function decodeBase64ToBytes(rawBase64: string): Uint8Array {
  const compact = rawBase64.replace(/\s+/g, '');
  if (!isValidCompactBase64(compact)) {
    throw new Error('图片编码数据无效。');
  }
  const binary = atob(compact);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function sniffStrictImageMime(bytes: Uint8Array): TweetAiImageMimeType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12
    && bytes[0] === 0x52
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x46
    && bytes[8] === 0x57
    && bytes[9] === 0x45
    && bytes[10] === 0x42
    && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export function isTweetAiModelId(value: unknown): value is TweetAiModelId {
  return typeof value === 'string' && (TWEET_AI_MODELS as readonly string[]).includes(value);
}

export function normalizeAllowedAiModels(models: readonly string[]): TweetAiModelId[] {
  const selected = new Set<TweetAiModelId>();
  for (const model of models) {
    if (isTweetAiModelId(model)) selected.add(model);
  }
  return TWEET_AI_MODELS.filter(id => selected.has(id));
}

export function parseTweetAutofillUrl(raw: string | null | undefined): ParsedTweetAutofillUrl | null {
  if (typeof raw !== 'string') return null;
  if (CONTROL_OR_SURROGATE_RE.test(raw)) return null;
  const trimmed = raw.replace(/^[ \u3000]+|[ \u3000]+$/g, '');
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || INVALID_URL_CHARS_RE.test(trimmed)) return null;

  const authorityMatch = HTTP_AUTHORITY_RE.exec(trimmed);
  if (!authorityMatch) return null;
  const authority = authorityMatch[1];
  if (authority.includes('@') || authority.includes(':')) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.port !== '' || parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_TWEET_HOSTS.has(host)) return null;
  if (parsed.href.length > MAX_URL_LENGTH) return null;

  const schemeEnd = trimmed.indexOf('://');
  const rawPath = trimmed.slice(schemeEnd + 3 + authority.length).split(/[?#]/, 1)[0];
  if (/(?:^|\/)\.\.(?:\/|$)/i.test(rawPath) || /%2e/i.test(rawPath)) return null;

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (
    segments.length >= 4
    && segments[0].toLowerCase() === 'i'
    && segments[1].toLowerCase() === 'web'
    && (segments[2].toLowerCase() === 'status' || segments[2].toLowerCase() === 'statuses')
    && STATUS_ID_RE.test(segments[3])
  ) {
    const statusId = segments[3];
    return {
      statusId,
      canonicalUrl: `https://x.com/i/web/status/${statusId}`,
      username: null,
    };
  }

  if (
    segments.length >= 3
    && (segments[1].toLowerCase() === 'status' || segments[1].toLowerCase() === 'statuses')
    && STATUS_ID_RE.test(segments[2])
  ) {
    const candidateUser = segments[0];
    const statusId = segments[2];
    if (candidateUser.toLowerCase() === 'i') {
      return {
        statusId,
        canonicalUrl: `https://x.com/i/web/status/${statusId}`,
        username: null,
      };
    }
    if (!X_USERNAME_RE.test(candidateUser) || RESERVED_X_USERNAMES.has(candidateUser.toLowerCase())) {
      return null;
    }
    return {
      statusId,
      canonicalUrl: `https://x.com/${candidateUser}/status/${statusId}`,
      username: candidateUser,
    };
  }

  return null;
}

export function validateTweetAiCropBox(value: unknown, imageCount?: number): TweetAiCropBox | null {
  if (!isRecord(value)) return null;
  if (imageCount !== undefined && (!Number.isSafeInteger(imageCount) || imageCount < 0)) {
    return null;
  }
  const { imageIndex, ymin, xmin, ymax, xmax } = value;
  if (typeof imageIndex !== 'number' || !Number.isSafeInteger(imageIndex) || imageIndex < 0) {
    return null;
  }
  if (imageCount !== undefined && imageIndex >= imageCount) {
    return null;
  }
  if (
    typeof ymin !== 'number' || !Number.isFinite(ymin)
    || typeof xmin !== 'number' || !Number.isFinite(xmin)
    || typeof ymax !== 'number' || !Number.isFinite(ymax)
    || typeof xmax !== 'number' || !Number.isFinite(xmax)
  ) {
    return null;
  }
  const clampedYmin = Math.round(Math.min(1000, Math.max(0, ymin)));
  const clampedXmin = Math.round(Math.min(1000, Math.max(0, xmin)));
  const clampedYmax = Math.round(Math.min(1000, Math.max(0, ymax)));
  const clampedXmax = Math.round(Math.min(1000, Math.max(0, xmax)));
  if (
    clampedYmin >= clampedYmax
    || clampedXmin >= clampedXmax
    || clampedYmax - clampedYmin < MIN_CROP_SPAN
    || clampedXmax - clampedXmin < MIN_CROP_SPAN
  ) {
    return null;
  }
  return {
    imageIndex,
    ymin: clampedYmin,
    xmin: clampedXmin,
    ymax: clampedYmax,
    xmax: clampedXmax,
  };
}

export function clampTweetAiCropBox(box: TweetAiCropBox, imageCount?: number): TweetAiCropBox | null {
  return validateTweetAiCropBox(box, imageCount);
}

export function cropBoxToNormalizedRect(
  box: TweetAiCropBox,
  paddingRatio = 0,
): { x: number; y: number; width: number; height: number } {
  const clamped = clampTweetAiCropBox(box);
  if (!clamped) {
    throw new RangeError('裁切区域坐标无效。');
  }
  const safePadding = typeof paddingRatio === 'number' && Number.isFinite(paddingRatio) && paddingRatio > 0
    ? Math.min(0.5, paddingRatio)
    : 0;
  const spanX = clamped.xmax - clamped.xmin;
  const spanY = clamped.ymax - clamped.ymin;
  if (safePadding === 0) {
    return {
      x: clamped.xmin / 1000,
      y: clamped.ymin / 1000,
      width: spanX / 1000,
      height: spanY / 1000,
    };
  }
  const padX = spanX * safePadding;
  const padY = spanY * safePadding;
  const x0 = Math.max(0, clamped.xmin - padX) / 1000;
  const y0 = Math.max(0, clamped.ymin - padY) / 1000;
  const x1 = Math.min(1000, clamped.xmax + padX) / 1000;
  const y1 = Math.min(1000, clamped.ymax + padY) / 1000;
  return {
    x: x0,
    y: y0,
    width: Math.max(0, x1 - x0),
    height: Math.max(0, y1 - y0),
  };
}

function decodeQuotaSummary(raw: unknown, message: string): TweetAiQuotaSummary {
  const row = asRecord(raw, message);
  if (
    !isNonNegativeSafeInt(row.monthlyLimit)
    || !isNonNegativeSafeInt(row.usedCalls)
    || !isNonNegativeSafeInt(row.remainingCalls)
    || typeof row.usageYm !== 'string' || !USAGE_YM_RE.test(row.usageYm)
    || !isNonNegativeSafeInt(row.hourlyLimit)
    || !isNonNegativeSafeInt(row.hourlyUsed)
    || (row.totalLimit !== null && !isNonNegativeSafeInt(row.totalLimit))
    || (row.totalUsed !== null && !isNonNegativeSafeInt(row.totalUsed))
  ) {
    throw new Error(message);
  }
  return {
    monthlyLimit: row.monthlyLimit,
    usedCalls: row.usedCalls,
    remainingCalls: row.remainingCalls,
    usageYm: row.usageYm,
    hourlyLimit: row.hourlyLimit,
    hourlyUsed: row.hourlyUsed,
    totalLimit: row.totalLimit,
    totalUsed: row.totalUsed,
  };
}

export function decodeTweetAiCapabilities(raw: unknown): TweetAiCapabilities {
  const message = 'AI 填单能力信息无法识别，请刷新后重试。';
  const row = asRecord(raw, message);
  const denyReason = row.denyReason === undefined ? null : row.denyReason;
  if (
    typeof row.enabled !== 'boolean'
    || (denyReason !== null && typeof denyReason !== 'string')
    || typeof row.allowVision !== 'boolean'
    || typeof row.allowCatalogImageUpload !== 'boolean'
    || !Array.isArray(row.models)
    || row.models.length > TWEET_AI_MODELS.length
  ) {
    throw new Error(message);
  }
  const seen = new Set<TweetAiModelId>();
  const models: TweetAiModelOption[] = row.models.map(entry => {
    const item = asRecord(entry, message);
    if (
      !isTweetAiModelId(item.id)
      || seen.has(item.id)
      || typeof item.label !== 'string' || !item.label.trim()
      || typeof item.supportsVision !== 'boolean'
    ) {
      throw new Error(message);
    }
    seen.add(item.id);
    return {
      id: item.id,
      label: item.label.trim(),
      supportsVision: item.supportsVision,
    };
  });
  const quota = decodeQuotaSummary(row.quota, message);
  return {
    enabled: row.enabled,
    denyReason,
    allowVision: row.allowVision,
    allowCatalogImageUpload: row.allowCatalogImageUpload,
    models,
    quota,
  };
}

function decodeNullableString(value: unknown, message: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw new Error(message);
  return value;
}

function decodeScrapedTweetMeta(raw: unknown, message: string): TweetAiScrapedTweetMeta | null {
  if (raw === null || raw === undefined) return null;
  const row = asRecord(raw, message);
  if (
    typeof row.statusId !== 'string' || !STATUS_ID_RE.test(row.statusId)
    || typeof row.url !== 'string' || !parseTweetAutofillUrl(row.url)
    || (row.authorName !== null && row.authorName !== undefined && typeof row.authorName !== 'string')
    || (row.authorHandle !== null && row.authorHandle !== undefined && typeof row.authorHandle !== 'string')
    || typeof row.text !== 'string'
  ) {
    throw new Error(message);
  }
  return {
    statusId: row.statusId,
    url: row.url,
    authorName: row.authorName ?? null,
    authorHandle: row.authorHandle ?? null,
    text: row.text,
  };
}

function decodeFetchedImages(raw: unknown, message: string): TweetAiFetchedImage[] {
  if (!Array.isArray(raw) || raw.length > MAX_FETCHED_IMAGES) {
    throw new Error(message);
  }
  const seenIndices = new Set<number>();
  return raw.map(entry => {
    const item = asRecord(entry, message);
    if (
      !isNonNegativeSafeInt(item.index)
      || seenIndices.has(item.index)
      || typeof item.sourceUrl !== 'string'
      || !(isSafePbsImageUrl(item.sourceUrl) || item.sourceUrl === '')
      || !isAllowedImageMime(item.mimeType)
      || !isNonNegativeSafeInt(item.byteSize) || item.byteSize < 1 || item.byteSize > MAX_FETCHED_IMAGE_BYTES
      || !isValidBase64Payload(item.dataBase64)
    ) {
      throw new Error(message);
    }
    seenIndices.add(item.index);
    return {
      index: item.index,
      sourceUrl: item.sourceUrl,
      mimeType: item.mimeType,
      byteSize: item.byteSize,
      dataBase64: item.dataBase64,
    };
  });
}

function decodeParsedDraft(raw: unknown, message: string): TweetAiParsedDraft {
  const row = asRecord(raw, message);
  const eventDay = row.eventDay === undefined ? null : row.eventDay;
  const hallId = row.hallId === undefined ? null : row.hallId;
  if (
    (eventDay !== null && !isCalendarDay(eventDay))
    || (hallId !== null && !isUuid(hallId))
    || !Array.isArray(row.products)
    || row.products.length > MAX_PRODUCTS
  ) {
    throw new Error(message);
  }
  const products: TweetAiParsedProduct[] = row.products.map(entry => {
    const item = asRecord(entry, message);
    const referenceUnitPriceMinor = item.referenceUnitPriceMinor === undefined ? null : item.referenceUnitPriceMinor;
    const purchaseLimitText = decodeNullableString(item.purchaseLimitText, message);
    if (
      typeof item.name !== 'string' || !item.name.trim()
      || (referenceUnitPriceMinor !== null && !isNonNegativeSafeInt(referenceUnitPriceMinor))
      || typeof item.selected !== 'boolean'
      || typeof item.quantity !== 'number' || !Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 1_000_000
    ) {
      throw new Error(message);
    }
    let cropBox: TweetAiCropBox | null = null;
    if (item.cropBox !== null && item.cropBox !== undefined) {
      cropBox = validateTweetAiCropBox(item.cropBox, MAX_FETCHED_IMAGES);
      if (!cropBox) throw new Error(message);
    }
    return {
      name: item.name.trim(),
      referenceUnitPriceMinor,
      purchaseLimitText,
      selected: item.selected,
      quantity: item.quantity,
      cropBox,
    };
  });

  return {
    eventDay,
    hallId,
    hallName: decodeNullableString(row.hallName, message),
    boothCode: decodeNullableString(row.boothCode, message),
    circleName: decodeNullableString(row.circleName, message),
    boothNotice: decodeNullableString(row.boothNotice, message),
    products,
  };
}

function decodeBoothMatch(raw: unknown, message: string): TweetAiBoothMatch | null {
  if (raw === null || raw === undefined) return null;
  const row = asRecord(raw, message);
  const boothId = row.boothId === undefined ? null : row.boothId;
  const joinedBoothId = row.joinedBoothId === undefined ? null : row.joinedBoothId;
  const hallId = row.hallId === undefined ? null : row.hallId;
  const eventDay = row.eventDay === undefined ? null : row.eventDay;
  if (
    typeof row.matched !== 'boolean'
    || (boothId !== null && !isUuid(boothId))
    || (joinedBoothId !== null && !isUuid(joinedBoothId))
    || (hallId !== null && !isUuid(hallId))
    || (eventDay !== null && !isCalendarDay(eventDay))
    || typeof row.hasCatalogImages !== 'boolean'
  ) {
    throw new Error(message);
  }
  let existingBoothInfoUrl: string | null = null;
  if (row.existingBoothInfoUrl !== null && row.existingBoothInfoUrl !== undefined) {
    if (typeof row.existingBoothInfoUrl !== 'string') throw new Error(message);
    if (row.existingBoothInfoUrl.trim()) {
      const normalized = normalizeBoothInfoUrl(row.existingBoothInfoUrl);
      if (!normalized) throw new Error(message);
      existingBoothInfoUrl = normalized;
    }
  }
  return {
    matched: row.matched,
    boothId,
    joinedBoothId,
    hallId,
    hallName: decodeNullableString(row.hallName, message),
    eventDay,
    boothCode: decodeNullableString(row.boothCode, message),
    existingBoothName: decodeNullableString(row.existingBoothName, message),
    existingBoothInfoUrl,
    hasCatalogImages: row.hasCatalogImages,
  };
}

export function decodeTweetAiParseResult(raw: unknown): TweetAiParseResult {
  const message = 'AI 推文解析结果无法识别，请重试。';
  const row = asRecord(raw, message);
  if (row.status === 'scrape_unavailable') {
    if (
      typeof row.tweetUrl !== 'string' || !parseTweetAutofillUrl(row.tweetUrl)
      || typeof row.tweetStatusId !== 'string' || !STATUS_ID_RE.test(row.tweetStatusId)
      || typeof row.scrapeError !== 'string' || !row.scrapeError.trim()
    ) {
      throw new Error(message);
    }
    return {
      status: 'scrape_unavailable',
      tweetUrl: row.tweetUrl,
      tweetStatusId: row.tweetStatusId,
      scrapeError: row.scrapeError,
      quota: decodeQuotaSummary(row.quota, message),
    };
  }
  if (row.status === 'ok') {
    if (
      typeof row.cacheHit !== 'boolean'
      || typeof row.scrapeSourceTier !== 'string' || !SCRAPE_SOURCE_TIERS.has(row.scrapeSourceTier as TweetAiScrapeSourceTier)
      || !isTweetAiModelId(row.modelId)
      || typeof row.includeVision !== 'boolean'
    ) {
      throw new Error(message);
    }
    const fetchedImages = decodeFetchedImages(row.fetchedImages, message);
    const draft = decodeParsedDraft(row.draft, message);
    const tweet = decodeScrapedTweetMeta(row.tweet, message);
    const boothMatch = decodeBoothMatch(row.boothMatch, message);
    const quota = decodeQuotaSummary(row.quota, message);
    return {
      status: 'ok',
      cacheHit: row.cacheHit,
      scrapeSourceTier: row.scrapeSourceTier as TweetAiScrapeSourceTier,
      modelId: row.modelId,
      includeVision: row.includeVision,
      tweet,
      draft,
      boothMatch,
      fetchedImages,
      quota,
    };
  }
  throw new Error(message);
}

function resolveFunctionsEndpoint(client: SupabaseClient, functionName: string): { endpoint: string; apikey: string | null } {
  const bag = client as unknown as Record<string, unknown>;
  let functionsBase: string | null = null;
  if (typeof bag.functionsUrl === 'string' && bag.functionsUrl) {
    functionsBase = bag.functionsUrl;
  } else if (bag.functionsUrl instanceof URL) {
    functionsBase = bag.functionsUrl.toString();
  } else if (typeof bag.supabaseUrl === 'string' && bag.supabaseUrl) {
    functionsBase = new URL('functions/v1', bag.supabaseUrl.replace(/\/?$/, '/')).toString();
  } else if (aiCloudConfig.status === 'configured') {
    functionsBase = new URL('functions/v1', aiCloudConfig.url.replace(/\/?$/, '/')).toString();
  }
  if (!functionsBase) {
    throw new TweetAiAutofillError('unavailable', 503, '未配置云端服务地址，暂不可使用 AI 填单。');
  }
  const apikey = typeof bag.supabaseKey === 'string' && bag.supabaseKey
    ? bag.supabaseKey
    : aiCloudConfig.status === 'configured'
      ? aiCloudConfig.publishableKey
      : null;
  return {
    endpoint: functionsBase.replace(/\/$/, '') + '/' + functionName,
    apikey,
  };
}

function mapHttpError(status: number, rawCode: unknown): TweetAiAutofillError {
  const code = typeof rawCode === 'string' && rawCode.trim() ? rawCode.trim() : `http_${status}`;
  if (status === 401 || code === 'unauthorized') {
    return new TweetAiAutofillError('unauthorized', 401, '登录状态已失效，请重新登录后再试。');
  }
  if (code === 'read_only') {
    return new TweetAiAutofillError('read_only', status, '当前分享链接为只读模式，无法使用 AI 解析填单。');
  }
  if (code === 'event_closed') {
    return new TweetAiAutofillError('event_closed', status, '活动已结束或已归档，无法使用 AI 解析填单。');
  }
  if (code === 'cutoff_locked' || code === 'locked') {
    return new TweetAiAutofillError(code, status, '当前活动或分享链接已锁定，暂不可使用 AI 解析填单。');
  }
  if (code === 'policy_disabled' || code === 'ai_disabled' || code === 'team_ai_disabled' || code === 'allow_add_disabled' || code === 'no_models_configured') {
    return new TweetAiAutofillError(code, status, '当前活动或分享链接未开放 AI 解析填单功能。');
  }
  if (status === 403 || code === 'access_denied') {
    return new TweetAiAutofillError('access_denied', 403, '当前无权使用 AI 解析填单功能，请核对权限或分享链接状态。');
  }
  if (code === 'invalid_tweet_url') {
    return new TweetAiAutofillError('invalid_tweet_url', 400, '请输入有效的 X / Twitter 推文链接。');
  }
  if (code === 'model_unavailable') {
    return new TweetAiAutofillError('model_unavailable', 400, '当前所选 AI 模型不可用，请切换其他模型后重试。');
  }
  if (status === 400 || code === 'invalid_request') {
    return new TweetAiAutofillError('invalid_request', 400, 'AI 解析请求参数无效，请检查推文链接、文字或图片后重试。');
  }
  if (status === 413 || code === 'file_too_large' || code === 'payload_too_large') {
    return new TweetAiAutofillError('file_too_large', 413, '上传的品书图片体积过大，请缩小后重试。');
  }
  if (status === 415 || code === 'unsupported_media_type') {
    return new TweetAiAutofillError('unsupported_media_type', 415, '仅支持 JPEG、PNG 或 WebP 格式的品书图片。');
  }
  if (code === 'rate_limited') {
    return new TweetAiAutofillError('rate_limited', 429, 'AI 解析请求过于频繁，请稍后再试。');
  }
  if (status === 429 || code === 'quota_exceeded') {
    return new TweetAiAutofillError('quota_exceeded', 429, '本月团队 AI 解析额度或链接配额已用尽。');
  }
  if (status === 502 || code === 'ai_provider_failed') {
    return new TweetAiAutofillError('ai_provider_failed', 502, 'AI 模型解析失败，本次未扣除配额，请稍后重试或切换模型。');
  }
  return new TweetAiAutofillError(code, status, 'AI 解析服务暂时不可用，请稍后重试。');
}

async function resolveScopeAuth(
  client: SupabaseClient,
  scope: TweetAiAuthScope,
): Promise<{ headers: Headers; credentials?: RequestCredentials; bodyScope: Record<string, unknown> }> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (scope.kind === 'customer_portal') {
    if (typeof scope.token !== 'string' || !HEX_TOKEN_RE.test(scope.token)) {
      throw new TweetAiAutofillError('access_denied', 403, '此分享链接无效、已过期或已被主办团队撤销。');
    }
    headers.set('x-customer-portal-token', scope.token.toLowerCase());
    return { headers, credentials: 'omit', bodyScope: {} };
  }
  if (scope.kind === 'member') {
    if (!isUuid(scope.teamId) || !isUuid(scope.eventId)) {
      throw new TweetAiAutofillError('invalid_request', 400, '团队或活动编号无效。');
    }
    let jwt = typeof scope.accessToken === 'string' && scope.accessToken.trim() ? scope.accessToken.trim() : null;
    if (!jwt) {
      const { data, error } = await client.auth.getSession();
      if (error || !data.session?.access_token) {
        throw new TweetAiAutofillError('unauthorized', 401, '登录状态已失效，请重新登录后再试。');
      }
      jwt = data.session.access_token;
    }
    headers.set('Authorization', `Bearer ${jwt}`);
    return {
      headers,
      bodyScope: { teamId: scope.teamId, eventId: scope.eventId },
    };
  }
  throw new TweetAiAutofillError('invalid_request', 400, 'AI 鉴权作用域无效。');
}

async function invokeTweetAiEdge(
  client: SupabaseClient,
  scope: TweetAiAuthScope,
  payload: Record<string, unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<unknown> {
  const lifetime = signal ?? new AbortController().signal;
  lifetime.throwIfAborted();
  const { endpoint, apikey } = resolveFunctionsEndpoint(client, TWEET_AI_FUNCTION);
  const { headers, credentials, bodyScope } = await resolveScopeAuth(client, scope);
  lifetime.throwIfAborted();
  if (apikey) headers.set('apikey', apikey);

  return withFieldRequestDeadline(lifetime, async deadline => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: deadline,
      redirect: 'error',
      ...(credentials ? { credentials } : {}),
      body: JSON.stringify({ ...bodyScope, ...payload }),
    });
    const row: unknown = await response.json().catch(() => null);
    deadline.throwIfAborted();
    if (!response.ok) {
      throw mapHttpError(response.status, isRecord(row) ? row.code : null);
    }
    return row;
  }, timeoutMs);
}

export async function fetchTweetAiCapabilities(
  client: SupabaseClient,
  scope: TweetAiAuthScope,
  signal?: AbortSignal,
): Promise<TweetAiCapabilities> {
  const row = await invokeTweetAiEdge(client, scope, { action: 'capabilities' }, 15_000, signal);
  return decodeTweetAiCapabilities(row);
}

export async function parseTweetAiAutofill(
  client: SupabaseClient,
  scope: TweetAiAuthScope,
  input: TweetAiParseInput,
  signal?: AbortSignal,
): Promise<TweetAiParseResult> {
  if (!isTweetAiModelId(input.modelId)) {
    throw new TweetAiAutofillError('invalid_request', 400, '请选择有效的 AI 模型。');
  }
  if (input.includeVision !== undefined && typeof input.includeVision !== 'boolean') {
    throw new TweetAiAutofillError('invalid_request', 400, '图片识别开关参数无效。');
  }

  let canonicalTweetUrl: string | undefined;
  if (input.tweetUrl !== undefined && input.tweetUrl !== null) {
    if (typeof input.tweetUrl !== 'string') {
      throw new TweetAiAutofillError('invalid_tweet_url', 400, '请输入有效的 X / Twitter 推文链接。');
    }
    const trimmedUrl = input.tweetUrl.trim();
    if (trimmedUrl) {
      const parsed = parseTweetAutofillUrl(trimmedUrl);
      if (!parsed) {
        throw new TweetAiAutofillError('invalid_tweet_url', 400, '请输入有效的 X / Twitter 推文链接。');
      }
      canonicalTweetUrl = parsed.canonicalUrl;
    }
  }

  let manualText: string | undefined;
  if (input.manualText !== undefined && input.manualText !== null) {
    if (typeof input.manualText !== 'string' || [...input.manualText].length > MAX_MANUAL_TEXT_CHARS) {
      throw new TweetAiAutofillError('invalid_request', 400, '手动粘贴的推文内容不能超过 8000 个字符。');
    }
    const trimmed = input.manualText.trim();
    if (trimmed) manualText = trimmed;
  }

  let userPurchaseNote: string | undefined;
  if (input.userPurchaseNote !== undefined && input.userPurchaseNote !== null) {
    if (typeof input.userPurchaseNote !== 'string' || [...input.userPurchaseNote].length > MAX_PURCHASE_NOTE_CHARS) {
      throw new TweetAiAutofillError('invalid_request', 400, '购买附文不能超过 2000 个字符。');
    }
    const trimmed = input.userPurchaseNote.trim();
    if (trimmed) userPurchaseNote = trimmed;
  }

  let manualImages: TweetAiManualImageInput[] | undefined;
  if (input.manualImages !== undefined) {
    if (!Array.isArray(input.manualImages) || input.manualImages.length > MAX_FETCHED_IMAGES) {
      throw new TweetAiAutofillError('invalid_request', 400, '最多可上传 4 张品书图片进行识别。');
    }
    if (input.manualImages.length > 0) {
      manualImages = input.manualImages.map(image => {
        if (!isRecord(image) || !isAllowedImageMime(image.mimeType) || !isValidBase64Payload(image.dataBase64)) {
          throw new TweetAiAutofillError('unsupported_media_type', 415, '仅支持 JPEG、PNG 或 WebP 格式的品书图片。');
        }
        return {
          mimeType: image.mimeType,
          dataBase64: image.dataBase64,
          ...(typeof image.name === 'string' && image.name.trim() ? { name: image.name.trim().slice(0, 120) } : {}),
        };
      });
    }
  }

  if (!canonicalTweetUrl && !manualText && !manualImages?.length) {
    throw new TweetAiAutofillError('invalid_request', 400, '请提供有效的推文链接、推文文字或品书图片。');
  }

  const payload: Record<string, unknown> = {
    action: 'parse',
    modelId: input.modelId,
    includeVision: input.includeVision ?? true,
    ...(canonicalTweetUrl ? { tweetUrl: canonicalTweetUrl } : {}),
    ...(manualText ? { manualText } : {}),
    ...(manualImages ? { manualImages } : {}),
    ...(userPurchaseNote ? { userPurchaseNote } : {}),
  };

  const row = await invokeTweetAiEdge(client, scope, payload, 90_000, signal);
  return decodeTweetAiParseResult(row);
}

export function decodeFetchedTweetImageToFile(
  image: TweetAiFetchedImage,
  fileNamePrefix = 'tweet-catalog',
): File {
  if (!isRecord(image) || !isAllowedImageMime(image.mimeType) || !isNonNegativeSafeInt(image.index)) {
    throw new Error('代抓品书图元数据无效。');
  }
  const bytes = decodeBase64ToBytes(image.dataBase64);
  if (bytes.byteLength < 1 || bytes.byteLength > MAX_FETCHED_IMAGE_BYTES) {
    throw new Error('代抓品书图体积超出允许范围。');
  }
  const sniffed = sniffStrictImageMime(bytes);
  if (sniffed !== image.mimeType) {
    throw new Error('代抓品书图内容与声明格式不符。');
  }
  const cleanPrefix = (typeof fileNamePrefix === 'string' ? fileNamePrefix : '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'tweet-catalog';
  const ext = IMAGE_MIME_EXTENSIONS[image.mimeType];
  const fileName = `${cleanPrefix}-${image.index + 1}.${ext}`;
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new File([buffer], fileName, { type: image.mimeType });
}
