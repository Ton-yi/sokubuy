import { isConflictCode } from './conflict-code.ts';
import { decodeEventPriorityMode, type EventPriorityMode } from '../domain/priority.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isValidEventBannerPath } from './event-banner.ts';
import { isEventManager, isEventRole, type EventRole, type TeamRole, type WorkspaceSelection } from './workspace-selection.ts';

export type OutsiderPrivacy = 'low' | 'high';
export type JoinRole = Exclude<TeamRole, 'owner'>;
export type AccessSettings = { teamId: string; eventId: string | null; enabled: boolean; revision: number; joinRole: JoinRole; passphrase: string | null };
export type AccessTeamSpace = { id: string; name: string; role: TeamRole; isMine: boolean; canManage: boolean; membershipKind: 'member' };
export type AccessEventSpace = { priorityMode?: EventPriorityMode; id: string; teamId: string; name: string; teamName: string; role: EventRole; teamRole: TeamRole;
  status: string; storedStatus?: string; startsAt: string | null; effectiveStartsAt?: string | null; effectiveEndsAt?: string | null;
  isMine: boolean; canManage: boolean; isGuest: boolean; membershipKind: 'member' | 'event_guest';
  privacy: OutsiderPrivacy; canViewMemberProfiles: boolean; bannerPath?: string | null };
export type MyAccessSpaces = { teams: AccessTeamSpace[]; events: AccessEventSpace[] };
export type AccessSettingsInput = { teamId: string; eventId: string | null; expectedRevision: number; enabled: boolean;
  passphrase: string | null; joinRole: JoinRole; operationId: string };
export type JoinPassphraseInput = { kind: 'team' | 'event'; passphrase: string; displayName: string; operationId: string };
export type JoinedAccess = WorkspaceSelection & { ok: true; teamName: string; eventName: string | null; membershipKind: 'member' | 'event_guest'; duplicate: boolean };
export type JoinAccessResult = JoinedAccess | { ok: false; reason: 'unavailable' | 'rate_limited'; retryAfterSeconds?: number };
export type AccessSettingsDraft = { settings: AccessSettings; enabled: boolean; joinRole: JoinRole; passphrase: string;
  attempt?: { key: string; id: string } };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const controls = /[\u0000-\u001f\u007f-\u009f]/u;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const isName = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= 200 && !controls.test(value);
const isPrivacy = (value: unknown): value is OutsiderPrivacy => value === 'low' || value === 'high';
const isJoinRole = (value: unknown): value is JoinRole => value === 'admin' || value === 'member' || value === 'guest';
const isTeamRole = (value: unknown): value is TeamRole => value === 'owner' || isJoinRole(value);
const statuses = new Set(['draft', 'prepared', 'active', 'settling', 'closed', 'archived']);
const isDate = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('账户参与资料无法识别，请重新读取。');
  return value as Record<string, unknown>;
};
function requireId(...values: string[]): void { if (!values.every(isId)) throw new Error('团队或活动编号无效。'); }

/** Same normalization as the server; secrets stay in the current form and are never persisted locally. */
export function normalizeAccessPassphrase(value: string): string {
  const normalized = value.normalize('NFKC').trim();
  const bytes = new TextEncoder().encode(normalized).length;
  if (bytes < 6 || [...normalized].length > 64 || bytes > 128 || controls.test(normalized)) {
    throw new Error('合言葉至少需 6 字节，最多 64 个字符且不超过 128 字节，不能包含换行或控制字符。');
  }
  return normalized;
}

/** Per-mounted-account memory only. Never serializes drafts to browser storage. */
export function createAccessSettingsDraftCache() {
  let owner: string | undefined;
  const drafts = new Map<string, AccessSettingsDraft>();
  function scope(userId: string, teamId?: string, eventId?: string | null): string {
    requireId(userId, ...(teamId ? [teamId] : []), ...(eventId ? [eventId] : []));
    if (owner !== userId) { drafts.clear(); owner = userId; }
    return `${teamId ?? ''}:${eventId ?? 'team'}`;
  }
  return {
    read(userId: string, teamId: string, eventId: string | null): AccessSettingsDraft | undefined {
      const value = drafts.get(scope(userId, teamId, eventId));
      return value ? structuredClone(value) : undefined;
    },
    write(userId: string, value: AccessSettingsDraft): void {
      drafts.set(scope(userId, value.settings.teamId, value.settings.eventId), structuredClone(value));
    },
    remove(userId: string, teamId: string, eventId: string | null): void { drafts.delete(scope(userId, teamId, eventId)); },
    hasDrafts(userId: string): boolean { scope(userId); return drafts.size > 0; },
    clear(): void { drafts.clear(); owner = undefined; },
  };
}
export type AccessSettingsDraftCache = ReturnType<typeof createAccessSettingsDraftCache>;
export function normalizeAccessDisplayName(value: string): string {
  const normalized = value.normalize('NFKC').trim();
  if (!normalized || [...normalized].length > 80 || controls.test(normalized)) throw new Error('请填写 1–80 个字符的显示名。');
  return normalized;
}

async function bearer(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted(); requireId(userId);
  const { data, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  if (error || data.session?.user.id !== userId || data.session.user.is_anonymous === true ||
    typeof data.session.access_token !== 'string' || !data.session.access_token.trim()) throw new Error('登录账号已变化，请重新登录后操作。');
  return `Bearer ${data.session.access_token}`;
}
async function rpc(client: SupabaseClient, userId: string, name: string, parameters: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const selectedUser = userId, input = structuredClone(parameters);
  const authorization = await bearer(client, selectedUser, signal);
  const request = client.rpc(name, input).setHeader('Authorization', authorization);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await bearer(client, selectedUser, signal);
  if (error?.code === '42501') throw new Error('当前账号无权修改这些加入设置，请刷新权限。');
  if (isConflictCode(error?.code)) throw new Error('加入设置已被其他页面修改，请重新读取后再保存。');
  if (error?.code === '22023') throw new Error('请核对合言葉、显示名及加入角色后重试。');
  if (error?.code === '23505' && name === 'save_access_role_settings') throw new Error('该合言葉已被其他团队或活动占用，请换一个。');
  if (error) throw new Error('操作结果尚未确认，请保留当前输入重试。');
  return data;
}
function decodeSettings(value: unknown, teamId: string, eventId: string | null): AccessSettings {
  const row = record(value);
  if (row.teamId !== teamId || row.eventId !== eventId || typeof row.enabled !== 'boolean' ||
    !Number.isSafeInteger(row.revision) || Number(row.revision) < 0 || !isJoinRole(row.joinRole) ||
    (row.passphrase !== null && (typeof row.passphrase !== 'string' || !row.enabled || normalizeAccessPassphrase(row.passphrase) !== row.passphrase))) {
    throw new Error('加入设置的范围或版本无法核对，请重新读取。');
  }
  return { teamId, eventId, enabled: row.enabled, revision: row.revision as number, joinRole: row.joinRole, passphrase: row.passphrase as string | null };
}
export async function loadAccessSettings(client: SupabaseClient, userId: string, teamId: string, eventId: string | null, signal?: AbortSignal): Promise<AccessSettings> {
  requireId(teamId, ...(eventId ? [eventId] : []));
  return decodeSettings(await rpc(client, userId, 'get_access_settings', { p_team_id: teamId, p_event_id: eventId }, signal), teamId, eventId);
}
export async function saveAccessSettings(client: SupabaseClient, userId: string, input: AccessSettingsInput, signal?: AbortSignal): Promise<AccessSettings> {
  const selected = { ...input };
  requireId(selected.teamId, selected.operationId, ...(selected.eventId ? [selected.eventId] : []));
  if (!Number.isSafeInteger(selected.expectedRevision) || selected.expectedRevision < 0 || typeof selected.enabled !== 'boolean' ||
    !isJoinRole(selected.joinRole)) throw new Error('加入设置无效，请重新读取。');
  const passphrase = selected.passphrase === null ? null : normalizeAccessPassphrase(selected.passphrase);
  const row = decodeSettings(await rpc(client, userId, 'save_access_role_settings', { p_team_id: selected.teamId, p_event_id: selected.eventId,
    p_expected_revision: selected.expectedRevision, p_enabled: selected.enabled, p_passphrase: passphrase,
    p_join_role: selected.joinRole, p_operation_id: selected.operationId }, signal), selected.teamId, selected.eventId);
  if (row.revision !== selected.expectedRevision + 1 || row.enabled !== selected.enabled || row.joinRole !== selected.joinRole) throw new Error('保存结果无法核对，请重新读取加入设置。');
  return row;
}
export async function loadMyAccessSpaces(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<MyAccessSpaces> {
  const result = record(await rpc(client, userId, 'list_my_access_spaces', {}, signal));
  if (!Array.isArray(result.teams) || !Array.isArray(result.events)) throw new Error('团队与活动清单无法识别。');
  const teams = result.teams.map(value => {
    const row = record(value);
    if (!isId(row.id) || !isName(row.name) || !isTeamRole(row.role) || typeof row.isMine !== 'boolean' || typeof row.canManage !== 'boolean' || row.membershipKind !== 'member') throw new Error('团队清单资料无效。');
    return { id: row.id, name: row.name, role: row.role, isMine: row.isMine, canManage: row.canManage, membershipKind: 'member' as const };
  });
  const events = result.events.map(value => {
    const row = record(value);
    const role = row.activityRole ?? row.role;
    if (!isId(row.id) || !isId(row.teamId) || !isName(row.name) || !isName(row.teamName) || !isEventRole(role) || !isTeamRole(row.teamRole) ||
      (row.bannerPath != null && !isValidEventBannerPath(row.teamId, row.id, row.bannerPath)) ||
      typeof row.status !== 'string' || !statuses.has(row.status) ||
      (row.storedStatus !== undefined && (typeof row.storedStatus !== 'string' || !statuses.has(row.storedStatus))) ||
      (row.startsAt !== null && !isDate(row.startsAt)) ||
      (row.effectiveStartsAt !== undefined && row.effectiveStartsAt !== null && !isDate(row.effectiveStartsAt)) ||
      (row.effectiveEndsAt !== undefined && row.effectiveEndsAt !== null && !isDate(row.effectiveEndsAt)) ||
      typeof row.isMine !== 'boolean' || typeof row.canManage !== 'boolean' || typeof row.isGuest !== 'boolean' ||
      !['member', 'event_guest'].includes(String(row.membershipKind)) || row.isGuest !== (row.membershipKind === 'event_guest') ||
      !isPrivacy(row.privacy) || typeof row.canViewMemberProfiles !== 'boolean' || (row.isGuest && !isEventManager(role) && row.privacy === 'high' && row.canViewMemberProfiles)) throw new Error('活动清单资料无效。');
    return { id: row.id, teamId: row.teamId, name: row.name, teamName: row.teamName, role, teamRole: row.teamRole,
      ...(row.bannerPath !== undefined ? { bannerPath: row.bannerPath as string | null } : {}),
      priorityMode: decodeEventPriorityMode(row.priorityMode), status: row.status,
      ...(row.storedStatus !== undefined ? { storedStatus: row.storedStatus as string } : {}),
      startsAt: row.startsAt as string | null,
      ...(row.effectiveStartsAt !== undefined ? { effectiveStartsAt: row.effectiveStartsAt as string | null } : {}),
      ...(row.effectiveEndsAt !== undefined ? { effectiveEndsAt: row.effectiveEndsAt as string | null } : {}),
      isMine: row.isMine, canManage: row.canManage, isGuest: row.isGuest,
      membershipKind: row.membershipKind as 'member' | 'event_guest', privacy: row.privacy, canViewMemberProfiles: row.canViewMemberProfiles };
  });
  if (new Set(teams.map(row => row.id)).size !== teams.length || new Set(events.map(row => row.id)).size !== events.length) throw new Error('团队与活动清单出现重复资料，请重新读取。');
  return { teams, events };
}
export async function joinByPassphrase(client: SupabaseClient, userId: string, input: JoinPassphraseInput, signal?: AbortSignal): Promise<JoinAccessResult> {
  const selected = { ...input }; requireId(selected.operationId);
  if (selected.kind !== 'team' && selected.kind !== 'event') throw new Error('请选择加入团队或活动。');
  const passphrase = normalizeAccessPassphrase(selected.passphrase), displayName = normalizeAccessDisplayName(selected.displayName);
  const row = record(await rpc(client, userId, 'join_by_passphrase', { p_kind: selected.kind, p_passphrase: passphrase,
    p_display_name: displayName, p_operation_id: selected.operationId }, signal));
  if (row.ok === false && (row.reason === 'unavailable' || row.reason === 'rate_limited')) {
    if (row.retryAfterSeconds !== undefined && (!Number.isSafeInteger(row.retryAfterSeconds) || Number(row.retryAfterSeconds) < 1 || Number(row.retryAfterSeconds) > 86400)) throw new Error('加入结果无法核对，请稍后重新读取。');
    return { ok: false, reason: row.reason, ...(row.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: row.retryAfterSeconds as number }) };
  }
  if (row.ok !== true || !isId(row.teamId) || (selected.kind === 'team' ? row.eventId !== null || row.eventName !== null || row.membershipKind !== 'member' : !isId(row.eventId) || !isName(row.eventName)) ||
    !isName(row.teamName) || !['member', 'event_guest'].includes(String(row.membershipKind)) || typeof row.duplicate !== 'boolean') throw new Error('加入结果的团队或活动范围无法核对，请重新读取。');
  return { ok: true, teamId: row.teamId, eventId: row.eventId as string | null, teamName: row.teamName,
    eventName: row.eventName as string | null, membershipKind: row.membershipKind as 'member' | 'event_guest', duplicate: row.duplicate };
}
