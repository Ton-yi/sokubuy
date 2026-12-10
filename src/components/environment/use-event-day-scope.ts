import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sameEventDates } from '../../lib/event-calendar.ts';
import { EventDayAccessDenied, loadMyEventDayScope } from '../../lib/event-day-access.ts';

export type EventDayScopeRead = { key: string; value?: Awaited<ReturnType<typeof loadMyEventDayScope>> };

/** Polls which activity days the signed-in account may open (every 15s, on focus and when back online). */
export function useEventDayScope({ client, userId, teamId, eventId, loading }: {
  client: SupabaseClient | null | undefined;
  userId: string | undefined;
  teamId: string | undefined;
  eventId: string | undefined;
  loading: boolean;
}) {
  const scopeKey = userId && eventId ? `${userId}:${eventId}` : undefined;
  const [scopeRead, setScopeRead] = useState<EventDayScopeRead>();
  const [scopeRetry, setScopeRetry] = useState(0);
  const dayScope = scopeRead?.key === scopeKey ? scopeRead?.value : undefined;
  const refreshDayScope = useCallback(() => setScopeRetry(value => value + 1), []);

  useEffect(() => {
    if (!client || !scopeKey || !teamId || !eventId || !userId || loading) return;
    const request = new AbortController();
    let reading = false;
    const read = async () => {
      if (reading || request.signal.aborted) return;
      reading = true;
      try {
        const value = await loadMyEventDayScope(client, userId, teamId, eventId, request.signal);
        if (!request.signal.aborted) setScopeRead(previous => previous?.key === scopeKey && previous.value?.full === value.full &&
          sameEventDates(previous.value.days, value.days) && sameEventDates(previous.value.visibleDays, value.visibleDays)
          ? previous : { key: scopeKey, value });
      } catch (cause) {
        if (!request.signal.aborted) setScopeRead(previous => previous?.key === scopeKey && previous.value && !(cause instanceof EventDayAccessDenied)
          ? previous : { key: scopeKey });
      } finally { reading = false; }
    };
    const onVisible = () => { if (!document.hidden) void read(); };
    void read();
    const timer = window.setInterval(onVisible, 15_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      request.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
    };
  }, [client, scopeKey, teamId, eventId, userId, loading, scopeRetry]);

  return { scopeKey, scopeRead, setScopeRead, dayScope, refreshDayScope };
}
