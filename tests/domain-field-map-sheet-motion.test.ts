import test from 'node:test';
import assert from 'node:assert/strict';
import { createMapSheetDrag } from '../src/components/fieldMapSheetDrag.ts';
import type { MapSheetLevel } from '../src/lib/field-map-sheet-motion.ts';
import { mapSheetDestination, mapSheetLaunchSpeed, mapSheetSettle } from '../src/lib/field-map-sheet-motion.ts';

const sizes = { low: 170, middle: 280, high: 680 };

test('a small directional pull leaves the middle stop, while a tap or tremor stays there', () => {
  assert.equal(mapSheetDestination('middle', sizes, 284, 4, .05), 'middle');
  assert.equal(mapSheetDestination('middle', sizes, 295, 15, .12), 'high');
  assert.equal(mapSheetDestination('middle', sizes, 267, -13, -.13), 'low');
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
    dataset: {} as { sheetMotion?: string },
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
  const controller = createMapSheetDrag(sheet as unknown as HTMLElement, () => ({ level, onLevel: next => { level = next; } }), () => { closed = true; });
  function finishFrame(elapsed = 400) {
    const callback = nextFrame;
    nextFrame = undefined;
    assert.ok(callback);
    callback(performance.now() + elapsed);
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
  assert.equal(style.get('--map-sheet-motion-height'), '154px');
  controller.release({ y: 462, at: 235 });
  assert.equal(level, 'middle');
  finishFrame();
  assertRest('middle');

  controller.settle('high');
  finishFrame(20); // Catch the upward animation while it is still nearest middle.
  controller.begin({ y: 400, at: 250 });
  controller.move({ y: 424, at: 390 });
  controller.release({ y: 424, at: 480 });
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
