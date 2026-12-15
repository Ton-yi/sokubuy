import type { SupabaseClient } from '@supabase/supabase-js';
import { rpcAsMember } from './member-operations.ts';
import { readEventPreferences, type EventPreferences } from './event-preferences.ts';

export async function saveEventPreference(
  client: SupabaseClient, userId: string, teamId: string, eventId: string,
  key: keyof EventPreferences, next: boolean,
): Promise<EventPreferences> {
  const { data, error } = await rpcAsMember(client, userId, 'update_event_preferences', {
    p_team_id: teamId, p_event_id: eventId, p_preferences: { [key]: next },
  });
  if (error || !data || data[key] !== next) {
    throw new Error(error?.code === '42501'
      ? '当前账号没有权限修改活动首选项。' : '活动首选项未能保存，请刷新后重试。');
  }
  return readEventPreferences(data);
}
