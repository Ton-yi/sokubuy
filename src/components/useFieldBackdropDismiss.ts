import { useRef, type MouseEvent, type PointerEvent } from 'react';

/** Some touch browsers deliver the compatibility click after the keyboard has moved the target. */
export function useFieldBackdropDismiss(dismiss: () => void) {
  const press = useRef<{ id: number; x: number; y: number; released: boolean } | undefined>(undefined);
  return {
    onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
      press.current = event.target === event.currentTarget && event.isPrimary && event.button === 0
        ? { id: event.pointerId, x: event.clientX, y: event.clientY, released: false } : undefined;
    },
    onPointerUpCapture(event: PointerEvent<HTMLDivElement>) {
      const start = press.current;
      if (start && start.id === event.pointerId && event.target === event.currentTarget &&
        Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 12) {
        start.released = true;
      } else press.current = undefined;
    },
    onPointerCancelCapture() { press.current = undefined; },
    onClick(event: MouseEvent<HTMLDivElement>) {
      const released = press.current?.released;
      press.current = undefined;
      if (released && event.target === event.currentTarget) dismiss();
    },
  };
}
