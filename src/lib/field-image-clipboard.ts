import { FIELD_MEDIA_LOCAL_URL_PREFIX } from './field-image-gallery.ts';

export type FieldImageClipboardResult = { ok: boolean; reason?: string };
export type FieldImageSaveResult =
  | { ok: true; outcome: 'shared' | 'downloaded' | 'cancelled' }
  | { ok: false; reason: string };
type ImageClipboard = { write?: (items: unknown[]) => Promise<void> };
type TextClipboard = { writeText?: (text: string) => Promise<void> };
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Local-only placeholders never point at a fetchable image. */
const placeholderPrefixes = [FIELD_MEDIA_LOCAL_URL_PREFIX, 'sokubuy-local://'];

function usableUrl(url: string | undefined): string | undefined {
  const value = url?.trim();
  if (!value || placeholderPrefixes.some(prefix => value.startsWith(prefix))) return undefined;
  return value;
}

const isEphemeralUrl = (url: string) => /^blob:/i.test(url);
const isInMemoryUrl = (url: string) => /^(blob|data):/i.test(url);
const isHttpUrl = (url: string) => /^https?:/i.test(url);
const MAX_FETCH_IMAGE_BYTES = 20 * 1024 * 1024;

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

/** Sniff common image container magic bytes when a response omits or masks Content-Type. */
export function detectImageMimeFromBytes(bytes: Uint8Array): string | undefined {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png';
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  return undefined;
}

async function normalizeImageBlobForSave(
  blob: Blob,
  convertToPng: (source: Blob) => Promise<Blob>,
): Promise<Blob | null> {
  const declared = blob.type.split(';')[0]?.trim().toLowerCase() ?? '';
  if (declared && declared in MIME_EXTENSIONS) {
    const canonical = declared === 'image/jpg' ? 'image/jpeg' : declared;
    return blob.type === canonical ? blob : new Blob([blob], { type: canonical });
  }
  try {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const detected = detectImageMimeFromBytes(head);
    if (detected) return new Blob([blob], { type: detected });
  } catch {
    // Fall through to PNG transcode if header bytes cannot be read.
  }
  try {
    return await convertToPng(blob);
  } catch {
    return null;
  }
}

/** Build a safe filename with an extension matching the blob MIME type. */
export function buildImageSaveFilename(label?: string, mimeType?: string): string {
  const normalizedMime = mimeType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const ext = MIME_EXTENSIONS[normalizedMime] ?? 'png';
  const cleaned = (label ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/\.+$/g, '');
  const base = cleaned
    .replace(/\.(?:jpe?g|png|webp|gif|avif)$/i, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'sokubuy-image';
  return `${base}.${ext}`;
}

/**
 * Fetch image bytes from candidate URLs, preferring in-memory blob/data URLs
 * and falling back to CORS fetch with `cache: 'no-store'` so non-CORS `<img>`
 * cache entries never poison cross-origin clipboard/save reads.
 */
export async function fetchFieldImageBlobFromUrls(
  urls: readonly (string | undefined)[],
  fetchImpl?: FetchLike,
  signal?: AbortSignal,
): Promise<Blob | null> {
  const fetcher = fetchImpl ?? (typeof fetch === 'function' ? (u, init) => fetch(u, init) : undefined);
  if (!fetcher) return null;
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const raw of urls) {
    const clean = usableUrl(raw);
    if (!clean || seen.has(clean)) continue;
    if (!isInMemoryUrl(clean) && !isHttpUrl(clean)) continue;
    seen.add(clean);
    if (isInMemoryUrl(clean)) ordered.unshift(clean);
    else ordered.push(clean);
  }
  for (const candidate of ordered) {
    if (signal?.aborted) return null;
    try {
      const init: RequestInit | undefined = isInMemoryUrl(candidate)
        ? (signal ? { signal } : undefined)
        : { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', ...(signal ? { signal } : {}) };
      const response = await fetcher(candidate, init);
      if (!response.ok) continue;
      const contentLength = Number(response.headers?.get('content-length'));
      if (Number.isFinite(contentLength) && contentLength > MAX_FETCH_IMAGE_BYTES) continue;
      const blob = await response.blob();
      if (!(blob.size > 0) || blob.size > MAX_FETCH_IMAGE_BYTES) continue;
      const mime = blob.type.split(';')[0]?.trim().toLowerCase() ?? '';
      if (mime && !mime.startsWith('image/') && mime !== 'application/octet-stream') continue;
      return blob;
    } catch {
      if (signal?.aborted) return null;
    }
  }
  return null;
}

function failure(error: unknown, fallback: string): FieldImageClipboardResult {
  if (error instanceof Error && error.name) return { ok: false, reason: error.message ? `${error.name}: ${error.message}` : error.name };
  return { ok: false, reason: fallback };
}

/** Keep a context menu fully inside the viewport, with a margin from each edge. */
export function clampImageContextMenuPosition(
  point: { x: number; y: number },
  menu: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 10,
): { x: number; y: number } {
  return {
    x: Math.max(margin, Math.min(point.x, viewport.width - menu.width - margin)),
    y: Math.max(margin, Math.min(point.y, viewport.height - menu.height - margin)),
  };
}

/** Prefer a durable address over an object URL that only lives in this tab. */
export function resolveCopyableFieldImageUrl(candidates: { directUrl?: string; displayUrl?: string; entryUrl?: string }): string | undefined {
  const direct = usableUrl(candidates.directUrl);
  if (direct && !isEphemeralUrl(direct)) return direct;
  const entry = usableUrl(candidates.entryUrl);
  if (entry && !isEphemeralUrl(entry)) return entry;
  return usableUrl(candidates.displayUrl) ?? entry ?? direct;
}

function drawToPng(source: CanvasImageSource, width: number, height: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (!(width > 0 && height > 0)) { reject(new Error('图片尺寸不可用。')); return; }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) { reject(new Error('无法创建画布。')); return; }
    context.drawImage(source, 0, 0, width, height);
    // A cross-origin image taints the canvas and toBlob throws a SecurityError.
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('无法生成 PNG 图片。')), 'image/png');
  });
}

function decodeImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法解码图片。'));
    image.src = url;
  });
}

/** Clipboard image writes are only reliably supported for image/png. */
export async function convertBlobToPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | undefined;
    try {
      bitmap = await createImageBitmap(blob);
      return await drawToPng(bitmap, bitmap.width, bitmap.height);
    } catch {
      // Some formats or browsers only decode through an image element.
    } finally {
      bitmap?.close();
    }
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = await decodeImage(objectUrl);
    return await drawToPng(image, image.naturalWidth, image.naturalHeight);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** Capture what the viewer already shows; a tainted cross-origin image resolves null. */
export async function captureImageElementAsPng(img: HTMLImageElement | null): Promise<Blob | null> {
  if (!img || !img.complete || !(img.naturalWidth > 0 && img.naturalHeight > 0)) return null;
  try {
    return await drawToPng(img, img.naturalWidth, img.naturalHeight);
  } catch {
    return null;
  }
}

function defaultImageClipboard(): ImageClipboard | undefined {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  if (!clipboard || typeof clipboard.write !== 'function') return undefined;
  return { write: items => clipboard.write(items as ClipboardItem[]) };
}

async function resolvePngBlob(options: {
  blob?: Blob;
  convertToPng?: (blob: Blob) => Promise<Blob>;
  capturePng?: () => Promise<Blob | null>;
}): Promise<Blob | null> {
  let png: Blob | null = null;
  const { blob } = options;
  if (blob && blob.type === 'image/png') return blob;
  if (blob) {
    try { png = await (options.convertToPng ?? convertBlobToPng)(blob); }
    catch { png = null; }
  }
  if (!png) png = (await options.capturePng?.()) ?? null;
  return png;
}

export async function copyFieldImageToClipboard(options: {
  blob?: Blob;
  convertToPng?: (blob: Blob) => Promise<Blob>;
  capturePng?: () => Promise<Blob | null>;
  clipboard?: ImageClipboard;
  createClipboardItem?: (data: Record<string, Blob>) => unknown;
}): Promise<FieldImageClipboardResult> {
  const clipboard = options.clipboard ?? defaultImageClipboard();
  if (!clipboard || typeof clipboard.write !== 'function') return { ok: false, reason: 'clipboard-unsupported' };
  const createClipboardItem = options.createClipboardItem
    ?? (typeof ClipboardItem === 'function' ? (data: Record<string, Blob>) => new ClipboardItem(data) : undefined);
  if (!createClipboardItem) return { ok: false, reason: 'clipboard-unsupported' };
  try {
    const { blob } = options;
    // Fast synchronous PNG path: zero await before clipboard.write.
    if (blob && blob.type === 'image/png') {
      await clipboard.write([createClipboardItem({ 'image/png': blob })]);
      return { ok: true };
    }
    // With native ClipboardItem, pass a Promise<Blob> synchronously so Safari/WebKit
    // retains transient user activation while JPEG/WebP decoding or canvas capture runs.
    if (!options.createClipboardItem && typeof ClipboardItem === 'function') {
      const pngPromise = resolvePngBlob(options).then(resolved => {
        if (!resolved) throw new Error('image-unavailable');
        return resolved;
      });
      let item: ClipboardItem | undefined;
      try {
        item = new ClipboardItem({ 'image/png': pngPromise });
      } catch {
        // Older Chromium/WebView builds reject Promise values in ClipboardItem; fall back to awaiting first.
        const png = await pngPromise;
        item = new ClipboardItem({ 'image/png': png });
      }
      await clipboard.write([item]);
      return { ok: true };
    }
    const png = await resolvePngBlob(options);
    if (!png) return { ok: false, reason: 'image-unavailable' };
    await clipboard.write([createClipboardItem({ 'image/png': png })]);
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && error.message === 'image-unavailable') {
      return { ok: false, reason: 'image-unavailable' };
    }
    return failure(error, 'clipboard-write-failed');
  }
}

function copyTextWithTextarea(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const active = document.activeElement;
  // A modal dialog makes the rest of the page inert, so stay inside it.
  const host = (active instanceof Element && active.closest('dialog[open]')) || document.body;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  host.append(textarea);
  try {
    textarea.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (active instanceof HTMLElement || active instanceof SVGElement) active.focus({ preventScroll: true });
  }
}

export async function copyFieldImageUrlToClipboard(url: string | undefined, clipboard?: TextClipboard): Promise<FieldImageClipboardResult> {
  const text = url?.trim();
  if (!text) return { ok: false, reason: 'url-unavailable' };
  try {
    if (clipboard) {
      if (typeof clipboard.writeText !== 'function') return { ok: false, reason: 'clipboard-unsupported' };
      await clipboard.writeText(text);
      return { ok: true };
    }
    const system = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
    if (system && typeof system.writeText === 'function') {
      await system.writeText(text);
      return { ok: true };
    }
    return copyTextWithTextarea(text) ? { ok: true } : { ok: false, reason: 'clipboard-unsupported' };
  } catch (error) {
    return failure(error, 'clipboard-write-failed');
  }
}

function triggerBlobDownload(blob: Blob, filename: string): boolean {
  if (typeof document === 'undefined' || !document.body || typeof URL.createObjectURL !== 'function') return false;
  const objectUrl = URL.createObjectURL(blob);
  const host = document.querySelector('dialog[open]') ?? document.body;
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  host.append(anchor);
  try {
    anchor.click();
    return true;
  } catch {
    return false;
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
  }
}

/**
 * Save an image to the phone album: prefers Web Share with files (opens iOS Share Sheet
 * where "Save Image" writes directly to Photos), and falls back to a file download
 * (Android Chrome indexes downloaded images directly into Gallery/Photos).
 */
export async function saveFieldImageToAlbum(options: {
  blob?: Blob;
  label?: string;
  fetchBlob?: () => Promise<Blob | null>;
  capturePng?: () => Promise<Blob | null>;
  convertToPng?: (blob: Blob) => Promise<Blob>;
  share?: (data: ShareData) => Promise<void>;
  canShare?: (data?: ShareData) => boolean;
  downloadBlob?: (blob: Blob, filename: string) => boolean;
}): Promise<FieldImageSaveResult> {
  let rawBlob = options.blob && options.blob.size > 0 ? options.blob : null;
  if (!rawBlob && options.fetchBlob) {
    try { rawBlob = await options.fetchBlob(); }
    catch { rawBlob = null; }
  }
  if (!rawBlob && options.capturePng) {
    try { rawBlob = await options.capturePng(); }
    catch { rawBlob = null; }
  }
  if (!rawBlob || !(rawBlob.size > 0)) return { ok: false, reason: 'image-unavailable' };

  const blob = await normalizeImageBlobForSave(rawBlob, options.convertToPng ?? convertBlobToPng);
  if (!blob || !(blob.size > 0)) return { ok: false, reason: 'image-unavailable' };

  const filename = buildImageSaveFilename(options.label, blob.type);
  const shareFn = options.share
    ?? (typeof navigator !== 'undefined' && typeof navigator.share === 'function' ? data => navigator.share(data) : undefined);
  const canShareFn = options.canShare
    ?? (typeof navigator !== 'undefined' && typeof navigator.canShare === 'function' ? data => navigator.canShare(data) : undefined);

  // Only invoke Web Share when `canShare({ files })` explicitly confirms file-sharing support;
  // probing with `title` or omitting `canShare` can open a text-only share sheet on browsers without file share.
  if (shareFn && canShareFn && typeof File === 'function') {
    const file = new File([blob], filename, { type: blob.type || 'image/png' });
    let shareSupported = false;
    try { shareSupported = canShareFn({ files: [file] }); }
    catch { shareSupported = false; }
    if (shareSupported) {
      const shareData: ShareData = { files: [file], ...(options.label?.trim() ? { title: options.label.trim() } : {}) };
      try {
        await shareFn(shareData);
        return { ok: true, outcome: 'shared' };
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') return { ok: true, outcome: 'cancelled' };
        // Fall back to direct download if Web Share is rejected (e.g. expired user activation).
      }
    }
  }

  const download = options.downloadBlob ?? triggerBlobDownload;
  return download(blob, filename) ? { ok: true, outcome: 'downloaded' } : { ok: false, reason: 'download-unsupported' };
}
