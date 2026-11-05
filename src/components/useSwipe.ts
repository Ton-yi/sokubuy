import { useRef } from 'react';
import type { HTMLAttributes, PointerEvent } from 'react';
import { classifySwipe } from '../lib/swipe';
import type { SwipeAxis, SwipeDirection } from '../lib/swipe';

type Options = {
  axis: SwipeAxis;
  onSwipe: (direction: SwipeDirection) => void;
  captureOnStart?: boolean;
  ignoreSelector?: string;
  onOffset?: (offset: { x: number; y: number }) => void;
};
type Gesture = { id: number; x: number; y: number; at: number; intended: boolean };
type Handlers = Pick<HTMLAttributes<HTMLElement>, 'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onPointerCancel' | 'onClickCapture'>;

// For horizontal gestures, the caller must set touch-action: pan-y to retain native scrolling.
export function useSwipe(options: Options): Handlers {
  const gesture = useRef<Gesture | null>(null);
  const suppressUntil = useRef(0);
  const latest = useRef(options);
  latest.current = options;

  function clear(event: PointerEvent<HTMLElement>) {
    const active = gesture.current;
    gesture.current = null;
    if (!active) return;
    if (event.currentTarget.hasPointerCapture(active.id)) event.currentTarget.releasePointerCapture(active.id);
    if (active.intended) latest.current.onOffset?.({ x: 0, y: 0 });
  }

  return {
    onPointerDown(event) {
      // A second finger cancels the entire gesture; it cannot become a swipe on release.
      if (!event.isPrimary || gesture.current) { clear(event); return; }
      suppressUntil.current = 0;
      if (event.button !== 0) return;
      const ignored = ['input', 'textarea', 'select', 'a', '[data-no-swipe]', latest.current.ignoreSelector].filter(Boolean).join(',');
      if (event.target instanceof Element && event.target.closest(ignored)) return;
      gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, at: event.timeStamp, intended: false };
      if (latest.current.captureOnStart) event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event) {
      const active = gesture.current;
      if (!active || active.id !== event.pointerId) return;
      const x = event.clientX - active.x, y = event.clientY - active.y;
      const along = Math.abs(latest.current.axis === 'horizontal' ? x : y);
      const across = Math.abs(latest.current.axis === 'horizontal' ? y : x);
      if (!active.intended) {
        if (across > 12 && across > along * 1.4) { clear(event); return; }
        if (along <= 12 || along < across * 1.4) return;
        active.intended = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      latest.current.onOffset?.({ x, y });
    },
    onPointerUp(event) {
      const active = gesture.current;
      if (!active || active.id !== event.pointerId) return;
      const direction = classifySwipe({ x: event.clientX - active.x, y: event.clientY - active.y, durationMs: event.timeStamp - active.at }, latest.current.axis);
      clear(event);
      if (direction) {
        suppressUntil.current = event.timeStamp + 500;
        latest.current.onSwipe(direction);
      }
    },
    onPointerCancel(event) { clear(event); },
    onClickCapture(event) {
      if (!suppressUntil.current || event.timeStamp > suppressUntil.current) return;
      suppressUntil.current = 0;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
