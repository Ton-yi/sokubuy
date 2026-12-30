import { readEventPreferences, type EventPreferences } from './event-preferences.ts';
import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  decodeEventPriorityMode,
  decodeResolvedPriorityDisplayStyle,
  type EventPriorityMode,
  type ResolvedPriorityDisplayStyle,
} from '../domain/priority.ts';
import {
  isActivityStatus,
  parseActivityRecordCounts,
  type ActivityRecordCounts,
  type ActivityStatus,
} from './activity-lifecycle.ts';
import type { EventDayHours } from './event-calendar.ts';
import {
  cloneDualAspectBannerCrop,
  isValidDualAspectBannerCrop,
  type DualAspectBannerCrop,
} from './dual-aspect-crop.ts';
import { isValidEventBannerPath } from './event-banner.ts';
import { normalizeEventOfficialUrl } from './event-official-url.ts';
import { normalizeEventSearchKeywords } from './event-search-keywords.ts';
import { isValidPersistedRouteSlug } from './clean-routes.ts';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import { isAccountId } from './team-members.ts';
import { eventRoleLabels, isEventManager, isEventRole, teamRoleLabels, type EventRole, type EventRow, type TeamRole, type TeamRow } from './workspace-selection.ts';

export type TeamDirectoryTab = 'participating' | 'managing' | 'owned';
export const teamDirectoryTabOrder: readonly TeamDirectoryTab[] = ['participating', 'managing', 'owned'];
export const profileTeamTabs = ['all', ...teamDirectoryTabOrder] as const;
export type ProfileTeamTab = typeof profileTeamTabs[number];
type ActivityLocation = { venueName: string; hallNames: string[] };
export interface TeamActivityEntry extends Partial<EventPreferences> {
  id: string;
  name: string;
  slug?: string | null;
  status: string;
  storedStatus?: ActivityStatus;
  startsAt: string | null;
  effectiveStartsAt?: string | null;
  effectiveEndsAt?: string | null;
  priorityMode?: EventPriorityMode;
  priorityDisplayStyle?: ResolvedPriorityDisplayStyle;
  days: string[];
  daySchedules?: EventDayHours[];
  locations: ActivityLocation[];
  canEnter: boolean;
  hasFullAccess?: boolean;
  canJoin: boolean;
  joinRole?: EventRole;
  canManage: boolean;
  canManageLifecycle?: boolean;
  membershipMode: 'legacy' | 'selected';
  recordCounts?: ActivityRecordCounts;
  bannerPath?: string | null;
  bannerCrop?: DualAspectBannerCrop | null;
  officialUrl?: string | null;
  searchKeywords?: string | null;
  taskCount?: number | null;
}
export interface TeamActivityDirectory {
  teamId: string;
  teamName: string;
  teamSlug?: string | null;
  teamRole: TeamRole;
  canManage: boolean;
  events: TeamActivityEntry[];
}

const statuses = new Set(['draft', 'prepared', 'active', 'settling', 'closed', 'archived']);
const roles = new Set<TeamRole>(['owner', 'admin', 'member', 'guest']);
const nonempty = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());
const validDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const dateOrNull = (value: unknown): value is string | null => value === null ||
  (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/u.test(value) && Number.isFinite(Date.parse(value)));
const validLocation = (value: unknown): value is ActivityLocation => {
  if (!value || typeof value !== 'object') return false;
  const location = value as Record<string, unknown>;
  return nonempty(location.venueName) && Array.isArray(location.hallNames) && location.hallNames.every(nonempty);
};
const validClockOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/u.test(value));
const validDaySchedule = (value: unknown): value is EventDayHours => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return validDay(row.date) && validClockOrNull(row.openTime) && validClockOrNull(row.closeTime)
    && typeof row.revision === 'string' && /^\d+$/u.test(row.revision);
};

export function teamDirectoryTab(team: TeamRow): TeamDirectoryTab {
  return team.role === 'owner' ? 'owned' : team.role === 'admin' ? 'managing' : 'participating';
}

export function groupProfileTeams(teams: readonly TeamRow[]): Record<ProfileTeamTab, TeamRow[]> {
  const byId = new Map<string, TeamRow>();
  for (const team of teams) {
    if (team.membershipKind !== 'event_guest' && !byId.has(team.id)) byId.set(team.id, team);
  }
  const all = [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
  const groups: Record<ProfileTeamTab, TeamRow[]> = { all, participating: [], managing: [], owned: [] };
  for (const team of all) groups[teamDirectoryTab(team)].push(team);
  return groups;
}

export function defaultTeamDirectoryTab(teams: readonly TeamRow[]): TeamDirectoryTab {
  const actualTeams = teams.filter(team => team.membershipKind !== 'event_guest');
  return teamDirectoryTabOrder.find(tab => actualTeams.some(team => teamDirectoryTab(team) === tab)) ?? 'participating';
}

export interface TeamDirectoryActivityStatus {
  statusLabel: string;
  tone: 'ok' | 'info' | 'warn' | 'neutral';
  joinRoleLabel?: string;
  joinActionLabel: string;
  openActionLabel: string;
  hint?: string;
}

export function describeTeamDirectoryActivity(
  entry: TeamActivityEntry,
  teamRole: TeamRole,
  authorized: EventRow | undefined,
): TeamDirectoryActivityStatus {
  const joinRoleLabel = entry.joinRole ? `活动${eventRoleLabels[entry.joinRole]}` : undefined;
  const joinActionLabel = joinRoleLabel ? `作为${joinRoleLabel}加入` : '加入活动';
  if (entry.hasFullAccess === false && (authorized || entry.canEnter) && !entry.canJoin) {
    return {
      statusLabel: '仅部分举办日可访问',
      tone: 'neutral',
      joinRoleLabel,
      joinActionLabel,
      openActionLabel: authorized ? '进入已加入日期' : '查看活动预览',
    };
  }
  if (authorized && !entry.canJoin) {
    const confirmedFull = entry.hasFullAccess === true || isEventManager(authorized.role);
    if (!confirmedFull) {
      return {
        statusLabel: '已加入',
        tone: 'ok',
        joinRoleLabel,
        joinActionLabel,
        openActionLabel: '进入活动',
      };
    }
    const roleLabel = authorized.role ? `活动${eventRoleLabels[authorized.role]}` : '参与者';
    const teamManagerAsOrdinary = entry.hasFullAccess === true && (teamRole === 'owner' || teamRole === 'admin') && !isEventManager(authorized.role);
    return {
      statusLabel: `已加入 · ${roleLabel}`,
      tone: teamManagerAsOrdinary ? 'warn' : 'ok',
      joinRoleLabel,
      joinActionLabel,
      openActionLabel: '进入活动',
      ...(teamManagerAsOrdinary
        ? { hint: `你是团队${teamRoleLabels[teamRole]}，但当前活动为一般者；请由活动管理者在「活动成员」中升级后使用任务管理。` }
        : {}),
    };
  }
  if (entry.canJoin) {
    const partialDay = Boolean(authorized || entry.canEnter);
    return {
      statusLabel: partialDay
        ? (joinRoleLabel ? `部分举办日已加入 · 可作为${joinRoleLabel}加入整场` : '部分举办日已加入 · 可加入整场')
        : (joinRoleLabel ? `未加入 · 可作为${joinRoleLabel}加入` : '未加入 · 可加入活动'),
      tone: 'info',
      joinRoleLabel,
      joinActionLabel: partialDay
        ? (joinRoleLabel ? `以${joinRoleLabel}加入整场` : '加入整场活动')
        : joinActionLabel,
      openActionLabel: authorized ? '进入已加入日期' : '查看预览',
    };
  }
  if (entry.canEnter) {
    return {
      statusLabel: '已加入',
      tone: 'ok',
      joinRoleLabel,
      joinActionLabel,
      openActionLabel: '查看活动预览',
    };
  }
  return {
    statusLabel: entry.status === 'archived' ? '未加入 · 已归档' : '未加入 · 暂不可直接加入',
    tone: 'neutral',
    joinRoleLabel,
    joinActionLabel,
    openActionLabel: '查看活动预览',
  };
}

export function parseTeamActivityDirectory(value: unknown, teamId: string): TeamActivityDirectory {
  const invalid = () => new Error('团队活动目录无法核对，请重试。');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const row = value as Record<string, unknown>;
  if (row.teamId !== teamId || !isAccountId(teamId) || !nonempty(row.teamName) ||
    (row.teamSlug !== undefined && row.teamSlug !== null && !isValidPersistedRouteSlug(row.teamSlug)) ||
    !roles.has(row.teamRole as TeamRole) || typeof row.canManage !== 'boolean' ||
    row.canManage !== (row.teamRole === 'owner' || row.teamRole === 'admin') || !Array.isArray(row.events)) throw invalid();
  const seen = new Set<string>();
  const events: TeamActivityEntry[] = [];
  for (const entry of row.events) {
    if (!entry || !isAccountId(entry.id) || seen.has(entry.id) || !nonempty(entry.name) || !statuses.has(entry.status) ||
      (entry.slug !== undefined && entry.slug !== null && !isValidPersistedRouteSlug(entry.slug)) ||
      (entry.bannerPath != null && !isValidEventBannerPath(teamId, entry.id, entry.bannerPath)) ||
      (entry.bannerCrop !== undefined && entry.bannerCrop !== null && !isValidDualAspectBannerCrop(entry.bannerCrop)) ||
      (entry.bannerCrop != null && entry.bannerPath == null) ||
      (entry.officialUrl !== undefined && entry.officialUrl !== null && typeof entry.officialUrl !== 'string') ||
      (entry.searchKeywords !== undefined && entry.searchKeywords !== null && typeof entry.searchKeywords !== 'string') ||
      (entry.taskCount !== undefined && entry.taskCount !== null && (!Number.isSafeInteger(entry.taskCount) || entry.taskCount < 0)) ||
      (entry.storedStatus !== undefined && !isActivityStatus(entry.storedStatus)) ||
      !dateOrNull(entry.startsAt) ||
      (entry.effectiveStartsAt !== undefined && !dateOrNull(entry.effectiveStartsAt)) ||
      (entry.effectiveEndsAt !== undefined && !dateOrNull(entry.effectiveEndsAt)) ||
      !Array.isArray(entry.days) || !entry.days.every(validDay) ||
      new Set(entry.days).size !== entry.days.length ||
      (entry.daySchedules !== undefined && (!Array.isArray(entry.daySchedules) || !entry.daySchedules.every(validDaySchedule))) ||
      typeof entry.canEnter !== 'boolean' ||
      (entry.hasFullAccess !== undefined && typeof entry.hasFullAccess !== 'boolean') ||
      (entry.hasFullAccess === true && !entry.canEnter) ||
      (entry.canJoin !== undefined && typeof entry.canJoin !== 'boolean') ||
      (entry.joinRole !== undefined && entry.joinRole !== null && (!isEventRole(entry.joinRole) || entry.canJoin !== true)) ||
      (entry.locations !== undefined && (!Array.isArray(entry.locations) || !entry.locations.every(validLocation))) ||
      typeof entry.canManage !== 'boolean' || (entry.canManage && !entry.canEnter) ||
      (entry.canManageLifecycle !== undefined && typeof entry.canManageLifecycle !== 'boolean') ||
      (entry.membershipMode !== 'legacy' && entry.membershipMode !== 'selected')) throw invalid();
    const recordCounts = entry.recordCounts !== undefined ? parseActivityRecordCounts(entry.recordCounts) : undefined;
    seen.add(entry.id);
    events.push({ id: entry.id, name: entry.name, status: entry.status,
      ...(entry.slug !== undefined ? { slug: entry.slug } : {}),
      ...(entry.bannerPath !== undefined ? { bannerPath: entry.bannerPath } : {}),
      ...(entry.bannerCrop !== undefined ? { bannerCrop: entry.bannerCrop ? cloneDualAspectBannerCrop(entry.bannerCrop) : null } : {}),
      ...(entry.officialUrl !== undefined ? { officialUrl: entry.officialUrl === null ? null : normalizeEventOfficialUrl(entry.officialUrl) } : {}),
      ...(entry.searchKeywords !== undefined ? { searchKeywords: entry.searchKeywords === null ? null : normalizeEventSearchKeywords(entry.searchKeywords) } : {}),
      ...(entry.taskCount !== undefined ? { taskCount: entry.taskCount } : {}),
      ...(entry.storedStatus !== undefined ? { storedStatus: entry.storedStatus } : {}),
      startsAt: entry.startsAt,
      ...(entry.effectiveStartsAt !== undefined ? { effectiveStartsAt: entry.effectiveStartsAt } : {}),
      ...(entry.effectiveEndsAt !== undefined ? { effectiveEndsAt: entry.effectiveEndsAt } : {}),
      ...readEventPreferences(entry), ...(entry.priorityMode !== undefined ? { priorityMode: decodeEventPriorityMode(entry.priorityMode) } : {}),
      ...(entry.priorityDisplayStyle !== undefined ? { priorityDisplayStyle: decodeResolvedPriorityDisplayStyle(entry.priorityDisplayStyle, '团队活动目录无法核对，请重试。') } : {}),
      days: [...entry.days].sort(),
      ...(entry.daySchedules !== undefined ? { daySchedules: entry.daySchedules.map((item: EventDayHours) => ({ ...item })) } : {}),
      locations: (entry.locations ?? []).map(({ venueName, hallNames }: ActivityLocation) => ({ venueName, hallNames: [...hallNames] })),
      canEnter: entry.canEnter,
      ...(typeof entry.hasFullAccess === 'boolean' ? { hasFullAccess: entry.hasFullAccess } : {}),
      canJoin: entry.canJoin === true,
      ...(entry.joinRole != null ? { joinRole: entry.joinRole } : {}),
      canManage: entry.canManage,
      ...(typeof entry.canManageLifecycle === 'boolean' ? { canManageLifecycle: entry.canManageLifecycle } : {}),
      membershipMode: entry.membershipMode,
      ...(recordCounts !== undefined ? { recordCounts } : {}) });
  }
  return { teamId, teamName: row.teamName, ...(row.teamSlug !== undefined ? { teamSlug: row.teamSlug as string | null } : {}), teamRole: row.teamRole as TeamRole, canManage: row.canManage, events };
}

export async function loadTeamActivityDirectory(client: SupabaseClient, userId: string, teamId: string, signal?: AbortSignal) {
  if (!isAccountId(userId) || !isAccountId(teamId)) throw new Error('请选择有效的团队。');
  const { data, error, status } = await rpcAsMember(client, userId, 'list_team_activity_directory', { p_team_id: teamId }, signal);
  if (error) throw new MemberRpcFailure(error.code === '42501' ? '当前账号无法读取团队活动目录，请刷新团队权限。'
    : '团队活动目录暂时无法读取。仍可进入下方已加入的活动。', error.code, status);
  return parseTeamActivityDirectory(data, teamId);
}

export async function joinDirectoryActivity(client: SupabaseClient, userId: string, teamId: string, eventId: string, signal: AbortSignal) {
  if (!isAccountId(userId) || !isAccountId(teamId) || !isAccountId(eventId)) throw new Error('请选择有效的活动。');
  const { data, error, status } = await rpcAsMember(client, userId, 'join_team_activity', {
    p_team_id: teamId, p_event_id: eventId,
  }, signal);
  signal.throwIfAborted();
  if (error) throw new MemberRpcFailure(error.code === '42501' || error.code === '22023'
    ? '当前账号无法加入这场活动，请刷新活动信息。' : '暂时无法确认加入结果，请重试。', error.code, status);
  if (data?.teamId !== teamId || data.eventId !== eventId) throw new Error('加入结果无法核对，请重试。');
  return { teamId, eventId };
}

export async function renameDirectoryTeam(client: SupabaseClient, userId: string, teamId: string, name: string, expectedName: string) {
  const nextName = name.trim();
  if (!isAccountId(userId) || !isAccountId(teamId) || !nextName || nextName.length > 120 || /[\u0000-\u001f\u007f]/u.test(nextName)) {
    throw new Error('请填写 1–120 字的团队名称，不含控制字符。');
  }
  const { data, error, status } = await rpcAsMember(client, userId, 'rename_team', {
    p_team_id: teamId, p_name: nextName, p_expected_name: expectedName,
  });
  if (error) throw new MemberRpcFailure(isConflictCode(error.code) ? '团队名称已由其他人修改，请核对当前名称后再保存。'
    : error.code === '42501' ? '当前账号已无法修改团队名称，请刷新团队权限。'
      : '团队名称尚未确认保存，可重试同一个名称。', error.code, status);
  if (data?.teamId !== teamId || data.name !== nextName) throw new Error('团队改名的结果无法核对，请刷新或重试。');
  return { teamId, name: nextName };
}

const statusOrder: Record<string, number> = { active: 0, prepared: 1, draft: 2, settling: 3, closed: 4, archived: 5 };
export function sortDirectoryActivities<T extends { id: string; status: string; startsAt: string | null; name: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => (statusOrder[a.status] ?? 6) - (statusOrder[b.status] ?? 6)
    || (a.startsAt === null ? Infinity : Date.parse(a.startsAt)) - (b.startsAt === null ? Infinity : Date.parse(b.startsAt))
    || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) || a.id.localeCompare(b.id));
}

// A directory entry describes visibility. Only the separate authorized workspace
// list can open the activity workspace; a fresh denial wins.
export function authorizedDirectoryActivity(entry: TeamActivityEntry, teamId: string, events: readonly EventRow[]): EventRow | undefined {
  return entry.canEnter ? events.find(event => event.id === entry.id && event.team_id === teamId) : undefined;
}
