import { useMemo, useState } from 'react';
import type { CloudDemandTask } from './cloud-demand.ts';
import type { EventMapRow } from './event-maps.ts';

export type FieldRouteStop = { mapId: string; boothId: string; boothCode: string; visited: boolean };
type AvailableStop = { stop: FieldRouteStop; boothName?: string | null };
type FieldRouteScope = { teamId: string; eventId: string; userId: string; eventDay?: string | null };

export const fieldRouteStopKey = (stop: FieldRouteStop) => `${stop.mapId}/${stop.boothId}`;

function readRoute(raw: string | null): FieldRouteStop[] {
  const value: unknown = JSON.parse(raw ?? '[]');
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const route: FieldRouteStop[] = [];
  for (const item of value.slice(0, 200)) {
    if (!item || typeof item.mapId !== 'string' || typeof item.boothId !== 'string' || typeof item.boothCode !== 'string') continue;
    const key = fieldRouteStopKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    route.push({ mapId: item.mapId, boothId: item.boothId, boothCode: item.boothCode, visited: item.visited === true });
  }
  return route;
}

export function useFieldRoute({ teamId, eventId, userId, eventDay }: FieldRouteScope,
  maps: readonly EventMapRow[], tasks: readonly CloudDemandTask[]) {
  const legacyKey = `stallrun-field-route:${teamId}:${eventId}:${userId}`;
  const key = eventDay ? `${legacyKey}:${eventDay}` : legacyKey;
  const [overrides, setOverrides] = useState<ReadonlyMap<string, { route: FieldRouteStop[]; storageFailed: boolean }>>(() => new Map());
  const stored = useMemo(() => {
    try {
      const raw = localStorage.getItem(key);
      const legacy = raw === null && key !== legacyKey;
      return { route: readRoute(legacy ? localStorage.getItem(legacyKey) : raw), legacy };
    } catch {
      return { route: [], legacy: false };
    }
  }, [key, legacyKey]);
  const mapIds = useMemo(() => new Set(maps.map(map => map.id)), [maps]);
  const override = overrides.get(key);
  const route = override?.route ?? (stored.legacy ? stored.route.filter(stop => mapIds.has(stop.mapId)) : stored.route);
  const available = useMemo(() => {
    const stops = new Map<string, AvailableStop>();
    for (const row of tasks) {
      if (row.boothIsMapped === false || !mapIds.has(row.eventMapId)) continue;
      const stop = { mapId: row.eventMapId, boothId: row.eventBoothId, boothCode: row.boothCode, visited: false };
      stops.set(fieldRouteStopKey(stop), { stop, boothName: row.boothName });
    }
    return stops;
  }, [mapIds, tasks]);

  const pending = route.flatMap(stop => {
    const canonical = available.get(fieldRouteStopKey(stop));
    return !stop.visited && canonical ? [canonical.stop] : [];
  });
  const [current, next] = pending;

  function update(nextRoute: FieldRouteStop[]) {
    let storageFailed = false;
    try { localStorage.setItem(key, JSON.stringify(nextRoute)); }
    catch { storageFailed = true; }
    setOverrides(previous => new Map(previous).set(key, { route: nextRoute, storageFailed }));
  }

  return { key, route, available, current, next, update, storageFailed: override?.storageFailed ?? false };
}

export type FieldRoutePlan = ReturnType<typeof useFieldRoute>;
