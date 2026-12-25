import type { SupabaseClient } from '@supabase/supabase-js';
import { isConflictCode } from './conflict-code.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { PlatformSuperAdminError } from './platform-super-admin.ts';

export type PlatformUserFilter = 'all' | 'active' | 'suspended' | 'super_admin';

export type PlatformUserDirectoryStats = {
  totalUsers: number;
  activeLast7Days: number;
  suspendedUsers: number;
  superAdminUsers: number;
};

export type PlatformUserSummary = {
  userId: string;
  displayName: string;
  email: string;
  avatarPath: string | null;
  fallbackAvatarUrl: string | null;
  authProvider: string;
  createdAt: string | null;
  lastSignInAt: string | null;
  isSuperAdmin: boolean;
  isSuspended: boolean;
  suspendReason: string;
  adminNotePreview: string;
  version: number;
  ownedTeamCount: number;
  joinedTeamCount: number;
  eventCount: number;
};

export type PlatformUserDirectoryPage = {
  total: number;
  limit: number;
  offset: number;
  stats: PlatformUserDirectoryStats;
  items: PlatformUserSummary[];
};

export type PlatformUserTeamEntry = {
  teamId: string;
  teamName: string;
  role: string;
  membershipKind: string;
  joinedAt: string | null;
};

export type PlatformUserEventEntry = {
  eventId: string;
  teamId: string;
  teamName: string;
  eventName: string;
  status: string;
  role: string;
  startsAt: string | null;
};

export type PlatformUserDetail = PlatformUserSummary & {
  bannedUntil: string | null;
  adminNote: string;
  updatedAt: string | null;
  updatedBy: string | null;
  teams: PlatformUserTeamEntry[];
  recentEvents: PlatformUserEventEntry[];
};

export type PlatformUserGovernanceSaveInput = {
  userId: string;
  expectedVersion: number;
  isSuspended: boolean;
  suspendReason: string;
  adminNote: string;
};

export type PlatformUserGovernanceSaved = {
  userId: string;
  isSuspended: boolean;
  suspendReason: string;
  adminNote: string;
  adminNotePreview: string;
  version: number;
  updatedAt: string | null;
  updatedBy: string | null;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asNonNegInt(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function decodeUserSummary(raw: unknown): PlatformUserSummary {
  if (!isRecord(raw) || typeof raw.userId !== 'string' || !UUID_RE.test(raw.userId)) {
    throw new PlatformSuperAdminError('unknown', '用户目录条目格式无效。');
  }
  return {
    userId: raw.userId,
    displayName: asString(raw.displayName, 'User'),
    email: asString(raw.email, ''),
    avatarPath: asNullableString(raw.avatarPath),
    fallbackAvatarUrl: asNullableString(raw.fallbackAvatarUrl),
    authProvider: asString(raw.authProvider, 'email'),
    createdAt: asNullableString(raw.createdAt),
    lastSignInAt: asNullableString(raw.lastSignInAt),
    isSuperAdmin: Boolean(raw.isSuperAdmin),
    isSuspended: Boolean(raw.isSuspended),
    suspendReason: asString(raw.suspendReason, ''),
    adminNotePreview: asString(raw.adminNotePreview, ''),
    version: asNonNegInt(raw.version),
    ownedTeamCount: asNonNegInt(raw.ownedTeamCount),
    joinedTeamCount: asNonNegInt(raw.joinedTeamCount),
    eventCount: asNonNegInt(raw.eventCount),
  };
}

export function decodePlatformUserPage(raw: unknown): PlatformUserDirectoryPage {
  if (!isRecord(raw) || !Array.isArray(raw.items) || !isRecord(raw.stats)) {
    throw new PlatformSuperAdminError('unknown', '用户目录响应格式无效。');
  }
  return {
    total: asNonNegInt(raw.total),
    limit: Math.max(1, asNonNegInt(raw.limit) || 20),
    offset: asNonNegInt(raw.offset),
    stats: {
      totalUsers: asNonNegInt(raw.stats.totalUsers),
      activeLast7Days: asNonNegInt(raw.stats.activeLast7Days),
      suspendedUsers: asNonNegInt(raw.stats.suspendedUsers),
      superAdminUsers: asNonNegInt(raw.stats.superAdminUsers),
    },
    items: raw.items.map(decodeUserSummary),
  };
}

export function decodePlatformUserDetail(raw: unknown): PlatformUserDetail {
  const base = decodeUserSummary(raw);
  const rec = raw as Record<string, unknown>;
  const teamsRaw = Array.isArray(rec.teams) ? rec.teams : [];
  const eventsRaw = Array.isArray(rec.recentEvents) ? rec.recentEvents : [];
  return {
    ...base,
    bannedUntil: asNullableString(rec.bannedUntil),
    adminNote: asString(rec.adminNote, ''),
    updatedAt: asNullableString(rec.updatedAt),
    updatedBy: asNullableString(rec.updatedBy),
    teams: teamsRaw
      .filter(isRecord)
      .filter(row => typeof row.teamId === 'string')
      .map(row => ({
        teamId: row.teamId as string,
        teamName: asString(row.teamName),
        role: asString(row.role, 'member'),
        membershipKind: asString(row.membershipKind, 'member'),
        joinedAt: asNullableString(row.joinedAt),
      })),
    recentEvents: eventsRaw
      .filter(isRecord)
      .filter(row => typeof row.eventId === 'string' && typeof row.teamId === 'string')
      .map(row => ({
        eventId: row.eventId as string,
        teamId: row.teamId as string,
        teamName: asString(row.teamName),
        eventName: asString(row.eventName),
        status: asString(row.status, 'draft'),
        role: asString(row.role, 'viewer'),
        startsAt: asNullableString(row.startsAt),
      })),
  };
}

export function decodePlatformUserGovernanceSaved(raw: unknown): PlatformUserGovernanceSaved {
  if (!isRecord(raw) || typeof raw.userId !== 'string' || !UUID_RE.test(raw.userId)) {
    throw new PlatformSuperAdminError('unknown', '账号治理保存响应无效。');
  }
  return {
    userId: raw.userId,
    isSuspended: Boolean(raw.isSuspended),
    suspendReason: asString(raw.suspendReason, ''),
    adminNote: asString(raw.adminNote, ''),
    adminNotePreview: asString(raw.adminNotePreview, ''),
    version: asNonNegInt(raw.version),
    updatedAt: asNullableString(raw.updatedAt),
    updatedBy: asNullableString(raw.updatedBy),
  };
}

async function callAdminUserRpc(
  client: SupabaseClient,
  userId: string,
  fn: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<unknown> {
  if (!UUID_RE.test(userId)) {
    throw new PlatformSuperAdminError('forbidden', '当前登录状态无效，请重新登录。');
  }
  const activeController = signal ? null : new AbortController();
  const baseSignal = signal ?? activeController!.signal;
  return withFieldRequestDeadline(baseSignal, async deadline => {
    const bearer = await mapRequestBearer(client, userId, deadline);
    const { data, error } = await client
      .rpc(fn, params)
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    await mapRequestBearer(client, userId, deadline);
    if (error) {
      const code = typeof error.code === 'string' ? error.code : undefined;
      if (isConflictCode(code)) {
        throw new PlatformSuperAdminError('conflict', '该用户的治理记录已被其他管理员更新，请刷新后重试。', { rpcCode: code });
      }
      if (code === '42501') {
        throw new PlatformSuperAdminError('forbidden', '无权执行此平台超管操作（超级管理员账号不可被停用）。', { rpcCode: code });
      }
      if (code === '22023') {
        throw new PlatformSuperAdminError('validation', '提交的参数无效或超出长度限制，请检查后重试。', { rpcCode: code });
      }
      if (code === '42883' || code === 'PGRST202') {
        throw new PlatformSuperAdminError('unavailable', '云端用户治理迁移尚未应用，请先推送最新数据库迁移。', { rpcCode: code });
      }
      throw new PlatformSuperAdminError('unknown', '平台用户管理请求失败，请稍后重试。', { rpcCode: code });
    }
    return data;
  });
}

export async function listPlatformUsers(
  client: SupabaseClient,
  userId: string,
  options: { search?: string; filter?: PlatformUserFilter; limit?: number; offset?: number } = {},
  signal?: AbortSignal,
): Promise<PlatformUserDirectoryPage> {
  const raw = await callAdminUserRpc(
    client,
    userId,
    'platform_admin_list_users',
    {
      p_search: options.search?.trim() || null,
      p_filter: options.filter ?? 'all',
      p_limit: options.limit ?? 20,
      p_offset: options.offset ?? 0,
    },
    signal,
  );
  return decodePlatformUserPage(raw);
}

export async function getPlatformUserDetail(
  client: SupabaseClient,
  userId: string,
  targetUserId: string,
  signal?: AbortSignal,
): Promise<PlatformUserDetail> {
  const raw = await callAdminUserRpc(
    client,
    userId,
    'platform_admin_get_user_detail',
    { p_user_id: targetUserId },
    signal,
  );
  return decodePlatformUserDetail(raw);
}

export async function updatePlatformUserGovernance(
  client: SupabaseClient,
  userId: string,
  input: PlatformUserGovernanceSaveInput,
  signal?: AbortSignal,
): Promise<PlatformUserGovernanceSaved> {
  const raw = await callAdminUserRpc(
    client,
    userId,
    'platform_admin_update_user_governance',
    {
      p_user_id: input.userId,
      p_expected_version: input.expectedVersion,
      p_is_suspended: input.isSuspended,
      p_suspend_reason: input.suspendReason.trim(),
      p_admin_note: input.adminNote.trim(),
    },
    signal,
  );
  return decodePlatformUserGovernanceSaved(raw);
}
