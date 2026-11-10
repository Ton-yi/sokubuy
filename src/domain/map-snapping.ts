import type { Rect } from './types.ts';

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export interface MapSnapGuide {
  readonly axis: 'x' | 'y';
  readonly value: number;
  readonly start: number;
  readonly end: number;
}
export interface MapSnapOptions {
  readonly mode: 'move' | 'resize';
  readonly handle?: ResizeHandle;
  /** Thresholds use map coordinates, so callers can keep the screen tolerance constant at any zoom. */
  readonly thresholdX: number;
  readonly thresholdY: number;
}

const EPSILON = 1e-9;
const MIN_SIZE = .005;
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
const finite = (value: number, fallback: number): number => Number.isFinite(value) ? value : fallback;

function boundedRect(rect: Rect): Rect {
  const width = clamp(finite(rect.width, MIN_SIZE), Number.EPSILON, 1);
  const height = clamp(finite(rect.height, MIN_SIZE), Number.EPSILON, 1);
  return { x: clamp(finite(rect.x, 0), 0, 1 - width), y: clamp(finite(rect.y, 0), 0, 1 - height), width, height };
}

/** Deltas are measured from the original drag rectangle, not from the previous pointer event. */
export function resizeRectFromHandle(rect: Rect, dx: number, dy: number, handle: ResizeHandle, min = MIN_SIZE): Rect {
  const original = boundedRect(rect);
  let left = original.x, top = original.y;
  let right = left + original.width, bottom = top + original.height;
  const minimum = clamp(finite(min, MIN_SIZE), Number.EPSILON, 1);
  const deltaX = finite(dx, 0), deltaY = finite(dy, 0);
  if (handle.includes('w')) left = clamp(left + deltaX, 0, right - Math.min(minimum, right));
  if (handle.includes('e')) right = clamp(right + deltaX, left + Math.min(minimum, 1 - left), 1);
  if (handle.includes('n')) top = clamp(top + deltaY, 0, bottom - Math.min(minimum, bottom));
  if (handle.includes('s')) bottom = clamp(bottom + deltaY, top + Math.min(minimum, 1 - top), 1);
  const changesWidth = (handle.includes('w') || handle.includes('e')) && deltaX !== 0;
  const changesHeight = (handle.includes('n') || handle.includes('s')) && deltaY !== 0;
  return {
    x: changesWidth ? left : original.x,
    y: changesHeight ? top : original.y,
    width: changesWidth ? right - left : original.width,
    height: changesHeight ? bottom - top : original.height,
  };
}

type SnapCandidate = {
  readonly delta: number;
  readonly value: number;
  readonly reference: Rect;
  readonly priority: number;
};

function closestCandidate(candidates: readonly SnapCandidate[], threshold: number, valid: (delta: number) => boolean): SnapCandidate | undefined {
  let best: SnapCandidate | undefined;
  const tolerance = Math.max(0, finite(threshold, 0));
  for (const candidate of candidates) {
    const distance = Math.abs(candidate.delta);
    if (distance > tolerance + EPSILON || !valid(candidate.delta)) continue;
    if (!best || distance < Math.abs(best.delta) - EPSILON ||
      (Math.abs(distance - Math.abs(best.delta)) <= EPSILON && candidate.priority < best.priority)) best = candidate;
  }
  return best;
}

function candidatesForAxis(rect: Rect, others: readonly Rect[], axis: 'x' | 'y', options: MapSnapOptions): SnapCandidate[] {
  const sizeKey = axis === 'x' ? 'width' : 'height';
  const start = rect[axis], size = rect[sizeKey], end = start + size;
  const handle = options.handle ?? 'se';
  const backwards = handle.includes(axis === 'x' ? 'w' : 'n');
  const forwards = handle.includes(axis === 'x' ? 'e' : 's');
  if (options.mode === 'resize' && !backwards && !forwards) return [];
  const candidates: SnapCandidate[] = [];
  for (const reference of others) {
    const otherStart = reference[axis], otherSize = reference[sizeKey], otherEnd = otherStart + otherSize;
    if (options.mode === 'move') {
      // Edge-to-edge includes adjacency; centers align only with other centers.
      for (const own of [start, end]) for (const target of [otherStart, otherEnd]) {
        candidates.push({ delta: target - own, value: target, reference, priority: 0 });
      }
      const center = otherStart + otherSize / 2;
      candidates.push({ delta: center - (start + size / 2), value: center, reference, priority: 1 });
    } else {
      const moving = backwards ? start : end;
      for (const target of [otherStart, otherEnd, otherStart + otherSize / 2]) {
        candidates.push({ delta: target - moving, value: target, reference, priority: target === otherStart || target === otherEnd ? 0 : 1 });
      }
      // Matching size changes only the moving edge; the opposite edge stays anchored.
      const target = backwards ? end - otherSize : start + otherSize;
      candidates.push({ delta: target - moving, value: target, reference, priority: 2 });
    }
  }
  return candidates;
}

/** Exclude selected cells from `others`; groups can pass their rectangular bounds as `rect`. */
export function snapMapRect(rect: Rect, others: readonly Rect[], options: MapSnapOptions): { rect: Rect; guides: readonly MapSnapGuide[] } {
  const original = boundedRect(rect);
  const references = others.filter(other => [other.x, other.y, other.width, other.height].every(Number.isFinite) && other.width > 0 && other.height > 0);
  const handle = options.handle ?? 'se';
  const validDelta = (axis: 'x' | 'y', delta: number): boolean => {
    const size = original[axis === 'x' ? 'width' : 'height'];
    const start = original[axis];
    if (options.mode === 'move') return start + delta >= -EPSILON && start + size + delta <= 1 + EPSILON;
    const backwards = handle.includes(axis === 'x' ? 'w' : 'n');
    const length = backwards ? size - delta : size + delta;
    return length >= Math.min(MIN_SIZE, size) - EPSILON &&
      (backwards ? start + delta >= -EPSILON : start + size + delta <= 1 + EPSILON);
  };
  const xSnap = closestCandidate(candidatesForAxis(original, references, 'x', options), options.thresholdX, delta => validDelta('x', delta));
  const ySnap = closestCandidate(candidatesForAxis(original, references, 'y', options), options.thresholdY, delta => validDelta('y', delta));
  const dx = xSnap?.delta ?? 0, dy = ySnap?.delta ?? 0;
  let result: Rect;
  if (options.mode === 'move') {
    result = { ...original, x: clamp(original.x + dx, 0, 1 - original.width), y: clamp(original.y + dy, 0, 1 - original.height) };
  } else {
    result = resizeRectFromHandle(original, dx, dy, handle, Math.min(MIN_SIZE, original.width, original.height));
  }
  const guides: MapSnapGuide[] = [];
  if (xSnap) guides.push({ axis: 'x', value: xSnap.value, start: Math.min(result.y, xSnap.reference.y), end: Math.max(result.y + result.height, xSnap.reference.y + xSnap.reference.height) });
  if (ySnap) guides.push({ axis: 'y', value: ySnap.value, start: Math.min(result.x, ySnap.reference.x), end: Math.max(result.x + result.width, ySnap.reference.x + ySnap.reference.width) });
  return { rect: result, guides };
}
