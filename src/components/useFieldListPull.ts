import { useEffect, useRef, type RefObject } from 'react';
import { taskCardSwipeIntent } from '../lib/swipe.ts';
import {
  fieldListDragVelocity, fieldListGlide, fieldListPullDistance, fieldListPullFocusesComposer,
  fieldListPullOffset, fieldListRebound, fieldListReleaseVelocity,
} from '../lib/field-list-pull.ts';

type List = 'tasks' | 'differences' | 'chat' | 'settings';
type Drag = {
  id: number; kind: 'touch' | 'pointer'; x: number; y: number; top: number; max: number;
  lastY: number; lastAt: number; speed: number; caughtOffset: number;
  axis: 'pending' | 'vertical' | 'horizontal'; moved: boolean; manual: boolean; leftCheck: boolean;
  cardSwipe: boolean;
};

export function useFieldListPull(scroller: RefObject<HTMLElement | null>, list?: List, focusComposer?: () => void) {
  const focus = useRef(focusComposer);
  focus.current = focusComposer;
  useEffect(() => {
    if (!scroller.current || !list) return;
    const viewport = scroller.current;
    const document = viewport.ownerDocument;
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    const cancelable = { ...options, passive: false };
    let drag: Drag | undefined;
    let layer: HTMLElement | null = null;
    let content: HTMLElement | null = null;
    let wheelDistance = 0;
    let wheelHorizontal = 0;
    let wheelEvents = 0;
    let wheelFocused = false;
    let wheelEnd: ReturnType<typeof setTimeout>;
    let discardClickUntil = 0;
    let frame = 0;
    let offset = 0;
    let restingMax = 0;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

    const maxScroll = () => Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    function findLayer(target: EventTarget | null) {
      if (!(target instanceof Element) || target.closest('input, textarea, select, [contenteditable="true"], .field-deferral-picker')) return null;
      if (list === 'settings' && target.closest('.field-sheet-grip, [data-no-swipe], [draggable="true"]')) return null;
      if (!content?.isConnected) content = viewport.querySelector<HTMLElement>(`[data-list-content="${list}"]`);
      return content && (content.contains(target) || target === viewport || target === content.parentElement) ? content : null;
    }
    function stopAnimation() {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    function display(value: number) {
      if (reduced.matches) value = 0;
      if (value === offset) return;
      offset = value;
      if (offset) {
        layer?.setAttribute('data-list-pulled', '');
        layer?.style.setProperty('--field-list-pull', offset.toFixed(2) + 'px');
      } else if (layer?.hasAttribute('data-list-pulled')) {
        layer.removeAttribute('data-list-pulled');
        layer.style.removeProperty('--field-list-pull');
      }
    }
    function rebound(speed = 0) {
      stopAnimation();
      if ((!offset && !speed) || reduced.matches) { display(0); return; }
      const initial = offset;
      const started = performance.now();
      function advance(now: number) {
        const elapsed = Math.max(0, now - started);
        const next = fieldListRebound(initial, speed, elapsed);
        if ((elapsed > 16 && Math.abs(next) < .15) || reduced.matches) { frame = 0; display(0); return; }
        display(next);
        frame = requestAnimationFrame(advance);
      }
      frame = requestAnimationFrame(advance);
    }
    function coast(speed: number, max: number) {
      stopAnimation();
      const start = viewport.scrollTop;
      const height = viewport.clientHeight;
      const started = performance.now();
      function advance(now: number) {
        const next = fieldListGlide(speed, height, now - started);
        const target = start - next.travel;
        viewport.scrollTop = Math.max(0, Math.min(max, target));
        if ((target < 0 || target > max) && Math.abs(next.speed) >= .2) rebound(next.speed);
        else if (!next.done && !reduced.matches && target >= 0 && target <= max) frame = requestAnimationFrame(advance);
        else frame = 0;
      }
      if (speed && !reduced.matches) frame = requestAnimationFrame(advance);
    }
    function resetWheel() {
      clearTimeout(wheelEnd);
      wheelDistance = 0;
      wheelHorizontal = 0;
      wheelEvents = 0;
      wheelFocused = false;
    }
    function stopWheel() { resetWheel(); rebound(); }
    function cancel() { drag = undefined; rebound(); }
    function start(kind: Drag['kind'], target: EventTarget | null, id: number, x: number, y: number, at: number) {
      resetWheel();
      stopAnimation();
      drag = undefined;
      discardClickUntil = 0;
      const next = findLayer(target);
      if (layer !== next) display(0);
      layer = next;
      if (!layer || !(target instanceof Element)) return;
      const leftCheck = kind === 'touch' && x <= 48 && list === 'tasks' && Boolean(target.closest('.live-field-task[data-check-side="left"] .live-field-task__check'));
      const cardSwipe = kind === 'touch' && list === 'tasks' && Boolean(target.closest('.live-field-task'));
      // A translated layer can temporarily extend CSS scrollable overflow.
      // Regrabbing the rebound uses the last measured resting extent.
      if (!offset) restingMax = maxScroll();
      const max = restingMax;
      drag = { kind, id, x, y, max, top: Math.min(max, Math.max(0, viewport.scrollTop)), axis: 'pending', moved: false,
        manual: kind === 'pointer', leftCheck, cardSwipe, lastY: y, lastAt: at, speed: 0, caughtOffset: offset };
    }
    function sample(active: Drag, y: number, at: number) {
      if (y === active.lastY || at <= active.lastAt) return;
      active.speed = fieldListDragVelocity(active.speed, y - active.lastY, at - active.lastAt);
      active.lastY = y;
      active.lastAt = at;
    }
    function move(event: TouchEvent | PointerEvent, id: number, x: number, y: number) {
      if (!drag || drag.id !== id) return;
      const dx = x - drag.x, dy = y - drag.y;
      if (drag.axis === 'pending') {
        const axis = taskCardSwipeIntent(dx, dy);
        if (!axis) {
          // Ordinary check buttons commit taps on pointerup. Route remove
          // buttons use native click, so keep their tap path untouched.
          if (drag.leftCheck && !layer?.classList.contains('field-route-editor__list') &&
            dx > 3 && dx > Math.abs(dy) * 1.35 && event.cancelable) {
            event.preventDefault();
            drag.manual = true;
          }
          return;
        }
        drag.axis = axis;
      }
      if (drag.axis === 'horizontal') {
        // Any horizontal drag on a swipeable task card locks the list viewport
        // so mobile browsers never promote the gesture into a vertical scroll.
        if (event.cancelable && (drag.cardSwipe || (drag.leftCheck && dx > 2))) event.preventDefault();
        return;
      }
      if (event.defaultPrevented || (layer?.classList.contains('field-route-editor__list') && layer.querySelector('[data-picked="true"]'))) { cancel(); return; }
      // At the top of Settings a downward body drag belongs to the existing
      // dismiss gesture. The grip and reorder controls also keep their gestures.
      if (list === 'settings' && drag.top <= 1 && dy > 0) { cancel(); return; }
      sample(drag, y, event.timeStamp);
      const max = drag.max;
      // A drag that begins outward at an edge has no native scroll to consume.
      // If it reverses, move back into the real list on the very same touch.
      if (drag.kind === 'touch' && event.cancelable &&
        (max <= 1 || (drag.top <= 1 && dy > 0) || (drag.top >= max - 1 && dy < 0))) drag.manual = true;
      if (drag.manual) {
        if (drag.kind === 'touch' && event.cancelable) event.preventDefault();
        if (max > 1) viewport.scrollTop = Math.min(max, Math.max(0, drag.top - dy));
      }
      drag.moved ||= Math.abs(dy) > 12;
      const pull = fieldListPullOffset(fieldListPullDistance(drag.top, viewport.scrollTop, max, dy));
      // On a re-grab, start where the user caught the spring. Blend into their
      // new drag over a few pixels, including if they turn back into the list.
      display(Math.max(-32, Math.min(32, pull + drag.caughtOffset * Math.max(0, 1 - Math.abs(dy) / 32))));
    }
    function finish(kind: Drag['kind'], id: number, x: number, y: number, at: number) {
      if (!drag || drag.kind !== kind || drag.id !== id) return;
      const { axis, top, max, moved } = drag;
      const distance = fieldListPullDistance(top, viewport.scrollTop, max, y - drag.y);
      const horizontal = x - drag.x;
      sample(drag, y, at);
      const velocity = fieldListReleaseVelocity(drag.speed, at - drag.lastAt);
      const manual = drag.manual;
      drag = undefined;
      if (offset) rebound(velocity);
      // Touch scrolling through the list and trackpad wheel events already
      // carry the platform's momentum. Only synthesize it for manual drags.
      else if (axis === 'vertical' && moved && manual && max > 1) coast(velocity, max);
      if (moved) discardClickUntil = performance.now() + 400;
      // A synchronous touchend/pointerup preserves mobile keyboard activation.
      if (axis === 'vertical' && fieldListPullFocusesComposer(distance, max, horizontal)) focus.current?.();
    }

    viewport.addEventListener('touchstart', event => {
      if (event.touches.length !== 1) { cancel(); return; }
      const finger = event.touches[0];
      start('touch', event.target, finger.identifier, finger.clientX, finger.clientY, event.timeStamp);
    }, options);
    viewport.addEventListener('touchmove', event => {
      if (event.touches.length !== 1) { cancel(); return; }
      const finger = event.touches[0];
      if (drag?.kind === 'touch') move(event, finger.identifier, finger.clientX, finger.clientY);
    }, cancelable);
    viewport.addEventListener('touchend', event => {
      const finger = event.changedTouches[0];
      if (!event.touches.length && finger) finish('touch', finger.identifier, finger.clientX, finger.clientY, event.timeStamp);
    }, options);
    viewport.addEventListener('touchcancel', cancel, options);
    viewport.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch' && event.isPrimary && event.button === 0) start('pointer', event.target, event.pointerId, event.clientX, event.clientY, event.timeStamp);
    }, options);
    document.addEventListener('pointermove', event => {
      if (drag?.kind === 'pointer') move(event, event.pointerId, event.clientX, event.clientY);
    }, cancelable);
    document.addEventListener('pointerup', event => finish('pointer', event.pointerId, event.clientX, event.clientY, event.timeStamp), options);
    document.addEventListener('pointercancel', event => { if (drag?.kind === 'pointer' && drag.id === event.pointerId) cancel(); }, options);
    viewport.addEventListener('click', event => {
      if (event.detail > 0 && performance.now() < discardClickUntil) { event.preventDefault(); event.stopPropagation(); }
    }, cancelable);
    viewport.addEventListener('wheel', event => {
      if (drag) return;
      stopAnimation();
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) { resetWheel(); if (offset) rebound(); return; }
      const target = findLayer(event.target);
      const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      const delta = -event.deltaY * multiplier;
      const max = wheelEvents || offset ? restingMax : maxScroll();
      const atEdge = delta < 0 ? viewport.scrollTop >= max - 1 : viewport.scrollTop <= 1;
      if (!target || !atEdge) { resetWheel(); if (offset) rebound(); return; }
      if (layer !== target) display(0);
      if (layer !== target || Math.sign(wheelDistance) !== Math.sign(delta)) resetWheel();
      layer = target;
      restingMax = max;
      wheelDistance += delta;
      wheelHorizontal += event.deltaX * multiplier;
      wheelEvents++;
      display(fieldListPullOffset(wheelDistance));
      clearTimeout(wheelEnd);
      wheelEnd = setTimeout(stopWheel, 145);
      if (!wheelFocused && wheelEvents >= 2 && fieldListPullFocusesComposer(wheelDistance, max, wheelHorizontal)) {
        wheelFocused = true;
        focus.current?.();
      }
    }, options);
    function stopMotion() { resetWheel(); stopAnimation(); display(0); drag = undefined; }
    document.defaultView?.addEventListener('blur', stopMotion, options);
    reduced.addEventListener('change', stopMotion, { signal: controller.signal });
    return () => { controller.abort(); stopMotion(); };
  }, [scroller, list]);
}
