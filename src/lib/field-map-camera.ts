import { mapEditorCanvasSize, mapEditorFraming, mapFitScale, type MapEditorSize, type MapEditorZoomRule } from './map-editor-zoom.ts';

export type FieldMapPoint = { x: number; y: number };
export type FieldMapCamera = FieldMapPoint & { scale: number };
export type FieldMapPanSample = FieldMapPoint & { at: number };
export type FieldMapLayout = {
  mapId: string;
  viewport: MapEditorSize;
  canvas: MapEditorSize;
  detailOpen: boolean;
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

export function fieldMapAnchor(viewport: MapEditorSize, detailOpen: boolean): FieldMapPoint {
  return { x: viewport.width / 2, y: viewport.height * (detailOpen ? .29 : .5) };
}

export function positionFieldMap(scale: number, anchor: FieldMapPoint, mapPoint: FieldMapPoint): FieldMapCamera {
  return { x: anchor.x - mapPoint.x * scale, y: anchor.y - mapPoint.y * scale, scale };
}

export function moveFieldMapCamera(camera: FieldMapCamera, source: FieldMapPoint, destination: FieldMapPoint, scale = camera.scale): FieldMapCamera {
  return positionFieldMap(scale, destination, { x: (source.x - camera.x) / camera.scale, y: (source.y - camera.y) / camera.scale });
}

export function boundFieldMapCamera(camera: FieldMapCamera, anchor: FieldMapPoint, canvas: MapEditorSize): FieldMapCamera {
  // Let a booth on either edge reach the viewport's focus position.
  return {
    scale: camera.scale,
    x: Math.min(anchor.x, Math.max(anchor.x - canvas.width * camera.scale, camera.x)),
    y: Math.min(anchor.y, Math.max(anchor.y - canvas.height * camera.scale, camera.y)),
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

export function locateFieldMap(layout: FieldMapLayout, scale: number) {
  return positionFieldMap(scale, fieldMapAnchor(layout.viewport, layout.detailOpen),
    { x: layout.canvas.width * layout.focus.x, y: layout.canvas.height * layout.focus.y });
}

export function updateFieldMapLayout(camera: FieldMapCamera, previous: FieldMapLayout | undefined, next: FieldMapLayout, rule: MapEditorZoomRule) {
  if (!previous || previous.mapId !== next.mapId || previous.resetRevision !== next.resetRevision) {
    return locateFieldMap(next, defaultFieldMapScale(rule, next.viewport, next.canvas));
  }
  if (previous.focusRevision !== next.focusRevision || previous.focusCode !== next.focusCode
    || previous.focus.x !== next.focus.x || previous.focus.y !== next.focus.y) {
    return locateFieldMap(next, camera.scale);
  }

  const from = fieldMapAnchor(previous.viewport, previous.detailOpen);
  const to = fieldMapAnchor(next.viewport, next.detailOpen);
  const widthRatio = next.canvas.width / previous.canvas.width;
  const heightRatio = next.canvas.height / previous.canvas.height;
  if (from.x === to.x && from.y === to.y && widthRatio === 1 && heightRatio === 1) return camera;
  return positionFieldMap(camera.scale, to, {
    x: (from.x - camera.x) / camera.scale * widthRatio,
    y: (from.y - camera.y) / camera.scale * heightRatio,
  });
}
