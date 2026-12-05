import type { SupabaseClient } from '@supabase/supabase-js';

export const EVENT_BANNER_BUCKET = 'stallrun-event-banners';
export const EVENT_BANNER_MAX_BYTES = 5 * 1024 * 1024;
export const EVENT_BANNER_OUTPUT_MAX_BYTES = 500 * 1024;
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
  const rawW = Math.abs(pointer.x - anchorX);
  const rawH = Math.abs(pointer.y - anchorY);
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

export async function decodeEventBannerSource(file: File | Blob): Promise<DecodedEventBannerSource> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('无法读取所选图片，请更换 JPG、PNG 或 WebP 格式图片。'));
      img.src = url;
    });
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (!width || !height) throw new Error('图片尺寸无效。');
    return { url, width, height, release: () => URL.revokeObjectURL(url) };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export async function renderCroppedBannerFile(
  _source: DecodedEventBannerSource,
  _state: EventBannerCropState,
  _signal?: AbortSignal,
): Promise<File> {
  throw new Error('renderCroppedBannerFile contract stub: implemented by @db-banner');
}

export async function uploadEventBanner(
  _client: SupabaseClient,
  _userId: string,
  _teamId: string,
  _eventId: string,
  _file: File,
  _signal?: AbortSignal,
): Promise<{ path: string }> {
  throw new Error('uploadEventBanner contract stub: implemented by @db-banner');
}

export async function setEventBanner(
  _client: SupabaseClient,
  _userId: string,
  _teamId: string,
  _eventId: string,
  _bannerPath: string | null,
  _signal?: AbortSignal,
): Promise<{ teamId: string; eventId: string; bannerPath: string | null; bannerMediaId: string | null }> {
  throw new Error('setEventBanner contract stub: implemented by @db-banner');
}

export async function uploadAndSaveEventBanner(
  _client: SupabaseClient,
  _userId: string,
  _teamId: string,
  _eventId: string,
  _file: File,
  _signal?: AbortSignal,
): Promise<{ teamId: string; eventId: string; bannerPath: string; bannerMediaId: string | null }> {
  throw new Error('uploadAndSaveEventBanner contract stub: implemented by @db-banner');
}

export async function signEventBannerPaths(
  _client: SupabaseClient,
  _userId: string,
  _paths: readonly string[],
  _signal?: AbortSignal,
): Promise<Map<string, string>> {
  return new Map();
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
