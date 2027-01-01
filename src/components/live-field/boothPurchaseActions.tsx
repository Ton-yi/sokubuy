import { highestPriority } from '../../domain/priority.ts';
import { flushSync } from 'react-dom';
import { openBoothInfoUrl, resolveBoothInfoUrl } from '../../lib/booth-info-url.ts';
import { withFieldRequestDeadline } from '../../lib/field-operations.ts';
import { type FieldAction } from '../../lib/field-preferences.ts';
import { resolveCurrentCardImageTarget } from '../../lib/field-card-preview-studio.ts';
import { checkBoothPurchaseDraft } from '../../lib/field-booth-outbox.ts';
import { fieldBoothProductGroups, type FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import { operationId } from '../../lib/id.ts';
import { type PurchaseIntent } from '../FieldPurchaseEditor.tsx';
import { boothRecordingRows } from '../FieldBoothPurchaseEditor.tsx';
import { boothPurchaseSubmission, clearBoothPurchaseDraft, hasSubstantiveBoothPurchaseDraft, initialBoothPurchaseInput, migrateBoothPurchaseInput, preparePartialBoothPurchaseInput, withBoothProductEdits } from '../../lib/field-booth-purchase-draft.ts';
import { type BoothPurchaseDraft } from '../../lib/field-booth-purchase.ts';
import { executeFieldBoothAction, type FieldBoothAction } from '../../lib/field-booth-actions.ts';
import { getFieldTranslator } from '../../i18n/field.ts';
import LiveFieldTaskCard from '../LiveFieldTaskCard.tsx';
import { type BoothSheet, tokyoDeferralTime, BoothThumbnail, stepInlineBoothQuantity } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';
import type { useFieldSessionState, useFieldViewportState, useFieldMapChatState } from './fieldPageState.tsx';
import type { useFieldPurchaseActions, createBoothDraftReader, createDeferralPanel } from './fieldPurchases.tsx';
import type { createSheetNavigation } from './fieldNavigation.tsx';
import type { createChatShareAction, useFieldMapActions, createFieldChatActions } from './fieldMapActions.tsx';
import type { useFieldListSummary } from './fieldComparison.tsx';
import type { useDayRosterState, useBoothDirectory } from './boothDirectory.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'updates' | 'props' | 'deferralUpdates' | 'detailLocation'> & {
  roster: ReturnType<typeof useDayRosterState>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  session: ReturnType<typeof useFieldSessionState>;
  purchases: ReturnType<typeof useFieldPurchaseActions>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  draftReader: ReturnType<typeof createBoothDraftReader>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  sheetNavigation: ReturnType<typeof createSheetNavigation>;
  sharing: ReturnType<typeof createChatShareAction>;
  mapActions: ReturnType<typeof useFieldMapActions>;
  list: ReturnType<typeof useFieldListSummary>;
  directory: ReturnType<typeof useBoothDirectory>;
  chatActions: ReturnType<typeof createFieldChatActions>;
  deferralPanelView: ReturnType<typeof createDeferralPanel>;
};

export function createBoothPurchaseActions(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'directory' | 'deferralUpdates' | 'sync' |
    'sheetNavigation' | 'purchases' | 'list' | 'detailLocation' | 'chatActions' | 'mapActions' | 'sharing' |
    'draftReader' | 'deferralPanelView' | 'roster'>,
) {
  const { client, userId, activity } = model.props;
  const {
    setWriteError, setBatchBusy, accessLost, setBusy, teamId, eventId, sheet, online, setOpenTaskSwipe,
    selected, busy, batchBusy, locale,
  } = model.session;
  const t = getFieldTranslator(locale);
  const { setNotice } = model.mapChat;
  const { batchWriting, write, mounted, retry } = model.viewportState;
  const { states, boothQueue, canWrite, pollerRef, boothsById, displayedStates } = model.updates;
  const { chatBooths, joinedBooths, boothUnits } = model.directory;
  const { deferrals } = model.deferralUpdates;
  const { productEdits, canSavePurchase, purchaseQueue, refresh, deferralRows, taskPreferences } = model.sync;
  const { popSheet, finishBoothEdit, openSheet } = model.sheetNavigation;
  const { trackTaskMark, changeSelection, beginPhoto } = model.purchases;
  const { priorityMode, activeTaskSwipe, swipeList } = model.list;
  const { locateTask } = model.detailLocation;
  const { openMapBooth } = model.chatActions;
  const { openBoothImage } = model.mapActions;
  const { share } = model.sharing;
  const { readLocalBoothDraft, groupDraftKey } = model.draftReader;
  const { deferralPanel } = model.deferralPanelView;

  function stepInlineQuantity(group: FieldBoothTodo, key: string, delta: -1 | 1) {
    try {
      stepInlineBoothQuantity(group, states, productEdits, key, delta);
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : t('errInlineQtyFailed'));
    }
  }

  async function storeBoothPurchase(group: FieldBoothTodo, draft: BoothPurchaseDraft, id: string, versions: Readonly<Record<string,string>>) {
    if (boothQueue.completions.has(group.id)) throw new Error(t('errBoothCompletionPending'));
    if (group.rows.some(row => !canSavePurchase(states.get(row.taskId)) || purchaseQueue.tasks.has(row.taskId))) {
      throw new Error(t('errBoothCheckExisting'));
    }
    await boothQueue.submit(group, states, draft, id, versions, boothQueue.entries.get(group.id)?.rejected ? boothQueue.entries.get(group.id)?.id : undefined);
    trackTaskMark(group.task.taskId);
  }

  /** Reads a local booth draft, silently discarding phantom/unchanged drafts so quick actions never nag needlessly. */
  async function readSubstantiveBoothDraft(group: FieldBoothTodo) {
    const saved = await readLocalBoothDraft(group);
    if (!saved) return undefined;
    const working = boothRecordingRows(group.rows, states);
    const products = fieldBoothProductGroups(working);
    const versions = Object.fromEntries(group.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? row.taskVersion ?? '']));
    const baseline = initialBoothPurchaseInput(working, products, states, versions);
    const migrated = migrateBoothPurchaseInput(saved.input, products);
    if (!hasSubstantiveBoothPurchaseDraft(migrated, baseline, products)) {
      await clearBoothPurchaseDraft(groupDraftKey(group), saved.id).catch(() => undefined);
      return undefined;
    }
    return saved;
  }

  async function quickBoothPurchase(group: FieldBoothTodo, outcome: 'purchased' | 'partial' | 'unavailable') {
    if (batchWriting.current) return false;
    batchWriting.current = true;
    setBatchBusy(true);
    try {
      if (boothQueue.entries.has(group.id) || group.rows.every(row => states.get(row.taskId)?.executionStatus === 'done')) {
        throw new Error(t('errBoothCheckDetail'));
      }
      await checkBoothPurchaseDraft(group.rows, purchaseQueue.tasks, () => readSubstantiveBoothDraft(group));
      await productEdits.flush(group);
      const working = boothRecordingRows(group.rows, states);
      const products = fieldBoothProductGroups(working);
      const versions = Object.fromEntries(group.rows.map(row => [row.taskId, states.get(row.taskId)?.version ?? '']));
      const edits = productEdits.forGroup(group, states);
      const initial = initialBoothPurchaseInput(working, products, states, versions);
      // The route's next stop records the quantities actually observed at this booth.
      // Explicit no-stock sets quantities to zero; decoupled partial keeps current quantities/amounts optional.
      const input = withBoothProductEdits(initial, products, edits);
      const draft = boothPurchaseSubmission(outcome === 'unavailable'
        ? { ...input, outcome, amountSource: 'products', amount: '0' }
        : outcome === 'partial'
          ? preparePartialBoothPurchaseInput(input, products)
          : input, products);
      await storeBoothPurchase(group, draft, operationId(), versions);
      return true;
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : t('errBoothRecordFailed'));
      return false;
    } finally { batchWriting.current = false; setBatchBusy(false); }
  }

  async function setBoothCompletion(group: FieldBoothTodo, completed: boolean, replacing?: string, target?: HTMLElement) {
    if (batchWriting.current || write.current) return;
    if (accessLost || group.rows.some(row => !canSavePurchase(states.get(row.taskId)))) {
      setWriteError(t('errBoothCannotToggleDone'));
      return;
    }
    if (boothQueue.entries.has(group.id) || (!completed && group.rows.some(row => purchaseQueue.tasks.get(row.taskId)?.pending))) {
      setWriteError(t('errBoothWaitPurchaseSync'));
      return;
    }
    batchWriting.current = true;
    setBatchBusy(true);
    setWriteError('');
    try {
      if (completed) {
        if (group.rows.some(row => purchaseQueue.tasks.has(row.taskId))) {
          await checkBoothPurchaseDraft(group.rows, purchaseQueue.tasks, async () => undefined);
        }
        let substantiveDraft: unknown;
        try { substantiveDraft = await readSubstantiveBoothDraft(group); }
        catch (cause) { throw new Error('无法核对本机购买草稿，请先打开购买区确认。', { cause }); }
        if (substantiveDraft) {
          // Real unsaved note/photo/amount edits: open the booth sheet quietly instead of flashing a loud top error.
          if (mounted.current) openSheet({ kind: 'booth', code: group.task.boothCode, groupId: group.id }, target);
          return;
        }
        await productEdits.flush(group);
      }
      await boothQueue.submitCompletion(group, states, completed, undefined, replacing);
    } catch (cause) {
      if (mounted.current) setWriteError(cause instanceof Error ? cause.message : t('errBoothToggleDoneFailed'));
    } finally {
      batchWriting.current = false;
      if (mounted.current) setBatchBusy(false);
    }
  }

  async function groupAction(group: FieldBoothTodo, action: Exclude<FieldBoothAction,{ type: 'completion' | 'complete_purchase' }>) {
    if (!canWrite || write.current || batchWriting.current) return;
    if (boothQueue.completions.has(group.id)) {
      setWriteError(t('errBoothSyncCompletionFirst'));
      return;
    }
    if (boothQueue.entries.has(group.id) || group.rows.some(row => purchaseQueue.tasks.get(row.taskId)?.pending)) {
      setWriteError(t('errBoothPurchaseInProgress'));
      return;
    }
    const request = new AbortController();
    write.current = request;
    setBusy(true);
    setWriteError('');
    const versions = group.rows.map(row => [row.taskId, states.get(row.taskId)?.version] as const).sort(([a], [b]) => a.localeCompare(b));
    const key = JSON.stringify([group.id, versions, action]);
    const id = retry.current?.key === key ? retry.current.id : operationId();
    retry.current = { key, id };
    try {
      await withFieldRequestDeadline(request.signal, signal =>
        executeFieldBoothAction(client, { teamId,eventId,userId }, id, group.rows, states, action, signal));
      if (request.signal.aborted) return;
      retry.current = undefined;
      pollerRef.current?.recordLocalMutation();
      if (action.type === 'remove' || action.type === 'cancel') deferrals.refresh();
      await refresh();
      setNotice({ body: action.type === 'remove' ? t('noticeBoothTaskDeleted') : action.type === 'assign' ? t('noticeBoothAssignSaved') : action.type === 'cancel' ? t('noticeBoothTaskCancelled') : action.mark === 'partial' ? t('noticeMarkedPartial') : t('noticeMarkedUnavailable') });
      if (action.type === 'assign') popSheet(sheet);
      else if (sheet && (action.type === 'remove' || action.type === 'cancel')) finishBoothEdit(sheet, true);
    } catch (cause) {
      if (!request.signal.aborted) {
        setWriteError(cause instanceof Error ? cause.message : t('errBoothUpdateFailed'));
        if (action.type === 'remove' || action.type === 'assign') void refresh();
      }
    } finally { if (write.current === request) write.current = undefined; if (mounted.current) setBusy(false); }
  }

  function performBooth(filtered: FieldBoothTodo, action: FieldAction | 'defer', target: HTMLElement, options?: { directSwipe?: boolean }): boolean {
    if (batchWriting.current || action === 'none') return true;
    const group = boothsById.get(filtered.id) ?? filtered;
    const booth: BoothSheet = { kind: 'booth', code: group.task.boothCode, groupId: group.id };
    if (action === 'select') { changeSelection(group.rows.map(row => row.taskId)); return true; }
    if (action === 'locate') { locateTask(group.task, target, booth); return true; }
    if (action === 'share') { share(group.task, 'booth'); return true; }
    if (action === 'camera') return beginPhoto(group.task.taskId, options);
    if (action === 'view-current-image') {
      const targetImage = resolveCurrentCardImageTarget(taskPreferences.thumbnail);
      if (targetImage.kind === 'map') { locateTask(group.task, target, booth); return true; }
      openBoothImage(group, targetImage.kind, target);
      return true;
    }
    if (action === 'catalog-images' || action === 'booth-photo') { openBoothImage(group, action === 'catalog-images' ? 'catalog' : 'booth', target); return true; }
    if (action === 'open-booth-url') {
      const url = group.rows.map(row => resolveBoothInfoUrl(row)).find(Boolean) ?? null;
      if (!url || !openBoothInfoUrl(url)) setNotice({ body: t('detailBoothNoInfoLink') });
      return true;
    }
    if (action === 'mark-partial' || action === 'mark-unavailable') {
      void groupAction(group, { type: 'mark', mark: action === 'mark-partial' ? 'partial' : 'unavailable' }); return true;
    }
    if (action === 'complete-cancelled') {
      flushSync(() => openSheet(booth, target));
      openSheet({ kind: 'booth-tools', groupId: group.id, view: 'cancel' }, target);
      return true;
    }
    if (action === 'complete-full') {
      if (boothQueue.completions.get(group.id)?.rejected) {
        openSheet({ kind: 'purchase-sync' }, target);
        return true;
      }
      const completed = group.rows.some(row => (displayedStates.get(row.taskId)?.executionStatus ?? row.executionStatus) !== 'done');
      void setBoothCompletion(group, completed, undefined, target);
      return true;
    }
    if (action === 'complete-unavailable' || action === 'complete-partial') {
      if (group.rows.every(row => states.get(row.taskId)?.executionStatus === 'done')) openSheet(booth, target);
      else void quickBoothPurchase(group, action === 'complete-unavailable' ? 'unavailable' : 'partial');
      return true;
    }
    const intent: PurchaseIntent = action === 'focus-price' ? 'price' : action === 'focus-note' ? 'detail' :
      action === 'edit-partial' ? 'partial' : action === 'edit-unavailable' ? 'unavailable' : 'detail';
    openSheet({ ...booth, intent, focusComments: action === 'focus-note', showDeferral: action === 'defer' }, target);
    return true;
  }

  const memberNames = new Map(model.roster.members.map(member => [member.id, member.name]));

  function card(group: FieldBoothTodo, fromMap = false) {
    const fullGroup = boothsById.get(group.id) ?? group;
    const { task: row, rows: visibleRows, summary } = fullGroup;
    const completed = visibleRows.filter(item => (displayedStates.get(item.taskId)?.executionStatus ?? item.executionStatus) === 'done').length;
    const status = completed === visibleRows.length ? 'recorded' : completed ? 'partial' : 'pending';
    const late = visibleRows.map(item => deferralRows.get(item.taskId)).find(Boolean);
    const local = visibleRows.map(item => purchaseQueue.tasks.get(item.taskId));
    const due = late && Date.parse(late.dueAt) <= deferrals.now;
    const deferredLabel = late ? tokyoDeferralTime.format(new Date(late.dueAt)) + (due ? ` · ${t('deferredDueSuffix')}` : '') : undefined;
    const groupAttempt = boothQueue.entries.get(group.id);
    const completionAttempt = boothQueue.completions.get(group.id);
    // A healthy online write stays silent. Only offline, failed or conflicting records get a label.
    const purchaseSyncLabel = completionAttempt?.rejected ? t('syncCompletionReview')
      : completionAttempt && (!online || completionAttempt.error) ? t('syncPendingShort')
      : groupAttempt?.rejected ? t('syncPurchaseReview')
      : groupAttempt && (!online || groupAttempt.error) ? t('syncPendingShort')
      : local.some(item => item?.rejected) ? t('syncPurchaseReview')
      : local.some(item => item?.pending && (!online || item.pending.error)) ? t('syncPendingShort') : undefined;
    const provisionalLabel = visibleRows.some(item => states.get(item.taskId)?.provisional === 'partial') ? t('provisionalPartial')
      : visibleRows.some(item => states.get(item.taskId)?.provisional === 'unavailable') ? t('provisionalUnavailable') : undefined;
    const priority = priorityMode === 'off' ? undefined : highestPriority(visibleRows.map(row => row.priority));
    const taskIds = visibleRows.map(item => item.taskId);
    const assignees = model.session.data?.snapshot.assignmentEnabled !== false
      ? [...new Set(taskIds.flatMap(id => states.get(id)?.assigneeIds ?? []))]
      : [];
    const assigneeLabel = assignees.map(id => memberNames.get(id) ?? t('memberFallbackName')).join('、');
    const disableCompletePreview = Boolean(
      completionAttempt?.rejected
      || groupAttempt
      || accessLost
      || visibleRows.some(item => !canSavePurchase(states.get(item.taskId)))
      || (status === 'recorded' && local.some(item => item?.pending)),
    );
    return <LiveFieldTaskCard assigneeLabel={assigneeLabel} key={group.id} task={fullGroup.task} tasks={fullGroup.rows} states={states} summary={summary} status={status}
      priority={priority} provisionalLabel={provisionalLabel}
      gestureVersion={taskIds.map(id => id + ':' + (states.get(id)?.version ?? '')).join('/')}
      preferences={taskPreferences} scope={{ client, teamId, eventId, userId }}
      swipeDirection={activeTaskSwipe?.groupId === group.id ? activeTaskSwipe.direction : null}
      onSwipeStart={() => setOpenTaskSwipe(current => current?.groupId === group.id ? current : undefined)}
      onSwipeDirectionChange={direction => setOpenTaskSwipe(current => direction
        ? { groupId: group.id, direction, list: swipeList }
        : current?.groupId === group.id ? undefined : current)}
      selected={taskIds.every(id => selected?.has(id))} selecting={selected !== null} onSelect={() => changeSelection(taskIds)}
      onStartSelect={() => changeSelection(taskIds)} onAction={(action, target, options) => {
        const booth = fromMap && action === 'detail' && chatBooths.byGroup.get(group.id);
        if (booth) { openMapBooth(booth, target); return true; }
        return performBooth(group, action, target, options);
      }}
      mapPreview={<BoothThumbnail area={row.eventMapId === activity?.map.id
        ? joinedBooths.get(row.boothCode)?.area ?? boothUnits.get(row.eventBoothId)?.hitArea : undefined} />}
      onImage={(image, target) => {
        if (image === 'map') performBooth(group, 'locate', target);
        else openBoothImage(group, image, target);
      }}
      deferPanel={deferralPanel(fullGroup.task)}
      deferredLabel={deferredLabel} purchaseSyncLabel={purchaseSyncLabel}
      disableCompletePreview={disableCompletePreview} busy={busy || batchBusy} />;
  }
  return {
    quickBoothPurchase, groupAction, setBoothCompletion, stepInlineQuantity, storeBoothPurchase, card,
    moveNotice: model.deferralPanelView.moveNotice,
  };
}
