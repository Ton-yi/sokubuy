import { occupiedBoothNumbers } from './booths.ts';
import { compareMapBoothCells, normalizeMapPrefix } from './map-order.ts';
import { inferMapPattern, mapPatternRectsOverlap } from './map-pattern.ts';
import type { BoothCell, NumberingRule } from './types.ts';

export type MapPatternFillInput = {
  readonly cells: readonly BoothCell[];
  readonly selectedIds: readonly string[];
  /** Pointer displacement measured in normalized map coordinates. */
  readonly delta: { readonly x: number; readonly y: number };
  readonly makeId: (index: number) => string;
  readonly max?: number;
  readonly numbering?: Pick<NumberingRule, 'splitNumbering'>;
};

const tolerance = 1e-9;

export function mapPatternFillSteps(displacement: number, step: number, patternTolerance: number, max = 200): number {
  if (!displacement || !Number.isFinite(displacement) || !Number.isFinite(step) || step <= 0) return 0;
  const limit = Number.isFinite(max) ? Math.max(0, Math.min(200, Math.floor(max))) : 0;
  // A small tolerance keeps the last preview from flickering at a complete step.
  return Math.min(limit, Math.floor((Math.abs(displacement) + Math.min(patternTolerance, step * .01) + tolerance) / step));
}

/**
 * Extend from the edge facing the drag, while numbers always continue upward
 * from the selected sequence. Drag direction controls placement only; an
 * unrelated booth elsewhere on the map does not change the starting number.
 */
export function planMapPatternFill({ cells, selectedIds, delta, makeId, numbering, max = 200 }: MapPatternFillInput): readonly BoothCell[] {
  if (![delta.x, delta.y].every(Number.isFinite)) return [];
  const ids = new Set(selectedIds);
  const selected = cells.filter(cell => ids.has(cell.id)).sort(compareMapBoothCells);
  if (selected.length !== ids.size) return [];
  const pattern = inferMapPattern(selected, numbering);
  if (!pattern) return [];
  const axis = pattern.axis === 'horizontal' ? 'x' : 'y';
  const displacement = delta[axis];
  const direction = Math.sign(displacement);
  const step = Math.abs(pattern.delta[axis]);
  const count = mapPatternFillSteps(displacement, step, pattern.tolerance, max);
  if (!direction || count < 1) return [];

  const edge = selected.reduce((current, cell) => direction * cell.geometry[axis] > direction * current.geometry[axis] ? cell : current);
  const lastNumber = Math.max(...selected.map(cell => cell.number));
  const prefix = normalizeMapPrefix(edge.prefix);
  const usedNumbers = new Set(cells.filter(cell => normalizeMapPrefix(cell.prefix) === prefix).flatMap(cell => occupiedBoothNumbers(cell, numbering)));
  const usedIds = new Set(cells.map(cell => cell.id));
  const result: BoothCell[] = [];
  for (let index = 1; index <= count; index += 1) {
    const number = lastNumber + index * Math.abs(pattern.numberStep);
    const numbers = occupiedBoothNumbers({ number, split: pattern.last.split }, numbering);
    const coordinate = edge.geometry[axis] + direction * step * index;
    const geometry = { ...pattern.last.geometry, [axis]: coordinate,
      [axis === 'x' ? 'y' : 'x']: pattern.alignment };
    if (number < 0 || numbers.some(n => !Number.isSafeInteger(n) || usedNumbers.has(n)) ||
      geometry.x < -tolerance || geometry.y < -tolerance ||
      geometry.x + geometry.width > 1 + tolerance || geometry.y + geometry.height > 1 + tolerance ||
      [...cells, ...result].some(cell => mapPatternRectsOverlap(cell.geometry, geometry))) break;
    const id = makeId(result.length);
    if (!id.trim() || usedIds.has(id)) break;
    usedIds.add(id);
    numbers.forEach(n => usedNumbers.add(n));
    result.push({ ...pattern.last, id, prefix, number, geometry: {
      ...geometry,
      x: Math.max(0, Math.min(1 - geometry.width, geometry.x)),
      y: Math.max(0, Math.min(1 - geometry.height, geometry.y)),
    } });
  }
  return result;
}
