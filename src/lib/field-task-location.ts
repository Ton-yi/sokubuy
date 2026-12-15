import { isConflictCode } from './conflict-code.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { FieldDemandImage } from './cloud-demand.ts';
import { signFieldMediaPaths } from './field-media-cache.ts';
import { precompressUploadImage, prepareUploadImage, validateUploadImageInput } from './upload-image.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { STORAGE_UPLOAD_TIMEOUT_MS, uploadStorageBinary } from './storage-upload.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { uploadManagedMediaBatch, type MediaUpload } from './media-storage.ts';

export type LocationTask = { taskId: string; version: string };
export type FieldTaskLocationScope = { client: SupabaseClient; teamId: string; eventId: string; userId: string };
/** How a `remove` command disposes of purchases already recorded on the deleted tasks. */
export type PurchaseDeletionHandling = 'void' | 'to_unallocated';
export type FieldTaskLocationCommand = {
  type: 'relocate' | 'remove' | 'images';
  items: LocationTask[];
  targetDay?: string | null;
  boothCode?: string;
  productImages?: string[];
  /** `remove` only: the caller confirmed deleting tasks that already have purchase records. */
  allowTransacted?: boolean;
  /** `remove` only: void the purchases or move them to the booth's unallocated goods. */
  purchaseHandling?: PurchaseDeletionHandling;
};
export type ManagedTaskEditCommand = {
  type: 'edit';
  items: [LocationTask];
  targetDay?: string | null;
  boothCode?: string;
  targetBoothId?: string;
  targetJoinedBoothId?: string;
  boothName?: string;
  expectedBoothName?: string | null;
  boothInfoUrl?: string | null;
  product?: {
    itemName?: string;
    quantityRequested?: number;
    referenceUnitPriceMinor?: number | null;
    maxUnitPriceMinor?: number | null;
  };
  productImages?: string[];
};

export class MissingTaskImageError extends Error {}
export class ManagedTaskEditConflictError extends Error {}

export { STORAGE_UPLOAD_TIMEOUT_MS };
export { mapWithConcurrency, UPLOAD_IMAGE_CONCURRENCY } from './upload-concurrency.ts';
export type DemandImageProfile = 'default' | 'catalog';

const bucket = 'stallrun-demand-images';
const extensions = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/heic', 'heic'], ['image/heif', 'heif'],
]);

export function checkDemandImageInput(file: File) {
  validateUploadImageInput(file);
}

export function demandImagePath(scope: FieldTaskLocationScope, taskId: string, file: File, uploadId: string) {
  const extension = extensions.get(file.type);
  if (!extension || file.size < 1 || file.size > 10 * 1024 * 1024) {
    throw new Error('请选择 10 MB 以内的 JPEG、PNG、WebP 或 HEIC 图片。');
  }
  return [scope.teamId, scope.eventId, taskId, `${scope.userId}-${uploadId}.${extension}`].join('/');
}

export function catalogDemandImageOptions(hd = true): { profile: DemandImageProfile; hd: boolean } {
  return { profile: hd ? 'catalog' : 'default', hd };
}

export async function prepareDemandImage(
  file: File,
  signal?: AbortSignal,
  options?: { profile?: DemandImageProfile; hd?: boolean },
): Promise<File> {
  return prepareUploadImage(file, {
    maxBytes: 10 * 1024 * 1024, allowHeic: true, preserveType: false,
    hd: options?.profile === 'catalog' ? true : Boolean(options?.hd),
    profile: options?.profile === 'catalog' ? 'catalog-hd' : 'product',
  }, signal);
}

export function precompressDemandImage(
  file: File,
  options?: { profile?: DemandImageProfile; hd?: boolean },
): Promise<File | null> {
  return precompressUploadImage(file, {
    maxBytes: 10 * 1024 * 1024, allowHeic: true, preserveType: false,
    hd: options?.profile === 'catalog' ? true : Boolean(options?.hd),
    profile: options?.profile === 'catalog' ? 'catalog-hd' : 'product',
  }).then(prepared => prepared?.file ?? null);
}

export function createDemandImagePreparer() {
  const caches = new Map<string, WeakMap<File, Promise<File>>>();
  return function getPrepared(file: File, signal: AbortSignal, profile: DemandImageProfile = 'default', options?: { hd?: boolean }) {
    signal.throwIfAborted();
    const effectiveHd = profile !== 'catalog' && Boolean(options?.hd);
    const key = profile + (effectiveHd ? '-hd' : '');
    let cache = caches.get(key);
    if (!cache) {
      cache = new WeakMap<File, Promise<File>>();
      caches.set(key, cache);
    }
    const cached = cache.get(file);
    if (cached) return cached;
    // Cold files (paste, imports, or a changed HD option) use the same two slots as picked files.
    void precompressDemandImage(file, { profile, hd: options?.hd });
    const promise = prepareDemandImage(file, signal, { profile, hd: options?.hd }).catch(error => {
      cache.delete(file);
      throw error;
    });
    cache.set(file, promise);
    return promise;
  };
}

/** Pin all uploads to one session. The fresh bearer after the batch can also authorize the save RPC. */
export async function uploadPreparedDemandImages(
  scope: FieldTaskLocationScope, uploads: readonly MediaUpload[], signal: AbortSignal,
  onUploaded?: (path: string) => void,
) {
  signal.throwIfAborted();
  if (!uploads.length) return;
  const currentBearer = () => withFieldRequestDeadline(signal, active => mapRequestBearer(scope.client, scope.userId, active));
  const bearer = await currentBearer();
  try {
    await uploadManagedMediaBatch(scope.client, bucket, uploads, signal, bearer, onUploaded);
  } catch (cause) {
    signal.throwIfAborted();
    await currentBearer();
    throw new Error('图片上传未确认。可重试同一次操作。', { cause });
  }
  return currentBearer();
}

export async function uploadPreparedDemandImage(
  scope: FieldTaskLocationScope,
  path: string,
  prepared: File,
  signal: AbortSignal,
  timeoutMs = STORAGE_UPLOAD_TIMEOUT_MS,
) {
  const bearer = await withFieldRequestDeadline(signal, active => mapRequestBearer(scope.client, scope.userId, active));
  try {
    await uploadStorageBinary(scope.client, bucket, path, prepared, signal, {
      contentType: prepared.type, upsert: false, headers: { Authorization: bearer }, timeoutMs,
    });
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error('图片上传未确认。可重试同一次操作。', { cause });
  }
  await withFieldRequestDeadline(signal, active => mapRequestBearer(scope.client, scope.userId, active));
}

export async function uploadDemandImage(scope: FieldTaskLocationScope, path: string, file: File, signal: AbortSignal) {
  // This legacy entry point receives an already allocated Storage path.
  const prepared = await prepareUploadImage(file, { profile: 'product', maxBytes: 10 * 1024 * 1024, allowHeic: true, preserveType: true }, signal);
  await uploadPreparedDemandImage(scope, path, prepared, signal);
}

export async function signDemandImages(scope: FieldTaskLocationScope, images: readonly FieldDemandImage[], signal: AbortSignal) {
  const paths = [...new Set(images.flatMap(image => image.path ? [image.path] : []))];
  if (!paths.length) return [...images];
  const urls = await signFieldMediaPaths(scope, bucket, paths, signal);
  return images.flatMap(image => {
    const url = image.path ? urls.get(image.path) : image.url;
    return url ? [{ ...image, url }] : [];
  });
}

export async function saveTaskLocation(scope: FieldTaskLocationScope, command: FieldTaskLocationCommand | ManagedTaskEditCommand, operationId: string, signal: AbortSignal) {
  const bearer = await mapRequestBearer(scope.client, scope.userId, signal);
  const { data, error } = await scope.client.rpc('field_task_location_command', {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_operation_id: operationId, p_command: command,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(scope.client, scope.userId, signal);
  if (command.type === 'edit') {
    if (isConflictCode(error?.code)) throw new ManagedTaskEditConflictError(error.message === 'The booth circle name changed. Refresh before saving.'
      ? '目标摊位的社团名刚刚有更新，请核对后再保存。' : '任务或目标摊位刚刚有更新，请核对后再保存。');
    if (error?.code === '23514') throw new Error('商品资料或摊位受购买或结算状态保护。');
    if (error?.code === '23503' || (error?.code === '42501' && error.message === 'The product image is unavailable.')) {
      throw new MissingTaskImageError('部分图片尚未保存，请重试。');
    }
    if (error && ['22023', '22P02'].includes(error.code)) throw new Error('请核对商品资料、摊位和图片。');
    if (!error && (typeof data?.revision !== 'string' || data.updatedCount !== 1)) {
      throw new Error('任务编辑尚未确认。可重试同一次操作。');
    }
  }
  if (error?.code === '42501') throw new Error('当前账号无法编辑这项任务所属的活动日。');
  if (isConflictCode(error?.code)) throw new Error('任务刚刚有更新。请关闭编辑，重新打开后核对。');
  if (error?.code === '23514') {
    if (command.type === 'remove') {
      throw new Error(command.allowTransacted
        ? '摊位或目标日期受结算保护，无法删除。请到「对照」核对。'
        : '部分任务已有购买记录或受结算保护。请重新确认删除方式或到「对照」核对。');
    }
    throw new Error('摊位或目标日期受结算保护。请到「对照」核对。');
  }
  if (error?.code === '23P01') throw new Error('目标摊位的合摊与独立半摊任务冲突。请选择其他摊位或核对已有任务。');
  if (error?.code === '22023' && error.message === 'The destination map does not contain both booth halves.') {
    throw new Error('目标地图找不到同一双格的两个半摊，任务保留在原位置。请重新选择摊位。');
  }
  if (error && ['22023', '22P02'].includes(error.code)) throw new Error('请核对摊位号、日期和图片。');
  if (error) throw new Error('任务编辑尚未确认。可重试同一次操作。');
  return typeof data?.revision === 'string' ? data.revision : undefined;
}
