import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  loadMyPersonalEventNotes,
  type PersonalEventNote,
  type SavePersonalEventNoteResult,
} from '../../lib/personal-event-notes.ts';
import type { PersonalEventNoteSheetEvent } from './PersonalEventNoteSheet.tsx';

export interface ActiveNoteTarget {
  event: PersonalEventNoteSheetEvent;
  initialMode: 'preview' | 'edit';
}

export function usePersonalNotesState({
  client,
  userId,
  eventIds,
  reloadToken = 0,
}: {
  client: SupabaseClient | null | undefined;
  userId: string | null | undefined;
  eventIds: readonly string[];
  reloadToken?: number;
}) {
  const [notesByEventId, setNotesByEventId] = useState<Record<string, PersonalEventNote>>({});
  const [noteTarget, setNoteTarget] = useState<ActiveNoteTarget | null>(null);
  const priorOwnerRef = useRef<string>('');

  const idsKey = useMemo(() => {
    const unique = [...new Set(eventIds.filter(Boolean).map(id => id.toLowerCase()))].sort();
    return unique.join(',');
  }, [eventIds]);

  useEffect(() => {
    const owner = userId ?? '';
    if (priorOwnerRef.current !== owner) {
      priorOwnerRef.current = owner;
      setNotesByEventId({});
      setNoteTarget(null);
    }
    if (!client || !userId || !idsKey) {
      setNotesByEventId({});
      return;
    }
    const controller = new AbortController();
    const list = idsKey.split(',');
    void loadMyPersonalEventNotes(client, userId, list, controller.signal)
      .then(loaded => {
        if (!controller.signal.aborted) setNotesByEventId(loaded);
      })
      .catch(() => {
        // Notes are an optional personal enhancement; keep previous state on transient failure.
      });
    return () => {
      controller.abort();
    };
  }, [client, userId, idsKey, reloadToken]);

  const openNote = useCallback((event: PersonalEventNoteSheetEvent, initialMode: 'preview' | 'edit' = 'preview') => {
    setNoteTarget({ event, initialMode });
  }, []);

  const closeNote = useCallback(() => {
    setNoteTarget(null);
  }, []);

  const handleNoteSaved = useCallback((eventId: string, result: SavePersonalEventNoteResult) => {
    const key = eventId.toLowerCase();
    setNotesByEventId(prev => {
      if (!result.note) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [result.note.eventId]: result.note };
    });
  }, []);

  return {
    notesByEventId,
    noteTarget,
    openNote,
    closeNote,
    handleNoteSaved,
  };
}
