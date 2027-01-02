import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { ArrowLeft, Building2, ChevronDown, ChevronRight, CircleCheck, Download, ExternalLink, Image as ImageIcon, ImageDown, Pencil,
  ReceiptText, RotateCcw, Search, TriangleAlert, User, Wallet, X } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeBoothInfoUrl, openBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { COMPARISON_ALL, DEFAULT_COMPARISON_FILTERS, comparisonDiffLabels, comparisonHallKey, isComparisonFiltersClean, normalizeComparisonKeys,
  type ComparisonDiffFilter, type ComparisonFilters, type ComparisonKind } from '../lib/comparison-filters.ts';
import type { CloudDemandTask, FieldDemandImage } from '../lib/cloud-demand.ts';
import { useFieldImageSource, type FieldImageGalleryEntry } from '../lib/field-image-gallery.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { taskBoothPhoto, taskCatalogImages } from '../lib/field-task-images.ts';
import {
  buildMobileClientBagCards, evaluateBagCheckState, mobileBagCheckStorageKey, readMobileBagChecks, toggleClientBagCheck, writeMobileBagChecks,
  type MobileBagLineInput, type MobileClientBagCard,
} from '../lib/mobile-reconciliation-bag.ts';
import FieldImageViewer from './FieldImageViewer.tsx';
import FieldCachedImage from './FieldCachedImage.tsx';
import { FieldRunnerSubtotalSheet } from './live-field/FieldRunnerSubtotalSheet.tsx';
import MobileClientBagView, { FieldRecThumb, mobileBagCopy } from './live-field/MobileClientBagView.tsx';
import { useReconciliationV2Copy } from './reconciliation/reconciliation-v2-i18n.ts';
import { summarizeFieldDayByRunner } from '../lib/reconciliation-runner-summary.ts';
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
import { useTasksMessages } from '../i18n/tasks.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import './booth-info-url-popover.css';
import './field-settlement.css';
import './reconciliation/runner-settlement.css';

const boothKey = (line: ReconciliationLine) => JSON.stringify([line.eventDay, line.venueName, line.hallName, line.boothCode]);
const boothLocation = (line: ReconciliationLine, t: ReturnType<typeof useTasksMessages>['t']) => [
  line.dayNumber ? t('commonDayNumbered', { index: line.dayNumber }) : null, line.eventDay, line.venueName, line.hallName,
].filter(Boolean).join(' · ') || t('fsrUnlocatedDayOrVenue');

function localizedResultLabel(
  status: NonNullable<ReconciliationLine['resultStatus']>,
  locale: SupportedLocale,
  t: ReturnType<typeof useTasksMessages>['t'],
) {
  if (locale === 'zh-CN') return ledgerResultLabels[status];
  if (status === 'purchased') return t('commonStatusPurchased');
  if (status === 'partial') return t('commonStatusPartial');
  if (status === 'unavailable') return t('commonStatusUnavailable');
  return t('fsrResultCancelShort');
}

function localizedLedgerStatus(
  status: string,
  t: ReturnType<typeof useTasksMessages>['t'],
) {
  switch (status) {
    case '正式账目': return t('dlaFormalLedger');
    case '补正待确认': return t('fsrStatusCorrectionPending');
    case '待分配': return t('commonPendingAllocation');
    case '未分配': return t('commonUnallocated');
    case '待补价': return t('commonPendingPrice');
    case '已确认': return t('fsrStatusConfirmed');
    case '待核对': return t('enumLedgerStatusPendingVerify');
    case '待记录': return t('enumLedgerStatusPendingRecord');
    default: return status;
  }
}

function localizedDiffLabel(
  value: ComparisonDiffFilter,
  locale: SupportedLocale,
  t: ReturnType<typeof useTasksMessages>['t'],
) {
  if (locale === 'zh-CN') return comparisonDiffLabels[value];
  if (value === 'all') return t('enumDiffAll');
  if (value === 'diff-only') return t('enumDiffDifferent');
  return t('enumDiffSame');
}

function localizedGroupAnomaly(
  group: ReconciliationGroup<RecItem>,
  locale: SupportedLocale,
  t: ReturnType<typeof useTasksMessages>['t'],
): string | null {
  if (locale === 'zh-CN') return group.primaryAnomalyLabel;
  const kind = group.anomalies[0];
  if (!kind) return null;
  switch (kind) {
    case 'pending_allocation': return `${t('enumLedgerStatusPendingAllocation')} ${group.pendingAllocationCount}`;
    case 'pending_correction': return `${t('enumLedgerStatusPendingCorrection')} ${group.pendingCorrectionCount}`;
    case 'pending_price': return `${t('enumLedgerStatusPendingPrice')} ${group.pendingPriceCount}`;
    case 'pending_review': return `${t('enumLedgerStatusPendingVerify')} ${group.pendingReviewCount}`;
    case 'shortage': return `${t('commonStatusPartial')} ${group.shortageCount}`;
    case 'overbuy': return `${t('enumDiffDifferent')} ${group.overbuyCount}`;
    case 'diff': return `${t('enumDiffDifferent')} ${group.diffCount}`;
    case 'unrecorded': return `${t('enumLedgerStatusPendingRecord')} ${group.unrecordedCount}`;
  }
}

/** Quick jump to a booth's information link. Same smart X-app handling as the booth detail header. */
export function BoothInfoLink({ url, label, className }: { url?: string | null; label?: string | null; className?: string }) {
  const { t } = useTasksMessages();
  const href = normalizeBoothInfoUrl(url);
  if (!href) return null;
  let host = '';
  try { host = new URL(href).hostname; } catch { /* The normalized URL is always parseable. */ }
  return <button type="button" className={'booth-url-trigger booth-info-jump' + (className ? ' ' + className : '')} data-bound="true"
    data-no-swipe data-no-long-press aria-label={t('tmGroupOpenUrlTitle') + (label ? '：' + label : '')} title={host || undefined}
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
  const { locale, t } = useTasksMessages();
  const clean = isComparisonFiltersClean(filters);
  const customerKeys = normalizeComparisonKeys(filters.customer);
  const hallKeys = normalizeComparisonKeys(filters.hall);
  const customerSelectValue = customerKeys[0] ?? COMPARISON_ALL;
  const hallSelectValue = hallKeys[0] ?? COMPARISON_ALL;
  const diffs: ComparisonDiffFilter[] = ['all', 'diff-only', 'identical'];
  return <div className="field-comp-filter-rail" role="toolbar" aria-label={t('fsrFilterAria')} data-density={density}>
    <div className="field-comp-filter-rail__row">
      {customerControl !== undefined ? customerControl : <label className="field-comp-select-chip" data-active={customerKeys.length > 0 || undefined}>
        <User size={14} aria-hidden="true" />
        <select aria-label={t('tmFiltCustomerAria')} value={customerSelectValue} onChange={event => onChange({ ...filters, customer: event.target.value })}>
          <option value={COMPARISON_ALL}>{t('tmFiltAllCustomers')}</option>
          {options.customers.map(option => <option key={option.value} value={option.value}>
            {locale !== 'zh-CN' && option.value === 'none' ? t('commonUnspecifiedCustomer') : option.label}
          </option>)}
        </select>
      </label>}
      {!hideHall && <label className="field-comp-select-chip" data-active={hallKeys.length > 0 || undefined}>
        <Building2 size={14} aria-hidden="true" />
        <select aria-label={t('fsrHallFilterAria')} value={hallSelectValue} onChange={event => onChange({ ...filters, hall: event.target.value })}>
          <option value={COMPARISON_ALL}>{t('tmFiltAllHalls')}</option>
          {options.halls.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        {hallHint && <small className="field-comp-select-chip__hint">{hallHint}</small>}
      </label>}
      <div className="field-comp-diff-seg" role="group" aria-label={t('recDiffAria')}>
        {diffs.map(value => <button type="button" key={value} aria-pressed={filters.diff === value}
          data-active={filters.diff === value} data-tone={value === 'diff-only' ? 'warn' : value === 'identical' ? 'ok' : undefined}
          onClick={() => onChange({ ...filters, diff: value })}>{localizedDiffLabel(value, locale, t)}</button>)}
      </div>
      {!clean && <button type="button" className="field-comp-filter-rail__reset"
        onClick={() => onChange(DEFAULT_COMPARISON_FILTERS)}><RotateCcw size={13} aria-hidden="true" /> {t('commonReset')}</button>}
      {trailing}
    </div>
    {filters.diff !== 'all' && <p className="field-comp-filter-rail__hint">{t('recUnrecordedDiffNote')}</p>}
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
  const { locale, t } = useTasksMessages();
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
      ? line.unitPriceMinor !== null ? t('fsrSplitUnitPricePrefix') + ledgerMoney(line.unitPriceMinor) : null
      : t('fsrUnitPricePrefix') + ledgerMoney(line.unitPriceMinor)
    : null;
  const correction = line.correctionMinor === null ? null : BigInt(line.correctionMinor);
  const correctionSign = correction === null ? undefined : correction > 0n ? 'pos' : correction < 0n ? 'neg' : 'zero';
  const correctionText = correction === null ? '—' : correction === 0n ? t('fsrZeroDiff', { amount: ledgerMoney(0n) }) : formatSignedYenDelta(correction);
  const showOriginal = frozen && line.originalActualMinor !== undefined && (line.originalActualMinor !== line.actualMinor ||
    line.originalQuantity !== line.quantity || line.originalResultStatus !== line.resultStatus);

  useEffect(() => {
    if (focused) target.current?.scrollIntoView({ block: 'nearest' });
  }, [focused]);

  return <article ref={target} className="field-ledger-task" data-focused={focused || undefined}>
    {!hideTitle && <div className="field-ledger-task-title">
      <div><strong>{line.itemName.trim() || t('commonPureBoothTask')}</strong>{line.customerName && <small>{line.customerName}</small>}
        {showBoothName && line.boothName && <small className="field-ledger-circle-name">{line.boothName}</small>}</div>
      <span>{frozen ? t('dlaFormalLedger') : localizedLedgerStatus(ledgerStatus(line), t)}</span>
    </div>}
    <section className="field-ledger-compare" aria-label={t('fsrCompareAria')}>
      <div className="field-ledger-compare__cols">
        <div className="field-ledger-compare__col" data-side="plan">
          <span className="field-ledger-compare__label">{line.boothExpenseId ? t('fsrOriginalBoothFee') : t('fsrOriginalPlan')}</span>
          {line.boothExpenseId ? <>
            <strong className="field-ledger-compare__amount">{ledgerMoney(line.originalReceiptAmountMinor ?? null)}</strong>
            <small className="field-ledger-compare__sub">{t('fsrNoPurchasedGoods')}</small>
          </> : line.unallocatedItemId ? <>
            <strong className="field-ledger-compare__amount" data-empty="">—</strong>
            <small className="field-ledger-compare__sub">{t('fsrUnallocatedNoOriginal')}</small>
          </> : <>
            <strong className="field-ledger-compare__amount">{ledgerMoney(line.plannedMinor)}</strong>
            <small className="field-ledger-compare__sub">
              <span>{line.quantityRequested}{unit}</span>
              <span>{t('fsrRefPrefix')} {ledgerMoney(line.referencePriceMinor)}</span>
            </small>
          </>}
        </div>
        <div className="field-ledger-compare__col" data-side="actual" data-pending={!line.boothExpenseId && !recorded ? '' : undefined}>
          <span className="field-ledger-compare__label">{line.boothExpenseId ? t('dlaVerifiedAmount') : line.unallocatedItemId ? t('fsrActualRecordHeading')
            : line.boothPricing ? t('dlaSplitForThisDemand') : t('fsrActualResultHeading')}</span>
          {line.boothExpenseId ? <strong className="field-ledger-compare__amount">{ledgerMoney(line.actualMinor)}</strong>
            : recorded ? <>
              <strong className="field-ledger-compare__amount">{ledgerMoney(line.actualMinor)}</strong>
              <small className="field-ledger-compare__sub">
                <span>{line.quantity}{unit} · {localizedResultLabel(line.resultStatus!, locale, t)}</span>
                {unitPriceText && <span>{unitPriceText}</span>}
              </small>
            </> : <>
              <strong className="field-ledger-compare__amount" data-empty="">—</strong>
              <small className="field-ledger-compare__sub">{line.boothPricing?.pendingAllocation ? t('commonPendingAllocation') : t('dlaNotRecordedYet')}</small>
            </>}
        </div>
      </div>
      {line.boothPricing && <dl className="field-ledger-booth-pricing">
        <FieldProductPriceFacts {...line.boothPricing} quantity={line.boothPricing.productQuantity} requestedQuantity={line.boothPricing.productRequestedQuantity} />
        <div><dt>{paidLabel(line.boothPricing.amountSource)}</dt><dd>{ledgerMoney(line.boothPricing.receiptAmountMinor)}</dd></div>
      </dl>}
      {showOriginal && <p className="field-ledger-original">
        <span className="field-ledger-original__label">{t('fsrOriginalPurchaseHeading')}</span>
        <span className="field-ledger-original__value">{line.originalQuantity ?? '—'}{line.originalQuantity != null && unit}
          {line.originalResultStatus && <> · {localizedResultLabel(line.originalResultStatus, locale, t)}</>}
          {' · '}{ledgerMoney(line.originalActualMinor ?? null)}</span>
      </p>}
      <div className="field-ledger-compare__delta" data-sign={correctionSign}>
        <span>{t('fsrDiffOrCorrectionHeading')}</span>
        <strong>{correctionText}</strong>
      </div>
    </section>
    <div className="field-ledger-meta">
      <span className="field-ledger-meta__people">
        <span><small>{t('fsrBuyerLabel')}</small>{line.buyerName || '—'}</span>
        <span aria-hidden="true">·</span>
        <span><small>{t('dlaRecorderLabel')}</small>{line.recorderName || '—'}</span>
      </span>
      {onEdit && !line.boothExpenseId && !line.unallocatedItemId && <button type="button" className="text-button field-ledger-meta__edit"
        disabled={busy} onClick={onEdit}><Pencil size={14} aria-hidden="true" />{t('fsrEditBoothAndImages')}</button>}
    </div>
    {line.note && <div className="field-ledger-note-card">
      <span className="field-ledger-card-label">{t('fsrNoteLabel')}</span>
      <p className="field-ledger-note">{line.note}</p>
    </div>}
    {proposal && <div className="field-ledger-proposal">
      <strong className="field-ledger-proposal__title">{proposal.actorName}{locale === 'ja' ? '' : ' '}{t('dlaProposedCorrectionHeading')}</strong>
      <dl className="field-ledger-proposal__facts">
        {!line.boothExpenseId && <>
          <div><dt>{t('fsrQtyLabel')}</dt><dd>{proposal.quantity}{unit}</dd></div>
          <div><dt>{t('fsrStatusLabel')}</dt><dd>{localizedResultLabel(proposal.resultStatus, locale, t)}</dd></div>
          {proposal.quantity > 0 && <div><dt>{t('dlaUnitPrice')}</dt><dd>{ledgerMoney(proposal.unitPriceMinor)}</dd></div>}
        </>}
        <div><dt>{t('dlaAmountLabel')}</dt><dd>{ledgerMoney(proposal.amountMinor)}</dd></div>
      </dl>
      {proposal.note && <p className="field-ledger-note">{proposal.note}</p>}
    </div>}
    {feedback?.error && <p className="field-error" role="alert">{feedback.error}</p>}
    {feedback?.notice && <p className="field-notice" role="status">{feedback.notice}</p>}
    {onSave && commandBase && (editing ? <ReconciliationEditor line={line} base={commandBase} busy={busy}
      onCancel={() => setEditing(false)} onSave={async command => { if (await onSave(command)) setEditing(false); }} />
      : (showCorrection || canConfirm) && <div className="field-ledger-actions" data-layout={showCorrection && canConfirm ? 'split' : 'single'}>
        {showCorrection && <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(true)}>
          {proposal ? t('dlaEditCorrection') : t('dlaProposeCorrection')}
        </button>}
        {canConfirm && <button type="button" className="field-primary" disabled={busy}
          onClick={() => void onSave({ ...commandBase, type: 'confirm' })}>{proposal ? t('recMobConfirmCorrection') : t('recMobConfirmRecord')}</button>}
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
  const { t } = useTasksMessages();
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
      setError(t('dlaInvalidQtyOrPrice'));
      return;
    }
    setError('');
    void onSave({ ...original, type: 'propose', quantity: count, unitPriceMinor, note, cancelled: count === 0 && cancelled,
      ...(resultStatus && { resultStatus }) });
  }

  return <form className="live-field-form field-ledger-editor" onSubmit={submit}>
    <div className="field-entry-grid">
      {!line.boothExpenseId && <label>{t('dlaActualQtyLabel')}<input inputMode="numeric" value={quantity} onChange={event => setQuantity(event.target.value)}
        disabled={busy || changed} required /></label>}
      <label>{line.boothExpenseId ? t('dlaBoothFeeYen') : line.boothPricing ? t('dlaSplitUnitPriceYen') : t('dlaActualUnitPriceYen')}<input inputMode="numeric" placeholder={t('dlaUnknownOptional')} value={price}
        onChange={event => setPrice(event.target.value)} disabled={busy || changed} /></label>
    </div>
    {resultStatus && <label className="live-field-inline"><input type="checkbox" checked={markPartial}
      onChange={event => setMarkPartial(event.target.checked)} disabled={busy || changed} />{t('dlaMarkAsPartial')}</label>}
    {count === 0 && <label className="live-field-inline"><input type="checkbox" checked={cancelled}
      onChange={event => setCancelled(event.target.checked)} disabled={busy || changed} />{t('dlaCancelThisPurchase')}</label>}
    <label>{t('dlaCorrectionNoteLabel')}<textarea value={note} onChange={event => setNote(event.target.value)} rows={2}
      maxLength={2000} disabled={busy || changed} /></label>
    {changed && <p className="field-notice" role="status">{t('dlaLedgerUpdatedHint')}</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="field-ledger-actions" data-layout="split">
      <button type="button" className="secondary" onClick={onCancel} disabled={busy}>{t('dlaCloseEdit')}</button>
      <button type="submit" className="field-primary" disabled={busy || changed}>{busy ? t('commonSaving') : t('dlaSubmitCorrection')}</button>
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

function LedgerScope(props: ReviewProps) {
  const { t } = useTasksMessages();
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
  const settlementScopeLabels = { day: t('fsrDaySettlementTab'), event: t('fsrEventSummaryTab') } as const;
  return <>
    <div className="field-rec-scope-switch" role="group" aria-label={t('fsrSettlementScopeAria')}>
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
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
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
        setFormalError(cause instanceof Error ? cause.message : t('fsrFormalLoadError'));
      }).finally(() => { if (!request.signal.aborted) setFormalLoading(false); });
    return () => request.abort();
  }, [client, userId, teamId, eventId, eventDay, versionId, revision, attempt, summarizing, t]);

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
        setReadError(cause instanceof Error ? cause.message : t('fsrLedgerLoadError'));
      }
    });
    return () => request.abort();
  }, [client, userId, teamId, eventId, eventDay, revision, attempt, summarizing, frozen, t]);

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
        notice: command.type === 'propose' ? t('fsrCorrectionSubmitted') : t('fsrRecordConfirmed') });
      setAttempt(value => value + 1);
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      setFeedback({ taskId: command.taskId, error: cause instanceof Error ? cause.message : t('fsrLedgerSaveError') });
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
      setFormalFeedback({ revision: receipt.revision, text: command.type === 'freeze' ? t('fsrDaySettledToast') : command.type === 'approve'
        ? t('fsrCorrectionApprovedToast') : command.type === 'reject' ? t('fsrCorrectionRejectedToast') : t('fsrCorrectionRequestedToast') });
      setAttempt(value => value + 1);
      onRevision?.();
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      setFormalFeedback({ text: cause instanceof Error ? cause.message : t('fsrSettlementOpError'), error: true,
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
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>{t('fsrRetryLoadFormal')}</button>
    </div>}
    {!formal && formalLoading && <p role="status">{t('fsrLoadingFormal')}</p>}
    {!formal && onBackToSummary && <button type="button" className="text-button field-formal-back" onClick={onBackToSummary}>
      <ArrowLeft size={16} aria-hidden />{t('fsrBackToSummary')}</button>}
    {formal && <FieldFormalSettlement report={formal} day={eventDay} selectedVersion={versionId} summarizing={showingSummary}
      busy={busy || Boolean(formalError)} loading={formalLoading}
      canFreeze={report?.revision === formal.revision && !readError && !allocationsPending}
      feedback={formalFeedback?.taskId ? undefined : formalFeedback}
      onOpenDay={onOpenDay} onBackToSummary={onBackToSummary} onSelectVersion={setVersionId} onSubmit={submitFormal} />}
    {!showingSummary && !frozen && readError && <div className="field-ledger-toolbar">
      <p className="field-error" role="alert">{readError}</p>
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>{t('fsrRetryLoad')}</button>
    </div>}
    {!showingSummary && !frozen && !report && !readError && <p role="status">{t('fsrLoadingDetail')}</p>}
    {!showingSummary && visibleReport && <>
      <div className="field-ledger-metrics" aria-label={t('fsrViewBoothsByAmountAria')}>
        {ledgerMetrics.map(([key, label]) => {
          const summary = ledgerTotal(shownLines, key);
          const metricLabel = locale === 'zh-CN'
            ? label
            : key === 'plannedMinor' ? t('tmvPlannedBudget') : key === 'correctionMinor' ? t('dlaCorrectionAmount') : t('dlaActualPaidLabel');
          return <button type="button" key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}>
            <span>{metricLabel}</span><strong>{ledgerMoney(summary.amount)}</strong>
            {summary.unknown > 0 && <small>{t('fsrUnknownAmountCount', { count: summary.unknown })}</small>}
          </button>;
        })}
      </div>
      <p className="field-ledger-caption">{t('fsrFormulaHint')}</p>
      <div className="field-ledger-toolbar">
        <span>{t('recCountItems', { items: shownLines.length })}{lineFilter && visibleReport.lines.length !== shownLines.length && t('fsrTotalOfAllSuffix', { total: visibleReport.lines.length })}{incomplete > 0 && ' · ' + t('fsrPendingVerifySuffix', { count: incomplete })}</span>
        <button type="button" className="secondary" disabled={(!visibleReport.lines.length && !frozenVersion) || busy || (!frozen && !!readError)}
          onClick={() => exportReconciliation(visibleReport, eventId, eventDay, frozenVersion)}><Download size={16} aria-hidden />
          {frozenVersion ? t('dlaExportFrozenCsv', { version: frozenVersion.version }) : t('dlaExportDraftCsv')}</button>
      </div>
      {shownLines.length > 0 && <label className="field-search"><Search size={17} aria-hidden />
        <input aria-label={t('recSearchLedgerAria')} placeholder={t('fsrSearchPlaceholder')} value={query} onChange={event => setQuery(event.target.value)} />
      </label>}
      {focusTaskId && !focusedLine && <p className="field-notice" role="status">{t('fsrTaskOutOfScope')}</p>}
      {!groups.length && <p className="field-shared-empty">{query.trim() ? t('fsrNoMatchingLedger') :
        metric === 'correctionMinor' && shownLines.length ? t('fsrNoDiffBooths') : t('fsrNoViewableTasks')}</p>}
      {groups.map(([key, lines]) => {
        const group = ledgerTotal(lines, metric);
        const first = lines[0];
        const sharedName = lines.every(line => (line.boothName ?? null) === (first.boothName ?? null));
        const boothName = sharedName ? first.boothName : undefined;
        const opened = key === activeBooth;
        const buyers = new Map(lines.flatMap(line => line.buyerId && line.buyerName ? [[line.buyerId, line.buyerName]] : []));
        const taskIds = lines.flatMap(line => line.taskId ?? []);
        const infoUrl = lines.map(line => resolveBoothInfoUrl(line)).find(Boolean) ?? null;
        return <section className="field-ledger-booth" key={key} aria-label={ledgerBoothLabel({ boothCode: displayCode(first.boothCode), boothName })}>
          <div className="field-ledger-booth-head" data-has-link={infoUrl ? '' : undefined}>
          <button type="button" className="field-ledger-booth-trigger" aria-expanded={opened} onClick={() => setExpanded(opened ? null : key)}>
            <span><strong>{displayCode(first.boothCode)}</strong>
              {boothName && <small className="field-ledger-circle-name">{boothName}</small>}
              <small>{boothLocation(first, t)}</small></span>
            <span><strong>{ledgerMoney(group.amount)}</strong><small>{group.unknown > 0 && t('fsrPendingShortSuffix', { count: group.unknown }).trim()}</small></span>
            <ChevronDown size={18} aria-hidden />
          </button>
          <BoothInfoLink url={infoUrl} label={boothName ?? displayCode(first.boothCode)} />
          </div>
          {opened && <div className="field-ledger-booth-body">
            {buyers.size > 1 && <p className="field-ledger-caption">{t('fsrBuyerDotPrefix')} {[...buyers.values()].join('、')}</p>}
            {draftWritable && onEditBooth && taskIds.length > 0 && <button type="button" className="secondary" disabled={busy || !!readError || formalLoading}
              onClick={() => onEditBooth(taskIds)}>{t('fsrMoveOrDeleteBooth')}</button>}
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
  thumbnail: RecThumbnail | null;
};

type RecThumbnail = { path?: string; url?: string };

function recThumbnail(row: CloudDemandTask): RecThumbnail | null {
  const image = taskCatalogImages(row)[0] ?? taskBoothPhoto(row);
  const path = image?.path?.trim() || undefined;
  const url = image?.url?.trim() || undefined;
  return path || url ? { path, url } : null;
}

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
}, t: ReturnType<typeof useTasksMessages>['t']): RecStatus {
  if (input.frozen) return { label: t('dlaFormalLedger'), tone: 'neutral' };
  if (input.line?.proposal) return { label: t('fsrStatusCorrectionPending'), tone: 'warn' };
  if (input.pendingAllocation) return { label: t('commonPendingAllocation'), tone: 'warn' };
  if (input.unallocated) return { label: t('commonUnallocated'), tone: 'warn' };
  if (input.pendingPrice) return { label: t('commonPendingPrice'), tone: 'warn' };
  if (input.line?.recorderId) return { label: t('fsrStatusConfirmed'), tone: 'ok' };
  if (input.recorded || input.line?.purchaseId) return { label: t('enumLedgerStatusPendingVerify'), tone: 'accent' };
  if (input.provisional === 'partial') return { label: t('fsrStatusProvisionalPartial'), tone: 'muted' };
  if (input.provisional === 'unavailable') return { label: t('fsrStatusProvisionalUnavailable'), tone: 'muted' };
  return { label: t('enumLedgerStatusPendingRecord'), tone: 'muted' };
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

function RecDelta({ value }: { value: bigint | null }) {
  if (value === null || value === 0n) return null;
  return <span className="field-rec-delta ui-mono" data-sign={value > 0n ? 'pos' : 'neg'}>{formatSignedYenDelta(value)}</span>;
}

function RecQuantity({ item }: { item: RecItem }) {
  const { locale, t } = useTasksMessages();
  if (item.unallocated) {
    return <span className="field-rec-qty" data-diff="extra">{t('fsrActualBoughtLabel')} <b className="ui-mono">{item.quantityActual ?? '—'}</b>{item.unitLabel}</span>;
  }
  const kind = reconciliationQuantityDiffKind(item.quantityRequested, item.quantityActual);
  const actual = item.quantityActual === null ? item.pendingAllocation ? t('commonPendingAllocation') : t('recMobPendingRecordShort') : String(item.quantityActual);
  const result = item.resultStatus === 'partial'
    ? t('commonStatusPartial')
    : item.resultStatus === 'unavailable'
      ? t('commonStatusUnavailable')
      : item.resultStatus === 'cancelled'
        ? t('fsrResultCancelShort')
        : undefined;
  const resultSuffix = result ? `${locale === 'ja' ? '、' : locale === 'en' ? ', ' : '，'}${result}` : '';
  return <span className="field-rec-qty" data-diff={kind} aria-label={t('fsrOriginalVsActualWithResult', { req: item.quantityRequested ?? '—', actual, resultSuffix })}>
    <b className="ui-mono">{item.quantityRequested ?? '—'}</b><span aria-hidden="true">→</span>
    <b className={item.quantityActual === null ? undefined : 'ui-mono'}>{actual}</b>{result && <small>{result}</small>}
  </span>;
}

function RecRow({ item, thumbScope, confirming, blocked, error, onOpen, onConfirm, onDismissError }: {
  item: RecItem;
  /** Set when any row of the card has an image, so rows without one keep the same indent. */
  thumbScope?: FieldTaskLocationScope;
  confirming: boolean;
  blocked: boolean;
  error?: string;
  onOpen: (target: MobileReconciliationItemTarget, opener: HTMLElement) => void;
  onConfirm: (line: ReconciliationLine) => void;
  onDismissError: () => void;
}) {
  const { t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const customer = item.unallocated ? t('commonUnallocated') : item.customerName?.trim() || t('commonUnspecifiedCustomer');
  const action = item.line?.proposal ? t('recMobConfirmCorrection') : t('recMobConfirmRecord');
  const itemLabel = item.itemName.trim() || t('commonPureBoothTask');
  return <div className="field-rec-row" role="listitem"
    data-chat-focused={item.focused || undefined} data-out-of-scope={item.outOfScope || undefined} data-tone={item.status.tone}>
    {thumbScope && <FieldRecThumb scope={thumbScope} path={item.thumbnail?.path} url={item.thumbnail?.url} label={`${displayCode(item.boothCode)} · ${itemLabel}`} />}
    <button type="button" className="field-rec-row__main" onClick={event => onOpen(item.target, event.currentTarget)}
      aria-label={t('recMobLineAria', { booth: displayCode(item.boothCode), item: itemLabel, customer, status: item.status.label })}>
      <span className="field-rec-row__line">
        <strong className="field-rec-row__name">{itemLabel}</strong>
        <span className="field-rec-chip" data-tone={item.unallocated || !item.customerName?.trim() ? 'warn' : undefined}>{customer}</span>
        <span className="field-rec-status" data-tone={item.status.tone}>{item.status.label}</span>
      </span>
      <span className="field-rec-row__line field-rec-row__line--figures">
        <RecQuantity item={item} />
        <span className="field-rec-row__amount ui-mono">{ledgerMoney(item.actualMinor)}</span>
        <RecDelta value={item.deltaMinor} />
      </span>
    </button>
    {item.confirmable && item.line && <button type="button" className="field-rec-row__confirm" disabled={blocked || confirming}
      aria-busy={confirming || undefined} aria-label={t('recMobConfirmActionAria', { action, booth: displayCode(item.boothCode), item: itemLabel })}
      onClick={event => {
        event.stopPropagation();
        if (item.line) onConfirm(item.line);
      }}>{confirming ? '…' : t('recMobConfirmShort')}</button>}
    {error && <p className="field-rec-row__error" role="alert">
      <span>{error}</span>
      {item.confirmable && item.line && <button type="button" className="field-rec-link" disabled={blocked}
        onClick={() => { if (item.line) onConfirm(item.line); }}>{t('commonRetry')}</button>}
      <button type="button" className="field-rec-icon-button" aria-label={t('recMobCloseNoticeAria')} onClick={onDismissError}><X size={14} aria-hidden="true" /></button>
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
  boothExpenses?: FieldOperationsSnapshot['boothExpenses'];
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
  dayRows, comparisonRows, comparisonStrictIds, comparisonUnallocatedAll, comparisonUnallocatedItems, boothExpenses, states, comparisonKinds,
  comparisonFilters, comparisonOptions, comparisonScoped, comparisonScope, displayedProgress, comparisonVenueForHall,
  comparisonFocus, comparisonFocusId, comparisonFocusTarget, onClearComparisonFocus, commentSearchLoading, commentSearchError,
  onChangeFilters, onOpenShare, onOpenSettlement, onOpenAllocation, onOpenItem, onRevision,
}: MobileReconciliationPanelProps) {
  const { locale, t } = useTasksMessages();
  const { r } = useReconciliationV2Copy();
  const displayCode = useBoothCodeDisplay();
  const [groupBy, setGroupBy] = useState<ReconciliationGroupBy>('booth');
  const [runnerSheetOpen, setRunnerSheetOpen] = useState(false);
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
  const mediaScope: FieldTaskLocationScope = { client, teamId, eventId, userId };

  // Bag stamps live on this device, one record per person, event and day.
  const bagCopy = mobileBagCopy(locale);
  const bagKey = mobileBagCheckStorageKey({ userId, teamId, eventId, eventDay });
  const [bagStore, setBagStore] = useState(() => ({ key: bagKey, checks: readMobileBagChecks(bagKey) }));
  let bagChecks = bagStore.checks;
  if (bagStore.key !== bagKey) {
    bagChecks = readMobileBagChecks(bagKey);
    setBagStore({ key: bagKey, checks: bagChecks });
  }
  const toggleBag = (card: MobileClientBagCard) => {
    const checks = toggleClientBagCheck(bagChecks, card);
    writeMobileBagChecks(bagKey, checks);
    setBagStore({ key: bagKey, checks });
  };

  useEffect(() => {
    setConfirming(null);
    setConfirmError(undefined);
    setReadError('');
    retry.current = undefined;
    return () => { write.current?.abort(); };
  }, [client, reportKey]);

  // A settled day reads its ledger lines only for the runner sheet: the live snapshot has buyer ids, not their names.
  const needsLines = !frozen || runnerSheetOpen;
  useEffect(() => {
    if (!active || !needsLines) return;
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
      setReadError(cause instanceof Error ? cause.message : t('fsrLedgerLoadError'));
    });
    return () => request.abort();
  }, [active, needsLines, client, userId, teamId, eventId, eventDay, reportKey, revision, syncTick, t]);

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

  // Who paid is settled over the whole day too: filters narrow the list below, never a member's subtotal.
  const runnerQuickReport = useMemo(() => summarizeFieldDayByRunner({
    dayRows, states, eventDay, boothExpenses, unallocatedItems: comparisonUnallocatedAll, reconciliationLines: report?.lines,
  }), [dayRows, states, eventDay, boothExpenses, comparisonUnallocatedAll, report]);
  const runnerCount = runnerQuickReport.runners.length;
  // This panel stays mounted behind the other tabs, and an open sheet would cover them.
  useEffect(() => { if (!active) setRunnerSheetOpen(false); }, [active]);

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
        provisional: state?.provisional }, t),
      line,
      confirmable: lineConfirmable(line, frozen, canWrite),
      focused: Boolean(comparisonFocusId && fieldBoothTodoKey(row) === comparisonFocusId),
      outOfScope: !comparisonStrictIds.has(row.taskId),
      thumbnail: recThumbnail(row),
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
      status: recStatus({ frozen, line, pendingAllocation: false, unallocated: true, pendingPrice, recorded: true }, t),
      line,
      confirmable: lineConfirmable(line, frozen, canWrite),
      focused: false,
      outOfScope: false,
      thumbnail: null,
    };
    groupable.push(reconciliationGroupItemFromFieldItem({
      id: item.key, item, eventDay, venueName: comparisonVenueForHall(unallocated.hallName), hallName: unallocated.hallName,
      boothCode: unallocated.boothCode, boothName: item.boothName, customerName: null,
      quantityRequested: null, referenceUnitPriceMinor: null, quantityActual: unallocated.quantity, actualMinor: unallocated.amountMinor,
      recorded: true, pendingPrice, pendingReview: !frozen && Boolean(line?.purchaseId && !line.recorderId && !line.proposal),
      pendingCorrection: !frozen && Boolean(line?.proposal), isUnallocated: true, comparisonKind: 'diff', frozen,
    }));
  }
  const groups = groupBy === 'booth' ? groupReconciliationItems(groupable, 'booth') : [];

  // Bags are built from the whole day: a filter hides rows, but it must never change a bag's signature and turn its stamp stale.
  const bagLines = dayRows.map((row): MobileBagLineInput => {
    const state = states.get(row.taskId);
    const purchase = state?.purchase ?? null;
    const thumbnail = recThumbnail(row);
    return {
      key: 'task:' + row.taskId, taskId: row.taskId, boothCode: row.boothCode, boothName: row.boothName ?? null,
      boothInfoUrl: resolveBoothInfoUrl(row), hallName: row.hallName, itemName: row.itemName, unitLabel: row.unitLabel,
      customerName: row.customerName, quantityRequested: row.quantityRequested, quantityActual: purchase?.quantity ?? null,
      resultStatus: purchase?.resultStatus ?? null, actualMinor: purchase?.amountMinor ?? null,
      pendingAllocation: !frozen && isMemberPendingAllocation(state), thumbnailUrl: thumbnail?.url, thumbnailPath: thumbnail?.path,
    };
  });
  for (const item of comparisonUnallocatedAll) bagLines.push({
    key: 'unallocated:' + item.id, unallocatedItemId: item.id, boothCode: item.boothCode, boothName: item.boothName ?? null,
    hallName: item.hallName, itemName: item.itemName, unitLabel: item.unitLabel, customerName: null, quantityRequested: null,
    quantityActual: item.quantity, resultStatus: item.quantity ? 'purchased' : 'unavailable', actualMinor: item.amountMinor, pendingAllocation: false,
  });
  const bagCards = buildMobileClientBagCards(bagLines, { unspecifiedLabel: t('commonUnspecifiedCustomer') });
  const checkedBagCount = bagCards.filter(card => evaluateBagCheckState(card, bagChecks[card.customerKey]) === 'checked').length;
  const totalBagCount = bagCards.length;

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
  const hallFilterGroups = showHallFilter ? buildVenueHallFilterGroups(hallSources, { selectedHalls: hallKeys, unlocatedLabel: t('commonUnlocatedHall') }) : [];
  const localizedCustomerOptions = locale === 'zh-CN'
    ? comparisonOptions.customers
    : comparisonOptions.customers.map(option => option.value === 'none' ? { ...option, label: t('commonUnspecifiedCustomer') } : option);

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
  const metrics: [string, string, number | undefined][] = [
    ['pending', t('enumLedgerStatusPendingRecord'), headline?.remaining],
    ['price', t('commonPendingPrice'), headline?.pendingPrice],
    ['diff', t('enumDiffDifferent'), comparisonScope ? diffCount : undefined],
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
      setConfirmError({ key: itemKey, message: cause instanceof Error ? cause.message : t('fsrLedgerSaveError') });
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
  const renderRows = (group: ReconciliationGroup<RecItem>) => <div className="field-rec-card__rows" role="list">
    {group.items.map(item => <RecRow key={item.key} item={item}
      thumbScope={group.items.some(entry => entry.thumbnail) ? mediaScope : undefined}
      confirming={confirming === item.key} blocked={blocked}
      error={confirmError?.key === item.key ? confirmError.message : undefined}
      onOpen={(target, opener) => onOpenItem(target, opener)} onConfirm={line => void confirmLine(line, item.key)}
      onDismissError={() => setConfirmError(undefined)} />)}
  </div>;

  return <div className="field-rec field-rec--live" data-group-by={groupBy}>
    <div className="field-rec-head">
      <div className="field-rec-topbar">
        <div className="field-rec-topbar__summary" role="status" aria-live="polite">
          <div className="field-rec-topbar__total">
            <strong className="field-rec-topbar__amount ui-mono">{headline ? ledgerMoney(headline.amount) : '—'}</strong>
            <span className="field-rec-topbar__tag">{dayName ?? (eventDay ? t('fsrDayScopeShort') : t('recPurchaseReconcileTitle'))}</span>
            {comparisonScope && <span className="field-rec-topbar__tag" data-scoped={comparisonScoped || undefined}>
              {comparisonScoped ? t('fsrFilteredTotal', { total }) : t('fsrAllTotal', { total })}</span>}
            {comparisonScoped && <small className="field-rec-topbar__hint">{t('fsrExclBoothFee')}</small>}
          </div>
          <div className="field-rec-metrics">
            {metrics.map(([key, label, value]) => <span key={key} className="field-rec-metric"
              data-tone={value ? key === 'diff' ? 'warn' : key === 'price' ? 'warn' : 'accent' : 'idle'}>
              {label} <b className="ui-mono">{value ?? '—'}</b></span>)}
          </div>
        </div>
        <div className="field-rec-topbar__actions">
          <button type="button" className="field-rec-action" disabled={!loaded || !total}
            onClick={() => onOpenShare()}><ImageDown size={16} aria-hidden="true" />{t('recMobLongImageShort')}</button>
          <button type="button" className="field-rec-action field-rec-action--primary" disabled={!hasProgress}
            onClick={event => onOpenSettlement(event.currentTarget)}><ReceiptText size={16} aria-hidden="true" />{t('fsrSettlementShort')}</button>
        </div>
      </div>
      {!frozen && pendingInfo.receiptCount > 0 && <button type="button" className="field-rec-alloc-strip"
        onClick={event => onOpenAllocation(event.currentTarget)}>
        <TriangleAlert size={16} aria-hidden="true" />
        <span className="field-rec-alloc-strip__text">{t('recMobPendingAllocBanner', { count: pendingInfo.receiptCount })}</span>
        <span className="field-rec-alloc-strip__go">{t('recMobGoAllocate')}<ChevronRight size={16} aria-hidden="true" /></span>
      </button>}
      <div className="field-rec-modebar">
        <div className="field-rec-mode" role="group" aria-label={t('recGroupModeAria')} data-value={groupBy}>
          {reconciliationGroupByOptions.map(([value]) => <button type="button" key={value} aria-pressed={groupBy === value}
            data-active={groupBy === value || undefined} onClick={() => setGroupBy(value)}>{bagCopy.mode[value]}</button>)}
        </div>
        <button type="button" className="field-rec-runner-btn min-h-[36px] whitespace-nowrap" aria-haspopup="dialog" disabled={!loaded && !hasProgress}
          aria-label={runnerCount > 0 ? `${r('fieldRunnersBtn')} · ${r('runnerCountBadge', { n: runnerCount })}` : undefined} onClick={() => setRunnerSheetOpen(true)}>
          <Wallet className="shrink-0" size={15} aria-hidden="true" />{r('fieldRunnersBtn')}
          {runnerCount > 0 && <b className="ui-mono">{runnerCount}</b>}
        </button>
        {totalBagCount > 0 && <span className="field-rec-progress" role="status" data-complete={checkedBagCount === totalBagCount || undefined}
          aria-label={bagCopy.progressAria(checkedBagCount, totalBagCount)}>
          <CircleCheck size={15} aria-hidden="true" />{bagCopy.progress} <b className="ui-mono">{checkedBagCount} / {totalBagCount}</b></span>}
      </div>
      <div className="field-rec-filter-bar" role="toolbar" aria-label={t('recMobGroupFilterAria')}>
        <FilterPopoverSelect multiple variant="chip" scene="expressive" icon="user" allLabel={t('tmFiltAllCustomers')}
          ariaLabelPrefix={t('tmFiltCustomerAria')} listboxLabel={t('tmFiltCustomerAria')} searchPlaceholder={t('tmFiltCustomerSearchPlaceholder')}
          options={localizedCustomerOptions} values={customerKeys}
          onChange={values => onChangeFilters({ ...comparisonFilters, customer: values.length ? values : COMPARISON_ALL })} />
        {showHallFilter && <FilterPopoverSelect multiple variant="chip" scene="expressive" icon="building" allLabel={t('tmFiltAllHalls')}
          ariaLabelPrefix={t('fsrHallFilterAria')} listboxLabel={t('fsrHallVenueFilterAria')} searchPlaceholder={t('tmFiltHallSearchPlaceholder')}
          groups={hallFilterGroups} values={hallKeys}
          onChange={values => onChangeFilters({ ...comparisonFilters, hall: values.length ? values : COMPARISON_ALL })} />}
        <div className="field-rec-seg field-rec-seg--diff" role="group" aria-label={t('recDiffAria')}>
          {diffs.map(value => <button type="button" key={value} aria-pressed={comparisonFilters.diff === value}
            data-active={comparisonFilters.diff === value || undefined}
            data-tone={value === 'diff-only' ? 'warn' : value === 'identical' ? 'ok' : undefined}
            onClick={() => onChangeFilters({ ...comparisonFilters, diff: value })}>{localizedDiffLabel(value, locale, t)}</button>)}
        </div>
        {!clean && <button type="button" className="field-rec-reset" onClick={() => onChangeFilters(DEFAULT_COMPARISON_FILTERS)}>
          <RotateCcw size={13} aria-hidden="true" />{t('commonReset')}</button>}
      </div>
      {comparisonFilters.diff !== 'all' && <p className="field-rec-filter-hint">{t('recMobUnrecordedNoteShort')}</p>}
    </div>
    {commentSearchError}
    {readError && !frozen && <p className="field-rec-sync-note" role="status">
      <span>{t('fsrSyncFailedPrefix')}{readError}</span>
      <button type="button" className="field-rec-link" onClick={() => setSyncTick(value => value + 1)}>{t('commonRetry')}</button>
    </p>}
    <div className="field-list-motion field-rec-list" data-list-content="differences">
      {comparisonFocus && !comparisonFocusId && <div className="live-field-booth-empty-focus" ref={claimFocus(true) ? comparisonFocusTarget : undefined}
        tabIndex={-1}>
        <p role="status">{t('fsrBoothNoReconcile', { code: displayCode(comparisonFocus.code) })}</p>
        <button type="button" className="text-button" onClick={onClearComparisonFocus}>{t('fsrCancelLocate')}</button>
      </div>}
      {!groupable.length && loaded && !comparisonFocus && <p className="field-empty" role="status">
        {commentSearchLoading ? t('tmSearchingComments') : t('fsrNoMatchingRecords')}</p>}
      {groupBy === 'customer' && <MobileClientBagView cards={bagCards} visibleKeys={new Set(groupable.map(entry => entry.item.key))}
        checks={bagChecks} checkedCount={checkedBagCount} scope={mediaScope} shareDisabled={!loaded}
        focusedKeys={new Set(groupable.flatMap(entry => entry.item.focused ? [entry.item.key] : []))} focusRef={comparisonFocusTarget}
        onToggleCheck={toggleBag} onOpenItem={(target, opener) => onOpenItem(target, opener)} onOpenShare={target => onOpenShare(target)}
        renderBoothLink={item => item.boothInfoUrl && <BoothInfoLink url={item.boothInfoUrl} label={item.boothName ?? displayCode(item.boothCode)}
          className="field-rec-row__link" />} />}
      {groups.map(group => {
        const anomalyLabel = localizedGroupAnomaly(group, locale, t);
        const focusedCard = claimFocus(group.items.some(item => item.focused));
        const label = group.boothName ? `${displayCode(group.title)} · ${group.boothName}` : displayCode(group.title);
        return <div key={group.key} className="field-rec-card" data-group-by="booth" role="group" aria-label={label}
          ref={focusedCard ? comparisonFocusTarget : undefined} tabIndex={focusedCard ? -1 : undefined}
          data-chat-focused={group.items.some(item => item.focused) || undefined}>
          <div className="field-rec-card__head">
            <div className="field-rec-card__id">
              <strong className="field-rec-card__code ui-mono">{displayCode(group.title)}</strong>
              <BoothInfoLink url={group.boothInfoUrl} label={group.boothName ?? displayCode(group.title)} className="field-rec-card__link" />
              {group.boothName && <span className="field-rec-card__name">{group.boothName}</span>}
              {group.hallName && <span className="field-rec-card__hall">{group.hallName}</span>}
            </div>
            <div className="field-rec-card__sum">
              <strong className="ui-mono">{ledgerMoney(group.actualMinor)}</strong>
              {anomalyLabel && <span className="field-rec-badge" data-tone={anomalyTones[group.anomalies[0]]}>
                {anomalyLabel}</span>}
            </div>
          </div>
          {renderRows(group)}
        </div>;
      })}
    </div>
    <FieldRunnerSubtotalSheet open={runnerSheetOpen} onClose={() => setRunnerSheetOpen(false)} report={runnerQuickReport}
      eventName={report?.eventName ?? t('recPurchaseReconcileTitle')} scopeLabel={dayName ?? (eventDay || t('fsrDayScopeShort'))} />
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

function catalogGalleryEntries(
  images: readonly FieldDemandImage[],
  locale: SupportedLocale,
  t: ReturnType<typeof useTasksMessages>['t'],
): FieldImageGalleryEntry[] {
  const bySource = new Map<string, FieldDemandImage>();
  for (const image of images) {
    const source = image.path ? `path:${image.path}` : image.url ? `url:${image.url}` : '';
    if (source && !bySource.has(source)) bySource.set(source, image);
  }
  return [...bySource].map(([source, image], index): FieldImageGalleryEntry => ({
    id: `catalog:${source}`, kind: 'catalog',
    label: locale === 'zh-CN' ? `品书图 ${index + 1}` : `${t('fsrCatalogShort')} ${index + 1}`,
    image,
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
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  // 父层每次渲染都会生成新数组；以内容为键保持条目稳定，避免重复签名。
  const catalogKey = JSON.stringify((catalogImages ?? []).map(image => [image.path ?? null, image.url, image.alt]));
  const catalogEntries = useMemo(() => catalogGalleryEntries((JSON.parse(catalogKey) as [string | null, string, string][])
    .map(([path, url, alt]): FieldDemandImage => path ? { path, url, alt } : { url, alt }), locale, t), [catalogKey, locale, t]);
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
        setFormalError(cause instanceof Error ? cause.message : t('fsrFormalLoadError'));
      }).finally(() => { if (!request.signal.aborted) setFormalLoading(false); });
    return () => request.abort();
  }, [client, userId, teamId, eventId, eventDay, revision, attempt, t]);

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
      setReadError(cause instanceof Error ? cause.message : t('fsrLedgerLoadError'));
    });
    return () => request.abort();
  }, [client, userId, teamId, eventId, eventDay, revision, attempt, frozen, t]);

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
      setFeedback({ revision: nextRevision, notice: command.type === 'propose' ? t('fsrCorrectionSubmitted') : t('fsrRecordConfirmed') });
      setAttempt(value => value + 1);
      onRevision?.();
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      setFeedback({ error: cause instanceof Error ? cause.message : t('fsrLedgerSaveError') });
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
      setFormalFeedback({ revision: receipt.revision, text: command.type === 'approve' ? t('fsrCorrectionApprovedToast')
        : command.type === 'reject' ? t('fsrCorrectionRejectedToast') : command.type === 'freeze' ? t('fsrDaySettledToast') : t('fsrCorrectionRequestedToast') });
      setAttempt(value => value + 1);
      onRevision?.();
      return true;
    } catch (cause) {
      if (request.signal.aborted) return false;
      setFormalFeedback({ text: cause instanceof Error ? cause.message : t('fsrSettlementOpError'), error: true });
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
  const statusKey = line ? frozen ? '正式账目' : line.unallocatedItemId ? '未分配' : ledgerStatus(line) : '';
  const statusLabel = statusKey ? localizedLedgerStatus(statusKey, t) : '';
  const location = line ? [line.venueName, line.hallName].filter(Boolean).join(' · ') : '';
  const customer = line ? line.unallocatedItemId ? t('commonUnallocated') : line.customerName?.trim() || t('commonUnspecifiedCustomer') : '';
  const blocked = busy || formalLoading || (!frozen && Boolean(readError));

  return <div className="live-field-form field-ledger field-rec-single" data-variant="sheet" data-field-sheet-keyboard-first="">
    {formalError && <div className="field-ledger-toolbar">
      <p className="field-error" role="alert">{formalError}</p>
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>{t('fsrRetryLoad')}</button>
    </div>}
    {!frozen && readError && <div className="field-ledger-toolbar">
      <p className="field-error" role="alert">{readError}</p>
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>{t('fsrRetryLoad')}</button>
    </div>}
    {formalFeedback && !formalFeedback.error && <p className="field-notice" role="status">{formalFeedback.text}</p>}
    {!line && resolving && <p className="field-rec-drawer-note" role="status">{t('fsrLoadingLine')}</p>}
    {!line && !resolving && !formalError && !(readError && !frozen) && <p className="field-rec-drawer-note" role="status">
      {t('fsrLineNotInDayScope')}</p>}
    {line && <>
      <header className="field-rec-single__head" data-catalog={catalogEntries.length ? '' : undefined}>
        <div className="field-rec-single__booth">
          <strong className="ui-mono">{displayCode(line.boothCode) || t('commonUnlocatedBooth')}</strong>
          <BoothInfoLink url={resolveBoothInfoUrl(line)} label={line.boothName ?? displayCode(line.boothCode)} />
          {line.boothName && <span className="field-rec-single__circle">{line.boothName}</span>}
        </div>
        {catalogEntries.length > 0 && <button type="button" className="field-rec-single__catalog-btn" data-no-swipe=""
          aria-label={t('fsrViewCatalogImagesAria', { count: catalogEntries.length })} onClick={event => setCatalogOpener(event.currentTarget)}>
          <span className="field-rec-single__catalog-thumb" aria-hidden="true">
            {catalogCover?.url
              ? <FieldCachedImage resource={catalogCover.resource} src={catalogCover.url} alt="" draggable={false} loading="eager" referrerPolicy="no-referrer" />
              : <ImageIcon size={14} />}
          </span>
          <span className="field-rec-single__catalog-text" aria-hidden="true">{t('fsrCatalogShort')}<b className="ui-mono">{catalogEntries.length}</b></span>
        </button>}
        {location && <small className="field-rec-single__loc">{location}</small>}
        <div className="field-rec-single__item">
          <strong>{line.itemName.trim() || t('commonPureBoothTask')}</strong>
          <span className="field-rec-chip" data-tone={line.unallocatedItemId || !line.customerName?.trim() ? 'warn' : undefined}>{customer}</span>
          <span className="field-rec-status" data-tone={statusTones[statusKey] ?? 'muted'}>{statusLabel}</span>
        </div>
      </header>
      {!frozen && line.boothPricing?.pendingAllocation && onOpenAllocation && <button type="button" className="field-rec-alloc-strip"
        onClick={event => onOpenAllocation(event.currentTarget)}>
        <TriangleAlert size={16} aria-hidden="true" />
        <span className="field-rec-alloc-strip__text">{t('fsrUnallocatedBoothWarn')}</span>
        <span className="field-rec-alloc-strip__go">{t('fsrAllocateBoothBtn')}<ChevronRight size={16} aria-hidden="true" /></span>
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
  const { t } = useTasksMessages();
  const [pending, setPending] = useState<boolean>();
  return <div className="field-rec-alloc-drawer" data-pending={pending === undefined ? 'loading' : String(pending)}>
    <FieldBoothAllocationPanel client={client} teamId={teamId} eventId={eventId} userId={userId} day={day} revision={revision}
      onPendingChange={setPending} onSaved={onSaved} />
    {pending === undefined && <p className="field-rec-drawer-note" role="status">{t('recModLoadingPendingAlloc')}</p>}
    {pending === false && <div className="field-rec-empty-receipt" role="status">
      <CircleCheck size={22} aria-hidden="true" />
      <strong>{t('fsrNoPendingAllocTitle')}</strong>
      <small>{t('fsrNoPendingAllocDesc')}</small>
    </div>}
  </div>;
}
