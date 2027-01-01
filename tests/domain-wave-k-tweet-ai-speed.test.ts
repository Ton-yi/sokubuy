import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  DEFAULT_PLATFORM_AI_SETTINGS, DEFAULT_TWEET_AUTOFILL_GEMINI_MODEL, DEFAULT_TWEET_AUTOFILL_TOKENROUTER_GEMINI_MODEL,
  PLATFORM_AI_FEATURES, TWEET_AI_MODELS, TWEET_AI_PROVIDER_REGISTRY, buildGeminiThinkingConfig, callTweetAiProvider,
  computeRouteAttemptTimeoutMs, normalizePlatformAiSettings, probeTweetAiChannelStatus, resolvePlatformFeatureConfig,
  resolveTweetAiAutofillRoutes, type CallTweetAiProviderOptions, type TweetAiModelId,
} from '../supabase/functions/tweet-ai-autofill/providers.ts';
import { buildPbsHdSourceUrl, buildPbsVariantUrls, fetchTweetImagesSafe } from '../supabase/functions/tweet-ai-autofill/scraper.ts';
import { resolveTweetAiModel } from '../src/lib/tweet-ai-autofill.ts';
import { buildQuickBarParseRequest } from '../src/lib/task-ai-quick-bar.ts';
import { cropImageFileByBox, fileToManualTweetImageInput } from '../src/lib/tweet-ai-cropper.ts';
import {
  PLATFORM_AI_FEATURES as frontendFeatures, PLATFORM_AI_FEATURE_META, PLATFORM_AI_MODELS,
  decodePlatformAiSettings, savePlatformAiSettings,
} from '../src/lib/platform-super-admin.ts';
import { draftFromSettings, draftSignature, effectiveFeatureDraft } from '../src/components/platform-super-admin/model.ts';

const { createTweetAiAutofillHandler } = await import(new URL('../supabase/functions/tweet-ai-autofill/index.ts', import.meta.url).href) as {
  createTweetAiAutofillHandler(deps: Record<string, unknown>): (request: Request) => Promise<Response>;
};
const feature = 'tweet_ai_autofill';
const defaultModels = ['gemini-2.5-flash', 'google/gemini-2.5-flash'];
function environment(extra: Record<string, string> = {}) {
  const vars: Record<string, string> = {
    AGNES_API_KEY: 'mock', GEMINI_API_KEY: 'mock', OPENAI_API_KEY: 'mock', KIMI_API_KEY: 'mock',
    TOKENROUTER_API_KEY: 'mock', ...extra,
  };
  return { get: (key: string) => vars[key] };
}
const env = environment();
const settingsFor = (override: unknown) => normalizePlatformAiSettings({ featureOverrides: { [feature]: override } });

test('tweet feature has separate Gemini defaults without changing shared slots or other features', () => {
  assert.ok(PLATFORM_AI_FEATURES.includes(feature));
  assert.deepEqual(frontendFeatures, PLATFORM_AI_FEATURES);
  assert.deepEqual(PLATFORM_AI_FEATURE_META[feature], {
    id: feature, label: 'AI 推文 / 品书识别填单', badge: 'tweet-ai-autofill',
    description: '解析 X 推文、公开品书页与手动上传品书图，提取摊位、商品、单价与裁切框。支持全部 4 个槽位，Gemini 默认使用 gemini-2.5-flash。',
    defaultModelId: 'gemini', allowedModelIds: PLATFORM_AI_MODELS, supportsChannelOrder: true, supportsTokenRouter: true,
  });
  assert.deepEqual([DEFAULT_TWEET_AUTOFILL_GEMINI_MODEL, DEFAULT_TWEET_AUTOFILL_TOKENROUTER_GEMINI_MODEL], defaultModels);
  assert.equal(TWEET_AI_PROVIDER_REGISTRY.gemini.defaultModel, 'gemini-3.5-flash');
  assert.equal(TWEET_AI_PROVIDER_REGISTRY.gemini.tokenRouter?.defaultModel, 'google/gemini-3.5-flash');
  for (const fid of ['map_ai_draft', 'catalog_finder_vision'] as const) {
    assert.deepEqual(resolvePlatformFeatureConfig(fid, env).routes.map(r => r.model), ['gemini-3.5-flash', 'google/gemini-3.5-flash']);
  }
  const custom = environment({
    GEMINI_TWEET_AUTOFILL_MODEL: ' gemini-2.5-flash-lite ', TOKENROUTER_GEMINI_TWEET_AUTOFILL_MODEL: 'google/gemini-2.5-flash-lite',
  });
  assert.deepEqual(resolvePlatformFeatureConfig('copilot', custom).routes.map(r => r.model), defaultModels);
  for (const [config, expected] of [
    [env, defaultModels],
    [custom, ['gemini-2.5-flash-lite', 'google/gemini-2.5-flash-lite']],
    [environment({ GEMINI_TWEET_AUTOFILL_MODEL: '../bad', TOKENROUTER_GEMINI_TWEET_AUTOFILL_MODEL: 'bad model' }), defaultModels],
  ] as const) {
    const resolved = resolvePlatformFeatureConfig(feature, config);
    assert.equal(resolved.modelId, 'gemini');
    assert.deepEqual(resolved.routes.map(r => r.model), expected);
    const probe = probeTweetAiChannelStatus(config).features.find(f => f.id === feature)!;
    assert.deepEqual([probe.effectiveDirectModel, probe.effectiveTokenRouterModel], expected);
    assert.equal(probe.overridden, false);
  }
  assert.equal(DEFAULT_PLATFORM_AI_SETTINGS.inheritsEnvironmentChannelOrder, true);
  for (const key of ['GEMINI_PROVIDER_ORDER', 'TWEET_AI_PROVIDER_ORDER']) {
    assert.deepEqual(resolveTweetAiAutofillRoutes('gemini', environment({ [key]: 'tokenrouter' })).map(r => r.model), [defaultModels[1]]);
  }
});

for (const modelId of TWEET_AI_MODELS) {
  test('feature routing, readiness and explicit channel selection agree for ' + modelId, () => {
    const directModel = modelId + '-custom';
    const tokenRouterModel = 'vendor/' + directModel;
    const platformSettings = settingsFor({ modelId, directModel, tokenRouterModel, channelOrder: ['tokenrouter', 'direct'] });
    const resolved = resolvePlatformFeatureConfig(feature, env, platformSettings);
    const probe = probeTweetAiChannelStatus(env, platformSettings).features.find(f => f.id === feature)!;
    const directOnly = modelId === 'agnes';
    assert.equal(resolved.modelId, modelId);
    assert.equal(probe.modelId, modelId);
    assert.equal(probe.overridden, true);
    assert.equal(probe.effectiveDirectModel, directModel);
    assert.equal(probe.effectiveTokenRouterModel, directOnly ? null : tokenRouterModel);
    assert.equal(probe.activeChannel, directOnly ? 'direct' : 'tokenrouter');
    assert.deepEqual(probe.effectiveChannelOrder, directOnly ? ['direct'] : ['tokenrouter', 'direct']);
    assert.deepEqual(resolved.routes.map(r => r.model), directOnly ? [directModel] : [tokenRouterModel, directModel]);
    assert.deepEqual(resolveTweetAiAutofillRoutes(modelId, env, { platformSettings }), resolved.routes);
    assert.deepEqual(resolveTweetAiAutofillRoutes(modelId, env, {
      platformSettings, channelOrder: directOnly ? ['tokenrouter'] : ['direct'],
    }).map(r => r.model), [directModel]);
    if (directOnly) assert.deepEqual(platformSettings.featureOverrides[feature], { modelId, directModel, channelOrder: ['direct'] });
  });
}

const parsed = { boothCode: 'A12a', products: [{ name: 'Book', referenceUnitPriceMinor: 500 }] };
function geminiResponse() {
  return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(parsed) }] } }] });
}

async function captureRequest(modelId: TweetAiModelId, options: Partial<CallTweetAiProviderOptions> = {}) {
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  await callTweetAiProvider({
    modelId, env, manualText: 'Book 500', ...options,
    fetchImpl: async (input, init) => {
      requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      return modelId === 'gemini' ? geminiResponse()
        : Response.json({ choices: [{ message: { content: JSON.stringify(parsed) } }] });
    },
  });
  assert.equal(requests.length, 1);
  return requests[0];
}

test('Gemini extraction budget depends on a nonblank note, with the same limits on both channels', async () => {
  for (const userPurchaseNote of [undefined, '   ', 'one book']) {
    for (const channel of ['direct', 'tokenrouter'] as const) {
      const { url, body } = await captureRequest('gemini', { channelOrder: [channel], userPurchaseNote });
      assert.ok(url.endsWith('/models/' + defaultModels[Number(channel === 'tokenrouter')] + ':generateContent'));
      const generation = body.generationConfig as Record<string, unknown>;
      assert.equal(generation.maxOutputTokens, 2048);
      assert.deepEqual(generation.thinkingConfig, { thinkingBudget: userPurchaseNote?.trim() ? 128 : 0 });
    }
  }
  assert.deepEqual(buildGeminiThinkingConfig('gemini-2.5-flash'), { thinkingBudget: 1024 });
  assert.deepEqual(buildGeminiThinkingConfig('gemini-3.5-flash'), { thinkingLevel: 'LOW' });
  assert.equal(computeRouteAttemptTimeoutMs(45_000, 2), 14_000);
  assert.equal(computeRouteAttemptTimeoutMs(45_000, 1), 45_000);
  assert.ok(computeRouteAttemptTimeoutMs(8_000, 2) < 8_000);
});

test('only the targeted slot inherits feature channel order and model names', async () => {
  const platformSettings = settingsFor({
    modelId: 'openai', directModel: 'gpt-5-mini', tokenRouterModel: 'openai/o3-mini', channelOrder: ['tokenrouter'],
  });
  const router = await captureRequest('openai', { platformSettings });
  assert.equal(router.body.model, 'openai/o3-mini');
  assert.equal(router.body.reasoning_effort, 'low');
  const direct = await captureRequest('openai', { platformSettings, channelOrder: ['direct'] });
  assert.equal(direct.body.model, 'gpt-5-mini');
  const gemini = await captureRequest('gemini', { platformSettings });
  assert.ok(gemini.url.endsWith('/models/gemini-2.5-flash:generateContent'));
  const implicit = await captureRequest('gemini', { platformSettings: settingsFor({ directModel: 'gemini-2.5-flash-lite' }) });
  assert.ok(implicit.url.endsWith('/models/gemini-2.5-flash-lite:generateContent'));
  assert.equal((await captureRequest('openai', { platformSettings: settingsFor({ directModel: 'gemini-example' }) })).body.model, 'gpt-4.1-mini');
});

test('OpenAI reasoning and ordinary compatible models get distinct 2048 token parameters', async () => {
  for (const model of ['gpt-5.4-mini', 'o1', 'o3-mini', 'o4-mini']) {
    const { body } = await captureRequest('openai', { env: environment({ OPENAI_MODEL: model }) });
    assert.equal(body.model, model);
    assert.equal(body.max_completion_tokens, 2048);
    assert.equal(body.reasoning_effort, 'low');
    assert.ok(!('temperature' in body || 'max_tokens' in body));
  }
  for (const id of ['openai', 'agnes', 'kimi'] as const) {
    const { body } = await captureRequest(id);
    assert.equal(body.max_tokens, 2048);
    assert.ok(!('reasoning_effort' in body || 'max_completion_tokens' in body));
  }
});

test('model picker keeps valid preferences, then prefers Gemini, then the first available slot', () => {
  const models = TWEET_AI_MODELS.map(id => ({ id, label: id, supportsVision: true }));
  for (const preference of [null, undefined, 'missing']) assert.equal(resolveTweetAiModel(models, preference)?.id, 'gemini');
  assert.equal(resolveTweetAiModel(models, 'kimi')?.id, 'kimi');
  assert.equal(resolveTweetAiModel(models.slice(2), 'gemini')?.id, 'openai');
  assert.equal(resolveTweetAiModel([], null), undefined);
});

const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const jpeg = Uint8Array.of(255, 216, 255, 224);
const webp = Uint8Array.of(82, 73, 70, 70, 36, 0, 0, 0, 87, 69, 66, 80);
const target = 400 * 1024;

test('Quick Bar uses Gemini for public links with or without an image unless the user chose another model', () => {
  const link = 'https://booth.pm/ja/items/42';
  const capabilities = {
    enabled: true, denyReason: null, allowVision: true, allowCatalogImageUpload: true,
    models: TWEET_AI_MODELS.map(id => ({ id, label: id, supportsVision: true })),
    quota: { monthlyLimit: 10, usedCalls: 1, remainingCalls: 9, usageYm: '2026-12', hourlyLimit: 5, hourlyUsed: 1, totalLimit: null, totalUsed: null },
  };
  const image = { mimeType: 'image/png' as const, dataBase64: Buffer.from(png).toString('base64') };
  for (const encodedImage of [null, image]) {
    for (const preferredModelId of [undefined, 'agnes']) {
      const result = buildQuickBarParseRequest({
        link, prompt: '', encodedImage, hasRawImage: Boolean(encodedImage), capabilities, preferredModelId,
      });
      assert.ok(result.ok);
      assert.equal(result.input.modelId, preferredModelId ?? 'gemini');
      assert.equal(result.input.tweetUrl, link);
      assert.equal(result.fallbackBoothInfoUrl, link);
      assert.equal(result.sentImage, Boolean(encodedImage));
    }
  }
});

test('Canvas reduces only the AI copy, preserves explicit encoder settings and crops from the original', async () => {
  const original = { document: globalThis.document, Image: globalThis.Image };
  let width = 3200;
  let height = 2400;
  let oversized = 0;
  let pngOnly = false;
  const encodes: Array<[string, number | undefined, number, number]> = [];
  const draws: number[][] = [];
  class ImageStub {
    naturalWidth = width;
    naturalHeight = height;
    async decode() {}
  }
  const createElement = () => ({
    width: 0, height: 0,
    getContext: () => ({ fillRect() {}, drawImage(_image: unknown, ...args: number[]) { draws.push(args); } }),
    toBlob(callback: BlobCallback, type: string, quality?: number) {
      encodes.push([type, quality, this.width, this.height]);
      if (pngOnly && type !== 'image/png') return callback(null);
      const signature = type === 'image/webp' ? webp : type === 'image/jpeg' ? jpeg : png;
      callback(new Blob([signature, new Uint8Array(oversized-- > 0 ? target : 0)], { type }));
    },
  });
  try {
    Object.assign(globalThis, { Image: ImageStub, document: { createElement } });
    const file = new File([png, new Uint8Array(2 * 1024 * 1024)], 'catalog.png');
    oversized = 1;
    const encoded = await fileToManualTweetImageInput(file);
    assert.equal(encoded.mimeType, 'image/webp');
    assert.deepEqual(encodes[0], ['image/webp', 0.84, 1600, 1200]);
    assert.ok(encodes[1][1]! < 0.84);
    assert.ok(Buffer.byteLength(encoded.dataBase64, 'base64') <= target);
    const crop = await cropImageFileByBox(file, { imageIndex: 0, xmin: 250, ymin: 250, xmax: 750, ymax: 750 }, { paddingRatio: 0, maxEdge: 2000 });
    assert.deepEqual(draws.at(-1), [800, 600, 1600, 1200, 0, 0, 1600, 1200]);
    assert.equal(crop.type, 'image/webp');
    assert.deepEqual(encodes.at(-1), ['image/webp', 0.9, 1600, 1200]);

    width = 600;
    height = 300;
    const tinyPng = new File([png], 'small.png');
    const tinyJpeg = new File([jpeg], 'small.jpg');
    for (const input of [tinyPng, tinyJpeg]) {
      oversized = 1;
      const before = encodes.length;
      const result = await fileToManualTweetImageInput(input);
      assert.equal(result.mimeType, 'image/webp');
      assert.equal(encodes.length, before + 2);
      assert.ok(Buffer.byteLength(result.dataBase64, 'base64') <= target);
    }
    const tinyWebp = new File([webp, new Uint8Array(target - webp.length)], 'small.webp');
    const before = encodes.length;
    assert.equal(Buffer.byteLength((await fileToManualTweetImageInput(tinyWebp)).dataBase64, 'base64'), target);
    assert.equal((await fileToManualTweetImageInput(tinyPng, undefined, undefined, { targetBytes: 1024 })).mimeType, 'image/png');
    assert.equal(encodes.length, before);
    await fileToManualTweetImageInput(new File([tinyWebp, 'x'], 'over.webp'));
    assert.equal(encodes.length, before + 1);
    width = 1200;
    height = 2400;
    await fileToManualTweetImageInput(tinyWebp);
    assert.deepEqual(encodes.at(-1), ['image/webp', 0.84, 800, 1600]);
    await fileToManualTweetImageInput(tinyPng, undefined, undefined, { maxEdge: 1024, quality: 0.72, preferWebp: false });
    assert.deepEqual(encodes.at(-1), ['image/jpeg', 0.72, 512, 1024]);
    pngOnly = true;
    assert.equal((await fileToManualTweetImageInput(tinyPng)).mimeType, 'image/png');
    assert.deepEqual(encodes.slice(-3).map(e => e[0]), ['image/webp', 'image/jpeg', 'image/png']);
    pngOnly = false;
    oversized = 20;
    const start = encodes.length;
    await assert.rejects(fileToManualTweetImageInput(tinyPng), /体积过大/);
    assert.equal(encodes.length - start, 16);
  } finally {
    Object.assign(globalThis, original);
  }
});

const pbs = 'https://pbs.twimg.com/media/Book.jpg';
test('PBS variants sanitize legacy sizes and preserve a validated final fallback and HD preference', () => {
  const raw = pbs + ':small?format=PNG&name=thumb';
  assert.deepEqual(buildPbsVariantUrls(raw), [
    pbs + '?format=png&name=medium', pbs + '?format=png&name=large', pbs + '?format=png&name=orig', raw,
  ]);
  assert.equal(buildPbsVariantUrls(pbs + '?name=large').length, 3);
  for (const suffix of [':orig', ':4096x4096', '?name=orig', '?name=4096x4096']) {
    assert.equal(buildPbsHdSourceUrl(pbs + suffix), pbs + '?name=orig');
  }
  for (const suffix of [':medium', ':small', ':large', ':thumb', '?format=bogus']) {
    assert.equal(buildPbsHdSourceUrl(pbs + suffix), pbs + '?name=large');
  }
  assert.equal(buildPbsHdSourceUrl(raw), pbs + '?format=png&name=large');
  const invalid = 'https://pbs.twimg.com.example.org/media/Book.jpg';
  assert.equal(buildPbsHdSourceUrl(invalid), null);
  assert.deepEqual(buildPbsVariantUrls(invalid), []);
});

test('PBS downloads only the necessary variants, returns medium bytes with HD source or the successful fallback', async () => {
  for (const [raw, success, source] of [
    [pbs, 0, pbs + '?name=large'], [pbs + ':orig', 0, pbs + '?name=orig'],
    [pbs + ':orig', 1, pbs + '?name=large'], [pbs, 2, pbs + '?name=orig'], [pbs, 3, pbs],
  ] as const) {
    const attempts: string[] = [];
    const images = await fetchTweetImagesSafe([raw], {
      fetchImpl: async input => {
        attempts.push(String(input));
        return attempts.length === success + 1 ? new Response(jpeg) : new Response(null, { status: 404 });
      },
    });
    assert.deepEqual(attempts, buildPbsVariantUrls(raw).slice(0, success + 1));
    assert.deepEqual(images, [{ index: 0, sourceUrl: source, byteSize: jpeg.length, mimeType: 'image/jpeg', dataBase64: Buffer.from(jpeg).toString('base64') }]);
  }
});

const teamId = '11111111-1111-4111-8111-111111111111';
const eventId = '22222222-2222-4222-8222-222222222222';
const portalLinkId = '33333333-3333-4333-8333-333333333333';
const userId = '44444444-4444-4444-8444-444444444444';
const context = {
  teamId, eventId, canUseAi: true, allowedModels: ['gemini'], contextHash: 'test-context',
  quota: { monthlyLimit: 5, remainingCalls: 5 },
};
const contextRpc = 'tweet_ai_resolve_context';
const settingsRpc = 'tweet_ai_get_platform_settings';
const scrapeRpc = 'tweet_ai_get_scrape_cache';
const parseBody = { action: 'parse', modelId: 'gemini', tweetUrl: 'https://x.com/book/status/123456', includeVision: false };
const capabilities = { action: 'capabilities' };
const ok = (data: unknown) => ({ data, error: null });
const failure = (code: string) => ({ data: null, error: { code } });

function request(body: Record<string, unknown>, options: {
  portal?: boolean;
  rpc?: (name: string, args: Record<string, unknown>) => unknown;
  env?: typeof env;
  fetchImpl?: typeof fetch;
} = {}) {
  const calls: string[] = [];
  const matches: Record<string, unknown>[] = [];
  const fetches: string[] = [];
  const handler = createTweetAiAutofillHandler({
    env: options.env ?? env,
    caller: () => ({ auth: { getUser: async () => ok({ user: { id: userId } }) } }),
    fetchImpl: options.fetchImpl ?? (async (url: string) => { fetches.push(url); return geminiResponse(); }),
    service: {
      async rpc(name: string, args: Record<string, unknown> = {}) {
        calls.push(name);
        if (name === 'tweet_ai_match_booth') matches.push(args);
        const custom = await options.rpc?.(name, args);
        if (custom !== undefined) return custom;
        switch (name) {
          case contextRpc: return ok({ ...context, actorKind: args.p_actor_kind, portalLinkId, platformAiGovernanceVersion: 1 });
          case settingsRpc: return ok({});
          case scrapeRpc: return ok({ text: 'A12a Book 500' });
          case 'tweet_ai_get_parse_cache': return ok(null);
          case 'tweet_ai_reserve_quota': return ok({ reservationId: 'test-reservation' });
          case 'tweet_ai_finalize_quota': return ok({ reservationId: 'test-reservation', status: 'committed' });
          case 'tweet_ai_match_booth': return ok({ matched: true, boothCode: parsed.boothCode });
          default: throw new Error('Unexpected RPC ' + name);
        }
      },
    },
  });
  const response = handler(new Request('https://example.test/tweet-ai-autofill', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(options.portal ? { 'x-customer-portal-token': 'a'.repeat(64) } : { Authorization: 'Bearer mock' }) },
    body: JSON.stringify({ teamId, eventId, ...body }),
  }));
  return { response, calls, matches, fetches };
}

for (const body of [parseBody, capabilities]) {
  test(body.action + ' launches all applicable preflight RPCs before any complete', async () => {
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const { calls, response } = request(body, { rpc: () => blocked });
    try {
      await new Promise<void>(resolve => setImmediate(resolve));
      const expected = body.action === 'parse' ? [contextRpc, settingsRpc, scrapeRpc] : [contextRpc, settingsRpc];
      assert.deepEqual([...calls].sort(), expected.sort());
    } finally {
      release();
    }
    const result = await response;
    assert.equal(result.status, 200);
    if (body.action === 'parse') {
      assert.equal((await result.json()).scrapeSourceTier, 'cache');
      assert.equal(calls.filter(name => name === scrapeRpc).length, 1);
    }
  });

  test(body.action + ' preserves context errors and degrades only for an ungoverned missing RPC', async () => {
    for (const [code, expected] of [['42501', 403], ['22023', 400], ['XX000', 503]] as const) {
      const { response } = request(body, { rpc: async name => {
        if (name === settingsRpc) throw new Error('settings unavailable');
        if (name === contextRpc) {
          await new Promise<void>(resolve => setImmediate(resolve));
          return failure(code);
        }
      } });
      assert.equal((await response).status, expected);
    }
    for (const code of ['PGRST202', '42883', '42501', 'invalid-data', 'thrown']) {
      for (const governed of [true, false]) {
        const { response } = request(body, { rpc: name => {
          if (!governed && name === contextRpc) return ok(context);
          if (name === settingsRpc) {
            if (code === 'thrown') throw new Error('settings failed');
            return code === 'invalid-data' ? ok(null) : failure(code);
          }
        } });
        const legacy = !governed && ['PGRST202', '42883'].includes(code);
        assert.equal((await response).status, legacy ? 200 : 503, code + ' governed=' + governed);
      }
    }
  });
}

test('parse denial precedes settings failures and manual-only input skips scrape lookup', async () => {
  const { response, calls } = request({ ...parseBody, tweetUrl: null, manualText: 'A12a' }, { rpc: name => {
    if (name === contextRpc) return ok({ ...context, canUseAi: false, denyReason: 'locked' });
    if (name === settingsRpc) return failure('42501');
  } });
  const result = await response;
  assert.equal(result.status, 403);
  assert.equal((await result.json()).code, 'locked');
  assert.ok(!calls.includes(scrapeRpc));
  assert.ok(!calls.includes('tweet_ai_reserve_quota'));
});

test('capabilities and parse agree about feature-only channel availability', async () => {
  for (const available of [false, true]) {
    const config = {
      env: environment({ GEMINI_API_KEY: '' }),
      rpc: (name: string) => name === settingsRpc ? ok({
        defaultChannelOrder: [available ? 'direct' : 'tokenrouter'],
        featureOverrides: { [feature]: { channelOrder: [available ? 'tokenrouter' : 'direct'] } },
      }) : undefined,
    };
    const result = await (await request(capabilities, config).response).json();
    assert.equal(result.enabled, available);
    assert.equal(result.models.length, available ? 1 : 0);
    const parse = request(parseBody, config);
    assert.equal((await parse.response).status, available ? 200 : 400);
    assert.equal(parse.fetches.length, available ? 1 : 0);
  }
});

test('scrape cache exceptions fall through to a fresh scrape and cache write', async () => {
  const { calls, response } = request(parseBody, {
    rpc(name) {
      if (name === scrapeRpc) throw new Error('cache failed');
      if (name === 'tweet_ai_put_scrape_cache') return ok(null);
    },
    fetchImpl: async url => String(url).includes('fxtwitter')
      ? Response.json({ code: 200, tweet: { id: '123456', text: 'Book', author: { screen_name: 'book' } } })
      : geminiResponse(),
  });
  const result = await response;
  assert.equal(result.status, 200);
  assert.equal((await result.json()).scrapeSourceTier, 'fxtwitter');
  assert.ok(calls.includes('tweet_ai_put_scrape_cache'));
});

for (const cached of [false, true]) {
  test('booth match uses only the resolved portal scope and keeps member calls unchanged, cache=' + cached, async () => {
    for (const portal of [true, false]) {
      const { matches, fetches, response } = request({ ...parseBody, portalLinkId: 'spoofed' }, {
        portal, rpc: name => name === 'tweet_ai_get_parse_cache' && cached ? ok({ payload: parsed }) : undefined,
      });
      const result = await response;
      assert.equal(result.status, 200);
      const data = await result.json();
      assert.equal(data.cacheHit, cached);
      assert.equal(data.boothMatch.matched, true);
      assert.equal(fetches.length, cached ? 0 : 1);
      assert.deepEqual(matches, [{
        p_actor_kind: portal ? 'customer_portal' : 'member', p_actor_user_id: portal ? null : userId,
        p_team_id: teamId, p_event_id: eventId, p_event_day: null, p_hall_id: null, p_booth_code: parsed.boothCode,
        ...(portal ? { p_portal_link_id: portalLinkId } : {}),
      }]);
    }
  });
}

test('portal lookup fails closed on either missing signatures or denied access', async () => {
  for (const code of ['PGRST202', '42883', '42501']) {
    const { response, matches } = request(parseBody, {
      portal: true, rpc: (name, args) => name === 'tweet_ai_match_booth' && 'p_portal_link_id' in args ? failure(code) : undefined,
    });
    const result = await response;
    assert.equal(result.status, 200);
    const data = await result.json();
    assert.equal(matches[0].p_portal_link_id, portalLinkId);
    assert.equal(matches.length, 1);
    assert.equal(data.boothMatch, null);
  }
});

test('excluded explicit AI day is preserved across cache/JSON without remapping and missing portalLinkId fails closed', async () => {
  const stored: { payload: Record<string, unknown> | null } = { payload: null };
  const scopedContext = (args: Record<string, unknown>) => ok({
    ...context,
    actorKind: args.p_actor_kind,
    portalLinkId,
    platformAiGovernanceVersion: 1,
    days: ['2026-12-31'],
    halls: [{ id: '00000000-0000-4000-8000-000000000099', name: '東1', day: '2026-12-31', prefixes: ['A'] }],
  });
  const { response, matches } = request(parseBody, {
    portal: true,
    rpc: (name, args) => {
      if (name === contextRpc) return scopedContext(args);
      if (name === 'tweet_ai_finalize_quota') {
        stored.payload = args.p_parse_payload as Record<string, unknown>;
        return ok({ reservationId: 'test-reservation', status: 'committed' });
      }
      return undefined;
    },
    fetchImpl: async () => Response.json({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              ...parsed,
              eventDay: '2026-12-30',
              boothCode: 'A-01a',
            }),
          }],
        },
      }],
    }),
  });
  const res = await response;
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.draft.eventDay, '2026-12-30', 'explicit out-of-scope date must be preserved for client warning');
  assert.equal(body.draft.hallId, null);
  assert.equal(body.boothMatch, null, 'out-of-scope explicit date must skip server booth match');
  assert.equal(matches.length, 0);
  assert.equal(stored.payload?._outOfScopeLocation, true);

  // Cache hit must also preserve the out-of-scope date and skip server booth match.
  const cached = request(parseBody, {
    portal: true,
    rpc: (name, args) => {
      if (name === contextRpc) return scopedContext(args);
      if (name === 'tweet_ai_get_parse_cache') return ok({ payload: JSON.parse(JSON.stringify(stored.payload)) });
      return undefined;
    },
  });
  const cachedRes = await cached.response;
  assert.equal(cachedRes.status, 200);
  const cachedBody = await cachedRes.json();
  assert.equal(cachedBody.cacheHit, true);
  assert.equal(cachedBody.draft.eventDay, '2026-12-30');
  assert.equal(cachedBody.boothMatch, null);
  assert.equal(cached.matches.length, 0);

  const missingLink = request(parseBody, {
    portal: true,
    rpc: (name, args) => (
      name === contextRpc
        ? ok({ ...context, actorKind: args.p_actor_kind, portalLinkId: null, platformAiGovernanceVersion: 1 })
        : undefined
    ),
  });
  const missingRes = await missingLink.response;
  assert.equal(missingRes.status, 200);
  assert.equal((await missingRes.json()).boothMatch, null);
  assert.equal(missingLink.matches.length, 0, 'customer_portal without portalLinkId must fail closed');
});

test('admin settings decode, sign and save per-feature routes without hidden Agnes overrides', async () => {
  const dirtyAgnes = { modelId: 'agnes', directModel: 'agnes-v2', channelOrder: ['tokenrouter', 'direct'], tokenRouterModel: 'discard' } as const;
  const expected = { modelId: 'agnes', directModel: 'agnes-v2', channelOrder: ['direct'] };
  const decoded = decodePlatformAiSettings({ ...DEFAULT_PLATFORM_AI_SETTINGS, featureOverrides: { [feature]: dirtyAgnes } });
  assert.deepEqual(decoded.featureOverrides[feature], expected);
  const draft = draftFromSettings(decoded);
  assert.deepEqual(effectiveFeatureDraft(draft, feature), {
    modelId: 'agnes', enabled: true, effectiveOrder: ['direct'], supportsTokenRouter: false, hasOverride: true,
  });
  const signature = draftSignature(draft);
  draft.featureOverrides[feature].tokenRouter = 'hidden';
  assert.equal(draftSignature(draft), signature);
  draft.featureOverrides[feature].direct = 'agnes-v3';
  assert.notEqual(draftSignature(draft), signature);

  let sent: unknown;
  const client = {
    auth: { getSession: async () => ok({ session: { access_token: 'mock', user: { id: userId } } }) },
    rpc(name: string, args: Record<string, unknown>) {
      assert.equal(name, 'platform_admin_update_ai_settings');
      sent = args.p_feature_overrides;
      return { setHeader: () => ({ abortSignal: async () => ok({ ...decoded, featureOverrides: sent, version: 2 }) }) };
    },
  };
  const routed = { modelId: 'kimi' as const, tokenRouterModel: 'moon/kimi', channelOrder: ['tokenrouter' as const] };
  for (const override of [{ ...dirtyAgnes, channelOrder: [...dirtyAgnes.channelOrder] }, routed]) {
    const saved = await savePlatformAiSettings(client as never, userId, {
      ...decoded, expectedVersion: 1, featureOverrides: { [feature]: override },
    });
    assert.deepEqual(sent, { [feature]: override.modelId === 'agnes' ? expected : routed });
    assert.deepEqual(saved.featureOverrides, sent);
  }
});

test('FeatureRoutingSection renders the tweet card and feature-specific Gemini placeholders', async () => {
  const server = await createServer({
    configFile: false, appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { FeatureRoutingSection } = await server.ssrLoadModule('/src/components/platform-super-admin/FeatureRoutingSection.tsx') as
      typeof import('../src/components/platform-super-admin/FeatureRoutingSection.tsx');
    const draft = draftFromSettings(decodePlatformAiSettings(DEFAULT_PLATFORM_AI_SETTINGS));
    assert.equal(effectiveFeatureDraft(draft, feature).modelId, 'gemini');
    const html = renderToStaticMarkup(createElement(FeatureRoutingSection, {
      routing: { draft, saving: false, fieldErrors: {} } as Parameters<typeof FeatureRoutingSection>[0]['routing'],
    }));
    assert.ok(html.includes('AI 推文 / 品书识别填单'));
    assert.ok(html.includes('tweet-ai-autofill'));
    assert.ok(html.includes('placeholder="gemini-2.5-flash"'));
    assert.ok(html.includes('placeholder="google/gemini-2.5-flash"'));
  } finally {
    await server.close();
  }
});

test('a missing scoped match RPC never exposes a different hall through the legacy portal signature', async () => {
  const { response, matches } = request(parseBody, {
    portal: true,
    rpc(name, args) {
      if (name === contextRpc) return ok({ ...context, actorKind: 'customer_portal', portalLinkId,
        days: ['2026-12-30'], halls: [{ id: userId, name: '東1', day: '2026-12-30' }] });
      if (name === 'tweet_ai_match_booth') return 'p_portal_link_id' in args
        ? failure('PGRST202') : ok({ matched: true, hallId: 'outside', existingBoothName: 'private' });
    },
  });
  const result = await response;
  assert.equal(result.status, 200);
  assert.equal((await result.json()).boothMatch, null);
  assert.equal(matches.length, 1);
});

test('parse cache follows environment model changes even when platform settings inherit routing', async () => {
  const hashes = new Set<unknown>();
  for (const model of ['gemini-2.5-flash', 'gemini-2.5-flash-lite']) {
    const { response } = request(parseBody, {
      env: environment({ GEMINI_TWEET_AUTOFILL_MODEL: model }),
      rpc(name, args) {
        if (name === settingsRpc) return ok({ inheritsEnvironmentChannelOrder: true });
        if (name === 'tweet_ai_get_parse_cache') hashes.add(args.p_context_hash);
      },
    });
    assert.equal((await response).status, 200);
  }
  assert.equal(hashes.size, 2);
});

test('unknown override slots cannot pass their model names to the default Gemini slot', () => {
  const settings = settingsFor({ modelId: 'old-vendor', directModel: 'old-vision-v1', tokenRouterModel: 'old/vision-v1' });
  assert.deepEqual(resolvePlatformFeatureConfig(feature, env, settings).routes.map(r => r.model), defaultModels);
});
