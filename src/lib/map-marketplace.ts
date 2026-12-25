import type { SupabaseClient } from '@supabase/supabase-js';
import { validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { decodeCloudMapDraftRow, type CloudMapDraft } from './cloud-map-drafts.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { downloadManagedMediaBlob, uploadManagedMedia } from './media-storage.ts';

export const BUILTIN_MARKETPLACE_SERIES_TAGS = ['comiket', 'comitia', 'other'] as const;
export type BuiltinMarketplaceSeriesTag = (typeof BUILTIN_MARKETPLACE_SERIES_TAGS)[number];
export const MARKETPLACE_SERIES_TAGS = ['all', ...BUILTIN_MARKETPLACE_SERIES_TAGS] as const;
export type MarketplaceSeriesTag = string;
export type MarketplaceSeriesFilter = 'all' | MarketplaceSeriesTag;
export const MARKETPLACE_SERIES_TAG_MAX_LEN = 40;

const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F-\u009F]/;
const UNICODE_SPACE_RE = /[\u0020\u00A0\u1680\u2000-\u200B\u2028\u2029\u202F\u205F\u2060\u3000\uFEFF]+/g;

/** Normalizes a custom or built-in marketplace series tag; returns null when invalid. */
export function normalizeMarketplaceSeriesTag(raw: string): MarketplaceSeriesTag | null {
  if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) return null;
  const clean = raw.replace(UNICODE_SPACE_RE, ' ').trim();
  if (!clean || clean.length > MARKETPLACE_SERIES_TAG_MAX_LEN) return null;
  const lowered = clean.toLowerCase();
  if (lowered === 'all') return null;
  if (lowered === 'comiket' || lowered === 'comitia' || lowered === 'other') return lowered;
  return clean;
}

/** Merges built-in and custom series tags with case-insensitive deduplication (built-ins ordered, custom in middle, 'other' last). */
export function mergeMarketplaceSeriesTags(...sources: readonly (readonly string[] | undefined)[]): MarketplaceSeriesTag[] {
  const custom: string[] = [];
  const seen = new Set<string>(['comiket', 'comitia', 'other']);
  for (const list of sources) {
    if (!list) continue;
    for (const raw of list) {
      const normalized = normalizeMarketplaceSeriesTag(raw);
      if (!normalized) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      custom.push(normalized);
    }
  }
  return ['comiket', 'comitia', ...custom, 'other'];
}

export type MarketplaceBackgroundMeta = {
  name: string;
  width: number;
  height: number;
  opacity: number;
  imageHash?: string;
};

export type MarketplaceListingSummary = {
  id: string;
  sourceTeamId: string | null;
  sourceDraftId: string | null;
  publisherTeamName: string;
  title: string;
  description: string;
  venueName: string;
  hallName: string;
  seriesTag: MarketplaceSeriesTag;
  boothCount: number;
  mapBoothHyphenated: boolean;
  backgroundBucket: 'stallrun-map-drafts' | null;
  backgroundPath: string | null;
  backgroundMeta: MarketplaceBackgroundMeta | null;
  version: number;
  importsCount: number;
  status: 'published' | 'unpublished';
  createdAt: string;
  updatedAt: string;
  canUnpublish: boolean;
};

export type MarketplaceListingDetail = MarketplaceListingSummary & {
  templatePayload: MapTemplateFile;
};

export type MarketplaceListResponse = {
  items: MarketplaceListingSummary[];
  totalCount: number;
  limit: number;
  offset: number;
  seriesTags: MarketplaceSeriesTag[];
};

export type PublishMarketplaceInput = {
  teamId: string;
  draftId: string;
  title: string;
  description?: string;
  venueName?: string;
  hallName?: string;
  seriesTag?: MarketplaceSeriesTag;
  includeBackground?: boolean;
};

export type ImportMarketplaceInput = {
  listingId: string;
  targetTeamId: string;
  userId: string;
  localScope: string;
  venueId?: string | null;
  hallId?: string | null;
  customName?: string | null;
  backgroundPath?: string | null;
};

export type ImportMarketplaceResult = {
  draft: CloudMapDraft;
  listingId: string;
  importsCount: number;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNonNegativeInt(value: unknown, field: string): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(num) || num < 0) throw new Error(`Invalid marketplace integer field: ${field}`);
  return num;
}

function decodeBackgroundMeta(value: unknown): MarketplaceBackgroundMeta | null {
  if (value === null || value === undefined) return null;
  const row = asRecord(value, 'Invalid marketplace background metadata.');
  const width = Number(row.width);
  const height = Number(row.height);
  const opacity = Number(row.opacity ?? 0.85);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return null;
  return {
    name: asString(row.name, 'background'),
    width,
    height,
    opacity: Number.isFinite(opacity) ? Math.min(1, Math.max(0, opacity)) : 0.85,
    ...(typeof row.imageHash === 'string' ? { imageHash: row.imageHash } : {}),
  };
}

export function decodeMarketplaceListingSummary(value: unknown): MarketplaceListingSummary {
  const row = asRecord(value, 'Invalid marketplace listing payload.');
  const id = asString(row.id);
  if (!UUID_RE.test(id)) throw new Error('Invalid marketplace listing ID.');
  const rawTag = asString(row.seriesTag, 'other');
  const seriesTag: MarketplaceSeriesTag = normalizeMarketplaceSeriesTag(rawTag) ?? 'other';
  const status = row.status === 'unpublished' ? 'unpublished' : 'published';
  const backgroundBucket = row.backgroundBucket === 'stallrun-map-drafts' ? 'stallrun-map-drafts' : null;
  const backgroundPath = typeof row.backgroundPath === 'string' && row.backgroundPath.trim() ? row.backgroundPath : null;
  return {
    id,
    sourceTeamId: typeof row.sourceTeamId === 'string' && UUID_RE.test(row.sourceTeamId) ? row.sourceTeamId : null,
    sourceDraftId: typeof row.sourceDraftId === 'string' && UUID_RE.test(row.sourceDraftId) ? row.sourceDraftId : null,
    publisherTeamName: asString(row.publisherTeamName),
    title: asString(row.title),
    description: asString(row.description),
    venueName: asString(row.venueName),
    hallName: asString(row.hallName),
    seriesTag,
    boothCount: asNonNegativeInt(row.boothCount, 'boothCount'),
    mapBoothHyphenated: Boolean(row.mapBoothHyphenated ?? true),
    backgroundBucket: backgroundPath ? backgroundBucket : null,
    backgroundPath: backgroundBucket ? backgroundPath : null,
    backgroundMeta: backgroundBucket && backgroundPath ? decodeBackgroundMeta(row.backgroundMeta) : null,
    version: Math.max(1, asNonNegativeInt(row.version ?? 1, 'version')),
    importsCount: asNonNegativeInt(row.importsCount ?? 0, 'importsCount'),
    status,
    createdAt: asString(row.createdAt),
    updatedAt: asString(row.updatedAt),
    canUnpublish: Boolean(row.canUnpublish),
  };
}

export function decodeMarketplaceListResponse(value: unknown): MarketplaceListResponse {
  const row = asRecord(value, 'Invalid marketplace list payload.');
  const rawItems = Array.isArray(row.items) ? row.items : [];
  const items = rawItems.map(item => decodeMarketplaceListingSummary(item));
  const rawTags = Array.isArray(row.seriesTags)
    ? row.seriesTags.filter((tag): tag is string => typeof tag === 'string')
    : [];
  const seriesTags = mergeMarketplaceSeriesTags(rawTags, items.map(item => item.seriesTag));
  return {
    items,
    totalCount: asNonNegativeInt(row.totalCount ?? rawItems.length, 'totalCount'),
    limit: Math.max(1, asNonNegativeInt(row.limit ?? 24, 'limit')),
    offset: asNonNegativeInt(row.offset ?? 0, 'offset'),
    seriesTags,
  };
}

export function decodeMarketplaceDetail(value: unknown): MarketplaceListingDetail {
  const row = asRecord(value, 'Invalid marketplace detail payload.');
  const summary = decodeMarketplaceListingSummary(row);
  validateMapTemplateFile(row.templatePayload);
  return { ...summary, templatePayload: row.templatePayload };
}

function toMarketplaceError(error: { code?: string; message?: string } | null | undefined, fallback: string): Error {
  const code = error?.code ?? '';
  if (code === '42501') return Object.assign(new Error('PERMISSION_DENIED'), { code });
  if (code === 'P0002') return Object.assign(new Error('NOT_FOUND'), { code });
  if (code === '22023' || code === '23503') return Object.assign(new Error('VALIDATION_FAILED'), { code });
  return Object.assign(new Error(fallback), { code });
}

export async function listMapMarketplace(
  client: SupabaseClient,
  userId: string,
  options: { search?: string; seriesTag?: MarketplaceSeriesFilter; limit?: number; offset?: number } = {},
  signal?: AbortSignal,
): Promise<MarketplaceListResponse> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  return withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await client
      .rpc('list_map_marketplace', {
        p_search: options.search ?? '',
        p_series_tag: options.seriesTag ?? 'all',
        p_limit: options.limit ?? 24,
        p_offset: options.offset ?? 0,
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) throw toMarketplaceError(error, 'MARKETPLACE_LOAD_FAILED');
    return decodeMarketplaceListResponse(data);
  });
}

export async function getMapMarketplaceDetail(
  client: SupabaseClient,
  userId: string,
  listingId: string,
  signal?: AbortSignal,
): Promise<MarketplaceListingDetail> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  return withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await client
      .rpc('get_map_marketplace_detail', { p_listing_id: listingId })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) throw toMarketplaceError(error, 'MARKETPLACE_DETAIL_FAILED');
    return decodeMarketplaceDetail(data);
  });
}

export async function listMyTeamMarketplaceMaps(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  signal?: AbortSignal,
): Promise<MarketplaceListingSummary[]> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  return withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await client
      .rpc('list_my_team_marketplace_maps', { p_team_id: teamId })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) {
      // Graceful fallback to paginated public listing scan if remote migration hasn't applied yet.
      if (error.code === '42883' || error.code === 'PGRST202') {
        const owned: MarketplaceListingSummary[] = [];
        for (let offset = 0; ; offset += 100) {
          const page = await listMapMarketplace(client, userId, { limit: 100, offset }, deadline);
          for (const item of page.items) {
            if (item.sourceTeamId === teamId && item.status === 'published') owned.push(item);
          }
          if (offset + page.items.length >= page.totalCount || page.items.length === 0) break;
        }
        return owned;
      }
      throw toMarketplaceError(error, 'MARKETPLACE_LOAD_FAILED');
    }
    const row = asRecord(data, 'Invalid team marketplace list payload.');
    const rawItems = Array.isArray(row.items) ? row.items : [];
    return rawItems.map(item => decodeMarketplaceListingSummary(item));
  });
}

export async function publishTeamMapToMarketplace(
  client: SupabaseClient,
  userId: string,
  input: PublishMarketplaceInput,
  signal?: AbortSignal,
): Promise<MarketplaceListingSummary> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  return withFieldRequestDeadline(active, async deadline => {
    const includeBg = input.includeBackground ?? true;
    const baseArgs = {
      p_team_id: input.teamId,
      p_draft_id: input.draftId,
      p_title: input.title,
      p_description: input.description ?? '',
      p_venue_name: input.venueName ?? '',
      p_hall_name: input.hallName ?? '',
      p_series_tag: input.seriesTag ?? 'other',
    };
    const { data, error } = await client
      .rpc('publish_team_map_to_marketplace', { ...baseArgs, p_include_background: includeBg })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) {
      if ((error.code === '42883' || error.code === 'PGRST202') && includeBg) {
        const legacy = await client
          .rpc('publish_team_map_to_marketplace', baseArgs)
          .setHeader('Authorization', bearer)
          .abortSignal(deadline);
        deadline.throwIfAborted();
        if (legacy.error) throw toMarketplaceError(legacy.error, 'MARKETPLACE_PUBLISH_FAILED');
        return decodeMarketplaceListingSummary(legacy.data);
      }
      throw toMarketplaceError(error, 'MARKETPLACE_PUBLISH_FAILED');
    }
    return decodeMarketplaceListingSummary(data);
  });
}

export async function unpublishMarketplaceMap(
  client: SupabaseClient,
  userId: string,
  listingId: string,
  signal?: AbortSignal,
): Promise<{ id: string; status: 'unpublished'; updatedAt: string }> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, userId, active);
  return withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await client
      .rpc('unpublish_marketplace_map', { p_listing_id: listingId })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) throw toMarketplaceError(error, 'MARKETPLACE_UNPUBLISH_FAILED');
    const row = asRecord(data, 'Invalid unpublish response.');
    return {
      id: asString(row.id, listingId),
      status: 'unpublished',
      updatedAt: asString(row.updatedAt),
    };
  });
}

async function bridgeMarketplaceBackground(
  client: SupabaseClient,
  targetTeamId: string,
  backgroundPath: string | null | undefined,
  signal: AbortSignal,
  bearer: string,
): Promise<void> {
  if (!backgroundPath) return;
  const parts = backgroundPath.split('/');
  const hash = parts.length === 4 ? parts[3] : '';
  const sourceTeam = parts.length === 4 ? parts[1] : '';
  if (!/^[0-9a-f]{64}$/.test(hash) || sourceTeam === targetTeamId.toLowerCase()) return;
  const targetPath = `${targetTeamId.toLowerCase()}/${targetTeamId.toLowerCase()}/template/${hash}`;
  const blob = await downloadManagedMediaBlob(client, 'stallrun-map-drafts', backgroundPath, signal, bearer);
  await uploadManagedMedia(client, 'stallrun-map-drafts', targetPath, blob, signal, {
    contentType: blob.type || 'image/png',
    headers: { Authorization: bearer },
  });
}

export async function importMarketplaceMapToTeam(
  client: SupabaseClient,
  input: ImportMarketplaceInput,
  signal?: AbortSignal,
): Promise<ImportMarketplaceResult> {
  const active = signal ?? new AbortController().signal;
  const bearer = await mapRequestBearer(client, input.userId, active);
  await bridgeMarketplaceBackground(client, input.targetTeamId, input.backgroundPath, active, bearer);

  const invokeImport = () => withFieldRequestDeadline(active, async deadline => {
    const { data, error } = await client
      .rpc('import_marketplace_map_to_team', {
        p_listing_id: input.listingId,
        p_target_team_id: input.targetTeamId,
        p_venue_id: input.venueId ?? null,
        p_hall_id: input.hallId ?? null,
        p_custom_name: input.customName ?? null,
      })
      .setHeader('Authorization', bearer)
      .abortSignal(deadline);
    deadline.throwIfAborted();
    if (error) throw toMarketplaceError(error, 'MARKETPLACE_IMPORT_FAILED');
    const row = asRecord(data, 'Invalid marketplace import response.');
    const draft = decodeCloudMapDraftRow(row.draft, {
      userId: input.userId,
      teamId: input.targetTeamId,
      localScope: input.localScope,
    });
    return {
      draft,
      listingId: asString(row.listingId, input.listingId),
      importsCount: asNonNegativeInt(row.importsCount ?? 0, 'importsCount'),
    };
  });

  try {
    return await invokeImport();
  } catch (failure) {
    active.throwIfAborted();
    const code = (failure as { code?: string } | null)?.code;
    if (code !== '23503') throw failure;
    // Publisher may have updated the listing's background between preview and import; sync latest path once.
    const latest = await getMapMarketplaceDetail(client, input.userId, input.listingId, active);
    if (!latest.backgroundPath || latest.backgroundPath === input.backgroundPath) throw failure;
    await bridgeMarketplaceBackground(client, input.targetTeamId, latest.backgroundPath, active, bearer);
    return invokeImport();
  }
}
