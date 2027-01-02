import { normalizeBoothText } from '../domain/booths.ts';
import {
  PRIORITY_WEIGHT,
  highestPriority,
  type DemandPriority,
  type EventPriorityMode,
} from '../domain/priority.ts';
import type { FieldBoothTodo } from './field-booth-todos.ts';
import type { FieldTaskState } from './field-operations.ts';
import type { FieldRouteStop } from './field-route.ts';

export type FieldTodoSortRouteOption = { id: string; name: string; stopCount: number };

export type FieldTodoPrioritySort = 'off' | 'desc' | 'asc';

export type FieldTodoRouteSortState =
  | { mode: 'auto' }        // Follow the currently applied live route (or none if no route is applied)
  | { mode: 'manual'; routeId: string }
  | { mode: 'off' };        // Explicitly disabled by the user

export type FieldTodoSortPreferences = {
  incompleteFirst: boolean;
  prioritySort?: FieldTodoPrioritySort;
  routeSort: FieldTodoRouteSortState;
};

export const DEFAULT_FIELD_TODO_INCOMPLETE_FIRST = true as const;

export function defaultFieldTodoSortPreferences(): FieldTodoSortPreferences {
  return {
    incompleteFirst: DEFAULT_FIELD_TODO_INCOMPLETE_FIRST,
    prioritySort: 'off',
    routeSort: { mode: 'auto' },
  };
}

/** Resets priority and route sort while preserving `incompleteFirst`. */
export function resetFieldTodoSortPreferences(current: FieldTodoSortPreferences): FieldTodoSortPreferences {
  return {
    incompleteFirst: current.incompleteFirst,
    prioritySort: 'off',
    routeSort: { mode: 'off' },
  };
}

/** Counts active resettable sort rules, deliberately excluding `incompleteFirst`. */
export function countResettableFieldTodoSorts(opts: {
  prioritySort?: FieldTodoPrioritySort;
  activeRouteId: string | null;
}): number {
  return Number((opts.prioritySort ?? 'off') !== 'off') + Number(Boolean(opts.activeRouteId));
}

export type SortFieldTodoBoothsOptions = {
  inDeferred: boolean;
  deferralRows?: ReadonlyMap<string, { dueAt: string }>;
  incompleteFirst: boolean;
  prioritySort?: FieldTodoPrioritySort;
  route?: { stops: readonly FieldRouteStop[] };
};

export function cycleFieldTodoPrioritySort(current: FieldTodoPrioritySort): FieldTodoPrioritySort {
  if (current === 'off') return 'desc';
  if (current === 'desc') return 'asc';
  return 'off';
}

export function resolveRouteStopPriority(
  priorities: Iterable<DemandPriority>,
  priorityMode: EventPriorityMode = 'three_tier',
): DemandPriority | undefined {
  if (priorityMode === 'off') return undefined;
  return highestPriority(priorities);
}

type TodoTaskState = Pick<FieldTaskState, 'executionStatus'>;
type SortableTodoGroup = Pick<FieldBoothTodo, 'task' | 'rows'>;

function normalizeRouteCode(code: string | null | undefined): string {
  if (!code) return '';
  return normalizeBoothText(code).trim().replace(/[\u2010-\u2015\u2212]/gu, '-').toLowerCase();
}

export function resolveEffectiveTodoSortRoute<T extends { id: string }>(
  availableRoutes: readonly T[],
  appliedLiveRoute: T | undefined,
  routeSort: FieldTodoRouteSortState,
): T | undefined {
  if (routeSort.mode === 'off') return undefined;
  if (routeSort.mode === 'manual') {
    return availableRoutes.find(route => route.id === routeSort.routeId) ?? appliedLiveRoute;
  }
  return appliedLiveRoute;
}

export function isFieldTodoBoothComplete(
  group: SortableTodoGroup,
  states: ReadonlyMap<string, TodoTaskState> | undefined,
): boolean {
  if (group.rows.length === 0) return false;
  return group.rows.every(row => (states?.get(row.taskId)?.executionStatus ?? row.executionStatus) === 'done');
}

function groupDeferralDueAt(
  group: SortableTodoGroup,
  deferralRows: ReadonlyMap<string, { dueAt: string }> | undefined,
): string {
  if (!deferralRows) return '';
  let earliest = '';
  for (const row of group.rows) {
    const dueAt = deferralRows.get(row.taskId)?.dueAt ?? '';
    if (!dueAt) continue;
    if (!earliest || dueAt.localeCompare(earliest) < 0) earliest = dueAt;
  }
  return earliest || (deferralRows.get(group.task.taskId)?.dueAt ?? '');
}

function compareNaturalBooth(a: SortableTodoGroup, b: SortableTodoGroup): number {
  const hall = (a.task.hallName ?? '').localeCompare(b.task.hallName ?? '', 'ja');
  if (hall !== 0) return hall;
  return (a.task.boothCode ?? '').localeCompare(b.task.boothCode ?? '', 'ja', { numeric: true });
}

function buildRouteStopMatcher(stops: readonly FieldRouteStop[]) {
  const byMapBooth = new Map<string, number>();
  const byMapCode = new Map<string, number>();

  for (let index = 0; index < stops.length; index++) {
    const stop = stops[index];
    const boothKey = `${stop.mapId}\0${stop.boothId}`;
    if (!byMapBooth.has(boothKey)) byMapBooth.set(boothKey, index);

    const normalizedCode = normalizeRouteCode(stop.boothCode);
    if (normalizedCode) {
      const codeKey = `${stop.mapId}\0${normalizedCode}`;
      if (!byMapCode.has(codeKey)) byMapCode.set(codeKey, index);
    }
  }

  return function matchStopIndex(group: SortableTodoGroup): number {
    const candidates = group.rows.length ? group.rows : [group.task];
    let exactBest = Number.POSITIVE_INFINITY;

    for (const row of candidates) {
      const mapId = row.eventMapId?.trim();
      const boothId = row.eventBoothId?.trim();
      if (!mapId || !boothId) continue;
      const found = byMapBooth.get(`${mapId}\0${boothId}`);
      if (found !== undefined && found < exactBest) exactBest = found;
    }
    if (Number.isFinite(exactBest)) return exactBest;

    let codeBest = Number.POSITIVE_INFINITY;
    for (const row of candidates) {
      const mapId = row.eventMapId?.trim();
      if (!mapId) continue;
      const codes = [row.boothCode, ...(row.joinedBoothCodes ?? [])];
      for (const rawCode of codes) {
        const normalized = normalizeRouteCode(rawCode);
        if (!normalized) continue;
        const found = byMapCode.get(`${mapId}\0${normalized}`);
        if (found !== undefined && found < codeBest) codeBest = found;
      }
    }
    return codeBest;
  };
}

export function sortFieldTodoBooths<T extends SortableTodoGroup>(
  groups: readonly T[],
  states: ReadonlyMap<string, TodoTaskState> | undefined,
  options: SortFieldTodoBoothsOptions,
): T[] {
  if (groups.length <= 1) return groups.slice();

  if (options.inDeferred) {
    return groups.slice().sort((a, b) => {
      const dueDiff = groupDeferralDueAt(a, options.deferralRows).localeCompare(groupDeferralDueAt(b, options.deferralRows));
      if (dueDiff !== 0) return dueDiff;
      return compareNaturalBooth(a, b);
    });
  }

  const routeStops = options.route?.stops;
  const matchRoute = routeStops && routeStops.length > 0 ? buildRouteStopMatcher(routeStops) : null;
  const prioritySort = options.prioritySort ?? 'off';

  const decorated = groups.map((group, originalIndex) => {
    const priorities = group.rows.length ? group.rows.map(row => row.priority) : [group.task.priority];
    const topPriority = highestPriority(priorities) ?? 'normal';
    return {
      group,
      originalIndex,
      completeRank: options.incompleteFirst ? (isFieldTodoBoothComplete(group, states) ? 1 : 0) : 0,
      priorityWeight: PRIORITY_WEIGHT[topPriority],
      routeRank: matchRoute ? matchRoute(group) : Number.POSITIVE_INFINITY,
    };
  });

  decorated.sort((a, b) => {
    if (a.completeRank !== b.completeRank) return a.completeRank - b.completeRank;
    if (prioritySort === 'desc' && a.priorityWeight !== b.priorityWeight) {
      return b.priorityWeight - a.priorityWeight;
    }
    if (prioritySort === 'asc' && a.priorityWeight !== b.priorityWeight) {
      return a.priorityWeight - b.priorityWeight;
    }
    if (a.routeRank !== b.routeRank) return a.routeRank - b.routeRank;
    const natural = compareNaturalBooth(a.group, b.group);
    return natural !== 0 ? natural : a.originalIndex - b.originalIndex;
  });

  return decorated.map(item => item.group);
}
