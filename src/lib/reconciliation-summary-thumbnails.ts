import {
  fetchFieldImageBlob, fieldExternalImageAge, fieldImageBytes, fieldImageResourceKey, fieldPrivateImageAge,
  type FieldImageScope,
} from './field-image-bytes.ts';
import { signFieldMediaPaths } from './field-media-cache.ts';
import { FIELD_MEDIA_LOCAL_URL_PREFIX } from './field-image-gallery.ts';
import type { SummaryImageRow } from './reconciliation-summary-image.ts';

export interface SummaryThumbnailSource {
  path?: string;
  url?: string;
}

export interface SummaryLoadedThumbnail {
  key: string;
  bitmap: CanvasImageSource;
  width: number;
  height: number;
  dispose: () => void;
}

const bucket = 'stallrun-demand-images';
const timeoutMs = 4000;
// Covers render at up to ~104x120 logical px (208x240 at 2x DPR); cap retained bitmaps to avoid mobile OOM.
const MAX_THUMBNAIL_SIDE_PX = 280;

function targetThumbnailSize(srcWidth: number, srcHeight: number) {
  const longest = Math.max(srcWidth, srcHeight);
  if (longest <= MAX_THUMBNAIL_SIDE_PX || longest <= 0) return { width: srcWidth, height: srcHeight, resized: false };
  const scale = MAX_THUMBNAIL_SIDE_PX / longest;
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
    resized: true,
  };
}

function drawToBoundedCanvas(source: CanvasImageSource, width: number, height: number): SummaryLoadedThumbnail | undefined {
  if (typeof document === 'undefined') return undefined;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) { canvas.width = 0; canvas.height = 0; return undefined; }
  ctx.drawImage(source, 0, 0, width, height);
  return {
    key: '',
    bitmap: canvas,
    width,
    height,
    dispose: () => { canvas.width = 0; canvas.height = 0; },
  };
}

// Shared byte reads and createImageBitmap cannot be cancelled by an individual consumer.
async function withDeadline<T>(parent: AbortSignal | undefined, run: (active: AbortSignal) => Promise<T>) {
  parent?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort(parent?.reason);
  parent?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const { signal } = controller;
  const stopped = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  try {
    return await Promise.race([stopped, run(signal)]);
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener('abort', cancel);
  }
}

async function readBlob(
  { path, url }: SummaryThumbnailSource, scope: FieldImageScope | null | undefined,
  signed: ReadonlyMap<string, string>, signal: AbortSignal,
): Promise<Blob | undefined> {
  if (path && scope) {
    const key = fieldImageResourceKey({ scope, bucket, path })!;
    return fieldImageBytes(scope.client).read(scope, key, fieldPrivateImageAge, async active => {
      const link = signed.get(path) ?? (await signFieldMediaPaths(scope, bucket, [path], active)).get(path);
      if (!link) throw new Error('Missing thumbnail URL');
      if (/^(data|blob):/i.test(link)) return { blob: await (await fetch(link, { signal: active })).blob(), retain: false };
      return fetchFieldImageBlob(link, active, false);
    }, undefined, undefined, { timeoutMs });
  }
  if (!url || url.startsWith(FIELD_MEDIA_LOCAL_URL_PREFIX)) return;
  if (/^(data:image\/|blob:)/i.test(url)) return (await fetch(url, { signal })).blob();
  if (scope) {
    const key = fieldImageResourceKey({ scope }, url);
    if (key) return fieldImageBytes(scope.client).read(scope, key, fieldExternalImageAge,
      active => fetchFieldImageBlob(url, active, true), undefined, undefined, { timeoutMs });
  }
  const response = await fetch(url, { signal, mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (response.ok) return response.blob();
}

async function decode(key: string, blob: Blob, signal: AbortSignal): Promise<SummaryLoadedThumbnail | undefined> {
  if (typeof createImageBitmap === 'function') {
    try {
      const full = await createImageBitmap(blob);
      let handedOff = false;
      try {
        const { width, height, resized } = targetThumbnailSize(full.width, full.height);
        if (!resized) {
          handedOff = true;
          return { key, bitmap: full, width: full.width, height: full.height, dispose: () => full.close() };
        }
        try {
          const small = await createImageBitmap(full, { resizeWidth: width, resizeHeight: height, resizeQuality: 'medium' });
          return { key, bitmap: small, width: small.width, height: small.height, dispose: () => small.close() };
        } catch {
          const canvasThumb = drawToBoundedCanvas(full, width, height);
          if (canvasThumb) return { ...canvasThumb, key };
        }
      } finally {
        if (!handedOff) full.close();
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  if (typeof Image === 'undefined') return;
  const img = new Image();
  const url = URL.createObjectURL(blob);
  try {
    await new Promise<void>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      img.onload = () => resolve();
      img.onerror = reject;
      img.src = url;
    });
    const { width, height, resized } = targetThumbnailSize(img.naturalWidth, img.naturalHeight);
    if (resized) {
      const canvasThumb = drawToBoundedCanvas(img, width, height);
      if (canvasThumb) {
        img.src = '';
        return { ...canvasThumb, key };
      }
    }
    return { key, bitmap: img, width: img.naturalWidth, height: img.naturalHeight, dispose: () => { img.src = ''; } };
  } finally {
    img.onload = img.onerror = null;
    URL.revokeObjectURL(url);
  }
}

export async function loadSummaryBoothThumbnails(
  rows: readonly SummaryImageRow[], scope?: FieldImageScope | null, signal?: AbortSignal,
): Promise<Map<string, SummaryLoadedThumbnail>> {
  signal?.throwIfAborted();
  const sources = new Map<string, SummaryThumbnailSource>();
  const paths = new Set<string>();
  for (const row of rows) {
    const path = row.boothThumbnail?.path?.trim();
    const url = row.boothThumbnail?.url?.trim();
    if (!path && !url) continue;
    const key = row.boothKey ?? JSON.stringify([row.dayLabel ?? '', row.venueName ?? '', row.hallName ?? '', row.boothCode]);
    if (sources.has(key)) continue;
    sources.set(key, { path, url });
    if (path) paths.add(path);
  }

  let signed = new Map<string, string>();
  if (scope && paths.size) {
    try {
      signed = await withDeadline(signal, active => signFieldMediaPaths(scope, bucket, [...paths], active));
    } catch { /* Cached bytes may still be available offline. */ }
  }
  const loaded = new Map<string, SummaryLoadedThumbnail>();
  const queue = sources.entries();
  async function worker() {
    while (!signal?.aborted) {
      const next = queue.next();
      if (next.done) return;
      const [key, source] = next.value;
      try {
        await withDeadline(signal, async active => {
          const blob = await readBlob(source, scope, signed, active);
          if (!blob?.size || active.aborted) return;
          const thumb = await decode(key, blob, active);
          if (!thumb) return;
          if (active.aborted || !thumb.width || !thumb.height) thumb.dispose();
          else loaded.set(key, thumb);
        });
      } catch { /* A missing cover never prevents exporting the other rows. */ }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, sources.size) }, worker));
  if (signal?.aborted) {
    for (const thumb of loaded.values()) thumb.dispose();
    signal.throwIfAborted();
  }
  return loaded;
}
