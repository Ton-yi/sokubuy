import { BoothCodeDisplayContext, useBoothCodeDisplay } from './BoothCodeDisplay.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReconciliationLine } from '../lib/field-reconciliation.ts';
import { formalDayLabel } from '../lib/field-formal-settlement.ts';
import {
  DEFAULT_DESKTOP_QUEUE_KIND, desktopLedgerIsFrozen, desktopLedgerMatchesPurchaseStatus, desktopLedgerMatchesQueue,
  desktopLedgerStatus, desktopPurchaseStatusLabel, type DesktopPurchaseStatusFilter, type DesktopQueueKind,
} from '../lib/desktop-reconciliation.ts';
import {
  DEFAULT_COMPARISON_FILTERS, comparisonCustomerKey, comparisonScopeLabels, isComparisonFiltersClean, normalizeComparisonKeys, type ComparisonFilters,
} from '../lib/comparison-filters.ts';
import type { ReconciliationGroupBy } from '../lib/reconciliation-grouped-view.ts';
import { summarizeReconciliationByRunner } from '../lib/reconciliation-runner-summary.ts';
import { useAppearance } from '../lib/use-appearance.ts';
import { taskSearchTerms } from '../lib/field-task-search.ts';
import type { ManagedTask, TaskManagementScope } from '../lib/task-management.ts';
import { Button } from '../ui/index.ts';
import { useTasksMessages, tasksLedgerStatusLabel, tasksPurchaseStatusLabel, tasksQueueKindLabel } from '../i18n/tasks.ts';
import { DesktopLedgerLineDetail } from './DesktopLedgerActions.tsx';
import DesktopReconciliationMobileView from './DesktopReconciliationMobileView.tsx';
import { MobileBottomSheet } from './MobileBottomSheet.tsx';
import FilterPopoverSelect from './FilterPopoverSelect.tsx';
import { useDesktopLedgerSelection, useDesktopReconciliation } from './useDesktopReconciliation.ts';
import { useFieldTaskCommentSearch } from './useFieldTaskCommentSearch.ts';
import { ShortageAllocationCard } from './reconciliation/ShortageAllocationCard.tsx';
import { ClientSummaryStudioPage } from './reconciliation/ClientSummaryStudioPage.tsx';
import { RunnerSettlementPage } from './reconciliation/RunnerSettlementPage.tsx';
import type { ReconciliationViewTab } from './reconciliation/ReconciliationNavMenu.tsx';
import { ReconciliationLedgerList } from './reconciliation/ReconciliationLedgerList.tsx';
import { ReconciliationDialogs, type ReconciliationShareTarget } from './reconciliation/ReconciliationDialogs.tsx';
import { ReconciliationQueueSidebar, ReconciliationTopbar } from './reconciliation/ReconciliationChrome.tsx';
import { useReconciliationScope } from './reconciliation/useReconciliationScope.ts';
import { useReconciliationV2Data } from './reconciliation/useReconciliationWorkbench.ts';
import './desktop-reconciliation.css';

type Props = {
  mapBoothHyphenated?: boolean;
  scope: TaskManagementScope;
  days: readonly string[];
  tasks: readonly ManagedTask[];
  assignmentEnabled?: boolean;
  memberNames?: ReadonlyMap<string, string>;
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
  /** Phone layout (< 860px). Omitted: follows the viewport after mount; server rendering keeps the desktop layout. */
  isMobile?: boolean;
  /** Bumped by the host when it asks to show one task (「在对照中查看」); the phone layout then opens its detail sheet. */
  focusRequestKey?: number;
  subTab?: ReconciliationViewTab;
  onSubTabChange?: (tab: ReconciliationViewTab) => void;
  onClientCountChange?: (count: number) => void;
  onRunnerCountChange?: (count: number) => void;
  onOpenPortalLinks?: () => void;
};

const MOBILE_QUERY = '(max-width: 859px)';
const all = 'all';
const undated = 'undated';
const noMembers: ReadonlyMap<string, string> = new Map();

function useMobileLayout(forced: boolean | undefined) {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    if (forced !== undefined || typeof window === 'undefined' || !window.matchMedia) return;
    const query = window.matchMedia(MOBILE_QUERY);
    const sync = () => setMatches(query.matches);
    sync();
    query.addEventListener('change', sync);
    return () => query.removeEventListener('change', sync);
  }, [forced]);
  return forced ?? matches;
}

export default function DesktopReconciliation(props: Props) {
  return <BoothCodeDisplayContext.Provider value={props.mapBoothHyphenated ?? false}>
    <ReconciliationWorkspace {...props} />
  </BoothCodeDisplayContext.Provider>;
}

function ReconciliationWorkspace({ scope, days, tasks, assignmentEnabled = true, memberNames = noMembers, day, halls, selectedTaskId, onDayChange, onHallsChange,
  onSelectTask, onOpenTask, revision, onRevision, active = true, refreshKey, isMobile, focusRequestKey, subTab = 'ledger', onSubTabChange,
  onClientCountChange, onRunnerCountChange, onOpenPortalLinks }: Props) {
  const { locale, t } = useTasksMessages();
  const displayCode = useBoothCodeDisplay();
  const { client, teamId, eventId, userId } = scope;
  const mobile = useMobileLayout(isMobile);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [confirmFailed, setConfirmFailed] = useState<{ requestId: string; taskId: string } | null>(null);
  const handledFocusKey = useRef(0);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<DesktopQueueKind>(DEFAULT_DESKTOP_QUEUE_KIND);
  const [purchaseStatus, setPurchaseStatus] = useState<DesktopPurchaseStatusFilter>('all');
  const [versionSelection, setVersionSelection] = useState<{ day: string | null; id: string | null }>();
  const [settlementOpen, setSettlementOpen] = useState(false);
  const [allocationOpen, setAllocationOpen] = useState(false);
  const [filters, setFilters] = useState<ComparisonFilters>(() => ({ customer: [], hall: [], diff: 'all' }));
  const [assignees, setAssignees] = useState<string[]>([]);
  useEffect(() => { setAssignees([]); }, [eventId, assignmentEnabled]);
  const [groupBy, setGroupBy] = useState<ReconciliationGroupBy>('booth');
  const [shareTarget, setShareTarget] = useState<ReconciliationShareTarget | null>(null);
  const [studioFocus, setStudioFocus] = useState<{ key: string | null; nonce: number }>({ key: null, nonce: 0 });
  // A jump counts for one visit: opening the studio from the menu later starts without it.
  useEffect(() => { if (subTab !== 'summary') setStudioFocus(prev => prev.key === null ? prev : { ...prev, key: null }); }, [subTab]);
  const { theme } = useAppearance();
  const detailRef = useRef<HTMLElement>(null);
  const priorActive = useRef(false);
  const pendingJump = useRef<string | null>(null);
  const selectedDay = !day || day === all ? undefined : day === undated ? null : day;
  const selectedHalls = useMemo(() => normalizeComparisonKeys(halls), [halls]);
  const selectedCustomers = useMemo(() => normalizeComparisonKeys(filters.customer), [filters.customer]);
  const versionId = versionSelection?.day === selectedDay ? versionSelection?.id ?? null : null;
  const { report, lines, loading, error, reload, busy, feedback, saveDraft, savePurchase, submitFormal, formalForDay } =
    useDesktopReconciliation({ client, teamId, eventId, userId, day: selectedDay, versionId, revision, onRevision, active, refreshKey });

  const searchQueryTerms = taskSearchTerms(query);
  const commentSearch = useFieldTaskCommentSearch(
    client, { teamId, eventId, userId, day: selectedDay ?? null }, searchQueryTerms.join(' '), active && Boolean(report),
  );
  const scopedData = useReconciliationScope({
    days, day, selectedDay, selectedHalls, tasks, memberNames, assignmentEnabled, assignees, filters, query,
    commentMatches: commentSearch.matches, kind, purchaseStatus, groupBy, report, lines, formalForDay,
  });
  const {
    calendar, showDayFilter, dayScopedLines, hallFilterGroups, showHallFilter, baseScoped, allocationTaskIds,
    terms, taskMap, memberOptions, matchesAssignees, lineKind, lineMatchesFilters, filterOptions,
    searched, linePurchaseContext, queueCounts, purchaseStatusCounts, allQueueForPurchaseStatusCount,
    overviewStats, groups, orderedRows, rowIndex,
  } = scopedData;

  const pendingAllocationCount = overviewStats.pendingAllocationReceiptCount;
  const allocationAvailable = active && !versionId;
  const v2 = useReconciliationV2Data({
    scope, active, allocationAvailable, selectedDay, allocationTaskIds, pendingAllocationCount, revision, refreshKey,
    baseScopedLines: baseScoped, overviewStats, formalForDay, loaded: Boolean(report),
    unspecifiedLabel: t('commonUnspecifiedCustomer'),
    onAllocationSaved: () => { reload(); return onRevision?.(); },
  });
  const clientCardByKey = useMemo(() => new Map(v2.clientDeck.map(card => [card.customerKey, card])), [v2.clientDeck]);
  useEffect(() => { onClientCountChange?.(report ? v2.clientDeck.length : 0); }, [onClientCountChange, report, v2.clientDeck.length]);
  const runnerReport = useMemo(() => summarizeReconciliationByRunner(baseScoped), [baseScoped]);
  useEffect(() => { onRunnerCountChange?.(report ? runnerReport.runners.length : 0); }, [onRunnerCountChange, report, runnerReport.runners.length]);

  const { current, previous, next, position, chooseLine, stepPrevious, stepNext, resetIndex } =
    useDesktopLedgerSelection({ rows: orderedRows, selectedTaskId, onSelectTask });
  const currentFormal = current && formalForDay(current.eventDay);
  const currentTask = current?.taskId ? taskMap.get(current.taskId) : undefined;
  const frozen = Boolean(current && desktopLedgerIsFrozen(current, currentFormal));
  const categoryLabel = tasksQueueKindLabel(kind, locale);
  const dayFormal = selectedDay === undefined ? undefined : formalForDay(selectedDay);
  const settleScope = dayFormal ?? report;
  const dayReport = settleScope && selectedDay !== undefined ? { eventName: settleScope.version?.eventName ?? settleScope.eventName,
    revision: settleScope.revision, lines: lines.filter(line => line.eventDay === selectedDay) } : undefined;
  const dayLabelFor = (value: string | null) => {
    if (locale === 'zh-CN') return formalDayLabel(value, value ? days.indexOf(value) + 1 : undefined);
    if (!value) return t('recUndatedEventDay');
    const index = days.indexOf(value) + 1;
    return index > 0 ? t('commonDayNumberedWithDate', { index, date: value }) : value;
  };
  const scopeDayLabel = selectedDay === undefined ? t('recAllEventDays') : dayLabelFor(selectedDay);
  const selectedDayInfo = selectedDay !== undefined ? settleScope?.days.find(item => item.day === selectedDay) : undefined;
  const settledDayCount = report ? report.days.filter(item => Boolean(item.latestVersion)).length : 0;
  const settlementBadge = !report ? undefined
    : selectedDayInfo?.latestVersion ? t('recDayVersionFrozen', { version: selectedDayInfo.latestVersion.version })
      : report.legacyFinalized ? t('recEventSettled')
        : selectedDay !== undefined ? t('recDrafting')
          : report.days.length > 0 ? t('recDaysSettledRatio', { settled: settledDayCount, total: report.days.length }) : undefined;
  const settlementBadgeFrozen = Boolean(selectedDayInfo?.latestVersion || report?.legacyFinalized || (report && report.days.length > 0 && settledDayCount === report.days.length));
  const filtersDirty = !isComparisonFiltersClean(filters) || selectedHalls.length > 0 || (assignmentEnabled && assignees.length > 0);

  /** Clears the filters that keep this line out of the ledger. */
  function revealLine(line: ReconciliationLine) {
    if (!matchesAssignees(line)) setAssignees([]);
    if (!lineMatchesFilters(line)) setFilters(DEFAULT_COMPARISON_FILTERS);
    if (!desktopLedgerMatchesQueue(line, kind, formalForDay(line.eventDay))) setKind('all');
    if (!desktopLedgerMatchesPurchaseStatus(line, purchaseStatus, linePurchaseContext(line))) setPurchaseStatus('all');
    if (!searched.some(item => item.requestId === line.requestId)) setQuery('');
  }
  useEffect(() => {
    if (active && !priorActive.current) pendingJump.current = selectedTaskId;
    priorActive.current = active;
    if (!active || !pendingJump.current || loading) return;
    const explicit = baseScoped.find(line => line.taskId === pendingJump.current);
    pendingJump.current = null;
    if (!explicit) return;
    if (mobile && focusRequestKey && focusRequestKey !== handledFocusKey.current) { handledFocusKey.current = focusRequestKey; setMobileDetailOpen(true); }
    revealLine(explicit);
  }, [active, selectedTaskId, loading, baseScoped, kind, purchaseStatus, formalForDay, searched, filters, mobile, focusRequestKey]);
  useEffect(() => { if (!active) { setMobileDetailOpen(false); setShareTarget(null); } }, [active]);
  useEffect(() => { if (mobileDetailOpen && !current) setMobileDetailOpen(false); }, [mobileDetailOpen, current]);

  function openDay(value: string | null | undefined) { setVersionSelection(undefined); resetIndex(); onDayChange(value === undefined ? all : value ?? undated); }
  function selectRow(line: ReconciliationLine) {
    chooseLine(line, rowIndex.get(line.requestId));
    if (mobile) { setMobileDetailOpen(true); return; }
    if (window.matchMedia('(max-width: 960px)').matches) window.requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: 'nearest' }));
  }
  /** From a runner's booth back to its ledger line, where the purchase can be checked or corrected. */
  function inspectFromRunner({ taskId, requestId }: { taskId: string | null; requestId: string }) {
    const found = baseScoped.find(line => line.requestId === requestId) ?? baseScoped.find(line => taskId !== null && line.taskId === taskId);
    if (!found) return;
    revealLine(found);
    // Focus follows to the row. Queued first, so a stacked layout still ends on the details that selectRow scrolls to.
    if (!mobile) window.requestAnimationFrame(() => document.querySelector<HTMLElement>('.desktop-ledger-row-button[aria-current]')?.focus());
    selectRow(found);
    onSubTabChange?.('ledger');
  }
  const chooseDay = (value: string) => openDay(value === all ? undefined : value === undated ? null : value);
  const chooseHalls = (values: string[]) => { resetIndex(); onHallsChange(values); };
  function chooseQueue(key: DesktopQueueKind) { resetIndex(); setKind(key); }
  function choosePurchaseStatus(value: DesktopPurchaseStatusFilter) { resetIndex(); setPurchaseStatus(value); }
  function chooseGroupBy(value: ReconciliationGroupBy) { resetIndex(); setGroupBy(value); }
  function openClientStudio(key: string) {
    if (!onSubTabChange) { setShareTarget({ kind: 'customer', key, source: 'ledger' }); return; }
    setStudioFocus(prev => ({ key, nonce: prev.nonce + 1 }));
    onSubTabChange('summary');
  }
  function resetFilters() { resetIndex(); setFilters(DEFAULT_COMPARISON_FILTERS); setAssignees([]); if (selectedHalls.length > 0) onHallsChange([]); }

  const rowFeedback = feedback?.taskId && feedback.taskId === current?.taskId ? (feedback.error ? { error: feedback.text } : { notice: feedback.text }) : undefined;
  const settlementFeedback = settlementOpen && selectedDay !== undefined && settleScope && !feedback?.taskId ? feedback : undefined;
  const isDeckShare = shareTarget?.kind === 'customer' && shareTarget.source === 'deck';
  const shareGroup = shareTarget?.kind === 'customer' && !isDeckShare
    ? groups.find(group => group.groupBy === 'customer' && (group.key === shareTarget.key || group.customerKey === shareTarget.key))
    : undefined;
  const shareDeckCard = shareTarget?.kind === 'customer' && (isDeckShare || !shareGroup) ? clientCardByKey.get(shareTarget.key) : undefined;
  const shareGroupTitle = shareGroup ? (shareGroup.customerName ?? t('commonUnspecifiedCustomer')) : shareDeckCard?.displayName;
  const shareRows = shareTarget?.kind === 'customer'
    ? (shareGroup?.items ?? (shareDeckCard ? baseScoped.filter(line => !line.boothExpenseId && !line.unallocatedItemId && comparisonCustomerKey(line.customerName) === shareDeckCard.customerKey) : []))
    : orderedRows;
  const countLabel = groups.length > 0 && groupBy === 'booth'
    ? t('recCountBoothsItems', { booths: groups.length, items: orderedRows.length })
    : groups.length > 0 && groupBy === 'runner'
      ? t('recCountRunnersItems', { runners: groups.length, items: orderedRows.length })
      : groups.length > 0 ? t('recCountCustomersItems', { customers: groups.length, items: orderedRows.length }) : t('recCountItems', { items: orderedRows.length });
  const emptyText = loading && !report ? t('recLoadingLedger') : commentSearch.loading ? t('tmSearchingComments') : error && !report ? t('recLedgerUnavailable')
    : terms.length > 0 ? t('recNoSearchMatch')
    : purchaseStatus !== 'all' ? t('recEmptyStatusInScope', {
        scope: kind === 'all' ? t('recScopeCurrent') : t('recScopeQueue'),
        status: locale === 'zh-CN' ? desktopPurchaseStatusLabel(purchaseStatus) : tasksPurchaseStatusLabel(purchaseStatus, locale),
      })
    : kind === 'all' ? t('recNoLedgerInScope') : t('recNoPendingInQueue');
  const showAllQueueAction = kind !== 'all' && purchaseStatus !== 'all' && allQueueForPurchaseStatusCount > 0;
  const scene = mobile ? 'expressive' : 'crisp';
  const dayValue = selectedDay === undefined ? all : selectedDay ?? undated;
  const dayOptions = calendar.map(value => ({ value: value ?? undated, label: dayLabelFor(value), muted: value === null }));
  const memberFilter = assignmentEnabled && <FilterPopoverSelect multiple variant="chip" icon="users" scene={scene}
    ariaLabelPrefix={t('tmFiltAssigneeAria')} listboxLabel={t('tmFiltAssigneeListLabel')} allLabel={t('recAllAssignees')}
    values={assignees} options={memberOptions} onChange={ids => { resetIndex(); setAssignees(ids); }} />;
  const errorBanner = error && <div className="task-management-inline-error desktop-ledger-feedback" role="alert">
    <span>{error}</span><Button variant="ghost" size="sm" scene={scene} onClick={() => void reload()}>{t('commonRetry')}</Button>
  </div>;

  const pinnedAllocation = allocationAvailable && v2.visibleReceipts.length > 0 ? (
    <ShortageAllocationCard receipts={v2.visibleReceipts} drafts={v2.allocDrafts} savingReceiptId={v2.savingReceiptId}
      errorByReceiptId={v2.allocErrors} disabled={busy || loading} onStep={v2.onAllocationStep}
      onSaveReceipt={receipt => void v2.onSaveReceipt(receipt)} onOpenModal={() => setAllocationOpen(true)} />
  ) : null;

  const lineDetail = (line: ReconciliationLine, onLeave?: () => void) => <DesktopLedgerLineDetail
    key={`${line.requestId}:${currentFormal?.version?.id ?? 'draft'}`}
    line={line} day={line.eventDay} formal={currentFormal} frozen={frozen} task={currentTask} scope={scope}
    memberNames={assignmentEnabled ? memberNames : undefined}
    statusLabel={tasksLedgerStatusLabel(desktopLedgerStatus(line, currentFormal), locale)}
    draftWritable={Boolean(currentFormal) && !frozen && !loading && !error} busy={busy || loading}
    transferDays={calendar.flatMap(value => value && value !== line.eventDay ? [value] : [])}
    feedback={rowFeedback} onSave={saveDraft} onRecord={savePurchase} onSubmit={submitFormal} quickPrice={kind === 'price'}
    onOpenTask={currentTask ? () => { onLeave?.(); onOpenTask(currentTask.row.taskId); } : undefined}
    onPrevious={previous ? () => stepPrevious() : undefined} onNext={next ? () => stepNext() : undefined} position={position} />;

  const dialogs = <ReconciliationDialogs
    scope={scope} tasks={tasks} taskMap={taskMap} mobile={mobile} theme={theme} report={report} settleScope={settleScope}
    selectedDay={selectedDay} dayLabel={scopeDayLabel}
    dayReport={dayReport} versionId={versionId} busy={busy} loading={loading} unavailable={Boolean(error)}
    settlementOpen={settlementOpen} onSettlementOpenChange={setSettlementOpen} settlementFeedback={settlementFeedback}
    settlementBadge={settlementBadge} settlementBadgeFrozen={settlementBadgeFrozen}
    onOpenDay={openDay} onSelectVersion={id => setVersionSelection({ day: selectedDay ?? null, id })} onSubmitFormal={submitFormal}
    allocationAvailable={allocationAvailable} allocationOpen={allocationOpen} onAllocationOpenChange={setAllocationOpen}
    pendingAllocationCount={pendingAllocationCount} allocationRevision={JSON.stringify([revision, refreshKey])}
    allocationTaskIds={allocationTaskIds} onAllocationSaved={() => { reload(); return onRevision?.(); }}
    shareTarget={active ? shareTarget : null} onCloseShare={() => setShareTarget(null)} shareGroupTitle={shareGroupTitle}
    shareRows={shareRows} shareHasCustomerGroup={Boolean(shareGroup || shareDeckCard)} lineKind={lineKind}
    filters={isDeckShare ? DEFAULT_COMPARISON_FILTERS : filters} selectedHalls={selectedHalls}
    terms={isDeckShare ? [] : terms} purchaseStatus={isDeckShare ? 'all' : purchaseStatus}
    kind={isDeckShare ? 'all' : kind} categoryLabel={categoryLabel}
    assignmentEnabled={assignmentEnabled} assignees={isDeckShare ? [] : assignees} memberOptions={memberOptions} />;

  const subViewScopeControls = showDayFilter || showHallFilter ? <>
    {showDayFilter && <FilterPopoverSelect variant="chip" icon="calendar" scene={scene} searchable={calendar.length >= 6} allValue={all}
      allLabel={t('recAllEventDays')} ariaLabelPrefix={t('recDayFilterAria')} searchPlaceholder={t('recDaySearchPlaceholder')}
      searchAriaLabel={t('recDaySearchLabel')} listboxLabel={t('recDayListLabel')} emptySearchText={t('recDayEmpty')}
      value={dayValue} options={dayOptions} onChange={chooseDay} />}
    {showHallFilter && <FilterPopoverSelect multiple variant="chip" icon="building" scene={scene} ariaLabelPrefix={t('tmFiltHallAria')}
      searchPlaceholder={t('tmFiltHallSearchPlaceholder')} searchAriaLabel={t('tmFiltHallSearchLabel')} listboxLabel={t('tmFiltHallListLabel')}
      emptySearchText={t('tmFiltHallEmpty')} allLabel={t('tmFiltAllHalls')} values={selectedHalls} groups={hallFilterGroups}
      totalCount={dayScopedLines.length} onChange={chooseHalls} />}
  </> : undefined;
  const hallLabels = hallFilterGroups.flatMap(group => group.options).filter(option => selectedHalls.includes(option.value)).map(option => option.label);
  const subViewProps = { eventName: report?.eventName ?? t('recPurchaseReconcileTitle'), loaded: Boolean(report), loading, isMobile: mobile,
    scopeControls: subViewScopeControls, onBackToLedger: () => onSubTabChange?.('ledger') };
  const subView = subTab === 'ledger' ? null : <section className={mobile ? 'mobile-recon-page' : 'desktop-ledger'} aria-label={t('tmHeadingReconcile')}>
    {errorBanner}
    {subTab === 'summary' ? <ClientSummaryStudioPage {...subViewProps} scope={scope} dayLabel={scopeDayLabel} theme={theme}
      cards={v2.clientDeck} baseScopedLines={baseScoped} tasks={tasks} lineKind={lineKind}
      baseScopeChips={comparisonScopeLabels({ customer: 'all', hall: selectedHalls, diff: 'all' })}
      onOpenPortalLinks={onOpenPortalLinks} focusCustomerKey={studioFocus.key} focusRequestNonce={studioFocus.nonce} />
      : <RunnerSettlementPage {...subViewProps} report={runnerReport} eventId={eventId} eventDay={selectedDay ?? null}
        scopeLabel={[scopeDayLabel, ...hallLabels].join(' · ')} onInspectBooth={inspectFromRunner} />}
  </section>;

  if (mobile && subView) return subView;
  if (mobile) {
    const confirmError = confirmFailed && feedback?.error && feedback.taskId === confirmFailed.taskId
      ? { requestId: confirmFailed.requestId, text: feedback.text } : undefined;
    const sheetOpen = mobileDetailOpen && Boolean(current);
    const pageFeedback = feedback && !confirmError && !(sheetOpen && rowFeedback) && !settlementFeedback ? feedback : undefined;
    const lineConfirmable = (line: ReconciliationLine) => {
      const formal = formalForDay(line.eventDay);
      return Boolean(allocationAvailable && formal && !desktopLedgerIsFrozen(line, formal) && !error
        && line.taskId && line.purchaseId && (!line.recorderId || line.proposal)
        && (line.proposal ? line.proposal.amountMinor : line.actualMinor) !== null);
    };
    const confirmInline = async (line: ReconciliationLine) => {
      if (confirming || !line.taskId || !line.purchaseId) return;
      setConfirming(line.requestId); setConfirmFailed(null);
      const saved = await saveDraft({ type: 'confirm', taskId: line.taskId, purchaseId: line.purchaseId, reviewRevision: line.reviewRevision });
      setConfirming(null);
      if (!saved) setConfirmFailed({ requestId: line.requestId, taskId: line.taskId });
    };
    return <section className="mobile-recon-page" aria-label={t('tmHeadingReconcile')}>
      <DesktopReconciliationMobileView
        loaded={Boolean(report)} loading={loading} error={error} onRetry={() => void reload()} feedback={pageFeedback}
        actualMinor={overviewStats.actual} scopeLabel={scopeDayLabel}
        countLabel={countLabel} metrics={{ unrecorded: overviewStats.unrecordedCount, pendingPrice: overviewStats.pendingPriceCount, diff: overviewStats.diffCount }}
        settlementBadge={settlementBadge} settlementBadgeFrozen={settlementBadgeFrozen} onOpenSettlement={() => setSettlementOpen(true)}
        canShare={Boolean(report) && orderedRows.length > 0} onShareVisible={() => setShareTarget({ kind: 'visible' })}
        pendingAllocationCount={pendingAllocationCount}
        onOpenAllocation={allocationAvailable ? () => setAllocationOpen(true) : undefined}
        pinnedAllocation={pinnedAllocation} clientCardByKey={clientCardByKey}
        query={query} onQueryChange={value => { resetIndex(); setQuery(value); }}
        commentSearchLoading={commentSearch.loading} commentSearchError={Boolean(commentSearch.error)} onRetryCommentSearch={commentSearch.retry}
        kind={kind} queueCounts={queueCounts} onQueue={chooseQueue} groupBy={groupBy} onGroupBy={chooseGroupBy}
        dayFilter={showDayFilter ? { value: dayValue, allValue: all, options: dayOptions, onChange: chooseDay } : undefined}
        hallFilter={showHallFilter ? { values: selectedHalls, groups: hallFilterGroups, totalCount: dayScopedLines.length, onChange: chooseHalls } : undefined}
        memberFilter={memberFilter}
        customerFilter={{ values: selectedCustomers, options: filterOptions.customers, totalCount: baseScoped.length,
          onChange: customer => { resetIndex(); setFilters(prev => ({ ...prev, customer })); } }}
        diff={filters.diff} onDiff={diff => { resetIndex(); setFilters(prev => ({ ...prev, diff })); }}
        purchaseStatus={purchaseStatus} onPurchaseStatus={choosePurchaseStatus}
        filtersDirty={filtersDirty || purchaseStatus !== 'all'} onResetFilters={() => { resetFilters(); setPurchaseStatus('all'); }}
        groups={groups} lineStatus={line => desktopLedgerStatus(line, formalForDay(line.eventDay))} lineConfirmable={lineConfirmable}
        confirmingId={confirming} confirmBlocked={busy || loading || Boolean(confirming)} confirmError={confirmError}
        onConfirm={line => void confirmInline(line)} onDismissConfirmError={() => setConfirmFailed(null)}
        onOpenLine={selectRow} openRequestId={sheetOpen ? current?.requestId : undefined}
        onShareGroup={key => setShareTarget({ kind: 'customer', key, source: 'ledger' })} emptyText={emptyText}
        emptyAction={showAllQueueAction ? { label: t('recViewInAllLedger', { count: allQueueForPurchaseStatusCount }), onClick: () => chooseQueue('all') } : undefined} />
      {dialogs}
      <MobileBottomSheet open={sheetOpen} title={current ? t('recSheetLedgerReviewWithCode', { code: displayCode(current.boothCode) || t('commonUnlocatedBooth') }) : t('recSheetLedgerReview')}
        scene="expressive" className="mobile-recon-sheet" onClose={() => setMobileDetailOpen(false)}>
        {current && lineDetail(current, () => setMobileDetailOpen(false))}
      </MobileBottomSheet>
    </section>;
  }

  return <>
    {subView}
    <div hidden={Boolean(subView)} inert={Boolean(subView)}>
      <section className="desktop-ledger" aria-label={t('recDesktopRegionAria')}>
    <ReconciliationTopbar loaded={Boolean(report)} kpiSlots={v2.kpiSlots} kpiCollapsed={v2.kpiCollapsed} kpiOptions={v2.kpiOptions}
      isKpiCustomized={v2.isKpiCustomized} onSelectKpiSlot={v2.onSelectKpiSlot} onReorderKpiSlots={v2.onReorderKpiSlots}
      onRemoveKpiSlot={v2.onRemoveKpiSlot} onAddKpiSlot={v2.onAddKpiSlot} onCollapsedKpiChange={v2.onCollapsedKpiChange} onResetKpiSlots={v2.onResetKpiSlots}
      showDayFilter={showDayFilter} dayValue={dayValue} dayOptions={dayOptions} daySearchable={calendar.length >= 6} onDayChange={chooseDay}
      showHallFilter={showHallFilter} selectedHalls={selectedHalls} dayScopedCount={dayScopedLines.length} hallFilterGroups={hallFilterGroups} onHallsChange={chooseHalls}
      memberFilter={memberFilter} selectedCustomers={selectedCustomers} customerOptions={filterOptions.customers}
      baseScopedCount={baseScoped.length} onCustomersChange={customer => { resetIndex(); setFilters(prev => ({ ...prev, customer })); }}
      diff={filters.diff} onDiffChange={diff => { resetIndex(); setFilters(prev => ({ ...prev, diff })); }}
      filtersDirty={filtersDirty} onResetFilters={resetFilters}
      allocationAvailable={allocationAvailable} pendingAllocationCount={pendingAllocationCount} onOpenAllocation={() => setAllocationOpen(true)}
      canShareVisible={Boolean(report) && orderedRows.length > 0} onShareVisible={() => setShareTarget({ kind: 'visible' })}
      settlementBadge={settlementBadge} settlementBadgeFrozen={settlementBadgeFrozen} onOpenSettlement={() => setSettlementOpen(true)} />
    {errorBanner}
    {feedback && !rowFeedback && !settlementFeedback && <p className={feedback.error ? 'task-management-inline-error' : 'task-management-success'}
      role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
    {pinnedAllocation}
    {dialogs}

    <div className="desktop-ledger-grid">
      <ReconciliationQueueSidebar loaded={Boolean(report)} kind={kind} queueCounts={queueCounts} onChooseQueue={chooseQueue}
        purchaseStatus={purchaseStatus} purchaseStatusCounts={purchaseStatusCounts} onChoosePurchaseStatus={choosePurchaseStatus} />
      <ReconciliationLedgerList query={query} onQueryChange={value => { resetIndex(); setQuery(value); }}
        groupBy={groupBy} onGroupByChange={chooseGroupBy} commentSearchLoading={commentSearch.loading}
        commentSearchError={Boolean(commentSearch.error)} onRetryCommentSearch={commentSearch.retry}
        categoryLabel={categoryLabel} loading={loading} loaded={Boolean(report)} countLabel={countLabel}
        groups={groups} clientCardByKey={clientCardByKey} orderedCount={orderedRows.length} current={current}
        formalForDay={formalForDay} linePurchaseContext={linePurchaseContext} onSelectRow={selectRow} taskMap={taskMap} scope={scope}
        onShareGroup={key => setShareTarget({ kind: 'customer', key, source: 'ledger' })} onOpenClientStudio={openClientStudio} emptyText={emptyText}
        showAllQueueAction={showAllQueueAction} allQueueForPurchaseStatusCount={allQueueForPurchaseStatusCount}
        onShowAllQueue={() => chooseQueue('all')} />
      <aside ref={detailRef} className="desktop-ledger-surface desktop-ledger-detail" aria-label={t('recCurrentDetailAria')}>
        {current ? lineDetail(current)
          : <div className="desktop-ledger-detail-empty"><h2>{t('recDetailHeading')}</h2><p className="desktop-ledger-empty">{t('recDetailEmptyPrompt')}</p></div>}
      </aside>
    </div>
  </section>
    </div>
  </>;
}
