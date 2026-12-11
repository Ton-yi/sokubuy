import type { MapBoothLabel } from '../domain/map-label-style.ts';
import type { FieldMapCamera } from './field-map-camera.ts';

export interface LabelViewportBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export const LARGE_MAP_LABEL_THRESHOLD = 200;
export const MIN_READABLE_EMPTY_LABEL_PX = 5.5;
export const MAX_NON_PRIORITY_LABELS = 500;

/**
 * Computes a padded SVG-coordinate viewport window for label culling.
 * Reuses the previous object reference while the visible screen remains comfortably
 * inside the buffered region so 60fps panning avoids redundant React re-renders.
 */
export function computeBufferedLabelViewport(
  previous: LabelViewportBounds | undefined,
  camera: FieldMapCamera,
  viewport: { width: number; height: number },
  canvas: { width: number; height: number },
): LabelViewportBounds | undefined {
  if (!viewport.width || !viewport.height || !camera.scale || !canvas.width || !canvas.height) {
    return undefined;
  }
  const visMinX = Math.max(0, -camera.x / camera.scale);
  const visMinY = Math.max(0, -camera.y / camera.scale);
  const visMaxX = Math.min(canvas.width, (viewport.width - camera.x) / camera.scale);
  const visMaxY = Math.min(canvas.height, (viewport.height - camera.y) / camera.scale);
  const visW = Math.max(1, visMaxX - visMinX);
  const visH = Math.max(1, visMaxY - visMinY);

  if (previous) {
    const innerPadX = visW * 0.08;
    const innerPadY = visH * 0.08;
    const coversLeft = previous.minX <= Math.max(0, visMinX - innerPadX);
    const coversTop = previous.minY <= Math.max(0, visMinY - innerPadY);
    const coversRight = previous.maxX >= Math.min(canvas.width, visMaxX + innerPadX);
    const coversBottom = previous.maxY >= Math.min(canvas.height, visMaxY + innerPadY);
    const prevW = Math.max(1, previous.maxX - previous.minX);
    const prevH = Math.max(1, previous.maxY - previous.minY);
    // Shrink the buffered window when zooming in significantly so culled set stays tight.
    const notTooOversized = prevW <= Math.min(canvas.width, visW * 2.4) && prevH <= Math.min(canvas.height, visH * 2.4);
    if (coversLeft && coversTop && coversRight && coversBottom && notTooOversized) {
      return previous;
    }
  }

  const bufferX = visW * 0.35;
  const bufferY = visH * 0.35;
  return {
    minX: Math.max(0, visMinX - bufferX),
    minY: Math.max(0, visMinY - bufferY),
    maxX: Math.min(canvas.width, visMaxX + bufferX),
    maxY: Math.min(canvas.height, visMaxY + bufferY),
  };
}

/**
 * Filters booth labels by viewport bounds and zoom legibility for large maps.
 * Only applies viewport/dense culling when `viewportBounds` is supplied so unbounded
 * editor views never silently drop labels in arbitrary iteration order.
 */
export function selectVisibleBoothLabels(
  labels: readonly MapBoothLabel[],
  options: {
    viewportBounds?: LabelViewportBounds;
    pixelsPerUnit: number;
    priorityCodes?: ReadonlySet<string>;
    largeMapThreshold?: number;
    minReadablePx?: number;
    maxNonPriority?: number;
  },
): readonly MapBoothLabel[] {
  const {
    viewportBounds,
    pixelsPerUnit,
    priorityCodes,
    largeMapThreshold = LARGE_MAP_LABEL_THRESHOLD,
    minReadablePx = MIN_READABLE_EMPTY_LABEL_PX,
    maxNonPriority = MAX_NON_PRIORITY_LABELS,
  } = options;

  if (!viewportBounds) return labels;
  const isLarge = labels.length > largeMapThreshold;

  const priority: MapBoothLabel[] = [];
  const regular: MapBoothLabel[] = [];

  for (let i = 0; i < labels.length; i++) {
    const label = labels[i];
    const pad = label.fontSize * 2;
    if (
      label.x + pad < viewportBounds.minX
      || label.x - pad > viewportBounds.maxX
      || label.y + pad < viewportBounds.minY
      || label.y - pad > viewportBounds.maxY
    ) {
      continue;
    }
    const isPriority = Boolean(priorityCodes && (
      priorityCodes.has(label.code)
      || (label.codes?.some(code => priorityCodes.has(code)) ?? false)
    ));
    if (isPriority) {
      priority.push(label);
      continue;
    }
    if (isLarge) {
      if (!(pixelsPerUnit > 0) || label.fontSize * pixelsPerUnit < minReadablePx) {
        continue;
      }
    }
    regular.push(label);
  }

  if (!isLarge || regular.length <= maxNonPriority) {
    return priority.length ? [...priority, ...regular] : regular;
  }

  // Screen-space grid deduplication keeps dense ultra-wide views legible and DOM-bounded.
  const cellSpan = Math.max(1, 28 / Math.max(0.05, pixelsPerUnit));
  const occupied = new Set<string>();
  const kept: MapBoothLabel[] = [...priority];
  let regularCount = 0;
  for (let i = 0; i < regular.length && regularCount < maxNonPriority; i++) {
    const label = regular[i];
    const key = `${Math.floor(label.x / cellSpan)}:${Math.floor(label.y / cellSpan)}`;
    if (occupied.has(key)) continue;
    occupied.add(key);
    kept.push(label);
    regularCount++;
  }
  return kept;
}
