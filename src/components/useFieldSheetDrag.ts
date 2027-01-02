import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { createMapSheetDrag, type MapSheetOptions } from './fieldMapSheetDrag.ts';
import type { MapSheetDestination } from '../lib/field-map-sheet-motion.ts';
import { fieldSheetApplyStep, fieldSheetDragOffset, shouldDismissFieldSheet, fieldSheetBackdropOpacity, fieldSheetReleaseDuration } from '../lib/swipe.ts';
import { fieldListDragVelocity, fieldListGlide, fieldListPullOffset, fieldListRebound, fieldListReleaseVelocity } from '../lib/field-list-pull.ts';

type Point = { x: number; y: number; at: number };
type Drag = {
  id: number;
  touchTarget?: EventTarget;
  startTarget: Element;
  startLabel: HTMLLabelElement | null;
  start: Point;
  last: Point;
  canMove: boolean;
  startDistance: number;
  keyboardInput?: HTMLElement;
  axis: 'pending' | 'vertical';
  moving: boolean;
  initialScrollTop: number;
  offset: number;
  bottomPullRaw: number;
  mapHandoff: boolean;
  handoffStartY?: number;
  grip: boolean;
  speed: number;
  cardSwipe: boolean;
  horizontalSurface: boolean;
  caughtRebound: boolean;
  cssBlocksVertical: boolean;
};

type DragOptions = {
  mapSheet?: MapSheetOptions;
  scrollArea?: RefObject<HTMLElement | null>;
  allowDragFrom?: (control: Element) => boolean;
  keyboardInput?: () => HTMLElement | undefined;
  beforeClose?: () => boolean;
  nativeScroll?: boolean;
};

// Only these interactive surfaces must reclaim their own vertical gestures.
// Everything else (buttons, inputs) now cooperates with sheet drag. The task
// card preview stage owns its whole press, so neither touch pull-to-dismiss nor
// a desktop mouse drag can capture its swipe; deliberate vertical touch drags
// there still scroll the settings sheet natively through `touch-action: pan-y`.
const hardExcluded = 'select, dialog, [contenteditable], [role=listbox], input[type=range], [draggable=true], '
  + '.field-deferral-picker, .field-wheel, [data-field-reorder-grip], .field-detail-order-grip, '
  + '.field-route-editor, .field-mark-panel, .field-chat, '
  + '.field-event-schedule, .field-route-arrow-settings, .field-team-tools, .field-chat-mentions, '
  + '.field-settings-preview-stage';
const grips = '.field-sheet-grip, [data-field-sheet-grip]';
const pullAreas = '[data-field-sheet-pull]';
const horizontalSurfaces = '.booth-detail-carousel, .booth-order-note-tabs, .live-field-gallery, .live-field-task, [role="tablist"], '
  + '[data-goods-swipe], .booth-purchase-slide';
const allowedInteractive = 'button, input, textarea';

export function useFieldSheetDrag(panel: RefObject<HTMLElement | null>, close: () => boolean | void, dragBody: boolean, disabled: boolean,
  options?: DragOptions) {
  const latest = useRef({ close, dragBody, disabled, options });
  latest.current = { close, dragBody, disabled, options };

  const mapEnabled = Boolean(options?.mapSheet);
  const controller = useRef<Pick<ReturnType<typeof createMapSheetDrag>, 'settle' | 'sync'>
    & Partial<Pick<ReturnType<typeof createMapSheetDrag>, 'refreshMode'>> | null>(null);
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const sheet = element;
    const map = mapEnabled ? createMapSheetDrag(sheet, () => latest.current.options!.mapSheet!,
      () => latest.current.disabled ? false : latest.current.close() !== false) : undefined;
    let drag: Drag | undefined;
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    let suppressClickUntil = 0;
    // Narrow the detail===0 suppression window to the label the finished drag
    // actually touched — so assistive-technology activations elsewhere are never
    // swallowed, while the browser's compat forwarded click from the touched
    // label still gets stopped.
    let suppressedLabel: HTMLLabelElement | null = null;
    let glideFrame = 0;
    let reboundFrame = 0;
    // Cache per-drag so move() never forces reflow by reading offsetHeight each frame.
    let sheetHeight = 0;
    let lastOffset: number | null = null;
    const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function stopGlide() { if (glideFrame) { cancelAnimationFrame(glideFrame); glideFrame = 0; } }
    function stopRebound() { if (reboundFrame) { cancelAnimationFrame(reboundFrame); reboundFrame = 0; } }
    function stopReleaseAnimations() { stopGlide(); stopRebound(); }

    function activeScroller(): HTMLElement { return latest.current.options?.scrollArea?.current ?? sheet; }
    // Stepless map drawer ('free' sheetDragMode); read live so a toggle applies to the next gesture.
    function freeMapSheet(): boolean { return Boolean(latest.current.options?.mapSheet?.free); }
    function overscrollTargetEl(): HTMLElement {
      const scroller = activeScroller();
      return scroller.querySelector<HTMLElement>('.field-sheet-content') ?? scroller;
    }

    function setBottomPull(raw: number) {
      const target = overscrollTargetEl();
      if (raw >= 0 || reducedMotion()) {
        target.style.removeProperty('transform');
        target.style.removeProperty('will-change');
        delete target.dataset.sheetOverscroll;
        return;
      }
      const visible = fieldListPullOffset(raw);
      target.style.transform = `translate3d(0, ${visible.toFixed(2)}px, 0)`;
      target.style.willChange = 'transform';
      target.dataset.sheetOverscroll = 'active';
    }

    function clearDrag() {
      const target = drag?.touchTarget;
      if (target && target !== sheet) {
        target.removeEventListener('touchmove', detachedTouchMove);
        target.removeEventListener('touchend', touchEnd);
        target.removeEventListener('touchcancel', touchCancel);
      }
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
      setBottomPull(0);
      lastOffset = null;
    }

    // Classify a control that an incoming press landed on. Returns false when
    // the surface owns its own vertical gesture (picker, map canvas, etc.).
    function allowSurface(target: Element, grip: Element | null): boolean {
      // Grip always drives the sheet directly.
      if (grip) return true;
      if (target.closest(hardExcluded)) return false;
      // An expanded route note bar with vertical overflow owns vertical scrolling
      // so users can read long notes or attachments without dragging the sheet.
      const noteBody = target.closest<HTMLElement>('.field-route-note-bar__body');
      if (noteBody && noteBody.scrollHeight > noteBody.clientHeight + 1) return false;
      // A range input explicitly owns vertical input via arrow keys and horizontal drags.
      if (target instanceof HTMLInputElement && target.type === 'range') return false;
      return true;
    }

    function inputAllowsDrag(target: Element): boolean {
      if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) return true;
      if (target instanceof HTMLInputElement && target.type === 'range') return false;
      // A focused textarea with internal vertical overflow yields to its own scrolling.
      if (target instanceof HTMLTextAreaElement && document.activeElement === target) {
        if (target.scrollHeight > target.clientHeight + 1) return false;
      }
      return true;
    }

    function start(rawTarget: EventTarget | null, id: number, point: Point, touch = false) {
      const { disabled, dragBody, options } = latest.current;
      // iOS Safari dispatches touchstart/pointerdown with a Text-node target when
      // the finger lands on a bare text run (section titles, hints, spans). Walk
      // up to the owning Element so the gesture pipeline isn't silently aborted.
      const target: Element | null = rawTarget instanceof Element ? rawTarget
        : rawTarget instanceof Node ? rawTarget.parentElement : null;
      if (drag || releaseTimer || disabled || !target) return;
      const grip = target.closest(grips);
      const pullArea = target.closest(pullAreas);
      const control = grip ? null : target.closest(hardExcluded) ?? (target.matches(allowedInteractive) ? target : target.closest(allowedInteractive));
      // Validate BEFORE touching in-flight animations — pressing an excluded
      // control must never freeze an active rebound spring.
      if (!allowSurface(target, grip)) return;
      if (control && !inputAllowsDrag(control)) return;
      // allowDragFrom opt-in keeps domain-specific surfaces (card rails, etc.) working.
      const customAllow = options?.allowDragFrom?.(target);
      if (!grip && !dragBody && !customAllow) return;
      suppressClickUntil = 0;
      suppressedLabel = null;
      // Press is accepted. Stop any in-flight glide outright; a rebound is
      // caught so continued dragging picks up where the spring left off.
      stopGlide();
      const overscrollTarget = overscrollTargetEl();
      const reboundActive = reboundFrame !== 0 || overscrollTarget.dataset.sheetOverscroll === 'active';
      let seededBottomPullRaw = 0;
      if (reboundActive) {
        stopRebound();
        const match = /translate3d\(0,\s*(-?\d+(?:\.\d+)?)px/.exec(overscrollTarget.style.transform);
        const currentVisualY = match ? parseFloat(match[1]) : 0;
        if (currentVisualY < 0) {
          // Inverse of fieldListPullOffset: visual = -32 * (1 - exp(-|raw|/88))
          // => raw = 88 * ln(1 - |visual|/32), clamped so ln stays finite.
          seededBottomPullRaw = 88 * Math.log(1 - Math.min(0.99, Math.abs(currentVisualY) / 32));
        }
      }
      // Prefer a larger tap-slop when starting on an interactive control so taps
      // always register cleanly and only an intentional vertical drag wins. In
      // settings and map detail sheets (e.g. price/quantity controls), drop the
      // tap-slop to 8px for crisp drag/scroll engagement without blocking taps.
      const inSettings = Boolean(control instanceof HTMLElement
        && control.closest('.field-settings-root, .field-settings-subpage'));
      const inMapDetail = Boolean(map && control instanceof HTMLElement
        && !target.closest('.live-field-task'));
      const rangeInput = control instanceof HTMLInputElement && control.type === 'range';
      const startDistance = grip ? 7
        : control instanceof HTMLElement
          ? ((inSettings || inMapDetail) && !rangeInput && !target.closest('.live-field-task') ? 8 : 12)
          : pullArea ? 7 : (map ? 8 : 12);
      let horizontalSurface = Boolean(target.closest(horizontalSurfaces));
      if (!horizontalSurface && typeof window.getComputedStyle === 'function') {
        for (let node: Element | null = target; node && node !== sheet; node = node.parentElement) {
          if (node instanceof HTMLElement && node.scrollWidth > node.clientWidth + 1) {
            const ox = window.getComputedStyle(node).overflowX;
            if (ox === 'auto' || ox === 'scroll') {
              horizontalSurface = true;
              break;
            }
          }
        }
      }
      const scroller = activeScroller();
      // Fast-path: a drag-body sheet without any wheel/picker/focused textarea
      // already has `touch-action: pan-x pinch-zoom` applied by field-page.css,
      // so the browser compositor will never start native vertical scroll even
      // when touchmove is `cancelable: false`. This skips the per-touchstart
      // computed style walk on every settings row and interactive control.
      let cssBlocksVertical = false;
      const active = document.activeElement;
      const sheetHasFocusedTextarea = active instanceof HTMLTextAreaElement && sheet.contains(active);
      const fastBlock = sheet.dataset.dragBody !== undefined
        && !target.closest('.field-wheel, .field-deferral-picker')
        && !sheetHasFocusedTextarea
        && !sheet.querySelector('.field-wheel, .field-deferral-picker');
      if (fastBlock && typeof window.getComputedStyle === 'function') {
        // Verify the shortcut with a single getComputedStyle on `sheet` — on
        // browsers lacking `:has()` (e.g., Firefox for Android 120) the
        // field-page.css rule did not apply, and the ancestor walk is still
        // needed to detect any touch-action gate between target and sheet.
        const ta = window.getComputedStyle(sheet).touchAction;
        if (ta === 'none' || (ta.includes('pan-x') && !ta.includes('pan-y'))) cssBlocksVertical = true;
      }
      if (!cssBlocksVertical && typeof window.getComputedStyle === 'function') {
        for (let node: Element | null = target; node; node = node === sheet ? null : node.parentElement) {
          const ta = window.getComputedStyle(node).touchAction;
          if (ta === 'none' || (ta.includes('pan-x') && !ta.includes('pan-y'))) {
            cssBlocksVertical = true;
            break;
          }
        }
      }
      sheetHeight = sheet.offsetHeight;
      lastOffset = 0;
      const keyboardInput = grip ? undefined : options?.keyboardInput?.() ??
        sheet.querySelector<HTMLElement>('[data-field-sheet-keyboard-first] :is(input:not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]):not([type=range]):not([type=file]), textarea):focus') ?? undefined;
      drag = { id, start: point, last: point, canMove: true,
        keyboardInput, startDistance, axis: 'pending', moving: false,
        initialScrollTop: Math.max(0, scroller.scrollTop),
        offset: 0, bottomPullRaw: seededBottomPullRaw, mapHandoff: false, grip: Boolean(grip), speed: 0,
        cardSwipe: Boolean(target.closest('.live-field-task')),
        horizontalSurface,
        caughtRebound: reboundActive,
        cssBlocksVertical,
        startTarget: target,
        startLabel: target.closest<HTMLLabelElement>('label') };
      if (touch) {
        drag.touchTarget = target;
        if (target !== sheet) {
          target.addEventListener('touchmove', detachedTouchMove, { passive: false });
          target.addEventListener('touchend', touchEnd, { passive: false });
          target.addEventListener('touchcancel', touchCancel, { passive: true });
        }
      }
    }

    function updateOffsetStyle(offset: number) {
      // Normal vertical scrolling fires move() with offset === 0 on every frame.
      // Skipping the no-op style write prevents --field-sheet-offset invalidation
      // and the backdrop-filter recomposite that would otherwise cost a frame.
      if (offset === lastOffset) return;
      lastOffset = offset;
      sheet.style.setProperty('--field-sheet-offset', `${offset}px`);
      const bd = backdropEl();
      if (bd) bd.style.setProperty('--field-backdrop-opacity', `${fieldSheetBackdropOpacity(offset, sheetHeight || sheet.offsetHeight)}`);
    }

    function resumeCaughtRebound() {
      // A press that caught an in-flight rebound but never became a drag must
      // restart the spring so the content is never left displaced indefinitely.
      if (reboundFrame === 0 && overscrollTargetEl().dataset.sheetOverscroll === 'active') {
        startRebound(0);
      }
    }

    function resolveAxis(event: Event, dx: number, dy: number): boolean {
      if (!drag) return false;
      // A goods row or card that already follows the finger sideways keeps the rest of this press.
      if (drag.startTarget.closest('[data-swiping="true"]')) {
        clearDrag();
        resumeCaughtRebound();
        return false;
      }
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);
      // Carousels, tab strips, and swipeable cards need tight horizontal yield;
      // elsewhere (e.g. right-side price/quantity buttons under a thumb arc),
      // only abandon once horizontal travel is unmistakable.
      const horizontalAbort = drag.horizontalSurface
        ? absDx > 10 && absDx > absDy * 1.1
        : absDx > 28 && absDx > absDy * 1.8;
      if (horizontalAbort) {
        clearDrag();
        resumeCaughtRebound();
        return false;
      }
      const minVerticalRatio = drag.horizontalSurface ? 1.2 : 0.9;
      if (absDy < drag.startDistance || absDy < absDx * minVerticalRatio) return false;
      if (dy > 0 && drag.keyboardInput) {
        const input = drag.keyboardInput;
        clearDrag();
        suppressClickUntil = event.timeStamp + 400;
        if (event.cancelable) event.preventDefault();
        input.blur();
        return false;
      }
      if (!event.cancelable && !drag.cssBlocksVertical) { clearDrag(); resumeCaughtRebound(); return false; }
      // A moving sheet can still render the high layout while its body is
      // fading. Catch the drawer itself before assigning a high-body scroll.
      const catchMap = sheet.dataset.sheetMotion === 'settling' || sheet.dataset.sheetMotion === 'closing';
      drag.axis = 'vertical';
      drag.moving = true;
      sheet.dataset.sheetMotion = 'dragging';
      if (event instanceof PointerEvent) {
        try { sheet.setPointerCapture(event.pointerId); } catch { /* lost pointer */ }
      }
      // Map handoff is deferred until the finger actually reaches the drawer.
      // Grip always owns the whole drag — including Google Maps' high top bar.
      // Low / middle previews own the whole drag from the first frame.
      if (map && freeMapSheet()) {
        // A free drawer scrolls its content at every parked height. The grip
        // (and a caught motion) always drives the drawer; a body drag also
        // drives the drawer immediately when nothing can scroll OR when pulling
        // down from scrollTop <= 0 so frame 1 never swallows drawer travel.
        const scroller = activeScroller();
        const scrollable = scroller.scrollHeight > scroller.clientHeight + 1;
        const pullingDownAtTop = dy > 0 && scroller.scrollTop <= 0;
        if (drag.grip || catchMap || !scrollable || pullingDownAtTop) {
          drag.mapHandoff = true;
          if (!drag.grip && !catchMap && scrollable && pullingDownAtTop) {
            drag.handoffStartY = drag.start.y;
          }
          map.begin(drag.start);
        }
      } else if (map) {
        const scroller = activeScroller();
        const scrollable = scroller.scrollHeight > scroller.clientHeight + 1;
        const pullingDownAtTop = dy > 0 && scroller.scrollTop <= 0;
        if (drag.grip || catchMap || sheet.dataset.mapLevel !== 'high' || !scrollable || pullingDownAtTop) {
          drag.mapHandoff = true;
          if (!drag.grip && !catchMap && sheet.dataset.mapLevel === 'high' && scrollable && pullingDownAtTop) {
            drag.handoffStartY = drag.start.y;
          }
          map.begin(drag.start);
        }
      }
      return true;
    }

    function move(event: Event, id: number, point: Point) {
      if (!drag || drag.id !== id) return;
      if (latest.current.disabled) { cancel(); return; }
      const dx = point.x - drag.start.x;
      const dy = point.y - drag.start.y;
      const wasPending = drag.axis === 'pending';
      // Settings sheets own vertical scrolling natively; only intercept a clean
      // downward pull-to-dismiss at the top of the sheet. Everything else
      // (upward, horizontal, mid-list) yields to the browser compositor.
      // Desktop mouse drags have no compositor scroll to yield to, so they
      // stay on the manual scrollTop + glide path below.
      if (Boolean(latest.current.options?.nativeScroll && drag.touchTarget)) {
        const scroller = activeScroller();
        if (wasPending) {
          if (scroller.scrollTop > 1) { clearDrag(); resumeCaughtRebound(); return; }
          // Wait for meaningful movement before deciding direction — finger
          // jitter in the 1–2px range must not abandon a potential pull.
          if (Math.abs(dy) < drag.startDistance && Math.abs(dx) < 10) return;
          if (!(dy > 0 && Math.abs(dy) >= Math.abs(dx) * 1.2 && event.cancelable)) {
            clearDrag(); resumeCaughtRebound(); return;
          }
          event.preventDefault();
          drag.axis = 'vertical';
          drag.moving = true;
          sheet.dataset.sheetMotion = 'dragging';
          drag.last = point;
          return;
        }
        if (event.cancelable) event.preventDefault();
        const stepY = point.y - drag.last.y;
        const dt = Math.max(0, point.at - drag.last.at);
        if (dt > 0) drag.speed = fieldListDragVelocity(drag.speed, point.y - drag.last.y, dt);
        drag.last = point;
        const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        // Same Zone 1 ↔ Zone 2 math as the manual path so an upward reversal
        // past the start point hands travel back to the scroller instead of
        // stalling at offset 0 and suddenly gliding on release.
        const result = fieldSheetApplyStep({ offset: drag.offset, scrollTop: scroller.scrollTop, bottomPullRaw: drag.bottomPullRaw },
          stepY, maxScroll, true);
        drag.offset = result.offset;
        drag.bottomPullRaw = result.bottomPullRaw;
        scroller.scrollTop = result.scrollTop;
        updateOffsetStyle(drag.offset);
        setBottomPull(drag.bottomPullRaw);
        return;
      }
      if (wasPending) { if (!resolveAxis(event, dx, dy)) return; }

      if (!event.cancelable && !drag.cssBlocksVertical) { cancel(event.timeStamp); return; }
      if (event.cancelable) event.preventDefault();

      // First frame after locking vertical for non-map/body scroll: strip only
      // the tap-slop already crossed so we neither pop by startDistance nor
      // swallow real travel past the threshold. Map handoff owns its own travel
      // math via map.begin(drag.start).
      if (wasPending && !drag.mapHandoff) {
        const slop = Math.min(Math.abs(dy), drag.startDistance);
        drag.last = { x: point.x, y: drag.start.y + Math.sign(dy) * slop, at: drag.start.at };
      }

      let stepY = point.y - drag.last.y;
      const dt = Math.max(0, point.at - drag.last.at);
      if (dt > 0) drag.speed = fieldListDragVelocity(drag.speed, point.y - drag.last.y, dt);
      const prevAt = drag.last.at;
      drag.last = point;

      // For low / middle map preview, the map owns the whole drag at once.
      // On a high-level map sheet, a body drag that handed off to the map can
      // reverse back up past the handoff point — give control back to the
      // scroller so Zone 2 scrolling resumes without releasing the finger.
      const scroller = activeScroller();
      if (drag.mapHandoff && map) {
        const handoffY = drag.handoffStartY;
        // Only a high-body handoff has a crossing point. Check it before
        // reading layout so ordinary map moves never force a header reflow.
        // A free drawer only records a crossing point when its content was
        // scrollable at rest; the motion lock stretches the sheet to the high
        // stop meanwhile, so its live scrollHeight is not re-checked here.
        if (handoffY === undefined || point.y >= handoffY
          || (!freeMapSheet() && scroller.scrollHeight <= scroller.clientHeight)) {
          map.move(point);
          return;
        }
        stepY = point.y - handoffY;
        // Synchronously returns the drawer to its resting stop + clears rAF:
        // 'high', or for a free drawer its current parking height.
        map.suspend();
        sheet.dataset.sheetMotion = 'dragging';
        drag.mapHandoff = false;
        drag.handoffStartY = undefined;
        // Fall through to Zone 2 scrolling with the remaining upward step.
      }

      // Grip on a non-map sheet drives dismiss offset directly: downward 1:1,
      // upward a soft rubber-band — regardless of scrollTop, so a grip pull
      // never fights the content scroller.
      if (drag.grip && !map) {
        drag.offset = fieldSheetDragOffset(dy);
        updateOffsetStyle(drag.offset);
        setBottomPull(0);
        return;
      }

      // High-map sheets grow the drawer when the finger moves down past scrollTop 0,
      // so they never accept a dismiss offset — map handoff replaces Zone 1 instead.
      const offsetCapacity = !map;
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const result = fieldSheetApplyStep({ offset: drag.offset, scrollTop: scroller.scrollTop, bottomPullRaw: drag.bottomPullRaw },
        stepY, maxScroll, offsetCapacity);
      drag.offset = result.offset;
      drag.bottomPullRaw = result.bottomPullRaw;
      scroller.scrollTop = result.scrollTop;
      updateOffsetStyle(drag.offset);
      setBottomPull(drag.bottomPullRaw);
      if (map && result.leftoverDown > 0) {
        // The finger has crossed scrollTop 0 in a high-level map sheet; hand off to the map.
        // Begin from the crossing point (y - leftoverDown, prevAt) so the full
        // leftoverDown travel is preserved in the very first handoff frame
        // instead of being discarded as travel=0.
        const crossingY = point.y - result.leftoverDown;
        drag.mapHandoff = true;
        drag.handoffStartY = crossingY;
        map.begin({ y: crossingY, at: prevAt });
        map.move(point);
      }
    }

    function settleDismiss(at: number, dismiss: boolean, velocity: number, fromRest: boolean) {
      if (dismiss && latest.current.options?.beforeClose?.() === false) dismiss = false;
      suppressClickUntil = at + 400;
      if (dismiss && releaseTimer !== undefined && sheet.dataset.sheetMotion === 'closing') return;
      clearTimeout(releaseTimer);
      releaseTimer = undefined;
      // settle moves the sheet to an absolute offset — invalidate the cached
      // skip so the next drag writes the new baseline.
      lastOffset = null;
      const reduced = reducedMotion();
      const currentOffset = parseFloat(sheet.style.getPropertyValue('--field-sheet-offset') || '0') || 0;
      // Prefer the live height so Escape or backdrop close after dynamically
      // expanded content always slides the whole sheet offscreen; fall back to
      // the cached per-drag height only when the sheet has been detached.
      const liveHeight = sheet.offsetHeight || sheetHeight;
      const targetOffset = dismiss ? liveHeight + 28 : 0;
      const remaining = Math.abs(targetOffset - currentOffset);
      const duration = reduced ? 0 : fieldSheetReleaseDuration(remaining, velocity, dismiss);
      const bd = backdropEl();

      if (dismiss && duration === 0) {
        const accepted = !latest.current.disabled && latest.current.close() !== false;
        if (accepted) {
          // Freeze the sheet off-screen until unmount — mirrors the map path's
          // zero-flash handoff so a reduced-motion close is seamless too.
          sheet.style.opacity = '0';
          sheet.style.pointerEvents = 'none';
        } else {
          sheet.dataset.sheetMotion = 'rest';
          cleanupNonMapStyles();
        }
        return;
      }

      if (dismiss && fromRest) {
        sheet.style.setProperty('--field-sheet-offset', '0px');
        sheet.dataset.sheetMotion = 'dragging';
        void sheet.offsetHeight;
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
        if (dismiss) {
          const accepted = !latest.current.disabled && latest.current.close() !== false;
          if (accepted) {
            // Keep the sheet hidden off-screen until React unmounts it — the
            // CSS closing transition already parked it at the dismiss offset,
            // so clearing those vars here would flash it back to rest.
            sheet.style.opacity = '0';
            sheet.style.pointerEvents = 'none';
          } else {
            // Refused dismissal: smoothly restore the sheet instead of leaving
            // it stuck at the dismiss offset with opacity collapsed.
            settleDismiss(performance.now(), false, 0, false);
          }
        } else {
          sheet.dataset.sheetMotion = 'rest';
          cleanupNonMapStyles();
        }
      }, duration);
    }

    function startGlide(speed: number) {
      const scroller = activeScroller();
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (!speed || reducedMotion() || maxScroll <= 0) return;
      stopGlide();
      const start = scroller.scrollTop;
      const height = Math.max(1, scroller.clientHeight);
      let began: number | null = null;
      const tick = (now: number) => {
        if (began === null) began = now;
        const elapsed = now - began;
        const next = fieldListGlide(speed, height, elapsed);
        const target = start - next.travel;
        scroller.scrollTop = Math.max(0, Math.min(maxScroll, target));
        if (target > maxScroll && Math.abs(next.speed) >= .2) { glideFrame = 0; startRebound(next.speed); return; }
        if (target < 0) { glideFrame = 0; return; }
        if (next.done) { glideFrame = 0; return; }
        glideFrame = requestAnimationFrame(tick);
      };
      glideFrame = requestAnimationFrame(tick);
    }

    function startRebound(speed: number) {
      // Signed convention matches fieldListRebound: negative = finger still moving
      // up into bottom overscroll, positive = finger reversing back toward rest.
      if (reducedMotion()) { setBottomPull(0); return; }
      stopRebound();
      const target = overscrollTargetEl();
      const transform = target.style.transform;
      const match = /translate3d\(0,\s*(-?\d+(?:\.\d+)?)px/.exec(transform);
      const initial = match ? parseFloat(match[1]) : 0;
      if (!initial && !speed) { setBottomPull(0); return; }
      let began: number | null = null;
      const tick = (now: number) => {
        if (began === null) began = now;
        const elapsed = now - began;
        const next = fieldListRebound(initial, speed, elapsed);
        if (Math.abs(next) < .15 && elapsed > 16) {
          reboundFrame = 0;
          setBottomPull(0);
          return;
        }
        target.style.transform = `translate3d(0, ${next.toFixed(2)}px, 0)`;
        target.style.willChange = 'transform';
        target.dataset.sheetOverscroll = 'active';
        reboundFrame = requestAnimationFrame(tick);
      };
      reboundFrame = requestAnimationFrame(tick);
    }

    function finish(id: number, point: Point) {
      if (!drag || drag.id !== id) return;
      if (latest.current.disabled) { cancel(point.at); return; }
      const ended = drag;
      clearDrag();
      if (!ended.moving) { resumeCaughtRebound(); return; }
      // Any intentional drag release must suppress the synthetic click so taps
      // that began on +/- or booth-note buttons never activate on release.
      suppressClickUntil = point.at + 400;
      suppressedLabel = ended.startLabel;
      if (map && ended.mapHandoff) {
        map.release(point);
        // Clear any zone-2 overscroll residue from before handoff, which should
        // not persist after a map-driven release animation.
        setBottomPull(0);
        return;
      }
      const velocity = fieldListReleaseVelocity(ended.speed, Math.max(0, point.at - ended.last.at));
      // Downward velocity (finger moving down) is positive — matches dismiss math.
      if (ended.offset !== 0) {
        setBottomPull(0);
        const willDismiss = ended.offset > 0 && !latest.current.disabled && !map
          && shouldDismissFieldSheet(ended.offset, velocity, sheet.offsetHeight);
        settleDismiss(point.at, willDismiss, velocity, false);
        return;
      }
      if (ended.bottomPullRaw < 0) {
        // Signed velocity is preserved so an overshoot continues naturally.
        startRebound(velocity);
        // Zone 3 release has no CSS transform to animate; clear any dragging state.
        sheet.dataset.sheetMotion = 'rest';
        sheet.style.removeProperty('--field-sheet-offset');
        sheet.style.removeProperty('--field-sheet-release-ms');
        const bd = backdropEl();
        if (bd) {
          bd.style.removeProperty('--field-backdrop-opacity');
          bd.style.removeProperty('--field-sheet-release-ms');
        }
        return;
      }
      // Zone 2: inertial momentum glide. Velocity sign already matches
      // fieldListGlide (negative = finger moved up, so content glides down).
      sheet.dataset.sheetMotion = 'rest';
      sheet.style.removeProperty('--field-sheet-offset');
      sheet.style.removeProperty('--field-sheet-release-ms');
      const bd = backdropEl();
      if (bd) {
        bd.style.removeProperty('--field-backdrop-opacity');
        bd.style.removeProperty('--field-sheet-release-ms');
      }
      if (Math.abs(velocity) >= .18) startGlide(velocity);
    }

    function cancel(at = performance.now()) {
      if (map && drag?.mapHandoff) {
        suppressClickUntil = at + 400;
        map.cancel();
      } else if (drag?.moving) {
        const bottomPulled = drag.bottomPullRaw < 0;
        // Settle any non-zero offset: positive dismiss offsets settle back to 0,
        // negative upward-grip rubber-band offsets also need to settle cleanly.
        if (drag.offset !== 0) settleDismiss(at, false, 0, false);
        else {
          sheet.dataset.sheetMotion = 'rest';
          // Clean offset + backdrop styles but keep the inline transform in place
          // so startRebound can animate from the live bottom overscroll position.
          sheet.style.removeProperty('--field-sheet-offset');
          sheet.style.removeProperty('--field-sheet-release-ms');
          const bd = backdropEl();
          if (bd) {
            bd.style.removeProperty('--field-backdrop-opacity');
            bd.style.removeProperty('--field-sheet-release-ms');
            delete bd.dataset.sheetClosing;
          }
          if (bottomPulled) startRebound(0);
          else setBottomPull(0);
        }
      } else if (drag && !drag.moving) {
        resumeCaughtRebound();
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
      if (map) { clearDrag(); stopReleaseAnimations(); setBottomPull(0); map.suspend(); }
      else cancel();
    }
    function visibilityChange() { if (document.hidden) suspend(); }
    function click(event: MouseEvent) {
      // A nearly transparent operation area must also swallow synthetic and
      // keyboard-forwarded clicks — CSS pointer-events:none handles pointer
      // taps, but Enter/Space on a focused invisible button still dispatches
      // a click without a pointer path.
      if (sheet.dataset.mapBodyHidden === 'true' && event.target instanceof Element
        && event.target.closest('.field-sheet-content, .field-detail-estimate')) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.timeStamp > suppressClickUntil) return;
      // Pointer compat click after a touch/mouse drag release always carries
      // detail > 0 — suppress unconditionally. A detail === 0 click only comes
      // from the browser forwarding a tap on a <label> to its control (or from
      // assistive tech). Only suppress when it's clearly the former: the drag
      // started on a label and the click lands on that label's content.
      const label = suppressedLabel;
      const target = event.target instanceof Node ? event.target : null;
      const shouldSuppress = event.detail > 0
        || (event.detail === 0 && label !== null && target !== null
          && (label.contains(target) || label.control === target));
      if (!shouldSuppress) return;
      suppressClickUntil = 0;
      suppressedLabel = null;
      event.preventDefault();
      event.stopPropagation();
    }
    function keyboardReset() {
      // Keyboard activation (Enter / Space on buttons, labels) must never be
      // blocked — clear any lingering post-drag click suppression on keydown.
      suppressClickUntil = 0;
      suppressedLabel = null;
    }

    controller.current = map ? {
      sync(next) {
        stopReleaseAnimations();
        setBottomPull(0);
        map.sync(next);
      },
      settle(next, after) {
        clearDrag();
        stopReleaseAnimations();
        setBottomPull(0);
        map.settle(next, after);
      },
      refreshMode() {
        map.refreshMode();
      },
    } : {
      sync: () => {},
      settle(next: MapSheetDestination) {
        if (next === 'closed') {
          const fromRest = !drag?.moving && (!sheet.dataset.sheetMotion || sheet.dataset.sheetMotion === 'rest');
          clearDrag();
          stopReleaseAnimations();
          setBottomPull(0);
          settleDismiss(performance.now(), true, 0, fromRest);
          return;
        }
        // Any non-close settle (typically 'high' from a focusin on the search
        // input) cancels an in-flight close animation and smoothly returns the
        // sheet to rest, so tapping back into the search bar mid-dismissal
        // keeps the results visible instead of racing the release timer.
        if (releaseTimer !== undefined || sheet.dataset.sheetMotion === 'closing') {
          clearTimeout(releaseTimer);
          releaseTimer = undefined;
          clearDrag();
          stopReleaseAnimations();
          setBottomPull(0);
          settleDismiss(performance.now(), false, 0, false);
        }
      },
    };
    sheet.addEventListener('pointerdown', pointerDown);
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
    sheet.addEventListener('keydown', keyboardReset, true);
    return () => {
      clearDrag();
      controller.current = null;
      map?.destroy();
      clearTimeout(releaseTimer);
      releaseTimer = undefined;
      stopReleaseAnimations();
      if (map) setBottomPull(0);
      else cleanupNonMapStyles();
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
      sheet.removeEventListener('keydown', keyboardReset, true);
    };
  }, [panel, mapEnabled]);

  useLayoutEffect(() => {
    if (options?.mapSheet) controller.current?.sync(options.mapSheet.level);
  }, [options?.mapSheet?.level]);
  // Toggling the drag mode on an open drawer re-aligns it (snap ↔ free).
  useLayoutEffect(() => {
    controller.current?.refreshMode?.();
  }, [options?.mapSheet?.free]);
  return useCallback((next: MapSheetDestination, after?: () => void) => {
    if (!latest.current.disabled) controller.current?.settle(next, after);
  }, []);
}
