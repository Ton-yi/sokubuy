import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSokubuyCopilotHandler } from '../supabase/functions/sokubuy-copilot/handler.ts';

const team = '10000000-0000-4000-8000-000000000001';
const otherTeam = '20000000-0000-4000-8000-000000000001';
const active = { teamId: team, id: '10000000-0000-4000-8000-000000000002', name: 'Winter', status: 'active', canManage: true };
const preview = {
  teamId: team, id: '10000000-0000-4000-8000-000000000003', name: 'Spring', status: 'draft',
  searchKeywords: 'S01', canJoin: true, joinRole: 'lead', priorityMode: 'three_tier',
};
const runner = { ...active, id: '10000000-0000-4000-8000-000000000004', name: 'Summer', canManage: false };
const other = { ...active, teamId: otherTeam, id: '20000000-0000-4000-8000-000000000002', name: 'Autumn' };
const reservationId = '10000000-0000-4000-8000-000000000005';
const allowed = { canUseAi: true, allowVision: true, allowedModels: ['gemini'] };
const png = (size = 64) => {
  const bytes = Buffer.alloc(size);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  return { mimeType: 'image/png', dataBase64: bytes.toString('base64') };
};
const draft = {
  kind: 'task_batch_proposal', boothCode: 'B-41', customerName: 'Alice',
  items: [{ itemName: '新刊', quantity: 1 }],
};
type Json = Record<string, unknown>;
function fixture(options: {
  events?: typeof active[];
  previews?: (typeof preview)[];
  result?: Json;
  policy?: (id: unknown) => typeof allowed;
  emptyReservation?: boolean;
  limitMessage?: string;
  failProvider?: boolean;
  failRefund?: boolean;
  failFinalization?: boolean;
} = {}) {
  const calls: { name: string; params: Json }[] = [];
  const requests: { systemInstruction: { parts: { text: string }[] }; contents: { parts: Json[] }[] }[] = [];
  const ok = (data: unknown) => ({ data, error: null });
  const fail = { data: null, error: { code: 'RPC_ERROR' } };
  const handle = createSokubuyCopilotHandler({
    caller: () => ({
      auth: { getUser: async () => ({ data: { user: { id: 'member' } }, error: null }) },
      async rpc(name, params = {}) {
        calls.push({ name, params });
        assert.equal(name, 'ai_copilot_read_workspace_summary');
        return ok({ events: options.events ?? [active], previewEvents: options.previews ?? [preview] });
      },
    }),
    service: {
      async rpc(name, params = {}) {
        calls.push({ name, params });
        switch (name) {
          case 'tweet_ai_get_platform_settings': return ok({ enabledModels: ['gemini'], defaultChannelOrder: ['direct'] });
          case 'tweet_ai_resolve_context': return ok(options.policy?.(params.p_event_id) ?? allowed);
          case 'tweet_ai_reserve_quota':
            if (options.limitMessage) return { data: null, error: { code: '23514', message: options.limitMessage } };
            return ok(options.emptyReservation ? {} : { reservationId });
          case 'tweet_ai_finalize_quota': return options.failFinalization ? fail : ok({ reservationId, status: 'committed' });
          case 'tweet_ai_refund_quota': return options.failRefund ? fail : ok({ reservationId, status: 'refunded' });
          case 'tweet_ai_match_booth': return ok({ matched: true, boothId: params.p_booth_code });
          default: throw new Error(name);
        }
      },
    },
    env: { get: k => k === 'GEMINI_API_KEY' ? 'test-only' : undefined },
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      if (options.failProvider) return new Response(null, { status: 503 });
      const text = JSON.stringify({ reply: '请核对', navActions: [], ...options.result });
      return Response.json({ candidates: [{ content: { parts: [{ text }] } }] });
    },
  });
  const post = (payload: Json = {}) => handle(new Request('https://example.test/copilot', {
    method: 'POST', headers: { authorization: 'Bearer test' }, body: JSON.stringify({ message: '拆单', ...payload }),
  }));
  return { post, requests, rpc: (name: string) => calls.filter(c => c.name === name).map(c => c.params) };
}

test('Eight attachments and a forwarded conversation can produce separate drafts with stable source indices', async () => {
  const cropBox = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };
  const { post, requests, rpc } = fixture({ result: {
    proposals: [
      { ...draft, eventId: active.id, imageIndices: [0, 2, 0, 8, -1] },
      { ...draft, eventId: active.id, boothCode: 'B-27', customerName: 'Bob',
        items: [{ itemName: '画集', quantity: 2, imageIndex: 7, cropBox }] },
      { ...draft, eventId: active.id, boothCode: 'B-01',
        items: [{ itemName: 'CD', quantity: 1, imageIndex: 8, cropBox }] },
    ],
  } });
  const result = await post({ activeEventId: active.id, images: Array.from({ length: 8 }, () => png()),
    message: 'Alice B-41 新刊\nBob B-27 画集 ×2\nAlice B-01 CD' });
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(requests[0].contents[0].parts.filter(part => part.inlineData).length, 8);
  assert.equal(body.proposals.length, 3);
  assert.deepEqual(body.proposal, body.proposals[0]);
  assert.deepEqual(body.proposals.map((p: Json) => p.imageIndices), [[0, 2], [7], []]);
  assert.equal(body.proposals[1].items[0].imageIndex, 7);
  assert.deepEqual(body.proposals[1].items[0].cropBox, cropBox);
  assert.equal(body.proposals[2].items[0].cropBox, undefined);
  assert.equal(body.proposals[1].boothMatch.boothId, 'B-27');
  assert.equal(body.proposals[0].targetEventAccess, 'writable');
  assert.equal(rpc('tweet_ai_reserve_quota').length, 1);
  assert.equal(rpc('tweet_ai_finalize_quota').length, 1);
});

test('Image count and aggregate byte limits reject excess input before any quota is reserved', async () => {
  const { post, rpc } = fixture();
  const oversized = Array(8).fill(png(1_600_000));
  assert.equal((await post({ images: oversized })).status, 413);
  assert.equal((await post({ images: Array(9).fill(png()) })).status, 413);
  assert.deepEqual(rpc('tweet_ai_reserve_quota'), []);
});

test('A preview cannot silently bill a different team, even with another open event', async () => {
  const { post, requests, rpc } = fixture({ events: [other, { ...active, status: 'closed' }] });
  const res = await post({ activeTeamId: team, previewEventId: preview.id });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.equal(body.targetEventAccess, 'unjoined_team_event');
  assert.equal(body.previewEventId, preview.id);
  assert.equal(body.eventName, preview.name);
  assert.equal(body.teamId, team);
  assert.equal(requests.length, 0);
  assert.deepEqual(rpc('tweet_ai_reserve_quota'), []);
});

test('Ambiguous personal context and stale event IDs never guess a billing scope', async () => {
  const { post, rpc } = fixture({ events: [active, other] });
  const home = await post();
  assert.equal(home.status, 403);
  assert.equal((await home.json()).error, 'team_required');
  assert.equal((await post({ activeTeamId: team, activeEventId: other.id })).status, 403);
  assert.equal((await post({ activeTeamId: team, activeEventId: runner.id })).status, 403);
  assert.deepEqual(rpc('tweet_ai_reserve_quota'), []);
});

test('Current preview and named previews produce guidance without booth lookup or an executable event ID', async () => {
  const { post, requests, rpc } = fixture({ events: [other, active], result: { proposal: draft } });
  const res = await post({ activeTeamId: team, previewEventId: preview.id });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(rpc('ai_copilot_read_workspace_summary')[0].p_event_id, preview.id);
  assert.equal(rpc('tweet_ai_reserve_quota')[0].p_team_id, team);
  assert.ok(requests[0].systemInstruction.parts[0].text.includes(preview.id));
  assert.equal(body.proposal.targetEventAccess, 'unjoined_team_event');
  assert.equal(body.proposal.previewEventId, preview.id);
  assert.equal(body.proposal.teamId, team);
  assert.equal(body.proposal.eventName, preview.name);
  assert.equal(body.proposal.eventId, null);
  assert.equal(body.proposal.canJoinToWrite, true);
  assert.equal(body.proposal.priorityMode, 'three_tier');
  assert.deepEqual(rpc('tweet_ai_match_booth'), []);
  const named = fixture({ result: { proposals: [{ ...draft, eventName: preview.name }] } });
  const byName = await (await named.post({ activeTeamId: team, activeEventId: active.id })).json();
  assert.equal(byName.proposal.previewEventId, preview.id);
  assert.equal(byName.proposal.eventId, null);
});

test('Runner and unknown event drafts stay non-writable and navigation follows actual role', async () => {
  const { post, rpc } = fixture({ events: [runner], result: {
    proposals: [{ ...draft, eventId: runner.id, canManageEvent: true }, { ...draft, eventId: other.id, teamId: otherTeam }],
    navActions: [
      { route: 'tasks', label: '任务' }, { route: 'reconciliation', label: '结算', eventId: runner.id },
      { route: 'portal', label: '客户', eventId: runner.id }, { route: 'maps', label: '地图', eventId: runner.id },
    ],
  } });
  const body = await (await post({ activeEventId: runner.id })).json();
  assert.equal(body.proposals[0].targetEventAccess, 'readonly_member');
  assert.equal(body.proposals[0].canManageEvent, false);
  assert.equal(body.proposals[1].targetEventAccess, 'unknown');
  assert.equal(body.proposals[1].eventId, null);
  assert.equal(body.proposals[1].teamId, null);
  assert.deepEqual(body.navActions, [{ route: 'maps', label: '地图', eventId: runner.id, teamId: team }]);
  assert.deepEqual(rpc('tweet_ai_match_booth'), []);
});

test('Only a unique preview with verified manager join rights may offer join-and-write', async () => {
  const duplicate = { ...preview, id: '10000000-0000-4000-8000-000000000006', canJoin: false };
  const { post } = fixture({
    previews: [{ ...preview, joinRole: 'runner' }, duplicate],
    result: { proposals: [
      { ...draft, eventName: preview.name },
      { ...draft, eventId: preview.id, canJoinToWrite: true },
      { ...draft, previewEventId: duplicate.id, canJoinToWrite: true },
    ] },
  });
  const { proposals } = await (await post({ activeTeamId: team, activeEventId: active.id })).json();
  assert.equal(proposals[0].targetEventAccess, 'unknown');
  assert.equal(proposals[1].targetEventAccess, 'unjoined_team_event');
  assert.equal(proposals[2].targetEventAccess, 'unjoined_team_event');
  assert.ok(proposals.every((p: Json) => !p.eventId && !p.canJoinToWrite));
});

test('Other teams must allow vision and other events in the same team must allow AI', async () => {
  const blocked = { ...runner, canManage: true };
  const { post, rpc } = fixture({
    events: [active, other, blocked],
    policy: id => ({ ...allowed, canUseAi: id !== blocked.id, allowVision: id !== other.id }),
    result: { proposals: [other, blocked, active].map(event => ({ ...draft, eventId: event.id })) },
  });
  const data = await (await post({ activeEventId: active.id, images: [png()] })).json();
  assert.deepEqual(data.proposals.map((p: Json) => p.eventId), [active.id]);
  assert.deepEqual(rpc('tweet_ai_match_booth').map(p => p.p_event_id), [active.id]);
  assert.equal(rpc('tweet_ai_resolve_context').length, 3);
});

test('Missing reservation halts inference, and refund failures surface as pending instead of success', async () => {
  const empty = fixture({ emptyReservation: true });
  assert.equal((await empty.post()).status, 503);
  assert.equal(empty.requests.length, 0);
  const failed = fixture({ failProvider: true, failRefund: true });
  const response = await failed.post();
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'quota_refund_pending');
  assert.ok(failed.rpc('tweet_ai_refund_quota').length > 0);
  const finalization = fixture({ failFinalization: true });
  assert.equal((await finalization.post()).status, 503);
  assert.deepEqual(finalization.rpc('tweet_ai_refund_quota'), [{ p_reservation_id: reservationId }]);
});

test('Personal hourly limits are distinguished from monthly team usage without calling the model', async () => {
  for (const [limitMessage, error, limitKind] of [
    ['Member hourly AI rate limit exceeded.', 'rate_limited', 'member_hourly'],
    ['Team monthly AI quota exceeded.', 'quota_exceeded', 'team_monthly'],
  ]) {
    const { post, requests } = fixture({ limitMessage });
    const response = await post({ activeEventId: active.id });
    const body = await response.json();
    assert.equal(response.status, 429);
    assert.equal(body.error, error);
    assert.equal(body.limitKind, limitKind);
    assert.equal(requests.length, 0);
  }
});
