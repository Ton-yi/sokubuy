import assert from 'node:assert/strict';
import test from 'node:test';
import { planMapGroupDimensions, planMapGroupNormalization } from '../src/domain/map-group-normalization.ts';
import { mapNormalizationFromInputs } from '../src/domain/map-normalization.ts';
import type { MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { BoothCell, Rect } from '../src/domain/types.ts';

function cell(id: string, number: number, geometry: Partial<Rect> = {}): BoothCell {
  return { id, prefix: 'A', number, split: 'single', geometry: { x: .1, y: .1, width: .1, height: .1, ...geometry } };
}
function file(cells: readonly BoothCell[], ids = ['one', 'two']): MapTemplateFile {
  return { format: 'stallrun.map-template.v1', name: '测试', numbering: { format: 'hyphenated', numberWidth: 2 }, cells,
    groups: [{ id: 'g', name: '组', cellIds: ids }] };
}

test('group normalization copies exact reference dimensions without moving or renumbering members', () => {
  const original = file([cell('one', 1, { width: .1234567, height: .0987654 }),
    { ...cell('two', 2, { x: .4, width: .05, height: .04 }), split: 'double', splitDirection: 'diagonal', splitReversed: true },
    cell('outside', 3, { x: .7, width: .07 })]);
  const snapshot = structuredClone(original);
  const plan = planMapGroupNormalization(original, 'g', 'one');
  assert.equal(plan.changed, 1); assert.equal(plan.memberCount, 2); assert.equal(plan.blockedReason, '');
  assert.deepEqual(plan.file.cells[1], { ...original.cells[1], geometry: { ...original.cells[1].geometry, width: .1234567, height: .0987654 } });
  assert.equal(plan.file.cells[0], original.cells[0]); assert.equal(plan.file.cells[2], original.cells[2]);
  assert.equal(plan.file.groups, original.groups); assert.deepEqual(original, snapshot);
});

test('matching group sizes are a no-op preserving the original file', () => {
  const original = file([cell('one', 1), cell('two', 2, { x: .4 })]);
  const plan = planMapGroupNormalization(original, 'g', 'one');
  assert.equal(plan.changed, 0); assert.equal(plan.file, original); assert.equal(plan.blockedReason, '');
});

test('normalization exposes boundaries without silently shifting the member', () => {
  const original = file([cell('one', 1, { width: .2 }), cell('two', 2, { x: .9, width: .05 })]);
  const plan = planMapGroupNormalization(original, 'g', 'one');
  assert.deepEqual(plan.outOfBoundsCellIds, ['two']); assert.match(plan.blockedReason, /超出画布/u);
  assert.equal(plan.file.cells[1].geometry.x, .9); assert.equal(original.cells[1].geometry.width, .05);
});

test('normalization detects new collisions inside and outside the selected group', () => {
  const original = file([cell('one', 1, { width: .3 }), cell('two', 2, { x: .42, width: .05 }),
    cell('outside', 3, { x: .65 })]);
  const plan = planMapGroupNormalization(original, 'g', 'one');
  assert.equal(plan.overlapPairCount, 1); assert.deepEqual(plan.overlappingCellIds.sort(), ['outside', 'two']);
  assert.match(plan.blockedReason, /重叠/u);
  assert.deepEqual(planMapGroupNormalization(file([cell('one', 1, { width: .2 }), cell('two', 2, { x: .25, width: .04 })]), 'g', 'one').overlappingCellIds.sort(), ['one', 'two']);
});

test('touching edges remain valid and unrelated draft conflicts do not reject a local size change', () => {
  const original = file([cell('one', 1, { width: .15 }), cell('two', 2, { x: .25, width: .05 }),
    cell('outside-a', 4, { x: .7 }), cell('outside-b', 4, { x: .72 })]);
  const plan = planMapGroupNormalization(original, 'g', 'one');
  assert.equal(plan.overlapPairCount, 0); assert.equal(plan.blockedReason, '');
});

test('missing groups, reference cells, singleton and stale memberships are rejected', () => {
  const original = file([cell('one', 1), cell('two', 2, { x: .4 }), cell('outside', 3, { x: .7 })]);
  assert.throws(() => planMapGroupNormalization(original, 'missing', 'one'), { code: 'MISSING_GROUP' });
  assert.throws(() => planMapGroupNormalization(original, 'g', 'outside'), { code: 'MISSING_GROUP_REFERENCE' });
  assert.throws(() => planMapGroupNormalization(file(original.cells, ['one']), 'g', 'one'), { code: 'MISSING_GROUP' });
  assert.throws(() => planMapGroupNormalization(file(original.cells, ['one', 'missing']), 'g', 'one'), { code: 'MISSING_GROUP' });
});

test('explicit group dimensions can unify width alone while preserving positions, heights and outside cells', () => {
  const original = file([cell('one', 1, { width: .1, height: .08 }), cell('two', 2, { x: .4, width: .06, height: .13 }),
    cell('outside', 3, { x: .7, width: .07 })]);
  const snapshot = structuredClone(original);
  const dimensions = mapNormalizationFromInputs({ width: '１２.５', height: '', shape: '' });
  const plan = planMapGroupDimensions(original, 'g', dimensions);
  assert.equal(plan.changed, 2); assert.equal(plan.blockedReason, '');
  for (let index = 0; index < 2; index += 1) {
    assert.deepEqual(plan.file.cells[index], { ...original.cells[index], geometry: { ...original.cells[index].geometry, width: .125 } });
  }
  assert.equal(plan.file.cells[2], original.cells[2]); assert.equal(plan.file.groups, original.groups);
  assert.deepEqual(original, snapshot);
});

test('blank group dimensions leave the file unchanged and height alone does not change width', () => {
  const original = file([cell('one', 1), cell('two', 2, { x: .4, width: .05, height: .06 })]);
  const unchanged = planMapGroupDimensions(original, 'g', mapNormalizationFromInputs({ width: '', height: ' ', shape: '' }));
  assert.equal(unchanged.changed, 0); assert.equal(unchanged.file, original);
  const heightOnly = planMapGroupDimensions(original, 'g', { height: .08 });
  assert.deepEqual(heightOnly.file.cells.map(item => item.geometry.width), [.1, .05]);
  assert.deepEqual(heightOnly.file.cells.map(item => item.geometry.height), [.08, .08]);
});

test('explicit group dimensions reject invalid values and expose boundary or external collision without moving members', () => {
  const original = file([cell('one', 1), cell('two', 2, { x: .8, width: .05 }), cell('outside', 3, { x: .9 })]);
  for (const dimension of [0, -1, NaN, Infinity, 1.01]) {
    assert.throws(() => planMapGroupDimensions(original, 'g', { width: dimension }), { code: 'INVALID_NORMALIZATION' });
    assert.throws(() => planMapGroupDimensions(original, 'g', { height: dimension }), { code: 'INVALID_NORMALIZATION' });
  }
  assert.throws(() => mapNormalizationFromInputs({ width: 'bad', height: '', shape: '' }), { code: 'INVALID_NORMALIZATION' });
  const boundary = planMapGroupDimensions(original, 'g', { width: .3 });
  assert.deepEqual(boundary.outOfBoundsCellIds, ['two']); assert.match(boundary.blockedReason, /超出画布/u);
  assert.equal(boundary.file.cells[1].geometry.x, .8);
  const collision = planMapGroupDimensions(original, 'g', { width: .15 });
  assert.equal(collision.overlapPairCount, 1); assert.match(collision.blockedReason, /重叠/u);
  assert.deepEqual(collision.overlappingCellIds.sort(), ['outside', 'two']);
});
