import type { SupabaseClient } from '@supabase/supabase-js';

export type FieldVenueMark = {
  userId: string;
  displayName: string;
  venueId: string;
  venueName: string;
  hallId?: string | null;
  hallName?: string | null;
  markedAt: string;
};

export type FieldPresenceScope = { teamId: string; eventId: string; userId: string; eventDay?: string | null };

function presenceArgs({ teamId, eventId, userId, eventDay }: FieldPresenceScope) {
  return { p_team_id: teamId, p_event_id: eventId, p_expected_user_id: userId, p_day: eventDay ?? null };
}

export async function loadFieldPresence(client: SupabaseClient, scope: FieldPresenceScope, signal: AbortSignal): Promise<FieldVenueMark[]> {
  const { data, error } = await client.rpc('get_field_day_presence', presenceArgs(scope)).abortSignal(signal);
  if (error?.code === '42501') throw new Error('当前账号无法查看当天的展厅标记。');
  if (error || !Array.isArray(data)) throw new Error('暂时无法读取展厅标记。');
  return data as FieldVenueMark[];
}

export async function saveFieldPresence(client: SupabaseClient, scope: FieldPresenceScope, hallId: string | null, signal: AbortSignal): Promise<FieldVenueMark[]> {
  const { data, error } = await client.rpc('set_field_day_hall_presence', {
    ...presenceArgs(scope), p_hall_id: hallId,
  }).abortSignal(signal);
  if (error?.code === '42501') throw new Error('当前账号无法在当天标记展厅。');
  if (error?.code === '22023') throw new Error('请选择当天已发布地图的展厅。');
  if (error || !Array.isArray(data)) throw new Error('暂时无法确认标记更新，请刷新查看。');
  return data as FieldVenueMark[];
}
