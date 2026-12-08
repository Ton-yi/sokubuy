import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import { CloudMapDraftConflict, CloudMapDraftLocationError, CloudMapDraftTimeoutError, decodeCloudMapDraftRow, deleteHallMapBackground, loadCloudMapDraftImage, loadCloudMapDrafts, loadCloudMapDraftVersions, loadHallMapBackgrounds, migrateLocalMapDrafts, saveCloudMapDraft, type CloudMapScope } from '../src/lib/cloud-map-drafts.ts';
import type { MapDraft } from '../src/lib/map-drafts.ts';

const userId = '10000000-0000-4000-8000-000000000001';
const teamId = '10000000-0000-4000-8000-000000000002';
const eventId = '10000000-0000-4000-8000-000000000003';
const id = '10000000-0000-4000-8000-000000000004';
const second = '10000000-0000-4000-8000-000000000005';
const third = '10000000-0000-4000-8000-000000000006';
const scope: CloudMapScope = { userId, teamId, localScope: 'test:template' };
const savedAt = '2026-11-06T06:00:00.000Z';
const file: MapTemplateFile = { format: MAP_TEMPLATE_FILE_FORMAT, name: '地图', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [] };

type Params = Record<string, unknown>;
type Response = { data: unknown; error: { code?: string; message?: string; details?: string | null } | null; count?: number };
function fakeClient(onRpc?: (name: string, args: Params) => Response | undefined, accountId = userId) {
  const rpcCalls: { name: string; args: Params; headers: Record<string, string> }[] = [];
  const uploads: { bucket: string; path: string; blob: Blob; options: Params }[] = [];
  const downloads: string[] = [];
  const signRequests: { bucket: string; paths: string[]; expires: number; headers: Record<string, string> }[] = [];
  const client = {
    auth: { async getSession() { return { data: { session: { user: { id: accountId, is_anonymous: false }, access_token: 'test-owner-bearer' } }, error: null }; } },
    rpc(name: string, args: Params) {
      const headers: Record<string, string> = {};
      rpcCalls.push({ name, args, headers });
      const response = onRpc?.(name, args) ?? {
        data: { id: args.p_draft_id, revision: Number(args.p_expected_revision) + 1, file: args.p_file,
          location: args.p_location, image_hash: args.p_image_hash, image_path: args.p_image_path,
          ...metadata(args.p_event_id as string | null, args.p_location), saved_by: accountId, team_id: args.p_team_id, saved_at: savedAt }, error: null,
      };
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
      async download(path: string) { downloads.push(path); return { data: null, error: { message: 'deliberate stop before image decode' } }; },
      async createSignedUrls(paths: string[], expires: number) {
        signRequests.push({ bucket, paths, expires, headers });
        return { data: paths.map(path => ({ path, signedUrl: 'https://storage.example/signed', error: null })), error: null };
      },
    }; return storage; } },
  } as unknown as SupabaseClient;
  return { client, rpcCalls, uploads, downloads, signRequests };
}

function metadata(context: string | null = null, location?: unknown) {
  const value = location as { venueId?: string; hallId?: string } | null;
  return { team_id: teamId, event_id: context, created_by: userId, saved_by: userId, created_at: savedAt,
    source_template_id: null, source_template_revision: null, source_applied_at: null,
    venue_id: value?.venueId ?? null, hall_id: value?.hallId ?? null };
}

function row(revision: number, imageHash?: string, context: string | null = null) {
  return { id, revision, file: imageHash ? { ...file, background: { name: '底图.png', width: 30, height: 20, opacity: .5 } } : file,
    location: null, image_hash: imageHash ?? null, image_path: imageHash ? `${teamId}/${teamId}/${context ?? 'template'}/${imageHash}` : null,
    ...metadata(context), saved_at: savedAt };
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
    ['stallrun-map-drafts', `${teamId}/${teamId}/template/${sha256}`, false],
    ['stallrun-map-drafts', `${teamId}/${teamId}/${eventId}/${sha256}`, false],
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

test('cloud version reads keep the exact event and draft context', async () => {
  const { client, rpcCalls } = fakeClient((name, args) => name.startsWith('list_') ? {
    data: name === 'list_map_drafts' ? [row(2, 'a'.repeat(64), args.p_event_id as string | null)] : [row(2, undefined, args.p_event_id as string | null), row(1, undefined, args.p_event_id as string | null)],
    count: name === 'list_map_drafts' ? 1 : 2, error: null,
  } : undefined);
  const activityScope = { ...scope, eventId };
  const [draft] = await loadCloudMapDrafts(client, activityScope);
  const versions = await loadCloudMapDraftVersions(client, activityScope, draft.id);
  assert.equal(draft.image, undefined);
  assert.equal(draft.imageHash, 'a'.repeat(64));
  assert.deepEqual(versions.map(version => version.revision), [2, 1]);
  assert.deepEqual(rpcCalls[1].args, { p_team_id: teamId, p_event_id: eventId, p_draft_id: id });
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
  const retry = await migrateLocalMapDrafts(client, scope, [{ ...legacy, id: third }], []);
  assert.deepEqual(retry.failedIds, [third]); // Keep the local file available to export.
  assert.equal(rpcCalls.filter(call => call.name === 'save_map_draft' && call.args.p_draft_id === third).length, 1);
  await assert.rejects(saveCloudMapDraft(client, scope, { id: third, revision: 1, file }), CloudMapDraftConflict);
});

test('shared drafts retain creator and exact template provenance while the editing account can differ', () => {
  const value = { ...row(2, undefined, eventId), source_template_id: second, source_template_revision: 7,
    source_applied_at: savedAt, saved_by: third };
  const decoded = decodeCloudMapDraftRow(value, { ...scope, userId: third, eventId });
  assert.equal(decoded.createdBy, userId);
  assert.equal(decoded.savedBy, third);
  assert.equal(decoded.teamId, teamId);
  assert.equal(decoded.eventId, eventId);
  assert.deepEqual(decoded.source, { templateId: second, templateRevision: 7, appliedAt: savedAt });
});

test('unregistered legacy location labels stay readable without pretending to be a cloud directory association', () => {
  const location = { venueId: second, venueName: '旧会场', hallId: third, hallName: '旧展厅' };
  const decoded = decodeCloudMapDraftRow({ ...row(1), location }, scope);
  assert.deepEqual(decoded.location, location);
  assert.equal(decoded.venueId, undefined);
  assert.equal(decoded.hallId, undefined);
  assert.throws(() => decodeCloudMapDraftRow({ ...row(1), location, venue_id: second, hall_id: id }, scope), /展厅/);
});

test('draft decoding rejects cross-team/event data, malformed authors, partial provenance and mismatched assets', () => {
  for (const invalid of [
    { ...row(1), team_id: third }, { ...row(1), event_id: eventId }, { ...row(1), created_by: '' },
    { ...row(1), source_template_id: second }, { ...row(1, 'a'.repeat(64)), image_path: `${userId}/${third}/template/${'a'.repeat(64)}` },
    { ...row(1, 'a'.repeat(64)), image_path: `${userId}/${teamId}/${eventId}/${'a'.repeat(64)}` },
    { ...row(1, 'a'.repeat(64)), image_path: `${userId}/${teamId}/template/${'b'.repeat(64)}` },
  ]) assert.throws(() => decodeCloudMapDraftRow(invalid, scope));
});

test('another member reads the original creator path and preserves that reference in an image-free save', async () => {
  const hash = 'a'.repeat(64), path = `${userId}/${teamId}/template/${hash}`;
  const editorScope = { ...scope, userId: second };
  const { client, rpcCalls, uploads, downloads } = fakeClient(undefined, second);
  const original = decodeCloudMapDraftRow({ ...row(2, hash), image_path: path }, editorScope);
  await assert.rejects(loadCloudMapDraftImage(client, editorScope, original), /底图/);
  assert.deepEqual(downloads, [path]);
  const saved = await saveCloudMapDraft(client, editorScope, { ...original, image: undefined });
  assert.equal(uploads.length, 0);
  assert.equal(rpcCalls[0].args.p_image_path, path);
  assert.equal(saved.imagePath, path);
  assert.equal(saved.createdBy, userId);
  assert.equal(saved.savedBy, second);
});

test('the hall library signs only same-team template images and retains the private reference for reuse', async () => {
  const hash = 'a'.repeat(64);
  const path = `${userId}/${teamId}/template/${hash}`;
  const background = { name: '旧底图.png', width: 30, height: 20, opacity: .5 };
  let imagePath = path;
  const { client, rpcCalls, signRequests } = fakeClient(() => ({
    data: [{ background, image_hash: hash, image_path: imagePath, saved_at: savedAt }], count: 1, error: null,
  }), second);
  const load = () => loadHallMapBackgrounds(client, { ...scope, eventId, userId: second }, third, new AbortController().signal);
  assert.deepEqual(await load(), [{ background, imageHash: hash, imagePath: path, previewUrl: 'https://storage.example/signed' }]);
  assert.deepEqual(rpcCalls[0].args, { p_team_id: teamId, p_hall_id: third });
  assert.deepEqual(signRequests, [{ bucket: 'stallrun-map-drafts', paths: [path], expires: 300, headers: { authorization: 'Bearer test-owner-bearer' } }]);
  for (const invalid of [`${userId}/${third}/template/${hash}`, `${userId}/${teamId}/${eventId}/${hash}`]) {
    imagePath = invalid;
    await assert.rejects(load, /范围/);
  }
  assert.equal(signRequests.length, 1);
});

test('background deletion verifies the exact team, hall and image returned by the removal command', async () => {
  const input = { hallId: third, imageHash: 'a'.repeat(64), operationId: id };
  const signal = new AbortController().signal;
  let responseHallId = third;
  const { client, rpcCalls, uploads, downloads } = fakeClient(name => name === 'delete_hall_map_background' ? {
    data: { teamId, hallId: responseHallId, imageHash: input.imageHash, removed: true }, error: null,
  } : undefined);
  await deleteHallMapBackground(client, scope, input, signal);
  assert.deepEqual(rpcCalls[0], { name: 'delete_hall_map_background', args: {
    p_team_id: teamId, p_hall_id: third, p_image_hash: input.imageHash, p_operation_id: id,
  }, headers: { authorization: 'Bearer test-owner-bearer' } });
  responseHallId = second;
  await assert.rejects(deleteHallMapBackground(client, scope, input, signal), /无法核对/);
  await assert.rejects(deleteHallMapBackground(client, { ...scope, eventId }, input, signal), /当前团队/);
  assert.equal(rpcCalls.length, 2);
  assert.equal(uploads.length + downloads.length, 0);
});

test('an activity can reference a source template asset but never an unrelated activity asset', async () => {
  const hash = 'c'.repeat(64), activityScope = { ...scope, eventId };
  const value = { ...row(1, hash, eventId), image_path: `${userId}/${teamId}/template/${hash}` };
  assert.equal(decodeCloudMapDraftRow(value, activityScope).imagePath, value.image_path);
  assert.throws(() => decodeCloudMapDraftRow({ ...value, image_path: `${userId}/${teamId}/${second}/${hash}` }, activityScope), /范围/);
  const { client, rpcCalls } = fakeClient();
  await assert.rejects(saveCloudMapDraft(client, scope, { id, revision: 0, file: value.file, imageHash: hash,
    imagePath: `${userId}/${teamId}/${eventId}/${hash}` }), /范围/);
  assert.equal(rpcCalls.length, 0);
});

test('shared image uploads always use the team canonical path and a missing-asset response invalidates its upload cache', async () => {
  let fail = true;
  const { client, uploads, rpcCalls } = fakeClient(name => {
    if (name === 'save_map_draft' && fail) { fail = false; return { data: null, error: { code: '23503' } }; }
  }, second);
  const image = { blob: new Blob(['shared retry fixture'], { type: 'image/png' }), name: '底图.png', width: 30, height: 20 };
  const hash = createHash('sha256').update('shared retry fixture').digest('hex');
  const input = { id, revision: 2, file: { ...file, background: { name: image.name, width: image.width, height: image.height, opacity: .5 } },
    image, imageHash: hash, imagePath: `${userId}/${teamId}/template/${hash}` };
  const editorScope = { ...scope, userId: second };
  await assert.rejects(saveCloudMapDraft(client, editorScope, input), /底图/);
  const saved = await saveCloudMapDraft(client, editorScope, input);
  assert.equal(uploads.length, 2);
  assert.ok(uploads.every(upload => upload.path === `${teamId}/${teamId}/template/${hash}`));
  assert.equal(rpcCalls[0].args.p_operation_id, rpcCalls[1].args.p_operation_id);
  assert.equal(saved.imagePath, `${teamId}/${teamId}/template/${hash}`);
  assert.equal(saved.revision, 3);
});

test('draft history refuses rows belonging to another draft or duplicate revision entries', async () => {
  for (const rows of [[{ ...row(1), id: second }], [row(1), row(1)]]) {
    const { client } = fakeClient(() => ({ data: rows, count: rows.length, error: null }));
    await assert.rejects(loadCloudMapDraftVersions(client, scope, id), /版本记录/);
  }
});

test('save_map_draft distinguishes 23503 venue/hall errors from missing background images and surfaces 57014 timeouts', async () => {
  const image = { blob: new Blob(['location-vs-image fixture'], { type: 'image/png' }), name: '底图.png', width: 30, height: 20 };
  const input = {
    id,
    revision: 0,
    file: { ...file, background: { name: image.name, width: image.width, height: image.height, opacity: .5 } },
    location: { venueId: second, venueName: '旧会场', hallId: third, hallName: '旧展厅' },
    image,
  };

  let mode: 'location_23503' | 'image_23503' | 'timeout_57014' | 'ok' = 'location_23503';
  const { client, uploads } = fakeClient(name => {
    if (name !== 'save_map_draft') return;
    if (mode === 'location_23503') {
      return { data: null, error: { code: '23503', message: 'Choose a cloud venue and hall from this team.' } };
    }
    if (mode === 'image_23503') {
      return { data: null, error: { code: '23503', message: 'The private map image is unavailable.' } };
    }
    if (mode === 'timeout_57014') {
      return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
    }
  });

  // Venue/hall 23503 throws CloudMapDraftLocationError and keeps the uploaded image cached (no redundant re-upload).
  await assert.rejects(
    saveCloudMapDraft(client, scope, input),
    err => err instanceof CloudMapDraftLocationError && /会场或展厅/.test(err.message),
  );
  assert.equal(uploads.length, 1);

  // Subsequent timeout 57014 reuses the cached upload and throws CloudMapDraftTimeoutError.
  mode = 'timeout_57014';
  await assert.rejects(
    saveCloudMapDraft(client, scope, input),
    err => err instanceof CloudMapDraftTimeoutError && /超时/.test(err.message),
  );
  assert.equal(uploads.length, 1);

  // Genuine image 23503 throws the background message and invalidates the upload cache so retry re-uploads.
  mode = 'image_23503';
  await assert.rejects(
    saveCloudMapDraft(client, scope, input),
    err => !(err instanceof CloudMapDraftLocationError) && err instanceof Error && /云端底图不可用/.test(err.message),
  );
  mode = 'ok';
  await saveCloudMapDraft(client, scope, input);
  assert.equal(uploads.length, 2);
});

test('booth ticks and interval ticks share the conflicted draft revision until a newer version opens', async () => {
  const { draftConflictGuard } = await import('../src/lib/cloud-map-drafts.ts');
  const guard = draftConflictGuard();
  const { client, rpcCalls } = fakeClient(() => ({ data: null, error: { code: '40001' } }));
  const autoSave = async () => {
    if (guard.has(scope, id, 3)) return;
    try { await saveCloudMapDraft(client, scope, { id, revision: 3, file }); }
    catch (error) {
      assert.ok(error instanceof CloudMapDraftConflict);
      guard.block(scope, id, 3);
    }
  };
  await autoSave();
  await autoSave();
  await autoSave();
  assert.equal(rpcCalls.length, 1);
  assert.equal(guard.has(scope, id, 4), false);
  assert.equal(guard.has({ ...scope, eventId }, id, 3), false);
});
