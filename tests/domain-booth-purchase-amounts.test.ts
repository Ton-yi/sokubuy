import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boothPurchaseProductAmounts, pricedBoothPayment } from '../src/lib/field-booth-purchase.ts';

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

test('a million purchased copies contribute their full line price and exact share of a manual payment', () => {
  const items = [{ key: 'book', quantity: 1_000_000, actualUnitPriceMinor: 500 },
    { key: 'card', quantity: 3, actualUnitPriceMinor: 500 }];
  const automatic = pricedBoothPayment(items, 'products', null);
  assert.deepEqual(automatic.products.map(item => item.amountMinor), [500_000_000, 1500]);
  assert.equal(automatic.amountMinor, 500_001_500);
  const manual = pricedBoothPayment(items, 'manual', 1_000_004);
  assert.deepEqual(manual.products.map(item => item.amountMinor), [1_000_000, 4]);
  assert.equal(manual.amountMinor, 1_000_004);
});

test('observed item unit prices survive a manually overridden total and zero or unknown units', () => {
  const items = [{ key: 'book', quantity: 2, actualUnitPriceMinor: 600 }, { key: 'card', quantity: 1, actualUnitPriceMinor: 200 }];
  const manual = pricedBoothPayment(items, 'manual', 701);
  assert.deepEqual(manual.products.map(item => item.actualUnitPriceMinor), [600, 200]);
  assert.deepEqual(manual.products.map(item => item.amountMinor), [600, 101]);
  assert.equal(manual.amountMinor, 701);
  assert.equal(pricedBoothPayment(items, 'products', null).amountMinor, 1400);
  assert.deepEqual(pricedBoothPayment(items, 'manual', null).products.map(item => item.amountMinor), [null, null]);
  assert.deepEqual(pricedBoothPayment([{ key: 'out', quantity: 0, actualUnitPriceMinor: null }], 'manual', 123), {
    amountMinor: 123, products: [{ key: 'out', quantity: 0, actualUnitPriceMinor: null, amountMinor: 0 }],
  });
});
