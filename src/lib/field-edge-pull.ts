import { taskCardSwipeIntent } from './swipe.ts';

// Craft.do-style dual-edge pull for the Todo and Comparison lists:
// pulling down past the top opens search, pulling up past the bottom refreshes.
// Pure state machine; the DOM hook feeds it pointer coordinates and scroll metrics.

export const FIELD_EDGE_PULL_THRESHOLD_PX = 120;
/** Visual travel ceiling of the rubber-banded indicator. */
export const FIELD_EDGE_PULL_MAX_OFFSET_PX = 104;
/** Search box widening fraction reached right before trigger (0..1 -> 0..0.8), then snapping to 1.0 on arm. */
export const FIELD_EDGE_PULL_PRE_ARM_WIDEN = 0.8;
/** Top-edge list opacity at the trigger threshold (progress = 1) and full overpull end. */
export const FIELD_EDGE_PULL_TRIGGER_OPACITY = 0.4;
export const FIELD_EDGE_PULL_END_OPACITY = 0.2;
const OVERPULL_FADE_SPAN = 0.9;
const DAMPING_PX = 120;
const EDGE_TOLERANCE_PX = 1;

export type FieldEdgePullEdge = 'top' | 'bottom';
export type FieldEdgePullPhase = 'idle' | 'pending' | 'pulling' | 'yielded';
export type FieldEdgePullAction = 'search' | 'refresh' | 'none';

export type FieldEdgePullState = {
  phase: FieldEdgePullPhase;
  edge: FieldEdgePullEdge | null;
  pointerId: number | null;
  startX: number;
  startY: number;
  /** Scroll position when the finger landed; scrolled distance is not overscroll. */
  startScrollTop: number;
  /** Whether the list was already resting at top/bottom when this touch started (anti-misoperation). */
  startedAtTop: boolean;
  startedAtBottom: boolean;
  /** The gesture has committed to the vertical axis and can no longer yield. */
  vertical: boolean;
  rawDistance: number;
  offset: number;
  progress: number;
  armed: boolean;
};

export type FieldEdgePullMetrics = { scrollTop: number; clientHeight: number; scrollHeight: number };
export type FieldEdgePullBeginInput = FieldEdgePullMetrics & {
  pointerType: string;
  pointerId: number;
  x: number;
  y: number;
  disabled?: boolean;
};
export type FieldEdgePullMoveInput = FieldEdgePullMetrics & { x: number; y: number };

export function createFieldEdgePullState(): FieldEdgePullState {
  return {
    phase: 'idle', edge: null, pointerId: null, startX: 0, startY: 0, startScrollTop: 0,
    startedAtTop: false, startedAtBottom: false, vertical: false,
    rawDistance: 0, offset: 0, progress: 0, armed: false,
  };
}

export function fieldEdgePullOffset(rawDistance: number) {
  if (!(rawDistance > 0)) return 0;
  return FIELD_EDGE_PULL_MAX_OFFSET_PX * (1 - Math.exp(-rawDistance / DAMPING_PX));
}

/** Search box widening ratio: 0 -> 0.80 smoothly before trigger, snapping to 1.00 once armed. */
export function fieldEdgePullSearchWiden(progress: number, armed: boolean): number {
  const pre = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0)) * FIELD_EDGE_PULL_PRE_ARM_WIDEN;
  return armed ? 1 : pre;
}

export type FieldEdgePullBackdropOpacity = {
  /** Opacity at the top edge right beneath the search box (1 -> 0.4 at trigger -> 0.2 at overpull end). */
  top: number;
  /** Opacity around mid-height of the list (less transparent than top). */
  mid: number;
  /** Opacity near the lower section of the list (progressively closer to opaque). */
  bottom: number;
};

/**
 * Vertical gradient opacity stops for the background list while pulling the search box down.
 * Reaches ~0.40 at trigger (`progress = 1`) and continues smoothly down to ~0.20 on overpull.
 */
export function fieldEdgePullBackdropOpacity(progress: number): FieldEdgePullBackdropOpacity {
  if (!Number.isFinite(progress) || progress <= 0) return { top: 1, mid: 1, bottom: 1 };
  const top = progress <= 1
    ? 1 - (1 - FIELD_EDGE_PULL_TRIGGER_OPACITY) * progress
    : FIELD_EDGE_PULL_TRIGGER_OPACITY
      - (FIELD_EDGE_PULL_TRIGGER_OPACITY - FIELD_EDGE_PULL_END_OPACITY)
        * Math.min(1, (progress - 1) / OVERPULL_FADE_SPAN);
  const fade = 1 - top;
  return {
    top,
    mid: 1 - fade * 0.48,
    bottom: 1 - fade * 0.14,
  };
}

function released(state: FieldEdgePullState, phase: FieldEdgePullPhase): FieldEdgePullState {
  return { ...state, phase, edge: null, rawDistance: 0, offset: 0, progress: 0, armed: false };
}

export function beginFieldEdgePull(input: FieldEdgePullBeginInput): FieldEdgePullState {
  const initial = createFieldEdgePullState();
  if (input.pointerType !== 'touch' || input.disabled) return initial;
  if (![input.x, input.y, input.scrollTop].every(Number.isFinite)) return initial;
  const startedAtTop = input.scrollTop <= EDGE_TOLERANCE_PX;
  const startedAtBottom = input.scrollTop + input.clientHeight >= input.scrollHeight - EDGE_TOLERANCE_PX;
  return {
    ...initial, phase: 'pending', pointerId: input.pointerId, startX: input.x, startY: input.y,
    startScrollTop: Math.max(0, input.scrollTop), startedAtTop, startedAtBottom,
  };
}

export function moveFieldEdgePull(state: FieldEdgePullState, input: FieldEdgePullMoveInput): FieldEdgePullState {
  if (state.phase === 'idle' || state.phase === 'yielded') return state;
  const dx = input.x - state.startX;
  const dy = input.y - state.startY;
  let vertical = state.vertical;
  if (!vertical) {
    // Shares the task card's axis cone, so a horizontal card swipe and an
    // edge pull can never both own one touch.
    const axis = taskCardSwipeIntent(dx, dy);
    if (axis === 'horizontal') return released(state, 'yielded');
    if (axis !== 'vertical') return released(state, 'pending');
    vertical = true;
  }
  const scrollTop = Math.max(0, input.scrollTop);
  const maxScroll = Math.max(0, input.scrollHeight - input.clientHeight);
  const atTop = input.scrollTop <= EDGE_TOLERANCE_PX;
  const atBottom = input.scrollTop + input.clientHeight >= input.scrollHeight - EDGE_TOLERANCE_PX;
  // Once the list actually scrolls away from an edge during a gesture, require a fresh
  // gesture after returning to that edge before entering overscroll pull.
  const startedAtTop = state.startedAtTop && atTop;
  const startedAtBottom = state.startedAtBottom && atBottom;
  let edge: FieldEdgePullEdge | null = null;
  let rawDistance = 0;
  // A short list sits at both edges: direction alone picks search or refresh.
  if (startedAtTop && dy > 0) {
    edge = 'top';
    rawDistance = dy - Math.max(0, state.startScrollTop - scrollTop);
  } else if (startedAtBottom && dy < 0) {
    edge = 'bottom';
    rawDistance = -dy - Math.max(0, Math.min(scrollTop, maxScroll) - state.startScrollTop);
  }
  if (!edge || rawDistance <= 0) return { ...released(state, 'pending'), startedAtTop, startedAtBottom, vertical };
  return {
    ...state, phase: 'pulling', edge, startedAtTop, startedAtBottom, vertical, rawDistance,
    offset: fieldEdgePullOffset(rawDistance),
    progress: rawDistance / FIELD_EDGE_PULL_THRESHOLD_PX,
    armed: rawDistance >= FIELD_EDGE_PULL_THRESHOLD_PX,
  };
}

export function finishFieldEdgePull(state: FieldEdgePullState): { action: FieldEdgePullAction; state: FieldEdgePullState } {
  const action: FieldEdgePullAction = state.phase === 'pulling' && state.armed
    ? state.edge === 'top' ? 'search' : state.edge === 'bottom' ? 'refresh' : 'none'
    : 'none';
  return { action, state: createFieldEdgePullState() };
}
