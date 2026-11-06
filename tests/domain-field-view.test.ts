import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoState, DEMO_ACTORS, DEMO_TEMPLATE } from '../src/data/demo.ts';
import { applyCommand, createEventMapSnapshot, createPurchaseRecord, hitTestBooth, publishTemplate } from '../src/domain/index.ts';
import { commitDemoImport } from '../src/domain/demo-import.ts';
import { addFieldRehearsalRequest, buildFieldBooths, createFieldRehearsal, findFieldRecords, parseFieldPurchase, purchaseDraft } from '../src/lib/field-view.ts';
import type { FieldDraft } from '../src/lib/field-view.ts';
import type { WorkbenchState } from '../src/domain/types.ts';

const NOW = '2026-11-05T04:00:00.000Z';
const draft = (changes: Partial<FieldDraft> = {}): FieldDraft => ({ quantity: '2', price: '1500', reason: '', zeroResult: 'unavailable', ...changes });

function importSameBooth(state: WorkbenchState): WorkbenchState {
  return commitDemoImport(state, JSON.stringify({
    format: 'stallrun.demo-import.v1', eventMapId: state.map.id, hallId: state.map.hallId,
    rows: ['order-A', 'order-B'].map(ref => ({ ref, boothCode: 'A-01a', itemName: '会场限定画集', quantityRequested: 1, maxUnitPriceJpy: 1700 })),
  }), state.revision, NOW);
}

function recordFirst(state: WorkbenchState, quantity = 1, unitPriceJpy = 1800): WorkbenchState {
  return applyCommand(state, { type: 'record_purchase', taskId: state.tasks[0].id, recordId: `record-${state.revision}`,
    quantity, unitPriceJpy, result: 'purchased', opId: `op-${state.revision}`, expectedVersion: state.revision, occurredAt: NOW }, DEMO_ACTORS.leader).state;
}

test('field view groups independent requests and imported references without merging their identities', () => {
  const state = importSameBooth(createDemoState());
  const original = structuredClone(state);
  const booths = buildFieldBooths(state, 'all', '');
  assert.equal(booths.length, state.map.units.length);
  const booth = booths.find(booth => booth.code === 'A-01a')!;
  assert.equal(booth.requests.length, 3);
  assert.equal(new Set(booth.requests.map(request => request.id)).size, 3);
  assert.equal(booth.tasks.length, 3);
  assert.equal(booth.quantity, 4);
  assert.equal(booth.recorded, 0);
  assert.deepEqual(booth.requests.map(request => request.importSource?.ref ?? null), [null, 'order-A', 'order-B']);
  assert.deepEqual(booths.find(booth => booth.code === 'B-03a')?.requests, []);
  assert.deepEqual(state, original);
});

test('pending and recorded booth filters retain every sibling demand and use the latest result', () => {
  const state = recordFirst(importSameBooth(createDemoState()));
  for (const filter of ['pending', 'recorded'] as const) {
    const booth = buildFieldBooths(state, filter, '').find(booth => booth.code === 'A-01a')!;
    assert.equal(booth.requests.length, 3);
    assert.equal(booth.recorded, 1);
    assert.equal(booth.quantity, 4);
  }
  assert.equal(buildFieldBooths(state, 'recorded', '').length, 1);
  assert.ok(buildFieldBooths(state, 'pending', '').every(booth => booth.requests.length > 0));
  const corrected = recordFirst(state, 3, 1600);
  assert.equal(findFieldRecords(corrected).get('request-1')?.quantity, 3);
  assert.equal(buildFieldBooths(corrected, 'recorded', '')[0].recorded, 1);
  const unordered = { ...corrected, records: [...corrected.records].reverse() };
  assert.equal(findFieldRecords(unordered).get('request-1')?.quantity, 3);
});

test('field search normalizes width but preserves case and kana and keeps full booth groups', () => {
  const state = importSameBooth(createDemoState());
  assert.deepEqual(buildFieldBooths(state, 'all', '  Ａ－０１ａ  ').map(booth => booth.code), ['A-01a']);
  assert.equal(buildFieldBooths(state, 'all', 'order-A')[0].requests.length, 3);
  assert.equal(buildFieldBooths(state, 'all', '会场限定')[0].requests.length, 3);
  assert.equal(buildFieldBooths(state, 'all', 'ｏｒｄｅｒ－Ａ')[0].requests.length, 3);
  assert.equal(buildFieldBooths(state, 'all', 'a-01a').length, 0);
  assert.equal(buildFieldBooths(state, 'all', 'ア-02').length, 0);
  assert.deepEqual(buildFieldBooths(state, 'all', 'あ-02').map(booth => booth.code), ['あ-02']);
  assert.deepEqual(buildFieldBooths(state, 'all', 'Ｂ－０３ａ').map(booth => booth.code), ['B-03a']);
  assert.equal(buildFieldBooths(state, 'pending', 'B-03a').length, 0);
  assert.equal(buildFieldBooths(state, 'all', ' \n\t ').length, state.map.units.length);
});

test('same booth codes in another map, hall or event never join the current booth', () => {
  const state = createDemoState();
  const base = state.requests[0];
  const foreign = [
    { ...base, id: 'foreign-map', eventMapId: 'another-map' },
    { ...base, id: 'foreign-hall', hallId: 'another-hall' },
    { ...base, id: 'foreign-event', eventId: 'another-event' },
    { ...base, id: 'unknown-code', boothCode: 'Z-99' },
  ];
  const scoped = { ...state, requests: [...state.requests, ...foreign], tasks: [
    ...state.tasks, ...foreign.map(request => ({ ...state.tasks[0], id: `task-${request.id}`, requestId: request.id })),
  ] };
  const booths = buildFieldBooths(scoped, 'all', '');
  assert.equal(booths.reduce((sum, booth) => sum + booth.requests.length, 0), state.requests.length);
  assert.equal(booths.reduce((sum, booth) => sum + booth.tasks.length, 0), state.tasks.length);
});

test('published diagonal booth clicks attach separate idempotent rehearsal requests and results to one snapshot', () => {
  const template = publishTemplate({ ...DEMO_TEMPLATE, cells: [{ id: 'split', prefix: 'A', number: 1, split: 'double',
    splitDirection: 'diagonal', splitReversed: true, geometry: { x: .1, y: .2, width: .6, height: .4 } }] },
    { versionId: 'published-v1', publishedAt: NOW });
  const map = createEventMapSnapshot(template, { id: 'published-east', eventId: 'event-first', createdAt: NOW });
  const other = createFieldRehearsal(createEventMapSnapshot(template, { id: 'published-second', eventId: 'event-second', createdAt: NOW }));
  const upper = hitTestBooth(map, { x: .55, y: .3 })!;
  const lower = hitTestBooth(map, { x: .25, y: .5 })!;
  assert.deepEqual([upper.code, lower.code], ['A-01a', 'A-01b']);
  let state = addFieldRehearsalRequest(createFieldRehearsal(map), upper.code, NOW);
  assert.equal(addFieldRehearsalRequest(state, upper.code, NOW), state);
  state = addFieldRehearsalRequest(state, lower.code, NOW);
  assert.deepEqual(state.requests.map(({ boothCode, eventMapId, hallId, eventId }) => [boothCode, eventMapId, hallId, eventId]),
    [['A-01a', map.id, map.hallId, map.eventId], ['A-01b', map.id, map.hallId, map.eventId]]);
  const taskId = state.tasks[0].id;
  const actor = { ...DEMO_ACTORS.runner, eventId: map.eventId };
  state = applyCommand(state, { type: 'claim_task', taskId, online: true, opId: 'claim', expectedVersion: state.revision }, actor).state;
  state = applyCommand(state, { type: 'record_purchase', taskId, recordId: 'purchase', quantity: 1, unitPriceJpy: 1800,
    result: 'partial', opId: 'buy', expectedVersion: state.revision, occurredAt: NOW }, actor).state;
  assert.deepEqual(buildFieldBooths(state, 'all', '').map(({ code, recorded }) => [code, recorded]), [['A-01a', 1], ['A-01b', 0]]);
  assert.ok(buildFieldBooths(other, 'all', '').every(booth => booth.requests.length === 0));
  assert.throws(() => addFieldRehearsalRequest(state, 'A-01', NOW), { code: 'IMPORT_BLOCKED' });
});

test('purchase drafts prefill the configured reference and preserve explicit unpriced and cancelled results', () => {
  const request = createDemoState().requests[0];
  assert.deepEqual(purchaseDraft(request), { quantity: '2', price: '1500', reason: '', zeroResult: 'unavailable' });
  assert.equal(purchaseDraft({ ...request, maxUnitPriceJpy: null }).price, '');
  assert.equal(purchaseDraft({ ...request, maxUnitPriceJpy: 0 }).price, '0');
  const unpriced = createPurchaseRecord(request, { id: 'unpriced', taskId: 'task-1', quantity: 2, unitPriceJpy: null,
    result: 'purchased', recordedBy: 'member-leader', recordedAt: NOW, revision: 1 });
  assert.equal(purchaseDraft(request, unpriced).price, '');
  const record = createPurchaseRecord(request, { id: 'cancelled', taskId: 'task-1', quantity: 0, unitPriceJpy: 1800,
    result: 'cancelled', reason: '现场取消', recordedBy: 'member-leader', recordedAt: NOW, revision: 1 });
  assert.deepEqual(purchaseDraft(request, record), { quantity: '0', price: '1800', reason: '现场取消', zeroResult: 'cancelled' });
});

test('blank prices save as unknown for positive or zero quantity and remain distinct from zero', () => {
  assert.deepEqual(parseFieldPurchase(draft({ price: '  ' }), 2), { quantity: 2, unitPriceJpy: null, result: 'purchased' });
  assert.deepEqual(parseFieldPurchase(draft({ quantity: '0', price: '' }), 2), { quantity: 0, unitPriceJpy: null, result: 'unavailable' });
  assert.deepEqual(parseFieldPurchase(draft({ quantity: '0', price: ' ', zeroResult: 'cancelled' }), 2), { quantity: 0, unitPriceJpy: null, result: 'cancelled' });
  assert.deepEqual(parseFieldPurchase(draft({ quantity: '0', price: '1800' }), 2), { quantity: 0, unitPriceJpy: 1800, result: 'unavailable' });
  assert.throws(() => parseFieldPurchase(draft({ quantity: '0', price: '-1' }), 2), /非负整数/);
  assert.deepEqual(parseFieldPurchase(draft({ price: '0' }), 2), { quantity: 2, unitPriceJpy: 0, result: 'purchased' });
});

test('field purchase parsing allows deviations and derives outcomes without requiring a reason', () => {
  assert.deepEqual(parseFieldPurchase(draft({ quantity: '1', price: '1800' }), 2), { quantity: 1, unitPriceJpy: 1800, result: 'partial' });
  assert.deepEqual(parseFieldPurchase(draft({ quantity: '3', price: '1800' }), 2), { quantity: 3, unitPriceJpy: 1800, result: 'purchased' });
  assert.deepEqual(parseFieldPurchase(draft({ quantity: ' ２ ', price: ' １８００ ', zeroResult: 'cancelled' }), 2), { quantity: 2, unitPriceJpy: 1800, result: 'purchased' });
});

test('field purchase parsing rejects missing, fractional, signed, exponent and unsafe numbers', () => {
  for (const quantity of ['', ' ', '-1', '1.5', '+1', '1e3', '0x10', 'NaN', 'Infinity', String(Number.MAX_SAFE_INTEGER + 1)]) {
    assert.throws(() => parseFieldPurchase(draft({ quantity }), 2), /数量/);
  }
  for (const price of ['1.5', '-1', '+1', '1e3', '0x10', String(Number.MAX_SAFE_INTEGER + 1)]) {
    assert.throws(() => parseFieldPurchase(draft({ price }), 2), /单价/);
  }
  assert.throws(() => parseFieldPurchase(draft({ quantity: '2', price: String(Number.MAX_SAFE_INTEGER) }), 2), /购买合计/);
  assert.deepEqual(parseFieldPurchase(draft({ quantity: '1', price: String(Number.MAX_SAFE_INTEGER) }), 2), {
    quantity: 1, unitPriceJpy: Number.MAX_SAFE_INTEGER, result: 'partial',
  });
  assert.throws(() => parseFieldPurchase(draft(), 0), /原始需求数量无效/);
});
