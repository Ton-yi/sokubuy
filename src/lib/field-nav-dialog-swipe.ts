import { fieldListDragVelocity, fieldListReleaseVelocity } from './field-list-pull.ts';
import { fieldSheetBackdropOpacity, fieldSheetReleaseDuration } from './swipe.ts';

export const NAV_DIALOG_SWIPE_START_PX = 8;
export const NAV_DIALOG_SWIPE_INTERACTIVE_START_PX = 10;
export const NAV_DIALOG_SWIPE_SCROLL_TOP_MAX = 1;
export const NAV_DIALOG_SWIPE_DISMISS_MIN_PX = 64;
export const NAV_DIALOG_SWIPE_DISMISS_MAX_PX = 112;
export const NAV_DIALOG_SWIPE_DISMISS_RATIO = 0.28;
export const NAV_DIALOG_SWIPE_FLICK_MIN_PX = 24;
export const NAV_DIALOG_SWIPE_FLICK_VELOCITY = 0.55;

export type NavDialogSwipePhase = 'idle' | 'pending' | 'dragging' | 'yielded';

export type NavDialogSwipeState = {
  phase: NavDialogSwipePhase;
  pointerId: number | null;
  startX: number;
  startY: number;
  startAt: number;
  lastY: number;
  lastAt: number;
  offset: number;
  velocity: number;
  startDistance: number;
  horizontalSurface: boolean;
};

export function createNavDialogSwipeState(): NavDialogSwipeState {
  return {
    phase: 'idle',
    pointerId: null,
    startX: 0,
    startY: 0,
    startAt: 0,
    lastY: 0,
    lastAt: 0,
    offset: 0,
    velocity: 0,
    startDistance: NAV_DIALOG_SWIPE_START_PX,
    horizontalSurface: false,
  };
}

export function navDialogBackdropOpacity(offset: number, panelHeight: number): number {
  return fieldSheetBackdropOpacity(offset, panelHeight);
}

export function shouldDismissNavDialog(offset: number, velocity: number, panelHeight: number): boolean {
  if (!Number.isFinite(offset) || !Number.isFinite(velocity) || offset <= 0) return false;
  const safeHeight = Number.isFinite(panelHeight) && panelHeight > 0 ? panelHeight : 320;
  const threshold = Math.max(
    NAV_DIALOG_SWIPE_DISMISS_MIN_PX,
    Math.min(NAV_DIALOG_SWIPE_DISMISS_MAX_PX, safeHeight * NAV_DIALOG_SWIPE_DISMISS_RATIO),
  );
  return (offset >= threshold && velocity >= -0.15)
    || (offset >= NAV_DIALOG_SWIPE_FLICK_MIN_PX && velocity >= NAV_DIALOG_SWIPE_FLICK_VELOCITY);
}

export function beginNavDialogSwipe(input: {
  pointerId: number;
  x: number;
  y: number;
  at: number;
  scrollTop: number;
  interactive?: boolean;
  horizontalSurface?: boolean;
}): NavDialogSwipeState {
  if (!Number.isFinite(input.scrollTop) || input.scrollTop > NAV_DIALOG_SWIPE_SCROLL_TOP_MAX) {
    return {
      ...createNavDialogSwipeState(),
      phase: 'yielded',
      pointerId: input.pointerId,
    };
  }
  return {
    phase: 'pending',
    pointerId: input.pointerId,
    startX: input.x,
    startY: input.y,
    startAt: input.at,
    lastY: input.y,
    lastAt: input.at,
    offset: 0,
    velocity: 0,
    startDistance: input.interactive ? NAV_DIALOG_SWIPE_INTERACTIVE_START_PX : NAV_DIALOG_SWIPE_START_PX,
    horizontalSurface: Boolean(input.horizontalSurface),
  };
}

export function moveNavDialogSwipe(
  state: NavDialogSwipeState,
  input: {
    x: number;
    y: number;
    at: number;
    scrollTop: number;
    panelHeight: number;
    cancelable?: boolean;
  },
): { state: NavDialogSwipeState; preventDefault: boolean; backdropOpacity: number } {
  if (state.phase === 'idle' || state.phase === 'yielded') {
    return { state, preventDefault: false, backdropOpacity: 1 };
  }

  if (state.phase === 'pending') {
    if (!Number.isFinite(input.scrollTop) || input.scrollTop > NAV_DIALOG_SWIPE_SCROLL_TOP_MAX) {
      return {
        state: { ...state, phase: 'yielded', offset: 0, velocity: 0 },
        preventDefault: false,
        backdropOpacity: 1,
      };
    }

    const dx = input.x - state.startX;
    const dy = input.y - state.startY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    const horizontalAbort = state.horizontalSurface
      ? absDx >= 8 && absDx > absDy * 1.05
      : absDx >= 14 && absDx > absDy * 1.2;
    if (horizontalAbort) {
      return {
        state: { ...state, phase: 'yielded', offset: 0, velocity: 0 },
        preventDefault: false,
        backdropOpacity: 1,
      };
    }

    // Upward movement yields immediately to native list scrolling.
    if (dy <= -state.startDistance && absDy >= absDx) {
      return {
        state: { ...state, phase: 'yielded', offset: 0, velocity: 0 },
        preventDefault: false,
        backdropOpacity: 1,
      };
    }

    // Still inside tap-slop deadzone.
    if (dy < state.startDistance || dy < absDx * 1.15) {
      return { state, preventDefault: false, backdropOpacity: 1 };
    }

    if (input.cancelable === false) {
      return {
        state: { ...state, phase: 'yielded', offset: 0, velocity: 0 },
        preventDefault: false,
        backdropOpacity: 1,
      };
    }

    const offset = Math.max(0, dy - state.startDistance);
    const dt = Math.max(1, input.at - state.startAt);
    const velocity = fieldListDragVelocity(0, offset, dt);
    const next: NavDialogSwipeState = {
      ...state,
      phase: 'dragging',
      lastY: input.y,
      lastAt: input.at,
      offset,
      velocity,
    };
    return {
      state: next,
      preventDefault: true,
      backdropOpacity: navDialogBackdropOpacity(offset, input.panelHeight),
    };
  }

  // Active downward drag: follow finger 1:1 clamped at >= 0.
  const stepY = input.y - state.lastY;
  const dt = Math.max(0, input.at - state.lastAt);
  const velocity = dt > 0 ? fieldListDragVelocity(state.velocity, stepY, dt) : state.velocity;
  const offset = Math.max(0, state.offset + stepY);
  const next: NavDialogSwipeState = {
    ...state,
    lastY: input.y,
    lastAt: input.at,
    offset,
    velocity,
  };
  return {
    state: next,
    preventDefault: true,
    backdropOpacity: navDialogBackdropOpacity(offset, input.panelHeight),
  };
}

export function finishNavDialogSwipe(
  state: NavDialogSwipeState,
  input: { y: number; at: number; panelHeight: number },
): { dismiss: boolean; durationMs: number; offset: number; velocity: number } {
  if (state.phase !== 'dragging') {
    return { dismiss: false, durationMs: 0, offset: 0, velocity: 0 };
  }
  const safeHeight = Number.isFinite(input.panelHeight) && input.panelHeight > 0 ? input.panelHeight : 320;
  const releaseVelocity = fieldListReleaseVelocity(state.velocity, Math.max(0, input.at - state.lastAt));
  const dismiss = shouldDismissNavDialog(state.offset, releaseVelocity, safeHeight);
  const targetOffset = dismiss ? safeHeight + 28 : 0;
  const remaining = Math.abs(targetOffset - state.offset);
  const durationMs = fieldSheetReleaseDuration(remaining, releaseVelocity, dismiss);
  return { dismiss, durationMs, offset: state.offset, velocity: releaseVelocity };
}

type OverflowSnapshot = { overflowY: string; overflowX: string };

export type AttachFieldNavDialogSwipeOptions = {
  onDismiss: () => void;
  reducedMotion?: () => boolean;
  getOverflow?: (element: Element) => OverflowSnapshot;
};

const HARD_EXCLUDED = 'select, [contenteditable], [role="listbox"], input[type="range"], [draggable="true"], [data-no-nav-swipe]';
const INTERACTIVE = 'button, a, input, textarea, label';
const HORIZONTAL_SURFACES = '[role="tablist"]';

function defaultReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function defaultGetOverflow(element: Element): OverflowSnapshot {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return { overflowY: 'visible', overflowX: 'visible' };
  }
  const cs = window.getComputedStyle(element);
  return { overflowY: cs.overflowY, overflowX: cs.overflowX };
}

function isScrollableAxis(overflow: string): boolean {
  return overflow === 'auto' || overflow === 'scroll';
}

function resolveTargetElement(rawTarget: EventTarget | null): Element | null {
  if (!rawTarget || typeof rawTarget !== 'object') return null;
  if ('closest' in rawTarget && typeof (rawTarget as Element).closest === 'function') {
    return rawTarget as Element;
  }
  const parent = (rawTarget as Node).parentElement;
  return parent && typeof parent.closest === 'function' ? parent : null;
}

export function attachFieldNavDialogSwipe(
  panel: HTMLElement,
  layer: HTMLElement | null,
  options: AttachFieldNavDialogSwipeOptions,
): () => void {
  const reducedMotion = options.reducedMotion ?? defaultReducedMotion;
  const getOverflow = options.getOverflow ?? defaultGetOverflow;

  let swipe = createNavDialogSwipeState();
  let activeSource: 'touch' | 'pointer' | null = null;
  let activeTouchTarget: EventTarget | null = null;
  let activeGrabber = false;
  let panelHeight = 0;
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  let fallbackResetTimer: ReturnType<typeof setTimeout> | undefined;
  let closing = false;
  let suppressClickUntil = 0;
  let suppressedLabel: HTMLLabelElement | null = null;
  let startLabel: HTMLLabelElement | null = null;

  function clearTimers() {
    if (releaseTimer !== undefined) {
      clearTimeout(releaseTimer);
      releaseTimer = undefined;
    }
    if (fallbackResetTimer !== undefined) {
      clearTimeout(fallbackResetTimer);
      fallbackResetTimer = undefined;
    }
  }

  function clearMotionStyles(preserveRest = false) {
    if (preserveRest) {
      panel.dataset.navDialogMotion = 'rest';
    } else {
      delete panel.dataset.navDialogMotion;
    }
    panel.style.removeProperty('--field-nav-dialog-offset');
    panel.style.removeProperty('--field-nav-dialog-release-ms');
    panel.style.pointerEvents = '';
    if (layer) {
      delete layer.dataset.navDialogMotion;
      layer.style.removeProperty('--field-nav-dialog-backdrop-opacity');
      layer.style.removeProperty('--field-nav-dialog-release-ms');
    }
  }

  function detachTouchTarget() {
    if (activeTouchTarget && activeTouchTarget !== panel) {
      activeTouchTarget.removeEventListener('touchmove', detachedTouchMove);
      activeTouchTarget.removeEventListener('touchend', touchEnd);
      activeTouchTarget.removeEventListener('touchcancel', touchCancel);
    }
    activeTouchTarget = null;
  }

  function detachPointerMoveListeners() {
    const host: EventTarget = typeof window !== 'undefined' ? window : panel;
    host.removeEventListener('pointermove', pointerMove);
    host.removeEventListener('pointerup', pointerUp);
    host.removeEventListener('pointercancel', pointerCancel);
  }

  function resetDragState() {
    detachTouchTarget();
    detachPointerMoveListeners();
    swipe = createNavDialogSwipeState();
    activeSource = null;
    activeGrabber = false;
    startLabel = null;
  }

  function inspectTarget(target: Element) {
    let maxScrollTop = 0;
    let horizontalSurface = Boolean(target.closest(HORIZONTAL_SURFACES));
    let scrollers: HTMLElement[] = [];

    for (let node: Element | null = target; node; node = node === panel ? null : node.parentElement) {
      const el = node as HTMLElement;
      const { overflowY, overflowX } = getOverflow(node);
      if (isScrollableAxis(overflowY) && el.scrollHeight > el.clientHeight + 1) {
        scrollers.push(el);
        if (el.scrollTop > maxScrollTop) maxScrollTop = el.scrollTop;
      }
      if (!horizontalSurface && isScrollableAxis(overflowX) && el.scrollWidth > el.clientWidth + 1) {
        horizontalSurface = true;
      }
    }

    return { maxScrollTop, horizontalSurface, scrollers };
  }

  let trackedScrollers: HTMLElement[] = [];

  function currentScrollTop(): number {
    if (activeGrabber) return 0;
    let max = 0;
    for (const el of trackedScrollers) {
      if (el.scrollTop > max) max = el.scrollTop;
    }
    return max;
  }

  function isExcludedTarget(target: Element): boolean {
    if (target.closest(HARD_EXCLUDED)) return true;
    const tag = target.tagName?.toUpperCase();
    if (tag === 'TEXTAREA') {
      const ta = target as HTMLTextAreaElement;
      if (ta.scrollHeight > ta.clientHeight + 1) return true;
    }
    return false;
  }

  function begin(rawTarget: EventTarget | null, source: 'touch' | 'pointer', id: number, x: number, y: number, at: number) {
    if (closing || activeSource !== null) return;
    const target = resolveTargetElement(rawTarget);
    if (!target) return;
    if (isExcludedTarget(target)) return;

    const grabber = Boolean(target.closest('[data-nav-dialog-grabber]'));
    const inspected = grabber
      ? { maxScrollTop: 0, horizontalSurface: false, scrollers: [] as HTMLElement[] }
      : inspectTarget(target);

    if (!grabber && inspected.maxScrollTop > NAV_DIALOG_SWIPE_SCROLL_TOP_MAX) return;

    clearTimers();
    if (panel.dataset.navDialogMotion === 'settling') {
      clearMotionStyles(true);
    }

    activeSource = source;
    activeGrabber = grabber;
    trackedScrollers = inspected.scrollers;
    panelHeight = panel.offsetHeight || 320;
    suppressClickUntil = 0;
    suppressedLabel = null;
    startLabel = target.closest('label') as HTMLLabelElement | null;

    const interactive = !grabber && Boolean(target.closest(INTERACTIVE));
    swipe = beginNavDialogSwipe({
      pointerId: id,
      x,
      y,
      at,
      scrollTop: inspected.maxScrollTop,
      interactive,
      horizontalSurface: inspected.horizontalSurface,
    });

    if (source === 'touch') {
      activeTouchTarget = target;
      if (target !== panel) {
        target.addEventListener('touchmove', detachedTouchMove, { passive: false });
        target.addEventListener('touchend', touchEnd, { passive: false });
        target.addEventListener('touchcancel', touchCancel, { passive: true });
      }
    } else {
      const host: EventTarget = typeof window !== 'undefined' ? window : panel;
      host.addEventListener('pointermove', pointerMove);
      host.addEventListener('pointerup', pointerUp);
      host.addEventListener('pointercancel', pointerCancel);
    }
  }

  function move(event: Event, source: 'touch' | 'pointer', id: number, x: number, y: number, at: number) {
    if (closing || activeSource !== source || swipe.pointerId !== id) return;
    const wasPending = swipe.phase === 'pending';
    const result = moveNavDialogSwipe(swipe, {
      x,
      y,
      at,
      scrollTop: currentScrollTop(),
      panelHeight,
      cancelable: event.cancelable,
    });
    swipe = result.state;

    if (swipe.phase === 'yielded') {
      resetDragState();
      return;
    }

    if (swipe.phase !== 'dragging') return;

    if (result.preventDefault && event.cancelable) {
      event.preventDefault();
    }

    if (wasPending) {
      panel.dataset.navDialogMotion = 'dragging';
      if (layer) layer.dataset.navDialogMotion = 'dragging';
      if (source === 'pointer' && typeof panel.setPointerCapture === 'function') {
        try { panel.setPointerCapture(id); } catch { /* window listeners cover movement */ }
      }
    }

    panel.style.setProperty('--field-nav-dialog-offset', `${swipe.offset.toFixed(1)}px`);
    if (layer) {
      layer.style.setProperty('--field-nav-dialog-backdrop-opacity', result.backdropOpacity.toFixed(3));
    }
  }

  function settle(dismiss: boolean, durationMs: number) {
    clearTimers();
    const reduced = reducedMotion();
    const effectiveDuration = reduced ? 0 : durationMs;

    if (dismiss) {
      closing = true;
      if (effectiveDuration === 0) {
        clearMotionStyles(true);
        closing = false;
        options.onDismiss();
        return;
      }
      panel.dataset.navDialogMotion = 'closing';
      panel.style.setProperty('--field-nav-dialog-release-ms', `${effectiveDuration}ms`);
      panel.style.setProperty('--field-nav-dialog-offset', `${(panel.offsetHeight || panelHeight || 320) + 28}px`);
      panel.style.pointerEvents = 'none';
      if (layer) {
        layer.dataset.navDialogMotion = 'closing';
        layer.style.setProperty('--field-nav-dialog-release-ms', `${effectiveDuration}ms`);
        layer.style.setProperty('--field-nav-dialog-backdrop-opacity', '0');
      }
      releaseTimer = setTimeout(() => {
        releaseTimer = undefined;
        options.onDismiss();
        // Guard against a blocked/refused onDismiss leaving the dialog off-screen.
        fallbackResetTimer = setTimeout(() => {
          fallbackResetTimer = undefined;
          if (panel.isConnected) {
            closing = false;
            clearMotionStyles(true);
          }
        }, 80);
      }, effectiveDuration);
      return;
    }

    if (effectiveDuration === 0) {
      clearMotionStyles(true);
      return;
    }

    panel.dataset.navDialogMotion = 'settling';
    panel.style.setProperty('--field-nav-dialog-release-ms', `${effectiveDuration}ms`);
    panel.style.setProperty('--field-nav-dialog-offset', '0px');
    if (layer) {
      layer.dataset.navDialogMotion = 'settling';
      layer.style.setProperty('--field-nav-dialog-release-ms', `${effectiveDuration}ms`);
      layer.style.setProperty('--field-nav-dialog-backdrop-opacity', '1');
    }
    releaseTimer = setTimeout(() => {
      releaseTimer = undefined;
      clearMotionStyles(true);
    }, effectiveDuration);
  }

  function end(source: 'touch' | 'pointer', id: number, y: number, at: number) {
    if (closing || activeSource !== source || swipe.pointerId !== id) return;
    const ended = swipe;
    const label = startLabel;
    const liveHeight = panel.offsetHeight || panelHeight || 320;
    resetDragState();

    if (ended.phase !== 'dragging') return;

    suppressClickUntil = at + 360;
    suppressedLabel = label;

    const outcome = finishNavDialogSwipe(ended, { y, at, panelHeight: liveHeight });
    settle(outcome.dismiss, outcome.durationMs);
  }

  function cancel() {
    if (closing) return;
    const wasDragging = swipe.phase === 'dragging';
    resetDragState();
    if (wasDragging) settle(false, 190);
  }

  const supportsTouch = typeof window !== 'undefined' && 'ontouchstart' in window;

  function pointerDown(native: Event) {
    const event = native as PointerEvent;
    if (event.pointerType === 'touch' && supportsTouch) return;
    if (!event.isPrimary || event.button !== 0) return;
    begin(event.target, 'pointer', event.pointerId, event.clientX, event.clientY, event.timeStamp);
  }

  function pointerMove(native: Event) {
    const event = native as PointerEvent;
    if (activeSource !== 'pointer') return;
    move(event, 'pointer', event.pointerId, event.clientX, event.clientY, event.timeStamp);
  }

  function pointerUp(native: Event) {
    const event = native as PointerEvent;
    if (activeSource !== 'pointer') return;
    end('pointer', event.pointerId, event.clientY, event.timeStamp);
  }

  function pointerCancel(native: Event) {
    const event = native as PointerEvent;
    if (activeSource === 'pointer' && swipe.pointerId === event.pointerId) cancel();
  }

  function touchStart(native: Event) {
    const event = native as TouchEvent;
    if (activeSource === 'touch') cancel();
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    begin(event.target, 'touch', touch.identifier, touch.clientX, touch.clientY, event.timeStamp);
  }

  function detachedTouchMove(native: Event) {
    if (!panel.contains(native.currentTarget as Node)) touchMove(native);
  }

  function touchMove(native: Event) {
    if (activeSource !== 'touch') return;
    const event = native as TouchEvent;
    if (event.touches.length !== 1) { cancel(); return; }
    const touch = event.touches[0];
    move(event, 'touch', touch.identifier, touch.clientX, touch.clientY, event.timeStamp);
  }

  function touchEnd(native: Event) {
    if (activeSource !== 'touch') return;
    const event = native as TouchEvent;
    const id = swipe.pointerId;
    const touch = Array.from(event.changedTouches).find(item => item.identifier === id);
    if (touch) {
      if (swipe.phase === 'dragging' && event.cancelable) event.preventDefault();
      end('touch', id!, touch.clientY, event.timeStamp);
    } else if (!Array.from(event.touches).some(item => item.identifier === id)) {
      cancel();
    }
  }

  function touchCancel() {
    if (activeSource === 'touch') cancel();
  }

  function clickCapture(native: Event) {
    const event = native as MouseEvent;
    if (event.timeStamp > suppressClickUntil) return;
    const label = suppressedLabel;
    const target = event.target as Node | null;
    const shouldSuppress = event.detail > 0
      || (event.detail === 0 && label !== null && target !== null
        && (label.contains(target) || label.control === target));
    if (!shouldSuppress) return;
    suppressClickUntil = 0;
    suppressedLabel = null;
    event.preventDefault();
    event.stopPropagation();
  }

  function keydownCapture() {
    suppressClickUntil = 0;
    suppressedLabel = null;
  }

  function onBlur() { cancel(); }
  function onVisibilityChange() { if (typeof document !== 'undefined' && document.hidden) cancel(); }

  panel.addEventListener('pointerdown', pointerDown);
  panel.addEventListener('touchstart', touchStart, { passive: true });
  panel.addEventListener('touchmove', touchMove, { passive: false });
  panel.addEventListener('touchend', touchEnd, { passive: false });
  panel.addEventListener('touchcancel', touchCancel, { passive: true });
  panel.addEventListener('click', clickCapture, true);
  panel.addEventListener('keydown', keydownCapture, true);
  if (typeof window !== 'undefined') window.addEventListener('blur', onBlur);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibilityChange);

  return () => {
    clearTimers();
    resetDragState();
    clearMotionStyles();
    panel.removeEventListener('pointerdown', pointerDown);
    panel.removeEventListener('touchstart', touchStart);
    panel.removeEventListener('touchmove', touchMove);
    panel.removeEventListener('touchend', touchEnd);
    panel.removeEventListener('touchcancel', touchCancel);
    panel.removeEventListener('click', clickCapture, true);
    panel.removeEventListener('keydown', keydownCapture, true);
    if (typeof window !== 'undefined') window.removeEventListener('blur', onBlur);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibilityChange);
  };
}
