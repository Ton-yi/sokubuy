import { uploadManagedMedia, discardManagedDraftMedia } from '../media-storage.ts';
import type { SupabaseClient } from '@supabase/supabase-js';
import { precompressUploadImage, prepareUploadImage, prepareUploadImageDetailed, type UploadImageOptions } from '../upload-image.ts';
import { operationId } from '../id.ts';
import { withFieldRequestDeadline } from '../field-operations.ts';
import { mapRequestBearer } from '../map-request-auth.ts';
import type { TaskManagementScope } from '../task-management.ts';
import type { CustomerPortalDemandImageUploadScope, CustomerPortalDemandImageUploadResult, CustomerPortalSignedDemandImagesResult, CustomerPortalChatImageUploadResult, CustomerPortalSignedChatImagesResult } from './types.ts';
import { CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET, CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION, CUSTOMER_PORTAL_DEMAND_IMAGE_MAX_BYTES, CUSTOMER_PORTAL_NOTICE_IMAGE_MAX_BYTES, CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET, CUSTOMER_PORTAL_MAX_CHAT_IMAGES, CUSTOMER_PORTAL_CHAT_IMAGE_BUCKET, CUSTOMER_PORTAL_CHAT_IMAGE_MAX_BYTES, CUSTOMER_PORTAL_CHAT_IMAGE_FUNCTION } from './constants.ts';
import { CustomerPortalAccessError, CustomerPortalQuotaError, CustomerPortalReadOnlyError, CustomerPortalLockedError, CustomerPortalPolicyError, CustomerPortalConflictError } from './errors.ts';
import { isCustomerPortalDemandImagePath, demandImageExtensions, isRecord, asRecord, invalidImageResponse, normalizeTokenForRpc, isUuid, isNonNegativeSafeInt, isTimestamp, validateManagerScope, noticeImagePath, isSafeHttpsImageUrl, isCustomerPortalChatImagePath } from './codec.ts';
import { portalCloudConfig } from './anon-client.ts';

export function sameCustomerPortalDemandImages(a: readonly string[] | null | undefined, b: readonly string[] | null | undefined) {
  return (a ?? []).length === (b ?? []).length && (a ?? []).every((path, index) => path === b?.[index]);
}

export function createCustomerPortalDemandImageDraft(discard: (paths: string[]) => void) {
  const pending = new Set<string>();
  return {
    add(path: string) { if (isCustomerPortalDemandImagePath(path)) pending.add(path); },
    commit(paths: readonly string[] = []) { for (const path of paths) pending.delete(path); },
    retain(paths: readonly string[] = []) {
      const removed = [...pending].filter(path => !paths.includes(path));
      for (const path of removed) pending.delete(path);
      if (removed.length) discard(removed);
    },
    pending: () => [...pending],
  };
}

// The Edge Function chooses the delivery origin from secrets. Accept an external grant only
// for the exact bucket and logical path returned by that authenticated response.
export function externalPortalGrant(parsed: URL, rawPath: string, bucket: string, expectedPath?: string) {
  if (!expectedPath || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash ||
    rawPath !== parsed.pathname || !parsed.pathname.endsWith('/' + bucket + '/' + expectedPath)) return false;
  const q = parsed.searchParams;
  return (q.get('X-Amz-Algorithm') === 'AWS4-HMAC-SHA256' && /^[a-f0-9]{64}$/.test(q.get('X-Amz-Signature') ?? '')
    && !!q.get('X-Amz-Credential') && !!q.get('X-Amz-Date') && !!q.get('X-Amz-Expires'))
    || (!!q.get('Key-Pair-Id') && /^\d+$/.test(q.get('Expires') ?? '') && /^[a-zA-Z0-9~_-]+$/.test(q.get('Signature') ?? ''));
}

export function isSafePortalSignedImageUrl(client: SupabaseClient | null, url: unknown, expectedPath?: string): url is string {
  if (typeof url !== 'string' || url.length > 2048 || /[\s\\\u0000-\u001f\u007f-\u009f]/u.test(url)) return false;
  const raw = /^https?:\/\/([^/?#]+)(\/[^?#]*)\?/i.exec(url);
  if (!raw || raw[1].includes('@')) return false;
  try {
    const parsed = new URL(url);
    if (isCustomerPortalDemandImagePath(expectedPath) && externalPortalGrant(parsed, raw[2], CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET, expectedPath)) return true;
    const base = client?.['supabaseUrl'] || client?.['storageUrl'] || client?.['functionsUrl']
      || (portalCloudConfig.status === 'configured' ? portalCloudConfig.url : null);
    if (!base || parsed.origin !== new URL(base).origin || parsed.username || parsed.password) return false;
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) return false;
    const prefix = '/storage/v1/object/sign/' + CUSTOMER_PORTAL_DEMAND_IMAGE_BUCKET + '/';
    // Compare before URL normalization too, since the parser removes dot segments.
    if (raw[2] !== parsed.pathname || decodeURIComponent(parsed.pathname) !== parsed.pathname || !parsed.pathname.startsWith(prefix)) return false;
    const path = parsed.pathname.slice(prefix.length);
    return isCustomerPortalDemandImagePath(path) && (expectedPath === undefined || path === expectedPath)
      && !!parsed.searchParams.get('token')?.trim();
  } catch { return false; }
}

export function validDemandMime(value: unknown): value is keyof typeof demandImageExtensions {
  return typeof value === 'string' && Object.hasOwn(demandImageExtensions, value);
}

export async function portalImageRequest(client: SupabaseClient, token: string, body: FormData | { action: 'sign' | 'discard'; paths: string[]; roomId?: string },
  signal: AbortSignal, timeout: number, functionName = CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION) {
  const functionsUrl = client['functionsUrl'] ?? new URL('functions/v1', client['supabaseUrl'].replace(/\/?$/, '/'));
  const endpoint = String(functionsUrl).replace(/\/$/, '') + '/' + functionName;
  return withFieldRequestDeadline(signal, async deadline => {
    const headers = new Headers({ 'x-customer-portal-token': token });
    if (client['supabaseKey']) headers.set('apikey', client['supabaseKey']);
    if (!(body instanceof FormData)) headers.set('Content-Type', 'application/json');
    const response = await fetch(endpoint, {
      method: 'POST', headers, signal: deadline, redirect: 'error', credentials: 'omit',
      body: body instanceof FormData ? body : JSON.stringify(body),
    });
    const row: unknown = await response.json().catch(() => null);
    deadline.throwIfAborted();
    if (!response.ok) {
      const code = isRecord(row) ? row.code : null;
      if (functionName === CUSTOMER_PORTAL_DEMAND_IMAGE_FUNCTION && response.status === 403 && !(body instanceof FormData) && body.action === 'sign') throw new CustomerPortalAccessError();
      if (response.status === 429 || code === 'quota_exceeded') throw new CustomerPortalQuotaError();
      if (code === 'read_only') throw new CustomerPortalReadOnlyError();
      if (code === 'chat_read_only') throw new CustomerPortalReadOnlyError('当前聊天室未开放发言。');
      if (code === 'cutoff_locked') throw new CustomerPortalLockedError('主办团队已开启截单锁定，无法发送聊天图片。');
      if (code === 'room_unavailable') throw new CustomerPortalAccessError('当前聊天室未授权查看或已不可用。');
      if (code === 'policy_disabled') throw new CustomerPortalPolicyError();
      if (code === 'locked') throw new CustomerPortalLockedError();
      if (response.status === 403 || code === 'access_denied') throw new CustomerPortalAccessError();
      if (code === 'catalog_already_exists') throw new CustomerPortalConflictError('此摊位已有品书图，不重复追加。');
      if (response.status === 409 || code === 'conflict') throw new CustomerPortalConflictError();
      if (response.status === 413) throw new Error('附图超过 8 MiB，请缩小后重试。');
      if (response.status === 415) throw new Error('请选择内容与格式相符的 JPEG、PNG、WebP 或 GIF 图片。');
      if (response.status === 400) throw new Error('附图请求无效，请检查图片和所选任务。');
      throw new Error('附图服务暂时不可用，请稍后重试。');
    }
    return asRecord(row, invalidImageResponse);
  }, timeout);
}

export function portalDemandImageUploadOptions(
  mode: CustomerPortalDemandImageUploadScope['mode'],
  options?: { hd?: boolean },
): UploadImageOptions {
  return {
    profile: mode === 'catalog' ? 'catalog-hd' : 'product',
    maxBytes: CUSTOMER_PORTAL_DEMAND_IMAGE_MAX_BYTES,
    hd: mode === 'catalog' ? true : Boolean(options?.hd),
  };
}

export function precompressCustomerPortalDemandImage(
  file: File,
  mode: CustomerPortalDemandImageUploadScope['mode'],
  options?: { hd?: boolean },
): Promise<File | null> {
  return precompressUploadImage(file, portalDemandImageUploadOptions(mode, options))
    .then(prepared => prepared?.file ?? null);
}

export async function uploadCustomerPortalDemandImage(client: SupabaseClient, token: string, file: File,
  scope: CustomerPortalDemandImageUploadScope, signal: AbortSignal, options?: { hd?: boolean }): Promise<CustomerPortalDemandImageUploadResult> {
  signal.throwIfAborted();
  const normalized = normalizeTokenForRpc(token);
  const validAdd = scope?.mode === 'add' && !('taskId' in scope) && !('joinedBoothId' in scope)
    && (scope.boothId === undefined || isUuid(scope.boothId));
  const validEdit = scope?.mode === 'edit' && !('boothId' in scope) && !('joinedBoothId' in scope)
    && isUuid(scope.taskId);
  const validCatalog = scope?.mode === 'catalog' && !('taskId' in scope) && isUuid(scope.boothId)
    && (scope.joinedBoothId === undefined || (isUuid(scope.joinedBoothId) && scope.joinedBoothId.toLowerCase() !== scope.boothId.toLowerCase()));
  if (!scope || !(validAdd || validEdit || validCatalog)) throw new Error('请选择有效的摊位或任务。');
  const prepared = await prepareUploadImage(file, portalDemandImageUploadOptions(scope.mode, options), signal);
  if (!validDemandMime(prepared.type) || prepared.size < 1 || prepared.size > CUSTOMER_PORTAL_DEMAND_IMAGE_MAX_BYTES) {
    throw new Error('请选择 8 MiB 以内的 JPEG、PNG、WebP 或 GIF 图片。');
  }
  const form = new FormData();
  form.set('file', prepared, (prepared.name.replace(/\.[^.]*$/, '') || 'image') + '.' + demandImageExtensions[prepared.type]);
  form.set('mode', scope.mode);
  if (scope.mode === 'edit') form.set('taskId', scope.taskId);
  else if (scope.mode === 'catalog') {
    form.set('boothId', scope.boothId);
    if (scope.joinedBoothId !== undefined) form.set('joinedBoothId', scope.joinedBoothId);
  } else if (scope.boothId) form.set('boothId', scope.boothId);
  const row = await portalImageRequest(client, normalized, form, signal, 60_000);
  if (!isCustomerPortalDemandImagePath(row.path) || !isSafePortalSignedImageUrl(client, row.url, row.path)
    || !validDemandMime(row.mimeType) || !isNonNegativeSafeInt(row.size) || row.size < 1 || row.size > CUSTOMER_PORTAL_DEMAND_IMAGE_MAX_BYTES
    || !isTimestamp(row.expiresAt)) throw new Error(invalidImageResponse);
  return { path: row.path, url: row.url, mimeType: row.mimeType, size: row.size, expiresAt: row.expiresAt };
}

export async function signCustomerPortalDemandImages(client: SupabaseClient, token: string, paths: readonly string[],
  signal: AbortSignal): Promise<CustomerPortalSignedDemandImagesResult> {
  signal.throwIfAborted();
  const normalized = normalizeTokenForRpc(token);
  const unique = [...new Set(paths.filter(isCustomerPortalDemandImagePath))];
  const urls: Record<string, string> = {};
  let expiresAt: string | undefined;
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const row = await portalImageRequest(client, normalized, { action: 'sign', paths: chunk }, signal, 15_000);
    if (!isRecord(row.urls) || !isTimestamp(row.expiresAt)) throw new Error(invalidImageResponse);
    for (const path of chunk) {
      const url = row.urls[path];
      if (isSafePortalSignedImageUrl(client, url, path)) urls[path] = url;
    }
    if (!expiresAt || Date.parse(row.expiresAt) < Date.parse(expiresAt)) expiresAt = row.expiresAt;
  }
  return { urls, expiresAt: expiresAt ?? new Date(Date.now() + 600_000).toISOString() };
}

export async function discardCustomerPortalDemandImages(client: SupabaseClient, token: string, paths: readonly string[],
  signal: AbortSignal = new AbortController().signal): Promise<string[]> {
  try {
    signal.throwIfAborted();
    const normalized = normalizeTokenForRpc(token);
    const unique = [...new Set(paths.filter(isCustomerPortalDemandImagePath))];
    const discarded = new Set<string>();
    for (let i = 0; i < unique.length; i += 20) {
      const chunk = unique.slice(i, i + 20);
      const row = await portalImageRequest(client, normalized, { action: 'discard', paths: chunk }, signal, 15_000);
      if (!Array.isArray(row.discarded)) return [];
      for (const path of row.discarded) if (chunk.includes(path)) discarded.add(path);
    }
    return [...discarded];
  } catch { return []; }
}

export async function uploadCustomerPortalNoticeImage(scope: TaskManagementScope, file: File, signal: AbortSignal): Promise<string> {
  validateManagerScope(scope);
  const prepared = await prepareUploadImage(file, { profile: 'product', maxBytes: CUSTOMER_PORTAL_NOTICE_IMAGE_MAX_BYTES }, signal);
  const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' } as Record<string, string>)[prepared.type];
  if (!extension) throw new Error('请选择 JPEG、PNG、WebP 或 GIF 图片。');
  const path = `${scope.teamId}/${scope.eventId}/${scope.userId}/${operationId()}.${extension}`.toLowerCase();
  let dispatched = false;
  try {
    return await withFieldRequestDeadline(signal, async deadline => {
      const bearer = await mapRequestBearer(scope.client, scope.userId, deadline);
      dispatched = true;
      try {
        await uploadManagedMedia(scope.client, CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET, path, prepared, deadline, { headers: { Authorization: bearer } });
      } catch (cause) {
        deadline.throwIfAborted();
        throw new Error('告知附图上传失败，请重试。', { cause });
      }
      await mapRequestBearer(scope.client, scope.userId, deadline);
      return path;
    }, 60_000);
  } catch (cause) {
    // Storage may have accepted the bytes before the connection or session was lost.
    if (dispatched) void deleteCustomerPortalNoticeImages(scope, [path]);
    throw cause;
  }
}

export function createCustomerPortalNoticeImageDraft(discard: (paths: string[]) => void) {
  const pending = new Set<string>();
  return {
    add(path: string) { pending.add(path); },
    commit(paths: readonly string[] = []) {
      for (const path of paths) pending.delete(path);
    },
    retain(paths: readonly string[] = []) {
      const discarded = [...pending].filter(path => !paths.includes(path));
      for (const path of discarded) pending.delete(path);
      if (discarded.length) discard(discarded);
    },
  };
}

export async function deleteCustomerPortalNoticeImages(scope: TaskManagementScope, paths: readonly string[]): Promise<void> {
  try {
    validateManagerScope(scope);
    const ownPrefix = `${scope.teamId}/${scope.eventId}/${scope.userId}/`.toLowerCase();
    const unique = [...new Set(paths.filter(path => typeof path === 'string' && noticeImagePath.test(path) && path.startsWith(ownPrefix)))];
    if (!unique.length) return;
    const bearer = await mapRequestBearer(scope.client, scope.userId);
    await discardManagedDraftMedia(scope.client, CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET, unique, bearer);
  } catch {
    // Draft cleanup is best effort. Storage refuses to remove images referenced by saved notices.
  }
}

export function resolveCustomerPortalNoticeImageUrl(client: SupabaseClient | null, path: string): string | null {
  if (typeof path !== 'string' || !noticeImagePath.test(path)) return null;
  const publicPath = `/storage/v1/object/public/${CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET}/${path}`;
  const configuredUrl = portalCloudConfig.status === 'configured' ? portalCloudConfig.url : null;
  const url = client ? client.storage.from(CUSTOMER_PORTAL_NOTICE_IMAGE_BUCKET).getPublicUrl(path).data.publicUrl
    : configuredUrl && configuredUrl + publicPath;
  if (isSafeHttpsImageUrl(url)) return url;
  // The SDK builds the public URL from its configured Storage endpoint.
  if (url && client && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//.test(url)) {
    try {
      const localOrigin = new URL(url).origin;
      if (url === localOrigin + publicPath && localOrigin === new URL(client['supabaseUrl']).origin) return url;
    } catch {
      return null;
    }
  }
  return null;
}

export function chatImageInRoom(path: unknown, roomId: string): path is string {
  return isCustomerPortalChatImagePath(path) && path.split('/')[3] === roomId.toLowerCase();
}

export function chatMessageImages(value: unknown, roomId: string, message: string): string[] {
  if (!Array.isArray(value) || value.length > CUSTOMER_PORTAL_MAX_CHAT_IMAGES
    || !Array.from(value).every(path => chatImageInRoom(path, roomId)) || new Set(value).size !== value.length) throw new Error(message);
  return [...value];
}

export function isSafePortalSignedChatImageUrl(client: SupabaseClient | null, url: unknown, expectedPath?: string): url is string {
  if (typeof url !== 'string' || url.length > 2048 || /[\s\\\u0000-\u001f\u007f-\u009f]/u.test(url)) return false;
  const raw = /^https?:\/\/([^/?#]+)(\/[^?#]*)\?/i.exec(url);
  if (!raw || raw[1].includes('@')) return false;
  try {
    const parsed = new URL(url);
    if (isCustomerPortalChatImagePath(expectedPath) && externalPortalGrant(parsed, raw[2], CUSTOMER_PORTAL_CHAT_IMAGE_BUCKET, expectedPath)) return true;
    const base = client?.['supabaseUrl'] || client?.['storageUrl'] || client?.['functionsUrl']
      || (portalCloudConfig.status === 'configured' ? portalCloudConfig.url : null);
    if (!base || parsed.origin !== new URL(base).origin || parsed.username || parsed.password) return false;
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) return false;
    const prefix = '/storage/v1/object/sign/' + CUSTOMER_PORTAL_CHAT_IMAGE_BUCKET + '/';
    if (raw[2] !== parsed.pathname || decodeURIComponent(parsed.pathname) !== parsed.pathname || !parsed.pathname.startsWith(prefix)) return false;
    const path = parsed.pathname.slice(prefix.length);
    return isCustomerPortalChatImagePath(path) && (expectedPath === undefined || path === expectedPath)
      && !!parsed.searchParams.get('token')?.trim();
  } catch { return false; }
}

export function createCustomerPortalChatImageDraft(discard: (paths: string[]) => void) {
  const pending = new Set<string>();
  return {
    add(path: string) { if (isCustomerPortalChatImagePath(path)) pending.add(path); },
    commit(paths: readonly string[] = []) { for (const path of paths) pending.delete(path); },
    retain(paths: readonly string[] = []) {
      const removed = [...pending].filter(path => !paths.includes(path));
      for (const path of removed) pending.delete(path);
      if (removed.length) discard(removed);
    },
    pending: () => [...pending],
  };
}

export async function uploadCustomerPortalChatImage(client: SupabaseClient, token: string, roomId: string, file: File, signal: AbortSignal, options?: { hd?: boolean }): Promise<CustomerPortalChatImageUploadResult> {
  signal.throwIfAborted();
  const normalized = normalizeTokenForRpc(token);
  if (!isUuid(roomId)) throw new Error('聊天室编号无效。');
  const { file: prepared, effectiveProfile } = await prepareUploadImageDetailed(file,
    { profile: 'ephemeral', maxBytes: CUSTOMER_PORTAL_CHAT_IMAGE_MAX_BYTES, hd: options?.hd }, signal);
  if (!validDemandMime(prepared.type) || prepared.size < 1 || prepared.size > CUSTOMER_PORTAL_CHAT_IMAGE_MAX_BYTES) {
    throw new Error('请选择 8 MiB 以内的 JPEG、PNG、WebP 或 GIF 图片。');
  }
  const form = new FormData();
  form.set('file', prepared, (prepared.name.replace(/\.[^.]*$/, '') || 'image') + '.' + demandImageExtensions[prepared.type]);
  form.set('roomId', roomId);
  const row = await portalImageRequest(client, normalized, form, signal, 60_000, CUSTOMER_PORTAL_CHAT_IMAGE_FUNCTION);
  if (!chatImageInRoom(row.path, roomId) || !isSafePortalSignedChatImageUrl(client, row.url, row.path)
    || !validDemandMime(row.mimeType) || row.mimeType !== prepared.type || !row.path.endsWith('.' + demandImageExtensions[row.mimeType])
    || row.size !== prepared.size || !isNonNegativeSafeInt(row.size) || row.size < 1 || row.size > CUSTOMER_PORTAL_CHAT_IMAGE_MAX_BYTES
    || !isTimestamp(row.expiresAt)) throw new Error(invalidImageResponse);
  return { path: row.path, url: row.url, mimeType: row.mimeType, size: row.size, expiresAt: row.expiresAt, hd: effectiveProfile === 'catalog-hd' };
}

export async function signCustomerPortalChatImages(client: SupabaseClient, token: string, roomId: string, paths: readonly string[],
  signal: AbortSignal): Promise<CustomerPortalSignedChatImagesResult> {
  signal.throwIfAborted();
  if (!isUuid(roomId)) throw new Error('聊天室编号无效。');
  const normalized = normalizeTokenForRpc(token);
  const unique = [...new Set(paths.filter(path => chatImageInRoom(path, roomId)))];
  const urls: Record<string, string> = {};
  let expiresAt: string | undefined;
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    const row = await portalImageRequest(client, normalized, { action: 'sign', roomId, paths: chunk }, signal, 15_000, CUSTOMER_PORTAL_CHAT_IMAGE_FUNCTION);
    if (!isRecord(row.urls) || !isTimestamp(row.expiresAt)) throw new Error(invalidImageResponse);
    for (const path of chunk) {
      const url = row.urls[path];
      if (isSafePortalSignedChatImageUrl(client, url, path)) urls[path] = url;
    }
    if (!expiresAt || Date.parse(row.expiresAt) < Date.parse(expiresAt)) expiresAt = row.expiresAt;
  }
  return { urls, expiresAt: expiresAt ?? new Date(Date.now() + 600_000).toISOString() };
}

export async function discardCustomerPortalChatImages(client: SupabaseClient, token: string, roomId: string, paths: readonly string[],
  signal: AbortSignal = new AbortController().signal): Promise<string[]> {
  try {
    signal.throwIfAborted();
    if (!isUuid(roomId)) return [];
    const normalized = normalizeTokenForRpc(token);
    const unique = [...new Set(paths.filter(path => chatImageInRoom(path, roomId)))];
    const discarded = new Set<string>();
    for (let i = 0; i < unique.length; i += 20) {
      const chunk = unique.slice(i, i + 20);
      const row = await portalImageRequest(client, normalized, { action: 'discard', roomId, paths: chunk }, signal, 15_000, CUSTOMER_PORTAL_CHAT_IMAGE_FUNCTION);
      if (!Array.isArray(row.discarded)) return [];
      for (const path of row.discarded) if (chunk.includes(path)) discarded.add(path);
    }
    return [...discarded];
  } catch { return []; }
}
