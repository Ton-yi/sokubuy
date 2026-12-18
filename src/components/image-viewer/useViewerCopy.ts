import { useCallback, useEffect, useRef, useState } from 'react';
import {
  captureImageElementAsPng, convertBlobToPng, copyFieldImageToClipboard, copyFieldImageUrlToClipboard,
  fetchFieldImageBlobFromUrls, saveFieldImageToAlbum,
} from '../../lib/field-image-clipboard.ts';

export type ViewerToast = { imageId: string; id: number; message: string; visible: boolean };
type ImageSource = {
  imageId: string;
  label?: string;
  blob?: Blob;
  image: HTMLImageElement | null;
  /** Candidate URLs (blob:, data:, or CORS-capable http(s):) used when no blob is cached in memory. */
  sourceUrls: readonly (string | undefined)[];
  hasCopyableUrl?: boolean;
};
type PrefetchOptions = {
  /** Active when the context menu is open and the image has no in-memory blob yet. */
  active: boolean;
  key: string;
  hasBlob: boolean;
  urls: readonly (string | undefined)[];
};

const TOAST_MS = 2200;

function copyFailureMessage(reason: string | undefined, hasUrl: boolean): string {
  if (reason === 'clipboard-unsupported') return '当前浏览器不支持复制图片';
  if (reason?.startsWith('NotAllowedError')) return '浏览器未授权剪贴板写入';
  if (reason === 'image-unavailable' && hasUrl) return '受跨域限制无法复制图片，可复制图片 URL';
  return '无法复制图片';
}

/** Clipboard & mobile album-save actions plus the toast that reports their outcome. */
export function useViewerCopy(prefetch?: PrefetchOptions) {
  const [toast, setToast] = useState<ViewerToast>();
  const sequence = useRef(0);
  // Pre-warmed blob while the menu is open so iOS navigator.share and clipboard.write keep user activation.
  // Once an action claims an in-flight request, closing the menu transfers ownership instead of aborting it.
  const warmed = useRef<{ key: string; blob?: Blob; pending?: Promise<Blob | null>; claimed?: boolean }>(undefined);
  const prefetchUrlSig = prefetch ? JSON.stringify(prefetch.urls) : '';

  useEffect(() => {
    if (!prefetch?.active || !prefetch.key || prefetch.hasBlob) return;
    if (warmed.current?.key === prefetch.key && (warmed.current.blob || warmed.current.pending)) return;
    const controller = new AbortController();
    const urls: readonly (string | undefined)[] = JSON.parse(prefetchUrlSig);
    const entry: { key: string; blob?: Blob; pending?: Promise<Blob | null>; claimed?: boolean } = { key: prefetch.key };
    entry.pending = fetchFieldImageBlobFromUrls(urls, undefined, controller.signal).then(blob => {
      if (warmed.current === entry) warmed.current = { key: entry.key, blob: blob ?? undefined };
      return blob;
    });
    warmed.current = entry;
    return () => {
      if (entry.claimed) return;
      controller.abort();
      if (warmed.current === entry) warmed.current = undefined;
    };
  }, [prefetch?.active, prefetch?.key, prefetch?.hasBlob, prefetchUrlSig]);

  useEffect(() => {
    if (!toast?.visible) return;
    const { id } = toast;
    const timer = setTimeout(() => setToast(current => current?.id === id ? { ...current, visible: false } : current), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const show = useCallback((imageId: string, message: string) => {
    sequence.current += 1;
    setToast({ imageId, id: sequence.current, message, visible: true });
  }, []);

  const clearToast = useCallback(() => setToast(undefined), []);

  const resolveBlob = useCallback((key: string, directBlob: Blob | undefined, urls: readonly (string | undefined)[]) => {
    if (directBlob && directBlob.size > 0) return { syncBlob: directBlob, fetchBlob: async () => directBlob };
    const hit = warmed.current?.key === key ? warmed.current : undefined;
    if (hit?.blob) return { syncBlob: hit.blob, fetchBlob: async () => hit.blob ?? null };
    if (hit?.pending) hit.claimed = true;
    return {
      syncBlob: undefined,
      fetchBlob: async () => {
        const awaited = hit?.pending ? await hit.pending : null;
        if (awaited) return awaited;
        const fetched = await fetchFieldImageBlobFromUrls(urls);
        if (fetched) warmed.current = { key, blob: fetched };
        return fetched;
      },
    };
  }, []);

  const copyImage = useCallback(({ imageId, blob, image, sourceUrls, hasCopyableUrl }: ImageSource, key = imageId) => {
    const { syncBlob, fetchBlob } = resolveBlob(key, blob, sourceUrls);
    // Start the clipboard write synchronously so the user activation still applies.
    void copyFieldImageToClipboard({
      blob: syncBlob,
      capturePng: async () => {
        const captured = await captureImageElementAsPng(image);
        if (captured) return captured;
        const fetched = await fetchBlob();
        if (!fetched) return null;
        try { return await convertBlobToPng(fetched); }
        catch { return null; }
      },
    }).then(result => show(imageId, result.ok ? '已复制图片' : copyFailureMessage(result.reason, Boolean(hasCopyableUrl))));
  }, [resolveBlob, show]);

  const saveImage = useCallback(({ imageId, label, blob, image, sourceUrls, hasCopyableUrl }: ImageSource, key = imageId) => {
    const { syncBlob, fetchBlob } = resolveBlob(key, blob, sourceUrls);
    void saveFieldImageToAlbum({
      blob: syncBlob,
      label,
      fetchBlob,
      capturePng: () => captureImageElementAsPng(image),
    }).then(result => {
      if (result.ok) {
        if (result.outcome === 'shared') show(imageId, '已打开保存菜单');
        else if (result.outcome === 'downloaded') show(imageId, '已开始保存图片');
        return;
      }
      show(imageId, result.reason === 'image-unavailable' && hasCopyableUrl
        ? '受跨域限制无法保存图片，可复制图片 URL'
        : '无法保存图片');
    });
  }, [resolveBlob, show]);

  const copyUrl = useCallback((imageId: string, url: string) => {
    void copyFieldImageUrlToClipboard(url)
      .then(result => show(imageId, result.ok ? '已复制图片 URL' : '无法复制图片 URL'));
  }, [show]);

  return { toast, clearToast, copyImage, saveImage, copyUrl };
}
