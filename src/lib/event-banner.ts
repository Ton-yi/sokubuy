import type { SupabaseClient } from '@supabase/supabase-js';
import { isConflictCode } from './conflict-code.ts';
import {
  cloneDualAspectBannerCrop,
  dualAspectBannerCropsEqual,
  isValidDualAspectBannerCrop,
  type DualAspectBannerCrop,
} from './dual-aspect-crop.ts';
import { signManagedMediaPaths, uploadManagedMedia } from './media-storage.ts';
import { MemberRpcFailure, rpcAsMember } from './member-operations.ts';
import { isAccountId } from './team-members.ts';

export const EVENT_BANNER_BUCKET = 'stallrun-event-banners';
export const EVENT_BANNER_MAX_BYTES = 5 * 1024 * 1024;
export const EVENT_BANNER_OUTPUT_MAX_BYTES = 500 * 1024;
export const EVENT_BANNER_MASTER_MAX_EDGE = 2400;
export const EVENT_BANNER_MASTER_MAX_BYTES = 2 * 1024 * 1024;
export const EVENT_BANNER_ASPECT_RATIO = 16 / 9;
export const EVENT_BANNER_OUTPUT_WIDTH = 1280;
export const EVENT_BANNER_OUTPUT_HEIGHT = 720;
export const EVENT_BANNER_ACCEPTED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export type EventBannerCropCorner = 'nw' | 'ne' | 'sw' | 'se';
export type EventBannerFallbackTone = 'accent' | 'info' | 'ok' | 'warn';

export interface EventBannerCropPoint {
  x: number;
  y: number;
}

export interface EventBannerImageSize {
  width: number;
  height: number;
}

export interface EventBannerCropState {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DecodedEventBannerSource {
  url: string;
  width: number;
  height: number;
  release: () => void;
}

const UUID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const BANNER_PATH_RE = new RegExp(`^(${UUID_RE})/(${UUID_RE})/${UUID_RE}\\.(jpg|png|webp)$`, 'u');

export function isValidEventBannerPath(teamId: string, eventId: string, path: unknown): path is string {
  if (typeof path !== 'string') return false;
  const match = BANNER_PATH_RE.exec(path);
  return Boolean(match && match[1] === teamId.toLowerCase() && match[2] === eventId.toLowerCase());
}

export function buildEventBannerPath(teamId: string, eventId: string, extension: 'webp' | 'jpg' | 'png' = 'webp'): string {
  return `${teamId.toLowerCase()}/${eventId.toLowerCase()}/${crypto.randomUUID().toLowerCase()}.${extension}`;
}

export function createCenteredBannerCrop(imageSize: EventBannerImageSize): EventBannerCropState {
  const { width, height } = imageSize;
  if (width <= 0 || height <= 0) return { x: 0, y: 0, width: 16, height: 9 };
  const targetRatio = EVENT_BANNER_ASPECT_RATIO;
  if (width / height >= targetRatio) {
    const cropH = height;
    const cropW = cropH * targetRatio;
    return { x: (width - cropW) / 2, y: 0, width: cropW, height: cropH };
  }
  const cropW = width;
  const cropH = cropW / targetRatio;
  return { x: 0, y: (height - cropH) / 2, width: cropW, height: cropH };
}

export function clampBannerCrop(imageSize: EventBannerImageSize, state: EventBannerCropState): EventBannerCropState {
  const maxW = Math.min(imageSize.width, imageSize.height * EVENT_BANNER_ASPECT_RATIO);
  const minW = Math.min(maxW, Math.max(64, maxW * 0.15));
  const width = Math.max(minW, Math.min(maxW, state.width));
  const height = width / EVENT_BANNER_ASPECT_RATIO;
  const x = Math.max(0, Math.min(imageSize.width - width, state.x));
  const y = Math.max(0, Math.min(imageSize.height - height, state.y));
  return { x, y, width, height };
}

export function moveBannerCrop(imageSize: EventBannerImageSize, state: EventBannerCropState, dx: number, dy: number): EventBannerCropState {
  return clampBannerCrop(imageSize, { ...state, x: state.x + dx, y: state.y + dy });
}

export function resizeBannerCropFromCorner(
  imageSize: EventBannerImageSize,
  state: EventBannerCropState,
  corner: EventBannerCropCorner,
  pointer: EventBannerCropPoint,
): EventBannerCropState {
  const anchorX = corner === 'nw' || corner === 'sw' ? state.x + state.width : state.x;
  const anchorY = corner === 'nw' || corner === 'ne' ? state.y + state.height : state.y;
  const rawW = Math.max(0, corner === 'nw' || corner === 'sw' ? anchorX - pointer.x : pointer.x - anchorX);
  const rawH = Math.max(0, corner === 'nw' || corner === 'ne' ? anchorY - pointer.y : pointer.y - anchorY);
  const desiredW = Math.max(rawW, rawH * EVENT_BANNER_ASPECT_RATIO);
  const maxAvailW = corner === 'nw' || corner === 'sw' ? anchorX : imageSize.width - anchorX;
  const maxAvailH = corner === 'nw' || corner === 'ne' ? anchorY : imageSize.height - anchorY;
  const maxW = Math.min(maxAvailW, maxAvailH * EVENT_BANNER_ASPECT_RATIO);
  const minW = Math.min(maxW, Math.max(64, Math.min(imageSize.width, imageSize.height * EVENT_BANNER_ASPECT_RATIO) * 0.15));
  const width = Math.max(minW, Math.min(maxW, desiredW));
  const height = width / EVENT_BANNER_ASPECT_RATIO;
  const x = corner === 'nw' || corner === 'sw' ? anchorX - width : anchorX;
  const y = corner === 'nw' || corner === 'ne' ? anchorY - height : anchorY;
  return clampBannerCrop(imageSize, { x, y, width, height });
}

export function scaleBannerCropCentered(imageSize: EventBannerImageSize, state: EventBannerCropState, factor: number): EventBannerCropState {
  const cx = state.x + state.width / 2;
  const cy = state.y + state.height / 2;
  const nextW = state.width * factor;
  const nextH = nextW / EVENT_BANNER_ASPECT_RATIO;
  return clampBannerCrop(imageSize, { x: cx - nextW / 2, y: cy - nextH / 2, width: nextW, height: nextH });
}

export function bannerCropBoxStyle(imageSize: EventBannerImageSize, state: EventBannerCropState): {
  left: string; top: string; width: string; height: string;
} {
  if (imageSize.width <= 0 || imageSize.height <= 0) {
    return { left: '0%', top: '0%', width: '100%', height: '100%' };
  }
  return {
    left: `${(state.x / imageSize.width) * 100}%`,
    top: `${(state.y / imageSize.height) * 100}%`,
    width: `${(state.width / imageSize.width) * 100}%`,
    height: `${(state.height / imageSize.height) * 100}%`,
  };
}

const decodedImages = new WeakMap<DecodedEventBannerSource, HTMLImageElement>();

async function loadBannerImage(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  signal?.throwIfAborted();
  const image = new Image();
  image.decoding = 'async';
  let onAbort: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('无法读取所选图片，请更换 JPG、PNG 或 WebP 格式图片。'));
      if (signal) {
        onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
      }
      image.src = url;
    });
    signal?.throwIfAborted();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('图片尺寸无效。');
    return image;
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    image.onload = image.onerror = null;
  }
}

export async function decodeEventBannerSource(file: File | Blob): Promise<DecodedEventBannerSource> {
  const url = URL.createObjectURL(file);
  try {
    const image = await loadBannerImage(url);
    const source = {
      url, width: image.naturalWidth, height: image.naturalHeight,
      release() {
        decodedImages.delete(source);
        URL.revokeObjectURL(url);
      },
    };
    decodedImages.set(source, image);
    return source;
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export async function renderCroppedBannerFile(
  source: DecodedEventBannerSource,
  state: EventBannerCropState,
  signal?: AbortSignal,
): Promise<File> {
  signal?.throwIfAborted();
  if (typeof document === 'undefined') throw new Error('当前环境不支持横幅裁切。');
  const crop = clampBannerCrop(source, state);
  if (![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) || crop.width <= 0 || crop.height <= 0) {
    throw new Error('横幅裁切范围无效。');
  }
  const image = decodedImages.get(source) ?? await loadBannerImage(source.url, signal);
  const canvas = document.createElement('canvas');
  // Integer blocks of 16 × 9 keep the exact aspect ratio at every resolution.
  let blocks = Math.max(1, Math.floor(Math.min(Math.round(crop.width), EVENT_BANNER_OUTPUT_WIDTH) / 16));
  let mime = 'image/webp';
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器无法裁切横幅。');
    while (true) {
      signal?.throwIfAborted();
      canvas.width = blocks * 16;
      canvas.height = blocks * 9;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (mime === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height);
      let unsupported = false;
      for (const quality of [0.88, 0.80, 0.72, 0.64, 0.56, 0.48, 0.40, 0.32]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, quality));
        signal?.throwIfAborted();
        if (!blob || !blob.size || blob.type !== mime) {
          unsupported = true;
          break;
        }
        if (blob.size <= EVENT_BANNER_OUTPUT_MAX_BYTES) {
          const ext = mime === 'image/webp' ? 'webp' : 'jpg';
          return new File([blob], `event-banner.${ext}`, { type: blob.type, lastModified: Date.now() });
        }
      }
      if (unsupported && mime === 'image/webp') {
        mime = 'image/jpeg';
        continue;
      }
      if (unsupported || blocks === 1) throw new Error('无法将横幅压缩至 500 KB 以内，请更换图片。');
      blocks = Math.max(1, Math.floor(blocks * 0.75));
    }
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Encodes a single aspect-preserving master image (up to 2400px long edge, <= 2 MB) so one upload
 * drives both 16:9 desktop cards and 9:16 mobile portrait thumbnails via normalized crop rects.
 */
export async function renderBannerMasterFile(
  source: DecodedEventBannerSource,
  signal?: AbortSignal,
): Promise<File> {
  signal?.throwIfAborted();
  if (typeof document === 'undefined') throw new Error('当前环境不支持横幅处理。');
  if (!Number.isFinite(source.width) || !Number.isFinite(source.height) || source.width <= 0 || source.height <= 0) {
    throw new Error('横幅原图尺寸无效。');
  }
  const image = decodedImages.get(source) ?? await loadBannerImage(source.url, signal);
  const canvas = document.createElement('canvas');
  const longEdge = Math.max(source.width, source.height);
  let scale = Math.min(1, EVENT_BANNER_MASTER_MAX_EDGE / longEdge);
  let mime = 'image/webp';
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('当前浏览器无法处理横幅原图。');
    while (true) {
      signal?.throwIfAborted();
      const outW = Math.max(1, Math.round(source.width * scale));
      const outH = Math.max(1, Math.round(source.height * scale));
      canvas.width = outW;
      canvas.height = outH;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (mime === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      ctx.drawImage(image, 0, 0, source.width, source.height, 0, 0, canvas.width, canvas.height);
      let unsupported = false;
      for (const quality of [0.86, 0.78, 0.70, 0.62, 0.54, 0.44]) {
        const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, mime, quality));
        signal?.throwIfAborted();
        if (!blob || !blob.size || blob.type !== mime) {
          unsupported = true;
          break;
        }
        if (blob.size <= EVENT_BANNER_MASTER_MAX_BYTES) {
          const ext = mime === 'image/webp' ? 'webp' : 'jpg';
          return new File([blob], `event-banner-master.${ext}`, { type: blob.type, lastModified: Date.now() });
        }
      }
      if (unsupported && mime === 'image/webp') {
        mime = 'image/jpeg';
        continue;
      }
      if (unsupported || Math.max(outW, outH) <= 320) {
        throw new Error('无法将横幅原图压缩至 2 MB 以内，请更换图片。');
      }
      scale *= 0.75;
    }
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function validateBannerScope(userId: string, teamId: string, eventId: string) {
  if (![userId, teamId, eventId].every(isAccountId)) throw new Error('横幅的账号、团队或活动标识无效。');
}

async function bannerBearer(client: SupabaseClient, userId: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const { data: { session }, error } = await client.auth.getSession();
  signal?.throwIfAborted();
  if (error || !session || session.user.id !== userId || session.user.is_anonymous ||
    typeof session.access_token !== 'string' || !session.access_token.trim()) {
    throw new Error('登录账号已变化，请重新登录后操作。');
  }
  return session.access_token;
}

export async function uploadEventBanner(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  file: File,
  signal?: AbortSignal,
): Promise<{ path: string }> {
  validateBannerScope(userId, teamId, eventId);
  if (!EVENT_BANNER_ACCEPTED_TYPES.some(type => type === file.type)) throw new Error('请选择 JPG、PNG 或 WebP 格式的横幅。');
  if (file.size < 1 || file.size > EVENT_BANNER_MAX_BYTES) throw new Error('横幅图片不能为空，且不能超过 5 MB。');
  const bearer = await bannerBearer(client, userId, signal);
  const extension = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/png' ? 'png' : 'webp';
  const path = buildEventBannerPath(teamId, eventId, extension);
  await uploadManagedMedia(client, EVENT_BANNER_BUCKET, path, file, signal, {
    contentType: file.type, cacheControl: '3600', headers: { Authorization: `Bearer ${bearer}` },
  });
  await bannerBearer(client, userId, signal);
  return { path };
}

export async function setEventBanner(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  bannerPath: string | null,
  signal?: AbortSignal,
): Promise<{ teamId: string; eventId: string; bannerPath: string | null; bannerMediaId: string | null }> {
  validateBannerScope(userId, teamId, eventId);
  if (bannerPath !== null && !isValidEventBannerPath(teamId, eventId, bannerPath)) throw new Error('活动横幅路径无效。');
  const { data, error, status } = await rpcAsMember(client, userId, 'set_event_banner', {
    p_team_id: teamId, p_event_id: eventId, p_banner_path: bannerPath,
  }, signal);
  await bannerBearer(client, userId, signal);
  if (error) {
    let message = '横幅保存结果尚未确认，请重试。';
    if (error.code === '42501') message = '当前账号没有修改活动横幅的权限。';
    if (error.code === '22023') message = '横幅路径无效或图片尚未上传。';
    if (error.code === 'PGRST202' || error.code === '42883') message = '请先应用活动横幅数据库迁移。';
    throw new MemberRpcFailure(message, error.code, status);
  }
  if (data?.teamId !== teamId || data.eventId !== eventId || data.bannerPath !== bannerPath ||
    !(data.bannerMediaId === null || isAccountId(data.bannerMediaId))) throw new Error('横幅保存结果无法核对，请刷新后重试。');
  return { teamId, eventId, bannerPath, bannerMediaId: data.bannerMediaId };
}

export async function uploadAndSaveEventBanner(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  file: File,
  signal?: AbortSignal,
): Promise<{ teamId: string; eventId: string; bannerPath: string; bannerMediaId: string | null }> {
  const { path } = await uploadEventBanner(client, userId, teamId, eventId, file, signal);
  const saved = await setEventBanner(client, userId, teamId, eventId, path, signal);
  if (saved.bannerPath !== path) throw new Error('横幅保存结果与上传图片不符。');
  return { ...saved, bannerPath: path };
}

export async function setEventBannerWithCrop(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  bannerPath: string | null,
  bannerCrop: DualAspectBannerCrop | null,
  signal?: AbortSignal,
  options?: { recropOnly?: boolean },
): Promise<{
  teamId: string;
  eventId: string;
  bannerPath: string | null;
  bannerMediaId: string | null;
  bannerCrop: DualAspectBannerCrop | null;
}> {
  validateBannerScope(userId, teamId, eventId);
  if (bannerPath !== null && !isValidEventBannerPath(teamId, eventId, bannerPath)) throw new Error('活动横幅路径无效。');
  if (bannerPath === null && bannerCrop !== null) throw new Error('缺少横幅图片，无法保存双比例裁切。');
  if (options?.recropOnly && (bannerPath === null || bannerCrop === null)) {
    throw new Error('调整裁切需要有效的现有横幅与双比例裁切参数。');
  }
  if (bannerCrop !== null && !isValidDualAspectBannerCrop(bannerCrop)) throw new Error('横幅双比例裁切参数无效。');
  const payloadCrop = bannerCrop ? cloneDualAspectBannerCrop(bannerCrop) : null;
  const { data, error, status } = await rpcAsMember(client, userId, 'set_event_banner_with_crop', {
    p_team_id: teamId,
    p_event_id: eventId,
    p_banner_path: bannerPath,
    p_banner_crop: payloadCrop,
    ...(options?.recropOnly ? { p_recrop_only: true } : {}),
  }, signal);
  await bannerBearer(client, userId, signal);
  if (error) {
    let message = '横幅保存结果尚未确认，请重试。';
    if (error.code === '42501') message = '当前账号没有修改活动横幅的权限。';
    if (error.code === '22023') message = '横幅路径、裁切参数无效或图片尚未上传。';
    if (isConflictCode(error.code)) message = '活动横幅已被其他人更换或移除，请刷新后再调整裁切。';
    if (error.code === 'PGRST202' || error.code === '42883') message = '请先应用活动双比例横幅数据库迁移。';
    throw new MemberRpcFailure(message, error.code, status);
  }
  const returnedCrop = data?.bannerCrop;
  if (
    !data
    || data.teamId !== teamId
    || data.eventId !== eventId
    || data.bannerPath !== bannerPath
    || !(data.bannerMediaId === null || isAccountId(data.bannerMediaId))
    || (returnedCrop !== null && !isValidDualAspectBannerCrop(returnedCrop))
    || !dualAspectBannerCropsEqual(returnedCrop, payloadCrop)
  ) {
    throw new Error('横幅保存结果无法核对，请刷新后重试。');
  }
  return {
    teamId,
    eventId,
    bannerPath,
    bannerMediaId: data.bannerMediaId,
    bannerCrop: returnedCrop ? cloneDualAspectBannerCrop(returnedCrop) : null,
  };
}

function isDefinitiveAttachRejection(cause: unknown): boolean {
  if (!(cause instanceof MemberRpcFailure)) return false;
  if (cause.code === '22023' || cause.code === '42501' || isConflictCode(cause.code)) return true;
  return cause.status === 400 || cause.status === 403 || cause.status === 409;
}

async function cleanupUnattachedEventBanner(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  bannerPath: string,
): Promise<void> {
  // Server RPC locks the event row and only discards if banner_path is NOT attached.
  await rpcAsMember(client, userId, 'discard_unattached_event_banner', {
    p_team_id: teamId,
    p_event_id: eventId,
    p_banner_path: bannerPath,
  }).catch(() => {});
}

export async function uploadAndSaveDualAspectEventBanner(
  client: SupabaseClient,
  userId: string,
  teamId: string,
  eventId: string,
  file: File,
  bannerCrop: DualAspectBannerCrop,
  signal?: AbortSignal,
): Promise<{
  teamId: string;
  eventId: string;
  bannerPath: string;
  bannerMediaId: string | null;
  bannerCrop: DualAspectBannerCrop;
}> {
  if (!isValidDualAspectBannerCrop(bannerCrop)) throw new Error('横幅双比例裁切参数无效。');
  const { path } = await uploadEventBanner(client, userId, teamId, eventId, file, signal);
  try {
    const saved = await setEventBannerWithCrop(client, userId, teamId, eventId, path, bannerCrop, signal);
    if (saved.bannerPath !== path || !saved.bannerCrop) throw new Error('横幅保存结果与上传图片不符。');
    return { ...saved, bannerPath: path, bannerCrop: saved.bannerCrop };
  } catch (cause) {
    if (isDefinitiveAttachRejection(cause)) {
      await cleanupUnattachedEventBanner(client, userId, teamId, eventId, path);
    }
    throw cause;
  }
}

export async function signEventBannerPaths(
  client: SupabaseClient,
  userId: string,
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const validPaths = [...new Set(paths.filter(path => BANNER_PATH_RE.test(path)))];
  if (!validPaths.length) return new Map();
  const bearer = await bannerBearer(client, userId, signal);
  const urls = await signManagedMediaPaths(client, EVENT_BANNER_BUCKET, validPaths, 300, signal, `Bearer ${bearer}`);
  await bannerBearer(client, userId, signal);
  return urls;
}

const FALLBACK_TONES: readonly EventBannerFallbackTone[] = ['accent', 'info', 'ok', 'warn'];

export function eventBannerFallbackTone(eventId: string): EventBannerFallbackTone {
  let hash = 2166136261;
  for (let i = 0; i < eventId.length; i += 1) {
    hash ^= eventId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return FALLBACK_TONES[(hash >>> 0) % FALLBACK_TONES.length];
}

export function eventBannerInitials(eventName: string): string {
  const trimmed = eventName.trim();
  if (!trimmed) return '活';
  const chars = [...trimmed];
  return chars[0].toUpperCase();
}
