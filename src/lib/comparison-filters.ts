// Pure classification and filtering for the purchase comparison ("对照") views.
// Shared by the mobile live page and the desktop reconciliation workspace.

export type ComparisonDiffFilter = 'all' | 'diff-only' | 'identical';
export type ComparisonKind = 'diff' | 'identical' | 'pending';
export type ComparisonDiffReason =
  | 'quantity' | 'price' | 'over-max' | 'status' | 'proposal' | 'amount' | 'expense' | 'unallocated';

/** 'all', a single key, or a multi-select array of keys (empty array = all). */
export type ComparisonDimensionFilter = string | readonly string[];

export type ComparisonFilters = {
  /** 'all', a key produced by `comparisonCustomerKey`, or a list of keys (`[]` means all). */
  customer: ComparisonDimensionFilter;
  /** 'all', a key produced by `comparisonHallKey`, or a list of keys (`[]` means all). */
  hall: ComparisonDimensionFilter;
  diff: ComparisonDiffFilter;
};

export const COMPARISON_ALL = 'all';
export const DEFAULT_COMPARISON_FILTERS: ComparisonFilters = { customer: COMPARISON_ALL, hall: COMPARISON_ALL, diff: 'all' };
export const comparisonDiffLabels: Record<ComparisonDiffFilter, string> = {
  all: '全部', 'diff-only': '仅有差异', identical: '完全一致',
};

/** Normalize a legacy single-select ('all' | key) or multi-select (key[]) filter into unique selected keys. */
export function normalizeComparisonKeys(value: ComparisonDimensionFilter | null | undefined): string[] {
  if (!value || value === COMPARISON_ALL) return [];
  if (typeof value === 'string') return [value];
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const item of value) {
    if (!item || item === COMPARISON_ALL || seen.has(item)) continue;
    seen.add(item);
    keys.push(item);
  }
  return keys;
}

function formatComparisonScopeValues(keys: readonly string[], labelFor: (key: string) => string): string {
  const labels = keys.map(labelFor);
  if (labels.length <= 2) return labels.join('、');
  return `${labels[0]}、${labels[1]} 等 ${labels.length} 项`;
}

const NO_CUSTOMER = 'none';
const NO_HALL = JSON.stringify(['', '']);

export function comparisonCustomerKey(name: string | null | undefined) {
  const text = typeof name === 'string' ? name.trim() : '';
  return text ? 'n:' + text : NO_CUSTOMER;
}

export function comparisonCustomerLabel(key: string) {
  return key === NO_CUSTOMER ? '未指定客户' : key.startsWith('n:') ? key.slice(2) : key;
}

export function comparisonHallKey(venue: string | null | undefined, hall: string | null | undefined) {
  return JSON.stringify([(venue ?? '').trim(), (hall ?? '').trim()]);
}

export function comparisonHallLabel(key: string) {
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts)) {
      return parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' · ') || '未定位展厅';
    }
  } catch { /* Fall through to the raw key. */ }
  return key;
}

export type ComparisonLike = {
  /** Planned quantity from the original demand. */
  requestedQuantity: number | null;
  referenceUnitPriceMinor: number | null;
  maxUnitPriceMinor?: number | null;
  /** True once a purchase result (including unavailable / cancelled) exists. */
  recorded: boolean;
  quantity: number | null;
  unitPriceMinor: number | null;
  amountMinor?: number | string | bigint | null;
  resultStatus: string | null;
  /** A correction proposal is waiting to be confirmed. */
  hasProposal?: boolean;
  /** The line is a booth-level expense with no purchased product. */
  boothExpense?: boolean;
  /** The line is a purchased item that no demand was allocated to. */
  unallocated?: boolean;
  /** Quantity and price are an allocation share of a booth receipt, so line-level amount math is not exact. */
  allocated?: boolean;
  /** Whole-product figures from a booth receipt, when the line belongs to one. */
  productRequestedQuantity?: number | null;
  productQuantity?: number | null;
  productReferenceUnitPriceMinor?: number | null;
  productActualUnitPriceMinor?: number | null;
};

function integer(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : null;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return BigInt(value.trim());
  return null;
}

/**
 * Decide whether a comparison line differs from the original demand.
 *  - diff: quantity, price, over-limit price, non-full result status, a waiting
 *    correction proposal, a manual amount that disagrees with quantity × price,
 *    a booth expense, or an unallocated purchase.
 *  - identical: recorded, and every compared figure matches the plan.
 *  - pending: nothing recorded yet. Neither differing nor identical.
 */
export function classifyComparison(input: ComparisonLike): { kind: ComparisonKind; reasons: ComparisonDiffReason[] } {
  const reasons: ComparisonDiffReason[] = [];
  if (input.unallocated) reasons.push('unallocated');
  if (input.boothExpense) reasons.push('expense');
  if (input.hasProposal) reasons.push('proposal');
  if (input.recorded) {
    const status = input.resultStatus;
    if (status === 'partial' || status === 'unavailable' || status === 'cancelled') reasons.push('status');
    if (input.quantity !== null && input.requestedQuantity !== null && input.quantity !== input.requestedQuantity) reasons.push('quantity');
    const unit = input.unitPriceMinor;
    if (unit !== null && input.referenceUnitPriceMinor !== null && unit !== input.referenceUnitPriceMinor && !input.allocated) reasons.push('price');
    // A receipt line shares one product price; its prorated unit price says nothing about the ceiling.
    const ceilingUnit = input.allocated ? input.productActualUnitPriceMinor ?? null : unit;
    if (ceilingUnit !== null && typeof input.maxUnitPriceMinor === 'number' && ceilingUnit > input.maxUnitPriceMinor) reasons.push('over-max');
    const amount = integer(input.amountMinor);
    if (!input.allocated && amount !== null && input.quantity !== null && unit !== null && input.quantity > 0
      && amount !== BigInt(input.quantity) * BigInt(unit)) reasons.push('amount');
  }
  // Receipt-level product facts are known even while customer allocation is still pending.
  if (typeof input.productRequestedQuantity === 'number' && typeof input.productQuantity === 'number'
    && input.productRequestedQuantity !== input.productQuantity && !reasons.includes('quantity')) reasons.push('quantity');
  if (typeof input.productActualUnitPriceMinor === 'number' && typeof input.productReferenceUnitPriceMinor === 'number'
    && input.productActualUnitPriceMinor !== input.productReferenceUnitPriceMinor && !reasons.includes('price')) reasons.push('price');
  if (input.allocated && !input.recorded && typeof input.productActualUnitPriceMinor === 'number'
    && typeof input.maxUnitPriceMinor === 'number' && input.productActualUnitPriceMinor > input.maxUnitPriceMinor
    && !reasons.includes('over-max')) reasons.push('over-max');
  if (reasons.length) return { kind: 'diff', reasons };
  return { kind: input.recorded ? 'identical' : 'pending', reasons };
}

type LedgerLineLike = {
  boothExpenseId?: string;
  unallocatedItemId?: string;
  boothPricing?: { productQuantity: number; productRequestedQuantity?: number; referenceUnitPriceMinor: number | null;
    actualUnitPriceMinor?: number | null } | undefined;
  quantityRequested: number;
  referencePriceMinor: number | null;
  quantity: number | null;
  unitPriceMinor: number | null;
  actualMinor: string | null;
  resultStatus: string | null;
  proposal: unknown;
};

/** Adapt a reconciliation ledger line (desktop view, settlement review). */
export function comparisonFromLedgerLine(line: LedgerLineLike, maxUnitPriceMinor?: number | null): ComparisonLike {
  const pricing = line.boothPricing;
  return {
    requestedQuantity: line.quantityRequested,
    referenceUnitPriceMinor: line.referencePriceMinor,
    maxUnitPriceMinor,
    recorded: line.resultStatus !== null && line.quantity !== null,
    quantity: line.quantity,
    unitPriceMinor: line.unitPriceMinor,
    amountMinor: line.actualMinor,
    resultStatus: line.resultStatus,
    hasProposal: Boolean(line.proposal),
    boothExpense: Boolean(line.boothExpenseId),
    unallocated: Boolean(line.unallocatedItemId),
    allocated: Boolean(pricing),
    productRequestedQuantity: pricing?.productRequestedQuantity,
    productQuantity: pricing ? pricing.productQuantity : undefined,
    productReferenceUnitPriceMinor: pricing?.referenceUnitPriceMinor,
    productActualUnitPriceMinor: pricing?.actualUnitPriceMinor,
  };
}

type FieldRowLike = { quantityRequested: number; maxUnitPriceMinor: number | null };
type FieldStateLike = {
  purchase: { quantity: number; unitPriceMinor: number | null; amountMinor: number | null; resultStatus: string } | null;
  boothPurchase?: unknown;
};

/** Adapt a live-field task row and its state (mobile comparison cards). */
export function comparisonFromFieldRow(row: FieldRowLike, referenceUnitPriceMinor: number | null,
  state: FieldStateLike | undefined,
  product?: { requestedQuantity?: number; quantity: number; actualUnitPriceMinor?: number | null; referenceUnitPriceMinor?: number | null }): ComparisonLike {
  const purchase = state?.purchase ?? null;
  const allocated = Boolean(state?.boothPurchase);
  return {
    requestedQuantity: row.quantityRequested,
    referenceUnitPriceMinor,
    maxUnitPriceMinor: row.maxUnitPriceMinor,
    recorded: Boolean(purchase),
    quantity: purchase?.quantity ?? null,
    unitPriceMinor: purchase?.unitPriceMinor ?? null,
    amountMinor: purchase?.amountMinor ?? null,
    resultStatus: purchase?.resultStatus ?? null,
    allocated,
    productRequestedQuantity: product?.requestedQuantity,
    productQuantity: product?.quantity,
    productReferenceUnitPriceMinor: product?.referenceUnitPriceMinor,
    productActualUnitPriceMinor: product?.actualUnitPriceMinor,
  };
}

export function matchesComparisonDiff(kind: ComparisonKind, filter: ComparisonDiffFilter) {
  return filter === 'all' || (filter === 'diff-only' ? kind === 'diff' : kind === 'identical');
}

export type ComparisonFilterSubject = {
  customerName: string | null | undefined;
  venueName: string | null | undefined;
  hallName: string | null | undefined;
  kind: ComparisonKind;
};

export function matchesComparisonFilters(subject: ComparisonFilterSubject, filters: ComparisonFilters) {
  const customers = normalizeComparisonKeys(filters.customer);
  const halls = normalizeComparisonKeys(filters.hall);
  return (customers.length === 0 || customers.includes(comparisonCustomerKey(subject.customerName)))
    && (halls.length === 0 || halls.includes(comparisonHallKey(subject.venueName, subject.hallName)))
    && matchesComparisonDiff(subject.kind, filters.diff);
}

export function isComparisonFiltersClean(filters: ComparisonFilters) {
  return normalizeComparisonKeys(filters.customer).length === 0
    && normalizeComparisonKeys(filters.hall).length === 0
    && filters.diff === 'all';
}

/** Build the selectable customer and hall options from the unfiltered subjects. Selected values stay listed. */
export function comparisonFilterOptions(subjects: readonly Pick<ComparisonFilterSubject, 'customerName' | 'venueName' | 'hallName'>[],
  filters: Pick<ComparisonFilters, 'customer' | 'hall'> = DEFAULT_COMPARISON_FILTERS) {
  const customers = new Map<string, number>();
  const halls = new Map<string, number>();
  for (const subject of subjects) {
    const customer = comparisonCustomerKey(subject.customerName);
    customers.set(customer, (customers.get(customer) ?? 0) + 1);
    const hall = comparisonHallKey(subject.venueName, subject.hallName);
    halls.set(hall, (halls.get(hall) ?? 0) + 1);
  }
  for (const selected of normalizeComparisonKeys(filters.customer)) {
    if (!customers.has(selected)) customers.set(selected, 0);
  }
  for (const selected of normalizeComparisonKeys(filters.hall)) {
    if (!halls.has(selected)) halls.set(selected, 0);
  }
  const collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
  const sortedOptions = (counts: Map<string, number>, labelFor: (value: string) => string) =>
    [...counts].map(([value, count]) => ({ value, label: labelFor(value), count }))
      .sort((a, b) => collator.compare(a.label, b.label));
  return { customers: sortedOptions(customers, comparisonCustomerLabel), halls: sortedOptions(halls, comparisonHallLabel) };
}

export function filterComparisonCustomerOptions<T extends { value: string; label: string }>(options: readonly T[], query: string): T[] {
  const search = query.trim().toLowerCase();
  return search ? options.filter(option => option.label.toLowerCase().includes(search)) : [...options];
}

/** Human readable chips for the active filters, in a stable order. Used for the share sheet scope. */
export function comparisonScopeLabels(filters: ComparisonFilters, extra?: { search?: string; purchase?: string }) {
  const labels: { key: string; label: string; tone?: 'accent' | 'warn' }[] = [];
  const customers = normalizeComparisonKeys(filters.customer);
  const halls = normalizeComparisonKeys(filters.hall);
  if (customers.length > 0) {
    labels.push({ key: 'customer', label: '客户：' + formatComparisonScopeValues(customers, comparisonCustomerLabel), tone: 'accent' });
  }
  if (halls.length > 0) {
    labels.push({ key: 'hall', label: '展厅：' + formatComparisonScopeValues(halls, comparisonHallLabel), tone: 'accent' });
  }
  if (filters.diff !== 'all') labels.push({ key: 'diff', label: comparisonDiffLabels[filters.diff], tone: filters.diff === 'diff-only' ? 'warn' : 'accent' });
  if (extra?.purchase) labels.push({ key: 'purchase', label: extra.purchase });
  if (extra?.search?.trim()) labels.push({ key: 'search', label: '搜索：' + extra.search.trim() });
  return labels;
}
