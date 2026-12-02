import { accountAvatarMaxBytes } from './account-profile.ts';
import { validateUploadImageInput } from './upload-image.ts';

export const AVATAR_CROP_MIN_ZOOM = 1;
export const AVATAR_CROP_MAX_ZOOM = 5;
export const AVATAR_CROP_ZOOM_STEP = 0.01;
export const AVATAR_CROP_BUTTON_ZOOM_STEP = 0.25;
export const AVATAR_CROP_EXPORT_MAX_EDGE = 640;

export type AvatarImageSize = {
  width: number;
  height: number;
};

export type AvatarCropPoint = {
  x: number;
  y: number;
};

export type AvatarCropState = {
  zoom: number;
  /** Horizontal image-center offset in crop-viewport side units (1.0 = full crop side). */
  offsetX: number;
  /** Vertical image-center offset in crop-viewport side units (1.0 = full crop side). */
  offsetY: number;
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

export function createInitialAvatarCropState(): AvatarCropState {
  return { zoom: AVATAR_CROP_MIN_ZOOM, offsetX: 0, offsetY: 0 };
}

/**
 * Relative image dimensions at zoom = 1 so the shorter side exactly fills the 1:1 crop box.
 */
export function avatarCropBaseDimensions(image: AvatarImageSize): AvatarImageSize {
  assertValidAvatarImageSize(image);
  const shortEdge = Math.min(image.width, image.height);
  return {
    width: image.width / shortEdge,
    height: image.height / shortEdge,
  };
}

export function avatarCropPanLimits(image: AvatarImageSize, zoom: number): { maxOffsetX: number; maxOffsetY: number } {
  const base = avatarCropBaseDimensions(image);
  const safeZoom = clamp(Number.isFinite(zoom) ? zoom : AVATAR_CROP_MIN_ZOOM, AVATAR_CROP_MIN_ZOOM, AVATAR_CROP_MAX_ZOOM);
  return {
    maxOffsetX: Math.max(0, (base.width * safeZoom - 1) / 2),
    maxOffsetY: Math.max(0, (base.height * safeZoom - 1) / 2),
  };
}

export function clampAvatarCropState(image: AvatarImageSize, state: AvatarCropState): AvatarCropState {
  assertValidAvatarImageSize(image);
  const zoom = clamp(
    Number.isFinite(state.zoom) ? state.zoom : AVATAR_CROP_MIN_ZOOM,
    AVATAR_CROP_MIN_ZOOM,
    AVATAR_CROP_MAX_ZOOM,
  );
  const { maxOffsetX, maxOffsetY } = avatarCropPanLimits(image, zoom);
  const offsetX = normalizeZero(clamp(Number.isFinite(state.offsetX) ? state.offsetX : 0, -maxOffsetX, maxOffsetX));
  const offsetY = normalizeZero(clamp(Number.isFinite(state.offsetY) ? state.offsetY : 0, -maxOffsetY, maxOffsetY));
  return { zoom, offsetX, offsetY };
}

export function panAvatarCrop(
  image: AvatarImageSize,
  state: AvatarCropState,
  deltaPx: AvatarCropPoint,
  viewportSize: number,
): AvatarCropState {
  const current = clampAvatarCropState(image, state);
  if (!Number.isFinite(viewportSize) || viewportSize <= 0) return current;
  const dx = Number.isFinite(deltaPx.x) ? deltaPx.x / viewportSize : 0;
  const dy = Number.isFinite(deltaPx.y) ? deltaPx.y / viewportSize : 0;
  return clampAvatarCropState(image, {
    zoom: current.zoom,
    offsetX: current.offsetX + dx,
    offsetY: current.offsetY + dy,
  });
}

export function zoomAvatarCropCentered(
  image: AvatarImageSize,
  state: AvatarCropState,
  nextZoom: number,
): AvatarCropState {
  const current = clampAvatarCropState(image, state);
  const zoom = clamp(
    Number.isFinite(nextZoom) ? nextZoom : current.zoom,
    AVATAR_CROP_MIN_ZOOM,
    AVATAR_CROP_MAX_ZOOM,
  );
  const ratio = zoom / current.zoom;
  return clampAvatarCropState(image, {
    zoom,
    offsetX: current.offsetX * ratio,
    offsetY: current.offsetY * ratio,
  });
}

/**
 * Zoom while keeping the pixel under `fromAnchorPx` mapped to `toAnchorPx`.
 * Both anchor points are in CSS pixels relative to the square crop viewport's top-left corner.
 */
export function zoomAvatarCropAtPoint(
  image: AvatarImageSize,
  state: AvatarCropState,
  nextZoom: number,
  fromAnchorPx: AvatarCropPoint,
  toAnchorPx: AvatarCropPoint,
  viewportSize: number,
): AvatarCropState {
  const current = clampAvatarCropState(image, state);
  if (!Number.isFinite(viewportSize) || viewportSize <= 0) {
    return zoomAvatarCropCentered(image, current, nextZoom);
  }
  const zoom = clamp(
    Number.isFinite(nextZoom) ? nextZoom : current.zoom,
    AVATAR_CROP_MIN_ZOOM,
    AVATAR_CROP_MAX_ZOOM,
  );
  const ratio = zoom / current.zoom;
  const fromNormX = (Number.isFinite(fromAnchorPx.x) ? fromAnchorPx.x : viewportSize / 2) / viewportSize - 0.5;
  const fromNormY = (Number.isFinite(fromAnchorPx.y) ? fromAnchorPx.y : viewportSize / 2) / viewportSize - 0.5;
  const toNormX = (Number.isFinite(toAnchorPx.x) ? toAnchorPx.x : viewportSize / 2) / viewportSize - 0.5;
  const toNormY = (Number.isFinite(toAnchorPx.y) ? toAnchorPx.y : viewportSize / 2) / viewportSize - 0.5;
  return clampAvatarCropState(image, {
    zoom,
    offsetX: toNormX - (fromNormX - current.offsetX) * ratio,
    offsetY: toNormY - (fromNormY - current.offsetY) * ratio,
  });
}

export function computeWheelZoomMultiplier(deltaY: number, deltaMode = 0, ctrlKey = false): number {
  if (!Number.isFinite(deltaY) || deltaY === 0) return 1;
  const unitScale = deltaMode === 1 ? 16 : deltaMode === 2 ? 240 : 1;
  const pixels = clamp(deltaY * unitScale, -240, 240);
  const sensitivity = ctrlKey ? 0.008 : 0.0022;
  return Math.exp(-pixels * sensitivity);
}

/**
 * Maps the current 1:1 crop state to an exact in-bounds square rectangle in source image pixels.
 */
export function computeAvatarSourceCropRect(
  image: AvatarImageSize,
  state: AvatarCropState,
): AvatarSourceCropRect {
  const clamped = clampAvatarCropState(image, state);
  const shortEdge = Math.min(image.width, image.height);
  const size = clamp(shortEdge / clamped.zoom, 1, shortEdge);
  const scaledWidth = (image.width / shortEdge) * clamped.zoom;
  const scaledHeight = (image.height / shortEdge) * clamped.zoom;
  const normLeft = 0.5 - (0.5 + clamped.offsetX) / scaledWidth;
  const normTop = 0.5 - (0.5 + clamped.offsetY) / scaledHeight;
  const maxSx = Math.max(0, image.width - size);
  const maxSy = Math.max(0, image.height - size);
  return {
    sx: normalizeZero(clamp(normLeft * image.width, 0, maxSx)),
    sy: normalizeZero(clamp(normTop * image.height, 0, maxSy)),
    size,
  };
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

export function avatarCropImageStyle(
  image: AvatarImageSize,
  state: AvatarCropState,
  viewportSize: number,
): { width: string; height: string; transform: string } {
  const base = avatarCropBaseDimensions(image);
  const clamped = clampAvatarCropState(image, state);
  const safeViewport = Number.isFinite(viewportSize) && viewportSize > 0 ? viewportSize : 0;
  const tx = normalizeZero(clamped.offsetX * safeViewport);
  const ty = normalizeZero(clamped.offsetY * safeViewport);
  return {
    width: `${base.width * 100}%`,
    height: `${base.height * 100}%`,
    transform: `translate3d(calc(-50% + ${tx}px), calc(-50% + ${ty}px), 0) scale(${clamped.zoom})`,
  };
}

function sanitizeAvatarFileStem(name: string): string {
  const stem = name
    .trim()
    .replace(/\.[^./\\]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '-')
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
  // For PNG files, acTL may appear after large metadata chunks (e.g. iCCP/eXIf) before IDAT.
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
      // Freeze animated GIF/WebP/APNG to a single still frame so preview and exported crop match exactly.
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

    // Export lossless PNG first to avoid double lossy compression before `prepareAccountAvatar`
    // downsamples and encodes to the final 320px WebP avatar.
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
