import assert from 'node:assert/strict';
import test from 'node:test';
import { resizeRectFromHandle, snapMapRect, type ResizeHandle } from '../src/domain/map-snapping.ts';
import type { Rect } from '../src/domain/types.ts';

const close = (actual: number, expected: number): void => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);
const closeRect = (actual: Rect, expected: Rect): void => { for (const key of ['x', 'y', 'width', 'height'] as const) close(actual[key], expected[key]); };
const original: Rect = { x: .3, y: .3, width: .2, height: .2 };

test('all eight resize handles move their own edges while keeping opposite edges stationary', () => {
  const expected: Record<ResizeHandle, Rect> = {
    n: { x: .3, y: .35, width: .2, height: .15 }, s: { x: .3, y: .3, width: .2, height: .25 },
    e: { x: .3, y: .3, width: .25, height: .2 }, w: { x: .35, y: .3, width: .15, height: .2 },
    ne: { x: .3, y: .35, width: .25, height: .15 }, nw: { x: .35, y: .35, width: .15, height: .15 },
    se: { x: .3, y: .3, width: .25, height: .25 }, sw: { x: .35, y: .3, width: .15, height: .25 },
  };
  for (const handle of Object.keys(expected) as ResizeHandle[]) closeRect(resizeRectFromHandle(original, .05, .05, handle), expected[handle]);
});

test('resizing cannot cross the opposite side or the map boundary', () => {
  closeRect(resizeRectFromHandle(original, 10, 10, 'nw'), { x: .495, y: .495, width: .005, height: .005 });
  closeRect(resizeRectFromHandle(original, -10, -10, 'se', .02), { ...original, width: .02, height: .02 });
  closeRect(resizeRectFromHandle(original, -10, -10, 'nw'), { x: 0, y: 0, width: .5, height: .5 });
  closeRect(resizeRectFromHandle(original, 10, 10, 'se'), { ...original, width: .7, height: .7 });
});

test('moving snaps adjacent edges without changing either size and returns alignment guide spans', () => {
  const moving = { x: .405, y: .51, width: .1, height: .1 };
  const reference = { x: .2, y: .2, width: .2, height: .2 };
  const result = snapMapRect(moving, [reference], { mode: 'move', thresholdX: .01, thresholdY: .001 });
  closeRect(result.rect, { ...moving, x: .4 });
  assert.deepEqual(result.guides, [{ axis: 'x', value: .4, start: .2, end: .61 }]);
  assert.deepEqual(moving, { x: .405, y: .51, width: .1, height: .1 });
});

test('moving supports center alignment and independently scaled horizontal and vertical thresholds', () => {
  const moving = { x: .247, y: .407, width: .1, height: .1 };
  const result = snapMapRect(moving, [{ x: .2, y: .2, width: .2, height: .2 }], { mode: 'move', thresholdX: .004, thresholdY: .006 });
  closeRect(result.rect, { ...moving, x: .25 });
  assert.equal(result.guides.length, 1);
  close(result.guides[0].value, .3);
});

test('moving stays within the map without shrinking and ignores candidates that would leave the map', () => {
  const moving = { x: .8, y: .9, width: .2, height: .1 };
  const result = snapMapRect(moving, [{ x: .91, y: .2, width: .09, height: .1 }], { mode: 'move', thresholdX: .03, thresholdY: .01 });
  closeRect(result.rect, moving);
  closeRect(snapMapRect({ ...moving, x: 1.2, y: -1 }, [], { mode: 'move', thresholdX: .01, thresholdY: .01 }).rect, { ...moving, x: .8, y: 0 });
});

test('resize snaps active edges to another booth while anchoring the opposite edges', () => {
  const moving = { x: .305, y: .305, width: .195, height: .195 };
  const result = snapMapRect(moving, [{ x: .3, y: .3, width: .1, height: .1 }], { mode: 'resize', handle: 'nw', thresholdX: .01, thresholdY: .01 });
  closeRect(result.rect, original);
  assert.equal(result.guides.length, 2);
});

test('resize can match width and height of distant booths without moving the stationary corner', () => {
  const moving = { x: .1, y: .1, width: .197, height: .147 };
  const result = snapMapRect(moving, [{ x: .7, y: .7, width: .2, height: .15 }], { mode: 'resize', handle: 'se', thresholdX: .005, thresholdY: .005 });
  closeRect(result.rect, { ...moving, width: .2, height: .15 });
  assert.equal(result.guides.length, 2);
  const reverse = snapMapRect({ x: .303, y: .353, width: .197, height: .147 }, [{ x: .7, y: .7, width: .2, height: .15 }], { mode: 'resize', handle: 'nw', thresholdX: .005, thresholdY: .005 });
  closeRect(reverse.rect, { x: .3, y: .35, width: .2, height: .15 });
});

test('one-sided resize does not snap the inactive axis and does not collapse to an aligned opposite edge', () => {
  const result = snapMapRect(original, [{ x: .499, y: .301, width: .1, height: .2 }], { mode: 'resize', handle: 'w', thresholdX: .3, thresholdY: .1 });
  close(result.rect.x + result.rect.width, .5);
  close(result.rect.y, original.y);
  close(result.rect.height, original.height);
  assert.ok(result.rect.width >= .005 - 1e-9);
  assert.ok(result.guides.every(guide => guide.axis === 'x'));
});

test('snap chooses the nearest valid candidate and remains unchanged beyond tolerance', () => {
  const moving = { x: .4, y: .6, width: .1, height: .1 };
  const others = [{ x: .2, y: .1, width: .197, height: .1 }, { x: .2, y: .2, width: .201, height: .1 }];
  const result = snapMapRect(moving, others, { mode: 'move', thresholdX: .005, thresholdY: .001 });
  close(result.rect.x, .401);
  closeRect(snapMapRect(moving, others, { mode: 'move', thresholdX: .0001, thresholdY: .001 }).rect, moving);
});

test('inactive dimensions and zero-motion drags retain their exact stored values', () => {
  const fractional = { x: .131, y: .273, width: .197, height: .147 };
  assert.deepEqual(resizeRectFromHandle(fractional, 0, 0, 'se'), fractional);
  const horizontal = resizeRectFromHandle(fractional, .02, .09, 'e');
  assert.equal(horizontal.y, fractional.y);
  assert.equal(horizontal.height, fractional.height);
  const vertical = resizeRectFromHandle(fractional, .09, .02, 's');
  assert.equal(vertical.x, fractional.x);
  assert.equal(vertical.width, fractional.width);
});
