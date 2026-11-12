import type { SupabaseClient } from '@supabase/supabase-js';
import { validateCloudMapScope, type CloudMapScope } from './cloud-map-drafts.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import type { Venue } from './venues.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const isId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);

async function requestActivityVenues(client: SupabaseClient, scope: CloudMapScope, command: 'list_activity_map_venues' | 'attach_activity_map_venue',
  parameters: { p_venue_id?: string; p_operation_id?: string }, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const { userId, teamId, eventId } = scope;
  validateCloudMapScope(scope);
  if (!eventId) throw new Error('请先选择活动再配置会场。');
  const bearer = await mapRequestBearer(client, userId, signal);
  const request = client.rpc(command, { p_team_id: teamId, p_event_id: eventId, ...parameters }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, userId, signal);
  if (error?.code === '42501') throw new Error('当前账号无权操作此活动的会场资料。');
  if (error?.code === '23503') throw new Error('所选会场已不可用，请重新读取。');
  if (error) throw new Error('云端活动会场的操作结果尚未确认，请重试。');
  if (!data || typeof data !== 'object' || Array.isArray(data) ||
    data.teamId !== teamId.toLowerCase() || data.eventId !== eventId.toLowerCase()) {
    throw new Error('无法核对云端活动会场范围，请重新读取。');
  }
  return data;
}

export async function loadActivityVenues(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<Pick<Venue, 'id' | 'name'>[]> {
  const { venues } = await requestActivityVenues(client, scope, 'list_activity_map_venues', {}, signal);
  if (!Array.isArray(venues) || !venues.every(venue => venue && isId(venue.id) &&
    typeof venue.name === 'string' && venue.name.length > 0) ||
    new Set(venues.map(venue => venue.id)).size !== venues.length) {
    throw new Error('无法核对云端活动会场，请重新读取。');
  }
  return venues.map(venue => ({ id: venue.id, name: venue.name }));
}

export async function attachActivityVenue(client: SupabaseClient, scope: CloudMapScope, venueId: string,
  operationId: string, signal?: AbortSignal): Promise<string> {
  if (!isId(venueId) || !isId(operationId)) throw new Error('会场编号无效，请重新选择。');
  const result = await requestActivityVenues(client, scope, 'attach_activity_map_venue', {
    p_venue_id: venueId, p_operation_id: operationId,
  }, signal);
  if (result.venueId !== venueId.toLowerCase()) throw new Error('无法核对加入活动的会场，请重新读取。');
  return result.venueId;
}
