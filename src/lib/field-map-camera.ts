import { mapEditorCanvasSize, mapEditorFraming, type MapEditorSize, type MapEditorZoomRule } from './map-editor-zoom.ts';

export type FieldMapPoint = { x: number; y: number };
export type FieldMapCamera = FieldMapPoint & { scale: number };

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
  return Math.min(width, height) / mapEditorFraming * rule.percent / 100;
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
