import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ImageOff, Images, RotateCw, X } from 'lucide-react';
import type { FieldTaskLocationScope } from '../lib/field-task-location.ts';
import { useFieldImageSource, type FieldImageGalleryEntry } from '../lib/field-image-gallery.ts';
import { useFieldGesture } from './useFieldGesture.ts';
import { useFieldImageOrientation } from './useFieldImageOrientation.ts';
import { useFieldImageViewerGesture } from './useFieldImageViewerGesture.ts';
import './field-image-viewer.css';

type Props = {
  scope: FieldTaskLocationScope;
  entries: readonly FieldImageGalleryEntry[];
  initialCategory?: FieldImageGalleryEntry['kind'];
  onClose: () => void;
  restoreTo?: HTMLElement | SVGElement | null;
};

const categories: { kind: FieldImageGalleryEntry['kind']; label: string }[] = [
  { kind: 'catalog', label: '品书图' },
  { kind: 'booth', label: '摊位图' },
];

function imageResourceKey(id: string, url: string | undefined) {
  return JSON.stringify([id, url]);
}

export default function FieldImageViewer({ scope, entries, initialCategory, onClose, restoreTo }: Props) {
  const { images, retry } = useFieldImageSource(scope, entries);
  const [selectedId, setSelectedId] = useState<string>();
  const [chromeHidden, setChromeHidden] = useState(false);
  const [failedLoads, setFailedLoads] = useState<ReadonlySet<string>>(() => new Set());
  const [dimensions, setDimensions] = useState<{ key: string; width: number; height: number }>();
  const { turn, frameStyle, viewportRef } = useFieldImageOrientation();
  const gallery = useRef<HTMLDivElement>(null);
  const galleryScroll = useRef<number>(undefined);
  const opener = useRef(restoreTo ?? document.activeElement);
  const index = images.findIndex(image => image.id === selectedId);
  const selected = index >= 0 ? images[index] : undefined;
  const viewing = Boolean(selected);
  const selectedKey = selected ? imageResourceKey(selected.id, selected.url) : '';
  const selectedFailed = Boolean(selected?.failed || failedLoads.has(selectedKey));
  const anyFailure = images.some(image => image.failed || failedLoads.has(imageResourceKey(image.id, image.url)));

  function switchImage(nextIndex: number) {
    const image = images[nextIndex];
    if (image) setSelectedId(image.id);
  }

  function showGallery() {
    setSelectedId(undefined);
    setChromeHidden(false);
  }

  const { surfaceRef, surfaceHandlers, imageStyle, measured, rotateClockwise, resetZoom } = useFieldImageViewerGesture({
    imageKey: selected?.id ?? '', imageSize: dimensions?.key === selectedKey ? dimensions : undefined,
    orientationTurn: turn,
    onTap: () => setChromeHidden(hidden => !hidden), onPrevious: () => switchImage(index - 1), onNext: () => switchImage(index + 1),
    onDismiss: onClose,
  });
  const rotationGestures = useFieldGesture({
    disabled: !measured || chromeHidden || selectedFailed,
    scope: selected?.id,
    onSingle: rotateClockwise,
    onDouble: resetZoom,
  });

  useLayoutEffect(() => {
    const stage = viewportRef.current;
    stage?.focus({ preventScroll: true });
  }, [chromeHidden, viewing, viewportRef]);

  useLayoutEffect(() => {
    const scroll = gallery.current;
    const anchor = scroll?.querySelector<HTMLElement>(`[data-category="${initialCategory}"]`);
    if (scroll && !viewing) scroll.scrollTop = galleryScroll.current ?? anchor?.offsetTop ?? 0;
  }, [initialCategory, viewing, entries.length]);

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
    setFailedLoads(new Set());
    retry();
  }

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'Tab') {
      if (chromeHidden) {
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

  return createPortal(<div className="field-image-viewer" ref={viewportRef} tabIndex={-1} role="dialog" aria-modal="true"
    aria-label={viewing ? '图片阅览器' : '摊位图库'} onKeyDown={keyDown} data-viewing={viewing || undefined}>
    <div className="field-image-viewer__frame" style={frameStyle} data-orientation-turn={turn || undefined}>
      <div ref={surfaceRef} className="field-image-viewer__surface" hidden={!viewing} {...surfaceHandlers}>
        {selected?.url && !selectedFailed && <img key={selectedKey} style={imageStyle} src={selected.url} alt={selected.alt}
          draggable={false} referrerPolicy="no-referrer" onError={() => recordImageError(selectedKey)} onLoad={event => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            if (width && height) setDimensions({ key: selectedKey, width, height });
          }} />}
        {viewing && !selectedFailed && !measured && <p className="field-image-viewer__stage-status" role="status">正在读取图片…</p>}
      </div>
      {selected ? <>
        <div className="field-image-viewer__chrome" data-hidden={chromeHidden || undefined} inert={chromeHidden}>
          <header className="field-image-viewer__toolbar">
            <button type="button" className="field-image-viewer__button" aria-label="返回全部图片" title="全部图片" onClick={showGallery}><Images size={21} /></button>
            <span className="field-image-viewer__count" aria-live="polite">{selected.label} · {index + 1} / {images.length}</span>
            <button type="button" className="field-image-viewer__button" aria-label="退出图片阅览器" title="退出图片阅览器" onClick={onClose}><X size={24} /></button>
          </header>
          {index > 0 && <button type="button" className="field-image-viewer__button field-image-viewer__prev" aria-label="上一张图片" onClick={() => switchImage(index - 1)}><ChevronLeft size={23} /></button>}
          {index + 1 < images.length && <button type="button" className="field-image-viewer__button field-image-viewer__next" aria-label="下一张图片" onClick={() => switchImage(index + 1)}><ChevronRight size={23} /></button>}
          {selectedFailed && <div className="field-image-viewer__stage-status field-image-viewer__failure" role="alert">
            <span>图片暂时无法打开。</span><button type="button" onClick={reloadImages}>重试</button>
          </div>}
          <button type="button" className="field-image-viewer__button field-image-viewer__transform" {...rotationGestures}
            disabled={!measured || selectedFailed} aria-label="顺时针旋转图片，双击恢复默认缩放"
            title="单击旋转 90°，双击恢复默认缩放（快捷键 0）"><RotateCw size={20} /></button>
        </div>
      </> : <>
        <header className="field-image-viewer__gallery-header">
          <h2>摊位图库</h2>
          <button type="button" className="field-image-viewer__button" aria-label="退出图片阅览器" title="关闭图库" onClick={onClose}><X size={24} /></button>
        </header>
        <div className="field-image-viewer__gallery" ref={gallery}>
          {!images.length && <p className="field-image-viewer__empty" role="status">这个摊位还没有图片。</p>}
          {anyFailure && <div className="field-image-viewer__gallery-status" role="status"><span>有图片暂时无法打开。</span><button type="button" onClick={reloadImages}>重试</button></div>}
          {categories.map(({ kind, label }) => {
            const categoryImages = images.filter(image => image.kind === kind);
            if (!categoryImages.length) return null;
            return <section key={kind} className="field-image-viewer__group" data-category={kind} aria-label={label}>
              <h3>{label}</h3>
              <ul>{categoryImages.map(image => {
                const key = imageResourceKey(image.id, image.url);
                return <li key={image.id}><button type="button" disabled={image.loading && !image.url}
                  aria-label={`查看${image.label}${image.alt && image.alt !== image.label ? ` · ${image.alt}` : ''}`}
                  onClick={() => {
                    galleryScroll.current = gallery.current?.scrollTop;
                    setSelectedId(image.id);
                    setChromeHidden(false);
                  }}>
                  {image.url && !image.failed && !failedLoads.has(key) ? <img key={key} src={image.url} alt="" loading="lazy" draggable={false}
                    referrerPolicy="no-referrer" onError={() => recordImageError(key)} /> : <span className="field-image-viewer__placeholder">
                    {image.loading ? '读取中…' : <><ImageOff size={20} />载入失败</>}
                  </span>}
                </button></li>;
              })}</ul>
            </section>;
          })}
        </div>
      </>}
    </div>
  </div>, document.body);
}
