import { useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, Check, Download, ExternalLink, Pencil, User } from 'lucide-react';
import {
  correctionResultStatus, exportReconciliation, ledgerMoney, ledgerResultLabels, ledgerStatus, type ReconciliationCommand, type ReconciliationLine,
  type ReconciliationReport,
} from '../lib/field-reconciliation.ts';
import type { FormalCommand, FormalReport } from '../lib/field-formal-settlement.ts';
import type { FieldOperation } from '../lib/field-operations.ts';
import { formatSignedYenDelta, reconciliationLineDelta } from '../lib/reconciliation-grouped-view.ts';
import type { ManagedTask, TaskManagementScope } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import FieldFormalSettlement, { FrozenLedgerTaskActions, PendingFormalProposals } from './FieldFormalSettlement.tsx';
import { UnifiedTaskImageGallery } from './FieldPhotoGallery.tsx';
import FieldPurchaseEditor, { fieldInteger } from './FieldPurchaseEditor.tsx';
import { FieldProductPriceFacts, paidLabel } from './FieldReceiptPrices.tsx';
import { BoothInfoLink } from './FieldSettlementReview.tsx';
import { tasksCheckpointResultLabel, useTasksMessages } from '../i18n/tasks.ts';
import './desktop-ledger-actions.css';

type SaveDraft = (command: ReconciliationCommand) => Promise<boolean>;
type SubmitFormal = (command: FormalCommand) => Promise<boolean>;
type RecordPurchase = (command: Extract<FieldOperation, { type: 'record' }>) => Promise<boolean>;
type CommandBase = Pick<ReconciliationCommand, 'taskId' | 'purchaseId' | 'reviewRevision'>;

function deltaTone(delta: bigint | null) {
  if (delta === null) return 'unknown';
  return delta > 0n ? 'positive' : delta < 0n ? 'negative' : 'zero';
}

function QuickUnitPrice({ line, busy, onSave }: { line: ReconciliationLine; busy: boolean; onSave: SaveDraft }) {
  const { t } = useTasksMessages();
  const [price, setPrice] = useState('');
  const [error, setError] = useState('');
  const actual = line.proposal ?? line;
  const quantity = actual.quantity;
  const unitPrice = fieldInteger(price.trim());
  const total = quantity !== null && unitPrice !== null ? BigInt(quantity) * BigInt(unitPrice) : null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !line.taskId || !line.purchaseId || quantity === null || quantity <= 0) return;
    if (unitPrice === null || total === null || total > BigInt(Number.MAX_SAFE_INTEGER)) {
      setError(t('dlaInvalidUnitPrice'));
      return;
    }
    setError('');
    void onSave({ type: 'propose', taskId: line.taskId, purchaseId: line.purchaseId,
      reviewRevision: line.reviewRevision, quantity, unitPriceMinor: unitPrice, note: actual.note ?? '', cancelled: false });
  }

  return <form className="live-field-form desktop-ledger-price" onSubmit={submit}>
    <label>{t(line.boothExpenseId ? 'dlaBoothFeeYen' : line.boothPricing ? 'dlaSplitUnitPriceYen' : 'dlaActualUnitPriceYen')}<input value={price} onChange={event => setPrice(event.target.value)}
      inputMode="numeric" placeholder={t('dlaInputReceiptUnitPrice')} disabled={busy} required /></label>
    <p className="field-ledger-caption ui-mono">{t('dlaActualPaidLabel')} {ledgerMoney(total)} {t('dlaEntersPendingCorrection')}</p>
    {error && <p className="field-error" role="alert">{error}</p>}
    <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy} disabled={busy}>{t('dlaSaveUnitPriceBtn')}</Button>
  </form>;
}

/** Inline draft correction — same validation and stale-revision guard as the shared ReconciliationEditor. */
function DraftCorrectionForm({ line, base, busy, onCancel, onSave }: {
  line: ReconciliationLine;
  base: CommandBase;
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

  return <form className="live-field-form desktop-ledger-correction" onSubmit={submit} aria-label={t('dlaProposeCorrection')}>
    <div className="desktop-ledger-correction-grid">
      {!line.boothExpenseId && <label>{t('dlaActualQtyLabel')}<input inputMode="numeric" value={quantity} onChange={event => setQuantity(event.target.value)}
        disabled={busy || changed} required /></label>}
      <label>{t(line.boothExpenseId ? 'dlaBoothFeeYen' : line.boothPricing ? 'dlaSplitUnitPriceYen' : 'dlaActualUnitPriceYen')}<input inputMode="numeric" placeholder={t('dlaUnknownOptional')} value={price}
        onChange={event => setPrice(event.target.value)} disabled={busy || changed} /></label>
    </div>
    {resultStatus && <label className="live-field-inline desktop-ledger-correction-check"><input type="checkbox" checked={markPartial}
      onChange={event => setMarkPartial(event.target.checked)} disabled={busy || changed} />{t('dlaMarkAsPartial')}</label>}
    {count === 0 && <label className="live-field-inline desktop-ledger-correction-check"><input type="checkbox" checked={cancelled}
      onChange={event => setCancelled(event.target.checked)} disabled={busy || changed} />{t('dlaCancelThisPurchase')}</label>}
    <label>{t('dlaCorrectionNoteLabel')}<textarea value={note} onChange={event => setNote(event.target.value)} rows={2}
      maxLength={2000} disabled={busy || changed} /></label>
    {changed && <p className="field-notice" role="status">{t('dlaLedgerUpdatedHint')}</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="desktop-ledger-correction-actions">
      <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy} disabled={busy || changed}>{t('dlaSubmitCorrection')}</Button>
      <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onCancel}>{t('dlaCloseEdit')}</Button>
    </div>
  </form>;
}

type LineDetailProps = {
  line: ReconciliationLine;
  day: string | null;
  formal?: FormalReport;
  draftWritable: boolean;
  frozen: boolean;
  busy: boolean;
  transferDays: readonly string[];
  onSave?: SaveDraft;
  onSubmit?: SubmitFormal;
  feedback?: { error?: string; notice?: string };
  onOpenTask?: () => void;
  onPrevious?: () => void;
  onNext?: () => void;
  position?: { current: number; total: number };
  task?: ManagedTask;
  memberNames?: ReadonlyMap<string, string>;
  onRecord?: RecordPurchase;
  quickPrice?: boolean;
  statusLabel?: string;
  scope?: TaskManagementScope;
};

export function DesktopLedgerLineDetail(props: LineDetailProps) {
  return <LedgerLine key={props.line.requestId} {...props} />;
}

function LedgerLine({
  line, day, formal, draftWritable, frozen, busy, transferDays, onSave, onSubmit, feedback, onOpenTask, onPrevious, onNext,
  position, task, memberNames, onRecord, quickPrice, statusLabel, scope,
}: LineDetailProps) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const [recording, setRecording] = useState(false);
  const [editing, setEditing] = useState(false);
  const draftSave = draftWritable && !frozen ? onSave : undefined;
  const proposal = line.proposal;
  const actual = proposal ?? line;
  const showQuickPrice = Boolean(quickPrice && draftSave && line.purchaseId && line.taskId &&
    actual.quantity !== null && actual.quantity > 0 && (proposal ? proposal.amountMinor : line.actualMinor) === null);
  const latest = formal?.days.find(item => item.day === day)?.latestVersion;
  const version = formal?.version;
  const formalAction = frozen && onSubmit && formal && version && latest?.id === version.id && line.taskId
    ? { line, day, versionId: version.id, proposals: formal.proposals, transferDays, busy, onSubmit, submitError: feedback?.error }
    : undefined;
  const hasFormalProposal = Boolean(formalAction && formal?.proposals.some(item => item.taskId === line.taskId));
  const hasPendingFormalProposal = Boolean(formalAction && formal?.proposals.some(item =>
    item.taskId === line.taskId && item.status === 'pending'));
  const canRecord = draftWritable && !frozen && !line.purchaseId && !line.boothPricing?.pendingAllocation && task && task.row.taskId === line.taskId &&
    !task.state.purchase && !task.state.settlementFrozen && onRecord;
  const commandBase: CommandBase | null = line.taskId && line.purchaseId
    ? { taskId: line.taskId, purchaseId: line.purchaseId, reviewRevision: line.reviewRevision } : null;
  const canConfirm = (!line.recorderId || Boolean(proposal)) && (proposal ? proposal.amountMinor : line.actualMinor) !== null;
  const showConfirm = Boolean(draftSave && commandBase && canConfirm && !editing);
  const location = [line.eventDay, line.venueName, line.hallName].filter(Boolean).join(' · ');
  const customerName = line.customerName?.trim() || null;
  const resolvedStatus = statusLabel ?? (frozen ? t('dlaFormalLedger') : ledgerStatus(line));
  const hasPager = Boolean((position && position.total > 0) || onPrevious || onNext);
  const unitSuffix = line.unitLabel ? ` ${line.unitLabel}` : '';
  const resultLabel = (status: ReconciliationLine['resultStatus']) => (
    !status ? '' : locale === 'zh-CN' ? ledgerResultLabels[status] : tasksCheckpointResultLabel(status, locale)
  );

  const delta = reconciliationLineDelta(line.plannedMinor, line.actualMinor, line.correctionMinor);
  const deltaFromAmounts = line.plannedMinor !== null && line.actualMinor !== null;
  const showOriginal = frozen && line.originalActualMinor !== undefined && (line.originalActualMinor !== line.actualMinor ||
    line.originalQuantity !== line.quantity || line.originalResultStatus !== line.resultStatus);
  const recorded = Boolean(line.resultStatus && line.quantity !== null);

  return <div className="desktop-ledger-actions desktop-ledger-line-detail">
    <header className="desktop-ledger-detail-header">
      <div className="desktop-ledger-detail-title">
        <div className="desktop-ledger-detail-top">
          <div className="desktop-ledger-detail-top-left">
            <span className="desktop-ledger-booth-pill ui-mono">{displayCode(line.boothCode) || t('commonUnlocatedBooth')}</span>
            <BoothInfoLink url={line.boothInfoUrl} label={line.boothName ?? displayCode(line.boothCode)} />
          </div>
          <span className="desktop-ledger-status" data-status={resolvedStatus}>{resolvedStatus}</span>
        </div>
        <h3>{line.itemName.trim() || t('commonPureBoothTask')}{line.resultStatus === 'partial' && !line.boothPricing?.pendingAllocation && <small> {t('dlaPartialDotSuffix')}</small>}</h3>
        <div className="desktop-ledger-detail-chips">
          {line.boothName && <span className="desktop-ledger-circle-chip">{line.boothName}</span>}
          <span className={'desktop-ledger-customer-chip' + (customerName ? '' : ' is-empty')}>
            <User size={12} aria-hidden="true" />
            <span>{customerName ?? t('commonUnspecifiedCustomer')}</span>
          </span>
        </div>
        {location && <p className="desktop-ledger-detail-location ui-num">{location}</p>}
      </div>
    </header>

    <div className="desktop-ledger-detail-body">
      <section className="desktop-ledger-diff" aria-label={t('dlaPlanVsActualAria')}>
        <div className="desktop-ledger-diff-cols">
          <div className="desktop-ledger-diff-col" data-side="plan">
            <span className="desktop-ledger-diff-label">{t('dlaPlanHeading')}</span>
            {line.boothExpenseId
              ? <span className="desktop-ledger-diff-sub">{t('dlaBoothFeeNoGoods')}</span>
              : <span className="desktop-ledger-diff-sub ui-num">
                {t('dlaOriginalShort')} {line.quantityRequested}{unitSuffix}
                <br />{t('commonReferenceUnitPrice')} <span className="ui-mono">{ledgerMoney(line.referencePriceMinor)}</span>
              </span>}
            <strong className="desktop-ledger-diff-amount ui-mono">
              {ledgerMoney(line.boothExpenseId ? line.originalReceiptAmountMinor ?? null : line.plannedMinor)}
            </strong>
          </div>
          <span className="desktop-ledger-diff-arrow" aria-hidden="true"><ArrowRight size={14} /></span>
          <div className="desktop-ledger-diff-col" data-side="actual" data-empty={!line.boothExpenseId && !recorded || undefined}>
            <span className="desktop-ledger-diff-label">{t(line.boothExpenseId ? 'dlaVerifiedAmount' : line.boothPricing ? 'dlaSplitForThisDemand' : 'dlaActualHeading')}</span>
            {line.boothExpenseId
              ? <span className="desktop-ledger-diff-sub">{t('dlaCheckByReceipt')}</span>
              : recorded && line.resultStatus && line.quantity !== null
                ? <span className="desktop-ledger-diff-sub ui-num">
                  {line.quantity}{unitSuffix} · {resultLabel(line.resultStatus)}
                  {line.quantity > 0 && (line.boothPricing
                    ? line.unitPriceMinor !== null && <><br />{t('dlaSplitUnitPrice')} <span className="ui-mono">{ledgerMoney(line.unitPriceMinor)}</span></>
                    : <><br />{t('dlaUnitPrice')} <span className="ui-mono">{ledgerMoney(line.unitPriceMinor)}</span></>)}
                </span>
                : <span className="desktop-ledger-diff-sub" data-pending={line.boothPricing?.pendingAllocation ? 'allocation' : 'record'}>
                  {t(line.boothPricing?.pendingAllocation ? 'commonPendingAllocation' : 'dlaNotRecordedYet')}
                </span>}
            <strong className="desktop-ledger-diff-amount ui-mono">{ledgerMoney(line.actualMinor)}</strong>
          </div>
        </div>
        <div className="desktop-ledger-diff-foot">
          <span>{t(deltaFromAmounts ? 'dlaActualDiff' : 'dlaCorrectionAmount')}</span>
          <strong className="desktop-ledger-delta ui-mono" data-tone={deltaTone(delta)}>{formatSignedYenDelta(delta)}</strong>
        </div>
        {showOriginal && <p className="desktop-ledger-diff-original ui-num">
          {t('dlaOriginalPurchasePrefix')}{line.originalQuantity ?? '—'} · <span className="ui-mono">{ledgerMoney(line.originalActualMinor ?? null)}</span>
        </p>}
        {line.boothPricing && <dl className="desktop-ledger-receipt-facts">
          <FieldProductPriceFacts {...line.boothPricing} quantity={line.boothPricing.productQuantity}
            requestedQuantity={line.boothPricing.productRequestedQuantity} />
          <div><dt>{paidLabel(line.boothPricing.amountSource)}</dt>
            <dd className="ui-mono">{ledgerMoney(line.boothPricing.receiptAmountMinor)}</dd></div>
        </dl>}
      </section>

      <dl className="desktop-ledger-meta-strip">
        {memberNames && task && <div><dt>{t('tmvAssignMembersHeading')}</dt><dd>{task.state.assigneeIds?.length
          ? task.state.assigneeIds.map(id => memberNames.get(id) ?? t('commonMember')).join('、') : t('commonUnassigned')}</dd></div>}
        <div><dt>{t('dlaBuyerLabel')}</dt><dd>{line.buyerName || '—'}</dd></div>
        <div><dt>{t('dlaRecorderLabel')}</dt><dd>{line.recorderName || '—'}</dd></div>
      </dl>

      {line.note && <p className="desktop-ledger-note">{line.note}</p>}
      {proposal && <div className="desktop-ledger-proposal">
        <strong>{locale === 'ja' ? `${proposal.actorName}${t('dlaProposedCorrectionHeading')}` : `${proposal.actorName} ${t('dlaProposedCorrectionHeading')}`}</strong>
        <p className="ui-num">{!line.boothExpenseId && <>{proposal.quantity} · {resultLabel(proposal.resultStatus)}</>}
          {!line.boothExpenseId && proposal.quantity > 0 && <> {t('dlaUnitPriceDotPrefix')} <span className="ui-mono">{ledgerMoney(proposal.unitPriceMinor)}</span></>}
          {!line.boothExpenseId && ' · '}{t('dlaAmountLabel')} <span className="ui-mono">{ledgerMoney(proposal.amountMinor)}</span></p>
        {proposal.note && <p className="desktop-ledger-proposal-note">{proposal.note}</p>}
      </div>}

      {feedback?.error && <p className="field-error desktop-ledger-alert" role="alert">{feedback.error}</p>}
      {feedback?.notice && <p className="field-notice desktop-ledger-notice" role="status">{feedback.notice}</p>}

      {scope && line.taskId && !line.boothExpenseId && !line.unallocatedItemId && (
        <UnifiedTaskImageGallery
          scope={scope}
          taskId={line.taskId}
          task={task && task.row.taskId === line.taskId ? task.row : undefined}
        />
      )}

      {showQuickPrice && draftSave && <QuickUnitPrice key={line.reviewRevision ?? line.purchaseId} line={line} busy={busy} onSave={draftSave} />}
      {draftSave && commandBase && !showQuickPrice && (editing
        ? <DraftCorrectionForm line={line} base={commandBase} busy={busy} onCancel={() => setEditing(false)}
          onSave={async command => { if (await draftSave(command)) setEditing(false); }} />
        : <Button variant="secondary" size="sm" scene="crisp" className="desktop-ledger-inline-action" disabled={busy}
          onClick={() => setEditing(true)}>
          <Pencil size={13} aria-hidden="true" />{t(proposal ? 'dlaEditCorrection' : 'dlaProposeCorrection')}
        </Button>)}

      {hasFormalProposal && formal && onSubmit && line.taskId && <section className="field-formal" aria-label={t('dlaCurrentTaskCorrectionAria')}>
        <PendingFormalProposals report={formal} taskId={line.taskId} busy={busy} onSubmit={onSubmit} />
      </section>}
      {formalAction && !hasPendingFormalProposal && <FrozenLedgerTaskActions key={formalAction.versionId} {...formalAction} />}

      {canRecord && task && onRecord && (recording
        ? <div className="desktop-ledger-record">
          <p className="field-ledger-caption">{t('dlaAccountRecordedAsBuyer')}</p>
          <FieldPurchaseEditor task={task.row} state={task.state} intent="detail" canEdit busy={busy}
            onSave={async command => { if (await onRecord(command)) setRecording(false); }} />
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setRecording(false)}>{t('commonBack')}</Button>
        </div>
        : <Button variant="primary" size="sm" scene="crisp" className="desktop-ledger-inline-action" disabled={busy}
          onClick={() => setRecording(true)}>{t('dlaBackfillPurchaseBtn')}</Button>)}
    </div>

    {(showConfirm || onOpenTask || hasPager) && <footer className="desktop-ledger-detail-footer">
      <div className="desktop-ledger-detail-footer-main">
        {showConfirm && draftSave && commandBase && <Button variant="primary" size="sm" scene="crisp" loading={busy} disabled={busy}
          onClick={() => void draftSave({ ...commandBase, type: 'confirm' })}>
          <Check size={14} aria-hidden="true" />{t(proposal ? 'recMobConfirmCorrection' : 'recMobConfirmRecord')}
        </Button>}
        {onOpenTask && <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onOpenTask}>
          <ExternalLink size={13} aria-hidden="true" />{t('dlaViewInTaskManage')}
        </Button>}
      </div>
      {hasPager && <div className="desktop-ledger-detail-pager" role="group" aria-label={t('dlaSwitchItemsAria')}>
        <Button variant="secondary" size="sm" scene="crisp" aria-label={t('dlaPrevItem')} disabled={busy || !onPrevious} onClick={onPrevious}>
          <ArrowLeft size={14} aria-hidden="true" /><span className="desktop-ledger-pager-text">{t('dlaPrevItem')}</span>
        </Button>
        <span className="desktop-ledger-position-pill ui-num" aria-live="polite" title={position && position.total > 0
          ? t('dlaPositionLabel', { current: position.current, total: position.total }) : t('dlaNotInList')}>
          {position && position.total > 0 ? `${position.current} / ${position.total}` : '—'}
        </span>
        <Button variant="secondary" size="sm" scene="crisp" aria-label={t('dlaNextItem')} disabled={busy || !onNext} onClick={onNext}>
          <span className="desktop-ledger-pager-text">{t('dlaNextItem')}</span><ArrowRight size={14} aria-hidden="true" />
        </Button>
      </div>}
    </footer>}
  </div>;
}

type DayActionsProps = {
  report: FormalReport;
  day: string | null;
  eventId: string;
  selectedVersion: string | null;
  busy: boolean;
  loading: boolean;
  canFreeze: boolean;
  feedback?: { text: string; error?: boolean };
  visibleReport?: ReconciliationReport;
  onSelectVersion: (id: string | null) => void;
  onSubmit: SubmitFormal;
};

export function DesktopLedgerDayActions({
  report, day, eventId, selectedVersion, busy, loading, canFreeze, feedback, visibleReport, onSelectVersion, onSubmit,
}: DayActionsProps) {
  const { t } = useTasksMessages();
  const latest = report.days.find(item => item.day === day)?.latestVersion;
  const frozen = latest && report.version?.id === (selectedVersion ?? latest.id) ? report.version : undefined;
  const canExport = Boolean(visibleReport && (latest ? frozen : visibleReport.lines.length > 0));
  return <div className="desktop-ledger-actions desktop-ledger-day-actions">
    <FieldFormalSettlement report={report} day={day} selectedVersion={selectedVersion} busy={busy} loading={loading}
      canFreeze={canFreeze} feedback={feedback} summarizing={false} onOpenDay={() => {}}
      onSelectVersion={onSelectVersion} onSubmit={onSubmit} />
    {canExport && visibleReport && <Button variant="secondary" size="sm" scene="crisp" className="desktop-ledger-export" disabled={busy || loading}
      onClick={() => exportReconciliation(visibleReport, eventId, day, frozen)}>
      <Download size={14} aria-hidden="true" />
      {frozen ? t('dlaExportFrozenCsv', { version: frozen.version }) : t('dlaExportDraftCsv')}
    </Button>}
  </div>;
}
