import type { FieldMapCorner, FieldRouteNavMiddlePlacement } from './field-map-preferences.ts';
import type { MapSheetLevel } from './field-map-sheet-motion.ts';
import type { FieldRouteStop } from './field-route.ts';

export type FieldRouteRunMode = 'practice' | 'live';

export type FieldRouteLiveOptions<S extends FieldRouteStop = FieldRouteStop> = {
  mode?: FieldRouteRunMode;
  resolveBoothCode?: (stop: S) => string | undefined;
  isStopCompleted?: (stop: S, index: number) => boolean;
  /** Optional index of the stop just departed from, retained as incoming leg origin in live mode. */
  previousIndex?: number;
};

export type ProjectedFieldMapRoute = {
  stops: { boothCode: string }[];
  currentIndex?: number;
};

function resolvedCode<S extends FieldRouteStop>(stop: S, options?: FieldRouteLiveOptions<S>): string | undefined {
  const code = options?.resolveBoothCode ? options.resolveBoothCode(stop) : stop.boothCode;
  return code && code.trim() ? code : undefined;
}

/**
 * In `live` mode, a stop is skipped when it is not on the active map, has been
 * explicitly marked visited, or its booth tasks are all completed.
 * In `practice` mode, only stops missing from the active map are non-navigable.
 */
export function isLiveRouteStopSkipped<S extends FieldRouteStop>(
  stop: S,
  index: number,
  options?: FieldRouteLiveOptions<S>,
): boolean {
  if (!resolvedCode(stop, options)) return true;
  if (options?.mode === 'practice') return false;
  if (stop.visited) return true;
  return Boolean(options?.isStopCompleted?.(stop, index));
}

export function liveRouteNavigableIndices<S extends FieldRouteStop>(
  stops: readonly S[],
  options?: FieldRouteLiveOptions<S>,
): number[] {
  const indices: number[] = [];
  for (let index = 0; index < stops.length; index++) {
    if (!isLiveRouteStopSkipped(stops[index], index, options)) {
      indices.push(index);
    }
  }
  return indices;
}

export function firstLiveRouteIndex<S extends FieldRouteStop>(
  stops: readonly S[],
  first: number,
  options?: FieldRouteLiveOptions<S>,
): number {
  const start = Math.max(0, first);
  for (let index = start; index < stops.length; index++) {
    if (!isLiveRouteStopSkipped(stops[index], index, options)) {
      return index;
    }
  }
  return stops.length;
}

export function stepLiveRouteIndex<S extends FieldRouteStop>(
  stops: readonly S[],
  currentIndex: number,
  direction: -1 | 1,
  options?: FieldRouteLiveOptions<S>,
): number | null {
  if (options?.mode === 'practice') {
    const next = currentIndex + direction;
    if (next < 0 || next > stops.length) return null;
    return next;
  }

  const navigable = liveRouteNavigableIndices(stops, { ...options, mode: 'live' });
  if (direction === -1) {
    for (let i = navigable.length - 1; i >= 0; i--) {
      if (navigable[i] < currentIndex) return navigable[i];
    }
    return null;
  }

  if (currentIndex >= stops.length) return null;
  for (const index of navigable) {
    if (index > currentIndex) return index;
  }
  return stops.length;
}

export function projectFieldMapRoute<S extends FieldRouteStop>(
  stops: readonly S[],
  currentIndex: number | undefined,
  options?: FieldRouteLiveOptions<S>,
): ProjectedFieldMapRoute {
  if (options?.mode === 'practice') {
    return {
      stops: stops.map(stop => ({ boothCode: resolvedCode(stop, options) ?? '' })),
      currentIndex,
    };
  }

  const kept: { index: number; boothCode: string }[] = [];
  let projectedCurrentIndex: number | undefined;
  for (let index = 0; index < stops.length; index++) {
    const stop = stops[index];
    if (isLiveRouteStopSkipped(stop, index, { ...options, mode: 'live' })) continue;
    const code = resolvedCode(stop, options);
    if (!code) continue;
    if (index === currentIndex) projectedCurrentIndex = kept.length;
    kept.push({ index, boothCode: code });
  }

  // Retain the incoming leg's origin stop in live mode so the route still renders
  // and highlights the `previous -> current` segment after finishing the previous stop.
  if (projectedCurrentIndex !== undefined && currentIndex !== undefined && currentIndex > 0) {
    const currentCode = kept[projectedCurrentIndex]?.boothCode;
    const explicitPrev = options?.previousIndex;
    const adjacentToCurrent = projectedCurrentIndex === 0 || (explicitPrev !== undefined && kept[projectedCurrentIndex - 1].index < explicitPrev);
    let retainIndex: number | undefined;
    if (
      explicitPrev !== undefined
      && Number.isInteger(explicitPrev)
      && explicitPrev >= 0
      && explicitPrev < currentIndex
      && adjacentToCurrent
      && !kept.some(entry => entry.index === explicitPrev)
    ) {
      const code = resolvedCode(stops[explicitPrev], options);
      if (code && code !== currentCode) retainIndex = explicitPrev;
    }
    if (retainIndex === undefined && projectedCurrentIndex === 0) {
      for (let j = currentIndex - 1; j >= 0; j--) {
        const code = resolvedCode(stops[j], options);
        if (code && code !== currentCode) {
          retainIndex = j;
          break;
        }
      }
    }
    if (retainIndex !== undefined) {
      const prevCode = resolvedCode(stops[retainIndex], options);
      if (prevCode) {
        let insertAt = 0;
        while (insertAt < kept.length && kept[insertAt].index < retainIndex) insertAt++;
        kept.splice(insertAt, 0, { index: retainIndex, boothCode: prevCode });
        if (insertAt <= projectedCurrentIndex) projectedCurrentIndex += 1;
      }
    }
  }

  return {
    stops: kept.map(({ boothCode }) => ({ boothCode })),
    currentIndex: projectedCurrentIndex,
  };
}

export function nextHighlightRouteStopIndex<S extends FieldRouteStop>(
  stops: readonly S[],
  currentIndex: number | undefined,
  options?: FieldRouteLiveOptions<S>,
): number | undefined {
  if (currentIndex === undefined || currentIndex < 0 || currentIndex >= stops.length) {
    return undefined;
  }
  const navigable = liveRouteNavigableIndices(stops, options);
  return navigable.find(index => index > currentIndex);
}

export function formatRouteProgress<S extends FieldRouteStop>(
  stops: readonly S[],
  currentIndex: number,
  mode: FieldRouteRunMode,
  options?: Omit<FieldRouteLiveOptions<S>, 'mode'>,
): string {
  const stop = stops[currentIndex];
  if (mode === 'practice') {
    if (!stop) return '演练已走完';
    const label = resolvedCode(stop, { ...options, mode: 'practice' }) ?? stop.boothCode;
    return `${label} · ${currentIndex + 1} / ${stops.length}`;
  }

  const liveOptions: FieldRouteLiveOptions<S> = { ...options, mode: 'live' };
  const navigable = liveRouteNavigableIndices(stops, liveOptions);
  if (navigable.length === 0 || !stop) return '路线已走完';
  const label = resolvedCode(stop, liveOptions) ?? stop.boothCode;
  const position = navigable.indexOf(currentIndex);
  if (position >= 0) {
    return `${label} · ${position + 1} / ${navigable.length}`;
  }
  return `${label} · 剩余 ${navigable.length} 站`;
}

export type FieldRouteNavPlacement = {
  mapCorner: FieldMapCorner | null;
  showInSheet: boolean;
};

export function resolveFieldRouteNavPlacement(options: {
  hasRouteVisit: boolean;
  baseMapDetailOpen: boolean;
  mapSheetLevel: MapSheetLevel;
  routeNavLowCorner: FieldMapCorner;
  routeNavMiddlePlacement: FieldRouteNavMiddlePlacement;
}): FieldRouteNavPlacement {
  if (!options.hasRouteVisit) {
    return { mapCorner: null, showInSheet: false };
  }
  if (!options.baseMapDetailOpen || options.mapSheetLevel === 'low') {
    return { mapCorner: options.routeNavLowCorner, showInSheet: false };
  }
  if (options.mapSheetLevel === 'middle') {
    if (options.routeNavMiddlePlacement === 'sheet') {
      return { mapCorner: null, showInSheet: true };
    }
    return { mapCorner: options.routeNavMiddlePlacement, showInSheet: false };
  }
  return { mapCorner: null, showInSheet: true };
}

export type RouteSortableTask = {
  taskId: string;
  eventMapId: string;
  eventBoothId: string;
  boothCode: string;
  boothIsMapped?: boolean;
  joinedBoothCodes?: readonly string[];
  hallName: string;
};

export type RouteStopOrderIndex = {
  byBoothId: ReadonlyMap<string, number>;
  byBoothCode: ReadonlyMap<string, number>;
};

export function buildRouteStopOrderIndex(stops: readonly FieldRouteStop[]): RouteStopOrderIndex {
  const byBoothId = new Map<string, number>();
  const byBoothCode = new Map<string, number>();
  for (let index = 0; index < stops.length; index++) {
    const stop = stops[index];
    const idKey = `${stop.mapId}/${stop.boothId}`;
    if (!byBoothId.has(idKey)) byBoothId.set(idKey, index);
    if (stop.boothCode) {
      const codeKey = `${stop.mapId}/${stop.boothCode}`;
      if (!byBoothCode.has(codeKey)) byBoothCode.set(codeKey, index);
    }
  }
  return { byBoothId, byBoothCode };
}

export function resolveRouteTaskOrder(task: RouteSortableTask, index: RouteStopOrderIndex): number {
  if (task.boothIsMapped === false || !task.eventMapId) return Number.POSITIVE_INFINITY;
  if (task.eventBoothId) {
    const matched = index.byBoothId.get(`${task.eventMapId}/${task.eventBoothId}`);
    if (matched !== undefined) return matched;
  }
  const byCode = index.byBoothCode.get(`${task.eventMapId}/${task.boothCode}`);
  if (byCode !== undefined) return byCode;
  for (const alias of task.joinedBoothCodes ?? []) {
    const matched = index.byBoothCode.get(`${task.eventMapId}/${alias}`);
    if (matched !== undefined) return matched;
  }
  return Number.POSITIVE_INFINITY;
}

export function sortFieldTasksByRoute<T extends RouteSortableTask>(
  tasks: readonly T[],
  options: {
    inDeferred: boolean;
    deferralRows?: ReadonlyMap<string, { dueAt: string }>;
    routeStops?: readonly FieldRouteStop[];
  },
): T[] {
  const orderIndex = !options.inDeferred && options.routeStops?.length
    ? buildRouteStopOrderIndex(options.routeStops)
    : undefined;
  return tasks.slice().sort((a, b) => {
    if (options.inDeferred) {
      return (options.deferralRows?.get(a.taskId)?.dueAt ?? '')
        .localeCompare(options.deferralRows?.get(b.taskId)?.dueAt ?? '');
    }
    if (orderIndex) {
      const rankA = resolveRouteTaskOrder(a, orderIndex);
      const rankB = resolveRouteTaskOrder(b, orderIndex);
      if (rankA !== rankB) return rankA - rankB;
    }
    return a.hallName.localeCompare(b.hallName, 'ja')
      || a.boothCode.localeCompare(b.boothCode, 'ja', { numeric: true });
  });
}
