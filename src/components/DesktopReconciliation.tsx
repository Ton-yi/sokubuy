import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Boxes, CalendarCheck, ImageDown, ListTodo, LockKeyhole, RotateCcw, Search, ShoppingBag, User, X,
} from 'lucide-react';
import { ledgerBoothLabel, ledgerMoney, ledgerResultLabels, type ReconciliationLine } from '../lib/field-reconciliation.ts';
import { formalDayLabel } from '../lib/field-formal-settlement.ts';
import {
  DEFAULT_DESKTOP_QUEUE_KIND, desktopLedgerIsFrozen, desktopLedgerMatchesPurchaseStatus, desktopLedgerMatchesQueue,
  desktopLedgerPurchaseStatus, desktopLedgerStatus, desktopPurchaseStatusFilters, desktopPurchaseStatusLabel,
  desktopQueueKinds, type DesktopPurchaseStatusFilter, type DesktopQueueKind,
} from '../lib/desktop-reconciliation.ts';
import {
  DEFAULT_COMPARISON_FILTERS, classifyComparison, comparisonDiffLabels, comparisonFilterOptions, comparisonFromLedgerLine,
  comparisonScopeLabels, isComparisonFiltersClean, matchesComparisonFilters, normalizeComparisonKeys,
  type ComparisonDiffFilter, type ComparisonFilters,
} from '../lib/comparison-filters.ts';
import {
  buildReconciliationMetricSlots, flattenReconciliationGroups, formatSignedYenDelta, groupReconciliationItems,
  reconciliationGroupByOptions, reconciliationGroupItemFromLedgerLine, reconciliationLineDelta,
  reconciliationQuantityDiffKind, summarizeReconciliationItems,
  type ReconciliationAnomalyKind, type ReconciliationGroup, type ReconciliationGroupBy, type ReconciliationMetricSlot,
} from '../lib/reconciliation-grouped-view.ts';
import { summaryRowsFromLedgerLines } from '../lib/reconciliation-summary-image.ts';
import type { SummaryThumbnailSource } from '../lib/reconciliation-summary-thumbnails.ts';
import { taskBoothPhoto, taskCatalogImages } from '../lib/field-task-images.ts';
import { useAppearance } from '../lib/use-appearance.ts';
import { matchesTaskSearch, taskSearchTerms } from '../lib/field-task-search.ts';
import type { ManagedTask, TaskManagementScope } from '../lib/task-management.ts';
import {
  buildVenueHallFilterGroups, shouldShowDayFilter, shouldShowHallFilter,
} from '../lib/task-management-filters.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../ui/index.ts';
import { useTasksMessages, tasksGroupModeLabel, tasksLedgerStatusLabel, tasksPurchaseStatusLabel, tasksQueueKindLabel } from '../i18n/tasks.ts';
import type { SupportedLocale } from '../i18n/index.ts';
import { DesktopLedgerLineDetail } from './DesktopLedgerActions.tsx';
import { DesktopAllocationModal, DesktopSettlementModal } from './DesktopReconciliationModals.tsx';
import DesktopReconciliationMobileView from './DesktopReconciliationMobileView.tsx';
import { BoothInfoLink } from './FieldSettlementReview.tsx';
import { MobileBottomSheet } from './MobileBottomSheet.tsx';
import ReconciliationShareSheet from './ReconciliationShareSheet.tsx';
import FilterPopoverSelect from './FilterPopoverSelect.tsx';
import ReconciliationCustomerSelect from './ReconciliationCustomerSelect.tsx';
import { useDesktopLedgerSelection, useDesktopReconciliation } from './useDesktopReconciliation.ts';
import { useFieldTaskCommentSearch } from './useFieldTaskCommentSearch.ts';
import './desktop-reconciliation.css';

type Props = {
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
  onOpenPortalLinks?: () => void;
};

const MOBILE_QUERY = '(max-width: 859px)';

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

type ShareTarget = { kind: 'visible' } | { kind: 'customer'; key: string };

const all = 'all';
const undated = 'undated';
const unassigned = 'unassigned';
const noMembers: ReadonlyMap<string, string> = new Map();
const collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
const hallKey = (venue: string | null, hall: string | null) => JSON.stringify([venue ?? '', hall ?? '']);
const diffFilters: readonly ComparisonDiffFilter[] = ['all', 'diff-only', 'identical'];
const anomalyTones: Record<ReconciliationAnomalyKind, 'warn' | 'danger' | 'info'> = {
  pending_allocation: 'warn',
  pending_correction: 'info',
  pending_price: 'warn',
  pending_review: 'info',
  shortage: 'warn',
  overbuy: 'info',
  diff: 'warn',
  unrecorded: 'danger',
};

function compareLines(a: ReconciliationLine, b: ReconciliationLine) {
  return collator.compare(a.eventDay ?? '', b.eventDay ?? '') || collator.compare(a.venueName ?? '', b.venueName ?? '')
    || collator.compare(a.hallName ?? '', b.hallName ?? '') || collator.compare(a.boothCode, b.boothCode)
    || collator.compare(a.itemName, b.itemName) || a.requestId.localeCompare(b.requestId);
}

function deltaTone(delta: bigint | null) {
  if (delta === null) return undefined;
  return delta > 0n ? 'positive' : delta < 0n ? 'negative' : undefined;
}

function localizeAnomalyLabel(
  group: ReconciliationGroup<ReconciliationLine>,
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

function localizeMetricSlot(
  slot: ReconciliationMetricSlot,
  stats: ReturnType<typeof summarizeReconciliationItems>,
  loading: boolean,
  locale: SupportedLocale,
  t: ReturnType<typeof useTasksMessages>['t'],
): ReconciliationMetricSlot {
  if (locale === 'zh-CN') return slot;
  const loadingCaption = `${t('recReadingShort')}…`;
  switch (slot.metricKey) {
    case 'planned':
      return {
        ...slot,
        label: t('tmvPlannedBudget'),
        tag: t('fsrOriginalPlan'),
        caption: loading ? loadingCaption : stats.plannedUnknown > 0 ? t('fsrUnknownAmountCount', { count: stats.plannedUnknown }) : t('tmvPlannedAllKnown'),
      };
    case 'actual':
      return {
        ...slot,
        label: t('dlaActualPaidLabel'),
        tag: t('fsrActualRecordHeading'),
        caption: loading ? loadingCaption : stats.actualUnknown > 0 ? t('fsrUnknownAmountCount', { count: stats.actualUnknown }) : t('recActualSubtotal'),
      };
    case 'delta':
      return {
        ...slot,
        label: t('dlaActualDiff'),
        tag: t('dlaPlanHeading'),
        caption: loading ? loadingCaption : stats.deltaUnknown > 0 ? t('fsrUnknownAmountCount', { count: stats.deltaUnknown }) : t('dlaCorrectionAmount'),
      };
    case 'pending':
      return {
        ...slot,
        label: t('enumLedgerStatusPendingVerify'),
        tag: t('fsrSettlementShort'),
        formattedValue: loading ? '—' : t('recCountItems', { items: stats.pendingCount }),
        caption: loading ? loadingCaption : stats.pendingCount === 0 ? t('recNoPendingInQueue') : t('recTodoQueueAria'),
      };
    case 'diff_count':
      return {
        ...slot,
        label: t('enumDiffDifferent'),
        tag: t('fsrOriginalPlan'),
        formattedValue: loading ? '—' : t('recCountItems', { items: stats.diffCount }),
        caption: loading ? loadingCaption : stats.diffCount === 0 ? t('enumDiffSame') : t('dlaActualDiff'),
      };
    case 'pending_price':
      return {
        ...slot,
        label: t('commonPendingPrice'),
        tag: t('enumQueuePrice'),
        formattedValue: loading ? '—' : t('recCountItems', { items: stats.pendingPriceCount }),
        caption: loading ? loadingCaption : stats.pendingPriceCount === 0 ? t('recNoPendingInQueue') : t('commonPendingPrice'),
      };
    case 'pending_review':
      return {
        ...slot,
        label: t('enumLedgerStatusPendingVerify'),
        tag: t('fsrSettlementShort'),
        formattedValue: loading ? '—' : t('recCountItems', { items: stats.pendingReviewCount }),
        caption: loading ? loadingCaption : stats.pendingReviewCount === 0 ? t('recNoPendingInQueue') : t('enumLedgerStatusPendingVerify'),
      };
    case 'unrecorded':
      return {
        ...slot,
        label: t('enumLedgerStatusPendingRecord'),
        tag: t('commonStatusPending'),
        formattedValue: loading ? '—' : t('recCountItems', { items: stats.unrecordedCount }),
        caption: loading ? loadingCaption : stats.unrecordedCount === 0 ? t('recNoPendingInQueue') : t('enumLedgerStatusPendingRecord'),
      };
    case 'completion_rate':
      return {
        ...slot,
        label: t('tmvPurchaseProgress'),
        tag: t('tmvPurchaseProgress'),
        caption: loading ? loadingCaption : `${stats.recordedCount} / ${stats.totalCount}`,
      };
    default:
      return slot;
  }
}

/** One flat KPI cell. `onCycle` is reserved for click-to-cycle between `slot.cycleCandidates`. */
function MetricSlot({ slot, onCycle }: { slot: ReconciliationMetricSlot; onCycle?: (slotId: string) => void }) {
  const { t } = useTasksMessages();
  const cyclable = Boolean(onCycle) && slot.cycleCandidates.length > 1;
  const value = <span className={slot.mono ? 'ui-mono' : 'ui-num'}>{slot.formattedValue}</span>;
  return <div className="desktop-ledger-metric" data-slot-id={slot.slotId} data-metric-key={slot.metricKey}
    data-tone={slot.tone} data-cyclable={cyclable || undefined}>
    <dt>
      <span className="desktop-ledger-metric-label">{slot.label}</span>
      {slot.tag && <span className="desktop-ledger-metric-tag">{slot.tag}</span>}
    </dt>
    <dd className="desktop-ledger-metric-value">
      {cyclable && onCycle
        ? <button type="button" className="desktop-ledger-metric-cycle" onClick={() => onCycle(slot.slotId)}
          aria-label={t('recMetricToggleAria', { label: slot.label, value: slot.formattedValue })}>{value}</button>
        : value}
    </dd>
    {slot.caption && <dd className="desktop-ledger-metric-caption">{slot.caption}</dd>}
  </div>;
}

function DeltaBadge({ delta }: { delta: bigint | null }) {
  if (delta === null || delta === 0n) return null;
  return <span className="desktop-ledger-delta ui-mono" data-tone={deltaTone(delta)}>{formatSignedYenDelta(delta)}</span>;
}

function GroupHeader({ group, canShare, onShare }: {
  group: ReconciliationGroup<ReconciliationLine>;
  canShare: boolean;
  onShare: () => void;
}) {
  const { locale, t } = useTasksMessages();
  const primaryKind = group.anomalies.length > 0 ? group.anomalies[0] : undefined;
  const anomalyLabel = localizeAnomalyLabel(group, locale, t);
  const anomaly = anomalyLabel && primaryKind
    ? <span className="desktop-ledger-anomaly" data-tone={anomalyTones[primaryKind]}>{anomalyLabel}</span>
    : null;
  const totals = <div className="desktop-ledger-group-totals">
    {anomaly}
    <span className="desktop-ledger-group-total ui-mono" title={t('recActualSubtotal')}>{ledgerMoney(group.actualMinor)}</span>
    <DeltaBadge delta={group.deltaMinor} />
  </div>;

  if (group.groupBy === 'booth') {
    const fallbackLocation = [group.hallName, group.eventDay].filter(Boolean).join(' · ');
    const localizedLocation = locale === 'zh-CN'
      ? (group.locationLabel ?? (fallbackLocation || null))
      : ([group.dayNumber ? t('commonDayNumbered', { index: group.dayNumber }) : null, group.venueName?.trim() || null, group.hallName?.trim() || null]
        .filter(Boolean).join(' · ') || fallbackLocation || null);
    return <header className="desktop-ledger-group-head" data-group-by="booth">
      <div className="desktop-ledger-group-id">
        <h3 className="desktop-ledger-group-title">
          <span className="desktop-ledger-group-code ui-mono">{group.boothCode ?? t('commonUnlocatedBooth')}</span>
          {group.boothName && <span className="desktop-ledger-group-name">{group.boothName}</span>}
        </h3>
        <BoothInfoLink url={group.boothInfoUrl} label={group.boothName ?? group.title} />
        {localizedLocation && <small className="desktop-ledger-group-location ui-num">{localizedLocation}</small>}
      </div>
      {totals}
    </header>;
  }

  const groupTitle = group.customerName ?? t('commonUnspecifiedCustomer');
  return <header className="desktop-ledger-group-head" data-group-by="customer">
    <div className="desktop-ledger-group-id">
      <span className="desktop-ledger-group-avatar" aria-hidden="true"><User size={13} /></span>
      <h3 className="desktop-ledger-group-title">
        <span className="desktop-ledger-group-name" data-unassigned={group.customerName === null || undefined}>{groupTitle}</span>
      </h3>
      <small className="desktop-ledger-group-location ui-num">{t('recCountItems', { items: group.itemCount })}</small>
    </div>
    <div className="desktop-ledger-group-totals">
      {anomaly}
      <span className="desktop-ledger-group-total ui-mono">{ledgerMoney(group.actualMinor)}</span>
      <DeltaBadge delta={group.deltaMinor} />
      <Button variant="ghost" size="sm" scene="crisp" className="desktop-ledger-group-share" disabled={!canShare}
        aria-label={t('recGenerateLongImageAria', { title: groupTitle })} onClick={onShare}>
        <ImageDown size={14} aria-hidden="true" /><span>{t('recLongImageBtn')}</span>
      </Button>
    </div>
  </header>;
}

function QuantityCell({ line }: { line: ReconciliationLine }) {
  const { t } = useTasksMessages();
  const effectiveQty = line.proposal ? line.proposal.quantity : line.quantity;
  if (line.boothExpenseId) return <span className="desktop-ledger-qty-tag">{t('recBoothFeeTag')}</span>;
  if (line.unallocatedItemId) {
    return <span className="desktop-ledger-qty-tag ui-num" data-kind="unallocated">{t('recUnallocatedTimes', { qty: effectiveQty ?? '—' })}</span>;
  }
  if (line.boothPricing?.pendingAllocation) {
    return <span className="desktop-ledger-qty-alloc">
      <span className="desktop-ledger-qty-alloc-badge">{t('commonPendingAllocation')}</span>
      <small className="ui-num">{t('recOriginalQty', { qty: line.quantityRequested })}</small>
    </span>;
  }
  const qtyDiff = reconciliationQuantityDiffKind(line.quantityRequested, effectiveQty);
  if (qtyDiff === 'pending') {
    return <span className="desktop-ledger-qty-pending ui-num">{t('recOriginalPendingRecord', { qty: line.quantityRequested })}</span>;
  }
  return <span className="desktop-ledger-qty-pill ui-mono" data-qty-diff={qtyDiff}
    title={t('recOriginalVsActual', { req: line.quantityRequested, actual: effectiveQty ?? '—' })}>
    <span>{line.quantityRequested}</span>
    <span className="desktop-ledger-qty-arrow" aria-hidden="true">→</span>
    <span>{effectiveQty ?? '—'}</span>
    {(line.proposal?.resultStatus ?? line.resultStatus) === 'partial' && <small>{t('commonStatusPartial')}</small>}
  </span>;
}

function MoneyCell({ line }: { line: ReconciliationLine }) {
  const { t } = useTasksMessages();
  const delta = reconciliationLineDelta(line.plannedMinor, line.actualMinor, line.correctionMinor);
  const proposed = line.proposal && line.proposal.amountMinor !== line.actualMinor ? line.proposal.amountMinor : undefined;
  return <>
    <span className="desktop-ledger-money ui-mono">{ledgerMoney(line.actualMinor)}</span>
    {proposed !== undefined && <small className="desktop-ledger-money-proposal ui-mono">{t('recCorrectionArrow')} {ledgerMoney(proposed)}</small>}
    <DeltaBadge delta={delta} />
  </>;
}

export default function DesktopReconciliation({ scope, days, tasks, assignmentEnabled = true, memberNames = noMembers, day, halls, selectedTaskId, onDayChange, onHallsChange,
  onSelectTask, onOpenTask, revision, onRevision, active = true, refreshKey, isMobile, focusRequestKey, onOpenPortalLinks }: Props) {
  const { locale, t } = useTasksMessages();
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
  const [shareTarget, setShareTarget] = useState<ShareTarget | null>(null);
  const { theme } = useAppearance();
  const hallFilterId = useId();
  const dayFilterId = useId();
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
    { selectedHalls, unlocatedLabel: t('commonUnlocatedHall') },
  ), [dayScopedLines, tasks, selectedDay, selectedHalls, t]);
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
  const memberOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const line of baseScoped) {
      const task = line.taskId ? taskMap.get(line.taskId) : undefined;
      if (!task) continue;
      const ids = task.state.assigneeIds;
      for (const id of ids?.length ? ids : [unassigned]) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [
      { value: unassigned, label: t('commonUnassigned'), count: counts.get(unassigned) ?? 0 },
      ...[...new Set([...memberNames.keys(), ...counts.keys(), ...assignees])]
        .filter(id => id !== unassigned)
        .map(id => ({ value: id, label: memberNames.get(id) ?? t('commonMember'), count: counts.get(id) ?? 0 }))
        .sort((a, b) => collator.compare(a.label, b.label)),
    ];
  }, [baseScoped, taskMap, memberNames, assignees, t]);
  const matchesAssignees = (line: ReconciliationLine) => {
    if (!assignmentEnabled || !assignees.length) return true;
    const task = line.taskId ? taskMap.get(line.taskId) : undefined;
    if (!task) return false;
    const ids = task.state.assigneeIds;
    return ids?.length ? ids.some(id => assignees.includes(id)) : assignees.includes(unassigned);
  };
  const maxPriceFor = (line: ReconciliationLine) => line.taskId ? taskMap.get(line.taskId)?.row.maxUnitPriceMinor ?? null : null;
  // The hall dimension stays with the workspace's own hall selector above; customer and difference apply here.
  const lineKind = (line: ReconciliationLine) => classifyComparison(comparisonFromLedgerLine(line, maxPriceFor(line))).kind;
  const lineGroupItem = (line: ReconciliationLine) => reconciliationGroupItemFromLedgerLine(line, {
    formal: formalForDay(line.eventDay),
    comparisonKind: lineKind(line),
    maxUnitPriceMinor: maxPriceFor(line),
  });
  const lineMatchesFilters = (line: ReconciliationLine) => matchesComparisonFilters(
    { customerName: line.customerName, venueName: line.venueName, hallName: line.hallName, kind: lineKind(line) }, { ...filters, hall: all });
  const filterOptions = useMemo(() => {
    const raw = comparisonFilterOptions(baseScoped, filters);
    if (locale === 'zh-CN') return raw;
    return {
      ...raw,
      customers: raw.customers.map(option => option.value === 'none' ? { ...option, label: t('commonUnspecifiedCustomer') } : option),
    };
  }, [baseScoped, filters, locale, t]);
  const scoped = baseScoped.filter(line => lineMatchesFilters(line) && matchesAssignees(line));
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

  // Overview KPIs follow the day/hall scope only; grouping follows every active filter and the queue.
  const overviewStats = summarizeReconciliationItems(baseScoped.map(lineGroupItem));
  const metricSlots = buildReconciliationMetricSlots(overviewStats, { loading: !report })
    .map(slot => localizeMetricSlot(slot, overviewStats, !report, locale, t));
  const pendingAllocationCount = overviewStats.pendingAllocationReceiptCount;
  const groups = groupReconciliationItems(rows.map(lineGroupItem), groupBy);
  const orderedRows = flattenReconciliationGroups(groups);
  const rowIndex = new Map(orderedRows.map((line, index) => [line.requestId, index]));

  const { current, previous, next, position, chooseLine, stepPrevious, stepNext, resetIndex } =
    useDesktopLedgerSelection({ rows: orderedRows, selectedTaskId, onSelectTask });
  const currentFormal = current && formalForDay(current.eventDay);
  const currentTask = current?.taskId ? taskMap.get(current.taskId) : undefined;
  const frozen = Boolean(current && desktopLedgerIsFrozen(current, currentFormal));
  const categoryLabel = tasksQueueKindLabel(kind, locale);
  const dayFormal = selectedDay === undefined ? undefined : formalForDay(selectedDay);
  const settleScope = dayFormal ?? report;
  const dayReport = settleScope && selectedDay !== undefined ? {
    eventName: settleScope.version?.eventName ?? settleScope.eventName,
    revision: settleScope.revision,
    lines: lines.filter(line => line.eventDay === selectedDay),
  } : undefined;
  const dayLabelFor = (value: string | null) => {
    if (locale === 'zh-CN') return formalDayLabel(value, value ? days.indexOf(value) + 1 : undefined);
    if (!value) return t('recUndatedEventDay');
    const index = days.indexOf(value) + 1;
    return index > 0 ? t('commonDayNumberedWithDate', { index, date: value }) : value;
  };
  const diffLabelFor = (value: ComparisonDiffFilter) => locale === 'zh-CN'
    ? comparisonDiffLabels[value]
    : value === 'all' ? t('enumDiffAll') : value === 'diff-only' ? t('enumDiffDifferent') : t('enumDiffSame');
  const resultLabelFor = (status: NonNullable<ReconciliationLine['resultStatus']>) => locale === 'zh-CN'
    ? ledgerResultLabels[status]
    : status === 'purchased' ? t('commonStatusPurchased')
      : status === 'partial' ? t('commonStatusPartial')
      : status === 'unavailable' ? t('commonStatusUnavailable')
      : t('fsrResultCancelShort');

  const selectedDayInfo = selectedDay !== undefined ? settleScope?.days.find(item => item.day === selectedDay) : undefined;
  const settledDayCount = report ? report.days.filter(item => Boolean(item.latestVersion)).length : 0;
  const settlementBadge = report
    ? selectedDay !== undefined
      ? selectedDayInfo?.latestVersion
        ? t('recDayVersionFrozen', { version: selectedDayInfo.latestVersion.version })
        : report.legacyFinalized ? t('recEventSettled') : t('recDrafting')
      : report.legacyFinalized
        ? t('recEventSettled')
        : report.days.length > 0 ? t('recDaysSettledRatio', { settled: settledDayCount, total: report.days.length }) : undefined
    : undefined;
  const settlementBadgeFrozen = Boolean(
    selectedDayInfo?.latestVersion || report?.legacyFinalized || (report && report.days.length > 0 && settledDayCount === report.days.length),
  );
  const allocationAvailable = active && !versionId;
  const filtersDirty = !isComparisonFiltersClean(filters) || selectedHalls.length > 0 || (assignmentEnabled && assignees.length > 0);

  useEffect(() => {
    if (active && !priorActive.current) pendingJump.current = selectedTaskId;
    priorActive.current = active;
    if (!active || !pendingJump.current || loading) return;
    const explicit = baseScoped.find(line => line.taskId === pendingJump.current);
    pendingJump.current = null;
    if (!explicit) return;
    if (mobile && focusRequestKey && focusRequestKey !== handledFocusKey.current) {
      handledFocusKey.current = focusRequestKey;
      setMobileDetailOpen(true);
    }
    if (!matchesAssignees(explicit)) setAssignees([]);
    if (!lineMatchesFilters(explicit)) setFilters(DEFAULT_COMPARISON_FILTERS);
    if (!desktopLedgerMatchesQueue(explicit, kind, formalForDay(explicit.eventDay))) setKind('all');
    if (!desktopLedgerMatchesPurchaseStatus(explicit, purchaseStatus, linePurchaseContext(explicit))) setPurchaseStatus('all');
    if (!searched.some(line => line.taskId === explicit.taskId)) setQuery('');
  }, [active, selectedTaskId, loading, baseScoped, kind, purchaseStatus, formalForDay, searched, filters, mobile, focusRequestKey]);

  useEffect(() => {
    if (!active) setMobileDetailOpen(false);
  }, [active]);

  useEffect(() => {
    if (mobileDetailOpen && !current) setMobileDetailOpen(false);
  }, [mobileDetailOpen, current]);

  function openDay(value: string | null | undefined) {
    setVersionSelection(undefined);
    resetIndex();
    onDayChange(value === undefined ? all : value ?? undated);
  }

  function selectRow(line: ReconciliationLine) {
    chooseLine(line, rowIndex.get(line.requestId));
    if (mobile) {
      setMobileDetailOpen(true);
      return;
    }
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

  function chooseGroupBy(value: ReconciliationGroupBy) {
    resetIndex();
    setGroupBy(value);
  }

  function resetFilters() {
    resetIndex();
    setFilters(DEFAULT_COMPARISON_FILTERS);
    setAssignees([]);
    if (selectedHalls.length > 0) onHallsChange([]);
  }

  const rowFeedback = feedback?.taskId && feedback.taskId === current?.taskId
    ? feedback.error ? { error: feedback.text } : { notice: feedback.text } : undefined;
  const settlementFeedback = settlementOpen && selectedDay !== undefined && settleScope && !feedback?.taskId ? feedback : undefined;

  const shareGroup = shareTarget?.kind === 'customer' ? groups.find(group => group.key === shareTarget.key) : undefined;
  const shareGroupTitle = shareGroup ? (shareGroup.customerName ?? t('commonUnspecifiedCustomer')) : undefined;
  const shareRows = shareTarget?.kind === 'customer' ? shareGroup?.items ?? [] : orderedRows;
  const countLabel = groups.length > 0 && groupBy === 'booth'
    ? t('recCountBoothsItems', { booths: groups.length, items: orderedRows.length })
    : groups.length > 0 ? t('recCountCustomersItems', { customers: groups.length, items: orderedRows.length }) : t('recCountItems', { items: orderedRows.length });
  const emptyText = loading && !report ? t('recLoadingLedger') : commentSearch.loading ? t('tmSearchingComments') : error && !report ? t('recLedgerUnavailable')
    : terms.length > 0 ? t('recNoSearchMatch')
    : purchaseStatus !== 'all'
      ? t('recEmptyStatusInScope', {
        scope: kind === 'all' ? t('recScopeCurrent') : t('recScopeQueue'),
        status: locale === 'zh-CN' ? desktopPurchaseStatusLabel(purchaseStatus) : tasksPurchaseStatusLabel(purchaseStatus, locale),
      })
    : kind === 'all' ? t('recNoLedgerInScope')
    : t('recNoPendingInQueue');
  const showAllQueueAction = kind !== 'all' && purchaseStatus !== 'all' && allQueueForPurchaseStatusCount > 0;
  const dayOptions = calendar.map(value => ({ value: value ?? undated, label: dayLabelFor(value), muted: value === null }));
  const memberFilter = assignmentEnabled && <FilterPopoverSelect multiple variant="chip" icon="users"
    scene={mobile ? 'expressive' : 'crisp'} ariaLabelPrefix={t('tmFiltAssigneeAria')} listboxLabel={t('tmFiltAssigneeListLabel')}
    allLabel={t('recAllAssignees')} values={assignees} options={memberOptions}
    onChange={ids => { resetIndex(); setAssignees(ids); }} />;
  const lineDetail = (line: ReconciliationLine, onLeave?: () => void) => <DesktopLedgerLineDetail
    key={`${line.requestId}:${currentFormal?.version?.id ?? 'draft'}`}
    line={line} day={line.eventDay} formal={currentFormal} frozen={frozen} task={currentTask} scope={scope} memberNames={assignmentEnabled ? memberNames : undefined}
    statusLabel={tasksLedgerStatusLabel(desktopLedgerStatus(line, currentFormal), locale)}
    draftWritable={Boolean(currentFormal) && !frozen && !loading && !error} busy={busy || loading}
    transferDays={calendar.flatMap(value => value && value !== line.eventDay ? [value] : [])}
    feedback={rowFeedback} onSave={saveDraft} onRecord={savePurchase} onSubmit={submitFormal} quickPrice={kind === 'price'}
    onOpenTask={currentTask ? () => { onLeave?.(); onOpenTask(currentTask.row.taskId); } : undefined}
    onPrevious={previous ? () => stepPrevious() : undefined}
    onNext={next ? () => stepNext() : undefined}
    position={position} />;

  const dialogs = <>
    <DesktopSettlementModal open={settlementOpen} onOpenChange={setSettlementOpen} report={report} settleScope={settleScope}
      selectedDay={selectedDay} dayLabel={selectedDay === undefined ? t('recAllEventDays') : dayLabelFor(selectedDay)}
      dayReport={dayReport} eventId={eventId} versionId={versionId} busy={busy} loading={loading} unavailable={Boolean(error)}
      feedback={settlementFeedback} settlementBadge={settlementBadge} settlementBadgeFrozen={settlementBadgeFrozen}
      onOpenDay={openDay} onSelectVersion={id => setVersionSelection({ day: selectedDay ?? null, id })} onSubmit={submitFormal} />

    {allocationAvailable && <DesktopAllocationModal open={allocationOpen} onOpenChange={setAllocationOpen}
      count={pendingAllocationCount} client={client} teamId={teamId} eventId={eventId} userId={userId} day={selectedDay}
      revision={JSON.stringify([revision, refreshKey])} taskIds={allocationTaskIds} onSaved={() => {
        reload();
        return onRevision?.();
      }} />}

    {shareTarget && (() => {
      const pickThumb = (row: ManagedTask['row']): SummaryThumbnailSource | null => {
        const image = taskCatalogImages(row)[0] ?? taskBoothPhoto(row);
        const path = image?.path?.trim() || undefined;
        const url = image?.url?.trim() || undefined;
        return path || url ? { path, url } : null;
      };
      const thumbByBooth = new Map<string, SummaryThumbnailSource>();
      for (const { row } of tasks) {
        const thumb = pickThumb(row);
        if (!thumb) continue;
        const key = JSON.stringify([row.eventDay ?? null, row.venueName || null, row.hallName || null, row.boothCode]);
        if (!thumbByBooth.has(key)) thumbByBooth.set(key, thumb);
      }
      const rowsWithMeta = summaryRowsFromLedgerLines(shareRows, lineKind).map((summaryRow, index) => {
        const line = shareRows[index];
        const task = line.taskId ? taskMap.get(line.taskId)?.row : undefined;
        const boothThumbnail = (task ? pickThumb(task) : null)
          ?? (summaryRow.boothKey ? thumbByBooth.get(summaryRow.boothKey) ?? null : null);
        return {
          ...summaryRow,
          confirmed: Boolean(line.recorderId && !line.proposal && !line.boothPricing?.pendingAllocation),
          boothThumbnail,
        };
      });
      return <ReconciliationShareSheet open variant={mobile ? 'mobile' : 'desktop'} onClose={() => setShareTarget(null)}
        title={shareGroupTitle ? t('recShareGroupTitle', { title: shareGroupTitle }) : undefined}
        mediaScope={scope} locale={locale}
        input={{
          eventName: report?.eventName ?? t('recPurchaseReconcileTitle'),
          dayLabel: selectedDay === undefined ? t('recAllEventDays') : selectedDay ?? t('recUndatedEventDay'), theme, locale,
          scopeChips: [...comparisonScopeLabels({ ...filters, customer: shareGroup ? all : filters.customer, hall: selectedHalls }, {
            search: terms.join(' '),
            purchase: purchaseStatus === 'all' ? undefined : t('recFilterPrefixStatus') + (locale === 'zh-CN' ? desktopPurchaseStatusLabel(purchaseStatus) : tasksPurchaseStatusLabel(purchaseStatus, locale)),
          }), ...(kind === 'all' ? [] : [{ key: 'queue', label: t('recFilterPrefixQueue') + categoryLabel }]),
          ...(assignmentEnabled && assignees.length ? [{ key: 'assignee', label: t('recFilterPrefixAssignee') + memberOptions
            .filter(member => assignees.includes(member.value)).map(member => member.label).join('、') }] : []),
          ...(shareGroupTitle ? [{ key: 'customer', label: t('recFilterPrefixCustomer') + shareGroupTitle, tone: 'accent' as const }] : [])],
          rows: rowsWithMeta, fileKey: eventId,
        }} />;
    })()}
  </>;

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
      const taskId = line.taskId;
      setConfirming(line.requestId);
      setConfirmFailed(null);
      const saved = await saveDraft({ type: 'confirm', taskId, purchaseId: line.purchaseId, reviewRevision: line.reviewRevision });
      setConfirming(null);
      if (!saved) setConfirmFailed({ requestId: line.requestId, taskId });
    };

    return <section className="mobile-recon-page" aria-label={t('tmHeadingReconcile')}>
      <DesktopReconciliationMobileView
        loaded={Boolean(report)} loading={loading} error={error} onRetry={() => void reload()} feedback={pageFeedback}
        actualMinor={overviewStats.actual}
        scopeLabel={selectedDay === undefined ? t('recAllEventDays') : dayLabelFor(selectedDay)} countLabel={countLabel}
        metrics={{ unrecorded: overviewStats.unrecordedCount, pendingPrice: overviewStats.pendingPriceCount, diff: overviewStats.diffCount }}
        settlementBadge={settlementBadge} settlementBadgeFrozen={settlementBadgeFrozen} onOpenSettlement={() => setSettlementOpen(true)}
        canShare={Boolean(report) && orderedRows.length > 0} onShareVisible={() => setShareTarget({ kind: 'visible' })}
        onOpenPortalLinks={onOpenPortalLinks}
        pendingAllocationCount={pendingAllocationCount}
        onOpenAllocation={allocationAvailable ? () => setAllocationOpen(true) : undefined}
        query={query} onQueryChange={value => { resetIndex(); setQuery(value); }}
        commentSearchLoading={commentSearch.loading} commentSearchError={Boolean(commentSearch.error)}
        onRetryCommentSearch={commentSearch.retry}
        kind={kind} queueCounts={new Map(desktopQueueKinds.map(([key]) => [key, queueRows.get(key)?.length ?? 0]))}
        onQueue={chooseQueue}
        groupBy={groupBy} onGroupBy={chooseGroupBy}
        dayFilter={showDayFilter ? { value: selectedDay === undefined ? all : selectedDay ?? undated, allValue: all, options: dayOptions,
          onChange: value => openDay(value === all ? undefined : value === undated ? null : value) } : undefined}
        hallFilter={showHallFilter ? { values: selectedHalls, groups: hallFilterGroups, totalCount: dayScopedLines.length,
          onChange: nextHalls => { resetIndex(); onHallsChange(nextHalls); } } : undefined}
        memberFilter={memberFilter}
        customerFilter={{ values: selectedCustomers, options: filterOptions.customers, totalCount: baseScoped.length,
          onChange: customer => { resetIndex(); setFilters(prev => ({ ...prev, customer })); } }}
        diff={filters.diff} onDiff={diff => { resetIndex(); setFilters(prev => ({ ...prev, diff })); }}
        purchaseStatus={purchaseStatus} onPurchaseStatus={choosePurchaseStatus}
        filtersDirty={filtersDirty || purchaseStatus !== 'all'}
        onResetFilters={() => { resetFilters(); setPurchaseStatus('all'); }}
        groups={groups}
        lineStatus={line => desktopLedgerStatus(line, formalForDay(line.eventDay))}
        lineConfirmable={lineConfirmable}
        confirmingId={confirming} confirmBlocked={busy || loading || Boolean(confirming)} confirmError={confirmError}
        onConfirm={line => void confirmInline(line)} onDismissConfirmError={() => setConfirmFailed(null)}
        onOpenLine={selectRow} openRequestId={sheetOpen ? current?.requestId : undefined}
        onShareGroup={key => setShareTarget({ kind: 'customer', key })}
        emptyText={emptyText}
        emptyAction={showAllQueueAction
          ? { label: t('recViewInAllLedger', { count: allQueueForPurchaseStatusCount }), onClick: () => chooseQueue('all') } : undefined} />
      {dialogs}
      <MobileBottomSheet open={sheetOpen} title={current ? t('recSheetLedgerReviewWithCode', { code: current.boothCode || t('commonUnlocatedBooth') }) : t('recSheetLedgerReview')}
        scene="expressive" className="mobile-recon-sheet" onClose={() => setMobileDetailOpen(false)}>
        {current && lineDetail(current, () => setMobileDetailOpen(false))}
      </MobileBottomSheet>
    </section>;
  }

  return <section className="desktop-ledger" aria-label={t('recDesktopRegionAria')}>
    <header className="desktop-ledger-topbar desktop-ledger-surface">
      <dl className="desktop-ledger-metric-strip" aria-label={t('recOverviewAria')} aria-busy={!report || undefined}>
        {metricSlots.map(slot => <MetricSlot key={slot.slotId} slot={slot} />)}
      </dl>
      <div className="desktop-ledger-toolbar" role="group" aria-label={t('recToolbarAria')}>
        <div className="desktop-ledger-toolbar-filters">
          {showDayFilter && <FilterPopoverSelect
            id={dayFilterId}
            variant="chip"
            scene="crisp"
            icon="calendar"
            className="desktop-ledger-day-filter"
            value={selectedDay === undefined ? all : selectedDay ?? undated}
            allValue={all}
            allLabel={t('recAllEventDays')}
            options={dayOptions}
            searchable={calendar.length >= 6}
            ariaLabelPrefix={t('recDayFilterAria')}
            searchPlaceholder={t('recDaySearchPlaceholder')}
            searchAriaLabel={t('recDaySearchLabel')}
            listboxLabel={t('recDayListLabel')}
            emptySearchText={t('recDayEmpty')}
            onChange={value => openDay(value === all ? undefined : value === undated ? null : value)}
          />}
          {showHallFilter && <FilterPopoverSelect
            id={hallFilterId}
            multiple
            variant="chip"
            scene="crisp"
            icon="building"
            values={selectedHalls}
            allLabel={t('tmFiltAllHalls')}
            totalCount={dayScopedLines.length}
            groups={hallFilterGroups}
            ariaLabelPrefix={t('tmFiltHallAria')}
            searchPlaceholder={t('tmFiltHallSearchPlaceholder')}
            searchAriaLabel={t('tmFiltHallSearchLabel')}
            listboxLabel={t('tmFiltHallListLabel')}
            emptySearchText={t('tmFiltHallEmpty')}
            onChange={nextHalls => {
              resetIndex();
              onHallsChange(nextHalls);
            }}
          />}
          {memberFilter}
          <ReconciliationCustomerSelect values={selectedCustomers} options={filterOptions.customers}
            totalCount={baseScoped.length}
            onChange={customer => { resetIndex(); setFilters(prev => ({ ...prev, customer })); }} />
          <SegmentedControl<ComparisonDiffFilter> className="desktop-ledger-diff-seg" data-diff={filters.diff}
            value={filters.diff} size="sm" scene="crisp" aria-label={t('recDiffAria')}
            onValueChange={diff => { resetIndex(); setFilters(prev => ({ ...prev, diff })); }}>
            {diffFilters.map(value => <SegmentedControlItem key={value} value={value}
              data-tone={value === 'diff-only' ? 'warn' : value === 'identical' ? 'ok' : undefined}>
              {diffLabelFor(value)}
            </SegmentedControlItem>)}
          </SegmentedControl>
          {filtersDirty && <button type="button" className="desktop-ledger-filter-reset" onClick={resetFilters}>
            <RotateCcw size={12} aria-hidden="true" /><span>{t('commonReset')}</span>
          </button>}
        </div>
        <div className="desktop-ledger-toolbar-actions">
          {allocationAvailable && pendingAllocationCount > 0 && <button type="button" className="desktop-ledger-alloc-button"
            aria-haspopup="dialog" aria-label={t('recPendingAllocBtnTitle', { count: pendingAllocationCount })} onClick={() => setAllocationOpen(true)}>
            <Boxes size={14} aria-hidden="true" />
            <span>{t('commonPendingAllocation')}</span>
            <span className="desktop-ledger-alloc-count ui-num" aria-hidden="true">{pendingAllocationCount}</span>
          </button>}
          <Button variant="secondary" size="sm" scene="crisp" className="desktop-ledger-share-btn" aria-haspopup="dialog"
            disabled={!report || orderedRows.length === 0} onClick={() => setShareTarget({ kind: 'visible' })}>
            <ImageDown size={15} aria-hidden="true" /><span>{t('recGenerateLongImageBtn')}</span>
          </Button>
          <Button variant="tonal" size="sm" scene="crisp" className="desktop-ledger-settlement-button" aria-haspopup="dialog"
            onClick={() => setSettlementOpen(true)}>
            <CalendarCheck size={15} aria-hidden="true" />
            <span>{t('recSettleByDayBtn')}</span>
            {settlementBadge && <span className="desktop-ledger-settlement-pill ui-num" data-frozen={settlementBadgeFrozen || undefined}>
              {settlementBadgeFrozen && <LockKeyhole size={11} aria-hidden="true" />}
              {settlementBadge}
            </span>}
          </Button>
        </div>
      </div>
      {filters.diff !== 'all' && <p className="desktop-ledger-topbar-hint" data-diff={filters.diff}>
        {t('recUnrecordedDiffNote')}
      </p>}
    </header>

    {error && <div className="task-management-inline-error desktop-ledger-feedback" role="alert">
      <span>{error}</span>
      <Button variant="ghost" size="sm" scene="crisp" onClick={() => void reload()}>{t('commonRetry')}</Button>
    </div>}
    {feedback && !rowFeedback && !settlementFeedback && <p className={feedback.error ? 'task-management-inline-error' : 'task-management-success'}
      role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}

    {dialogs}

    <div className="desktop-ledger-grid">
      <aside className="desktop-ledger-surface desktop-ledger-queue" aria-label={t('recTodoQueueAria')}>
        <section className="desktop-ledger-queue-section">
          <h2><ListTodo size={15} aria-hidden="true" />{t('recTodoQueueAria')}</h2>
          <div className="desktop-ledger-queue-list">
            {desktopQueueKinds.map(([key]) => <button key={key} type="button" data-kind={key} aria-pressed={key === kind}
              onClick={() => chooseQueue(key)}>
              <span>{tasksQueueKindLabel(key, locale)}</span>
              <strong className="ui-num">{report ? queueRows.get(key)?.length ?? 0 : '—'}</strong>
            </button>)}
          </div>
        </section>
        <hr className="desktop-ledger-queue-divider" aria-hidden="true" />
        <section className="desktop-ledger-queue-section desktop-ledger-queue-section--status">
          <div className="desktop-ledger-queue-section-head">
            <h2><ShoppingBag size={15} aria-hidden="true" />{t('tmFiltStatusLabel')}</h2>
            {purchaseStatus !== 'all' && <button type="button" className="desktop-ledger-queue-reset"
              onClick={() => choosePurchaseStatus('all')}>
              <RotateCcw size={11} aria-hidden="true" /><span>{t('commonReset')}</span>
            </button>}
          </div>
          <div className="desktop-ledger-queue-list desktop-ledger-queue-list--status">
            {desktopPurchaseStatusFilters.map(([key]) => <button key={key} type="button" data-status={key}
              aria-pressed={key === purchaseStatus} onClick={() => choosePurchaseStatus(key)}>
              <span className="desktop-ledger-queue-row-label">
                {key !== 'all' && <span className="desktop-ledger-queue-dot" aria-hidden="true" />}
                <span>{tasksPurchaseStatusLabel(key, locale)}</span>
              </span>
              <strong className="ui-num">{report ? purchaseStatusCounts.get(key) ?? 0 : '—'}</strong>
            </button>)}
          </div>
        </section>
      </aside>

      <div className="desktop-ledger-list">
        <div className="desktop-ledger-list-toolbar">
          <div className="desktop-ledger-search">
            <Search size={15} aria-hidden="true" />
            <input ref={searchRef} type="search" aria-label={t('recSearchLedgerAria')} placeholder={t('recSearchLedgerPlaceholder')}
              value={query} maxLength={180} onChange={event => {
                resetIndex();
                setQuery(event.target.value);
              }} />
            {query && <button type="button" className="desktop-ledger-search-clear" aria-label={t('filterPopClearSearch')} onClick={() => {
              setQuery('');
              searchRef.current?.focus();
            }}><X size={14} aria-hidden="true" /></button>}
          </div>
          <SegmentedControl<ReconciliationGroupBy> className="desktop-ledger-groupby" value={groupBy} size="sm" scene="crisp"
            aria-label={t('recGroupModeAria')} onValueChange={chooseGroupBy}>
            {reconciliationGroupByOptions.map(([value]) => <SegmentedControlItem key={value} value={value}>
              {tasksGroupModeLabel(value, locale)}
            </SegmentedControlItem>)}
          </SegmentedControl>
        </div>
        {commentSearch.error && <p className="desktop-ledger-search-feedback" role="status">
          <span>{t('recCommentSearchUnavailable')}</span>
          <Button variant="ghost" size="sm" scene="crisp" onClick={commentSearch.retry}>{t('commonRetry')}</Button>
        </p>}
        <section className="desktop-ledger-surface desktop-ledger-table-panel" aria-label={t('recListAria')}>
          <header className="desktop-ledger-table-head">
            <h2>{categoryLabel}</h2>
            <span className="desktop-ledger-count-pill ui-num" role="status">
              {loading && !report ? t('recReadingShort') : commentSearch.loading ? t('recCountSearchingComments', { count: countLabel }) : countLabel}
            </span>
          </header>
          {orderedRows.length > 0 && <div className="desktop-ledger-table-wrap"><div className="desktop-ledger-table-scroll">
            {groups.map(group => {
              const groupTitle = groupBy === 'customer' ? (group.customerName ?? t('commonUnspecifiedCustomer')) : group.title;
              return <section key={group.key} className="desktop-ledger-group" data-group-by={groupBy}
              data-anomaly={group.hasAnomaly || undefined}
              aria-label={groupBy === 'booth'
                ? t('recBoothGroupAria', { title: group.title, suffix: group.boothName ? ' · ' + group.boothName : '' })
                : t('recCustomerGroupAria', { title: groupTitle })}>
              <GroupHeader group={group} canShare={Boolean(report) && group.items.length > 0}
                onShare={() => setShareTarget({ kind: 'customer', key: group.key })} />
              <ul className="desktop-ledger-group-rows">
                {group.items.map(line => {
                  const selected = current === line;
                  const status = desktopLedgerStatus(line, formalForDay(line.eventDay));
                  const statusLabel = tasksLedgerStatusLabel(status, locale);
                  const purchase = desktopLedgerPurchaseStatus(line, linePurchaseContext(line));
                  const customer = line.customerName?.trim() || null;
                  const caption = [
                    line.boothExpenseId ? t('recBoothFeeItem') : line.unallocatedItemId ? t('recUnallocatedItem') : null,
                    groupBy === 'customer' ? line.boothName : null,
                    line.buyerName,
                    !line.boothExpenseId && line.resultStatus ? resultLabelFor(line.resultStatus) : null,
                  ].filter(Boolean).join(' · ');
                  return <li key={line.requestId} className="desktop-ledger-row" data-selected={selected || undefined}
                    onClick={event => {
                      if (event.defaultPrevented) return;
                      if (window.getSelection()?.toString()) return;
                      const target = event.target instanceof Element ? event.target : null;
                      if (target && target.closest('a, button:not(.desktop-ledger-row-button), input, select, textarea')) return;
                      selectRow(line);
                    }}>
                    <div className="desktop-ledger-row-main">
                      <div className="desktop-ledger-row-line">
                        {groupBy === 'customer' && <span className="desktop-ledger-row-booth">
                          <span className="desktop-ledger-row-booth-code ui-mono">{line.boothCode || t('commonUnlocatedBooth')}</span>
                          <BoothInfoLink url={line.boothInfoUrl} label={line.boothName ?? line.boothCode} />
                        </span>}
                        <button type="button" className="desktop-ledger-row-button" aria-current={selected || undefined}
                          aria-label={t('recViewLineAria', { booth: ledgerBoothLabel(line), item: line.itemName.trim() || t('commonPureBoothTask') })}
                          onClick={event => { event.stopPropagation(); selectRow(line); }}>
                          {line.itemName.trim() || t('commonPureBoothTask')}
                        </button>
                        {purchase && <span className="desktop-ledger-purchase-dot" data-status={purchase} aria-hidden="true" />}
                      </div>
                      {((groupBy === 'booth' && !line.boothExpenseId) || caption) && <div className="desktop-ledger-row-meta">
                        {groupBy === 'booth' && !line.boothExpenseId && <span className="desktop-ledger-row-customer"
                          data-empty={!customer || undefined}>
                          <User size={11} aria-hidden="true" />{customer ?? t('commonUnspecified')}
                        </span>}
                        {caption && <small>{caption}</small>}
                      </div>}
                    </div>
                    <div className="desktop-ledger-row-qty"><QuantityCell line={line} /></div>
                    <div className="desktop-ledger-row-money"><MoneyCell line={line} /></div>
                    <div className="desktop-ledger-row-status"><span className="desktop-ledger-status" data-status={status}>{statusLabel}</span></div>
                  </li>;
                })}
              </ul>
            </section>;
            })}
          </div></div>}
          {orderedRows.length === 0 && <div className="desktop-ledger-empty" role="status">
            <p>{emptyText}</p>
            {showAllQueueAction && (
              <Button variant="secondary" size="sm" scene="crisp" onClick={() => chooseQueue('all')}>
                {t('recViewInAllLedger', { count: allQueueForPurchaseStatusCount })}
              </Button>
            )}
          </div>}
        </section>
      </div>

      <aside ref={detailRef} className="desktop-ledger-surface desktop-ledger-detail" aria-label={t('recCurrentDetailAria')}>
        {current ? lineDetail(current)
          : <div className="desktop-ledger-detail-empty"><h2>{t('recDetailHeading')}</h2><p className="desktop-ledger-empty">{t('recDetailEmptyPrompt')}</p></div>}
      </aside>
    </div>
  </section>;
}
