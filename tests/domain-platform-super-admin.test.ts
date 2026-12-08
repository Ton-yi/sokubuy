import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_PLATFORM_AI_SETTINGS,
  callTweetAiProvider,
  getConfiguredTweetAiProviders,
  normalizePlatformAiSettings,
  probeTweetAiChannelStatus,
  resolveEffectivePlatformChannelOrder,
  resolveTweetAiProviderRoutes,
  type PlatformAiSettings,
  type TweetAiProviderEnv,
} from '../supabase/functions/tweet-ai-autofill/providers.ts';

type EdgeHandlerFactory = (deps: {
  service: SupabaseClient | null;
  caller: (jwt: string) => SupabaseClient;
  env?: TweetAiProviderEnv;
  fetchImpl?: typeof fetch;
}) => (request: Request) => Promise<Response>;

const edgeMod = await import(new URL('../supabase/functions/tweet-ai-autofill/index.ts', import.meta.url).href) as {
  createTweetAiAutofillHandler: EdgeHandlerFactory;
};
const { createTweetAiAutofillHandler } = edgeMod;
import {
  PLATFORM_AI_MODELS,
  PlatformSuperAdminError,
  checkPlatformSuperAdmin,
  decodePlatformAiSettings,
  decodePlatformChannelStatusResponse,
  decodePlatformTeamAiQuotaItem,
  decodePlatformTeamAiQuotaPage,
  fetchPlatformAiChannelStatus,
  isPlatformSuperAdminConflictError,
  listPlatformTeamAiQuotas,
  loadPlatformAiSettings,
  savePlatformAiSettings,
  savePlatformTeamAiQuota,
  validatePlatformModelOverrideInput,
} from '../src/lib/platform-super-admin.ts';

const USER_ID = '33333333-3333-4333-8333-333333333333';
const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const ORIGIN = 'https://verify.example.test';

function makeEnv(values: Record<string, string | undefined>): TweetAiProviderEnv {
  return { get: (name: string) => values[name] };
}

function makeMockClient(options: {
  rpcImpl?: (name: string, args?: Record<string, unknown>) => { data: unknown; error: { code?: string; message?: string } | null };
  sessionUserId?: string;
  accessToken?: string;
} = {}): { client: SupabaseClient; rpcCalls: Array<{ name: string; args?: Record<string, unknown>; authHeader: string | null }> } {
  const rpcCalls: Array<{ name: string; args?: Record<string, unknown>; authHeader: string | null }> = [];
  const client = {
    supabaseUrl: ORIGIN,
    functionsUrl: `${ORIGIN}/functions/v1`,
    supabaseKey: 'pub-test-key',
    auth: {
      async getSession() {
        return {
          data: {
            session: {
              access_token: options.accessToken ?? 'jwt-super-admin-token',
              user: { id: options.sessionUserId ?? USER_ID, is_anonymous: false },
            },
          },
          error: null,
        };
      },
    },
    rpc(name: string, args?: Record<string, unknown>) {
      let authHeader: string | null = null;
      const run = () => {
        rpcCalls.push({ name, args, authHeader });
        const reply = options.rpcImpl ? options.rpcImpl(name, args) : { data: null, error: null };
        return Promise.resolve(reply);
      };
      const builder = {
        setHeader(header: string, value: string) {
          if (header.toLowerCase() === 'authorization') authHeader = value;
          return builder;
        },
        abortSignal() {
          return run();
        },
        then(onFulfilled: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) {
          return run().then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;
  return { client, rpcCalls };
}

test('normalizePlatformAiSettings fills missing slots, preserves empty enabledModels, and strips invalid overrides', () => {
  assert.deepEqual(DEFAULT_PLATFORM_AI_SETTINGS.modelOrder, ['agnes', 'gemini', 'openai', 'kimi']);
  assert.deepEqual(DEFAULT_PLATFORM_AI_SETTINGS.enabledModels, ['agnes', 'gemini', 'openai', 'kimi']);
  assert.deepEqual(DEFAULT_PLATFORM_AI_SETTINGS.defaultChannelOrder, ['direct', 'tokenrouter']);

  const fromNull = normalizePlatformAiSettings(null);
  assert.deepEqual(fromNull.modelOrder, ['agnes', 'gemini', 'openai', 'kimi']);
  assert.deepEqual(fromNull.enabledModels, ['agnes', 'gemini', 'openai', 'kimi']);
  assert.deepEqual(fromNull.defaultChannelOrder, ['direct', 'tokenrouter']);

  const normalized = normalizePlatformAiSettings({
    modelOrder: ['kimi', 'gemini', 'kimi', 'bogus'],
    enabledModels: ['agnes', 'kimi', 'bad'],
    defaultChannelOrder: ['tokenrouter', 'direct', 'direct'],
    channelOrderByModel: {
      openai: ['direct'],
      gemini: ['bad'],
      unknown: ['tokenrouter'],
    },
    modelOverrides: {
      gemini: { directModel: ' gemini-3.5-flash ', tokenRouterModel: '../traversal' },
      openai: { directModel: 'gpt-4.1-mini', tokenRouterModel: 'openai/gpt-5.4-mini' },
      agnes: { directModel: '' },
    },
    version: 4,
    updatedAt: '2026-12-09T01:00:00Z',
  });
  assert.deepEqual(normalized.modelOrder, ['kimi', 'gemini', 'agnes', 'openai']);
  // enabledModels sorted to match modelOrder
  assert.deepEqual(normalized.enabledModels, ['kimi', 'agnes']);
  assert.deepEqual(normalized.defaultChannelOrder, ['tokenrouter', 'direct']);
  assert.deepEqual(normalized.channelOrderByModel, { openai: ['direct'] });
  assert.deepEqual(normalized.modelOverrides, {
    gemini: { directModel: 'gemini-3.5-flash' },
    openai: { directModel: 'gpt-4.1-mini', tokenRouterModel: 'openai/gpt-5.4-mini' },
  });
  assert.equal(normalized.version, 4);

  // Explicit empty enabledModels must NOT fall back to all models
  const allOff = normalizePlatformAiSettings({ enabledModels: [] });
  assert.deepEqual(allOff.enabledModels, []);
});

test('resolveEffectivePlatformChannelOrder respects explicit override > platform per-slot > platform default, and keeps env fallback when settings absent', () => {
  const env = makeEnv({
    OPENAI_PROVIDER_ORDER: 'tokenrouter,direct',
    TWEET_AI_PROVIDER_ORDER: 'direct',
  });

  // Backwards-compatible env behavior when settings omitted
  assert.deepEqual(resolveEffectivePlatformChannelOrder('openai', env), ['tokenrouter', 'direct']);
  assert.deepEqual(resolveEffectivePlatformChannelOrder('gemini', env, null), ['direct']);

  const settings: PlatformAiSettings = normalizePlatformAiSettings({
    defaultChannelOrder: ['tokenrouter', 'direct'],
    channelOrderByModel: {
      openai: ['direct'],
      kimi: ['tokenrouter'],
    },
  });

  assert.deepEqual(resolveEffectivePlatformChannelOrder('openai', env, settings), ['direct']);
  assert.deepEqual(resolveEffectivePlatformChannelOrder('kimi', env, settings), ['tokenrouter']);
  assert.deepEqual(resolveEffectivePlatformChannelOrder('gemini', env, settings), ['tokenrouter', 'direct']);
  assert.deepEqual(resolveEffectivePlatformChannelOrder('gemini', env, settings, ['direct']), ['direct']);
});

test('installing governance preserves the configured upstream until a platform administrator saves routing', () => {
  const env = makeEnv({
    OPENAI_PROVIDER_ORDER: 'tokenrouter',
    OPENAI_API_KEY: 'fixture-direct',
    TOKENROUTER_API_KEY: 'fixture-router',
    AGNES_API_KEY: 'fixture-single-channel',
  });
  const initial = normalizePlatformAiSettings({
    version: 1, defaultChannelOrder: ['direct', 'tokenrouter'], inheritsEnvironmentChannelOrder: true,
  });
  const saved = normalizePlatformAiSettings({
    version: 2, defaultChannelOrder: ['direct', 'tokenrouter'], inheritsEnvironmentChannelOrder: false,
  });
  const order = (settings: PlatformAiSettings) =>
    resolveTweetAiProviderRoutes('openai', env, { platformSettings: settings }).map(route => route.channel);
  assert.deepEqual(order(initial), ['tokenrouter']);
  assert.deepEqual(order(saved), ['direct', 'tokenrouter']);

  const routerOnly = normalizePlatformAiSettings({ version: 3, defaultChannelOrder: ['tokenrouter'] });
  assert.deepEqual(resolveTweetAiProviderRoutes('agnes', env, { platformSettings: routerOnly }).map(route => route.channel), ['direct']);
  assert.deepEqual(probeTweetAiChannelStatus(env, routerOnly).slots.find(slot => slot.id === 'agnes')?.effectiveChannelOrder, ['direct']);
});

test('resolveTweetAiProviderRoutes, getConfiguredTweetAiProviders, and callTweetAiProvider apply platformSettings routing & model overrides', async () => {
  const env = makeEnv({
    AGNES_API_KEY: 'agnes-direct-key',
    GEMINI_API_KEY: 'gemini-direct-key',
    OPENAI_API_KEY: 'openai-direct-key',
    TOKENROUTER_API_KEY: 'tr-shared-key',
  });

  const settings = normalizePlatformAiSettings({
    modelOrder: ['kimi', 'openai', 'gemini', 'agnes'],
    enabledModels: ['kimi', 'openai', 'gemini'],
    defaultChannelOrder: ['tokenrouter', 'direct'],
    channelOrderByModel: {
      openai: ['direct'],
    },
    modelOverrides: {
      gemini: {
        directModel: 'gemini-3.5-flash-preview',
        tokenRouterModel: 'google/gemini-3.5-flash-lite',
      },
      openai: {
        directModel: 'gpt-4.1-mini-custom',
      },
      kimi: {
        tokenRouterModel: 'moonshotai/kimi-k2.5-turbo',
      },
    },
  });

  // Configured providers follow modelOrder and exclude globally disabled agnes
  const configured = getConfiguredTweetAiProviders(env, { platformSettings: settings });
  assert.deepEqual(configured.map(p => p.id), ['kimi', 'openai', 'gemini']);

  // Gemini uses tokenrouter first with overridden tokenRouterModel, then direct with overridden directModel
  const gemRoutes = resolveTweetAiProviderRoutes('gemini', env, { platformSettings: settings });
  assert.deepEqual(gemRoutes.map(r => r.channel), ['tokenrouter', 'direct']);
  assert.equal(gemRoutes[0].model, 'google/gemini-3.5-flash-lite');
  assert.equal(gemRoutes[1].model, 'gemini-3.5-flash-preview');

  // OpenAI per-slot override restricts to direct only with custom directModel
  const openaiRoutes = resolveTweetAiProviderRoutes('openai', env, { platformSettings: settings });
  assert.deepEqual(openaiRoutes.map(r => r.channel), ['direct']);
  assert.equal(openaiRoutes[0].model, 'gpt-4.1-mini-custom');

  // callTweetAiProvider rejects globally disabled model
  await assert.rejects(
    callTweetAiProvider({
      modelId: 'agnes',
      env,
      platformSettings: settings,
      manualText: '新刊 1000円',
      fetchImpl: async () => {
        throw new Error('should not call fetch for disabled model');
      },
    }),
    /disabled/i,
  );

  // callTweetAiProvider sends request to overridden TokenRouter Kimi model
  const seen: Array<{ url: string; model: string }> = [];
  const draft = await callTweetAiProvider({
    modelId: 'kimi',
    env,
    platformSettings: settings,
    manualText: '新刊 1000円',
    fetchImpl: async (url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      seen.push({ url: String(url), model: body.model });
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              eventDay: null,
              hallId: null,
              hallName: null,
              boothCode: 'A01',
              circleName: 'Override Circle',
              boothNotice: null,
              products: [{ name: '新刊', referenceUnitPriceMinor: 1000, purchaseLimitText: null, selected: true, quantity: 1, cropBox: null }],
            }),
          },
        }],
      });
    },
  });
  assert.equal(draft.circleName, 'Override Circle');
  assert.deepEqual(seen, [{ url: 'https://api.tokenrouter.com/v1/chat/completions', model: 'moonshotai/kimi-k2.5-turbo' }]);
});

test('probeTweetAiChannelStatus reports safe readiness booleans and NEVER leaks API keys or secrets', () => {
  const secretAgnes = 'sk-live-CANARY-AGNES-KEY-7777';
  const secretGemini = 'AIzaSyCANARY-GEMINI-KEY-8888';
  const secretOpenAi = 'sk-proj-CANARY-OPENAI-KEY-9999';
  const secretKimi = 'sk-kimi-CANARY-KIMI-KEY-6666';
  const secretRouter = 'tr-live-CANARY-TOKENROUTER-5555';
  const badUrlSecret = 'https://admin:SUPERSECRET_PASS@evil.example/v1';

  const env = makeEnv({
    AGNES_API_KEY: secretAgnes,
    GEMINI_API_KEY: secretGemini,
    OPENAI_API_KEY: secretOpenAi,
    OPENAI_BASE_URL: badUrlSecret,
    KIMI_API_KEY: '',
    TOKENROUTER_API_KEY: secretRouter,
  });

  const settings = normalizePlatformAiSettings({
    modelOrder: ['gemini', 'kimi', 'openai', 'agnes'],
    enabledModels: ['gemini', 'kimi', 'openai'],
    defaultChannelOrder: ['tokenrouter', 'direct'],
    modelOverrides: {
      gemini: { tokenRouterModel: 'google/gemini-3.5-flash-pro' },
    },
  });

  const status = probeTweetAiChannelStatus(env, settings);
  assert.equal(status.tokenRouterKeyConfigured, true);
  assert.deepEqual(status.slots.map(s => s.id), ['gemini', 'kimi', 'openai', 'agnes']);

  const [gemini, kimi, openai, agnes] = status.slots;
  assert.equal(gemini.enabled, true);
  assert.equal(gemini.activeChannel, 'tokenrouter');
  assert.equal(gemini.direct.keyConfigured, true);
  assert.equal(gemini.direct.routeValid, true);
  assert.equal(gemini.tokenrouter.supported, true);
  assert.equal(gemini.tokenrouter.keyConfigured, true);
  assert.equal(gemini.tokenrouter.routeValid, true);
  assert.equal(gemini.tokenrouter.effectiveModel, 'google/gemini-3.5-flash-pro');

  assert.equal(kimi.direct.keyConfigured, false);
  assert.equal(kimi.direct.routeValid, false);
  assert.equal(kimi.tokenrouter.routeValid, true);
  assert.equal(kimi.activeChannel, 'tokenrouter');

  // OpenAI direct URL has embedded credentials -> routeValid must be false while TokenRouter stays valid!
  assert.equal(openai.direct.keyConfigured, true);
  assert.equal(openai.direct.routeValid, false);
  assert.equal(openai.tokenrouter.routeValid, true);
  assert.equal(openai.activeChannel, 'tokenrouter');

  assert.equal(agnes.enabled, false);
  assert.equal(agnes.direct.routeValid, true);
  assert.equal(agnes.tokenrouter.supported, false);
  assert.equal(agnes.tokenrouter.routeValid, false);
  assert.equal(agnes.activeChannel, 'direct');

  // Strict zero-secret-leak assertion
  const serialized = JSON.stringify(status);
  for (const leak of [
    secretAgnes, secretGemini, secretOpenAi, secretKimi, secretRouter, badUrlSecret,
    'CANARY', 'SUPERSECRET', 'sk-live', 'AIzaSy', 'sk-proj', 'tr-live',
  ]) {
    assert.equal(serialized.includes(leak), false, `Channel status output must never contain secret fragment: ${leak}`);
  }
});

test('frontend platform-super-admin decoders validate strictly and reject malformed payloads', () => {
  assert.deepEqual([...PLATFORM_AI_MODELS], ['agnes', 'gemini', 'openai', 'kimi']);

  const settings = decodePlatformAiSettings({
    modelOrder: ['gemini', 'agnes', 'openai', 'kimi'],
    enabledModels: ['gemini', 'openai'],
    defaultChannelOrder: ['tokenrouter', 'direct'],
    channelOrderByModel: { openai: ['direct'] },
    modelOverrides: { gemini: { directModel: 'gemini-3.5-flash' } },
    version: 3,
    updatedAt: '2026-12-09T01:00:00Z',
    updatedBy: USER_ID,
  });
  assert.equal(settings.version, 3);
  assert.deepEqual(settings.modelOrder, ['gemini', 'agnes', 'openai', 'kimi']);
  assert.deepEqual(settings.enabledModels, ['gemini', 'openai']);
  assert.throws(() => decodePlatformAiSettings({ version: 0 }));
  assert.throws(() => decodePlatformAiSettings({ modelOrder: ['agnes'], enabledModels: [], defaultChannelOrder: ['direct'], version: 1 }));

  const item = decodePlatformTeamAiQuotaItem({
    teamId: TEAM_ID,
    teamName: 'C109 跑摊组',
    createdAt: '2026-12-01T00:00:00Z',
    memberCount: 5,
    eventCount: 2,
    hasCustomQuota: true,
    version: 2,
    aiEnabled: true,
    allowedModels: ['agnes', 'gemini'],
    allowVision: true,
    monthlyCallLimit: 500,
    usageYm: '2026-12',
    usedCalls: 42,
    remainingCalls: 458,
    updatedAt: '2026-12-08T00:00:00Z',
  });
  assert.equal(item.teamId, TEAM_ID);
  assert.equal(item.usedCalls, 42);
  assert.throws(() => decodePlatformTeamAiQuotaItem({ teamId: 'not-a-uuid' }));

  const page = decodePlatformTeamAiQuotaPage({
    total: 1,
    limit: 50,
    offset: 0,
    usageYm: '2026-12',
    items: [item],
  });
  assert.equal(page.total, 1);
  assert.equal(page.items.length, 1);

  const probe = decodePlatformChannelStatusResponse({
    status: 'ok',
    tokenRouterKeyConfigured: true,
    slots: [
      {
        id: 'gemini',
        label: 'Gemini Flash',
        supportsVision: true,
        enabled: true,
        effectiveChannelOrder: ['direct', 'tokenrouter'],
        activeChannel: 'direct',
        direct: { supported: true, keyConfigured: true, routeValid: true, effectiveModel: 'gemini-3.5-flash', defaultModel: 'gemini-3.5-flash' },
        tokenrouter: { supported: true, keyConfigured: true, routeValid: true, effectiveModel: 'google/gemini-3.5-flash', defaultModel: 'google/gemini-3.5-flash' },
      },
    ],
  });
  assert.equal(probe.tokenRouterKeyConfigured, true);
  assert.equal(probe.slots[0].activeChannel, 'direct');
  assert.throws(() => decodePlatformChannelStatusResponse({ status: 'error' }));

  // Model override validator matches SQL rules
  assert.equal(validatePlatformModelOverrideInput('  google/gemini-3.5-flash '), 'google/gemini-3.5-flash');
  assert.equal(validatePlatformModelOverrideInput('   '), null);
  assert.throws(() => validatePlatformModelOverrideInput('../secret'));
  assert.throws(() => validatePlatformModelOverrideInput('google//gemini'));
});

test('frontend platform-super-admin RPC callers map PT409 conflicts, 42501 denials, and graceful channel probe fallback', async () => {
  // 1. checkPlatformSuperAdmin handles true, false, and unmigrated PGRST202
  {
    const { client } = makeMockClient({ rpcImpl: () => ({ data: true, error: null }) });
    assert.equal(await checkPlatformSuperAdmin(client, USER_ID), true);
  }
  {
    const { client } = makeMockClient({ rpcImpl: () => ({ data: null, error: { code: 'PGRST202', message: 'not found' } }) });
    assert.equal(await checkPlatformSuperAdmin(client, USER_ID), false);
  }

  // 2. PT409 conflict on savePlatformAiSettings & savePlatformTeamAiQuota
  {
    const { client } = makeMockClient({
      rpcImpl: () => ({ data: null, error: { code: 'PT409', message: 'Settings have changed.' } }),
    });
    await assert.rejects(
      savePlatformAiSettings(client, USER_ID, {
        expectedVersion: 1,
        modelOrder: ['agnes', 'gemini', 'openai', 'kimi'],
        enabledModels: ['agnes', 'gemini'],
        defaultChannelOrder: ['direct', 'tokenrouter'],
        channelOrderByModel: {},
        modelOverrides: {},
      }),
      err => err instanceof PlatformSuperAdminError
        && err.code === 'conflict'
        && err.isConflict === true
        && isPlatformSuperAdminConflictError(err) === true,
    );
    await assert.rejects(
      savePlatformTeamAiQuota(client, USER_ID, {
        teamId: TEAM_ID,
        expectedVersion: 0,
        aiEnabled: true,
        allowedModels: ['agnes'],
        allowVision: true,
        monthlyCallLimit: 100,
      }),
      err => isPlatformSuperAdminConflictError(err) === true,
    );
  }

  // 3. 42501 denial on loadPlatformAiSettings & listPlatformTeamAiQuotas
  {
    const { client } = makeMockClient({
      rpcImpl: () => ({ data: null, error: { code: '42501', message: 'Platform super admin access required.' } }),
    });
    await assert.rejects(
      loadPlatformAiSettings(client, USER_ID),
      err => err instanceof PlatformSuperAdminError && err.code === 'forbidden',
    );
    await assert.rejects(
      listPlatformTeamAiQuotas(client, USER_ID, { search: 'demo', limit: 20, offset: 0 }),
      err => err instanceof PlatformSuperAdminError && err.code === 'forbidden',
    );
  }

  // 4. Edge Function channel status probe: success + graceful fallback on 400 / 404 / network error
  const originalFetch = globalThis.fetch;
  try {
    const { client } = makeMockClient();

    // 400 (old Edge Function that doesn't know action=platform_channel_status yet)
    globalThis.fetch = async (url, init) => {
      assert.equal(String(url), `${ORIGIN}/functions/v1/tweet-ai-autofill`);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer jwt-super-admin-token');
      assert.equal(new Headers(init?.headers).get('apikey'), 'pub-test-key');
      assert.deepEqual(JSON.parse(String(init?.body)), { action: 'platform_channel_status' });
      return Response.json({ error: 'unsupported_action' }, { status: 400 });
    };
    const fallback400 = await fetchPlatformAiChannelStatus(client, USER_ID);
    assert.equal(fallback400.available, false);
    assert.ok(fallback400.reason.length > 0);

    // Network error -> non-fatal unavailable
    globalThis.fetch = async () => {
      throw new TypeError('network down');
    };
    const fallbackNet = await fetchPlatformAiChannelStatus(client, USER_ID);
    assert.equal(fallbackNet.available, false);

    // 200 ok -> decoded channel status
    globalThis.fetch = async () => Response.json({
      status: 'ok',
      tokenRouterKeyConfigured: true,
      slots: [
        {
          id: 'agnes',
          label: 'Agnes AI',
          supportsVision: true,
          enabled: true,
          effectiveChannelOrder: ['direct', 'tokenrouter'],
          activeChannel: 'direct',
          direct: { supported: true, keyConfigured: true, routeValid: true, effectiveModel: 'agnes-2.5-flash', defaultModel: 'agnes-2.5-flash' },
          tokenrouter: { supported: false, keyConfigured: false, routeValid: false, effectiveModel: null, defaultModel: null },
        },
      ],
    });
    const okProbe = await fetchPlatformAiChannelStatus(client, USER_ID);
    assert.equal(okProbe.available, true);
    if (okProbe.available) {
      assert.equal(okProbe.tokenRouterKeyConfigured, true);
      assert.equal(okProbe.slots[0].id, 'agnes');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('tweet-ai-autofill handler wires platform_channel_status access control and global AI routing settings', async () => {
  const EVENT_ID = '22222222-2222-4222-8222-222222222222';
  const RESERVATION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const SUPER_ADMIN_ID = '33333333-3333-4333-8333-333333333333';
  const REGULAR_USER_ID = '44444444-4444-4444-8444-444444444444';
  const PORTAL_TOKEN = 'b'.repeat(64);
  const CANARY_GEMINI = 'AIza-SUPER-SECRET-DIRECT-CANARY-999';
  const CANARY_TR = 'tr-SUPER-SECRET-GATEWAY-CANARY-888';

  const platformSettingsRow = {
    modelOrder: ['kimi', 'gemini', 'openai', 'agnes'],
    enabledModels: ['kimi', 'gemini'],
    defaultChannelOrder: ['tokenrouter', 'direct'],
    channelOrderByModel: { gemini: ['direct', 'tokenrouter'] },
    modelOverrides: {
      kimi: { tokenRouterModel: 'moonshotai/kimi-k2.5-super-override' },
      gemini: { directModel: 'gemini-3.5-flash-preview' },
    },
    version: 3,
    updatedAt: '2026-12-09T01:00:00Z',
    updatedBy: SUPER_ADMIN_ID,
  };

  const providerRequests: Array<{ url: string; body: string }> = [];

  const service = {
    async rpc(name: string, args?: Record<string, unknown>) {
      if (name === 'tweet_ai_check_platform_super_admin') {
        return { data: args?.p_user_id === SUPER_ADMIN_ID, error: null };
      }
      if (name === 'tweet_ai_get_platform_settings') {
        return { data: platformSettingsRow, error: null };
      }
      if (name === 'tweet_ai_resolve_context') {
        return {
          data: {
            actorKind: args?.p_actor_kind ?? 'member',
            teamId: TEAM_ID,
            eventId: EVENT_ID,
            eventName: 'Comiket Test',
            eventStatus: 'active',
            portalLinkId: null,
            canUseAi: true,
            denyReason: null,
            aiEnabled: true,
            allowedModels: ['kimi', 'gemini', 'openai', 'agnes'],
            allowVision: true,
            allowCatalogImageUpload: true,
            days: ['2026-12-30'],
            halls: [],
            contextHash: 'a'.repeat(64),
            quota: {
              monthlyLimit: 500,
              usedCalls: 2,
              remainingCalls: 498,
              usageYm: '2026-12',
              hourlyLimit: 60,
              hourlyUsed: 1,
              totalLimit: null,
              totalUsed: null,
            },
          },
          error: null,
        };
      }
      if (name === 'tweet_ai_reserve_quota') {
        return {
          data: {
            reservationId: RESERVATION_ID,
            monthlyLimit: 500,
            usedCalls: 3,
            remainingCalls: 497,
            usageYm: '2026-12',
            hourlyLimit: 60,
            hourlyUsed: 2,
            totalLimit: null,
            totalUsed: null,
          },
          error: null,
        };
      }
      if (name === 'tweet_ai_finalize_quota') {
        return {
          data: {
            reservationId: RESERVATION_ID,
            status: 'committed',
            monthlyLimit: 500,
            usedCalls: 3,
            remainingCalls: 497,
            usageYm: '2026-12',
            hourlyLimit: 60,
            hourlyUsed: 2,
            totalLimit: null,
            totalUsed: null,
          },
          error: null,
        };
      }
      if (name === 'tweet_ai_match_booth') {
        return { data: { matched: false }, error: null };
      }
      throw new Error(`Unexpected RPC in handler integration test: ${name}`);
    },
  } as unknown as SupabaseClient;

  const caller = (jwt: string) => ({
    auth: {
      async getUser() {
        if (jwt === 'jwt-super') return { data: { user: { id: SUPER_ADMIN_ID } }, error: null };
        if (jwt === 'jwt-regular') return { data: { user: { id: REGULAR_USER_ID } }, error: null };
        return { data: { user: null }, error: { message: 'invalid jwt' } };
      },
    },
  }) as unknown as SupabaseClient;

  const env = makeEnv({
    GEMINI_API_KEY: CANARY_GEMINI,
    KIMI_API_KEY: 'sk-kimi-direct-secret-777',
    OPENAI_API_KEY: 'sk-openai-direct-secret-666',
    TOKENROUTER_API_KEY: CANARY_TR,
  });

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body = typeof init?.body === 'string' ? init.body : '';
    providerRequests.push({ url, body });
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              eventDay: '2026-12-30',
              hallId: null,
              hallName: null,
              boothCode: 'A-01a',
              circleName: '测试社团',
              boothNotice: null,
              products: [{ name: '新刊套装', referenceUnitPriceMinor: 1500, quantity: 1, selected: true }],
            }),
          },
        },
      ],
    });
  };

  const handler = createTweetAiAutofillHandler({ service, caller, env, fetchImpl });

  // 1. platform_channel_status rejects unauthenticated, portal token, and regular authenticated users
  const anonRes = await handler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'platform_channel_status' }),
  }));
  assert.equal(anonRes.status, 401);

  const portalRes = await handler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-customer-portal-token': PORTAL_TOKEN },
    body: JSON.stringify({ action: 'platform_channel_status' }),
  }));
  assert.equal(portalRes.status, 403);

  const regularRes = await handler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-regular' },
    body: JSON.stringify({ action: 'platform_channel_status' }),
  }));
  assert.equal(regularRes.status, 403);

  // 2. platform_channel_status succeeds for super-admin, respects platform settings, and leaks ZERO keys
  const superRes = await handler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-super' },
    body: JSON.stringify({ action: 'platform_channel_status' }),
  }));
  assert.equal(superRes.status, 200);
  const superText = await superRes.text();
  assert.ok(!superText.includes(CANARY_GEMINI), 'Must never leak GEMINI_API_KEY');
  assert.ok(!superText.includes(CANARY_TR), 'Must never leak TOKENROUTER_API_KEY');
  assert.ok(!superText.includes('sk-kimi-direct-secret-777'), 'Must never leak KIMI_API_KEY');
  const decodedStatus = decodePlatformChannelStatusResponse(JSON.parse(superText));
  assert.equal(decodedStatus.tokenRouterKeyConfigured, true);
  assert.deepEqual(decodedStatus.slots.map(s => s.id), ['kimi', 'gemini', 'openai', 'agnes']);
  assert.equal(decodedStatus.slots[0].activeChannel, 'tokenrouter');
  assert.equal(decodedStatus.slots[0].tokenrouter.effectiveModel, 'moonshotai/kimi-k2.5-super-override');
  assert.equal(decodedStatus.slots[1].activeChannel, 'direct');
  assert.equal(decodedStatus.slots[1].direct.effectiveModel, 'gemini-3.5-flash-preview');
  assert.equal(decodedStatus.slots[2].enabled, false);

  // 3. capabilities honors platform modelOrder and enabledModels (openai & agnes excluded; kimi before gemini)
  const capRes = await handler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-regular' },
    body: JSON.stringify({ action: 'capabilities', teamId: TEAM_ID, eventId: EVENT_ID }),
  }));
  assert.equal(capRes.status, 200);
  const capBody = await capRes.json();
  assert.deepEqual(capBody.models.map((m: { id: string }) => m.id), ['kimi', 'gemini']);

  // 4. parse blocks globally disabled openai model with 400 model_unavailable
  const disabledParseRes = await handler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-regular' },
    body: JSON.stringify({
      action: 'parse',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      modelId: 'openai',
      manualText: 'A-01a 新刊 1500円',
    }),
  }));
  assert.equal(disabledParseRes.status, 400);
  const disabledParseBody = await disabledParseRes.json();
  assert.equal(disabledParseBody.code, 'model_unavailable');

  // 5. parse routes kimi through TokenRouter first using the platform model override
  const kimiParseRes = await handler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-regular' },
    body: JSON.stringify({
      action: 'parse',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      modelId: 'kimi',
      includeVision: false,
      manualText: 'A-01a 测试社团 新刊套装 1500円',
    }),
  }));
  assert.equal(kimiParseRes.status, 200);
  assert.equal(providerRequests.length, 1);
  assert.ok(providerRequests[0].url.startsWith('https://api.tokenrouter.com/v1/'), `Expected tokenrouter route, got ${providerRequests[0].url}`);
  const sentPayload = JSON.parse(providerRequests[0].body);
  assert.equal(sentPayload.model, 'moonshotai/kimi-k2.5-super-override');

  // 6. Transient DB error in tweet_ai_get_platform_settings fails closed (503) across parse, capabilities, and platform_channel_status
  const failingSettingsService = {
    async rpc(name: string, args?: Record<string, unknown>) {
      if (name === 'tweet_ai_get_platform_settings') {
        return { data: null, error: { code: '57P01', message: 'db restarting' } };
      }
      return await service.rpc(name, args);
    },
  } as unknown as SupabaseClient;
  const failingHandler = createTweetAiAutofillHandler({ service: failingSettingsService, caller, env, fetchImpl });

  const failCap = await failingHandler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-regular' },
    body: JSON.stringify({ action: 'capabilities', teamId: TEAM_ID, eventId: EVENT_ID }),
  }));
  assert.equal(failCap.status, 503);

  const failParse = await failingHandler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-regular' },
    body: JSON.stringify({
      action: 'parse',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      modelId: 'kimi',
      includeVision: false,
      manualText: 'A-01a 测试社团',
    }),
  }));
  assert.equal(failParse.status, 503);

  const failProbe = await failingHandler(new Request(`${ORIGIN}/functions/v1/tweet-ai-autofill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-super' },
    body: JSON.stringify({ action: 'platform_channel_status' }),
  }));
  assert.equal(failProbe.status, 503);

  // A successful governance-aware context (or admin check) proves the migration is installed.
  for (const code of ['PGRST202', '42883']) {
    let reservations = 0;
    const staleCacheService = {
      async rpc(name: string, args?: Record<string, unknown>) {
        if (name === 'tweet_ai_get_platform_settings') return { data: null, error: { code } };
        if (name === 'tweet_ai_reserve_quota') reservations++;
        const result = await service.rpc(name, args);
        if (name === 'tweet_ai_resolve_context' && result.data && typeof result.data === 'object') {
          return { ...result, data: { ...result.data, platformAiGovernanceVersion: 1 } };
        }
        return result;
      },
    } as unknown as SupabaseClient;
    const staleHandler = createTweetAiAutofillHandler({ service: staleCacheService, caller, env, fetchImpl });
    const countBefore: number = providerRequests.length;
    for (const action of ['capabilities', 'parse', 'platform_channel_status']) {
      const response = await staleHandler(new Request(ORIGIN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-super' },
        body: JSON.stringify({ action, teamId: TEAM_ID, eventId: EVENT_ID, modelId: 'kimi', manualText: 'catalogue' }),
      }));
      assert.equal(response.status, 503, action + ' with missing settings: ' + code);
    }
    assert.equal(reservations, 0);
    assert.equal(providerRequests.length, countBefore);
  }

  // The scrape stays reusable, while changing the governed model invalidates the parsed draft.
  const parsedDrafts = new Map<string, unknown>();
  let routing = platformSettingsRow;
  const cacheService = {
    async rpc(name: string, args?: Record<string, unknown>) {
      if (name === 'tweet_ai_get_platform_settings') return { data: routing, error: null };
      if (name === 'tweet_ai_get_scrape_cache') {
        return { data: { sourceTier: 'fxtwitter', payload: {
          statusId: '123', url: 'https://x.com/u/status/123', text: 'catalogue', mediaUrls: [],
        } }, error: null };
      }
      const key = String(args?.p_context_hash);
      if (name === 'tweet_ai_get_parse_cache') return { data: parsedDrafts.get(key) ?? null, error: null };
      if (name === 'tweet_ai_finalize_quota') parsedDrafts.set(key, args?.p_parse_payload);
      return await service.rpc(name, args);
    },
  } as unknown as SupabaseClient;
  const cachedHandler = createTweetAiAutofillHandler({ service: cacheService, caller, env, fetchImpl });
  async function parseSameTweet() {
    const response = await cachedHandler(new Request(ORIGIN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer jwt-regular' },
      body: JSON.stringify({ action: 'parse', teamId: TEAM_ID, eventId: EVENT_ID,
        modelId: 'kimi', includeVision: false, tweetUrl: 'https://x.com/u/status/123' }),
    }));
    assert.equal(response.status, 200);
    return (await response.json()).cacheHit;
  }
  assert.equal(await parseSameTweet(), false);
  assert.equal(await parseSameTweet(), true);
  routing = { ...routing, version: routing.version + 1,
    modelOverrides: { ...routing.modelOverrides, kimi: { tokenRouterModel: 'new-catalogue-model' } } };
  assert.equal(await parseSameTweet(), false);
  assert.equal(JSON.parse(providerRequests.at(-1)!.body).model, 'new-catalogue-model');
  assert.equal(await parseSameTweet(), true);
});
