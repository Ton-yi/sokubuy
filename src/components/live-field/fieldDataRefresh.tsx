import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { loadCloudDemandTasks } from '../../lib/cloud-demand.ts';
import { executeFieldOperation, FieldReadAccessError, loadFieldOperations, withFieldRequestDeadline,
  type FieldOperation, type FieldTaskState } from '../../lib/field-operations.ts';
import { createFieldRefresh } from '../../lib/field-refresh.ts';
import { isAccessLostError } from '../../lib/field-sync-watermarks.ts';
import {
  fieldBoothDeferralIndex,
  fieldDeferralSummaries,
  filterPersonalDeferrals,
  resolveVisibleDeferralKinds,
  type FieldDeferralKind,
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
  const { userId, location, client } = model.props;
  const {
    deferred, preferences, tab, data, teamId, eventId, setData, setReadError, setAccessLost, setBatchBusy,
    visibleSheet, setWriteError, accessLost, setOnline, setHydratedFromCache, locale,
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
  const { rows, pollerRef, handleAccessLost, readsStopRef, refreshDeferralsRef } = model.updates;
  const { deferrals } = model.deferralUpdates;

  const dualDeferralEnabled = preferences.deferral.dualEnabled === true;
  const selectedKind: FieldDeferralKind = deferred === 'signing' ? 'signing' : 'general';
  const inDeferred = Boolean(deferred && preferences.deferral.enabled && tab === 'tasks');
  const personalDeferrals = useMemo(
    () => filterPersonalDeferrals(deferrals.snapshot?.rows ?? [], userId),
    [deferrals.snapshot, userId],
  );
  const deferralRows = useMemo(() => fieldBoothDeferralIndex(personalDeferrals, rows, inDeferred ? selectedKind : undefined),
    [personalDeferrals, rows, inDeferred, selectedKind]);
  const slots = useMemo(() => ({
    general: fieldBoothDeferralIndex(deferrals.snapshot?.rows ?? [], rows, 'general'),
    signing: fieldBoothDeferralIndex(deferrals.snapshot?.rows ?? [], rows, 'signing'),
  }), [deferrals.snapshot, rows]);
  const personalSigningSlots = useMemo(
    () => fieldBoothDeferralIndex(personalDeferrals, rows, 'signing'),
    [personalDeferrals, rows],
  );
  const allDeferrals = useMemo(
    () => new Map([...(dualDeferralEnabled ? slots.signing : personalSigningSlots), ...slots.general]),
    [slots, personalSigningSlots, dualDeferralEnabled],
  );
  const deferralOutcomes = useMemo(() => ({
    general: fieldBoothDeferralIndex(deferrals.snapshot?.outcomes ?? [], rows, 'general'),
    signing: fieldBoothDeferralIndex(deferrals.snapshot?.outcomes ?? [], rows, 'signing'),
  }), [deferrals.snapshot, rows]);
  const reminderOnly = useMemo(() => {
    if (!data || !inDeferred) return [];
    const taskIds = new Set(rows.map(row => row.taskId));
    const visibleReminders = new Set(rows.map(row => deferralRows.get(row.taskId)?.taskId));
    return personalDeferrals.filter(row => row.deferralKind === selectedKind && !taskIds.has(row.taskId) && !visibleReminders.has(row.taskId));
  }, [data, inDeferred, selectedKind, rows, personalDeferrals, deferralRows]);
  const deferredSummary = useMemo(() => fieldDeferralSummaries(personalDeferrals, rows, deferrals.now), [personalDeferrals, rows, deferrals.now]);
  const visibleDeferralKinds = useMemo(
    () => resolveVisibleDeferralKinds({
      dualEnabled: dualDeferralEnabled,
      signingCount: deferredSummary.signing.count,
      activeKind: inDeferred ? selectedKind : null,
      requestedKind: location.view === 'deferred' ? location.deferralKind ?? null : null,
    }),
    [dualDeferralEnabled, deferredSummary.signing.count, inDeferred, selectedKind, location.view, location.deferralKind],
  );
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
    refresh, reads, inDeferred, focusedReminder, deferralRows, reminderOnly, purchaseQueue, syncedPurchases,
    canSavePurchase, setSyncedPurchases, refreshAfterMutation, allDeferrals, deferralOutcomes, productEdits,
    taskPreferences, saveTemporaryOrderItem, finishTemporaryOrderBatch, handleTemporaryBusyChange,
    deferredSummary, slots, dualDeferralEnabled, selectedKind, visibleDeferralKinds,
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
  const updateChatMembers = useEffectEvent((members: typeof chatMembers.current) => {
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
        if (!request.signal.aborted) updateChatMembers(roster.map(member => ({ id: member.userId, name: member.displayName })));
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
