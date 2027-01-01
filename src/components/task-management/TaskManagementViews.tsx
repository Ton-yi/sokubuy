import { useBoothCodeDisplay } from '../BoothCodeDisplay.ts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCheck, ChevronRight, ClipboardCheck, ExternalLink, RotateCw } from 'lucide-react';
import { purchaseFilters, type PurchaseFilter, type PurchaseStatusKey } from '../../lib/field-task-search.ts';
import { managedTaskStatus, type ManagedTask, type TaskManagementScope, type summarizeManagedTasks } from '../../lib/task-management.ts';
import { TASK_FILTER_NO_ASSIGNEE, TASK_FILTER_NO_DAY } from '../../lib/task-management-filters.ts';
import type { TaskManagementEditorMode } from '../../lib/task-management-ux.ts';
import type { TaskEntrySource } from '../../lib/task-entry-ux.ts';
import type { TweetAiApplyPayload } from '../TweetAiAutofillPanel.tsx';
import { openBoothInfoUrl, resolveBoothInfoUrl } from '../../lib/booth-info-url.ts';
import { executeFieldOperation, FieldWriteRejectedError, withFieldRequestDeadline } from '../../lib/field-operations.ts';
import { useAssigneeSelection } from '../useAssigneeSelection.ts';
import { operationId } from '../../lib/id.ts';
import type { EventMember } from '../../lib/member-operations.ts';
import { isTaskManagementConfirmed, type TaskManagementReview } from '../../lib/task-management-review.ts';
import { Button, SegmentedControl, SegmentedControlItem } from '../../ui/index.ts';
import BoothInfoUrlPopover from '../BoothInfoUrlPopover.tsx';
import { ledgerMoney } from '../../lib/field-reconciliation.ts';
import { resolveTaskManagementViewport, type ReviewFilter } from '../../lib/task-management-adaptive.ts';
import { TaskManagementMobileSummary } from '../TaskManagementMobileShell.tsx';
import {
  addKpiSlot,
  defaultKpiPanelPrefs,
  isKpiPanelPrefsCustomized,
  readKpiPanelPrefs,
  removeKpiSlot,
  reorderKpiSlots,
  replaceKpiSlotInList,
  writeKpiPanelPrefs,
  type KpiPanelPrefs,
} from '../../lib/reconciliation-workbench-v2.ts';
import { ReconciliationKpiStrip, type CustomKpiOption } from '../reconciliation/ReconciliationKpiStrip.tsx';
import { useReconciliationV2Copy } from '../reconciliation/reconciliation-v2-i18n.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import { getTasksTranslator, tasksPurchaseStatusLabel, useTasksMessages } from '../../i18n/tasks.ts';

export type TaskManagementSubPage = 'tasks' | 'reconciliation' | 'log';

export type DetailTab = 'edit' | 'comments' | 'history';
export type Editor = TaskManagementEditorMode;
export type EntryTarget = {
  day?: string | null;
  hallId?: string;
  boothId?: string;
  joinedBoothCode?: string;
  initialCustomer?: string;
  initialCustomerId?: string;
  entrySource?: TaskEntrySource;
  aiPrefill?: TweetAiApplyPayload;
};
export type EntryContext = EntryTarget & { key: number };
export type PendingSwitch = { label: string; run: () => void };
export const detailTabLabels: Record<DetailTab, string> = { edit: '编辑', comments: '评论', history: '变更记录' };
export const subPageLabels: Record<TaskManagementSubPage, string> = { tasks: '任务管理', reconciliation: '对照', log: '操作日志' };

export function getDetailTabLabel(tab: DetailTab, locale: SupportedLocale = 'zh-CN'): string {
  const t = getTasksTranslator(locale);
  if (tab === 'edit') return t('tmDetailTabEdit');
  if (tab === 'comments') return t('tmDetailTabComments');
  return t('tmDetailTabActivity');
}

export function getSubPageLabel(page: TaskManagementSubPage, locale: SupportedLocale = 'zh-CN'): string {
  const t = getTasksTranslator(locale);
  if (page === 'tasks') return t('tmTabManage');
  if (page === 'reconciliation') return t('tmTabReconcile');
  return t('tmTabActivity');
}

export function getLocalStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

export const noDay = TASK_FILTER_NO_DAY;
export const noAssignee = TASK_FILTER_NO_ASSIGNEE;
export const emptyTasks: ManagedTask[] = [];
export const purchaseStatusOptions = purchaseFilters.filter(([value]) => value !== 'all') as readonly (readonly [PurchaseStatusKey, string])[];
export const statusLabels = Object.fromEntries(purchaseFilters) as Record<PurchaseFilter, string>;
const dateFormatByLocale: Record<SupportedLocale, Intl.DateTimeFormat> = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo' }),
  ja: new Intl.DateTimeFormat('ja-JP', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo' }),
  en: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'Asia/Tokyo' }),
};
export const nameSort = new Intl.Collator('zh-Hans', { numeric: true });
export const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });

export function dayLabel(day: string | null | undefined, days: readonly string[], locale: SupportedLocale = 'zh-CN') {
  const t = getTasksTranslator(locale);
  if (!day) return t('commonUnspecifiedDay');
  const index = days.indexOf(day);
  return index < 0 ? day : t('commonDayNumberedWithDate', { index: index + 1, date: dateFormatByLocale[locale].format(new Date(day + 'T12:00:00+09:00')) });
}

export function AssignmentEditor({ scope, task, members, writable, onSaved, onRefresh, onDirtyChange }: {
  scope: TaskManagementScope;
  task: ManagedTask;
  members: EventMember[] | null | undefined;
  writable: boolean;
  onSaved: () => Promise<void>;
  onRefresh: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const { t } = useTasksMessages();
  const current = task.state.assigneeIds ?? [];
  const { selected: chosen, changed, toggle, reset } = useAssigneeSelection(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lifetime = useRef<AbortController>(undefined);
  const attempt = useRef<{ payload: string; id: string }>(undefined);
  const dirtyReporter = useRef(onDirtyChange);
  dirtyReporter.current = onDirtyChange;
  useEffect(() => () => lifetime.current?.abort(), []);
  useEffect(() => { dirtyReporter.current?.(changed); }, [changed]);
  useEffect(() => () => dirtyReporter.current?.(false), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!changed || !writable || !members || lifetime.current) return;
    const command = { type: 'assign' as const, taskId: task.row.taskId, version: task.state.version, assigneeIds: [...chosen].sort() };
    const payload = JSON.stringify(command);
    const id = attempt.current?.payload === payload ? attempt.current.id : operationId();
    attempt.current = { payload, id };
    const request = new AbortController();
    lifetime.current = request;
    setBusy(true);
    setError('');
    try {
      await withFieldRequestDeadline(request.signal, signal =>
        executeFieldOperation(scope.client, scope.teamId, scope.eventId, id, command, { expectedUserId: scope.userId, signal }));
      if (request.signal.aborted) return;
      await onSaved();
      if (request.signal.aborted) return;
      reset();
      attempt.current = undefined;
    } catch (cause) {
      if (!request.signal.aborted) {
        setError(cause instanceof Error ? cause.message : t('tmvSaveAssignError'));
        if (cause instanceof FieldWriteRejectedError) onRefresh();
      }
    } finally {
      lifetime.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <form className="task-management-assignment" onSubmit={submit}>
    <fieldset disabled={busy || !writable}>
      <legend>{t('tmvAssignMembersHeading')}</legend>
      {members === undefined && <p className="task-management-muted" role="status">{t('tmvLoadingMembers')}</p>}
      {members === null && <div className="task-management-inline-error" role="alert">
        <span>{t('tmvMembersLoadError')}</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={onRefresh}>{t('commonRetry')}</Button>
      </div>}
      {members?.length === 0 && <p className="task-management-muted">{t('tmvNoAssignableMembers')}</p>}
      {members && members.length > 0 && <div className="task-management-members">
        {members.map(member => <label key={member.userId}>
          <input type="checkbox" checked={chosen.has(member.userId)}
            onChange={event => toggle(member.userId, event.currentTarget.checked)} />
          <span>{member.displayName}</span>
        </label>)}
      </div>}
    </fieldset>
    {error && <p className="task-management-inline-error" role="alert">{error}</p>}
    <Button type="submit" variant="secondary" size="sm" scene="crisp" loading={busy}
      disabled={!changed || !writable || busy || !members}>
      {t(busy ? 'commonSaving' : 'tmvSaveAssignBtn')}
    </Button>
  </form>;
}

export function TaskSelectionCheck({ checked, indeterminate, disabled, label, onChange }: {
  checked: boolean; indeterminate: boolean; disabled?: boolean; label?: string; onChange: (checked: boolean) => void;
}) {
  const { t } = useTasksMessages();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input type="checkbox" ref={input} aria-label={label ?? t('tmvSelectFilteredAria')} checked={checked} disabled={disabled}
    onChange={event => onChange(event.currentTarget.checked)} />;
}

export function DetailHeader({ task, days, review, boothTasks, onConfirm, onOpenBooth }: {
  task: ManagedTask;
  days: readonly string[];
  review: TaskManagementReview | null;
  boothTasks: ManagedTask[];
  onConfirm: (tasks: ManagedTask[], checked: boolean) => void;
  onOpenBooth: (task: ManagedTask) => void;
}) {
  const { locale, t } = useTasksMessages();
  const { row } = task;
  const displayCode = useBoothCodeDisplay();
  const taskStatus = managedTaskStatus(task);
  const allConfirmed = boothTasks.every(item => isTaskManagementConfirmed(review, item.state));
  const boothInfoUrl = resolveBoothInfoUrl(row);
  const place = [row.venueName, row.hallName].filter(Boolean).join(' · ');
  return <header className="task-management-detail-heading">
    <div className="task-management-detail-lead">
      <div className="task-management-detail-badges">
        <button type="button" className="task-management-booth-pill" onClick={() => onOpenBooth(task)}
          aria-label={t('tmvViewEditBoothAria', { code: displayCode(row.boothCode) || t('commonUnmatchedBooth') })}>
          <span className="ui-mono">{displayCode(row.boothCode) || t('commonUnmatchedBooth')}</span>
          <span className="task-management-booth-pill-hint">{t('tmvViewBoothBtn')}</span>
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        <span className="task-management-status" data-status={taskStatus}>{locale === 'zh-CN' ? statusLabels[taskStatus] : tasksPurchaseStatusLabel(taskStatus, locale)}</span>
        <span className="task-management-detail-sum ui-num">
          {row.referenceUnitPriceMinor != null && <span>{yen.format(row.referenceUnitPriceMinor)}</span>}
          <small>× {row.quantityRequested}</small>
        </span>
      </div>
      <h2>{row.itemName}</h2>
      {boothInfoUrl ? <div className="task-management-detail-circle-row">
        <a
          href={boothInfoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="task-management-circle-link"
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            openBoothInfoUrl(boothInfoUrl);
          }}
        >
          <span>{row.boothName || t('tmvBoothInfoUrlTitle')}</span>
          <ExternalLink size={12} aria-hidden="true" />
        </a>
        <BoothInfoUrlPopover readOnly value={boothInfoUrl} align="start" />
      </div> : row.boothName && <p className="task-management-circle-name">{row.boothName}</p>}
      <p className="task-management-detail-location ui-num">
        <span className="task-management-detail-day">{dayLabel(row.eventDay, days, locale)}</span>
        {place && <span className="task-management-detail-place"> · {place}</span>}
      </p>
    </div>
    {review && boothTasks.length > 1 && <Button variant={allConfirmed ? 'tonal' : 'secondary'} size="sm" scene="crisp"
      className="task-management-detail-confirm" onClick={() => onConfirm(boothTasks, !allConfirmed)}>
      {allConfirmed ? <CheckCheck size={14} aria-hidden="true" /> : <ClipboardCheck size={14} aria-hidden="true" />}
      <span>{t(allConfirmed ? 'tmvUnconfirmBooth' : 'tmvConfirmBooth')}</span>
      <span className="task-management-detail-confirm-count ui-num">{boothTasks.length} {t('commonItemsUnit')}</span>
    </Button>}
  </header>;
}

type TaskReviewSummaryOptions = {
  userId?: string;
  totalRequestedCopies?: number;
  assignmentEnabled?: boolean;
  summary: ReturnType<typeof summarizeManagedTasks>;
  taskCount: number;
  hasActiveFilters: boolean;
  reviewFilter: ReviewFilter;
  setReviewFilter: (filter: ReviewFilter) => void;
  isMobile: boolean;
  progressPercent: number;
  review: TaskManagementReview | null;
  confirmed: number;
  reviewPercent: number;
  viewport: ReturnType<typeof resolveTaskManagementViewport>;
  resetReview: () => void;
  persistenceError: boolean;
};

export function TaskReviewSummary({
  userId, totalRequestedCopies, assignmentEnabled = true, summary, taskCount, hasActiveFilters, reviewFilter, setReviewFilter, isMobile, progressPercent, review, confirmed, reviewPercent, viewport, resetReview, persistenceError
}: TaskReviewSummaryOptions) {
  const { t } = useTasksMessages();
  const { r } = useReconciliationV2Copy();
  const accountKey = userId ?? 'anon';
  const [kpiPrefs, setKpiPrefs] = useState<KpiPanelPrefs<'tasks'>>(() =>
    readKpiPanelPrefs(getLocalStorage(), accountKey, 'tasks'),
  );
  useEffect(() => {
    setKpiPrefs(readKpiPanelPrefs(getLocalStorage(), accountKey, 'tasks'));
  }, [accountKey]);

  const updateKpiPrefs = (updater: (prev: KpiPanelPrefs<'tasks'>) => KpiPanelPrefs<'tasks'>) => {
    setKpiPrefs(prev => {
      const next = updater(prev);
      writeKpiPanelPrefs(getLocalStorage(), accountKey, 'tasks', next);
      return next;
    });
  };

  const includeAssignOrReview = Boolean(review || assignmentEnabled);
  const kpiOptions: CustomKpiOption[] = [
    {
      key: 'purchase_progress',
      label: t('tmvPurchaseProgress'),
      value: String(summary.recorded),
      unit: `/ ${summary.total} ${t('commonItemsUnit')}`,
      hint: t('tmvProgressBreakdown', { purchased: summary.purchased, partial: summary.partial, pending: summary.pending }),
      barPercent: progressPercent,
      tone: summary.total > 0 && progressPercent === 100 ? 'ok' : 'accent',
    },
    {
      key: 'covered_booths',
      label: t('tmvCoveredBooths'),
      value: String(summary.boothCount),
      unit: t('tmvBoothUnit'),
      hint: `${t(hasActiveFilters ? 'tmvScopeFiltered' : 'tmvScopeAll')} · ${t('tmvHallsCustomersMeta', { halls: summary.hallCount, customers: summary.customerCount })}`,
      tone: 'neutral',
    },
    {
      key: 'planned_budget',
      label: t('tmvPlannedBudget'),
      value: ledgerMoney(summary.plannedMinor),
      hint: summary.plannedUnknown > 0 ? t('tmvPlannedUnknown', { count: summary.plannedUnknown }) : t('tmvPlannedAllKnown'),
      tone: 'neutral',
      mono: true,
    },
    ...(includeAssignOrReview ? [{
      key: 'assign_or_review',
      label: t(review ? 'tmvPersonalReview' : 'tmvAssignStatus'),
      value: review ? String(confirmed) : String(summary.unassigned),
      unit: review ? `/ ${taskCount} ${t('commonItemsUnit')}` : t('tmvUnassignedCount', { count: '' }).trim(),
      hint: review
        ? (confirmed === taskCount && taskCount ? t('tmvAllReviewed') : t('tmvRemainingUnconfirmed', { count: Math.max(0, taskCount - confirmed) }))
        : t(summary.unassigned > 0 ? 'tmvAssignHint' : 'tmvAllAssigned'),
      barPercent: review ? reviewPercent : undefined,
      tone: (review
        ? (confirmed === taskCount && taskCount > 0 ? 'ok' : 'accent')
        : (summary.unassigned > 0 ? 'warn' : 'ok')) as CustomKpiOption['tone'],
    }] : []),
    {
      key: 'unrecorded_count',
      label: r('taskKpiUnrecorded'),
      value: String(summary.pending),
      unit: t('commonItemsUnit'),
      tone: summary.pending > 0 ? 'warn' : 'ok',
    },
    {
      key: 'shortage_count',
      label: r('taskKpiShortage'),
      value: String(summary.partial),
      unit: t('commonItemsUnit'),
      tone: summary.partial > 0 ? 'danger' : 'ok',
    },
    {
      key: 'customer_count',
      label: r('taskKpiCustomers'),
      value: String(summary.customerCount),
      unit: r('kpiVerifiedUnit'),
      tone: 'neutral',
    },
    {
      key: 'total_copies',
      label: r('taskKpiTotalCopies'),
      value: String(totalRequestedCopies ?? summary.total),
      unit: t('commonItemsUnit'),
      tone: 'neutral',
    },
  ];
  const substitute = (['unrecorded_count', 'customer_count', 'shortage_count', 'total_copies'] as const)
    .find(key => !kpiPrefs.slots.includes(key)) ?? 'unrecorded_count';
  const effectiveSlots = includeAssignOrReview
    ? kpiPrefs.slots
    : kpiPrefs.slots.map(key => (key === 'assign_or_review' ? substitute : key));
  const isKpiCustomized = isKpiPanelPrefsCustomized(kpiPrefs, 'tasks');
  const handleSelectKpi = (slotIndex: number, metricKey: string) => {
    updateKpiPrefs(prev => ({
      ...prev,
      slots: replaceKpiSlotInList(includeAssignOrReview ? prev.slots : effectiveSlots, slotIndex, metricKey, 'tasks'),
    }));
  };
  const handleReorderKpi = (fromIndex: number, toIndex: number) => {
    updateKpiPrefs(prev => ({
      ...prev,
      slots: reorderKpiSlots(includeAssignOrReview ? prev.slots : effectiveSlots, fromIndex, toIndex),
    }));
  };
  const handleRemoveKpi = (metricKey: string) => {
    updateKpiPrefs(prev => ({
      ...prev,
      slots: removeKpiSlot(includeAssignOrReview ? prev.slots : effectiveSlots, metricKey),
    }));
  };
  const handleAddKpi = (metricKey: string) => {
    updateKpiPrefs(prev => ({
      ...prev,
      collapsed: false,
      slots: addKpiSlot(includeAssignOrReview ? prev.slots : effectiveSlots, metricKey, 'tasks'),
    }));
  };
  const handleCollapsedKpi = (collapsed: boolean) => {
    updateKpiPrefs(prev => ({ ...prev, collapsed }));
  };
  const handleResetKpi = () => {
    updateKpiPrefs(() => defaultKpiPanelPrefs('tasks'));
  };

  return <>
      {isMobile ? <TaskManagementMobileSummary assignmentEnabled={assignmentEnabled} summary={summary} progressPercent={progressPercent}
        confirmed={review ? confirmed : undefined} total={taskCount} /> : <ReconciliationKpiStrip
        className="task-management-kpi-v2"
        ariaLabel={t('tmvOverviewAria')}
        activeKeys={effectiveSlots}
        options={kpiOptions}
        isCustomized={isKpiCustomized}
        collapsed={kpiPrefs.collapsed}
        onSelectMetric={handleSelectKpi}
        onReorderMetrics={handleReorderKpi}
        onRemoveMetric={handleRemoveKpi}
        onAddMetric={handleAddKpi}
        onCollapsedChange={handleCollapsedKpi}
        onReset={handleResetKpi}
      />}

      {review && <div className="task-management-review">
        <div className="task-management-review-lead">
          <strong className="ui-num">{t('tmvReviewBannerPrefix')} {confirmed} / {taskCount}</strong>
          <small>{t(confirmed === taskCount && taskCount ? 'tmvReviewBannerAllDone' : 'tmvReviewBannerLocalOnly')}</small>
        </div>
        <progress value={confirmed} max={taskCount || 1} aria-label={t('tmvReviewProgressAria')} />
        <div className="task-management-review-filter">
          <span className="task-management-review-filter-label">{t('tmvReviewStatusLabel')}</span>
          <SegmentedControl<ReviewFilter>
            fullWidth={isMobile}
            aria-label={t('tmvReviewStatusLabel')}
            value={reviewFilter}
            onValueChange={setReviewFilter}
            size="sm"
            scene={viewport.scene}
          >
            <SegmentedControlItem value="all">{t('commonAll')}</SegmentedControlItem>
            <SegmentedControlItem value="pending">{t('tmUnconfirmed')}</SegmentedControlItem>
            <SegmentedControlItem value="confirmed">{t('tmConfirmed')}</SegmentedControlItem>
          </SegmentedControl>
        </div>
        <Button variant="ghost" size="sm" scene={viewport.scene}
          disabled={!Object.keys(review.confirmations).length} onClick={resetReview}>
          <RotateCw size={14} aria-hidden="true" />{t('tmvResetReviewBtn')}
        </Button>
      </div>}
      {persistenceError && <p className="task-management-inline-error" role="status">{t('tmvStorageUnavailableWarn')}</p>}
  </>;
}
