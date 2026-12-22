import { useCallback, useEffect, useId, useRef, useState, useMemo, type Dispatch, type SetStateAction } from 'react';
import type { ManagedTask } from '../../lib/task-management.ts';
import type { TaskManagementEditorMode } from '../../lib/task-management-ux.ts';
import { cleanEditors, editorDirty, planEditorTransition, type DirtyFlags } from '../../lib/task-management-adaptive.ts';
import { createTaskRefreshCoordinator } from '../../lib/booth-management.ts';
import type { TaskEntryCatalog } from '../../lib/task-entry.ts';
import type { TweetAiApplyPayload, TweetAiBoothContext } from '../TweetAiAutofillPanel.tsx';
import { resolveQuickConfirmCommitPlan, type QuickBarScrapeHandoffSeed, type TweetAiConfirmSeed } from '../../lib/task-ai-quick-bar.ts';
import type { TweetAiAuthScope, TweetAiCapabilities, TweetAiParseResult } from '../../lib/tweet-ai-autofill.ts';
import { resolveCatalogBoothStateForAi } from '../../lib/tweet-ai-entry-adapters.ts';
import type { Editor, PendingSwitch, EntryTarget } from './TaskManagementViews.tsx';
import type { TaskEditorActions } from './taskEdits.ts';
import { useTasksMessages } from '../../i18n/tasks.ts';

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
          resolveBoothState: query => resolveCatalogBoothStateForAi(catalog.halls, query),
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

  function handleQuickConfirmApply(payload: TweetAiApplyPayload): boolean {
    const isDirty = editorDirty(renderedEditorRef.current, dirtyRef.current);
    const plan = resolveQuickConfirmCommitPlan({ activeEditorDirty: isDirty });
    const target: EntryTarget = { ...entryTarget(), aiPrefill: payload };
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
    const target: EntryTarget = { ...entryTarget(), aiPrefill: payload };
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
