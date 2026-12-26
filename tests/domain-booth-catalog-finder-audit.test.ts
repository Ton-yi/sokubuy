import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBoothCatalogFinderHandler } from '../supabase/functions/booth-catalog-finder/handler.ts';

const id = '11111111-1111-4111-8111-111111111111';
const tweetId = '1900000000000000212';
const direct = 'https://x.com/circle/status/' + tweetId;
const terms = ['C109', '冬コミ', '冬季同人展', 'コミケ109'];

async function lookup(options: {
  url?: string;
  verdict?: Record<string, unknown>;
  noX?: boolean;
  noResults?: boolean;
  outage?: boolean;
  refundFailures?: number;
  quotaError?: string;
} = {}) {
  const calls: string[] = [];
  const queries: string[] = [];
  let visionImages = 0;
  let refundAttempts = 0;
  const env: Record<string, string> = { TOKENROUTER_API_KEY: 'test', X_BEARER_TOKEN: options.noX ? '' : 'test' };
  const handler = createBoothCatalogFinderHandler({
    env: { get: key => env[key] },
    caller: () => ({
      auth: { async getUser() { return { data: { user: { id } }, error: null }; } },
      async rpc() {
        return { data: { canWriteTasks: true, eventName: '冬季同人展', searchKeywords: 'C109、冬コミ c109' }, error: null };
      },
    }),
    service: {
      async rpc(fn, params) {
        calls.push(fn);
        if (fn === 'tweet_ai_get_platform_settings') {
          return { data: { enabledModels: ['gemini'], defaultChannelOrder: ['tokenrouter'] }, error: null };
        }
        if (fn === 'tweet_ai_resolve_context') {
          return { data: { allowedModels: ['gemini'], canUseAi: true, allowVision: true }, error: null };
        }
        if (fn === 'tweet_ai_reserve_quota') {
          if (options.quotaError) return { data: null, error: { code: '23514', message: options.quotaError } };
          return { data: { reservationId: id }, error: null };
        }
        if (fn === 'tweet_ai_refund_quota') {
          if (++refundAttempts <= (options.refundFailures ?? 0)) throw new Error('Temporary connection failure');
          return { data: { reservationId: params?.p_reservation_id, status: 'refunded' }, error: null };
        }
        if (fn === 'tweet_ai_finalize_quota') return { data: { reservationId: params?.p_reservation_id, status: 'committed' }, error: null };
        throw new Error('Unexpected call ' + fn);
      },
    },
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const media = [1, 2, 3, 4].map(i => ({ media_key: String(i), type: 'photo', url: 'https://pbs.twimg.com/media/Cover' + i + '.png' }));
      if (url.hostname === 'api.twitter.com') {
        queries.push(url.searchParams.get('query')!);
        if (options.noResults) return Response.json({ meta: { result_count: 0 } });
        return Response.json({
          data: [{ id: tweetId, author_id: 'user', text: 'C109 お品書き', attachments: { media_keys: media.map(m => m.media_key) } }],
          includes: { media, users: [{ id: 'user', username: 'circle' }] },
        });
      }
      if (url.hostname === 'api.fxtwitter.com') {
        return Response.json({ tweet: { id: tweetId, url: direct, text: 'C109 お品書き', media: { photos: media } } });
      }
      if (url.hostname === 'pbs.twimg.com') {
        const bytes = new Uint8Array(1400);
        bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        return new Response(bytes, { headers: { 'content-type': 'image/png' } });
      }
      if (url.pathname.endsWith(':generateContent')) {
        if (options.outage) return new Response(null, { status: 503 });
        const payload = JSON.parse(String(init?.body));
        visionImages = payload.contents[0].parts.length - 1;
        const text = JSON.stringify({
          confidence: 'high', reason: 'C109', detectedEventLabel: 'C109', editionMismatch: false,
          selectedIndices: [0], circleVerified: true, ...options.verdict,
        });
        return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
      }
      return new Response(null, { status: 404 });
    },
  });
  const response = await handler(new Request('https://example.test/catalog', {
    method: 'POST', headers: { authorization: 'Bearer test' },
    body: JSON.stringify({ teamId: id, eventId: id, boothCode: 'B-41', boothInfoUrl: options.url, searchKeywords: 'ignore me' }),
  }));
  return { status: response.status, body: await response.json(), calls, queries, visionImages, refundAttempts };
}

test('Circle alone never authorizes auto-selection, even if the model says high', async () => {
  for (const boothCodeVerified of [false, undefined, 'true']) {
    const { body, queries } = await lookup({ verdict: { boothCodeVerified } });
    assert.equal(body.confidence, 'medium');
    assert.equal(body.boothCodeVerified, false);
    assert.equal(body.circleVerified, true);
    assert.equal(body.images.length, 1);
    assert.deepEqual(body.effectiveSearchTerms, terms);
    for (const alias of terms) assert.ok(queries[0].includes(alias));
    assert.ok(!queries[0].includes('ignore me'));
  }
  const { body } = await lookup({ verdict: { boothCodeVerified: true, detectedEventLabel: '' } });
  assert.equal(body.confidence, 'medium');
});

test('A single post’s fourth photo reaches Vision from X search or a direct URL', async () => {
  for (const url of [undefined, direct]) {
    const { visionImages, body } = await lookup({ url, noX: Boolean(url), verdict: { selectedIndices: [3], boothCodeVerified: true } });
    assert.equal(visionImages, 4);
    assert.equal(body.confidence, 'high');
    assert.equal(body.boothCodeVerified, true);
    assert.match(body.images[0].sourceUrl, /Cover4/);
  }
});

test('Contradictory edition evidence blocks a high verdict even with a verified booth code', async () => {
  const { body } = await lookup({
    url: direct, verdict: { boothCodeVerified: true, detectedEventLabel: 'コミックマーケット１０８', editionMismatch: false },
  });
  assert.equal(body.editionMismatch, true);
  assert.equal(body.confidence, 'none');
  assert.deepEqual(body.images, []);
});

test('A vision-only route cannot search the web or query an X profile without a source', async () => {
  for (const url of [undefined, 'https://x.com/circle']) {
    const { status, calls } = await lookup({ noX: true, url });
    assert.equal(status, 503);
    assert.ok(!calls.includes('tweet_ai_reserve_quota'));
  }
});

test('An empty X search retries a lost refund and returns only attempted sources', async () => {
  const { status, body, refundAttempts } = await lookup({ noResults: true, refundFailures: 1 });
  assert.equal(refundAttempts, 2);
  assert.equal(status, 200);
  assert.deepEqual(body.searchedTiers, ['x_search']);
  assert.deepEqual(body.effectiveSearchTerms, terms);
  assert.equal(body.boothCodeVerified, false);
  assert.equal(body.circleVerified, false);
});

test('Unconfirmed refund surfaces on both empty-search and provider-failure paths', async () => {
  for (const outage of [false, true]) {
    const { status, body, calls } = await lookup({ outage, noResults: !outage, refundFailures: 10 });
    assert.equal(status, 503);
    assert.equal(body.error, 'quota_refund_unconfirmed');
    assert.ok(!calls.includes('tweet_ai_finalize_quota'));
  }
});

test('The member hourly limit and team monthly quota remain distinguishable', async () => {
  const hourly = await lookup({ quotaError: 'Member hourly AI rate limit exceeded.' });
  const monthly = await lookup({ quotaError: 'Team monthly AI quota exceeded.' });
  assert.equal(hourly.status, 429);
  assert.equal(hourly.body.error, 'rate_limited');
  assert.equal(monthly.status, 429);
  assert.equal(monthly.body.error, 'quota_exceeded');
});
