import { mapEditorCanvasSize, mapEditorFraming, mapFitScale, type MapEditorSize, type MapEditorZoomRule } from './map-editor-zoom.ts';

export type FieldMapPoint = { x: number; y: number };
export type FieldMapCamera = FieldMapPoint & { scale: number };
export type FieldMapPanSample = FieldMapPoint & { at: number };
export type FieldMapLayout = {
  mapId: string;
  viewport: MapEditorSize;
  canvas: MapEditorSize;
  focusCode?: string;
  focus: FieldMapPoint;
  focusRevision?: number;
  resetRevision?: number;
};

export function fieldMapCanvasSize(background?: MapEditorSize): MapEditorSize {
  if (!background) return mapEditorCanvasSize;
  const height = mapEditorCanvasSize.width * background.height / background.width;
  return Number.isFinite(height) && height > 0 ? { width: mapEditorCanvasSize.width, height } : mapEditorCanvasSize;
}

export function defaultFieldMapScale(rule: MapEditorZoomRule, viewport: MapEditorSize, canvas: MapEditorSize) {
  const width = viewport.width / canvas.width;
  const height = viewport.height / canvas.height;
  if (rule.mode === 'width') return width;
  if (rule.mode === 'height') return height;
  return mapFitScale(viewport, canvas) / mapEditorFraming * rule.percent / 100;
}

export function fieldMapAnchor(viewport: MapEditorSize, coveredHeight = 0, topInset = 0): FieldMapPoint {
  const uncoveredBottom = Math.max(0, viewport.height - Math.max(0, coveredHeight));
  const safeTop = topInset > 0 ? Math.min(topInset, uncoveredBottom * 0.45) : 0;
  return { x: viewport.width / 2, y: safeTop + (uncoveredBottom - safeTop) / 2 };
}

export type SnapDrawerRealignOptions = {
  camera: FieldMapCamera;
  /** Focused booth position, normalized 0..1 map coordinates. */
  focus: FieldMapPoint;
  canvas: MapEditorSize;
  viewport: MapEditorSize;
  coveredHeight: number;
  /** Safe inset from top of viewport for floating search bar / route header capsule. */
  topInset?: number;
  /** Extra safe clearance above the drawer top (e.g. floating route controls). */
  bottomInset?: number;
  /** Allowed distance in CSS px from the uncovered anchor before re-aligning (default 4). */
  tolerancePx?: number;
  /** When true (e.g. a route framing flight is already in progress), only realign if the target is occluded. */
  onlyIfOccluded?: boolean;
};

/**
 * Re-aligns the camera when a snap-mode drawer changes level (closed -> low/middle, low <-> middle,
 * or high -> low/middle) and the focused booth falls into the covered zone or drifts off-anchor.
 */
export function snapDrawerRealignCamera(options: SnapDrawerRealignOptions): FieldMapCamera | undefined {
  const {
    camera, focus, canvas, viewport, coveredHeight, topInset = 0, bottomInset = 0, tolerancePx = 4, onlyIfOccluded = false,
  } = options;
  if (!viewport.width || !viewport.height || !Number.isFinite(camera.scale) || camera.scale <= 0) return undefined;
  const uncoveredBottom = Math.max(0, viewport.height - Math.max(0, coveredHeight));
  const safeTop = topInset > 0 ? Math.min(topInset, uncoveredBottom * 0.45) : 0;
  const effectiveBottom = Math.max(safeTop, uncoveredBottom - Math.max(0, bottomInset));
  let anchor = fieldMapAnchor(viewport, coveredHeight, topInset);
  if (bottomInset > 0 && effectiveBottom > safeTop && anchor.y > effectiveBottom) {
    anchor = { x: anchor.x, y: safeTop + (effectiveBottom - safeTop) / 2 };
  }
  const focusCanvas = { x: focus.x * canvas.width, y: focus.y * canvas.height };
  const screenX = camera.x + focusCanvas.x * camera.scale;
  const screenY = camera.y + focusCanvas.y * camera.scale;
  const occluded = screenY > effectiveBottom || screenY < safeTop || screenX < 0 || screenX > viewport.width;
  const offAnchor = !onlyIfOccluded && Math.hypot(screenX - anchor.x, screenY - anchor.y) > tolerancePx;
  if (!occluded && !offAnchor) return undefined;
  return positionFieldMap(camera.scale, anchor, focusCanvas);
}

export function positionFieldMap(scale: number, anchor: FieldMapPoint, mapPoint: FieldMapPoint): FieldMapCamera {
  return { x: anchor.x - mapPoint.x * scale, y: anchor.y - mapPoint.y * scale, scale };
}

export function moveFieldMapCamera(camera: FieldMapCamera, source: FieldMapPoint, destination: FieldMapPoint, scale = camera.scale): FieldMapCamera {
  return positionFieldMap(scale, destination, { x: (source.x - camera.x) / camera.scale, y: (source.y - camera.y) / camera.scale });
}

function boundTranslation(value: number, min: number, max: number, previous?: number) {
  // A changed drawer height may leave the camera outside its new bounds.
  // Allow movement back toward the interval without snapping or moving farther out.
  if (previous !== undefined) {
    min = Math.min(min, previous);
    max = Math.max(max, previous);
  }
  return Math.max(min, Math.min(max, value));
}

export function boundFieldMapCamera(camera: FieldMapCamera, anchor: FieldMapPoint, canvas: MapEditorSize, previous?: FieldMapCamera): FieldMapCamera {
  // Let a booth on either edge reach the viewport's focus position.
  return {
    scale: camera.scale,
    x: boundTranslation(camera.x, anchor.x - canvas.width * camera.scale, anchor.x, previous?.x),
    y: boundTranslation(camera.y, anchor.y - canvas.height * camera.scale, anchor.y, previous?.y),
  };
}

const panSampleWindow = 90;
const panIdleLimit = 70;
const panMaximumSpeed = .92;
const panDeceleration = .0048;

export function recordFieldMapPan(samples: FieldMapPanSample[], camera: FieldMapPoint, at: number) {
  const last = samples.at(-1);
  if (last && (last.at >= at || (last.x === camera.x && last.y === camera.y))) return;
  while (samples.length && at - samples[0].at > panSampleWindow) samples.shift();
  samples.push({ x: camera.x, y: camera.y, at });
}

export function releaseFieldMapPan(samples: readonly FieldMapPanSample[], at: number): FieldMapPoint | undefined {
  const first = samples[0], last = samples.at(-1);
  if (!first || !last || at - last.at > panIdleLimit) return;
  const duration = last.at - first.at;
  if (duration < 8) return;
  const velocity = { x: (last.x - first.x) / duration, y: (last.y - first.y) / duration };
  const speed = Math.hypot(velocity.x, velocity.y);
  if (speed < .12) return;
  const scale = Math.min(1, panMaximumSpeed / speed);
  return { x: velocity.x * scale, y: velocity.y * scale };
}

export function coastFieldMapCamera(camera: FieldMapCamera, velocity: FieldMapPoint, elapsed: number) {
  const speed = Math.hypot(velocity.x, velocity.y);
  const duration = speed / panDeceleration;
  const time = Math.min(Math.max(elapsed, 0), duration);
  const effectiveTime = duration ? time * (1 - time / (2 * duration)) : 0;
  return { camera: { x: camera.x + velocity.x * effectiveTime, y: camera.y + velocity.y * effectiveTime, scale: camera.scale }, done: elapsed >= duration };
}

// Leave one typical display frame inside the 230ms tap-to-center budget.
export const fieldMapFocusDuration = 210;

export function focusFieldMapFrame(from: FieldMapCamera, to: FieldMapCamera, elapsed: number): FieldMapCamera {
  if (elapsed <= 0) return from;
  if (elapsed >= fieldMapFocusDuration) return to;
  const t = elapsed / fieldMapFocusDuration;
  const eased = t * t * (3 - 2 * t);
  return { x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased, scale: from.scale + (to.scale - from.scale) * eased };
}

export type FieldRouteTransitionCameraOptions = {
  camera: FieldMapCamera;
  /** Previous route stop, normalized 0..1 map coordinates. */
  from: FieldMapPoint;
  /** New route stop, normalized 0..1 map coordinates. */
  to: FieldMapPoint;
  canvas: MapEditorSize;
  viewport: MapEditorSize;
  /** Focus anchor of the uncovered viewport; its y is half the height left above the drawer. */
  anchor: FieldMapPoint;
  /** Explicit bottom drawer covered height in px; falls back to `anchor.y * 2` uncovered height when omitted. */
  coveredHeight?: number;
  /** Safe top inset in px for floating header / search bar / route capsule. */
  topInset?: number;
  /** Extra safe clearance in px above the drawer top (e.g. floating route nav controls). */
  bottomInset?: number;
  minScale: number;
  maxScale: number;
  defaultScale?: number;
  /** Lowest scale the framing may zoom out to; derived from the default and current scale when omitted. */
  minFramingScale?: number;
};

export type FieldRouteTransitionCameraResult = {
  mode: 'focus' | 'frame-pair' | 'clamped';
  camera: FieldMapCamera;
};

/**
 * Camera for moving between consecutive route stops. When both stops already sit inside the safe
 * area of the uncovered viewport the camera just recenters on the new stop at the current zoom.
 * Otherwise it zooms out (never in) to show both stops; when that would pass the framing floor it
 * keeps the floor scale and places the new stop inside the safe area, offset away from the previous
 * stop so the incoming direction stays visible.
 */
export function frameRouteTransitionCamera(options: FieldRouteTransitionCameraOptions): FieldRouteTransitionCameraResult {
  const {
    camera, from, to, canvas, viewport, anchor, coveredHeight, topInset, bottomInset,
    minScale, maxScale, defaultScale, minFramingScale,
  } = options;
  const visibleWidth = Math.max(1, viewport.width);
  const uncoveredBottom = coveredHeight !== undefined
    ? Math.max(1, viewport.height - Math.max(0, coveredHeight))
    : Math.max(1, Math.min(viewport.height, anchor.y * 2));
  const marginX = Math.min(Math.max(24, visibleWidth * 0.12), visibleWidth * 0.25);
  const safeMinX = marginX, safeMaxX = visibleWidth - marginX;

  const hasExplicitInsets = topInset !== undefined || bottomInset !== undefined;
  const baseMarginTop = Math.min(Math.max(36, uncoveredBottom * 0.14), uncoveredBottom * 0.28);
  const baseMarginBottom = Math.min(Math.max(24, uncoveredBottom * 0.12), uncoveredBottom * 0.25);
  let safeMinY: number;
  let safeMaxY: number;
  if (!hasExplicitInsets) {
    safeMinY = baseMarginTop;
    safeMaxY = uncoveredBottom - baseMarginBottom;
  } else {
    const rawTop = Math.max(0, topInset ?? 0);
    const rawBottom = Math.max(0, bottomInset ?? 0);
    const usable = uncoveredBottom - rawTop - rawBottom;
    if (usable >= 32) {
      const pad = Math.min(20, Math.max(10, usable * 0.08));
      const desiredTop = Math.max(rawTop + pad, baseMarginTop);
      const desiredBottom = Math.max(rawBottom + pad, baseMarginBottom);
      if (uncoveredBottom - desiredTop - desiredBottom >= 32) {
        safeMinY = desiredTop;
        safeMaxY = uncoveredBottom - desiredBottom;
      } else {
        safeMinY = rawTop + pad;
        safeMaxY = uncoveredBottom - rawBottom - pad;
      }
    } else {
      const clampedTop = Math.min(rawTop, uncoveredBottom * 0.35);
      const clampedBottom = Math.min(rawBottom, Math.max(0, uncoveredBottom - clampedTop - Math.max(16, uncoveredBottom * 0.25)));
      safeMinY = clampedTop;
      safeMaxY = Math.max(safeMinY + 1, uncoveredBottom - clampedBottom);
    }
  }
  const focusAnchor = hasExplicitInsets
    ? { x: anchor.x, y: Math.min(safeMaxY, Math.max(safeMinY, anchor.y)) }
    : anchor;

  const fromCanvas = { x: from.x * canvas.width, y: from.y * canvas.height };
  const toCanvas = { x: to.x * canvas.width, y: to.y * canvas.height };
  const screenFrom = { x: camera.x + fromCanvas.x * camera.scale, y: camera.y + fromCanvas.y * camera.scale };
  const screenTo = { x: camera.x + toCanvas.x * camera.scale, y: camera.y + toCanvas.y * camera.scale };
  const insideSafe = (point: FieldMapPoint) =>
    point.x >= safeMinX && point.x <= safeMaxX && point.y >= safeMinY && point.y <= safeMaxY;
  if (insideSafe(screenFrom) && insideSafe(screenTo)) {
    return { mode: 'focus', camera: positionFieldMap(camera.scale, focusAnchor, toCanvas) };
  }

  const availW = Math.max(1, safeMaxX - safeMinX);
  const availH = Math.max(1, safeMaxY - safeMinY);
  const frameAnchor = { x: (safeMinX + safeMaxX) / 2, y: (safeMinY + safeMaxY) / 2 };
  const spanX = Math.abs(toCanvas.x - fromCanvas.x);
  const spanY = Math.abs(toCanvas.y - fromCanvas.y);
  const requiredScale = Math.min(spanX > 1e-6 ? availW / spanX : Infinity, spanY > 1e-6 ? availH / spanY : Infinity);
  const computedFloor = minFramingScale !== undefined
    ? minFramingScale
    : Math.max(minScale, (defaultScale ?? 0) * 0.45, camera.scale * 0.35);
  const floorScale = Math.max(minScale, Math.min(maxScale, Math.min(camera.scale, computedFloor)));

  if (requiredScale < floorScale) {
    const dx = fromCanvas.x - toCanvas.x, dy = fromCanvas.y - toCanvas.y;
    const dist = Math.hypot(dx, dy);
    const biasX = dist > 1e-6 ? -(dx / dist) * (availW * 0.25) : 0;
    const biasY = dist > 1e-6 ? -(dy / dist) * (availH * 0.25) : 0;
    const clampedAnchor = { x: frameAnchor.x + biasX, y: frameAnchor.y + biasY };
    return { mode: 'clamped', camera: positionFieldMap(floorScale, clampedAnchor, toCanvas) };
  }

  const targetScale = Math.max(floorScale, Math.min(maxScale, Math.min(camera.scale, requiredScale)));
  const mid = { x: (fromCanvas.x + toCanvas.x) / 2, y: (fromCanvas.y + toCanvas.y) / 2 };
  return { mode: 'frame-pair', camera: positionFieldMap(targetScale, frameAnchor, mid) };
}

export function locateFieldMap(layout: FieldMapLayout, scale: number, anchor = fieldMapAnchor(layout.viewport)) {
  return positionFieldMap(scale, anchor, { x: layout.canvas.width * layout.focus.x, y: layout.canvas.height * layout.focus.y });
}

export function updateFieldMapLayout(camera: FieldMapCamera, previous: FieldMapLayout | undefined, next: FieldMapLayout, rule: MapEditorZoomRule,
  anchor = fieldMapAnchor(next.viewport)) {
  if (!previous || previous.mapId !== next.mapId || previous.resetRevision !== next.resetRevision) {
    return locateFieldMap(next, defaultFieldMapScale(rule, next.viewport, next.canvas), anchor);
  }
  if (next.focusCode && (previous.focusRevision !== next.focusRevision || previous.focusCode !== next.focusCode)) {
    return locateFieldMap(next, camera.scale, anchor);
  }
  // A drawer, browser toolbar or keyboard changing height only crops the current view.
  if (previous.viewport.width === next.viewport.width && previous.canvas.width === next.canvas.width && previous.canvas.height === next.canvas.height) return camera;
  const from = fieldMapAnchor(previous.viewport);
  return positionFieldMap(camera.scale, fieldMapAnchor(next.viewport), {
    x: (from.x - camera.x) / camera.scale * next.canvas.width / previous.canvas.width,
    y: (from.y - camera.y) / camera.scale * next.canvas.height / previous.canvas.height,
  });
}
