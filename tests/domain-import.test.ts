import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoState, DEMO_ACTORS } from '../src/data/demo.ts';
import { applyCommand } from '../src/domain/index.ts';
import { commitDemoImport, DEMO_IMPORT_MAX_BYTES, DEMO_IMPORT_MAX_ROWS, previewDemoImport } from '../src/domain/demo-import.ts';
import type { WorkbenchState } from '../src/domain/types.ts';

const NOW = '2026-11-03T05:00:00.000Z';
const example = {
  ref: 'order-001', boothCode: 'Ａ－０１ｂ', itemName: '会场限定画集',
  quantityRequested: 2, maxUnitPriceJpy: 1500, note: '请保留配套书签',
};

function file(state: WorkbenchState, rows: unknown[], overrides = {}): string {
  return JSON.stringify({
    format: 'stallrun.demo-import.v1', eventMapId: state.map.id, hallId: state.map.hallId,
    rows, ...overrides,
  });
}

test('an old v0.1 state accepts full-width booths and tracks distinct source rows for identical items', () => {
  const old = structuredClone(createDemoState());
  assert.ok(old.requests.every(request => !('importSource' in request)));
  const original = structuredClone(old);
  const input = file(old, [example, { ...example, ref: 'order-002' }]);
  const preview = previewDemoImport(old, input);
  assert.deepEqual(preview.rows.map(row => [row.index, row.status, row.rawBoothCode, row.normalizedBoothCode]), [
    [0, 'ready', 'Ａ－０１ｂ', 'A-01b'], [1, 'ready', 'Ａ－０１ｂ', 'A-01b'],
  ]);
  assert.equal(preview.canCommit, true);
  assert.equal(preview.readyCount, 2);
  const next = commitDemoImport(old, '\uFEFF' + input, old.revision, NOW);
  const requests = next.requests.filter(request => request.itemName === example.itemName);
  assert.equal(next.revision, old.revision + 1);
  assert.equal(next.requests.length, old.requests.length + 2);
  assert.equal(next.tasks.length, old.tasks.length + 2);
  assert.equal(new Set(requests.map(request => request.id)).size, 2);
  assert.deepEqual(requests.map(request => request.importSource?.ref).sort(), ['order-001', 'order-002']);
  for (const request of requests) {
    assert.equal(request.importSource?.boothCode, example.boothCode);
    assert.equal(request.boothCode, 'A-01b');
    assert.equal(request.note, example.note);
    const tasks = next.tasks.filter(task => task.requestId === request.id);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].assignedTo, null);
    assert.equal(tasks[0].resultStatus, 'not_recorded');
  }
  assert.deepEqual(old, original);
});

test('an unmatched kana, case, or missing suffix never falls back to a nearby booth', () => {
  const state = createDemoState();
  const input = file(state, ['あ-02', 'ア-02', 'a-01b', 'A-01'].map((boothCode, i) => ({
    ...example, ref: 'kana-' + i, boothCode,
  })));
  const preview = previewDemoImport(state, input);
  assert.deepEqual(preview.rows.map(row => row.status), ['ready', 'unmatched', 'unmatched', 'unmatched']);
  assert.equal(preview.canCommit, false);
  assert.throws(() => commitDemoImport(state, input, state.revision, NOW));
});

test('foreign maps, halls, unsupported envelopes and empty batches fail before creating requests', () => {
  const state = createDemoState();
  for (const input of [
    file(state, [example], { hallId: 'hall-west' }),
    file(state, [example], { eventMapId: 'west-map' }),
    file(state, [example], { format: 'stallrun.demo-import.v2' }),
    file(state, Array(DEMO_IMPORT_MAX_ROWS + 1).fill(example)),
    file(state, [example], { unexpectedField: 'unknown' }),
    file(state, [{ ...example, note: 'あ'.repeat(Math.floor(DEMO_IMPORT_MAX_BYTES / 3)) }]),
    file(state, []), '{invalid JSON',
  ]) {
    assert.throws(() => previewDemoImport(state, input));
    assert.throws(() => commitDemoImport(state, input, state.revision, NOW));
  }
});

test('one invalid quantity or yen amount prevents every row from being written', () => {
  const state = structuredClone(createDemoState());
  const before = structuredClone(state);
  for (const changes of [
    { quantityRequested: 0 }, { quantityRequested: 1.5 }, { maxUnitPriceJpy: -1 },
    { maxUnitPriceJpy: '1500' }, { maxUnitPriceJpy: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    const input = file(state, [example, { ...example, ref: 'bad', ...changes }]);
    const preview = previewDemoImport(state, input);
    assert.deepEqual(preview.rows.map(row => row.status), ['ready', 'invalid']);
    assert.equal(preview.canCommit, false);
    assert.throws(() => commitDemoImport(state, input, state.revision, NOW));
    assert.deepEqual(state, before);
  }
});

test('duplicated references within a batch require correction even for identical content', () => {
  const state = createDemoState();
  for (const repeated of [example, { ...example, quantityRequested: 5 }]) {
    const input = file(state, [example, repeated]);
    const preview = previewDemoImport(state, input);
    assert.equal(preview.canCommit, false);
    assert.ok(preview.rows.some(row => row.status === 'invalid' || row.status === 'conflict'));
    assert.throws(() => commitDemoImport(state, input, state.revision, NOW));
  }
});

test('persisted import identity survives reload and a later file imports only its new rows', () => {
  const state = createDemoState();
  const input = file(state, [example]);
  const first = commitDemoImport(state, input, state.revision, NOW);
  const restored: WorkbenchState = JSON.parse(JSON.stringify(first));
  const replay = previewDemoImport(restored, input);
  assert.equal(replay.rows[0].status, 'unchanged');
  assert.equal(replay.readyCount, 0);
  assert.equal(replay.canCommit, false);
  assert.deepEqual(commitDemoImport(restored, input, restored.revision, NOW), restored);

  const mixed = file(restored, [{ ...example, ref: 'another', maxUnitPriceJpy: null, note: undefined }, example]);
  const preview = previewDemoImport(restored, mixed);
  assert.deepEqual(preview.rows.map(row => row.status), ['ready', 'unchanged']);
  assert.equal(preview.canCommit, true);
  const next = commitDemoImport(restored, mixed, restored.revision, NOW);
  assert.equal(next.tasks.length, first.tasks.length + 1);
  assert.equal(next.requests.length, first.requests.length + 1);
  const added = next.requests.find(request => request.importSource?.ref === 'another')!;
  assert.equal(added.maxUnitPriceJpy, null);
  assert.equal(added.note, '');
  assert.equal(next.revision, first.revision + 1);
});

test('reusing a source reference with changed content never overwrites original needs or appends clean siblings', () => {
  const initial = createDemoState();
  const state = structuredClone(commitDemoImport(initial, file(initial, [example]), initial.revision, NOW));
  const before = structuredClone(state);
  const changed = file(state, [{ ...example, quantityRequested: 5 }, { ...example, ref: 'new' }]);
  const preview = previewDemoImport(state, changed);
  assert.deepEqual(preview.rows.map(row => row.status), ['conflict', 'ready']);
  assert.equal(preview.canCommit, false);
  assert.throws(() => commitDemoImport(state, changed, state.revision, NOW));
  assert.deepEqual(state, before);
});

test('committing a stale preview after a task claim requires a new preview', () => {
  const state = createDemoState();
  const input = file(state, [example]);
  assert.equal(previewDemoImport(state, input).canCommit, true);
  const claimed = applyCommand(state, {
    type: 'claim_task', opId: 'claim-between-preview-and-commit', expectedVersion: state.revision,
    online: true, taskId: state.tasks[0].id,
  }, DEMO_ACTORS.runner).state;
  assert.throws(() => commitDemoImport(claimed, input, state.revision, NOW), { code: 'VERSION_CONFLICT' });
  assert.equal(previewDemoImport(claimed, input).canCommit, true);
  const next = commitDemoImport(claimed, input, claimed.revision, NOW);
  assert.equal(next.tasks[0].assignedTo, DEMO_ACTORS.runner.id);
  assert.throws(() => commitDemoImport(next, input, claimed.revision, NOW), { code: 'VERSION_CONFLICT' });
});

test('a local runner can claim an imported request, record a partial purchase and preserve its original values', () => {
  const initial = createDemoState();
  const state = commitDemoImport(initial, file(initial, [example]), initial.revision, NOW);
  const request = state.requests.find(item => item.itemName === example.itemName)!;
  const task = state.tasks.find(item => item.requestId === request.id)!;
  const claimed = applyCommand(state, {
    type: 'claim_task', opId: 'claim-import', expectedVersion: state.revision, online: true, taskId: task.id,
  }, DEMO_ACTORS.runner).state;
  const bought = applyCommand(claimed, {
    type: 'record_purchase', opId: 'buy-import', expectedVersion: claimed.revision, taskId: task.id,
    recordId: 'receipt-import', quantity: 1, unitPriceJpy: 1400, result: 'partial', reason: '限购一册', occurredAt: NOW,
  }, DEMO_ACTORS.runner).state;
  assert.deepEqual(bought.requests.find(item => item.id === request.id), request);
  assert.equal(bought.records[0].requestId, request.id);
  assert.equal(bought.records[0].totalJpy, 1400);
  assert.equal(bought.tasks.find(item => item.id === task.id)?.resultStatus, 'partial');
  assert.equal(previewDemoImport(bought, file(bought, [example])).rows[0].status, 'unchanged');
});

test('a finalized settlement rejects new imports and preserves its frozen coverage', () => {
  let state = createDemoState();
  for (const task of state.tasks) {
    state = applyCommand(state, {
      type: 'record_purchase', opId: 'close-' + task.id, expectedVersion: state.revision, taskId: task.id,
      recordId: 'sold-out-' + task.id, quantity: 0, unitPriceJpy: 0, result: 'unavailable', occurredAt: NOW,
    }, DEMO_ACTORS.leader).state;
  }
  for (const type of ['create_settlement', 'finalize_settlement'] as const) {
    state = applyCommand(state, {
      type, settlementId: 'final', opId: type, expectedVersion: state.revision, occurredAt: NOW,
    }, DEMO_ACTORS.leader).state;
  }
  const input = file(state, [example]);
  assert.throws(() => commitDemoImport(state, input, state.revision, NOW), { code: 'SETTLEMENT_FROZEN' });
  assert.equal(state.settlements[0].lines.length, state.requests.length);
});
