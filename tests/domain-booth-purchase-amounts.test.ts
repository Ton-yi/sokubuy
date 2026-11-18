import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boothPurchaseProductAmounts } from '../src/lib/field-booth-purchase.ts';

test('actual booth totals retain the last yen when estimates and quantities do not divide the spend', () => {
  const products = [{ quantity: 2, unitPriceMinor: 200 }, { quantity: 3, unitPriceMinor: 100 }];
  assert.deepEqual(boothPurchaseProductAmounts(products, 701), [400, 301]);
  assert.deepEqual(boothPurchaseProductAmounts(products, 0), [0, 0]);
  const limit = Number.MAX_SAFE_INTEGER;
  const amounts = boothPurchaseProductAmounts(products, limit);
  assert.equal(amounts.reduce<number>((sum, amount) => sum + (amount ?? 0), 0), limit);
});

test('unknown prices preserve known subtotals and distribute an explicit total by purchased quantity', () => {
  const products = [{ quantity: 0, unitPriceMinor: null }, { quantity: 1, unitPriceMinor: 0 }, { quantity: 3, unitPriceMinor: null }];
  assert.deepEqual(boothPurchaseProductAmounts(products, null), [0, 0, null]);
  assert.deepEqual(boothPurchaseProductAmounts(products, 101), [0, 25, 76]);
});
