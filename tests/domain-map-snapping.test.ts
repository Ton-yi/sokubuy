import assert from 'node:assert/strict';
import test from 'node:test';
import { mapGroupSnapReferences, resizeRectFromHandle, snapMapRect, type ResizeHandle } from '../src/domain/map-snapping.ts';
import type { BoothCell, Rect } from '../src/domain/types.ts';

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

test('moving repeats the edge gap of consecutive booths in the same row and shows both measured gaps', () => {
  const references = [{ x: .1, y: .2, width: .1, height: .1 }, { x: .25, y: .2, width: .1, height: .1 }];
  const moving = { x: .398, y: .2, width: .1, height: .1 };
  const result = snapMapRect(moving, references, { mode: 'move', thresholdX: .004, thresholdY: .004 });
  closeRect(result.rect, { ...moving, x: .4 });
  const gaps = result.guides.filter(guide => guide.kind === 'spacing');
  assert.equal(gaps.length, 2);
  assert.ok(gaps.every(guide => guide.axis === 'y'));
  close(gaps[0].start, .2); close(gaps[0].end, .25);
  close(gaps[1].start, .35); close(gaps[1].end, .4);
  for (const guide of gaps) { close(guide.gap!, .05); close(guide.end - guide.start, .05); }
  assert.deepEqual(references, [{ x: .1, y: .2, width: .1, height: .1 }, { x: .25, y: .2, width: .1, height: .1 }]);
});

test('equal-gap magnetism supports the opposite side and vertical columns', () => {
  const before = snapMapRect({ x: .002, y: .2, width: .1, height: .1 },
    [{ x: .15, y: .2, width: .1, height: .1 }, { x: .3, y: .2, width: .1, height: .1 }],
    { mode: 'move', thresholdX: .004, thresholdY: .004 });
  close(before.rect.x, 0);
  assert.equal(before.guides.filter(guide => guide.kind === 'spacing').length, 2);
  const vertical = snapMapRect({ x: .2, y: .399, width: .1, height: .1 },
    [{ x: .2, y: .1, width: .1, height: .1 }, { x: .2, y: .25, width: .1, height: .1 }],
    { mode: 'move', thresholdX: .004, thresholdY: .004 });
  close(vertical.rect.y, .4);
  assert.ok(vertical.guides.filter(guide => guide.kind === 'spacing').every(guide => guide.axis === 'x'));
});

test('spacing uses facing edges for unequal widths and a whole selected group', () => {
  const group = { x: .449, y: .2, width: .22, height: .2 };
  const references = [{ x: .1, y: .2, width: .1, height: .1 }, { x: .25, y: .2, width: .15, height: .1 }];
  const result = snapMapRect(group, references, { mode: 'move', thresholdX: .004, thresholdY: .004 });
  closeRect(result.rect, { ...group, x: .45 });
  const gaps = result.guides.filter(guide => guide.kind === 'spacing');
  assert.equal(gaps.length, 2);
  assert.ok(gaps.every(guide => Math.abs(guide.end - guide.start - .05) < 1e-9));
});

test('distant rows, overlapping reference booths and resize gestures cannot create spacing magnets', () => {
  const moving = { x: .398, y: .2, width: .1, height: .1 };
  for (const references of [
    [{ x: .1, y: .6, width: .1, height: .1 }, { x: .25, y: .6, width: .1, height: .1 }],
    [{ x: .1, y: .2, width: .2, height: .1 }, { x: .25, y: .2, width: .2, height: .1 }],
  ]) {
    const result = snapMapRect(moving, references, { mode: 'move', thresholdX: .004, thresholdY: .004 });
    assert.ok(result.guides.every(guide => guide.kind !== 'spacing'));
    close(result.rect.x, moving.x);
  }
  const resize = snapMapRect(moving, [{ x: .1, y: .2, width: .1, height: .1 }, { x: .25, y: .2, width: .1, height: .1 }],
    { mode: 'resize', handle: 'e', thresholdX: .004, thresholdY: .004 });
  assert.ok(resize.guides.every(guide => guide.kind !== 'spacing'));
});

test('spacing candidates obey the map boundary and obstacles instead of extending past them', () => {
  const outside = snapMapRect({ x: .897, y: .2, width: .1, height: .1 },
    [{ x: .65, y: .2, width: .1, height: .1 }, { x: .8, y: .2, width: .1, height: .1 }],
    { mode: 'move', thresholdX: .06, thresholdY: .004 });
  assert.ok(outside.rect.x + outside.rect.width <= 1);
  assert.ok(outside.guides.every(guide => guide.kind !== 'spacing'));
  const obstructed = snapMapRect({ x: .398, y: .2, width: .1, height: .1 },
    [{ x: .1, y: .2, width: .1, height: .1 }, { x: .25, y: .2, width: .1, height: .1 }, { x: .499, y: .26, width: .02, height: .02 }],
    { mode: 'move', thresholdX: .004, thresholdY: .001 });
  assert.ok(obstructed.guides.every(guide => guide.kind !== 'spacing'));
  assert.ok(obstructed.rect.x + obstructed.rect.width <= .499 + 1e-9);
});

test('inserting between unequal booths equalizes facing edge gaps after accounting for the dragged size', () => {
  const moving = { x: .309, y: .2, width: .1, height: .1 };
  const references = [{ x: .1, y: .2, width: .12, height: .1 }, { x: .5, y: .2, width: .08, height: .1 }];
  const result = snapMapRect(moving, references, { mode: 'move', thresholdX: .003, thresholdY: .001 });
  closeRect(result.rect, { ...moving, x: .31 });
  const gaps = result.guides.filter(guide => guide.kind === 'spacing');
  assert.equal(gaps.length, 2);
  for (const guide of gaps) { close(guide.gap!, .09); close(guide.end - guide.start, .09); }
  close(gaps[0].start, .22); close(gaps[1].end, .5);
});

test('vertical insertion supports whole groups and refuses a space too small or obstructed', () => {
  const group = { x: .2, y: .279, width: .1, height: .12 };
  const references = [{ x: .2, y: .1, width: .1, height: .08 }, { x: .2, y: .5, width: .1, height: .1 }];
  const result = snapMapRect(group, references, { mode: 'move', thresholdX: .001, thresholdY: .003 });
  closeRect(result.rect, { ...group, y: .28 });
  const gaps = result.guides.filter(guide => guide.kind === 'spacing');
  assert.equal(gaps.length, 2);
  assert.ok(gaps.every(guide => guide.axis === 'x'));
  for (const guide of gaps) close(guide.end - guide.start, .1);
  const tooLarge = snapMapRect({ ...group, height: .33 }, references, { mode: 'move', thresholdX: .001, thresholdY: .01 });
  assert.ok(tooLarge.guides.every(guide => guide.kind !== 'spacing'));
  const obstructed = snapMapRect({ x: .309, y: .2, width: .1, height: .1 },
    [{ x: .1, y: .2, width: .12, height: .1 }, { x: .5, y: .2, width: .08, height: .1 }, { x: .3, y: .21, width: .1, height: .02 }],
    { mode: 'move', thresholdX: .003, thresholdY: .001 });
  assert.ok(obstructed.guides.every(guide => guide.kind !== 'spacing'));
});

const booth = (id: string, geometry: Rect): BoothCell => ({ id, prefix: 'A', number: 1, split: 'single', geometry });

test('moving a group repeats the gap between stationary group edges in either axis', () => {
  const horizontal = [
    booth('a1', { x: .1, y: .2, width: .04, height: .04 }), booth('a2', { x: .15, y: .25, width: .05, height: .05 }),
    booth('b1', { x: .28, y: .2, width: .06, height: .05 }), booth('b2', { x: .35, y: .25, width: .07, height: .05 }),
  ];
  const groups = [{ id: 'a', name: 'A', cellIds: ['a1', 'a2'] }, { id: 'b', name: 'B', cellIds: ['b1', 'b2'] }];
  const moving = { x: .498, y: .2, width: .11, height: .1 };
  const transpose = ({ x, y, width, height }: Rect): Rect => ({ x: y, y: x, width: height, height: width });
  for (const vertical of [false, true]) {
    const cells = vertical ? horizontal.map(cell => ({ ...cell, geometry: transpose(cell.geometry) })) : horizontal;
    const raw = vertical ? transpose(moving) : moving;
    const fixedCells = cells.map(cell => cell.geometry);
    const options = { mode: 'move' as const, thresholdX: .004, thresholdY: .004 };
    const withoutGroup = snapMapRect(raw, fixedCells, options);
    closeRect(withoutGroup.rect, raw);
    assert.ok(withoutGroup.guides.every(guide => guide.kind !== 'spacing'));
    const spacingGroups = mapGroupSnapReferences(cells, groups, ['dragged-cell']);
    const result = snapMapRect(raw, fixedCells, { ...options, spacingGroups });
    closeRect(result.rect, vertical ? transpose({ ...moving, x: .5 }) : { ...moving, x: .5 });
    const gaps = result.guides.filter(guide => guide.kind === 'spacing');
    assert.equal(gaps.length, 2);
    assert.ok(gaps.every(guide => guide.axis === (vertical ? 'x' : 'y')));
    close(gaps[0].start, .2); close(gaps[0].end, .28);
    close(gaps[1].start, .42); close(gaps[1].end, .5);
    for (const guide of gaps) close(guide.gap!, .08);
  }
});

test('group references exclude every moving group and incomplete stationary groups', () => {
  const cells = [
    booth('a1', { x: .1, y: .2, width: .04, height: .04 }), booth('a2', { x: .15, y: .25, width: .05, height: .05 }),
    booth('b1', { x: .28, y: .2, width: .06, height: .05 }), booth('b2', { x: .35, y: .25, width: .07, height: .05 }),
    booth('c1', { x: .5, y: .6, width: .1, height: .1 }),
  ];
  const groups = [
    { id: 'a', name: 'A', cellIds: ['a1', 'a2'] }, { id: 'b', name: 'B', cellIds: ['b1', 'b2'] },
    { id: 'c', name: 'C', cellIds: ['c1', 'missing'] },
  ];
  const references = mapGroupSnapReferences(cells, groups, ['a1']);
  assert.equal(references.length, 1);
  closeRect(references[0], { x: .28, y: .2, width: .14, height: .1 });
  assert.deepEqual(mapGroupSnapReferences(cells, groups, ['a1', 'a2', 'b1', 'b2']), []);
});

test('group-gap guides win ties with ordinary cell alignment and respect fixed obstacles', () => {
  const spacingGroups = [{ x: .1, y: .2, width: .1, height: .1 }, { x: .25, y: .2, width: .1, height: .1 }];
  const moving = { x: .399, y: .2, width: .1, height: .1 };
  const options = { mode: 'move' as const, thresholdX: .004, thresholdY: .001, spacingGroups };
  const alignment = { x: .5, y: .6, width: .05, height: .1 };
  const result = snapMapRect(moving, [alignment], options);
  closeRect(result.rect, { ...moving, x: .4 });
  assert.equal(result.guides.filter(guide => guide.kind === 'spacing').length, 2);
  const cellObstacle = { x: .4995, y: .24, width: .02, height: .02 };
  const blocked = snapMapRect(moving, [cellObstacle], options);
  assert.ok(blocked.guides.every(guide => guide.kind !== 'spacing'));
  const groupObstacle = { x: .4995, y: .27, width: .02, height: .1 };
  const blockedGroup = snapMapRect(moving, [], { ...options, spacingGroups: [...spacingGroups, groupObstacle] });
  assert.ok(blockedGroup.guides.every(guide => guide.kind !== 'spacing'));
  const resize = snapMapRect(moving, [], { ...options, mode: 'resize' });
  assert.deepEqual(resize, { rect: moving, guides: [] });
});
