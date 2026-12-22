import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getLocale } from '../../i18n/index.ts';
import { getWorkspaceTranslator } from '../../i18n/workspace.ts';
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
  const [notesLoading, setNotesLoading] = useState(false);
  const [notesError, setNotesError] = useState('');
  const [localReload, setLocalReload] = useState(0);

  const priorOwnerRef = useRef<string>('');
  const priorReloadRef = useRef<string>('');
  const loadedIdsRef = useRef<Set<string>>(new Set());
  const mutatedInGenRef = useRef<Set<string>>(new Set());
  const notesRef = useRef(notesByEventId);
  notesRef.current = notesByEventId;
  const openControllerRef = useRef<AbortController | null>(null);
  const openingEventIdRef = useRef<string | null>(null);
  const lastFailedOpenRef = useRef<ActiveNoteTarget | null>(null);

  const idsKey = useMemo(() => {
    const unique = [...new Set(eventIds.filter(Boolean).map(id => id.toLowerCase()))].sort();
    return unique.join(',');
  }, [eventIds]);

  const cancelPendingOpen = useCallback(() => {
    openControllerRef.current?.abort();
    openControllerRef.current = null;
    openingEventIdRef.current = null;
  }, []);

  useEffect(() => {
    const owner = userId ?? '';
    const reloadKey = `${reloadToken}:${localReload}`;
    if (priorOwnerRef.current !== owner) {
      priorOwnerRef.current = owner;
      priorReloadRef.current = reloadKey;
      cancelPendingOpen();
      loadedIdsRef.current = new Set();
      mutatedInGenRef.current = new Set();
      lastFailedOpenRef.current = null;
      setNotesByEventId({});
      setNoteTarget(null);
      setNotesError('');
    } else if (priorReloadRef.current !== reloadKey) {
      priorReloadRef.current = reloadKey;
      loadedIdsRef.current = new Set();
      mutatedInGenRef.current = new Set();
    }
    if (!client || !userId || !idsKey) {
      setNotesByEventId({});
      setNotesLoading(false);
      return;
    }
    const controller = new AbortController();
    const list = idsKey.split(',');
    setNotesLoading(true);
    void loadMyPersonalEventNotes(client, userId, list, controller.signal)
      .then(loaded => {
        if (controller.signal.aborted) return;
        for (const id of list) loadedIdsRef.current.add(id);
        setNotesByEventId(prev => {
          if (mutatedInGenRef.current.size === 0) return loaded;
          const next: Record<string, PersonalEventNote> = { ...loaded };
          for (const mutatedKey of mutatedInGenRef.current) {
            if (mutatedKey in prev) next[mutatedKey] = prev[mutatedKey];
            else delete next[mutatedKey];
          }
          return next;
        });
        setNotesError('');
      })
      .catch(() => {
        // Defer error surfacing until the user opens a note so optional notes never disrupt browsing.
      })
      .finally(() => {
        if (!controller.signal.aborted && !openControllerRef.current) setNotesLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [client, userId, idsKey, reloadToken, localReload, cancelPendingOpen]);

  useEffect(() => () => { cancelPendingOpen(); }, [cancelPendingOpen]);

  const openNote = useCallback((event: PersonalEventNoteSheetEvent, initialMode: 'preview' | 'edit' = 'preview') => {
    const key = event.id.toLowerCase();
    setNotesError('');
    lastFailedOpenRef.current = null;
    if (!client || !userId || loadedIdsRef.current.has(key)) {
      cancelPendingOpen();
      setNoteTarget({ event, initialMode });
      return;
    }
    if (openingEventIdRef.current === key) return;
    cancelPendingOpen();
    const controller = new AbortController();
    openControllerRef.current = controller;
    openingEventIdRef.current = key;
    const hadLocalNote = Boolean(notesRef.current[key] ?? notesRef.current[event.id]);
    setNotesLoading(true);
    void loadMyPersonalEventNotes(client, userId, [key], controller.signal)
      .then(loaded => {
        if (controller.signal.aborted) return;
        loadedIdsRef.current.add(key);
        const fetched = loaded[key] ?? null;
        setNotesByEventId(prev => {
          if (fetched) return { ...prev, [fetched.eventId]: fetched };
          if (!(key in prev)) return prev;
          const next = { ...prev };
          delete next[key];
          return next;
        });
        const resolvedMode: 'preview' | 'edit' = fetched && !hadLocalNote && initialMode === 'edit' ? 'preview' : initialMode;
        setNoteTarget({ event, initialMode: resolvedMode });
      })
      .catch(cause => {
        if (controller.signal.aborted) return;
        lastFailedOpenRef.current = { event, initialMode };
        setNotesError(cause instanceof Error ? cause.message : getWorkspaceTranslator(getLocale())('personalNotesLoadErr'));
      })
      .finally(() => {
        if (openControllerRef.current === controller) {
          openControllerRef.current = null;
          openingEventIdRef.current = null;
          setNotesLoading(false);
        }
      });
  }, [client, userId, cancelPendingOpen]);

  const retryOpenNote = useCallback(() => {
    const target = lastFailedOpenRef.current;
    if (target) {
      openNote(target.event, target.initialMode);
      return;
    }
    setNotesError('');
    setLocalReload(n => n + 1);
  }, [openNote]);

  const closeNote = useCallback(() => {
    cancelPendingOpen();
    setNoteTarget(null);
  }, [cancelPendingOpen]);

  const clearNotesError = useCallback(() => {
    lastFailedOpenRef.current = null;
    setNotesError('');
  }, []);

  const handleNoteSaved = useCallback((eventId: string, result: SavePersonalEventNoteResult) => {
    const key = eventId.toLowerCase();
    loadedIdsRef.current.add(key);
    mutatedInGenRef.current.add(key);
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
    notesLoading,
    notesError,
    openNote,
    retryOpenNote,
    clearNotesError,
    closeNote,
    handleNoteSaved,
  };
}
