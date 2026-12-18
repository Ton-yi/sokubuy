import { boothHitPolygon, boothLabelPoint } from '../domain/booths.ts';
import type { BoothHitArea, BoothUnit } from '../domain/types.ts';
import type { FieldJoinedBooth } from './field-joined-booths.ts';
import type { FieldMapPoint as Point } from './field-map-camera.ts';
import {
  fieldRouteArrowBounds,
  legacyStartCapSizeForWidth,
  type FieldRouteArrowStyle,
  type FieldRouteCollinearCurveDirection,
} from './field-route-arrow-style.ts';

export type FieldMapRoute = {
  stops: readonly { boothCode: string }[];
  currentIndex?: number;
  arrowStyle?: FieldRouteArrowStyle;
};

/**
 * Segment index of the incoming leg arriving at `currentIndex` (`previous -> current`).
 * Stop 0 has no predecessor, so no segment is highlighted and all legs stay at base opacity.
 */
export function fieldRouteActiveSegmentIndex(currentIndex: number | undefined): number | undefined {
  if (currentIndex === undefined || !Number.isInteger(currentIndex) || currentIndex <= 0) return undefined;
  return currentIndex - 1;
}

export type FieldRouteCollinearAxis = 'horizontal' | 'vertical';

/** A booth the straight segment would run through, measured against the center-to-center chord. */
export type FieldRouteCollinearObstacle = {
  /** Chord parameters (0 = start booth center, 1 = end booth center) covered along the axis, t0 <= t1. */
  t0: number;
  t1: number;
  /** Signed center offset from the chord along the axis normal (+y for rows, +x for columns), normalized 0..1 space. */
  offset: number;
  /** Half of the booth extent across the axis, normalized 0..1 space. */
  half: number;
};

/**
 * Same-row / same-column crossing data for a route segment.
 * Sign convention: rows bend up (-y) for -1 and down (+y) for +1; columns bend left (-x) for -1 and right (+x) for +1.
 */
export type FieldRouteCollinearInfo = {
  axis: FieldRouteCollinearAxis;
  crossedCount: number;
  autoSign: -1 | 1;
  /** Largest crossed-booth reach (|offset| + half) across the axis, normalized 0..1 space. */
  obstacleClearance: number;
  obstacles: readonly FieldRouteCollinearObstacle[];
  /** Booth centers and outlines the curve spans and is trimmed against. */
  from: Point;
  to: Point;
  fromArea: BoothHitArea;
  toArea: BoothHitArea;
};

export type FieldRouteBoothPosition = { code: string; point: Point; area: BoothHitArea };

type RouteSegment = {
  index: number;
  from: Point;
  to: Point;
  fromBoundary: number;
  toBoundary: number;
  /** Center-to-center distance between stops measured in average booth-cell units. */
  distanceUnits: number;
  /** Present only when both stops share a row/column and the straight line crosses at least one booth. */
  collinear?: FieldRouteCollinearInfo;
};

/** Center-to-center distance between two booths measured in average booth-cell grid units. */
export function fieldRouteSegmentDistanceUnits(
  from: Pick<FieldRouteBoothPosition, 'point' | 'area'>,
  to: Pick<FieldRouteBoothPosition, 'point' | 'area'>,
): number {
  const avgWidth = (from.area.width + to.area.width) / 2;
  const avgHeight = (from.area.height + to.area.height) / 2;
  const dx = avgWidth > 0 ? Math.abs(to.point.x - from.point.x) / avgWidth : 0;
  const dy = avgHeight > 0 ? Math.abs(to.point.y - from.point.y) / avgHeight : 0;
  return Math.hypot(dx, dy);
}

/** Whether a route leg is close enough (in booth grid units) to omit its connecting arrow. */
export function shouldSkipCloseFieldRouteSegment(distanceUnits: number, skipCloseDistanceUnits: number): boolean {
  if (!Number.isFinite(skipCloseDistanceUnits) || skipCloseDistanceUnits <= 0) return false;
  if (!Number.isFinite(distanceUnits)) return false;
  return distanceUnits <= skipCloseDistanceUnits + 1e-6;
}

function cross(a: Point, b: Point) {
  return a.x * b.y - a.y * b.x;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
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

/** Row/column alignment of two booth centers, using the average booth size of both stops. */
export function fieldRouteCollinearAxis(from: Pick<FieldRouteBoothPosition, 'point' | 'area'>,
  to: Pick<FieldRouteBoothPosition, 'point' | 'area'>): FieldRouteCollinearAxis | undefined {
  const dx = Math.abs(to.point.x - from.point.x), dy = Math.abs(to.point.y - from.point.y);
  const avgWidth = (from.area.width + to.area.width) / 2;
  const avgHeight = (from.area.height + to.area.height) / 2;
  if (dy <= Math.max(avgHeight * .45, .004) && dx > avgWidth * 1.05) return 'horizontal';
  if (dx <= Math.max(avgWidth * .45, .004) && dy > avgHeight * 1.05) return 'vertical';
  return undefined;
}

/**
 * Detects whether a same-row/column segment runs through other booths and which side has more room to bend.
 * `booths` may contain the endpoints themselves; they are skipped by identity or code.
 * `bounds` are the straight segment's booth-outline ratios, limiting the check to the visible line.
 */
export function fieldRouteCollinearInfo(from: FieldRouteBoothPosition, to: FieldRouteBoothPosition,
  booths: Iterable<FieldRouteBoothPosition>, bounds?: { fromBoundary: number; toBoundary: number }): FieldRouteCollinearInfo | undefined {
  const axis = fieldRouteCollinearAxis(from, to);
  if (!axis) return undefined;
  const horizontal = axis === 'horizontal';
  const along = (point: Point) => horizontal ? point.x : point.y;
  const across = (point: Point) => horizontal ? point.y : point.x;
  const a0 = along(from.point), a1 = along(to.point);
  const span = a1 - a0;
  if (!span) return undefined;
  const c0 = across(from.point), c1 = across(to.point);
  const avgAlong = horizontal ? (from.area.width + to.area.width) / 2 : (from.area.height + to.area.height) / 2;
  const avgAcross = horizontal ? (from.area.height + to.area.height) / 2 : (from.area.width + to.area.width) / 2;
  const bandLo = Math.min(a0, a1), bandHi = Math.max(a0, a1);
  const lineAt = (value: number) => c0 + (c1 - c0) * (clamp(value, bandLo, bandHi) - a0) / span;

  // Visible straight line between both booth outlines, minus a small tolerance at each end.
  const startRatio = clamp(Number.isFinite(bounds?.fromBoundary) ? bounds!.fromBoundary : 0, 0, 1);
  const endRatio = clamp(Number.isFinite(bounds?.toBoundary) ? bounds!.toBoundary : 1, 0, 1);
  let lo = a0 + span * startRatio, hi = a0 + span * endRatio;
  if (lo > hi) [lo, hi] = [hi, lo];
  const tolerance = Math.min(avgAlong * .08, (hi - lo) * .25);
  lo += tolerance;
  hi -= tolerance;

  const obstacles: FieldRouteCollinearObstacle[] = [];
  let negative = 0, positive = 0, offsetBias = 0, obstacleClearance = 0;
  for (const booth of booths) {
    if (booth === from || booth === to || booth.code === from.code || booth.code === to.code) continue;
    const { area } = booth;
    const o0 = horizontal ? area.x : area.y;
    const o1 = o0 + (horizontal ? area.width : area.height);
    const half = (horizontal ? area.height : area.width) / 2;
    const center = (horizontal ? area.y : area.x) + half;
    const offset = center - lineAt((o0 + o1) / 2);
    if (hi > lo && Math.min(o1, hi) - Math.max(o0, lo) > 0 && Math.abs(offset) < half + avgAcross * .08) {
      const t0 = (o0 - a0) / span, t1 = (o1 - a0) / span;
      obstacles.push({ t0: Math.min(t0, t1), t1: Math.max(t0, t1), offset, half });
      obstacleClearance = Math.max(obstacleClearance, Math.abs(offset) + half);
      offsetBias += offset;
      continue;
    }
    // Neighbouring lanes (about 0.5–2.5 booths away) decide which side has the more open aisle.
    if (o1 <= bandLo || o0 >= bandHi) continue;
    const distance = Math.abs(offset);
    if (distance < avgAcross * .5 || distance > avgAcross * 2.5) continue;
    const weight = distance <= avgAcross * 1.5 ? 1 : .5;
    if (offset < 0) negative += weight;
    else positive += weight;
  }
  if (!obstacles.length) {
    return { axis, crossedCount: 0, autoSign: -1, obstacleClearance: 0, obstacles,
      from: from.point, to: to.point, fromArea: from.area, toArea: to.area };
  }

  // Avoid bending into the map edge, then prefer the side away from slightly off-center blockers.
  const middle = (c0 + c1) / 2;
  const edgePenalty = (room: number) => room < avgAcross * 1.1 ? 100 : room < avgAcross * 2.5 ? .75 : 0;
  const bias = avgAcross > 0 ? clamp(offsetBias / obstacles.length / avgAcross, -1, 1) * .25 : 0;
  const negativeScore = negative + edgePenalty(middle) - bias;
  const positiveScore = positive + edgePenalty(1 - middle) + bias;
  const autoSign: -1 | 1 = positiveScore < negativeScore ? 1 : -1;
  return { axis, crossedCount: obstacles.length, autoSign, obstacleClearance, obstacles,
    from: from.point, to: to.point, fromArea: from.area, toArea: to.area };
}

export function fieldRouteMapGeometry(
  units: readonly BoothUnit[],
  joinedBooths: ReadonlyMap<string, FieldJoinedBooth> | undefined,
  stops: FieldMapRoute['stops'],
  options?: { skipCloseDistanceUnits?: number },
) {
  const booths = new Map<string, FieldRouteBoothPosition>(units.map(unit => [unit.code,
    { code: unit.code, point: boothLabelPoint(unit.hitArea), area: unit.hitArea }]));
  for (const joined of joinedBooths?.values() ?? []) {
    const position = { code: joined.code, point: boothLabelPoint(joined.area), area: joined.area };
    booths.set(joined.code, position);
    for (const half of joined.halves) booths.set(half.code, position);
  }
  const positions = stops.map(stop => booths.get(stop.boothCode));
  const codes = new Set(positions.flatMap(position => position ? [position.code] : []));
  const skipThreshold = options?.skipCloseDistanceUnits ?? 0;
  let obstacles: Set<FieldRouteBoothPosition> | undefined;
  const segments = positions.flatMap((from, index): RouteSegment[] => {
    const to = positions[index + 1];
    if (!from || !to || from.code === to.code) return [];
    const vector = { x: to.point.x - from.point.x, y: to.point.y - from.point.y };
    if (!vector.x && !vector.y) return [];
    const distanceUnits = fieldRouteSegmentDistanceUnits(from, to);
    if (shouldSkipCloseFieldRouteSegment(distanceUnits, skipThreshold)) return [];
    const fromBoundary = boundaryRatio(from.area, from.point, vector);
    const toBoundary = 1 - boundaryRatio(to.area, to.point, { x: -vector.x, y: -vector.y });
    const segment: RouteSegment = { index, from: from.point, to: to.point, fromBoundary, toBoundary, distanceUnits };
    if (fieldRouteCollinearAxis(from, to)) {
      // Joined halves share one position object, so each joined booth counts once.
      obstacles ??= new Set(booths.values());
      const collinear = fieldRouteCollinearInfo(from, to, obstacles, { fromBoundary, toBoundary });
      if (collinear && collinear.crossedCount > 0) segment.collinear = collinear;
    }
    return [segment];
  });
  return { positions, codes, segments };
}

type RouteArrowMetricStyle = Pick<FieldRouteArrowStyle, 'width' | 'arrowHead' | 'startCap'> & {
  startCapSize?: number;
};

type RouteSegmentShapeStyle = RouteArrowMetricStyle & Partial<Pick<FieldRouteArrowStyle,
  'startOffset' | 'endOffset' | 'collinearCurveDirection' | 'collinearCurveAmount'>>;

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

export function fieldRouteArrowEndpoints(
  segment: Pick<RouteSegment, 'from' | 'to' | 'fromBoundary' | 'toBoundary'>,
  canvas: { width: number; height: number },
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
  /** Quadratic shaft (`M … Q …`) for collinear detours; undefined for straight segments, which use x1/y1/x2/y2. */
  curvePath?: string;
  /** Control point of the visible quadratic curve in canvas units (curved segments only). */
  controlPoint?: Point;
};

function fmt(value: number) {
  return Number(value.toFixed(3));
}

/* ── Quadratic Bézier helpers (canvas units) ───────────────────────────── */

type Quad = { p0: Point; c: Point; p1: Point };

function lerp(a: Point, b: Point, t: number): Point {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function quadPoint(q: Quad, t: number): Point {
  return lerp(lerp(q.p0, q.c, t), lerp(q.c, q.p1, t), t);
}

/** de Casteljau split at t: returns the [0, t] and [t, 1] halves. */
function splitQuad(q: Quad, t: number): [Quad, Quad] {
  const a = lerp(q.p0, q.c, t), b = lerp(q.c, q.p1, t), m = lerp(a, b, t);
  return [{ p0: q.p0, c: a, p1: m }, { p0: m, c: b, p1: q.p1 }];
}

/** de Casteljau clip to [t0, t1]. */
function subQuad(q: Quad, t0: number, t1: number): Quad {
  const end = clamp(t1, 0, 1), start = clamp(Math.min(t0, end), 0, 1);
  const left = end >= 1 ? q : splitQuad(q, end)[0];
  if (start <= 0) return left;
  return splitQuad(left, start / end)[1];
}

function quadLengthTable(q: Quad, samples = 48) {
  const lengths = [0];
  let previous = q.p0, total = 0;
  for (let index = 1; index <= samples; index++) {
    const point = quadPoint(q, index / samples);
    total += Math.hypot(point.x - previous.x, point.y - previous.y);
    lengths.push(total);
    previous = point;
  }
  const paramAt = (length: number) => {
    if (length <= 0) return 0;
    if (length >= total) return 1;
    let index = 1;
    while (index < lengths.length && lengths[index] < length) index++;
    const before = lengths[index - 1], after = lengths[index];
    return (index - 1 + (after > before ? (length - before) / (after - before) : 0)) / samples;
  };
  return { total, paramAt };
}

function unit(vector: Point): Point | undefined {
  const length = Math.hypot(vector.x, vector.y);
  return length > 1e-9 ? { x: vector.x / length, y: vector.y / length } : undefined;
}

function insideArea(area: BoothHitArea, point: Point) {
  const polygon = boothHitPolygon(area);
  if (!polygon) {
    return point.x >= area.x && point.x <= area.x + area.width && point.y >= area.y && point.y <= area.y + area.height;
  }
  let side = 0;
  for (let index = 0; index < polygon.length; index++) {
    const start = polygon[index], end = polygon[(index + 1) % polygon.length];
    const value = cross({ x: end.x - start.x, y: end.y - start.y }, { x: point.x - start.x, y: point.y - start.y });
    if (Math.abs(value) < 1e-12) continue;
    const sign = Math.sign(value);
    if (side && sign !== side) return false;
    side = sign;
  }
  return true;
}

/** Parameter where the curve leaves a convex booth outline, searching from `inside` toward `outside`. */
function exitParameter(isInside: (t: number) => boolean, inside: number, outside: number): number | undefined {
  if (!isInside(inside)) return inside;
  if (isInside(outside)) return undefined;
  let a = inside, b = outside;
  for (let step = 0; step < 24; step++) {
    const middle = (a + b) / 2;
    if (isInside(middle)) a = middle;
    else b = middle;
  }
  return b;
}

export function fieldRouteCollinearCurveSign(direction: FieldRouteCollinearCurveDirection | undefined, autoSign: -1 | 1): -1 | 1 {
  return direction === 'up-left' ? -1 : direction === 'down-right' ? 1 : autoSign;
}

/**
 * Full center-to-center quadratic for a collinear detour, in canvas units, or null when the segment stays straight.
 * Arch height h is the curve's midpoint offset from the chord; since B(0.5) = 0.5·M + 0.5·C, the control point sits 2h from M.
 */
export function fieldRouteSegmentCurve(
  info: FieldRouteCollinearInfo,
  canvas: { width: number; height: number },
  scale: number,
  style: Pick<RouteSegmentShapeStyle, 'width' | 'collinearCurveDirection' | 'collinearCurveAmount'>,
): { p0: Point; control: Point; p1: Point; sign: -1 | 1; arch: number } | null {
  const amount = clamp(style.collinearCurveAmount ?? 0, 0, 100) / 100;
  if (!(amount > 0) || info.crossedCount <= 0) return null;
  const safeScale = scale || 1;
  const p0 = { x: info.from.x * canvas.width, y: info.from.y * canvas.height };
  const p1 = { x: info.to.x * canvas.width, y: info.to.y * canvas.height };
  const length = Math.hypot(p1.x - p0.x, p1.y - p0.y);
  if (length <= 1e-6) return null;
  const horizontal = info.axis === 'horizontal';
  let normal = { x: -(p1.y - p0.y) / length, y: (p1.x - p0.x) / length };
  if ((horizontal ? normal.y : normal.x) < 0) normal = { x: -normal.x, y: -normal.y };
  const sign = fieldRouteCollinearCurveSign(style.collinearCurveDirection, info.autoSign);

  // Lowest arch whose curve passes over every crossed booth: height at t is 4h·t(1-t).
  const acrossScale = horizontal ? canvas.height : canvas.width;
  const margin = (style.width + 6) / safeScale;
  const cap = Math.min(56 / safeScale, length * .32);
  let required = Math.min(cap, 10 / safeScale);
  for (const obstacle of info.obstacles) {
    const reach = (sign * obstacle.offset + obstacle.half) * acrossScale + margin;
    if (reach <= 0) continue;
    const t0 = clamp(obstacle.t0, .15, .85), t1 = clamp(obstacle.t1, .15, .85);
    required = Math.max(required, reach / (4 * Math.min(t0 * (1 - t0), t1 * (1 - t1))));
  }
  // 0–35 % eases up to the clearing arch; 35–100 % adds height up to the on-screen cap.
  const ceiling = Math.max(required * 1.6, cap);
  let arch = amount <= .35 ? required * amount / .35 : required + (ceiling - required) * (amount - .35) / .65;
  arch = Math.min(arch, length * .6);

  const middle = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
  const inset = 8;
  const control = {
    x: canvas.width > inset * 2 ? clamp(middle.x + normal.x * sign * 2 * arch, inset, canvas.width - inset) : middle.x + normal.x * sign * 2 * arch,
    y: canvas.height > inset * 2 ? clamp(middle.y + normal.y * sign * 2 * arch, inset, canvas.height - inset) : middle.y + normal.y * sign * 2 * arch,
  };
  arch = ((control.x - middle.x) * normal.x + (control.y - middle.y) * normal.y) * sign / 2;
  if (!(arch > 1e-3)) return null;
  return { p0, control, p1, sign, arch };
}

function curvedSegmentShapes(
  info: FieldRouteCollinearInfo,
  canvas: { width: number; height: number },
  scale: number,
  style: RouteSegmentShapeStyle,
): FieldRouteSegmentShapes | null {
  const curve = fieldRouteSegmentCurve(info, canvas, scale, style);
  if (!curve) return null;
  const safeScale = scale || 1;
  const full: Quad = { p0: curve.p0, c: curve.control, p1: curve.p1 };
  const normalized = (t: number) => {
    const point = quadPoint(full, t);
    return { x: point.x / canvas.width, y: point.y / canvas.height };
  };

  // Trim the center-to-center curve where it leaves the start booth and enters the end booth.
  const leave = exitParameter(t => insideArea(info.fromArea, normalized(t)), 0, .5);
  const enter = exitParameter(t => insideArea(info.toArea, normalized(t)), 1, .5);
  if (leave === undefined || enter === undefined || enter - leave <= 1e-4) return null;
  const between = subQuad(full, leave, enter);
  const betweenTable = quadLengthTable(between);

  // Booth offsets follow the curve, shrinking like straight segments when room runs out.
  const { arrowWidthPixels, arrowHeightPixels, capPixels, minShaftPixels, minArrowPixels } = fieldRouteArrowMetrics(style);
  const room = betweenTable.total - minArrowPixels * 1.3 / safeScale;
  if (room < 0) return null;
  const startOffset = (style.startOffset ?? 0) / safeScale, endOffset = (style.endOffset ?? 0) / safeScale;
  const totalOffset = startOffset + endOffset;
  const factor = totalOffset ? Math.min(1, room / totalOffset) : 1;
  const visible = subQuad(between, betweenTable.paramAt(startOffset * factor),
    betweenTable.paramAt(betweenTable.total - endOffset * factor));
  const visibleTable = quadLengthTable(visible);
  const length = visibleTable.total;
  if (length <= 1e-6) return null;

  const chord = unit({ x: visible.p1.x - visible.p0.x, y: visible.p1.y - visible.p0.y });
  if (!chord) return null;
  // Start cap follows T_start = C − P0, the arrowhead follows T_end = P1 − C.
  const startTangent = unit({ x: visible.c.x - visible.p0.x, y: visible.c.y - visible.p0.y }) ?? chord;
  const endTangent = unit({ x: visible.p1.x - visible.c.x, y: visible.p1.y - visible.c.y }) ?? chord;

  const rawArrowW = arrowWidthPixels / safeScale;
  const rawArrowH = arrowHeightPixels / safeScale;
  const rawCap = capPixels / safeScale;
  const rawMinShaft = minShaftPixels / safeScale;
  const requiredSpan = rawArrowW + rawCap + rawMinShaft;
  const fit = requiredSpan > 0 ? Math.min(1, length / requiredSpan) : 1;
  const arrowW = rawArrowW * fit;
  const arrowH = rawArrowH * fit;
  const cap = rawCap * fit;
  const strokeWidth = fit < 1 ? Math.max(0.75, style.width * fit) : style.width;

  const startAt = (along: number, across: number): Point => ({
    x: visible.p0.x + startTangent.x * along - startTangent.y * across,
    y: visible.p0.y + startTangent.y * along + startTangent.x * across,
  });
  const endAt = (back: number, across: number): Point => ({
    x: visible.p1.x - endTangent.x * back - endTangent.y * across,
    y: visible.p1.y - endTangent.y * back + endTangent.x * across,
  });

  let startCap: FieldRouteStartCapShape | undefined;
  let startInset = 0;
  if (style.startCap === 'circle' && cap > 0) {
    const r = cap * 0.5;
    const center = startAt(r, 0);
    startCap = { kind: 'circle', cx: center.x, cy: center.y, r };
    const rPx = r * safeScale;
    const halfStrokePx = strokeWidth * 0.5;
    const chordDxPx = halfStrokePx < rPx ? Math.sqrt(rPx * rPx - halfStrokePx * halfStrokePx) : 0;
    startInset = (rPx + chordDxPx) / safeScale;
  } else if (style.startCap === 'square' && cap > 0) {
    const half = cap * 0.5;
    const corners = [startAt(0, -half), startAt(cap, -half), startAt(cap, half), startAt(0, half)];
    startCap = { kind: 'square', points: corners.map(c => `${fmt(c.x)},${fmt(c.y)}`).join(' ') };
    startInset = cap;
  }

  let arrowHeadPath: string | undefined;
  let endInset = 0;
  if ((style.arrowHead === 'standard' || style.arrowHead === 'wide') && arrowW > 0) {
    const tip = visible.p1;
    const backLeft = endAt(arrowW, -arrowH / 2);
    const backRight = endAt(arrowW, arrowH / 2);
    if (style.arrowHead === 'standard') {
      const notch = endAt(arrowW * 0.75, 0);
      arrowHeadPath = `M${fmt(backLeft.x)} ${fmt(backLeft.y)}L${fmt(tip.x)} ${fmt(tip.y)}L${fmt(backRight.x)} ${fmt(backRight.y)}L${fmt(notch.x)} ${fmt(notch.y)}Z`;
    } else {
      arrowHeadPath = `M${fmt(backLeft.x)} ${fmt(backLeft.y)}L${fmt(tip.x)} ${fmt(tip.y)}L${fmt(backRight.x)} ${fmt(backRight.y)}Z`;
    }
    endInset = arrowW * 0.7;
  }

  // The shaft starts outside the start cap and ends inside the arrowhead's notch, never past the tip.
  const shaft = subQuad(visible, visibleTable.paramAt(startInset),
    visibleTable.paramAt(Math.max(startInset, length - endInset)));
  return {
    x1: shaft.p0.x,
    y1: shaft.p0.y,
    x2: shaft.p1.x,
    y2: shaft.p1.y,
    strokeWidth,
    fit,
    arrowHeadPath,
    tip: { x: visible.p1.x, y: visible.p1.y },
    startCap,
    curvePath: `M${fmt(shaft.p0.x)} ${fmt(shaft.p0.y)}Q${fmt(shaft.c.x)} ${fmt(shaft.c.y)} ${fmt(shaft.p1.x)} ${fmt(shaft.p1.y)}`,
    controlPoint: { x: visible.c.x, y: visible.c.y },
  };
}

/**
 * Segment shapes in canvas units. With a `curveContext` (a segment's `collinear` data) and a positive
 * `collinearCurveAmount`, the segment becomes a quadratic detour trimmed against both booth outlines and
 * the style's booth offsets; `endpoints` then only serve as the straight fallback when the curve has no room.
 */
export function fieldRouteSegmentShapes(
  endpoints: { from: Point; to: Point },
  canvas: { width: number; height: number },
  scale: number,
  style: RouteSegmentShapeStyle,
  curveContext?: FieldRouteCollinearInfo,
): FieldRouteSegmentShapes | null {
  if (curveContext && (style.collinearCurveAmount ?? 0) > 0) {
    const curved = curvedSegmentShapes(curveContext, canvas, scale, style);
    if (curved) return curved;
  }
  return straightSegmentShapes(endpoints, canvas, scale, style);
}

function straightSegmentShapes(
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
