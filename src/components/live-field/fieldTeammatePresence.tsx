import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadFieldPresence, type FieldVenueMark } from '../../lib/field-presence.ts';
import { loadRecentFieldLocationMarks, type FieldLocationMark } from '../../lib/field-marks.ts';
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
const emptyLocationMarks: readonly FieldLocationMark[] = [];
const emptyBoothMarks: readonly FieldBoothMark[] = [];
const emptyUnits: readonly LivePresenceUnit[] = [];
const emptyAvatars: ReadonlyMap<string, string> = new Map();

/**
 * Aggregates live teammate positions for both the active map (Scheme C avatar overlay)
 * and the map-and-route picker (+N avatar stacks per map).
 *
 * Loads authoritative day-wide location marks (`p_after_sequence: null`) alongside hall
 * presence so cross-map booth sightings stay accurate even on first load, after reloading,
 * or after dismissing notice toasts.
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
  const [snapshot, setSnapshot] = useState<{
    key: string;
    hallMarks: FieldVenueMark[];
    locationMarks: FieldLocationMark[];
  }>();
  const [seenMarks, setSeenMarks] = useState<{ key: string; byActor: ReadonlyMap<string, FieldLocationMark> }>();
  const fetchAbort = useRef<AbortController>(undefined);

  // Retain newly arrived location marks even after the viewer dismisses their toast.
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
    fetchAbort.current?.abort();
    const controller = new AbortController();
    fetchAbort.current = controller;
    const scope = { teamId, eventId, userId, eventDay: selectedDay };
    const [hallResult, locationResult] = await Promise.allSettled([
      loadFieldPresence(client, scope, controller.signal),
      loadRecentFieldLocationMarks(client, scope, controller.signal),
    ]);
    if (controller.signal.aborted) return;
    if (hallResult.status !== 'fulfilled' && locationResult.status !== 'fulfilled') return;
    setSnapshot(previous => {
      const sameScope = previous?.key === presenceScopeKey;
      return {
        key: presenceScopeKey,
        hallMarks: hallResult.status === 'fulfilled'
          ? hallResult.value
          : (sameScope ? previous.hallMarks : []),
        locationMarks: locationResult.status === 'fulfilled'
          ? locationResult.value
          : (sameScope ? previous.locationMarks : []),
      };
    });
  }, [accessLost, online, client, teamId, eventId, userId, selectedDay, presenceScopeKey]);

  useEffect(() => {
    if (accessLost || !online) return;
    void refreshHallPresence();
    return () => {
      fetchAbort.current?.abort();
    };
  }, [accessLost, online, refreshHallPresence]);

  const sameScope = snapshot?.key === presenceScopeKey;
  const hallMarks = sameScope ? snapshot.hallMarks : emptyHallMarks;
  const durableLocationMarks = sameScope ? snapshot.locationMarks : emptyLocationMarks;
  const combinedLocationMarks = useMemo(() => {
    const merged = new Map<string, FieldLocationMark>();
    const upsert = (mark: FieldLocationMark) => {
      const current = merged.get(mark.actorId);
      if (!current || Date.parse(mark.createdAt) >= Date.parse(current.createdAt)) merged.set(mark.actorId, mark);
    };
    for (const mark of durableLocationMarks) upsert(mark);
    if (seenMarks?.key === presenceScopeKey) {
      for (const mark of seenMarks.byActor.values()) upsert(mark);
    }
    for (const mark of fieldMarks.queue) upsert(mark);
    return [...merged.values()];
  }, [durableLocationMarks, seenMarks, presenceScopeKey, fieldMarks.queue]);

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
    locationMarks: combinedLocationMarks,
    hallMarks,
    members,
    avatarUrls: emptyAvatars,
  }), [
    userId, selectedDay, activity?.map.id, mapId, activeMapUnits, dayMaps,
    rows, displayedStates, activeBoothMarks, combinedLocationMarks, hallMarks, members,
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
