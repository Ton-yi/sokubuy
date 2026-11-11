import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moveFieldChromeSwipe, startFieldChromeSwipe } from '../src/lib/field-chrome.ts';

test('a downward finger swipe hides both bars and reversing upward reveals them', () => {
  const swipe = startFieldChromeSwipe(120, 200);
  assert.equal(moveFieldChromeSwipe(swipe, 121, 215), undefined);
  assert.equal(moveFieldChromeSwipe(swipe, 122, 227), true);
  assert.equal(moveFieldChromeSwipe(swipe, 121, 222), undefined);
  assert.equal(moveFieldChromeSwipe(swipe, 121, 212), false);
});

test('a task swipe that starts horizontally cannot move the page bars', () => {
  const swipe = startFieldChromeSwipe(160, 200);
  assert.equal(moveFieldChromeSwipe(swipe, 145, 202), undefined);
  assert.equal(moveFieldChromeSwipe(swipe, 115, 244), undefined);
  assert.equal(moveFieldChromeSwipe(swipe, 150, 191), undefined);
});
