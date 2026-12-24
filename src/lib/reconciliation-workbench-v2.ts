/**
 * Pure, DOM-free domain logic for Wave C4 (Reconciliation Workbench v2 + customizable KPI strip):
 * 1. Account-scoped customizable 4-slot KPI preferences for both Reconciliation & Task Management.
 * 2. Shortage allocation stepper bounds validator (never < 0, never > client demand, total <= bought).
 * 3. Client shortage reason classifier ('short' | 'pending_allocation' | 'floor_unhandled' | 'none')
 *    and client summary card deck builder linking server-verified InkStamp status & #portal= URLs.
 */

import { comparisonCustomerKey } from './comparison-filters.ts';
import { buildCustomerPortalUrl } from './customer-portal/format.ts';
import type { CustomerPortalCustomerRow } from './customer-portal/types.ts';
import { desktopLedgerStatus } from './desktop-reconciliation.ts';
import type { FormalReport } from './field-formal-settlement.ts';
import type { ReconciliationLine } from './field-reconciliation.ts';
import { parseMinorBigInt, type ReconciliationOverviewStats } from './reconciliation-grouped-view.ts';

/* ==================== 1. Customizable 4-Slot KPI Preferences ==================== */

export type CustomKpiSurface = 'reconciliation' | 'tasks';

export type ReconciliationV2KpiKey =
  | 'copies'
  | 'shortage_issues'
  | 'verified_progress'
  | 'total_and_diff'
  | 'planned'
  | 'actual'
  | 'delta'
  | 'pending'
  | 'diff_count'
  | 'pending_price'
  | 'pending_review'
  | 'unrecorded'
  | 'completion_rate';

export type TasksV2KpiKey =
  | 'purchase_progress'
  | 'covered_booths'
  | 'planned_budget'
  | 'assign_or_review'
  | 'unrecorded_count'
  | 'shortage_count'
  | 'customer_count'
  | 'total_copies';

export const RECONCILIATION_V2_KPI_KEYS: readonly ReconciliationV2KpiKey[] = [
  'copies',
  'shortage_issues',
  'verified_progress',
  'total_and_diff',
  'planned',
  'actual',
  'delta',
  'pending',
  'diff_count',
  'pending_price',
  'pending_review',
  'unrecorded',
  'completion_rate',
];

export const TASKS_V2_KPI_KEYS: readonly TasksV2KpiKey[] = [
  'purchase_progress',
  'covered_booths',
  'planned_budget',
  'assign_or_review',
  'unrecorded_count',
  'shortage_count',
  'customer_count',
  'total_copies',
];

export const DEFAULT_RECONCILIATION_V2_KPI_SLOTS: readonly [
  ReconciliationV2KpiKey,
  ReconciliationV2KpiKey,
  ReconciliationV2KpiKey,
  ReconciliationV2KpiKey,
] = ['copies', 'shortage_issues', 'verified_progress', 'total_and_diff'];

export const DEFAULT_TASKS_V2_KPI_SLOTS: readonly [
  TasksV2KpiKey,
  TasksV2KpiKey,
  TasksV2KpiKey,
  TasksV2KpiKey,
] = ['purchase_progress', 'covered_booths', 'planned_budget', 'assign_or_review'];

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export function kpiSlotsStorageKey(userId: string, surface: CustomKpiSurface): string {
  const safeUser = userId.trim() || 'anon';
  return `sokubuy.kpi-slots.v1:${safeUser}:${surface}`;
}

function allowedKeysFor(surface: CustomKpiSurface): readonly string[] {
  return surface === 'reconciliation' ? RECONCILIATION_V2_KPI_KEYS : TASKS_V2_KPI_KEYS;
}

function defaultSlotsFor(surface: CustomKpiSurface): readonly string[] {
  return surface === 'reconciliation' ? DEFAULT_RECONCILIATION_V2_KPI_SLOTS : DEFAULT_TASKS_V2_KPI_SLOTS;
}

export function normalizeCustomKpiSlots<S extends CustomKpiSurface>(
  candidate: unknown,
  surface: S,
): S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[] {
  const allowed = new Set(allowedKeysFor(surface));
  const defaults = defaultSlotsFor(surface);
  const raw = Array.isArray(candidate) ? candidate : [];
  const chosen: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < 4; i += 1) {
    const item = raw[i];
    if (typeof item === 'string' && allowed.has(item) && !seen.has(item)) {
      chosen.push(item);
      seen.add(item);
    } else {
      const fallback = defaults.find(key => !seen.has(key)) ?? allowedKeysFor(surface).find(key => !seen.has(key))!;
      chosen.push(fallback);
      seen.add(fallback);
    }
  }
  return chosen as S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[];
}

export function readCustomKpiSlots<S extends CustomKpiSurface>(
  storage: StorageLike | null | undefined,
  userId: string,
  surface: S,
): S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[] {
  if (!storage) return normalizeCustomKpiSlots(null, surface);
  try {
    const raw = storage.getItem(kpiSlotsStorageKey(userId, surface));
    if (!raw) return normalizeCustomKpiSlots(null, surface);
    return normalizeCustomKpiSlots(JSON.parse(raw), surface);
  } catch {
    return normalizeCustomKpiSlots(null, surface);
  }
}

export function writeCustomKpiSlots<S extends CustomKpiSurface>(
  storage: StorageLike | null | undefined,
  userId: string,
  surface: S,
  slots: readonly string[],
): boolean {
  if (!storage) return false;
  try {
    const normalized = normalizeCustomKpiSlots(slots, surface);
    storage.setItem(kpiSlotsStorageKey(userId, surface), JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

export function setCustomKpiSlot<S extends CustomKpiSurface>(
  current: readonly string[],
  slotIndex: number,
  nextKey: string,
  surface: S,
): S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[] {
  const normalized = normalizeCustomKpiSlots(current, surface) as string[];
  const allowed = allowedKeysFor(surface);
  if (slotIndex < 0 || slotIndex >= 4 || !allowed.includes(nextKey)) {
    return normalized as S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[];
  }
  const existingIdx = normalized.indexOf(nextKey);
  if (existingIdx === slotIndex) {
    return normalized as S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[];
  }
  const next = [...normalized];
  if (existingIdx >= 0) {
    next[existingIdx] = next[slotIndex]!;
  }
  next[slotIndex] = nextKey;
  return next as S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[];
}

export function cycleCustomKpiSlot<S extends CustomKpiSurface>(
  current: readonly string[],
  slotIndex: number,
  surface: S,
): S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[] {
  const normalized = normalizeCustomKpiSlots(current, surface) as string[];
  if (slotIndex < 0 || slotIndex >= 4) {
    return normalized as S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[];
  }
  const allowed = allowedKeysFor(surface);
  const currentKey = normalized[slotIndex]!;
  const otherKeys = new Set(normalized.filter((_, idx) => idx !== slotIndex));
  const start = allowed.indexOf(currentKey);
  for (let offset = 1; offset <= allowed.length; offset += 1) {
    const candidate = allowed[(start + offset) % allowed.length]!;
    if (!otherKeys.has(candidate)) {
      const next = [...normalized];
      next[slotIndex] = candidate;
      return next as S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[];
    }
  }
  return normalized as S extends 'reconciliation' ? ReconciliationV2KpiKey[] : TasksV2KpiKey[];
}

export type KpiKeyForSurface<S extends CustomKpiSurface> =
  S extends 'reconciliation' ? ReconciliationV2KpiKey : TasksV2KpiKey;

export interface KpiPanelPrefs<S extends CustomKpiSurface = CustomKpiSurface> {
  /** Active visible KPI keys in display order (0..4 unique valid keys). */
  slots: KpiKeyForSurface<S>[];
  /** True when the user quietly collapsed the entire KPI strip. */
  collapsed: boolean;
}

export function kpiPanelPrefsStorageKey(userId: string, surface: CustomKpiSurface): string {
  const safeUser = userId.trim() || 'anon';
  return `sokubuy.kpi-panel.v2:${safeUser}:${surface}`;
}

export function defaultKpiPanelPrefs<S extends CustomKpiSurface>(surface: S): KpiPanelPrefs<S> {
  return {
    slots: [...defaultSlotsFor(surface)] as KpiKeyForSurface<S>[],
    collapsed: false,
  };
}

export function normalizeKpiPanelPrefs<S extends CustomKpiSurface>(
  candidate: unknown,
  surface: S,
): KpiPanelPrefs<S> {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return defaultKpiPanelPrefs(surface);
  }
  const obj = candidate as { slots?: unknown; collapsed?: unknown };
  const allowed = new Set(allowedKeysFor(surface));
  const rawSlots = Array.isArray(obj.slots) ? obj.slots : null;
  if (!rawSlots) {
    return {
      slots: [...defaultSlotsFor(surface)] as KpiKeyForSurface<S>[],
      collapsed: obj.collapsed === true,
    };
  }
  const slots: string[] = [];
  const seen = new Set<string>();
  for (const item of rawSlots) {
    if (typeof item === 'string' && allowed.has(item) && !seen.has(item)) {
      slots.push(item);
      seen.add(item);
      if (slots.length >= 4) break;
    }
  }
  return {
    slots: slots as KpiKeyForSurface<S>[],
    collapsed: obj.collapsed === true,
  };
}

export function readKpiPanelPrefs<S extends CustomKpiSurface>(
  storage: StorageLike | null | undefined,
  userId: string,
  surface: S,
): KpiPanelPrefs<S> {
  if (!storage) return defaultKpiPanelPrefs(surface);
  try {
    const rawV2 = storage.getItem(kpiPanelPrefsStorageKey(userId, surface));
    if (rawV2) return normalizeKpiPanelPrefs(JSON.parse(rawV2), surface);
    // Seamlessly inherit legacy 4-slot preferences if present.
    const rawV1 = storage.getItem(kpiSlotsStorageKey(userId, surface));
    if (rawV1) {
      return {
        slots: normalizeCustomKpiSlots(JSON.parse(rawV1), surface) as KpiKeyForSurface<S>[],
        collapsed: false,
      };
    }
  } catch {
    // Corrupt JSON falls back cleanly.
  }
  return defaultKpiPanelPrefs(surface);
}

export function writeKpiPanelPrefs<S extends CustomKpiSurface>(
  storage: StorageLike | null | undefined,
  userId: string,
  surface: S,
  prefs: KpiPanelPrefs<S>,
): boolean {
  if (!storage) return false;
  try {
    const normalized = normalizeKpiPanelPrefs(prefs, surface);
    storage.setItem(kpiPanelPrefsStorageKey(userId, surface), JSON.stringify(normalized));
    return true;
  } catch {
    return false;
  }
}

export function replaceKpiSlotInList<S extends CustomKpiSurface>(
  current: readonly string[],
  slotIndex: number,
  nextKey: string,
  surface: S,
): KpiKeyForSurface<S>[] {
  const allowed = new Set(allowedKeysFor(surface));
  const clean = current.filter((key, idx) => allowed.has(key) && current.indexOf(key) === idx).slice(0, 4);
  if (slotIndex < 0 || slotIndex >= clean.length || !allowed.has(nextKey)) {
    return clean as KpiKeyForSurface<S>[];
  }
  const existingIdx = clean.indexOf(nextKey);
  if (existingIdx === slotIndex) return clean as KpiKeyForSurface<S>[];
  const next = [...clean];
  if (existingIdx >= 0) {
    next[existingIdx] = next[slotIndex]!;
  }
  next[slotIndex] = nextKey;
  return next as KpiKeyForSurface<S>[];
}

export function reorderKpiSlots<T extends string>(slots: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= slots.length || toIndex >= slots.length || fromIndex === toIndex) {
    return [...slots];
  }
  const next = [...slots];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved!);
  return next;
}

export function removeKpiSlot<T extends string>(slots: readonly T[], key: string): T[] {
  return slots.filter(item => item !== key);
}

export function addKpiSlot<S extends CustomKpiSurface>(
  slots: readonly string[],
  key: string,
  surface: S,
  maxSlots = 4,
): KpiKeyForSurface<S>[] {
  const allowed = new Set(allowedKeysFor(surface));
  const clean = slots.filter((item, idx) => allowed.has(item) && slots.indexOf(item) === idx).slice(0, maxSlots);
  if (!allowed.has(key) || clean.includes(key) || clean.length >= maxSlots) {
    return clean as KpiKeyForSurface<S>[];
  }
  return [...clean, key] as KpiKeyForSurface<S>[];
}

export function isKpiPanelPrefsCustomized<S extends CustomKpiSurface>(
  prefs: KpiPanelPrefs<S>,
  surface: S,
): boolean {
  if (prefs.collapsed) return true;
  const defaults = defaultSlotsFor(surface);
  if (prefs.slots.length !== defaults.length) return true;
  return prefs.slots.some((key, idx) => key !== defaults[idx]);
}

/* ==================== 2. Shortage Allocation Stepper Bounds ==================== */

export interface AllocationRequestInput {
  taskId: string;
  customerName: string;
  requested: number;
}

export interface AllocationProductState {
  boughtQty: number;
  requests: readonly AllocationRequestInput[];
  assignedByTaskId: Readonly<Record<string, number>>;
}

export interface AllocationRequestEvaluation {
  taskId: string;
  customerName: string;
  requested: number;
  assigned: number;
  canIncrement: boolean;
  canDecrement: boolean;
}

export interface AllocationProductEvaluation {
  boughtQty: number;
  totalRequested: number;
  totalAssigned: number;
  unallocatedRemaining: number;
  overAllocated: boolean;
  settled: boolean;
  requests: AllocationRequestEvaluation[];
}

export function evaluateAllocationProduct(state: AllocationProductState): AllocationProductEvaluation {
  const boughtQty = Math.max(0, Math.floor(state.boughtQty));
  let totalRequested = 0;
  let totalAssigned = 0;
  const clamped = state.requests.map(req => {
    const requested = Math.max(0, Math.floor(req.requested));
    const raw = state.assignedByTaskId[req.taskId] ?? 0;
    const assigned = Number.isFinite(raw) ? Math.max(0, Math.min(requested, Math.floor(raw))) : 0;
    totalRequested += requested;
    totalAssigned += assigned;
    return { ...req, requested, assigned };
  });
  const unallocatedRemaining = Math.max(0, boughtQty - totalAssigned);
  const overAllocated = totalAssigned > boughtQty;
  const allFulfilled = clamped.every(r => r.assigned >= r.requested);
  const settled = !overAllocated && (unallocatedRemaining === 0 || allFulfilled);

  return {
    boughtQty,
    totalRequested,
    totalAssigned,
    unallocatedRemaining,
    overAllocated,
    settled,
    requests: clamped.map(r => ({
      taskId: r.taskId,
      customerName: r.customerName,
      requested: r.requested,
      assigned: r.assigned,
      canIncrement: !overAllocated && unallocatedRemaining > 0 && r.assigned < r.requested,
      canDecrement: r.assigned > 0,
    })),
  };
}

export function clampAllocationStep(
  state: AllocationProductState,
  taskId: string,
  delta: 1 | -1,
): {
  assignedByTaskId: Record<string, number>;
  nextQty: number;
  unallocatedRemaining: number;
  changed: boolean;
} {
  const evalBefore = evaluateAllocationProduct(state);
  const target = evalBefore.requests.find(r => r.taskId === taskId);
  const baseMap: Record<string, number> = {};
  for (const r of evalBefore.requests) baseMap[r.taskId] = r.assigned;
  if (!target) {
    return {
      assignedByTaskId: baseMap,
      nextQty: 0,
      unallocatedRemaining: evalBefore.unallocatedRemaining,
      changed: false,
    };
  }
  const otherAssigned = evalBefore.totalAssigned - target.assigned;
  const maxForTask = Math.min(target.requested, Math.max(0, evalBefore.boughtQty - otherAssigned));
  const nextQty = Math.max(0, Math.min(maxForTask, target.assigned + delta));
  const changed = nextQty !== target.assigned;
  baseMap[taskId] = nextQty;
  const nextTotal = otherAssigned + nextQty;
  return {
    assignedByTaskId: baseMap,
    nextQty,
    unallocatedRemaining: Math.max(0, evalBefore.boughtQty - nextTotal),
    changed,
  };
}

/* ==================== 3. Shortage Reason Classifier & Client Deck ==================== */

export type ReconciliationGapReason = 'none' | 'short' | 'pending_allocation' | 'floor_unhandled';

export interface ReconciliationLineGap {
  reason: ReconciliationGapReason;
  missingQty: number;
  fulfilledQty: number;
  requestedQty: number;
}

export function classifyReconciliationLineGap(line: ReconciliationLine): ReconciliationLineGap {
  if (line.boothExpenseId || line.unallocatedItemId) {
    return { reason: 'none', missingQty: 0, fulfilledQty: 0, requestedQty: 0 };
  }
  const requestedQty = Math.max(0, line.quantityRequested);
  if (line.boothPricing?.pendingAllocation) {
    return { reason: 'pending_allocation', missingQty: requestedQty, fulfilledQty: 0, requestedQty };
  }
  const effectiveQty = line.proposal ? line.proposal.quantity : line.quantity;
  if (!line.purchaseId || effectiveQty === null || effectiveQty === undefined) {
    return { reason: 'floor_unhandled', missingQty: requestedQty, fulfilledQty: 0, requestedQty };
  }
  const fulfilledQty = Math.max(0, effectiveQty);
  if (fulfilledQty < requestedQty) {
    return { reason: 'short', missingQty: requestedQty - fulfilledQty, fulfilledQty, requestedQty };
  }
  return { reason: 'none', missingQty: 0, fulfilledQty, requestedQty };
}

export const CLIENT_TONES = ['pine', 'sky', 'terracotta', 'indigo', 'plum', 'amber'] as const;
export type ClientAvatarTone = (typeof CLIENT_TONES)[number];

export function stableClientTone(customerKey: string): ClientAvatarTone {
  let hash = 2166136261;
  for (let i = 0; i < customerKey.length; i += 1) {
    hash ^= customerKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return CLIENT_TONES[Math.abs(hash) % CLIENT_TONES.length]!;
}

export interface ClientDeckItemPreview {
  requestId: string;
  boothCode: string;
  itemName: string;
  fulfilledQty: number;
}

export interface ClientReconciliationDeckCard {
  customerKey: string;
  customerName: string | null;
  displayName: string;
  initial: string;
  tone: ClientAvatarTone;
  requestedQty: number;
  fulfilledQty: number;
  shortageQty: number;
  gaps: {
    short: number;
    pending_allocation: number;
    floor_unhandled: number;
  };
  actualMinor: bigint | null;
  plannedMinor: bigint | null;
  deltaMinor: bigint | null;
  itemCount: number;
  confirmedCount: number;
  /** True only when all client lines are server-confirmed/settled with no open floor/allocation gaps. */
  verified: boolean;
  topBoughtItems: ClientDeckItemPreview[];
  moreBoughtCount: number;
  portalUrl: string | null;
}

export interface ReconciliationV2KpiSummary {
  boughtCopies: number;
  requestedCopies: number;
  boothCount: number;
  shortageIssueCount: number;
  floorUnhandledCount: number;
  pendingAllocationCount: number;
  confirmedLineCount: number;
  totalActionableLineCount: number;
  verifiedClientCount: number;
  totalClientCount: number;
  overview: ReconciliationOverviewStats;
}

export function buildPortalUrlMapByCustomerKey(
  customers: readonly CustomerPortalCustomerRow[] | undefined,
  siteOrigin: string,
  sitePathname = '/',
): Map<string, string> {
  const map = new Map<string, string>();
  if (!customers) return map;
  for (const row of customers) {
    const link = row.activeLink;
    if (!link || link.status !== 'active' || !link.token) continue;
    try {
      const url = buildCustomerPortalUrl(siteOrigin, sitePathname, link.token);
      map.set(comparisonCustomerKey(row.customerName), url);
    } catch {
      /* Skip invalid origin/token safely. */
    }
  }
  return map;
}

export function buildClientReconciliationDeck({
  lines,
  formalForDay,
  portalUrlByCustomerKey,
  unspecifiedLabel = '未指定客户',
}: {
  lines: readonly ReconciliationLine[];
  formalForDay: (day: string | null) => FormalReport | undefined;
  portalUrlByCustomerKey?: ReadonlyMap<string, string>;
  unspecifiedLabel?: string;
}): ClientReconciliationDeckCard[] {
  const byKey = new Map<string, {
    customerName: string | null;
    lines: ReconciliationLine[];
  }>();

  for (const line of lines) {
    if (line.boothExpenseId || line.unallocatedItemId) continue;
    const key = comparisonCustomerKey(line.customerName);
    const existing = byKey.get(key);
    if (existing) {
      existing.lines.push(line);
    } else {
      byKey.set(key, { customerName: line.customerName?.trim() || null, lines: [line] });
    }
  }

  const cards: ClientReconciliationDeckCard[] = [];
  for (const [customerKey, group] of byKey) {
    let requestedQty = 0;
    let fulfilledQty = 0;
    const gaps = { short: 0, pending_allocation: 0, floor_unhandled: 0 };
    let actualSum = 0n;
    let actualHasKnown = false;
    let plannedSum = 0n;
    let plannedHasKnown = false;
    let confirmedCount = 0;
    const boughtItems: ClientDeckItemPreview[] = [];

    for (const line of group.lines) {
      const gap = classifyReconciliationLineGap(line);
      requestedQty += gap.requestedQty;
      fulfilledQty += gap.fulfilledQty;
      if (gap.reason !== 'none') gaps[gap.reason] += gap.missingQty;

      const actual = parseMinorBigInt(line.actualMinor);
      if (actual !== null) {
        actualSum += actual;
        actualHasKnown = true;
      }
      const planned = parseMinorBigInt(line.plannedMinor);
      if (planned !== null) {
        plannedSum += planned;
        plannedHasKnown = true;
      }

      const status = desktopLedgerStatus(line, formalForDay(line.eventDay));
      if (status === '已核对' || status === '已结算') confirmedCount += 1;

      if (gap.fulfilledQty > 0) {
        boughtItems.push({
          requestId: line.requestId,
          boothCode: line.boothCode,
          itemName: line.itemName.trim() || line.boothCode,
          fulfilledQty: gap.fulfilledQty,
        });
      }
    }

    const displayName = group.customerName ?? unspecifiedLabel;
    const initial = [...displayName][0] ?? '?';
    const shortageQty = gaps.short + gaps.pending_allocation + gaps.floor_unhandled;
    const itemCount = group.lines.length;
    const verified = itemCount > 0 && confirmedCount === itemCount
      && gaps.pending_allocation === 0 && gaps.floor_unhandled === 0;
    const actualMinor = actualHasKnown ? actualSum : null;
    const plannedMinor = plannedHasKnown ? plannedSum : null;
    const deltaMinor = actualMinor !== null && plannedMinor !== null ? actualMinor - plannedMinor : null;

    cards.push({
      customerKey,
      customerName: group.customerName,
      displayName,
      initial,
      tone: stableClientTone(customerKey),
      requestedQty,
      fulfilledQty,
      shortageQty,
      gaps,
      actualMinor,
      plannedMinor,
      deltaMinor,
      itemCount,
      confirmedCount,
      verified,
      topBoughtItems: boughtItems.slice(0, 4),
      moreBoughtCount: Math.max(0, boughtItems.length - 4),
      portalUrl: portalUrlByCustomerKey?.get(customerKey) ?? null,
    });
  }

  return cards.sort((a, b) => {
    if (a.customerName === null && b.customerName !== null) return 1;
    if (a.customerName !== null && b.customerName === null) return -1;
    return Number((b.actualMinor ?? -1n) - (a.actualMinor ?? -1n))
      || a.displayName.localeCompare(b.displayName, 'zh-Hans', { numeric: true });
  });
}

export function summarizeReconciliationV2Kpis({
  lines,
  overview,
  clientDeck,
  formalForDay,
}: {
  lines: readonly ReconciliationLine[];
  overview: ReconciliationOverviewStats;
  clientDeck: readonly ClientReconciliationDeckCard[];
  formalForDay: (day: string | null) => FormalReport | undefined;
}): ReconciliationV2KpiSummary {
  let boughtCopies = 0;
  let requestedCopies = 0;
  let shortageIssueCount = 0;
  let floorUnhandledCount = 0;
  let confirmedLineCount = 0;
  let totalActionableLineCount = 0;
  const boothKeys = new Set<string>();

  for (const line of lines) {
    if (line.boothCode) boothKeys.add(`${line.eventDay ?? ''}|${line.hallName ?? ''}|${line.boothCode}`);
    if (line.boothExpenseId || line.unallocatedItemId) continue;
    totalActionableLineCount += 1;
    const gap = classifyReconciliationLineGap(line);
    boughtCopies += gap.fulfilledQty;
    requestedCopies += gap.requestedQty;
    if (gap.reason === 'short' || gap.reason === 'pending_allocation') shortageIssueCount += 1;
    if (gap.reason === 'floor_unhandled') floorUnhandledCount += 1;
    const status = desktopLedgerStatus(line, formalForDay(line.eventDay));
    if (status === '已核对' || status === '已结算') confirmedLineCount += 1;
  }

  return {
    boughtCopies,
    requestedCopies,
    boothCount: boothKeys.size,
    shortageIssueCount: shortageIssueCount + overview.pendingPriceCount + overview.pendingCorrectionCount,
    floorUnhandledCount,
    pendingAllocationCount: overview.pendingAllocationReceiptCount,
    confirmedLineCount,
    totalActionableLineCount,
    verifiedClientCount: clientDeck.filter(c => c.verified).length,
    totalClientCount: clientDeck.length,
    overview,
  };
}
