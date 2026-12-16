import {
  fieldSheetBackdropOpacity,
  fieldSheetDragOffset,
  fieldSheetReleaseDuration,
  shouldDismissFieldSheet,
  taskCardVelocityWindow,
} from './swipe.ts';

export { fieldSheetBackdropOpacity, fieldSheetDragOffset, fieldSheetReleaseDuration, shouldDismissFieldSheet };

export const SHEET_SWIPE_DEADZONE_PX = 8;
export const SHEET_SWIPE_VERTICAL_RATIO = 1.25;
export const SHEET_GESTURE_EXCLUDED_SELECTOR =
  '.ux-crop-stage, input[type="range"], [data-sheet-no-swipe]';

export interface SheetGestureTargetMeta {
  insideExcludedSelector: boolean;
  isRangeInput: boolean;
  insideHorizontalScroller: boolean;
  insideScrollableTextarea: boolean;
  fromHandle: boolean;
  bodyScrollTop: number;
}

export interface SheetDragSample {
  y: number;
  at: number;
}

/**
 * Pure exclusion gate for mobile sheet swipe-down dismiss:
 * - Always ignores drags starting in crop canvas, range sliders, inner horizontal scrollers,
 *   or internally scrolled textareas.
 * - From the top grab handle / header, allows dismiss regardless of body scroll position.
 * - From the scrollable body, only engages when scrolled to the very top (`<= 1px`).
 */
export function shouldIgnoreSheetGestureStart(meta: SheetGestureTargetMeta): boolean {
  if (meta.insideExcludedSelector || meta.isRangeInput || meta.insideHorizontalScroller) {
    return true;
  }
  if (meta.fromHandle) return false;
  if (meta.insideScrollableTextarea) return true;
  return meta.bodyScrollTop > 1;
}

export function classifySheetDragLock(dx: number, dy: number): 'vertical' | 'horizontal' | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absY >= SHEET_SWIPE_DEADZONE_PX && absY >= absX * SHEET_SWIPE_VERTICAL_RATIO) return 'vertical';
  if (absX >= SHEET_SWIPE_DEADZONE_PX && absX >= absY * SHEET_SWIPE_VERTICAL_RATIO) return 'horizontal';
  return null;
}

/** Computes downward velocity in px/ms across the trailing swipe velocity window. */
export function computeSheetDragVelocity(samples: readonly SheetDragSample[]): number {
  const end = samples.at(-1);
  if (!end) return 0;
  const start = samples.find(sample => sample.at >= end.at - taskCardVelocityWindow && sample.at < end.at);
  return start ? (end.y - start.y) / Math.max(16, end.at - start.at) : 0;
}

export function evaluateSheetDragRelease(params: {
  offset: number;
  velocity: number;
  height: number;
}): { dismiss: boolean; durationMs: number; backdropOpacity: number } {
  const safeHeight = Number.isFinite(params.height) && params.height > 0 ? params.height : 480;
  const safeOffset = Number.isFinite(params.offset) ? params.offset : 0;
  const safeVelocity = Number.isFinite(params.velocity) ? params.velocity : 0;
  const dismiss = shouldDismissFieldSheet(safeOffset, safeVelocity, safeHeight);
  const remainingPx = dismiss ? Math.max(0, safeHeight - Math.max(0, safeOffset)) : Math.abs(safeOffset);
  const durationMs = fieldSheetReleaseDuration(remainingPx, safeVelocity, dismiss);
  const backdropOpacity = dismiss ? 0 : fieldSheetBackdropOpacity(Math.max(0, safeOffset), safeHeight);
  return { dismiss, durationMs, backdropOpacity };
}
