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

const normalizeSearch = (value: string) => value.normalize('NFKC').toLowerCase();

export function taskSearchTerms(query: string): string[] {
  const text = normalizeSearch(query).trim();
  return text ? text.split(/\s+/) : [];
}

export function matchesTaskSearch(terms: readonly string[], values: readonly (string | null | undefined)[]): boolean {
  if (!terms.length) return true;
  const fields = values.filter((value): value is string => Boolean(value)).map(normalizeSearch);
  return terms.every(term => fields.some(value => value.includes(term)));
}

export function matchesFieldTask(
  row: Pick<CloudDemandTask, 'boothCode' | 'boothName' | 'joinedBoothCodes' | 'itemName' | 'customerName' | 'hallName' | 'venueName' | 'note' | 'boothCustomerNote' | 'boothTaskNote' | 'executionStatus' | 'resultStatus'>,
  state: Pick<FieldTaskState, 'executionStatus' | 'resultStatus' | 'provisional' | 'purchase'> | undefined,
  terms: readonly string[],
  status: PurchaseFilter,
  comments: readonly string[] = [],
): boolean {
  if (status === 'pending' && (state?.executionStatus ?? row.executionStatus) === 'done') return false;
  if (status !== 'all' && status !== 'pending') {
    const result = state?.purchase?.resultStatus ?? state?.provisional ?? state?.resultStatus ?? row.resultStatus;
    if (status !== result) return false;
  }
  return matchesTaskSearch(terms, [row.boothCode, ...(row.joinedBoothCodes ?? []), row.boothName, row.itemName, row.customerName, row.hallName, row.venueName,
    row.note, row.boothCustomerNote, row.boothTaskNote?.text, state?.purchase?.note, ...comments]);
}
