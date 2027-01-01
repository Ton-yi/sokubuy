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

export type DeferralRouteOrderStrategy = 'due_time' | 'shortest_path';

export interface DeferralRouteBoothNode {
  boothId: string;
  boothCode: string;
  mapId: string;
  /** ISO timestamp or ms epoch of deferral due time; earlier comes first in 'due_time' mode. */
  dueAt: string | number;
  x?: number | null;
  y?: number | null;
  priority?: DemandPriority | null;
}

export interface DeferralRoutePlanInput {
  nodes: readonly DeferralRouteBoothNode[];
  strategy: DeferralRouteOrderStrategy;
  mapId?: string;
  /** Anchor for 'shortest_path' 2-Opt mode; defaults to 'keep_first' (earliest-due booth). */
  anchor?: AutoRouteAnchor;
  aspectRatio?: number;
  /** Optional starting position (e.g. last marked booth) used as entry point for optimization. */
  startNode?: { boothId?: string; x: number; y: number } | null;
}

export interface DeferralRoutePlanResult {
  orderedNodes: DeferralRouteBoothNode[];
  orderedBoothIds: string[];
  strategy: DeferralRouteOrderStrategy;
  beforeDistance: number;
  afterDistance: number;
  savedPercent: number;
  unlocatedCount: number;
  elapsedMs: number;
}

function parseDueAtMs(value: string | number): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function isLocatedCoord(x: number | null | undefined, y: number | null | undefined): boolean {
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y);
}

function computeNodesPolylineDistance(nodes: readonly DeferralRouteBoothNode[], aspect: number): number {
  let total = 0;
  let prevX: number | null = null;
  let prevY: number | null = null;
  for (const node of nodes) {
    if (!isLocatedCoord(node.x, node.y)) continue;
    const x = node.x! * aspect;
    const y = node.y!;
    if (prevX !== null && prevY !== null) {
      const dx = x - prevX;
      const dy = y - prevY;
      total += Math.sqrt(dx * dx + dy * dy);
    }
    prevX = x;
    prevY = y;
  }
  return total;
}

/**
 * Generates an ordered field route from a deferral list using either:
 * - `'due_time'`: chronological order by revisit due time (equal-time ties optimized by nearest distance).
 * - `'shortest_path'`: 2-Opt shortest open path (ignoring due time after selecting start anchor).
 */
export function planDeferralListRoute(input: DeferralRoutePlanInput): DeferralRoutePlanResult {
  const startedAt = nowMs();
  const aspect = typeof input.aspectRatio === 'number' && Number.isFinite(input.aspectRatio) && input.aspectRatio > 0
    ? input.aspectRatio
    : 1;

  // Filter by mapId (if provided) and deduplicate by boothId keeping earliest dueAt.
  const dedupMap = new Map<string, { node: DeferralRouteBoothNode; dueMs: number; index: number }>();
  for (let i = 0; i < input.nodes.length; i++) {
    const node = input.nodes[i]!;
    if (!node.boothId) continue;
    if (input.mapId && node.mapId !== input.mapId) continue;
    const dueMs = parseDueAtMs(node.dueAt);
    const existing = dedupMap.get(node.boothId);
    if (!existing || dueMs < existing.dueMs) {
      dedupMap.set(node.boothId, { node, dueMs, index: existing ? existing.index : i });
    }
  }

  const uniqueEntries = [...dedupMap.values()];
  if (uniqueEntries.length === 0) {
    return {
      orderedNodes: [],
      orderedBoothIds: [],
      strategy: input.strategy,
      beforeDistance: 0,
      afterDistance: 0,
      savedPercent: 0,
      unlocatedCount: 0,
      elapsedMs: Math.max(0, nowMs() - startedAt),
    };
  }

  const chronoEntries = uniqueEntries.slice().sort((a, b) => {
    if (a.dueMs !== b.dueMs) return a.dueMs - b.dueMs;
    const codeCmp = a.node.boothCode.localeCompare(b.node.boothCode, 'ja', { numeric: true });
    return codeCmp !== 0 ? codeCmp : a.index - b.index;
  });

  const unlocatedCount = chronoEntries.filter(entry => !isLocatedCoord(entry.node.x, entry.node.y)).length;
  const chronoNodes = chronoEntries.map(entry => entry.node);
  const beforeDistance = computeNodesPolylineDistance(chronoNodes, aspect);
  const nodeById = new Map(chronoNodes.map(node => [node.boothId, node]));

  const validStart = input.startNode && isLocatedCoord(input.startNode.x, input.startNode.y)
    ? input.startNode
    : null;

  if (input.strategy === 'due_time') {
    // Group equal dueMs buckets and optimize geometry within each bucket chained from previous exit.
    const orderedNodes: DeferralRouteBoothNode[] = [];
    let prevExit: { x: number; y: number } | null = validStart ? { x: validStart.x, y: validStart.y } : null;

    let cursor = 0;
    while (cursor < chronoEntries.length) {
      const bucketDue = chronoEntries[cursor]!.dueMs;
      const group: DeferralRouteBoothNode[] = [];
      while (cursor < chronoEntries.length && chronoEntries[cursor]!.dueMs === bucketDue) {
        group.push(chronoEntries[cursor]!.node);
        cursor++;
      }

      if (group.length <= 1) {
        const single = group[0]!;
        orderedNodes.push(single);
        if (isLocatedCoord(single.x, single.y)) prevExit = { x: single.x!, y: single.y! };
        continue;
      }

      const locatedInGroup = group.filter(node => isLocatedCoord(node.x, node.y));
      const unlocatedInGroup = group.filter(node => !isLocatedCoord(node.x, node.y));
      if (locatedInGroup.length <= 1) {
        for (const node of locatedInGroup) {
          orderedNodes.push(node);
          prevExit = { x: node.x!, y: node.y! };
        }
        for (const node of unlocatedInGroup) orderedNodes.push(node);
        continue;
      }

      const syntheticId = '__deferral_anchor__';
      const planNodes: AutoRouteBoothNode[] = prevExit
        ? [{ boothId: syntheticId, x: prevExit.x, y: prevExit.y }, ...locatedInGroup.map(n => ({ boothId: n.boothId, x: n.x ?? null, y: n.y ?? null, priority: n.priority }))]
        : locatedInGroup.map(n => ({ boothId: n.boothId, x: n.x ?? null, y: n.y ?? null, priority: n.priority }));
      const plan = planSmartAutoRoute({
        nodes: planNodes,
        strategy: 'global_sweep',
        anchor: prevExit ? 'keep_first' : (input.anchor ?? 'keep_first'),
        priorityMode: 'off',
        aspectRatio: aspect,
      });
      for (const id of plan.orderedBoothIds) {
        if (id === syntheticId) continue;
        const resolved = nodeById.get(id);
        if (resolved) {
          orderedNodes.push(resolved);
          if (isLocatedCoord(resolved.x, resolved.y)) prevExit = { x: resolved.x!, y: resolved.y! };
        }
      }
      for (const node of unlocatedInGroup) orderedNodes.push(node);
    }

    const afterDistance = computeNodesPolylineDistance(orderedNodes, aspect);
    const savedRatio = beforeDistance > EPSILON ? Math.max(0, Math.min(1, (beforeDistance - afterDistance) / beforeDistance)) : 0;
    return {
      orderedNodes,
      orderedBoothIds: orderedNodes.map(node => node.boothId),
      strategy: 'due_time',
      beforeDistance,
      afterDistance,
      savedPercent: Math.round(savedRatio * 100),
      unlocatedCount,
      elapsedMs: Math.max(0, nowMs() - startedAt),
    };
  }

  // 'shortest_path': global 2-Opt open path across all located booths (unlocated appended stably).
  const toAutoNode = (n: DeferralRouteBoothNode): AutoRouteBoothNode => ({
    boothId: n.boothId, x: n.x ?? null, y: n.y ?? null, priority: n.priority,
  });
  let planNodes: AutoRouteBoothNode[] = chronoNodes.map(toAutoNode);
  let effectiveAnchor: AutoRouteAnchor = input.anchor ?? 'keep_first';
  const syntheticStartId = '__deferral_start__';
  let injectedSynthetic = false;

  if (validStart) {
    const existingIdx = validStart.boothId
      ? chronoNodes.findIndex(node => node.boothId === validStart.boothId)
      : -1;
    if (existingIdx >= 0) {
      const startItem = toAutoNode(chronoNodes[existingIdx]!);
      planNodes = [startItem, ...chronoNodes.slice(0, existingIdx).map(toAutoNode), ...chronoNodes.slice(existingIdx + 1).map(toAutoNode)];
    } else {
      planNodes = [{ boothId: syntheticStartId, x: validStart.x, y: validStart.y }, ...chronoNodes.map(toAutoNode)];
      injectedSynthetic = true;
    }
    effectiveAnchor = 'keep_first';
  }

  const plan = planSmartAutoRoute({
    nodes: planNodes,
    strategy: 'global_sweep',
    anchor: effectiveAnchor,
    priorityMode: 'off',
    aspectRatio: aspect,
  });

  const orderedNodes: DeferralRouteBoothNode[] = [];
  for (const id of plan.orderedBoothIds) {
    if (injectedSynthetic && id === syntheticStartId) continue;
    const resolved = nodeById.get(id);
    if (resolved) orderedNodes.push(resolved);
  }

  const afterDistance = computeNodesPolylineDistance(orderedNodes, aspect);
  const savedRatio = beforeDistance > EPSILON ? Math.max(0, Math.min(1, (beforeDistance - afterDistance) / beforeDistance)) : 0;

  return {
    orderedNodes,
    orderedBoothIds: orderedNodes.map(node => node.boothId),
    strategy: 'shortest_path',
    beforeDistance,
    afterDistance,
    savedPercent: Math.round(savedRatio * 100),
    unlocatedCount,
    elapsedMs: Math.max(0, nowMs() - startedAt),
  };
}
