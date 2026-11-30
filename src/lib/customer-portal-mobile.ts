import { defaultPriorityForAllowed, type DemandPriority } from '../domain/priority.ts';
import { compareMapPrefixes } from '../domain/map-order.ts';
import { resolveBoothInfoUrl } from './booth-info-url.ts';
import type { CustomerPortalFieldPolicy, CustomerPortalTaskSummary } from './customer-portal.ts';
import type { TaskEntryBooth, TaskEntryHall } from './task-entry.ts';
import type { ManagedTask } from './task-management.ts';

export const MOBILE_PORTAL_MEDIA_QUERY = '(max-width: 859px)';
export function isPortalSheetOpen(kind: 'none' | 'task' | 'booth' | 'add', hasDetail: boolean) {
  return kind !== 'none' && hasDetail;
}

export function resolvePortalScene(matchesMobileQuery: boolean) {
  return matchesMobileQuery ? 'expressive' : 'crisp';
}

const nameOrder = new Intl.Collator('zh-Hans', { numeric: true });
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });

export function activePortalSecondaryFilters(day: string, hall: string) {
  return Number(Boolean(day)) + Number(Boolean(hall));
}

export function compactPortalSummary(summary: CustomerPortalTaskSummary) {
  const amount = (minor: bigint | null) => minor === null ? '—' : yen.format(minor);
  return {
    count: `需求 ${summary.total} 项 · ${summary.boothCount} 摊`,
    progress: summary.total ? Math.round(100 * summary.recorded / summary.total) : 0,
    planned: `预算 ${amount(summary.plannedMinor)}`,
    actual: `实付 ${amount(summary.actualMinor)}`,
  };
}

export function blankProduct(id: number) {
  return { id, name: '', quantity: '1', price: '', cap: '' };
}

export function initialPortalPriority(mode: CustomerPortalFieldPolicy['priority'], allowedPriorities?: readonly DemandPriority[]): DemandPriority | '' {
  return mode === 'optional' && allowedPriorities?.length !== 0 ? defaultPriorityForAllowed(allowedPriorities ?? []) : '';
}

export function nextPortalAddDraft(day: string | null, hallId: string, productId: number, policy: CustomerPortalFieldPolicy) {
  return {
    day, hallId, boothValue: '', products: [blankProduct(productId)], nextId: productId + 1,
    priority: initialPortalPriority(policy.priority, policy.allowedPriorities), note: '', demandImages: [] as string[],
    attempt: undefined, error: '', dirty: false, submitting: false,
  };
}

export type MobileBooth = {
  id: string;
  code: string;
  booth?: TaskEntryBooth;
  name?: string | null;
  infoUrl?: string | null;
  joined: boolean;
  joinedBoothCodes?: readonly string[];
  tasks: ManagedTask[];
  recorded: number;
};

type MobileHall = {
  id: string;
  name: string;
  venue: string;
  hall?: TaskEntryHall;
  count: number;
  booths: MobileBooth[];
};

function compareBooths(a: MobileBooth, b: MobileBooth) {
  if (a.booth && b.booth) return compareMapPrefixes(a.booth.prefix, b.booth.prefix)
    || a.booth.number - b.booth.number || nameOrder.compare(a.booth.suffix, b.booth.suffix);
  if (a.booth || b.booth) return a.booth ? -1 : 1;
  return nameOrder.compare(a.code, b.code);
}

// Match TaskManagementGroups' location precedence, including ambiguous same-name halls.
export function groupPortalMobileTasks(tasks: readonly ManagedTask[], catalogHalls: readonly TaskEntryHall[] = []) {
  const byBooth = new Map<string, { hall: TaskEntryHall; booth: TaskEntryBooth }>();
  const byMap = new Map<string, TaskEntryHall>();
  const byName = new Map<string, TaskEntryHall | null>();
  for (const hall of catalogHalls) {
    const key = JSON.stringify([hall.day, hall.venueName, hall.name]);
    byName.set(key, byName.has(key) ? null : hall);
    if (hall.mapId) byMap.set(hall.mapId, hall);
    for (const booth of hall.booths) byBooth.set(booth.id, { hall, booth });
  }
  const days = new Map<string | null, Map<string, MobileHall>>();
  const booths = new Map<string, MobileBooth>();
  for (const task of tasks) {
    const { row } = task;
    const day = row.eventDay ?? null;
    const location = byBooth.get(row.joinedBoothIds?.[0] ?? row.eventBoothId);
    const applied = location?.hall ?? byMap.get(row.eventMapId)
      ?? byName.get(JSON.stringify([day, row.venueName, row.hallName])) ?? undefined;
    const name = applied?.name ?? row.hallName;
    const venue = applied?.venueName ?? row.venueName;
    const id = JSON.stringify([day, applied?.id, venue, name]);
    let halls = days.get(day);
    if (!halls) { halls = new Map(); days.set(day, halls); }
    let hall = halls.get(id);
    if (!hall) {
      hall = { id, venue, name, hall: applied, count: 0, booths: [] };
      halls.set(id, hall);
    }
    hall.count++;
    const boothId = JSON.stringify([id, row.eventBoothId || row.taskId]);
    let booth = booths.get(boothId);
    if (!booth) {
      booth = { id: boothId, code: row.boothCode, booth: location?.booth, joined: Boolean(row.joinedBoothIds),
        joinedBoothCodes: row.joinedBoothCodes, tasks: [], recorded: 0 };
      booths.set(boothId, booth);
      hall.booths.push(booth);
    }
    booth.name ||= row.boothName;
    booth.infoUrl ||= resolveBoothInfoUrl(row) ?? (Object.hasOwn(row, 'boothInfoUrl') ? null
      : resolveBoothInfoUrl(row.joinedBoothIds ? location?.booth.joinedBooth : location?.booth));
    booth.tasks.push(task);
    if (task.state.resultStatus !== 'not_recorded') booth.recorded++;
  }
  return [...days].sort(([a], [b]) => (a ?? '\uffff').localeCompare(b ?? '\uffff')).map(([day, halls]) => ({
    day, halls: [...halls.values()].sort((a, b) => nameOrder.compare(a.venue, b.venue) || nameOrder.compare(a.name, b.name))
      .map(hall => ({ ...hall, booths: hall.booths.sort(compareBooths) })),
  }));
}
