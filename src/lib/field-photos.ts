import type { SupabaseClient } from '@supabase/supabase-js';
import { prepareUploadImage } from './upload-image.ts';
import { mapRequestBearer } from './map-request-auth.ts';

type PhotoScope = { teamId: string; eventId: string; taskId: string; userId: string };
export type FieldPhoto = { id: string; url: string };
const bucket = 'stallrun-field-photos';
const folder = (scope: PhotoScope) => [scope.teamId, scope.eventId, scope.taskId].join('/');
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']);

export async function saveFieldPhoto(client: SupabaseClient, scope: PhotoScope, file: File, id: string, signal?: AbortSignal) {
  if (file.type && !imageTypes.has(file.type)) {
    throw new Error('请选择 10 MB 以内的 JPEG、PNG、WebP 或 HEIC 照片。');
  }
  const prepared = await prepareUploadImage(file, { maxBytes: 10 * 1024 * 1024, allowHeic: true }, signal);
  if (!imageTypes.has(prepared.type)) throw new Error('请选择 JPEG、PNG、WebP 或 HEIC 照片。');
  const bearer = await mapRequestBearer(client, scope.userId, signal);
  const path = folder(scope) + '/' + scope.userId + '-' + id;
  const storage = client.storage.from(bucket).setHeader('Authorization', bearer);
  const { error } = await storage.upload(path, prepared, { contentType: prepared.type, upsert: false });
  await mapRequestBearer(client, scope.userId, signal);
  if (error && error.statusCode !== '409' && error.status !== 409) throw new Error('照片上传未确认。请重试这张照片。');
}

export async function loadFieldPhotos(client: SupabaseClient, scope: PhotoScope, signal?: AbortSignal): Promise<FieldPhoto[]> {
  const bearer = await mapRequestBearer(client, scope.userId, signal);
  const storage = client.storage.from(bucket).setHeader('Authorization', bearer);
  const { data, error } = await storage.list(folder(scope), { limit: 100, sortBy: { column: 'created_at', order: 'desc' } });
  if (error) throw new Error('暂时无法读取实拍图。');
  if (!data?.length) return [];
  const { data: urls, error: urlError } = await storage.createSignedUrls(data.filter(row => row.id).map(row => folder(scope) + '/' + row.name), 120);
  await mapRequestBearer(client, scope.userId, signal);
  if (urlError) throw new Error('暂时无法打开实拍图。');
  return (urls ?? []).flatMap(row => !row.error && row.signedUrl && row.path ? [{ id: row.path, url: row.signedUrl }] : []);
}
