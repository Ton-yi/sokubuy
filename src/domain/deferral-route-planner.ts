/**
 * Deterministic deferral-list route planner (v0.9.0).
 * Pure domain module (DOM-free, zero external dependencies).
 *
 * Supports:
 * - `'due_time'`: chronological order by revisit due time, optimizing equal-time ties geometrically.
 * - `'shortest_path'`: global open-path 2-Opt shortest path via `planSmartAutoRoute`.
 */

import type { DemandPriority } from './priority.ts';
import {
  planSmartAutoRoute,
  type AutoRouteAnchor,
  type AutoRouteBoothNode,
} from './route-auto-planner.ts';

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

const EPSILON = 1e-12;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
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

  const toAutoNode = (n: DeferralRouteBoothNode): AutoRouteBoothNode => ({
    boothId: n.boothId, x: n.x ?? null, y: n.y ?? null, priority: n.priority,
  });

  if (input.strategy === 'due_time') {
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
        ? [{ boothId: syntheticId, x: prevExit.x, y: prevExit.y }, ...locatedInGroup.map(toAutoNode)]
        : locatedInGroup.map(toAutoNode);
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
