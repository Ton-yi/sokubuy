import { useMemo, useEffect, useId, useRef, useState, type RefObject, type Dispatch, type SetStateAction } from 'react';
import {
  BoothManagementConflictError, createBoothManagementWriter, createTaskRefreshCoordinator,
  type BoothManagementDraft, type ManagedTaskSaveMeta,
} from '../../lib/booth-management.ts';
import {
  createTaskEntryWriter, TaskEntryConflictError, syncResultMessage, type TaskEntryBooth, type TaskEntryDraft, type TaskEntryHall,
} from '../../lib/task-entry.ts';
import { taskBoothGroup, taskHallFilter, type ManagedTask, type TaskManagementScope } from '../../lib/task-management.ts';
import type { TaskManagementEditorMode } from '../../lib/task-management-ux.ts';
import { resolveFilteredCustomerIdentity } from '../../lib/task-entry-ux.ts';
import { withFieldRequestDeadline } from '../../lib/field-operations.ts';
import { saveTaskLocation, type PurchaseDeletionHandling } from '../../lib/field-task-location.ts';
import { buildTaskRemoveCommand, chunkLocationItems, classifyTasksForDeletion } from '../../lib/task-management-stage-8l.ts';
import { operationId } from '../../lib/id.ts';
import { noDay, type TaskManagementSubPage, type DetailTab, type EntryTarget, type EntryContext } from './TaskManagementViews.tsx';
import type { TaskManagementList } from './useTaskListFilters.tsx';
import type { SupportedLocale } from '../../i18n/index.ts';
import { getTasksTranslator, useTasksMessages } from '../../i18n/tasks.ts';

type TaskEditorActionsOptions = {
  list: Pick<TaskManagementList,
    'editingBoothTasks' | 'halls' | 'visibleHalls' | 'day' | 'tasks' | 'customers' | 'clearFilters' | 'setDay' |
    'setHalls'>;
  client: TaskManagementScope['client'];
  teamId: string;
  eventId: string;
  userId: string;
  setMobileSheetOpen: Dispatch<SetStateAction<boolean>>;
  editorHost: HTMLDivElement | null;
  setEditingBooth: Dispatch<SetStateAction<string | undefined>>;
  setEditor: Dispatch<SetStateAction<TaskManagementEditorMode>>;
  setNotice: Dispatch<SetStateAction<string>>;
  coordinator: ReturnType<typeof createTaskRefreshCoordinator>;
  liveEntryTargetRef: RefObject<EntryTarget>;
  setEntryContext: Dispatch<SetStateAction<EntryContext>>;
  setActiveId: Dispatch<SetStateAction<string | null | undefined>>;
  setDetailTab: Dispatch<SetStateAction<DetailTab>>;
  setPage: (next: TaskManagementSubPage) => void;
  setReconciliationFocusKey: Dispatch<SetStateAction<number>>;
  setReconciliationOpened: Dispatch<SetStateAction<boolean>>;
  setItemEditorKey: Dispatch<SetStateAction<number>>;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
};

export function useTaskEditorActions({
  list, client, teamId, eventId, userId, setMobileSheetOpen, editorHost, setEditingBooth, setEditor, setNotice,
  coordinator, liveEntryTargetRef, setEntryContext, setActiveId, setDetailTab, setPage,
  setReconciliationFocusKey, setReconciliationOpened, setItemEditorKey, setSelected
}: TaskEditorActionsOptions) {
  const { t } = useTasksMessages();
  const {
    editingBoothTasks, halls, visibleHalls, day, tasks, customers, clearFilters, setDay, setHalls
  } = list;
  const entryWriter = useMemo(() => createTaskEntryWriter({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);
  const boothWriter = useMemo(() => createBoothManagementWriter({ client, teamId, eventId, userId }), [client, teamId, eventId, userId]);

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
    if (!row || row.eventBoothId !== draft.boothId || row.boothIsMapped === false) throw new Error(t('tmEditBoothMovedNotice'));
    let savedRevision: string | undefined;
    let syncMessage = '';
    try {
      savedRevision = await boothWriter(draft, row.joinedBoothIds?.[0] ?? row.eventBoothId, signal, result => { syncMessage = syncResultMessage(result); });
    } catch (cause) {
      if (cause instanceof BoothManagementConflictError) {
        await Promise.allSettled([coordinator.refreshTasks(), coordinator.refreshCatalog()]);
      }
      throw cause;
    }
    if (signal.aborted) return;
    const syncBoothMetadata = !!draft.syncBoothToEventDays?.length;
    await coordinator.afterSave({ catalogAffected: syncBoothMetadata, syncBoothMetadata, revision: savedRevision }).catch(() => {});
    if (!signal.aborted) setNotice(t('tmEditBoothSavedNotice') + syncMessage);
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
    let syncMessage = '';
    try {
      taskIds = await entryWriter(draft, signal, result => { syncMessage = syncResultMessage(result); });
    } catch (cause) {
      if (cause instanceof TaskEntryConflictError) await coordinator.refreshCatalog().catch(() => {});
      throw cause;
    }
    if (signal.aborted) return;
    setActiveId(taskIds[0]);
    setDetailTab('edit');
    const summaryNotice = draft.customers && draft.customers.length > 1
      ? t('tmEditMultiCustomerAdded', { customers: draft.customers.length, tasks: taskIds.length })
      : t('tmEditItemsAdded', { count: taskIds.length });
    setNotice(summaryNotice + syncMessage);
    const syncBoothMetadata = !!draft.syncBoothToEventDays?.length;
    await coordinator.afterSave({ catalogAffected: syncBoothMetadata, syncBoothMetadata }).catch(() => {});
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
    setNotice(t('tmEditProductSavedNotice'));
  }

  function changedBatch() {
    setMobileSheetOpen(false);
    setSelected(new Set());
    setEditor('task');
    void saved(t('tmEditBatchMoveSaved'));
  }
  return {
    showDetail, openTask, openBoothEditor, entryTarget, openEntry, openReconciliation, saveEntry, saveBooth,
    changedBatch, savedItem, refreshTaskEditor, saved, openTaskFromReconciliation
  };
}

export type TaskEditorActions = ReturnType<typeof useTaskEditorActions>;

export function describeDeleteTask({ row }: ManagedTask, locale: SupportedLocale = 'zh-CN', displayCode = (code: string) => code) {
  const t = getTasksTranslator(locale);
  return `${row.customerName || t('commonUnspecifiedCustomer')} · ${displayCode(row.boothCode) || t('commonUnmatched')} · ${row.itemName} × ${row.quantityRequested}`;
}

export function describeDeleteSelection(total: number, locked: number, transacted: number, locale: SupportedLocale = 'zh-CN') {
  const t = getTasksTranslator(locale);
  if (!total) return t('tmEditDeleteNotInList');
  if (!locked && !transacted) return t('tmEditDeleteConfirmPlain', { total });
  const parts = [t('tmEditDeleteSelectedPart', { total })];
  if (locked) parts.push(t('tmEditDeleteLockedPart', { locked }));
  if (transacted) parts.push(t('tmEditDeleteTransactedPart', { transacted }));
  return t('tmEditDeleteSummaryIrreversible', { parts: parts.join(locale === 'ja' ? '、' : locale === 'en' ? ', ' : '，') });
}

export function deleteConfirmLabel({ count, plainCount, partial, transacted, handling, locale = 'zh-CN' }: {
  count: number;
  plainCount: number;
  partial: boolean;
  transacted: boolean;
  handling: PurchaseDeletionHandling;
  locale?: SupportedLocale;
}) {
  const t = getTasksTranslator(locale);
  if (!count) return t('tmEditDeleteNoneDeletable');
  if (!transacted) return t(partial ? 'tmEditDeleteUnlockedOnly' : 'tmEditDeleteSelected', { count });
  const action = t(handling === 'to_unallocated' ? 'tmEditDeleteActionUnassign' : 'tmEditDeleteActionVoid');
  if (partial) return t('tmEditDeleteUnlockedWithAction', { count, action });
  if (!plainCount) return t('tmEditDeleteTransactedWithAction', { count, action });
  return t('tmEditDeleteTasksWithAction', { count, action });
}

type TaskDeletionOptions = {
  tasks: ManagedTask[];
  lockedDates: (string | null)[] | undefined;
  writable: boolean;
  boothDraftBlocksDelete: boolean;
  scope: TaskManagementScope;
  setSelected: Dispatch<SetStateAction<Set<string>>>;
  editor: TaskManagementEditorMode;
  editingBoothTasks: ManagedTask[];
  setEditor: Dispatch<SetStateAction<TaskManagementEditorMode>>;
  current: ManagedTask | undefined;
  setActiveId: Dispatch<SetStateAction<string | null | undefined>>;
  setMobileSheetOpen: Dispatch<SetStateAction<boolean>>;
  setNotice: Dispatch<SetStateAction<string>>;
  coordinator: ReturnType<typeof createTaskRefreshCoordinator>;
};

export function useTaskDeletion({
  tasks, lockedDates, writable, boothDraftBlocksDelete, scope, setSelected, editor, editingBoothTasks,
  setEditor, current, setActiveId, setMobileSheetOpen, setNotice, coordinator
}: TaskDeletionOptions) {
  const { t } = useTasksMessages();
  const [deleteIds, setDeleteIds] = useState<ReadonlySet<string>>();
  const [deleteError, setDeleteError] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deletePurchaseHandling, setDeletePurchaseHandling] = useState<PurchaseDeletionHandling>('void');
  const deleteHandlingName = useId();
  const deletion = useRef<AbortController>(undefined);
  useEffect(() => () => deletion.current?.abort(), []);

  const deleteTargets = tasks.filter(task => deleteIds?.has(task.row.taskId));
  const {
    deletable, transactedDeletableTasks, allDeletable, settlementLockedTasks, requiresTransactedConfirmation, canDeletePartial,
  } = classifyTasksForDeletion(deleteTargets, lockedDates);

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
        ? t('tmEditDeletedUnassigned', { removed })
        : hadTransacted
          ? t('tmEditDeletedVoided', { removed })
          : t('tmEditDeletedPlain', { removed }));
    } catch (cause) {
      if (request.signal.aborted) return;
      const message = cause instanceof Error ? cause.message : t('tmEditDeleteConfirmError');
      if (removed) {
        const done = new Set(targets.slice(0, removed).map(task => task.row.taskId));
        setDeleteIds(previous => previous && new Set([...previous].filter(id => !done.has(id))));
        setSelected(previous => new Set([...previous].filter(id => !done.has(id))));
      }
      setDeleteError(`${removed ? t('tmEditDeletePartialPrefix', { removed }) : ''}${message}`);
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
  return {
    deleteIds, requestDelete, deleting, closeDeleteDialog, requiresTransactedConfirmation, deleteTargets,
    settlementLockedTasks, transactedDeletableTasks, deleteHandlingName, deletePurchaseHandling,
    setDeletePurchaseHandling, deleteError, allDeletable, confirmDelete, deletable, canDeletePartial
  };
}
