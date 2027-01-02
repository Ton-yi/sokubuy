import { formatBoothCodeForDisplay, normalizeBoothText } from '../domain/booths.ts';
import type { CloudDemandTask } from './cloud-demand.ts';
import type { EventMapRow } from './event-maps.ts';
import type { FieldTaskState } from './field-operations.ts';

export const purchaseFilters = [
  ['all', '全部状态'],
  ['pending', '待处理'],
  ['purchased', '买全'],
  ['partial', '少货'],
  ['unavailable', '无货'],
  ['cancelled', '已取消'],
] as const;

export type PurchaseFilter = typeof purchaseFilters[number][0];
export type PurchaseStatusKey = Exclude<PurchaseFilter, 'all'>;
export type PurchaseStatusFilterMode = 'include' | 'exclude';
export type PurchaseStatusFilter = Partial<Record<PurchaseStatusKey, PurchaseStatusFilterMode>>;
export type PurchaseFilterValue = PurchaseFilter | PurchaseStatusFilter;

const statusOptions = purchaseFilters.filter(option => option[0] !== 'all');

export function cyclePurchaseStatusFilter(current: PurchaseStatusFilter | undefined, status: PurchaseStatusKey): PurchaseStatusFilter | undefined {
  const next = { ...current };
  if (next[status] === 'exclude') {
    delete next[status];
    return Object.keys(next).length ? next : undefined;
  }
  next[status] = next[status] === 'include' ? 'exclude' : 'include';
  return next;
}

export function isPurchaseStatusFilterEmpty(filter: PurchaseFilterValue | undefined): boolean {
  if (!filter) return true;
  if (typeof filter === 'string') return filter === 'all';
  return !statusOptions.some(([key]) => filter[key] === 'include' || filter[key] === 'exclude');
}

export function matchesPurchaseFilterValue(matchesSingle: (key: PurchaseStatusKey) => boolean, filter: PurchaseFilterValue | undefined): boolean {
  if (!filter || filter === 'all') return true;
  if (typeof filter === 'string') return matchesSingle(filter);
  const includes = statusOptions.filter(([key]) => filter[key] === 'include');
  const excludes = statusOptions.filter(([key]) => filter[key] === 'exclude');
  return (!includes.length || includes.some(([key]) => matchesSingle(key)))
    && !excludes.some(([key]) => matchesSingle(key));
}

export function matchesUnallocatedPurchaseFilter(quantity: number, filter: PurchaseFilterValue | undefined): boolean {
  return matchesPurchaseFilterValue(key => key === (quantity > 0 ? 'purchased' : 'unavailable'), filter);
}

export function purchaseStatusFilterSummary(filter: PurchaseFilterValue | undefined): string | undefined {
  if (!filter || filter === 'all') return undefined;
  if (typeof filter === 'string') return statusOptions.find(([key]) => key === filter)?.[1];
  const labels = (mode: PurchaseStatusFilterMode) =>
    statusOptions.filter(([key]) => filter[key] === mode).map(([, label]) => label).join('、');
  const included = labels('include');
  const excluded = labels('exclude');
  return [included, excluded && '排除' + excluded].filter(Boolean).join(' · ') || undefined;
}

export function filterFieldDayRows<T extends Pick<CloudDemandTask, 'eventDay' | 'eventMapId'>>(
  rows: readonly T[],
  { selectedDay, activeMap, maps, activityDay, mapId }: {
    selectedDay: string | null;
    activeMap?: Pick<EventMapRow, 'id'>;
    maps: readonly Pick<EventMapRow, 'id' | 'event_day'>[];
    activityDay?: string | null;
    mapId: string;
  },
): T[] {
  if (selectedDay) {
    const dayMapIds = new Set(maps.filter(map => map.event_day === selectedDay).map(map => map.id));
    dayMapIds.add(mapId);
    return rows.filter(row => row.eventDay === selectedDay || (row.eventDay == null && dayMapIds.has(row.eventMapId)));
  }
  if (activeMap || activityDay === null) return rows.filter(row => row.eventDay == null);
  return rows.filter(row => row.eventMapId === mapId);
}

export function fieldTodoCandidates<T extends Pick<CloudDemandTask, 'eventMapId'>>(
  rows: readonly T[], dayRows: readonly T[], { mapId, dayWithoutMap, inDeferred, searchTerms, assignedToMe, purchaseFilter }: {
    mapId: string;
    dayWithoutMap?: string;
    inDeferred: boolean;
    searchTerms: readonly string[];
    assignedToMe: boolean;
    purchaseFilter?: PurchaseFilterValue;
  },
): readonly T[] {
  if (inDeferred || dayWithoutMap || searchTerms.length || assignedToMe) return dayRows;
  const mapScopedStatus = typeof purchaseFilter === 'string'
    ? purchaseFilter === 'pending'
    : isPurchaseStatusFilterEmpty(purchaseFilter) || (purchaseFilter?.pending === 'include' && Object.keys(purchaseFilter).length === 1);
  if (!mapScopedStatus) return dayRows;
  return dayRows.filter(row => row.eventMapId === mapId);
}

const normalizeSearch = (value: string) => normalizeBoothText(value).toLowerCase();

/** Search both spellings independently of the event's display preference. */
export function boothCodeSearchVariants(code: string): string[] {
  const normalized = normalizeBoothText(code);
  return [code, formatBoothCodeForDisplay(normalized, false), formatBoothCodeForDisplay(normalized, true)];
}

export function taskSearchTerms(query: string): string[] {
  const text = normalizeSearch(query).trim();
  return text ? text.split(/\s+/) : [];
}

export function matchesTaskSearch(terms: readonly string[], values: readonly (string | null | undefined)[]): boolean {
  if (!terms.length) return true;
  const fields = values.filter((value): value is string => Boolean(value)).map(normalizeSearch);
  return terms.every(term => {
    if (fields.some(value => value.includes(term))) return true;
    if (!/\d/.test(term)) return false;
    // Keep the original substring search (also used for notes and comments).
    // Only fold whole booth-shaped values when the literal search misses.
    const compact = formatBoothCodeForDisplay(term, false);
    return fields.some(value => formatBoothCodeForDisplay(value, false).includes(compact));
  });
}

type PurchaseState = Pick<FieldTaskState, 'executionStatus' | 'resultStatus' | 'provisional' | 'purchase' | 'boothPurchase'>;
type SearchableBooth = { rows: readonly Pick<CloudDemandTask, 'taskId' | 'quantityRequested' | 'executionStatus' | 'resultStatus'>[] };

function memberAwaitsAllocation(state?: PurchaseState) {
  const receipt = state?.boothPurchase;
  return receipt?.memberPendingAllocation ?? receipt?.pendingAllocation ?? false;
}

function rowPurchaseResult(row: Pick<CloudDemandTask, 'resultStatus'>, state?: PurchaseState) {
  if (memberAwaitsAllocation(state)) return 'partial';
  return state?.purchase?.resultStatus ?? state?.provisional ?? state?.resultStatus ?? row.resultStatus;
}

export function boothPurchaseResult(group: SearchableBooth, states: ReadonlyMap<string, PurchaseState> | undefined): CloudDemandTask['resultStatus'] {
  // Reconciliation filters individual customer rows. The booth card classifies the combined goods.
  const results = group.rows.map(row => {
    const state = states?.get(row.taskId);
    const result = rowPurchaseResult(row, state);
    if (!state?.purchase || memberAwaitsAllocation(state) || result === 'cancelled') return result;
    const bought = state.purchase.quantity;
    if (bought === 0) return 'unavailable';
    return bought < row.quantityRequested || state.purchase.resultStatus === 'partial' || state.boothPurchase?.outcome === 'partial'
      ? 'partial' : 'purchased';
  });
  if (!results.length || results.includes('not_recorded')) return 'not_recorded';
  if (results.every(result => result === 'cancelled')) return 'cancelled';
  if (results.every(result => result === 'purchased')) return 'purchased';
  if (results.every(result => result === 'unavailable' || result === 'cancelled')) return 'unavailable';
  return 'partial';
}

export function matchesBoothPurchaseFilter(group: SearchableBooth, states: ReadonlyMap<string, PurchaseState> | undefined, filter: PurchaseFilterValue | undefined): boolean {
  let result: ReturnType<typeof boothPurchaseResult> | undefined;
  return matchesPurchaseFilterValue(key => {
    if (key === 'pending') return group.rows.some(row => (states?.get(row.taskId)?.executionStatus ?? row.executionStatus) !== 'done');
    result ??= boothPurchaseResult(group, states);
    return result === key;
  }, filter);
}

export function matchesFieldTask(
  row: Pick<CloudDemandTask, 'boothCode' | 'boothName' | 'joinedBoothCodes' | 'itemName' | 'customerName' | 'hallName' | 'venueName' | 'note' | 'boothCustomerNote' | 'boothTaskNote' | 'executionStatus' | 'resultStatus'>,
  state: PurchaseState | undefined,
  terms: readonly string[],
  status: PurchaseFilterValue | undefined,
  comments: readonly string[] = [],
): boolean {
  const boothPurchase = state?.boothPurchase;
  if (!matchesPurchaseFilterValue(key => key === 'pending'
    ? (state?.executionStatus ?? row.executionStatus) !== 'done'
    : rowPurchaseResult(row, state) === key, status)) return false;
  return matchesTaskSearch(terms, [row.boothCode, ...(row.joinedBoothCodes ?? []), row.boothName, row.itemName, row.customerName, row.hallName, row.venueName,
    row.note, row.boothCustomerNote, row.boothTaskNote?.text, state?.purchase?.note, boothPurchase?.note, ...comments]);
}
