import { hasHeicHeader, readRasterHeader } from './raster-header.ts';

const heicType = 'image/heic';
const extensions: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
};
const typesByExtension = new Map(Object.entries(extensions).map(([type, extension]) => [extension, type]));
typesByExtension.set('jpeg', 'image/jpeg');
typesByExtension.set('heif', heicType);
typesByExtension.set('heic', heicType);

function mimeFromMetadata(file: File) {
  if (Object.hasOwn(extensions, file.type)) return file.type;
  if (/^image\/hei[cf](?:-sequence)?$/.test(file.type)) return heicType;
  if (!file.type || file.type === 'application/octet-stream') {
    return typesByExtension.get(file.name.split('.').pop()?.toLowerCase() ?? '');
  }
}

function detectType(file: File, header: Uint8Array) {
  const tag = (offset: number) => String.fromCharCode(...header.subarray(offset, offset + 4));
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => header[i] === byte)) return 'image/png';
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return 'image/jpeg';
  if (tag(0) === 'RIFF' && tag(8) === 'WEBP') return 'image/webp';
  if (tag(0) === 'GIF8') return 'image/gif';
  if (hasHeicHeader(header)) return heicType;
  return mimeFromMetadata(file);
}

async function inspectStill(file: File, head: Uint8Array, signal?: AbortSignal) {
  if (file.type === 'image/jpeg' || file.type === heicType) return { opaque: true };
  if (file.type === 'image/webp') {
    const tag = String.fromCharCode(...head.subarray(12, 16));
    if (tag === 'VP8 ') return { opaque: true };
    if (tag === 'VP8L') return { opaque: head.length >= 25 && !(head[24] & 0x10) };
    if (tag === 'VP8X' && head.length >= 21 && !(head[20] & 2)) return { opaque: !(head[20] & 0x10) };
    return;
  }
  if (file.type !== 'image/png') return;
  let opaque = [0, 2, 3].includes(head[25]);
  // APNG's animation control chunk precedes the first image-data chunk.
  // Preserve files with unusually long metadata or malformed chunks rather than spending
  // an unbounded number of asynchronous reads trying to prove they are still images.
  for (let offset = 8, chunks = 0; offset + 12 <= file.size && chunks < 512; chunks++) {
    signal?.throwIfAborted();
    const chunk = new Uint8Array(await file.slice(offset, offset + 8).arrayBuffer());
    const type = String.fromCharCode(...chunk.subarray(4));
    if (type === 'acTL' || !/^[A-Za-z]{4}$/.test(type)) return;
    if (type === 'tRNS') opaque = false;
    if (type === 'IDAT') return { opaque };
    offset += 12 + new DataView(chunk.buffer).getUint32(0);
  }
}

export type ImageCompressionProfile = 'avatar' | 'ephemeral' | 'product' | 'catalog-hd' | 'map-master';

export const LONG_STRIP_ASPECT_RATIO = 2.4;
const MiB = 1024 * 1024;
export const IMAGE_COMPRESSION_PROFILES = {
  avatar: {
    maxLongEdge: 320, maxShortEdge: null, longStripMaxLongEdge: 320, maxPixels: 320 * 320,
    defaultMaxBytes: 5 * MiB, defaultQuality: 0.82, minQuality: 0.58, preferWebp: true, autoUpgradeTo: null, smallImageBytes: 0,
  },
  ephemeral: {
    maxLongEdge: 1280, maxShortEdge: 1080, longStripMaxLongEdge: 4096, maxPixels: 6 * MiB,
    defaultMaxBytes: 8 * MiB, defaultQuality: 0.78, minQuality: 0.56, preferWebp: true, autoUpgradeTo: 'catalog-hd', smallImageBytes: 256 * 1024,
  },
  product: {
    maxLongEdge: 1440, maxShortEdge: 1200, longStripMaxLongEdge: 6144, maxPixels: 8 * MiB,
    defaultMaxBytes: 10 * MiB, defaultQuality: 0.82, minQuality: 0.60, preferWebp: true, autoUpgradeTo: 'catalog-hd', smallImageBytes: 256 * 1024,
  },
  'catalog-hd': {
    maxLongEdge: 2400, maxShortEdge: 1600, longStripMaxLongEdge: 8192, maxPixels: 12 * MiB,
    defaultMaxBytes: 10 * MiB, defaultQuality: 0.80, minQuality: 0.62, preferWebp: true, autoUpgradeTo: null, smallImageBytes: 256 * 1024,
  },
  'map-master': {
    maxLongEdge: 12_288, maxShortEdge: null, longStripMaxLongEdge: 12_288, maxPixels: 128 * MiB,
    defaultMaxBytes: 20 * MiB, defaultQuality: 0.92, minQuality: 0.78, preferWebp: false, autoUpgradeTo: null, smallImageBytes: 20 * MiB,
  },
} as const;

export function computeUploadImageDimensions(width: number, height: number, profile: ImageCompressionProfile) {
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) throw new RangeError('图片尺寸无效。');
  const spec = IMAGE_COMPRESSION_PROFILES[profile];
  const longEdge = Math.max(width, height);
  const shortEdge = Math.min(width, height);
  const strip = spec.maxShortEdge !== null && longEdge / shortEdge >= LONG_STRIP_ASPECT_RATIO;
  const edgeCap = strip ? spec.longStripMaxLongEdge : spec.maxLongEdge;
  const scale = Math.min(1, edgeCap / longEdge, strip ? spec.maxShortEdge / shortEdge : 1, Math.sqrt(spec.maxPixels / (width * height)));
  let outWidth = Math.max(1, Math.min(edgeCap, Math.round(width * scale)));
  let outHeight = Math.max(1, Math.min(edgeCap, Math.round(height * scale)));
  if (outWidth * outHeight > spec.maxPixels) {
    outWidth = Math.max(1, Math.floor(width * scale));
    outHeight = Math.max(1, Math.min(Math.floor(height * scale), Math.floor(spec.maxPixels / outWidth)));
  }
  return { width: outWidth, height: outHeight, scaled: outWidth < width || outHeight < height,
    longStripProtected: strip && longEdge > spec.maxLongEdge && Math.max(outWidth, outHeight) > spec.maxLongEdge };
}

export function analyzeTextDensityRgba(data: Uint8ClampedArray, width: number, height: number) {
  if (width < 16 || height < 16 || data.length < width * height * 4) {
    return { denseText: false, edgeRatio: 0, flatRatio: 0, activeTileRatio: 0 };
  }
  const luminance = new Float32Array(width * height);
  for (let i = 0; i < luminance.length; i++) {
    const p = i * 4;
    luminance[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }
  let edges = 0, flats = 0, activeTiles = 0;
  // Analyze only pixels with both neighbors. Partition that rectangle into 8 × 8 nonempty tiles.
  for (let row = 0; row < 8; row++) {
    const top = Math.floor(row * (height - 1) / 8), bottom = Math.floor((row + 1) * (height - 1) / 8);
    for (let col = 0; col < 8; col++) {
      const left = Math.floor(col * (width - 1) / 8), right = Math.floor((col + 1) * (width - 1) / 8);
      let localEdges = 0, localFlats = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          const i = y * width + x;
          const dx = Math.abs(luminance[i] - luminance[i + 1]);
          const dy = Math.abs(luminance[i] - luminance[i + width]);
          if (dx >= 48 || dy >= 48) localEdges++;
          if (dx <= 8 && dy <= 8) localFlats++;
        }
      }
      const samples = (right - left) * (bottom - top);
      if (localEdges / samples >= 0.035 && localFlats / samples >= 0.35) activeTiles++;
      edges += localEdges;
      flats += localFlats;
    }
  }
  const samples = (width - 1) * (height - 1);
  const edgeRatio = edges / samples, flatRatio = flats / samples, activeTileRatio = activeTiles / 64;
  return { denseText: activeTileRatio >= 0.28 && edgeRatio >= 0.045 && flatRatio >= 0.42, edgeRatio, flatRatio, activeTileRatio };
}

function containsDenseText(source: HTMLImageElement) {
  const canvas = document.createElement('canvas');
  try {
    const scale = Math.min(1, 384 / Math.max(source.naturalWidth, source.naturalHeight));
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return analyzeTextDensityRgba(pixels.data, canvas.width, canvas.height).denseText;
  } catch {
    return false;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

const canvasWebpSupportCache = new WeakMap<object, Promise<boolean>>();

/**
 * Probes once per document whether `<canvas>.toBlob('image/webp')` actually exports WebP.
 * iOS Safari silently falls back to lossless PNG for unsupported MIME types, which turns every
 * photo encode into a multi-second PNG + JPEG double encode unless skipped upfront.
 */
function detectCanvasWebpSupport(): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  const doc = document;
  const cached = canvasWebpSupportCache.get(doc);
  if (cached) return cached;
  const probe = (async () => {
    let canvas: HTMLCanvasElement | undefined;
    try {
      canvas = doc.createElement('canvas');
    } catch {
      return { supported: false, cacheable: false };
    }
    if (!canvas || typeof canvas.toBlob !== 'function') {
      return { supported: false, cacheable: true };
    }
    canvas.width = 1;
    canvas.height = 1;
    try {
      const ctx = canvas.getContext?.('2d', { alpha: false });
      ctx?.fillRect?.(0, 0, 1, 1);
      const blob = await new Promise<Blob | null>(resolve => {
        try { canvas!.toBlob(resolve, 'image/webp'); }
        catch { resolve(null); }
      });
      if (!blob) return { supported: false, cacheable: false };
      return { supported: blob.size > 0 && blob.type === 'image/webp', cacheable: true };
    } catch {
      return { supported: false, cacheable: false };
    } finally {
      canvas.width = canvas.height = 0;
    }
  })();
  const result = probe.then(({ supported, cacheable }) => {
    if (!cacheable && canvasWebpSupportCache.get(doc) === result) {
      canvasWebpSupportCache.delete(doc);
    }
    return supported;
  });
  canvasWebpSupportCache.set(doc, result);
  return result;
}

async function encodeImage(source: HTMLImageElement, width: number, height: number, targetType: string, opaque: boolean,
  maxBytes: number, quality: number, minQuality: number, signal?: AbortSignal) {
  const canvas = document.createElement('canvas');
  try {
    async function toBlob(type: string) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
      signal?.throwIfAborted();
      return blob?.size ? blob : null;
    }
    async function encodeAtQuality() {
      const blob = await toBlob(targetType);
      if (targetType !== 'image/webp' || blob?.type === targetType) return blob;
      if (opaque) {
        const jpeg = await toBlob('image/jpeg');
        if (jpeg) return jpeg;
      }
      return blob ?? await toBlob('image/png');
    }
    for (;;) {
      signal?.throwIfAborted();
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { alpha: targetType !== 'image/jpeg' });
      let scale = 0.75;
      if (ctx) {
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(source, 0, 0, width, height);
        for (;;) {
          const encoded = await encodeAtQuality();
          if (!encoded) break;
          if (!Object.hasOwn(extensions, encoded.type)) throw new Error('无法编码图片。');
          if (encoded.size <= maxBytes || (width === 1 && height === 1)) return { encoded, width, height };
          if (quality > minQuality && encoded.type !== 'image/png') {
            quality = Math.max(minQuality, quality - 0.08);
            continue;
          }
          scale = Math.min(0.9, 0.95 * Math.sqrt(maxBytes / encoded.size));
          break;
        }
      }
      // Each retry strictly reduces the longer edge, including when only one dimension is still above 1.
      if (width === 1 && height === 1) throw new Error(ctx ? '无法编码图片。' : '无法创建图片画布。');
      width = Math.max(1, Math.floor(width * scale));
      height = Math.max(1, Math.floor(height * scale));
    }
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export type UploadImageOptions = {
  maxBytes?: number;
  profile?: ImageCompressionProfile;
  hd?: boolean;
  allowHeic?: boolean;
  preserveType?: boolean;
  quality?: number;
};

export type PreparedUploadImage = {
  file: File;
  requestedProfile: ImageCompressionProfile;
  effectiveProfile: ImageCompressionProfile;
  upgradedByTextDensity: boolean;
  longStripProtected: boolean;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  originalBytes: number;
};

const precompressionCache = new WeakMap<File, Map<string, Promise<PreparedUploadImage>>>();

const PRECOMPRESS_CONCURRENCY = 2;
let activePrecompressions = 0;
const waitingPrecompressions: (() => void)[] = [];

async function queuePrecompression(file: File, options: UploadImageOptions) {
  if (activePrecompressions < PRECOMPRESS_CONCURRENCY) activePrecompressions++;
  else await new Promise<void>(resolve => waitingPrecompressions.push(resolve));
  try {
    return await prepareUploadImageUncached(file, options);
  } finally {
    const next = waitingPrecompressions.shift();
    if (next) next(); // Transfer this slot directly to the oldest waiting file.
    else activePrecompressions--;
  }
}

function normalizedUploadOptionsKey(options: UploadImageOptions = {}): string {
  const requestedProfile = options.profile ?? 'product';
  const requested = IMAGE_COMPRESSION_PROFILES[requestedProfile];
  const maxBytes = options.maxBytes ?? requested.defaultMaxBytes;
  const effectiveHd = Boolean(options.hd && requested.autoUpgradeTo);
  const quality = options.quality !== undefined && Number.isFinite(options.quality) ? options.quality : null;
  return JSON.stringify([requestedProfile, maxBytes, effectiveHd, Boolean(options.allowHeic), Boolean(options.preserveType), quality]);
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      cause => { signal.removeEventListener('abort', onAbort); reject(cause); },
    );
  });
}

export function acceptsUploadImageType(type: string) {
  return !type || type === 'application/octet-stream' || type.startsWith('image/');
}

export function validateUploadImageInput(file: File) {
  if (!file.size) throw new Error('收到的图片文件为空。');
  if (!acceptsUploadImageType(file.type)) {
    throw new Error('请选择有效的图片文件。');
  }
}

async function prepareUploadImageUncached(file: File, options: UploadImageOptions = {}, signal?: AbortSignal): Promise<PreparedUploadImage> {
  signal?.throwIfAborted();
  if (!file.size) throw new Error('收到的图片文件为空。');
  const requestedProfile = options.profile ?? 'product';
  const requested = IMAGE_COMPRESSION_PROFILES[requestedProfile];
  const maxBytes = options.maxBytes ?? requested.defaultMaxBytes;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new RangeError('图片大小上限无效。');
  const maxSize = Math.round(maxBytes / MiB) + ' MiB';
  const header = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  const type = detectType(file, header);
  if (!type) throw new Error('无法识别可发送的图片格式（' + (file.type.slice(0, 80) || '浏览器未提供类型') + '）。');
  const input = file.type === type ? file : new File([file], file.name, { type, lastModified: file.lastModified });
  const original = options.preserveType && file.type ? file : input;
  const mustConvert = type === heicType && (!options.allowHeic || requestedProfile === 'map-master');
  const fits = original.size <= maxBytes;
  const map = requestedProfile === 'map-master';
  let effectiveProfile: ImageCompressionProfile = options.hd && requested.autoUpgradeTo ? requested.autoUpgradeTo : requestedProfile;
  let upgradedByTextDensity = false, longStripProtected = false;
  const raster = await readRasterHeader(input, header);
  // Zero denotes unknown dimensions for unchanged files without a readable raster header.
  let originalWidth = raster?.width ?? 0, originalHeight = raster?.height ?? 0;
  if (type === 'image/gif' && header.length >= 10) {
    const view = new DataView(header.buffer);
    originalWidth = view.getUint16(6, true);
    originalHeight = view.getUint16(8, true);
  }
  const result = (output = original, width = originalWidth, height = originalHeight): PreparedUploadImage => ({
    file: output, requestedProfile, effectiveProfile, upgradedByTextDensity, longStripProtected,
    width, height, originalWidth, originalHeight, originalBytes: file.size,
  });
  signal?.throwIfAborted();
  if (options.preserveType && type === heicType) {
    if (options.allowHeic && fits && !map) return result();
    throw new Error('当前上传无法保留这张 HEIC／HEIF 图片。');
  }
  if (!mustConvert && fits && requested.smallImageBytes > 0 && original.size <= requested.smallImageBytes &&
      (!map || (raster && !computeUploadImageDimensions(raster.width, raster.height, 'map-master').scaled))) return result();
  const still = await inspectStill(input, header, signal);
  signal?.throwIfAborted();
  const avatar = requestedProfile === 'avatar';
  const flattenAvatar = avatar && !still;
  let needsAvatarEncoding = flattenAvatar || (avatar && Math.max(originalWidth, originalHeight) > requested.maxLongEdge);
  if (still || avatar) {
    let url: string | undefined;
    try {
      const source = new Image();
      url = URL.createObjectURL(input);
      source.src = url;
      await source.decode();
      signal?.throwIfAborted();
      originalWidth = source.naturalWidth;
      originalHeight = source.naturalHeight;
      if (!options.hd && requested.autoUpgradeTo && Math.max(originalWidth, originalHeight) > requested.maxLongEdge && containsDenseText(source)) {
        effectiveProfile = requested.autoUpgradeTo;
        upgradedByTextDensity = true;
      }
      const spec = IMAGE_COMPRESSION_PROFILES[effectiveProfile];
      const dims = computeUploadImageDimensions(originalWidth, originalHeight, effectiveProfile);
      needsAvatarEncoding ||= avatar && dims.scaled;
      longStripProtected = dims.longStripProtected;
      // Some browsers subsample a large image during decode. Its original header still governs passthrough.
      const originalOverMapLimit = map && raster && computeUploadImageDimensions(raster.width, raster.height, 'map-master').scaled;
      if (!spec.preferWebp && !mustConvert && !originalOverMapLimit && !dims.scaled && fits) return result();
      let targetType = options.preserveType && !flattenAvatar ? original.type : 'image/webp';
      let skipUnsupportedWebpPreserve = false;
      if (targetType === 'image/webp') {
        const supportsWebp = await awaitWithSignal(detectCanvasWebpSupport(), signal);
        if (!supportsWebp) {
          if (options.preserveType && !flattenAvatar) {
            skipUnsupportedWebpPreserve = true;
          } else {
            targetType = (still?.opaque ?? false) ? 'image/jpeg' : 'image/png';
          }
        }
      }
      if (!skipUnsupportedWebpPreserve) {
        const quality = options.quality !== undefined && Number.isFinite(options.quality)
          ? Math.max(spec.minQuality, Math.min(1, options.quality)) : spec.defaultQuality;
        const { encoded, width, height } = await encodeImage(source, dims.width, dims.height, targetType, still?.opaque ?? false,
          maxBytes, quality, spec.minQuality, signal);
        signal?.throwIfAborted();
        if ((!options.preserveType || encoded.type === original.type) && encoded.size <= maxBytes &&
            (mustConvert || needsAvatarEncoding || originalOverMapLimit || encoded.size < original.size || !fits || (map && dims.scaled))) {
          const name = options.preserveType ? original.name : (file.name.replace(/\.[^.]+$/, '') || 'image') + '.' + extensions[encoded.type];
          return result(new File([encoded], name, { type: encoded.type, lastModified: file.lastModified }), width, height);
        }
      }
      if (needsAvatarEncoding || (map && dims.scaled)) throw new Error('无法将图片压缩到指定尺寸。');
    } catch (error) {
      signal?.throwIfAborted();
      if (needsAvatarEncoding) throw new Error('无法将这张图片转换为最长边 320 像素的静态头像。', { cause: error });
      if (mustConvert) throw new Error('当前浏览器无法读取这张 HEIC／HEIF 图片。');
      if (map || (avatar && typeof document !== 'undefined' && typeof Image !== 'undefined')) throw error;
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }
  if (!fits || mustConvert || map) throw new Error('图片超过 ' + maxSize + ' 或无法转换为可上传的格式。');
  return result();
}

/**
 * Starts background compression on file pick/paste/drop and caches the in-flight promise by
 * `(File, normalizedOptions)`. Failures are isolated (resolving `null`) and evicted from cache so
 * the final save path retries cleanly and reports real errors.
 */
export function precompressUploadImage(file: File, options: UploadImageOptions = {}): Promise<PreparedUploadImage | null> {
  if (!file.size || !acceptsUploadImageType(file.type)) return Promise.resolve(null);
  let key: string;
  try {
    const requestedProfile = options.profile ?? 'product';
    const maxBytes = options.maxBytes ?? IMAGE_COMPRESSION_PROFILES[requestedProfile].defaultMaxBytes;
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) return Promise.resolve(null);
    key = normalizedUploadOptionsKey(options);
  } catch {
    return Promise.resolve(null);
  }
  let byKey = precompressionCache.get(file);
  if (!byKey) {
    byKey = new Map<string, Promise<PreparedUploadImage>>();
    precompressionCache.set(file, byKey);
  }
  let task = byKey.get(key);
  if (!task) {
    const cacheForFile = byKey;
    const cacheKey = key;
    task = queuePrecompression(file, options);
    cacheForFile.set(cacheKey, task);
    void task.catch(() => {
      if (cacheForFile.get(cacheKey) === task) cacheForFile.delete(cacheKey);
    });
  }
  return task.catch(() => null);
}

export async function prepareUploadImageDetailed(file: File, options: UploadImageOptions = {}, signal?: AbortSignal): Promise<PreparedUploadImage> {
  signal?.throwIfAborted();
  if (file.size) {
    const requestedProfile = options.profile ?? 'product';
    const requested = IMAGE_COMPRESSION_PROFILES[requestedProfile];
    const maxBytes = options.maxBytes ?? requested?.defaultMaxBytes;
    if (requested && Number.isSafeInteger(maxBytes) && maxBytes > 0) {
      const key = normalizedUploadOptionsKey(options);
      const byKey = precompressionCache.get(file);
      const cached = byKey?.get(key);
      if (cached) {
        try {
          return await awaitWithSignal(cached, signal);
        } catch {
          signal?.throwIfAborted();
          if (byKey?.get(key) === cached) byKey.delete(key);
        }
      }
    }
  }
  return prepareUploadImageUncached(file, options, signal);
}

export async function prepareUploadImage(file: File, options: UploadImageOptions = {}, signal?: AbortSignal): Promise<File> {
  return (await prepareUploadImageDetailed(file, options, signal)).file;
}
