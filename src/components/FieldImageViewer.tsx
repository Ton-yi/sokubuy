import type { FieldImageResource } from '../lib/field-image-bytes.ts';
import FieldCachedImage, { type FieldCachedImageMedia } from './FieldCachedImage.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { resolveCopyableFieldImageUrl } from '../lib/field-image-clipboard.ts';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { useFieldImageSource, type FieldImageGalleryEntry, type FieldImageGalleryKind } from '../lib/field-image-gallery.ts';
import {
  isViewerZoomed, resolveBackdropTap, resolveViewerKeyAction, viewerThumbStripEnabled, VIEWER_ZOOM_STEP, type ViewerKeyAction,
} from '../lib/image-viewer-chrome.ts';
import { useFieldImageOrientation } from './useFieldImageOrientation.ts';
import { useFieldImageViewerGesture } from './useFieldImageViewerGesture.ts';
import ViewerChrome from './image-viewer/ViewerChrome.tsx';
import ViewerContextMenu, {
  anchorTopRightInFrame, viewportPointToFrame, type ViewerMenu, type ViewerMenuDismissReason,
} from './image-viewer/ViewerContextMenu.tsx';
import ViewerHelpPanel from './image-viewer/ViewerHelpPanel.tsx';
import ViewerHintBar from './image-viewer/ViewerHintBar.tsx';
import ViewerThumbStrip from './image-viewer/ViewerThumbStrip.tsx';
import ViewerZoomBadge from './image-viewer/ViewerZoomBadge.tsx';
import { useViewerChromeVisibility } from './image-viewer/useViewerChromeVisibility.ts';
import { useViewerCopy } from './image-viewer/useViewerCopy.ts';
import { useViewerFirstRunHint } from './image-viewer/useViewerFirstRunHint.ts';
import { useFieldDeepMessages } from '../i18n/field-deep.ts';
import './field-image-viewer.css';
import './image-viewer/image-viewer.css';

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

const appleKeyboard = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);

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
  const { locale, t } = useFieldDeepMessages();
  const [selectedId, setSelectedId] = useState(initialImageId);
  const [failedLoads, setFailedLoads] = useState<ReadonlySet<string>>(() => new Set());
  const [dimensions, setDimensions] = useState<{ key: string; width: number; height: number }>();
  const [blobImage, setBlobImage] = useState<BlobImage>();
  const [blobRetry, setBlobRetry] = useState<{ id: string; attempt: number }>();
  const [resolvedMedia, setResolvedMedia] = useState<ResolvedMedia>();
  const [menu, setMenu] = useState<ViewerMenu>();
  const imageRef = useRef<HTMLImageElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // The "⋯" button that opened the menu gets focus back when the menu closes.
  const menuOpener = useRef<HTMLElement>(undefined);
  // Set for a press that only dismisses the context menu, so it neither closes the viewer nor toggles chrome.
  const menuDismissPress = useRef(false);
  // The "⋯" press that dismissed the menu must not reopen it on click.
  const menuToggleSkip = useRef(false);
  // Escape that closed the menu or help must not also close the dialog through its cancel event.
  const escapeConsumed = useRef(false);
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
  const copyableUrl = resolveCopyableFieldImageUrl({ directUrl: media?.directUrl, displayUrl: url, entryUrl: selected?.url });
  const imageSourceUrls = [media?.displayUrl, media?.directUrl, url, selected?.url];
  const { toast, clearToast, copyImage: copyToClipboard, saveImage: saveToAlbum, copyUrl } = useViewerCopy({
    active: Boolean(contextMenu) && !selectedFailed, key: selectedKey, hasBlob: Boolean(currentBlob?.blob ?? media?.blob), urls: imageSourceUrls,
  });
  const shownToast = selected && toast?.imageId === selected.id ? toast : undefined;
  const toastVisible = Boolean(shownToast?.visible);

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
    clearToast();
    setSelectedId(image.id);
  }

  function closeMenu() {
    setMenu(undefined);
    // Keep keyboard focus inside the modal once the focused menu item disappears.
    if (!menuRef.current?.contains(document.activeElement)) return;
    const back = menuOpener.current;
    (back?.isConnected && !back.closest('[inert]') ? back : viewportRef.current)?.focus({ preventScroll: true });
  }

  function consumeEscape() {
    // The dialog's cancel event for this same key press follows in this task; later close requests are honored.
    escapeConsumed.current = true;
    setTimeout(() => { escapeConsumed.current = false; }, 0);
  }

  function dismissMenu(reason: ViewerMenuDismissReason) {
    if (reason === 'resize') { setMenu(undefined); return; }
    if (reason === 'escape') consumeEscape();
    closeMenu();
  }

  function openMenuFrom(anchor: HTMLElement) {
    if (menuToggleSkip.current) { menuToggleSkip.current = false; return; }
    if (!selected) return;
    if (contextMenu) { closeMenu(); return; }
    const { x, y } = anchorTopRightInFrame(frameRef.current, turn, anchor);
    menuOpener.current = anchor;
    setMenu({ imageId: selected.id, x, y, anchor: 'button', input });
  }

  const {
    surfaceRef, surfaceHandlers, imageStyle, emptyStatusStyle, viewerStyle, emptyDragging,
    measured, smoothTransition, rotateClockwise, resetZoom, zoomRatio, zoomBy,
  } = useFieldImageViewerGesture({
    open: true,
    imageKey: selected?.id ?? '', imageSize: dimensions?.key === selectedKey ? dimensions : undefined,
    orientationTurn: turn,
    onTap: () => {
      if (menuDismissPress.current) { menuDismissPress.current = false; return; }
      chrome.dispatch({ type: 'tap-image' });
    },
    onPrevious: () => switchImage(index - 1), onNext: () => switchImage(index + 1),
    onDismiss: onClose,
    onBackdropTap: () => {
      if (menuDismissPress.current) { menuDismissPress.current = false; return; }
      // Touch: a tap on the blank backdrop first brings hidden controls back instead of closing.
      const action = resolveBackdropTap({ chromeVisible: chrome.state.visible, helpOpen, menuOpen: Boolean(contextMenu) });
      if (action === 'close-menu') closeMenu();
      else if (action === 'close-help') setHelp(false);
      else if (action === 'reveal-chrome') chrome.dispatch({ type: 'reveal' });
      else onClose();
    },
    onContextMenu: event => {
      if (!selected) return;
      // macOS Ctrl+click is a primary-button press; its release must not dismiss the menu it opened.
      menuDismissPress.current = true;
      menuOpener.current = undefined;
      const { x, y } = viewportPointToFrame(frameRef.current, turn, event.clientX, event.clientY);
      setMenu({ imageId: selected.id, x, y, input });
    },
  });
  const zoomed = isViewerZoomed(zoomRatio);
  const canTransform = measured && !selectedFailed;
  const chrome = useViewerChromeVisibility({ zoomed, dialogRef: viewportRef });
  const { input, helpOpen } = chrome.state;
  const thumbs = viewerThumbStripEnabled(entries.length, input);
  const hint = useViewerFirstRunHint(viewportRef, viewing);

  function setHelp(open: boolean) {
    chrome.dispatch({ type: open ? 'help-open' : 'help-close' });
  }

  const mediaSource = () => selected && measured && !selectedFailed ? {
    imageId: selected.id, label: selected.label, blob: currentBlob?.blob ?? media?.blob, image: imageRef.current,
    sourceUrls: imageSourceUrls, hasCopyableUrl: Boolean(copyableUrl),
  } : undefined;
  const copyImage = () => { const src = mediaSource(); if (src) copyToClipboard(src, selectedKey); };
  const saveImage = () => { const src = mediaSource(); if (src) saveToAlbum(src, selectedKey); };

  function copyImageUrl() {
    if (selected && copyableUrl) copyUrl(selected.id, copyableUrl);
  }

  function rotateImage() {
    closeMenu();
    rotateClockwise();
  }

  useLayoutEffect(() => {
    const stage = viewportRef.current;
    if (!stage) return;
    stage.showModal();
    return () => stage.close();
  }, [viewportRef]);

  useLayoutEffect(() => {
    viewportRef.current?.focus({ preventScroll: true });
  }, [viewing, viewportRef]);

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

  function runKeyAction(action: ViewerKeyAction) {
    switch (action) {
      case 'close-menu': dismissMenu('escape'); break;
      case 'close-help': consumeEscape(); setHelp(false); break;
      case 'close': escapeConsumed.current = false; onClose(); break;
      case 'toggle-help': setHelp(!helpOpen); break;
      case 'previous': switchImage(index - 1); break;
      case 'next': switchImage(index + 1); break;
      case 'zoom-in': zoomBy(VIEWER_ZOOM_STEP); break;
      case 'zoom-out': zoomBy(1 / VIEWER_ZOOM_STEP); break;
      case 'zoom-reset': resetZoom(); break;
      case 'rotate': rotateImage(); break;
    }
  }

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    event.stopPropagation();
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
    if (event.key === 'Tab') { chrome.trapTab(event); return; }
    // Shift stays allowed for "?" and "+"; Escape always reaches the resolver.
    if (event.key !== 'Escape' && (event.altKey || event.ctrlKey || event.metaKey)) return;
    const action = resolveViewerKeyAction(event.key, { helpOpen, zoomed, menuOpen: Boolean(contextMenu) });
    if (!action || (!viewing && !action.startsWith('close'))) return;
    event.preventDefault();
    runKeyAction(action);
  }

  return createPortal(<dialog className="field-image-viewer" ref={viewportRef} tabIndex={-1} data-no-swipe aria-modal="true"
    aria-label="图片阅览器" {...(locale === 'zh-CN' ? {} : { 'aria-label': t('viewerDialogAria') })} data-empty-dragging={emptyDragging || undefined} data-zoomed={zoomed || undefined}
    data-thumbs={thumbs || undefined} style={viewerStyle} {...chrome.rootHandlers}
    onClick={event => event.stopPropagation()} onKeyDown={keyDown} onCancel={event => {
      event.preventDefault();
      event.stopPropagation();
      if (escapeConsumed.current) { escapeConsumed.current = false; return; }
      // Android back gesture and Escape share one order: menu, help, then the viewer.
      if (contextMenu) { closeMenu(); return; }
      if (helpOpen) { setHelp(false); return; }
      onClose();
    }} onPointerDownCapture={event => {
      // A press outside an open menu only dismisses the menu.
      const target = event.target instanceof Element ? event.target : null;
      const outsideMenu = Boolean(contextMenu) && !(target && menuRef.current?.contains(target));
      menuDismissPress.current = outsideMenu;
      menuToggleSkip.current = outsideMenu && Boolean(target?.closest('[aria-haspopup="menu"]'));
      if (outsideMenu) closeMenu();
    }}>
    <div ref={frameRef} className="field-image-viewer__frame" style={frameStyle} data-orientation-turn={turn || undefined}>
      <div ref={surfaceRef} className="field-image-viewer__surface" data-smooth-zoom={smoothTransition || undefined} {...surfaceHandlers}>
        {selected && url && !selectedFailed && <FieldCachedImage key={selectedKey} resource={selected.resource} style={imageStyle} src={url} alt={selected.alt || selected.label}
          imgRef={imageRef} onResolvedMedia={info => setResolvedMedia({ key: selectedKey, ...info })}
          draggable={false} referrerPolicy="no-referrer" onError={() => recordImageError(selectedKey)} onLoad={event => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            if (width && height) setDimensions({ key: selectedKey, width, height });
          }} />}
        {viewing && !selectedFailed && !measured && <p className="field-image-viewer__stage-status" role="status">{t('viewerLoadingStatus')}</p>}
        {!selected && <p className="field-image-viewer__stage-status field-image-viewer__stage-status--empty"
          style={emptyStatusStyle} role="status">{t('viewerEmptyStatus')}</p>}
      </div>
      {selectedFailed && <div className="field-image-viewer__stage-status field-image-viewer__failure" role="alert">
        <span>{t('viewerFailedStatus')}</span><button type="button" onClick={reloadImages}>{t('viewerRetryBtn')}</button>
      </div>}
      <ViewerChrome visible={chrome.state.visible} compact={chrome.state.zooming} input={input} title={selected?.label ?? ''}
        index={index} total={entries.length} zoomRatio={zoomRatio} canTransform={canTransform} helpOpen={helpOpen}
        menuOpen={Boolean(contextMenu)} edge={chrome.edge} containerProps={{ ref: chrome.chromeRef }}
        onClose={onClose} onPrevious={() => switchImage(index - 1)} onNext={() => switchImage(index + 1)}
        onZoomIn={() => zoomBy(VIEWER_ZOOM_STEP)} onZoomOut={() => zoomBy(1 / VIEWER_ZOOM_STEP)} onZoomReset={resetZoom}
        onRotate={rotateImage} onMore={openMenuFrom} onToggleHelp={() => setHelp(!helpOpen)}>
        {thumbs && <ViewerThumbStrip entries={entries} selectedIndex={index} onSelect={switchImage} />}
        <ViewerHelpPanel input={input} open={helpOpen} onClose={() => setHelp(false)} mac={appleKeyboard} multiple={entries.length > 1} />
      </ViewerChrome>
      {/* Shared status slot above the bottom controls: toast > zoom badge > first-run hint. */}
      <div className="field-image-viewer__status">
        <div className="field-image-viewer__toast" role="status" aria-live="polite" data-visible={toastVisible || undefined}>
          {shownToast?.message}
        </div>
        <ViewerZoomBadge key={selected?.id ?? ''} ratio={zoomRatio} suppressed={toastVisible} />
        {selected && <ViewerHintBar input={input} multiple={entries.length > 1} visible={hint.visible && !toastVisible} leaving={hint.leaving} />}
      </div>
      {contextMenu && <ViewerContextMenu menu={contextMenu} menuRef={menuRef} input={input} canCopyImage={canTransform}
        canSaveImage={canTransform} canCopyUrl={Boolean(copyableUrl)}
        onCopyImage={() => { copyImage(); closeMenu(); }} onSaveImage={() => { saveImage(); closeMenu(); }}
        onCopyUrl={() => { copyImageUrl(); closeMenu(); }} onOpenHelp={() => { closeMenu(); setHelp(true); }}
        onDismiss={dismissMenu} />}
    </div>
  </dialog>, document.body);
}
