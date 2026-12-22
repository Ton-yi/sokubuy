import { loadFormalSettlement, type FormalReport, type FormalSettlementScope } from './field-formal-settlement.ts';
import { ledgerTotal, loadReconciliation, type ReconciliationLine } from './field-reconciliation.ts';

export const desktopQueueKinds = [
  ['price', '待补价'],
  ['missing', '待记录'],
  ['unverified', '待核对'],
  ['changes', '待确认补正'],
  ['all', '全部账目'],
] as const;

export type DesktopQueueKind = (typeof desktopQueueKinds)[number][0];
export const DEFAULT_DESKTOP_QUEUE_KIND: DesktopQueueKind = 'unverified';
export type DesktopLedgerStatus = '待分配' | '待补价' | '待记录' | '待核对' | '待确认补正' | '已核对' | '已结算';

export const desktopPurchaseStatusFilters = [
  ['all', '全部状态'],
  ['pending', '待处理'],
  ['purchased', '买全'],
  ['partial', '少货'],
  ['unavailable', '无货'],
  ['cancelled', '已取消'],
] as const;
export type DesktopPurchaseStatusFilter = (typeof desktopPurchaseStatusFilters)[number][0];
export type DesktopPurchaseStatus = Exclude<DesktopPurchaseStatusFilter, 'all'>;

export function desktopPurchaseStatusLabel(filter: DesktopPurchaseStatusFilter): string {
  return desktopPurchaseStatusFilters.find(([value]) => value === filter)![1];
}

export type DesktopPurchaseStatusContext = {
  provisional?: 'partial' | 'unavailable' | null;
  formal?: FormalReport;
};

export function desktopLedgerPurchaseStatus(
  line: ReconciliationLine,
  context?: DesktopPurchaseStatusContext,
): DesktopPurchaseStatus | null {
  if (line.boothExpenseId) return null;
  const status = line.resultStatus;
  if (status === 'purchased' || status === 'partial' || status === 'unavailable' || status === 'cancelled') return status;
  if (line.boothPricing?.pendingAllocation) return 'partial';
  if (line.unallocatedItemId) return (line.quantity ?? 0) > 0 ? 'purchased' : 'unavailable';
  const provisional = !desktopLedgerIsFrozen(line, context?.formal) ? context?.provisional : null;
  if (provisional === 'partial' || provisional === 'unavailable') return provisional;
  return 'pending';
}

export function desktopLedgerMatchesPurchaseStatus(
  line: ReconciliationLine,
  filter: DesktopPurchaseStatusFilter,
  context?: DesktopPurchaseStatusContext,
): boolean {
  return filter === 'all' || desktopLedgerPurchaseStatus(line, context) === filter;
}

export function resolveDesktopLedgerSelection(rows: readonly ReconciliationLine[], selectedRequestId: string | null,
  selectedTaskId: string | null, fallbackIndex: number) {
  if (rows.length === 0) return { current: undefined, index: -1, previous: undefined, next: undefined, directMatched: false };

  const byRequest = selectedRequestId === null ? undefined : rows.find(line => line.requestId === selectedRequestId);
  const direct = byRequest && byRequest.taskId === selectedTaskId ? byRequest
    : selectedTaskId === null ? undefined : rows.find(line => line.taskId === selectedTaskId);
  const current = direct ?? rows[Math.max(0, Math.min(fallbackIndex, rows.length - 1))];
  const index = rows.indexOf(current);
  return { current, index, previous: index > 0 ? rows[index - 1] : undefined,
    next: index >= 0 && index + 1 < rows.length ? rows[index + 1] : undefined, directMatched: direct !== undefined };
}

export function desktopLedgerIsFrozen(line: ReconciliationLine, formal?: FormalReport) {
  return Boolean(formal?.legacyFinalized || formal?.days.find(day => day.day === line.eventDay)?.latestVersion);
}

function hasPendingCorrection(line: ReconciliationLine, formal?: FormalReport) {
  if (!desktopLedgerIsFrozen(line, formal)) return Boolean(line.proposal);
  return Boolean(line.taskId && formal?.proposals.some(proposal => proposal.taskId === line.taskId));
}

export function desktopLedgerStatus(line: ReconciliationLine, formal?: FormalReport): DesktopLedgerStatus {
  if (hasPendingCorrection(line, formal)) return '待确认补正';
  if (desktopLedgerIsFrozen(line, formal)) return '已结算';
  if (line.boothPricing?.pendingAllocation) return '待分配';
  if (!line.purchaseId) return '待记录';
  if (line.actualMinor === null) return '待补价';
  return line.recorderId ? '已核对' : '待核对';
}

export function desktopLedgerMatchesQueue(line: ReconciliationLine, kind: DesktopQueueKind, formal?: FormalReport) {
  if (kind === 'all') return true;
  // An existing correction can itself be missing a price. Both queues are
  // useful entry points, while the combined pending count counts a line once.
  if (kind === 'price') {
    return !desktopLedgerIsFrozen(line, formal) && Boolean(line.purchaseId) &&
      (line.proposal ? line.proposal.amountMinor === null : line.actualMinor === null);
  }
  const status = desktopLedgerStatus(line, formal);
  if (kind === 'missing') return status === '待记录';
  if (kind === 'unverified') return status === '待核对';
  return status === '待确认补正';
}

export function desktopLedgerMetrics(
  lines: readonly ReconciliationLine[],
  formalForDay: (day: string | null) => FormalReport | undefined,
) {
  let planned = 0n;
  let actual = 0n;
  let delta = 0n;
  let pending = 0;
  let plannedUnknown = 0;
  let actualUnknown = 0;
  let deltaUnknown = 0;
  for (const line of lines) {
    const plan = line.plannedMinor === null ? null : BigInt(line.plannedMinor);
    const paid = line.actualMinor === null ? null : BigInt(line.actualMinor);
    if (plan === null) plannedUnknown++;
    else planned += plan;
    if (paid === null) actualUnknown++;
    else actual += paid;
    if (plan === null || paid === null) deltaUnknown++;
    else delta += paid - plan;
    const status = desktopLedgerStatus(line, formalForDay(line.eventDay));
    if (status !== '已核对' && status !== '已结算') pending++;
  }
  const total = (known: bigint, unknown: number) => unknown > 0 && unknown === lines.length ? null : known;
  if (lines.some(line => line.boothPricing?.pendingAllocation)) {
    const paid = ledgerTotal(lines, 'actualMinor');
    const difference = ledgerTotal(lines, 'correctionMinor');
    return { planned: total(planned, plannedUnknown), actual: paid.amount, delta: difference.amount,
      pending, plannedUnknown, actualUnknown: paid.unknown, deltaUnknown: difference.unknown };
  }
  return { planned: total(planned, plannedUnknown), actual: total(actual, actualUnknown), delta: total(delta, deltaUnknown),
    pending, plannedUnknown, actualUnknown, deltaUnknown };
}

export type DesktopLedgerData = {
  report: FormalReport;
  lines: ReconciliationLine[];
  dayReports: ReadonlyMap<string | null, FormalReport>;
};

export async function loadDesktopLedger(
  scope: FormalSettlementScope,
  day: string | null | undefined,
  versionId: string | null,
  minimumRevision: string | undefined,
  signal: AbortSignal,
): Promise<DesktopLedgerData> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const report = await loadFormalSettlement(scope, null, null, signal);
    if (minimumRevision && BigInt(report.revision) < BigInt(minimumRevision)) continue;
    const dates = report.days.filter(item => day === undefined || item.day === day);
    const frozenDays = dates.filter(item => item.latestVersion !== null);
    const draftNeeded = dates.some(item => item.latestVersion === null);
    const loadDraft = () => draftNeeded ? loadReconciliation(scope, day ?? null, signal) : Promise.resolve(null);

    const loadFrozen = async () => {
      const result: FormalReport[] = [];
      // A workspace can have many nonconsecutive activity days. Keep the
      // request fan-out bounded without serializing every date's read.
      for (let offset = 0; offset < frozenDays.length; offset += 5) {
        const batch = frozenDays.slice(offset, offset + 5);
        const reports = await Promise.all(batch.map(item => {
          const target = day !== undefined && versionId ? versionId : item.latestVersion!.id;
          return report.version?.id === target
            ? report : loadFormalSettlement(scope, item.day, target, signal);
        }));
        result.push(...reports);
      }
      return result;
    };

    const [draft, frozen] = await Promise.all([loadDraft(), loadFrozen()]);
    signal.throwIfAborted();
    if ((draft && draft.revision !== report.revision) || frozen.some(item => item.revision !== report.revision)) continue;
    const dayReports = new Map<string | null, FormalReport>();
    const draftDates = new Set(dates.filter(item => item.latestVersion === null).map(item => item.day));
    const lines = draft?.lines.filter(line => draftDates.has(line.eventDay)) ?? [];
    for (const item of dates) {
      if (!item.latestVersion) dayReports.set(item.day, report);
    }
    for (const [index, item] of frozen.entries()) {
      const expectedDay = frozenDays[index].day;
      const expectedVersion = day !== undefined && versionId ? versionId : frozenDays[index].latestVersion!.id;
      if (!item.version || item.version.id !== expectedVersion || item.version.day !== expectedDay) {
        throw new Error('无法核对所选结算版本。请刷新账目。');
      }
      dayReports.set(expectedDay, item);
      lines.push(...item.version.lines);
    }
    return { report, lines, dayReports };
  }
  throw new Error('账目正在更新，请刷新后重试。');
}
