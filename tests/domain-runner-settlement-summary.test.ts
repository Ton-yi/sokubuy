import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { CloudDemandTask } from '../src/lib/cloud-demand.ts';
import type { BoothPurchaseSummary } from '../src/lib/field-booth-purchase.ts';
import type { FieldTaskState, FieldOperationsSnapshot } from '../src/lib/field-operations.ts';
import { ledgerMoney, ledgerTotal, type LedgerBoothPricing, type ReconciliationLine } from '../src/lib/field-reconciliation.ts';
import {
  buildRunnerSettlementCsv, downloadRunnerSettlementCsv, formatRunnerSettlementText,
  summarizeFieldDayByRunner, summarizeReconciliationByRunner, type FieldRunnerQuickReport,
} from '../src/lib/reconciliation-runner-summary.ts';

const day = '2026-12-30', nextDay = '2026-12-31';
const options = { eventName: 'Comiket 109', scopeLabel: 'Day 1' };
const noBuyer = { buyerId: null, buyerName: null };
const unknownKey = '__unknown_buyer__';

function line(overrides: Partial<ReconciliationLine> = {}): ReconciliationLine {
  return {
    requestId: 'req', taskId: 'task', boothId: 'booth', boothCode: 'A1', boothName: 'Circle',
    eventDay: day, dayNumber: 1, venueName: 'Big Sight', hallName: 'East 1', itemName: 'Book', unitLabel: '本',
    quantityRequested: 1, referencePriceMinor: 500, plannedMinor: '500', correctionMinor: '0', actualMinor: '500',
    quantity: 1, unitPriceMinor: 500, resultStatus: 'purchased', note: null,
    customerName: 'Customer', customerRef: 'c', customerSource: null, purchaseId: 'p',
    buyerId: 'a', buyerName: 'Alice', boughtAt: day + 'T10:00:00Z', recorderId: null, recorderName: null,
    reconciledAt: null, reviewRevision: null, proposal: null, ...overrides,
  };
}

function unrecorded(overrides: Partial<ReconciliationLine> = {}) {
  return line({ ...noBuyer, purchaseId: null, actualMinor: null, quantity: null, resultStatus: null, ...overrides });
}

function pending(pricing: Partial<LedgerBoothPricing> = {}, fields: Partial<ReconciliationLine> = {}) {
  return unrecorded({ boothPricing: {
    receiptId: 'receipt', productKey: 'book', pendingRequestCount: 2, amountSource: 'products',
    referenceUnitPriceMinor: 500, productQuantity: 3, productAmountMinor: 1501, receiptAmountMinor: 9000,
    pendingAllocation: true, ...pricing,
  }, ...fields });
}

function proposal(resultStatus: NonNullable<ReconciliationLine['resultStatus']>, quantity: number) {
  return { resultStatus, quantity, unitPriceMinor: 100, amountMinor: '9999', note: 'fix', actorName: 'Reviewer', proposedAt: day };
}

// Compare against the production ledger and independently check every level of the returned tree.
function checked(lines: readonly ReconciliationLine[]) {
  const report = summarizeReconciliationByRunner(lines);
  const expected = ledgerTotal(lines, 'actualMinor');
  const { runners, unrecordedLineCount } = report;
  assert.equal(report.totalActualMinor, expected.amount);
  assert.equal(report.totalActualMinorKnown, expected.amount ?? 0n);
  assert.equal(runners.reduce((sum, r) => sum + r.actualMinorKnown, 0n), expected.amount ?? 0n);
  assert.equal(report.totalUnknownCount + unrecordedLineCount, expected.unknown);
  assert.equal(report.totalUnknownCount, runners.reduce((sum, r) => sum + r.unknownCount, 0));
  assert.equal(report.totalBoothCount, runners.reduce((sum, r) => sum + r.boothCount, 0));
  assert.equal(report.totalActualQuantity, runners.reduce((sum, r) => sum + r.totalActualQuantity, 0));
  const booths = runners.flatMap(r => r.booths);
  assert.equal(booths.reduce((n, b) => n + b.lineCount, unrecordedLineCount), lines.length);
  for (const r of runners) {
    assert.equal(r.boothCount, r.booths.length);
    assert.equal(new Set(r.booths.map(b => b.key)).size, r.boothCount);
    assert.equal(r.fullBoothCount + r.partialBoothCount + r.unavailableBoothCount + r.expenseOnlyBoothCount, r.boothCount);
    assert.equal(r.fullBoothCount, r.booths.filter(b => b.outcome === 'purchased').length);
    assert.equal(r.partialBoothCount, r.booths.filter(b => b.outcome === 'mixed' || b.outcome === 'partial').length);
    assert.equal(r.unavailableBoothCount, r.booths.filter(b => b.outcome === 'unavailable').length);
    assert.equal(r.expenseOnlyBoothCount, r.booths.filter(b => b.outcome === 'expense').length);
    assert.equal(r.totalActualQuantity, r.booths.reduce((n, b) => n + b.actualQuantity, 0));
    assert.equal(r.unknownCount, r.booths.reduce((n, b) => n + b.unknownCount, 0));
    assert.equal(r.actualMinorKnown, r.booths.reduce((n, b) => n + (b.actualMinor ?? 0n), 0n));
    assert.equal(r.actualMinor, r.booths.some(b => b.actualMinor !== null) ? r.actualMinorKnown : null);
    for (const b of r.booths) {
      assert.equal(b.key, JSON.stringify([b.eventDay, b.venueName, b.hallName, b.boothCode]));
      if (!b.unknownCount) assert.notEqual(b.actualMinor, null);
    }
  }
  return report;
}

test('empty, entirely unrecorded and entirely unknown prices have distinct totals', () => {
  assert.deepEqual(checked([]), {
    runners: [], totalActualMinor: 0n, totalActualMinorKnown: 0n, totalUnknownCount: 0,
    unrecordedLineCount: 0, totalBoothCount: 0, totalActualQuantity: 0,
  });
  const empty = checked([unrecorded(), unrecorded({ buyerId: ' ', buyerName: '\t', quantity: 12 })]);
  assert.equal(empty.unrecordedLineCount, 2);
  assert.equal(empty.totalActualMinor, null);
  assert.deepEqual(empty.runners, []);
  const unpaid = checked([unrecorded({ buyerName: ' Alice ' }), unrecorded({ resultStatus: 'partial' }),
    unrecorded({ purchaseId: 'p' }), unrecorded({ buyerId: 'a' }), unrecorded()]);
  assert.deepEqual([unpaid.totalActualMinor, unpaid.totalUnknownCount, unpaid.unrecordedLineCount], [null, 4, 1]);
  for (const runner of unpaid.runners) {
    assert.equal(runner.actualMinor, null);
    assert.equal(runner.booths[0].actualMinor, null);
  }
});

test('a known zero remains known alongside pending prices and unrecorded requests', () => {
  const r = checked([line({ actualMinor: '0', quantity: 0, resultStatus: 'unavailable' }),
    line({ actualMinor: null, quantity: 0, resultStatus: 'cancelled' }), unrecorded()]);
  const [runner] = r.runners;
  assert.deepEqual([r.totalActualMinor, runner.actualMinor, runner.booths[0].actualMinor], [0n, 0n, 0n]);
  assert.equal(runner.booths[0].outcome, 'unavailable');
  assert.equal(runner.unknownCount, 1);
});

test('multi-runner purchases use proposed outcome and quantity but the ledger amount, and mix product outcomes', () => {
  const bob = { buyerId: 'b', buyerName: 'Bob' };
  const report = checked([
    line(), line({ quantity: 0, actualMinor: '0', resultStatus: 'cancelled', customerName: 'Customer 2' }),
    line({ boothCode: 'A2', proposal: proposal('partial', 3), actualMinor: '301' }),
    line({ boothCode: 'A3', resultStatus: 'partial', proposal: proposal('purchased', 2) }),
    line({ boothCode: 'A4', resultStatus: 'purchased', proposal: proposal('cancelled', 0), actualMinor: '0' }),
    line({ ...bob, quantity: 0, resultStatus: 'unavailable', actualMinor: '0' }),
    line({ ...bob, boothCode: 'B1', resultStatus: null, quantity: 2, actualMinor: '600' }),
    line({ ...bob, boothCode: 'B1', resultStatus: 'partial', actualMinor: '20' }),
    line({ ...bob, boothCode: 'B2', resultStatus: null, quantity: null, actualMinor: null }),
  ]);
  const [a, b] = report.runners;
  assert.deepEqual([a.runnerKey, a.actualMinor, a.totalActualQuantity], ['a', 1301n, 6]);
  assert.deepEqual(a.booths.map(x => x.outcome), ['mixed', 'partial', 'purchased', 'unavailable']);
  assert.deepEqual([a.fullBoothCount, a.partialBoothCount, a.unavailableBoothCount], [1, 2, 1]);
  assert.deepEqual([b.runnerKey, b.actualMinor, b.totalActualQuantity], ['b', 620n, 3]);
  assert.deepEqual(b.booths.map(x => x.outcome), ['unavailable', 'mixed', 'unavailable']);
  assert.deepEqual([report.totalBoothCount, report.totalActualQuantity], [7, 9]);
});

test('pending groups charge the first identified buyer once and retain interleaved metadata in input order', () => {
  const report = checked([
    pending({}, { requestId: 'first', taskId: null, boothName: ' ', itemName: ' Book ', note: ' copy ', boughtAt: null }),
    line({ buyerId: 'a', buyerName: null, itemName: ' Pin ', note: 'copy', boothName: ' Circle A ', taskId: 'middle' }),
    pending({ productAmountMinor: 99 }, { buyerId: ' a ', buyerName: ' Alice ', customerName: 'Second',
      actualMinor: '7777', itemName: 'Card', note: ' call ', boughtAt: day + 'T09:15:00Z' }),
    line({ itemName: 'Book', note: ' ', boughtAt: '', resultStatus: 'purchased', actualMinor: '0', quantity: 0 }),
  ]);
  assert.equal(report.runners.length, 1);
  const [r] = report.runners;
  assert.deepEqual([r.buyerId, r.buyerName, r.boothCount, r.actualMinor, r.totalActualQuantity], ['a', 'Alice', 1, 2001n, 4]);
  assert.deepEqual(r.booths[0], {
    key: JSON.stringify([day, 'Big Sight', 'East 1', 'A1']), eventDay: day, dayNumber: 1, venueName: 'Big Sight',
    hallName: 'East 1', boothCode: 'A1', boothName: 'Circle A', outcome: 'mixed', itemSummary: 'Book、Pin、Card',
    actualQuantity: 4, actualMinor: 2001n, unknownCount: 0, note: 'copy / call', boughtAt: day + 'T09:15:00Z',
    taskId: 'middle', requestId: 'first', lineCount: 4,
  });
});

test('the first pending payer keeps ownership and can acquire a missing name later in the same group', () => {
  const [runner] = checked([
    pending({ pendingRequestCount: 3 }, { buyerId: 'a', buyerName: ' ' }),
    pending({ pendingRequestCount: 3 }, { buyerId: 'b', buyerName: 'Bob' }),
    pending({ pendingRequestCount: 3 }, { buyerId: 'a', buyerName: ' Alice ' }),
  ]).runners;
  assert.deepEqual([runner.runnerKey, runner.buyerName, runner.actualMinor], ['a', 'Alice', 1501n]);
});

test('complete, incomplete, excess and unpriced receipt groups each form a single ledger entry', () => {
  for (const [expected, amount, qty, known] of [
    [2, 1501, 3, 1501n], [3, 1501, 0, null], [1, 1501, 0, null], [2, null, 3, null], [2, 0, 3, 0n],
  ] as const) {
    const candidate = pending({ pendingRequestCount: expected, productAmountMinor: amount });
    const report = checked([candidate, candidate]);
    const [r] = report.runners;
    assert.deepEqual([r.runnerKey, r.buyerName, r.buyerId, r.isUnknownBuyer], [unknownKey, null, null, true]);
    assert.equal(report.unrecordedLineCount, 0);
    assert.deepEqual([r.actualMinor, r.unknownCount, r.totalActualQuantity], [known, Number(known === null), qty]);
    assert.deepEqual([r.booths[0].outcome, r.booths[0].lineCount, r.booths[0].actualQuantity], ['partial', 2, qty]);
  }
});

test('already allocated customers at the same booth retain their individual amounts and quantities', () => {
  const allocated = { pendingAllocation: false, productAmountMinor: 5000, productQuantity: 40 };
  const [r] = checked([
    pending(allocated, { buyerId: 'a', actualMinor: '301', quantity: 2, resultStatus: 'purchased' }),
    pending(allocated, { buyerId: 'a', actualMinor: '299', quantity: 1, resultStatus: 'purchased' }),
    pending(allocated),
  ]).runners;
  assert.equal(r.boothCount, 1);
  assert.deepEqual([r.actualMinor, r.totalActualQuantity, r.fullBoothCount, r.booths[0].lineCount], [600n, 3, 1, 2]);
});

test('receipt and product keys are independent, with effective status overriding the pending default', () => {
  const report = checked([
    pending({ receiptId: 'ab', productKey: 'c' }, { buyerName: ' First ', proposal: proposal('purchased', 20) }),
    pending({ receiptId: 'ab', productKey: 'c' }, { buyerId: 'different', buyerName: 'Second' }),
    pending({ receiptId: 'a', productKey: 'bc', pendingRequestCount: 1, productQuantity: 0, productAmountMinor: 0 }),
    pending({ receiptId: 'a', productKey: 'c', pendingRequestCount: 1 }, { boothCode: 'A2', resultStatus: 'cancelled' }),
    pending({ receiptId: 'a', productKey: 'd', pendingRequestCount: 1 }, { boothCode: 'A3', resultStatus: 'partial' }),
  ]);
  const [first, anonymous] = report.runners;
  assert.deepEqual([first.runnerKey, first.booths[0].outcome, first.totalActualQuantity], ['First', 'purchased', 3]);
  assert.deepEqual(anonymous.booths.map(b => b.outcome), ['unavailable', 'unavailable', 'partial']);
  assert.equal(report.totalActualMinor, 4503n);
});

test('expenses add no quantity or product status, unallocated items use their own quantity for status', () => {
  const report = checked([
    line({ boothExpenseId: 'e1', actualMinor: '20', quantity: 50, proposal: proposal('partial', 7) }),
    line({ resultStatus: 'purchased' }),
    line({ boothExpenseId: 'e2', boothCode: 'A2', actualMinor: null }),
    line({ boothCode: 'A3', unallocatedItemId: 'i', quantity: 5, resultStatus: 'unavailable' }),
    line({ boothCode: 'A4', unallocatedItemId: 'j', quantity: 0, actualMinor: '0' }),
    unrecorded({ boothExpenseId: 'e3' }), unrecorded({ unallocatedItemId: 'k', boothCode: 'A2' }),
  ]);
  const [r] = report.runners;
  assert.equal(report.unrecordedLineCount, 0);
  assert.deepEqual([r.actualMinor, r.totalActualQuantity, r.expenseOnlyBoothCount], [1020n, 6, 1]);
  assert.deepEqual(r.booths.map(b => b.outcome), ['purchased', 'expense', 'purchased', 'unavailable']);
  assert.equal(r.booths[1].actualMinor, null);
  assert.equal(report.totalUnknownCount, 3);
});

test('booths are distinct by date, venue, hall and code, sorted by date then earliest time then numeric code', () => {
  const [r] = checked([
    line({ eventDay: null, boothCode: 'X' }), line({ eventDay: nextDay, boothCode: 'X' }),
    line({ boothCode: 'A1', boughtAt: null }), line({ boothCode: 'A10' }), line({ boothCode: 'A2' }),
    line({ boothCode: 'A2', venueName: 'Other' }), line({ boothCode: 'A2', hallName: 'West' }),
    line({ boothCode: 'Z' }), line({ boothCode: 'Z', boughtAt: day + 'T08:00:00Z' }),
  ]).runners;
  assert.deepEqual(r.booths.map(b => b.boothCode), ['Z', 'A2', 'A2', 'A2', 'A10', 'A1', 'X', 'X']);
  assert.deepEqual(r.booths.slice(-2).map(b => b.eventDay), [nextDay, null]);
  assert.equal(r.booths[0].lineCount, 2);
});

test('runner sorting is exact above the safe integer limit, with booth, numeric name and unknown tie breakers', () => {
  const huge = 900719925474099312345678n;
  const report = checked([
    line({ buyerId: ' ', buyerName: '  ', actualMinor: String(huge * 4n) }),
    line({ ...noBuyer, actualMinor: '1' }),
    line({ buyerId: ' x ', buyerName: ' Runner 10 ', actualMinor: String(huge) }),
    line({ buyerId: 'y', buyerName: 'Runner 2', actualMinor: String(huge) }),
    line({ buyerId: null, buyerName: ' Z ', actualMinor: String(huge) }),
    line({ boothCode: 'A2', buyerId: 'Z', buyerName: 'changed', actualMinor: '0' }),
    line({ buyerId: 'max', buyerName: null, actualMinor: String(huge + 1n) }),
    line({ buyerId: 'max', buyerName: ' Winner ', actualMinor: '0' }),
    line({ buyerId: 'max', buyerName: 'ignored', actualMinor: '0' }),
    line({ buyerId: null, buyerName: unknownKey, actualMinor: '20' }),
  ]);
  const runners = report.runners;
  assert.deepEqual(runners.map(r => r.runnerKey), ['max', 'Z', 'y', 'x', 'name:' + unknownKey, unknownKey]);
  assert.equal(runners[0].buyerName, 'Winner');
  assert.deepEqual([runners[1].buyerName, runners[1].buyerId], ['Z', 'Z']);
  assert.equal(runners[4].isUnknownBuyer, false);
  assert.equal(runners[5].isUnknownBuyer, true);
  assert.equal(report.totalActualMinor, huge * 8n + 22n);
});

test('160 reproducible randomized ledgers preserve exact amounts, counts and quantities for every slice', () => {
  let seed = 109;
  const rand = (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * limit / 2 ** 32);
  };
  const pick = <T>(entries: readonly T[]) => entries[rand(entries.length)];
  const statuses = [null, 'purchased', 'partial', 'unavailable', 'cancelled'] as const;
  const buyers = [noBuyer, { buyerId: 'a', buyerName: ' Alice ' }, { buyerId: ' b ', buyerName: null },
    { buyerId: null, buyerName: 'C' }, { buyerId: ' ', buyerName: '\t' }];
  for (let scenario = 0; scenario < 160; scenario++) {
    const lines: ReconciliationLine[] = [];
    let quantity = 0, skipped = 0, unknownPrices = 0;
    const n = rand(32);
    for (let i = 0; i < n; i++) {
      const place = { eventDay: pick([day, nextDay, null]), boothCode: 'A' + rand(4), hallName: pick(['East', 'West']) };
      const kind = rand(7);
      if (kind === 0) {
        lines.push(unrecorded(place));
        skipped++;
      } else if (kind <= 2) {
        const size = rand(4) + 1, complete = rand(3) !== 0;
        const productQuantity = rand(10), productAmountMinor = pick([0, rand(20000), null]);
        const pricing = { receiptId: 'r' + Math.floor(i / 3), productKey: 'k' + (i % 3),
          pendingRequestCount: size + Number(!complete), productAmountMinor, productQuantity };
        for (let j = 0; j < size; j++) {
          lines.push(pending(pricing, { ...place, ...pick(buyers), resultStatus: pick(statuses), actualMinor: '123456' }));
        }
        if (complete) quantity += productQuantity;
        if (!complete || productAmountMinor === null) unknownPrices++;
      } else {
        const actualMinor = pick(['0', String(rand(10000)), String(10n ** 28n + BigInt(rand(1000))), null]);
        const correction = rand(4) ? null : proposal('partial', rand(8));
        const qty = pick([null, 0, rand(5)]);
        lines.push(line({ ...place, ...pick(buyers), actualMinor, resultStatus: pick(statuses), proposal: correction, quantity: qty,
          boothExpenseId: kind === 3 ? 'fee-' + i : undefined, unallocatedItemId: kind === 4 ? 'left-' + i : undefined }));
        if (kind !== 3) quantity += correction?.quantity ?? qty ?? 0;
        if (actualMinor === null) unknownPrices++;
      }
    }
    for (let k = lines.length - 1; k > 0; k--) {
      const j = rand(k + 1);
      [lines[k], lines[j]] = [lines[j], lines[k]];
    }
    const before = structuredClone(lines);
    const report = checked(lines);
    assert.deepEqual([report.totalActualQuantity, report.unrecordedLineCount, report.totalUnknownCount],
      [quantity, skipped, unknownPrices], 'scenario ' + scenario);
    assert.deepEqual(lines, before);
    checked(lines.slice(0, rand(lines.length + 1)));
  }
});

function task(taskId: string, itemName = 'Book', boothCode = 'A1'): CloudDemandTask {
  return { taskId, itemName, boothCode, requestId: 'req-' + taskId, eventBoothId: boothCode, eventMapId: 'map',
    eventDay: day, day: 1, venueName: 'Big Sight', hallName: 'East 1', customerName: taskId, customerRef: taskId,
    quantityRequested: 1, unitLabel: '本', maxUnitPriceMinor: 500, priority: 'normal', note: null, boothCustomerNote: null,
    boothURL: null, executionStatus: 'assigned', resultStatus: 'not_recorded' };
}

function receipt(changes: Partial<BoothPurchaseSummary> = {}): BoothPurchaseSummary {
  return { id: 'r', pendingAllocation: true, amountMinor: 9999, outcome: 'partial', note: '',
    products: [{ key: 'opaque', quantity: 3, amountMinor: 901 }], memberProductKey: 'opaque', ...changes };
}

function state(taskId: string, boothPurchase?: BoothPurchaseSummary, recordedBy?: string, amountMinor: number | null = 200): FieldTaskState {
  return { taskId, boothPurchase, version: '1', executionStatus: 'done', resultStatus: recordedBy ? 'purchased' : 'not_recorded',
    provisional: null, purchase: recordedBy === undefined ? null : {
      id: 'buy-' + taskId, recordedBy, recordedAt: day, resultStatus: 'purchased', quantity: 1, note: '', amountMinor, unitPriceMinor: amountMinor,
    } };
}
function stateMap(...states: FieldTaskState[]) {
  return new Map(states.map(s => [s.taskId, s]));
}

type Extra = NonNullable<FieldOperationsSnapshot['unallocatedItems']>[number];
function extra(overrides: Partial<Extra> = {}): Extra {
  return { id: 'left', receiptId: 'r', eventDay: day, hallName: 'Old hall', boothCode: 'Z99', itemName: 'Card',
    unitLabel: '枚', quantity: 2, unitPriceMinor: 55, amountMinor: 110, ...overrides };
}

test('nonempty desktop data takes precedence over all fallback sources, with only quick fields returned', () => {
  const lines = [line(), pending(), pending({}, { buyerId: 'a' }),
    line({ buyerId: 'z', buyerName: 'Z', boothExpenseId: 'e', actualMinor: '0' }), unrecorded(), unrecorded({ purchaseId: 'p' })];
  const desktop = checked(lines);
  const quick = summarizeFieldDayByRunner({
    reconciliationLines: lines, dayRows: [task('ignored')], states: stateMap(state('ignored', undefined, 'ignored')),
    eventDay: nextDay, boothExpenses: [{ receiptId: 'ignored', eventDay: nextDay, amountMinor: 9999 }], unallocatedItems: [extra()],
  });
  const expected: FieldRunnerQuickReport = {
    runners: desktop.runners.map(r => ({
      runnerKey: r.runnerKey, buyerName: r.buyerName, isUnknownBuyer: r.isUnknownBuyer, boothCount: r.boothCount,
      fullBoothCount: r.fullBoothCount, partialBoothCount: r.partialBoothCount, unavailableBoothCount: r.unavailableBoothCount,
      totalActualQuantity: r.totalActualQuantity, actualMinorKnown: r.actualMinorKnown, unknownCount: r.unknownCount,
    })), totalActualMinorKnown: desktop.totalActualMinorKnown, totalUnknownCount: desktop.totalUnknownCount,
    totalBoothCount: desktop.totalBoothCount,
  };
  assert.deepEqual(quick, expected);
});

test('field fallback joins later buyers, pending products, expenses and extras at the same booth just once', () => {
  const dayRows = [task('p1'), task('p2'), task('paid', 'Bag'), task('missing'), task('unrecorded'), task('b', 'Print', 'B2')];
  const states = stateMap(state('p1', receipt()), state('p2', receipt({ memberPendingAllocation: true })),
    state('paid', receipt({ memberPendingAllocation: false }), ' a '), state('unrecorded'), state('b', undefined, ' b ', null));
  const cost = { receiptId: 'r', eventDay: day, amountMinor: 40 };
  const quick = summarizeFieldDayByRunner({
    dayRows, states, eventDay: day, reconciliationLines: [],
    boothExpenses: [{ ...cost, eventDay: nextDay, amountMinor: 900 }, cost, cost],
    unallocatedItems: [extra({ eventDay: nextDay, amountMinor: 900 }), extra(), extra(), extra({ id: 'left-2' })],
  });
  assert.deepEqual(quick, {
    runners: [
      { runnerKey: 'a', buyerName: null, isUnknownBuyer: false, boothCount: 1, fullBoothCount: 0, partialBoothCount: 1,
        unavailableBoothCount: 0, totalActualQuantity: 8, actualMinorKnown: 1361n, unknownCount: 0 },
      { runnerKey: 'b', buyerName: null, isUnknownBuyer: false, boothCount: 1, fullBoothCount: 1, partialBoothCount: 0,
        unavailableBoothCount: 0, totalActualQuantity: 1, actualMinorKnown: 0n, unknownCount: 1 },
    ], totalActualMinorKnown: 1361n, totalUnknownCount: 1, totalBoothCount: 2,
  });
});

test('field product matching handles legacy normalized keys, member overrides, zero prices and missing products', () => {
  const products = [
    { key: JSON.stringify(['Book', 1000, '冊']), quantity: 2, amountMinor: 401 },
    { key: 'badge', quantity: 4, amountMinor: 0 },
    { key: 'poster', quantity: 5, amountMinor: null },
  ];
  const legacy = receipt({ products, memberProductKey: undefined });
  const rows = [task('p1'), task('p2'), task('p3'), task('p4'), task('p5', 'Missing', 'B2')];
  const states = stateMap(state('p1', legacy), state('p2', legacy),
    state('p3', receipt({ products, memberProductKey: 'badge' })),
    state('p4', receipt({ products, memberProductKey: 'poster' })), state('p5', legacy));
  const report = summarizeFieldDayByRunner({ dayRows: rows, states });
  assert.equal(report.runners.length, 1);
  const [r] = report.runners;
  assert.equal(r.isUnknownBuyer, true);
  assert.equal(r.runnerKey, unknownKey);
  assert.deepEqual([r.actualMinorKnown, r.totalActualQuantity, r.unknownCount], [401n, 11, 2]);
  assert.deepEqual([r.partialBoothCount, r.unavailableBoothCount], [1, 1]);
});

test('field fallback respects explicit pending membership and handles receipts with no product entries', () => {
  const empty = receipt({ id: 'old', products: [], memberProductKey: undefined, amountMinor: 75 });
  const dayRows = [task('p'), task('q'), task('old1', 'Misc', 'B'), task('old2', 'Misc', 'B'), task('off', 'Ignored', 'C')];
  const states = stateMap(
    state('p', receipt({ memberPendingAllocation: true }), ' a ', 99999),
    state('q', receipt(), 'b', 99), state('old1', empty), state('old2', empty),
    state('off', receipt({ memberPendingAllocation: false })));
  const report = summarizeFieldDayByRunner({ dayRows, states });
  assert.deepEqual(report.runners.map(r => [r.runnerKey, r.actualMinorKnown, r.totalActualQuantity]),
    [['a', 901n, 3], ['b', 99n, 1], [unknownKey, 75n, 0]]);
  assert.equal(report.totalActualMinorKnown, 1075n);
  assert.equal(report.totalBoothCount, 3);
});

test('field extras support null day, omitted day, missing buyer and receipt, and independent deduplication', () => {
  const fee = { receiptId: 'orphan', eventDay: null, amountMinor: 31 };
  const item = extra({ id: 'orphan', receiptId: 'other', eventDay: null, amountMinor: null });
  const input = { dayRows: [], states: stateMap(),
    boothExpenses: [fee, fee, { ...fee, eventDay: day, receiptId: 'two' }],
    unallocatedItems: [item, item, extra()] };
  const undated = summarizeFieldDayByRunner({ ...input, eventDay: null });
  assert.deepEqual([undated.totalBoothCount, undated.totalActualMinorKnown, undated.totalUnknownCount], [2, 31n, 1]);
  assert.deepEqual(undated.runners.map(r => [r.runnerKey, r.totalActualQuantity, r.fullBoothCount]), [[unknownKey, 2, 1]]);
  const all = summarizeFieldDayByRunner(input);
  assert.deepEqual([all.totalBoothCount, all.totalActualMinorKnown, all.totalUnknownCount], [4, 172n, 1]);
  assert.deepEqual(summarizeFieldDayByRunner({ ...input, eventDay: nextDay }), {
    runners: [], totalBoothCount: 0, totalActualMinorKnown: 0n, totalUnknownCount: 0,
  });
});

const locales = [
  { locale: 'zh-CN', header: '活动', runner: '购买人', summary: '跑摊人汇总', detail: '摊位明细', total: '合计',
    unknown: '未知购买人', pending: '价格待定', missing: '未记录', expense: '仅费用', items: '件数', full: '买全' },
  { locale: 'ja', header: 'イベント', runner: '購入者', summary: '購入者別集計', detail: 'スペース明細', total: '合計',
    unknown: '購入者不明', pending: '価格未確定', missing: '未記録', expense: '経費のみ', items: '点数', full: '全数購入' },
  { locale: 'en', header: 'Event', runner: 'Runner', summary: 'Runner summary', detail: 'Booth detail', total: 'Grand total',
    unknown: 'Unknown buyer', pending: 'Prices pending', missing: 'Unrecorded', expense: 'Expenses only', items: 'Items', full: 'Full' },
] as const;

function exportReport() {
  return checked([
    line({ actualMinor: '9007199254740993', quantity: 2 }),
    line({ boothCode: 'A2', boothExpenseId: 'fee', actualMinor: '1' }),
    line({ ...noBuyer, actualMinor: null }), unrecorded(),
  ]);
}

// Parse quoted fields so embedded quotes, commas and CR/LF cannot conceal an extra column or row.
function parseCsv(csv: string) {
  assert.ok(csv.startsWith('\uFEFF"'));
  const rows: string[][] = [[]];
  const cell = /"((?:[^"]|"")*)"(,|\r\n|$)/gy;
  let offset = 1;
  while (offset < csv.length) {
    cell.lastIndex = offset;
    const match = cell.exec(csv);
    assert.ok(match, 'invalid CSV at offset ' + offset);
    rows[rows.length - 1].push(match[1].replaceAll('""', '"'));
    if (match[2] === '\r\n') rows.push([]);
    offset = cell.lastIndex;
  }
  for (const row of rows) assert.equal(row.length, rows[0].length);
  return rows;
}

for (const l of locales) {
  test('chat summary localizes totals, quantities, missing prices and unrecorded lines in ' + l.locale, () => {
    const opts = { ...options, locale: l.locale };
    const report = exportReport();
    const text = formatRunnerSettlementText(report, opts);
    for (const expected of [options.eventName, options.scopeLabel, 'Alice', l.unknown, l.total, l.full + ' 1',
      l.expense + ' 1', l.items + ' 2', ledgerMoney(9007199254740994n), l.missing + ' 1', l.pending + ' 1']) {
      assert.ok(text.includes(expected), expected + ' absent from ' + text);
    }
    assert.equal(text.split(l.pending).length - 1, 2);
    assert.ok(formatRunnerSettlementText(report, { ...opts, unknownBuyerLabel: 'Desk' }).includes('Desk'));
    const empty = formatRunnerSettlementText(checked([]), opts);
    assert.ok(empty.includes(l.total) && empty.includes(ledgerMoney(0n)));
    assert.ok(!empty.includes('⚠'));
    if (l.locale === 'zh-CN') assert.equal(formatRunnerSettlementText(report, options), text);
  });

  test('CSV is rectangular, localized, exact and grouped by runner in ' + l.locale, () => {
    const opts = { ...options, locale: l.locale };
    const csv = buildRunnerSettlementCsv(exportReport(), opts);
    assert.equal(csv.split('\r\n').length, 7);
    assert.doesNotMatch(csv.replaceAll('\r\n', ''), /[\r\n]/);
    const [header, ...rows] = parseCsv(csv);
    assert.ok(header.includes(l.header) && header.includes(l.runner));
    assert.deepEqual(rows.map(row => row[0]), [l.summary, l.detail, l.detail, l.summary, l.detail, l.total]);
    assert.deepEqual(rows[0].slice(1, 6), [options.eventName, options.scopeLabel, 'Alice', 'a', '9007199254740994']);
    assert.equal(rows[1][5], '9007199254740993');
    assert.ok(rows[1].includes(l.full) && rows[2].includes(l.expense));
    assert.equal(rows[3][3], l.unknown);
    assert.equal(rows[3][5], '');
    assert.deepEqual(rows[5].slice(5, 10), ['9007199254740994', '1', '1', '3', '3']);
    assert.equal(parseCsv(buildRunnerSettlementCsv(checked([]), opts)).length, 2);
    if (l.locale === 'zh-CN') assert.equal(buildRunnerSettlementCsv(exportReport(), options), csv);
  });
}

test('CSV neutralizes control and formula prefixes before quoting, without damaging ordinary punctuation', () => {
  const unsafe = ['=SUM(A1)', '+1', '-1', '@cmd', '\t=1', '\r=1', '\uFEFF=1', '\x01=1', '  \uFEFF @run',
    '\nplain', '\tplain', '=IF("x",1,0)', ...Array.from({ length: 32 }, (_, i) => String.fromCharCode(i) + 'text')];
  const report = checked([line({ ...noBuyer, boothCode: 'X, "Y"', note: 'one\r\ntwo', itemName: 'Book, "A"' })]);
  for (const value of unsafe) {
    const csv = buildRunnerSettlementCsv(report, { ...options, eventName: value, scopeLabel: value, unknownBuyerLabel: value });
    const [, summary, detail, total] = parseCsv(csv);
    const safe = "'" + value;
    assert.deepEqual(summary.slice(1, 4), [safe, safe, safe]);
    assert.deepEqual(detail.slice(1, 4), [safe, safe, safe]);
    assert.equal(total[1], safe);
    assert.ok(detail.includes('X, "Y"') && detail.includes('one\r\ntwo') && detail.includes('Book, "A"'));
  }
  const csv = buildRunnerSettlementCsv(checked([line({
    buyerName: '=1', buyerId: '+2', boothName: '-3', itemName: '@x', note: '=SUM("a",2)', hallName: '\rabc',
  })]), options);
  const detail = parseCsv(csv)[2];
  for (const field of ['=1', '+2', '-3', '@x', '=SUM("a",2)', '\rabc']) assert.ok(detail.includes("'" + field));
  assert.ok(csv.includes('"\'=SUM(""a"",2)"'));
});

test('download uses the CSV bytes, scoped filename, temporary anchor and a 1000 ms URL lifetime', async t => {
  const blobs: Blob[] = [], clicked: string[] = [], revoked: string[] = [], events: string[] = [];
  const timers: (() => void)[] = [];
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => 'blob:test-' + blobs.push(blob));
  t.mock.method(URL, 'revokeObjectURL', (url: string) => { revoked.push(url); });
  function stub(key: 'document' | 'window', value: object) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  stub('document', {
    createElement(tag: string) {
      assert.equal(tag, 'a');
      return {
        href: '', download: '',
        click() {
          assert.equal(this.href, 'blob:test-' + blobs.length);
          clicked.push(this.download);
          events.push('click');
        },
        remove() { events.push('remove'); },
      };
    },
    body: { append() { events.push('append'); } },
  });
  stub('window', { setTimeout(callback: () => void, ms: number) {
    assert.equal(ms, 1000);
    timers.push(callback);
  } });
  const report = exportReport();
  const opts = { ...options, locale: 'ja' as const, eventId: 'C109' };
  downloadRunnerSettlementCsv(report, opts);
  downloadRunnerSettlementCsv(report, { ...opts, eventDay: day });
  assert.deepEqual(clicked, ['stallrun-runners-C109.csv', 'stallrun-runners-C109-' + day + '.csv']);
  assert.deepEqual(events, ['append', 'click', 'remove', 'append', 'click', 'remove']);
  assert.equal(blobs.length, 2);
  for (const blob of blobs) {
    assert.ok(blob instanceof Blob);
    assert.equal(blob.type, 'text/csv;charset=utf-8');
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), new TextEncoder().encode(buildRunnerSettlementCsv(report, opts)));
  }
  assert.deepEqual(revoked, []);
  timers.forEach(callback => callback());
  assert.deepEqual(revoked, ['blob:test-1', 'blob:test-2']);
});

test('the runner settlement engine stays within the 300-line budget', () => {
  const source = readFileSync(new URL('../src/lib/reconciliation-runner-summary.ts', import.meta.url), 'utf8');
  const count = source.trimEnd().split(/\r?\n/).length;
  assert.ok(count <= 300, 'engine has ' + count + ' lines');
});
