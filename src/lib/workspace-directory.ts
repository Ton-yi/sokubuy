import type { SupabaseClient } from '@supabase/supabase-js';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import { isAccountId } from './team-members.ts';
import type { EventRow, TeamRole, TeamRow } from './workspace-selection.ts';

export type TeamDirectoryTab = 'participating' | 'managing' | 'owned';
export interface TeamActivityEntry {
  id: string;
  name: string;
  status: string;
  startsAt: string | null;
  days: string[];
  canEnter: boolean;
  canManage: boolean;
  membershipMode: 'legacy' | 'selected';
}
export interface TeamActivityDirectory {
  teamId: string;
  teamName: string;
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

export function teamDirectoryTab(team: TeamRow): TeamDirectoryTab {
  return team.role === 'owner' ? 'owned' : team.role === 'admin' ? 'managing' : 'participating';
}

export function parseTeamActivityDirectory(value: unknown, teamId: string): TeamActivityDirectory {
  const invalid = () => new Error('团队活动目录无法核对，请重试。');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const row = value as Record<string, unknown>;
  if (row.teamId !== teamId || !isAccountId(teamId) || !nonempty(row.teamName) ||
    !roles.has(row.teamRole as TeamRole) || typeof row.canManage !== 'boolean' ||
    row.canManage !== (row.teamRole === 'owner' || row.teamRole === 'admin') || !Array.isArray(row.events)) throw invalid();
  const seen = new Set<string>();
  const events: TeamActivityEntry[] = [];
  for (const entry of row.events) {
    if (!entry || !isAccountId(entry.id) || seen.has(entry.id) || !nonempty(entry.name) || !statuses.has(entry.status) ||
      !dateOrNull(entry.startsAt) || !Array.isArray(entry.days) || !entry.days.every(validDay) ||
      new Set(entry.days).size !== entry.days.length || typeof entry.canEnter !== 'boolean' ||
      typeof entry.canManage !== 'boolean' || (entry.canManage && !entry.canEnter) ||
      (entry.membershipMode !== 'legacy' && entry.membershipMode !== 'selected')) throw invalid();
    seen.add(entry.id);
    events.push({ id: entry.id, name: entry.name, status: entry.status, startsAt: entry.startsAt,
      days: [...entry.days].sort(), canEnter: entry.canEnter, canManage: entry.canManage, membershipMode: entry.membershipMode });
  }
  return { teamId, teamName: row.teamName, teamRole: row.teamRole as TeamRole, canManage: row.canManage, events };
}

export async function loadTeamActivityDirectory(client: SupabaseClient, userId: string, teamId: string) {
  if (!isAccountId(userId) || !isAccountId(teamId)) throw new Error('请选择有效的团队。');
  const { data, error, status } = await rpcAsMember(client, userId, 'list_team_activity_directory', { p_team_id: teamId });
  if (error) throw new MemberRpcFailure(error.code === '42501' ? '当前账号无法读取团队活动目录，请刷新团队权限。'
    : '团队活动目录暂时无法读取。仍可进入下方已加入的活动。', error.code, status);
  return parseTeamActivityDirectory(data, teamId);
}

export async function renameDirectoryTeam(client: SupabaseClient, userId: string, teamId: string, name: string, expectedName: string) {
  const nextName = name.trim();
  if (!isAccountId(userId) || !isAccountId(teamId) || !nextName || nextName.length > 120 || /[\u0000-\u001f\u007f]/u.test(nextName)) {
    throw new Error('请填写 1–120 字的团队名称，不含控制字符。');
  }
  const { data, error, status } = await rpcAsMember(client, userId, 'rename_team', {
    p_team_id: teamId, p_name: nextName, p_expected_name: expectedName,
  });
  if (error) throw new MemberRpcFailure(error.code === '40001' ? '团队名称已由其他人修改，请核对当前名称后再保存。'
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
// list can supply the activity that navigation opens; a fresh denial wins.
export function authorizedDirectoryActivity(entry: TeamActivityEntry, teamId: string, events: readonly EventRow[]): EventRow | undefined {
  return entry.canEnter ? events.find(event => event.id === entry.id && event.team_id === teamId) : undefined;
}
