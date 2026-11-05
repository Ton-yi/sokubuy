import type { SupabaseClient } from '@supabase/supabase-js';
import type { BoothHitArea } from '../domain/types.ts';
import { readCloudRows } from './cloud-rows.ts';

export type EventMapRow = {
  id: string;
  name: string;
  hall: { name: string; venue: { name: string } | null } | null;
  template: { version: number } | null;
};

export type EventBoothRow = { id: string; code: string; geometry: BoothHitArea & { rotation?: number } };
export type HallRow = { id: string; name: string; venue_id: string };

const mapReadErrors = ['地图暂时无法读取。', '地图清单有变化，请重新读取。'] as const;

export function loadEventMaps(client: SupabaseClient, teamId: string, eventId: string, signal: AbortSignal): Promise<EventMapRow[]> {
  return readCloudRows((from, to) => client.from('event_maps')
    .select('id,name,hall:halls(name,venue:venues(name)),template:template_versions(version)', { count: 'exact' })
    .eq('team_id', teamId).eq('event_id', eventId)
    .order('name').order('id').range(from, to).abortSignal(signal)
    .overrideTypes<EventMapRow[], { merge: false }>(), ...mapReadErrors);
}

export function loadTemplateHalls(client: SupabaseClient, teamId: string, signal: AbortSignal) {
  return readCloudRows((from, to) => client.from('halls').select('id,name,venue_id', { count: 'exact' }).eq('team_id', teamId)
    .order('name').order('id').range(from, to).abortSignal(signal).overrideTypes<HallRow[], { merge: false }>(), '展厅暂时无法读取。');
}

export function loadEventBooths(client: SupabaseClient, teamId: string, eventId: string, eventMapId: string, signal: AbortSignal): Promise<EventBoothRow[]> {
  return readCloudRows((from, to) => client.from('event_booths')
    .select('id,code:normalized_booth_code,geometry', { count: 'exact' })
    .eq('team_id', teamId).eq('event_id', eventId).eq('event_map_id', eventMapId)
    .order('normalized_booth_code').order('id').range(from, to).abortSignal(signal)
    .overrideTypes<EventBoothRow[], { merge: false }>(), ...mapReadErrors);
}
