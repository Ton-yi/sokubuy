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

function makeDeps(opts: { isAnonymous?: boolean; fetchImpl?: typeof fetch; noEvents?: boolean } = {}) {
  const rpcs: string[] = [];
  const service = {
    async rpc(fn: string) {
      rpcs.push(fn);
      if (fn === 'tweet_ai_get_platform_settings') {
        return { data: { enabledModels: ['gemini'], defaultChannelOrder: ['direct'] }, error: null };
      }
      if (fn === 'tweet_ai_resolve_context') {
        return { data: { canUseAi: true, allowVision: true, allowedModels: ['gemini'] }, error: null };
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
    async rpc(fn: string) {
      rpcs.push(fn);
      if (fn === 'ai_copilot_read_workspace_summary') {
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
    env: { get: (k: string) => (k === 'GEMINI_API_KEY' ? 'test-gemini-key' : undefined) },
    fetchImpl: opts.fetchImpl ?? (async () => new Response('{}', { status: 404 })),
  });
  return { handler, rpcs };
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
