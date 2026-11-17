import { boothLabelPoint } from '../domain/booths.ts';
import type { BoothUnit } from '../domain/types.ts';
import type { FieldJoinedBooth } from './field-joined-booths.ts';

export type FieldMapRoute = {
  stops: readonly { boothCode: string }[];
  currentIndex?: number;
};

export function fieldRouteMapGeometry(units: readonly BoothUnit[], joinedBooths: ReadonlyMap<string, FieldJoinedBooth> | undefined,
  stops: FieldMapRoute['stops']) {
  const booths = new Map(units.map(unit => [unit.code, { code: unit.code, point: boothLabelPoint(unit.hitArea) }]));
  for (const joined of joinedBooths?.values() ?? []) {
    const position = { code: joined.code, point: boothLabelPoint(joined.area) };
    booths.set(joined.code, position);
    for (const half of joined.halves) booths.set(half.code, position);
  }
  const positions = stops.map(stop => booths.get(stop.boothCode));
  const codes = new Set(positions.flatMap(position => position ? [position.code] : []));
  const segments = positions.flatMap((from, index) => {
    const to = positions[index + 1];
    return from && to && from.code !== to.code ? [{ index, from: from.point, to: to.point }] : [];
  });
  return { positions, codes, segments };
}
