import { highestPriority, type DemandPriority, type EventPriorityMode } from '../domain/priority.ts';
import { normalizeProductName } from '../domain/product-names.ts';
import { taskCatalogImages } from './field-task-images.ts';
import type { PurchaseStatusKey } from './field-task-search.ts';
import { managedTaskStatus, taskBoothGroup, type ManagedTask } from './task-management.ts';
import { hasUnresolvedBoothPurchase, resolveBoothAggregateStatus } from './task-management-gallery.ts';

export const BOOTH_CUSTOMER_TONES = ['emerald', 'violet', 'terracotta', 'sky', 'rose', 'amber'] as const;
export type BoothCustomerTone = (typeof BOOTH_CUSTOMER_TONES)[number];
export type BoothCustomerBadge = { key: string; name: string; initial: string; tone: BoothCustomerTone };

export type BoothCardSummary = {
  highestPriority?: DemandPriority;
  hasOshinagaki: boolean;
  status: PurchaseStatusKey;
  assignees: string[];
  customers: BoothCustomerBadge[];
  itemCount: number;
  totalQuantity: number;
  knownTotalMinor: number;
  pricedCount: number;
  unpricedCount: number;
};

export type DisplayedTaskOverview = {
  boothCount: number;
  itemCount: number;
  totalQuantity: number;
  knownTotalMinor: number;
  pricedCount: number;
  unpricedCount: number;
};

const normalizeProductKey = (name: string) => {
  const trimmed = name.normalize('NFKC').trim();
  return trimmed ? normalizeProductName(trimmed) : '__productless__';
};

/** Deterministic OKLCH runner/customer tone keyed by normalized customer name. */
export function customerAvatarTone(name: string): BoothCustomerTone {
  const normalized = name.normalize('NFKC').trim().toLowerCase();
  if (!normalized) return 'emerald';
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return BOOTH_CUSTOMER_TONES[(hash >>> 0) % BOOTH_CUSTOMER_TONES.length];
}

export function customerAvatarInitial(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const first = Array.from(trimmed)[0] ?? '?';
  return /^[a-z]$/.test(first) ? first.toUpperCase() : first;
}

export function summarizeBoothCard(
  tasks: readonly ManagedTask[],
  options: {
    memberNames?: ReadonlyMap<string, string>;
    priorityMode: EventPriorityMode;
    assignmentEnabled: boolean;
    fallbackMemberLabel?: string;
    unspecifiedCustomerLabel?: string;
  },
): BoothCardSummary {
  const { memberNames, priorityMode, assignmentEnabled, fallbackMemberLabel = '成员', unspecifiedCustomerLabel = '未指定客户' } = options;
  const statuses: PurchaseStatusKey[] = [];
  const priorities: DemandPriority[] = [];
  const assigneeIds = new Set<string>();
  const productKeys = new Set<string>();
  const customerMap = new Map<string, BoothCustomerBadge>();
  let hasOshinagaki = false;
  let totalQuantity = 0;
  let knownTotalMinor = 0;
  let pricedCount = 0;
  let unpricedCount = 0;

  for (const task of tasks) {
    const { row, state } = task;
    statuses.push(managedTaskStatus(task));
    if (row.priority) priorities.push(row.priority);
    productKeys.add(normalizeProductKey(row.itemName));
    if (!hasOshinagaki && taskCatalogImages(row).length > 0) hasOshinagaki = true;
    if (assignmentEnabled) {
      for (const id of state.assigneeIds ?? []) assigneeIds.add(id);
    }
    const rawName = row.customerName?.trim() ?? '';
    const customerKey = rawName ? rawName.normalize('NFKC').toLowerCase() : '__unspecified__';
    if (!customerMap.has(customerKey)) {
      const displayName = rawName || unspecifiedCustomerLabel;
      customerMap.set(customerKey, {
        key: customerKey,
        name: displayName,
        initial: customerAvatarInitial(displayName),
        tone: customerAvatarTone(displayName),
      });
    }
    const qty = Number.isFinite(row.quantityRequested) && row.quantityRequested > 0 ? row.quantityRequested : 0;
    totalQuantity += qty;
    if (typeof row.referenceUnitPriceMinor === 'number' && Number.isFinite(row.referenceUnitPriceMinor)) {
      knownTotalMinor += row.referenceUnitPriceMinor * qty;
      pricedCount += 1;
    } else {
      unpricedCount += 1;
    }
  }

  return {
    highestPriority: priorityMode === 'off' ? undefined : highestPriority(priorities),
    hasOshinagaki,
    status: resolveBoothAggregateStatus(statuses, hasUnresolvedBoothPurchase(tasks)),
    assignees: [...assigneeIds].map(id => memberNames?.get(id) ?? fallbackMemberLabel),
    customers: [...customerMap.values()],
    itemCount: productKeys.size,
    totalQuantity,
    knownTotalMinor,
    pricedCount,
    unpricedCount,
  };
}

export function summarizeDisplayedOverview(tasks: readonly ManagedTask[], boothCount: number): DisplayedTaskOverview {
  const boothProducts = new Set<string>();
  let totalQuantity = 0;
  let knownTotalMinor = 0;
  let pricedCount = 0;
  let unpricedCount = 0;
  for (const { row } of tasks) {
    boothProducts.add(`${taskBoothGroup(row)}\u0000${normalizeProductKey(row.itemName)}`);
    const qty = Number.isFinite(row.quantityRequested) && row.quantityRequested > 0 ? row.quantityRequested : 0;
    totalQuantity += qty;
    if (typeof row.referenceUnitPriceMinor === 'number' && Number.isFinite(row.referenceUnitPriceMinor)) {
      knownTotalMinor += row.referenceUnitPriceMinor * qty;
      pricedCount += 1;
    } else {
      unpricedCount += 1;
    }
  }
  return { boothCount, itemCount: boothProducts.size, totalQuantity, knownTotalMinor, pricedCount, unpricedCount };
}

/** Computes the effective collapsed set where every booth starts collapsed unless listed in `expandedBoothIds`. */
export function resolveDefaultCollapsedSet(
  boothIds: readonly string[],
  expandedBoothIds: ReadonlySet<string>,
  collapsedCustomerIds: ReadonlySet<string>,
): Set<string> {
  const next = new Set<string>(collapsedCustomerIds);
  for (const id of boothIds) if (id && !expandedBoothIds.has(id)) next.add(id);
  return next;
}
