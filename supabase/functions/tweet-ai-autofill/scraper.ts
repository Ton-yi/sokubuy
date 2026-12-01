export type TweetScrapeTier = 'fxtwitter' | 'syndication' | 'vxtwitter' | 'x_api_v2';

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
const PBS_VARIANT_NAMES = ['orig', '4096x4096', 'large'] as const;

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
const DEFAULT_SCRAPE_TIMEOUT_MS = 8_000;
const DEFAULT_IMAGE_TIMEOUT_MS = 12_000;
const DEFAULT_MAX_IMAGES = 4;
const DEFAULT_MAX_BYTES_PER_IMAGE = 15 * 1024 * 1024;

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

export function buildPbsVariantUrls(rawUrl: string): string[] {
  const parsed = validatePbsImageUrl(rawUrl);
  if (!parsed) return [];

  const cleanPathname = parsed.pathname.replace(PBS_LEGACY_SIZE_SUFFIX, '');
  const rawFormat = parsed.searchParams.get('format')?.toLowerCase().trim() ?? null;
  const preservedFormat = rawFormat && ALLOWED_PBS_FORMATS.has(rawFormat) ? rawFormat : null;

  const variants: string[] = [];
  const seen = new Set<string>();
  for (const name of PBS_VARIANT_NAMES) {
    const candidate = new URL(`https://pbs.twimg.com${cleanPathname}`);
    if (preservedFormat) candidate.searchParams.set('format', preservedFormat);
    candidate.searchParams.set('name', name);
    const validated = validatePbsImageUrl(candidate.href);
    if (!validated || seen.has(validated.href)) continue;
    seen.add(validated.href);
    variants.push(validated.href);
  }

  return variants;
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
  },
): Promise<FetchedTweetImage[]> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const maxImages = Math.max(0, Math.min(options?.maxImages ?? DEFAULT_MAX_IMAGES, DEFAULT_MAX_IMAGES));
  const maxBytesPerImage = Math.max(1, options?.maxBytesPerImage ?? DEFAULT_MAX_BYTES_PER_IMAGE);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_IMAGE_TIMEOUT_MS;
  const deadlineAt = options?.deadlineAt;
  const signal = options?.signal;

  const results: FetchedTweetImage[] = [];
  if (maxImages === 0 || !Array.isArray(mediaUrls)) return results;

  for (const rawUrl of mediaUrls) {
    if (results.length >= maxImages) break;
    if (computeAttemptTimeoutMs(timeoutMs, deadlineAt, signal) === null) break;
    const variants = buildPbsVariantUrls(rawUrl);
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
        sourceUrl: valid.href,
        mimeType,
        byteSize: bytes.byteLength,
        dataBase64: encodeUint8ArrayToBase64(bytes),
      });
      break;
    }
  }

  return results;
}
