export type FieldRouteStop = { mapId: string; boothId: string; boothCode: string; visited: boolean };
export type FieldRouteScope = { teamId: string; eventId: string; userId: string; eventDay?: string | null };

export const fieldRouteStopKey = (stop: FieldRouteStop) => `${stop.mapId}/${stop.boothId}`;

export function readFieldRouteStops(value: unknown): FieldRouteStop[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const route: FieldRouteStop[] = [];
  for (const item of value) {
    if (!item || typeof item.mapId !== 'string' || !item.mapId || typeof item.boothId !== 'string' || !item.boothId ||
      typeof item.boothCode !== 'string' || !item.boothCode) continue;
    const key = fieldRouteStopKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    route.push({ mapId: item.mapId, boothId: item.boothId, boothCode: item.boothCode, visited: item.visited === true });
  }
  return route;
}
