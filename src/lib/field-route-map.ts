import { boothHitPolygon, boothLabelPoint } from '../domain/booths.ts';
import type { BoothHitArea, BoothUnit } from '../domain/types.ts';
import type { FieldJoinedBooth } from './field-joined-booths.ts';
import type { FieldMapPoint as Point } from './field-map-camera.ts';
import type { FieldRouteArrowStyle } from './field-route-arrow-style.ts';

export type FieldMapRoute = {
  stops: readonly { boothCode: string }[];
  currentIndex?: number;
  arrowStyle?: FieldRouteArrowStyle;
};

type RouteSegment = { index: number; from: Point; to: Point; fromBoundary: number; toBoundary: number };

function cross(a: Point, b: Point) {
  return a.x * b.y - a.y * b.x;
}

function boundaryRatio(area: BoothHitArea, from: Point, vector: Point) {
  const triangle = boothHitPolygon(area);
  if (!triangle) {
    const x = vector.x ? (area.x + (vector.x > 0 ? area.width : 0) - from.x) / vector.x : Infinity;
    const y = vector.y ? (area.y + (vector.y > 0 ? area.height : 0) - from.y) / vector.y : Infinity;
    return Math.min(x, y);
  }
  let ratio = Infinity;
  for (let index = 0; index < triangle.length; index++) {
    const start = triangle[index], end = triangle[(index + 1) % triangle.length];
    const edge = { x: end.x - start.x, y: end.y - start.y };
    const divisor = cross(vector, edge);
    if (!divisor) continue;
    const displacement = { x: start.x - from.x, y: start.y - from.y };
    const alongEdge = cross(displacement, vector) / divisor;
    const alongVector = cross(displacement, edge) / divisor;
    if (alongEdge >= -1e-8 && alongEdge <= 1 + 1e-8 && alongVector >= 0) ratio = Math.min(ratio, alongVector);
  }
  return ratio;
}

export function fieldRouteMapGeometry(units: readonly BoothUnit[], joinedBooths: ReadonlyMap<string, FieldJoinedBooth> | undefined,
  stops: FieldMapRoute['stops']) {
  const booths = new Map(units.map(unit => [unit.code, { code: unit.code, point: boothLabelPoint(unit.hitArea), area: unit.hitArea }]));
  for (const joined of joinedBooths?.values() ?? []) {
    const position = { code: joined.code, point: boothLabelPoint(joined.area), area: joined.area };
    booths.set(joined.code, position);
    for (const half of joined.halves) booths.set(half.code, position);
  }
  const positions = stops.map(stop => booths.get(stop.boothCode));
  const codes = new Set(positions.flatMap(position => position ? [position.code] : []));
  const segments = positions.flatMap((from, index): RouteSegment[] => {
    const to = positions[index + 1];
    if (!from || !to || from.code === to.code) return [];
    const vector = { x: to.point.x - from.point.x, y: to.point.y - from.point.y };
    if (!vector.x && !vector.y) return [];
    return [{ index, from: from.point, to: to.point, fromBoundary: boundaryRatio(from.area, from.point, vector),
      toBoundary: 1 - boundaryRatio(to.area, to.point, { x: -vector.x, y: -vector.y }) }];
  });
  return { positions, codes, segments };
}

export function fieldRouteArrowEndpoints(segment: RouteSegment, canvas: { width: number; height: number },
  scale: number, style: Pick<FieldRouteArrowStyle, 'startOffset' | 'endOffset'>, arrowSize: number) {
  const { from, to, fromBoundary, toBoundary } = segment;
  const x = to.x - from.x, y = to.y - from.y;
  const pixelDistance = Math.hypot(x * canvas.width, y * canvas.height) * scale;
  const minimumLength = Math.min(1, arrowSize * 1.3 / pixelDistance);
  const start = Math.min(1, Math.max(0, fromBoundary));
  const end = Math.min(1, Math.max(0, toBoundary));
  const room = end - start - minimumLength;
  let first: number, last: number;
  if (room >= 0) {
    const totalOffset = style.startOffset + style.endOffset;
    const factor = totalOffset ? Math.min(1, room * pixelDistance / totalOffset) : 1;
    first = start + style.startOffset / pixelDistance * factor;
    last = end - style.endOffset / pixelDistance * factor;
  } else {
    // Closely packed booths need enough room for a recognizable arrow at the shared edge.
    first = Math.max(0, Math.min(1 - minimumLength, (start + end - minimumLength) / 2));
    last = first + minimumLength;
  }
  return { from: { x: from.x + x * first, y: from.y + y * first }, to: { x: from.x + x * last, y: from.y + y * last } };
}
