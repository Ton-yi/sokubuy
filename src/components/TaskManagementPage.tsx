import { lazy, Suspense, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref, type SetStateAction } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft, CalendarDays, Check, ChevronRight, ChevronsDownUp, ChevronsUpDown, ClipboardCheck,
  Link2, Lock, Plus, ReceiptText, RotateCw, Sparkles, TriangleAlert, UserRound, X,
} from 'lucide-react';
import { DEFAULT_PRIORITY_DISPLAY_STYLE, type ResolvedPriorityDisplayStyle } from '../domain/priority.ts';
import { createTaskRefreshCoordinator, isTaskCatalogVisible, subscribeTaskManagementChanges } from '../lib/booth-management.ts';
import { useTaskCatalogFinderHost } from './task-management/useTaskCatalogFinderHost.tsx';
import { useTaskBulkAiHost } from './task-management/useTaskBulkAiHost.tsx';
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
import { loadManagedTasks, taskBoothGroup, type ManagedTask, type ManagedTasks, type TaskManagementScope } from '../lib/task-management.ts';
import {
  isTaskManagementConfirmed, readTaskManagementReview, setTaskManagementConfirmation,
  startTaskManagementReview, taskManagementReviewKey, toggleTaskManagementReview, writeTaskManagementReview,
  type TaskManagementReview,
} from '../lib/task-management-review.ts';
import { resolveListFocus } from '../lib/task-management-ux.ts';
import { shouldTriggerAddTaskHotkey } from '../lib/task-entry-ux.ts';
import { Button, Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogTitle, SegmentedControl, SegmentedControlItem, Tabs, TabsList, TabsTrigger } from '../ui/index.ts';
import { subscribeFieldTaskCommentSaves } from '../lib/field-task-comments.ts';
import {
  buildAdaptiveTaskGroups, buildDesktopTaskGroups, cleanEditors, editorDirty, mobileSheetTitle,
  resolveTaskManagementViewport, TASK_MANAGEMENT_MOBILE_QUERY, TASK_MANAGEMENT_TABLET_QUERY,
} from '../lib/task-management-adaptive.ts';
import {
  buildTaskProductSummaryGroups, collectProductSummaryCollapsibleBoothIds, readTaskListViewMode,
  summarizeTaskProductGroups, writeTaskListViewMode, type TaskManagementListViewMode,
} from '../lib/task-management-product-view.ts';
import { buildTaskGalleryCards } from '../lib/task-management-gallery.ts';
import { applyGlobalCollapseToggle, collectCollapsibleGroupIds, computeGlobalCollapseState } from '../lib/task-management-collapse.ts';
import { resolveDefaultCollapsedSet, summarizeDisplayedOverview } from '../lib/task-management-booth-summary.ts';
import { formatBoothProductReferencePrice } from '../lib/booth-product-catalog.ts';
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
  getDetailTabLabel, getSubPageLabel, noDay, getLocalStorage, dayLabel, AssignmentEditor,
  TaskSelectionCheck, DetailHeader, TaskReviewSummary, type TaskManagementSubPage, type DetailTab, type Editor,
  type EntryTarget, type EntryContext,
} from './task-management/TaskManagementViews.tsx';
import { useTasksMessages } from '../i18n/tasks.ts';
import { describeDeleteTask, describeDeleteSelection, deleteConfirmLabel, useTaskDeletion, useTaskEditorActions } from './task-management/taskEdits.ts';
import { useTaskListFilters } from './task-management/useTaskListFilters.tsx';
import { useTaskAiEntry, useTaskEditorGuard } from './task-management/taskEditorTransitions.ts';
import TaskProductSummaryView from './task-management/TaskProductSummaryView.tsx';
import { TaskListViewModeToggle } from './task-management/TaskProductSummaryRowItem.tsx';
import TaskGalleryView from './task-management/TaskGalleryView.tsx';
import TaskBatchBar from './task-management/TaskBatchBar.tsx';
import TaskToolbarMoreMenu from './task-management/TaskToolbarMoreMenu.tsx';
import { useTaskInspectorPane } from './task-management/useTaskInspectorPane.ts';
import { TASK_INSPECTOR_ID, TaskInspectorResizeHandle, TaskInspectorToggleButton, TaskInspectorTopBar } from './task-management/TaskInspectorChrome.tsx';
import { ReconciliationNavMenu, type ReconciliationViewTab } from './reconciliation/ReconciliationNavMenu.tsx';
import './field-page.css';
import './task-management.css';
import './task-management-mobile.css';
import './task-management/task-inspector.css';
import './task-management/task-hub-cards.css';

const DesktopReconciliation = lazy(() => import('./DesktopReconciliation.tsx'));
const ExcelIoModals = lazy(() => import('./excel-io/ExcelIoModals.tsx'));

export type TaskManagementLeaveGuard = (label: string, proceed: () => void) => void;
type Props = TaskManagementScope & {
  eventName: string; eventSearchKeywords?: string | null; onEventSearchKeywordsSaved?: (next: string | null) => void;
  teamName?: string;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  leaveGuard?: Ref<TaskManagementLeaveGuard>;
  refreshTasksRef?: Ref<(eventId: string) => void>;
  onBack?: () => void;
  controlledPage?: TaskManagementSubPage;
  onPageChange?: (page: TaskManagementSubPage) => void;
  externalDay?: string;
  onDayChange?: (day: string) => void;
  onDaysLoaded?: (days: readonly string[]) => void;
  onOpenPortalLinks?: () => void;
  initialFilter?: { assigneeId?: string; boothCode?: string; nonce: number } | null;
  embedded?: boolean;
};

function ManagementWorkspace({
  client, teamId, eventId, userId, eventName, eventSearchKeywords, onEventSearchKeywordsSaved, teamName, priorityDisplayStyle: providedPriorityDisplayStyle, onBack, leaveGuard, refreshTasksRef,
  controlledPage, onPageChange, externalDay, onDayChange, onDaysLoaded, onOpenPortalLinks, initialFilter, embedded = false,
}: Props) {
  const { locale, t } = useTasksMessages();
  const tRef = useRef(t); tRef.current = t;
  const scope = { client, teamId, eventId, userId };
  const [viewport, setViewport] = useState(() => resolveTaskManagementViewport(typeof window === 'undefined' ? 1180 : window.innerWidth));
  const isMobile = viewport.mode === 'mobile';
  const inspector = useTaskInspectorPane(isMobile);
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
  const [reconciliationTab, setReconciliationTab] = useState<ReconciliationViewTab>('ledger');
  const [reconciliationClientCount, setReconciliationClientCount] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [listViewMode, setListViewMode] = useState<TaskManagementListViewMode>(() => readTaskListViewMode(getLocalStorage()));
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  // 桌面任务卡片默认收起，因此只记录已展开的摊位与手动收起的客户；商品汇总与手机列表默认展开，沿用 collapsedGroups。
  const [{ taskExpandedBooths, taskCollapsedCustomers }, setTaskFold] = useState(() => ({ taskExpandedBooths: new Set<string>(), taskCollapsedCustomers: new Set<string>() }));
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
        setError(cause instanceof Error ? cause.message : tRef.current('tmLoadError'));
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
        setCatalogError(cause instanceof Error ? cause.message : tRef.current('tmCatalogLoadError'));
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
          setCatalogError(cause instanceof Error ? cause.message : tRef.current('tmDayBoothLoadError'));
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
    externalDay, callbacks, data, editingBooth, calendar, catalog, scope, metadataAttempt, authorized, page, review, viewport, isMobile, priorityDisplayStyle, initialFilter,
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
  // 手机列表与商品汇总只折叠摊位，共用 collapsedGroups；桌面任务卡片同时折叠摊位与客户，状态另存。
  // 「全部收起／展开」以摊位为单位判断与收起，手动收起全部摊位后按钮即切换为「全部展开」。
  const isTaskCards = !isMobile && listViewMode === 'tasks';
  const desktopGroups = useMemo(() => isTaskCards ? buildDesktopTaskGroups(displayed, visibleHalls, showEmptyHalls) : undefined, [isTaskCards, displayed, visibleHalls, showEmptyHalls]);
  const desktopCollapsibleGroups = useMemo(() => desktopGroups ? collectDesktopCollapsibleGroups(desktopGroups) : [], [desktopGroups]);
  const desktopBoothIds = useMemo(() => desktopCollapsibleGroups.map(group => group.id), [desktopCollapsibleGroups]);
  const taskOverview = useMemo(() => isTaskCards ? summarizeDisplayedOverview(displayed, desktopBoothIds.length) : undefined, [isTaskCards, displayed, desktopBoothIds]);
  const productSummaryGroups = useMemo(() => listViewMode === 'products' ? buildTaskProductSummaryGroups(displayed, visibleHalls, showEmptyHalls, { priorityMode }) : [], [listViewMode, displayed, visibleHalls, showEmptyHalls, priorityMode]);
  const productSummaryStats = useMemo(() => listViewMode === 'products' ? summarizeTaskProductGroups(productSummaryGroups) : undefined, [listViewMode, productSummaryGroups]);
  const galleryCards = useMemo(() => listViewMode === 'gallery' ? buildTaskGalleryCards(displayed, { priorityMode }) : [], [listViewMode, displayed, priorityMode]);
  const collapsibleBoothIds = useMemo(() => listViewMode === 'gallery' ? [] : collectCollapsibleGroupIds(listViewMode === 'products'
    ? collectProductSummaryCollapsibleBoothIds(productSummaryGroups).map(id => ({ id }))
    : isMobile ? buildAdaptiveTaskGroups(displayed, visibleHalls, showEmptyHalls).flatMap(d => d.halls.flatMap(h => h.booths.map(b => ({ id: b.id }))))
      : desktopBoothIds.map(id => ({ id }))),
  [listViewMode, productSummaryGroups, isMobile, displayed, visibleHalls, showEmptyHalls, desktopBoothIds]);
  const activeCollapsedGroups = useMemo(() => isTaskCards
    ? resolveDefaultCollapsedSet(desktopBoothIds, taskExpandedBooths, taskCollapsedCustomers) : collapsedGroups,
  [isTaskCards, desktopBoothIds, taskExpandedBooths, taskCollapsedCustomers, collapsedGroups]);
  const globalCollapse = useMemo(() => computeGlobalCollapseState(collapsibleBoothIds, activeCollapsedGroups),
    [collapsibleBoothIds, activeCollapsedGroups]);
  function updateActiveCollapsed(action: SetStateAction<Set<string>>) {
    if (!isTaskCards) { setCollapsedGroups(action); return; }
    setTaskFold(previous => {
      const collapsed = resolveDefaultCollapsedSet(desktopBoothIds, previous.taskExpandedBooths, previous.taskCollapsedCustomers);
      const next = typeof action === 'function' ? action(collapsed) : action;
      if (next === collapsed) return previous;
      // 只改写当前可见的摊位；被筛选隐藏的摊位保留原来的展开状态。
      const expanded = new Set(previous.taskExpandedBooths);
      for (const id of desktopBoothIds) {
        if (next.has(id)) expanded.delete(id);
        else expanded.add(id);
      }
      const boothIds = new Set(desktopBoothIds);
      return { taskExpandedBooths: expanded, taskCollapsedCustomers: new Set([...next].filter(id => !boothIds.has(id))) };
    });
  }
  function handleToggleGlobalCollapse() {
    updateActiveCollapsed(previous => {
      const wasAllCollapsed = computeGlobalCollapseState(collapsibleBoothIds, previous).allCollapsed;
      const next = applyGlobalCollapseToggle(collapsibleBoothIds, previous);
      if (wasAllCollapsed) {
        // 桌面任务卡片「全部展开」时一并展开客户分组，否则摊位打开后仍看不到任务。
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
    if (!window.confirm(t('tmResetReviewConfirm', { confirmed, total: tasks.length }))) return;
    saveReview(startTaskManagementReview());
    setReviewFilter('all');
    setNotice(t('tmResetReviewNotice'));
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
    // showDetail 统一经此打开详情（任务、摊位、添加、批量、对照跳转与未保存确认）；桌面收起时一并展开，确认条不会落在隐藏面板里。
    setMobileSheetOpen: next => { if (next === true && !isMobile) inspector.expandInspector(); setMobileSheetOpen(next); },
    list, client, teamId, eventId, userId, editorHost, setEditingBooth, setEditor, setNotice, coordinator, liveEntryTargetRef, setEntryContext, setActiveId, setDetailTab, setPage,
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
  useImperativeHandle(refreshTasksRef, () => changedEventId => { if (changedEventId === eventId) void coordinator.refreshTasks(); }, [coordinator, eventId]);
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
    const label = target ? [target.row.boothCode, target.row.itemName].filter(Boolean).join(' · ') : t('tmDetailTitle');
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
    guardSwitch(t('tmBoothTitle', { code: task.row.boothCode || t('commonUnmatchedBooth') }), renderedEditor === 'booth' && editingBooth === boothId,
      () => openBoothEditor(task));
  }

  function requestOpenEntry(location?: TaskEntryHall, booth?: TaskEntryBooth, joinedBoothCode?: string, aiPrefill?: TweetAiApplyPayload) {
    showDetail();
    const target: EntryTarget = { ...entryTarget(location, booth, joinedBoothCode), ...(aiPrefill ? { aiPrefill } : {}) };
    // 与表单内即时位置比对：开窗后在表单中改选其他摊位，再点原摊位的「+」不会被误判为同一目标。
    const live = liveEntryTargetRef.current;
    const same = !aiPrefill && renderedEditor === 'add' && live.day === target.day && live.hallId === target.hallId
      && live.boothId === target.boothId && live.joinedBoothCode === target.joinedBoothCode;
    const label = booth ? t('tmAddCustomerForBooth', { code: joinedBoothCode ?? booth.code })
      : location ? t('tmAddTaskInHall', { hall: [location.venueName, location.name].filter(Boolean).join(' · ') || t('tmHallFallback') }) : t('tmAddTask');
    guardSwitch(label, same, () => openEntry(target));
  }

  function requestOpenBatch() {
    showDetail();
    guardSwitch(t('tmBatchMoveDay'), renderedEditor === 'batch', () => {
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
    guardSwitch(t('tmTaskList'), false, 'close');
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
    guardSwitch(t('tmDetailTitle'), false, () => setEditor('task'));
  }

  function requestDetailTab(next: DetailTab) {
    guardSwitch(t('tmDetailTabPage', { label: getDetailTabLabel(next, locale) }), next === detailTab, () => setDetailTab(next));
  }

  function requestPage(next: TaskManagementSubPage) {
    guardSwitch(getSubPageLabel(next, locale), next === page, () => {
      if (next === 'reconciliation') openReconciliation();
      else setPage(next);
    });
  }

  function requestReconciliationTab(next: ReconciliationViewTab) {
    if (page === 'reconciliation') { setReconciliationTab(next); return; }
    guardSwitch(getSubPageLabel('reconciliation', locale), false, () => { setReconciliationTab(next); openReconciliation(); });
  }

  function requestReconciliation(taskId: string) {
    guardSwitch(getSubPageLabel('reconciliation', locale), false, () => { setReconciliationTab('ledger'); openReconciliation(taskId); });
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
        label: getSubPageLabel(next, locale),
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
  requestOpenEntryRef.current = () => inspector.revealOr(renderedEditor === 'add', requestOpenEntry);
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
        isAlreadyAdding: renderedEditorRef.current === 'add' && !inspector.collapsed,
        isMobile,
      })) return;
      event.preventDefault();
      requestOpenEntryRef.current();
    }
    window.addEventListener('keydown', handleHotkey);
    return () => window.removeEventListener('keydown', handleHotkey);
  }, [authorized, page, isMobile, canAdd, deleteIds, quickConfirmOpen, excelModal, inspector.collapsed]);

  let detail: ReactNode = <p className="task-management-empty">{t('tmSelectTaskPrompt')}</p>;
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
            <h2>{t('tmAiAppendTitle')}</h2>
            <p className="task-management-muted">{t('tmAiAppendHint')}</p>
          </div>
        </div>
        <Button variant="ghost" size="icon" scene="crisp" className="size-8" aria-label={t('tmAiAppendCloseAria')} title={t('commonClose')} onClick={requestCloseEditor}>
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
        confirmLabel={t('tmAiConfirmFill')}
        handoffSeed={aiHandoffSeed}
        scene="crisp"
        compact
        disabled={!canAdd}
        onDirtyChange={handleAiDirtyChange}
        onApply={payload => { inspector.expandInspector(); return handleDedicatedAiApply(payload); }}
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
      : <p className="task-management-empty">{t('tmBoothNoEditableTasks')}</p>;
  } else if (renderedEditor === 'batch' && selectedTasks.length && canMoveSelection) {
    const sourceDays = new Set(selectedTasks.map(task => task.row.eventDay ?? null));
    detail = <div className="task-management-batch-panel">
      <header className="task-management-batch-header">
        <div>
          <h2>{t('tmBatchMoveDay')}</h2>
          <p className="task-management-muted ui-num">{t('tmBatchMoveSelectedCount', { count: selectedTasks.length })}</p>
        </div>
        <Button variant="ghost" size="icon" scene="crisp" className="size-8" aria-label={t('tmBatchMoveCloseAria')} onClick={requestCloseEditor}>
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
          <span>{row.customerName || t('commonUnspecifiedCustomer')}</span>
        </span>
        <Button variant="ghost" size="sm" scene="crisp" className="task-management-reconciliation-link"
          onClick={() => requestReconciliation(row.taskId)}>
          <ReceiptText size={13} aria-hidden="true" />
          <span>{t('tmViewInReconciliation')}</span>
          <ChevronRight size={13} aria-hidden="true" />
        </Button>
      </div>
      <Tabs
        scene="crisp"
        value={detailTab}
        onValueChange={next => requestDetailTab(next as DetailTab)}
        className="task-management-detail-tabs-root"
      >
        <TabsList variant="underline" aria-label={t('tmDetailTitle')} className="w-full">
          <TabsTrigger value="edit">{t('tmDetailTabEdit')}</TabsTrigger>
          <TabsTrigger value="comments">{t('tmDetailTabComments')}</TabsTrigger>
          <TabsTrigger value="history">{t('tmDetailTabActivity')}</TabsTrigger>
        </TabsList>
      </Tabs>
      {detailTab === 'edit' && <div className="task-management-detail-body">
        <ManagedTaskEditor requireTaskProducts={requireTaskProducts} priorityMode={priorityMode} key={`${row.taskId}:${itemEditorKey}`} scope={scope} task={current} catalog={catalog} days={days}
          boothTasks={boothTasks} revision={data!.snapshot.revision} onDelete={() => requestDelete([current])}
          lockedDays={lockedDates} disabled={!writable} soleBoothTask={boothTasks.length === 1} dayLabel={value => dayLabel(value, days, locale)}
          onEnsureDayLoaded={ensureCatalogDayLoaded}
          onSaved={savedItem} onRefresh={refreshTaskEditor} onDirtyChange={handleItemDirtyChange} />
        {row.boothCustomerNote && <div className="task-management-booth-note">
          <h3>{t('tmBoothCustomerNoteLabel')}</h3>
          <p className="task-management-task-note">{row.boothCustomerNote}</p>
        </div>}
        {boothPhoto && <section className="task-management-booth-note" /* aria-label="摊位图" */ aria-label={t('tmBoothPhotoLabel')}>
          <h3>{t('tmBoothPhotoLabel')}</h3>
          <FieldDemandGallery {...scope} images={[boothPhoto]} label={t('tmBoothPhotoLabel')} />
        </section>}
        {assignmentEnabled && <AssignmentEditor key={JSON.stringify([row.taskId, row.eventDay])} scope={scope} task={current}
          members={rosters.get(row.eventDay ?? null)} writable={writable}
          onSaved={() => saved(t('tmAssignmentSaved'))} onRefresh={refreshAll} onDirtyChange={handleAssignmentDirtyChange} />}
      </div>}
      {detailTab === 'comments' && <FieldTaskComments assignmentEnabled={assignmentEnabled} {...scope} taskId={row.taskId} canWrite={!error} imageJobs={commentImages}
        onDirtyChange={handleCommentDirtyChange} />}
      {detailTab === 'history' && <FieldTaskActivityLog assignmentEnabled={assignmentEnabled} {...scope} taskId={row.taskId} />}
    </>;
  }

  const guardBanner = pendingSwitch && activeEditorDirty && <div ref={guardRef} className="task-management-unsaved-guard" role="alertdialog"
    aria-live="polite" aria-labelledby={guardTitleId} aria-describedby={guardDescriptionId} tabIndex={-1}>
    <div className="task-management-unsaved-guard-text">
      <strong id={guardTitleId}>{t('tmUnsavedTitle')}</strong>
      <p id={guardDescriptionId}>{t('tmUnsavedBody', { target: pendingSwitch.label === '客户分享' ? t('tmCustomerShare') : pendingSwitch.label })}</p>
    </div>
    <div className="task-management-unsaved-guard-actions">
      <Button variant="secondary" size="sm" scene={viewport.scene} onClick={() => commitSwitch(pendingSwitch.run)}>{t('tmDiscardAndSwitch')}</Button>
      <Button variant="ghost" size="sm" scene={viewport.scene} onClick={() => setPendingSwitch(undefined)}>{t('tmStayEditing')}</Button>
    </div>
  </div>;
  const catalogFinder = useTaskCatalogFinderHost({
    scope, eventName, eventSearchKeywords, onEventSearchKeywordsSaved, tasks, lockedDays: lockedDates, revision: data?.snapshot.revision, writable, authorized, scene: viewport.scene,
    onRefreshTasks: coordinator.refreshTasks,
    onBatchSavedNotice: msg => { setNotice(msg); setMetadataAttempt(v => v + 1); void Promise.allSettled([coordinator.refreshTasks(), coordinator.refreshCatalog()]); },
  });
  const bulkAi = useTaskBulkAiHost({ scope, eventName, days, defaultDay: filterDay && filterDay !== noDay ? filterDay : days[0] ?? null, priorityMode, existingTasks: tasks, authorized, canAdd, scene: viewport.scene,
    onCommittedNotice: msg => { setNotice(msg); setMetadataAttempt(v => v + 1); void Promise.allSettled([coordinator.refreshTasks(), coordinator.refreshCatalog()]); } });

  const emptyTasksAlt = writable && !isMobile ? { label: t('emptyTasksAltImport'), disabled: !catalog, run: () => setExcelModal('import') }
    : onOpenPortalLinks ? { label: t('emptyTasksAltPortal'), disabled: false, run: requestOpenPortalLinks } : undefined;
  const emptyList = <div className="task-management-empty">
    <p>{tasks.length ? (commentSearch.loading ? t('tmSearching') : t('tmNoMatchingTasks')) : t('emptyTasksValue')}</p>
    {tasks.length > 0 && !commentSearch.loading && <Button variant="tonal" size="sm" scene={viewport.scene} onClick={clearFilters}>{t('tmClearFilters')}</Button>}
    {!tasks.length && canAdd && <Button variant="primary" size="sm" scene={viewport.scene} onClick={() => inspector.revealOr(renderedEditor === 'add', requestOpenEntry)}>
      <Plus size={15} aria-hidden="true" />{t('emptyTasksPrimaryAdd')}
    </Button>}
    {!tasks.length && emptyTasksAlt && <Button variant="ghost" size="sm" scene={viewport.scene} disabled={emptyTasksAlt.disabled} onClick={emptyTasksAlt.run}>{emptyTasksAlt.label}</Button>}
  </div>;
  const moveDisabledTitle = anySelectedLocked ? t('tmProtectedMoveHint')
    : selectedTasks.length > 100 ? t('tmMaxBatchMoveHint') : !writable ? t('tmCannotEditNow')
      : !canMoveSelection ? t('tmNoTargetDayHint') : undefined;
  function clearSelection() {
    setSelected(new Set());
    if (editor === 'batch') setEditor('task');
  }

  function handleListViewModeChange(next: TaskManagementListViewMode) {
    if (next === listViewMode) return;
    const apply = () => { if (next !== 'tasks') clearSelection(); setListViewMode(next); writeTaskListViewMode(getLocalStorage(), next); };
    if (next !== 'tasks' && renderedEditor === 'batch' && activeEditorDirty) guardSwitch(t(next === 'products' ? 'tmProductSummaryTitle' : 'tmProdViewGallery'), false, apply);
    else apply();
  }

  return <PriorityDisplayStyleProvider mode={priorityMode} style={priorityDisplayStyle}>
    <section className="task-management" data-adaptive-mode={viewport.mode} data-ui-scene={viewport.scene}
    data-ui-root={isMobile ? '' : undefined} aria-label={t('tmWorkspaceAria')}
    onFocusCapture={event => { if (!isMobile && editorHost?.contains(event.target)) setMobileSheetOpen(true); }}>
    <header className="task-management-header">
      <div className="task-management-header-lead">
        {!embedded && onBack && <Button variant="ghost" size="sm" scene="crisp" className="task-management-back" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />{t('tmBackToEvent')}
        </Button>}
        <p className="task-management-eyebrow">{eventName}</p>
        <h1>{t(page === 'tasks' ? 'tmHeadingManage' : page === 'reconciliation' ? 'tmHeadingReconcile' : 'tmHeadingActivity')}</h1>
        <p className="task-management-subtitle">
          {page === 'tasks'
            ? t(assignmentEnabled ? 'tmSubtitleWithAssign' : 'tmSubtitleNoAssign')
            : t(page === 'reconciliation' ? 'tmSubtitleReconcile' : 'tmSubtitleActivity')}
        </p>
      </div>
      <div className="task-management-header-controls">
        <div className="task-management-nav-row">
          <SegmentedControl<TaskManagementSubPage>
            fullWidth={isMobile}
            aria-label={t('tmNavAria')}
            value={page}
            onValueChange={requestPage}
            size="sm"
            scene={viewport.scene}
          >
            <SegmentedControlItem value="tasks">{t('tmTabManage')}</SegmentedControlItem>
            {authorized && <ReconciliationNavMenu active={page === 'reconciliation'} subTab={reconciliationTab} clientCount={reconciliationClientCount} isMobile={isMobile} onSelect={requestReconciliationTab} />}
            <SegmentedControlItem value="log">{t('tmTabActivity')}</SegmentedControlItem>
          </SegmentedControl>
          <Button variant="secondary" size="sm" scene={viewport.scene} className="task-management-refresh"
            aria-label={t(refreshing ? 'tmRefreshingAria' : 'commonRefresh')} title={t(refreshing ? 'tmRefreshingTitle' : 'commonRefresh')}
            aria-busy={refreshing || undefined} disabled={refreshing} onClick={refreshAll}>
            <RotateCw size={14} className={refreshing ? 'animate-spin' : undefined} aria-hidden="true" />
            <span>{t(refreshing ? 'commonRefreshing' : 'commonRefresh')}</span>
          </Button>
        </div>
        {page === 'tasks' && authorized && <div className="task-management-heading-actions">
          <TaskToolbarMoreMenu scene={viewport.scene} isMobile={isMobile} writable={writable} hasCatalog={Boolean(catalog)}
            missingCatalogCount={catalogFinder.missingCount} onOpenBatchCatalogFinder={catalogFinder.openBatch} canAdd={canAdd} onOpenBulkAi={bulkAi.openBulkAi}
            onExportExcel={() => setExcelModal('export')} onImportExcel={() => setExcelModal('import')}
            onOpenPortalLinks={onOpenPortalLinks ? requestOpenPortalLinks : undefined} />
          <Button variant={review ? 'tonal' : 'ghost'} size="sm" scene={viewport.scene} disabled={!review && !tasks.length}
            onClick={toggleReview} aria-pressed={Boolean(review)} title={t(review ? 'tmReviewExitTitle' : 'tmReviewEnterTitle')}>
            <ClipboardCheck size={15} aria-hidden="true" />
            {t(isMobile ? 'tmReviewActiveBtn' : 'tmReviewEnterBtn')}
          </Button>
          {!isMobile && canAdd && <TaskAiQuickBar
            client={client}
            scope={desktopAiScope}
            disabled={!canAdd}
            aiPanelOpen={renderedEditor === 'ai' && !inspector.collapsed}
            hasPreservedDraft={Boolean(quickConfirmSeed && !quickConfirmOpen)}
            clearSignal={quickBarClearSignal}
            onToggleAiPanel={() => inspector.revealOr(renderedEditor === 'ai', requestToggleAiPanel)}
            onParseSuccess={handleQuickParseSuccess}
            onScrapeFallback={handleQuickScrapeFallback}
            onReopenDraft={() => setQuickConfirmOpen(true)}
          />}
          {!isMobile && <Button variant="primary" size="sm" scene="crisp" title={t('tmAddTaskHotkey')} disabled={!canAdd || editor === 'add' && !inspector.collapsed} onClick={() => inspector.revealOr(renderedEditor === 'add', requestOpenEntry)}>
            <Plus size={15} aria-hidden="true" />{t('tmAddTask')}
          </Button>}
        </div>}
        {isMobile && page === 'log' && authorized && onOpenPortalLinks && <div className="task-management-heading-actions">
          <Button variant="secondary" size="sm" scene={viewport.scene} className="task-management-portal-btn" aria-label={t('tmCustomerShare')} title={t('tmCustomerShare')} onClick={requestOpenPortalLinks}>
            <Link2 size={15} aria-hidden="true" /><span>{t('tmCustomerShare')}</span>
          </Button>
        </div>}
      </div>
    </header>
    {error && <div className="task-management-inline-error" role="alert">
      <span>{error}</span>
      {!denied && <Button variant="ghost" size="sm" scene="crisp" onClick={refreshAll}>{t('commonRetry')}</Button>}
    </div>}
    {!authorized && loading && <p className="task-management-empty" role="status">{t('tmLoadingTasks')}</p>}
    {authorized && reconciliationOpened && <div hidden={page !== 'reconciliation'} inert={page !== 'reconciliation'}>
      <RouteErrorBoundary variant="panel" resetKey={`${teamId}:${eventId}:${day}`}>
        <Suspense fallback={<p className="task-management-empty" role="status">{t('tmOpeningReconcile')}</p>}>
          <DesktopReconciliation assignmentEnabled={assignmentEnabled} memberNames={memberNames} scope={scope} tasks={tasks} days={days} day={day || 'all'} halls={halls}
            active={page === 'reconciliation'} refreshKey={metadataAttempt}
            onDayChange={value => setDay(value === 'all' ? '' : value)}
            onHallsChange={setHalls}
            selectedTaskId={activeId ?? null} onSelectTask={id => setActiveId(id ?? undefined)}
            onOpenTask={openTaskFromReconciliation} revision={data.snapshot.revision} onRevision={coordinator.refreshTasks}
            isMobile={isMobile} focusRequestKey={reconciliationFocusKey}
            subTab={reconciliationTab} onSubTabChange={setReconciliationTab} onClientCountChange={setReconciliationClientCount}
            onOpenPortalLinks={onOpenPortalLinks ? requestOpenPortalLinks : undefined} />
        </Suspense>
      </RouteErrorBoundary>
    </div>}
    {authorized && page === 'log' && <div className="task-management-surface task-management-log">
      <FieldTaskActivityLog assignmentEnabled={assignmentEnabled} {...scope} refreshKey={metadataAttempt} onTask={id => openTask(id, true)} />
    </div>}
    {authorized && page === 'tasks' && <>
      <TaskReviewSummary userId={userId}
        totalRequestedCopies={displayed.reduce((sum, item) => sum + item.row.quantityRequested, 0)}
        assignmentEnabled={assignmentEnabled}
        summary={summary} taskCount={tasks.length} hasActiveFilters={list.hasActiveFilters}
        reviewFilter={list.reviewFilter} setReviewFilter={setReviewFilter} isMobile={isMobile} progressPercent={progressPercent}
        review={review} confirmed={confirmed} reviewPercent={reviewPercent} viewport={viewport}
        resetReview={resetReview} persistenceError={persistenceError} />
      {filterControls}
      {calendarError && <div className="task-management-inline-error" role="status">
        <span>{t('tmEventDaysIncomplete')}</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={refreshAll}>{t('commonRetry')}</Button>
      </div>}
      {catalogError && <div className="task-management-inline-error" role="status">
        <span>{catalogError}</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={() => { void coordinator.refreshCatalog().catch(() => {}); }}>{t('commonRetry')}</Button>
      </div>}
      {commentSearch.error && <div className="task-management-inline-error" role="status">
        <span>{t('tmCommentSearchUnavailable')}</span>
        <Button variant="ghost" size="sm" scene="crisp" onClick={commentSearch.retry}>{t('commonRetry')}</Button>
      </div>}
      <div className="task-management-meta" data-view-mode={listViewMode}>
        <div className="task-management-meta-count" aria-live="polite">
          {listViewMode === 'gallery' ? <><strong className="ui-num">{t('tmGallerySummaryBooths', { booths: galleryCards.length })}</strong><span className="ui-num">{t('tmCountSummaryTasks', { count: displayed.length })}</span></>
            : listViewMode === 'products' && productSummaryStats
            ? <><strong className="ui-num">{t('tmCountSummaryProducts', { products: productSummaryStats.productCount })}</strong><span className="ui-num">{t('tmCountSummaryTasksPieces', { tasks: displayed.length, pieces: productSummaryStats.totalRequested })}</span></>
            : taskOverview ? <><strong className="ui-num" title={taskOverview.unpricedCount ? t('tmvPlannedUnknown', { count: taskOverview.unpricedCount }) : undefined}>
              {t(taskOverview.pricedCount ? 'tmHubOverviewPriced' : 'tmHubOverview', { booths: taskOverview.boothCount, items: taskOverview.itemCount, qty: taskOverview.totalQuantity, total: `${formatBoothProductReferencePrice(taskOverview.knownTotalMinor)}${taskOverview.unpricedCount ? '+' : ''}` })}
            </strong>{taskOverview.unpricedCount > 0 && <span className="task-management-unpriced-note ui-num">{t('tmvPlannedUnknown', { count: taskOverview.unpricedCount })}</span>}<span className="ui-num">{t('tmCountSummaryEventTotal', { count: tasks.length })}</span></>
            : <><strong className="ui-num">{t('tmCountSummaryTasks', { count: displayed.length })}</strong><span className="ui-num">{t('tmCountSummaryEventTotal', { count: tasks.length })}</span></>}
          {commentSearch.loading && <span className="task-management-searching-pill">{t('tmSearchingComments')}</span>}
        </div>
        <TaskListViewModeToggle value={listViewMode} onChange={handleListViewModeChange} isMobile={isMobile} scene={viewport.scene} />
        <div className="task-management-meta-actions">
          {isMobile && listViewMode === 'tasks' && <label className="tm-select-all"><TaskSelectionCheck checked={!!displayed.length && numberSelectedInFilter === displayed.length}
            indeterminate={numberSelectedInFilter > 0 && numberSelectedInFilter < displayed.length} disabled={!displayed.length}
            onChange={checked => selectTasks(displayed, checked)} />{t('tmSelectAllFiltered')}</label>}
          {isTaskCards && displayed.length > 0 && <label className="tm-card-select-all"><TaskSelectionCheck checked={numberSelectedInFilter === displayed.length}
            indeterminate={numberSelectedInFilter > 0 && numberSelectedInFilter < displayed.length} onChange={checked => selectTasks(displayed, checked)} />{t('tmSelectAllFiltered')}</label>}
          {globalCollapse.total > 0 && <button type="button" className="task-management-collapse-toggle"
            aria-pressed={globalCollapse.allCollapsed}
            aria-label={t(globalCollapse.allCollapsed ? 'tmExpandAllAria' : 'tmCollapseAllAria')}
            title={t(globalCollapse.allCollapsed ? 'tmExpandAll' : 'tmCollapseAll')}
            onClick={handleToggleGlobalCollapse}>
            {globalCollapse.allCollapsed
              ? <ChevronsUpDown size={14} aria-hidden="true" />
              : <ChevronsDownUp size={14} aria-hidden="true" />}
            <span>{t(globalCollapse.allCollapsed ? 'tmExpandAll' : 'tmCollapseAll')}</span>
          </button>}
          {!isMobile && <TaskInspectorToggleButton collapsed={inspector.collapsed} onToggle={() => { if (!inspector.collapsed) setPendingSwitch(undefined); inspector.toggleCollapsed(); }} />}
        </div>
      </div>
      {notice && <p className="task-management-success" role="status"><Check size={15} aria-hidden="true" /><span>{notice}</span>{catalogFinder.postImportButton}</p>}
      <div className="task-management-grid" ref={inspector.gridRef} style={inspector.gridStyle} data-inspector-collapsed={inspector.collapsed || undefined} data-inspector-dragging={inspector.dragging || undefined}>
        {listViewMode === 'gallery' ? <TaskGalleryView cards={galleryCards} scope={scope} priorityMode={priorityMode} isMobile={isMobile}
          dayLabel={value => dayLabel(value, days, locale)} selected={selected} activeBoothId={activeBoothId} activeTaskId={activeTaskId} review={review}
          onSelectBooth={requestOpenBooth} onSelectTasks={selectTasks} onConfirmTasks={confirmTasks}
          onFindBoothCatalog={catalogFinder.openSingle} empty={emptyList} />
          : listViewMode === 'products' ? <TaskProductSummaryView days={productSummaryGroups} scope={scope} priorityMode={priorityMode}
          isMobile={isMobile} dayLabel={value => dayLabel(value, days, locale)} lockedDays={lockedDates} activeTaskId={activeTaskId} activeBoothId={activeBoothId}
          collapsed={collapsedGroups} onCollapsedChange={setCollapsedGroups} onSelectTask={requestOpenTask} onSelectBooth={requestOpenBooth}
          onQuickAddBooth={canAdd ? requestOpenEntry : undefined} onAddHall={canAdd ? requestOpenEntry : undefined} empty={emptyList} />
          : isMobile ? <TaskManagementMobileList assignmentEnabled={assignmentEnabled} priorityMode={priorityMode} tasks={displayed} halls={visibleHalls} showEmptyHalls={showEmptyHalls}
          dayLabel={value => dayLabel(value, days, locale)} lockedDays={lockedDates} selected={selected} memberNames={memberNames}
          review={review} activeTaskId={activeTaskId} activeBoothId={activeBoothId} empty={emptyList}
          onTask={requestOpenTask} onBooth={requestOpenBooth} onAdd={canAdd ? requestOpenEntry : undefined}
          onSelect={selectTasks} onConfirm={confirmTasks}
          collapsed={collapsedGroups} onCollapsedChange={setCollapsedGroups} /> : <div className="task-management-list-col">
          <div className="tm-card-list-wrap" data-has-batch={selectedTasks.length > 0 || undefined}>
            {displayed.length || (showEmptyHalls && visibleHalls.length) ? <TaskManagementGroups layout="cards" groups={desktopGroups} priorityMode={priorityMode} tasks={displayed} catalog={catalog}
              dayLabel={value => dayLabel(value, days, locale)} selectedDay={day} selectedHall={halls} showEmptyHalls={showEmptyHalls} lockedDays={lockedDates}
              activeTaskId={activeTaskId} activeBoothId={activeBoothId} revealActiveTask={Boolean(activeId)}
              collapsed={activeCollapsedGroups} onCollapsedChange={updateActiveCollapsed}
              assignmentEnabled={assignmentEnabled} memberNames={memberNames} selected={selected} review={review}
              onSelectBooth={requestOpenBooth} onSelectTask={requestOpenTask} onSelectTasks={selectTasks} onConfirmTasks={confirmTasks}
              onQuickAddBooth={canAdd ? requestOpenEntry : undefined} onAddHall={canAdd ? requestOpenEntry : undefined}
              onFindBoothCatalog={catalogFinder.openSingle} />
              : <div className="task-management-surface tm-card-list-empty">{emptyList}</div>}
          </div>
          {selectedTasks.length > 0 && <TaskBatchBar selectedCount={selectedTasks.length} canMove={writable && canMoveSelection} canDelete={writable} deleting={deleting}
            scene={viewport.scene} moveDisabledTitle={moveDisabledTitle} onMoveDay={requestOpenBatch} onDelete={() => requestDelete(selectedTasks)} onClear={clearSelection} />}
        </div>}
        {isMobile ? <TaskManagementMobileSheet open={mobileSheetOpen}
          title={mobileSheetTitle(renderedEditor, editingBoothTasks[0]?.row.boothCode)}
          beforeClose={() => { if (!activeEditorDirty) return true; requestCloseMobileSheet(); return false; }}
          onClose={requestCloseMobileSheet}>
          <div className="task-management tm-sheet-detail" ref={mountEditor} />
        </TaskManagementMobileSheet> : <>
          {!inspector.collapsed && <TaskInspectorResizeHandle widthPx={inspector.widthPx} defaultWidthPx={inspector.bounds.defaultWidth} minWidthPx={inspector.bounds.min} maxWidthPx={inspector.bounds.max} dragging={inspector.dragging}
            snappedToDefault={inspector.snappedToDefault} onPointerDown={inspector.handleResizePointerDown} onDoubleClick={inspector.resetWidth} onKeyDown={inspector.handleResizeKeyDown} />}
          <aside id={TASK_INSPECTOR_ID} className="task-management-surface task-management-detail" aria-label={t('tmCurrentDetailAria')} data-collapsed={inspector.collapsed || undefined} aria-hidden={inspector.collapsed || undefined} inert={inspector.collapsed || undefined}>
            <TaskInspectorTopBar editor={renderedEditor} hasTask={Boolean(current)} boothCode={renderedEditor === 'booth' ? boothEditorRow?.boothCode : current?.row.boothCode} selectedCount={selectedTasks.length} widthPx={inspector.widthPx} isDefaultWidth={inspector.isDefaultWidth} onResetWidth={inspector.resetWidth} onCollapse={() => { setPendingSwitch(undefined); inspector.collapseInspector(); }} />
            <div className="tm-inspector-body-host" ref={mountEditor} /></aside></>}
        {editorHost && (!isMobile || mobileSheetOpen) && createPortal(<>{guardBanner}{detail}</>, editorHost, discardedDrafts)}
      </div>
      {isMobile && ((bar) => (typeof document === 'undefined' ? bar : createPortal(bar, document.body)))(<footer className="tm-thumb-bar" data-ui-root="" data-ui-scene="expressive" data-selected={selectedTasks.length > 0 || undefined}>
        {selectedTasks.length ? <>
          <strong className="ui-num">{t('tmSelectedCount', { count: selectedTasks.length })}</strong>
          <Button scene="expressive" variant="tonal" disabled={!writable || !canMoveSelection} title={moveDisabledTitle}
            onClick={requestOpenBatch}><CalendarDays size={16} />{t('tmBatchMoveDay')}</Button>
          <Button scene="expressive" variant="danger" size="sm" disabled={!writable || deleting} onClick={() => requestDelete(selectedTasks)}>{t('tmBatchDelete')}</Button>
          <Button scene="expressive" variant="ghost" onClick={clearSelection}>{t('commonClear')}</Button>
        </> : <>
          <span aria-live="polite" className="ui-num">{t('tmMobileFooterSummary', { count: `${displayed.length}/${tasks.length}`, recorded: summary.recorded })}</span>
          {canAdd && <Button scene="expressive" variant="primary" onClick={() => requestOpenEntry()}><Plus size={17} />{t('tmAddTask')}</Button>}
        </>}
      </footer>)}
    </>}
    <Dialog open={!!deleteIds} onOpenChange={open => { if (!open) closeDeleteDialog(); }}>
      <DialogContent scene={viewport.scene} showClose={!deleting} size={requiresTransactedConfirmation ? 'lg' : 'md'}>
        <DialogTitle>{t(requiresTransactedConfirmation ? 'tmDeleteTitleTransacted' : 'tmDeleteTitlePlain')}</DialogTitle>
        <DialogDescription>{describeDeleteSelection(deleteTargets.length, settlementLockedTasks.length, transactedDeletableTasks.length, locale)}</DialogDescription>
        <DialogBody>
          <div className="tm-delete-body">
            {deleteTargets.length === 1 && !settlementLockedTasks.length && !requiresTransactedConfirmation
              && <p>{describeDeleteTask(deleteTargets[0], locale)}</p>}
            {settlementLockedTasks.length > 0 && <section className="tm-delete-section tm-delete-locked-box" aria-labelledby={`${deleteHandlingName}-locked`}>
              <h3 className="tm-delete-section-title" id={`${deleteHandlingName}-locked`}>
                <Lock size={14} aria-hidden="true" />
                <span>{t('tmDeleteProtectedHeading', { count: settlementLockedTasks.length })}</span>
              </h3>
              <ul className="task-management-delete-list tm-delete-scroll tm-delete-locked-list" tabIndex={0} aria-labelledby={`${deleteHandlingName}-locked`}>
                {settlementLockedTasks.map(({ task, reason }) => <li key={task.row.taskId} className="tm-delete-locked-item">
                  <span className="tm-delete-locked-task">{describeDeleteTask(task, locale)}</span>
                  <span className="tm-delete-reason">{reason}</span>
                </li>)}
              </ul>
            </section>}
            {transactedDeletableTasks.length > 0 && <section className="tm-delete-section tm-delete-transacted-box" aria-labelledby={`${deleteHandlingName}-transacted`}>
              <h3 className="tm-delete-section-title" id={`${deleteHandlingName}-transacted`}>
                <TriangleAlert size={14} aria-hidden="true" />
                <span>{t('tmDeleteTransactedHeading', { count: transactedDeletableTasks.length })}</span>
              </h3>
              <ul className="tm-delete-scroll tm-delete-transacted-list" tabIndex={0} aria-labelledby={`${deleteHandlingName}-transacted`}>
                {transactedDeletableTasks.map(task => {
                  const summary = summarizeTransactedDeleteTask(task);
                  return <li key={summary.taskId} className="tm-delete-transacted-item">
                    <span className="tm-delete-booth ui-mono">{summary.boothCode || t('commonUnmatched')}</span>
                    <span className="tm-delete-transacted-main">
                      <strong className="tm-delete-item-name">{summary.itemName || t('commonPureBoothTask')}</strong>
                      <span className="tm-delete-customer">{summary.customerName}</span>
                    </span>
                    <span className="tm-delete-transacted-detail ui-mono ui-num" data-status={summary.statusLabel}>{summary.detailText}</span>
                  </li>;
                })}
              </ul>
            </section>}
            {requiresTransactedConfirmation && <fieldset className="tm-delete-handling-group" disabled={deleting}>
              {/* 连同购买记录一并作废移除 / 删除此客户需求，但将已购商品保留为该摊位「未分配商品（待分配）」 */}
              <legend className="tm-delete-handling-legend">{t('tmDeletePolicyHeading')}</legend>
              <label className="tm-delete-handling-option" data-value="void" data-checked={deletePurchaseHandling === 'void' || undefined}>
                <input type="radio" name={deleteHandlingName} value="void" className="tm-delete-handling-radio"
                  checked={deletePurchaseHandling === 'void'} onChange={() => setDeletePurchaseHandling('void')} />
                <span className="tm-delete-handling-text">
                  <strong>{t('tmDeleteVoidTitle')}</strong>
                  <span>{t('tmDeleteVoidDesc')}</span>
                </span>
              </label>
              <label className="tm-delete-handling-option" data-value="to_unallocated" data-checked={deletePurchaseHandling === 'to_unallocated' || undefined}>
                <input type="radio" name={deleteHandlingName} value="to_unallocated" className="tm-delete-handling-radio"
                  checked={deletePurchaseHandling === 'to_unallocated'} onChange={() => setDeletePurchaseHandling('to_unallocated')} />
                <span className="tm-delete-handling-text">
                  <strong>{t('tmDeleteUnassignTitle')}</strong>
                  <span>{t('tmDeleteUnassignDesc')}</span>
                </span>
              </label>
            </fieldset>}
            {boothDraftBlocksDelete ? <p>{t('tmDeleteBoothDirtyWarn')}</p>
              : activeEditorDirty && <p>{t('tmDeleteEditingWarn')}</p>}
            {deleteError && <p role="alert" className="task-management-inline-error">{deleteError}</p>}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button disabled={deleting} onClick={closeDeleteDialog}>{t('commonCancel')}</Button>
          <Button variant="danger" disabled={!writable || !allDeletable.length || boothDraftBlocksDelete} loading={deleting} onClick={confirmDelete}>
            {deleteConfirmLabel({
              count: allDeletable.length, plainCount: deletable.length, partial: canDeletePartial,
              transacted: requiresTransactedConfirmation, handling: deletePurchaseHandling, locale,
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
        confirmLabel={t('tmAiConfirmFill')}
        scene="crisp"
        disabled={!canAdd}
        onDiscard={() => {
          setQuickConfirmOpen(false);
          setQuickConfirmSeed(null);
        }}
        onConfirm={payload => { inspector.expandInspector(); return handleQuickConfirmApply(payload); }}
      />
    )}
    {authorized && excelModal && (
      <RouteErrorBoundary variant="panel" resetKey={`excel-${excelModal}`}>
        <Suspense fallback={null}>
          <ExcelIoModals modal={excelModal} onClose={() => setExcelModal(null)} scene={viewport.scene} isMobile={isMobile}
            scope={scope} eventName={eventName} teamName={teamName} days={days} allTasks={tasks} filteredTasks={displayed}
            hasActiveFilters={list.hasActiveFilters} catalog={catalog} assignmentEnabled={assignmentEnabled}
            requireTaskProducts={requireTaskProducts} priorityMode={priorityMode} priorityDisplayStyle={priorityDisplayStyle}
            lockedDays={lockedDates} baselineRevision={data.snapshot.revision}
            onImportCommitted={async result => {
              const parts: string[] = [];
              if (result.addedCount > 0) parts.push(t('tmExcelImportedAdded', { count: result.addedCount }));
              if (result.updatedCount > 0) parts.push(t('tmExcelImportedUpdated', { count: result.updatedCount }));
              if (result.deletedCount > 0) parts.push(t('tmExcelImportedDeleted', { count: result.deletedCount }));
              if (parts.length) { setNotice(t('tmExcelImportedSummary', { parts: parts.join(locale === 'ja' ? '、' : locale === 'en' ? ', ' : '，') })); catalogFinder.markPostImportReady(); }
              setMetadataAttempt(value => value + 1);
              await Promise.allSettled([coordinator.refreshTasks(), coordinator.refreshCatalog()]);
            }}
          />
        </Suspense>
      </RouteErrorBoundary>
    )}
    {catalogFinder.modal}
    {bulkAi.modal}
  </section>
  </PriorityDisplayStyleProvider>;
}

export default function TaskManagementPage(props: Props) {
  return <ManagementWorkspace key={JSON.stringify([props.userId, props.teamId, props.eventId])} {...props} />;
}
