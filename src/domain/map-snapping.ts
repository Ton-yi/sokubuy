import { mapGroupBounds, type MapBoothGroup } from './map-groups.ts';
import type { BoothCell, Rect } from './types.ts';

export type ResizeHandle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export interface MapSnapGuide {
  readonly axis: 'x' | 'y';
  readonly value: number;
  readonly start: number;
  readonly end: number;
  /** Spacing guides join the two facing edges instead of extending an alignment edge. */
  readonly kind?: 'spacing';
  readonly gap?: number;
}
export interface MapSnapOptions {
  readonly mode: 'move' | 'resize';
  readonly handle?: ResizeHandle;
  /** Thresholds use map coordinates, so callers can keep the screen tolerance constant at any zoom. */
  readonly thresholdX: number;
  readonly thresholdY: number;
  /** Unselected group bounds that can define equal gaps when moving an entire group. */
  readonly spacingGroups?: readonly Rect[];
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
  readonly spacing?: { readonly guides: readonly MapSnapGuide[]; readonly obstacles: readonly Rect[] };
};

function closestCandidate(candidates: readonly SnapCandidate[], threshold: number, valid: (candidate: SnapCandidate) => boolean): SnapCandidate | undefined {
  let best: SnapCandidate | undefined;
  const tolerance = Math.max(0, finite(threshold, 0));
  for (const candidate of candidates) {
    const distance = Math.abs(candidate.delta);
    if (distance > tolerance + EPSILON || !valid(candidate)) continue;
    if (!best || distance < Math.abs(best.delta) - EPSILON ||
      (Math.abs(distance - Math.abs(best.delta)) <= EPSILON && candidate.priority < best.priority)) best = candidate;
  }
  return best;
}

function overlaps(a: Rect, b: Rect): boolean {
  return Math.max(a.x, b.x) < Math.min(a.x + a.width, b.x + b.width) - EPSILON &&
    Math.max(a.y, b.y) < Math.min(a.y + a.height, b.y + b.height) - EPSILON;
}

/** A common edge or center must actually be on the same row/column, not elsewhere on the map. */
function sameLane(a: Rect, b: Rect, axis: 'x' | 'y', threshold: number): boolean {
  const cross = axis === 'x' ? 'y' : 'x', size = axis === 'x' ? 'height' : 'width';
  const overlap = Math.min(a[cross] + a[size], b[cross] + b[size]) - Math.max(a[cross], b[cross]);
  if (overlap <= EPSILON) return false;
  const tolerance = Math.max(EPSILON, threshold);
  return Math.abs(a[cross] - b[cross]) <= tolerance ||
    Math.abs(a[cross] + a[size] - b[cross] - b[size]) <= tolerance ||
    Math.abs(a[cross] + a[size] / 2 - b[cross] - b[size] / 2) <= tolerance;
}

function spacingCandidates(rect: Rect, references: readonly Rect[], axis: 'x' | 'y', options: MapSnapOptions,
  obstacles: readonly Rect[], priority: number): SnapCandidate[] {
  const size = axis === 'x' ? 'width' : 'height';
  const cross = axis === 'x' ? 'y' : 'x', crossSize = axis === 'x' ? 'height' : 'width';
  const crossThreshold = axis === 'x' ? options.thresholdY : options.thresholdX;
  const threshold = Math.max(0, finite(axis === 'x' ? options.thresholdX : options.thresholdY, 0));
  const lane = references.filter(other => sameLane(rect, other, axis, crossThreshold))
    .sort((a, b) => a[axis] - b[axis] || a[size] - b[size] || a[cross] - b[cross]);
  const candidates: SnapCandidate[] = [];
  for (let index = 1; index < lane.length; index += 1) {
    const before = lane[index - 1], after = lane[index];
    if (!sameLane(before, after, axis, crossThreshold)) continue;
    const gap = after[axis] - before[axis] - before[size];
    // Edge adjacency already has its own alignment snap. Overlapping rows cannot define a gap.
    if (gap <= EPSILON) continue;
    const lineValue = (Math.max(before[cross], after[cross], rect[cross]) +
      Math.min(before[cross] + before[crossSize], after[cross] + after[crossSize], rect[cross] + rect[crossSize])) / 2;
    const referenceGuide: MapSnapGuide = { kind: 'spacing', gap, axis: cross, value: lineValue,
      start: before[axis] + before[size], end: after[axis] };
    for (const side of ['before', 'after'] as const) {
      const target = side === 'before' ? before[axis] - gap - rect[size] : after[axis] + after[size] + gap;
      if (Math.abs(target - rect[axis]) > threshold + EPSILON || target < -EPSILON || target + rect[size] > 1 + EPSILON) continue;
      const moved = { ...rect, [axis]: target };
      if (obstacles.some(other => overlaps(moved, other))) continue;
      const addedGuide: MapSnapGuide = { kind: 'spacing', gap, axis: cross, value: lineValue,
        start: side === 'before' ? target + rect[size] : after[axis] + after[size],
        end: side === 'before' ? before[axis] : target };
      candidates.push({ delta: target - rect[axis], value: target, reference: side === 'before' ? before : after,
        priority, spacing: { guides: [referenceGuide, addedGuide], obstacles } });
    }
    // When inserting between two existing booths, equalize the two remaining
    // edge gaps after subtracting the dragged booth/group's own size.
    const insetGap = (gap - rect[size]) / 2;
    const target = before[axis] + before[size] + insetGap;
    if (insetGap >= -EPSILON && Math.abs(target - rect[axis]) <= threshold + EPSILON &&
      target >= -EPSILON && target + rect[size] <= 1 + EPSILON &&
      !obstacles.some(other => overlaps({ ...rect, [axis]: target }, other))) {
      const shared: Omit<MapSnapGuide, 'start' | 'end'> = { kind: 'spacing', gap: Math.max(0, insetGap), axis: cross, value: lineValue };
      candidates.push({ delta: target - rect[axis], value: target, reference: before, priority, spacing: { obstacles,
        guides: [{ ...shared, start: before[axis] + before[size], end: target },
          { ...shared, start: target + rect[size], end: after[axis] }] } });
    }
  }
  return candidates;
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

/** Snapshot bounds of the groups that will stay stationary during the gesture. */
export function mapGroupSnapReferences(cells: readonly BoothCell[], groups: readonly MapBoothGroup[], movingCellIds: readonly string[]): readonly Rect[] {
  const moving = new Set(movingCellIds);
  const byId = new Map(cells.map(cell => [cell.id, cell]));
  return groups.flatMap(group => {
    if (group.cellIds.some(id => moving.has(id))) return [];
    const members = group.cellIds.flatMap(id => {
      const cell = byId.get(id);
      return cell ? [cell] : [];
    });
    if (members.length < 2 || members.length !== group.cellIds.length) return [];
    const bounds = mapGroupBounds(members, group.cellIds);
    return bounds ? [bounds] : [];
  });
}

function validReference(rect: Rect): boolean {
  return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.width > 0 && rect.height > 0;
}

/** Exclude selected cells from `others`; groups can pass their rectangular bounds as `rect`. */
export function snapMapRect(rect: Rect, others: readonly Rect[], options: MapSnapOptions): { rect: Rect; guides: readonly MapSnapGuide[] } {
  const original = boundedRect(rect);
  const references = others.filter(validReference);
  const groupReferences = options.mode === 'move' ? (options.spacingGroups ?? []).filter(validReference) : [];
  const groupObstacles = groupReferences.length >= 2 ? [...references, ...groupReferences] : references;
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
  function snapAxis(axis: 'x' | 'y') {
    const candidates = candidatesForAxis(original, references, axis, options);
    if (options.mode === 'move') {
      candidates.push(...spacingCandidates(original, references, axis, options, references, 2));
      if (groupReferences.length >= 2) {
        candidates.push(...spacingCandidates(original, groupReferences, axis, options, groupObstacles, -1));
      }
    }
    return closestCandidate(candidates, axis === 'x' ? options.thresholdX : options.thresholdY, candidate => validDelta(axis, candidate.delta));
  }
  let xSnap = snapAxis('x'), ySnap = snapAxis('y');
  if (xSnap?.spacing || ySnap?.spacing) {
    const combined = { ...original, x: original.x + (xSnap?.delta ?? 0), y: original.y + (ySnap?.delta ?? 0) };
    if (xSnap?.spacing?.obstacles.some(other => overlaps(combined, other))) xSnap = undefined;
    if (ySnap?.spacing?.obstacles.some(other => overlaps(combined, other))) ySnap = undefined;
  }
  const dx = xSnap?.delta ?? 0, dy = ySnap?.delta ?? 0;
  let result: Rect;
  if (options.mode === 'move') {
    result = { ...original, x: clamp(original.x + dx, 0, 1 - original.width), y: clamp(original.y + dy, 0, 1 - original.height) };
  } else {
    result = resizeRectFromHandle(original, dx, dy, handle, Math.min(MIN_SIZE, original.width, original.height));
  }
  const guides: MapSnapGuide[] = [];
  if (xSnap?.spacing) guides.push(...xSnap.spacing.guides);
  else if (xSnap) guides.push({ axis: 'x', value: xSnap.value, start: Math.min(result.y, xSnap.reference.y), end: Math.max(result.y + result.height, xSnap.reference.y + xSnap.reference.height) });
  if (ySnap?.spacing) guides.push(...ySnap.spacing.guides);
  else if (ySnap) guides.push({ axis: 'y', value: ySnap.value, start: Math.min(result.x, ySnap.reference.x), end: Math.max(result.x + result.width, ySnap.reference.x + ySnap.reference.width) });
  return { rect: result, guides };
}
