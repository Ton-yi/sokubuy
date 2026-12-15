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
export const MAX_NON_PRIORITY_LABELS = 1200;
/** Below ~7 CSS px, a priority label and its white halo collapse into an unreadable blob. */
export const MIN_READABLE_PRIORITY_LABEL_PX = 7;
/** Screen size from which labels receive the full-strength halo. */
export const FULL_HALO_LABEL_PX = 11;

/**
 * Zoom-adaptive white halo width in SVG user units. Targets a fixed on-screen
 * thickness and is capped relative to the glyph so dense tiny-unit maps never
 * draw a halo thicker than the letterforms it is meant to outline.
 */
export function computeBoothLabelStrokeWidth(fontSize: number, pixelsPerUnit: number): number {
  if (!(fontSize > 0) || !(pixelsPerUnit > 0)) return 0;
  const screenFontPx = fontSize * pixelsPerUnit;
  const maxUserStroke = fontSize * 0.28;
  if (screenFontPx < MIN_READABLE_PRIORITY_LABEL_PX) return 0;
  let targetScreenPx: number;
  if (screenFontPx < FULL_HALO_LABEL_PX) {
    const t = (screenFontPx - MIN_READABLE_PRIORITY_LABEL_PX) / (FULL_HALO_LABEL_PX - MIN_READABLE_PRIORITY_LABEL_PX);
    targetScreenPx = 0.9 + t * 0.9;
  } else {
    targetScreenPx = Math.min(2.4, Math.max(1.8, screenFontPx * 0.16));
  }
  return Number(Math.min(maxUserStroke, targetScreenPx / pixelsPerUnit).toFixed(3));
}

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
    /** When positive, priority labels below this screen size are hidden instead of forced. */
    minPriorityReadablePx?: number;
  },
): readonly MapBoothLabel[] {
  const {
    viewportBounds,
    pixelsPerUnit,
    priorityCodes,
    largeMapThreshold = LARGE_MAP_LABEL_THRESHOLD,
    minReadablePx = MIN_READABLE_EMPTY_LABEL_PX,
    maxNonPriority = MAX_NON_PRIORITY_LABELS,
    minPriorityReadablePx = 0,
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
      if (minPriorityReadablePx > 0 && (!(pixelsPerUnit > 0) || label.fontSize * pixelsPerUnit < minPriorityReadablePx)) {
        continue;
      }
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

  // Bounded overview previews sample the whole region, independent of the source array's order.
  regular.sort((a, b) => a.y - b.y || a.x - b.x || a.key.localeCompare(b.key));
  const kept = [...priority];
  for (let i = 0; i < maxNonPriority; i++) {
    kept.push(regular[Math.floor((i + .5) * regular.length / maxNonPriority)]);
  }
  return kept;
}
