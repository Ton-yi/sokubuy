import assert from 'node:assert/strict';
import test from 'node:test';
import { planBoothEdits, planBoothMatrix, previewBoothMatrix, type BoothMatrix } from '../src/domain/map-batch.ts';
import { MAP_TEMPLATE_FILE_FORMAT, type MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { BoothCell } from '../src/domain/types.ts';

const empty: MapTemplateFile = {
  format: MAP_TEMPLATE_FILE_FORMAT, name: '東京ビッグサイト 東１２３', numbering: { format: 'hyphenated', numberWidth: 2 }, cells: [],
};
const base: BoothMatrix = {
  x: .125, y: .25, width: .125, height: .125, rows: 2, columns: 3, gapX: .0625, gapY: .125,
  prefix: 'Ａ', startNumber: 7, shape: 'single', order: 'rows',
};
const cellId = (index: number) => `test-cell-${index}`;

test('matrix sets exact booth codes, dimensions and gaps in normalized canvas coordinates', () => {
  const plan = planBoothMatrix(empty, { ...base, shape: 'vertical-reversed' }, cellId);
  assert.deepEqual(plan.previewUnits.map(unit => unit.code), ['A-07a', 'A-07b', 'A-08a', 'A-08b', 'A-09a', 'A-09b', 'A-10a', 'A-10b', 'A-11a', 'A-11b', 'A-12a', 'A-12b']);
  assert.equal(plan.previewUnits[0].hitArea.x, .1875);
  assert.equal(plan.previewUnits[1].hitArea.x, .125);
  assert.deepEqual(plan.value.cells.at(-1)?.geometry, { x: .5, y: .5, width: .125, height: .125 });
  assert.deepEqual(empty.cells, []);
});

test('row and column serpentine orders assign contiguous numbers to the matching physical cells', () => {
  const positions = (order: BoothMatrix['order']) => planBoothMatrix(empty, { ...base, order }, cellId).previewCells
    .map(cell => [cell.number, cell.geometry.x, cell.geometry.y]);
  assert.deepEqual(positions('snake-rows'), [[7, .125, .25], [8, .3125, .25], [9, .5, .25], [10, .5, .5], [11, .3125, .5], [12, .125, .5]]);
  assert.deepEqual(positions('snake-columns'), [[7, .125, .25], [8, .125, .5], [9, .3125, .5], [10, .3125, .25], [11, .5, .25], [12, .5, .5]]);
  assert.deepEqual(positions('columns'), [[7, .125, .25], [8, .125, .5], [9, .3125, .25], [10, .3125, .5], [11, .5, .25], [12, .5, .5]]);
});

test('a batch cannot add even partial cells when its label or geometry conflicts with the template', () => {
  const existing: BoothCell = { id: 'existing', prefix: 'A', number: 7, split: 'single', geometry: { x: .75, y: 0, width: .125, height: .125 } };
  const value = { ...empty, cells: [existing] };
  assert.equal(previewBoothMatrix(value, base, cellId).previewUnits[0].code, 'A-07');
  assert.throws(() => planBoothMatrix(value, base, cellId), /摊位号重复.*A-07/);
  assert.throws(() => planBoothMatrix(value, { ...base, x: .75, y: 0, rows: 1, columns: 1, startNumber: 8 }, cellId), /不能重叠/);
  assert.throws(() => planBoothMatrix(value, { ...base, x: .75 }, cellId), /超出底图边界/);
  assert.throws(() => planBoothMatrix(value, { ...base, startNumber: Number.MAX_SAFE_INTEGER }, cellId), /末尾编号/);
  assert.throws(() => planBoothMatrix(value, { ...base, rows: 100, columns: 100 }, cellId), /每批最多生成/);
  assert.deepEqual(value.cells, [existing]);
});

test('batch edits preserve cell identity and position, and revalidate duplicates with unselected cells', () => {
  const cells = planBoothMatrix(empty, { ...base, shape: 'diagonal-reversed', order: 'snake-rows' }, cellId).value.cells;
  const value = { ...empty, numbering: { format: 'compact', numberWidth: 3 } as const, cells };
  const selected = [cellId(3), cellId(5)];
  const plan = planBoothEdits(value, selected, { prefix: 'あ', startNumber: 1, shape: 'single' });
  assert.deepEqual(plan.previewUnits.map(unit => unit.code), ['あ001', 'あ002']);
  assert.deepEqual(plan.value.cells.map(cell => cell.id), cells.map(cell => cell.id));
  assert.deepEqual(plan.value.cells.map(cell => cell.geometry), cells.map(cell => cell.geometry));
  assert.equal(plan.value.cells[3].number, 2);
  assert.equal(plan.value.cells[5].number, 1);
  assert.equal(plan.value.cells[3].splitDirection, undefined);
  assert.equal(plan.value.cells[3].splitReversed, undefined);
  assert.strictEqual(plan.value.cells[0], cells[0]);
  assert.throws(() => planBoothEdits(value, selected, { startNumber: 7 }), /摊位号重复.*A008a/);
  assert.throws(() => planBoothEdits(value, ['missing'], { prefix: 'B' }), /选取/);
  assert.equal(value.cells[5].number, 12);
});
