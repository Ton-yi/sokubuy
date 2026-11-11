import type { SupabaseClient } from '@supabase/supabase-js';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import type { TeamRole } from './workspace-selection.ts';

export interface TeamMember {
  userId: string;
  displayName: string;
  role: TeamRole;
  formerOwner: boolean;
}
export interface TeamMemberRoster {
  revision: string;
  canManage: boolean;
  canTransferOwnership: boolean;
  members: TeamMember[];
}
export type TeamMemberChange =
  | { action: 'set_role'; targetUserId: string; role: 'admin' | 'member' }
  | { action: 'remove'; targetUserId: string }
  | { action: 'transfer_ownership'; targetUserId: string; displayName?: string };
export type TeamMemberAttempt = TeamMemberChange & { id: string; revision: string };

const roles = new Set<TeamRole>(['owner', 'admin', 'member', 'guest']);
const revisionPattern = /^(0|[1-9]\d{0,18})$/;
export const isAccountId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);
const isRevision = (value: unknown): value is string => typeof value === 'string' && revisionPattern.test(value);

export function parseTeamMemberAttempt(value: unknown): TeamMemberAttempt | null {
  if (!value || typeof value !== 'object') return null;
  const { id, revision, action, targetUserId, role, displayName } = value as Record<string, unknown>;
  if (!isAccountId(id) || !isAccountId(targetUserId) || !isRevision(revision)) return null;
  const base = { id, revision, targetUserId };
  if (action === 'set_role' && (role === 'admin' || role === 'member')) return { ...base, action, role };
  if (action === 'remove') return { ...base, action };
  if (action === 'transfer_ownership' && (displayName === undefined || (typeof displayName === 'string' && displayName.length <= 80))) {
    return { ...base, action, ...(displayName ? { displayName } : {}) };
  }
  return null;
}

export async function loadTeamMembers(client: SupabaseClient, userId: string, teamId: string): Promise<TeamMemberRoster> {
  const { data, error, status } = await rpcAsMember(client, userId, 'get_team_members', { p_team_id: teamId });
  if (error) {
    const message = error.code === '42501' ? '团队成员名单仅对团队成员开放。' : '团队成员暂时无法读取，请刷新后重试。';
    throw new MemberRpcFailure(message, error.code, status);
  }
  const invalid = () => new Error('团队成员名单无法核对，请刷新后重试。');
  if (data?.teamId !== teamId || !isRevision(data.revision) || typeof data.canManage !== 'boolean' ||
    typeof data.canTransferOwnership !== 'boolean' || !Array.isArray(data.members)) throw invalid();
  const members: TeamMember[] = [];
  const seen = new Set<string>();
  for (const member of data.members) {
    if (!isAccountId(member?.userId) || seen.has(member.userId) || typeof member.displayName !== 'string' ||
      !member.displayName.trim() || typeof member.formerOwner !== 'boolean' || !roles.has(member.role)) throw invalid();
    seen.add(member.userId);
    members.push(member);
  }
  const self = members.find(member => member.userId === userId);
  if (!self || data.canManage !== (self.role === 'owner' || self.role === 'admin') ||
    data.canTransferOwnership !== (self.role === 'owner')) throw invalid();
  return { revision: data.revision, canManage: data.canManage, canTransferOwnership: data.canTransferOwnership, members };
}

export async function updateTeamMember(client: SupabaseClient, userId: string, teamId: string, attempt: TeamMemberAttempt) {
  const args: Record<string, string> = {
    p_team_id: teamId, p_target_user_id: attempt.targetUserId, p_operation_id: attempt.id,
    p_action: attempt.action, p_expected_revision: attempt.revision,
  };
  if (attempt.action === 'set_role') args.p_role = attempt.role;
  if (attempt.action === 'transfer_ownership' && attempt.displayName) args.p_display_name = attempt.displayName;
  const { data, error, status } = await rpcAsMember(client, userId, 'update_team_member', args);
  if (error) {
    const message = error.code === '40001' ? '团队成员已有变更，请核对名单后重试。'
      : error.code === '23514' ? '团队至少要保留一位拥有者或管理者。请先晋升另一位成员。'
      : (error.code === '42501' || error.code === '22023') && /^[\u3000-\u9fff]/u.test(error.message) ? error.message
      : '暂时无法确认团队成员操作，请核对名单后重试。';
    throw new MemberRpcFailure(message, error.code, status);
  }
  if (data?.teamId !== teamId || data.revision !== (BigInt(attempt.revision) + 1n).toString() ||
    typeof data.duplicate !== 'boolean') {
    throw new Error('团队成员操作的结果尚未确认，请核对上次操作。');
  }
}
