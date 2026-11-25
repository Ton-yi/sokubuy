import { fieldListDragVelocity, fieldListReleaseVelocity } from '../lib/field-list-pull.ts';
import { mapSheetDestination, mapSheetDismissOpacity, mapSheetExpandProgress, mapSheetLaunchSpeed, mapSheetRubberBandHeight, mapSheetSettle, type MapSheetDestination, type MapSheetLevel, type MapSheetSettleMode, type MapSheetStops } from '../lib/field-map-sheet-motion.ts';

export type MapSheetOptions = { level: MapSheetLevel; onLevel: (level: MapSheetLevel) => void };
type Point = { y: number; at: number };

// CSS `cubic-bezier(0.22, 1, 0.36, 1)` — the enter-full-reveal keyframe's
// timing function. Given a linear time ratio t ∈ [0, 1] we solve x(u) = t
// with 4 Newton-Raphson iterations and return y(u), i.e. the actual opacity
// the keyframe is painting right now. Letting the finger reverse-pull mid-
// reveal use this exact value avoids a snap when we hand the fade back to
// --map-sheet-expand.
function easeRevealProgress(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const x1 = 0.22, y1 = 1, x2 = 0.36, y2 = 1;
  const xOf = (u: number) => 3 * (1 - u) ** 2 * u * x1 + 3 * (1 - u) * u * u * x2 + u ** 3;
  const dxOf = (u: number) => 3 * (1 - u) ** 2 * x1 + 6 * (1 - u) * u * (x2 - x1) + 3 * u * u * (1 - x2);
  let u = t;
  for (let i = 0; i < 4; i++) {
    const dx = dxOf(u);
    if (dx === 0) break;
    u -= (xOf(u) - t) / dx;
  }
  return 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u * u * y2 + u ** 3;
}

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
  let destination: { target: MapSheetDestination; changingLevel: boolean; opening: boolean } | undefined;
  let onSettled: (() => void) | undefined;
  let level = options().level;
  let displayedLevel = level;
  let visibleHeight: number | undefined;
  let deferredPresent: MapSheetLevel | 'closed' | undefined;
  let pendingUnlockLevel: MapSheetLevel | undefined;
  let pendingUnlockAfter: (() => void) | undefined;
  let lockedHigh: number | null = null;
  let expandMode: 'follow' | number = 'follow';
  let lastExpand: number | undefined;
  let suppressMorph = false;
  let morphTimer: ReturnType<typeof setTimeout> | undefined;
  let revealStartedAt: number | undefined;
  let drag: { from: number; stops: MapSheetStops; last: Point; velocity: number; start: Point; launch: number; launchAt: number; expandBias: number; biasOriginY: number; biasMaxTravel: number } | undefined;
  let settleExpandBias = 0;
  // settleProgress at which settleExpandBias was most recently seeded, so the
  // decay runs over the REMAINING settle rather than the whole 0→1 window.
  // Zero for a settle() seed (seeded at frame 0); equal to the current
  // settleProgress when the reveal interrupt reseeds mid-flight.
  let settleBiasOrigin = 0;

  function cameraControls(): HTMLElement | null {
    return page && typeof page.querySelector === 'function'
      ? page.querySelector<HTMLElement>('.field-map-camera-controls') : null;
  }

  function clearMorph() {
    if (morphTimer !== undefined) { clearTimeout(morphTimer); morphTimer = undefined; }
    revealStartedAt = undefined;
    delete sheet.dataset.mapMorph;
  }

  // Cross-low ↔ non-low commits get a brief CSS hook so the final snap can
  // land with a short fade-in rather than popping. Drags suppress it because
  // the continuous --map-sheet-expand already handles their visual blend.
  // For low → non-low, alreadyExpanded picks between two variants: when the
  // release already sat at or past middle (--map-sheet-expand == 1), the
  // non-low-only sections were hidden purely by the layout flip, so
  // enter-full-reveal plays their one-time fade. Otherwise enter-full only
  // animates the core region and lets the continuous expand blend reveal the
  // extras over the settle — avoiding a second fade when height crosses
  // middle mid-flight.
  function markMorph(previous: MapSheetLevel, next: MapSheetLevel, alreadyExpanded = false) {
    if (suppressMorph) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if ((previous === 'low') === (next === 'low')) return;
    const morph = next === 'low' ? 'enter-low' : alreadyExpanded ? 'enter-full-reveal' : 'enter-full';
    sheet.dataset.mapMorph = morph;
    if (morphTimer !== undefined) clearTimeout(morphTimer);
    // Record the reveal's wall-clock start so paint() can hand the current
    // opacity back to the finger if the user reverses below middle while the
    // one-time reveal is still fading in.
    revealStartedAt = morph === 'enter-full-reveal' ? performance.now() : undefined;
    // Must outlive the longer of the two keyframes (enter-full = 155ms) so the
    // attribute survives until the animation finishes.
    morphTimer = setTimeout(clearMorph, 200);
  }

  function present(next: MapSheetLevel, alreadyExpanded = false) {
    if (displayedLevel === next) return;
    const previous = displayedLevel;
    displayedLevel = next;
    options().onLevel(next);
    markMorph(previous, next, alreadyExpanded);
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
    sheet.style.removeProperty('--map-sheet-expand');
    sheet.style.removeProperty('--field-sheet-offset');
    sheet.style.removeProperty('transform');
    sheet.style.removeProperty('opacity');
    sheet.style.removeProperty('will-change');
    sheet.style.removeProperty('pointer-events');
    delete sheet.dataset.mapExpand;
    const controls = cameraControls();
    if (controls) {
      delete controls.dataset.sheetMoving;
      controls.style.removeProperty('transform');
      controls.style.removeProperty('will-change');
    }
  }

  function paint(height: number, anchors: MapSheetStops, settleProgress = 1) {
    visibleHeight = height;
    lockHeight(anchors.high);
    // Compositor-only motion: translate the visible top edge relative to the
    // layout-locked box, so no layout or style recalc happens per frame.
    const translateY = anchors.high - height;
    sheet.style.transform = `translate3d(0, ${translateY}px, 0)`;
    const opacity = mapSheetDismissOpacity(height, anchors.low);
    if (opacity < 1) sheet.style.opacity = String(opacity);
    else sheet.style.removeProperty('opacity');
    // Continuous low ↔ middle/high expand progress drives inner content fade /
    // collapse via CSS. A fixed mode pins it for opening and closing so content
    // doesn't flicker while the sheet's whole height crosses the low anchor.
    let expand: number;
    if (expandMode === 'follow') {
      const raw = mapSheetExpandProgress(height, anchors);
      // Reverse-pulling back below middle while enter-full-reveal is still
      // running would let the reveal's own opacity keyframe fight the live
      // --map-sheet-expand blend on the way down. Hand the opacity back to
      // the finger: clear the one-time reveal hook, and (if mid-drag) seed a
      // decaying bias that starts at the reveal's current progress so expand
      // does not jump above what the reveal already painted.
      if (raw < 0.999 && sheet.dataset.mapMorph === 'enter-full-reveal' && revealStartedAt !== undefined) {
        // Linear time along the 155ms keyframe, bent through cubic-bezier so
        // revealed equals the exact opacity the compositor is painting now.
        const linear = Math.min(1, Math.max(0, (performance.now() - revealStartedAt) / 155));
        const revealed = easeRevealProgress(linear);
        if (drag && revealed < raw) {
          drag.expandBias = revealed - raw;
          // Reseed the 48px decay band at this interruption's Y so travel in
          // either direction (continuing down OR reversing up) is counted
          // from here and the hand-off blends over the next 48px of motion.
          drag.biasOriginY = drag.last.y;
          drag.biasMaxTravel = 0;
        } else if (!drag && revealed < raw) {
          // A programmatic reverse (e.g. ArrowDown fires settle('low') during
          // the 155ms reveal fade-in) has no finger. Seed settleExpandBias so
          // the same frame's expand calculation below hands opacity back to
          // revealed instead of snapping to raw ≈ 1 and then fading out.
          settleExpandBias = Math.min(settleExpandBias, revealed - raw);
          // Anchor the decay to the current settleProgress so the handoff
          // frame itself gets decay === 1 (paints exactly `revealed`) and the
          // remaining span of the settle melts the bias to zero.
          settleBiasOrigin = settleProgress;
        }
        clearMorph();
      }
      // Catching a closing/opening sheet mid-flight leaves lastExpand away from
      // the natural height-driven value. A short decay band keeps the first frame
      // at lastExpand and blends back to raw without ever snapping. For drag the
      // decay is driven by biasMaxTravel measured from biasOriginY, so each
      // seeding point (begin() or a reveal interception) gets its own 48px
      // window that counts motion in either direction. For a settle the decay
      // follows the animation progress so the bias melts over the same curve
      // as the height.
      if (drag && drag.expandBias !== 0) {
        const decay = Math.max(0, 1 - drag.biasMaxTravel / 48);
        expand = Math.min(1, Math.max(0, raw + drag.expandBias * decay));
      } else if (settleExpandBias !== 0) {
        const span = Math.max(0.001, 1 - settleBiasOrigin);
        const decay = Math.max(0, 1 - Math.max(0, settleProgress - settleBiasOrigin) / span);
        expand = Math.min(1, Math.max(0, raw + settleExpandBias * decay));
      } else {
        expand = raw;
      }
    } else {
      expand = expandMode;
    }
    sheet.style.setProperty('--map-sheet-expand', expand.toFixed(4));
    lastExpand = expand;
    // Only mark the sheet as "blending" when expand is actually mid-transition.
    // At rest (low or middle/high) the detail content must not sit on a GPU
    // compositor layer, so heavy scroll stays cheap on dense product tables.
    if (expand < 0.999) sheet.dataset.mapExpand = 'blending';
    else delete sheet.dataset.mapExpand;
    // Move the camera controls with the sheet's visible top; CSS pins them to
    // bottom:10px while data-sheet-moving is set.
    const controls = cameraControls();
    if (controls) controls.style.transform = `translate3d(0, ${-Math.max(0, height)}px, 0)`;
  }

  function reset() {
    visibleHeight = undefined;
    lastExpand = undefined;
    settleExpandBias = 0;
    settleBiasOrigin = 0;
    unlockHeight();
    sheet.dataset.sheetMotion = 'rest';
  }

  function settle(next: MapSheetDestination, speed = 0, opening = false, after?: () => void, immediate = false, retargetOpening = false) {
    const isOpening = opening || retargetOpening;
    const changingLevel = !isOpening && next !== 'closed' && (next !== level || (destination?.target === next && destination.changingLevel));
    const anchors = stops();
    // An initial opening animates from 0; a retargeted opening (resize mid-open)
    // must continue from the current visible height so expand doesn't flash back.
    const start = opening ? 0 : visibleHeight ?? sheet.getBoundingClientRect().height;
    const target = next === 'closed' ? 0 : anchors[next];
    cancelAnimationFrame(frame);
    drag = undefined;
    onSettled = after;
    // Opening pins expand at the target level so content doesn't flicker
    // through the low band on its way up. Closing freezes it at the exact value
    // last painted, so interrupting a middle→low settle mid-fade does not pop
    // --map-sheet-expand back to 1. All other transitions let --map-sheet-expand
    // follow the height so the low ↔ middle/high cross-fade blends with motion.
    expandMode = isOpening
      ? (next === 'low' ? 0 : 1)
      : next === 'closed'
      ? (lastExpand ?? (displayedLevel === 'low' ? 0 : 1))
      : 'follow';

    // In 'follow' mode the paint reads --map-sheet-expand off the current
    // height, but an interrupted motion (close mid-flight, drag release mid-
    // drag) leaves lastExpand away from that natural value. Seed a settle bias
    // so the first frame starts exactly at lastExpand and melts toward raw as
    // settleProgress runs 0 → 1 across the animation.
    if (expandMode === 'follow' && lastExpand !== undefined) {
      const rawStart = mapSheetExpandProgress(start, anchors);
      const diff = lastExpand - rawStart;
      settleExpandBias = Math.abs(diff) < 0.001 ? 0 : diff;
    } else {
      settleExpandBias = 0;
    }
    // Fresh settle: seeded at frame 0, so the bias (if any) decays over the
    // whole span. Mid-flight reveal interrupts re-anchor this on their own.
    settleBiasOrigin = 0;

    // Decide whether to present the new level immediately. Only transitions
    // that need compact-level hidden sections visible (low → middle, low → high)
    // commit the React state now. Everything else defers until finish().
    const wantsPresent = next !== 'closed';
    const needsEarlyPresent = wantsPresent && displayedLevel === 'low' && next !== 'low';
    if (wantsPresent) {
      if (needsEarlyPresent) {
        // alreadyExpanded picks between enter-full (continuous expand blend
        // reveals the extras — no second fade when height crosses middle) and
        // enter-full-reveal (release already sat at/past middle, so the extras
        // get a one-time fade over the layout flip).
        const alreadyExpanded = mapSheetExpandProgress(start, anchors) >= 0.999;
        present(next, alreadyExpanded);
        deferredPresent = undefined;
      }
      else deferredPresent = next;
      level = next;
      if (next !== 'high') sheet.scrollTop = 0;
    } else {
      deferredPresent = 'closed';
    }

    sheet.dataset.sheetMotion = next === 'closed' ? 'closing' : 'settling';
    destination = { target: next, changingLevel, opening: isOpening };

    const finish = () => {
      settleExpandBias = 0;
      settleBiasOrigin = 0;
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

    if (immediate || Math.abs(start - target) < 1 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (immediate) {
        // suspend() paths skip the animation entirely; the morph hook exists to
        // smooth a visible commit, so a soundless jump has nothing to animate.
        const previousSuppress = suppressMorph;
        suppressMorph = true;
        try { finish(); } finally { suppressMorph = previousSuppress; }
      } else {
        // Distance-zero and reduced-motion paths still represent real commits.
        // markMorph owns its own reduced-motion check, so it no-ops there.
        finish();
      }
      return;
    }
    const settleMode: MapSheetSettleMode = isOpening ? 'open' : next === 'closed' ? 'close' : changingLevel ? 'level' : false;
    const motion = mapSheetSettle(start, target, speed, settleMode);
    // Paint the starting frame so the browser renders from the right place
    // before the first rAF tick. The clock itself starts on the first callback
    // so the elapsed time aligns with real vsync, eliminating frame-0 skip.
    // settleProgress=0 on the seed frame so settleExpandBias is applied in
    // full; subsequent ticks pass elapsed/duration so the bias melts smoothly.
    paint(start, anchors, 0);
    let began: number | null = null;
    const tick = (now: number) => {
      if (began === null) began = now;
      const elapsed = now - began;
      if (elapsed >= motion.duration) { finish(); return; }
      paint(motion.heightAt(elapsed), anchors, Math.min(1, elapsed / motion.duration));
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
    // enter-full-reveal is the one-time fade over the just-revealed non-low
    // sections (long drag past middle). Catching the sheet again mid-fade
    // must not pop the animation — let the existing morphTimer run it out,
    // and rely on the next markMorph / suspend / destroy to clear the hook.
    // enter-low / enter-full still clear here because their keyframes animate
    // the whole sheet and a re-grab would otherwise fight the drag paint.
    if (sheet.dataset.mapMorph !== 'enter-full-reveal') clearMorph();
    // Clear any close-hidden pointer-events state so this grab lands normally.
    sheet.style.removeProperty('pointer-events');
    const from = visibleHeight ?? sheet.getBoundingClientRect().height;
    const anchors = stops();
    if (destination) {
      const levels: MapSheetLevel[] = ['low', 'middle', 'high'];
      level = levels.reduce((near, next) => Math.abs(from - anchors[next]) < Math.abs(from - anchors[near]) ? next : near);
    }
    // A caught in-flight settle may have deferred a present; now that the finger
    // owns the sheet, pin level to the physical layout nearest the finger. The
    // finger drives the fade via --map-sheet-expand, so suppress the morph hook.
    suppressMorph = true;
    if (deferredPresent && deferredPresent !== 'closed') present(deferredPresent === level ? deferredPresent : level);
    suppressMorph = false;
    deferredPresent = undefined;
    destination = undefined;
    onSettled = undefined;
    // Any interrupted motion — pinned expand modes (opening/closing) OR a mid-
    // flight 'follow' settle whose settleExpandBias is still carrying lastExpand
    // away from raw — leaves lastExpand off the natural height-driven value.
    // Seed a decaying bias so the first drag frame preserves it and the next
    // 48px of travel blend back into 'follow' without a visible snap of
    // --map-sheet-expand.
    let expandBias = 0;
    if (lastExpand !== undefined) {
      const rawExpand = mapSheetExpandProgress(from, anchors);
      const diff = lastExpand - rawExpand;
      expandBias = Math.abs(diff) < 0.001 ? 0 : diff;
    }
    drag = { from, stops: anchors, last: start, velocity: 0, start, launch: 0, launchAt: start.at, expandBias, biasOriginY: start.y, biasMaxTravel: 0 };
    expandMode = 'follow';
    settleExpandBias = 0;
    settleBiasOrigin = 0;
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
      // Monotonic peak from the current bias origin — either begin()'s start
      // or a mid-drag reveal interrupt. Covers travel in either direction so a
      // reverse pull past the seed point still decays the bias over 48px.
      drag.biasMaxTravel = Math.max(drag.biasMaxTravel, Math.abs(point.y - drag.biasOriginY));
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
    } else if (destination) settle(destination.target, 0, false, onSettled, false, destination.opening);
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
      clearMorph();
    },
    destroy() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const probe of Object.values(probes)) probe.remove();
      pendingUnlockLevel = undefined;
      pendingUnlockAfter = undefined;
      settleExpandBias = 0;
      settleBiasOrigin = 0;
      clearMorph();
      reset();
      delete sheet.dataset.sheetMotion;
      delete sheet.dataset.mapExpand;
    },
  };
}
