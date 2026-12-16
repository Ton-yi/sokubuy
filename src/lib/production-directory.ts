import {
  filterActivitiesByFolder,
  type ActivityFolder,
  type ActivityFolderSelection,
} from './activity-folder-domain.ts';
import { ACTIVITY_FOLDER_TONES, type ActivityFolderTone } from './activity-folder-meta.ts';
import type { ActivityStatus } from './activity-lifecycle.ts';
import type { TeamRole } from './workspace-selection.ts';

export const PERSONAL_HOME_RECENT_LIMIT = 10;

export const DIRECTORY_STATUS_ORDER: readonly ActivityStatus[] = [
  'active',
  'prepared',
  'settling',
  'closed',
  'archived',
  'draft',
];

export interface DirectoryDateFilter {
  year: number | null;
  month: number | null;
}

export interface DirectoryFilterState extends DirectoryDateFilter {
  statuses: ActivityStatus[];
  query: string;
  folderId: ActivityFolderSelection;
}

export const EMPTY_DIRECTORY_FILTER: DirectoryFilterState = {
  year: null,
  month: null,
  statuses: [],
  query: '',
  folderId: null,
};

export interface DirectoryFilterableItem {
  id: string;
  name: string;
  status: string;
  startsAt: string | null;
  effectiveStartsAt?: string | null;
  days?: readonly string[];
  venueNames?: readonly string[];
  teamName?: string | null;
}

export interface DirectoryYearMonthGroup<T> {
  key: string;
  year: number | null;
  month: number | null;
  events: T[];
}

export type DirectoryTimelineProjection<T> =
  | { mode: 'flat'; events: T[]; groups: [] }
  | { mode: 'timeline'; events: T[]; groups: DirectoryYearMonthGroup<T>[] };

export interface DirectoryPermissions {
  canReadFolders: boolean;
  canWriteFolders: boolean;
  canBatchFolders: boolean;
  canBatchLifecycle: boolean;
  canBatch: boolean;
  canManageEvents: boolean;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const nameCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const tokyoDateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
});

/** Extracts JST (UTC+9) year & month from scheduled days or start timestamps; returns `null` when undated. */
export function extractDirectoryEventYearMonth(
  event: Pick<DirectoryFilterableItem, 'days' | 'startsAt' | 'effectiveStartsAt'>,
): { year: number; month: number } | null {
  const firstDay = event.days?.[0];
  if (firstDay) {
    const match = ISO_DAY_RE.exec(firstDay);
    if (match) {
      return { year: Number.parseInt(match[1], 10), month: Number.parseInt(match[2], 10) };
    }
  }
  const raw = event.effectiveStartsAt ?? event.startsAt;
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return null;
  const jst = new Date(parsed + JST_OFFSET_MS);
  return { year: jst.getUTCFullYear(), month: jst.getUTCMonth() + 1 };
}

function eventSortTimestamp(
  event: Pick<DirectoryFilterableItem, 'days' | 'startsAt' | 'effectiveStartsAt'>,
): number | null {
  const firstDay = event.days?.[0];
  if (firstDay && ISO_DAY_RE.test(firstDay)) {
    const ms = Date.parse(`${firstDay}T00:00:00+09:00`);
    if (Number.isFinite(ms)) return ms;
  }
  const raw = event.effectiveStartsAt ?? event.startsAt;
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function collectDirectoryYears(
  events: readonly Pick<DirectoryFilterableItem, 'days' | 'startsAt' | 'effectiveStartsAt'>[],
): number[] {
  const set = new Set<number>();
  for (const event of events) {
    const ym = extractDirectoryEventYearMonth(event);
    if (ym) set.add(ym.year);
  }
  return [...set].sort((a, b) => b - a);
}

export function collectDirectoryMonthsForYear(
  events: readonly Pick<DirectoryFilterableItem, 'days' | 'startsAt' | 'effectiveStartsAt'>[],
  year: number | null,
): number[] {
  if (year === null) return [];
  const set = new Set<number>();
  for (const event of events) {
    const ym = extractDirectoryEventYearMonth(event);
    if (ym && ym.year === year) set.add(ym.month);
  }
  return [...set].sort((a, b) => a - b);
}

export function reconcileDirectoryDateFilter(
  events: readonly Pick<DirectoryFilterableItem, 'days' | 'startsAt' | 'effectiveStartsAt'>[],
  next: DirectoryDateFilter,
): DirectoryDateFilter {
  if (next.year === null) return { year: null, month: null };
  if (next.month === null) return { year: next.year, month: null };
  const validMonths = collectDirectoryMonthsForYear(events, next.year);
  return validMonths.includes(next.month)
    ? { year: next.year, month: next.month }
    : { year: next.year, month: null };
}

export function countActiveDirectoryFilters(filter: DirectoryFilterState): number {
  let count = filter.statuses.length;
  if (filter.year !== null) count += 1;
  if (filter.month !== null) count += 1;
  if (filter.query.trim()) count += 1;
  return count;
}

export function filterDirectoryEvents<T extends DirectoryFilterableItem>(
  events: readonly T[],
  folders: readonly Pick<ActivityFolder, 'id' | 'parentId' | 'eventIds'>[],
  filter: DirectoryFilterState,
): T[] {
  const byFolder = filterActivitiesByFolder(events, folders, filter.folderId);
  const needle = filter.query.trim().toLowerCase();
  const statusSet = filter.statuses.length > 0 ? new Set<string>(filter.statuses) : null;

  return byFolder.filter(event => {
    if (filter.year !== null) {
      const ym = extractDirectoryEventYearMonth(event);
      if (!ym || ym.year !== filter.year) return false;
      if (filter.month !== null && ym.month !== filter.month) return false;
    }
    if (statusSet && !statusSet.has(event.status)) return false;
    if (needle) {
      const venues = event.venueNames?.join(' ') ?? '';
      const days = event.days?.join(' ') ?? '';
      const hay = `${event.name} ${venues} ${event.teamName ?? ''} ${days}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

export function buildDirectoryTimelineProjection<T extends DirectoryFilterableItem>(
  events: readonly T[],
  timelineEnabled: boolean,
): DirectoryTimelineProjection<T> {
  if (!timelineEnabled) return { mode: 'flat', events: [...events], groups: [] };

  const sorted = [...events].sort((a, b) => {
    const ta = eventSortTimestamp(a);
    const tb = eventSortTimestamp(b);
    if (ta !== null && tb !== null && ta !== tb) return tb - ta;
    if (ta === null && tb !== null) return 1;
    if (ta !== null && tb === null) return -1;
    return nameCollator.compare(a.name, b.name) || a.id.localeCompare(b.id);
  });

  const datedGroups = new Map<string, DirectoryYearMonthGroup<T>>();
  const undated: T[] = [];

  for (const event of sorted) {
    const ym = extractDirectoryEventYearMonth(event);
    if (!ym) {
      undated.push(event);
      continue;
    }
    const key = `${ym.year}-${String(ym.month).padStart(2, '0')}`;
    const existing = datedGroups.get(key);
    if (existing) existing.events.push(event);
    else datedGroups.set(key, { key, year: ym.year, month: ym.month, events: [event] });
  }

  const groups = [...datedGroups.values()].sort(
    (a, b) => ((b.year ?? 0) * 100 + (b.month ?? 0)) - ((a.year ?? 0) * 100 + (a.month ?? 0)),
  );
  if (undated.length > 0) {
    groups.push({ key: 'undated', year: null, month: null, events: undated });
  }
  return { mode: 'timeline', events: groups.flatMap(group => group.events), groups };
}

export interface PersonalRecentEventLike {
  id: string;
  name: string;
  joinedAt?: string | null;
  starts_at?: string | null;
  startsAt?: string | null;
  effectiveStartsAt?: string | null;
  days?: readonly string[];
}

function parseIsoMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Selects strictly the latest `limit` (default 10) joined events ordered by `joinedAt` descending.
 * Legacy rows without `joinedAt` sort after dated `joinedAt` rows by event start time descending.
 */
export function selectPersonalHomeRecentEvents<T extends PersonalRecentEventLike>(
  events: readonly T[],
  limit = PERSONAL_HOME_RECENT_LIMIT,
): { visible: T[]; totalCount: number; hasMore: boolean; hiddenCount: number } {
  const safeLimit = Math.max(1, Math.floor(limit));
  const sorted = [...events].sort((a, b) => {
    const ja = parseIsoMs(a.joinedAt);
    const jb = parseIsoMs(b.joinedAt);
    if (ja !== null && jb !== null && ja !== jb) return jb - ja;
    if (ja === null && jb !== null) return 1;
    if (ja !== null && jb === null) return -1;

    const sa = eventSortTimestamp({
      days: a.days,
      startsAt: a.startsAt ?? a.starts_at ?? null,
      effectiveStartsAt: a.effectiveStartsAt,
    });
    const sb = eventSortTimestamp({
      days: b.days,
      startsAt: b.startsAt ?? b.starts_at ?? null,
      effectiveStartsAt: b.effectiveStartsAt,
    });
    if (sa !== null && sb !== null && sa !== sb) return sb - sa;
    if (sa === null && sb !== null) return 1;
    if (sa !== null && sb === null) return -1;

    return nameCollator.compare(a.name, b.name) || a.id.localeCompare(b.id);
  });
  const visible = sorted.slice(0, safeLimit);
  return {
    visible,
    totalCount: sorted.length,
    hasMore: sorted.length > safeLimit,
    hiddenCount: Math.max(0, sorted.length - safeLimit),
  };
}

/**
 * Resolves strict capability gates for team vs personal directories:
 * - Personal: full control over own private folders, never shows team archive/delete.
 * - Team `owner`/`admin`: reads & writes team shared folders; lifecycle batch when manageable rows exist.
 * - Team regular `member`: read-only folder filtering, zero team folder writes, zero batch delete.
 * - Team `event_guest`: never reads or writes team folders.
 */
export function resolveDirectoryPermissions(input: {
  scope: 'team' | 'personal';
  teamRole?: TeamRole;
  membershipKind?: 'member' | 'event_guest';
  teamFolderCanManage?: boolean;
  manageableEventCount?: number;
}): DirectoryPermissions {
  if (input.scope === 'personal') {
    return {
      canReadFolders: true,
      canWriteFolders: true,
      canBatchFolders: true,
      canBatchLifecycle: false,
      canBatch: true,
      canManageEvents: false,
    };
  }
  const isEventGuest = input.membershipKind === 'event_guest';
  const canReadFolders = !isEventGuest;
  const roleCanManage = input.teamRole === 'owner' || input.teamRole === 'admin';
  const canWriteFolders = !isEventGuest && (
    input.teamFolderCanManage !== undefined ? input.teamFolderCanManage && roleCanManage : roleCanManage
  );
  const canBatchFolders = canWriteFolders;
  const canManageEvents = !isEventGuest && (input.manageableEventCount ?? 0) > 0;
  const canBatchLifecycle = canManageEvents;
  return {
    canReadFolders,
    canWriteFolders,
    canBatchFolders,
    canBatchLifecycle,
    canBatch: canBatchFolders || canBatchLifecycle,
    canManageEvents,
  };
}

export function formatDirectoryDateRange(startsAt: string | null, days?: readonly string[]): string {
  if (days && days.length > 0) {
    const first = days[0].replaceAll('-', '/');
    return days.length === 1 ? first : `${first} 起 · ${days.length} 天`;
  }
  const ms = parseIsoMs(startsAt);
  return ms !== null ? tokyoDateFormatter.format(new Date(ms)) : '日期待定';
}

export function formatDirectoryJoinedDate(joinedAt: string | null | undefined): string | null {
  const ms = parseIsoMs(joinedAt);
  if (ms === null) return null;
  const jst = new Date(ms + JST_OFFSET_MS);
  const y = jst.getUTCFullYear();
  const m = String(jst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(jst.getUTCDate()).padStart(2, '0');
  return `${y}/${m}/${d}`;
}

export function deriveTeamBadgeTone(teamId: string): ActivityFolderTone {
  let hash = 0;
  for (let i = 0; i < teamId.length; i += 1) {
    hash = ((hash * 31) + teamId.charCodeAt(i)) >>> 0;
  }
  return ACTIVITY_FOLDER_TONES[hash % ACTIVITY_FOLDER_TONES.length];
}

export function deriveTeamInitial(teamName: string): string {
  const trimmed = teamName.trim();
  if (!trimmed) return '团';
  const chars = [...trimmed];
  return chars[0] ?? '团';
}
