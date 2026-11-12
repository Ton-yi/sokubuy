import assert from 'node:assert/strict';
import test from 'node:test';
import { generateBoothUnits } from '../src/domain/booths.ts';
import { duplicateMapBoothCodes, duplicateMapGroup, mapGroupBounds, mergeMapPrefixes, pruneMapGroups, removeMapGroupMembers,
  scaleMapCells, translateMapCells, type MapBoothGroup } from '../src/domain/map-groups.ts';
import type { BoothCell, Rect } from '../src/domain/types.ts';

function cell(id: string, prefix: string, number: number, geometry: Partial<Rect> = {}): BoothCell {
  return { id, prefix, number, split: 'single', geometry: { x: .1, y: .1, width: .1, height: .1, ...geometry } };
}
const numbering = { format: 'hyphenated', numberWidth: 2 } as const;
function near(actual: number, expected: number) { assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`); }

test('detaching members preserves booth cells and other groups, dissolving only a group with fewer than two remaining members', () => {
  const cells = [cell('a', 'A', 1), cell('b', 'A', 2), cell('c', 'A', 3), cell('d', 'B', 1), cell('e', 'B', 2)];
  const groups = [{ id: 'g', name: 'A', cellIds: ['a', 'b', 'c'] }, { id: 'other', name: 'B', cellIds: ['d', 'e'] }];
  const snapshot = structuredClone({ cells, groups });
  const detached = removeMapGroupMembers(groups, cells, 'g', ['a', 'd', 'missing']);
  assert.deepEqual(detached, [{ ...groups[0], cellIds: ['b', 'c'] }, groups[1]]);
  assert.deepEqual(removeMapGroupMembers(detached, cells, 'g', ['b']), [groups[1]]);
  assert.deepEqual(removeMapGroupMembers(groups, cells, 'missing', ['d']), groups);
  assert.deepEqual({ cells, groups }, snapshot);
});

test('group pruning drops stale members and singleton groups without reserving their remaining cells', () => {
  const cells = [cell('a', 'A', 1), cell('b', 'A', 2), cell('c', 'B', 1), cell('d', 'B', 2)];
  const groups: MapBoothGroup[] = [
    { id: 'singleton', name: 'singleton', cellIds: ['a', 'a', 'missing'] },
    { id: 'first', name: 'first', cellIds: ['a', 'b', 'b', 'missing'] },
    { id: 'overlap', name: 'overlap', cellIds: ['b', 'c'] },
    { id: 'second', name: 'second', cellIds: ['c', 'd'] },
    { id: 'second', name: 'duplicate ID', cellIds: ['c', 'd'] },
  ];
  assert.deepEqual(pruneMapGroups(groups, cells), [
    { id: 'first', name: 'first', cellIds: ['a', 'b'] }, { id: 'second', name: 'second', cellIds: ['c', 'd'] },
  ]);
  assert.deepEqual(groups[0].cellIds, ['a', 'a', 'missing']);
});

test('group bounds include members once and return null for an empty selection', () => {
  const cells = [cell('a', 'A', 1), cell('b', 'A', 2, { x: .35, y: .4, width: .2, height: .15 })];
  const bounds = mapGroupBounds(cells, ['b', 'a', 'a', 'missing'])!;
  near(bounds.x, .1); near(bounds.y, .1); near(bounds.width, .45); near(bounds.height, .45);
  assert.equal(mapGroupBounds(cells, ['missing']), null);
});

test('whole-group translation clamps at map edges and preserves relative geometry', () => {
  const cells = [cell('a', 'A', 1), cell('b', 'A', 2, { x: .4, y: .3 }), cell('other', 'B', 1, { x: .8, y: .8 })];
  const snapshot = structuredClone(cells);
  const moved = translateMapCells(cells, ['a', 'b'], 3, -3);
  near(moved[0].geometry.x, .6); near(moved[0].geometry.y, 0);
  near(moved[1].geometry.x, .9); near(moved[1].geometry.y, .2);
  near(moved[1].geometry.x - moved[0].geometry.x, .3);
  assert.equal(moved[2], cells[2]);
  assert.deepEqual(cells, snapshot);
  assert.equal(translateMapCells(cells, [], 1, 1), cells);
  assert.throws(() => translateMapCells(cells, ['a'], NaN, 0), { code: 'INVALID_GEOMETRY' });
});

test('scaling a group retains member proportions and clamps requested bounds', () => {
  const cells = [cell('a', 'A', 1), cell('b', 'A', 2, { x: .4, y: .3 }), cell('other', 'B', 1, { x: .8 })];
  const scaled = scaleMapCells(cells, ['a', 'b'], { x: .8, y: -.4, width: .8, height: .6 });
  const bounds = mapGroupBounds(scaled, ['a', 'b'])!;
  near(bounds.x, .2); near(bounds.y, 0); near(bounds.width, .8); near(bounds.height, .6);
  near(scaled[0].geometry.width, .2); near(scaled[0].geometry.height, .2);
  near(scaled[1].geometry.x - scaled[0].geometry.x, .6);
  near(scaled[1].geometry.y - scaled[0].geometry.y, .4);
  assert.equal(scaled[2], cells[2]);
  const full = scaleMapCells(cells, ['a', 'b'], { x: 10, y: 10, width: 3, height: 4 });
  const fullBounds = mapGroupBounds(full, ['a', 'b'])!;
  near(fullBounds.x, 0); near(fullBounds.y, 0); near(fullBounds.width, 1); near(fullBounds.height, 1);
  assert.throws(() => scaleMapCells(cells, ['a'], { x: 0, y: 0, width: 0, height: 1 }), { code: 'INVALID_GEOMETRY' });
});

test('prefix merge appends after global target maximum and leaves target members intact', () => {
  const cells = [cell('a', 'A', 4), cell('lower', 'a', 3), cell('target', 'Ｂ', 2), cell('remote', 'B', 41), cell('b', 'A', 1)];
  const merged = mergeMapPrefixes(cells, ['a', 'lower', 'target', 'b'], ' B ');
  assert.deepEqual(merged.map(({ id, prefix, number }) => ({ id, prefix, number })), [
    { id: 'a', prefix: 'B', number: 43 }, { id: 'lower', prefix: 'B', number: 44 },
    { id: 'target', prefix: 'Ｂ', number: 2 }, { id: 'remote', prefix: 'B', number: 41 },
    { id: 'b', prefix: 'B', number: 42 },
  ]);
  assert.equal(merged[2], cells[2]); assert.equal(merged[3], cells[3]);
  assert.equal(cells[0].prefix, 'A');
  assert.throws(() => mergeMapPrefixes(cells, ['a'], 'A-'), { code: 'INVALID_PREFIX' });
  assert.throws(() => mergeMapPrefixes([cell('max', 'B', Number.MAX_SAFE_INTEGER), cell('source', 'A', 1)], ['source'], 'B'), { code: 'INVALID_INTEGER' });
});

test('an unused target preserves numbers while an existing case-distinct target appends', () => {
  const cells = [cell('upper', 'A', 8), cell('lower', 'a', 50)];
  assert.deepEqual(mergeMapPrefixes(cells, ['upper'], 'C').map(cell => [cell.prefix, cell.number]), [['C', 8], ['a', 50]]);
  assert.deepEqual(mergeMapPrefixes(cells, ['upper'], 'a').map(cell => [cell.prefix, cell.number]), [['a', 51], ['a', 50]]);
});

test('renaming a uniform group to an unused prefix preserves exact original digits and geometry', () => {
  const cells = [cell('first', 'A', 2), cell('second', 'Ａ ', 3, { x: .3 }), cell('other', 'C', 99)];
  const before = structuredClone(cells);
  const renamed = mergeMapPrefixes(cells, ['first', 'second'], ' B ');
  assert.deepEqual(renamed.map(value => [value.prefix, value.number]), [['B', 2], ['B', 3], ['C', 99]]);
  assert.equal(renamed[0].geometry, cells[0].geometry);
  assert.equal(renamed[1].geometry, cells[1].geometry);
  assert.equal(renamed[2], cells[2]);
  assert.deepEqual(cells, before);
  assert.equal(mergeMapPrefixes([cell('max', 'A', Number.MAX_SAFE_INTEGER)], ['max'], 'B')[0].number, Number.MAX_SAFE_INTEGER);
});

test('an unused mixed target renumbers all source prefixes from one regardless of distinct original numbers', () => {
  const distinct = [cell('lower', 'a', 50), cell('upper', 'A', 2)];
  assert.deepEqual(mergeMapPrefixes(distinct, ['lower', 'upper'], 'B').map(value => [value.prefix, value.number]), [['B', 2], ['B', 1]]);
  const mixed = [cell('first', 'A', 2), cell('second', 'C', 3)];
  assert.deepEqual(mergeMapPrefixes(mixed, ['first', 'second'], 'B').map(value => [value.prefix, value.number]), [['B', 1], ['B', 2]]);
  const colliding = [cell('lower', 'a', 2), cell('upper', 'A', 2), cell('remote', 'C', 8)];
  assert.deepEqual(mergeMapPrefixes(colliding, ['lower', 'upper'], 'B').map(value => [value.prefix, value.number]), [['B', 2], ['B', 1], ['C', 8]]);
});

test('duplicate label report includes both double-cell halves and normalized prefix aliases', () => {
  const double = { ...cell('first', 'Ａ', 1), split: 'double', splitDirection: 'vertical' } as const;
  const duplicate = { ...cell('second', ' A ', 1, { x: .3 }), split: 'double', splitDirection: 'horizontal' } as const;
  const lower = cell('lower', 'a', 1, { x: .5 });
  assert.deepEqual(duplicateMapBoothCodes([double, duplicate, lower], numbering), [
    { code: 'A-01a', cellIds: ['first', 'second'] }, { code: 'A-01b', cellIds: ['first', 'second'] },
  ]);
  assert.deepEqual(duplicateMapBoothCodes([cell('a', 'A', 1), cell('b', 'B', 1)], numbering), []);
});

test('duplicating a mixed-prefix group assigns distinct next free prefixes without changing numbers', () => {
  const cells = [cell('upper', 'A', 1), cell('lower', 'a', 10, { x: .25 }), cell('occupied', 'B', 1, { x: .7, y: .8 })];
  const groups = [{ id: 'original', name: '双排', cellIds: ['upper', 'lower'] }];
  let index = 0;
  const snapshot = structuredClone({ cells, groups });
  const result = duplicateMapGroup(cells, groups, 'original', () => `copy-${++index}`);
  assert.deepEqual(result.prefixMap, { A: 'C', a: 'b' });
  assert.deepEqual(result.copiedCells.map(cell => [cell.id, cell.prefix, cell.number]), [['copy-1', 'C', 1], ['copy-2', 'b', 10]]);
  assert.deepEqual(result.group, { id: 'copy-3', name: '双排（副本）', cellIds: ['copy-1', 'copy-2'] });
  assert.equal(result.groups.length, 2); assert.equal(result.cells.length, 5);
  near(result.copiedCells[1].geometry.x - result.copiedCells[0].geometry.x, .15);
  assert.equal(generateBoothUnits(result.cells, numbering).length, 5);
  assert.deepEqual({ cells, groups }, snapshot);
});

test('group copy skips normalized used prefixes, handles invalid IDs, and reports no available space', () => {
  const cells = [cell('one', 'A', 3, { x: 0 }), cell('two', 'A', 4, { x: .1 }), cell('used', 'ａ', 1, { x: .8, y: .8 })];
  const groups = [{ id: 'g', name: '摊位', cellIds: ['one', 'two'] }];
  let next = 0;
  assert.equal(duplicateMapGroup(cells, groups, 'g', () => `n${++next}`).copiedCells[0].prefix, 'B');
  assert.throws(() => duplicateMapGroup(cells, groups, 'g', () => 'one'), { code: 'DUPLICATE_CELL' });
  assert.throws(() => duplicateMapGroup(cells, groups, 'missing', () => 'new'), { code: 'MISSING_GROUP' });
  const full = [cell('left', 'A', 1, { x: 0, y: 0, width: .5, height: 1 }), cell('right', 'A', 2, { x: .5, y: 0, width: .5, height: 1 })];
  assert.throws(() => duplicateMapGroup(full, [{ id: 'full', name: 'Full', cellIds: ['left', 'right'] }], 'full', () => 'new'), { code: 'NO_GROUP_SPACE' });
});
