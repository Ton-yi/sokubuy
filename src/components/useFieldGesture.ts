import { useCallback, useEffect, useRef } from 'react';
import type { HTMLAttributes, PointerEvent as ReactPointerEvent } from 'react';
import { classifyTaskCardSwipe, taskCardSwipeIntent, taskCardSwipeVelocity, taskCardVelocityWindow, type TaskCardSwipeSample } from '../lib/swipe.ts';
import type { FieldSide } from '../lib/field-preferences.ts';
import { clearFieldPointerHeld, markFieldPointerHeld } from '../lib/field-nav-gesture-guard.ts';

type Options = {
  onSingle?: (target: HTMLElement) => void;
  onDouble?: (target: HTMLElement) => void;
  onHold?: (target: HTMLElement) => void;
  /**
   * `true` once a press that can still become a hold has lasted 120ms. Always followed by one `false`: when the
   * hold runs, or on release, movement, cancel, interruption and unmount. Needs `onHold`.
   */
  onPressing?: (active: boolean) => void;
  /** Runs on release of a tap that still has to wait out the double-tap window. For visual previews only. */
  onPendingTap?: (target: HTMLElement) => void;
  /** The waiting tap was dropped and `onSingle` will not run for it. Not called on unmount. */
  onPendingTapCancel?: () => void;
  onSwipe?: (direction: FieldSide, target: HTMLElement, meta?: { pointerType: string }) => void;
  onOffset?: (x: number) => void;
  onSwipeRelease?: (info: { x: number; velocityX: number }) => void;
  swipeClosingDirection?: FieldSide;
  swipeWidth?: number | ((direction: FieldSide) => number | undefined);
  retainNativeClick?: boolean;
  disabled?: boolean;
  scope?: string;
};
type Handlers = Pick<HTMLAttributes<HTMLElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onLostPointerCapture' | 'onClick' | 'onDoubleClick' | 'onContextMenu'>;
type Press = {
  id: number;
  pointerType: string;
  x: number;
  y: number;
  startedAt: number;
  secondTap: boolean;
  scope?: string;
  phase: 'tap' | 'swipe' | 'held' | 'cancelled';
  hasHold: boolean;
  holdTimer?: ReturnType<typeof setTimeout>;
  pressingTimer?: ReturnType<typeof setTimeout>;
  /** Set while `onPressing(true)` is out. Calling it reports `false` once. */
  endPressing?: () => void;
  samples?: TaskCardSwipeSample[];
  observer: AbortController;
};
type Tap = { at: number; pointerType: string; scope?: string; timer: ReturnType<typeof setTimeout> };

const doubleDelay = 290;
const holdDelay = 520;
const pressingDelay = 120;
const movementTolerance = 12;
const unavailable = (target: HTMLElement) => !target.isConnected || Boolean(target.closest('[hidden],[inert],:disabled'));
const claimedPointerEvents = new WeakSet<PointerEvent>();

function clearHold(press: Press) {
  clearTimeout(press.holdTimer);
  clearTimeout(press.pressingTimer);
  press.holdTimer = undefined;
  press.pressingTimer = undefined;
  const end = press.endPressing;
  press.endPressing = undefined;
  end?.();
}

export function suppressReleaseClick(target: HTMLElement, pointerId: number, pointerType: string, phase: 'drag' | 'hold' | 'released') {
  const document = target.ownerDocument;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let released = phase === 'released';
  let expiry = released ? setTimeout(stop, 350) : undefined;

  function stop() {
    clearTimeout(expiry);
    controller.abort();
  }

  function release(event: PointerEvent) {
    if (event.pointerId !== pointerId || released) return;
    if (phase === 'hold') claimedPointerEvents.add(event);
    released = true;
    expiry = setTimeout(stop, 350);
  }

  function suppress(event: MouseEvent) {
    if (!released || event.detail === 0) return;
    if ('pointerId' in event && typeof event.pointerId === 'number' && event.pointerId >= 0 && event.pointerId !== pointerId) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  // The action may hide its button or replace it with a dialog. The browser
  // click from this pointer's release must not activate the new surface.
  document.addEventListener('pointerup', release, options);
  document.addEventListener('pointercancel', release, options);
  if (phase === 'hold') document.addEventListener('pointermove', event => {
    // An outer rail can already be tracking a press on a nested control.
    // Once that control handles the hold, the same pointer cannot start a drag.
    if (!released && event.pointerId === pointerId) claimedPointerEvents.add(event);
  }, options);
  document.addEventListener('pointerdown', event => {
    if (event.isPrimary && (released || event.pointerType === pointerType)) stop();
  }, options);
  document.addEventListener('click', suppress, options);
  document.addEventListener('dblclick', suppress, options);
  document.defaultView?.addEventListener('blur', stop, { signal: controller.signal });
}

function capturePointer(target: HTMLElement, pointerId: number) {
  try { target.setPointerCapture?.(pointerId); }
  catch { /* The pointer may already have been released by the browser. */ }
}

function addSwipeSample(samples: TaskCardSwipeSample[], x: number, at: number) {
  samples.push({ x, at });
  while (samples.length > 1 && samples[0].at < at - taskCardVelocityWindow) samples.shift();
}

// The gesture surface needs touch-action: pan-y so scrolling cancels a press
// while the app still receives horizontal movement. Keep it separate from inputs.
export function useFieldGesture(options: Options): Handlers {
  const press = useRef<Press | null>(null);
  const tap = useRef<Tap | null>(null);
  const suppressClickUntil = useRef(0);
  const latest = useRef(options);
  latest.current = options;

  const clearTap = useCallback(() => {
    if (!tap.current) return;
    clearTimeout(tap.current.timer);
    tap.current = null;
    latest.current.onPendingTapCancel?.();
  }, []);

  const resetPress = useCallback((active: Press) => {
    press.current = null;
    clearHold(active);
    if (active.phase === 'held') clearFieldPointerHeld(active.id);
    active.observer.abort();
  }, []);

  useEffect(() => () => {
    // Not clearTap: an unmounting owner has no preview left to revert.
    clearTimeout(tap.current?.timer);
    tap.current = null;
    if (press.current) resetPress(press.current);
  }, [resetPress]);

  const holdEnabled = Boolean(options.onHold);
  useEffect(() => {
    const active = press.current;
    if (active && (options.disabled || !holdEnabled || active.scope !== options.scope)) clearHold(active);
  }, [options.disabled, options.scope, holdEnabled]);

  function finish(event: ReactPointerEvent<HTMLElement>) {
    const active = press.current;
    if (!active || active.id !== event.pointerId) return null;
    if (!latest.current.retainNativeClick) event.stopPropagation();
    resetPress(active);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (active.phase === 'swipe') latest.current.onOffset?.(0);
    suppressClickUntil.current = event.timeStamp + 350;
    return active;
  }

  return {
    onPointerDown(event) {
      if (event.button !== 0) return;
      const { disabled, onDouble, onHold, onSwipe, retainNativeClick, scope } = latest.current;
      if (!retainNativeClick) event.stopPropagation();
      if (disabled || !event.isPrimary) return;
      if (press.current) return;
      clearFieldPointerHeld(event.pointerId);
      suppressClickUntil.current = 0;
      const previous = tap.current;
      const secondTap = Boolean(previous && onDouble
        && previous.scope === scope && previous.pointerType === event.pointerType && event.timeStamp - previous.at <= doubleDelay);
      if (secondTap) clearTap();
      const active: Press = {
        id: event.pointerId, pointerType: event.pointerType,
        x: event.clientX, y: event.clientY, startedAt: event.timeStamp, secondTap, scope,
        phase: 'tap', hasHold: Boolean(onHold), samples: onSwipe ? [{ x: 0, at: event.timeStamp }] : undefined,
        observer: new AbortController(),
      };
      press.current = active;
      const target = event.currentTarget;
      if (active.hasHold && latest.current.onPressing) active.pressingTimer = setTimeout(() => {
        const { disabled, scope, onHold, onPressing } = latest.current;
        if (press.current !== active || active.phase !== 'tap' || disabled || active.scope !== scope || !onHold || !onPressing
          || unavailable(target)) return;
        // Ends through the callback that started it, even if the owner has dropped `onPressing` by then.
        active.endPressing = () => onPressing(false);
        onPressing(true);
      }, pressingDelay);
      if (active.hasHold) active.holdTimer = setTimeout(() => {
        const { disabled, scope, onHold } = latest.current;
        clearHold(active);
        if (press.current !== active || active.phase !== 'tap' || disabled || active.scope !== scope || !onHold || unavailable(target)
          || target.ownerDocument.hidden) return;
        active.phase = 'held';
        markFieldPointerHeld(active.id, typeof performance !== 'undefined' ? performance.now() : Date.now());
        clearTap();
        suppressReleaseClick(target, active.id, active.pointerType, 'hold');
        onHold(target);
      }, holdDelay);
      const doc = target.ownerDocument;
      const listenerOptions = { capture: true, signal: active.observer.signal };
      // Mobile browsers can steal a horizontal swipe into native vertical pan once
      // the finger drifts down. A non-passive touchmove lets us prevent default
      // the moment horizontal intent locks, so the browser never fires
      // pointercancel for the remainder of the gesture.
      if (event.pointerType === 'touch' && onSwipe) {
        doc.addEventListener('touchmove', (touchEvent: TouchEvent) => {
          if (press.current !== active) return;
          if (active.phase === 'cancelled' || active.phase === 'held') return;
          // Multi-touch (pinch/zoom) must never promote this press into a swipe.
          if (touchEvent.touches.length > 1) return;
          const touch = touchEvent.touches[0] ?? touchEvent.changedTouches[0];
          if (!touch) return;
          const x = touch.clientX - active.x;
          const y = touch.clientY - active.y;
          if (active.phase === 'tap' && taskCardSwipeIntent(x, y) === 'horizontal') {
            // Lock horizontal immediately — the pointermove that would normally
            // decide this may arrive slightly later or not at all.
            active.phase = 'swipe';
            clearTap();
            clearHold(active);
            if (latest.current.retainNativeClick) {
              claimedPointerEvents.add(touchEvent as unknown as PointerEvent);
              capturePointer(target, active.id);
            }
            suppressReleaseClick(target, active.id, active.pointerType, 'drag');
          }
          if (active.phase === 'swipe' && touchEvent.cancelable) touchEvent.preventDefault();
        }, { capture: true, passive: false, signal: active.observer.signal });
      }
      const interrupt = () => {
        resetPress(active);
        if (active.phase === 'swipe') latest.current.onOffset?.(0);
      };
      doc.addEventListener('pointerdown', down => {
        // WebKit can lose the release during system input. A new primary
        // contact of the same type supersedes it, even with a reused ID.
        if (down.isPrimary) {
          if (down.button === 0 && down.pointerType === active.pointerType) interrupt();
        } else if (down.pointerId !== active.id && active.phase !== 'held') {
          clearHold(active);
          if (active.phase === 'swipe') latest.current.onOffset?.(0);
          active.phase = 'cancelled';
        }
      }, listenerOptions);
      doc.defaultView?.addEventListener('blur', interrupt, { signal: active.observer.signal });
      doc.addEventListener('visibilitychange', () => { if (doc.hidden) interrupt(); }, listenerOptions);
      if (!retainNativeClick) {
        capturePointer(target, event.pointerId);
      } else {
        // Native controls keep their pointer until a horizontal drag wins. A
        // release outside the observer must still end an unclaimed press.
        const finishOutside = (up: PointerEvent) => {
          if (press.current !== active || up.pointerId !== active.id || up.composedPath().includes(target)) return;
          interrupt();
        };
        doc.addEventListener('pointerup', finishOutside, listenerOptions);
        doc.addEventListener('pointercancel', finishOutside, listenerOptions);
      }
    },
    onPointerMove(event) {
      const active = press.current;
      if (!active || active.id !== event.pointerId) return;
      const { disabled, onSwipe, onOffset, retainNativeClick, scope } = latest.current;
      if (!retainNativeClick) event.stopPropagation();
      if (active.phase === 'cancelled' || active.phase === 'held') return;
      if (claimedPointerEvents.has(event.nativeEvent) || disabled || active.scope !== scope) {
        clearHold(active);
        clearTap();
        if (active.phase === 'swipe') onOffset?.(0);
        active.phase = 'cancelled';
        return;
      }
      const x = event.clientX - active.x;
      const y = event.clientY - active.y;
      if (active.samples) addSwipeSample(active.samples, x, event.timeStamp);
      if (active.phase === 'tap') {
        const intent = onSwipe ? taskCardSwipeIntent(x, y) : null;
        if (intent || Math.hypot(x, y) > movementTolerance) clearHold(active);
        if (intent === 'horizontal') {
          active.phase = 'swipe';
          clearTap();
          const target = event.currentTarget;
          if (retainNativeClick) {
            // Let nested gesture controls see this sample so they can cancel
            // their own tap or hold before capture transfers to the rail.
            claimedPointerEvents.add(event.nativeEvent);
            capturePointer(target, event.pointerId);
          }
          suppressReleaseClick(target, active.id, active.pointerType, 'drag');
        } else if (intent === 'vertical' || !onSwipe && Math.hypot(x, y) > movementTolerance) {
          active.phase = 'cancelled';
          if (retainNativeClick) {
            claimedPointerEvents.add(event.nativeEvent);
            suppressReleaseClick(event.currentTarget, active.id, active.pointerType, 'drag');
          }
        }
      }
      if (active.phase === 'swipe') {
        // Keep claiming each subsequent pointermove so nested tap/hold handlers
        // (which watch claimedPointerEvents) cancel cleanly even after lock.
        if (retainNativeClick) claimedPointerEvents.add(event.nativeEvent);
        onOffset?.(x);
      }
    },
    onPointerUp(event) {
      const active = finish(event);
      if (!active || claimedPointerEvents.has(event.nativeEvent) || active.phase === 'held' || active.phase === 'cancelled' || latest.current.disabled
        || active.scope !== latest.current.scope || unavailable(event.currentTarget)) return;
      const { onDouble, onSwipe, onSwipeRelease, retainNativeClick, swipeClosingDirection, swipeWidth } = latest.current;
      const target = event.currentTarget;
      const x = event.clientX - active.x;
      const y = event.clientY - active.y;
      const durationMs = event.timeStamp - active.startedAt;
      const locked = active.phase === 'swipe';
      const releaseIntent = active.samples ? taskCardSwipeIntent(x, y) : null;
      if (locked || releaseIntent || Math.hypot(x, y) > movementTolerance) {
        clearTap();
        if (retainNativeClick && !locked) suppressReleaseClick(target, active.id, active.pointerType, 'released');
        if (!onSwipe || !active.samples) return;
        addSwipeSample(active.samples, x, event.timeStamp);
        const velocityX = taskCardSwipeVelocity(active.samples);
        onSwipeRelease?.({ x, velocityX });
        const releaseDirection = x < 0 ? 'left' : 'right';
        const railWidth = typeof swipeWidth === 'function' ? swipeWidth(releaseDirection) : swipeWidth;
        const direction = classifyTaskCardSwipe({ x, y, durationMs, velocityX }, locked,
          { closingDirection: swipeClosingDirection, railWidth });
        if (direction) {
          if (!locked && retainNativeClick) claimedPointerEvents.add(event.nativeEvent);
          onSwipe(direction, target, { pointerType: active.pointerType });
        }
        return;
      }
      if (active.hasHold && durationMs >= holdDelay) return;
      if (onDouble && active.secondTap) {
        onDouble(target);
        return;
      }
      if (!onDouble) {
        latest.current.onSingle?.(target);
        return;
      }
      clearTap();
      const timer = setTimeout(() => {
        // Cleared first, so a tap that resolves normally never reports a cancel.
        tap.current = null;
        if (unavailable(target) || latest.current.disabled || active.scope !== latest.current.scope) {
          latest.current.onPendingTapCancel?.();
          return;
        }
        latest.current.onSingle?.(target);
      }, doubleDelay);
      tap.current = { at: event.timeStamp, pointerType: event.pointerType, scope: active.scope, timer };
      latest.current.onPendingTap?.(target);
    },
    onPointerCancel: finish,
    onLostPointerCapture(event) {
      if (event.target === event.currentTarget) finish(event);
    },
    onClick(event) {
      if (latest.current.retainNativeClick) return;
      event.preventDefault();
      event.stopPropagation();
      if (latest.current.disabled) return;
      if (event.detail !== 0 && suppressClickUntil.current && event.timeStamp <= suppressClickUntil.current) {
        suppressClickUntil.current = 0;
        return;
      }
      // Native keyboard, assistive-technology and programmatic button clicks
      // reach the same primary action without waiting for a second pointer tap.
      clearTap();
      latest.current.onSingle?.(event.currentTarget);
    },
    onDoubleClick(event) {
      if (latest.current.retainNativeClick) return;
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu(event) {
      const pointerTypes = [(event.nativeEvent as Partial<PointerEvent>).pointerType, press.current?.pointerType];
      if (pointerTypes.some(type => type === 'touch' || type === 'pen')) event.preventDefault();
    },
  };
}
