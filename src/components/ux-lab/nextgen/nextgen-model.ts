import { NEXTGEN_CLIENTS } from './nextgen-fixtures.ts';
import type {
  NextgenAiCropItem,
  NextgenBroadcastEntry,
  NextgenClientRef,
  NextgenClientSettlement,
  NextgenCommandAlert,
  NextgenFieldBooth,
  NextgenFieldItem,
  NextgenHallDayMatrixRow,
  NextgenHallHeat,
  NextgenMapBoothCell,
  NextgenStudioId,
  NextgenTaskCard,
  PriorityTier,
  ThreeStateOutcome,
} from './nextgen-types.ts';

export const NEXTGEN_STUDIO_ORDER: readonly NextgenStudioId[] = [
  'command',
  'studio',
  'maps',
  'tasks',
  'field',
  'settlement',
] as const;

export const NEXTGEN_RELATIVE_PRESETS = [10, 15, 20, 30, 45, 60, 90, 120] as const;

/** Proven production 3-state click cycle (FieldBoothPurchaseEditor.tsx): 全 → 无 → 少 → 全. */
export const NEXT_THREE_STATE: Record<ThreeStateOutcome, ThreeStateOutcome> = {
  bought: 'soldout',
  soldout: 'partial',
  partial: 'bought',
};

export function cycleFieldItemOutcome(item: NextgenFieldItem): NextgenFieldItem {
  if (item.state !== 'bought' && item.state !== 'soldout' && item.state !== 'partial') {
    return applyFieldItemAction(item, 'bought');
  }
  let next = NEXT_THREE_STATE[item.state];
  // A 1-copy item cannot be partially bought; skip 'partial' directly to 'bought'.
  if (next === 'partial' && item.requestedQty < 2) next = 'bought';
  return applyFieldItemAction(item, next);
}

/** Computes overall completion ratio and live metrics across all halls (Studio 1). */
export function summarizeHallProgress(halls: readonly NextgenHallHeat[]) {
  let total = 0;
  let done = 0;
  let deferred = 0;
  let shortage = 0;
  let runners = 0;
  for (const h of halls) {
    total += h.totalTasks;
    done += h.doneTasks;
    deferred += h.deferredTasks;
    shortage += h.shortageTasks;
    runners += h.runnersOnFloor;
  }
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return { total, done, deferred, shortage, runners, pct };
}

export function createHallBroadcast(
  targetHallId: string,
  message: string,
  recipients: number,
  timeClock = '10:38',
): NextgenBroadcastEntry | null {
  const clean = message.trim();
  if (!clean) return null;
  return {
    id: `bc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    targetHallId,
    message: clean,
    timeClock,
    recipients: Math.max(1, recipients),
  };
}

export function acknowledgeCommandAlert(
  alerts: readonly NextgenCommandAlert[],
  alertId: string,
): NextgenCommandAlert[] {
  return alerts.map(a => (a.id === alertId ? { ...a, acknowledged: true } : a));
}

export function normalizeEventSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'event-slug';
}

export function buildEventShortUrl(slug: string): string {
  return `https://s.bbeday.cc/e/${normalizeEventSlug(slug)}`;
}

export function formatBoothCodePreview(
  cell: Pick<NextgenMapBoothCell, 'block' | 'num' | 'half'>,
  hallPrefix: string,
  delimiter: '-' | '/' | '・' | ' ',
): string {
  const cleanPrefix = hallPrefix.trim();
  const core = `${cell.block}${delimiter}${cell.num}${cell.half}`;
  return cleanPrefix ? `${cleanPrefix}${core}` : core;
}

export function toggleDayHallOverride(
  rows: readonly NextgenHallDayMatrixRow[],
  hallId: string,
  dayId: string,
  overrideName: string,
): NextgenHallDayMatrixRow[] {
  return rows.map(row => {
    if (row.hallId !== hallId) return row;
    const current = row.dayOverrides[dayId];
    return { ...row, dayOverrides: { ...row.dayOverrides, [dayId]: current ? null : overrideName } };
  });
}

export function shouldSimplifyDayHallSelectors(dayCount: number, hallCount: number): boolean {
  return dayCount <= 1 && hallCount <= 1;
}

export function filterTaskHubCards(
  tasks: readonly NextgenTaskCard[],
  filters: { query: string; hallId: string; priority: PriorityTier | 'ALL' },
): NextgenTaskCard[] {
  const q = filters.query.trim().toLowerCase();
  return tasks.filter(task => {
    if (filters.hallId !== 'ALL' && task.hallId !== filters.hallId) return false;
    if (filters.priority !== 'ALL' && task.priority !== filters.priority) return false;
    if (!q) return true;
    const hay = `${task.boothCode} ${task.circleName} ${task.assigneeName ?? ''} ${task.tags.join(' ')} ${task.noteZh} ${task.noteJa} ${task.noteEn}`.toLowerCase();
    return hay.includes(q);
  });
}

export function computeAiAllocationSummary(items: readonly NextgenAiCropItem[]) {
  let selectedCount = 0;
  let totalCopies = 0;
  let totalJpy = 0;
  const perClient: Record<string, { copies: number; jpy: number }> = {};

  for (const item of items) {
    if (!item.selected) continue;
    selectedCount += 1;
    for (const [clientId, qty] of Object.entries(item.allocations)) {
      if (qty <= 0) continue;
      totalCopies += qty;
      totalJpy += qty * item.priceJpy;
      const prev = perClient[clientId] ?? { copies: 0, jpy: 0 };
      perClient[clientId] = { copies: prev.copies + qty, jpy: prev.jpy + qty * item.priceJpy };
    }
  }
  return { selectedCount, totalCopies, totalJpy, perClient };
}

/** Computes aggregate field progress using ONLY recorded boughtQty (never client splits). */
export function computeBoothFieldStats(booth: NextgenFieldBooth) {
  let totalItems = booth.items.length;
  let resolvedItems = 0;
  let requestedCopies = 0;
  let fulfilledCopies = 0;
  let subtotalJpy = 0;
  let expectedJpy = 0;

  for (const item of booth.items) {
    if (item.state === 'bought' || item.state === 'partial' || item.state === 'soldout') {
      resolvedItems += 1;
    }
    requestedCopies += item.requestedQty;
    fulfilledCopies += item.boughtQty;
    subtotalJpy += item.boughtQty * item.unitPriceJpy;
    expectedJpy += item.requestedQty * (item.referencePriceJpy ?? item.unitPriceJpy);
  }
  return { totalItems, resolvedItems, requestedCopies, fulfilledCopies, subtotalJpy, expectedJpy };
}

/**
 * Derives the real production booth-level 全 / 少 / 无 outcome (FieldBoothPurchaseEditor.tsx).
 * An untouched booth defaults to 'bought' (全) so one tap on "确认全买" settles the whole booth;
 * stepping any item down flips the booth outcome to 'partial' (少), and all-zero flips to 'soldout' (无).
 */
export function deriveBoothThreeState(items: readonly NextgenFieldItem[]): ThreeStateOutcome {
  if (items.length === 0) return 'bought';
  if (items.every(item => item.state === 'soldout')) return 'soldout';
  if (items.some(item => item.state === 'partial' || item.state === 'soldout')) return 'partial';
  return 'bought';
}

export function setFieldItemUnitPrice(item: NextgenFieldItem, unitPriceJpy: number): NextgenFieldItem {
  const safe = Math.max(0, Math.min(999_999, Math.round(Number.isFinite(unitPriceJpy) ? unitPriceJpy : item.unitPriceJpy)));
  return { ...item, referencePriceJpy: item.referencePriceJpy ?? item.unitPriceJpy, unitPriceJpy: safe };
}

/**
 * Field-floor purchase recording (Studio 5): records ONLY item state & boughtQty.
 * Never invents per-client partial allocations; full bought fills all splits, partial leaves
 * client splits unallocated (0) for post-event reconciliation in Studio 6!
 */
export function applyFieldItemAction(
  item: NextgenFieldItem,
  action: 'bought' | 'partial' | 'soldout' | 'deferred' | 'pending',
): NextgenFieldItem {
  if (action === 'bought') {
    return {
      ...item,
      state: 'bought',
      boughtQty: item.requestedQty,
      splits: item.splits.map(s => ({ ...s, fulfilled: s.requested })),
    };
  }
  if (action === 'soldout' || action === 'deferred' || action === 'pending') {
    return {
      ...item,
      state: action,
      boughtQty: 0,
      splits: item.splits.map(s => ({ ...s, fulfilled: 0 })),
    };
  }
  const nextQty = item.boughtQty > 0 && item.boughtQty < item.requestedQty
    ? item.boughtQty
    : Math.max(1, item.requestedQty - 1);
  return {
    ...item,
    state: 'partial',
    boughtQty: Math.min(item.requestedQty - 1, Math.max(1, nextQty)),
    // Never invent per-client partial allocation on the floor; defer to reconciliation.
    splits: item.splits.map(s => ({ ...s, fulfilled: 0 })),
  };
}

/** Adjusts actual bought quantity on the field floor and auto-derives 全 / 少 / 无 state. */
export function setFieldItemBoughtQty(item: NextgenFieldItem, nextQty: number): NextgenFieldItem {
  const clamped = Math.max(0, Math.min(item.requestedQty, Math.round(nextQty)));
  if (clamped === item.requestedQty) return applyFieldItemAction(item, 'bought');
  if (clamped === 0) return applyFieldItemAction(item, 'soldout');
  return {
    ...item,
    state: 'partial',
    boughtQty: clamped,
    splits: item.splits.map(s => ({ ...s, fulfilled: 0 })),
  };
}

function parseClockMinutes(clock: string): number {
  const [hStr, mStr] = clock.split(':');
  return Number(hStr) * 60 + Number(mStr);
}

function formatClockMinutes(totalMin: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 55, totalMin));
  const h = String(Math.floor(clamped / 60)).padStart(2, '0');
  const m = String(clamped % 60).padStart(2, '0');
  return `${h}:${m}`;
}

export function computeNextgenRelativeClock(options: {
  nowClock: string;
  offsetMinutes: number;
  minClock?: string;
  maxClock?: string;
  stepMinutes?: number;
}): { targetClock: string; clamped: boolean; effectiveOffset: number } {
  const { nowClock, offsetMinutes, minClock = '10:30', maxClock = '16:30', stepMinutes = 5 } = options;
  const nowM = parseClockMinutes(nowClock);
  const minM = parseClockMinutes(minClock);
  const maxM = parseClockMinutes(maxClock);
  const baseM = Math.max(nowM, minM);
  const raw = baseM + Math.max(0, offsetMinutes);
  const aligned = Math.ceil(raw / stepMinutes) * stepMinutes;
  const targetM = Math.min(maxM, Math.max(minM, aligned));
  return {
    targetClock: formatClockMinutes(targetM),
    clamped: targetM !== aligned,
    effectiveOffset: Math.max(0, targetM - baseM),
  };
}

/** Aggregates per-client reconciliation ledgers directly from live field booths (Studio 6). */
export function buildClientSettlementSummaries(
  booths: readonly NextgenFieldBooth[],
  verifiedIds: ReadonlySet<string>,
  clients: readonly NextgenClientRef[] = NEXTGEN_CLIENTS,
): NextgenClientSettlement[] {
  return clients.map(client => {
    let requestedQty = 0;
    let fulfilledQty = 0;
    let pendingAllocQty = 0;
    let totalJpy = 0;
    const lines: NextgenClientSettlement['lines'] = [];

    for (const booth of booths) {
      for (const item of booth.items) {
        const split = item.splits.find(s => s.clientId === client.id);
        if (!split || split.requested <= 0) continue;
        const allocatedTotal = item.splits.reduce((sum, s) => sum + s.fulfilled, 0);
        const pendingAllocation = item.state === 'partial' && item.boughtQty > 0 && allocatedTotal < item.boughtQty;
        requestedQty += split.requested;
        fulfilledQty += split.fulfilled;
        if (pendingAllocation && split.fulfilled < split.requested) pendingAllocQty += split.requested - split.fulfilled;
        totalJpy += split.fulfilled * item.unitPriceJpy;
        lines.push({
          boothId: booth.id,
          boothCode: booth.boothCode,
          circleName: booth.circleName,
          palette: booth.palette,
          motif: booth.motif,
          itemName: item.name,
          requested: split.requested,
          fulfilled: split.fulfilled,
          pendingAllocation,
          unitPriceJpy: item.unitPriceJpy,
        });
      }
    }

    return {
      client,
      requestedQty,
      fulfilledQty,
      shortageQty: Math.max(0, requestedQty - fulfilledQty),
      pendingAllocQty,
      totalJpy,
      verified: verifiedIds.has(client.id),
      lines,
    };
  });
}
