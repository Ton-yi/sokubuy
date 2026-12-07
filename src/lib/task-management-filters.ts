import {
  allowedPrioritiesForEventMode,
  isDemandPriority,
  normalizeAllowedPriorities,
  type DemandPriority,
  type EventPriorityMode,
} from '../domain/priority.ts';
import {
  matchesFieldTask,
  type PurchaseFilterValue,
  type PurchaseStatusFilter,
  type PurchaseStatusKey,
} from './field-task-search.ts';
import type { TaskEntryCatalog, TaskEntryHall } from './task-entry.ts';
import { taskHallFilter, type ManagedTask } from './task-management.ts';
import type { ReviewFilter } from './task-management-adaptive.ts';
import { isTaskManagementConfirmed, type TaskManagementReview } from './task-management-review.ts';

export const TASK_FILTER_NO_DAY = 'undated';
export const TASK_FILTER_NO_ASSIGNEE = 'unassigned';

export type TaskManagementFilterState = {
  query: string;
  day: string;
  halls: readonly string[];
  statuses: readonly PurchaseStatusKey[];
  members: readonly string[];
  customers: readonly string[];
  priorities: readonly DemandPriority[];
  reviewFilter: ReviewFilter;
};

export const DEFAULT_TASK_MANAGEMENT_FILTERS: TaskManagementFilterState = {
  query: '',
  day: '',
  halls: [],
  statuses: [],
  members: [],
  customers: [],
  priorities: [],
  reviewFilter: 'all',
};

export function normalizeUniqueSelection<T extends string>(values: readonly T[]): T[] {
  const seen = new Set<T>();
  const result: T[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

export function toggleMultiFilterValue<T extends string>(current: readonly T[], value: T): T[] {
  const normalized = normalizeUniqueSelection(current);
  return normalized.includes(value)
    ? normalized.filter(item => item !== value)
    : [...normalized, value];
}

export type MultiFilterTriggerSummary = {
  isAll: boolean;
  selectedCount: number;
  primaryLabel: string;
  countSuffix?: string;
  fullText: string;
  tooltip?: string;
};

/**
 * Format compact trigger text for a multi-select filter pill/field:
 *  - 0 selected -> `allLabel` (e.g. "全部客户")
 *  - 1 selected -> item label (e.g. "flame")
 *  - 2+ selected -> primaryLabel + non-truncating suffix (e.g. "flame" + "等 3 项")
 */
export function formatMultiFilterTrigger(
  values: readonly string[],
  labelFor: (value: string) => string,
  allLabel: string,
): MultiFilterTriggerSummary {
  const unique = normalizeUniqueSelection(values);
  if (unique.length === 0) {
    return { isAll: true, selectedCount: 0, primaryLabel: allLabel, fullText: allLabel };
  }
  const labels = unique.map(value => labelFor(value) || value);
  if (labels.length === 1) {
    return {
      isAll: false,
      selectedCount: 1,
      primaryLabel: labels[0],
      fullText: labels[0],
      tooltip: labels[0],
    };
  }
  const countSuffix = `等 ${labels.length} 项`;
  return {
    isAll: false,
    selectedCount: labels.length,
    primaryLabel: labels[0],
    countSuffix,
    fullText: `${labels[0]} ${countSuffix}`,
    tooltip: labels.join('、'),
  };
}

export function toPurchaseStatusFilter(statuses: readonly PurchaseStatusKey[]): PurchaseFilterValue {
  const unique = normalizeUniqueSelection(statuses);
  if (unique.length === 0) return 'all';
  const filter: PurchaseStatusFilter = {};
  for (const status of unique) filter[status] = 'include';
  return filter;
}

export function resolvePriorityFilterOrder(
  priorityMode: EventPriorityMode,
  tasks: readonly ManagedTask[],
  selectedPriorities: readonly DemandPriority[] = [],
): DemandPriority[] {
  if (priorityMode === 'off') return [];
  const present: DemandPriority[] = [];
  for (const { row } of tasks) {
    if (isDemandPriority(row.priority)) present.push(row.priority);
  }
  return normalizeAllowedPriorities([
    ...allowedPrioritiesForEventMode(priorityMode),
    ...present,
    ...selectedPriorities,
  ]);
}

export function matchesTaskManagementFilters(
  task: ManagedTask,
  filters: Omit<TaskManagementFilterState, 'query'>,
  options: {
    priorityMode: EventPriorityMode;
    review: TaskManagementReview | null;
    terms: readonly string[];
    commentMatches?: readonly string[];
  },
): boolean {
  const { row, state } = task;
  const assignees = state.assigneeIds ?? [];
  if (filters.day && filters.day !== (row.eventDay ?? TASK_FILTER_NO_DAY)) return false;
  if (filters.halls.length > 0 && !filters.halls.includes(taskHallFilter(row))) return false;
  if (filters.members.length > 0) {
    const matchedMember = filters.members.some(selected =>
      selected === TASK_FILTER_NO_ASSIGNEE ? assignees.length === 0 : assignees.includes(selected),
    );
    if (!matchedMember) return false;
  }
  if (filters.customers.length > 0 && !filters.customers.includes(row.customerName)) return false;
  if (options.priorityMode !== 'off' && filters.priorities.length > 0) {
    const priority: DemandPriority = isDemandPriority(row.priority) ? row.priority : 'normal';
    if (!filters.priorities.includes(priority)) return false;
  }
  if (
    options.review
    && filters.reviewFilter !== 'all'
    && (filters.reviewFilter === 'confirmed') !== isTaskManagementConfirmed(options.review, state)
  ) {
    return false;
  }
  return matchesFieldTask(
    row,
    state,
    options.terms,
    toPurchaseStatusFilter(filters.statuses),
    options.commentMatches,
  );
}

export function hasActiveTaskManagementFilters(
  filters: TaskManagementFilterState,
  options: { priorityMode: EventPriorityMode; reviewActive: boolean },
): boolean {
  return Boolean(
    filters.query.trim()
    || filters.day
    || filters.halls.length > 0
    || filters.statuses.length > 0
    || filters.members.length > 0
    || filters.customers.length > 0
    || (options.priorityMode !== 'off' && filters.priorities.length > 0)
    || (options.reviewActive && filters.reviewFilter !== 'all'),
  );
}

export function taskEntryHallFilter(hall: Pick<TaskEntryHall, 'venueName' | 'name'>): string {
  return JSON.stringify([hall.venueName, hall.name]);
}

export function visibleTaskEntryHalls(
  catalog?: TaskEntryCatalog,
  selectedDay = '',
  selectedHall: string | readonly string[] = '',
): TaskEntryHall[] {
  const halls = typeof selectedHall === 'string'
    ? (selectedHall ? [selectedHall] : [])
    : selectedHall.filter(Boolean);
  return catalog?.halls.filter(hall => (!selectedDay || selectedDay === (hall.day ?? TASK_FILTER_NO_DAY))
    && (halls.length === 0 || halls.includes(taskEntryHallFilter(hall)))) ?? [];
}

export function shouldShowEmptyTaskHalls(
  filters: Pick<TaskManagementFilterState, 'statuses' | 'members' | 'customers' | 'priorities' | 'reviewFilter'>,
  options: { priorityMode: EventPriorityMode; reviewActive: boolean; terms: readonly string[] },
): boolean {
  return options.terms.length === 0
    && filters.members.length === 0
    && filters.customers.length === 0
    && filters.statuses.length === 0
    && (options.priorityMode === 'off' || filters.priorities.length === 0)
    && (!options.reviewActive || filters.reviewFilter === 'all');
}
