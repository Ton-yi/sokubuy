import { useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, CircleCheck, Clock3, LockKeyhole } from 'lucide-react';
import { correctionResultStatus, ledgerBoothLabel, ledgerMoney, ledgerResultLabels, type ReconciliationLine } from '../lib/field-reconciliation.ts';
import {
  formalDayLabel, formalTime, formalVersionLabels, signedFormalMoney,
  type FormalCommand, type FormalDay, type FormalProposal, type FormalReport,
} from '../lib/field-formal-settlement.ts';
import { fieldInteger } from './FieldPurchaseEditor.tsx';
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

function blockers(day: FormalDay) {
  return [
    [day.blockers.unrecorded, '待记录'],
    [day.blockers.unpriced, '待补价'],
    [day.blockers.unconfirmed, '待确认'],
  ] as const;
}

function DaySummary({ report, onOpenDay }: { report: FormalReport; onOpenDay: FormalPanelProps['onOpenDay'] }) {
  const settled = report.days.flatMap(day => day.latestVersion ? [day.latestVersion] : []);
  const total = settled.reduce((sum, version) => sum + BigInt(version.actualMinor), 0n);
  const planned = settled.reduce((sum, version) => sum + BigInt(version.plannedMinor ?? '0'), 0n);
  const hasUnknownPlan = settled.some(version => version.plannedMinor === null);
  const correction = settled.reduce((sum, version) => sum + BigInt(version.correctionMinor ?? '0'), 0n);
  return <section className="field-formal" aria-label="正式结算汇总">
    <div className="field-formal-title"><h3>正式结算汇总</h3><span>{report.legacyFinalized ? '已整场结算' : `${settled.length} / ${report.days.length} 日已结算`}</span></div>
    {report.legacyFinalized && <p className="field-ledger-caption">该活动已按整场冻结，以下可查看各日对照明细。</p>}
    {settled.length > 0 && <dl className="field-formal-totals">
      <div><dt>原计划金额</dt><dd>{hasUnknownPlan ? '部分待定' : ledgerMoney(planned)}</dd></div>
      <div><dt>补正金额</dt><dd>{hasUnknownPlan ? '部分待定' : ledgerMoney(correction)}</dd></div>
      <div><dt>实际金额</dt><dd>{ledgerMoney(total)}</dd></div>
    </dl>}
    <ul className="field-formal-days">
      {report.days.map(day => <li key={day.day ?? 'undated'}><button type="button" onClick={() => onOpenDay(day.day)}>
        <span><strong>{formalDayLabel(day.day, day.dayNumber)}</strong><small>{day.latestVersion
          ? `正式账目 V${day.latestVersion.version}`
          : report.legacyFinalized ? '查看对照明细'
            : blockers(day).filter(([count]) => count).map(([count, label]) => `${label} ${count}`).join(' · ') || '待结算'}</small></span>
        {day.latestVersion && <span>{ledgerMoney(day.latestVersion.actualMinor)}</span>}
        <ChevronRight size={16} aria-hidden />
      </button></li>)}
    </ul>
    {!report.days.length && <p className="field-ledger-caption">当前范围暂无可查看的活动日。</p>}
  </section>;
}

export function PendingFormalProposals({ report, busy, onSubmit, taskId }: Pick<FormalPanelProps, 'report' | 'busy' | 'onSubmit'> & {
  taskId?: string;
}) {
  const [confirming, setConfirming] = useState<{ id: string; type: 'approve' | 'reject' }>();
  const items = new Map(report.version?.lines.map(line => [line.taskId, line]) ?? []);
  const proposals = taskId ? report.proposals.filter(proposal => proposal.taskId === taskId) : report.proposals;
  if (proposals.length === 0) return null;
  return <div className="field-formal-proposals">
    <h4>更正申请</h4>
    {proposals.map(proposal => {
      const item = items.get(proposal.taskId);
      const review = confirming?.id === proposal.id ? confirming : undefined;
      return <article key={proposal.id}>
        <div className="field-formal-proposal-heading">
          <strong className="field-ledger-circle-name">{item ? `${ledgerBoothLabel(item)} · ${item.itemName.trim() || '纯摊位任务'}`
            : proposal.kind === 'transfer' ? '跨日移账' : '账目更正'}</strong>
          <span>{proposal.status === 'stale' ? '版本已更新' : '待处理'}</span>
        </div>
        <p>{proposal.createdByName} · {formalTime(proposal.createdAt)}</p>
        <p className="field-ledger-note">{proposal.reason}</p>
        {proposal.previousBoothCode && proposal.nextBoothCode && proposal.previousBoothCode !== proposal.nextBoothCode &&
          <p>摊位 {proposal.previousBoothCode} → {proposal.nextBoothCode}</p>}
        {proposal.kind === 'transfer' ? <p>{proposal.targetDay ? `移至 ${formalDayLabel(proposal.targetDay)} · ` : ''}转出 {ledgerMoney(proposal.previousActualMinor)}</p>
          : <p>{ledgerMoney(proposal.previousActualMinor)} → {ledgerMoney(proposal.nextActualMinor)} · {signedFormalMoney(proposal.deltaMinor)}
            {!item?.boothExpenseId && proposal.resultStatus && ` · ${ledgerResultLabels[proposal.resultStatus]}`}</p>}
        {report.canManage && <div className="live-field-detail-actions">
          {review ? <>
            <p role="status">{review.type === 'approve' ? '批准后会生成新的正式账目版本。' : '确认驳回这项申请？'}</p>
            <button type="button" className={review.type === 'approve' ? 'field-primary' : 'secondary'} disabled={busy} onClick={async () => {
              if (await onSubmit({ type: review.type, proposalId: proposal.id })) setConfirming(undefined);
            }}>{review.type === 'approve' ? '确认批准' : '确认驳回'}</button>
            <button type="button" className="text-button" disabled={busy} onClick={() => setConfirming(undefined)}>返回</button>
          </> : <>
            {proposal.status === 'pending' && <button type="button" className="secondary" disabled={busy}
              onClick={() => setConfirming({ id: proposal.id, type: 'approve' })}>审核并批准</button>}
            <button type="button" className="text-button" disabled={busy}
              onClick={() => setConfirming({ id: proposal.id, type: 'reject' })}>驳回</button>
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
  const [freezeReview, setFreezeReview] = useState<string>();
  if (summarizing) return <DaySummary report={report} onOpenDay={onOpenDay} />;
  const activeDay = report.days.find(item => item.day === day);
  if (!activeDay) return null;
  const latest = activeDay.latestVersion;
  const version = report.version;
  const ready = blockers(activeDay).every(([count]) => count === 0);
  const freezeAvailable = canFreeze && ready && !latest;
  const confirmFreeze = freezeReview === report.revision;
  return <section className="field-formal" aria-label="正式结算">
    {onBackToSummary && <button type="button" className="text-button field-formal-back" onClick={onBackToSummary}>
      <ArrowLeft size={16} aria-hidden />返回结算汇总
    </button>}
    <div className="field-formal-title">
      <h3>{formalDayLabel(day, activeDay.dayNumber)} · 正式结算</h3>
      <span>{latest || report.legacyFinalized ? <><LockKeyhole size={14} aria-hidden />{latest ? '已冻结' : '已整场结算'}</>
        : ready && canFreeze ? '可结算' : '待结算'}</span>
    </div>
    {!latest && report.legacyFinalized && <p className="field-ledger-caption">这份账目已按整场冻结，可查看对照明细。</p>}
    {!latest && !report.legacyFinalized && <>
      <div className="field-formal-checks" aria-label="结算检查">
        {blockers(activeDay).map(([count, label]) => <span key={label} data-ready={count === 0}>
          {count === 0 ? <CircleCheck size={14} aria-hidden /> : <Clock3 size={14} aria-hidden />}
          {label} {count}
        </span>)}
      </div>
      {report.canManage && (confirmFreeze ? <>
        <p className="field-ledger-caption">将为这一天生成正式账目 V1。之后的账目更正通过新版本生效。</p>
        <div className="live-field-detail-actions">
          <button type="button" className="field-primary" disabled={!freezeAvailable || busy || loading} onClick={async () => {
            if (await onSubmit({ type: 'freeze', day, expectedRevision: report.revision })) setFreezeReview(undefined);
          }}>确认冻结</button>
          <button type="button" className="text-button" disabled={busy} onClick={() => setFreezeReview(undefined)}>返回核对</button>
        </div>
      </> : <button type="button" className="secondary field-formal-freeze" disabled={!freezeAvailable || busy || loading}
        onClick={() => setFreezeReview(report.revision)}><LockKeyhole size={15} aria-hidden />结算并冻结</button>)}
    </>}
    {latest && <>
      <label className="field-formal-version">账目版本
        <select value={selectedVersion ?? ''} disabled={busy} onChange={event => onSelectVersion(event.target.value || null)}>
          <option value="">最新 · V{latest.version}</option>
          {report.versions.filter(item => item.id !== latest.id || item.id === selectedVersion).map(item =>
            <option key={item.id} value={item.id}>V{item.version} · {formalVersionLabels[item.kind]} · {formalTime(item.createdAt)}</option>)}
        </select>
      </label>
      {loading ? <p className="field-ledger-caption" role="status">正在读取正式版本…</p> : version && <div className="field-formal-version-meta">
        <strong>V{version.version} · {formalVersionLabels[version.kind]}</strong>
        <small>{version.createdByName} · {formalTime(version.createdAt)}（日本时间）</small>
        {version.reason && <p className="field-ledger-note">{version.reason}</p>}
        {version.adjustments.length > 0 && <ul>{version.adjustments.map((entry, index) => <li key={`${entry.taskId}:${index}`}>
          <span>{entry.kind === 'transfer_out' ? '移出' : entry.kind === 'transfer_in' ? '移入' : '更正'}
            {entry.sourceDay && entry.targetDay && ` · ${entry.sourceDay} → ${entry.targetDay}`}
            {entry.previousBoothCode && entry.nextBoothCode && entry.previousBoothCode !== entry.nextBoothCode &&
              ` · 摊位 ${entry.previousBoothCode} → ${entry.nextBoothCode}`}</span>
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
    if (!description) { setError('请填写更正原因。'); return; }
    const base = { taskId, day, baseVersionId: versionId, reason: description };
    setError('');
    let command: FormalCommand;
    if (editing === 'transfer') {
      if (!canChangeLocation || !transferDays.includes(targetDay)) { setError('请选择目标活动日。'); return; }
      command = { ...base, type: 'propose_transfer', targetDay, ...(boothCode.trim() ? { boothCode: boothCode.trim() } : {}) };
    } else {
      if (!changed) { setError('请修改摊位号、实际数量、单价或购买结果。'); return; }
      if (!correctedBooth.trim()) { setError('请填写摊位号。'); return; }
      if (count === null || amount === null || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
        setError('请填写有效的数量与单价。');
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

  if (pending) return <small>这项任务已有待处理的更正申请。</small>;
  if (!editing) return <div className="live-field-detail-actions">
    <button type="button" className="secondary" disabled={busy} onClick={() => setEditing('correction')}>申请结算后更正</button>
    {canChangeLocation && transferDays.length > 0 && <button type="button" className="text-button" disabled={busy} onClick={() => setEditing('transfer')}>申请移至另一天</button>}
  </div>;
  return <form className="live-field-form field-ledger-editor" onSubmit={submit}>
    {line.resultStatus === 'partial' && <span className="field-ledger-caption">少货</span>}
    {editing === 'correction' ? <>
      {canChangeLocation && <label>更正后摊位号<input value={correctedBooth} maxLength={80} onChange={event => setCorrectedBooth(event.target.value)} disabled={busy} required /></label>}
      <div className="field-entry-grid">
        {!line.boothExpenseId && <label>更正后实际数量<input inputMode="numeric" value={quantity} onChange={event => setQuantity(event.target.value)} disabled={busy} required /></label>}
        <label>{line.boothExpenseId ? '更正后摊位费用（日元）' : line.boothPricing ? '更正后分摊单价（日元）' : '更正后实际单价（日元）'}<input inputMode="numeric" value={price} onChange={event => setPrice(event.target.value)} disabled={busy || count === 0} required={count !== 0} /></label>
      </div>
      {resultStatus && <label className="live-field-inline"><input type="checkbox" checked={markPartial}
        onChange={event => setMarkPartial(event.target.checked)} disabled={busy} />标记为少货</label>}
      {count === 0 && <label className="live-field-inline"><input type="checkbox" checked={cancelled}
        onChange={event => setCancelled(event.target.checked)} disabled={busy} />将结果记为取消</label>}
      {amount !== null && line.actualMinor !== null && <p className="field-ledger-caption">
        调整后 {ledgerMoney(amount)} · 本次调整 {signedFormalMoney((amount - BigInt(line.actualMinor)).toString())}
      </p>}
    </> : <>
      <label>目标活动日<select value={targetDay} onChange={event => setTargetDay(event.target.value)} disabled={busy} required>
        <option value="">选择日期</option>
        {transferDays.map(date => <option key={date} value={date}>{date}</option>)}
      </select></label>
      <label>目标摊位号<input value={boothCode} onChange={event => setBoothCode(event.target.value)}
        placeholder="留空沿用当前摊位号" maxLength={80} disabled={busy} /></label>
    </>}
    <label>原因<textarea value={reason} onChange={event => setReason(event.target.value)} rows={2} maxLength={1000} disabled={busy} required /></label>
    {(error || submitError) && <p className="field-error" role="alert">{error || submitError}</p>}
    <div className="live-field-detail-actions">
      <button type="submit" className="field-primary" disabled={busy}>{busy ? '正在提交…' : '提交申请'}</button>
      <button type="button" className="secondary" disabled={busy} onClick={() => { setEditing(undefined); setError(''); }}>返回</button>
    </div>
  </form>;
}
