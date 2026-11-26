import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent, type PointerEvent } from 'react';
import {
  classifyEmptyImageViewerSwipe, classifyFieldImageSwipe, dampEmptyImageViewerPull, emptyImageViewerSwipeVelocity,
  fitFieldImage, panFieldImage, reframeFieldImage, toggleFieldImageZoom, zoomFieldImage,
  type FieldImageCamera, type FieldImageLayout, type FieldImagePoint, type FieldImageSize, type FieldImageSwipeSample,
} from '../lib/field-image-camera.ts';
import { fieldImageLocalPoint, type FieldImageOrientationTurn } from '../lib/field-image-orientation.ts';
import { suppressReleaseClick } from './useFieldGesture.ts';

type Options = {
  open?: boolean;
  imageKey: string;
  imageSize?: FieldImageSize;
  orientationTurn?: FieldImageOrientationTurn;
  onTap: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onDismiss: () => void;
};
type Press = {
  id: number;
  point: FieldImagePoint;
  camera: FieldImageCamera;
  at: number;
  double: boolean;
  phase: 'tap' | 'pan' | 'zoom';
  allowSwipe: boolean;
  samples?: FieldImageSwipeSample[];
};
type Tap = { at: number; point: FieldImagePoint; pointerType: string; timer: ReturnType<typeof setTimeout> };
type Pinch = { center: FieldImagePoint; distance: number; camera: FieldImageCamera };
type ViewerFrame = {
  camera: FieldImageCamera;
  pull: FieldImagePoint;
  emptyBackdropOpacity: number;
  emptyDragging: boolean;
};

const doubleDelay = 290;
const doubleTolerance = 26;
const movementTolerance = 8;
const emptySwipeVelocityWindowMs = 100;
const interactiveSelector = 'button, a, input, select, textarea, [role="button"]';
const emptySize = { width: 0, height: 0 };
const loadingSize = { width: 1, height: 1 };
const origin = { x: 0, y: 0 };
const initialCamera: FieldImageCamera = { ...origin, scale: 1, turns: 0 };
const initialFrame: ViewerFrame = { camera: initialCamera, pull: origin, emptyBackdropOpacity: 1, emptyDragging: false };
const distance = (a: FieldImagePoint, b: FieldImagePoint) => Math.hypot(a.x - b.x, a.y - b.y);
const resist = (distance: number) => Math.sign(distance) * Math.min(64, Math.abs(distance) * .3);
const isInteractiveTarget = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest(interactiveSelector));

function addSwipeSample(samples: FieldImageSwipeSample[], point: FieldImagePoint, at: number) {
  samples.push({ x: point.x, y: point.y, at });
  while (samples.length > 2 && samples[1].at < at - emptySwipeVelocityWindowMs) samples.shift();
}

export function useFieldImageViewerGesture({ open = true, imageKey, imageSize, orientationTurn = 0, onTap, onPrevious, onNext, onDismiss }: Options) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [display, setDisplay] = useState({ viewport: emptySize, pixelRatio: 1 });
  const [frame, setFrame] = useState<ViewerFrame>(initialFrame);
  const camera = useRef(initialCamera);
  const previousLayout = useRef<{ key: string; layout: FieldImageLayout }>(undefined);
  const pointers = useRef(new Map<number, FieldImagePoint>());
  const press = useRef<Press>(undefined);
  const pinch = useRef<Pinch>(undefined);
  const tap = useRef<Tap>(undefined);
  const latestActions = useRef({ onTap, onPrevious, onNext, onDismiss });
  latestActions.current = { onTap, onPrevious, onNext, onDismiss };
  const imageWidth = imageSize?.width || 0;
  const imageHeight = imageSize?.height || 0;
  const viewing = Boolean(imageKey);
  const hasImage = imageWidth > 0 && imageHeight > 0;
  const { viewport, pixelRatio } = display;
  const layout: FieldImageLayout = { viewport, pixelRatio, image: hasImage ? { width: imageWidth, height: imageHeight } : loadingSize };
  const hasViewport = viewport.width > 0 && viewport.height > 0;

  const place = useCallback((next: FieldImageCamera, pull = origin, emptyBackdropOpacity = 1, emptyDragging = false) => {
    camera.current = next;
    setFrame(previous => (
      previous.camera.x === next.x && previous.camera.y === next.y
      && previous.camera.scale === next.scale && previous.camera.turns === next.turns
      && previous.pull.x === pull.x && previous.pull.y === pull.y
      && previous.emptyBackdropOpacity === emptyBackdropOpacity
      && previous.emptyDragging === emptyDragging
    ) ? previous : { camera: next, pull, emptyBackdropOpacity, emptyDragging });
  }, []);

  const clearTap = useCallback(() => {
    clearTimeout(tap.current?.timer);
    tap.current = undefined;
  }, []);

  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!open || !surface) return;
    const measure = () => {
      const dpr = surface.ownerDocument.defaultView?.devicePixelRatio || 1;
      const width = surface.clientWidth;
      const height = surface.clientHeight;
      setDisplay(previous => previous.viewport.width === width && previous.viewport.height === height && previous.pixelRatio === dpr
        ? previous : { viewport: { width, height }, pixelRatio: dpr });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(surface);
    const owner = surface.ownerDocument.defaultView;
    owner?.addEventListener('resize', measure);
    measure();
    return () => { observer.disconnect(); owner?.removeEventListener('resize', measure); };
  }, [open]);

  useLayoutEffect(() => {
    if (!open || !viewing || !viewport.width || !viewport.height) {
      previousLayout.current = undefined;
      place(initialCamera);
      return () => {
        clearTap();
        pointers.current.clear();
        press.current = undefined;
        pinch.current = undefined;
      };
    }
    const next = { viewport, pixelRatio, image: hasImage ? { width: imageWidth, height: imageHeight } : loadingSize };
    const previous = previousLayout.current;
    previousLayout.current = { key: imageKey, layout: next };
    if (previous?.key === imageKey && previous.layout.image.width === next.image.width && previous.layout.image.height === next.image.height) {
      place(reframeFieldImage(previous.layout, next, camera.current));
    } else place(fitFieldImage(next));
    return () => {
      clearTap();
      pointers.current.clear();
      press.current = undefined;
      pinch.current = undefined;
    };
  }, [open, viewing, imageKey, imageWidth, imageHeight, orientationTurn, viewport, pixelRatio, hasImage, place, clearTap]);

  function pointAt(clientX: number, clientY: number): FieldImagePoint {
    const bounds = surfaceRef.current?.getBoundingClientRect();
    return bounds ? fieldImageLocalPoint(clientX, clientY, bounds, orientationTurn) : { x: clientX, y: clientY };
  }

  const wheel = useRef<(event: WheelEvent) => void>(undefined);
  wheel.current = event => {
    if (!hasImage || !hasViewport || !event.deltaY || pointers.current.size) return;
    event.preventDefault();
    clearTap();
    const point = pointAt(event.clientX, event.clientY);
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1);
    place(zoomFieldImage(layout, camera.current, point, point, Math.exp(Math.max(-260, Math.min(260, -pixels)) * .002)));
  };

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!open || !surface) return;
    const doc = surface.ownerDocument;
    const prevent = (event: Event) => {
      if (isInteractiveTarget(event.target)) return;
      if (event.cancelable) event.preventDefault();
    };
    const useWheel = (event: WheelEvent) => wheel.current?.(event);
    const clearOutside = (event: Event) => { if (!event.composedPath().includes(surface)) clearTap(); };
    const nativeGestures = ['selectstart', 'dragstart', 'touchstart', 'touchmove', 'gesturestart', 'gesturechange'];
    for (const type of nativeGestures) surface.addEventListener(type, prevent, { passive: false });
    surface.addEventListener('wheel', useWheel, { passive: false });
    doc.addEventListener('pointerdown', clearOutside, true);
    doc.addEventListener('focusin', clearOutside, true);
    return () => {
      for (const type of nativeGestures) surface.removeEventListener(type, prevent);
      surface.removeEventListener('wheel', useWheel);
      doc.removeEventListener('pointerdown', clearOutside, true);
      doc.removeEventListener('focusin', clearOutside, true);
    };
  }, [open, clearTap]);

  function pair() {
    const [a, b] = pointers.current.values();
    if (a && b) return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.max(1, distance(a, b)) };
  }

  function start(event: PointerEvent<HTMLDivElement>) {
    const surface = surfaceRef.current;
    const ready = hasViewport || (!viewing && Boolean(surface && (surface.clientWidth > 0 || surface.clientHeight > 0)));
    if (!open || !ready || event.button !== 0 || pointers.current.size >= 2) return;
    if (isInteractiveTarget(event.target)) return;
    event.preventDefault();
    const point = pointAt(event.clientX, event.clientY);
    pointers.current.set(event.pointerId, point);
    try { event.currentTarget.setPointerCapture(event.pointerId); }
    catch { /* A cancelled or synthetic pointer may not have capture. */ }
    const multiTouch = pair();
    if (multiTouch) {
      clearTap();
      press.current = undefined;
      pinch.current = viewing ? { ...multiTouch, camera: camera.current } : undefined;
      place(camera.current);
      return;
    }
    if (!viewing) {
      clearTap();
      press.current = {
        id: event.pointerId, point, camera: camera.current, at: event.timeStamp,
        double: false, phase: 'tap', allowSwipe: true,
        samples: [{ x: 0, y: 0, at: event.timeStamp }],
      };
      return;
    }
    const previousTap = tap.current;
    const double = Boolean(previousTap && previousTap.pointerType === event.pointerType
      && event.timeStamp - previousTap.at <= doubleDelay && distance(previousTap.point, point) <= doubleTolerance);
    clearTap();
    press.current = { id: event.pointerId, point, camera: camera.current, at: event.timeStamp, double, phase: 'tap', allowSwipe: true };
  }

  function movePress(active: Press, point: FieldImagePoint, at: number) {
    const delta = { x: point.x - active.point.x, y: point.y - active.point.y };
    if (active.samples) addSwipeSample(active.samples, delta, at);
    if (active.phase === 'tap') {
      if (Math.hypot(delta.x, delta.y) < movementTolerance) return;
      active.phase = viewing && active.double && Math.abs(delta.y) >= Math.abs(delta.x) * .65 ? 'zoom' : 'pan';
    }
    if (!viewing) {
      if (!active.allowSwipe) {
        place(camera.current);
        return { delta, overflow: origin };
      }
      const damped = dampEmptyImageViewerPull(delta);
      place(camera.current, { x: damped.x, y: damped.y }, damped.backdropOpacity, true);
      return { delta, overflow: delta };
    }
    if (active.phase === 'zoom') {
      if (hasImage) place(zoomFieldImage(layout, active.camera, active.point, active.point,
        Math.exp(Math.max(-650, Math.min(650, delta.y)) / 175)));
      return;
    }
    const panned = panFieldImage(layout, active.camera, delta);
    const pull = active.allowSwipe ? { x: resist(panned.overflow.x), y: resist(panned.overflow.y) } : origin;
    place(panned.camera, pull);
    return { delta, overflow: panned.overflow };
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    if (!pointers.current.has(event.pointerId)) return;
    const point = pointAt(event.clientX, event.clientY);
    pointers.current.set(event.pointerId, point);
    const multiTouch = pair();
    if (pinch.current && multiTouch) {
      if (hasImage) place(zoomFieldImage(layout, pinch.current.camera, pinch.current.center, multiTouch.center,
        multiTouch.distance / pinch.current.distance));
      return;
    }
    if (press.current?.id === event.pointerId) movePress(press.current, point, event.timeStamp);
  }

  function finish(event: PointerEvent<HTMLDivElement>, cancelled = false) {
    if (!pointers.current.delete(event.pointerId)) return;
    if (pinch.current) {
      pinch.current = undefined;
      const remaining = pointers.current.entries().next().value;
      if (remaining) press.current = { id: remaining[0], point: remaining[1], camera: camera.current,
        at: event.timeStamp, double: false, phase: 'pan', allowSwipe: false };
      return;
    }
    const active = press.current;
    press.current = undefined;
    if (cancelled || !active) { place(camera.current); return; }
    const point = pointAt(event.clientX, event.clientY);
    const travelled = movePress(active, point, event.timeStamp);
    if (active.phase === 'pan') {
      if (!viewing) {
        const velocity = active.samples ? emptyImageViewerSwipeVelocity(active.samples) : undefined;
        const dismiss = Boolean(travelled && active.allowSwipe
          && classifyEmptyImageViewerSwipe(travelled.delta, event.timeStamp - active.at, velocity));
        if (dismiss) {
          suppressReleaseClick(event.currentTarget, event.pointerId, event.pointerType, 'released');
          latestActions.current.onDismiss();
          return;
        }
        place(camera.current);
        return;
      }
      place(camera.current);
      const direction = travelled && active.allowSwipe && classifyFieldImageSwipe(travelled.delta, travelled.overflow, event.timeStamp - active.at);
      if (direction) {
        suppressReleaseClick(event.currentTarget, event.pointerId, event.pointerType, 'released');
        if (direction === 'left') latestActions.current.onNext();
        else if (direction === 'right') latestActions.current.onPrevious();
        else latestActions.current.onDismiss();
      }
      return;
    }
    if (!viewing) return;
    if (active.phase !== 'tap' || event.timeStamp - active.at > 520) return;
    if (active.double) {
      if (hasImage) place(toggleFieldImageZoom(layout, camera.current, point));
      return;
    }
    const target = event.currentTarget;
    tap.current = { at: event.timeStamp, point, pointerType: event.pointerType, timer: setTimeout(() => {
      tap.current = undefined;
      if (target.isConnected && !target.ownerDocument.hidden && !target.closest('[hidden],[inert]')) latestActions.current.onTap();
    }, doubleDelay) };
  }

  const measured = hasViewport && hasImage;
  const imageStyle: CSSProperties = {
    position: 'absolute', left: frame.camera.x + frame.pull.x, top: frame.camera.y + frame.pull.y,
    width: imageWidth * frame.camera.scale, height: imageHeight * frame.camera.scale, maxWidth: 'none', maxHeight: 'none',
    transform: `translate(-50%, -50%) rotate(${frame.camera.turns * 90}deg)`, visibility: measured ? undefined : 'hidden',
  };
  const emptyStatusStyle: CSSProperties | undefined = !viewing
    ? { transform: `translate3d(calc(-50% + ${frame.pull.x}px), calc(-50% + ${frame.pull.y}px), 0)` }
    : undefined;
  const viewerStyle: CSSProperties | undefined = !viewing && frame.emptyBackdropOpacity < 1
    ? ({ '--image-viewer-backdrop-alpha': String(frame.emptyBackdropOpacity) } as CSSProperties)
    : undefined;
  const preventContext = (event: MouseEvent<HTMLDivElement>) => event.preventDefault();
  return {
    surfaceRef, measured, imageStyle, emptyStatusStyle, viewerStyle, emptyDragging: !viewing && frame.emptyDragging,
    surfaceHandlers: {
      onPointerDown: start, onPointerMove: move, onPointerUp: finish,
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => finish(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => { if (event.target === event.currentTarget) finish(event, true); },
      onDoubleClick: preventContext, onContextMenu: preventContext,
    },
    rotateClockwise() { if (measured) place(reframeFieldImage(layout, layout, camera.current, true)); },
    resetZoom() { if (measured) place(fitFieldImage(layout, camera.current.turns)); },
  };
}
