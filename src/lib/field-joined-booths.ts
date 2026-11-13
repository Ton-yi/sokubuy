import type { BoothUnit, EventMapSnapshot, Rect } from '../domain/types.ts';
import type { CloudDemandTask } from './cloud-demand.ts';

export type FieldJoinedBooth = {
  id: string;
  code: string;
  halves: readonly [BoothUnit, BoothUnit];
  area: Rect;
};

export function fieldJoinedBooths(map: EventMapSnapshot | undefined, rows: readonly CloudDemandTask[]): Map<string, FieldJoinedBooth> {
  const joined = new Map<string, FieldJoinedBooth>();
  if (!map) return joined;

  const units = new Map(map.units.map(unit => [unit.id, unit]));
  for (const row of rows) {
    if (row.eventMapId !== map.id || row.boothIsMapped === false || !row.joinedBoothIds || joined.has(row.boothCode)) continue;
    const first = units.get(row.joinedBoothIds[0]);
    const second = units.get(row.joinedBoothIds[1]);
    if (!first || !second || first.cellId !== second.cellId || first.suffix !== 'a' || second.suffix !== 'b'
      || first.prefix !== second.prefix || first.number !== second.number || `${first.code}b` !== row.boothCode) continue;
    const a = first.hitArea;
    const b = second.hitArea;
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    const width = Math.max(a.x + a.width, b.x + b.width) - x;
    const height = Math.max(a.y + a.height, b.y + b.height) - y;
    joined.set(row.boothCode, { id: row.eventBoothId, code: row.boothCode, halves: [first, second], area: { x, y, width, height } });
  }
  return joined;
}
