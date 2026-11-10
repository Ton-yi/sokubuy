import { compareMapBoothCells, normalizeMapPrefix } from './map-order.ts';
import { inferMapPattern } from './map-pattern.ts';
import type { BoothCell, Rect } from './types.ts';

export type MapPatternFillInput = {
  readonly cells: readonly BoothCell[];
  readonly selectedIds: readonly string[];
  /** Pointer displacement measured in normalized map coordinates. */
  readonly delta: { readonly x: number; readonly y: number };
  readonly makeId: (index: number) => string;
  readonly max?: number;
};

const tolerance = 1e-9;

function overlaps(a: Rect, b: Rect): boolean {
  return Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - tolerance &&
    Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - tolerance;
}

/**
 * Extend from the edge facing the drag, while numbers always continue upward
 * from the selected sequence. Drag direction controls placement only; an
 * unrelated booth elsewhere on the map does not change the starting number.
 */
export function planMapPatternFill({ cells, selectedIds, delta, makeId, max = 200 }: MapPatternFillInput): readonly BoothCell[] {
  if (![delta.x, delta.y].every(Number.isFinite)) return [];
  const ids = new Set(selectedIds);
  const selected = cells.filter(cell => ids.has(cell.id)).sort(compareMapBoothCells);
  if (selected.length !== ids.size) return [];
  const pattern = inferMapPattern(selected);
  if (!pattern) return [];
  const axis = pattern.axis === 'horizontal' ? 'x' : 'y';
  const displacement = delta[axis];
  const direction = Math.sign(displacement);
  const step = Math.abs(pattern.delta[axis]);
  const limit = Number.isFinite(max) ? Math.max(0, Math.min(200, Math.floor(max))) : 0;
  // Tiny pointer/layout differences should not make the last preview cell flicker
  // in and out at an otherwise complete spatial step.
  const count = Math.min(limit, Math.floor((Math.abs(displacement) + Math.min(pattern.tolerance, step * .01) + tolerance) / step));
  if (!direction || count < 1) return [];

  const edge = selected.reduce((current, cell) => direction * cell.geometry[axis] > direction * current.geometry[axis] ? cell : current);
  const lastNumber = Math.max(...selected.map(cell => cell.number));
  const prefix = normalizeMapPrefix(edge.prefix);
  const usedNumbers = new Set(cells.filter(cell => normalizeMapPrefix(cell.prefix) === prefix).map(cell => cell.number));
  const usedIds = new Set(cells.map(cell => cell.id));
  const result: BoothCell[] = [];
  for (let index = 1; index <= count; index += 1) {
    const number = lastNumber + index;
    const coordinate = edge.geometry[axis] + direction * step * index;
    const geometry = { ...pattern.last.geometry, [axis]: coordinate,
      [axis === 'x' ? 'y' : 'x']: pattern.alignment };
    if (!Number.isSafeInteger(number) || number < 0 || usedNumbers.has(number) ||
      geometry.x < -tolerance || geometry.y < -tolerance ||
      geometry.x + geometry.width > 1 + tolerance || geometry.y + geometry.height > 1 + tolerance ||
      [...cells, ...result].some(cell => overlaps(cell.geometry, geometry))) break;
    const id = makeId(result.length);
    if (!id.trim() || usedIds.has(id)) break;
    usedIds.add(id);
    usedNumbers.add(number);
    result.push({ ...pattern.last, id, prefix, number, geometry: {
      ...geometry,
      x: Math.max(0, Math.min(1 - geometry.width, geometry.x)),
      y: Math.max(0, Math.min(1 - geometry.height, geometry.y)),
    } });
  }
  return result;
}
