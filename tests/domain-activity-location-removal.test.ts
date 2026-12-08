import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import * as locations from '../src/lib/activity-map-venues.ts';

const scope = { userId: crypto.randomUUID(), teamId: crypto.randomUUID(), eventId: crypto.randomUUID(), localScope: 'activity' };
const id = crypto.randomUUID();
const input = { kind: 'hall' as const, id, operationId: crypto.randomUUID() };

function fixture(reply: (args: Record<string, unknown>) => Record<string, unknown>, error?: { code: string }) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    auth: { getSession: async () => ({ data: { session: { access_token: 'local', user: { id: scope.userId } } } }) },
    rpc: (command: string, args: Record<string, unknown>) => {
      assert.equal(command, 'detach_activity_map_location');
      calls.push(args);
      return { setHeader: () => Promise.resolve({ error, data: {
        teamId: scope.teamId, eventId: scope.eventId, locationId: id, kind: 'hall', ...reply(args),
      } }) };
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

test('removal previews the number of tasks and only cascades after a separate confirmation', async () => {
  const { client, calls } = fixture(args => args.p_confirm_cascade === true ? { removed: true } :
    { removed: false, reason: 'active_tasks', activeTaskCount: 3 });
  const preview = await locations.detachActivityMapLocation(client, scope, input);
  assert.deepEqual(preview, { removed: false, activeTaskCount: 3 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].p_confirm_cascade, false);
  const warning = locations.activityRemovalPrompt('hall', '东馆', 3);
  assert.match(warning.summary, /东馆/);
  assert.match(warning.summary, /地图.*草稿/);
  assert.match(warning.summary, /3 项关联任务/);
  const confirmed = await locations.detachActivityMapLocation(client, scope,
    { ...input, operationId: crypto.randomUUID(), confirmedTaskCount: 3 });
  assert.deepEqual(confirmed, { removed: true });
  assert.equal(calls[1].p_confirm_cascade, true);
  assert.equal(calls[1].p_expected_task_count, 3);
  assert.notEqual(calls[0].p_operation_id, calls[1].p_operation_id);
});

test('settled tasks block a confirmed deletion and malformed task counts cannot enable one', async () => {
  const { client } = fixture(() => ({ removed: false, reason: 'settled_tasks' }));
  await assert.rejects(locations.detachActivityMapLocation(client, scope, { ...input, confirmedTaskCount: 1 }), /正式结算/);
  const moved = fixture(() => ({ removed: false, reason: 'relocated_tasks' }));
  await assert.rejects(locations.detachActivityMapLocation(moved.client, scope, input), /其他展厅/);
  for (const count of [null, -1, 0, 1.5, '3']) {
    const bad = fixture(() => ({ removed: false, reason: 'active_tasks', activeTaskCount: count }));
    await assert.rejects(locations.detachActivityMapLocation(bad.client, scope, input), /无法核对/);
  }
});

test('permission and version failures give actionable messages without issuing another request', async () => {
  for (const [code, message] of [['42501', /无权/], ['PT409', /重新读取/]] as const) {
    const { client, calls } = fixture(() => ({}), { code });
    await assert.rejects(locations.detachActivityMapLocation(client, scope, input), message);
    assert.equal(calls.length, 1);
  }
});
