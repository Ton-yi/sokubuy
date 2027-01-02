import type { SupportedLocale } from '../i18n/index.ts';
import type { CloudDemandTask } from './cloud-demand.ts';
import type { FieldTaskState, FieldOperationsSnapshot } from './field-operations.ts';
import { matchBoothReceiptProduct } from './field-booth-purchase.ts';
import { fieldBoothProductGroups } from './field-booth-todos.ts';
import { ledgerMoney, ledgerTotal, type LedgerBoothPricing, type ReconciliationLine } from './field-reconciliation.ts';

export type RunnerBoothOutcome = 'purchased' | 'partial' | 'unavailable' | 'expense' | 'mixed';
export type RunnerBoothDetail = {
  key: string; eventDay: string | null; dayNumber: number | null; venueName: string | null; hallName: string | null;
  boothCode: string; boothName: string | null; outcome: RunnerBoothOutcome; itemSummary: string;
  actualQuantity: number; actualMinor: bigint | null; unknownCount: number; note: string | null;
  boughtAt: string | null; taskId: string | null; requestId: string; lineCount: number;
};
export type FieldRunnerQuickSummary = {
  runnerKey: string; buyerName: string | null; isUnknownBuyer: boolean;
  boothCount: number; fullBoothCount: number; partialBoothCount: number; unavailableBoothCount: number;
  totalActualQuantity: number; actualMinorKnown: bigint; unknownCount: number;
};
export type RunnerSummary = {
  runnerKey: string; buyerId: string | null; buyerName: string | null; isUnknownBuyer: boolean;
  boothCount: number; fullBoothCount: number; partialBoothCount: number; unavailableBoothCount: number;
  expenseOnlyBoothCount: number; totalActualQuantity: number; actualMinor: bigint | null;
  actualMinorKnown: bigint; unknownCount: number; booths: RunnerBoothDetail[];
};
export type FieldRunnerQuickReport = {
  runners: FieldRunnerQuickSummary[]; totalActualMinorKnown: bigint; totalUnknownCount: number; totalBoothCount: number;
};
export type RunnerSettlementReport = {
  runners: RunnerSummary[]; totalActualMinor: bigint | null; totalActualMinorKnown: bigint;
  totalUnknownCount: number; unrecordedLineCount: number; totalBoothCount: number; totalActualQuantity: number;
};
type FieldInput = {
  dayRows: readonly CloudDemandTask[]; states: ReadonlyMap<string, FieldTaskState>; eventDay?: string | null;
  boothExpenses?: FieldOperationsSnapshot['boothExpenses']; unallocatedItems?: FieldOperationsSnapshot['unallocatedItems'];
  reconciliationLines?: readonly ReconciliationLine[];
};
type Options = { eventName: string; scopeLabel: string; locale?: SupportedLocale; unknownBuyerLabel?: string };
type Booth = { lines: ReconciliationLine[]; outcomes: Set<RunnerBoothOutcome>; actualQuantity: number };
type Runner = Pick<RunnerSummary, 'buyerId' | 'buyerName'> & { byBooth: Map<string, Booth> };
const unknown = '__unknown_buyer__';
const collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
const dateOrder = (a: string | null, b: string | null) => a === b ? 0 : a === null || (b !== null && a > b) ? 1 : -1;
const productId = (p: Pick<LedgerBoothPricing, 'receiptId' | 'productKey'>) => JSON.stringify([p.receiptId, p.productKey]);

function buyer(line: ReconciliationLine) {
  const buyerId = line.buyerId?.trim() || null, buyerName = line.buyerName?.trim() || null;
  const runnerKey = buyerId ?? (buyerName === unknown ? 'name:' + unknown : buyerName);
  return { runnerKey, buyerId, buyerName };
}

// Index before splitting by runner so even a later candidate can identify the payer.
function pendingGroups(lines: readonly ReconciliationLine[]) {
  const groups = new Map<string, { first: ReconciliationLine; runnerKey: string | null; count: number; counted: boolean }>();
  for (const line of lines) {
    if (!line.boothPricing?.pendingAllocation) continue;
    const key = productId(line.boothPricing);
    const group = groups.get(key) ?? { first: line, runnerKey: null, count: 0, counted: false };
    group.runnerKey ??= buyer(line).runnerKey;
    group.count++;
    groups.set(key, group);
  }
  return groups;
}

function outcome(line: ReconciliationLine): RunnerBoothOutcome {
  const status = line.proposal?.resultStatus ?? line.resultStatus;
  const pricing = line.boothPricing;
  if (!pricing?.pendingAllocation && line.unallocatedItemId) return (line.quantity ?? 0) > 0 ? 'purchased' : 'unavailable';
  if (status) return status === 'cancelled' ? 'unavailable' : status;
  if (pricing?.pendingAllocation) return pricing.productQuantity === 0 ? 'unavailable' : 'partial';
  return (line.proposal?.quantity ?? line.quantity ?? 0) > 0 ? 'purchased' : 'unavailable';
}

function detail([key, { lines, outcomes, actualQuantity }]: [string, Booth]): RunnerBoothDetail {
  const { eventDay, dayNumber, venueName, hallName, boothCode, requestId } = lines[0];
  const unique = (field: 'itemName' | 'note') => [...new Set(lines.map(l => l[field]?.trim()).filter(Boolean))];
  const { amount, unknown: unknownCount } = ledgerTotal(lines, 'actualMinor');
  return { key, eventDay, dayNumber, venueName, hallName, boothCode, requestId, lineCount: lines.length,
    boothName: lines.find(l => l.boothName?.trim())?.boothName?.trim() ?? null,
    itemSummary: unique('itemName').join('、'), note: unique('note').join(' / ') || null,
    taskId: lines.find(l => l.taskId !== null)?.taskId ?? null,
    boughtAt: lines.reduce<string | null>((min, l) => l.boughtAt?.trim() && dateOrder(l.boughtAt, min) < 0 ? l.boughtAt : min, null),
    outcome: outcomes.size > 1 ? 'mixed' : outcomes.values().next().value ?? 'expense', actualQuantity, actualMinor: amount, unknownCount };
}

function totals(rows: { actualMinor: bigint | null; unknownCount: number }[], unrecorded = 0) {
  const actualMinorKnown = rows.reduce((sum, r) => sum + (r.actualMinor ?? 0n), 0n);
  const unknownCount = rows.reduce((sum, r) => sum + r.unknownCount, 0);
  const actualMinor = unknownCount + unrecorded > 0 && rows.every(r => r.actualMinor === null) ? null : actualMinorKnown;
  return { actualMinorKnown, actualMinor, unknownCount };
}

export function summarizeReconciliationByRunner(lines: readonly ReconciliationLine[]): RunnerSettlementReport {
  const pending = pendingGroups(lines);
  const buckets = new Map<string | null, Runner>();
  let unrecordedLineCount = 0;
  for (const line of lines) {
    const pricing = line.boothPricing;
    const group = pricing?.pendingAllocation ? pending.get(productId(pricing)) : undefined;
    const candidate = buyer(line);
    const runnerKey = group?.runnerKey ?? candidate.runnerKey;
    if (!group && runnerKey === null && line.purchaseId === null && line.actualMinor === null &&
        !line.boothExpenseId && !line.unallocatedItemId && line.resultStatus === null) {
      unrecordedLineCount++;
      continue;
    }
    const runner = buckets.get(runnerKey) ?? { buyerId: null, buyerName: null, byBooth: new Map<string, Booth>() };
    if (candidate.runnerKey === runnerKey) {
      runner.buyerId ??= candidate.buyerId;
      runner.buyerName ??= candidate.buyerName;
    }
    buckets.set(runnerKey, runner);
    const first = group?.first ?? line;
    const key = JSON.stringify([first.eventDay ?? null, first.venueName ?? null, first.hallName ?? null, first.boothCode]);
    const booth: Booth = runner.byBooth.get(key) ?? { lines: [], outcomes: new Set(), actualQuantity: 0 };
    runner.byBooth.set(key, booth);
    booth.lines.push(line);
    // Keep all source lines in order for metadata and ledgerTotal, but count the product once.
    if (group?.counted) continue;
    if (group && pricing) {
      group.counted = true;
      if (group.count === pricing.pendingRequestCount) booth.actualQuantity += pricing.productQuantity;
    } else if (!line.boothExpenseId) booth.actualQuantity += line.proposal?.quantity ?? line.quantity ?? 0;
    if (!line.boothExpenseId) booth.outcomes.add(outcome(line));
  }
  const runners = Array.from(buckets, ([id, { byBooth, ...payer }]) => {
    const booths = Array.from(byBooth, detail).sort((a, b) => dateOrder(a.eventDay, b.eventDay)
      || dateOrder(a.boughtAt, b.boughtAt) || collator.compare(a.boothCode, b.boothCode));
    const count = (value: RunnerBoothOutcome) => booths.filter(b => b.outcome === value).length;
    return { runnerKey: id ?? unknown, isUnknownBuyer: id === null, ...payer, booths, ...totals(booths),
      boothCount: booths.length, fullBoothCount: count('purchased'),
      partialBoothCount: count('partial') + count('mixed'), unavailableBoothCount: count('unavailable'),
      expenseOnlyBoothCount: count('expense'), totalActualQuantity: booths.reduce((sum, b) => sum + b.actualQuantity, 0) };
  }).sort((a, b) => Number(a.isUnknownBuyer) - Number(b.isUnknownBuyer)
    || (a.actualMinorKnown === b.actualMinorKnown ? 0 : a.actualMinorKnown > b.actualMinorKnown ? -1 : 1)
    || b.boothCount - a.boothCount
    || collator.compare(a.buyerName ?? a.runnerKey, b.buyerName ?? b.runnerKey));
  const total = totals(runners, unrecordedLineCount);
  return { runners, unrecordedLineCount, totalActualMinor: total.actualMinor, totalActualMinorKnown: total.actualMinorKnown,
    totalUnknownCount: total.unknownCount, totalBoothCount: runners.reduce((n, r) => n + r.boothCount, 0),
    totalActualQuantity: runners.reduce((n, r) => n + r.totalActualQuantity, 0) };
}

function fieldLines({ dayRows, states, eventDay, boothExpenses = [], unallocatedItems = [] }: FieldInput) {
  const lines: ReconciliationLine[] = [];
  const locations = new Map<string, CloudDemandTask>(), payers = new Map<string, string>();
  const prices = new Map<string, LedgerBoothPricing>();
  for (const row of dayRows) {
    const state = states.get(row.taskId), id = state?.boothPurchase?.id;
    if (!id) continue;
    locations.set(id, row);
    const payer = state.purchase?.recordedBy?.trim();
    if (payer && !payers.has(id)) payers.set(id, payer);
  }
  function base(row: CloudDemandTask | undefined, id: string, amount: number | null): ReconciliationLine {
    return { requestId: row?.requestId ?? id, taskId: row?.taskId ?? null, boothId: row?.eventBoothId ?? null,
      boothCode: row?.boothCode ?? id, eventDay: row?.eventDay ?? eventDay ?? null, dayNumber: row?.day ?? null,
      venueName: row?.venueName ?? null, hallName: row?.hallName ?? null, itemName: row?.itemName ?? '', unitLabel: null,
      quantityRequested: row?.quantityRequested ?? 0, referencePriceMinor: null, plannedMinor: null, correctionMinor: null,
      actualMinor: amount?.toString() ?? null, quantity: null, unitPriceMinor: null, resultStatus: null, note: null,
      customerName: null, customerRef: null, customerSource: null, purchaseId: null, buyerId: payers.get(id) ?? null,
      buyerName: null, boughtAt: null, recorderId: null, recorderName: null, reconciledAt: null, reviewRevision: null, proposal: null };
  }
  for (const row of dayRows) {
    const state = states.get(row.taskId);
    if (!state) continue;
    const { boothPurchase: receipt, purchase } = state;
    if (receipt?.pendingAllocation && (receipt.memberPendingAllocation ?? !purchase)) {
      const group = receipt.memberProductKey ? undefined : fieldBoothProductGroups([row])[0];
      const productKey = receipt.memberProductKey || (group ? matchBoothReceiptProduct(receipt, group)?.key ?? group.key : row.itemName);
      const key = productId({ receiptId: receipt.id, productKey });
      // Share the synthesized price so every candidate sees the final count.
      let boothPricing = prices.get(key);
      if (!boothPricing) {
        const product = receipt.products.find(p => p.key === productKey);
        boothPricing = { receiptId: receipt.id, productKey, pendingRequestCount: 0, pendingAllocation: true,
          amountSource: receipt.amountSource ?? null, referenceUnitPriceMinor: null, receiptAmountMinor: receipt.amountMinor,
          productQuantity: product?.quantity ?? 0,
          productAmountMinor: receipt.products.length ? product?.amountMinor ?? null : receipt.amountMinor ?? null };
        prices.set(key, boothPricing);
      }
      boothPricing.pendingRequestCount++;
      lines.push({ ...base(row, receipt.id, null), boothPricing, resultStatus: state.resultStatus === 'not_recorded' ? null : state.resultStatus });
    } else if (purchase) {
      lines.push({ ...base(row, purchase.id, purchase.amountMinor), purchaseId: purchase.id, buyerId: purchase.recordedBy?.trim() || null,
        resultStatus: purchase.resultStatus, quantity: purchase.quantity, boughtAt: purchase.recordedAt });
    }
  }
  function unique<T extends { eventDay: string | null }>(entries: readonly T[], key: (entry: T) => string) {
    const result = new Map<string, T>();
    for (const entry of entries) {
      if (eventDay !== undefined && eventDay !== entry.eventDay) continue;
      if (!result.has(key(entry))) result.set(key(entry), entry);
    }
    return result.values();
  }
  for (const expense of unique(boothExpenses, e => e.receiptId)) {
    const row = locations.get(expense.receiptId);
    lines.push({ ...base(row, expense.receiptId, expense.amountMinor), boothExpenseId: expense.receiptId,
      eventDay: row?.eventDay ?? expense.eventDay });
  }
  for (const item of unique(unallocatedItems, i => i.id)) {
    const row = locations.get(item.receiptId);
    lines.push({ ...base(row, item.receiptId, item.amountMinor), unallocatedItemId: item.id, quantity: item.quantity,
      eventDay: row?.eventDay ?? item.eventDay, boothCode: row?.boothCode ?? item.boothCode, hallName: row?.hallName ?? item.hallName });
  }
  return lines;
}

export function summarizeFieldDayByRunner(input: FieldInput): FieldRunnerQuickReport {
  const { runners, totalActualMinorKnown, totalUnknownCount, totalBoothCount } = summarizeReconciliationByRunner(
    input.reconciliationLines?.length ? input.reconciliationLines : fieldLines(input));
  return { runners: runners.map(({ buyerId, booths, expenseOnlyBoothCount, actualMinor, ...quick }) => quick),
    totalActualMinorKnown, totalUnknownCount, totalBoothCount };
}

const labels = {
  'zh-CN': { unknown: '未知购买人', summary: '跑摊人汇总', detail: '摊位明细', total: '合计', paid: '垫付', pending: '价格待定',
    missing: '未记录', booths: '摊位数', items: '件数', purchased: '买全', partial: '少货', unavailable: '无货', expense: '仅费用', mixed: '混合',
    header: ['行类型', '活动', '范围', '购买人', '购买人编号'], location: ['活动日', '场馆', '展厅', '摊位', '社团名', '结果', '商品', '备注', '购买时间'] },
  ja: { unknown: '購入者不明', summary: '購入者別集計', detail: 'スペース明細', total: '合計', paid: '立替額', pending: '価格未確定',
    missing: '未記録', booths: 'スペース数', items: '点数', purchased: '全数購入', partial: '一部購入', unavailable: '入手不可', expense: '経費のみ', mixed: '混在',
    header: ['行種別', 'イベント', '対象', '購入者', '購入者ID'], location: ['開催日', '会場', 'ホール', 'スペース', 'サークル名', '結果', '品名', 'メモ', '購入日時'] },
  en: { unknown: 'Unknown buyer', summary: 'Runner summary', detail: 'Booth detail', total: 'Grand total', paid: 'Paid', pending: 'Prices pending',
    missing: 'Unrecorded', booths: 'Booths', items: 'Items', purchased: 'Full', partial: 'Partial', unavailable: 'Unavailable', expense: 'Expenses only', mixed: 'Mixed',
    header: ['Row type', 'Event', 'Scope', 'Runner', 'Buyer ID'], location: ['Date', 'Venue', 'Hall', 'Booth', 'Circle', 'Outcome', 'Products', 'Note', 'Purchased at'] },
};
function displayName(r: RunnerSummary, options: Options) {
  return r.isUnknownBuyer ? options.unknownBuyerLabel ?? labels[options.locale ?? 'zh-CN'].unknown : r.buyerName ?? r.runnerKey;
}

export function formatRunnerSettlementText(report: RunnerSettlementReport, options: Options): string {
  const l = labels[options.locale ?? 'zh-CN'];
  const paid = (value: bigint | null, pending: number) => ledgerMoney(value) + (pending ? ` ⚠ ${l.pending} ${pending}` : '');
  const rows = report.runners.map(r => {
    const split = [`${l.purchased} ${r.fullBoothCount}`, `${l.partial} ${r.partialBoothCount}`, `${l.unavailable} ${r.unavailableBoothCount}`];
    if (r.expenseOnlyBoothCount) split.push(`${l.expense} ${r.expenseOnlyBoothCount}`);
    return `${displayName(r, options)} · ${l.paid} ${paid(r.actualMinor, r.unknownCount)}\n` +
      `${l.booths} ${r.boothCount} (${split.join(' / ')}) · ${l.items} ${r.totalActualQuantity}`;
  });
  const missing = report.unrecordedLineCount ? ` ⚠ ${l.missing} ${report.unrecordedLineCount}` : '';
  return [`${options.eventName} · ${options.scopeLabel}`, ...rows,
    `${l.total} ${paid(report.totalActualMinor, report.totalUnknownCount)}${missing}`].join('\n\n');
}

function csvCell(value: string | number | bigint | null) {
  const text = String(value ?? '');
  const unsafe = typeof value === 'string' && (/^[\x00-\x1f]/.test(text) || /^[\s\uFEFF]*[=+\-@]/.test(text));
  return '"' + (unsafe ? "'" : '') + text.replaceAll('"', '""') + '"';
}

export function buildRunnerSettlementCsv(report: RunnerSettlementReport, options: Options): string {
  const l = labels[options.locale ?? 'zh-CN'], scope = [options.eventName, options.scopeLabel];
  const header = [...l.header, l.paid + ' (JPY)', l.pending, l.missing, l.items, l.booths, l.purchased, l.partial, l.unavailable, l.expense, ...l.location];
  const blank = l.location.map(() => null);
  const rows: (string | number | bigint | null)[][] = [header];
  for (const r of report.runners) {
    const runner = [...scope, displayName(r, options), r.buyerId];
    rows.push([l.summary, ...runner, r.actualMinor, r.unknownCount, null, r.totalActualQuantity, r.boothCount,
      r.fullBoothCount, r.partialBoothCount, r.unavailableBoothCount, r.expenseOnlyBoothCount, ...blank]);
    for (const b of r.booths) rows.push([l.detail, ...runner, b.actualMinor, b.unknownCount, null, b.actualQuantity,
      null, null, null, null, null, b.eventDay, b.venueName, b.hallName, b.boothCode, b.boothName, l[b.outcome], b.itemSummary, b.note, b.boughtAt]);
  }
  rows.push([l.total, ...scope, null, null, report.totalActualMinor, report.totalUnknownCount, report.unrecordedLineCount,
    report.totalActualQuantity, report.totalBoothCount, null, null, null, null, ...blank]);
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}

export function downloadRunnerSettlementCsv(report: RunnerSettlementReport, options: Options & { eventId: string; eventDay?: string | null }): void {
  const url = URL.createObjectURL(new Blob([buildRunnerSettlementCsv(report, options)], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `stallrun-runners-${options.eventId}${options.eventDay ? '-' + options.eventDay : ''}.csv`;
  document.body.append(anchor);
  try { anchor.click(); }
  finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
