import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFieldBoothCatalogScopeKey,
  classifyBoothSaveCatalogImpact,
  classifyTaskDeletionCatalogImpact,
  classifyTaskEntryCatalogImpact,
  extractBoothMetaFromCatalog,
  isRevisionContiguousAfterOwnWrites,
  resolveFieldBoothMetaReadStrategy,
  shouldEagerlyLoadTaskCatalog,
  type CachedFieldBoothCatalog,
} from '../src/lib/task-catalog-throttle.ts';
import type { TaskEntryCatalog } from '../src/lib/task-entry.ts';
import type { ManagedTask } from '../src/lib/task-management.ts';

function mockCatalog(): TaskEntryCatalog {
  return {
    days: ['2026-12-30'],
    customers: ['Alice', 'Bob'],
    canAdd: true,
    halls: [
      {
        id: 'hall-1',
        day: '2026-12-30',
        name: '东1馆',
        venueName: '东京国际展示场',
        mapId: 'map-1',
        canAdd: true,
        booths: [
          {
            id: 'booth-busy',
            code: 'A-01a',
            prefix: 'A',
            number: 1,
            suffix: 'a',
            hasIndependentTasks: true,
            boothName: 'Circle Alpha',
            boothInfoUrl: 'https://example.test/alpha',
            existingProducts: [{ name: '新刊', referenceUnitPriceMinor: 1000 }],
          },
          {
            id: 'booth-empty',
            code: 'A-02a',
            prefix: 'A',
            number: 2,
            suffix: 'a',
            hasIndependentTasks: false,
            boothName: 'Circle Empty',
            existingProducts: [],
          },
          {
            id: 'booth-joined-left',
            code: 'A-03a',
            prefix: 'A',
            number: 3,
            suffix: 'a',
            hasIndependentTasks: false,
            joinedBooth: {
              id: 'joined-1',
              code: 'A-03ab',
              boothIds: ['booth-joined-left', 'booth-joined-right'],
              boothCodes: ['A-03a', 'A-03b'],
              hasTasks: true,
              boothName: 'Joined Circle',
              existingProducts: [{ name: '套组', referenceUnitPriceMinor: 2500 }],
            },
          },
        ],
      },
    ],
  };
}

function mockTask(overrides: {
  taskId: string;
  eventBoothId?: string;
  customerName?: string;
  itemName?: string;
  referenceUnitPriceMinor?: number | null;
  maxUnitPriceMinor?: number | null;
}): ManagedTask {
  return {
    row: {
      taskId: overrides.taskId,
      eventBoothId: overrides.eventBoothId ?? 'booth-1',
      customerName: overrides.customerName ?? 'Alice',
      itemName: overrides.itemName ?? '新刊',
      referenceUnitPriceMinor: overrides.referenceUnitPriceMinor === undefined ? 1000 : overrides.referenceUnitPriceMinor,
      maxUnitPriceMinor: overrides.maxUnitPriceMinor ?? null,
    } as ManagedTask['row'],
    state: {
      taskId: overrides.taskId,
      version: '1',
      executionStatus: 'assigned',
      resultStatus: 'not_recorded',
      provisional: null,
      purchase: null,
    },
  };
}

test('shouldEagerlyLoadTaskCatalog avoids fetching full catalog on reconciliation or activity log tabs', () => {
  assert.equal(shouldEagerlyLoadTaskCatalog({ authorized: true, page: 'tasks' }), true);
  assert.equal(shouldEagerlyLoadTaskCatalog({ authorized: true, page: 'reconciliation' }), false);
  assert.equal(shouldEagerlyLoadTaskCatalog({ authorized: true, page: 'log' }), false);
  assert.equal(shouldEagerlyLoadTaskCatalog({ authorized: false, page: 'tasks' }), false);
});

test('classifyBoothSaveCatalogImpact skips catalog reload when only non-catalog task fields change', () => {
  const catalog = mockCatalog();

  // Quantity, priority, note, images only -> no catalog impact
  assert.deepEqual(
    classifyBoothSaveCatalogImpact({
      boothId: 'booth-busy',
      expectedEventRevision: '10',
      items: [{ taskId: 't1', version: '1', quantityRequested: 3, priority: 'high', note: '签绘' }],
    }, catalog),
    { catalogAffected: false, markCatalogStale: false },
  );

  // Price/name edit -> lazy stale only
  assert.deepEqual(
    classifyBoothSaveCatalogImpact({
      boothId: 'booth-busy',
      expectedEventRevision: '10',
      items: [{ taskId: 't1', version: '1', referenceUnitPriceMinor: 1200 }],
    }, catalog),
    { catalogAffected: false, markCatalogStale: true },
  );

  // Renaming customer to existing catalog customer -> lazy stale
  assert.deepEqual(
    classifyBoothSaveCatalogImpact({
      boothId: 'booth-busy',
      expectedEventRevision: '10',
      items: [{ taskId: 't1', version: '1', customerName: 'Bob' }],
    }, catalog),
    { catalogAffected: false, markCatalogStale: true },
  );

  // New customer name -> immediate catalogAffected
  assert.deepEqual(
    classifyBoothSaveCatalogImpact({
      boothId: 'booth-busy',
      expectedEventRevision: '10',
      items: [{ taskId: 't1', version: '1', customerName: 'Charlie' }],
    }, catalog),
    { catalogAffected: true, markCatalogStale: false },
  );

  // Booth metadata change -> immediate catalogAffected
  assert.deepEqual(
    classifyBoothSaveCatalogImpact({
      boothId: 'booth-busy',
      expectedEventRevision: '10',
      boothName: 'Updated Circle',
    }, catalog),
    { catalogAffected: true, markCatalogStale: false },
  );
});

test('classifyTaskEntryCatalogImpact differentiates existing-booth duplicate presets from map/customer mutations', () => {
  const catalog = mockCatalog();

  // Existing booth with tasks + known customer + matching preset -> skip catalog reload
  assert.deepEqual(
    classifyTaskEntryCatalogImpact({
      boothId: 'booth-busy',
      customerName: 'Alice',
      priority: 'normal',
      items: [{ name: '新刊', quantity: 2, referenceUnitPriceMinor: 1000, maxUnitPriceMinor: null, productImages: [] }],
    }, catalog),
    { catalogAffected: false, markCatalogStale: false },
  );

  // Existing booth with tasks + known customer + new product name -> mark stale only
  assert.deepEqual(
    classifyTaskEntryCatalogImpact({
      boothId: 'booth-busy',
      customerName: 'Alice',
      priority: 'normal',
      items: [{ name: '既刊', quantity: 1, referenceUnitPriceMinor: 500, maxUnitPriceMinor: null, productImages: [] }],
    }, catalog),
    { catalogAffected: false, markCatalogStale: true },
  );

  // Empty booth gaining first task -> immediate catalogAffected
  assert.deepEqual(
    classifyTaskEntryCatalogImpact({
      boothId: 'booth-empty',
      customerName: 'Alice',
      priority: 'normal',
      items: [{ name: '新刊', quantity: 1, referenceUnitPriceMinor: 1000, maxUnitPriceMinor: null, productImages: [] }],
    }, catalog),
    { catalogAffected: true, markCatalogStale: false },
  );

  // Joined booth that already has tasks + known preset -> skip catalog reload
  assert.deepEqual(
    classifyTaskEntryCatalogImpact({
      boothId: 'booth-joined-left',
      joinedBoothId: 'booth-joined-right',
      customerName: 'Bob',
      priority: 'normal',
      items: [{ name: '套组', quantity: 1, referenceUnitPriceMinor: 2500, maxUnitPriceMinor: null, productImages: [] }],
    }, catalog),
    { catalogAffected: false, markCatalogStale: false },
  );

  // New customer -> immediate catalogAffected
  assert.deepEqual(
    classifyTaskEntryCatalogImpact({
      boothId: 'booth-busy',
      customerName: 'NewCustomer',
      priority: 'normal',
      items: [{ name: '新刊', quantity: 1, referenceUnitPriceMinor: 1000, maxUnitPriceMinor: null, productImages: [] }],
    }, catalog),
    { catalogAffected: true, markCatalogStale: false },
  );
});

test('classifyTaskDeletionCatalogImpact only triggers catalog reload when booth emptiness, customer, or presets change', () => {
  const t1 = mockTask({ taskId: 't1', eventBoothId: 'b1', customerName: 'Alice', itemName: '新刊', referenceUnitPriceMinor: 1000 });
  const t2 = mockTask({ taskId: 't2', eventBoothId: 'b1', customerName: 'Alice', itemName: '新刊', referenceUnitPriceMinor: 1000 });
  const t3 = mockTask({ taskId: 't3', eventBoothId: 'b1', customerName: 'Bob', itemName: '徽章', referenceUnitPriceMinor: 500 });
  const t4 = mockTask({ taskId: 't4', eventBoothId: 'b2', customerName: 'Alice', itemName: '画集', referenceUnitPriceMinor: 2000 });
  const all = [t1, t2, t3, t4];

  // Deleting duplicate task t1 leaves b1, Alice, and 新刊@1000 all present -> skip
  assert.deepEqual(classifyTaskDeletionCatalogImpact([t1], all), { catalogAffected: false, markCatalogStale: false });

  // Deleting t3 leaves b1 non-empty, but removes Bob / 徽章 preset -> markCatalogStale
  assert.deepEqual(classifyTaskDeletionCatalogImpact([t3], all), { catalogAffected: false, markCatalogStale: true });

  // Deleting t4 empties b2 -> immediate catalogAffected
  assert.deepEqual(classifyTaskDeletionCatalogImpact([t4], all), { catalogAffected: true, markCatalogStale: false });
});

test('FieldTemporaryOrder meta read strategy reuses local/cached data when contiguous and fetches on drift or scope change', () => {
  const catalog = mockCatalog();
  const keyDay1 = buildFieldBoothCatalogScopeKey({
    userId: 'u1', teamId: 't1', eventId: 'e1', mapId: 'map-1', eventDay: '2026-12-30',
  });
  const keyDay2 = buildFieldBoothCatalogScopeKey({
    userId: 'u1', teamId: 't1', eventId: 'e1', mapId: 'map-2', eventDay: '2026-12-31',
  });
  assert.notEqual(keyDay1, keyDay2);

  assert.equal(isRevisionContiguousAfterOwnWrites('50', '52', 2), true);
  assert.equal(isRevisionContiguousAfterOwnWrites('50', '53', 2), false);
  assert.equal(isRevisionContiguousAfterOwnWrites(undefined, '52', 2), false);

  const cached: CachedFieldBoothCatalog = {
    key: keyDay1,
    revision: '50',
    fetchedAt: 10_000,
    catalog,
  };

  // Skip when local metadata already fills everything
  assert.equal(resolveFieldBoothMetaReadStrategy({
    hasPendingMeta: true,
    localDraftNeeded: false,
    hasAuthoritativeLocalMeta: false,
    knownSnapshotRevision: '50',
    latestRevision: '51',
    savedInThisRun: 1,
    cachedCatalog: cached,
    expectedCacheKey: keyDay1,
    now: 15_000,
  }), 'skip');

  // Use authoritative local meta when revision is contiguous with own writes
  assert.equal(resolveFieldBoothMetaReadStrategy({
    hasPendingMeta: true,
    localDraftNeeded: true,
    hasAuthoritativeLocalMeta: true,
    knownSnapshotRevision: '50',
    latestRevision: '52',
    savedInThisRun: 2,
    cachedCatalog: null,
    expectedCacheKey: keyDay1,
    now: 15_000,
  }), 'use-local');

  // Intervening teammate write (rev jumped from 50 to 53 for 2 writes) -> must fetch fresh
  assert.equal(resolveFieldBoothMetaReadStrategy({
    hasPendingMeta: true,
    localDraftNeeded: true,
    hasAuthoritativeLocalMeta: true,
    knownSnapshotRevision: '50',
    latestRevision: '53',
    savedInThisRun: 2,
    cachedCatalog: cached,
    expectedCacheKey: keyDay1,
    now: 15_000,
  }), 'fetch');

  // Empty booth without authoritative local meta, but valid cached catalog for same day/map & contiguous revision -> use-cache
  assert.equal(resolveFieldBoothMetaReadStrategy({
    hasPendingMeta: true,
    localDraftNeeded: true,
    hasAuthoritativeLocalMeta: false,
    knownSnapshotRevision: '40',
    latestRevision: '51',
    savedInThisRun: 1,
    cachedCatalog: cached,
    expectedCacheKey: keyDay1,
    now: 25_000,
  }), 'use-cache');

  // Day/map switched -> cache key mismatch -> must fetch
  assert.equal(resolveFieldBoothMetaReadStrategy({
    hasPendingMeta: true,
    localDraftNeeded: true,
    hasAuthoritativeLocalMeta: false,
    knownSnapshotRevision: '50',
    latestRevision: '51',
    savedInThisRun: 1,
    cachedCatalog: cached,
    expectedCacheKey: keyDay2,
    now: 25_000,
  }), 'fetch');

  // TTL expired -> must fetch
  assert.equal(resolveFieldBoothMetaReadStrategy({
    hasPendingMeta: true,
    localDraftNeeded: true,
    hasAuthoritativeLocalMeta: false,
    knownSnapshotRevision: '50',
    latestRevision: '51',
    savedInThisRun: 1,
    cachedCatalog: cached,
    expectedCacheKey: keyDay1,
    now: 100_000,
    ttlMs: 60_000,
  }), 'fetch');

  // Extract booth meta cleanly from catalog
  const extracted = extractBoothMetaFromCatalog(
    catalog,
    'booth-busy',
    'booth-busy',
    { boothName: null, boothInfoUrl: null, hasCatalogImages: false },
    target => target.boothInfoUrl ?? null,
  );
  assert.deepEqual(extracted, {
    boothName: 'Circle Alpha',
    boothInfoUrl: 'https://example.test/alpha',
    hasCatalogImages: false,
  });
});
