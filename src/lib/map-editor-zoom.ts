export type MapEditorZoomRule = { mode: 'width' | 'height' | 'percent'; percent: number };
export type MapEditorSize = { width: number; height: number };

export const mapEditorMinZoom = .25;
export const mapEditorMaxZoom = 4;
export const mapEditorFraming = 1.18;
export const mapEditorCanvasSize: MapEditorSize = { width: 1000, height: 1000 };
export const defaultMapEditorZoomRule: MapEditorZoomRule = { mode: 'width', percent: 100 };
const zoomRuleKey = 'stallrun.map-editor.zoom-rule.v1';

export function validMapEditorZoomPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= mapEditorMinZoom * 100 && value <= mapEditorMaxZoom * 100;
}

export function readMapEditorZoomRule(): MapEditorZoomRule {
  try {
    const rule = JSON.parse(window.localStorage.getItem(zoomRuleKey) ?? 'null');
    if (rule && (rule.mode === 'width' || rule.mode === 'height' || rule.mode === 'percent')) {
      return { mode: rule.mode, percent: validMapEditorZoomPercent(rule.percent) ? rule.percent : defaultMapEditorZoomRule.percent };
    }
  } catch { /* A fresh or unavailable store uses the editor default. */ }
  return defaultMapEditorZoomRule;
}

export function saveMapEditorZoomRule(rule: MapEditorZoomRule) {
  try { window.localStorage.setItem(zoomRuleKey, JSON.stringify(rule)); }
  catch { /* The rule remains available in this workspace. */ }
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
