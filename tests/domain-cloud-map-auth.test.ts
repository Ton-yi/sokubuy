import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import { loadCloudMapDraftImage, loadCloudMapDrafts, loadCloudMapDraftVersions, reserveCloudMapPublication,
  saveCloudMapDraft, type CloudMapScope } from '../src/lib/cloud-map-drafts.ts';

const userId = '10000000-0000-4000-8000-000000000001';
const teamId = '10000000-0000-4000-8000-000000000002';
const id = '10000000-0000-4000-8000-000000000004';
const otherId = '20000000-0000-4000-8000-000000000001';
const publication = '10000000-0000-4000-8000-000000000007';
const scope: CloudMapScope = { userId, teamId, localScope: 'test:template' };
const file: MapTemplateFile = { format: MAP_TEMPLATE_FILE_FORMAT, name: '原始地图', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [] };
const withBackground = (): MapTemplateFile => ({ ...file, background: { name: 'map.png', width: 30, height: 20, opacity: .5 } });
type Params = Record<string, unknown>;
type Session = { user: { id: string; is_anonymous: boolean }; access_token: string };
const deferred = <T = void>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
};

function clientFixture() {
  const state = {
    session: { user: { id: userId, is_anonymous: false }, access_token: 'original-owner-token' } as Session | null,
    runtimeBearer: 'sdk-default-token',
    authCalls: 0,
    onAuth: undefined as undefined | ((call: number) => Promise<void> | void),
    onUpload: undefined as undefined | (() => Promise<void> | void),
    onRpc: undefined as undefined | ((name: string) => Promise<void> | void),
  };
  const rpcCalls: { name: string; args: Params; headers: Record<string, string>; dispatchedBearer?: string }[] = [];
  const uploads: { path: string; options: Params; dispatchedBearer?: string }[] = [];
  const downloads: { path: string; options: Params; parameters: Params; dispatchedBearer?: string }[] = [];
  const bearer = (headers: unknown) => new Headers(headers as HeadersInit | undefined).get('authorization') ?? state.runtimeBearer;
  const client = {
    auth: { async getSession() {
      const call = ++state.authCalls;
      const snapshot = structuredClone(state.session);
      await state.onAuth?.(call);
      return { data: { session: snapshot }, error: null };
    } },
    rpc(name: string, args: Params) {
      const record = { name, args: structuredClone(args), headers: {} as Record<string, string>, dispatchedBearer: undefined as string | undefined };
      rpcCalls.push(record);
      const query = {
        order: () => query, range: () => query, abortSignal: () => query,
        setHeader(key: string, value: string) { record.headers[key.toLowerCase()] = value; return query; },
        async then(resolve: (response: unknown) => unknown, reject: (error: unknown) => unknown) {
          try {
            record.dispatchedBearer = bearer(record.headers);
            await state.onRpc?.(name);
            const data = name.startsWith('list_') ? [] : name === 'reserve_map_draft_publication' ? publication : {
              id: args.p_draft_id, revision: Number(args.p_expected_revision) + 1, file: args.p_file,
              location: args.p_location, image_hash: args.p_image_hash, image_path: args.p_image_path, team_id: args.p_team_id, event_id: args.p_event_id,
              created_by: userId, saved_by: userId, created_at: '2026-11-09T06:00:00Z', saved_at: '2026-11-09T06:00:00Z',
              venue_id: (args.p_location as { venueId?: string } | null)?.venueId ?? null,
              hall_id: (args.p_location as { hallId?: string } | null)?.hallId ?? null,
              source_template_id: null, source_template_revision: null, source_applied_at: null,
            };
            return resolve({ data, error: null, count: Array.isArray(data) ? data.length : undefined });
          } catch (error) { return reject(error); }
        },
      };
      return query;
    },
    storage: { from() { const headers: Record<string, string> = {}; const bucket = {
      setHeader(key: string, value: string) { headers[key.toLowerCase()] = value; return bucket; },
      async upload(path: string, _blob: Blob, options: Params) {
        uploads.push({ path, options, dispatchedBearer: bearer(options.headers ?? headers) });
        await state.onUpload?.();
        return { data: { path }, error: null };
      },
      async download(path: string, options: Params, parameters: Params) {
        downloads.push({ path, options, parameters, dispatchedBearer: bearer(parameters.headers ?? headers) });
        return { data: null, error: { message: 'download deliberately stopped before image decoding' } };
      },
    }; return bucket; } },
  } as unknown as SupabaseClient;
  return { client, state, rpcCalls, uploads, downloads };
}

const assertAbort = (error: unknown) => error instanceof Error && error.name === 'AbortError';

test('all cloud map entry points reject a mismatched, anonymous or missing account before dispatch', async () => {
  for (const account of ['mismatch', 'anonymous', 'missing']) {
    const fixture = clientFixture();
    fixture.state.session = account === 'missing' ? null : {
      user: { id: account === 'anonymous' ? userId : otherId, is_anonymous: account === 'anonymous' }, access_token: 'wrong-token',
    };
    const operations = [
      () => loadCloudMapDrafts(fixture.client, scope),
      () => loadCloudMapDraftVersions(fixture.client, scope, id),
      () => saveCloudMapDraft(fixture.client, scope, { id, revision: 0, file }),
      () => reserveCloudMapPublication(fixture.client, scope, id, 1),
      () => loadCloudMapDraftImage(fixture.client, scope, { file: withBackground(), imageHash: 'a'.repeat(64) }),
    ];
    for (const operation of operations) await assert.rejects(operation);
    assert.equal(fixture.rpcCalls.length, 0);
    assert.equal(fixture.uploads.length, 0);
    assert.equal(fixture.downloads.length, 0);
  }
});

test('an already aborted signal prevents RPC, upload and download across every map entry point', async () => {
  const fixture = clientFixture();
  const controller = new AbortController();
  controller.abort();
  for (const operation of [
    () => loadCloudMapDrafts(fixture.client, scope, controller.signal),
    () => loadCloudMapDraftVersions(fixture.client, scope, id, controller.signal),
    () => saveCloudMapDraft(fixture.client, scope, { id, revision: 0, file }, controller.signal),
    () => reserveCloudMapPublication(fixture.client, scope, id, 1, controller.signal),
    () => loadCloudMapDraftImage(fixture.client, scope, { file: withBackground(), imageHash: 'a'.repeat(64) }, controller.signal),
  ]) await assert.rejects(operation, assertAbort);
  assert.equal(fixture.rpcCalls.length + fixture.uploads.length + fixture.downloads.length, 0);
});

test('account change during image hashing prevents both upload and draft save', async () => {
  const fixture = clientFixture();
  const entered = deferred(), release = deferred();
  class DelayedBlob extends Blob {
    async arrayBuffer(): Promise<ArrayBuffer> { entered.resolve(); await release.promise; return super.arrayBuffer(); }
  }
  const image = { blob: new DelayedBlob(['fixture bytes'], { type: 'image/png' }), name: 'map.png', width: 30, height: 20 };
  const pending = saveCloudMapDraft(fixture.client, scope, { id, revision: 0, file: withBackground(), image });
  await entered.promise;
  fixture.state.session = { user: { id: otherId, is_anonymous: false }, access_token: 'other-token' };
  release.resolve();
  await assert.rejects(pending);
  assert.equal(fixture.uploads.length, 0);
  assert.equal(fixture.rpcCalls.length, 0);
});

test('account change or cancellation while upload awaits prevents a following draft RPC', async () => {
  for (const abort of [false, true]) {
    const fixture = clientFixture();
    const entered = deferred(), release = deferred();
    const controller = new AbortController();
    fixture.state.onUpload = async () => { entered.resolve(); await release.promise; };
    const image = { blob: new Blob(['unique image bytes'], { type: 'image/png' }), name: 'map.png', width: 30, height: 20 };
    const pending = saveCloudMapDraft(fixture.client, scope, { id, revision: 0, file: withBackground(), image }, controller.signal);
    await entered.promise;
    if (abort) controller.abort();
    else fixture.state.session = { user: { id: otherId, is_anonymous: false }, access_token: 'other-token' };
    release.resolve();
    if (abort) await assert.rejects(pending, assertAbort);
    else await assert.rejects(pending);
    assert.equal(fixture.uploads.length, 1);
    assert.equal(fixture.rpcCalls.length, 0);
  }
});

test('RPC and storage requests pin the original owner bearer despite later SDK token replacement', async () => {
  const fixture = clientFixture();
  fixture.state.onAuth = call => {
    if (call === 1) {
      fixture.state.session = { user: { id: userId, is_anonymous: false }, access_token: 'refreshed-owner-token' };
      fixture.state.runtimeBearer = 'replacement-sdk-token';
    }
  };
  const image = { blob: new Blob(['pinned image bytes'], { type: 'image/png' }), name: 'map.png', width: 30, height: 20 };
  await saveCloudMapDraft(fixture.client, scope, { id, revision: 0, file: withBackground(), image });
  assert.equal(fixture.uploads[0].dispatchedBearer, 'Bearer original-owner-token');
  assert.equal(fixture.rpcCalls[0].dispatchedBearer, 'Bearer original-owner-token');

  for (const operation of [
    () => loadCloudMapDrafts(fixture.client, scope),
    () => loadCloudMapDraftVersions(fixture.client, scope, id),
    () => reserveCloudMapPublication(fixture.client, scope, id, 1),
  ]) {
    fixture.state.session = { user: { id: userId, is_anonymous: false }, access_token: 'original-owner-token' };
    await operation();
    assert.equal(fixture.rpcCalls.at(-1)?.dispatchedBearer, 'Bearer original-owner-token');
  }
  fixture.state.session = { user: { id: userId, is_anonymous: false }, access_token: 'original-owner-token' };
  await assert.rejects(loadCloudMapDraftImage(fixture.client, scope, { file: withBackground(), imageHash: 'a'.repeat(64) }));
  assert.equal(fixture.downloads[0].dispatchedBearer, 'Bearer original-owner-token');
});

test('a request finishing after abort or account switch never returns its result', async () => {
  for (const abort of [false, true]) {
    const fixture = clientFixture();
    const entered = deferred(), release = deferred();
    const controller = new AbortController();
    fixture.state.onRpc = async () => { entered.resolve(); await release.promise; };
    const pending = reserveCloudMapPublication(fixture.client, scope, id, 1, controller.signal);
    await entered.promise;
    if (abort) controller.abort();
    else fixture.state.session = null;
    release.resolve();
    if (abort) await assert.rejects(pending, assertAbort);
    else await assert.rejects(pending);
    assert.equal(fixture.rpcCalls.length, 1);
    assert.equal(fixture.rpcCalls[0].dispatchedBearer, 'Bearer original-owner-token');
  }
});

test('save snapshots nested file, location and scope before awaiting authentication', async () => {
  const fixture = clientFixture();
  const entered = deferred(), release = deferred();
  fixture.state.onAuth = async call => { if (call === 1) { entered.resolve(); await release.promise; } };
  const mutableScope = { ...scope };
  const mutableFile = structuredClone(withBackground());
  const originalBlob = new Blob(['snapshot image bytes'], { type: 'image/png' });
  const image = { blob: originalBlob, name: 'map.png', width: 30, height: 20 };
  const location = { venueId: '10000000-0000-4000-8000-000000000010', venueName: '東京ビッグサイト',
    hallId: '10000000-0000-4000-8000-000000000011', hallName: '東１２３' };
  const input = { id, revision: 0, file: mutableFile, location, image };
  const pending = saveCloudMapDraft(fixture.client, mutableScope, input);
  await entered.promise;
  Object.assign(mutableScope, { userId: otherId, teamId: otherId, eventId: otherId, localScope: 'changed' });
  Object.assign(input, { id: otherId, revision: 42 });
  Object.assign(mutableFile, { name: '后来修改的地图' });
  Object.assign(mutableFile.numbering, { numberWidth: 4 });
  Object.assign(location, { venueName: 'changed venue', hallName: 'changed hall' });
  Object.assign(image, { blob: new Blob(['later image bytes'], { type: 'image/png' }), width: 900, name: 'later.png' });
  release.resolve();
  const saved = await pending;
  const args = fixture.rpcCalls[0].args;
  assert.equal(args.p_draft_id, id);
  assert.equal(args.p_expected_revision, 0);
  assert.equal(args.p_team_id, teamId);
  assert.equal(args.p_event_id, null);
  assert.equal((args.p_file as MapTemplateFile).name, '原始地图');
  assert.equal((args.p_file as MapTemplateFile).numbering.numberWidth, 2);
  assert.equal((args.p_location as typeof location).venueName, '東京ビッグサイト');
  assert.equal((args.p_location as typeof location).hallName, '東１２３');
  assert.equal(fixture.uploads.length, 1);
  assert.equal(saved.image?.blob, originalBlob);
  assert.equal(saved.image?.width, 30);
  assert.equal(saved.image?.name, 'map.png');
  assert.equal(saved.scope, scope.localScope);
});
