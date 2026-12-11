import type { SupabaseClient } from '@supabase/supabase-js';
import { mapRequestBearer } from './map-request-auth.ts';

export type FieldChatBoothCatalogEntry = {
  code: string;
  mapId: string;
  boothId?: string;
  eventDay: string | null;
  hallName: string;
  name?: string;
  aliases?: readonly string[];
};

type CatalogScope = { teamId: string; eventId: string; userId: string };

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const isoDate = /^\d{4}-\d{2}-\d{2}$/u;

function isCode(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && [...value].length <= limit;
}

function isCatalogEntry(value: unknown): value is FieldChatBoothCatalogEntry {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Partial<FieldChatBoothCatalogEntry>;
  return isCode(row.code, row.aliases === undefined ? 81 : 100) && typeof row.mapId === 'string' && uuid.test(row.mapId)
    && (row.boothId === undefined || typeof row.boothId === 'string' && uuid.test(row.boothId))
    && (row.eventDay === null || typeof row.eventDay === 'string' && isoDate.test(row.eventDay))
    && typeof row.hallName === 'string' && row.hallName.trim().length > 0
    && (row.name === undefined || typeof row.name === 'string')
    && (row.aliases === undefined || Array.isArray(row.aliases) && row.aliases.length === 2 && row.aliases.every(alias => isCode(alias, 81)));
}

export async function loadFieldChatBoothCatalog(
  client: SupabaseClient, { teamId, eventId, userId }: CatalogScope, signal: AbortSignal,
): Promise<readonly FieldChatBoothCatalogEntry[]> {
  const booths: FieldChatBoothCatalogEntry[] = [];
  let after: string | null = null;
  do {
    const bearer = await mapRequestBearer(client, userId, signal);
    const { data, error } = await client.rpc('list_field_chat_booths', { p_team_id: teamId, p_event_id: eventId, p_after: after })
      .setHeader('Authorization', bearer).abortSignal(signal);
    await mapRequestBearer(client, userId, signal);
    if (error || !Array.isArray(data?.booths) || !data.booths.every(isCatalogEntry)
      || data.next !== null && (typeof data.next !== 'string' || !uuid.test(data.next) || (after && data.next <= after))) {
      throw new Error('展位清单暂时无法读取。');
    }
    booths.push(...data.booths);
    after = data.next;
  } while (after);
  return booths;
}

export async function searchFieldChatBooths(
  client: SupabaseClient,
  { teamId, eventId, userId }: CatalogScope,
  query: string,
  signal: AbortSignal,
  limit = 40,
): Promise<readonly FieldChatBoothCatalogEntry[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const bearer = await mapRequestBearer(client, userId, signal);
  const { data, error } = await client.rpc('search_field_chat_booths', {
    p_team_id: teamId,
    p_event_id: eventId,
    p_query: trimmed,
    p_limit: Math.max(1, Math.min(60, Math.floor(limit))),
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, userId, signal);
  if (error || !Array.isArray(data?.booths) || !data.booths.every(isCatalogEntry)) {
    throw new Error('展位清单暂时无法检索。');
  }
  return data.booths;
}
