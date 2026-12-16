export type SwipeAxis = 'horizontal' | 'vertical';
export type SwipeDirection = 'left' | 'right' | 'up' | 'down';

export const taskCardSwipeDeadzone = 10;

export function classifySwipe(
  delta: { x: number; y: number; durationMs: number },
  axis: SwipeAxis,
): SwipeDirection | null {
  const { x, y, durationMs } = delta;
  // Deliberate slow drags work too; distance and direction establish intent.
  if (![x, y, durationMs].every(Number.isFinite) || durationMs < 0) return null;
  const distance = Math.abs(axis === 'horizontal' ? x : y);
  const cross = Math.abs(axis === 'horizontal' ? y : x);
  if (distance < 60 || distance < cross * 1.4) return null;
  return axis === 'horizontal' ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'up' : 'down');
}

type TaskCardSwipeDirection = 'left' | 'right';
export type TaskCardSwipeSample = { x: number; at: number };

export const taskCardVelocityWindow = 100;

export function taskCardSwipeIntent(x: number, y: number): SwipeAxis | null {
  const horizontal = Math.abs(x);
  const vertical = Math.abs(y);
  // Slightly tolerant cone so natural curved thumb arcs commit to horizontal
  // before the finger drifts; vertical requires a cleaner upright arc.
  if (horizontal >= taskCardSwipeDeadzone && horizontal >= vertical * 1.2) return 'horizontal';
  if (vertical >= 10 && vertical >= horizontal * 1.25) return 'vertical';
  return null;
}

export function taskCardSwipeVelocity(samples: readonly TaskCardSwipeSample[]) {
  const end = samples.at(-1);
  if (!end) return 0;
  const start = samples.find(sample => sample.at >= end.at - taskCardVelocityWindow && sample.at < end.at);
  return start ? (end.x - start.x) / Math.max(16, end.at - start.at) : 0;
}

export function classifyTaskCardSwipe(
  { x, y, durationMs, velocityX = x / Math.max(16, durationMs) }: { x: number; y: number; durationMs: number; velocityX?: number },
  locked: boolean,
  { closingDirection, railWidth }: { closingDirection?: TaskCardSwipeDirection; railWidth?: number } = {},
): TaskCardSwipeDirection | null {
  if (![x, y, durationMs, velocityX].every(Number.isFinite) || durationMs < 0) return null;
  if (!locked && taskCardSwipeIntent(x, y) !== 'horizontal') return null;
  const distance = Math.abs(x);
  const direction = x < 0 ? 'left' : 'right';
  const closing = direction === closingDirection;
  const width = railWidth && Number.isFinite(railWidth) && railWidth > 0 ? railWidth : 100;
  const threshold = closing ? Math.max(16, Math.min(30, width * 0.24)) : Math.max(30, Math.min(44, width * 0.36));
  const velocity = velocityX * Math.sign(x);
  if (distance >= threshold && velocity >= -0.18) return direction;
  if (distance >= (closing ? 12 : 18) && velocity >= (closing ? 0.26 : 0.36)) return direction;
  return null;
}

export function taskCardSwipePosition(rest: number, drag: number, min: number, max: number, deadzone = taskCardSwipeDeadzone): number {
  const effectiveDrag = rest === 0
    ? (Math.abs(drag) <= deadzone ? 0 : drag - Math.sign(drag) * deadzone)
    : drag;
  const raw = rest + effectiveDrag;
  if (raw >= min && raw <= max) return raw;
  if (raw > max) {
    const over = raw - max;
    // tighter rubber-band when dragging back past 0 while closing (max === 0 means right-open closing)
    if (max === 0) return max + Math.min(10, (over * 0.22) / (1 + over / 40));
    return max + Math.min(26, (over * 0.38) / (1 + over / 68));
  }
  // raw < min
  const under = min - raw;
  // tighter rubber-band when dragging back past 0 while closing (min === 0 means left-open closing)
  if (min === 0) return min - Math.min(10, (under * 0.22) / (1 + under / 40));
  return min - Math.min(26, (under * 0.38) / (1 + under / 68));
}

export function taskCardSwipeArmed(drag: number, width: number, closing: boolean): boolean {
  const safeWidth = width && Number.isFinite(width) && width > 0 ? width : 100;
  const threshold = closing ? Math.max(16, Math.min(30, safeWidth * 0.24)) : Math.max(30, Math.min(44, safeWidth * 0.36));
  return Math.abs(drag) >= threshold;
}

export function taskCardSwipeProgress(pos: number, width: number, direction: TaskCardSwipeDirection): number {
  if (!Number.isFinite(pos) || !Number.isFinite(width) || width <= 0) return 0;
  const directionalPos = direction === 'left' ? -pos : pos;
  return Math.min(1, Math.max(0, directionalPos / width));
}

export function taskCardSwipeSettleMs(remainingPx: number, velocityX: number): number {
  return Math.round(Math.max(165, Math.min(265, 225 - Math.min(60, Math.abs(velocityX) * 40) + Math.min(35, Math.sqrt(Math.max(0, remainingPx)) * 2.5))));
}

// ── Deferral rail height lift ────────────────────────────────────────────────
// The inline time wheel needs a 76px face. Shorter cards grow from their
// measured resting height while the deferral rail is revealed, and shrink
// back before the retained rail unmounts.

/** Face height the deferral wheel needs to render unclipped. */
export const taskCardDeferLiftTargetPx = 76;
/** How long a closed rail stays mounted behind the face while it settles. */
export const taskCardRailRetainMs = 280;
/** Longest lift transition; always ends before the retained rail unmounts. */
export const taskCardDeferLiftMaxMs = 240;

/**
 * Pixels a card must grow to fit the deferral wheel. Never negative: cards at
 * or above the target (standard tier, wrapped flags) do not move. Non-finite
 * or non-positive heights are treated as "unknown" and yield 0.
 */
export function taskCardDeferLiftDelta(restHeight: number, target = taskCardDeferLiftTargetPx): number {
  if (!Number.isFinite(restHeight) || !Number.isFinite(target) || restHeight <= 0) return 0;
  return Math.max(0, target - restHeight);
}

/**
 * Eased lift fraction for a 0..1 rail reveal progress (ease-out quadratic,
 * clamped). Starts at exactly 0 so the first drag frame cannot jump, and
 * front-loads growth so the wheel is mostly unclipped before it is visible.
 */
export function taskCardDeferLiftProgress(progress: number): number {
  if (!Number.isFinite(progress) || progress <= 0) return 0;
  if (progress >= 1) return 1;
  const remaining = 1 - progress;
  return 1 - remaining * remaining;
}

/**
 * Face min-height for a given rail progress: interpolates from the measured
 * resting height to the target. Returns `restHeight` unchanged when the card
 * is already at least as tall as the target (no shrink, no motion).
 */
export function taskCardDeferLiftHeight(restHeight: number, progress: number, target = taskCardDeferLiftTargetPx): number {
  const delta = taskCardDeferLiftDelta(restHeight, target);
  if (delta === 0) return restHeight;
  return restHeight + delta * taskCardDeferLiftProgress(progress);
}

/**
 * Height transition duration for a lift of `deltaPx`. Sub-pixel deltas are
 * 0ms; otherwise grows linearly with the delta (medium 12px ≈ 168ms,
 * compact 24px ≈ 207ms, minimal 34px ≈ 239ms) inside [150, 240]ms, so it
 * always finishes before the rail unmounts at `taskCardRailRetainMs`.
 */
export function taskCardDeferLiftMs(deltaPx: number): number {
  if (!Number.isFinite(deltaPx) || deltaPx <= 0.5) return 0;
  return Math.round(Math.max(150, Math.min(taskCardDeferLiftMaxMs, 130 + deltaPx * 3.2)));
}

export function shouldDismissFieldSheet(distance: number, velocity: number, height: number) {
  const threshold = Math.max(64, Math.min(112, height * .3));
  return (distance >= threshold && velocity >= -.15) || (distance >= 24 && velocity >= .62);
}

export function fieldSheetDragOffset(dy: number): number {
  if (dy >= 0) return dy;
  return -Math.min(14, Math.abs(dy) * 0.22 / (1 + Math.abs(dy) / 80));
}

export function fieldSheetBackdropOpacity(offset: number, height: number): number {
  if (offset <= 0 || height <= 0) return 1;
  return Math.max(0.15, 1 - Math.min(1, offset / Math.max(160, height * 0.85)) * 0.85);
}

export function fieldSheetReleaseDuration(remainingPx: number, velocity: number, dismiss: boolean): number {
  if (dismiss) return Math.round(Math.max(145, Math.min(245, 220 - Math.max(0, velocity) * 55 + Math.min(25, remainingPx * 0.04))));
  return Math.round(Math.max(160, Math.min(260, 175 + Math.sqrt(Math.max(0, remainingPx)) * 4.5)));
}

// A single vertical finger step routed through three contiguous zones:
//   Zone 1: dismiss offset (> 0) grows downward and shrinks upward.
//   Zone 2: content scroll (0..maxScroll).
//   Zone 3: bottom overscroll (bottomPullRaw < 0) past maxScroll.
// stepY > 0 ⇒ finger moves down: unwind bottomPull → scroll up → grow offset.
// stepY < 0 ⇒ finger moves up:   unwind offset    → scroll down → accrue bottomPull.
// `leftoverDown` reports any downward step beyond what the local zones could absorb
// (positive when offsetCapacity is false and the finger still has downward travel,
//  so callers can delegate the remainder to e.g. a map handoff).
export type FieldSheetZoneState = { offset: number; scrollTop: number; bottomPullRaw: number };
export type FieldSheetApplyResult = FieldSheetZoneState & { leftoverDown: number };

export function fieldSheetApplyStep(state: FieldSheetZoneState, stepY: number,
  maxScroll: number, offsetCapacity: boolean): FieldSheetApplyResult {
  let { offset, scrollTop, bottomPullRaw } = state;
  if (!Number.isFinite(stepY) || stepY === 0) return { offset, scrollTop, bottomPullRaw, leftoverDown: 0 };
  const max = Math.max(0, maxScroll);
  if (stepY > 0) {
    let remaining = stepY;
    if (bottomPullRaw < 0) {
      const consume = Math.min(remaining, -bottomPullRaw);
      bottomPullRaw += consume; remaining -= consume;
    }
    if (remaining > 0 && scrollTop > 0) {
      const consume = Math.min(remaining, scrollTop);
      scrollTop = Math.max(0, scrollTop - consume); remaining -= consume;
    }
    if (remaining > 0 && offsetCapacity) { offset += remaining; remaining = 0; }
    return { offset, scrollTop, bottomPullRaw, leftoverDown: remaining };
  }
  let remaining = -stepY;
  if (offset > 0) {
    const consume = Math.min(remaining, offset);
    offset = Math.max(0, offset - consume); remaining -= consume;
  }
  if (remaining > 0 && scrollTop < max) {
    const consume = Math.min(remaining, max - scrollTop);
    scrollTop = Math.min(max, scrollTop + consume); remaining -= consume;
  }
  if (remaining > 0) bottomPullRaw -= remaining;
  return { offset, scrollTop, bottomPullRaw, leftoverDown: 0 };
}
