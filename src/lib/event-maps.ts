import type { SupabaseClient } from '@supabase/supabase-js';
import type { Rect } from '../domain/types.ts';

export type EventMapRow = {
  id: string;
  name: string;
  hall: { name: string; venue: { name: string } | null } | null;
  template: { version: number } | null;
};

export type EventBoothRow = { id: string; code: string; geometry: Rect & { rotation?: number } };

async function readMapRows<Row>(
  page: (from: number, to: number) => PromiseLike<{ data: Row[] | null; count: number | null; error: unknown }>,
): Promise<Row[]> {
  const rows: Row[] = [];
  let expected: number | null = null;
  do {
    const result = await page(rows.length, rows.length + 499);
    if (result.error || !result.data || result.count === null) throw new Error('地图暂时无法读取。');
    expected ??= result.count;
    rows.push(...result.data);
    if (result.count !== expected || rows.length > expected || (!result.data.length && rows.length < expected)) {
      throw new Error('地图清单有变化，请重新读取。');
    }
  } while (rows.length < expected);
  return rows;
}

export function loadEventMaps(client: SupabaseClient, teamId: string, eventId: string, signal: AbortSignal): Promise<EventMapRow[]> {
  return readMapRows((from, to) => client.from('event_maps')
    .select('id,name,hall:halls(name,venue:venues(name)),template:template_versions(version)', { count: 'exact' })
    .eq('team_id', teamId).eq('event_id', eventId)
    .order('name').order('id').range(from, to).abortSignal(signal)
    .overrideTypes<EventMapRow[], { merge: false }>());
}

export function loadEventBooths(client: SupabaseClient, teamId: string, eventId: string, eventMapId: string, signal: AbortSignal): Promise<EventBoothRow[]> {
  return readMapRows((from, to) => client.from('event_booths')
    .select('id,code:normalized_booth_code,geometry', { count: 'exact' })
    .eq('team_id', teamId).eq('event_id', eventId).eq('event_map_id', eventMapId)
    .order('normalized_booth_code').order('id').range(from, to).abortSignal(signal)
    .overrideTypes<EventBoothRow[], { merge: false }>());
}
