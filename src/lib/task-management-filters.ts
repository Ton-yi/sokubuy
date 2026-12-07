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

export type ParsedHallFilterKey = {
  venueName: string;
  hallName: string;
  isUnlocated: boolean;
};

export function parseHallFilterKey(key: string): ParsedHallFilterKey {
  try {
    const parts: unknown = JSON.parse(key);
    if (Array.isArray(parts)) {
      const venueName = typeof parts[0] === 'string' ? parts[0].trim() : '';
      const hallName = typeof parts[1] === 'string' ? parts[1].trim() : '';
      return { venueName, hallName, isUnlocated: !venueName && !hallName };
    }
  } catch { /* Fall through to raw string fallback. */ }
  const fallback = key.trim();
  return { venueName: '', hallName: fallback, isUnlocated: !fallback };
}

/**
 * Hide the event-day filter control when the event has <= 1 distinct dated day,
 * no undated ("未指定日期") orphan tasks/slots, and no active day filter selection.
 */
export function shouldShowDayFilter(input: {
  days: readonly (string | null | undefined)[];
  hasUndated?: boolean;
  selectedDay?: string | null;
}): boolean {
  const activeDay = typeof input.selectedDay === 'string' ? input.selectedDay.trim() : '';
  if (activeDay && activeDay !== 'all') return true;
  let hasUndated = Boolean(input.hasUndated);
  const distinctDays = new Set<string>();
  for (const day of input.days) {
    if (day === null) {
      hasUndated = true;
      continue;
    }
    const trimmed = typeof day === 'string' ? day.trim() : '';
    if (trimmed) distinctDays.add(trimmed);
  }
  return distinctDays.size > 1 || hasUndated;
}

/**
 * Hide the venue/hall filter control when the event has <= 1 distinct hall,
 * no unlocated ("未指定展厅") orphan tasks, and no active hall filter selection.
 */
export function shouldShowHallFilter(input: {
  hallKeys: readonly string[];
  hasUnlocated?: boolean;
  selectedHalls?: readonly string[];
}): boolean {
  const activeSelection = normalizeUniqueSelection(input.selectedHalls ?? []).filter(value => value !== 'all');
  if (activeSelection.length > 0) return true;
  let hasUnlocated = Boolean(input.hasUnlocated);
  const distinctHalls = new Set<string>();
  for (const key of input.hallKeys) {
    if (!key) continue;
    const parsed = parseHallFilterKey(key);
    if (parsed.isUnlocated) {
      hasUnlocated = true;
    } else {
      distinctHalls.add(JSON.stringify([parsed.venueName, parsed.hallName]));
    }
  }
  return distinctHalls.size > 1 || hasUnlocated;
}

export type FilterPopoverOptionItem = {
  value: string;
  label: string;
  /** Full context label for tooltips/search when `label` is a short child name (e.g. "東京ビッグサイト · 東1ホール"). */
  fullLabel?: string;
  count?: number;
  muted?: boolean;
  tone?: string;
};

export type FilterPopoverGroup<TOption extends FilterPopoverOptionItem = FilterPopoverOptionItem> = {
  id: string;
  label: string;
  count?: number;
  muted?: boolean;
  options: readonly TOption[];
};

export type FilteredPopoverGroup<TOption extends FilterPopoverOptionItem = FilterPopoverOptionItem> = {
  group: FilterPopoverGroup<TOption>;
  options: readonly TOption[];
  matchedGroup: boolean;
};

export type FilterGroupCheckState = 'unchecked' | 'indeterminate' | 'checked';

export function getFilterGroupCheckState(
  selectedValues: readonly string[],
  groupOptionValues: readonly string[],
): FilterGroupCheckState {
  const uniqueGroupValues = normalizeUniqueSelection(groupOptionValues);
  if (uniqueGroupValues.length === 0) return 'unchecked';
  const selectedSet = new Set(normalizeUniqueSelection(selectedValues));
  let matched = 0;
  for (const value of uniqueGroupValues) {
    if (selectedSet.has(value)) matched += 1;
  }
  if (matched === 0) return 'unchecked';
  if (matched === uniqueGroupValues.length) return 'checked';
  return 'indeterminate';
}

/**
 * Toggle a parent group's child options:
 *  - unchecked / indeterminate -> select all children in this group
 *  - checked -> deselect all children in this group
 * Unrelated selections from other groups are preserved.
 */
export function toggleFilterGroupValues(
  current: readonly string[],
  groupOptionValues: readonly string[],
): string[] {
  const normalizedCurrent = normalizeUniqueSelection(current);
  const uniqueGroupValues = normalizeUniqueSelection(groupOptionValues);
  if (uniqueGroupValues.length === 0) return normalizedCurrent;
  const state = getFilterGroupCheckState(normalizedCurrent, uniqueGroupValues);
  const groupSet = new Set(uniqueGroupValues);
  if (state === 'checked') {
    return normalizedCurrent.filter(value => !groupSet.has(value));
  }
  const currentSet = new Set(normalizedCurrent);
  return [...normalizedCurrent, ...uniqueGroupValues.filter(value => !currentSet.has(value))];
}

/**
 * Filter hierarchical groups by keyword:
 *  - Matching a parent group label expands and keeps all of its child options.
 *  - Matching child options preserves the parent group header context with only matched children.
 */
export function filterFilterPopoverGroups<TOption extends FilterPopoverOptionItem>(
  groups: readonly FilterPopoverGroup<TOption>[],
  query: string,
): FilteredPopoverGroup<TOption>[] {
  const search = query.trim().toLowerCase();
  const result: FilteredPopoverGroup<TOption>[] = [];
  for (const group of groups) {
    if (group.options.length === 0) continue;
    if (!search) {
      result.push({ group, options: group.options, matchedGroup: false });
      continue;
    }
    if (group.label.toLowerCase().includes(search)) {
      result.push({ group, options: group.options, matchedGroup: true });
      continue;
    }
    const matchedOptions = group.options.filter(option =>
      option.label.toLowerCase().includes(search)
      || (option.fullLabel ? option.fullLabel.toLowerCase().includes(search) : false),
    );
    if (matchedOptions.length > 0) {
      result.push({ group, options: matchedOptions, matchedGroup: false });
    }
  }
  return result;
}

export type GroupedMultiFilterTriggerSummary = MultiFilterTriggerSummary & {
  badgeCount?: number;
};

/**
 * Format smart trigger summary for two-level hierarchical venue x hall filters:
 *  - When multiple venue groups exist and a non-fallback venue (>= 2 halls) is fully selected,
 *    collapse that venue into 1 summary unit using the venue name.
 *  - When only partial halls are selected (or the event has only a single venue group),
 *    prefer clean short hall names ("東1ホール", "東1ホール 等 2 项").
 *  - Hover tooltip always lists complete "venue · hall" entries.
 */
export function formatGroupedMultiFilterTrigger(
  values: readonly string[],
  groups: readonly FilterPopoverGroup[],
  allLabel: string,
  fallbackLabelFor?: (value: string) => string,
): GroupedMultiFilterTriggerSummary {
  const unique = normalizeUniqueSelection(values);
  if (unique.length === 0) {
    return { isAll: true, selectedCount: 0, primaryLabel: allLabel, fullText: allLabel };
  }

  const selectedSet = new Set(unique);
  const nonEmptyGroups = groups.filter(group => group.options.length > 0);
  const canCollapseAnyGroup = nonEmptyGroups.length > 1;
  const collapsedGroupIds = new Set<string>();
  const optionMap = new Map<string, { option: FilterPopoverOptionItem; group: FilterPopoverGroup }>();

  for (const group of nonEmptyGroups) {
    const groupValues = normalizeUniqueSelection(group.options.map(option => option.value));
    if (
      canCollapseAnyGroup
      && !group.muted
      && groupValues.length >= 2
      && groupValues.every(value => selectedSet.has(value))
    ) {
      collapsedGroupIds.add(group.id);
    }
    for (const option of group.options) {
      if (!optionMap.has(option.value)) {
        optionMap.set(option.value, { option, group });
      }
    }
  }

  const fallbackShort = (value: string) => {
    if (fallbackLabelFor) return fallbackLabelFor(value) || value;
    const parsed = parseHallFilterKey(value);
    return parsed.hallName || parsed.venueName || value;
  };

  const fallbackFull = (value: string) => {
    if (fallbackLabelFor) return fallbackLabelFor(value) || value;
    const parsed = parseHallFilterKey(value);
    return [parsed.venueName, parsed.hallName].filter(Boolean).join(' · ') || value;
  };

  const emittedCollapsed = new Set<string>();
  const units: { label: string; count?: number }[] = [];
  for (const value of unique) {
    const meta = optionMap.get(value);
    if (meta && collapsedGroupIds.has(meta.group.id)) {
      if (emittedCollapsed.has(meta.group.id)) continue;
      emittedCollapsed.add(meta.group.id);
      const groupCount = meta.group.count !== undefined
        ? meta.group.count
        : meta.group.options.every(option => option.count !== undefined)
          ? meta.group.options.reduce((sum, option) => sum + (option.count ?? 0), 0)
          : undefined;
      units.push({ label: meta.group.label, count: groupCount });
      continue;
    }
    units.push({
      label: meta?.option.label || fallbackShort(value),
      count: meta?.option.count,
    });
  }

  const tooltipParts: string[] = [];
  const seenTooltipValues = new Set<string>();
  for (const group of nonEmptyGroups) {
    for (const option of group.options) {
      if (!selectedSet.has(option.value) || seenTooltipValues.has(option.value)) continue;
      seenTooltipValues.add(option.value);
      tooltipParts.push(option.fullLabel || option.label);
    }
  }
  for (const value of unique) {
    if (seenTooltipValues.has(value)) continue;
    seenTooltipValues.add(value);
    tooltipParts.push(fallbackFull(value));
  }
  const tooltip = tooltipParts.join('、');

  if (units.length === 1) {
    return {
      isAll: false,
      selectedCount: 1,
      primaryLabel: units[0].label,
      fullText: units[0].label,
      tooltip,
      ...(units[0].count !== undefined ? { badgeCount: units[0].count } : {}),
    };
  }

  const countSuffix = `等 ${units.length} 项`;
  return {
    isAll: false,
    selectedCount: units.length,
    primaryLabel: units[0].label,
    countSuffix,
    fullText: `${units[0].label} ${countSuffix}`,
    tooltip,
  };
}

export type VenueHallFilterSource = {
  key: string;
  venueName?: string | null;
  hallName?: string | null;
  count: number;
};

const venueHallCollator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });

export function buildVenueHallFilterGroups(
  items: readonly VenueHallFilterSource[],
  options?: {
    selectedHalls?: readonly string[];
    unlocatedLabel?: string;
    ungroupedVenueLabel?: string;
  },
): FilterPopoverGroup[] {
  const unlocatedLabel = options?.unlocatedLabel ?? '未指定展厅';
  const ungroupedVenueLabel = options?.ungroupedVenueLabel ?? '未归属会场';
  const aggregated = new Map<string, { venueName: string; hallName: string; count: number }>();

  for (const item of items) {
    if (!item.key) continue;
    const parsed = parseHallFilterKey(item.key);
    const venueName = (item.venueName ?? parsed.venueName).trim();
    const hallName = (item.hallName ?? parsed.hallName).trim();
    const existing = aggregated.get(item.key);
    if (existing) {
      if (!existing.venueName && venueName) existing.venueName = venueName;
      if (!existing.hallName && hallName) existing.hallName = hallName;
      existing.count += item.count;
    } else {
      aggregated.set(item.key, { venueName, hallName, count: item.count });
    }
  }

  for (const selected of normalizeUniqueSelection(options?.selectedHalls ?? [])) {
    if (selected === 'all' || aggregated.has(selected)) continue;
    const parsed = parseHallFilterKey(selected);
    aggregated.set(selected, {
      venueName: parsed.venueName,
      hallName: parsed.hallName,
      count: 0,
    });
  }

  const namedVenues = new Map<string, FilterPopoverOptionItem[]>();
  const ungroupedOptions: FilterPopoverOptionItem[] = [];

  for (const [key, entry] of aggregated.entries()) {
    if (entry.venueName) {
      const list = namedVenues.get(entry.venueName) ?? [];
      const hasHall = entry.hallName.length > 0;
      list.push({
        value: key,
        label: hasHall ? entry.hallName : unlocatedLabel,
        fullLabel: hasHall ? `${entry.venueName} · ${entry.hallName}` : entry.venueName,
        count: entry.count,
        ...(!hasHall ? { muted: true } : {}),
      });
      namedVenues.set(entry.venueName, list);
    } else {
      const hasHall = entry.hallName.length > 0;
      const label = hasHall ? entry.hallName : unlocatedLabel;
      ungroupedOptions.push({
        value: key,
        label,
        fullLabel: label,
        count: entry.count,
        ...(!hasHall ? { muted: true } : {}),
      });
    }
  }

  const sortOptions = (list: FilterPopoverOptionItem[]) =>
    list.sort((a, b) => Number(Boolean(a.muted)) - Number(Boolean(b.muted)) || venueHallCollator.compare(a.label, b.label));

  const groups: FilterPopoverGroup[] = [...namedVenues.entries()]
    .sort(([a], [b]) => venueHallCollator.compare(a, b))
    .map(([venueName, rawOptions]) => {
      const sorted = sortOptions(rawOptions);
      return {
        id: `venue:${venueName}`,
        label: venueName,
        count: sorted.reduce((sum, option) => sum + (option.count ?? 0), 0),
        options: sorted,
      };
    });

  if (ungroupedOptions.length > 0) {
    const sorted = sortOptions(ungroupedOptions);
    groups.push({
      id: '__ungrouped__',
      label: ungroupedVenueLabel,
      count: sorted.reduce((sum, option) => sum + (option.count ?? 0), 0),
      muted: true,
      options: sorted,
    });
  }

  return groups;
}
