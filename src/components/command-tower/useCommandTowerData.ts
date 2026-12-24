import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCloudDemandTasks, type CloudDemandTask } from '../../lib/cloud-demand.ts';
import {
  aggregateCommandTowerSnapshot,
  formatTokyoClock,
  type CommandTowerBroadcastTarget,
  type CommandTowerSnapshot,
} from '../../lib/command-tower-model.ts';
import { loadEventDayRoster } from '../../lib/event-day-access.ts';
import type { EventMapRow } from '../../lib/event-maps.ts';
import {
  loadFieldChatRooms,
  sendFieldChatMessage,
  type FieldChatRoom,
} from '../../lib/field-chat.ts';
import {
  requestSnapshot as loadFieldDeferralsSnapshot,
  type FieldDeferral,
} from '../../lib/field-deferrals.ts';
import {
  loadRecentFieldLocationMarks,
  type FieldLocationMark,
} from '../../lib/field-marks.ts';
import {
  loadFieldOperations,
  withFieldRequestDeadline,
  type FieldTaskState,
} from '../../lib/field-operations.ts';
import { operationId } from '../../lib/id.ts';
import type { EventMember } from '../../lib/member-operations.ts';

export interface SentBroadcastEntry {
  id: string;
  targetId: string;
  targetLabel: string;
  roomLabel: string;
  body: string;
  clockLabel: string;
}

export interface UseCommandTowerDataInput {
  client: SupabaseClient;
  userId: string;
  teamId: string;
  eventId: string;
  selectedDay: string | null;
  maps: readonly EventMapRow[];
  enabled?: boolean;
}

export interface UseCommandTowerDataResult {
  snapshot: CommandTowerSnapshot;
  loading: boolean;
  refreshing: boolean;
  error: string;
  lastUpdatedClock: string | null;
  sentFeed: readonly SentBroadcastEntry[];
  sendingBroadcast: boolean;
  broadcastError: string;
  refresh: () => void;
  sendBroadcast: (target: CommandTowerBroadcastTarget, body: string) => Promise<boolean>;
}

interface LoadedData {
  tasks: CloudDemandTask[];
  taskStates: Map<string, FieldTaskState>;
  deferrals: FieldDeferral[];
  locationMarks: FieldLocationMark[];
  members: EventMember[];
  chatRooms: FieldChatRoom[];
  loadedAtMs: number;
}

const EMPTY_LOADED: LoadedData = {
  tasks: [],
  taskStates: new Map(),
  deferrals: [],
  locationMarks: [],
  members: [],
  chatRooms: [],
  loadedAtMs: 0,
};

export function useCommandTowerData({
  client,
  userId,
  teamId,
  eventId,
  selectedDay,
  maps,
  enabled = true,
}: UseCommandTowerDataInput): UseCommandTowerDataResult {
  const [loaded, setLoaded] = useState<LoadedData>(EMPTY_LOADED);
  const [loading, setLoading] = useState(enabled);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [clockNowMs, setClockNowMs] = useState(() => Date.now());
  const [sentFeed, setSentFeed] = useState<SentBroadcastEntry[]>([]);
  const [sendingBroadcast, setSendingBroadcast] = useState(false);
  const [broadcastError, setBroadcastError] = useState('');
  const hasLoadedOnceRef = useRef(false);
  const loadedRef = useRef<LoadedData>(EMPTY_LOADED);
  const pendingSendAttemptRef = useRef<{ key: string; opId: string } | null>(null);

  useEffect(() => {
    hasLoadedOnceRef.current = false;
    loadedRef.current = EMPTY_LOADED;
    pendingSendAttemptRef.current = null;
    setLoaded(EMPTY_LOADED);
    setSentFeed([]);
    setBroadcastError('');
    setError('');
  }, [userId, teamId, eventId, selectedDay]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    if (hasLoadedOnceRef.current) setRefreshing(true);
    else setLoading(true);
    setError('');

    async function loadAll() {
      const [tasksRes, opsRes, deferralsRes, marksRes, membersRes, roomsRes] = await Promise.allSettled([
        withFieldRequestDeadline(signal, s => loadCloudDemandTasks(client, teamId, eventId, s, userId)),
        withFieldRequestDeadline(signal, s => loadFieldOperations(client, teamId, eventId, s, userId)),
        withFieldRequestDeadline(signal, s => loadFieldDeferralsSnapshot(client, { teamId, eventId, userId }, s)),
        loadRecentFieldLocationMarks(client, { teamId, eventId, userId, eventDay: selectedDay }, signal),
        withFieldRequestDeadline(signal, s => loadEventDayRoster(client, userId, teamId, eventId, selectedDay, s)),
        withFieldRequestDeadline(signal, s => loadFieldChatRooms(client, { teamId, eventId, userId }, selectedDay, s)),
      ]);
      if (signal.aborted) return;

      const prev = loadedRef.current;
      const tasksFailed = tasksRes.status === 'rejected';
      const opsFailed = opsRes.status === 'rejected';
      const deferralsFailed = deferralsRes.status === 'rejected';
      const coreFailed = tasksFailed || opsFailed || deferralsFailed;
      const anyFailed = coreFailed || marksRes.status === 'rejected' || membersRes.status === 'rejected' || roomsRes.status === 'rejected';

      const nextLoaded: LoadedData = {
        tasks: tasksRes.status === 'fulfilled' ? tasksRes.value : prev.tasks,
        taskStates: opsRes.status === 'fulfilled'
          ? new Map<string, FieldTaskState>(opsRes.value.tasks.map(item => [item.taskId, item]))
          : prev.taskStates,
        deferrals: deferralsRes.status === 'fulfilled' ? deferralsRes.value.rows : prev.deferrals,
        locationMarks: marksRes.status === 'fulfilled' ? marksRes.value : prev.locationMarks,
        members: membersRes.status === 'fulfilled' ? membersRes.value : prev.members,
        chatRooms: roomsRes.status === 'fulfilled' ? roomsRes.value.rooms : prev.chatRooms,
        loadedAtMs: anyFailed ? prev.loadedAtMs : Date.now(),
      };

      if (anyFailed) {
        const firstReason = [tasksRes, opsRes, deferralsRes, marksRes, membersRes, roomsRes]
          .find((r): r is PromiseRejectedResult => r.status === 'rejected')?.reason;
        const msg = firstReason instanceof Error ? firstReason.message : '';
        setError(msg || 'Some live event data could not be refreshed.');
      } else {
        setError('');
      }

      const now = Date.now();
      if (!coreFailed || hasLoadedOnceRef.current) {
        if (!anyFailed) hasLoadedOnceRef.current = true;
        loadedRef.current = nextLoaded;
        setLoaded(nextLoaded);
      }
      setClockNowMs(now);
      setLoading(false);
      setRefreshing(false);
    }

    void loadAll().catch(cause => {
      if (signal.aborted) return;
      setError(cause instanceof Error ? cause.message : 'Failed to load live event overview.');
      setLoading(false);
      setRefreshing(false);
    });

    // Periodic lightweight refresh every 30s while visible
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        setClockNowMs(Date.now());
        setReloadTick(n => n + 1);
      }
    }, 30_000);

    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [client, userId, teamId, eventId, selectedDay, enabled, reloadTick]);

  // Keep relative sighting freshness ticking smoothly every 10s
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') setClockNowMs(Date.now());
    }, 10_000);
    return () => window.clearInterval(id);
  }, [enabled]);

  const snapshot = useMemo(() => aggregateCommandTowerSnapshot({
    currentUserId: userId,
    selectedDay,
    nowMs: clockNowMs,
    tasks: loaded.tasks,
    taskStates: loaded.taskStates,
    maps,
    deferrals: loaded.deferrals,
    locationMarks: loaded.locationMarks,
    members: loaded.members,
    chatRooms: loaded.chatRooms,
  }), [userId, selectedDay, clockNowMs, loaded, maps]);

  const refresh = useCallback(() => {
    setReloadTick(n => n + 1);
  }, []);

  const sendBroadcast = useCallback(async (target: CommandTowerBroadcastTarget, rawBody: string): Promise<boolean> => {
    const body = rawBody.trim();
    if (!body || !target.roomId || sendingBroadcast) return false;
    setSendingBroadcast(true);
    setBroadcastError('');
    const attemptKey = JSON.stringify([target.roomId, target.mentionHallIds, body]);
    const opId = pendingSendAttemptRef.current?.key === attemptKey
      ? pendingSendAttemptRef.current.opId
      : operationId();
    pendingSendAttemptRef.current = { key: attemptKey, opId };
    const controller = new AbortController();
    try {
      const sent = await withFieldRequestDeadline(controller.signal, signal => sendFieldChatMessage(client, {
        teamId,
        eventId,
        userId,
        roomId: target.roomId!,
        operationId: opId,
        body,
        mentionHallIds: target.mentionHallIds.length > 0 ? target.mentionHallIds : undefined,
        kind: 'message',
      }, signal));
      pendingSendAttemptRef.current = null;
      const ts = Date.parse(sent.createdAt);
      const entry: SentBroadcastEntry = {
        id: sent.id,
        targetId: target.targetId,
        targetLabel: target.label,
        roomLabel: target.roomLabel ?? target.label,
        body: sent.body,
        clockLabel: formatTokyoClock(Number.isFinite(ts) ? ts : Date.now()),
      };
      setSentFeed(prev => [entry, ...prev].slice(0, 6));
      return true;
    } catch (cause) {
      setBroadcastError(cause instanceof Error ? cause.message : 'Broadcast send failed.');
      return false;
    } finally {
      setSendingBroadcast(false);
    }
  }, [client, teamId, eventId, userId, sendingBroadcast]);

  const lastUpdatedClock = loaded.loadedAtMs > 0 ? formatTokyoClock(loaded.loadedAtMs) : null;

  return {
    snapshot,
    loading,
    refreshing,
    error,
    lastUpdatedClock,
    sentFeed,
    sendingBroadcast,
    broadcastError,
    refresh,
    sendBroadcast,
  };
}
