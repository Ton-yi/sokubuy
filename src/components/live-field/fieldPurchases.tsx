import { getFieldV090Translator, formatDeferralListDisplayName } from '../../i18n/field-v090-wave1.ts';
import { useEffect, type ChangeEvent } from 'react';
import { type CloudDemandTask } from '../../lib/cloud-demand.ts';
import { executeFieldOperation, withFieldRequestDeadline, type FieldOperation } from '../../lib/field-operations.ts';
import { FieldPurchaseStorageError, type PurchaseDraft } from '../../lib/field-purchase-recovery.ts';
import { DEFAULT_FIELD_REMINDER } from '../../lib/field-preferences.ts';
import { boothDeferralActions, resolvedReminderTaskIds, type FieldDeferral as Deferral, type FieldDeferralResolution } from '../../lib/field-deferrals.ts';
import { eventDayTimes } from '../../lib/event-calendar.ts';
import { saveFieldPhoto, triggerCameraInput } from '../../lib/field-photos.ts';
import { fieldBoothTodoKey, type FieldBoothTodo } from '../../lib/field-booth-todos.ts';
import { toggleFieldSelection } from '../../lib/field-selection.ts';
import { operationId } from '../../lib/id.ts';
import { cloudConfig } from '../../lib/supabase.ts';
import { readBoothPurchaseDraft } from '../../lib/field-booth-purchase-draft.ts';
import { getFieldTranslator } from '../../i18n/field.ts';
import FieldDeferral from '../FieldDeferral.tsx';
import { type PendingPhoto } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldMapChatState, useFieldSessionState, useFieldViewportState } from './fieldPageState.tsx';
import type { useFieldDataRefresh } from './fieldDataRefresh.tsx';
import type { createSheetNavigation } from './fieldNavigation.tsx';
import type { useDayRosterState } from './boothDirectory.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'updates' | 'props' | 'deferralUpdates'> & {
  mapChat: ReturnType<typeof useFieldMapChatState>;
  session: ReturnType<typeof useFieldSessionState>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  sync: ReturnType<typeof useFieldDataRefresh>;
  sheetNavigation: ReturnType<typeof createSheetNavigation>;
  roster: ReturnType<typeof useDayRosterState>;
  draftReader: ReturnType<typeof createBoothDraftReader>;
};

export function useFieldPurchaseActions(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'sync' | 'sheetNavigation'>,
) {
  const { client, userId } = model.props;
  const {
    eventId, setWriteError, sheet, setBusy, setPreparingMark, teamId, preferences, accessLost,
    setPhotoRevision, setShowCombinedDemand, setSelected, armSelectionExit, locale,
  } = model.session;
  const t = getFieldTranslator(locale);
  const { setLastTaskMark, setNotice, photoRequests, setFailedPhotos } = model.mapChat;
  const { write, retry, mounted, photoTask, camera } = model.viewportState;
  const { tasksById, states, pollerRef, canWrite } = model.updates;
  const {
    purchaseQueue, syncedPurchases, refresh, canSavePurchase, setSyncedPurchases, refreshAfterMutation,
  } = model.sync;
  const { popSheet, updateTopSheet } = model.sheetNavigation;

  function trackTaskMark(taskId: string) {
    const row = tasksById.get(taskId);
    if (row && row.eventMapId && row.boothIsMapped !== false) {
      setLastTaskMark({ eventId, mapId: row.eventMapId, code: row.boothCode, at: Date.now() });
    }
  }

  async function save(command: FieldOperation, close = false, preparingEditor = false, draft?: PurchaseDraft) {
    if (write.current) return false;
    if ('taskId' in command && purchaseQueue.tasks.get(command.taskId)?.pending) {
      setWriteError(t('errPurchaseAlreadySyncing'));
      return false;
    }
    const synced = 'taskId' in command ? syncedPurchases.get(command.taskId) : undefined;
    if ('taskId' in command && synced && BigInt(command.version) < BigInt(synced.version)) {
      setWriteError(t('errPurchaseAlreadySynced'));
      void refresh();
      return false;
    }
    const key = JSON.stringify(command);
    const id = retry.current?.key === key ? retry.current.id : operationId();
    if (command.type === 'record' && canSavePurchase(states.get(command.taskId))) {
      if (purchaseQueue.tasks.get(command.taskId)?.rejected) {
        setWriteError(t('errPurchaseCheckRejected'));
        return false;
      }
      try {
        purchaseQueue.journal.queue(command, draft, id);
        pollerRef.current?.recordLocalMutation();
        trackTaskMark(command.taskId);
        retry.current = undefined;
        if (close) popSheet(sheet);
        setWriteError('');
        setNotice(undefined);
        return true;
      } catch (cause) {
        if (!(cause instanceof FieldPurchaseStorageError) || !navigator.onLine) {
          setWriteError(cause instanceof Error ? cause.message : t('errPurchaseLocalSaveFailed'));
          return false;
        }
        // Keep the existing online path available if local storage is blocked.
      }
    }
    if (!navigator.onLine) return false;
    retry.current = { key, id };
    const request = new AbortController();
    write.current = request;
    setBusy(true);
    if (preparingEditor) setPreparingMark(true);
    setWriteError('');
    try {
      const receipt = await withFieldRequestDeadline(request.signal, signal =>
        executeFieldOperation(client, teamId, eventId, id, command, { expectedUserId: userId, signal }));
      if (request.signal.aborted || !mounted.current) return false;
      retry.current = undefined;
      const version = receipt.taskVersion;
      if (command.type === 'mark' || command.type === 'record') trackTaskMark(command.taskId);
      if (command.type === 'record' && version) {
        setSyncedPurchases(previous => new Map(previous).set(command.taskId, { receiptId: id, version }));
      }
      if (draft) {
        try { purchaseQueue.journal.discardDraft(draft); }
        catch { /* The cloud write was confirmed even if local storage is unavailable. */ }
      }
      if (close) popSheet(sheet);
      if (preparingEditor && command.type === 'mark') {
        if (sheet?.kind === 'task' && sheet.id === command.taskId) updateTopSheet(sheet, { ...sheet, confirmedVersion: receipt.taskVersion });
      }
      setNotice({ body: command.type === 'assign' ? t('noticeAssignSaved') : command.type === 'add' ? t('noticeAddedToShared')
        : command.type === 'finalize' ? t('noticeSettlementConfirmed') : command.type === 'mark' ? t('noticeTaskMarkSynced')
          : t('noticePurchaseSynced'),
        signingTask: command.type === 'record' && command.quantity > 0 && preferences.deferral.enabled ? command.taskId : undefined });
      await refreshAfterMutation();
      return true;
    } catch (cause) {
      if (!request.signal.aborted && mounted.current) {
        setWriteError(cause instanceof Error ? cause.message : t('errSaveFallback'));
        void refresh();
      }
      return false;
    } finally {
      if (write.current === request) write.current = undefined;
      if (mounted.current) {
        setBusy(false);
        if (preparingEditor) setPreparingMark(false);
      }
    }
  }

  function beginPhoto(id: string, options?: { directSwipe?: boolean }): boolean {
    if (!canWrite) { setWriteError(t('photoUploadUnavailable')); return true; }
    photoTask.current = id;
    const triggered = triggerCameraInput(camera.current, {
      directSwipe: options?.directSwipe,
      userActivation: typeof navigator !== 'undefined'
        ? (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation
        : undefined,
    });
    if (!triggered) photoTask.current = undefined;
    return triggered;
  }

  useEffect(() => {
    const requests = photoRequests.current;
    if (accessLost) {
      for (const request of requests.values()) request.abort();
      requests.clear();
    }
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, [client, teamId, eventId, userId, accessLost]);

  async function uploadPhoto(photo: PendingPhoto) {
    if (photoRequests.current.has(photo.id)) return;
    const request = new AbortController();
    photoRequests.current.set(photo.id, request);
    setFailedPhotos(previous => previous.filter(item => item.photo.id !== photo.id));
    try {
      await saveFieldPhoto(client, { teamId, eventId, userId, taskId: photo.taskId }, photo.file, photo.id, request.signal);
      if (request.signal.aborted || !mounted.current) return;
      pollerRef.current?.recordLocalMutation();
      setPhotoRevision(previous => previous + 1);
    } catch (cause) {
      if (!request.signal.aborted && mounted.current) {
        const reason = cause instanceof Error ? cause.message : t('photoUploadFailedFallback');
        setFailedPhotos(previous => [...previous, { photo, reason }]);
      }
    } finally { photoRequests.current.delete(photo.id); }
  }

  function choosePhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    const id = photoTask.current;
    event.target.value = '';
    photoTask.current = undefined;
    if (id && file) void uploadPhoto({ file, taskId: id, id: operationId() });
  }

  function changeSelection(ids: readonly string[]) {
    setShowCombinedDemand(false);
    setSelected(previous => {
      const next = toggleFieldSelection(previous, ids);
      // Dropping the last selected row auto-exits multi-select; the toolbar
      // vanishes and the list jumps up. Arm the guard so the trailing tap of
      // the double-click that just landed can't fire on the newly-positioned
      // row's single-tap action.
      if (previous !== null && next === null) armSelectionExit();
      return next;
    });
  }

  function endSelection() {
    setShowCombinedDemand(false);
    setSelected(null);
  }
  return {
    endSelection, save, uploadPhoto, trackTaskMark, changeSelection, beginPhoto, choosePhoto,
  };
}

export function createBoothDraftReader(
  model: Pick<FieldPageModels, 'props' | 'session' | 'sync'>,
) {
  const { client, userId } = model.props;
  const { teamId, eventId } = model.session;
  const { purchaseQueue } = model.sync;

  const purchaseScope = { client, teamId, eventId, userId };
  const groupDraftKey = (group: FieldBoothTodo) => JSON.stringify([cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local', teamId, eventId, userId, group.id]);
  async function readLocalBoothDraft(group?: FieldBoothTodo) {
    if (purchaseQueue.error) throw new Error(purchaseQueue.error);
    if (group) return readBoothPurchaseDraft(groupDraftKey(group));
  }
  return {
    readLocalBoothDraft, purchaseScope, groupDraftKey,
  };
}

export function createDeferralPanel(
  model: Pick<FieldPageModels,
    'props' | 'session' | 'mapChat' | 'updates' | 'roster' | 'deferralUpdates' | 'sync' | 'draftReader'>,
) {
  const { maps, eventDayHours, userId } = model.props;
  const { preferences, setPreferences, teamId, eventId, online, locale } = model.session;
  const t = getFieldTranslator(locale);
  const { setReminders, setNotice } = model.mapChat;
  const { boothsById, states, boothQueue, pollerRef } = model.updates;
  const { members, venues } = model.roster;
  const { deferrals } = model.deferralUpdates;
  const { purchaseQueue, deferralMode, deferralLists, deferralDefaults, selectedKind, productEdits, refresh,
    move, setMove } = model.sync;
  const allDeferrals = model.sync.eventAllDeferrals ?? model.sync.allDeferrals;
  const deferralOutcomes = model.sync.eventDeferralOutcomes ?? model.sync.deferralOutcomes;
  const t90 = getFieldV090Translator(locale);
  const listName = (id: string) => formatDeferralListDisplayName(deferralLists.find(list => list.id === id) ?? { id }, locale);
  function remember(recentListKey: string) {
    setPreferences(prev => ({ ...prev, deferral: { ...prev.deferral, recentListKey } }));
  }
  async function undoMove() {
    if (!move) return;
    setMove(undefined);
    const { previous, fromListId, toListId, revision, taskId } = move;
    const row = model.updates.tasksById.get(taskId);
    const current = allDeferrals.get(taskId);
    if (!row || !current?.canEdit || current.deferralKind !== toListId || current.revision !== revision) {
      setNotice({ body: t90('deferralMoveConflict') });
      return;
    }
    try {
      await deferrals.saveBooth(row, {
        deferralKind: fromListId,
        expectedRevision: null,
        expectedSourceKind: toListId,
        expectedSourceRevision: revision,
        preserveRecipient: previous.audience.kind === 'self' ? true : undefined,
        dueAt: previous.dueAt,
        audience: previous.audience,
        signingNote: previous.signingNote,
        leadMinutes: previous.leadMinutes,
        messageTemplate: previous.messageTemplate,
      });
      pollerRef.current?.recordLocalMutation();
      remember(fromListId);
      setNotice({ body: t90('deferralUndone', { name: listName(fromListId) }) });
    } catch (error) {
      setNotice({ body: error instanceof Error ? error.message : t90('deferralMoveFailed', { name: listName(toListId) }) });
    }
  }
  const moveNotice = move && <div className="field-deferral-move" role="status">
    <span>{t90('deferralMoved', { name: listName(move.toListId) })}</span>
    <button type="button" className="text-button" disabled={!online} onClick={() => void undoMove()}>{t90('deferralUndo')}</button>
  </div>;
  const { readLocalBoothDraft } = model.draftReader;

  function boothActionsFor(row: CloudDemandTask) {
    const groupId = fieldBoothTodoKey(row);
    const group = boothsById.get(groupId);
    const actions = boothDeferralActions(groupId, group?.rows ?? [], states, boothQueue, purchaseQueue.tasks);
    return { group, actions };
  }

  async function resolveDeferralForRow(row: CloudDemandTask, resolution: FieldDeferralResolution,
    revision: string | undefined, activeDeferral: Deferral) {
    const kind = activeDeferral.deferralKind;
    const { group, actions } = boothActionsFor(row);
    const taskVersions = resolution === 'signed' ? await actions.completionVersions(() => readLocalBoothDraft(group)) : undefined;
    if (resolution === 'signed' && group) await productEdits.flush(group);
    await deferrals.resolveBooth(row, resolution, revision, taskVersions, kind);
    pollerRef.current?.recordLocalMutation();
    if (resolution === 'signed') await refresh();
    const taskIds = resolvedReminderTaskIds(resolution, group?.rows ?? [row], activeDeferral.taskId ?? row.taskId);
    setReminders(queue => queue.filter(item => item.tab !== 'deferred' || (item.deferralKind ?? 'general') !== kind
      || !item.taskId || !taskIds.has(item.taskId)));
    setNotice({ body: resolution === 'signed' ? t('noticeDeferralResolvedSigned') : t('noticeDeferralResolvedCancelled') });
  }

  function canRemoveDeferral(row: CloudDemandTask): boolean {
    return Boolean(preferences.deferral.enabled && deferrals.snapshot && allDeferrals.get(row.taskId)?.canEdit);
  }

  async function removeDeferral(row: CloudDemandTask): Promise<boolean> {
    const activeDeferral = allDeferrals.get(row.taskId);
    if (!preferences.deferral.enabled || !deferrals.snapshot?.canWrite || !online || !activeDeferral?.canEdit) return false;
    try {
      await resolveDeferralForRow(row, 'cancelled', activeDeferral.revision, activeDeferral);
      return true;
    } catch (error) {
      setNotice({ body: error instanceof Error ? error.message : t('cancelRevisitError') });
      return false;
    }
  }

  function deferralPanel(row: CloudDemandTask, detail = false, options?: { onAfterSave?: () => void; onAfterResolve?: () => void }) {
    if (!preferences.deferral.enabled || !deferrals.snapshot) return undefined;
    const { actions } = boothActionsFor(row);
    const activeDeferral = allDeferrals.get(row.taskId);
    let savedRevision: string | undefined;
    const eventDay = row.eventDay ?? maps.find(map => map.id === row.eventMapId)?.event_day;
    const dailyHours = eventDayHours?.find(hours => hours.date === eventDay);
    const times = eventDayTimes(dailyHours);
    const { startsAt, endsAt } = times ?? deferrals.snapshot;
    const draftScope = JSON.stringify([teamId, eventId, userId, fieldBoothTodoKey(row)]);
    return <>{detail && move?.taskId === row.taskId && moveNotice}<FieldDeferral key={JSON.stringify([draftScope, eventDay, selectedKind])} draftScope={draftScope} eventDay={eventDay} compact={!detail}
      startsAt={startsAt} endsAt={endsAt} useActivityDayWindow={Boolean(times)}
      defaultTime={deferralDefaults.defaultTime} step={deferralDefaults.timeStep} leadMinutes={deferralDefaults.leadMinutes}
      messageTemplate={deferralDefaults.reminderTemplate.trim() || DEFAULT_FIELD_REMINDER} activeDeferral={activeDeferral} activeListId={activeDeferral?.deferralKind}
      outcome={detail ? deferralOutcomes.general.get(row.taskId) : undefined}
      initialKind={selectedKind} signingOutcome={detail ? deferralOutcomes.signing.get(row.taskId) : undefined}
      deferralMode={deferralMode} deferralLists={deferralLists} recentListKey={preferences.deferral.recentListKey}
      onMoveSuccess={(fromListId, toListId, previous) => {
        remember(toListId);
        if (savedRevision) setMove({ fromListId, toListId, previous, revision: savedRevision, taskId: row.taskId });
      }}
      alreadyCompleted={actions.alreadyCompleted}
      members={members} venues={venues} showNote={detail}
      disabled={!deferrals.snapshot.canWrite || !online}
      onAfterSave={options?.onAfterSave} onAfterResolve={options?.onAfterResolve}
      onSave={async input => {
        actions.checkSave();
        // The RPC compares the destination slot's revision; cross-list moves lock & verify the source slot too.
        const moving = Boolean(activeDeferral && activeDeferral.deferralKind !== input.deferralKind);
        if (moving && input.expectedRevision !== activeDeferral!.revision) throw new Error(t90('deferralMoveConflict'));
        const saved = await deferrals.saveBooth(row, moving ? {
          ...input,
          expectedRevision: null,
          expectedSourceKind: input.expectedSourceKind ?? activeDeferral!.deferralKind,
          expectedSourceRevision: input.expectedSourceRevision ?? activeDeferral!.revision,
        } : input);
        savedRevision = saved?.revision;
        if (!moving && saved) remember(saved.deferralKind);
        pollerRef.current?.recordLocalMutation();
        return saved;
      }}
      onResolve={activeDeferral?.canEdit
        ? (resolution, revision) => resolveDeferralForRow(row, resolution, revision, activeDeferral)
        : undefined} /></>;
  }
  return { deferralPanel, moveNotice, canRemoveDeferral, removeDeferral };
}
