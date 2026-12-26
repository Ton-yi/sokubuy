import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createBoothCatalogFinderHandler,
  type CatalogFinderSupabaseLike,
} from '../supabase/functions/booth-catalog-finder/handler.ts';
import {
  buildEventSearchTerms,
  parsePixivArtworkId,
  parseXProfileHandle,
} from '../supabase/functions/booth-catalog-finder/sources.ts';

const TEAM_ID = '00000000-0000-4000-8000-000000000001';
const EVENT_ID = '00000000-0000-4000-8000-000000000002';
const USER_ID = '00000000-0000-4000-8000-000000000003';
const RESV_ID = '00000000-0000-4000-8000-000000000099';

// Valid 1.2 KiB PNG payload (magic bytes + padding) so sniffStrictCatalogImageMime & size floor pass.
function makeFakePngBytes(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(1400));
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return bytes;
}

function makeMockDeps(overrides: {
  isAnonymous?: boolean;
  canWriteTasks?: boolean;
  enabledModels?: string[];
  quotaExceeded?: boolean;
  searchKeywords?: string | null;
  fetchImpl?: typeof fetch;
  envMap?: Record<string, string>;
} = {}) {
  const rpcCalls: Array<{ fn: string; params?: Record<string, unknown> }> = [];
  const service = {
    async rpc(fn: string, params?: Record<string, unknown>) {
      rpcCalls.push({ fn, params });
      if (fn === 'tweet_ai_get_platform_settings') {
        return {
          data: {
            enabledModels: overrides.enabledModels ?? ['gemini', 'openai'],
            defaultChannelOrder: ['direct', 'tokenrouter'],
          },
          error: null,
        };
      }
      if (fn === 'tweet_ai_resolve_context') {
        return {
          data: {
            canUseAi: true,
            allowVision: true,
            allowedModels: overrides.enabledModels ?? ['gemini', 'openai'],
          },
          error: null,
        };
      }
      if (fn === 'tweet_ai_reserve_quota') {
        if (overrides.quotaExceeded) {
          return { data: null, error: { code: '23514', message: 'Quota exceeded' } };
        }
        return { data: { reservationId: RESV_ID, remainingCalls: 99 }, error: null };
      }
      if (fn === 'tweet_ai_finalize_quota') {
        return { data: { reservationId: RESV_ID, status: 'committed', remainingCalls: 98 }, error: null };
      }
      if (fn === 'tweet_ai_refund_quota') {
        return { data: { reservationId: RESV_ID, status: 'refunded' }, error: null };
      }
      return { data: null, error: { code: '42883', message: `Unexpected RPC ${fn}` } };
    },
  };

  const caller = (): CatalogFinderSupabaseLike => ({
    auth: {
      async getUser() {
        return {
          data: { user: { id: USER_ID, is_anonymous: overrides.isAnonymous ?? false } },
          error: null,
        };
      },
    },
    async rpc(fn: string, params?: Record<string, unknown>) {
      rpcCalls.push({ fn, params });
      if (fn === 'booth_catalog_finder_check_access') {
        if (overrides.canWriteTasks === false) {
          return { data: null, error: { code: '42501', message: 'Forbidden' } };
        }
        return {
          data: {
            canWriteTasks: true,
            teamId: TEAM_ID,
            eventId: EVENT_ID,
            eventName: '冬季同人展 2026',
            searchKeywords: overrides.searchKeywords ?? 'C109 コミケ109',
            officialUrl: 'https://www.comiket.co.jp/',
          },
          error: null,
        };
      }
      return { data: null, error: { code: '42883', message: `Unexpected caller RPC ${fn}` } };
    },
  });

  const envMap: Record<string, string> = {
    GEMINI_API_KEY: 'test-gemini-key',
    X_BEARER_TOKEN: 'test-x-bearer',
    ...overrides.envMap,
  };
  const handler = createBoothCatalogFinderHandler({
    service,
    caller,
    env: { get: (k: string) => envMap[k] },
    fetchImpl: overrides.fetchImpl ?? (async () => new Response('{}', { status: 404 })),
  });
  return { handler, rpcCalls };
}

function makePost(body: Record<string, unknown>, authHeader = 'Bearer valid-jwt') {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (authHeader) headers.authorization = authHeader;
  return new Request('https://example.supabase.co/functions/v1/booth-catalog-finder', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

test('URL & event alias helpers parse X profiles, Pixiv artworks, and Comiket/COMITIA keywords', () => {
  assert.equal(parseXProfileHandle('https://x.com/starlight_circle'), 'starlight_circle');
  assert.equal(parseXProfileHandle('https://x.com/starlight_circle/status/12345'), null);
  assert.equal(parseXProfileHandle('https://x.com/home'), null);
  assert.equal(parsePixivArtworkId('https://www.pixiv.net/artworks/98765432'), '98765432');
  assert.equal(parsePixivArtworkId('https://www.pixiv.net/en/artworks/98765432?ref=1'), '98765432');

  const terms = buildEventSearchTerms('冬季同人展', 'C109 冬コミ');
  assert.ok(terms.includes('C109'));
  assert.ok(terms.includes('コミケ109'));
  assert.ok(terms.includes('冬コミ'));
});

test('Auth, permission, policy, and quota gates fail closed', async () => {
  const { handler: anonHandler } = makeMockDeps({ isAnonymous: true });
  const r1 = await anonHandler(makePost({ teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-01a' }));
  assert.equal(r1.status, 401);

  const { handler: noAuthHandler } = makeMockDeps();
  const r2 = await noAuthHandler(makePost({ teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-01a' }, ''));
  assert.equal(r2.status, 401);

  const { handler: noPermHandler } = makeMockDeps({ canWriteTasks: false });
  const r3 = await noPermHandler(makePost({ teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-01a' }));
  assert.equal(r3.status, 403);

  const { handler: quotaHandler } = makeMockDeps({ quotaExceeded: true });
  const r4 = await quotaHandler(makePost({ teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-01a' }));
  assert.equal(r4.status, 429);
});

test('Tier 0 X profile URL searches from:<handle> via X API v2 and verifies with Gemini Vision', async () => {
  const png = makeFakePngBytes();
  const seenUrls: string[] = [];
  const { handler, rpcCalls } = makeMockDeps({
    fetchImpl: async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      seenUrls.push(url);
      if (url.startsWith('https://api.twitter.com/2/tweets/search/recent')) {
        assert.ok(decodeURIComponent(url).includes('from:star_circle'));
        return Response.json({
          data: [{
            id: '1900000000000000001',
            author_id: 'u1',
            text: 'C109 東A-01a お品書きです！新刊セットあります',
            attachments: { media_keys: ['m1'] },
          }],
          includes: {
            users: [{ id: 'u1', username: 'star_circle', name: '星屑工房' }],
            media: [{ media_key: 'm1', type: 'photo', url: 'https://pbs.twimg.com/media/Catalog1.png' }],
          },
        });
      }
      if (url.startsWith('https://pbs.twimg.com/media/Catalog1')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes(':generateContent')) {
        return Response.json({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  confidence: 'high',
                  reason: '确认为 C109 东A-01a 星屑工房 本届品书图。',
                  selectedIndices: [0],
                  detectedEventLabel: 'C109',
                  editionMismatch: false,
                }),
              }],
            },
          }],
        });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const res = await handler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothName: '星屑工房',
    boothInfoUrl: 'https://x.com/star_circle',
    locale: 'zh-CN',
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.confidence, 'high');
  assert.equal(body.sourceTier, 'x_profile');
  assert.equal(body.sourceUrl, 'https://x.com/star_circle/status/1900000000000000001');
  assert.equal(body.images.length, 1);
  assert.equal(body.images[0].mimeType, 'image/png');
  assert.ok(rpcCalls.some(c => c.fn === 'tweet_ai_finalize_quota'));
  assert.ok(!rpcCalls.some(c => c.fn === 'tweet_ai_refund_quota'));
});

test('Anti-stale edition mismatch forces confidence=none and drops C108 images', async () => {
  const png = makeFakePngBytes();
  const { handler } = makeMockDeps({
    fetchImpl: async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.fxtwitter.com')) {
        return Response.json({
          tweet: {
            id: '1800000000000000001',
            url: 'https://x.com/old_circle/status/1800000000000000001',
            text: 'C108 お品書き',
            author: { name: 'Old', screen_name: 'old_circle' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/OldC108.png' }] },
          },
        });
      }
      if (url.startsWith('https://pbs.twimg.com/media/OldC108')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes(':generateContent')) {
        return Response.json({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  confidence: 'medium',
                  reason: '检测到图片标注为往届 C108，与本届 C109 不符。',
                  selectedIndices: [0],
                  detectedEventLabel: 'C108',
                  editionMismatch: true,
                }),
              }],
            },
          }],
        });
      }
      return new Response('{}', { status: 404 });
    },
  });

  const res = await handler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothInfoUrl: 'https://x.com/old_circle/status/1800000000000000001',
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.editionMismatch, true);
  assert.equal(body.confidence, 'none');
  assert.deepEqual(body.images, []);
  assert.equal(body.sourceUrl, null);
});

test('Tier 2 Pixiv fallback fetches image bytes with Referer and blocks SSRF internal URLs', async () => {
  const png = makeFakePngBytes();
  let pixivRefererSeen = '';
  let ssrfFetched = false;
  let geminiCallCount = 0;

  const { handler } = makeMockDeps({
    envMap: { GEMINI_API_KEY: 'test-gemini-key', X_BEARER_TOKEN: '' },
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('127.0.0.1') || url.includes('169.254.169.254')) {
        ssrfFetched = true;
        return new Response('should never happen', { status: 200 });
      }
      if (url.includes(':generateContent')) {
        geminiCallCount += 1;
        const reqBody = JSON.parse(String(init?.body ?? '{}'));
        // Grounding calls include tools: [{ google_search: {} }]
        if (Array.isArray(reqBody.tools)) {
          const textPrompt = String(reqBody.contents?.[0]?.parts?.[0]?.text ?? '');
          if (textPrompt.includes('pixiv.net')) {
            return Response.json({
              candidates: [{
                content: { parts: [{ text: 'https://www.pixiv.net/artworks/77778888\nhttp://169.254.169.254/latest/meta-data' }] },
              }],
            });
          }
          return Response.json({ candidates: [{ content: { parts: [{ text: 'none' }] } }] });
        }
        // Vision judge call
        return Response.json({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  confidence: 'high',
                  reason: 'Pixiv 品书页与 C109 社团匹配。',
                  selectedIndices: [0],
                  detectedEventLabel: 'C109',
                  editionMismatch: false,
                }),
              }],
            },
          }],
        });
      }
      if (url === 'https://www.pixiv.net/ajax/illust/77778888') {
        return Response.json({ body: { illustTitle: 'C109 お品書き', description: '東A-01a', userName: '星屑' } });
      }
      if (url === 'https://www.pixiv.net/ajax/illust/77778888/pages') {
        return Response.json({ body: [{ urls: { regular: 'https://i.pximg.net/img-master/img/77778888_p0.png' } }] });
      }
      if (url === 'https://i.pximg.net/img-master/img/77778888_p0.png') {
        const hdrs = new Headers(init?.headers);
        pixivRefererSeen = hdrs.get('referer') ?? '';
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const res = await handler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothName: '星屑工房',
    boothInfoUrl: 'http://127.0.0.1:8080/internal-admin',
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(ssrfFetched, false);
  assert.equal(pixivRefererSeen, 'https://www.pixiv.net/');
  assert.equal(body.confidence, 'high');
  assert.equal(body.sourceTier, 'pixiv');
  assert.equal(body.sourceUrl, 'https://www.pixiv.net/artworks/77778888');
  assert.equal(body.images.length, 1);
  assert.ok(geminiCallCount >= 2);
});

test('Vision upstream failure returns 502 and refunds reserved quota', async () => {
  const png = makeFakePngBytes();
  const { handler, rpcCalls } = makeMockDeps({
    fetchImpl: async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.fxtwitter.com')) {
        return Response.json({
          tweet: {
            id: '1900000000000000009',
            url: 'https://x.com/circle/status/1900000000000000009',
            text: 'C109 お品書き',
            author: { name: 'Circle', screen_name: 'circle' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/FailVision.png' }] },
          },
        });
      }
      if (url.startsWith('https://pbs.twimg.com/media/FailVision')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes(':generateContent')) {
        return new Response('upstream error', { status: 503 });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const res = await handler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothInfoUrl: 'https://x.com/circle/status/1900000000000000009',
  }));
  assert.equal(res.status, 502);
  assert.ok(rpcCalls.some(c => c.fn === 'tweet_ai_refund_quota'));
  assert.ok(!rpcCalls.some(c => c.fn === 'tweet_ai_finalize_quota'));
});

test('Grounding Vertex redirects + filter-before-slice never starve canonical tweet URLs', async () => {
  const png = makeFakePngBytes();
  const { handler } = makeMockDeps({
    envMap: { GEMINI_API_KEY: 'test-gemini-key', X_BEARER_TOKEN: '' },
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes(':generateContent')) {
        const reqBody = JSON.parse(String(init?.body ?? '{}'));
        if (Array.isArray(reqBody.tools)) {
          return Response.json({
            candidates: [{
              groundingMetadata: {
                groundingChunks: [
                  { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AAA' } },
                  { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/BBB' } },
                  { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/CCC' } },
                  { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/DDD' } },
                ],
              },
              content: { parts: [{ text: 'Found tweet: https://x.com/real_circle/status/1955555555555555555' }] },
            }],
          });
        }
        return Response.json({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  confidence: 'high',
                  reason: 'C109 匹配',
                  selectedIndices: [0],
                  detectedEventLabel: 'C109',
                  editionMismatch: false,
                }),
              }],
            },
          }],
        });
      }
      if (url.startsWith('https://vertexaisearch.cloud.google.com/')) {
        return new Response(null, { status: 302, headers: { location: 'https://example.org/noise' } });
      }
      if (url.includes('api.fxtwitter.com/2/status/1955555555555555555')) {
        return Response.json({
          tweet: {
            id: '1955555555555555555',
            url: 'https://x.com/real_circle/status/1955555555555555555',
            text: 'C109 お品書き',
            author: { name: 'Real', screen_name: 'real_circle' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/RealCat.png' }] },
          },
        });
      }
      if (url.startsWith('https://pbs.twimg.com/media/RealCat')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      return new Response('not found', { status: 404 });
    },
  });

  const res = await handler(makePost({ teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-01a', boothName: 'Real' }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.confidence, 'high');
  assert.equal(body.sourceUrl, 'https://x.com/real_circle/status/1955555555555555555');
  assert.equal(body.images.length, 1);
});

test('confidence=none clears selectedIndices and failed Grounding refunds quota with 502', async () => {
  const png = makeFakePngBytes();
  const { handler: noneHandler } = makeMockDeps({
    fetchImpl: async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.fxtwitter.com')) {
        return Response.json({
          tweet: {
            id: '1966666666666666666',
            url: 'https://x.com/nope/status/1966666666666666666',
            text: 'unrelated selfie',
            author: { name: 'Nope', screen_name: 'nope' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/Selfie.png' }] },
          },
        });
      }
      if (url.startsWith('https://pbs.twimg.com/media/Selfie')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes(':generateContent')) {
        return Response.json({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  confidence: 'none',
                  reason: '并非品书图',
                  selectedIndices: [0],
                  editionMismatch: false,
                }),
              }],
            },
          }],
        });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const rNone = await noneHandler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothInfoUrl: 'https://x.com/nope/status/1966666666666666666',
  }));
  assert.equal(rNone.status, 200);
  const bNone = await rNone.json();
  assert.equal(bNone.confidence, 'none');
  assert.deepEqual(bNone.images, []);
  assert.equal(bNone.sourceUrl, null);

  const { handler: failGroundHandler, rpcCalls } = makeMockDeps({
    envMap: { GEMINI_API_KEY: 'test-gemini-key', X_BEARER_TOKEN: '' },
    fetchImpl: async () => new Response('upstream error', { status: 503 }),
  });
  const rFail = await failGroundHandler(makePost({ teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-01a', boothName: 'Outage' }));
  assert.equal(rFail.status, 502);
  assert.ok(rpcCalls.some(c => c.fn === 'tweet_ai_refund_quota'));
  assert.ok(!rpcCalls.some(c => c.fn === 'tweet_ai_finalize_quota'));
});
