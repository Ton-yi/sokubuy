import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DEFAULT_COMPARISON_FILTERS, classifyComparison, comparisonCustomerKey, comparisonFilterOptions, comparisonFromFieldRow,
  comparisonFromLedgerLine, comparisonHallKey, comparisonHallLabel, comparisonScopeLabels, isComparisonFiltersClean,
  matchesComparisonDiff, matchesComparisonFilters, type ComparisonLike,
} from '../src/lib/comparison-filters.ts';
import { exceedsLongPressTolerance, LONG_PRESS_MOVE_TOLERANCE_PX, LONG_PRESS_TOGGLE_MS } from '../src/components/useLongPressToggle.ts';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';

const exact: ComparisonLike = {
  requestedQuantity: 2, referenceUnitPriceMinor: 500, maxUnitPriceMinor: 600, recorded: true,
  quantity: 2, unitPriceMinor: 500, amountMinor: '1000', resultStatus: 'purchased',
};

test('a recorded line that matches the plan is identical', () => {
  assert.deepEqual(classifyComparison(exact), { kind: 'identical', reasons: [] });
});

test('a line with nothing recorded is pending, not identical and not different', () => {
  const pending = classifyComparison({ ...exact, recorded: false, quantity: null, unitPriceMinor: null, amountMinor: null, resultStatus: null });
  assert.equal(pending.kind, 'pending');
  assert.equal(matchesComparisonDiff(pending.kind, 'diff-only'), false);
  assert.equal(matchesComparisonDiff(pending.kind, 'identical'), false);
  assert.equal(matchesComparisonDiff(pending.kind, 'all'), true);
});

test('quantity, price, price ceiling, status, proposal and amount overrides each make a line differ', () => {
  const reasons = (patch: Partial<ComparisonLike>) => classifyComparison({ ...exact, ...patch }).reasons;
  assert.deepEqual(reasons({ quantity: 1, amountMinor: 500 }), ['quantity']);
  assert.deepEqual(reasons({ unitPriceMinor: 550, amountMinor: 1100 }), ['price']);
  assert.deepEqual(reasons({ unitPriceMinor: 650, amountMinor: 1300, referenceUnitPriceMinor: 650 }), ['over-max']);
  assert.deepEqual(reasons({ resultStatus: 'partial', quantity: 2 }), ['status']);
  assert.deepEqual(reasons({ resultStatus: 'cancelled', quantity: 0, unitPriceMinor: null, amountMinor: 0 }), ['status', 'quantity']);
  assert.deepEqual(reasons({ hasProposal: true }), ['proposal']);
  assert.deepEqual(reasons({ amountMinor: '900' }), ['amount']);
  assert.deepEqual(reasons({ amountMinor: 1000 }), []);
});

test('unknown prices and amounts never count as a difference by themselves', () => {
  assert.equal(classifyComparison({ ...exact, referenceUnitPriceMinor: null }).kind, 'identical');
  assert.equal(classifyComparison({ ...exact, unitPriceMinor: null, amountMinor: null }).kind, 'identical');
  assert.equal(classifyComparison({ ...exact, maxUnitPriceMinor: null }).kind, 'identical');
  assert.equal(classifyComparison({ ...exact, amountMinor: 'not-a-number' }).kind, 'identical');
});

test('booth expenses and unallocated purchases always differ, even before any result exists', () => {
  assert.deepEqual(classifyComparison({ ...exact, recorded: false, boothExpense: true }).reasons, ['expense']);
  assert.deepEqual(classifyComparison({ ...exact, unallocated: true }).reasons, ['unallocated']);
});

test('receipt-allocated lines compare whole-product figures and ignore allocation rounding', () => {
  const allocated: ComparisonLike = { ...exact, allocated: true, unitPriceMinor: 333, amountMinor: 667, productRequestedQuantity: 3, productQuantity: 3,
    productReferenceUnitPriceMinor: 500, productActualUnitPriceMinor: 500 };
  assert.equal(classifyComparison(allocated).kind, 'identical');
  assert.deepEqual(classifyComparison({ ...allocated, productQuantity: 2 }).reasons, ['quantity']);
  assert.deepEqual(classifyComparison({ ...allocated, productActualUnitPriceMinor: 520 }).reasons, ['price']);
});

test('the field adapter reads the purchase state and the receipt product', () => {
  const row = { quantityRequested: 2, maxUnitPriceMinor: 600 };
  const purchase = { quantity: 2, unitPriceMinor: 500, amountMinor: 1000, resultStatus: 'purchased' };
  assert.equal(classifyComparison(comparisonFromFieldRow(row, 500, { purchase })).kind, 'identical');
  assert.equal(classifyComparison(comparisonFromFieldRow(row, 500, { purchase: null })).kind, 'pending');
  assert.equal(classifyComparison(comparisonFromFieldRow(row, 500, undefined)).kind, 'pending');
  assert.equal(classifyComparison(comparisonFromFieldRow(row, 450, { purchase })).kind, 'diff');
  const receipt = comparisonFromFieldRow(row, 500, { purchase, boothPurchase: {} }, { requestedQuantity: 4, quantity: 3 });
  assert.deepEqual(classifyComparison(receipt).reasons, ['quantity']);
});

test('the ledger adapter covers expenses, unallocated lines, proposals and pending lines', () => {
  const base = {
    quantityRequested: 2, referencePriceMinor: 500, quantity: 2, unitPriceMinor: 500, actualMinor: '1000', resultStatus: 'purchased', proposal: null,
  };
  assert.equal(classifyComparison(comparisonFromLedgerLine(base)).kind, 'identical');
  assert.equal(classifyComparison(comparisonFromLedgerLine({ ...base, boothExpenseId: 'e' })).kind, 'diff');
  assert.equal(classifyComparison(comparisonFromLedgerLine({ ...base, unallocatedItemId: 'u' })).kind, 'diff');
  assert.equal(classifyComparison(comparisonFromLedgerLine({ ...base, proposal: { quantity: 1 } })).kind, 'diff');
  assert.equal(classifyComparison(comparisonFromLedgerLine({ ...base, quantity: null, unitPriceMinor: null, actualMinor: null, resultStatus: null })).kind, 'pending');
  assert.equal(classifyComparison(comparisonFromLedgerLine({ ...base, unitPriceMinor: 700, actualMinor: '1400' }, 600)).reasons.includes('over-max'), true);
});

test('customer, hall and difference filters combine with AND', () => {
  const subject = { customerName: ' Aki ', venueName: 'Big Sight', hallName: 'East', kind: 'diff' as const };
  assert.equal(matchesComparisonFilters(subject, DEFAULT_COMPARISON_FILTERS), true);
  assert.equal(matchesComparisonFilters(subject, { ...DEFAULT_COMPARISON_FILTERS, customer: comparisonCustomerKey('Aki') }), true);
  assert.equal(matchesComparisonFilters(subject, { ...DEFAULT_COMPARISON_FILTERS, customer: comparisonCustomerKey('Bea') }), false);
  assert.equal(matchesComparisonFilters(subject, { ...DEFAULT_COMPARISON_FILTERS, hall: comparisonHallKey('Big Sight', 'East') }), true);
  assert.equal(matchesComparisonFilters(subject, { ...DEFAULT_COMPARISON_FILTERS, hall: comparisonHallKey('Big Sight', 'West') }), false);
  assert.equal(matchesComparisonFilters(subject, { ...DEFAULT_COMPARISON_FILTERS, diff: 'diff-only' }), true);
  assert.equal(matchesComparisonFilters(subject, { customer: comparisonCustomerKey('Aki'), hall: 'all', diff: 'identical' }), false);
  assert.equal(matchesComparisonFilters({ ...subject, customerName: null }, { ...DEFAULT_COMPARISON_FILTERS, customer: comparisonCustomerKey('') }), true);
  assert.equal(matchesComparisonFilters({ ...subject, customerName: '   ' }, { ...DEFAULT_COMPARISON_FILTERS, customer: comparisonCustomerKey(null) }), true);
});

test('a customer literally named all cannot collide with the all filter', () => {
  assert.notEqual(comparisonCustomerKey('all'), 'all');
  assert.equal(isComparisonFiltersClean({ ...DEFAULT_COMPARISON_FILTERS, customer: comparisonCustomerKey('all') }), false);
});

test('filter options are unique, sorted, and keep a selected value that has no rows', () => {
  const options = comparisonFilterOptions([
    { customerName: 'Bea', venueName: 'V', hallName: 'H2' }, { customerName: 'Aki', venueName: 'V', hallName: 'H10' },
    { customerName: 'Bea', venueName: 'V', hallName: 'H2' }, { customerName: null, venueName: null, hallName: null },
  ], { customer: comparisonCustomerKey('Zed'), hall: 'all' });
  assert.deepEqual(options.customers.map(item => item.label).sort(), ['Aki', 'Bea', 'Zed', '未指定客户'].sort());
  assert.deepEqual(options.halls.map(item => item.label).sort(), ['V · H2', 'V · H10', '未定位展厅'].sort());
  const latin = options.halls.map(item => item.label).filter(label => label.startsWith('V'));
  assert.deepEqual(latin, ['V · H2', 'V · H10']);
  assert.equal(comparisonHallLabel('not json'), 'not json');
});

test('scope labels list only active filters in a stable order', () => {
  assert.deepEqual(comparisonScopeLabels(DEFAULT_COMPARISON_FILTERS), []);
  const labels = comparisonScopeLabels({ customer: comparisonCustomerKey('Aki'), hall: comparisonHallKey('V', 'H1'), diff: 'diff-only' },
    { search: ' pin ', purchase: '已买' });
  assert.deepEqual(labels.map(item => item.key), ['customer', 'hall', 'diff', 'purchase', 'search']);
  assert.deepEqual(labels.map(item => item.label), ['客户：Aki', '展厅：V · H1', '仅有差异', '已买', '搜索：pin']);
});

test('long press tolerance matches the comparison gesture spec', () => {
  assert.equal(LONG_PRESS_TOGGLE_MS, 420);
  assert.equal(LONG_PRESS_MOVE_TOLERANCE_PX, 8);
  assert.equal(exceedsLongPressTolerance(0, 0), false);
  assert.equal(exceedsLongPressTolerance(8, -8), false);
  assert.equal(exceedsLongPressTolerance(9, 0), true);
  assert.equal(exceedsLongPressTolerance(0, -15), true);
  assert.equal(exceedsLongPressTolerance(0, 9), true);
});

test('the comparison layout toggle preference defaults on and survives parsing', () => {
  assert.equal(defaultFieldPreferences().showComparisonLayoutToggle, true);
  assert.equal(parseFieldPreferences({}).showComparisonLayoutToggle, true);
  assert.equal(parseFieldPreferences({ showComparisonLayoutToggle: false }).showComparisonLayoutToggle, false);
  assert.equal(parseFieldPreferences({ showComparisonLayoutToggle: 'no' }).showComparisonLayoutToggle, true);
  assert.equal(parseFieldPreferences({}, 1).showComparisonLayoutToggle, true);
  const stored = parseFieldPreferences({ showComparisonLayoutToggle: false });
  assert.equal(parseFieldPreferences(JSON.parse(JSON.stringify(stored))).showComparisonLayoutToggle, false);
});
test('a receipt line is held to the ceiling by the shared product price, not its prorated unit price', () => {
  const receipt: ComparisonLike = { ...exact, allocated: true, maxUnitPriceMinor: 600, unitPriceMinor: 333, amountMinor: 667,
    productRequestedQuantity: 3, productQuantity: 3, productReferenceUnitPriceMinor: 700, productActualUnitPriceMinor: 700 };
  assert.deepEqual(classifyComparison(receipt).reasons, ['over-max']);
  assert.equal(classifyComparison({ ...receipt, productActualUnitPriceMinor: 600, productReferenceUnitPriceMinor: 600 }).kind, 'identical');
  assert.equal(classifyComparison({ ...receipt, productActualUnitPriceMinor: null, productReferenceUnitPriceMinor: null }).kind, 'identical');
});

test('known receipt-level shortage, price delta and ceiling breach classify as diff before customer allocation', () => {
  const unallocatedLedger = comparisonFromLedgerLine({
    quantityRequested: 2, referencePriceMinor: 500, quantity: null, unitPriceMinor: null, actualMinor: null, resultStatus: null, proposal: null,
    boothPricing: { productQuantity: 2, productRequestedQuantity: 4, referenceUnitPriceMinor: 500, actualUnitPriceMinor: 500 },
  }, 600);
  assert.deepEqual(classifyComparison(unallocatedLedger), { kind: 'diff', reasons: ['quantity'] });

  const unallocatedField = comparisonFromFieldRow(
    { quantityRequested: 2, maxUnitPriceMinor: 600 }, 500, { purchase: null, boothPurchase: {} },
    { requestedQuantity: 4, quantity: 4, referenceUnitPriceMinor: 500, actualUnitPriceMinor: 650 },
  );
  assert.deepEqual(classifyComparison(unallocatedField), { kind: 'diff', reasons: ['price', 'over-max'] });

  const matchingUnallocated = comparisonFromFieldRow(
    { quantityRequested: 2, maxUnitPriceMinor: 600 }, 500, { purchase: null, boothPurchase: {} },
    { requestedQuantity: 4, quantity: 4, referenceUnitPriceMinor: 500, actualUnitPriceMinor: 500 },
  );
  assert.equal(classifyComparison(matchingUnallocated).kind, 'pending');
});

test('bottom navigation CSS disables native text selection and touch callouts during long-press', () => {
  const liveCss = readFileSync(new URL('../src/components/live-field-page.css', import.meta.url), 'utf8');
  const filterCss = readFileSync(new URL('../src/components/field-todo-filter.css', import.meta.url), 'utf8');
  const fieldCss = readFileSync(new URL('../src/components/field-page.css', import.meta.url), 'utf8');
  assert.match(liveCss, /\.live-field-page\s+\.live-field-nav\s*\{[^}]*user-select:\s*none;[^}]*-webkit-user-select:\s*none;[^}]*-webkit-touch-callout:\s*none;/);
  assert.match(liveCss, /\.live-field-page\s+\.live-field-nav\s+\*\s*\{[^}]*user-select:\s*none;[^}]*-webkit-user-select:\s*none;[^}]*-webkit-touch-callout:\s*none;/);
  assert.match(filterCss, /\.live-field-task-nav\s*\{[^}]*user-select:\s*none;[^}]*-webkit-user-select:\s*none;[^}]*-webkit-touch-callout:\s*none;/);
  assert.match(fieldCss, /\.field-bottom-nav\s*\{[^}]*user-select:\s*none;[^}]*-webkit-user-select:\s*none;[^}]*-webkit-touch-callout:\s*none;/);
});
