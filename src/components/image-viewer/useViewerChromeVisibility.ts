import {
  useCallback, useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type RefObject,
} from 'react';
import {
  chromeIdleEligible, initialChromeVisibility, nextChromeVisibility, resolveViewerInput, viewerEdgeZone, viewerInputFromPointer,
  VIEWER_IDLE_HIDE_MS, type ChromeVisibilityEvent, type ChromeVisibilityState, type ViewerEdge,
} from '../../lib/image-viewer-chrome.ts';

type Options = {
  /** `isViewerZoomed(zoomRatio)`; flips emit zoom-start / zoom-end. */
  zoomed: boolean;
  dialogRef: RefObject<HTMLElement | null>;
};

/** Surfaces that pin the chrome while hovered or keyboard-focused (the context menu counts as chrome). */
const PIN_SELECTOR = '.field-image-viewer__island, .field-image-viewer__arrow, .field-image-viewer__help, .field-image-viewer__context-menu';
const MOVE_THRESHOLD_PX = 4;

const pinSurface = (target: EventTarget | null) => target instanceof Element ? target.closest(PIN_SELECTOR) : null;

function keyboardFocus(target: Element) {
  // Mouse clicks focus buttons in Chromium and Firefox; only keyboard-style focus should pin the chrome.
  try { return target.matches(':focus-visible'); } catch { return true; }
}

function initialState(): ChromeVisibilityState {
  if (typeof window === 'undefined') return initialChromeVisibility('mouse');
  return initialChromeVisibility(resolveViewerInput(query => window.matchMedia(query)));
}

/** Chrome state machine, idle fade timer, input detection and the handlers that feed them. */
export function useViewerChromeVisibility({ zoomed, dialogRef }: Options) {
  const [state, setState] = useState(initialState);
  const [edge, setEdge] = useState<ViewerEdge | null>(null);
  const stateRef = useRef(state);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastMove = useRef<{ x: number; y: number }>(undefined);
  const chromeRef = useRef<HTMLDivElement>(null);

  const dispatch = useCallback((event: ChromeVisibilityEvent) => {
    const result = nextChromeVisibility(stateRef.current, event);
    stateRef.current = result.state;
    setState(result.state);
    clearTimeout(idleTimer.current);
    idleTimer.current = result.armIdle ? setTimeout(() => dispatch({ type: 'idle-timeout' }), VIEWER_IDLE_HIDE_MS) : undefined;
  }, []);

  // Visible on open; a mouse starts the fade timer right away.
  useEffect(() => {
    if (chromeIdleEligible(stateRef.current)) {
      idleTimer.current = setTimeout(() => dispatch({ type: 'idle-timeout' }), VIEWER_IDLE_HIDE_MS);
    }
    return () => clearTimeout(idleTimer.current);
  }, [dispatch]);

  useEffect(() => {
    if (zoomed !== stateRef.current.zooming) dispatch({ type: zoomed ? 'zoom-start' : 'zoom-end' });
  }, [zoomed, dispatch]);

  // Hidden chrome is inert and compact chrome hides optional parts; keep focus inside the modal.
  useLayoutEffect(() => {
    const chrome = chromeRef.current;
    const active = document.activeElement;
    if (!chrome || !(active instanceof Element) || !chrome.contains(active)) return;
    if (!state.visible || (state.zooming && active.closest('[data-chrome-optional]'))) dialogRef.current?.focus({ preventScroll: true });
  }, [state.visible, state.zooming, dialogRef]);

  const rootHandlers = {
    onPointerMove(event: PointerEvent<HTMLElement>) {
      if (event.pointerType === 'touch' || event.buttons !== 0) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      setEdge(viewerEdgeZone(event.clientX - bounds.left, bounds.width));
      const last = lastMove.current;
      if (last && Math.hypot(event.clientX - last.x, event.clientY - last.y) < MOVE_THRESHOLD_PX) return;
      lastMove.current = { x: event.clientX, y: event.clientY };
      dispatch({ type: 'pointer-move', input: 'mouse' });
    },
    onPointerDown(event: PointerEvent<HTMLElement>) {
      // Hybrid devices: a touch switches to the touch layout logic without revealing anything.
      if (event.pointerType !== 'touch') return;
      setEdge(null);
      dispatch({ type: 'pointer-move', input: viewerInputFromPointer(event.pointerType) });
    },
    onPointerLeave() {
      setEdge(null);
      lastMove.current = undefined;
    },
    onPointerOver(event: PointerEvent<HTMLElement>) {
      if (event.pointerType !== 'touch' && pinSurface(event.target)) dispatch({ type: 'hover-chrome' });
    },
    onPointerOut(event: PointerEvent<HTMLElement>) {
      if (event.pointerType !== 'touch' && pinSurface(event.target) && !pinSurface(event.relatedTarget)) dispatch({ type: 'leave-chrome' });
    },
    onFocus(event: FocusEvent<HTMLElement>) {
      const target: EventTarget = event.target;
      if (target instanceof Element && pinSurface(target) && keyboardFocus(target)) dispatch({ type: 'focus-in-chrome' });
    },
    onBlur(event: FocusEvent<HTMLElement>) {
      if (stateRef.current.focusInChrome && !pinSurface(event.relatedTarget)) dispatch({ type: 'focus-out-chrome' });
    },
  };

  /** Modal Tab cycle over usable controls; the first Tab only reveals hidden (inert) chrome. */
  function trapTab(event: KeyboardEvent<HTMLElement>) {
    event.preventDefault();
    if (!stateRef.current.visible) { dispatch({ type: 'reveal' }); return; }
    const focusable = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not([disabled]):not([tabindex="-1"])')]
      .filter(button => !button.closest('[inert], [data-chrome-compact] [data-chrome-optional]') && button.getClientRects().length > 0);
    const position = focusable.findIndex(button => button === document.activeElement);
    const step = event.shiftKey ? -1 : 1;
    const next = position < 0 ? focusable.at(event.shiftKey ? -1 : 0) : focusable.at((position + step) % focusable.length);
    next?.focus({ preventScroll: true });
  }

  return { state, edge, dispatch, chromeRef, rootHandlers, trapTab };
}
