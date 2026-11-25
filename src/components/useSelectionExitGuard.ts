import { useCallback, useEffect, useRef } from 'react';
import { createSelectionExitGuard, type SelectionExitOrigin } from '../lib/field-selection.ts';

// Window-capture guard for multi-select auto-exit. A pointerdown that lands
// within the guard radius of the auto-exit press is stopped at capture phase
// (stopImmediatePropagation only — never preventDefault) so no list control —
// card body, checkbox, thumbnail, floating "+", route toolbar "clear",
// map-search empty booth — can start a trailing single-tap, while native
// vertical touch scrolling stays completely untouched. The paired click is
// still swallowed. There is no touchstart listener at all: touch-driven
// list handlers (useRouteDrag) query shouldBlockTouchStart() themselves and
// simply skip the trailing contact. armSelectionExit() must be called inside
// the handler that collapsed the selection — either with an explicit origin
// (from a swipe end or a delayed body tap, where the last pointerdown coord is
// stale) or without, in which case the latest tracked pointerdown is reused.
export function useSelectionExitGuard() {
  const guardRef = useRef<ReturnType<typeof createSelectionExitGuard>>(undefined);
  if (!guardRef.current) guardRef.current = createSelectionExitGuard();
  const lastPointer = useRef<(SelectionExitOrigin & { at: number }) | null>(null);
  // Enter/Space activations fire via document capture; remember the latest one
  // so armSelectionExit() can tell a keyboard-driven exit from a pointer-driven
  // one and skip arming when the last input was a key.
  const lastKeyAt = useRef(0);

  useEffect(() => {
    const guard = guardRef.current!;

    function trackPointer(event: PointerEvent) {
      lastPointer.current = {
        x: event.clientX, y: event.clientY, pointerType: event.pointerType, at: performance.now(),
      };
    }
    function pointerDown(event: PointerEvent) {
      if (guard.onPointerDown(event, performance.now())) {
        // No preventDefault: the browser must keep its native pan/scroll.
        event.stopImmediatePropagation();
        return;
      }
      trackPointer(event);
    }
    function pointerUp(event: PointerEvent) {
      if (guard.onPointerUp(event.pointerId, performance.now(), event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      trackPointer(event);
    }
    function pointerCancel(event: PointerEvent) {
      if (guard.onPointerCancel(event.pointerId)) event.stopImmediatePropagation();
    }
    function click(event: MouseEvent) {
      if (guard.onClick(event, performance.now())) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    function keyDown(event: KeyboardEvent) {
      if (event.key === 'Enter' || event.key === ' ') lastKeyAt.current = performance.now();
    }
    function blur() { guard.reset(); }

    window.addEventListener('pointerdown', pointerDown, true);
    window.addEventListener('pointerup', pointerUp, true);
    window.addEventListener('pointercancel', pointerCancel, true);
    window.addEventListener('click', click, true);
    document.addEventListener('keydown', keyDown, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('pointerdown', pointerDown, true);
      window.removeEventListener('pointerup', pointerUp, true);
      window.removeEventListener('pointercancel', pointerCancel, true);
      window.removeEventListener('click', click, true);
      document.removeEventListener('keydown', keyDown, true);
      window.removeEventListener('blur', blur);
      guard.reset();
    };
  }, []);

  const armSelectionExit = useCallback((explicitOrigin?: SelectionExitOrigin) => {
    // An explicit origin comes from a handler that knows the exact release
    // coord (e.g. a swipe end whose last tracked pointerdown is stale). It
    // bypasses the lastPointer freshness check so the guard still arms even
    // when the pointer timeline doesn't line up. Its `at` anchors the window
    // to the original release, so a delayed exit (290ms single tap) only gets
    // what is left of the guard window — or an already-expired one.
    if (explicitOrigin) {
      guardRef.current!.arm(explicitOrigin.at ?? performance.now(), explicitOrigin);
      return;
    }
    // 450ms covers useFieldGesture's 290ms delayed single-tap (RouteStopBody's
    // onDouble path) plus some slack. p.at > lastKeyAt.current ensures a
    // keyboard-driven exit (where no pointer tap will follow) does not reuse a
    // stale pointerdown coord to arm the guard.
    const p = lastPointer.current;
    if (p && p.at > lastKeyAt.current && performance.now() - p.at <= 450) {
      guardRef.current!.arm(performance.now(), { x: p.x, y: p.y, pointerType: p.pointerType });
    }
  }, []);

  // Read-only query for touch-driven list handlers: a touchstart inside the
  // live touch-origin radius belongs to the trailing tap and must not start a
  // long-press / swipe session. Never blocks the native scroll itself.
  const shouldBlockTouchStart = useCallback((x: number, y: number) =>
    guardRef.current!.shouldBlockTouchStart(x, y, performance.now()), []);

  return { armSelectionExit, shouldBlockTouchStart };
}
