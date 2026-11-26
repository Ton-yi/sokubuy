import assert from 'node:assert/strict';
import test from 'node:test';
import { checkBoothAllocation, initialBoothAllocation } from '../src/lib/field-booth-allocation-draft.ts';
import type { BoothPurchaseAllocation } from '../src/lib/field-booth-purchase.ts';

const allocation: BoothPurchaseAllocation = {
  id: 'receipt', revision: '1', boothCode: 'A01', eventDay: null, note: '', amountMinor: null,
  products: [
    { key: 'book', name: '新刊', quantity: 2, unitLabel: '本', amountMinor: null, requests: [
      { taskId: 'A-book', customerName: 'A', requested: 1 }, { taskId: 'B-book', customerName: 'B', requested: 2 },
    ] },
    { key: 'badge', name: '徽章', quantity: 1, unitLabel: '枚', amountMinor: null, requests: [
      { taskId: 'A-badge', customerName: 'A', requested: 1 }, { taskId: 'B-badge', customerName: 'B', requested: 2 },
    ] },
  ],
};

test('shortages balance per product and may all go to the unallocated ledger', () => {
  const draft = initialBoothAllocation(allocation);
  assert.deepEqual(draft, {
    tasks: { 'A-book': '0', 'B-book': '0', 'A-badge': '0', 'B-badge': '0' },
    unallocated: { book: '0', badge: '0' },
  });
  const crossProduct = checkBoothAllocation(allocation, {
    tasks: { ...draft.tasks, 'A-book': '1', 'A-badge': '1', 'B-badge': '1' }, unallocated: draft.unallocated,
  });
  assert.equal(crossProduct.complete, false);
  assert.deepEqual(crossProduct.products.map(p => p.remaining), [1, -1]);
  const valid = checkBoothAllocation(allocation, {
    tasks: { ...draft.tasks, 'A-book': '２' }, unallocated: { book: '0', badge: '1' },
  });
  assert.equal(valid.complete, true);
  assert.deepEqual(valid.quantities, { 'A-book': 2, 'B-book': 0, 'A-badge': 0, 'B-badge': 0 });
  assert.deepEqual(valid.unallocated, { book: 0, badge: 1 });
});

test('excess starts with each request fulfilled and can be reassigned to any customer', () => {
  const pooled = { ...allocation, products: [{ ...allocation.products[0], quantity: 1_000_000 }] };
  const draft = initialBoothAllocation(pooled);
  assert.deepEqual(draft, { tasks: { 'A-book': '1', 'B-book': '2' }, unallocated: { book: '999997' } });
  assert.equal(checkBoothAllocation(pooled, draft).complete, true);
  const assigned = checkBoothAllocation(pooled, { tasks: { 'A-book': '1000000', 'B-book': '0' }, unallocated: { book: '0' } });
  assert.equal(assigned.complete, true);
  assert.equal(assigned.quantities['A-book'], 1_000_000);
  assert.equal(checkBoothAllocation(pooled, { tasks: { 'A-book': '0', 'B-book': '0' }, unallocated: { book: '1000000' } }).complete, true);
});

test('single requests, exact demand and products without customers start balanced', () => {
  const [book] = allocation.products;
  const mixed = { ...allocation, products: [
    { ...book, quantity: 1, requests: [book.requests[1]] },
    { ...allocation.products[1], quantity: 3 },
    { ...book, key: 'extra', quantity: 5, requests: [] },
  ] };
  const draft = initialBoothAllocation(mixed);
  assert.deepEqual(draft, {
    tasks: { 'B-book': '1', 'A-badge': '1', 'B-badge': '2' },
    unallocated: { book: '0', badge: '0', extra: '5' },
  });
  assert.equal(checkBoothAllocation(mixed, draft).complete, true);
});

test('a malformed or excessive quantity invalidates either input independently of the sum', () => {
  const [book] = allocation.products;
  const pooled = { ...allocation, products: [book] };
  const draft = initialBoothAllocation(pooled);
  for (const value of ['', '-1', '1.5', '1e0', '3', '1000001', '10000000000000000000']) {
    const invalidTask = checkBoothAllocation(pooled, {
      tasks: { ...draft.tasks, 'A-book': value }, unallocated: { book: '2' },
    });
    assert.equal(invalidTask.complete, false);
    assert.equal(invalidTask.products[0].invalidTasks.has('A-book'), true, value);
    assert.equal('A-book' in invalidTask.quantities, false);
    const invalidRemainder = checkBoothAllocation(pooled, {
      tasks: { ...draft.tasks, 'B-book': '2' }, unallocated: { book: value },
    });
    assert.equal(invalidRemainder.complete, false);
    assert.equal(invalidRemainder.products[0].invalidUnallocated, true, value);
    assert.equal('book' in invalidRemainder.unallocated, false);
  }
});
