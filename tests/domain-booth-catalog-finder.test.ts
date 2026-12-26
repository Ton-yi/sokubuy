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
  finalizeQuotaError?: boolean;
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
        if (overrides.finalizeQuotaError) {
          return { data: null, error: { code: '53300', message: 'Quota finalization failed' } };
        }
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
                  boothCodeVerified: true,
                  circleVerified: true,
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
                  boothCodeVerified: true,
                  circleVerified: true,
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
                  boothCodeVerified: true,
                  circleVerified: true,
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

test('X profile returning 2 unrelated images continues waterfall after Vision rejects them', async () => {
  const png = makeFakePngBytes();
  let visionCalls = 0;
  let groundingCalls = 0;
  const { handler, rpcCalls } = makeMockDeps({
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.twitter.com/2/tweets/search/recent')) {
        const decoded = decodeURIComponent(url);
        if (decoded.includes('from:noisy_artist')) {
          return Response.json({
            data: [
              { id: '1900000000000000101', author_id: 'u1', text: 'daily sketch 1', attachments: { media_keys: ['m1'] } },
              { id: '1900000000000000102', author_id: 'u1', text: 'lunch photo 2', attachments: { media_keys: ['m2'] } },
            ],
            includes: {
              users: [{ id: 'u1', username: 'noisy_artist', name: 'Noisy Circle' }],
              media: [
                { media_key: 'm1', type: 'photo', url: 'https://pbs.twimg.com/media/Sketch1.png' },
                { media_key: 'm2', type: 'photo', url: 'https://pbs.twimg.com/media/Lunch2.png' },
              ],
            },
          });
        }
        return Response.json({ data: [] });
      }
      if (url.startsWith('https://pbs.twimg.com/media/')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes('api.fxtwitter.com/2/status/1900000000000000999')) {
        return Response.json({
          tweet: {
            id: '1900000000000000999',
            url: 'https://x.com/noisy_artist/status/1900000000000000999',
            text: 'C109 東A-01a お品書きです！',
            author: { name: 'Noisy Circle', screen_name: 'noisy_artist' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/RealC109Menu.png' }] },
          },
        });
      }
      if (url.includes(':generateContent')) {
        const reqBody = JSON.parse(String(init?.body ?? '{}'));
        if (Array.isArray(reqBody.tools)) {
          groundingCalls += 1;
          const promptText = String(reqBody.contents?.[0]?.parts?.[0]?.text ?? '');
          if (promptText.includes('site:x.com/noisy_artist/status') || promptText.includes('site:x.com')) {
            return Response.json({
              candidates: [{
                content: { parts: [{ text: 'https://x.com/noisy_artist/status/1900000000000000999' }] },
              }],
            });
          }
          return Response.json({ candidates: [{ content: { parts: [{ text: 'none' }] } }] });
        }
        visionCalls += 1;
        const promptParts = JSON.stringify(reqBody.contents ?? []);
        if (promptParts.includes('daily sketch 1')) {
          return Response.json({
            candidates: [{
              content: {
                parts: [{
                  text: JSON.stringify({
                    confidence: 'none',
                    reason: '只是日常插画与照片，并非品书图。',
                    selectedIndices: [],
                    detectedEventLabel: null,
                    editionMismatch: false,
                  }),
                }],
              },
            }],
          });
        }
        return Response.json({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  confidence: 'high',
                  boothCodeVerified: true,
                  circleVerified: true,
                  reason: '确认 C109 东A-01a 本届品书图。',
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
    boothName: 'Noisy Circle',
    boothInfoUrl: 'https://x.com/noisy_artist',
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.confidence, 'high');
  assert.equal(body.sourceUrl, 'https://x.com/noisy_artist/status/1900000000000000999');
  assert.equal(body.images.length, 1);
  assert.ok(visionCalls >= 2, 'must run Vision on profile images and then on continuation candidates');
  assert.ok(groundingCalls >= 1, 'must continue into event-specific search after profile images are rejected');
  assert.ok(rpcCalls.some(c => c.fn === 'tweet_ai_finalize_quota'));
});

test('X profile images rejected by Vision fall all the way through to Tier 2 Pixiv when X search has none', async () => {
  const png = makeFakePngBytes();
  const { handler } = makeMockDeps({
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.twitter.com/2/tweets/search/recent')) {
        if (decodeURIComponent(url).includes('from:pixiv_only_artist')) {
          return Response.json({
            data: [
              { id: '1900000000000000201', author_id: 'u2', text: 'cat pic 1', attachments: { media_keys: ['m1'] } },
              { id: '1900000000000000202', author_id: 'u2', text: 'cat pic 2', attachments: { media_keys: ['m2'] } },
            ],
            includes: {
              users: [{ id: 'u2', username: 'pixiv_only_artist', name: 'Pixiv Circle' }],
              media: [
                { media_key: 'm1', type: 'photo', url: 'https://pbs.twimg.com/media/Cat1.png' },
                { media_key: 'm2', type: 'photo', url: 'https://pbs.twimg.com/media/Cat2.png' },
              ],
            },
          });
        }
        return Response.json({ data: [] });
      }
      if (url.startsWith('https://pbs.twimg.com/media/') || url.startsWith('https://i.pximg.net/')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url === 'https://www.pixiv.net/ajax/illust/88889999') {
        return Response.json({ body: { illustTitle: 'C109 お品書き', description: '東A-01a', userName: 'Pixiv Circle' } });
      }
      if (url === 'https://www.pixiv.net/ajax/illust/88889999/pages') {
        return Response.json({ body: [{ urls: { regular: 'https://i.pximg.net/img-master/img/88889999_p0.png' } }] });
      }
      if (url.includes(':generateContent')) {
        const reqBody = JSON.parse(String(init?.body ?? '{}'));
        if (Array.isArray(reqBody.tools)) {
          const promptText = String(reqBody.contents?.[0]?.parts?.[0]?.text ?? '');
          if (promptText.includes('pixiv.net')) {
            return Response.json({
              candidates: [{ content: { parts: [{ text: 'https://www.pixiv.net/artworks/88889999' }] } }],
            });
          }
          return Response.json({ candidates: [{ content: { parts: [{ text: 'none' }] } }] });
        }
        const promptParts = JSON.stringify(reqBody.contents ?? []);
        if (promptParts.includes('cat pic 1')) {
          return Response.json({
            candidates: [{
              content: { parts: [{ text: JSON.stringify({ confidence: 'none', reason: '非品书', selectedIndices: [], editionMismatch: false }) }] },
            }],
          });
        }
        return Response.json({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  confidence: 'high',
                  boothCodeVerified: true,
                  circleVerified: true,
                  reason: 'Pixiv C109 品书匹配',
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
    boothName: 'Pixiv Circle',
    boothInfoUrl: 'https://x.com/pixiv_only_artist',
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.confidence, 'high');
  assert.equal(body.sourceTier, 'pixiv');
  assert.equal(body.sourceUrl, 'https://www.pixiv.net/artworks/88889999');
  assert.ok(body.searchedTiers.includes('x_profile'));
  assert.ok(body.searchedTiers.includes('pixiv'));
});

test('Quota finalization error fails closed with 503 and refunds reservation on both Vision and no-candidate Grounding paths', async () => {
  const png = makeFakePngBytes();
  // Path A: Vision succeeded, but tweet_ai_finalize_quota returned error
  const { handler: visionHandler, rpcCalls: visionRpcs } = makeMockDeps({
    finalizeQuotaError: true,
    fetchImpl: async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('api.fxtwitter.com')) {
        return Response.json({
          tweet: {
            id: '1900000000000000301',
            url: 'https://x.com/fin_err/status/1900000000000000301',
            text: 'C109 お品書き',
            author: { name: 'FinErr', screen_name: 'fin_err' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/FinErr.png' }] },
          },
        });
      }
      if (url.startsWith('https://pbs.twimg.com/media/FinErr')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes(':generateContent')) {
        return Response.json({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  confidence: 'high',
                  boothCodeVerified: true,
                  circleVerified: true,
                  reason: 'C109 品书',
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
  const rVision = await visionHandler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothInfoUrl: 'https://x.com/fin_err/status/1900000000000000301',
  }));
  assert.equal(rVision.status, 503, 'Vision path must fail closed when quota finalization errors');
  assert.ok(visionRpcs.some(c => c.fn === 'tweet_ai_finalize_quota'));
  assert.ok(visionRpcs.some(c => c.fn === 'tweet_ai_refund_quota'), 'failed finalization must trigger explicit refund');

  // Path B: Grounding ran (usedGrounding=true) with 0 candidates, and tweet_ai_finalize_quota returned error
  const { handler: groundHandler, rpcCalls: groundRpcs } = makeMockDeps({
    finalizeQuotaError: true,
    envMap: { GEMINI_API_KEY: 'test-gemini-key', X_BEARER_TOKEN: '' },
    fetchImpl: async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes(':generateContent')) {
        return Response.json({ candidates: [{ content: { parts: [{ text: 'no results' }] } }] });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const rGround = await groundHandler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothName: 'NoResults',
  }));
  assert.equal(rGround.status, 503, 'No-candidate grounding path must fail closed when quota finalization errors');
  assert.ok(groundRpcs.some(c => c.fn === 'tweet_ai_finalize_quota'));
  assert.ok(groundRpcs.some(c => c.fn === 'tweet_ai_refund_quota'), 'failed grounding finalization must trigger explicit refund');
});

test('5th image from X profile is never marked seen when skipped by 4-image Vision cap, and later Vision 503 preserves earlier verdict & finalizes quota', async () => {
  const png = makeFakePngBytes();
  // Case A: X profile returns 5 photos across 5 tweets; first 4 are unrelated, 5th is the real C109 menu.
  const { handler: capHandler } = makeMockDeps({
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.twitter.com/2/tweets/search/recent')) {
        if (decodeURIComponent(url).includes('from:five_photo_artist')) {
          return Response.json({
            data: [1, 2, 3, 4, 5].map(n => ({
              id: `190000000000000050${n}`,
              author_id: 'u5',
              text: n === 5 ? 'C109 お品書き 5th tweet' : `daily art ${n}`,
              attachments: { media_keys: [`m${n}`] },
            })),
            includes: {
              users: [{ id: 'u5', username: 'five_photo_artist', name: 'FivePhoto' }],
              media: [1, 2, 3, 4, 5].map(n => ({
                media_key: `m${n}`,
                type: 'photo',
                url: `https://pbs.twimg.com/media/FivePic${n}.png`,
              })),
            },
          });
        }
        return Response.json({ data: [] });
      }
      if (url.includes('api.fxtwitter.com/2/status/1900000000000000505')) {
        return Response.json({
          tweet: {
            id: '1900000000000000505',
            url: 'https://x.com/five_photo_artist/status/1900000000000000505',
            text: 'C109 お品書き 5th tweet',
            author: { name: 'FivePhoto', screen_name: 'five_photo_artist' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/FivePic5.png' }] },
          },
        });
      }
      if (url.startsWith('https://pbs.twimg.com/media/')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes(':generateContent')) {
        const reqBody = JSON.parse(String(init?.body ?? '{}'));
        if (Array.isArray(reqBody.tools)) {
          return Response.json({
            candidates: [{ content: { parts: [{ text: 'https://x.com/five_photo_artist/status/1900000000000000505' }] } }],
          });
        }
        const promptParts = JSON.stringify(reqBody.contents ?? []);
        if (promptParts.includes('5th tweet')) {
          return Response.json({
            candidates: [{
              content: { parts: [{ text: JSON.stringify({ confidence: 'high', boothCodeVerified: true, circleVerified: true, reason: '5th tweet matched', selectedIndices: [0], detectedEventLabel: 'C109', editionMismatch: false }) }] },
            }],
          });
        }
        return Response.json({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ confidence: 'none', reason: 'not menu', selectedIndices: [], editionMismatch: false }) }] } }],
        });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const rCap = await capHandler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothName: 'FivePhoto',
    boothInfoUrl: 'https://x.com/five_photo_artist',
  }));
  assert.equal(rCap.status, 200);
  const bCap = await rCap.json();
  assert.equal(bCap.confidence, 'high');
  assert.equal(bCap.sourceUrl, 'https://x.com/five_photo_artist/status/1900000000000000505');

  // Case B: Stage 0 Vision returns editionMismatch; Stage 1 Vision throws 503 -> must preserve editionMismatch & finalize quota (NOT refund).
  let visionCalls = 0;
  const { handler: lateFailHandler, rpcCalls: lateRpcs } = makeMockDeps({
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.twitter.com/2/tweets/search/recent')) {
        if (decodeURIComponent(url).includes('from:late_fail')) {
          return Response.json({
            data: [{ id: '1900000000000000601', author_id: 'u6', text: 'C108 old menu', attachments: { media_keys: ['m1'] } }],
            includes: {
              users: [{ id: 'u6', username: 'late_fail', name: 'LateFail' }],
              media: [{ media_key: 'm1', type: 'photo', url: 'https://pbs.twimg.com/media/Old601.png' }],
            },
          });
        }
        return Response.json({ data: [] });
      }
      if (url.includes('api.fxtwitter.com/2/status/1900000000000000602')) {
        return Response.json({
          tweet: {
            id: '1900000000000000602',
            url: 'https://x.com/late_fail/status/1900000000000000602',
            text: 'C109 maybe',
            author: { name: 'LateFail', screen_name: 'late_fail' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/New602.png' }] },
          },
        });
      }
      if (url.startsWith('https://pbs.twimg.com/media/')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes(':generateContent')) {
        const reqBody = JSON.parse(String(init?.body ?? '{}'));
        if (Array.isArray(reqBody.tools)) {
          return Response.json({
            candidates: [{ content: { parts: [{ text: 'https://x.com/late_fail/status/1900000000000000602' }] } }],
          });
        }
        visionCalls += 1;
        if (visionCalls === 1) {
          return Response.json({
            candidates: [{
              content: { parts: [{ text: JSON.stringify({ confidence: 'none', reason: '往届 C108 品书', selectedIndices: [], detectedEventLabel: 'C108', editionMismatch: true }) }] },
            }],
          });
        }
        return new Response('upstream 503', { status: 503 });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const rLate = await lateFailHandler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothName: 'LateFail',
    boothInfoUrl: 'https://x.com/late_fail',
  }));
  assert.equal(rLate.status, 200);
  const bLate = await rLate.json();
  assert.equal(bLate.editionMismatch, true);
  assert.equal(bLate.detectedEventLabel, 'C108');
  assert.ok(lateRpcs.some(c => c.fn === 'tweet_ai_finalize_quota'));
  assert.ok(!lateRpcs.some(c => c.fn === 'tweet_ai_refund_quota'));
});

test('Truncated multi-photo tweet in X profile search is NOT marked fully seen so remaining photos are verified in Stage 1', async () => {
  const png = makeFakePngBytes();
  let stage1SawRemainingPhoto = false;
  const { handler } = makeMockDeps({
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.startsWith('https://api.twitter.com/2/tweets/search/recent')) {
        if (decodeURIComponent(url).includes('from:multi_photo')) {
          return Response.json({
            data: [
              { id: '1900000000000000701', author_id: 'u7', text: 'tweet1 daily', attachments: { media_keys: ['m1', 'm2', 'm3'] } },
              { id: '1900000000000000702', author_id: 'u7', text: 'tweet2 cover + menu', attachments: { media_keys: ['m4', 'm5', 'm6'] } },
            ],
            includes: {
              users: [{ id: 'u7', username: 'multi_photo', name: 'MultiPhoto' }],
              media: [
                { media_key: 'm1', type: 'photo', url: 'https://pbs.twimg.com/media/T1P1.png' },
                { media_key: 'm2', type: 'photo', url: 'https://pbs.twimg.com/media/T1P2.png' },
                { media_key: 'm3', type: 'photo', url: 'https://pbs.twimg.com/media/T1P3.png' },
                { media_key: 'm4', type: 'photo', url: 'https://pbs.twimg.com/media/T2P1.png' },
                { media_key: 'm5', type: 'photo', url: 'https://pbs.twimg.com/media/T2P2_RealMenu.png' },
                { media_key: 'm6', type: 'photo', url: 'https://pbs.twimg.com/media/T2P3.png' },
              ],
            },
          });
        }
        return Response.json({ data: [] });
      }
      if (url.includes('api.fxtwitter.com/2/status/1900000000000000702')) {
        return Response.json({
          tweet: {
            id: '1900000000000000702',
            url: 'https://x.com/multi_photo/status/1900000000000000702',
            text: 'tweet2 cover + menu',
            author: { name: 'MultiPhoto', screen_name: 'multi_photo' },
            media: {
              photos: [
                { url: 'https://pbs.twimg.com/media/T2P1.png' },
                { url: 'https://pbs.twimg.com/media/T2P2_RealMenu.png' },
                { url: 'https://pbs.twimg.com/media/T2P3.png' },
              ],
            },
          },
        });
      }
      if (url.startsWith('https://pbs.twimg.com/media/T2P2_RealMenu')) {
        stage1SawRemainingPhoto = true;
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.startsWith('https://pbs.twimg.com/media/')) {
        return new Response(png, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes(':generateContent')) {
        const reqBody = JSON.parse(String(init?.body ?? '{}'));
        if (Array.isArray(reqBody.tools)) {
          return Response.json({
            candidates: [{ content: { parts: [{ text: 'https://x.com/multi_photo/status/1900000000000000702' }] } }],
          });
        }
        if (stage1SawRemainingPhoto) {
          return Response.json({
            candidates: [{
              content: { parts: [{ text: JSON.stringify({ confidence: 'high', boothCodeVerified: true, circleVerified: true, reason: 'matched T2P2', selectedIndices: [0], detectedEventLabel: 'C109', editionMismatch: false }) }] },
            }],
          });
        }
        return Response.json({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ confidence: 'none', reason: 'not menu', selectedIndices: [], editionMismatch: false }) }] } }],
        });
      }
      return new Response('not found', { status: 404 });
    },
  });
  const res = await handler(makePost({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    boothCode: 'A-01a',
    boothName: 'MultiPhoto',
    boothInfoUrl: 'https://x.com/multi_photo',
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(stage1SawRemainingPhoto, true, 'remaining photo from truncated tweet must be fetched in Stage 1');
  assert.equal(body.confidence, 'high');
  assert.ok(String(body.images[0].sourceUrl).startsWith('https://pbs.twimg.com/media/T2P2_RealMenu.png'));
});
