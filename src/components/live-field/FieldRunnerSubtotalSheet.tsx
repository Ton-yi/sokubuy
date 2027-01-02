import '../reconciliation/runner-settlement.css';
import { useEffect, useRef, useState } from 'react';
import { Check, Copy, TriangleAlert, Wallet } from 'lucide-react';
import { ledgerMoney } from '../../lib/field-reconciliation.ts';
import {
  formatRunnerSettlementText, type FieldRunnerQuickReport, type FieldRunnerQuickSummary, type RunnerSettlementReport,
} from '../../lib/reconciliation-runner-summary.ts';
import { stableClientTone } from '../../lib/reconciliation-workbench-v2.ts';
import { MobileBottomSheet } from '../MobileBottomSheet.tsx';
import { useReconciliationV2Copy, type ReconciliationV2Translate } from '../reconciliation/reconciliation-v2-i18n.ts';

/* ----------------------------------------------------------------------------
   Shared with the workspace page (RunnerSettlementPage). They live on this side
   so the live-field bundle never has to load that page.
   ---------------------------------------------------------------------------- */

async function writeClipboardText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard permission denied: fall through to the selection copy.
  }
  const previous = document.activeElement;
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  // 16px keeps iOS from zooming in when the field takes focus.
  field.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;font-size:16px;opacity:0;pointer-events:none';
  document.body.append(field);
  try {
    field.select();
    field.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}

/** Copies text and reports the outcome for a moment: 2.5 s for a copy, longer for a failure that has to be read. */
export function useTextCopy() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy(text: string) {
    const copied = await writeClipboardText(text);
    clearTimeout(timer.current);
    setState(copied ? 'copied' : 'failed');
    timer.current = setTimeout(() => setState('idle'), copied ? 2500 : 5000);
  }
  return { state, copy };
}

/** A recorded buyer can still lack a name: the live-field snapshot only carries ids until the ledger lines are in. */
export function runnerDisplayName(runner: Pick<FieldRunnerQuickSummary, 'buyerName' | 'isUnknownBuyer'>, r: ReconciliationV2Translate): string {
  return runner.isUnknownBuyer ? r('runnersUnknownBuyer') : runner.buyerName?.trim() || r('runnersNameMissing');
}

export function RunnerAvatar({ runner }: { runner: Pick<FieldRunnerQuickSummary, 'runnerKey' | 'buyerName' | 'isUnknownBuyer'> }) {
  const initial = runner.isUnknownBuyer ? undefined : [...(runner.buyerName?.trim() ?? '')][0];
  return <i className="rs-avatar" data-tone={runner.isUnknownBuyer ? undefined : stableClientTone(runner.runnerKey)} aria-hidden="true">{initial ?? '?'}</i>;
}

/** What still needs a price first, then how the runner's booths turned out. Outcomes that did not occur are left out. */
export function RunnerOutcomePills({ runner }: {
  runner: Pick<FieldRunnerQuickSummary, 'fullBoothCount' | 'partialBoothCount' | 'unavailableBoothCount' | 'unknownCount'> & { expenseOnlyBoothCount?: number };
}) {
  const { r } = useReconciliationV2Copy();
  const outcomes = [
    ['purchased', 'runnerFullCount', runner.fullBoothCount],
    ['partial', 'runnerPartialCount', runner.partialBoothCount],
    ['unavailable', 'runnerUnavailableCount', runner.unavailableBoothCount],
    ['expense', 'runnerExpenseCount', runner.expenseOnlyBoothCount ?? 0],
  ] as const;
  return <span className="rs-pills">
    {runner.unknownCount > 0 && <PendingPricePill count={runner.unknownCount} />}
    {outcomes.map(([outcome, label, n]) => n > 0 && <span key={outcome} className="rs-pill ui-num whitespace-nowrap" data-outcome={outcome}>{r(label, { n })}</span>)}
  </span>;
}

export function PendingPricePill({ count }: { count: number }) {
  const { r } = useReconciliationV2Copy();
  return <span className="rs-pill ui-num whitespace-nowrap" data-tone="warn">
    <TriangleAlert className="shrink-0" size={12} aria-hidden="true" />{r('runnersPendingPrice', { n: count })}
  </span>;
}

/* ----------------------------------------------------------------------------
   Live-field sheet
   ---------------------------------------------------------------------------- */

export interface FieldRunnerSubtotalSheetProps {
  open: boolean;
  onClose: () => void;
  report: FieldRunnerQuickReport;
  eventName: string;
  scopeLabel: string;
}

/** The quick report only carries the priced part, so a zero with prices still missing counts as unknown instead of ¥0. */
const knownOrNull = (known: bigint, unknownCount: number) => known === 0n && unknownCount > 0 ? null : known;

/** The quick report has no booth rows. The text summary only needs the totals, so those stay empty here. */
function toSettlementReport(report: FieldRunnerQuickReport, r: ReconciliationV2Translate): RunnerSettlementReport {
  return {
    runners: report.runners.map(runner => ({
      ...runner, buyerId: null, buyerName: runner.isUnknownBuyer ? null : runnerDisplayName(runner, r), expenseOnlyBoothCount: 0,
      actualMinor: knownOrNull(runner.actualMinorKnown, runner.unknownCount), booths: [],
    })),
    totalActualMinor: knownOrNull(report.totalActualMinorKnown, report.totalUnknownCount),
    totalActualMinorKnown: report.totalActualMinorKnown,
    totalUnknownCount: report.totalUnknownCount,
    unrecordedLineCount: 0,
    totalBoothCount: report.totalBoothCount,
    totalActualQuantity: report.runners.reduce((sum, runner) => sum + runner.totalActualQuantity, 0),
  };
}

export function FieldRunnerSubtotalSheet({ open, onClose, report, eventName, scopeLabel }: FieldRunnerSubtotalSheetProps) {
  const { r } = useReconciliationV2Copy();
  return <MobileBottomSheet open={open} title={r('fieldRunnersSheetTitle')} onClose={onClose} scene="expressive">
    <RunnerSubtotals report={report} eventName={eventName} scopeLabel={scopeLabel} />
  </MobileBottomSheet>;
}

function RunnerSubtotals({ report, eventName, scopeLabel }: Pick<FieldRunnerSubtotalSheetProps, 'report' | 'eventName' | 'scopeLabel'>) {
  const { locale, r } = useReconciliationV2Copy();
  const { state, copy } = useTextCopy();
  if (report.runners.length === 0) return <div className="rs-empty" role="status">
    <Wallet className="shrink-0" size={24} aria-hidden="true" />
    <strong>{r('fieldRunnersEmpty')}</strong>
    <p>{r('fieldRunnersEmptyHint')}</p>
  </div>;

  const copied = state === 'copied';
  const copySummary = () => copy(formatRunnerSettlementText(toSettlementReport(report, r), {
    eventName, scopeLabel, locale, unknownBuyerLabel: r('runnersUnknownBuyer'),
  }));
  return <div className="rs-quick">
    <div className="rs-quick-total">
      <p className="rs-quick-label">{r('fieldRunnersTotalLabel')}<span>{scopeLabel}</span></p>
      <strong className="ui-mono">{ledgerMoney(report.totalActualMinorKnown)}</strong>
      <p className="rs-quick-facts ui-num">
        <span>{r('runnerCountBadge', { n: report.runners.length })}</span>
        <span>{r('runnerBoothCount', { n: report.totalBoothCount })}</span>
        {report.totalUnknownCount > 0 && <PendingPricePill count={report.totalUnknownCount} />}
      </p>
      <button type="button" className="rs-quick-copy whitespace-nowrap" data-copied={copied || undefined} onClick={() => void copySummary()}>
        {copied ? <Check className="shrink-0" size={18} strokeWidth={2.6} aria-hidden="true" /> : <Copy className="shrink-0" size={18} aria-hidden="true" />}
        {r(copied ? 'runnersCopied' : 'fieldRunnersCopyBtn')}
      </button>
      <p className={state === 'failed' ? 'rs-notice' : 'rs-sr'} role="status">
        {state === 'failed' ? r('runnersCopyFailed') : copied ? r('runnersCopied') : null}
      </p>
    </div>
    <ul className="rs-quick-list">
      {report.runners.map(runner => <li key={runner.runnerKey} className="rs-quick-row">
        <RunnerAvatar runner={runner} />
        <div className="rs-who">
          <b>{runnerDisplayName(runner, r)}</b>
          <small className="ui-num">{r('runnerBoothCount', { n: runner.boothCount })} · {r('runnerCopyCount', { n: runner.totalActualQuantity })}</small>
        </div>
        <strong className="ui-mono">{ledgerMoney(runner.actualMinorKnown)}</strong>
        <RunnerOutcomePills runner={runner} />
      </li>)}
    </ul>
  </div>;
}

export default FieldRunnerSubtotalSheet;
