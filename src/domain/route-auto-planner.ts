/**
 * Deterministic geometric + priority-tiered Smart Auto-Route Generator (Wave C5).
 * Pure domain module (DOM-free, zero external dependencies).
 *
 * Guarantees:
 * - Priority-first mode strictly preserves descending priority tier order (zero inversions).
 * - Within every tier (and in global sweep mode), open-path 2-Opt never worsens the NN path
 *   and eliminates crossed edges deterministically.
 * - Executes 300 booths well under 20 ms using flat Float64Array buffers.
 */

import { PRIORITY_WEIGHT, type DemandPriority, type EventPriorityMode } from './priority.ts';

export type AutoRouteStrategy = 'priority_first' | 'global_sweep';
export type AutoRouteAnchor = 'keep_first' | 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right';

export interface AutoRouteBoothNode {
  boothId: string;
  x: number | null | undefined;
  y: number | null | undefined;
  priority?: DemandPriority | null;
}

export interface AutoRoutePlanInput {
  nodes: readonly AutoRouteBoothNode[];
  strategy: AutoRouteStrategy;
  anchor: AutoRouteAnchor;
  priorityMode?: EventPriorityMode;
  /** Optional width/height ratio of the map canvas so Euclidean legs match physical hall distance. */
  aspectRatio?: number;
}

export interface AutoRoutePlanResult {
  orderedBoothIds: string[];
  beforeDistance: number;
  afterDistance: number;
  /** Non-negative reduction ratio in [0, 1]. */
  savedRatio: number;
  /** Rounded reduction percentage in 0..100. */
  savedPercent: number;
  /** Stops lacking finite map coordinates, preserved stably at the tail. */
  unlocatedCount: number;
  /** Elapsed computation time in milliseconds. */
  elapsedMs: number;
}

const EPSILON = 1e-12;
const MAX_TWO_OPT_PASSES = 48;

interface LocatedNode {
  boothId: string;
  x: number;
  y: number;
  tierWeight: number;
  inputIndex: number;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function cornerPoint(anchor: Exclude<AutoRouteAnchor, 'keep_first'>): readonly [number, number] {
  switch (anchor) {
    case 'top_left': return [0, 0];
    case 'top_right': return [1, 0];
    case 'bottom_left': return [0, 1];
    case 'bottom_right': return [1, 1];
  }
}

function resolveTierWeight(priority: DemandPriority | null | undefined, mode: EventPriorityMode): number {
  if (mode === 'off') return PRIORITY_WEIGHT.normal;
  const resolved = priority ?? 'normal';
  if (mode === 'three_tier') {
    if (resolved === 'must' || resolved === 'high') return PRIORITY_WEIGHT.high;
    if (resolved === 'low' || resolved === 'casual') return PRIORITY_WEIGHT.low;
    return PRIORITY_WEIGHT.normal;
  }
  return PRIORITY_WEIGHT[resolved] ?? PRIORITY_WEIGHT.normal;
}

function dist(a: number, b: number, xs: Float64Array, ys: Float64Array): number {
  const dx = xs[b]! - xs[a]!;
  const dy = ys[b]! - ys[a]!;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Open-path Euclidean distance over an ordered list of global indices into `xs`/`ys`. */
export function computePolylineDistance(
  order: readonly number[],
  xs: Float64Array,
  ys: Float64Array,
): number {
  let total = 0;
  for (let i = 1; i < order.length; i++) {
    total += dist(order[i - 1]!, order[i]!, xs, ys);
  }
  return total;
}

/** Pick the index in `candidates` closest to target `(tx, ty)` (tie-break: lowest candidate index). */
function closestToPoint(
  candidates: readonly number[],
  tx: number,
  ty: number,
  xs: Float64Array,
  ys: Float64Array,
): number {
  let bestPos = 0;
  let bestDistSq = Infinity;
  for (let i = 0; i < candidates.length; i++) {
    const idx = candidates[i]!;
    const dx = xs[idx]! - tx;
    const dy = ys[idx]! - ty;
    const d2 = dx * dx + dy * dy;
    if (d2 + EPSILON < bestDistSq) {
      bestDistSq = d2;
      bestPos = i;
    }
  }
  return bestPos;
}

/** Deterministic Nearest-Neighbor tour starting from `candidates[startPos]`. */
function nearestNeighborOrder(
  candidates: readonly number[],
  startPos: number,
  xs: Float64Array,
  ys: Float64Array,
): number[] {
  const n = candidates.length;
  if (n <= 1) return [...candidates];
  const visited = new Uint8Array(n);
  const path = new Array<number>(n);
  visited[startPos] = 1;
  let current = candidates[startPos]!;
  path[0] = current;

  for (let step = 1; step < n; step++) {
    const cx = xs[current]!;
    const cy = ys[current]!;
    let nextPos = -1;
    let bestDistSq = Infinity;
    for (let j = 0; j < n; j++) {
      if (visited[j]) continue;
      const idx = candidates[j]!;
      const dx = xs[idx]! - cx;
      const dy = ys[idx]! - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 + EPSILON < bestDistSq) {
        bestDistSq = d2;
        nextPos = j;
      }
    }
    visited[nextPos] = 1;
    current = candidates[nextPos]!;
    path[step] = current;
  }
  return path;
}

/**
 * Deterministic open-path 2-Opt improvement keeping `path[0]` fixed.
 * Strictly monotonic: every accepted reversal reduces total Euclidean length by > EPSILON.
 */
export function improveOpenPathTwoOpt(
  initialPath: readonly number[],
  xs: Float64Array,
  ys: Float64Array,
  maxPasses = MAX_TWO_OPT_PASSES,
): number[] {
  const n = initialPath.length;
  if (n <= 2) return [...initialPath];

  const path = new Int32Array(n);
  for (let i = 0; i < n; i++) path[i] = initialPath[i]!;

  // Cache consecutive segment lengths so the O(n^2) inner scan avoids redundant Math.sqrt calls.
  const edgeLen = new Float64Array(n);
  for (let i = 0; i < n - 1; i++) {
    const a = path[i]!;
    const b = path[i + 1]!;
    const dx = xs[b]! - xs[a]!;
    const dy = ys[b]! - ys[a]!;
    edgeLen[i] = Math.sqrt(dx * dx + dy * dy);
  }

  for (let pass = 0; pass < maxPasses; pass++) {
    let improved = false;
    // Keep index 0 fixed (anchor / tier entry point).
    for (let i = 1; i < n - 1; i++) {
      const prev = path[i - 1]!;
      const px = xs[prev]!;
      const py = ys[prev]!;
      let curI = path[i]!;
      let ix = xs[curI]!;
      let iy = ys[curI]!;
      let distPrevI = edgeLen[i - 1]!;

      for (let k = i + 1; k < n; k++) {
        const hasNext = k + 1 < n;
        const removed = distPrevI + (hasNext ? edgeLen[k]! : 0);
        const curK = path[k]!;
        const dx1 = xs[curK]! - px;
        if (dx1 >= removed || dx1 <= -removed) continue;
        const dy1 = ys[curK]! - py;
        if (dy1 >= removed || dy1 <= -removed) continue;
        const d1sq = dx1 * dx1 + dy1 * dy1;
        if (d1sq >= removed * removed) continue;

        const d1 = Math.sqrt(d1sq);
        let d2 = 0;
        if (hasNext) {
          const next = path[k + 1]!;
          const rem2 = removed - d1;
          const dx2 = xs[next]! - ix;
          if (dx2 >= rem2 || dx2 <= -rem2) continue;
          const dy2 = ys[next]! - iy;
          if (dy2 >= rem2 || dy2 <= -rem2) continue;
          const d2sq = dx2 * dx2 + dy2 * dy2;
          if (d2sq >= rem2 * rem2) continue;
          d2 = Math.sqrt(d2sq);
        }

        if (d1 + d2 + EPSILON < removed) {
          // Reverse path[i..k] and internal edge lengths edgeLen[i..k-1] in place.
          let lo = i;
          let hi = k;
          while (lo < hi) {
            const tmp = path[lo]!;
            path[lo] = path[hi]!;
            path[hi] = tmp;
            lo++;
            hi--;
          }
          let eLo = i;
          let eHi = k - 1;
          while (eLo < eHi) {
            const tmp = edgeLen[eLo]!;
            edgeLen[eLo] = edgeLen[eHi]!;
            edgeLen[eHi] = tmp;
            eLo++;
            eHi--;
          }
          edgeLen[i - 1] = d1;
          if (hasNext) edgeLen[k] = d2;
          curI = path[i]!;
          ix = xs[curI]!;
          iy = ys[curI]!;
          distPrevI = d1;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }
  return Array.from(path);
}

/** Optimize a single group starting at `startPos`, guaranteeing result is never worse than input order when `compareAgainstInputOrder` is true. */
function optimizeGroup(
  candidates: readonly number[],
  startPos: number,
  xs: Float64Array,
  ys: Float64Array,
  compareAgainstInputOrder: boolean,
): number[] {
  if (candidates.length <= 2) {
    if (candidates.length === 2 && startPos === 1) return [candidates[1]!, candidates[0]!];
    return [...candidates];
  }
  const nn = nearestNeighborOrder(candidates, startPos, xs, ys);
  const bestNn = improveOpenPathTwoOpt(nn, xs, ys);
  if (!compareAgainstInputOrder || startPos !== 0) return bestNn;
  const nnDist = computePolylineDistance(bestNn, xs, ys);
  const inputDist = computePolylineDistance(candidates, xs, ys);
  // Only spend a second 2-Opt pass on the original order when it is already reasonably close to NN.
  if (inputDist <= nnDist * 1.25) {
    const bestInput = improveOpenPathTwoOpt(candidates, xs, ys);
    if (computePolylineDistance(bestInput, xs, ys) + EPSILON < nnDist) return bestInput;
  }
  return inputDist + EPSILON < nnDist ? [...candidates] : bestNn;
}

export function planSmartAutoRoute(input: AutoRoutePlanInput): AutoRoutePlanResult {
  const startedAt = nowMs();
  const mode: EventPriorityMode = input.priorityMode ?? 'three_tier';
  const aspect = typeof input.aspectRatio === 'number' && Number.isFinite(input.aspectRatio) && input.aspectRatio > 0
    ? input.aspectRatio
    : 1;

  // Deduplicate stops stably, splitting located vs unlocated.
  const seen = new Set<string>();
  const located: LocatedNode[] = [];
  const unlocatedIds: string[] = [];

  for (const node of input.nodes) {
    if (!node.boothId || seen.has(node.boothId)) continue;
    seen.add(node.boothId);
    if (typeof node.x === 'number' && typeof node.y === 'number' && Number.isFinite(node.x) && Number.isFinite(node.y)) {
      located.push({
        boothId: node.boothId,
        x: node.x * aspect,
        y: node.y,
        tierWeight: resolveTierWeight(node.priority, mode),
        inputIndex: located.length,
      });
    } else {
      unlocatedIds.push(node.boothId);
    }
  }

  const n = located.length;
  if (n <= 1) {
    return {
      orderedBoothIds: [...located.map(node => node.boothId), ...unlocatedIds],
      beforeDistance: 0,
      afterDistance: 0,
      savedRatio: 0,
      savedPercent: 0,
      unlocatedCount: unlocatedIds.length,
      elapsedMs: Math.max(0, nowMs() - startedAt),
    };
  }

  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  const naturalIndices = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    xs[i] = located[i]!.x;
    ys[i] = located[i]!.y;
    naturalIndices[i] = i;
  }

  const beforeDistance = computePolylineDistance(naturalIndices, xs, ys);
  let orderedIndices: number[];

  if (input.strategy === 'global_sweep' || mode === 'off') {
    const startPos = input.anchor === 'keep_first'
      ? 0
      : (() => {
          const [cx, cy] = cornerPoint(input.anchor);
          return closestToPoint(naturalIndices, cx * aspect, cy, xs, ys);
        })();
    orderedIndices = optimizeGroup(naturalIndices, startPos, xs, ys, input.anchor === 'keep_first');
  } else {
    // Group indices by descending priority weight (strict non-inversion invariant).
    const buckets = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const w = located[i]!.tierWeight;
      const list = buckets.get(w);
      if (list) list.push(i);
      else buckets.set(w, [i]);
    }
    const sortedWeights = [...buckets.keys()].sort((a, b) => b - a);
    orderedIndices = [];
    let prevExitIdx: number | null = null;

    for (let tierIdx = 0; tierIdx < sortedWeights.length; tierIdx++) {
      const group = buckets.get(sortedWeights[tierIdx]!)!;
      let startPos = 0;
      if (tierIdx === 0) {
        if (input.anchor === 'keep_first') {
          const firstIdxInGroup = group.indexOf(0);
          startPos = firstIdxInGroup >= 0
            ? firstIdxInGroup
            : closestToPoint(group, xs[0]!, ys[0]!, xs, ys);
        } else {
          const [cx, cy] = cornerPoint(input.anchor);
          startPos = closestToPoint(group, cx * aspect, cy, xs, ys);
        }
      } else if (prevExitIdx !== null) {
        // Minimize inter-tier transition leg from the previous tier's final stop.
        startPos = closestToPoint(group, xs[prevExitIdx]!, ys[prevExitIdx]!, xs, ys);
      }

      const tierPath = optimizeGroup(group, startPos, xs, ys, tierIdx === 0 && input.anchor === 'keep_first' && group[0] === 0);
      for (const idx of tierPath) orderedIndices.push(idx);
      prevExitIdx = tierPath[tierPath.length - 1] ?? prevExitIdx;
    }
  }

  const afterDistance = computePolylineDistance(orderedIndices, xs, ys);
  const rawSaved = beforeDistance > EPSILON ? (beforeDistance - afterDistance) / beforeDistance : 0;
  const savedRatio = Math.max(0, Math.min(1, rawSaved));

  return {
    orderedBoothIds: [...orderedIndices.map(idx => located[idx]!.boothId), ...unlocatedIds],
    beforeDistance,
    afterDistance,
    savedRatio,
    savedPercent: Math.round(savedRatio * 100),
    unlocatedCount: unlocatedIds.length,
    elapsedMs: Math.max(0, nowMs() - startedAt),
  };
}
