import { useEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import {
  beginFieldEdgePull, createFieldEdgePullState, fieldEdgePullBackdropOpacity, finishFieldEdgePull, moveFieldEdgePull,
  type FieldEdgePullState,
} from '../lib/field-edge-pull.ts';

/** Shortest visible refresh feedback, so a fast reload still reads as a reload. */
export const FIELD_EDGE_PULL_MIN_REFRESH_MS = 750;
/** How long the green "refreshed" confirmation stays before the capsule retracts. */
export const FIELD_EDGE_PULL_DONE_MS = 650;
/** Fade-out after the confirmation; field-edge-pull.css runs the done animation for DONE + RETRACT. */
export const FIELD_EDGE_PULL_RETRACT_MS = 240;
/** Duration of the search box's spring-back return to the topbar after armed release. */
const SEARCH_SETTLE_MS = 380;
/** Must match the CSS pull travel multiplier for `.field-task-search-box`. */
const SEARCH_PULL_Y_RATIO = 0.68;
/** Safety ceiling for a refresh promise that never settles. */
const MAX_REFRESH_MS = 15_000;
// Task cards carry [data-no-swipe] for their own horizontal swipe; they must
// still start an edge pull. The shared axis cone in field-edge-pull.ts makes a
// horizontal card swipe yield immediately, so the two never own one touch.
const IGNORED_START = 'input, textarea, select, [contenteditable="true"], .field-deferral-picker, [draggable="true"]';

export type FieldEdgePullRefreshPhase = 'idle' | 'refreshing' | 'done';

export type FieldEdgePullGestureOptions = {
  enabled: boolean;
  /** Runs synchronously inside touchend / pointerup so iOS keeps keyboard activation. */
  onSearch: () => void;
  onRefresh: () => unknown;
};

/**
 * Dual-edge pull on the main vertical list scroller. Visual progress is written
 * straight to the scroller (`data-edge-pull`, `data-edge-pull-armed`,
 * `--field-edge-pull-offset`, `--field-edge-pull-progress`) so a drag never
 * re-renders the field page; only the refresh lifecycle is React state.
 *
 * Native touch events on the scroller (capture, passive) are the primary path,
 * the same as useFieldListPull: they keep flowing when a task card captures the
 * pointer or the browser takes the touch over for scrolling. Touch pointer
 * events are a fallback for engines without touch events; once touchstart is
 * seen for a gesture the pointer stream is ignored, so one touch acts once.
 */
export function useFieldEdgePullGesture(scroller: RefObject<HTMLElement | null>, options: FieldEdgePullGestureOptions) {
  const { enabled } = options;
  const callbacks = useRef(options);
  callbacks.current = options;
  const [refreshPhase, setRefreshPhase] = useState<FieldEdgePullRefreshPhase>('idle');
  const phaseRef = useRef<FieldEdgePullRefreshPhase>('idle');
  const refreshRun = useRef(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(refreshTimer.current);
      phaseRef.current = 'idle';
    };
  }, []);

  const runRefresh = useRef(() => {
    if (phaseRef.current !== 'idle') return;
    const setPhase = (next: FieldEdgePullRefreshPhase) => {
      phaseRef.current = next;
      if (mounted.current) setRefreshPhase(next);
    };
    const run = ++refreshRun.current;
    const started = Date.now();
    // Called from touchend / pointerup right after the pull attributes are cleared:
    // render the parked capsule in the same frame so it never dips out and back in.
    phaseRef.current = 'refreshing';
    if (mounted.current) flushSync(() => setRefreshPhase('refreshing'));
    let settled = false;
    // A failed or stalled refresh retracts without the "refreshed" confirmation.
    const settle = (ok: boolean) => {
      if (settled || run !== refreshRun.current) return;
      settled = true;
      clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(() => {
        if (!ok) { setPhase('idle'); return; }
        setPhase('done');
        refreshTimer.current = setTimeout(() => setPhase('idle'), FIELD_EDGE_PULL_DONE_MS + FIELD_EDGE_PULL_RETRACT_MS);
      }, Math.max(0, FIELD_EDGE_PULL_MIN_REFRESH_MS - (Date.now() - started)));
    };
    let result: unknown;
    try { result = callbacks.current.onRefresh(); } catch { settle(false); return; }
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      refreshTimer.current = setTimeout(() => settle(false), MAX_REFRESH_MS);
      Promise.resolve(result as PromiseLike<unknown>).then(() => settle(true), () => settle(false));
    } else settle(true);
  });

  useEffect(() => {
    const rawViewport = scroller.current;
    if (!rawViewport || !enabled) return;
    const viewport: HTMLElement = rawViewport;
    const document = viewport.ownerDocument;
    const controller = new AbortController();
    const listen = { capture: true, passive: true, signal: controller.signal };
    let state: FieldEdgePullState = createFieldEdgePullState();
    let source: 'pointer' | 'touch' = 'touch';
    // Resting extent measured at touch-down; the list rubber band translates
    // its layer and can briefly inflate scrollHeight mid-gesture.
    let extent = { clientHeight: 0, scrollHeight: 0 };
    let searchExpand = { left: 0, right: 0 };
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    let painted = false;

    function clearSearchSettle() {
      clearTimeout(settleTimer);
      settleTimer = undefined;
      viewport.removeAttribute('data-edge-pull-settling');
      viewport.style.removeProperty('--field-edge-pull-release-y');
    }

    function measureSearchExpand() {
      if (viewport.scrollTop > 1) return { left: 0, right: 0 };
      const topbar = viewport.querySelector<HTMLElement>('.live-field-search-topbar');
      const slot = topbar?.querySelector<HTMLElement>('.live-field-task-search-slot');
      if (!topbar || !slot) return { left: 0, right: 0 };
      const barRect = topbar.getBoundingClientRect();
      const slotRect = slot.getBoundingClientRect();
      if (!barRect.width || !slotRect.width) return { left: 0, right: 0 };
      const cs = document.defaultView?.getComputedStyle(topbar);
      const padLeft = cs ? parseFloat(cs.paddingLeft) || 0 : 0;
      const padRight = cs ? parseFloat(cs.paddingRight) || 0 : 0;
      return {
        left: Math.max(0, slotRect.left - (barRect.left + padLeft)),
        right: Math.max(0, (barRect.right - padRight) - slotRect.right),
      };
    }

    function paint(next: FieldEdgePullState) {
      // A refresh in flight (or its confirmation) keeps its parked capsule; a second bottom pull stays silent.
      if (next.phase === 'pulling' && next.edge && !(next.edge === 'bottom' && phaseRef.current !== 'idle')) {
        painted = true;
        viewport.setAttribute('data-edge-pull', next.edge);
        viewport.setAttribute('data-edge-pull-last', next.edge);
        viewport.toggleAttribute('data-edge-pull-armed', next.armed);
        viewport.style.setProperty('--field-edge-pull-offset', next.offset.toFixed(2) + 'px');
        viewport.style.setProperty('--field-edge-pull-progress', Math.min(1, next.progress).toFixed(3));
        const fade = fieldEdgePullBackdropOpacity(next.progress);
        viewport.style.setProperty('--field-edge-pull-fade-top', fade.top.toFixed(3));
        viewport.style.setProperty('--field-edge-pull-fade-mid', fade.mid.toFixed(3));
        viewport.style.setProperty('--field-edge-pull-fade-bottom', fade.bottom.toFixed(3));
        if (next.edge === 'top') {
          viewport.style.setProperty('--field-edge-pull-expand-left', searchExpand.left.toFixed(2) + 'px');
          viewport.style.setProperty('--field-edge-pull-expand-right', searchExpand.right.toFixed(2) + 'px');
        } else {
          viewport.style.removeProperty('--field-edge-pull-expand-left');
          viewport.style.removeProperty('--field-edge-pull-expand-right');
        }
      } else if (painted) {
        painted = false;
        viewport.removeAttribute('data-edge-pull');
        viewport.removeAttribute('data-edge-pull-armed');
        viewport.style.removeProperty('--field-edge-pull-offset');
        viewport.style.removeProperty('--field-edge-pull-progress');
        viewport.style.removeProperty('--field-edge-pull-fade-top');
        viewport.style.removeProperty('--field-edge-pull-fade-mid');
        viewport.style.removeProperty('--field-edge-pull-fade-bottom');
        viewport.style.removeProperty('--field-edge-pull-expand-left');
        viewport.style.removeProperty('--field-edge-pull-expand-right');
      }
    }
    function update(next: FieldEdgePullState) {
      if (next === state) return;
      const prevArmed = state.armed;
      state = next;
      paint(state);
      // One light tick as the search box reaches its detent; the bottom refresh pull stays silent.
      if (next.edge === 'top' && next.armed && !prevArmed) {
        try { navigator.vibrate?.(8); } catch { /* Haptics are optional. */ }
      }
    }
    function reset() { update(createFieldEdgePullState()); }
    function begin(kind: 'pointer' | 'touch', target: EventTarget | null, id: number, x: number, y: number) {
      clearSearchSettle();
      source = kind;
      extent = { clientHeight: viewport.clientHeight, scrollHeight: viewport.scrollHeight };
      searchExpand = measureSearchExpand();
      update(beginFieldEdgePull({
        pointerType: 'touch', pointerId: id, x, y, scrollTop: viewport.scrollTop, ...extent,
        disabled: !(target instanceof Element) || Boolean(target.closest(IGNORED_START)),
      }));
    }
    function track(x: number, y: number) {
      update(moveFieldEdgePull(state, { x, y, scrollTop: viewport.scrollTop, ...extent }));
    }
    function release() {
      const releaseY = state.phase === 'pulling' && state.edge === 'top' ? state.offset * SEARCH_PULL_Y_RATIO : 0;
      const { action, state: next } = finishFieldEdgePull(state);
      if (action === 'search' && releaseY > 0.5) {
        viewport.style.setProperty('--field-edge-pull-release-y', releaseY.toFixed(2) + 'px');
        viewport.setAttribute('data-edge-pull-settling', 'search');
        settleTimer = setTimeout(clearSearchSettle, SEARCH_SETTLE_MS);
      }
      update(next);
      if (action === 'search') callbacks.current.onSearch();
      else if (action === 'refresh') runRefresh.current();
    }
    const active = () => state.phase === 'pending' || state.phase === 'pulling';
    function finger(list: TouchList) {
      for (let index = 0; index < list.length; index++) {
        const touch = list.item(index);
        if (touch && touch.identifier === state.pointerId) return touch;
      }
      return null;
    }

    // ---- Primary path: native touch events ----
    viewport.addEventListener('touchstart', event => {
      const touch = event.touches.length === 1 ? event.touches.item(0) : null;
      if (!touch) { source = 'touch'; reset(); return; }
      // Supersedes the pointerdown of the same touch, which fires first.
      begin('touch', event.target, touch.identifier, touch.clientX, touch.clientY);
    }, listen);
    viewport.addEventListener('touchmove', event => {
      if (source !== 'touch' || !active()) return;
      if (event.touches.length !== 1) { reset(); return; }
      const touch = finger(event.touches);
      if (touch) track(touch.clientX, touch.clientY);
    }, listen);
    viewport.addEventListener('touchend', event => {
      if (source !== 'touch' || !active() || event.touches.length) return;
      const touch = finger(event.changedTouches);
      if (!touch) { reset(); return; }
      track(touch.clientX, touch.clientY);
      release();
    }, listen);
    viewport.addEventListener('touchcancel', () => { if (source === 'touch') reset(); }, listen);

    // ---- Fallback path: touch pointer events where no touch event arrives ----
    viewport.addEventListener('pointerdown', event => {
      if (event.pointerType !== 'touch') return;
      if (source === 'touch' && active()) return;
      if (!event.isPrimary) { reset(); return; }
      begin('pointer', event.target, event.pointerId, event.clientX, event.clientY);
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
      if (source === 'pointer' && event.pointerId === state.pointerId) reset();
    }, listen);
    document.defaultView?.addEventListener('blur', reset, { signal: controller.signal });

    return () => {
      controller.abort();
      clearSearchSettle();
      viewport.removeAttribute('data-edge-pull-last');
      state = createFieldEdgePullState();
      paint(state);
    };
  }, [scroller, enabled]);

  return { refreshing: refreshPhase === 'refreshing', refreshPhase };
}
