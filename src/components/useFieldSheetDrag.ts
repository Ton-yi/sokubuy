import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { createMapSheetDrag, type MapSheetOptions } from './fieldMapSheetDrag.ts';
import type { MapSheetDestination } from '../lib/field-map-sheet-motion.ts';
import { shouldDismissFieldSheet, fieldSheetBackdropOpacity, fieldSheetDragOffset, fieldSheetReleaseDuration } from '../lib/swipe.ts';

type Point = { x: number; y: number; at: number };
type Drag = {
  id: number;
  touchTarget?: Element;
  start: Point;
  samples: Point[];
  canMove: boolean;
  canExpand: boolean;
  startDistance: number;
  keyboardInput?: HTMLElement;
  moving?: 'down' | 'up';
};

type DragOptions = {
  mapSheet?: MapSheetOptions;
  scrollArea?: RefObject<HTMLElement | null>;
  allowDragFrom?: (control: Element) => boolean;
  keyboardInput?: () => HTMLElement | undefined;
};

const controls = 'input, textarea, select, a, dialog, [contenteditable], [role=listbox], [data-no-swipe], [data-field-sheet-pull]';
const grips = '.field-sheet-grip, [data-field-sheet-grip]';

export function useFieldSheetDrag(panel: RefObject<HTMLElement | null>, close: () => void, dragBody: boolean, disabled: boolean,
  options?: DragOptions) {
  const latest = useRef({ close, dragBody, disabled, options });
  latest.current = { close, dragBody, disabled, options };

  const mapEnabled = Boolean(options?.mapSheet);
  const controller = useRef<Pick<ReturnType<typeof createMapSheetDrag>, 'settle' | 'sync'> | null>(null);
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const sheet = element;
    const map = mapEnabled ? createMapSheetDrag(sheet, () => latest.current.options!.mapSheet!, () => {
      if (!latest.current.disabled) latest.current.close();
    }) : undefined;
    let drag: Drag | undefined;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    let suppressClickUntil = 0;

    function clearDrag() {
      const target = drag?.touchTarget;
      target?.removeEventListener('touchmove', detachedTouchMove);
      target?.removeEventListener('touchend', touchEnd);
      target?.removeEventListener('touchcancel', touchCancel);
      drag = undefined;
    }

    function backdropEl(): HTMLElement | null {
      const bd = sheet.parentElement;
      return bd?.classList.contains('field-backdrop') ? bd as HTMLElement : null;
    }

    function cleanupNonMapStyles() {
      sheet.style.removeProperty('--field-sheet-offset');
      sheet.style.removeProperty('--field-sheet-release-ms');
      const bd = backdropEl();
      if (bd) {
        bd.style.removeProperty('--field-backdrop-opacity');
        bd.style.removeProperty('--field-sheet-release-ms');
        delete bd.dataset.sheetClosing;
      }
    }

    function start(target: EventTarget | null, id: number, point: Point, touch = false) {
      const { disabled, dragBody, options } = latest.current;
      if (drag || releaseTimer || disabled || !(target instanceof Element)) return;
      suppressClickUntil = 0;
      const preview = Boolean(map && options?.mapSheet?.level !== 'high');
      const control = target.closest(controls);
      const pullArea = control?.hasAttribute('data-field-sheet-pull') === true;
      const grip = target.closest(grips);
      // A tap still activates a purchase or product button. A vertical drag on it changes the preview height.
      const previewButton = preview && !grip && control?.matches('button[data-no-swipe]');
      if (control && !pullArea && !previewButton && !options?.allowDragFrom?.(control)) return;
      if (!grip && !dragBody) return;
      const scroller = options?.scrollArea?.current ?? sheet;
      // Expanded map content scrolls back to its top before a body pull can collapse it.
      const canMove = preview || Boolean(grip) || scroller.scrollTop <= 1 || (!map && pullArea);
      const keyboardInput = grip ? undefined : options?.keyboardInput?.() ??
        (canMove ? sheet.querySelector<HTMLElement>('[data-field-sheet-keyboard-first] :is(input, textarea):focus') ?? undefined : undefined);
      // A nested card still recognizes short moves as taps.
      if (canMove || keyboardInput) drag = { id, start: point, samples: [point], canMove, canExpand: preview,
        keyboardInput, startDistance: control && !pullArea ? 13 : 7 };
      if (touch && drag) {
        // A touch keeps its original target even when compact content is replaced
        // during expansion. A detached target has no path to window or the sheet.
        drag.touchTarget = target;
        if (target !== sheet) {
          target.addEventListener('touchmove', detachedTouchMove, { passive: false });
          target.addEventListener('touchend', touchEnd, { passive: false });
          target.addEventListener('touchcancel', touchCancel, { passive: true });
        }
      }
    }

    function move(event: Event, id: number, point: Point) {
      if (!drag || drag.id !== id) return;
      if (latest.current.disabled) { cancel(); return; }
      const dx = point.x - drag.start.x;
      const dy = point.y - drag.start.y;
      if (!drag.moving) {
        if ((dy < -7 && !drag.canExpand) || (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy))) { clearDrag(); return; }
        if (Math.abs(dy) < drag.startDistance || Math.abs(dy) < Math.abs(dx) * 1.2) return;
        if (dy > 0 && drag.keyboardInput) {
          // End this gesture at the keyboard. The next pull can dismiss the drawer.
          const input = drag.keyboardInput;
          clearDrag();
          suppressClickUntil = point.at + 400;
          if (event.cancelable) event.preventDefault();
          input.blur();
          return;
        }
        if (!drag.canMove || !event.cancelable) { clearDrag(); return; }
        drag.moving = dy > 0 ? 'down' : 'up';
        if (map) map.begin(drag.start);
        sheet.dataset.sheetMotion = 'dragging';
        if (event instanceof PointerEvent) {
          try { sheet.setPointerCapture(event.pointerId); }
          catch { /* Continue under window capture after the browser releases the pointer. */ }
        }
      }
      if (!event.cancelable) { cancel(); return; }
      // Let the sheet keep native scrolling until a downward pull is recognized.
      event.preventDefault();
      if (map) { map.move(point); return; }
      drag.samples = [...drag.samples.filter(sample => point.at - sample.at <= 100), point];
      // Downward drag tracks 1:1; a slight pullback above start gives soft rubber-band feel.
      const offset = fieldSheetDragOffset(dy);
      sheet.style.setProperty('--field-sheet-offset', `${offset}px`);
      const bd = backdropEl();
      if (bd) bd.style.setProperty('--field-backdrop-opacity', `${fieldSheetBackdropOpacity(offset, sheet.offsetHeight)}`);
    }

    function settle(at: number, dismiss: boolean, velocity = 0, fromRest = false) {
      suppressClickUntil = at + 400;
      // Guard against re-entrant closing while already closing.
      if (dismiss && releaseTimer !== undefined && sheet.dataset.sheetMotion === 'closing') return;
      clearTimeout(releaseTimer);
      releaseTimer = undefined;
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      const currentOffset = parseFloat(sheet.style.getPropertyValue('--field-sheet-offset') || '0') || 0;
      const targetOffset = dismiss ? sheet.offsetHeight + 28 : 0;
      const remaining = Math.abs(targetOffset - currentOffset);
      const duration = reducedMotion ? 0 : fieldSheetReleaseDuration(remaining, velocity, dismiss);
      const bd = backdropEl();

      if (dismiss && duration === 0) {
        sheet.dataset.sheetMotion = 'rest';
        cleanupNonMapStyles();
        if (!latest.current.disabled) latest.current.close();
        return;
      }

      // For a programmatic dismiss from rest (e.g. × button or backdrop tap with no active drag),
      // establish a 0px starting frame so the browser can interpolate smoothly from rest.
      if (dismiss && fromRest) {
        sheet.style.setProperty('--field-sheet-offset', '0px');
        sheet.dataset.sheetMotion = 'dragging';
        void sheet.offsetHeight; // force layout to register the starting keyframe
      }

      sheet.dataset.sheetMotion = dismiss ? 'closing' : 'settling';
      sheet.style.setProperty('--field-sheet-release-ms', `${duration}ms`);
      sheet.style.setProperty('--field-sheet-offset', `${targetOffset}px`);

      if (bd) {
        bd.style.setProperty('--field-backdrop-opacity', dismiss ? '0' : '1');
        bd.style.setProperty('--field-sheet-release-ms', `${duration}ms`);
        if (dismiss) bd.dataset.sheetClosing = 'true';
        else delete bd.dataset.sheetClosing;
      }

      releaseTimer = setTimeout(() => {
        releaseTimer = undefined;
        sheet.dataset.sheetMotion = 'rest';
        cleanupNonMapStyles();
        if (dismiss && !latest.current.disabled) latest.current.close();
      }, duration);
    }

    function finish(id: number, point: Point) {
      if (!drag || drag.id !== id) return;
      if (latest.current.disabled) { cancel(point.at); return; }
      const ended = drag;
      clearDrag();
      if (!ended.moving) return;
      if (map) {
        suppressClickUntil = point.at + 400;
        map.release(point);
        return;
      }
      const distance = point.y - ended.start.y;
      const recent = ended.samples.find(sample => point.at - sample.at <= 100);
      const velocity = recent ? (point.y - recent.y) / Math.max(16, point.at - recent.at) : 0;
      const willDismiss = !latest.current.disabled && shouldDismissFieldSheet(distance, velocity, sheet.offsetHeight);
      settle(point.at, willDismiss, velocity, false);
    }

    function cancel(at = performance.now()) {
      if (map && drag?.moving) {
        suppressClickUntil = at + 400;
        map.cancel();
      } else if (drag?.moving) {
        settle(at, false);
      }
      clearDrag();
    }

    function pointerDown(event: PointerEvent) {
      if (event.pointerType === 'touch' || event.button !== 0 || !event.isPrimary) return;
      start(event.target, event.pointerId, { x: event.clientX, y: event.clientY, at: event.timeStamp });
    }
    function pointerMove(event: PointerEvent) {
      if (event.pointerType !== 'touch' && !drag?.touchTarget) move(event, event.pointerId, { x: event.clientX, y: event.clientY, at: event.timeStamp });
    }
    function pointerUp(event: PointerEvent) {
      if (event.pointerType !== 'touch' && !drag?.touchTarget) finish(event.pointerId, { x: event.clientX, y: event.clientY, at: event.timeStamp });
    }
    function pointerCancel(event: PointerEvent) {
      if (event.pointerType !== 'touch' && !drag?.touchTarget && drag?.id === event.pointerId) cancel(event.timeStamp);
    }
    function touchStart(event: TouchEvent) {
      // A new one-finger sequence also recovers an earlier release lost to the OS.
      if (drag?.touchTarget) cancel(event.timeStamp);
      if (event.touches.length !== 1) return;
      const touch = event.touches[0];
      start(event.target, touch.identifier, { x: touch.clientX, y: touch.clientY, at: event.timeStamp }, true);
    }
    function detachedTouchMove(event: Event) {
      if (!sheet.contains(event.currentTarget as Node)) touchMove(event as TouchEvent);
    }
    function touchMove(event: TouchEvent) {
      if (!drag?.touchTarget) return;
      if (event.touches.length !== 1) { cancel(event.timeStamp); return; }
      const touch = event.touches[0];
      move(event, touch.identifier, { x: touch.clientX, y: touch.clientY, at: event.timeStamp });
    }
    function touchEnd(native: Event) {
      if (!drag?.touchTarget) return;
      const event = native as TouchEvent;
      const id = drag.id;
      const touch = Array.from(event.changedTouches).find(item => item.identifier === id);
      if (touch) {
        if (drag.moving && event.cancelable) event.preventDefault();
        finish(id, { x: touch.clientX, y: touch.clientY, at: event.timeStamp });
      } else if (!Array.from(event.touches).some(item => item.identifier === id)) {
        cancel(event.timeStamp);
      }
    }
    function touchCancel(event: Event) { if (drag?.touchTarget) cancel(event.timeStamp); }
    function blur() { cancel(); }
    function suspend() {
      if (map) { clearDrag(); map.suspend(); }
      else cancel();
    }
    function visibilityChange() { if (document.hidden) suspend(); }
    function click(event: MouseEvent) {
      if (!event.detail || event.timeStamp > suppressClickUntil) return;
      suppressClickUntil = 0;
      event.preventDefault();
      event.stopPropagation();
    }

    controller.current = map ? {
      sync: map.sync,
      settle(next, after) {
        // A booth switch or explicit snap takes ownership from the previous touch target.
        clearDrag();
        map.settle(next, after);
      },
    } : {
      sync: () => {},
      settle(next: MapSheetDestination) {
        if (next === 'closed') {
          const fromRest = !drag?.moving && (!sheet.dataset.sheetMotion || sheet.dataset.sheetMotion === 'rest');
          clearDrag();
          settle(performance.now(), true, 0, fromRest);
        }
      },
    };
    sheet.addEventListener('pointerdown', pointerDown);
    // Task cards may stop bubbling pointer events while classifying their own horizontal gesture.
    window.addEventListener('pointermove', pointerMove, true);
    window.addEventListener('pointerup', pointerUp, true);
    window.addEventListener('pointercancel', pointerCancel, true);
    window.addEventListener('blur', blur);
    window.addEventListener('pagehide', suspend);
    document.addEventListener('visibilitychange', visibilityChange);
    sheet.addEventListener('touchstart', touchStart, { passive: true });
    sheet.addEventListener('touchmove', touchMove, { passive: false });
    window.addEventListener('touchend', touchEnd, { capture: true, passive: false });
    window.addEventListener('touchcancel', touchCancel, true);
    sheet.addEventListener('click', click, true);
    return () => {
      clearDrag();
      controller.current = null;
      map?.destroy();
      clearTimeout(releaseTimer);
      releaseTimer = undefined;
      if (!map) cleanupNonMapStyles();
      sheet.removeEventListener('pointerdown', pointerDown);
      window.removeEventListener('pointermove', pointerMove, true);
      window.removeEventListener('pointerup', pointerUp, true);
      window.removeEventListener('pointercancel', pointerCancel, true);
      window.removeEventListener('blur', blur);
      window.removeEventListener('pagehide', suspend);
      document.removeEventListener('visibilitychange', visibilityChange);
      sheet.removeEventListener('touchstart', touchStart);
      sheet.removeEventListener('touchmove', touchMove);
      window.removeEventListener('touchend', touchEnd, true);
      window.removeEventListener('touchcancel', touchCancel, true);
      sheet.removeEventListener('click', click, true);
    };
  }, [panel, mapEnabled]);

  useLayoutEffect(() => {
    if (options?.mapSheet) controller.current?.sync(options.mapSheet.level);
  }, [options?.mapSheet?.level]);
  return useCallback((next: MapSheetDestination, after?: () => void) => {
    if (!latest.current.disabled) controller.current?.settle(next, after);
  }, []);
}
