import { boothHitPolygon, hitTestBooth, type BoothUnit, type EventMapSnapshot } from '../domain/index.ts';
import type { Rect } from '../domain/types.ts';
import type { FieldJoinedBooth } from './field-joined-booths.ts';

/** Target touch box diameter in CSS px when zoomed out on small tasked booths. */
export const FIELD_MAP_HIT_TARGET_MIN_PX = 28;
/** Minimum outward edge forgiveness in CSS px even when zoomed in closely. */
export const FIELD_MAP_HIT_PAD_MIN_PX = 4;
/** Hard maximum outward expansion in CSS px so zoomed-out taps do not mis-trigger distant booths. */
export const FIELD_MAP_HIT_PAD_MAX_PX = 11;

export interface FieldMapBoothHitOptions {
  map: EventMapSnapshot;
  /** Normalized 0..1 map coordinate of the tap. */
  point: { x: number; y: number };
  /** Logical SVG canvas dimensions (e.g., 1000 x H). */
  canvas: { width: number; height: number };
  /** Screen CSS pixels per canvas unit (`camera.scale`). */
  scale: number;
  joinedByHalf: ReadonlyMap<string, FieldJoinedBooth>;
  selectable: (code: string) => boolean;
  /** Only expand hit boxes for tasked booths in live published mode (`published && !managed`). */
  expandForTasked: boolean;
  /** Returns true when the booth (or joined booth) has at least one task / active highlight. */
  isTasked: (code: string) => boolean;
  /** Optional pre-filtered candidate units (e.g., active/tasked booths) to avoid scanning 30k empty units. */
  candidateUnits?: readonly BoothUnit[];
}

export function fieldMapTaskedBoothPadPx(widthPx: number, heightPx: number): number {
  const shortest = Math.min(Math.max(0, widthPx), Math.max(0, heightPx));
  const desired = (FIELD_MAP_HIT_TARGET_MIN_PX - shortest) / 2;
  return Math.max(FIELD_MAP_HIT_PAD_MIN_PX, Math.min(FIELD_MAP_HIT_PAD_MAX_PX, desired));
}

function pointToRectDistancePx(px: number, py: number, left: number, top: number, right: number, bottom: number) {
  const dx = px < left ? left - px : px > right ? px - right : 0;
  const dy = py < top ? top - py : py > bottom ? py - bottom : 0;
  return Math.hypot(dx, dy);
}

function pointToSegmentDistancePx(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq <= 1e-12) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function pointInPolygon(px: number, py: number, vertices: readonly { x: number; y: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
    const xi = vertices[i].x;
    const yi = vertices[i].y;
    const xj = vertices[j].x;
    const yj = vertices[j].y;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointToPolygonDistancePx(px: number, py: number, vertices: readonly { x: number; y: number }[]): number {
  if (pointInPolygon(px, py, vertices)) return 0;
  let minDist = Infinity;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const dist = pointToSegmentDistancePx(px, py, a.x, a.y, b.x, b.y);
    if (dist < minDist) minDist = dist;
  }
  return minDist;
}

/**
 * Resolves a map tap to a selectable booth code.
 * 1. Exact geometric hit on any selectable booth always wins (zero accidental hijack between neighbors).
 * 2. In live field mode (`expandForTasked`), if the exact hit misses or lands on a non-interactive empty booth,
 *    falls back to the nearest tasked booth whose modest screen-space padded shape (`4–11px`) contains the tap.
 *    Diagonally split halves use exact triangle distance via `boothHitPolygon` so empty opposing halves are respected.
 */
export function hitTestFieldMapBooth(options: FieldMapBoothHitOptions): string | undefined {
  const {
    map, point, canvas, scale, joinedByHalf, selectable, expandForTasked, isTasked, candidateUnits,
  } = options;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;

  const exact = hitTestBooth(map, point);
  if (exact) {
    const exactCode = joinedByHalf.get(exact.id)?.code ?? exact.code;
    if (selectable(exactCode)) return exactCode;
  }

  if (!expandForTasked || !Number.isFinite(scale) || scale <= 0) return undefined;
  const widthPxScale = canvas.width * scale;
  const heightPxScale = canvas.height * scale;
  if (!Number.isFinite(widthPxScale) || !Number.isFinite(heightPxScale) || widthPxScale <= 0 || heightPxScale <= 0) {
    return undefined;
  }

  const px = point.x * widthPxScale;
  const py = point.y * heightPxScale;
  const units = candidateUnits ?? map.units;
  const seenCodes = new Set<string>();

  let bestCode: string | undefined;
  let bestEdgeDist = Infinity;
  let bestCenterDist = Infinity;

  for (let index = 0; index < units.length; index++) {
    const unit = units[index];
    const joined = joinedByHalf.get(unit.id);
    if (joined && unit.id !== joined.halves[0].id) continue;
    const code = joined?.code ?? unit.code;
    if (seenCodes.has(code)) continue;
    seenCodes.add(code);
    if (!isTasked(code) || !selectable(code)) continue;

    const area: Rect = joined?.area ?? unit.hitArea;
    const left = area.x * widthPxScale;
    const top = area.y * heightPxScale;
    const wPx = area.width * widthPxScale;
    const hPx = area.height * heightPxScale;
    const right = left + wPx;
    const bottom = top + hPx;
    const padPx = fieldMapTaskedBoothPadPx(wPx, hPx);

    // Quick AABB reject before exact edge/polygon distance
    if (px < left - padPx || px > right + padPx || py < top - padPx || py > bottom + padPx) continue;

    const polygon = !joined ? boothHitPolygon(unit.hitArea) : undefined;
    let edgeDist: number;
    let centerX: number;
    let centerY: number;
    if (polygon && polygon.length >= 3) {
      const screenPoly = polygon.map(v => ({ x: v.x * widthPxScale, y: v.y * heightPxScale }));
      edgeDist = pointToPolygonDistancePx(px, py, screenPoly);
      centerX = screenPoly.reduce((sum, v) => sum + v.x, 0) / screenPoly.length;
      centerY = screenPoly.reduce((sum, v) => sum + v.y, 0) / screenPoly.length;
    } else {
      edgeDist = pointToRectDistancePx(px, py, left, top, right, bottom);
      centerX = left + wPx / 2;
      centerY = top + hPx / 2;
    }
    if (edgeDist > padPx) continue;

    const centerDist = Math.hypot(px - centerX, py - centerY);
    if (edgeDist < bestEdgeDist - 1e-6 || (Math.abs(edgeDist - bestEdgeDist) <= 1e-6 && centerDist < bestCenterDist)) {
      bestCode = code;
      bestEdgeDist = edgeDist;
      bestCenterDist = centerDist;
    }
  }

  return bestCode;
}
