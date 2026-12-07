import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CalendarCheck, ChevronDown, ImageDown, ListTodo, LockKeyhole, RotateCcw, Search, ShoppingBag, X } from 'lucide-react';
import { ledgerBoothLabel, ledgerMoney, ledgerResultLabels, type ReconciliationLine } from '../lib/field-reconciliation.ts';
import { formalDayLabel, signedFormalMoney } from '../lib/field-formal-settlement.ts';
import {
  desktopLedgerIsFrozen, desktopLedgerMatchesPurchaseStatus, desktopLedgerMatchesQueue, desktopLedgerMetrics,
  desktopLedgerPurchaseStatus, desktopLedgerStatus, desktopPurchaseStatusFilters, desktopPurchaseStatusLabel,
  desktopQueueKinds, type DesktopPurchaseStatusFilter, type DesktopQueueKind,
} from '../lib/desktop-reconciliation.ts';
import { DEFAULT_COMPARISON_FILTERS, classifyComparison, comparisonFilterOptions, comparisonFromLedgerLine,
  comparisonScopeLabels, matchesComparisonFilters, normalizeComparisonKeys, type ComparisonFilters } from '../lib/comparison-filters.ts';
import { summaryRowsFromLedgerLines } from '../lib/reconciliation-summary-image.ts';
import { useAppearance } from '../lib/use-appearance.ts';
import { matchesTaskSearch, taskSearchTerms } from '../lib/field-task-search.ts';
import type { ManagedTask, TaskManagementScope } from '../lib/task-management.ts';
import {
  buildVenueHallFilterGroups, shouldShowDayFilter, shouldShowHallFilter,
} from '../lib/task-management-filters.ts';
import { Button } from '../ui/index.ts';
import { DesktopLedgerDayActions, DesktopLedgerLineDetail } from './DesktopLedgerActions.tsx';
import FieldFormalSettlement from './FieldFormalSettlement.tsx';
import { BoothInfoLink, ComparisonFilterControls } from './FieldSettlementReview.tsx';
import ReconciliationShareSheet from './ReconciliationShareSheet.tsx';
import FieldBoothAllocationPanel from './FieldBoothAllocationPanel.tsx';
import FilterPopoverSelect from './FilterPopoverSelect.tsx';
import ReconciliationCustomerSelect from './ReconciliationCustomerSelect.tsx';
import { useDesktopLedgerSelection, useDesktopReconciliation } from './useDesktopReconciliation.ts';
import { useFieldTaskCommentSearch } from './useFieldTaskCommentSearch.ts';
import './desktop-reconciliation.css';

type Props = {
  scope: TaskManagementScope;
  days: readonly string[];
  tasks: readonly ManagedTask[];
  day: string;
  halls: readonly string[];
  selectedTaskId: string | null;
  onDayChange: (value: string) => void;
  onHallsChange: (values: string[]) => void;
  onSelectTask: (id: string | null) => void;
  onOpenTask: (id: string) => void;
  revision?: string;
  onRevision?: () => void | Promise<void>;
  active?: boolean;
  refreshKey?: number;
};

const all = 'all';
const undated = 'undated';
const collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
const hallKey = (venue: string | null, hall: string | null) => JSON.stringify([venue ?? '', hall ?? '']);

function compareLines(a: ReconciliationLine, b: ReconciliationLine) {
  return collator.compare(a.eventDay ?? '', b.eventDay ?? '') || collator.compare(a.venueName ?? '', b.venueName ?? '')
    || collator.compare(a.hallName ?? '', b.hallName ?? '') || collator.compare(a.boothCode, b.boothCode)
    || collator.compare(a.itemName, b.itemName) || a.requestId.localeCompare(b.requestId);
}

function unknownLabel(unknown: number) {
  return unknown > 0 ? `${unknown} 项金额待定` : undefined;
}

export default function DesktopReconciliation({ scope, days, tasks, day, halls, selectedTaskId, onDayChange, onHallsChange,
  onSelectTask, onOpenTask, revision, onRevision, active = true, refreshKey }: Props) {
  const { client, teamId, eventId, userId } = scope;
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<DesktopQueueKind>('price');
  const [purchaseStatus, setPurchaseStatus] = useState<DesktopPurchaseStatusFilter>('all');
  const [versionSelection, setVersionSelection] = useState<{ day: string | null; id: string | null }>();
  const [settlementOpen, setSettlementOpen] = useState(false);
  const [filters, setFilters] = useState<ComparisonFilters>(() => ({ customer: [], hall: [], diff: 'all' }));
  const [shareOpen, setShareOpen] = useState(false);
  const { theme } = useAppearance();
  const settlementId = useId();
  const hallFilterId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const priorActive = useRef(false);
  const pendingJump = useRef<string | null>(null);
  const selectedDay = !day || day === all ? undefined : day === undated ? null : day;
  const selectedHalls = useMemo(() => normalizeComparisonKeys(halls), [halls]);
  const selectedCustomers = useMemo(() => normalizeComparisonKeys(filters.customer), [filters.customer]);
  const versionId = versionSelection?.day === selectedDay ? versionSelection?.id ?? null : null;
  const { report, lines, loading, error, reload, busy, feedback, saveDraft, savePurchase, submitFormal, formalForDay } =
    useDesktopReconciliation({ client, teamId, eventId, userId, day: selectedDay, versionId, revision, onRevision, active, refreshKey });

  const hasUndatedDay = Boolean(
    report?.days.some(item => item.day === null)
    || lines.some(line => line.eventDay === null)
    || tasks.some(({ row }) => !row.eventDay),
  );
  const calendar = useMemo(() => {
    const dated = [...new Set([
      ...days,
      ...(report?.days.flatMap(item => item.day ? [item.day] : []) ?? []),
      ...(typeof selectedDay === 'string' ? [selectedDay] : []),
    ])].sort();
    return [...dated, ...(selectedDay === null || hasUndatedDay ? [null] : [])];
  }, [days, report, hasUndatedDay, selectedDay]);
  const showDayFilter = useMemo(() => shouldShowDayFilter({
    days: calendar,
    hasUndated: hasUndatedDay,
    selectedDay: day,
  }), [calendar, hasUndatedDay, day]);
  const dayScopedLines = useMemo(
    () => lines.filter(line => selectedDay === undefined || line.eventDay === selectedDay),
    [lines, selectedDay],
  );
  const hallFilterGroups = useMemo(() => buildVenueHallFilterGroups(
    [
      ...tasks.flatMap(({ row }) => {
        const key = hallKey(row.venueName, row.hallName);
        return selectedDay === undefined || (row.eventDay ?? null) === selectedDay || selectedHalls.includes(key)
          ? [{ key, venueName: row.venueName, hallName: row.hallName, count: 0 }]
          : [];
      }),
      ...dayScopedLines.map(line => ({
        key: hallKey(line.venueName, line.hallName),
        venueName: line.venueName,
        hallName: line.hallName,
        count: 1,
      })),
    ],
    { selectedHalls, unlocatedLabel: '未定位展厅' },
  ), [dayScopedLines, tasks, selectedDay, selectedHalls]);
  const showHallFilter = useMemo(() => shouldShowHallFilter({
    hallKeys: hallFilterGroups.flatMap(group => group.options.map(option => option.value)),
    selectedHalls,
  }), [hallFilterGroups, selectedHalls]);
  const baseScoped = useMemo(() => dayScopedLines.filter(line =>
    selectedHalls.length === 0 || selectedHalls.includes(hallKey(line.venueName, line.hallName)),
  ).sort(compareLines), [dayScopedLines, selectedHalls]);
  const allocationTaskIds = useMemo(() => {
    if (selectedHalls.length === 0) return undefined;
    const ids = new Set(tasks.filter(({ row }) => selectedHalls.includes(hallKey(row.venueName, row.hallName)))
      .map(({ row }) => row.taskId));
    for (const line of baseScoped) if (line.taskId) ids.add(line.taskId);
    return ids;
  }, [baseScoped, selectedHalls, tasks]);
  const terms = taskSearchTerms(query);
  const commentSearch = useFieldTaskCommentSearch(client, { teamId, eventId, userId, day: selectedDay ?? null },
    terms.join(' '), active && Boolean(report));
  const taskMap = useMemo(() => new Map(tasks.map(task => [task.row.taskId, task])), [tasks]);
  // The hall dimension stays with the workspace's own hall selector above; customer and difference apply here.
  const lineKind = (line: ReconciliationLine) => classifyComparison(comparisonFromLedgerLine(line,
    line.taskId ? taskMap.get(line.taskId)?.row.maxUnitPriceMinor : undefined)).kind;
  const lineMatchesFilters = (line: ReconciliationLine) => matchesComparisonFilters(
    { customerName: line.customerName, venueName: line.venueName, hallName: line.hallName, kind: lineKind(line) }, { ...filters, hall: all });
  const filterOptions = useMemo(() => comparisonFilterOptions(baseScoped, filters), [baseScoped, filters]);
  const scoped = baseScoped.filter(lineMatchesFilters);
  const searched = scoped.filter(line => {
    const id = line.taskId;
    const task = id ? taskMap.get(id) : undefined;
    return matchesTaskSearch(terms, [line.boothCode, line.boothName, line.itemName, line.venueName, line.hallName, line.buyerName, line.recorderName,
      line.customerName, line.note, line.proposal?.note, task?.row.note, task?.row.boothCustomerNote, task?.row.boothTaskNote?.text,
      ...(id ? commentSearch.matches.get(id) ?? [] : [])]);
  });
  const linePurchaseContext = (line: ReconciliationLine) => ({
    formal: formalForDay(line.eventDay),
    provisional: line.taskId ? taskMap.get(line.taskId)?.state.provisional : null,
  });
  const purchaseScoped = searched.filter(line => desktopLedgerMatchesPurchaseStatus(line, purchaseStatus, linePurchaseContext(line)));
  const queueRows = new Map(desktopQueueKinds.map(([key]) => [key, purchaseScoped.filter(line =>
    desktopLedgerMatchesQueue(line, key, formalForDay(line.eventDay)))]));
  const rows = queueRows.get(kind) ?? [];
  const currentQueueAllStatuses = kind === 'all' ? [] : searched.filter(line =>
    desktopLedgerMatchesQueue(line, kind, formalForDay(line.eventDay)));
  const purchaseStatusCounts = (() => {
    const scope = kind === 'all' ? searched : currentQueueAllStatuses;
    const counts = new Map<DesktopPurchaseStatusFilter, number>(desktopPurchaseStatusFilters.map(([key]) => [key, 0]));
    counts.set('all', scope.length);
    for (const line of scope) {
      const status = desktopLedgerPurchaseStatus(line, linePurchaseContext(line));
      if (status) counts.set(status, (counts.get(status) ?? 0) + 1);
    }
    return counts;
  })();
  const allQueueForPurchaseStatusCount = kind === 'all' ? 0
    : searched.filter(line => desktopLedgerMatchesPurchaseStatus(line, purchaseStatus, linePurchaseContext(line))).length;
  const { current, previous, next, position, chooseLine, stepPrevious, stepNext, resetIndex } =
    useDesktopLedgerSelection({ rows, selectedTaskId, onSelectTask });
  const currentFormal = current && formalForDay(current.eventDay);
  const currentTask = current?.taskId ? taskMap.get(current.taskId) : undefined;
  const frozen = Boolean(current && desktopLedgerIsFrozen(current, currentFormal));
  const metrics = desktopLedgerMetrics(baseScoped, formalForDay);
  const categoryLabel = desktopQueueKinds.find(([key]) => key === kind)?.[1] ?? '全部账目';
  const dayFormal = selectedDay === undefined ? undefined : formalForDay(selectedDay);
  const settleScope = dayFormal ?? report;
  const dayReport = settleScope && selectedDay !== undefined ? {
    eventName: settleScope.version?.eventName ?? settleScope.eventName,
    revision: settleScope.revision,
    lines: lines.filter(line => line.eventDay === selectedDay),
  } : undefined;

  const selectedDayInfo = selectedDay !== undefined ? settleScope?.days.find(item => item.day === selectedDay) : undefined;
  const settledDayCount = report ? report.days.filter(item => Boolean(item.latestVersion)).length : 0;
  const settlementBadge = report
    ? selectedDay !== undefined
      ? selectedDayInfo?.latestVersion
        ? `V${selectedDayInfo.latestVersion.version} 已冻结`
        : report.legacyFinalized ? '已整场结算' : '草稿中'
      : report.legacyFinalized
        ? '已整场结算'
        : report.days.length > 0 ? `${settledDayCount}/${report.days.length} 日已结` : undefined
    : undefined;
  const settlementBadgeFrozen = Boolean(
    selectedDayInfo?.latestVersion || report?.legacyFinalized || (report && report.days.length > 0 && settledDayCount === report.days.length),
  );

  useEffect(() => {
    if (active && !priorActive.current) pendingJump.current = selectedTaskId;
    priorActive.current = active;
    if (!active || !pendingJump.current || loading) return;
    const explicit = baseScoped.find(line => line.taskId === pendingJump.current);
    pendingJump.current = null;
    if (!explicit) return;
    if (!lineMatchesFilters(explicit)) setFilters(DEFAULT_COMPARISON_FILTERS);
    if (!desktopLedgerMatchesQueue(explicit, kind, formalForDay(explicit.eventDay))) setKind('all');
    if (!desktopLedgerMatchesPurchaseStatus(explicit, purchaseStatus, linePurchaseContext(explicit))) setPurchaseStatus('all');
    if (!searched.some(line => line.taskId === explicit.taskId)) setQuery('');
  }, [active, selectedTaskId, loading, baseScoped, kind, purchaseStatus, formalForDay, searched, filters]);

  function openDay(value: string | null | undefined) {
    setVersionSelection(undefined);
    resetIndex();
    onDayChange(value === undefined ? all : value ?? undated);
  }

  function selectRow(line: ReconciliationLine, index: number) {
    chooseLine(line, index);
    if (window.matchMedia('(max-width: 960px)').matches) {
      window.requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: 'nearest' }));
    }
  }

  function chooseQueue(key: DesktopQueueKind) {
    resetIndex();
    setKind(key);
  }

  function choosePurchaseStatus(value: DesktopPurchaseStatusFilter) {
    resetIndex();
    setPurchaseStatus(value);
  }

  const rowFeedback = feedback?.taskId && feedback.taskId === current?.taskId
    ? feedback.error ? { error: feedback.text } : { notice: feedback.text } : undefined;
  const settlementFeedback = settlementOpen && selectedDay !== undefined && settleScope && !feedback?.taskId ? feedback : undefined;

  return <section className="desktop-ledger" aria-label="桌面对照">
    <header
      className="desktop-ledger-heading desktop-ledger-surface"
      data-no-context={(!showDayFilter && !showHallFilter) || undefined}
    >
      {(showDayFilter || showHallFilter) && <div className="desktop-ledger-context">
        {showDayFilter && <label><span>活动日</span><select value={selectedDay === undefined ? all : selectedDay ?? undated} onChange={event => {
          const value = event.target.value;
          openDay(value === all ? undefined : value === undated ? null : value);
        }}>
          <option value={all}>全部活动日</option>
          {calendar.map(value => <option key={value ?? undated} value={value ?? undated}>
            {formalDayLabel(value, value ? days.indexOf(value) + 1 : undefined)}</option>)}
        </select></label>}
        {showHallFilter && <div className="desktop-ledger-context-field">
          <label htmlFor={hallFilterId}>会场 / 展厅</label>
          <FilterPopoverSelect
            id={hallFilterId}
            multiple
            variant="field"
            scene="crisp"
            icon="building"
            values={selectedHalls}
            allLabel="全部展厅"
            totalCount={dayScopedLines.length}
            groups={hallFilterGroups}
            ariaLabelPrefix="按会场或展厅筛选"
            searchPlaceholder="搜索会场或展厅…"
            searchAriaLabel="搜索会场或展厅"
            listboxLabel="会场与展厅列表"
            emptySearchText="没有匹配的会场或展厅"
            onChange={next => {
              resetIndex();
              onHallsChange(next);
            }}
          />
        </div>}
      </div>}
      <div className="desktop-ledger-settlement-trigger">
        {settlementBadge && <span className="desktop-ledger-settlement-pill ui-num" data-frozen={settlementBadgeFrozen || undefined}>
          {settlementBadgeFrozen && <LockKeyhole size={12} aria-hidden="true" />}
          {settlementBadge}
        </span>}
        <Button
          variant={settlementOpen ? 'tonal' : 'secondary'}
          size="sm"
          scene="crisp"
          className="desktop-ledger-settlement-button"
          aria-expanded={settlementOpen}
          aria-controls={settlementId}
          onClick={() => setSettlementOpen(value => !value)}
        >
          <CalendarCheck size={15} aria-hidden="true" />
          <span>按日结算</span>
          <ChevronDown size={14} className="desktop-ledger-settlement-chevron" aria-hidden="true" />
        </Button>
      </div>
    </header>

    {error && <div className="task-management-inline-error desktop-ledger-feedback" role="alert">
      <span>{error}</span>
      <Button variant="ghost" size="sm" scene="crisp" onClick={() => void reload()}>重试</Button>
    </div>}
    {feedback && !rowFeedback && !settlementFeedback && <p className={feedback.error ? 'task-management-inline-error' : 'task-management-success'}
      role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}

    {settlementOpen && <div id={settlementId} className="desktop-ledger-settlement desktop-ledger-surface">
      {loading && !settleScope ? <p className="desktop-ledger-empty" role="status">正在读取结算…</p> : null}
      {selectedDay === undefined && report && <FieldFormalSettlement report={report} day={null} selectedVersion={null}
        summarizing busy={busy} loading={loading} canFreeze={false} onOpenDay={openDay} onSelectVersion={() => {}}
        onSubmit={submitFormal} />}
      {selectedDay !== undefined && settleScope && <DesktopLedgerDayActions report={settleScope} day={selectedDay}
        eventId={eventId} visibleReport={dayReport} selectedVersion={versionId} busy={busy || Boolean(error)} loading={loading}
        canFreeze={!loading && !error && Boolean(dayReport)} feedback={settlementFeedback}
        onSelectVersion={id => setVersionSelection({ day: selectedDay, id })} onSubmit={submitFormal} />}
    </div>}

    <div className="desktop-ledger-filters desktop-ledger-surface">
      <ComparisonFilterControls density="compact" hideHall filters={filters} options={filterOptions}
        customerControl={<ReconciliationCustomerSelect values={selectedCustomers} options={filterOptions.customers}
          totalCount={baseScoped.length}
          onChange={customer => { resetIndex(); setFilters(prev => ({ ...prev, customer })); }} />}
        onChange={next => { resetIndex(); setFilters(next); }}
        trailing={<Button variant="primary" size="sm" scene="crisp" className="desktop-ledger-share-btn"
          disabled={!report || rows.length === 0} onClick={() => setShareOpen(true)}>
          <ImageDown size={15} aria-hidden="true" /><span>生成总结长图</span></Button>} />
    </div>
    {shareOpen && <ReconciliationShareSheet open variant="desktop" onClose={() => setShareOpen(false)}
      input={{
        eventName: report?.eventName ?? '购买对照',
        dayLabel: selectedDay === undefined ? '全部活动日' : selectedDay ?? '未定活动日', theme,
        scopeChips: [...comparisonScopeLabels({ ...filters, hall: selectedHalls }, {
          search: terms.join(' '),
          purchase: purchaseStatus === 'all' ? undefined : '购买状态：' + desktopPurchaseStatusLabel(purchaseStatus),
        }), ...(kind === 'all' ? [] : [{ key: 'queue', label: '队列：' + categoryLabel }])],
        rows: summaryRowsFromLedgerLines(rows, lineKind), fileKey: eventId,
      }} />}

    <dl className="desktop-ledger-metrics" aria-label="对照状态概览">
      <div className="desktop-ledger-kpi">
        <dt><span>计划金额</span><span>原需求</span></dt>
        <dd className="ui-mono">{report ? ledgerMoney(metrics.planned) : '—'}</dd>
        <small>{report && metrics.plannedUnknown > 0 ? unknownLabel(metrics.plannedUnknown) : '按参考单价与需求数计算'}</small>
      </div>
      <div className="desktop-ledger-kpi">
        <dt><span>已记录实付</span><span>现场收据</span></dt>
        <dd className="ui-mono">{report ? ledgerMoney(metrics.actual) : '—'}</dd>
        <small>{report && metrics.actualUnknown > 0 ? unknownLabel(metrics.actualUnknown) : '含分摊单价与摊位费用'}</small>
      </div>
      <div className="desktop-ledger-kpi">
        <dt><span>已知实际与计划差额</span><span>vs 计划</span></dt>
        <dd
          className="ui-mono"
          data-negative={metrics.delta !== null && metrics.delta < 0n || undefined}
          data-positive={metrics.delta !== null && metrics.delta > 0n || undefined}
          data-zero={report && metrics.delta === 0n || undefined}
        >
          {report && metrics.delta !== null ? signedFormalMoney(metrics.delta.toString()) : '—'}
        </dd>
        <small>{report && metrics.deltaUnknown > 0 ? unknownLabel(metrics.deltaUnknown) : '不含尚未记录或价格待定项目'}</small>
      </div>
      <div className="desktop-ledger-kpi">
        <dt><span>待核对与缺项</span><span>结算前置</span></dt>
        <dd className="ui-num" data-clear={report && metrics.pending === 0 || undefined} data-pending={report && metrics.pending > 0 || undefined}>
          {report ? <>{metrics.pending} <span>项</span></> : '—'}
        </dd>
        <small>{!report ? '读取中…' : metrics.pending === 0 ? '当前范围已核对完毕' : '可从左侧待办队列逐项处理'}</small>
      </div>
    </dl>

    {active && !versionId && <FieldBoothAllocationPanel client={client} teamId={teamId} eventId={eventId} userId={userId}
      day={selectedDay} revision={JSON.stringify([revision, refreshKey])} taskIds={allocationTaskIds} onSaved={() => {
        reload();
        return onRevision?.();
      }} />}

    <div className="desktop-ledger-grid">
      <aside className="desktop-ledger-surface desktop-ledger-queue" aria-label="待办队列">
        <section className="desktop-ledger-queue-section">
          <h2><ListTodo size={15} aria-hidden="true" />待办队列</h2>
          <div className="desktop-ledger-queue-list">
            {desktopQueueKinds.map(([key, label]) => <button key={key} type="button" data-kind={key} aria-pressed={key === kind}
              onClick={() => chooseQueue(key)}>
              <span>{label}</span>
              <strong className="ui-num">{report ? queueRows.get(key)?.length ?? 0 : '—'}</strong>
            </button>)}
          </div>
        </section>
        <hr className="desktop-ledger-queue-divider" aria-hidden="true" />
        <section className="desktop-ledger-queue-section desktop-ledger-queue-section--status">
          <div className="desktop-ledger-queue-section-head">
            <h2><ShoppingBag size={15} aria-hidden="true" />购买状态</h2>
            {purchaseStatus !== 'all' && <button type="button" className="desktop-ledger-queue-reset"
              onClick={() => choosePurchaseStatus('all')}>
              <RotateCcw size={11} aria-hidden="true" /><span>重置</span>
            </button>}
          </div>
          <div className="desktop-ledger-queue-list desktop-ledger-queue-list--status">
            {desktopPurchaseStatusFilters.map(([key, label]) => <button key={key} type="button" data-status={key}
              aria-pressed={key === purchaseStatus} onClick={() => choosePurchaseStatus(key)}>
              <span className="desktop-ledger-queue-row-label">
                {key !== 'all' && <span className="desktop-ledger-queue-dot" aria-hidden="true" />}
                <span>{label}</span>
              </span>
              <strong className="ui-num">{report ? purchaseStatusCounts.get(key) ?? 0 : '—'}</strong>
            </button>)}
          </div>
        </section>
      </aside>

      <div className="desktop-ledger-list">
        <div className="desktop-ledger-search">
          <Search size={16} aria-hidden="true" />
          <input ref={searchRef} type="search" aria-label="搜索账目" placeholder="搜索摊位、社团、商品或评论"
            value={query} maxLength={180} onChange={event => {
              resetIndex();
              setQuery(event.target.value);
            }} />
          {query && <button type="button" className="desktop-ledger-search-clear" aria-label="清除搜索" onClick={() => {
            setQuery('');
            searchRef.current?.focus();
          }}><X size={14} aria-hidden="true" /></button>}
        </div>
        {commentSearch.error && <p className="desktop-ledger-search-feedback" role="status">
          <span>评论搜索暂不可用。</span>
          <Button variant="ghost" size="sm" scene="crisp" onClick={commentSearch.retry}>重试</Button>
        </p>}
        <section className="desktop-ledger-surface desktop-ledger-table-panel" aria-label="对照清单">
          <header>
            <h2>{categoryLabel}</h2>
            <span className="desktop-ledger-count-pill ui-num" role="status">
              {loading && !report ? '读取中' : commentSearch.loading ? `${rows.length} 项 · 正在搜索评论` : `${rows.length} 项`}
            </span>
          </header>
          {rows.length > 0 && <div className="desktop-ledger-table-wrap"><div className="desktop-ledger-table-scroll"><table aria-label={categoryLabel}>
            <thead><tr><th scope="col">摊位</th><th scope="col">商品</th><th scope="col" className="desktop-ledger-money-col">实付</th><th scope="col">对照</th></tr></thead>
            <tbody>{rows.map((line, index) => {
              const selected = current === line;
              const status = desktopLedgerStatus(line, formalForDay(line.eventDay));
              const purchase = desktopLedgerPurchaseStatus(line, linePurchaseContext(line));
              return <tr key={line.requestId} className="desktop-ledger-row" data-selected={selected || undefined}
                onClick={event => {
                  if (event.defaultPrevented) return;
                  if (window.getSelection()?.toString()) return;
                  const target = event.target instanceof Element ? event.target : null;
                  if (target && target.closest('a, button:not(.desktop-ledger-row-button), input, select, textarea')) return;
                  selectRow(line, index);
                }}>
                <td><span className="booth-url-cell"><button type="button" className="desktop-ledger-row-button ui-mono" aria-current={selected || undefined}
                  aria-label={`查看 ${ledgerBoothLabel(line)} · ${line.itemName}`}
                  onClick={event => { event.stopPropagation(); selectRow(line, index); }}>
                  {line.boothCode || '未定位摊位'}</button>
                  <BoothInfoLink url={line.boothInfoUrl} label={line.boothName ?? line.boothCode} /></span>
                  {line.boothName && <small className="field-ledger-circle-name">{line.boothName}</small>}
                  <small className="ui-num">{[line.hallName, line.eventDay].filter(Boolean).join(' · ') || '未定位活动日'}</small></td>
                <td><strong>{line.itemName}</strong>
                  {purchase && <span className="desktop-ledger-purchase-dot" data-status={purchase} aria-hidden="true" />}
                  <small>{[line.buyerName, !line.boothExpenseId && line.resultStatus && ledgerResultLabels[line.resultStatus]].filter(Boolean).join(' · ')}</small></td>
                <td className="desktop-ledger-money ui-mono">{ledgerMoney(line.actualMinor)}</td>
                <td><span className="desktop-ledger-status" data-status={status}>{status}</span></td>
              </tr>;
            })}</tbody>
          </table></div></div>}
          {rows.length === 0 && <div className="desktop-ledger-empty" role="status">
            <p>{loading && !report ? '正在读取账目…' : commentSearch.loading ? '正在搜索评论…' : error && !report ? '账目暂不可用。'
              : terms.length > 0 ? '没有符合搜索条件的账目。'
              : purchaseStatus !== 'all'
                ? `${kind === 'all' ? '当前范围' : '当前队列'}没有「${desktopPurchaseStatusLabel(purchaseStatus)}」的项目。`
              : kind === 'all' ? '当前范围暂无账目。'
              : '当前队列没有待处理项目。'}</p>
            {rows.length === 0 && kind !== 'all' && purchaseStatus !== 'all' && allQueueForPurchaseStatusCount > 0 && (
              <Button variant="secondary" size="sm" scene="crisp" onClick={() => chooseQueue('all')}>
                在全部账目中查看（{allQueueForPurchaseStatusCount} 项）
              </Button>
            )}
          </div>}
        </section>
      </div>

      <aside ref={detailRef} className="desktop-ledger-surface desktop-ledger-detail" aria-label="当前账目明细">
        {current ? <DesktopLedgerLineDetail key={`${current.requestId}:${currentFormal?.version?.id ?? 'draft'}`}
          line={current} day={current.eventDay} formal={currentFormal} frozen={frozen} task={currentTask} scope={scope}
          statusLabel={desktopLedgerStatus(current, currentFormal)}
          draftWritable={Boolean(currentFormal) && !frozen && !loading && !error} busy={busy || loading}
          transferDays={calendar.flatMap(value => value && value !== current.eventDay ? [value] : [])}
          feedback={rowFeedback} onSave={saveDraft} onRecord={savePurchase} onSubmit={submitFormal} quickPrice={kind === 'price'}
          onOpenTask={currentTask ? () => onOpenTask(currentTask.row.taskId) : undefined}
          onPrevious={previous ? () => stepPrevious() : undefined}
          onNext={next ? () => stepNext() : undefined}
          position={position} />
          : <div className="desktop-ledger-detail-empty"><h2>账目明细</h2><p className="desktop-ledger-empty">选择一项账目查看明细。</p></div>}
      </aside>
    </div>
  </section>;
}
