import { useEffect, useRef, type RefObject } from 'react';
import { shouldDismissFieldSheet } from '../lib/swipe.ts';

type Point = { x: number; y: number; at: number };
type Drag = {
  id: number;
  start: Point;
  samples: Point[];
  moving?: 'down' | 'up';
};

const releaseMs = 170;
const controls = 'input, textarea, select, a, [contenteditable], [role=listbox], [data-no-swipe]';

export function useFieldSheetDrag(panel: RefObject<HTMLElement | null>, close: () => void, dragBody: boolean, disabled: boolean, expand?: () => void) {
  const latest = useRef({ close, dragBody, disabled, expand });
  latest.current = { close, dragBody, disabled, expand };

  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const sheet = element;
    let drag: Drag | undefined;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    let suppressClickUntil = 0;

    function start(target: EventTarget | null, id: number, point: Point) {
      if (drag || releaseTimer || latest.current.disabled || !(target instanceof Element) || target.closest(controls)) return;
      if (!target.closest('.field-sheet-grip') && (!latest.current.dragBody || sheet.scrollTop > 1)) return;
      suppressClickUntil = 0;
      drag = { id, start: point, samples: [point] };
    }

    function move(event: Event, id: number, point: Point) {
      if (!drag || drag.id !== id) return;
      if (latest.current.disabled || !event.cancelable) { cancel(); return; }
      const dx = point.x - drag.start.x;
      const dy = point.y - drag.start.y;
      if (!drag.moving) {
        if ((dy < -7 && !latest.current.expand) || (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy))) { drag = undefined; return; }
        if (Math.abs(dy) < 7 || Math.abs(dy) < Math.abs(dx) * 1.2) return;
        drag.moving = dy > 0 ? 'down' : 'up';
        sheet.dataset.sheetMotion = 'dragging';
        if (event instanceof PointerEvent) sheet.setPointerCapture(event.pointerId);
      }
      // Let the sheet keep native scrolling until a downward pull is recognized.
      event.preventDefault();
      drag.samples = [...drag.samples.filter(sample => point.at - sample.at <= 100), point];
      if (drag.moving === 'up') sheet.style.setProperty('--field-sheet-expansion', `${Math.max(0, -dy)}px`);
      else sheet.style.setProperty('--field-sheet-offset', `${Math.max(0, dy)}px`);
    }

    function settle(at: number, dismiss: boolean) {
      suppressClickUntil = at + 400;
      sheet.dataset.sheetMotion = dismiss ? 'closing' : 'settling';
      if (dismiss && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        latest.current.close();
        return;
      }
      sheet.style.setProperty('--field-sheet-offset', dismiss ? `${sheet.offsetHeight + 24}px` : '0px');
      releaseTimer = setTimeout(() => {
        releaseTimer = undefined;
        if (dismiss && !latest.current.disabled) latest.current.close();
        sheet.dataset.sheetMotion = 'rest';
        sheet.style.removeProperty('--field-sheet-offset');
        sheet.style.removeProperty('--field-sheet-expansion');
      }, releaseMs);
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
      if (touch) finish(touch.identifier, { x: touch.clientX, y: touch.clientY, at: event.timeStamp });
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
    window.addEventListener('pointermove', pointerMove);
    window.addEventListener('pointerup', pointerUp);
    window.addEventListener('pointercancel', pointerCancel);
    window.addEventListener('blur', blur);
    sheet.addEventListener('touchstart', touchStart, { passive: true });
    sheet.addEventListener('touchmove', touchMove, { passive: false });
    sheet.addEventListener('touchend', touchEnd, { passive: true });
    sheet.addEventListener('touchcancel', touchCancel, { passive: true });
    sheet.addEventListener('click', click, true);
    return () => {
      clearTimeout(releaseTimer);
      sheet.removeEventListener('pointerdown', pointerDown);
      window.removeEventListener('pointermove', pointerMove);
      window.removeEventListener('pointerup', pointerUp);
      window.removeEventListener('pointercancel', pointerCancel);
      window.removeEventListener('blur', blur);
      sheet.removeEventListener('touchstart', touchStart);
      sheet.removeEventListener('touchmove', touchMove);
      sheet.removeEventListener('touchend', touchEnd);
      sheet.removeEventListener('touchcancel', touchCancel);
      sheet.removeEventListener('click', click, true);
    };
  }, [panel]);
}
