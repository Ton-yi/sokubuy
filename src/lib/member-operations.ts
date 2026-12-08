import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isEventRole as isRole, type EventRole, type TeamRole } from './workspace-selection.ts';

export type MemberRole = EventRole;
export type MemberStatus = 'active' | 'revoked';
export interface EventMember { userId: string; displayName: string; role: MemberRole; status: MemberStatus; teamRole?: TeamRole; memberTeamRole?: TeamRole }
export interface EventInvitation { invitationId: string; role: 'runner' | 'viewer'; status: 'pending' | 'accepted' | 'revoked' | 'expired'; expiresAt: string }
export interface MemberRoster { canManage: boolean; canManageLeads: boolean; members: EventMember[]; invitations: EventInvitation[] }
interface Context { teamId: string; eventId: string }
interface BaseAttempt { id: string; userId: string }
export type MemberAttempt = BaseAttempt & (
  | { kind: 'create_invitation'; input: Context & { role: 'runner' | 'viewer'; token: string } }
  | { kind: 'revoke_invitation'; input: Context & { invitationId: string } }
  | { kind: 'update_member'; input: Context & { targetUserId: string; expectedRole: MemberRole; expectedStatus: MemberStatus; role: MemberRole; status: MemberStatus } }
  | { kind: 'accept_invitation'; input: { token: string; displayName: string } }
);
export interface CreatedInvitation extends Context { invitationId: string; role: 'runner' | 'viewer'; expiresAt: string; duplicate: boolean }
export interface RevokedInvitation { invitationId: string; duplicate: boolean }
export interface UpdatedMember { userId: string; role: MemberRole; status: MemberStatus; duplicate: boolean }
export interface AcceptedInvitation extends Context { role: MemberRole; duplicate: boolean }
export type MemberOperationData = CreatedInvitation | RevokedInvitation | UpdatedMember | AcceptedInvitation;
export interface MemberOperationResponse { data: MemberOperationData | null; error: { code: string; message: string } | null; status: number }
export interface MemberStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tokenPattern = /^[0-9a-f]{64}$/;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const isToken = (value: unknown): value is string => typeof value === 'string' && tokenPattern.test(value);
const isStatus = (value: unknown): value is MemberStatus => value === 'active' || value === 'revoked';
const isInviteRole = (value: unknown): value is 'runner' | 'viewer' => value === 'runner' || value === 'viewer';
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('云端返回内容无法核对，请保留原操作后重试。');
  return value as Record<string, unknown>;
}
function projectKey(projectRef: string, prefix: string): string {
  if (!/^[a-z0-9]{20}$/.test(projectRef)) throw new Error('成员操作的环境范围无效。');
  return `${prefix}:${projectRef}`;
}
export function memberAttemptKey(projectRef: string, userId: string): string {
  if (!isId(userId)) throw new Error('成员操作的账号范围无效。');
  return `${projectKey(projectRef, 'stallrun-member-attempt.v1')}:${userId}`;
}
function checkedAttempt(value: unknown, userId: string): MemberAttempt {
  const fail = () => { throw new Error('成员操作进度无法恢复。'); };
  if (!isId(userId)) return fail();
  const attempt = object(value);
  if (!isId(attempt.id) || attempt.userId !== userId) return fail();
  const input = object(attempt.input);
  const base = { id: attempt.id, userId };
  if (attempt.kind === 'accept_invitation') {
    if (!isToken(input.token) || typeof input.displayName !== 'string' || !input.displayName.trim() || input.displayName.length > 80) return fail();
    return { ...base, kind: attempt.kind, input: { token: input.token, displayName: input.displayName } };
  }
  if (!isId(input.teamId) || !isId(input.eventId)) return fail();
  const context = { teamId: input.teamId, eventId: input.eventId };
  if (attempt.kind === 'create_invitation') {
    if (!isInviteRole(input.role) || !isToken(input.token)) return fail();
    return { ...base, kind: attempt.kind, input: { ...context, role: input.role, token: input.token } };
  }
  if (attempt.kind === 'revoke_invitation') {
    if (!isId(input.invitationId)) return fail();
    return { ...base, kind: attempt.kind, input: { ...context, invitationId: input.invitationId } };
  }
  if (attempt.kind === 'update_member') {
    if (!isId(input.targetUserId) || !isRole(input.expectedRole) || !isStatus(input.expectedStatus) || !isRole(input.role) || !isStatus(input.status)) return fail();
    return { ...base, kind: attempt.kind, input: { ...context, targetUserId: input.targetUserId, expectedRole: input.expectedRole, expectedStatus: input.expectedStatus, role: input.role, status: input.status } };
  }
  return fail();
}
export function readMemberAttempt(storage: MemberStorage, projectRef: string, userId: string): MemberAttempt | null {
  const raw = storage.getItem(memberAttemptKey(projectRef, userId));
  if (raw === null) return null;
  if (raw.length > 4096) throw new Error('成员操作进度无法恢复。');
  const saved = object(JSON.parse(raw));
  if (saved.schemaVersion !== 1) throw new Error('成员操作进度无法恢复。');
  return checkedAttempt(saved.attempt, userId);
}
export function saveMemberAttempt(storage: MemberStorage, projectRef: string, attempt: MemberAttempt): void {
  const checked = checkedAttempt(attempt, attempt.userId);
  const previous = readMemberAttempt(storage, projectRef, attempt.userId);
  if (previous && JSON.stringify(previous) !== JSON.stringify(checked)) throw new Error('请先核对上次成员操作的结果。');
  storage.setItem(memberAttemptKey(projectRef, attempt.userId), JSON.stringify({ schemaVersion: 1, attempt: checked }));
}
export function clearMemberAttempt(storage: MemberStorage, projectRef: string, attempt: MemberAttempt): void {
  const current = readMemberAttempt(storage, projectRef, attempt.userId);
  if (current && JSON.stringify(current) === JSON.stringify(checkedAttempt(attempt, attempt.userId))) storage.removeItem(memberAttemptKey(projectRef, attempt.userId));
}
// A failed retry cannot prove that an earlier request with a lost response did not commit.
export function canClearMemberAttempt(isReplay: boolean, status: number, code: string): boolean {
  return !isReplay && status >= 400 && status < 500 &&
    (isConflictCode(code) || ['42501', '22023', '22P02', '23505', '23514', '42883', 'PGRST202', 'PGRST301', 'PGRST302'].includes(code));
}
export function createInvitationToken(source: Pick<Crypto, 'getRandomValues'> = globalThis.crypto): string {
  if (!source?.getRandomValues) throw new Error('当前浏览器无法安全生成邀请，请使用 HTTPS 后重试。');
  const bytes = source.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}
export function formatInvitationLink(token: string, baseUrl = window.location.href): string {
  if (!isToken(token)) throw new Error('邀请内容无效。');
  const url = new URL(baseUrl);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('邀请地址无效。');
  url.search = '';
  url.hash = `join=${token}`;
  return url.href;
}
export function parseInvitationToken(input: string, expectedOrigin = typeof window === 'undefined' ? undefined : window.location.origin): string | null {
  const value = input.trim();
  if (tokenPattern.test(value)) return value;
  const match = value.match(/^#join=([0-9a-f]{64})$/);
  if (match) return match[1];
  try {
    const url = new URL(value);
    if (!expectedOrigin || url.origin !== new URL(expectedOrigin).origin || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search) return null;
    return url.hash.match(/^#join=([0-9a-f]{64})$/)?.[1] ?? null;
  } catch { return null; }
}
function pendingTokenKey(projectRef: string): string { return projectKey(projectRef, 'stallrun-pending-invite.v1'); }
export function readPendingInviteToken(storage: MemberStorage, projectRef: string): string | null {
  const raw = storage.getItem(pendingTokenKey(projectRef));
  if (raw === null) return null;
  if (raw.length > 256) throw new Error('上次邀请无法恢复，请重新打开原邀请链接。');
  const saved = object(JSON.parse(raw));
  if (saved.schemaVersion !== 1 || !isToken(saved.token)) throw new Error('上次邀请无法恢复，请重新打开原邀请链接。');
  return saved.token;
}
export function savePendingInviteToken(storage: MemberStorage, projectRef: string, token: string): void {
  if (!isToken(token)) throw new Error('邀请内容无效。');
  storage.setItem(pendingTokenKey(projectRef), JSON.stringify({ schemaVersion: 1, token }));
}
export function clearPendingInviteToken(storage: MemberStorage, projectRef: string, token?: string): void {
  if (token === undefined || readPendingInviteToken(storage, projectRef) === token) storage.removeItem(pendingTokenKey(projectRef));
}

export function parseMemberRoster(value: unknown): MemberRoster {
  const row = object(value);
  if (typeof row.canManage !== 'boolean' || typeof row.canManageLeads !== 'boolean' || (row.canManageLeads && !row.canManage) || !Array.isArray(row.members) || !Array.isArray(row.invitations)) throw new Error('成员清单无法核对，请刷新后重试。');
  const members = row.members.map(value => {
    const member = object(value);
    const role = member.activityRole ?? member.role;
    if (!isId(member.userId) || typeof member.displayName !== 'string' || !member.displayName.trim() || member.displayName.length > 80 || !isRole(role) || !isStatus(member.status) || (!row.canManage && member.status !== 'active')) throw new Error('成员清单无法核对，请刷新后重试。');
    if (member.teamRole != null && !['owner', 'admin', 'member', 'guest'].includes(String(member.teamRole))) throw new Error('成员清单无法核对，请刷新后重试。');
    if (member.memberTeamRole != null && !['owner', 'admin', 'member', 'guest'].includes(String(member.memberTeamRole))) throw new Error('成员清单无法核对，请刷新后重试。');
    return { userId: member.userId, displayName: member.displayName, role, status: member.status,
      ...(member.teamRole == null ? {} : { teamRole: member.teamRole as TeamRole }),
      ...(member.memberTeamRole == null ? {} : { memberTeamRole: member.memberTeamRole as TeamRole }) };
  });
  const invitations = row.invitations.map(value => {
    const invitation = object(value);
    if (!isId(invitation.invitationId) || !isInviteRole(invitation.role) || typeof invitation.status !== 'string' || !['pending', 'accepted', 'revoked', 'expired'].includes(invitation.status) || !isDate(invitation.expiresAt)) throw new Error('邀请清单无法核对，请刷新后重试。');
    return { invitationId: invitation.invitationId, role: invitation.role, status: invitation.status as EventInvitation['status'], expiresAt: invitation.expiresAt };
  });
  if ((!row.canManage && invitations.length) || new Set(members.map(member => member.userId)).size !== members.length || new Set(invitations.map(invitation => invitation.invitationId)).size !== invitations.length) throw new Error('成员清单无法核对，请刷新后重试。');
  return { canManage: row.canManage, canManageLeads: row.canManageLeads, members, invitations };
}
export function parseMemberOperationData(attempt: MemberAttempt, value: unknown): MemberOperationData {
  const row = object(value);
  const fail = () => { throw new Error('云端结果尚未确认，请保留原操作后重试。'); };
  if (typeof row.duplicate !== 'boolean') return fail();
  if (attempt.kind === 'create_invitation') {
    if (!isId(row.invitationId) || row.teamId !== attempt.input.teamId || row.eventId !== attempt.input.eventId || row.role !== attempt.input.role || !isDate(row.expiresAt)) return fail();
    return { invitationId: row.invitationId, teamId: attempt.input.teamId, eventId: attempt.input.eventId, role: attempt.input.role, expiresAt: row.expiresAt, duplicate: row.duplicate };
  }
  if (attempt.kind === 'revoke_invitation') {
    if (row.invitationId !== attempt.input.invitationId) return fail();
    return { invitationId: attempt.input.invitationId, duplicate: row.duplicate };
  }
  if (attempt.kind === 'update_member') {
    if (row.userId !== attempt.input.targetUserId || row.role !== attempt.input.role || row.status !== attempt.input.status) return fail();
    return { userId: attempt.input.targetUserId, role: attempt.input.role, status: attempt.input.status, duplicate: row.duplicate };
  }
  const role = row.activityRole ?? row.role;
  if (!isId(row.teamId) || !isId(row.eventId) || !isRole(role)) return fail();
  return { teamId: row.teamId, eventId: row.eventId, role, duplicate: row.duplicate };
}
export class MemberRpcFailure extends Error {
  readonly code: string;
  readonly status: number;
  constructor(message: string, code: string, status: number) { super(message); this.name = 'MemberRpcFailure'; this.code = code; this.status = status; }
}
export async function rpcAsMember(client: SupabaseClient, userId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  const session = data.session;
  if (error || session?.user?.id !== userId || session.user.is_anonymous === true || typeof session.access_token !== 'string' || !session.access_token.trim()) {
    throw new MemberRpcFailure('登录账号已变化，请重新确认登录后核对操作。', 'SESSION_CHANGED', 401);
  }
  // The SDK resolves its default bearer lazily. Pin this request to the
  // account that owns the input even if another tab changes the session.
  const request = client.rpc(name, args).setHeader('Authorization', `Bearer ${session.access_token}`);
  return signal ? request.abortSignal(signal) : request;
}
export async function loadEventMembers(client: SupabaseClient, teamId: string, eventId: string, userId: string): Promise<MemberRoster> {
  if (!isId(teamId) || !isId(eventId) || !isId(userId)) throw new Error('请选择有效的活动。');
  const result = await rpcAsMember(client, userId, 'get_event_members', { p_team_id: teamId, p_event_id: eventId });
  if (result.error) throw new MemberRpcFailure('无法读取活动成员，请刷新后重试。', result.error.code, result.status);
  return parseMemberRoster(result.data);
}
export async function invokeMemberOperation(client: SupabaseClient, attempt: MemberAttempt): Promise<MemberOperationResponse> {
  const value = checkedAttempt(attempt, attempt.userId);
  let rpc: string, args: Record<string, string>;
  if (value.kind === 'accept_invitation') {
    rpc = 'accept_event_invitation';
    args = { p_token: value.input.token, p_display_name: value.input.displayName };
  } else {
    const input = value.input;
    args = { p_operation_id: value.id, p_team_id: input.teamId, p_event_id: input.eventId };
    if (value.kind === 'create_invitation') {
      rpc = 'create_event_invitation'; args.p_role = value.input.role; args.p_token = value.input.token;
    } else if (value.kind === 'revoke_invitation') {
      rpc = 'revoke_event_invitation'; args.p_invitation_id = value.input.invitationId;
    } else {
      rpc = 'update_event_member';
      Object.assign(args, { p_user_id: value.input.targetUserId, p_expected_role: value.input.expectedRole, p_expected_status: value.input.expectedStatus, p_role: value.input.role, p_status: value.input.status });
    }
  }
  const result = await rpcAsMember(client, value.userId, rpc, args);
  if (result.error) return { data: null, error: { code: result.error.code, message: '成员操作暂时未完成，请核对后重试。' }, status: result.status };
  return { data: parseMemberOperationData(value, result.data), error: null, status: result.status };
}
