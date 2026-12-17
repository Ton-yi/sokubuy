import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { mapRequestBearer } from './map-request-auth.ts';

export const ledgerMetrics = [
  ['plannedMinor', '原计划使用金额'],
  ['correctionMinor', '补正金额'],
  ['actualMinor', '实际使用金额'],
] as const;
export type LedgerMetric = typeof ledgerMetrics[number][0];
export type CorrectionResult = 'purchased' | 'partial';
type PurchaseResult = CorrectionResult | 'unavailable' | 'cancelled';

export type LedgerBoothPricing = {
  receiptId: string;
  productKey: string;
  pendingRequestCount: number;
  amountSource: 'manual' | 'products' | null;
  referenceUnitPriceMinor: number | null;
  actualUnitPriceMinor?: number | null;
  productQuantity: number;
  productRequestedQuantity?: number;
  productAmountMinor: number | null;
  receiptAmountMinor: number | null;
  pendingAllocation: boolean;
};

export type ReconciliationLine = {
  boothPricing?: LedgerBoothPricing;
  boothExpenseId?: string;
  unallocatedItemId?: string;
  originalReceiptAmountMinor?: number | null;
  requestId: string;
  taskId: string | null;
  boothId: string | null;
  boothCode: string;
  boothName?: string | null;
  boothInfoUrl?: string | null;
  eventDay: string | null;
  dayNumber: number | null;
  venueName: string | null;
  hallName: string | null;
  itemName: string;
  unitLabel: string | null;
  quantityRequested: number;
  referencePriceMinor: number | null;
  plannedMinor: string | null;
  correctionMinor: string | null;
  actualMinor: string | null;
  quantity: number | null;
  unitPriceMinor: number | null;
  resultStatus: PurchaseResult | null;
  note: string | null;
  customerName: string | null;
  customerRef: string | null;
  customerSource: string | null;
  purchaseId: string | null;
  buyerId: string | null;
  buyerName: string | null;
  boughtAt: string | null;
  recorderId: string | null;
  recorderName: string | null;
  reconciledAt: string | null;
  reviewRevision: string | null;
  originalActualMinor?: string | null;
  originalQuantity?: number | null;
  originalUnitPriceMinor?: number | null;
  originalResultStatus?: PurchaseResult | null;
  proposal: {
    quantity: number;
    unitPriceMinor: number | null;
    amountMinor: string | null;
    resultStatus: PurchaseResult;
    note: string;
    actorName: string;
    proposedAt: string;
  } | null;
};
export type ReconciliationReport = { eventName: string; revision: string; lines: ReconciliationLine[] };
export function correctionResultStatus(line: ReconciliationLine, quantity: number | null, markPartial: boolean): CorrectionResult | undefined {
  if (line.boothExpenseId || line.unallocatedItemId || quantity === null || quantity <= 0 || quantity < line.quantityRequested) return;
  return markPartial ? 'partial' : 'purchased';
}

type ReconciliationBase = { taskId: string; purchaseId: string; reviewRevision: string | null };
export type ReconciliationCommand = ReconciliationBase & (
  { type: 'confirm' } |
  { type: 'propose'; resultStatus?: CorrectionResult; quantity: number; unitPriceMinor: number | null; note: string; cancelled: boolean }
);
type Scope = { client: SupabaseClient; userId: string; teamId: string; eventId: string };

export const ledgerResultLabels: Record<PurchaseResult, string> = {
  purchased: '买全', partial: '少货', unavailable: '无货', cancelled: '取消',
};

export function ledgerStatus(line: ReconciliationLine) {
  if (line.proposal) return '补正待确认';
  if (line.boothPricing?.pendingAllocation) return '待分配';
  if (line.recorderId) return '已确认';
  return line.purchaseId ? '待核对' : '待记录';
}

export function ledgerBoothLabel({ boothCode, boothName }: Pick<ReconciliationLine, 'boothCode' | 'boothName'>) {
  const code = boothCode || '未定位摊位';
  return boothName ? `${code} · ${boothName}` : code;
}

type ExactReport = Omit<ReconciliationReport, 'lines'> & {
  lines: (Omit<ReconciliationLine, 'plannedMinor' | 'actualMinor' | 'correctionMinor'> & {
    plannedMinor: bigint | null; actualMinor: bigint | null; correctionMinor: bigint | null;
  })[];
};

export function loadReconciliation(scope: Scope, eventDay: string | null, signal: AbortSignal): Promise<ReconciliationReport>;
export function loadReconciliation(client: SupabaseClient, teamId: string, eventId: string, eventDay: string | null,
  signal: AbortSignal, userId: string): Promise<ExactReport>;
export async function loadReconciliation(...args: [Scope, string | null, AbortSignal]
  | [SupabaseClient, string, string, string | null, AbortSignal, string]): Promise<ReconciliationReport | ExactReport> {
  // The positional loader follows the other field loaders and exposes exact amounts for arithmetic.
  if (args.length === 6) {
    const [client, teamId, eventId, day, signal, userId] = args;
    const report = await loadReconciliation({ client, teamId, eventId, userId }, day, signal);
    const exact = (value: string | null) => value === null ? null : BigInt(value);
    return { ...report, lines: report.lines.map(line => ({ ...line, plannedMinor: exact(line.plannedMinor),
      actualMinor: exact(line.actualMinor), correctionMinor: exact(line.correctionMinor) })) };
  }
  const [{ client, userId, teamId, eventId }, eventDay, signal] = args;
  const bearer = await mapRequestBearer(client, userId, signal);
  const { data, error } = await client.rpc('field_reconciliation_report', {
    p_team_id: teamId, p_event_id: eventId, p_event_day: eventDay,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, userId, signal);
  signal.throwIfAborted();
  if (error?.code === '42501') throw new ReconciliationError('当前账号不能查看该活动日的账目。', true);
  if (error || !data || !Array.isArray(data.lines) || typeof data.revision !== 'string') {
    throw new Error('账目暂时无法读取。');
  }
  return data as ReconciliationReport;
}

export class ReconciliationError extends Error {
  readonly reload: boolean;

  constructor(message: string, reload: boolean) {
    super(message);
    this.reload = reload;
  }
}

export async function saveReconciliation({ client, userId, teamId, eventId }: Scope,
  command: ReconciliationCommand, operationId: string, signal: AbortSignal) {
  const bearer = await mapRequestBearer(client, userId, signal);
  const { data, error } = await client.rpc('field_reconciliation_command', {
    p_team_id: teamId, p_event_id: eventId, p_operation_id: operationId, p_command: command,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, userId, signal);
  signal.throwIfAborted();
  if (isConflictCode(error?.code)) throw new ReconciliationError('队友更新了这项账目。请核对最新记录后重试。', true);
  if (error?.code === '42501') throw new ReconciliationError('当前账号不能修改该活动日的账目。', true);
  if (error || typeof data?.revision !== 'string') throw new Error('账目暂时无法保存。');
  return data.revision as string;
}

const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });

export function ledgerMoney(value: string | bigint | number | null) {
  return value === null ? '—' : yen.format(typeof value === 'string' ? BigInt(value) : value);
}

export function ledgerTotal(lines: readonly ReconciliationLine[], metric: LedgerMetric) {
  let known = 0n;
  let unknown = 0;
  let values = 0;
  const groups = new Map<string, ReconciliationLine[]>();
  for (const line of lines) {
    const pricing = line.boothPricing;
    if (metric !== 'plannedMinor' && pricing?.pendingAllocation) {
      const key = JSON.stringify([pricing.receiptId, pricing.productKey]);
      const group = groups.get(key);
      if (group) group.push(line);
      else groups.set(key, [line]);
      continue;
    }
    values++;
    const value = line[metric];
    if (value === null) unknown++;
    else known += BigInt(value);
  }
  // Product-level money can be counted in a booth/day total before customer
  // allocation, but only when every candidate is present in the selected rows.
  for (const candidates of groups.values()) {
    const pricing = candidates[0].boothPricing!;
    const planKnown = candidates.every(line => line.plannedMinor !== null);
    values++;
    if (pricing.pendingRequestCount !== candidates.length || pricing.productAmountMinor === null
      || (metric === 'correctionMinor' && !planKnown)) unknown++;
    else {
      known += BigInt(pricing.productAmountMinor);
      if (metric === 'correctionMinor') for (const line of candidates) known -= BigInt(line.plannedMinor!);
    }
  }
  return { amount: unknown === values && unknown > 0 ? null : known, unknown };
}

function csvCell(value: string | number | bigint | null) {
  const text = String(value ?? '');
  const safe = typeof value === 'string' && (/^[\t\r\n]/.test(text) || /^[\s\uFEFF]*[=+\-@]/.test(text)) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

type FormalCsvVersion = {
  version: number;
  createdAt: string;
  createdByName: string;
  reason: string | null;
  adjustments: readonly {
    taskId: string;
    kind: 'correction' | 'transfer_out' | 'transfer_in';
    previousActualMinor: string;
    nextActualMinor: string;
    deltaMinor: string;
    previousBoothCode?: string | null;
    nextBoothCode?: string | null;
    sourceDay?: string | null;
    targetDay?: string | null;
    transferId?: string;
  }[];
};

export function exportReconciliation(report: ReconciliationReport, eventId: string, eventDay: string | null, formal?: FormalCsvVersion) {
  const header = ['活动', '活动编号', '活动日序', '活动日期', '场馆', '展厅', '摊位', '商品', '单位',
    '计划数量', '计划单价（JPY）', '原计划使用金额（JPY）', '实际数量', '实际单价（JPY）', '补正金额（JPY）',
    '实际使用金额（JPY）', '购买结果', '现场记录', '核对状态', '购买人', '购买人编号', '购买时间',
    '录入人', '录入人编号', '确认时间', '客户', '外部客户编号', '客户来源系统', '需求编号'];
  const money = (value: string | null) => value === null ? null : BigInt(value);
  const lines = report.lines.map(line => [
    report.eventName, eventId, line.dayNumber, line.eventDay, line.venueName, line.hallName, line.boothCode, line.itemName, line.unitLabel,
    line.quantityRequested, line.referencePriceMinor, money(line.plannedMinor), line.quantity, line.unitPriceMinor, money(line.correctionMinor),
    money(line.actualMinor), line.boothExpenseId ? '摊位费用' : line.resultStatus ? ledgerResultLabels[line.resultStatus] : null, line.note, ledgerStatus(line),
    line.buyerName, line.buyerId, line.boughtAt, line.recorderName, line.recorderId, line.reconciledAt,
    line.customerName, line.customerRef, line.customerSource, line.requestId,
  ]);
  const rows = [header, ...lines];
  if (formal) {
    const version = [formal.version, formal.createdAt, formal.createdByName, formal.reason];
    const extra = ['版本号', '结算时间', '结算人', '版本说明', '行类型', '任务编号', '更正前实际金额（JPY）', '更正后实际金额（JPY）',
      '本次调整金额（JPY）', '移出日期', '移入日期', '关联移账编号', '更正前摊位', '更正后摊位', '原购买数量',
      '原购买单价（JPY）', '原购买金额（JPY）', '原购买结果'];
    rows[0] = [...header, ...extra];
    for (const [index, line] of lines.entries()) {
      const original = report.lines[index];
      rows[index + 1] = [...line, ...version, '结算项目', original.taskId, ...Array<null>(8).fill(null),
        original.originalQuantity ?? null, original.originalUnitPriceMinor ?? null, money(original.originalActualMinor ?? null),
        original.originalResultStatus ? ledgerResultLabels[original.originalResultStatus] : null];
    }
    const eventFields = [report.eventName, eventId, null, eventDay, ...Array<null>(header.length - 4).fill(null)];
    const labels = { correction: '更正', transfer_out: '移出', transfer_in: '移入' };
    for (const entry of formal.adjustments) {
      rows.push([...eventFields, ...version, labels[entry.kind], entry.taskId, BigInt(entry.previousActualMinor),
        BigInt(entry.nextActualMinor), BigInt(entry.deltaMinor), entry.sourceDay ?? null, entry.targetDay ?? null, entry.transferId ?? null,
        entry.previousBoothCode ?? null, entry.nextBoothCode ?? null, null, null, null, null]);
    }
    if (rows.length === 1) rows.push([...eventFields, ...version, '正式账目', ...Array<null>(extra.length - version.length - 1).fill(null)]);
  }
  if (report.lines.some(line => line.boothPricing || line.boothExpenseId)) {
    rows[0][header.indexOf('实际单价（JPY）')] = '记账单价（JPY）';
    rows[0].push('摊位收据编号', '参考原单价（JPY）', '现场商品单价（JPY）', '整摊实付（JPY，按收据编号去重）', '实付来源', '商品归属', '整摊商品原需数量', '整摊商品实购数量');
    for (let index = 1; index < rows.length; index++) {
      const line = report.lines[index - 1];
      const price = line?.boothPricing;
      rows[index].push(price?.receiptId ?? line?.boothExpenseId ?? null, price?.referenceUnitPriceMinor ?? null,
        price?.actualUnitPriceMinor ?? null, price?.receiptAmountMinor ?? line?.originalReceiptAmountMinor ?? null,
        line?.boothExpenseId || price?.amountSource === 'manual' ? '手填' : price?.amountSource === 'products' ? '商品合计' : null,
        line?.boothExpenseId ? '独立摊位费用' : price?.pendingAllocation ? '待分配' : null,
        price?.productRequestedQuantity ?? null, price?.productQuantity ?? null);
    }
  }
  if (report.lines.some(line => line.boothName)) {
    rows[0].push('社团名');
    for (let index = 1; index < rows.length; index++) rows[index].push(report.lines[index - 1]?.boothName ?? null);
  }
  const url = URL.createObjectURL(new Blob(['\uFEFF', rows.map(row => row.map(csvCell).join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `stallrun-settlement-${eventId}${eventDay ? '-' + eventDay : ''}${formal ? '-v' + formal.version : ''}.csv`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
