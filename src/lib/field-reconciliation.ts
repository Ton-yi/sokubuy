import type { SupabaseClient } from '@supabase/supabase-js';
import { mapRequestBearer } from './map-request-auth.ts';

export const ledgerMetrics = [
  ['plannedMinor', '原计划使用金额'],
  ['correctionMinor', '补正金额'],
  ['actualMinor', '实际使用金额'],
] as const;
export type LedgerMetric = typeof ledgerMetrics[number][0];
type PurchaseResult = 'purchased' | 'partial' | 'unavailable' | 'cancelled';

export type ReconciliationLine = {
  requestId: string;
  taskId: string | null;
  boothId: string | null;
  boothCode: string;
  boothName?: string | null;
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
type ReconciliationBase = { taskId: string; purchaseId: string; reviewRevision: string | null };
export type ReconciliationCommand = ReconciliationBase & (
  { type: 'confirm' } |
  { type: 'propose'; quantity: number; unitPriceMinor: number | null; note: string; cancelled: boolean }
);
type Scope = { client: SupabaseClient; userId: string; teamId: string; eventId: string };

export const ledgerResultLabels: Record<PurchaseResult, string> = {
  purchased: '买全', partial: '少货', unavailable: '无货', cancelled: '取消',
};

export function ledgerStatus(line: ReconciliationLine) {
  if (line.proposal) return '补正待确认';
  if (line.recorderId) return '已确认';
  return line.purchaseId ? '待核对' : '待记录';
}

export function ledgerBoothLabel({ boothCode, boothName }: Pick<ReconciliationLine, 'boothCode' | 'boothName'>) {
  const code = boothCode || '未定位摊位';
  return boothName ? `${code} · ${boothName}` : code;
}

export async function loadReconciliation({ client, userId, teamId, eventId }: Scope, eventDay: string | null, signal: AbortSignal) {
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
  if (error?.code === '40001') throw new ReconciliationError('队友更新了这项账目。请核对最新记录后重试。', true);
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
  for (const line of lines) {
    const value = line[metric];
    if (value === null) unknown++;
    else known += BigInt(value);
  }
  return { amount: unknown === lines.length && unknown > 0 ? null : known, unknown };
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
    money(line.actualMinor), line.resultStatus ? ledgerResultLabels[line.resultStatus] : null, line.note, ledgerStatus(line),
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
