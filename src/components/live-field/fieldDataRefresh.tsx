import { DEFAULT_EVENT_DEFERRAL_DEFAULTS, defaultEventPreferences, readEventPreferences, resolveActiveDeferralLists, type EventPreferencesPatch } from '../../lib/event-preferences.ts';
import { saveEventPreferences } from '../../lib/event-preference-write.ts';
import { formatDeferralListDisplayName, getFieldV090Translator } from '../../i18n/field-v090-wave1.ts';
import { getFieldV090Wave2Translator } from '../../i18n/field-v090-wave2.ts';
import type { DeferralPillItem } from '../field/DeferralListPills.tsx';
import type { DeferralSyncStatus } from '../field/DeferralModeAndListEditor.tsx';
import { useDeferralCounts } from '../field/useActiveDeferralCounts.ts';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { loadCloudDemandTasks } from '../../lib/cloud-demand.ts';
import { executeFieldOperation, FieldReadAccessError, loadFieldOperations, withFieldRequestDeadline,
  type FieldOperation, type FieldTaskState } from '../../lib/field-operations.ts';
import { createFieldRefresh } from '../../lib/field-refresh.ts';
import { isAccessLostError } from '../../lib/field-sync-watermarks.ts';
import { filterFieldDayRows } from '../../lib/field-task-search.ts';
import {
  fieldBoothDeferralIndex,
  fieldDeferralReminder, fieldDeferralSummaries,
  filterDeferralsByDay, filterPersonalDeferrals,
  resolveVisibleDeferralKinds,
  type FieldDeferralKind, type FieldDeferral,
} from '../../lib/field-deferrals.ts';
import { loadEventDayRoster } from '../../lib/event-day-access.ts';
import {
  isConsistentFieldDataPair,
  mergeFieldDataMonotonic,
  purgeEventFieldOfflineCaches,
  readFieldOfflineReadCache,
  writeFieldOfflineReadCachePatch,
} from '../../lib/field-offline-read-cache.ts';
import { scheduleFieldLazyChunkWarmup } from '../../lib/field-chunk-warmup.ts';
import { cloudConfig } from '../../lib/supabase.ts';
import { useBoothProductEdits } from '../useBoothProductEdits.ts';
import { useFieldPurchaseQueue } from '../useFieldPurchaseQueue.ts';
import { getFieldTranslator } from '../../i18n/field.ts';
import { type Sheet } from './fieldPageShared.tsx';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldSessionState, useFieldMapChatState, useFieldViewportState } from './fieldPageState.tsx';
import type { useDayRosterState } from './boothDirectory.tsx';

type FieldPageModels = Pick<FieldPagePorts, 'deferralUpdates' | 'props' | 'updates'> & {
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  viewportState: ReturnType<typeof useFieldViewportState>;
  roster: ReturnType<typeof useDayRosterState>;
};

export function useFieldDataRefresh(
  model: Pick<FieldPageModels, 'props' | 'session' | 'mapChat' | 'viewportState' | 'updates' | 'deferralUpdates'>,
  popSheet: (expected?: Sheet) => void,
) {
  const { userId, location, client, maps, activity } = model.props;
  const {
    deferred, setDeferred, setSelected, preferences, tab, online, data, teamId, eventId, setData, setReadError, setAccessLost, setBatchBusy,
    visibleSheet, setWriteError, accessLost, setOnline, setHydratedFromCache, locale, mapId,
  } = model.session;
  const projectRef = cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local';
  const offlineReadScope = useMemo(
    () => ({ projectRef, userId, teamId, eventId }),
    [projectRef, userId, teamId, eventId],
  );
  const hasDataRef = useRef(Boolean(data));
  hasDataRef.current = Boolean(data);
  const liveSyncedRef = useRef(false);
  const t = getFieldTranslator(locale);
  const tRef = useRef(t);
  tRef.current = t;
  const { reminderTask, setNotice } = model.mapChat;
  const { batchWriting, mounted, write } = model.viewportState;
  const { rows, selectedDay, activeMap, pollerRef, handleAccessLost, readsStopRef, refreshDeferralsRef } = model.updates;
  const { deferrals } = model.deferralUpdates;

  const fallback = useMemo(() => data ? readEventPreferences(data.snapshot) : defaultEventPreferences, [data?.snapshot]);
  const deferralMode = deferrals.snapshot?.deferralMode ?? fallback.deferralMode;
  const deferralLists = deferrals.snapshot?.deferralLists ?? fallback.deferralLists;
  const deferralDefaults = deferrals.snapshot?.deferralDefaults ?? fallback.deferralDefaults ?? DEFAULT_EVENT_DEFERRAL_DEFAULTS;
  const activeDeferralLists = useMemo(() => resolveActiveDeferralLists({ deferralMode, deferralLists }), [deferralMode, deferralLists]);
  const selectedKind: FieldDeferralKind = deferred || 'general';
  const inDeferred = Boolean(deferred && preferences.deferral.enabled && tab === 'tasks');
  const dayRows = useMemo(
    () => filterFieldDayRows(rows, { selectedDay, activeMap, maps, activityDay: activity?.eventDay, mapId }),
    [rows, selectedDay, activeMap, maps, activity?.eventDay, mapId],
  );
  const dayDeferralRows = useMemo(
    () => filterDeferralsByDay(deferrals.snapshot?.rows ?? [], selectedDay, dayRows, rows),
    [deferrals.snapshot?.rows, selectedDay, dayRows, rows],
  );
  const personalDeferrals = useMemo(
    () => filterPersonalDeferrals(dayDeferralRows, userId),
    [dayDeferralRows, userId],
  );
  const allDeferrals = useMemo(
    () => fieldBoothDeferralIndex(dayDeferralRows, dayRows, undefined, selectedDay),
    [dayDeferralRows, dayRows, selectedDay],
  );
  // Event-wide single-booth index so sheets opened for another day (e.g. chat chip hold or purchase-sync)
  // never miss an existing deferral and accidentally overwrite it.
  const eventAllDeferrals = useMemo(
    () => fieldBoothDeferralIndex(deferrals.snapshot?.rows ?? [], rows),
    [deferrals.snapshot?.rows, rows],
  );
  const [move, setMove] = useState<{
    fromListId: string; toListId: string; previous: FieldDeferral; revision: string; taskId: string;
  }>();
  useEffect(() => {
    if (!move) return;
    const timeout = window.setTimeout(() => setMove(undefined), 6000);
    return () => window.clearTimeout(timeout);
  }, [move]);
  const personalIndex = useMemo(
    () => fieldBoothDeferralIndex(personalDeferrals, dayRows, undefined, selectedDay),
    [personalDeferrals, dayRows, selectedDay],
  );
  function reminderBody(message: { taskId?: string; body: string }) {
    const row = message.taskId && (personalIndex.get(message.taskId) ?? eventAllDeferrals.get(message.taskId));
    return row ? fieldDeferralReminder({ ...row, boothCode: model.session.formatBoothCode(row.boothCode) }).body : message.body;
  }
  const deferralRows = useMemo(
    () => inDeferred ? fieldBoothDeferralIndex(personalDeferrals, dayRows, selectedKind, selectedDay) : personalIndex,
    [personalDeferrals, dayRows, selectedDay, inDeferred, selectedKind, personalIndex],
  );
  const dayDeferralOutcomes = useMemo(
    () => filterDeferralsByDay(deferrals.snapshot?.outcomes ?? [], selectedDay, dayRows, rows),
    [deferrals.snapshot?.outcomes, selectedDay, dayRows, rows],
  );
  const deferralOutcomes = useMemo(() => ({
    general: fieldBoothDeferralIndex(dayDeferralOutcomes, dayRows, 'general', selectedDay),
    signing: fieldBoothDeferralIndex(dayDeferralOutcomes, dayRows, 'signing', selectedDay),
  }), [dayDeferralOutcomes, dayRows, selectedDay]);
  const eventDeferralOutcomes = useMemo(() => ({
    general: fieldBoothDeferralIndex(deferrals.snapshot?.outcomes ?? [], rows, 'general'),
    signing: fieldBoothDeferralIndex(deferrals.snapshot?.outcomes ?? [], rows, 'signing'),
  }), [deferrals.snapshot?.outcomes, rows]);
  const reminderOnly = useMemo(() => {
    if (!data || !inDeferred) return [];
    const taskIds = new Set(dayRows.map(row => row.taskId));
    const visibleReminders = new Set(dayRows.map(row => deferralRows.get(row.taskId)?.taskId));
    return personalDeferrals.filter(row => row.deferralKind === selectedKind && !taskIds.has(row.taskId) && !visibleReminders.has(row.taskId));
  }, [data, inDeferred, selectedKind, dayRows, personalDeferrals, deferralRows]);
  const deferredSummary = useMemo(
    () => fieldDeferralSummaries(personalDeferrals, dayRows, deferrals.now, deferralLists, selectedDay),
    [personalDeferrals, dayRows, deferrals.now, deferralLists, selectedDay],
  );
  const visibleDeferralKinds = useMemo(() => resolveVisibleDeferralKinds({
    deferralMode, deferralLists, countsByKind: deferredSummary,
    activeKind: inDeferred ? selectedKind : null,
    requestedKind: location.view === 'deferred' ? location.deferralKind ?? null : null,
  }), [deferralMode, deferralLists, deferredSummary, inDeferred, selectedKind, location.view, location.deferralKind]);
  const deferralPills: DeferralPillItem[] = [];
  for (const list of deferralLists) {
    const accepting = activeDeferralLists.some(item => item.id === list.id);
    const summary = deferredSummary[list.id];
    if (!visibleDeferralKinds.includes(list.id) || !accepting && !summary?.count) continue;
    deferralPills.push({ ...list, key: list.id, accepting, count: summary?.count ?? 0, dueCount: summary?.dueCount ?? 0 });
  }
  const previousLists = useRef(deferralLists);
  useEffect(() => {
    if (!deferrals.snapshot) return;
    const previous = previousLists.current;
    previousLists.current = deferralLists;
    if (!deferred || deferralPills.some(item => item.key === deferred)) return;
    const list = deferralLists.find(item => item.id === deferred);
    const name = formatDeferralListDisplayName(list ?? previous.find(item => item.id === deferred) ?? { id: deferred }, locale);
    const general = formatDeferralListDisplayName(deferralLists.find(item => item.id === 'general') ?? { id: 'general' }, locale);
    setDeferred(false);
    setSelected(null);
    setNotice({
      body: list
        ? getFieldV090Translator(locale)('deferralViewedListEmpty', { name, general })
        : getFieldV090Wave2Translator(locale)('deferralListRemovedViewing', { name }),
    });
  }, [deferrals.snapshot, deferred, deferralLists, locale]);

  // The deletion prompt counts reminders that will move to General across all days.
  const activeCounts = useDeferralCounts(deferrals.snapshot?.rows);
  const [syncStatus, setSyncStatus] = useState<DeferralSyncStatus>('idle');
  const [syncError, setSyncError] = useState<string | null>(null);
  const retry = useRef<EventPreferencesPatch | null>(null);
  async function onSavePatch(patch: EventPreferencesPatch) {
    retry.current = patch;
    setSyncError(null);
    setSyncStatus('saving');
    try {
      await saveEventPreferences(client, userId, teamId, eventId, patch);
      pollerRef.current?.recordLocalMutation();
      deferrals.refresh();
      await refresh();
      retry.current = null;
      setSyncStatus('saved');
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '';
      const conflict = msg.includes('已被其他管理者修改') || msg.includes('Deferral list membership changed');
      setSyncStatus(conflict ? 'conflict' : 'error');
      setSyncError(msg || null);
      if (conflict) { deferrals.refresh(); void refresh(); }
      throw cause;
    }
  }
  const eventDeferral = {
    mode: deferralMode, lists: deferralLists, defaults: deferralDefaults, activeCounts,
    canManage: deferrals.snapshot?.canManage ?? Boolean(data?.snapshot.canManageEvent),
    syncStatus: online ? syncStatus : 'offline' as const, syncError, onSavePatch,
    onRetry: () => { if (retry.current) void onSavePatch(retry.current).catch(() => {}); },
  };
  const focusedReminder = reminderTask?.id ?? (location.view === 'deferred' ? location.taskId : undefined);
  const taskPreferences = inDeferred ? preferences.deferred : preferences.normal;

  // Hydrate cached field snapshot in 0ms on cold start (Stale-While-Revalidate).
  useEffect(() => {
    liveSyncedRef.current = false;
    setHydratedFromCache(false);
    if (accessLost) return;
    let cancelled = false;
    void readFieldOfflineReadCache(offlineReadScope).then(cached => {
      if (cancelled || liveSyncedRef.current || !cached?.fieldData) return;
      hasDataRef.current = true;
      setData(previous => mergeFieldDataMonotonic(previous, cached.fieldData!));
      setHydratedFromCache(true);
      setReadError('');
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [offlineReadScope, accessLost]);

  // Idle background warmup for #field lazy sub-chunks after initial render settles.
  useEffect(() => {
    if (accessLost) return;
    return scheduleFieldLazyChunkWarmup({ delayMs: 1500 });
  }, [accessLost]);

  const reads = useMemo(() => {
    const readScope = { projectRef, userId, teamId, eventId };
    return createFieldRefresh(async signal => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (hasDataRef.current) {
          setReadError('');
          return;
        }
        const cached = await readFieldOfflineReadCache(readScope).catch(() => undefined);
        if (signal.aborted) return;
        if (cached?.fieldData) {
          hasDataRef.current = true;
          setData(previous => mergeFieldDataMonotonic(previous, cached.fieldData!));
          setHydratedFromCache(true);
          setReadError('');
          return;
        }
        setReadError(tRef.current('errRefreshFailed'));
        return;
      }
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const [demandResult, fieldResult] = await withFieldRequestDeadline(signal, deadline => Promise.allSettled([
            loadCloudDemandTasks(client, teamId, eventId, deadline),
            loadFieldOperations(client, teamId, eventId, deadline, userId),
          ]));
          if (signal.aborted) return;
          if (fieldResult.status === 'rejected') throw fieldResult.reason;
          if (demandResult.status === 'rejected') throw demandResult.reason;
          const currentRows = demandResult.value;
          const snapshot = fieldResult.value;
          // Import and purchase can commit between these reads. Only present a pair
          // after the demand rows and the snapshot agree on the visible task state.
          if (!isConsistentFieldDataPair(currentRows, snapshot)) continue;
          liveSyncedRef.current = true;
          hasDataRef.current = true;
          setData(previous => mergeFieldDataMonotonic(previous, { rows: currentRows, snapshot }));
          setHydratedFromCache(false);
          setReadError('');
          setAccessLost(false);
          void writeFieldOfflineReadCachePatch(readScope, { fieldData: { rows: currentRows, snapshot } });
          return;
        }
        pollerRef.current?.invalidate();
        setReadError(tRef.current('errRefreshUpdating'));
      } catch (cause) {
        if (signal.aborted) return;
        if (cause instanceof FieldReadAccessError || isAccessLostError(cause)) {
          void purgeEventFieldOfflineCaches(readScope);
          handleAccessLost();
        } else {
          pollerRef.current?.invalidate();
        }
        if (!hasDataRef.current || navigator.onLine !== false) {
          setReadError(cause instanceof Error ? cause.message : tRef.current('errRefreshFailed'));
        }
      }
    });
  }, [client, teamId, eventId, userId, handleAccessLost]);
  const { refresh } = reads;
  readsStopRef.current = reads.stop;
  const refreshAfterMutation = useCallback(() => {
    pollerRef.current?.recordLocalMutation();
    return refresh();
  }, [refresh]);
  const handleTemporaryBusyChange = useCallback((active: boolean) => {
    batchWriting.current = active;
    setBatchBusy(active);
  }, []);

  const saveTemporaryOrderItem = useCallback(async (
    command: Extract<FieldOperation, { type: 'add' }>,
    opId: string,
    signal: AbortSignal,
  ): Promise<{ revision: string }> => {
    if (!navigator.onLine) throw new Error(t('errOfflineCannotAdd'));
    const receipt = await withFieldRequestDeadline(signal, deadline =>
      executeFieldOperation(client, teamId, eventId, opId, command, { expectedUserId: userId, signal: deadline }));
    return { revision: receipt.revision };
  }, [client, teamId, eventId, userId, t]);

  const finishTemporaryOrderBatch = useCallback(({ count, metadataWarning }: { count: number; metadataWarning?: string }) => {
    if (visibleSheet.current?.kind === 'add') popSheet(visibleSheet.current);
    setWriteError('');
    setNotice({
      body: metadataWarning ?? (count > 1 ? t('noticeBatchAddedToShared', { count }) : t('noticeAddedToShared')),
    });
    void refreshAfterMutation();
  }, [refreshAfterMutation, t]);

  const productEdits = useBoothProductEdits(client, {
    projectRef: cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local', teamId, eventId, userId,
  }, !accessLost, refreshAfterMutation);
  const [syncedPurchases, setSyncedPurchases] = useState(() => new Map<string, { receiptId: string; version: string }>());
  const purchaseQueue = useFieldPurchaseQueue(client, {
    projectRef: cloudConfig.status === 'configured' ? cloudConfig.projectRef : 'local', teamId, eventId, userId,
  }, !accessLost, preferences.purchaseSyncSeconds, {
    onConfirmed(attempt, receipt) {
      pollerRef.current?.recordLocalMutation();
      refreshDeferralsRef.current();
      const { taskId, quantity } = attempt.command;
      const version = receipt.taskVersion;
      if (version) setSyncedPurchases(previous => new Map(previous).set(taskId, { receiptId: attempt.id, version }));
      setNotice({ body: t('noticePurchaseSynced'), signingTask: quantity > 0 && preferences.deferral.enabled ? taskId : undefined });
      void refresh();
    },
    onRejected() { void refreshAfterMutation(); },
  });
  const canSavePurchase = (state?: FieldTaskState) => Boolean(data?.snapshot.canWrite && !data.snapshot.finalized && state && !state.settlementFrozen);

  useEffect(() => {
    mounted.current = true;
    setAccessLost(false);
    return () => {
      mounted.current = false;
      write.current?.abort();
    };
  }, [client, teamId, eventId, userId]);

  useEffect(() => {
    const updateOnline = () => setOnline(navigator.onLine);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
  }, []);
  return {
    refresh, reads, dayRows, inDeferred, focusedReminder, deferralRows, reminderOnly, reminderBody, purchaseQueue, syncedPurchases,
    canSavePurchase, setSyncedPurchases, refreshAfterMutation, allDeferrals, eventAllDeferrals, deferralOutcomes, eventDeferralOutcomes, productEdits,
    taskPreferences, saveTemporaryOrderItem, finishTemporaryOrderBatch, handleTemporaryBusyChange,
    deferredSummary, deferralMode, deferralLists, deferralDefaults, selectedKind, visibleDeferralKinds, personalIndex,
    deferralPills, activeDeferralLists, eventDeferral, move, setMove, deferralsLoaded: Boolean(deferrals.snapshot),
  };
}

export function useFieldRosterRefresh(
  model: Pick<FieldPageModels, 'props' | 'session' | 'updates' | 'roster'>,
) {
  const { client, userId } = model.props;
  const { accessLost, teamId, eventId } = model.session;
  const { chatDay, taskDetailOpen } = model.updates;
  const { setMembers, setAssignmentMembers, assignmentDay } = model.roster;
  const sharedDay = chatDay !== undefined && assignmentDay === chatDay;
  const chatMembers = useRef<{ id: string; name: string }[]>([]);
  const updateChatMembers = useEffectEvent((members: typeof chatMembers.current, loaded = false) => {
    if (loaded && model.session.sharedBoothFilter?.assigneeUserId) {
      model.session.setSharedBoothFilter(current => {
        const id = current.assigneeUserId;
        return id && id !== userId && !members.some(member => member.id === id)
          ? { ...current, assigneeEnabled: false, assigneeUserId: null } : current;
      });
    }
    chatMembers.current = members;
    setMembers(members);
    if (sharedDay) setAssignmentMembers(members);
  });
  const refreshChatRoster = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    updateChatMembers([]);
    if (accessLost || chatDay === undefined) return;
    const request = new AbortController();
    let pending = false;
    const refresh = () => {
      if (pending) return;
      pending = true;
      void loadEventDayRoster(client, userId, teamId, eventId, chatDay, request.signal).then(roster => {
        if (!request.signal.aborted) updateChatMembers(roster.map(member => ({ id: member.userId, name: member.displayName })), true);
      }).catch(() => {
        if (!request.signal.aborted) updateChatMembers([]);
      }).finally(() => { pending = false; });
    };
    refreshChatRoster.current = refresh;
    refresh();
    return () => {
      request.abort();
      refreshChatRoster.current = undefined;
    };
  }, [accessLost, client, userId, teamId, eventId, chatDay]);

  // Opening task details can refresh the roster. An assignment sheet uses the
  // current chat result (or its pending delivery) without restarting that read.
  const onDetailOpen = useEffectEvent(() => {
    if (assignmentDay === undefined) refreshChatRoster.current?.();
  });
  useEffect(() => {
    if (taskDetailOpen) onDetailOpen();
  }, [taskDetailOpen]);

  useEffect(() => {
    if (sharedDay) {
      setAssignmentMembers(chatMembers.current);
      return;
    }
    setAssignmentMembers([]);
    if (accessLost || assignmentDay === undefined) return;
    const request = new AbortController();
    void loadEventDayRoster(client, userId, teamId, eventId, assignmentDay, request.signal).then(roster => {
      if (!request.signal.aborted) setAssignmentMembers(roster.map(member => ({ id: member.userId, name: member.displayName })));
    }).catch(() => { if (!request.signal.aborted) setAssignmentMembers([]); });
    return () => request.abort();
  }, [accessLost, client, userId, teamId, eventId, assignmentDay, sharedDay]);
}
