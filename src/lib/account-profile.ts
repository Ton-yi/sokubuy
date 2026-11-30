import { prepareUploadImage } from './upload-image.ts';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { normalizeAccessDisplayName } from './access-passphrases.ts';

export const accountAvatarBucket = 'stallrun-account-avatars';
export const accountAvatarMaxBytes = 5 * 1024 * 1024;
export const accountAvatarTypes = ['image/jpeg', 'image/png', 'image/webp'] as const;
const extensions: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const avatarPath = new RegExp(`^(${uuid})/${uuid}\\.(jpg|png|webp)$`, 'u');

export function accountDisplayName(user: Pick<User, 'user_metadata'>): string {
  for (const key of ['display_name', 'full_name', 'name']) {
    const value = user.user_metadata?.[key];
    if (typeof value !== 'string') continue;
    try { return normalizeAccessDisplayName(value); } catch { /* Skip malformed provider metadata. */ }
  }
  return '';
}

export function accountAvatarPath(user: Pick<User, 'id' | 'user_metadata'>): string | undefined {
  const path = user.user_metadata?.avatar_storage_path;
  return typeof path === 'string' && avatarPath.exec(path)?.[1] === user.id ? path : undefined;
}

export function prepareAccountAvatar(file: File, signal?: AbortSignal) {
  return prepareUploadImage(file, { profile: 'avatar', maxBytes: accountAvatarMaxBytes, allowHeic: false }, signal);
}

export function checkAccountAvatar(file: Pick<File, 'type' | 'size'>): string {
  const extension = Object.hasOwn(extensions, file.type) ? extensions[file.type] : undefined;
  if (!extension || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > accountAvatarMaxBytes) {
    throw new Error('请选择 5 MB 以内的 JPG、PNG 或 WebP 图片。');
  }
  return extension;
}

async function profileBearer(client: SupabaseClient, userId: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  if (error || data.session?.user.id !== userId || data.session.user.is_anonymous || !data.session.access_token) {
    throw new Error('登录账号已变化，请重新打开个人档案。');
  }
  return data.session.access_token;
}

export async function loadAccountAvatar(client: SupabaseClient, user: User, signal?: AbortSignal): Promise<Blob | undefined> {
  const path = accountAvatarPath(user);
  if (!path) return;
  const bearer = await profileBearer(client, user.id, signal);
  const { data, error } = await client.storage.from(accountAvatarBucket).setHeader('Authorization', `Bearer ${bearer}`)
    .download(path, {}, { signal, cache: 'no-store' });
  await profileBearer(client, user.id, signal);
  if (error || !data) throw new Error('头像暂时无法读取。');
  return data;
}

export async function uploadAccountAvatar(client: SupabaseClient, userId: string, file: File, path: string, signal?: AbortSignal) {
  const extension = checkAccountAvatar(file);
  if (avatarPath.exec(path)?.[1] !== userId || !path.endsWith(`.${extension}`)) throw new Error('头像归属无法核对，请重新选择图片。');
  const bearer = await profileBearer(client, userId, signal);
  const { error } = await client.storage.from(accountAvatarBucket).setHeader('Authorization', `Bearer ${bearer}`)
    .upload(path, file, { contentType: file.type, upsert: false, cacheControl: '3600' });
  await profileBearer(client, userId, signal);
  // A retry retains the same random path and File; never overwrite another image.
  if (error && error.statusCode !== '409' && error.status !== 409) throw new Error('头像上传未确认，请重试。');
}

export async function saveAccountProfile(client: SupabaseClient, service: { url: string; publishableKey: string }, userId: string,
  input: { displayName: string; avatarPath?: string }, signal?: AbortSignal): Promise<User> {
  const displayName = normalizeAccessDisplayName(input.displayName);
  if (input.avatarPath !== undefined && avatarPath.exec(input.avatarPath)?.[1] !== userId) throw new Error('头像归属无法核对。');
  const bearer = await profileBearer(client, userId, signal);
  const data = { display_name: displayName, ...(input.avatarPath === undefined ? {} : { avatar_storage_path: input.avatarPath }) };
  // auth.updateUser reads the shared SDK session again asynchronously. Pin this
  // metadata-only request so a concurrent account switch cannot edit another user.
  let saved: unknown;
  try {
    const response = await fetch(new URL('/auth/v1/user', service.url), {
      method: 'PUT', headers: { apikey: service.publishableKey, Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data }), signal,
    });
    if (!response.ok) throw new Error('Unconfirmed profile update');
    saved = await response.json();
  } catch {
    signal?.throwIfAborted();
    throw new Error('保存结果暂时无法确认，请重试。');
  }
  await profileBearer(client, userId, signal);
  if (!saved || typeof saved !== 'object' || !('id' in saved) || saved.id !== userId ||
    !('user_metadata' in saved) || !saved.user_metadata || typeof saved.user_metadata !== 'object') {
    throw new Error('暂时无法核对保存结果，请重试。');
  }
  const user = saved as User;
  if (accountDisplayName(user) !== displayName || (input.avatarPath !== undefined && accountAvatarPath(user) !== input.avatarPath)) {
    throw new Error('资料已发生变化，请重新读取个人档案。');
  }
  return user;
}
