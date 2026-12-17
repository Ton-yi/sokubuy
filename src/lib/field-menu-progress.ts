import type { CloudDemandTask } from './cloud-demand.ts';
import type { EventMapRow } from './event-maps.ts';
import { groupFieldBoothTodos, type FieldBoothTodo } from './field-booth-todos.ts';
import { fieldEventDayLabel, groupFieldEventMaps } from './field-event-menu.ts';
import type { FieldTaskState } from './field-operations.ts';
import { fieldRouteStopKey } from './field-route.ts';
import type { FieldSavedRoute } from './field-route-library.ts';

export type FieldProgressTone = 'empty' | 'pending' | 'done' | 'scale';
type Progress = { tone: FieldProgressTone; progressText: string };
type BoothCounts = { totalBooths: number; remainingBooths: number };
type TaskInput = {
  rows: readonly CloudDemandTask[];
  states: ReadonlyMap<string, FieldTaskState>;
  isTaskCompleted?: (row: CloudDemandTask) => boolean;
};
type MapInput = TaskInput & { maps: readonly EventMapRow[] };

export type FieldDayMenuSummary = Progress & BoothCounts & {
  date: string | null;
  label: string;
  selected: boolean;
};
export type FieldMapProgressSummary = Progress & BoothCounts & { mapId: string; mapBoothScale?: number };
export type FieldRouteProgressSummary = Progress & { routeId: string; totalStops: number; remainingStops: number };

export function formatFieldBoothProgress({ totalBooths, remainingBooths }: BoothCounts, scale?: number): Progress {
  if (!totalBooths) {
    return scale && scale > 0
      ? { tone: 'scale', progressText: `共 ${scale} 摊` }
      : { tone: 'empty', progressText: '无待办' };
  }
  return remainingBooths
    ? { tone: 'pending', progressText: `剩 ${remainingBooths}/${totalBooths} 摊` }
    : { tone: 'done', progressText: `已清 ${totalBooths} 摊` };
}

export function formatFieldRouteProgress(totalStops: number, remainingStops: number): Progress {
  if (!totalStops) return { tone: 'empty', progressText: '0 站' };
  return remainingStops
    ? { tone: 'pending', progressText: `剩 ${remainingStops}/${totalStops} 站` }
    : { tone: 'done', progressText: `已跑 ${totalStops} 站` };
}

function isDone(group: FieldBoothTodo, states: TaskInput['states'], isTaskCompleted?: TaskInput['isTaskCompleted']) {
  return group.rows.every(row => isTaskCompleted
    ? isTaskCompleted(row)
    : (states.get(row.taskId)?.executionStatus ?? row.executionStatus) === 'done');
}

function countBooths<K>(input: TaskInput, keyOf: (task: CloudDemandTask) => K | undefined) {
  const counts = new Map<K, BoothCounts>();
  for (const group of groupFieldBoothTodos(input.rows)) {
    const key = keyOf(group.task);
    if (key === undefined) continue;
    const count = counts.get(key) ?? { totalBooths: 0, remainingBooths: 0 };
    count.totalBooths++;
    if (!isDone(group, input.states, input.isTaskCompleted)) count.remainingBooths++;
    counts.set(key, count);
  }
  return counts;
}

export function summarizeFieldDays(input: MapInput & {
  eventDays?: readonly string[];
  selectableDays?: readonly (string | null)[];
  selectedDay?: string | null;
}): FieldDayMenuSummary[] {
  const { maps, eventDays, selectableDays, selectedDay } = input;
  const mapDays = new Map(maps.map(map => [map.id, map.event_day ?? null]));
  const counts = countBooths(input, task => task.eventDay ?? mapDays.get(task.eventMapId) ?? null);
  const days = new Set<string | null>(selectableDays ?? eventDays);
  for (const day of mapDays.values()) days.add(day);
  for (const day of counts.keys()) days.add(day);

  return [...days].sort((a, b) => a === b ? 0 : a === null ? 1 : b === null ? -1 : a.localeCompare(b))
    .map(date => {
      const count = counts.get(date) ?? { totalBooths: 0, remainingBooths: 0 };
      return {
        date, label: fieldEventDayLabel(date, eventDays), selected: date === (selectedDay ?? null),
        ...count, ...formatFieldBoothProgress(count),
      };
    });
}

export function groupCurrentDayFieldMaps(maps: readonly EventMapRow[], selectedDay?: string | null) {
  const current = maps.filter(map => (map.event_day ?? null) === (selectedDay ?? null));
  // The shared grouper applies orderFieldEventMaps and the numeric venue/hall sort.
  return groupFieldEventMaps(current)[0]?.halls ?? [];
}

export function summarizeFieldMaps(input: MapInput & {
  activeMapUnitCount?: { mapId: string; count: number } | null;
}): Map<string, FieldMapProgressSummary> {
  const { maps, activeMapUnitCount } = input;
  const counts = countBooths(input, task => task.boothIsMapped === false ? undefined : task.eventMapId);
  return new Map(maps.map(map => {
    const count = counts.get(map.id) ?? { totalBooths: 0, remainingBooths: 0 };
    const mapBoothScale = map.published_booth_count
      ?? (activeMapUnitCount?.mapId === map.id ? activeMapUnitCount.count : undefined);
    return [map.id, { mapId: map.id, mapBoothScale, ...count, ...formatFieldBoothProgress(count, mapBoothScale) }];
  }));
}

export function summarizeFieldRoutes({ routes, rows, states, isTaskCompleted }: TaskInput & {
  routes: readonly FieldSavedRoute[];
}): Map<string, FieldRouteProgressSummary> {
  const completed = new Set<string>();
  for (const group of groupFieldBoothTodos(rows)) {
    const { boothIsMapped, eventMapId, eventBoothId } = group.task;
    if (boothIsMapped !== false && eventMapId && eventBoothId && isDone(group, states, isTaskCompleted)) {
      completed.add(`${eventMapId}/${eventBoothId}`);
    }
  }
  return new Map(routes.map(route => {
    const totalStops = route.stops.length;
    const remainingStops = route.stops.filter(stop => !stop.visited && !completed.has(fieldRouteStopKey(stop))).length;
    return [route.id, { routeId: route.id, totalStops, remainingStops, ...formatFieldRouteProgress(totalStops, remainingStops) }];
  }));
}
