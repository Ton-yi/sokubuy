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
  openai: 'GPT mini',
  kimi: 'Kimi Vision',
});

export type TweetAiImageMimeType = 'image/jpeg' | 'image/png' | 'image/webp';
export type TweetAiScrapeSourceTier =
  | 'fxtwitter'
  | 'syndication'
  | 'vxtwitter'
  | 'x_api_v2'
  | 'generic_web'
  | 'direct_image'
  | 'cache'
  | 'manual';

export type ParsedTweetAutofillUrl = {
  statusId: string;
  canonicalUrl: string;
  username: string | null;
};

export type ParsedPublicAutofillUrl = {
  canonicalUrl: string;
  host: string;
};

export type ClassifiedAutofillSourceUrl =
  | ({ kind: 'tweet' } & ParsedTweetAutofillUrl)
  | ({ kind: 'generic' } & ParsedPublicAutofillUrl);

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

const MODEL_PREFERENCE_KEY = 'stallrun.tweet-ai.preferred-model';
const MODEL_PREFERENCE_EVENT = 'stallrun:tweet-ai-model';
let sessionPreferredModel: TweetAiModelId | null = null;

export function readPreferredTweetAiModel(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage.getItem(MODEL_PREFERENCE_KEY) ?? sessionPreferredModel;
  } catch {
    return sessionPreferredModel;
  }
}

export function rememberTweetAiModel(id: TweetAiModelId) {
  if (typeof window === 'undefined') return;
  sessionPreferredModel = id;
  try {
    window.localStorage.setItem(MODEL_PREFERENCE_KEY, id);
  } catch {
    // Keep the selection for this page when storage is unavailable.
  }
  window.dispatchEvent(new Event(MODEL_PREFERENCE_EVENT));
}

export function subscribeTweetAiModel(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === MODEL_PREFERENCE_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(MODEL_PREFERENCE_EVENT, listener);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(MODEL_PREFERENCE_EVENT, listener);
  };
}

export function resolveTweetAiModel(models: readonly TweetAiModelOption[], preferredId: string | null | undefined) {
  return models.find(model => model.id === preferredId)
    ?? models.find(model => model.id === 'gemini')
    ?? models[0];
}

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

export type TweetAiBoothCandidate = {
  boothId: string | null;
  joinedBoothId: string | null;
  hallId: string | null;
  hallName: string | null;
  venueName?: string | null;
  eventDay: string | null;
  boothCode: string;
  existingBoothName: string | null;
  existingBoothInfoUrl?: string | null;
  hasCatalogImages?: boolean;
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
  candidates?: readonly TweetAiBoothCandidate[];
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
  'generic_web',
  'direct_image',
  'cache',
  'manual',
]);

const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_IPV4_PART_RE = /^(?:0x[0-9a-f]+|\d+)$/i;
const STRICT_IPV4_DECIMAL_RE = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;
const BLOCKED_PUBLIC_EXACT_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);
const BLOCKED_PUBLIC_HOST_SUFFIXES = [
  'localhost',
  'localdomain',
  'local',
  'internal',
  'lan',
  'home.arpa',
  'in-addr.arpa',
  'ip6.arpa',
  'intranet',
  'corp',
  'private',
  'invalid',
  'test',
  'nip.io',
  'sslip.io',
  'xip.io',
  'localtest.me',
  'lvh.me',
] as const;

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

function parseIpv4PartNumber(part: string): number | null {
  if (!part) return null;
  let value: number;
  if (/^0x[0-9a-f]+$/i.test(part)) {
    value = Number.parseInt(part.slice(2), 16);
  } else if (/^0[0-7]+$/.test(part)) {
    value = Number.parseInt(part, 8);
  } else if (/^(?:0|[1-9]\d*)$/.test(part)) {
    value = Number.parseInt(part, 10);
  } else {
    return null;
  }
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffffffff) return null;
  return value;
}

function classifyIpv4Literal(
  raw: string,
): { kind: 'not_ipv4' } | { kind: 'invalid_ipv4' } | { kind: 'ipv4'; octets: [number, number, number, number] } {
  const host = raw.endsWith('.') ? raw.slice(0, -1) : raw;
  if (!host || host.includes('..') || host.startsWith('.')) {
    return { kind: 'invalid_ipv4' };
  }
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return { kind: 'not_ipv4' };
  if (!parts.every((part) => NUMERIC_IPV4_PART_RE.test(part))) {
    return { kind: 'not_ipv4' };
  }

  const parsedParts: number[] = [];
  for (const part of parts) {
    const n = parseIpv4PartNumber(part);
    if (n === null) return { kind: 'invalid_ipv4' };
    parsedParts.push(n);
  }

  const lastIndex = parsedParts.length - 1;
  for (let i = 0; i < lastIndex; i += 1) {
    if (parsedParts[i] > 255) return { kind: 'invalid_ipv4' };
  }
  const maxLast = 256 ** (5 - parsedParts.length) - 1;
  if (parsedParts[lastIndex] > maxLast) return { kind: 'invalid_ipv4' };

  if (parsedParts.length === 1) {
    const v = parsedParts[0];
    return { kind: 'ipv4', octets: [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff] };
  }
  if (parsedParts.length === 2) {
    const [a, rest] = parsedParts;
    return { kind: 'ipv4', octets: [a, (rest >>> 16) & 0xff, (rest >>> 8) & 0xff, rest & 0xff] };
  }
  if (parsedParts.length === 3) {
    const [a, b, rest] = parsedParts;
    return { kind: 'ipv4', octets: [a, b, (rest >>> 8) & 0xff, rest & 0xff] };
  }
  return {
    kind: 'ipv4',
    octets: [parsedParts[0], parsedParts[1], parsedParts[2], parsedParts[3]],
  };
}

function isPublicIpv4Octets([a, b, c]: [number, number, number, number]): boolean {
  if (a === 0) return false;
  if (a === 10) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 0 && c === 2) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;
  return true;
}

function parseIpv6Groups(raw: string): Uint16Array | null {
  let ip = raw.trim().toLowerCase();
  if (!ip) return null;
  if (ip.startsWith('[') || ip.endsWith(']')) {
    if (!ip.startsWith('[') || !ip.endsWith(']')) return null;
    ip = ip.slice(1, -1);
  }
  if (!ip || ip.includes('%') || /\s/.test(ip)) return null;

  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes('.')) {
    const tail = ip.slice(lastColon + 1);
    if (!STRICT_IPV4_DECIMAL_RE.test(tail)) return null;
    const octets = tail.split('.').map((part) => Number.parseInt(part, 10));
    if (octets.some((n) => !Number.isSafeInteger(n) || n < 0 || n > 255)) return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const parts = ip.split('::');
  if (parts.length > 2) return null;

  const parseSegmentList = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (parts.length === 1) {
    const groups = parseSegmentList(parts[0]);
    if (!groups || groups.length !== 8) return null;
    return Uint16Array.from(groups);
  }

  const left = parseSegmentList(parts[0]);
  const right = parseSegmentList(parts[1]);
  if (!left || !right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;

  const groups = new Uint16Array(8);
  for (let i = 0; i < left.length; i += 1) groups[i] = left[i];
  for (let i = 0; i < right.length; i += 1) groups[left.length + missing + i] = right[i];
  return groups;
}

function isPublicIpv6Groups(groups: Uint16Array): boolean {
  if ((groups[0] & 0xe000) !== 0x2000) return false;
  if (groups[0] === 0x2002) return false;
  if (groups[0] === 0x2001) {
    if (
      groups[1] === 0x0000
      || groups[1] === 0x0002
      || groups[1] === 0x0db8
      || (groups[1] & 0xfff0) === 0x0010
      || (groups[1] & 0xfff0) === 0x0020
    ) {
      return false;
    }
  }
  return true;
}

function isAllowedPublicHostname(rawHost: string): boolean {
  const lower = rawHost.toLowerCase();
  if (!lower || lower.includes('%') || INVALID_URL_CHARS_RE.test(lower)) return false;

  if (lower.startsWith('[') || lower.includes(':')) {
    const groups = parseIpv6Groups(lower);
    return groups !== null && isPublicIpv6Groups(groups);
  }

  if (lower.startsWith('.') || lower.includes('..')) return false;
  const normalized = lower.endsWith('.') ? lower.slice(0, -1) : lower;
  if (!normalized || normalized.endsWith('.') || normalized.length > 253) return false;

  const ipv4Check = classifyIpv4Literal(normalized);
  if (ipv4Check.kind === 'invalid_ipv4') return false;
  if (ipv4Check.kind === 'ipv4') return isPublicIpv4Octets(ipv4Check.octets);

  if (BLOCKED_PUBLIC_EXACT_HOSTS.has(normalized)) return false;
  if (!normalized.includes('.')) return false;

  for (const suffix of BLOCKED_PUBLIC_HOST_SUFFIXES) {
    if (normalized === suffix || normalized.endsWith(`.${suffix}`)) {
      return false;
    }
  }

  const labels = normalized.split('.');
  for (const label of labels) {
    if (!DNS_LABEL_RE.test(label)) return false;
  }
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || /^\d+$/.test(tld)) return false;

  return true;
}

export function parsePublicAutofillUrl(raw: string | null | undefined): ParsedPublicAutofillUrl | null {
  if (typeof raw !== 'string') return null;
  if (CONTROL_OR_SURROGATE_RE.test(raw)) return null;
  const trimmed = raw.replace(/^[ \u3000]+|[ \u3000]+$/g, '');
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || INVALID_URL_CHARS_RE.test(trimmed)) return null;

  const schemeMatch = /^(https?):\/\/([^/?#]+)(?:[/?#]|$)/i.exec(trimmed);
  if (!schemeMatch) return null;
  const rawScheme = schemeMatch[1].toLowerCase();
  const authority = schemeMatch[2];
  if (!authority || authority.includes('@')) return null;

  let rawHost: string;
  let rawPortPart = '';
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx < 0) return null;
    rawHost = authority.slice(0, closeIdx + 1);
    rawPortPart = authority.slice(closeIdx + 1);
  } else {
    if (authority.includes('[') || authority.includes(']')) return null;
    const colonIdx = authority.indexOf(':');
    if (colonIdx !== -1) {
      rawHost = authority.slice(0, colonIdx);
      rawPortPart = authority.slice(colonIdx);
    } else {
      rawHost = authority;
    }
  }

  if (!rawHost || rawHost.includes('%')) return null;
  if (rawPortPart !== '') {
    const portMatch = /^:(\d+)$/.exec(rawPortPart);
    if (!portMatch) return null;
    const expectedDefaultPort = rawScheme === 'https' ? '443' : '80';
    if (portMatch[1] !== expectedDefaultPort) return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.port !== '' || parsed.username || parsed.password) return null;
  if (parsed.href.length > MAX_URL_LENGTH || INVALID_URL_CHARS_RE.test(parsed.href)) return null;

  if (rawHost.startsWith('[') || rawHost.includes(':')) {
    if (!isAllowedPublicHostname(rawHost)) return null;
  } else {
    const rawIpv4 = classifyIpv4Literal(rawHost.toLowerCase());
    if (rawIpv4.kind === 'invalid_ipv4') return null;
    if (rawIpv4.kind === 'ipv4' && !isPublicIpv4Octets(rawIpv4.octets)) return null;
  }
  if (!isAllowedPublicHostname(parsed.hostname)) return null;

  return {
    canonicalUrl: parsed.href,
    host: parsed.hostname.toLowerCase(),
  };
}

export function classifyAutofillSourceUrl(raw: string | null | undefined): ClassifiedAutofillSourceUrl | null {
  const tweet = parseTweetAutofillUrl(raw);
  if (tweet) {
    return { kind: 'tweet', ...tweet };
  }
  const pub = parsePublicAutofillUrl(raw);
  if (pub) {
    return { kind: 'generic', ...pub };
  }
  return null;
}

export function formatTweetAiScrapeSourceLabel(tier: TweetAiScrapeSourceTier | string): string {
  switch (tier) {
    case 'manual':
      return '手动内容识别';
    case 'generic_web':
      return '网页品书';
    case 'direct_image':
      return '直连图片';
    default:
      return '推文抓取';
  }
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
    typeof row.statusId !== 'string'
    || typeof row.url !== 'string'
    || (row.authorName !== null && row.authorName !== undefined && typeof row.authorName !== 'string')
    || (row.authorHandle !== null && row.authorHandle !== undefined && typeof row.authorHandle !== 'string')
    || typeof row.text !== 'string'
  ) {
    throw new Error(message);
  }
  const validSource = row.statusId === ''
    ? Boolean(parsePublicAutofillUrl(row.url))
    : (STATUS_ID_RE.test(row.statusId) && Boolean(parseTweetAutofillUrl(row.url)));
  if (!validSource) {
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

function decodeFetchedImages(
  raw: unknown,
  scrapeSourceTier: TweetAiScrapeSourceTier,
  message: string,
): TweetAiFetchedImage[] {
  if (!Array.isArray(raw) || raw.length > MAX_FETCHED_IMAGES) {
    throw new Error(message);
  }
  const allowPublicSourceUrl = scrapeSourceTier === 'generic_web' || scrapeSourceTier === 'direct_image';
  const seenIndices = new Set<number>();
  return raw.map(entry => {
    const item = asRecord(entry, message);
    const validSourceUrl = typeof item.sourceUrl === 'string' && (
      item.sourceUrl === ''
      || (allowPublicSourceUrl ? Boolean(parsePublicAutofillUrl(item.sourceUrl)) : isSafePbsImageUrl(item.sourceUrl))
    );
    if (
      !isNonNegativeSafeInt(item.index)
      || seenIndices.has(item.index)
      || !validSourceUrl
      || !isAllowedImageMime(item.mimeType)
      || !isNonNegativeSafeInt(item.byteSize) || item.byteSize < 1 || item.byteSize > MAX_FETCHED_IMAGE_BYTES
      || !isValidBase64Payload(item.dataBase64)
    ) {
      throw new Error(message);
    }
    seenIndices.add(item.index);
    return {
      index: item.index,
      sourceUrl: item.sourceUrl as string,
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
  let candidates: TweetAiBoothCandidate[] | undefined;
  if (row.candidates !== undefined && row.candidates !== null) {
    if (!Array.isArray(row.candidates)) throw new Error(message);
    const decoded: TweetAiBoothCandidate[] = [];
    for (const entry of row.candidates) {
      const item = asRecord(entry, message);
      const cBoothId = item.boothId === undefined ? null : item.boothId;
      const cJoinedId = item.joinedBoothId === undefined ? null : item.joinedBoothId;
      const cHallId = item.hallId === undefined ? null : item.hallId;
      const cEventDay = item.eventDay === undefined ? null : item.eventDay;
      const cCode = typeof item.boothCode === 'string' ? item.boothCode.trim() : '';
      if (
        !cCode
        || (cBoothId !== null && !isUuid(cBoothId))
        || (cJoinedId !== null && !isUuid(cJoinedId))
        || (cHallId !== null && !isUuid(cHallId))
        || (cEventDay !== null && !isCalendarDay(cEventDay))
      ) {
        throw new Error(message);
      }
      let cInfoUrl: string | null = null;
      if (item.existingBoothInfoUrl !== null && item.existingBoothInfoUrl !== undefined) {
        if (typeof item.existingBoothInfoUrl !== 'string') throw new Error(message);
        if (item.existingBoothInfoUrl.trim()) {
          const normalized = normalizeBoothInfoUrl(item.existingBoothInfoUrl);
          if (!normalized) throw new Error(message);
          cInfoUrl = normalized;
        }
      }
      decoded.push({
        boothId: cBoothId,
        joinedBoothId: cJoinedId,
        hallId: cHallId,
        hallName: decodeNullableString(item.hallName, message),
        venueName: decodeNullableString(item.venueName, message),
        eventDay: cEventDay,
        boothCode: cCode,
        existingBoothName: decodeNullableString(item.existingBoothName, message),
        ...(cInfoUrl ? { existingBoothInfoUrl: cInfoUrl } : {}),
        ...(typeof item.hasCatalogImages === 'boolean' ? { hasCatalogImages: item.hasCatalogImages } : {}),
      });
    }
    if (decoded.length > 0) candidates = decoded;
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
    ...(candidates ? { candidates } : {}),
  };
}

export function decodeTweetAiParseResult(raw: unknown): TweetAiParseResult {
  const message = 'AI 推文解析结果无法识别，请重试。';
  const row = asRecord(raw, message);
  if (row.status === 'scrape_unavailable') {
    const validUnavailableUrl = typeof row.tweetUrl === 'string' && typeof row.tweetStatusId === 'string' && (
      row.tweetStatusId === ''
        ? Boolean(parsePublicAutofillUrl(row.tweetUrl))
        : (STATUS_ID_RE.test(row.tweetStatusId) && Boolean(parseTweetAutofillUrl(row.tweetUrl)))
    );
    if (
      !validUnavailableUrl
      || typeof row.scrapeError !== 'string' || !row.scrapeError.trim()
    ) {
      throw new Error(message);
    }
    return {
      status: 'scrape_unavailable',
      tweetUrl: row.tweetUrl as string,
      tweetStatusId: row.tweetStatusId as string,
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
    const scrapeSourceTier = row.scrapeSourceTier as TweetAiScrapeSourceTier;
    const fetchedImages = decodeFetchedImages(row.fetchedImages, scrapeSourceTier, message);
    const draft = decodeParsedDraft(row.draft, message);
    const tweet = decodeScrapedTweetMeta(row.tweet, message);
    const boothMatch = decodeBoothMatch(row.boothMatch, message);
    const quota = decodeQuotaSummary(row.quota, message);
    return {
      status: 'ok',
      cacheHit: row.cacheHit,
      scrapeSourceTier,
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
    return new TweetAiAutofillError('invalid_tweet_url', 400, '请输入有效的公开链接（支持 X / Twitter 推文、Booth、Melonbooks、Pixiv、Circle.ms、网页或图片直连）。');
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
      throw new TweetAiAutofillError('invalid_tweet_url', 400, '请输入有效的公开链接（支持推文、Booth、Pixiv、网页或图片直连）。');
    }
    const trimmedUrl = input.tweetUrl.trim();
    if (trimmedUrl) {
      const classified = classifyAutofillSourceUrl(trimmedUrl);
      if (!classified) {
        throw new TweetAiAutofillError('invalid_tweet_url', 400, '请输入有效的公开链接（支持推文、Booth、Pixiv、网页或图片直连，不支持内网地址）。');
      }
      canonicalTweetUrl = classified.canonicalUrl;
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
    throw new TweetAiAutofillError('invalid_request', 400, '请提供有效的推文或网页链接、文字内容或品书图片。');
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
