import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { ArrowLeft, Building2, ChevronDown, ChevronRight, CircleCheck, Download, ExternalLink, Image as ImageIcon, ImageDown, Pencil,
  ReceiptText, RotateCcw, Search, TriangleAlert, User, X } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeBoothInfoUrl, openBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { COMPARISON_ALL, DEFAULT_COMPARISON_FILTERS, comparisonDiffLabels, comparisonHallKey, isComparisonFiltersClean, normalizeComparisonKeys,
  type ComparisonDiffFilter, type ComparisonFilters, type ComparisonKind } from '../lib/comparison-filters.ts';
import type { CloudDemandTask, FieldDemandImage } from '../lib/cloud-demand.ts';
import { useFieldImageSource, type FieldImageGalleryEntry } from '../lib/field-image-gallery.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import FieldImageViewer from './FieldImageViewer.tsx';
import FieldCachedImage from './FieldCachedImage.tsx';
import { matchBoothReceiptProduct } from '../lib/field-booth-purchase.ts';
import { fieldBoothProductGroups, fieldBoothTodoKey, suggestedPurchasePrice } from '../lib/field-booth-todos.ts';
import {
  countPendingAllocationReceipts, formatSignedYenDelta, groupReconciliationItems, reconciliationGroupByOptions,
  reconciliationGroupItemFromFieldItem, reconciliationQuantityDiffKind,
  type ReconciliationAnomalyKind, type ReconciliationGroup, type ReconciliationGroupBy, type ReconciliationGroupedPendingAllocation,
  type ReconciliationGroupableItem,
} from '../lib/reconciliation-grouped-view.ts';
import { buildVenueHallFilterGroups, shouldShowHallFilter } from '../lib/task-management-filters.ts';
import { fieldInteger } from './FieldPurchaseEditor.tsx';
import FieldFormalSettlement, { FrozenLedgerTaskActions } from './FieldFormalSettlement.tsx';
import { FieldProductPriceFacts, paidLabel } from './FieldReceiptPrices.tsx';
import FieldBoothAllocationPanel from './FieldBoothAllocationPanel.tsx';
import FilterPopoverSelect from './FilterPopoverSelect.tsx';
import { operationId } from '../lib/id.ts';
import { withFieldRequestDeadline, type FieldOperationsSnapshot, type FieldTaskState } from '../lib/field-operations.ts';
import { FormalSettlementError, loadFormalSettlement, submitFormalSettlement,
  type FormalCommand, type FormalReport } from '../lib/field-formal-settlement.ts';
import {
  correctionResultStatus, exportReconciliation, ledgerBoothLabel, ledgerMetrics, ledgerMoney, ledgerResultLabels, ledgerStatus, ledgerTotal,
  loadReconciliation, ReconciliationError, saveReconciliation,
  type LedgerMetric, type ReconciliationCommand, type ReconciliationLine, type ReconciliationReport,
} from '../lib/field-reconciliation.ts';
import './booth-info-url-popover.css';
import './field-settlement.css';

const boothKey = (line: ReconciliationLine) => JSON.stringify([line.eventDay, line.venueName, line.hallName, line.boothCode]);
const boothLocation = (line: ReconciliationLine) => [
  line.dayNumber ? '第 ' + line.dayNumber + ' 天' : null, line.eventDay, line.venueName, line.hallName,
].filter(Boolean).join(' · ') || '未定位活动日或场馆';

/** Quick jump to a booth's information link. Same smart X-app handling as the booth detail header. */
export function BoothInfoLink({ url, label, className }: { url?: string | null; label?: string | null; className?: string }) {
  const href = normalizeBoothInfoUrl(url);
  if (!href) return null;
  let host = '';
  try { host = new URL(href).hostname; } catch { /* The normalized URL is always parseable. */ }
  return <button type="button" className={'booth-url-trigger booth-info-jump' + (className ? ' ' + className : '')} data-bound="true"
    data-no-swipe data-no-long-press aria-label={'打开摊位资讯链接' + (label ? '：' + label : '')} title={host || undefined}
    onPointerDown={event => event.stopPropagation()}
    onClick={event => {
      event.preventDefault();
      event.stopPropagation();
      openBoothInfoUrl(href);
    }}><ExternalLink size={14} aria-hidden="true" /><span className="booth-url-dot" aria-hidden="true" /></button>;
}

type ComparisonOption = { value: string; label: string; count?: number };

/** Customer, hall and difference filters shared by the mobile page and the desktop workspace. */
export function ComparisonFilterControls({ filters, options, onChange, density = 'comfortable', customerControl, hallHint, hideHall, trailing }: {
  filters: ComparisonFilters;
  options: { customers: readonly ComparisonOption[]; halls: readonly ComparisonOption[] };
  onChange: (next: ComparisonFilters) => void;
  density?: 'comfortable' | 'compact';
  customerControl?: ReactNode;
  hallHint?: string;
  /** The host already offers its own hall selector. */
  hideHall?: boolean;
  trailing?: ReactNode;
}) {
  const clean = isComparisonFiltersClean(filters);
  const customerKeys = normalizeComparisonKeys(filters.customer);
  const hallKeys = normalizeComparisonKeys(filters.hall);
  const customerSelectValue = customerKeys[0] ?? COMPARISON_ALL;
  const hallSelectValue = hallKeys[0] ?? COMPARISON_ALL;
  const diffs: ComparisonDiffFilter[] = ['all', 'diff-only', 'identical'];
  return <div className="field-comp-filter-rail" role="toolbar" aria-label="对照筛选" data-density={density}>
    <div className="field-comp-filter-rail__row">
      {customerControl !== undefined ? customerControl : <label className="field-comp-select-chip" data-active={customerKeys.length > 0 || undefined}>
        <User size={14} aria-hidden="true" />
        <select aria-label="按客户筛选" value={customerSelectValue} onChange={event => onChange({ ...filters, customer: event.target.value })}>
          <option value={COMPARISON_ALL}>全部客户</option>
          {options.customers.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>}
      {!hideHall && <label className="field-comp-select-chip" data-active={hallKeys.length > 0 || undefined}>
        <Building2 size={14} aria-hidden="true" />
        <select aria-label="按展厅筛选" value={hallSelectValue} onChange={event => onChange({ ...filters, hall: event.target.value })}>
          <option value={COMPARISON_ALL}>全部展厅</option>
          {options.halls.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        {hallHint && <small className="field-comp-select-chip__hint">{hallHint}</small>}
      </label>}
      <div className="field-comp-diff-seg" role="group" aria-label="与原需求的差异">
        {diffs.map(value => <button type="button" key={value} aria-pressed={filters.diff === value}
          data-active={filters.diff === value} data-tone={value === 'diff-only' ? 'warn' : value === 'identical' ? 'ok' : undefined}
          onClick={() => onChange({ ...filters, diff: value })}>{comparisonDiffLabels[value]}</button>)}
      </div>
      {!clean && <button type="button" className="field-comp-filter-rail__reset"
        onClick={() => onChange(DEFAULT_COMPARISON_FILTERS)}><RotateCcw size={13} aria-hidden="true" /> 重置</button>}
      {trailing}
    </div>
    {filters.diff !== 'all' && <p className="field-comp-filter-rail__hint">尚未记录的项目不算有差异，也不算完全一致，只在「全部」中显示。</p>}
  </div>;
}

export function LedgerTask({ line, focused, busy, feedback, onSave, onEdit, frozen, formalAction, hideTitle,
  hideDraftCorrection, requirePricedConfirmation, showBoothName }: {
  line: ReconciliationLine;
  focused: boolean;
  busy: boolean;
  feedback: { error?: string; notice?: string } | undefined;
  onSave?: (command: ReconciliationCommand) => Promise<boolean>;
  onEdit?: () => void;
  frozen: boolean;
  formalAction?: Parameters<typeof FrozenLedgerTaskActions>[0];
  hideTitle?: boolean;
  hideDraftCorrection?: boolean;
  requirePricedConfirmation?: boolean;
  showBoothName?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const target = useRef<HTMLElement>(null);
  const proposal = line.proposal;
  const commandBase = line.taskId && line.purchaseId
    ? { taskId: line.taskId, purchaseId: line.purchaseId, reviewRevision: line.reviewRevision } : null;
  const canConfirm = Boolean((!line.recorderId || proposal) &&
    (!requirePricedConfirmation || (proposal ? proposal.amountMinor : line.actualMinor) !== null));
  const showCorrection = !hideDraftCorrection;
  const unit = line.unitLabel || '';
  const recorded = line.resultStatus !== null && line.quantity !== null;
  const unitPriceText = line.quantity !== null && line.quantity > 0
    ? line.boothPricing
      ? line.unitPriceMinor !== null ? '分摊单价 ' + ledgerMoney(line.unitPriceMinor) : null
      : '单价 ' + ledgerMoney(line.unitPriceMinor)
    : null;
  const correction = line.correctionMinor === null ? null : BigInt(line.correctionMinor);
  const correctionSign = correction === null ? undefined : correction > 0n ? 'pos' : correction < 0n ? 'neg' : 'zero';
  const correctionText = correction === null ? '—' : correction === 0n ? `${ledgerMoney(0n)}（无差异）` : formatSignedYenDelta(correction);
  const showOriginal = frozen && line.originalActualMinor !== undefined && (line.originalActualMinor !== line.actualMinor ||
    line.originalQuantity !== line.quantity || line.originalResultStatus !== line.resultStatus);

  useEffect(() => {
    if (focused) target.current?.scrollIntoView({ block: 'nearest' });
  }, [focused]);

  return <article ref={target} className="field-ledger-task" data-focused={focused || undefined}>
    {!hideTitle && <div className="field-ledger-task-title">
      <div><strong>{line.itemName.trim() || '纯摊位任务'}</strong>{line.customerName && <small>{line.customerName}</small>}
        {showBoothName && line.boothName && <small className="field-ledger-circle-name">{line.boothName}</small>}</div>
      <span>{frozen ? '正式账目' : ledgerStatus(line)}</span>
    </div>}
    <section className="field-ledger-compare" aria-label="原需计划与实际结果对比">
      <div className="field-ledger-compare__cols">
        <div className="field-ledger-compare__col" data-side="plan">
          <span className="field-ledger-compare__label">{line.boothExpenseId ? '原摊位费用' : '原需计划'}</span>
          {line.boothExpenseId ? <>
            <strong className="field-ledger-compare__amount">{ledgerMoney(line.originalReceiptAmountMinor ?? null)}</strong>
            <small className="field-ledger-compare__sub">无实购商品</small>
          </> : line.unallocatedItemId ? <>
            <strong className="field-ledger-compare__amount" data-empty="">—</strong>
            <small className="field-ledger-compare__sub">未分配项 · 无原需求</small>
          </> : <>
            <strong className="field-ledger-compare__amount">{ledgerMoney(line.plannedMinor)}</strong>
            <small className="field-ledger-compare__sub">
              <span>{line.quantityRequested}{unit}</span>
              <span>参考 {ledgerMoney(line.referencePriceMinor)}</span>
            </small>
          </>}
        </div>
        <div className="field-ledger-compare__col" data-side="actual" data-pending={!line.boothExpenseId && !recorded ? '' : undefined}>
          <span className="field-ledger-compare__label">{line.boothExpenseId ? '核对金额' : line.unallocatedItemId ? '实购记录'
            : line.boothPricing ? '本需求分摊' : '实际结果'}</span>
          {line.boothExpenseId ? <strong className="field-ledger-compare__amount">{ledgerMoney(line.actualMinor)}</strong>
            : recorded ? <>
              <strong className="field-ledger-compare__amount">{ledgerMoney(line.actualMinor)}</strong>
              <small className="field-ledger-compare__sub">
                <span>{line.quantity}{unit} · {ledgerResultLabels[line.resultStatus!]}</span>
                {unitPriceText && <span>{unitPriceText}</span>}
              </small>
            </> : <>
              <strong className="field-ledger-compare__amount" data-empty="">—</strong>
              <small className="field-ledger-compare__sub">{line.boothPricing?.pendingAllocation ? '待分配' : '尚未记录'}</small>
            </>}
        </div>
      </div>
      {line.boothPricing && <dl className="field-ledger-booth-pricing">
        <FieldProductPriceFacts {...line.boothPricing} quantity={line.boothPricing.productQuantity} requestedQuantity={line.boothPricing.productRequestedQuantity} />
        <div><dt>{paidLabel(line.boothPricing.amountSource)}</dt><dd>{ledgerMoney(line.boothPricing.receiptAmountMinor)}</dd></div>
      </dl>}
      {showOriginal && <p className="field-ledger-original">
        <span className="field-ledger-original__label">原购买记录</span>
        <span className="field-ledger-original__value">{line.originalQuantity ?? '—'}{line.originalQuantity != null && unit}
          {line.originalResultStatus && <> · {ledgerResultLabels[line.originalResultStatus]}</>}
          {' · '}{ledgerMoney(line.originalActualMinor ?? null)}</span>
      </p>}
      <div className="field-ledger-compare__delta" data-sign={correctionSign}>
        <span>差额 / 补正</span>
        <strong>{correctionText}</strong>
      </div>
    </section>
    <div className="field-ledger-meta">
      <span className="field-ledger-meta__people">
        <span><small>购买人</small>{line.buyerName || '—'}</span>
        <span aria-hidden="true">·</span>
        <span><small>录入人</small>{line.recorderName || '—'}</span>
      </span>
      {onEdit && !line.boothExpenseId && !line.unallocatedItemId && <button type="button" className="text-button field-ledger-meta__edit"
        disabled={busy} onClick={onEdit}><Pencil size={14} aria-hidden="true" />编辑摊位号与商品图</button>}
    </div>
    {line.note && <div className="field-ledger-note-card">
      <span className="field-ledger-card-label">备注</span>
      <p className="field-ledger-note">{line.note}</p>
    </div>}
    {proposal && <div className="field-ledger-proposal">
      <strong className="field-ledger-proposal__title">{proposal.actorName} 提出的补正</strong>
      <dl className="field-ledger-proposal__facts">
        {!line.boothExpenseId && <>
          <div><dt>数量</dt><dd>{proposal.quantity}{unit}</dd></div>
          <div><dt>状态</dt><dd>{ledgerResultLabels[proposal.resultStatus]}</dd></div>
          {proposal.quantity > 0 && <div><dt>单价</dt><dd>{ledgerMoney(proposal.unitPriceMinor)}</dd></div>}
        </>}
        <div><dt>金额</dt><dd>{ledgerMoney(proposal.amountMinor)}</dd></div>
      </dl>
      {proposal.note && <p className="field-ledger-note">{proposal.note}</p>}
    </div>}
    {feedback?.error && <p className="field-error" role="alert">{feedback.error}</p>}
    {feedback?.notice && <p className="field-notice" role="status">{feedback.notice}</p>}
    {onSave && commandBase && (editing ? <ReconciliationEditor line={line} base={commandBase} busy={busy}
      onCancel={() => setEditing(false)} onSave={async command => { if (await onSave(command)) setEditing(false); }} />
      : (showCorrection || canConfirm) && <div className="field-ledger-actions" data-layout={showCorrection && canConfirm ? 'split' : 'single'}>
        {showCorrection && <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(true)}>
          {proposal ? '修改补正' : '提出补正'}
        </button>}
        {canConfirm && <button type="button" className="field-primary" disabled={busy}
          onClick={() => void onSave({ ...commandBase, type: 'confirm' })}>{proposal ? '确认补正' : '确认记录'}</button>}
      </div>)}
    {formalAction && <FrozenLedgerTaskActions key={formalAction.versionId} {...formalAction} />}
  </article>;
}

function ReconciliationEditor({ line, base, busy, onCancel, onSave }: {
  line: ReconciliationLine;
  base: Pick<ReconciliationCommand, 'taskId' | 'purchaseId' | 'reviewRevision'>;
  busy: boolean;
  onCancel: () => void;
  onSave: (command: ReconciliationCommand) => Promise<void>;
}) {
  const initial = line.proposal ?? line;
  const [original] = useState(base);
  const [quantity, setQuantity] = useState(String(initial.quantity ?? ''));
  const [price, setPrice] = useState(String(initial.unitPriceMinor ?? ''));
  const [note, setNote] = useState(initial.note ?? '');
  const [cancelled, setCancelled] = useState(initial.resultStatus === 'cancelled');
  const [markPartial, setMarkPartial] = useState(initial.resultStatus === 'partial');
  const count = fieldInteger(quantity, 1_000_000);
  const resultStatus = correctionResultStatus(line, count, markPartial);
  const [error, setError] = useState('');
  const changed = original.purchaseId !== base.purchaseId || original.reviewRevision !== base.reviewRevision;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || changed) return;
    const unitPriceMinor = price.trim() ? fieldInteger(price) : null;
    if (count === null || (price.trim() && unitPriceMinor === null)
      || (unitPriceMinor !== null && !Number.isSafeInteger(count * unitPriceMinor))) {
      setError('请填写有效的实际数量和日元单价。价格未知时可以留空。');
      return;
    }
    setError('');
    void onSave({ ...original, type: 'propose', quantity: count, unitPriceMinor, note, cancelled: count === 0 && cancelled,
      ...(resultStatus && { resultStatus }) });
  }

  return <form className="live-field-form field-ledger-editor" onSubmit={submit}>
    <div className="field-entry-grid">
      {!line.boothExpenseId && <label>实际数量<input inputMode="numeric" value={quantity} onChange={event => setQuantity(event.target.value)}
        disabled={busy || changed} required /></label>}
      <label>{line.boothExpenseId ? '摊位费用（日元）' : line.boothPricing ? '分摊单价（日元）' : '实际单价（日元）'}<input inputMode="numeric" placeholder="未知可留空" value={price}
        onChange={event => setPrice(event.target.value)} disabled={busy || changed} /></label>
    </div>
    {resultStatus && <label className="live-field-inline"><input type="checkbox" checked={markPartial}
      onChange={event => setMarkPartial(event.target.checked)} disabled={busy || changed} />标记为少货</label>}
    {count === 0 && <label className="live-field-inline"><input type="checkbox" checked={cancelled}
      onChange={event => setCancelled(event.target.checked)} disabled={busy || changed} />取消这项购买</label>}
    <label>补正说明<textarea value={note} onChange={event => setNote(event.target.value)} rows={2}
      maxLength={2000} disabled={busy || changed} /></label>
    {changed && <p className="field-notice" role="status">账目已更新。关闭编辑后重新核对最新记录。</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="field-ledger-actions" data-layout="split">
      <button type="button" className="secondary" onClick={onCancel} disabled={busy}>关闭编辑</button>
      <button type="submit" className="field-primary" disabled={busy || changed}>{busy ? '正在保存…' : '提交补正'}</button>
    </div>
  </form>;
}

type ReviewProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  eventDay?: string | null;
  scope?: 'day' | 'event';
  eventDays?: readonly string[];
  revision?: string;
  focusTaskId?: string | null;
  onEditTask?: (id: string) => void;
  onEditBooth?: (ids: string[]) => void;
  onRevision?: () => void;
  onBusyChange?: (busy: boolean) => void;
  /** `inline` embeds the review in the page: no sheet-keyboard hooks and no extra chrome. */
  variant?: 'sheet' | 'inline';
  /** Limits the booths, totals and counts shown. CSV export and settlement actions still cover the whole day. */
  lineFilter?: (line: ReconciliationLine) => boolean;
  /**
   * Shows a 当日结算 / 整场汇总 switch above the review so one entry covers the day's frozen versions and the
   * multi-day summary. Defaults to on for a dated `scope="day"` sheet. Never shown for the inline variant.
   */
  allowScopeSwitch?: boolean;
};

export default function FieldSettlementReview(props: ReviewProps) {
  return <LedgerScope key={JSON.stringify([props.userId, props.teamId, props.eventId, props.eventDay, props.scope, props.focusTaskId])}
    {...props} />;
}

const settlementScopeLabels = { day: '当日结算', event: '整场汇总' } as const;

function LedgerScope(props: ReviewProps) {
  const [pickedDay, setPickedDay] = useState<string | null>();
  const [scopeChoice, setScopeChoice] = useState<'day' | 'event'>();
  const [busy, setBusy] = useState(false);
  const parentBusyChange = useRef(props.onBusyChange);
  parentBusyChange.current = props.onBusyChange;
  const reportBusy = useCallback((value: boolean) => {
    setBusy(value);
    parentBusyChange.current?.(value);
  }, []);
  // The day sheet needs a concrete day to come back to after visiting the summary.
  const switchable = props.variant !== 'inline' && typeof props.eventDay === 'string'
    && (props.allowScopeSwitch ?? props.scope === 'day');
  const scope = switchable ? scopeChoice ?? props.scope : props.scope;
  const eventSummary = scope === 'event' || (scope === undefined && props.eventDay === undefined);
  const summarizing = eventSummary && pickedDay === undefined;
  const day = pickedDay === undefined ? (scope === 'event' ? null : props.eventDay ?? null) : pickedDay;
  const review = <LedgerReview key={JSON.stringify([scope ?? null, day, summarizing])} {...props} scope={scope} eventDay={day}
    summarizing={summarizing} onBusyChange={reportBusy}
    onOpenDay={setPickedDay} onBackToSummary={eventSummary && !summarizing ? () => setPickedDay(undefined) : undefined} />;
  if (!switchable) return review;
  const current = scope === 'event' ? 'event' : 'day';
  return <>
    <div className="field-rec-scope-switch" role="group" aria-label="结算范围">
      {(['day', 'event'] as const).map(value => <button type="button" key={value} aria-pressed={current === value}
        data-active={current === value || undefined} disabled={busy && current !== value}
        onClick={() => {
          if (busy || current === value) return;
          setPickedDay(undefined);
          setScopeChoice(value);
        }}>{settlementScopeLabels[value]}</button>)}
    </div>
    {review}
  </>;
}

function LedgerReview({ client, userId, teamId, eventId, eventDay, revision, focusTaskId, onEditTask, onEditBooth,
  eventDays, summarizing, onOpenDay, onBackToSummary, onRevision, onBusyChange, variant = 'sheet', lineFilter }: ReviewProps & {
  eventDay: string | null;
  summarizing: boolean;
  onOpenDay: (day: string | null) => void;
  onBackToSummary?: () => void;
}) {
  const [report, setReport] = useState<ReconciliationReport>();
  const [formal, setFormal] = useState<FormalReport>();
  const [formalError, setFormalError] = useState('');
  const [formalLoading, setFormalLoading] = useState(true);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [formalFeedback, setFormalFeedback] = useState<{ text: string; error?: boolean; revision?: string; taskId?: string }>();
  const [readError, setReadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [metric, setMetric] = useState<LedgerMetric>('actualMinor');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>();
  const [feedback, setFeedback] = useState<{ taskId: string; error?: string; notice?: string; revision?: string }>();
  const [saving, setSaving] = useState(false);
  const [allocationsPending, setAllocationsPending] = useState(false);
  const write = useRef<AbortController | undefined>(undefined);
  const retry = useRef<{ payload: string; id: string } | undefined>(undefined);
  const formalRetry = useRef<{ payload: string; id: string } | undefined>(undefined);
  const expectedWrite = feedback?.revision;
  const expectedFormalWrite = formalFeedback?.revision;
  const activeDay = formal?.days.find(day => day.day === eventDay);
  const showingSummary = summarizing || Boolean(formal && !activeDay);
  const frozen = !summarizing && Boolean(activeDay?.latestVersion);
  const frozenVersion = frozen && !formalError && formal?.version &&
    formal.version.id === (versionId ?? activeDay?.latestVersion?.id) ? formal.version : undefined;
  const visibleReport = frozenVersion && formal ? { eventName: frozenVersion.eventName, revision: formal.revision, lines: frozenVersion.lines }
    : frozen ? undefined : report;
  const busy = saving || (!frozen && Boolean(expectedWrite && (!report || BigInt(report.revision) < BigInt(expectedWrite)))) ||
    (!formalError && Boolean(expectedFormalWrite && (!formal || BigInt(formal.revision) < BigInt(expectedFormalWrite))));
  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);
  const draftWritable = !frozen && Boolean(activeDay) && !formal?.legacyFinalized && !formalError;
  const latest = frozenVersion && frozenVersion.id === activeDay?.latestVersion?.id;
  const transferDays = (eventDays ?? formal?.days.flatMap(day => day.day ?? []) ?? []).filter(day => day !== eventDay);

  useEffect(() => () => write.current?.abort(), [client, userId, teamId, eventId]);

  useEffect(() => {
    const request = new AbortController();
    setFormalLoading(true);
    setFormalError('');
    const requestScope = { client, userId, teamId, eventId };
    void withFieldRequestDeadline(request.signal, async signal => {
      const next = await loadFormalSettlement(requestScope, eventDay, versionId, signal);
      if (summarizing || eventDay || versionId || next.version) return next;
      const undated = next.days.find(day => day.day === null)?.latestVersion;
      return undated ? loadFormalSettlement(requestScope, null, undated.id, signal) : next;
    })
      .then(next => { if (!request.signal.aborted) setFormal(next); })
      .catch(cause => {
        if (request.signal.aborted) return;
        if (cause instanceof FormalSettlementError && cause.reload) {
          setFormal(undefined);
          setReport(undefined);
        }
        setFormalError(cause instanceof Error ? cause.message : '正式结算暂时无法读取。');
      }).finally(() => { if (!request.signal.aborted) setFormalLoading(false); });
    return () => request.abort();
  }, [client, userId, teamId, eventId, eventDay, versionId, revision, attempt, summarizing]);

  useEffect(() => {
    if (summarizing || frozen) return;
    const request = new AbortController();
    setReadError('');
    void loadReconciliation({ client, userId, teamId, eventId }, eventDay, request.signal).then(next => {
      if (request.signal.aborted) return;
      const current = eventDay === null ? { ...next, lines: next.lines.filter(line => line.eventDay === null) } : next;
      setReport(previous => !previous || BigInt(current.revision) >= BigInt(previous.revision) ? current : previous);
    }).catch(cause => {
      if (!request.signal.aborted) {
        if (cause instanceof ReconciliationError && cause.reload) setReport(undefined);
        setReadError(cause instanceof Error ? cause.message : '账目暂时无法读取。');
      }
    });
    return () => request.abort();
  }, [client, userId, teamId, eventId, eventDay, revision, attempt, summarizing, frozen]);

  const shownLines = useMemo(() => visibleReport && lineFilter ? visibleReport.lines.filter(lineFilter) : visibleReport?.lines ?? [],
    [visibleReport, lineFilter]);
  const groups = useMemo(() => {
    const booths = new Map<string, ReconciliationLine[]>();
    const search = query.trim().toLowerCase();
    for (const line of shownLines) {
      const key = boothKey(line);
      const rows = booths.get(key) ?? [];
      rows.push(line);
      booths.set(key, rows);
    }
    return [...booths].filter(([, lines]) => (!search || lines.some(line =>
      [line.boothCode, line.boothName, line.itemName, line.venueName, line.hallName, line.customerName, line.buyerName, line.recorderName]
        .some(text => text?.toLowerCase().includes(search))))
      && (metric !== 'correctionMinor' || lines.some(line => line.correctionMinor !== null && BigInt(line.correctionMinor) !== 0n)));
  }, [shownLines, query, metric]);
  const focusedLine = focusTaskId ? visibleReport?.lines.find(line => line.taskId === focusTaskId) : undefined;
  const activeBooth = expanded === undefined && focusedLine ? boothKey(focusedLine) : expanded;
  const incomplete = !frozen ? report?.lines.filter(line => line.purchaseId && (!line.recorderId || line.proposal)).length ?? 0 : 0;

  async function save(command: ReconciliationCommand) {
    if (write.current || busy || readError || !draftWritable || formalLoading) return false;
    const request = new AbortController();
    write.current = request;
    setFeedback({ taskId: command.taskId });
    setSaving(true);
    try {
      const payload = JSON.stringify(command);
      const operation = retry.current?.payload === payload ? retry.current.id : operationId();
      retry.current = { payload, id: operation };
      const nextRevision = await saveReconciliation({ client, userId, teamId, eventId }, command, operation, request.signal);
      if (request.signal.aborted) return false;
      retry.current = undefined;
      setFeedback({ taskId: command.taskId, revision: nextRevision,
        notice: command.type === 'propose' ? '补正已提交，等待确认。' : '记录已确认。' });
      setAttempt(value => value + 1);
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      setFeedback({ taskId: command.taskId, error: cause instanceof Error ? cause.message : '账目暂时无法保存。' });
      if (cause instanceof ReconciliationError && cause.reload) {
        retry.current = undefined;
        setAttempt(value => value + 1);
      }
      return false;
    } finally {
      if (write.current === request) write.current = undefined;
      if (!request.signal.aborted) setSaving(false);
    }
  }

  async function submitFormal(command: FormalCommand) {
    if (write.current || busy || formalError || formalLoading) return false;
    const request = new AbortController();
    write.current = request;
    setSaving(true);
    setFormalFeedback(undefined);
    try {
      const payload = JSON.stringify(command);
      const id = formalRetry.current?.payload === payload ? formalRetry.current.id : operationId();
      formalRetry.current = { payload, id };
      const receipt = await withFieldRequestDeadline(request.signal, signal =>
        submitFormalSettlement({ client, userId, teamId, eventId }, command, id, signal));
      if (request.signal.aborted) return false;
      formalRetry.current = undefined;
      if (command.type === 'freeze' || command.type === 'approve') setVersionId(null);
      setFormalFeedback({ revision: receipt.revision, text: command.type === 'freeze' ? '当日账目已结算。' : command.type === 'approve'
        ? '已批准，新的正式版本已生成。' : command.type === 'reject' ? '已驳回申请。' : '更正申请已提交。' });
      setAttempt(value => value + 1);
      onRevision?.();
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      setFormalFeedback({ text: cause instanceof Error ? cause.message : '结算操作暂时无法完成。', error: true,
        taskId: 'taskId' in command ? command.taskId : undefined });
      if (cause instanceof FormalSettlementError && cause.reload) {
        formalRetry.current = undefined;
        setAttempt(value => value + 1);
      }
      return false;
    } finally {
      if (write.current === request) write.current = undefined;
      if (!request.signal.aborted) setSaving(false);
    }
  }

  return <div className="live-field-form field-ledger" data-variant={variant} data-field-sheet-keyboard-first={variant === 'sheet' ? '' : undefined}>
    {formal && !formal.legacyFinalized && !frozen && !versionId && <FieldBoothAllocationPanel client={client} teamId={teamId}
      eventId={eventId} userId={userId} day={summarizing ? undefined : eventDay} revision={revision} settlement
      onPendingChange={setAllocationsPending} onSaved={() => {
        setFormalLoading(true);
        setAttempt(value => value + 1);
        onRevision?.();
      }} />}
    {formalError && <div className="field-ledger-toolbar">
      <p className="field-error" role="alert">{formalError}</p>
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>重试读取正式结算</button>
    </div>}
    {!formal && formalLoading && <p role="status">正在读取正式结算…</p>}
    {!formal && onBackToSummary && <button type="button" className="text-button field-formal-back" onClick={onBackToSummary}>
      <ArrowLeft size={16} aria-hidden />返回结算汇总</button>}
    {formal && <FieldFormalSettlement report={formal} day={eventDay} selectedVersion={versionId} summarizing={showingSummary}
      busy={busy || Boolean(formalError)} loading={formalLoading}
      canFreeze={report?.revision === formal.revision && !readError && !allocationsPending}
      feedback={formalFeedback?.taskId ? undefined : formalFeedback}
      onOpenDay={onOpenDay} onBackToSummary={onBackToSummary} onSelectVersion={setVersionId} onSubmit={submitFormal} />}
    {!showingSummary && !frozen && readError && <div className="field-ledger-toolbar">
      <p className="field-error" role="alert">{readError}</p>
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>重试读取</button>
    </div>}
    {!showingSummary && !frozen && !report && !readError && <p role="status">正在读取结算明细…</p>}
    {!showingSummary && visibleReport && <>
      <div className="field-ledger-metrics" aria-label="按金额查看摊位">
        {ledgerMetrics.map(([key, label]) => {
          const summary = ledgerTotal(shownLines, key);
          return <button type="button" key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}>
            <span>{label}</span><strong>{ledgerMoney(summary.amount)}</strong>
            {summary.unknown > 0 && <small>{summary.unknown} 项金额待定</small>}
          </button>;
        })}
      </div>
      <p className="field-ledger-caption">计划金额按需求数量乘以参考单价计算。补正金额为实际金额与计划金额之差。</p>
      <div className="field-ledger-toolbar">
        <span>{shownLines.length} 项{lineFilter && visibleReport.lines.length !== shownLines.length && ' / 全部 ' + visibleReport.lines.length + ' 项'}{incomplete > 0 && ' · ' + incomplete + ' 项待核对'}</span>
        <button type="button" className="secondary" disabled={(!visibleReport.lines.length && !frozenVersion) || busy || (!frozen && !!readError)}
          onClick={() => exportReconciliation(visibleReport, eventId, eventDay, frozenVersion)}><Download size={16} aria-hidden />
          {frozenVersion ? `导出 V${frozenVersion.version} CSV` : '导出对照草稿 CSV'}</button>
      </div>
      {shownLines.length > 0 && <label className="field-search"><Search size={17} aria-hidden />
        <input aria-label="搜索账目" placeholder="搜索摊位、社团、商品或成员" value={query} onChange={event => setQuery(event.target.value)} />
      </label>}
      {focusTaskId && !focusedLine && <p className="field-notice" role="status">这项任务不在当前账目范围内。</p>}
      {!groups.length && <p className="field-shared-empty">{query.trim() ? '没有符合条件的账目。' :
        metric === 'correctionMinor' && shownLines.length ? '目前没有已知金额有差异的摊位。' : '还没有可查看的任务。'}</p>}
      {groups.map(([key, lines]) => {
        const group = ledgerTotal(lines, metric);
        const first = lines[0];
        const sharedName = lines.every(line => (line.boothName ?? null) === (first.boothName ?? null));
        const boothName = sharedName ? first.boothName : undefined;
        const opened = key === activeBooth;
        const buyers = new Map(lines.flatMap(line => line.buyerId && line.buyerName ? [[line.buyerId, line.buyerName]] : []));
        const taskIds = lines.flatMap(line => line.taskId ?? []);
        const infoUrl = lines.map(line => resolveBoothInfoUrl(line)).find(Boolean) ?? null;
        return <section className="field-ledger-booth" key={key} aria-label={ledgerBoothLabel({ boothCode: first.boothCode, boothName })}>
          <div className="field-ledger-booth-head" data-has-link={infoUrl ? '' : undefined}>
          <button type="button" className="field-ledger-booth-trigger" aria-expanded={opened} onClick={() => setExpanded(opened ? null : key)}>
            <span><strong>{first.boothCode}</strong>
              {boothName && <small className="field-ledger-circle-name">{boothName}</small>}
              <small>{boothLocation(first)}</small></span>
            <span><strong>{ledgerMoney(group.amount)}</strong><small>{group.unknown > 0 && group.unknown + ' 项待定'}</small></span>
            <ChevronDown size={18} aria-hidden />
          </button>
          <BoothInfoLink url={infoUrl} label={boothName ?? first.boothCode} />
          </div>
          {opened && <div className="field-ledger-booth-body">
            {buyers.size > 1 && <p className="field-ledger-caption">购买人 · {[...buyers.values()].join('、')}</p>}
            {draftWritable && onEditBooth && taskIds.length > 0 && <button type="button" className="secondary" disabled={busy || !!readError || formalLoading}
              onClick={() => onEditBooth(taskIds)}>移动或删除这个摊位</button>}
            {lines.map(line => <LedgerTask key={line.requestId} line={line} focused={line.taskId === focusTaskId} busy={busy || !!readError || formalLoading}
              showBoothName={!sharedName}
              feedback={!frozen && feedback && feedback.taskId === line.taskId ? feedback : undefined} onSave={draftWritable ? save : undefined}
              onEdit={draftWritable && onEditTask && line.taskId ? () => onEditTask(line.taskId!) : undefined} frozen={frozen}
              formalAction={latest && frozenVersion && formal && line.taskId ? { line, day: eventDay, versionId: frozenVersion.id,
                proposals: formal.proposals, transferDays, busy: busy || formalLoading, onSubmit: submitFormal,
                submitError: formalFeedback?.error && formalFeedback.taskId === line.taskId ? formalFeedback.text : undefined } : undefined} />)}
          </div>}
        </section>;
      })}
    </>}
  </div>;
}

/* ── Mobile live-field reconciliation (Style C · Expressive) ─────────────────────────────────────────────────── */

type FieldUnallocatedItem = NonNullable<FieldOperationsSnapshot['unallocatedItems']>[number];
type RecTone = 'ok' | 'warn' | 'accent' | 'danger' | 'muted' | 'neutral';
type RecStatus = { label: string; tone: RecTone };
type ReconciliationScope = { client: SupabaseClient; userId: string; teamId: string; eventId: string };

export type MobileReconciliationShareTarget = { customerKey: string; customerLabel: string };
export type MobileReconciliationItemTarget = { taskId?: string; unallocatedItemId?: string };

type RecItem = {
  key: string;
  target: MobileReconciliationItemTarget;
  unallocated: boolean;
  boothCode: string;
  boothName: string | null;
  boothInfoUrl: string | null;
  itemName: string;
  unitLabel: string;
  customerName: string | null;
  quantityRequested: number | null;
  quantityActual: number | null;
  resultStatus: string | null;
  actualMinor: number | null;
  deltaMinor: bigint | null;
  pendingAllocation: boolean;
  status: RecStatus;
  line?: ReconciliationLine;
  confirmable: boolean;
  focused: boolean;
  /** Shown only because the chat-focused booth is pinned; it is outside the active filters. */
  outOfScope: boolean;
};

const isMemberPendingAllocation = (state: FieldTaskState | undefined) =>
  Boolean(state?.boothPurchase?.pendingAllocation && (state.boothPurchase.memberPendingAllocation ?? !state.purchase));

function receiptProductKey(row: CloudDemandTask, state?: FieldTaskState) {
  const receipt = state?.boothPurchase;
  if (!receipt || receipt.memberProductKey) return receipt?.memberProductKey;
  const [product] = fieldBoothProductGroups([row]);
  return product && (matchBoothReceiptProduct(receipt, product)?.key ?? product.key);
}

const safeInteger = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isSafeInteger(value);

function recStatus(input: {
  frozen: boolean; line?: ReconciliationLine; pendingAllocation: boolean; unallocated: boolean; pendingPrice: boolean;
  recorded: boolean; provisional?: FieldTaskState['provisional'];
}): RecStatus {
  if (input.frozen) return { label: '正式账目', tone: 'neutral' };
  if (input.line?.proposal) return { label: '补正待确认', tone: 'warn' };
  if (input.pendingAllocation) return { label: '待分配', tone: 'warn' };
  if (input.unallocated) return { label: '未分配', tone: 'warn' };
  if (input.pendingPrice) return { label: '待补价', tone: 'warn' };
  if (input.line?.recorderId) return { label: '已确认', tone: 'ok' };
  if (input.recorded || input.line?.purchaseId) return { label: '待核对', tone: 'accent' };
  if (input.provisional === 'partial') return { label: '暂记少货', tone: 'muted' };
  if (input.provisional === 'unavailable') return { label: '暂记无货', tone: 'muted' };
  return { label: '待记录', tone: 'muted' };
}

function lineConfirmable(line: ReconciliationLine | undefined, frozen: boolean, canWrite: boolean): line is ReconciliationLine {
  return Boolean(
    !frozen
    && canWrite
    && line
    && line.taskId
    && line.purchaseId
    && (!line.recorderId || line.proposal)
    && (line.proposal ? line.proposal.amountMinor : line.actualMinor) !== null,
  );
}

const anomalyTones: Record<ReconciliationAnomalyKind, RecTone> = {
  pending_allocation: 'warn', pending_correction: 'warn', pending_price: 'warn', pending_review: 'accent',
  shortage: 'warn', overbuy: 'accent', diff: 'warn', unrecorded: 'muted',
};
const resultShortLabels: Partial<Record<string, string>> = { partial: '少货', unavailable: '无货', cancelled: '取消' };

function RecDelta({ value }: { value: bigint | null }) {
  if (value === null || value === 0n) return null;
  return <span className="field-rec-delta ui-mono" data-sign={value > 0n ? 'pos' : 'neg'}>{formatSignedYenDelta(value)}</span>;
}

function RecQuantity({ item }: { item: RecItem }) {
  if (item.unallocated) {
    return <span className="field-rec-qty" data-diff="extra">实购 <b className="ui-mono">{item.quantityActual ?? '—'}</b>{item.unitLabel}</span>;
  }
  const kind = reconciliationQuantityDiffKind(item.quantityRequested, item.quantityActual);
  const actual = item.quantityActual === null ? item.pendingAllocation ? '待分配' : '待录' : String(item.quantityActual);
  const result = item.resultStatus ? resultShortLabels[item.resultStatus] : undefined;
  return <span className="field-rec-qty" data-diff={kind} aria-label={`原需 ${item.quantityRequested ?? '—'}，实买 ${actual}${result ? '，' + result : ''}`}>
    <b className="ui-mono">{item.quantityRequested ?? '—'}</b><span aria-hidden="true">→</span>
    <b className={item.quantityActual === null ? undefined : 'ui-mono'}>{actual}</b>{result && <small>{result}</small>}
  </span>;
}

function RecRow({ item, mode, focusRef, confirming, blocked, error, onOpen, onConfirm, onDismissError }: {
  item: RecItem;
  mode: ReconciliationGroupBy;
  focusRef?: Ref<HTMLDivElement>;
  confirming: boolean;
  blocked: boolean;
  error?: string;
  onOpen: (target: MobileReconciliationItemTarget, opener: HTMLElement) => void;
  onConfirm: (line: ReconciliationLine) => void;
  onDismissError: () => void;
}) {
  const customer = item.unallocated ? '未分配' : item.customerName?.trim() || '未指定客户';
  const action = item.line?.proposal ? '确认补正' : '确认记录';
  return <div className="field-rec-row" role="listitem" ref={focusRef} tabIndex={focusRef ? -1 : undefined}
    data-chat-focused={item.focused || undefined} data-out-of-scope={item.outOfScope || undefined} data-tone={item.status.tone}>
    <button type="button" className="field-rec-row__main" onClick={event => onOpen(item.target, event.currentTarget)}
      aria-label={`${item.boothCode} ${item.itemName.trim() || '纯摊位任务'}，${customer}，${item.status.label}`}>
      <span className="field-rec-row__line">
        {mode === 'customer' && <span className="field-rec-chip field-rec-chip--booth ui-mono">{item.boothCode || '—'}</span>}
        <strong className="field-rec-row__name">{item.itemName.trim() || '纯摊位任务'}</strong>
        {mode === 'booth' && <span className="field-rec-chip" data-tone={item.unallocated || !item.customerName?.trim() ? 'warn' : undefined}>{customer}</span>}
        <span className="field-rec-status" data-tone={item.status.tone}>{item.status.label}</span>
      </span>
      <span className="field-rec-row__line field-rec-row__line--figures">
        <RecQuantity item={item} />
        <span className="field-rec-row__amount ui-mono">{ledgerMoney(item.actualMinor)}</span>
        <RecDelta value={item.deltaMinor} />
      </span>
    </button>
    {mode === 'customer' && item.boothInfoUrl && <BoothInfoLink url={item.boothInfoUrl} label={item.boothName ?? item.boothCode}
      className="field-rec-row__link" />}
    {item.confirmable && item.line && <button type="button" className="field-rec-row__confirm" disabled={blocked || confirming}
      aria-busy={confirming || undefined} aria-label={`${action}：${item.boothCode} ${item.itemName.trim() || '纯摊位任务'}`}
      onClick={event => {
        event.stopPropagation();
        if (item.line) onConfirm(item.line);
      }}>{confirming ? '…' : '确认'}</button>}
    {error && <p className="field-rec-row__error" role="alert">
      <span>{error}</span>
      {item.confirmable && item.line && <button type="button" className="field-rec-link" disabled={blocked}
        onClick={() => { if (item.line) onConfirm(item.line); }}>重试</button>}
      <button type="button" className="field-rec-icon-button" aria-label="关闭提示" onClick={onDismissError}><X size={14} aria-hidden="true" /></button>
    </p>}
  </div>;
}

export type MobileReconciliationPanelProps = {
  /** The comparison tab is visible. Reconciliation state is read only while active. */
  active: boolean;
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  eventDay: string | null;
  dayName?: string;
  revision?: string;
  canWrite: boolean;
  frozen: boolean;
  loaded: boolean;
  hasProgress: boolean;
  dayRows: readonly CloudDemandTask[];
  comparisonRows: readonly CloudDemandTask[];
  comparisonStrictIds: ReadonlySet<string>;
  comparisonUnallocatedAll: readonly FieldUnallocatedItem[];
  comparisonUnallocatedItems: readonly FieldUnallocatedItem[];
  states: ReadonlyMap<string, FieldTaskState>;
  comparisonKinds: ReadonlyMap<string, ComparisonKind>;
  comparisonFilters: ComparisonFilters;
  comparisonOptions: { customers: readonly ComparisonOption[]; halls: readonly ComparisonOption[] };
  comparisonScoped: boolean;
  comparisonScope?: { known: number; remaining: number; pendingPrice: number; diff: number; total: number };
  displayedProgress?: { knownTotalMinor: number; remainingCount: number; pendingPriceCount: number };
  comparisonVenueForHall: (hallName: string) => string;
  comparisonFocus?: { code: string };
  comparisonFocusId?: string;
  comparisonFocusTarget: Ref<HTMLDivElement>;
  onClearComparisonFocus: () => void;
  commentSearchLoading?: boolean;
  commentSearchError?: ReactNode;
  onChangeFilters: (next: ComparisonFilters) => void;
  onOpenShare: (target?: MobileReconciliationShareTarget) => void;
  onOpenSettlement: (opener?: HTMLElement) => void;
  onOpenAllocation: (opener?: HTMLElement) => void;
  onOpenItem: (target: MobileReconciliationItemTarget, opener?: HTMLElement) => void;
  onRevision?: () => void;
};

/**
 * Single-surface comparison for the live field page: compact summary, one-line filters, booth/customer cards and
 * an inline one-tap confirm. Renders from the live field snapshot immediately and overlays reconciliation state.
 */
export function MobileReconciliationPanel(props: MobileReconciliationPanelProps) {
  return <ScopedMobileReconciliationPanel key={JSON.stringify([props.userId, props.teamId, props.eventId])} {...props} />;
}

function ScopedMobileReconciliationPanel({
  active, client, userId, teamId, eventId, eventDay, dayName, revision, canWrite, frozen, loaded, hasProgress,
  dayRows, comparisonRows, comparisonStrictIds, comparisonUnallocatedAll, comparisonUnallocatedItems, states, comparisonKinds,
  comparisonFilters, comparisonOptions, comparisonScoped, comparisonScope, displayedProgress, comparisonVenueForHall,
  comparisonFocus, comparisonFocusId, comparisonFocusTarget, onClearComparisonFocus, commentSearchLoading, commentSearchError,
  onChangeFilters, onOpenShare, onOpenSettlement, onOpenAllocation, onOpenItem, onRevision,
}: MobileReconciliationPanelProps) {
  const [groupBy, setGroupBy] = useState<ReconciliationGroupBy>('booth');
  const reportKey = JSON.stringify([userId, teamId, eventId, eventDay]);
  const [loadedReport, setLoadedReport] = useState<{ key: string; report: ReconciliationReport }>();
  const [syncTick, setSyncTick] = useState(0);
  const [readError, setReadError] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<{ key: string; message: string }>();
  const write = useRef<AbortController | undefined>(undefined);
  const retry = useRef<{ payload: string; id: string } | undefined>(undefined);
  // A confirm we already applied locally must not be undone by a read that started before it.
  const revisionFloor = useRef(0n);
  const report = loadedReport?.key === reportKey ? loadedReport.report : undefined;

  useEffect(() => {
    setConfirming(null);
    setConfirmError(undefined);
    setReadError('');
    retry.current = undefined;
    return () => { write.current?.abort(); };
  }, [client, reportKey]);

  useEffect(() => {
    if (!active || frozen) return;
    const request = new AbortController();
    void loadReconciliation({ client, userId, teamId, eventId }, eventDay, request.signal).then(next => {
      if (request.signal.aborted) return;
      const nextRevision = BigInt(next.revision);
      if (nextRevision < revisionFloor.current) return;
      const current = eventDay === null ? { ...next, lines: next.lines.filter(line => line.eventDay === null) } : next;
      setLoadedReport(previous => !previous || previous.key !== reportKey || nextRevision >= BigInt(previous.report.revision)
        ? { key: reportKey, report: current } : previous);
      setReadError('');
    }).catch(cause => {
      if (request.signal.aborted) return;
      if (cause instanceof ReconciliationError && cause.reload) setLoadedReport(undefined);
      setReadError(cause instanceof Error ? cause.message : '账目暂时无法读取。');
    });
    return () => request.abort();
  }, [active, frozen, client, userId, teamId, eventId, eventDay, reportKey, revision, syncTick]);

  const lookup = useMemo(() => {
    const byTask = new Map<string, ReconciliationLine>();
    const byUnallocated = new Map<string, ReconciliationLine>();
    for (const line of report?.lines ?? []) {
      if (line.boothExpenseId) continue;
      if (line.unallocatedItemId) byUnallocated.set(line.unallocatedItemId, line);
      else if (line.taskId) byTask.set(line.taskId, line);
    }
    return { byTask, byUnallocated };
  }, [report]);

  // Pending-allocation candidates are counted over the whole day so a filter can never split a shared receipt.
  const pendingInfo = useMemo(() => {
    const candidates = new Map<string, number>();
    const entries: { pendingAllocation: ReconciliationGroupedPendingAllocation }[] = [];
    if (frozen) return { candidates, receiptCount: 0 };
    for (const row of dayRows) {
      const state = states.get(row.taskId);
      const receipt = state?.boothPurchase;
      if (!receipt || !isMemberPendingAllocation(state)) continue;
      const groupKey = JSON.stringify([receipt.id, receiptProductKey(row, state) ?? null]);
      candidates.set(groupKey, (candidates.get(groupKey) ?? 0) + 1);
      entries.push({ pendingAllocation: { groupKey, candidateCount: 0, productAmountMinor: null, receiptId: receipt.id } });
    }
    return { candidates, receiptCount: countPendingAllocationReceipts(entries) };
  }, [dayRows, states, frozen]);

  const groupable: ReconciliationGroupableItem<RecItem>[] = [];
  for (const row of comparisonRows) {
    const state = states.get(row.taskId);
    const line = lookup.byTask.get(row.taskId);
    const receipt = state?.boothPurchase;
    let pendingAllocation: ReconciliationGroupedPendingAllocation | null = null;
    if (!frozen && receipt && isMemberPendingAllocation(state)) {
      const productKey = receiptProductKey(row, state);
      const product = productKey === undefined ? undefined : receipt.products.find(entry => entry.key === productKey);
      const groupKey = JSON.stringify([receipt.id, productKey ?? null]);
      pendingAllocation = { groupKey, candidateCount: Math.max(1, pendingInfo.candidates.get(groupKey) ?? 0),
        productAmountMinor: product?.amountMinor ?? null, receiptId: receipt.id };
    }
    const purchase = state?.purchase ?? null;
    const recorded = Boolean(purchase);
    const actualMinor = purchase ? purchase.amountMinor : null;
    const pendingPrice = !frozen && !pendingAllocation && recorded && actualMinor === null;
    const reference = suggestedPurchasePrice(row);
    const referenceUnitPriceMinor = safeInteger(reference) && safeInteger(row.quantityRequested) ? reference : null;
    const plannedMinor = referenceUnitPriceMinor === null ? null : BigInt(row.quantityRequested) * BigInt(referenceUnitPriceMinor);
    const boothInfoUrl = resolveBoothInfoUrl(row);
    const item: RecItem = {
      key: 'task:' + row.taskId,
      target: { taskId: row.taskId },
      unallocated: false,
      boothCode: row.boothCode,
      boothName: row.boothName ?? null,
      boothInfoUrl,
      itemName: row.itemName,
      unitLabel: row.unitLabel,
      customerName: row.customerName,
      quantityRequested: row.quantityRequested,
      quantityActual: purchase?.quantity ?? null,
      resultStatus: purchase?.resultStatus ?? null,
      actualMinor,
      deltaMinor: !pendingAllocation && plannedMinor !== null && safeInteger(actualMinor) ? BigInt(actualMinor) - plannedMinor : null,
      pendingAllocation: Boolean(pendingAllocation),
      status: recStatus({ frozen, line, pendingAllocation: Boolean(pendingAllocation), unallocated: false, pendingPrice, recorded,
        provisional: state?.provisional }),
      line,
      confirmable: lineConfirmable(line, frozen, canWrite),
      focused: Boolean(comparisonFocusId && fieldBoothTodoKey(row) === comparisonFocusId),
      outOfScope: !comparisonStrictIds.has(row.taskId),
    };
    groupable.push(reconciliationGroupItemFromFieldItem({
      id: item.key, item, eventDay, venueName: row.venueName ?? '', hallName: row.hallName, boothCode: row.boothCode,
      boothName: item.boothName, boothInfoUrl, customerName: row.customerName,
      quantityRequested: row.quantityRequested, referenceUnitPriceMinor, quantityActual: item.quantityActual, resultStatus: purchase?.resultStatus, actualMinor, recorded,
      pendingPrice, pendingReview: !frozen && Boolean(line?.purchaseId && !line.recorderId && !line.proposal),
      pendingCorrection: !frozen && Boolean(line?.proposal), pendingAllocation,
      comparisonKind: comparisonKinds.get(row.taskId) ?? 'pending', frozen,
    }));
  }
  for (const unallocated of comparisonUnallocatedItems) {
    const line = lookup.byUnallocated.get(unallocated.id);
    const pendingPrice = !frozen && unallocated.amountMinor === null;
    const item: RecItem = {
      key: 'unallocated:' + unallocated.id,
      target: { unallocatedItemId: unallocated.id },
      unallocated: true,
      boothCode: unallocated.boothCode,
      boothName: unallocated.boothName ?? null,
      boothInfoUrl: null,
      itemName: unallocated.itemName,
      unitLabel: unallocated.unitLabel,
      customerName: null,
      quantityRequested: null,
      quantityActual: unallocated.quantity,
      resultStatus: unallocated.quantity ? 'purchased' : 'unavailable',
      actualMinor: unallocated.amountMinor,
      deltaMinor: null,
      pendingAllocation: false,
      status: recStatus({ frozen, line, pendingAllocation: false, unallocated: true, pendingPrice, recorded: true }),
      line,
      confirmable: lineConfirmable(line, frozen, canWrite),
      focused: false,
      outOfScope: false,
    };
    groupable.push(reconciliationGroupItemFromFieldItem({
      id: item.key, item, eventDay, venueName: comparisonVenueForHall(unallocated.hallName), hallName: unallocated.hallName,
      boothCode: unallocated.boothCode, boothName: item.boothName, customerName: null,
      quantityRequested: null, referenceUnitPriceMinor: null, quantityActual: unallocated.quantity, actualMinor: unallocated.amountMinor,
      recorded: true, pendingPrice, pendingReview: !frozen && Boolean(line?.purchaseId && !line.recorderId && !line.proposal),
      pendingCorrection: !frozen && Boolean(line?.proposal), isUnallocated: true, comparisonKind: 'diff', frozen,
    }));
  }
  const groups = groupReconciliationItems(groupable, groupBy);

  // Hall choices come from the whole day so the control never disappears because of another filter.
  const hallKeys = normalizeComparisonKeys(comparisonFilters.hall);
  const customerKeys = normalizeComparisonKeys(comparisonFilters.customer);
  const hallCounts = new Map<string, { venueName: string; hallName: string; count: number }>();
  const countHall = (venueName: string, hallName: string) => {
    const key = comparisonHallKey(venueName, hallName);
    const entry = hallCounts.get(key);
    if (entry) entry.count++;
    else hallCounts.set(key, { venueName: venueName.trim(), hallName: hallName.trim(), count: 1 });
  };
  for (const row of dayRows) countHall(row.venueName ?? '', row.hallName);
  for (const item of comparisonUnallocatedAll) countHall(comparisonVenueForHall(item.hallName), item.hallName);
  const hallSources = [...hallCounts].map(([key, entry]) => ({ key, ...entry }));
  const showHallFilter = shouldShowHallFilter({ hallKeys: hallSources.map(source => source.key), selectedHalls: hallKeys });
  const hallFilterGroups = showHallFilter ? buildVenueHallFilterGroups(hallSources, { selectedHalls: hallKeys }) : [];

  const headline = comparisonScoped && comparisonScope
    ? { amount: comparisonScope.known, remaining: comparisonScope.remaining, pendingPrice: comparisonScope.pendingPrice }
    : displayedProgress ? {
      amount: Number.isSafeInteger(displayedProgress.knownTotalMinor) ? displayedProgress.knownTotalMinor : null,
      remaining: displayedProgress.remainingCount, pendingPrice: displayedProgress.pendingPriceCount,
    } : undefined;
  const diffCount = comparisonScope?.diff ?? 0;
  const total = comparisonScope?.total ?? 0;
  const clean = isComparisonFiltersClean(comparisonFilters);
  const diffs: ComparisonDiffFilter[] = ['all', 'diff-only', 'identical'];
  const metrics: [string, number | undefined][] = [
    ['待记录', headline?.remaining], ['待补价', headline?.pendingPrice], ['有差异', comparisonScope ? diffCount : undefined],
  ];
  const blocked = Boolean(confirming);

  async function confirmLine(line: ReconciliationLine, itemKey: string) {
    if (write.current || !line.taskId || !line.purchaseId || frozen || !canWrite) return;
    const command: ReconciliationCommand = { type: 'confirm', taskId: line.taskId, purchaseId: line.purchaseId, reviewRevision: line.reviewRevision };
    const taskId = line.taskId;
    const request = new AbortController();
    write.current = request;
    setConfirming(itemKey);
    setConfirmError(undefined);
    try {
      const payload = JSON.stringify(command);
      const id = retry.current?.payload === payload ? retry.current.id : operationId();
      retry.current = { payload, id };
      const nextRevision = await withFieldRequestDeadline(request.signal, signal =>
        saveReconciliation({ client, userId, teamId, eventId }, command, id, signal));
      if (request.signal.aborted) return;
      retry.current = undefined;
      if (/^\d+$/.test(nextRevision)) revisionFloor.current = BigInt(nextRevision);
      setLoadedReport(current => current && current.key === reportKey ? { key: current.key, report: {
        ...current.report,
        revision: /^\d+$/.test(nextRevision) ? nextRevision : current.report.revision,
        lines: current.report.lines.map(entry => entry.taskId === taskId && entry.purchaseId === command.purchaseId
          ? { ...entry, recorderId: entry.proposal ? entry.recorderId ?? userId : userId, proposal: null } : entry),
      } } : current);
      setSyncTick(value => value + 1);
      onRevision?.();
    } catch (cause) {
      if (request.signal.aborted) return;
      setConfirmError({ key: itemKey, message: cause instanceof Error ? cause.message : '账目暂时无法保存。' });
      if (cause instanceof ReconciliationError && cause.reload) {
        retry.current = undefined;
        setSyncTick(value => value + 1);
      }
    } finally {
      if (write.current === request) write.current = undefined;
      if (!request.signal.aborted) setConfirming(null);
    }
  }

  let focusAssigned = false;
  const claimFocus = (focused: boolean) => {
    if (!focused || focusAssigned) return false;
    focusAssigned = true;
    return true;
  };
  const renderRows = (group: ReconciliationGroup<RecItem>, rowFocus: boolean) => <div className="field-rec-card__rows" role="list">
    {group.items.map(item => <RecRow key={item.key} item={item} mode={groupBy}
      focusRef={rowFocus && claimFocus(item.focused) ? comparisonFocusTarget : undefined}
      confirming={confirming === item.key} blocked={blocked}
      error={confirmError?.key === item.key ? confirmError.message : undefined}
      onOpen={(target, opener) => onOpenItem(target, opener)} onConfirm={line => void confirmLine(line, item.key)}
      onDismissError={() => setConfirmError(undefined)} />)}
  </div>;

  return <div className="field-rec" data-group-by={groupBy}>
    <div className="field-rec-head">
      <div className="field-rec-topbar">
        <div className="field-rec-topbar__summary" role="status" aria-live="polite">
          <div className="field-rec-topbar__total">
            <strong className="field-rec-topbar__amount ui-mono">{headline ? ledgerMoney(headline.amount) : '—'}</strong>
            <span className="field-rec-topbar__tag">{dayName ?? (eventDay ? '当日' : '购买对照')}</span>
            {comparisonScope && <span className="field-rec-topbar__tag" data-scoped={comparisonScoped || undefined}>
              {comparisonScoped ? `筛选后 ${total} 项` : `共 ${total} 项`}</span>}
            {comparisonScoped && <small className="field-rec-topbar__hint">不含摊位费</small>}
          </div>
          <div className="field-rec-metrics">
            {metrics.map(([label, value]) => <span key={label} className="field-rec-metric"
              data-tone={value ? label === '有差异' ? 'warn' : label === '待补价' ? 'warn' : 'accent' : 'idle'}>
              {label} <b className="ui-mono">{value ?? '—'}</b></span>)}
          </div>
        </div>
        <div className="field-rec-topbar__actions">
          <button type="button" className="field-rec-action" disabled={!loaded || !total}
            onClick={() => onOpenShare()}><ImageDown size={16} aria-hidden="true" />长图</button>
          <button type="button" className="field-rec-action field-rec-action--primary" disabled={!hasProgress}
            onClick={event => onOpenSettlement(event.currentTarget)}><ReceiptText size={16} aria-hidden="true" />结算</button>
        </div>
      </div>
      {!frozen && pendingInfo.receiptCount > 0 && <button type="button" className="field-rec-alloc-strip"
        onClick={event => onOpenAllocation(event.currentTarget)}>
        <TriangleAlert size={16} aria-hidden="true" />
        <span className="field-rec-alloc-strip__text">有 <b className="ui-mono">{pendingInfo.receiptCount}</b> 笔少买/整摊商品待分配</span>
        <span className="field-rec-alloc-strip__go">去分配<ChevronRight size={16} aria-hidden="true" /></span>
      </button>}
      <div className="field-rec-filter-bar" role="toolbar" aria-label="对照分组与筛选">
        <div className="field-rec-seg" role="group" aria-label="分组方式">
          {reconciliationGroupByOptions.map(([value, label]) => <button type="button" key={value} aria-pressed={groupBy === value}
            data-active={groupBy === value || undefined} onClick={() => setGroupBy(value)}>{label}</button>)}
        </div>
        <FilterPopoverSelect multiple variant="chip" scene="expressive" icon="user" allLabel="全部客户"
          ariaLabelPrefix="按客户筛选" listboxLabel="按客户筛选" searchPlaceholder="搜索客户…"
          options={comparisonOptions.customers} values={customerKeys}
          onChange={values => onChangeFilters({ ...comparisonFilters, customer: values.length ? values : COMPARISON_ALL })} />
        {showHallFilter && <FilterPopoverSelect multiple variant="chip" scene="expressive" icon="building" allLabel="全部展厅"
          ariaLabelPrefix="按展厅筛选" listboxLabel="按会场与展厅筛选" searchPlaceholder="搜索会场或展厅…"
          groups={hallFilterGroups} values={hallKeys}
          onChange={values => onChangeFilters({ ...comparisonFilters, hall: values.length ? values : COMPARISON_ALL })} />}
        <div className="field-rec-seg field-rec-seg--diff" role="group" aria-label="与原需求的差异">
          {diffs.map(value => <button type="button" key={value} aria-pressed={comparisonFilters.diff === value}
            data-active={comparisonFilters.diff === value || undefined}
            data-tone={value === 'diff-only' ? 'warn' : value === 'identical' ? 'ok' : undefined}
            onClick={() => onChangeFilters({ ...comparisonFilters, diff: value })}>{comparisonDiffLabels[value]}</button>)}
        </div>
        {!clean && <button type="button" className="field-rec-reset" onClick={() => onChangeFilters(DEFAULT_COMPARISON_FILTERS)}>
          <RotateCcw size={13} aria-hidden="true" />重置</button>}
      </div>
      {comparisonFilters.diff !== 'all' && <p className="field-rec-filter-hint">未记录项仅在「全部」中显示</p>}
    </div>
    {commentSearchError}
    {readError && !frozen && <p className="field-rec-sync-note" role="status">
      <span>核对状态暂时无法同步：{readError}</span>
      <button type="button" className="field-rec-link" onClick={() => setSyncTick(value => value + 1)}>重试</button>
    </p>}
    <div className="field-list-motion field-rec-list" data-list-content="differences">
      {comparisonFocus && !comparisonFocusId && <div className="live-field-booth-empty-focus" ref={claimFocus(true) ? comparisonFocusTarget : undefined}
        tabIndex={-1}>
        <p role="status">摊位 {comparisonFocus.code} 暂无购买对照。</p>
        <button type="button" className="text-button" onClick={onClearComparisonFocus}>取消定位</button>
      </div>}
      {!groups.length && loaded && !comparisonFocus && <p className="field-empty" role="status">
        {commentSearchLoading ? '正在搜索评论…' : '没有符合条件的对照记录'}</p>}
      {groups.map(group => {
        if (groupBy === 'booth') {
          const focusedCard = claimFocus(group.items.some(item => item.focused));
          const label = group.boothName ? `${group.title} · ${group.boothName}` : group.title;
          return <div key={group.key} className="field-rec-card" data-group-by="booth" role="group" aria-label={label}
            ref={focusedCard ? comparisonFocusTarget : undefined} tabIndex={focusedCard ? -1 : undefined}
            data-chat-focused={group.items.some(item => item.focused) || undefined}>
            <div className="field-rec-card__head">
              <div className="field-rec-card__id">
                <strong className="field-rec-card__code ui-mono">{group.title}</strong>
                <BoothInfoLink url={group.boothInfoUrl} label={group.boothName ?? group.title} className="field-rec-card__link" />
                {group.boothName && <span className="field-rec-card__name">{group.boothName}</span>}
                {group.hallName && <span className="field-rec-card__hall">{group.hallName}</span>}
              </div>
              <div className="field-rec-card__sum">
                <strong className="ui-mono">{ledgerMoney(group.actualMinor)}</strong>
                {group.primaryAnomalyLabel && <span className="field-rec-badge" data-tone={anomalyTones[group.anomalies[0]]}>
                  {group.primaryAnomalyLabel}</span>}
              </div>
            </div>
            {renderRows(group, false)}
          </div>;
        }
        const customerKey = group.customerKey ?? group.key;
        return <div key={group.key} className="field-rec-card" data-group-by="customer" role="group" aria-label={group.title}>
          <div className="field-rec-card__head">
            <div className="field-rec-card__id">
              <strong className="field-rec-card__customer">{group.title}</strong>
              <span className="field-rec-count ui-mono">{group.itemCount} 项</span>
              {group.primaryAnomalyLabel && <span className="field-rec-badge" data-tone={anomalyTones[group.anomalies[0]]}>
                {group.primaryAnomalyLabel}</span>}
            </div>
            <div className="field-rec-card__sum">
              <strong className="ui-mono">{ledgerMoney(group.actualMinor)}</strong>
              <RecDelta value={group.deltaMinor} />
              <button type="button" className="field-rec-share" disabled={!loaded}
                aria-label={`生成 ${group.title} 的购买对照长图`}
                onClick={() => onOpenShare({ customerKey, customerLabel: group.title })}>
                <ImageDown size={15} aria-hidden="true" />长图</button>
            </div>
          </div>
          {renderRows(group, true)}
        </div>;
      })}
    </div>
  </div>;
}

/* ── Single-line drawer: review, confirm or correct one task without mounting the whole ledger ───────────────── */

export type FieldSingleReconciliationDrawerProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  eventDay: string | null;
  taskId?: string;
  unallocatedItemId?: string;
  revision?: string;
  eventDays?: readonly string[];
  onRevision?: () => void;
  onBusyChange?: (busy: boolean) => void;
  onEditTask?: (id: string) => void;
  onOpenAllocation?: (opener?: HTMLElement) => void;
  /** 本任务（及同摊任务）的品书图；为空时不渲染入口。 */
  catalogImages?: readonly FieldDemandImage[];
  /** 品书图签名所用的作用域；未传时以 client / teamId / eventId / userId 兜底。 */
  mediaScope?: FieldTaskLocationScope;
};

function catalogGalleryEntries(images: readonly FieldDemandImage[]): FieldImageGalleryEntry[] {
  const bySource = new Map<string, FieldDemandImage>();
  for (const image of images) {
    const source = image.path ? `path:${image.path}` : image.url ? `url:${image.url}` : '';
    if (source && !bySource.has(source)) bySource.set(source, image);
  }
  return [...bySource].map(([source, image], index): FieldImageGalleryEntry => ({
    id: `catalog:${source}`, kind: 'catalog', label: `品书图 ${index + 1}`, image,
  }));
}

export function FieldSingleReconciliationDrawer(props: FieldSingleReconciliationDrawerProps) {
  return <SingleReconciliation key={JSON.stringify([props.userId, props.teamId, props.eventId, props.eventDay,
    props.taskId ?? null, props.unallocatedItemId ?? null])} {...props} />;
}

const statusTones: Record<string, RecTone> = {
  正式账目: 'neutral', 补正待确认: 'warn', 待分配: 'warn', 未分配: 'warn', 待补价: 'warn', 已确认: 'ok', 待核对: 'accent', 待记录: 'muted',
};

function SingleReconciliation({ client, userId, teamId, eventId, eventDay, taskId, unallocatedItemId, revision, eventDays,
  onRevision, onBusyChange, onEditTask, onOpenAllocation, catalogImages, mediaScope }: FieldSingleReconciliationDrawerProps) {
  // 父层每次渲染都会生成新数组；以内容为键保持条目稳定，避免重复签名。
  const catalogKey = JSON.stringify((catalogImages ?? []).map(image => [image.path ?? null, image.url, image.alt]));
  const catalogEntries = useMemo(() => catalogGalleryEntries((JSON.parse(catalogKey) as [string | null, string, string][])
    .map(([path, url, alt]): FieldDemandImage => path ? { path, url, alt } : { url, alt })), [catalogKey]);
  const signed = useFieldImageSource(mediaScope ?? { client, teamId, eventId, userId }, catalogEntries);
  const [catalogOpener, setCatalogOpener] = useState<HTMLElement>();
  const catalogCover = signed.images[0];
  const [report, setReport] = useState<ReconciliationReport>();
  const [formal, setFormal] = useState<FormalReport>();
  const [formalError, setFormalError] = useState('');
  const [formalLoading, setFormalLoading] = useState(true);
  const [formalFeedback, setFormalFeedback] = useState<{ text: string; error?: boolean; revision?: string }>();
  const [readError, setReadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [feedback, setFeedback] = useState<{ error?: string; notice?: string; revision?: string }>();
  const [saving, setSaving] = useState(false);
  const write = useRef<AbortController | undefined>(undefined);
  const retry = useRef<{ payload: string; id: string } | undefined>(undefined);
  const formalRetry = useRef<{ payload: string; id: string } | undefined>(undefined);
  const scope: ReconciliationScope = { client, userId, teamId, eventId };
  const activeDay = formal?.days.find(day => day.day === eventDay);
  const frozen = Boolean(activeDay?.latestVersion);
  const frozenVersion = frozen && !formalError && formal?.version && formal.version.id === activeDay?.latestVersion?.id
    ? formal.version : undefined;
  const lines = frozenVersion ? frozenVersion.lines : frozen ? undefined : report?.lines;
  const line = lines?.find(entry => !entry.boothExpenseId && (taskId
    ? entry.taskId === taskId && !entry.unallocatedItemId
    : Boolean(unallocatedItemId) && (entry.unallocatedItemId === unallocatedItemId || entry.taskId === unallocatedItemId)));
  const expectedWrite = feedback?.revision;
  const expectedFormalWrite = formalFeedback?.revision;
  const busy = saving || (!frozen && Boolean(expectedWrite && (!report || BigInt(report.revision) < BigInt(expectedWrite)))) ||
    (!formalError && Boolean(expectedFormalWrite && (!formal || BigInt(formal.revision) < BigInt(expectedFormalWrite))));
  const draftWritable = !frozen && Boolean(activeDay) && !formal?.legacyFinalized && !formalError;
  const transferDays = (eventDays ?? formal?.days.flatMap(day => day.day ?? []) ?? []).filter(day => day !== eventDay);

  useEffect(() => {
    onBusyChange?.(busy);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);
  useEffect(() => () => write.current?.abort(), []);

  useEffect(() => {
    const request = new AbortController();
    setFormalLoading(true);
    setFormalError('');
    const requestScope = { client, userId, teamId, eventId };
    void withFieldRequestDeadline(request.signal, async signal => {
      const next = await loadFormalSettlement(requestScope, eventDay, null, signal);
      if (eventDay || next.version) return next;
      const undated = next.days.find(day => day.day === null)?.latestVersion;
      return undated ? loadFormalSettlement(requestScope, null, undated.id, signal) : next;
    })
      .then(next => { if (!request.signal.aborted) setFormal(next); })
      .catch(cause => {
        if (request.signal.aborted) return;
        if (cause instanceof FormalSettlementError && cause.reload) {
          setFormal(undefined);
          setReport(undefined);
        }
        setFormalError(cause instanceof Error ? cause.message : '正式结算暂时无法读取。');
      }).finally(() => { if (!request.signal.aborted) setFormalLoading(false); });
    return () => request.abort();
  }, [client, userId, teamId, eventId, eventDay, revision, attempt]);

  useEffect(() => {
    if (frozen) return;
    const request = new AbortController();
    setReadError('');
    void loadReconciliation({ client, userId, teamId, eventId }, eventDay, request.signal).then(next => {
      if (request.signal.aborted) return;
      const current = eventDay === null ? { ...next, lines: next.lines.filter(entry => entry.eventDay === null) } : next;
      setReport(previous => !previous || BigInt(current.revision) >= BigInt(previous.revision) ? current : previous);
    }).catch(cause => {
      if (request.signal.aborted) return;
      if (cause instanceof ReconciliationError && cause.reload) setReport(undefined);
      setReadError(cause instanceof Error ? cause.message : '账目暂时无法读取。');
    });
    return () => request.abort();
  }, [client, userId, teamId, eventId, eventDay, revision, attempt, frozen]);

  async function save(command: ReconciliationCommand) {
    if (write.current || busy || readError || !draftWritable || formalLoading) return false;
    const request = new AbortController();
    write.current = request;
    setFeedback(undefined);
    setSaving(true);
    try {
      const payload = JSON.stringify(command);
      const operation = retry.current?.payload === payload ? retry.current.id : operationId();
      retry.current = { payload, id: operation };
      const nextRevision = await saveReconciliation(scope, command, operation, request.signal);
      if (request.signal.aborted) return false;
      retry.current = undefined;
      setFeedback({ revision: nextRevision, notice: command.type === 'propose' ? '补正已提交，等待确认。' : '记录已确认。' });
      setAttempt(value => value + 1);
      onRevision?.();
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      setFeedback({ error: cause instanceof Error ? cause.message : '账目暂时无法保存。' });
      if (cause instanceof ReconciliationError && cause.reload) {
        retry.current = undefined;
        setAttempt(value => value + 1);
      }
      return false;
    } finally {
      if (write.current === request) write.current = undefined;
      if (!request.signal.aborted) setSaving(false);
    }
  }

  async function submitFormal(command: FormalCommand) {
    if (write.current || busy || formalError || formalLoading) return false;
    const request = new AbortController();
    write.current = request;
    setSaving(true);
    setFormalFeedback(undefined);
    try {
      const payload = JSON.stringify(command);
      const id = formalRetry.current?.payload === payload ? formalRetry.current.id : operationId();
      formalRetry.current = { payload, id };
      const receipt = await withFieldRequestDeadline(request.signal, signal => submitFormalSettlement(scope, command, id, signal));
      if (request.signal.aborted) return false;
      formalRetry.current = undefined;
      setFormalFeedback({ revision: receipt.revision, text: command.type === 'approve' ? '已批准，新的正式版本已生成。'
        : command.type === 'reject' ? '已驳回申请。' : command.type === 'freeze' ? '当日账目已结算。' : '更正申请已提交。' });
      setAttempt(value => value + 1);
      onRevision?.();
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      setFormalFeedback({ text: cause instanceof Error ? cause.message : '结算操作暂时无法完成。', error: true });
      if (cause instanceof FormalSettlementError && cause.reload) {
        formalRetry.current = undefined;
        setAttempt(value => value + 1);
      }
      return false;
    } finally {
      if (write.current === request) write.current = undefined;
      if (!request.signal.aborted) setSaving(false);
    }
  }

  const resolving = (formalLoading && !formal) || (!frozen && !report && !readError);
  const status = line ? frozen ? '正式账目' : line.unallocatedItemId ? '未分配' : ledgerStatus(line) : '';
  const location = line ? [line.venueName, line.hallName].filter(Boolean).join(' · ') : '';
  const customer = line ? line.unallocatedItemId ? '未分配' : line.customerName?.trim() || '未指定客户' : '';
  const blocked = busy || formalLoading || (!frozen && Boolean(readError));

  return <div className="live-field-form field-ledger field-rec-single" data-variant="sheet" data-field-sheet-keyboard-first="">
    {formalError && <div className="field-ledger-toolbar">
      <p className="field-error" role="alert">{formalError}</p>
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>重试读取</button>
    </div>}
    {!frozen && readError && <div className="field-ledger-toolbar">
      <p className="field-error" role="alert">{readError}</p>
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>重试读取</button>
    </div>}
    {formalFeedback && !formalFeedback.error && <p className="field-notice" role="status">{formalFeedback.text}</p>}
    {!line && resolving && <p className="field-rec-drawer-note" role="status">正在读取这条账目…</p>}
    {!line && !resolving && !formalError && !(readError && !frozen) && <p className="field-rec-drawer-note" role="status">
      这项账目不在当前活动日范围内，可能已被移动、删除或尚未同步。</p>}
    {line && <>
      <header className="field-rec-single__head" data-catalog={catalogEntries.length ? '' : undefined}>
        <div className="field-rec-single__booth">
          <strong className="ui-mono">{line.boothCode || '未定位摊位'}</strong>
          <BoothInfoLink url={resolveBoothInfoUrl(line)} label={line.boothName ?? line.boothCode} />
          {line.boothName && <span className="field-rec-single__circle">{line.boothName}</span>}
        </div>
        {catalogEntries.length > 0 && <button type="button" className="field-rec-single__catalog-btn" data-no-swipe=""
          aria-label={`查看品书图（共 ${catalogEntries.length} 张）`} onClick={event => setCatalogOpener(event.currentTarget)}>
          <span className="field-rec-single__catalog-thumb" aria-hidden="true">
            {catalogCover?.url
              ? <FieldCachedImage resource={catalogCover.resource} src={catalogCover.url} alt="" draggable={false} loading="eager" referrerPolicy="no-referrer" />
              : <ImageIcon size={14} />}
          </span>
          <span className="field-rec-single__catalog-text" aria-hidden="true">品书<b className="ui-mono">{catalogEntries.length}</b></span>
        </button>}
        {location && <small className="field-rec-single__loc">{location}</small>}
        <div className="field-rec-single__item">
          <strong>{line.itemName.trim() || '纯摊位任务'}</strong>
          <span className="field-rec-chip" data-tone={line.unallocatedItemId || !line.customerName?.trim() ? 'warn' : undefined}>{customer}</span>
          <span className="field-rec-status" data-tone={statusTones[status] ?? 'muted'}>{status}</span>
        </div>
      </header>
      {!frozen && line.boothPricing?.pendingAllocation && onOpenAllocation && <button type="button" className="field-rec-alloc-strip"
        onClick={event => onOpenAllocation(event.currentTarget)}>
        <TriangleAlert size={16} aria-hidden="true" />
        <span className="field-rec-alloc-strip__text">这笔整摊商品尚未分配到客户</span>
        <span className="field-rec-alloc-strip__go">去分配这笔整摊商品<ChevronRight size={16} aria-hidden="true" /></span>
      </button>}
      <LedgerTask hideTitle line={line} focused={false} busy={blocked} feedback={frozen ? undefined : feedback}
        onSave={draftWritable ? save : undefined}
        onEdit={draftWritable && onEditTask && line.taskId ? () => onEditTask(line.taskId!) : undefined} frozen={frozen}
        formalAction={frozenVersion && formal && line.taskId ? { line, day: eventDay, versionId: frozenVersion.id,
          proposals: formal.proposals, transferDays, busy: busy || formalLoading, onSubmit: submitFormal,
          submitError: formalFeedback?.error ? formalFeedback.text : undefined } : undefined} />
    </>}
    {catalogOpener && signed.images.length > 0 && <FieldImageViewer entries={signed.images} initialImageId={signed.images[0]?.id}
      restoreTo={catalogOpener} onRetry={signed.retry} onClose={() => setCatalogOpener(undefined)} />}
  </div>;
}

/* ── Allocation drawer: whole-booth receipts that still need customer allocation ─────────────────────────────── */

export type FieldAllocationDrawerProps = {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  day: string | null;
  revision?: string | number;
  onSaved?: () => void | Promise<void>;
};

export function FieldAllocationDrawer({ client, userId, teamId, eventId, day, revision, onSaved }: FieldAllocationDrawerProps) {
  const [pending, setPending] = useState<boolean>();
  return <div className="field-rec-alloc-drawer" data-pending={pending === undefined ? 'loading' : String(pending)}>
    <FieldBoothAllocationPanel client={client} teamId={teamId} eventId={eventId} userId={userId} day={day} revision={revision}
      onPendingChange={setPending} onSaved={onSaved} />
    {pending === undefined && <p className="field-rec-drawer-note" role="status">正在读取待分配商品…</p>}
    {pending === false && <div className="field-rec-empty-receipt" role="status">
      <CircleCheck size={22} aria-hidden="true" />
      <strong>当前暂无待分配商品</strong>
      <small>整摊与少买商品都已分配到客户，可以返回对照继续核对。</small>
    </div>}
  </div>;
}
