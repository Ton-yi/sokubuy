import { accountAvatarMaxBytes } from './account-profile.ts';
import { validateUploadImageInput } from './upload-image.ts';

export const AVATAR_CROP_EXPORT_MAX_EDGE = 640;
export const AVATAR_CROP_MIN_RATIO = 0.04;

export type AvatarImageSize = {
  width: number;
  height: number;
};

export type AvatarCropPoint = {
  x: number;
  y: number;
};

export type AvatarCropCorner = 'nw' | 'ne' | 'sw' | 'se';

export type AvatarCropState = {
  /** Selection top-left X in source-image pixels (0 <= x <= image.width - size). */
  x: number;
  /** Selection top-left Y in source-image pixels (0 <= y <= image.height - size). */
  y: number;
  /** Square side length in source-image pixels (minSize <= size <= min(image.width, image.height)). */
  size: number;
};

export type PersistedAvatarCropState = AvatarCropState & {
  imageWidth: number;
  imageHeight: number;
};

export type AvatarSourceCropRect = {
  sx: number;
  sy: number;
  size: number;
};

export type DecodedAvatarSource = {
  file: File;
  url: string;
  width: number;
  height: number;
  image: HTMLImageElement;
};

const EPS = 1e-6;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function assertValidAvatarImageSize(image: AvatarImageSize): void {
  if (!Number.isFinite(image.width) || !Number.isFinite(image.height) || image.width <= 0 || image.height <= 0) {
    throw new RangeError('头像图片尺寸无效。');
  }
}

/**
 * Minimum allowed square side (in source-image pixels) for a crop selection.
 * Guarantees `0 < minSize <= shortEdge` and keeps tiny images usable.
 */
export function minAvatarCropSize(image: AvatarImageSize): number {
  assertValidAvatarImageSize(image);
  const shortEdge = Math.min(image.width, image.height);
  const raw = Math.max(Math.min(16, shortEdge * 0.25), shortEdge * AVATAR_CROP_MIN_RATIO);
  const floored = Math.min(shortEdge, raw);
  return Math.max(floored, Math.min(shortEdge, 1));
}

export function isValidAvatarCropState(
  image: AvatarImageSize,
  state: AvatarCropState | null | undefined,
): state is AvatarCropState {
  if (!state) return false;
  const { x, y, size } = state;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(size)) return false;
  const shortEdge = Math.min(image.width, image.height);
  const minSize = minAvatarCropSize(image);
  if (size < minSize - EPS || size > shortEdge + EPS) return false;
  if (x < -EPS || y < -EPS) return false;
  if (x + size > image.width + EPS) return false;
  if (y + size > image.height + EPS) return false;
  return true;
}

export function clampAvatarCropState(image: AvatarImageSize, state: AvatarCropState): AvatarCropState {
  assertValidAvatarImageSize(image);
  const shortEdge = Math.min(image.width, image.height);
  const minSize = minAvatarCropSize(image);
  const rawSize = Number.isFinite(state.size) ? state.size : minSize;
  const size = clamp(rawSize, minSize, shortEdge);
  const rawX = Number.isFinite(state.x) ? state.x : 0;
  const rawY = Number.isFinite(state.y) ? state.y : 0;
  const x = normalizeZero(clamp(rawX, 0, Math.max(0, image.width - size)));
  const y = normalizeZero(clamp(rawY, 0, Math.max(0, image.height - size)));
  return { x, y, size };
}

function clampImagePoint(image: AvatarImageSize, point: AvatarCropPoint): AvatarCropPoint {
  return {
    x: clamp(Number.isFinite(point.x) ? point.x : 0, 0, image.width),
    y: clamp(Number.isFinite(point.y) ? point.y : 0, 0, image.height),
  };
}

/**
 * Build a strict 1:1 crop from a drag in source-image pixel coordinates.
 * Supports all four quadrants. Returns `null` when the pulled square is smaller than the minimum size.
 */
export function createAvatarCropFromDrag(
  image: AvatarImageSize,
  start: AvatarCropPoint,
  current: AvatarCropPoint,
): AvatarCropState | null {
  assertValidAvatarImageSize(image);
  const s = clampImagePoint(image, start);
  const c = clampImagePoint(image, current);
  const dirX = c.x < s.x ? -1 : 1;
  const dirY = c.y < s.y ? -1 : 1;
  const rawSize = Math.max(Math.abs(c.x - s.x), Math.abs(c.y - s.y));
  const maxX = dirX > 0 ? image.width - s.x : s.x;
  const maxY = dirY > 0 ? image.height - s.y : s.y;
  const size = Math.min(rawSize, maxX, maxY);
  if (size < minAvatarCropSize(image)) return null;
  const x = normalizeZero(dirX > 0 ? s.x : s.x - size);
  const y = normalizeZero(dirY > 0 ? s.y : s.y - size);
  return { x, y, size };
}

export function createCenteredAvatarCrop(
  image: AvatarImageSize,
  ratio = 0.75,
): AvatarCropState {
  assertValidAvatarImageSize(image);
  const shortEdge = Math.min(image.width, image.height);
  const minSize = minAvatarCropSize(image);
  const safeRatio = Number.isFinite(ratio) ? clamp(ratio, 0.05, 1) : 0.75;
  const size = clamp(Math.round(shortEdge * safeRatio), minSize, shortEdge);
  return {
    x: normalizeZero((image.width - size) / 2),
    y: normalizeZero((image.height - size) / 2),
    size,
  };
}

export function toPersistedAvatarCropState(
  state: AvatarCropState,
  image: AvatarImageSize,
): PersistedAvatarCropState {
  assertValidAvatarImageSize(image);
  const clamped = clampAvatarCropState(image, state);
  return {
    x: Math.round(clamped.x * 100) / 100,
    y: Math.round(clamped.y * 100) / 100,
    size: Math.round(clamped.size * 100) / 100,
    imageWidth: Math.round(image.width),
    imageHeight: Math.round(image.height),
  };
}

export function parsePersistedAvatarCropState(value: unknown): PersistedAvatarCropState | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { x, y, size, imageWidth, imageHeight } = record;
  if (typeof x !== 'number' || typeof y !== 'number' || typeof size !== 'number'
    || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(size)
    || x < 0 || y < 0 || size <= 0 || size > 100_000 || x > 100_000 || y > 100_000) {
    return null;
  }
  if (imageWidth === undefined && imageHeight === undefined) {
    const inferredEdge = Math.max(x + size, y + size);
    return { x, y, size, imageWidth: inferredEdge, imageHeight: inferredEdge };
  }
  if (typeof imageWidth !== 'number' || typeof imageHeight !== 'number'
    || !Number.isFinite(imageWidth) || !Number.isFinite(imageHeight)
    || imageWidth <= 0 || imageHeight <= 0 || imageWidth > 100_000 || imageHeight > 100_000
    || x + size > imageWidth + 0.01 || y + size > imageHeight + 0.01) {
    return null;
  }
  return { x, y, size, imageWidth, imageHeight };
}

export function scalePersistedAvatarCropState(
  saved: PersistedAvatarCropState,
  targetImage: AvatarImageSize,
): AvatarCropState {
  assertValidAvatarImageSize(targetImage);
  const scaleX = saved.imageWidth > 0 ? targetImage.width / saved.imageWidth : 1;
  const scaleY = saved.imageHeight > 0 ? targetImage.height / saved.imageHeight : 1;
  const scaleSize = Math.min(scaleX, scaleY);
  return clampAvatarCropState(targetImage, {
    x: saved.x * scaleX,
    y: saved.y * scaleY,
    size: saved.size * scaleSize,
  });
}

export function avatarCropCornerPoint(
  state: AvatarCropState,
  corner: AvatarCropCorner,
): AvatarCropPoint {
  switch (corner) {
    case 'nw':
      return { x: state.x, y: state.y };
    case 'ne':
      return { x: state.x + state.size, y: state.y };
    case 'sw':
      return { x: state.x, y: state.y + state.size };
    case 'se':
      return { x: state.x + state.size, y: state.y + state.size };
  }
}

export function moveAvatarCrop(
  image: AvatarImageSize,
  state: AvatarCropState,
  delta: AvatarCropPoint,
): AvatarCropState {
  assertValidAvatarImageSize(image);
  const shortEdge = Math.min(image.width, image.height);
  const minSize = minAvatarCropSize(image);
  const size = clamp(Number.isFinite(state.size) ? state.size : minSize, minSize, shortEdge);
  const dx = Number.isFinite(delta.x) ? delta.x : 0;
  const dy = Number.isFinite(delta.y) ? delta.y : 0;
  const x = normalizeZero(clamp((Number.isFinite(state.x) ? state.x : 0) + dx, 0, Math.max(0, image.width - size)));
  const y = normalizeZero(clamp((Number.isFinite(state.y) ? state.y : 0) + dy, 0, Math.max(0, image.height - size)));
  return { x, y, size };
}

type CornerGeometry = {
  anchorX: number;
  anchorY: number;
  dirX: 1 | -1;
  dirY: 1 | -1;
};

function cornerGeometry(state: AvatarCropState, corner: AvatarCropCorner): CornerGeometry {
  const left = state.x;
  const top = state.y;
  const right = state.x + state.size;
  const bottom = state.y + state.size;
  switch (corner) {
    case 'se':
      return { anchorX: left, anchorY: top, dirX: 1, dirY: 1 };
    case 'nw':
      return { anchorX: right, anchorY: bottom, dirX: -1, dirY: -1 };
    case 'ne':
      return { anchorX: left, anchorY: bottom, dirX: 1, dirY: -1 };
    case 'sw':
      return { anchorX: right, anchorY: top, dirX: -1, dirY: 1 };
  }
}

/**
 * Keep the diagonal anchor pinned while 1:1 resizing from the dragged corner.
 * The drag target projects onto a single scalar delta so inward/outward motion stays continuous.
 */
export function resizeAvatarCropFromCorner(
  image: AvatarImageSize,
  state: AvatarCropState,
  corner: AvatarCropCorner,
  target: AvatarCropPoint,
): AvatarCropState {
  assertValidAvatarImageSize(image);
  const base = clampAvatarCropState(image, state);
  const { anchorX, anchorY, dirX, dirY } = cornerGeometry(base, corner);
  const movingX = dirX > 0 ? anchorX + base.size : anchorX - base.size;
  const movingY = dirY > 0 ? anchorY + base.size : anchorY - base.size;
  const tx = Number.isFinite(target.x) ? target.x : movingX;
  const ty = Number.isFinite(target.y) ? target.y : movingY;
  const deltaX = (tx - movingX) * dirX;
  const deltaY = (ty - movingY) * dirY;
  const delta = (deltaX + deltaY) / 2;
  const availableX = dirX > 0 ? image.width - anchorX : anchorX;
  const availableY = dirY > 0 ? image.height - anchorY : anchorY;
  const maxSize = Math.max(0, Math.min(availableX, availableY));
  const minSize = minAvatarCropSize(image);
  const nextSize = clamp(base.size + delta, Math.min(minSize, maxSize), maxSize);
  const x = normalizeZero(dirX > 0 ? anchorX : anchorX - nextSize);
  const y = normalizeZero(dirY > 0 ? anchorY : anchorY - nextSize);
  return { x, y, size: nextSize };
}

export function scaleAvatarCropCentered(
  image: AvatarImageSize,
  state: AvatarCropState,
  deltaSize: number,
): AvatarCropState {
  assertValidAvatarImageSize(image);
  const base = clampAvatarCropState(image, state);
  const shortEdge = Math.min(image.width, image.height);
  const minSize = minAvatarCropSize(image);
  const cx = base.x + base.size / 2;
  const cy = base.y + base.size / 2;
  const delta = Number.isFinite(deltaSize) ? deltaSize : 0;
  const nextSize = clamp(base.size + delta, minSize, shortEdge);
  const x = normalizeZero(clamp(cx - nextSize / 2, 0, Math.max(0, image.width - nextSize)));
  const y = normalizeZero(clamp(cy - nextSize / 2, 0, Math.max(0, image.height - nextSize)));
  return { x, y, size: nextSize };
}

export function avatarCropBoxStyle(
  image: AvatarImageSize,
  state: AvatarCropState,
): { left: string; top: string; width: string; height: string } {
  const clamped = clampAvatarCropState(image, state);
  return {
    left: `${(clamped.x / image.width) * 100}%`,
    top: `${(clamped.y / image.height) * 100}%`,
    width: `${(clamped.size / image.width) * 100}%`,
    height: `${(clamped.size / image.height) * 100}%`,
  };
}

/**
 * Validates the selection and emits strictly in-bounds source-pixel rectangle for canvas drawing.
 */
export function computeAvatarSourceCropRect(
  image: AvatarImageSize,
  state: AvatarCropState,
): AvatarSourceCropRect {
  assertValidAvatarImageSize(image);
  if (!isValidAvatarCropState(image, state)) {
    throw new RangeError('头像裁切选区无效。');
  }
  const shortEdge = Math.min(image.width, image.height);
  const size = clamp(state.size, 0, shortEdge);
  const sx = normalizeZero(clamp(state.x, 0, Math.max(0, image.width - size)));
  const sy = normalizeZero(clamp(state.y, 0, Math.max(0, image.height - size)));
  return { sx, sy, size };
}

export function computeAvatarExportSize(
  sourceCropSize: number,
  maxEdge = AVATAR_CROP_EXPORT_MAX_EDGE,
): number {
  if (!Number.isFinite(sourceCropSize) || sourceCropSize <= 0) {
    throw new RangeError('裁切尺寸无效。');
  }
  if (!Number.isFinite(maxEdge) || maxEdge < 1) {
    throw new RangeError('导出尺寸上限无效。');
  }
  return Math.max(1, Math.min(Math.floor(maxEdge), Math.round(sourceCropSize)));
}

const SANITIZE_STEM_UNSAFE_CHARS = /[\\/:*?"<>|\x00-\x1F\x7F]/g;

function sanitizeAvatarFileStem(name: string): string {
  const stem = name
    .trim()
    .replace(/\.[^./\\]+$/, '')
    .replace(SANITIZE_STEM_UNSAFE_CHARS, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return stem || 'avatar';
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const ANIMATED_FREEZE_MAX_EDGE = 2048;

/**
 * Inspects file header bytes (or PNG chunk headers) to detect animated GIF, WebP, or APNG
 * so the cropper can freeze a single still frame shared by both preview and Canvas export.
 */
export function isAnimatedImageHeader(bytes: Uint8Array): boolean {
  if (bytes.length >= 4) {
    const tag0 = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (tag0 === 'GIF8') return true;
  }
  if (bytes.length >= 21) {
    const riff = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    const webp = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (riff === 'RIFF' && webp === 'WEBP' && chunk === 'VP8X') {
      return Boolean(bytes[20] & 0x02);
    }
  }
  if (bytes.length >= 8 && PNG_SIGNATURE.every((b, idx) => bytes[idx] === b)) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 8;
    for (let chunks = 0; offset + 12 <= bytes.length && chunks < 256; chunks++) {
      const length = view.getUint32(offset);
      const type = String.fromCharCode(bytes[offset + 4], bytes[offset + 5], bytes[offset + 6], bytes[offset + 7]);
      if (type === 'acTL') return true;
      if (type === 'IDAT' || !/^[A-Za-z]{4}$/.test(type)) return false;
      offset += 12 + length;
    }
  }
  return false;
}

async function fileMayBeAnimated(file: File, signal?: AbortSignal): Promise<boolean> {
  if (file.type === 'image/gif') return true;
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  signal?.throwIfAborted();
  if (isAnimatedImageHeader(head)) return true;
  if (head.length >= 8 && PNG_SIGNATURE.every((b, idx) => head[idx] === b)) {
    for (let offset = 8, chunks = 0; offset + 12 <= file.size && chunks < 256; chunks++) {
      signal?.throwIfAborted();
      const chunk = new Uint8Array(await file.slice(offset, offset + 8).arrayBuffer());
      if (chunk.length < 8) return false;
      const type = String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7]);
      if (type === 'acTL') return true;
      if (type === 'IDAT' || !/^[A-Za-z]{4}$/.test(type)) return false;
      offset += 12 + new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength).getUint32(0);
    }
  }
  return false;
}

async function loadImageFromUrl(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  const image = new Image();
  image.decoding = 'async';
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('无法读取这张图片，请选择有效的 JPG、PNG 或 WebP 图片。'));
  });
  image.src = url;
  if (typeof image.decode === 'function') {
    try {
      await image.decode();
    } catch {
      await loaded;
    }
  } else {
    await loaded;
  }
  signal?.throwIfAborted();
  if (!image.naturalWidth || !image.naturalHeight) {
    throw new Error('图片尺寸无效，无法进行头像裁切。');
  }
  return image;
}

async function freezeToStillFrame(
  image: HTMLImageElement,
  signal?: AbortSignal,
): Promise<{ url: string; image: HTMLImageElement } | null> {
  if (typeof document === 'undefined') return null;
  const scale = Math.min(1, ANIMATED_FREEZE_MAX_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));
  const canvas = document.createElement('canvas');
  let stillUrl: string | undefined;
  try {
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, width, height);
    const blob = await encodeCanvasBlob(canvas, 'image/png', undefined, signal);
    if (!blob) return null;
    stillUrl = URL.createObjectURL(blob);
    const stillImage = await loadImageFromUrl(stillUrl, signal);
    return { url: stillUrl, image: stillImage };
  } catch (error) {
    if (stillUrl) URL.revokeObjectURL(stillUrl);
    throw error;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function decodeAvatarSourceImage(file: File, signal?: AbortSignal): Promise<DecodedAvatarSource> {
  signal?.throwIfAborted();
  validateUploadImageInput(file);
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('当前浏览器环境不支持本地图片裁切。');
  }
  const animated = await fileMayBeAnimated(file, signal);
  const url = URL.createObjectURL(file);
  try {
    const image = await loadImageFromUrl(url, signal);
    if (animated) {
      const frozen = await freezeToStillFrame(image, signal);
      if (frozen) {
        URL.revokeObjectURL(url);
        return {
          file,
          url: frozen.url,
          width: frozen.image.naturalWidth,
          height: frozen.image.naturalHeight,
          image: frozen.image,
        };
      }
    }
    return { file, url, width: image.naturalWidth, height: image.naturalHeight, image };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function encodeCanvasBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
  signal?: AbortSignal,
): Promise<Blob | null> {
  signal?.throwIfAborted();
  const blob = await new Promise<Blob | null>(resolve => {
    canvas.toBlob(result => resolve(result), mimeType, quality);
  });
  signal?.throwIfAborted();
  return blob && blob.size > 0 ? blob : null;
}

const AVATAR_MIME_EXTENSION: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
};

export async function renderCroppedAvatarFile(
  source: Pick<DecodedAvatarSource, 'file' | 'image'>,
  state: AvatarCropState,
  signal?: AbortSignal,
): Promise<File> {
  signal?.throwIfAborted();
  if (typeof document === 'undefined') {
    throw new Error('当前环境不支持画布裁切。');
  }
  const imageSize: AvatarImageSize = {
    width: source.image.naturalWidth,
    height: source.image.naturalHeight,
  };
  if (!isValidAvatarCropState(imageSize, state)) {
    throw new RangeError('头像裁切选区无效，请重新框选 1:1 头像区域。');
  }
  const rect = computeAvatarSourceCropRect(imageSize, state);
  const exportSize = computeAvatarExportSize(rect.size);
  const canvas = document.createElement('canvas');
  try {
    canvas.width = exportSize;
    canvas.height = exportSize;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) throw new Error('无法创建头像裁切画布，请重试。');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source.image, rect.sx, rect.sy, rect.size, rect.size, 0, 0, exportSize, exportSize);

    let blob = await encodeCanvasBlob(canvas, 'image/png', undefined, signal);
    if (!blob || blob.size > accountAvatarMaxBytes) {
      blob = await encodeCanvasBlob(canvas, 'image/webp', 0.92, signal)
        ?? await encodeCanvasBlob(canvas, 'image/jpeg', 0.92, signal);
    }
    if (!blob || blob.size > accountAvatarMaxBytes) {
      throw new Error('裁切后的头像图片过大或无法编码，请重试。');
    }
    const ext = AVATAR_MIME_EXTENSION[blob.type] ?? 'png';
    const stem = sanitizeAvatarFileStem(source.file.name);
    return new File([blob], `${stem}-cropped.${ext}`, {
      type: blob.type || 'image/png',
      lastModified: Date.now(),
    });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
