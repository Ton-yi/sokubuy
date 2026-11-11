import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moveFieldChromeScroll } from '../src/lib/field-chrome.ts';

test('reading farther down hides the controls and scrolling back up reveals them', () => {
  const scroll = { top: 0, distance: 0 };
  assert.equal(moveFieldChromeScroll(scroll, 16, 300), undefined);
  assert.equal(moveFieldChromeScroll(scroll, 28, 300), true);
  assert.equal(moveFieldChromeScroll(scroll, 23, 300), undefined);
  assert.equal(moveFieldChromeScroll(scroll, 13, 300), false);
});

test('returning to the top reveals the controls even after a small upward movement', () => {
  const scroll = { top: 5, distance: 40 };
  assert.equal(moveFieldChromeScroll(scroll, 0, 300), false);
  assert.equal(moveFieldChromeScroll(scroll, -15, 300), false);
  assert.equal(moveFieldChromeScroll(scroll, 2, 300), undefined);
});

test('elastic movement at the bottom does not change the direction', () => {
  const scroll = { top: 260, distance: 0 };
  assert.equal(moveFieldChromeScroll(scroll, 300, 300), true);
  assert.equal(moveFieldChromeScroll(scroll, 330, 300), undefined);
  assert.equal(moveFieldChromeScroll(scroll, 300, 300), undefined);
  assert.equal(moveFieldChromeScroll(scroll, 283, 300), false);
});
