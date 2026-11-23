import test from 'node:test';
import assert from 'node:assert/strict';
import { createMapSheetDrag } from '../src/components/fieldMapSheetDrag.ts';
import type { MapSheetLevel } from '../src/lib/field-map-sheet-motion.ts';
import { mapSheetDestination, mapSheetDismissOpacity, mapSheetLaunchSpeed, mapSheetRubberBandHeight, mapSheetSettle } from '../src/lib/field-map-sheet-motion.ts';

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
  finishFrame(mapSheetSettle(0, heights.low, 0).duration * .9);
  assert.equal(sheet.dataset.sheetMotion, 'settling'); // Opening retains its original duration.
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
  finishFrame(mapSheetSettle(heights.middle, 0, 0).duration * .9);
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
