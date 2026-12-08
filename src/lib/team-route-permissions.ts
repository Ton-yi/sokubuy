import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';

export interface TeamRoutePermissions {
  teamId: string;
  membersCanManageRouteVisibility: boolean;
  membersCanDeleteRoutes: boolean;
}

export interface TeamRoutePermissionsUpdate {
  operationId: string;
  expectedManageVisibility: boolean;
  expectedDeleteRoutes: boolean;
  membersCanManageRouteVisibility: boolean;
  membersCanDeleteRoutes: boolean;
}

export function parseTeamRoutePermissions(raw: unknown, teamId: string): TeamRoutePermissions {
  if (!raw || typeof raw !== 'object' || !('teamId' in raw) || raw.teamId !== teamId ||
    !('membersCanManageRouteVisibility' in raw) || typeof raw.membersCanManageRouteVisibility !== 'boolean' ||
    !('membersCanDeleteRoutes' in raw) || typeof raw.membersCanDeleteRoutes !== 'boolean') {
    throw new Error('团队路线权限无法核对，请刷新后重试。');
  }
  return { teamId, membersCanManageRouteVisibility: raw.membersCanManageRouteVisibility, membersCanDeleteRoutes: raw.membersCanDeleteRoutes };
}

export async function loadTeamRoutePermissions(client: SupabaseClient, userId: string, teamId: string) {
  const { data, error, status } = await rpcAsMember(client, userId, 'get_team_route_permissions', { p_team_id: teamId });
  if (error) throw new MemberRpcFailure(error.code === '42501' ? '只有团队拥有者和管理者可以查看团队路线权限设置。'
    : '团队路线权限暂时无法读取。', error.code, status);
  return parseTeamRoutePermissions(data, teamId);
}

export async function saveTeamRoutePermissions(client: SupabaseClient, userId: string, teamId: string, update: TeamRoutePermissionsUpdate) {
  // rpcAsMember uses text arguments. PostgreSQL decodes these as the RPC's boolean parameter types.
  const { data, error, status } = await rpcAsMember(client, userId, 'set_team_route_permissions', {
    p_team_id: teamId, p_operation_id: update.operationId,
    p_expected_manage_visibility: String(update.expectedManageVisibility), p_expected_delete_routes: String(update.expectedDeleteRoutes),
    p_members_can_manage_route_visibility: String(update.membersCanManageRouteVisibility),
    p_members_can_delete_routes: String(update.membersCanDeleteRoutes),
  });
  if (error) throw new MemberRpcFailure(isConflictCode(error.code) ? '团队路线权限设置已有变更，请刷新后重试。'
    : error.code === '42501' ? '只有团队拥有者和管理者可以更改团队路线权限设置。' : '未能确认团队路线权限更新。', error.code, status);
  const result = parseTeamRoutePermissions(data, teamId);
  if (typeof data.duplicate !== 'boolean' || result.membersCanManageRouteVisibility !== update.membersCanManageRouteVisibility ||
    result.membersCanDeleteRoutes !== update.membersCanDeleteRoutes) throw new Error('团队路线权限更新结果无法核对。');
  return { ...result, duplicate: data.duplicate as boolean };
}
