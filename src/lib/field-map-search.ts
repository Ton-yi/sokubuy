import type { FieldBoothTodo } from './field-booth-todos.ts';
import { normalizeFieldChatBoothCode, type FieldChatBooth } from './field-chat-booths.ts';
import { matchesTaskSearch, taskSearchTerms } from './field-task-search.ts';

/** Native keyboard and assistive-technology activation clicks have a zero click count. */
export function mapSearchFocusOnActivation(event: Pick<MouseEvent, 'detail'>) {
  return event.detail === 0;
}

export function mapSearchDismissOnKey(event: Pick<KeyboardEvent, 'key' | 'isComposing' | 'keyCode'>) {
  return event.key === 'Escape' && !event.isComposing && event.keyCode !== 229;
}

export const FIELD_MAP_SEARCH_FILTERS = ['all', 'todo', 'high', 'marked', 'route'] as const;
export type FieldMapSearchFilter = typeof FIELD_MAP_SEARCH_FILTERS[number];
export type FieldMapSearchFilterContext = {
  isPendingGroup?: (group: FieldBoothTodo) => boolean;
  isHighPriorityGroup?: (group: FieldBoothTodo) => boolean;
  isMarkedGroup?: (group: FieldBoothTodo) => boolean;
  isMarkedEmpty?: (booth: FieldChatBooth) => boolean;
  isRouteGroup?: (group: FieldBoothTodo) => boolean;
  isRouteEmpty?: (booth: FieldChatBooth) => boolean;
};

type FieldMapSearchMatches = {
  groups: readonly FieldBoothTodo[];
  emptyBooths: readonly FieldChatBooth[];
};

const noEmptyBooths: readonly FieldChatBooth[] = [];

function searchableCodes(code: string, aliases: readonly string[] = []) {
  return [code, ...aliases].flatMap(value => {
    const normalized = normalizeFieldChatBoothCode(value);
    const unpadded = normalized.replace(/^([^\d]*?)0+(?=\d)/u, '$1');
    return [normalized, unpadded, normalized.replace(/-/gu, ''), unpadded.replace(/-/gu, '')];
  });
}

function searchableBooth(booth: FieldChatBooth) {
  return [...searchableCodes(booth.code, booth.aliases), booth.boothName, booth.hallName, booth.venueName];
}

function matchFieldMapQuery(
  groups: readonly FieldBoothTodo[],
  emptyBooths: readonly FieldChatBooth[],
  query: string,
  boothForGroup?: (group: FieldBoothTodo) => FieldChatBooth | undefined,
): FieldMapSearchMatches {
  const terms = taskSearchTerms(query).map(normalizeFieldChatBoothCode);
  if (!terms.length) return { groups, emptyBooths };
  return {
    groups: groups.filter(group => {
      const booth = boothForGroup?.(group);
      const fields = booth ? searchableBooth(booth) : [];
      return matchesTaskSearch(terms, [...fields, ...group.rows.flatMap(row => [
        ...searchableCodes(row.boothCode, row.joinedBoothCodes), row.boothName, row.itemName,
        row.note, row.boothCustomerNote, row.boothTaskNote?.text, row.hallName, row.venueName,
      ])]);
    }),
    emptyBooths: emptyBooths.filter(booth => matchesTaskSearch(terms, searchableBooth(booth))),
  };
}

function defaultHighPriority(group: FieldBoothTodo) {
  return group.rows.some(row => row.priority === 'must' || row.priority === 'high');
}

function applyQuickFilter(
  matches: FieldMapSearchMatches,
  quickFilter: FieldMapSearchFilter,
  context?: FieldMapSearchFilterContext,
): FieldMapSearchMatches {
  switch (quickFilter) {
    case 'todo': {
      const pending = context?.isPendingGroup;
      return { groups: pending ? matches.groups.filter(pending) : matches.groups, emptyBooths: noEmptyBooths };
    }
    case 'high': {
      const high = context?.isHighPriorityGroup ?? defaultHighPriority;
      return { groups: matches.groups.filter(high), emptyBooths: noEmptyBooths };
    }
    case 'marked': {
      const group = context?.isMarkedGroup;
      const empty = context?.isMarkedEmpty;
      return {
        groups: group ? matches.groups.filter(group) : [],
        emptyBooths: empty ? matches.emptyBooths.filter(empty) : noEmptyBooths,
      };
    }
    case 'route': {
      const group = context?.isRouteGroup;
      const empty = context?.isRouteEmpty;
      return {
        groups: group ? matches.groups.filter(group) : [],
        emptyBooths: empty ? matches.emptyBooths.filter(empty) : noEmptyBooths,
      };
    }
    default:
      return matches;
  }
}

/**
 * Filters map booths by free-text query, then by an optional quick filter.
 * The original four-argument call keeps its exact behavior ('all').
 */
export function filterFieldMapBooths(
  groups: readonly FieldBoothTodo[],
  emptyBooths: readonly FieldChatBooth[],
  query: string,
  boothForGroup?: (group: FieldBoothTodo) => FieldChatBooth | undefined,
  quickFilter: FieldMapSearchFilter = 'all',
  context?: FieldMapSearchFilterContext,
) {
  return applyQuickFilter(matchFieldMapQuery(groups, emptyBooths, query, boothForGroup), quickFilter, context);
}

/** Booth counts per quick filter, computed after the text query so they track typing. */
export function countFieldMapSearchFilters(
  groups: readonly FieldBoothTodo[],
  emptyBooths: readonly FieldChatBooth[],
  query: string,
  boothForGroup?: (group: FieldBoothTodo) => FieldChatBooth | undefined,
  context?: FieldMapSearchFilterContext,
): Record<FieldMapSearchFilter, number> {
  const matches = matchFieldMapQuery(groups, emptyBooths, query, boothForGroup);
  const counts = {} as Record<FieldMapSearchFilter, number>;
  for (const filter of FIELD_MAP_SEARCH_FILTERS) {
    const result = applyQuickFilter(matches, filter, context);
    counts[filter] = result.groups.length + result.emptyBooths.length;
  }
  return counts;
}
