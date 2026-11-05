import { assertDomain, frozenCopy, integer, nonempty, timestamp } from './common.ts';
import type { ExceptionFlag, PurchaseDifferences, PurchaseRecord, PurchaseRequest, RecordedResult } from './types.ts';

export function validateJpy(value: number): number { return integer(value, '日元金额'); }
export function createPurchaseRequest(input: PurchaseRequest): PurchaseRequest {
  for (const [label, value] of Object.entries({ id: input.id, eventId: input.eventId, eventMapId: input.eventMapId, hallId: input.hallId, boothCode: input.boothCode, itemName: input.itemName })) nonempty(value, label);
  integer(input.quantityRequested, '原始需求数量', 1); timestamp(input.createdAt);
  if (input.maxUnitPriceJpy !== null) validateJpy(input.maxUnitPriceJpy);
  assertDomain(typeof input.note === 'string' && input.note.length <= 2000, 'INVALID_TEXT', '需求备注最多 2000 字。');
  return frozenCopy(input);
}
export interface RecordInput {
  readonly id: string; readonly taskId: string; readonly quantity: number; readonly unitPriceJpy: number | null;
  readonly result: RecordedResult; readonly reason?: string; readonly note?: string;
  readonly recordedBy: string; readonly recordedAt: string; readonly revision: number;
}

/** Quantities determine the outcome, so recording a fact does not require matching a status first. */
export function derivePurchaseResult(quantity: number, requestedQuantity: number, selectedResult: RecordedResult): RecordedResult {
  if (quantity === 0) return selectedResult === 'cancelled' ? 'cancelled' : 'unavailable';
  return quantity < requestedQuantity ? 'partial' : 'purchased';
}

/** The demand stores a price ceiling. Its total is a budget reference, not a quoted purchase price. */
export function comparePurchaseDifferences(request: PurchaseRequest, record?: PurchaseRecord): PurchaseDifferences {
  const reference = request.maxUnitPriceJpy === null ? null : request.quantityRequested * request.maxUnitPriceJpy;
  const budgetReferenceOverflow = reference !== null && !Number.isSafeInteger(reference);
  const exceptionFlags: ExceptionFlag[] = [];
  if (record) {
    if (record.quantity < request.quantityRequested) exceptionFlags.push('partial_purchase');
    if (record.quantity > request.quantityRequested) exceptionFlags.push('over_purchase');
    if (record.quantity > 0 && request.maxUnitPriceJpy !== null && record.unitPriceJpy !== null && record.unitPriceJpy > request.maxUnitPriceJpy) exceptionFlags.push('price_exceeds_limit');
  }
  return frozenCopy({
    requestId: request.id,
    status: record ? 'recorded' : 'pending',
    requestedQuantity: request.quantityRequested,
    actualQuantity: record?.quantity ?? null,
    quantityDelta: record ? record.quantity - request.quantityRequested : null,
    maxUnitPriceJpy: request.maxUnitPriceJpy,
    actualUnitPriceJpy: record?.unitPriceJpy ?? null,
    unitPriceOverLimitJpy: record && record.quantity > 0 && request.maxUnitPriceJpy !== null && record.unitPriceJpy !== null
      ? Math.max(0, record.unitPriceJpy - request.maxUnitPriceJpy) : null,
    budgetReferenceTotalJpy: budgetReferenceOverflow ? null : reference,
    budgetReferenceOverflow,
    actualTotalJpy: record?.totalJpy ?? null,
    exceptionFlags,
  });
}

export function createPurchaseRecord(request: PurchaseRequest, input: RecordInput): PurchaseRecord {
  nonempty(input.id, '记录 ID'); nonempty(input.taskId, '任务 ID'); nonempty(input.recordedBy, '操作人 ID');
  integer(input.quantity, '实际购买数量'); integer(input.revision, '记录修订', 1);
  if (input.unitPriceJpy !== null) validateJpy(input.unitPriceJpy);
  timestamp(input.recordedAt);
  const totalJpy = input.quantity === 0 ? 0 : input.unitPriceJpy === null ? null : validateJpy(input.quantity * input.unitPriceJpy);
  assertDomain(['purchased', 'partial', 'unavailable', 'cancelled'].includes(input.result), 'INVALID_RESULT', '购买结果无效。');
  const result = derivePurchaseResult(input.quantity, request.quantityRequested, input.result);
  assertDomain(input.reason === undefined || typeof input.reason === 'string', 'INVALID_TEXT', '原因必须为文字。');
  const reason = input.reason?.trim() || null;
  if (reason) nonempty(reason, '异常原因');
  const note = input.note ?? '';
  assertDomain(typeof note === 'string' && note.length <= 2000, 'INVALID_TEXT', '现场备注最多 2000 字。');
  const record: PurchaseRecord = { id: input.id, requestId: request.id, taskId: input.taskId, quantity: input.quantity, unitPriceJpy: input.unitPriceJpy, totalJpy, result, reason, note, recordedBy: input.recordedBy, recordedAt: input.recordedAt, revision: input.revision, exceptionFlags: [] };
  return frozenCopy({ ...record, exceptionFlags: comparePurchaseDifferences(request, record).exceptionFlags });
}
export function latestRecords(records: readonly PurchaseRecord[]): readonly PurchaseRecord[] {
  const latest = new Map<string, PurchaseRecord>();
  for (const record of records) {
    const previous = latest.get(record.requestId);
    if (!previous || record.revision > previous.revision) latest.set(record.requestId, record);
  }
  return [...latest.values()];
}
