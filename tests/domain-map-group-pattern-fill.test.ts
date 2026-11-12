import assert from 'node:assert/strict';
import test from 'node:test';
import { generateBoothUnits } from '../src/domain/booths.ts';
import { analyzeMapGroupPattern, planMapGroupPatternFill } from '../src/domain/map-group-pattern-fill.ts';
import { mapGroupBounds } from '../src/domain/map-groups.ts';
import type { MapTemplateGroup } from '../src/domain/map-template-file.ts';
import type { BoothCell } from '../src/domain/types.ts';

function group(prefix: string, x: number, y: number, numbers: readonly [number, number], width = .08): { group: MapTemplateGroup; cells: BoothCell[] } {
  const cells: BoothCell[] = [
    { id: `${prefix}-first`, prefix, number: numbers[0], split: 'double', splitDirection: 'diagonal', splitReversed: true,
      geometry: { x, y, width, height: .04 } },
    { id: `${prefix}-second`, prefix, number: numbers[1], split: 'single', geometry: { x: x + .015, y: y + .065, width: .05, height: .04 } },
  ];
  return { group: { id: `group-${prefix}`, name: `展厅列 ${prefix}`, cellIds: [cells[1].id, cells[0].id] }, cells };
}

const row = [group('A', .1, .2, [7, 21]), group('B', .25, .2, [19, 4]), group('C', .4, .2, [90, 3])];
const cells = row.flatMap(entry => entry.cells);
const groups = row.map(entry => entry.group);
const selected = [groups[2].id, groups[0].id, groups[1].id];
const makeId = (index: number) => `new-${index}`;
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

function fill(options: Partial<Parameters<typeof planMapGroupPatternFill>[0]> = {}) {
  return planMapGroupPatternFill({ cells, groups, selectedGroupIds: selected, delta: { x: .3, y: 0 }, makeId, ...options });
}

test('group fill accepts three actual groups with unrelated labels and clones the drag-facing group', () => {
  const original = structuredClone({ cells, groups });
  const analysis = analyzeMapGroupPattern(cells, groups, selected);
  assert.equal(analysis.pattern?.axis, 'horizontal');
  assert.deepEqual(analysis.pattern?.layouts.map(layout => layout.group.id), groups.map(group => group.id));
  const result = fill();
  assert.deepEqual(result.groups, [
    { id: 'new-2', name: groups[2].name, cellIds: ['new-0', 'new-1'] },
    { id: 'new-5', name: groups[2].name, cellIds: ['new-3', 'new-4'] },
  ]);
  assert.deepEqual(result.cells.map(cell => [cell.prefix, cell.number, cell.splitDirection, cell.splitReversed]), [
    ['D', 3, undefined, undefined], ['D', 90, 'diagonal', true], ['E', 3, undefined, undefined], ['E', 90, 'diagonal', true],
  ]);
  near(mapGroupBounds(result.cells, result.groups[0].cellIds)!.x, .55);
  near(mapGroupBounds(result.cells, result.groups[1].cellIds)!.x, .7);
  near(result.cells[0].geometry.x - result.cells[1].geometry.x, .015);
  near(result.cells[0].geometry.y - result.cells[1].geometry.y, .065);
  assert.equal(generateBoothUnits([...cells, ...result.cells], { format: 'hyphenated', numberWidth: 2 }).length, 15);
  assert.deepEqual({ cells, groups }, original);
});

test('vertical fill tolerates small alignment differences, copies the nearest edge and stops at the map boundary', () => {
  const column = [group('B', .2003, .25, [18, 1]), group('C', .1999, .4, [9, 41]), group('D', .2, .55, [7, 2])];
  const columnCells = column.flatMap(entry => entry.cells), columnGroups = column.map(entry => entry.group);
  const options = { cells: columnCells, groups: columnGroups, selectedGroupIds: columnGroups.map(group => group.id) };
  const upward = fill({ ...options, delta: { x: .5, y: -.4 } });
  assert.deepEqual(upward.groups.map(group => group.name), [columnGroups[0].name]);
  assert.deepEqual(upward.cells.map(cell => [cell.prefix, cell.number]), [['A', 1], ['A', 18]]);
  const bounds = mapGroupBounds(upward.cells, upward.groups[0].cellIds)!;
  near(bounds.y, .1); near(bounds.x, (.2003 + .1999 + .2) / 3);
  const downward = fill({ ...options, delta: { x: 0, y: .45 } });
  assert.equal(downward.groups.length, 2);
  assert.deepEqual(downward.cells.map(cell => cell.prefix), ['E', 'E', 'F', 'F']);
  assert.ok(downward.groups.every(group => group.name === columnGroups[2].name));
  near(mapGroupBounds(downward.cells, downward.groups[1].cellIds)!.y, .85);
  assert.deepEqual(fill({ ...options, delta: { x: 1, y: 0 } }), { cells: [], groups: [] });
});

test('group fill tolerates wider manual placement errors and extends with the midpoint of edge gaps', () => {
  const noisyRow = [group('B', .18, .2, [1, 2]), group('C', .3284, .2012, [1, 2]),
    group('D', .4768, .1998, [1, 2]), group('E', .6286, .2001, [1, 2], .0805)];
  const rowCells = noisyRow.flatMap(entry => entry.cells), rowGroups = noisyRow.map(entry => entry.group);
  const ids = rowGroups.map(group => group.id);
  const pattern = analyzeMapGroupPattern(rowCells, rowGroups, ids).pattern;
  assert.ok(pattern);
  near(pattern.gap, .0701);

  for (const [drag, expected] of [[.16, .7792], [-.16, .0299]]) {
    const result = fill({ cells: rowCells, groups: rowGroups, selectedGroupIds: ids, delta: { x: drag, y: 0 } });
    assert.equal(result.groups.length, 1);
    near(mapGroupBounds(result.cells, result.groups[0].cellIds)!.x, expected);
  }

  const outlier = rowCells.map(cell => cell.prefix === 'E' ? { ...cell, geometry: { ...cell.geometry, x: cell.geometry.x + .001 } } : cell);
  assert.equal(analyzeMapGroupPattern(outlier, rowGroups, ids).issue, 'spacing');
});

test('group fill stops at unrelated booth cells and at another group’s bounds even in its internal gap', () => {
  const loose: BoothCell = { id: 'loose', prefix: 'H', number: 1, split: 'single', geometry: { x: .55, y: .2, width: .02, height: .02 } };
  assert.deepEqual(fill({ cells: [...cells, loose] }), { cells: [], groups: [] });
  const boundary = [
    { ...loose, id: 'gap-left', geometry: { ...loose.geometry, x: .67 } },
    { ...loose, id: 'gap-right', number: 2, geometry: { ...loose.geometry, x: .79 } },
  ];
  const unrelated = { id: 'unrelated', name: '中间留空', cellIds: boundary.map(cell => cell.id) };
  const result = fill({ cells: [...cells, ...boundary], groups: [...groups, unrelated], delta: { x: .6, y: 0 } });
  assert.equal(result.groups.length, 1);
  assert.deepEqual(result.cells.map(cell => cell.prefix), ['D', 'D']);
  near(mapGroupBounds(result.cells, result.groups[0].cellIds)!.x, .55);
});

test('group fill follows the selected Latin and kana prefixes rather than unrelated higher prefixes', () => {
  const unrelated = { ...cells[0], id: 'unrelated', prefix: 'ク', geometry: { ...cells[0].geometry, y: .75 } };
  const cases = [
    { from: ['A', 'B', 'C'], expected: ['D', 'E'] },
    { from: ['あ', 'い', 'う'], expected: ['え', 'お'] },
    { from: ['X', 'Y', 'Z'], expected: ['a', 'b'] },
    { from: ['AA', 'AB', 'AC'], expected: ['AD', 'AE'] },
    { from: ['G', 'F', 'E'], expected: ['D', 'C'] },
  ];
  for (const { from, expected } of cases) {
    const input = from.map((prefix, index) => group(prefix, .1 + index * .15, .2, [1, 2]));
    const result = fill({ cells: [...input.flatMap(entry => entry.cells), unrelated], groups: input.map(entry => entry.group),
      selectedGroupIds: [input[2].group.id, input[0].group.id, input[1].group.id] });
    assert.deepEqual(result.cells.map(cell => cell.prefix), expected.flatMap(prefix => [prefix, prefix]));
  }
});

test('group fill rejects mixed, repeated or discontinuous spatial prefixes after normalization', () => {
  for (const replacements of [['A', 'A', 'C'], ['A', 'B', 'D'], ['A', 'C', 'B']]) {
    const changed = cells.map(cell => ({ ...cell, prefix: replacements['ABC'.indexOf(cell.prefix)] }));
    assert.equal(analyzeMapGroupPattern(changed, groups, selected).issue, 'prefix');
    assert.deepEqual(fill({ cells: changed }), { cells: [], groups: [] });
  }
  const mixed = cells.map((cell, index) => index === 0 ? { ...cell, prefix: 'Z' } : cell);
  assert.equal(analyzeMapGroupPattern(mixed, groups, selected).issue, 'prefix');
  const normalized = cells.map((cell, index) => index === 0 ? { ...cell, prefix: ' Ａ ' } : cell);
  assert.deepEqual(analyzeMapGroupPattern(normalized, groups, selected).pattern?.prefixes, ['A', 'B', 'C']);
});

test('group fill stops at the first occupied prefix or at the start of the prefix sequence', () => {
  const occupied = { ...cells[0], id: 'existing-prefix', prefix: ' Ｅ ', number: 50, geometry: { ...cells[0].geometry, y: .75 } };
  const partial = fill({ cells: [...cells, occupied] });
  assert.deepEqual(partial.cells.map(cell => cell.prefix), ['D', 'D']);
  assert.deepEqual(partial.stop, { reason: 'prefix-in-use', prefix: 'E' });
  assert.deepEqual(fill({ cells: [...cells, { ...occupied, prefix: 'D' }] }),
    { cells: [], groups: [], stop: { reason: 'prefix-in-use', prefix: 'D' } });
  const shifted = cells.map(cell => ({ ...cell, geometry: { ...cell.geometry, x: cell.geometry.x + .15 } }));
  assert.deepEqual(fill({ cells: shifted, delta: { x: -.15, y: 0 } }),
    { cells: [], groups: [], stop: { reason: 'prefix-boundary' } });
});

test('partial or irregular group selections and ID collisions cannot generate invalid groups', () => {
  assert.equal(analyzeMapGroupPattern(cells, groups, selected.slice(0, 2)).issue, 'too-few');
  assert.equal(analyzeMapGroupPattern(cells, groups, [...selected.slice(0, 2), 'missing']).issue, 'identity');
  assert.equal(analyzeMapGroupPattern(cells.slice(0, -1), groups, selected).issue, 'identity');
  assert.equal(analyzeMapGroupPattern(cells.map(cell => cell.prefix === 'B' ? { ...cell, geometry: { ...cell.geometry, x: cell.geometry.x + .02 } } : cell), groups, selected).issue, 'spacing');
  assert.deepEqual(fill({ delta: { x: .1, y: 0 } }), { cells: [], groups: [] });
  assert.deepEqual(fill({ max: Infinity }), { cells: [], groups: [] });
  assert.equal(fill({ max: 1 }).groups.length, 1);
  const collision = fill({ makeId: index => index === 5 ? groups[0].id : makeId(index) });
  assert.deepEqual(collision.groups.map(group => group.id), ['new-2']);
  assert.deepEqual(collision.cells.map(cell => cell.id), ['new-0', 'new-1']);
});
