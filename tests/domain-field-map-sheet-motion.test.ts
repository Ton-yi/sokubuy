import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createMapSheetDrag } from '../src/components/fieldMapSheetDrag.ts';
import type { MapSheetLevel } from '../src/lib/field-map-sheet-motion.ts';
import {
  MAP_SHEET_CLOSE_DURATION_MS, MAP_SHEET_FREE_MAGNET_RATIO, MAP_SHEET_OPEN_DURATION_MS,
  mapSheetDestination, mapSheetDismissOpacity, mapSheetExpandProgress, mapSheetFreeClamp,
  mapSheetFreeCloseHeight, mapSheetFreeMagnetHeight, mapSheetFreeRelease, mapSheetLaunchSpeed,
  mapSheetRubberBandHeight, mapSheetSettle,
} from '../src/lib/field-map-sheet-motion.ts';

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
  // low → middle crosses the low boundary: the compact layout stays mounted
  // while it fades out and only swaps at 2/3 of the settle.
  assert.equal(level, 'low');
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

test('an async onLevel keeps the sheet GPU-pinned through the incoming fade after a late cross-low commit', async t => {
  for (const [from, to] of [['middle', 'low'], ['low', 'high']] as const) {
    await t.test(`${from} → ${to}`, t => {
      const { heights, state, env, controller, commit } = asyncSheet(t, from);
      let completions = 0;
      controller.settle(to, () => {
        assertCleanRest(state, to);
        completions++;
      });
      env.fire();
      const pinned = `translate3d(0, ${heights.high - heights[to]}px, 0)`;
      assert.equal(state.level, to);
      assert.equal(state.dataset.mapLevel, from);
      assert.equal(state.style.get('transform'), pinned);
      assert.equal(state.style.get('--map-sheet-motion-height'), `${heights.high}px`);
      assert.equal(state.pageStyle.get('--live-field-map-sheet-height'), `${heights[to]}px`);
      assert.equal(cssNumber(state.style, '--map-body-opacity'), 0);

      commit(to);
      assert.equal(cssNumber(state.style, '--map-body-opacity'), 0);
      assert.equal(state.content.inert, true);
      const duration = mapSheetSettle(heights.low, heights.middle, 0, 'level').duration / 3;
      const at = env.clock();
      at(duration / 2);
      assert.equal(state.style.get('transform'), pinned);
      assertNear(cssNumber(state.style, '--map-body-opacity'), 0.5, 'incoming layout fades at the resting height');
      assert.equal(state.content.inert, false);
      assert.equal(completions, 0);
      at(duration);
      assertCleanRest(state, to);
      if (!completions) at(duration + 16);
      assert.equal(completions, 1);
      controller.destroy();
    });
  }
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
      const start = 0;
      seed(start);
      const followup = nextFrame as FrameRequestCallback | undefined;
      if (followup) { nextFrame = undefined; followup(start + elapsed); }
    },
    frameAt(elapsed: number) {
      const seed = nextFrame; nextFrame = undefined;
      assert.ok(seed);
      const start = 0;
      seed(start);
      const mid = nextFrame as FrameRequestCallback | undefined;
      if (mid) { nextFrame = undefined; mid(start + elapsed); }
    },
    resize: () => resize?.(),
    // Seed the animation clock, then return a stepper that fires the next
    // scheduled frame at `elapsed` ms after the seed, so a test can assert
    // between consecutive frames of one settle.
    clock() {
      const seed = nextFrame; nextFrame = undefined;
      assert.ok(seed);
      const start = 0;
      seed(start);
      return (elapsed: number) => {
        const callback = nextFrame as FrameRequestCallback | undefined; nextFrame = undefined;
        assert.ok(callback, `expected a scheduled frame at +${elapsed}ms`);
        callback(start + elapsed);
      };
    },
  };
}

function installDragSheet(initialLevel: MapSheetLevel, heights: Record<MapSheetLevel, number>) {
  let level = initialLevel;
  const style = new Map<string, string>();
  const pageStyle = new Map<string, string>();
  const dataset: { sheetMotion?: string; mapLevel?: string; mapCrossLow?: string; mapTargetLevel?: string; mapBodyHidden?: string; mapDragMode?: string } = { mapLevel: level };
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
  // Mirror the .field-sheet-content node so Fix #3's inert write has a real
  // target: pointer-events:none alone can't stop Tab focus or keydown-forwarded
  // Enter, and writeVisuals/clearVisuals must toggle inert on the subtree too.
  const content = { inert: false };
  const sheet = {
    dataset,
    scrollTop: 0,
    style: properties(style),
    parentElement: { append() {} },
    closest: () => ({ style: properties(pageStyle) }),
    getBoundingClientRect: () => ({
      height: dataset.mapDragMode === 'free' && level !== 'high' && style.has('--map-sheet-free-height')
        ? parseFloat(style.get('--map-sheet-free-height')!)
        : heights[level],
    }),
    querySelector: (selector: string) => selector === '.field-sheet-content' ? content : null,
  };
  return { sheet, style, pageStyle, dataset, content, get level() { return level; },
    set level(next: MapSheetLevel) { level = next; } };
}

const motionHeights = () => ({ low: 120, middle: 260, high: 640 });
const cssNumber = (style: Map<string, string>, key: string, fallback = 1) => parseFloat(style.get(key) ?? String(fallback));
const assertNear = (actual: number, expected: number, message: string, tolerance = 0.02) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: expected ≈${expected}, saw ${actual}`);

function syncSheet(t: TestContext, initial: MapSheetLevel, reducedMotion = false) {
  const heights = motionHeights();
  const env = installDragGlobals(t, heights, reducedMotion);
  const state = installDragSheet(initial, heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; state.dataset.mapLevel = next; } }),
    () => {});
  return { heights, env, state, controller };
}

function asyncSheet(t: TestContext, initial: MapSheetLevel = 'middle') {
  const heights = motionHeights();
  const env = installDragGlobals(t, heights);
  const state = installDragSheet(initial, heights);
  const requested: MapSheetLevel[] = [];
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement, () => ({
    level: state.level,
    onLevel(next) { requested.push(next); state.level = next; },
  }), () => {});
  env.fire();
  function commit(level: MapSheetLevel) {
    state.dataset.mapLevel = level;
    controller.sync(level);
  }
  function requestLow() {
    const motion = mapSheetSettle(heights[initial], heights.low, 0, 'level');
    controller.settle('low');
    env.clock()(motion.duration * 2 / 3);
    assert.equal(state.level, 'low');
    assert.equal(state.dataset.mapLevel, initial);
    return motion.heightAt(motion.duration * 2 / 3);
  }
  return { heights, env, state, requested, controller, commit, requestLow };
}

function assertCleanRest(state: ReturnType<typeof installDragSheet>, expected: MapSheetLevel) {
  assert.equal(state.level, expected);
  assert.equal(state.dataset.mapLevel, expected);
  assert.equal(state.dataset.sheetMotion, 'rest');
  assert.equal(state.dataset.mapTargetLevel, undefined);
  assert.equal(state.dataset.mapCrossLow, undefined);
  assert.equal(state.dataset.mapBodyHidden, undefined);
  assert.equal(state.content.inert, false, 'operation area must not be inert at rest');
  assert.equal(state.style.size, 0, `expected no inline styles at rest, saw ${[...state.style.keys()].join(', ')}`);
}

// Drives one programmatic cross-low settle frame by frame and checks the V2
// contract: the old layout stays mounted and fades out over the first 2/3, the
// level swaps at 2/3 while the operation area is fully transparent, the new
// layout fades in over the last 1/3, and the header morphs the whole way.
function runCrossLow(t: TestContext, from: MapSheetLevel, to: MapSheetLevel) {
  const { heights, env, state, controller } = syncSheet(t, from);
  env.fire(); // finish opening
  assertCleanRest(state, from);
  state.sheet.scrollTop = 175;
  const duration = mapSheetSettle(heights[from], heights[to], 0, 'level').duration;
  const headerStart = from === 'low' ? 0 : 1;
  const headerEnd = to === 'low' ? 0 : 1;
  controller.settle(to);
  assert.equal(state.level, from, 'the level must not switch at u = 0');
  const at = env.clock();
  at(1000 / 120);
  assert.notEqual(cssNumber(state.style, '--map-header-t', headerStart), headerStart, 'header moves on the first interval');
  at(duration / 3);
  assert.equal(state.level, from, 'the old layout stays mounted while it fades out');
  assert.equal(state.dataset.mapCrossLow, 'active');
  assertNear(cssNumber(state.style, '--map-body-opacity'), 0.5, 'u = 1/3 operation-area opacity');
  const headerThird = cssNumber(state.style, '--map-header-t');
  assert.ok(headerThird > 0 && headerThird < 1, `header must already be morphing at u = 1/3, saw ${headerThird}`);
  assert.ok(Math.abs(headerThird - headerStart) > 0.2, `header must follow the spring from the first frames, saw ${headerThird}`);
  assert.equal(state.sheet.scrollTop, 175, 'scroll position must not jump while the old layout is still visible');

  at(duration * 2 / 3);
  assert.equal(state.level, to, 'the level swaps at 2/3');
  assert.equal(state.style.get('--map-body-opacity'), '0.0000');
  assert.equal(state.dataset.mapBodyHidden, 'true', 'invisible body must not catch activation at the swap');
  assert.equal(state.content.inert, true, 'invisible body must also be inert so Tab / Enter cannot reach it');
  const headerTwoThirds = cssNumber(state.style, '--map-header-t');
  assert.ok((headerTwoThirds - headerThird) * (headerEnd - headerStart) >= 0, 'header keeps moving toward its target');
  assert.equal(state.sheet.scrollTop, to === 'high' ? 175 : 0, 'scroll resets only while the content is invisible');

  at(duration * 5 / 6);
  assert.equal(state.level, to);
  assertNear(cssNumber(state.style, '--map-body-opacity'), 0.5, 'u = 5/6 operation-area opacity');
  assert.equal(state.dataset.mapBodyHidden, undefined, 'activation restored once the body fades back in');
  assert.equal(state.content.inert, false, 'inert cleared once the body fades back in');

  at(duration);
  assertCleanRest(state, to);
  controller.destroy();
}

test('middle → low fades out over 2/3, swaps at 2/3, fades in over 1/3 and rests clean', t => runCrossLow(t, 'middle', 'low'));
test('high → low morphs the header from the first frame and resets scroll only while invisible', t => runCrossLow(t, 'high', 'low'));
test('low → middle keeps the compact layout mounted while it fades out, then fades the full layout in', t => runCrossLow(t, 'low', 'middle'));
test('low → high runs the same 2/3 fade-out / 1/3 fade-in timeline', t => runCrossLow(t, 'low', 'high'));

test('dragging middle all the way to low fades the content under the finger and release plays a 1/3 fade-in instead of snapping', t => {
  const { heights, env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 600, at: 100 }); // height 160
  assert.equal(state.dataset.mapCrossLow, 'active');
  const expected = (160 - heights.low) / (heights.middle - heights.low);
  assertNear(cssNumber(state.style, '--map-body-opacity'), expected, 'body follows the finger', 0.001);
  assertNear(cssNumber(state.style, '--map-header-t'), expected, 'header follows the finger', 0.001);
  controller.move({ y: 640, at: 200 }); // height 120 = low
  assert.equal(state.style.get('--map-body-opacity'), '0.0000');
  assert.equal(state.style.get('--map-header-t'), '0.0000');
  assert.equal(state.level, 'middle', 'the middle layout stays mounted during the drag');
  controller.release({ y: 640, at: 400 });
  assert.equal(state.level, 'low', 'the already invisible layout swaps right away');
  assert.equal(state.dataset.sheetMotion, 'settling', 'release must not snap straight to rest');
  assert.equal(state.style.get('--map-body-opacity'), '0.0000');
  const fadeIn = mapSheetSettle(heights.low, heights.middle, 0, 'level').duration / 3;
  const at = env.clock();
  at(fadeIn / 2);
  assertNear(cssNumber(state.style, '--map-body-opacity'), 0.5, 'half-way through the short fade-in');
  at(fadeIn);
  assertCleanRest(state, 'low');
  controller.destroy();
});

test('parking a cross-low drag at the other stops leaves exactly a third-duration fade', async t => {
  for (const [from, to] of [['low', 'high'], ['high', 'low'], ['low', 'middle']] as const) {
    await t.test(`${from} → ${to}`, t => {
      const { heights, state, controller, env } = syncSheet(t, from);
      env.fire();
      const y = 500 + heights[from] - heights[to];
      controller.begin({ y: 500, at: 0 });
      controller.move({ y, at: 100 });
      assert.equal(state.level, from);
      assert.equal(cssNumber(state.style, '--map-body-opacity'), 0);
      controller.release({ y, at: 300 });
      assert.equal(state.level, to);
      const duration = mapSheetSettle(heights.low, heights.middle, 0, 'level').duration / 3;
      const at = env.clock();
      at(duration / 2);
      assertNear(cssNumber(state.style, '--map-body-opacity'), 0.5, 'fade at the target stop');
      at(duration);
      assertCleanRest(state, to);
      controller.destroy();
    });
  }
});

test('dragging low past middle keeps low mounted until the split and reveals high in the last third', t => {
  const { heights, env, state, controller } = syncSheet(t, 'low');
  env.fire();
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 300, at: 100 }); // height 320, past middle
  assert.equal(state.level, 'low');
  assert.equal(state.style.get('--map-body-opacity'), '0.0000', 'the low layout is gone once the finger reaches middle');
  assert.equal(state.style.get('--map-header-t'), '1.0000');
  assert.equal(state.dataset.mapBodyHidden, 'true', 'invisible body blocks activation during the drag');
  controller.release({ y: 300, at: 250 });
  assert.equal(state.dataset.mapTargetLevel, 'high');
  const duration = mapSheetSettle(320, heights.high, 0, 'level').duration;
  const at = env.clock();
  at(duration / 2);
  assert.equal(state.level, 'low');
  assert.equal(state.style.get('--map-body-opacity'), '0.0000');
  at(duration * 2 / 3);
  assert.equal(state.level, 'high');
  assert.equal(state.style.get('--map-body-opacity'), '0.0000');
  at(duration * 5 / 6);
  assertNear(cssNumber(state.style, '--map-body-opacity'), 0.5, 'incoming high layout');
  at(duration);
  assertCleanRest(state, 'high');
  controller.destroy();
});

test('an async React commit keeps the operation area hidden after the 2/3 swap until data-map-level lands', t => {
  const heights = motionHeights();
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; } }), // async: no dataset write
    () => {});
  env.fire();
  const duration = mapSheetSettle(heights.middle, heights.low, 0, 'level').duration;
  controller.settle('low');
  const at = env.clock();
  at(duration / 3);
  assertNear(cssNumber(state.style, '--map-body-opacity'), 0.5, 'fading out');
  at(duration * 2 / 3);
  assert.equal(state.level, 'low');
  assert.equal(state.dataset.mapLevel, 'middle');
  assert.equal(state.style.get('--map-body-opacity'), '0.0000');
  at(duration * 0.75);
  assert.equal(state.style.get('--map-body-opacity'), '0.0000', 'the old layout must not light up before the commit');
  // React commits; its layout effect reports the level mid-flight (a no-op).
  state.dataset.mapLevel = 'low';
  controller.sync('low');
  assert.equal(state.dataset.sheetMotion, 'settling');
  at(duration * 5 / 6);
  assert.equal(state.style.get('--map-body-opacity'), '0.0000', 'the fade-in starts from the commit frame');
  at(duration * 11 / 12);
  assertNear(cssNumber(state.style, '--map-body-opacity'), 0.5, 'late commit fades in over the remaining time');
  at(duration);
  assertCleanRest(state, 'low');
  controller.destroy();
});

test('reversing middle → low after 2/3 keeps the stale low commit hidden and fades middle cleanly back in', t => {
  // Repro of the review bug: once onLevel('low') fires at the 2/3 swap the
  // React state is 'low' but dataset.mapLevel is still 'middle'. A reversal
  // via controller.settle('middle') must enqueue the pending 'low' commit so
  // that when it lands mid-flight the 'low' layout does NOT flash up at full
  // opacity before 'middle' commits.
  const heights = motionHeights();
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; } }), // async: no dataset write
    () => {});
  env.fire();
  const duration = mapSheetSettle(heights.middle, heights.low, 0, 'level').duration;
  controller.settle('low');
  const at = env.clock();
  at(duration * 2 / 3);
  // The 2/3 swap: React state progressed, DOM has not yet committed the swap.
  assert.equal(state.level, 'low');
  assert.equal(state.dataset.mapLevel, 'middle');
  assert.equal(state.style.get('--map-body-opacity'), '0.0000');

  // Reverse back to middle while the stale 'low' render is still in flight.
  // commitCrossing fires synchronously (startBody is already 0), queueing
  // 'middle' behind the still-pending 'low' commit.
  controller.settle('middle');
  assert.equal(state.level, 'middle', 'onLevel fires synchronously on reversal');
  assert.equal(state.dataset.mapLevel, 'middle', 'stale low commit has not landed yet');
  const back = env.clock();
  back(24);
  assert.ok(cssNumber(state.style, '--map-body-opacity') > 0, 'the still-mounted middle layout has begun to recover');

  // Flush the stale 'low' commit mid-flight. The in-flight queue still has
  // 'middle' behind it, so the body must stay hidden — a pop here would
  // flash the stale compact layout at full opacity.
  state.dataset.mapLevel = 'low';
  controller.sync('low');
  assert.equal(cssNumber(state.style, '--map-body-opacity'), 0, 'the layout effect hides stale low before the next rAF');
  assert.equal(state.content.inert, true);
  back(30);
  assert.equal(state.style.get('--map-body-opacity'), '0.0000',
    'stale low must not pop up at full opacity between the two commits');
  assert.equal(state.level, 'middle');

  // The real 'middle' commit lands; the next frame latches fadeInStartU from
  // the current progress, and subsequent frames fade the body in.
  state.dataset.mapLevel = 'middle';
  controller.sync('middle');
  back(60); // latching frame — fadeInStartU is captured at this progress
  back(120); // following frame — the fade-in must have begun
  const faded = cssNumber(state.style, '--map-body-opacity');
  assert.ok(faded > 0 && faded < 1, `middle layout fades in cleanly, saw ${faded}`);
  back(1000); // run out the remainder → finish() → reset
  assertCleanRest(state, 'middle');
  controller.destroy();
});

test('a reversal batched by React into a net no-op still rests cleanly without any sync() call', t => {
  // React 18/19 can batch ['low', 'middle'] setState calls that land in the
  // same microtask into a net 'middle' no-op — committing nothing and never
  // firing useLayoutEffect([level]) that calls sync(). The controller must
  // still land at a clean rest with the operation area interactive, not stay
  // GPU-locked and inert forever.
  const heights = motionHeights();
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; } }), // async: no dataset write
    () => {});
  env.fire();
  const duration = mapSheetSettle(heights.middle, heights.low, 0, 'level').duration;
  controller.settle('low');
  const at = env.clock();
  at(duration * 2 / 3);
  // onLevel('low') fired at the 2/3 swap; dataset.mapLevel is still 'middle'.
  assert.equal(state.level, 'low');
  assert.equal(state.dataset.mapLevel, 'middle');
  // Reverse back to middle. commitCrossing fires synchronously because
  // startBody is already 0, so onLevel('middle') lands immediately. React
  // batches ['low', 'middle'] into a net 'middle' no-op, so neither sync()
  // nor any further DOM commit happens.
  controller.settle('middle');
  assert.equal(state.level, 'middle', 'reversal fires onLevel synchronously');
  assert.equal(state.dataset.mapLevel, 'middle', 'batched no-op leaves dataset untouched');
  // Drive the reversal settle all the way through — no sync() call is made.
  const back = env.clock();
  back(1000);
  assertCleanRest(state, 'middle');
  controller.destroy();
});

test('repeated low requests survive both sequential and partially batched React commits', async t => {
  for (const commits of [['low', 'middle', 'low'], ['low']] as const) {
    await t.test(commits.join(' → '), t => {
      const { heights, state, env, requested, controller, commit, requestLow } = asyncSheet(t);
      const from = requestLow();
      controller.settle('middle');
      controller.settle('low');
      const at = env.clock();
      const duration = mapSheetSettle(from, heights.low, 0, 'level').duration;
      at(duration * 2 / 3);
      assert.deepEqual(requested, ['low', 'middle', 'low']);
      for (const level of commits) {
        commit(level);
        assert.equal(state.dataset.mapTargetLevel, 'low');
        if (level === 'middle') {
          assert.equal(cssNumber(state.style, '--map-body-opacity'), 0);
          assert.equal(state.content.inert, true);
        }
      }
      at(duration);
      assert.deepEqual(requested, ['low', 'middle', 'low']);
      assertCleanRest(state, 'low');
      controller.destroy();
    });
  }
});

test('late abandoned commits after a clean rest stay hidden until the intended middle layout returns', t => {
  const { state, env, requested, controller, commit, requestLow } = asyncSheet(t);
  requestLow();
  controller.settle('middle');
  env.fire();
  assertCleanRest(state, 'middle');
  commit('low');
  assert.equal(state.dataset.mapTargetLevel, 'middle');
  assert.equal(cssNumber(state.style, '--map-body-opacity'), 0);
  assert.equal(state.content.inert, true);
  commit('middle');
  assert.deepEqual(requested, ['low', 'middle']);
  assertCleanRest(state, 'middle');
  controller.destroy();
});

test('redirecting an uncommitted low to high waits for high even when middle still occupies the DOM', t => {
  const { state, env, requested, controller, commit, requestLow } = asyncSheet(t);
  requestLow();
  controller.settle('high');
  env.fire();
  assert.deepEqual(requested, ['low', 'high']);
  assert.equal(state.dataset.mapLevel, 'middle');
  assert.equal(state.dataset.mapTargetLevel, 'high');
  assert.equal(cssNumber(state.style, '--map-body-opacity'), 0);
  assert.equal(state.content.inert, true);
  commit('low');
  assert.equal(state.dataset.mapTargetLevel, 'high');
  assert.equal(cssNumber(state.style, '--map-body-opacity'), 0);
  commit('high');
  assert.equal(cssNumber(state.style, '--map-body-opacity'), 0);
  env.fire();
  assertCleanRest(state, 'high');
  controller.destroy();
});

test('redirecting a committed middle to high keeps the shared layout visible while high is pending', t => {
  const { heights, state, env, controller, commit } = asyncSheet(t, 'low');
  const duration = mapSheetSettle(heights.low, heights.middle, 0, 'level').duration;
  controller.settle('middle');
  const up = env.clock();
  up(duration * 2 / 3);
  commit('middle');
  up(duration * 0.7);
  up(duration * 0.95);
  const fadingIn = cssNumber(state.style, '--map-body-opacity');
  assert.ok(fadingIn > 0 && fadingIn < 1);

  controller.settle('high');
  env.fire();
  assert.equal(state.dataset.mapLevel, 'middle');
  assert.equal(state.dataset.mapTargetLevel, 'high');
  assert.equal(cssNumber(state.style, '--map-body-opacity'), 1);
  assert.equal(state.dataset.mapCrossLow, undefined);
  assert.equal(state.content.inert, false);
  commit('high');
  assertCleanRest(state, 'high');
  controller.destroy();
});

test('resizing after landing updates the locked stop while a late React commit is still pending', t => {
  const { heights, state, env, controller, commit } = asyncSheet(t);
  controller.settle('low');
  env.fire();
  assert.equal(state.dataset.sheetMotion, 'settling');
  heights.low = 132;
  heights.high = 580;
  env.resize();
  assert.equal(state.style.get('--map-sheet-motion-height'), '580px');
  assert.equal(state.style.get('transform'), 'translate3d(0, 448px, 0)');
  assert.equal(state.pageStyle.get('--live-field-map-sheet-height'), '132px');
  assert.equal(cssNumber(state.style, '--map-body-opacity'), 0);
  assert.equal(state.content.inert, true);
  commit('low');
  assert.equal(state.style.get('transform'), 'translate3d(0, 448px, 0)');
  env.fire();
  assertCleanRest(state, 'low');
  controller.destroy();
});

test('a replaced settle cancels its pending unlock and completion callback', t => {
  const { heights, state, env, controller, commit } = asyncSheet(t);
  const completed: MapSheetLevel[] = [];
  controller.settle('high', () => completed.push('high'));
  env.fire();
  assert.equal(state.dataset.mapTargetLevel, 'high');
  assert.equal(state.dataset.mapLevel, 'middle');

  controller.settle('low', () => completed.push('low'));
  const at = env.clock();
  const duration = mapSheetSettle(heights.high, heights.low, 0, 'level').duration;
  assert.equal(cssNumber(state.style, '--map-body-opacity'), 1);
  at(duration / 3);
  assertNear(cssNumber(state.style, '--map-body-opacity'), 0.5, 'mounted full layout fades before the low swap');
  commit('high');
  assert.equal(state.dataset.mapTargetLevel, 'low', 'the late high commit cannot release the new settle');
  at(duration * 2 / 3);
  commit('low');
  at(duration);
  env.fire();
  assert.deepEqual(completed, ['low']);
  assertCleanRest(state, 'low');
  controller.destroy();
});

test('committing low during a caught high → low settle preserves both visual values at a stationary finger', t => {
  const { state, controller, commit, requestLow } = asyncSheet(t, 'high');
  requestLow();
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 440, at: 100 }); // exhaust the original 48px header bias
  const header = cssNumber(state.style, '--map-header-t');
  const body = cssNumber(state.style, '--map-body-opacity');
  assert.ok(header > 0 && header < 1);
  assert.equal(body, 0);
  commit('low');
  controller.move({ y: 440, at: 140 });
  assert.equal(cssNumber(state.style, '--map-header-t'), header);
  assert.equal(cssNumber(state.style, '--map-body-opacity'), body);
  assert.equal(state.content.inert, true);
  controller.destroy();
});

test('grabbing a cross-low settle after the 2/3 swap keeps the uncommitted layout hidden and inert until React commits', t => {
  // Between the 2/3 mark and the React commit, displayedLevel has already
  // flipped across the low boundary but dataset.mapLevel hasn't. A grab here
  // used to let a 60px drag decay the body-bias and reveal the stale mounted
  // layout at full opacity with inert=false — only to swap in the committed
  // layout visibly a frame later. The fix keeps the body at 0 and inert=true
  // whenever the mounted side disagrees with displayedLevel across low.
  const heights = motionHeights();
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; } }), // async: no dataset write
    () => {});
  env.fire();
  const duration = mapSheetSettle(heights.middle, heights.low, 0, 'level').duration;
  controller.settle('low');
  const at = env.clock();
  at(duration * 2 / 3);
  assert.equal(state.level, 'low');
  assert.equal(state.dataset.mapLevel, 'middle');
  assert.equal(state.style.get('--map-body-opacity'), '0.0000');

  // Grab mid-swap, drag 60px — well past the 48px bias-decay window.
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 440, at: 100 });
  assert.equal(state.style.get('--map-body-opacity'), '0.0000',
    'uncommitted cross-low layout must stay hidden even after the bias decays');
  assert.equal(state.content.inert, true,
    'invisible body must also be inert so Tab / Enter cannot reach stale controls');

  // React commits mid-drag; sync() re-seeds the drag bias around the newly
  // matched layout. Return to the start so the release stays at 'low'.
  state.dataset.mapLevel = 'low';
  controller.sync('low');
  controller.move({ y: 500, at: 300 });
  controller.release({ y: 500, at: 320 });
  env.fire();
  assertCleanRest(state, 'low');
  controller.destroy();
});

test('data-map-target-level reflects the in-flight destination and is undefined at rest, during drag, and when closing', t => {
  const { heights, env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  assert.equal(state.dataset.mapTargetLevel, undefined, 'clear at rest');

  // Cross-low settle: target exposed through the fade, cleared at rest.
  controller.settle('low');
  assert.equal(state.dataset.mapTargetLevel, 'low');
  const at = env.clock();
  at(mapSheetSettle(heights.middle, heights.low, 0, 'level').duration / 3);
  assert.equal(state.dataset.mapTargetLevel, 'low', 'held mid-fade');
  at(1000);
  assert.equal(state.dataset.mapTargetLevel, undefined, 'cleared at rest');

  // middle ↔ high settle also exposes the target.
  controller.settle('middle');
  env.fire();
  controller.settle('high');
  assert.equal(state.dataset.mapTargetLevel, 'high');
  env.fire();
  assert.equal(state.dataset.mapTargetLevel, undefined, 'cleared at rest');

  // A grab clears the target — the finger owns it now.
  controller.settle('middle');
  assert.equal(state.dataset.mapTargetLevel, 'middle');
  controller.begin({ y: 400, at: 0 });
  assert.equal(state.dataset.mapTargetLevel, undefined, 'drag clears target');
  controller.move({ y: 420, at: 40 });
  assert.equal(state.dataset.mapTargetLevel, undefined);
  controller.release({ y: 420, at: 60 });
  env.fire();

  // Closing clears the target so nothing suggests a landing level.
  controller.settle('closed');
  assert.equal(state.dataset.mapTargetLevel, undefined, 'close clears target');
  env.fire();
  assert.equal(state.dataset.mapTargetLevel, undefined, 'still clear after close');
  controller.destroy();
});

test('middle ↔ high settles and drags never mark data-map-cross-low', t => {
  const { heights, env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.settle('high');
  let at = env.clock();
  at(mapSheetSettle(heights.middle, heights.high, 0, 'level').duration / 2);
  assert.equal(state.dataset.mapCrossLow, undefined);
  assert.equal(state.style.has('--map-body-opacity'), false);
  assert.equal(state.style.has('--map-header-t'), false);
  at(1000);
  assertCleanRest(state, 'high');
  controller.begin({ y: 400, at: 0 });
  controller.move({ y: 380, at: 60 });
  // -14px travel: height 626, inside the tremor/return band so release() stays
  // at 'high' instead of stepping down to 'middle'. A larger travel would cross
  // mapSheetDestination's step-down leaveThreshold and turn this into a cross-low
  // settle that breaks the assertCleanRest(state, 'high') check below.
  controller.move({ y: 414, at: 120 });
  assert.equal(state.dataset.mapCrossLow, undefined);
  assert.equal(state.style.has('--map-body-opacity'), false);
  controller.release({ y: 414, at: 400 });
  env.fire();
  assertCleanRest(state, 'high');
  controller.settle('middle');
  at = env.clock();
  at(40);
  assert.equal(state.dataset.mapCrossLow, undefined);
  at(1000);
  assertCleanRest(state, 'middle');
  controller.destroy();
});

test('opening slides in crisply at its destination level without cross-low visuals', t => {
  for (const level of ['low', 'middle'] as const) {
    const { env, state, controller } = syncSheet(t, level);
    env.frameAt(60);
    assert.equal(state.dataset.sheetMotion, 'settling');
    assert.equal(state.dataset.mapCrossLow, undefined);
    assert.equal(state.style.has('--map-header-t'), false);
    assert.equal(state.style.has('--map-body-opacity'), false);
    env.fire();
    assertCleanRest(state, level);
    controller.destroy();
  }
});

test('resizing during opening preserves the visible height and the opening duration', t => {
  const { env, heights, state, controller } = syncSheet(t, 'middle');
  const at = env.clock();
  at(30);
  const transform = state.style.get('transform');
  heights.high += 40;
  env.resize();
  const offset = () => Number(/translate3d\(0, ([-.\d]+)px/.exec(state.style.get('transform') ?? '')?.[1]);
  const previousOffset = Number(/translate3d\(0, ([-.\d]+)px/.exec(transform ?? '')?.[1]);
  assertNear(offset() - previousOffset, 40, 'visible top across resize');
  assert.equal(state.dataset.mapCrossLow, undefined);
  const resized = env.clock();
  resized(MAP_SHEET_OPEN_DURATION_MS - 1);
  assert.equal(state.dataset.sheetMotion, 'settling');
  resized(MAP_SHEET_OPEN_DURATION_MS);
  assertCleanRest(state, 'middle');
  controller.destroy();
});

test('closing from rest keeps the content untouched while it translates away', t => {
  const { env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.settle('closed');
  env.frameAt(60);
  assert.equal(state.dataset.sheetMotion, 'closing');
  assert.equal(state.dataset.mapCrossLow, undefined);
  assert.equal(state.style.has('--map-body-opacity'), false);
  controller.destroy();
});

test('closing in the middle of a cross-low fade freezes header and opacity instead of flashing back', t => {
  const { env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.settle('low');
  env.frameAt(60);
  const body = state.style.get('--map-body-opacity');
  const header = state.style.get('--map-header-t');
  assert.ok(body && parseFloat(body) > 0 && parseFloat(body) < 1, `expected a mid-fade opacity, saw ${body}`);
  controller.settle('closed');
  assert.equal(state.style.get('--map-body-opacity'), body);
  assert.equal(state.style.get('--map-header-t'), header);
  const at = env.clock();
  at(40);
  assert.equal(state.style.get('--map-body-opacity'), body);
  assert.equal(state.style.get('--map-header-t'), header);
  controller.destroy();
  assert.equal(state.style.size, 0);
});

test('grabbing a cross-low settle mid-fade continues from the painted values, then follows the finger', t => {
  const { heights, env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.settle('low');
  const at = env.clock();
  at(mapSheetSettle(heights.middle, heights.low, 0, 'level').duration / 3);
  const body = state.style.get('--map-body-opacity');
  const header = state.style.get('--map-header-t');
  controller.begin({ y: 500, at: 0 });
  assert.equal(state.dataset.sheetMotion, 'dragging');
  assert.equal(state.style.get('--map-body-opacity'), body, 'no opacity jump on grab');
  assert.equal(state.style.get('--map-header-t'), header, 'no header jump on grab');
  assert.equal(state.level, 'middle', 'the mounted layout is kept for the finger');
  controller.move({ y: 470, at: 80 }); // 30px — still blending back
  controller.move({ y: 440, at: 160 }); // 60px ≥ 48px — bias gone
  // A mounted middle layout fades exactly with the height progress, like the header.
  assert.equal(state.style.get('--map-body-opacity'), state.style.get('--map-header-t'));
  controller.release({ y: 440, at: 400 });
  env.fire();
  assertCleanRest(state, state.level);
  controller.destroy();
});

test('catching a closing middle sheet in the low band preserves full opacity, then blends back to the finger within 48px', t => {
  const { env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.settle('closed');
  env.frameAt(30);
  assert.equal(state.dataset.mapCrossLow, undefined, 'closing from rest keeps the content untouched');
  controller.begin({ y: 500, at: 300 });
  assert.equal(cssNumber(state.style, '--map-body-opacity'), 1, 'grabbing must not dim the content');
  controller.move({ y: 492, at: 320 });
  const near = cssNumber(state.style, '--map-body-opacity');
  assert.ok(near > 0.85, `within 8px the content must still be nearly opaque, saw ${near}`);
  controller.move({ y: 440, at: 400 }); // 60px ≥ 48px
  const natural = cssNumber(state.style, '--map-body-opacity');
  controller.move({ y: 440, at: 400 });
  assert.equal(cssNumber(state.style, '--map-body-opacity'), natural, 'a decayed bias never revives');
  controller.move({ y: 500, at: 460 });
  const folded = cssNumber(state.style, '--map-body-opacity');
  assert.ok(folded < 0.5, `returning to the start height follows the raw progress, saw ${folded}`);
  controller.release({ y: 500, at: 470 });
  env.fire();
  controller.destroy();
});

test('releasing after a tiny drag starts the settle at the last painted opacity and converges by rest', t => {
  const { env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.settle('closed');
  env.frameAt(30);
  controller.begin({ y: 500, at: 300 });
  controller.move({ y: 488, at: 320 });
  const preRelease = state.style.get('--map-body-opacity');
  assert.ok(preRelease && parseFloat(preRelease) < 1, `expected a partially decayed opacity, saw ${preRelease}`);
  const preHeader = state.style.get('--map-header-t');
  controller.release({ y: 488, at: 330 });
  assert.equal(state.style.get('--map-body-opacity'), preRelease);
  assert.equal(state.style.get('--map-header-t'), preHeader);
  env.fire();
  assert.equal(state.style.size, 0);
  controller.destroy();
});

test('catching a drawer that is still settling preserves the painted opacity across the second grab', t => {
  const { env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.settle('closed');
  env.frameAt(30);
  controller.begin({ y: 500, at: 300 });
  controller.move({ y: 512, at: 320 });
  controller.release({ y: 512, at: 330 });
  env.frameAt(30);
  const midSettle = state.style.get('--map-body-opacity');
  assert.ok(midSettle !== undefined && parseFloat(midSettle) > 0 && parseFloat(midSettle) < 1,
    `mid-settle opacity must sit between 0 and 1, saw ${midSettle}`);
  const midHeader = state.style.get('--map-header-t');
  controller.begin({ y: 490, at: 500 });
  assert.equal(state.style.get('--map-body-opacity'), midSettle);
  assert.equal(state.style.get('--map-header-t'), midHeader);
  controller.destroy();
});

test('a resize retargeting after onLevel fires keeps the sheet hidden until React commits', t => {
  const heights = motionHeights();
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; } }), // async: no dataset.mapLevel write
    () => {});
  env.fire();
  const duration = mapSheetSettle(heights.middle, heights.low, 0, 'level').duration;
  controller.settle('low');
  const at = env.clock();
  at(duration * 2 / 3);
  // onLevel('low') fired at the 2/3 swap; dataset.mapLevel is still 'middle'.
  assert.equal(state.level, 'low');
  assert.equal(state.dataset.mapLevel, 'middle');
  // A viewport change mid-settle retargets the animation to the (updated) stop.
  heights.low = 132;
  env.resize();
  const at2 = env.clock();
  at2(1000); // drive the retargeted settle to finish
  // finish() must keep the sheet pinned: the uncommitted layout underneath is
  // still 'middle' in the DOM, so unlocking here would flash it.
  assert.equal(state.style.get('--map-body-opacity'), '0.0000');
  assert.equal(state.style.get('--map-sheet-motion-height'), `${heights.high}px`);
  // The incoming layout fades at the resized stop before releasing the lock.
  state.dataset.mapLevel = 'low';
  controller.sync('low');
  assert.equal(state.style.get('transform'), `translate3d(0, ${heights.high - heights.low}px, 0)`);
  env.fire();
  assertCleanRest(state, 'low');
  controller.destroy();
});

test('resize() mid cross-low retargets the settle without jumping the fade', t => {
  const { heights, env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.settle('low');
  let at = env.clock();
  at(mapSheetSettle(heights.middle, heights.low, 0, 'level').duration / 3);
  const body = state.style.get('--map-body-opacity');
  heights.low = 132;
  env.resize();
  assert.equal(state.style.get('--map-body-opacity'), body, 'the retargeted settle starts at the painted opacity');
  assert.equal(state.level, 'middle');
  at = env.clock();
  at(1000);
  assertCleanRest(state, 'low');
  controller.destroy();
});

test('prefers-reduced-motion: reduce swaps cross-low levels immediately with no transition state', t => {
  const { state, controller } = syncSheet(t, 'middle', true);
  controller.settle('low');
  assertCleanRest(state, 'low');
  controller.settle('middle');
  assertCleanRest(state, 'middle');
  controller.destroy();
});

test('suspending a cross-low settle skips the incoming fade on a late commit', async t => {
  for (const landed of [false, true]) {
    await t.test(landed ? 'after landing' : 'during travel', t => {
      const { state, controller, env, commit, requestLow } = asyncSheet(t);
      requestLow();
      if (landed) env.fire();
      controller.suspend();
      assert.equal(state.dataset.mapLevel, 'middle');
      commit('low');
      assertCleanRest(state, 'low');
      controller.destroy();
    });
  }
});

test('reduced motion leaves the body interactive during drag and waits for React without a transform', t => {
  const heights = motionHeights();
  const state = installDragSheet('middle', heights);
  installDragGlobals(t, heights, true);
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({ level: state.level, onLevel: next => { state.level = next; } }), () => {});
  controller.begin({ y: 300, at: 0 });
  controller.move({ y: 440, at: 100 });
  assert.equal(state.dataset.mapCrossLow, undefined);
  assert.equal(state.content.inert, false);
  controller.release({ y: 440, at: 250 });
  assert.equal(state.level, 'low');
  assert.equal(state.dataset.mapLevel, 'middle');
  assert.equal(state.style.size, 0);
  assert.equal(state.content.inert, false);
  state.dataset.mapLevel = 'low';
  controller.sync('low');
  assertCleanRest(state, 'low');
  controller.destroy();
});

test('begin, suspend and destroy each leave the sheet at rest with no leftover inline styles or cross-low attribute', t => {
  const { env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 580, at: 90 }); // into the low band
  assert.equal(state.dataset.mapCrossLow, 'active');
  controller.suspend();
  assert.equal(state.style.size, 0);
  assert.equal(state.dataset.sheetMotion, 'rest');
  assert.equal(state.dataset.mapCrossLow, undefined);
  controller.settle('low');
  env.frameAt(60);
  assert.equal(state.dataset.mapCrossLow, 'active');
  controller.suspend();
  assertCleanRest(state, 'low');
  controller.settle('middle');
  env.frameAt(40);
  assert.equal(state.dataset.mapCrossLow, 'active');
  controller.destroy();
  assert.equal(state.style.size, 0);
  assert.equal(state.dataset.sheetMotion, undefined);
  assert.equal(state.dataset.mapCrossLow, undefined);
});

test('a high → low drag marks data-map-cross-low only inside the low band and rests clean after release', t => {
  const { env, state, controller } = syncSheet(t, 'middle');
  env.fire();
  controller.settle('high');
  env.fire();
  controller.begin({ y: 400, at: 100 });
  controller.move({ y: 820, at: 200 }); // height 220, below middle
  assert.equal(state.dataset.mapCrossLow, 'active');
  assert.ok(cssNumber(state.style, '--map-body-opacity') < 0.999);
  assert.equal(state.level, 'high');
  controller.release({ y: 820, at: 240 });
  env.fire();
  assertCleanRest(state, 'low');
  controller.destroy();
});

test('free-mode physics parks in place with zero velocity, docks in top 8%-10% magnet, and dismisses below close threshold', () => {
  assert.ok(MAP_SHEET_FREE_MAGNET_RATIO >= 0.08 && MAP_SHEET_FREE_MAGNET_RATIO <= 0.10,
    `magnet ratio must be within 8%-10%, saw ${MAP_SHEET_FREE_MAGNET_RATIO}`);
  const magnet = mapSheetFreeMagnetHeight(sizes);
  const closeAt = mapSheetFreeCloseHeight(sizes);
  assert.ok(magnet > sizes.middle && magnet < sizes.high);
  assert.ok(closeAt >= 24 && closeAt < sizes.low);

  // Mid-band and lower-band (including between closeAt and low) park strictly in place, never low.
  for (const height of [closeAt + 8, sizes.low - 10, sizes.low, 235, sizes.middle, 470, magnet - 1]) {
    const res = mapSheetFreeRelease(sizes, height, height - sizes.middle + 25, sizes.middle);
    assert.equal(res.destination, 'middle');
    assert.equal(res.height, height);
    assert.equal(res.velocity, 0);
  }

  // Inside top magnet zone (and rubber-band above high) docks cleanly to high with velocity 0.
  for (const height of [magnet, sizes.high - 12, sizes.high, sizes.high + 14]) {
    const res = mapSheetFreeRelease(sizes, height, 120, sizes.middle);
    assert.equal(res.destination, 'high');
    assert.equal(res.height, sizes.high);
    assert.equal(res.velocity, 0);
  }

  // At or below close threshold dismisses cleanly with velocity 0.
  for (const height of [0, 12, closeAt]) {
    const res = mapSheetFreeRelease(sizes, height, -140, sizes.middle);
    assert.equal(res.destination, 'closed');
    assert.equal(res.height, 0);
    assert.equal(res.velocity, 0);
  }

  // Tiny tap/tremor preserves resting position without jumping.
  assert.deepEqual(mapSheetFreeRelease(sizes, 314, 4, 310), { destination: 'middle', height: 310, velocity: 0 });
  assert.deepEqual(mapSheetFreeRelease(sizes, sizes.high - 3, -3, sizes.high), { destination: 'high', height: sizes.high, velocity: 0 });

  // Clamp bounds stay between closeAt and high.
  assert.equal(mapSheetFreeClamp(closeAt + 12, sizes), closeAt + 12);
  assert.equal(mapSheetFreeClamp(10, sizes), closeAt);
  assert.equal(mapSheetFreeClamp(sizes.high + 50, sizes), sizes.high);
  assert.equal(mapSheetFreeClamp(Number.NaN, sizes), sizes.middle);
});

test('free-mode drag controller ignores flick velocity, never activates compact low layout, and reports parked height', t => {
  const heights = motionHeights();
  const env = installDragGlobals(t, heights);
  const state = installDragSheet('middle', heights);
  const parked = { current: undefined as number | undefined };
  const reported: Array<number | undefined> = [];
  let closedCount = 0;
  let free = true;
  const controller = createMapSheetDrag(state.sheet as unknown as HTMLElement,
    () => ({
      level: state.level,
      free,
      parked,
      onParkedChange: h => { reported.push(h); },
      onLevel: next => { state.level = next; state.dataset.mapLevel = next; },
    }),
    () => { closedCount += 1; return true; });
  env.fire();
  assert.equal(state.dataset.mapDragMode, 'free');
  assert.equal(state.level, 'middle');

  // Fast upward flick from middle (+90px in 20ms -> 4.5 px/ms) would fling to high in snap mode,
  // but in free mode it must park synchronously right at middle + 90 with zero momentum jump.
  controller.begin({ y: 500, at: 0 });
  controller.move({ y: 410, at: 20 });
  assert.equal(state.dataset.mapCrossLow, undefined);
  controller.release({ y: 410, at: 22 });
  const parkedMid = heights.middle + 90;
  assert.equal(state.dataset.sheetMotion, 'rest');
  assert.equal(state.level, 'middle');
  assert.equal(parked.current, parkedMid);
  assert.equal(state.style.get('--map-sheet-free-height'), `${parkedMid}px`);
  assert.equal(reported.at(-1), parkedMid);
  assert.equal(state.dataset.mapCrossLow, undefined);

  // Dragging below low stop (above close threshold) still parks in place and never enters low/compact layout.
  const lowTarget = Math.round(mapSheetFreeCloseHeight(heights) + 20);
  controller.begin({ y: 400, at: 100 });
  controller.move({ y: 400 + (parkedMid - lowTarget), at: 140 });
  assert.equal(state.dataset.mapCrossLow, undefined);
  assert.equal(state.dataset.mapBodyHidden, undefined);
  controller.release({ y: 400 + (parkedMid - lowTarget), at: 142 });
  assert.equal(state.dataset.sheetMotion, 'rest');
  assert.equal(state.level, 'middle');
  assert.equal(parked.current, lowTarget);
  assert.equal(state.style.get('--map-sheet-free-height'), `${lowTarget}px`);
  assert.equal(reported.at(-1), lowTarget);

  // Releasing inside top magnet band docks smoothly to high; parked.current retains prior parked height.
  const inMagnet = Math.ceil(mapSheetFreeMagnetHeight(heights) + 4);
  controller.begin({ y: 600, at: 200 });
  controller.move({ y: 600 - (inMagnet - lowTarget), at: 260 });
  controller.release({ y: 600 - (inMagnet - lowTarget), at: 265 });
  env.fire();
  assert.equal(state.level, 'high');
  assert.equal(reported.at(-1), heights.high);
  assert.equal(parked.current, lowTarget);

  // Switching back to snap mode clears free CSS var & attribute (already at high so no animation).
  free = false;
  controller.refreshMode();
  assert.equal(state.dataset.mapDragMode, undefined);
  assert.equal(state.style.get('--map-sheet-free-height'), undefined);

  // Switching back to free mode and dragging past close threshold dismisses cleanly.
  free = true;
  controller.refreshMode();
  controller.begin({ y: 100, at: 400 });
  controller.move({ y: 100 + heights.high - 20, at: 450 });
  controller.release({ y: 100 + heights.high - 20, at: 455 });
  env.fire();
  assert.equal(closedCount, 1);
  assert.equal(reported.at(-1), undefined);

  controller.destroy();
  assert.equal(state.dataset.mapDragMode, undefined);
  assert.equal(state.style.get('--map-sheet-free-height'), undefined);
});
