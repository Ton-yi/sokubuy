import { useEffect, useRef, useState } from 'react';
import { firstLiveRouteIndex } from '../../lib/field-route-live.ts';
import { saveLastFieldLocation } from '../../lib/field-offline-read-cache.ts';
import type { FieldPagePorts } from './fieldPageShared.tsx';
import type { useFieldMapChatState, useFieldSessionState } from './fieldPageState.tsx';
import type { useDayRoutes, useRouteLibraryActions } from './fieldRouteLibrary.tsx';
import type { useRouteNavigation } from './fieldRouteNavigation.tsx';

type FieldResumeModels = Pick<FieldPagePorts, 'props' | 'updates' | 'routeUpdates'> & {
  session: ReturnType<typeof useFieldSessionState>;
  mapChat: ReturnType<typeof useFieldMapChatState>;
  dayRoutes: ReturnType<typeof useDayRoutes>;
  routeLibrary: ReturnType<typeof useRouteLibraryActions>;
};

export function useInitialLiveRoute(
  model: Pick<FieldResumeModels, 'props' | 'session' | 'mapChat' | 'dayRoutes' | 'routeUpdates' | 'routeLibrary'> & {
    routes: Pick<ReturnType<typeof useRouteNavigation>, 'startRoute' | 'routeLiveOptions'>;
  },
) {
  const { initialProgress, location, mapsLoaded } = model.props;
  const { mapId, dayWithoutMap, tab, accessLost, sheetStack, busy, batchBusy } = model.session;
  const { routeVisitState, loadingRoute, routeDraftState, setRouteVisit, mapSearch } = model.mapChat;
  const { dayMapIds } = model.dayRoutes;
  const { cloudRoutes } = model.routeUpdates;
  const { availableRoutes, useCloudRoutes } = model.routeLibrary;
  const { startRoute, routeLiveOptions } = model.routes;
  const [pending, setPending] = useState(() => initialProgress?.liveRouteId
    ? { id: initialProgress.liveRouteId, mapId, tab, hasSavedTab: Boolean(initialProgress.tab) } : null);
  const attempted = useRef(false);
  const cancelled = Boolean(accessLost || dayWithoutMap || location.view || location.taskId
    || pending?.mapId !== mapId || routeVisitState || loadingRoute || routeDraftState);
  // Until the directory arrives, useCloudRoutes is false and the local list is empty.
  // A failed offline request also isn't an authoritative empty route list.
  const routesLoaded = mapsLoaded && (!useCloudRoutes
    || (!cloudRoutes.loading && (cloudRoutes.ready || !cloudRoutes.error)));
  const blockedByWrite = busy || batchBusy;
  const uiOccupied = sheetStack.length > 0 || mapSearch;
  useEffect(() => {
    if (!pending || attempted.current || (!cancelled && (!routesLoaded || blockedByWrite))) return;
    attempted.current = true;
    setPending(null);
    if (cancelled) return;
    const matched = availableRoutes.find(item => item.id === pending.id);
    if (!matched || !dayMapIds.has(matched.mapId) || !matched.stops.length) return;
    if (!uiOccupied && (tab === 'map' || (!pending.hasSavedTab && tab === pending.tab))) {
      startRoute(matched, 'live');
    } else if (matched.mapId === mapId) {
      // Keep the visible tab, open sheet, or map search undisturbed behind the restored route.
      const index = firstLiveRouteIndex(matched.stops, 0, routeLiveOptions('live', undefined, matched));
      setRouteVisit({ route: matched, mode: 'live', index });
    }
  }, [pending, cancelled, routesLoaded, blockedByWrite, uiOccupied, availableRoutes, dayMapIds, mapId, tab,
    startRoute, routeLiveOptions, setRouteVisit]);
  return cancelled ? null : pending?.id ?? null;
}

export function useFieldProgress(
  model: Pick<FieldResumeModels, 'props' | 'session' | 'updates' | 'mapChat' | 'dayRoutes' | 'routeLibrary'>,
  pendingInitialLiveRouteId: string | null,
) {
  const { userId, initialProgress, liveAccessLost, mapsLoaded, maps, onMapChange, location } = model.props;
  const { teamId, eventId, mapId, tab, dayWithoutMap, setDayWithoutMap, sharedBoothFilter, accessLost } = model.session;
  const { mapsById, selectedDay } = model.updates;
  const { projectRef } = model.dayRoutes;
  const { routeVisit } = model.routeLibrary;
  const { loadingRoute } = model.mapChat;
  const liveRouteId = routeVisit?.mode === 'live' ? routeVisit.route.id : loadingRoute?.id ?? pendingInitialLiveRouteId;
  const deferredListId = sharedBoothFilter.deferralListId;
  const [initialDay] = useState(() => ({
    mapId,
    savedDay: initialProgress?.selectedDay,
    savedDayWithoutMap: initialProgress?.dayWithoutMap ?? null,
  }));
  const dayChecked = useRef(false);
  const { savedDay, savedDayWithoutMap } = initialDay;
  useEffect(() => {
    if (dayChecked.current || (!savedDay && !savedDayWithoutMap)) return;
    if (accessLost || location.view || location.taskId || mapId !== initialDay.mapId) {
      dayChecked.current = true;
      return;
    }
    if (!mapsLoaded) return;
    dayChecked.current = true;
    if (dayWithoutMap) {
      if (savedDayWithoutMap && dayWithoutMap === savedDayWithoutMap) {
        const published = maps.find(map => map.event_day === savedDayWithoutMap);
        if (published) {
          onMapChange(published.id);
          setDayWithoutMap(undefined);
        }
      }
      return;
    }
    if (!savedDay || mapsById.has(mapId)) return;
    const replacement = maps.find(map => map.event_day === savedDay);
    if (replacement) onMapChange(replacement.id);
    else setDayWithoutMap(savedDay);
  }, [accessLost, dayWithoutMap, location.view, location.taskId, mapId, mapsLoaded, mapsById, maps,
    initialDay.mapId, savedDay, savedDayWithoutMap, onMapChange, setDayWithoutMap]);

  // Keep the day while maps load. Only changes in progress should write, including during navigation away.
  const pendingDay = mapId === initialDay.mapId && !mapsById.has(mapId) ? savedDay : null;
  const dayToSave = selectedDay ?? pendingDay ?? null;
  useEffect(() => { if (liveAccessLost) liveAccessLost.current = accessLost; }, [liveAccessLost, accessLost]);
  useEffect(() => {
    if (accessLost) return;
    if (!liveAccessLost || liveAccessLost.current) return;
    saveLastFieldLocation({
      projectRef, userId, teamId, eventId, mapId, activeInField: true,
      progress: {
        selectedDay: dayToSave, dayWithoutMap: dayWithoutMap ?? null,
        tab, deferredListId, liveRouteId,
      },
    });
  }, [accessLost, liveAccessLost, projectRef, userId, teamId, eventId, mapId, dayToSave, dayWithoutMap,
    tab, deferredListId, liveRouteId]);
}
