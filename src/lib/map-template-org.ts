import type { SupabaseClient } from '@supabase/supabase-js';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type MapTemplateOrgRecord = {
  draftId: string;
  series: string | null;
  pinnedAt: string | null;
  archivedAt: string | null;
  updatedAt: string;
};

export type MapTemplateOrgPatch = {
  series?: string | null;
  pinned?: boolean;
  archived?: boolean;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isMissingOrgRpcError(error: { code?: string; message?: string } | null | undefined): boolean {
  const code = error?.code ?? '';
  if (code === '42883' || code === 'PGRST202') return true;
  const message = error?.message ?? '';
  return /list_team_map_template_organization|update_team_map_template_organization/i.test(message)
    && /could not find|does not exist|not found/i.test(message);
}

export function decodeMapTemplateOrgRows(value: unknown): MapTemplateOrgRecord[] {
  if (!Array.isArray(value)) return [];
  const rows: MapTemplateOrgRecord[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const draftId = typeof row.draftId === 'string' ? row.draftId : '';
    if (!UUID_RE.test(draftId)) continue;
    rows.push({
      draftId,
      series: typeof row.series === 'string' && row.series.trim() ? row.series.trim() : null,
      pinnedAt: typeof row.pinnedAt === 'string' && row.pinnedAt ? row.pinnedAt : null,
      archivedAt: typeof row.archivedAt === 'string' && row.archivedAt ? row.archivedAt : null,
      updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : '',
    });
  }
  return rows;
}

export function indexMapTemplateOrgRows(rows: readonly MapTemplateOrgRecord[]): Record<string, MapTemplateOrgRecord> {
  const next: Record<string, MapTemplateOrgRecord> = {};
  for (const row of rows) next[row.draftId] = row;
  return next;
}

export function applyLocalOrgPatch(
  current: Readonly<Record<string, MapTemplateOrgRecord | undefined>>,
  draftIds: readonly string[],
  patch: MapTemplateOrgPatch,
  nowIso = new Date().toISOString(),
): Record<string, MapTemplateOrgRecord> {
  const next: Record<string, MapTemplateOrgRecord> = {};
  for (const [id, rec] of Object.entries(current)) {
    if (rec) next[id] = rec;
  }
  for (const draftId of draftIds) {
    const prev = next[draftId];
    const nextSeries = 'series' in patch
      ? (patch.series?.trim() ? patch.series.trim().slice(0, 60) : null)
      : (prev?.series ?? null);
    const nextPinnedAt = 'pinned' in patch
      ? (patch.pinned ? (prev?.pinnedAt ?? nowIso) : null)
      : (prev?.pinnedAt ?? null);
    const nextArchivedAt = 'archived' in patch
      ? (patch.archived ? (prev?.archivedAt ?? nowIso) : null)
      : (prev?.archivedAt ?? null);
    next[draftId] = {
      draftId,
      series: nextSeries,
      pinnedAt: nextPinnedAt,
      archivedAt: nextArchivedAt,
      updatedAt: nowIso,
    };
  }
  return next;
}

export async function listTeamMapTemplateOrganization(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  signal?: AbortSignal,
): Promise<{ supported: boolean; records: MapTemplateOrgRecord[] }> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  return withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await client
      .rpc('list_team_map_template_organization', { p_team_id: teamId })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) {
      if (isMissingOrgRpcError(error)) return { supported: false, records: [] };
      throw Object.assign(new Error(error.code === '42501' ? 'PERMISSION_DENIED' : 'ORG_LOAD_FAILED'), { code: error.code });
    }
    return { supported: true, records: decodeMapTemplateOrgRows(data) };
  });
}

export async function updateTeamMapTemplateOrganization(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  draftIds: readonly string[],
  patch: MapTemplateOrgPatch,
  signal?: AbortSignal,
): Promise<{ supported: boolean; records: MapTemplateOrgRecord[] }> {
  const cleanIds = [...new Set(draftIds.filter(id => UUID_RE.test(id)))];
  if (cleanIds.length === 0) return { supported: true, records: [] };
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  return withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await client
      .rpc('update_team_map_template_organization', {
        p_team_id: teamId,
        p_draft_ids: cleanIds,
        p_patch: patch,
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) {
      if (isMissingOrgRpcError(error)) return { supported: false, records: [] };
      throw Object.assign(new Error(error.code === '42501' ? 'PERMISSION_DENIED' : 'ORG_UPDATE_FAILED'), { code: error.code });
    }
    return { supported: true, records: decodeMapTemplateOrgRows(data) };
  });
}
