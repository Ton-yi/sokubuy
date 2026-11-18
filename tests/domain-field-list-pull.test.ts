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

test('chat focuses beyond the latest end, or after a downwards pull when the conversation fits', () => {
  assert.equal(fieldListPullFocusesComposer(-65, 600), true);
  assert.equal(fieldListPullFocusesComposer(65, 600), false);
  assert.equal(fieldListPullFocusesComposer(65, 0), true);
  assert.equal(fieldListPullFocusesComposer(-65, 0), true);
  assert.equal(fieldListPullFocusesComposer(18, 0), false);
  assert.equal(fieldListPullFocusesComposer(-18, 600), false);
});
