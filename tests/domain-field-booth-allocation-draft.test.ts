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

test('scarce products start unassigned and totals must match each product independently', () => {
  const draft = initialBoothAllocation(allocation);
  assert.deepEqual(draft, { 'A-book': '0', 'B-book': '0', 'A-badge': '0', 'B-badge': '0' });
  const invalid = checkBoothAllocation(allocation, { ...draft, 'A-book': '1', 'B-badge': '2' });
  assert.equal(invalid.complete, false);
  assert.deepEqual(invalid.products.map(p => p.remaining), [1, -1]);
  const valid = checkBoothAllocation(allocation, { ...draft, 'B-book': '２', 'A-badge': '1' });
  assert.equal(valid.complete, true);
  assert.deepEqual(valid.quantities, { 'A-book': 0, 'B-book': 2, 'A-badge': 1, 'B-badge': 0 });
});

test('per-customer limits and nonnegative integers are required before submission', () => {
  const draft = initialBoothAllocation(allocation);
  for (const value of ['', '-1', '1.5', '1e0', '2', '10000000000000000000']) {
    const result = checkBoothAllocation(allocation, { ...draft, 'A-book': value, 'A-badge': '1' });
    assert.equal(result.complete, false);
    assert.equal(result.products[0].invalidTasks.has('A-book'), true, value);
    assert.equal('A-book' in result.quantities, false);
  }
});
