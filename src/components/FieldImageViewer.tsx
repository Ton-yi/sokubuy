import type { FieldImageResource } from '../lib/field-image-bytes.ts';
import FieldCachedImage from './FieldCachedImage.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, RotateCw, X } from 'lucide-react';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { useFieldImageSource, type FieldImageGalleryEntry, type FieldImageGalleryKind } from '../lib/field-image-gallery.ts';
import { useFieldImageOrientation } from './useFieldImageOrientation.ts';
import { useFieldImageViewerGesture } from './useFieldImageViewerGesture.ts';
import './field-image-viewer.css';

export type ImageViewerEntry = { id: string; label: string; alt?: string; url?: string; failed?: boolean; resource?: FieldImageResource };
type ViewerSlide = ImageViewerEntry & { kind?: FieldImageGalleryKind; loading?: boolean };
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
type BlobImage = { request: BlobRequest; url?: string };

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

  useEffect(() => {
    if (!blobRequest) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void blobRequest.load(blobRequest.id, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setBlobImage({ request: blobRequest, url: objectUrl });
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
    setSelectedId(image.id);
  }

  const hideChrome = viewing && chromeHidden;
  const {
    surfaceRef, surfaceHandlers, imageStyle, emptyStatusStyle, viewerStyle, emptyDragging,
    measured, rotateClockwise, resetZoom,
  } = useFieldImageViewerGesture({
    open: true,
    imageKey: selected?.id ?? '', imageSize: dimensions?.key === selectedKey ? dimensions : undefined,
    orientationTurn: turn,
    onTap: () => setChromeHidden(hidden => !hidden), onPrevious: () => switchImage(index - 1), onNext: () => switchImage(index + 1),
    onDismiss: onClose,
  });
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
      onClose();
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
      onClose();
    }}>
    <div className="field-image-viewer__frame" style={frameStyle} data-orientation-turn={turn || undefined}>
      <div ref={surfaceRef} className="field-image-viewer__surface" {...surfaceHandlers}>
        {selected && url && !selectedFailed && <FieldCachedImage key={selectedKey} resource={selected.resource} style={imageStyle} src={url} alt={selected.alt || selected.label}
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
        {selected && <button type="button" className="field-image-viewer__button field-image-viewer__transform" onClick={rotateClockwise}
          disabled={!measured || selectedFailed} aria-label="顺时针旋转图片 90°" title="顺时针旋转 90°"><RotateCw size={20} /></button>}
      </div>
    </div>
  </dialog>, document.body);
}
