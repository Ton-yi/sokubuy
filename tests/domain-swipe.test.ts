import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySwipe, classifyTaskCardSwipe, shouldDismissFieldSheet, taskCardSwipeIntent, taskCardSwipeVelocity } from '../src/lib/swipe.ts';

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
  assert.equal(classifyTaskCardSwipe({ x: -60, y: 55, durationMs: 400 }, false), null);
});

test('task card waits for intent then keeps its axis when the finger drifts', () => {
  assert.equal(taskCardSwipeIntent(8, 0), null);
  assert.equal(taskCardSwipeIntent(9, 4), 'horizontal');
  assert.equal(taskCardSwipeIntent(6, 9), 'vertical');
  assert.equal(taskCardSwipeIntent(15, 14), null);
  assert.equal(classifyTaskCardSwipe({ x: -45, y: 65, durationMs: 450 }, true), 'left');
  assert.equal(classifyTaskCardSwipe({ x: -45, y: 65, durationMs: 450 }, false), null);
});

test('task card reveal scales by the action rail and return takes a shorter drag', () => {
  const drag = { x: 32, y: 0, durationMs: 400, velocityX: 0 };
  assert.equal(classifyTaskCardSwipe(drag, true, { railWidth: 70 }), 'right');
  assert.equal(classifyTaskCardSwipe(drag, true, { railWidth: 132 }), null);
  assert.equal(classifyTaskCardSwipe(drag, true, { railWidth: 132, closingDirection: 'right' }), 'right');
  assert.equal(classifyTaskCardSwipe(drag, true, { railWidth: 132, closingDirection: 'left' }), null);
  assert.equal(classifyTaskCardSwipe({ ...drag, x: 44 }, true, { railWidth: 280 }), 'right');
});

test('task card uses recent flick velocity and respects a retreat at release', () => {
  const flick = taskCardSwipeVelocity([{ x: 0, at: 0 }, { x: 8, at: 385 }, { x: 25, at: 418 }]);
  assert.ok(flick > .5);
  assert.equal(classifyTaskCardSwipe({ x: 25, y: 0, durationMs: 418, velocityX: flick }, true), 'right');
  assert.equal(taskCardSwipeVelocity([{ x: 0, at: 0 }, { x: 25, at: 400 }]), 0);
  assert.equal(classifyTaskCardSwipe({ x: 44, y: 0, durationMs: 400, velocityX: -.25 }, true), null);
  assert.equal(classifyTaskCardSwipe({ x: 12, y: 0, durationMs: 26, velocityX: .45 }, true, { closingDirection: 'right' }), 'right');
  assert.equal(classifyTaskCardSwipe({ x: 12, y: 0, durationMs: 26, velocityX: .45 }, true), null);
});

test('task sheet closes on a fast downward flick or long pull and ignores a short slow pull or reversal', () => {
  assert.equal(shouldDismissFieldSheet(26, .7, 520), true);
  assert.equal(shouldDismissFieldSheet(115, .1, 520), true);
  assert.equal(shouldDismissFieldSheet(26, .1, 520), false);
  assert.equal(shouldDismissFieldSheet(115, -.3, 520), false);
  assert.equal(shouldDismissFieldSheet(-90, .8, 520), false);
});
