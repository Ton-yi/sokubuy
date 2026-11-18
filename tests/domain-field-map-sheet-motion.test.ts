import test from 'node:test';
import assert from 'node:assert/strict';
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
