import assert from 'node:assert/strict';
import test from 'node:test';
import { boothLabelPoint, generateBoothUnits } from '../src/domain/booths.ts';
import { pasteMapBoothCell, rotateMapBoothCellClockwise } from '../src/domain/map-cell-transforms.ts';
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
