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

test('backend last-location refusals surface the exact keep-one guidance', async () => {
  const venue = fixture(() => ({ removed: false, reason: 'last_venue', kind: 'venue' }));
  await assert.rejects(locations.detachActivityMapLocation(venue.client, scope, { ...input, kind: 'venue' }),
    { message: '活动至少需保留 1 个关联会场，请先追加其他会场后再移除。' });
  assert.equal(venue.calls.length, 1);
  const hall = fixture(() => ({ removed: false, reason: 'last_hall' }));
  await assert.rejects(locations.detachActivityMapLocation(hall.client, scope, input),
    { message: '活动至少需保留 1 个关联展厅，请先追加其他展厅后再移除。' });
  assert.equal(hall.calls.length, 1);
});

test('the shared removal guard blocks the last venue or hall and allows removal once another exists', () => {
  assert.deepEqual(locations.getActivityLocationRemovalGuard('venue', { venueCount: 1, hallCount: 5 }),
    { allowed: false, reason: locations.LAST_ACTIVITY_VENUE_MESSAGE });
  assert.deepEqual(locations.getActivityLocationRemovalGuard('venue', { venueCount: 0, hallCount: 0 }),
    { allowed: false, reason: locations.LAST_ACTIVITY_VENUE_MESSAGE });
  assert.deepEqual(locations.getActivityLocationRemovalGuard('venue', { venueCount: 2, hallCount: 1 }), { allowed: true });
  assert.deepEqual(locations.getActivityLocationRemovalGuard('hall', { venueCount: 3, hallCount: 1 }),
    { allowed: false, reason: locations.LAST_ACTIVITY_HALL_MESSAGE });
  assert.deepEqual(locations.getActivityLocationRemovalGuard('hall', { venueCount: 1, hallCount: 2 }), { allowed: true });
  assert.match(locations.LAST_ACTIVITY_VENUE_MESSAGE, /至少需保留 1 个关联会场/);
  assert.match(locations.LAST_ACTIVITY_HALL_MESSAGE, /至少需保留 1 个关联展厅/);
});

test('a venue can be detached only if an associated hall survives or the activity has none', () => {
  const guard = (hallCount: number, venueHallCount: number) =>
    locations.getActivityLocationRemovalGuard('venue', { venueCount: 2, hallCount, venueHallCount });
  assert.deepEqual(guard(1, 1), { allowed: false, reason: '该会场包含当前活动全部已关联展厅，请先为其他会场关联展厅后再移除。' });
  assert.deepEqual(guard(3, 2), { allowed: true });
  assert.deepEqual(guard(0, 0), { allowed: true });
});

test('removal counts distinct active hall and venue associations across all days and independent drafts', () => {
  const catalog = { venues: [{ id: 'v1' }, { id: 'empty' }, { id: 'ghost-parent' }], halls: [
    { id: 'h1', venue_id: 'v1' }, { id: 'draft-hall', venue_id: 'empty' },
    { id: 'orphan', venue_id: 'archived-venue' },
  ] };
  const directory = locations.activityRemovalDirectory(catalog, [], ['h1', 'h1', 'archived-hall', 'orphan']);
  assert.equal(locations.getActivityLocationRemovalGuard('hall', directory, 'h1').allowed, false);
  assert.equal(locations.getActivityLocationRemovalGuard('venue', directory, 'v1').allowed, false);
  assert.equal(locations.getActivityLocationRemovalGuard('hall', directory, 'archived-hall').allowed, true);
  const withStandaloneVenue = locations.activityRemovalDirectory(catalog, [{ id: 'empty' }], ['h1', 'h1']);
  assert.equal(locations.getActivityLocationRemovalGuard('venue', withStandaloneVenue, 'v1').reason, locations.VENUE_WITH_ALL_HALLS_MESSAGE);
  const withDraft = locations.activityRemovalDirectory(catalog, [], ['h1', 'draft-hall']);
  assert.equal(locations.getActivityLocationRemovalGuard('venue', withDraft, 'v1').allowed, true);
});

test('permission and version failures give actionable messages without issuing another request', async () => {
  for (const [code, message] of [['42501', /无权/], ['PT409', /重新读取/]] as const) {
    const { client, calls } = fixture(() => ({}), { code });
    await assert.rejects(locations.detachActivityMapLocation(client, scope, input), message);
    assert.equal(calls.length, 1);
  }
});
