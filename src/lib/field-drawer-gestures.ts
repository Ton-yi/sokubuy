import {
  classifyTaskCardSwipe,
  taskCardDeferLiftDelta,
  taskCardDeferLiftMs,
  taskCardDeferLiftProgress,
  taskCardDeferLiftTargetPx,
  taskCardRailRetainMs,
  taskCardSwipeArmed,
  taskCardSwipeIntent,
  taskCardSwipePosition,
  taskCardSwipeProgress,
  taskCardSwipeSettleMs,
  type SwipeAxis,
} from './swipe.ts';

// ── Goods row horizontal swipe (+1 left / -1 right) ──────────────────────────

export const GOODS_SWIPE_EDGE_GUARD_PX = 20;
export const GOODS_SWIPE_DEADZONE_PX = 10;
export const GOODS_SWIPE_COMMIT_DX = 40;
export const GOODS_SWIPE_DISARM_DX = 32;
export const GOODS_SWIPE_FLICK_MIN_DX = 24;
export const GOODS_SWIPE_FLICK_MIN_VELOCITY = 0.45;
export const GOODS_SWIPE_REVERSE_CANCEL_VELOCITY = -0.20;
export const GOODS_SWIPE_NORMAL_MAX_PX = 36;
export const GOODS_SWIPE_NORMAL_TAU_PX = 36;
export const GOODS_SWIPE_BOUND_MAX_PX = 10;
export const GOODS_SWIPE_BOUND_TAU_PX = 33;
export const GOODS_SWIPE_BOUND_HAPTIC_DX = 40;
export const GOODS_SWIPE_PROGRESS_SPAN_PX = 30;

export type GoodsSwipeDelta = -1 | 1;

export type GoodsSwipeTravel = {
  /** Signed visual translateX offset in pixels. */
  x: number;
  /** Normalized 0..1 reveal progress for peek chips. */
  progress: number;
  /** True when swiping past 0 or past max (boundary-damped resistance). */
  bounded: boolean;
  /** Semantic quantity step corresponding to the drag direction, or null at 0. */
  delta: GoodsSwipeDelta | null;
};

export type GoodsSwipeReleaseInput = {
  dx: number;
  dy: number;
  velocityX: number;
  locked: boolean;
  qty: number;
  max: number;
  /** True when the row remained visually armed through hysteresis (>= 32px after crossing 40px). */
  armed?: boolean;
};

/** Blocks horizontal swipe when the touch begins within the iOS edge-back zone. */
export function isGoodsSwipeEdgeBlocked(clientX: number, viewportWidth: number): boolean {
  if (!Number.isFinite(clientX) || !Number.isFinite(viewportWidth) || viewportWidth <= 0) return false;
  return clientX < GOODS_SWIPE_EDGE_GUARD_PX || clientX > viewportWidth - GOODS_SWIPE_EDGE_GUARD_PX;
}

/** Strict horizontal vs vertical axis classifier shared with task-card swipes. */
export function goodsSwipeAxisIntent(dx: number, dy: number): SwipeAxis | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  return taskCardSwipeIntent(dx, dy);
}

/** Left swipe increments (+1); right swipe decrements (-1). */
export function goodsSwipeDirectionDelta(dx: number): GoodsSwipeDelta | null {
  if (!Number.isFinite(dx) || dx === 0) return null;
  return dx < 0 ? 1 : -1;
}

/** True when a step in `delta` cannot move `qty` further inside `[0, max]`. */
export function isGoodsSwipeBoundBlocked(delta: GoodsSwipeDelta | null, qty: number, max: number): boolean {
  if (delta === null || !Number.isFinite(qty) || !Number.isFinite(max)) return false;
  if (delta === -1) return qty <= 0;
  return qty >= max;
}

/** Computes GPU translateX travel and progress for a live horizontal goods-row drag. */
export function goodsSwipeTravel(dx: number, qty: number, max: number): GoodsSwipeTravel {
  const delta = goodsSwipeDirectionDelta(dx);
  if (delta === null || !Number.isFinite(qty) || !Number.isFinite(max)) {
    return { x: 0, progress: 0, bounded: false, delta: null };
  }
  const effective = Math.max(0, Math.abs(dx) - GOODS_SWIPE_DEADZONE_PX);
  const bounded = isGoodsSwipeBoundBlocked(delta, qty, max);
  if (effective === 0) {
    return { x: 0, progress: 0, bounded, delta };
  }
  const magnitude = bounded
    ? GOODS_SWIPE_BOUND_MAX_PX * (1 - Math.exp(-effective / GOODS_SWIPE_BOUND_TAU_PX))
    : GOODS_SWIPE_NORMAL_MAX_PX * (1 - Math.exp(-effective / GOODS_SWIPE_NORMAL_TAU_PX));
  return {
    x: Math.sign(dx) * magnitude,
    progress: Math.min(1, effective / GOODS_SWIPE_PROGRESS_SPAN_PX),
    bounded,
    delta,
  };
}

/** Computes armed state with hysteresis (arms at 40px, disarms only below 32px). */
export function goodsSwipeNextArmed(wasArmed: boolean, dx: number, qty: number, max: number): boolean {
  const delta = goodsSwipeDirectionDelta(dx);
  if (delta === null || isGoodsSwipeBoundBlocked(delta, qty, max)) return false;
  const absDx = Math.abs(dx);
  return wasArmed ? absDx >= GOODS_SWIPE_DISARM_DX : absDx >= GOODS_SWIPE_COMMIT_DX;
}

/**
 * Decides on pointer release whether a goods-row swipe commits a single `+1` / `-1` step.
 * Never commits `-1` at `qty <= 0` or `+1` at `qty >= max`, and cancels if the user pulls back.
 */
export function resolveGoodsSwipeCommit({
  dx, dy, velocityX, locked, qty, max, armed = false,
}: GoodsSwipeReleaseInput): GoodsSwipeDelta | null {
  if (![dx, dy, velocityX, qty, max].every(Number.isFinite)) return null;
  if (!locked && goodsSwipeAxisIntent(dx, dy) !== 'horizontal') return null;
  const delta = goodsSwipeDirectionDelta(dx);
  if (delta === null || isGoodsSwipeBoundBlocked(delta, qty, max)) return null;
  const absDx = Math.abs(dx);
  const directionalVelocity = velocityX * Math.sign(dx);
  const minCommitDx = armed ? GOODS_SWIPE_DISARM_DX : GOODS_SWIPE_COMMIT_DX;
  if (absDx >= minCommitDx && directionalVelocity >= GOODS_SWIPE_REVERSE_CANCEL_VELOCITY) {
    return delta;
  }
  if (absDx >= GOODS_SWIPE_FLICK_MIN_DX && directionalVelocity >= GOODS_SWIPE_FLICK_MIN_VELOCITY) {
    return delta;
  }
  return null;
}

// ── Purchase action block whole-block left-swipe deferral ────────────────────

export const PURCHASE_SWIPE_FACE_PEEK_PX = 52;
export const PURCHASE_SWIPE_AFTER_ACTION_CLOSE_MS = 420;
export const PURCHASE_SWIPE_RAIL_RETAIN_MS = taskCardRailRetainMs;
export const PURCHASE_SWIPE_DEFER_TARGET_PX = taskCardDeferLiftTargetPx;

export type PurchaseSwipeOffsetResult = {
  pos: number;
  progress: number;
  armed: boolean;
  closing: boolean;
  shouldMountRail: boolean;
};

/** Computes the revealable deferral rail width leaving the 52px face peek strip. */
export function purchaseSwipeRailWidth(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= PURCHASE_SWIPE_FACE_PEEK_PX) return 0;
  return containerWidth - PURCHASE_SWIPE_FACE_PEEK_PX;
}

/**
 * Computes left-only horizontal drag state for the `.booth-purchase-summary` action block.
 * Right-swiping while closed rubber-bands tightly (<= 10px) and never mounts or arms the rail.
 */
export function purchaseSwipeOffset(open: boolean, dx: number, railWidth: number): PurchaseSwipeOffsetResult {
  if (!Number.isFinite(dx) || !Number.isFinite(railWidth) || railWidth <= 0) {
    return { pos: 0, progress: 0, armed: false, closing: false, shouldMountRail: open };
  }
  const rest = open ? -railWidth : 0;
  const pos = taskCardSwipePosition(rest, dx, -railWidth, 0);
  const progress = taskCardSwipeProgress(pos, railWidth, 'left');
  const closing = open && dx > 0;
  const opening = !open && dx < 0;
  const armed = (opening && taskCardSwipeArmed(dx, railWidth, false))
    || (closing && taskCardSwipeArmed(dx, railWidth, true));
  const shouldMountRail = open || (opening && Math.abs(dx) > GOODS_SWIPE_DEADZONE_PX);
  return { pos, progress, armed, closing, shouldMountRail };
}

/** Decides on release whether the action block opens, closes, or snaps back. */
export function resolvePurchaseSwipeRelease(
  open: boolean,
  delta: { x: number; y: number; durationMs: number; velocityX?: number },
  locked: boolean,
  railWidth: number,
): 'open' | 'close' | null {
  if (!Number.isFinite(railWidth) || railWidth <= 0) return null;
  const direction = classifyTaskCardSwipe(delta, locked, {
    closingDirection: open ? 'right' : undefined,
    railWidth,
  });
  if (!open) return direction === 'left' ? 'open' : null;
  return direction === 'right' ? 'close' : null;
}

/** Low-tier vertical lift distance needed for the 76px compact deferral rail. */
export function purchaseDeferLiftDelta(restHeight: number): number {
  return taskCardDeferLiftDelta(restHeight, PURCHASE_SWIPE_DEFER_TARGET_PX);
}

/** Low-tier sheet GPU `translate` Y offset during drag (starts at `liftPx`, lands at `0` when open). */
export function purchaseDeferLiftOffsetY(liftPx: number, progress: number): number {
  if (!Number.isFinite(liftPx) || liftPx <= 0) return 0;
  return liftPx * (1 - taskCardDeferLiftProgress(progress));
}

export function purchaseDeferLiftDurationMs(liftPx: number): number {
  return taskCardDeferLiftMs(liftPx);
}

export function purchaseSwipeSettleDurationMs(remainingPx: number, velocityX: number): number {
  return taskCardSwipeSettleMs(remainingPx, velocityX);
}

// ── Route mode map cell gesture dispatch ─────────────────────────────────────

/**
 * Only route-editing draft mode (with no active live/practice route visit) overrides double-tap
 * and long-press on map booth cells with `openMapCell`; live run and practice rehearsal preserve
 * the user's configured `performMapBooth` actions.
 */
export function shouldUseRouteDraftCellAction(hasRouteDraft: boolean, hasRouteVisit: boolean): boolean {
  return hasRouteDraft && !hasRouteVisit;
}
