import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCommand, boothHitPolygon, boothLabelPoint, buildBoothCode, comparePurchaseDifferences, createEventMapSnapshot, createExportEnvelope, createPurchaseRecord,
  DomainError, findBooth, generateBoothUnits, hitTestBooth, normalizeBoothCode, publishTemplate, validateJpy,
} from '../src/domain/index.ts';
import type { Actor, Command, WorkbenchState } from '../src/domain/index.ts';
import { createDemoState, DEMO_ACTORS, DEMO_TEMPLATE } from '../src/data/demo.ts';

const NOW = '2026-11-03T04:00:00.000Z';
type Body<C> = C extends Command ? Omit<C, 'opId' | 'expectedVersion'> : never;
function run(state: WorkbenchState, body: Body<Command>, actor: Actor = DEMO_ACTORS.leader): WorkbenchState {
  return applyCommand(state, { ...body, opId: `op-${state.revision + 1}`, expectedVersion: state.revision } as Command, actor).state;
}
function record(state: WorkbenchState, taskIndex = 0): WorkbenchState {
  const request = state.requests[taskIndex];
  return run(state, { type: 'record_purchase', taskId: state.tasks[taskIndex].id, recordId: `record-${state.revision + 1}`, quantity: request.quantityRequested, unitPriceJpy: request.maxUnitPriceJpy ?? 0, result: 'purchased', occurredAt: NOW });
}
function allRecorded(): WorkbenchState { let state = createDemoState(); for (let i = 0; i < state.tasks.length; i++) state = record(state, i); return state; }
function expectCode(code: string) { return (error: unknown): boolean => error instanceof DomainError && error.code === code; }

test('Japanese numbering normalizes width, whitespace, and common hyphens with explicit context', () => {
  const context = { prefix: 'A', suffix: 'a', format: 'hyphenated' as const, numberWidth: 2 };
  assert.equal(normalizeBoothCode(' Ａ ― １ ａ ', context), 'A-01a');
  assert.equal(normalizeBoothCode('A\t-\n01a', context), 'A-01a');
  assert.equal(normalizeBoothCode('ﾍ-１b', { ...context, prefix: 'ヘ', suffix: 'b' }), 'ヘ-01b');
  assert.equal(buildBoothCode({ prefix: 'あ', number: 1, suffix: 'a' }, { format: 'compact', numberWidth: 2 }), 'あ01a');
  assert.equal(buildBoothCode({ prefix: 'A', number: 0 }, { format: 'hyphenated', numberWidth: 2 }), 'A-00');
  assert.equal(normalizeBoothCode('アー-1', { prefix: 'アー', format: 'hyphenated', numberWidth: 2 }), 'アー-01');
});

test('numbering never conflates case, kana type, suffix, format, or another padding context', () => {
  const context = { prefix: 'A', suffix: 'a', format: 'hyphenated' as const, numberWidth: 2 };
  for (const input of ['a-01a', 'A-01A', 'A-01b', 'A01a', 'A-001a', 'A-01', 'AB-01a']) {
    assert.throws(() => normalizeBoothCode(input, context), expectCode('BOOTH_CODE_MISMATCH'));
  }
  assert.throws(() => normalizeBoothCode('ヘ-01', { prefix: 'へ', format: 'hyphenated', numberWidth: 2 }), expectCode('BOOTH_CODE_MISMATCH'));
  assert.throws(() => normalizeBoothCode('A-9007199254740993a', context), expectCode('INVALID_INTEGER'));
  const units = generateBoothUnits([
    { id: 'upper', prefix: 'A', number: 1, split: 'single', geometry: { x: 0, y: 0, width: .1, height: .1 } },
    { id: 'lower', prefix: 'a', number: 1, split: 'single', geometry: { x: .2, y: 0, width: .1, height: .1 } },
    { id: 'hiragana', prefix: 'へ', number: 1, split: 'single', geometry: { x: .4, y: 0, width: .1, height: .1 } },
    { id: 'katakana', prefix: 'ヘ', number: 1, split: 'single', geometry: { x: .6, y: 0, width: .1, height: .1 } },
  ], { format: 'hyphenated', numberWidth: 2 });
  assert.deepEqual(units.map(u => u.code), ['A-01', 'a-01', 'へ-01', 'ヘ-01']);
});

test('booth lookup requires both event map and hall scope', () => {
  const { map } = createDemoState();
  assert.equal(findBooth(map, 'Ａ-１a', { eventMapId: map.id, hallId: map.hallId, prefix: 'A', suffix: 'a' })?.code, 'A-01a');
  assert.throws(() => findBooth(map, 'A-01a', { eventMapId: 'another-map', hallId: map.hallId, prefix: 'A', suffix: 'a' }), expectCode('MAP_SCOPE_MISMATCH'));
  assert.throws(() => findBooth(map, 'A-01a', { eventMapId: map.id, hallId: 'another-hall', prefix: 'A', suffix: 'a' }), expectCode('MAP_SCOPE_MISMATCH'));
});

test('double cells produce distinct hit areas; shared boundary hits only one unit', () => {
  const { map } = createDemoState();
  const left = map.units.find(unit => unit.code === 'A-01a')!;
  const right = map.units.find(unit => unit.code === 'A-01b')!;
  assert.equal(left.hitArea.width, .15);
  assert.equal(right.hitArea.x, .25);
  assert.equal(hitTestBooth(map, { x: .2, y: .3 })?.code, 'A-01a');
  assert.equal(hitTestBooth(map, { x: .25, y: .3 })?.code, 'A-01b');
  assert.equal(hitTestBooth(map, { x: .2, y: .65 })?.code, 'B-03a');
  assert.equal(hitTestBooth(map, { x: .2, y: .75 })?.code, 'B-03b');
  assert.equal(hitTestBooth(map, { x: .9, y: .9 }), undefined);
});

test('all eight double-cell placements preserve booth identity and have exclusive hit areas', () => {
  const placements = [
    { direction: 'vertical', first: { x: .25, y: .375 }, second: { x: .5, y: .375 } },
    { direction: 'horizontal', first: { x: .375, y: .3125 }, second: { x: .375, y: .4375 } },
    { direction: 'diagonal', first: { x: .25, y: .4375 }, second: { x: .5, y: .3125 } },
    { direction: 'anti-diagonal', first: { x: .5, y: .4375 }, second: { x: .25, y: .3125 } },
  ] as const;
  for (const { direction, first, second } of placements) {
    for (const reversed of [false, true]) {
      const cell = {
        id: 'double-cell', prefix: 'A', number: 1, split: 'double' as const,
        splitDirection: direction, splitReversed: reversed,
        geometry: { x: .125, y: .25, width: .5, height: .25 },
      };
      const template = publishTemplate({ ...DEMO_TEMPLATE, cells: [cell] }, { versionId: 'v1', publishedAt: NOW });
      const map = createEventMapSnapshot(template, { id: 'split-map', eventId: 'event-1', createdAt: NOW });
      assert.deepEqual(map.units.map(unit => [unit.id, unit.code]), [['double-cell:a', 'A-01a'], ['double-cell:b', 'A-01b']]);

      const firstCode = reversed ? 'A-01b' : 'A-01a';
      const secondCode = reversed ? 'A-01a' : 'A-01b';
      const hits = (point: { x: number; y: number }) => map.units.filter(unit => hitTestBooth({ ...map, units: [unit] }, point)).map(unit => unit.code);
      assert.deepEqual(hits(first), [firstCode]);
      assert.deepEqual(hits(second), [secondCode]);
      assert.deepEqual(hits({ x: .375, y: .375 }), [secondCode]);
      assert.deepEqual(hits({ x: .625, y: .375 }), []);

      for (const unit of map.units) {
        assert.equal(boothHitPolygon(unit.hitArea)?.length, direction.endsWith('diagonal') ? 3 : undefined);
        assert.deepEqual(hits(boothLabelPoint(unit.hitArea)), [unit.code]);
      }
    }
  }
});

test('publish validates duplicate booth codes and invalid, overlapping, or out-of-bounds geometry', () => {
  const first = DEMO_TEMPLATE.cells[0];
  assert.throws(() => generateBoothUnits([first, { ...first, id: 'another-cell', geometry: { x: .5, y: .6, width: .3, height: .2 } }], DEMO_TEMPLATE.numbering), expectCode('DUPLICATE_BOOTH_CODE'));
  assert.throws(() => generateBoothUnits([first, { ...first, id: 'overlap', number: 2 }], DEMO_TEMPLATE.numbering), expectCode('OVERLAPPING_CELLS'));
  for (const geometry of [{ x: NaN, y: 0, width: .2, height: .2 }, { x: .9, y: 0, width: .2, height: .2 }, { x: 0, y: 0, width: 0, height: .2 }]) {
    assert.throws(() => generateBoothUnits([{ ...first, geometry }], DEMO_TEMPLATE.numbering), expectCode('INVALID_GEOMETRY'));
  }
});

test('published templates and event maps are independent, deeply frozen snapshots', () => {
  const draft = { ...DEMO_TEMPLATE, cells: DEMO_TEMPLATE.cells.map(cell => ({ ...cell, geometry: { ...cell.geometry } })) };
  const published = publishTemplate(draft, { versionId: 'v1', publishedAt: NOW });
  const map = createEventMapSnapshot(published, { id: 'map-1', eventId: 'event-1', createdAt: NOW });
  draft.cells[0].geometry.x = .5;
  draft.cells[0].number = 99;
  assert.equal(published.cells[0].geometry.x, .1);
  assert.equal(map.units[0].code, 'A-01a');
  assert.notEqual(map.units, published.units);
  assert.ok(Object.isFrozen(published.cells[0].geometry));
  assert.ok(Object.isFrozen(map.units[0].hitArea));
  assert.throws(() => Object.assign(map.units[0], { code: 'tampered' }), TypeError);
});

test('JPY is exact safe-integer money; invalid numbers and arithmetic overflow are rejected', () => {
  for (const value of [-1, .1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => validateJpy(value), expectCode('INVALID_INTEGER'));
  assert.equal(validateJpy(0), 0);
  const request = createDemoState().requests[0];
  assert.throws(() => createPurchaseRecord(request, { id: 'bad', taskId: 'task-1', quantity: 2, unitPriceJpy: Number.MAX_SAFE_INTEGER, result: 'purchased', reason: '金额测试', recordedBy: 'leader', recordedAt: NOW, revision: 1 }), expectCode('INVALID_INTEGER'));
});

test('quantity and budget differences save without a reason and outcomes follow the actual quantity', () => {
  let state = createDemoState();
  const original = state.requests[0];
  state = run(state, { type: 'record_purchase', taskId: 'task-1', recordId: 'partial', quantity: 1,
    unitPriceJpy: 1600, result: 'purchased', occurredAt: NOW });
  const partial = state.records[0];
  assert.deepEqual(state.requests[0], original);
  assert.equal(partial.reason, null);
  assert.equal(partial.result, 'partial');
  assert.equal(partial.totalJpy, 1600);
  assert.deepEqual(partial.exceptionFlags, ['partial_purchase', 'price_exceeds_limit']);
  assert.equal(state.tasks[0].executionStatus, 'done');
  assert.equal(state.tasks[0].resultStatus, 'partial');
  state = run(state, { type: 'record_purchase', taskId: 'task-1', recordId: 'extra', quantity: 3,
    unitPriceJpy: 1400, result: 'partial', reason: '   ', occurredAt: NOW });
  assert.equal(state.records.length, 2);
  assert.equal(state.records[0].quantity, 1);
  assert.equal(state.records[1].reason, null);
  assert.equal(state.records[1].result, 'purchased');
  assert.deepEqual(state.records[1].exceptionFlags, ['over_purchase']);
  assert.deepEqual(comparePurchaseDifferences(original, state.records[1]), {
    requestId: original.id, status: 'recorded', requestedQuantity: 2, actualQuantity: 3, quantityDelta: 1,
    maxUnitPriceJpy: 1500, actualUnitPriceJpy: 1400, unitPriceOverLimitJpy: 0,
    budgetReferenceTotalJpy: 3000, budgetReferenceOverflow: false, actualTotalJpy: 4200,
    exceptionFlags: ['over_purchase'],
  });
});

test('zero purchased quantities save without rewriting the entered price and retain explicit cancellation', () => {
  const request = createDemoState().requests[0];
  const input = { id: 'zero', taskId: 'task-1', quantity: 0, unitPriceJpy: 1600,
    recordedBy: 'leader', recordedAt: NOW, revision: 1 };
  for (const selected of ['purchased', 'partial', 'unavailable', 'cancelled'] as const) {
    const record = createPurchaseRecord(request, { ...input, result: selected });
    assert.equal(record.result, selected === 'cancelled' ? 'cancelled' : 'unavailable');
    assert.equal(record.quantity, 0);
    assert.equal(record.unitPriceJpy, 1600);
    assert.equal(record.totalJpy, 0);
    assert.deepEqual(record.exceptionFlags, ['partial_purchase']);
    assert.equal(comparePurchaseDifferences(request, record).unitPriceOverLimitJpy, null);
  }
  assert.equal(createPurchaseRecord(request, { ...input, quantity: 2, result: 'unavailable' }).result, 'purchased');
});

test('unpriced purchases preserve quantity facts without inventing a zero price or budget comparison', () => {
  const request = createDemoState().requests[0];
  const input = { id: 'unpriced', taskId: 'task-1', quantity: 3, unitPriceJpy: null,
    recordedBy: 'leader', recordedAt: NOW, revision: 1, result: 'purchased' as const };
  const record = createPurchaseRecord(request, input);
  assert.equal(record.unitPriceJpy, null);
  assert.equal(record.totalJpy, null);
  assert.equal(record.quantity, 3);
  assert.deepEqual(record.exceptionFlags, ['over_purchase']);
  const differences = comparePurchaseDifferences(request, record);
  assert.equal(differences.status, 'recorded');
  assert.equal(differences.actualQuantity, 3);
  assert.equal(differences.quantityDelta, 1);
  assert.equal(differences.actualUnitPriceJpy, null);
  assert.equal(differences.actualTotalJpy, null);
  assert.equal(differences.unitPriceOverLimitJpy, null);
  const free = createPurchaseRecord(request, { ...input, id: 'free', unitPriceJpy: 0 });
  assert.equal(free.unitPriceJpy, 0);
  assert.equal(free.totalJpy, 0);
  assert.equal(comparePurchaseDifferences(request, free).unitPriceOverLimitJpy, 0);
  const unavailable = createPurchaseRecord(request, { ...input, id: 'unavailable', quantity: 0, result: 'unavailable' });
  assert.equal(unavailable.unitPriceJpy, null);
  assert.equal(unavailable.totalJpy, 0);
});

test('differences distinguish unrecorded quantities, unknown budgets, and safe budget references', () => {
  const request = createDemoState().requests[0];
  const pending = comparePurchaseDifferences(request);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.actualQuantity, null);
  assert.equal(pending.quantityDelta, null);
  assert.equal(pending.actualTotalJpy, null);
  assert.equal(pending.budgetReferenceTotalJpy, 3000);
  assert.deepEqual(pending.exceptionFlags, []);
  assert.equal(comparePurchaseDifferences({ ...request, maxUnitPriceJpy: null }).budgetReferenceTotalJpy, null);
  const large = comparePurchaseDifferences({ ...request, maxUnitPriceJpy: Number.MAX_SAFE_INTEGER });
  assert.equal(large.budgetReferenceOverflow, true);
  assert.equal(large.budgetReferenceTotalJpy, null);
});

test('execution status does not pretend that a purchase result has been recorded', () => {
  const state = run(createDemoState(), { type: 'set_task_status', taskId: 'task-1', status: 'queuing' }, DEMO_ACTORS.runner);
  assert.equal(state.tasks[0].executionStatus, 'queuing');
  assert.equal(state.tasks[0].resultStatus, 'not_recorded');
  assert.equal(state.tasks[0].assignedTo, null);
  assert.equal(state.records.length, 0);
});

test('same operation is applied exactly once and a changed payload cannot reuse its ID', () => {
  const initial = createDemoState();
  const command: Command = { type: 'set_task_status', taskId: 'task-1', status: 'queuing', opId: 'one-op', expectedVersion: 0 };
  const first = applyCommand(initial, command, DEMO_ACTORS.runner);
  const second = applyCommand(first.state, { expectedVersion: 0, status: 'queuing', taskId: 'task-1', opId: 'one-op', type: 'set_task_status' }, DEMO_ACTORS.runner);
  assert.equal(second.duplicate, true);
  assert.equal(second.state, first.state);
  assert.equal(second.state.revision, 1);
  assert.equal(second.state.operations.length, 1);
  assert.equal(initial.tasks[0].assignedTo, null);
  assert.throws(() => applyCommand(first.state, { ...command, taskId: 'task-2' }, DEMO_ACTORS.runner), expectCode('OP_ID_REUSED'));
  assert.throws(() => applyCommand(first.state, command, DEMO_ACTORS.otherRunner), expectCode('OP_ID_REUSED'));
});

test('purchase command retry appends no extra record even after another operation', () => {
  const initial = createDemoState();
  const command: Command = { type: 'record_purchase', taskId: 'task-1', recordId: 'receipt-1', quantity: 2, unitPriceJpy: 1500, result: 'purchased', occurredAt: NOW, opId: 'buy-once', expectedVersion: 0 };
  const first = applyCommand(initial, command, DEMO_ACTORS.leader).state;
  const updated = record(first, 1);
  const retried = applyCommand(updated, command, DEMO_ACTORS.leader);
  assert.equal(retried.duplicate, true);
  assert.equal(retried.state.records.length, 2);
  assert.equal(retried.state.revision, 2);
  assert.throws(() => applyCommand(updated, { ...command, quantity: 1, result: 'partial', reason: 'retry changed' }, DEMO_ACTORS.leader), expectCode('OP_ID_REUSED'));
});

test('shared local purchases still reject stale revisions, other event actors and unauthorized settlement', () => {
  const initial = createDemoState();
  const purchase = { type: 'record_purchase', taskId: 'task-1', recordId: 'shared-receipt', quantity: 2,
    unitPriceJpy: 1500, result: 'purchased', occurredAt: NOW } as const;
  assert.throws(() => run(initial, purchase, { ...DEMO_ACTORS.runner, eventId: 'other-event' }), expectCode('FORBIDDEN'));
  const state = run(initial, purchase, DEMO_ACTORS.runner);
  assert.equal(state.tasks[0].assignedTo, null);
  assert.equal(state.records[0].recordedBy, DEMO_ACTORS.runner.id);
  assert.throws(() => applyCommand(state, { ...purchase, taskId: 'task-2', opId: 'old', expectedVersion: 0 }, DEMO_ACTORS.otherRunner), expectCode('VERSION_CONFLICT'));
  assert.throws(() => run(state, { type: 'create_settlement', settlementId: 'bad', occurredAt: NOW }, DEMO_ACTORS.runner), expectCode('FORBIDDEN'));
});

test('saved exercises with a legacy task owner accept purchases and corrections by another runner', () => {
  const demo = createDemoState();
  const oldTask = { ...demo.tasks[0], assignedTo: DEMO_ACTORS.runner.id };
  const saved = { ...demo, tasks: [oldTask, ...demo.tasks.slice(1)] };
  const purchase = { type: 'record_purchase', taskId: oldTask.id, quantity: 2, unitPriceJpy: 1500, result: 'purchased', occurredAt: NOW } as const;
  const bought = run(saved, { ...purchase, recordId: 'old-owner' }, DEMO_ACTORS.runner);
  const corrected = run(bought, { ...purchase, recordId: 'new-recorder', unitPriceJpy: 1400 }, DEMO_ACTORS.otherRunner);
  assert.equal(corrected.tasks[0].assignedTo, DEMO_ACTORS.runner.id);
  assert.deepEqual(corrected.records.map(record => [record.recordedBy, record.totalJpy]), [
    [DEMO_ACTORS.runner.id, 3000], [DEMO_ACTORS.otherRunner.id, 2800],
  ]);
});

test('settlement snapshots copy all three layers and are finalized immutably', () => {
  let state = allRecorded();
  const before = state;
  state = run(state, { type: 'create_settlement', settlementId: 's1', occurredAt: NOW });
  const draft = state.settlements[0];
  assert.equal(draft.totalJpy, 6500);
  assert.notEqual(draft.lines[0].request, state.requests[0]);
  assert.ok(Object.isFrozen(draft.lines[0].record));
  state = run(state, { type: 'finalize_settlement', settlementId: 's1', occurredAt: NOW });
  assert.equal(draft.status, 'draft');
  assert.equal(before.settlements.length, 0);
  assert.equal(state.settlements[0].status, 'finalized');
  assert.equal(state.settlements[0].finalizedBy, DEMO_ACTORS.leader.id);
  assert.throws(() => record(state), expectCode('SETTLEMENT_FROZEN'));
  assert.throws(() => run(state, { type: 'create_settlement', settlementId: 'after-final', occurredAt: NOW }), expectCode('SETTLEMENT_FROZEN'));
  assert.throws(() => run(state, { type: 'finalize_settlement', settlementId: 's1', occurredAt: NOW }), expectCode('SETTLEMENT_FROZEN'));
});

test('finalization rejects an incomplete or stale snapshot instead of silently changing totals', () => {
  let partial = record(createDemoState());
  partial = run(partial, { type: 'create_settlement', settlementId: 'incomplete', occurredAt: NOW });
  assert.throws(() => run(partial, { type: 'finalize_settlement', settlementId: 'incomplete', occurredAt: NOW }), expectCode('INCOMPLETE_SETTLEMENT'));
  let state = allRecorded();
  state = run(state, { type: 'create_settlement', settlementId: 'old', occurredAt: NOW });
  state = run(state, { type: 'record_purchase', taskId: 'task-1', recordId: 'corrected', quantity: 2, unitPriceJpy: 1400, result: 'purchased', occurredAt: NOW });
  assert.equal(state.settlements[0].totalJpy, 6500);
  assert.throws(() => run(state, { type: 'finalize_settlement', settlementId: 'old', occurredAt: NOW }), expectCode('STALE_SETTLEMENT'));
  state = run(state, { type: 'create_settlement', settlementId: 'new', occurredAt: NOW });
  state = run(state, { type: 'finalize_settlement', settlementId: 'new', occurredAt: NOW });
  assert.equal(state.settlements[1].totalJpy, 6300);
});

test('mixed priced and unpriced results create a pending-price draft and can be corrected before freezing', () => {
  let state = allRecorded();
  state = run(state, { type: 'record_purchase', taskId: 'task-1', recordId: 'pending-price', quantity: 2,
    unitPriceJpy: null, result: 'purchased', occurredAt: NOW });
  assert.equal(state.tasks[0].resultStatus, 'purchased');
  assert.equal(state.records.at(-1)?.totalJpy, null);
  state = run(state, { type: 'create_settlement', settlementId: 'unpriced-draft', occurredAt: NOW });
  assert.equal(state.settlements[0].totalJpy, null);
  assert.equal(state.settlements[0].lines.length, 3);
  assert.throws(() => run(state, { type: 'finalize_settlement', settlementId: 'unpriced-draft', occurredAt: NOW }), expectCode('UNPRICED_SETTLEMENT'));
  const exported = JSON.parse(JSON.stringify(createExportEnvelope(state, NOW)));
  assert.equal(exported.payload.purchase_records.at(-1).unitPriceJpy, null);
  assert.equal(exported.payload.purchase_records.at(-1).totalJpy, null);
  assert.equal(exported.payload.settlement_snapshots[0].totalJpy, null);

  state = run(state, { type: 'record_purchase', taskId: 'task-1', recordId: 'priced-correction', quantity: 2,
    unitPriceJpy: 1400, result: 'purchased', occurredAt: NOW });
  assert.equal(state.records.find(record => record.id === 'pending-price')?.unitPriceJpy, null);
  assert.equal(state.settlements[0].totalJpy, null);
  assert.throws(() => run(state, { type: 'finalize_settlement', settlementId: 'unpriced-draft', occurredAt: NOW }), expectCode('STALE_SETTLEMENT'));
  state = run(state, { type: 'create_settlement', settlementId: 'priced-draft', occurredAt: NOW });
  assert.equal(state.settlements[1].totalJpy, 6300);
  state = run(state, { type: 'finalize_settlement', settlementId: 'priced-draft', occurredAt: NOW });
  assert.equal(state.settlements[1].status, 'finalized');
});

test('zero quantities with unknown prices have a known zero total and can be finalized', () => {
  let state = createDemoState();
  for (const task of state.tasks) {
    state = run(state, { type: 'record_purchase', taskId: task.id, recordId: `unavailable-${task.id}`, quantity: 0,
      unitPriceJpy: null, result: 'unavailable', occurredAt: NOW });
  }
  state = run(state, { type: 'create_settlement', settlementId: 'zero-draft', occurredAt: NOW });
  assert.equal(state.settlements[0].totalJpy, 0);
  assert.ok(state.settlements[0].lines.every(line => line.record.unitPriceJpy === null && line.record.totalJpy === 0));
  state = run(state, { type: 'finalize_settlement', settlementId: 'zero-draft', occurredAt: NOW });
  assert.equal(state.settlements[0].status, 'finalized');
});

test('exports carry explicit schema version and local-demo provenance without claiming external compatibility', () => {
  const state = allRecorded(), exported = createExportEnvelope(state, NOW);
  assert.equal(exported.schema_version, 1);
  assert.equal(exported.source, 'local-demo');
  assert.equal(exported.event_id, 'event-demo');
  assert.notEqual(exported.payload.purchase_records, state.records);
  assert.equal(JSON.parse(JSON.stringify(exported)).payload.purchase_records.length, 3);
  assert.ok(Object.isFrozen(exported.payload.event_map.units));
});
