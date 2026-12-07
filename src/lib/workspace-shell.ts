import { defaultEventMap, type EventMapRow } from './event-maps.ts';
import type { EventRow, TeamRow, WorkspaceSelection } from './workspace-selection.ts';

export const WORKSPACE_SIDEBAR_STORAGE_KEY = 'sokubuy.workspace-sidebar.v1';
export const TASK_UNDATED_FILTER = 'undated';

export type WorkspaceScope = 'personal' | 'team' | 'event';
export type PersonalWorkspaceSection = 'home' | 'appearance';
export type TeamWorkspaceSection = 'events' | 'maps' | 'members';
export const EVENT_WORKSPACE_SECTIONS = [
  'maps',
  'tasks',
  'reconciliation',
  'portal',
  'import',
  'members',
  'schedule',
] as const;
export type EventWorkspaceSection = (typeof EVENT_WORKSPACE_SECTIONS)[number];
export type TaskManagementTab = 'tasks' | 'reconciliation' | 'log';

export type TaskManagementLocation = {
  teamId: string;
  eventId: string;
  tab?: TaskManagementTab;
};

const uuidPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const taskManagementHashPattern = new RegExp(
  `^#task-management/(${uuidPattern})/(${uuidPattern})(?:\\?([^#]+))?$`,
  'i',
);

export function isTaskManagementTab(value: unknown): value is TaskManagementTab {
  return value === 'tasks' || value === 'reconciliation' || value === 'log';
}

export function parseTaskManagementLocation(hash: string): TaskManagementLocation | undefined {
  const match = taskManagementHashPattern.exec(hash);
  if (!match) return undefined;
  const teamId = match[1].toLowerCase();
  const eventId = match[2].toLowerCase();
  if (!match[3]) return { teamId, eventId };

  const params = new URLSearchParams(match[3]);
  const keys = [...params.keys()];
  if (keys.some(key => key !== 'tab') || params.getAll('tab').length > 1) return undefined;
  const tab = params.get('tab');
  if (tab === null) return { teamId, eventId };
  if (!isTaskManagementTab(tab)) return undefined;
  return tab === 'tasks' ? { teamId, eventId } : { teamId, eventId, tab };
}

export function formatTaskManagementHash({ teamId, eventId, tab }: TaskManagementLocation): string {
  const base = `#task-management/${teamId}/${eventId}`;
  return tab && tab !== 'tasks' ? `${base}?tab=${tab}` : base;
}

export function resolveWorkspaceScope(input: {
  hasTaskManagement: boolean;
  hasEvent: boolean;
  hasPreviewEvent: boolean;
  hasTeam: boolean;
  hasTeamMaps: boolean;
  managementOnly: boolean;
}): WorkspaceScope {
  if (input.hasTaskManagement || input.hasEvent || input.hasPreviewEvent) return 'event';
  if (input.hasTeamMaps || input.hasTeam) return 'team';
  if (input.managementOnly) return 'team';
  return 'personal';
}

export function formalTeams(teams: readonly TeamRow[]): TeamRow[] {
  return teams.filter(team => team.membershipKind !== 'event_guest');
}

export function resolveTargetTeamId(
  teams: readonly TeamRow[],
  currentTeamId?: string | null,
  lastSelection?: WorkspaceSelection | null,
): string | null {
  const eligible = formalTeams(teams);
  if (currentTeamId && eligible.some(team => team.id === currentTeamId)) return currentTeamId;
  if (lastSelection?.teamId && eligible.some(team => team.id === lastSelection.teamId)) {
    return lastSelection.teamId;
  }
  return eligible[0]?.id ?? null;
}

export function resolveTargetEventSelection(
  events: readonly EventRow[],
  currentTeamId?: string | null,
  currentEventId?: string | null,
  lastSelection?: WorkspaceSelection | null,
): { teamId: string; eventId: string } | null {
  if (currentTeamId && currentEventId) {
    const exact = events.find(event => event.team_id === currentTeamId && event.id === currentEventId);
    if (exact) return { teamId: exact.team_id, eventId: exact.id };
  }
  if (lastSelection?.teamId && lastSelection.eventId) {
    const remembered = events.find(
      event => event.team_id === lastSelection.teamId && event.id === lastSelection.eventId,
    );
    if (remembered) return { teamId: remembered.team_id, eventId: remembered.id };
  }
  if (currentTeamId) {
    const sameTeam = events.find(event => event.team_id === currentTeamId);
    if (sameTeam) return { teamId: sameTeam.team_id, eventId: sameTeam.id };
  }
  const first = events[0];
  return first ? { teamId: first.team_id, eventId: first.id } : null;
}

export type EventFieldEntryResolution = {
  map: EventMapRow | null;
  dayMapCount: number;
  totalMapCount: number;
};

/**
 * Resolves the target published map for the sidebar "进入现场" primary CTA.
 * When `activeDay` is provided (including `null` for undated activities), only maps
 * belonging to that day are considered so the CTA always stays synchronized with
 * the global topbar day switcher.
 */
export function resolveEventFieldEntry(
  maps: readonly EventMapRow[],
  activeDay: string | null | undefined,
  preferredMapId?: string | null,
): EventFieldEntryResolution {
  const dayMaps =
    activeDay === undefined
      ? maps
      : maps.filter(map => (map.event_day ?? null) === activeDay);
  const preferred = preferredMapId ? dayMaps.find(map => map.id === preferredMapId) : undefined;
  const resolved = preferred ?? defaultEventMap(dayMaps) ?? null;
  return {
    map: resolved,
    dayMapCount: dayMaps.length,
    totalMapCount: maps.length,
  };
}

export function formatShellDayShortDate(date: string): string {
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return date;
  return `${match[1]}/${match[2]}`;
}

export type SharedEventDayResolution = {
  /** Preferred ISO date passed to ActivityCalendar (never 'all' or 'undated'). */
  preferredCalendarDay: string | undefined;
  /** Active ISO date shown in Event non-task views. */
  activeEventDay: string | null;
  /** Filter string passed to TaskManagementPage ('' = all, 'undated', or YYYY-MM-DD). */
  taskDayFilter: string;
  /** Day scope used to resolve the sidebar "进入现场" target map. */
  fieldDay: string | null | undefined;
};

export function resolveSharedEventDayState(input: {
  storedChoice?: string;
  numberedDays: readonly { date: string; number: number }[];
  taskManagement: boolean;
  calendarActiveDay?: string | null;
  hasCalendarSummary: boolean;
}): SharedEventDayResolution {
  const { storedChoice, numberedDays, taskManagement, calendarActiveDay, hasCalendarSummary } = input;
  const isKnownDate = Boolean(storedChoice && numberedDays.some(option => option.date === storedChoice));
  const preferredCalendarDay =
    storedChoice && storedChoice !== 'all' && storedChoice !== TASK_UNDATED_FILTER
      ? storedChoice
      : undefined;
  const activeEventDay = calendarActiveDay ?? preferredCalendarDay ?? numberedDays[0]?.date ?? null;

  let taskDayFilter = '';
  if (storedChoice === TASK_UNDATED_FILTER) {
    taskDayFilter = TASK_UNDATED_FILTER;
  } else if (storedChoice && storedChoice !== 'all' && isKnownDate) {
    taskDayFilter = storedChoice;
  }

  let fieldDay: string | null | undefined;
  if (taskManagement) {
    fieldDay =
      taskDayFilter === TASK_UNDATED_FILTER
        ? null
        : taskDayFilter || undefined;
  } else {
    fieldDay = hasCalendarSummary ? (calendarActiveDay ?? null) : preferredCalendarDay;
  }

  return {
    preferredCalendarDay,
    activeEventDay,
    taskDayFilter,
    fieldDay,
  };
}

export function shouldShowEventTopbarDays(input: {
  managementOnly: boolean;
  hasSelectedEvent: boolean;
  activeScope: WorkspaceScope;
  taskManagement: boolean;
  eventSection: Exclude<EventWorkspaceSection, 'tasks' | 'reconciliation'>;
}): boolean {
  if (input.managementOnly || !input.hasSelectedEvent || input.activeScope !== 'event') {
    return false;
  }
  if (!input.taskManagement && input.eventSection === 'portal') {
    return false;
  }
  return true;
}

function getBrowserStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readSidebarCollapsed(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const resolved = storage === undefined ? getBrowserStorage() : storage;
    if (!resolved) return false;
    return resolved.getItem(WORKSPACE_SIDEBAR_STORAGE_KEY) === 'collapsed';
  } catch {
    return false;
  }
}

export function writeSidebarCollapsed(
  collapsed: boolean,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const resolved = storage === undefined ? getBrowserStorage() : storage;
    if (!resolved) return;
    resolved.setItem(WORKSPACE_SIDEBAR_STORAGE_KEY, collapsed ? 'collapsed' : 'expanded');
  } catch {
    // Ignore storage getter, quota, or private-mode restriction errors.
  }
}

function nonNegativeFinite(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Width required by the mobile topbar day button row so that no button label is clipped.
 * In equal-width mode (`flex: 1 1 0`) every button receives the same share, so the row
 * must be at least `maxItemWidth * count` wide to fit the longest label.
 * `chromePx` defaults to `.ws-day-switcher` padding (3px * 2) plus border (1px * 2).
 */
export function computeMobileDayButtonsRequiredWidth(
  itemWidths: readonly number[],
  options: { gapPx?: number; chromePx?: number; equalWidth?: boolean } = {},
): number {
  const count = itemWidths.length;
  if (count === 0) return 0;
  const gapPx = nonNegativeFinite(options.gapPx, 3);
  const chromePx = nonNegativeFinite(options.chromePx, 8);
  const equalWidth = options.equalWidth ?? true;

  let sumWidths = 0;
  let maxItemWidth = 0;
  for (const raw of itemWidths) {
    const width = Number.isFinite(raw) && raw > 0 ? raw : 0;
    sumWidths += width;
    if (width > maxItemWidth) maxItemWidth = width;
  }

  const content = equalWidth ? Math.max(sumWidths, maxItemWidth * count) : sumWidths;
  return content + gapPx * (count - 1) + chromePx;
}

/**
 * Decides whether the mobile topbar day buttons should collapse into a dropdown.
 * Uses hysteresis while collapsed so widths near the threshold do not flip back and forth.
 */
export function shouldCollapseMobileTopbarDays(input: {
  isMobile: boolean;
  optionCount: number;
  availableWidth: number;
  requiredWidth: number;
  currentlyCollapsed?: boolean;
  hysteresisPx?: number;
}): boolean {
  const { isMobile, optionCount, availableWidth, requiredWidth } = input;
  if (!isMobile || !(optionCount > 1)) return false;
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return false;
  if (!Number.isFinite(requiredWidth) || requiredWidth <= 0) return false;
  const currentlyCollapsed = input.currentlyCollapsed ?? false;
  const hysteresisPx = nonNegativeFinite(input.hysteresisPx, 6);
  if (!currentlyCollapsed) return requiredWidth > availableWidth;
  return !(requiredWidth + hysteresisPx <= availableWidth);
}
