import assert from 'node:assert/strict';
import test from 'node:test';
import { boothLabelPoint, generateBoothUnits } from '../src/domain/booths.ts';
import { pasteMapBoothCell, pasteMapBoothCells, pasteMapBoothGroup, rotateMapBoothCellClockwise } from '../src/domain/map-cell-transforms.ts';
import { mapGroupBounds } from '../src/domain/map-groups.ts';
import type { BoothCell, Rect } from '../src/domain/types.ts';

const source: BoothCell = {
  id: 'source', prefix: 'A', number: 1, split: 'double', splitDirection: 'diagonal', splitReversed: true,
  geometry: { x: .2, y: .3, width: .12, height: .2 },
};
const canvas = { width: 1000, height: 500 };
const center = ({ x, y, width, height }: Rect) => ({ x: x + width / 2, y: y + height / 2 });
function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} ≈ ${expected}`);
}

test('pasting uses the same prefix maximum across the map and keeps the cursor as the center', () => {
  const cells = [source, { ...source, id: 'another', number: 70, prefix: ' Ａ ', geometry: { ...source.geometry, x: .8 } },
    { ...source, id: 'lowercase', number: 200, prefix: 'a' }];
  const pointer = { x: .7, y: .45 };
  const pasted = pasteMapBoothCell(cells, source, 'pasted', pointer);
  assert.deepEqual(pasted, { ...source, id: 'pasted', number: 71,
    geometry: { ...source.geometry, x: pointer.x - source.geometry.width / 2, y: pointer.y - source.geometry.height / 2 } });
  assert.equal(pasteMapBoothCell([...cells, pasted], source, 'again', pointer).number, 72);
  assert.equal(pasteMapBoothCell([], source, 'another-map', pointer).number, 1);
  assert.equal(source.number, 1);
  assert.throws(() => pasteMapBoothCell(cells, source, 'another', pointer), /新的 ID/);
  assert.throws(() => pasteMapBoothCell(cells, source, 'outside', { x: .01, y: .6 }), /超出画布/);
  assert.throws(() => pasteMapBoothCell([{ ...source, number: Number.MAX_SAFE_INTEGER }], source, 'overflow', pointer), /编号上限/);
});

test('pasting multiple cells preserves their relative layout and appends numbers by each normalized prefix', () => {
  const earlier: BoothCell = { ...source, id: 'earlier', prefix: ' Ａ ', number: 2,
    geometry: { x: .05, y: .1, width: .08, height: .1 } };
  const later: BoothCell = { ...source, id: 'later', number: 10,
    geometry: { x: .18, y: .2, width: .12, height: .2 } };
  const different: BoothCell = { ...source, id: 'different', prefix: 'B', number: 20, split: 'single', splitDirection: undefined, splitReversed: undefined,
    geometry: { x: .32, y: .1, width: .15, height: .1 } };
  const sources = [different, later, earlier];
  const cells = [{ ...source, id: 'highest-a', number: 70 }, { ...source, id: 'highest-b', prefix: 'B', number: 9 },
    { ...source, id: 'lowercase', prefix: 'a', number: 200 }];
  const original = structuredClone({ sources, cells });
  let sequence = 0;
  const pointer = { x: .6, y: .55 };
  const pasted = pasteMapBoothCells(cells, sources, () => `copy-${++sequence}`, pointer);
  assert.deepEqual(pasted.map(cell => [cell.id, cell.prefix, cell.number]), [
    ['copy-1', ' Ａ ', 71], ['copy-2', 'A', 72], ['copy-3', 'B', 10],
  ]);
  const originals = [earlier, later, different];
  for (const [index, cell] of pasted.entries()) {
    const before = originals[index];
    assert.deepEqual({ ...cell, id: before.id, number: before.number, geometry: before.geometry }, before);
    near(cell.geometry.x - pasted[0].geometry.x, before.geometry.x - earlier.geometry.x);
    near(cell.geometry.y - pasted[0].geometry.y, before.geometry.y - earlier.geometry.y);
  }
  const pastedBounds = mapGroupBounds(pasted, pasted.map(cell => cell.id))!;
  near(center(pastedBounds).x, pointer.x);
  near(center(pastedBounds).y, pointer.y);
  const again = pasteMapBoothCells([...cells, ...pasted], sources, () => `copy-${++sequence}`, pointer);
  assert.deepEqual(again.map(cell => cell.number), [73, 74, 11]);
  assert.deepEqual({ sources, cells }, original);
});

test('multiple-cell paste fails atomically for out-of-bounds geometry, overflow, or duplicate identities', () => {
  const sources = [source, { ...source, id: 'second', number: 2, geometry: { ...source.geometry, x: .4 } }];
  const cells = [{ ...source, id: 'destination', number: Number.MAX_SAFE_INTEGER - 1 }];
  const before = structuredClone({ sources, cells });
  let identities = 0;
  assert.throws(() => pasteMapBoothCells(cells, sources, () => `new-${++identities}`, { x: .6, y: .6 }), /编号上限/);
  assert.equal(identities, 0);
  assert.throws(() => pasteMapBoothCells([], sources, () => `new-${++identities}`, { x: .02, y: .5 }), /超出画布/);
  assert.equal(identities, 0);
  assert.throws(() => pasteMapBoothCells([], [source, source], () => 'new', { x: .5, y: .5 }), /重复 ID/);
  assert.throws(() => pasteMapBoothCells([], sources, () => 'new', { x: .5, y: .5 }), /新的 ID/);
  assert.throws(() => pasteMapBoothCells([], sources, () => source.id, { x: .5, y: .5 }), /新的 ID/);
  assert.throws(() => pasteMapBoothCells([], [], () => 'new', { x: .5, y: .5 }), /请先复制/);
  assert.deepEqual({ sources, cells }, before);
});

test('pasting a group keeps its name, member order, geometry, and numbers while advancing map-wide prefixes', () => {
  const otherA = { ...source, id: 'other-a', prefix: ' Ａ ', number: 7, geometry: { ...source.geometry, x: .36, y: .33 } };
  const otherB: BoothCell = { ...source, id: 'other-b', prefix: 'B', number: 28, splitDirection: 'horizontal',
    geometry: { x: .15, y: .1, width: .18, height: .08 } };
  const sources = [source, otherA, otherB];
  const sourceGroup = { id: 'source-group', name: '東１ 混合列', cellIds: [otherB.id, otherA.id, source.id] };
  const cells = [...sources, { ...source, id: 'far-prefix', prefix: 'Ｄ', number: 12 }];
  const groups = [sourceGroup];
  const before = structuredClone({ cells, groups, sources, sourceGroup });
  const pointer = { x: .62, y: .58 };
  let sequence = 0;
  const makeId = () => `new-${++sequence}`;
  const result = pasteMapBoothGroup(cells, groups, sources, sourceGroup, makeId, pointer);
  assert.deepEqual(result.group, { id: 'new-4', name: sourceGroup.name, cellIds: ['new-1', 'new-2', 'new-3'] });
  assert.deepEqual(result.copiedCells.map(cell => [cell.id, cell.prefix, cell.number, cell.splitDirection, cell.splitReversed]), [
    ['new-1', 'F', 28, 'horizontal', true], ['new-2', 'E', 7, 'diagonal', true], ['new-3', 'E', 1, 'diagonal', true],
  ]);
  const originals = [otherB, otherA, source];
  for (const [index, cell] of result.copiedCells.entries()) {
    near(cell.geometry.width, originals[index].geometry.width);
    near(cell.geometry.height, originals[index].geometry.height);
    near(cell.geometry.x - result.copiedCells[0].geometry.x, originals[index].geometry.x - otherB.geometry.x);
    near(cell.geometry.y - result.copiedCells[0].geometry.y, originals[index].geometry.y - otherB.geometry.y);
  }
  const bounds = mapGroupBounds(result.copiedCells, result.group.cellIds)!;
  near(center(bounds).x, pointer.x); near(center(bounds).y, pointer.y);
  const next = pasteMapBoothGroup([...cells, ...result.copiedCells], [...groups, result.group], sources, sourceGroup, makeId, pointer);
  assert.deepEqual(next.copiedCells.map(cell => [cell.prefix, cell.number]), [['H', 28], ['G', 7], ['G', 1]]);
  assert.deepEqual({ cells, groups, sources, sourceGroup }, before);
});

test('group paste rejects missing members, off-artboard placement, and an ID collision with a group', () => {
  const second = { ...source, id: 'second', geometry: { ...source.geometry, x: .4 } };
  const sources = [source, second];
  const sourceGroup = { id: 'source-group', name: '双排', cellIds: [source.id, second.id] };
  const existing = { id: 'existing-group', name: '另一组', cellIds: ['first-other', 'second-other'] };
  let sequence = 0;
  assert.throws(() => pasteMapBoothGroup([], [], [source], sourceGroup, () => `new-${++sequence}`, { x: .5, y: .5 }), /成员不一致/);
  assert.throws(() => pasteMapBoothGroup([], [], sources, sourceGroup, () => `new-${++sequence}`, { x: .02, y: .5 }), /超出画布/);
  assert.equal(sequence, 0);
  const ids = ['new-1', 'new-2', existing.id];
  assert.throws(() => pasteMapBoothGroup([], [existing], sources, sourceGroup, () => ids[sequence++], { x: .5, y: .5 }), /新的 ID/);
});

test('clockwise rotation swaps rendered width and height and preserves the physical split labels', () => {
  const rule = { format: 'hyphenated', numberWidth: 2 } as const;
  const directions = ['vertical', 'horizontal', 'diagonal', 'anti-diagonal'] as const;
  for (const splitDirection of directions) {
    for (const splitReversed of [false, true]) {
      const original = { ...source, splitDirection, splitReversed };
      const rotated = rotateMapBoothCellClockwise(original, canvas);
      const point = center(original.geometry), after = center(rotated.geometry);
      assert.equal(rotated.id, original.id);
      assert.equal(rotated.number, original.number);
      near(after.x, point.x); near(after.y, point.y);
      near(rotated.geometry.width * canvas.width, original.geometry.height * canvas.height);
      near(rotated.geometry.height * canvas.height, original.geometry.width * canvas.width);
      const originalLabels = generateBoothUnits([original], rule).map(unit => boothLabelPoint(unit.hitArea));
      const rotatedLabels = generateBoothUnits([rotated], rule).map(unit => boothLabelPoint(unit.hitArea));
      for (const [index, label] of originalLabels.entries()) {
        near(rotatedLabels[index].x, point.x - (label.y - point.y) * canvas.height / canvas.width);
        near(rotatedLabels[index].y, point.y + (label.x - point.x) * canvas.width / canvas.height);
      }
    }
  }
});

test('rotating a single cell keeps its identity and refuses a rotation outside the artboard', () => {
  const single: BoothCell = { id: 'single', prefix: 'C', number: 3, split: 'single', geometry: source.geometry };
  const rotated = rotateMapBoothCellClockwise(single, canvas);
  assert.deepEqual({ ...rotated, geometry: single.geometry }, single);
  let turned = rotated;
  for (let index = 0; index < 3; index++) turned = rotateMapBoothCellClockwise(turned, canvas);
  for (const key of ['x', 'y', 'width', 'height'] as const) near(turned.geometry[key], single.geometry[key]);
  assert.throws(() => rotateMapBoothCellClockwise({ ...single, geometry: { ...single.geometry, y: 0 } }, canvas), /超出画布/);
});
