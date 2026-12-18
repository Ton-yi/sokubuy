import { useCallback, useEffect, useRef, useState } from 'react';
import {
  captureImageElementAsPng, convertBlobToPng, copyFieldImageToClipboard, copyFieldImageUrlToClipboard,
} from '../../lib/field-image-clipboard.ts';

export type ViewerToast = { imageId: string; id: number; message: string; visible: boolean };
type ImageSource = {
  imageId: string;
  blob?: Blob;
  image: HTMLImageElement | null;
  /** A blob: or data: URL that can be re-read when the element cannot be captured. */
  readable?: string;
};

const TOAST_MS = 2000;

/** Clipboard actions plus the toast that reports their outcome. */
export function useViewerCopy() {
  const [toast, setToast] = useState<ViewerToast>();
  const sequence = useRef(0);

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

  const copyImage = useCallback(({ imageId, blob, image, readable }: ImageSource) => {
    // Start the clipboard write synchronously so the user activation still applies.
    void copyFieldImageToClipboard({
      blob,
      capturePng: async () => {
        const captured = await captureImageElementAsPng(image);
        if (captured || !readable) return captured;
        try {
          const response = await fetch(readable);
          return response.ok ? await convertBlobToPng(await response.blob()) : null;
        } catch {
          return null;
        }
      },
    }).then(result => show(imageId, result.ok ? '已复制图片' : '无法复制图片'));
  }, [show]);

  const copyUrl = useCallback((imageId: string, url: string) => {
    void copyFieldImageUrlToClipboard(url)
      .then(result => show(imageId, result.ok ? '已复制图片 URL' : '无法复制图片 URL'));
  }, [show]);

  return { toast, clearToast, copyImage, copyUrl };
}
