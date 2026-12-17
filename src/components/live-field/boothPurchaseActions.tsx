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
import { boothPurchaseSubmission, initialBoothPurchaseInput, preparePartialBoothPurchaseInput, withBoothProductEdits } from '../../lib/field-booth-purchase-draft.ts';
import { type BoothPurchaseDraft } from '../../lib/field-booth-purchase.ts';
import { executeFieldBoothAction, type FieldBoothAction } from '../../lib/field-booth-actions.ts';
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
    selected, busy, batchBusy,
  } = model.session;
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
  const { readLocalBoothDraft } = model.draftReader;
  const { deferralPanel } = model.deferralPanelView;

  function stepInlineQuantity(group: FieldBoothTodo, key: string, delta: -1 | 1) {
    try {
      stepInlineBoothQuantity(group, states, productEdits, key, delta);
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : '商品数量修改未能保存。');
    }
  }

  async function storeBoothPurchase(group: FieldBoothTodo, draft: BoothPurchaseDraft, id: string, versions: Readonly<Record<string,string>>) {
    if (boothQueue.completions.has(group.id)) throw new Error('请先同步或核对这个摊位的完成状态，再确认购买记录。');
    if (group.rows.some(row => !canSavePurchase(states.get(row.taskId)) || purchaseQueue.tasks.has(row.taskId))) {
      throw new Error('请先核对该摊位已有的购买记录和结算状态。');
    }
    await boothQueue.submit(group, states, draft, id, versions, boothQueue.entries.get(group.id)?.rejected ? boothQueue.entries.get(group.id)?.id : undefined);
    trackTaskMark(group.task.taskId);
  }

  async function quickBoothPurchase(group: FieldBoothTodo, outcome: 'purchased' | 'partial' | 'unavailable') {
    if (batchWriting.current) return false;
    batchWriting.current = true;
    setBatchBusy(true);
    try {
      if (boothQueue.entries.has(group.id) || group.rows.every(row => states.get(row.taskId)?.executionStatus === 'done')) {
        throw new Error('请先在摊位详情核对已有购买记录。');
      }
      await checkBoothPurchaseDraft(group.rows, purchaseQueue.tasks, () => readLocalBoothDraft(group));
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
      setWriteError(cause instanceof Error ? cause.message : '暂时无法记录购买结果。');
      return false;
    } finally { batchWriting.current = false; setBatchBusy(false); }
  }

  async function setBoothCompletion(group: FieldBoothTodo, completed: boolean, replacing?: string) {
    if (batchWriting.current || write.current) return;
    if (accessLost || group.rows.some(row => !canSavePurchase(states.get(row.taskId)))) {
      setWriteError('当前摊位无法更改完成状态，请核对权限和结算状态。');
      return;
    }
    if (boothQueue.entries.has(group.id) || (!completed && group.rows.some(row => purchaseQueue.tasks.get(row.taskId)?.pending))) {
      setWriteError('请等待这个摊位的购买记录同步后，再更改完成状态。');
      return;
    }
    batchWriting.current = true;
    setBatchBusy(true);
    setWriteError('');
    try {
      if (completed) {
        await checkBoothPurchaseDraft(group.rows, purchaseQueue.tasks, () => readLocalBoothDraft(group));
        await productEdits.flush(group);
      }
      await boothQueue.submitCompletion(group, states, completed, undefined, replacing);
    } catch (cause) {
      if (mounted.current) setWriteError(cause instanceof Error ? cause.message : '暂时无法更改摊位完成状态。');
    } finally {
      batchWriting.current = false;
      if (mounted.current) setBatchBusy(false);
    }
  }

  async function groupAction(group: FieldBoothTodo, action: Exclude<FieldBoothAction,{ type: 'completion' | 'complete_purchase' }>) {
    if (!canWrite || write.current || batchWriting.current) return;
    if (boothQueue.completions.has(group.id)) {
      setWriteError('请先同步或核对这个摊位的完成状态。');
      return;
    }
    if (boothQueue.entries.has(group.id) || group.rows.some(row => purchaseQueue.tasks.get(row.taskId)?.pending)) {
      setWriteError('该摊位的购买记录正在同步或等待核对。');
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
      setNotice({ body: action.type === 'remove' ? '已删除摊位任务' : action.type === 'assign' ? '摊位指派已保存' : action.type === 'cancel' ? '摊位任务已取消' : '已暂记' + (action.mark === 'partial' ? '少货' : '无货') });
      if (action.type === 'assign') popSheet(sheet);
      else if (sheet && (action.type === 'remove' || action.type === 'cancel')) finishBoothEdit(sheet, true);
    } catch (cause) {
      if (!request.signal.aborted) {
        setWriteError(cause instanceof Error ? cause.message : '暂时无法更新摊位，请重试。');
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
      if (!url || !openBoothInfoUrl(url)) setNotice({ body: '此摊位暂无资讯链接' });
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
      void setBoothCompletion(group, completed);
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
    const deferredLabel = late ? tokyoDeferralTime.format(new Date(late.dueAt)) + (due ? ' · 已到时间' : '') : undefined;
    const groupAttempt = boothQueue.entries.get(group.id);
    const completionAttempt = boothQueue.completions.get(group.id);
    const purchaseSyncLabel = completionAttempt ? completionAttempt.rejected ? '完成状态需核对' : online && !completionAttempt.error ? '同步中' : '待同步'
      : groupAttempt ? groupAttempt.rejected ? '购买记录需核对' : online && !groupAttempt.error ? '同步中' : '待同步' : local.some(item => item?.rejected) ? '购买记录需核对'
      : local.some(item => item?.pending && (!online || item.pending.error)) ? '待同步'
      : local.some(item => item?.pending) ? '同步中' : undefined;
    const provisionalLabel = visibleRows.some(item => states.get(item.taskId)?.provisional === 'partial') ? '暂记少货'
      : visibleRows.some(item => states.get(item.taskId)?.provisional === 'unavailable') ? '暂记无货' : undefined;
    const priority = priorityMode === 'off' ? undefined : highestPriority(visibleRows.map(row => row.priority));
    const taskIds = visibleRows.map(item => item.taskId);
    const assignees = model.session.data?.snapshot.assignmentEnabled !== false
      ? [...new Set(taskIds.flatMap(id => states.get(id)?.assigneeIds ?? []))]
      : [];
    const assigneeLabel = assignees.map(id => memberNames.get(id) ?? '成员').join('、');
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
      deferredLabel={deferredLabel} purchaseSyncLabel={purchaseSyncLabel} busy={busy || batchBusy} />;
  }
  return {
    quickBoothPurchase, groupAction, setBoothCompletion, stepInlineQuantity, storeBoothPurchase, card,
  };
}
