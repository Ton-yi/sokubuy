import type { SupabaseClient } from '@supabase/supabase-js';
import { prepareUploadImage } from './upload-image.ts';
import { withFieldRequestDeadline } from './field-operations.ts';
import { signFieldMediaPaths } from './field-media-cache.ts';
import type { FieldImageResource } from './field-image-bytes.ts';
import { mapRequestBearer } from './map-request-auth.ts';
import { uploadStorageBinary } from './storage-upload.ts';

type PhotoScope = { teamId: string; eventId: string; taskId: string; userId: string };
export type FieldPhoto = { id: string; url: string; resource?: FieldImageResource };
const bucket = 'stallrun-field-photos';
const folder = (scope: PhotoScope) => [scope.teamId, scope.eventId, scope.taskId].join('/');
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

export async function saveFieldPhoto(client: SupabaseClient, scope: PhotoScope, file: File, id: string, signal = new AbortController().signal) {
  if (file.type && !imageTypes.has(file.type)) {
    throw new Error('请选择 10 MB 以内的 JPEG、PNG、WebP 或 HEIC 照片。');
  }
  const prepared = await prepareUploadImage(file, { maxBytes: 10 * 1024 * 1024, allowHeic: true }, signal);
  if (!imageTypes.has(prepared.type)) throw new Error('请选择 JPEG、PNG、WebP 或 HEIC 照片。');
  const bearer = await withFieldRequestDeadline(signal, active => mapRequestBearer(client, scope.userId, active));
  const path = folder(scope) + '/' + scope.userId + '-' + id;
  try {
    await uploadStorageBinary(client, bucket, path, prepared, signal, { headers: { Authorization: bearer } });
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error('照片上传未确认。请重试这张照片。', { cause });
  }
  await withFieldRequestDeadline(signal, active => mapRequestBearer(client, scope.userId, active));
}

export async function loadFieldPhotos(client: SupabaseClient, scope: PhotoScope, signal?: AbortSignal): Promise<FieldPhoto[]> {
  const bearer = await mapRequestBearer(client, scope.userId, signal);
  const storage = client.storage.from(bucket).setHeader('Authorization', bearer);
  const { data, error } = await storage.list(folder(scope), { limit: 100, sortBy: { column: 'created_at', order: 'desc' } });
  if (error) throw new Error('暂时无法读取实拍图。');
  if (!data?.length) return [];
  const owner = { client, ...scope };
  const paths = data.filter(row => row.id).map(row => folder(scope) + '/' + row.name);
  const urls = await signFieldMediaPaths(owner, bucket, paths, signal);
  return [...urls].map(([path, url]) => ({ id: path, url, resource: { scope: owner, bucket, path } }));
}

export type CameraFileInput = Pick<HTMLInputElement, 'click'> & { showPicker?: () => void };

function isNotAllowedError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'NotAllowedError';
}

export function triggerCameraInput(
  input: CameraFileInput | null | undefined,
  options: { directSwipe?: boolean; userActivation?: { isActive: boolean } | null } = {},
): boolean {
  if (!input) return false;
  if (!options.directSwipe) {
    input.click();
    return true;
  }
  if (typeof input.showPicker === 'function') {
    try {
      input.showPicker();
      return true;
    } catch (error) {
      if (isNotAllowedError(error)) return false;
      if (options.userActivation && !options.userActivation.isActive) return false;
      input.click();
      return true;
    }
  }
  if (options.userActivation && !options.userActivation.isActive) return false;
  input.click();
  return true;
}
