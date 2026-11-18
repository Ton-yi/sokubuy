import { useEffect, useRef, type RefObject } from 'react';
import { taskCardSwipeIntent } from '../lib/swipe.ts';
import { fieldListPullDistance, fieldListPullFocusesComposer, fieldListPullOffset } from '../lib/field-list-pull.ts';

type List = 'tasks' | 'differences' | 'chat';
type Drag = {
  id: number; kind: 'touch' | 'pointer'; x: number; y: number; top: number; max: number;
  axis: 'pending' | 'vertical' | 'horizontal'; moved: boolean; manual: boolean; leftCheck: boolean;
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
    let wheelMax = 0;
    let wheelFocused = false;
    let wheelEnd: ReturnType<typeof setTimeout>;
    let discardClickUntil = 0;

    const maxScroll = () => Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    function findLayer(target: EventTarget | null) {
      if (!(target instanceof Element) || target.closest('input, textarea, select, [contenteditable="true"], .field-deferral-picker')) return null;
      if (!content?.isConnected) content = viewport.querySelector<HTMLElement>(`[data-list-content="${list}"]`);
      return content && (content.contains(target) || target === viewport || target === content.parentElement) ? content : null;
    }
    function release() {
      if (layer?.hasAttribute('data-list-pulled')) {
        layer.removeAttribute('data-list-pulled');
        layer.style.removeProperty('--field-list-pull');
      }
    }
    function paint(distance: number) {
      if (!distance || !layer) { release(); return; }
      if (!layer.hasAttribute('data-list-pulled')) layer.setAttribute('data-list-pulled', '');
      layer.style.setProperty('--field-list-pull', fieldListPullOffset(distance).toFixed(2) + 'px');
    }
    function stopWheel() {
      clearTimeout(wheelEnd);
      wheelDistance = 0;
      wheelHorizontal = 0;
      wheelEvents = 0;
      wheelFocused = false;
      release();
    }
    function cancel() { drag = undefined; release(); }
    function start(kind: Drag['kind'], target: EventTarget | null, id: number, x: number, y: number) {
      stopWheel();
      cancel();
      discardClickUntil = 0;
      layer = findLayer(target);
      if (!layer || !(target instanceof Element)) return;
      const leftCheck = kind === 'touch' && x <= 48 && list === 'tasks' && Boolean(target.closest('.live-field-task[data-check-side="left"] .live-field-task__check'));
      // A translated layer can temporarily extend CSS scrollable overflow.
      // Use the resting extent for this gesture, including through release.
      const max = maxScroll();
      drag = { kind, id, x, y, max, top: Math.min(max, Math.max(0, viewport.scrollTop)), axis: 'pending', moved: false, manual: kind === 'pointer', leftCheck };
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
        if (drag.leftCheck && dx > 2 && event.cancelable) event.preventDefault();
        return;
      }
      if (event.defaultPrevented || (layer?.classList.contains('field-route-editor__list') && layer.querySelector('[data-picked="true"]'))) { cancel(); return; }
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
      paint(fieldListPullDistance(drag.top, viewport.scrollTop, max, dy));
    }
    function finish(kind: Drag['kind'], id: number, x: number, y: number) {
      if (!drag || drag.kind !== kind || drag.id !== id) return;
      const { axis, top, max, moved } = drag;
      const distance = fieldListPullDistance(top, viewport.scrollTop, max, y - drag.y);
      const horizontal = x - drag.x;
      cancel();
      if (moved) discardClickUntil = performance.now() + 400;
      // A synchronous touchend/pointerup preserves mobile keyboard activation.
      if (axis === 'vertical' && fieldListPullFocusesComposer(distance, max, horizontal)) focus.current?.();
    }

    viewport.addEventListener('touchstart', event => {
      if (event.touches.length !== 1) { cancel(); return; }
      const finger = event.touches[0];
      start('touch', event.target, finger.identifier, finger.clientX, finger.clientY);
    }, options);
    viewport.addEventListener('touchmove', event => {
      if (event.touches.length !== 1) { cancel(); return; }
      const finger = event.touches[0];
      if (drag?.kind === 'touch') move(event, finger.identifier, finger.clientX, finger.clientY);
    }, cancelable);
    viewport.addEventListener('touchend', event => {
      const finger = event.changedTouches[0];
      if (!event.touches.length && finger) finish('touch', finger.identifier, finger.clientX, finger.clientY);
    }, options);
    viewport.addEventListener('touchcancel', cancel, options);
    viewport.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch' && event.isPrimary && event.button === 0) start('pointer', event.target, event.pointerId, event.clientX, event.clientY);
    }, options);
    document.addEventListener('pointermove', event => {
      if (drag?.kind === 'pointer') move(event, event.pointerId, event.clientX, event.clientY);
    }, cancelable);
    document.addEventListener('pointerup', event => finish('pointer', event.pointerId, event.clientX, event.clientY), options);
    document.addEventListener('pointercancel', event => { if (drag?.kind === 'pointer' && drag.id === event.pointerId) cancel(); }, options);
    viewport.addEventListener('click', event => {
      if (event.detail > 0 && performance.now() < discardClickUntil) { event.preventDefault(); event.stopPropagation(); }
    }, cancelable);
    viewport.addEventListener('wheel', event => {
      if (drag) return;
      if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) { stopWheel(); return; }
      const target = findLayer(event.target);
      const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1;
      const delta = -event.deltaY * multiplier;
      const max = wheelEvents ? wheelMax : maxScroll();
      const atEdge = delta < 0 ? viewport.scrollTop >= max - 1 : viewport.scrollTop <= 1;
      if (!target || !atEdge) { stopWheel(); return; }
      if (layer !== target || Math.sign(wheelDistance) !== Math.sign(delta)) stopWheel();
      layer = target;
      wheelMax = max;
      wheelDistance += delta;
      wheelHorizontal += event.deltaX * multiplier;
      wheelEvents++;
      paint(wheelDistance);
      clearTimeout(wheelEnd);
      wheelEnd = setTimeout(stopWheel, 145);
      if (!wheelFocused && wheelEvents >= 2 && fieldListPullFocusesComposer(wheelDistance, max, wheelHorizontal)) {
        wheelFocused = true;
        focus.current?.();
      }
    }, options);
    document.defaultView?.addEventListener('blur', cancel, options);
    return () => { controller.abort(); stopWheel(); cancel(); };
  }, [scroller, list]);
}
