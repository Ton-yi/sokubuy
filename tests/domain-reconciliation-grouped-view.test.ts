import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_DESKTOP_METRIC_SLOT_KEYS,
  buildReconciliationMetricSlots,
  countPendingAllocationReceipts,
  cycleReconciliationMetricSlot,
  flattenReconciliationGroups,
  formatSignedYenDelta,
  groupReconciliationItems,
  reconciliationGroupItemFromFieldItem,
  reconciliationGroupItemFromLedgerLine,
  reconciliationQuantityDiffKind,
  summarizeReconciliationItems,
} from '../src/lib/reconciliation-grouped-view.ts';
import type { FormalReport, FormalVersion } from '../src/lib/field-formal-settlement.ts';
import type { ReconciliationLine } from '../src/lib/field-reconciliation.ts';

const baseLine: ReconciliationLine = {
  requestId: 'req-1',
  taskId: 'task-1',
  boothId: 'booth-1',
  boothCode: 'A-01a',
  boothName: 'Alpha Circle',
  boothInfoUrl: 'https://example.com/alpha',
  eventDay: '2026-12-29',
  dayNumber: 1,
  venueName: 'Big Sight',
  hallName: '东1',
  itemName: '新刊',
  unitLabel: '本',
  quantityRequested: 2,
  referencePriceMinor: 500,
  plannedMinor: '1000',
  correctionMinor: '0',
  actualMinor: '1000',
  quantity: 2,
  unitPriceMinor: 500,
  resultStatus: 'purchased',
  note: null,
  customerName: 'Aki',
  customerRef: null,
  customerSource: null,
  purchaseId: 'purchase-1',
  buyerId: 'buyer-1',
  buyerName: '买手',
  boughtAt: '2026-12-29T02:00:00Z',
  recorderId: 'rec-1',
  recorderName: '录入',
  reconciledAt: '2026-12-29T03:00:00Z',
  reviewRevision: '1',
  proposal: null,
};

test('groups ledger lines by booth and computes subtotals, delta, pending counts, and anomaly priority', () => {
  const cleanLine: ReconciliationLine = { ...baseLine };
  const shortageLine: ReconciliationLine = {
    ...baseLine,
    requestId: 'req-2',
    taskId: 'task-2',
    itemName: '立牌',
    customerName: 'Bea',
    quantityRequested: 2,
    referencePriceMinor: 800,
    plannedMinor: '1600',
    quantity: 1,
    unitPriceMinor: 900,
    actualMinor: '900',
    correctionMinor: '-700',
    resultStatus: 'partial',
    recorderId: null,
    recorderName: null,
  };
  const unpricedBoothB: ReconciliationLine = {
    ...baseLine,
    requestId: 'req-3',
    taskId: 'task-3',
    boothId: 'booth-2',
    boothCode: 'B-10b',
    boothName: 'Beta Works',
    boothInfoUrl: null,
    itemName: '色纸',
    customerName: 'Aki',
    quantityRequested: 1,
    referencePriceMinor: 600,
    plannedMinor: '600',
    quantity: 1,
    unitPriceMinor: null,
    actualMinor: null,
    correctionMinor: null,
    recorderId: null,
    recorderName: null,
  };

  const items = [unpricedBoothB, cleanLine, shortageLine].map(line => reconciliationGroupItemFromLedgerLine(line));

  const natural = groupReconciliationItems(items, 'booth');
  assert.equal(natural.length, 2);
  assert.equal(natural[0].title, 'A-01a');
  assert.equal(natural[0].subtitle, 'Alpha Circle');
  assert.equal(natural[0].boothInfoUrl, 'https://example.com/alpha');
  assert.equal(natural[0].locationLabel, '第 1 天 · Big Sight · 东1');
  assert.equal(natural[0].plannedMinor, 2600n);
  assert.equal(natural[0].actualMinor, 1900n);
  assert.equal(natural[0].deltaMinor, -700n);
  assert.equal(natural[0].pendingReviewCount, 1);
  assert.equal(natural[0].shortageCount, 1);
  assert.equal(natural[0].diffCount, 1);
  assert.equal(natural[0].primaryAnomalyLabel, '待核对 1');

  assert.equal(natural[1].title, 'B-10b');
  assert.equal(natural[1].plannedMinor, 600n);
  assert.equal(natural[1].actualMinor, null);
  assert.equal(natural[1].actualUnknown, 1);
  assert.equal(natural[1].pendingPriceCount, 1);
  assert.equal(natural[1].primaryAnomalyLabel, '待补价 1');

  // Anomaly-priority sorting places pending_price (300) ahead of pending_review+shortage (230).
  const prioritized = groupReconciliationItems(items, 'booth', { sortAnomaliesFirst: true });
  assert.deepEqual(prioritized.map(group => group.title), ['B-10b', 'A-01a']);
  assert.deepEqual(flattenReconciliationGroups(prioritized).map(line => line.requestId), ['req-3', 'req-1', 'req-2']);
});

test('groups by customer with unassigned last and avoids attributing incomplete pending-allocation receipts', () => {
  const boothPricing = {
    receiptId: 'rcpt-1',
    productKey: 'prod-1',
    pendingRequestCount: 2,
    amountSource: 'manual' as const,
    referenceUnitPriceMinor: 500,
    actualUnitPriceMinor: 500,
    productQuantity: 1,
    productRequestedQuantity: 2,
    productAmountMinor: 500,
    receiptAmountMinor: 500,
    pendingAllocation: true,
  };
  const akiAlloc: ReconciliationLine = {
    ...baseLine,
    requestId: 'alloc-1',
    taskId: 'alloc-task-1',
    customerName: 'Aki',
    quantityRequested: 1,
    plannedMinor: '500',
    actualMinor: null,
    correctionMinor: null,
    quantity: null,
    unitPriceMinor: null,
    resultStatus: null,
    purchaseId: null,
    recorderId: null,
    boothPricing,
  };
  const beaAlloc: ReconciliationLine = {
    ...akiAlloc,
    requestId: 'alloc-2',
    taskId: 'alloc-task-2',
    customerName: 'Bea',
  };
  const unassignedExpense: ReconciliationLine = {
    ...baseLine,
    requestId: 'exp-1',
    taskId: null,
    boothExpenseId: 'exp-1',
    customerName: null,
    itemName: '摊位费',
    quantityRequested: 0,
    plannedMinor: null,
    actualMinor: '200',
    correctionMinor: null,
    quantity: null,
    unitPriceMinor: null,
    resultStatus: null,
    purchaseId: 'p-exp',
    recorderId: 'rec-1',
  };

  const items = [unassignedExpense, beaAlloc, akiAlloc].map(line => reconciliationGroupItemFromLedgerLine(line));

  // In booth mode, both candidates sit in the same booth, so productAmountMinor (500) counts once + expense (200) = 700.
  const byBooth = groupReconciliationItems(items, 'booth');
  assert.equal(byBooth.length, 1);
  assert.equal(byBooth[0].actualMinor, 700n);
  assert.equal(byBooth[0].deltaMinor, -500n);
  assert.equal(byBooth[0].pendingAllocationCount, 1);
  assert.equal(byBooth[0].primaryAnomalyLabel, '待分配 1');

  // In customer mode, Aki and Bea each have only 1/2 candidates, so their actual subtotal stays unknown (null), and unassigned is last.
  const byCustomer = groupReconciliationItems(items, 'customer');
  assert.deepEqual(byCustomer.map(group => group.title), ['Aki', 'Bea', '未指定客户']);
  assert.equal(byCustomer[0].actualMinor, null);
  assert.equal(byCustomer[0].actualUnknown, 1);
  assert.equal(byCustomer[0].pendingAllocationCount, 1);
  assert.equal(byCustomer[1].actualMinor, null);
  assert.equal(byCustomer[2].actualMinor, 200n);

  // Overview deduplicates pending allocation receipt count.
  assert.equal(countPendingAllocationReceipts(items), 1);
  const overview = summarizeReconciliationItems(items);
  assert.equal(overview.pendingAllocationReceiptCount, 1);
  assert.equal(overview.actual, 700n);
  assert.equal(overview.delta, -500n);
  assert.equal(overview.pendingCount, 2);
});

test('frozen days treat unrecorded items as settled rather than pending and field adapter computes planned totals', () => {
  const frozenDay = '2026-12-30';
  const version: FormalVersion = {
    id: 'v1',
    version: 1,
    day: frozenDay,
    kind: 'freeze',
    createdAt: '2026-12-30T10:00:00Z',
    createdByName: 'Admin',
    reason: null,
    previousId: null,
    plannedMinor: '1000',
    actualMinor: '0',
    correctionMinor: '-1000',
    eventName: 'Event',
    lines: [],
    adjustments: [],
  };
  const formal: FormalReport = {
    eventName: 'Event',
    revision: '1',
    canManage: true,
    legacyFinalized: false,
    version,
    versions: [version],
    proposals: [],
    days: [{ day: frozenDay, dayNumber: 2, latestVersion: version, blockers: { unrecorded: 0, unpriced: 0, unconfirmed: 0 } }],
  };
  const unrecordedFrozen: ReconciliationLine = {
    ...baseLine,
    requestId: 'frozen-unrec',
    eventDay: frozenDay,
    purchaseId: null,
    quantity: null,
    unitPriceMinor: null,
    actualMinor: null,
    resultStatus: null,
    recorderId: null,
  };
  const ledgerItem = reconciliationGroupItemFromLedgerLine(unrecordedFrozen, { formal });
  assert.equal(ledgerItem.isPending, false);
  assert.equal(ledgerItem.pendingPrice, false);
  assert.equal(ledgerItem.pendingReview, false);

  const fieldOverbuy = reconciliationGroupItemFromFieldItem({
    id: 'field-1',
    item: { label: 'extra' },
    eventDay: '2026-12-29',
    venueName: 'Big Sight',
    hallName: '西2',
    boothCode: 'C-05',
    boothName: 'Gamma',
    customerName: 'Aki',
    quantityRequested: 1,
    referenceUnitPriceMinor: 1000,
    quantityActual: 2,
    actualMinor: 2200,
    recorded: true,
    pendingReview: true,
    comparisonKind: 'diff',
  });
  const grouped = groupReconciliationItems([fieldOverbuy], 'booth');
  assert.equal(grouped[0].plannedMinor, 1000n);
  assert.equal(grouped[0].actualMinor, 2200n);
  assert.equal(grouped[0].deltaMinor, 1200n);
  assert.equal(grouped[0].overbuyCount, 1);
  assert.equal(grouped[0].pendingReviewCount, 1);
  assert.equal(reconciliationQuantityDiffKind(1, 2), 'overbuy');
  assert.equal(reconciliationQuantityDiffKind(2, 1), 'shortage');
  assert.equal(reconciliationQuantityDiffKind(2, 0), 'zero');
  assert.equal(reconciliationQuantityDiffKind(2, 2), 'exact');
  assert.equal(reconciliationQuantityDiffKind(2, null), 'pending');
});

test('builds desktop metric slots and cycles personal preference candidates', () => {
  const stats = summarizeReconciliationItems([
    reconciliationGroupItemFromLedgerLine(baseLine),
    reconciliationGroupItemFromLedgerLine({
      ...baseLine,
      requestId: 'req-diff',
      taskId: 'task-diff',
      plannedMinor: '1000',
      actualMinor: '1300',
      correctionMinor: '300',
      unitPriceMinor: 650,
      recorderId: null,
    }),
  ]);

  const slots = buildReconciliationMetricSlots(stats);
  assert.equal(slots.length, 4);
  assert.deepEqual(slots.map(slot => slot.metricKey), [...DEFAULT_DESKTOP_METRIC_SLOT_KEYS]);
  assert.equal(slots[0].slotId, 'slot-1');
  assert.equal(slots[0].formattedValue, '￥2,000');
  assert.equal(slots[1].formattedValue, '￥2,300');
  assert.equal(slots[2].formattedValue, '+￥300');
  assert.equal(slots[2].tone, 'positive');
  assert.equal(slots[3].formattedValue, '1 项');
  assert.equal(slots[3].tone, 'warning');
  assert.equal(formatSignedYenDelta(-300n), '-￥300');
  assert.equal(formatSignedYenDelta(0n), '￥0');
  assert.equal(formatSignedYenDelta(null), '—');

  // Cycling wraps around smoothly.
  assert.equal(cycleReconciliationMetricSlot('planned', slots[0].cycleCandidates), 'completion_rate');
  assert.equal(cycleReconciliationMetricSlot('unrecorded', slots[0].cycleCandidates), 'planned');
  assert.equal(cycleReconciliationMetricSlot('actual', slots[0].cycleCandidates), 'planned');

  const cycled = buildReconciliationMetricSlots(stats, {
    slotKeys: ['completion_rate', 'pending_price', 'diff_count', 'pending_review'],
  });
  assert.equal(cycled[0].formattedValue, '100%');
  assert.equal(cycled[1].formattedValue, '0 项');
  assert.equal(cycled[2].formattedValue, '1 项');
  assert.equal(cycled[3].formattedValue, '1 项');

  const loadingSlots = buildReconciliationMetricSlots(stats, { loading: true });
  assert.ok(loadingSlots.every(slot => slot.formattedValue === '—' && slot.caption === '读取中…'));
});

test('groups ledger lines by runner with highest spend first, deduped booths, shared pendingAllocation, and unknown buyer last', () => {
  const pendingPricing = {
    receiptId: 'rcpt-pending-1',
    productKey: 'prod-key-1',
    pendingRequestCount: 2,
    amountSource: 'products' as const,
    referenceUnitPriceMinor: 1000,
    actualUnitPriceMinor: 1000,
    productQuantity: 1,
    productRequestedQuantity: 2,
    productAmountMinor: 1000,
    receiptAmountMinor: 1000,
    pendingAllocation: true,
  };
  const lines: ReconciliationLine[] = [
    // Runner A: same booth two customers (1000 + 1500 = 2500 across 1 booth)
    { ...baseLine, requestId: 'r-a1', taskId: 't-a1', buyerId: 'runner-a', buyerName: '小张', actualMinor: '1000', plannedMinor: '1000' },
    { ...baseLine, requestId: 'r-a2', taskId: 't-a2', buyerId: 'runner-a', buyerName: '小张', customerName: 'Bea', actualMinor: '1500', plannedMinor: '1500' },
    // Runner B: another booth (3000) + shared pendingAllocation group (1000, second line missing buyerId) => 4000 across 2 booths
    { ...baseLine, requestId: 'r-b1', taskId: 't-b1', boothId: 'b-2', boothCode: 'B-02a', buyerId: 'runner-b', buyerName: '阿明', actualMinor: '3000', plannedMinor: '3000' },
    { ...baseLine, requestId: 'r-b2', taskId: 't-b2', boothId: 'b-3', boothCode: 'C-03a', buyerId: 'runner-b', buyerName: '阿明', actualMinor: null, plannedMinor: '1000', boothPricing: pendingPricing },
    { ...baseLine, requestId: 'r-b3', taskId: 't-b3', boothId: 'b-3', boothCode: 'C-03a', customerName: 'Bea', buyerId: null, buyerName: null, actualMinor: null, plannedMinor: '1000', boothPricing: pendingPricing },
    // Unrecorded line -> unknown buyer bucket last
    { ...baseLine, requestId: 'r-u1', taskId: 't-u1', boothId: 'b-4', boothCode: 'D-04a', purchaseId: null, buyerId: null, buyerName: null, actualMinor: null, quantity: null, resultStatus: null, recorderId: null },
  ];

  const groups = groupReconciliationItems(lines.map(line => reconciliationGroupItemFromLedgerLine(line)), 'runner');
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map(group => group.title), ['阿明', '小张', '未记录购买人']);
  assert.equal(groups[0].actualMinor, 4000n);
  assert.equal(groups[0].boothCount, 2);
  assert.equal(groups[0].itemCount, 3);
  assert.equal(groups[1].actualMinor, 2500n);
  assert.equal(groups[1].boothCount, 1);
  assert.equal(groups[1].itemCount, 2);
  assert.equal(groups[2].buyerName, null);
  assert.equal(groups[2].actualMinor, null);
  assert.equal(groups[2].unrecordedCount, 1);
});
