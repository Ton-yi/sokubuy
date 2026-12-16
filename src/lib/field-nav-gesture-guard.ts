export const FIELD_NAV_SWIPE_UP_MIN_PX = 30;
export const FIELD_NAV_SWIPE_UP_RATIO = 1.35;
export const FIELD_NAV_CLICK_SUPPRESS_MS = 420;

type PressStart = {
  id: number;
  x: number;
  y: number;
  at: number;
  held: boolean;
};

type HoldListener = (pointerId: number, at: number) => void;

const activeHeldPointers = new Map<number, number>();
const holdListeners = new Set<HoldListener>();

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Records that `useFieldGesture` entered the `held` phase for `pointerId`.
 * Shared across nested controls and outer nav gesture containers so a hold
 * immediately blocks same-press swipe-up, tap, and synthetic release clicks.
 */
export function markFieldPointerHeld(pointerId: number, at: number = nowMs()): void {
  activeHeldPointers.set(pointerId, at);
  for (const listener of holdListeners) listener(pointerId, at);
}

/** Clears any prior hold lock when a fresh primary press begins with `pointerId`. */
export function clearFieldPointerHeld(pointerId: number): void {
  activeHeldPointers.delete(pointerId);
}

export function isFieldPointerHeld(pointerId: number): boolean {
  return activeHeldPointers.has(pointerId);
}

export function subscribeFieldPointerHeld(listener: HoldListener): () => void {
  holdListeners.add(listener);
  return () => {
    holdListeners.delete(listener);
  };
}

export type FieldNavFinishResult = {
  blockedByHold: boolean;
  shouldOpenSwipe: boolean;
};

export interface FieldNavGestureGuard {
  beginPress(pointerId: number, point: { x: number; y: number; at: number }): void;
  hasActivePointer(pointerId: number): boolean;
  markHeld(pointerId: number, at?: number): void;
  isPointerHeld(pointerId: number): boolean;
  isHoldBlockingMenu(at?: number): boolean;
  finishPress(pointerId: number, point: { x: number; y: number; at: number }): FieldNavFinishResult;
  cancelPress(pointerId?: number, at?: number): void;
  shouldSuppressClick(at: number, detail: number): boolean;
  notifyKeyboardActivation(): void;
}

export function createFieldNavGestureGuard(): FieldNavGestureGuard {
  let active: PressStart | undefined;
  const heldIds = new Set<number>();
  let swipeSuppressUntil = 0;
  let holdSuppressUntil = 0;

  return {
    beginPress(pointerId, point) {
      heldIds.delete(pointerId);
      swipeSuppressUntil = 0;
      holdSuppressUntil = 0;
      active = {
        id: pointerId,
        x: point.x,
        y: point.y,
        at: point.at,
        held: false,
      };
    },

    hasActivePointer(pointerId) {
      return active?.id === pointerId;
    },

    markHeld(pointerId, at = nowMs()) {
      heldIds.add(pointerId);
      if (active && active.id === pointerId) active.held = true;
      holdSuppressUntil = Math.max(holdSuppressUntil, at + FIELD_NAV_CLICK_SUPPRESS_MS);
    },

    isPointerHeld(pointerId) {
      return heldIds.has(pointerId) || (active?.id === pointerId && active.held) || isFieldPointerHeld(pointerId);
    },

    isHoldBlockingMenu(at = nowMs()) {
      if (active?.held) return true;
      return holdSuppressUntil > 0 && at <= holdSuppressUntil;
    },

    finishPress(pointerId, point) {
      const start = active;
      if (start && start.id === pointerId) active = undefined;
      const wasHeld = heldIds.delete(pointerId) || Boolean(start?.id === pointerId && start.held) || isFieldPointerHeld(pointerId);
      clearFieldPointerHeld(pointerId);

      if (wasHeld) {
        holdSuppressUntil = Math.max(holdSuppressUntil, point.at + FIELD_NAV_CLICK_SUPPRESS_MS);
        return { blockedByHold: true, shouldOpenSwipe: false };
      }
      if (!start || start.id !== pointerId) {
        return { blockedByHold: false, shouldOpenSwipe: false };
      }

      const lift = start.y - point.y;
      const horizontal = Math.abs(point.x - start.x);
      if (lift < FIELD_NAV_SWIPE_UP_MIN_PX || lift < horizontal * FIELD_NAV_SWIPE_UP_RATIO) {
        return { blockedByHold: false, shouldOpenSwipe: false };
      }

      swipeSuppressUntil = point.at + FIELD_NAV_CLICK_SUPPRESS_MS;
      return { blockedByHold: false, shouldOpenSwipe: true };
    },

    cancelPress(pointerId, at = nowMs()) {
      if (pointerId === undefined) {
        if (active?.held) holdSuppressUntil = Math.max(holdSuppressUntil, at + FIELD_NAV_CLICK_SUPPRESS_MS);
        active = undefined;
        return;
      }
      const wasHeld = heldIds.delete(pointerId) || Boolean(active?.id === pointerId && active.held) || isFieldPointerHeld(pointerId);
      if (active?.id === pointerId) active = undefined;
      clearFieldPointerHeld(pointerId);
      if (wasHeld) {
        holdSuppressUntil = Math.max(holdSuppressUntil, at + FIELD_NAV_CLICK_SUPPRESS_MS);
      }
    },

    shouldSuppressClick(at, detail) {
      if (holdSuppressUntil > 0 && at <= holdSuppressUntil) return true;
      if (detail !== 0 && swipeSuppressUntil > 0 && at <= swipeSuppressUntil) return true;
      return false;
    },

    notifyKeyboardActivation() {
      swipeSuppressUntil = 0;
      holdSuppressUntil = 0;
    },
  };
}
