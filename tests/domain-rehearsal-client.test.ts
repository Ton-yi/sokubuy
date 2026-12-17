import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadCloudDemandTasks } from '../src/lib/cloud-demand.ts';
import { executeFieldBoothAction } from '../src/lib/field-booth-actions.ts';
import {
  allocateBoothPurchase,
  loadBoothPurchaseAllocations,
  saveBoothPurchase,
  saveBoothProductEdit,
} from '../src/lib/field-booth-purchase.ts';
import { fieldBoothProductGroups, groupFieldBoothTodos } from '../src/lib/field-booth-todos.ts';
import { boothResolutionCommand, requestSnapshot } from '../src/lib/field-deferrals.ts';
import { loadFormalSettlement, submitFormalSettlement } from '../src/lib/field-formal-settlement.ts';
import { executeFieldOperation, loadFieldOperations } from '../src/lib/field-operations.ts';
import { loadFieldPresence, saveFieldPresence } from '../src/lib/field-presence.ts';
import { loadReconciliation, saveReconciliation } from '../src/lib/field-reconciliation.ts';
import { PRIVATE_REHEARSAL_FORMAT, readPrivateRehearsal } from '../src/lib/private-rehearsal.ts';
import {
  clearRehearsalIndexedDbStores,
  createRehearsalSupabaseClient,
  MAX_REHEARSAL_INLINE_UPLOAD_BYTES,
  stripRehearsalResetParam,
} from '../src/lib/rehearsal-field-client.ts';
import { REHEARSAL_DAY_1, REHEARSAL_DAY_2, REHEARSAL_IDS } from '../src/lib/rehearsal-field-dataset.ts';

const REPO_ROOT = new URL('../', import.meta.url);
// 1x1 transparent PNG.
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

function createMemoryStorage(options?: { failSetItem?: boolean }): Storage & { setFail: (v: boolean) => void } {
  const store = new Map<string, string>();
  let fail = Boolean(options?.failSetItem);
  return {
    setFail(v: boolean) { fail = v; },
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.has(key) ? store.get(key)! : null; },
    key(index: number) { return [...store.keys()][index] ?? null; },
    removeItem(key: string) { store.delete(key); },
    setItem(key: string, value: string) {
      if (fail) throw new DOMException('QuotaExceededError', 'QuotaExceededError');
      store.set(String(key), String(value));
    },
  };
}

// ============================================================================
// Fix #1: Reopening a completed booth must preserve purchases & allocations
// ============================================================================

test('Fix #1: execute_field_booth_action reopen preserves recorded purchase, resultStatus, and pending allocations', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No fetch allowed'); });

  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage });
  const signal = new AbortController().signal;
  const scope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  const tasks = await loadCloudDemandTasks(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const before = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const stateById = new Map(before.tasks.map(row => [row.taskId, row]));

  // Seeded A-03a is done with partial shortage & pendingAllocation across 2 customers.
  const a03Rows = tasks.filter(row => row.boothCode === 'A-03a');
  assert.equal(a03Rows.length, 2);
  const beforeAllocs = await loadBoothPurchaseAllocations(sandbox.client, scope, REHEARSAL_DAY_1, signal);
  const beforeA03Alloc = beforeAllocs.find(a => a.boothCode === 'A-03a');
  assert.ok(beforeA03Alloc, 'Expected seeded pending allocation for A-03a');

  // Reopen A-03a via completion: false.
  await executeFieldBoothAction(
    sandbox.client,
    scope,
    randomUUID(),
    a03Rows,
    stateById,
    { type: 'completion', completed: false },
    signal,
  );

  const afterReopen = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const reopenMap = new Map(afterReopen.tasks.map(row => [row.taskId, row]));
  for (const row of a03Rows) {
    const st = reopenMap.get(row.taskId)!;
    assert.equal(st.executionStatus, 'assigned', 'Reopen must move executionStatus back to assigned');
    assert.equal(st.resultStatus, 'partial', 'Reopen must NOT wipe resultStatus');
    assert.ok(st.boothPurchase?.pendingAllocation, 'Reopen must preserve boothPurchase.pendingAllocation');
    assert.equal(st.boothPurchase?.id, beforeA03Alloc.id);
  }
  const afterReopenAllocs = await loadBoothPurchaseAllocations(sandbox.client, scope, REHEARSAL_DAY_1, signal);
  assert.ok(afterReopenAllocs.some(a => a.id === beforeA03Alloc.id), 'Reopen must preserve pending allocation row');

  // Also test reopening a fully purchased booth (A-05a) keeps purchase data intact, and re-completing preserves it.
  const a05Rows = tasks.filter(row => row.boothCode === 'A-05a');
  assert.ok(a05Rows.length >= 1);
  const origA05Purchase = stateById.get(a05Rows[0].taskId)!.purchase;
  assert.ok(origA05Purchase, 'Expected seeded purchase on A-05a');

  await executeFieldBoothAction(sandbox.client, scope, randomUUID(), a05Rows, stateById, { type: 'completion', completed: false }, signal);
  const afterA05Reopen = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const a05Reopened = afterA05Reopen.tasks.find(row => row.taskId === a05Rows[0].taskId)!;
  assert.equal(a05Reopened.executionStatus, 'assigned');
  assert.equal(a05Reopened.resultStatus, 'purchased');
  assert.deepEqual(a05Reopened.purchase, origA05Purchase, 'Reopen must preserve existing purchase verbatim');

  await executeFieldBoothAction(
    sandbox.client,
    scope,
    randomUUID(),
    a05Rows,
    new Map(afterA05Reopen.tasks.map(row => [row.taskId, row])),
    { type: 'complete_purchase', completed: true },
    signal,
  );
  const afterA05Recomplete = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const a05Done = afterA05Recomplete.tasks.find(row => row.taskId === a05Rows[0].taskId)!;
  assert.equal(a05Done.executionStatus, 'done');
  assert.deepEqual(a05Done.purchase, origA05Purchase, 'Re-completing already-recorded booth must preserve existing purchase');
});

// ============================================================================
// Fix #2: Private rehearsal package (stallrun.private-rehearsal.v1) adapter
// ============================================================================

test('Fix #2: createRehearsalSupabaseClient supports privateRehearsal packages offline with isolated storage & live blob URL refresh', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No fetch allowed'); });

  const pkgJson = JSON.stringify({
    format: PRIVATE_REHEARSAL_FORMAT,
    title: '冬季私有演练包',
    demand: {
      format: 'stallrun.demand-import.v2',
      sourceSystem: 'private-test',
      currency: 'JPY',
      customers: [{ customerRef: 'C-99', displayName: '雾岛' }],
      booths: [
        {
          boothRef: 'b-1',
          day: 1,
          venueName: '東京ビッグサイト',
          hallName: '東1ホール',
          boothCode: 'A-10a',
          boothImage: [],
          boothURL: null,
        },
      ],
      requests: [
        {
          externalRequestId: 'priv-req-1',
          boothRef: 'b-1',
          customerRef: 'C-99',
          itemName: '私有品书新刊',
          quantityRequested: 2,
          unitLabel: '本',
          maxUnitPriceMinor: 1200,
          priority: 'high',
          requestImage: [],
          note: '仅本机演示',
        },
      ],
    },
    images: [{ id: 'img-1', mimeType: 'image/png', base64: TINY_PNG_BASE64 }],
    requestImages: [{ externalRequestId: 'priv-req-1', imageIds: ['img-1'] }],
  });

  const pkg1 = await readPrivateRehearsal(new Blob([pkgJson], { type: 'application/json' }));
  const storage = createMemoryStorage();
  const signal = new AbortController().signal;

  try {
    const builtIn = createRehearsalSupabaseClient({ storage });
    const privSandbox = createRehearsalSupabaseClient({ storage, privateRehearsal: pkg1 });
    assert.notEqual(privSandbox.eventId, builtIn.eventId, 'Private rehearsal must have an isolated eventId');

    const tasks = await loadCloudDemandTasks(privSandbox.client, privSandbox.teamId, privSandbox.eventId, signal, privSandbox.userId);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].boothCode, 'A-10a');
    assert.equal(tasks[0].itemName, '私有品书新刊');
    const firstBlobUrl = tasks[0].catalogImages?.[0]?.url;
    assert.ok(firstBlobUrl?.startsWith('blob:'), 'Must expose in-memory blob: URL for catalog image');

    // Persist a mutation inside private rehearsal.
    const snap = await loadFieldOperations(privSandbox.client, privSandbox.teamId, privSandbox.eventId, signal, privSandbox.userId);
    await executeFieldOperation(
      privSandbox.client,
      privSandbox.teamId,
      privSandbox.eventId,
      randomUUID(),
      {
        type: 'record',
        taskId: tasks[0].taskId,
        version: snap.tasks[0].version,
        quantity: 2,
        unitPriceMinor: 1200,
        note: 'priv-done',
        resultStatus: 'purchased',
      },
      { expectedUserId: privSandbox.userId, signal },
    );

    // Built-in rehearsal must stay completely isolated.
    const builtInTasks = await loadCloudDemandTasks(builtIn.client, builtIn.teamId, builtIn.eventId, signal, builtIn.userId);
    assert.ok(builtInTasks.every(row => row.itemName !== '私有品书新刊'));

    // Re-importing the same package in a fresh session preserves saved progress AND refreshes blob: URLs.
    const pkg2 = await readPrivateRehearsal(new Blob([pkgJson], { type: 'application/json' }));
    try {
      const reloaded = createRehearsalSupabaseClient({ storage, privateRehearsal: pkg2 });
      const reloadedTasks = await loadCloudDemandTasks(reloaded.client, reloaded.teamId, reloaded.eventId, signal, reloaded.userId);
      const reloadedSnap = await loadFieldOperations(reloaded.client, reloaded.teamId, reloaded.eventId, signal, reloaded.userId);
      assert.equal(reloadedSnap.tasks[0].resultStatus, 'purchased', 'Progress must persist across re-import of the same package');
      const reloadedBlobUrl = reloadedTasks[0].catalogImages?.[0]?.url;
      assert.notEqual(reloadedBlobUrl, firstBlobUrl, 'Must refresh stale blob: URLs to the new session URLs');
      assert.ok(reloadedBlobUrl?.startsWith('blob:'));
    } finally {
      pkg2.release();
    }
  } finally {
    pkg1.release();
  }
});

// ============================================================================
// Fix #3 & #4: IndexedDB cleanup safety & clearing ?reset=1 from search + hash
// ============================================================================

test('Fix #3 & #4: clearRehearsalIndexedDbStores safely purges matching rows and stripRehearsalResetParam clears search and hash', async () => {
  // Fix #4: URL cleanup handles search, hash, both, and preserves unrelated params.
  assert.equal(
    stripRehearsalResetParam({ pathname: '/', search: '?reset=1', hash: '#fixture' }),
    '/#fixture',
  );
  assert.equal(
    stripRehearsalResetParam({ pathname: '/app', search: '?keep=1&reset=1', hash: '#field?reset=1&tab=chat' }),
    '/app?keep=1#field?tab=chat',
  );
  assert.equal(
    stripRehearsalResetParam({ pathname: '/', search: '', hash: '#fixture?reset=1' }),
    '/#fixture',
  );
  assert.equal(
    stripRehearsalResetParam({ pathname: '/', search: '?keep=1', hash: '#fixture' }),
    null,
  );

  // Confirm both entry components use stripRehearsalResetParam and clearIndexedDb.
  const fieldSrc = readFileSync(new URL('src/components/FieldPage.tsx', REPO_ROOT), 'utf8');
  const fixtureSrc = readFileSync(new URL('src/components/FixtureFieldPage.tsx', REPO_ROOT), 'utf8');
  assert.match(fieldSrc, /\bstripRehearsalResetParam\b/);
  assert.match(fieldSrc, /\bclearIndexedDb\b/);
  assert.match(fixtureSrc, /\bstripRehearsalResetParam\b/);
  assert.match(fixtureSrc, /\bclearIndexedDb\b/);
  assert.match(fixtureSrc, /\breadPrivateRehearsal\b/);

  // Fix #3: safe no-op when indexedDB is undefined in Node.
  await assert.doesNotReject(() => clearRehearsalIndexedDbStores());

  // Fix #3: mock IndexedDB to verify only rehearsal-scoped records are deleted and non-existent DBs are NOT created.
  const deletedKeys: string[] = [];
  const openedDbs: string[] = [];
  const fakeStores = new Map<string, Map<string, Record<string, unknown>>>([
    ['operations', new Map([
      ['op-rehearsal', { opId: 'op-rehearsal', eventId: REHEARSAL_IDS.eventId, teamId: REHEARSAL_IDS.teamId }],
      ['op-real-cloud', { opId: 'op-real-cloud', eventId: 'real-cloud-event', teamId: 'real-team' }],
    ])],
  ]);

  const fakeIdb = {
    async databases() {
      return [{ name: 'stallrun-outbox-v1', version: 3 }];
    },
    open(name: string) {
      openedDbs.push(name);
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: (s: string) => fakeStores.has(s) },
          transaction(storeNames: string[]) {
            const tx: Record<string, unknown> = {};
            queueMicrotask(() => {
              for (const sName of storeNames) {
                const map = fakeStores.get(sName)!;
                const entries = [...map.entries()];
                let idx = 0;
                const cursorReq: Record<string, unknown> = {};
                const advance = () => {
                  if (idx >= entries.length) {
                    cursorReq.result = null;
                    (cursorReq.onsuccess as (() => void) | undefined)?.();
                    (tx.oncomplete as (() => void) | undefined)?.();
                    return;
                  }
                  const [k, v] = entries[idx++];
                  cursorReq.result = {
                    key: k,
                    value: v,
                    delete() { deletedKeys.push(k); map.delete(k); },
                    continue() { queueMicrotask(advance); },
                  };
                  (cursorReq.onsuccess as (() => void) | undefined)?.();
                };
                // Wait for caller to attach cursorReq.onsuccess.
                queueMicrotask(advance);
                const storeObj = { openCursor: () => cursorReq };
                tx._stores = new Map([[sName, storeObj]]);
              }
            });
            return {
              objectStore(sName: string) {
                const map = fakeStores.get(sName)!;
                const entries = [...map.entries()];
                let idx = 0;
                const cursorReq: Record<string, unknown> = {};
                const advance = () => {
                  if (idx >= entries.length) {
                    cursorReq.result = null;
                    (cursorReq.onsuccess as (() => void) | undefined)?.();
                    (tx.oncomplete as (() => void) | undefined)?.();
                    return;
                  }
                  const [k, v] = entries[idx++];
                  cursorReq.result = {
                    key: k,
                    value: v,
                    delete() { deletedKeys.push(k); map.delete(k); },
                    continue() { queueMicrotask(advance); },
                  };
                  (cursorReq.onsuccess as (() => void) | undefined)?.();
                };
                queueMicrotask(advance);
                return { openCursor: () => cursorReq };
              },
              set oncomplete(fn: () => void) { tx.oncomplete = fn; },
              set onerror(fn: () => void) { tx.onerror = fn; },
              set onabort(fn: () => void) { tx.onabort = fn; },
            };
          },
          close() {},
        };
        req.result = db;
        (req.onsuccess as (() => void) | undefined)?.();
      });
      return req;
    },
  };

  const prevIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { value: fakeIdb, configurable: true, writable: true });
  try {
    await clearRehearsalIndexedDbStores();
  } finally {
    if (prevIdb) Object.defineProperty(globalThis, 'indexedDB', prevIdb);
    else delete (globalThis as Record<string, unknown>).indexedDB;
  }

  assert.deepEqual(openedDbs, ['stallrun-outbox-v1'], 'Must only open existing databases reported by indexedDB.databases()');
  assert.deepEqual(deletedKeys, ['op-rehearsal'], 'Must delete rehearsal rows while preserving non-rehearsal rows');
  assert.ok(fakeStores.get('operations')!.has('op-real-cloud'));
});

// ============================================================================
// Fix #5: Provisional partial (SR101) & unavailable quick completion semantics
// ============================================================================

test('Fix #5: provisional partial rejects quick completion & resolve_complete with SR101; provisional unavailable records 0 qty', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No fetch allowed'); });

  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage });
  const signal = new AbortController().signal;
  const scope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  const tasks = await loadCloudDemandTasks(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const a01Rows = tasks.filter(row => row.boothCode === 'A-01ab');
  assert.ok(a01Rows.length >= 2);

  // Mark A-01ab provisional partial.
  let ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  await executeFieldBoothAction(
    sandbox.client,
    scope,
    randomUUID(),
    a01Rows,
    new Map(ops.tasks.map(r => [r.taskId, r])),
    { type: 'mark', mark: 'partial' },
    signal,
  );

  // Quick completion without explicit product quantity edit MUST fail with SR101 and not mutate.
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const versionsBefore: Record<string, string> = {};
  for (const row of a01Rows) versionsBefore[row.taskId] = ops.tasks.find(s => s.taskId === row.taskId)!.version;

  const { error: sr101Err } = await sandbox.client.rpc('execute_field_booth_action', {
    p_team_id: scope.teamId,
    p_event_id: scope.eventId,
    p_expected_user_id: scope.userId,
    p_operation_id: randomUUID(),
    p_booth_id: a01Rows[0].eventBoothId,
    p_event_day: a01Rows[0].eventDay,
    p_versions: versionsBefore,
    p_action: { type: 'complete_purchase', completed: true },
  });
  assert.equal(sr101Err?.code, 'SR101', 'Provisional partial without explicit quantity must reject with SR101');

  // Same SR101 guard on write_field_booth_deferral resolve_complete (seeded deferral is on B-04a)!
  const b04Rows = tasks.filter(row => row.boothCode === 'B-04a');
  assert.equal(b04Rows.length, 1);
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  await executeFieldBoothAction(
    sandbox.client,
    scope,
    randomUUID(),
    b04Rows,
    new Map(ops.tasks.map(r => [r.taskId, r])),
    { type: 'mark', mark: 'partial' },
    signal,
  );
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const b04Versions = { [b04Rows[0].taskId]: ops.tasks.find(s => s.taskId === b04Rows[0].taskId)!.version };
  const deferSnap = await requestSnapshot(sandbox.client, scope, signal);
  const b04Defer = deferSnap.rows.find(d => d.boothCode === 'B-04a');
  assert.ok(b04Defer, 'Expected seeded deferral on B-04a');
  await assert.rejects(
    () => requestSnapshot(sandbox.client, scope, signal, {
      id: randomUUID(),
      command: boothResolutionCommand(b04Rows[0], 'signed', b04Defer.revision, b04Defer.taskId, b04Versions),
    }),
    /少货商品的实购数量/,
    'resolve_complete must reject provisional partial with SR101 without completing deferral',
  );

  // Confirm deferral was NOT mutated after SR101 rejection.
  const deferAfterReject = await requestSnapshot(sandbox.client, scope, signal);
  assert.ok(deferAfterReject.rows.some(d => d.boothCode === 'B-04a'), 'Deferral must remain open after SR101 rejection');

  // Now test provisional unavailable on West Hall W-01 -> quick completion records 0-qty unavailable purchase.
  const w01Rows = tasks.filter(row => row.boothCode === 'W-01');
  assert.ok(w01Rows.length >= 1);
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  await executeFieldBoothAction(
    sandbox.client,
    scope,
    randomUUID(),
    w01Rows,
    new Map(ops.tasks.map(r => [r.taskId, r])),
    { type: 'mark', mark: 'unavailable' },
    signal,
  );
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  await executeFieldBoothAction(
    sandbox.client,
    scope,
    randomUUID(),
    w01Rows,
    new Map(ops.tasks.map(r => [r.taskId, r])),
    { type: 'complete_purchase', completed: true },
    signal,
  );
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const w01State = ops.tasks.find(s => s.taskId === w01Rows[0].taskId)!;
  assert.equal(w01State.executionStatus, 'done');
  assert.equal(w01State.resultStatus, 'unavailable');
  assert.equal(w01State.purchase?.quantity, 0);
  assert.equal(w01State.purchase?.amountMinor, 0);

  // Explicit boothProductEdit.quantity on a provisional partial single-row booth (C-03a) allows completion with edited quantity.
  const c03Rows = tasks.filter(row => row.boothCode === 'C-03a');
  assert.equal(c03Rows.length, 1);
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  await executeFieldBoothAction(
    sandbox.client,
    scope,
    randomUUID(),
    c03Rows,
    new Map(ops.tasks.map(r => [r.taskId, r])),
    { type: 'mark', mark: 'partial' },
    signal,
  );
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const c03Groups = fieldBoothProductGroups(c03Rows);
  await saveBoothProductEdit(
    sandbox.client,
    scope,
    {
      operationId: randomUUID(),
      anchorTaskId: c03Rows[0].taskId,
      versions: { [c03Rows[0].taskId]: ops.tasks.find(s => s.taskId === c03Rows[0].taskId)!.version },
      key: c03Groups[0].key,
      field: 'quantity',
      value: 1,
      expectedRevision: null,
    },
    signal,
  );
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  await executeFieldBoothAction(
    sandbox.client,
    scope,
    randomUUID(),
    c03Rows,
    new Map(ops.tasks.map(r => [r.taskId, r])),
    { type: 'complete_purchase', completed: true },
    signal,
  );
  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const c03Done = ops.tasks.find(s => s.taskId === c03Rows[0].taskId)!;
  assert.equal(c03Done.executionStatus, 'done');
  assert.equal(c03Done.purchase?.quantity, 1);
});

// ============================================================================
// Fix #6: Exact booth purchase quantities (zero, surplus) & integer yen totals
// ============================================================================

test('Fix #6: record_field_booth_purchase preserves 0-qty rows, surplus unallocated items, and exact manual total apportionment', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No fetch allowed'); });

  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage });
  const signal = new AbortController().signal;
  const scope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  const tasks = await loadCloudDemandTasks(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const a01Rows = tasks.filter(row => row.boothCode === 'A-01ab');
  const groups = fieldBoothProductGroups(a01Rows);
  // Group 0: full set requested 2 + 1 = 3 across 2 customers; Group 1: acrylic stand requested 1.
  const multiGroup = groups.find(g => g.rows.length === 2)!;
  const singleGroup = groups.find(g => g.rows.length === 1)!;
  assert.ok(multiGroup && singleGroup);

  // Case A: multiGroup purchased 0 (sold out!), singleGroup purchased 1, manual total ¥1,500.
  let ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  await saveBoothPurchase(
    sandbox.client,
    scope,
    randomUUID(),
    a01Rows,
    new Map(ops.tasks.map(r => [r.taskId, r])),
    {
      outcome: 'partial',
      amountMinor: 1500,
      amountSource: 'manual',
      note: '套装售完只买到立牌',
      products: [
        { key: multiGroup.key, quantity: 0, actualUnitPriceMinor: 3500 },
        { key: singleGroup.key, quantity: 1, actualUnitPriceMinor: 1500 },
      ],
      images: [],
    },
    signal,
  );

  ops = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  for (const r of multiGroup.rows) {
    const st = ops.tasks.find(s => s.taskId === r.taskId)!;
    assert.equal(st.purchase?.quantity, 0, 'Zero-purchased multi-row product must assign 0, never requested qty');
    assert.equal(st.purchase?.resultStatus, 'unavailable');
    assert.equal(st.purchase?.amountMinor, 0);
  }
  const standState = ops.tasks.find(s => s.taskId === singleGroup.rows[0].taskId)!;
  assert.equal(standState.purchase?.quantity, 1);
  assert.equal(standState.purchase?.amountMinor, 1500);

  // Case B: Surplus purchase (5 sets bought for 3 requested = 2 surplus) + manual non-divisible total ¥10,000.
  await saveBoothPurchase(
    sandbox.client,
    scope,
    randomUUID(),
    a01Rows,
    new Map(ops.tasks.map(r => [r.taskId, r])),
    {
      outcome: 'purchased',
      amountMinor: 10000,
      amountSource: 'manual',
      note: '多买2套备用',
      products: [
        { key: multiGroup.key, quantity: 5, actualUnitPriceMinor: 2000 },
        { key: singleGroup.key, quantity: 1, actualUnitPriceMinor: 1000 },
      ],
      images: [],
    },
    signal,
  );

  const report = await loadReconciliation({ client: sandbox.client, ...scope }, REHEARSAL_DAY_1, signal);
  const multiLines = report.lines.filter(l => l.taskId && multiGroup.rows.some(r => r.taskId === l.taskId));
  const standLine = report.lines.find(l => l.taskId === singleGroup.rows[0].taskId)!;
  const surplusLine = report.lines.find(l => l.unallocatedItemId && l.boothCode === 'A-01ab');
  assert.ok(surplusLine, 'Surplus purchase must emit an unallocated item line');
  assert.equal(surplusLine.quantity, 2, 'Surplus quantity must equal 5 - 3 = 2');

  const assignedQtySum = multiLines.reduce((sum, l) => sum + (l.quantity ?? 0), 0);
  assert.equal(assignedQtySum + (surplusLine.quantity ?? 0), 5);

  const totalActual = [...multiLines, standLine, surplusLine].reduce((sum, l) => sum + Number(l.actualMinor ?? '0'), 0);
  assert.equal(totalActual, 10000, 'Apportioned actualMinor across customer rows + surplus must sum to exact manual total ¥10,000');
});

// ============================================================================
// Fix #7: Allocation must preserve original buyer & boughtAt timestamp
// ============================================================================

test('Fix #7: allocate_field_booth_purchase preserves original buyer (美咲) and boughtAt timestamp', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No fetch allowed'); });

  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage });
  const signal = new AbortController().signal;
  const scope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  const allocs = await loadBoothPurchaseAllocations(sandbox.client, scope, REHEARSAL_DAY_1, signal);
  const a03Alloc = allocs.find(a => a.boothCode === 'A-03a')!;
  assert.ok(a03Alloc);
  const [req1, req2] = a03Alloc.products[0].requests;

  // Current user is 小林 (userSelf), whereas A-03a was originally bought by 美咲 (userMisaki).
  await allocateBoothPurchase(
    sandbox.client,
    scope,
    randomUUID(),
    a03Alloc,
    { [req1.taskId]: 1, [req2.taskId]: 1 },
    signal,
  );

  const report = await loadReconciliation({ client: sandbox.client, ...scope }, REHEARSAL_DAY_1, signal);
  const line1 = report.lines.find(l => l.taskId === req1.taskId)!;
  const line2 = report.lines.find(l => l.taskId === req2.taskId)!;
  assert.equal(line1.buyerId, REHEARSAL_IDS.userMisaki, 'Buyer must remain original buyer 美咲, not allocator 小林');
  assert.equal(line1.buyerName, '美咲');
  assert.equal(line1.boughtAt, '2026-12-30T01:58:00.000Z');
  assert.equal(line2.buyerId, REHEARSAL_IDS.userMisaki);
  assert.equal(line2.boughtAt, '2026-12-30T01:58:00.000Z');
  assert.equal(Number(line1.actualMinor) + Number(line2.actualMinor), 5000);
});

// ============================================================================
// Fix #8: Hall presence is isolated per event day
// ============================================================================

test('Fix #8: get_field_day_presence and set_field_day_hall_presence scope state by eventDay', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No fetch allowed'); });

  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage });
  const signal = new AbortController().signal;
  const baseScope = { teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  const day1Initial = await loadFieldPresence(sandbox.client, { ...baseScope, eventDay: REHEARSAL_DAY_1 }, signal);
  assert.ok(day1Initial.length >= 1, 'Day 1 should have seeded hall presence');

  const day2Initial = await loadFieldPresence(sandbox.client, { ...baseScope, eventDay: REHEARSAL_DAY_2 }, signal);
  assert.equal(day2Initial.length, 0, 'Day 2 should start with no Day 1 presence leaking in');

  // Set Day 2 presence, then clear Day 2 presence -> Day 1 presence must stay untouched!
  const day2HallId = sandbox.maps[1].hall!.id;
  const day2Saved = await saveFieldPresence(sandbox.client, { ...baseScope, eventDay: REHEARSAL_DAY_2 }, day2HallId, signal);
  assert.equal(day2Saved.length, 1);
  assert.equal(day2Saved[0].hallId, day2HallId);

  await saveFieldPresence(sandbox.client, { ...baseScope, eventDay: REHEARSAL_DAY_2 }, null, signal);
  const day1After = await loadFieldPresence(sandbox.client, { ...baseScope, eventDay: REHEARSAL_DAY_1 }, signal);
  assert.equal(day1After.length, day1Initial.length, 'Clearing Day 2 presence must NOT wipe Day 1 presence');
});

// ============================================================================
// Fix #9: Formal settlement freeze -> propose -> approve / reject / transfer
// ============================================================================

test('Fix #9: field_formal_settlement_command supports freeze, propose, approve, reject, and propose_transfer', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No fetch allowed'); });

  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage });
  const signal = new AbortController().signal;
  const scope = { client: sandbox.client, teamId: sandbox.teamId, eventId: sandbox.eventId, userId: sandbox.userId };

  // The seed intentionally includes a shared shortage and open tasks. Resolve
  // those through the same field and reconciliation commands used on site.
  const [shortage] = await loadBoothPurchaseAllocations(sandbox.client, scope, REHEARSAL_DAY_1, signal);
  assert.ok(shortage);
  const blocked = await loadFormalSettlement(scope, REHEARSAL_DAY_1, null, signal);
  await assert.rejects(submitFormalSettlement(scope,
    { type: 'freeze', day: REHEARSAL_DAY_1, expectedRevision: blocked.revision }, randomUUID(), signal), /结算条件/);
  await allocateBoothPurchase(sandbox.client, scope, randomUUID(), shortage,
    Object.fromEntries(shortage.products[0].requests.map(request => [request.taskId, 1])), signal);
  const tasks = await loadCloudDemandTasks(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const open = tasks.filter(task => task.eventDay === REHEARSAL_DAY_1 && task.executionStatus !== 'done');
  const snapshot = await loadFieldOperations(sandbox.client, scope.teamId, scope.eventId, signal, scope.userId);
  const states = new Map(snapshot.tasks.map(ts => [ts.taskId, ts]));
  for (const { rows } of groupFieldBoothTodos(open)) {
    await saveBoothPurchase(sandbox.client, scope, randomUUID(), rows, states, {
      outcome: 'purchased', amountSource: 'manual', amountMinor: 0, note: '', images: [],
      products: fieldBoothProductGroups(rows).map(group => ({ key: group.key, quantity: group.quantity, actualUnitPriceMinor: 0 })),
    }, signal);
  }
  const ready = await loadReconciliation(scope, REHEARSAL_DAY_1, signal);
  for (const line of ready.lines) {
    if (line.recorderId || !line.taskId || !line.purchaseId) continue;
    await saveReconciliation(scope, { type: 'confirm', taskId: line.taskId, purchaseId: line.purchaseId,
      reviewRevision: line.reviewRevision }, randomUUID(), signal);
  }

  // 1. Freeze Day 1.
  const initialFormal = await loadFormalSettlement(scope, REHEARSAL_DAY_1, null, signal);
  assert.equal(initialFormal.versions.length, 0);
  const freezeReceipt = await submitFormalSettlement(
    scope,
    { type: 'freeze', day: REHEARSAL_DAY_1, expectedRevision: initialFormal.revision },
    randomUUID(),
    signal,
  );
  assert.ok(freezeReceipt.versionId);

  const afterFreeze = await loadFormalSettlement(scope, REHEARSAL_DAY_1, null, signal);
  assert.equal(afterFreeze.versions.length, 1);
  assert.equal(afterFreeze.version?.version, 1);
  const targetLine = afterFreeze.version!.lines.find(l => l.boothCode === 'A-05a' && l.taskId)!;
  assert.ok(targetLine.taskId);

  // 2. Propose a correction and reject it.
  const rejectProp = await submitFormalSettlement(
    scope,
    {
      type: 'propose',
      day: REHEARSAL_DAY_1,
      taskId: targetLine.taskId,
      baseVersionId: afterFreeze.version!.id,
      reason: '试错补正（将驳回）',
      quantity: 1,
      unitPriceMinor: 1000,
      cancelled: false,
    },
    randomUUID(),
    signal,
  );
  assert.ok(rejectProp.proposalId);
  await submitFormalSettlement(scope, { type: 'reject', proposalId: rejectProp.proposalId }, randomUUID(), signal);
  const afterReject = await loadFormalSettlement(scope, REHEARSAL_DAY_1, null, signal);
  assert.equal(afterReject.proposals.length, 0);

  // 3. Propose a real correction and approve it -> version 2 created with updated line & adjustment.
  const approveProp = await submitFormalSettlement(
    scope,
    {
      type: 'propose',
      day: REHEARSAL_DAY_1,
      taskId: targetLine.taskId,
      baseVersionId: afterFreeze.version!.id,
      reason: '现场折扣实付 1100 円',
      quantity: targetLine.quantity ?? 1,
      unitPriceMinor: 1100,
      cancelled: false,
    },
    randomUUID(),
    signal,
  );
  assert.ok(approveProp.proposalId);
  const approvedReceipt = await submitFormalSettlement(
    scope,
    { type: 'approve', proposalId: approveProp.proposalId },
    randomUUID(),
    signal,
  );
  assert.ok(approvedReceipt.versionId);

  const afterApprove = await loadFormalSettlement(scope, REHEARSAL_DAY_1, null, signal);
  assert.equal(afterApprove.versions.length, 2);
  assert.equal(afterApprove.version?.version, 2);
  assert.equal(afterApprove.version?.kind, 'correction');
  assert.equal(afterApprove.version?.adjustments.length, 1);
  const updatedLine = afterApprove.version!.lines.find(l => l.taskId === targetLine.taskId)!;
  assert.equal(updatedLine.unitPriceMinor, 1100);

  // 4. Propose transfer to Day 2 and approve it -> version 3 created with transfer_out adjustment.
  const transferProp = await submitFormalSettlement(
    scope,
    {
      type: 'propose_transfer',
      day: REHEARSAL_DAY_1,
      taskId: targetLine.taskId,
      baseVersionId: afterApprove.version!.id,
      reason: '转入第2日结算',
      targetDay: REHEARSAL_DAY_2,
    },
    randomUUID(),
    signal,
  );
  assert.ok(transferProp.proposalId);
  await submitFormalSettlement(scope, { type: 'approve', proposalId: transferProp.proposalId }, randomUUID(), signal);

  const afterTransfer = await loadFormalSettlement(scope, REHEARSAL_DAY_1, null, signal);
  assert.equal(afterTransfer.versions.length, 3);
  assert.equal(afterTransfer.version?.kind, 'transfer');
  assert.equal(afterTransfer.version?.adjustments[0]?.kind, 'transfer_out');
});

// ============================================================================
// Fix #10: Cross-tab storage sync + upload size limit (413) & quota rollback (507)
// ============================================================================

test('Fix #10: cross-tab storage updates do not get clobbered, and storage.upload enforces size cap and surfaces quota errors', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('No fetch allowed'); });

  const storage = createMemoryStorage();
  const tabA = createRehearsalSupabaseClient({ storage });
  const tabB = createRehearsalSupabaseClient({ storage });
  const signal = new AbortController().signal;

  const tasks = await loadCloudDemandTasks(tabA.client, tabA.teamId, tabA.eventId, signal, tabA.userId);
  const targetA = tasks.find(row => row.boothCode === 'C-03a')!;
  const targetB = tasks.find(row => row.boothCode === 'W-01')!;

  // Tab B mutates targetB and writes to shared Storage.
  const snapB = await loadFieldOperations(tabB.client, tabB.teamId, tabB.eventId, signal, tabB.userId);
  await executeFieldOperation(
    tabB.client,
    tabB.teamId,
    tabB.eventId,
    randomUUID(),
    {
      type: 'record',
      taskId: targetB.taskId,
      version: snapB.tasks.find(s => s.taskId === targetB.taskId)!.version,
      quantity: 1,
      unitPriceMinor: 1000,
      note: 'written-by-tab-b',
      resultStatus: 'purchased',
    },
    { expectedUserId: tabB.userId, signal },
  );

  // Tab A (stale in-memory instance) mutates targetA -> must sync from storage first so Tab B's write is NOT clobbered!
  const snapA = await loadFieldOperations(tabA.client, tabA.teamId, tabA.eventId, signal, tabA.userId);
  assert.equal(snapA.tasks.find(s => s.taskId === targetB.taskId)?.purchase?.note, 'written-by-tab-b');
  await executeFieldOperation(
    tabA.client,
    tabA.teamId,
    tabA.eventId,
    randomUUID(),
    {
      type: 'record',
      taskId: targetA.taskId,
      version: snapA.tasks.find(s => s.taskId === targetA.taskId)!.version,
      quantity: 2,
      unitPriceMinor: 1200,
      note: 'written-by-tab-a',
      resultStatus: 'purchased',
    },
    { expectedUserId: tabA.userId, signal },
  );

  // Fresh client sees BOTH Tab A and Tab B mutations.
  const tabC = createRehearsalSupabaseClient({ storage });
  const snapC = await loadFieldOperations(tabC.client, tabC.teamId, tabC.eventId, signal, tabC.userId);
  assert.equal(snapC.tasks.find(s => s.taskId === targetA.taskId)?.purchase?.note, 'written-by-tab-a');
  assert.equal(snapC.tasks.find(s => s.taskId === targetB.taskId)?.purchase?.note, 'written-by-tab-b');

  // Upload > MAX_REHEARSAL_INLINE_UPLOAD_BYTES must fail with 413 instead of overflowing localStorage.
  const hugeBlob = new Blob([new Uint8Array(MAX_REHEARSAL_INLINE_UPLOAD_BYTES + 1)], { type: 'image/png' });
  const hugeRes = await tabA.client.storage.from('stallrun-booth-notes').upload('too-big.png', hugeBlob);
  assert.equal(hugeRes.error?.statusCode, '413');

  // Upload when localStorage throws QuotaExceededError must roll back and return 507 error.
  storage.setFail(true);
  const smallBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
  const quotaRes = await tabA.client.storage.from('stallrun-booth-notes').upload('quota-fail.png', smallBlob);
  assert.equal(quotaRes.error?.statusCode, '507');
  storage.setFail(false);

  // Verify failed upload was rolled back and cannot be downloaded.
  const dlAfterFail = await tabA.client.storage.from('stallrun-booth-notes').download('quota-fail.png');
  assert.ok(dlAfterFail.error, 'Rolled-back upload must not linger in memory');
});

test('Review PR #107 P2: task_entry_add reuses existing joined booth identity and preserves orderNote.images', async () => {
  const signal = new AbortController().signal;
  const storage = createMemoryStorage();
  const sandbox = createRehearsalSupabaseClient({ storage, reset: true });
  const beforeTasks = await loadCloudDemandTasks(sandbox.client, sandbox.teamId, sandbox.eventId, signal, sandbox.userId);
  const joinedTask = beforeTasks.find(t => t.joinedBoothIds?.length === 2);
  assert.ok(joinedTask && joinedTask.joinedBoothIds, 'Seed dataset must include a joined booth');

  const addedTaskId = randomUUID();
  const orderNoteImagePath = `${sandbox.teamId}/${sandbox.eventId}/${addedTaskId}/note-1.png`;
  const { data, error } = await sandbox.client.rpc('task_entry_add', {
    p_team_id: sandbox.teamId,
    p_event_id: sandbox.eventId,
    p_operation_id: randomUUID(),
    p_command: {
      boothId: joinedTask.joinedBoothIds[0],
      joinedBoothId: joinedTask.joinedBoothIds[1],
      boothName: joinedTask.boothName,
      customerName: '追加客户',
      priority: 'high',
      items: [{
        taskId: addedTaskId,
        name: '连摊追加画集',
        referenceUnitPriceMinor: 1500,
        quantity: 1,
        maxUnitPriceMinor: 1500,
        images: [],
        orderNote: { text: '附参考图', images: [orderNoteImagePath] },
      }],
    },
  });
  assert.equal(error, null);
  assert.deepEqual((data as { taskIds: string[] }).taskIds, [addedTaskId]);

  const reloaded = createRehearsalSupabaseClient({ storage });
  const afterTasks = await loadCloudDemandTasks(reloaded.client, reloaded.teamId, reloaded.eventId, signal, reloaded.userId);
  const created = afterTasks.find(t => t.taskId === addedTaskId);
  assert.ok(created, 'Newly added task must persist across reload');
  assert.equal(created.eventBoothId, joinedTask.eventBoothId, 'Adding to existing joined booth must reuse its eventBoothId');
  assert.deepEqual(
    created.orderNoteImages?.map(img => img.path),
    [orderNoteImagePath],
    'orderNote.images must persist into orderNoteImages',
  );
});
