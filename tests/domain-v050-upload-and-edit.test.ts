import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { mockImageCodec } from './image-codec-fixture.ts';
import {
  createBoothManagementWriter,
  createTaskRefreshCoordinator,
  shouldRunUnmappedOrderEditStep,
} from '../src/lib/booth-management.ts';
import {
  mapWithConcurrency,
  precompressDemandImage,
  UPLOAD_IMAGE_CONCURRENCY,
} from '../src/lib/field-task-location.ts';
import { uploadManagedMedia } from '../src/lib/media-storage.ts';
import { createTaskEntryWriter } from '../src/lib/task-entry.ts';
import {
  precompressUploadImage,
  prepareUploadImage,
  prepareUploadImageDetailed,
} from '../src/lib/upload-image.ts';
import { buildMediaObjectKey } from '../supabase/functions/_shared/s3-media.ts';

const gatewayModule = await import(new URL('../supabase/functions/media-storage-gateway/index.ts', import.meta.url).href);

const userId = '00000000-0000-4000-8000-000000000001';
const scope = { teamId: randomUUID(), eventId: randomUUID(), userId };
const auth = { getSession: async () => ({ data: { session: { user: { id: userId }, access_token: 'fixture' } } }) };
const large = new Uint8Array(350_000);
const pngHeader = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 73, 68, 65, 84);
const jpegHeader = Uint8Array.of(255, 216, 255);

function makeSmallPng(name: string) {
  return new File([pngHeader], name, { type: 'image/png' });
}

function makeJpeg(name: string) {
  return new File([jpegHeader, large], name, { type: 'image/jpeg' });
}

test('1(a) unmapped booth task edit helper coordinates item-only unmapped edits vs post-move mapped edits', () => {
  assert.equal(shouldRunUnmappedOrderEditStep({
    rowIsMapped: false,
    orderChanged: true,
    includeOrderInPreMove: false,
    includeOrderInPostMove: false,
    locationChanged: false,
    targetBoothMapped: false,
    unmatchedDateOnly: false,
  }), true);
  assert.equal(shouldRunUnmappedOrderEditStep({
    rowIsMapped: false,
    orderChanged: true,
    includeOrderInPreMove: false,
    includeOrderInPostMove: false,
    locationChanged: true,
    targetBoothMapped: false,
    unmatchedDateOnly: true,
  }), true);
  assert.equal(shouldRunUnmappedOrderEditStep({
    rowIsMapped: false,
    orderChanged: true,
    includeOrderInPreMove: false,
    includeOrderInPostMove: true,
    locationChanged: true,
    targetBoothMapped: true,
    unmatchedDateOnly: false,
  }), false);
  assert.equal(shouldRunUnmappedOrderEditStep({
    rowIsMapped: true,
    orderChanged: true,
    includeOrderInPreMove: true,
    includeOrderInPostMove: false,
    locationChanged: false,
    targetBoothMapped: true,
    unmatchedDateOnly: false,
  }), false);
});

test('1(b) booth management writer preserves #portal, importedOrderNote, external URL and teammate legacy paths while uploading new files', async () => {
  const portalPath = `portal/${scope.teamId}/${scope.eventId}/${randomUUID()}/${randomUUID()}.webp`;
  const importedUrl = 'https://example.test/imported-note.png';
  const externalProductUrl = 'https://example.test/external-product.png';
  const teammateLegacyPath = `${scope.teamId}/${scope.eventId}/${randomUUID()}/${randomUUID()}-${randomUUID()}.webp`;
  const newProduct = makeSmallPng('new-product.png');
  const newNote = makeSmallPng('new-note.png');
  const newCatalog = makeSmallPng('new-catalog.png');

  const uploadedPaths: string[] = [];
  let capturedCommand: Record<string, unknown> | undefined;
  const client = {
    auth,
    storage: {
      url: 'https://example.test/storage/v1',
      fetch: async (url: string) => {
        uploadedPaths.push(new URL(url).pathname.split('/object/stallrun-demand-images/')[1]);
        return new Response(null, { status: 200 });
      },
    },
    rpc(name: string, args: Record<string, unknown>) {
      assert.equal(name, 'task_booth_edit_with_order_images');
      capturedCommand = args.p_command as Record<string, unknown>;
      return { setHeader: () => ({ abortSignal: async () => ({ data: { revision: '99', taskIds: ['t1'] }, error: null }) }) };
    },
  } as unknown as SupabaseClient;

  const write = createBoothManagementWriter({ ...scope, client });
  const rev = await write({
    boothId: 'booth-1',
    expectedEventRevision: '10',
    catalogImages: [portalPath, newCatalog],
    items: [{
      taskId: 't1',
      version: '3',
      productImages: [portalPath, externalProductUrl, teammateLegacyPath, newProduct],
      noteImages: [importedUrl, teammateLegacyPath, newNote],
    }],
  }, 'booth-1', new AbortController().signal);

  assert.equal(rev, '99');
  assert.equal(uploadedPaths.length, 3);
  assert.ok(capturedCommand);
  const catalog = capturedCommand.catalogImages as string[];
  const item = (capturedCommand.items as Record<string, unknown>[])[0];
  const productImages = item.productImages as string[];
  const noteImages = item.noteImages as string[];
  assert.equal(catalog[0], portalPath);
  assert.equal(catalog[1], uploadedPaths[0]);
  assert.deepEqual(productImages.slice(0, 3), [portalPath, externalProductUrl, teammateLegacyPath]);
  assert.equal(productImages[3], uploadedPaths[1]);
  assert.deepEqual(noteImages.slice(0, 2), [importedUrl, teammateLegacyPath]);
  assert.equal(noteImages[2], uploadedPaths[2]);
});

test('1(c) media gateway recovers idempotently from cleanup_required races instead of getting stuck on 409', async t => {
  const bucket = 'stallrun-demand-images';
  const owner = randomUUID();
  const staleId = randomUUID();
  const freshId = randomUUID();
  const config = {
    provider: 's3' as const,
    bucket: randomUUID(),
    region: 'auto',
    accessKeyId: randomUUID(),
    secretAccessKey: randomBytes(32).toString('hex'),
    endpoint: 'https://r2.example.test',
    forcePathStyle: true,
    prefix: 'sokubuy/test',
    uploadTtl: 300,
    readTtl: 300,
  };
  const path = `${owner}/retry.webp`;
  const key = buildMediaObjectKey(config.prefix, bucket, path);
  const makeRequest = () => new Request('https://edge.example.test/', {
    method: 'POST',
    headers: { authorization: 'Bearer member' },
    body: JSON.stringify({ action: 'prepare_upload', bucket, path, mimeType: 'image/webp', byteSize: 42 }),
  });

  // Case 1: Concurrent abort already deleted S3 and closed the stale row, causing media_abort_pending_upload -> 409.
  // Gateway must re-attempt media_register_pending_upload and return fresh s3 upload instead of 409.
  {
    let registerCalls = 0;
    const caller = {
      auth: { getUser: async () => ({ data: { user: { id: owner } }, error: null }) },
      rpc: async () => ({ data: { status: 'authorized', ownerId: owner }, error: null }),
    };
    const service = {
      rpc: async (name: string) => {
        if (name === 'media_register_pending_upload') {
          registerCalls += 1;
          if (registerCalls === 1) {
            return { data: { status: 'cleanup_required', id: staleId, owner_id: owner, storage_bucket: config.bucket, object_key: key }, error: null };
          }
          return { data: { status: 'pending', id: freshId }, error: null };
        }
        if (name === 'media_abort_pending_upload') {
          return { data: null, error: { code: 'PT409', message: 'Upload is already closed' } };
        }
        assert.fail(`unexpected rpc ${name}`);
      },
    };
    const handle = gatewayModule.createMediaGatewayHandler({ config, service, caller: () => caller });
    const res = await handle(makeRequest()) as Response;
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, 's3');
    assert.equal(body.uploadId, freshId);
    assert.equal(registerCalls, 2);
  }

  // Case 2: S3 DELETE fails with 412 race because concurrent cleanup just deleted the object; re-HEAD sees 404 -> succeeds.
  {
    let registerCalls = 0;
    let headCalls = 0;
    let storageDeletedMarked = false;
    t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      if (init.method === 'HEAD') {
        headCalls += 1;
        if (headCalls === 1) {
          return new Response(null, {
            status: 200,
            headers: { 'content-type': 'image/webp', 'content-length': '42', etag: '"e1"', 'x-amz-meta-upload-id': staleId },
          });
        }
        return new Response(null, { status: 404 });
      }
      if (init.method === 'DELETE') return new Response(null, { status: 412 });
      assert.fail(`unexpected method ${init.method}`);
    });
    const caller = {
      auth: { getUser: async () => ({ data: { user: { id: owner } }, error: null }) },
      rpc: async () => ({ data: { status: 'authorized', ownerId: owner }, error: null }),
    };
    const service = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        if (name === 'media_register_pending_upload') {
          registerCalls += 1;
          if (registerCalls === 1) {
            return { data: { status: 'cleanup_required', id: staleId, owner_id: owner, storage_bucket: config.bucket, object_key: key }, error: null };
          }
          assert.equal(storageDeletedMarked, true);
          return { data: { status: 'pending', id: freshId }, error: null };
        }
        if (name === 'media_abort_pending_upload') {
          if (args.p_storage_deleted === true) storageDeletedMarked = true;
          return { data: { id: staleId, owner_id: owner, storage_bucket: config.bucket, object_key: key }, error: null };
        }
        assert.fail(`unexpected rpc ${name}`);
      },
    };
    const handle = gatewayModule.createMediaGatewayHandler({ config, service, caller: () => caller });
    const res = await handle(makeRequest()) as Response;
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.uploadId, freshId);
    assert.equal(headCalls, 2);
  }
});

test('1(c) uploadManagedMedia awaits abort_upload on PUT timeout/failure and retries transient prepare_upload 409 once', async t => {
  const bucket = 'stallrun-demand-images';
  const file = new Blob(['bytes'], { type: 'image/webp' });
  const uploadId = randomUUID();

  // Part A: When PUT fails (not caller-aborted), abort_upload finishes BEFORE uploadManagedMedia rejects.
  {
    let abortCompleted = false;
    let releaseAbort!: () => void;
    const abortGate = new Promise<void>(resolve => { releaseAbort = resolve; });
    const client = {
      supabaseUrl: 'https://local.example.test',
      functions: {
        invoke: async (_name: string, options: { body: Record<string, unknown> }) => {
          if (options.body.action === 'prepare_upload') {
            return { data: { mode: 's3', uploadId, putUrl: 'https://s3.example.test/put', headers: {} }, error: null };
          }
          if (options.body.action === 'abort_upload') {
            await abortGate;
            abortCompleted = true;
            return { data: { status: 'aborted', cleanupPending: false }, error: null };
          }
          assert.fail(`unexpected action ${String(options.body.action)}`);
        },
      },
    } as unknown as SupabaseClient;

    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 500 }));
    let settled = false;
    const promise = uploadManagedMedia(client, bucket, 'a/b.webp', file).catch(err => {
      settled = true;
      return err;
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(settled, false, 'uploadManagedMedia must await abort_upload before rejecting on non-cancelled PUT failure');
    releaseAbort();
    const err = await promise;
    assert.ok(err instanceof Error);
    assert.equal(abortCompleted, true);
  }

  // Part B: When prepare_upload returns transient 409 once, uploadManagedMedia retries once and succeeds.
  {
    let prepareAttempts = 0;
    const client = {
      supabaseUrl: 'https://local.example.test',
      functions: {
        invoke: async (_name: string, options: { body: Record<string, unknown> }) => {
          if (options.body.action === 'prepare_upload') {
            prepareAttempts += 1;
            if (prepareAttempts === 1) {
              return {
                data: null,
                error: Object.assign(new Error('Conflict'), {
                  context: Response.json({ error: 'Previous upload cleanup is still pending' }, { status: 409 }),
                }),
              };
            }
            return { data: { mode: 's3', uploadId, putUrl: 'https://s3.example.test/put', headers: {} }, error: null };
          }
          if (options.body.action === 'finalize_upload') {
            return { data: { status: 'ready' }, error: null };
          }
          assert.fail(`unexpected action ${String(options.body.action)}`);
        },
      },
    } as unknown as SupabaseClient;

    t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }));
    await uploadManagedMedia(client, bucket, 'a/b.webp', file);
    assert.equal(prepareAttempts, 2);
  }
});

test('2(a) precompressUploadImage caches by File + options, reuses in prepareUploadImage, isolates errors and respects AbortSignal', async t => {
  let failCodec = false;
  const { calls } = mockImageCodec(t, {
    width: 2400,
    height: 1200,
    encode: ({ type }) => (failCodec ? null : new Blob(['compressed'], { type })),
  });
  const file = makeJpeg('photo-a.jpg');

  // Pre-compress in background then prepareUploadImageDetailed -> single encode total!
  const warmed = await precompressUploadImage(file, { profile: 'product', maxBytes: 10 * 1024 * 1024, allowHeic: true, preserveType: false });
  assert.ok(warmed);
  assert.equal(calls.length, 1);

  const detailed = await prepareUploadImageDetailed(file, { profile: 'product', maxBytes: 10 * 1024 * 1024, allowHeic: true, preserveType: false });
  assert.equal(detailed.file, warmed.file);
  assert.equal(calls.length, 1, 'prepareUploadImageDetailed must reuse pre-compressed cache without re-encoding');

  // HD toggle uses a distinct cache key and encodes separately
  const warmedHd = await precompressDemandImage(file, { profile: 'default', hd: true });
  assert.ok(warmedHd);
  assert.notEqual(warmedHd, warmed.file);
  assert.equal(calls.length, 2);

  // Failed pre-compression resolves null (no unhandled rejection), evicts cache, and subsequent prepareUploadImage retries cleanly
  const retryFile = makeJpeg('photo-retry.jpg');
  failCodec = true;
  const failedWarm = await precompressUploadImage(retryFile, { profile: 'product', maxBytes: 128 });
  assert.equal(failedWarm, null);

  failCodec = false;
  const recovered = await prepareUploadImage(retryFile, { profile: 'product', maxBytes: 128 });
  assert.equal(recovered.type, 'image/webp');
  assert.equal(await recovered.text(), 'compressed');

  // Caller AbortSignal rejects immediately even if pre-compression is in flight
  const slowFile = makeJpeg('photo-slow.jpg');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(prepareUploadImage(slowFile, { profile: 'product' }, controller.signal), { name: 'AbortError' });
});

test('2(b) mapWithConcurrency and task/booth writers upload concurrently (max 3), preserve order and retain succeeded paths on partial failure', async () => {
  assert.equal(UPLOAD_IMAGE_CONCURRENCY, 3);

  // Direct unit test for mapWithConcurrency
  let active = 0;
  let maxActive = 0;
  const delays = [40, 10, 30, 5, 25, 15];
  const out = await mapWithConcurrency(delays, 3, async (ms, index) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, ms));
    active -= 1;
    return `item-${index}`;
  });
  assert.equal(maxActive, 3);
  assert.deepEqual(out, ['item-0', 'item-1', 'item-2', 'item-3', 'item-4', 'item-5']);

  // End-to-end concurrency + order preservation + partial failure retry on both writers
  for (const writerKind of ['entry', 'booth'] as const) {
    const files = Array.from({ length: 6 }, (_, i) => makeSmallPng(`img-${i}.png`));
    let currentInFlight = 0;
    let peakInFlight = 0;
    let failedOnce = false;
    const startedPaths: string[] = [];
    let rpcCommand: Record<string, unknown> | undefined;

    const client = {
      auth,
      storage: {
        url: 'https://example.test/storage/v1',
        fetch: async (url: string) => {
          const path = new URL(url).pathname.split('/object/stallrun-demand-images/')[1];
          startedPaths.push(path);
          const attemptIndex = startedPaths.length;
          currentInFlight += 1;
          peakInFlight = Math.max(peakInFlight, currentInFlight);
          await new Promise(resolve => setTimeout(resolve, 15));
          currentInFlight -= 1;
          if (!failedOnce && attemptIndex === 2) {
            failedOnce = true;
            return new Response(null, { status: 500 });
          }
          return new Response(null, { status: 200 });
        },
      },
      rpc(_name: string, args: Record<string, unknown>) {
        rpcCommand = args.p_command as Record<string, unknown>;
        return { setHeader: () => ({ abortSignal: async () => ({ data: { taskIds: ['task-1'], revision: '5' }, error: null }) }) };
      },
    } as unknown as SupabaseClient;

    const signal = new AbortController().signal;
    const run = writerKind === 'entry'
      ? (() => {
        const save = createTaskEntryWriter({ ...scope, client });
        return () => save({
          boothId: 'booth-1',
          customerName: 'Alice',
          priority: 'normal',
          items: [{ name: 'Item', referenceUnitPriceMinor: null, maxUnitPriceMinor: null, quantity: 1, productImages: files }],
        }, signal);
      })()
      : (() => {
        const save = createBoothManagementWriter({ ...scope, client });
        return () => save({
          boothId: 'booth-1',
          expectedEventRevision: '1',
          items: [{ taskId: 'task-1', version: '1', productImages: files }],
        }, 'booth-1', signal);
      })();

    // First attempt fails on 2nd upload while concurrent siblings succeed
    await assert.rejects(run(), /图片上传未确认/);
    assert.equal(peakInFlight, 3, `${writerKind} should upload up to 3 images concurrently`);
    const firstAttemptUploads = startedPaths.length;
    assert.ok(firstAttemptUploads >= 3 && firstAttemptUploads <= 6);

    // Retry only uploads the failed + unstarted images, never re-uploading already-succeeded paths
    await run();
    assert.ok(startedPaths.length < firstAttemptUploads + 6, `${writerKind} retry must reuse already-uploaded siblings`);
    assert.ok(rpcCommand);
    const items = rpcCommand.items as Record<string, unknown>[];
    const savedPaths = (writerKind === 'entry' ? items[0].images : items[0].productImages) as string[];
    assert.equal(savedPaths.length, 6);
    assert.equal(new Set(savedPaths).size, 6);
  }
});

test('3(b) createTaskRefreshCoordinator eliminates post-save double task fetches and unnecessary catalog refetches', async () => {
  let taskReads = 0;
  let catalogReads = 0;
  let currentRev = 10n;
  let catalogUiOpen = false;
  let releaseTaskRead: (() => void) | undefined;

  const coordinator = createTaskRefreshCoordinator({
    async loadTasks() {
      taskReads += 1;
      if (releaseTaskRead) {
        await new Promise<void>(resolve => {
          const prev = releaseTaskRead!;
          releaseTaskRead = () => { prev(); resolve(); };
        });
      }
      return String(currentRev);
    },
    async loadCatalog() {
      catalogReads += 1;
    },
    isCatalogUiActive: () => catalogUiOpen,
  });

  // Initial load
  await coordinator.refreshTasks();
  await coordinator.refreshCatalog();
  assert.deepEqual([taskReads, catalogReads], [1, 1]);

  // Case 1: Plain single-task save (catalogAffected = false), save triggers refresh BEFORE Realtime echo arrives.
  currentRev = 11n;
  await coordinator.afterSave({ catalogAffected: false, revision: '11', eventChangesCount: 1 });
  // Our own Realtime echo arrives right after save -> MUST NOT trigger a 2nd loadManagedTasks or loadTaskEntryCatalog!
  await coordinator.onRealtimeEvent();
  assert.deepEqual([taskReads, catalogReads], [2, 1]);

  // Case 2: Plain single-task save (catalogAffected = false), Realtime arrives FIRST while save is finishing.
  currentRev = 12n;
  let releaseGate!: () => void;
  releaseTaskRead = () => {};
  const gatePromise = new Promise<void>(resolve => { releaseGate = resolve; });
  const rtPromise = (async () => {
    const original = releaseTaskRead;
    releaseTaskRead = () => {};
    void original;
  })();
  await rtPromise;
  // Reset with clean controlled deferred loader
  let deferredResolve: (() => void) | null = null;
  let taskReads2 = 0;
  let catalogReads2 = 0;
  let rev2 = 20n;
  const coord2 = createTaskRefreshCoordinator({
    async loadTasks() {
      taskReads2 += 1;
      if (deferredResolve) {
        const wait = new Promise<void>(resolve => { deferredResolve = resolve; });
        await wait;
      }
      return String(rev2);
    },
    async loadCatalog() {
      catalogReads2 += 1;
    },
    isCatalogUiActive: () => catalogUiOpen,
  });
  void gatePromise;
  void releaseGate;

  // Trigger Realtime first and pause it mid-flight at rev 21
  rev2 = 21n;
  deferredResolve = () => {};
  const inFlightRealtime = coord2.onRealtimeEvent();
  await Promise.resolve();
  // Save finishes with revision '21' while Realtime fetch is already in flight
  const saveRefresh = coord2.afterSave({ catalogAffected: false, revision: '21', eventChangesCount: 1 });
  // Complete the single in-flight fetch (returns rev '21')
  const finish = deferredResolve!;
  deferredResolve = null;
  finish();
  await Promise.all([inFlightRealtime, saveRefresh]);
  assert.equal(taskReads2, 1, 'Realtime-first + afterSave at same revision must coalesce to 1 loadManagedTasks');
  assert.equal(catalogReads2, 0, 'Plain single-task save must NOT refetch full catalog');

  // Case 3: Teammate Realtime update (not our save) MUST refresh tasks, and only refresh catalog lazily when opened
  rev2 = 22n;
  await coord2.onRealtimeEvent();
  assert.equal(taskReads2, 2);
  assert.equal(catalogReads2, 0, 'Background Realtime event should mark catalog stale rather than refetching while task tab is shown');
  await coord2.ensureCatalogFresh();
  assert.equal(catalogReads2, 1, 'Opening add/AI editor refreshes stale catalog once');
  await coord2.ensureCatalogFresh();
  assert.equal(catalogReads2, 1, 'Clean catalog does not refetch again');

  // Case 4: Save with catalogAffected = true refreshes catalog once (and coalesces with Realtime)
  rev2 = 23n;
  await coord2.afterSave({ catalogAffected: true, revision: '23', eventChangesCount: 1 });
  await coord2.onRealtimeEvent();
  assert.equal(taskReads2, 3);
  assert.equal(catalogReads2, 2);
});

test('1(a) ManagedTaskEditor SSR enables order note/image/customer editing on unmapped tasks while keeping booth metadata readonly', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());
  const { default: ManagedTaskEditor } = await server.ssrLoadModule('/src/components/ManagedTaskEditor.tsx') as
    typeof import('../src/components/ManagedTaskEditor.tsx');

  const unmappedTask = {
    row: {
      taskId: 'task-unmapped',
      taskVersion: '2',
      requestId: 'req-unmapped',
      eventBoothId: 'unmapped-booth',
      eventMapId: '',
      eventDay: '2026-12-30',
      venueName: '东京国际展示场',
      hallName: '东1馆',
      boothCode: 'Z-99',
      boothName: null,
      boothInfoUrl: null,
      boothURL: null,
      boothIsMapped: false,
      boothTaskNote: null,
      catalogImages: [],
      customerRef: 'cust-1',
      customerName: '小林',
      orderNoteCustomerId: 'cust-1',
      customerDemandId: 'dem-1',
      itemName: '未匹配新刊',
      quantityRequested: 1,
      unitLabel: '件',
      referenceUnitPriceMinor: 1000,
      maxUnitPriceMinor: null,
      priority: 'normal' as const,
      note: '原备注',
      boothCustomerNote: null,
      orderNoteImages: [],
      executionStatus: 'assigned' as const,
      resultStatus: 'not_recorded' as const,
    },
    state: {
      taskId: 'task-unmapped',
      version: '2',
      executionStatus: 'assigned' as const,
      resultStatus: 'not_recorded' as const,
      provisional: null,
      purchase: null,
      assigneeIds: [],
    },
  };

  const html = renderToStaticMarkup(createElement(ManagedTaskEditor, {
    priorityMode: 'three_tier',
    scope: { client: null as never, teamId: 't1', eventId: 'e1', userId: 'u1' },
    task: unmappedTask,
    days: ['2026-12-30'],
    disabled: false,
    soleBoothTask: true,
    boothTasks: [unmappedTask],
    revision: '5',
    onDelete: () => {},
    dayLabel: d => d ?? '未定',
    onSaved: async () => {},
    onRefresh: async () => {},
  }));

  // Order note upload button is enabled (rendered) even while boothIsMapped === false!
  assert.match(html, /aria-label="上传订单备注图"/);
  assert.match(html, /未匹配地图摊位，匹配后可编辑同摊备注与品书图/);
  // Textarea for customer order note must NOT be disabled.
  assert.doesNotMatch(html, /<textarea[^>]*disabled[^>]*>原备注<\/textarea>/);
});
