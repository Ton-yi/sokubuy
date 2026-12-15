import { normalizeAccessDisplayName } from './access-passphrases.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { EventMember } from './member-operations.ts';
import { isEventRole } from './workspace-selection.ts';

type Context = { client: SupabaseClient; userId: string; teamId: string; eventId: string };
export type EventDayScope = { full: boolean; days: string[]; visibleDays: string[] };
export class EventDayAccessDenied extends Error {}
export type EventDayJoin = { teamId: string; eventId: string; day: string };
export type EventDayGrant = {
  userId: string;
  displayName: string;
  days: string[];
  revokedDays: string[];
  allDays: boolean;
  visibleDays: string[];
};
export type EventDayAccessSettings = { invites: { day: string; code: string }[]; members: EventDayGrant[] };
export type EventDayReminder = {
  deferralId?: string;
  deferralKind?: 'general' | 'signing';
  taskId: string;
  eventDay: string | null;
  dueAt: string;
  boothCode: string;
  itemName: string;
  signingNote: string;
  audienceLabel: string;
  notifyMe: boolean;
};

async function sessionToken(client: SupabaseClient, userId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  if (error || data.session?.user.id !== userId || data.session.user.is_anonymous || !data.session.access_token) {
    throw new Error('登录账号已变化，请重新登录后操作。');
  }
  return data.session.access_token;
}

async function request<T>(client: SupabaseClient, userId: string, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const token = await sessionToken(client, userId, signal);
  const operation = client.rpc(name, args).setHeader('Authorization', `Bearer ${token}`);
  const { data, error } = await (signal ? operation.abortSignal(signal) : operation);
  await sessionToken(client, userId, signal);
  if (error?.code === '42501') {
    throw new EventDayAccessDenied(name === 'join_event_day' ? '这个单日合言葉已失效，或当前账号无法加入。' : '当前账号无法访问此范围，请重新读取。');
  }
  if (error?.code === '22023') throw new Error('请核对活动日期或输入后重试。');
  if (error || data === null) throw new Error('云端暂时无法确认此操作，请重试。');
  return data as T;
}

function scope(teamId: string, eventId: string) {
  return { p_team_id: teamId, p_event_id: eventId };
}

export function loadMyEventDayScope(client: SupabaseClient, userId: string, teamId: string, eventId: string, signal?: AbortSignal) {
  return request<EventDayScope>(client, userId, 'get_my_event_day_scope', scope(teamId, eventId), signal);
}

export async function loadEventDayRoster(client: SupabaseClient, userId: string, teamId: string, eventId: string, day: string | null, signal?: AbortSignal): Promise<EventMember[]> {
  const members = await request<(Omit<EventMember, 'status'> & { activityRole?: unknown })[]>(client, userId, 'get_event_day_roster', {
    ...scope(teamId, eventId), p_day: day,
  }, signal);
  return members.map(({ activityRole, ...member }) => ({ ...member, role: isEventRole(activityRole) ? activityRole : member.role, status: 'active' }));
}

export async function loadEventDayReminders(context: Context, signal?: AbortSignal) {
  const { client, userId, teamId, eventId } = context;
  const { rows } = await request<{ rows: EventDayReminder[] }>(client, userId, 'get_field_booth_deferrals', scope(teamId, eventId), signal);
  return rows;
}

export function joinEventDay(client: SupabaseClient, userId: string, code: string, displayName: string, signal?: AbortSignal) {
  const normalized = code.trim().toLowerCase();
  const name = normalizeAccessDisplayName(displayName);
  if (!/^[a-f0-9]{32}$/.test(normalized)) {
    throw new Error('请填写管理员提供的单日合言葉和显示名。');
  }
  return request<EventDayJoin>(client, userId, 'join_event_day', { p_code: normalized, p_display_name: name }, signal);
}

export function loadEventDayAccessSettings({ client, userId, teamId, eventId }: Context, signal?: AbortSignal) {
  return request<EventDayAccessSettings>(client, userId, 'get_event_day_access_settings', scope(teamId, eventId), signal);
}

export function updateEventDayInvite({ client, userId, teamId, eventId }: Context, day: string, enabled: boolean, signal?: AbortSignal) {
  return request<EventDayAccessSettings>(client, userId, 'set_event_day_invite', {
    ...scope(teamId, eventId), p_day: day, p_enabled: enabled,
  }, signal);
}

export function updateEventDayVisibility({ client, userId, teamId, eventId }: Context, member: EventDayGrant, allDays: boolean, days: string[], signal?: AbortSignal) {
  return request<EventDayAccessSettings>(client, userId, 'set_event_day_visibility', {
    ...scope(teamId, eventId), p_user_id: member.userId, p_all_days: allDays, p_days: allDays ? [] : days,
  }, signal);
}

export function updateEventDayMembership({ client, userId, teamId, eventId }: Context, member: EventDayGrant, day: string, active: boolean, signal?: AbortSignal) {
  return request<EventDayAccessSettings>(client, userId, 'set_event_day_member_active', {
    ...scope(teamId, eventId), p_user_id: member.userId, p_day: day, p_active: active,
  }, signal);
}
