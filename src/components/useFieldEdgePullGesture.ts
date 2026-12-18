import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  beginFieldEdgePull, createFieldEdgePullState, finishFieldEdgePull, moveFieldEdgePull,
  type FieldEdgePullState,
} from '../lib/field-edge-pull.ts';

/** Shortest visible refresh feedback, so a fast reload still reads as a reload. */
export const FIELD_EDGE_PULL_MIN_REFRESH_MS = 450;
/** Safety ceiling for a refresh promise that never settles. */
const MAX_REFRESH_MS = 15_000;
const IGNORED_START = 'input, textarea, select, [contenteditable="true"], .field-deferral-picker, [data-no-swipe]';

export type FieldEdgePullGestureOptions = {
  enabled: boolean;
  /** Runs synchronously inside pointerup / touchend so iOS keeps keyboard activation. */
  onSearch: () => void;
  onRefresh: () => unknown;
};

/**
 * Dual-edge pull on the main vertical list scroller. Visual progress is written
 * straight to the scroller (`data-edge-pull`, `data-edge-pull-armed`,
 * `--field-edge-pull-offset`, `--field-edge-pull-progress`) so a drag never
 * re-renders the field page; only the refresh feedback flag is React state.
 *
 * Coexists with useFieldListPull: that hook owns the list rubber band through
 * touch events and cancels touchmove at an edge, which keeps pointer events
 * flowing. When the browser does take a touch over for native scrolling it
 * sends pointercancel; the same gesture then continues on touch events.
 */
export function useFieldEdgePullGesture(scroller: RefObject<HTMLElement | null>, options: FieldEdgePullGestureOptions) {
  const { enabled } = options;
  const callbacks = useRef(options);
  callbacks.current = options;
  const [refreshing, setRefreshing] = useState(false);
  const refreshRun = useRef(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(refreshTimer.current);
    };
  }, []);

  const refreshingRef = useRef(false);
  const runRefresh = useRef(() => {
    if (refreshingRef.current) return;
    refreshingRef.current = true;
    const run = ++refreshRun.current;
    const started = Date.now();
    setRefreshing(true);
    let settled = false;
    const done = () => {
      if (settled || run !== refreshRun.current) return;
      settled = true;
      clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => {
        refreshingRef.current = false;
        if (mounted.current) setRefreshing(false);
      }, Math.max(0, FIELD_EDGE_PULL_MIN_REFRESH_MS - (Date.now() - started)));
    };
    let result: unknown;
    try { result = callbacks.current.onRefresh(); } catch { result = undefined; }
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      refreshTimer.current = setTimeout(done, MAX_REFRESH_MS);
      Promise.resolve(result as PromiseLike<unknown>).then(done, done);
    } else done();
  });

  useEffect(() => {
    const rawViewport = scroller.current;
    if (!rawViewport || !enabled) return;
    const viewport: HTMLElement = rawViewport;
    const document = viewport.ownerDocument;
    const controller = new AbortController();
    const listen = { capture: true, passive: true, signal: controller.signal };
    let state: FieldEdgePullState = createFieldEdgePullState();
    let source: 'pointer' | 'touch' = 'pointer';
    // Resting extent measured at touch-down; the list rubber band translates
    // its layer and can briefly inflate scrollHeight mid-gesture.
    let extent = { clientHeight: 0, scrollHeight: 0 };
    let painted = false;

    function paint(next: FieldEdgePullState) {
      // A refresh already in flight keeps its parked capsule; a second bottom pull stays silent.
      if (next.phase === 'pulling' && next.edge && !(next.edge === 'bottom' && refreshingRef.current)) {
        painted = true;
        viewport.setAttribute('data-edge-pull', next.edge);
        viewport.toggleAttribute('data-edge-pull-armed', next.armed);
        viewport.style.setProperty('--field-edge-pull-offset', next.offset.toFixed(2) + 'px');
        viewport.style.setProperty('--field-edge-pull-progress', Math.min(1, next.progress).toFixed(3));
      } else if (painted) {
        painted = false;
        viewport.removeAttribute('data-edge-pull');
        viewport.removeAttribute('data-edge-pull-armed');
        viewport.style.removeProperty('--field-edge-pull-offset');
        viewport.style.removeProperty('--field-edge-pull-progress');
      }
    }
    function update(next: FieldEdgePullState) {
      if (next === state) return;
      state = next;
      paint(state);
    }
    function reset() { update(createFieldEdgePullState()); }
    function track(x: number, y: number) {
      update(moveFieldEdgePull(state, { x, y, scrollTop: viewport.scrollTop, ...extent }));
    }
    function release() {
      const { action, state: next } = finishFieldEdgePull(state);
      update(next);
      if (action === 'search') callbacks.current.onSearch();
      else if (action === 'refresh') runRefresh.current();
    }
    const active = () => state.phase === 'pending' || state.phase === 'pulling';

    viewport.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch') return;
      if (!event.isPrimary) { reset(); return; }
      const target = event.target;
      extent = { clientHeight: viewport.clientHeight, scrollHeight: viewport.scrollHeight };
      source = 'pointer';
      update(beginFieldEdgePull({
        pointerType: event.pointerType, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        scrollTop: viewport.scrollTop, ...extent,
        disabled: !(target instanceof Element) || Boolean(target.closest(IGNORED_START)),
      }));
    }, listen);
    document.addEventListener('pointermove', event => {
      if (source === 'pointer' && active() && event.pointerId === state.pointerId) track(event.clientX, event.clientY);
    }, listen);
    document.addEventListener('pointerup', event => {
      if (source !== 'pointer' || !active() || event.pointerId !== state.pointerId) return;
      track(event.clientX, event.clientY);
      release();
    }, listen);
    document.addEventListener('pointercancel', event => {
      // Native panning took over: keep the gesture and follow its touch events.
      if (source === 'pointer' && active() && event.pointerId === state.pointerId) source = 'touch';
    }, listen);
    viewport.addEventListener('touchstart', event => {
      if (event.touches.length > 1) reset();
    }, listen);
    viewport.addEventListener('touchmove', event => {
      if (source !== 'touch' || !active()) return;
      const finger = event.touches.length === 1 ? event.touches.item(0) : null;
      if (!finger) { reset(); return; }
      track(finger.clientX, finger.clientY);
    }, listen);
    viewport.addEventListener('touchend', event => {
      if (source !== 'touch' || !active() || event.touches.length) return;
      const finger = event.changedTouches.item(0);
      if (finger) track(finger.clientX, finger.clientY);
      release();
    }, listen);
    viewport.addEventListener('touchcancel', () => { if (source === 'touch') reset(); }, listen);
    document.defaultView?.addEventListener('blur', reset, { signal: controller.signal });

    return () => {
      controller.abort();
      state = createFieldEdgePullState();
      paint(state);
    };
  }, [scroller, enabled]);

  return { refreshing };
}
