import assert from 'node:assert/strict';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { publishEventMap } from '../src/lib/event-maps.ts';
import type { MapTemplateFile } from '../src/domain/map-template-file.ts';

const owner = '10000000-0000-4000-8000-000000000001';
const other = '20000000-0000-4000-8000-000000000001';
const teamId = '10000000-0000-4000-8000-000000000002';
const eventId = '10000000-0000-4000-8000-000000000003';
const operationId = '10000000-0000-4000-8000-000000000004';
const file: MapTemplateFile = { format: 'stallrun.map-template.v1', name: '原始地图', numbering: { format: 'hyphenated', numberWidth: 2 },
  cells: [{ id: 'booth', prefix: 'A', number: 1, split: 'single', geometry: { x: .1, y: .1, width: .1, height: .1 } }],
  background: { name: 'map.png', width: 30, height: 20, opacity: .5 } };
const input = () => ({ teamId, eventId, operationId, expectedUserId: owner, file: structuredClone(file),
  location: { venueId: 'venue', hallId: 'hall', hallName: '東１２３' },
  image: { name: 'map.png', width: 30, height: 20, blob: new Blob(['original image'], { type: 'image/png' }) } });
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
};

function fixture() {
  const state = { userId: owner, token: 'original-owner-token', runtimeToken: 'later-sdk-token',
    onAuth: undefined as (() => Promise<void> | void) | undefined,
    onUpload: undefined as (() => Promise<void> | void) | undefined,
    onPublish: undefined as (() => Promise<void> | void) | undefined };
  const calls: { path: string; bearer: string | null; body: unknown }[] = [];
  const client = createClient('https://example.test', 'test-key', {
    accessToken: async () => state.runtimeToken,
    global: { fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      calls.push({ path, bearer: new Headers(init?.headers).get('authorization'), body: init?.body });
      if (path.startsWith('/storage/')) {
        await state.onUpload?.();
        return Response.json({ Id: 'image', Key: 'image' });
      }
      await state.onPublish?.();
      return Response.json({ id: 'published', hall_id: 'hall', booth_count: 1, revision: '1' });
    } },
  });
  // The real SDK still resolves runtimeToken at dispatch, independently of the owner's session snapshot.
  Object.defineProperty(client, 'auth', { value: { getSession: async () => {
    const session = { user: { id: state.userId, is_anonymous: false }, access_token: state.token };
    await state.onAuth?.();
    return { data: { session }, error: null };
  } } });
  return { client, state, calls };
}

test('publication rejects the wrong initiating account and an already aborted operation before any request', async () => {
  const { client, state, calls } = fixture();
  state.userId = other;
  await assert.rejects(publishEventMap(client, input()), /账号已变化/u);
  state.userId = owner;
  const controller = new AbortController(); controller.abort();
  await assert.rejects(publishEventMap(client, input(), controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});

test('publication upload and final RPC use the initiating bearer rather than the SDK default token', async () => {
  const { client, state, calls } = fixture();
  state.onUpload = () => { state.runtimeToken = 'another-sdk-token'; };
  const published = await publishEventMap(client, input());
  assert.equal(published.id, 'published');
  assert.deepEqual(calls.map(call => call.bearer), ['Bearer original-owner-token', 'Bearer original-owner-token']);
  assert.equal(calls[1].path, '/rest/v1/rpc/publish_event_map');
});

test('an account switch after an image upload prevents the final publication RPC', async () => {
  const { client, state, calls } = fixture();
  state.onUpload = () => { state.userId = other; };
  await assert.rejects(publishEventMap(client, input()), /账号已变化/u);
  assert.equal(calls.length, 1);
  assert.match(calls[0].path, /^\/storage\//u);
});

test('cancelling an in-flight image upload prevents publication after upload resolves', async () => {
  const { client, state, calls } = fixture();
  const entered = deferred(), release = deferred(), controller = new AbortController();
  state.onUpload = async () => { entered.resolve(); await release.promise; };
  const pending = publishEventMap(client, input(), controller.signal);
  await entered.promise; controller.abort(); release.resolve();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(calls.length, 1);
});

test('publication finishing after account change or cancellation does not return a stale result', async () => {
  for (const cancel of [false, true]) {
    const { client, state, calls } = fixture();
    const controller = new AbortController();
    state.onPublish = () => { if (cancel) controller.abort(); else state.userId = other; };
    await assert.rejects(publishEventMap(client, input(), controller.signal));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].bearer, 'Bearer original-owner-token');
  }
});

test('publication snapshots map, scope, location and image metadata before its first authentication await', async () => {
  const { client, state, calls } = fixture();
  const entered = deferred(), release = deferred();
  let first = true;
  state.onAuth = async () => { if (first) { first = false; entered.resolve(); await release.promise; } };
  const mutable = input();
  const pending = publishEventMap(client, mutable);
  await entered.promise;
  Object.assign(mutable, { teamId: other, eventId: other, operationId: other, expectedUserId: other });
  Object.assign(mutable.file, { name: 'changed map' });
  Object.assign(mutable.file.numbering, { numberWidth: 4 });
  Object.assign(mutable.location, { hallName: 'changed hall' });
  Object.assign(mutable.image, { width: 900, name: 'changed.png', blob: new Blob(['changed']) });
  release.resolve();
  await pending;
  assert.match(calls[0].path, new RegExp(`${teamId}/${eventId}/${operationId}$`, 'u'));
  const payload = JSON.parse(String(calls[1].body));
  assert.equal(payload.p_team_id, teamId);
  assert.equal(payload.p_event_id, eventId);
  assert.equal(payload.p_operation_id, operationId);
  assert.equal(payload.p_name, file.name);
  assert.equal(payload.p_rules.numberWidth, 2);
  assert.equal(payload.p_hall_name, '東１２３');
});
