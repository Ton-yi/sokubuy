import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, Download, Search } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fieldInteger } from './FieldPurchaseEditor.tsx';
import { operationId } from '../lib/id.ts';
import {
  exportReconciliation, ledgerMetrics, ledgerMoney, ledgerResultLabels, ledgerStatus, ledgerTotal,
  loadReconciliation, ReconciliationError, saveReconciliation,
  type LedgerMetric, type ReconciliationCommand, type ReconciliationLine, type ReconciliationReport,
} from '../lib/field-reconciliation.ts';
import './field-settlement.css';

const boothKey = (line: ReconciliationLine) => JSON.stringify([line.eventDay, line.venueName, line.hallName, line.boothCode]);
const boothLocation = (line: ReconciliationLine) => [
  line.dayNumber ? '第 ' + line.dayNumber + ' 天' : null, line.eventDay, line.venueName, line.hallName,
].filter(Boolean).join(' · ') || '未定位活动日或场馆';

function LedgerTask({ line, focused, busy, feedback, onSave, onEdit }: {
  line: ReconciliationLine;
  focused: boolean;
  busy: boolean;
  feedback: { error?: string; notice?: string } | undefined;
  onSave: (command: ReconciliationCommand) => Promise<boolean>;
  onEdit?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const target = useRef<HTMLElement>(null);
  const proposal = line.proposal;
  const commandBase = line.taskId && line.purchaseId
    ? { taskId: line.taskId, purchaseId: line.purchaseId, reviewRevision: line.reviewRevision } : null;

  useEffect(() => {
    if (focused) target.current?.scrollIntoView({ block: 'nearest' });
  }, [focused]);

  return <article ref={target} className="field-ledger-task" data-focused={focused || undefined}>
    <div className="field-ledger-task-title">
      <div><strong>{line.itemName}</strong>{line.customerName && <small>{line.customerName}</small>}</div>
      <span>{ledgerStatus(line)}</span>
    </div>
    <dl className="field-ledger-details">
      <div><dt>计划</dt><dd>{line.quantityRequested} {line.unitLabel} · 单价 {ledgerMoney(line.referencePriceMinor)}
        <br />金额 {ledgerMoney(line.plannedMinor)}</dd></div>
      <div><dt>实际</dt><dd>{line.resultStatus && line.quantity !== null
        ? <>{line.quantity} {line.unitLabel} · {ledgerResultLabels[line.resultStatus]}
          {line.quantity > 0 && ' · 单价 ' + ledgerMoney(line.unitPriceMinor)}
          <br />金额 {ledgerMoney(line.actualMinor)}</>
        : '尚未记录'}</dd></div>
      <div><dt>补正金额</dt><dd>{ledgerMoney(line.correctionMinor)}</dd></div>
      <div><dt>购买人</dt><dd>{line.buyerName || '—'}</dd></div>
      <div><dt>录入人</dt><dd>{line.recorderName || '—'}</dd></div>
    </dl>
    {line.note && <p className="field-ledger-note">{line.note}</p>}
    {proposal && <div className="field-ledger-proposal">
      <strong>{proposal.actorName} 提出的补正</strong>
      <p>{proposal.quantity} {line.unitLabel} · {ledgerResultLabels[proposal.resultStatus]}
        {proposal.quantity > 0 && ' · 单价 ' + ledgerMoney(proposal.unitPriceMinor)} · 金额 {ledgerMoney(proposal.amountMinor)}</p>
      {proposal.note && <p className="field-ledger-note">{proposal.note}</p>}
    </div>}
    {feedback?.error && <p className="field-error" role="alert">{feedback.error}</p>}
    {feedback?.notice && <p className="field-notice" role="status">{feedback.notice}</p>}
    {onEdit && <button type="button" className="text-button" disabled={busy} onClick={onEdit}>编辑摊位号与需求图</button>}
    {commandBase && (editing ? <ReconciliationEditor line={line} base={commandBase} busy={busy}
      onCancel={() => setEditing(false)} onSave={async command => { if (await onSave(command)) setEditing(false); }} />
      : <div className="live-field-detail-actions">
        {(!line.recorderId || proposal) && <button type="button" className="field-primary" disabled={busy}
          onClick={() => void onSave({ ...commandBase, type: 'confirm' })}>{proposal ? '确认补正' : '确认记录'}</button>}
        <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(true)}>
          {proposal ? '修改补正' : '提出补正'}
        </button>
      </div>)}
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
  const [error, setError] = useState('');
  const changed = original.purchaseId !== base.purchaseId || original.reviewRevision !== base.reviewRevision;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || changed) return;
    const count = fieldInteger(quantity, 1_000_000);
    const unitPriceMinor = price.trim() ? fieldInteger(price) : null;
    if (count === null || (price.trim() && unitPriceMinor === null)
      || (unitPriceMinor !== null && !Number.isSafeInteger(count * unitPriceMinor))) {
      setError('请填写有效的实际数量和日元单价。价格未知时可以留空。');
      return;
    }
    setError('');
    void onSave({ ...original, type: 'propose', quantity: count, unitPriceMinor, note, cancelled });
  }

  return <form className="live-field-form field-ledger-editor" onSubmit={submit}>
    <div className="field-entry-grid">
      <label>实际数量<input inputMode="numeric" value={quantity} onChange={event => setQuantity(event.target.value)}
        disabled={busy || changed} required /></label>
      <label>实际单价（日元）<input inputMode="numeric" placeholder="未知可留空" value={price}
        onChange={event => setPrice(event.target.value)} disabled={busy || changed} /></label>
    </div>
    {fieldInteger(quantity) === 0 && <label className="live-field-inline"><input type="checkbox" checked={cancelled}
      onChange={event => setCancelled(event.target.checked)} disabled={busy || changed} />取消这项购买</label>}
    <label>补正说明<textarea value={note} onChange={event => setNote(event.target.value)} rows={2}
      maxLength={2000} disabled={busy || changed} /></label>
    {changed && <p className="field-notice" role="status">账目已更新。关闭编辑后重新核对最新记录。</p>}
    {error && <p className="field-error" role="alert">{error}</p>}
    <div className="live-field-detail-actions">
      <button type="submit" className="field-primary" disabled={busy || changed}>{busy ? '正在保存…' : '提交补正'}</button>
      <button type="button" className="secondary" onClick={onCancel} disabled={busy}>关闭编辑</button>
    </div>
  </form>;
}

export default function FieldSettlementReview(props: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  eventDay?: string | null;
  revision?: string;
  focusTaskId?: string | null;
  onEditTask?: (id: string) => void;
  onEditBooth?: (ids: string[]) => void;
}) {
  const { client, userId, teamId, eventId, eventDay = null, revision, focusTaskId, onEditTask, onEditBooth } = props;
  return <LedgerReview key={JSON.stringify([userId, teamId, eventId, eventDay, focusTaskId])}
    {...{ client, userId, teamId, eventId, eventDay, revision, focusTaskId, onEditTask, onEditBooth }} />;
}

function LedgerReview({ client, userId, teamId, eventId, eventDay, revision, focusTaskId, onEditTask, onEditBooth }: {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  eventDay: string | null;
  revision?: string;
  focusTaskId?: string | null;
  onEditTask?: (id: string) => void;
  onEditBooth?: (ids: string[]) => void;
}) {
  const [report, setReport] = useState<ReconciliationReport>();
  const [readError, setReadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [metric, setMetric] = useState<LedgerMetric>('actualMinor');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>();
  const [feedback, setFeedback] = useState<{ taskId: string; error?: string; notice?: string; revision?: string }>();
  const [saving, setSaving] = useState(false);
  const write = useRef<AbortController | undefined>(undefined);
  const retry = useRef<{ payload: string; id: string } | undefined>(undefined);
  const expectedWrite = feedback?.revision;
  const busy = saving || Boolean(expectedWrite && (!report || BigInt(report.revision) < BigInt(expectedWrite)));

  useEffect(() => () => write.current?.abort(), [client, userId, teamId, eventId]);

  useEffect(() => {
    const request = new AbortController();
    setReadError('');
    void loadReconciliation({ client, userId, teamId, eventId }, eventDay, request.signal).then(next => {
      if (!request.signal.aborted) setReport(previous => !previous || BigInt(next.revision) >= BigInt(previous.revision) ? next : previous);
    }).catch(cause => {
      if (!request.signal.aborted) {
        if (cause instanceof ReconciliationError && cause.reload) setReport(undefined);
        setReadError(cause instanceof Error ? cause.message : '账目暂时无法读取。');
      }
    });
    return () => request.abort();
  }, [client, userId, teamId, eventId, eventDay, revision, attempt]);

  const groups = useMemo(() => {
    const booths = new Map<string, ReconciliationLine[]>();
    const search = query.trim().toLowerCase();
    for (const line of report?.lines ?? []) {
      const key = boothKey(line);
      const rows = booths.get(key) ?? [];
      rows.push(line);
      booths.set(key, rows);
    }
    return [...booths].filter(([, lines]) => (!search || lines.some(line =>
      [line.boothCode, line.itemName, line.venueName, line.hallName, line.customerName, line.buyerName, line.recorderName]
        .some(text => text?.toLowerCase().includes(search))))
      && (metric !== 'correctionMinor' || lines.some(line => line.correctionMinor !== null && BigInt(line.correctionMinor) !== 0n)));
  }, [report, query, metric]);
  const focusedLine = focusTaskId ? report?.lines.find(line => line.taskId === focusTaskId) : undefined;
  const activeBooth = expanded === undefined && focusedLine ? boothKey(focusedLine) : expanded;
  const incomplete = report?.lines.filter(line => line.purchaseId && (!line.recorderId || line.proposal)).length ?? 0;

  async function save(command: ReconciliationCommand) {
    if (write.current || busy || readError) return false;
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

  return <div className="live-field-form field-ledger">
    {readError && <div className="field-ledger-toolbar">
      <p className="field-error" role="alert">{readError}</p>
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>重试读取</button>
    </div>}
    {!report && !readError && <p role="status">正在读取结算明细…</p>}
    {report && <>
      <div className="field-ledger-metrics" aria-label="按金额查看摊位">
        {ledgerMetrics.map(([key, label]) => {
          const summary = ledgerTotal(report.lines, key);
          return <button type="button" key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}>
            <span>{label}</span><strong>{ledgerMoney(summary.amount)}</strong>
            {summary.unknown > 0 && <small>{summary.unknown} 项金额待定</small>}
          </button>;
        })}
      </div>
      <p className="field-ledger-caption">计划金额按需求数量乘以参考单价计算。补正金额为实际金额与计划金额之差。</p>
      <div className="field-ledger-toolbar">
        <span>{report.lines.length} 项{incomplete > 0 && ' · ' + incomplete + ' 项待核对'}</span>
        <button type="button" className="secondary" disabled={!report.lines.length || busy || !!readError}
          onClick={() => exportReconciliation(report, eventId, eventDay)}><Download size={16} aria-hidden />导出账目 CSV</button>
      </div>
      {report.lines.length > 0 && <label className="field-search"><Search size={17} aria-hidden />
        <input aria-label="搜索账目" placeholder="搜索摊位、商品或成员" value={query} onChange={event => setQuery(event.target.value)} />
      </label>}
      {focusTaskId && !focusedLine && <p className="field-notice" role="status">这项任务不在当前账目范围内。</p>}
      {!groups.length && <p className="field-shared-empty">{query.trim() ? '没有符合条件的账目。' :
        metric === 'correctionMinor' && report.lines.length ? '目前没有已知金额有差异的摊位。' : '还没有可查看的任务。'}</p>}
      {groups.map(([key, lines]) => {
        const group = ledgerTotal(lines, metric);
        const first = lines[0];
        const opened = key === activeBooth;
        const buyers = new Map(lines.flatMap(line => line.buyerId && line.buyerName ? [[line.buyerId, line.buyerName]] : []));
        const taskIds = lines.flatMap(line => line.taskId ?? []);
        return <section className="field-ledger-booth" key={key} aria-label={first.boothCode}>
          <button type="button" className="field-ledger-booth-trigger" aria-expanded={opened} onClick={() => setExpanded(opened ? null : key)}>
            <span><strong>{first.boothCode}</strong><small>{boothLocation(first)}</small></span>
            <span><strong>{ledgerMoney(group.amount)}</strong><small>{group.unknown > 0 && group.unknown + ' 项待定'}</small></span>
            <ChevronDown size={18} aria-hidden />
          </button>
          {opened && <div className="field-ledger-booth-body">
            {buyers.size > 1 && <p className="field-ledger-caption">购买人 · {[...buyers.values()].join('、')}</p>}
            {onEditBooth && taskIds.length > 0 && <button type="button" className="secondary" disabled={busy || !!readError}
              onClick={() => onEditBooth(taskIds)}>移动或删除这个摊位</button>}
            {lines.map(line => <LedgerTask key={line.requestId} line={line} focused={line.taskId === focusTaskId} busy={busy || !!readError}
              feedback={feedback && feedback.taskId === line.taskId ? feedback : undefined} onSave={save}
              onEdit={onEditTask && line.taskId ? () => onEditTask(line.taskId!) : undefined} />)}
          </div>}
        </section>;
      })}
    </>}
  </div>;
}
