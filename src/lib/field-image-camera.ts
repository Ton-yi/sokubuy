import { classifySwipe, type SwipeAxis } from './swipe.ts';

export type FieldImageSize = { width: number; height: number };
export type FieldImagePoint = { x: number; y: number };
export type FieldImageCamera = FieldImagePoint & { scale: number; turns: number };
export type FieldImageLayout = { viewport: FieldImageSize; image: FieldImageSize; pixelRatio: number };
export type FieldImageSwipeSample = FieldImagePoint & { at: number };
export type EmptyImageViewerPull = FieldImagePoint & { backdropOpacity: number };

const emptySwipeDismissDistance = 60;
const emptySwipeFlickDistance = 28;
const emptySwipeFlickVelocity = 0.45;
const emptySwipeCancelVelocity = -0.2;
const emptySwipeVelocityWindowMs = 100;
const emptyPullMaxPx = 64;
const emptyPullBackdropMinOpacity = 0.72;
const emptyPullBackdropRangePx = 220;

const center = ({ width, height }: FieldImageSize): FieldImagePoint => ({ x: width / 2, y: height / 2 });
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function rotatedSize(image: FieldImageSize, turns: number): FieldImageSize {
  return turns % 2 ? { width: image.height, height: image.width } : image;
}

export function fitFieldImage(layout: FieldImageLayout, turns = 0): FieldImageCamera {
  const { viewport, image } = layout;
  const size = rotatedSize(image, turns);
  return { ...center(viewport), scale: Math.min(viewport.width / size.width, viewport.height / size.height), turns };
}

function scaleWithinLimits(layout: FieldImageLayout, turns: number, scale: number) {
  const fit = fitFieldImage(layout, turns).scale;
  // Scale is in CSS pixels per source pixel. The fit is the floor for the
  // maximum so a small image can still fill the available viewer at launch.
  return clamp(scale, fit * .8, Math.max(fit, 2 / layout.pixelRatio));
}

export function clampFieldImagePan(layout: FieldImageLayout, camera: FieldImageCamera): FieldImageCamera {
  const { viewport, image } = layout;
  const size = rotatedSize(image, camera.turns);
  const middle = center(viewport);
  const limitX = Math.max(0, (size.width * camera.scale - viewport.width) / 2);
  const limitY = Math.max(0, (size.height * camera.scale - viewport.height) / 2);
  return { ...camera, x: clamp(camera.x, middle.x - limitX, middle.x + limitX),
    y: clamp(camera.y, middle.y - limitY, middle.y + limitY) };
}

export function zoomFieldImage(layout: FieldImageLayout, camera: FieldImageCamera, source: FieldImagePoint,
  destination: FieldImagePoint, multiplier: number) {
  const scale = scaleWithinLimits(layout, camera.turns, camera.scale * multiplier);
  const ratio = scale / camera.scale;
  return clampFieldImagePan(layout, { scale, turns: camera.turns,
    x: destination.x - (source.x - camera.x) * ratio, y: destination.y - (source.y - camera.y) * ratio });
}

export function toggleFieldImageZoom(layout: FieldImageLayout, camera: FieldImageCamera, anchor: FieldImagePoint) {
  const fit = fitFieldImage(layout, camera.turns);
  // Treat floating point drift from a resize or rotation as the same fit.
  if (camera.scale > fit.scale * (1 + 1e-6)) return fit;
  return zoomFieldImage(layout, camera, anchor, anchor, 2);
}

export function reframeFieldImage(previous: FieldImageLayout, next: FieldImageLayout, camera: FieldImageCamera, rotate = false) {
  const turns = rotate ? (camera.turns + 1) % 4 : camera.turns;
  const a = center(previous.viewport);
  const b = center(next.viewport);
  const fitRatio = camera.scale / fitFieldImage(previous, camera.turns).scale;
  const scale = scaleWithinLimits(next, turns, fitFieldImage(next, turns).scale * fitRatio);
  const focus = { x: (a.x - camera.x) / camera.scale, y: (a.y - camera.y) / camera.scale };
  const offset = rotate ? { x: -focus.y, y: focus.x } : focus;
  return clampFieldImagePan(next, { x: b.x - offset.x * scale, y: b.y - offset.y * scale, scale, turns });
}

export function panFieldImage(layout: FieldImageLayout, camera: FieldImageCamera, delta: FieldImagePoint) {
  const target = { ...camera, x: camera.x + delta.x, y: camera.y + delta.y };
  const next = clampFieldImagePan(layout, target);
  const overflow = { x: target.x - next.x, y: target.y - next.y };
  return { camera: next, overflow };
}

export function classifyFieldImageSwipe(delta: FieldImagePoint, overflow: FieldImagePoint, durationMs: number) {
  // A swipe must clearly start along its own axis, and only the portion of
  // its travel beyond the edge counts towards leaving this photo.
  const axis: SwipeAxis = Math.abs(delta.x) >= Math.abs(delta.y) ? 'horizontal' : 'vertical';
  return classifySwipe(axis === 'horizontal' ? { x: overflow.x, y: delta.y, durationMs }
    : { x: delta.x, y: overflow.y, durationMs }, axis);
}

export function emptyImageViewerSwipeVelocity(samples: readonly FieldImageSwipeSample[]): FieldImagePoint {
  const end = samples.at(-1);
  if (!end || ![end.x, end.y, end.at].every(Number.isFinite)) return { x: 0, y: 0 };
  let start: FieldImageSwipeSample | undefined;
  let fallback: FieldImageSwipeSample | undefined;
  for (const sample of samples) {
    if (![sample.x, sample.y, sample.at].every(Number.isFinite) || sample.at >= end.at) continue;
    fallback = sample;
    if (!start && sample.at >= end.at - emptySwipeVelocityWindowMs) start = sample;
  }
  const anchor = start ?? fallback;
  if (!anchor) return { x: 0, y: 0 };
  const dt = Math.max(16, end.at - anchor.at);
  return { x: (end.x - anchor.x) / dt, y: (end.y - anchor.y) / dt };
}

export function dampEmptyImageViewerPull(delta: FieldImagePoint): EmptyImageViewerPull {
  if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return { x: 0, y: 0, backdropOpacity: 1 };
  const distance = Math.hypot(delta.x, delta.y);
  if (distance <= 0) return { x: 0, y: 0, backdropOpacity: 1 };
  // Radial damping keeps follow-through evenly weighted across cardinal and diagonal drags.
  const damped = Math.min(emptyPullMaxPx, (distance * 0.36) / (1 + distance / 280));
  const ratio = damped / distance;
  const fadeProgress = Math.min(1, distance / emptyPullBackdropRangePx);
  const backdropOpacity = 1 - fadeProgress * (1 - emptyPullBackdropMinOpacity);
  return { x: delta.x * ratio, y: delta.y * ratio, backdropOpacity };
}

export function classifyEmptyImageViewerSwipe(
  delta: FieldImagePoint,
  durationMs: number,
  velocity?: FieldImagePoint,
): boolean {
  if (![delta.x, delta.y, durationMs].every(Number.isFinite) || durationMs < 0) return false;
  const distance = Math.hypot(delta.x, delta.y);
  if (distance <= 0) return false;
  let outwardSpeed: number;
  if (velocity) {
    if (![velocity.x, velocity.y].every(Number.isFinite)) return false;
    outwardSpeed = (delta.x * velocity.x + delta.y * velocity.y) / distance;
  } else {
    outwardSpeed = distance / Math.max(16, durationMs);
  }
  if (distance >= emptySwipeDismissDistance && outwardSpeed >= emptySwipeCancelVelocity) return true;
  return distance >= emptySwipeFlickDistance && outwardSpeed >= emptySwipeFlickVelocity;
}
