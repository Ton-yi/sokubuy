import './reconciliation-v2.css';
import './runner-settlement.css';
import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ArrowLeft, ArrowUpRight, Check, ChevronDown, Copy, Download, Wallet, X } from 'lucide-react';
import { ledgerMoney } from '../../lib/field-reconciliation.ts';
import {
  downloadRunnerSettlementCsv, formatRunnerSettlementText,
  type RunnerBoothDetail, type RunnerBoothOutcome, type RunnerSettlementReport, type RunnerSummary,
} from '../../lib/reconciliation-runner-summary.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';
import { PendingPricePill, RunnerAvatar, RunnerOutcomePills, runnerDisplayName, useTextCopy } from '../live-field/FieldRunnerSubtotalSheet.tsx';
import { useReconciliationV2Copy, type ReconciliationV2CopyKey } from './reconciliation-v2-i18n.ts';

export interface RunnerSettlementPageProps {
  /** Totals per buyer for the current day and hall scope. */
  report: RunnerSettlementReport;
  eventName: string;
  eventId: string;
  eventDay?: string | null;
  /** Names the scope in the copied text and the CSV, so the figures never claim more than the filters cover. */
  scopeLabel: string;
  loaded: boolean;
  loading: boolean;
  isMobile?: boolean;
  scopeControls?: ReactNode;
  onBackToLedger: () => void;
  onInspectBooth: (target: { taskId: string | null; requestId: string }) => void;
}

/** Below this width the cards form one column, and booth details open inside the card. Matches the container query. */
const TWO_COLUMN_PX = 600;
const GHOST_CARDS = [0, 1, 2];

const OUTCOME_LABELS = {
  purchased: 'outcomePurchased', partial: 'outcomePartial', unavailable: 'outcomeUnavailable', expense: 'outcomeExpense', mixed: 'outcomeMixed',
} as const satisfies Record<RunnerBoothOutcome, ReconciliationV2CopyKey>;

// This locale prints ISO-like text: "2026-12-30 10:42".
const tokyoMinute = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

/** "D1 · 12-30", or the plain date when the day has no number in the event. */
function dayTag({ dayNumber, eventDay }: RunnerBoothDetail): string | null {
  if (!dayNumber) return eventDay;
  return eventDay ? `D${dayNumber} · ${eventDay.slice(5)}` : `D${dayNumber}`;
}

/** Just the time for a purchase on the event day itself, otherwise with its date. */
function purchaseTime({ boughtAt, eventDay }: RunnerBoothDetail): string | null {
  const at = boughtAt ? new Date(boughtAt) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const [date, time] = tokyoMinute.format(at).split(/\s+/);
  return date === eventDay ? time : `${date.slice(5).replace('-', '/')} ${time}`;
}

function useIsNarrow(ref: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const page = ref.current;
    if (!page || typeof ResizeObserver === 'undefined') return undefined;
    const sync = () => {
      const { width } = page.getBoundingClientRect();
      // A hidden page measures zero. It keeps the layout it had.
      if (width > 0) setNarrow(width < TWO_COLUMN_PX);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(page);
    return () => observer.disconnect();
  }, [ref]);
  return narrow;
}

function BoothList({ id, runner, showVenue, onInspect }: {
  id?: string; runner: RunnerSummary; showVenue: boolean; onInspect: RunnerSettlementPageProps['onInspectBooth'];
}) {
  const { t } = useTasksMessages();
  const { r } = useReconciliationV2Copy();
  const displayCode = useBoothCodeDisplay();
  return <ul className="rs-booths" id={id}>
    {runner.booths.map(booth => {
      const code = displayCode(booth.boothCode) || t('commonUnlocatedBooth');
      const day = dayTag(booth);
      const time = purchaseTime(booth);
      const place = showVenue || !booth.hallName ? [booth.venueName, booth.hallName].filter(Boolean).join(' · ') : booth.hallName;
      return <li key={booth.key} className="rs-booth">
        <div className="rs-booth-id">
          {day || place ? <p className="rs-place">
            {day ? <span className="ui-mono">{day}</span> : null}
            {place ? <span>{place}</span> : null}
          </p> : null}
          <p className="rs-name">
            <b className="ui-mono">{code}</b>
            {booth.boothName ? <span>{booth.boothName}</span> : null}
            <span className="rs-pill whitespace-nowrap" data-outcome={booth.outcome}>{r(OUTCOME_LABELS[booth.outcome])}</span>
          </p>
        </div>
        <div className="rs-what">
          {booth.itemSummary || booth.actualQuantity > 0 ? <p>
            {booth.itemSummary}
            {booth.actualQuantity > 0 ? <span className="rs-qty ui-num">{r('runnerCopyCount', { n: booth.actualQuantity })}</span> : null}
          </p> : null}
          {booth.note ? <p className="rs-booth-note">{booth.note}</p> : null}
        </div>
        <div className="rs-booth-sum">
          <strong className="ui-mono">{ledgerMoney(booth.actualMinor)}</strong>
          {booth.unknownCount > 0 ? <span className="rs-pill whitespace-nowrap" data-tone="warn">{r('runnerPriceTbd')}</span> : null}
        </div>
        <div className="rs-booth-foot">
          {time ? <time className="ui-mono" dateTime={booth.boughtAt ?? undefined}>{time}</time> : null}
          <button type="button" className="rs-go whitespace-nowrap" aria-label={`${r('runnerInspect')}: ${code}`}
            onClick={() => onInspect({ taskId: booth.taskId, requestId: booth.requestId })}>
            {r('runnerInspect')}<ArrowUpRight className="shrink-0" size={14} aria-hidden="true" />
          </button>
        </div>
      </li>;
    })}
  </ul>;
}

/** Who paid what, for settling up inside the group: totals, a text to paste into the chat, and the booths behind each figure. */
export function RunnerSettlementPage({
  report, eventName, eventId, eventDay = null, scopeLabel, loaded, loading, isMobile = false, scopeControls, onBackToLedger, onInspectBooth,
}: RunnerSettlementPageProps) {
  const { locale, r } = useReconciliationV2Copy();
  const { state: copyState, copy } = useTextCopy();
  const detailId = useId();
  const pageRef = useRef<HTMLElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const narrow = useIsNarrow(pageRef);
  const inline = isMobile || narrow;
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  // A runner who leaves the day/hall scope takes the open details along.
  const expanded = report.runners.find(runner => runner.runnerKey === expandedKey);
  const showVenue = useMemo(() => new Set(report.runners.flatMap(runner => runner.booths.map(booth => booth.venueName))).size > 1, [report]);
  const exportOptions = { eventName, scopeLabel, locale, unknownBuyerLabel: r('runnersUnknownBuyer') };
  const copied = copyState === 'copied';
  const kpis = [
    ['runnersKpiPeople', report.runners.length],
    ['runnersKpiBooths', report.totalBoothCount],
    ['runnersKpiCopies', report.totalActualQuantity],
  ] as const;
  const countsOf = (runner: RunnerSummary) =>
    `${r('runnerBoothCount', { n: runner.boothCount })} · ${r('runnerCopyCount', { n: runner.totalActualQuantity })}`;

  // The panel sits below all the cards, often out of view.
  useEffect(() => {
    if (!expandedKey || inline) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panelRef.current?.scrollIntoView({ block: 'nearest', behavior: calm ? 'auto' : 'smooth' });
  }, [expandedKey, inline]);

  const closePanel = () => {
    // The close button is about to go away, so focus returns to the card it belongs to.
    pageRef.current?.querySelector<HTMLButtonElement>('.rs-card-face[aria-expanded="true"]')?.focus();
    setExpandedKey(null);
  };

  const unrecordedNote = report.unrecordedLineCount > 0
    ? <p className="rs-note ui-num">{r('runnersUnrecorded', { n: report.unrecordedLineCount })}</p> : null;

  return <section ref={pageRef} className="rs-page" data-ui-root="" data-mobile={isMobile || undefined} aria-label={r('runnersTitle')} aria-busy={loading || !loaded}>
    <header className="rs-head">
      <div className="rs-head-text"><h2>{r('runnersTitle')}</h2><p>{r('runnersSubtitle')}</p></div>
      {scopeControls ? <div className="rs-scope">{scopeControls}</div> : null}
      <button type="button" className="rv2-btn whitespace-nowrap" onClick={onBackToLedger}>
        <ArrowLeft className="shrink-0" size={16} aria-hidden="true" />{r('studioBackToLedger')}
      </button>
    </header>

    {loaded && report.runners.length === 0 ? <div className="rs-empty" role="status">
      <Wallet className="shrink-0" size={26} aria-hidden="true" />
      <strong>{r('runnersEmpty')}</strong>
      <p>{r('runnersEmptyHint')}</p>
      {unrecordedNote}
    </div> : <>
      <div className="rs-summary">
        <div className="rs-total">
          <p className="rs-total-label">{r('runnersTotalLabel')}<span>{scopeLabel}</span></p>
          <strong className="ui-mono">{loaded ? ledgerMoney(report.totalActualMinorKnown) : '—'}</strong>
        </div>
        <div className="rs-facts">
          <ul className="rs-kpis">
            {kpis.map(([label, value]) => <li key={label} className="rs-kpi">{r(label)}<b className="ui-num">{loaded ? value : '—'}</b></li>)}
            {report.totalUnknownCount > 0 ? <li><PendingPricePill count={report.totalUnknownCount} /></li> : null}
          </ul>
          {unrecordedNote}
        </div>
        <div className="rs-actions">
          <button type="button" className="rv2-btn rv2-btn--primary whitespace-nowrap" disabled={!loaded} data-copied={copied || undefined}
            onClick={() => void copy(formatRunnerSettlementText(report, exportOptions))}>
            {copied ? <Check className="shrink-0" size={16} strokeWidth={2.6} aria-hidden="true" /> : <Copy className="shrink-0" size={16} aria-hidden="true" />}
            {r(copied ? 'runnersCopied' : 'runnersCopyBtn')}
          </button>
          <button type="button" className="rv2-btn whitespace-nowrap" disabled={!loaded}
            onClick={() => downloadRunnerSettlementCsv(report, { ...exportOptions, eventId, eventDay })}>
            <Download className="shrink-0" size={16} aria-hidden="true" />{r('runnersExportCsv')}
          </button>
          <p className={copyState === 'failed' ? 'rs-notice' : 'rs-sr'} role="status">
            {copyState === 'failed' ? r('runnersCopyFailed') : copied ? r('runnersCopied') : null}
          </p>
        </div>
      </div>

      {loaded ? <ul className="rs-grid">
        {report.runners.map(runner => {
          const open = runner.runnerKey === expandedKey;
          return <li key={runner.runnerKey} className="rs-card" data-open={open ? inline ? 'inline' : 'panel' : undefined}>
            <button type="button" className="rs-card-face" aria-expanded={open} aria-controls={open ? detailId : undefined}
              title={r(open ? 'runnerCollapse' : 'runnerExpand')} onClick={() => setExpandedKey(open ? null : runner.runnerKey)}>
              <span className="rs-card-top">
                <RunnerAvatar runner={runner} />
                <span className="rs-who"><b>{runnerDisplayName(runner, r)}</b><small className="ui-num">{countsOf(runner)}</small></span>
                <ChevronDown className="rs-chevron shrink-0" size={18} aria-hidden="true" />
              </span>
              <strong className="rs-card-sum ui-mono">{ledgerMoney(runner.actualMinorKnown)}</strong>
              <RunnerOutcomePills runner={runner} />
            </button>
            {open && inline ? <BoothList id={detailId} runner={runner} showVenue={showVenue} onInspect={onInspectBooth} /> : null}
          </li>;
        })}
      </ul> : <>
        <p className="rs-sr" role="status">{loading ? r('runnersLoading') : null}</p>
        <div className="rs-grid" aria-hidden="true">{GHOST_CARDS.map(key => <i key={key} className="rs-ghost" data-loading={loading || undefined} />)}</div>
      </>}

      {expanded && !inline ? <section key={expanded.runnerKey} ref={panelRef} id={detailId} className="rs-detail"
        aria-label={`${runnerDisplayName(expanded, r)} · ${countsOf(expanded)}`}>
        <header className="rs-detail-head">
          <RunnerAvatar runner={expanded} />
          <h3>{runnerDisplayName(expanded, r)}</h3>
          <strong className="ui-mono">{ledgerMoney(expanded.actualMinorKnown)}</strong>
          <small className="ui-num">{countsOf(expanded)}</small>
          <button type="button" className="rs-close" aria-label={r('runnerCollapse')} title={r('runnerCollapse')} onClick={closePanel}>
            <X className="shrink-0" size={18} aria-hidden="true" />
          </button>
        </header>
        <BoothList runner={expanded} showVenue={showVenue} onInspect={onInspectBooth} />
      </section> : null}
    </>}
  </section>;
}

export default RunnerSettlementPage;
