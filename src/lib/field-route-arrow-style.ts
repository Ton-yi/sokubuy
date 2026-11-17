import { useCallback, useState } from 'react';

export type FieldRouteArrowStyle = {
  opacity: number;
  width: number;
  pattern: 'solid' | 'dashed';
  startOffset: number;
  endOffset: number;
};

export const fieldRouteArrowBounds = {
  opacity: { min: 0, max: 100, step: 1 },
  width: { min: 1, max: 6, step: .5 },
  startOffset: { min: 0, max: 30, step: 1 },
  endOffset: { min: 0, max: 30, step: 1 },
} as const;

export const defaultFieldRouteArrowStyle: Readonly<FieldRouteArrowStyle> = {
  opacity: 40, width: 2, pattern: 'solid', startOffset: 4, endOffset: 9,
};

function readArrowNumber(source: Partial<FieldRouteArrowStyle>, key: keyof typeof fieldRouteArrowBounds) {
  const value = source[key];
  const { min, max } = fieldRouteArrowBounds[key];
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : defaultFieldRouteArrowStyle[key];
}

function readArrowStyle(key: string): FieldRouteArrowStyle {
  try {
    const source: Partial<FieldRouteArrowStyle> = JSON.parse(window.localStorage.getItem(key) ?? '{}') ?? {};
    return {
      opacity: readArrowNumber(source, 'opacity'),
      width: readArrowNumber(source, 'width'),
      pattern: source.pattern === 'dashed' ? 'dashed' : 'solid',
      startOffset: readArrowNumber(source, 'startOffset'),
      endOffset: readArrowNumber(source, 'endOffset'),
    };
  } catch {
    return defaultFieldRouteArrowStyle;
  }
}

export function useFieldRouteArrowStyle(userId: string) {
  const key = `stallrun.field-route-arrow-style:${userId}`;
  const [stored, setStored] = useState(() => ({ key, value: readArrowStyle(key) }));
  if (stored.key !== key) setStored({ key, value: readArrowStyle(key) });
  const change = useCallback((value: FieldRouteArrowStyle) => {
    setStored({ key, value });
    try { window.localStorage.setItem(key, JSON.stringify(value)); }
    catch { /* Retain the current session's settings when browser storage is unavailable. */ }
  }, [key]);
  return [stored.value, change] as const;
}
