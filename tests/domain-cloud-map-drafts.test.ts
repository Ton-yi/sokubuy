import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import { CloudMapDraftConflict, loadCloudMapDrafts, loadCloudMapDraftVersions, migrateLocalMapDrafts, reserveCloudMapPublication, saveCloudMapDraft, type CloudMapScope } from '../src/lib/cloud-map-drafts.ts';
import type { MapDraft } from '../src/lib/map-drafts.ts';

const userId = '10000000-0000-4000-8000-000000000001';
const teamId = '10000000-0000-4000-8000-000000000002';
const eventId = '10000000-0000-4000-8000-000000000003';
const id = '10000000-0000-4000-8000-000000000004';
const second = '10000000-0000-4000-8000-000000000005';
const third = '10000000-0000-4000-8000-000000000006';
const publicationId = '10000000-0000-4000-8000-000000000007';
const scope: CloudMapScope = { userId, teamId, localScope: 'test:template' };
const savedAt = '2026-11-06T06:00:00.000Z';
const file: MapTemplateFile = { format: MAP_TEMPLATE_FILE_FORMAT, name: '地图', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [] };

type Params = Record<string, unknown>;
type Response = { data: unknown; error: { code?: string } | null; count?: number };
function fakeClient(onRpc?: (name: string, args: Params) => Response | undefined) {
  const rpcCalls: { name: string; args: Params; headers: Record<string, string> }[] = [];
  const uploads: { bucket: string; path: string; blob: Blob; options: Params }[] = [];
  const client = {
    auth: { async getSession() { return { data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'test-owner-bearer' } }, error: null }; } },
    rpc(name: string, args: Params) {
      const headers: Record<string, string> = {};
      rpcCalls.push({ name, args, headers });
      const response = onRpc?.(name, args) ?? (name === 'reserve_map_draft_publication' ? { data: publicationId, error: null } : {
        data: { id: args.p_draft_id, revision: Number(args.p_expected_revision) + 1, file: args.p_file,
          location: args.p_location, image_hash: args.p_image_hash, saved_at: savedAt }, error: null,
      });
      const query = Object.assign(Promise.resolve(response), {
        order: () => query, range: () => query, abortSignal: () => query,
        setHeader: (name: string, value: string) => { headers[name.toLowerCase()] = value; return query; },
      });
      return query;
    },
    storage: { from(bucket: string) { const headers: Record<string, string> = {}; const storage = {
      setHeader(name: string, value: string) { headers[name.toLowerCase()] = value; return storage; },
      async upload(path: string, blob: Blob, options: Params) {
        uploads.push({ bucket, path, blob, options: { ...options, headers: { ...headers, ...options.headers as Record<string, string> } } });
        return { data: { path }, error: null };
      },
    }; return storage; } },
  } as unknown as SupabaseClient;
  return { client, rpcCalls, uploads };
}

function row(revision: number, imageHash?: string) {
  return { id, revision, file: imageHash ? { ...file, background: { name: '底图.png', width: 30, height: 20, opacity: .5 } } : file,
    location: null, image_hash: imageHash ?? null, saved_at: savedAt };
}

test('cloud draft save derives an exact replay ID from the snapshot, revision and scope', async () => {
  const { client, rpcCalls } = fakeClient();
  const input = { id, revision: 0, file };
  const saved = await saveCloudMapDraft(client, scope, input);
  await saveCloudMapDraft(client, scope, { ...input, file: { ...file, numbering: { numberWidth: 2, format: 'hyphenated' } } });
  await saveCloudMapDraft(client, scope, { ...input, file: { ...file, name: '第二版地图' } });
  await saveCloudMapDraft(client, scope, { ...input, revision: 1 });
  await saveCloudMapDraft(client, { ...scope, eventId }, input);
  assert.equal(saved.revision, 1);
  assert.equal(saved.savedAt, savedAt);
  assert.equal(rpcCalls[0].args.p_event_id, null);
  assert.equal(rpcCalls[0].args.p_image_hash, null);
  assert.equal(rpcCalls[0].args.p_operation_id, rpcCalls[1].args.p_operation_id);
  assert.equal(new Set(rpcCalls.map(call => call.args.p_operation_id)).size, 4);
  assert.equal(rpcCalls[4].args.p_event_id, eventId);
});

test('content-addressed cloud images are uploaded once in the same draft scope and preserved by reference', async () => {
  const { client, rpcCalls, uploads } = fakeClient();
  const image = { blob: new Blob(['image bytes fixture'], { type: 'image/png' }), name: '底图.png', width: 30, height: 20 };
  const input = { id, revision: 0, file: { ...file, background: { name: image.name, width: image.width, height: image.height, opacity: .5 } }, image };
  const saved = await saveCloudMapDraft(client, scope, input);
  await saveCloudMapDraft(client, scope, { ...input, revision: 1 });
  await saveCloudMapDraft(client, scope, { ...input, revision: 2, image: undefined, imageHash: saved.imageHash });
  await saveCloudMapDraft(client, { ...scope, eventId }, input);
  const sha256 = createHash('sha256').update('image bytes fixture').digest('hex');
  assert.equal(saved.imageHash, sha256);
  assert.deepEqual(uploads.map(upload => [upload.bucket, upload.path, upload.options.upsert]), [
    ['stallrun-map-drafts', `${userId}/${teamId}/template/${sha256}`, false],
    ['stallrun-map-drafts', `${userId}/${teamId}/${eventId}/${sha256}`, false],
  ]);
  assert.ok(rpcCalls.every(call => call.args.p_image_hash === sha256));
});

test('cloud draft save and history preserve groups and include them in replay identity', async () => {
  const grouped: MapTemplateFile = { ...file,
    cells: [0, 1].map(index => ({ id: `cell-${index}`, prefix: 'A', number: index + 1, split: 'single',
      geometry: { x: index / 2, y: 0, width: .5, height: 1 } })),
    groups: [{ id: 'row', name: '东侧一列', cellIds: ['cell-1', 'cell-0'] }],
  };
  const { client, rpcCalls } = fakeClient(name => name.startsWith('list_')
    ? { data: [{ ...row(1), file: grouped }], count: 1, error: null } : undefined);
  assert.deepEqual((await saveCloudMapDraft(client, scope, { id, revision: 0, file: grouped })).file, grouped);
  await saveCloudMapDraft(client, scope, { id, revision: 0, file: { ...grouped, groups: [{ ...grouped.groups![0], name: '第二列' }] } });
  assert.notEqual(rpcCalls[0].args.p_operation_id, rpcCalls[1].args.p_operation_id);
  assert.deepEqual((await loadCloudMapDraftVersions(client, scope, id))[0].file.groups, grouped.groups);
});

test('cloud versions and publication reservation keep the exact event and draft context', async () => {
  const { client, rpcCalls } = fakeClient(name => name.startsWith('list_') ? {
    data: name === 'list_map_drafts' ? [row(2, 'a'.repeat(64))] : [row(2), row(1)],
    count: name === 'list_map_drafts' ? 1 : 2, error: null,
  } : undefined);
  const activityScope = { ...scope, eventId };
  const [draft] = await loadCloudMapDrafts(client, activityScope);
  const versions = await loadCloudMapDraftVersions(client, activityScope, draft.id);
  const operation = await reserveCloudMapPublication(client, activityScope, draft.id, draft.revision);
  assert.equal(draft.image, undefined);
  assert.equal(draft.imageHash, 'a'.repeat(64));
  assert.deepEqual(versions.map(version => version.revision), [2, 1]);
  assert.equal(operation, publicationId);
  assert.deepEqual(rpcCalls[2].args, { p_team_id: teamId, p_event_id: eventId, p_draft_id: id, p_expected_revision: 2 });
});

test('legacy migration never overwrites an existing cloud draft and isolates per-draft failures', async () => {
  const { client, rpcCalls } = fakeClient((name, args) => {
    if (name === 'list_map_drafts') return { data: [row(2)], count: 1, error: null };
    if (args.p_draft_id === third) return { data: null, error: { code: '40001' } };
  });
  const [existing] = await loadCloudMapDrafts(client, scope);
  const legacy: MapDraft = { scope: scope.localScope, id, revision: 6, file };
  const result = await migrateLocalMapDrafts(client, scope, [legacy, { ...legacy, id: second }, { ...legacy, id: third },
    { ...legacy, id: eventId, scope: 'outside-scope' }], [existing]);
  assert.deepEqual(result.drafts.map(draft => [draft.id, draft.revision]), [[id, 2], [second, 1]]);
  assert.deepEqual(result.failedIds, [third]);
  assert.deepEqual(rpcCalls.filter(call => call.name === 'save_map_draft').map(call => [call.args.p_draft_id, call.args.p_expected_revision]), [[second, 0], [third, 0]]);
  await assert.rejects(saveCloudMapDraft(client, scope, { id: third, revision: 1, file }), CloudMapDraftConflict);
});
