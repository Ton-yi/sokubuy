import { readEventPreferences, type EventPreferences } from './event-preferences.ts';
import { isConflictCode } from './conflict-code.ts';
import { decodeEventPriorityMode, decodeResolvedPriorityDisplayStyle, type EventPriorityMode, type ResolvedPriorityDisplayStyle } from '../domain/priority.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  cloneDualAspectBannerCrop,
  isValidDualAspectBannerCrop,
  type DualAspectBannerCrop,
} from './dual-aspect-crop.ts';
import { isValidEventBannerPath } from './event-banner.ts';
import { isValidPersistedRouteSlug, isValidRouteSlug, normalizeSlugInput } from './clean-routes.ts';
import { parseTeamProfileSummary, type TeamProfileSummary } from './team-profile.ts';
import { normalizeEventOfficialUrl } from './event-official-url.ts';
import { normalizeEventSearchKeywords } from './event-search-keywords.ts';
import { isEventManager, isEventRole, type EventRole, type TeamRole, type WorkspaceSelection } from './workspace-selection.ts';

export type OutsiderPrivacy = 'low' | 'high';
export type JoinRole = Exclude<TeamRole, 'owner'>;
export type PassphraseScope = 'team' | 'event' | 'day';
export type AccessSettings = { teamId: string; eventId: string | null; enabled: boolean; revision: number; joinRole: JoinRole; passphrase: string | null };
export type AccessPassphraseSlot = {
  scope: PassphraseScope;
  teamId: string;
  eventId: string | null;
  eventDay: string | null;
  joinRole: JoinRole;
  enabled: boolean;
  revision: number;
  passphrase: string | null;
  teamSlug: string | null;
  eventSlug: string | null;
};
export type AccessPassphraseSlotsResponse = {
  scope: PassphraseScope;
  teamId: string;
  eventId: string | null;
  eventDay: string | null;
  teamSlug: string | null;
  eventSlug: string | null;
  privacy: OutsiderPrivacy | null;
  slots: AccessPassphraseSlot[];
};
export type SetAccessPassphraseSlotInput = {
  teamId: string;
  eventId: string | null;
  eventDay: string | null;
  joinRole: JoinRole;
  expectedRevision: number;
  enabled: boolean;
  passphrase: string | null;
  operationId: string;
};
export type JoinScopedPassphraseInput = {
  scope: PassphraseScope;
  passphrase: string;
  displayName: string;
  operationId: string;
  teamKey?: string | null;
  eventKey?: string | null;
  dayKey?: string | null;
};
export type JoinedScopedAccess = WorkspaceSelection & {
  ok: true;
  scope: PassphraseScope;
  eventDay: string | null;
  teamSlug: string | null;
  eventSlug: string | null;
  teamName: string;
  eventName: string | null;
  joinRole: JoinRole;
  membershipKind: 'member' | 'event_guest';
  duplicate: boolean;
};
export type JoinScopedAccessResult =
  | JoinedScopedAccess
  | { ok: false; reason: 'unavailable' | 'rate_limited'; retryAfterSeconds?: number };
export type ResolvedCleanRouteTarget =
  | { found: false }
  | {
      found: true;
      scope: PassphraseScope;
      teamId: string;
      teamSlug: string | null;
      teamName: string;
      eventId: string | null;
      eventSlug: string | null;
      eventName: string | null;
      eventDay: string | null;
      dayIndex: number | null;
    };
export type UpdateTeamSlugResult = { teamId: string; slug: string | null };
export type UpdateEventSlugResult = { teamId: string; eventId: string; slug: string | null };
export type AccessTeamSpace = Partial<TeamProfileSummary> & { id: string; name: string; slug?: string | null; role: TeamRole; isMine: boolean; canManage: boolean; membershipKind: 'member' };
export type AccessEventSpace = Partial<EventPreferences> & { priorityMode?: EventPriorityMode; priorityDisplayStyle?: ResolvedPriorityDisplayStyle; id: string; teamId: string; name: string; teamName: string; slug?: string | null; teamSlug?: string | null; role: EventRole; teamRole: TeamRole;
  status: string; storedStatus?: string; startsAt: string | null; effectiveStartsAt?: string | null; effectiveEndsAt?: string | null;
  isMine: boolean; canManage: boolean; isGuest: boolean; membershipKind: 'member' | 'event_guest';
  privacy: OutsiderPrivacy; canViewMemberProfiles: boolean; bannerPath?: string | null;
  bannerCrop?: DualAspectBannerCrop | null; officialUrl?: string | null; searchKeywords?: string | null; joinedAt?: string | null;
  days?: string[]; venueNames?: string[]; hallCount?: number; taskCount?: number };
export type MyAccessSpaces = {
  teams: AccessTeamSpace[];
  events: AccessEventSpace[];
  platformSuspended?: boolean;
  suspendReason?: string;
};
export type AccessSettingsInput = { teamId: string; eventId: string | null; expectedRevision: number; enabled: boolean;
  passphrase: string | null; joinRole: JoinRole; operationId: string };
export type JoinPassphraseInput = { kind: 'team' | 'event'; passphrase: string; displayName: string; operationId: string };
export type JoinedAccess = WorkspaceSelection & { ok: true; teamName: string; eventName: string | null; membershipKind: 'member' | 'event_guest'; duplicate: boolean };
export type JoinAccessResult = JoinedAccess | { ok: false; reason: 'unavailable' | 'rate_limited'; retryAfterSeconds?: number };
export type AccessSettingsDraft = { settings: AccessSettings; enabled: boolean; joinRole: JoinRole; passphrase: string;
  attempt?: { key: string; id: string } };
export type AccessSlotDraft = { slot: AccessPassphraseSlot; enabled: boolean; passphrase: string;
  attempt?: { key: string; id: string } };
export type AccessRpcErrorKind =
  | 'service_unavailable'
  | 'timeout'
  | 'network'
  | 'auth'
  | 'permission'
  | 'conflict'
  | 'rate_limited'
  | 'schema_mismatch'
  | 'validation'
  | 'invalid_response'
  | 'unknown';
export type AccessReadFailureDiagnostic = {
  kind: AccessRpcErrorKind;
  operation?: string;
  code?: string;
  status?: number;
  reason: string;
};

const safeErrorCodePattern = /^(?:PGRST[0-9]{3}|[0-9A-Z]{5})$/;
const networkMessagePattern = /(?:failed to fetch|networkerror|load failed|fetch failed|err_network|econnrefused|econnreset|etimedout|offline)/i;
const serviceUnavailableCodes = new Set(['PGRST000', 'PGRST001', 'PGRST002', 'PGRST003']);
const authErrorCodes = new Set(['PGRST301', 'PGRST302', 'PGRST303']);
const schemaMismatchCodes = new Set(['PGRST202', '42883']);

function normalizeSafeErrorCode(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().toUpperCase();
  return safeErrorCodePattern.test(trimmed) ? trimmed : undefined;
}

function normalizeSafeHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 400 && value <= 599 ? value : undefined;
}

function isServiceUnavailableStatus(status?: number): boolean {
  return status !== undefined && (status === 500 || status === 502 || status === 503 || (status >= 520 && status <= 530));
}

function isTimeoutStatus(status?: number): boolean {
  return status === 408 || status === 504;
}

export function isAbortError(cause: unknown): boolean {
  return Boolean(
    cause &&
    typeof cause === 'object' &&
    (('name' in cause && cause.name === 'AbortError') || ('code' in cause && cause.code === 'ABORT_ERR')),
  );
}

function isTimeoutCause(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false;
  if ('name' in cause && cause.name === 'TimeoutError') return true;
  if ('message' in cause && typeof cause.message === 'string' && /(?:超时|timeout|timed out)/i.test(cause.message)) return true;
  return false;
}

function isNetworkCause(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false;
  if ('message' in cause && typeof cause.message === 'string' && networkMessagePattern.test(cause.message)) return true;
  return false;
}

export class AccessPassphraseError extends Error {
  readonly kind: AccessRpcErrorKind;
  readonly operation?: string;
  readonly code?: string;
  readonly status?: number;

  constructor(
    kind: AccessRpcErrorKind,
    message: string,
    options?: { operation?: string; code?: string; status?: number },
  ) {
    super(message);
    this.name = 'AccessPassphraseError';
    this.kind = kind;
    this.operation = options?.operation;
    this.code = normalizeSafeErrorCode(options?.code);
    this.status = normalizeSafeHttpStatus(options?.status);
  }
}

function formatDiagnosticTag(code?: string, status?: number): string {
  const parts: string[] = [];
  if (code) parts.push(code);
  if (status !== undefined) parts.push(`HTTP ${status}`);
  return parts.length ? `（${parts.join(' / ')}）` : '';
}

export function formatWorkspaceReadError(cause: unknown): string {
  if (cause instanceof AccessPassphraseError) {
    const tag = formatDiagnosticTag(cause.code, cause.status);
    switch (cause.kind) {
      case 'service_unavailable':
        return `云端数据服务暂时不可用，请稍后刷新重试。${tag}`;
      case 'timeout':
        return `活动目录读取超时，请稍后刷新重试。${tag}`;
      case 'network':
        return '无法连接云端服务，请检查网络后刷新。';
      case 'auth':
        return `${cause.message}${tag}`;
      case 'permission':
        return `当前账号暂时无权读取活动目录，请刷新或重新登录。${tag}`;
      case 'schema_mismatch':
        return `云端接口版本尚未同步，请稍后刷新或联系管理员检查数据库迁移。${tag}`;
      case 'rate_limited':
        return `请求过于频繁，请稍后刷新重试。${tag}`;
      case 'invalid_response':
        return `${cause.message}请刷新页面；若持续出现请联系管理员排查。（响应校验失败）`;
      default:
        return `活动暂时无法完整读取，请稍后刷新重试。${tag}`;
    }
  }
  if (isNetworkCause(cause)) return '无法连接云端服务，请检查网络后刷新。';
  if (isTimeoutCause(cause)) return '活动目录读取超时，请稍后刷新重试。';
  return '活动暂时无法完整读取，请稍后刷新重试。';
}

export function formatAuthRestoreError(cause: unknown): string {
  const rawStatus = cause && typeof cause === 'object' && 'status' in cause ? cause.status : undefined;
  const status = normalizeSafeHttpStatus(rawStatus);
  const code = cause && typeof cause === 'object' && 'code' in cause ? normalizeSafeErrorCode(cause.code) : undefined;
  const isRetryableFetch = Boolean(cause && typeof cause === 'object' && 'name' in cause && cause.name === 'AuthRetryableFetchError');
  const tag = formatDiagnosticTag(code, status);

  if (isTimeoutStatus(status) || (status === undefined && isTimeoutCause(cause))) {
    return `登录状态确认超时，请稍后重试。${tag}`;
  }
  if (isServiceUnavailableStatus(status)) {
    return `登录服务暂时不可用，请稍后重试。${tag}`;
  }
  if (status === 429) {
    return `登录请求过于频繁，请稍后重试。${tag}`;
  }
  if (status === 401 || status === 403) {
    return `登录凭证已失效，请重新登录。${tag}`;
  }
  if ((isRetryableFetch && (rawStatus === 0 || rawStatus === undefined)) || isNetworkCause(cause)) {
    return '无法连接登录服务，请检查网络后重试。';
  }
  return `暂时无法确认登录状态，请重试。${tag}`;
}

export function describeAccessReadFailure(cause: unknown): AccessReadFailureDiagnostic {
  if (cause instanceof AccessPassphraseError) {
    return {
      kind: cause.kind,
      ...(cause.operation ? { operation: cause.operation } : {}),
      ...(cause.code ? { code: cause.code } : {}),
      ...(cause.status !== undefined ? { status: cause.status } : {}),
      reason: cause.message,
    };
  }
  const rawStatus = cause && typeof cause === 'object' && 'status' in cause ? cause.status : undefined;
  const status = normalizeSafeHttpStatus(rawStatus);
  const code = cause && typeof cause === 'object' && 'code' in cause ? normalizeSafeErrorCode(cause.code) : undefined;
  const errorName = cause && typeof cause === 'object' && 'name' in cause && typeof cause.name === 'string' && cause.name
    ? cause.name
    : 'UnknownError';
  const meta = {
    ...(code ? { code } : {}),
    ...(status !== undefined ? { status } : {}),
  };
  if (isTimeoutStatus(status) || (status === undefined && isTimeoutCause(cause))) {
    return { kind: 'timeout', ...meta, reason: errorName === 'UnknownError' ? 'TimeoutError' : errorName };
  }
  if (isServiceUnavailableStatus(status)) return { kind: 'service_unavailable', ...meta, reason: errorName };
  if (status === 429) return { kind: 'rate_limited', ...meta, reason: errorName };
  if (status === 401) return { kind: 'auth', ...meta, reason: errorName };
  if (status === 403) return { kind: 'permission', ...meta, reason: errorName };
  if ((errorName === 'AuthRetryableFetchError' && (rawStatus === 0 || rawStatus === undefined)) || isNetworkCause(cause)) {
    return { kind: 'network', ...meta, reason: errorName === 'UnknownError' ? 'NetworkError' : errorName };
  }
  return { kind: 'unknown', ...meta, reason: errorName };
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const controls = /[\u0000-\u001f\u007f-\u009f]/u;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const isName = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim()) && value.length <= 200 && !controls.test(value);
const isPrivacy = (value: unknown): value is OutsiderPrivacy => value === 'low' || value === 'high';
const isJoinRole = (value: unknown): value is JoinRole => value === 'admin' || value === 'member' || value === 'guest';
const isTeamRole = (value: unknown): value is TeamRole => value === 'owner' || isJoinRole(value);
const statuses = new Set(['draft', 'prepared', 'active', 'settling', 'closed', 'archived']);
const isDate = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isIsoDay = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const isNonNegInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const record = (value: unknown, operation?: string): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AccessPassphraseError('invalid_response', '账户参与资料无法识别，请重新读取。', { operation });
  }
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
  const slotDrafts = new Map<string, AccessSlotDraft>();
  function ensureOwner(userId: string) {
    if (owner !== userId) { drafts.clear(); slotDrafts.clear(); owner = userId; }
  }
  function scope(userId: string, teamId?: string, eventId?: string | null): string {
    requireId(userId, ...(teamId ? [teamId] : []), ...(eventId ? [eventId] : []));
    ensureOwner(userId);
    return `${teamId ?? ''}:${eventId ?? 'team'}`;
  }
  function slotKey(userId: string, teamId: string, eventId: string | null, joinRole: JoinRole, eventDay: string | null = null): string {
    const base = scope(userId, teamId, eventId);
    return `${base}:${eventDay ?? ''}:${joinRole}`;
  }
  return {
    read(userId: string, teamId: string, eventId: string | null): AccessSettingsDraft | undefined {
      const value = drafts.get(scope(userId, teamId, eventId));
      return value ? structuredClone(value) : undefined;
    },
    write(userId: string, value: AccessSettingsDraft): void {
      drafts.set(scope(userId, value.settings.teamId, value.settings.eventId), structuredClone(value));
    },
    remove(userId: string, teamId: string, eventId: string | null): void {
      const prefix = scope(userId, teamId, eventId);
      drafts.delete(prefix);
      for (const key of [...slotDrafts.keys()]) {
        if (key.startsWith(`${prefix}:`)) slotDrafts.delete(key);
      }
    },
    readSlot(userId: string, teamId: string, eventId: string | null, joinRole: JoinRole, eventDay: string | null = null): AccessSlotDraft | undefined {
      const value = slotDrafts.get(slotKey(userId, teamId, eventId, joinRole, eventDay));
      return value ? structuredClone(value) : undefined;
    },
    writeSlot(userId: string, value: AccessSlotDraft): void {
      slotDrafts.set(slotKey(userId, value.slot.teamId, value.slot.eventId, value.slot.joinRole, value.slot.eventDay), structuredClone(value));
    },
    removeSlot(userId: string, teamId: string, eventId: string | null, joinRole: JoinRole, eventDay: string | null = null): void {
      slotDrafts.delete(slotKey(userId, teamId, eventId, joinRole, eventDay));
    },
    hasScopeDrafts(userId: string, teamId: string, eventId: string | null): boolean {
      const prefix = scope(userId, teamId, eventId);
      if (drafts.has(prefix)) return true;
      for (const key of slotDrafts.keys()) {
        if (key.startsWith(`${prefix}:`)) return true;
      }
      return false;
    },
    hasDrafts(userId: string): boolean { scope(userId); return drafts.size > 0 || slotDrafts.size > 0; },
    clear(): void { drafts.clear(); slotDrafts.clear(); owner = undefined; },
  };
}
export type AccessSettingsDraftCache = ReturnType<typeof createAccessSettingsDraftCache>;
export function normalizeAccessDisplayName(value: string): string {
  const normalized = value.normalize('NFKC').trim();
  if (!normalized || [...normalized].length > 80 || controls.test(normalized)) throw new Error('请填写 1–80 个字符的显示名。');
  return normalized;
}

async function bearer(client: SupabaseClient, userId: string, signal?: AbortSignal, operation?: string): Promise<string> {
  signal?.throwIfAborted(); requireId(userId);
  const { data, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  if (error || data.session?.user.id !== userId || data.session.user.is_anonymous === true ||
    typeof data.session.access_token !== 'string' || !data.session.access_token.trim()) {
    throw new AccessPassphraseError('auth', '登录账号已变化，请重新登录后操作。', { operation });
  }
  return `Bearer ${data.session.access_token}`;
}

type RpcErrorShape = { code?: unknown; message?: unknown };

function classifyRpcFailure(name: string, error: RpcErrorShape, rawStatus: unknown): AccessPassphraseError {
  const isRead = name === 'list_my_access_spaces'
    || name === 'get_access_settings'
    || name === 'list_access_passphrase_slots'
    || name === 'resolve_clean_route_target';
  const code = normalizeSafeErrorCode(error.code);
  const status = normalizeSafeHttpStatus(rawStatus);
  const rawMessage = typeof error.message === 'string' ? error.message : '';
  const meta = { operation: name, code, status };

  if (code === '42501' || status === 403) {
    const message = name === 'list_my_access_spaces'
      ? '当前账号暂时无权读取活动目录，请刷新或重新登录。'
      : name === 'get_access_settings' || name === 'list_access_passphrase_slots'
        ? '当前账号无权查看这些加入设置，请刷新权限。'
        : name === 'update_team_slug'
          ? '需要团队拥有者或管理者权限才能修改团队短路径。'
          : name === 'update_event_slug'
            ? '需要活动管理者权限才能修改活动短路径。'
            : '当前账号无权修改这些加入设置，请刷新权限。';
    return new AccessPassphraseError('permission', message, meta);
  }
  if (code === '23505') {
    if (name === 'save_access_role_settings' || name === 'set_access_passphrase_slot') {
      return new AccessPassphraseError('validation', '该合言葉已被其他团队或活动占用，请换一个。', meta);
    }
    if (name === 'update_team_slug') {
      return new AccessPassphraseError('validation', '该团队短路径已被其他团队占用，请换一个。', meta);
    }
    if (name === 'update_event_slug') {
      return new AccessPassphraseError('validation', '该活动短路径已被本团队其他活动占用，请换一个。', meta);
    }
  }
  if (isConflictCode(code) || status === 409) {
    return new AccessPassphraseError('conflict', '加入设置已被其他页面修改，请重新读取后再保存。', meta);
  }
  if (code === '22023') {
    const message = name === 'update_team_slug' || name === 'update_event_slug'
      ? '短路径需为 3–32 位小写字母、数字或连字符，且不能使用系统保留词。'
      : '请核对合言葉、显示名及加入角色后重试。';
    return new AccessPassphraseError('validation', message, meta);
  }
  if ((code && authErrorCodes.has(code)) || status === 401) {
    return new AccessPassphraseError('auth', '登录凭证已失效，请刷新页面或重新登录后重试。', meta);
  }
  if (code && schemaMismatchCodes.has(code)) {
    const message = isRead
      ? '云端接口版本尚未同步，请稍后刷新或联系管理员检查数据库迁移。'
      : '云端接口版本尚未同步，请保留当前输入并联系管理员检查数据库迁移。';
    return new AccessPassphraseError('schema_mismatch', message, meta);
  }
  if (code === '57014' || isTimeoutStatus(status) || (!code && status === undefined && isTimeoutCause(error))) {
    const message = name === 'list_my_access_spaces'
      ? '活动目录读取超时，请稍后刷新重试。'
      : isRead
        ? '云端数据响应超时，请稍后刷新重试。'
        : '操作请求超时，结果尚未确认，请保留当前输入重试。';
    return new AccessPassphraseError('timeout', message, meta);
  }
  if ((code && serviceUnavailableCodes.has(code)) || isServiceUnavailableStatus(status)) {
    const message = isRead
      ? '云端数据服务暂时不可用，请稍后刷新重试。'
      : '云端数据服务暂时不可用，操作结果尚未确认，请保留当前输入稍后重试。';
    return new AccessPassphraseError('service_unavailable', message, meta);
  }
  if (status === 429) {
    return new AccessPassphraseError('rate_limited', '请求过于频繁，请稍后重试。', meta);
  }
  if ((rawStatus === 0 && !code) || (!code && status === undefined && networkMessagePattern.test(rawMessage))) {
    const message = name === 'list_my_access_spaces'
      ? '无法连接云端服务，请检查网络后刷新。'
      : isRead
        ? '无法连接云端服务，请检查网络后重试读取。'
        : '网络连接中断，操作结果尚未确认，请保留当前输入重试。';
    return new AccessPassphraseError('network', message, { operation: name });
  }
  const fallback = name === 'list_my_access_spaces'
    ? '活动暂时无法完整读取，请稍后刷新重试。'
    : name === 'get_access_settings'
      ? '加入设置暂时无法读取，请稍后重试。'
      : '操作结果尚未确认，请保留当前输入重试。';
  return new AccessPassphraseError('unknown', fallback, meta);
}

async function rpc(client: SupabaseClient, userId: string, name: string, parameters: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
  const selectedUser = userId, input = structuredClone(parameters);
  const authorization = await bearer(client, selectedUser, signal, name);
  const request = client.rpc(name, input).setHeader('Authorization', authorization);
  let response: { data: unknown; error: RpcErrorShape | null; status?: number };
  try {
    response = await (signal ? request.abortSignal(signal) : request);
  } catch (cause) {
    signal?.throwIfAborted();
    if (isAbortError(cause)) throw cause;
    if (isTimeoutCause(cause)) {
      throw new AccessPassphraseError('timeout', name === 'list_my_access_spaces' ? '活动目录读取超时，请稍后刷新重试。' : '操作请求超时，结果尚未确认，请保留当前输入重试。', { operation: name });
    }
    if (isNetworkCause(cause)) {
      throw new AccessPassphraseError('network', name === 'list_my_access_spaces' ? '无法连接云端服务，请检查网络后刷新。' : '网络连接中断，操作结果尚未确认，请保留当前输入重试。', { operation: name });
    }
    throw new AccessPassphraseError('unknown', name === 'list_my_access_spaces' ? '活动暂时无法完整读取，请稍后刷新重试。' : '操作结果尚未确认，请保留当前输入重试。', { operation: name });
  }
  await bearer(client, selectedUser, signal, name);
  if (response.error) throw classifyRpcFailure(name, response.error, response.status);
  return response.data;
}
function decodeSettings(value: unknown, teamId: string, eventId: string | null, operation: string): AccessSettings {
  const row = record(value, operation);
  if (row.teamId !== teamId || row.eventId !== eventId || typeof row.enabled !== 'boolean' ||
    !Number.isSafeInteger(row.revision) || Number(row.revision) < 0 || !isJoinRole(row.joinRole) ||
    (row.passphrase !== null && (typeof row.passphrase !== 'string' || !row.enabled || normalizeAccessPassphrase(row.passphrase) !== row.passphrase))) {
    throw new AccessPassphraseError('invalid_response', '加入设置的范围或版本无法核对，请重新读取。', { operation });
  }
  return { teamId, eventId, enabled: row.enabled, revision: row.revision as number, joinRole: row.joinRole, passphrase: row.passphrase as string | null };
}
export async function loadAccessSettings(client: SupabaseClient, userId: string, teamId: string, eventId: string | null, signal?: AbortSignal): Promise<AccessSettings> {
  requireId(teamId, ...(eventId ? [eventId] : []));
  return decodeSettings(await rpc(client, userId, 'get_access_settings', { p_team_id: teamId, p_event_id: eventId }, signal), teamId, eventId, 'get_access_settings');
}
export async function saveAccessSettings(client: SupabaseClient, userId: string, input: AccessSettingsInput, signal?: AbortSignal): Promise<AccessSettings> {
  const selected = { ...input };
  requireId(selected.teamId, selected.operationId, ...(selected.eventId ? [selected.eventId] : []));
  if (!Number.isSafeInteger(selected.expectedRevision) || selected.expectedRevision < 0 || typeof selected.enabled !== 'boolean' ||
    !isJoinRole(selected.joinRole)) throw new Error('加入设置无效，请重新读取。');
  const passphrase = selected.passphrase === null ? null : normalizeAccessPassphrase(selected.passphrase);
  const row = decodeSettings(await rpc(client, userId, 'save_access_role_settings', { p_team_id: selected.teamId, p_event_id: selected.eventId,
    p_expected_revision: selected.expectedRevision, p_enabled: selected.enabled, p_passphrase: passphrase,
    p_join_role: selected.joinRole, p_operation_id: selected.operationId }, signal), selected.teamId, selected.eventId, 'save_access_role_settings');
  if (row.revision !== selected.expectedRevision + 1 || row.enabled !== selected.enabled || row.joinRole !== selected.joinRole) {
    throw new AccessPassphraseError('invalid_response', '保存结果无法核对，请重新读取加入设置。', { operation: 'save_access_role_settings' });
  }
  return row;
}
export async function loadMyAccessSpaces(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<MyAccessSpaces> {
  return parseMyAccessSpaces(await rpc(client, userId, 'list_my_access_spaces', {}, signal));
}
export function parseMyAccessSpaces(data: unknown): MyAccessSpaces {
  const operation = 'list_my_access_spaces';
  const result = record(data, operation);
  if (!Array.isArray(result.teams) || !Array.isArray(result.events)) {
    throw new AccessPassphraseError('invalid_response', '团队与活动清单无法识别。', { operation });
  }
  const teams = result.teams.map(value => {
    const row = record(value, operation);
    if (!isId(row.id) || !isName(row.name) || !isTeamRole(row.role) || typeof row.isMine !== 'boolean' || typeof row.canManage !== 'boolean' || row.membershipKind !== 'member' ||
      (row.slug !== undefined && row.slug !== null && !isValidPersistedRouteSlug(row.slug))) {
      throw new AccessPassphraseError('invalid_response', '团队清单资料无效。', { operation });
    }
    try {
      return { id: row.id, name: row.name, ...(row.slug !== undefined ? { slug: row.slug as string | null } : {}), role: row.role, isMine: row.isMine, canManage: row.canManage,
        membershipKind: 'member' as const, ...parseTeamProfileSummary(row) };
    } catch {
      throw new AccessPassphraseError('invalid_response', '团队档案摘要无效。', { operation });
    }
  });
  const events = result.events.map(value => {
    const row = record(value, operation);
    const role = row.activityRole ?? row.role;
    if (!isId(row.id) || !isId(row.teamId) || !isName(row.name) || !isName(row.teamName) || !isEventRole(role) || !isTeamRole(row.teamRole) ||
      (row.slug !== undefined && row.slug !== null && !isValidPersistedRouteSlug(row.slug)) ||
      (row.teamSlug !== undefined && row.teamSlug !== null && !isValidPersistedRouteSlug(row.teamSlug)) ||
      (row.bannerPath != null && !isValidEventBannerPath(row.teamId, row.id, row.bannerPath)) ||
      (row.bannerCrop !== undefined && row.bannerCrop !== null && !isValidDualAspectBannerCrop(row.bannerCrop)) ||
      (row.bannerCrop != null && row.bannerPath == null) ||
      (row.officialUrl !== undefined && row.officialUrl !== null && typeof row.officialUrl !== 'string') ||
      (row.searchKeywords !== undefined && row.searchKeywords !== null && typeof row.searchKeywords !== 'string') ||
      (row.joinedAt !== undefined && row.joinedAt !== null && !isDate(row.joinedAt)) ||
      (row.days !== undefined && (!Array.isArray(row.days) || !row.days.every(isIsoDay) || new Set(row.days).size !== row.days.length)) ||
      (row.venueNames !== undefined && (!Array.isArray(row.venueNames) || !row.venueNames.every(isName))) ||
      (row.hallCount !== undefined && !isNonNegInt(row.hallCount)) ||
      (row.taskCount !== undefined && !isNonNegInt(row.taskCount)) ||
      typeof row.status !== 'string' || !statuses.has(row.status) ||
      (row.storedStatus !== undefined && (typeof row.storedStatus !== 'string' || !statuses.has(row.storedStatus))) ||
      (row.startsAt !== null && !isDate(row.startsAt)) ||
      (row.effectiveStartsAt !== undefined && row.effectiveStartsAt !== null && !isDate(row.effectiveStartsAt)) ||
      (row.effectiveEndsAt !== undefined && row.effectiveEndsAt !== null && !isDate(row.effectiveEndsAt)) ||
      typeof row.isMine !== 'boolean' || typeof row.canManage !== 'boolean' || typeof row.isGuest !== 'boolean' ||
      !['member', 'event_guest'].includes(String(row.membershipKind)) || row.isGuest !== (row.membershipKind === 'event_guest') ||
      !isPrivacy(row.privacy) || typeof row.canViewMemberProfiles !== 'boolean' || (row.isGuest && !isEventManager(role) && row.privacy === 'high' && row.canViewMemberProfiles)) {
      throw new AccessPassphraseError('invalid_response', '活动清单资料无效。', { operation });
    }
    return { id: row.id, teamId: row.teamId, name: row.name, teamName: row.teamName,
      ...(row.slug !== undefined ? { slug: row.slug as string | null } : {}),
      ...(row.teamSlug !== undefined ? { teamSlug: row.teamSlug as string | null } : {}),
      role, teamRole: row.teamRole,
      ...(row.bannerPath !== undefined ? { bannerPath: row.bannerPath as string | null } : {}),
      ...(row.bannerCrop !== undefined ? { bannerCrop: row.bannerCrop ? cloneDualAspectBannerCrop(row.bannerCrop) : null } : {}),
      ...(row.officialUrl !== undefined ? { officialUrl: row.officialUrl === null ? null : normalizeEventOfficialUrl(row.officialUrl as string) } : {}),
      ...(row.searchKeywords !== undefined ? { searchKeywords: row.searchKeywords === null ? null : normalizeEventSearchKeywords(row.searchKeywords as string) } : {}),
      ...(row.joinedAt !== undefined ? { joinedAt: row.joinedAt as string | null } : {}),
      ...(row.days !== undefined ? { days: [...(row.days as string[])].sort() } : {}),
      ...(row.venueNames !== undefined ? { venueNames: [...(row.venueNames as string[])] } : {}),
      ...(row.hallCount !== undefined ? { hallCount: row.hallCount as number } : {}),
      ...(row.taskCount !== undefined ? { taskCount: row.taskCount as number } : {}),
      ...readEventPreferences(row), priorityMode: decodeEventPriorityMode(row.priorityMode),
      ...(row.priorityDisplayStyle !== undefined ? { priorityDisplayStyle: decodeResolvedPriorityDisplayStyle(row.priorityDisplayStyle) } : {}),
      status: row.status,
      ...(row.storedStatus !== undefined ? { storedStatus: row.storedStatus as string } : {}),
      startsAt: row.startsAt as string | null,
      ...(row.effectiveStartsAt !== undefined ? { effectiveStartsAt: row.effectiveStartsAt as string | null } : {}),
      ...(row.effectiveEndsAt !== undefined ? { effectiveEndsAt: row.effectiveEndsAt as string | null } : {}),
      isMine: row.isMine, canManage: row.canManage, isGuest: row.isGuest,
      membershipKind: row.membershipKind as 'member' | 'event_guest', privacy: row.privacy, canViewMemberProfiles: row.canViewMemberProfiles };
  });
  if (new Set(teams.map(row => row.id)).size !== teams.length || new Set(events.map(row => row.id)).size !== events.length) {
    throw new AccessPassphraseError('invalid_response', '团队与活动清单出现重复资料，请重新读取。', { operation });
  }
  const platformSuspended = result.platformSuspended === true;
  const suspendReason = typeof result.suspendReason === 'string' ? result.suspendReason : '';
  return platformSuspended
    ? { teams: [], events: [], platformSuspended: true, suspendReason }
    : { teams, events };
}
export async function joinByPassphrase(client: SupabaseClient, userId: string, input: JoinPassphraseInput, signal?: AbortSignal): Promise<JoinAccessResult> {
  const operation = 'join_by_passphrase';
  const selected = { ...input }; requireId(selected.operationId);
  if (selected.kind !== 'team' && selected.kind !== 'event') throw new Error('请选择加入团队或活动。');
  const passphrase = normalizeAccessPassphrase(selected.passphrase), displayName = normalizeAccessDisplayName(selected.displayName);
  const row = record(await rpc(client, userId, operation, { p_kind: selected.kind, p_passphrase: passphrase,
    p_display_name: displayName, p_operation_id: selected.operationId }, signal), operation);
  if (row.ok === false && (row.reason === 'unavailable' || row.reason === 'rate_limited')) {
    if (row.retryAfterSeconds !== undefined && (!Number.isSafeInteger(row.retryAfterSeconds) || Number(row.retryAfterSeconds) < 1 || Number(row.retryAfterSeconds) > 86400)) {
      throw new AccessPassphraseError('invalid_response', '加入结果无法核对，请稍后重新读取。', { operation });
    }
    return { ok: false, reason: row.reason, ...(row.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: row.retryAfterSeconds as number }) };
  }
  if (row.ok !== true || !isId(row.teamId) || (selected.kind === 'team' ? row.eventId !== null || row.eventName !== null || row.membershipKind !== 'member' : !isId(row.eventId) || !isName(row.eventName)) ||
    !isName(row.teamName) || !['member', 'event_guest'].includes(String(row.membershipKind)) || typeof row.duplicate !== 'boolean') {
    throw new AccessPassphraseError('invalid_response', '加入结果的团队或活动范围无法核对，请重新读取。', { operation });
  }
  return { ok: true, teamId: row.teamId, eventId: row.eventId as string | null, teamName: row.teamName,
    eventName: row.eventName as string | null, membershipKind: row.membershipKind as 'member' | 'event_guest', duplicate: row.duplicate };
}

const isOptionalSlug = (value: unknown): value is string | null => value === null || isValidPersistedRouteSlug(value);
const isPassphraseScope = (value: unknown): value is PassphraseScope => value === 'team' || value === 'event' || value === 'day';

function normalizeOptionalKey(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function decodePassphraseSlot(
  value: unknown,
  expected: { scope: PassphraseScope; teamId: string; eventId: string | null; eventDay: string | null },
  operation: string,
): AccessPassphraseSlot {
  const row = record(value, operation);
  if (
    row.scope !== expected.scope
    || row.teamId !== expected.teamId
    || row.eventId !== expected.eventId
    || row.eventDay !== expected.eventDay
    || !isJoinRole(row.joinRole)
    || (expected.scope === 'day' && row.joinRole === 'admin')
    || typeof row.enabled !== 'boolean'
    || !isNonNegInt(row.revision)
    || !isOptionalSlug(row.teamSlug)
    || !isOptionalSlug(row.eventSlug)
    || (row.passphrase !== null && (typeof row.passphrase !== 'string' || !row.enabled || normalizeAccessPassphrase(row.passphrase) !== row.passphrase))
  ) {
    throw new AccessPassphraseError('invalid_response', '合言葉槽位的范围或版本无法核对，请重新读取。', { operation });
  }
  return {
    scope: expected.scope,
    teamId: expected.teamId,
    eventId: expected.eventId,
    eventDay: expected.eventDay,
    joinRole: row.joinRole,
    enabled: row.enabled,
    revision: row.revision,
    passphrase: row.passphrase as string | null,
    teamSlug: row.teamSlug,
    eventSlug: row.eventSlug,
  };
}

export async function listAccessPassphraseSlots(
  client: SupabaseClient,
  userId: string,
  target: { teamId: string; eventId?: string | null; eventDay?: string | null },
  signal?: AbortSignal,
): Promise<AccessPassphraseSlotsResponse> {
  const operation = 'list_access_passphrase_slots';
  const teamId = target.teamId;
  const eventId = target.eventId ?? null;
  const eventDay = target.eventDay ?? null;
  requireId(teamId, ...(eventId ? [eventId] : []));
  if (eventDay !== null && (!eventId || !isIsoDay(eventDay))) {
    throw new Error('请选择有效的活动日期。');
  }
  const expectedScope: PassphraseScope = eventId === null ? 'team' : eventDay === null ? 'event' : 'day';
  const raw = record(
    await rpc(client, userId, operation, { p_team_id: teamId, p_event_id: eventId, p_event_day: eventDay }, signal),
    operation,
  );
  if (
    raw.scope !== expectedScope
    || raw.teamId !== teamId
    || raw.eventId !== eventId
    || raw.eventDay !== eventDay
    || !isOptionalSlug(raw.teamSlug)
    || !isOptionalSlug(raw.eventSlug)
    || (raw.privacy !== null && !isPrivacy(raw.privacy))
    || !Array.isArray(raw.slots)
  ) {
    throw new AccessPassphraseError('invalid_response', '合言葉槽位清单无法核对，请重新读取。', { operation });
  }
  const slots = raw.slots.map(item => decodePassphraseSlot(item, { scope: expectedScope, teamId, eventId, eventDay }, operation));
  const expectedRoles: readonly JoinRole[] = expectedScope === 'day' ? ['member', 'guest'] : ['member', 'admin', 'guest'];
  if (slots.length !== expectedRoles.length || expectedRoles.some((role, idx) => slots[idx]?.joinRole !== role)) {
    throw new AccessPassphraseError('invalid_response', '合言葉角色槽位不完整，请重新读取。', { operation });
  }
  return {
    scope: expectedScope,
    teamId,
    eventId,
    eventDay,
    teamSlug: raw.teamSlug,
    eventSlug: raw.eventSlug,
    privacy: raw.privacy,
    slots,
  };
}

export async function setAccessPassphraseSlot(
  client: SupabaseClient,
  userId: string,
  input: SetAccessPassphraseSlotInput,
  signal?: AbortSignal,
): Promise<AccessPassphraseSlot> {
  const operation = 'set_access_passphrase_slot';
  const selected = { ...input };
  requireId(selected.teamId, selected.operationId, ...(selected.eventId ? [selected.eventId] : []));
  if (selected.eventDay !== null && (!selected.eventId || !isIsoDay(selected.eventDay))) {
    throw new Error('请选择有效的活动日期。');
  }
  if (!isNonNegInt(selected.expectedRevision) || typeof selected.enabled !== 'boolean' || !isJoinRole(selected.joinRole)) {
    throw new Error('加入设置无效，请重新读取。');
  }
  if (selected.eventDay !== null && selected.joinRole === 'admin') {
    throw new Error('活动单日不支持管理者角色合言葉。');
  }
  const passphrase = selected.passphrase === null ? null : normalizeAccessPassphrase(selected.passphrase);
  const expectedScope: PassphraseScope = selected.eventId === null ? 'team' : selected.eventDay === null ? 'event' : 'day';
  const slot = decodePassphraseSlot(
    await rpc(
      client,
      userId,
      operation,
      {
        p_team_id: selected.teamId,
        p_event_id: selected.eventId,
        p_event_day: selected.eventDay,
        p_join_role: selected.joinRole,
        p_expected_revision: selected.expectedRevision,
        p_enabled: selected.enabled,
        p_passphrase: passphrase,
        p_operation_id: selected.operationId,
      },
      signal,
    ),
    { scope: expectedScope, teamId: selected.teamId, eventId: selected.eventId, eventDay: selected.eventDay },
    operation,
  );
  if (slot.revision !== selected.expectedRevision + 1 || slot.enabled !== selected.enabled || slot.joinRole !== selected.joinRole) {
    throw new AccessPassphraseError('invalid_response', '保存结果无法核对，请重新读取加入设置。', { operation });
  }
  return slot;
}

export async function joinByScopedPassphrase(
  client: SupabaseClient,
  userId: string,
  input: JoinScopedPassphraseInput,
  signal?: AbortSignal,
): Promise<JoinScopedAccessResult> {
  const operation = 'join_by_scoped_passphrase';
  const selected = { ...input };
  requireId(selected.operationId);
  if (!isPassphraseScope(selected.scope)) throw new Error('请选择有效的加入范围。');
  const passphrase = normalizeAccessPassphrase(selected.passphrase);
  const displayName = normalizeAccessDisplayName(selected.displayName);
  const teamKey = normalizeOptionalKey(selected.teamKey);
  const eventKey = normalizeOptionalKey(selected.eventKey);
  const dayKey = normalizeOptionalKey(selected.dayKey);

  // SECURITY: Never accept or transmit any role parameter; role comes exclusively from the server slot.
  const row = record(
    await rpc(
      client,
      userId,
      operation,
      {
        p_scope: selected.scope,
        p_passphrase: passphrase,
        p_display_name: displayName,
        p_operation_id: selected.operationId,
        p_team_key: teamKey,
        p_event_key: eventKey,
        p_day_key: dayKey,
      },
      signal,
    ),
    operation,
  );
  if (row.ok === false && (row.reason === 'unavailable' || row.reason === 'rate_limited')) {
    if (row.retryAfterSeconds !== undefined && (!Number.isSafeInteger(row.retryAfterSeconds) || Number(row.retryAfterSeconds) < 1 || Number(row.retryAfterSeconds) > 86400)) {
      throw new AccessPassphraseError('invalid_response', '加入结果无法核对，请稍后重新读取。', { operation });
    }
    return { ok: false, reason: row.reason, ...(row.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: row.retryAfterSeconds as number }) };
  }
  const scopeMatches = row.scope === selected.scope
    && isId(row.teamId)
    && isOptionalSlug(row.teamSlug)
    && isOptionalSlug(row.eventSlug)
    && isName(row.teamName)
    && isJoinRole(row.joinRole)
    && ['member', 'event_guest'].includes(String(row.membershipKind))
    && typeof row.duplicate === 'boolean'
    && (selected.scope === 'team'
      ? row.eventId === null && row.eventName === null && row.eventDay === null && row.membershipKind === 'member'
      : isId(row.eventId) && isName(row.eventName) && (selected.scope === 'day' ? isIsoDay(row.eventDay) : row.eventDay === null));
  if (row.ok !== true || !scopeMatches) {
    throw new AccessPassphraseError('invalid_response', '加入结果的范围或角色无法核对，请重新读取。', { operation });
  }
  return {
    ok: true,
    scope: row.scope as PassphraseScope,
    teamId: row.teamId as string,
    eventId: row.eventId as string | null,
    eventDay: row.eventDay as string | null,
    teamSlug: row.teamSlug as string | null,
    eventSlug: row.eventSlug as string | null,
    teamName: row.teamName as string,
    eventName: row.eventName as string | null,
    joinRole: row.joinRole as JoinRole,
    membershipKind: row.membershipKind as 'member' | 'event_guest',
    duplicate: row.duplicate as boolean,
  };
}

function validateOptionalSlugInput(raw: string | null | undefined): string | null {
  const normalized = normalizeSlugInput(raw);
  if (!normalized) return null;
  if (!isValidRouteSlug(normalized)) {
    throw new Error('短路径需为 3–32 位小写字母、数字或连字符，且不能使用系统保留词。');
  }
  return normalized;
}

export async function updateTeamSlug(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  slug: string | null,
  signal?: AbortSignal,
): Promise<UpdateTeamSlugResult> {
  const operation = 'update_team_slug';
  requireId(teamId);
  const normalized = validateOptionalSlugInput(slug);
  const row = record(await rpc(client, userId, operation, { p_team_id: teamId, p_slug: normalized }, signal), operation);
  if (row.teamId !== teamId || row.slug !== normalized) {
    throw new AccessPassphraseError('invalid_response', '团队短路径保存结果无法核对，请重新读取。', { operation });
  }
  return { teamId, slug: normalized };
}

export async function updateEventSlug(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  slug: string | null,
  signal?: AbortSignal,
): Promise<UpdateEventSlugResult> {
  const operation = 'update_event_slug';
  requireId(teamId, eventId);
  const normalized = validateOptionalSlugInput(slug);
  const row = record(
    await rpc(client, userId, operation, { p_team_id: teamId, p_event_id: eventId, p_slug: normalized }, signal),
    operation,
  );
  if (row.teamId !== teamId || row.eventId !== eventId || row.slug !== normalized) {
    throw new AccessPassphraseError('invalid_response', '活动短路径保存结果无法核对，请重新读取。', { operation });
  }
  return { teamId, eventId, slug: normalized };
}

export async function resolveCleanRouteTarget(
  client: SupabaseClient,
  userId: string,
  target: { teamKey: string; eventKey?: string | null; dayKey?: string | null },
  signal?: AbortSignal,
): Promise<ResolvedCleanRouteTarget> {
  const operation = 'resolve_clean_route_target';
  const teamKey = normalizeOptionalKey(target.teamKey);
  if (!teamKey) return { found: false };
  const eventKey = normalizeOptionalKey(target.eventKey);
  const dayKey = normalizeOptionalKey(target.dayKey);
  const row = record(
    await rpc(
      client,
      userId,
      operation,
      { p_team_key: teamKey, p_event_key: eventKey, p_day_key: dayKey },
      signal,
    ),
    operation,
  );
  if (row.found === false) return { found: false };
  if (
    row.found !== true
    || !isPassphraseScope(row.scope)
    || !isId(row.teamId)
    || !isOptionalSlug(row.teamSlug)
    || !isName(row.teamName)
    || (row.eventId !== null && !isId(row.eventId))
    || !isOptionalSlug(row.eventSlug)
    || (row.eventName !== null && !isName(row.eventName))
    || (row.eventDay !== null && !isIsoDay(row.eventDay))
    || (row.dayIndex !== null && (!Number.isSafeInteger(row.dayIndex) || Number(row.dayIndex) < 1))
  ) {
    throw new AccessPassphraseError('invalid_response', '目标路径解析结果无法核对，请稍后重试。', { operation });
  }
  return {
    found: true,
    scope: row.scope,
    teamId: row.teamId,
    teamSlug: row.teamSlug,
    teamName: row.teamName,
    eventId: row.eventId as string | null,
    eventSlug: row.eventSlug,
    eventName: row.eventName as string | null,
    eventDay: row.eventDay as string | null,
    dayIndex: row.dayIndex as number | null,
  };
}
