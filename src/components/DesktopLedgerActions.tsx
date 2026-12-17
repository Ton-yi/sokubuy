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

/** Inline draft correction — same validation and stale-revision guard as the shared ReconciliationEditor. */
function DraftCorrectionForm({ line, base, busy, onCancel, onSave }: {
  line: ReconciliationLine;
  base: CommandBase;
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

  return <form className="live-field-form desktop-ledger-correction" onSubmit={submit} aria-label="提出补正">
    <div className="desktop-ledger-correction-grid">
      {!line.boothExpenseId && <label>实际数量<input inputMode="numeric" value={quantity} onChange={event => setQuantity(event.target.value)}
        disabled={busy || changed} required /></label>}
      <label>{line.boothExpenseId ? '摊位费用（日元）' : line.boothPricing ? '分摊单价（日元）' : '实际单价（日元）'}<input inputMode="numeric" placeholder="未知可留空" value={price}
        onChange={event => setPrice(event.target.value)} disabled={busy || changed} /></label>
    </div>
    {resultStatus && <label className="live-field-inline desktop-ledger-correction-check"><input type="checkbox" checked={markPartial}
      onChange={event => setMarkPartial(event.target.checked)} disabled={busy || changed} />标记为少货</label>}
    {count === 0 && <label className="live-field-inline desktop-ledger-correction-check"><input type="checkbox" checked={cancelled}
      onChange={event => setCancelled(event.target.checked)} disabled={busy || changed} />取消这项购买</label>}
    <label>补正说明<textarea value={note} onChange={event => setNote(event.target.value)} rows={2}
      maxLength={2000} disabled={busy || changed} /></label>
    {changed && <p className="field-notice" role="status">账目已更新。关闭编辑后重新核对最新记录。</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="desktop-ledger-correction-actions">
      <Button type="submit" variant="primary" size="sm" scene="crisp" loading={busy} disabled={busy || changed}>提交补正</Button>
      <Button type="button" variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onCancel}>关闭编辑</Button>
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
  const resolvedStatus = statusLabel ?? (frozen ? '正式账目' : ledgerStatus(line));
  const hasPager = Boolean((position && position.total > 0) || onPrevious || onNext);
  const unitSuffix = line.unitLabel ? ` ${line.unitLabel}` : '';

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
            <span className="desktop-ledger-booth-pill ui-mono">{line.boothCode || '未定位摊位'}</span>
            <BoothInfoLink url={line.boothInfoUrl} label={line.boothName ?? line.boothCode} />
          </div>
          <span className="desktop-ledger-status" data-status={resolvedStatus}>{resolvedStatus}</span>
        </div>
        <h3>{line.itemName.trim() || '纯摊位任务'}{line.resultStatus === 'partial' && !line.boothPricing?.pendingAllocation && <small> · 少货</small>}</h3>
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
      <section className="desktop-ledger-diff" aria-label="计划与实际对照">
        <div className="desktop-ledger-diff-cols">
          <div className="desktop-ledger-diff-col" data-side="plan">
            <span className="desktop-ledger-diff-label">计划</span>
            {line.boothExpenseId
              ? <span className="desktop-ledger-diff-sub">无实购商品的摊位费用</span>
              : <span className="desktop-ledger-diff-sub ui-num">
                原需 {line.quantityRequested}{unitSuffix}
                <br />参考单价 <span className="ui-mono">{ledgerMoney(line.referencePriceMinor)}</span>
              </span>}
            <strong className="desktop-ledger-diff-amount ui-mono">
              {ledgerMoney(line.boothExpenseId ? line.originalReceiptAmountMinor ?? null : line.plannedMinor)}
            </strong>
          </div>
          <span className="desktop-ledger-diff-arrow" aria-hidden="true"><ArrowRight size={14} /></span>
          <div className="desktop-ledger-diff-col" data-side="actual" data-empty={!line.boothExpenseId && !recorded || undefined}>
            <span className="desktop-ledger-diff-label">{line.boothExpenseId ? '核对金额' : line.boothPricing ? '本需求分摊' : '实际'}</span>
            {line.boothExpenseId
              ? <span className="desktop-ledger-diff-sub">按收据核对</span>
              : recorded && line.resultStatus && line.quantity !== null
                ? <span className="desktop-ledger-diff-sub ui-num">
                  {line.quantity}{unitSuffix} · {ledgerResultLabels[line.resultStatus]}
                  {line.quantity > 0 && (line.boothPricing
                    ? line.unitPriceMinor !== null && <><br />分摊单价 <span className="ui-mono">{ledgerMoney(line.unitPriceMinor)}</span></>
                    : <><br />单价 <span className="ui-mono">{ledgerMoney(line.unitPriceMinor)}</span></>)}
                </span>
                : <span className="desktop-ledger-diff-sub" data-pending={line.boothPricing?.pendingAllocation ? 'allocation' : 'record'}>
                  {line.boothPricing?.pendingAllocation ? '待分配' : '尚未记录'}
                </span>}
            <strong className="desktop-ledger-diff-amount ui-mono">{ledgerMoney(line.actualMinor)}</strong>
          </div>
        </div>
        <div className="desktop-ledger-diff-foot">
          <span>{deltaFromAmounts ? '实付差额' : '补正金额'}</span>
          <strong className="desktop-ledger-delta ui-mono" data-tone={deltaTone(delta)}>{formatSignedYenDelta(delta)}</strong>
        </div>
        {showOriginal && <p className="desktop-ledger-diff-original ui-num">
          原购买记录：{line.originalQuantity ?? '—'} · <span className="ui-mono">{ledgerMoney(line.originalActualMinor ?? null)}</span>
        </p>}
        {line.boothPricing && <dl className="desktop-ledger-receipt-facts">
          <FieldProductPriceFacts {...line.boothPricing} quantity={line.boothPricing.productQuantity}
            requestedQuantity={line.boothPricing.productRequestedQuantity} />
          <div><dt>{paidLabel(line.boothPricing.amountSource)}</dt>
            <dd className="ui-mono">{ledgerMoney(line.boothPricing.receiptAmountMinor)}</dd></div>
        </dl>}
      </section>

      <dl className="desktop-ledger-meta-strip">
        {memberNames && task && <div><dt>指派成员</dt><dd>{task.state.assigneeIds?.length
          ? task.state.assigneeIds.map(id => memberNames.get(id) ?? '成员').join('、') : '未指派'}</dd></div>}
        <div><dt>买手</dt><dd>{line.buyerName || '—'}</dd></div>
        <div><dt>录入人</dt><dd>{line.recorderName || '—'}</dd></div>
      </dl>

      {line.note && <p className="desktop-ledger-note">{line.note}</p>}
      {proposal && <div className="desktop-ledger-proposal">
        <strong>{proposal.actorName} 提出的补正</strong>
        <p className="ui-num">{!line.boothExpenseId && <>{proposal.quantity} · {ledgerResultLabels[proposal.resultStatus]}</>}
          {!line.boothExpenseId && proposal.quantity > 0 && <> · 单价 <span className="ui-mono">{ledgerMoney(proposal.unitPriceMinor)}</span></>}
          {!line.boothExpenseId && ' · '}金额 <span className="ui-mono">{ledgerMoney(proposal.amountMinor)}</span></p>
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
          <Pencil size={13} aria-hidden="true" />{proposal ? '修改补正' : '提出补正'}
        </Button>)}

      {hasFormalProposal && formal && onSubmit && line.taskId && <section className="field-formal" aria-label="当前任务的更正申请">
        <PendingFormalProposals report={formal} taskId={line.taskId} busy={busy} onSubmit={onSubmit} />
      </section>}
      {formalAction && !hasPendingFormalProposal && <FrozenLedgerTaskActions key={formalAction.versionId} {...formalAction} />}

      {canRecord && task && onRecord && (recording
        ? <div className="desktop-ledger-record">
          <p className="field-ledger-caption">本账号将记为购买人。</p>
          <FieldPurchaseEditor task={task.row} state={task.state} intent="detail" canEdit busy={busy}
            onSave={async command => { if (await onRecord(command)) setRecording(false); }} />
          <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={() => setRecording(false)}>返回</Button>
        </div>
        : <Button variant="primary" size="sm" scene="crisp" className="desktop-ledger-inline-action" disabled={busy}
          onClick={() => setRecording(true)}>补录购买</Button>)}
    </div>

    {(showConfirm || onOpenTask || hasPager) && <footer className="desktop-ledger-detail-footer">
      <div className="desktop-ledger-detail-footer-main">
        {showConfirm && draftSave && commandBase && <Button variant="primary" size="sm" scene="crisp" loading={busy} disabled={busy}
          onClick={() => void draftSave({ ...commandBase, type: 'confirm' })}>
          <Check size={14} aria-hidden="true" />{proposal ? '确认补正' : '确认记录'}
        </Button>}
        {onOpenTask && <Button variant="ghost" size="sm" scene="crisp" disabled={busy} onClick={onOpenTask}>
          <ExternalLink size={13} aria-hidden="true" />在任务管理查看
        </Button>}
      </div>
      {hasPager && <div className="desktop-ledger-detail-pager" role="group" aria-label="在条目之间切换">
        <Button variant="secondary" size="sm" scene="crisp" aria-label="上一项" disabled={busy || !onPrevious} onClick={onPrevious}>
          <ArrowLeft size={14} aria-hidden="true" /><span className="desktop-ledger-pager-text">上一项</span>
        </Button>
        <span className="desktop-ledger-position-pill ui-num" aria-live="polite" title={position && position.total > 0
          ? `第 ${position.current} 项，共 ${position.total} 项` : '当前项不在列表中'}>
          {position && position.total > 0 ? `${position.current} / ${position.total}` : '—'}
        </span>
        <Button variant="secondary" size="sm" scene="crisp" aria-label="下一项" disabled={busy || !onNext} onClick={onNext}>
          <span className="desktop-ledger-pager-text">下一项</span><ArrowRight size={14} aria-hidden="true" />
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
