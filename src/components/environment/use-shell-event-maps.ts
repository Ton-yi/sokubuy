import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadEventMaps, type EventMapRow } from '../../lib/event-maps.ts';

/** Lightweight event map list behind the sidebar "进入现场" primary CTA. */
export function useShellEventMaps({ client, userId, teamId, eventId, managementOnly, loading, readError, reload, appliedRevision }: {
  client: SupabaseClient | null | undefined;
  userId: string | undefined;
  teamId: string | undefined;
  eventId: string | undefined;
  managementOnly: boolean;
  loading: boolean;
  readError: string;
  reload: number;
  appliedRevision: number | undefined;
}) {
  const [shellMaps, setShellMaps] = useState<{ key: string; status: 'loading' | 'ready' | 'error'; rows: EventMapRow[] } | null>(null);
  const shellMapsKey = client && userId && teamId && eventId && !managementOnly
    ? `${userId}:${teamId}:${eventId}`
    : undefined;

  useEffect(() => {
    if (!client || !shellMapsKey || !teamId || !eventId || loading || readError) return;
    const controller = new AbortController();
    setShellMaps(previous =>
      previous?.key === shellMapsKey && previous.status === 'ready'
        ? previous
        : { key: shellMapsKey, status: 'loading', rows: [] },
    );
    void loadEventMaps(client, teamId, eventId, controller.signal, false, { includeOrder: true })
      .then(rows => {
        if (!controller.signal.aborted) {
          setShellMaps({ key: shellMapsKey, status: 'ready', rows });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setShellMaps({ key: shellMapsKey, status: 'error', rows: [] });
        }
      });
    return () => controller.abort();
  }, [client, shellMapsKey, teamId, eventId, loading, readError, reload, appliedRevision]);

  return shellMapsKey && shellMaps?.key === shellMapsKey ? shellMaps : null;
}
