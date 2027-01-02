import type { SupabaseClient } from '@supabase/supabase-js';
import { isConflictCode } from './conflict-code.ts';
import { rpcAsMember } from './member-operations.ts';
import {
  isEventPreferencesPatch, readEventPreferences, validateDeferralLists, validateEventDeferralDefaults,
  type BooleanEventPreferenceKey, type EventPreferencesPatch, type ResolvedEventPreferences,
} from './event-preferences.ts';

export function saveEventPreference(
  client: SupabaseClient, userId: string, teamId: string, eventId: string,
  key: BooleanEventPreferenceKey, next: boolean,
): Promise<ResolvedEventPreferences> {
  return saveEventPreferences(client, userId, teamId, eventId, { [key]: next });
}

export async function saveEventPreferences(
  client: SupabaseClient, userId: string, teamId: string, eventId: string, patch: EventPreferencesPatch,
): Promise<ResolvedEventPreferences> {
  if (!isEventPreferencesPatch(patch)) throw new Error('活动首选项格式无效。');
  const { data, error } = await rpcAsMember(client, userId, 'update_event_preferences', {
    p_team_id: teamId, p_event_id: eventId, p_preferences: patch,
  });
  if (error || !data || Object.entries(patch).some(([key, value]) => {
    if (key === 'expectedDeferralListIds') return false;
    if (key === 'deferralDefaults') {
      const sent = validateEventDeferralDefaults(value);
      const saved = validateEventDeferralDefaults(data.deferralDefaults);
      return !sent.ok || !saved.ok || JSON.stringify(sent.defaults) !== JSON.stringify(saved.defaults);
    }
    if (key !== 'deferralLists') return data[key] !== value;
    const sent = validateDeferralLists(value);
    const saved = validateDeferralLists(data.deferralLists);
    return !sent.ok || !saved.ok || JSON.stringify(sent.lists) !== JSON.stringify(saved.lists);
  })) {
    if (error?.code === '42501') throw new Error('当前账号没有权限修改活动首选项。');
    if (isConflictCode(error?.code)) throw new Error('滞后列表已被其他管理者修改，请刷新后重试。');
    throw new Error('活动首选项未能保存，请刷新后重试。');
  }
  return readEventPreferences(data);
}
