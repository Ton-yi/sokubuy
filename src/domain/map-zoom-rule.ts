export type MapZoomRule = { readonly mode: 'width' | 'height' | 'percent'; readonly percent: number };

export const mapZoomPercentMin = 25;
export const mapZoomPercentMax = 400;

export function validMapZoomPercent(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= mapZoomPercentMin && value <= mapZoomPercentMax;
}

export function validMapZoomRule(value: unknown): value is MapZoomRule {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2) return false;
  const { mode, percent } = value as Partial<MapZoomRule>;
  return (mode === 'width' || mode === 'height' || mode === 'percent') && validMapZoomPercent(percent);
}
