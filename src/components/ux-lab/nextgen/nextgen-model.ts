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

/** Appends a cross-hall dispatch broadcast entry and optionally acknowledges linked alert (Studio 1). */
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

/** Sanitizes a custom event slug into clean URL-safe ASCII kebab-case (Studio 2). */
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

/** Formats booth code preview with chosen delimiter and half-space suffix (Studio 3). */
export function formatBoothCodePreview(
  cell: Pick<NextgenMapBoothCell, 'block' | 'num' | 'half'>,
  hallPrefix: string,
  delimiter: '-' | '/' | '・' | ' ',
): string {
  const cleanPrefix = hallPrefix.trim();
  const core = `${cell.block}${delimiter}${cell.num}${cell.half}`;
  return cleanPrefix ? `${cleanPrefix}${core}` : core;
}

/** Toggles a per-day map override vs cross-day shared template (Studio 3). */
export function toggleDayHallOverride(
  rows: readonly NextgenHallDayMatrixRow[],
  hallId: string,
  dayId: string,
  overrideName: string,
): NextgenHallDayMatrixRow[] {
  return rows.map(row => {
    if (row.hallId !== hallId) return row;
    const current = row.dayOverrides[dayId];
    return {
      ...row,
      dayOverrides: {
        ...row.dayOverrides,
        [dayId]: current ? null : overrideName,
      },
    };
  });
}

/** Single-day + single-hall events automatically simplify redundant selectors (Studio 4). */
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
    const hay = `${task.boothCode} ${task.circleName} ${task.tags.join(' ')} ${task.noteZh} ${task.noteJa} ${task.noteEn}`.toLowerCase();
    return hay.includes(q);
  });
}

/** Computes aggregate runner totals from selected AI cropped items & multi-client allocations (Studio 4). */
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

/** Computes item & copy progress for a high-density 10+ item booth (Studio 5). */
export function computeBoothFieldStats(booth: NextgenFieldBooth) {
  let totalItems = booth.items.length;
  let resolvedItems = 0;
  let requestedCopies = 0;
  let fulfilledCopies = 0;
  let subtotalJpy = 0;

  for (const item of booth.items) {
    if (item.state === 'bought' || item.state === 'partial' || item.state === 'soldout') {
      resolvedItems += 1;
    }
    for (const sp of item.splits) {
      requestedCopies += sp.requested;
      fulfilledCopies += sp.fulfilled;
      subtotalJpy += sp.fulfilled * item.unitPriceJpy;
    }
  }
  return { totalItems, resolvedItems, requestedCopies, fulfilledCopies, subtotalJpy };
}

/** Applies a quick state action (bought / partial / soldout / deferred / pending) to one booth item (Studio 5). */
export function applyFieldItemAction(
  item: NextgenFieldItem,
  action: 'bought' | 'partial' | 'soldout' | 'deferred' | 'pending',
): NextgenFieldItem {
  if (action === 'bought') {
    return { ...item, state: 'bought', splits: item.splits.map(s => ({ ...s, fulfilled: s.requested })) };
  }
  if (action === 'soldout' || action === 'deferred' || action === 'pending') {
    return { ...item, state: action, splits: item.splits.map(s => ({ ...s, fulfilled: 0 })) };
  }
  // Partial purchases require explicit per-client quantities from the operator (never invent client allocations).
  return item;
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

/** Computes Tokyo reminder clock for relative deferral chips & stepper clamped inside event window (Studio 5). */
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
    let totalJpy = 0;
    const lines: NextgenClientSettlement['lines'] = [];

    for (const booth of booths) {
      for (const item of booth.items) {
        const split = item.splits.find(s => s.clientId === client.id);
        if (!split || split.requested <= 0) continue;
        requestedQty += split.requested;
        fulfilledQty += split.fulfilled;
        totalJpy += split.fulfilled * item.unitPriceJpy;
        lines.push({
          boothCode: booth.boothCode,
          circleName: booth.circleName,
          itemName: item.name,
          requested: split.requested,
          fulfilled: split.fulfilled,
          unitPriceJpy: item.unitPriceJpy,
        });
      }
    }

    return {
      client,
      requestedQty,
      fulfilledQty,
      shortageQty: Math.max(0, requestedQty - fulfilledQty),
      totalJpy,
      verified: verifiedIds.has(client.id),
      lines,
    };
  });
}
