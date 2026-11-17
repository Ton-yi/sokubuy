import { mapZoomPercentMin, type MapZoomRule } from '../domain/map-zoom-rule.ts';

export { validMapZoomPercent as validMapEditorZoomPercent } from '../domain/map-zoom-rule.ts';
export type MapEditorZoomRule = MapZoomRule;
export type MapEditorSize = { width: number; height: number };

export const mapEditorMinZoom = mapZoomPercentMin / 100;
export const mapEditorMaxZoom = 8;
export const mapEditorFraming = 1.18;
export const mapEditorCanvasSize: MapEditorSize = { width: 1000, height: 1000 };
export const defaultMapEditorZoomRule: MapEditorZoomRule = { mode: 'width', percent: 100 };

export function mapFitScale(viewport: MapEditorSize, canvas: MapEditorSize) {
  return Math.min(viewport.width / canvas.width, viewport.height / canvas.height);
}

export function mapZoomFromScale(pixelsPerUnit: number, viewport: MapEditorSize, canvas: MapEditorSize) {
  const fit = mapFitScale(viewport, canvas);
  return fit > 0 ? pixelsPerUnit / fit * mapEditorFraming : 1;
}

export function mapEditorDefaultZoom(rule: MapEditorZoomRule, viewport?: MapEditorSize, canvas = mapEditorCanvasSize) {
  if (rule.mode === 'percent') return rule.percent / 100;
  if (!viewport || ![viewport.width, viewport.height, canvas.width, canvas.height].every(value => Number.isFinite(value) && value > 0)) return 1;

  // SVG fits its viewBox on the limiting axis. Compensate for the editor's
  // default framing and then fit the axis the user selected.
  const widthScale = viewport.width / canvas.width;
  const heightScale = viewport.height / canvas.height;
  const targetScale = rule.mode === 'width' ? widthScale : heightScale;
  return mapEditorFraming * targetScale / Math.min(widthScale, heightScale);
}
