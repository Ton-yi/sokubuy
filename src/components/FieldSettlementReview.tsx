import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowLeft, Building2, ChevronDown, Download, ExternalLink, RotateCcw, Search, User } from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { normalizeBoothInfoUrl, openBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import { COMPARISON_ALL, DEFAULT_COMPARISON_FILTERS, comparisonDiffLabels, isComparisonFiltersClean, normalizeComparisonKeys,
  type ComparisonDiffFilter, type ComparisonFilters } from '../lib/comparison-filters.ts';
import { fieldInteger } from './FieldPurchaseEditor.tsx';
import FieldFormalSettlement, { FrozenLedgerTaskActions } from './FieldFormalSettlement.tsx';
import { FieldProductPriceFacts, paidLabel } from './FieldReceiptPrices.tsx';
import FieldBoothAllocationPanel from './FieldBoothAllocationPanel.tsx';
import { operationId } from '../lib/id.ts';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { FormalSettlementError, loadFormalSettlement, submitFormalSettlement,
  type FormalCommand, type FormalReport } from '../lib/field-formal-settlement.ts';
import {
  exportReconciliation, ledgerBoothLabel, ledgerMetrics, ledgerMoney, ledgerResultLabels, ledgerStatus, ledgerTotal,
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
  const canConfirm = (!line.recorderId || proposal) &&
    (!requirePricedConfirmation || (proposal ? proposal.amountMinor : line.actualMinor) !== null);

  useEffect(() => {
    if (focused) target.current?.scrollIntoView({ block: 'nearest' });
  }, [focused]);

  return <article ref={target} className="field-ledger-task" data-focused={focused || undefined}>
    {!hideTitle && <div className="field-ledger-task-title">
      <div><strong>{line.itemName}</strong>{line.customerName && <small>{line.customerName}</small>}
        {showBoothName && line.boothName && <small className="field-ledger-circle-name">{line.boothName}</small>}</div>
      <span>{frozen ? '正式账目' : ledgerStatus(line)}</span>
    </div>}
    <dl className="field-ledger-details">
      {!line.boothExpenseId && <div><dt>计划</dt><dd>{line.quantityRequested} · 参考单价 {ledgerMoney(line.referencePriceMinor)}
        <br />金额 {ledgerMoney(line.plannedMinor)}</dd></div>}
      {line.boothPricing && <>
        <FieldProductPriceFacts {...line.boothPricing} quantity={line.boothPricing.productQuantity} requestedQuantity={line.boothPricing.productRequestedQuantity} />
        <div><dt>{paidLabel(line.boothPricing.amountSource)}</dt><dd>{ledgerMoney(line.boothPricing.receiptAmountMinor)}</dd></div>
      </>}
      {line.boothExpenseId ? <><div><dt>无实购商品的摊位费用</dt><dd>{ledgerMoney(line.originalReceiptAmountMinor ?? null)}</dd></div>
        <div><dt>核对金额</dt><dd>{ledgerMoney(line.actualMinor)}</dd></div></> : <div><dt>{line.boothPricing ? '本需求分摊' : '实际'}</dt><dd>{line.resultStatus && line.quantity !== null
        ? <>{line.quantity} · {ledgerResultLabels[line.resultStatus]}
          {line.quantity > 0 && (line.boothPricing
            ? line.unitPriceMinor !== null && ' · 分摊单价 ' + ledgerMoney(line.unitPriceMinor)
            : ' · 单价 ' + ledgerMoney(line.unitPriceMinor))}
          <br />金额 {ledgerMoney(line.actualMinor)}</>
        : line.boothPricing?.pendingAllocation ? '待分配' : '尚未记录'}</dd></div>}
      <div><dt>补正金额</dt><dd>{ledgerMoney(line.correctionMinor)}</dd></div>
      <div><dt>购买人</dt><dd>{line.buyerName || '—'}</dd></div>
      <div><dt>录入人</dt><dd>{line.recorderName || '—'}</dd></div>
      {frozen && line.originalActualMinor !== undefined && (line.originalActualMinor !== line.actualMinor ||
        line.originalQuantity !== line.quantity || line.originalResultStatus !== line.resultStatus) &&
        <div><dt>原购买记录</dt><dd>{line.originalQuantity ?? '—'} · {ledgerMoney(line.originalActualMinor)}</dd></div>}
    </dl>
    {line.note && <p className="field-ledger-note">{line.note}</p>}
    {proposal && <div className="field-ledger-proposal">
      <strong>{proposal.actorName} 提出的补正</strong>
      <p>{!line.boothExpenseId && <>{proposal.quantity} · {ledgerResultLabels[proposal.resultStatus]}</>}
        {!line.boothExpenseId && proposal.quantity > 0 && ' · 单价 ' + ledgerMoney(proposal.unitPriceMinor)} · 金额 {ledgerMoney(proposal.amountMinor)}</p>
      {proposal.note && <p className="field-ledger-note">{proposal.note}</p>}
    </div>}
    {feedback?.error && <p className="field-error" role="alert">{feedback.error}</p>}
    {feedback?.notice && <p className="field-notice" role="status">{feedback.notice}</p>}
    {onEdit && !line.boothExpenseId && !line.unallocatedItemId && <button type="button" className="text-button" disabled={busy} onClick={onEdit}>编辑摊位号与商品图</button>}
    {onSave && commandBase && (editing ? <ReconciliationEditor line={line} base={commandBase} busy={busy}
      onCancel={() => setEditing(false)} onSave={async command => { if (await onSave(command)) setEditing(false); }} />
      : <div className="live-field-detail-actions">
        {canConfirm && <button type="button" className="field-primary" disabled={busy}
          onClick={() => void onSave({ ...commandBase, type: 'confirm' })}>{proposal ? '确认补正' : '确认记录'}</button>}
        {!hideDraftCorrection && <button type="button" className="secondary" disabled={busy} onClick={() => setEditing(true)}>
          {proposal ? '修改补正' : '提出补正'}
        </button>}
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
    void onSave({ ...original, type: 'propose', quantity: count, unitPriceMinor, note, cancelled: count === 0 && cancelled });
  }

  return <form className="live-field-form field-ledger-editor" onSubmit={submit}>
    <div className="field-entry-grid">
      {!line.boothExpenseId && <label>实际数量<input inputMode="numeric" value={quantity} onChange={event => setQuantity(event.target.value)}
        disabled={busy || changed} required /></label>}
      <label>{line.boothExpenseId ? '摊位费用（日元）' : line.boothPricing ? '分摊单价（日元）' : '实际单价（日元）'}<input inputMode="numeric" placeholder="未知可留空" value={price}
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
};

export default function FieldSettlementReview(props: ReviewProps) {
  return <LedgerScope key={JSON.stringify([props.userId, props.teamId, props.eventId, props.eventDay, props.scope, props.focusTaskId])}
    {...props} />;
}

function LedgerScope(props: ReviewProps) {
  const [pickedDay, setPickedDay] = useState<string | null>();
  const eventSummary = props.scope === 'event' || (props.scope === undefined && props.eventDay === undefined);
  const summarizing = eventSummary && pickedDay === undefined;
  const day = pickedDay === undefined ? props.eventDay ?? null : pickedDay;
  return <LedgerReview key={JSON.stringify([day, summarizing])} {...props} eventDay={day} summarizing={summarizing}
    onOpenDay={setPickedDay} onBackToSummary={eventSummary && !summarizing ? () => setPickedDay(undefined) : undefined} />;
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
