import { FIELD_MEDIA_LOCAL_URL_PREFIX } from './field-image-gallery.ts';

export type FieldImageClipboardResult = { ok: boolean; reason?: string };
type ImageClipboard = { write?: (items: unknown[]) => Promise<void> };
type TextClipboard = { writeText?: (text: string) => Promise<void> };

/** Local-only placeholders never point at a fetchable image. */
const placeholderPrefixes = [FIELD_MEDIA_LOCAL_URL_PREFIX, 'sokubuy-local://'];

function usableUrl(url: string | undefined): string | undefined {
  const value = url?.trim();
  if (!value || placeholderPrefixes.some(prefix => value.startsWith(prefix))) return undefined;
  return value;
}

const isEphemeralUrl = (url: string) => /^blob:/i.test(url);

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
      await clipboard.write([new ClipboardItem({ 'image/png': pngPromise })]);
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
