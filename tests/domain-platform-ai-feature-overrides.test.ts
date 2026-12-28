import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import {
  extractGeminiContentText,
  normalizePlatformAiSettings,
  probeTweetAiChannelStatus,
  resolvePlatformFeatureConfig,
  type TweetAiProviderEnv,
} from '../supabase/functions/tweet-ai-autofill/providers.ts';
import { createSokubuyCopilotHandler } from '../supabase/functions/sokubuy-copilot/handler.ts';
import { createBoothCatalogFinderHandler } from '../supabase/functions/booth-catalog-finder/handler.ts';
import { createMapAiDraftHandler } from '../supabase/functions/map-ai-draft/handler.ts';
import {
  decodePlatformAiSettings,
  decodePlatformChannelStatusResponse,
  savePlatformAiSettings,
} from '../src/lib/platform-super-admin.ts';
import {
  draftFromSettings,
  draftSignature,
  effectiveDraftOrder,
  effectiveFeatureDraft,
} from '../src/components/platform-super-admin/model.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const RESV_ID = '44444444-4444-4444-8444-444444444444';

const makeEnv = (values: Record<string, string | undefined>): TweetAiProviderEnv => ({
  get: name => values[name],
});

const tinyPng = () => {
  const bytes = Buffer.alloc(64);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  return { mimeType: 'image/png' as const, dataBase64: bytes.toString('base64') };
};

test('resolvePlatformFeatureConfig & probeTweetAiChannelStatus apply per-feature overrides and enforce constraints without leaking keys', () => {
  const env = makeEnv({
    GEMINI_API_KEY: 'secret-gem-canary',
    OPENAI_API_KEY: 'secret-oai-canary',
    TOKENROUTER_API_KEY: 'secret-tr-canary',
  });
  const settings = normalizePlatformAiSettings({
    version: 3,
    enabledModels: ['gemini', 'openai', 'kimi'],
    defaultChannelOrder: ['direct', 'tokenrouter'],
    modelOverrides: {
      gemini: { directModel: 'gemini-3.5-flash' },
    },
    featureOverrides: {
      copilot: {
        modelId: 'openai',
        channelOrder: ['tokenrouter', 'direct'],
        directModel: 'gpt-4.1-mini',
        tokenRouterModel: 'openai/gpt-5.4-mini',
      },
      catalog_finder_vision: {
        modelId: 'kimi',
        tokenRouterModel: 'moonshotai/kimi-k2.5-fast',
      },
      catalog_finder_grounding: {
        modelId: 'openai', // must be stripped -> forced back to gemini
        tokenRouterModel: 'google/bad', // must be stripped
        directModel: 'gemini-2.5-flash-lite',
      },
      map_ai_draft: {
        directModel: 'gemini-2.5-pro',
      },
    },
  });

  const defaults = resolvePlatformFeatureConfig('copilot', env, { ...settings, featureOverrides: {} });
  assert.deepEqual(defaults.routes.map(r => r.model), ['gemini-2.5-flash', 'google/gemini-2.5-flash']);
  const copilot = resolvePlatformFeatureConfig('copilot', env, settings);
  assert.equal(copilot.modelId, 'openai');
  assert.equal(copilot.enabled, true);
  assert.deepEqual(copilot.routes.map(r => [r.channel, r.format, r.model]), [
    ['tokenrouter', 'openai_compat', 'openai/gpt-5.4-mini'],
    ['direct', 'openai_compat', 'gpt-4.1-mini'],
  ]);

  const vision = resolvePlatformFeatureConfig('catalog_finder_vision', env, settings);
  assert.equal(vision.modelId, 'kimi');
  assert.deepEqual(vision.routes.map(r => [r.channel, r.model]), [
    ['tokenrouter', 'moonshotai/kimi-k2.5-fast'],
  ]);

  const grounding = resolvePlatformFeatureConfig('catalog_finder_grounding', env, settings);
  assert.equal(grounding.modelId, 'gemini');
  assert.deepEqual(grounding.routes.map(r => [r.channel, r.model]), [
    ['direct', 'gemini-2.5-flash-lite'],
  ]);

  const mapAi = resolvePlatformFeatureConfig('map_ai_draft', env, settings);
  assert.equal(mapAi.modelId, 'gemini');
  assert.equal(mapAi.routes[0]?.model, 'gemini-2.5-pro');

  // Agnes + tokenrouter-only override must never yield empty routes / 503 trap
  const agnesEnv = makeEnv({ AGNES_API_KEY: 'secret-agnes-canary', TOKENROUTER_API_KEY: 'secret-tr-canary' });
  const agnesSettings = normalizePlatformAiSettings({
    version: 3,
    enabledModels: ['agnes'],
    defaultChannelOrder: ['tokenrouter'],
    featureOverrides: {
      copilot: { modelId: 'agnes', channelOrder: ['tokenrouter'], tokenRouterModel: 'agnes/bad' },
    },
  });
  assert.equal(agnesSettings.featureOverrides.copilot?.channelOrder, undefined);
  assert.equal(agnesSettings.featureOverrides.copilot?.tokenRouterModel, undefined);
  const agnesCopilot = resolvePlatformFeatureConfig('copilot', agnesEnv, agnesSettings);
  assert.deepEqual(agnesCopilot.effectiveChannelOrder, ['direct']);
  assert.equal(agnesCopilot.routes.length, 1);
  assert.equal(agnesCopilot.routes[0]?.channel, 'direct');

  // Multi-part Gemini JSON split mid-string must concatenate without inserting newlines
  const splitJson = extractGeminiContentText({
    candidates: [{
      content: {
        parts: [
          { thought: true, text: 'internal reasoning' },
          { text: '{"reply":"hel' },
          { text: 'lo","navActions":[]}' },
        ],
      },
    }],
  });
  assert.deepEqual(JSON.parse(splitJson), { reply: 'hello', navActions: [] });

  const status = probeTweetAiChannelStatus(env, settings);
  const serialized = JSON.stringify(status);
  assert.ok(!serialized.includes('secret-gem-canary'));
  assert.ok(!serialized.includes('secret-oai-canary'));
  assert.ok(!serialized.includes('secret-tr-canary'));
  assert.equal(status.features.length, 5);
  assert.equal(status.features.find(f => f.id === 'tweet_ai_autofill')?.effectiveDirectModel, 'gemini-2.5-flash');
  assert.equal(status.features.find(f => f.id === 'copilot')?.activeChannel, 'tokenrouter');
  assert.equal(status.features.find(f => f.id === 'catalog_finder_grounding')?.effectiveDirectModel, 'gemini-2.5-flash-lite');
});

test('sokubuy-copilot fixes 19:29 JST 502: omits bloated responseSchema, filters thought parts, falls back to backup route, and honors OpenAI feature override', async t => {
  const timeouts: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  // 1. Gemini route with thought part + direct HTTP 400 fallback -> tokenrouter succeeds cleanly
  const seenUrls: string[] = [];
  const seenBodies: Array<Record<string, unknown>> = [];
  const handleGemini = createSokubuyCopilotHandler({
    caller: () => ({
      auth: { getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }) },
      rpc: async () => ({ data: { events: [{ id: EVENT_ID, teamId: TEAM_ID, name: 'C109', status: 'active', canManage: true }], previewEvents: [] }, error: null }),
    }),
    service: {
      rpc: async name => {
        if (name === 'tweet_ai_get_platform_settings') {
          return { data: { version: 2, enabledModels: ['gemini'], defaultChannelOrder: ['direct', 'tokenrouter'] }, error: null };
        }
        if (name === 'tweet_ai_resolve_context') {
          return { data: { canUseAi: true, allowVision: true, allowedModels: ['gemini'] }, error: null };
        }
        if (name === 'tweet_ai_reserve_quota') return { data: { reservationId: RESV_ID }, error: null };
        if (name === 'tweet_ai_finalize_quota') return { data: { reservationId: RESV_ID, status: 'committed' }, error: null };
        return { data: {}, error: null };
      },
    },
    env: makeEnv({ GEMINI_API_KEY: 'gem-key', TOKENROUTER_API_KEY: 'tr-key' }),
    fetchImpl: async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seenUrls.push(url);
      seenBodies.push(JSON.parse(String(init?.body)));
      if (url.includes('generativelanguage.googleapis.com')) {
        // Simulate malformed non-JSON on direct channel -> must fall back to TokenRouter!
        return Response.json({ candidates: [{ content: { parts: [{ text: 'not valid json at all' }] } }] });
      }
      // TokenRouter returns a thought part BEFORE the JSON answer -> thought part must be stripped!
      return Response.json({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: 'Let me think carefully about how to greet the user...' },
              { text: JSON.stringify({ reply: '你好！有什么可以帮你？', navActions: [] }) },
            ],
          },
        }],
      });
    },
  });

  const res1 = await handleGemini(new Request('https://example.test/copilot', {
    method: 'POST',
    headers: { authorization: 'Bearer tok' },
    body: JSON.stringify({ message: '你好', activeTeamId: TEAM_ID, activeEventId: EVENT_ID }),
  }));
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.equal(body1.reply, '你好！有什么可以帮你？');
  assert.deepEqual(timeouts, [52_000, 10_000, 14_000]);
  assert.equal(seenUrls.length, 2, 'must fall back to tokenrouter when primary returns unparseable output');
  assert.equal((seenBodies[0]?.generationConfig as Record<string, unknown>)?.responseSchema, undefined, 'must not send bloated responseSchema FSM to Gemini');

  // 2. Super Admin overrides copilot to openai + custom model -> calls /chat/completions and bills p_model_id='openai'
  const billedModels: string[] = [];
  let openaiUrl = '';
  let openaiBody: Record<string, unknown> = {};
  const handleOpenAi = createSokubuyCopilotHandler({
    caller: () => ({
      auth: { getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }) },
      rpc: async () => ({ data: { events: [{ id: EVENT_ID, teamId: TEAM_ID, name: 'C109', status: 'active', canManage: true }], previewEvents: [] }, error: null }),
    }),
    service: {
      rpc: async (name, params) => {
        if (name === 'tweet_ai_get_platform_settings') {
          return {
            data: {
              version: 2,
              enabledModels: ['gemini', 'openai'],
              defaultChannelOrder: ['direct', 'tokenrouter'],
              featureOverrides: { copilot: { modelId: 'openai', channelOrder: ['tokenrouter'], tokenRouterModel: 'openai/gpt-5.4-mini' } },
            },
            error: null,
          };
        }
        if (name === 'tweet_ai_resolve_context') {
          return { data: { canUseAi: true, allowVision: true, allowedModels: ['gemini', 'openai'] }, error: null };
        }
        if (name === 'tweet_ai_reserve_quota') {
          billedModels.push(String(params?.p_model_id));
          return { data: { reservationId: RESV_ID }, error: null };
        }
        if (name === 'tweet_ai_finalize_quota') return { data: { reservationId: RESV_ID, status: 'committed' }, error: null };
        return { data: {}, error: null };
      },
    },
    env: makeEnv({ TOKENROUTER_API_KEY: 'tr-key' }),
    fetchImpl: async (input, init) => {
      openaiUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      openaiBody = JSON.parse(String(init?.body));
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ reply: 'OpenAI Copilot 回复', navActions: [] }) } }],
      });
    },
  });

  const res2 = await handleOpenAi(new Request('https://example.test/copilot', {
    method: 'POST',
    headers: { authorization: 'Bearer tok' },
    body: JSON.stringify({ message: '你好', activeTeamId: TEAM_ID, activeEventId: EVENT_ID }),
  }));
  assert.equal(res2.status, 200);
  assert.equal((await res2.json()).reply, 'OpenAI Copilot 回复');
  assert.ok(openaiUrl.startsWith('https://api.tokenrouter.com/v1/chat/completions'));
  assert.equal(openaiBody.model, 'openai/gpt-5.4-mini');
  assert.equal(openaiBody.max_completion_tokens, 8192);
  assert.deepEqual(billedModels, ['openai']);
});

test('booth-catalog-finder honors independent vision (OpenAI) and grounding (Gemini custom directModel) overrides and strips thought parts', async () => {
  const seenVisionUrls: string[] = [];
  const seenGroundingUrls: string[] = [];
  const billedModels: string[] = [];
  const pngBytes = Buffer.from(tinyPng().dataBase64, 'base64');

  const handle = createBoothCatalogFinderHandler({
    caller: () => ({
      auth: { getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }) },
      rpc: async () => ({ data: { canWriteTasks: true, eventName: 'C109', searchKeywords: 'C109' }, error: null }),
    }),
    service: {
      rpc: async (name, params) => {
        if (name === 'tweet_ai_get_platform_settings') {
          return {
            data: {
              version: 2,
              enabledModels: ['gemini', 'openai'],
              defaultChannelOrder: ['direct', 'tokenrouter'],
              featureOverrides: {
                catalog_finder_vision: { modelId: 'openai', directModel: 'gpt-4.1-mini' },
                catalog_finder_grounding: { directModel: 'gemini-2.5-flash-lite' },
              },
            },
            error: null,
          };
        }
        if (name === 'tweet_ai_resolve_context') {
          return { data: { canUseAi: true, allowVision: true, allowedModels: ['gemini', 'openai'] }, error: null };
        }
        if (name === 'tweet_ai_reserve_quota') {
          billedModels.push(String(params?.p_model_id));
          return { data: { reservationId: RESV_ID }, error: null };
        }
        if (name === 'tweet_ai_finalize_quota') return { data: { reservationId: RESV_ID, status: 'committed' }, error: null };
        return { data: {}, error: null };
      },
    },
    env: makeEnv({ GEMINI_API_KEY: 'gem-key', OPENAI_API_KEY: 'oai-key' }),
    resolveDns: async () => ['93.184.216.34'],
    fetchImpl: async input => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('generativelanguage.googleapis.com')) {
        seenGroundingUrls.push(url);
        return Response.json({
          candidates: [{ content: { parts: [{ text: 'https://x.com/circle/status/1234567890' }] } }],
        });
      }
      if (url.includes('api.fxtwitter.com')) {
        return Response.json({
          code: 200,
          tweet: {
            url: 'https://x.com/circle/status/1234567890',
            text: 'C109 A-01a お品書き',
            author: { screen_name: 'circle' },
            media: { photos: [{ url: 'https://pbs.twimg.com/media/cat.png' }] },
          },
        });
      }
      if (url.includes('pbs.twimg.com')) {
        return new Response(pngBytes, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes('api.openai.com/v1/chat/completions')) {
        seenVisionUrls.push(url);
        return Response.json({
          choices: [{
            message: {
              content: JSON.stringify({
                confidence: 'high',
                reason: '已核实 A-01a',
                selectedIndices: [0],
                detectedEventLabel: 'C109',
                editionMismatch: false,
                boothCodeVerified: true,
                circleVerified: true,
              }),
            },
          }],
        });
      }
      return new Response(null, { status: 404 });
    },
  });

  const res = await handle(new Request('https://example.test/finder', {
    method: 'POST',
    headers: { authorization: 'Bearer tok' },
    body: JSON.stringify({ teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-01a', boothName: '月光社' }),
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.confidence, 'high');
  assert.equal(body.boothCodeVerified, true);
  assert.ok(seenGroundingUrls.some(u => u.includes('/models/gemini-2.5-flash-lite:generateContent')));
  assert.equal(seenVisionUrls.length, 1);
  assert.deepEqual(billedModels, ['openai']);

  // Grounding MUST NOT call Gemini when Gemini is disabled at platform level or team policy level
  for (const disableMode of ['platform', 'team'] as const) {
    let groundingCalled = false;
    const restrictedHandle = createBoothCatalogFinderHandler({
      caller: () => ({
        auth: { getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }) },
        rpc: async () => ({ data: { canWriteTasks: true, eventName: 'C109', searchKeywords: 'C109' }, error: null }),
      }),
      service: {
        rpc: async name => {
          if (name === 'tweet_ai_get_platform_settings') {
            return {
              data: {
                version: 2,
                enabledModels: disableMode === 'platform' ? ['openai'] : ['gemini', 'openai'],
                defaultChannelOrder: ['direct'],
                featureOverrides: { catalog_finder_vision: { modelId: 'openai', directModel: 'gpt-4.1-mini' } },
              },
              error: null,
            };
          }
          if (name === 'tweet_ai_resolve_context') {
            return {
              data: {
                canUseAi: true,
                allowVision: true,
                allowedModels: disableMode === 'team' ? ['openai'] : ['gemini', 'openai'],
              },
              error: null,
            };
          }
          return { data: {}, error: null };
        },
      },
      env: makeEnv({ GEMINI_API_KEY: 'gem-key', OPENAI_API_KEY: 'oai-key' }),
      fetchImpl: async input => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('generativelanguage.googleapis.com')) groundingCalled = true;
        return new Response(null, { status: 404 });
      },
    });
    const blockedRes = await restrictedHandle(new Request('https://example.test/finder', {
      method: 'POST',
      headers: { authorization: 'Bearer tok' },
      body: JSON.stringify({ teamId: TEAM_ID, eventId: EVENT_ID, boothCode: 'A-01a', boothName: '月光社' }),
    }));
    assert.equal(blockedRes.status, 503, `grounding must be disabled when Gemini is disabled by ${disableMode}`);
    assert.equal(groundingCalled, false, `must not hit Gemini API when Gemini is disabled by ${disableMode}`);
  }
});

test('map-ai-draft honors featureOverrides.map_ai_draft, attaches thinkingConfig, normalizes TokenRouter /v1 -> /v1beta, and skips Gemini thought parts', async () => {
  let calledUrl = '';
  let sentBody: Record<string, unknown> = {};
  const handle = createMapAiDraftHandler({
    caller: () => ({
      auth: { getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }) },
      rpc: async () => ({ data: { canEditTemplates: true }, error: null }),
    }),
    service: {
      rpc: async name => {
        if (name === 'tweet_ai_get_platform_settings') {
          return {
            data: {
              version: 2,
              enabledModels: ['gemini'],
              defaultChannelOrder: ['direct'],
              featureOverrides: {
                map_ai_draft: {
                  channelOrder: ['tokenrouter'],
                  tokenRouterModel: 'google/gemini-2.5-pro',
                },
              },
            },
            error: null,
          };
        }
        if (name === 'tweet_ai_resolve_context') return { data: { canUseAi: true, allowVision: true, allowedModels: ['gemini'] }, error: null };
        if (name === 'tweet_ai_reserve_quota') return { data: { reservationId: RESV_ID }, error: null };
        if (name === 'tweet_ai_finalize_quota') return { data: { reservationId: RESV_ID, status: 'committed' }, error: null };
        return { data: {}, error: null };
      },
    },
    env: makeEnv({
      TOKENROUTER_API_KEY: 'tr-key',
      TOKENROUTER_BASE_URL: 'https://api.tokenrouter.com/v1',
    }),
    fetchImpl: async (input, init) => {
      calledUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      sentBody = JSON.parse(String(init?.body));
      return Response.json({
        candidates: [{
          content: {
            parts: [
              { thought: true, text: 'Analyzing candidate I001...' },
              { text: '{"blocks":[{"id":"I001","pref' },
              { text: 'ix":"A","startNumber":1,"split":"double","confidence":"high"}]}' },
            ],
          },
        }],
      });
    },
  });

  const res = await handle(new Request('https://example.test/map-ai', {
    method: 'POST',
    headers: { authorization: 'Bearer tok' },
    body: JSON.stringify({
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      overviewImage: tinyPng(),
      crops: [],
      candidates: [{ id: 'I001', kind: 'island', cols: 2, rows: 10 }],
    }),
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.labels[0]?.prefix, 'A');
  assert.equal(calledUrl, 'https://api.tokenrouter.com/v1beta/models/google/gemini-2.5-pro:generateContent');
  const genCfg = sentBody.generationConfig as Record<string, unknown>;
  assert.deepEqual(genCfg.thinkingConfig, { thinkingBudget: 1024 });
  assert.ok(Number(genCfg.maxOutputTokens) >= 8192);
});

test('frontend platform-super-admin decoders, save RPC, CSS discipline, and FeatureRoutingSection SSR render cleanly', async () => {
  const decoded = decodePlatformAiSettings({
    modelOrder: ['agnes', 'gemini', 'openai', 'kimi'],
    enabledModels: ['gemini', 'openai'],
    defaultChannelOrder: ['direct', 'tokenrouter'],
    channelOrderByModel: {},
    modelOverrides: {},
    featureOverrides: {
      copilot: { modelId: 'openai', tokenRouterModel: 'openai/gpt-5.4-mini' },
      catalog_finder_grounding: { directModel: 'gemini-2.5-flash-lite' },
    },
    version: 2,
    updatedAt: null,
    updatedBy: null,
  });
  assert.equal(decoded.featureOverrides.copilot?.modelId, 'openai');
  assert.equal(decoded.featureOverrides.catalog_finder_grounding?.directModel, 'gemini-2.5-flash-lite');

  const statusDecoded = decodePlatformChannelStatusResponse({
    status: 'ok',
    tokenRouterKeyConfigured: true,
    slots: [{
      id: 'gemini', label: 'Gemini Flash', supportsVision: true, enabled: true,
      effectiveChannelOrder: ['direct'], activeChannel: 'direct',
      direct: { supported: true, keyConfigured: true, routeValid: true, effectiveModel: 'gemini-3.5-flash', defaultModel: 'gemini-3.5-flash' },
      tokenrouter: { supported: true, keyConfigured: true, routeValid: true, effectiveModel: 'google/gemini-3.5-flash', defaultModel: 'google/gemini-3.5-flash' },
    }],
    features: [{
      id: 'copilot', modelId: 'openai', enabled: true, effectiveChannelOrder: ['tokenrouter'],
      activeChannel: 'tokenrouter', effectiveDirectModel: 'gpt-4.1-mini',
      effectiveTokenRouterModel: 'openai/gpt-5.4-mini', overridden: true,
    }],
  });
  assert.equal(statusDecoded.features?.[0]?.activeChannel, 'tokenrouter');

  let sentArgs: Record<string, unknown> | undefined;
  const mockClient = {
    auth: { async getSession() { return { data: { session: { access_token: 'jwt', user: { id: USER_ID, is_anonymous: false } } }, error: null }; } },
    rpc(_fn: string, args?: Record<string, unknown>) {
      sentArgs = args;
      const run = async () => ({ data: { ...decoded, version: 3 }, error: null });
      const b = { setHeader() { return b; }, abortSignal() { return run(); }, then(r: (v: unknown) => unknown, e?: (x: unknown) => unknown) { return run().then(r, e); } };
      return b;
    },
  };
  await savePlatformAiSettings(mockClient as never, USER_ID, {
    expectedVersion: 2,
    modelOrder: decoded.modelOrder,
    enabledModels: decoded.enabledModels,
    defaultChannelOrder: ['tokenrouter'],
    channelOrderByModel: {},
    modelOverrides: {},
    featureOverrides: {
      ...decoded.featureOverrides,
      catalog_finder_grounding: { channelOrder: ['direct'], directModel: 'gemini-2.5-flash-lite' },
      catalog_finder_vision: { modelId: 'agnes', channelOrder: ['tokenrouter'], tokenRouterModel: 'agnes/bad' },
    },
  });
  assert.deepEqual(sentArgs?.p_feature_overrides, {
    ...decoded.featureOverrides,
    catalog_finder_grounding: { channelOrder: ['direct'], directModel: 'gemini-2.5-flash-lite' },
    catalog_finder_vision: { modelId: 'agnes' },
  });

  const css = fs.readFileSync(path.join(ROOT, 'src/components/platform-super-admin/feature-routing.css'), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i);
  assert.doesNotMatch(css, /\b(?:rgb|rgba|hsl|hsla)\s*\(/i);
  assert.doesNotMatch(css, /!important/);
  assert.doesNotMatch(css, /var\(--ui-border\)/);

  const draft = draftFromSettings(decoded);
  assert.equal(effectiveFeatureDraft(draft, 'copilot').hasOverride, true);
  assert.equal(effectiveFeatureDraft(draft, 'map_ai_draft').hasOverride, false);
  // Preserved direct-only override on grounding stays active even when global Gemini order is TokenRouter-only
  const groundingDirectDraft = {
    ...draft,
    defaultChannelOrder: ['tokenrouter' as const],
    featureOverrides: {
      ...draft.featureOverrides,
      catalog_finder_grounding: { modelId: 'inherit' as const, channelOrder: ['direct' as const], direct: '', tokenRouter: '' },
    },
  };
  assert.deepEqual(effectiveFeatureDraft(groundingDirectDraft, 'catalog_finder_grounding').effectiveOrder, ['direct']);
  assert.equal(effectiveFeatureDraft(groundingDirectDraft, 'catalog_finder_grounding').hasOverride, true);
  assert.notEqual(
    draftSignature(groundingDirectDraft),
    draftSignature({
      ...groundingDirectDraft,
      featureOverrides: {
        ...groundingDirectDraft.featureOverrides,
        catalog_finder_grounding: { modelId: 'inherit' as const, channelOrder: null, direct: '', tokenRouter: '' },
      },
    }),
  );
  // Agnes always resolves to ['direct'] even when defaultChannelOrder is ['tokenrouter']
  const trOnlyDraft = { ...draft, defaultChannelOrder: ['tokenrouter' as const] };
  assert.deepEqual(effectiveDraftOrder(trOnlyDraft, 'agnes'), ['direct']);
  // draftSignature ignores hidden tokenRouter strings / incompatible channelOrder on agnes
  const agnesA = {
    ...draft,
    featureOverrides: {
      ...draft.featureOverrides,
      copilot: { modelId: 'agnes' as const, channelOrder: ['tokenrouter' as const], direct: '', tokenRouter: 'hidden/tr' },
    },
  };
  const agnesB = {
    ...draft,
    featureOverrides: {
      ...draft.featureOverrides,
      copilot: { modelId: 'agnes' as const, channelOrder: null, direct: '', tokenRouter: '' },
    },
  };
  assert.equal(draftSignature(agnesA), draftSignature(agnesB));

  const server = await createServer({
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const mod = await server.ssrLoadModule('/src/components/platform-super-admin/FeatureRoutingSection.tsx') as typeof import('../src/components/platform-super-admin/FeatureRoutingSection.tsx');
    const noop = () => {};
    const disabledLiveStatus = {
      ...statusDecoded,
      features: [
        ...(statusDecoded.features ?? []),
        {
          id: 'catalog_finder_vision' as const,
          modelId: 'gemini' as const,
          enabled: false,
          effectiveChannelOrder: ['direct' as const],
          activeChannel: 'direct' as const,
          effectiveDirectModel: 'gemini-3.5-flash',
          effectiveTokenRouterModel: null,
          overridden: false,
        },
      ],
    };
    const html = renderToStaticMarkup(createElement(mod.FeatureRoutingSection, {
      routing: {
        remote: decoded, base: decoded, draft, dirty: false, remoteAhead: false,
        loadState: 'ready', loadError: null, probe: { available: true, ...disabledLiveStatus },
        probeLoading: false, saving: false, saveError: null, conflict: false, notice: null, fieldErrors: {},
        moveModel: noop, toggleEnabled: noop, setDefaultOrder: noop, setChannelOverride: noop,
        setOverride: noop, validateField: noop, setFeatureModel: noop, setFeatureChannelOrder: noop,
        setFeatureOverride: noop, validateFeatureField: noop, clearFeatureOverride: noop,
        resetDraft: noop, adoptRemote: noop, save: async () => {}, refresh: noop, reloadLatest: noop,
        refreshProbe: async () => {},
      },
    }));
    assert.match(html, /按功能指定模型与通道/);
    assert.match(html, /AI 助手（Copilot）/);
    assert.match(html, /AI 批量找图 · 视觉核验/);
    assert.match(html, /AI 批量找图 · Google 搜索 Grounding/);
    assert.match(html, /AI 地图识别/);
    assert.match(html, /已单独配置/);
    assert.match(html, /恢复继承/);
    assert.match(html, /实时状态 · 基础槽位已停用/);
    assert.match(html, /<label class="psa-field__label" for="/);
    assert.doesNotMatch(html, /<label class="psa-field"/);
  } finally {
    await server.close();
  }
});
