import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fieldListDragVelocity, fieldListGlide, fieldListPullDistance, fieldListPullFocusesComposer,
  fieldListPullOffset, fieldListRebound, fieldListReleaseVelocity,
} from '../src/lib/field-list-pull.ts';

test('scrolling is native until the finger crosses the applicable boundary', () => {
  assert.equal(fieldListPullDistance(85, 50, 200, 36), 0);
  assert.equal(fieldListPullDistance(25, 0, 100, 70), 45);
  assert.equal(fieldListPullDistance(70, 100, 100, -70), -40);
  assert.equal(fieldListPullDistance(110, 105, 100, -10), -10);
  assert.equal(fieldListPullDistance(70, 88, 100, -70), 0);
});

test('short lists can be pulled both ways and limit visible travel', () => {
  assert.equal(fieldListPullDistance(0, 0, 0, 70), 70);
  assert.equal(fieldListPullDistance(0, 0, 0, -70), -70);
  assert.equal(fieldListPullOffset(0), 0);
  assert.ok(fieldListPullOffset(60) > 6 && fieldListPullOffset(60) < fieldListPullOffset(160));
  assert.ok(fieldListPullOffset(800) <= 32);
  assert.equal(fieldListPullOffset(-50), -fieldListPullOffset(50));
});

test('chat requires 120px past the latest end, excluding the travel used to scroll existing messages', () => {
  const pull = (travel: number) => fieldListPullDistance(270, 600, 600, travel);
  assert.equal(fieldListPullFocusesComposer(pull(-330), 600, 0), false);
  assert.equal(fieldListPullFocusesComposer(pull(-395), 600, 0), false);
  assert.equal(fieldListPullFocusesComposer(pull(-449), 600, 0), false);
  assert.equal(fieldListPullFocusesComposer(pull(-450), 600, 0), true);
  assert.equal(fieldListPullFocusesComposer(180, 600, 0), false);
});

test('short conversations allow a deliberate pull either way while light and diagonal pulls keep the input unfocused', () => {
  for (const direction of [-1, 1]) {
    assert.equal(fieldListPullFocusesComposer(direction * 65, 0, 0), false);
    assert.equal(fieldListPullFocusesComposer(direction * 119, 0, 0), false);
    assert.equal(fieldListPullFocusesComposer(direction * 120, 0, 35), true);
    assert.equal(fieldListPullFocusesComposer(direction * 120, 0, 100), false);
  }
});

test('a quick drag can coast, a paused drag stops, and a reversal takes the latest direction', () => {
  const speed = fieldListDragVelocity(0, -50, 20);
  assert.ok(fieldListReleaseVelocity(speed, 0) < -.5);
  assert.equal(fieldListReleaseVelocity(speed, 100), 0);
  assert.equal(fieldListReleaseVelocity(.11, 0), 0);
  assert.ok(fieldListDragVelocity(speed, 24, 16) > 0);
  assert.equal(fieldListReleaseVelocity(10, 0), 2.5);
});

test('manual glide slows from release and travels less than the viewport', () => {
  const at = (time: number) => fieldListGlide(2, 200, time);
  assert.equal(at(0).travel, 0);
  assert.ok(at(40).travel > at(80).travel - at(40).travel);
  assert.ok(at(1000).travel < 200);
  assert.equal(at(1000).done, true);
  assert.equal(fieldListGlide(-2, 200, 40).travel, -at(40).travel);
});

test('edge recoil follows release direction and settles without crossing the boundary', () => {
  // Gliding into an edge can start a small spring from rest.
  assert.ok(fieldListRebound(0, 1.2, 32) > 0);
  assert.ok(fieldListRebound(0, -1.2, 32) < 0);
  const offset = fieldListPullOffset(52);
  assert.equal(fieldListRebound(offset, 1, 0), offset);
  assert.ok(fieldListRebound(offset, 1, 20) > fieldListRebound(offset, -1, 20));
  for (const speed of [-2.5, 0, 2.5]) {
    for (let ms = 0; ms < 500; ms += 12) {
      const position = fieldListRebound(offset, speed, ms);
      assert.ok(position >= 0 && position <= 32);
      assert.equal(fieldListRebound(-offset, -speed, ms), -position);
    }
    assert.ok(fieldListRebound(offset, speed, 500) < .1);
  }
});
