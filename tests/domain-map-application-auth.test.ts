import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { applyMapTemplateRevision } from '../src/lib/map-management.ts';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000001';
const teamId = '10000000-0000-4000-8000-000000000002';
const eventId = '10000000-0000-4000-8000-000000000003';
const operationId = '10000000-0000-4000-8000-000000000004';
const venueId = '10000000-0000-4000-8000-000000000005';
const hallId = '10000000-0000-4000-8000-000000000006';
const templateId = '10000000-0000-4000-8000-000000000007';
const mapId = '10000000-0000-4000-8000-000000000008';
const eventDay = '2026-11-13';
const now = '2026-11-12T06:00:00Z';
const scope = { userId: owner, teamId, eventId, localScope: 'team:activity' };
const application = { hallId, templateId, templateRevision: 2, expectedConfigurationRevision: 1, operationId, eventDay };
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};

function fixture() {
  const state = { userId: owner, token: 'original-owner-token', runtimeToken: 'sdk-default-token',
    onAuth: undefined as (() => Promise<void> | void) | undefined,
    onApply: undefined as (() => Promise<void> | void) | undefined };
  const calls: { path: string; bearer: string | null; body: unknown }[] = [];
  const client = createClient('https://example.test', 'test-key', {
    accessToken: async () => state.runtimeToken,
    global: { fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      calls.push({ path, bearer: new Headers(init?.headers).get('authorization'), body: JSON.parse(String(init?.body)) });
      await state.onApply?.();
      return Response.json({
        team_id: teamId, event_id: eventId, event_day: eventDay, hall_id: hallId, hall_name: '東１２３', venue_id: venueId, venue_name: '東京ビッグサイト',
        configuration_revision: 2, draft_id: null, draft_revision: null, draft_name: null, draft: null,
        source_template_id: templateId, source_template_revision: 2, source_template_name: '东厅模板', source_applied_at: now,
        published_map_id: mapId, updated_at: now, updated_by: owner, booth_count: 4, map_revision: '15',
      });
    } },
  });
  Object.defineProperty(client, 'auth', { value: { getSession: async () => {
    const session = { user: { id: state.userId, is_anonymous: false }, access_token: state.token };
    await state.onAuth?.();
    return { data: { session }, error: null };
  } } });
  return { client, state, calls };
}

const expectedCommand = {
  path: '/rest/v1/rpc/apply_activity_map_copy_for_day',
  bearer: 'Bearer original-owner-token',
  body: { p_team_id: teamId, p_event_id: eventId, p_hall_id: hallId, p_source_id: templateId, p_source_revision: 2,
    p_expected_configuration_revision: 1, p_operation_id: operationId, p_event_day: eventDay },
};

test('applying an activity map rejects the wrong account and an already aborted signal before dispatch', async () => {
  const { client, state, calls } = fixture();
  state.userId = other;
  await assert.rejects(applyMapTemplateRevision(client, scope, application), /账号已变化/u);
  state.userId = owner;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(applyMapTemplateRevision(client, scope, application, controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('applying uses the initiating bearer on one RPC and returns the active map ID', async () => {
  const { client, calls } = fixture();
  const result = await applyMapTemplateRevision(client, scope, application);
  assert.equal(result.publishedMapId, mapId);
  assert.equal(result.draft, undefined);
  assert.deepEqual(calls, [expectedCommand]);
});

test('applying never returns a stale result after an account change or cancellation', async () => {
  for (const cancel of [false, true]) {
    const { client, state, calls } = fixture();
    const controller = new AbortController();
    state.onApply = () => {
      if (cancel) controller.abort();
      else state.userId = other;
    };
    const result = applyMapTemplateRevision(client, scope, application, controller.signal);
    if (cancel) await assert.rejects(result, { name: 'AbortError' });
    else await assert.rejects(result, /账号已变化/u);
    assert.deepEqual(calls, [expectedCommand]);
  }
});

test('applying snapshots the exact source, destination, revision and operation before authentication awaits', async () => {
  const { client, state, calls } = fixture();
  const entered = deferred(), release = deferred();
  state.onAuth = async () => { entered.resolve(); await release.promise; };
  const mutableScope = { ...scope };
  const mutableApplication = { ...application };
  const pending = applyMapTemplateRevision(client, mutableScope, mutableApplication);
  await entered.promise;
  Object.assign(mutableScope, { teamId: other, eventId: other, userId: other });
  Object.assign(mutableApplication, { hallId: other, templateId: other, operationId: other, templateRevision: 99,
    expectedConfigurationRevision: 98, eventDay: '2026-11-14' });
  release.resolve();
  assert.equal((await pending).publishedMapId, mapId);
  assert.deepEqual(calls, [expectedCommand]);
});
