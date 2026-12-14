import { lazy, Suspense, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type FormEvent, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, CalendarDays, Check, CheckCheck, ChevronRight, ChevronsDownUp, ChevronsUpDown, ClipboardCheck,
  ExternalLink, FilterX, Link2, Lock, Plus, ReceiptText, RotateCw, Search, Sparkles, TriangleAlert, UserRound, X,
} from 'lucide-react';
import { PRIORITY_LABELS, isDemandPriority, type DemandPriority } from '../domain/priority.ts';
import { openBoothInfoUrl, resolveBoothInfoUrl } from '../lib/booth-info-url.ts';
import {
  BoothManagementConflictError, createBoothManagementWriter, createTaskRefreshCoordinator, isTaskCatalogVisible, subscribeTaskManagementChanges,
  type BoothManagementDraft, type ManagedTaskSaveMeta,
} from '../lib/booth-management.ts';
import { mergeBoothExistingProducts, type BoothExistingProductSource } from '../lib/booth-product-catalog.ts';
import { loadEventDayRoster } from '../lib/event-day-access.ts';
import { ledgerMoney } from '../lib/field-reconciliation.ts';
import { taskBoothPhoto } from '../lib/field-task-images.ts';
import { executeFieldOperation, FieldReadAccessError, FieldWriteRejectedError, withFieldRequestDeadline } from '../lib/field-operations.ts';
import { useAssigneeSelection } from './useAssigneeSelection.ts';
import { matchesFieldTask, purchaseFilters, taskSearchTerms, type PurchaseFilter, type PurchaseStatusKey } from '../lib/field-task-search.ts';
import { saveTaskLocation, type PurchaseDeletionHandling } from '../lib/field-task-location.ts';
import {
  buildTaskRemoveCommand, chunkLocationItems, classifyTasksForDeletion, countCustomerTaskFrequencies, summarizeTransactedDeleteTask,
} from '../lib/task-management-stage-8l.ts';
import { shouldEagerlyLoadTaskCatalog } from '../lib/task-catalog-throttle.ts';
import { catalogLookupIndex } from '../lib/task-entry-booth.ts';
import RouteErrorBoundary from './RouteErrorBoundary.tsx';
import { operationId } from '../lib/id.ts';
import { loadEventDays } from '../lib/map-management.ts';
import type { EventMember } from '../lib/member-operations.ts';
import { createTaskEntryWriter, loadTaskEntryCatalog, patchTaskEntryCatalog, TaskEntryConflictError,
  type TaskEntryBooth, type TaskEntryCatalog, type TaskEntryDraft, type TaskEntryHall } from '../lib/task-entry.ts';
import {
  loadManagedTasks, managedTaskStatus, sortManagedTasks, summarizeManagedTasks, taskBoothGroup, taskHallFilter,
  type ManagedTask, type ManagedTasks, type TaskManagementScope,
} from '../lib/task-management.ts';
import {
  TASK_FILTER_NO_ASSIGNEE, TASK_FILTER_NO_DAY, buildVenueHallFilterGroups, hasActiveTaskManagementFilters,
  matchesTaskManagementFilters, resolvePriorityFilterOrder, shouldShowDayFilter, shouldShowEmptyTaskHalls,
  shouldShowHallFilter,
} from '../lib/task-management-filters.ts';
import {
  isTaskManagementConfirmed, readTaskManagementReview, setTaskManagementConfirmation, startTaskManagementReview,
  taskManagementReviewKey, toggleTaskManagementReview, writeTaskManagementReview, type TaskManagementReview,
} from '../lib/task-management-review.ts';
import {
  isInteractiveRowTarget, resolveListFocus, taskTableColSpan, type TaskManagementEditorMode,
} from '../lib/task-management-ux.ts';
import { resolveFilteredCustomerIdentity, shouldTriggerAddTaskHotkey, type TaskEntrySource } from '../lib/task-entry-ux.ts';
import {
  Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle, SegmentedControl, SegmentedControlItem, Tabs, TabsList, TabsTrigger,
} from '../ui/index.ts';
import FieldTaskActivityLog from './FieldTaskActivityLog.tsx';
import BoothInfoUrlPopover from './BoothInfoUrlPopover.tsx';
import BoothManagementEditor from './BoothManagementEditor.tsx';
import FieldTaskComments from './FieldTaskComments.tsx';
import { subscribeFieldTaskCommentSaves } from '../lib/field-task-comments.ts';
import { useFieldCommentImages } from './useFieldCommentImages.ts';
import FieldTaskLocationEditor, { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import FilterPopoverSelect, { type FilterPopoverOption } from './FilterPopoverSelect.tsx';
import ManagedTaskEditor from './ManagedTaskEditor.tsx';
import TaskAiQuickBar from './TaskAiQuickBar.tsx';
import TaskEntryPanel from './TaskEntryPanel.tsx';
import TweetAiAutofillPanel, { type TweetAiApplyPayload, type TweetAiBoothContext } from './TweetAiAutofillPanel.tsx';
import TweetAiConfirmModal from './TweetAiConfirmModal.tsx';
import {
  resolveQuickConfirmCommitPlan,
  type QuickBarScrapeHandoffSeed,
  type TweetAiConfirmSeed,
} from '../lib/task-ai-quick-bar.ts';
import type { TweetAiAuthScope, TweetAiCapabilities, TweetAiParseResult } from '../lib/tweet-ai-autofill.ts';
import { resolveCatalogBoothStateForAi } from '../lib/tweet-ai-entry-adapters.ts';
import TaskManagementGroups, { collectDesktopCollapsibleGroups, taskEntryHallFilter, visibleTaskEntryHalls } from './TaskManagementGroups.tsx';
import { useFieldTaskCommentSearch } from './useFieldTaskCommentSearch.ts';
import { buildAdaptiveTaskGroups, buildDesktopTaskGroups, cleanEditors, countSecondaryFilters, editorDirty, mobileSheetTitle, planEditorTransition, resolveTaskManagementViewport, type DirtyFlags,
  TASK_MANAGEMENT_MOBILE_QUERY, TASK_MANAGEMENT_TABLET_QUERY, type ReviewFilter } from '../lib/task-management-adaptive.ts';
import { applyGlobalCollapseToggle, collectCollapsibleGroupIds, computeGlobalCollapseState } from '../lib/task-management-collapse.ts';
import { TaskManagementMobileFilters, TaskManagementMobileList, TaskManagementMobileSheet,
  TaskManagementMobileSummary } from './TaskManagementMobileShell.tsx';
import './field-page.css';
import './task-management.css';
import './task-management-mobile.css';

const DesktopReconciliation = lazy(() => import('./DesktopReconciliation.tsx'));

type TaskManagementSubPage = 'tasks' | 'reconciliation' | 'log';
export type TaskManagementLeaveGuard = (label: string, proceed: () => void) => void;
type Props = TaskManagementScope & {
  eventName: string;
  leaveGuard?: Ref<TaskManagementLeaveGuard>;
  onBack?: () => void;
  controlledPage?: TaskManagementSubPage;
  onPageChange?: (page: TaskManagementSubPage) => void;
  externalDay?: string;
  onDayChange?: (day: string) => void;
  onDaysLoaded?: (days: readonly string[]) => void;
  onOpenPortalLinks?: () => void;
  embedded?: boolean;
};
type DetailTab = 'edit' | 'comments' | 'history';
type Editor = TaskManagementEditorMode;
type EntryTarget = {
  day?: string | null;
  hallId?: string;
  boothId?: string;
  joinedBoothCode?: string;
  initialCustomer?: string;
  initialCustomerId?: string;
  entrySource?: TaskEntrySource;
  aiPrefill?: TweetAiApplyPayload;
};
type EntryContext = EntryTarget & { key: number };
type PendingSwitch = { label: string; run: () => void };
const detailTabLabels: Record<DetailTab, string> = { edit: '编辑', comments: '评论', history: '变更记录' };
const subPageLabels: Record<TaskManagementSubPage, string> = { tasks: '任务管理', reconciliation: '对照', log: '操作日志' };
type Rosters = Map<string | null, EventMember[] | null>;
const noDay = TASK_FILTER_NO_DAY;
const noAssignee = TASK_FILTER_NO_ASSIGNEE;
const emptyTasks: ManagedTask[] = [];
const purchaseStatusOptions = purchaseFilters.filter(([value]) => value !== 'all') as readonly (readonly [PurchaseStatusKey, string])[];
const statusLabels = Object.fromEntries(purchaseFilters) as Record<PurchaseFilter, string>;
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', timeZone: 'Asia/Tokyo' });
const nameSort = new Intl.Collator('zh-Hans', { numeric: true });
const yen = new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' });

function dayLabel(day: string | null | undefined, days: readonly string[]) {
  if (!day) return '未指定日期';
  const index = days.indexOf(day);
  return index < 0 ? day : '第 ' + (index + 1) + ' 天 · ' + dateFormat.format(new Date(day + 'T12:00:00+09:00'));
}

function useTaskManagementRosters({ client, userId, teamId, eventId }: TaskManagementScope, daysKey: string, refresh: number) {
  const [rosters, setRosters] = useState<Rosters>(new Map());
  useEffect(() => {
    const lifetime = new AbortController();
    const days = JSON.parse(daysKey) as (string | null)[];
    void Promise.all(days.map(async day => {
      try {
        const members = await withFieldRequestDeadline(lifetime.signal,
          signal => loadEventDayRoster(client, userId, teamId, eventId, day, signal));
        return [day, members] as const;
      } catch {
        return [day, null] as const;
      }
    })).then(entries => {
      if (!lifetime.signal.aborted) setRosters(new Map(entries));
    });
    return () => lifetime.abort();
  }, [client, userId, teamId, eventId, daysKey, refresh]);
  return rosters;
}

function AssignmentEditor({ scope, task, members, writable, onSaved, onRefresh, onDirtyChange }: {
  scope: TaskManagementScope;
  task: ManagedTask;
  members: EventMember[] | null | undefined;
  writable: boolean;
  onSaved: () => Promise<void>;
  onRefresh: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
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
        setError(cause instanceof Error ? cause.message : '暂时无法保存指派。');
        if (cause instanceof FieldWriteRejectedError) onRefresh();
      }
    } finally {
      lifetime.current = undefined;
      if (!request.signal.aborted) setBusy(false);
    }
  }

  return <form className="task-management-assignment" onSubmit={submit}>
    <fieldset disabled={busy || !writable}>
      <legend>指派成员</legend>
      {members === undefined && <p className="task-management-muted" role="status">正在读取成员…</p>}
      {members === null && <div className="task-management-inline-error" role="alert">
        <span>成员名单暂时无法读取。</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={onRefresh}>重试</Button>
      </div>}
      {members?.length === 0 && <p className="task-management-muted">当天没有可指派成员。</p>}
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
      {busy ? '正在保存…' : '保存指派'}
    </Button>
  </form>;
}

function TaskSelectionCheck({ checked, indeterminate, disabled, onChange }: {
  checked: boolean; indeterminate: boolean; disabled?: boolean; onChange: (checked: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return <input type="checkbox" ref={input} aria-label="选择当前筛选结果" checked={checked} disabled={disabled}
    onChange={event => onChange(event.currentTarget.checked)} />;
}

function DetailHeader({ task, days, review, boothTasks, onConfirm, onOpenBooth }: {
  task: ManagedTask;
  days: readonly string[];
  review: TaskManagementReview | null;
  boothTasks: ManagedTask[];
  onConfirm: (tasks: ManagedTask[], checked: boolean) => void;
  onOpenBooth: (task: ManagedTask) => void;
}) {
  const { row } = task;
  const taskStatus = managedTaskStatus(task);
  const allConfirmed = boothTasks.every(item => isTaskManagementConfirmed(review, item.state));
  const boothInfoUrl = resolveBoothInfoUrl(row);
  return <header className="task-management-detail-heading">
    <div className="task-management-detail-lead">
      <div className="task-management-detail-badges">
        <button type="button" className="task-management-booth-pill" onClick={() => onOpenBooth(task)}
          aria-label={`查看并编辑整摊 ${row.boothCode || '未匹配摊位'}`}>
          <span className="ui-mono">{row.boothCode || '未匹配摊位'}</span>
          <span className="task-management-booth-pill-hint">查看整摊</span>
          <ChevronRight size={13} aria-hidden="true" />
        </button>
        <span className="task-management-status" data-status={taskStatus}>{statusLabels[taskStatus]}</span>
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
          <span>{row.boothName || '摊位资讯链接'}</span>
          <ExternalLink size={12} aria-hidden="true" />
        </a>
        <BoothInfoUrlPopover readOnly value={boothInfoUrl} align="start" />
      </div> : row.boothName && <p className="task-management-circle-name">{row.boothName}</p>}
      <p className="task-management-detail-location ui-num">{dayLabel(row.eventDay, days)} · {row.venueName} · {row.hallName}</p>
    </div>
    {review && boothTasks.length > 1 && <Button variant={allConfirmed ? 'tonal' : 'secondary'} size="sm" scene="crisp"
      onClick={() => onConfirm(boothTasks, !allConfirmed)}>
      {allConfirmed ? <CheckCheck size={14} aria-hidden="true" /> : <ClipboardCheck size={14} aria-hidden="true" />}
      <span>{allConfirmed ? '取消整摊确认' : '确认该摊位'} · <span className="ui-num">{boothTasks.length}</span> 项</span>
    </Button>}
  </header>;
}

function ManagementWorkspace({
  client, teamId, eventId, userId, eventName, onBack, leaveGuard,
  controlledPage, onPageChange, externalDay, onDayChange, onDaysLoaded, onOpenPortalLinks, embedded = false,
}: Props) {
  const scope = { client, teamId, eventId, userId };
  const [viewport, setViewport] = useState(() => resolveTaskManagementViewport(typeof window === 'undefined' ? 1180 : window.innerWidth));
  const isMobile = viewport.mode === 'mobile';
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [discardedDrafts, setDiscardedDrafts] = useState(0);
  useEffect(() => {
    const queries = [TASK_MANAGEMENT_MOBILE_QUERY, TASK_MANAGEMENT_TABLET_QUERY].map(query => window.matchMedia(query));
    const update = () => setViewport(resolveTaskManagementViewport(window.innerWidth));
    queries.forEach(query => query.addEventListener('change', update));
    update();
    return () => queries.forEach(query => query.removeEventListener('change', update));
  }, []);
  // Keep the portal target stable while moving the existing form between the inspector and the dialog.
  const [editorHost] = useState(() => {
    if (typeof document === 'undefined') return null;
    const host = document.createElement('div');
    host.className = 'task-management-editor-host';
    return host;
  });
  const mountEditor = useCallback((element: HTMLElement | null) => {
    if (element && editorHost) element.appendChild(editorHost);
  }, [editorHost]);
  const [data, setData] = useState<ManagedTasks>();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const mountedRef = useRef(true);
  const refreshEpochRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [error, setError] = useState('');
  const [denied, setDenied] = useState(false);
  const commentImages = useFieldCommentImages(client, scope, Boolean(data) && !denied);
  const [metadataAttempt, setMetadataAttempt] = useState(0);
  const [calendar, setCalendar] = useState<string[]>();
  const [calendarError, setCalendarError] = useState(false);
  const [catalog, setCatalog] = useState<TaskEntryCatalog>();
  const [catalogError, setCatalogError] = useState('');
  const [internalPage, setInternalPage] = useState<TaskManagementSubPage>(controlledPage ?? 'tasks');
  // 实际渲染页一律以内部状态为准；宿主切换 controlledPage 时经未保存保护后才同步，避免直接卸载编辑器丢稿。
  const page = internalPage;
  const [reconciliationOpened, setReconciliationOpened] = useState(() => (controlledPage ?? 'tasks') === 'reconciliation');
  const [reconciliationFocusKey, setReconciliationFocusKey] = useState(0);
  const [query, setQuery] = useState('');
  const [day, setDayState] = useState(externalDay ?? '');
  const [halls, setHalls] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<PurchaseStatusKey[]>([]);
  const [members, setMembers] = useState<string[]>([]);
  const [customers, setCustomers] = useState<string[]>([]);
  const [priorities, setPriorities] = useState<DemandPriority[]>([]);
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>('all');
  const [deleteIds, setDeleteIds] = useState<ReadonlySet<string>>();
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deletePurchaseHandling, setDeletePurchaseHandling] = useState<PurchaseDeletionHandling>('void');
  const deleteHandlingName = useId();
  const deletion = useRef<AbortController>(undefined);
  useEffect(() => () => deletion.current?.abort(), []);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [activeId, setActiveId] = useState<string | null>();
  const [detailTab, setDetailTab] = useState<DetailTab>('edit');
  const [editor, setEditor] = useState<Editor>('task');
  const [editingBooth, setEditingBooth] = useState<string>();
  const [entryContext, setEntryContext] = useState<EntryContext>({ key: 0 });
  const liveEntryTargetRef = useRef<EntryTarget>({});
  const handleEntryTargetChange = useCallback((target: EntryTarget) => { liveEntryTargetRef.current = target; }, []);
  const [itemEditorKey, setItemEditorKey] = useState(0);
  const [notice, setNotice] = useState('');
  const [persistenceError, setPersistenceError] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch>();
  const dirtyRef = useRef<DirtyFlags>(cleanEditors);
  const [dirty, setDirty] = useState<DirtyFlags>(cleanEditors);
  const guardRef = useRef<HTMLDivElement>(null);
  const guardTitleId = useId();
  const guardDescriptionId = useId();
  const hallFilterId = useId();
  const statusFilterId = useId();
  const priorityFilterId = useId();
  const memberFilterId = useId();
  const customerFilterId = useId();
  const reportDirty = useCallback((key: keyof DirtyFlags, value: boolean) => {
    if (dirtyRef.current[key] === value) return;
    if (value) setMobileSheetOpen(true);
    dirtyRef.current = { ...dirtyRef.current, [key]: value };
    setDirty(dirtyRef.current);
  }, []);
  const handleBoothDirtyChange = useCallback((value: boolean) => reportDirty('booth', value), [reportDirty]);
  const handleItemDirtyChange = useCallback((value: boolean) => reportDirty('item', value), [reportDirty]);
  const handleAssignmentDirtyChange = useCallback((value: boolean) => reportDirty('assignment', value), [reportDirty]);
  const handleEntryDirtyChange = useCallback((value: boolean) => reportDirty('entry', value), [reportDirty]);
  const handleCommentDirtyChange = useCallback((value: boolean) => reportDirty('comment', value), [reportDirty]);
  const handleBatchDirtyChange = useCallback((value: boolean) => reportDirty('batch', value), [reportDirty]);
  const handleAiDirtyChange = useCallback((value: boolean) => reportDirty('ai', value), [reportDirty]);
  const [quickBarClearSignal, setQuickBarClearSignal] = useState(0);
  const [quickConfirmSeed, setQuickConfirmSeed] = useState<TweetAiConfirmSeed | null>(null);
  const [quickConfirmOpen, setQuickConfirmOpen] = useState(false);
  const [quickCapabilities, setQuickCapabilities] = useState<TweetAiCapabilities | null>(null);
  const [aiHandoffSeed, setAiHandoffSeed] = useState<QuickBarScrapeHandoffSeed | null>(null);
  const [aiPanelKey, setAiPanelKey] = useState(0);
  const nextQuickSeedIdRef = useRef(1);
  const nextHandoffSeedIdRef = useRef(1);
  const clearQuickBarAndDraft = useCallback(() => {
    setQuickConfirmOpen(false);
    setQuickConfirmSeed(null);
    setQuickBarClearSignal(value => value + 1);
  }, []);
  const desktopAiScope = useMemo<TweetAiAuthScope>(() => ({ kind: 'member', teamId, eventId }), [teamId, eventId]);
  const desktopAiBoothContext = useMemo<TweetAiBoothContext | undefined>(() => (
    catalog
      ? {
          days: catalog.days,
          halls: catalog.halls.map(item => ({
            id: item.id,
            day: item.day,
            name: item.name,
            venueName: item.venueName,
            canAdd: item.canAdd,
          })),
          resolveBoothState: query => resolveCatalogBoothStateForAi(catalog.halls, query),
        }
      : undefined
  ), [catalog]);
  const callbacks = useRef({ onPageChange, onDayChange, onDaysLoaded });
  callbacks.current = { onPageChange, onDayChange, onDaysLoaded };

  function setPage(next: TaskManagementSubPage) {
    if (next === 'reconciliation') setReconciliationOpened(true);
    if (next !== 'tasks') setMobileSheetOpen(false);
    setInternalPage(next);
    callbacks.current.onPageChange?.(next);
  }

  function setDay(next: string) {
    setDayState(next);
    callbacks.current.onDayChange?.(next);
  }

  useEffect(() => {
    if (externalDay !== undefined) setDayState(externalDay);
  }, [externalDay]);
  const reviewKey = taskManagementReviewKey(teamId, eventId, userId);
  const [savedReview, setReview] = useState(() => readTaskManagementReview(getLocalStorage(), reviewKey));
  const review = savedReview?.paused ? null : savedReview;
  const catalogUiActiveRef = useRef(false);
  const entryWriter = useMemo(() => createTaskEntryWriter({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);
  const boothWriter = useMemo(() => createBoothManagementWriter({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);

  const tasksLifetimeRef = useRef<AbortController>(undefined);
  const catalogLifetimeRef = useRef<AbortController>(undefined);
  const latestTasks = useRef<ManagedTask[]>(undefined);
  const coordinator = useMemo(() => createTaskRefreshCoordinator({
    catalogFromTasks: true,
    async loadTasks() {
      const controller = new AbortController();
      tasksLifetimeRef.current = controller;
      const { signal } = controller;
      try {
        const result = await withFieldRequestDeadline(signal, deadline => loadManagedTasks({ client, teamId, eventId, userId }, deadline));
        if (signal.aborted) return undefined;
        const previous = latestTasks.current;
        latestTasks.current = result.tasks;
        if (previous) setCatalog(current => current && patchTaskEntryCatalog(current, previous, result.tasks));
        setData(result);
        setError('');
        setDenied(false);
        return result.snapshot.revision;
      } catch (cause) {
        if (signal.aborted) return undefined;
        if (cause instanceof FieldReadAccessError) {
          latestTasks.current = undefined;
          coordinator.invalidateCatalog();
          catalogLifetimeRef.current?.abort();
          setCatalog(undefined);
          setData(undefined);
          setDenied(true);
        }
        setError(cause instanceof Error ? cause.message : '任务暂时无法读取。');
        return undefined;
      } finally {
        if (tasksLifetimeRef.current === controller) tasksLifetimeRef.current = undefined;
        if (!signal.aborted) setLoading(false);
      }
    },
    async loadCatalog() {
      const controller = new AbortController();
      catalogLifetimeRef.current = controller;
      const baseline = latestTasks.current;
      const { signal } = controller;
      try {
        const result = await withFieldRequestDeadline(signal, deadline => loadTaskEntryCatalog({ client, teamId, eventId, userId }, deadline));
        if (signal.aborted) return;
        const latest = latestTasks.current;
        setCatalog(baseline && latest && baseline !== latest ? patchTaskEntryCatalog(result, baseline, latest) : result);
        setCatalogError('');
      } catch (cause) {
        if (signal.aborted) return;
        setCatalogError(cause instanceof Error ? cause.message : '暂时无法读取活动摊位和客户。');
        throw cause;
      } finally {
        if (catalogLifetimeRef.current === controller) catalogLifetimeRef.current = undefined;
      }
    },
    isCatalogUiActive: () => catalogUiActiveRef.current,
  }), [client, teamId, eventId, userId]);

  useEffect(() => {
    latestTasks.current = undefined;
    setCatalog(undefined);
    coordinator.start();
    void coordinator.refreshTasks();
    const onResume = () => { void coordinator.refreshTasks(); };
    const unsubscribe = subscribeTaskManagementChanges(client, eventId, coordinator.onRealtimeEvent);
    const unsubscribeComments = subscribeFieldTaskCommentSaves({ teamId, eventId, userId }, comment => {
      if (comment.mentionUserIds.length) void coordinator.refreshTasks();
    });
    window.addEventListener('online', onResume);
    window.addEventListener('focus', onResume);
    return () => {
      tasksLifetimeRef.current?.abort();
      catalogLifetimeRef.current?.abort();
      coordinator.stop();
      unsubscribe();
      unsubscribeComments();
      window.removeEventListener('online', onResume);
      window.removeEventListener('focus', onResume);
    };
  }, [client, coordinator, eventId, teamId, userId]);

  const authorized = !!data;
  const eagerCatalog = shouldEagerlyLoadTaskCatalog({ authorized, page });
  useEffect(() => {
    // Only the `tasks` sub-page needs the entry catalog up front; reconciliation/log load it lazily.
    if (eagerCatalog) void coordinator.ensureCatalogFresh().catch(() => {});
  }, [eagerCatalog, coordinator]);
  useEffect(() => {
    if (!authorized) return;
    const onOnline = () => {
      coordinator.invalidateCatalog();
      if (catalogUiActiveRef.current) void coordinator.ensureCatalogFresh().catch(() => {});
    };
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('online', onOnline);
      catalogLifetimeRef.current?.abort();
    };
  }, [authorized, coordinator]);
  useEffect(() => {
    if (!authorized) return;
    const lifetime = new AbortController();
    setCalendarError(false);
    void withFieldRequestDeadline(lifetime.signal, signal =>
      loadEventDays(client, { teamId, eventId, userId, localScope: 'task-management' }, signal)).then(value => {
      if (!lifetime.signal.aborted) setCalendar(value.days);
    }).catch(() => {
      if (!lifetime.signal.aborted) setCalendarError(true);
    });
    return () => lifetime.abort();
  }, [authorized, client, eventId, metadataAttempt, teamId, userId]);

  useEffect(() => {
    function syncReview(event: StorageEvent) {
      if (event.key === reviewKey || event.key === null) setReview(readTaskManagementReview(getLocalStorage(), reviewKey));
    }
    window.addEventListener('storage', syncReview);
    return () => window.removeEventListener('storage', syncReview);
  }, [reviewKey]);

  const tasks = useMemo(() => data?.tasks.slice().sort(sortManagedTasks) ?? emptyTasks, [data]);
  const customerTaskCounts = useMemo(() => countCustomerTaskFrequencies(tasks), [tasks]);
  const getExtraBoothProducts = useCallback((target: { boothId: string; joinedBoothId?: string; partnerBoothId?: string }): readonly BoothExistingProductSource[] => {
    const matched = tasks.filter(({ row }) => {
      if (target.joinedBoothId || target.partnerBoothId) {
        if (target.joinedBoothId && row.eventBoothId === target.joinedBoothId) return true;
        if (target.partnerBoothId && row.joinedBoothIds) {
          return row.joinedBoothIds.includes(target.boothId) && row.joinedBoothIds.includes(target.partnerBoothId);
        }
        return false;
      }
      return !row.joinedBoothIds && row.eventBoothId === target.boothId;
    }).map(({ row }) => row);
    return mergeBoothExistingProducts({ rows: matched }).map(({ name, referenceUnitPriceMinor }) => ({
      name,
      referenceUnitPriceMinor,
    }));
  }, [tasks]);
  const customerOptions = useMemo(() => [...new Set(tasks.map(({ row }) => row.customerName).filter(Boolean))].sort(nameSort.compare), [tasks]);
  const editingBoothTasks = useMemo(() => editingBooth ? tasks.filter(({ row }) => taskBoothGroup(row) === editingBooth) : emptyTasks,
    [editingBooth, tasks]);
  const taskDays = useMemo(() => [...new Set(tasks.flatMap(({ row }) => row.eventDay ? [row.eventDay] : []))].sort(), [tasks]);
  const days = calendar ?? catalog?.days.filter((value): value is string => value !== null) ?? taskDays;
  const daysSignature = days.join(',');
  useEffect(() => {
    callbacks.current.onDaysLoaded?.(days);
  }, [daysSignature]);
  const rosterKey = JSON.stringify([...taskDays, ...(tasks.some(({ row }) => !row.eventDay) ? [null] : [])]);
  const rosters = useTaskManagementRosters(scope, rosterKey, metadataAttempt);
  const memberNames = useMemo(() => new Map([...rosters.values()].flatMap(members =>
    members?.map(item => [item.userId, item.displayName] as const) ?? [])), [rosters]);
  const memberOptions = useMemo(() => [...memberNames.entries()].sort((a, b) => nameSort.compare(a[1], b[1])), [memberNames]);
  const priorityMode = data?.snapshot.priorityMode ?? 'three_tier';
  const memberFilterOptions = useMemo<FilterPopoverOption[]>(() => {
    let unassignedCount = 0;
    const assignedCounts = new Map<string, number>();
    for (const { state } of tasks) {
      const ids = state.assigneeIds ?? [];
      if (ids.length === 0) {
        unassignedCount += 1;
      } else {
        for (const id of ids) assignedCounts.set(id, (assignedCounts.get(id) ?? 0) + 1);
      }
    }
    const items: FilterPopoverOption[] = [
      { value: noAssignee, label: '未指派', count: unassignedCount, muted: true },
      ...memberOptions.map(([id, label]) => ({ value: id, label, count: assignedCounts.get(id) ?? 0 })),
    ];
    for (const selectedId of members) {
      if (selectedId !== noAssignee && !items.some(item => item.value === selectedId)) {
        items.push({ value: selectedId, label: memberNames.get(selectedId) ?? '所选成员', count: assignedCounts.get(selectedId) ?? 0 });
      }
    }
    return items;
  }, [tasks, memberOptions, members, memberNames]);
  const customerFilterOptions = useMemo<FilterPopoverOption[]>(() => {
    const exactCounts = new Map<string, number>();
    for (const { row } of tasks) {
      if (row.customerName) exactCounts.set(row.customerName, (exactCounts.get(row.customerName) ?? 0) + 1);
    }
    const items: FilterPopoverOption[] = customerOptions.map(name => ({
      value: name,
      label: name,
      count: exactCounts.get(name) ?? 0,
    }));
    for (const selectedName of customers) {
      if (!items.some(item => item.value === selectedName)) {
        items.push({ value: selectedName, label: selectedName, count: exactCounts.get(selectedName) ?? 0 });
      }
    }
    return items;
  }, [tasks, customerOptions, customers]);
  const hasUndatedDay = Boolean(catalog?.days.includes(null) || tasks.some(({ row }) => !row.eventDay));
  const showDayFilter = shouldShowDayFilter({ days, hasUndated: hasUndatedDay, selectedDay: day });
  const hallFilterGroups = useMemo(() => buildVenueHallFilterGroups(
    [
      ...tasks.map(({ row }) => ({
        key: taskHallFilter(row),
        venueName: row.venueName,
        hallName: row.hallName,
        count: 1,
      })),
      ...(catalog?.halls ?? []).map(item => ({
        key: taskEntryHallFilter(item),
        venueName: item.venueName,
        hallName: item.name,
        count: 0,
      })),
    ],
    { selectedHalls: halls, unlocatedLabel: '未指定展厅' },
  ), [tasks, catalog, halls]);
  const showHallFilter = useMemo(() => shouldShowHallFilter({
    hallKeys: hallFilterGroups.flatMap(group => group.options.map(option => option.value)),
    selectedHalls: halls,
  }), [hallFilterGroups, halls]);
  const statusFilterOptions = useMemo<FilterPopoverOption[]>(() => {
    const counts = new Map<PurchaseStatusKey, number>();
    for (const [key] of purchaseStatusOptions) counts.set(key, 0);
    for (const { row, state } of tasks) {
      for (const [key] of purchaseStatusOptions) {
        if (matchesFieldTask(row, state, [], key)) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return purchaseStatusOptions.map(([value, label]) => ({
      value,
      label,
      count: counts.get(value) ?? 0,
      tone: value,
    }));
  }, [tasks]);
  const priorityFilterOptions = useMemo<FilterPopoverOption[]>(() => {
    const order = resolvePriorityFilterOrder(priorityMode, tasks, priorities);
    if (order.length === 0) return [];
    const counts = new Map<DemandPriority, number>();
    for (const { row } of tasks) {
      const priority: DemandPriority = isDemandPriority(row.priority) ? row.priority : 'normal';
      counts.set(priority, (counts.get(priority) ?? 0) + 1);
    }
    return order.map(priority => ({
      value: priority,
      label: PRIORITY_LABELS[priority],
      count: counts.get(priority) ?? 0,
      tone: priority,
    }));
  }, [priorityMode, tasks, priorities]);
  const terms = useMemo(() => taskSearchTerms(query), [query]);
  const commentSearch = useFieldTaskCommentSearch(client, { teamId, eventId, userId, day: day && day !== noDay ? day : null },
    terms.join(' '), authorized && page === 'tasks');
  const displayed = useMemo(() => tasks.filter(task => matchesTaskManagementFilters(
    task,
    { day, halls, statuses, members, customers, priorities, reviewFilter },
    { priorityMode, review, terms, commentMatches: commentSearch.matches.get(task.row.taskId) },
  )), [tasks, day, halls, statuses, members, customers, priorities, reviewFilter, priorityMode, review, terms, commentSearch.matches]);
  const summary = useMemo(() => summarizeManagedTasks(displayed), [displayed]);
  const current = activeId === null ? undefined : tasks.find(task => task.row.taskId === activeId) ?? displayed[0];
  const confirmed = review ? tasks.filter(task => isTaskManagementConfirmed(review, task.state)).length : 0;
  const selectedTasks = tasks.filter(({ row }) => selected.has(row.taskId));
  const numberSelectedInFilter = displayed.filter(({ row }) => selected.has(row.taskId)).length;
  const canWrite = !!data?.snapshot.canWrite && !data.snapshot.finalized;
  const writable = canWrite && !error;
  const lockedDates = data?.snapshot.frozenDays;
  const deleteTargets = tasks.filter(task => deleteIds?.has(task.row.taskId));
  const {
    deletable, transactedDeletableTasks, allDeletable, settlementLockedTasks, requiresTransactedConfirmation, canDeletePartial,
  } = classifyTasksForDeletion(deleteTargets, lockedDates);
  const canAdd = !!catalog?.canAdd && writable && !catalogError;
  const visibleHalls = useMemo(() => visibleTaskEntryHalls(catalog, day, halls), [catalog, day, halls]);
  const showEmptyHalls = shouldShowEmptyTaskHalls(
    { statuses, members, customers, priorities, reviewFilter },
    { priorityMode, reviewActive: Boolean(review), terms },
  );
  // 手机列表只折叠摊位；桌面分组表同时折叠摊位与客户。两者共用同一组折叠状态。
  // 「全部收起／展开」以摊位为单位判断与收起，手动收起全部摊位后按钮即切换为「全部展开」。
  const desktopGroups = useMemo(() => isMobile ? undefined : buildDesktopTaskGroups(displayed, visibleHalls, showEmptyHalls),
    [isMobile, displayed, visibleHalls, showEmptyHalls]);
  const desktopCollapsibleGroups = useMemo(() => desktopGroups ? collectDesktopCollapsibleGroups(desktopGroups) : [],
    [desktopGroups]);
  const collapsibleBoothIds = useMemo(() => collectCollapsibleGroupIds(isMobile
    ? buildAdaptiveTaskGroups(displayed, visibleHalls, showEmptyHalls)
      .flatMap(dayGroup => dayGroup.halls.flatMap(hall => hall.booths.map(booth => ({ id: booth.id }))))
    : desktopCollapsibleGroups.map(group => ({ id: group.id }))),
  [isMobile, displayed, visibleHalls, showEmptyHalls, desktopCollapsibleGroups]);
  const globalCollapse = useMemo(() => computeGlobalCollapseState(collapsibleBoothIds, collapsedGroups),
    [collapsibleBoothIds, collapsedGroups]);
  function handleToggleGlobalCollapse() {
    setCollapsedGroups(previous => {
      const wasAllCollapsed = computeGlobalCollapseState(collapsibleBoothIds, previous).allCollapsed;
      const next = applyGlobalCollapseToggle(collapsibleBoothIds, previous);
      if (wasAllCollapsed) {
        // 无论从桌面还是手机点击「全部展开」，一并清掉对应桌面客户分组的折叠状态，避免切回桌面时客户行仍停留在收起态。
        for (const group of desktopCollapsibleGroups) {
          for (const customerId of group.customerIds ?? []) next.delete(customerId);
        }
      }
      return next;
    });
  }
  const hasActiveFilters = hasActiveTaskManagementFilters(
    { query, day, halls, statuses, members, customers, priorities, reviewFilter },
    { priorityMode, reviewActive: Boolean(review) },
  );
  const anySelectedLocked = selectedTasks.some(({ state }) => state.settlementFrozen || state.settlementLocationLocked);
  const canMoveSelection = canWrite && selectedTasks.length <= 100 && !anySelectedLocked
    && days.some(date => !lockedDates?.includes(date) && selectedTasks.some(({ row }) => row.eventDay !== date));
  const boothTasks = current ? tasks.filter(({ row }) => taskBoothGroup(row) === taskBoothGroup(current.row)) : [];
  const progressPercent = summary.total ? Math.round((summary.recorded / summary.total) * 100) : 0;
  const reviewPercent = tasks.length ? Math.round((confirmed / tasks.length) * 100) : 0;

  function saveReview(next: TaskManagementReview) {
    setReview(next);
    setPersistenceError(!writeTaskManagementReview(getLocalStorage(), reviewKey, next));
  }

  function toggleReview() {
    const latest = readTaskManagementReview(getLocalStorage(), reviewKey);
    saveReview(toggleTaskManagementReview(persistenceError ? savedReview : latest ?? savedReview));
    setReviewFilter('all');
    setNotice('');
  }

  function resetReview() {
    if (!window.confirm(`重置本活动的个人核对进度？目前已确认 ${confirmed} / ${tasks.length} 项，所有核对标记都将清空。`)) return;
    saveReview(startTaskManagementReview());
    setReviewFilter('all');
    setNotice('本活动全部任务已标记为未确认。');
  }

  function confirmTasks(items: ManagedTask[], checked: boolean) {
    if (!review) return;
    const latest = persistenceError ? review : readTaskManagementReview(getLocalStorage(), reviewKey) ?? review;
    if (latest.paused) return;
    saveReview(setTaskManagementConfirmation(latest, items.map(item => item.state), checked));
    setNotice('');
  }

  function selectTasks(items: ManagedTask[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const { row } of items) {
        if (checked) next.add(row.taskId);
        else next.delete(row.taskId);
      }
      return next;
    });
  }

  function refreshAll() {
    const epoch = ++refreshEpochRef.current;
    setRefreshing(true);
    setMetadataAttempt(value => value + 1);
    const minSpin = new Promise<void>(resolve => { window.setTimeout(resolve, 320); });
    void Promise.allSettled([coordinator.refreshTasks(), coordinator.refreshCatalog(), minSpin]).finally(() => {
      if (mountedRef.current && refreshEpochRef.current === epoch) setRefreshing(false);
    });
  }

  function showDetail() {
    setMobileSheetOpen(true);
    window.requestAnimationFrame(() => editorHost?.closest('.mobile-sheet-scroll, aside')?.scrollTo({ top: 0 }));
  }

  function openBoothEditor({ row }: ManagedTask) {
    setEditingBooth(taskBoothGroup(row));
    setEditor('booth');
    setNotice('');
  }

  async function saveBooth(draft: BoothManagementDraft, signal: AbortSignal) {
    const row = editingBoothTasks[0]?.row;
    if (!row || row.eventBoothId !== draft.boothId || row.boothIsMapped === false) throw new Error('此摊位的位置已变更。');
    let savedRevision: string | undefined;
    try {
      savedRevision = await boothWriter(draft, row.joinedBoothIds?.[0] ?? row.eventBoothId, signal);
    } catch (cause) {
      if (cause instanceof BoothManagementConflictError) {
        await Promise.allSettled([coordinator.refreshTasks(), coordinator.refreshCatalog()]);
      }
      throw cause;
    }
    if (signal.aborted) return;
    await coordinator.afterSave({ catalogAffected: false, revision: savedRevision }).catch(() => {});
    if (!signal.aborted) setNotice('摊位资料已保存。');
  }

  function entryTarget(location?: TaskEntryHall, booth?: TaskEntryBooth, joinedBoothCode?: string): EntryTarget {
    const chosenHall = location ?? (halls.length === 1 && visibleHalls.length === 1 ? visibleHalls[0] : undefined);
    const chosenDay = chosenHall ? chosenHall.day : day ? day === noDay ? null : day : undefined;
    const filteredCustomer = resolveFilteredCustomerIdentity(tasks.map(task => task.row), customers);
    return {
      day: chosenDay,
      hallId: chosenHall?.id,
      boothId: booth?.id,
      joinedBoothCode,
      initialCustomer: filteredCustomer.customerName,
      initialCustomerId: filteredCustomer.customerId,
      entrySource: booth ? 'booth' : 'general',
    };
  }

  function openEntry(target: EntryTarget) {
    liveEntryTargetRef.current = target;
    setEntryContext(previous => ({ key: previous.key + 1, ...target }));
    setEditor('add');
    setNotice('');
    void coordinator.ensureCatalogFresh().catch(() => {});
  }

  async function saveEntry(draft: TaskEntryDraft, signal: AbortSignal) {
    let taskIds: string[];
    try {
      taskIds = await entryWriter(draft, signal);
    } catch (cause) {
      if (cause instanceof TaskEntryConflictError) await coordinator.refreshCatalog().catch(() => {});
      throw cause;
    }
    if (signal.aborted) return;
    setActiveId(taskIds[0]);
    setDetailTab('edit');
    setNotice(`已添加 ${taskIds.length} 项商品。`);
    await coordinator.afterSave({ catalogAffected: false }).catch(() => {});
  }

  function openTask(id: string, fromLog = false) {
    setActiveId(id);
    setDetailTab('edit');
    setEditor('task');
    setNotice('');
    if (fromLog) {
      setPage('tasks');
      clearFilters();
    }
    showDetail();
  }

  function openReconciliation(taskId?: string) {
    const target = taskId ? tasks.find(task => task.row.taskId === taskId) : undefined;
    if (target) {
      const { row } = target;
      setActiveId(row.taskId);
      if (day && day !== (row.eventDay ?? noDay)) setDay(row.eventDay ?? noDay);
      const targetHall = taskHallFilter(row);
      if (halls.length > 0 && !halls.includes(targetHall)) setHalls([targetHall]);
      setReconciliationFocusKey(key => key + 1);
    }
    setReconciliationOpened(true);
    setPage('reconciliation');
  }

  function openTaskFromReconciliation(taskId: string) {
    setPage('tasks');
    openTask(taskId);
  }

  async function saved(message: string) {
    setNotice(message);
    await coordinator.afterSave({ catalogAffected: false }).catch(() => {});
  }

  async function refreshTaskEditor() {
    await Promise.allSettled([coordinator.refreshTasks(), coordinator.refreshCatalog()]);
  }

  async function savedItem(taskId: string, signal: AbortSignal, meta?: ManagedTaskSaveMeta) {
    setActiveId(taskId);
    await coordinator.afterSave(meta ?? { catalogAffected: false }).catch(() => {});
    if (signal.aborted) return;
    setItemEditorKey(key => key + 1);
    setNotice('商品资料已保存。');
  }

  function requestDelete(targets: readonly ManagedTask[]) {
    setDeleteError('');
    setDeletePurchaseHandling('void');
    setDeleteIds(new Set(targets.map(task => task.row.taskId)));
  }

  function closeDeleteDialog() {
    if (deletion.current) return;
    setDeleteIds(undefined);
    setDeletePurchaseHandling('void');
  }

  async function confirmDelete() {
    if (deletion.current || !writable || !allDeletable.length || boothDraftBlocksDelete) return;
    const request = new AbortController();
    deletion.current = request;
    setDeleting(true);
    setDeleteError('');
    // Snapshot everything used after the awaits so concurrent snapshot refreshes cannot skew the result.
    const targets = allDeletable;
    const transactedIds = new Set(transactedDeletableTasks.map(task => task.row.taskId));
    const handling = deletePurchaseHandling;
    const hadTransacted = requiresTransactedConfirmation;
    let removed = 0;
    let savedRevision: string | undefined;
    try {
      for (const chunk of chunkLocationItems(targets, 100)) {
        const id = operationId();
        const command = buildTaskRemoveCommand(chunk, { transactedTaskIds: transactedIds, purchaseHandling: handling });
        const revision = await withFieldRequestDeadline(request.signal, signal =>
          saveTaskLocation(scope, command, id, signal));
        if (revision) savedRevision = revision;
        removed += chunk.length;
      }
      if (request.signal.aborted) return;
      setSelected(new Set());
      setDeleteIds(undefined);
      setDeletePurchaseHandling('void');
      if (editor === 'batch' || (editor === 'booth' && editingBoothTasks.every(task => targets.includes(task)))) setEditor('task');
      if (current && targets.includes(current) && editor === 'task') {
        setActiveId(null);
        setMobileSheetOpen(false);
      }
      setNotice(hadTransacted && handling === 'to_unallocated'
        ? `已删除 ${removed} 项任务，对应实购商品已转为摊位未分配商品。`
        : hadTransacted
          ? `已删除 ${removed} 项任务（相关购买记录已作废并保留操作日志）。`
          : `已删除 ${removed} 项任务。`);
    } catch (cause) {
      if (request.signal.aborted) return;
      const message = cause instanceof Error ? cause.message : '暂时无法确认删除结果。';
      if (removed) {
        const done = new Set(targets.slice(0, removed).map(task => task.row.taskId));
        setDeleteIds(previous => previous && new Set([...previous].filter(id => !done.has(id))));
        setSelected(previous => new Set([...previous].filter(id => !done.has(id))));
      }
      setDeleteError(`${removed ? `已删除 ${removed} 项。 ` : ''}${message}`);
    } finally {
      if (!request.signal.aborted) {
        if (removed > 0) {
          await coordinator.afterSave({ catalogAffected: false, revision: savedRevision }).catch(() => {});
        } else {
          await coordinator.refreshTasks().catch(() => {});
        }
      }
      deletion.current = undefined;
      if (!request.signal.aborted) setDeleting(false);
    }
  }

  function changedBatch() {
    setMobileSheetOpen(false);
    setSelected(new Set());
    setEditor('task');
    void saved('批量改日已保存。');
  }

  function clearFilters() {
    setQuery('');
    setDay('');
    setHalls([]);
    setStatuses([]);
    setMembers([]);
    setCustomers([]);
    setPriorities([]);
    setReviewFilter('all');
  }

  const searchControl = <label className="task-management-filter-search">搜索
    <span className="task-management-search">
      <Search size={15} aria-hidden="true" />
      <input type="search" value={query} placeholder="摊位号、社团名、商品名或评论" onChange={event => setQuery(event.target.value)} />
      {query && <button type="button" className="task-management-search-clear" aria-label="清除搜索关键词" onClick={() => setQuery('')}>
        <X size={13} aria-hidden="true" />
      </button>}
    </span>
  </label>;
  const locationFilters = <>
    {showDayFilter && <label>活动日<select value={day} onChange={event => setDay(event.target.value)}>
      <option value="">全部日期</option>
      {days.map(item => <option key={item} value={item}>{dayLabel(item, days)}</option>)}
      {day && day !== noDay && !days.includes(day) && <option value={day}>{dayLabel(day, days)}</option>}
      {(hasUndatedDay || day === noDay) && <option value={noDay}>未指定日期</option>}
    </select></label>}
    {showHallFilter && <div className="task-management-filter-field">
      <label htmlFor={hallFilterId}>会场 / 展厅</label>
      <FilterPopoverSelect
        id={hallFilterId}
        multiple
        variant="field"
        scene={viewport.scene}
        icon="building"
        values={halls}
        allLabel="全部展厅"
        totalCount={tasks.length}
        groups={hallFilterGroups}
        ariaLabelPrefix="按会场或展厅筛选"
        searchPlaceholder="搜索会场或展厅…"
        searchAriaLabel="搜索会场或展厅"
        listboxLabel="会场与展厅列表"
        emptySearchText="没有匹配的会场或展厅"
        onChange={setHalls}
      />
    </div>}
  </>;
  const statusControl = <div className="task-management-filter-field">
    <label htmlFor={statusFilterId}>购买状态</label>
    <FilterPopoverSelect
      id={statusFilterId}
      multiple
      searchable={false}
      variant="field"
      scene={viewport.scene}
      icon="status"
      values={statuses}
      allLabel="全部状态"
      totalCount={tasks.length}
      options={statusFilterOptions}
      ariaLabelPrefix="按购买状态筛选"
      listboxLabel="购买状态列表"
      onChange={next => setStatuses(next as PurchaseStatusKey[])}
    />
  </div>;
  const priorityControl = priorityMode !== 'off' ? <div className="task-management-filter-field">
    <label htmlFor={priorityFilterId}>优先级</label>
    <FilterPopoverSelect
      id={priorityFilterId}
      multiple
      searchable={false}
      variant="field"
      scene={viewport.scene}
      icon="priority"
      values={priorities}
      allLabel="全部优先级"
      totalCount={tasks.length}
      options={priorityFilterOptions}
      ariaLabelPrefix="按优先级筛选"
      listboxLabel="优先级列表"
      onChange={next => setPriorities(next as DemandPriority[])}
    />
  </div> : null;
  const peopleFilters = <>
    <div className="task-management-filter-field">
      <label htmlFor={memberFilterId}>指派成员</label>
      <FilterPopoverSelect
        id={memberFilterId}
        multiple
        variant="field"
        scene={viewport.scene}
        icon="users"
        values={members}
        allLabel="全部成员"
        totalCount={tasks.length}
        options={memberFilterOptions}
        ariaLabelPrefix="按指派成员筛选"
        searchPlaceholder="搜索成员…"
        searchAriaLabel="搜索指派成员"
        listboxLabel="指派成员列表"
        emptySearchText="没有匹配的成员"
        onChange={setMembers}
      />
    </div>
    <div className="task-management-filter-field">
      <label htmlFor={customerFilterId}>客户</label>
      <FilterPopoverSelect
        id={customerFilterId}
        multiple
        variant="field"
        scene={viewport.scene}
        icon="user"
        values={customers}
        allLabel="全部客户"
        totalCount={tasks.length}
        options={customerFilterOptions}
        ariaLabelPrefix="按客户筛选"
        searchPlaceholder="搜索客户…"
        searchAriaLabel="搜索客户"
        listboxLabel="客户列表"
        emptySearchText="没有匹配的客户"
        onChange={setCustomers}
      />
    </div>
  </>;
  const visibleDesktopFilterCount = Number(showDayFilter) + Number(showHallFilter) + 1 + Number(priorityMode !== 'off') + 2;
  const filterControls = isMobile ? <TaskManagementMobileFilters search={searchControl} statuses={statuses} onStatuses={setStatuses}
    count={countSecondaryFilters({ day, hall: halls, member: members, customer: customers, priority: priorities, reviewFilter }, !!review, priorityMode !== 'off')}
    hasActiveFilters={hasActiveFilters} clearFilters={clearFilters}>
    {locationFilters}{priorityControl}{peopleFilters}
    {review && <label>核对确认状态<select value={reviewFilter} onChange={event => setReviewFilter(event.target.value as ReviewFilter)}>
      <option value="all">全部</option><option value="pending">未确认</option><option value="confirmed">已确认</option>
    </select></label>}
  </TaskManagementMobileFilters> : <div className="task-management-filters-panel">
    <div
      className="task-management-filters"
      data-has-priority={priorityMode !== 'off' || undefined}
      data-filter-count={visibleDesktopFilterCount}
    >
      {searchControl}{locationFilters}{statusControl}{priorityControl}{peopleFilters}
    </div>
    <button
      type="button"
      className="task-management-filters-reset"
      aria-label="重置所有筛选"
      title={hasActiveFilters ? '重置所有筛选' : '当前无激活筛选'}
      disabled={!hasActiveFilters}
      data-active={hasActiveFilters || undefined}
      onClick={clearFilters}
    >
      <FilterX size={15} aria-hidden="true" />
    </button>
  </div>;

  const renderedEditor: Editor = editor === 'add' && catalog ? 'add'
    : editor === 'ai' && catalog ? 'ai'
      : editor === 'booth' && data ? 'booth'
        : editor === 'batch' && selectedTasks.length && canMoveSelection ? 'batch' : 'task';
  const renderedEditorRef = useRef<Editor>(renderedEditor);
  renderedEditorRef.current = renderedEditor;
  const catalogVisible = authorized && page === 'tasks' && isTaskCatalogVisible({
    editor: renderedEditor, detailVisible: !isMobile || mobileSheetOpen, taskEditing: !!current && detailTab === 'edit',
    hasAddableBooths: !!catalog?.canAdd,
  });
  catalogUiActiveRef.current = catalogVisible;
  useEffect(() => {
    if (catalogVisible) void coordinator.ensureCatalogFresh().catch(() => {});
  }, [catalogVisible, coordinator]);
  const { activeTaskId, activeBoothId } = resolveListFocus(renderedEditor, current?.row.taskId, editingBooth);

  const activeEditorDirty = editorDirty(renderedEditor, dirty);
  useImperativeHandle(leaveGuard, () => (label, proceed) => guardSwitch(label, false, proceed));
  const boothDraftBlocksDelete = renderedEditor === 'booth' && dirty.booth;

  useEffect(() => {
    if (!denied && (authorized || loading)) return;
    setQuickConfirmOpen(false);
    setQuickConfirmSeed(null);
    setQuickCapabilities(null);
    setAiHandoffSeed(null);
  }, [denied, authorized, loading]);

  // 直接编辑预选的首项任务（尚未点选左侧行）时立即钉住 activeId，避免改筛选让 displayed[0] 换人而卸载编辑器丢稿。
  const currentTaskId = current?.row.taskId;
  useEffect(() => {
    if ((dirty.item || dirty.assignment || dirty.comment) && !activeId && currentTaskId) setActiveId(currentTaskId);
  }, [dirty.item, dirty.assignment, dirty.comment, activeId, currentTaskId]);

  useEffect(() => {
    if (!activeEditorDirty) setPendingSwitch(undefined);
  }, [activeEditorDirty]);

  useEffect(() => {
    if (page === 'tasks') return;
    dirtyRef.current = cleanEditors;
    setDirty(cleanEditors);
    setQuickConfirmOpen(false);
  }, [page]);

  useEffect(() => {
    if (!pendingSwitch) return;
    guardRef.current?.scrollIntoView({ block: 'nearest' });
    guardRef.current?.focus({ preventScroll: true });
  }, [pendingSwitch]);

  function commitSwitch(run: () => void) {
    dirtyRef.current = cleanEditors;
    setDirty(cleanEditors);
    setPendingSwitch(undefined);
    run();
  }

  /** 所有右侧编辑切换的统一入口：同一目标直接忽略；当前编辑有未保存修改时先在右侧顶部确认。 */
  function guardSwitch(label: string, isSameTarget: boolean, target: (() => void) | 'close') {
    const intent = target === 'close' ? 'close' : isSameTarget ? 'same' : 'switch';
    const transition = planEditorTransition(editorDirty(renderedEditorRef.current, dirtyRef.current), intent);
    if (transition.intent === 'same') {
      setPendingSwitch(undefined);
      return;
    }
    const run = () => {
      if (transition.intent === 'close') {
        // The user can rotate to the desktop inspector before confirming a mobile discard.
        if (transition.requiresConfirmation) setDiscardedDrafts(count => count + 1);
        setMobileSheetOpen(transition.open);
        setEditor(transition.editor);
      } else if (typeof target === 'function') target();
    };
    if (transition.requiresConfirmation) {
      setPendingSwitch({ label, run });
      showDetail();
      return;
    }
    commitSwitch(run);
  }

  function requestOpenTask(id: string) {
    const target = tasks.find(task => task.row.taskId === id);
    const label = target ? [target.row.boothCode, target.row.itemName].filter(Boolean).join(' · ') : '任务详情';
    const isSameTarget = page === 'tasks' && renderedEditor === 'task' && detailTab === 'edit' && current?.row.taskId === id;
    if (isSameTarget) {
      // 打开预选首项时钉住 activeId；再次点同一任务时保留编辑中的表单。
      setPendingSwitch(undefined);
      if (activeId !== id) setActiveId(id);
      showDetail();
      return;
    }
    guardSwitch(label, false, () => openTask(id));
  }

  function requestOpenBooth(task: ManagedTask) {
    const boothId = taskBoothGroup(task.row);
    showDetail();
    guardSwitch(`摊位 ${task.row.boothCode || '未匹配摊位'}`, renderedEditor === 'booth' && editingBooth === boothId,
      () => openBoothEditor(task));
  }

  function requestOpenEntry(location?: TaskEntryHall, booth?: TaskEntryBooth, joinedBoothCode?: string, aiPrefill?: TweetAiApplyPayload) {
    showDetail();
    const target: EntryTarget = { ...entryTarget(location, booth, joinedBoothCode), ...(aiPrefill ? { aiPrefill } : {}) };
    // 与表单内即时位置比对：开窗后在表单中改选其他摊位，再点原摊位的「+」不会被误判为同一目标。
    const live = liveEntryTargetRef.current;
    const same = !aiPrefill && renderedEditor === 'add' && live.day === target.day && live.hallId === target.hallId
      && live.boothId === target.boothId && live.joinedBoothCode === target.joinedBoothCode;
    const label = booth ? `为 ${joinedBoothCode ?? booth.code} 添加客户需求`
      : location ? `在 ${[location.venueName, location.name].filter(Boolean).join(' · ') || '展厅'} 添加任务` : '添加任务';
    guardSwitch(label, same, () => openEntry(target));
  }

  function requestOpenBatch() {
    showDetail();
    guardSwitch('批量改日', renderedEditor === 'batch', () => {
      setEditor('batch');
      setNotice('');
    });
  }

  function requestToggleAiPanel() {
    if (renderedEditorRef.current === 'ai') {
      guardSwitch('任务详情', false, () => {
        setEditor('task');
        setAiHandoffSeed(null);
      });
      return;
    }
    showDetail();
    guardSwitch('AI 追加功能', false, () => {
      setAiHandoffSeed(null);
      setAiPanelKey(value => value + 1);
      setEditor('ai');
      setNotice('');
      void coordinator.ensureCatalogFresh().catch(() => {});
    });
  }

  function handleQuickParseSuccess(payload: {
    result: Extract<TweetAiParseResult, { status: 'ok' }>;
    manualFiles: File[];
    fallbackBoothInfoUrl: string | null;
    hasPersonalPurchaseNote: boolean;
    capabilities: TweetAiCapabilities;
  }) {
    setQuickCapabilities(payload.capabilities);
    setQuickConfirmSeed({
      id: nextQuickSeedIdRef.current++,
      result: payload.result,
      manualFiles: payload.manualFiles,
      fallbackBoothInfoUrl: payload.fallbackBoothInfoUrl,
      hasPersonalPurchaseNote: payload.hasPersonalPurchaseNote,
    });
    setQuickConfirmOpen(true);
  }

  function handleQuickScrapeFallback(payload: {
    tweetUrl: string;
    userPurchaseNote: string;
    manualImageFile: File | null;
    scrapeMessage: string;
  }) {
    const seed: QuickBarScrapeHandoffSeed = {
      id: nextHandoffSeedIdRef.current++,
      ...payload,
    };
    showDetail();
    guardSwitch('AI 追加功能', false, () => {
      setAiHandoffSeed(seed);
      setAiPanelKey(value => value + 1);
      setEditor('ai');
      setNotice('');
      void coordinator.ensureCatalogFresh().catch(() => {});
    });
  }

  function handleQuickConfirmApply(payload: TweetAiApplyPayload): boolean {
    const isDirty = editorDirty(renderedEditorRef.current, dirtyRef.current);
    const plan = resolveQuickConfirmCommitPlan({ activeEditorDirty: isDirty });
    const target: EntryTarget = { ...entryTarget(), aiPrefill: payload };
    if (plan.shouldGuard) {
      setQuickConfirmOpen(false);
      guardSwitch('添加任务（AI 识别填入）', false, () => {
        openEntry(target);
        setAiHandoffSeed(null);
        clearQuickBarAndDraft();
      });
      return false;
    }
    commitSwitch(() => {
      openEntry(target);
      setAiHandoffSeed(null);
      clearQuickBarAndDraft();
    });
    return true;
  }

  function handleDedicatedAiApply(payload: TweetAiApplyPayload): boolean {
    const target: EntryTarget = { ...entryTarget(), aiPrefill: payload };
    commitSwitch(() => {
      openEntry(target);
      setAiHandoffSeed(null);
      clearQuickBarAndDraft();
    });
    return true;
  }

  function requestCloseMobileSheet() {
    guardSwitch('任务列表', false, 'close');
  }

  function requestCloseEditor() {
    if (window.matchMedia(TASK_MANAGEMENT_MOBILE_QUERY).matches) {
      requestCloseMobileSheet();
      return;
    }
    if (renderedEditor === 'task') {
      setEditor('task');
      return;
    }
    guardSwitch('任务详情', false, () => setEditor('task'));
  }

  function requestDetailTab(next: DetailTab) {
    guardSwitch(`${detailTabLabels[next]}分页`, next === detailTab, () => setDetailTab(next));
  }

  function requestPage(next: TaskManagementSubPage) {
    guardSwitch(subPageLabels[next], next === page, () => {
      if (next === 'reconciliation') openReconciliation();
      else setPage(next);
    });
  }

  function requestReconciliation(taskId: string) {
    guardSwitch(subPageLabels.reconciliation, false, () => openReconciliation(taskId));
  }

  function requestOpenPortalLinks() {
    if (!onOpenPortalLinks) return;
    guardSwitch('客户分享', false, onOpenPortalLinks);
  }

  // 宿主（嵌入模式侧栏）切换 controlledPage：任务编辑有未保存修改时，先让宿主高亮留在任务管理，
  // 再以右侧统一的未保存提示确认，确认放弃后才真正切页；否则直接同步。
  useEffect(() => {
    if (!controlledPage || controlledPage === internalPage) return;
    if (internalPage === 'tasks' && editorDirty(renderedEditor, dirtyRef.current) && callbacks.current.onPageChange) {
      const next = controlledPage;
      callbacks.current.onPageChange('tasks');
      setPendingSwitch({
        label: subPageLabels[next],
        run: () => {
          if (next === 'reconciliation') openReconciliation();
          else setPage(next);
        },
      });
      showDetail();
      return;
    }
    if (controlledPage === 'reconciliation') setReconciliationOpened(true);
    if (controlledPage !== 'tasks') setMobileSheetOpen(false);
    setInternalPage(controlledPage);
    // 仅在宿主改变 controlledPage 时处理；内部切页会经 onPageChange 同步回宿主。
  }, [controlledPage]);

  const requestOpenEntryRef = useRef(requestOpenEntry);
  requestOpenEntryRef.current = requestOpenEntry;
  useEffect(() => {
    if (!authorized || page !== 'tasks' || isMobile) return;
    function handleHotkey(event: KeyboardEvent) {
      const target = event.target instanceof Element ? event.target : null;
      const isEditableTarget = Boolean(
        target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"], [role="combobox"]'),
      );
      const hasOpenOverlay = Boolean(
        deleteIds
        || quickConfirmOpen
        || document.querySelector('dialog[open], [role="dialog"][data-open], [role="alertdialog"]'),
      );
      if (!shouldTriggerAddTaskHotkey({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        isComposing: event.isComposing,
        keyCode: event.keyCode,
        isEditableTarget,
        hasOpenOverlay,
        canAdd,
        isAlreadyAdding: renderedEditorRef.current === 'add',
        isMobile,
      })) return;
      event.preventDefault();
      requestOpenEntryRef.current();
    }
    window.addEventListener('keydown', handleHotkey);
    return () => window.removeEventListener('keydown', handleHotkey);
  }, [authorized, page, isMobile, canAdd, deleteIds, quickConfirmOpen]);

  let detail: ReactNode = <p className="task-management-empty">选择一项任务查看详情。</p>;
  if (renderedEditor === 'add' && catalog) {
    detail = <TaskEntryPanel priorityMode={priorityMode} key={entryContext.key} catalog={catalog} scope={scope} customerTaskCounts={customerTaskCounts}
      getExtraBoothProducts={getExtraBoothProducts}
      initialDay={entryContext.day} initialHallId={entryContext.hallId} initialBoothId={entryContext.boothId}
      initialJoinedBoothCode={entryContext.joinedBoothCode}
      initialCustomer={entryContext.initialCustomer}
      initialCustomerId={entryContext.initialCustomerId}
      entrySource={entryContext.entrySource}
      initialAiPrefill={entryContext.aiPrefill}
      lockedDays={lockedDates} onSave={saveEntry} onClose={requestCloseEditor} onDirtyChange={handleEntryDirtyChange}
      onTargetChange={handleEntryTargetChange}
      onAiApplied={clearQuickBarAndDraft} />;
  } else if (renderedEditor === 'ai' && catalog) {
    detail = <div className="task-management-ai-panel">
      {!isMobile && <header className="task-management-ai-header">
        <div className="task-management-ai-header-lead">
          <span className="task-management-ai-header-icon" aria-hidden="true">
            <Sparkles size={15} />
          </span>
          <div>
            <h2>AI 追加功能</h2>
            <p className="task-management-muted">粘贴推文链接、正文或品书截图，识别后在确认弹窗核对并填入表单。</p>
          </div>
        </div>
        <Button variant="ghost" size="icon" scene="crisp" className="size-8" aria-label="关闭 AI 追加功能" title="关闭" onClick={requestCloseEditor}>
          <X size={15} aria-hidden="true" />
        </Button>
      </header>}
      <TweetAiAutofillPanel
        key={aiPanelKey}
        client={client}
        scope={desktopAiScope}
        boothContext={desktopAiBoothContext}
        allowCatalogImageUpload={canAdd}
        confirmInModal
        hideHeader
        defaultExpanded
        confirmLabel="确认并填入表单"
        handoffSeed={aiHandoffSeed}
        scene="crisp"
        compact
        disabled={!canAdd}
        onDirtyChange={handleAiDirtyChange}
        onApply={handleDedicatedAiApply}
      />
    </div>;
  } else if (renderedEditor === 'booth' && data) {
    const row = editingBoothTasks[0]?.row;
    const mapped = !!row && row.boothIsMapped !== false;
    const boothWritable = mapped && writable && !lockedDates?.includes(row.eventDay ?? null);
    const target = row && catalog && catalogLookupIndex(catalog).byId.get(row.joinedBoothIds?.[0] ?? row.eventBoothId);
    const location = target?.hall.canAdd !== false && target?.hall.mapId === row?.eventMapId ? target?.hall : undefined;
    const booth = target?.booth;
    const boothCatalogProducts = (row?.joinedBoothIds ? booth?.joinedBooth : booth)?.existingProducts;
    detail = row ? <BoothManagementEditor priorityMode={priorityMode} key={editingBooth} scope={scope} tasks={editingBoothTasks}
      revision={data.snapshot.revision} writable={boothWritable} catalogProducts={boothCatalogProducts} onSave={saveBooth} onDelete={requestDelete} onClose={requestCloseEditor}
      lockedDays={lockedDates}
      onDirtyChange={handleBoothDirtyChange} onOpenTask={id => requestOpenTask(id)}
      onAddDemand={canAdd && boothWritable && location && booth
        ? () => requestOpenEntry(location, booth, row.joinedBoothIds ? row.boothCode : undefined) : undefined}
      onAiAddDemands={canAdd && boothWritable && location && booth
        ? payload => requestOpenEntry(location, booth, row.joinedBoothIds ? row.boothCode : undefined, payload) : undefined}
      onAiApplied={clearQuickBarAndDraft} />
      : <p className="task-management-empty">此摊位没有可编辑的任务。</p>;
  } else if (renderedEditor === 'batch' && selectedTasks.length && canMoveSelection) {
    const sourceDays = new Set(selectedTasks.map(task => task.row.eventDay ?? null));
    detail = <div className="task-management-batch-panel">
      <header className="task-management-batch-header">
        <div>
          <h2>批量改日</h2>
          <p className="task-management-muted ui-num">已选择 {selectedTasks.length} 项任务</p>
        </div>
        <Button variant="ghost" size="icon" scene="crisp" className="size-8" aria-label="关闭批量改日" onClick={requestCloseEditor}>
          <X size={15} aria-hidden="true" />
        </Button>
      </header>
      <FieldTaskLocationEditor {...scope} key={selectedTasks.map(({ row }) => row.taskId).join(',')}
        items={selectedTasks.map(({ state }) => state)} dates={days} lockedDates={lockedDates} saveDisabled={!writable}
        sourceDay={sourceDays.size === 1 ? [...sourceDays][0] : null}
        onSaved={changedBatch} onCancel={requestCloseEditor} onDirtyChange={handleBatchDirtyChange} />
    </div>;
  } else if (current) {
    const { row } = current;
    const boothPhoto = taskBoothPhoto(row);
    detail = <>
      <DetailHeader task={current} days={days} review={review} boothTasks={boothTasks} onConfirm={confirmTasks}
        onOpenBooth={requestOpenBooth} />
      <div className="task-management-detail-subbar">
        <span className="task-management-customer-chip">
          <UserRound size={12} aria-hidden="true" />
          <span>{row.customerName || '未指定客户'}</span>
        </span>
        <Button variant="ghost" size="sm" scene="crisp" className="task-management-reconciliation-link"
          onClick={() => requestReconciliation(row.taskId)}>
          <ReceiptText size={13} aria-hidden="true" />
          <span>在对照中查看</span>
          <ChevronRight size={13} aria-hidden="true" />
        </Button>
      </div>
      <Tabs
        scene="crisp"
        value={detailTab}
        onValueChange={next => requestDetailTab(next as DetailTab)}
        className="task-management-detail-tabs-root"
      >
        <TabsList variant="underline" aria-label="任务详情" className="w-full">
          <TabsTrigger value="edit">编辑</TabsTrigger>
          <TabsTrigger value="comments">评论</TabsTrigger>
          <TabsTrigger value="history">变更记录</TabsTrigger>
        </TabsList>
      </Tabs>
      {detailTab === 'edit' && <div className="task-management-detail-body">
        <ManagedTaskEditor priorityMode={priorityMode} key={`${row.taskId}:${itemEditorKey}`} scope={scope} task={current} catalog={catalog} days={days}
          boothTasks={boothTasks} revision={data!.snapshot.revision} onDelete={() => requestDelete([current])}
          lockedDays={lockedDates} disabled={!writable} soleBoothTask={boothTasks.length === 1} dayLabel={value => dayLabel(value, days)}
          onSaved={savedItem} onRefresh={refreshTaskEditor} onDirtyChange={handleItemDirtyChange} />
        {row.boothCustomerNote && <div className="task-management-booth-note">
          <h3>同摊客户备注</h3>
          <p className="task-management-task-note">{row.boothCustomerNote}</p>
        </div>}
        {boothPhoto && <section className="task-management-booth-note" aria-label="摊位图">
          <h3>摊位图</h3>
          <FieldDemandGallery {...scope} images={[boothPhoto]} label="摊位图" />
        </section>}
        <AssignmentEditor key={JSON.stringify([row.taskId, row.eventDay])} scope={scope} task={current}
          members={rosters.get(row.eventDay ?? null)} writable={writable}
          onSaved={() => saved('任务指派已保存。')} onRefresh={refreshAll} onDirtyChange={handleAssignmentDirtyChange} />
      </div>}
      {detailTab === 'comments' && <FieldTaskComments {...scope} taskId={row.taskId} canWrite={!error} imageJobs={commentImages}
        onDirtyChange={handleCommentDirtyChange} />}
      {detailTab === 'history' && <FieldTaskActivityLog {...scope} taskId={row.taskId} />}
    </>;
  }

  const guardBanner = pendingSwitch && activeEditorDirty && <div ref={guardRef} className="task-management-unsaved-guard" role="alertdialog"
    aria-live="polite" aria-labelledby={guardTitleId} aria-describedby={guardDescriptionId} tabIndex={-1}>
    <div className="task-management-unsaved-guard-text">
      <strong id={guardTitleId}>当前编辑有尚未保存的修改</strong>
      <p id={guardDescriptionId}>切换到「{pendingSwitch.label}」会放弃未保存的内容。</p>
    </div>
    <div className="task-management-unsaved-guard-actions">
      <Button variant="secondary" size="sm" scene={viewport.scene} onClick={() => commitSwitch(pendingSwitch.run)}>放弃修改并切换</Button>
      <Button variant="ghost" size="sm" scene={viewport.scene} onClick={() => setPendingSwitch(undefined)}>留在当前编辑</Button>
    </div>
  </div>;
  const emptyList = <div className="task-management-empty">
    <p>{tasks.length ? (commentSearch.loading ? '正在搜索…' : '没有匹配的任务。') : '本活动还没有任务。'}</p>
    {tasks.length > 0 && !commentSearch.loading && <Button variant="tonal" size="sm" scene={viewport.scene} onClick={clearFilters}>清除筛选</Button>}
  </div>;
  const moveDisabledTitle = anySelectedLocked ? '已选择受结算保护的任务，请到「对照」调整。'
    : selectedTasks.length > 100 ? '每次最多调整 100 项任务。' : !writable ? '当前无法修改任务。'
      : !canMoveSelection ? '没有可移动到的活动日。' : undefined;
  function clearSelection() {
    setSelected(new Set());
    if (editor === 'batch') setEditor('task');
  }

  return <section className="task-management" data-adaptive-mode={viewport.mode} data-ui-scene={viewport.scene}
    data-ui-root={isMobile ? '' : undefined} aria-label="任务管理工作区"
    onFocusCapture={event => { if (!isMobile && editorHost?.contains(event.target)) setMobileSheetOpen(true); }}>
    <header className="task-management-header">
      <div className="task-management-header-lead">
        {!embedded && onBack && <Button variant="ghost" size="sm" scene="crisp" className="task-management-back" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />返回活动
        </Button>}
        <p className="task-management-eyebrow">{eventName}</p>
        <h1>{page === 'tasks' ? '任务管理' : page === 'reconciliation' ? '对照与结算' : '操作日志'}</h1>
        <p className="task-management-subtitle">
          {page === 'tasks'
            ? '按活动日、展厅与摊位统一维护商品需求、指派分工与个人逐项核对。'
            : page === 'reconciliation'
              ? '原始需求、现场购买收据与正式结算版本三层分离，金额采用等宽数字对齐。'
              : '查看本活动全部任务编辑、指派与现场购买变更轨迹。'}
        </p>
      </div>
      <div className="task-management-header-controls">
        <div className="task-management-nav-row">
          <SegmentedControl<TaskManagementSubPage>
            fullWidth={isMobile}
            aria-label="任务管理导航"
            value={page}
            onValueChange={requestPage}
            size="sm"
            scene={viewport.scene}
          >
            <SegmentedControlItem value="tasks">任务管理</SegmentedControlItem>
            {authorized && <SegmentedControlItem value="reconciliation">对照</SegmentedControlItem>}
            <SegmentedControlItem value="log">操作日志</SegmentedControlItem>
          </SegmentedControl>
          <Button variant="secondary" size="sm" scene={viewport.scene} className="task-management-refresh"
            aria-label={refreshing ? '正在刷新' : '刷新'} title={refreshing ? '正在刷新…' : '刷新'}
            aria-busy={refreshing || undefined} disabled={refreshing} onClick={refreshAll}>
            <RotateCw size={14} className={refreshing ? 'animate-spin' : undefined} aria-hidden="true" />
            <span>{refreshing ? '刷新中' : '刷新'}</span>
          </Button>
        </div>
        {page === 'tasks' && authorized && <div className="task-management-heading-actions">
          {onOpenPortalLinks && <Button variant="secondary" size="sm" scene={viewport.scene} aria-label="客户分享" title="客户分享" onClick={requestOpenPortalLinks}>
            <Link2 size={15} aria-hidden="true" /><span>客户分享</span>
          </Button>}
          <Button variant={review ? 'tonal' : 'secondary'} size="sm" scene={viewport.scene} disabled={!review && !tasks.length}
            onClick={toggleReview} aria-pressed={Boolean(review)} title={review ? '退出核对，保留进度' : '进入核对模式'}>
            <ClipboardCheck size={15} aria-hidden="true" />
            {isMobile ? '核对' : '逐项核对'}
          </Button>
          {!isMobile && canAdd && <TaskAiQuickBar
            client={client}
            scope={desktopAiScope}
            disabled={!canAdd}
            aiPanelOpen={renderedEditor === 'ai'}
            hasPreservedDraft={Boolean(quickConfirmSeed && !quickConfirmOpen)}
            clearSignal={quickBarClearSignal}
            onToggleAiPanel={requestToggleAiPanel}
            onParseSuccess={handleQuickParseSuccess}
            onScrapeFallback={handleQuickScrapeFallback}
            onReopenDraft={() => setQuickConfirmOpen(true)}
          />}
          {!isMobile && <Button variant="primary" size="sm" scene="crisp" title="添加任务 (N)" disabled={!canAdd || editor === 'add'} onClick={() => requestOpenEntry()}>
            <Plus size={15} aria-hidden="true" />添加任务
          </Button>}
        </div>}
        {((page === 'reconciliation' && !isMobile) || (isMobile && page === 'log')) && authorized && onOpenPortalLinks && <div className="task-management-heading-actions">
          <Button variant="secondary" size="sm" scene={viewport.scene} aria-label="客户分享" title="客户分享" onClick={requestOpenPortalLinks}>
            <Link2 size={15} aria-hidden="true" /><span>客户分享</span>
          </Button>
        </div>}
      </div>
    </header>
    {error && <div className="task-management-inline-error" role="alert">
      <span>{error}</span>
      {!denied && <Button variant="ghost" size="sm" scene="crisp" onClick={refreshAll}>重试</Button>}
    </div>}
    {!authorized && loading && <p className="task-management-empty" role="status">正在读取任务…</p>}
    {authorized && reconciliationOpened && <div hidden={page !== 'reconciliation'} inert={page !== 'reconciliation'}>
      <RouteErrorBoundary variant="panel" resetKey={`${teamId}:${eventId}:${day}`}>
        <Suspense fallback={<p className="task-management-empty" role="status">正在打开对照…</p>}>
          <DesktopReconciliation scope={scope} tasks={tasks} days={days} day={day || 'all'} halls={halls}
            active={page === 'reconciliation'} refreshKey={metadataAttempt}
            onDayChange={value => setDay(value === 'all' ? '' : value)}
            onHallsChange={setHalls}
            selectedTaskId={activeId ?? null} onSelectTask={id => setActiveId(id ?? undefined)}
            onOpenTask={openTaskFromReconciliation} revision={data.snapshot.revision} onRevision={coordinator.refreshTasks}
            isMobile={isMobile} focusRequestKey={reconciliationFocusKey}
            onOpenPortalLinks={onOpenPortalLinks ? requestOpenPortalLinks : undefined} />
        </Suspense>
      </RouteErrorBoundary>
    </div>}
    {authorized && page === 'log' && <div className="task-management-surface task-management-log">
      <FieldTaskActivityLog {...scope} refreshKey={metadataAttempt} onTask={id => openTask(id, true)} />
    </div>}
    {authorized && page === 'tasks' && <>
      {isMobile ? <TaskManagementMobileSummary summary={summary} progressPercent={progressPercent}
        confirmed={review ? confirmed : undefined} total={tasks.length} /> : <dl className="task-management-kpi-grid" aria-label="任务范围概览">
        <div className="task-management-kpi-card">
          <dt><span>购买进度</span><span className="ui-num">{progressPercent}%</span></dt>
          <dd className="ui-num"><strong>{summary.recorded}</strong><span>/ {summary.total} 项</span></dd>
          <div className="task-management-kpi-bar" aria-hidden="true">
            <span style={{ width: `${progressPercent}%` }} />
          </div>
          <small className="ui-num">已买到 {summary.purchased} · 少货 {summary.partial} · 待执行 {summary.pending}</small>
        </div>
        <div className="task-management-kpi-card">
          <dt><span>涵盖摊位</span><span>{hasActiveFilters ? '当前筛选' : '全部范围'}</span></dt>
          <dd className="ui-num"><strong>{summary.boothCount}</strong><span>摊</span></dd>
          <small className="ui-num">{summary.hallCount} 展厅 · {summary.customerCount} 位客户</small>
        </div>
        <div className="task-management-kpi-card">
          <dt><span>计划预算</span><span>参考单价</span></dt>
          <dd className="ui-mono"><strong>{ledgerMoney(summary.plannedMinor)}</strong></dd>
          <small className="ui-num">{summary.plannedUnknown > 0 ? `${summary.plannedUnknown} 项参考价待定` : '当前范围已填参考价'}</small>
        </div>
        <div className="task-management-kpi-card">
          <dt><span>{review ? '个人核对' : '指派状态'}</span><span>{review ? '本机进度' : '分工概览'}</span></dt>
          {review ? <>
            <dd className="ui-num"><strong>{confirmed}</strong><span>/ {tasks.length} 项</span></dd>
            <div className="task-management-kpi-bar" aria-hidden="true">
              <span style={{ width: `${reviewPercent}%` }} />
            </div>
            <small>{confirmed === tasks.length && tasks.length ? '本活动已全部核对' : `剩余 ${Math.max(0, tasks.length - confirmed)} 项未确认`}</small>
          </> : <>
            <dd className="ui-num" data-warn={summary.unassigned > 0 || undefined}>
              <strong>{summary.unassigned}</strong><span>项未指派</span>
            </dd>
            <small>{summary.unassigned > 0 ? '可在右侧详情为任务分配跑手' : '当前筛选任务均已分配'}</small>
          </>}
        </div>
      </dl>}

      {review && <div className="task-management-review">
        <div className="task-management-review-lead">
          <strong className="ui-num">个人核对 · {confirmed} / {tasks.length}</strong>
          <small>{confirmed === tasks.length && tasks.length ? '已核对本活动全部任务' : '当前浏览器 · 仅在管理页显示'}</small>
        </div>
        <progress value={confirmed} max={tasks.length || 1} aria-label="本活动核对进度" />
        <div className="task-management-review-filter">
          <span className="task-management-review-filter-label">确认状态</span>
          <SegmentedControl<ReviewFilter>
            fullWidth={isMobile}
            aria-label="确认状态"
            value={reviewFilter}
            onValueChange={setReviewFilter}
            size="sm"
            scene={viewport.scene}
          >
            <SegmentedControlItem value="all">全部</SegmentedControlItem>
            <SegmentedControlItem value="pending">未确认</SegmentedControlItem>
            <SegmentedControlItem value="confirmed">已确认</SegmentedControlItem>
          </SegmentedControl>
        </div>
        <Button variant="ghost" size="sm" scene={viewport.scene}
          disabled={!Object.keys(review.confirmations).length} onClick={resetReview}>
          <RotateCw size={14} aria-hidden="true" />重置核对进度
        </Button>
      </div>}
      {persistenceError && <p className="task-management-inline-error" role="status">当前浏览器无法保存核对进度。此页仍可继续核对。</p>}
      {filterControls}
      {calendarError && <div className="task-management-inline-error" role="status">
        <span>活动日暂时无法完整读取。</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={refreshAll}>重试</Button>
      </div>}
      {catalogError && <div className="task-management-inline-error" role="status">
        <span>{catalogError}</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={() => { void coordinator.refreshCatalog().catch(() => {}); }}>重试</Button>
      </div>}
      {commentSearch.error && <div className="task-management-inline-error" role="status">
        <span>评论搜索暂时不可用。</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={commentSearch.retry}>重试</Button>
      </div>}
      <div className="task-management-meta">
        <div className="task-management-meta-count" aria-live="polite">
          <strong className="ui-num">{displayed.length} 项任务</strong>
          <span className="ui-num">本活动共 {tasks.length} 项</span>
          {commentSearch.loading && <span className="task-management-searching-pill">正在搜索评论…</span>}
        </div>
        <div className="task-management-meta-actions">
          {isMobile && <label className="tm-select-all"><TaskSelectionCheck checked={!!displayed.length && numberSelectedInFilter === displayed.length}
            indeterminate={numberSelectedInFilter > 0 && numberSelectedInFilter < displayed.length} disabled={!displayed.length}
            onChange={checked => selectTasks(displayed, checked)} />全选筛选结果</label>}
          {!isMobile && !!selectedTasks.length && <div className="task-management-selection-bar">
            <span className="ui-num">已选 <strong>{selectedTasks.length}</strong> 项</span>
            <Button variant="tonal" size="sm" scene="crisp" disabled={!writable || !canMoveSelection}
              title={moveDisabledTitle}
              onClick={requestOpenBatch}>
              <CalendarDays size={14} aria-hidden="true" />批量改日
            </Button>
            <Button variant="danger" size="sm" disabled={!writable || deleting} onClick={() => requestDelete(selectedTasks)}>批量删除</Button>
            <Button variant="ghost" size="sm" scene="crisp" onClick={clearSelection}>清除选择</Button>
          </div>}
          {globalCollapse.total > 0 && <button type="button" className="task-management-collapse-toggle"
            aria-pressed={globalCollapse.allCollapsed}
            aria-label={globalCollapse.allCollapsed ? '全部展开当前分组' : '全部收起当前分组'}
            title={globalCollapse.allCollapsed ? '全部展开' : '全部收起'}
            onClick={handleToggleGlobalCollapse}>
            {globalCollapse.allCollapsed
              ? <ChevronsUpDown size={14} aria-hidden="true" />
              : <ChevronsDownUp size={14} aria-hidden="true" />}
            <span>{globalCollapse.allCollapsed ? '全部展开' : '全部收起'}</span>
          </button>}
        </div>
      </div>
      {notice && <p className="task-management-success" role="status"><Check size={15} aria-hidden="true" />{notice}</p>}
      <div className="task-management-grid">
        {isMobile ? <TaskManagementMobileList priorityMode={priorityMode} tasks={displayed} halls={visibleHalls} showEmptyHalls={showEmptyHalls}
          dayLabel={value => dayLabel(value, days)} lockedDays={lockedDates} selected={selected} memberNames={memberNames}
          review={review} activeTaskId={activeTaskId} activeBoothId={activeBoothId} empty={emptyList}
          onTask={requestOpenTask} onBooth={requestOpenBooth} onAdd={canAdd ? requestOpenEntry : undefined}
          onSelect={selectTasks} onConfirm={confirmTasks}
          collapsed={collapsedGroups} onCollapsedChange={setCollapsedGroups} /> : <div className="task-management-surface task-management-table-wrap">
          <div className="task-management-table-scroll">
            {displayed.length || (showEmptyHalls && visibleHalls.length) ? <table aria-label="购买任务" className="task-management-table">
              <thead><tr>
                <th scope="col"><TaskSelectionCheck checked={displayed.length > 0 && numberSelectedInFilter === displayed.length}
                  indeterminate={numberSelectedInFilter > 0 && numberSelectedInFilter < displayed.length}
                  disabled={!displayed.length} onChange={checked => selectTasks(displayed, checked)} /></th>
                <th scope="col">商品</th><th scope="col">状态</th><th scope="col">指派</th>
                {review && <th scope="col">确认</th>}<th scope="col"><span className="task-management-sr">操作</span></th>
              </tr></thead>
              <TaskManagementGroups groups={desktopGroups} priorityMode={priorityMode} tasks={displayed} catalog={catalog} colSpan={taskTableColSpan(Boolean(review))}
                dayLabel={value => dayLabel(value, days)} selectedDay={day} selectedHall={halls}
                activeTaskId={activeTaskId} activeBoothId={activeBoothId}
                showEmptyHalls={showEmptyHalls} lockedDays={lockedDates}
                collapsed={collapsedGroups} onCollapsedChange={setCollapsedGroups}
                onSelectBooth={requestOpenBooth}
                onQuickAddBooth={canAdd ? requestOpenEntry : undefined}
                onAddHall={canAdd ? requestOpenEntry : undefined} renderTask={(task, meta) => {
                const { row, state } = task;
                const assignees = state.assigneeIds ?? [];
                const taskStatus = managedTaskStatus(task);
                const isCurrent = activeTaskId === row.taskId;
                return <tr key={row.taskId} className="task-management-task-row" data-current={isCurrent || undefined}
                  data-last-item={meta.isLastInCustomer || undefined} data-flat-row={meta.hideCustomerRow || undefined}
                  onClick={event => {
                    if (isInteractiveRowTarget(event.target)) return;
                    requestOpenTask(row.taskId);
                  }}>
                  <td data-stop-row><input type="checkbox" aria-label={'选中 ' + row.boothCode + ' · ' + row.itemName}
                    checked={selected.has(row.taskId)} onChange={event => selectTasks([task], event.currentTarget.checked)} /></td>
                  <td><button type="button" className="task-management-item-trigger" aria-current={isCurrent ? 'true' : undefined}
                    onClick={() => requestOpenTask(row.taskId)}>
                    <strong className="task-management-item">{row.itemName}</strong>
                    <small className="ui-mono">{row.referenceUnitPriceMinor != null && `${yen.format(row.referenceUnitPriceMinor)} `}× {row.quantityRequested}</small>
                  </button></td>
                  <td><span className="task-management-status" data-status={taskStatus}>{statusLabels[taskStatus]}</span></td>
                  <td>{assignees.length ? <div className="task-management-assignees">
                    {assignees.map(id => <span key={id}>{memberNames.get(id) ?? '成员'}</span>)}
                  </div> : <span className="task-management-muted">未指派</span>}</td>
                  {review && <td data-stop-row><label className="task-management-confirm" data-stop-row>
                    <input type="checkbox" checked={isTaskManagementConfirmed(review, state)}
                      aria-label={'确认 ' + row.boothCode + ' · ' + row.itemName}
                      onChange={event => confirmTasks([task], event.currentTarget.checked)} />
                    <span>{isTaskManagementConfirmed(review, state) ? '已确认' : '未确认'}</span>
                  </label></td>}
                  <td><span className="task-management-row-chevron" aria-hidden="true"><ChevronRight size={15} /></span></td>
                </tr>;
              }} />
            </table> : emptyList}
          </div>
        </div>}
        {isMobile ? <TaskManagementMobileSheet open={mobileSheetOpen}
          title={mobileSheetTitle(renderedEditor, editingBoothTasks[0]?.row.boothCode)}
          beforeClose={() => { if (!activeEditorDirty) return true; requestCloseMobileSheet(); return false; }}
          onClose={requestCloseMobileSheet}>
          <div className="task-management tm-sheet-detail" ref={mountEditor} />
        </TaskManagementMobileSheet> : <aside ref={mountEditor}
          className="task-management-surface task-management-detail" aria-label="当前任务详情" />}
        {editorHost && (!isMobile || mobileSheetOpen) && createPortal(<>{guardBanner}{detail}</>, editorHost, discardedDrafts)}
      </div>
      {isMobile && <footer className="tm-thumb-bar" data-selected={selectedTasks.length > 0 || undefined}>
        {selectedTasks.length ? <>
          <strong className="ui-num">已选 {selectedTasks.length} 项</strong>
          <Button scene="expressive" variant="tonal" disabled={!writable || !canMoveSelection} title={moveDisabledTitle}
            onClick={requestOpenBatch}><CalendarDays size={16} />批量改日</Button>
          <Button scene="expressive" variant="danger" size="sm" disabled={!writable || deleting} onClick={() => requestDelete(selectedTasks)}>批量删除</Button>
          <Button scene="expressive" variant="ghost" onClick={clearSelection}>清除</Button>
        </> : <>
          <span aria-live="polite" className="ui-num">{displayed.length}/{tasks.length} 项 · 已记录 {summary.recorded}</span>
          {canAdd && <Button scene="expressive" variant="primary" onClick={() => requestOpenEntry()}><Plus size={17} />添加任务</Button>}
        </>}
      </footer>}
    </>}
    <Dialog open={!!deleteIds} onOpenChange={open => { if (!open) closeDeleteDialog(); }}>
      <DialogContent scene={viewport.scene} showClose={!deleting} size={requiresTransactedConfirmation ? 'lg' : 'md'}>
        <DialogTitle>{requiresTransactedConfirmation ? '确认删除含购买记录的任务' : '删除任务'}</DialogTitle>
        <DialogDescription>{describeDeleteSelection(deleteTargets.length, settlementLockedTasks.length, transactedDeletableTasks.length)}</DialogDescription>
        <DialogBody>
          <div className="tm-delete-body">
            {deleteTargets.length === 1 && !settlementLockedTasks.length && !requiresTransactedConfirmation
              && <p>{describeDeleteTask(deleteTargets[0])}</p>}
            {settlementLockedTasks.length > 0 && <section className="tm-delete-section tm-delete-locked-box" aria-labelledby={`${deleteHandlingName}-locked`}>
              <h3 className="tm-delete-section-title" id={`${deleteHandlingName}-locked`}>
                <Lock size={14} aria-hidden="true" />
                <span>受结算保护，不会删除</span>
                <span className="tm-delete-count ui-num">{settlementLockedTasks.length} 项</span>
              </h3>
              <ul className="task-management-delete-list tm-delete-scroll tm-delete-locked-list" tabIndex={0} aria-labelledby={`${deleteHandlingName}-locked`}>
                {settlementLockedTasks.map(({ task, reason }) => <li key={task.row.taskId} className="tm-delete-locked-item">
                  <span className="tm-delete-locked-task">{describeDeleteTask(task)}</span>
                  <span className="tm-delete-reason">{reason}</span>
                </li>)}
              </ul>
            </section>}
            {transactedDeletableTasks.length > 0 && <section className="tm-delete-section tm-delete-transacted-box" aria-labelledby={`${deleteHandlingName}-transacted`}>
              <h3 className="tm-delete-section-title" id={`${deleteHandlingName}-transacted`}>
                <TriangleAlert size={14} aria-hidden="true" />
                <span>已有购买记录或执行结果</span>
                <span className="tm-delete-count ui-num">{transactedDeletableTasks.length} 项</span>
              </h3>
              <ul className="tm-delete-scroll tm-delete-transacted-list" tabIndex={0} aria-labelledby={`${deleteHandlingName}-transacted`}>
                {transactedDeletableTasks.map(task => {
                  const summary = summarizeTransactedDeleteTask(task);
                  return <li key={summary.taskId} className="tm-delete-transacted-item">
                    <span className="tm-delete-booth ui-mono">{summary.boothCode || '未匹配'}</span>
                    <span className="tm-delete-transacted-main">
                      <strong className="tm-delete-item-name">{summary.itemName}</strong>
                      <span className="tm-delete-customer">{summary.customerName}</span>
                    </span>
                    <span className="tm-delete-transacted-detail ui-mono ui-num" data-status={summary.statusLabel}>{summary.detailText}</span>
                  </li>;
                })}
              </ul>
            </section>}
            {requiresTransactedConfirmation && <fieldset className="tm-delete-handling-group" disabled={deleting}>
              <legend className="tm-delete-handling-legend">选择原购买记录的处理方式</legend>
              <label className="tm-delete-handling-option" data-value="void" data-checked={deletePurchaseHandling === 'void' || undefined}>
                <input type="radio" name={deleteHandlingName} value="void" className="tm-delete-handling-radio"
                  checked={deletePurchaseHandling === 'void'} onChange={() => setDeletePurchaseHandling('void')} />
                <span className="tm-delete-handling-text">
                  <strong>连同购买记录一并作废移除</strong>
                  <span>对照与结算不再计入该笔购买金额，操作日志完整保留作废前的购买快照。</span>
                </span>
              </label>
              <label className="tm-delete-handling-option" data-value="to_unallocated" data-checked={deletePurchaseHandling === 'to_unallocated' || undefined}>
                <input type="radio" name={deleteHandlingName} value="to_unallocated" className="tm-delete-handling-radio"
                  checked={deletePurchaseHandling === 'to_unallocated'} onChange={() => setDeletePurchaseHandling('to_unallocated')} />
                <span className="tm-delete-handling-text">
                  <strong>删除此客户需求，但将已购商品保留为该摊位「未分配商品（待分配）」</strong>
                  <span>适合现场确实已付款购入、仅取消原客户需求的情况；实购数量为 0 或仅标记完成无实购商品的任务会自动按作废归档，不产生 0 件未分配项。</span>
                </span>
              </label>
            </fieldset>}
            {boothDraftBlocksDelete ? <p>此摊位还有未保存的修改。请取消删除，先保存或放弃摊位修改，再删除任务。</p>
              : activeEditorDirty && <p>删除正在编辑的任务会放弃该任务尚未保存的修改。</p>}
            {deleteError && <p role="alert" className="task-management-inline-error">{deleteError}</p>}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button disabled={deleting} onClick={closeDeleteDialog}>取消</Button>
          <Button variant="danger" disabled={!writable || !allDeletable.length || boothDraftBlocksDelete} loading={deleting} onClick={confirmDelete}>
            {deleteConfirmLabel({
              count: allDeletable.length,
              plainCount: deletable.length,
              partial: canDeletePartial,
              transacted: requiresTransactedConfirmation,
              handling: deletePurchaseHandling,
            })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {authorized && !isMobile && (
      <TweetAiConfirmModal
        open={quickConfirmOpen && quickConfirmSeed !== null}
        onOpenChange={setQuickConfirmOpen}
        seed={quickConfirmSeed}
        boothContext={desktopAiBoothContext}
        allowCatalogImageUpload={canAdd && (quickCapabilities?.allowCatalogImageUpload ?? true)}
        confirmLabel="确认并填入表单"
        scene="crisp"
        disabled={!canAdd}
        onDiscard={() => {
          setQuickConfirmOpen(false);
          setQuickConfirmSeed(null);
        }}
        onConfirm={handleQuickConfirmApply}
      />
    )}
  </section>;
}

function describeDeleteTask({ row }: ManagedTask) {
  return `${row.customerName || '未指定客户'} · ${row.boothCode || '未匹配'} · ${row.itemName} × ${row.quantityRequested}`;
}

function describeDeleteSelection(total: number, locked: number, transacted: number) {
  if (!total) return '所选任务已不在当前清单中。';
  if (!locked && !transacted) return `确认删除选中的 ${total} 项任务？此操作不可撤销。`;
  const parts = [`已选择 ${total} 项任务`];
  if (locked) parts.push(`其中 ${locked} 项受结算保护，不会删除`);
  if (transacted) parts.push(`${transacted} 项已有购买记录或执行结果，需选择原购买记录的处理方式`);
  return `${parts.join('，')}。删除后不可撤销。`;
}

function deleteConfirmLabel({ count, plainCount, partial, transacted, handling }: {
  count: number;
  plainCount: number;
  partial: boolean;
  transacted: boolean;
  handling: PurchaseDeletionHandling;
}) {
  if (!count) return '没有可删除的任务';
  if (!transacted) return partial ? `仅删除未受结算保护的 ${count} 项任务` : `删除选中的 ${count} 项任务`;
  const action = handling === 'to_unallocated' ? '实购转为未分配' : '作废购买记录';
  if (partial) return `仅删除未受结算保护的 ${count} 项（${action}）`;
  if (!plainCount) return `删除 ${count} 项已购任务并${action}`;
  return `删除 ${count} 项任务并${action}`;
}

function getLocalStorage(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

export default function TaskManagementPage(props: Props) {
  return <ManagementWorkspace key={JSON.stringify([props.userId, props.teamId, props.eventId])} {...props} />;
}
