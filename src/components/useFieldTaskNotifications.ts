import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from '../lib/field-operations.ts';
import { mapRequestBearer } from '../lib/map-request-auth.ts';

type TaskNotification = {
  id: string;
  sequence: string;
  taskId: string;
  actorName: string;
  kind: 'mention' | 'assignment' | 'progress';
  body: string;
  commentId: string | null;
};

export function useFieldTaskNotifications(client: SupabaseClient, teamId: string, eventId: string, userId: string, enabled: boolean) {
  const key = `stallrun:task-notice:${teamId}:${eventId}:${userId}`;
  const [queue, setQueue] = useState<TaskNotification[]>([]);

  useEffect(() => {
    setQueue([]);
    if (!enabled) return;
    const lifetime = new AbortController();
    let cursor: string | null = null;
    try { cursor = localStorage.getItem(key); } catch { /* In-memory delivery remains available. */ }
    if (cursor && !/^\d+$/.test(cursor)) cursor = null;
    let reading = false;
    let dirty = false;
    async function refresh() {
      if (lifetime.signal.aborted || !navigator.onLine || document.hidden) return;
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
            if (error || !Array.isArray(data)) throw new Error('任务通知暂时无法读取。');
            return (data as TaskNotification[]).filter(item => /^\d+$/.test(item.sequence));
          });
          if (lifetime.signal.aborted || !items.length) break;
          const unread = items.filter(item => cursor === null || BigInt(item.sequence) > BigInt(cursor));
          if (!unread.length) break;
          cursor = unread[unread.length - 1].sequence;
          setQueue(previous => [...previous, ...unread]);
          if (items.length === 100) dirty = true;
        } while (dirty && !lifetime.signal.aborted);
      } catch {
        // Realtime and foreground polling retry transient failures with the original cursor.
      } finally { reading = false; }
    }
    const channel = client.channel(`field-task-notices:${eventId}:${userId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'field_task_notifications', filter: `event_id=eq.${eventId}` }, () => void refresh())
      .subscribe(status => { if (status === 'SUBSCRIBED') void refresh(); });
    const poll = setInterval(() => void refresh(), 7000);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    void refresh();
    return () => {
      lifetime.abort();
      clearInterval(poll);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
      void client.removeChannel(channel);
    };
  }, [client, teamId, eventId, userId, enabled, key]);

  function dismiss(item: TaskNotification) {
    setQueue(previous => previous.filter(candidate => candidate.id !== item.id));
    try {
      const previous = localStorage.getItem(key);
      if (!previous || !/^\d+$/.test(previous) || BigInt(item.sequence) > BigInt(previous)) localStorage.setItem(key, item.sequence);
    } catch { /* The current view can still dismiss the notification. */ }
  }

  return { queue, dismiss };
}
