import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import { useMapsMessages } from '../../i18n/maps.ts';
import type { MapAiBlockDraft, MapAiNumberingFlow, MapAiStartCorner } from '../../lib/map-ai-compiler.ts';

export type MapAiStudioCanvasProps = {
  imageUrl: string;
  imageSize: { width: number; height: number };
  blocks: readonly MapAiBlockDraft[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
};

type View = { zoom: number; x: number; y: number };
type Point = { x: number; y: number };

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const DRAG_THRESHOLD_PX = 5;
const KEEP_VISIBLE_PX = 64;
const HOME: View = { zoom: 1, x: 0, y: 0 };

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Golden-angle hue steps keep neighbouring blocks clearly apart. */
export function aiBlockHueStyle(index: number): CSSProperties {
  return { '--ai-hue': Math.round((index * 137.508) % 360) } as CSSProperties;
}

function islandStartsDownward(block: MapAiBlockDraft): boolean {
  const left = block.startCorner.endsWith('left');
  if (block.flow === 'parallel-down') return true;
  if (block.flow === 'parallel-up') return false;
  if (block.cols === 2 && block.flow === 'clockwise') return !left;
  if (block.cols === 2 && block.flow === 'counterclockwise') return left;
  return block.startCorner.startsWith('top');
}

/** Corner where the compiler really places the first number; some flows override `startCorner`. */
export function aiBlockStartCorner(block: MapAiBlockDraft): MapAiStartCorner {
  if (block.kind === 'wall') {
    if (block.orientation === 'horizontal') return block.flow === 'right-to-left' ? 'top-right' : 'top-left';
    return block.flow === 'bottom-to-top' ? 'bottom-left' : 'top-left';
  }
  const left = block.cols === 1 || block.startCorner.endsWith('left');
  if (islandStartsDownward(block)) return left ? 'top-left' : 'top-right';
  return left ? 'bottom-left' : 'bottom-right';
}

/** Direction the numbers travel once compiled; a two-column loop reads as a turn. */
export function aiBlockArrow(block: MapAiBlockDraft): string {
  if (block.kind === 'wall') {
    if (block.orientation === 'horizontal') return block.flow === 'right-to-left' ? '←' : '→';
    return block.flow === 'bottom-to-top' ? '↑' : '↓';
  }
  const down = islandStartsDownward(block);
  if (block.cols === 1 || block.flow === 'parallel-down' || block.flow === 'parallel-up') return down ? '↓' : '↑';
  return down === block.startCorner.endsWith('left') ? '↺' : '↻';
}

const ISLAND_FLOW_GLYPH: Partial<Record<MapAiNumberingFlow, string>> = {
  clockwise: '↻', counterclockwise: '↺', 'parallel-down': '⇊', 'parallel-up': '⇈',
};

/** Names the flow setting itself, so switching between two flows that number alike still shows a change. */
export function aiBlockFlowGlyph(block: MapAiBlockDraft): string {
  return block.kind === 'wall' ? aiBlockArrow(block) : ISLAND_FLOW_GLYPH[block.flow] ?? '⇅';
}

function badgeText(prefix: string): string {
  const chars = [...(prefix.trim() || '?')];
  return chars.length > 6 ? `${chars.slice(0, 5).join('')}…` : chars.join('');
}

const textEm = (text: string) => [...text].reduce((sum, char) => sum + (char.charCodeAt(0) < 0x100 ? 0.68 : 1), 0);

/** Badge box in image pixels; `unit` is one pixel of a 1024px-wide map, so labels scale with the source. */
function layoutBadge(block: MapAiBlockDraft, imageSize: { width: number; height: number }, unit: number) {
  const { x, y, w, h } = block.bboxPx;
  const inline = block.orientation === 'horizontal';
  const label = badgeText(block.prefix);
  const em = textEm(label);
  const base = clamp((inline ? h : w) * 0.8, 11 * unit, 17 * unit);
  const room = inline ? Math.max(w, 40 * unit) : Math.max(w * 1.5, 30 * unit);
  const font = Math.max(6 * unit, Math.min(base, room / em));
  const width = inline ? (em + 1.9) * font : (Math.max(em, 1) + 0.7) * font;
  const height = inline ? 1.4 * font : 2.25 * font;
  const cx = clamp(x + w / 2, width / 2, Math.max(width / 2, imageSize.width - width / 2));
  // Horizontal wall strips are only a few pixels thick, so their badge sits just above the box.
  const cy = clamp(inline ? y - height / 2 - 1.5 * unit : y + h / 2, height / 2, Math.max(height / 2, imageSize.height - height / 2));
  return {
    label, font, width, height, x: cx - width / 2, y: cy - height / 2,
    prefixAt: inline ? { x: cx - width / 2 + (0.35 + em / 2) * font, y: cy } : { x: cx, y: cy - 0.48 * font },
    arrowAt: inline ? { x: cx + width / 2 - 0.85 * font, y: cy } : { x: cx, y: cy + 0.56 * font },
  };
}

/** Cell dividers of the selected block, matching the compiler's row and column split. */
function gridPath(block: MapAiBlockDraft): string {
  const { x, y, w, h } = block.bboxPx;
  const lines = Array.from({ length: Math.max(0, block.rows - 1) }, (_, index) => {
    const at = (index + 1) / block.rows;
    return block.orientation === 'horizontal' ? `M${x + w * at} ${y}v${h}` : `M${x} ${y + h * at}h${w}`;
  });
  if (block.kind === 'island' && block.cols === 2) {
    const divider = block.centerDividerX;
    const centred = divider !== null && divider >= x + w * 0.3 && divider <= x + w * 0.7;
    lines.push(`M${centred ? divider + 0.5 : x + w / 2} ${y}v${h}`);
  }
  return lines.join('');
}

function clampAxis(value: number, viewportSize: number, scaledSize: number): number {
  const min = KEEP_VISIBLE_PX - scaledSize;
  const max = viewportSize - KEEP_VISIBLE_PX;
  return min > max ? (viewportSize - scaledSize) / 2 : clamp(value, min, max);
}

/** Keeps part of the map inside the viewport so it can never be dragged out of reach. */
function clampView(view: View, rect: DOMRect): View {
  if (rect.width <= 0 || rect.height <= 0) return view;
  return {
    zoom: view.zoom,
    x: clampAxis(view.x, rect.width, rect.width * view.zoom),
    y: clampAxis(view.y, rect.height, rect.height * view.zoom),
  };
}

export default function MapAiStudioCanvas({ imageUrl, imageSize, blocks, selectedId, onSelect }: MapAiStudioCanvasProps) {
  const { t } = useMapsMessages();
  const [view, setView] = useState<View>(HOME);
  const viewportRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, Point>());
  const dragged = useRef(false);
  const { width, height } = imageSize;
  const unit = Math.max(0.25, width / 1024);
  const percent = Math.round(view.zoom * 100);
  const selected = blocks.find(block => block.id === selectedId) ?? null;

  const zoomBy = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const rect = viewportRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const px = clientX === undefined ? rect.width / 2 : clientX - rect.left;
    const py = clientY === undefined ? rect.height / 2 : clientY - rect.top;
    setView(current => {
      const zoom = clamp(current.zoom * factor, MIN_ZOOM, MAX_ZOOM);
      const ratio = zoom / current.zoom;
      return clampView({ zoom, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio }, rect);
    });
  }, []);

  // React registers wheel listeners as passive, so page scrolling can only be suppressed with a native one.
  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      zoomBy(Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0016)), event.clientX, event.clientY);
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [zoomBy]);

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (pointers.current.size === 0) dragged.current = false;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const before = pointers.current.get(event.pointerId);
    if (!before) return;
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      pointers.current.delete(event.pointerId);
      return;
    }
    const point = { x: event.clientX, y: event.clientY };
    const other = [...pointers.current].find(([id]) => id !== event.pointerId)?.[1];
    if (!dragged.current && !other && Math.hypot(point.x - before.x, point.y - before.y) < DRAG_THRESHOLD_PX) return;
    dragged.current = true;
    // Capturing only after a real drag leaves plain clicks targeted at the block underneath.
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, point);
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    if (other) {
      const from = Math.hypot(before.x - other.x, before.y - other.y);
      const to = Math.hypot(point.x - other.x, point.y - other.y);
      const factor = from > 0 && to > 0 ? to / from : 1;
      const mx = (point.x + other.x) / 2 - rect.left;
      const my = (point.y + other.y) / 2 - rect.top;
      const dx = (point.x - before.x) * 0.5;
      const dy = (point.y - before.y) * 0.5;
      setView(current => {
        const zoom = clamp(current.zoom * factor, MIN_ZOOM, MAX_ZOOM);
        const ratio = zoom / current.zoom;
        return clampView({ zoom, x: mx - (mx - (current.x + dx)) * ratio, y: my - (my - (current.y + dy)) * ratio }, rect);
      });
      return;
    }
    setView(current => clampView({
      zoom: current.zoom,
      x: current.x + (point.x - before.x),
      y: current.y + (point.y - before.y),
    }, rect));
  }

  function handlePointerEnd(event: PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0 && dragged.current) {
      setTimeout(() => { dragged.current = false; }, 0);
    }
  }

  const overlay = useMemo(() => blocks.map((block, index) => {
    const { x, y, w, h } = block.bboxPx;
    const badge = layoutBadge(block, { width, height }, unit);
    const arrow = aiBlockArrow(block);
    const corner = aiBlockStartCorner(block);
    const dot = 2.4 * unit;
    const isSelected = block.id === selectedId;
    return <g
      key={block.id}
      className={`map-ai-block${block.included ? '' : ' is-off'}${isSelected ? ' is-selected' : ''}`}
      style={aiBlockHueStyle(index)}
      role="button"
      tabIndex={0}
      aria-pressed={isSelected}
      aria-label={`${block.prefix.trim() || block.id} ${arrow}`}
      onClick={event => {
        event.stopPropagation();
        if (!dragged.current) onSelect(block.id);
      }}
      onKeyDown={(event: KeyboardEvent<SVGGElement>) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onSelect(block.id);
      }}
    >
      <rect className="map-ai-box" x={x} y={y} width={w} height={h} rx={1.5 * unit} />
      <rect className="map-ai-badge" x={badge.x} y={badge.y} width={badge.width} height={badge.height} rx={badge.font * 0.35} />
      <text className="map-ai-prefix" x={badge.prefixAt.x} y={badge.prefixAt.y} fontSize={badge.font} aria-hidden="true">{badge.label}</text>
      <text className="map-ai-arrow" x={badge.arrowAt.x} y={badge.arrowAt.y} fontSize={badge.font * 0.95} aria-hidden="true">{arrow}</text>
      <circle
        className="map-ai-start"
        cx={corner.endsWith('left') ? x + dot : x + w - dot}
        cy={corner.startsWith('top') ? y + dot : y + h - dot}
        r={dot}
      />
    </g>;
  }), [blocks, selectedId, onSelect, width, height, unit]);

  return <div className="map-ai-canvas">
    <div
      ref={viewportRef}
      className="map-ai-viewport"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
      onLostPointerCapture={handlePointerEnd}
      onClick={() => { if (!dragged.current) onSelect(null); }}
    >
      <div
        className="map-ai-stage"
        style={{ width: `${view.zoom * 100}%`, height: `${view.zoom * 100}%`, transform: `translate(${view.x}px, ${view.y}px)` }}
      >
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" role="group" aria-label={t('aiMapModalTitle')}>
          <image className="map-ai-base" href={imageUrl} x={0} y={0} width={width} height={height} preserveAspectRatio="none" />
          {overlay}
          {selected && <g className="map-ai-focus">
            <path d={gridPath(selected)} />
            <rect
              x={selected.bboxPx.x - 1.5 * unit}
              y={selected.bboxPx.y - 1.5 * unit}
              width={selected.bboxPx.w + 3 * unit}
              height={selected.bboxPx.h + 3 * unit}
              rx={2.5 * unit}
            />
          </g>}
        </svg>
      </div>
    </div>
    <div className="map-ai-zoom" role="group" aria-label={t('mktZoomLabel', { percent })}>
      <button type="button" aria-label={t('mktZoomOut')} disabled={view.zoom <= MIN_ZOOM} onClick={() => zoomBy(0.8)}><ZoomOut size={17} aria-hidden="true" /></button>
      <span>{percent}%</span>
      <button type="button" aria-label={t('mktZoomIn')} disabled={view.zoom >= MAX_ZOOM} onClick={() => zoomBy(1.25)}><ZoomIn size={17} aria-hidden="true" /></button>
      <button type="button" aria-label={t('mktZoomReset')} onClick={() => setView(HOME)}><RotateCcw size={16} aria-hidden="true" /></button>
    </div>
  </div>;
}
