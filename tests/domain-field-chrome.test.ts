import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moveFieldChromeSwipe, moveFieldChromeWheel, startFieldChromeSwipe } from '../src/lib/field-chrome.ts';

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

test('wheel scrolling matches equivalent touch movement instead of reversing the bars', () => {
  const wheel = { at: 0, distance: 0 };
  assert.equal(moveFieldChromeWheel(wheel, -15, 100), undefined);
  assert.equal(moveFieldChromeWheel(wheel, -12, 120), true);
  assert.equal(moveFieldChromeWheel(wheel, 5, 140), undefined);
  assert.equal(moveFieldChromeWheel(wheel, 10, 160), false);
});

test('separate scroll gestures cannot accumulate into an accidental chrome toggle', () => {
  const wheel = { at: 0, distance: 0 };
  assert.equal(moveFieldChromeWheel(wheel, -15, 100), undefined);
  assert.equal(moveFieldChromeWheel(wheel, -12, 400), undefined);
  assert.equal(moveFieldChromeWheel(wheel, 0, 410), undefined);
  assert.equal(moveFieldChromeWheel(wheel, Number.NaN, 420), undefined);
  assert.equal(moveFieldChromeWheel(wheel, -12, 440), true);
});
