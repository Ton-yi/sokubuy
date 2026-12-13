/**
 * Pure helpers for the desktop thumbnail hover preview (C4-1).
 *
 * Desktop mouse users get a tiny corner zoom badge on hovered thumbnails; resting
 * on that badge shows a fullscreen preview that disappears the moment the
 * pointer leaves it, and clicking the badge forwards to the thumbnail's own
 * click (the formal image viewer / lightbox). Touch and pen never activate it.
 *
 * Zero DOM / React dependencies so Node's strip-types test runner imports it directly.
 */

export interface ThumbnailPreviewEnvironment {
  hoverHover: boolean;
  pointerFine: boolean;
}

/** Only devices whose primary input can hover with fine precision (desktop mouse / trackpad). */
export function isThumbnailPreviewEnvironmentEligible(env: ThumbnailPreviewEnvironment): boolean {
  return env.hoverHover && env.pointerFine;
}

/** Touch and pen pointers must never open hover previews, even on hybrid devices. */
export function isThumbnailPointerEligible(pointerType: string): boolean {
  return pointerType === 'mouse';
}

export interface ThumbnailImageEligibilityInput {
  complete: boolean;
  naturalWidth: number;
  naturalHeight: number;
  rect: { width: number; height: number };
  viewport: { width: number; height: number };
  hasSrc: boolean;
  optedOut?: boolean;
  insideViewer?: boolean;
  insideMapCanvas?: boolean;
  isAvatarOrIcon?: boolean;
}

/** Thumbnails smaller than this on either edge are treated as icons. */
const MIN_THUMBNAIL_EDGE_PX = 32;
/** Rendered images covering this share of the viewport on both axes are already "large". */
const NEAR_FULLSCREEN_BOTH_AXES = 0.72;
/** Rendered images covering this share on either axis are already "large". */
const NEAR_FULLSCREEN_ANY_AXIS = 0.85;

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

export function isThumbnailImageEligible(input: ThumbnailImageEligibilityInput): boolean {
  if (!input.hasSrc || !input.complete) return false;
  if (input.optedOut || input.insideViewer || input.insideMapCanvas || input.isAvatarOrIcon) return false;
  const { naturalWidth, naturalHeight, rect, viewport } = input;
  const dimensions = [naturalWidth, naturalHeight, rect.width, rect.height, viewport.width, viewport.height];
  if (!dimensions.every(isPositiveFinite)) return false;
  if (rect.width < MIN_THUMBNAIL_EDGE_PX || rect.height < MIN_THUMBNAIL_EDGE_PX) return false;
  const nearFullscreen =
    (rect.width >= viewport.width * NEAR_FULLSCREEN_BOTH_AXES && rect.height >= viewport.height * NEAR_FULLSCREEN_BOTH_AXES)
    || rect.width >= viewport.width * NEAR_FULLSCREEN_ANY_AXIS
    || rect.height >= viewport.height * NEAR_FULLSCREEN_ANY_AXIS;
  return !nearFullscreen;
}

export interface ThumbnailCornerBadgeRect {
  left: number;
  top: number;
  size: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Viewport-space rect for the corner badge inside the thumbnail's bottom-right corner. By default
 * it sits flush (zero gap) against the right and bottom edges; a positive `inset` tucks it inward.
 */
export function computeThumbnailCornerBadgeRect(
  imgRect: { left: number; top: number; width: number; height: number },
  size = 18,
  inset = 0,
): ThumbnailCornerBadgeRect {
  const left = finiteOr(imgRect.left, 0);
  const top = finiteOr(imgRect.top, 0);
  const width = Math.max(0, finiteOr(imgRect.width, 0));
  const height = Math.max(0, finiteOr(imgRect.height, 0));
  const safeInset = finiteOr(inset, 0);
  const clampedSize = Math.max(0, Math.min(finiteOr(size, 0), width, height));
  const rawLeft = left + width - safeInset - clampedSize;
  const rawTop = top + height - safeInset - clampedSize;
  return {
    left: clamp(rawLeft, left, left + width - clampedSize),
    top: clamp(rawTop, top, top + height - clampedSize),
    size: clampedSize,
  };
}

function roundOffset(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded; // normalize -0
}

/**
 * Subtle parallax for the fullscreen preview: the pointer's position relative to
 * the badge centre (normalized to [-1, 1]) scaled to at most `maxOffsetPx`.
 */
export function computeThumbnailPreviewFollowOffset(
  pointer: { x: number; y: number },
  badgeRect: ThumbnailCornerBadgeRect,
  maxOffsetPx = 12,
  reducedMotion = false,
): { tx: number; ty: number } {
  const coordinates = [pointer.x, pointer.y, badgeRect.left, badgeRect.top, badgeRect.size, maxOffsetPx];
  if (reducedMotion || !coordinates.every(Number.isFinite) || badgeRect.size <= 0 || maxOffsetPx <= 0) {
    return { tx: 0, ty: 0 };
  }
  const half = badgeRect.size / 2;
  const nx = clamp((pointer.x - (badgeRect.left + half)) / half, -1, 1);
  const ny = clamp((pointer.y - (badgeRect.top + half)) / half, -1, 1);
  return { tx: roundOffset(nx * maxOffsetPx), ty: roundOffset(ny * maxOffsetPx) };
}

export type ThumbnailHoverPreviewState =
  | { phase: 'idle'; targetId: null }
  | { phase: 'badge'; targetId: string }
  | { phase: 'preview'; targetId: string };

export type ThumbnailHoverPreviewEvent =
  | { type: 'image-enter'; targetId: string }
  | { type: 'image-leave'; targetId: string }
  | { type: 'badge-enter'; targetId: string }
  | { type: 'badge-leave'; stillOnImage: boolean }
  | { type: 'badge-click' }
  | { type: 'scroll' }
  | { type: 'escape' }
  | { type: 'blur' }
  | { type: 'dismiss' };

export interface ThumbnailHoverPreviewTransition {
  state: ThumbnailHoverPreviewState;
  /** True when the caller should forward the click to the original thumbnail. */
  forwardClick: boolean;
}

export const THUMBNAIL_HOVER_PREVIEW_IDLE: ThumbnailHoverPreviewState = Object.freeze({ phase: 'idle', targetId: null });

/**
 * Pure state machine. Returns the same `state` object when nothing changes so
 * React callers can bail out of re-renders.
 */
export function reduceThumbnailHoverPreviewState(
  state: ThumbnailHoverPreviewState,
  event: ThumbnailHoverPreviewEvent,
): ThumbnailHoverPreviewTransition {
  const stay: ThumbnailHoverPreviewTransition = { state, forwardClick: false };
  const toIdle: ThumbnailHoverPreviewTransition = {
    state: state.phase === 'idle' ? state : { phase: 'idle', targetId: null },
    forwardClick: false,
  };
  switch (event.type) {
    case 'image-enter':
      if (state.phase !== 'idle' && state.targetId === event.targetId) return stay;
      return { state: { phase: 'badge', targetId: event.targetId }, forwardClick: false };
    case 'image-leave':
      // A late leave from a previously hovered thumbnail must not cancel the active one.
      return state.targetId === event.targetId ? toIdle : stay;
    case 'badge-enter':
      if (state.phase === 'idle' || state.targetId !== event.targetId) return stay;
      return state.phase === 'preview' ? stay : { state: { phase: 'preview', targetId: state.targetId }, forwardClick: false };
    case 'badge-leave':
      if (state.phase === 'idle') return stay;
      if (!event.stillOnImage) return toIdle;
      return state.phase === 'badge' ? stay : { state: { phase: 'badge', targetId: state.targetId }, forwardClick: false };
    case 'badge-click':
      return state.phase === 'idle' ? stay : { state: { phase: 'idle', targetId: null }, forwardClick: true };
    case 'scroll':
    case 'escape':
    case 'blur':
    case 'dismiss':
      return toIdle;
    default:
      return stay;
  }
}
