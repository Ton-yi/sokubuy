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

export function fieldMapAnchor(viewport: MapEditorSize, coveredHeight = 0): FieldMapPoint {
  return { x: viewport.width / 2, y: Math.max(0, viewport.height - coveredHeight) / 2 };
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
