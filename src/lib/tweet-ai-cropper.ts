import { extractBoothInfoUrlFromPaste } from './booth-info-url.ts';
import {
  clampTweetAiCropBox,
  classifyAutofillSourceUrl,
  cropBoxToNormalizedRect,
  parseTweetAutofillUrl,
  type ClassifiedAutofillSourceUrl,
  type ParsedTweetAutofillUrl,
  type TweetAiCropBox,
  type TweetAiImageMimeType,
  type TweetAiManualImageInput,
} from './tweet-ai-autofill.ts';

export const DEFAULT_CROP_PADDING_RATIO = 0.04;
export const MIN_CROP_BOX_SPAN = 10;

export type CropDragHandle = 'move' | 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'e' | 'w';

const MAX_CROP_NORM = 1000;
const DEFAULT_CROP_MAX_EDGE = 1440;
const MAX_MANUAL_IMAGE_LONG_EDGE = 2048;
const MAX_MANUAL_PASSTHROUGH_BYTES = Math.round(2.5 * 1024 * 1024);
const MAX_MANUAL_TARGET_BYTES = Math.round(3.5 * 1024 * 1024);
const MAX_MANUAL_HARD_BYTES = 15 * 1024 * 1024;
const FLOAT_EPSILON = 1e-7;

const EXTENSION_BY_MIME: Readonly<Record<TweetAiImageMimeType, string>> = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
});

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function sniffStrictImageMime(bytes: Uint8Array): TweetAiImageMimeType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.length >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.length >= 12
    && bytes[0] === 0x52
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x46
    && bytes[8] === 0x57
    && bytes[9] === 0x45
    && bytes[10] === 0x42
    && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function sanitizeOutputStem(raw: string | undefined, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw
    .trim()
    .replace(/\.[^./\\]+$/, '')
    .replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return trimmed || fallback;
}

async function decodeImageElement(file: File, signal?: AbortSignal): Promise<{ image: HTMLImageElement; cleanup: () => void }> {
  signal?.throwIfAborted();
  if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('当前运行环境不支持本地图片解码。');
  }
  const url = URL.createObjectURL(file);
  const cleanup = () => {
    URL.revokeObjectURL(url);
  };
  try {
    const image = new Image();
    image.decoding = 'async';
    const loaded = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('无法读取图片文件，请确认图片格式有效。'));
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
      throw new Error('图片尺寸无效，无法进行裁切或识别。');
    }
    return { image, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

async function canvasToBlobAsync(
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

export function computePixelCropRect(
  box: TweetAiCropBox,
  imageWidth: number,
  imageHeight: number,
  paddingRatio: number = DEFAULT_CROP_PADDING_RATIO,
): { sx: number; sy: number; sw: number; sh: number } {
  if (
    typeof imageWidth !== 'number' || !Number.isFinite(imageWidth) || imageWidth <= 0
    || typeof imageHeight !== 'number' || !Number.isFinite(imageHeight) || imageHeight <= 0
  ) {
    throw new RangeError('图片尺寸无效。');
  }
  const imgW = Math.max(1, Math.round(imageWidth));
  const imgH = Math.max(1, Math.round(imageHeight));
  const rect = cropBoxToNormalizedRect(box, paddingRatio);

  const rawSx = Math.floor(rect.x * imgW + FLOAT_EPSILON);
  const rawSy = Math.floor(rect.y * imgH + FLOAT_EPSILON);
  const rawEx = Math.ceil((rect.x + rect.width) * imgW - FLOAT_EPSILON);
  const rawEy = Math.ceil((rect.y + rect.height) * imgH - FLOAT_EPSILON);

  const sx = clamp(rawSx, 0, imgW - 1);
  const sy = clamp(rawSy, 0, imgH - 1);
  const ex = clamp(rawEx, sx + 1, imgW);
  const ey = clamp(rawEy, sy + 1, imgH);

  return {
    sx,
    sy,
    sw: ex - sx,
    sh: ey - sy,
  };
}

export function applyCropBoxDrag(
  startBox: TweetAiCropBox,
  handle: CropDragHandle,
  dxNorm: number,
  dyNorm: number,
): TweetAiCropBox {
  const base = clampTweetAiCropBox(startBox) ?? {
    imageIndex: Number.isSafeInteger(startBox.imageIndex) && startBox.imageIndex >= 0 ? startBox.imageIndex : 0,
    xmin: 0,
    ymin: 0,
    xmax: MIN_CROP_BOX_SPAN,
    ymax: MIN_CROP_BOX_SPAN,
  };
  const dx = Number.isFinite(dxNorm) ? dxNorm : 0;
  const dy = Number.isFinite(dyNorm) ? dyNorm : 0;

  if (handle === 'move') {
    const spanX = base.xmax - base.xmin;
    const spanY = base.ymax - base.ymin;
    const nextXmin = Math.round(clamp(base.xmin + dx, 0, MAX_CROP_NORM - spanX));
    const nextYmin = Math.round(clamp(base.ymin + dy, 0, MAX_CROP_NORM - spanY));
    return {
      imageIndex: base.imageIndex,
      xmin: nextXmin,
      ymin: nextYmin,
      xmax: nextXmin + spanX,
      ymax: nextYmin + spanY,
    };
  }

  let { xmin, ymin, xmax, ymax } = base;
  if (handle === 'w' || handle === 'nw' || handle === 'sw') {
    xmin = Math.round(clamp(base.xmin + dx, 0, base.xmax - MIN_CROP_BOX_SPAN));
  }
  if (handle === 'e' || handle === 'ne' || handle === 'se') {
    xmax = Math.round(clamp(base.xmax + dx, base.xmin + MIN_CROP_BOX_SPAN, MAX_CROP_NORM));
  }
  if (handle === 'n' || handle === 'nw' || handle === 'ne') {
    ymin = Math.round(clamp(base.ymin + dy, 0, base.ymax - MIN_CROP_BOX_SPAN));
  }
  if (handle === 's' || handle === 'sw' || handle === 'se') {
    ymax = Math.round(clamp(base.ymax + dy, base.ymin + MIN_CROP_BOX_SPAN, MAX_CROP_NORM));
  }

  return {
    imageIndex: base.imageIndex,
    xmin,
    ymin,
    xmax,
    ymax,
  };
}

export function cropBoxFromPointerRect(
  imageIndex: number,
  startXNorm: number,
  startYNorm: number,
  endXNorm: number,
  endYNorm: number,
): TweetAiCropBox | null {
  if (!Number.isSafeInteger(imageIndex) || imageIndex < 0) return null;
  if (
    !Number.isFinite(startXNorm)
    || !Number.isFinite(startYNorm)
    || !Number.isFinite(endXNorm)
    || !Number.isFinite(endYNorm)
  ) {
    return null;
  }

  const xmin = Math.round(clamp(Math.min(startXNorm, endXNorm), 0, MAX_CROP_NORM));
  const xmax = Math.round(clamp(Math.max(startXNorm, endXNorm), 0, MAX_CROP_NORM));
  const ymin = Math.round(clamp(Math.min(startYNorm, endYNorm), 0, MAX_CROP_NORM));
  const ymax = Math.round(clamp(Math.max(startYNorm, endYNorm), 0, MAX_CROP_NORM));

  if (xmax - xmin < MIN_CROP_BOX_SPAN || ymax - ymin < MIN_CROP_BOX_SPAN) {
    return null;
  }

  return {
    imageIndex,
    xmin,
    ymin,
    xmax,
    ymax,
  };
}

export async function cropImageFileByBox(
  sourceFile: File,
  box: TweetAiCropBox,
  options?: {
    paddingRatio?: number;
    outputName?: string;
    maxEdge?: number;
    signal?: AbortSignal;
  },
): Promise<File> {
  const signal = options?.signal;
  signal?.throwIfAborted();

  const clamped = clampTweetAiCropBox(box);
  if (!clamped) {
    throw new RangeError('裁切区域坐标无效。');
  }
  if (typeof document === 'undefined') {
    throw new Error('当前运行环境不支持 Canvas 图片裁切。');
  }

  const { image, cleanup } = await decodeImageElement(sourceFile, signal);
  const canvas = document.createElement('canvas');
  try {
    const paddingRatio = options?.paddingRatio ?? DEFAULT_CROP_PADDING_RATIO;
    const { sx, sy, sw, sh } = computePixelCropRect(clamped, image.naturalWidth, image.naturalHeight, paddingRatio);

    const maxEdge = typeof options?.maxEdge === 'number' && Number.isFinite(options.maxEdge) && options.maxEdge >= 1
      ? Math.round(options.maxEdge)
      : DEFAULT_CROP_MAX_EDGE;
    const longEdge = Math.max(sw, sh);
    const scale = longEdge > maxEdge ? maxEdge / longEdge : 1;
    const dw = Math.max(1, Math.round(sw * scale));
    const dh = Math.max(1, Math.round(sh * scale));

    canvas.width = dw;
    canvas.height = dh;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('无法创建图片裁切画布。');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, sx, sy, sw, sh, 0, 0, dw, dh);

    let encoded = await canvasToBlobAsync(canvas, 'image/webp', 0.9, signal);
    if (!encoded || encoded.type !== 'image/webp') {
      encoded = await canvasToBlobAsync(canvas, 'image/png', undefined, signal);
    }
    if (!encoded) {
      throw new Error('无法生成单品裁切图片。');
    }

    const mimeType: TweetAiImageMimeType = encoded.type === 'image/webp' ? 'image/webp' : 'image/png';
    const stem = sanitizeOutputStem(options?.outputName ?? sourceFile.name, 'cropped-item');
    const fileName = `${stem}.${EXTENSION_BY_MIME[mimeType]}`;
    return new File([encoded], fileName, {
      type: mimeType,
      lastModified: Date.now(),
    });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    cleanup();
  }
}

export type ManualTweetImageEncodeOptions = { maxEdge?: number; preferWebp?: boolean; targetBytes?: number; quality?: number };

export async function fileToManualTweetImageInput(
  file: File,
  signal?: AbortSignal,
  maxOutputBytes = MAX_MANUAL_HARD_BYTES,
  options?: ManualTweetImageEncodeOptions,
): Promise<TweetAiManualImageInput> {
  signal?.throwIfAborted();
  if (!file || file.size <= 0) {
    throw new Error('收到的品书图片文件为空。');
  }

  const byteLimit = Math.min(MAX_MANUAL_HARD_BYTES, maxOutputBytes);
  const maxLongEdge = options?.maxEdge ?? MAX_MANUAL_IMAGE_LONG_EDGE;
  const targetBytes = Math.min(byteLimit, options?.targetBytes ?? MAX_MANUAL_TARGET_BYTES);
  const passthroughLimit = options ? targetBytes : Math.min(MAX_MANUAL_PASSTHROUGH_BYTES, byteLimit);
  const canUseCanvas = typeof document !== 'undefined'
    && typeof Image !== 'undefined'
    && typeof URL !== 'undefined'
    && typeof URL.createObjectURL === 'function';
  if (!canUseCanvas && file.size > byteLimit) {
    throw new Error('品书图片体积过大，请缩小后重试。');
  }
  // Large originals are decoded via object URL. Do not keep a second copy during encoding.
  const canPassThrough = !canUseCanvas || file.size <= passthroughLimit;
  const rawBytes = canPassThrough ? new Uint8Array(await file.arrayBuffer()) : null;
  signal?.throwIfAborted();
  const sniffedRaw = rawBytes && sniffStrictImageMime(rawBytes);
  const trimmedName = typeof file.name === 'string' && file.name.trim()
    ? file.name.trim().slice(0, 120)
    : undefined;

  if (!canUseCanvas) {
    if (!rawBytes || !sniffedRaw) {
      throw new Error('仅支持 JPEG、PNG 或 WebP 格式的品书图片。');
    }
    return {
      mimeType: sniffedRaw,
      dataBase64: bytesToBase64(rawBytes),
      ...(trimmedName ? { name: trimmedName } : {}),
    };
  }

  const { image, cleanup } = await decodeImageElement(file, signal);
  const canvas = document.createElement('canvas');
  try {
    const longEdge = Math.max(image.naturalWidth, image.naturalHeight);
    if (rawBytes && sniffedRaw && longEdge <= maxLongEdge && rawBytes.byteLength <= passthroughLimit) {
      return {
        mimeType: sniffedRaw,
        dataBase64: bytesToBase64(rawBytes),
        ...(trimmedName ? { name: trimmedName } : {}),
      };
    }

    const initialScale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
    let width = Math.max(1, Math.round(image.naturalWidth * initialScale));
    let height = Math.max(1, Math.round(image.naturalHeight * initialScale));
    let quality = typeof options?.quality === 'number' && Number.isFinite(options.quality)
      ? clamp(options.quality, 0.5, 1)
      : 0.88;

    const preferred = options?.preferWebp ? 'image/webp' : 'image/jpeg';
    const fallback = options?.preferWebp ? 'image/jpeg' : 'image/webp';
    for (let attempt = 0; attempt < (options ? 16 : 8); attempt += 1) {
      signal?.throwIfAborted();
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) {
        throw new Error('无法创建图片处理画布。');
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image, 0, 0, width, height);

      let encoded = await canvasToBlobAsync(canvas, preferred, quality, signal);
      if (encoded?.type !== preferred) {
        encoded = await canvasToBlobAsync(canvas, fallback, quality, signal);
      }
      if (!encoded || (options && encoded.type !== fallback && encoded.type !== preferred)) {
        encoded = await canvasToBlobAsync(canvas, 'image/png', undefined, signal);
      }
      if (!encoded) {
        throw new Error('无法编码品书图片，请更换图片后重试。');
      }

      const encodedBytes = new Uint8Array(await encoded.arrayBuffer());
      signal?.throwIfAborted();
      const sniffed = sniffStrictImageMime(encodedBytes);
      if (!sniffed) {
        throw new Error('仅支持 JPEG、PNG 或 WebP 格式的品书图片。');
      }

      if (encodedBytes.byteLength <= byteLimit
        && (encodedBytes.byteLength <= targetBytes || (width <= 640 && height <= 640))) {
        return {
          mimeType: sniffed,
          dataBase64: bytesToBase64(encodedBytes),
          ...(trimmedName ? { name: trimmedName } : {}),
        };
      }

      if (quality > 0.64 && sniffed !== 'image/png') {
        quality = Math.max(0.64, quality - 0.1);
      } else {
        width = Math.max(1, Math.round(width * 0.8));
        height = Math.max(1, Math.round(height * 0.8));
      }
    }

    throw new Error('品书图片体积过大，请缩小后重试。');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    cleanup();
  }
}

function normalizeNoteFragment(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function appendPurchaseLimitToNote(
  existingNote: string,
  purchaseLimitText: string | null | undefined,
  boothNotice?: string | null | undefined,
): string {
  const base = typeof existingNote === 'string' ? existingNote.trim() : '';
  const separator = base.includes('\n') ? '\n' : '；';
  const parts: string[] = base ? [base] : [];

  const hasFragment = (fragment: string): boolean => {
    const target = normalizeNoteFragment(fragment);
    if (!target) return true;
    const accumulated = normalizeNoteFragment(parts.join(' '));
    return accumulated.includes(target);
  };

  const limit = typeof purchaseLimitText === 'string' ? purchaseLimitText.trim() : '';
  if (limit && !hasFragment(limit)) {
    const strippedLimit = limit.replace(/^(?:限购|限購|购买限制|購入制限)\s*[:：]?\s*/i, '').trim();
    if (!strippedLimit || !hasFragment(strippedLimit)) {
      const formattedLimit = /^(?:限购|限購|购买限制|購入制限)/i.test(limit)
        ? limit
        : `限购：${limit}`;
      parts.push(formattedLimit);
    }
  }

  const notice = typeof boothNotice === 'string' ? boothNotice.trim() : '';
  if (notice && !hasFragment(notice)) {
    const strippedNotice = notice.replace(/^(?:摊位说明|攤位說明|全摊说明|注意事项|注意|限购|限購)\s*[:：]?\s*/i, '').trim();
    if (!strippedNotice || !hasFragment(strippedNotice)) {
      parts.push(notice);
    }
  }

  return parts.join(separator);
}

export function detectTweetUrlInText(text: string | null | undefined): ParsedTweetAutofillUrl | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const direct = parseTweetAutofillUrl(trimmed);
  if (direct) return direct;

  let remaining = trimmed;
  for (let attempt = 0; attempt < 10 && remaining; attempt += 1) {
    const extracted = extractBoothInfoUrlFromPaste(remaining);
    if (!extracted) return null;
    const parsed = parseTweetAutofillUrl(extracted.url);
    if (parsed) return parsed;
    if (extracted.remainingText === remaining) return null;
    remaining = extracted.remainingText;
  }

  return null;
}

export function detectPublicAutofillUrlInText(text: string | null | undefined): ClassifiedAutofillSourceUrl | null {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  const direct = classifyAutofillSourceUrl(trimmed);
  if (direct) return direct;

  let firstGeneric: ClassifiedAutofillSourceUrl | null = null;
  let remaining = trimmed;
  for (let attempt = 0; attempt < 10 && remaining; attempt += 1) {
    const extracted = extractBoothInfoUrlFromPaste(remaining);
    if (!extracted) break;
    const classified = classifyAutofillSourceUrl(extracted.url);
    if (classified) {
      if (classified.kind === 'tweet') return classified;
      if (!firstGeneric) firstGeneric = classified;
    }
    if (extracted.remainingText === remaining) break;
    remaining = extracted.remainingText;
  }

  return firstGeneric;
}

export function resolveCatalogUploadCheckboxState(options: {
  sourceImageCount: number;
  allowCatalogImageUpload: boolean;
  targetHasCatalogImages: boolean;
  userPreference: boolean | null;
}): { checked: boolean; disabled: boolean; reason: string | null } {
  if (options.targetHasCatalogImages) {
    return {
      checked: false,
      disabled: true,
      reason: '此摊位已有品书图，不重复追加',
    };
  }
  if (!options.allowCatalogImageUpload) {
    return {
      checked: false,
      disabled: true,
      reason: '当前规则或权限未开放补传摊位品书图',
    };
  }
  if (options.sourceImageCount <= 0) {
    return {
      checked: false,
      disabled: true,
      reason: '暂无可上传的品书原图',
    };
  }
  return {
    checked: options.userPreference ?? true,
    disabled: false,
    reason: null,
  };
}
