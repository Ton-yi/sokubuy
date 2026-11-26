import { boothHitPolygon, boothLabelPoint } from '../domain/booths.ts';
import type { BoothHitArea, BoothUnit } from '../domain/types.ts';
import type { FieldJoinedBooth } from './field-joined-booths.ts';
import type { FieldMapPoint as Point } from './field-map-camera.ts';
import {
  fieldRouteArrowBounds,
  legacyStartCapSizeForWidth,
  type FieldRouteArrowStyle,
} from './field-route-arrow-style.ts';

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

type RouteArrowMetricStyle = Pick<FieldRouteArrowStyle, 'width' | 'arrowHead' | 'startCap'> & {
  startCapSize?: number;
};

export function fieldRouteArrowMetrics(style: RouteArrowMetricStyle) {
  const baseArrowPixels = 7 + style.width * 2;
  const arrowWidthPixels = style.arrowHead === 'none'
    ? 0
    : style.arrowHead === 'wide' ? baseArrowPixels * 1.15 : baseArrowPixels;
  const arrowHeightPixels = style.arrowHead === 'none'
    ? 0
    : style.arrowHead === 'wide' ? baseArrowPixels * 1.55 : baseArrowPixels;
  const capSize = style.startCap === 'none'
    ? 0
    : typeof style.startCapSize === 'number' && Number.isFinite(style.startCapSize)
      ? Math.min(fieldRouteArrowBounds.startCapSize.max, Math.max(fieldRouteArrowBounds.startCapSize.min, style.startCapSize))
      : legacyStartCapSizeForWidth(style.width, style.startCap);
  const capPixels = capSize;
  // Reserve at least the full cap-plus-head span plus a visible connecting shaft before
  // allocating space to booth offsets (fieldRouteArrowEndpoints multiplies minArrowPixels by 1.3),
  // while plain lines honor booth offsets directly.
  const minShaftPixels = capPixels > 0
    ? (arrowWidthPixels > 0 ? Math.max(1, style.width) : Math.max(4, style.width * 2))
    : 0;
  const requiredSpanPixels = arrowWidthPixels + capPixels + minShaftPixels;
  const minArrowPixels = arrowWidthPixels > 0
    ? Math.max(baseArrowPixels, arrowWidthPixels, requiredSpanPixels / 1.3)
    : capPixels > 0
      ? requiredSpanPixels / 1.3
      : Math.max(4, style.width);
  return { baseArrowPixels, arrowWidthPixels, arrowHeightPixels, capPixels, minShaftPixels, minArrowPixels };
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

export type FieldRouteStartCapShape =
  | { kind: 'circle'; cx: number; cy: number; r: number }
  | { kind: 'square'; points: string };

export type FieldRouteSegmentShapes = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  strokeWidth: number;
  fit: number;
  arrowHeadPath?: string;
  tip: Point;
  startCap?: FieldRouteStartCapShape;
};

function fmt(value: number) {
  return Number(value.toFixed(3));
}

export function fieldRouteSegmentShapes(
  endpoints: { from: Point; to: Point },
  canvas: { width: number; height: number },
  scale: number,
  style: RouteArrowMetricStyle,
): FieldRouteSegmentShapes | null {
  const { arrowWidthPixels, arrowHeightPixels, capPixels, minShaftPixels } = fieldRouteArrowMetrics(style);
  const startX = endpoints.from.x * canvas.width;
  const startY = endpoints.from.y * canvas.height;
  const endX = endpoints.to.x * canvas.width;
  const endY = endpoints.to.y * canvas.height;
  const dx = endX - startX;
  const dy = endY - startY;
  const length = Math.hypot(dx, dy);
  if (length <= 1e-6) return null;

  const safeScale = scale || 1;
  const ux = dx / length;
  const uy = dy / length;
  const px = -uy;
  const py = ux;

  const rawArrowW = arrowWidthPixels / safeScale;
  const rawArrowH = arrowHeightPixels / safeScale;
  const rawCap = capPixels / safeScale;
  const rawMinShaft = minShaftPixels / safeScale;
  // Scale markers proportionally whenever the available segment is shorter than the cap + shaft + head
  // so the arrowhead tip stays pinned to `to`, the start cap never protrudes past `from`, and a
  // connecting shaft remains visible.
  const requiredSpan = rawArrowW + rawCap + rawMinShaft;
  const fit = requiredSpan > 0 ? Math.min(1, length / requiredSpan) : 1;
  const arrowW = rawArrowW * fit;
  const arrowH = rawArrowH * fit;
  const cap = rawCap * fit;
  const strokeWidth = fit < 1 ? Math.max(0.75, style.width * fit) : style.width;

  const pointAt = (along: number, across: number): Point => ({
    x: startX + ux * along + px * across,
    y: startY + uy * along + py * across,
  });

  let startCap: FieldRouteStartCapShape | undefined;
  let startInset = 0;
  if (style.startCap === 'circle' && cap > 0) {
    const r = cap * 0.5;
    const center = pointAt(r, 0);
    startCap = { kind: 'circle', cx: center.x, cy: center.y, r };
    // Start the shaft where the stroke edges meet the circle's outer boundary so dashed lines
    // begin painting visibly outside the cap without leaving a corner gap on thick strokes.
    const rPx = r * safeScale;
    const halfStrokePx = strokeWidth * 0.5;
    const chordDxPx = halfStrokePx < rPx ? Math.sqrt(rPx * rPx - halfStrokePx * halfStrokePx) : 0;
    startInset = (rPx + chordDxPx) / safeScale;
  } else if (style.startCap === 'square' && cap > 0) {
    const half = cap * 0.5;
    const corners = [
      pointAt(0, -half),
      pointAt(cap, -half),
      pointAt(cap, half),
      pointAt(0, half),
    ];
    startCap = { kind: 'square', points: corners.map(c => `${fmt(c.x)},${fmt(c.y)}`).join(' ') };
    // Start the shaft flush at the square's outer edge so dashed lines start visibly outside it.
    startInset = cap;
  }

  let arrowHeadPath: string | undefined;
  let endInset = 0;
  if (style.arrowHead === 'standard' && arrowW > 0) {
    const tip = pointAt(length, 0);
    const backLeft = pointAt(length - arrowW, -arrowH / 2);
    const backRight = pointAt(length - arrowW, arrowH / 2);
    const notch = pointAt(length - arrowW * 0.75, 0);
    arrowHeadPath = `M${fmt(backLeft.x)} ${fmt(backLeft.y)}L${fmt(tip.x)} ${fmt(tip.y)}L${fmt(backRight.x)} ${fmt(backRight.y)}L${fmt(notch.x)} ${fmt(notch.y)}Z`;
    endInset = arrowW * 0.7;
  } else if (style.arrowHead === 'wide' && arrowW > 0) {
    const tip = pointAt(length, 0);
    const backLeft = pointAt(length - arrowW, -arrowH / 2);
    const backRight = pointAt(length - arrowW, arrowH / 2);
    arrowHeadPath = `M${fmt(backLeft.x)} ${fmt(backLeft.y)}L${fmt(tip.x)} ${fmt(tip.y)}L${fmt(backRight.x)} ${fmt(backRight.y)}Z`;
    endInset = arrowW * 0.7;
  }

  const shaftStart = pointAt(startInset, 0);
  const shaftEnd = pointAt(Math.max(startInset, length - endInset), 0);
  return {
    x1: shaftStart.x,
    y1: shaftStart.y,
    x2: shaftEnd.x,
    y2: shaftEnd.y,
    strokeWidth,
    fit,
    arrowHeadPath,
    tip: { x: endX, y: endY },
    startCap,
  };
}

export function fieldRouteSegmentShaft(
  endpoints: { from: Point; to: Point },
  canvas: { width: number; height: number },
  scale: number,
  style: RouteArrowMetricStyle,
) {
  const shapes = fieldRouteSegmentShapes(endpoints, canvas, scale, style);
  if (shapes) return { x1: shapes.x1, y1: shapes.y1, x2: shapes.x2, y2: shapes.y2 };
  const startX = endpoints.from.x * canvas.width;
  const startY = endpoints.from.y * canvas.height;
  return { x1: startX, y1: startY, x2: startX, y2: startY };
}
