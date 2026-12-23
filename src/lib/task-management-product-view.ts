import { comparePriority, highestPriority, isDemandPriority, type DemandPriority, type EventPriorityMode } from '../domain/priority.ts';
import { normalizeProductName } from '../domain/product-names.ts';
import { formatBoothProductReferencePrice, formatReferencePriceRange } from './booth-product-catalog.ts';
import type { FieldDemandImage } from './cloud-demand.ts';
import { normalizeCustomerName } from './customer-selection-memory.ts';
import type { BoothPurchaseSummary } from './field-booth-purchase.ts';
import { suggestedPurchasePrice } from './field-booth-todos.ts';
import { taskProductImages } from './field-task-images.ts';
import type { PurchaseFilter } from './field-task-search.ts';
import type { TaskEntryBooth, TaskEntryHall } from './task-entry.ts';
import { buildAdaptiveTaskGroups } from './task-management-adaptive.ts';
import { customerGroupKey } from './task-management-stage-8l.ts';
import { managedTaskStatus, sortManagedTasks, type ManagedTask } from './task-management.ts';

export type TaskManagementListViewMode = 'tasks' | 'products' | 'gallery';
export const TASK_LIST_VIEW_MODE_STORAGE_KEY = 'sokubuy:task-management:list-view-mode';
export const PRODUCTLESS_DISPLAY_LABEL = '纯摊位任务';
export const UNNAMED_CUSTOMER_LABEL = '未指定客户';

export type TaskProductAllocation = {
  taskId: string; customerName: string; quantityRequested: number; purchasedQuantity: number;
  status: Exclude<PurchaseFilter, 'all'>; priority: DemandPriority; pendingAllocation: boolean; task: ManagedTask;
};
export type TaskProductProgressStatus = 'pending' | 'partial' | 'purchased' | 'unavailable' | 'cancelled';
export type TaskProductSummaryRow = {
  id: string; key: string; displayName: string; isProductless: boolean; unitLabel: string;
  thumbnailImage: FieldDemandImage | null; images: readonly FieldDemandImage[];
  referenceUnitPriceMinor: number | null; referencePrices: readonly number[]; priceConflict: boolean; unpricedCount: number;
  taskCount: number; totalRequested: number; totalPurchased: number; unallocatedPurchased: number;
  recordedCount: number; pendingCount: number; completedCount: number; partialCount: number;
  unavailableCount: number; cancelledCount: number; hasPendingAllocation: boolean;
  progressStatus: TaskProductProgressStatus; highestPriority: DemandPriority | undefined;
  allocations: readonly TaskProductAllocation[];
};
export type TaskProductSummaryBoothGroup = {
  id: string; code: string; boothName?: string | null; boothInfoUrl?: string | null; booth?: TaskEntryBooth;
  joined: boolean; unmatched: boolean; representativeTask: ManagedTask;
  taskCount: number; recordedTaskCount: number; customerCount: number; productCount: number;
  totalRequested: number; totalPurchased: number; highestPriority: DemandPriority | undefined;
  products: readonly TaskProductSummaryRow[];
};
export type TaskProductSummaryHallGroup = {
  id: string; name: string; venueName: string; hall?: TaskEntryHall; prefixes?: string; emptyStatus: string;
  taskCount: number; productCount: number; booths: readonly TaskProductSummaryBoothGroup[];
};
export type TaskProductSummaryDayGroup = { day: string | null; halls: readonly TaskProductSummaryHallGroup[] };
export type TaskProductSummaryStats = { boothCount: number; productCount: number; taskCount: number; totalRequested: number; totalPurchased: number };
export type TaskProductPriceDisplay = { label: string; tone: 'priced' | 'free' | 'pending' | 'conflict'; hint?: string };

const nameOrder = new Intl.Collator('zh-Hans', { numeric: true });
const asciiCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const safeQty = (v: number | null | undefined) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.trunc(v) : 0);
const validPrice = (v: number | null | undefined) => (v != null && Number.isSafeInteger(v) && v >= 0 ? v : null);
const taskPriority = (v: unknown): DemandPriority => (isDemandPriority(v) ? v : 'normal');
const normalizeKey = (name: string) => { const t = name.normalize('NFKC').trim(); return t ? normalizeProductName(t) : ''; };

export function readTaskListViewMode(storage?: Pick<Storage, 'getItem'> | null): TaskManagementListViewMode {
  try {
    const stored = storage?.getItem(TASK_LIST_VIEW_MODE_STORAGE_KEY);
    return stored === 'products' || stored === 'gallery' ? stored : 'tasks';
  } catch { return 'tasks'; }
}

export function writeTaskListViewMode(storage: Pick<Storage, 'setItem'> | null | undefined, mode: TaskManagementListViewMode): boolean {
  try { storage?.setItem(TASK_LIST_VIEW_MODE_STORAGE_KEY, mode); return Boolean(storage); } catch { return false; }
}

type Variant = { value: string; count: number; minId: string };
function bumpVariant(map: Map<string, Variant>, value: string, taskId: string) {
  const cur = map.get(value);
  if (!cur) map.set(value, { value, count: 1, minId: taskId });
  else { cur.count += 1; if (asciiCompare(taskId, cur.minId) < 0) cur.minId = taskId; }
}
function pickVariant(map: Map<string, Variant>, fallback: string): string {
  if (!map.size) return fallback;
  return [...map.values()].sort((a, b) => b.count - a.count || asciiCompare(a.minId, b.minId) || asciiCompare(a.value, b.value))[0].value;
}

function matchReceiptLine(receipt: BoothPurchaseSummary, normalizedKey: string) {
  if (receipt.memberProductKey) {
    const exact = receipt.products.find(line => line.key === receipt.memberProductKey);
    if (exact) return exact;
  }
  return receipt.products.find(line => {
    try {
      const tuple: unknown = JSON.parse(line.key);
      return Array.isArray(tuple) && typeof tuple[0] === 'string' && normalizeKey(tuple[0]) === normalizedKey;
    } catch { return false; }
  });
}

function resolveProgressStatus(
  c: Pick<TaskProductSummaryRow, 'taskCount' | 'recordedCount' | 'pendingCount' | 'completedCount' | 'partialCount' | 'unavailableCount' | 'cancelledCount' | 'totalRequested' | 'totalPurchased' | 'unallocatedPurchased' | 'hasPendingAllocation'>,
): TaskProductProgressStatus {
  if (c.recordedCount === 0 && !c.hasPendingAllocation && c.unallocatedPurchased === 0) return 'pending';
  if (c.partialCount === 0 && !c.hasPendingAllocation && c.unallocatedPurchased === 0 && (c.completedCount === c.taskCount
    || (c.totalRequested > 0 && c.totalPurchased >= c.totalRequested
      && c.pendingCount === 0 && c.unavailableCount === 0 && c.cancelledCount === 0))) return 'purchased';
  if (c.totalPurchased === 0 && c.unallocatedPurchased === 0 && c.pendingCount === 0 && c.partialCount === 0
    && !c.hasPendingAllocation && c.unavailableCount + c.cancelledCount === c.taskCount) {
    return c.cancelledCount === c.taskCount ? 'cancelled' : 'unavailable';
  }
  return 'partial';
}

export function aggregateBoothProducts(
  tasks: readonly ManagedTask[],
  boothGroupId: string,
  options?: { priorityMode?: EventPriorityMode },
): TaskProductSummaryRow[] {
  const buckets = new Map<string, {
    key: string; isProductless: boolean; names: Map<string, Variant>; units: Map<string, Variant>;
    prices: Set<number>; unpricedCount: number; images: FieldDemandImage[]; imageKeys: Set<string>;
    totalRequested: number; totalPurchased: number; unallocatedPurchased: number; countedReceipts: Set<string>;
    counts: Record<Exclude<PurchaseFilter, 'all'>, number>;
    hasPendingAllocation: boolean; priorities: DemandPriority[]; allocations: TaskProductAllocation[];
  }>();
  const sortByPriority = options?.priorityMode !== 'off';

  for (const task of tasks) {
    const { row, state } = task;
    const key = normalizeKey(row.itemName);
    let b = buckets.get(key);
    if (!b) {
      b = {
        key, isProductless: key === '', names: new Map(), units: new Map(), prices: new Set(), unpricedCount: 0,
        images: [], imageKeys: new Set(), totalRequested: 0, totalPurchased: 0, unallocatedPurchased: 0, countedReceipts: new Set(),
        counts: { pending: 0, purchased: 0, partial: 0, unavailable: 0, cancelled: 0 },
        hasPendingAllocation: false, priorities: [], allocations: [],
      };
      buckets.set(key, b);
    }
    if (row.itemName.trim()) bumpVariant(b.names, row.itemName.trim(), row.taskId);
    bumpVariant(b.units, row.unitLabel?.trim() || '件', row.taskId);
    const price = validPrice(suggestedPurchasePrice(row));
    if (price === null) b.unpricedCount += 1;
    else b.prices.add(price);

    for (const img of taskProductImages(row)) {
      const imgKey = img.path?.trim() ? `path:${img.path.trim()}` : img.url?.trim() ? `url:${img.url.trim()}` : '';
      if (imgKey && !b.imageKeys.has(imgKey)) { b.imageKeys.add(imgKey); b.images.push(img); }
    }

    const status = managedTaskStatus(task);
    const requested = safeQty(row.quantityRequested);
    const purchased = state.purchase != null ? safeQty(state.purchase.quantity) : 0;
    const pendingAlloc = state.purchase == null && Boolean(state.boothPurchase?.memberPendingAllocation || state.boothPurchase?.pendingAllocation);
    b.totalRequested += requested;
    if (state.purchase != null) {
      b.totalPurchased += purchased;
    } else if (state.boothPurchase) {
      const line = matchReceiptLine(state.boothPurchase, key);
      const rk = line ? `${state.boothPurchase.id}::${line.key}` : '';
      if (line && !b.countedReceipts.has(rk)) { b.countedReceipts.add(rk); b.unallocatedPurchased += safeQty(line.quantity); }
    }
    if (pendingAlloc) b.hasPendingAllocation = true;
    b.counts[status] += 1;

    const priority = taskPriority(row.priority);
    b.priorities.push(priority);
    b.allocations.push({
      taskId: row.taskId, customerName: normalizeCustomerName(row.customerName) || UNNAMED_CUSTOMER_LABEL,
      quantityRequested: requested, purchasedQuantity: purchased, status, priority, pendingAllocation: pendingAlloc, task,
    });
  }

  return [...buckets.values()].map((b): TaskProductSummaryRow => {
    const referencePrices = [...b.prices].sort((x, y) => x - y);
    const taskCount = b.allocations.length;
    const recordedCount = taskCount - b.counts.pending;
    b.allocations.sort((x, y) => {
      if (sortByPriority) { const d = comparePriority(x.priority, y.priority); if (d !== 0) return d; }
      return Number(x.customerName === UNNAMED_CUSTOMER_LABEL) - Number(y.customerName === UNNAMED_CUSTOMER_LABEL)
        || nameOrder.compare(x.customerName, y.customerName) || asciiCompare(x.taskId, y.taskId);
    });
    const base = {
      taskCount, totalRequested: b.totalRequested, totalPurchased: b.totalPurchased, unallocatedPurchased: b.unallocatedPurchased,
      recordedCount, pendingCount: b.counts.pending, completedCount: b.counts.purchased, partialCount: b.counts.partial,
      unavailableCount: b.counts.unavailable, cancelledCount: b.counts.cancelled, hasPendingAllocation: b.hasPendingAllocation,
    };
    return {
      id: JSON.stringify([boothGroupId, b.key]), key: b.key, isProductless: b.isProductless,
      displayName: b.isProductless ? PRODUCTLESS_DISPLAY_LABEL : pickVariant(b.names, PRODUCTLESS_DISPLAY_LABEL),
      unitLabel: pickVariant(b.units, '件'), thumbnailImage: b.images[0] ?? null, images: b.images,
      referenceUnitPriceMinor: referencePrices.length === 1 ? referencePrices[0] : null,
      referencePrices, priceConflict: referencePrices.length > 1, unpricedCount: b.unpricedCount,
      ...base, progressStatus: resolveProgressStatus(base),
      highestPriority: highestPriority(b.priorities), allocations: b.allocations,
    };
  }).sort((x, y) => Number(x.isProductless) - Number(y.isProductless) || nameOrder.compare(x.displayName, y.displayName) || asciiCompare(x.key, y.key));
}

export function buildTaskProductSummaryGroups(
  tasks: readonly ManagedTask[],
  halls: readonly TaskEntryHall[] = [],
  showEmptyHalls = false,
  options?: { priorityMode?: EventPriorityMode },
): TaskProductSummaryDayGroup[] {
  return buildAdaptiveTaskGroups([...tasks].sort(sortManagedTasks), halls, showEmptyHalls).map(dayGroup => ({
    day: dayGroup.day,
    halls: dayGroup.halls.map(hall => {
      const booths: TaskProductSummaryBoothGroup[] = hall.booths.map(booth => {
        const boothTasks = booth.customers.flatMap(c => c.tasks);
        const products = aggregateBoothProducts(boothTasks, booth.id, options);
        return {
          id: booth.id, code: booth.code, boothName: booth.boothName, boothInfoUrl: booth.boothInfoUrl,
          booth: booth.booth, joined: booth.joined, unmatched: booth.unmatched, representativeTask: boothTasks[0],
          taskCount: booth.count, recordedTaskCount: booth.recorded,
          customerCount: new Set(boothTasks.map(({ row }) => customerGroupKey(row))).size,
          productCount: products.length,
          totalRequested: products.reduce((s, item) => s + item.totalRequested, 0),
          totalPurchased: products.reduce((s, item) => s + item.totalPurchased, 0),
          highestPriority: highestPriority(boothTasks.map(({ row }) => taskPriority(row.priority))),
          products,
        };
      });
      return {
        id: hall.id, name: hall.name, venueName: hall.venueName, hall: hall.hall,
        prefixes: hall.prefixes, emptyStatus: hall.emptyStatus, taskCount: hall.count,
        productCount: booths.reduce((s, b) => s + b.productCount, 0), booths,
      };
    }),
  }));
}

export function summarizeTaskProductGroups(days: readonly TaskProductSummaryDayGroup[]): TaskProductSummaryStats {
  let boothCount = 0, productCount = 0, taskCount = 0, totalRequested = 0, totalPurchased = 0;
  for (const day of days) for (const hall of day.halls) for (const booth of hall.booths) {
    boothCount += 1; productCount += booth.productCount; taskCount += booth.taskCount;
    totalRequested += booth.totalRequested; totalPurchased += booth.totalPurchased;
  }
  return { boothCount, productCount, taskCount, totalRequested, totalPurchased };
}

export function collectProductSummaryCollapsibleBoothIds(days: readonly TaskProductSummaryDayGroup[]): string[] {
  return days.flatMap(day => day.halls.flatMap(hall => hall.booths.map(booth => booth.id)));
}

export function formatProductReferencePriceDisplay(
  product: Pick<TaskProductSummaryRow, 'referenceUnitPriceMinor' | 'referencePrices' | 'priceConflict' | 'unpricedCount'>,
): TaskProductPriceDisplay {
  const unpriced = product.unpricedCount > 0 ? `含 ${product.unpricedCount} 项待补价` : undefined;
  if (product.priceConflict && product.referencePrices.length > 1) {
    return { label: formatReferencePriceRange(product.referencePrices), tone: 'conflict', hint: unpriced ? `参考价不一 · ${unpriced}` : '参考价不一' };
  }
  if (product.referenceUnitPriceMinor === 0) return { label: '¥0 無料', tone: 'free', ...(unpriced ? { hint: unpriced } : {}) };
  if (product.referenceUnitPriceMinor !== null) {
    return { label: formatBoothProductReferencePrice(product.referenceUnitPriceMinor), tone: 'priced', ...(unpriced ? { hint: unpriced } : {}) };
  }
  return { label: '待补价', tone: 'pending' };
}

export function formatProductProgressLabel(
  p: Pick<TaskProductSummaryRow, 'totalRequested' | 'totalPurchased' | 'recordedCount' | 'pendingCount' | 'partialCount' | 'unavailableCount' | 'cancelledCount' | 'taskCount' | 'hasPendingAllocation' | 'unitLabel'> & { unallocatedPurchased?: number },
): string {
  const unit = p.unitLabel || '件';
  const unalloc = p.unallocatedPurchased ?? 0;
  if (p.recordedCount === 0 && p.totalPurchased === 0 && !p.hasPendingAllocation && unalloc === 0) return `共需 ${p.totalRequested} ${unit}`;
  if (p.totalPurchased === 0 && unalloc === 0 && p.pendingCount === 0 && p.partialCount === 0
    && !p.hasPendingAllocation && p.unavailableCount + p.cancelledCount === p.taskCount) {
    return `${p.cancelledCount === p.taskCount ? '已取消' : '无货'} · 共需 ${p.totalRequested} ${unit}`;
  }
  const pendingSuffix = p.hasPendingAllocation || unalloc > 0
    ? (unalloc > 0 ? ` · 待分配（摊位共 ${unalloc} ${unit}）` : ' · 待分配')
    : '';
  if (p.totalPurchased === 0 && pendingSuffix) return `共需 ${p.totalRequested} ${unit}${pendingSuffix}`;
  return `已购 ${p.totalPurchased} / 共需 ${p.totalRequested} ${unit}${pendingSuffix}`;
}
