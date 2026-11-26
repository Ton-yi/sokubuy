import { normalizeBoothText } from '../domain/booths.ts';
import type { CloudDemandTask } from './cloud-demand.ts';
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

export function fieldTodoCandidates<T extends Pick<CloudDemandTask, 'eventMapId'>>(
  rows: readonly T[], dayRows: readonly T[], { mapId, dayWithoutMap, inDeferred, searchTerms, assignedToMe, purchaseFilter }: {
    mapId: string;
    dayWithoutMap?: string;
    inDeferred: boolean;
    searchTerms: readonly string[];
    assignedToMe: boolean;
    purchaseFilter?: PurchaseFilter;
  },
): readonly T[] {
  if (inDeferred) return rows;
  if (dayWithoutMap || searchTerms.length || assignedToMe || (purchaseFilter && purchaseFilter !== 'pending')) return dayRows;
  return dayRows.filter(row => row.eventMapId === mapId);
}

const normalizeSearch = (value: string) => normalizeBoothText(value).toLowerCase();

export function taskSearchTerms(query: string): string[] {
  const text = normalizeSearch(query).trim();
  return text ? text.split(/\s+/) : [];
}

export function matchesTaskSearch(terms: readonly string[], values: readonly (string | null | undefined)[]): boolean {
  if (!terms.length) return true;
  const fields = values.filter((value): value is string => Boolean(value)).map(normalizeSearch);
  return terms.every(term => fields.some(value => value.includes(term)));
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

export function matchesBoothPurchaseFilter(group: SearchableBooth, states: ReadonlyMap<string, PurchaseState> | undefined, filter: PurchaseFilter): boolean {
  if (filter === 'all') return true;
  if (!group.rows.length) return false;
  if (filter === 'pending') return group.rows.some(row => (states?.get(row.taskId)?.executionStatus ?? row.executionStatus) !== 'done');

  // Reconciliation filters individual customer rows. The booth card classifies the combined goods.
  const results = group.rows.map(row => {
    const state = states?.get(row.taskId);
    const result = rowPurchaseResult(row, state);
    if (!state?.purchase || memberAwaitsAllocation(state) || result === 'cancelled') return result;
    const bought = state.purchase.quantity;
    return bought === 0 ? 'unavailable' : bought < row.quantityRequested ? 'partial' : 'purchased';
  });
  if (results.includes('not_recorded')) return false;
  if (results.every(result => result === 'cancelled')) return filter === 'cancelled';
  if (results.every(result => result === 'purchased')) return filter === 'purchased';
  if (results.every(result => result === 'unavailable' || result === 'cancelled')) return filter === 'unavailable';
  return filter === 'partial';
}

export function matchesFieldTask(
  row: Pick<CloudDemandTask, 'boothCode' | 'boothName' | 'joinedBoothCodes' | 'itemName' | 'customerName' | 'hallName' | 'venueName' | 'note' | 'boothCustomerNote' | 'boothTaskNote' | 'executionStatus' | 'resultStatus'>,
  state: PurchaseState | undefined,
  terms: readonly string[],
  status: PurchaseFilter,
  comments: readonly string[] = [],
): boolean {
  const boothPurchase = state?.boothPurchase;
  if (status === 'pending' && (state?.executionStatus ?? row.executionStatus) === 'done') return false;
  if (status !== 'all' && status !== 'pending' && rowPurchaseResult(row, state) !== status) return false;
  return matchesTaskSearch(terms, [row.boothCode, ...(row.joinedBoothCodes ?? []), row.boothName, row.itemName, row.customerName, row.hallName, row.venueName,
    row.note, row.boothCustomerNote, row.boothTaskNote?.text, state?.purchase?.note, boothPurchase?.note, ...comments]);
}
