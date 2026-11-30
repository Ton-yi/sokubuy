import { useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, Camera, Clock3, Download, ExternalLink, User } from 'lucide-react';
import {
  exportReconciliation, ledgerMoney, ledgerStatus, type ReconciliationCommand, type ReconciliationLine, type ReconciliationReport,
} from '../lib/field-reconciliation.ts';
import { formalTime, type FormalCommand, type FormalReport } from '../lib/field-formal-settlement.ts';
import type { FieldOperation } from '../lib/field-operations.ts';
import type { ManagedTask, TaskManagementScope } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import FieldFormalSettlement, { PendingFormalProposals } from './FieldFormalSettlement.tsx';
import FieldPhotoGallery from './FieldPhotoGallery.tsx';
import FieldPurchaseEditor, { fieldInteger } from './FieldPurchaseEditor.tsx';
import { BoothInfoLink, LedgerTask } from './FieldSettlementReview.tsx';
import './desktop-ledger-actions.css';

type SaveDraft = (command: ReconciliationCommand) => Promise<boolean>;
type SubmitFormal = (command: FormalCommand) => Promise<boolean>;
type RecordPurchase = (command: Extract<FieldOperation, { type: 'record' }>) => Promise<boolean>;

function QuickUnitPrice({ line, busy, onSave }: { line: ReconciliationLine; busy: boolean; onSave: SaveDraft }) {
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
      setError('请填写有效的日元单价。');
      return;
    }
    setError('');
    void onSave({ type: 'propose', taskId: line.taskId, purchaseId: line.purchaseId,
      reviewRevision: line.reviewRevision, quantity, unitPriceMinor: unitPrice, note: actual.note ?? '', cancelled: false });
  }

  return <form className="live-field-form desktop-ledger-price" onSubmit={submit}>
    <label>{line.boothExpenseId ? '摊位费用（日元）' : line.boothPricing ? '分摊单价（日元）' : '实际单价（日元）'}<input value={price} onChange={event => setPrice(event.target.value)}
      inputMode="numeric" placeholder="输入收据上的单价" disabled={busy} required /></label>
    <p className="field-ledger-caption ui-mono">实付金额 {ledgerMoney(total)} · 保存后进入待确认补正</p>
    {error && <p className="field-error" role="alert">{error}</p>}
    <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy} disabled={busy}>保存单价</Button>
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
  position, task, onRecord, quickPrice, statusLabel, scope,
}: LineDetailProps) {
  const [recording, setRecording] = useState(false);
  const [showPhotos, setShowPhotos] = useState(false);
  const draftSave = draftWritable && !frozen ? onSave : undefined;
  const actual = line.proposal ?? line;
  const showQuickPrice = Boolean(quickPrice && draftSave && line.purchaseId && line.taskId &&
    actual.quantity !== null && actual.quantity > 0 && (line.proposal ? line.proposal.amountMinor : line.actualMinor) === null);
  const latest = formal?.days.find(item => item.day === day)?.latestVersion;
  const version = formal?.version;
  const formalAction = frozen && onSubmit && formal && version && latest?.id === version.id && line.taskId
    ? { line, day, versionId: version.id, proposals: formal.proposals, transferDays, busy, onSubmit, submitError: feedback?.error }
    : undefined;
  const hasFormalProposal = Boolean(formalAction && formal?.proposals.some(proposal => proposal.taskId === line.taskId));
  const hasPendingFormalProposal = Boolean(formalAction && formal?.proposals.some(proposal =>
    proposal.taskId === line.taskId && proposal.status === 'pending'));
  const canRecord = draftWritable && !frozen && !line.purchaseId && !line.boothPricing?.pendingAllocation && task && task.row.taskId === line.taskId &&
    !task.state.purchase && !task.state.settlementFrozen && onRecord;
  const location = [line.eventDay, line.venueName, line.hallName].filter(Boolean).join(' · ');
  const purchaseTime = line.boughtAt && Number.isFinite(Date.parse(line.boughtAt)) ? formalTime(line.boughtAt) : null;
  const customerName = line.customerName?.trim() || null;
  const resolvedStatus = statusLabel ?? (frozen ? '正式账目' : ledgerStatus(line));
  const hasPager = Boolean((position && position.total > 0) || onPrevious || onNext);

  return <div className="desktop-ledger-actions">
    <header className="desktop-ledger-detail-header">
      <div className="desktop-ledger-detail-title">
        <div className="desktop-ledger-detail-top">
          <div className="desktop-ledger-detail-top-left">
            <span className="desktop-ledger-booth-pill ui-mono">{line.boothCode || '未定位摊位'}</span>
            <BoothInfoLink url={line.boothInfoUrl} label={line.boothName ?? line.boothCode} />
          </div>
          <div className="desktop-ledger-detail-top-right">
            {position && position.total > 0 && <span className="desktop-ledger-position-pill ui-num" aria-label="当前位置">
              {position.current} / {position.total}
            </span>}
            <span className="desktop-ledger-status" data-status={resolvedStatus}>{resolvedStatus}</span>
          </div>
        </div>
        <h3>{line.itemName}</h3>
        <div className="desktop-ledger-detail-chips">
          {line.boothName && <span className="desktop-ledger-circle-chip">{line.boothName}</span>}
          <span className={'desktop-ledger-customer-chip' + (customerName ? '' : ' is-empty')}>
            <User size={12} aria-hidden="true" />
            <span>{customerName ?? '未指定客户'}</span>
          </span>
        </div>
        {location && <p className="desktop-ledger-detail-location ui-num">{location}</p>}
      </div>
    </header>
    <div className="desktop-ledger-detail-body">
      <LedgerTask line={line} focused={false} frozen={frozen} busy={busy} feedback={feedback}
        onSave={draftSave} formalAction={hasPendingFormalProposal ? undefined : formalAction}
        hideTitle hideDraftCorrection={showQuickPrice} requirePricedConfirmation />
      {hasFormalProposal && formal && onSubmit && line.taskId && <section className="field-formal" aria-label="当前任务的更正申请">
        <PendingFormalProposals report={formal} taskId={line.taskId} busy={busy} onSubmit={onSubmit} />
      </section>}
      {purchaseTime && <p className="desktop-ledger-timestamp ui-num">
        <Clock3 size={13} aria-hidden="true" />
        <span>购买时间 {purchaseTime}（日本时间）</span>
      </p>}
      {scope && line.taskId && !line.boothExpenseId && !line.unallocatedItemId && <details className="desktop-ledger-evidence" onToggle={event => setShowPhotos(event.currentTarget.open)}>
        <summary><Camera size={13} aria-hidden="true" /><span>查看现场实拍</span></summary>
        {showPhotos && <FieldPhotoGallery {...scope} taskId={line.taskId} />}
      </details>}
      {showQuickPrice && draftSave && <QuickUnitPrice key={line.reviewRevision ?? line.purchaseId} line={line} busy={busy} onSave={draftSave} />}
      {canRecord && task && onRecord && (recording
        ? <div className="desktop-ledger-record">
          <p className="field-ledger-caption">本账号将记为购买人。</p>
          <FieldPurchaseEditor task={task.row} state={task.state} intent="detail" canEdit busy={busy}
            onSave={async command => { if (await onRecord(command)) setRecording(false); }} />
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setRecording(false)}>返回</Button>
        </div>
        : <Button variant="primary" size="sm" scene="crisp" disabled={busy} onClick={() => setRecording(true)}>补录购买</Button>)}
    </div>
    {(onOpenTask || hasPager) && <div className="live-field-detail-actions desktop-ledger-detail-links">
      {onOpenTask && <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onOpenTask}>
        <ExternalLink size={13} aria-hidden="true" />在任务管理查看
      </Button>}
      {hasPager && <div className="desktop-ledger-detail-pager" role="group" aria-label="在条目之间切换">
        <Button variant="secondary" size="sm" scene="crisp" disabled={busy || !onPrevious} onClick={onPrevious}>
          <ArrowLeft size={14} aria-hidden="true" /><span>上一项</span>
        </Button>
        <Button variant="secondary" size="sm" scene="crisp" disabled={busy || !onNext} onClick={onNext}>
          <span>下一项</span><ArrowRight size={14} aria-hidden="true" />
        </Button>
      </div>}
    </div>}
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
      {frozen ? `导出 V${frozen.version} CSV` : '导出对照草稿 CSV'}
    </Button>}
  </div>;
}
