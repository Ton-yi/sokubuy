import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createSokubuyCopilotHandler,
  type CopilotSupabaseLike,
} from '../supabase/functions/sokubuy-copilot/handler.ts';

const TEAM_ID = '00000000-0000-4000-8000-000000000011';
const EVENT_ID = '00000000-0000-4000-8000-000000000012';
const BOOTH_ID = '00000000-0000-4000-8000-000000000013';
const HALL_ID = '00000000-0000-4000-8000-000000000014';
const USER_ID = '00000000-0000-4000-8000-000000000015';
const RESV_ID = '00000000-0000-4000-8000-000000000088';

function makePngBase64(): string {
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  return Buffer.from(bytes).toString('base64');
}

function makeDeps(opts: {
  isAnonymous?: boolean; fetchImpl?: typeof fetch; noEvents?: boolean;
  modelId?: 'gemini' | 'openai' | 'kimi'; directModel?: string;
} = {}) {
  const modelId = opts.modelId ?? 'gemini';
  const rpcs: string[] = [];
  const summaryArgs: Record<string, unknown>[] = [];
  const service = {
    async rpc(fn: string) {
      rpcs.push(fn);
      if (fn === 'tweet_ai_get_platform_settings') {
        return { data: {
          enabledModels: [modelId], defaultChannelOrder: ['direct'],
          featureOverrides: { copilot: { modelId, directModel: opts.directModel } },
        }, error: null };
      }
      if (fn === 'tweet_ai_resolve_context') {
        return { data: { canUseAi: true, allowVision: true, allowedModels: [modelId] }, error: null };
      }
      if (fn === 'tweet_ai_reserve_quota') {
        return { data: { reservationId: RESV_ID, remainingCalls: 50 }, error: null };
      }
      if (fn === 'tweet_ai_finalize_quota') {
        return { data: { reservationId: RESV_ID, status: 'committed' }, error: null };
      }
      if (fn === 'tweet_ai_refund_quota') {
        return { data: { reservationId: RESV_ID, status: 'refunded' }, error: null };
      }
      if (fn === 'tweet_ai_match_booth') {
        return {
          data: {
            matched: true,
            boothId: BOOTH_ID,
            joinedBoothId: null,
            hallId: HALL_ID,
            hallName: '東1ホール',
            eventDay: '2026-12-30',
            boothCode: 'A-01a',
            existingBoothName: '星屑工房',
          },
          error: null,
        };
      }
      return { data: null, error: { code: '42883', message: `Unexpected RPC ${fn}` } };
    },
  };
  const caller = (): CopilotSupabaseLike => ({
    auth: {
      async getUser() {
        return { data: { user: { id: USER_ID, is_anonymous: opts.isAnonymous ?? false } }, error: null };
      },
    },
    async rpc(fn: string, params = {}) {
      rpcs.push(fn);
      if (fn === 'ai_copilot_read_workspace_summary') {
        summaryArgs.push(params);
        return {
          data: {
            teams: [{ id: TEAM_ID, name: 'Alpha Team' }],
            events: opts.noEvents ? [] : [{
              id: EVENT_ID,
              teamId: TEAM_ID,
              teamName: 'Alpha Team',
              name: 'C109 Winter',
              searchKeywords: 'C109 コミケ109',
              status: 'active',
              canManage: true,
              days: ['2026-12-30'],
              taskCount: 12,
            }],
            activeEvent: opts.noEvents ? null : {
              teamId: TEAM_ID,
              eventId: EVENT_ID,
              name: 'C109 Winter',
              canManage: true,
              customers: ['Alice'],
              stats: { totalTasks: 12, purchasedTasks: 5, pendingTasks: 7 },
            },
          },
          error: null,
        };
      }
      return { data: null, error: { code: '42883', message: `Unexpected caller RPC ${fn}` } };
    },
  });
  const handler = createSokubuyCopilotHandler({
    service,
    caller,
    env: { get: (key: string) => key === modelId.toUpperCase() + '_API_KEY' ? 'fixture' : undefined },
    fetchImpl: opts.fetchImpl ?? (async () => new Response('{}', { status: 404 })),
  });
  return { handler, rpcs, summaryArgs };
}

function post(body: Record<string, unknown>, auth = 'Bearer ok-jwt') {
  return new Request('https://example.supabase.co/functions/v1/sokubuy-copilot', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}) },
    body: JSON.stringify(body),
  });
}

test('Copilot rejects missing and anonymous auth', async () => {
  const { handler: anonH } = makeDeps({ isAnonymous: true });
  assert.equal((await anonH(post({ message: '你好' }))).status, 401);
  const { handler: noAuthH } = makeDeps();
  assert.equal((await noAuthH(post({ message: '你好' }, ''))).status, 401);
});

test('Copilot advisor Q&A returns stats, sanitizes navActions, and never calls write RPCs', async () => {
  const { handler, rpcs } = makeDeps({
    fetchImpl: async () => Response.json({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              reply: '当前 C109 共有 12 项任务（已购 5 项，待处理 7 项）。可在活动成员中配置按日暗号。',
              navActions: [
                { label: '前往任务管理', route: 'tasks', teamId: TEAM_ID, eventId: EVENT_ID },
                { label: '非法路由', route: 'admin_hack', teamId: TEAM_ID, eventId: EVENT_ID },
              ],
              proposal: null,
            }),
          }],
        },
      }],
    }),
  });
  const res = await handler(post({ message: '现在还有多少待买任务？', activeTeamId: TEAM_ID, activeEventId: EVENT_ID, locale: 'zh-CN' }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.navActions.length, 1);
  assert.equal(data.navActions[0].route, 'tasks');
  assert.equal(data.proposal, null);
  assert.ok(!rpcs.includes('task_entry_add'));
  assert.ok(!rpcs.includes('task_booth_edit'));
  assert.ok(rpcs.includes('tweet_ai_finalize_quota'));
});

test('Copilot multi-image task draft proposal aligns booth dictionary, preserves cropBox, and NEVER writes business tables', async () => {
  const { handler, rpcs } = makeDeps({
    fetchImpl: async () => Response.json({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              reply: '已为 Alice 识别 C109 A-01a 的 1 件新刊草稿，请核对后点击确认入库。',
              navActions: [{ label: '查看任务管理', route: 'tasks', eventId: EVENT_ID }],
              proposal: {
                kind: 'task_batch_proposal',
                teamId: TEAM_ID,
                eventId: EVENT_ID,
                eventName: 'C109 Winter',
                eventDay: '2026-12-30',
                boothCode: 'A-01a',
                customerName: 'Alice',
                priority: 'high',
                items: [{
                  itemName: '新刊セット',
                  quantity: 2,
                  unitPriceMinor: 1500,
                  imageIndex: 0,
                  cropBox: { x: 0.1, y: 0.2, width: 0.4, height: 0.3 },
                }],
              },
            }),
          }],
        },
      }],
    }),
  });

  const res = await handler(post({
    message: '帮 Alice 记到 C109 A-01a，要 2 套新刊',
    images: [{ mimeType: 'image/png', dataBase64: makePngBase64() }],
    activeTeamId: TEAM_ID,
    activeEventId: EVENT_ID,
    locale: 'zh-CN',
  }));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.proposal.kind, 'task_batch_proposal');
  assert.equal(data.proposal.boothMatch.matched, true);
  assert.equal(data.proposal.boothMatch.boothId, BOOTH_ID);
  assert.equal(data.proposal.boothName, '星屑工房');
  assert.equal(data.proposal.items[0].cropBox.width, 0.4);
  assert.ok(rpcs.includes('tweet_ai_match_booth'));
  assert.ok(!rpcs.includes('task_entry_add'));
  assert.ok(!rpcs.includes('field_command'));
});

test('Copilot upstream failure returns 502 and refunds quota', async () => {
  const { handler, rpcs } = makeDeps({
    fetchImpl: async () => new Response('upstream error', { status: 503 }),
  });
  const res = await handler(post({ message: '测试', activeTeamId: TEAM_ID, activeEventId: EVENT_ID }));
  assert.equal(res.status, 502);
  assert.ok(rpcs.includes('tweet_ai_refund_quota'));
  assert.ok(!rpcs.includes('tweet_ai_finalize_quota'));
});

const scope = { activeTeamId: TEAM_ID, activeEventId: EVENT_ID };
const success = () => Response.json({ candidates: [{ content: { parts: [{ text: '{"reply":"ok"}' }] } }] });

test('Copilot starts summary, settings and context together, retries only missing signatures and strips legacy prefixes immutably', async () => {
  for (const code of ['PGRST202', '42883']) {
    const summary = {
      events: [{ id: EVENT_ID, teamId: TEAM_ID, status: 'active' }],
      activeEvent: { halls: [{ name: 'East', prefixes: ['secret-prefix'] }] },
    };
    const calls: string[] = [];
    const args: unknown[] = [];
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    let prompt = '';
    async function rpc(fn: string, params?: Record<string, unknown>) {
      calls.push(fn);
      if (calls.length === 3) release();
      await barrier;
      if (fn === 'ai_copilot_read_workspace_summary') {
        args.push(params);
        if (params?.p_skip_hall_prefixes) return { data: null, error: { code } };
        return { data: summary, error: null };
      }
      if (fn === 'tweet_ai_get_platform_settings') return { data: { enabledModels: ['gemini'] }, error: null };
      if (fn === 'tweet_ai_resolve_context') {
        assert.deepEqual(params, { p_actor_kind: 'member', p_actor_user_id: USER_ID, p_portal_token: null, p_team_id: TEAM_ID, p_event_id: EVENT_ID });
        return { data: { canUseAi: true, allowedModels: ['gemini'] }, error: null };
      }
      return { data: { reservationId: RESV_ID, status: 'committed' }, error: null };
    }
    const handler = createSokubuyCopilotHandler({
      caller: () => ({ auth: { getUser: async () => ({ data: { user: { id: USER_ID } }, error: null }) }, rpc }),
      service: { rpc }, env: { get: key => key === 'GEMINI_API_KEY' ? 'fixture' : undefined },
      fetchImpl: async (_, init) => {
        prompt = JSON.parse(String(init?.body)).systemInstruction.parts[0].text;
        return success();
      },
    });
    const res = await handler(post({ ...scope, message: 'C109 进度怎么样？' }));
    assert.equal(res.status, 200);
    assert.deepEqual(calls.slice(0, 3).sort(), ['ai_copilot_read_workspace_summary', 'tweet_ai_get_platform_settings', 'tweet_ai_resolve_context']);
    assert.equal(calls.filter(fn => fn === 'tweet_ai_resolve_context').length, 1);
    const pair = { p_team_id: TEAM_ID, p_event_id: EVENT_ID };
    assert.deepEqual(args, [{ ...pair, p_skip_hall_prefixes: true }, pair]);
    assert.ok(prompt.includes('"prefixes":[]') && !prompt.includes('secret-prefix'));
    assert.deepEqual(summary.activeEvent.halls[0].prefixes, ['secret-prefix']);
    args.length = 0;
    await handler(post({ ...scope, message: '你好', skipHallPrefixes: false }));
    assert.deepEqual(args, [pair]);
    assert.ok(prompt.includes('secret-prefix'));
    args.length = 0;
    await handler(post({ ...scope, message: '新刊', skipHallPrefixes: true }));
    assert.deepEqual(args, [{ ...pair, p_skip_hall_prefixes: true }, pair]);
  }
});

test('Copilot discards speculative permissions on a billing mismatch before reserving quota', async () => {
  const { handler, rpcs } = makeDeps({ fetchImpl: async () => { throw new Error('unexpected inference'); } });
  const response = await handler(post({ ...scope, activeTeamId: HALL_ID, message: '你好' }));
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'forbidden');
  assert.ok(rpcs.includes('tweet_ai_resolve_context'));
  assert.ok(!rpcs.includes('tweet_ai_reserve_quota'));
});

test('Copilot applies the post-scrape vision and drafting budgets', async t => {
  const timeouts: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  const configs: unknown[] = [];
  const { handler } = makeDeps({ fetchImpl: async (_, init) => {
    const config = JSON.parse(String(init?.body)).generationConfig;
    configs.push([config.thinkingConfig.thinkingBudget, config.maxOutputTokens]);
    return success();
  } });
  const png = { mimeType: 'image/png', dataBase64: makePngBase64() };
  for (const input of [
    { message: '你好' }, { message: '建单' }, { images: [png] }, { images: [png,png] },
    { images: [png,png,png] }, { message: 'a'.repeat(800) },
  ]) {
    assert.equal((await handler(post({ ...scope, ...input }))).status, 200);
  }
  assert.deepEqual(configs, [[0,2048],[512,4096],[512,8192],[512,8192],[512,8192],[512,8192]]);
  assert.deepEqual(timeouts.filter(ms => ms !== 52_000), [10_000,22_000,22_000,22_000,22_000,22_000]);
});

test('recent drafting context keeps hall prefixes and full drafting budgets for short follow-ups', async t => {
  const timeouts: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  const configs: number[][] = [];
  const { handler, summaryArgs } = makeDeps({ fetchImpl: async (_, init) => {
    const config = JSON.parse(String(init?.body)).generationConfig;
    configs.push([config.thinkingConfig.thinkingBudget, config.maxOutputTokens]);
    return success();
  } });
  const question = { role: 'user', content: 'C109 进度怎么样？' };
  const response = { role: 'assistant', content: '还有一些待处理任务。' };
  const draft = { role: 'user', content: 'A-01a 新刊' };
  const qa = [question, response, question, response];
  const cases = [
    { history: [draft], light: false },
    { history: [{ role: 'assistant', content: '请确认入库' }], light: false },
    { history: [{ role: 'assistant', content: 'Check your proposal' }], light: false },
    { history: [{ role: 'user', content: 'Ａ１２' }, ...qa.slice(1)], light: false },
    { history: [{ role: 'user', content: 'https://x.com/user/status/123' }], light: false },
    { history: [{ role: 'user', content: '¥1500' }], light: false },
    { history: [draft], light: false, skipHallPrefixes: true },
    { history: qa, light: true },
    { history: [draft, ...qa], light: true },
  ];
  for (const { history, light, skipHallPrefixes } of cases) {
    const res = await handler(post({ ...scope, history, message: '第二天，客户是小明', skipHallPrefixes }));
    assert.equal(res.status, 200);
    assert.deepEqual(configs.at(-1), light ? [0, 2048] : [512, 4096]);
    assert.equal(timeouts.at(-1), light ? 10_000 : 22_000);
    assert.deepEqual(summaryArgs.at(-1), {
      p_team_id: TEAM_ID, p_event_id: EVENT_ID, ...(light || skipHallPrefixes ? { p_skip_hall_prefixes: true } : {}),
    });
  }
});

test('reasoning routes keep 8192 tokens and 22 seconds even for simple Q&A', async t => {
  const timeouts: number[] = [];
  t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    timeouts.push(ms);
    return new AbortController().signal;
  });
  for (const directModel of ['gpt-5.4-mini', 'o1', 'o3', 'o4-mini', 'kimi-k2.5', 'gpt-4.1-mini']) {
    const modelId = directModel === 'kimi-k2.5' ? 'kimi' : 'openai';
    const light = directModel === 'gpt-4.1-mini';
    let body: Record<string, unknown> = {};
    const { handler } = makeDeps({ modelId, directModel, fetchImpl: async (_, init) => {
      body = JSON.parse(String(init?.body));
      return Response.json({ choices: [{ message: { content: '{"reply":"ok"}' } }] });
    } });
    const res = await handler(post({ ...scope, message: '你好' }));
    assert.equal(res.status, 200);
    assert.equal(body.model, directModel);
    assert.equal(timeouts.at(-1), light ? 10_000 : 22_000);
    const completionTokens = modelId === 'openai' && !light;
    assert.equal(body.max_completion_tokens, completionTokens ? 8192 : undefined);
    assert.equal(body.max_tokens, completionTokens ? undefined : light ? 2048 : 8192);
  }
});
