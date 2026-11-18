import assert from 'node:assert/strict';
import test from 'node:test';
import { fieldListPullDistance, fieldListPullFocusesComposer, fieldListPullOffset } from '../src/lib/field-list-pull.ts';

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
