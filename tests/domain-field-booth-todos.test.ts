import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import { fieldBoothTodoKey, groupFieldBoothTodos, summarizeFieldBoothTodos } from '../src/lib/field-booth-todos.ts';

function demand(taskId: string, partial: Partial<CloudDemandTask> = {}): CloudDemandTask {
  return {
    taskId, requestId: 'request-' + taskId, eventMapId: 'map-a', eventBoothId: 'booth-a',
    eventDay: '2026-11-17', boothCode: 'A-08', venueName: '会场', hallName: '东展厅', customerRef: taskId,
    customerName: '客户 ' + taskId, itemName: '场刊', quantityRequested: 1, unitLabel: '件',
    maxUnitPriceMinor: null, referenceUnitPriceMinor: 500, priority: 'normal',
    note: null, boothCustomerNote: null, boothURL: null, executionStatus: 'assigned', resultStatus: 'not_recorded', ...partial,
  };
}

test('uses the shared booth identity across customers and preserves independent booths, dates and merged halves', () => {
  const first = demand('first');
  const next = demand('next', { boothName: '月刊小组', quantityRequested: 3 });
  const otherHall = demand('otherHall', { eventMapId: 'map-b', eventBoothId: 'booth-b', hallName: '西展厅', boothName: '月刊小组' });
  const otherDay = demand('otherDay', { eventDay: '2026-11-18' });
  const joined = demand('joined', { eventBoothId: 'joined-ab', boothCode: 'A-08ab', joinedBoothIds: ['booth-a', 'booth-2'] });
  const joinedNext = demand('joinedNext', { eventBoothId: 'joined-ab', boothCode: 'A-08ab', joinedBoothIds: ['booth-a', 'booth-2'] });
  const groups = groupFieldBoothTodos([first, otherHall, next, otherDay, joined, joinedNext]);

  assert.deepEqual(groups.map(({ rows }) => rows.map(row => row.taskId)), [
    ['first', 'next'], ['otherHall'], ['otherDay'], ['joined', 'joinedNext'],
  ]);
  assert.equal(groups[0].task.boothName, '月刊小组');
  assert.equal(groups[0].summary.totalMinor, 2000);
  assert.deepEqual(groups.map(({ id, rows }) => rows.every(row => fieldBoothTodoKey(row) === id)), [true, true, true, true]);
});

test('groups versioned unmapped identities and uses map or complete hall scope for older rows without a booth ID', () => {
  const unknown = { eventBoothId: '', eventMapId: '', boothIsMapped: false };
  const noMap = demand('noMap', { ...unknown, eventBoothId: 'unmapped-day-hall-code' });
  const noMapNext = demand('noMapNext', { ...unknown, eventBoothId: 'unmapped-day-hall-code' });
  const legacy = demand('legacy', { ...unknown, eventDay: null, day: 1, boothCode: ' Ａ－０８ ' });
  const same = demand('same', { ...unknown, eventDay: null, day: 1, boothCode: 'A-08' });
  const otherVenue = demand('otherVenue', { ...unknown, eventDay: null, day: 1, venueName: '另一会场' });
  const anotherDay = demand('anotherDay', { ...unknown, eventDay: null, day: 2 });
  const ambiguous = demand('ambiguous', { ...unknown, hallName: '' });
  const ambiguousNext = demand('ambiguousNext', { ...unknown, hallName: '' });
  const oldMap = demand('oldMap', { ...unknown, eventMapId: 'legacy-map' });
  const oldMapNext = demand('oldMapNext', { ...unknown, eventMapId: 'legacy-map' });
  const anotherMap = demand('anotherMap', { ...unknown, eventMapId: 'another-map' });
  const groups = groupFieldBoothTodos([noMap, noMapNext, legacy, same, otherVenue, anotherDay,
    ambiguous, ambiguousNext, oldMap, oldMapNext, anotherMap]);

  assert.deepEqual(groups.map(({ rows }) => rows.map(row => row.taskId)), [
    ['noMap', 'noMapNext'], ['legacy', 'same'], ['otherVenue'], ['anotherDay'], ['ambiguous'], ['ambiguousNext'],
    ['oldMap', 'oldMapNext'], ['anotherMap'],
  ]);
});

test('consolidates identical products and prices and exposes an explicitly partial subtotal', () => {
  const rows = [
    demand('book1', { quantityRequested: 2 }), demand('book2', { quantityRequested: 3 }),
    demand('different-price', { referenceUnitPriceMinor: 600 }), demand('set', { unitLabel: '套' }),
    demand('unknown', { referenceUnitPriceMinor: null, maxUnitPriceMinor: 700 }),
    demand('no-reference', { itemName: '卡片', referenceUnitPriceMinor: undefined, customerDemandId: 'current-demand', maxUnitPriceMinor: 700 }),
    demand('legacy-price', { itemName: '贴纸', referenceUnitPriceMinor: undefined, maxUnitPriceMinor: 350 }),
    demand('free', { itemName: '赠品', referenceUnitPriceMinor: 0 }),
  ];
  const summary = summarizeFieldBoothTodos(rows);
  assert.deepEqual(summary, {
    products: [
      { name: '场刊', unitPriceMinor: 500, quantity: 5 }, { name: '场刊', unitPriceMinor: 600, quantity: 1 },
      { name: '场刊', unitPriceMinor: 500, quantity: 1 }, { name: '场刊', unitPriceMinor: null, quantity: 1 },
      { name: '卡片', unitPriceMinor: null, quantity: 1 }, { name: '贴纸', unitPriceMinor: 350, quantity: 1 },
      { name: '赠品', unitPriceMinor: 0, quantity: 1 },
    ],
    quantity: 11,
    pricedSubtotalMinor: 3950,
    totalMinor: null,
    unpricedCount: 2,
  });
  assert.equal(summarizeFieldBoothTodos([rows[7]]).totalMinor, 0);
  assert.equal(summarizeFieldBoothTodos([rows[4]]).pricedSubtotalMinor, null);
  assert.equal(summarizeFieldBoothTodos(rows.slice(0, 2)).totalMinor, 2500);
});

test('keeps precise per-product quantities and omits an unsafe aggregate', () => {
  const over = summarizeFieldBoothTodos([
    demand('first', { quantityRequested: Number.MAX_SAFE_INTEGER, referenceUnitPriceMinor: 1 }),
    demand('second', { quantityRequested: 1, referenceUnitPriceMinor: 1 }),
  ]);
  assert.equal(over.quantity, null);
  assert.equal(over.totalMinor, null);
  assert.equal(over.pricedSubtotalMinor, null);
  assert.deepEqual(over.products.map(product => product.quantity), [Number.MAX_SAFE_INTEGER, 1]);
});
