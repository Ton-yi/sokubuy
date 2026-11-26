import type { BoothUnit, EventMapSnapshot, Rect } from '../domain/types.ts';
import type { CloudDemandTask } from './cloud-demand.ts';
import { formatJoinedBoothCode } from './task-entry-booth.ts';

export type FieldJoinedBooth = {
  id: string;
  code: string;
  halves: readonly [BoothUnit, BoothUnit];
  area: Rect;
};

type JoinedBoothRow = Pick<CloudDemandTask, 'eventMapId' | 'eventBoothId' | 'boothIsMapped' | 'boothCode' | 'joinedBoothIds'>;

export function fieldJoinedBooths(map: EventMapSnapshot | undefined, rows: readonly JoinedBoothRow[]): Map<string, FieldJoinedBooth> {
  const joined = new Map<string, FieldJoinedBooth>();
  if (!map) return joined;

  const units = new Map(map.units.map(unit => [unit.id, unit]));
  for (const row of rows) {
    if (row.eventMapId !== map.id || row.boothIsMapped === false || !row.joinedBoothIds || joined.has(row.boothCode)) continue;
    const first = units.get(row.joinedBoothIds[0]);
    const second = units.get(row.joinedBoothIds[1]);
    if (!first || !second || first.cellId !== second.cellId || first.id === second.id || first.prefix !== second.prefix) continue;
    const suffixPair = first.suffix === 'a' && second.suffix === 'b' && first.number === second.number;
    const incrementPair = first.suffix === '' && second.suffix === '' && first.number + 1 === second.number;
    if (!(suffixPair || incrementPair) || formatJoinedBoothCode(first, second) !== row.boothCode) continue;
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
