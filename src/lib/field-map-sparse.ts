import { boothHitPolygon } from '../domain/booths.ts';
import type { BoothUnit } from '../domain/types.ts';
import type { FieldJoinedBooth } from './field-joined-booths.ts';

export const SPARSE_BOOTH_THRESHOLD = 200;

function roundSvgCoord(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Collapses all booth cell outlines into a single static SVG `<path>` `d` string
 * so 5,000+ empty booths mount 1 DOM node instead of 10,000+ `<g>/<rect>` nodes.
 */
export function buildEmptyBoothGridPath(units: readonly BoothUnit[], width: number, height: number): string {
  if (!units.length) return '';
  const parts = new Array<string>(units.length);
  for (let i = 0; i < units.length; i++) {
    const area = units[i].hitArea;
    const polygon = boothHitPolygon(area);
    if (polygon) {
      parts[i] = `M${roundSvgCoord(polygon[0].x * width)} ${roundSvgCoord(polygon[0].y * height)}`
        + `L${roundSvgCoord(polygon[1].x * width)} ${roundSvgCoord(polygon[1].y * height)}`
        + `L${roundSvgCoord(polygon[2].x * width)} ${roundSvgCoord(polygon[2].y * height)}Z`;
    } else {
      const x = roundSvgCoord(area.x * width);
      const y = roundSvgCoord(area.y * height);
      const w = roundSvgCoord(area.width * width);
      const h = roundSvgCoord(area.height * height);
      const negW = roundSvgCoord(-area.width * width);
      parts[i] = `M${x} ${y}h${w}v${h}h${negW}Z`;
    }
  }
  return parts.join('');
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
    const active = Boolean(joined) || isActive(code, unit, joined);
    if (!sparse || active) {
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
