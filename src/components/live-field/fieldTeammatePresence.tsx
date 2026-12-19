import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadFieldPresence, type FieldVenueMark } from '../../lib/field-presence.ts';
import type { FieldLocationMark } from '../../lib/field-marks.ts';
import type { FieldBoothMark } from '../../lib/field-booth-marks.ts';
import {
  deriveLiveTeammatePresence,
  type LivePresenceUnit,
} from '../../lib/field-live-presence.ts';
import { useMemberAvatarUrls } from '../useMemberAvatars.ts';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldSessionState } from './fieldPageState.tsx';
import type { useDayRosterState } from './boothDirectory.tsx';
import type { useDayRoutes } from './fieldRouteLibrary.tsx';

type PresenceModels = Pick<FieldPagePorts, 'props' | 'updates' | 'markUpdates'> & {
  session: ReturnType<typeof useFieldSessionState>;
  roster: ReturnType<typeof useDayRosterState>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
};

const emptyHallMarks: readonly FieldVenueMark[] = [];
const emptyBoothMarks: readonly FieldBoothMark[] = [];
const emptyUnits: readonly LivePresenceUnit[] = [];
const emptyAvatars: ReadonlyMap<string, string> = new Map();

/**
 * Aggregates live teammate positions for both the active map (Scheme C avatar overlay)
 * and the map-and-route picker (+N avatar stacks per map).
 *
 * Intentionally holds NO 1 s decay timer here: ticking lives inside the leaf
 * `FieldMapTeammateOverlay` so fading markers never re-render `LiveFieldPage` or
 * `FieldMapCanvas` (crucial on 30k-booth Comiket halls).
 */
export function useLiveTeammatePresence(model: PresenceModels) {
  const { client, userId, activity } = model.props;
  const { teamId, eventId, mapId, accessLost, online } = model.session;
  const { rows, displayedStates, selectedDay, fieldMarks } = model.updates;
  const { mapMarks } = model.markUpdates;
  const { members } = model.roster;
  const { dayMaps } = model.dayRoutes;

  const presenceScopeKey = `${teamId}:${eventId}:${userId}:${selectedDay ?? 'undated'}`;
  const [hallState, setHallState] = useState<{ key: string; marks: FieldVenueMark[] }>();
  const [seenMarks, setSeenMarks] = useState<{ key: string; byActor: ReadonlyMap<string, FieldLocationMark> }>();
  const hallAbort = useRef<AbortController>(undefined);

  // Retain the latest location mark per teammate even after the viewer dismisses its toast.
  useEffect(() => {
    if (!fieldMarks.queue.length) return;
    setSeenMarks(previous => {
      const base = previous?.key === presenceScopeKey ? previous.byActor : new Map<string, FieldLocationMark>();
      let next: Map<string, FieldLocationMark> | undefined;
      for (const mark of fieldMarks.queue) {
        const current = (next ?? base).get(mark.actorId);
        if (!current || Date.parse(mark.createdAt) >= Date.parse(current.createdAt)) {
          if (!next) next = new Map(base);
          next.set(mark.actorId, mark);
        }
      }
      return next ? { key: presenceScopeKey, byActor: next } : previous;
    });
  }, [fieldMarks.queue, presenceScopeKey]);

  const refreshHallPresence = useCallback(async () => {
    if (accessLost || !online || !client || !teamId || !eventId || !userId) return;
    hallAbort.current?.abort();
    const controller = new AbortController();
    hallAbort.current = controller;
    try {
      const marks = await loadFieldPresence(client, { teamId, eventId, userId, eventDay: selectedDay }, controller.signal);
      if (!controller.signal.aborted) setHallState({ key: presenceScopeKey, marks });
    } catch {
      // Optional enrichment: never block core field map/todo usage if hall presence fails.
    }
  }, [accessLost, online, client, teamId, eventId, userId, selectedDay, presenceScopeKey]);

  useEffect(() => {
    if (accessLost || !online) return;
    void refreshHallPresence();
    return () => {
      hallAbort.current?.abort();
    };
  }, [accessLost, online, refreshHallPresence]);

  const hallMarks = hallState?.key === presenceScopeKey ? hallState.marks : emptyHallMarks;
  const retainedLocationMarks = useMemo(() => {
    const merged = new Map<string, FieldLocationMark>(seenMarks?.key === presenceScopeKey ? seenMarks.byActor : undefined);
    for (const mark of fieldMarks.queue) {
      const current = merged.get(mark.actorId);
      if (!current || Date.parse(mark.createdAt) >= Date.parse(current.createdAt)) merged.set(mark.actorId, mark);
    }
    return [...merged.values()];
  }, [seenMarks, presenceScopeKey, fieldMarks.queue]);

  const activeMapUnits = activity?.map.units ?? emptyUnits;
  // Guard mid-switch mismatch: `mapMarks` is scoped to `mapId`, so only apply once `activity` catches up.
  const activeBoothMarks = activity?.map.id === mapId ? mapMarks.marks : emptyBoothMarks;

  // Derive sighting list first (without avatars) so we know which teammate IDs need avatar downloads.
  const base = useMemo(() => deriveLiveTeammatePresence({
    currentUserId: userId,
    selectedDay,
    activeMapId: activity?.map.id ?? mapId,
    activeMapUnits,
    dayMaps,
    rows,
    states: displayedStates,
    boothMarks: activeBoothMarks,
    locationMarks: retainedLocationMarks,
    hallMarks,
    members,
    avatarUrls: emptyAvatars,
  }), [
    userId, selectedDay, activity?.map.id, mapId, activeMapUnits, dayMaps,
    rows, displayedStates, activeBoothMarks, retainedLocationMarks, hallMarks, members,
  ]);

  const avatarUrls = useMemberAvatarUrls(client, userId, base.teammateUserIds);

  const derived = useMemo(() => {
    if (!avatarUrls.size) return base;
    const withAvatar = <T extends { userId: string }>(entry: T): T & { avatarUrl?: string } => {
      const url = avatarUrls.get(entry.userId);
      return url ? { ...entry, avatarUrl: url } : entry;
    };
    const byMapId = new Map<string, typeof base.byMapId extends Map<string, infer V> ? V : never>();
    for (const [key, list] of base.byMapId) byMapId.set(key, list.map(withAvatar));
    return {
      activeMapMarkers: base.activeMapMarkers.map(withAvatar),
      byMapId,
      teammateUserIds: base.teammateUserIds,
    };
  }, [base, avatarUrls]);

  return {
    activeMapMarkers: derived.activeMapMarkers,
    byMapId: derived.byMapId,
    refreshHallPresence,
  };
}
