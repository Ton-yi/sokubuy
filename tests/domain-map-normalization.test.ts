import assert from 'node:assert/strict';
import test from 'node:test';
import { mapNormalizationFromInputs, planMapNormalization } from '../src/domain/map-normalization.ts';
import type { CellShape } from '../src/domain/map-batch.ts';
import type { MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { BoothCell, Rect } from '../src/domain/types.ts';

function cell(id: string, number: number, geometry: Partial<Rect> = {}): BoothCell {
  return { id, prefix: 'A', number, split: 'single', geometry: { x: .1, y: .1, width: .1, height: .1, ...geometry } };
}
function file(cells: readonly BoothCell[]): MapTemplateFile {
  return { format: 'stallrun.map-template.v1', name: '東１２３', numbering: { format: 'hyphenated', numberWidth: 2 }, cells };
}

test('blank normalization inputs leave every property unset', () => {
  assert.deepEqual(mapNormalizationFromInputs({ width: '', height: '  ', shape: '' }), {
    width: undefined, height: undefined, shape: undefined,
  });
});

test('entered percentages enable only their own axes and accept familiar decimal input', () => {
  assert.deepEqual(mapNormalizationFromInputs({ width: '１２．５', height: '.5', shape: 'diagonal-reversed' }), {
    width: .125, height: .005, shape: 'diagonal-reversed',
  });
  assert.deepEqual(mapNormalizationFromInputs({ width: '', height: '2,5', shape: '' }), {
    width: undefined, height: .025, shape: undefined,
  });
});

test('clearing an entered width cancels its normalization without cancelling other choices', () => {
  const source = file([cell('one', 1, { width: .1234567, height: .2 })]);
  const changes = mapNormalizationFromInputs({ width: '', height: '30', shape: '' });
  const plan = planMapNormalization(source, changes);
  assert.equal(plan.file.cells[0].geometry.width, .1234567);
  assert.equal(plan.file.cells[0].geometry.height, .3);
});

test('nonempty invalid dimensions are rejected rather than silently treated as inactive', () => {
  for (const value of ['0', '-1', '101', 'NaN', 'Infinity', 'abc', '1e', '0x10', '1 0', '1,2,3']) {
    assert.throws(() => mapNormalizationFromInputs({ width: value, height: '', shape: '' }), { code: 'INVALID_NORMALIZATION' });
    assert.throws(() => mapNormalizationFromInputs({ width: '', height: value, shape: '' }), { code: 'INVALID_NORMALIZATION' });
  }
  assert.throws(() => mapNormalizationFromInputs({ width: '', height: '', shape: 'missing' as CellShape }), { code: 'INVALID_NORMALIZATION' });
});

test('width-only normalization clamps x but preserves untouched y and height exactly', () => {
  const original = file([cell('edge', 1, { x: .85, y: .23456789, height: .18765432 })]);
  const snapshot = structuredClone(original);
  const plan = planMapNormalization(original, { width: .3 });
  assert.deepEqual(plan.file.cells[0].geometry, { x: .7, y: .23456789, width: .3, height: .18765432 });
  assert.equal(plan.changed, 1); assert.equal(plan.adjusted, 1); assert.equal(plan.saveBlockReason, '');
  assert.deepEqual(original, snapshot);
});

test('height-only normalization clamps y while leaving x and width unchanged', () => {
  const original = file([cell('edge', 1, { x: .3333333, y: .9, width: .1234567, height: .05 })]);
  const plan = planMapNormalization(original, { height: .25 });
  assert.deepEqual(plan.file.cells[0].geometry, { x: .3333333, y: .75, width: .1234567, height: .25 });
  assert.equal(plan.changed, 1); assert.equal(plan.adjusted, 1);
});

test('shape-only normalization removes stale split metadata without moving or resizing cells', () => {
  const source: BoothCell = { ...cell('double', 1), split: 'double', splitDirection: 'diagonal', splitReversed: true };
  const original = file([source]);
  const plan = planMapNormalization(original, { shape: 'single' });
  assert.deepEqual(plan.file.cells[0], { id: source.id, prefix: source.prefix, number: source.number, split: 'single', geometry: source.geometry });
  assert.equal(plan.changed, 1); assert.equal(plan.adjusted, 0);
  assert.equal(plan.file.cells[0].splitDirection, undefined);
  assert.equal(plan.file.cells[0].splitReversed, undefined);
});

test('disabled fields are a no-op and preserve cell identity and group metadata', () => {
  const original = { ...file([cell('one', 1), cell('two', 2, { x: .3 })]), groups: [{ id: 'g', name: '组', cellIds: ['one', 'two'] }] };
  const plan = planMapNormalization(original, {});
  assert.equal(plan.changed, 0); assert.equal(plan.adjusted, 0);
  assert.equal(plan.file.cells[0], original.cells[0]);
  assert.equal(plan.file.cells[1], original.cells[1]);
  assert.equal(plan.file.groups, original.groups);
  assert.equal(plan.saveBlockReason, '');
});

test('normalization previews every overlapping pair before a draft-only apply', () => {
  const original = file([cell('one', 1), cell('two', 2, { x: .25 }), cell('three', 3, { x: .5 })]);
  const plan = planMapNormalization(original, { width: .3 });
  assert.equal(plan.overlapPairCount, 2);
  assert.deepEqual(plan.overlappingCellIds.sort(), ['one', 'three', 'two']);
  assert.deepEqual(plan.duplicateCodes, []);
  assert.match(plan.saveBlockReason, /重叠/u);
  assert.equal(plan.changed, 3);
});

test('touching edges are not reported as overlap despite floating-point subtraction', () => {
  const plan = planMapNormalization(file([cell('one', 1), cell('two', 2, { x: .25 })]), { width: .15 });
  assert.equal(plan.overlapPairCount, 0);
  assert.deepEqual(plan.overlappingCellIds, []);
  assert.equal(plan.saveBlockReason, '');
});

test('changing split types reveals generated-number collisions independently of geometry', () => {
  const first = cell('single', 1);
  const second: BoothCell = { ...cell('double', 1, { x: .4 }), split: 'double', splitDirection: 'vertical' };
  const plan = planMapNormalization(file([first, second]), { shape: 'single' });
  assert.deepEqual(plan.duplicateCodes, ['A-01']);
  assert.equal(plan.overlapPairCount, 0);
  assert.match(plan.saveBlockReason, /重复/u);
  assert.equal(plan.changed, 1);
});

test('an already conflicting draft remains previewable and cannot be mistaken for a savable result', () => {
  const original = file([cell('first', 1), cell('second', 1, { x: .4 })]);
  const plan = planMapNormalization(original, { height: .2 });
  assert.deepEqual(plan.duplicateCodes, ['A-01']);
  assert.equal(plan.changed, 2);
  assert.notEqual(plan.saveBlockReason, '');
  assert.deepEqual(original.cells.map(value => value.geometry.height), [.1, .1]);
});

test('invalid enabled geometry or split values fail before creating a plan', () => {
  for (const dimension of [0, -.1, 1.01, Infinity, NaN]) {
    assert.throws(() => planMapNormalization(file([cell('one', 1)]), { width: dimension }), { code: 'INVALID_NORMALIZATION' });
    assert.throws(() => planMapNormalization(file([cell('one', 1)]), { height: dimension }), { code: 'INVALID_NORMALIZATION' });
  }
  assert.throws(() => planMapNormalization(file([cell('one', 1)]), { shape: 'invalid' as CellShape }), { code: 'INVALID_NORMALIZATION' });
});
