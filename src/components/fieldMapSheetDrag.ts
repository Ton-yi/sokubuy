import { fieldListDragVelocity, fieldListReleaseVelocity } from '../lib/field-list-pull.ts';
import { getLocale } from '../i18n/index.ts';
import { mapSheetDestination, mapSheetDismissOpacity, mapSheetExpandProgress, mapSheetFreeClamp, mapSheetFreeCloseHeight, mapSheetFreeRelease, mapSheetLaunchSpeed, mapSheetRubberBandHeight, mapSheetSettle, type MapSheetDestination, type MapSheetLevel, type MapSheetSettleMode, type MapSheetStops } from '../lib/field-map-sheet-motion.ts';

export type MapSheetOptions = {
  level: MapSheetLevel;
  onLevel: (level: MapSheetLevel) => void;
  /** Stepless drawer: parks where released, keeps the full layout and never projects momentum. */
  free?: boolean;
  /** Host-owned memory of the free parking height, so a remounted drawer reopens where it was parked. */
  parked?: { current: number | undefined };
  /**
   * Free mode only: the height the drawer is resting at / heading to (the
   * parked height, or the high stop while docked at high). `undefined` once
   * the drawer closes, unmounts or returns to the three-stop mode. Feed it to
   * `mapSheetCameraCover('free', stopHeight, height)` for the map anchor.
   */
  onParkedChange?: (height: number | undefined) => void;
};

/** Accessible label of the grip button for the current resting level. */
export function mapSheetExpandLabel(current: MapSheetLevel, isFree: boolean) {
  const locale = getLocale();
  if (isFree) {
    if (locale === 'ja') return current === 'high' ? '半分の高さに戻す' : '全画面に広げる';
    if (locale === 'en') return current === 'high' ? 'Restore to half height' : 'Expand to full screen';
    return current === 'high' ? '收至半展开' : '展开至全屏';
  }
  if (locale === 'ja') return current === 'high' ? '中段に戻す' : '1段上に広げる';
  if (locale === 'en') return current === 'high' ? 'Return to mid level' : 'Expand one level';
  return current === 'high' ? '收至中档' : '向上展开一档';
}
type Point = { y: number; at: number };

// Header geometry and operation-area visibility painted for one frame.
// headerT: 0 = compact low header, 1 = full middle/high header (CSS
// --map-header-t). body: opacity of the whole .field-sheet-content
// (CSS --map-body-opacity).
type SheetVisuals = { headerT: number; body: number };

// A cross-low settle spends the first 2/3 of its duration fading the mounted
// operation area out, swaps data-map-level while it is invisible, then fades
// the new layout in over the remaining 1/3.
const FADE_SPLIT = 2 / 3;
// Content that has already faded below this opacity is treated as gone, so a
// settle never waits through a fade-out nobody can see.
const FADED_OUT = 0.04;
// Offset the operation area drifts by while it is transparent.
const BODY_SHIFT_PX = 4;
// Finger travel over which a caught mid-flight header/body value blends back
// into the height-driven value.
const BIAS_TRAVEL_PX = 48;

const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const levelHeaderT = (level: MapSheetLevel | string | undefined) => level === 'low' ? 0 : 1;

export function createMapSheetDrag(sheet: HTMLElement, options: () => MapSheetOptions, close: () => boolean | void) {
  const backdrop = sheet.parentElement!;
  const page = sheet.closest<HTMLElement>('.live-field-page');
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  const content = sheet.querySelector?.<HTMLElement>('.field-sheet-content');
  const expandButton = sheet.querySelector?.<HTMLElement>('.field-detail-expand');
  function measureStop(level: MapSheetLevel) {
    const probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = `position:absolute;inset:0 auto auto 0;width:0;height:var(--map-sheet-${level}-height);visibility:hidden;pointer-events:none`;
    backdrop.append(probe);
    return probe;
  }
  const probes = { low: measureStop('low'), middle: measureStop('middle'), high: measureStop('high') };
  function baseStops(): MapSheetStops {
    return { low: probes.low.getBoundingClientRect().height, middle: probes.middle.getBoundingClientRect().height,
      high: probes.high.getBoundingClientRect().height };
  }
  // The host may already have dropped its map options when an unmount runs
  // destroy(); free-mode reads must not throw there.
  const currentOptions = (): MapSheetOptions | undefined => options();
  const free = () => Boolean(currentOptions()?.free);
  // Mode the controller last applied; refreshMode() compares against it.
  let freeMode = free();
  // A free drawer never morphs its header: every resting level uses the full one.
  const restHeaderT = (next: MapSheetLevel | string | undefined) => free() ? 1 : levelHeaderT(next);
  let localParked: number | undefined;
  function readParked() {
    const store = currentOptions()?.parked;
    return store ? store.current : localParked;
  }
  // In free mode the middle stop is the remembered parking height: every
  // existing rest / settle / resize path then lands on it without special cases.
  function stops(): MapSheetStops {
    const base = baseStops();
    const parked = free() ? readParked() : undefined;
    return parked === undefined ? base : { ...base, middle: mapSheetFreeClamp(parked, base) };
  }
  // The resting free sheet is sized by CSS from this variable once the motion lock is released.
  function syncFreeHeight() {
    const parked = free() ? readParked() : undefined;
    if (parked === undefined) sheet.style.removeProperty('--map-sheet-free-height');
    else sheet.style.setProperty('--map-sheet-free-height', `${mapSheetFreeClamp(parked, baseStops())}px`);
  }
  // The CSS keys the free resting height and scrolling off this attribute.
  function syncMode() {
    if (free()) sheet.dataset.mapDragMode = 'free';
    else delete sheet.dataset.mapDragMode;
    syncFreeHeight();
  }
  // Last value handed to onParkedChange; `null` = never reported.
  let reported: number | undefined | null = null;
  function reportParked(height: number | undefined) {
    const value = free() && height !== undefined && Number.isFinite(height) && height > 0 ? height : undefined;
    if (reported !== null && (value === reported
      || (value !== undefined && reported !== undefined && Math.abs(value - reported) < .5))) return;
    reported = value;
    currentOptions()?.onParkedChange?.(value);
  }
  function park(height: number | undefined) {
    const store = currentOptions()?.parked;
    if (store) store.current = height;
    else localParked = height;
    syncFreeHeight();
    lastStops = stops();
  }
  const normalize = (next: MapSheetLevel) => free() && next === 'low' ? 'middle' : next;

  let frame = 0;
  let destination: { target: MapSheetDestination; changingLevel: boolean; opening: boolean } | undefined;
  let onSettled: (() => void) | undefined;
  let level = options().level;
  // Last layout requested from React. The DOM can lag by more than one request.
  let displayedLevel = level;
  // React can commit an ordered subsequence of these requests, including none
  // for a batched round trip. Only the mounted level gates visibility/unlock.
  const pendingCommits: MapSheetLevel[] = [];
  let hideUntilCommit = false;
  let fadeInStartU: number | undefined;
  let visibleHeight: number | undefined;
  // Non-cross-low settles (middle ↔ high, same-stop return, close) commit the
  // React level only once the motion lands.
  let deferredPresent: MapSheetLevel | 'closed' | undefined;
  let pendingUnlock: { level: MapSheetLevel; fadeIn: boolean; after?: () => void } | undefined;
  let lockedHigh: number | null = null;
  // Last painted visuals; undefined at rest.
  let lastHeaderT: number | undefined;
  let lastBodyOpacity: number | undefined;
  let drag: { from: number; stops: MapSheetStops; last: Point; velocity: number; start: Point; launch: number; launchAt: number;
    headerBias: number; bodyBias: number; biasOriginY: number; biasMaxTravel: number } | undefined;

  function bottomFloatingControls(): HTMLElement[] {
    if (!page) return [];
    const seen = new Set<HTMLElement>();
    const results: HTMLElement[] = [];
    const collect = (nodes: Iterable<HTMLElement>) => {
      for (const node of nodes) {
        if (!node || seen.has(node)) continue;
        if (typeof node.closest === 'function' && node.closest('[data-map-float-top]')) continue;
        seen.add(node);
        results.push(node);
      }
    };
    if (typeof page.querySelectorAll === 'function') {
      collect(page.querySelectorAll<HTMLElement>('[data-map-float-bottom="true"]'));
      if (results.length > 0) return results;
      collect(page.querySelectorAll<HTMLElement>('.field-map-camera-controls:not([data-map-float-top])'));
      return results;
    }
    if (typeof page.querySelector === 'function') {
      const dock = page.querySelector<HTMLElement>('[data-map-float-bottom="true"]')
        ?? page.querySelector<HTMLElement>('.field-map-camera-controls:not([data-map-float-top])');
      if (dock) collect([dock]);
    }
    return results;
  }

  function releaseFloatingControls() {
    for (const controls of bottomFloatingControls()) {
      delete controls.dataset.sheetMoving;
      controls.style.removeProperty('transform');
      controls.style.removeProperty('will-change');
    }
  }

  function reducedMotion() {
    return motionPreference.matches;
  }

  function present(next: MapSheetLevel) {
    if (displayedLevel === next) return;
    const previous = sheet.dataset.mapLevel;
    pendingCommits.push(next);
    displayedLevel = next;
    options().onLevel(next);
    // Also support synchronous hosts that install the new layout in onLevel.
    if (previous === undefined || (previous !== next && committed())) pendingCommits.length = 0;
  }

  // React may commit data-map-level a frame after onLevel; until then the old
  // layout is still on screen and the new one must stay hidden.
  function committed() {
    return sheet.dataset.mapLevel === undefined || sheet.dataset.mapLevel === displayedLevel;
  }

  function syncExpandLabel(current: MapSheetLevel) {
    expandButton?.setAttribute('aria-label', mapSheetExpandLabel(current, free()));
  }

  function lockHeight(high: number) {
    if (lockedHigh === null) {
      for (const controls of bottomFloatingControls()) {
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
  function clearVisuals() {
    sheet.style.removeProperty('--map-header-t');
    sheet.style.removeProperty('--map-body-opacity');
    sheet.style.removeProperty('--map-body-shift');
    delete sheet.dataset.mapCrossLow;
    delete sheet.dataset.mapBodyHidden;
    if (content) content.inert = false;
  }
  function unlockHeight() {
    lockedHigh = null;
    sheet.style.removeProperty('--map-sheet-motion-height');
    clearVisuals();
    sheet.style.removeProperty('--field-sheet-offset');
    sheet.style.removeProperty('transform');
    sheet.style.removeProperty('opacity');
    sheet.style.removeProperty('will-change');
    sheet.style.removeProperty('pointer-events');
    delete sheet.dataset.mapTargetLevel;
    releaseFloatingControls();
  }

  function writeVisuals({ headerT, body }: SheetVisuals) {
    lastHeaderT = headerT;
    lastBodyOpacity = body;
    // Values identical to what the committed data-map-level already gives via
    // CSS need no inline override and, crucially, no compositor layer: a
    // middle ↔ high drag or settle never marks data-map-cross-low.
    if (reducedMotion() || (body >= 1 && headerT === restHeaderT(sheet.dataset.mapLevel ?? displayedLevel))) {
      if (sheet.dataset.mapCrossLow) clearVisuals();
      return;
    }
    sheet.dataset.mapCrossLow = 'active';
    sheet.style.setProperty('--map-header-t', headerT.toFixed(4));
    sheet.style.setProperty('--map-body-opacity', body.toFixed(4));
    // The transparent layout drifts a few px in the direction of travel: a
    // non-low layout sinks while it leaves or settles, a low layout rises.
    const shift = (displayedLevel === 'low' ? -BODY_SHIFT_PX : BODY_SHIFT_PX) * (1 - body);
    sheet.style.setProperty('--map-body-shift', `${shift.toFixed(2)}px`);
    // A nearly transparent operation area must also stop capturing pointer
    // events: opacity:0 alone still lets a tap hit an invisible purchase
    // button underneath. The sheet itself retains pointer-events so a drag
    // can still grab and reverse the drawer at any moment. The content
    // subtree is also marked inert so Tab focus and keydown-forwarded Enter
    // (which pointer-events:none alone does not stop) can't activate buried
    // invisible controls either.
    const hidden = body < 0.15;
    if (hidden) sheet.dataset.mapBodyHidden = 'true';
    else delete sheet.dataset.mapBodyHidden;
    if (content && content.inert !== hidden) content.inert = hidden;
  }

  function paint(height: number, anchors: MapSheetStops, visuals: SheetVisuals) {
    visibleHeight = height;
    lockHeight(anchors.high);
    // The sheet itself slides without relayout. Only the shared header changes
    // layout during a cross-low transition.
    const translateY = anchors.high - height;
    sheet.style.transform = `translate3d(0, ${translateY}px, 0)`;
    // A free drawer may legitimately park below the low stop; it only starts
    // dimming once it sinks under the close threshold.
    const opacity = mapSheetDismissOpacity(height, free() ? mapSheetFreeCloseHeight(anchors) : anchors.low);
    if (opacity < 1) sheet.style.opacity = String(opacity);
    else sheet.style.removeProperty('opacity');
    writeVisuals(visuals);
    // Move all bottom floating docks with the sheet's visible top; CSS pins them
    // to bottom:10px while data-sheet-moving is set. Also ensure any dock that
    // mounted mid-settle (e.g. crossing into low) adopts sheetMoving immediately.
    const floatingOffset = `translate3d(0, ${-Math.max(0, height)}px, 0)`;
    for (const controls of bottomFloatingControls()) {
      if (controls.dataset.sheetMoving !== 'true') {
        controls.dataset.sheetMoving = 'true';
        controls.style.willChange = 'transform';
      }
      controls.style.transform = floatingOffset;
    }
  }

  // Finger-driven visuals. Header geometry follows the low..middle band. The
  // mounted layout fades with the finger: a mounted low layout is gone by the
  // time the sheet reaches middle, a mounted middle/high layout fades out
  // toward low and stays fully opaque anywhere between middle and high. If
  // displayedLevel has swapped across the low boundary but React hasn't
  // committed yet, the still-mounted layout stays hidden so dragging after a
  // 2/3 mid-swap grab never flashes the stale layout.
  function dragVisuals(height: number, anchors: MapSheetStops): SheetVisuals {
    // A free drawer keeps the full layout: no header morph, no fade.
    if (free()) return { headerT: 1, body: 1 };
    const mounted = (sheet.dataset.mapLevel as MapSheetLevel | undefined) ?? displayedLevel;
    const progress = mapSheetExpandProgress(height, anchors);
    const rawBody = displayedLevel === 'low' ? 1 - progress : progress;
    const hidden = !committed() && (hideUntilCommit || (mounted === 'low') !== (displayedLevel === 'low'));
    const decay = drag ? Math.max(0, 1 - drag.biasMaxTravel / BIAS_TRAVEL_PX) : 0;
    return { headerT: clamp01(progress + (drag?.headerBias ?? 0) * decay),
      body: hidden ? 0 : clamp01(rawBody + (drag?.bodyBias ?? 0) * decay) };
  }

  function reset() {
    visibleHeight = undefined;
    lastHeaderT = undefined;
    lastBodyOpacity = undefined;
    hideUntilCommit = false;
    unlockHeight();
    sheet.dataset.sheetMotion = 'rest';
    syncExpandLabel(level);
  }

  function settle(requested: MapSheetDestination, speed = 0, opening = false, after?: () => void, immediate = false, retargetOpening = false) {
    const next = requested === 'closed' ? requested : normalize(requested);
    const isOpening = opening || retargetOpening;
    const changingLevel = !isOpening && next !== 'closed' && (next !== level || (destination?.target === next && destination.changingLevel));
    const anchors = stops();
    // An initial opening animates from 0; a retargeted opening (resize mid-open)
    // must continue from the current visible height.
    const start = opening ? 0 : visibleHeight ?? sheet.getBoundingClientRect().height;
    const target = next === 'closed' ? 0 : anchors[next];
    const moving = Math.abs(start - target) >= 1;
    cancelAnimationFrame(frame);
    pendingUnlock = undefined;
    fadeInStartU = undefined;
    if (committed()) hideUntilCommit = false;
    drag = undefined;
    onSettled = after;
    // Crossing the low boundary swaps between a compact and a full layout whose
    // sections sit at different positions, so the whole operation area fades
    // out, swaps while invisible and fades back in. Opening and closing keep
    // their crisp slide. Tracking the DOM-committed side and the last-asked
    // side separately lets a reversal fade cleanly even when the mounted layout
    // already matches the target (middle → low mid-flight → middle).
    const renderedLevel = (sheet.dataset.mapLevel as MapSheetLevel | undefined) ?? displayedLevel;
    const domCrossesLow = (renderedLevel === 'low') !== (next === 'low');
    const pendingCrossesLow = (displayedLevel === 'low') !== (next === 'low');
    // A free drawer never swaps into the compact layout, so it never fades across low.
    const crossingLow = !free() && !isOpening && next !== 'closed' && (domCrossesLow || pendingCrossesLow);
    const startHeaderT = lastHeaderT ?? restHeaderT(displayedLevel);
    const startBody = lastBodyOpacity ?? 1;
    const commitCrossing = (headerT: number) => {
      if (next === 'closed' || displayedLevel === next) return;
      hideUntilCommit = true;
      writeVisuals({ headerT, body: 0 });
      if (next !== 'high' && !free()) sheet.scrollTop = 0;
      present(next);
    };

    if (next === 'closed') {
      deferredPresent = 'closed';
    } else {
      level = next;
      syncExpandLabel(level);
      if (crossingLow) deferredPresent = undefined;
      else {
        deferredPresent = next;
        // A parked free drawer keeps its reading position.
        if (next !== 'high' && !free()) sheet.scrollTop = 0;
      }
    }

    sheet.dataset.sheetMotion = next === 'closed' ? 'closing' : 'settling';
    destination = { target: next, changingLevel, opening: isOpening };
    // Expose the in-flight destination so focus-order consumers (handle click,
    // ArrowUp/ArrowDown) can resolve relative moves against the active target
    // before React commits the new level. A close clears it so nothing in the
    // DOM suggests a landing level during dismissal.
    if (next === 'closed') delete sheet.dataset.mapTargetLevel;
    else sheet.dataset.mapTargetLevel = next;
    // Tell the host where a free drawer is heading so the camera can re-anchor
    // alongside the motion (an in-place park lands synchronously below).
    if (free()) reportParked(next === 'closed' ? undefined : target);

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
        paint(0, anchors, { headerT: startHeaderT, body: startBody });
        sheet.style.opacity = '0';
        sheet.style.pointerEvents = 'none';
        sheet.dataset.sheetMotion = 'closing';
        page?.style.setProperty('--live-field-map-sheet-height', '0px');
        // Bottom floating docks track the sheet's bottom via dataset.sheetMoving +
        // translate3d; clear them AFTER the page height var is 0 so controls
        // line up at exact subpixel through the handoff.
        releaseFloatingControls();
        if (after) frame = requestAnimationFrame(() => { onSettled = undefined; after(); });
        return;
      }
      deferredPresent = undefined;
      // Present (which calls React's onLevel setter) BEFORE reading the data
      // attribute — a synchronous test mock may update dataset.mapLevel inside
      // onLevel, which is exactly the hand-off we want to detect.
      if (crossingLow) commitCrossing(restHeaderT(next));
      else present(next);
      const resting = anchors[level];
      page?.style.setProperty('--live-field-map-sheet-height', `${resting}px`);
      // Hold an uncommitted layout at its resting height. Across low the old
      // body stays hidden until sync() can fade in the mounted replacement.
      if (committed()) {
        reset();
        if (after) frame = requestAnimationFrame(() => { onSettled = undefined; after(); });
      } else {
        if (reducedMotion()) {
          unlockHeight();
          sheet.dataset.mapTargetLevel = level;
        } else {
          paint(resting, anchors, { headerT: restHeaderT(level), body: crossingLow || hideUntilCommit ? 0 : 1 });
        }
        pendingUnlock = { level, fadeIn: crossingLow && !immediate && !reducedMotion(), after };
      }
    };

    if (immediate || reducedMotion()) {
      finish();
      return;
    }

    const settleMode: MapSheetSettleMode = isOpening ? 'open' : next === 'closed' ? 'close' : changingLevel || crossingLow ? 'level' : false;
    const motion = moving ? mapSheetSettle(start, target, speed, settleMode) : undefined;
    const baseLevelDuration = mapSheetSettle(anchors.low, anchors.middle, 0, 'level').duration;
    const targetHeaderT = next === 'closed' ? startHeaderT : restHeaderT(next);
    // Non-crossing settles still owe a smooth return when a drag released
    // part-way into the low band (or caught a cross-low fade mid-flight).
    const residual = startBody < 0.999 || Math.abs(startHeaderT - targetHeaderT) > 0.001;
    // Where the cross-low fade-in may begin (as a fraction of the duration).
    let fadeFrom = FADE_SPLIT;
    let duration: number;
    if (motion) {
      duration = motion.duration;
      // A reversal (middle → low → middle) that catches the previous settle
      // past its 2/3 swap leaves startBody at 0 but still has distance left
      // to travel. Skip the fade-out phase so the reversed layout can start
      // fading in the moment its React commit lands. A long cross-low drag
      // (low → high with startBody already 0) is NOT a reversal — its DOM
      // still mounts the old side, so keep the 2/3 wait to let the new layout
      // slide into place behind the invisible old one before fading in.
      if (!domCrossesLow && crossingLow && startBody <= FADED_OUT) fadeFrom = 0;
    } else if (crossingLow) {
      // The finger already parked the sheet on the target stop: never snap.
      // If the old layout already faded out under the finger, only the fade-in
      // remains; otherwise run the complete fade-out → swap → fade-in.
      if (startBody <= FADED_OUT) { duration = baseLevelDuration / 3; fadeFrom = 0; }
      else duration = baseLevelDuration;
    } else if (!isOpening && next !== 'closed' && residual) duration = baseLevelDuration / 3;
    else {
      finish();
      return;
    }
    if (crossingLow && fadeFrom === 0) commitCrossing(startHeaderT);

    const visualsAt = (progress: number, height: number): SheetVisuals => {
      if (next === 'closed') return { headerT: startHeaderT, body: hideUntilCommit && !committed() ? 0 : startBody };
      if (isOpening) return { headerT: restHeaderT(next), body: 1 };
      // Header size/position follows the sheet's own spring so it moves from
      // the very first frame (high → low starts shrinking at the top).
      const spatial = moving ? clamp01((height - start) / (target - start)) : progress;
      const headerT = startHeaderT + (targetHeaderT - startHeaderT) * spatial;
      if (!crossingLow) {
        // Hold a not-yet-committed layout where it is rather than revealing it.
        const body = committed() ? startBody + (1 - startBody) * spatial : lastBodyOpacity ?? startBody;
        return { headerT, body };
      }
      if (displayedLevel !== next) {
        if (progress < FADE_SPLIT - 1e-6) {
          const outgoing = hideUntilCommit && !committed() ? 0 : startBody;
          return { headerT, body: outgoing * (1 - progress / FADE_SPLIT) };
        }
        commitCrossing(headerT);
      }
      // React has not committed the swap yet: the old layout must stay hidden,
      // and any previously latched fade-in must forget its anchor so the first
      // committed frame restarts the fade-in from the current progress.
      if (!committed()) {
        fadeInStartU = undefined;
        return { headerT, body: 0 };
      }
      // A commit that lands a frame late fades in over what remains.
      if (fadeInStartU === undefined) fadeInStartU = Math.max(fadeFrom, progress);
      const fadeIn = (progress - fadeInStartU) / Math.max(0.001, 1 - fadeInStartU);
      return { headerT, body: clamp01(fadeIn) };
    };

    // Paint the starting frame so the browser renders from the right place
    // before the first rAF tick. The clock itself starts on the first callback
    // so the elapsed time aligns with real vsync, eliminating frame-0 skip.
    paint(start, anchors, visualsAt(0, start));
    let began: number | null = null;
    const tick = (now: number) => {
      if (began === null) began = now;
      const elapsed = now - began;
      if (reducedMotion() || elapsed >= duration - 1e-6) { finish(); return; }
      const height = motion ? motion.heightAt(elapsed) : target;
      paint(height, anchors, visualsAt(elapsed / duration, height));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  function begin(start: Point) {
    cancelAnimationFrame(frame);
    // A grab reclaims the sheet: discard any deferred unlock bookkeeping so
    // a stale sync() can't yank the height out from under the finger.
    pendingUnlock = undefined;
    // Clear any close-hidden pointer-events state so this grab lands normally.
    sheet.style.removeProperty('pointer-events');
    delete sheet.dataset.mapTargetLevel;
    const from = visibleHeight ?? sheet.getBoundingClientRect().height;
    const anchors = stops();
    if (destination) {
      const levels: MapSheetLevel[] = free() ? ['middle', 'high'] : ['low', 'middle', 'high'];
      level = levels.reduce((near, next) => Math.abs(from - anchors[next]) < Math.abs(from - anchors[near]) ? next : near);
    }
    syncExpandLabel(level);
    // A caught middle ↔ high settle may have deferred its present; pin it to
    // the stop nearest the finger. The mounted layout never switches across
    // the low boundary here — the finger owns that fade from now on.
    if (deferredPresent && deferredPresent !== 'closed' && (level === 'low') === (displayedLevel === 'low')) present(level);
    deferredPresent = undefined;
    destination = undefined;
    onSettled = undefined;
    // An interrupted motion leaves the painted header/body away from the
    // height-driven values. Seed decaying biases so the first drag frame
    // reproduces them exactly and the next 48px of travel blend back into the
    // finger-driven values without a visible snap.
    drag = undefined;
    const raw = dragVisuals(from, anchors);
    const headerDiff = (lastHeaderT ?? restHeaderT(displayedLevel)) - raw.headerT;
    const bodyDiff = (lastBodyOpacity ?? 1) - raw.body;
    drag = { from, stops: anchors, last: start, velocity: 0, start, launch: 0, launchAt: start.at,
      headerBias: Math.abs(headerDiff) < 0.001 ? 0 : headerDiff, bodyBias: Math.abs(bodyDiff) < 0.001 ? 0 : bodyDiff,
      biasOriginY: start.y, biasMaxTravel: 0 };
    sheet.dataset.sheetMotion = 'dragging';
    lockHeight(anchors.high);
    paint(from, anchors, dragVisuals(from, anchors));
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
      // Monotonic peak from begin()'s start, covering travel in either
      // direction so a reverse pull past the seed point still decays the bias.
      drag.biasMaxTravel = Math.max(drag.biasMaxTravel, Math.abs(point.y - drag.biasOriginY));
    }
    paint(height, drag.stops, dragVisuals(height, drag.stops));
  }
  function release(point: Point) {
    if (!drag) return;
    if (point.y !== drag.last.y) move(point);
    if (free()) {
      // Position alone decides; release speed is ignored and the settle starts at rest.
      const result = mapSheetFreeRelease(drag.stops, visibleHeight ?? drag.from, drag.start.y - point.y, drag.from);
      if (result.destination === 'middle') {
        // Park in place: the parked height becomes stops().middle, so the
        // settle below starts on its target and lands synchronously without
        // a spring (|start - target| < 1). The high stop keeps the previous
        // parking memory so collapsing from high returns to it.
        park(result.height);
        page?.style.setProperty('--live-field-map-sheet-height', `${result.height}px`);
      }
      settle(result.destination, result.velocity);
      return;
    }
    const idle = point.at - drag.last.at;
    const speed = fieldListReleaseVelocity(drag.velocity, idle);
    const launch = mapSheetLaunchSpeed(drag.launch, point.at - drag.launchAt, idle, speed);
    const next = mapSheetDestination(level, drag.stops, visibleHeight ?? drag.from, drag.start.y - point.y, speed, launch);
    settle(next, speed);
  }
  let lastStops = stops();
  function resize() {
    syncFreeHeight();
    const next = stops();
    if (next.low === lastStops.low && next.middle === lastStops.middle && next.high === lastStops.high) return;
    lastStops = next;
    if (drag) {
      const height = Math.min(visibleHeight ?? drag.from, next.high);
      drag.stops = next;
      drag.from = height - (drag.start.y - drag.last.y);
      paint(height, next, dragVisuals(height, next));
    } else if (destination) {
      settle(destination.target, 0, false, onSettled, false, destination.opening);
    } else if (pendingUnlock) {
      const height = next[pendingUnlock.level];
      page?.style.setProperty('--live-field-map-sheet-height', `${height}px`);
      if (lockedHigh !== null) paint(height, next, {
        headerT: restHeaderT(pendingUnlock.level), body: lastBodyOpacity ?? 1,
      });
      if (free()) reportParked(height);
    } else if (free() && sheet.dataset.sheetMotion === 'rest') {
      // A parked free drawer is sized by CSS from the re-clamped variable; keep
      // the page offset and the camera anchor in step with it.
      const height = next[level];
      page?.style.setProperty('--live-field-map-sheet-height', `${height}px`);
      reportParked(height);
    }
  }
  const observer = new ResizeObserver(resize);
  for (const probe of Object.values(probes)) observer.observe(probe);
  syncMode();
  // A free drawer opens at its remembered parking height (stops().middle),
  // or the default middle stop when nothing has been parked yet. It never
  // mounts the compact low layout, so ask the host for the full one at once.
  if (free() && level === 'low') {
    level = 'middle';
    present('middle');
  }
  settle(level, 0, true);
  return {
    begin, move, release,
    settle: (next: MapSheetDestination, after?: () => void) => settle(next, 0, false, after),
    sync(next: MapSheetLevel) {
      syncExpandLabel(level);
      const index = pendingCommits.indexOf(next);
      if (index >= 0) pendingCommits.splice(0, index + 1);
      if (index >= 0 && next !== displayedLevel) {
        // A superseded request has just mounted. Hide it in the layout effect,
        // before the browser can paint or focus it, even between two rAFs.
        hideUntilCommit = true;
        fadeInStartU = undefined;
        if (sheet.dataset.sheetMotion === 'rest') {
          pendingUnlock = { level: displayedLevel, fadeIn: false };
          sheet.dataset.sheetMotion = 'settling';
          sheet.dataset.mapTargetLevel = displayedLevel;
          if (!reducedMotion()) {
            const anchors = stops();
            paint(anchors[level], anchors, { headerT: restHeaderT(level), body: 0 });
          }
        } else {
          writeVisuals({ headerT: lastHeaderT ?? restHeaderT(level), body: 0 });
        }
        return;
      }
      if (pendingUnlock?.level === next) {
        const { after, fadeIn } = pendingUnlock;
        pendingUnlock = undefined;
        const anchors = stops();
        page?.style.setProperty('--live-field-map-sheet-height', `${anchors[next]}px`);
        if (fadeIn && !reducedMotion()) {
          // The height has landed. Only the short incoming fade remains.
          visibleHeight = anchors[next];
          settle(next, 0, false, after);
        } else {
          reset();
          if (after) frame = requestAnimationFrame(() => { onSettled = undefined; after(); });
        }
        return;
      }
      // Mid-flight: if a drag owns the sheet, re-seed its bias so the next
      // paint carries the new rawBody from the current painted opacity. Only
      // a truly unexpected commit (different from what we're showing) with no
      // drag or pending unlock re-settles.
      if (drag) {
        const progress = mapSheetExpandProgress(visibleHeight ?? drag.from, drag.stops);
        const rawBody = displayedLevel === 'low' ? 1 - progress : progress;
        drag.headerBias = (lastHeaderT ?? progress) - progress;
        drag.bodyBias = (lastBodyOpacity ?? 0) - rawBody;
        drag.biasOriginY = drag.last.y;
        drag.biasMaxTravel = 0;
        return;
      }
      if (next !== displayedLevel) settle(next);
    },
    cancel: () => settle(level),
    /** Re-read the drag mode after the host toggles it on an open drawer. */
    refreshMode() {
      const nextFree = free();
      if (nextFree === freeMode) {
        syncMode();
        syncExpandLabel(level);
        return;
      }
      freeMode = nextFree;
      // Measure before the CSS rest height changes under the new mode, so the
      // switch slides from what is on screen instead of jumping.
      const current = visibleHeight ?? sheet.getBoundingClientRect().height;
      syncMode();
      lastStops = stops();
      syncExpandLabel(level);
      if (!nextFree) reportParked(undefined);
      if (drag) {
        // The finger keeps the sheet; the new mode applies from this frame on.
        drag.stops = lastStops;
        paint(current, lastStops, dragVisuals(current, lastStops));
        return;
      }
      visibleHeight = current;
      if (destination?.target === 'closed') {
        settle('closed', 0, false, onSettled);
        return;
      }
      if (nextFree) {
        // Drop any compact / cross-low visuals: a free drawer is always full.
        clearVisuals();
        lastHeaderT = undefined;
        lastBodyOpacity = undefined;
        if (level === 'low' || displayedLevel === 'low') {
          settle('middle', 0, false, onSettled);
          present('middle');
          return;
        }
      }
      // Free → snap re-aligns to the stop of the current level (base middle /
      // high); snap → free lands on the remembered parking height.
      settle(destination ? destination.target : level, 0, false, onSettled,
        false, destination?.opening ?? false);
    },
    suspend() {
      if (drag || destination) settle(destination?.target ?? level, 0, false, onSettled, true);
      else if (pendingUnlock) pendingUnlock.fadeIn = false;
    },
    destroy() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const probe of Object.values(probes)) probe.remove();
      pendingUnlock = undefined;
      pendingCommits.length = 0;
      reset();
      delete sheet.dataset.sheetMotion;
      delete sheet.dataset.mapDragMode;
      sheet.style.removeProperty('--map-sheet-free-height');
      if (free()) reportParked(undefined);
    },
  };
}
