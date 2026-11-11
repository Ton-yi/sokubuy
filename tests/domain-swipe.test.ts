import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySwipe, classifyTaskCardSwipe, shouldDismissFieldSheet } from '../src/lib/swipe.ts';

test('swipes follow the selected axis and sign', () => {
  assert.equal(classifySwipe({ x: -100, y: 10, durationMs: 240 }, 'horizontal'), 'left');
  assert.equal(classifySwipe({ x: 100, y: -10, durationMs: 240 }, 'horizontal'), 'right');
  assert.equal(classifySwipe({ x: 10, y: -100, durationMs: 240 }, 'vertical'), 'up');
  assert.equal(classifySwipe({ x: -10, y: 100, durationMs: 240 }, 'vertical'), 'down');
});

test('ordinary taps and short drags stay below the inclusive 60px threshold', () => {
  assert.equal(classifySwipe({ x: 0, y: 0, durationMs: 80 }, 'horizontal'), null);
  assert.equal(classifySwipe({ x: 59.9, y: 0, durationMs: 180 }, 'horizontal'), null);
  assert.equal(classifySwipe({ x: 60, y: 0, durationMs: 180 }, 'horizontal'), 'right');
});

test('diagonal movement needs a clear 1.4 to 1 axis preference', () => {
  assert.equal(classifySwipe({ x: 100, y: 80, durationMs: 180 }, 'horizontal'), null);
  assert.equal(classifySwipe({ x: 70, y: 50, durationMs: 180 }, 'horizontal'), 'right');
  assert.equal(classifySwipe({ x: 15, y: 200, durationMs: 180 }, 'horizontal'), null);
  assert.equal(classifySwipe({ x: 50, y: 70, durationMs: 180 }, 'vertical'), 'down');
});

test('invalid samples never trigger navigation', () => {
  for (const durationMs of [-1, NaN, Infinity]) {
    assert.equal(classifySwipe({ x: 100, y: 0, durationMs }, 'horizontal'), null);
  }
  assert.equal(classifySwipe({ x: Infinity, y: 0, durationMs: 100 }, 'horizontal'), null);
  assert.equal(classifySwipe({ x: 100, y: NaN, durationMs: 100 }, 'horizontal'), null);
});

test('deliberate slow drags work while stationary holds and short drags do not', () => {
  assert.equal(classifySwipe({ x: 100, y: 0, durationMs: 10000 }, 'horizontal'), 'right');
  assert.equal(classifySwipe({ x: 0, y: 120, durationMs: 10000 }, 'vertical'), 'down');
  assert.equal(classifySwipe({ x: 0, y: 0, durationMs: 50000 }, 'vertical'), null);
  assert.equal(classifySwipe({ x: 0, y: 59.9, durationMs: 10000 }, 'vertical'), null);
});

test('task actions follow physical swipe direction and accept short horizontal flicks', () => {
  assert.equal(classifyTaskCardSwipe({ x: -60, y: 5, durationMs: 400 }, true), 'left');
  assert.equal(classifyTaskCardSwipe({ x: 30, y: -7, durationMs: 40 }, true), 'right');
  assert.equal(classifyTaskCardSwipe({ x: 30, y: 5, durationMs: 350 }, true), null);
  assert.equal(classifyTaskCardSwipe({ x: -60, y: 52, durationMs: 400 }, false), null);
});

test('task sheet closes on a fast downward flick or long pull and ignores a short slow pull or reversal', () => {
  assert.equal(shouldDismissFieldSheet(26, .7, 520), true);
  assert.equal(shouldDismissFieldSheet(115, .1, 520), true);
  assert.equal(shouldDismissFieldSheet(26, .1, 520), false);
  assert.equal(shouldDismissFieldSheet(115, -.3, 520), false);
  assert.equal(shouldDismissFieldSheet(-90, .8, 520), false);
});
