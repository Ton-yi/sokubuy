import assert from 'node:assert/strict';
import test from 'node:test';
import { planMapPatternFill } from '../src/domain/map-pattern-fill.ts';
import { generateBoothUnits } from '../src/domain/booths.ts';
import type { BoothCell } from '../src/domain/types.ts';

function cell(number: number, x: number, y = .2, prefix = 'A'): BoothCell {
  return { id: `${prefix}-${number}`, prefix, number, split: 'single', geometry: { x, y, width: .08, height: .08 } };
}
const row = [cell(3, .3), cell(4, .4), cell(5, .5)];
const makeId = (index: number) => `new-${index}`;
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9);

function fill(cells: readonly BoothCell[], delta = { x: .2, y: 0 }, selectedIds = row.map(cell => cell.id), max?: number) {
  return planMapPatternFill({ cells, selectedIds, delta, makeId, max });
}

test('fill follows the selected sequence rather than a remote global maximum', () => {
  const values = [...row, cell(20, .8, .8)];
  const before = structuredClone(values);
  const result = fill(values);
  assert.deepEqual(result.map(cell => cell.number), [6, 7]);
  close(result[0].geometry.x, .6);
  close(result[1].geometry.x, .7);
  assert.deepEqual(values, before);
  assert.equal(generateBoothUnits([...values, ...result], { format: 'hyphenated', numberWidth: 2 }).length, 6);
});

test('reverse drag changes placement direction while selection order still appends numbers', () => {
  const result = fill(row, { x: -.3, y: 0 }, [row[2].id, row[0].id, row[1].id]);
  assert.deepEqual(result.map(cell => cell.number), [6, 7, 8]);
  close(result[0].geometry.x, .2);
  close(result[2].geometry.x, 0);
  assert.deepEqual(fill(row, { x: -.5, y: 0 }).map(cell => cell.number), [6, 7, 8]);
});

test('a sequence whose numbers increase toward the left appends from either spatial edge', () => {
  const values = [cell(3, .5), cell(4, .4), cell(5, .3)];
  assert.deepEqual(fill(values, { x: -.2, y: 0 }).map(cell => cell.number), [6, 7]);
  assert.deepEqual(fill(values, { x: .2, y: 0 }).map(cell => cell.number), [6, 7]);
});

test('vertical patterns extend along their axis and preserve shape and size', () => {
  const values = row.map((cell, index) => ({ ...cell, split: 'double' as const, splitDirection: 'diagonal' as const,
    splitReversed: true, geometry: { ...cell.geometry, x: .2, y: .3 + index * .1 } }));
  const result = fill(values, { x: .8, y: .2 });
  assert.deepEqual(result.map(cell => cell.number), [6, 7]);
  close(result[0].geometry.y, .6);
  assert.equal(result[0].geometry.x, .2);
  assert.equal(result[0].geometry.width, .08);
  assert.equal(result[0].splitDirection, 'diagonal');
  assert.equal(result[0].splitReversed, true);
  const upward = fill(values, { x: .8, y: -.2 });
  assert.deepEqual(upward.map(cell => cell.number), [6, 7]);
  close(upward[0].geometry.y, .2);
  close(upward[1].geometry.y, .1);
  assert.deepEqual(fill(values, { x: .8, y: 0 }), []);
});

test('mixed-split rows inherit the last numbered cell type independently of drag direction', () => {
  const values: BoothCell[] = [row[0], { ...row[1], split: 'double', splitDirection: 'vertical' },
    { ...row[2], split: 'double', splitDirection: 'anti-diagonal', splitReversed: true }];
  for (const delta of [{ x: .2, y: 0 }, { x: -.2, y: 0 }]) {
    const result = fill(values, delta);
    assert.deepEqual(result.map(value => value.number), [6, 7]);
    assert.ok(result.every(value => value.split === 'double' && value.splitDirection === 'anti-diagonal' && value.splitReversed === true));
  }
});

test('base-number conflicts stop fill even if split suffixes or normalized prefix spelling differ', () => {
  const occupied = { ...cell(7, .8, .8, 'Ａ '), split: 'double' as const, splitDirection: 'horizontal' as const };
  assert.deepEqual(fill([...row, occupied], { x: .4, y: 0 }).map(cell => cell.number), [6]);
  assert.deepEqual(fill([...row, cell(6, .8, .8)]), []);
  assert.deepEqual(fill([...row, cell(6, .8, .8)], { x: -.2, y: 0 }), []);
  assert.deepEqual(fill([...row, cell(6, .8, .8, 'a')]).map(cell => cell.number), [6, 7]);
});

test('collision and canvas boundary stop the preview without skipping gaps', () => {
  assert.deepEqual(fill([...row, cell(99, .7, .2, 'B')], { x: .5, y: 0 }).map(cell => cell.number), [6]);
  assert.deepEqual(fill(row, { x: 2, y: 0 }).map(cell => cell.number), [6, 7, 8, 9]);
  const touching = [cell(1, .1), cell(2, .18), cell(3, .26)];
  assert.equal(fill(touching, { x: .16, y: 0 }, touching.map(cell => cell.id)).length, 2);
});

test('ascending continuation stops before exceeding the safe integer limit in either drag direction', () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  const values = [cell(maximum - 2, .3), cell(maximum - 1, .4), cell(maximum, .5)];
  const ids = values.map(value => value.id);
  assert.deepEqual(fill(values, { x: .2, y: 0 }, ids), []);
  assert.deepEqual(fill(values, { x: -.2, y: 0 }, ids), []);
});

test('invalid or irregular selections and insufficient displacement generate nothing', () => {
  assert.deepEqual(fill(row.slice(0, 2)), []);
  assert.deepEqual(fill(row, { x: .09, y: 0 }), []);
  assert.deepEqual(fill(row, { x: Number.NaN, y: 0 }), []);
  assert.deepEqual(fill(row, { x: .2, y: 0 }, [...row.map(cell => cell.id), 'missing']), []);
  assert.deepEqual(fill([...row, cell(10, .8, .8)], { x: .2, y: 0 }, [...row.map(cell => cell.id), 'A-10']), []);
});

test('limits and invalid IDs cannot create duplicate or empty identities', () => {
  assert.equal(fill(row, { x: .4, y: 0 }, row.map(cell => cell.id), 1).length, 1);
  assert.equal(fill(row, { x: .4, y: 0 }, row.map(cell => cell.id), -1).length, 0);
  assert.equal(fill(row, { x: .4, y: 0 }, row.map(cell => cell.id), Number.NaN).length, 0);
  let calls = 0;
  assert.deepEqual(planMapPatternFill({ cells: [...row, cell(6, .8, .8)], selectedIds: row.map(cell => cell.id), delta: { x: .4, y: 0 },
    makeId: () => { calls += 1; return 'new'; } }), []);
  assert.equal(calls, 0);
  assert.deepEqual(planMapPatternFill({ cells: row, selectedIds: row.map(cell => cell.id), delta: { x: .4, y: 0 }, makeId: () => row[0].id }), []);
  assert.deepEqual(planMapPatternFill({ cells: row, selectedIds: row.map(cell => cell.id), delta: { x: .4, y: 0 }, makeId: () => '' }), []);
});

test('noisy hand-drawn rows continue on the inferred lane with stable full-step previews', () => {
  const values = row.map((value, index) => ({ ...value, geometry: { ...value.geometry,
    x: value.geometry.x + (index === 1 ? .0004 : 0), y: value.geometry.y + (index === 1 ? .0002 : 0) } }));
  const forward = fill(values, { x: .1999, y: .05 });
  assert.deepEqual(forward.map(value => value.number), [6, 7]);
  close(forward[0].geometry.x, .6);
  close(forward[1].geometry.x, .7);
  close(forward[0].geometry.y, .20006666666666667);
  const reverse = fill(values, { x: -.1999, y: -.05 });
  assert.deepEqual(reverse.map(value => value.number), [6, 7]);
  close(reverse[0].geometry.x, .2);
  close(reverse[1].geometry.x, .1);
  assert.deepEqual(fill(values, { x: .09, y: 0 }), []);
});
