import { commitDemoImport, DEMO_IMPORT_FORMAT, derivePurchaseResult, DomainError, latestRecords, normalizeBoothText } from '../domain/index.ts';
import type { BoothUnit, EventMapSnapshot, PurchaseRecord, PurchaseRequest, PurchaseTask, RecordedResult, WorkbenchState } from '../domain/index.ts';

export function createFieldRehearsal(map: EventMapSnapshot): WorkbenchState {
  return { schemaVersion: 1, revision: 0, eventId: map.eventId, map, requests: [], tasks: [], records: [], settlements: [], operations: [] };
}

/** Exercise the same booth matching path as a hand-authored rehearsal import. */
export function addFieldRehearsalRequest(state: WorkbenchState, boothCode: string, createdAt: string): WorkbenchState {
  return commitDemoImport(state, JSON.stringify({
    format: DEMO_IMPORT_FORMAT,
    eventMapId: state.map.id,
    hallId: state.map.hallId,
    rows: [{ ref: `rehearsal:${boothCode}`, boothCode, itemName: `演练商品 · ${boothCode}`, quantityRequested: 2, maxUnitPriceJpy: 1500 }],
  }), state.revision, createdAt);
}

export interface FieldBooth {
  code: string;
  unit: BoothUnit;
  requests: PurchaseRequest[];
  tasks: PurchaseTask[];
  recorded: number;
  quantity: number;
}

export interface FieldDraft {
  quantity: string;
  price: string;
  reason: string;
  zeroResult: 'unavailable' | 'cancelled';
}

export function findFieldRecords(state: WorkbenchState): Map<string, PurchaseRecord> {
  return new Map(latestRecords(state.records).map(record => [record.requestId, record]));
}

/** Filtering selects a booth, never part of its independent purchase requests. */
export function buildFieldBooths(state: WorkbenchState, filter: 'all' | 'pending' | 'recorded', query: string): FieldBooth[] {
  const records = findFieldRecords(state);
  const booths = new Map(state.map.units.map(unit => [unit.code, {
    code: unit.code, unit, requests: [] as PurchaseRequest[], tasks: [] as PurchaseTask[], recorded: 0, quantity: 0,
  }]));
  const requestBooths = new Map<string, FieldBooth>();
  for (const request of state.requests) {
    if (request.eventId !== state.eventId || request.eventMapId !== state.map.id || request.hallId !== state.map.hallId) continue;
    const booth = booths.get(request.boothCode);
    if (!booth) continue;
    booth.requests.push(request);
    booth.quantity += request.quantityRequested;
    if (records.has(request.id)) booth.recorded += 1;
    requestBooths.set(request.id, booth);
  }
  for (const task of state.tasks) requestBooths.get(task.requestId)?.tasks.push(task);

  const search = normalizeBoothText(query).trim();
  return [...booths.values()].filter(booth => {
    if (filter === 'pending' && booth.recorded === booth.requests.length) return false;
    if (filter === 'recorded' && booth.recorded === 0) return false;
    if (!search) return true;
    return [booth.code, ...booth.requests.flatMap(request => [request.itemName, request.id, request.importSource?.ref ?? ''])]
      .some(value => normalizeBoothText(value).includes(search));
  });
}

/** The configured reference is an editable starting value, not a measured price. */
export function purchaseDraft(request: PurchaseRequest, record?: PurchaseRecord): FieldDraft {
  return {
    quantity: String(record?.quantity ?? request.quantityRequested),
    price: record ? record.unitPriceJpy === null ? '' : String(record.unitPriceJpy)
      : request.maxUnitPriceJpy === null ? '' : String(request.maxUnitPriceJpy),
    reason: record?.reason ?? '',
    zeroResult: record?.result === 'cancelled' ? 'cancelled' : 'unavailable',
  };
}

function draftInteger(value: string, label: string): number {
  const decimal = value.normalize('NFKC').trim();
  if (!decimal) throw new DomainError('INVALID_INTEGER', `请填写${label}。`);
  if (!/^\d+$/.test(decimal)) throw new DomainError('INVALID_INTEGER', `${label}请填写非负整数。`);
  const parsed = Number(decimal);
  if (!Number.isSafeInteger(parsed)) throw new DomainError('INVALID_INTEGER', `${label}超出可安全保存的范围。`);
  return parsed;
}

export function parseFieldPurchase(draft: FieldDraft, requestedQuantity: number): { quantity: number; unitPriceJpy: number | null; result: RecordedResult } {
  if (!Number.isSafeInteger(requestedQuantity) || requestedQuantity < 1) {
    throw new DomainError('INVALID_INTEGER', '原始需求数量无效，请重新载入。');
  }
  const quantity = draftInteger(draft.quantity, '实际购买数量');
  const price = draft.price.normalize('NFKC').trim();
  const unitPriceJpy = price ? draftInteger(price, '实际单价') : null;
  if (unitPriceJpy !== null && !Number.isSafeInteger(quantity * unitPriceJpy)) {
    throw new DomainError('INVALID_INTEGER', '购买合计超出可安全保存的范围，请检查数量和单价。');
  }
  return { quantity, unitPriceJpy, result: derivePurchaseResult(quantity, requestedQuantity, draft.zeroResult) };
}
