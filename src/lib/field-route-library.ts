import { useEffect, useMemo, useState } from 'react';
import type { EventMapRow } from './event-maps.ts';
import { readFieldRouteStops, type FieldRouteScope, type FieldRouteStop } from './field-route.ts';
import { operationId } from './id.ts';

export type FieldSavedRoute = { id: string; name: string; mapId: string; stops: FieldRouteStop[] };
export type FieldRouteDraft = FieldSavedRoute & { defaultName?: string };
type RouteLibrary = { routes: FieldSavedRoute[]; nextNumber: number };
type RouteKeys = { saved: string; undated: string; day: string; legacy: string };
const emptyLibrary: RouteLibrary = { routes: [], nextNumber: 1 };

export function fieldRouteLibraryKeys({ teamId, eventId, userId, eventDay }: FieldRouteScope): RouteKeys {
  const identity = `${teamId}:${eventId}:${userId}`;
  const date = eventDay ? `:${eventDay}` : '';
  const undated = `stallrun-field-route-library:${identity}`;
  return { saved: `${undated}${date}`, undated, day: `stallrun-field-route:${identity}${date}`,
    legacy: `stallrun-field-route:${identity}` };
}

function parseRouteData(raw: string): unknown {
  try { return JSON.parse(raw); }
  catch { return undefined; }
}

function loadSavedLibrary(raw: string): RouteLibrary {
  const value = parseRouteData(raw);
  if (!value || typeof value !== 'object') return emptyLibrary;
  const { routes, nextNumber } = value as Partial<RouteLibrary>;
  const seen = new Set<string>();
  const saved = Array.isArray(routes) ? routes.flatMap((route): FieldSavedRoute[] => {
    if (!route || typeof route.id !== 'string' || !route.id || seen.has(route.id) ||
      typeof route.mapId !== 'string' || !route.mapId || typeof route.name !== 'string' || !route.name.trim()) return [];
    seen.add(route.id);
    return [{ id: route.id, mapId: route.mapId, name: route.name,
      stops: readFieldRouteStops(route.stops).filter(stop => stop.mapId === route.mapId) }];
  }) : [];
  return { routes: saved, nextNumber: typeof nextNumber === 'number' && Number.isSafeInteger(nextNumber) && nextNumber > 0
    ? nextNumber : saved.length + 1 };
}

export function readFieldRouteLibrary(storage: Pick<Storage, 'getItem'>, keys: RouteKeys, mapIds: ReadonlySet<string>): RouteLibrary {
  const raw = storage.getItem(keys.saved);
  if (raw !== null) return loadSavedLibrary(raw);

  const dayRoute = storage.getItem(keys.day);
  const undated = keys.saved !== keys.undated && dayRoute === null ? storage.getItem(keys.undated) : null;
  if (undated !== null) {
    // Adding a first event day assigns existing undated maps to that day, with their map IDs intact.
    const library = loadSavedLibrary(undated);
    return { ...library, routes: library.routes.filter(route => mapIds.has(route.mapId)) };
  }
  const old = dayRoute ?? (keys.day === keys.legacy ? null : storage.getItem(keys.legacy));
  if (old === null) return emptyLibrary;
  const byMap = new Map<string, FieldRouteStop[]>();
  for (const stop of readFieldRouteStops(parseRouteData(old))) {
    if (!mapIds.has(stop.mapId)) continue;
    const list = byMap.get(stop.mapId) ?? [];
    list.push(stop);
    byMap.set(stop.mapId, list);
  }
  const routes = [...byMap].map(([mapId, stops], index) => ({ id: `legacy:${mapId}`, name: `路线${index + 1}`, mapId, stops }));
  return { routes, nextNumber: routes.length + 1 };
}

function nextRouteNumber(library: RouteLibrary, after = library.nextNumber): number {
  const names = new Set(library.routes.map(route => route.name));
  let number = after;
  while (names.has(`路线${number}`)) number += 1;
  return number;
}

export function saveFieldRoute(library: RouteLibrary, draft: FieldRouteDraft, mapIds: ReadonlySet<string>): RouteLibrary | null {
  const { id, mapId, defaultName } = draft;
  const enteredName = draft.name.trim();
  if (!id || !mapIds.has(mapId) || !enteredName) return null;
  const stops = readFieldRouteStops(draft.stops).filter(stop => stop.mapId === mapId);
  const existing = library.routes.some(route => route.id === id);
  const number = nextRouteNumber(library);
  const name = !existing && enteredName === defaultName ? `路线${number}` : enteredName;
  const route = { id, name, mapId, stops };
  const routes = existing ? library.routes.map(item => item.id === id ? route : item) : [...library.routes, route];
  return { routes, nextNumber: existing ? library.nextNumber : number + 1 };
}

export function useFieldRouteLibrary(scope: FieldRouteScope, maps: readonly EventMapRow[]) {
  const keys = useMemo(() => fieldRouteLibraryKeys(scope), [scope.teamId, scope.eventId, scope.userId, scope.eventDay]);
  const mapIdKey = JSON.stringify(maps.map(map => map.id));
  const mapIds = useMemo(() => new Set<string>(JSON.parse(mapIdKey)), [mapIdKey]);
  const [revision, setRevision] = useState(0);
  const [failedKey, setFailedKey] = useState<string>();
  const stored = useMemo(() => {
    try { return { library: readFieldRouteLibrary(window.localStorage, keys, mapIds), storageFailed: false }; }
    catch { return { library: emptyLibrary, storageFailed: true }; }
  }, [keys, mapIds, revision]);

  useEffect(() => {
    function refresh(event: StorageEvent) {
      if (event.key === null || event.key === keys.saved || event.key === keys.undated || event.key === keys.day || event.key === keys.legacy) {
        setRevision(value => value + 1);
      }
    }
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [keys]);

  function save(draft: FieldRouteDraft) {
    try {
      const storage = window.localStorage;
      const next = saveFieldRoute(readFieldRouteLibrary(storage, keys, mapIds), draft, mapIds);
      if (!next) return false;
      storage.setItem(keys.saved, JSON.stringify(next));
      setFailedKey(previous => previous === keys.saved ? undefined : previous);
      setRevision(value => value + 1);
      return true;
    } catch {
      setFailedKey(keys.saved);
      return false;
    }
  }

  return {
    routes: stored.library.routes,
    storageFailed: stored.storageFailed || failedKey === keys.saved,
    createDraft(mapId: string, stops: readonly FieldRouteStop[] = []): FieldRouteDraft {
      const name = `路线${nextRouteNumber(stored.library)}`;
      return { id: operationId(), mapId, name, defaultName: name, stops: stops.filter(stop => stop.mapId === mapId) };
    },
    save,
  };
}
