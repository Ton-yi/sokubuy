import {
  classifyComparison,
  comparisonCustomerKey,
  comparisonCustomerLabel,
  comparisonFromLedgerLine,
  type ComparisonKind,
} from './comparison-filters.ts';
import {
  desktopLedgerIsFrozen,
  desktopLedgerMatchesQueue,
  desktopLedgerStatus,
} from './desktop-reconciliation.ts';
import type { FormalReport } from './field-formal-settlement.ts';
import { ledgerMoney, type ReconciliationLine } from './field-reconciliation.ts';

export type ReconciliationGroupBy = 'booth' | 'customer' | 'runner';

export const reconciliationGroupByOptions = [
  ['booth', '按摊位'],
  ['customer', '按客户'],
  ['runner', '按成员'],
] as const;

export type ReconciliationAnomalyKind =
  | 'pending_allocation'
  | 'pending_correction'
  | 'pending_price'
  | 'pending_review'
  | 'shortage'
  | 'overbuy'
  | 'diff'
  | 'unrecorded';

export type ReconciliationQuantityDiffKind = 'exact' | 'shortage' | 'overbuy' | 'zero' | 'pending';

export type ReconciliationGroupedPendingAllocation = {
  /** Stable dedup key for shared pending-allocation receipt products (e.g. JSON.stringify([receiptId, productKey])). */
  groupKey: string;
  /** Number of candidate lines belonging to this pending-allocation product. */
  candidateCount: number;
  /** Whole-product amount in JPY minor units, if known. */
  productAmountMinor: number | null;
  /** Receipt identifier, used for counting distinct pending-allocation receipts. */
  receiptId?: string;
};

export type ReconciliationGroupableItem<T = unknown> = {
  id: string;
  item: T;
  eventDay: string | null;
  dayNumber?: number | null;
  venueName: string | null;
  hallName: string | null;
  boothCode: string;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  customerName: string | null;
  buyerId?: string | null;
  buyerName?: string | null;
  plannedMinor: bigint | number | string | null;
  actualMinor: bigint | number | string | null;
  /** Explicit delta override when needed; normally derived as actualMinor - plannedMinor. */
  deltaMinor?: bigint | number | string | null;
  quantityRequested?: number | null;
  quantityActual?: number | null;
  resultStatus?: ReconciliationLine['resultStatus'];
  recorded: boolean;
  /** Whether the line is still unsettled/unconfirmed (for overview pending metric). */
  isPending?: boolean;
  pendingPrice: boolean;
  pendingReview: boolean;
  pendingCorrection: boolean;
  pendingAllocation?: ReconciliationGroupedPendingAllocation | null;
  isExpense?: boolean;
  isUnallocated?: boolean;
  comparisonKind: ComparisonKind;
};

export type ReconciliationGroup<T = unknown> = {
  key: string;
  groupBy: ReconciliationGroupBy;
  title: string;
  subtitle: string | null;
  locationLabel: string | null;
  eventDay: string | null;
  dayNumber: number | null;
  venueName: string | null;
  hallName: string | null;
  boothCode: string | null;
  boothName: string | null;
  boothInfoUrl: string | null;
  customerKey: string | null;
  customerName: string | null;
  runnerKey: string | null;
  buyerId: string | null;
  buyerName: string | null;
  boothCount: number;
  items: T[];
  plannedMinor: bigint | null;
  plannedUnknown: number;
  actualMinor: bigint | null;
  actualUnknown: number;
  deltaMinor: bigint | null;
  deltaUnknown: number;
  itemCount: number;
  recordedCount: number;
  unrecordedCount: number;
  pendingPriceCount: number;
  pendingReviewCount: number;
  pendingCorrectionCount: number;
  pendingAllocationCount: number;
  diffCount: number;
  shortageCount: number;
  overbuyCount: number;
  hasAnomaly: boolean;
  anomalyPriority: number;
  anomalies: ReconciliationAnomalyKind[];
  primaryAnomalyLabel: string | null;
};

export type ReconciliationOverviewStats = {
  planned: bigint | null;
  actual: bigint | null;
  delta: bigint | null;
  plannedUnknown: number;
  actualUnknown: number;
  deltaUnknown: number;
  totalCount: number;
  recordedCount: number;
  unrecordedCount: number;
  pendingCount: number;
  pendingPriceCount: number;
  pendingReviewCount: number;
  pendingCorrectionCount: number;
  pendingAllocationReceiptCount: number;
  diffCount: number;
};

export type ReconciliationMetricKey =
  | 'planned'
  | 'actual'
  | 'delta'
  | 'pending'
  | 'diff_count'
  | 'pending_price'
  | 'pending_review'
  | 'unrecorded'
  | 'completion_rate';

export type ReconciliationMetricTone = 'neutral' | 'positive' | 'negative' | 'warning' | 'success';

export type ReconciliationMetricSlot = {
  slotId: string;
  metricKey: ReconciliationMetricKey;
  cycleCandidates: readonly ReconciliationMetricKey[];
  label: string;
  tag?: string;
  formattedValue: string;
  caption?: string;
  tone: ReconciliationMetricTone;
  mono?: boolean;
};

export const DEFAULT_DESKTOP_METRIC_SLOT_KEYS: readonly [
  ReconciliationMetricKey,
  ReconciliationMetricKey,
  ReconciliationMetricKey,
  ReconciliationMetricKey,
] = ['planned', 'actual', 'delta', 'pending'];

export const DEFAULT_METRIC_SLOT_CANDIDATES: readonly (readonly ReconciliationMetricKey[])[] = [
  ['planned', 'completion_rate', 'unrecorded'],
  ['actual', 'pending_price'],
  ['delta', 'diff_count'],
  ['pending', 'pending_review', 'pending_price', 'unrecorded'],
];

const collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
const UNASSIGNED_CUSTOMER_KEY = comparisonCustomerKey(null);
const UNASSIGNED_RUNNER_KEY = '__unknown_runner__';

function runnerGroupKey(entry: Pick<ReconciliationGroupableItem, 'buyerId' | 'buyerName'>): string {
  const buyerId = entry.buyerId?.trim() || '';
  if (buyerId) return `id:${buyerId}`;
  const buyerName = entry.buyerName?.trim() || '';
  if (buyerName) return `name:${buyerName.toLowerCase()}`;
  return UNASSIGNED_RUNNER_KEY;
}

export function parseMinorBigInt(value: bigint | number | string | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : null;
  const trimmed = value.trim();
  return /^-?\d+$/.test(trimmed) ? BigInt(trimmed) : null;
}

export function formatSignedYenDelta(deltaMinor: bigint | null): string {
  if (deltaMinor === null) return '—';
  if (deltaMinor > 0n) return `+${ledgerMoney(deltaMinor)}`;
  return ledgerMoney(deltaMinor);
}

export function reconciliationLineDelta(
  plannedMinor: bigint | number | string | null | undefined,
  actualMinor: bigint | number | string | null | undefined,
  explicitDeltaMinor?: bigint | number | string | null | undefined,
): bigint | null {
  const plan = parseMinorBigInt(plannedMinor);
  const actual = parseMinorBigInt(actualMinor);
  if (plan !== null && actual !== null) return actual - plan;
  return parseMinorBigInt(explicitDeltaMinor);
}

export function reconciliationQuantityDiffKind(
  requested: number | null | undefined,
  actual: number | null | undefined,
): ReconciliationQuantityDiffKind {
  if (actual === null || actual === undefined) return 'pending';
  if (actual === 0 && (requested === null || requested === undefined || requested > 0)) return 'zero';
  if (requested === null || requested === undefined) return 'exact';
  if (actual < requested) return 'shortage';
  if (actual > requested) return 'overbuy';
  return 'exact';
}

export function reconciliationBoothGroupKey(item: Pick<
  ReconciliationGroupableItem,
  'eventDay' | 'venueName' | 'hallName' | 'boothCode'
>): string {
  return JSON.stringify([
    item.eventDay ?? '',
    (item.venueName ?? '').trim(),
    (item.hallName ?? '').trim(),
    item.boothCode.trim(),
  ]);
}

export function reconciliationGroupItemFromLedgerLine(
  line: ReconciliationLine,
  options?: {
    formal?: FormalReport;
    comparisonKind?: ComparisonKind;
    maxUnitPriceMinor?: number | null;
  },
): ReconciliationGroupableItem<ReconciliationLine> {
  const formal = options?.formal;
  const status = desktopLedgerStatus(line, formal);
  const frozen = desktopLedgerIsFrozen(line, formal);
  const pricing = line.boothPricing;
  const comparisonKind = options?.comparisonKind
    ?? classifyComparison(comparisonFromLedgerLine(line, options?.maxUnitPriceMinor)).kind;
  const effectiveQty = line.proposal ? line.proposal.quantity : line.quantity;

  return {
    id: line.requestId,
    item: line,
    eventDay: line.eventDay,
    dayNumber: line.dayNumber,
    venueName: line.venueName,
    hallName: line.hallName,
    boothCode: line.boothCode,
    boothName: line.boothName ?? null,
    boothInfoUrl: line.boothInfoUrl ?? null,
    customerName: line.customerName,
    buyerId: line.buyerId,
    buyerName: line.buyerName,
    plannedMinor: line.plannedMinor,
    actualMinor: line.actualMinor,
    deltaMinor: line.correctionMinor,
    quantityRequested: line.boothExpenseId || line.unallocatedItemId ? null : line.quantityRequested,
    quantityActual: line.boothExpenseId ? null : effectiveQty,
    resultStatus: line.proposal?.resultStatus ?? line.resultStatus,
    recorded: Boolean(line.purchaseId || line.unallocatedItemId || line.boothExpenseId),
    isPending: status !== '已核对' && status !== '已结算',
    pendingPrice: desktopLedgerMatchesQueue(line, 'price', formal),
    pendingReview: !frozen && status === '待核对',
    pendingCorrection: status === '待确认补正',
    pendingAllocation: !frozen && pricing?.pendingAllocation
      ? {
          groupKey: JSON.stringify([pricing.receiptId, pricing.productKey]),
          candidateCount: pricing.pendingRequestCount,
          productAmountMinor: pricing.productAmountMinor,
          receiptId: pricing.receiptId,
        }
      : null,
    isExpense: Boolean(line.boothExpenseId),
    isUnallocated: Boolean(line.unallocatedItemId),
    comparisonKind,
  };
}

export type FieldGroupItemInput<T> = {
  id: string;
  item: T;
  eventDay: string | null;
  dayNumber?: number | null;
  venueName: string | null;
  hallName: string | null;
  boothCode: string;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  customerName: string | null;
  quantityRequested: number | null;
  referenceUnitPriceMinor: number | null;
  quantityActual: number | null;
  resultStatus?: ReconciliationLine['resultStatus'];
  actualMinor: number | string | bigint | null;
  recorded: boolean;
  pendingPrice?: boolean;
  pendingReview?: boolean;
  pendingCorrection?: boolean;
  pendingAllocation?: ReconciliationGroupedPendingAllocation | null;
  isExpense?: boolean;
  isUnallocated?: boolean;
  comparisonKind: ComparisonKind;
  frozen?: boolean;
};

export function reconciliationGroupItemFromFieldItem<T>(
  input: FieldGroupItemInput<T>,
): ReconciliationGroupableItem<T> {
  const plannedMinor = input.quantityRequested !== null && input.referenceUnitPriceMinor !== null
    ? BigInt(input.quantityRequested) * BigInt(input.referenceUnitPriceMinor)
    : null;
  const pendingAllocation = input.frozen ? null : input.pendingAllocation ?? null;
  const pendingPrice = input.pendingPrice
    ?? (!input.frozen && !pendingAllocation && input.recorded && input.actualMinor === null);
  const pendingReview = input.pendingReview ?? false;
  const pendingCorrection = input.pendingCorrection ?? false;
  const isPending = input.frozen
    ? pendingCorrection
    : !input.recorded || Boolean(pendingAllocation) || pendingPrice || pendingReview || pendingCorrection;

  return {
    id: input.id,
    item: input.item,
    eventDay: input.eventDay,
    dayNumber: input.dayNumber ?? null,
    venueName: input.venueName,
    hallName: input.hallName,
    boothCode: input.boothCode,
    boothName: input.boothName ?? null,
    boothInfoUrl: input.boothInfoUrl ?? null,
    customerName: input.customerName,
    plannedMinor,
    actualMinor: input.actualMinor,
    quantityRequested: input.quantityRequested,
    quantityActual: input.quantityActual,
    resultStatus: input.resultStatus,
    recorded: input.recorded,
    isPending,
    pendingPrice,
    pendingReview,
    pendingCorrection,
    pendingAllocation,
    isExpense: input.isExpense,
    isUnallocated: input.isUnallocated,
    comparisonKind: input.comparisonKind,
  };
}

type FinancialTotals = {
  plannedMinor: bigint | null;
  plannedUnknown: number;
  actualMinor: bigint | null;
  actualUnknown: number;
  deltaMinor: bigint | null;
  deltaUnknown: number;
};

function aggregateFinancials<T>(items: readonly ReconciliationGroupableItem<T>[]): FinancialTotals {
  let plannedKnown = 0n;
  let plannedUnknown = 0;
  let actualKnown = 0n;
  let actualUnknown = 0;
  let actualValues = 0;
  let deltaKnown = 0n;
  let deltaUnknown = 0;
  let deltaValues = 0;

  const pendingAllocGroups = new Map<string, ReconciliationGroupableItem<T>[]>();

  for (const entry of items) {
    const plan = parseMinorBigInt(entry.plannedMinor);
    if (plan === null) plannedUnknown++;
    else plannedKnown += plan;

    if (entry.pendingAllocation) {
      const group = pendingAllocGroups.get(entry.pendingAllocation.groupKey);
      if (group) group.push(entry);
      else pendingAllocGroups.set(entry.pendingAllocation.groupKey, [entry]);
      continue;
    }

    const actual = parseMinorBigInt(entry.actualMinor);
    actualValues++;
    if (actual === null) actualUnknown++;
    else actualKnown += actual;

    deltaValues++;
    if (plan !== null && actual !== null) {
      deltaKnown += actual - plan;
    } else {
      deltaUnknown++;
    }
  }

  // Mirror ledgerTotal: count a pending-allocation product total once only when
  // every candidate belonging to that product is present in this slice.
  for (const candidates of pendingAllocGroups.values()) {
    const info = candidates[0].pendingAllocation!;
    const completeCandidates = candidates.length === info.candidateCount;
    const productAmount = parseMinorBigInt(info.productAmountMinor);
    const allPlansKnown = candidates.every(candidate => parseMinorBigInt(candidate.plannedMinor) !== null);

    actualValues++;
    if (!completeCandidates || productAmount === null) {
      actualUnknown++;
    } else {
      actualKnown += productAmount;
    }

    deltaValues++;
    if (!completeCandidates || productAmount === null || !allPlansKnown) {
      deltaUnknown++;
    } else {
      deltaKnown += productAmount;
      for (const candidate of candidates) {
        deltaKnown -= parseMinorBigInt(candidate.plannedMinor)!;
      }
    }
  }

  return {
    plannedMinor: plannedUnknown > 0 && plannedUnknown === items.length ? null : plannedKnown,
    plannedUnknown,
    actualMinor: actualUnknown > 0 && actualUnknown === actualValues ? null : actualKnown,
    actualUnknown,
    deltaMinor: deltaUnknown > 0 && deltaUnknown === deltaValues ? null : deltaKnown,
    deltaUnknown,
  };
}

function buildGroupLocationLabel(first: ReconciliationGroupableItem): string | null {
  const parts = [
    first.dayNumber ? `第 ${first.dayNumber} 天` : null,
    first.venueName?.trim() || null,
    first.hallName?.trim() || null,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(' · ') : null;
}

function computeAnomalies(counts: {
  pendingAllocationCount: number;
  pendingCorrectionCount: number;
  pendingPriceCount: number;
  pendingReviewCount: number;
  shortageCount: number;
  overbuyCount: number;
  diffCount: number;
  unrecordedCount: number;
}): {
  anomalies: ReconciliationAnomalyKind[];
  anomalyPriority: number;
  primaryAnomalyLabel: string | null;
} {
  const anomalies: ReconciliationAnomalyKind[] = [];
  let priority = 0;
  let primaryLabel: string | null = null;

  const push = (kind: ReconciliationAnomalyKind, weight: number, label: string) => {
    anomalies.push(kind);
    priority += weight;
    if (primaryLabel === null) primaryLabel = label;
  };

  if (counts.pendingAllocationCount > 0) {
    push('pending_allocation', 1000, `待分配 ${counts.pendingAllocationCount}`);
  }
  if (counts.pendingCorrectionCount > 0) {
    push('pending_correction', 500, `待确认补正 ${counts.pendingCorrectionCount}`);
  }
  if (counts.pendingPriceCount > 0) {
    push('pending_price', 300, `待补价 ${counts.pendingPriceCount}`);
  }
  if (counts.pendingReviewCount > 0) {
    push('pending_review', 150, `待核对 ${counts.pendingReviewCount}`);
  }
  if (counts.shortageCount > 0) {
    push('shortage', 80, `少买 ${counts.shortageCount}`);
  }
  if (counts.overbuyCount > 0) {
    push('overbuy', 60, `超买 ${counts.overbuyCount}`);
  }
  if (counts.diffCount > 0 && counts.shortageCount === 0 && counts.overbuyCount === 0) {
    push('diff', 40, `有差异 ${counts.diffCount}`);
  }
  if (counts.unrecordedCount > 0) {
    push('unrecorded', 20, `待记录 ${counts.unrecordedCount}`);
  }

  return { anomalies, anomalyPriority: priority, primaryAnomalyLabel: primaryLabel };
}

type TaskComparison = Pick<ReconciliationGroupableItem, 'id' | 'boothCode' | 'boothName' | 'hallName' | 'customerName'
  | 'quantityActual' | 'quantityRequested' | 'plannedMinor' | 'actualMinor' | 'resultStatus'> & {
  kind: 'task'; itemName: string; plannedUnitMinor: number | null; actualUnitMinor: number | null;
  pendingAllocation: boolean | ReconciliationGroupedPendingAllocation; confirmed: boolean; hasCorrection: boolean;
};

function groupableTask(row: TaskComparison): ReconciliationGroupableItem<TaskComparison> {
  const { pendingAllocation, ...fields } = row;
  const recorded = !pendingAllocation && row.quantityActual != null;
  return { ...fields, item: row, eventDay: null, venueName: null, recorded,
    pendingAllocation: pendingAllocation === true
      ? { groupKey: row.id, candidateCount: 1, productAmountMinor: null } : pendingAllocation || null,
    pendingPrice: recorded && row.actualMinor === null && (row.quantityActual ?? 0) > 0, pendingReview: recorded && !row.confirmed,
    pendingCorrection: row.hasCorrection, comparisonKind: row.quantityActual == null ? 'pending'
      : row.quantityRequested !== row.quantityActual || row.plannedUnitMinor !== row.actualUnitMinor ? 'diff' : 'identical' };
}

export function groupReconciliationItems<T>(items: readonly ReconciliationGroupableItem<T>[], groupBy: ReconciliationGroupBy,
  options?: { sortAnomaliesFirst?: boolean }): ReconciliationGroup<T>[];
export function groupReconciliationItems(items: readonly TaskComparison[], groupBy: ReconciliationGroupBy,
  options?: { sortAnomaliesFirst?: boolean }): ReconciliationGroup<TaskComparison>[];
export function groupReconciliationItems<T>(
  items: readonly (ReconciliationGroupableItem<T> | TaskComparison)[],
  groupBy: ReconciliationGroupBy,
  options?: { sortAnomaliesFirst?: boolean },
): ReconciliationGroup<T | TaskComparison>[] {
  const buckets = new Map<string, ReconciliationGroupableItem<T | TaskComparison>[]>();

  const normalized = items.map(row => ('item' in row ? row : groupableTask(row)));
  const pendingRunnerByGroup = new Map<string, string>();
  if (groupBy === 'runner') {
    for (const entry of normalized) {
      const allocKey = entry.pendingAllocation?.groupKey;
      if (!allocKey) continue;
      const candidateKey = runnerGroupKey(entry);
      const existing = pendingRunnerByGroup.get(allocKey);
      if (!existing || (existing === UNASSIGNED_RUNNER_KEY && candidateKey !== UNASSIGNED_RUNNER_KEY)) {
        pendingRunnerByGroup.set(allocKey, candidateKey);
      }
    }
  }

  for (const entry of normalized) {
    const key = groupBy === 'booth'
      ? reconciliationBoothGroupKey(entry)
      : groupBy === 'customer'
        ? comparisonCustomerKey(entry.customerName)
        : (entry.pendingAllocation ? pendingRunnerByGroup.get(entry.pendingAllocation.groupKey) : undefined) ?? runnerGroupKey(entry);
    const list = buckets.get(key);
    if (list) list.push(entry);
    else buckets.set(key, [entry]);
  }

  const groups: ReconciliationGroup<T | TaskComparison>[] = [];
  for (const [key, bucket] of buckets) {
    const first = bucket[0];
    const financials = aggregateFinancials(bucket);

    let recordedCount = 0;
    let unrecordedCount = 0;
    let pendingPriceCount = 0;
    let pendingReviewCount = 0;
    let pendingCorrectionCount = 0;
    let diffCount = 0;
    let shortageCount = 0;
    let overbuyCount = 0;
    const pendingAllocKeys = new Set<string>();

    for (const entry of bucket) {
      if (entry.recorded) recordedCount++;
      else if (!entry.pendingAllocation) unrecordedCount++;
      if (entry.pendingPrice) pendingPriceCount++;
      if (entry.pendingReview) pendingReviewCount++;
      if (entry.pendingCorrection) pendingCorrectionCount++;
      if (entry.pendingAllocation) pendingAllocKeys.add(entry.pendingAllocation.receiptId ?? entry.pendingAllocation.groupKey);
      if (entry.comparisonKind === 'diff') diffCount++;

      const qtyDiff = reconciliationQuantityDiffKind(entry.quantityRequested, entry.quantityActual);
      if (qtyDiff === 'shortage' || qtyDiff === 'zero' || entry.resultStatus === 'partial') shortageCount++;
      if (qtyDiff === 'overbuy') overbuyCount++;
    }

    const pendingAllocationCount = pendingAllocKeys.size;
    const { anomalies, anomalyPriority, primaryAnomalyLabel } = computeAnomalies({
      pendingAllocationCount,
      pendingCorrectionCount,
      pendingPriceCount,
      pendingReviewCount,
      shortageCount,
      overbuyCount,
      diffCount,
      unrecordedCount,
    });

    const boothName = bucket.find(entry => entry.boothName?.trim())?.boothName?.trim() ?? null;
    const boothInfoUrl = bucket.find(entry => entry.boothInfoUrl?.trim())?.boothInfoUrl?.trim() ?? null;
    const trimmedCustomer = first.customerName?.trim() || null;
    const buyerId = bucket.find(entry => entry.buyerId?.trim())?.buyerId?.trim() ?? null;
    const buyerName = bucket.find(entry => entry.buyerName?.trim())?.buyerName?.trim() ?? null;
    const distinctBooths = new Set(bucket.map(reconciliationBoothGroupKey)).size;

    groups.push({
      key,
      groupBy,
      title: groupBy === 'booth'
        ? (first.boothCode.trim() || '未定位摊位')
        : groupBy === 'customer'
          ? comparisonCustomerLabel(key)
          : (buyerName ?? buyerId ?? '未记录购买人'),
      subtitle: groupBy === 'booth' ? boothName : null,
      locationLabel: groupBy === 'booth' ? buildGroupLocationLabel(first) : null,
      eventDay: groupBy === 'booth' ? first.eventDay : null,
      dayNumber: groupBy === 'booth' ? (first.dayNumber ?? null) : null,
      venueName: groupBy === 'booth' ? first.venueName : null,
      hallName: groupBy === 'booth' ? first.hallName : null,
      boothCode: groupBy === 'booth' ? (first.boothCode.trim() || null) : null,
      boothName: groupBy === 'booth' ? boothName : null,
      boothInfoUrl: groupBy === 'booth' ? boothInfoUrl : null,
      customerKey: groupBy === 'customer' ? key : null,
      customerName: groupBy === 'customer' ? trimmedCustomer : null,
      runnerKey: groupBy === 'runner' ? key : null,
      buyerId: groupBy === 'runner' ? buyerId : null,
      buyerName: groupBy === 'runner' ? buyerName : null,
      boothCount: distinctBooths,
      items: bucket.map(entry => entry.item),
      ...financials,
      itemCount: bucket.length,
      recordedCount,
      unrecordedCount,
      pendingPriceCount,
      pendingReviewCount,
      pendingCorrectionCount,
      pendingAllocationCount,
      diffCount,
      shortageCount,
      overbuyCount,
      hasAnomaly: anomalies.length > 0,
      anomalyPriority,
      anomalies,
      primaryAnomalyLabel,
    });
  }

  const compareNatural = (a: ReconciliationGroup, b: ReconciliationGroup): number => {
    if (groupBy === 'customer') {
      const aUnassigned = a.key === UNASSIGNED_CUSTOMER_KEY;
      const bUnassigned = b.key === UNASSIGNED_CUSTOMER_KEY;
      if (aUnassigned !== bUnassigned) return aUnassigned ? 1 : -1;
      return collator.compare(a.title, b.title);
    }
    if (groupBy === 'runner') {
      const aUnknown = a.key === UNASSIGNED_RUNNER_KEY;
      const bUnknown = b.key === UNASSIGNED_RUNNER_KEY;
      if (aUnknown !== bUnknown) return aUnknown ? 1 : -1;
      const aAmount = a.actualMinor ?? -1n;
      const bAmount = b.actualMinor ?? -1n;
      if (aAmount !== bAmount) return bAmount > aAmount ? 1 : -1;
      return collator.compare(a.title, b.title);
    }
    return collator.compare(a.eventDay ?? '', b.eventDay ?? '')
      || collator.compare(a.venueName ?? '', b.venueName ?? '')
      || collator.compare(a.hallName ?? '', b.hallName ?? '')
      || collator.compare(a.title, b.title);
  };

  groups.sort((a, b) => {
    if (options?.sortAnomaliesFirst && a.anomalyPriority !== b.anomalyPriority) {
      return b.anomalyPriority - a.anomalyPriority;
    }
    return compareNatural(a, b);
  });

  return groups;
}

export function flattenReconciliationGroups<T>(groups: readonly ReconciliationGroup<T>[]): T[] {
  const flat: T[] = [];
  for (const group of groups) {
    for (const item of group.items) flat.push(item);
  }
  return flat;
}

export function countPendingAllocationReceipts(
  items: readonly Pick<ReconciliationGroupableItem, 'pendingAllocation'>[],
): number {
  const receipts = new Set<string>();
  for (const entry of items) {
    if (entry.pendingAllocation) {
      receipts.add(entry.pendingAllocation.receiptId ?? entry.pendingAllocation.groupKey);
    }
  }
  return receipts.size;
}

export function summarizeReconciliationItems<T>(
  items: readonly ReconciliationGroupableItem<T>[],
): ReconciliationOverviewStats {
  const financials = aggregateFinancials(items);
  let recordedCount = 0;
  let unrecordedCount = 0;
  let pendingCount = 0;
  let pendingPriceCount = 0;
  let pendingReviewCount = 0;
  let pendingCorrectionCount = 0;
  let diffCount = 0;
  const allocReceipts = new Set<string>();

  for (const entry of items) {
    if (entry.recorded) recordedCount++;
    else if (!entry.pendingAllocation) unrecordedCount++;
    if (entry.pendingPrice) pendingPriceCount++;
    if (entry.pendingReview) pendingReviewCount++;
    if (entry.pendingCorrection) pendingCorrectionCount++;
    if (entry.comparisonKind === 'diff') diffCount++;
    if (entry.pendingAllocation) {
      allocReceipts.add(entry.pendingAllocation.receiptId ?? entry.pendingAllocation.groupKey);
    }
    const isPending = entry.isPending
      ?? (!entry.recorded || Boolean(entry.pendingAllocation) || entry.pendingPrice || entry.pendingReview || entry.pendingCorrection);
    if (isPending) pendingCount++;
  }

  return {
    planned: financials.plannedMinor,
    actual: financials.actualMinor,
    delta: financials.deltaMinor,
    plannedUnknown: financials.plannedUnknown,
    actualUnknown: financials.actualUnknown,
    deltaUnknown: financials.deltaUnknown,
    totalCount: items.length,
    recordedCount,
    unrecordedCount,
    pendingCount,
    pendingPriceCount,
    pendingReviewCount,
    pendingCorrectionCount,
    pendingAllocationReceiptCount: allocReceipts.size,
    diffCount,
  };
}

export function cycleReconciliationMetricSlot(
  currentKey: ReconciliationMetricKey,
  candidates: readonly ReconciliationMetricKey[],
): ReconciliationMetricKey {
  if (candidates.length === 0) return currentKey;
  const index = candidates.indexOf(currentKey);
  if (index === -1) return candidates[0];
  return candidates[(index + 1) % candidates.length];
}

function unknownCaption(count: number, fallback: string): string {
  return count > 0 ? `${count} 项待定` : fallback;
}

function formatMetricSlotContent(
  metricKey: ReconciliationMetricKey,
  stats: ReconciliationOverviewStats,
  loading: boolean,
): Omit<ReconciliationMetricSlot, 'slotId' | 'metricKey' | 'cycleCandidates'> {
  if (loading) {
    const labels: Record<ReconciliationMetricKey, [string, string | undefined, boolean]> = {
      planned: ['计划金额', '原需求', true],
      actual: ['已记录实付', '现场收据', true],
      delta: ['实际与计划差额', 'vs 计划', true],
      pending: ['待核对与缺项', '结算前置', false],
      diff_count: ['差异项数', 'vs 原需求', false],
      pending_price: ['待补价', '价格缺失', false],
      pending_review: ['待核对', '尚未确认', false],
      unrecorded: ['待记录', '尚未回传', false],
      completion_rate: ['已记录进度', '完成率', false],
    };
    const [label, tag, mono] = labels[metricKey];
    return { label, tag, formattedValue: '—', caption: '读取中…', tone: 'neutral', mono };
  }

  switch (metricKey) {
    case 'planned':
      return {
        label: '计划金额',
        tag: '原需求',
        formattedValue: ledgerMoney(stats.planned),
        caption: unknownCaption(stats.plannedUnknown, '按参考单价计算'),
        tone: 'neutral',
        mono: true,
      };
    case 'actual':
      return {
        label: '已记录实付',
        tag: '现场收据',
        formattedValue: ledgerMoney(stats.actual),
        caption: unknownCaption(stats.actualUnknown, '含分摊与摊位费'),
        tone: 'neutral',
        mono: true,
      };
    case 'delta': {
      const tone: ReconciliationMetricTone = stats.delta === null
        ? 'neutral'
        : stats.delta > 0n
          ? 'positive'
          : stats.delta < 0n
            ? 'negative'
            : 'success';
      return {
        label: '实付差额',
        tag: 'vs 计划',
        formattedValue: formatSignedYenDelta(stats.delta),
        caption: unknownCaption(stats.deltaUnknown, '仅计已知金额'),
        tone,
        mono: true,
      };
    }
    case 'pending':
      return {
        label: '待核对与缺项',
        tag: '结算前置',
        formattedValue: `${stats.pendingCount} 项`,
        caption: stats.pendingCount === 0 ? '当前范围已核对完毕' : '可从左侧队列逐项处理',
        tone: stats.pendingCount === 0 ? 'success' : 'warning',
        mono: false,
      };
    case 'diff_count':
      return {
        label: '差异项数',
        tag: 'vs 原需求',
        formattedValue: `${stats.diffCount} 项`,
        caption: stats.diffCount === 0 ? '已记录项均与计划一致' : '数量、单价或金额变动',
        tone: stats.diffCount > 0 ? 'warning' : 'success',
        mono: false,
      };
    case 'pending_price':
      return {
        label: '待补价',
        tag: '价格缺失',
        formattedValue: `${stats.pendingPriceCount} 项`,
        caption: stats.pendingPriceCount === 0 ? '均已录入金额' : '需补填收据单价',
        tone: stats.pendingPriceCount > 0 ? 'warning' : 'success',
        mono: false,
      };
    case 'pending_review':
      return {
        label: '待核对',
        tag: '尚未确认',
        formattedValue: `${stats.pendingReviewCount} 项`,
        caption: stats.pendingReviewCount === 0 ? '已全部确认' : '等待核对确认',
        tone: stats.pendingReviewCount > 0 ? 'warning' : 'success',
        mono: false,
      };
    case 'unrecorded':
      return {
        label: '待记录',
        tag: '尚未回传',
        formattedValue: `${stats.unrecordedCount} 项`,
        caption: stats.unrecordedCount === 0 ? '均已回传结果' : '等待现场或手动补录',
        tone: stats.unrecordedCount > 0 ? 'warning' : 'success',
        mono: false,
      };
    case 'completion_rate': {
      const percent = stats.totalCount === 0 ? 100 : Math.round((stats.recordedCount / stats.totalCount) * 100);
      return {
        label: '已记录进度',
        tag: '完成率',
        formattedValue: `${percent}%`,
        caption: `${stats.recordedCount} / ${stats.totalCount} 项已记录`,
        tone: stats.totalCount > 0 && stats.recordedCount === stats.totalCount ? 'success' : 'neutral',
        mono: false,
      };
    }
  }
}

export function buildReconciliationMetricSlots(
  stats: ReconciliationOverviewStats,
  options?: {
    slotKeys?: readonly ReconciliationMetricKey[];
    loading?: boolean;
  },
): ReconciliationMetricSlot[] {
  const keys = options?.slotKeys ?? DEFAULT_DESKTOP_METRIC_SLOT_KEYS;
  const loading = Boolean(options?.loading);
  return keys.map((metricKey, index) => {
    const cycleCandidates = DEFAULT_METRIC_SLOT_CANDIDATES[index] ?? [metricKey];
    return {
      slotId: `slot-${index + 1}`,
      metricKey,
      cycleCandidates,
      ...formatMetricSlotContent(metricKey, stats, loading),
    };
  });
}
