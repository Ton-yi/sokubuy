import { isConflictCode } from './conflict-code.ts';
import { uploadManagedMedia, downloadManagedMediaBlob, signManagedMediaPaths } from './media-storage.ts';
import { fieldMediaPathKey, readFieldAttachmentBytes } from './field-media-cache.ts';
import { fieldImageBytes } from './field-image-bytes.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { MAP_TEMPLATE_FILE_FORMAT, serializeMapTemplateFile, validateMapTemplateFile, type MapTemplateBackground, type MapTemplateFile } from '../domain/map-template-file.ts';
import { readCloudRows } from './cloud-rows.ts';
import type { MapDraft, MapDraftVersion } from './map-drafts.ts';
import { inspectCloudRaster, MAP_IMAGE_MAX_BYTES, type TemplateImage } from './map-template-package.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type CloudMapScope = { userId: string; teamId: string; eventId?: string | null; localScope: string };
export type CloudMapTemplateSource = { templateId: string; templateRevision: number; appliedAt: string };
/** Metadata remains optional so earlier local caches can still be opened and migrated. */
export type CloudMapDraft = MapDraftVersion & {
  imageHash?: string; imagePath?: string; teamId?: string; eventId?: string | null; venueId?: string; hallId?: string;
  createdBy?: string; createdAt?: string; savedBy?: string; source?: CloudMapTemplateSource;
  /** True when loaded via lightweight summary endpoints (`file.cells` omitted until fetched on demand). */
  fileSummaryOnly?: boolean;
  cellCount?: number;
  boothCount?: number;
};
type SaveInput = Pick<MapDraft, 'id' | 'revision' | 'file' | 'location' | 'image'> & { imageHash?: string; imagePath?: string; operationId?: string };
export type CloudMapDraftRow = {
  id: string; team_id: string; event_id: string | null; revision: number; file: unknown; location: unknown;
  cell_count?: number | null; booth_count?: number | null;
  image_hash: string | null; image_path: string | null; created_by: string; created_at: string; saved_by: string; saved_at: string;
  source_template_id: string | null; source_template_revision: number | null; source_applied_at: string | null;
  venue_id: string | null; hall_id: string | null;
};

export function draftCellCount(draft: Pick<CloudMapDraft, 'file' | 'cellCount' | 'fileSummaryOnly'>): number {
  if (draft.fileSummaryOnly && typeof draft.cellCount === 'number') return draft.cellCount;
  return draft.file.cells.length;
}

export function draftBoothCount(draft: Pick<CloudMapDraft, 'file' | 'boothCount' | 'fileSummaryOnly'>): number {
  if (draft.fileSummaryOnly && typeof draft.boothCount === 'number') return draft.boothCount;
  return draft.file.cells.reduce((count, cell) => count + (cell.split === 'double' ? 2 : 1), 0);
}
export type HallMapBackground = {
  background: MapTemplateBackground;
  imageHash: string;
  imagePath: string;
  previewUrl?: string;
};
type HallMapBackgroundRow = { background: MapTemplateBackground; image_hash: string; image_path: string };

const imageBucket = 'stallrun-map-drafts';
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const draftPageSize = 25;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256Hex = /^[0-9a-f]{64}$/;
const digests = new WeakMap<Blob, Promise<string>>();
const uploadedPaths = new WeakMap<SupabaseClient, Set<string>>();

export class CloudMapDraftConflict extends Error {
  constructor() { super('这份地图已在另一页面或设备更新。请先导出当前修改，再重新打开云端草稿。'); }
}

export class CloudMapDraftLocationError extends Error {
  constructor(message = '所选会场或展厅已失效或不属于当前团队，请重新选择会场与展厅后保存。') {
    super(message);
    this.name = 'CloudMapDraftLocationError';
  }
}

export class CloudMapDraftTimeoutError extends Error {
  constructor(message = '云端保存地图超时，编辑内容仍在当前页面，请稍后重试保存。') {
    super(message);
    this.name = 'CloudMapDraftTimeoutError';
  }
}

function scopeParameters({ teamId, eventId }: CloudMapScope) {
  return { p_team_id: teamId, p_event_id: eventId ?? null };
}

export function validateCloudMapScope(scope: CloudMapScope): void {
  if (!uuid.test(scope.userId) || !uuid.test(scope.teamId) || (scope.eventId != null && !uuid.test(scope.eventId)) ||
    typeof scope.localScope !== 'string' || !scope.localScope.trim()) throw new Error('云端地图的团队或活动范围无效。');
}

function imagePath(scope: CloudMapScope, hash: string) {
  if (!uuid.test(scope.userId) || !uuid.test(scope.teamId) || (scope.eventId && !uuid.test(scope.eventId)) || !sha256Hex.test(hash)) {
    throw new Error('云端底图地址无效。');
  }
  return `${scope.teamId.toLowerCase()}/${scope.teamId.toLowerCase()}/${scope.eventId?.toLowerCase() ?? 'template'}/${hash}`;
}

export function isTeamTemplateImagePath(teamId: string, hash: string, path?: string): boolean {
  if (!path || !uuid.test(teamId) || !sha256Hex.test(hash)) return false;
  const [owner, team, context, content, ...rest] = path.split('/');
  return uuid.test(owner ?? '') && team === teamId.toLowerCase() && context === 'template' && content === hash && rest.length === 0;
}

function checkedImagePath(scope: CloudMapScope, hash: string, path: string): string {
  const [owner, team, context, content, ...rest] = path.split('/');
  if (!uuid.test(owner ?? '') || team !== scope.teamId.toLowerCase() || !sha256Hex.test(hash) || content !== hash || rest.length ||
    (context !== 'template' && context !== scope.eventId?.toLowerCase())) throw new Error('云端底图地址与地图范围不符。');
  return path;
}

function decodeLocation(value: unknown): MapDraft['location'] {
  if (value === null) return;
  if (!value || typeof value !== 'object') throw new Error('云端地图的会场信息无效。');
  const { venueId, venueName, hallId, hallName } = value as Record<string, unknown>;
  if (typeof venueId !== 'string' || !uuid.test(venueId) || typeof venueName !== 'string' || !venueName.trim() ||
      typeof hallId !== 'string' || !uuid.test(hallId) || typeof hallName !== 'string' || !hallName.trim()) {
    throw new Error('云端地图的会场信息无效。');
  }
  return { venueId, venueName, hallId, hallName };
}

export function decodeCloudMapDraftRow(value: unknown, scope: CloudMapScope, summaryOnly = false): CloudMapDraft {
  validateCloudMapScope(scope);
  if (!value || typeof value !== 'object') throw new Error('云端地图草稿的版本信息无效。');
  const row = value as CloudMapDraftRow;
  if (!row || typeof row.id !== 'string' || !uuid.test(row.id) || !Number.isSafeInteger(row.revision) || row.revision < 1 ||
      row.team_id !== scope.teamId.toLowerCase() || row.event_id !== (scope.eventId?.toLowerCase() ?? null) ||
      !uuid.test(row.created_by ?? '') || !uuid.test(row.saved_by ?? '') || typeof row.created_at !== 'string' || !Number.isFinite(Date.parse(row.created_at)) ||
      typeof row.saved_at !== 'string' || !Number.isFinite(Date.parse(row.saved_at))) throw new Error('云端地图草稿的版本或团队范围无效。');
  const { file, image_hash, image_path } = row;
  validateMapTemplateFile(file);
  if ((image_hash === null) !== (image_path === null) || image_hash !== null &&
    (typeof image_hash !== 'string' || !sha256Hex.test(image_hash) || !file.background || typeof image_path !== 'string')) {
    throw new Error('云端地图草稿的底图信息无效。');
  }
  const location = decodeLocation(row.location);
  if ((row.venue_id === null) !== (row.hall_id === null) || row.venue_id !== null &&
    (!uuid.test(row.venue_id ?? '') || !uuid.test(row.hall_id ?? '') || location?.venueId !== row.venue_id || location.hallId !== row.hall_id)) throw new Error('云端地图草稿的展厅信息不一致。');
  let source: CloudMapTemplateSource | undefined;
  if (row.source_template_id !== null || row.source_template_revision !== null || row.source_applied_at !== null) {
    if (!uuid.test(row.source_template_id ?? '') || !Number.isSafeInteger(row.source_template_revision) || (row.source_template_revision ?? 0) < 1 ||
      typeof row.source_applied_at !== 'string' || !Number.isFinite(Date.parse(row.source_applied_at))) throw new Error('云端地图的来源模板版本无效。');
    source = { templateId: row.source_template_id!, templateRevision: row.source_template_revision!, appliedAt: row.source_applied_at };
  }
  const cellCount = typeof row.cell_count === 'number' && Number.isSafeInteger(row.cell_count) && row.cell_count >= 0 ? row.cell_count : undefined;
  const boothCount = typeof row.booth_count === 'number' && Number.isSafeInteger(row.booth_count) && row.booth_count >= 0 ? row.booth_count : undefined;
  return { scope: scope.localScope, id: row.id, revision: row.revision, file, location, imageHash: image_hash ?? undefined,
    imagePath: image_hash ? checkedImagePath(scope, image_hash, image_path!) : undefined, savedAt: row.saved_at,
    teamId: row.team_id, eventId: row.event_id, venueId: row.venue_id ?? undefined, hallId: row.hall_id ?? undefined,
    createdBy: row.created_by, createdAt: row.created_at, savedBy: row.saved_by, source,
    ...(summaryOnly ? { fileSummaryOnly: true } : {}),
    ...(cellCount !== undefined ? { cellCount } : {}),
    ...(boothCount !== undefined ? { boothCount } : {}),
  };
}

export function decodeCloudMapDraftSummaryRow(value: unknown, scope: CloudMapScope): CloudMapDraft {
  return decodeCloudMapDraftRow(value, scope, true);
}

class MissingSummaryRpcError extends Error {}

export async function loadCloudMapDraftSummaries(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<CloudMapDraft[]> {
  const selectedScope = { ...scope };
  validateCloudMapScope(selectedScope);
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  try {
    const rows = await readCloudRows<CloudMapDraftRow>(async (from, to) => {
      await mapRequestBearer(client, selectedScope.userId, signal);
      const request = client.rpc('list_map_draft_summaries', scopeParameters(selectedScope), { count: 'exact' })
        .setHeader('Authorization', bearer).order('saved_at', { ascending: false }).order('id')
        .range(from, Math.min(to, from + 100 - 1));
      const response = await (signal ? request.abortSignal(signal) : request);
      await mapRequestBearer(client, selectedScope.userId, signal);
      if (response.error?.code === 'PGRST202' || response.error?.code === '42883') {
        throw new MissingSummaryRpcError();
      }
      return response;
    }, '暂时无法读取云端地图草稿，请重试。');
    const drafts = rows.map(row => decodeCloudMapDraftSummaryRow(row, selectedScope));
    if (new Set(drafts.map(draft => draft.id)).size !== drafts.length) throw new Error('云端地图草稿清单包含重复编号，请重新读取。');
    return drafts;
  } catch (cause) {
    if (cause instanceof MissingSummaryRpcError) {
      return loadCloudMapDrafts(client, selectedScope, signal);
    }
    throw cause;
  }
}

export async function loadCloudMapDraftFile(
  client: SupabaseClient,
  scope: CloudMapScope,
  draftId: string,
  revision?: number,
  signal?: AbortSignal,
  contextEventId?: string | null,
): Promise<CloudMapDraft> {
  const selectedScope = { ...scope };
  validateCloudMapScope(selectedScope);
  if (!uuid.test(draftId) || (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1))) {
    throw new Error('云端地图编号或版本无效。');
  }
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const request = client.rpc('get_map_draft_file', {
    ...scopeParameters(selectedScope),
    p_draft_id: draftId,
    p_revision: revision ?? null,
    p_context_event_id: contextEventId ?? null,
  }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, selectedScope.userId, signal);
  if (error?.code === '42501') throw new Error('当前账号无权读取这份地图模板内容。');
  if (error) throw new Error('地图模板内容暂时无法读取，请重试。');
  const loaded = decodeCloudMapDraftRow(data, selectedScope, false);
  if (loaded.id !== draftId || (revision !== undefined && loaded.revision !== revision)) {
    throw new Error('云端地图内容与所选版本不符，请重新读取。');
  }
  return loaded;
}

export async function loadCloudMapDrafts(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<CloudMapDraft[]> {
  const selectedScope = { ...scope };
  validateCloudMapScope(selectedScope);
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const rows = await readCloudRows<CloudMapDraftRow>(async (from, to) => {
    await mapRequestBearer(client, selectedScope.userId, signal);
    const request = client.rpc('list_map_drafts', scopeParameters(selectedScope), { count: 'exact' }).setHeader('Authorization', bearer).order('saved_at', { ascending: false }).order('id')
      .range(from, Math.min(to, from + draftPageSize - 1));
    const response = await (signal ? request.abortSignal(signal) : request);
    await mapRequestBearer(client, selectedScope.userId, signal);
    return response;
  }, '暂时无法读取云端地图草稿，请重试。');
  const drafts = rows.map(row => decodeCloudMapDraftRow(row, selectedScope));
  if (new Set(drafts.map(draft => draft.id)).size !== drafts.length) throw new Error('云端地图草稿清单包含重复编号，请重新读取。');
  return drafts;
}

export async function loadCloudMapDraftVersions(client: SupabaseClient, scope: CloudMapScope, draftId: string, signal?: AbortSignal): Promise<CloudMapDraft[]> {
  const selectedScope = { ...scope };
  validateCloudMapScope(selectedScope);
  if (!uuid.test(draftId)) throw new Error('云端地图编号无效。');
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const rows = await readCloudRows<CloudMapDraftRow>(async (from, to) => {
    await mapRequestBearer(client, selectedScope.userId, signal);
    const request = client.rpc('list_map_draft_versions', { ...scopeParameters(selectedScope), p_draft_id: draftId }, { count: 'exact' }).setHeader('Authorization', bearer)
      .order('revision', { ascending: false }).range(from, Math.min(to, from + draftPageSize - 1));
    const response = await (signal ? request.abortSignal(signal) : request);
    await mapRequestBearer(client, selectedScope.userId, signal);
    return response;
  }, '暂时无法读取此地图的云端版本记录。');
  const versions = rows.map(row => decodeCloudMapDraftRow(row, selectedScope));
  if (versions.some(version => version.id !== draftId) || new Set(versions.map(version => version.revision)).size !== versions.length) throw new Error('云端地图的版本记录与所选草稿不符。');
  return versions;
}

export async function loadHallMapBackgrounds(client: SupabaseClient, scope: CloudMapScope, hallId: string, signal: AbortSignal): Promise<HallMapBackground[]> {
  const teamScope = { ...scope, eventId: null };
  validateCloudMapScope(teamScope);
  if (!uuid.test(hallId)) throw new Error('云端展厅编号无效。');
  const bearer = await mapRequestBearer(client, teamScope.userId, signal);
  const rows = await readCloudRows<HallMapBackgroundRow>(async (from, to) => {
    await mapRequestBearer(client, teamScope.userId, signal);
    const response = await client.rpc('list_hall_map_backgrounds', { p_team_id: teamScope.teamId, p_hall_id: hallId }, { count: 'exact' })
      .setHeader('Authorization', bearer).order('saved_at', { ascending: false }).order('image_hash').range(from, to).abortSignal(signal);
    await mapRequestBearer(client, teamScope.userId, signal);
    return response;
  }, '暂时无法读取此展厅的底图库。');
  const backgrounds = rows.map(row => {
    if (!row?.background || typeof row.image_hash !== 'string' || typeof row.image_path !== 'string') throw new Error('云端底图信息无效。');
    validateMapTemplateFile({ format: MAP_TEMPLATE_FILE_FORMAT, name: '底图', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [], background: row.background });
    return { background: row.background, imageHash: row.image_hash, imagePath: checkedImagePath(teamScope, row.image_hash, row.image_path) };
  });
  if (new Set(backgrounds.map(row => row.imageHash)).size !== backgrounds.length) throw new Error('底图库在读取过程中已更新，请重试。');
  if (!backgrounds.length) return [];
  const paths = backgrounds.map(row => row.imagePath);
  const urls = await signManagedMediaPaths(client, imageBucket, paths, 300, signal, bearer).catch(() => new Map<string, string>());
  await mapRequestBearer(client, teamScope.userId, signal);
  return backgrounds.map(row => ({ ...row, previewUrl: urls.get(row.imagePath) }));
}

export function validateHallBackgroundName(value: string): string {
  const name = value.trim();
  if (!name || [...name].length > 200 || /\p{Cc}/u.test(value)) {
    throw new Error('底图名称须为 1 至 200 字，不能包含控制字符。');
  }
  return name;
}

export async function renameHallMapBackground(client: SupabaseClient, scope: CloudMapScope,
  input: { hallId: string; imageHash: string; name: string; operationId: string }, signal: AbortSignal): Promise<string> {
  const { hallId, imageHash, operationId } = input;
  const name = validateHallBackgroundName(input.name);
  validateCloudMapScope(scope);
  if (scope.eventId || !uuid.test(hallId) || !sha256Hex.test(imageHash) || !uuid.test(operationId)) {
    throw new Error('请选择当前团队展厅的底图。');
  }
  const bearer = await mapRequestBearer(client, scope.userId, signal);
  const { data, error } = await client.rpc('rename_hall_map_background', {
    p_team_id: scope.teamId, p_hall_id: hallId, p_image_hash: imageHash, p_name: name, p_operation_id: operationId,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, scope.userId, signal);
  if (error?.code === '42501') throw new Error('当前账号无法重命名此展厅的底图。');
  if (error?.code === '23503') throw new Error('这张底图已不在当前展厅的底图库，请重新读取。');
  if (error) throw new Error('底图重命名尚未确认，可重试同一次操作。');
  if (data?.teamId !== scope.teamId.toLowerCase() || data.hallId !== hallId.toLowerCase() ||
    data.imageHash !== imageHash || data.name !== name) throw new Error('无法核对底图重命名结果，请重新读取。');
  return name;
}

export async function deleteHallMapBackground(client: SupabaseClient, scope: CloudMapScope,
  input: { hallId: string; imageHash: string; operationId: string }, signal: AbortSignal): Promise<void> {
  const selectedScope = { ...scope };
  const { hallId, imageHash, operationId } = input;
  validateCloudMapScope(selectedScope);
  if (selectedScope.eventId || !uuid.test(hallId) || !sha256Hex.test(imageHash) || !uuid.test(operationId)) {
    throw new Error('请选择当前团队展厅的底图。');
  }
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const { data, error } = await client.rpc('delete_hall_map_background', {
    p_team_id: selectedScope.teamId, p_hall_id: hallId, p_image_hash: imageHash, p_operation_id: operationId,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(client, selectedScope.userId, signal);
  if (error?.code === '42501') throw new Error('当前账号无法删除此展厅的底图。');
  if (error?.code === '23503') throw new Error('这张底图已不在当前展厅的底图库，请重新读取。');
  if (error) throw new Error('底图删除尚未确认，可重试同一次操作。');
  if (data?.teamId !== selectedScope.teamId.toLowerCase() || data.hallId !== hallId.toLowerCase() ||
    data.imageHash !== imageHash || data.removed !== true) throw new Error('无法核对底图删除结果，请重新读取。');
}

async function digest(input: BufferSource) {
  if (!globalThis.crypto?.subtle) throw new Error('云端保存需要通过 HTTPS 打开ソクバイ。');
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', input));
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function blobDigest(blob: Blob) {
  const known = digests.get(blob);
  if (known) return known;
  const hash = blob.arrayBuffer().then(bytes => digest(bytes)).then(hex);
  digests.set(blob, hash);
  void hash.catch(() => digests.delete(blob));
  return hash;
}

async function snapshotOperationId(value: unknown) {
  const bytes = await digest(new TextEncoder().encode(JSON.stringify(value)));
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const id = hex(bytes.subarray(0, 16));
  return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
}

function rememberUpload(client: SupabaseClient, path: string) {
  let paths = uploadedPaths.get(client);
  if (!paths) uploadedPaths.set(client, paths = new Set());
  if (paths.size >= 256) paths.delete(paths.values().next().value!);
  paths.add(path);
}

function checkImageDimensions(file: MapTemplateFile, image: TemplateImage) {
  const { background } = file;
  if (!background || background.width !== image.width || background.height !== image.height) {
    throw new Error('底图尺寸与地图草稿不符，请重新选择底图。');
  }
}

async function uploadDraftImage(client: SupabaseClient, scope: CloudMapScope, input: SaveInput, bearer: string, signal?: AbortSignal): Promise<{ hash: string | null; path: string | null }> {
  const { image, file, imageHash } = input;
  if (!image) {
    const path = imageHash ? input.imagePath ? checkedImagePath(scope, imageHash, input.imagePath) : imagePath(scope, imageHash) : null;
    if (!imageHash && input.imagePath) throw new Error('地图草稿缺少底图校验信息。');
    if (imageHash && !file.background) throw new Error('地图草稿缺少底图尺寸。');
    return { hash: imageHash ?? null, path };
  }
  checkImageDimensions(file, image);
  if (!imageTypes.has(image.blob.type) || image.blob.size < 1 || image.blob.size > MAP_IMAGE_MAX_BYTES) throw new Error('底图必须是 20 MiB 以内的 PNG、JPEG 或 WebP 图片。');
  const hash = await blobDigest(image.blob);
  await mapRequestBearer(client, scope.userId, signal);
  const path = imagePath(scope, hash);
  if (uploadedPaths.get(client)?.has(path)) return { hash, path };
  await uploadManagedMedia(client, imageBucket, path, image.blob, signal, { cacheControl: '0', headers: { Authorization: bearer } });
  await mapRequestBearer(client, scope.userId, signal);
  rememberUpload(client, path);
  return { hash, path };
}

/** Uploads a validated raster blob into the team (`template`) or activity (`eventId`) namespace of `stallrun-map-drafts`. */
export async function uploadMapDraftImageToScope(
  client: SupabaseClient,
  scope: CloudMapScope,
  blob: Blob,
  signal?: AbortSignal,
): Promise<{ imageHash: string; imagePath: string }> {
  const selectedScope = { ...scope };
  validateCloudMapScope(selectedScope);
  if (!imageTypes.has(blob.type) || blob.size < 1 || blob.size > MAP_IMAGE_MAX_BYTES) {
    throw new Error('底图必须是 20 MiB 以内的 PNG、JPEG 或 WebP 图片。');
  }
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const hash = await blobDigest(blob);
  await mapRequestBearer(client, selectedScope.userId, signal);
  const path = imagePath(selectedScope, hash);
  if (!uploadedPaths.get(client)?.has(path)) {
    await uploadManagedMedia(client, imageBucket, path, blob, signal, { cacheControl: '0', headers: { Authorization: bearer } });
    await mapRequestBearer(client, selectedScope.userId, signal);
    rememberUpload(client, path);
  }
  return { imageHash: hash, imagePath: path };
}

export type MapBackgroundSourceRef = {
  bucket?: string;
  path?: string;
  imageHash?: string;
  blob?: Blob;
};

/**
 * Ensures a map background exists inside the target `stallrun-map-drafts` scope.
 * Reuses an already team-scoped path without re-uploading when saving to the team library.
 */
export async function ensureMapBackgroundInDraftScope(
  client: SupabaseClient,
  scope: CloudMapScope,
  source: MapBackgroundSourceRef,
  signal?: AbortSignal,
): Promise<{ imageHash: string; imagePath: string } | undefined> {
  const selectedScope = { ...scope };
  validateCloudMapScope(selectedScope);
  const sourceBucket = source.bucket ?? imageBucket;
  const sourcePath = source.path;
  const expectedHash = source.imageHash;
  if (!source.blob && !sourcePath) {
    if (expectedHash) {
      const candidatePath = imagePath(selectedScope, expectedHash);
      return { imageHash: expectedHash, imagePath: candidatePath };
    }
    return undefined;
  }
  if (!selectedScope.eventId && sourceBucket === imageBucket && expectedHash && isTeamTemplateImagePath(selectedScope.teamId, expectedHash, sourcePath)) {
    return { imageHash: expectedHash, imagePath: sourcePath! };
  }
  if (selectedScope.eventId && sourceBucket === imageBucket && expectedHash && sourcePath) {
    try {
      const valid = checkedImagePath(selectedScope, expectedHash, sourcePath);
      return { imageHash: expectedHash, imagePath: valid };
    } catch { /* Fall through to download and copy into target scope. */ }
  }
  let blob = source.blob;
  if (!blob) {
    if (!sourcePath) return undefined;
    const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
    blob = await downloadManagedMediaBlob(client, sourceBucket, sourcePath, signal, bearer).catch(cause => {
      signal?.throwIfAborted();
      throw new Error('活动底图暂时无法读取，请重试。', { cause });
    });
    await mapRequestBearer(client, selectedScope.userId, signal);
  }
  if (blob.size < 1 || blob.size > MAP_IMAGE_MAX_BYTES) {
    throw new Error('底图大小超出 20 MiB 限制或文件为空。');
  }
  if (expectedHash && await blobDigest(blob) !== expectedHash) {
    throw new Error('活动底图内容校验失败，请重新打开地图核对底图。');
  }
  return uploadMapDraftImageToScope(client, selectedScope, blob, signal);
}

export async function loadCloudMapDraftImage(client: SupabaseClient, scope: CloudMapScope, draft: Pick<CloudMapDraft, 'file' | 'imageHash' | 'image' | 'imagePath'>, signal?: AbortSignal): Promise<TemplateImage | undefined> {
  const selectedScope = { ...scope };
  validateCloudMapScope(selectedScope);
  const file = JSON.parse(serializeMapTemplateFile(draft.file)) as MapTemplateFile;
  const imageHash = draft.imageHash;
  const storedPath = draft.imagePath;
  const knownImage = draft.image && { ...draft.image };
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  if (knownImage) return knownImage;
  if (!imageHash) return;
  if (!file.background) throw new Error('云端地图草稿缺少底图尺寸。');
  const path = storedPath ? checkedImagePath(selectedScope, imageHash, storedPath) : imagePath(selectedScope, imageHash);
  const cacheScope = { client, userId: selectedScope.userId, teamId: selectedScope.teamId, eventId: selectedScope.eventId ?? 'template' };
  const integrityError = new Error('云端底图内容校验失败，请从原浏览器重新上传原图。');
  const download = async (active: AbortSignal) => {
    const bytes = await downloadManagedMediaBlob(client, imageBucket, path, active, bearer);
    // Verify integrity BEFORE retention so corrupt downloads never poison the byte cache.
    if (bytes.size < 1 || bytes.size > MAP_IMAGE_MAX_BYTES || await blobDigest(bytes) !== imageHash) {
      throw integrityError;
    }
    return bytes;
  };
  const data = await readFieldAttachmentBytes(
    cacheScope,
    imageBucket,
    path,
    download,
    async bytes => bytes.size > 0 && bytes.size <= MAP_IMAGE_MAX_BYTES && await blobDigest(bytes) === imageHash,
    signal,
  ).catch(async cause => {
    signal?.throwIfAborted();
    await mapRequestBearer(client, selectedScope.userId, signal);
    if (cause === integrityError) throw cause;
    if (cause instanceof Error && cause.message.includes('账号')) throw cause;
    throw new Error('云端底图暂时无法读取，请重试。', { cause });
  });
  await mapRequestBearer(client, selectedScope.userId, signal);
  if (data.size < 1 || data.size > MAP_IMAGE_MAX_BYTES || await blobDigest(data) !== imageHash) {
    await fieldImageBytes(client).clear(cacheScope, fieldMediaPathKey(imageBucket, path));
    throw integrityError;
  }
  await mapRequestBearer(client, selectedScope.userId, signal);
  // Cloud-stored rasters already passed SHA-256 verification; validate header dimensions without allocating an uncompressed RGBA ImageBitmap.
  let image: TemplateImage;
  try {
    image = await inspectCloudRaster(data, file.background.name);
    await mapRequestBearer(client, selectedScope.userId, signal);
    checkImageDimensions(file, image);
  } catch (cause) {
    await fieldImageBytes(client).clear(cacheScope, fieldMediaPathKey(imageBucket, path));
    throw cause;
  }
  digests.set(image.blob, Promise.resolve(imageHash));
  rememberUpload(client, path);
  return image;
}

type DraftRpcError = { code?: string; message?: string; details?: string | null; hint?: string | null };

function isDraftLocationForeignKeyError(error: DraftRpcError | null): boolean {
  if (error?.code !== '23503') return false;
  const text = `${error.message ?? ''} ${error.details ?? ''}`;
  return /(?:venue|hall)/i.test(text);
}

function checkDraftError(error: DraftRpcError | null, fallback: string) {
  if (!error) return;
  if (isConflictCode(error.code)) throw new CloudMapDraftConflict();
  if (error.code === '42501') throw new Error('当前账号无权操作此团队或活动的地图草稿。');
  if (error.code === '57014') throw new CloudMapDraftTimeoutError();
  if (error.code === '23503') {
    if (isDraftLocationForeignKeyError(error)) throw new CloudMapDraftLocationError();
    throw new Error('云端底图不可用，请重新选择原图后保存。');
  }
  if (error.code === '22023') throw new Error('地图草稿不符合保存要求，请核对名称、会场、底图和摊位。');
  throw new Error(fallback);
}

export async function saveCloudMapDraft(client: SupabaseClient, scope: CloudMapScope, input: SaveInput, signal?: AbortSignal): Promise<CloudMapDraft> {
  signal?.throwIfAborted();
  const selectedScope = { ...scope };
  validateCloudMapScope(selectedScope);
  if (!uuid.test(input.id) || !Number.isSafeInteger(input.revision) || input.revision < 0) throw new Error('云端地图的编号或版本无效。');
  const file = JSON.parse(serializeMapTemplateFile(input.file)) as MapTemplateFile;
  const location = decodeLocation(input.location ?? null) ?? null;
  const snapshot: SaveInput = { id: input.id, revision: input.revision, file, location: location ?? undefined,
    image: input.image && { ...input.image }, imageHash: input.imageHash, imagePath: input.imagePath, operationId: input.operationId };
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const { hash, path } = await uploadDraftImage(client, selectedScope, snapshot, bearer, signal);
  await mapRequestBearer(client, selectedScope.userId, signal);
  const operation = snapshot.operationId ?? await snapshotOperationId([selectedScope.userId, selectedScope.teamId, selectedScope.eventId ?? null, snapshot.id, snapshot.revision, file, location, hash, path]);
  await mapRequestBearer(client, selectedScope.userId, signal);
  const request = client.rpc('save_map_draft', { ...scopeParameters(selectedScope), p_draft_id: snapshot.id, p_expected_revision: snapshot.revision,
    p_file: file, p_location: location, p_image_hash: hash, p_image_path: path, p_operation_id: operation }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, selectedScope.userId, signal);
  if (error?.code === '23503' && !isDraftLocationForeignKeyError(error) && path) uploadedPaths.get(client)?.delete(path);
  checkDraftError(error, '云端保存结果尚未确认，请保留当前编辑并重试保存。');
  const saved = decodeCloudMapDraftRow(data, selectedScope);
  if (saved.id !== snapshot.id || saved.revision !== snapshot.revision + 1 || saved.savedBy !== selectedScope.userId ||
    (saved.imageHash ?? null) !== hash || (saved.imagePath ?? null) !== path) throw new Error('云端保存返回的版本信息无法核对，请重新读取草稿。');
  return { ...saved, image: snapshot.image };
}

function conflictKey(scope: CloudMapScope, id: string, revision: number) {
  return JSON.stringify([scope.localScope, scope.userId, scope.teamId, scope.eventId ?? null, id, revision]);
}

export function draftConflictGuard() {
  const blocked = new Set<string>();
  return {
    has: (scope: CloudMapScope, id: string, revision: number) => blocked.has(conflictKey(scope, id, revision)),
    block: (scope: CloudMapScope, id: string, revision: number) => blocked.add(conflictKey(scope, id, revision)),
  };
}

// A legacy migration always writes expected revision zero. Once that ID conflicts,
// editing or reloading the local file cannot make the create operation valid again.
const migrationConflicts = draftConflictGuard();
const migrating = new Set<string>();
function migrationMarker(scope: CloudMapScope, id: string) {
  return 'stallrun.map-migration-conflict:' + conflictKey(scope, id, 0);
}
export function migrationWasRejected(scope: CloudMapScope, id: string) {
  if (migrationConflicts.has(scope, id, 0)) return true;
  try { return globalThis.localStorage?.getItem(migrationMarker(scope, id)) === '1'; }
  catch { return false; }
}

export async function migrateLocalMapDrafts(client: SupabaseClient, scope: CloudMapScope, localDrafts: readonly MapDraft[], cloudDrafts: readonly CloudMapDraft[], signal?: AbortSignal) {
  const drafts = new Map(cloudDrafts.map(draft => [draft.id, draft]));
  const failedIds: string[] = [];
  for (const draft of localDrafts) {
    signal?.throwIfAborted();
    if (draft.scope !== scope.localScope || drafts.has(draft.id)) continue;
    const key = migrationMarker(scope, draft.id);
    if (migrating.has(key) || migrationWasRejected(scope, draft.id)) {
      failedIds.push(draft.id);
      continue;
    }
    migrating.add(key);
    try {
      const saved = await saveCloudMapDraft(client, scope, { ...draft, revision: 0 }, signal);
      drafts.set(saved.id, saved);
    } catch (cause) {
      if (cause instanceof CloudMapDraftConflict) {
        migrationConflicts.block(scope, draft.id, 0);
        try { globalThis.localStorage?.setItem(key, '1'); } catch { /* The in-memory guard remains active. */ }
      }
      signal?.throwIfAborted();
      failedIds.push(draft.id);
    } finally {
      migrating.delete(key);
    }
  }
  return { drafts: [...drafts.values()].sort((a, b) => (Date.parse(b.savedAt ?? '') || 0) - (Date.parse(a.savedAt ?? '') || 0) || a.id.localeCompare(b.id)), failedIds };
}
