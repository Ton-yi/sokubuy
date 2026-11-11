import type { SupabaseClient } from '@supabase/supabase-js';

export type FieldVenueMark = {
  userId: string;
  displayName: string;
  venueId: string;
  venueName: string;
  markedAt: string;
};

export type FieldPresenceScope = { teamId: string; eventId: string; userId: string };

function presenceArgs({ teamId, eventId, userId }: FieldPresenceScope) {
  return { p_team_id: teamId, p_event_id: eventId, p_expected_user_id: userId };
}

export async function loadFieldPresence(client: SupabaseClient, scope: FieldPresenceScope, signal: AbortSignal): Promise<FieldVenueMark[]> {
  const { data, error } = await client.rpc('get_field_presence', presenceArgs(scope)).abortSignal(signal);
  if (error?.code === '42501') throw new Error('当前账号无法查看这场活动的场馆标记。');
  if (error || !Array.isArray(data)) throw new Error('暂时无法读取场馆标记。');
  return data as FieldVenueMark[];
}

export async function saveFieldPresence(client: SupabaseClient, scope: FieldPresenceScope, venueId: string | null, signal: AbortSignal): Promise<FieldVenueMark[]> {
  const { data, error } = await client.rpc('save_field_presence', {
    ...presenceArgs(scope), p_venue_id: venueId,
  }).abortSignal(signal);
  if (error?.code === '42501') throw new Error('当前账号无法在这场活动标记场馆。');
  if (error?.code === '22023') throw new Error('请选择本场活动的场馆。');
  if (error || !Array.isArray(data)) throw new Error('暂时无法确认标记更新，请刷新查看。');
  return data as FieldVenueMark[];
}
