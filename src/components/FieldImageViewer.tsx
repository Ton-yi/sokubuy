import type { FieldImageResource } from '../lib/field-image-bytes.ts';
import FieldCachedImage, { type FieldCachedImageMedia } from './FieldCachedImage.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, Copy, Link2, RotateCw, X } from 'lucide-react';
import {
  captureImageElementAsPng, clampImageContextMenuPosition, convertBlobToPng, copyFieldImageToClipboard,
  copyFieldImageUrlToClipboard, resolveCopyableFieldImageUrl,
} from '../lib/field-image-clipboard.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { useFieldImageSource, type FieldImageGalleryEntry, type FieldImageGalleryKind } from '../lib/field-image-gallery.ts';
import { useFieldImageOrientation } from './useFieldImageOrientation.ts';
import { useFieldImageViewerGesture } from './useFieldImageViewerGesture.ts';
import './field-image-viewer.css';

export type ImageViewerEntry = { id: string; label: string; alt?: string; url?: string; loading?: boolean; failed?: boolean; resource?: FieldImageResource };
type ViewerSlide = ImageViewerEntry & { kind?: FieldImageGalleryKind };
type ImageLoader = (id: string, signal: AbortSignal) => Promise<Blob>;

type ViewerControls = {
  initialImageId?: string;
  initialCategory?: FieldImageGalleryKind;
  onClose: () => void;
  restoreTo?: HTMLElement | SVGElement | null;
};
type Props = ViewerControls & (
  | { scope: FieldTaskLocationScope; entries: readonly FieldImageGalleryEntry[]; loadImage?: never; onRetry?: never }
  | { scope?: never; entries: readonly ImageViewerEntry[]; loadImage?: ImageLoader; onRetry?: () => void }
);

type BlobRequest = { id: string; load: ImageLoader };
type BlobImage = { request: BlobRequest; url?: string; blob?: Blob };
type ResolvedMedia = FieldCachedImageMedia & { key: string };
type ContextMenu = { imageId: string; x: number; y: number };
type Toast = { imageId: string; id: number; message: string; visible: boolean };

const toastDurationMs = 2000;
const readableInMemory = (url: string | undefined): url is string => Boolean(url && /^(blob|data):/i.test(url));

function imageResourceKey(id: string, url: string | undefined) {
  return JSON.stringify([id, url]);
}

export default function FieldImageViewer(props: Props) {
  if (props.scope) return <DemandImageViewer {...props} />;
  return <ImageViewer {...props} />;
}

function DemandImageViewer({ scope, entries, ...controls }: ViewerControls & {
  scope: FieldTaskLocationScope;
  entries: readonly FieldImageGalleryEntry[];
}) {
  const { images, retry } = useFieldImageSource(scope, entries);
  return <ImageViewer {...controls} entries={images} onRetry={retry} />;
}

function ImageViewer({ entries, initialImageId, initialCategory, onClose, restoreTo, loadImage, onRetry }: ViewerControls & {
  entries: readonly ViewerSlide[];
  loadImage?: ImageLoader;
  onRetry?: () => void;
}) {
  const [selectedId, setSelectedId] = useState(initialImageId);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [failedLoads, setFailedLoads] = useState<ReadonlySet<string>>(() => new Set());
  const [dimensions, setDimensions] = useState<{ key: string; width: number; height: number }>();
  const [blobImage, setBlobImage] = useState<BlobImage>();
  const [blobRetry, setBlobRetry] = useState<{ id: string; attempt: number }>();
  const [resolvedMedia, setResolvedMedia] = useState<ResolvedMedia>();
  const [menu, setMenu] = useState<ContextMenu>();
  const [toast, setToast] = useState<Toast>();
  const imageRef = useRef<HTMLImageElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const toastSequence = useRef(0);
  // Set for a press that only dismisses the context menu, so it neither closes the viewer nor toggles chrome.
  const menuDismissPress = useRef(false);
  // Escape that closed the menu must not also close the dialog through its cancel event.
  const menuEscape = useRef(false);
  const { turn, frameStyle, viewportRef } = useFieldImageOrientation();
  const opener = useRef(restoreTo ?? document.activeElement);
  const selected = entries.find(image => image.id === selectedId)
    ?? (initialCategory && entries.find(image => image.kind === initialCategory)) ?? entries[0];
  const index = selected ? entries.indexOf(selected) : -1;
  const viewing = Boolean(selected);
  const attempt = blobRetry && blobRetry.id === selected?.id ? blobRetry.attempt : 0;
  const blobId = loadImage && selected && (!selected.url || attempt > 0) ? selected.id : undefined;
  const blobRequest = useMemo(() => blobId && loadImage ? { id: blobId, load: loadImage } : undefined, [blobId, attempt, loadImage]);
  const currentBlob = blobImage?.request === blobRequest ? blobImage : undefined;
  const url = blobRequest ? currentBlob?.url : selected?.url;
  const selectedKey = selected ? imageResourceKey(selected.id, url) : '';
  const unavailable = selected && !url && !blobRequest && !selected.loading;
  const selectedFailed = Boolean(selected?.failed || unavailable || (currentBlob && !url) || failedLoads.has(selectedKey));
  const media = resolvedMedia?.key === selectedKey ? resolvedMedia : undefined;
  const contextMenu = selected && menu?.imageId === selected.id ? menu : undefined;
  const shownToast = selected && toast?.imageId === selected.id ? toast : undefined;
  const copyableUrl = resolveCopyableFieldImageUrl({ directUrl: media?.directUrl, displayUrl: url, entryUrl: selected?.url });

  useEffect(() => {
    if (!blobRequest) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void blobRequest.load(blobRequest.id, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setBlobImage({ request: blobRequest, url: objectUrl, blob });
    }).catch(() => {
      if (!controller.signal.aborted) setBlobImage({ request: blobRequest });
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [blobRequest]);

  function switchImage(nextIndex: number) {
    const image = entries[nextIndex];
    if (!image) return;
    const focusedControl = document.activeElement;
    if ((nextIndex === 0 && focusedControl?.matches('.field-image-viewer__prev')) ||
        (nextIndex === entries.length - 1 && focusedControl?.matches('.field-image-viewer__next'))) {
      viewportRef.current?.focus({ preventScroll: true });
    }
    closeMenu();
    setToast(undefined);
    setSelectedId(image.id);
  }

  function closeMenu() {
    setMenu(undefined);
    // Keep keyboard focus inside the modal once the focused menu item disappears.
    if (menuRef.current?.contains(document.activeElement)) viewportRef.current?.focus({ preventScroll: true });
  }

  function closeMenuFromEscape() {
    // The dialog's cancel event for this same key press follows in this task; later close requests are honored.
    menuEscape.current = true;
    setTimeout(() => { menuEscape.current = false; }, 0);
    closeMenu();
  }

  function showToast(imageId: string, message: string) {
    toastSequence.current += 1;
    setToast({ imageId, id: toastSequence.current, message, visible: true });
  }

  const hideChrome = viewing && chromeHidden;
  const {
    surfaceRef, surfaceHandlers, imageStyle, emptyStatusStyle, viewerStyle, emptyDragging,
    measured, smoothTransition, rotateClockwise, resetZoom,
  } = useFieldImageViewerGesture({
    open: true,
    imageKey: selected?.id ?? '', imageSize: dimensions?.key === selectedKey ? dimensions : undefined,
    orientationTurn: turn,
    onTap: () => {
      if (menuDismissPress.current) { menuDismissPress.current = false; return; }
      setChromeHidden(hidden => !hidden);
    },
    onPrevious: () => switchImage(index - 1), onNext: () => switchImage(index + 1),
    onDismiss: onClose,
    onBackdropTap: () => {
      if (menuDismissPress.current) { menuDismissPress.current = false; return; }
      if (contextMenu) { closeMenu(); return; }
      onClose();
    },
    onContextMenu: event => {
      if (!selected) return;
      // macOS Ctrl+click is a primary-button press; its release must not dismiss the menu it opened.
      menuDismissPress.current = true;
      setMenu({ imageId: selected.id, x: event.clientX, y: event.clientY });
    },
  });

  function copyImage() {
    if (!selected || !measured || selectedFailed) return;
    const imageId = selected.id;
    const image = imageRef.current;
    const readable = [media?.displayUrl, url].find(readableInMemory);
    // Start the clipboard write synchronously so the user activation still applies.
    void copyFieldImageToClipboard({
      blob: currentBlob?.blob ?? media?.blob,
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
    }).then(result => showToast(imageId, result.ok ? '已复制图片' : '无法复制图片'));
  }

  function copyImageUrl() {
    if (!selected || !copyableUrl) return;
    const imageId = selected.id;
    void copyFieldImageUrlToClipboard(copyableUrl)
      .then(result => showToast(imageId, result.ok ? '已复制图片 URL' : '无法复制图片 URL'));
  }

  function rotateImage() {
    closeMenu();
    rotateClockwise();
  }

  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!contextMenu || !element) return;
    const { width, height } = element.getBoundingClientRect();
    const position = clampImageContextMenuPosition({ x: contextMenu.x, y: contextMenu.y }, { width, height },
      { width: window.innerWidth, height: window.innerHeight });
    // Written before paint and outside React's style prop, so re-renders keep the clamped spot.
    element.style.left = `${position.x}px`;
    element.style.top = `${position.y}px`;
    (element.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? element).focus({ preventScroll: true });
  }, [contextMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setMenu(undefined);
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [contextMenu]);

  useEffect(() => {
    if (!toast?.visible) return;
    const { id } = toast;
    const timer = setTimeout(() => setToast(current => current?.id === id ? { ...current, visible: false } : current), toastDurationMs);
    return () => clearTimeout(timer);
  }, [toast]);

  function menuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    event.stopPropagation();
    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])')];
    const position = items.findIndex(item => item === document.activeElement);
    let next: HTMLButtonElement | undefined;
    if (event.key === 'ArrowDown') next = items[position < 0 ? 0 : (position + 1) % items.length];
    else if (event.key === 'ArrowUp') next = position < 0 ? items.at(-1) : items[(position - 1 + items.length) % items.length];
    else if (event.key === 'Home') next = items[0];
    else if (event.key === 'End') next = items.at(-1);
    else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      if (event.key === 'Escape') closeMenuFromEscape();
      else closeMenu();
      return;
    } else return;
    event.preventDefault();
    next?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    const stage = viewportRef.current;
    if (!stage) return;
    stage.showModal();
    return () => stage.close();
  }, [viewportRef]);

  useLayoutEffect(() => {
    const stage = viewportRef.current;
    stage?.focus({ preventScroll: true });
  }, [hideChrome, viewing, viewportRef]);

  useEffect(() => {
    const previous = opener.current;
    return () => {
      if (previous?.isConnected && (previous instanceof HTMLElement || previous instanceof SVGElement)) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  function recordImageError(key: string) {
    setFailedLoads(previous => previous.has(key) ? previous : new Set(previous).add(key));
  }

  function reloadImages() {
    viewportRef.current?.focus({ preventScroll: true });
    setFailedLoads(new Set());
    if (loadImage && selected) setBlobRetry({ id: selected.id, attempt: attempt + 1 });
    onRetry?.();
  }

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      if (contextMenu) {
        closeMenuFromEscape();
        return;
      }
      menuEscape.current = false;
      onClose();
      return;
    }
    if (viewing && !selectedFailed && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
      && event.key.toLowerCase() === 'c') {
      // Leave an explicit text selection inside the modal dialog to native copy,
      // but never let a stale selection on the inert background page block image copy.
      const selection = document.getSelection();
      if (selection?.toString().trim() && selection.anchorNode && viewportRef.current?.contains(selection.anchorNode)) return;
      event.preventDefault();
      copyImage();
      return;
    }
    if (event.key === 'Tab') {
      if (hideChrome) {
        event.preventDefault();
        setChromeHidden(false);
        return;
      }
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
      const first = buttons[0], last = buttons.at(-1);
      const active = document.activeElement;
      if (!first || (event.shiftKey ? active === first : active === last) || active === event.currentTarget) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus({ preventScroll: true });
      }
      return;
    }
    if (!viewing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowLeft') switchImage(index - 1);
    else if (event.key === 'ArrowRight') switchImage(index + 1);
    else if (event.key === '0') resetZoom();
    else return;
    event.preventDefault();
  }

  return createPortal(<dialog className="field-image-viewer" ref={viewportRef} tabIndex={-1} data-no-swipe
    data-empty-dragging={emptyDragging || undefined} style={viewerStyle}
    aria-label="图片阅览器" onClick={event => event.stopPropagation()} onKeyDown={keyDown} onCancel={event => {
      event.preventDefault();
      event.stopPropagation();
      if (menuEscape.current) { menuEscape.current = false; return; }
      if (contextMenu) { closeMenu(); return; }
      onClose();
    }} onPointerDownCapture={event => {
      // A press outside an open menu only dismisses the menu.
      const outsideMenu = Boolean(contextMenu) && !(event.target instanceof Node && menuRef.current?.contains(event.target));
      menuDismissPress.current = outsideMenu;
      if (outsideMenu) closeMenu();
    }}>
    <div className="field-image-viewer__frame" style={frameStyle} data-orientation-turn={turn || undefined}>
      <div ref={surfaceRef} className="field-image-viewer__surface" data-smooth-zoom={smoothTransition || undefined} {...surfaceHandlers}>
        {selected && url && !selectedFailed && <FieldCachedImage key={selectedKey} resource={selected.resource} style={imageStyle} src={url} alt={selected.alt || selected.label}
          imgRef={imageRef} onResolvedMedia={info => setResolvedMedia({ key: selectedKey, ...info })}
          draggable={false} referrerPolicy="no-referrer" onError={() => recordImageError(selectedKey)} onLoad={event => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            if (width && height) setDimensions({ key: selectedKey, width, height });
          }} />}
        {viewing && !selectedFailed && !measured && <p className="field-image-viewer__stage-status" role="status">正在读取图片…</p>}
        {!selected && <p className="field-image-viewer__stage-status field-image-viewer__stage-status--empty"
          style={emptyStatusStyle} role="status">没有可查看的图片。</p>}
      </div>
      <div className="field-image-viewer__chrome" data-hidden={hideChrome || undefined} inert={hideChrome}>
        <header className="field-image-viewer__toolbar">
          {selected && <span className="field-image-viewer__count" aria-live="polite">{selected.label} · {index + 1} / {entries.length}</span>}
          <button type="button" className="field-image-viewer__button" aria-label="退出图片阅览器" title="退出图片阅览器" onClick={onClose}><X size={24} /></button>
        </header>
        {index > 0 && <button type="button" className="field-image-viewer__button field-image-viewer__prev" aria-label="上一张图片" onClick={() => switchImage(index - 1)}><ChevronLeft size={23} /></button>}
        {index >= 0 && index + 1 < entries.length && <button type="button" className="field-image-viewer__button field-image-viewer__next" aria-label="下一张图片" onClick={() => switchImage(index + 1)}><ChevronRight size={23} /></button>}
        {selectedFailed && <div className="field-image-viewer__stage-status field-image-viewer__failure" role="alert">
          <span>图片暂时无法打开。</span><button type="button" onClick={reloadImages}>重试</button>
        </div>}
        {selected && <button type="button" className="field-image-viewer__button field-image-viewer__transform" onClick={rotateImage}
          disabled={!measured || selectedFailed} aria-label="顺时针旋转图片 90°" title="顺时针旋转 90°"><RotateCw size={20} /></button>}
      </div>
      <div className="field-image-viewer__toast" role="status" aria-live="polite" data-visible={shownToast?.visible || undefined}>
        {shownToast?.message}
      </div>
    </div>
    {contextMenu && <div ref={menuRef} className="field-image-viewer__context-menu" role="menu" aria-label="图片操作" tabIndex={-1}
      onKeyDown={menuKeyDown} onContextMenu={event => event.preventDefault()}>
      <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item"
        disabled={!measured || selectedFailed} onClick={() => { closeMenu(); copyImage(); }}>
        <Copy size={16} strokeWidth={1.9} aria-hidden="true" /><span>复制图片</span>
      </button>
      <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item"
        disabled={!copyableUrl} onClick={() => { closeMenu(); copyImageUrl(); }}>
        <Link2 size={16} strokeWidth={1.9} aria-hidden="true" /><span>复制图片 URL</span>
      </button>
      <div className="field-image-viewer__menu-separator" role="separator" />
      <button type="button" role="menuitem" tabIndex={-1} className="field-image-viewer__menu-item"
        disabled={!measured || selectedFailed} onClick={rotateImage}>
        <RotateCw size={16} strokeWidth={1.9} aria-hidden="true" /><span>顺时针旋转 90°</span>
      </button>
    </div>}
  </dialog>, document.body);
}
