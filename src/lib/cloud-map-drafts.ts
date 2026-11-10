import type { SupabaseClient } from '@supabase/supabase-js';
import { serializeMapTemplateFile, validateMapTemplateFile, type MapTemplateFile } from '../domain/map-template-file.ts';
import { readCloudRows } from './cloud-rows.ts';
import type { MapDraft, MapDraftVersion } from './map-drafts.ts';
import { readTemplateImage, type TemplateImage } from './map-template-package.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type CloudMapScope = { userId: string; teamId: string; eventId?: string | null; localScope: string };
export type CloudMapDraft = MapDraftVersion & { imageHash?: string };
type SaveInput = Pick<MapDraft, 'id' | 'revision' | 'file' | 'location' | 'image'> & { imageHash?: string; operationId?: string };
type DraftRow = { id: string; revision: number; file: unknown; location: unknown; image_hash: string | null; saved_at: string };

const imageBucket = 'stallrun-map-drafts';
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const maxImageBytes = 8 * 1024 * 1024;
const draftPageSize = 25;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha256Hex = /^[0-9a-f]{64}$/;
const digests = new WeakMap<Blob, Promise<string>>();
const uploadedPaths = new WeakMap<SupabaseClient, Set<string>>();

export class CloudMapDraftConflict extends Error {
  constructor() { super('这份地图已在另一页面或设备更新。请先导出当前修改，再重新打开云端草稿。'); }
}

function scopeParameters({ teamId, eventId }: CloudMapScope) {
  return { p_team_id: teamId, p_event_id: eventId ?? null };
}

function imagePath(scope: CloudMapScope, hash: string) {
  if (!uuid.test(scope.userId) || !uuid.test(scope.teamId) || (scope.eventId && !uuid.test(scope.eventId)) || !sha256Hex.test(hash)) {
    throw new Error('云端底图地址无效。');
  }
  return `${scope.userId.toLowerCase()}/${scope.teamId.toLowerCase()}/${scope.eventId?.toLowerCase() ?? 'template'}/${hash}`;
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

function mapDraft(row: DraftRow, scope: CloudMapScope): CloudMapDraft {
  if (!row || typeof row.id !== 'string' || !uuid.test(row.id) || !Number.isSafeInteger(row.revision) || row.revision < 1 ||
      typeof row.saved_at !== 'string' || !Number.isFinite(Date.parse(row.saved_at))) throw new Error('云端地图草稿的版本信息无效。');
  const { file, image_hash } = row;
  validateMapTemplateFile(file);
  if (image_hash !== null && (typeof image_hash !== 'string' || !sha256Hex.test(image_hash) || !file.background)) {
    throw new Error('云端地图草稿的底图信息无效。');
  }
  return { scope: scope.localScope, id: row.id, revision: row.revision, file, location: decodeLocation(row.location), imageHash: image_hash ?? undefined, savedAt: row.saved_at };
}

export async function loadCloudMapDrafts(client: SupabaseClient, scope: CloudMapScope, signal?: AbortSignal): Promise<CloudMapDraft[]> {
  const selectedScope = { ...scope };
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const rows = await readCloudRows<DraftRow>(async (from, to) => {
    await mapRequestBearer(client, selectedScope.userId, signal);
    const request = client.rpc('list_map_drafts', scopeParameters(selectedScope), { count: 'exact' }).setHeader('Authorization', bearer).order('saved_at', { ascending: false }).order('id')
      .range(from, Math.min(to, from + draftPageSize - 1));
    const response = await (signal ? request.abortSignal(signal) : request);
    await mapRequestBearer(client, selectedScope.userId, signal);
    return response;
  }, '暂时无法读取云端地图草稿，请重试。');
  return rows.map(row => mapDraft(row, selectedScope));
}

export async function loadCloudMapDraftVersions(client: SupabaseClient, scope: CloudMapScope, draftId: string, signal?: AbortSignal): Promise<CloudMapDraft[]> {
  const selectedScope = { ...scope };
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const rows = await readCloudRows<DraftRow>(async (from, to) => {
    await mapRequestBearer(client, selectedScope.userId, signal);
    const request = client.rpc('list_map_draft_versions', { ...scopeParameters(selectedScope), p_draft_id: draftId }, { count: 'exact' }).setHeader('Authorization', bearer)
      .order('revision', { ascending: false }).range(from, Math.min(to, from + draftPageSize - 1));
    const response = await (signal ? request.abortSignal(signal) : request);
    await mapRequestBearer(client, selectedScope.userId, signal);
    return response;
  }, '暂时无法读取此地图的云端版本记录。');
  return rows.map(row => mapDraft(row, selectedScope));
}

async function digest(input: BufferSource) {
  if (!globalThis.crypto?.subtle) throw new Error('云端保存需要通过 HTTPS 打开 StallRun。');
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

async function uploadDraftImage(client: SupabaseClient, scope: CloudMapScope, input: SaveInput, bearer: string, signal?: AbortSignal): Promise<string | null> {
  const { image, file, imageHash } = input;
  if (!image) {
    if (imageHash) imagePath(scope, imageHash);
    if (imageHash && !file.background) throw new Error('地图草稿缺少底图尺寸。');
    return imageHash ?? null;
  }
  checkImageDimensions(file, image);
  if (!imageTypes.has(image.blob.type) || image.blob.size < 1 || image.blob.size > maxImageBytes) throw new Error('底图必须是 8 MiB 以内的 PNG、JPEG 或 WebP 图片。');
  const hash = await blobDigest(image.blob);
  await mapRequestBearer(client, scope.userId, signal);
  const path = imagePath(scope, hash);
  if (uploadedPaths.get(client)?.has(path)) return hash;
  const result = await client.storage.from(imageBucket).setHeader('Authorization', bearer)
    .upload(path, image.blob, { upsert: false, contentType: image.blob.type, cacheControl: '0' });
  await mapRequestBearer(client, scope.userId, signal);
  const { error } = result;
  const code = error && 'code' in error ? error.code : undefined;
  const duplicate = code === 'Duplicate' || code === 'ResourceAlreadyExists' ||
    (error && (error.status === 409 || error.statusCode === '409')) ||
    (error && (error.status === 400 || error.statusCode === '400') && /^(?:asset|resource|the resource) already exists\.?$/i.test(error.message));
  if (error && !duplicate) throw new Error('底图暂时无法上传到云端。请检查网络后重试。');
  rememberUpload(client, path);
  return hash;
}

export async function loadCloudMapDraftImage(client: SupabaseClient, scope: CloudMapScope, draft: Pick<CloudMapDraft, 'file' | 'imageHash' | 'image'>, signal?: AbortSignal): Promise<TemplateImage | undefined> {
  const selectedScope = { ...scope };
  const file = JSON.parse(serializeMapTemplateFile(draft.file)) as MapTemplateFile;
  const imageHash = draft.imageHash;
  const knownImage = draft.image && { ...draft.image };
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  if (knownImage) return knownImage;
  if (!imageHash) return;
  if (!file.background) throw new Error('云端地图草稿缺少底图尺寸。');
  const path = imagePath(selectedScope, imageHash);
  const { data, error } = await client.storage.from(imageBucket).setHeader('Authorization', bearer).download(path, {}, { signal, cache: 'no-store' });
  await mapRequestBearer(client, selectedScope.userId, signal);
  if (error || !data) throw new Error('云端底图暂时无法读取，请重试。');
  if (data.size < 1 || data.size > maxImageBytes || await blobDigest(data) !== imageHash) throw new Error('云端底图内容校验失败，请从原浏览器重新上传原图。');
  await mapRequestBearer(client, selectedScope.userId, signal);
  const image = await readTemplateImage(new File([data], file.background.name, { type: data.type }));
  await mapRequestBearer(client, selectedScope.userId, signal);
  checkImageDimensions(file, image);
  digests.set(image.blob, Promise.resolve(imageHash));
  rememberUpload(client, path);
  return image;
}

function checkDraftError(error: { code?: string } | null, fallback: string) {
  if (!error) return;
  if (error.code === '40001') throw new CloudMapDraftConflict();
  if (error.code === '42501') throw new Error('当前账号无权操作此团队或活动的地图草稿。');
  if (error.code === '23503') throw new Error('云端底图不可用，请重新选择原图后保存。');
  if (error.code === '22023') throw new Error('地图草稿不符合保存要求，请核对名称、会场、底图和摊位。');
  throw new Error(fallback);
}

export async function saveCloudMapDraft(client: SupabaseClient, scope: CloudMapScope, input: SaveInput, signal?: AbortSignal): Promise<CloudMapDraft> {
  signal?.throwIfAborted();
  const selectedScope = { ...scope };
  const file = JSON.parse(serializeMapTemplateFile(input.file)) as MapTemplateFile;
  const location = decodeLocation(input.location ?? null) ?? null;
  const snapshot: SaveInput = { id: input.id, revision: input.revision, file, location: location ?? undefined,
    image: input.image && { ...input.image }, imageHash: input.imageHash, operationId: input.operationId };
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const hash = await uploadDraftImage(client, selectedScope, snapshot, bearer, signal);
  await mapRequestBearer(client, selectedScope.userId, signal);
  const operation = snapshot.operationId ?? await snapshotOperationId([selectedScope.userId, selectedScope.teamId, selectedScope.eventId ?? null, snapshot.id, snapshot.revision, file, location, hash]);
  await mapRequestBearer(client, selectedScope.userId, signal);
  const request = client.rpc('save_map_draft', { ...scopeParameters(selectedScope), p_draft_id: snapshot.id, p_expected_revision: snapshot.revision,
    p_file: file, p_location: location, p_image_hash: hash, p_operation_id: operation }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, selectedScope.userId, signal);
  if (error?.code === '23503' && hash) uploadedPaths.get(client)?.delete(imagePath(selectedScope, hash));
  checkDraftError(error, '云端保存结果尚未确认，请保留当前编辑并重试保存。');
  const saved = mapDraft(data, selectedScope);
  if (saved.id !== snapshot.id || saved.revision !== snapshot.revision + 1 || (saved.imageHash ?? null) !== hash) throw new Error('云端保存返回的版本信息无法核对，请重新读取草稿。');
  return { ...saved, image: snapshot.image };
}

export async function reserveCloudMapPublication(client: SupabaseClient, scope: CloudMapScope, id: string, revision: number, signal?: AbortSignal): Promise<string> {
  const selectedScope = { ...scope };
  const bearer = await mapRequestBearer(client, selectedScope.userId, signal);
  const request = client.rpc('reserve_map_draft_publication', { ...scopeParameters(selectedScope), p_draft_id: id, p_expected_revision: revision }).setHeader('Authorization', bearer);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  await mapRequestBearer(client, selectedScope.userId, signal);
  checkDraftError(error, '暂时无法核对云端草稿的发布版本，请重试。');
  if (typeof data !== 'string' || !uuid.test(data)) throw new Error('云端地图发布编号无效，请重试。');
  return data;
}

export async function migrateLocalMapDrafts(client: SupabaseClient, scope: CloudMapScope, localDrafts: readonly MapDraft[], cloudDrafts: readonly CloudMapDraft[], signal?: AbortSignal) {
  const drafts = new Map(cloudDrafts.map(draft => [draft.id, draft]));
  const failedIds: string[] = [];
  for (const draft of localDrafts) {
    signal?.throwIfAborted();
    if (draft.scope !== scope.localScope || drafts.has(draft.id)) continue;
    try {
      const saved = await saveCloudMapDraft(client, scope, { ...draft, revision: 0 }, signal);
      drafts.set(saved.id, saved);
    } catch {
      signal?.throwIfAborted();
      failedIds.push(draft.id);
    }
  }
  return { drafts: [...drafts.values()].sort((a, b) => (Date.parse(b.savedAt ?? '') || 0) - (Date.parse(a.savedAt ?? '') || 0) || a.id.localeCompare(b.id)), failedIds };
}
