import { useCallback, useEffect, useId, useRef, useState, useMemo, type Dispatch, type SetStateAction } from 'react';
import type { ManagedTask, TaskManagementScope } from '../../lib/task-management.ts';
import type { TaskManagementEditorMode } from '../../lib/task-management-ux.ts';
import { cleanEditors, editorDirty, planEditorTransition, type DirtyFlags } from '../../lib/task-management-adaptive.ts';
import { createTaskRefreshCoordinator } from '../../lib/booth-management.ts';
import {
  ensureDayBoothDictionariesLoaded, isTaskEntryCatalogDayLoaded, mergeHydratedDayIntoCatalog,
  patchTaskEntryCatalog, type TaskEntryCatalog,
} from '../../lib/task-entry.ts';
import { withFieldRequestDeadline } from '../../lib/field-operations.ts';
import type { TweetAiApplyPayload, TweetAiBoothContext } from '../TweetAiAutofillPanel.tsx';
import { resolveQuickConfirmCommitPlan, type QuickBarScrapeHandoffSeed, type TweetAiConfirmSeed } from '../../lib/task-ai-quick-bar.ts';
import type { TweetAiAuthScope, TweetAiCapabilities, TweetAiParseResult } from '../../lib/tweet-ai-autofill.ts';
import { resolveCatalogBoothStateForAi } from '../../lib/tweet-ai-entry-adapters.ts';
import type { Editor, PendingSwitch, EntryTarget } from './TaskManagementViews.tsx';
import type { TaskEditorActions } from './taskEdits.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';

/** Keep day hydration and task patches on the same catalog between React renders. */
export function useTaskEditorCatalog({ client, teamId, eventId, userId }: TaskManagementScope) {
  const { t } = useTasksMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const [catalog, setCatalog] = useState<TaskEntryCatalog>();
  const [catalogError, setCatalogError] = useState('');
  const dayRequests = useRef(new Map<string | null, {
    days: TaskEntryCatalog['days']; controller: AbortController; promise: Promise<TaskEntryCatalog | null>;
  }>());
  const catalogRef = useRef<TaskEntryCatalog | undefined>(catalog);
  const publishCatalog = useCallback((next: TaskEntryCatalog | undefined) => {
    catalogRef.current = next;
    setCatalog(next);
  }, []);
  const catalogBaselineTasksRef = useRef<ManagedTask[] | undefined>(undefined);
  const latestTasks = useRef<ManagedTask[]>(undefined);

  const ensureCatalogDayLoaded = useCallback((targetDay: string | null): Promise<TaskEntryCatalog | null> => {
    const baseCatalog = catalogRef.current;
    if (!baseCatalog || isTaskEntryCatalogDayLoaded(baseCatalog, targetDay)) return Promise.resolve(baseCatalog ?? null);
    const previous = dayRequests.current.get(targetDay);
    if (previous?.days === baseCatalog.days) return previous.promise;
    previous?.controller.abort();
    const controller = new AbortController();
    const promise = withFieldRequestDeadline(controller.signal, deadline =>
      ensureDayBoothDictionariesLoaded(baseCatalog, { client, teamId, eventId, userId }, targetDay, deadline))
      .then(hydrated => {
        const current = catalogRef.current;
        if (controller.signal.aborted || !current) return null;
        const merged = mergeHydratedDayIntoCatalog(current, hydrated, targetDay, baseCatalog);
        if (merged !== current) {
          const baseline = catalogBaselineTasksRef.current;
          const latest = latestTasks.current;
          publishCatalog(baseline && latest && baseline !== latest ? patchTaskEntryCatalog(merged, baseline, latest) : merged);
        }
        return isTaskEntryCatalogDayLoaded(catalogRef.current, targetDay) ? catalogRef.current ?? null : null;
      })
      .catch(cause => {
        if (!controller.signal.aborted && catalogRef.current?.days === baseCatalog.days) {
          setCatalogError(cause instanceof Error ? cause.message : tRef.current('tmDayBoothLoadError'));
        }
        return null;
      })
      .finally(() => {
        if (dayRequests.current.get(targetDay)?.controller === controller) dayRequests.current.delete(targetDay);
      });
    dayRequests.current.set(targetDay, { days: baseCatalog.days, controller, promise });
    return promise;
  }, [client, teamId, eventId, userId, publishCatalog]);

  useEffect(() => () => {
    for (const request of dayRequests.current.values()) request.controller.abort();
    dayRequests.current.clear();
  }, [client, teamId, eventId, userId]);

  return { catalog, catalogRef, catalogError, setCatalogError, publishCatalog, ensureCatalogDayLoaded,
    catalogBaselineTasksRef, latestTasks };
}

type TaskEditorGuardOptions = {
  setMobileSheetOpen: Dispatch<SetStateAction<boolean>>;
  renderedEditor: TaskManagementEditorMode;
  current: ManagedTask | undefined;
  activeId: string | null | undefined;
  setActiveId: Dispatch<SetStateAction<string | null | undefined>>;
  setDiscardedDrafts: Dispatch<SetStateAction<number>>;
  setEditor: Dispatch<SetStateAction<TaskManagementEditorMode>>;
  showDetail: () => void;
};

export function useTaskEditorGuard({
  setMobileSheetOpen, renderedEditor, current, activeId, setActiveId, setDiscardedDrafts, setEditor, showDetail
}: TaskEditorGuardOptions) {
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch>();
  const dirtyRef = useRef<DirtyFlags>(cleanEditors);
  const [dirty, setDirty] = useState<DirtyFlags>(cleanEditors);
  const guardRef = useRef<HTMLDivElement>(null);
  const guardTitleId = useId();
  const guardDescriptionId = useId();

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

  const renderedEditorRef = useRef<Editor>(renderedEditor);
  renderedEditorRef.current = renderedEditor;

  const activeEditorDirty = editorDirty(renderedEditor, dirty);

  // 直接编辑预选的首项任务（尚未点选左侧行）时立即钉住 activeId，避免改筛选让 displayed[0] 换人而卸载编辑器丢稿。
  const currentTaskId = current?.row.taskId;
  useEffect(() => {
    if ((dirty.item || dirty.assignment || dirty.comment) && !activeId && currentTaskId) setActiveId(currentTaskId);
  }, [dirty.item, dirty.assignment, dirty.comment, activeId, currentTaskId]);

  useEffect(() => {
    if (!activeEditorDirty) setPendingSwitch(undefined);
  }, [activeEditorDirty]);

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
  return {
    guardSwitch, dirty, dirtyRef, setDirty, setPendingSwitch, renderedEditorRef, commitSwitch,
    handleEntryDirtyChange, handleAiDirtyChange, handleBoothDirtyChange, handleBatchDirtyChange,
    handleItemDirtyChange, handleAssignmentDirtyChange, handleCommentDirtyChange, pendingSwitch,
    activeEditorDirty, guardRef, guardTitleId, guardDescriptionId
  };
}

export type TaskEditorGuard = ReturnType<typeof useTaskEditorGuard>;

type TaskAiEntryOptions = {
  editActions: Pick<TaskEditorActions,
    'showDetail' | 'entryTarget' | 'openEntry'>;
  guard: Pick<TaskEditorGuard,
    'renderedEditorRef' | 'guardSwitch' | 'dirtyRef' | 'commitSwitch'>;
  teamId: string;
  eventId: string;
  catalog: TaskEntryCatalog | undefined;
  denied: boolean;
  authorized: boolean;
  loading: boolean;
  setEditor: Dispatch<SetStateAction<TaskManagementEditorMode>>;
  setNotice: Dispatch<SetStateAction<string>>;
  coordinator: ReturnType<typeof createTaskRefreshCoordinator>;
};

export function useTaskAiEntry({
  editActions, guard, teamId, eventId, catalog, denied, authorized, loading, setEditor, setNotice, coordinator
}: TaskAiEntryOptions) {
  const { t } = useTasksMessages();
  const {
    renderedEditorRef, guardSwitch, dirtyRef, commitSwitch
  } = guard;
  const {
    showDetail, entryTarget, openEntry
  } = editActions;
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
          resolveBoothState: (query, hydrated) => resolveCatalogBoothStateForAi((hydrated ?? catalog).halls, query),
        }
      : undefined
  ), [catalog]);

  useEffect(() => {
    if (!denied && (authorized || loading)) return;
    setQuickConfirmOpen(false);
    setQuickConfirmSeed(null);
    setQuickCapabilities(null);
    setAiHandoffSeed(null);
  }, [denied, authorized, loading]);

  function requestToggleAiPanel() {
    if (renderedEditorRef.current === 'ai') {
      guardSwitch(t('tmDetailTitle'), false, () => {
        setEditor('task');
        setAiHandoffSeed(null);
      });
      return;
    }
    showDetail();
    guardSwitch(t('tmAiAppendTitle'), false, () => {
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
    guardSwitch(t('tmAiAppendTitle'), false, () => {
      setAiHandoffSeed(seed);
      setAiPanelKey(value => value + 1);
      setEditor('ai');
      setNotice('');
      void coordinator.ensureCatalogFresh().catch(() => {});
    });
  }

  function aiEntryTarget(payload: TweetAiApplyPayload): EntryTarget {
    const target = entryTarget();
    const day = payload.eventDay ?? payload.boothMatch?.eventDay ?? target.day;
    const hallId = payload.hallId ?? payload.boothMatch?.hallId ?? (day === target.day ? target.hallId : undefined);
    return { ...target, day, hallId, aiPrefill: payload };
  }

  function handleQuickConfirmApply(payload: TweetAiApplyPayload): boolean {
    const isDirty = editorDirty(renderedEditorRef.current, dirtyRef.current);
    const plan = resolveQuickConfirmCommitPlan({ activeEditorDirty: isDirty });
    const target = aiEntryTarget(payload);
    if (plan.shouldGuard) {
      setQuickConfirmOpen(false);
      guardSwitch(t('tmEditAddAiFilled'), false, () => {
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
    const target = aiEntryTarget(payload);
    commitSwitch(() => {
      openEntry(target);
      setAiHandoffSeed(null);
      clearQuickBarAndDraft();
    });
    return true;
  }
  return {
    setQuickConfirmOpen, quickConfirmOpen, clearQuickBarAndDraft, aiPanelKey, desktopAiScope,
    desktopAiBoothContext, aiHandoffSeed, handleDedicatedAiApply, quickConfirmSeed, quickBarClearSignal,
    requestToggleAiPanel, handleQuickParseSuccess, handleQuickScrapeFallback, quickCapabilities,
    setQuickConfirmSeed, handleQuickConfirmApply
  };
}
