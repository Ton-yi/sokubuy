import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { MediaConfig } from '../supabase/functions/_shared/s3-media.ts';
import { MemberRpcFailure } from '../src/lib/member-operations.ts';
import * as uxLabNotes from '../src/lib/ux-lab-notes.ts';
import {
  PERSONAL_EVENT_NOTE_BUCKET,
  PERSONAL_NOTE_IMAGE_MAX_BYTES,
  PERSONAL_NOTE_MAX_CHARS,
  PERSONAL_NOTE_MAX_IMAGES,
  addPersonalNoteImages,
  buildPersonalEventNoteImagePath,
  clearPersonalEventNoteImageCache,
  countPersonalNoteChars,
  deletePersonalEventNote,
  forgetPersonalEventNoteImageUrls,
  isValidPersonalEventNoteImagePath,
  loadMyPersonalEventNotes,
  parsePersonalEventNote,
  peekSignedPersonalEventNoteImageUrl,
  removePersonalNoteImage,
  resolvePersonalNoteAction,
  savePersonalEventNote,
  signPersonalEventNoteImagePaths,
  validatePersonalNote,
  type PersonalEventNote,
  type PersonalEventNoteDraftImage,
} from '../src/lib/personal-event-notes.ts';

const { createMediaGatewayHandler } = await import(
  new URL('../supabase/functions/media-storage-gateway/index.ts', import.meta.url).href
);

const root = new URL('../', import.meta.url);
const ownerId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
const teamId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const eventId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const eventId2 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const ts = '2026-12-16T10:00:00Z';

const s3Config: MediaConfig = {
  provider: 's3',
  bucket: 'gateway-test',
  region: 'ap-northeast-1',
  accessKeyId: randomUUID(),
  secretAccessKey: randomUUID(),
  forcePathStyle: false,
  prefix: 'test',
  uploadTtl: 300,
  readTtl: 120,
};

function makePath(uid = ownerId, tid = teamId, eid = eventId, ext: 'jpg' | 'png' | 'webp' = 'webp') {
  return `${uid}/${tid}/${eid}/${randomUUID()}.${ext}`;
}

function makeNote(overrides: Partial<PersonalEventNote> = {}): PersonalEventNote {
  return {
    teamId,
    eventId,
    markdown: 'Booth A-01 priority list',
    images: [],
    revision: 1,
    createdAt: ts,
    updatedAt: ts,
    ...overrides,
  };
}

function createMockClient(activeUserId = ownerId) {
  let currentUserId = activeUserId;
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const fnCalls: Array<{ name: string; body: Record<string, unknown> }> = [];
  const hooks = {
    rpc(_name: string, _args: Record<string, unknown>): { data: unknown; error: { code: string } | null; status: number } {
      return { data: null, error: null, status: 200 };
    },
    invoke(_name: string, _body: Record<string, unknown>): { data: unknown; error: unknown } {
      return { data: { urls: {}, fallbackPaths: [] }, error: null };
    },
  };
  const client = {
    functionsUrl: 'https://supabase.example.test/functions/v1',
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: currentUserId, is_anonymous: false }, access_token: `token-${currentUserId}` } },
        error: null,
      }),
    },
    rpc(name: string, args: Record<string, unknown>) {
      return {
        setHeader() {
          rpcCalls.push({ name, args });
          const reply = hooks.rpc(name, args);
          return { ...reply, abortSignal: () => reply };
        },
      };
    },
    functions: {
      async invoke(name: string, options: { body: Record<string, unknown> }) {
        fnCalls.push({ name, body: options.body });
        return hooks.invoke(name, options.body);
      },
    },
    storage: {
      from() {
        return {
          setHeader() { return this; },
          async createSignedUrls() { return { data: [], error: null }; },
        };
      },
    },
  } as unknown as SupabaseClient;
  return {
    client,
    hooks,
    rpcCalls,
    fnCalls,
    setUser(nextId: string) { currentUserId = nextId; },
  };
}

test('media-storage-gateway scopeFor extracts (team_id, event_id) for 4-segment personal note images and (team_id, null) for team assets', async () => {
  const registered: Array<{ bucket: unknown; path: unknown; p_team_id: unknown; p_event_id: unknown }> = [];
  const token = randomUUID();
  const handle = createMediaGatewayHandler({
    config: s3Config,
    service: {
      rpc(name: string, args: Record<string, unknown>) {
        assert.equal(name, 'media_register_pending_upload');
        registered.push({
          bucket: args.p_bucket,
          path: args.p_path,
          p_team_id: args.p_team_id,
          p_event_id: args.p_event_id,
        });
        return { data: { id: randomUUID(), status: 'pending' } };
      },
    } as unknown as SupabaseClient,
    caller: () => ({
      auth: { getUser: async () => ({ data: { user: { id: ownerId } }, error: null }) },
      rpc: () => ({ data: { status: 'authorized', ownerId } }),
    }) as unknown as SupabaseClient,
  });

  async function prepare(bucket: string, path: string) {
    const res = await handle(new Request('https://gateway.example.test', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: 'prepare_upload', bucket, path, mimeType: 'image/webp', byteSize: 64 }),
    }));
    assert.equal(res.status, 200);
  }

  const notePath = makePath(ownerId, teamId, eventId, 'webp');
  await prepare(PERSONAL_EVENT_NOTE_BUCKET, notePath);

  const teamAssetPath = `${teamId}/banner/${randomUUID()}.webp`;
  await prepare('stallrun-team-assets', teamAssetPath);

  const teamAssetNonUuid = `not-a-uuid/banner/${randomUUID()}.webp`;
  await prepare('stallrun-team-assets', teamAssetNonUuid);

  const shortNotePath = `${ownerId}/${teamId}/only-three.webp`;
  await prepare(PERSONAL_EVENT_NOTE_BUCKET, shortNotePath);

  const bannerPath = `${teamId}/${eventId}/${randomUUID()}.webp`;
  await prepare('stallrun-event-banners', bannerPath);

  assert.deepEqual(registered, [
    { bucket: PERSONAL_EVENT_NOTE_BUCKET, path: notePath, p_team_id: teamId, p_event_id: eventId },
    { bucket: 'stallrun-team-assets', path: teamAssetPath, p_team_id: teamId, p_event_id: null },
    { bucket: 'stallrun-team-assets', path: teamAssetNonUuid, p_team_id: null, p_event_id: null },
    { bucket: PERSONAL_EVENT_NOTE_BUCKET, path: shortNotePath, p_team_id: teamId, p_event_id: null },
    { bucket: 'stallrun-event-banners', path: bannerPath, p_team_id: teamId, p_event_id: eventId },
  ]);
});

test('ux-lab-notes cleanly re-exports shared primitives from personal-event-notes', () => {
  assert.equal(uxLabNotes.PERSONAL_NOTE_MAX_CHARS, PERSONAL_NOTE_MAX_CHARS);
  assert.equal(uxLabNotes.PERSONAL_NOTE_MAX_IMAGES, PERSONAL_NOTE_MAX_IMAGES);
  assert.equal(uxLabNotes.countPersonalNoteChars, countPersonalNoteChars);
  assert.equal(uxLabNotes.validatePersonalNote, validatePersonalNote);
  assert.equal(uxLabNotes.addPersonalNoteImages, addPersonalNoteImages);
  assert.equal(uxLabNotes.removePersonalNoteImage, removePersonalNoteImage);
  assert.equal(uxLabNotes.resolvePersonalNoteAction, resolvePersonalNoteAction);
});

test('validation, 4-segment image path guard, and smart direct_link resolution enforce Stage 3 invariants', () => {
  assert.equal(PERSONAL_EVENT_NOTE_BUCKET, 'stallrun-personal-note-images');
  assert.equal(PERSONAL_NOTE_MAX_CHARS, 1000);
  assert.equal(PERSONAL_NOTE_MAX_IMAGES, 9);
  assert.equal(PERSONAL_NOTE_IMAGE_MAX_BYTES, 5 * 1024 * 1024);

  // Code-point length (matches Postgres char_length)
  assert.equal(countPersonalNoteChars('😀'.repeat(1000)), 1000);
  assert.equal(validatePersonalNote({ markdown: '😀'.repeat(1000), images: [] }).ok, true);
  assert.deepEqual(validatePersonalNote({ markdown: '😀'.repeat(1001), images: [] }).error, 'text_too_long');

  // 9-image limit
  const nine = Array.from({ length: 9 }, (_, i) => ({ id: `i-${i}` }));
  assert.equal(validatePersonalNote({ markdown: 'ok', images: nine }).ok, true);
  assert.equal(validatePersonalNote({ markdown: 'ok', images: [...nine, { id: 'i-10' }] }).error, 'too_many_images');

  // 4-segment storage path format <owner>/<team>/<event>/<uuid>.(jpg|png|webp)
  const validPath = buildPersonalEventNoteImagePath(ownerId.toUpperCase(), teamId.toUpperCase(), eventId.toUpperCase(), 'webp');
  assert.equal(isValidPersonalEventNoteImagePath(ownerId, teamId, eventId, validPath), true);
  assert.equal(isValidPersonalEventNoteImagePath(otherUserId, teamId, eventId, validPath), false);
  assert.equal(isValidPersonalEventNoteImagePath(ownerId, teamId, eventId2, validPath), false);
  assert.equal(isValidPersonalEventNoteImagePath(ownerId, teamId, eventId, `${teamId}/${eventId}/${randomUUID()}.webp`), false);
  assert.equal(isValidPersonalEventNoteImagePath(ownerId, teamId, eventId, `${ownerId}/${teamId}/${eventId}/${randomUUID()}.gif`), false);
  assert.equal(isValidPersonalEventNoteImagePath(ownerId, teamId, eventId, `${ownerId}/${teamId}/${eventId}/${randomUUID().toUpperCase()}.png`), false);

  // Smart direct_link vs modal resolution
  assert.deepEqual(
    resolvePersonalNoteAction({ markdown: '  https://webcatalog.circle.ms/Circle/42  ', images: [] }),
    { kind: 'direct_link', href: 'https://webcatalog.circle.ms/Circle/42', hasContent: true },
  );
  assert.equal(resolvePersonalNoteAction({ markdown: 'javascript:alert(1)', images: [] }).kind, 'modal');
  assert.equal(resolvePersonalNoteAction({ markdown: 'https://example.com', images: [validPath] }).kind, 'modal');
  assert.equal(resolvePersonalNoteAction({ markdown: '[label](https://example.com)', images: [] }).kind, 'modal');
  assert.equal(resolvePersonalNoteAction({ markdown: 'https://example.com 备注', images: [] }).kind, 'modal');
  assert.deepEqual(resolvePersonalNoteAction(null), { kind: 'modal', hasContent: false });

  // Wire parser rejects malformed or >9 or duplicate images
  assert.throws(() => parsePersonalEventNote({
    ...makeNote(),
    images: [validPath, validPath],
  }), /无法核对/);
});

test('savePersonalEventNote batches compression/upload only at save time, preserves order, evicts discarded cache, and cleans up orphans on failure', async () => {
  const { client, hooks, rpcCalls } = createMockClient(ownerId);
  const existingRemote = makePath(ownerId, teamId, eventId, 'jpg');
  const droppedRemote = makePath(ownerId, teamId, eventId, 'png');
  const localFile = new File([new Uint8Array([137, 80, 78, 71])], 'map-crop.png', { type: 'image/png' });

  // Pre-seed signed read cache for droppedRemote to confirm eviction on save
  hooks.invoke = (_name, body) => ({
    data: { urls: { [droppedRemote]: 'https://cdn.example.test/dropped?Expires=4102444800&Key-Pair-Id=K1' }, fallbackPaths: [] },
    error: null,
  });
  await signPersonalEventNoteImagePaths(client, ownerId, [droppedRemote]);
  assert.ok(peekSignedPersonalEventNoteImageUrl(client, ownerId, droppedRemote));

  let preparedCount = 0;
  const uploadedBatches: Array<{ bucket: string; paths: string[] }> = [];
  let savedArgs: Record<string, unknown> | null = null;

  hooks.rpc = (name, args) => {
    if (name === 'upsert_personal_event_note') {
      savedArgs = args;
      return {
        data: {
          note: makeNote({
            markdown: 'Updated memo',
            images: args.p_images as string[],
            revision: 2,
          }),
          deleted: false,
          discardedImagePaths: [droppedRemote],
        },
        error: null,
        status: 200,
      };
    }
    assert.fail(`Unexpected RPC: ${name}`);
  };

  const draftImages: PersonalEventNoteDraftImage[] = [
    { kind: 'remote', id: existingRemote, path: existingRemote },
    { kind: 'local', id: 'local-1', file: localFile, previewUrl: 'blob:local-1' },
  ];

  const saved = await savePersonalEventNote(
    client,
    ownerId,
    { teamId, eventId, markdown: 'Updated memo', images: draftImages, expectedRevision: 1 },
    undefined,
    {
      prepareImage: async file => {
        preparedCount += 1;
        return new File([file], 'compressed.webp', { type: 'image/webp' });
      },
      uploadBatch: async (_client, bucket, uploads, _signal, _bearer, onUploaded) => {
        uploadedBatches.push({ bucket, paths: uploads.map(u => u.path) });
        for (const item of uploads) onUploaded?.(item.path);
      },
    },
  );

  assert.equal(preparedCount, 1);
  assert.equal(uploadedBatches.length, 1);
  assert.equal(uploadedBatches[0].bucket, PERSONAL_EVENT_NOTE_BUCKET);
  assert.equal(uploadedBatches[0].paths.length, 1);
  const newPath = uploadedBatches[0].paths[0];
  assert.equal(isValidPersonalEventNoteImagePath(ownerId, teamId, eventId, newPath), true);
  assert.deepEqual((savedArgs as Record<string, unknown> | null)?.p_images, [existingRemote, newPath]);
  assert.equal(saved.deleted, false);
  assert.equal(saved.note?.revision, 2);
  assert.deepEqual(saved.discardedImagePaths, [droppedRemote]);
  // Dropped image URL must be evicted from signed cache
  assert.equal(peekSignedPersonalEventNoteImageUrl(client, ownerId, droppedRemote), undefined);

  // Empty save skips compression & upload completely and auto-deletes
  hooks.rpc = (name, args) => {
    assert.equal(name, 'upsert_personal_event_note');
    assert.equal(args.p_markdown, '');
    assert.deepEqual(args.p_images, []);
    return { data: { note: null, deleted: true, discardedImagePaths: [existingRemote, newPath] }, error: null, status: 200 };
  };
  const cleared = await savePersonalEventNote(client, ownerId, {
    teamId,
    eventId,
    markdown: '   \n  ',
    images: [],
    expectedRevision: 2,
  });
  assert.equal(cleared.deleted, true);
  assert.equal(cleared.note, null);

  // Definitive PT409 rejection after upload triggers orphan cleanup RPC
  rpcCalls.length = 0;
  let cleanedPaths: string[] = [];
  hooks.rpc = (name, args) => {
    if (name === 'upsert_personal_event_note') return { data: null, error: { code: 'PT409' }, status: 409 };
    if (name === 'discard_unattached_personal_note_images') {
      cleanedPaths = args.p_paths as string[];
      return { data: { discardedCount: cleanedPaths.length }, error: null, status: 200 };
    }
    assert.fail(`Unexpected RPC: ${name}`);
  };
  await assert.rejects(
    savePersonalEventNote(
      client,
      ownerId,
      { teamId, eventId, markdown: 'conflict', images: [{ kind: 'local', id: 'l2', file: localFile, previewUrl: 'blob:l2' }], expectedRevision: 1 },
      undefined,
      {
        prepareImage: async file => new File([file], 'c.webp', { type: 'image/webp' }),
        uploadBatch: async (_c, _b, uploads, _s, _be, onUploaded) => {
          for (const item of uploads) onUploaded?.(item.path);
        },
      },
    ),
    err => err instanceof MemberRpcFailure && err.code === 'PT409',
  );
  assert.equal(cleanedPaths.length, 1);
  assert.equal(isValidPersonalEventNoteImagePath(ownerId, teamId, eventId, cleanedPaths[0]), true);

  // Ambiguous failures (abort, network/timeout, 503, 55P03) after confirmed upload must also invoke orphan cleanup
  for (const failure of ['abort', 'network', '503', '55P03'] as const) {
    const controller = new AbortController();
    const cleanedOnFailure: Array<{ paths: string[]; signalAborted: boolean }> = [];
    let uploadedPath = '';
    const customClient = {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: ownerId, is_anonymous: false }, access_token: 'tok' } },
          error: null,
        }),
      },
      rpc(name: string, args: Record<string, unknown>) {
        return {
          setHeader() {
            return {
              abortSignal(signal: AbortSignal) {
                if (name === 'discard_unattached_personal_note_images') {
                  cleanedOnFailure.push({ paths: args.p_paths as string[], signalAborted: signal.aborted });
                  return { data: { discardedCount: 1 }, error: null, status: 200 };
                }
                assert.equal(name, 'upsert_personal_event_note');
                if (failure === 'abort') {
                  controller.abort();
                  signal.throwIfAborted();
                }
                if (failure === 'network') throw new Error('network timeout');
                return { data: null, error: { code: failure }, status: failure === '503' ? 503 : 500 };
              },
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    await assert.rejects(
      savePersonalEventNote(
        customClient,
        ownerId,
        { teamId, eventId, markdown: 'x', images: [{ kind: 'local', id: 'l3', file: localFile, previewUrl: 'blob:l3' }], expectedRevision: 0 },
        controller.signal,
        {
          prepareImage: async file => new File([file], 'c.webp', { type: 'image/webp' }),
          uploadBatch: async (_c, _b, uploads, _s, _be, onUploaded) => {
            uploadedPath = uploads[0].path;
            onUploaded?.(uploadedPath);
          },
        },
      ),
    );
    assert.deepEqual(cleanedOnFailure, [{ paths: [uploadedPath], signalAborted: false }]);
  }
});

test('signed read URL cache isolates accounts, filters foreign paths, and serves cached reads without duplicate requests', async () => {
  const { client, hooks, fnCalls, setUser } = createMockClient(ownerId);
  const myPath = makePath(ownerId, teamId, eventId, 'webp');
  const foreignPath = makePath(otherUserId, teamId, eventId, 'webp');

  hooks.invoke = (_name, body) => {
    const requested = body.paths as string[];
    const urls: Record<string, string> = {};
    for (const p of requested) {
      urls[p] = `https://cdn.example.test/${encodeURIComponent(p)}?Expires=4102444800&Key-Pair-Id=K1`;
    }
    return { data: { urls, fallbackPaths: [] }, error: null };
  };

  // Foreign path is filtered out before invoking gateway
  const first = await signPersonalEventNoteImagePaths(client, ownerId, [myPath, foreignPath]);
  assert.equal(first.has(myPath), true);
  assert.equal(first.has(foreignPath), false);
  assert.equal(fnCalls.length, 1);
  assert.deepEqual(fnCalls[0].body.paths, [myPath]);

  // Second call hits cache with zero extra gateway calls
  const second = await signPersonalEventNoteImagePaths(client, ownerId, [myPath]);
  assert.equal(second.get(myPath), first.get(myPath));
  assert.equal(fnCalls.length, 1);

  // Other user cannot see ownerId's cached URL
  assert.equal(peekSignedPersonalEventNoteImageUrl(client, otherUserId, myPath), undefined);

  // Explicit forget & clear
  forgetPersonalEventNoteImageUrls(client, ownerId, [myPath]);
  assert.equal(peekSignedPersonalEventNoteImageUrl(client, ownerId, myPath), undefined);
  await signPersonalEventNoteImagePaths(client, ownerId, [myPath]);
  assert.equal(fnCalls.length, 2);
  clearPersonalEventNoteImageCache(client, ownerId);
  assert.equal(peekSignedPersonalEventNoteImageUrl(client, ownerId, myPath), undefined);

  // loadMyPersonalEventNotes & deletePersonalEventNote
  setUser(ownerId);
  hooks.rpc = (name, args) => {
    if (name === 'list_my_personal_event_notes') {
      assert.deepEqual(args, { p_event_ids: [eventId] });
      return { data: { notes: [makeNote({ images: [myPath] })] }, error: null, status: 200 };
    }
    if (name === 'delete_personal_event_note') {
      assert.deepEqual(args, { p_team_id: teamId, p_event_id: eventId, p_expected_revision: 1 });
      return { data: { teamId, eventId, deleted: true, discardedImagePaths: [myPath] }, error: null, status: 200 };
    }
    assert.fail(`Unexpected RPC: ${name}`);
  };
  const map = await loadMyPersonalEventNotes(client, ownerId, [eventId.toUpperCase()]);
  assert.equal(map[eventId]?.eventId, eventId);
  const del = await deletePersonalEventNote(client, ownerId, { teamId, eventId, expectedRevision: 1 });
  assert.equal(del.deleted, true);
  assert.deepEqual(del.discardedImagePaths, [myPath]);
});

test('Stage 3 frontend modules meet <= 400-line ceiling, lazy lightbox, embedded composer upload, and OKLCH token discipline', () => {
  const requiredFiles = [
    'src/lib/personal-event-notes.ts',
    'src/components/directory/PersonalEventNoteSheet.tsx',
    'src/components/directory/personal-event-note-sheet.css',
  ];
  for (const rel of requiredFiles) {
    const fileUrl = new URL(rel, root);
    assert.ok(existsSync(fileUrl), `Expected ${rel} to exist`);
    const lines = readFileSync(fileUrl, 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= 400, `${rel} has ${lines} lines (limit <= 400)`);
  }

  const sheetSrc = readFileSync(new URL('src/components/directory/PersonalEventNoteSheet.tsx', root), 'utf8');
  assert.match(sheetSrc, /export default\b/, 'PersonalEventNoteSheet must have a default export for React.lazy');
  assert.match(sheetSrc, /lazy\(\s*\(\)\s*=>\s*import\(\s*['"]\.\.\/FieldImageViewer\.tsx['"]\s*\)\s*\)/, 'Lightbox should lazy-load FieldImageViewer');
  assert.match(sheetSrc, /MarkdownModeToggle/, 'Must include Markdown edit/preview toggle');
  assert.match(sheetSrc, /SafeMarkdown/, 'Must render SafeMarkdown preview');
  assert.match(sheetSrc, /ImagePlus/, 'Must embed bottom-right ImagePlus upload button inside composer');
  assert.match(sheetSrc, /onPaste/, 'Must support clipboard image paste');
  assert.match(sheetSrc, /onDrop/, 'Must support drag-and-drop image upload');
  assert.match(sheetSrc, /URL\.revokeObjectURL/, 'Must revoke blob URLs on cancel/unmount for zero leak');
  // Blind-review regression guards: userId in body key, snapshotted draftRevision, aborted save finally guard, retry eviction & empty-path settle
  assert.match(sheetSrc, /key=\{`\$\{userId\}:\$\{event\.teamId\}:\$\{event\.id\}`\}/, 'NoteSheetBody key must include userId to prevent cross-account draft leak');
  assert.match(sheetSrc, /expectedRevision:\s*draftRevision/, 'Save must submit snapshotted draftRevision rather than live prop revision');
  assert.match(sheetSrc, /if\s*\(!controller\.signal\.aborted\)\s*onBusyChange\(false\)/, 'Aborted save finally must not unlock a subsequent event save');
  assert.match(sheetSrc, /forgetPersonalEventNoteImageUrls/, 'Retry must evict broken cached signed URLs');
  assert.match(sheetSrc, /if\s*\(paths\.length\s*===\s*0\)\s*\{\s*setSignState\('ready'\);\s*return;\s*\}/, 'Empty path list must settle signState to ready');

  const cssSrc = readFileSync(new URL('src/components/directory/personal-event-note-sheet.css', root), 'utf8');
  assert.doesNotMatch(
    cssSrc,
    /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/,
    'personal-event-note-sheet.css must strictly use OKLCH / --ui-* semantic tokens',
  );
});
