import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { FieldOperationsSnapshot, FieldTaskState } from '../src/lib/field-operations.ts';
import type { EventMapRow } from '../src/lib/event-maps.ts';
import {
  countCachedEventMapGeometries,
  createMemoryEventMapGeometryCacheStore,
  deleteEventMapGeometryCacheForEvent,
  loadEventFieldMap,
  writeEventMapGeometryCache,
} from '../src/lib/event-maps.ts';
import {
  clearFieldOfflineReadCache,
  createMemoryFieldOfflineReadCacheStore,
  deleteFieldOfflineReadCacheScope,
  isConsistentFieldDataPair,
  mergeFieldDataMonotonic,
  projectOfflineSnapshotWithOutbox,
  purgeEventFieldOfflineCaches,
  readFieldOfflineReadCache,
  resolveOfflineColdStartIdentity,
  writeFieldOfflineReadCachePatch,
  type FieldOfflineReadScope,
} from '../src/lib/field-offline-read-cache.ts';
import {
  computeWatermarkPollDelayMs,
  createFieldSyncWatermarkPoller,
  FIELD_SYNC_TIMEOUT_BACKOFF_MS,
  type FieldSyncWatermarks,
} from '../src/lib/field-sync-watermarks.ts';
import {
  buildFieldEmergencyBackupPayload,
  summarizeFieldOutboxStatus,
} from '../src/lib/field-outbox-backup.ts';
import {
  createFieldScreenWakeLockController,
  isScreenWakeLockSupported,
} from '../src/lib/field-wake-lock.ts';
import {
  preloadFieldOfflineBundle,
  type PreloadProgress,
} from '../src/lib/field-image-preload.ts';
import {
  clearLastFieldLocation,
  LAST_FIELD_LOCATION_STORAGE_KEY,
  readLastFieldLocation,
  resolveOfflineLastFieldLocation,
  saveLastFieldLocation,
  shouldAutoResumeLastFieldOffline,
} from '../src/lib/field-last-location.ts';
import { attemptChunkLoadRecovery } from '../src/lib/chunk-load-recovery.ts';
import { scheduleFieldLazyChunkWarmup } from '../src/lib/field-chunk-warmup.ts';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';
import { groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import type { BoothCompletionAttempt, BoothPurchaseAttempt } from '../src/lib/field-booth-outbox.ts';
import type { PurchaseAttempt } from '../src/lib/field-purchase-recovery.ts';
import type { ProductEditEntry } from '../src/lib/field-booth-product-outbox.ts';

const TEAM_ID = '00000000-0000-4000-8000-000000000101';
const EVENT_ID = '00000000-0000-4000-8000-000000000102';
const MAP_A_ID = '00000000-0000-4000-8000-000000000103';
const MAP_B_ID = '00000000-0000-4000-8000-000000000104';
const USER_A = '00000000-0000-4000-8000-000000000201';
const USER_B = '00000000-0000-4000-8000-000000000202';

function makeScope(overrides: Partial<FieldOfflineReadScope> = {}): FieldOfflineReadScope {
  return {
    projectRef: 'muatxhjhpynhkpogkbog',
    userId: USER_A,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    ...overrides,
  };
}

function makeTask(id: string, boothCode: string, overrides: Partial<CloudDemandTask> = {}): CloudDemandTask {
  return {
    taskId: id,
    taskVersion: '1',
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    eventMapId: MAP_A_ID,
    eventBoothId: `booth-${boothCode}`,
    boothCode,
    boothName: `Circle ${boothCode}`,
    hallName: '東123',
    venueName: '東京ビッグサイト',
    eventDay: '2026-12-30',
    customerName: 'Alice',
    itemName: `新刊セット ${boothCode}`,
    unitLabel: '部',
    quantityRequested: 2,
    referenceUnitPriceMinor: 1000,
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    priority: 'normal',
    ...overrides,
  } as CloudDemandTask;
}

function makeTaskState(taskId: string, overrides: Partial<FieldTaskState> = {}): FieldTaskState {
  return {
    taskId,
    version: '1',
    executionStatus: 'assigned',
    resultStatus: 'not_recorded',
    provisional: null,
    purchase: null,
    ...overrides,
  };
}

function makeSnapshot(revision: string, tasks: FieldTaskState[]): FieldOperationsSnapshot {
  return {
    revision,
    startsAt: null,
    canWrite: true,
    canFinalize: false,
    finalized: false,
    settlementId: null,
    remainingCount: tasks.filter(t => t.executionStatus !== 'done').length,
    pendingPriceCount: 0,
    knownTotalMinor: 0,
    totalMinor: 0,
    tasks,
  };
}

function makeMapRow(id: string, name: string, eventDay: string, templateVersionId: string): EventMapRow {
  return {
    id,
    name,
    event_day: eventDay,
    template_version_id: templateVersionId,
    published_booth_count: 1,
    created_at: '2026-12-20T00:00:00Z',
    event: { name: 'C109' },
    hall: { id: `hall-${id}`, name, venue: { id: 'venue-1', name: '東京ビッグサイト' } },
    template: { version: 1, template_id: `tpl-${id}` },
  };
}

function makeGeometryPayload(mapId: string, hallName: string, templateVersionId: string) {
  return {
    map: {
      id: mapId,
      eventId: EVENT_ID,
      hallId: `hall-${mapId}`,
      name: hallName,
      createdAt: '2026-12-20T00:00:00Z',
      templateId: `tpl-${mapId}`,
      templateVersionId,
      numbering: {
        prefixFormat: 'kanji',
        startNumber: 1,
        endNumber: 1,
        sides: ['a'],
        padWidth: 2,
      } as never,
      units: [
        {
          id: `booth-${mapId}-a01a`,
          code: '東A01a',
          cellId: 'cell-1',
          prefix: '東A',
          number: 1,
          suffix: 'a',
          hitArea: { x: 0.1, y: 0.1, width: 0.02, height: 0.02 },
        },
      ],
    },
    eventDay: '2026-12-30',
    eventName: 'C109',
    venueName: '東京ビッグサイト',
    hallName,
  };
}

// ============================================================================
// 1. Service Worker (public/sw.js): App Shell 3.5s timeout, static assets, bypasses
// ============================================================================

function loadServiceWorkerHarness(fetchImpl: (req: Request, init?: RequestInit) => Promise<Response>) {
  const swSource = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  const cacheBuckets = new Map<string, Map<string, Response>>();
  const listeners = new Map<string, Array<(event: unknown) => void>>();

  const cachesMock = {
    async open(name: string) {
      let bucket = cacheBuckets.get(name);
      if (!bucket) {
        bucket = new Map();
        cacheBuckets.set(name, bucket);
      }
      return {
        async match(req: Request | string) {
          const key = typeof req === 'string' ? new URL(req, 'https://skby.app').href : req.url;
          const hit = bucket!.get(key);
          return hit ? hit.clone() : undefined;
        },
        async put(req: Request | string, res: Response) {
          const key = typeof req === 'string' ? new URL(req, 'https://skby.app').href : req.url;
          bucket!.set(key, res.clone());
        },
        async keys() {
          return [...bucket!.keys()].map(url => new Request(url));
        },
        async delete(req: Request | string) {
          const key = typeof req === 'string' ? new URL(req, 'https://skby.app').href : req.url;
          return bucket!.delete(key);
        },
      };
    },
    async keys() {
      return [...cacheBuckets.keys()];
    },
    async delete(name: string) {
      return cacheBuckets.delete(name);
    },
  };

  const selfMock: Record<string, unknown> = {
    location: new URL('https://skby.app/sw.js'),
    skipWaiting: async () => {},
    clients: {
      claim: async () => {},
      matchAll: async () => [],
      openWindow: async () => {},
    },
    registration: { showNotification: async () => {} },
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
  };

  const context = vm.createContext({
    self: selfMock,
    caches: cachesMock,
    fetch: fetchImpl,
    URL,
    URLSearchParams,
    Request,
    Response,
    Headers,
    AbortController,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(swSource, context);

  async function dispatchFetch(request: { url: string; method?: string; mode?: string }): Promise<Response | null> {
    let respondedWith: Promise<Response> | null = null;
    const waitPromises: Promise<unknown>[] = [];
    const req = new Request(request.url, { method: request.method ?? 'GET' });
    Object.defineProperty(req, 'mode', { value: request.mode ?? 'cors', configurable: true });
    const event = {
      request: req,
      respondWith(promise: Promise<Response> | Response) {
        respondedWith = Promise.resolve(promise);
      },
      waitUntil(promise: Promise<unknown>) {
        waitPromises.push(Promise.resolve(promise));
      },
    };
    for (const fn of listeners.get('fetch') ?? []) fn(event);
    const pending = respondedWith as Promise<Response> | null;
    const response = pending ? await pending : null;
    await Promise.allSettled(waitPromises);
    return response;
  }

  async function dispatchLifecycle(type: 'install' | 'activate') {
    const waitPromises: Promise<unknown>[] = [];
    const event = { waitUntil(p: Promise<unknown>) { waitPromises.push(Promise.resolve(p)); } };
    for (const fn of listeners.get(type) ?? []) fn(event);
    await Promise.all(waitPromises);
  }

  return { cacheBuckets, dispatchFetch, dispatchLifecycle };
}

test('1a. sw.js caches same-origin App Shell HTML, falls back to cached shell when offline or hanging > 3.5s, and never intercepts OAuth/API/cross-origin', async () => {
  let mode: 'online' | 'offline' | 'hang' = 'online';
  let networkCalls = 0;

  const sw = loadServiceWorkerHarness(async (req, init) => {
    networkCalls++;
    if (mode === 'offline') throw new TypeError('Failed to fetch');
    if (mode === 'hang') {
      return await new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
    }
    const url = new URL(req.url);
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return new Response('<!doctype html><html><body><div id="root">SOKUBUY_SHELL</div></body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (url.pathname === '/assets/field-abc123.js') {
      return new Response('console.log("field-chunk");', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript; charset=utf-8' },
      });
    }
    if (url.pathname === '/assets/poison-missing.js') {
      // Simulate SPA fallback returning HTML for a deleted JS chunk: MUST NOT be cached!
      return new Response('<!doctype html><html><body>fallback</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  // Bypass invariants: OAuth callback, cross-origin API/S3, non-GET must NEVER be intercepted
  assert.equal(await sw.dispatchFetch({ url: 'https://skby.app/?code=pkce-123', mode: 'navigate' }), null);
  assert.equal(await sw.dispatchFetch({ url: 'https://muatxhjhpynhkpogkbog.supabase.co/rest/v1/rpc/field_snapshot' }), null);
  assert.equal(await sw.dispatchFetch({ url: 'https://d123.cloudfront.net/media/img.webp' }), null);
  assert.equal(await sw.dispatchFetch({ url: 'https://skby.app/assets/field-abc123.js', method: 'POST' }), null);

  // First online navigation caches index.html App Shell
  const onlineShell = await sw.dispatchFetch({ url: 'https://skby.app/', mode: 'navigate' });
  assert.ok(onlineShell);
  assert.match(await onlineShell.text(), /SOKUBUY_SHELL/);

  // Offline navigation returns cached App Shell instead of offlinePage
  mode = 'offline';
  const offlineShell = await sw.dispatchFetch({ url: 'https://skby.app/', mode: 'navigate' });
  assert.ok(offlineShell);
  assert.match(await offlineShell.text(), /SOKUBUY_SHELL/);

  // Fake-online hanging > 3.5s falls back cleanly to cached App Shell within ~4s
  mode = 'hang';
  const started = Date.now();
  const timedOutShell = await sw.dispatchFetch({ url: 'https://skby.app/', mode: 'navigate' });
  const elapsed = Date.now() - started;
  assert.ok(timedOutShell);
  assert.match(await timedOutShell.text(), /SOKUBUY_SHELL/);
  assert.ok(elapsed >= 3200 && elapsed < 5000, `Expected ~3.5s navigate timeout, took ${elapsed}ms`);

  // Hashed /assets/* uses Cache-First and refuses to cache poisoned HTML fallback
  mode = 'online';
  const callsBeforeAsset = networkCalls;
  const firstJs = await sw.dispatchFetch({ url: 'https://skby.app/assets/field-abc123.js' });
  assert.ok(firstJs);
  assert.equal(networkCalls, callsBeforeAsset + 1);
  const secondJs = await sw.dispatchFetch({ url: 'https://skby.app/assets/field-abc123.js' });
  assert.ok(secondJs);
  assert.equal(networkCalls, callsBeforeAsset + 1, 'Second request for hashed /assets/* must serve from cache without hitting network');

  await sw.dispatchFetch({ url: 'https://skby.app/assets/poison-missing.js' });
  const staticBucket = sw.cacheBuckets.get('sokubuy-static-assets-v1');
  assert.equal(staticBucket?.has('https://skby.app/assets/poison-missing.js'), false, 'HTML fallback must NEVER poison /assets/* cache');

  // Activate cleans old sokubuy caches while preserving stallrun-field-push-v1
  sw.cacheBuckets.set('stallrun-field-push-v1', new Map([['https://skby.app/__stallrun-field-push-actor', new Response('{}')]]));
  sw.cacheBuckets.set('sokubuy-app-shell-v0', new Map());
  sw.cacheBuckets.set('sokubuy-static-assets-v0', new Map());
  await sw.dispatchLifecycle('activate');
  assert.equal(sw.cacheBuckets.has('stallrun-field-push-v1'), true, 'Push cache must NEVER be deleted');
  assert.equal(sw.cacheBuckets.has('sokubuy-app-shell-v0'), false, 'Stale app shell cache must be cleaned');
  assert.equal(sw.cacheBuckets.has('sokubuy-static-assets-v0'), false, 'Stale static asset cache must be cleaned');
});

// ============================================================================
// 2. Offline Read Cache Isolation, Sign-out / 42501 Purge, Cold-Start & Outbox Overlay
// ============================================================================

test('2a. field-offline-read-cache strictly isolates by (projectRef, userId, teamId, eventId) and purges completely on SIGNED_OUT or 42501 revocation', async () => {
  const store = createMemoryFieldOfflineReadCacheStore();
  const scopeA = makeScope({ userId: USER_A });
  const scopeOtherEvent = makeScope({ userId: USER_A, eventId: '00000000-0000-4000-8000-000000000999' });
  const scopeOtherProject = makeScope({ userId: USER_A, projectRef: 'other-project-ref' });
  const scopeUserB = makeScope({ userId: USER_B });

  const task1 = makeTask('t-1', '東A01a');
  const snap10 = makeSnapshot('10', [makeTaskState('t-1', { version: '2' })]);
  const maps = [makeMapRow(MAP_A_ID, '東123', '2026-12-30', 'tpl-v1')];

  await writeFieldOfflineReadCachePatch(scopeA, {
    maps,
    calendar: { days: ['2026-12-30', '2026-12-31'], revision: '3', schedules: [] },
    fieldData: { rows: [task1], snapshot: snap10 },
  }, store);

  // Same scope reads back intact
  const readA = await readFieldOfflineReadCache(scopeA, store);
  assert.ok(readA);
  assert.equal(readA.maps?.length, 1);
  assert.equal(readA.fieldData?.snapshot.revision, '10');

  // Monotonic guard: older revision MUST NOT overwrite newer cached revision
  await writeFieldOfflineReadCachePatch(scopeA, {
    fieldData: { rows: [task1], snapshot: makeSnapshot('8', [makeTaskState('t-1', { version: '1' })]) },
  }, store);
  const afterStaleWrite = await readFieldOfflineReadCache(scopeA, store);
  assert.equal(afterStaleWrite?.fieldData?.snapshot.revision, '10', 'Stale snapshot revision must never regress cached revision');

  // Different eventId or projectRef cannot read scopeA's cache
  assert.equal(await readFieldOfflineReadCache(scopeOtherEvent, store), undefined);
  assert.equal(await readFieldOfflineReadCache(scopeOtherProject, store), undefined);

  // Reading as a different userId returns undefined AND purges USER_A's records on device
  assert.equal(await readFieldOfflineReadCache(scopeUserB, store), undefined);
  assert.equal(store.size(), 0, 'Switching userId must purge previous user offline read snapshots');

  // Re-write two events for USER_A, then verify 42501 scope delete vs SIGNED_OUT full clear
  await writeFieldOfflineReadCachePatch(scopeA, { maps }, store);
  await writeFieldOfflineReadCachePatch(scopeOtherEvent, { maps }, store);
  assert.equal(store.size(), 2);

  // 42501 access revocation clears the revoked event scope immediately
  await deleteFieldOfflineReadCacheScope(scopeA, store);
  assert.equal(await readFieldOfflineReadCache(scopeA, store), undefined);
  assert.ok(await readFieldOfflineReadCache(scopeOtherEvent, store));

  // SIGNED_OUT clears 100% of cached scopes
  await clearFieldOfflineReadCache(undefined, store);
  assert.equal(store.size(), 0);
});

test('2b. resolveOfflineColdStartIdentity only permits local session entry when offline/retryable AND directory + map geometry exist; 401/403 immediately purges caches', async () => {
  const readStore = createMemoryFieldOfflineReadCacheStore();
  const geoStore = createMemoryEventMapGeometryCacheStore();
  const scope = makeScope();
  const maps = [makeMapRow(MAP_A_ID, '東123', '2026-12-30', 'tpl-v1')];

  const sessionClient = (userId: string | null, isAnonymous = false) => ({
    auth: {
      getSession: async () => ({
        data: { session: userId ? { user: { id: userId, is_anonymous: isAnonymous } } : null },
        error: null,
      }),
    },
  }) as unknown as SupabaseClient;

  // Missing local cache -> refused even with valid local session
  const noCache = await resolveOfflineColdStartIdentity({
    client: sessionClient(USER_A),
    projectRef: scope.projectRef,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_A_ID,
    readStore,
    geometryStore: geoStore,
  });
  assert.equal(noCache.allowed, false);

  // Seed directory ONLY (no geometry) -> still refused
  await writeFieldOfflineReadCachePatch(scope, { maps }, readStore);
  const noGeo = await resolveOfflineColdStartIdentity({
    client: sessionClient(USER_A),
    projectRef: scope.projectRef,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_A_ID,
    readStore,
    geometryStore: geoStore,
  });
  assert.equal(noGeo.allowed, false);

  // Seed geometry for MAP_A_ID -> now offline cold-start is ALLOWED!
  await writeEventMapGeometryCache(
    { userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID, templateVersionId: 'tpl-v1' },
    makeGeometryPayload(MAP_A_ID, '東123', 'tpl-v1'),
    geoStore,
  );
  const allowed = await resolveOfflineColdStartIdentity({
    client: sessionClient(USER_A),
    projectRef: scope.projectRef,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_A_ID,
    readStore,
    geometryStore: geoStore,
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.userId, USER_A);

  // Anonymous session -> NEVER allowed
  const anon = await resolveOfflineColdStartIdentity({
    client: sessionClient(USER_A, true),
    projectRef: scope.projectRef,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_A_ID,
    readStore,
    geometryStore: geoStore,
  });
  assert.equal(anon.allowed, false);

  // Different user session -> NEVER allowed and cannot see USER_A's cache
  const wrongUser = await resolveOfflineColdStartIdentity({
    client: sessionClient(USER_B),
    projectRef: scope.projectRef,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_A_ID,
    readStore,
    geometryStore: geoStore,
  });
  assert.equal(wrongUser.allowed, false);
});

test('2c. cold-start cached snapshot hydration preserves pending local Outbox overlays and never lets stale cloud snapshot overwrite unsynced local toggles', () => {
  const rowA = makeTask('task-a', '東A01a');
  const rowB = makeTask('task-b', '東A02b');
  const rows = [rowA, rowB];
  const groups = new Map(groupFieldBoothTodos(rows).map(g => [g.id, g]));
  const groupA = [...groups.values()].find(g => g.task.taskId === 'task-a')!;
  const groupB = [...groups.values()].find(g => g.task.taskId === 'task-b')!;

  const cachedSnap = makeSnapshot('10', [
    makeTaskState('task-a', { version: '2', executionStatus: 'assigned' }),
    makeTaskState('task-b', { version: '3', executionStatus: 'assigned' }),
  ]);

  // Simulate local unsynced Outbox entries:
  // 1) Booth A marked done in completion outbox (pending offline)
  const completionA: BoothCompletionAttempt = {
    key: 'k-a',
    scope: 's',
    id: 'op-comp-a',
    groupId: groupA.id,
    rows: groupA.rows,
    states: new Map([['task-a', makeTaskState('task-a', { version: '2', executionStatus: 'assigned' })]]),
    kind: 'completion',
    target: true,
    completed: true,
    recordPurchase: true,
  };
  // 2) Booth B recorded purchase in booth purchase outbox (pending offline)
  const purchaseB: BoothPurchaseAttempt = {
    key: 'k-b',
    scope: 's',
    id: 'op-pur-b',
    groupId: groupB.id,
    rows: groupB.rows,
    states: new Map([['task-b', makeTaskState('task-b', { version: '3', executionStatus: 'assigned' })]]),
    kind: 'purchase',
    draft: {
      outcome: 'partial',
      products: [{ key: 'item-1', quantity: 1, actualUnitPriceMinor: 1000 }],
      amountMinor: 1000,
      amountSource: 'manual',
      note: '离线买到1本',
      images: [],
    },
  };

  const projected = projectOfflineSnapshotWithOutbox({
    rows,
    snapshot: cachedSnap,
    boothCompletions: new Map([[groupA.id, completionA]]),
    boothPurchases: new Map([[groupB.id, purchaseB]]),
  });

  assert.equal(projected.get('task-a')?.executionStatus, 'done', 'Pending offline booth completion must overlay cached snapshot');
  assert.equal(projected.get('task-b')?.executionStatus, 'done', 'Pending offline booth purchase must overlay cached snapshot');
  assert.equal(projected.get('task-b')?.resultStatus, 'partial', 'Pending offline booth purchase outcome must be preserved');

  // Monotonic merge refuses to overwrite newer live data with older cached snapshot
  const liveData = { rows, snapshot: makeSnapshot('15', [makeTaskState('task-a', { version: '4', executionStatus: 'done' }), makeTaskState('task-b', { version: '3' })]) };
  const merged = mergeFieldDataMonotonic(liveData, { rows, snapshot: cachedSnap });
  assert.equal(merged.snapshot.revision, '15');
});

// ============================================================================
// 3. All-Hall Geometry Pre-warming & One-Click Pre-Battle Prep
// ============================================================================

test('3. countCachedEventMapGeometries & preloadFieldOfflineBundle pre-warm all unvisited halls, snapshot cache, and lazy chunks', async () => {
  const geoStore = createMemoryEventMapGeometryCacheStore();
  const readStore = createMemoryFieldOfflineReadCacheStore();
  const maps = [
    makeMapRow(MAP_A_ID, '東123', '2026-12-30', 'tpl-a-v1'),
    makeMapRow(MAP_B_ID, '西12', '2026-12-30', 'tpl-b-v1'),
  ];

  // Before preheat: 0/2 halls ready
  const before = await countCachedEventMapGeometries({ userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID }, maps, geoStore);
  assert.deepEqual(before, { ready: 0, total: 2, missingMapIds: [MAP_A_ID, MAP_B_ID] });

  const fetchedMaps: string[] = [];
  let chunksWarmedCount = 0;
  const rows = [makeTask('t-1', '東A01a', { taskVersion: '5' })];
  const snapshot = makeSnapshot('22', [makeTaskState('t-1', { version: '5' })]);

  const makeChain = (result: { data: unknown; error: unknown }) => {
    const chain: Record<string, unknown> = {
      eq: () => chain, neq: () => chain, gt: () => chain, order: () => chain,
      limit: () => chain, setHeader: () => chain, abortSignal: () => chain,
      maybeSingle: () => chain,
      then: (ok?: (v: unknown) => unknown, err?: (e: unknown) => unknown) => Promise.resolve(result).then(ok, err),
    };
    return chain;
  };

  const client = {
    supabaseUrl: 'https://muatxhjhpynhkpogkbog.supabase.co',
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: USER_A, is_anonymous: false }, access_token: 'tok' } },
        error: null,
      }),
    },
    rpc(name: string, args?: Record<string, unknown>) {
      if (name === 'list_event_maps_ordered') return makeChain({ data: maps, error: null });
      if (name === 'get_event_field_map') {
        const id = String(args?.p_map_id);
        fetchedMaps.push(id);
        const target = maps.find(m => m.id === id)!;
        const payload = makeGeometryPayload(target.id, target.name, target.template_version_id!);
        return makeChain({
          data: {
            id: target.id,
            hall_id: payload.map.hallId,
            name: target.name,
            event_day: target.event_day,
            created_at: payload.map.createdAt,
            template_id: payload.map.templateId,
            template_version_id: target.template_version_id,
            schema_version: 1,
            rules: payload.map.numbering,
            units: payload.map.units,
            units_complete: true,
            background: null,
            hall_name: payload.hallName,
            venue_name: payload.venueName,
            event_name: payload.eventName,
          },
          error: null,
        });
      }
      if (name === 'list_demand_tasks') return makeChain({ data: [], error: null });
      if (name === 'field_snapshot') return makeChain({ data: snapshot, error: null });
      return makeChain({ data: [], error: null });
    },
    from: () => ({ select: () => makeChain({ data: [], error: null }) }),
    storage: { from: () => ({ setHeader() { return this; }, list: async () => ({ data: [], error: null }) }) },
    functions: { invoke: async () => ({ data: { items: [], hasMore: false, nextCursor: null }, error: null }) },
  } as unknown as SupabaseClient;

  const progressLog: PreloadProgress[] = [];
  const result = await preloadFieldOfflineBundle(
    {
      client,
      projectRef: 'muatxhjhpynhkpogkbog',
      teamId: TEAM_ID,
      eventId: EVENT_ID,
      userId: USER_A,
      maps,
      eventDay: '2026-12-30',
    },
    new AbortController().signal,
    p => progressLog.push({ ...p }),
    {
      geometryStore: geoStore,
      readCacheStore: readStore,
      warmChunks: async () => {
        chunksWarmedCount++;
        return { total: 5, warmed: 5, failed: 0, appShellReady: true };
      },
      skipImageWarmup: true,
      loadFieldSnapshot: async () => ({ rows, snapshot }),
    },
  );

  assert.deepEqual(fetchedMaps, [MAP_A_ID, MAP_B_ID], 'Every applied hall map must be pre-warmed');
  assert.equal(chunksWarmedCount, 1);
  assert.equal(result.mapsTotal, 2);
  assert.equal(result.mapsReady, 2);
  assert.equal(result.mapsFailed, 0);
  assert.equal(result.snapshotSaved, true);
  assert.equal(result.chunksWarmed, true);

  const after = await countCachedEventMapGeometries({ userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID }, maps, geoStore);
  assert.deepEqual(after, { ready: 2, total: 2, missingMapIds: [] });

  const cachedRead = await readFieldOfflineReadCache(makeScope(), readStore);
  assert.equal(cachedRead?.maps?.length, 2);
  assert.equal(cachedRead?.fieldData?.snapshot.revision, '22');

  // Verify idle chunk warmup scheduling and cancelation
  let warmed = false;
  const cancel = scheduleFieldLazyChunkWarmup({
    delayMs: 10,
    run: async () => { warmed = true; },
  });
  cancel();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(warmed, false, 'Cancelled idle warmup must not execute');
});

// ============================================================================
// 4. Watermark Consecutive Timeout Exponential Backoff (30s -> 60s -> 90s) & Reset
// ============================================================================

test('4. field-sync-watermarks backs off 30s -> 60s -> 90s on consecutive network/timeout errors and resets immediately on success or resetBackoff()', async () => {
  assert.deepEqual([...FIELD_SYNC_TIMEOUT_BACKOFF_MS], [30_000, 60_000, 90_000]);
  assert.equal(computeWatermarkPollDelayMs({ baseIntervalMs: 7000, consecutiveTimeoutErrors: 0, jitterMinMs: 0, jitterMaxMs: 0 }), 7000);
  assert.equal(computeWatermarkPollDelayMs({ baseIntervalMs: 7000, consecutiveTimeoutErrors: 1, jitterMinMs: 0, jitterMaxMs: 0 }), 30_000);
  assert.equal(computeWatermarkPollDelayMs({ baseIntervalMs: 7000, consecutiveTimeoutErrors: 2, jitterMinMs: 0, jitterMaxMs: 0 }), 60_000);
  assert.equal(computeWatermarkPollDelayMs({ baseIntervalMs: 7000, consecutiveTimeoutErrors: 3, jitterMinMs: 0, jitterMaxMs: 0 }), 90_000);
  assert.equal(computeWatermarkPollDelayMs({ baseIntervalMs: 7000, consecutiveTimeoutErrors: 6, jitterMinMs: 0, jitterMaxMs: 0 }), 90_000);

  let nextId = 1;
  const scheduled = new Map<number, { fn: () => void; delay: number }>();
  const delays: number[] = [];
  const scheduler = {
    setTimeout(fn: () => void, delay: number) {
      const id = nextId++;
      delays.push(delay);
      scheduled.set(id, { fn, delay });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimeout(id: ReturnType<typeof setTimeout> | undefined) {
      if (id !== undefined) scheduled.delete(id as unknown as number);
    },
    async flushNext() {
      const first = scheduled.entries().next().value as [number, { fn: () => void; delay: number }] | undefined;
      if (!first) return false;
      scheduled.delete(first[0]);
      first[1].fn();
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      return true;
    },
  };

  let mode: 'timeout' | 'ok' = 'timeout';
  const wm: FieldSyncWatermarks = {
    event_revision: 5,
    schedule_revision: 1,
    field_data_watermark: '5:t',
    marks_watermark: 'm:1',
    routes_watermark: 'r:1',
    deferrals_watermark: 'd:1',
  };
  const client = {
    rpc() {
      return {
        setHeader() { return this; },
        abortSignal: async () => mode === 'timeout'
          ? { data: null, error: { code: '57014', message: 'statement timeout' } }
          : { data: wm, error: null },
      };
    },
  } as unknown as SupabaseClient;

  const poller = createFieldSyncWatermarkPoller({
    client,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    baseIntervalMs: 7000,
    jitterMinMs: 0,
    jitterMaxMs: 0,
    setTimeoutFn: scheduler.setTimeout,
    clearTimeoutFn: scheduler.clearTimeout,
    onSync: async () => {},
  });

  poller.start();
  assert.equal(delays.at(-1), 7000);

  // Timeout 1 -> 30s
  await scheduler.flushNext();
  assert.equal(delays.at(-1), 30_000);
  // Timeout 2 -> 60s
  await scheduler.flushNext();
  assert.equal(delays.at(-1), 60_000);
  // Timeout 3 -> 90s
  await scheduler.flushNext();
  assert.equal(delays.at(-1), 90_000);
  // Timeout 4 -> stays capped at 90s
  await scheduler.flushNext();
  assert.equal(delays.at(-1), 90_000);

  // Explicit resetBackoff() (e.g., online event or manual pull-to-refresh) immediately returns to 7s
  poller.resetBackoff();
  assert.equal(delays.at(-1), 7000);

  // Back off once again, then recover via successful watermark response
  await scheduler.flushNext();
  assert.equal(delays.at(-1), 30_000);
  mode = 'ok';
  await scheduler.flushNext();
  assert.equal(delays.at(-1), 7000, 'Any successful response must immediately reset backoff');

  poller.stop();
});

// ============================================================================
// 5. Outbox Unified Counter & Emergency Backup JSON (Integrity + Zero Token Leak)
// ============================================================================

test('5. summarizeFieldOutboxStatus & buildFieldEmergencyBackupPayload aggregate all 3 queues cleanly with zero secret/token leakage', () => {
  const row1 = makeTask('t-1', '東A01a');
  const row2 = makeTask('t-2', '東A02b');
  const row3 = makeTask('t-3', '東A03c');
  const rows = [row1, row2, row3];
  const groups = new Map(groupFieldBoothTodos(rows).map(g => [g.id, g]));
  const group1 = [...groups.values()].find(g => g.task.taskId === 't-1')!;
  const group2 = [...groups.values()].find(g => g.task.taskId === 't-2')!;

  const boothPurchases: BoothPurchaseAttempt[] = [{
    key: 'bp-1',
    scope: 's',
    id: 'op-bp-1',
    groupId: group1.id,
    rows: group1.rows,
    states: new Map([['t-1', makeTaskState('t-1')]]),
    kind: 'purchase',
    error: 'Offline',
    draft: {
      outcome: 'purchased',
      products: [{ key: 'item-a', quantity: 2, actualUnitPriceMinor: 1000 }],
      amountMinor: 2000,
      amountSource: 'manual',
      note: '已买齐',
      images: [],
    },
  }];

  const boothCompletions: BoothCompletionAttempt[] = [
    {
      key: 'bc-1',
      scope: 's/c',
      id: 'op-bc-1',
      groupId: group2.id,
      rows: group2.rows,
      states: new Map([['t-2', makeTaskState('t-2')]]),
      kind: 'completion',
      target: true,
      completed: true,
    },
    {
      key: 'bc-ack',
      scope: 's/c',
      id: 'op-bc-ack',
      groupId: 'already-synced',
      rows: group2.rows,
      states: new Map([['t-2', makeTaskState('t-2')]]),
      kind: 'completion',
      target: true,
      completed: true,
      acknowledged: true,
    },
  ];

  const legacyAttempt: PurchaseAttempt = {
    id: 'op-leg-1',
    createdAt: 1_700_000_000_000,
    status: 'rejected',
    error: 'Version conflict',
    command: {
      type: 'record',
      taskId: 't-3',
      version: '1',
      quantity: 1,
      unitPriceMinor: 500,
      note: '少货1本',
      resultStatus: 'partial',
    },
    draft: {
      id: 'op-leg-1',
      stamp: 'op-leg-1',
      taskId: 't-3',
      version: '1',
      quantity: '1',
      price: '500',
      note: '少货1本',
      cancelled: false,
      updatedAt: 1_700_000_000_000,
    },
  };

  const productEdits: ProductEditEntry[] = [{
    operationId: 'op-pe-1',
    scope: 's',
    groupId: group1.id,
    anchorTaskId: 't-1',
    versions: { 't-1': '1' },
    key: 'item-key',
    field: 'price',
    value: 1500,
    expectedRevision: null,
    created: 1_700_000_001_000,
  }];

  const states = new Map<string, FieldTaskState>([
    ['t-1', makeTaskState('t-1')],
    ['t-2', makeTaskState('t-2')],
    ['t-3', makeTaskState('t-3', {
      executionStatus: 'done',
      resultStatus: 'purchased',
      purchase: {
        id: 'pur-3',
        quantity: 2,
        unitPriceMinor: 1000,
        amountMinor: 2000,
        note: '已完成购买',
        resultStatus: 'purchased',
        recordedBy: USER_A,
        recordedAt: '2026-12-30T02:00:00Z',
      },
    })],
  ]);

  const summary = summarizeFieldOutboxStatus({
    boothPurchases,
    boothCompletions,
    legacyPurchases: [legacyAttempt],
    productEdits,
  });
  // 1 pending boothPurchase + 1 unacknowledged boothCompletion + 1 rejected legacy + 1 pending productEdit = 4
  assert.equal(summary.pendingCount, 3);
  assert.equal(summary.rejectedCount, 1);
  assert.equal(summary.totalAttentionCount, 4);

  const payload = buildFieldEmergencyBackupPayload({
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    eventName: 'Comiket 109',
    eventDay: '2026-12-30',
    appVersion: '0.7.1',
    rows,
    states,
    boothsById: groups,
    boothPurchases,
    boothCompletions,
    legacyPurchases: [legacyAttempt],
    productEdits,
    // Even if noisy extra fields were cast in, they must NEVER leak into serialized JSON
    ...({ access_token: 'eyJhbGciOiJIUzI1NiJ9.SECRET.SIG', authorization: 'Bearer super-secret' } as Record<string, unknown>),
  });

  assert.equal(payload.format, 'stallrun.field-emergency-backup.v1');
  assert.equal(payload.summary.unsyncedTotal, 4);
  assert.equal(payload.summary.pendingBoothPurchases, 1);
  assert.equal(payload.summary.pendingBoothCompletions, 1);
  assert.equal(payload.summary.pendingLegacyPurchases, 1);
  assert.equal(payload.summary.pendingProductEdits, 1);
  assert.equal(payload.summary.rejectedTotal, 1);
  assert.equal(payload.summary.recordedPurchases, 1);
  assert.equal(payload.unsynced.boothPurchases[0].boothCode, '東A01a');
  assert.equal(payload.unsynced.boothCompletions[0].boothCode, '東A02b');
  assert.equal(payload.unsynced.legacyPurchases[0].boothCode, '東A03c');
  assert.equal(payload.unsynced.productEdits[0].boothCode, '東A01a');
  assert.equal(payload.recordedPurchases[0].amountMinor, 2000);

  const rawJson = JSON.stringify(payload);
  assert.doesNotMatch(rawJson, /access_token|refresh_token|authorization|Bearer\s+|eyJ[A-Za-z0-9_-]{8,}|apikey/i,
    'Emergency backup JSON must never leak auth tokens, bearer headers, or API keys');
});

// ============================================================================
// 6. Screen Wake Lock Preference & Visibility Lifecycle
// ============================================================================

test('6. keepScreenAwake defaults to false, round-trips in preferences, and wake lock releases on hidden/disable', async () => {
  const defaults = defaultFieldPreferences();
  assert.equal(defaults.keepScreenAwake, false);
  assert.equal(parseFieldPreferences({ keepScreenAwake: true }).keepScreenAwake, true);
  assert.equal(parseFieldPreferences({}).keepScreenAwake, false);

  let requests = 0;
  let releases = 0;
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const nav = {
    wakeLock: {
      async request(type: string) {
        assert.equal(type, 'screen');
        requests++;
        let released = false;
        const target = new EventTarget();
        return Object.assign(target, {
          get released() { return released; },
          async release() {
            if (released) return;
            released = true;
            releases++;
            target.dispatchEvent(new Event('release'));
          },
        });
      },
    },
  };

  assert.equal(isScreenWakeLockSupported(nav as never), true);
  assert.equal(isScreenWakeLockSupported({} as never), false);

  const controller = createFieldScreenWakeLockController({
    navigator: nav as never,
    document: doc as unknown as Document,
  });

  await controller.setEnabled(true);
  assert.equal(requests, 1);
  assert.equal(releases, 0);

  // Page hidden -> automatically releases wake lock to save battery
  doc.visibilityState = 'hidden';
  doc.dispatchEvent(new Event('visibilitychange'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(releases, 1);

  // Page visible again -> re-acquires automatically
  doc.visibilityState = 'visible';
  doc.dispatchEvent(new Event('visibilitychange'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 2);

  // Disabling releases immediately
  await controller.setEnabled(false);
  assert.equal(releases, 2);

  controller.dispose();
});

// ============================================================================
// 7. SSR Verification of Settings Outbox Card, Pre-Battle Checklist & Wake Lock
// ============================================================================

test('7. FieldSettingsPanel & NavDeviceSubpage SSR render Outbox escape hatch, pre-battle checklist, and wake lock cleanly in zh-CN / ja / en', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());

  const i18n = await server.ssrLoadModule('/src/i18n/index.ts') as typeof import('../src/i18n/index.ts');
  const { default: FieldSettingsPanel } = await server.ssrLoadModule('/src/components/FieldSettingsPanel.tsx') as
    typeof import('../src/components/FieldSettingsPanel.tsx');
  const { defaultFieldRouteArrowStyle } = await server.ssrLoadModule('/src/lib/field-route-arrow-style.ts') as
    typeof import('../src/lib/field-route-arrow-style.ts');

  const props = {
    preferences: defaultFieldPreferences(),
    onChange() {},
    routeArrowStyle: { ...defaultFieldRouteArrowStyle },
    onRouteArrowStyleChange() {},
    client: {} as never,
    userId: USER_A,
    markCommands: { snapshot: undefined, commands: [], error: '', loading: false, saving: false, refresh: async () => {}, save: async () => {} } as never,
    imagePreload: {
      current: undefined,
      summary: { count: 12, preloadedCount: 12, bytes: 2_400_000, updatedAt: Date.now(), manifestTotal: 20, manifestReadyCount: 12 },
      readiness: {
        images: { count: 12, preloadedCount: 12, bytes: 2_400_000, updatedAt: Date.now(), manifestTotal: 20, manifestReadyCount: 12 },
        mapsReady: 2,
        mapsTotal: 3,
        hasMapsSnapshot: true,
        hasTaskSnapshot: true,
        snapshotUpdatedAt: Date.now(),
        appShell: { swSupported: true, swControlled: true, shellCached: true, chunksWarmed: true },
      },
      start: () => {},
      stop: () => {},
      refreshSummary: () => {},
    },
    outbox: {
      summary: {
        pendingBoothPurchases: 1,
        pendingBoothCompletions: 1,
        pendingLegacyPurchases: 0,
        pendingProductEdits: 0,
        pendingCount: 2,
        rejectedCount: 1,
        totalAttentionCount: 3,
      },
      recordedCount: 5,
      items: [
        { id: '1', kind: 'purchase' as const, boothCode: '東A01a', detail: 'Offline pending' },
        { id: '2', kind: 'completion' as const, boothCode: '西B12b', detail: 'Conflict', rejected: true },
      ],
      onRetryAll: () => {},
      onExportBackup: async () => ({ ok: true as const, method: 'download' as const, filename: 'stallrun-field-backup.json', bytes: 512 }),
    },
    subpage: null as null | 'nav-device',
    onSubpageChange() {},
    markExitGuardRef: { current: null },
    online: false,
  };

  try {
    for (const locale of ['zh-CN', 'ja', 'en'] as const) {
      i18n.setLocale(locale);
      const html = renderToStaticMarkup(createElement(FieldSettingsPanel, props));
      const navHtml = renderToStaticMarkup(createElement(FieldSettingsPanel, { ...props, subpage: 'nav-device' }));
      assert.equal(html.includes('undefined'), false, `FieldSettingsPanel (${locale}) must not render undefined`);
      assert.equal(navHtml.includes('undefined'), false, `NavDeviceSubpage (${locale}) must not render undefined`);
      // Rejected entry must be prioritized ahead of pending entries in Outbox card
      assert.ok(html.indexOf('西B12b') < html.indexOf('東A01a'), `Rejected booth must sort before pending booth (${locale})`);
      assert.match(html, /2 \/ 3/);
      assert.match(html, /12 \/ 20/);
      assert.match(html, /\.json/);
      if (locale === 'zh-CN') {
        assert.match(html, /一键战前离线整备/);
        assert.match(html, /本机待同步队列/);
        assert.match(navHtml, /跑摊时保持屏幕常亮/);
      } else if (locale === 'ja') {
        assert.match(html, /ワンタップ事前オフライン準備/);
        assert.match(html, /端末の未同期キュー/);
        assert.match(navHtml, /買い回り中は画面を常時点灯/);
      } else {
        assert.match(html, /Pre-event offline prep/);
        assert.match(html, /Local unsynced queue/);
        assert.match(navHtml, /Keep screen awake while running/);
      }
    }
  } finally {
    i18n.setLocale('zh-CN');
  }
});

// ============================================================================
// 8. Blind-Review P1/P2 Regression Guards (SW Atomic Commit, Cache Atomicity,
//    Expired-Token Cold Start, Event-Wide 42501 Purge)
// ============================================================================

test('8a. SW commits new App Shell HTML ONLY after all referenced /assets/* cache cleanly, and passes through 403/redirect unchanged', async () => {
  let phase: 'v1' | 'v2_broken_js' | 'forbidden' | 'offline' = 'v1';
  const harness = loadServiceWorkerHarness(async req => {
    const url = new URL(req.url);
    if (phase === 'offline') throw new TypeError('Failed to fetch');
    if (phase === 'forbidden' && url.pathname === '/') {
      return new Response('Forbidden Challenge', { status: 403, headers: { 'Content-Type': 'text/html' } });
    }
    if (url.pathname === '/') {
      const html = phase === 'v1'
        ? '<!doctype html><html><head><script type="module" src="/assets/index-v1.js"></script></head><body>v1</body></html>'
        : '<!doctype html><html><head><script type="module" src="/assets/index-v2.js"></script></head><body>v2</body></html>';
      return new Response(html, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    if (url.pathname === '/assets/index-v1.js') {
      return new Response('console.log("v1");', { status: 200, headers: { 'Content-Type': 'application/javascript' } });
    }
    if (url.pathname === '/assets/index-v2.js') {
      if (phase === 'v2_broken_js') throw new TypeError('Connection reset mid-deploy');
      return new Response('console.log("v2");', { status: 200, headers: { 'Content-Type': 'application/javascript' } });
    }
    return new Response('Not Found', { status: 404 });
  });

  // Initial navigate caches v1 shell + /assets/index-v1.js atomically
  const r1 = await harness.dispatchFetch({ url: 'https://skby.app/', mode: 'navigate' });
  assert.ok(r1);
  assert.match(await r1.text(), /index-v1\.js/);

  // Deploy v2 HTML arrives, but fetching /assets/index-v2.js fails mid-download!
  phase = 'v2_broken_js';
  const r2 = await harness.dispatchFetch({ url: 'https://skby.app/', mode: 'navigate' });
  assert.ok(r2);
  assert.match(await r2.text(), /index-v2\.js/); // live response still returned

  // Offline reload MUST serve the previous working v1 shell whose JS IS cached (NOT broken v2)!
  phase = 'offline';
  const offlineRes = await harness.dispatchFetch({ url: 'https://skby.app/', mode: 'navigate' });
  assert.ok(offlineRes);
  const offlineHtml = await offlineRes.text();
  assert.match(offlineHtml, /index-v1\.js/, 'Failed asset precache must never clobber previous working App Shell');

  // 403 challenge must pass through unchanged (not masked by cached shell)
  phase = 'forbidden';
  const forbiddenRes = await harness.dispatchFetch({ url: 'https://skby.app/', mode: 'navigate' });
  assert.ok(forbiddenRes);
  assert.equal(forbiddenRes.status, 403);
});

test('8b. atomic cache writes preserve concurrent patches and never resurrect purged records', async () => {
  const store = createMemoryFieldOfflineReadCacheStore();
  const scope = makeScope();
  const maps = [makeMapRow(MAP_A_ID, '東123', '2026-12-30', 'tpl-1')];
  const rows = [makeTask('t-1', '東A01a', { taskVersion: '3' })];
  const snapshot = makeSnapshot('10', [makeTaskState('t-1', { version: '3' })]);

  // Parallel writes to maps, calendar, and fieldData must ALL survive
  await Promise.all([
    writeFieldOfflineReadCachePatch(scope, { maps }, store),
    writeFieldOfflineReadCachePatch(scope, { calendar: { days: ['2026-12-30'], schedules: [] } as never }, store),
    writeFieldOfflineReadCachePatch(scope, { fieldData: { rows, snapshot } }, store),
  ]);
  const combined = await readFieldOfflineReadCache(scope, store);
  assert.equal(combined?.maps?.length, 1);
  assert.equal(combined?.calendar?.days?.[0], '2026-12-30');
  assert.equal(combined?.fieldData?.snapshot.revision, '10');

  // Simulate purge landing mid-write on a slower store: in-flight write must NOT resurrect purged data
  let releaseGet!: () => void;
  const gate = new Promise<void>(resolve => { releaseGet = resolve; });
  const backing = createMemoryFieldOfflineReadCacheStore();
  const slowStore = {
    async get(id: string) {
      await gate;
      return backing.get(id);
    },
    put: backing.put,
    delete: backing.delete,
    deleteOtherUsers: backing.deleteOtherUsers,
    clearAll: backing.clearAll,
  };
  await backing.put({
    id: JSON.stringify([scope.projectRef, scope.userId, scope.teamId, scope.eventId]),
    schemaVersion: 1,
    ...scope,
    updatedAt: 1,
    maps,
  });
  const pendingWrite = writeFieldOfflineReadCachePatch(scope, { calendar: { days: ['2026-12-31'], schedules: [] } as never }, slowStore);
  await clearFieldOfflineReadCache(undefined, slowStore);
  releaseGet();
  await pendingWrite;
  assert.equal(backing.size(), 0, 'Purge during in-flight write must never be undone');
});

test('8c. cold-start expired token falls back to persisted user ONLY on retryable error, and rejects 401/revoked errors', async () => {
  const readStore = createMemoryFieldOfflineReadCacheStore();
  const geoStore = createMemoryEventMapGeometryCacheStore();
  const scope = makeScope();
  await writeFieldOfflineReadCachePatch(scope, {
    maps: [makeMapRow(MAP_A_ID, '東123', '2026-12-30', 'tpl-v1')],
  }, readStore);
  await writeEventMapGeometryCache(
    { userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID, templateVersionId: 'tpl-v1' },
    makeGeometryPayload(MAP_A_ID, '東123', 'tpl-v1'),
    geoStore,
  );

  // Retryable network failure during getSession() -> falls back to persisted storage user
  const retryableClient = {
    auth: {
      getSession: async () => ({
        data: { session: null },
        error: Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 }),
      }),
    },
  } as unknown as SupabaseClient;
  const recovered = await resolveOfflineColdStartIdentity({
    client: retryableClient,
    projectRef: scope.projectRef,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_A_ID,
    readStore,
    geometryStore: geoStore,
    readPersistedUser: () => ({ id: USER_A, is_anonymous: false }),
  });
  assert.equal(recovered.allowed, true);
  assert.equal(recovered.userId, USER_A);

  // Non-retryable 401/invalid_grant -> MUST reject even if persisted user exists
  const revokedClient = {
    auth: {
      getSession: async () => ({
        data: { session: null },
        error: Object.assign(new Error('Invalid Refresh Token'), { name: 'AuthApiError', status: 400 }),
      }),
    },
  } as unknown as SupabaseClient;
  const denied = await resolveOfflineColdStartIdentity({
    client: revokedClient,
    projectRef: scope.projectRef,
    teamId: TEAM_ID,
    eventId: EVENT_ID,
    mapId: MAP_A_ID,
    readStore,
    geometryStore: geoStore,
    readPersistedUser: () => ({ id: USER_A, is_anonymous: false }),
  });
  assert.equal(denied.allowed, false);
});

test('8d. loadEventFieldMap rethrows 42501 and purges ALL cached halls for the event; torn snapshot pairs are rejected', async () => {
  const geoStore = createMemoryEventMapGeometryCacheStore();
  const readStore = createMemoryFieldOfflineReadCacheStore();
  const scope = makeScope();
  await writeFieldOfflineReadCachePatch(scope, {
    maps: [
      makeMapRow(MAP_A_ID, '東123', '2026-12-30', 'tpl-a'),
      makeMapRow(MAP_B_ID, '西12', '2026-12-30', 'tpl-b'),
    ],
  }, readStore);
  await writeEventMapGeometryCache(
    { userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID, templateVersionId: 'tpl-a' },
    makeGeometryPayload(MAP_A_ID, '東123', 'tpl-a'),
    geoStore,
  );
  await writeEventMapGeometryCache(
    { userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_B_ID, templateVersionId: 'tpl-b' },
    makeGeometryPayload(MAP_B_ID, '西12', 'tpl-b'),
    geoStore,
  );
  assert.equal(geoStore.size(), 2);

  // 42501 during version check MUST throw (never serve cached geometry) and purge BOTH halls
  const deniedClient = {
    rpc: () => ({
      abortSignal: () => Promise.resolve({ data: null, error: { code: '42501', message: 'permission denied' } }),
    }),
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              abortSignal: () => ({
                maybeSingle: () => ({
                  overrideTypes: () => Promise.resolve({ data: null, error: { code: '42501', message: 'permission denied' } }),
                }),
              }),
            }),
          }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;

  await assert.rejects(
    () => loadEventFieldMap(deniedClient, { teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID }, new AbortController().signal, false, USER_A, {
      cacheStore: geoStore,
    }),
    (err: unknown) => Boolean(err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === '42501'),
  );
  assert.equal(geoStore.size(), 0, '42501 must purge ALL pre-warmed halls for the event');

  // Verify purgeEventFieldOfflineCaches clears both stores together
  await writeEventMapGeometryCache(
    { userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_B_ID, templateVersionId: 'tpl-b' },
    makeGeometryPayload(MAP_B_ID, '西12', 'tpl-b'),
    geoStore,
  );
  await purgeEventFieldOfflineCaches(scope, { readStore, geometryStore: geoStore });
  assert.equal(geoStore.size(), 0);
  assert.equal(await readFieldOfflineReadCache(scope, readStore), undefined);

  // Verify deleteEventMapGeometryCacheForEvent only deletes target event
  await deleteEventMapGeometryCacheForEvent({ userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID }, geoStore);

  // Verify isConsistentFieldDataPair catches mismatched task versions
  const mismatchedRows = [makeTask('t-1', '東A01a', { taskVersion: '1' })];
  const newerSnap = makeSnapshot('22', [makeTaskState('t-1', { version: '2' })]);
  assert.equal(isConsistentFieldDataPair(mismatchedRows, newerSnap), false);
});

test('8e. Codex PR review guards: FieldImagePreload never reports reopen ready without cached App Shell, and first-session warmup persists loaded route chunks', async t => {
  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  t.after(() => server.close());

  const { FieldImagePreload } = await server.ssrLoadModule('/src/components/FieldImagePreload.tsx') as
    typeof import('../src/components/FieldImagePreload.tsx');
  const { readFieldAppShellReadiness, warmFieldAppShellCache } = await server.ssrLoadModule('/src/lib/field-chunk-warmup.ts') as
    typeof import('../src/lib/field-chunk-warmup.ts');

  // Even when all maps + images + snapshots are cached and SW is controlled, shellCached=false MUST NOT render ready!
  const htmlWithoutShell = renderToStaticMarkup(createElement(FieldImagePreload, {
    current: undefined,
    summary: { count: 4, preloadedCount: 4, bytes: 1024, updatedAt: Date.now(), manifestTotal: 4, manifestReadyCount: 4 },
    readiness: {
      images: { count: 4, preloadedCount: 4, bytes: 1024, updatedAt: Date.now(), manifestTotal: 4, manifestReadyCount: 4 },
      mapsReady: 2,
      mapsTotal: 2,
      hasMapsSnapshot: true,
      hasTaskSnapshot: true,
      snapshotUpdatedAt: Date.now(),
      appShell: { swSupported: true, swControlled: true, shellCached: false, chunksWarmed: true },
    },
    start() {},
    stop() {},
    refreshSummary() {},
  }));
  assert.doesNotMatch(htmlWithoutShell, /已就绪（无网秒开）/, 'Uncached App Shell must not report offline cold-start ready');

  // Verify warmFieldAppShellCache persists dynamically imported route chunks seen in performance entries
  const buckets = new Map<string, Map<string, Response>>();
  const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const prevCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const prevFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const prevPerf = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://skby.app/#field') });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true, serviceWorker: { controller: {} } } });
    Object.defineProperty(globalThis, 'performance', {
      configurable: true,
      value: {
        getEntriesByType: (kind: string) => kind === 'resource'
          ? [{ name: 'https://skby.app/assets/EventFieldPage-abc.js' }, { name: 'https://skby.app/assets/LiveFieldPage-def.js' }]
          : [],
      },
    });
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        async open(name: string) {
          let map = buckets.get(name);
          if (!map) { map = new Map(); buckets.set(name, map); }
          return {
            async match(key: string) { return map!.get(key)?.clone(); },
            async put(key: string, res: Response) { map!.set(key, res.clone()); },
          };
        },
      },
    });
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      value: async (url: string) => {
        if (url === 'https://skby.app/') {
          return new Response('<script type="module" src="/assets/index-123.js"></script>', {
            status: 200,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        return new Response('export default 1;', { status: 200, headers: { 'Content-Type': 'application/javascript' } });
      },
    });

    const ok = await warmFieldAppShellCache();
    assert.equal(ok, true);
    const staticCache = buckets.get('sokubuy-static-assets-v1');
    assert.ok(staticCache?.has('https://skby.app/assets/index-123.js'));
    assert.ok(staticCache?.has('https://skby.app/assets/EventFieldPage-abc.js'), 'Loaded EventFieldPage route chunk must be cached');
    assert.ok(staticCache?.has('https://skby.app/assets/LiveFieldPage-def.js'), 'Loaded LiveFieldPage route chunk must be cached');
    const readiness = await readFieldAppShellReadiness();
    assert.equal(readiness.shellCached, true);
  } finally {
    for (const [key, desc] of [
      ['location', prevLocation],
      ['caches', prevCaches],
      ['fetch', prevFetch],
      ['performance', prevPerf],
      ['navigator', prevNav],
    ] as const) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

// ============================================================================
// 9. Offline Cold-Start Last-Field Resume & White-Screen Guards
// ============================================================================

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    key(index: number) { return [...map.keys()][index] ?? null; },
    getItem(key: string) { return map.get(key) ?? null; },
    setItem(key: string, value: string) { map.set(key, value); },
    removeItem(key: string) { map.delete(key); },
  };
}

test('9a. last-field location strictly isolates by (projectRef, userId), requires non-anonymous persisted session, and wipes on SIGNED_OUT / user switch / 42501', async () => {
  const storage = createMemoryStorage();
  const projectRef = 'muatxhjhpynhkpogkbog';
  const authKey = `stallrun-staging-${projectRef}-auth`;

  saveLastFieldLocation({ projectRef, userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID }, storage);
  assert.deepEqual(
    readLastFieldLocation({ projectRef, userId: USER_A }, storage),
    { teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID },
  );
  // Different user or different projectRef must NEVER see USER_A's last field
  assert.equal(readLastFieldLocation({ projectRef, userId: USER_B }, storage), null);
  assert.equal(readLastFieldLocation({ projectRef: 'other-project', userId: USER_A }, storage), null);

  // Without persisted auth session -> resolveOfflineLastFieldLocation returns null
  assert.equal(resolveOfflineLastFieldLocation({ projectRef, environment: 'staging', storage }), null);

  // Anonymous persisted session -> rejected
  storage.setItem(authKey, JSON.stringify({ refresh_token: 'rt', user: { id: USER_A, is_anonymous: true } }));
  assert.equal(resolveOfflineLastFieldLocation({ projectRef, environment: 'staging', storage }), null);

  // Non-anonymous persisted session matching USER_A -> allowed
  storage.setItem(authKey, JSON.stringify({ refresh_token: 'rt', user: { id: USER_A, is_anonymous: false } }));
  assert.deepEqual(
    resolveOfflineLastFieldLocation({ projectRef, environment: 'staging', storage }),
    { teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID },
  );

  // Switching to USER_B clears USER_A's last field
  clearLastFieldLocation({ keepUserId: USER_B, storage });
  assert.equal(storage.getItem(LAST_FIELD_LOCATION_STORAGE_KEY), null);

  // 42501 access loss on event clears last field for that event (leaving unrelated event intact)
  saveLastFieldLocation({ projectRef, userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID }, storage);
  clearLastFieldLocation({ projectRef, teamId: TEAM_ID, eventId: '00000000-0000-4000-8000-000000009999', storage });
  assert.ok(readLastFieldLocation({ projectRef, userId: USER_A }, storage));
  clearLastFieldLocation({ projectRef, teamId: TEAM_ID, eventId: EVENT_ID, storage });
  assert.equal(readLastFieldLocation({ projectRef, userId: USER_A }, storage), null);

  // Explicit SIGNED_OUT clears unconditionally
  saveLastFieldLocation({ projectRef, userId: USER_A, teamId: TEAM_ID, eventId: EVENT_ID, mapId: MAP_A_ID }, storage);
  clearLastFieldLocation({ storage });
  assert.equal(readLastFieldLocation({ projectRef, userId: USER_A }, storage), null);

  // Throwing global localStorage getter (strict privacy mode) must return null without crashing App boot
  const prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new DOMException('Blocked by privacy settings', 'SecurityError'); },
    });
    assert.equal(resolveOfflineLastFieldLocation({ projectRef, environment: 'staging' }), null);
  } finally {
    if (prevLocalStorage) Object.defineProperty(globalThis, 'localStorage', prevLocalStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('9b. PWA root resumes online and offline, workspace/login only offline, and explicit routes stay intact', () => {
  // Offline at PWA root / or #environment or #login -> YES
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '', hash: '', hasCleanRoute: false, onLine: false }), true);
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '?lang=ja', hash: '#environment', hasCleanRoute: false, onLine: false }), true);
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/index.html', search: '', hash: '#login', hasCleanRoute: false, onLine: false }), true);

  // The compatibility alias shares the root policy, including explicit online destinations.
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '', hash: '', hasCleanRoute: false, onLine: true }), true);
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '', hash: '#environment', hasCleanRoute: false, onLine: true }), false);
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '', hash: '#login', hasCleanRoute: false, onLine: true }), false);
  // OAuth callback / invite / clean route / portal / intake / explicit field or workspace event -> NEVER hijack
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '?code=pkce123', hash: '', hasCleanRoute: false, onLine: false }), false);
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '', hash: '#portal=tok', hasCleanRoute: false, onLine: false }), false);
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '', hash: '#intake=tok', hasCleanRoute: false, onLine: false }), false);
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '', hash: `#field/${TEAM_ID}/${EVENT_ID}/${MAP_A_ID}`, hasCleanRoute: false, onLine: false }), false);
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/', search: '', hash: `#environment/${TEAM_ID}/${EVENT_ID}`, hasCleanRoute: false, onLine: false }), false);
  assert.equal(shouldAutoResumeLastFieldOffline({ pathname: '/t/demo/e/c109', search: '', hash: '', hasCleanRoute: true, onLine: false }), false);
});

test('9c. attemptChunkLoadRecovery never reloads while offline, and sw.js serves App Shell for /?lang=ja while still bypassing /?code=', async () => {
  let reloaded = 0;
  const storage = createMemoryStorage();
  assert.equal(attemptChunkLoadRecovery({
    storage,
    href: 'https://skby.app/#field',
    online: false,
    reload: () => { reloaded++; },
  }), false);
  assert.equal(reloaded, 0, 'Offline chunk load failure must never trigger a reload loop');

  let online = true;
  const harness = loadServiceWorkerHarness(async req => {
    const url = new URL(req.url);
    if (!online) throw new TypeError('offline');
    if (url.pathname === '/') {
      return new Response('<!doctype html><html><script type="module" src="/assets/app-abc.js"></script></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    }
    if (url.pathname === '/assets/app-abc.js') {
      return new Response('export const ok = true;', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript' },
      });
    }
    return new Response('ok', { status: 200 });
  });

  // Prime App Shell + asset
  await harness.dispatchFetch({ url: 'https://skby.app/', mode: 'navigate' });
  online = false;

  // Offline navigate with ?lang=ja MUST serve cached App Shell
  const langRes = await harness.dispatchFetch({ url: 'https://skby.app/?lang=ja', mode: 'navigate' });
  assert.ok(langRes);
  assert.match(await langRes.text(), /app-abc\.js/);

  // OAuth callback ?code= MUST still bypass SW completely
  const oauthRes = await harness.dispatchFetch({ url: 'https://skby.app/?code=oauth-pkce', mode: 'navigate' });
  assert.equal(oauthRes, null);
});

test('9d. App.tsx avoids mounting hidden EnvironmentPage on direct #field cold start, index.html fonts are non-blocking, and idle warmup persists App Shell', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(appSource, /workspaceMountedOnce\s*&&\s*page === 'field'/);
  assert.match(appSource, /shouldAutoResumeLastField\(/);
  assert.match(appSource, /resolveAutoResumeFieldLocation\(/);
  const firstEarlyReturnIdx = appSource.indexOf("if (page === 'portal')");
  assert.ok(firstEarlyReturnIdx > 0);
  const afterFirstEarlyReturn = appSource.slice(firstEarlyReturnIdx);
  assert.doesNotMatch(
    afterFirstEarlyReturn,
    /\buse(?:Effect|LayoutEffect|State|Memo|Callback|Ref)\s*\(/,
    'App.tsx must never call React hooks after early route returns (#promo <-> #environment navigation guard)',
  );

  const warmupSource = readFileSync(new URL('../src/lib/field-chunk-warmup.ts', import.meta.url), 'utf8');
  assert.match(warmupSource, /warmFieldLazyChunks\(\{\s*warmAppShell:\s*true\s*\}\)/);

  const indexHtml = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(indexHtml, /fonts\.googleapis\.com[\s\S]*media="print"/);
});
