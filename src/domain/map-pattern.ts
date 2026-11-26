import { cellBoothSpan, occupiedBoothNumbers } from './booths.ts';
import { normalizeMapPrefix } from './map-order.ts';
import type { BoothCell, NumberingRule, Rect } from './types.ts';

type SplitRule = Pick<NumberingRule, 'splitNumbering'>;
type Point = { readonly x: number; readonly y: number };
export type MapPatternGeometry = {
  readonly axis: 'horizontal' | 'vertical';
  readonly delta: Point;
  readonly gap: number;
  /** Shared row/column coordinate after accounting for small hand-placement differences. */
  readonly alignment: number;
  /** Maximum accepted hand-placement difference in normalized map coordinates. */
  readonly tolerance: number;
};
export type MapBoothPattern = MapPatternGeometry & {
  readonly last: BoothCell;
  readonly numberStep: 1 | -1 | 2 | -2;
  readonly cellIds: readonly string[];
};
export type MapPatternIssue = 'too-few' | 'identity' | 'numbering' | 'prefix' | 'bounds' | 'size' | 'alignment' | 'spacing' | 'overlap';
export type MapPatternAnalysis = { readonly pattern: MapBoothPattern | null; readonly issue: MapPatternIssue | null };
type MapPatternGeometryAnalysis = { readonly pattern: MapPatternGeometry | null; readonly issue: MapPatternIssue | null };
const epsilon = 1e-9;
const mean = (values: readonly number[]) => values[0] + values.reduce((sum, value) => sum + value - values[0], 0) / values.length;
const spread = (values: readonly number[]) => Math.max(...values) - Math.min(...values);

function inCanvas(rect: Rect): boolean {
  return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0 &&
    rect.x >= -1e-9 && rect.y >= -1e-9 && rect.x + rect.width <= 1 + 1e-9 && rect.y + rect.height <= 1 + 1e-9;
}

function overlaps(a: Rect, b: Rect): boolean {
  return Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - 1e-9 &&
    Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - 1e-9;
}

export { inCanvas as isMapPatternRectOnCanvas, overlaps as mapPatternRectsOverlap };

export function analyzeMapPattern(cells: readonly BoothCell[], numbering?: SplitRule): MapPatternAnalysis {
  const fail = (issue: MapPatternIssue): MapPatternAnalysis => ({ pattern: null, issue });
  if (cells.length < 3) return fail('too-few');
  const [first, second] = cells;
  const last = cells[cells.length - 1];
  if (new Set(cells.map(cell => cell.id)).size !== cells.length || cells.some(cell => !cell.id.trim())) return fail('identity');
  if (cells.some(cell => !inCanvas(cell.geometry))) return fail('bounds');
  const prefix = normalizeMapPrefix(first.prefix);
  if (!prefix || cells.some(cell => normalizeMapPrefix(cell.prefix) !== prefix)) return fail('prefix');
  const span = cellBoothSpan(first, numbering);
  const numberStep = second.number > first.number ? span : span === 2 ? -2 : -1;
  if (!cells.every((cell, index) => cellBoothSpan(cell, numbering) === span &&
    occupiedBoothNumbers(cell, numbering).every(n => Number.isSafeInteger(n) && n >= 0) &&
    (index === 0 || cell.number - cells[index - 1].number === numberStep))) return fail('numbering');
  const geometry = fitPatternGeometry(cells.map(cell => cell.geometry), 'booth');
  if (!geometry.pattern) return { pattern: null, issue: geometry.issue };
  return { issue: null, pattern: { ...geometry.pattern, last, numberStep, cellIds: cells.map(cell => cell.id) } };
}

/** Fit the spacing and alignment of a row or column of group bounds in ascending axis order. */
export function analyzeMapGroupPatternGeometry(rectangles: readonly Rect[]): MapPatternGeometryAnalysis {
  if (rectangles.length < 3) return { pattern: null, issue: 'too-few' };
  if (rectangles.some(rectangle => !inCanvas(rectangle))) return { pattern: null, issue: 'bounds' };
  return fitPatternGeometry(rectangles, 'group');
}

function fitPatternGeometry(rectangles: readonly Rect[], kind: 'booth' | 'group'): MapPatternGeometryAnalysis {
  const fail = (issue: MapPatternIssue): MapPatternGeometryAnalysis => ({ pattern: null, issue });
  const sizeTolerance = Math.min(.001, Math.min(...rectangles.flatMap(rect => [rect.width, rect.height])) * .02);
  if (spread(rectangles.map(rect => rect.width)) > sizeTolerance + epsilon ||
    spread(rectangles.map(rect => rect.height)) > sizeTolerance + epsilon) return fail('size');
  // Hand-aligned groups have twice the allowance for position, with the same size check.
  const tolerance = kind === 'group' ? 2 * sizeTolerance : sizeTolerance;
  const xs = rectangles.map(rect => rect.x), ys = rectangles.map(rect => rect.y);
  const horizontal = spread(ys) <= tolerance + epsilon && spread(xs) > tolerance;
  const vertical = spread(xs) <= tolerance + epsilon && spread(ys) > tolerance;
  if (!horizontal && !vertical) return fail('alignment');
  const positions = horizontal ? xs : ys;
  const sizes = rectangles.map(rect => horizontal ? rect.width : rect.height);
  const step = kind === 'group' ? fitGroupPatternStep(positions, sizes, tolerance) : fitBoothPatternStep(positions, tolerance);
  if (step === null) return fail('spacing');
  if (rectangles.some((rect, index) => index > 0 && overlaps(rect, rectangles[index - 1]))) return fail('overlap');
  const gap = Math.abs(step) - sizes[sizes.length - 1];
  if (gap < -epsilon) return fail('overlap');
  return { issue: null, pattern: { axis: horizontal ? 'horizontal' : 'vertical', delta: { x: horizontal ? step : 0, y: vertical ? step : 0 }, gap: Math.max(0, gap),
    alignment: mean(horizontal ? ys : xs), tolerance } };
}

function fitGroupPatternStep(positions: readonly number[], sizes: readonly number[], tolerance: number): number | null {
  const gaps = positions.slice(1).map((position, index) => position - positions[index] - sizes[index]);
  const smallest = Math.min(...gaps), largest = Math.max(...gaps);
  if (largest - smallest > 2 * (tolerance + epsilon)) return null;
  // The midpoint minimizes the largest difference from an observed edge-to-edge gap.
  return (smallest + largest) / 2 + sizes[sizes.length - 1];
}

function fitBoothPatternStep(positions: readonly number[], tolerance: number): number | null {
  // Fit every selected point; a noisy first gap does not decide the whole row.
  const centerIndex = (positions.length - 1) / 2, centerPosition = mean(positions);
  let numerator = 0, denominator = 0;
  for (let index = 0; index < positions.length; index += 1) {
    numerator += (index - centerIndex) * (positions[index] - centerPosition);
    denominator += (index - centerIndex) ** 2;
  }
  const step = numerator / denominator;
  if (Math.abs(step) <= tolerance || !positions.every((position, index) =>
    Math.abs(position - (centerPosition + (index - centerIndex) * step)) <= tolerance + epsilon) ||
    !positions.slice(1).every((position, index) => Math.sign(position - positions[index]) === Math.sign(step) &&
      Math.abs(position - positions[index] - step) <= tolerance + epsilon)) return null;
  return step;
}

export function inferMapPattern(cells: readonly BoothCell[], numbering?: SplitRule): MapBoothPattern | null {
  return analyzeMapPattern(cells, numbering).pattern;
}

export function extrapolateMapPattern(pattern: MapBoothPattern, id: string, occupied: readonly BoothCell[] = [], numbering?: SplitRule): BoothCell | null {
  const number = pattern.last.number + pattern.numberStep;
  const geometry = { ...pattern.last.geometry,
    x: pattern.axis === 'vertical' ? pattern.alignment : pattern.last.geometry.x + pattern.delta.x,
    y: pattern.axis === 'horizontal' ? pattern.alignment : pattern.last.geometry.y + pattern.delta.y };
  const prefix = normalizeMapPrefix(pattern.last.prefix);
  const numbers = occupiedBoothNumbers({ number, split: pattern.last.split }, numbering);
  if (!id || number < 0 || !numbers.every(Number.isSafeInteger) || !inCanvas(geometry) || occupied.some(cell => cell.id === id ||
    (normalizeMapPrefix(cell.prefix) === prefix && occupiedBoothNumbers(cell, numbering).some(n => numbers.includes(n))) ||
    overlaps(cell.geometry, geometry))) return null;
  return { ...pattern.last, id, number, geometry: { ...geometry,
    x: Math.max(0, Math.min(1 - geometry.width, geometry.x)), y: Math.max(0, Math.min(1 - geometry.height, geometry.y)) } };
}

export function nextMapBoothNumber(cells: readonly BoothCell[], prefix: string, start = 1, numbering?: SplitRule,
  split: BoothCell['split'] = 'single'): number | null {
  if (!Number.isSafeInteger(start) || start < 0) return null;
  const canonical = normalizeMapPrefix(prefix);
  const used = new Set(cells.filter(cell => normalizeMapPrefix(cell.prefix) === canonical).flatMap(cell => occupiedBoothNumbers(cell, numbering)));
  const lastStart = Number.MAX_SAFE_INTEGER - (cellBoothSpan({ split }, numbering) - 1);
  for (let number = start; number <= lastStart; number += 1) {
    if (occupiedBoothNumbers({ number, split }, numbering).every(n => !used.has(n))) return number;
  }
  return null;
}

/** Search obstacle-edge placements from the preferred center, prioritizing the nearest position. */
export function nearestFreeMapRect(cells: readonly BoothCell[], size: Pick<Rect, 'width' | 'height'>, center: Point = { x: .5, y: .5 }): Rect | null {
  const { width, height } = size;
  if (![width, height, center.x, center.y].every(Number.isFinite) || width <= 0 || height <= 0 || width > 1 || height > 1) return null;
  const clampX = (x: number) => Math.min(1 - width, Math.max(0, x));
  const clampY = (y: number) => Math.min(1 - height, Math.max(0, y));
  const preferred = { x: clampX(center.x - width / 2), y: clampY(center.y - height / 2) };
  const queue: { x: number; y: number; distance: number }[] = [];
  const visited = new Set<string>();
  function enqueue(x: number, y: number) {
    x = clampX(x);
    y = clampY(y);
    const key = `${x.toPrecision(14)},${y.toPrecision(14)}`;
    if (visited.has(key)) return;
    visited.add(key);
    queue.push({ x, y, distance: (x - preferred.x) ** 2 + (y - preferred.y) ** 2 });
  }
  enqueue(preferred.x, preferred.y);
  while (queue.length) {
    queue.sort((a, b) => b.distance - a.distance || b.y - a.y || b.x - a.x);
    const point = queue.pop()!;
    const rect = { x: point.x, y: point.y, width, height };
    const collisions = cells.filter(cell => overlaps(rect, cell.geometry));
    if (!collisions.length) return rect;
    for (const { geometry } of collisions) {
      enqueue(geometry.x - width, point.y);
      enqueue(geometry.x + geometry.width, point.y);
      enqueue(point.x, geometry.y - height);
      enqueue(point.x, geometry.y + geometry.height);
    }
  }
  return null;
}

export function nearestFreePatternCell(cells: readonly BoothCell[], prototype: BoothCell, id: string, center?: Point, numbering?: SplitRule): BoothCell | null {
  if (!id || cells.some(cell => cell.id === id)) return null;
  const geometry = nearestFreeMapRect(cells, prototype.geometry, center);
  const number = nextMapBoothNumber(cells, prototype.prefix, prototype.number, numbering, prototype.split);
  return geometry && number !== null ? { ...prototype, id, number, geometry } : null;
}
