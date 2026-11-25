import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createMapSheetDrag } from '../src/components/fieldMapSheetDrag.ts';
import type { MapSheetLevel } from '../src/lib/field-map-sheet-motion.ts';
import { MAP_SHEET_CLOSE_DURATION_MS, MAP_SHEET_OPEN_DURATION_MS, mapSheetDestination, mapSheetDismissOpacity, mapSheetExpandProgress, mapSheetLaunchSpeed, mapSheetRubberBandHeight, mapSheetSettle } from '../src/lib/field-map-sheet-motion.ts';

const sizes = { low: 170, middle: 280, high: 680 };

test('a small directional pull leaves the middle stop, while a tap or tremor stays there', () => {
  // tremor and tiny slow bumps stay at middle (Google Maps calibration)
  assert.equal(mapSheetDestination('middle', sizes, 284, 4, .05), 'middle');
  assert.equal(mapSheetDestination('middle', sizes, 294, 14, .08), 'middle');
  assert.equal(mapSheetDestination('middle', sizes, 266, -14, -.08), 'middle');
  // crisp flick steps immediately regardless of small travel
  assert.equal(mapSheetDestination('middle', sizes, 294, 14, .38), 'high');
  assert.equal(mapSheetDestination('middle', sizes, 266, -14, -.38), 'low');
  // slow deliberate pull past proportional threshold steps to next stop
  assert.equal(mapSheetDestination('middle', sizes, 340, 60, .10), 'high');
  assert.equal(mapSheetDestination('middle', sizes, 252, -28, -.10), 'low');
});

test('outer stops must travel past middle or launch decisively to skip a stop', () => {
  assert.equal(mapSheetDestination('low', sizes, 289, 119, 0), 'middle');
  assert.equal(mapSheetDestination('low', sizes, 350, 180, 0), 'high');
  assert.equal(mapSheetDestination('low', sizes, 208, 38, 1.95), 'high');
  assert.equal(mapSheetDestination('high', sizes, 271, -409, 0), 'middle');
  assert.equal(mapSheetDestination('high', sizes, 245, -435, 0), 'low');
  assert.equal(mapSheetDestination('high', sizes, 632, -48, -1.90), 'low');
  const shortLandscape = { low: 135, middle: 144, high: 350 };
  assert.equal(mapSheetDestination('high', shortLandscape, 135, -215, 0), 'low');
  assert.equal(mapSheetDestination('low', shortLandscape, 144, 9, 0), 'middle');
});

test('short-landscape middle -> low uses a proportional leaveThreshold so a slow drag registers', () => {
  // shortLandscape: middle=144, low=135, gap=9
  // leaveThreshold = min(56, max(min(22, 9*0.55=4.95), 9*0.22=1.98)) = 4.95
  // Without the fix: max(22, 9*0.22=1.98) = 22, which is too big for a 9px gap — slow drag would stay at middle.
  // With the fix: 4.95, so projected displacement of ~16px crosses it → low.
  const shortLandscape = { low: 135, middle: 144, high: 350 };
  // abs(travel)=12 bypasses global tremor guard; speed slow → slow drag path
  // projected = 132 - 4.4 = 127.6; |127.6-144| = 16.4 >= 4.95 → low
  assert.equal(mapSheetDestination('middle', shortLandscape, 132, -12, -0.10), 'low');
  // tiny tremor (abs(travel)<8 and abs(speed)<0.35) stays at middle
  assert.equal(mapSheetDestination('middle', shortLandscape, 143, -1, -0.05), 'middle');
});

test('low protects against incidental dismissal and closes after a deliberate pull', () => {
  assert.equal(mapSheetDestination('low', sizes, 156, -14, -.15), 'low');
  assert.equal(mapSheetDestination('low', sizes, 142, -28, -.92), 'closed');
  assert.equal(mapSheetDestination('low', sizes, 95, -75, 0), 'closed');
});

test('settling starts at the release position, preserves its direction and comes to rest at the target', () => {
  const slow = mapSheetSettle(440, 680, 0);
  const fast = mapSheetSettle(440, 680, 1.5);
  assert.ok(fast.duration < slow.duration);
  assert.ok(Math.abs((fast.heightAt(.1) - fast.heightAt(0)) / .1 - 1.5) < .01);
  for (const [from,to,speed] of [[170,680,2.5],[675,680,2.5],[430,170,-.8],[170,0,.6],[170,170,0]]) {
    const motion = mapSheetSettle(from,to,speed);
    assert.equal(motion.heightAt(0),from);
    assert.equal(motion.heightAt(motion.duration),to);
    for (let ms = 1; ms < motion.duration; ms++) assert.ok((motion.heightAt(ms) - motion.heightAt(ms-1)) * (to-from) >= 0);
    assert.ok(Math.abs(motion.heightAt(motion.duration-.1)-to) < .01);
  }
});

test('level changes run at 1.25× while keeping the actual release velocity and a smooth stop', () => {
  for (const [from, to, speed] of [[170, 280, .6], [680, 280, -1.2], [280, 680, 0]]) {
    const regular = mapSheetSettle(from, to, speed);
    const transition = mapSheetSettle(from, to, speed, true);
    assert.equal(transition.duration, regular.duration / 1.25);
    assert.equal(transition.heightAt(0), from);
    assert.equal(transition.heightAt(transition.duration), to);
    assert.ok(Math.abs((transition.heightAt(.1) - from) / .1 - speed) < .02);
    assert.ok(Math.abs(transition.heightAt(transition.duration - .1) - to) < .01);
  }
});

test("opening always runs at MAP_SHEET_OPEN_DURATION_MS and preserves endpoints", () => {
  for (const [from, to, speed] of [[0, 170, 0], [0, 680, 1.4], [40, 280, -.3]] as const) {
    const motion = mapSheetSettle(from, to, speed, 'open');
    assert.equal(motion.duration, MAP_SHEET_OPEN_DURATION_MS);
    assert.equal(motion.heightAt(0), from);
    assert.equal(motion.heightAt(motion.duration), to);
    for (let ms = 1; ms < motion.duration; ms++) {
      assert.ok((motion.heightAt(ms) - motion.heightAt(ms - 1)) * (to - from) >= 0);
    }
  }
});

test("closing stays at MAP_SHEET_CLOSE_DURATION_MS when still, shortens with downward speed but never under 110ms", () => {
  const rest = mapSheetSettle(280, 0, 0, 'close');
  assert.equal(rest.duration, MAP_SHEET_CLOSE_DURATION_MS);
  assert.equal(rest.heightAt(0), 280);
  assert.equal(rest.heightAt(rest.duration), 0);
  for (let ms = 1; ms < rest.duration; ms++) assert.ok(rest.heightAt(ms) <= rest.heightAt(ms - 1));
  // Downward release speed (velocity < 0 when height decreases) shortens the duration.
  const quick = mapSheetSettle(280, 0, -1.2, 'close');
  assert.ok(quick.duration < MAP_SHEET_CLOSE_DURATION_MS);
  assert.ok(quick.duration >= 110);
  assert.equal(quick.heightAt(0), 280);
  assert.equal(quick.heightAt(quick.duration), 0);
  // Extreme speed is clamped to the 110ms floor.
  const fling = mapSheetSettle(280, 0, -8, 'close');
  assert.equal(fling.duration, 110);
  // Opening direction (velocity > 0) does not shorten a closing settle.
  const opposing = mapSheetSettle(280, 0, 1.5, 'close');
  assert.equal(opposing.duration, MAP_SHEET_CLOSE_DURATION_MS);
  // Strict monotonic descent across the whole closing animation at the floor.
  for (let ms = 1; ms < fling.duration; ms++) {
    assert.ok(fling.heightAt(ms) - fling.heightAt(ms - 1) <= 0);
  }
});

test("mapSheetExpandProgress maps the low..middle band to 0..1 and degenerate stops snap at middle", () => {
  const anchors = { low: 120, middle: 260, high: 640 };
  assert.equal(mapSheetExpandProgress(120, anchors), 0);
  assert.equal(mapSheetExpandProgress(260, anchors), 1);
  assert.equal(mapSheetExpandProgress(640, anchors), 1); // high clamps to 1
  assert.equal(mapSheetExpandProgress(80, anchors), 0); // below low clamps to 0
  // Interior values interpolate linearly.
  const mid = mapSheetExpandProgress(190, anchors);
  assert.ok(Math.abs(mid - 0.5) < .01);
  // Degenerate layout: middle <= low — step function at middle.
  const flush = { low: 160, middle: 160, high: 400 };
  assert.equal(mapSheetExpandProgress(159, flush), 0);
  assert.equal(mapSheetExpandProgress(160, flush), 1);
  assert.equal(mapSheetExpandProgress(200, flush), 1);
  const inverted = { low: 180, middle: 140, high: 420 };
  assert.equal(mapSheetExpandProgress(139, inverted), 0);
  assert.equal(mapSheetExpandProgress(140, inverted), 1);
});

test('a brief deceleration retains a forceful launch but a pause, reversal or long drag cancels it', () => {
  const destination = (age: number, idle: number, release: number, launch = -2.35) =>
    mapSheetDestination('high', sizes, 606, -74, release, mapSheetLaunchSpeed(launch, age, idle, release));
  assert.equal(destination(62, 10, -.7), 'low');
  assert.equal(destination(95, 64, -.2), 'middle');
  assert.equal(destination(161, 8, -.53), 'middle');
  assert.equal(destination(62, 5, -.7, -.74), 'middle');
  assert.equal(mapSheetLaunchSpeed(-2.35, 44, 2, .6), 0);
});

test('upper stops can dismiss in one continuous drag only once the actual sheet reaches the bottom edge', () => {
  for (const origin of ['middle','high'] as const) {
    assert.equal(mapSheetDestination(origin, sizes, 21, 21-sizes[origin], -.4), 'closed');
    assert.equal(mapSheetDestination(origin, sizes, 29, 29-sizes[origin], -2.3), 'low');
    assert.notEqual(mapSheetDestination(origin, sizes, 18, 18-sizes[origin], .4), 'closed');
  }
});

test('changing compact layout, interrupting an animation and resizing all resolve to a real CSS stop', t => {
  const heights = { low: 116, middle: 259, high: 638 };
  let level: MapSheetLevel = 'low';
  let nextFrame: FrameRequestCallback | undefined;
  let resize!: () => void;
  const style = new Map<string, string>();
  const pageStyle = new Map<string, string>();
  const properties = (values: Map<string, string>) => ({
    setProperty: (key: string, value: string) => values.set(key, value),
    removeProperty: (key: string) => values.delete(key),
  });
  const sheet = {
    // Mirrors production React: data-map-level is rendered via JSX and already
    // committed before createMapSheetDrag runs.
    dataset: { mapLevel: level } as { sheetMotion?: string; mapLevel?: string },
    scrollTop: 0,
    style: properties(style),
    parentElement: { append() {} },
    closest: () => ({ style: properties(pageStyle) }),
    getBoundingClientRect: () => ({ height: heights[level] }),
  };
  const globals = {
    document: { createElement: () => ({
      style: { cssText: '' }, setAttribute() {}, remove() {},
      getBoundingClientRect() {
        const stop = /--map-sheet-(low|middle|high)-height/.exec(this.style.cssText)![1] as MapSheetLevel;
        return { height: heights[stop] };
      },
    }) },
    requestAnimationFrame: (callback: FrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelAnimationFrame: () => { nextFrame = undefined; },
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  let closed = false;
  const controller = createMapSheetDrag(sheet as unknown as HTMLElement,
    () => ({ level, onLevel: next => { level = next; sheet.dataset.mapLevel = next; } }),
    () => { closed = true; });
  function finishFrame(elapsed = 400) {
    // The animation's own clock starts on the first rAF callback (so elapsed
    // aligns with real vsync and frame 0 does not skip). Fire the stored tick
    // once to seed `began`, then again `elapsed` ms later so the animation
    // actually advances by that much.
    const seedCallback = nextFrame;
    nextFrame = undefined;
    assert.ok(seedCallback);
    const start = performance.now();
    seedCallback(start);
    const followup = nextFrame as FrameRequestCallback | undefined;
    if (followup) {
      nextFrame = undefined;
      followup(start + elapsed);
    }
  }
  function assertRest(expected: MapSheetLevel) {
    assert.equal(level, expected);
    assert.equal(sheet.dataset.sheetMotion, 'rest');
    assert.equal(style.size, 0);
    assert.equal(pageStyle.get('--live-field-map-sheet-height'), `${heights[expected]}px`);
  }
  finishFrame(MAP_SHEET_OPEN_DURATION_MS * .9);
  assert.equal(sheet.dataset.sheetMotion, 'settling'); // Opening runs for MAP_SHEET_OPEN_DURATION_MS ms.
  finishFrame();
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 462, at: 160 });
  assert.equal(level, 'low'); // The compact target must stay mounted until the finger lifts.
  // Compositor-only motion: layout is locked to the high anchor and transform
  // handles the visible top edge every frame, so no layout recalc per frame.
  assert.equal(style.get('--map-sheet-motion-height'), '638px');
  controller.release({ y: 462, at: 235 });
  assert.equal(level, 'middle');
  finishFrame();
  assertRest('middle');

  controller.settle('high');
  finishFrame(20); // Catch the upward animation while it is still nearest middle.
  controller.begin({ y: 400, at: 250 });
  controller.move({ y: 448, at: 390 }); // 48px crisp downward flick so speed exceeds the new middle step threshold.
  controller.release({ y: 448, at: 400 });
  heights.low = 133; // A booth or safe-area change during the return animation.
  resize();
  finishFrame();
  assertRest('low');

  controller.begin({ y: 480, at: 500 });
  controller.move({ y: 412, at: 580 });
  controller.suspend(); // No animation frame is available while the page is hidden.
  assertRest('low');
  controller.settle('middle');
  controller.suspend();
  assertRest('middle');
  controller.settle('high');
  finishFrame(mapSheetSettle(heights.middle, heights.high, 0).duration * .9);
  assertRest('high'); // An actual change of level has already landed at this point.
  sheet.scrollTop = 175;
  controller.settle('middle');
  finishFrame();
  assertRest('middle');
  assert.equal(sheet.scrollTop, 0);
  controller.settle('closed');
  finishFrame(MAP_SHEET_CLOSE_DURATION_MS * .9);
  assert.equal(closed, false);
  finishFrame();
  assert.equal(closed, true);
  controller.destroy();
});

test('locked height refreshes when the high anchor changes during a drag or settle', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  let level: MapSheetLevel = 'middle';
  let nextFrame: FrameRequestCallback | undefined;
  let resize!: () => void;
  const style = new Map<string, string>();
  const pageStyle = new Map<string, string>();
  const properties = (values: Map<string, string>) => ({
    setProperty: (key: string, value: string) => values.set(key, value),
    removeProperty: (key: string) => values.delete(key),
  });
  const sheet = {
    dataset: { mapLevel: level } as { sheetMotion?: string; mapLevel?: string },
    scrollTop: 0,
    style: properties(style),
    parentElement: { append() {} },
    closest: () => ({ style: properties(pageStyle) }),
    getBoundingClientRect: () => ({ height: heights[level] }),
  };
  const globals = {
    document: { createElement: () => ({
      style: { cssText: '' }, setAttribute() {}, remove() {},
      getBoundingClientRect() {
        const stop = /--map-sheet-(low|middle|high)-height/.exec(this.style.cssText)![1] as MapSheetLevel;
        return { height: heights[stop] };
      },
    }) },
    requestAnimationFrame: (callback: FrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelAnimationFrame: () => { nextFrame = undefined; },
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  function fireFrame(elapsed = 400) {
    const seed = nextFrame; nextFrame = undefined;
    assert.ok(seed);
    const start = performance.now();
    seed(start);
    const followup = nextFrame as FrameRequestCallback | undefined;
    if (followup) { nextFrame = undefined; followup(start + elapsed); }
  }
  const controller = createMapSheetDrag(sheet as unknown as HTMLElement,
    () => ({ level, onLevel: next => { level = next; sheet.dataset.mapLevel = next; } }),
    () => {});
  // Opening settle — paint locks the initial high.
  fireFrame();
  // Begin a drag; motion height is locked to the current high anchor.
  controller.begin({ y: 500, at: 0 });
  assert.equal(style.get('--map-sheet-motion-height'), '640px');
  // The high anchor changes mid-drag (e.g., orientation/safe-area shift).
  heights.high = 712;
  resize();
  assert.equal(style.get('--map-sheet-motion-height'), '712px'); // must refresh mid-drag
  controller.suspend(); // Cleanly exit drag without scheduling an animation.
  assert.equal(style.size, 0); // unlockHeight clears the motion-height.
  // Begin a real settle (middle -> low) so the rAF is actually in flight.
  controller.settle('low');
  assert.equal(style.get('--map-sheet-motion-height'), '712px'); // locks at current high
  heights.high = 688;
  resize();
  assert.equal(style.get('--map-sheet-motion-height'), '688px'); // must refresh mid-settle
  fireFrame();
  // After rest, the locked height is released and future locks re-read high.
  assert.equal(style.size, 0);
  controller.destroy();
});

test('critically-damped spring settles faster early than ease-in-out and handles all speed ranges', () => {
  const rest = mapSheetSettle(440, 680, 0);
  // reaches > 70% of the way by the halfway mark (ease-in-out is exactly 50%)
  assert.ok((rest.heightAt(rest.duration * 0.5) - 440) / (680 - 440) > 0.7);
  // exact boundary conditions and strict monotonicity across a wide range of speeds
  for (const [from, to, speed] of [[440, 680, 0], [440, 680, 2.5], [440, 680, -0.8],
    [680, 440, 0], [680, 440, 1.2], [680, 440, -1.2], [170, 680, 2.5], [680, 170, -2.5]]) {
    const motion = mapSheetSettle(from, to, speed);
    assert.equal(motion.heightAt(0), from);
    assert.equal(motion.heightAt(motion.duration), to);
    for (let ms = 1; ms < motion.duration; ms++) assert.ok((motion.heightAt(ms) - motion.heightAt(ms - 1)) * (to - from) >= 0);
  }
});

test('mapSheetRubberBandHeight tracks 1:1 below high and damps above it', () => {
  assert.equal(mapSheetRubberBandHeight(0, 680), 0);
  assert.equal(mapSheetRubberBandHeight(400, 680), 400);
  assert.equal(mapSheetRubberBandHeight(680, 680), 680);
  const above = mapSheetRubberBandHeight(698, 680);
  assert.ok(above > 680 && above < 698);
  const far = mapSheetRubberBandHeight(800, 680);
  assert.ok(far <= 680 + 18);
  assert.equal(mapSheetRubberBandHeight(-10, 680), 0);
});

test('mapSheetDismissOpacity is 1 at or above low and fades below it', () => {
  assert.equal(mapSheetDismissOpacity(170, 170), 1);
  assert.equal(mapSheetDismissOpacity(200, 170), 1);
  assert.equal(mapSheetDismissOpacity(0, 170), 0.68);
  const mid = mapSheetDismissOpacity(85, 170);
  assert.ok(mid > 0.68 && mid < 1);
  assert.ok(mapSheetDismissOpacity(100, 170) > mapSheetDismissOpacity(50, 170));
  assert.equal(mapSheetDismissOpacity(100, 0), 1);
});

test('closing keeps the sheet GPU-locked off-screen so React unmount is the only visual change', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  let level: MapSheetLevel = 'middle';
  let nextFrame: FrameRequestCallback | undefined;
  const style = new Map<string, string>();
  const pageStyle = new Map<string, string>();
  // Directly-assigned style props (sheet.style.transform, .opacity, .pointer-events)
  // need their own bucket because the Map only captures setProperty calls.
  const direct: Record<string, string | undefined> = {};
  const properties = (values: Map<string, string>, directStore?: Record<string, string | undefined>) => new Proxy({
    setProperty: (key: string, value: string) => values.set(key, value),
    removeProperty: (key: string) => { values.delete(key); if (directStore) directStore[key] = undefined; },
  }, {
    set(target, key: string, value) {
      if (directStore) directStore[key] = value;
      return Reflect.set(target, key, value);
    },
  });
  const sheet = {
    dataset: { mapLevel: level } as { sheetMotion?: string; mapLevel?: string },
    scrollTop: 0,
    style: properties(style, direct),
    parentElement: { append() {} },
    closest: () => ({ style: properties(pageStyle) }),
    getBoundingClientRect: () => ({ height: heights[level] }),
  };
  const globals = {
    document: { createElement: () => ({
      style: { cssText: '' }, setAttribute() {}, remove() {},
      getBoundingClientRect() {
        const stop = /--map-sheet-(low|middle|high)-height/.exec(this.style.cssText)![1] as MapSheetLevel;
        return { height: heights[stop] };
      },
    }) },
    requestAnimationFrame: (callback: FrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelAnimationFrame: () => { nextFrame = undefined; },
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  function fireFrame(elapsed = 500) {
    const seed = nextFrame; nextFrame = undefined;
    assert.ok(seed);
    const start = performance.now();
    seed(start);
    const followup = nextFrame as FrameRequestCallback | undefined;
    if (followup) { nextFrame = undefined; followup(start + elapsed); }
  }
  let closed = false;
  const controller = createMapSheetDrag(sheet as unknown as HTMLElement,
    () => ({ level, onLevel: next => { level = next; sheet.dataset.mapLevel = next; } }),
    () => { closed = true; });
  // Finish the opening animation.
  fireFrame();
  // Now settle to closed; finish() must leave transform + opacity locked so the
  // sheet stays off-screen until React's setSheet(undefined) commit unmounts it.
  controller.settle('closed');
  fireFrame();
  // close() fired exactly once at finish, before any unlock.
  assert.equal(closed, true);
  // The sheet is held at height 0 via transform, not reverted to the resting
  // height (which would flash for one paint before React removes the node).
  const transform = direct.transform;
  assert.ok(transform && transform.includes(`${heights.high}px`),
    `expected sheet translated off-screen by anchors.high=${heights.high}px, got ${transform}`);
  // Opacity is forced to 0 even though mapSheetDismissOpacity would allow 0.68 at height=0.
  assert.equal(direct.opacity, '0');
  // Pointer-events muted so the hidden sheet can't catch taps while React unmounts.
  assert.equal(direct.pointerEvents, 'none');
  assert.equal(sheet.dataset.sheetMotion, 'closing');
  // The page-wide map-sheet-height collapses to 0 so the camera controls settle at the bottom.
  assert.equal(pageStyle.get('--live-field-map-sheet-height'), '0px');
  // The motion-height lock is still in place — reset() was deliberately skipped.
  assert.equal(style.get('--map-sheet-motion-height'), `${heights.high}px`);
  // destroy() (fires in useLayoutEffect cleanup when React unmounts the sheet)
  // is what finally releases the lock. After destroy, the DOM is clean.
  controller.destroy();
  assert.equal(style.size, 0);
  assert.equal(sheet.dataset.sheetMotion, undefined);
});

test('an async onLevel keeps the sheet GPU-pinned at the target height until sync() reports the React commit', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  let level: MapSheetLevel = 'middle';
  // Async React: onLevel does NOT touch sheet.dataset.mapLevel. finish() must
  // therefore keep transform+lock in place so the sheet stays pinned at the
  // target height until the surrounding code calls sync() after commit.
  let nextFrame: FrameRequestCallback | undefined;
  const style = new Map<string, string>();
  const pageStyle = new Map<string, string>();
  const direct: Record<string, string | undefined> = {};
  const properties = (values: Map<string, string>, directStore?: Record<string, string | undefined>) => new Proxy({
    setProperty: (key: string, value: string) => values.set(key, value),
    removeProperty: (key: string) => { values.delete(key); if (directStore) directStore[key] = undefined; },
  }, {
    set(_, key: string, value) { if (directStore) directStore[key] = value; return true; },
  });
  const sheet = {
    dataset: { mapLevel: level } as { sheetMotion?: string; mapLevel?: string },
    scrollTop: 0,
    style: properties(style, direct),
    parentElement: { append() {} },
    closest: () => ({ style: properties(pageStyle) }),
    getBoundingClientRect: () => ({ height: heights[level] }),
  };
  const globals = {
    document: { createElement: () => ({
      style: { cssText: '' }, setAttribute() {}, remove() {},
      getBoundingClientRect() {
        const stop = /--map-sheet-(low|middle|high)-height/.exec(this.style.cssText)![1] as MapSheetLevel;
        return { height: heights[stop] };
      },
    }) },
    requestAnimationFrame: (callback: FrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelAnimationFrame: () => { nextFrame = undefined; },
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  function fireFrame(elapsed = 500) {
    const seed = nextFrame; nextFrame = undefined;
    assert.ok(seed);
    const start = performance.now();
    seed(start);
    const followup = nextFrame as FrameRequestCallback | undefined;
    if (followup) { nextFrame = undefined; followup(start + elapsed); }
  }
  const controller = createMapSheetDrag(sheet as unknown as HTMLElement,
    () => ({ level, onLevel: next => { level = next; } }), // async: no dataset.mapLevel write
    () => {});
  fireFrame();
  // middle -> low is deferred-present; finish() can't reset until sync() lands.
  controller.settle('low');
  fireFrame();
  // React state progressed via onLevel, but the async mock has NOT committed
  // the DOM attribute yet — data-map-level still reflects the pre-settle stop.
  assert.equal(level, 'low');
  assert.equal(sheet.dataset.mapLevel, 'middle');
  // The sheet is still GPU-pinned at the new target height — transform matches
  // anchors.high - heights.low, so there's zero flash to the previous rest.
  const transform = direct.transform;
  assert.ok(transform && transform.includes(`${heights.high - heights.low}px`),
    `expected sheet pinned at target height ${heights.high - heights.low}px, got ${transform}`);
  assert.equal(style.get('--map-sheet-motion-height'), `${heights.high}px`);
  // Page-wide height already updated to the new resting layout.
  assert.equal(pageStyle.get('--live-field-map-sheet-height'), `${heights.low}px`);
  // Now React commits; useLayoutEffect calls sync(next), which releases the lock.
  sheet.dataset.mapLevel = 'low';
  controller.sync('low');
  assert.equal(style.size, 0);
  assert.equal(sheet.dataset.sheetMotion, 'rest');
  controller.destroy();
});

test('a synchronous onLevel mock that mutates data-map-level unlocks immediately with no pending handoff', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  let level: MapSheetLevel = 'middle';
  let nextFrame: FrameRequestCallback | undefined;
  const style = new Map<string, string>();
  const pageStyle = new Map<string, string>();
  const properties = (values: Map<string, string>) => ({
    setProperty: (key: string, value: string) => values.set(key, value),
    removeProperty: (key: string) => values.delete(key),
  });
  const sheet = {
    dataset: { mapLevel: level } as { sheetMotion?: string; mapLevel?: string },
    scrollTop: 0,
    style: properties(style),
    parentElement: { append() {} },
    closest: () => ({ style: properties(pageStyle) }),
    getBoundingClientRect: () => ({ height: heights[level] }),
  };
  const globals = {
    document: { createElement: () => ({
      style: { cssText: '' }, setAttribute() {}, remove() {},
      getBoundingClientRect() {
        const stop = /--map-sheet-(low|middle|high)-height/.exec(this.style.cssText)![1] as MapSheetLevel;
        return { height: heights[stop] };
      },
    }) },
    requestAnimationFrame: (callback: FrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelAnimationFrame: () => { nextFrame = undefined; },
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  function fireFrame(elapsed = 500) {
    const seed = nextFrame; nextFrame = undefined;
    assert.ok(seed);
    const start = performance.now();
    seed(start);
    const followup = nextFrame as FrameRequestCallback | undefined;
    if (followup) { nextFrame = undefined; followup(start + elapsed); }
  }
  const controller = createMapSheetDrag(sheet as unknown as HTMLElement,
    () => ({ level, onLevel: next => { level = next; sheet.dataset.mapLevel = next; } }),
    () => {});
  fireFrame();
  controller.settle('low');
  fireFrame();
  // Synchronous mock updated dataset in onLevel — finish() unlocks immediately.
  assert.equal(level, 'low');
  assert.equal(sheet.dataset.mapLevel, 'low');
  assert.equal(pageStyle.get('--live-field-map-sheet-height'), `${heights.low}px`);
  assert.equal(style.size, 0);
  assert.equal(sheet.dataset.sheetMotion, 'rest');
  controller.destroy();
});

test('a refused dismissal restores the sheet visibly instead of leaving it invisible with the map inert', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  let level: MapSheetLevel = 'middle';
  let nextFrame: FrameRequestCallback | undefined;
  const style = new Map<string, string>();
  const pageStyle = new Map<string, string>();
  const direct: Record<string, string | undefined> = {};
  const properties = (values: Map<string, string>, directStore?: Record<string, string | undefined>) => new Proxy({
    setProperty: (key: string, value: string) => values.set(key, value),
    removeProperty: (key: string) => { values.delete(key); if (directStore) directStore[key] = undefined; },
  }, {
    set(_, key: string, value) { if (directStore) directStore[key] = value; return true; },
  });
  const sheet = {
    dataset: { mapLevel: level } as { sheetMotion?: string; mapLevel?: string },
    scrollTop: 0,
    style: properties(style, direct),
    parentElement: { append() {} },
    closest: () => ({ style: properties(pageStyle) }),
    getBoundingClientRect: () => ({ height: heights[level] }),
  };
  const globals = {
    document: { createElement: () => ({
      style: { cssText: '' }, setAttribute() {}, remove() {},
      getBoundingClientRect() {
        const stop = /--map-sheet-(low|middle|high)-height/.exec(this.style.cssText)![1] as MapSheetLevel;
        return { height: heights[stop] };
      },
    }) },
    requestAnimationFrame: (callback: FrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelAnimationFrame: () => { nextFrame = undefined; },
    matchMedia: () => ({ matches: false }),
    ResizeObserver: class { observe() {} disconnect() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  function fireFrame(elapsed = 500) {
    const seed = nextFrame; nextFrame = undefined;
    assert.ok(seed);
    const start = performance.now();
    seed(start);
    const followup = nextFrame as FrameRequestCallback | undefined;
    if (followup) { nextFrame = undefined; followup(start + elapsed); }
  }
  let closeCalls = 0;
  const controller = createMapSheetDrag(sheet as unknown as HTMLElement,
    () => ({ level, onLevel: next => { level = next; sheet.dataset.mapLevel = next; } }),
    () => { closeCalls += 1; return false; });
  fireFrame();
  controller.settle('closed');
  // Advance through an intermediate closing frame so the sheet actually moves
  // downward before close() refuses, exercising the full return animation.
  const closeSeed = nextFrame; nextFrame = undefined;
  assert.ok(closeSeed);
  const t0 = performance.now();
  closeSeed(t0);
  const closeMid = nextFrame as FrameRequestCallback | undefined; nextFrame = undefined;
  assert.ok(closeMid);
  closeMid(t0 + 60);
  const midTranslate = /translate3d\(0,\s*(-?\d+(?:\.\d+)?)px/.exec(direct.transform ?? '');
  assert.ok(midTranslate && parseFloat(midTranslate[1]) > heights.high - heights.middle);
  const closeEnd = nextFrame as FrameRequestCallback | undefined; nextFrame = undefined;
  assert.ok(closeEnd);
  closeEnd(t0 + 500);
  // close() was consulted exactly once and explicitly refused, triggering restoration.
  assert.equal(closeCalls, 1);
  assert.equal(sheet.dataset.sheetMotion, 'settling');
  assert.notEqual(direct.opacity, '0');
  assert.notEqual(direct.pointerEvents, 'none');
  // Drain restoration frames so the sheet visibly returns to its resting stop.
  fireFrame();
  assert.equal(level, 'middle');
  assert.equal(sheet.dataset.sheetMotion, 'rest');
  assert.equal(pageStyle.get('--live-field-map-sheet-height'), `${heights.middle}px`);
  assert.equal(style.size, 0);
  controller.destroy();
});

function installDragGlobals(t: TestContext, heights: Record<MapSheetLevel, number>,
  reducedMotion = false) {
  let nextFrame: FrameRequestCallback | undefined;
  let resize: (() => void) | undefined;
  const globals = {
    document: { createElement: () => ({
      style: { cssText: '' }, setAttribute() {}, remove() {},
      getBoundingClientRect() {
        const stop = /--map-sheet-(low|middle|high)-height/.exec(this.style.cssText)![1] as MapSheetLevel;
        return { height: heights[stop] };
      },
    }) },
    requestAnimationFrame: (callback: FrameRequestCallback) => { nextFrame = callback; return 1; },
    cancelAnimationFrame: () => { nextFrame = undefined; },
    matchMedia: () => ({ matches: reducedMotion }),
    ResizeObserver: class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : Reflect.deleteProperty(globalThis, key));
  }
  return {
    fire(elapsed = 500) {
      const seed = nextFrame; nextFrame = undefined;
      assert.ok(seed);
      const start = performance.now();
      seed(start);
      const followup = nextFrame as FrameRequestCallback | undefined;
      if (followup) { nextFrame = undefined; followup(start + elapsed); }
    },
    frameAt(elapsed: number) {
      const seed = nextFrame; nextFrame = undefined;
      assert.ok(seed);
      const start = performance.now();
      seed(start);
      const mid = nextFrame as FrameRequestCallback | undefined;
      if (mid) { nextFrame = undefined; mid(start + elapsed); }
    },
    resize: () => resize?.(),
  };
}

function installDragSheet(initialLevel: MapSheetLevel, heights: Record<MapSheetLevel, number>) {
  let level = initialLevel;
  const style = new Map<string, string>();
  const pageStyle = new Map<string, string>();
  const dataset: { sheetMotion?: string; mapLevel?: string; mapMorph?: string; mapExpand?: string } = { mapLevel: level };
  // Production code mixes setProperty (for CSS custom props) with direct
  // property assignment (style.transform, style.opacity, style.willChange,
  // style.pointerEvents). A Proxy folds both into the same map so
  // state.style.size === 0 genuinely catches residual inline styles — not just
  // leftover CSS vars. removeProperty uses kebab-case; direct assignment uses
  // camelCase, so we normalize on write.
  const camelToKebab = (key: string) => key.replace(/[A-Z]/g, c => '-' + c.toLowerCase());
  const properties = (values: Map<string, string>) => new Proxy({
    setProperty: (key: string, value: string) => values.set(key, value),
    removeProperty: (key: string) => values.delete(key),
  }, {
    set(target, key: string | symbol, value) {
      if (typeof key === 'string' && key !== 'setProperty' && key !== 'removeProperty') {
        values.set(camelToKebab(key), String(value));
      }
      return Reflect.set(target, key, value);
    },
  });
  const sheet = {
    dataset,
    scrollTop: 0,
    style: properties(style),
    parentElement: { append() {} },
    closest: () => ({ style: properties(pageStyle) }),
    getBoundingClientRect: () => ({ height: heights[level] }),
  };
  return { sheet, style, pageStyle, dataset, get level() { return level; },
    set level(next: MapSheetLevel) { level = next; } };
}

test('--map-sheet-expand follows the low..middle band during drag, and data-map-morph marks only low ↔ non-low commits', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire(); // finish opening
  assert.equal(state.style.size, 0);
  assert.equal(state.dataset.mapMorph, undefined);

  // Drag middle → low. Expand decreases toward 0 as height drops from middle toward low.
  controller.begin({ y: 500, at: 0 });
  // Finger moves down 80px: visible height drops from 260 → 180 (expand ≈ 0.43).
  controller.move({ y: 580, at: 100 });
  const midDrag = parseFloat(state.style.get('--map-sheet-expand') ?? '1');
  assert.ok(midDrag < 0.5, `expected expand < 0.5 while dragging toward low, got ${midDrag}`);
  // move() runs during drag; data-map-morph stays clear because the continuous --map-sheet-expand already fades content.
  assert.equal(state.dataset.mapMorph, undefined);
  controller.release({ y: 580, at: 160 });
  env.fire();
  // Commit (middle → low) sets data-map-morph="enter-low" for the keyframe.
  assert.equal(state.level, 'low');
  assert.equal(state.dataset.mapMorph, 'enter-low');
  assert.equal(state.style.size, 0); // unlock cleared every inline style

  // Programmatic low → middle settle exercises the mirror morph hook; in low state the commit happens early inside settle().
  controller.settle('middle');
  assert.equal(state.level, 'middle');
  assert.equal(state.dataset.mapMorph, 'enter-full');
  env.fire();
  assert.equal(state.style.size, 0);
  controller.destroy();
});

test('middle ↔ high settle does not set data-map-morph because neither side crosses the low boundary', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire(); // opening
  delete state.dataset.mapMorph;
  controller.settle('high');
  env.fire();
  assert.equal(state.level, 'high');
  assert.equal(state.dataset.mapMorph, undefined);
  controller.settle('middle');
  env.fire();
  assert.equal(state.level, 'middle');
  assert.equal(state.dataset.mapMorph, undefined);
  controller.destroy();
});

test('opening pins --map-sheet-expand to the destination bucket so content does not flicker through the low band', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.frameAt(60); // mid-open, visible height still well below middle
  const expand = state.style.get('--map-sheet-expand');
  assert.equal(expand, '1.0000',
    `opening to middle must pin --map-sheet-expand at 1 (saw ${expand}) so the non-low layout does not momentarily fade`);
  env.fire();
  assert.equal(state.style.size, 0);
  controller.destroy();
});

test('closing freezes --map-sheet-expand at the pre-close level so detail content stays visible during translate-away', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire();
  controller.settle('closed');
  env.frameAt(60); // mid-close animation while still visible
  const expand = state.style.get('--map-sheet-expand');
  assert.equal(expand, '1.0000',
    `closing from middle must freeze --map-sheet-expand at 1 (pre-close level), saw ${expand}`);
  controller.destroy();
});

test('begin, suspend and destroy each leave the sheet at rest with no leftover inline styles or morph attribute', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire();
  // suspend during a drag: the sheet must snap to a real stop with no dangling styles.
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 420, at: 90 });
  controller.suspend();
  assert.equal(state.style.size, 0);
  assert.equal(state.dataset.sheetMotion, 'rest');
  assert.equal(state.dataset.mapMorph, undefined);
  // suspend during an in-flight settle: same guarantees — suppressMorph prevents a stale attribute.
  controller.settle('low');
  controller.suspend();
  assert.equal(state.style.size, 0);
  assert.equal(state.dataset.sheetMotion, 'rest');
  assert.equal(state.dataset.mapMorph, undefined);
  // destroy wipes dataset.sheetMotion and leaves the sheet clean.
  controller.destroy();
  assert.equal(state.style.size, 0);
  assert.equal(state.dataset.sheetMotion, undefined);
  assert.equal(state.dataset.mapMorph, undefined);
});

test('prefers-reduced-motion: reduce skips data-map-morph entirely across low ↔ non-low commits', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights, true); // matchMedia('(prefers-reduced-motion: reduce)') -> matches
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  // With reduced motion, settle takes the immediate path; finish() runs synchronously.
  controller.settle('low');
  assert.equal(state.level, 'low');
  assert.equal(state.dataset.mapMorph, undefined);
  controller.settle('middle');
  assert.equal(state.level, 'middle');
  assert.equal(state.dataset.mapMorph, undefined);
  controller.destroy();
  void env;
});

test('resize() mid-open preserves opening: height is not reset to 0, --map-sheet-expand stays pinned, settle still runs 180ms', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  // Local sheet with direct-property capture — so we can read the transform
  // across the resize and confirm the paint didn't restart from height 0.
  let level: MapSheetLevel = 'middle';
  const style = new Map<string, string>();
  const pageStyle = new Map<string, string>();
  const direct: Record<string, string | undefined> = {};
  const properties = (values: Map<string, string>, directStore?: Record<string, string | undefined>) => new Proxy({
    setProperty: (key: string, value: string) => values.set(key, value),
    removeProperty: (key: string) => { values.delete(key); if (directStore) directStore[key] = undefined; },
  }, {
    set(_, key: string, value) { if (directStore) directStore[key] = value; return true; },
  });
  const sheet = {
    dataset: { mapLevel: level } as { sheetMotion?: string; mapLevel?: string },
    scrollTop: 0,
    style: properties(style, direct),
    parentElement: { append() {} },
    closest: () => ({ style: properties(pageStyle) }),
    getBoundingClientRect: () => ({ height: heights[level] }),
  };
  const controller = createMapSheetDrag(sheet as unknown as HTMLElement,
    () => ({ level, onLevel: next => { level = next; sheet.dataset.mapLevel = next; } }),
    () => {});
  // Mid-opening frame very early into the 180ms spring, so visible height is
  // still well below the low anchor (120) — the scenario where a 'follow'
  // expand would collapse to 0 and flash content out.
  env.frameAt(30);
  assert.equal(style.get('--map-sheet-expand'), '1.0000',
    'opening to middle must pin --map-sheet-expand at 1');
  const beforeMatch = /translate3d\(0,\s*(-?\d+(?:\.\d+)?)px/.exec(direct.transform ?? '');
  assert.ok(beforeMatch, `expected mid-opening transform, got ${direct.transform}`);
  const beforeHeight = heights.high - parseFloat(beforeMatch[1]);
  assert.ok(beforeHeight > 0 && beforeHeight < heights.low,
    `expected mid-open height between 0 and low (${heights.low}), saw ${beforeHeight}`);
  // A safe-area shift changes the high anchor mid-open; resize retargets the settle.
  heights.high = 672;
  env.resize();
  // Expand must stay pinned at 1 — switching to 'follow' here would read ≈0 at the current height.
  assert.equal(style.get('--map-sheet-expand'), '1.0000',
    'resize mid-open must preserve expandMode=1 rather than switching to follow');
  const afterMatch = /translate3d\(0,\s*(-?\d+(?:\.\d+)?)px/.exec(direct.transform ?? '');
  assert.ok(afterMatch);
  const afterHeight = heights.high - parseFloat(afterMatch[1]);
  assert.ok(afterHeight > 0 && Math.abs(afterHeight - beforeHeight) < 1,
    `retarget must continue from the current visible height, not reset to 0 (pre=${beforeHeight}, post=${afterHeight})`);
  // The retargeted settle must still finish within MAP_SHEET_OPEN_DURATION_MS (180ms).
  // A regular settle from the current height to middle would be ~260ms.
  env.frameAt(MAP_SHEET_OPEN_DURATION_MS + 10);
  assert.equal(sheet.dataset.sheetMotion, 'rest',
    'opening retarget must finish within 180ms — a regular settle would still be in flight');
  controller.destroy();
});

test('settle("closed") during a mid-settle freezes --map-sheet-expand at the last painted value', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire(); // finish opening
  // middle → low in 'follow' mode so --map-sheet-expand animates with the height.
  controller.settle('low');
  env.frameAt(60); // mid-animation: expand sits between 0 and 1.
  const painted = state.style.get('--map-sheet-expand');
  const paintedValue = parseFloat(painted ?? '0');
  assert.ok(paintedValue > 0 && paintedValue < 1,
    `expected mid-animation --map-sheet-expand between 0 and 1, saw ${painted}`);
  // Interrupt with a close. Before the fix, expandMode fell back to displayedLevel's bucket
  // (= 1 for middle) and snapped --map-sheet-expand to '1.0000', flashing detail content.
  controller.settle('closed');
  assert.equal(state.style.get('--map-sheet-expand'), painted,
    `closing mid-settle must freeze --map-sheet-expand at the last drawn value (${painted})`);
  controller.destroy();
});

test('data-map-expand="blending" is set only while expand < 1 and cleared at rest, on reset() and on destroy()', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire(); // finish opening — at rest, no blending.
  assert.equal(state.dataset.mapExpand, undefined);

  // High-level scroll/drag: height stays ≥ middle so expand is pinned at 1 and
  // the CSS GPU-compositing rule must never engage over the dense product table.
  controller.settle('high');
  env.fire();
  assert.equal(state.dataset.mapExpand, undefined);
  controller.begin({ y: 400, at: 0 });
  controller.move({ y: 380, at: 60 }); // small upward overshoot — height stays above middle
  assert.equal(state.dataset.mapExpand, undefined,
    'high-level drag with height >= middle must not mark blending');
  controller.release({ y: 380, at: 80 });
  env.fire();
  assert.equal(state.dataset.mapExpand, undefined);

  // Drag high → low crosses the low↔middle band: expand < 1 → blending set.
  // Start y=400, finger slides down to y=820 → 420px travel pulls the 640-tall
  // sheet down to height 220 (below middle=260) so raw expand falls below 1.
  controller.begin({ y: 400, at: 100 });
  controller.move({ y: 820, at: 200 });
  const midExpand = parseFloat(state.style.get('--map-sheet-expand') ?? '1');
  assert.ok(midExpand < 0.999, `expected mid-drag expand < 1, saw ${midExpand}`);
  assert.equal(state.dataset.mapExpand, 'blending',
    'crossing the low↔middle band mid-drag must set data-map-expand="blending"');
  controller.release({ y: 820, at: 240 });
  env.fire();
  // Settled at low: reset() cleared the attribute.
  assert.equal(state.dataset.mapExpand, undefined,
    'reset() after settling must clear data-map-expand');
  assert.equal(state.level, 'low');

  // destroy() leaves the dataset clean even if a frame left an attribute behind.
  controller.settle('middle');
  env.frameAt(40); // mid-settle: likely in blending band
  controller.destroy();
  assert.equal(state.dataset.mapExpand, undefined,
    'destroy() must remove data-map-expand');
});

test('catching a closing middle sheet in the low↔middle band preserves --map-sheet-expand at the frozen value, then blends back to follow within 48px', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire(); // finish opening
  controller.settle('closed');
  // Fire ~30ms of the close animation so the sheet's visible height is still
  // between low(120) and middle(260). The close path's expandMode = lastExpand
  // keeps --map-sheet-expand frozen at 1 even as height drops.
  env.frameAt(30);
  const frozen = state.style.get('--map-sheet-expand');
  assert.equal(frozen, '1.0000', `closing mid-animation freezes expand at pre-close level, saw ${frozen}`);

  // Finger catches the closing sheet while it sits in the low↔middle band.
  // Without the bias, begin() would switch to 'follow' and paint() would snap
  // --map-sheet-expand down to the natural height-driven value (< 1).
  controller.begin({ y: 500, at: 300 });
  const firstExpand = state.style.get('--map-sheet-expand');
  assert.equal(firstExpand, '1.0000',
    `grabbing the sheet must preserve --map-sheet-expand at lastExpand (1.0000), saw ${firstExpand}`);

  // 8px of travel: bias has decayed only to (1 − 8/48) ≈ 0.833, so expand
  // still sits well above 0.85 even though the raw progress is lower.
  controller.move({ y: 492, at: 320 });
  const nearExpand = parseFloat(state.style.get('--map-sheet-expand') ?? '0');
  assert.ok(nearExpand > 0.85, `within 8px of travel expand must still be near 1, saw ${nearExpand}`);

  // Drag past the 48px decay window — drag.maxTravel saturates, bias is dead,
  // expand tracks the raw height exactly.
  controller.move({ y: 440, at: 400 }); // |travel| = 60 ≥ 48
  const naturalExpand = parseFloat(state.style.get('--map-sheet-expand') ?? '0');
  // Resampling the same frame must land on the same steady-state value —
  // another identical 'follow' paint cannot revive a decayed bias.
  controller.move({ y: 440, at: 400 });
  const resampled = parseFloat(state.style.get('--map-sheet-expand') ?? '0');
  assert.equal(resampled, naturalExpand,
    'after 48px of travel, expand must be steady-state follow with no residual bias');

  // Folding the finger all the way back to the start y: drag.maxTravel stays
  // at 60 (monotonic peak), so decay stays at 0 and expand reflects the raw
  // progress at the start height — NOT a phantom-revived 1.0000.
  controller.move({ y: 500, at: 460 });
  const foldedExpand = parseFloat(state.style.get('--map-sheet-expand') ?? '0');
  assert.ok(foldedExpand < 0.5,
    `returning to start must not resurrect a decayed bias — expand should follow raw (saw ${foldedExpand})`);

  controller.release({ y: 500, at: 470 });
  env.fire();
  controller.destroy();
});

test('releasing after a tiny drag carries --map-sheet-expand through the settle first frame with no snap, then converges by rest', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire(); // finish opening
  // Start a close so --map-sheet-expand is frozen at 1 with the sheet sitting
  // in the low↔middle band — a realistic "catch the closing drawer" scenario.
  controller.settle('closed');
  env.frameAt(30);
  assert.equal(state.style.get('--map-sheet-expand'), '1.0000');

  // Catch with a tiny 12px pull — well under the 48px decay window, so the
  // drag.expandBias has only partially decayed and lastExpand sits below 1.
  controller.begin({ y: 500, at: 300 });
  controller.move({ y: 488, at: 320 });
  const preRelease = state.style.get('--map-sheet-expand');
  assert.ok(preRelease && parseFloat(preRelease) < 1,
    `with 12px of drag the bias has partially decayed; expected expand < 1, saw ${preRelease}`);

  // Release without further movement. The settle must pick up at exactly the
  // same --map-sheet-expand value — settleExpandBias carries lastExpand across
  // the drag → settle handoff so paint(start, anchors, 0) produces lastExpand.
  controller.release({ y: 488, at: 330 });
  const firstFrame = state.style.get('--map-sheet-expand');
  assert.equal(firstFrame, preRelease,
    `first --map-sheet-expand after release must match the last drag frame (${preRelease}), saw ${firstFrame}`);

  // Run the settle to completion; reset() clears every inline style and
  // settleExpandBias so nothing lingers.
  env.fire();
  assert.equal(state.style.size, 0);
  controller.destroy();
});

test('catching a drawer that is still settling preserves --map-sheet-expand across the second grab with no snap to raw height progress', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire(); // finish opening
  // Start a close so --map-sheet-expand is frozen at 1 with the sheet sitting
  // in the low↔middle band — the setup for a user catching the closing drawer.
  controller.settle('closed');
  env.frameAt(30);
  assert.equal(state.style.get('--map-sheet-expand'), '1.0000');
  // First catch during the close animation; drag.expandBias preserves lastExpand.
  controller.begin({ y: 500, at: 300 });
  // Gentle 12px pull downward — still within the 48px bias-decay window, so the
  // paint carries lastExpand across the catch.
  controller.move({ y: 512, at: 320 });
  // Release switches to a 'follow'-mode settle; its first paint carries
  // lastExpand via settleExpandBias so there is no snap at the handoff.
  controller.release({ y: 512, at: 330 });
  // Advance the settle by one mid-flight frame. settleExpandBias melts a bit,
  // so lastExpand drifts away from the natural raw-height value.
  env.frameAt(30);
  const midSettle = state.style.get('--map-sheet-expand');
  assert.ok(midSettle !== undefined, 'mid-settle paint must have written --map-sheet-expand');
  const midValue = parseFloat(midSettle ?? '0');
  assert.ok(midValue > 0 && midValue < 1,
    `mid-settle expand must sit between 0 and 1 to prove the bias is live, saw ${midSettle}`);
  // Second catch while the settle is still in flight. expandMode is now
  // 'follow' (not a pinned number), so the previous expandBias gate skipped
  // and paint() snapped --map-sheet-expand down to the raw height-driven value.
  // begin() must compute a bias unconditionally from lastExpand - rawExpand(from)
  // so the first drag frame continues from midSettle without any jump.
  controller.begin({ y: 490, at: 500 });
  const secondFirstFrame = state.style.get('--map-sheet-expand');
  assert.equal(secondFirstFrame, midSettle,
    `second begin must preserve the last painted --map-sheet-expand (${midSettle}), saw ${secondFirstFrame}`);
  controller.destroy();
});

test('a short swipe-up from low releases below middle and commits with data-map-morph="enter-full"', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('low', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire(); // finish opening at low
  // Crisp 40px flick up in 20ms — launch > 1.85 and travel ≥ 24 → fling to high.
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 460, at: 20 });
  controller.release({ y: 460, at: 25 });
  assert.equal(state.level, 'high');
  // Release height = 120 + 40 = 160 (below middle=260), so markMorph receives
  // alreadyExpanded=false → 'enter-full'. The continuous --map-sheet-expand
  // then owns the fade for the newly-visible non-low sections during settle,
  // so height crossing middle does NOT trigger a second reveal fade.
  assert.equal(state.dataset.mapMorph, 'enter-full');
  controller.destroy();
});

test('a long drag from low past middle commits with data-map-morph="enter-full-reveal"', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('low', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire();
  // 200px drag in 100ms: visible height climbs to 120 + 200 = 320, well past
  // middle=260. Release there — markMorph sees alreadyExpanded=true →
  // 'enter-full-reveal' plays the one-time fade for the extras.
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 300, at: 100 });
  controller.release({ y: 300, at: 150 });
  assert.notEqual(state.level, 'low');
  assert.equal(state.dataset.mapMorph, 'enter-full-reveal');
  controller.destroy();
});

test('re-grabbing an in-flight enter-full-reveal fade does not clear data-map-morph', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('low', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire();
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 300, at: 100 });
  controller.release({ y: 300, at: 150 });
  assert.equal(state.dataset.mapMorph, 'enter-full-reveal');
  // Second grab lands immediately after release; the 155ms extras fade must
  // keep running rather than popping — begin() leaves enter-full-reveal alone.
  controller.begin({ y: 300, at: 160 });
  assert.equal(state.dataset.mapMorph, 'enter-full-reveal');
  // suspend() is a documented clear path; verify it still tears the hook down.
  controller.suspend();
  assert.equal(state.dataset.mapMorph, undefined);
  controller.destroy();
});

test('reverse-pulling below middle while enter-full-reveal is fading hands opacity back to the finger', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('low', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire();
  // Long drag past middle lands with enter-full-reveal (release ≥ middle).
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 300, at: 100 });
  controller.release({ y: 300, at: 150 });
  assert.equal(state.dataset.mapMorph, 'enter-full-reveal');
  // Grab again mid-fade — the reveal hook must persist so it can finish.
  controller.begin({ y: 300, at: 160 });
  assert.equal(state.dataset.mapMorph, 'enter-full-reveal');
  // Reverse-pulling the finger back below middle drops expand under 1 and
  // enters the blending band — the reveal keyframe and --map-sheet-expand
  // would otherwise fight over the extras' opacity. paint() must clear the
  // one-time reveal and let data-map-expand="blending" own the fade.
  controller.move({ y: 500, at: 180 });
  assert.equal(state.dataset.mapMorph, undefined);
  assert.equal(state.dataset.mapExpand, 'blending');
  controller.destroy();
});

test('programmatic settle(low) mid enter-full-reveal hands opacity to settleExpandBias and lands clean', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('low', heights);
  // Single synthetic clock: paint() reads performance.now() to compute the
  // one-time reveal opacity, and env.frameAt derives its seed/mid timestamps
  // from the same source. Pinning both to a controllable `now` removes real
  // wall-clock drift from the post-interrupt --map-sheet-expand assertion
  // so CI can't flake on whichever millisecond the paint frame happens to run.
  let now = 1000;
  const originalNow = performance.now;
  performance.now = () => now;
  t.after(() => { performance.now = originalNow; });
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire();
  // Long drag past middle → release triggers enter-full-reveal; the sheet
  // sits at height ≈ 320 with --map-sheet-expand = 1 and the extras fading
  // in over 155ms via the keyframe (not --map-sheet-expand).
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 300, at: 100 });
  controller.release({ y: 300, at: 150 });
  assert.equal(state.dataset.mapMorph, 'enter-full-reveal');
  // Advance the synthetic clock and the rAF frame TOGETHER by the same elapsed
  // ms so the reveal and settle clocks agree on how much time has passed. At
  // elapsed=40 the reveal has painted revealed = easeRevealProgress(40/155)
  // ≈ 0.78 while the sheet has just crossed middle so raw ≈ 0.98 — well below
  // the 0.999 gate, so the interrupt branch fires. Without the !drag seed of
  // settleExpandBias, that first mid-flight frame would snap --map-sheet-expand
  // to raw and pop the extras fully opaque for one frame before fading out.
  const elapsed = 40;
  now += elapsed;
  controller.settle('low');
  env.frameAt(elapsed);
  const value = parseFloat(state.style.get('--map-sheet-expand') ?? '1');
  const motion = mapSheetSettle(320, 120, 0, 'level');
  const raw = mapSheetExpandProgress(motion.heightAt(elapsed), heights);
  // Replicate the production cubic-bezier (0.22, 1, 0.36, 1) so a tweak to
  // the reveal keyframe is caught here — the interrupt frame is the seeding
  // frame, so settleBiasOrigin equals settleProgress, decay === 1, and the
  // painted --map-sheet-expand must land exactly on `revealed`.
  const linear = elapsed / 155;
  const x1 = 0.22, y1 = 1, x2 = 0.36, y2 = 1;
  const xOf = (u: number) => 3 * (1 - u) ** 2 * u * x1 + 3 * (1 - u) * u * u * x2 + u ** 3;
  const dxOf = (u: number) => 3 * (1 - u) ** 2 * x1 + 6 * (1 - u) * u * (x2 - x1) + 3 * u * u * (1 - x2);
  let u = linear;
  for (let i = 0; i < 4; i++) {
    const dx = dxOf(u);
    if (dx === 0) break;
    u -= (xOf(u) - linear) / dx;
  }
  const revealed = 3 * (1 - u) ** 2 * u * y1 + 3 * (1 - u) * u * u * y2 + u ** 3;
  assert.ok(raw < 0.999,
    `test premise: the paint frame must sit below middle so the interrupt fires (raw=${raw.toFixed(4)})`);
  assert.ok(revealed < raw,
    `test premise: reveal opacity (${revealed.toFixed(4)}) must undercut raw (${raw.toFixed(4)}) so the handoff seeds the bias`);
  assert.ok(Math.abs(value - revealed) <= 0.02,
    `interrupt handoff frame must paint exactly the reveal opacity (${revealed.toFixed(4)}), saw ${value}`);
  // The interrupt also tears down the one-time reveal hook mid-paint so the
  // keyframe doesn't keep fighting --map-sheet-expand through the collapse.
  assert.notEqual(state.dataset.mapMorph, 'enter-full-reveal');
  // Finish the settle: reset() clears every inline style and the lingering
  // bias — no residual --map-sheet-expand or motion-height is left behind.
  env.fire();
  assert.equal(state.style.size, 0);
  controller.destroy();
});

test('reverse-pulling 48px back above middle after a reveal interrupt fully recovers --map-sheet-expand to 1.0000', t => {
  const heights = { low: 120, middle: 260, high: 640 };
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('low', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  env.fire();
  // Long drag past middle lands with enter-full-reveal, then immediately catch
  // the sheet mid-fade so the next drag owns the opacity hand-off.
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 300, at: 100 });
  controller.release({ y: 300, at: 150 });
  controller.begin({ y: 300, at: 160 });
  // Pull DOWN below middle to interrupt the reveal: paint() seeds expandBias
  // and reseeds biasOriginY to drag.last.y (= 400) with biasMaxTravel = 0, so
  // future travel in either direction decays from this point.
  controller.move({ y: 400, at: 200 });
  assert.equal(state.dataset.mapMorph, undefined);
  assert.equal(state.dataset.mapExpand, 'blending');
  // Reverse UP 60px (> 48px) from the interrupt seed point. Bidirectional
  // travel from biasOriginY=400 reaches biasMaxTravel=60, so decay = 0, and
  // the sheet height (280) is above middle so raw = 1 — expand recovers fully.
  controller.move({ y: 340, at: 220 });
  assert.equal(state.style.get('--map-sheet-expand'), '1.0000');
  assert.equal(state.dataset.mapExpand, undefined);
  controller.destroy();
});
