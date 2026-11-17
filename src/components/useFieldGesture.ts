import { useCallback, useEffect, useRef } from 'react';
import type { HTMLAttributes, PointerEvent as ReactPointerEvent } from 'react';
import { classifyTaskCardSwipe } from '../lib/swipe.ts';
import type { FieldSide } from '../lib/field-preferences.ts';

type Options = {
  onSingle?: (target: HTMLElement) => void;
  onDouble?: (target: HTMLElement) => void;
  onHold?: (target: HTMLElement) => void;
  onSwipe?: (direction: FieldSide, target: HTMLElement) => void;
  onOffset?: (x: number) => void;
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
};
type Tap = { at: number; pointerType: string; scope?: string; timer: ReturnType<typeof setTimeout> };

const doubleDelay = 290;
const holdDelay = 520;
const movementTolerance = 12;
const unavailable = (target: HTMLElement) => !target.isConnected || Boolean(target.closest('[hidden],[inert],:disabled'));

function clearHold(press: Press) {
  clearTimeout(press.holdTimer);
  press.holdTimer = undefined;
}

function suppressHoldClick(target: HTMLElement, pointerId: number, pointerType: string) {
  const document = target.ownerDocument;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let released = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    clearTimeout(expiry);
    controller.abort();
  }

  function release(event: PointerEvent) {
    if (event.pointerId !== pointerId || released) return;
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
  document.addEventListener('pointerdown', event => {
    if (event.isPrimary && (released || event.pointerType === pointerType)) stop();
  }, options);
  document.addEventListener('click', suppress, options);
  document.addEventListener('dblclick', suppress, options);
  document.defaultView?.addEventListener('blur', stop, { signal: controller.signal });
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
    if (tap.current) clearTimeout(tap.current.timer);
    tap.current = null;
  }, []);

  const cancelAdditionalTouch = useCallback((event: PointerEvent) => {
    const active = press.current;
    if (!active || active.id === event.pointerId || event.isPrimary || active.phase === 'held') return;
    clearHold(active);
    if (active.phase === 'swipe') latest.current.onOffset?.(0);
    active.phase = 'cancelled';
  }, []);

  useEffect(() => () => {
    clearTap();
    if (press.current) clearHold(press.current);
    press.current = null;
    document.removeEventListener('pointerdown', cancelAdditionalTouch, true);
  }, [cancelAdditionalTouch, clearTap]);

  const holdEnabled = Boolean(options.onHold);
  useEffect(() => {
    const active = press.current;
    if (active && (options.disabled || !holdEnabled || active.scope !== options.scope)) clearHold(active);
  }, [options.disabled, options.scope, holdEnabled]);

  function finish(event: ReactPointerEvent<HTMLElement>) {
    const active = press.current;
    if (!active || active.id !== event.pointerId) return null;
    event.stopPropagation();
    press.current = null;
    clearHold(active);
    document.removeEventListener('pointerdown', cancelAdditionalTouch, true);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (active.phase === 'swipe') latest.current.onOffset?.(0);
    if (active.phase !== 'held') suppressClickUntil.current = event.timeStamp + 350;
    return active;
  }

  return {
    onPointerDown(event) {
      if (event.button !== 0) return;
      event.stopPropagation();
      if (latest.current.disabled || !event.isPrimary || press.current) return;
      suppressClickUntil.current = 0;
      const previous = tap.current;
      const secondTap = Boolean(previous && latest.current.onDouble
        && previous.scope === latest.current.scope && previous.pointerType === event.pointerType && event.timeStamp - previous.at <= doubleDelay);
      if (secondTap) clearTap();
      const active: Press = {
        id: event.pointerId, pointerType: event.pointerType,
        x: event.clientX, y: event.clientY, startedAt: event.timeStamp, secondTap, scope: latest.current.scope,
        phase: 'tap', hasHold: Boolean(latest.current.onHold),
      };
      press.current = active;
      const target = event.currentTarget;
      if (active.hasHold) active.holdTimer = setTimeout(() => {
        const { disabled, scope, onHold } = latest.current;
        if (press.current !== active || active.phase !== 'tap' || disabled || active.scope !== scope || !onHold || unavailable(target)
          || target.ownerDocument.hidden) return;
        active.phase = 'held';
        clearTap();
        suppressHoldClick(target, active.id, active.pointerType);
        onHold(target);
      }, holdDelay);
      document.addEventListener('pointerdown', cancelAdditionalTouch, true);
      try { event.currentTarget.setPointerCapture?.(event.pointerId); }
      catch { /* The pointer may already have been released by the browser. */ }
    },
    onPointerMove(event) {
      const active = press.current;
      if (!active || active.id !== event.pointerId) return;
      event.stopPropagation();
      if (active.phase === 'cancelled' || active.phase === 'held') return;
      const x = event.clientX - active.x;
      const y = event.clientY - active.y;
      if (active.phase === 'tap' && Math.hypot(x, y) > movementTolerance) {
        clearHold(active);
        if (latest.current.onSwipe && Math.abs(x) > Math.abs(y) * 1.25) active.phase = 'swipe';
        else if (!latest.current.onSwipe || Math.abs(y) > Math.abs(x) * 1.25) active.phase = 'cancelled';
      }
      if (active.phase === 'swipe') latest.current.onOffset?.(x);
    },
    onPointerUp(event) {
      const active = finish(event);
      if (!active || active.phase === 'held' || active.phase === 'cancelled' || latest.current.disabled
        || active.scope !== latest.current.scope || unavailable(event.currentTarget)) return;
      const { onSingle, onDouble, onSwipe } = latest.current;
      const target = event.currentTarget;
      const x = event.clientX - active.x;
      const y = event.clientY - active.y;
      const durationMs = event.timeStamp - active.startedAt;
      if (active.phase === 'swipe' || Math.hypot(x, y) > movementTolerance) {
        const direction = classifyTaskCardSwipe({ x, y, durationMs }, active.phase === 'swipe');
        if (direction) onSwipe?.(direction, target);
        return;
      }
      if (active.hasHold && durationMs >= holdDelay) return;
      if (onDouble && active.secondTap) {
        onDouble(target);
        return;
      }
      if (!onDouble) {
        onSingle?.(target);
        return;
      }
      clearTap();
      const timer = setTimeout(() => {
        tap.current = null;
        if (!unavailable(target) && !latest.current.disabled && active.scope === latest.current.scope) onSingle?.(target);
      }, doubleDelay);
      tap.current = { at: event.timeStamp, pointerType: event.pointerType, scope: active.scope, timer };
    },
    onPointerCancel: finish,
    onLostPointerCapture: finish,
    onClick(event) {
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
      event.preventDefault();
      event.stopPropagation();
    },
    onContextMenu(event) {
      const pointerTypes = [(event.nativeEvent as Partial<PointerEvent>).pointerType, press.current?.pointerType];
      if (pointerTypes.some(type => type === 'touch' || type === 'pen')) event.preventDefault();
    },
  };
}
