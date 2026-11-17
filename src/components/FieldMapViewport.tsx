import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { LocateFixed, Minus, Plus } from 'lucide-react';
import { boothLabelPoint, hitTestBooth, type EventMapSnapshot } from '../domain/index.ts';
import type { FieldJoinedBooth } from '../lib/field-joined-booths.ts';
import {
  defaultFieldMapScale, fieldMapAnchor, fieldMapCanvasSize, moveFieldMapCamera, positionFieldMap,
  type FieldMapCamera, type FieldMapPoint,
} from '../lib/field-map-camera.ts';
import { defaultMapEditorZoomRule, type MapEditorSize, type MapEditorZoomRule } from '../lib/map-editor-zoom.ts';
import FieldMapCanvas, { type FieldMapBackground } from './FieldMapCanvas.tsx';
import { suppressReleaseClick } from './useFieldGesture.ts';
import './field-map-viewport.css';

interface Props {
  map: EventMapSnapshot;
  published?: boolean;
  background?: FieldMapBackground;
  backgroundOpacity?: number;
  zoomRule?: MapEditorZoomRule;
  joinedBooths?: ReadonlyMap<string, FieldJoinedBooth>;
  tone: (code: string) => string;
  highlight?: (code: string) => string | undefined;
  requestCount: (code: string) => number;
  requestLabel?: (code: string) => string;
  focusCode?: string;
  focusAliases?: readonly string[];
  focusRevision?: number;
  detailOpen?: boolean;
  onBoothSingle: (code: string, opener: SVGElement) => void;
  onBoothDouble: (code: string, opener: SVGElement) => void;
  onBoothHold: (code: string, opener: SVGElement) => void;
}

type BoothTarget = { code: string; element: SVGElement };
type Press = {
  id: number;
  point: FieldMapPoint;
  camera: FieldMapCamera;
  booth?: BoothTarget;
  second: boolean;
  phase: 'tap' | 'pan' | 'zoom' | 'held';
};
type Tap = { at: number; point: FieldMapPoint; booth?: BoothTarget; pointerType: string; timer?: ReturnType<typeof setTimeout> };
type Pinch = { center: FieldMapPoint; distance: number; camera: FieldMapCamera };

const doubleDelay = 290;
const holdDelay = 520;
const movementTolerance = 8;
const doubleTolerance = 26;
const step = 1.38;
const centerPoint = { x: .5, y: .5 };
const distance = (a: FieldMapPoint, b: FieldMapPoint) => Math.hypot(a.x - b.x, a.y - b.y);
const boothAvailable = ({ element }: BoothTarget) =>
  element.isConnected && !element.ownerDocument.hidden && !element.closest('[hidden],[inert]');

export default function FieldMapViewport({
  map, published = true, background, backgroundOpacity, zoomRule = defaultMapEditorZoomRule,
  joinedBooths, tone, highlight, requestCount, requestLabel, focusCode, focusAliases,
  focusRevision, detailOpen = false, onBoothSingle, onBoothDouble, onBoothHold,
}: Props) {
  const surface = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState<MapEditorSize>({ width: 0, height: 0 });
  const [camera, setCamera] = useState<FieldMapCamera>({ x: 0, y: 0, scale: 1 });
  const liveCamera = useRef(camera);
  const manualCamera = useRef(false);
  const prevLayout = useRef<{ context: string; viewport: MapEditorSize }>(undefined);
  const pointers = useRef(new Map<number, FieldMapPoint>());
  const press = useRef<Press>(undefined);
  const pinch = useRef<Pinch>(undefined);
  const pendingTap = useRef<Tap>(undefined);
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const actions = useRef({ onBoothSingle, onBoothDouble, onBoothHold });
  actions.current = { onBoothSingle, onBoothDouble, onBoothHold };
  const canvas = fieldMapCanvasSize(background);
  const joinedByHalf = useMemo(() => {
    const result = new Map<string, FieldJoinedBooth>();
    for (const joined of joinedBooths?.values() ?? []) {
      for (const half of joined.halves) result.set(half.id, joined);
    }
    return result;
  }, [joinedBooths]);
  let focusPoint = centerPoint;
  for (const code of [focusCode, ...(focusAliases ?? [])]) {
    if (!code) continue;
    const unit = map.units.find(item => item.code === code);
    const joined = joinedBooths?.get(code) ?? (unit && joinedByHalf.get(unit.id));
    if (joined) {
      focusPoint = { x: joined.area.x + joined.area.width / 2, y: joined.area.y + joined.area.height / 2 };
      break;
    }
    if (unit) {
      focusPoint = boothLabelPoint(unit.hitArea);
      break;
    }
  }
  const anchor = fieldMapAnchor(viewport, detailOpen);
  const defaultScale = defaultFieldMapScale(zoomRule, viewport, canvas);

  function place(next: FieldMapCamera, manual: boolean) {
    liveCamera.current = next;
    manualCamera.current = manual;
    setCamera(next);
  }

  function restore() {
    place(positionFieldMap(defaultScale, anchor, { x: canvas.width * focusPoint.x, y: canvas.height * focusPoint.y }), false);
  }

  useLayoutEffect(() => {
    const node = surface.current;
    if (!node) return;
    const measure = () => setViewport(previous => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      return previous.width === width && previous.height === height ? previous : { width, height };
    });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const layoutContext = JSON.stringify([map.id, canvas.width, canvas.height, zoomRule.mode, zoomRule.percent,
    focusCode, focusPoint.x, focusPoint.y, focusRevision, detailOpen]);
  useLayoutEffect(() => {
    if (!viewport.width || !viewport.height) return;
    const previous = prevLayout.current;
    prevLayout.current = { context: layoutContext, viewport };
    if (!previous || previous.context !== layoutContext || !manualCamera.current) restore();
    else place(moveFieldMapCamera(liveCamera.current, fieldMapAnchor(previous.viewport, detailOpen), anchor), true);
  }, [layoutContext, viewport]);

  function scrollToCamera(next: FieldMapCamera) {
    // Keep at least one edge within reach and allow a focused booth near
    // either edge of the floor plan to align with the center of the screen.
    place({
      scale: next.scale,
      x: Math.min(anchor.x, Math.max(anchor.x - canvas.width * next.scale, next.x)),
      y: Math.min(anchor.y, Math.max(anchor.y - canvas.height * next.scale, next.y)),
    }, true);
  }

  function zoomAt(base: FieldMapCamera, source: FieldMapPoint, destination: FieldMapPoint, multiplier: number) {
    const minimum = Math.min(viewport.width / canvas.width, viewport.height / canvas.height) / 8;
    const maximum = Math.max(viewport.width / canvas.width, viewport.height / canvas.height) * 24;
    const scale = Math.max(minimum, Math.min(maximum, base.scale * multiplier));
    scrollToCamera(moveFieldMapCamera(base, source, destination, scale));
  }

  function pointAt(clientX: number, clientY: number): FieldMapPoint {
    const bounds = surface.current?.getBoundingClientRect();
    return { x: clientX - (bounds?.left ?? 0), y: clientY - (bounds?.top ?? 0) };
  }

  const wheelZoom = useRef<(event: WheelEvent) => void>(undefined);
  wheelZoom.current = event => {
    if (!viewport.width || !viewport.height || !event.deltaY || pointers.current.size) return;
    event.preventDefault();
    const point = pointAt(event.clientX, event.clientY);
    const pixelDelta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1);
    zoomAt(liveCamera.current, point, point, Math.exp(Math.max(-260, Math.min(260, -pixelDelta)) * .002));
  };
  useEffect(() => {
    const node = surface.current;
    const listener = (event: WheelEvent) => wheelZoom.current?.(event);
    node?.addEventListener('wheel', listener, { passive: false });
    return () => node?.removeEventListener('wheel', listener);
  }, []);

  function clearTap() {
    clearTimeout(pendingTap.current?.timer);
    pendingTap.current = undefined;
  }

  useLayoutEffect(() => () => {
    clearTap();
    clearTimeout(hold.current);
    press.current = undefined;
    pinch.current = undefined;
    pointers.current.clear();
  }, [map.id]);

  function boothAt(event: PointerEvent<HTMLDivElement>): BoothTarget | undefined {
    if (!(event.target instanceof Element)) return;
    const element = event.target.closest<SVGElement>('[data-field-booth]');
    const code = element?.dataset.fieldBooth;
    if (!element || !code) return;
    const matrix = published && element.ownerSVGElement?.getScreenCTM();
    if (!matrix) return { code, element };
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    const booth = hitTestBooth(map, { x: x / canvas.width, y: y / canvas.height });
    if (booth) return { code: joinedByHalf.get(booth.id)?.code ?? booth.code, element };
  }

  function pinchPosition() {
    const [a, b] = pointers.current.values();
    if (a && b) return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.max(1, distance(a, b)) };
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !viewport.width || !viewport.height || pointers.current.size >= 2 || press.current?.phase === 'held') return;
    const point = pointAt(event.clientX, event.clientY);
    pointers.current.set(event.pointerId, point);
    try { event.currentTarget.setPointerCapture(event.pointerId); }
    catch { /* Synthetic and released pointers may not support capture. */ }
    const camera = liveCamera.current;
    const pair = pinchPosition();
    if (pair) {
      clearTap();
      clearTimeout(hold.current);
      press.current = undefined;
      pinch.current = { ...pair, camera };
      return;
    }
    const booth = boothAt(event);
    const previous = pendingTap.current;
    const second = Boolean(previous && previous.pointerType === event.pointerType && previous.booth?.code === booth?.code
      && event.timeStamp - previous.at <= doubleDelay && distance(previous.point, point) <= doubleTolerance);
    if (second) clearTap();
    const active: Press = { id: event.pointerId, point, booth, camera, second, phase: 'tap' };
    press.current = active;
    if (booth && !second) {
      const target = event.currentTarget;
      const { pointerId, pointerType } = event;
      hold.current = setTimeout(() => {
        if (press.current !== active || active.phase !== 'tap' || !boothAvailable(booth)) return;
        clearTap();
        active.phase = 'held';
        suppressReleaseClick(target, pointerId, pointerType, 'hold');
        actions.current.onBoothHold(booth.code, booth.element);
      }, holdDelay);
    }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const point = pointAt(event.clientX, event.clientY);
    pointers.current.set(event.pointerId, point);
    const pair = pinchPosition();
    const pinching = pinch.current;
    if (pair && pinching) {
      zoomAt(pinching.camera, pinching.center, pair.center, pair.distance / pinching.distance);
      return;
    }
    const active = press.current;
    if (!active || active.id !== event.pointerId || active.phase === 'held') return;
    const dx = point.x - active.point.x;
    const dy = point.y - active.point.y;
    if (active.phase === 'tap') {
      if (Math.hypot(dx, dy) < movementTolerance) return;
      clearTimeout(hold.current);
      clearTap();
      active.phase = active.second && Math.abs(dy) >= Math.abs(dx) * .65 ? 'zoom' : 'pan';
    }
    if (active.phase === 'zoom') zoomAt(active.camera, active.point, active.point, Math.exp(Math.max(-650, Math.min(650, dy)) / 175));
    else scrollToCamera(moveFieldMapCamera(active.camera, active.point, point));
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled: boolean) {
    if (!pointers.current.delete(event.pointerId)) return;
    if (pinch.current) {
      pinch.current = undefined;
      const next = pointers.current.entries().next().value;
      if (next) press.current = { id: next[0], point: next[1], camera: liveCamera.current, second: false, phase: 'pan' };
      return;
    }
    clearTimeout(hold.current);
    const active = press.current;
    press.current = undefined;
    const point = pointAt(event.clientX, event.clientY);
    if (cancelled || !active || active.phase !== 'tap' || distance(active.point, point) >= movementTolerance) return;
    const booth = active.booth;
    if (active.second) {
      if (booth && boothAvailable(booth)) {
        suppressReleaseClick(event.currentTarget, event.pointerId, event.pointerType, 'released');
        actions.current.onBoothDouble(booth.code, booth.element);
      } else if (!booth) zoomAt(liveCamera.current, point, point, step);
      return;
    }
    clearTap();
    const tap: Tap = { at: event.timeStamp, point, pointerType: event.pointerType, booth };
    if (booth) tap.timer = setTimeout(() => {
      if (pendingTap.current !== tap) return;
      pendingTap.current = undefined;
      if (boothAvailable(booth)) actions.current.onBoothSingle(booth.code, booth.element);
    }, doubleDelay);
    pendingTap.current = tap;
  }

  const measured = viewport.width > 0 && viewport.height > 0;
  return <div className="field-map-camera">
    <div ref={surface} className="field-map-camera-surface" onPointerDown={start} onPointerMove={move}
      onPointerUp={event => finish(event, false)} onPointerCancel={event => finish(event, true)}
      onLostPointerCapture={event => { if (event.target === event.currentTarget) finish(event, true); }}
      onDoubleClick={event => event.preventDefault()}
      onContextMenu={event => { if ((event.nativeEvent as Partial<globalThis.PointerEvent>).pointerType !== 'mouse') event.preventDefault(); }}>
      <div className="field-map-camera-art" style={{
        width: canvas.width * camera.scale, height: canvas.height * camera.scale,
        transform: `translate3d(${camera.x}px,${camera.y}px,0)`, visibility: measured ? undefined : 'hidden',
      }}>
        <FieldMapCanvas map={map} zoom={1} managed published={published} background={background} backgroundOpacity={backgroundOpacity}
          joinedBooths={joinedBooths} tone={tone} highlight={highlight} requestCount={requestCount} requestLabel={requestLabel} open={onBoothSingle} />
      </div>
    </div>
    {!detailOpen && measured && <div className="field-map-camera-controls" aria-label="地图缩放">
      <button type="button" title="放大地图" aria-label="放大地图" onClick={() => zoomAt(liveCamera.current, anchor, anchor, step)}><Plus size={19} /></button>
      <button type="button" title="缩小地图" aria-label="缩小地图" onClick={() => zoomAt(liveCamera.current, anchor, anchor, 1 / step)}><Minus size={19} /></button>
      <button type="button" title="恢复默认缩放" aria-label="恢复默认缩放" onClick={restore}><LocateFixed size={18} /></button>
    </div>}
  </div>;
}
