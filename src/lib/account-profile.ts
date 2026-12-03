import { uploadManagedMedia, downloadManagedMediaBlob, signManagedMediaPaths } from './media-storage.ts';
import { prepareUploadImage } from './upload-image.ts';
import { parsePersistedAvatarCropState, type PersistedAvatarCropState } from './avatar-crop.ts';
import { operationId } from './id.ts';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { normalizeAccessDisplayName } from './access-passphrases.ts';

export const accountAvatarBucket = 'stallrun-account-avatars';
export const accountAvatarMaxBytes = 5 * 1024 * 1024;
export const accountAvatarTypes = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const ACCOUNT_BIO_MAX_LENGTH = 2000;
export const ACCOUNT_BIO_MAX_IMAGES = 6;
const GOOGLE_AVATAR_FETCH_MAX_BYTES = 10 * 1024 * 1024;

const extensions: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const uuidRegex = new RegExp(`^${uuid}$`, 'u');
const avatarPath = new RegExp(`^(${uuid})/${uuid}\\.(jpg|png|webp)$`, 'u');
const avatarSourcePathRegex = new RegExp(`^(${uuid})/source/${uuid}\\.(jpg|png|webp)$`, 'u');
const bioImagePathRegex = new RegExp(`^(${uuid})/bio/${uuid}\\.(jpg|png|webp)$`, 'u');
const safeExternalAvatarUrlRegex = /^https:\/\/[^\s\x00-\x1f\x7f]{1,1000}$/u;

export type AccountMediaKind = 'avatar' | 'source' | 'bio';

export type AccountProfileDetails = {
  userId: string;
  bio: string;
  bioImages: string[];
  avatarSourcePath: string | null;
  avatarCropState: PersistedAvatarCropState | null;
  updatedAt: string | null;
  /** True when the remote DB has not yet applied the account_profiles migration. */
  migrationPending?: boolean;
};

export type MemberProfileCard = {
  userId: string;
  displayName: string;
  avatarPath: string | null;
  fallbackAvatarUrl: string | null;
  bio: string;
  bioImages: string[];
};

export type MemberAvatarEntry = {
  userId: string;
  path: string | null;
  fallbackUrl: string | null;
};

export function accountDisplayName(user: Pick<User, 'user_metadata'>): string {
  for (const key of ['display_name', 'full_name', 'name']) {
    const value = user.user_metadata?.[key];
    if (typeof value !== 'string') continue;
    try { return normalizeAccessDisplayName(value); } catch { /* Skip malformed provider metadata. */ }
  }
  return '';
}

export function accountAvatarCleared(user: Pick<User, 'user_metadata'>): boolean {
  return user.user_metadata?.avatar_cleared === true;
}

export function isSafeExternalAvatarUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!safeExternalAvatarUrlRegex.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function accountAvatarPath(user: Pick<User, 'id' | 'user_metadata'>): string | undefined {
  if (accountAvatarCleared(user)) return undefined;
  const path = user.user_metadata?.avatar_storage_path;
  return typeof path === 'string' && avatarPath.exec(path)?.[1] === user.id ? path : undefined;
}

export function accountGoogleAvatarUrl(user: Pick<User, 'id' | 'user_metadata'>): string | undefined {
  if (accountAvatarPath(user) || accountAvatarCleared(user)) return undefined;
  for (const key of ['avatar_url', 'picture']) {
    const value = user.user_metadata?.[key];
    if (isSafeExternalAvatarUrl(value)) return value.trim();
  }
  return undefined;
}

export function isAccountAvatarSourcePath(userId: string, path: unknown): path is string {
  return typeof path === 'string' && avatarSourcePathRegex.exec(path)?.[1] === userId;
}

export function isAccountBioImagePath(userId: string, path: unknown): path is string {
  return typeof path === 'string' && bioImagePathRegex.exec(path)?.[1] === userId;
}

export function prepareAccountAvatar(file: File, signal?: AbortSignal) {
  return prepareUploadImage(file, { profile: 'avatar', maxBytes: accountAvatarMaxBytes, allowHeic: false }, signal);
}

export function prepareAccountAvatarSource(file: File, signal?: AbortSignal) {
  return prepareUploadImage(file, { profile: 'product', maxBytes: accountAvatarMaxBytes, allowHeic: false }, signal);
}

export function prepareAccountBioImage(file: File, signal?: AbortSignal) {
  return prepareUploadImage(file, { profile: 'product', maxBytes: accountAvatarMaxBytes, allowHeic: false }, signal);
}

export function checkAccountAvatar(file: Pick<File, 'type' | 'size'>): string {
  const extension = Object.hasOwn(extensions, file.type) ? extensions[file.type] : undefined;
  if (!extension || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > accountAvatarMaxBytes) {
    throw new Error('请选择 5 MB 以内的 JPG、PNG 或 WebP 图片。');
  }
  return extension;
}

function matchesMediaKind(userId: string, path: string, kind: AccountMediaKind): boolean {
  if (kind === 'avatar') return avatarPath.exec(path)?.[1] === userId;
  if (kind === 'source') return isAccountAvatarSourcePath(userId, path);
  return isAccountBioImagePath(userId, path);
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
  const data = await downloadManagedMediaBlob(client, accountAvatarBucket, path, signal, 'Bearer ' + bearer);
  await profileBearer(client, user.id, signal);
  return data;
}

export async function downloadAccountMediaBlob(client: SupabaseClient, userId: string, path: string, signal?: AbortSignal): Promise<Blob> {
  const bearer = await profileBearer(client, userId, signal);
  const data = await downloadManagedMediaBlob(client, accountAvatarBucket, path, signal, 'Bearer ' + bearer);
  await profileBearer(client, userId, signal);
  return data;
}

export async function signAccountMediaPaths(
  client: SupabaseClient,
  userId: string,
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  if (!paths.length) return new Map();
  const bearer = await profileBearer(client, userId, signal);
  const urls = await signManagedMediaPaths(client, accountAvatarBucket, paths, 300, signal, 'Bearer ' + bearer);
  await profileBearer(client, userId, signal);
  return urls;
}

export async function uploadAccountMedia(
  client: SupabaseClient,
  userId: string,
  file: File,
  path: string,
  kind: AccountMediaKind,
  signal?: AbortSignal,
) {
  const extension = checkAccountAvatar(file);
  if (!matchesMediaKind(userId, path, kind) || !path.endsWith(`.${extension}`)) {
    throw new Error(kind === 'bio' ? '简介图片归属无法核对，请重新选择图片。' : '头像归属无法核对，请重新选择图片。');
  }
  const bearer = await profileBearer(client, userId, signal);
  await uploadManagedMedia(client, accountAvatarBucket, path, file, signal, { cacheControl: '3600', headers: { Authorization: 'Bearer ' + bearer } });
  await profileBearer(client, userId, signal);
}

export async function uploadAccountAvatar(client: SupabaseClient, userId: string, file: File, path: string, signal?: AbortSignal) {
  return uploadAccountMedia(client, userId, file, path, 'avatar', signal);
}

async function putPinnedUserMetadata(
  client: SupabaseClient,
  service: { url: string; publishableKey: string },
  userId: string,
  data: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<User> {
  const bearer = await profileBearer(client, userId, signal);
  // auth.updateUser reads the shared SDK session again asynchronously. Pin this
  // metadata-only request so a concurrent account switch cannot edit another user.
  let saved: unknown;
  try {
    const response = await fetch(new URL('/auth/v1/user', service.url), {
      method: 'PUT',
      headers: { apikey: service.publishableKey, Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data }),
      signal,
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
  return saved as User;
}

export async function saveAccountProfile(
  client: SupabaseClient,
  service: { url: string; publishableKey: string },
  userId: string,
  input: { displayName: string; avatarPath?: string | null; avatarCleared?: boolean },
  signal?: AbortSignal,
): Promise<User> {
  const displayName = normalizeAccessDisplayName(input.displayName);
  if (typeof input.avatarPath === 'string' && avatarPath.exec(input.avatarPath)?.[1] !== userId) {
    throw new Error('头像归属无法核对。');
  }
  const data: Record<string, unknown> = { display_name: displayName };
  if (input.avatarPath === null) {
    data.avatar_storage_path = null;
    data.avatar_cleared = true;
  } else {
    if (input.avatarPath !== undefined) data.avatar_storage_path = input.avatarPath;
    if (input.avatarCleared !== undefined) data.avatar_cleared = input.avatarCleared;
  }
  const user = await putPinnedUserMetadata(client, service, userId, data, signal);
  if (accountDisplayName(user) !== displayName) {
    throw new Error('资料已发生变化，请重新读取个人档案。');
  }
  if (input.avatarPath === null) {
    if (accountAvatarPath(user) !== undefined || !accountAvatarCleared(user)) {
      throw new Error('资料已发生变化，请重新读取个人档案。');
    }
  } else if (input.avatarPath !== undefined && accountAvatarPath(user) !== input.avatarPath) {
    throw new Error('资料已发生变化，请重新读取个人档案。');
  }
  return user;
}

const googleAvatarSyncAttempts = new Set<string>();

export function resetGoogleAvatarSyncAttemptsForTests() {
  googleAvatarSyncAttempts.clear();
}

export async function syncGoogleAccountAvatar(
  client: SupabaseClient,
  service: { url: string; publishableKey: string },
  user: User,
  signal?: AbortSignal,
): Promise<{ user: User; avatarPath: string; blob: Blob } | undefined> {
  if (user.is_anonymous) return undefined;
  const googleUrl = accountGoogleAvatarUrl(user);
  if (!googleUrl) return undefined;
  const attemptKey = `${user.id}:${googleUrl}`;
  if (googleAvatarSyncAttempts.has(attemptKey)) return undefined;
  googleAvatarSyncAttempts.add(attemptKey);

  try {
    const response = await fetch(googleUrl, {
      mode: 'cors',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    });
    signal?.throwIfAborted();
    if (!response.ok) return undefined;
    const blob = await response.blob();
    signal?.throwIfAborted();
    if (!blob.size || blob.size > GOOGLE_AVATAR_FETCH_MAX_BYTES) return undefined;
    const rawFile = new File([blob], 'google-avatar.png', {
      type: blob.type || 'image/png',
      lastModified: Date.now(),
    });
    const prepared = await prepareAccountAvatar(rawFile, signal);
    const ext = checkAccountAvatar(prepared);
    const targetPath = `${user.id}/${operationId()}.${ext}`;
    await uploadAccountAvatar(client, user.id, prepared, targetPath, signal);
    const saved = await putPinnedUserMetadata(
      client,
      service,
      user.id,
      { avatar_storage_path: targetPath, avatar_cleared: false },
      signal,
    );
    if (accountAvatarPath(saved) !== targetPath) return undefined;
    return { user: saved, avatarPath: targetPath, blob: prepared };
  } catch (cause) {
    if (signal?.aborted) {
      googleAvatarSyncAttempts.delete(attemptKey);
    }
    return undefined;
  }
}

function isMissingProfileRpc(error: { code?: string; message?: string } | null | undefined): boolean {
  return Boolean(error && (error.code === 'PGRST202' || error.code === '42883'));
}

function parseBioImages(ownerId: string, raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (isAccountBioImagePath(ownerId, item)) unique.add(item);
    if (unique.size >= ACCOUNT_BIO_MAX_IMAGES) break;
  }
  return [...unique];
}

export function normalizeAccountBio(value: string): string {
  const normalized = value.replace(/\r\n/g, '\n').trim();
  if ([...normalized].length > ACCOUNT_BIO_MAX_LENGTH || normalized.length > ACCOUNT_BIO_MAX_LENGTH) {
    throw new Error(`个人简介不能超过 ${ACCOUNT_BIO_MAX_LENGTH} 字。`);
  }
  return normalized;
}

export async function loadMyAccountProfile(
  client: SupabaseClient,
  userId: string,
  signal?: AbortSignal,
): Promise<AccountProfileDetails> {
  const bearer = await profileBearer(client, userId, signal);
  const request = client.rpc('get_my_account_profile').setHeader('Authorization', `Bearer ${bearer}`);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  await profileBearer(client, userId, signal);
  if (error) {
    if (isMissingProfileRpc(error)) {
      return {
        userId,
        bio: '',
        bioImages: [],
        avatarSourcePath: null,
        avatarCropState: null,
        updatedAt: null,
        migrationPending: true,
      };
    }
    throw new Error('暂时无法读取个人简介，请稍后重试。');
  }
  const row = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const avatarSourcePath = isAccountAvatarSourcePath(userId, row.avatarSourcePath) ? row.avatarSourcePath : null;
  const avatarCropState = avatarSourcePath ? parsePersistedAvatarCropState(row.avatarCropState) : null;
  return {
    userId,
    bio: typeof row.bio === 'string' ? row.bio : '',
    bioImages: parseBioImages(userId, row.bioImages),
    avatarSourcePath,
    avatarCropState,
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null,
  };
}

export async function saveMyAccountProfile(
  client: SupabaseClient,
  userId: string,
  input: {
    bio: string;
    bioImages: readonly string[];
    avatarSourcePath?: string | null;
    avatarCropState?: PersistedAvatarCropState | null;
    updateAvatarSource?: boolean;
  },
  signal?: AbortSignal,
): Promise<AccountProfileDetails> {
  const bio = normalizeAccountBio(input.bio);
  const bioImages = [...new Set(input.bioImages)];
  if (bioImages.length > ACCOUNT_BIO_MAX_IMAGES || bioImages.some(path => !isAccountBioImagePath(userId, path))) {
    throw new Error(`简介图片最多 ${ACCOUNT_BIO_MAX_IMAGES} 张，且必须为本人上传的图片。`);
  }
  const updateAvatarSource = Boolean(input.updateAvatarSource);
  const avatarSourcePath = updateAvatarSource ? (input.avatarSourcePath ?? null) : null;
  const avatarCropState = updateAvatarSource ? (input.avatarCropState ?? null) : null;
  if (updateAvatarSource && avatarSourcePath !== null && !isAccountAvatarSourcePath(userId, avatarSourcePath)) {
    throw new Error('头像原图归属无法核对。');
  }

  const bearer = await profileBearer(client, userId, signal);
  const request = client.rpc('save_my_account_profile', {
    p_bio: bio,
    p_bio_images: bioImages,
    p_avatar_source_path: avatarSourcePath,
    p_avatar_crop_state: avatarCropState,
    p_update_avatar_source: updateAvatarSource,
  }).setHeader('Authorization', `Bearer ${bearer}`);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  await profileBearer(client, userId, signal);
  if (error) {
    if (isMissingProfileRpc(error)) {
      throw new Error('当前数据库尚未启用个人简介与原图留存功能，请先应用最新数据库迁移。');
    }
    throw new Error(error.code === '22023' && /^[\u3000-\u9fff]/u.test(error.message) ? error.message : '个人简介暂时无法保存，请重试。');
  }
  const row = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const savedSource = isAccountAvatarSourcePath(userId, row.avatarSourcePath) ? row.avatarSourcePath : null;
  return {
    userId,
    bio: typeof row.bio === 'string' ? row.bio : bio,
    bioImages: parseBioImages(userId, row.bioImages),
    avatarSourcePath: savedSource,
    avatarCropState: savedSource ? parsePersistedAvatarCropState(row.avatarCropState) : null,
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null,
  };
}

export async function loadMemberProfileCard(
  client: SupabaseClient,
  viewerUserId: string,
  targetUserId: string,
  context?: { teamId?: string; eventId?: string },
  signal?: AbortSignal,
): Promise<MemberProfileCard> {
  if (!uuidRegex.test(targetUserId)) {
    throw new Error('成员标识无效。');
  }
  const bearer = await profileBearer(client, viewerUserId, signal);
  const request = client.rpc('get_member_profile_card', {
    p_target_user_id: targetUserId,
    p_team_id: context?.teamId ?? null,
    p_event_id: context?.eventId ?? null,
  }).setHeader('Authorization', `Bearer ${bearer}`);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  await profileBearer(client, viewerUserId, signal);
  if (error) {
    if (isMissingProfileRpc(error)) {
      throw new Error('当前数据库尚未启用成员名片功能，请先应用最新数据库迁移。');
    }
    if (error.code === '42501') {
      throw new Error('仅同团队或同活动内部成员可查看此名片。');
    }
    throw new Error('成员名片暂时无法读取，请稍后重试。');
  }
  const row = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const avatarPathValue = typeof row.avatarPath === 'string' && avatarPath.exec(row.avatarPath)?.[1] === targetUserId
    ? row.avatarPath
    : null;
  const fallbackAvatarUrl = !avatarPathValue && isSafeExternalAvatarUrl(row.fallbackAvatarUrl)
    ? row.fallbackAvatarUrl.trim()
    : null;
  return {
    userId: targetUserId,
    displayName: typeof row.displayName === 'string' && row.displayName.trim() ? row.displayName.trim() : '成员',
    avatarPath: avatarPathValue,
    fallbackAvatarUrl,
    bio: typeof row.bio === 'string' ? row.bio : '',
    bioImages: parseBioImages(targetUserId, row.bioImages),
  };
}

export async function loadMemberAvatarEntries(
  client: SupabaseClient,
  viewerUserId: string,
  userIds: readonly string[],
  signal?: AbortSignal,
): Promise<MemberAvatarEntry[]> {
  const uniqueIds = [...new Set(userIds.filter(id => uuidRegex.test(id)))];
  if (!uniqueIds.length) return [];
  const bearer = await profileBearer(client, viewerUserId, signal);
  const request = client.rpc('list_member_avatars', { p_user_ids: uniqueIds.slice(0, 100) })
    .setHeader('Authorization', `Bearer ${bearer}`);
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  signal?.throwIfAborted();
  await profileBearer(client, viewerUserId, signal);
  if (error || !Array.isArray(data)) {
    if (isMissingProfileRpc(error)) return [];
    throw new Error('暂时无法读取成员头像。');
  }
  const results: MemberAvatarEntry[] = [];
  const seen = new Set<string>();
  for (const item of data) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.userId === 'string' && uuidRegex.test(record.userId) ? record.userId : null;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const validPath = typeof record.path === 'string' && avatarPath.exec(record.path)?.[1] === id ? record.path : null;
    const fallbackUrl = !validPath && isSafeExternalAvatarUrl(record.fallbackUrl) ? record.fallbackUrl.trim() : null;
    if (validPath || fallbackUrl) {
      results.push({ userId: id, path: validPath, fallbackUrl });
    }
  }
  return results;
}
