import type { SupabaseClient } from '@supabase/supabase-js';
import { readCloudRows } from './cloud-rows.ts';

export type Venue = { id: string; name: string; address: string | null; description: string | null; created_at: string };
export type VenueInput = { id: string; name: string; address: string; description: string };
export type VenueHistoryEvent = { id: string; name: string; status: string; starts_at: string | null };

export function loadVenues(client: SupabaseClient, teamId: string, signal: AbortSignal): Promise<Venue[]> {
  return readCloudRows((from, to) => client.from('venues')
    .select('id,name,address,description,created_at', { count: 'exact' }).eq('team_id', teamId).is('archived_at', null)
    .order('created_at', { ascending: false }).order('id').range(from, to).abortSignal(signal)
    .overrideTypes<Venue[], { merge: false }>(), '会场清单暂时无法读取，请重试。');
}

export async function createVenue(client: SupabaseClient, teamId: string, input: VenueInput): Promise<Venue> {
  const { data, error } = await client.rpc('create_team_venue', {
    p_venue_id: input.id,
    p_team_id: teamId,
    p_venue_name: input.name,
    p_address: input.address,
    p_description: input.description,
  });
  if (error?.code === '42501') throw new Error('当前账号没有创建会场的权限，请刷新后核对团队角色。');
  if (error || data?.id !== input.id) throw new Error('暂时无法确认会场是否已保存，请重试本次保存。');
  return data as Venue;
}

export function loadVenueHistory(client: SupabaseClient, teamId: string, venueId: string, signal: AbortSignal): Promise<VenueHistoryEvent[]> {
  return readCloudRows<VenueHistoryEvent>(async (from, to) => {
    const result = await client.rpc('get_venue_event_history', {
      p_team_id: teamId, p_venue_id: venueId,
    }, { get: true, count: 'exact' })
      .order('starts_at', { ascending: false, nullsFirst: false }).order('id').range(from, to).abortSignal(signal);
    return { ...result, data: result.data as VenueHistoryEvent[] | null };
  }, '活动履历暂时无法读取，请重试。');
}
