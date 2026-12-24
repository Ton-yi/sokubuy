import { useEffect, useId, useRef, useState } from 'react';
import { Download, LoaderCircle, Maximize, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { generateBoothUnits } from '../../domain/booths.ts';
import type { MapTemplateFile } from '../../domain/map-template-file.ts';
import type { BoothCell } from '../../domain/types.ts';
import type { SupportedLocale } from '../../i18n/index.ts';
import { formatByteSize, type C109HallSpec } from './c109-maps-catalog.ts';
import { fillPromoCopy, type PromoCopy } from './promo-i18n.ts';

type Point = { readonly x: number; readonly y: number };
/** Screen position = floorplan pixel * scale + offset. */
type Camera = Point & { readonly scale: number };
/** All cells of one prefix as shared paths, so a frame costs a few draws per prefix, not per cell. */
type PrefixLayer = {
  readonly outlines: Path2D; readonly splits: Path2D;
  left: number; top: number; right: number; bottom: number;
};
type CachedPackage = {
  readonly template: MapTemplateFile; readonly image: HTMLImageElement;
  readonly width: number; readonly height: number;
  readonly layers: ReadonlyMap<string, PrefixLayer>;
};

/** Decoded packages stay for the whole visit, so opening a hall again needs no request. */
const packageCache = new Map<string, CachedPackage>();

function buildLayers(cells: readonly BoothCell[], width: number, height: number) {
  const layers = new Map<string, PrefixLayer>();
  for (const { prefix, split, splitDirection, geometry } of cells) {
    const left = geometry.x * width, top = geometry.y * height;
    const right = left + geometry.width * width, bottom = top + geometry.height * height;
    const layer: PrefixLayer = layers.get(prefix) ?? { outlines: new Path2D(), splits: new Path2D(), left, top, right, bottom };
    layers.set(prefix, layer);
    layer.outlines.rect(left, top, right - left, bottom - top);
    if (split === 'double') {
      // Directions name the divider line itself, as in `src/domain/booths.ts`. East 7 has diagonal ones.
      const midX = (left + right) / 2, midY = (top + bottom) / 2;
      const [x1, y1, x2, y2] = splitDirection === 'vertical' ? [midX, top, midX, bottom]
        : splitDirection === 'horizontal' ? [left, midY, right, midY]
          : splitDirection === 'diagonal' ? [left, top, right, bottom] : [right, top, left, bottom];
      layer.splits.moveTo(x1, y1);
      layer.splits.lineTo(x2, y2);
    }
    [layer.left, layer.top] = [Math.min(layer.left, left), Math.min(layer.top, top)];
    [layer.right, layer.bottom] = [Math.max(layer.right, right), Math.max(layer.bottom, bottom)];
  }
  return layers;
}

async function loadPackage(url: string, signal: AbortSignal): Promise<CachedPackage> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Map package request failed (${response.status})`);
  const pkg = await response.json() as { template: MapTemplateFile; image: { type: string; base64: string } };
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const image = new Image();
  image.src = `data:${pkg.image.type};base64,${pkg.image.base64}`;
  await image.decode();
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const { cells, background } = pkg.template;
  const width = background?.width ?? image.naturalWidth, height = background?.height ?? image.naturalHeight;
  const loaded: CachedPackage = { template: pkg.template, image, width, height, layers: buildLayers(cells, width, height) };
  packageCache.set(url, loaded);
  return loaded;
}

/* ------------------------------------------------------------ Canvas view */

const FLIGHT_MS = 360;
const TAP_SLOP = 6;
/** Below every allowed scale, so settling it always gives the whole map, centred. */
const WHOLE_MAP: Camera = { scale: 0, x: 0, y: 0 };
const PAN_STEP = 64;

type MapView = ReturnType<typeof createMapView>;
type MapViewEvents = { onZoom: (percent: number) => void; onCell: (cell: BoothCell | null) => void };

/** Owns drawing, gestures and camera moves outside React, which only hears about zoom and the focused cell. */
function createMapView(canvas: HTMLCanvasElement, map: CachedPackage, { onZoom, onCell }: MapViewEvents) {
  const context = canvas.getContext('2d');
  // The sheet stays white in dark mode as well, so only the hue follows the theme.
  const hue = getComputedStyle(canvas).getPropertyValue('--ui-hue-accent').trim() || '168';
  const tone = (light: number, chroma: number, alpha = 1) => `oklch(${light} ${chroma} ${hue} / ${alpha})`;
  const listeners = new AbortController(), { signal } = listeners;
  const pointers = new Map<number, Point>();
  const [{ geometry: sample }] = map.template.cells;
  const cellSize = Math.min(sample.width * map.width, sample.height * map.height);
  let size = { width: 0, height: 0 };
  let camera = WHOLE_MAP;
  let flight: { readonly from: Camera; readonly to: Camera; readonly start: number } | null = null;
  let prefix: string | null = null;
  let focused: BoothCell | null = null;
  let focusedPath: Path2D | null = null;
  let density = 1, travelled = 0, frame = 0;

  const fitScale = () => Math.min(size.width / map.width, size.height / map.height) * 0.96;
  const limitScale = (scale: number) => Math.min(Math.max(fitScale() * 4, 3), Math.max(fitScale(), scale));
  const localPoint = (event: MouseEvent): Point => ({ x: event.offsetX, y: event.offsetY });
  const report = () => onZoom(Math.round(camera.scale / fitScale() * 100));
  const schedule = () => { frame ||= requestAnimationFrame(tick); };

  /** Keeps the sheet in reach: centred while it fits, otherwise with a small margin past each edge. */
  function settle(next: Camera): Camera {
    const scale = limitScale(next.scale);
    const axis = (offset: number, view: number, extent: number) => {
      if (extent <= view) return (view - extent) / 2;
      const margin = Math.min(40, (extent - view) / 2);
      return Math.min(margin, Math.max(view - extent - margin, offset));
    };
    return { scale, x: axis(next.x, size.width, map.width * scale), y: axis(next.y, size.height, map.height * scale) };
  }

  /** Scales `base` so the floorplan point under `from` ends up under `to`. */
  function zoomed(base: Camera, factor: number, from: Point, to: Point = from): Camera {
    if (!(base.scale > 0)) return base;
    const scale = limitScale(base.scale * factor), change = scale / base.scale;
    return { scale, x: to.x - (from.x - base.x) * change, y: to.y - (from.y - base.y) * change };
  }

  function draw() {
    if (!context || !camera.scale) return;
    const { scale, x, y } = camera;
    const cellPx = cellSize * scale;
    const line = Math.min(1.25, Math.max(0.3, cellPx / 14)) / scale;
    context.setTransform(density * scale, 0, 0, density * scale, density * x, density * y);
    context.clearRect(-x / scale, -y / scale, size.width / scale, size.height / scale);
    context.globalCompositeOperation = 'source-over';
    context.fillStyle = 'oklch(1 0 0)';
    context.fillRect(0, 0, map.width, map.height);
    context.globalAlpha = map.template.background?.opacity ?? 1;
    context.drawImage(map.image, 0, 0, map.width, map.height);
    context.globalAlpha = 1;
    // Multiply keeps the booth numbers printed on the floorplan readable through the colours.
    context.globalCompositeOperation = 'multiply';
    for (const [name, { outlines, splits }] of map.layers) {
      const lit = name === prefix, dimmed = prefix !== null && !lit;
      context.fillStyle = lit ? tone(0.82, 0.15) : tone(0.95, 0.035);
      if (!dimmed) context.fill(outlines);
      context.strokeStyle = tone(0.4, 0.1, dimmed ? 0.3 : 0.9);
      context.lineWidth = lit ? line * 1.6 : line;
      context.stroke(outlines);
      context.lineWidth = line * 0.7;
      // Under six pixels a cell has no room for its divider.
      if (cellPx >= 6) context.stroke(splits);
    }
    if (!focusedPath) return;
    context.fillStyle = 'oklch(0.9 0.17 95)';
    context.fill(focusedPath);
    context.strokeStyle = 'oklch(0.25 0.02 95)';
    context.lineWidth = 2 / scale;
    context.stroke(focusedPath);
  }

  function tick(now: number) {
    frame = 0;
    if (flight) {
      const { from, to, start } = flight;
      const progress = Math.min(1, Math.max(0, (now - start) / FLIGHT_MS));
      const eased = 1 - (1 - progress) ** 3;
      // Offsets move in step with the scale, which holds one point still instead of swinging the map around.
      const mix = (a: number, b: number) => a + (b - a) * eased;
      camera = { scale: mix(from.scale, to.scale), x: mix(from.x, to.x), y: mix(from.y, to.y) };
      if (progress < 1) schedule(); else flight = null;
      report();
    }
    draw();
  }

  function place(next: Camera) {
    if (!size.width) return;
    flight = null;
    camera = settle(next);
    report();
    schedule();
  }

  function fly(next: Camera) {
    if (!camera.scale || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return place(next);
    flight = { from: camera, to: settle(next), start: performance.now() };
    schedule();
  }

  function focusCell(point: Point | null) {
    const x = point ? (point.x - camera.x) / camera.scale / map.width : -1;
    const y = point ? (point.y - camera.y) / camera.scale / map.height : -1;
    const next = map.template.cells.find(({ geometry: box }) =>
      x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height) ?? null;
    if (next === focused) return;
    focused = next;
    focusedPath = next ? [...buildLayers([next], map.width, map.height).values()][0].outlines : null;
    onCell(next);
    schedule();
  }

  function release(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return;
    if (event.type === 'pointerup' && !pointers.size && travelled < TAP_SLOP) focusCell(localPoint(event));
  }

  canvas.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    try { canvas.setPointerCapture(event.pointerId); } catch {}
    if (!pointers.size) travelled = 0;
    pointers.set(event.pointerId, localPoint(event));
  }, { signal });
  canvas.addEventListener('pointermove', event => {
    const next = localPoint(event), last = pointers.get(event.pointerId);
    if (!last) return focusCell(next);
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
    pointers.set(event.pointerId, next);
    travelled += Math.hypot(next.x - last.x, next.y - last.y);
    if (!other) return place(zoomed(camera, 1, last, next));
    const spread = (point: Point) => Math.max(1, Math.hypot(point.x - other.x, point.y - other.y));
    const middle = (point: Point): Point => ({ x: (point.x + other.x) / 2, y: (point.y + other.y) / 2 });
    place(zoomed(camera, spread(next) / spread(last), middle(last), middle(next)));
  }, { signal });
  canvas.addEventListener('pointerup', release, { signal });
  canvas.addEventListener('pointercancel', release, { signal });
  canvas.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') focusCell(null); }, { signal });
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.height : 1);
    // Trackpad pinches arrive as ctrl + wheel with much smaller steps.
    place(zoomed(camera, Math.exp(-pixels * (event.ctrlKey ? 0.01 : 0.0015)), localPoint(event)));
  }, { signal, passive: false });
  canvas.addEventListener('keydown', event => {
    const pan = (back: string, ahead: string) => (event.key === back ? PAN_STEP : event.key === ahead ? -PAN_STEP : 0);
    const dx = pan('ArrowLeft', 'ArrowRight'), dy = pan('ArrowUp', 'ArrowDown');
    if (!dx && !dy) return;
    event.preventDefault();
    place({ scale: camera.scale, x: camera.x + dx, y: camera.y + dy });
  }, { signal });

  const observer = new ResizeObserver(([entry]) => {
    const { width, height } = entry.contentRect;
    if (!width || !height) return;
    const wasFitted = !camera.scale || camera.scale <= fitScale() * 1.001;
    size = { width, height };
    density = Math.min(3, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    place(wasFitted ? WHOLE_MAP : camera);
    // Resizing clears the canvas, so redraw before the next paint instead of a frame later.
    draw();
  });
  observer.observe(canvas);

  return {
    fit: () => fly(WHOLE_MAP),
    zoomBy: (factor: number) => fly(zoomed(flight?.to ?? camera, factor, { x: size.width / 2, y: size.height / 2 })),
    focusPrefix(next: string | null) {
      prefix = next;
      const layer = next === null ? undefined : map.layers.get(next);
      if (!layer) return fly(WHOLE_MAP);
      const { left, top, right, bottom } = layer;
      const scale = limitScale(Math.min(size.width / (right - left), size.height / (bottom - top)) * 0.8);
      fly({ scale, x: (size.width - (left + right) * scale) / 2, y: (size.height - (top + bottom) * scale) / 2 });
    },
    destroy: () => { listeners.abort(); observer.disconnect(); cancelAnimationFrame(frame); },
  };
}

/* ----------------------------------------------------------------- Dialog */

type DialogProps = { hall: C109HallSpec; locale: SupportedLocale; copy: PromoCopy; onClose: () => void };
export type C109MapPreviewModalProps = Omit<DialogProps, 'hall'> & { hall: C109HallSpec | null };

function PreviewDialog({ hall, locale, copy: { maps }, onClose }: DialogProps) {
  const text = maps.modal;
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<MapView | null>(null);
  const pressedBackdrop = useRef(false);
  const [map, setMap] = useState<CachedPackage | null>(() => packageCache.get(hall.packageUrl) ?? null);
  const [failed, setFailed] = useState(false);
  const [prefix, setPrefix] = useState<string | null>(null);
  const [cell, setCell] = useState<BoothCell | null>(null);
  const [percent, setPercent] = useState(100);
  const booths = hall.boothCount.toLocaleString('en-US');

  // Clearing `failed` is what the retry button does, and that starts a new request here.
  useEffect(() => {
    if (map || failed) return;
    const request = new AbortController();
    loadPackage(hall.packageUrl, request.signal).then(setMap, () => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [hall.packageUrl, failed]);

  useEffect(() => {
    if (!canvasRef.current || !map) return;
    const view = createMapView(canvasRef.current, map, { onZoom: setPercent, onCell: setCell });
    viewRef.current = view;
    return () => view.destroy();
  }, [map]);

  useEffect(() => { viewRef.current?.focusPrefix(prefix); }, [prefix]);

  useEffect(() => {
    const opener = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
      if (event.key !== 'Tab' || !dialogRef.current) return;
      // Tab wraps around inside the dialog, since the page behind it is covered.
      const items = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]')];
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey ? index > 0 : index >= 0 && index < items.length - 1) return;
      event.preventDefault();
      items.at(event.shiftKey ? -1 : 0)?.focus();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    // A drag that starts on the map and ends out here must not count as a backdrop click.
    <div className="promo-modal" onPointerDown={event => { pressedBackdrop.current = event.target === event.currentTarget; }}
      onClick={event => { if (pressedBackdrop.current && event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="promo-modal-card" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="promo-modal-head">
          <div>
            <h2 id={titleId}>{fillPromoCopy(text.title, { hall: hall.title[locale] })}</h2>
            <p>{hall.scheduleTag[locale]} · {maps.booths} {booths}</p>
          </div>
          <button ref={closeRef} type="button" className="promo-tool" aria-label={text.close} onClick={onClose}><X size={18} /></button>
        </div>

        <div className="promo-prefixes" role="group" aria-label={maps.prefixRange}>
          <button type="button" className="promo-chip" aria-pressed={prefix === null} disabled={!map} onClick={() => setPrefix(null)}>{maps.filterAll}</button>
          {map && [...map.layers.keys()].map(name => (
            <button key={name} type="button" className="promo-chip promo-chip--prefix" lang="ja" aria-pressed={name === prefix}
              onClick={() => setPrefix(name === prefix ? null : name)}>{name}</button>
          ))}
        </div>

        <div className="promo-stage" aria-busy={!map && !failed}>
          <canvas ref={canvasRef} className="promo-canvas" role="img" tabIndex={map ? 0 : -1}
            aria-label={fillPromoCopy(text.canvasAria, { hall: hall.title[locale], booths })} />
          {map && <div className="promo-tools">
            <button type="button" className="promo-tool" aria-label={text.zoomOut} onClick={() => viewRef.current?.zoomBy(1 / 1.5)}><ZoomOut size={17} /></button>
            <span className="promo-zoom">{percent}%</span>
            <button type="button" className="promo-tool" aria-label={text.zoomIn} onClick={() => viewRef.current?.zoomBy(1.5)}><ZoomIn size={17} /></button>
            <button type="button" className="promo-tool" aria-label={text.fit} title={text.fit} onClick={() => viewRef.current?.fit()}><Maximize size={16} /></button>
          </div>}
          {map && <p className="promo-readout" role="status" data-hit={cell ? true : undefined}>
            {cell ? generateBoothUnits([cell], map.template.numbering).map(unit => unit.code).join(' / ') : text.gestureHint}
          </p>}
          {!map && <div className="promo-stage-status" role="status">
            {!failed && <LoaderCircle className="promo-spinner" size={26} />}
            <p>{failed ? text.loadError : text.loading}</p>
            {failed && <button type="button" className="promo-btn" onClick={() => setFailed(false)}><RotateCcw size={16} />{text.retry}</button>}
          </div>}
        </div>

        <div className="promo-modal-foot">
          <a className="promo-btn is-primary" href={hall.packageUrl} download={hall.packageUrl.split('/').pop()}>
            <Download size={16} />{maps.downloadPackage}<small>{formatByteSize(hall.packageBytes)}</small>
          </a>
          <a className="promo-btn" href={hall.plainUrl} download={hall.plainUrl.split('/').pop()}>
            <Download size={16} />{maps.downloadPlain}<small>{formatByteSize(hall.plainBytes)}</small>
          </a>
        </div>
      </div>
    </div>
  );
}

/** Zoomable floorplan preview for one C109 hall; renders nothing while `hall` is null. */
export default function C109MapPreviewModal({ hall, ...props }: C109MapPreviewModalProps) {
  return hall && <PreviewDialog key={hall.slug} hall={hall} {...props} />;
}
