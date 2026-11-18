import { useEffect, useRef, type RefObject } from 'react';
import { shouldDismissFieldSheet } from '../lib/swipe.ts';

type Point = { x: number; y: number; at: number };
type Drag = {
  id: number;
  start: Point;
  samples: Point[];
  canMove: boolean;
  canExpand: boolean;
  startDistance: number;
  keyboardInput?: HTMLElement;
  moving?: 'down' | 'up';
};

type DragOptions = {
  scrollArea?: RefObject<HTMLElement | null>;
  allowDragFrom?: (control: Element) => boolean;
  keyboardInput?: () => HTMLElement | undefined;
};

const releaseMs = 170;
const controls = 'input, textarea, select, a, dialog, [contenteditable], [role=listbox], [data-no-swipe], [data-field-sheet-pull]';
const grips = '.field-sheet-grip, [data-field-sheet-grip]';

export function useFieldSheetDrag(panel: RefObject<HTMLElement | null>, close: () => void, dragBody: boolean, disabled: boolean,
  expand?: () => void, options?: DragOptions) {
  const latest = useRef({ close, dragBody, disabled, expand, options });
  latest.current = { close, dragBody, disabled, expand, options };

  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const sheet = element;
    let drag: Drag | undefined;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    let suppressClickUntil = 0;

    function start(target: EventTarget | null, id: number, point: Point) {
      const { disabled, dragBody, options } = latest.current;
      if (drag || releaseTimer || disabled || !(target instanceof Element)) return;
      suppressClickUntil = 0;
      const control = target.closest(controls);
      const pullArea = control?.hasAttribute('data-field-sheet-pull') === true;
      if (control && !pullArea && !options?.allowDragFrom?.(control)) return;
      const grip = target.closest(grips);
      if (!grip && !dragBody) return;
      const scroller = options?.scrollArea?.current ?? sheet;
      // Media and the purchase summary can dismiss from their current scroll position.
      // Keep upward movement there for scrolling and horizontal movement for the gallery.
      const canMove = pullArea || Boolean(grip) || scroller.scrollTop <= 1;
      const keyboardInput = grip ? undefined : options?.keyboardInput?.();
      // A nested card still recognizes short moves as taps.
      if (canMove || keyboardInput) drag = { id, start: point, samples: [point], canMove, canExpand: !pullArea && Boolean(latest.current.expand),
        keyboardInput, startDistance: control && !pullArea ? 13 : 7 };
    }

    function move(event: Event, id: number, point: Point) {
      if (!drag || drag.id !== id) return;
      if (latest.current.disabled) { cancel(); return; }
      const dx = point.x - drag.start.x;
      const dy = point.y - drag.start.y;
      if (!drag.moving) {
        if ((dy < -7 && !drag.canExpand) || (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy))) { drag = undefined; return; }
        if (Math.abs(dy) < drag.startDistance || Math.abs(dy) < Math.abs(dx) * 1.2) return;
        if (dy > 0 && drag.keyboardInput) {
          // End this gesture at the keyboard. The next pull can dismiss the drawer.
          const input = drag.keyboardInput;
          drag = undefined;
          suppressClickUntil = point.at + 400;
          if (event.cancelable) event.preventDefault();
          input.blur();
          return;
        }
        if (!drag.canMove || !event.cancelable) { drag = undefined; return; }
        drag.moving = dy > 0 ? 'down' : 'up';
        sheet.dataset.sheetMotion = 'dragging';
        if (event instanceof PointerEvent) {
          try { sheet.setPointerCapture(event.pointerId); }
          catch { /* Continue under window capture after the browser releases the pointer. */ }
        }
      }
      if (!event.cancelable) { cancel(); return; }
      // Let the sheet keep native scrolling until a downward pull is recognized.
      event.preventDefault();
      drag.samples = [...drag.samples.filter(sample => point.at - sample.at <= 100), point];
      if (drag.moving === 'up') sheet.style.setProperty('--field-sheet-expansion', `${Math.max(0, -dy)}px`);
      else sheet.style.setProperty('--field-sheet-offset', `${Math.max(0, dy)}px`);
    }

    function settle(at: number, dismiss: boolean) {
      suppressClickUntil = at + 400;
      sheet.dataset.sheetMotion = dismiss ? 'closing' : 'settling';
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      sheet.style.setProperty('--field-sheet-offset', dismiss ? `${sheet.offsetHeight + 24}px` : '0px');
      releaseTimer = setTimeout(() => {
        releaseTimer = undefined;
        if (dismiss && !latest.current.disabled) latest.current.close();
        sheet.dataset.sheetMotion = 'rest';
        sheet.style.removeProperty('--field-sheet-offset');
        sheet.style.removeProperty('--field-sheet-expansion');
      }, reducedMotion ? 0 : releaseMs);
    }

    function finish(id: number, point: Point) {
      if (!drag || drag.id !== id) return;
      const ended = drag;
      drag = undefined;
      if (!ended.moving) return;
      const distance = point.y - ended.start.y;
      const recent = ended.samples.find(sample => point.at - sample.at <= 100);
      const velocity = recent ? (point.y - recent.y) / Math.max(16, point.at - recent.at) : 0;
      if (ended.moving === 'up') {
        if (!latest.current.disabled && (distance < -42 || (distance < -18 && velocity < -.45))) latest.current.expand?.();
        sheet.style.removeProperty('--field-sheet-expansion');
        settle(point.at, false);
        return;
      }
      settle(point.at, !latest.current.disabled && shouldDismissFieldSheet(distance, velocity, sheet.offsetHeight));
    }

    function cancel(at = performance.now()) {
      if (drag?.moving) {
        sheet.style.removeProperty('--field-sheet-expansion');
        settle(at, false);
      }
      drag = undefined;
    }

    function pointerDown(event: PointerEvent) {
      if (event.pointerType === 'touch' || event.button !== 0 || !event.isPrimary) return;
      start(event.target, event.pointerId, { x: event.clientX, y: event.clientY, at: event.timeStamp });
    }
    function pointerMove(event: PointerEvent) {
      if (event.pointerType !== 'touch') move(event, event.pointerId, { x: event.clientX, y: event.clientY, at: event.timeStamp });
    }
    function pointerUp(event: PointerEvent) {
      if (event.pointerType !== 'touch') finish(event.pointerId, { x: event.clientX, y: event.clientY, at: event.timeStamp });
    }
    function pointerCancel(event: PointerEvent) {
      if (event.pointerType !== 'touch' && drag?.id === event.pointerId) cancel(event.timeStamp);
    }
    function touchStart(event: TouchEvent) {
      if (event.touches.length !== 1) { cancel(event.timeStamp); return; }
      const touch = event.touches[0];
      start(event.target, touch.identifier, { x: touch.clientX, y: touch.clientY, at: event.timeStamp });
    }
    function touchMove(event: TouchEvent) {
      if (event.touches.length !== 1) { cancel(event.timeStamp); return; }
      const touch = event.touches[0];
      move(event, touch.identifier, { x: touch.clientX, y: touch.clientY, at: event.timeStamp });
    }
    function touchEnd(event: TouchEvent) {
      const touch = [...event.changedTouches].find(item => item.identifier === drag?.id);
      if (touch) {
        if (drag?.moving && event.cancelable) event.preventDefault();
        finish(touch.identifier, { x: touch.clientX, y: touch.clientY, at: event.timeStamp });
      }
    }
    function touchCancel(event: TouchEvent) { cancel(event.timeStamp); }
    function blur() { cancel(); }
    function click(event: MouseEvent) {
      if (!event.detail || event.timeStamp > suppressClickUntil) return;
      suppressClickUntil = 0;
      event.preventDefault();
      event.stopPropagation();
    }

    sheet.addEventListener('pointerdown', pointerDown);
    // Task cards may stop bubbling pointer events while classifying their own horizontal gesture.
    window.addEventListener('pointermove', pointerMove, true);
    window.addEventListener('pointerup', pointerUp, true);
    window.addEventListener('pointercancel', pointerCancel, true);
    window.addEventListener('blur', blur);
    sheet.addEventListener('touchstart', touchStart, { passive: true });
    sheet.addEventListener('touchmove', touchMove, { passive: false });
    sheet.addEventListener('touchend', touchEnd, { passive: false });
    sheet.addEventListener('touchcancel', touchCancel, { passive: true });
    sheet.addEventListener('click', click, true);
    return () => {
      clearTimeout(releaseTimer);
      sheet.removeEventListener('pointerdown', pointerDown);
      window.removeEventListener('pointermove', pointerMove, true);
      window.removeEventListener('pointerup', pointerUp, true);
      window.removeEventListener('pointercancel', pointerCancel, true);
      window.removeEventListener('blur', blur);
      sheet.removeEventListener('touchstart', touchStart);
      sheet.removeEventListener('touchmove', touchMove);
      sheet.removeEventListener('touchend', touchEnd);
      sheet.removeEventListener('touchcancel', touchCancel);
      sheet.removeEventListener('click', click, true);
    };
  }, [panel]);
}
