import { fetchAtPublicAddress } from './public-http-transport.ts';

export type TweetScrapeTier = 'fxtwitter' | 'syndication' | 'vxtwitter' | 'x_api_v2';
export type GenericScrapeTier = 'generic_web' | 'direct_image';

export type PublicDnsResolver = (
  hostname: string,
  recordType: 'A' | 'AAAA',
  signal?: AbortSignal,
) => Promise<readonly string[]>;

export type PublicUrlFetchResult =
  | {
      ok: true;
      response: Response;
      finalUrl: string;
      redirectCount: number;
    }
  | {
      ok: false;
      reason: 'ssrf_blocked' | 'too_many_redirects' | 'timeout' | 'aborted' | 'network';
    };

export type ExtractedHtmlCatalog = {
  title: string | null;
  description: string | null;
  siteName: string | null;
  text: string;
  imageCandidateUrls: string[];
};

export type ScrapedGenericUrlResult =
  | {
      status: 'ok';
      sourceTier: GenericScrapeTier;
      url: string;
      authorName: string | null;
      text: string;
      fetchedImages: FetchedTweetImage[];
    }
  | {
      status: 'ssrf_blocked';
      url: string;
    }
  | {
      status: 'unavailable';
      url: string;
      reason: 'no_images' | 'http_error' | 'too_many_redirects' | 'unsupported_content' | 'timeout' | 'network';
    };

export type ParsedTweetUrl = {
  statusId: string;
  canonicalUrl: string;
  username: string | null;
};

export type ScrapedTweet = {
  statusId: string;
  url: string;
  authorName: string | null;
  authorHandle: string | null;
  text: string;
  mediaUrls: string[];
  sourceTier: TweetScrapeTier;
};

export type FetchedTweetImage = {
  index: number;
  sourceUrl: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  byteSize: number;
  dataBase64: string;
};

const ALLOWED_TWEET_HOSTS = new Set([
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
]);

const ALLOWED_PBS_PREFIXES = [
  '/media/',
  '/tweet_video_thumb/',
  '/ext_tw_video_thumb/',
  '/amplify_video_thumb/',
] as const;

const ALLOWED_PBS_FORMATS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const PBS_LEGACY_SIZE_SUFFIX = /:(?:orig|large|4096x4096|medium|small|thumb)$/i;
const PBS_VARIANT_NAMES = ['medium', 'large', 'orig'] as const;
const PBS_HD_VARIANT_NAMES = ['large', 'orig', 'medium'] as const;

const STATUS_ID_RE = /^[0-9]{1,30}$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WS_OR_BACKSLASH_RE = /[\s\\]/;
const ENCODED_TRAVERSAL_RE = /%(?:00|2e|2f|5c)/i;
const WEB_STATUS_PATH_RE = /^\/i\/web\/status(?:es)?\/([0-9]{1,30})(?:\/(?:photo\/[1-4]|video\/1))?\/?$/i;
const USER_STATUS_PATH_RE = /^\/([A-Za-z0-9_]{1,32})\/status(?:es)?\/([0-9]{1,30})(?:\/(?:photo\/[1-4]|video\/1))?\/?$/i;
const PBS_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const PBS_LAST_SEGMENT_RE = /^[A-Za-z0-9._-]+(?::(?:orig|large|4096x4096|medium|small|thumb))?$/i;

const MAX_URL_LENGTH = 2048;
const MAX_SCRAPE_JSON_BYTES = 2 * 1024 * 1024;
const MAX_GENERIC_HTML_BYTES = 512 * 1024;
const DEFAULT_MAX_REDIRECT_HOPS = 5;
const MAX_GENERIC_IMAGE_REDIRECT_HOPS = 2;
const MAX_GENERIC_IMAGE_CANDIDATES = 6;
const MAX_HTML_TAG_SCAN_CHARS = 16 * 1024;
const DEFAULT_SCRAPE_TIMEOUT_MS = 8_000;
const DEFAULT_IMAGE_TIMEOUT_MS = 12_000;
const DEFAULT_MAX_IMAGES = 4;
const DEFAULT_MAX_BYTES_PER_IMAGE = 15 * 1024 * 1024;

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const CONTROL_OR_C1_RE = /[\u0000-\u001f\u007f-\u009f]/;
const DNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const NUMERIC_IPV4_PART_RE = /^(?:0x[0-9a-f]+|\d+)$/i;
const STRICT_IPV4_DECIMAL_RE = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;
const BLOCKED_EXACT_HOSTS = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
]);
const BLOCKED_HOST_SUFFIXES = [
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

const DIRECT_IMAGE_EXTENSION_RE = /\.(?:jpe?g|png|webp)(?:$|[?#])/i;
const NON_CATALOG_IMAGE_EXT_RE = /\.(?:svg|ico|gif|cur|bmp|tiff?|mp4|webm|mov|avi|mp3|wav|css|js|mjs|woff2?|ttf|eot|pdf|zip)(?:$|[?#])/i;
const ALLOWED_QUERY_IMAGE_FORMAT_RE = /[?&](?:format|fm|ext)=(?:jpe?g|png|webp)(?:&|$)/i;
const JUNK_IMAGE_PATH_RE = /(?:^|\/)(?:favicon[^/]*|apple-touch-icon[^/]*|site-icon[^/]*|avatars?|profile_images|profile_icon|user_icon|emoji|twemoji|icons?\/[^/]*|sprites?\/|spacer|pixel|1x1|blank|transparent|tracking)(?:\/|\.|_|-|$)/i;
const JUNK_IMAGE_ATTR_RE = /\b(?:avatar|user-avatar|favicon|site-logo|brand-logo|icon|emoji|spinner|loading|spacer|pixel|tracking)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cleanOptionalText(value: unknown, maxLength = 8000): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\r\n?/g, '\n').trim();
  if (!trimmed) return null;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function cleanSingleLine(value: unknown, maxLength = 200): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!cleaned) return null;
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength) : cleaned;
}

export function parseStrictTweetUrl(raw: string): ParsedTweetUrl | null {
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || WS_OR_BACKSLASH_RE.test(trimmed)) return null;

  const schemeMatch = /^(https?):\/\/([^/?#]+)/i.exec(trimmed);
  if (!schemeMatch) return null;
  const rawAuthority = schemeMatch[2];
  if (rawAuthority.includes('@') || rawAuthority.includes(':')) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return null;
  if (!ALLOWED_TWEET_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  if (ENCODED_TRAVERSAL_RE.test(parsed.pathname) || parsed.pathname.includes('..')) return null;

  const webMatch = WEB_STATUS_PATH_RE.exec(parsed.pathname);
  if (webMatch) {
    const statusId = webMatch[1];
    if (!STATUS_ID_RE.test(statusId)) return null;
    return {
      statusId,
      canonicalUrl: `https://x.com/i/web/status/${statusId}`,
      username: null,
    };
  }

  const userMatch = USER_STATUS_PATH_RE.exec(parsed.pathname);
  if (!userMatch) return null;
  const username = userMatch[1];
  const statusId = userMatch[2];
  if (!STATUS_ID_RE.test(statusId)) return null;

  return {
    statusId,
    canonicalUrl: `https://x.com/${username}/status/${statusId}`,
    username,
  };
}

export function validatePbsImageUrl(raw: string): URL | null {
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || WS_OR_BACKSLASH_RE.test(trimmed)) return null;
  if (ENCODED_TRAVERSAL_RE.test(trimmed)) return null;

  const schemeMatch = /^https:\/\/([^/?#]+)/i.exec(trimmed);
  if (!schemeMatch) return null;
  const rawAuthority = schemeMatch[1];
  if (rawAuthority.includes('@') || rawAuthority.includes(':')) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.hostname.toLowerCase() !== 'pbs.twimg.com') return null;
  if (parsed.port !== '' || parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.pathname.includes('..') || parsed.pathname.includes('\\')) return null;
  if (!ALLOWED_PBS_PREFIXES.some((prefix) => parsed.pathname.startsWith(prefix))) return null;

  const segments = parsed.pathname.slice(1).split('/');
  if (segments.length < 2) return null;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (!segment || segment === '.' || segment === '..') return null;
    const isLast = i === segments.length - 1;
    if (!(isLast ? PBS_LAST_SEGMENT_RE : PBS_SEGMENT_RE).test(segment)) return null;
  }

  return parsed;
}

function pbsVariant(parsed: URL, name: typeof PBS_VARIANT_NAMES[number]): string | null {
  const cleanPathname = parsed.pathname.replace(PBS_LEGACY_SIZE_SUFFIX, '');
  const rawFormat = parsed.searchParams.get('format')?.toLowerCase().trim() ?? null;
  const candidate = new URL(`https://pbs.twimg.com${cleanPathname}`);
  if (rawFormat && ALLOWED_PBS_FORMATS.has(rawFormat)) candidate.searchParams.set('format', rawFormat);
  candidate.searchParams.set('name', name);
  return validatePbsImageUrl(candidate.href)?.href ?? null;
}

export function buildPbsHdSourceUrl(rawUrl: string): string | null {
  const parsed = validatePbsImageUrl(rawUrl);
  if (!parsed) return null;
  const original = /^(?:orig|4096x4096)$/i.test(parsed.searchParams.get('name') ?? '')
    || /:(?:orig|4096x4096)$/i.test(parsed.pathname);
  return pbsVariant(parsed, original ? 'orig' : 'large');
}

export function buildPbsVariantUrls(rawUrl: string, preferSize: 'medium' | 'large' = 'medium'): string[] {
  const parsed = validatePbsImageUrl(rawUrl);
  if (!parsed) return [];
  const seen = new Set<string>();
  const order = preferSize === 'large' ? PBS_HD_VARIANT_NAMES : PBS_VARIANT_NAMES;
  for (const name of order) {
    const variant = pbsVariant(parsed, name);
    if (variant) seen.add(variant);
  }
  seen.add(parsed.href);
  return [...seen];
}

export function sniffStrictCatalogImageMime(bytes: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 8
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
    bytes.byteLength >= 12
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

export function encodeUint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x4000;
  let binary = '';
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    const slice = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function readResponseBytesCapped(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const rawLength = response.headers.get('content-length');
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
  }

  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > maxBytes) return null;
    return new Uint8Array(buffer);
  }

  let total = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

async function fetchJsonSafe(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  extraHeaders?: Record<string, string>,
): Promise<unknown | null> {
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'SokubuyBot/1.0',
        ...extraHeaders,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const bytes = await readResponseBytesCapped(response, MAX_SCRAPE_JSON_BYTES);
    if (!bytes || bytes.byteLength === 0) return null;
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function collectValidPbsUrls(candidates: readonly unknown[], max = DEFAULT_MAX_IMAGES): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const valid = validatePbsImageUrl(candidate);
    if (!valid || seen.has(valid.href)) continue;
    seen.add(valid.href);
    urls.push(valid.href);
    if (urls.length >= max) break;
  }
  return urls;
}

function appendQuotedText(primaryText: string | null, quoteText: string | null, quoteHandle: string | null): string {
  const parts: string[] = [];
  if (primaryText) parts.push(primaryText);
  if (quoteText) {
    const header = quoteHandle ? `[Quote @${quoteHandle}]` : '[Quote]';
    parts.push(`${header}\n${quoteText}`);
  }
  return parts.join('\n\n').trim();
}

function canonicalTweetUrl(statusId: string, authorHandle: string | null): string {
  if (authorHandle && /^[A-Za-z0-9_]{1,32}$/.test(authorHandle)) {
    return `https://x.com/${authorHandle}/status/${statusId}`;
  }
  return `https://x.com/i/web/status/${statusId}`;
}

function extractFxTwitterMedia(media: unknown): string[] {
  if (!isRecord(media)) return [];
  const raw: unknown[] = [];
  if (Array.isArray(media.photos)) {
    for (const item of media.photos) {
      if (isRecord(item)) raw.push(item.url);
    }
  }
  if (Array.isArray(media.all)) {
    for (const item of media.all) {
      if (isRecord(item) && (item.type === 'photo' || item.type === 'image')) {
        raw.push(item.url);
      }
    }
  }
  return collectValidPbsUrls(raw);
}

function extractFxTwitterText(tweet: Record<string, unknown>): string | null {
  const noteText = isRecord(tweet.note_tweet) ? cleanOptionalText(tweet.note_tweet.text) : null;
  const rawText = isRecord(tweet.raw_text) ? cleanOptionalText(tweet.raw_text.text) : null;
  const plainText = cleanOptionalText(tweet.text);
  const article = isRecord(tweet.article) ? tweet.article : null;
  const articleTitle = article ? cleanOptionalText(article.title, 400) : null;
  const articlePreview = article ? cleanOptionalText(article.preview_text, 4000) : null;
  const articleText = [articleTitle, articlePreview].filter(Boolean).join('\n') || null;
  return noteText ?? rawText ?? plainText ?? articleText;
}

async function scrapeViaFxTwitter(
  statusId: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ScrapedTweet | null> {
  const data = await fetchJsonSafe(`https://api.fxtwitter.com/2/status/${statusId}`, fetchImpl, timeoutMs);
  if (!isRecord(data) || !isRecord(data.tweet)) return null;
  const tweet = data.tweet;
  const author = isRecord(tweet.author) ? tweet.author : null;
  const authorName = cleanSingleLine(author?.name);
  const authorHandle = cleanSingleLine(author?.screen_name, 64);

  const quote = isRecord(tweet.quote) ? tweet.quote : null;
  const quoteAuthor = quote && isRecord(quote.author) ? quote.author : null;
  const quoteHandle = cleanSingleLine(quoteAuthor?.screen_name, 64);
  const text = appendQuotedText(extractFxTwitterText(tweet), quote ? extractFxTwitterText(quote) : null, quoteHandle);

  let mediaUrls = extractFxTwitterMedia(tweet.media);
  if (mediaUrls.length === 0 && quote) {
    mediaUrls = extractFxTwitterMedia(quote.media);
  }

  if (!text && mediaUrls.length === 0) return null;
  return {
    statusId,
    url: canonicalTweetUrl(statusId, authorHandle),
    authorName,
    authorHandle,
    text,
    mediaUrls,
    sourceTier: 'fxtwitter',
  };
}

function computeSyndicationToken(statusId: string): string {
  return ((Number(statusId) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
}

function extractSyndicationMedia(tweet: Record<string, unknown>): string[] {
  const raw: unknown[] = [];
  if (Array.isArray(tweet.photos)) {
    for (const photo of tweet.photos) {
      if (isRecord(photo)) raw.push(photo.url);
    }
  }
  if (Array.isArray(tweet.mediaDetails)) {
    for (const detail of tweet.mediaDetails) {
      if (isRecord(detail) && (detail.type === 'photo' || detail.type === 'image')) {
        raw.push(detail.media_url_https ?? detail.media_url);
      }
    }
  }
  return collectValidPbsUrls(raw);
}

function extractSyndicationText(tweet: Record<string, unknown>): string | null {
  const note = isRecord(tweet.note_tweet) ? tweet.note_tweet : null;
  const noteResults = note && isRecord(note.note_tweet_results) ? note.note_tweet_results : null;
  const noteResult = noteResults && isRecord(noteResults.result) ? noteResults.result : null;
  return (
    cleanOptionalText(noteResult?.text)
    ?? cleanOptionalText(note?.text)
    ?? cleanOptionalText(tweet.text)
  );
}

async function scrapeViaSyndication(
  statusId: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ScrapedTweet | null> {
  const token = computeSyndicationToken(statusId);
  const url = `https://cdn.syndication.twimg.com/tweet-result?id=${statusId}&token=${encodeURIComponent(token)}&lang=ja`;
  const data = await fetchJsonSafe(url, fetchImpl, timeoutMs);
  if (!isRecord(data) || data.__typename === 'TweetTombstone') return null;

  const user = isRecord(data.user) ? data.user : null;
  const authorName = cleanSingleLine(user?.name);
  const authorHandle = cleanSingleLine(user?.screen_name, 64);

  const quoted = isRecord(data.quoted_tweet) ? data.quoted_tweet : null;
  const quotedUser = quoted && isRecord(quoted.user) ? quoted.user : null;
  const quoteHandle = cleanSingleLine(quotedUser?.screen_name, 64);
  const text = appendQuotedText(extractSyndicationText(data), quoted ? extractSyndicationText(quoted) : null, quoteHandle);

  let mediaUrls = extractSyndicationMedia(data);
  if (mediaUrls.length === 0 && quoted) {
    mediaUrls = extractSyndicationMedia(quoted);
  }

  if (!text && mediaUrls.length === 0) return null;
  return {
    statusId,
    url: canonicalTweetUrl(statusId, authorHandle),
    authorName,
    authorHandle,
    text,
    mediaUrls,
    sourceTier: 'syndication',
  };
}

function extractVxTwitterMedia(tweet: Record<string, unknown>): string[] {
  const raw: unknown[] = [];
  if (Array.isArray(tweet.media_extended)) {
    for (const item of tweet.media_extended) {
      if (isRecord(item) && (item.type === 'image' || item.type === 'photo')) {
        raw.push(item.url);
      }
    }
  }
  if (Array.isArray(tweet.mediaURLs)) {
    for (const item of tweet.mediaURLs) {
      raw.push(item);
    }
  }
  return collectValidPbsUrls(raw);
}

async function scrapeViaVxTwitter(
  statusId: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ScrapedTweet | null> {
  const data = await fetchJsonSafe(`https://api.vxtwitter.com/Twitter/status/${statusId}`, fetchImpl, timeoutMs);
  if (!isRecord(data)) return null;

  const authorName = cleanSingleLine(data.user_name);
  const authorHandle = cleanSingleLine(data.user_screen_name, 64);
  const qrt = isRecord(data.qrt) ? data.qrt : null;
  const qrtHandle = qrt ? cleanSingleLine(qrt.user_screen_name, 64) : null;
  const text = appendQuotedText(cleanOptionalText(data.text), qrt ? cleanOptionalText(qrt.text) : null, qrtHandle);

  let mediaUrls = extractVxTwitterMedia(data);
  if (mediaUrls.length === 0 && qrt) {
    mediaUrls = extractVxTwitterMedia(qrt);
  }

  if (!text && mediaUrls.length === 0) return null;
  return {
    statusId,
    url: canonicalTweetUrl(statusId, authorHandle),
    authorName,
    authorHandle,
    text,
    mediaUrls,
    sourceTier: 'vxtwitter',
  };
}

async function scrapeViaXApiV2(
  statusId: string,
  bearerToken: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ScrapedTweet | null> {
  const url = `https://api.x.com/2/tweets/${statusId}?tweet.fields=note_tweet,text,author_id,created_at&expansions=attachments.media_keys,author_id&media.fields=url,type,width,height&user.fields=name,username`;
  const data = await fetchJsonSafe(url, fetchImpl, timeoutMs, {
    Authorization: `Bearer ${bearerToken}`,
  });
  if (!isRecord(data) || !isRecord(data.data)) return null;

  const tweet = data.data;
  const includes = isRecord(data.includes) ? data.includes : null;
  const users = includes && Array.isArray(includes.users) ? includes.users : [];
  const authorId = typeof tweet.author_id === 'string' ? tweet.author_id : null;
  const matchedUser = users.find((u) => isRecord(u) && u.id === authorId) ?? users[0];
  const author = isRecord(matchedUser) ? matchedUser : null;
  const authorName = cleanSingleLine(author?.name);
  const authorHandle = cleanSingleLine(author?.username, 64);

  const noteTweet = isRecord(tweet.note_tweet) ? tweet.note_tweet : null;
  const text = cleanOptionalText(noteTweet?.text) ?? cleanOptionalText(tweet.text) ?? '';

  const mediaList = includes && Array.isArray(includes.media) ? includes.media : [];
  const mediaByKey = new Map<string, string>();
  const fallbackPhotoUrls: unknown[] = [];
  for (const item of mediaList) {
    if (!isRecord(item) || item.type !== 'photo' || typeof item.url !== 'string') continue;
    if (typeof item.media_key === 'string') {
      mediaByKey.set(item.media_key, item.url);
    }
    fallbackPhotoUrls.push(item.url);
  }

  const attachments = isRecord(tweet.attachments) ? tweet.attachments : null;
  const orderedKeys = attachments && Array.isArray(attachments.media_keys) ? attachments.media_keys : [];
  const orderedUrls: unknown[] = [];
  for (const key of orderedKeys) {
    if (typeof key === 'string' && mediaByKey.has(key)) {
      orderedUrls.push(mediaByKey.get(key));
    }
  }
  const mediaUrls = collectValidPbsUrls(orderedUrls.length > 0 ? orderedUrls : fallbackPhotoUrls);

  if (!text && mediaUrls.length === 0) return null;
  return {
    statusId,
    url: canonicalTweetUrl(statusId, authorHandle),
    authorName,
    authorHandle,
    text,
    mediaUrls,
    sourceTier: 'x_api_v2',
  };
}

function computeAttemptTimeoutMs(
  perAttemptMs: number,
  deadlineAt?: number,
  signal?: AbortSignal,
): number | null {
  if (signal?.aborted) return null;
  if (deadlineAt === undefined) return Math.max(1, perAttemptMs);
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) return null;
  return Math.max(1, Math.min(perAttemptMs, remaining));
}

function buildAttemptSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!signal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeoutSignal]);
  }
  return timeoutSignal;
}

export async function scrapeTweetWithFallback(
  statusId: string,
  options?: {
    fetchImpl?: typeof fetch;
    xBearerToken?: string | null;
    timeoutMs?: number;
    deadlineAt?: number;
    signal?: AbortSignal;
  },
): Promise<ScrapedTweet | null> {
  if (typeof statusId !== 'string' || !STATUS_ID_RE.test(statusId)) return null;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SCRAPE_TIMEOUT_MS;
  const deadlineAt = options?.deadlineAt;
  const signal = options?.signal;

  const t1 = computeAttemptTimeoutMs(timeoutMs, deadlineAt, signal);
  if (t1 === null) return null;
  const fx = await scrapeViaFxTwitter(statusId, fetchImpl, t1);
  if (fx) return fx;

  const t2 = computeAttemptTimeoutMs(timeoutMs, deadlineAt, signal);
  if (t2 === null) return null;
  const syndication = await scrapeViaSyndication(statusId, fetchImpl, t2);
  if (syndication) return syndication;

  const t3 = computeAttemptTimeoutMs(timeoutMs, deadlineAt, signal);
  if (t3 === null) return null;
  const vx = await scrapeViaVxTwitter(statusId, fetchImpl, t3);
  if (vx) return vx;

  const bearerToken = options?.xBearerToken?.trim() ?? '';
  if (bearerToken) {
    const t4 = computeAttemptTimeoutMs(timeoutMs, deadlineAt, signal);
    if (t4 === null) return null;
    const xApi = await scrapeViaXApiV2(statusId, bearerToken, fetchImpl, t4);
    if (xApi) return xApi;
  }

  return null;
}

export async function fetchTweetImagesSafe(
  mediaUrls: readonly string[],
  options?: {
    fetchImpl?: typeof fetch;
    maxImages?: number;
    maxBytesPerImage?: number;
    timeoutMs?: number;
    deadlineAt?: number;
    signal?: AbortSignal;
    preferSize?: 'medium' | 'large';
  },
): Promise<FetchedTweetImage[]> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const maxImages = Math.max(0, Math.min(options?.maxImages ?? DEFAULT_MAX_IMAGES, DEFAULT_MAX_IMAGES));
  const maxBytesPerImage = Math.max(1, options?.maxBytesPerImage ?? DEFAULT_MAX_BYTES_PER_IMAGE);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  const deadlineAt = options?.deadlineAt;
  const signal = options?.signal;
  const preferSize = options?.preferSize ?? 'medium';

  const results: FetchedTweetImage[] = [];
  if (maxImages === 0 || !Array.isArray(mediaUrls)) return results;

  for (const rawUrl of mediaUrls) {
    if (results.length >= maxImages) break;
    if (computeAttemptTimeoutMs(timeoutMs, deadlineAt, signal) === null) break;
    const variants = buildPbsVariantUrls(rawUrl, preferSize);
    if (variants.length === 0) continue;

    for (const candidateUrl of variants) {
      const attemptTimeoutMs = computeAttemptTimeoutMs(timeoutMs, deadlineAt, signal);
      if (attemptTimeoutMs === null) return results;
      const valid = validatePbsImageUrl(candidateUrl);
      if (!valid) continue;

      let response: Response;
      try {
        response = await fetchImpl(valid.href, {
          method: 'GET',
          redirect: 'error',
          signal: buildAttemptSignal(attemptTimeoutMs, signal),
        });
      } catch {
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        continue;
      }

      let bytes: Uint8Array | null;
      try {
        bytes = await readResponseBytesCapped(response, maxBytesPerImage);
      } catch {
        continue;
      }

      if (!bytes || bytes.byteLength === 0) {
        continue;
      }

      const mimeType = sniffStrictCatalogImageMime(bytes);
      if (!mimeType) {
        continue;
      }

      results.push({
        index: results.length,
        // Only the vision payload uses medium. Keep the HD source for preview and cropping.
        sourceUrl: candidateUrl === variants[0] && valid.searchParams.get('name') === 'medium'
          ? buildPbsHdSourceUrl(rawUrl) ?? valid.href
          : valid.href,
        mimeType,
        byteSize: bytes.byteLength,
        dataBase64: encodeUint8ArrayToBase64(bytes),
      });
      break;
    }
  }

  return results;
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
  if (a === 0) return false; // 0.0.0.0/8 unspecified
  if (a === 10) return false; // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return false; // 100.64.0.0/10 CGNAT
  if (a === 127) return false; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return false; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return false; // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 0 && c === 2) return false; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return false; // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return false; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return false; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + broadcast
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

  // Convert embedded IPv4 tail (e.g., ::ffff:127.0.0.1 or 64:ff9b::127.0.0.1) into two 16-bit hex groups.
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
  // Only Global Unicast 2000::/3 is publicly routable.
  // This automatically rejects ::, ::1, ::ffff:0:0/96 (IPv4-mapped), 64:ff9b::/96 (NAT64),
  // 100::/64 (discard), fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10, and ff00::/8 (multicast).
  if ((groups[0] & 0xe000) !== 0x2000) return false;
  // Block 6to4 (2002::/16) because it can embed private/loopback IPv4 addresses.
  if (groups[0] === 0x2002) return false;
  // Block Teredo (2001:0000::/32), Benchmarking (2001:0002::/48), ORCHID (2001:0010::/28, 2001:0020::/28),
  // and Documentation (2001:0db8::/32).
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

export function isPublicIpAddress(ip: string): boolean {
  if (typeof ip !== 'string' || CONTROL_OR_C1_RE.test(ip)) return false;
  const trimmed = ip.trim().toLowerCase();
  if (!trimmed || WS_OR_BACKSLASH_RE.test(trimmed) || trimmed.includes('%')) return false;
  if (trimmed.includes(':') || trimmed.startsWith('[')) {
    const groups = parseIpv6Groups(trimmed);
    return groups !== null && isPublicIpv6Groups(groups);
  }
  const ipv4 = classifyIpv4Literal(trimmed);
  return ipv4.kind === 'ipv4' && isPublicIpv4Octets(ipv4.octets);
}

function isAllowedPublicHostname(rawHost: string): boolean {
  const lower = rawHost.toLowerCase();
  if (!lower || lower.includes('%') || WS_OR_BACKSLASH_RE.test(lower) || CONTROL_OR_C1_RE.test(lower)) {
    return false;
  }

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

  if (BLOCKED_EXACT_HOSTS.has(normalized)) return false;
  if (!normalized.includes('.')) return false;

  for (const suffix of BLOCKED_HOST_SUFFIXES) {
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

export function validatePublicHttpUrl(raw: string): URL | null {
  if (typeof raw !== 'string' || CONTROL_OR_C1_RE.test(raw)) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LENGTH || WS_OR_BACKSLASH_RE.test(trimmed)) return null;

  const schemeMatch = /^(https?):\/\/([^/?#]+)(?:[/?#]|$)/i.exec(trimmed);
  if (!schemeMatch) return null;
  const rawScheme = schemeMatch[1].toLowerCase();
  const rawAuthority = schemeMatch[2];
  if (!rawAuthority || rawAuthority.includes('@')) return null;

  let rawHost: string;
  let rawPortPart = '';
  if (rawAuthority.startsWith('[')) {
    const closeIdx = rawAuthority.indexOf(']');
    if (closeIdx < 0) return null;
    rawHost = rawAuthority.slice(0, closeIdx + 1);
    rawPortPart = rawAuthority.slice(closeIdx + 1);
  } else {
    if (rawAuthority.includes('[') || rawAuthority.includes(']')) return null;
    const colonIdx = rawAuthority.indexOf(':');
    if (colonIdx !== -1) {
      rawHost = rawAuthority.slice(0, colonIdx);
      rawPortPart = rawAuthority.slice(colonIdx);
    } else {
      rawHost = rawAuthority;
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
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return null;
  if (parsed.href.length > MAX_URL_LENGTH || CONTROL_OR_C1_RE.test(parsed.href) || WS_OR_BACKSLASH_RE.test(parsed.href)) {
    return null;
  }

  // Check BOTH the raw host (blocking obfuscated IPv4 literals before normalization) and parsed.hostname (ASCII/punycode).
  if (rawHost.startsWith('[') || rawHost.includes(':')) {
    if (!isAllowedPublicHostname(rawHost)) return null;
  } else {
    const rawIpv4 = classifyIpv4Literal(rawHost.toLowerCase());
    if (rawIpv4.kind === 'invalid_ipv4') return null;
    if (rawIpv4.kind === 'ipv4' && !isPublicIpv4Octets(rawIpv4.octets)) return null;
  }
  if (!isAllowedPublicHostname(parsed.hostname)) return null;

  return parsed;
}

function getDefaultDenoDnsResolver(): PublicDnsResolver | null {
  const denoObj = (globalThis as {
    Deno?: { resolveDns?: (query: string, recordType: 'A' | 'AAAA', options: { signal?: AbortSignal }) => Promise<string[]> };
  }).Deno;
  if (!denoObj || typeof denoObj.resolveDns !== 'function') return null;
  const fn = denoObj.resolveDns.bind(denoObj);
  return (hostname, recordType, signal) => fn(hostname, recordType, { signal });
}

function isDnsNotFoundError(reason: unknown): boolean {
  if (!reason || typeof reason !== 'object') return false;
  const denoNotFound = (globalThis as {
    Deno?: { errors?: { NotFound?: new (...args: unknown[]) => unknown } };
  }).Deno?.errors?.NotFound;
  if (typeof denoNotFound === 'function' && reason instanceof denoNotFound) return true;
  const name = typeof (reason as { name?: unknown }).name === 'string'
    ? (reason as { name: string }).name
    : '';
  const code = typeof (reason as { code?: unknown }).code === 'string'
    ? (reason as { code: string }).code
    : '';
  const message = typeof (reason as { message?: unknown }).message === 'string'
    ? (reason as { message: string }).message
    : '';
  return name === 'NotFound'
    || code === 'ENOTFOUND'
    || code === 'ENODATA'
    || /\b(?:notfound|nxdomain|nodata|no\s+records?\s+found)\b/i.test(message);
}

async function resolvePublicAddresses(
  hostname: string,
  resolveDns: PublicDnsResolver | null,
  signal: AbortSignal,
): Promise<string[]> {
  const lower = hostname.toLowerCase();
  // IP literals are already validated syntactically; skip DNS lookup.
  if (lower.startsWith('[') || lower.includes(':') || classifyIpv4Literal(lower).kind === 'ipv4') {
    return isPublicIpAddress(lower) ? [lower.replace(/^\[|\]$/g, '')] : [];
  }

  if (!resolveDns) return [];

  const lookupHost = lower.endsWith('.') ? lower.slice(0, -1) : lower;
  const lookups = Promise.allSettled([resolveDns(lookupHost, 'A', signal), resolveDns(lookupHost, 'AAAA', signal)]);
  // Also bound injected or older resolvers which do not implement cancellation.
  let onAbort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  const [aRes, aaaaRes] = await Promise.race([lookups, aborted])
    .finally(() => signal.removeEventListener('abort', onAbort));

  // Fail closed if either A or AAAA encountered a transient/SERVFAIL error (anything other than NotFound/NXDOMAIN),
  // preventing SERVFAIL pass-through and dual-stack private-record bypasses.
  if (aRes.status === 'rejected' && !isDnsNotFoundError(aRes.reason)) {
    return [];
  }
  if (aaaaRes.status === 'rejected' && !isDnsNotFoundError(aaaaRes.reason)) {
    return [];
  }

  const records: string[] = [];
  if (aRes.status === 'fulfilled' && Array.isArray(aRes.value)) {
    records.push(...aRes.value);
  }
  if (aaaaRes.status === 'fulfilled' && Array.isArray(aaaaRes.value)) {
    records.push(...aaaaRes.value);
  }

  return records.every(ip => typeof ip === 'string' && isPublicIpAddress(ip)) ? [...new Set(records)] : [];
}

export async function fetchPublicUrlSafe(
  rawUrl: string,
  options?: {
    fetchImpl?: typeof fetch;
    resolveDns?: PublicDnsResolver;
    maxRedirects?: number;
    timeoutMs?: number;
    deadlineAt?: number;
    signal?: AbortSignal;
    headers?: Record<string, string>;
  },
): Promise<PublicUrlFetchResult> {
  // Production passes no replacement. Never hand a generic URL back to native fetch.
  const mockFetch = options?.fetchImpl !== globalThis.fetch ? options?.fetchImpl : undefined;
  const resolver = options?.resolveDns ?? getDefaultDenoDnsResolver();
  const maxRedirects = Math.max(0, Math.min(options?.maxRedirects ?? DEFAULT_MAX_REDIRECT_HOPS, DEFAULT_MAX_REDIRECT_HOPS));
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SCRAPE_TIMEOUT_MS;
  const deadlineAt = options?.deadlineAt;
  const signal = options?.signal;

  let currentValidated = validatePublicHttpUrl(rawUrl);
  if (!currentValidated) {
    return { ok: false, reason: 'ssrf_blocked' };
  }

  let redirectCount = 0;

  while (true) {
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted' };
    }
    const attemptTimeoutMs = computeAttemptTimeoutMs(timeoutMs, deadlineAt, signal);
    if (attemptTimeoutMs === null) {
      return { ok: false, reason: signal?.aborted ? 'aborted' : 'timeout' };
    }

    const attemptSignal = buildAttemptSignal(attemptTimeoutMs, signal);
    let response: Response | undefined;
    try {
      const headers = { 'User-Agent': 'Mozilla/5.0 (compatible; SokubuyBot/1.0)', ...options?.headers };
      // A fetch mock can stand in for the entire network in offline tests.
      const offline = !!mockFetch && !resolver && !('Deno' in globalThis);
      const addresses = offline ? [] : await resolvePublicAddresses(currentValidated.hostname, resolver, attemptSignal);
      attemptSignal.throwIfAborted();
      if (deadlineAt !== undefined && Date.now() >= deadlineAt) return { ok: false, reason: 'timeout' };
      if (!offline && !addresses.length) return { ok: false, reason: 'ssrf_blocked' };
      if (mockFetch) {
        response = await mockFetch(currentValidated.href, { method: 'GET', redirect: 'manual', headers, signal: attemptSignal });
      } else {
        for (const address of addresses) {
          attemptSignal.throwIfAborted();
          try {
            response = await fetchAtPublicAddress(currentValidated, address, headers, attemptSignal);
            break;
          } catch {
            // Another address from this exact DNS snapshot may be reachable.
          }
        }
        if (!response) throw new Error('Public request failed.');
      }
    } catch {
      if (signal?.aborted) return { ok: false, reason: 'aborted' };
      if (attemptSignal.aborted || (deadlineAt !== undefined && Date.now() >= deadlineAt)) return { ok: false, reason: 'timeout' };
      return { ok: false, reason: 'network' };
    }

    if (!REDIRECT_STATUS_CODES.has(response.status)) {
      return {
        ok: true,
        response,
        finalUrl: currentValidated.href,
        redirectCount,
      };
    }

    await response.body?.cancel().catch(() => {});

    if (redirectCount >= maxRedirects) {
      return { ok: false, reason: 'too_many_redirects' };
    }

    const rawLocation = response.headers.get('location');
    if (!rawLocation || CONTROL_OR_C1_RE.test(rawLocation) || WS_OR_BACKSLASH_RE.test(rawLocation.trim())) {
      return { ok: false, reason: 'ssrf_blocked' };
    }

    const trimmedLocation = rawLocation.trim();
    if (!trimmedLocation || trimmedLocation.length > MAX_URL_LENGTH) {
      return { ok: false, reason: 'ssrf_blocked' };
    }

    // If Location specifies an explicit scheme, validate the raw Location string directly too
    // (prevents non-http schemes like file:// and obfuscated hosts/ports in absolute redirects).
    if (/^[a-z][a-z0-9+.-]*:/i.test(trimmedLocation)) {
      const directNext = validatePublicHttpUrl(trimmedLocation);
      if (!directNext) {
        return { ok: false, reason: 'ssrf_blocked' };
      }
      currentValidated = directNext;
    } else {
      let resolvedNext: URL;
      try {
        resolvedNext = new URL(trimmedLocation, currentValidated);
      } catch {
        return { ok: false, reason: 'ssrf_blocked' };
      }
      const validatedNext = validatePublicHttpUrl(resolvedNext.href);
      if (!validatedNext) {
        return { ok: false, reason: 'ssrf_blocked' };
      }
      currentValidated = validatedNext;
    }

    redirectCount += 1;
  }
}

function decodeHtmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower === 'nbsp') return ' ';
    if (lower.startsWith('#x')) {
      const cp = Number.parseInt(lower.slice(2), 16);
      if (Number.isSafeInteger(cp) && cp >= 0x20 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return match;
        }
      }
      return '';
    }
    if (lower.startsWith('#')) {
      const cp = Number.parseInt(lower.slice(1), 10);
      if (Number.isSafeInteger(cp) && cp >= 0x20 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return match;
        }
      }
      return '';
    }
    return match;
  });
}

function parseTagAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = 0;
  const len = rawAttrs.length;
  while (i < len) {
    while (i < len && /[\s/]/.test(rawAttrs[i])) i += 1;
    if (i >= len) break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(rawAttrs[i])) i += 1;
    const name = rawAttrs.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }

    while (i < len && /\s/.test(rawAttrs[i])) i += 1;
    if (i >= len || rawAttrs[i] !== '=') {
      attrs[name] = '';
      continue;
    }
    i += 1; // skip '='
    while (i < len && /\s/.test(rawAttrs[i])) i += 1;
    if (i >= len) {
      attrs[name] = '';
      break;
    }

    const quote = rawAttrs[i];
    if (quote === '"' || quote === "'") {
      i += 1;
      const valStart = i;
      while (i < len && rawAttrs[i] !== quote) i += 1;
      attrs[name] = decodeHtmlEntities(rawAttrs.slice(valStart, i));
      if (i < len) i += 1;
    } else {
      const valStart = i;
      while (i < len && !/[\s>]/.test(rawAttrs[i])) i += 1;
      attrs[name] = decodeHtmlEntities(rawAttrs.slice(valStart, i));
    }
  }
  return attrs;
}

function pickBestSrcsetCandidate(srcset: string): string | null {
  const trimmed = srcset.trim();
  if (!trimmed) return null;

  // HTML standard srcset scanner: linear-time, handles commas inside CDN URLs like /w_800,h_600/a.jpg 800w.
  const entries: Array<{ url: string; score: number }> = [];
  let i = 0;
  const len = trimmed.length;
  let index = 0;

  while (i < len) {
    while (i < len && (trimmed[i] === ',' || /\s/.test(trimmed[i]))) i += 1;
    if (i >= len) break;

    const urlStart = i;
    while (i < len && !/\s/.test(trimmed[i])) i += 1;
    let url = trimmed.slice(urlStart, i);
    let descriptor = '';

    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      while (i < len && /\s/.test(trimmed[i])) i += 1;
      const descStart = i;
      while (i < len && trimmed[i] !== ',') i += 1;
      descriptor = trimmed.slice(descStart, i).trim();
      if (i < len && trimmed[i] === ',') i += 1;
    }

    if (!url) continue;
    let score = index;
    const widthMatch = /^(\d+)w$/i.exec(descriptor);
    const densityMatch = /^(\d+(?:\.\d+)?)x$/i.exec(descriptor);
    if (widthMatch) {
      score = Number.parseInt(widthMatch[1], 10);
    } else if (densityMatch) {
      score = Math.round(Number.parseFloat(densityMatch[1]) * 1000);
    }
    entries.push({ url, score });
    index += 1;
  }

  if (entries.length === 0) return null;
  entries.sort((a, b) => b.score - a.score);
  return entries[0].url;
}

function resolveCandidateImageUrl(rawCandidate: string | undefined, baseUrl: string): string | null {
  if (!rawCandidate) return null;
  const trimmed = rawCandidate.trim();
  if (!trimmed || CONTROL_OR_C1_RE.test(trimmed) || WS_OR_BACKSLASH_RE.test(trimmed)) return null;
  if (/^(?:data|blob|javascript|about|mailto|tel|file):/i.test(trimmed)) return null;

  let resolved: URL;
  try {
    resolved = new URL(trimmed, baseUrl);
  } catch {
    return null;
  }

  const validated = validatePublicHttpUrl(resolved.href);
  if (!validated) return null;

  const pathAndQuery = `${validated.pathname}${validated.search}`;
  if (NON_CATALOG_IMAGE_EXT_RE.test(validated.pathname) && !ALLOWED_QUERY_IMAGE_FORMAT_RE.test(pathAndQuery)) {
    return null;
  }

  return validated.href;
}

function isLikelyJunkImgElement(attrs: Record<string, string>, resolvedUrl: string): boolean {
  const width = attrs.width ? Number.parseInt(attrs.width, 10) : NaN;
  const height = attrs.height ? Number.parseInt(attrs.height, 10) : NaN;
  if ((Number.isFinite(width) && width > 0 && width < 100) || (Number.isFinite(height) && height > 0 && height < 100)) {
    return true;
  }

  const combinedMeta = `${attrs.class ?? ''} ${attrs.id ?? ''}`.trim();
  if (combinedMeta && JUNK_IMAGE_ATTR_RE.test(combinedMeta)) {
    return true;
  }

  try {
    const parsed = new URL(resolvedUrl);
    if (JUNK_IMAGE_PATH_RE.test(parsed.pathname)) {
      return true;
    }
  } catch {
    return true;
  }

  return false;
}

const IGNORED_HTML_BLOCK_TAGS = ['script', 'style', 'svg', 'template'] as const;

function isHtmlTagBoundary(ch: string | undefined): boolean {
  return (
    ch === undefined
    || ch === '>'
    || ch === '/'
    || ch === ' '
    || ch === '\t'
    || ch === '\n'
    || ch === '\r'
    || ch === '\f'
  );
}

function stripHtmlIgnoredBlocksLinear(html: string): string {
  const lower = asciiLowercase(html);
  const len = html.length;
  const chunks: string[] = [];
  let cursor = 0;
  let i = 0;

  while (i < len) {
    const lt = lower.indexOf('<', i);
    if (lt === -1) break;

    if (lower.startsWith('<!--', lt)) {
      chunks.push(html.slice(cursor, lt));
      const end = lower.indexOf('-->', lt + 4);
      if (end === -1) {
        cursor = len;
        break;
      }
      chunks.push(' ');
      cursor = end + 3;
      i = cursor;
      continue;
    }

    let matchedBlockTag: string | null = null;
    for (const tagName of IGNORED_HTML_BLOCK_TAGS) {
      if (lower.startsWith(tagName, lt + 1) && isHtmlTagBoundary(lower[lt + 1 + tagName.length])) {
        matchedBlockTag = tagName;
        break;
      }
    }

    if (matchedBlockTag) {
      chunks.push(html.slice(cursor, lt));
      const openEnd = lower.indexOf('>', lt + 1 + matchedBlockTag.length);
      if (openEnd === -1) {
        cursor = len;
        break;
      }
      const closeNeedle = `</${matchedBlockTag}`;
      let searchFrom = openEnd + 1;
      let closeEnd = -1;
      while (searchFrom < len) {
        const closeStart = lower.indexOf(closeNeedle, searchFrom);
        if (closeStart === -1) break;
        const afterName = closeStart + closeNeedle.length;
        if (isHtmlTagBoundary(lower[afterName])) {
          const gt = lower.indexOf('>', afterName);
          closeEnd = gt === -1 ? len : gt + 1;
          break;
        }
        searchFrom = afterName;
      }
      chunks.push(' ');
      if (closeEnd === -1) {
        cursor = len;
        break;
      }
      cursor = closeEnd;
      i = cursor;
      continue;
    }

    i = lt + 1;
  }

  if (cursor < len) {
    chunks.push(html.slice(cursor));
  }
  return chunks.join('');
}

function extractHtmlTitleLinear(cleanedHtml: string, lowerHtml: string): string | null {
  const len = lowerHtml.length;
  let i = 0;
  while (i < len) {
    const start = lowerHtml.indexOf('<title', i);
    if (start === -1) return null;
    if (!isHtmlTagBoundary(lowerHtml[start + 6])) {
      i = start + 6;
      continue;
    }
    const openEnd = lowerHtml.indexOf('>', start + 6);
    if (openEnd === -1) return null;
    const closeStart = lowerHtml.indexOf('</title', openEnd + 1);
    if (closeStart === -1) return null;
    const rawTitle = cleanedHtml.slice(openEnd + 1, closeStart).replace(/\s+/g, ' ');
    return cleanSingleLine(decodeHtmlEntities(rawTitle), 300);
  }
  return null;
}

function findHtmlTagCloseIndex(source: string, attrStart: number): number {
  const maxEnd = Math.min(source.length, attrStart + MAX_HTML_TAG_SCAN_CHARS);
  let quote: '"' | "'" | '' = '';
  for (let pos = attrStart; pos < maxEnd; pos += 1) {
    const ch = source[pos];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return pos;
    }
  }
  return source.indexOf('>', attrStart);
}

// HTML tag names use ASCII folding. Unicode lowercasing (e.g. capital dotted I)
// can change the length and invalidate offsets used against the original source.
function asciiLowercase(html: string): string {
  return html.replace(/[A-Z]+/g, ascii => ascii.toLowerCase());
}

function documentImageBase(html: string, lower: string, documentUrl: string): string {
  const startTag = /<[a-z][a-z\d:-]*/g;
  let match: RegExpExecArray | null;
  while ((match = startTag.exec(lower)) !== null) {
    const attrStart = startTag.lastIndex;
    const end = findHtmlTagCloseIndex(html, attrStart);
    if (end === -1) break;
    startTag.lastIndex = end + 1;
    if (match[0] !== '<base' || !isHtmlTagBoundary(lower[attrStart])) continue;
    const { href } = parseTagAttributes(html.slice(attrStart, Math.min(end, attrStart + MAX_HTML_TAG_SCAN_CHARS)));
    if (href === undefined) continue;
    try {
      const base = new URL(href, documentUrl);
      return base.protocol === 'http:' || base.protocol === 'https:' ? base.href : documentUrl;
    } catch {
      return documentUrl;
    }
  }
  return documentUrl;
}

export function extractHtmlCatalogMetadata(html: string, documentUrl: string): ExtractedHtmlCatalog {
  const cleanedHtml = stripHtmlIgnoredBlocksLinear(html);
  const lowerHtml = asciiLowercase(cleanedHtml);
  const baseUrl = documentImageBase(cleanedHtml, lowerHtml, documentUrl);

  let ogTitle: string | null = null;
  let twitterTitle: string | null = null;
  const htmlTitle = extractHtmlTitleLinear(cleanedHtml, lowerHtml);
  let ogDescription: string | null = null;
  let twitterDescription: string | null = null;
  let metaDescription: string | null = null;
  let siteName: string | null = null;

  const ogImages: string[] = [];
  const twitterImages: string[] = [];
  const linkImages: string[] = [];
  const bodyImages: string[] = [];

  const len = cleanedHtml.length;
  let i = 0;
  while (i < len) {
    const lt = lowerHtml.indexOf('<', i);
    if (lt === -1) break;

    let tag: 'meta' | 'link' | 'img' | null = null;
    let attrStart = lt + 1;
    if (lowerHtml.startsWith('meta', lt + 1) && isHtmlTagBoundary(lowerHtml[lt + 5])) {
      tag = 'meta';
      attrStart = lt + 5;
    } else if (lowerHtml.startsWith('link', lt + 1) && isHtmlTagBoundary(lowerHtml[lt + 5])) {
      tag = 'link';
      attrStart = lt + 5;
    } else if (lowerHtml.startsWith('img', lt + 1) && isHtmlTagBoundary(lowerHtml[lt + 4])) {
      tag = 'img';
      attrStart = lt + 4;
    }

    if (!tag) {
      i = lt + 1;
      continue;
    }

    const closeIdx = findHtmlTagCloseIndex(cleanedHtml, attrStart);
    if (closeIdx === -1) {
      // No closing '>' exists anywhere in the remaining document; terminate scan in O(N).
      break;
    }

    const rawAttrs = cleanedHtml.slice(attrStart, Math.min(closeIdx, attrStart + MAX_HTML_TAG_SCAN_CHARS));
    i = closeIdx + 1;

    const attrs = parseTagAttributes(rawAttrs);

    if (tag === 'meta') {
      const key = (attrs.property || attrs.name || '').trim().toLowerCase();
      const content = attrs.content ?? '';
      if (!key || !content.trim()) continue;

      if (key === 'og:title' && !ogTitle) {
        ogTitle = cleanSingleLine(content, 300);
      } else if (key === 'twitter:title' && !twitterTitle) {
        twitterTitle = cleanSingleLine(content, 300);
      } else if (key === 'og:description' && !ogDescription) {
        ogDescription = cleanOptionalText(content, 2000);
      } else if (key === 'twitter:description' && !twitterDescription) {
        twitterDescription = cleanOptionalText(content, 2000);
      } else if (key === 'description' && !metaDescription) {
        metaDescription = cleanOptionalText(content, 2000);
      } else if ((key === 'og:site_name' || key === 'author') && !siteName) {
        siteName = cleanSingleLine(content, 120);
      } else if (key === 'og:image:secure_url' || key === 'og:image' || key === 'og:image:url') {
        const resolved = resolveCandidateImageUrl(content, baseUrl);
        if (resolved && !/\/favicon\b/i.test(resolved)) ogImages.push(resolved);
      } else if (key === 'twitter:image' || key === 'twitter:image:src') {
        const resolved = resolveCandidateImageUrl(content, baseUrl);
        if (resolved && !/\/favicon\b/i.test(resolved)) twitterImages.push(resolved);
      }
    } else if (tag === 'link') {
      const relTokens = (attrs.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      if (relTokens.includes('image_src') && attrs.href) {
        const resolved = resolveCandidateImageUrl(attrs.href, baseUrl);
        if (resolved && !/\/favicon\b/i.test(resolved)) linkImages.push(resolved);
      }
    } else if (tag === 'img') {
      const rawCandidates = [
        attrs['data-original'],
        attrs['data-src'],
        attrs['data-lazy-src'],
        attrs['data-url'],
        attrs['data-srcset'] ? pickBestSrcsetCandidate(attrs['data-srcset']) ?? undefined : undefined,
        attrs.srcset ? pickBestSrcsetCandidate(attrs.srcset) ?? undefined : undefined,
        attrs.src,
      ];
      for (const rawCandidate of rawCandidates) {
        const resolved = resolveCandidateImageUrl(rawCandidate, baseUrl);
        if (!resolved) continue;
        if (isLikelyJunkImgElement(attrs, resolved)) continue;
        bodyImages.push(resolved);
        break;
      }
    }
  }

  const title = ogTitle ?? twitterTitle ?? htmlTitle;
  const description = ogDescription ?? twitterDescription ?? metaDescription;
  const textParts: string[] = [];
  if (title) textParts.push(title);
  if (description && description !== title) textParts.push(description);

  const seen = new Set<string>();
  const imageCandidateUrls: string[] = [];
  for (const group of [ogImages, twitterImages, linkImages, bodyImages]) {
    for (const url of group) {
      if (seen.has(url)) continue;
      seen.add(url);
      imageCandidateUrls.push(url);
      if (imageCandidateUrls.length >= MAX_GENERIC_IMAGE_CANDIDATES) break;
    }
    if (imageCandidateUrls.length >= MAX_GENERIC_IMAGE_CANDIDATES) break;
  }

  return {
    title,
    description,
    siteName,
    text: textParts.join('\n\n').slice(0, 8000),
    imageCandidateUrls,
  };
}

function decodeHtmlBytes(bytes: Uint8Array, contentTypeHeader: string | null): string {
  const charsetFromHeader = /charset\s*=\s*["']?([a-z0-9._-]+)/i.exec(contentTypeHeader ?? '')?.[1];
  const asciiProbe = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 2048)));
  const charsetFromMeta =
    /<meta[^>]+charset\s*=\s*["']?\s*([a-z0-9._-]+)/i.exec(asciiProbe)?.[1]
    ?? /<meta[^>]+content\s*=\s*["'][^"']*charset=([a-z0-9._-]+)/i.exec(asciiProbe)?.[1];
  const candidateCharset = (charsetFromHeader ?? charsetFromMeta ?? 'utf-8').trim().toLowerCase();
  try {
    return new TextDecoder(candidateCharset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

function looksLikeHtmlDocument(bytes: Uint8Array): boolean {
  const probe = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.byteLength, 512))).trimStart().toLowerCase();
  return probe.startsWith('<!doctype html')
    || probe.startsWith('<html')
    || probe.startsWith('<head')
    || probe.startsWith('<meta')
    || probe.includes('<html');
}

export async function scrapeGenericPublicUrl(
  rawUrl: string,
  options?: {
    fetchImpl?: typeof fetch;
    resolveDns?: PublicDnsResolver;
    maxImages?: number;
    maxBytesPerImage?: number;
    maxHtmlBytes?: number;
    maxRedirects?: number;
    timeoutMs?: number;
    deadlineAt?: number;
    signal?: AbortSignal;
  },
): Promise<ScrapedGenericUrlResult> {
  const validated = validatePublicHttpUrl(rawUrl);
  if (!validated) {
    return { status: 'ssrf_blocked', url: rawUrl };
  }

  const fetchImpl = options?.fetchImpl;
  const maxImages = Math.max(0, Math.min(options?.maxImages ?? DEFAULT_MAX_IMAGES, DEFAULT_MAX_IMAGES));
  const maxBytesPerImage = Math.max(1, options?.maxBytesPerImage ?? DEFAULT_MAX_BYTES_PER_IMAGE);
  const maxHtmlBytes = Math.max(1, options?.maxHtmlBytes ?? MAX_GENERIC_HTML_BYTES);
  const maxRedirects = options?.maxRedirects ?? DEFAULT_MAX_REDIRECT_HOPS;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SCRAPE_TIMEOUT_MS;
  const deadlineAt = options?.deadlineAt;
  const signal = options?.signal;

  const mainFetch = await fetchPublicUrlSafe(validated.href, {
    fetchImpl,
    resolveDns: options?.resolveDns,
    maxRedirects,
    timeoutMs,
    deadlineAt,
    signal,
    headers: {
      Accept: 'text/html,application/xhtml+xml,image/webp,image/png,image/jpeg;q=0.9,*/*;q=0.5',
    },
  });

  if (!mainFetch.ok) {
    if (mainFetch.reason === 'ssrf_blocked') {
      return { status: 'ssrf_blocked', url: validated.href };
    }
    return {
      status: 'unavailable',
      url: validated.href,
      reason: mainFetch.reason === 'too_many_redirects'
        ? 'too_many_redirects'
        : mainFetch.reason === 'timeout' || mainFetch.reason === 'aborted'
          ? 'timeout'
          : 'network',
    };
  }

  const { response, finalUrl } = mainFetch;
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return { status: 'unavailable', url: finalUrl, reason: 'http_error' };
  }

  const rawContentType = response.headers.get('content-type');
  const mime = (rawContentType ?? '').split(';')[0].trim().toLowerCase();
  const isImageLikeHeader =
    (mime.startsWith('image/') && mime !== 'image/svg+xml' && mime !== 'image/gif' && mime !== 'image/x-icon' && mime !== 'image/vnd.microsoft.icon')
    || mime === 'application/octet-stream'
    || (mime === '' && DIRECT_IMAGE_EXTENSION_RE.test(finalUrl));
  const isHtmlLikeHeader = mime === 'text/html' || mime === 'application/xhtml+xml' || mime === 'text/plain' || mime === '';

  if (!isImageLikeHeader && !isHtmlLikeHeader) {
    await response.body?.cancel().catch(() => {});
    return { status: 'unavailable', url: finalUrl, reason: 'unsupported_content' };
  }

  const readCap = isImageLikeHeader ? maxBytesPerImage : maxHtmlBytes;
  let bytes: Uint8Array | null;
  try {
    bytes = await readResponseBytesCapped(response, readCap);
  } catch {
    return { status: 'unavailable', url: finalUrl, reason: 'network' };
  }
  if (!bytes || bytes.byteLength === 0) {
    return { status: 'unavailable', url: finalUrl, reason: 'unsupported_content' };
  }

  // 1. Direct image detection by strict magic bytes (JPEG / PNG / WebP)
  const directMime = sniffStrictCatalogImageMime(bytes);
  if (directMime) {
    const fetchedImages: FetchedTweetImage[] = maxImages > 0
      ? [{
          index: 0,
          sourceUrl: finalUrl,
          mimeType: directMime,
          byteSize: bytes.byteLength,
          dataBase64: encodeUint8ArrayToBase64(bytes),
        }]
      : [];
    return {
      status: 'ok',
      sourceTier: 'direct_image',
      url: finalUrl,
      authorName: null,
      text: '',
      fetchedImages,
    };
  }

  // 2. HTML page extraction
  const isHtmlDocument = mime === 'text/html' || mime === 'application/xhtml+xml' || looksLikeHtmlDocument(bytes);
  if (!isHtmlDocument || bytes.byteLength > maxHtmlBytes) {
    return { status: 'unavailable', url: finalUrl, reason: 'unsupported_content' };
  }

  const html = decodeHtmlBytes(bytes, rawContentType);
  const extracted = extractHtmlCatalogMetadata(html, finalUrl);
  const fetchedImages: FetchedTweetImage[] = [];

  if (maxImages > 0 && extracted.imageCandidateUrls.length > 0) {
    let originReferer: string | undefined;
    try {
      originReferer = `${new URL(finalUrl).origin}/`;
    } catch {
      originReferer = undefined;
    }

    const seenFinalImageUrls = new Set<string>();
    for (const candidateUrl of extracted.imageCandidateUrls) {
      if (fetchedImages.length >= maxImages) break;
      if (computeAttemptTimeoutMs(timeoutMs, deadlineAt, signal) === null) break;

      const imgFetch = await fetchPublicUrlSafe(candidateUrl, {
        fetchImpl,
        resolveDns: options?.resolveDns,
        maxRedirects: Math.min(maxRedirects, MAX_GENERIC_IMAGE_REDIRECT_HOPS),
        timeoutMs: Math.min(DEFAULT_IMAGE_TIMEOUT_MS, timeoutMs),
        deadlineAt,
        signal,
        headers: {
          Accept: 'image/webp,image/png,image/jpeg,*/*;q=0.5',
          ...(originReferer ? { Referer: originReferer } : {}),
        },
      });

      if (!imgFetch.ok) continue;
      if (!imgFetch.response.ok) {
        await imgFetch.response.body?.cancel().catch(() => {});
        continue;
      }
      // CDNs may return an HTML login page for a private image. Discard an
      // explicitly unsupported type without spending the image download budget.
      const mime = (imgFetch.response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (seenFinalImageUrls.has(imgFetch.finalUrl) || (mime && ![
        'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/png', 'image/x-png', 'image/webp', 'application/octet-stream',
      ].includes(mime))) {
        await imgFetch.response.body?.cancel().catch(() => {});
        continue;
      }

      let imgBytes: Uint8Array | null;
      try {
        imgBytes = await readResponseBytesCapped(imgFetch.response, maxBytesPerImage);
      } catch {
        continue;
      }
      if (!imgBytes || imgBytes.byteLength === 0) continue;

      const sniffedMime = sniffStrictCatalogImageMime(imgBytes);
      if (!sniffedMime) continue;

      seenFinalImageUrls.add(imgFetch.finalUrl);
      fetchedImages.push({
        index: fetchedImages.length,
        sourceUrl: imgFetch.finalUrl,
        mimeType: sniffedMime,
        byteSize: imgBytes.byteLength,
        dataBase64: encodeUint8ArrayToBase64(imgBytes),
      });
    }
  }

  return {
    status: 'ok',
    sourceTier: 'generic_web',
    url: finalUrl,
    authorName: extracted.siteName,
    text: extracted.text,
    fetchedImages,
  };
}
