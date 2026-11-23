import { fieldListDragVelocity, fieldListReleaseVelocity } from '../lib/field-list-pull.ts';
import { mapSheetDestination, mapSheetDismissOpacity, mapSheetLaunchSpeed, mapSheetRubberBandHeight, mapSheetSettle, type MapSheetDestination, type MapSheetLevel, type MapSheetStops } from '../lib/field-map-sheet-motion.ts';

export type MapSheetOptions = { level: MapSheetLevel; onLevel: (level: MapSheetLevel) => void };
type Point = { y: number; at: number };

export function createMapSheetDrag(sheet: HTMLElement, options: () => MapSheetOptions, close: () => boolean | void) {
  const backdrop = sheet.parentElement!;
  const page = sheet.closest<HTMLElement>('.live-field-page');
  function measureStop(level: MapSheetLevel) {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = `position:absolute;inset:0 auto auto 0;width:0;height:var(--map-sheet-${level}-height);visibility:hidden;pointer-events:none`;
    backdrop.append(probe);
    return probe;
  }
  const probes = { low: measureStop('low'), middle: measureStop('middle'), high: measureStop('high') };
  function stops(): MapSheetStops {
    return { low: probes.low.getBoundingClientRect().height, middle: probes.middle.getBoundingClientRect().height,
      high: probes.high.getBoundingClientRect().height };
  }

  let frame = 0;
  let destination: { target: MapSheetDestination; changingLevel: boolean } | undefined;
  let onSettled: (() => void) | undefined;
  let level = options().level;
  let displayedLevel = level;
  let visibleHeight: number | undefined;
  let deferredPresent: MapSheetLevel | 'closed' | undefined;
  let pendingUnlockLevel: MapSheetLevel | undefined;
  let pendingUnlockAfter: (() => void) | undefined;
  let lockedHigh: number | null = null;
  let drag: { from: number; stops: MapSheetStops; last: Point; velocity: number; start: Point; launch: number; launchAt: number } | undefined;

  function cameraControls(): HTMLElement | null {
    return page && typeof page.querySelector === 'function'
      ? page.querySelector<HTMLElement>('.field-map-camera-controls') : null;
  }

  function present(next: MapSheetLevel) {
    if (displayedLevel === next) return;
    displayedLevel = next;
    options().onLevel(next);
  }

  function lockHeight(high: number) {
    if (lockedHigh === null) {
      const controls = cameraControls();
      if (controls) {
        controls.dataset.sheetMoving = 'true';
        controls.style.willChange = 'transform';
      }
      sheet.style.willChange = 'transform';
    }
    // Refresh the layout-locked height whenever the high anchor changes so a
    // viewport resize (safe-area shift, orientation change) does not freeze an
    // out-of-date height mid-drag or mid-settle.
    if (lockedHigh !== high) {
      sheet.style.setProperty('--map-sheet-motion-height', `${high}px`);
      lockedHigh = high;
    }
  }
  function unlockHeight() {
    lockedHigh = null;
    sheet.style.removeProperty('--map-sheet-motion-height');
    sheet.style.removeProperty('--field-sheet-offset');
    sheet.style.removeProperty('transform');
    sheet.style.removeProperty('opacity');
    sheet.style.removeProperty('will-change');
    sheet.style.removeProperty('pointer-events');
    const controls = cameraControls();
    if (controls) {
      delete controls.dataset.sheetMoving;
      controls.style.removeProperty('transform');
      controls.style.removeProperty('will-change');
    }
  }

  function paint(height: number, anchors: MapSheetStops) {
    visibleHeight = height;
    lockHeight(anchors.high);
    // Compositor-only motion: translate the visible top edge relative to the
    // layout-locked box, so no layout or style recalc happens per frame.
    const translateY = anchors.high - height;
    sheet.style.transform = `translate3d(0, ${translateY}px, 0)`;
    const opacity = mapSheetDismissOpacity(height, anchors.low);
    if (opacity < 1) sheet.style.opacity = String(opacity);
    else sheet.style.removeProperty('opacity');
    // Move the camera controls with the sheet's visible top; CSS pins them to
    // bottom:10px while data-sheet-moving is set.
    const controls = cameraControls();
    if (controls) controls.style.transform = `translate3d(0, ${-Math.max(0, height)}px, 0)`;
  }

  function reset() {
    visibleHeight = undefined;
    unlockHeight();
    sheet.dataset.sheetMotion = 'rest';
  }

  function settle(next: MapSheetDestination, speed = 0, opening = false, after?: () => void, immediate = false) {
    const changingLevel = !opening && next !== 'closed' && (next !== level || (destination?.target === next && destination.changingLevel));
    const anchors = stops();
    const start = opening ? 0 : visibleHeight ?? sheet.getBoundingClientRect().height;
    const target = next === 'closed' ? 0 : anchors[next];
    cancelAnimationFrame(frame);
    drag = undefined;
    onSettled = after;

    // Decide whether to present the new level immediately. Only transitions
    // that need compact-level hidden sections visible (low → middle, low → high)
    // commit the React state now. Everything else defers until finish().
    const wantsPresent = next !== 'closed';
    const needsEarlyPresent = wantsPresent && displayedLevel === 'low' && next !== 'low';
    if (wantsPresent) {
      if (needsEarlyPresent) { present(next); deferredPresent = undefined; }
      else deferredPresent = next;
      level = next;
      if (next !== 'high') sheet.scrollTop = 0;
    } else {
      deferredPresent = 'closed';
    }

    sheet.dataset.sheetMotion = next === 'closed' ? 'closing' : 'settling';
    destination = { target: next, changingLevel };

    const finish = () => {
      destination = undefined;
      if (next === 'closed') {
        deferredPresent = undefined;
        // Ask whether the dismissal is accepted BEFORE committing the hidden
        // off-screen lock. A refused close must leave the sheet visible and
        // interactive — a refused map dismissal would otherwise freeze the
        // sheet invisible with the map stuck inert behind it.
        const accepted = close() !== false;
        if (!accepted) {
          sheet.style.removeProperty('pointer-events');
          sheet.style.removeProperty('opacity');
          settle(level);
          return;
        }
        // Keep the sheet GPU-locked at height 0 so React's unmount is the only
        // visual change; releasing transform/opacity here would flash the sheet
        // back to the previous resting height for one paint before unmount.
        paint(0, anchors);
        sheet.style.opacity = '0';
        sheet.style.pointerEvents = 'none';
        sheet.dataset.sheetMotion = 'closing';
        page?.style.setProperty('--live-field-map-sheet-height', '0px');
        // Camera controls track the sheet's bottom via dataset.sheetMoving +
        // translate3d; clear them AFTER the page height var is 0 so the +/−
        // buttons line up at exact subpixel through the handoff.
        const controls = cameraControls();
        if (controls) {
          delete controls.dataset.sheetMoving;
          controls.style.removeProperty('transform');
          controls.style.removeProperty('will-change');
        }
        if (after) frame = requestAnimationFrame(() => { onSettled = undefined; after(); });
        return;
      }
      const applyDeferred = deferredPresent && deferredPresent !== 'closed' ? deferredPresent : undefined;
      deferredPresent = undefined;
      // Present (which calls React's onLevel setter) BEFORE touching the
      // data attribute — a synchronous test mock may update dataset.mapLevel
      // inside onLevel, which is exactly the hand-off we want to detect.
      if (applyDeferred) present(applyDeferred);
      const resting = anchors[level];
      page?.style.setProperty('--live-field-map-sheet-height', `${resting}px`);
      // If no deferred present is pending, or the mock/async pipeline has
      // already committed the new level, unlock immediately. Otherwise keep
      // the GPU frame painted at the target height and let sync() (driven by
      // React's useLayoutEffect after commit) release the lock in a single
      // atomic frame with zero intermediate paint.
      if (!applyDeferred || sheet.dataset.mapLevel === level) {
        reset();
        if (after) frame = requestAnimationFrame(() => { onSettled = undefined; after(); });
      } else {
        paint(resting, anchors);
        pendingUnlockLevel = level;
        pendingUnlockAfter = after;
      }
    };

    if (immediate || Math.abs(start - target) < 1 || matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }
    const motion = mapSheetSettle(start, target, speed, changingLevel);
    // Paint the starting frame so the browser renders from the right place
    // before the first rAF tick. The clock itself starts on the first callback
    // so the elapsed time aligns with real vsync, eliminating frame-0 skip.
    paint(start, anchors);
    let began: number | null = null;
    const tick = (now: number) => {
      if (began === null) began = now;
      const elapsed = now - began;
      if (elapsed >= motion.duration) { finish(); return; }
      paint(motion.heightAt(elapsed), anchors);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function begin(start: Point) {
    cancelAnimationFrame(frame);
    // A grab reclaims the sheet: discard any deferred unlock bookkeeping so
    // a stale sync() can't yank the height out from under the finger.
    pendingUnlockLevel = undefined;
    pendingUnlockAfter = undefined;
    // Clear any close-hidden pointer-events state so this grab lands normally.
    sheet.style.removeProperty('pointer-events');
    const from = visibleHeight ?? sheet.getBoundingClientRect().height;
    const anchors = stops();
    if (destination) {
      const levels: MapSheetLevel[] = ['low', 'middle', 'high'];
      level = levels.reduce((near, next) => Math.abs(from - anchors[next]) < Math.abs(from - anchors[near]) ? next : near);
    }
    // A caught in-flight settle may have deferred a present; now that the finger
    // owns the sheet, pin level to the physical layout nearest the finger.
    if (deferredPresent && deferredPresent !== 'closed') present(deferredPresent === level ? deferredPresent : level);
    deferredPresent = undefined;
    destination = undefined;
    onSettled = undefined;
    drag = { from, stops: anchors, last: start, velocity: 0, start, launch: 0, launchAt: start.at };
    sheet.dataset.sheetMotion = 'dragging';
    lockHeight(anchors.high);
    paint(from, anchors);
  }
  function move(point: Point) {
    if (!drag) return;
    const travel = drag.start.y - point.y;
    const height = mapSheetRubberBandHeight(drag.from + travel, drag.stops.high);
    if (point.at > drag.last.at) {
      const dt = point.at - drag.last.at;
      const delta = drag.last.y - point.y;
      drag.velocity = drag.last === drag.start && dt < 90
        ? delta / Math.max(14, dt) : fieldListDragVelocity(drag.velocity, delta, dt);
      if (dt >= 52 || (drag.launch * delta < 0 && Math.abs(delta) >= 3)) drag.launch = 0;
      if (point.at - drag.start.at <= 80 && Math.abs(travel) >= 18 && Math.abs(drag.velocity) > Math.abs(drag.launch)) {
        drag.launch = drag.velocity;
        drag.launchAt = point.at;
      }
      drag.last = point;
    }
    paint(height, drag.stops);
  }
  function release(point: Point) {
    if (!drag) return;
    if (point.y !== drag.last.y) move(point);
    const idle = point.at - drag.last.at;
    const speed = fieldListReleaseVelocity(drag.velocity, idle);
    const launch = mapSheetLaunchSpeed(drag.launch, point.at - drag.launchAt, idle, speed);
    const next = mapSheetDestination(level, drag.stops, visibleHeight ?? drag.from, drag.start.y - point.y, speed, launch);
    settle(next, speed);
  }
  let lastStops = stops();
  function resize() {
    const next = stops();
    if (next.low === lastStops.low && next.middle === lastStops.middle && next.high === lastStops.high) return;
    lastStops = next;
    if (drag) {
      const height = Math.min(visibleHeight ?? drag.from, next.high);
      drag.stops = next;
      drag.from = height - (drag.start.y - drag.last.y);
      paint(height, next);
    } else if (destination) settle(destination.target, 0, false, onSettled);
  }
  const observer = new ResizeObserver(resize);
  for (const probe of Object.values(probes)) observer.observe(probe);
  settle(level, 0, true);
  return {
    begin, move, release,
    settle: (next: MapSheetDestination, after?: () => void) => settle(next, 0, false, after),
    sync(next: MapSheetLevel) {
      // React just committed the deferred level; release the GPU lock before
      // the browser paints the new render so the handoff is a single frame.
      if (pendingUnlockLevel === next) {
        pendingUnlockLevel = undefined;
        const after = pendingUnlockAfter;
        pendingUnlockAfter = undefined;
        const anchors = stops();
        page?.style.setProperty('--live-field-map-sheet-height', `${anchors[next]}px`);
        reset();
        if (after) frame = requestAnimationFrame(() => { onSettled = undefined; after(); });
        return;
      }
      if (next !== displayedLevel) settle(next);
    },
    cancel: () => settle(level),
    suspend() {
      if (drag || destination) settle(destination?.target ?? level, 0, false, onSettled, true);
    },
    destroy() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const probe of Object.values(probes)) probe.remove();
      pendingUnlockLevel = undefined;
      pendingUnlockAfter = undefined;
      reset();
      delete sheet.dataset.sheetMotion;
    },
  };
}
