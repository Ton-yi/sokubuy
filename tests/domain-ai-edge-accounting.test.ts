import assert from 'node:assert/strict';
import test from 'node:test';
import { createBoothCatalogFinderHandler } from '../supabase/functions/booth-catalog-finder/handler.ts';
import { searchUrlsViaGeminiGrounding } from '../supabase/functions/booth-catalog-finder/sources.ts';
import { createSokubuyCopilotHandler } from '../supabase/functions/sokubuy-copilot/handler.ts';
import { createMapAiDraftHandler } from '../supabase/functions/map-ai-draft/handler.ts';

const { createTweetAiAutofillHandler } = await import(new URL('../supabase/functions/tweet-ai-autofill/index.ts', import.meta.url).href) as {
  createTweetAiAutofillHandler(deps: Record<string, unknown>): (request: Request) => Promise<Response>;
};
const teamId = '11111111-1111-4111-8111-111111111111';
const eventId = '22222222-2222-4222-8222-222222222222';
const reservationId = '33333333-3333-4333-8333-333333333333';
const userId = '44444444-4444-4444-8444-444444444444';
const reserve = 'tweet_ai_reserve_quota', commit = 'tweet_ai_finalize_quota', refund = 'tweet_ai_refund_quota';
const features = {
  map_ai_draft: createMapAiDraftHandler,
  tweet_ai_autofill: createTweetAiAutofillHandler,
  copilot: createSokubuyCopilotHandler,
  catalog_finder_vision: createBoothCatalogFinderHandler,
};
const tweetUrl = 'https://x.com/circle/status/123456';
const env = { get: (key: string) => key === 'GEMINI_API_KEY' || key === 'X_BEARER_TOKEN' ? 'fixture' : undefined };
const ok = (data: unknown) => ({ data, error: null });
const gemini = (output: unknown) => Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] });
const valid = {
  map_ai_draft: { blocks: [{ id: 'I001', prefix: 'B' }] },
  tweet_ai_autofill: { products: [], boothCode: 'B-41' },
  copilot: { reply: 'ok' },
  catalog_finder_vision: { confidence: 'medium', selectedIndices: [0], reason: 'ok' },
};

async function run(feature: keyof typeof features, options: {
  provider?: () => Response;
  cancelDuringFetch?: boolean;
  retired?: boolean;
  failFinalize?: boolean;
  wrongReceipt?: boolean;
  refundErrors?: number;
} = {}) {
  const calls: string[] = [], urls: string[] = [], redirects: Array<RequestRedirect | undefined> = [];
  let attempts = 0;
  const controller = new AbortController();
  const finalize: Record<string, unknown>[] = [];
  const handler = features[feature]({
    env,
    caller: () => ({
      auth: { async getUser() { return { data: { user: { id: userId } }, error: null }; } },
      async rpc() {
        return ok({ canEditTemplates: true, canWriteTasks: true, eventName: 'C109',
          events: [{ id: eventId, teamId, name: 'C109', status: 'active', canManage: true }] });
      },
    }),
    service: {
      async rpc(fn: string, args: Record<string, unknown> = {}) {
        calls.push(fn);
        switch (fn) {
          case 'tweet_ai_get_platform_settings':
            return ok({ enabledModels: ['gemini'], defaultChannelOrder: ['direct'],
              featureOverrides: options.retired ? { [feature]: { directModel: 'gemini-retired' } } : {} });
          case 'tweet_ai_resolve_context': return ok({ teamId, eventId, canUseAi: true, allowVision: true,
            allowedModels: ['gemini'], actorKind: 'member', quota: { monthlyLimit: 5, remainingCalls: 5 } });
          case 'tweet_ai_get_scrape_cache': return ok({ text: 'B-41' });
          case reserve: return ok({ reservationId });
          case commit:
            finalize.push(args);
            if (options.failFinalize) throw new Error('network');
            return ok({ reservationId: options.wrongReceipt ? userId : reservationId, status: 'committed' });
          case refund:
            if (++attempts <= (options.refundErrors ?? 0)) return { error: { code: 'RPC_ERROR' }, data: null };
            return ok({ reservationId: args.p_reservation_id, status: 'refunded' });
          default: return ok(null);
        }
      },
    },
    fetchImpl: async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      redirects.push(init?.redirect);
      if (url.hostname === 'api.twitter.com') return Response.json({
        data: [{ id: '123456', text: 'C109', attachments: { media_keys: ['1', '2'] } }],
        includes: { media: ['1', '2'].map(media_key => ({ media_key, type: 'photo', url: 'https://pbs.twimg.com/media/Cover' + media_key + '.png' })) },
      });
      if (url.hostname === 'pbs.twimg.com') {
        const image = new Uint8Array(1400);
        image.set([137, 80, 78, 71, 13, 10, 26, 10]);
        return new Response(image, { headers: { 'content-type': 'image/png' } });
      }
      urls.push(url.href);
      if (options.cancelDuringFetch) controller.abort();
      if (url.href.includes('gemini-retired')) return Response.json({ error: { status: 'NOT_FOUND' } }, { status: 404 });
      return options.provider?.() ?? gemini(valid[feature]);
    },
  });
  const payload = {
    map_ai_draft: { overviewImage: { mimeType: 'image/png', dataBase64: 'AAAA' }, candidates: [{ id: 'I001' }] },
    tweet_ai_autofill: { action: 'parse', modelId: 'gemini', tweetUrl, includeVision: false },
    copilot: { message: 'hello', activeTeamId: teamId, activeEventId: eventId },
    catalog_finder_vision: { boothCode: 'B-41' },
  }[feature];
  const response = await handler(new Request('https://example.test/', {
    signal: controller.signal, method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' },
    body: JSON.stringify({ teamId, eventId, ...payload }),
  }));
  const accounting = calls.filter(fn => [reserve, commit, refund].includes(fn));
  return { status: response.status, body: await response.json(), accounting, finalize, urls, redirects };
}

for (const feature of Object.keys(features) as (keyof typeof features)[]) {
  test(feature + ' returns one reservation on malformed output, timeouts, 429 and 5xx', async () => {
    for (const provider of [
      () => gemini({}), () => { throw new DOMException('timeout', 'TimeoutError'); },
      () => new Response(null, { status: 429 }), () => new Response(null, { status: 503 }),
    ]) {
      const result = await run(feature, { provider });
      assert.deepEqual(result.accounting, [reserve, refund]);
      assert.equal(result.status, 502);
    }
  });
  test(feature + ' releases quota if a batch is cancelled before the provider result lands', async () => {
    const result = await run(feature, { cancelDuringFetch: true });
    assert.deepEqual(result.accounting, [reserve, refund]);
    assert.equal(result.status, 499);
  });
  test(feature + ' retries a lost refund and reports an unconfirmed refund truthfully', async () => {
    const provider = () => new Response(null, { status: 503 });
    const recovered = await run(feature, { provider, refundErrors: 1 });
    assert.deepEqual(recovered.accounting, [reserve, refund, refund]);
    assert.equal(recovered.status, 502);
    const failed = await run(feature, { provider, refundErrors: 10 });
    assert.equal(failed.status, 503);
    assert.match(failed.body.code ?? failed.body.error, /refund/);
  });
  test(feature + ' cannot return success or abandon a reservation on a thrown finalize RPC', async () => {
    const result = await run(feature, { failFinalize: true });
    assert.deepEqual(result.accounting, [reserve, commit, refund]);
    assert.equal(result.status, 503);
  });
  test(feature + ' rejects a mismatched settlement receipt', async () => {
    const result = await run(feature, { wrongReceipt: true });
    assert.deepEqual(result.accounting, [reserve, commit, refund]);
    assert.equal(result.status, 503);
  });
  test(feature + ' disallows automatic redirects on credentialed upstream requests', async () => {
    const result = await run(feature);
    assert.equal(result.status, 200);
    assert.deepEqual(result.accounting, [reserve, commit]);
    assert.ok(result.redirects.length > 0 && result.redirects.every(mode => mode === 'error'));
  });
  test(feature + ' retries a retired override once on the same approved channel and quota', async () => {
    const result = await run(feature, { retired: true });
    assert.equal(result.urls.length, 2);
    assert.match(result.urls[0], /gemini-retired/);
    assert.match(result.urls[1], /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-[\d.]+-flash:/);
    assert.equal(result.status, 200);
    assert.deepEqual(result.accounting, [reserve, commit]);
    if (feature === 'tweet_ai_autofill') assert.equal(result.finalize[0].p_parse_payload, null);
  });
}

test('catalog grounding rejects malformed responses and can recover a retired override without redirects', async () => {
  const attempts: string[] = [];
  const result = await searchUrlsViaGeminiGrounding('C109', {
    env, signal: new AbortController().signal, groundingModel: 'gemini-retired',
    fetchImpl: async (input, init) => {
      attempts.push(String(input));
      if (String(input).includes('retired')) return new Response(null, { status: 410 });
      assert.equal(init?.redirect, 'error');
      return gemini('no matches');
    },
  });
  assert.equal(attempts.length, 2);
  assert.equal(result.grounded, true);
  const malformed = await searchUrlsViaGeminiGrounding('C109', {
    env, signal: new AbortController().signal, fetchImpl: async () => Response.json({ error: 'upstream failed' }),
  });
  assert.equal(malformed.failed, true);
});
