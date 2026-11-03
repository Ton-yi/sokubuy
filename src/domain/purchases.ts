import { assertDomain, frozenCopy, integer, nonempty, timestamp } from './common.ts';
import type { ExceptionFlag, PurchaseRecord, PurchaseRequest, RecordedResult } from './types.ts';

export function validateJpy(value: number): number { return integer(value, '日元金额'); }
export function createPurchaseRequest(input: PurchaseRequest): PurchaseRequest {
  for (const [label, value] of Object.entries({ id: input.id, eventId: input.eventId, eventMapId: input.eventMapId, hallId: input.hallId, boothCode: input.boothCode, itemName: input.itemName })) nonempty(value, label);
  integer(input.quantityRequested, '原始需求数量', 1); timestamp(input.createdAt);
  if (input.maxUnitPriceJpy !== null) validateJpy(input.maxUnitPriceJpy);
  assertDomain(typeof input.note === 'string' && input.note.length <= 2000, 'INVALID_TEXT', '需求备注最多 2000 字。');
  return frozenCopy(input);
}
export interface RecordInput {
  readonly id: string; readonly taskId: string; readonly quantity: number; readonly unitPriceJpy: number;
  readonly result: RecordedResult; readonly reason?: string; readonly note?: string;
  readonly recordedBy: string; readonly recordedAt: string; readonly revision: number;
}
export function createPurchaseRecord(request: PurchaseRequest, input: RecordInput): PurchaseRecord {
  nonempty(input.id, '记录 ID'); nonempty(input.taskId, '任务 ID'); nonempty(input.recordedBy, '操作人 ID');
  integer(input.quantity, '实际购买数量'); integer(input.revision, '记录修订', 1);
  validateJpy(input.unitPriceJpy); timestamp(input.recordedAt);
  const totalJpy = validateJpy(input.quantity * input.unitPriceJpy);
  assertDomain(['purchased', 'partial', 'unavailable', 'cancelled'].includes(input.result), 'INVALID_RESULT', '购买结果无效。');
  const flags: ExceptionFlag[] = [];
  if (input.result === 'unavailable' || input.result === 'cancelled') {
    assertDomain(input.quantity === 0 && input.unitPriceJpy === 0, 'RESULT_QUANTITY_MISMATCH', '无货或取消的实际数量和金额必须为零。');
  } else {
    assertDomain(input.quantity > 0, 'RESULT_QUANTITY_MISMATCH', '买到商品时实际数量必须大于零。');
    if (input.quantity < request.quantityRequested) {
      assertDomain(input.result === 'partial', 'RESULT_QUANTITY_MISMATCH', '少于需求数量时，结果必须为部分买到。');
      flags.push('partial_purchase');
    } else {
      assertDomain(input.result === 'purchased', 'RESULT_QUANTITY_MISMATCH', '数量达到需求时，不能标为部分买到。');
      if (input.quantity > request.quantityRequested) flags.push('over_purchase');
    }
    if (request.maxUnitPriceJpy !== null && input.unitPriceJpy > request.maxUnitPriceJpy) flags.push('price_exceeds_limit');
  }
  assertDomain(input.reason === undefined || typeof input.reason === 'string', 'INVALID_TEXT', '原因必须为文字。');
  const reason = input.reason?.trim() || null;
  if (flags.length > 0) nonempty(reason ?? '', '部分购买、超购或超预算的原因');
  if (reason) nonempty(reason, '异常原因');
  const note = input.note ?? '';
  assertDomain(typeof note === 'string' && note.length <= 2000, 'INVALID_TEXT', '现场备注最多 2000 字。');
  return frozenCopy({ id: input.id, requestId: request.id, taskId: input.taskId, quantity: input.quantity, unitPriceJpy: input.unitPriceJpy, totalJpy, result: input.result, reason, note, recordedBy: input.recordedBy, recordedAt: input.recordedAt, revision: input.revision, exceptionFlags: flags });
}
export function latestRecords(records: readonly PurchaseRecord[]): readonly PurchaseRecord[] {
  const latest = new Map<string, PurchaseRecord>();
  for (const record of records) {
    const previous = latest.get(record.requestId);
    if (!previous || record.revision > previous.revision) latest.set(record.requestId, record);
  }
  return [...latest.values()];
}
