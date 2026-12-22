import { useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, CircleCheck, Clock3, LockKeyhole } from 'lucide-react';
import { correctionResultStatus, ledgerBoothLabel, ledgerMoney, type ReconciliationLine } from '../lib/field-reconciliation.ts';
import {
  formalTime, signedFormalMoney,
  type FormalCommand, type FormalDay, type FormalProposal, type FormalReport,
} from '../lib/field-formal-settlement.ts';
import { fieldInteger } from './FieldPurchaseEditor.tsx';
import { useFieldDeepMessages, type FieldDeepTranslator } from '../i18n/field-deep.ts';
import { fieldDeepFormalVersionLabels, fieldDeepLedgerResultLabels } from '../i18n/field-deep-helpers.ts';
import { fieldDeepFormalDayLabel } from '../i18n/field-deep-format.ts';
import './field-formal-settlement.css';

type Submit = (command: FormalCommand) => Promise<boolean>;
type FormalPanelProps = {
  report: FormalReport;
  day: string | null;
  selectedVersion: string | null;
  summarizing: boolean;
  busy: boolean;
  loading: boolean;
  canFreeze: boolean;
  feedback?: { text: string; error?: boolean };
  onOpenDay: (day: string | null) => void;
  onBackToSummary?: () => void;
  onSelectVersion: (versionId: string | null) => void;
  onSubmit: Submit;
};

function blockers(day: FormalDay, t: FieldDeepTranslator) {
  return [
    [day.blockers.unrecorded, t('formalBlockerUnrecorded')],
    [day.blockers.unpriced, t('formalBlockerUnpriced')],
    [day.blockers.unconfirmed, t('formalBlockerUnconfirmed')],
  ] as const;
}

function DaySummary({ report, onOpenDay }: { report: FormalReport; onOpenDay: FormalPanelProps['onOpenDay'] }) {
  const { locale, t } = useFieldDeepMessages();
  const settled = report.days.flatMap(day => day.latestVersion ? [day.latestVersion] : []);
  const total = settled.reduce((sum, version) => sum + BigInt(version.actualMinor), 0n);
  const planned = settled.reduce((sum, version) => sum + BigInt(version.plannedMinor ?? '0'), 0n);
  const hasUnknownPlan = settled.some(version => version.plannedMinor === null);
  const correction = settled.reduce((sum, version) => sum + BigInt(version.correctionMinor ?? '0'), 0n);
  return <section className="field-formal" aria-label={t('formalSummaryTitle')}>
    <div className="field-formal-title"><h3>{t('formalSummaryTitle')}</h3><span>{report.legacyFinalized ? t('formalLegacySettled') : t('formalDaysSettledRatio', { settled: settled.length, total: report.days.length })}</span></div>
    {report.legacyFinalized && <p className="field-ledger-caption">{t('formalLegacyCaption')}</p>}
    {settled.length > 0 && <dl className="field-formal-totals">
      <div><dt>{t('formalPlannedAmount')}</dt><dd>{hasUnknownPlan ? t('formalPartPending') : ledgerMoney(planned)}</dd></div>
      <div><dt>{t('formalCorrectionAmount')}</dt><dd>{hasUnknownPlan ? t('formalPartPending') : ledgerMoney(correction)}</dd></div>
      <div><dt>{t('formalActualAmount')}</dt><dd>{ledgerMoney(total)}</dd></div>
    </dl>}
    <ul className="field-formal-days">
      {report.days.map(day => <li key={day.day ?? 'undated'}><button type="button" onClick={() => onOpenDay(day.day)}>
        <span><strong>{fieldDeepFormalDayLabel(day.day, day.dayNumber, locale)}</strong><small>{day.latestVersion
          ? t('formalLedgerVersion', { version: day.latestVersion.version })
          : report.legacyFinalized ? t('formalViewDetails')
            : blockers(day, t).filter(([count]) => count).map(([count, label]) => `${label} ${count}`).join(' · ') || t('formalPendingSettle')}</small></span>
        {day.latestVersion && <span>{ledgerMoney(day.latestVersion.actualMinor)}</span>}
        <ChevronRight size={16} aria-hidden />
      </button></li>)}
    </ul>
    {!report.days.length && <p className="field-ledger-caption">{t('formalNoDaysCaption')}</p>}
  </section>;
}

export function PendingFormalProposals({ report, busy, onSubmit, taskId }: Pick<FormalPanelProps, 'report' | 'busy' | 'onSubmit'> & {
  taskId?: string;
}) {
  const { locale, t } = useFieldDeepMessages();
  const resultLabels = fieldDeepLedgerResultLabels(locale);
  const [confirming, setConfirming] = useState<{ id: string; type: 'approve' | 'reject' }>();
  const items = new Map(report.version?.lines.map(line => [line.taskId, line]) ?? []);
  const proposals = taskId ? report.proposals.filter(proposal => proposal.taskId === taskId) : report.proposals;
  if (proposals.length === 0) return null;
  return <div className="field-formal-proposals">
    <h4>{t('formalProposalsHeading')}</h4>
    {proposals.map(proposal => {
      const item = items.get(proposal.taskId);
      const review = confirming?.id === proposal.id ? confirming : undefined;
      return <article key={proposal.id}>
        <div className="field-formal-proposal-heading">
          <strong className="field-ledger-circle-name">{item ? `${ledgerBoothLabel(item)} · ${item.itemName.trim() || t('formalPureBoothTask')}`
            : proposal.kind === 'transfer' ? t('formalKindTransfer') : t('formalKindCorrection')}</strong>
          <span>{proposal.status === 'stale' ? t('formalProposalStale') : t('formalProposalPending')}</span>
        </div>
        <p>{proposal.createdByName} · {formalTime(proposal.createdAt)}</p>
        <p className="field-ledger-note">{proposal.reason}</p>
        {proposal.previousBoothCode && proposal.nextBoothCode && proposal.previousBoothCode !== proposal.nextBoothCode &&
          <p>{t('formalBoothTransferLine', { from: proposal.previousBoothCode, to: proposal.nextBoothCode })}</p>}
        {proposal.kind === 'transfer' ? <p>{proposal.targetDay ? t('formalMoveToDayPrefix', { day: fieldDeepFormalDayLabel(proposal.targetDay, undefined, locale) }) : ''}{t('formalTransferOutAmount', { amount: ledgerMoney(proposal.previousActualMinor) })}</p>
          : <p>{ledgerMoney(proposal.previousActualMinor)} → {ledgerMoney(proposal.nextActualMinor)} · {signedFormalMoney(proposal.deltaMinor)}
            {!item?.boothExpenseId && proposal.resultStatus && ` · ${resultLabels[proposal.resultStatus]}`}</p>}
        {report.canManage && <div className="live-field-detail-actions">
          {review ? <>
            <p role="status">{review.type === 'approve' ? t('formalApproveConfirmHint') : t('formalRejectConfirmHint')}</p>
            <button type="button" className={review.type === 'approve' ? 'field-primary' : 'secondary'} disabled={busy} onClick={async () => {
              if (await onSubmit({ type: review.type, proposalId: proposal.id })) setConfirming(undefined);
            }}>{review.type === 'approve' ? t('formalConfirmApproveBtn') : t('formalConfirmRejectBtn')}</button>
            <button type="button" className="text-button" disabled={busy} onClick={() => setConfirming(undefined)}>{t('prodImgBackBtn')}</button>
          </> : <>
            {proposal.status === 'pending' && <button type="button" className="secondary" disabled={busy}
              onClick={() => setConfirming({ id: proposal.id, type: 'approve' })}>{t('formalReviewApproveBtn')}</button>}
            <button type="button" className="text-button" disabled={busy}
              onClick={() => setConfirming({ id: proposal.id, type: 'reject' })}>{t('formalRejectBtn')}</button>
          </>}
        </div>}
      </article>;
    })}
  </div>;
}

export default function FieldFormalSettlement({
  report, day, selectedVersion, summarizing, busy, loading, canFreeze, feedback,
  onOpenDay, onBackToSummary, onSelectVersion, onSubmit,
}: FormalPanelProps) {
  const { locale, t } = useFieldDeepMessages();
  const versionLabels = fieldDeepFormalVersionLabels(locale);
  const [freezeReview, setFreezeReview] = useState<string>();
  if (summarizing) return <DaySummary report={report} onOpenDay={onOpenDay} />;
  const activeDay = report.days.find(item => item.day === day);
  if (!activeDay) return null;
  const latest = activeDay.latestVersion;
  const version = report.version;
  const activeBlockers = blockers(activeDay, t);
  const ready = activeBlockers.every(([count]) => count === 0);
  const freezeAvailable = canFreeze && ready && !latest;
  const confirmFreeze = freezeReview === report.revision;
  return <section className="field-formal" aria-label={t('formalSectionAria')}>
    {onBackToSummary && <button type="button" className="text-button field-formal-back" onClick={onBackToSummary}>
      <ArrowLeft size={16} aria-hidden />{t('formalBackToSummaryBtn')}
    </button>}
    <div className="field-formal-title">
      <h3>{t('formalDayTitle', { day: fieldDeepFormalDayLabel(day, activeDay.dayNumber, locale) })}</h3>
      <span>{latest || report.legacyFinalized ? <><LockKeyhole size={14} aria-hidden />{latest ? t('formalFrozenBadge') : t('formalLegacySettled')}</>
        : ready && canFreeze ? t('formalReadyToSettle') : t('formalPendingSettle')}</span>
    </div>
    {!latest && report.legacyFinalized && <p className="field-ledger-caption">{t('formalLegacyDayCaption')}</p>}
    {!latest && !report.legacyFinalized && <>
      <div className="field-formal-checks" aria-label={t('formalChecksAria')}>
        {activeBlockers.map(([count, label]) => <span key={label} data-ready={count === 0}>
          {count === 0 ? <CircleCheck size={14} aria-hidden /> : <Clock3 size={14} aria-hidden />}
          {label} {count}
        </span>)}
      </div>
      {report.canManage && (confirmFreeze ? <>
        <p className="field-ledger-caption">{t('formalFreezeHint')}</p>
        <div className="live-field-detail-actions">
          <button type="button" className="field-primary" disabled={!freezeAvailable || busy || loading} onClick={async () => {
            if (await onSubmit({ type: 'freeze', day, expectedRevision: report.revision })) setFreezeReview(undefined);
          }}>{t('formalConfirmFreezeBtn')}</button>
          <button type="button" className="text-button" disabled={busy} onClick={() => setFreezeReview(undefined)}>{t('formalBackCheckBtn')}</button>
        </div>
      </> : <button type="button" className="secondary field-formal-freeze" disabled={!freezeAvailable || busy || loading}
        onClick={() => setFreezeReview(report.revision)}><LockKeyhole size={15} aria-hidden />{t('formalFreezeBtn')}</button>)}
    </>}
    {latest && <>
      <label className="field-formal-version">{t('formalVersionLabel')}
        <select value={selectedVersion ?? ''} disabled={busy} onChange={event => onSelectVersion(event.target.value || null)}>
          <option value="">{t('formalLatestVersionOpt', { version: latest.version })}</option>
          {report.versions.filter(item => item.id !== latest.id || item.id === selectedVersion).map(item =>
            <option key={item.id} value={item.id}>V{item.version} · {versionLabels[item.kind]} · {formalTime(item.createdAt)}</option>)}
        </select>
      </label>
      {loading ? <p className="field-ledger-caption" role="status">{t('formalLoadingVersion')}</p> : version && <div className="field-formal-version-meta">
        <strong>V{version.version} · {versionLabels[version.kind]}</strong>
        <small>{t('formalTimeJst', { author: version.createdByName, time: formalTime(version.createdAt) })}</small>
        {version.reason && <p className="field-ledger-note">{version.reason}</p>}
        {version.adjustments.length > 0 && <ul>{version.adjustments.map((entry, index) => <li key={`${entry.taskId}:${index}`}>
          <span>{entry.kind === 'transfer_out' ? t('formalAdjTransferOut') : entry.kind === 'transfer_in' ? t('formalAdjTransferIn') : t('formalAdjCorrection')}
            {entry.sourceDay && entry.targetDay && ` · ${entry.sourceDay} → ${entry.targetDay}`}
            {entry.previousBoothCode && entry.nextBoothCode && entry.previousBoothCode !== entry.nextBoothCode &&
              t('formalAdjBoothChange', { from: entry.previousBoothCode, to: entry.nextBoothCode })}</span>
          <strong>{signedFormalMoney(entry.deltaMinor)}</strong>
        </li>)}</ul>}
      </div>}
      {report.proposals.length > 0 && <PendingFormalProposals report={report} busy={busy || loading} onSubmit={onSubmit} />}
    </>}
    {feedback && <p className={feedback.error ? 'field-error' : 'field-notice'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
  </section>;
}

export function FrozenLedgerTaskActions({ line, day, versionId, proposals, transferDays, busy, onSubmit, submitError }: {
  line: ReconciliationLine;
  day: string | null;
  versionId: string;
  proposals: readonly FormalProposal[];
  transferDays: readonly string[];
  busy: boolean;
  onSubmit: Submit;
  submitError?: string;
}) {
  const { t } = useFieldDeepMessages();
  const [editing, setEditing] = useState<'correction' | 'transfer'>();
  const [quantity, setQuantity] = useState(String(line.quantity ?? ''));
  const [price, setPrice] = useState(String(line.unitPriceMinor ?? ''));
  const [cancelled, setCancelled] = useState(line.resultStatus === 'cancelled');
  const [markPartial, setMarkPartial] = useState(line.resultStatus === 'partial');
  const [reason, setReason] = useState('');
  const [targetDay, setTargetDay] = useState('');
  const [correctedBooth, setCorrectedBooth] = useState(line.boothCode);
  const [boothCode, setBoothCode] = useState('');
  const [error, setError] = useState('');
  if (!line.taskId) return null;
  const taskId = line.taskId;
  const canChangeLocation = !line.boothExpenseId && !line.unallocatedItemId;
  const pending = proposals.some(proposal => proposal.taskId === taskId && proposal.status === 'pending');
  const count = fieldInteger(quantity, 1_000_000);
  const unitPriceMinor = count === 0 || !price.trim() ? null : fieldInteger(price);
  const boothChanged = correctedBooth.trim() !== line.boothCode;
  const resultStatus = correctionResultStatus(line, count, markPartial);
  const changed = boothChanged || count !== line.quantity || (resultStatus !== undefined && resultStatus !== line.resultStatus) ||
    (count === 0 ? cancelled !== (line.resultStatus === 'cancelled') : unitPriceMinor !== line.unitPriceMinor);
  const amount = count === null || (count > 0 && unitPriceMinor === null) ? null : BigInt(count) * BigInt(unitPriceMinor ?? 0);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || pending || !editing) return;
    const description = reason.trim();
    if (!description) { setError(t('formalErrReasonRequired')); return; }
    const base = { taskId, day, baseVersionId: versionId, reason: description };
    setError('');
    let command: FormalCommand;
    if (editing === 'transfer') {
      if (!canChangeLocation || !transferDays.includes(targetDay)) { setError(t('formalErrTargetDayRequired')); return; }
      command = { ...base, type: 'propose_transfer', targetDay, ...(boothCode.trim() ? { boothCode: boothCode.trim() } : {}) };
    } else {
      if (!changed) { setError(t('formalErrNoChange')); return; }
      if (!correctedBooth.trim()) { setError(t('formalErrBoothCodeRequired')); return; }
      if (count === null || amount === null || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
        setError(t('formalErrInvalidQtyPrice'));
        return;
      }
      command = { ...base, type: 'propose', quantity: count, unitPriceMinor, cancelled: count === 0 && cancelled,
        ...(resultStatus && { resultStatus }),
        ...(boothChanged ? { boothCode: correctedBooth.trim() } : {}) };
    }
    if (await onSubmit(command)) {
      setReason('');
      setEditing(undefined);
    }
  }

  if (pending) return <small>{t('formalPendingProposalNotice')}</small>;
  if (!editing) return <div className="live-field-detail-actions">
    <button type="button" className="secondary" disabled={busy} onClick={() => setEditing('correction')}>{t('formalApplyCorrectionBtn')}</button>
    {canChangeLocation && transferDays.length > 0 && <button type="button" className="text-button" disabled={busy} onClick={() => setEditing('transfer')}>{t('formalApplyTransferBtn')}</button>}
  </div>;
  return <form className="live-field-form field-ledger-editor" onSubmit={submit}>
    {line.resultStatus === 'partial' && <span className="field-ledger-caption">{t('boothOutcomePartial')}</span>}
    {editing === 'correction' ? <>
      {canChangeLocation && <label>{t('formalCorrectedBoothLabel')}<input value={correctedBooth} maxLength={80} onChange={event => setCorrectedBooth(event.target.value)} disabled={busy} required /></label>}
      <div className="field-entry-grid">
        {!line.boothExpenseId && <label>{t('formalCorrectedQtyLabel')}<input inputMode="numeric" value={quantity} onChange={event => setQuantity(event.target.value)} disabled={busy} required /></label>}
        <label>{line.boothExpenseId ? t('formalCorrectedExpenseLabel') : line.boothPricing ? t('formalCorrectedSplitPriceLabel') : t('formalCorrectedUnitPriceLabel')}<input inputMode="numeric" value={price} onChange={event => setPrice(event.target.value)} disabled={busy || count === 0} required={count !== 0} /></label>
      </div>
      {resultStatus && <label className="live-field-inline"><input type="checkbox" checked={markPartial}
        onChange={event => setMarkPartial(event.target.checked)} disabled={busy} />{t('formalMarkPartialLabel')}</label>}
      {count === 0 && <label className="live-field-inline"><input type="checkbox" checked={cancelled}
        onChange={event => setCancelled(event.target.checked)} disabled={busy} />{t('formalMarkCancelledLabel')}</label>}
      {amount !== null && line.actualMinor !== null && <p className="field-ledger-caption">
        {t('formalDeltaPreview', { after: ledgerMoney(amount), delta: signedFormalMoney((amount - BigInt(line.actualMinor)).toString()) })}
      </p>}
    </> : <>
      <label>{t('formalTargetDayLabel')}<select value={targetDay} onChange={event => setTargetDay(event.target.value)} disabled={busy} required>
        <option value="">{t('formalSelectDayOpt')}</option>
        {transferDays.map(date => <option key={date} value={date}>{date}</option>)}
      </select></label>
      <label>{t('formalTargetBoothLabel')}<input value={boothCode} onChange={event => setBoothCode(event.target.value)}
        placeholder={t('formalTargetBoothPlaceholder')} maxLength={80} disabled={busy} /></label>
    </>}
    <label>{t('formalReasonLabel')}<textarea value={reason} onChange={event => setReason(event.target.value)} rows={2} maxLength={1000} disabled={busy} required /></label>
    {(error || submitError) && <p className="field-error" role="alert">{error || submitError}</p>}
    <div className="live-field-detail-actions">
      <button type="submit" className="field-primary" disabled={busy}>{busy ? t('formalSubmittingBtn') : t('formalSubmitProposalBtn')}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => { setEditing(undefined); setError(''); }}>{t('prodImgBackBtn')}</button>
    </div>
  </form>;
}
