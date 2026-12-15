import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { mapRequestBearer } from '../lib/map-request-auth.ts';
import { isAccessLostError } from '../lib/field-sync-watermarks.ts';

type TaskNotification = {
  id: string;
  sequence: string;
  taskId: string;
  actorName: string;
  kind: 'mention' | 'assignment' | 'progress';
  body: string;
  commentId: string | null;
};

export function useFieldTaskNotifications(
  client: SupabaseClient,
  teamId: string,
  eventId: string,
  userId: string,
  enabled: boolean,
  options?: { onAccessLost?: () => void; polling?: boolean; assignmentEnabled?: boolean },
) {
  const polling = options?.polling !== false;
  const key = `stallrun:task-notice:${teamId}:${eventId}:${userId}`;
  const [queue, setQueue] = useState<TaskNotification[]>([]);
  const [accessLostKey, setAccessLostKey] = useState<string>();
  const onAccessLostRef = useRef(options?.onAccessLost);
  onAccessLostRef.current = options?.onAccessLost;
  const refreshRef = useRef<(() => Promise<void>) | undefined>(undefined);

  useEffect(() => {
    setQueue([]);
    setAccessLostKey(undefined);
    refreshRef.current = undefined;
    if (!enabled) return;
    const lifetime = new AbortController();
    let cursor: string | null = null;
    try { cursor = localStorage.getItem(key); } catch { /* In-memory delivery remains available. */ }
    if (cursor && !/^\d+$/.test(cursor)) cursor = null;
    let reading = false;
    let dirty = false;
    let stopped = false;
    let poll: ReturnType<typeof setInterval> | undefined;
    function stopSync() {
      if (stopped) return;
      stopped = true;
      dirty = false;
      lifetime.abort();
      if (poll !== undefined) {
        clearInterval(poll);
        poll = undefined;
      }
      window.removeEventListener('online', handleWake);
      document.removeEventListener('visibilitychange', handleWake);
      void client.removeChannel(channel);
      if (refreshRef.current === refresh) refreshRef.current = undefined;
    }
    async function refresh() {
      if (stopped || lifetime.signal.aborted || !navigator.onLine || document.hidden) return;
      if (reading) { dirty = true; return; }
      reading = true;
      try {
        do {
          dirty = false;
          const items = await withFieldRequestDeadline(lifetime.signal, async signal => {
            const bearer = await mapRequestBearer(client, userId, signal);
            const { data, error } = await client.rpc('list_field_task_notifications', {
              p_team_id: teamId, p_event_id: eventId, p_after: cursor,
            }).setHeader('Authorization', bearer).abortSignal(signal);
            await mapRequestBearer(client, userId, signal);
            if (error) {
              if (isAccessLostError(error)) {
                throw Object.assign(new Error('当前账号无法读取任务通知。', { cause: error }), {
                  code: error.code ?? '42501',
                  accessLost: true,
                });
              }
              throw new Error('任务通知暂时无法读取。', { cause: error });
            }
            if (!Array.isArray(data)) throw new Error('任务通知暂时无法读取。');
            return (data as TaskNotification[]).filter(item => /^\d+$/.test(item.sequence));
          });
          if (stopped || lifetime.signal.aborted || !items.length) break;
          const unread = items.filter(item => cursor === null || BigInt(item.sequence) > BigInt(cursor));
          if (!unread.length) break;
          cursor = unread[unread.length - 1].sequence;
          setQueue(previous => [...previous, ...unread]);
          if (items.length === 100) dirty = true;
        } while (dirty && !stopped && !lifetime.signal.aborted);
      } catch (cause) {
        if (!stopped && !lifetime.signal.aborted && isAccessLostError(cause)) {
          stopSync();
          setQueue([]);
          setAccessLostKey(key);
          onAccessLostRef.current?.();
          return;
        }
        // Realtime and foreground polling retry transient failures with the original cursor.
      } finally { reading = false; }
    }
    const handleWake = () => { if (!stopped) void refresh(); };
    refreshRef.current = refresh;
    const channel = client.channel(`field-task-notices:${eventId}:${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'field_task_notifications', filter: `event_id=eq.${eventId}` }, handleWake)
      .subscribe(status => { if (status === 'SUBSCRIBED') handleWake(); });
    if (polling) {
      poll = setInterval(handleWake, 7000);
    }
    window.addEventListener('online', handleWake);
    document.addEventListener('visibilitychange', handleWake);
    void refresh();
    return () => {
      stopSync();
    };
  }, [client, teamId, eventId, userId, enabled, key, polling]);

  function dismiss(item: TaskNotification) {
    setQueue(previous => previous.filter(candidate => candidate.id !== item.id));
    try {
      const previous = localStorage.getItem(key);
      if (!previous || !/^\d+$/.test(previous) || BigInt(item.sequence) > BigInt(previous)) localStorage.setItem(key, item.sequence);
    } catch { /* The current view can still dismiss the notification. */ }
  }

  const refresh = useCallback(() => refreshRef.current?.(), []);

  // Progress notices go exclusively to task assignees; direct mentions remain available to all events.
  const visibleQueue = options?.assignmentEnabled === false ? queue.filter(item => item.kind === 'mention') : queue;
  return { queue: visibleQueue, dismiss, accessLost: Boolean(enabled && accessLostKey === key), refresh };
}
