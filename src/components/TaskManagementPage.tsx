import {
  lazy, Suspense, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode,
  type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, CalendarDays, Check, ChevronRight, ChevronsDownUp, ChevronsUpDown, ClipboardCheck,
  FileSpreadsheet, FileUp, Link2, Lock, Plus, ReceiptText, RotateCw, Sparkles, TriangleAlert, UserRound, X,
} from 'lucide-react';
import { DEFAULT_PRIORITY_DISPLAY_STYLE, type ResolvedPriorityDisplayStyle } from '../domain/priority.ts';
import { createTaskRefreshCoordinator, isTaskCatalogVisible, subscribeTaskManagementChanges } from '../lib/booth-management.ts';
import { PriorityDisplayStyleProvider } from '../lib/priority-display-style.ts';
import { taskBoothPhoto } from '../lib/field-task-images.ts';
import { FieldReadAccessError, withFieldRequestDeadline } from '../lib/field-operations.ts';
import { summarizeTransactedDeleteTask } from '../lib/task-management-stage-8l.ts';
import { shouldEagerlyLoadTaskCatalog } from '../lib/task-catalog-throttle.ts';
import { catalogLookupIndex } from '../lib/task-entry-booth.ts';
import { loadEventDays } from '../lib/map-management.ts';
import {
  ensureDayBoothDictionariesLoaded, isTaskEntryCatalogDayLoaded, loadTaskEntryCatalog,
  mergeHydratedDayIntoCatalog, patchTaskEntryCatalog, type TaskEntryBooth, type TaskEntryCatalog, type TaskEntryHall,
} from '../lib/task-entry.ts';
import {
  loadManagedTasks, managedTaskStatus, taskBoothGroup, type ManagedTask, type ManagedTasks,
  type TaskManagementScope,
} from '../lib/task-management.ts';
import {
  isTaskManagementConfirmed, readTaskManagementReview, setTaskManagementConfirmation,
  startTaskManagementReview, taskManagementReviewKey, toggleTaskManagementReview, writeTaskManagementReview,
  type TaskManagementReview,
} from '../lib/task-management-review.ts';
import { isInteractiveRowTarget, resolveListFocus, taskTableColSpan } from '../lib/task-management-ux.ts';
import { shouldTriggerAddTaskHotkey } from '../lib/task-entry-ux.ts';
import {
  Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle, SegmentedControl,
  SegmentedControlItem, Tabs, TabsList, TabsTrigger,
} from '../ui/index.ts';
import { subscribeFieldTaskCommentSaves } from '../lib/field-task-comments.ts';
import {
  buildAdaptiveTaskGroups, buildDesktopTaskGroups, cleanEditors, editorDirty, mobileSheetTitle,
  resolveTaskManagementViewport, TASK_MANAGEMENT_MOBILE_QUERY, TASK_MANAGEMENT_TABLET_QUERY,
} from '../lib/task-management-adaptive.ts';
import {
  buildTaskProductSummaryGroups, collectProductSummaryCollapsibleBoothIds, readTaskListViewMode,
  summarizeTaskProductGroups, writeTaskListViewMode, type TaskManagementListViewMode,
} from '../lib/task-management-product-view.ts';
import { applyGlobalCollapseToggle, collectCollapsibleGroupIds, computeGlobalCollapseState } from '../lib/task-management-collapse.ts';
import RouteErrorBoundary from './RouteErrorBoundary.tsx';
import FieldTaskActivityLog from './FieldTaskActivityLog.tsx';
import BoothManagementEditor from './BoothManagementEditor.tsx';
import FieldTaskComments from './FieldTaskComments.tsx';
import { useFieldCommentImages } from './useFieldCommentImages.ts';
import FieldTaskLocationEditor, { FieldDemandGallery } from './FieldTaskLocationEditor.tsx';
import ManagedTaskEditor from './ManagedTaskEditor.tsx';
import TaskAiQuickBar from './TaskAiQuickBar.tsx';
import TaskEntryPanel from './TaskEntryPanel.tsx';
import TweetAiAutofillPanel, { type TweetAiApplyPayload } from './TweetAiAutofillPanel.tsx';
import TweetAiConfirmModal from './TweetAiConfirmModal.tsx';
import TaskManagementGroups, { collectDesktopCollapsibleGroups } from './TaskManagementGroups.tsx';
import { TaskManagementMobileList, TaskManagementMobileSheet } from './TaskManagementMobileShell.tsx';
import {
  detailTabLabels, subPageLabels, noDay, getLocalStorage, statusLabels, yen, dayLabel, AssignmentEditor,
  TaskSelectionCheck, DetailHeader, TaskReviewSummary, type TaskManagementSubPage, type DetailTab, type Editor,
  type EntryTarget, type EntryContext,
} from './task-management/TaskManagementViews.tsx';
import { describeDeleteTask, describeDeleteSelection, deleteConfirmLabel, useTaskDeletion, useTaskEditorActions } from './task-management/taskEdits.ts';
import { useTaskListFilters } from './task-management/useTaskListFilters.tsx';
import { useTaskAiEntry, useTaskEditorGuard } from './task-management/taskEditorTransitions.ts';
import TaskProductSummaryView from './task-management/TaskProductSummaryView.tsx';
import { TaskListViewModeToggle } from './task-management/TaskProductSummaryRowItem.tsx';
import './field-page.css';
import './task-management.css';
import './task-management-mobile.css';

const DesktopReconciliation = lazy(() => import('./DesktopReconciliation.tsx'));
const ExcelIoModals = lazy(() => import('./excel-io/ExcelIoModals.tsx'));

export type TaskManagementLeaveGuard = (label: string, proceed: () => void) => void;
type Props = TaskManagementScope & {
  eventName: string;
  teamName?: string;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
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

function ManagementWorkspace({
  client, teamId, eventId, userId, eventName, teamName, priorityDisplayStyle: providedPriorityDisplayStyle, onBack, leaveGuard,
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
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [listViewMode, setListViewMode] = useState<TaskManagementListViewMode>(() => readTaskListViewMode(getLocalStorage()));
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [activeId, setActiveId] = useState<string | null>();
  const [detailTab, setDetailTab] = useState<DetailTab>('edit');
  const [editor, setEditor] = useState<Editor>('task');
  const [editingBooth, setEditingBooth] = useState<string>();
  const [entryContext, setEntryContext] = useState<EntryContext>({ key: 0 });
  const liveEntryTargetRef = useRef<EntryTarget>({});
  const handleEntryTargetChange = useCallback((target: EntryTarget) => { liveEntryTargetRef.current = target; }, []);
  const [itemEditorKey, setItemEditorKey] = useState(0);
  const [excelModal, setExcelModal] = useState<'export' | 'import' | null>(null);
  const [notice, setNotice] = useState('');
  const [persistenceError, setPersistenceError] = useState(false);
  const callbacks = useRef({ onPageChange, onDayChange, onDaysLoaded });
  callbacks.current = { onPageChange, onDayChange, onDaysLoaded };

  function setPage(next: TaskManagementSubPage) {
    if (next === 'reconciliation') setReconciliationOpened(true);
    if (next !== 'tasks') setMobileSheetOpen(false);
    setInternalPage(next);
    callbacks.current.onPageChange?.(next);
  }

  const reviewKey = taskManagementReviewKey(teamId, eventId, userId);
  const [savedReview, setReview] = useState(() => readTaskManagementReview(getLocalStorage(), reviewKey));
  const review = savedReview?.paused ? null : savedReview;
  const catalogUiActiveRef = useRef(false);

  const tasksLifetimeRef = useRef<AbortController>(undefined);
  const catalogLifetimeRef = useRef<AbortController>(undefined);
  const dayRequests = useRef(new Map<string | null, { days: TaskEntryCatalog['days']; controller: AbortController }>());
  const catalogRef = useRef<TaskEntryCatalog | undefined>(catalog);
  catalogRef.current = catalog;
  const catalogBaselineTasksRef = useRef<ManagedTask[] | undefined>(undefined);
  const activeDayRef = useRef<string | null | undefined>(externalDay);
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
        const result = await withFieldRequestDeadline(signal, deadline =>
          loadTaskEntryCatalog({ client, teamId, eventId, userId }, deadline, { activeDay: activeDayRef.current }));
        if (signal.aborted) return;
        const latest = latestTasks.current;
        catalogBaselineTasksRef.current = baseline;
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

  const ensureCatalogDayLoaded = useCallback((targetDay: string | null) => {
    const baseCatalog = catalogRef.current;
    if (!baseCatalog || isTaskEntryCatalogDayLoaded(baseCatalog, targetDay)) return;
    const previous = dayRequests.current.get(targetDay);
    if (previous?.days === baseCatalog.days) return;
    previous?.controller.abort();
    const controller = new AbortController();
    dayRequests.current.set(targetDay, { days: baseCatalog.days, controller });
    void withFieldRequestDeadline(controller.signal, deadline =>
      ensureDayBoothDictionariesLoaded(baseCatalog, { client, teamId, eventId, userId }, targetDay, deadline))
      .then(hydrated => {
        if (controller.signal.aborted || hydrated === baseCatalog) return;
        setCatalog(current => {
          if (!current) return current;
          const merged = mergeHydratedDayIntoCatalog(current, hydrated, targetDay, baseCatalog);
          if (merged === current) return current;
          const baseline = catalogBaselineTasksRef.current;
          const latest = latestTasks.current;
          return baseline && latest && baseline !== latest ? patchTaskEntryCatalog(merged, baseline, latest) : merged;
        });
      })
      .catch(cause => {
        if (!controller.signal.aborted && catalogRef.current?.days === baseCatalog.days) {
          setCatalogError(cause instanceof Error ? cause.message : '暂时无法读取当天摊位字典。');
        }
      })
      .finally(() => {
        if (dayRequests.current.get(targetDay)?.controller === controller) dayRequests.current.delete(targetDay);
      });
  }, [client, teamId, eventId, userId]);

  useEffect(() => () => {
    for (const request of dayRequests.current.values()) request.controller.abort();
    dayRequests.current.clear();
  }, [client, teamId, eventId, userId]);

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

  const priorityDisplayStyle = data?.snapshot.priorityDisplayStyle ?? providedPriorityDisplayStyle ?? DEFAULT_PRIORITY_DISPLAY_STYLE;
  const list = useTaskListFilters({
    externalDay, callbacks, data, editingBooth, calendar, catalog, scope, metadataAttempt, authorized, page, review, viewport, isMobile, priorityDisplayStyle
  });
  const {
    tasks, displayed, visibleHalls, showEmptyHalls, days, summary, setReviewFilter, editingBoothTasks, halls,
    day, clearFilters, setDay, setHalls, priorityMode, customerTaskCounts, getExtraBoothProducts, rosters,
    commentSearch, filterControls, memberNames
  } = list;
  const filterDay = day || externalDay;
  activeDayRef.current = filterDay === noDay ? null : filterDay;
  useEffect(() => {
    if (catalog && day) ensureCatalogDayLoaded(day === noDay ? null : day);
  }, [catalog, day, ensureCatalogDayLoaded]);
  const boothEditorRow = editor === 'booth' ? editingBoothTasks[0]?.row : undefined;
  const boothEditorDay = boothEditorRow ? boothEditorRow.eventDay ?? null : undefined;
  useEffect(() => {
    if (catalog && boothEditorDay !== undefined) ensureCatalogDayLoaded(boothEditorDay);
  }, [catalog, boothEditorDay, ensureCatalogDayLoaded]);
  const current = activeId === null ? undefined : tasks.find(task => task.row.taskId === activeId) ?? displayed[0];
  const confirmed = review ? tasks.filter(task => isTaskManagementConfirmed(review, task.state)).length : 0;
  const selectedTasks = tasks.filter(({ row }) => selected.has(row.taskId));
  const numberSelectedInFilter = displayed.filter(({ row }) => selected.has(row.taskId)).length;
  const requireTaskProducts = data?.snapshot.requireTaskProducts ?? true;
  const aiBoothNoteEnabled = data?.snapshot.aiBoothNoteEnabled ?? false;
  const { assignmentEnabled } = list;
  const canWrite = !!data?.snapshot.canWrite && !data.snapshot.finalized;
  const writable = canWrite && !error;
  const lockedDates = data?.snapshot.frozenDays;
  const canAdd = !!catalog?.canAdd && writable && !catalogError;
  // 手机列表只折叠摊位；桌面分组表同时折叠摊位与客户。两者与商品汇总共用同一组摊位折叠状态。
  // 「全部收起／展开」以摊位为单位判断与收起，手动收起全部摊位后按钮即切换为「全部展开」。
  const desktopGroups = useMemo(() => (isMobile || listViewMode === 'products') ? undefined : buildDesktopTaskGroups(displayed, visibleHalls, showEmptyHalls), [isMobile, listViewMode, displayed, visibleHalls, showEmptyHalls]);
  const desktopCollapsibleGroups = useMemo(() => desktopGroups ? collectDesktopCollapsibleGroups(desktopGroups) : [], [desktopGroups]);
  const productSummaryGroups = useMemo(() => listViewMode === 'products' ? buildTaskProductSummaryGroups(displayed, visibleHalls, showEmptyHalls, { priorityMode }) : [], [listViewMode, displayed, visibleHalls, showEmptyHalls, priorityMode]);
  const productSummaryStats = useMemo(() => listViewMode === 'products' ? summarizeTaskProductGroups(productSummaryGroups) : undefined, [listViewMode, productSummaryGroups]);
  const collapsibleBoothIds = useMemo(() => collectCollapsibleGroupIds(listViewMode === 'products'
    ? collectProductSummaryCollapsibleBoothIds(productSummaryGroups).map(id => ({ id }))
    : isMobile ? buildAdaptiveTaskGroups(displayed, visibleHalls, showEmptyHalls).flatMap(d => d.halls.flatMap(h => h.booths.map(b => ({ id: b.id }))))
      : desktopCollapsibleGroups.map(group => ({ id: group.id }))),
  [listViewMode, productSummaryGroups, isMobile, displayed, visibleHalls, showEmptyHalls, desktopCollapsibleGroups]);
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

  const editActions = useTaskEditorActions({
    list, client, teamId, eventId, userId, setMobileSheetOpen, editorHost, setEditingBooth, setEditor,
    setNotice, coordinator, liveEntryTargetRef, setEntryContext, setActiveId, setDetailTab, setPage,
    setReconciliationFocusKey, setReconciliationOpened, setItemEditorKey, setSelected
  });
  const {
    showDetail, openTask, openBoothEditor, entryTarget, openEntry, openReconciliation, saveEntry, saveBooth,
    changedBatch, savedItem, refreshTaskEditor, saved, openTaskFromReconciliation
  } = editActions;

  const renderedEditor: Editor = editor === 'add' && catalog ? 'add'
    : editor === 'ai' && catalog ? 'ai'
      : editor === 'booth' && data ? 'booth'
        : editor === 'batch' && selectedTasks.length && canMoveSelection ? 'batch' : 'task';
  const guard = useTaskEditorGuard({
    setMobileSheetOpen, renderedEditor, current, activeId, setActiveId, setDiscardedDrafts, setEditor,
    showDetail
  });
  const {
    guardSwitch, dirty, dirtyRef, setDirty, setPendingSwitch, renderedEditorRef, commitSwitch,
    handleEntryDirtyChange, handleAiDirtyChange, handleBoothDirtyChange, handleBatchDirtyChange,
    handleItemDirtyChange, handleAssignmentDirtyChange, handleCommentDirtyChange, pendingSwitch,
    activeEditorDirty, guardRef, guardTitleId, guardDescriptionId
  } = guard;
  const catalogVisible = authorized && page === 'tasks' && isTaskCatalogVisible({
    editor: renderedEditor, detailVisible: !isMobile || mobileSheetOpen, taskEditing: !!current && detailTab === 'edit',
    hasAddableBooths: !!catalog?.canAdd,
  });
  catalogUiActiveRef.current = catalogVisible;
  useEffect(() => {
    if (catalogVisible) void coordinator.ensureCatalogFresh().catch(() => {});
  }, [catalogVisible, coordinator]);
  const { activeTaskId, activeBoothId } = resolveListFocus(renderedEditor, current?.row.taskId, editingBooth);

  useImperativeHandle(leaveGuard, () => (label, proceed) => guardSwitch(label, false, proceed));
  const boothDraftBlocksDelete = renderedEditor === 'booth' && dirty.booth;

  const {
    deleteIds, requestDelete, deleting, closeDeleteDialog, requiresTransactedConfirmation, deleteTargets,
    settlementLockedTasks, transactedDeletableTasks, deleteHandlingName, deletePurchaseHandling,
    setDeletePurchaseHandling, deleteError, allDeletable, confirmDelete, deletable, canDeletePartial
  } = useTaskDeletion({
    tasks, lockedDates, writable, boothDraftBlocksDelete, scope, setSelected, editor, editingBoothTasks,
    setEditor, current, setActiveId, setMobileSheetOpen, setNotice, coordinator
  });

  useEffect(() => {
    if (page === 'tasks') return;
    dirtyRef.current = cleanEditors;
    setDirty(cleanEditors);
    setQuickConfirmOpen(false);
  }, [page]);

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

  const {
    setQuickConfirmOpen, quickConfirmOpen, clearQuickBarAndDraft, aiPanelKey, desktopAiScope,
    desktopAiBoothContext, aiHandoffSeed, handleDedicatedAiApply, quickConfirmSeed, quickBarClearSignal,
    requestToggleAiPanel, handleQuickParseSuccess, handleQuickScrapeFallback, quickCapabilities,
    setQuickConfirmSeed, handleQuickConfirmApply
  } = useTaskAiEntry({
    editActions, guard, teamId, eventId, catalog, denied, authorized, loading, setEditor, setNotice,
    coordinator
  });

  const memberAiContext = desktopAiBoothContext && catalog ? {
    ...desktopAiBoothContext, crossDay: { scope, halls: catalog.halls, lockedDays: lockedDates, ensureDay: ensureCatalogDayLoaded },
  } : desktopAiBoothContext;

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
        || excelModal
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
  }, [authorized, page, isMobile, canAdd, deleteIds, quickConfirmOpen, excelModal]);

  let detail: ReactNode = <p className="task-management-empty">选择一项任务查看详情。</p>;
  if (renderedEditor === 'add' && catalog) {
    detail = <TaskEntryPanel aiBoothNoteEnabled={aiBoothNoteEnabled} requireTaskProducts={requireTaskProducts} priorityMode={priorityMode} key={entryContext.key} catalog={catalog} scope={scope} customerTaskCounts={customerTaskCounts}
      getExtraBoothProducts={getExtraBoothProducts}
      initialDay={entryContext.day} initialHallId={entryContext.hallId} initialBoothId={entryContext.boothId}
      initialJoinedBoothCode={entryContext.joinedBoothCode}
      initialCustomer={entryContext.initialCustomer}
      initialCustomerId={entryContext.initialCustomerId}
      entrySource={entryContext.entrySource}
      initialAiPrefill={entryContext.aiPrefill}
      lockedDays={lockedDates} onSave={saveEntry} onClose={requestCloseEditor} onDirtyChange={handleEntryDirtyChange}
      onTargetChange={handleEntryTargetChange}
      onEnsureDayLoaded={ensureCatalogDayLoaded}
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
        aiBoothNoteEnabled={aiBoothNoteEnabled} requireTaskProducts={requireTaskProducts}
        key={aiPanelKey}
        client={client}
        scope={desktopAiScope}
        boothContext={memberAiContext}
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
    detail = row ? <BoothManagementEditor aiBoothNoteEnabled={aiBoothNoteEnabled} requireTaskProducts={requireTaskProducts} priorityMode={priorityMode} key={editingBooth} scope={scope} tasks={editingBoothTasks}
      revision={data.snapshot.revision} writable={boothWritable} catalogProducts={boothCatalogProducts} onSave={saveBooth} onDelete={requestDelete} onClose={requestCloseEditor}
      lockedDays={lockedDates} halls={catalog?.halls}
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
        <ManagedTaskEditor requireTaskProducts={requireTaskProducts} priorityMode={priorityMode} key={`${row.taskId}:${itemEditorKey}`} scope={scope} task={current} catalog={catalog} days={days}
          boothTasks={boothTasks} revision={data!.snapshot.revision} onDelete={() => requestDelete([current])}
          lockedDays={lockedDates} disabled={!writable} soleBoothTask={boothTasks.length === 1} dayLabel={value => dayLabel(value, days)}
          onEnsureDayLoaded={ensureCatalogDayLoaded}
          onSaved={savedItem} onRefresh={refreshTaskEditor} onDirtyChange={handleItemDirtyChange} />
        {row.boothCustomerNote && <div className="task-management-booth-note">
          <h3>同摊客户备注</h3>
          <p className="task-management-task-note">{row.boothCustomerNote}</p>
        </div>}
        {boothPhoto && <section className="task-management-booth-note" aria-label="摊位图">
          <h3>摊位图</h3>
          <FieldDemandGallery {...scope} images={[boothPhoto]} label="摊位图" />
        </section>}
        {assignmentEnabled && <AssignmentEditor key={JSON.stringify([row.taskId, row.eventDay])} scope={scope} task={current}
          members={rosters.get(row.eventDay ?? null)} writable={writable}
          onSaved={() => saved('任务指派已保存。')} onRefresh={refreshAll} onDirtyChange={handleAssignmentDirtyChange} />}
      </div>}
      {detailTab === 'comments' && <FieldTaskComments assignmentEnabled={assignmentEnabled} {...scope} taskId={row.taskId} canWrite={!error} imageJobs={commentImages}
        onDirtyChange={handleCommentDirtyChange} />}
      {detailTab === 'history' && <FieldTaskActivityLog assignmentEnabled={assignmentEnabled} {...scope} taskId={row.taskId} />}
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

  function handleListViewModeChange(next: TaskManagementListViewMode) {
    if (next === listViewMode) return;
    const apply = () => { if (next === 'products') clearSelection(); setListViewMode(next); writeTaskListViewMode(getLocalStorage(), next); };
    if (next === 'products' && renderedEditor === 'batch' && activeEditorDirty) guardSwitch('按商品汇总', false, apply);
    else apply();
  }

  return <PriorityDisplayStyleProvider mode={priorityMode} style={priorityDisplayStyle}>
    <section className="task-management" data-adaptive-mode={viewport.mode} data-ui-scene={viewport.scene}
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
            ? (assignmentEnabled ? '按活动日、展厅与摊位统一维护商品需求、指派分工与个人逐项核对。' : '按活动日、展厅与摊位统一维护商品需求与个人逐项核对。')
            : page === 'reconciliation'
              ? '原始需求、现场购买收据与正式结算版本三层分离，金额采用等宽数字对齐。'
              : '查看本活动任务编辑与现场购买的变更轨迹。'}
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
          <Button variant="secondary" size="sm" scene={viewport.scene} className="task-management-excel-btn"
            aria-label="Excel 导出与模板" title="Excel 空白模板与筛选导出" onClick={() => setExcelModal('export')}>
            <FileSpreadsheet size={15} aria-hidden="true" /><span>Excel 导出</span>
          </Button>
          <Button variant="secondary" size="sm" scene={viewport.scene} className="task-management-excel-btn"
            aria-label="Excel 导入" title={writable ? '导入 Excel（.xlsx / .zip）并预检冲突' : '当前无法写入任务'}
            disabled={!writable || !catalog} onClick={() => setExcelModal('import')}>
            <FileUp size={15} aria-hidden="true" /><span>Excel 导入</span>
          </Button>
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
          <DesktopReconciliation assignmentEnabled={assignmentEnabled} memberNames={memberNames} scope={scope} tasks={tasks} days={days} day={day || 'all'} halls={halls}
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
      <FieldTaskActivityLog assignmentEnabled={assignmentEnabled} {...scope} refreshKey={metadataAttempt} onTask={id => openTask(id, true)} />
    </div>}
    {authorized && page === 'tasks' && <>
      <TaskReviewSummary assignmentEnabled={assignmentEnabled}
        summary={summary} taskCount={tasks.length} hasActiveFilters={list.hasActiveFilters}
        reviewFilter={list.reviewFilter} setReviewFilter={setReviewFilter} isMobile={isMobile} progressPercent={progressPercent}
        review={review} confirmed={confirmed} reviewPercent={reviewPercent} viewport={viewport}
        resetReview={resetReview} persistenceError={persistenceError} />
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
      <div className="task-management-meta" data-view-mode={listViewMode}>
        <div className="task-management-meta-count" aria-live="polite">
          {listViewMode === 'products' && productSummaryStats
            ? <><strong className="ui-num">{productSummaryStats.productCount} 种商品</strong><span className="ui-num">{displayed.length} 项任务 · 共需 {productSummaryStats.totalRequested} 件</span></>
            : <><strong className="ui-num">{displayed.length} 项任务</strong><span className="ui-num">本活动共 {tasks.length} 项</span></>}
          {commentSearch.loading && <span className="task-management-searching-pill">正在搜索评论…</span>}
        </div>
        <TaskListViewModeToggle value={listViewMode} onChange={handleListViewModeChange} isMobile={isMobile} scene={viewport.scene} />
        <div className="task-management-meta-actions">
          {isMobile && listViewMode === 'tasks' && <label className="tm-select-all"><TaskSelectionCheck checked={!!displayed.length && numberSelectedInFilter === displayed.length}
            indeterminate={numberSelectedInFilter > 0 && numberSelectedInFilter < displayed.length} disabled={!displayed.length}
            onChange={checked => selectTasks(displayed, checked)} />全选筛选结果</label>}
          {!isMobile && listViewMode === 'tasks' && !!selectedTasks.length && <div className="task-management-selection-bar">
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
        {listViewMode === 'products' ? <TaskProductSummaryView days={productSummaryGroups} scope={scope} priorityMode={priorityMode}
          isMobile={isMobile} dayLabel={value => dayLabel(value, days)} lockedDays={lockedDates} activeTaskId={activeTaskId} activeBoothId={activeBoothId}
          collapsed={collapsedGroups} onCollapsedChange={setCollapsedGroups} onSelectTask={requestOpenTask} onSelectBooth={requestOpenBooth}
          onQuickAddBooth={canAdd ? requestOpenEntry : undefined} onAddHall={canAdd ? requestOpenEntry : undefined} empty={emptyList} />
          : isMobile ? <TaskManagementMobileList assignmentEnabled={assignmentEnabled} priorityMode={priorityMode} tasks={displayed} halls={visibleHalls} showEmptyHalls={showEmptyHalls}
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
                <th scope="col">商品</th><th scope="col">状态</th>{assignmentEnabled && <th scope="col">指派</th>}
                {review && <th scope="col">确认</th>}<th scope="col"><span className="task-management-sr">操作</span></th>
              </tr></thead>
              <TaskManagementGroups groups={desktopGroups} priorityMode={priorityMode} tasks={displayed} catalog={catalog} colSpan={taskTableColSpan(Boolean(review)) - Number(!assignmentEnabled)}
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
                  <td data-stop-row><input type="checkbox" aria-label={'选中 ' + row.boothCode + ' · ' + (row.itemName.trim() || '纯摊位任务')}
                    checked={selected.has(row.taskId)} onChange={event => selectTasks([task], event.currentTarget.checked)} /></td>
                  <td><button type="button" className="task-management-item-trigger" aria-current={isCurrent ? 'true' : undefined}
                    onClick={() => requestOpenTask(row.taskId)}>
                    <strong className="task-management-item">{row.itemName.trim() || '纯摊位任务'}</strong>
                    <small className="ui-mono">{row.referenceUnitPriceMinor != null && `${yen.format(row.referenceUnitPriceMinor)} `}× {row.quantityRequested}</small>
                  </button></td>
                  <td><span className="task-management-status" data-status={taskStatus}>{statusLabels[taskStatus]}</span></td>
                  {assignmentEnabled && <td>{assignees.length ? <div className="task-management-assignees">
                    {assignees.map(id => <span key={id}>{memberNames.get(id) ?? '成员'}</span>)}
                  </div> : <span className="task-management-muted">未指派</span>}</td>}
                  {review && <td data-stop-row><label className="task-management-confirm" data-stop-row>
                    <input type="checkbox" checked={isTaskManagementConfirmed(review, state)}
                      aria-label={'确认 ' + row.boothCode + ' · ' + (row.itemName.trim() || '纯摊位任务')}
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
                      <strong className="tm-delete-item-name">{summary.itemName || '纯摊位任务'}</strong>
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
        aiBoothNoteEnabled={aiBoothNoteEnabled} requireTaskProducts={requireTaskProducts}
        open={quickConfirmOpen && quickConfirmSeed !== null}
        onOpenChange={setQuickConfirmOpen}
        seed={quickConfirmSeed}
        boothContext={memberAiContext}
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
    {authorized && excelModal && (
      <RouteErrorBoundary variant="panel" resetKey={`excel-${excelModal}`}>
        <Suspense fallback={null}>
          <ExcelIoModals
            modal={excelModal}
            onClose={() => setExcelModal(null)}
            scene={viewport.scene}
            isMobile={isMobile}
            scope={scope}
            eventName={eventName}
            teamName={teamName}
            days={days}
            allTasks={tasks}
            filteredTasks={displayed}
            hasActiveFilters={list.hasActiveFilters}
            catalog={catalog}
            assignmentEnabled={assignmentEnabled}
            requireTaskProducts={requireTaskProducts}
            priorityMode={priorityMode}
            priorityDisplayStyle={priorityDisplayStyle}
            lockedDays={lockedDates}
            baselineRevision={data.snapshot.revision}
            onImportCommitted={async result => {
              const parts: string[] = [];
              if (result.addedCount > 0) parts.push(`新增 ${result.addedCount} 项`);
              if (result.updatedCount > 0) parts.push(`更新 ${result.updatedCount} 项`);
              if (result.deletedCount > 0) parts.push(`移除 ${result.deletedCount} 项`);
              if (parts.length) setNotice(`Excel 导入已完成：${parts.join('，')}。`);
              setMetadataAttempt(value => value + 1);
              await Promise.allSettled([coordinator.refreshTasks(), coordinator.refreshCatalog()]);
            }}
          />
        </Suspense>
      </RouteErrorBoundary>
    )}
  </section>
  </PriorityDisplayStyleProvider>;
}

export default function TaskManagementPage(props: Props) {
  return <ManagementWorkspace key={JSON.stringify([props.userId, props.teamId, props.eventId])} {...props} />;
}
