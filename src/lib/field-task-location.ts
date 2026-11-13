import type { SupabaseClient } from '@supabase/supabase-js';
import type { FieldDemandImage } from './cloud-demand.ts';
import { mapRequestBearer } from './map-request-auth.ts';

export type LocationTask = { taskId: string; version: string };
export type FieldTaskLocationScope = { client: SupabaseClient; teamId: string; eventId: string; userId: string };
export type FieldTaskLocationCommand = {
  type: 'relocate' | 'remove' | 'images';
  items: LocationTask[];
  targetDay?: string | null;
  boothCode?: string;
  requestImages?: string[];
};

const bucket = 'stallrun-demand-images';
const extensions = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/heic', 'heic'], ['image/heif', 'heif'],
]);

export function demandImagePath(scope: FieldTaskLocationScope, taskId: string, file: File, uploadId: string) {
  const extension = extensions.get(file.type);
  if (!extension || file.size < 1 || file.size > 10 * 1024 * 1024) {
    throw new Error('请选择 10 MB 以内的 JPEG、PNG、WebP 或 HEIC 图片。');
  }
  return [scope.teamId, scope.eventId, taskId, `${scope.userId}-${uploadId}.${extension}`].join('/');
}

export async function uploadDemandImage(scope: FieldTaskLocationScope, path: string, file: File, signal: AbortSignal) {
  const bearer = await mapRequestBearer(scope.client, scope.userId, signal);
  const { error } = await scope.client.storage.from(bucket).setHeader('Authorization', bearer)
    .upload(path, file, { contentType: file.type, upsert: false });
  await mapRequestBearer(scope.client, scope.userId, signal);
  if (error && error.statusCode !== '409' && error.status !== 409) {
    throw new Error('需求图上传未确认。可重试同一次操作。');
  }
}

export async function signDemandImages(scope: FieldTaskLocationScope, images: readonly FieldDemandImage[], signal: AbortSignal) {
  const paths = [...new Set(images.flatMap(image => image.path ? [image.path] : []))];
  if (!paths.length) return [...images];
  const bearer = await mapRequestBearer(scope.client, scope.userId, signal);
  const { data, error } = await scope.client.storage.from(bucket).setHeader('Authorization', bearer).createSignedUrls(paths, 120);
  await mapRequestBearer(scope.client, scope.userId, signal);
  if (error) throw new Error('暂时无法读取已上传的需求图。');
  const urls = new Map((data ?? []).flatMap(item => item.path && item.signedUrl && !item.error ? [[item.path, item.signedUrl]] : []));
  return images.flatMap(image => {
    const url = image.path ? urls.get(image.path) : image.url;
    return url ? [{ ...image, url }] : [];
  });
}

export async function saveTaskLocation(scope: FieldTaskLocationScope, command: FieldTaskLocationCommand, operationId: string, signal: AbortSignal) {
  const bearer = await mapRequestBearer(scope.client, scope.userId, signal);
  const { error } = await scope.client.rpc('field_task_location_command', {
    p_team_id: scope.teamId, p_event_id: scope.eventId, p_operation_id: operationId, p_command: command,
  }).setHeader('Authorization', bearer).abortSignal(signal);
  await mapRequestBearer(scope.client, scope.userId, signal);
  if (error?.code === '42501') throw new Error('当前账号无法编辑这项任务所属的活动日。');
  if (error?.code === '40001') throw new Error('任务刚刚有更新。请关闭编辑，重新打开后核对。');
  if (error?.code === '23514') throw new Error('摊位或目标日期受结算保护。请到「对照」核对。');
  if (error?.code === '23P01') throw new Error('目标摊位的合摊与独立半摊任务冲突。请选择其他摊位或核对已有任务。');
  if (error?.code === '22023' && error.message === 'The destination map does not contain both booth halves.') {
    throw new Error('目标地图找不到同一双格的两个半摊，任务保留在原位置。请重新选择摊位。');
  }
  if (error && ['22023', '22P02'].includes(error.code)) throw new Error('请核对摊位号、日期和图片。');
  if (error) throw new Error('任务编辑尚未确认。可重试同一次操作。');
}
