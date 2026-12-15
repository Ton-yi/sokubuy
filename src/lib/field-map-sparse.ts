import { boothUnitsInBounds } from '../domain/booths.ts';
import type { BoothUnit } from '../domain/types.ts';
import type { FieldJoinedBooth } from './field-joined-booths.ts';
import type { LabelViewportBounds } from './map-label-culling.ts';

export const SPARSE_BOOTH_THRESHOLD = 200;
export const MAX_VISIBLE_EMPTY_BOOTHS = 1200;
const minimumCellPixels = 4;
/**
 * Minimum on-screen side (CSS px) for an empty booth cell drawn over a raster floorplan.
 * Below this, the cell's own label is unreadable and its mask/border only hides the
 * floorplan's native booth numbers, so the background is left unobstructed instead.
 */
export const MIN_BACKGROUND_EMPTY_CELL_PX = 18;

function cellScreenPixels(area: { width: number; height: number }, canvas: { width: number; height: number }, scale: number) {
  return Math.min(area.width * canvas.width, area.height * canvas.height) * scale;
}

/** Active booths too small to read over a floorplan switch to a hollow outline. */
export function isFieldMapLowZoomOutline(
  area: { width: number; height: number },
  canvas: { width: number; height: number },
  scale: number,
): boolean {
  return scale > 0 && cellScreenPixels(area, canvas, scale) < MIN_BACKGROUND_EMPTY_CELL_PX;
}

export function fieldBoothTaskCount(code: string, requestCount: (code: string) => number, joined?: FieldJoinedBooth) {
  const count = requestCount(code);
  if (count > 0 || !joined) return count;
  return requestCount(joined.halves[0].code) + requestCount(joined.halves[1].code);
}

/** Only pins bypass the viewport and LOD checks. Their visual priority never grants interaction. */
export function visibleFieldMapBooths(
  units: readonly BoothUnit[],
  partition: ReturnType<typeof partitionFieldMapBooths>,
  joinedByHalf: ReadonlyMap<string, FieldJoinedBooth>,
  canvas: { width: number; height: number },
  viewport: LabelViewportBounds | undefined,
  scale: number,
  options?: { hasBackground?: boolean },
): readonly BoothUnit[] {
  const { activeUnits, activeCodes, sparse } = partition;
  const hasBackground = options?.hasBackground === true;
  if ((sparse || hasBackground) && !(scale > 0)) return activeUnits;
  const bounds = viewport ? {
    x: viewport.minX / canvas.width, y: viewport.minY / canvas.height,
    width: (viewport.maxX - viewport.minX) / canvas.width, height: (viewport.maxY - viewport.minY) / canvas.height,
  } : { x: 0, y: 0, width: 1, height: 1 };
  const empty = new Set<BoothUnit>();
  for (const unit of boothUnitsInBounds(units, bounds)) {
    if (activeCodes.has(unit.code)) continue;
    const joined = joinedByHalf.get(unit.id);
    const area = joined?.area ?? unit.hitArea;
    if (hasBackground) {
      if (cellScreenPixels(area, canvas, scale) < MIN_BACKGROUND_EMPTY_CELL_PX) continue;
    } else if (sparse && cellScreenPixels(area, canvas, scale) < minimumCellPixels) continue;
    empty.add(joined?.halves[0] ?? unit);
  }
  if (hasBackground) {
    // Never tile-sample grey masks over a floorplan: its own numbers already show every region.
    return empty.size > MAX_VISIBLE_EMPTY_BOOTHS ? activeUnits : [...empty, ...activeUnits];
  }
  if (!sparse || empty.size <= MAX_VISIBLE_EMPTY_BOOTHS) return [...empty, ...activeUnits];

  // A representative per screen tile keeps all regions present at overview zoom.
  // Using a world-aligned grid avoids changing samples on every pan.
  const side = Math.floor(Math.sqrt(MAX_VISIBLE_EMPTY_BOOTHS)) - 1;
  const tiles = new Map<string, BoothUnit>();
  for (const unit of empty) {
    const area = joinedByHalf.get(unit.id)?.area ?? unit.hitArea;
    const x = Math.min(bounds.x + bounds.width, Math.max(bounds.x, area.x + area.width / 2));
    const y = Math.min(bounds.y + bounds.height, Math.max(bounds.y, area.y + area.height / 2));
    const key = Math.floor(x * side / bounds.width) + ':' + Math.floor(y * side / bounds.height);
    if (!tiles.has(key)) tiles.set(key, unit);
  }
  return [...tiles.values(), ...activeUnits];
}

export function partitionFieldMapBooths({
  units,
  published,
  joinedByHalf,
  isActive,
}: {
  units: readonly BoothUnit[];
  published: boolean;
  joinedByHalf?: ReadonlyMap<string, FieldJoinedBooth>;
  isActive: (code: string, unit: BoothUnit, joined?: FieldJoinedBooth) => boolean;
}): { sparse: boolean; activeUnits: BoothUnit[]; activeCodes: Set<string> } {
  const sparse = published && units.length > SPARSE_BOOTH_THRESHOLD;
  const activeUnits: BoothUnit[] = [];
  const activeCodes = new Set<string>();

  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    const joined = joinedByHalf?.get(unit.id);
    if (joined && unit.id !== joined.halves[0].id) continue;
    const code = joined?.code ?? unit.code;
    const active = published && (isActive(code, unit, joined) || joined?.halves.some(half => isActive(half.code, half)));
    if (!published || active) {
      activeUnits.push(unit);
    }
    if (active) {
      activeCodes.add(code);
      if (joined) {
        for (const half of joined.halves) activeCodes.add(half.code);
      }
    }
  }

  return { sparse, activeUnits, activeCodes };
}
