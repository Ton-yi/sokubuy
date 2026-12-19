import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';
import { createFieldRefresh } from './field-refresh.ts';
import { operationId } from './id.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { isAccessLostError } from './field-sync-watermarks.ts';

export type FieldMarkTarget = {
  mapId: string;
  hallId: string;
  hallName: string;
  boothId: string | null;
  boothNumber: string | null;
};

export type FieldLocationMark = FieldMarkTarget & {
  id: string;
  sequence: string;
  eventDay: string | null;
  actorId: string;
  actorName: string;
  roomId: string | null;
  messageId: string | null;
  messageSequence: string | null;
  createdAt: string;
};

type Scope = { teamId: string; eventId: string; userId: string; eventDay: string | null };
type Attempt = { id: string; mapId: string; boothId: string | null };
type Connection = {
  key: string;
  signal: AbortSignal;
  refresh: () => Promise<void>;
  attempts: Map<string, Attempt>;
  observe: (id: string) => void;
  writing: boolean;
};

const sequencePattern = /^[1-9]\d*$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const pageSize = 100;
const clockGraceMs = 15_000;
const emptyQueue: readonly FieldLocationMark[] = [];

class FieldMarkRejected extends Error {
  readonly accessLost: boolean;
  readonly code?: string;
  constructor(message: string, accessLost = false, code?: string) {
    super(message);
    this.accessLost = accessLost;
    this.code = code;
  }
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && uuidPattern.test(value);
}

export function parseFieldMarkTarget(value: unknown): FieldMarkTarget | undefined {
  if (!value || typeof value !== 'object') return;
  const { mapId, hallId, hallName, boothId, boothNumber } = value as Partial<FieldMarkTarget>;
  if (!isId(mapId) || !isId(hallId) || typeof hallName !== 'string') return;
  if ((boothId === null && boothNumber === null) || (isId(boothId) && typeof boothNumber === 'string')) {
    return { mapId, hallId, hallName, boothId, boothNumber };
  }
}

export function fieldMarkLabel(target: FieldMarkTarget) {
  return target.boothNumber === null ? `展厅 ${target.hallName}` : `摊位 ${target.boothNumber}`;
}

function markFrom(value: unknown): FieldLocationMark {
  const mark = value as Partial<FieldLocationMark> | null;
  const target = parseFieldMarkTarget(value);
  if (!mark || !target || !isId(mark.id) || typeof mark.sequence !== 'string' || !sequencePattern.test(mark.sequence)
    || (mark.eventDay !== null && typeof mark.eventDay !== 'string')
    || !isId(mark.actorId) || typeof mark.actorName !== 'string'
    || !((mark.roomId === null && mark.messageId === null && mark.messageSequence === null)
      || (isId(mark.roomId) && isId(mark.messageId)
        && typeof mark.messageSequence === 'string' && sequencePattern.test(mark.messageSequence)))
    || typeof mark.createdAt !== 'string' || !Number.isFinite(Date.parse(mark.createdAt))) {
    throw new Error('暂时无法核对展厅和摊位标记。');
  }
  return mark as FieldLocationMark;
}

async function requestMarks(client: SupabaseClient, scope: Scope, lifetime: AbortSignal, after: string | null, attempt?: Attempt) {
  return withFieldRequestDeadline(lifetime, async signal => {
    const bearer = await mapRequestBearer(client, scope.userId, signal);
    const args = { p_team_id: scope.teamId, p_event_id: scope.eventId, p_expected_user_id: scope.userId };
    const request = attempt ? client.rpc('mark_field_location', {
      ...args, p_operation_id: attempt.id, p_map_id: attempt.mapId, p_booth_id: attempt.boothId,
    }) : client.rpc('list_field_location_marks', { ...args, p_event_day: scope.eventDay, p_after_sequence: after });
    const { data, error } = await request.setHeader('Authorization', bearer).abortSignal(signal);
    await mapRequestBearer(client, scope.userId, signal);
    if (error?.code === '42501') throw new FieldMarkRejected('当前账号无法操作这一天的标记。', !attempt, !attempt ? '42501' : undefined);
    if (error?.code === '22023') throw new FieldMarkRejected('所选展厅或摊位已变化，请重新选择。');
    if (error?.code === '23505') throw new FieldMarkRejected('标记已发生变化，请重试。');
    if (error) throw new Error(attempt ? '暂时无法确认标记，请重试。' : '暂时无法读取展厅和摊位标记。');
    if (attempt) {
      const mark = markFrom(data);
      if (mark.actorId !== scope.userId || mark.eventDay !== scope.eventDay || mark.mapId !== attempt.mapId
        || (mark.boothId === null) !== (attempt.boothId === null) || mark.messageId !== null) {
        throw new Error('暂时无法核对标记结果。');
      }
      return [mark];
    }
    if (!Array.isArray(data)) throw new Error('暂时无法读取展厅和摊位标记。');
    let last = after === null ? 0n : BigInt(after);
    return data.map(value => {
      const mark = markFrom(value);
      const sequence = BigInt(mark.sequence);
      if (sequence <= last || mark.eventDay !== scope.eventDay) throw new Error('暂时无法核对活动标记。');
      last = sequence;
      return mark;
    });
  });
}

/**
 * Fetches the authoritative latest location marks (up to 100) across all maps of
 * the selected event day, independent of the unread-notice dismissal cursor.
 */
export function loadRecentFieldLocationMarks(
  client: SupabaseClient,
  scope: Scope,
  signal: AbortSignal,
): Promise<FieldLocationMark[]> {
  return requestMarks(client, scope, signal, null);
}

function savedCursor(key: string) {
  try {
    const value = localStorage.getItem(key);
    return value === '0' || (value && sequencePattern.test(value)) ? value : null;
  } catch { return null; }
}

function saveCursor(key: string, sequence: string) {
  try {
    const saved = savedCursor(key);
    if (saved === null || BigInt(sequence) > BigInt(saved)) localStorage.setItem(key, sequence);
  } catch { /* This view still tracks delivery while open. */ }
}

export function useFieldMarks(
  client: SupabaseClient,
  { teamId, eventId, userId, eventDay }: Scope,
  enabled: boolean,
  options?: { onAccessLost?: () => void; polling?: boolean },
) {
  const polling = options?.polling !== false;
  const key = `stallrun:field-location-notice:${teamId}:${eventId}:${userId}:${eventDay ?? 'undated'}`;
  const [feed, setFeed] = useState<{ key: string; queue: FieldLocationMark[] }>();
  const [write, setWrite] = useState<{ key: string; busy?: boolean; error?: string }>();
  const [accessLostKey, setAccessLostKey] = useState<string>();
  const onAccessLostRef = useRef(options?.onAccessLost);
  onAccessLostRef.current = options?.onAccessLost;
  const connection = useRef<Connection>(undefined);
  const queue = enabled && feed?.key === key ? feed.queue : emptyQueue;

  useEffect(() => {
    setFeed(undefined);
    setWrite(undefined);
    setAccessLostKey(undefined);
    if (!enabled) return;
    const lifetime = new AbortController();
    const scope = { teamId, eventId, userId, eventDay };
    const openedAt = Date.now() - clockGraceMs;
    const arrivals = new Set<string>();
    let cursor = savedCursor(key);
    let stopped = false;
    let poll: number | undefined;
    const observe = (id: string) => { if (cursor === null) arrivals.add(id); };
    function stopSync() {
      if (stopped) return;
      stopped = true;
      lifetime.abort();
      reads.stop();
      connection.current = undefined;
      if (poll !== undefined) {
        window.clearInterval(poll);
        poll = undefined;
      }
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
      subscription.unsubscribe();
      void client.removeChannel(channel);
    }
    const reads = createFieldRefresh(async signal => {
      if (stopped || !navigator.onLine || document.hidden) return;
      try {
        while (!signal.aborted && !stopped) {
          const marks = await requestMarks(client, scope, signal, cursor);
          if (signal.aborted || stopped) break;
          let unread = marks;
          if (cursor === null) {
            // A first visit starts at recent marks. Persist the boundary so arriving marks survive reloads.
            const first = marks.findIndex(item => arrivals.has(item.id) || Date.parse(item.createdAt) >= openedAt);
            const skipped = first < 0 ? marks.length : first;
            cursor = marks[skipped - 1]?.sequence ?? (marks[0] ? String(BigInt(marks[0].sequence) - 1n) : '0');
            saveCursor(key, cursor);
            unread = marks.slice(skipped);
            arrivals.clear();
          }
          if (unread.length) {
            cursor = unread[unread.length - 1].sequence;
            setFeed(previous => ({ key, queue: [...(previous?.key === key ? previous.queue : []), ...unread] }));
          }
          if (marks.length < pageSize) break;
        }
      } catch (cause) {
        if (!signal.aborted && !stopped) {
          const lost = cause instanceof FieldMarkRejected ? cause.accessLost : isAccessLostError(cause);
          if (lost) {
            stopSync();
            setFeed(undefined);
            setWrite(undefined);
            setAccessLostKey(key);
            onAccessLostRef.current?.();
            return;
          }
          if (cause instanceof FieldMarkRejected) {
            setFeed(undefined);
            cursor = savedCursor(key);
          }
        }
      }
    });
    connection.current = { key, signal: lifetime.signal, attempts: new Map(), refresh: reads.refresh, observe, writing: false };
    const refresh = () => { if (!stopped && !lifetime.signal.aborted) void reads.refresh(); };
    const channel = client.channel(`field-location-notices:${eventId}:${operationId()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'field_location_marks', filter: `event_id=eq.${eventId}` }, payload => {
        if (isId(payload.new.id)) observe(payload.new.id);
        refresh();
      })
      .subscribe(status => { if (status === 'SUBSCRIBED') refresh(); });
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      if (event === 'INITIAL_SESSION' && !session) return;
      const switched = event === 'SIGNED_OUT'
        || Boolean(session && (session.user.id !== userId || session.user.is_anonymous === true));
      if (!switched) return;
      stopSync();
      setFeed(undefined);
      setWrite(undefined);
    });
    if (polling) {
      poll = window.setInterval(refresh, 7_000);
    }
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      stopSync();
    };
  }, [client, enabled, eventDay, eventId, key, teamId, userId, polling]);

  async function mark(mapId: string, boothId: string | null = null): Promise<FieldLocationMark | undefined> {
    const current = connection.current;
    if (!enabled || !current || current.key !== key || current.signal.aborted || current.writing) return;
    if (!navigator.onLine) {
      setWrite({ key, error: '联网后即可标记展厅或摊位。' });
      return;
    }
    const target = `${mapId}:${boothId ?? ''}`;
    const attempt = current.attempts.get(target) ?? { id: operationId(), mapId, boothId };
    current.attempts.set(target, attempt);
    current.writing = true;
    setWrite({ key, busy: true });
    try {
      const [result] = await requestMarks(client, { teamId, eventId, userId, eventDay }, current.signal, null, attempt);
      if (current.signal.aborted) return;
      current.observe(result.id);
      current.attempts.delete(target);
      setWrite(undefined);
      return result;
    } catch (cause) {
      if (cause instanceof FieldMarkRejected) current.attempts.delete(target);
      if (!current.signal.aborted) setWrite({ key, error: cause instanceof Error ? cause.message : '暂时无法确认标记，请重试。' });
    } finally {
      current.writing = false;
      if (!current.signal.aborted) void current.refresh();
    }
  }

  function dismiss(item: FieldLocationMark) {
    if (queue[0]?.id !== item.id) return;
    setFeed(previous => previous?.key === key ? { key, queue: previous.queue.filter(mark => mark.id !== item.id) } : previous);
    saveCursor(key, item.sequence);
  }

  const refresh = useCallback(() => {
    const current = connection.current;
    if (current?.key === key && !current.signal.aborted) return current.refresh();
  }, [key]);

  return { queue, mark, dismiss, refresh,
    accessLost: Boolean(enabled && accessLostKey === key),
    busy: Boolean(enabled && write?.key === key && write.busy), error: enabled && write?.key === key ? write.error : undefined };
}
