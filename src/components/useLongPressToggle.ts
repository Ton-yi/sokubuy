import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { suppressReleaseClick } from './useFieldGesture.ts';

export const LONG_PRESS_TOGGLE_MS = 420;
export const LONG_PRESS_MOVE_TOLERANCE_PX = 8;
export const LONG_PRESS_FEEDBACK_DELAY_MS = 120;
const interactiveTarget = 'button, a, input, select, textarea, label, summary, [role="button"], [role="switch"], [data-no-long-press]';

/** True once the pointer has drifted far enough that the press is a scroll or swipe, not a hold. */
export function exceedsLongPressTolerance(dx: number, dy: number, tolerance = LONG_PRESS_MOVE_TOLERANCE_PX) {
  return Math.abs(dx) > tolerance || Math.abs(dy) > tolerance;
}

type Options = {
  onLongPress: () => void;
  enabled?: boolean;
  /** Presses that begin on a nested button, link or field never count. Defaults to true. */
  ignoreInteractive?: boolean;
  delayMs?: number;
  tolerancePx?: number;
};

type Press = { id: number; x: number; y: number; pointerType: string; target: HTMLElement };

/**
 * Pointer-driven long press. It never moves or captures the pointer, so scrolling and the
 * host's own tap and swipe handling keep working. `fired()` stays true from the moment the
 * hold completes until the next pointer press, so a host can skip the tap that follows the
 * release. The trailing click is also swallowed.
 */
export function useLongPressToggle({ onLongPress, enabled = true, ignoreInteractive = true,
  delayMs = LONG_PRESS_TOGGLE_MS, tolerancePx = LONG_PRESS_MOVE_TOLERANCE_PX }: Options) {
  const [pressing, setPressing] = useState(false);
  const latest = useRef({ onLongPress, enabled });
  latest.current = { onLongPress, enabled };
  const press = useRef<Press | undefined>(undefined);
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const feedback = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const didFire = useRef(false);
  const swallowClick = useRef(false);
  const swallowTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearTimers = useCallback(() => {
    clearTimeout(hold.current);
    clearTimeout(feedback.current);
    hold.current = feedback.current = undefined;
  }, []);

  const cancel = useCallback(() => {
    clearTimers();
    press.current = undefined;
    setPressing(false);
  }, [clearTimers]);

  useEffect(() => () => {
    clearTimeout(hold.current);
    clearTimeout(feedback.current);
    clearTimeout(swallowTimer.current);
  }, []);

  useEffect(() => { if (!enabled) cancel(); }, [enabled, cancel]);

  return {
    pressing,
    fired: () => didFire.current,
    handlers: {
      onPointerDown(event: PointerEvent<HTMLElement>) {
        didFire.current = false;
        swallowClick.current = false;
        clearTimeout(swallowTimer.current);
        cancel();
        if (!latest.current.enabled || !event.isPrimary || event.button !== 0) return;
        const nested = event.target instanceof Element ? event.target.closest(interactiveTarget) : null;
        if (ignoreInteractive && nested && nested !== event.currentTarget && event.currentTarget.contains(nested)) return;
        const active: Press = { id: event.pointerId, x: event.clientX, y: event.clientY, pointerType: event.pointerType, target: event.currentTarget };
        press.current = active;
        feedback.current = setTimeout(() => { if (press.current === active) setPressing(true); }, LONG_PRESS_FEEDBACK_DELAY_MS);
        hold.current = setTimeout(() => {
          if (press.current !== active || !latest.current.enabled) return;
          clearTimers();
          press.current = undefined;
          setPressing(false);
          didFire.current = true;
          // The release must not tap, open a native picker or click through to the host control.
          suppressReleaseClick(active.target, active.id, active.pointerType, 'hold');
          swallowClick.current = true;
          swallowTimer.current = setTimeout(() => { swallowClick.current = false; }, 900);
          try { navigator.vibrate?.(16); } catch { /* Vibration is optional. */ }
          latest.current.onLongPress();
        }, delayMs);
      },
      onPointerMove(event: PointerEvent<HTMLElement>) {
        const active = press.current;
        if (!active || active.id !== event.pointerId) return;
        if (exceedsLongPressTolerance(event.clientX - active.x, event.clientY - active.y, tolerancePx)) cancel();
      },
      onPointerUp(event: PointerEvent<HTMLElement>) {
        if (press.current?.id === event.pointerId) cancel();
      },
      onPointerCancel() { cancel(); },
      onClickCapture(event: MouseEvent<HTMLElement>) {
        if (!swallowClick.current) return;
        swallowClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
      onContextMenu(event: MouseEvent<HTMLElement>) {
        // Touch long presses raise a callout or context menu on some browsers.
        if (didFire.current || press.current) event.preventDefault();
      },
    },
  };
}
