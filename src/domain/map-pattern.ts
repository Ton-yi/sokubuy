import { normalizeMapPrefix } from './map-order.ts';
import type { BoothCell, Rect } from './types.ts';

type Point = { readonly x: number; readonly y: number };
export type MapBoothPattern = {
  readonly axis: 'horizontal' | 'vertical';
  readonly delta: Point;
  readonly gap: number;
  readonly last: BoothCell;
  readonly numberStep: 1 | -1;
  readonly cellIds: readonly string[];
};
const tolerance = 1e-6;
const close = (a: number, b: number) => Math.abs(a - b) <= tolerance;

function inCanvas(rect: Rect): boolean {
  return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0 &&
    rect.x >= -1e-9 && rect.y >= -1e-9 && rect.x + rect.width <= 1 + 1e-9 && rect.y + rect.height <= 1 + 1e-9;
}

function overlaps(a: Rect, b: Rect): boolean {
  return Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - 1e-9 &&
    Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - 1e-9;
}

export function inferMapPattern(cells: readonly BoothCell[]): MapBoothPattern | null {
  if (cells.length < 3) return null;
  const [first, second] = cells;
  const last = cells[cells.length - 1];
  const prefix = normalizeMapPrefix(first.prefix);
  const numberStep = second.number - first.number;
  if ((numberStep !== 1 && numberStep !== -1) || new Set(cells.map(cell => cell.id)).size !== cells.length ||
    !cells.every((cell, index) => Number.isSafeInteger(cell.number) && cell.number >= 0 && inCanvas(cell.geometry) &&
      (index === 0 || cell.number - cells[index - 1].number === numberStep) && normalizeMapPrefix(cell.prefix) === prefix && close(cell.geometry.width, first.geometry.width) &&
      close(cell.geometry.height, first.geometry.height) && cell.split === first.split && cell.splitDirection === first.splitDirection &&
      Boolean(cell.splitReversed) === Boolean(first.splitReversed))) return null;
  const dx = second.geometry.x - first.geometry.x;
  const dy = second.geometry.y - first.geometry.y;
  const horizontal = close(dy, 0) && Math.abs(dx) > tolerance;
  const vertical = close(dx, 0) && Math.abs(dy) > tolerance;
  if ((!horizontal && !vertical) || !cells.slice(1).every((cell, index) => close(cell.geometry.x - cells[index].geometry.x, dx) &&
    close(cell.geometry.y - cells[index].geometry.y, dy))) return null;
  const gap = horizontal ? Math.abs(dx) - first.geometry.width : Math.abs(dy) - first.geometry.height;
  if (gap < -tolerance) return null;
  return { axis: horizontal ? 'horizontal' : 'vertical', delta: { x: horizontal ? dx : 0, y: vertical ? dy : 0 }, gap: Math.max(0, gap),
    last, numberStep, cellIds: cells.map(cell => cell.id) };
}

export function extrapolateMapPattern(pattern: MapBoothPattern, id: string, occupied: readonly BoothCell[] = []): BoothCell | null {
  const number = pattern.last.number + pattern.numberStep;
  const geometry = { ...pattern.last.geometry, x: pattern.last.geometry.x + pattern.delta.x, y: pattern.last.geometry.y + pattern.delta.y };
  const prefix = normalizeMapPrefix(pattern.last.prefix);
  if (!id || !Number.isSafeInteger(number) || number < 0 || !inCanvas(geometry) || occupied.some(cell => cell.id === id ||
    (normalizeMapPrefix(cell.prefix) === prefix && cell.number === number) || overlaps(cell.geometry, geometry))) return null;
  return { ...pattern.last, id, number, geometry: { ...geometry,
    x: Math.max(0, Math.min(1 - geometry.width, geometry.x)), y: Math.max(0, Math.min(1 - geometry.height, geometry.y)) } };
}

export function nextMapBoothNumber(cells: readonly BoothCell[], prefix: string, start = 1): number | null {
  if (!Number.isSafeInteger(start) || start < 0) return null;
  const canonical = normalizeMapPrefix(prefix);
  const used = new Set(cells.filter(cell => normalizeMapPrefix(cell.prefix) === canonical).map(cell => cell.number));
  let number = start;
  while (used.has(number) && number < Number.MAX_SAFE_INTEGER) number += 1;
  return used.has(number) ? null : number;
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

export function nearestFreePatternCell(cells: readonly BoothCell[], prototype: BoothCell, id: string, center?: Point): BoothCell | null {
  if (!id || cells.some(cell => cell.id === id)) return null;
  const geometry = nearestFreeMapRect(cells, prototype.geometry, center);
  const number = nextMapBoothNumber(cells, prototype.prefix, prototype.number);
  return geometry && number !== null ? { ...prototype, id, number, geometry } : null;
}
