import {
  encodeUint8ArrayToBase64,
  fetchPublicUrlSafe,
  fetchTweetImagesSafe,
  parseStrictTweetUrl,
  scrapeGenericPublicUrl,
  scrapeTweetWithFallback,
  sniffStrictCatalogImageMime,
  validatePbsImageUrl,
  validatePublicHttpUrl,
  type FetchedTweetImage,
  type PublicDnsResolver,
} from '../tweet-ai-autofill/scraper.ts';
import { buildGeminiThinkingConfig, encodeGeminiModelPath, isUnavailableModel, readAllowlistedUpstreamErrorCode } from '../tweet-ai-autofill/providers.ts';

export type CatalogSourceTier = 'booth_url' | 'x_profile' | 'x_search' | 'pixiv' | 'public_web';

export type CatalogCandidateImage = FetchedTweetImage & {
  postUrl: string;
  postText: string;
  authorHandle: string | null;
  sourceTier: CatalogSourceTier;
  tweetTotalPhotos?: number;
};

export type FinderQueryContext = {
  eventName: string;
  searchKeywords: string | null;
  eventDay: string | null;
  hallName: string | null;
  boothCode: string;
  boothName: string | null;
  boothInfoUrl: string | null;
  existingItems: readonly string[];
};

export type SourceDeps = {
  env: { get(name: string): string | undefined };
  fetchImpl: typeof fetch;
  resolveDns?: PublicDnsResolver;
  signal: AbortSignal;
  allowDirectGrounding?: boolean;
  groundingModel?: string;
};

const X_PROFILE_RESERVED = new Set([
  'home', 'explore', 'notifications', 'messages', 'i', 'search', 'intent',
  'hashtag', 'settings', 'compose', 'login', 'logout', 'signup', 'tos', 'privacy',
]);
const X_HOSTS = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com']);
const PIXIV_ARTWORK_RE = /^https?:\/\/(?:www\.)?pixiv\.net\/(?:[a-z]{2}\/)?artworks\/([0-9]{1,15})(?:[/?#]|$)/i;
const VERTEX_REDIRECT_HOST = 'vertexaisearch.cloud.google.com';
const MAX_CANDIDATE_IMAGES = 4;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_CANDIDATE_BYTES = 12 * 1024 * 1024;
const MAX_PIXIV_JSON_BYTES = 512 * 1024;
const DEFAULT_GROUNDING_MODEL = 'gemini-2.5-flash';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Parse `https://x.com/<handle>` or `twitter.com/<handle>` (non-status profile URL). */
export function parseXProfileHandle(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || parseStrictTweetUrl(rawUrl)) return null;
  const parsed = validatePublicHttpUrl(rawUrl);
  if (!parsed || !X_HOSTS.has(parsed.hostname.toLowerCase())) return null;
  const parts = parsed.pathname.split('/').filter(Boolean);
  if (parts.length !== 1) return null;
  const handle = parts[0]!.replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{1,32}$/.test(handle) || X_PROFILE_RESERVED.has(handle.toLowerCase())) return null;
  return handle;
}

export function parsePixivArtworkId(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const m = PIXIV_ARTWORK_RE.exec(rawUrl.trim());
  return m ? m[1]! : null;
}

/** Resolve numbered editions consistently for search aliases and the Vision result. */
export function numberedEditions(text: string) {
  const normalized = text.normalize('NFKC');
  const comiket = /\bC(\d{2,3})\b/i.exec(normalized) ?? /(?:コミケ|コミックマーケット|Comiket)\s*(\d{2,3})(?!\d)/i.exec(normalized);
  const comitia = /(?:COMITIA|コミティア)\s*(\d{2,3})(?!\d)/i.exec(normalized);
  return { comiket: comiket?.[1], comitia: comitia?.[1] };
}

/** Build normalized search aliases from eventName + optional searchKeywords. */
export function buildEventSearchTerms(eventName: string, searchKeywords: string | null): string[] {
  const raw: string[] = [];
  if (searchKeywords?.trim()) {
    for (const token of searchKeywords.split(/[\s,、，/|]+/).map(s => s.trim()).filter(Boolean)) {
      raw.push(token);
    }
  }
  const trimmedName = eventName.trim();
  if (trimmedName) raw.push(trimmedName);

  const combined = `${searchKeywords ?? ''} ${trimmedName}`;
  const { comiket, comitia } = numberedEditions(combined);
  if (comiket) raw.push(`C${comiket}`, `コミケ${comiket}`);
  if (comitia) raw.push(`COMITIA${comitia}`, `コミティア${comitia}`);
  const m3 = /\bM3[-\s]?(20\d{2})\s*(春|秋|spring|autumn)?/i.exec(combined);
  if (m3) raw.push(`M3-${m3[1]}${m3[2] ? m3[2] : ''}`);

  const seen = new Set<string>();
  const out: string[] = [];
  for (const term of raw) {
    const key = term.toLowerCase();
    if (!seen.has(key)) { seen.add(key); out.push(term); }
  }
  return out.slice(0, 6);
}

/** Normalize booth code variants (e.g. `東A-01a` -> `A-01a`, `A01a`). */
export function buildBoothCodeVariants(boothCode: string): string[] {
  const clean = boothCode.normalize('NFKC').trim();
  if (!clean) return [];
  const compact = clean.replace(/[-\s_]+/g, '');
  const out = [clean];
  if (compact && compact !== clean) out.push(compact);
  return out;
}

function validateHttpsBaseUrl(raw: string): string {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('Invalid HTTPS base URL.');
  }
  return parsed.href.replace(/\/+$/, '');
}

async function readResponseBytesCapped(res: Response, maxBytes: number): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      size += value.byteLength;
      if (size > maxBytes) { void reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
  } catch {
    void reader.cancel().catch(() => {});
    return null;
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) { merged.set(c, offset); offset += c.byteLength; }
  return merged;
}

function isVertexGroundingRedirect(rawUrl: string): boolean {
  const parsed = validatePublicHttpUrl(rawUrl);
  return Boolean(parsed && parsed.hostname.toLowerCase() === VERTEX_REDIRECT_HOST && parsed.pathname.startsWith('/grounding-api-redirect/'));
}

async function resolveGroundingRedirect(rawUrl: string, deps: SourceDeps): Promise<string | null> {
  const res = await fetchPublicUrlSafe(rawUrl, {
    fetchImpl: deps.fetchImpl,
    resolveDns: deps.resolveDns,
    timeoutMs: 4_000,
    maxRedirects: 3,
    signal: deps.signal,
  });
  if (!res.ok) return null;
  void res.response.body?.cancel().catch(() => {});
  return res.finalUrl && !isVertexGroundingRedirect(res.finalUrl) ? res.finalUrl : null;
}

/** Call Gemini REST API with `tools: [{ google_search: {} }]` Grounding to discover canonical public URLs. */
export async function searchUrlsViaGeminiGrounding(
  query: string,
  deps: SourceDeps,
): Promise<{ urls: string[]; grounded: boolean; failed: boolean }> {
  if (deps.allowDirectGrounding === false) return { urls: [], grounded: false, failed: false };
  const apiKey = deps.env.get('GEMINI_API_KEY')?.trim();
  if (!apiKey) return { urls: [], grounded: false, failed: false };
  const base = validateHttpsBaseUrl(
    deps.env.get('GEMINI_BASE_URL')?.trim() || 'https://generativelanguage.googleapis.com/v1beta',
  );
  const model = encodeGeminiModelPath(
    deps.groundingModel?.trim() || deps.env.get('GEMINI_GROUNDING_MODEL')?.trim() || DEFAULT_GROUNDING_MODEL,
  );
  const url = `${base}/models/${model}:generateContent`;
  const timeoutSignal = AbortSignal.any([deps.signal, AbortSignal.timeout(14_000)]);
  const generationConfig: Record<string, unknown> = { temperature: 0.1, maxOutputTokens: 4096 };
  const thinkingConfig = buildGeminiThinkingConfig(model);
  if (thinkingConfig) generationConfig.thinkingConfig = thinkingConfig;

  try {
    const res = await deps.fetchImpl(url, {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [{
            text: `Find official doujinshi circle catalog / oshinagaki (お品書き / 品書 / 新刊情報) URLs matching:\n${query}\nList the exact canonical public URLs (e.g. https://x.com/user/status/123 or https://www.pixiv.net/artworks/123) one per line.`,
          }],
        }],
        tools: [{ google_search: {} }],
        generationConfig,
      }),
      signal: timeoutSignal,
    });
    if (!res.ok) {
      if (model !== DEFAULT_GROUNDING_MODEL && isUnavailableModel(res.status, await readAllowlistedUpstreamErrorCode(res))) {
        return searchUrlsViaGeminiGrounding(query, { ...deps, groundingModel: DEFAULT_GROUNDING_MODEL, signal: timeoutSignal });
      }
      return { urls: [], grounded: false, failed: true };
    }
    const data = await res.json();
    const directUrls = new Set<string>();
    const redirectUrls = new Set<string>();
    const candidates = data?.candidates;
    if (!Array.isArray(candidates) || !candidates.some(cand => Array.isArray(cand?.content?.parts)
        || Array.isArray(cand?.groundingMetadata?.groundingChunks))) return { urls: [], grounded: false, failed: true };
    for (const cand of candidates) {
      const parts = cand?.content?.parts;
      if (Array.isArray(parts)) {
        for (const part of parts) {
          if (typeof part?.text === 'string') {
            for (const m of part.text.matchAll(/https?:\/\/[^\s"'<>)\]]+/gi)) {
              const cleaned = m[0].replace(/[.,;:!?)]+$/, '');
              if (isVertexGroundingRedirect(cleaned)) redirectUrls.add(cleaned);
              else directUrls.add(cleaned);
            }
          }
        }
      }
      const chunks = cand?.groundingMetadata?.groundingChunks;
      if (Array.isArray(chunks)) {
        for (const chunk of chunks) {
          const uri = chunk?.web?.uri;
          if (typeof uri === 'string' && /^https?:\/\//i.test(uri)) {
            const trimmed = uri.trim();
            if (isVertexGroundingRedirect(trimmed)) redirectUrls.add(trimmed);
            else directUrls.add(trimmed);
          }
        }
      }
    }

    // Resolve up to 4 Vertex redirect chunks safely via SSRF-guarded fetchPublicUrlSafe (cancelling bodies).
    const resolved = await Promise.all(
      [...redirectUrls].slice(0, 4).map(u => resolveGroundingRedirect(u, deps)),
    );
    for (const finalUrl of resolved) {
      if (finalUrl) directUrls.add(finalUrl);
    }
    return { urls: [...directUrls], grounded: true, failed: false };
  } catch {
    return { urls: [], grounded: false, failed: true };
  }
}

/** Search recent tweets via X API v2 (with `X_BEARER_TOKEN`) and return candidate images directly. */
export async function searchXApiV2Recent(
  xQuery: string,
  tier: CatalogSourceTier,
  deps: SourceDeps,
  onFailure?: () => void,
): Promise<CatalogCandidateImage[]> {
  const token = deps.env.get('X_BEARER_TOKEN')?.trim();
  if (!token) return [];
  const params = new URLSearchParams({
    query: xQuery.slice(0, 500),
    max_results: '10',
    expansions: 'attachments.media_keys,author_id',
    'tweet.fields': 'created_at,text,author_id',
    'media.fields': 'url,type,width,height',
    'user.fields': 'username,name',
  });
  const timeoutSignal = AbortSignal.any([deps.signal, AbortSignal.timeout(8_000)]);
  let payload: unknown;
  try {
    const res = await deps.fetchImpl(`https://api.twitter.com/2/tweets/search/recent?${params.toString()}`, {
      method: 'GET', redirect: 'error',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: timeoutSignal,
    });
    if (res.ok) payload = await res.json();
  } catch {
    // Report an unavailable source separately from a successful, empty search.
  }
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    if (!(isRecord(payload) && isRecord(payload.meta) && payload.meta.result_count === 0)) onFailure?.();
    return [];
  }

  const includes = isRecord(payload.includes) ? payload.includes : {};
  const mediaByKey = new Map<string, string>();
  if (Array.isArray(includes.media)) {
    for (const m of includes.media) {
      if (isRecord(m) && typeof m.media_key === 'string' && m.type === 'photo' && typeof m.url === 'string') {
        if (validatePbsImageUrl(m.url)) mediaByKey.set(m.media_key, m.url);
      }
    }
  }
  const userById = new Map<string, string>();
  if (Array.isArray(includes.users)) {
    for (const u of includes.users) {
      if (isRecord(u) && typeof u.id === 'string' && typeof u.username === 'string') {
        userById.set(u.id, u.username);
      }
    }
  }

  const scored = payload.data
    .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.id === 'string')
    .map(tweet => {
      const text = typeof tweet.text === 'string' ? tweet.text : '';
      const keys = isRecord(tweet.attachments) && Array.isArray(tweet.attachments.media_keys)
        ? tweet.attachments.media_keys.filter((k): k is string => typeof k === 'string')
        : [];
      const urls = keys.map(k => mediaByKey.get(k)).filter((u): u is string => Boolean(u));
      let score = urls.length > 0 ? 1 : 0;
      if (/お品書き|品書|新刊|頒布|メニュー|oshinagaki|catalog/i.test(text)) score += 5;
      return { tweet, text, urls, score };
    })
    .filter(item => item.urls.length > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const results: CatalogCandidateImage[] = [];
  for (const item of scored) {
    if (results.length >= MAX_CANDIDATE_IMAGES) break;
    const handle = typeof item.tweet.author_id === 'string' ? userById.get(item.tweet.author_id) ?? null : null;
    const postUrl = handle
      ? `https://x.com/${handle}/status/${item.tweet.id}`
      : `https://x.com/i/web/status/${item.tweet.id}`;
    const targetPhotoCount = item.urls.length;
    const remainingSlots = MAX_CANDIDATE_IMAGES - results.length;
    const fetched = await fetchTweetImagesSafe(item.urls.slice(0, Math.min(targetPhotoCount, remainingSlots)), {
      fetchImpl: deps.fetchImpl,
      maxImages: Math.min(targetPhotoCount, remainingSlots),
      maxBytesPerImage: MAX_IMAGE_BYTES,
      timeoutMs: 7_000,
      signal: deps.signal,
      preferSize: 'large',
    });
    for (const img of fetched) {
      if (results.length >= MAX_CANDIDATE_IMAGES) break;
      results.push({
        ...img,
        index: results.length,
        postUrl,
        postText: item.text.slice(0, 1000),
        authorHandle: handle,
        sourceTier: tier,
        tweetTotalPhotos: targetPhotoCount,
      });
    }
  }
  return results;
}

/** Scrape a single validated tweet URL via fxtwitter/syndication and fetch ?name=large images. */
export async function fetchCandidatesFromTweetUrl(
  rawUrl: string,
  tier: CatalogSourceTier,
  deps: SourceDeps,
): Promise<CatalogCandidateImage[]> {
  const parsed = parseStrictTweetUrl(rawUrl);
  if (!parsed) return [];
  const scraped = await scrapeTweetWithFallback(parsed.statusId, {
    fetchImpl: deps.fetchImpl,
    xBearerToken: deps.env.get('X_BEARER_TOKEN')?.trim() || undefined,
    timeoutMs: 5_000,
    signal: deps.signal,
  });
  if (!scraped || scraped.mediaUrls.length === 0) return [];
  const images = await fetchTweetImagesSafe(scraped.mediaUrls, {
    fetchImpl: deps.fetchImpl,
    maxImages: MAX_CANDIDATE_IMAGES,
    maxBytesPerImage: MAX_IMAGE_BYTES,
    timeoutMs: 7_000,
    signal: deps.signal,
    preferSize: 'large',
  });
  return images.map((img, idx) => ({
    ...img,
    index: idx,
    postUrl: scraped.url || parsed.canonicalUrl,
    postText: scraped.text.slice(0, 1000),
    authorHandle: scraped.authorHandle,
    sourceTier: tier,
    tweetTotalPhotos: scraped.mediaUrls.length,
  }));
}

/** Tier 2: Fetch public Pixiv artwork metadata & image bytes with compliant Referer under SSRF guard. */
export async function fetchCandidatesFromPixivArtwork(
  artworkId: string,
  deps: SourceDeps,
): Promise<CatalogCandidateImage[]> {
  if (!/^[0-9]{1,15}$/.test(artworkId)) return [];
  const artworkUrl = `https://www.pixiv.net/artworks/${artworkId}`;
  const metaHeaders = {
    Accept: 'application/json',
    Referer: artworkUrl,
    'User-Agent': 'Mozilla/5.0 (compatible; SokubuyCatalogFinder/1.0)',
  };

  let title = '';
  let description = '';
  let authorName: string | null = null;
  const metaRes = await fetchPublicUrlSafe(`https://www.pixiv.net/ajax/illust/${artworkId}`, {
    fetchImpl: deps.fetchImpl,
    resolveDns: deps.resolveDns,
    headers: metaHeaders,
    timeoutMs: 6_000,
    maxRedirects: 0,
    signal: deps.signal,
  });
  if (metaRes.ok && metaRes.response.ok) {
    const bytes = await readResponseBytesCapped(metaRes.response, MAX_PIXIV_JSON_BYTES);
    if (bytes) {
      try {
        const json = JSON.parse(new TextDecoder().decode(bytes));
        if (isRecord(json) && isRecord(json.body)) {
          title = typeof json.body.illustTitle === 'string' ? json.body.illustTitle : '';
          description = typeof json.body.description === 'string'
            ? json.body.description.replace(/<[^>]+>/g, ' ').slice(0, 600)
            : '';
          authorName = typeof json.body.userName === 'string' ? json.body.userName : null;
        }
      } catch { /* ignore malformed metadata */ }
    }
  }

  const pagesRes = await fetchPublicUrlSafe(`https://www.pixiv.net/ajax/illust/${artworkId}/pages`, {
    fetchImpl: deps.fetchImpl,
    resolveDns: deps.resolveDns,
    headers: metaHeaders,
    timeoutMs: 6_000,
    maxRedirects: 0,
    signal: deps.signal,
  });
  if (!pagesRes.ok || !pagesRes.response.ok) return [];
  const pagesBytes = await readResponseBytesCapped(pagesRes.response, MAX_PIXIV_JSON_BYTES);
  if (!pagesBytes) return [];

  const imageUrls: string[] = [];
  try {
    const json = JSON.parse(new TextDecoder().decode(pagesBytes));
    if (isRecord(json) && Array.isArray(json.body)) {
      for (const page of json.body.slice(0, 3)) {
        if (!isRecord(page) || !isRecord(page.urls)) continue;
        const candidate = typeof page.urls.regular === 'string'
          ? page.urls.regular
          : typeof page.urls.original === 'string'
            ? page.urls.original
            : null;
        if (!candidate) continue;
        const validated = validatePublicHttpUrl(candidate);
        if (validated && validated.hostname.toLowerCase() === 'i.pximg.net') {
          imageUrls.push(validated.href);
        }
      }
    }
  } catch {
    return [];
  }

  const out: CatalogCandidateImage[] = [];
  for (const imgUrl of imageUrls) {
    if (out.length >= 3) break;
    const imgRes = await fetchPublicUrlSafe(imgUrl, {
      fetchImpl: deps.fetchImpl,
      resolveDns: deps.resolveDns,
      headers: { Referer: 'https://www.pixiv.net/', Accept: 'image/webp,image/png,image/jpeg,*/*;q=0.8' },
      timeoutMs: 8_000,
      maxRedirects: 0,
      signal: deps.signal,
    });
    if (!imgRes.ok || !imgRes.response.ok) continue;
    const bytes = await readResponseBytesCapped(imgRes.response, MAX_IMAGE_BYTES);
    if (!bytes || bytes.byteLength < 1024) continue;
    const mimeType = sniffStrictCatalogImageMime(bytes);
    if (!mimeType) continue;
    out.push({
      index: out.length,
      sourceUrl: imgUrl,
      mimeType,
      byteSize: bytes.byteLength,
      dataBase64: encodeUint8ArrayToBase64(bytes),
      postUrl: artworkUrl,
      postText: `${title}\n${description}`.trim().slice(0, 1000),
      authorHandle: authorName,
      sourceTier: 'pixiv',
    });
  }
  return out;
}

export type CatalogStageBatch = {
  candidates: CatalogCandidateImage[];
  /** Explicit direct catalog links (single tweet / Pixiv artwork) stop if Vision flags an edition mismatch. */
  isExplicitDirectLink: boolean;
};

export type CatalogWaterfall = {
  readonly hasSearchSource: boolean;
  readonly effectiveSearchTerms: string[];
  nextBatch(): Promise<CatalogStageBatch | null>;
  getState(): { searchedTiers: string[]; usedGrounding: boolean; groundingFailed: boolean; xSearchFailed: boolean };
};

/**
 * Staged 4-tier retrieval waterfall so Vision verification runs between stages:
 *   Stage 0: Direct boothInfoUrl OR recent X profile images (`from:<handle>`).
 *   Stage 1: Event-specific X profile grounding (if X profile) + Tier 1 X search.
 *   Stage 2: Tier 2 Pixiv search.
 *   Stage 3: Tier 3 Public webpage fallback (SSRF-guarded).
 * Rejecting unrelated/stale profile images never skips the event-specific search or later tiers.
 */
export function createCatalogWaterfall(
  ctx: FinderQueryContext,
  deps: SourceDeps,
): CatalogWaterfall {
  const searchedTiers: string[] = [];
  const seenImageUrls = new Set<string>();
  const seenTweetIds = new Set<string>();
  let usedGrounding = false;
  let groundingFailed = false;
  let xSearchFailed = false;
  const recordXFailure = () => { xSearchFailed = true; };
  const canSearchX = Boolean(deps.env.get('X_BEARER_TOKEN')?.trim());
  const canGround = deps.allowDirectGrounding !== false && Boolean(deps.env.get('GEMINI_API_KEY')?.trim());
  let stageIndex = 0;

  const markTier = (tier: string) => {
    if (!searchedTiers.includes(tier)) searchedTiers.push(tier);
  };

  const eventTerms = buildEventSearchTerms(ctx.eventName, ctx.searchKeywords);
  const quoted = (s: string) => '"' + s.replace(/"/g, ' ') + '"';
  const aliasQuery = (terms: string[]) => terms.length > 1 ? '(' + terms.join(' OR ') + ')' : terms.join('');
  const aliases = eventTerms.map(quoted);
  const eventQuery = aliasQuery(aliases);
  const boothVariants = buildBoothCodeVariants(ctx.boothCode);
  const circleTerm = ctx.boothName?.trim() || '';

  const tweetParsed = ctx.boothInfoUrl ? parseStrictTweetUrl(ctx.boothInfoUrl) : null;
  const xHandle = ctx.boothInfoUrl ? parseXProfileHandle(ctx.boothInfoUrl) : null;
  const pixivId = ctx.boothInfoUrl ? parsePixivArtworkId(ctx.boothInfoUrl) : null;
  const directSource = Boolean(!xHandle && ctx.boothInfoUrl && validatePublicHttpUrl(ctx.boothInfoUrl));

  const collectInto = (target: CatalogCandidateImage[], items: readonly CatalogCandidateImage[], limit = MAX_CANDIDATE_IMAGES): Set<string> => {
    let batchBytes = target.reduce((sum, item) => sum + item.byteSize, 0);
    const addedUrls = new Set<string>();
    for (const item of items) {
      if (target.length >= limit) break;
      if (seenImageUrls.has(item.sourceUrl)) continue;
      if (item.byteSize > MAX_IMAGE_BYTES || batchBytes + item.byteSize > MAX_TOTAL_CANDIDATE_BYTES) continue;
      seenImageUrls.add(item.sourceUrl);
      addedUrls.add(item.sourceUrl);
      batchBytes += item.byteSize;
      target.push({ ...item, index: target.length });
    }
    return addedUrls;
  };

  /** Only mark a tweet as fully seen once every candidate photo from that tweet actually fit into the batch. */
  const markFullyIncludedTweets = (items: readonly CatalogCandidateImage[], addedUrls: ReadonlySet<string>) => {
    const byTweet = new Map<string, { urls: string[]; expected: number }>();
    for (const item of items) {
      const tp = parseStrictTweetUrl(item.postUrl);
      if (!tp) continue;
      const entry = byTweet.get(tp.statusId) ?? { urls: [], expected: item.tweetTotalPhotos ?? 0 };
      entry.urls.push(item.sourceUrl);
      if (typeof item.tweetTotalPhotos === 'number' && item.tweetTotalPhotos > entry.expected) {
        entry.expected = item.tweetTotalPhotos;
      }
      byTweet.set(tp.statusId, entry);
    }
    for (const [statusId, { urls, expected }] of byTweet) {
      if (urls.length >= expected && urls.every(u => addedUrls.has(u) || seenImageUrls.has(u))) {
        seenTweetIds.add(statusId);
      }
    }
  };

  const collectTweet = async (batch: CatalogCandidateImage[], url: string, tier: CatalogSourceTier) => {
    const images = await fetchCandidatesFromTweetUrl(url, tier, deps);
    markFullyIncludedTweets(images, collectInto(batch, images));
  };

  return {
    hasSearchSource: canSearchX || canGround || directSource,
    effectiveSearchTerms: eventTerms,
    getState: () => ({ searchedTiers: [...searchedTiers], usedGrounding, groundingFailed, xSearchFailed }),
    async nextBatch(): Promise<CatalogStageBatch | null> {
      while (stageIndex < 4) {
        if (deps.signal?.aborted) return null;
        const current = stageIndex;
        stageIndex += 1;
        const batch: CatalogCandidateImage[] = [];

        if (current === 0) {
          if (!ctx.boothInfoUrl) continue;
          if (tweetParsed) {
            markTier('booth_url');
            await collectTweet(batch, tweetParsed.canonicalUrl, 'booth_url');
            if (batch.length > 0) return { candidates: batch, isExplicitDirectLink: true };
          } else if (xHandle) {
            if (!canSearchX) continue;
            markTier('x_profile');
            const profileXQuery = `from:${xHandle} has:images -is:retweet`;
            const profileImgs = await searchXApiV2Recent(profileXQuery, 'x_profile', deps, recordXFailure);
            const addedUrls = collectInto(batch, profileImgs);
            markFullyIncludedTweets(profileImgs, addedUrls);
            if (batch.length > 0) return { candidates: batch, isExplicitDirectLink: false };
          } else if (pixivId) {
            markTier('booth_url');
            const px = await fetchCandidatesFromPixivArtwork(pixivId, deps);
            collectInto(batch, px.map(item => ({ ...item, sourceTier: 'booth_url' as const })));
            if (batch.length > 0) return { candidates: batch, isExplicitDirectLink: true };
          } else if (validatePublicHttpUrl(ctx.boothInfoUrl)) {
            markTier('booth_url');
            const scraped = await scrapeGenericPublicUrl(ctx.boothInfoUrl, {
              fetchImpl: deps.fetchImpl,
              resolveDns: deps.resolveDns,
              maxImages: 3,
              maxBytesPerImage: MAX_IMAGE_BYTES,
              signal: deps.signal,
            });
            if (scraped.status === 'ok') {
              collectInto(batch, scraped.fetchedImages.map((img, i) => ({
                ...img,
                index: i,
                postUrl: scraped.url,
                postText: scraped.text.slice(0, 1000),
                authorHandle: scraped.authorName,
                sourceTier: 'booth_url' as const,
              })));
            }
            if (batch.length > 0) return { candidates: batch, isExplicitDirectLink: false };
          }
          continue;
        }

        if (current === 1) {
          // If booth linked to an X profile, search that specific handle with event/catalog keywords first.
          if (xHandle && canGround) {
            markTier('x_profile');
            const gq = `site:x.com/${xHandle}/status ${eventQuery} ${boothVariants[0] ?? ''} お品書き OR 品書 OR 新刊`;
            const grounded = await searchUrlsViaGeminiGrounding(gq, deps);
            if (grounded.grounded) usedGrounding = true;
            if (grounded.failed) groundingFailed = true;
            const tweetTargets = grounded.urls
              .map(u => parseStrictTweetUrl(u))
              .filter((tp): tp is NonNullable<typeof tp> => Boolean(tp && !seenTweetIds.has(tp.statusId)))
              .slice(0, 3);
            for (const tp of tweetTargets) {
              await collectTweet(batch, tp.canonicalUrl, 'x_profile');
              if (batch.length >= 3) break;
            }
          }

          if (batch.length < 2 && (canSearchX || canGround)) {
            markTier('x_search');
            if (canSearchX) {
              const suffix = quoted(circleTerm || boothVariants[0] || ctx.boothCode) + ' has:images -is:retweet';
              // Fit complete alternatives within X's query budget rather than cutting an expression mid-quote.
              const included: string[] = [];
              for (const alias of aliases) {
                if (aliasQuery([...included, alias]).length + suffix.length + 1 <= 500) included.push(alias);
              }
              const query = [aliasQuery(included), suffix].filter(Boolean).join(' ');
              const found = await searchXApiV2Recent(query, 'x_search', deps, recordXFailure);
              const addedUrls = collectInto(batch, found);
              markFullyIncludedTweets(found, addedUrls);
            }
            if (batch.length < 2 && canGround) {
              const groundingQuery = [
                '(site:x.com OR site:twitter.com)',
                eventQuery,
                circleTerm,
                boothVariants[0] ?? '',
                '(お品書き OR 品書 OR 新刊)',
              ].filter(Boolean).join(' ');
              const grounded = await searchUrlsViaGeminiGrounding(groundingQuery, deps);
              if (grounded.grounded) usedGrounding = true;
              if (grounded.failed) groundingFailed = true;
              // Classify & filter tweet URLs BEFORE slicing so non-tweet links cannot starve real tweets.
              const tweetTargets = grounded.urls
                .map(u => parseStrictTweetUrl(u))
                .filter((tp): tp is NonNullable<typeof tp> => Boolean(tp && !seenTweetIds.has(tp.statusId)))
                .slice(0, 4);
              for (const tp of tweetTargets) {
                await collectTweet(batch, tp.canonicalUrl, 'x_search');
                if (batch.length >= 4) break;
              }
            }
          }
          if (batch.length > 0) return { candidates: batch, isExplicitDirectLink: false };
          continue;
        }

        if (!canGround) return null;
        if (current === 2) {
          markTier('pixiv');
          const pixivQuery = [
            'site:pixiv.net/artworks',
            eventQuery,
            circleTerm,
            boothVariants[0] ?? '',
            '(お品書き OR 新刊)',
          ].filter(Boolean).join(' ');
          const grounded = await searchUrlsViaGeminiGrounding(pixivQuery, deps);
          if (grounded.grounded) usedGrounding = true;
          if (grounded.failed) groundingFailed = true;
          const seenPixiv = new Set<string>();
          const pixivIds = grounded.urls
            .map(u => parsePixivArtworkId(u))
            .filter((id): id is string => Boolean(id && !seenPixiv.has(id) && (seenPixiv.add(id), true)))
            .slice(0, 3);
          for (const id of pixivIds) {
            collectInto(batch, await fetchCandidatesFromPixivArtwork(id, deps));
            if (batch.length >= 3) break;
          }
          if (batch.length > 0) return { candidates: batch, isExplicitDirectLink: false };
          continue;
        }

        if (current === 3) {
          markTier('public_web');
          const webQuery = [
            eventQuery,
            circleTerm,
            boothVariants[0] ?? '',
            'お品書き OR 新刊',
            '-site:x.com -site:twitter.com -site:pixiv.net',
          ].filter(Boolean).join(' ');
          const grounded = await searchUrlsViaGeminiGrounding(webQuery, deps);
          if (grounded.grounded) usedGrounding = true;
          if (grounded.failed) groundingFailed = true;
          const webTargets = grounded.urls
            .filter(u => {
              if (parseStrictTweetUrl(u) || parsePixivArtworkId(u)) return false;
              const valid = validatePublicHttpUrl(u);
              return Boolean(valid && !valid.hostname.endsWith('.google.com') && !valid.hostname.endsWith('.googleapis.com'));
            })
            .slice(0, 2);
          for (const u of webTargets) {
            const scraped = await scrapeGenericPublicUrl(u, {
              fetchImpl: deps.fetchImpl,
              resolveDns: deps.resolveDns,
              maxImages: 3,
              maxBytesPerImage: MAX_IMAGE_BYTES,
              signal: deps.signal,
            });
            if (scraped.status === 'ok' && scraped.fetchedImages.length > 0) {
              collectInto(batch, scraped.fetchedImages.map((img, i) => ({
                ...img,
                index: i,
                postUrl: scraped.url,
                postText: scraped.text.slice(0, 1000),
                authorHandle: scraped.authorName,
                sourceTier: 'public_web' as const,
              })));
              break;
            }
          }
          if (batch.length > 0) return { candidates: batch, isExplicitDirectLink: false };
        }
      }
      return null;
    },
  };
}

/** Compatibility helper returning the first non-empty candidate batch from the staged waterfall. */
export async function retrieveCatalogCandidates(
  ctx: FinderQueryContext,
  deps: SourceDeps,
): Promise<{
  candidates: CatalogCandidateImage[];
  searchedTiers: string[];
  usedGrounding: boolean;
  groundingFailed: boolean;
}> {
  const waterfall = createCatalogWaterfall(ctx, deps);
  const first = await waterfall.nextBatch();
  return { candidates: first?.candidates ?? [], ...waterfall.getState() };
}
