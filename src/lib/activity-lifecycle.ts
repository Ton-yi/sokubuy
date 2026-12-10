import type { SupabaseClient } from '@supabase/supabase-js';
import { isEventPriorityMode, type EventPriorityMode } from '../domain/priority.ts';
import { isDayHours, type DayHours, type EventDayHours } from './event-calendar.ts';
import { fieldTokyoTimestamp } from './field-deferrals.ts';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import { isAccountId } from './team-members.ts';
import { DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY } from './customer-portal/field-policy.ts';
import type { CustomerPortalAccessMode, CustomerPortalFieldPolicy } from './customer-portal/types.ts';
import {
  DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS,
  type CustomerPortalIntakeDefaults,
} from './customer-portal-intake-model.ts';

export const ACTIVITY_STATUSES = ['draft', 'prepared', 'active', 'settling', 'closed', 'archived'] as const;
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];

export const ACTIVITY_STATUS_LABELS: Record<ActivityStatus, string> = {
  draft: '草稿',
  prepared: '准备中',
  active: '活动进行中',
  settling: '结算中',
  closed: '活动已结束',
  archived: '已归档',
};

export const ACTIVITY_STATUS_DESCRIPTIONS: Record<ActivityStatus, string> = {
  draft: '筹备草稿；到达设定开始时间后自动转为「活动进行中」。',
  prepared: '筹备就绪；到达设定开始时间后自动转为「活动进行中」。',
  active: '活动正在进行；到达设定结束时间后自动转为「活动已结束」。',
  settling: '手动保护状态：核对与结算期间不会被时间规则自动覆写。',
  closed: '活动已结束；管理员仍可在对照结算页正常补录记账、对账与结算。',
  archived: '手动保护状态：已封存归档，不被时间规则覆写且保留全部历史账目。',
};

export const MANUAL_PROTECTED_STATUSES: ReadonlySet<ActivityStatus> = new Set(['settling', 'archived']);

export function isActivityStatus(value: unknown): value is ActivityStatus {
  return typeof value === 'string' && (ACTIVITY_STATUSES as readonly string[]).includes(value);
}

export function activityStatusLabel(status: string): string {
  return isActivityStatus(status) ? ACTIVITY_STATUS_LABELS[status] : status;
}

export function activityStatusTone(status: string): 'ok' | 'info' | 'warn' | 'neutral' {
  if (status === 'active') return 'ok';
  if (status === 'prepared') return 'info';
  if (status === 'settling') return 'warn';
  return 'neutral';
}

export function isManualProtectedStatus(status: string): boolean {
  return status === 'settling' || status === 'archived';
}

/**
 * Mirrors Postgres `private.compute_effective_event_status`:
 * - Manual `settling` / `archived` are never overwritten by time rules.
 * - `draft` / `prepared` / `active` -> `closed` once `now >= endsAt`.
 * - `draft` / `prepared` -> `active` once `now >= startsAt`.
 */
export function computeEffectiveEventStatus(
  status: ActivityStatus,
  startsAt: string | null | undefined,
  endsAt: string | null | undefined,
  nowMs: number = Date.now(),
): ActivityStatus {
  if (status === 'settling' || status === 'archived') return status;
  const endMs = endsAt ? Date.parse(endsAt) : Number.NaN;
  if (Number.isFinite(endMs) && nowMs >= endMs && (status === 'draft' || status === 'prepared' || status === 'active')) {
    return 'closed';
  }
  const startMs = startsAt ? Date.parse(startsAt) : Number.NaN;
  if (Number.isFinite(startMs) && nowMs >= startMs && (status === 'draft' || status === 'prepared')) {
    return 'active';
  }
  return status;
}

export interface ActivityScheduleBounds {
  startsAt: string | null;
  endsAt: string | null;
}

/**
 * Mirrors Postgres `private.event_effective_start_at` and `private.customer_portal_event_end_at`
 * using Japan Standard Time (Asia/Tokyo).
 */
export function computeScheduleBounds(
  dates: readonly string[],
  hours?: readonly (DayHours | null | undefined)[],
  fallback?: { startsAt?: string | null; endsAt?: string | null },
): ActivityScheduleBounds {
  const validPairs = dates
    .map((date, index) => ({
      date,
      hours: hours?.[index] ?? null,
    }))
    .filter(item => /^\d{4}-\d{2}-\d{2}$/.test(item.date) && Number.isFinite(fieldTokyoTimestamp(item.date, '12:00')))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (!validPairs.length) {
    return {
      startsAt: fallback?.startsAt ?? null,
      endsAt: fallback?.endsAt ?? null,
    };
  }

  const first = validPairs[0];
  const last = validPairs[validPairs.length - 1];

  let startsAt: string | null;
  if (first.hours && isDayHours(first.hours)) {
    startsAt = new Date(fieldTokyoTimestamp(first.date, first.hours.openTime)).toISOString();
  } else {
    startsAt = new Date(fieldTokyoTimestamp(first.date, '00:00')).toISOString();
  }

  let endsAt: string | null;
  if (last.hours && isDayHours(last.hours)) {
    const endOffset = last.hours.closeTime < last.hours.openTime ? 86_400_000 : 0;
    endsAt = new Date(fieldTokyoTimestamp(last.date, last.hours.closeTime) + endOffset).toISOString();
  } else {
    endsAt = new Date(fieldTokyoTimestamp(last.date, '23:59') + 59_000).toISOString();
  }

  return { startsAt, endsAt };
}

export function computeScheduleBoundsFromEventDays(
  schedules: readonly EventDayHours[],
  fallback?: { startsAt?: string | null; endsAt?: string | null },
): ActivityScheduleBounds {
  const dates = schedules.map(item => item.date);
  const hours = schedules.map(item =>
    item.openTime && item.closeTime ? { openTime: item.openTime, closeTime: item.closeTime } : null,
  );
  return computeScheduleBounds(dates, hours, fallback);
}

const tokyoDateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Tokyo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatTokyoDateTime(iso: string | null | undefined): string {
  if (!iso) return '未设定';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '未设定';
  return tokyoDateTimeFormat.format(new Date(ms));
}

export interface ActivityRecordCounts {
  tasks: number;
  purchases: number;
  settlements: number;
  hasRecords: boolean;
}

export function parseActivityRecordCounts(value: unknown): ActivityRecordCounts | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('活动账目统计无效。');
  const row = value as Record<string, unknown>;
  const isCount = (candidate: unknown): candidate is number =>
    typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0;
  if (!isCount(row.tasks) || !isCount(row.purchases) || !isCount(row.settlements) || typeof row.hasRecords !== 'boolean') {
    throw new Error('活动账目统计无效。');
  }
  return {
    tasks: row.tasks,
    purchases: row.purchases,
    settlements: row.settlements,
    hasRecords: row.hasRecords,
  };
}

export function formatRecordCountsSummary(counts: ActivityRecordCounts | undefined): string {
  if (!counts) return '尚未获取账目统计（按受保护活动处理）';
  if (!counts.hasRecords) return '空活动（无任务与账目）';
  const parts: string[] = [];
  if (counts.tasks > 0) parts.push(`${counts.tasks} 项任务`);
  if (counts.purchases > 0) parts.push(`${counts.purchases} 笔购买收据`);
  if (counts.settlements > 0) parts.push(`${counts.settlements} 条对账/结算记录`);
  return parts.join(' · ');
}

export interface BatchDeletionSplit<T> {
  empty: T[];
  protected: T[];
}

export function classifyBatchDeletion<T extends { recordCounts?: ActivityRecordCounts }>(
  entries: readonly T[],
): BatchDeletionSplit<T> {
  const empty: T[] = [];
  const protectedItems: T[] = [];
  for (const entry of entries) {
    // Fail safe: if server recordCounts wasn't returned, treat as protected.
    if (entry.recordCounts && !entry.recordCounts.hasRecords) {
      empty.push(entry);
    } else {
      protectedItems.push(entry);
    }
  }
  return { empty, protected: protectedItems };
}

export interface ActivityInitialPortalDefaults {
  defaultAccessMode: CustomerPortalAccessMode;
  defaultExpiryDays: number | null;
  allowRealtimeImport: boolean;
  cutoffLocked: boolean;
  fieldPolicy: CustomerPortalFieldPolicy;
  intakeDefaults?: CustomerPortalIntakeDefaults;
}

export function defaultActivityInitialPortalDefaults(): ActivityInitialPortalDefaults {
  return {
    defaultAccessMode: 'read_only',
    defaultExpiryDays: 30,
    allowRealtimeImport: true,
    cutoffLocked: false,
    fieldPolicy: { ...DEFAULT_CUSTOMER_PORTAL_FIELD_POLICY },
    intakeDefaults: { ...DEFAULT_CUSTOMER_PORTAL_INTAKE_DEFAULTS },
  };
}

export function hasCustomInitialPortalDefaults(defaults: ActivityInitialPortalDefaults | undefined): boolean {
  if (!defaults) return false;
  const baseline = defaultActivityInitialPortalDefaults();
  return JSON.stringify(defaults) !== JSON.stringify(baseline);
}

const controls = /[\u0000-\u001f\u007f-\u009f]/u;

export async function createStandaloneTeam(
  client: SupabaseClient,
  userId: string,
  input: { operationId: string; teamName: string; displayName: string },
  signal?: AbortSignal,
): Promise<{ teamId: string; teamName: string; duplicate: boolean }> {
  const teamName = input.teamName.trim();
  const displayName = input.displayName.trim();
  if (!isAccountId(userId) || !isAccountId(input.operationId)) {
    throw new Error('团队创建请求参数无效。');
  }
  if (!teamName || teamName.length > 120 || controls.test(teamName)) {
    throw new Error('请填写 1–120 字的团队名称，不含控制字符。');
  }
  if (!displayName || displayName.length > 80 || controls.test(displayName)) {
    throw new Error('请填写 1–80 字的团队内显示名，不含控制字符。');
  }
  const { data, error, status } = await rpcAsMember(
    client,
    userId,
    'create_team',
    {
      p_operation_id: input.operationId,
      p_team_name: teamName,
      p_display_name: displayName,
    },
    signal,
  );
  if (error) {
    if (error.code === '22023') {
      throw new MemberRpcFailure('团队名称、显示名无效，或此次创建编号已用于不同内容。', error.code, status);
    }
    if (['PGRST202', '42883', '42501'].includes(error.code)) {
      throw new MemberRpcFailure('当前环境尚未部署独立创建团队接口，或账号无权限。', error.code, status);
    }
    throw new MemberRpcFailure('尚未收到明确的创建结果。请重试上次内容，系统会核对同一次创建操作。', error.code, status);
  }
  if (!data || !isAccountId(data.teamId) || typeof data.teamName !== 'string' || typeof data.duplicate !== 'boolean') {
    throw new Error('团队创建结果无法核对，请重试上次内容。');
  }
  return { teamId: data.teamId, teamName: data.teamName, duplicate: data.duplicate };
}

export interface InitializeEventStatusInput {
  teamId: string;
  eventId: string;
  operationId: string;
  initialStatus: 'draft' | 'prepared';
}

export interface InitializeEventStatusResult {
  teamId: string;
  eventId: string;
  storedStatus: ActivityStatus;
  status: ActivityStatus;
  applied: boolean;
}

export async function initializeEventStatus(
  client: SupabaseClient,
  userId: string,
  input: InitializeEventStatusInput,
  signal?: AbortSignal,
): Promise<InitializeEventStatusResult> {
  if (!isAccountId(userId) || !isAccountId(input.teamId) || !isAccountId(input.eventId) || !isAccountId(input.operationId)) {
    throw new Error('请选择有效的团队与活动。');
  }
  if (input.initialStatus !== 'draft' && input.initialStatus !== 'prepared') {
    throw new Error('初始活动状态无效。');
  }
  const { data, error, status } = await rpcAsMember(
    client,
    userId,
    'initialize_event_status',
    {
      p_team_id: input.teamId,
      p_event_id: input.eventId,
      p_operation_id: input.operationId,
      p_initial_status: input.initialStatus,
    },
    signal,
  );
  if (error) {
    if (error.code === '42501') {
      throw new MemberRpcFailure('只有活动管理者或团队管理者可初始化活动状态。', error.code, status);
    }
    throw new MemberRpcFailure('初始活动状态尚未确认，可核对上次创建以重试。', error.code, status);
  }
  if (
    !data
    || data.teamId !== input.teamId
    || data.eventId !== input.eventId
    || !isActivityStatus(data.storedStatus)
    || !isActivityStatus(data.status)
    || typeof data.applied !== 'boolean'
  ) {
    throw new Error('初始化活动状态响应无法核对，请刷新后查看。');
  }
  return {
    teamId: data.teamId,
    eventId: data.eventId,
    storedStatus: data.storedStatus,
    status: data.status,
    applied: data.applied,
  };
}

export interface UpdateEventManagementInput {
  teamId: string;
  eventId: string;
  name?: string;
  status?: ActivityStatus;
  priorityMode?: EventPriorityMode;
}

export interface UpdateEventManagementResult {
  teamId: string;
  eventId: string;
  name: string;
  storedStatus: ActivityStatus;
  status: ActivityStatus;
  priorityMode: EventPriorityMode;
}

export async function updateEventManagement(
  client: SupabaseClient,
  userId: string,
  input: UpdateEventManagementInput,
  signal?: AbortSignal,
): Promise<UpdateEventManagementResult> {
  if (!isAccountId(userId) || !isAccountId(input.teamId) || !isAccountId(input.eventId)) {
    throw new Error('请选择有效的团队与活动。');
  }
  const name = input.name === undefined ? null : input.name.trim();
  if (name !== null && (!name || name.length > 200 || controls.test(name))) {
    throw new Error('请填写 1–200 字的活动名称，不含控制字符。');
  }
  if (input.status !== undefined && !isActivityStatus(input.status)) {
    throw new Error('活动状态无效。');
  }
  if (input.priorityMode !== undefined && !isEventPriorityMode(input.priorityMode)) {
    throw new Error('活动优先级模式无效。');
  }
  const { data, error, status } = await rpcAsMember(
    client,
    userId,
    'update_event_management',
    {
      p_team_id: input.teamId,
      p_event_id: input.eventId,
      p_name: name,
      p_status: input.status ?? null,
      p_priority_mode: input.priorityMode ?? null,
    },
    signal,
  );
  if (error) {
    if (error.code === '42501') {
      throw new MemberRpcFailure('当前账号没有权限修改该活动设置，请刷新权限。', error.code, status);
    }
    if (error.code === '22023') {
      throw new MemberRpcFailure('活动名称、状态或优先级参数无效，请检查后重试。', error.code, status);
    }
    throw new MemberRpcFailure('活动设置暂时无法保存，请重试。', error.code, status);
  }
  if (
    !data ||
    data.teamId !== input.teamId ||
    data.eventId !== input.eventId ||
    typeof data.name !== 'string' ||
    !isActivityStatus(data.status) ||
    !isActivityStatus(data.storedStatus) ||
    !isEventPriorityMode(data.priorityMode)
  ) {
    throw new Error('活动设置保存结果无法核对，请刷新页面。');
  }
  return {
    teamId: data.teamId,
    eventId: data.eventId,
    name: data.name,
    storedStatus: data.storedStatus,
    status: data.status,
    priorityMode: data.priorityMode,
  };
}

export async function batchArchiveTeamEvents(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventIds: readonly string[],
  signal?: AbortSignal,
): Promise<{ teamId: string; archivedIds: string[]; archivedCount: number }> {
  const uniqueIds = [...new Set(eventIds)];
  if (!isAccountId(userId) || !isAccountId(teamId) || !uniqueIds.length || uniqueIds.length > 100 || !uniqueIds.every(isAccountId)) {
    throw new Error('请选择 1 至 100 场有效活动进行批量归档。');
  }
  const { data, error, status } = await rpcAsMember(
    client,
    userId,
    'batch_archive_team_events',
    { p_team_id: teamId, p_event_ids: uniqueIds },
    signal,
  );
  if (error) {
    if (error.code === '42501') {
      throw new MemberRpcFailure('当前账号没有权限批量归档所选活动，请刷新权限。', error.code, status);
    }
    throw new MemberRpcFailure('批量归档未完成，请刷新目录后重试。', error.code, status);
  }
  if (!data || data.teamId !== teamId || !Array.isArray(data.archivedIds) || typeof data.archivedCount !== 'number') {
    throw new Error('批量归档结果无法核对，请刷新目录。');
  }
  return { teamId, archivedIds: data.archivedIds as string[], archivedCount: data.archivedCount };
}

export async function batchDeleteTeamEvents(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventIds: readonly string[],
  signal?: AbortSignal,
): Promise<{ teamId: string; deletedIds: string[]; deletedCount: number }> {
  const uniqueIds = [...new Set(eventIds)];
  if (!isAccountId(userId) || !isAccountId(teamId) || !uniqueIds.length || uniqueIds.length > 100 || !uniqueIds.every(isAccountId)) {
    throw new Error('请选择 1 至 100 场有效活动进行批量删除。');
  }
  const { data, error, status } = await rpcAsMember(
    client,
    userId,
    'batch_delete_team_events',
    { p_team_id: teamId, p_event_ids: uniqueIds },
    signal,
  );
  if (error) {
    if (error.code === '23514') {
      throw new MemberRpcFailure(
        '所选活动包含已有任务、现场购买收据或结算记录的活动，批量删除已拦截保护。请改为归档，或进入单项删除输入活动名称二次确认。',
        error.code,
        status,
      );
    }
    if (error.code === '42501') {
      throw new MemberRpcFailure('当前账号没有权限删除所选活动，请刷新权限。', error.code, status);
    }
    throw new MemberRpcFailure('批量删除未完成，请刷新目录后重试。', error.code, status);
  }
  if (!data || data.teamId !== teamId || !Array.isArray(data.deletedIds) || typeof data.deletedCount !== 'number') {
    throw new Error('批量删除结果无法核对，请刷新目录。');
  }
  return { teamId, deletedIds: data.deletedIds as string[], deletedCount: data.deletedCount };
}

export async function deleteTeamEvent(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  confirmName?: string,
  signal?: AbortSignal,
): Promise<{ teamId: string; eventId: string; name: string; forced: boolean }> {
  if (!isAccountId(userId) || !isAccountId(teamId) || !isAccountId(eventId)) {
    throw new Error('请选择有效的活动。');
  }
  const { data, error, status } = await rpcAsMember(
    client,
    userId,
    'delete_team_event',
    {
      p_team_id: teamId,
      p_event_id: eventId,
      p_confirm_name: confirmName === undefined ? null : confirmName.trim(),
    },
    signal,
  );
  if (error) {
    if (error.code === '22023') {
      throw new MemberRpcFailure('请输入与活动名称完全一致的文字后再确认强制删除。', error.code, status);
    }
    if (error.code === '42501') {
      throw new MemberRpcFailure('当前账号没有权限删除该活动，请刷新权限。', error.code, status);
    }
    throw new MemberRpcFailure('活动删除未完成，请刷新目录后重试。', error.code, status);
  }
  if (!data || data.teamId !== teamId || data.eventId !== eventId || typeof data.name !== 'string' || typeof data.forced !== 'boolean') {
    throw new Error('活动删除结果无法核对，请刷新目录。');
  }
  return { teamId: data.teamId, eventId: data.eventId, name: data.name, forced: data.forced };
}
