import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySwipe, classifyTaskCardSwipe, fieldSheetApplyStep, fieldSheetBackdropOpacity, fieldSheetDragOffset, fieldSheetReleaseDuration, shouldDismissFieldSheet, taskCardSwipeArmed, taskCardSwipeDeadzone, taskCardSwipeIntent, taskCardSwipePosition, taskCardSwipeSettleMs, taskCardSwipeVelocity } from '../src/lib/swipe.ts';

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
  // horizontal lock requires >= 10px and 1.2:1 cone
  assert.equal(taskCardSwipeIntent(9, 0), null);
  assert.equal(taskCardSwipeIntent(10, 0), 'horizontal');
  assert.equal(taskCardSwipeIntent(12, 9), 'horizontal'); // 12 >= 9*1.2=10.8 ✓
  assert.equal(taskCardSwipeIntent(10, 9), null);         // 10 < 9*1.2=10.8 and vertical<10
  // vertical lock requires >= 10px and 1.25:1
  assert.equal(taskCardSwipeIntent(0, 9), null);
  assert.equal(taskCardSwipeIntent(0, 10), 'vertical');
  assert.equal(taskCardSwipeIntent(8, 10), 'vertical');   // 10 >= 8*1.25=10 ✓
  // diagonal 14x12 stays null with the 1.2/1.25 cones
  assert.equal(taskCardSwipeIntent(14, 12), null);        // 14 < 12*1.2=14.4, vertical 12 < 14*1.25=17.5
  assert.equal(taskCardSwipeIntent(taskCardSwipeDeadzone, 0), 'horizontal');
  assert.equal(classifyTaskCardSwipe({ x: -45, y: 65, durationMs: 450 }, true), 'left');
  assert.equal(classifyTaskCardSwipe({ x: -45, y: 65, durationMs: 450 }, false), null);
});

test('extreme vertical drift after a horizontal lock never fails the swipe', () => {
  // Once locked, classifyTaskCardSwipe ignores the vertical component entirely.
  assert.equal(classifyTaskCardSwipe({ x: -75, y: 180, durationMs: 220, velocityX: -0.4 }, true), 'left');
  assert.equal(classifyTaskCardSwipe({ x: 75, y: -160, durationMs: 220, velocityX: 0.4 }, true), 'right');
});

test('fieldSheetApplyStep seamlessly routes a single step through all three zones', () => {
  // (a) Bidirectional: scroll down, then reverse up until scrollTop reaches 0
  //     and immediately spills into the dismiss offset — all in one step.
  const resumeDismiss = fieldSheetApplyStep({ offset: 0, scrollTop: 100, bottomPullRaw: 0 }, 200, 200, true);
  assert.deepEqual(resumeDismiss, { offset: 100, scrollTop: 0, bottomPullRaw: 0, leftoverDown: 0 });

  // (b1) Dismiss offset > 0 reversed up unwinds offset and carries into scrollTop.
  const unwindIntoScroll = fieldSheetApplyStep({ offset: 100, scrollTop: 0, bottomPullRaw: 0 }, -200, 200, true);
  assert.deepEqual(unwindIntoScroll, { offset: 0, scrollTop: 100, bottomPullRaw: 0, leftoverDown: 0 });

  // (b2) When maxScroll === 0 the remainder from unwound offset becomes bottomPullRaw.
  const unwindIntoBottom = fieldSheetApplyStep({ offset: 100, scrollTop: 0, bottomPullRaw: 0 }, -200, 0, true);
  assert.deepEqual(unwindIntoBottom, { offset: 0, scrollTop: 0, bottomPullRaw: -100, leftoverDown: 0 });

  // (c) Short list bottomPullRaw < 0 reversed down unwinds to 0 and feeds dismiss offset.
  const bottomToDismiss = fieldSheetApplyStep({ offset: 0, scrollTop: 0, bottomPullRaw: -50 }, 100, 0, true);
  assert.deepEqual(bottomToDismiss, { offset: 50, scrollTop: 0, bottomPullRaw: 0, leftoverDown: 0 });

  // (d) offsetCapacity=false (high map sheet): hitting scrollTop===0 with downward
  //     step returns the remaining positive leftoverDown for map handoff.
  const mapHandoff = fieldSheetApplyStep({ offset: 0, scrollTop: 30, bottomPullRaw: 0 }, 100, 200, false);
  assert.deepEqual(mapHandoff, { offset: 0, scrollTop: 0, bottomPullRaw: 0, leftoverDown: 70 });
});

test('task card reveal scales by the action rail and return takes a shorter drag', () => {
  // open threshold = max(30, min(44, width*0.36))
  // railWidth=70: threshold=max(30,min(44,25.2))=30. x=30 passes
  const drag = { x: 30, y: 0, durationMs: 400, velocityX: 0 };
  assert.equal(classifyTaskCardSwipe(drag, true, { railWidth: 70 }), 'right');
  // railWidth=132: threshold=max(30,min(44,47.5))=44. x=30 fails
  assert.equal(classifyTaskCardSwipe(drag, true, { railWidth: 132 }), null);
  // close threshold = max(16, min(30, width*0.24)): railWidth=132 → max(16,min(30,31.7))=30. x=30 passes
  assert.equal(classifyTaskCardSwipe(drag, true, { railWidth: 132, closingDirection: 'right' }), 'right');
  assert.equal(classifyTaskCardSwipe(drag, true, { railWidth: 132, closingDirection: 'left' }), null);
  // railWidth=280: threshold=max(30,min(44,100.8))=44. x=44 passes
  assert.equal(classifyTaskCardSwipe({ ...drag, x: 44 }, true, { railWidth: 280 }), 'right');
});

test('task card uses recent flick velocity and respects a retreat at release', () => {
  const flick = taskCardSwipeVelocity([{ x: 0, at: 0 }, { x: 8, at: 385 }, { x: 25, at: 418 }]);
  assert.ok(flick > .5);
  assert.equal(classifyTaskCardSwipe({ x: 25, y: 0, durationMs: 418, velocityX: flick }, true), 'right');
  assert.equal(taskCardSwipeVelocity([{ x: 0, at: 0 }, { x: 25, at: 400 }]), 0);
  // velocity >= -0.18 required; -0.25 fails
  assert.equal(classifyTaskCardSwipe({ x: 44, y: 0, durationMs: 400, velocityX: -.25 }, true), null);
  // close velocity threshold is 0.26; x=12 >= min(12 close) and velocityX=0.45 >= 0.26
  assert.equal(classifyTaskCardSwipe({ x: 12, y: 0, durationMs: 26, velocityX: .45 }, true, { closingDirection: 'right' }), 'right');
  // open velocity threshold is 0.36; x=12 < 18 and velocityX=0.45 >= 0.36 → passes
  assert.equal(classifyTaskCardSwipe({ x: 12, y: 0, durationMs: 26, velocityX: .45 }, true), null);
});

test('task sheet closes on a fast downward flick or long pull and ignores a short slow pull or reversal', () => {
  assert.equal(shouldDismissFieldSheet(26, .7, 520), true);
  assert.equal(shouldDismissFieldSheet(115, .1, 520), true);
  assert.equal(shouldDismissFieldSheet(26, .1, 520), false);
  assert.equal(shouldDismissFieldSheet(115, -.3, 520), false);
  assert.equal(shouldDismissFieldSheet(-90, .8, 520), false);
});

test('fieldSheetDragOffset tracks down 1:1 and gives soft rubber-band above start', () => {
  assert.equal(fieldSheetDragOffset(0), 0);
  assert.equal(fieldSheetDragOffset(50), 50);
  assert.equal(fieldSheetDragOffset(200), 200);
  const small = fieldSheetDragOffset(-10);
  assert.ok(small < 0 && small > -14);
  const large = fieldSheetDragOffset(-200);
  assert.ok(large < 0 && large > -14);
  // less negative = greater (smaller absolute pull-back)
  assert.ok(fieldSheetDragOffset(-10) > fieldSheetDragOffset(-50));
});

test('fieldSheetBackdropOpacity is 1 at rest and fades as the sheet slides down', () => {
  assert.equal(fieldSheetBackdropOpacity(0, 400), 1);
  assert.equal(fieldSheetBackdropOpacity(-10, 400), 1);
  assert.equal(fieldSheetBackdropOpacity(0, 0), 1);
  const mid = fieldSheetBackdropOpacity(200, 400);
  assert.ok(mid > 0.15 && mid < 1);
  const low = fieldSheetBackdropOpacity(400, 400);
  assert.ok(low >= 0.15 && low < mid);
  assert.ok(fieldSheetBackdropOpacity(200, 400) > fieldSheetBackdropOpacity(300, 400));
});

test('taskCardSwipePosition removes deadzone from rest, tracks 1:1 inside rail, damps overscroll', () => {
  // At rest=0, drag exactly at deadzone → 0 (right-open: min=0, max=100)
  assert.equal(taskCardSwipePosition(0, 10, 0, 100), 0);
  assert.equal(taskCardSwipePosition(0, -10, -100, 0), 0);
  // At rest=0, drag just past deadzone → 1px out (right-open)
  assert.equal(taskCardSwipePosition(0, 11, 0, 100), 1);
  // 1:1 tracking inside [min, max] (right-open)
  assert.equal(taskCardSwipePosition(0, 50, 0, 100), 40); // effectiveDrag=40
  // 1:1 tracking already open (left-open, rest=-100, closing drag back)
  assert.equal(taskCardSwipePosition(-100, 40, -100, 0), -60); // raw=-60 inside [-100,0]
  // elastic overscroll past max (right-open, dragging too far right): capped at ≤26
  const overMax = taskCardSwipePosition(0, 200, 0, 100); // effectiveDrag=190, raw=190>max=100
  assert.ok(overMax > 100 && overMax <= 126);
  // elastic overscroll below min (left-open, dragging too far left): capped at ≤26
  const belowMin = taskCardSwipePosition(0, -200, -100, 0); // effectiveDrag=-190, raw=-190<-100
  assert.ok(belowMin < -100 && belowMin >= -126);
  // closing from left-open: dragging past 0 on closing side uses tight cap ≤10
  const closingPast = taskCardSwipePosition(-100, 110, -100, 0); // raw=10 > max=0, tight cap
  assert.ok(closingPast > 0 && closingPast <= 10);
  // closing from right-open: dragging past 0 on closing side uses tight cap ≤10
  const closingPastR = taskCardSwipePosition(100, -110, 0, 100); // raw=-10 < min=0, tight cap
  assert.ok(closingPastR < 0 && closingPastR >= -10);
});

test('taskCardSwipeArmed matches classifyTaskCardSwipe thresholds', () => {
  // open threshold for width=100: max(30,min(44,36))=36
  assert.equal(taskCardSwipeArmed(35, 100, false), false);
  assert.equal(taskCardSwipeArmed(36, 100, false), true);
  // close threshold for width=100: max(16,min(30,24))=24
  assert.equal(taskCardSwipeArmed(23, 100, true), false);
  assert.equal(taskCardSwipeArmed(24, 100, true), true);
  // direction of drag doesn't matter, only magnitude
  assert.equal(taskCardSwipeArmed(-36, 100, false), true);
  // zero/invalid width falls back to safeWidth=100
  assert.equal(taskCardSwipeArmed(36, 0, false), true);
});

test('taskCardSwipeSettleMs is bounded [165, 265] and faster at higher velocity', () => {
  const slow = taskCardSwipeSettleMs(100, 0);
  const fast = taskCardSwipeSettleMs(100, 2);
  assert.ok(slow >= 165 && slow <= 265);
  assert.ok(fast >= 165 && fast <= 265);
  assert.ok(fast < slow);
  // near-zero remaining still in range
  const near = taskCardSwipeSettleMs(0, 0);
  assert.ok(near >= 165 && near <= 265);
  // high velocity hits floor
  assert.equal(taskCardSwipeSettleMs(0, 100), 165);
});

test('fieldSheetReleaseDuration adjusts for dismiss velocity and settle distance', () => {
  const dismiss = fieldSheetReleaseDuration(300, 0, true);
  const fastDismiss = fieldSheetReleaseDuration(300, 1.5, true);
  assert.ok(dismiss >= 145 && dismiss <= 245);
  assert.ok(fastDismiss < dismiss);
  const settle = fieldSheetReleaseDuration(100, 0, false);
  const farSettle = fieldSheetReleaseDuration(400, 0, false);
  assert.ok(settle >= 160 && settle <= 260);
  assert.ok(farSettle > settle);
});
