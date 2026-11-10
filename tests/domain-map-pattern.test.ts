import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeMapPattern, extrapolateMapPattern, inferMapPattern, nearestFreeMapRect, nearestFreePatternCell, nextMapBoothNumber } from '../src/domain/map-pattern.ts';
import type { BoothCell, Rect } from '../src/domain/types.ts';

const close = (actual: number, expected: number): void => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);
function cell(number: number, x: number, y = .1, prefix = 'A', geometry: Partial<Rect> = {}): BoothCell {
  return { id: `${prefix}-${number}`, prefix, number, split: 'single', geometry: { x, y, width: .1, height: .1, ...geometry } };
}
const row = [cell(3, .1), cell(4, .25), cell(5, .4)];

test('pattern requires all supplied cells to be regular and callers may explicitly infer the last three', () => {
  const values = [cell(50, .8, .8, 'unrelated'), ...row];
  assert.equal(inferMapPattern(values), null);
  const result = inferMapPattern(values.slice(-3));
  assert.ok(result);
  assert.equal(result.axis, 'horizontal');
  close(result.delta.x, .15);
  assert.equal(result.delta.y, 0);
  close(result.gap, .05);
  assert.equal(result.numberStep, 1);
  assert.deepEqual(result.cellIds, ['A-3', 'A-4', 'A-5']);
  assert.equal(result.last.id, 'A-5');
  const longer = inferMapPattern([...row, cell(6, .55)]);
  assert.ok(longer);
  assert.deepEqual(longer.cellIds, ['A-3', 'A-4', 'A-5', 'A-6']);
});

test('patterns support vertical movement, negative movement and descending consecutive numbers', () => {
  const vertical = inferMapPattern([cell(7, .2, .6), cell(6, .2, .4), cell(5, .2, .2)]);
  assert.ok(vertical);
  assert.equal(vertical.axis, 'vertical');
  assert.equal(vertical.numberStep, -1);
  close(vertical.delta.y, -.2);
  close(vertical.gap, .1);
  const next = extrapolateMapPattern(vertical, 'next');
  assert.ok(next);
  assert.equal(next.number, 4);
  close(next.geometry.y, 0);
});

test('width-normalized prefix variants form one pattern but case and kana remain distinct', () => {
  assert.ok(inferMapPattern([row[0], { ...row[1], prefix: 'Ａ ' }, row[2]]));
  assert.equal(inferMapPattern([row[0], { ...row[1], prefix: 'a' }, row[2]]), null);
  assert.equal(inferMapPattern([cell(1, .1, .1, 'あ'), cell(2, .25, .1, 'ア'), cell(3, .4, .1, 'あ')]), null);
});

test('irregular numbering, gap, size, diagonal layout and overlapping rows do not produce patterns', () => {
  const cases: readonly (readonly BoothCell[])[] = [
    row.slice(0, 2),
    [row[0], { ...row[1], number: 7 }, row[2]],
    [row[0], row[1], { ...row[2], geometry: { ...row[2].geometry, x: .41 } }],
    [row[0], row[1], { ...row[2], geometry: { ...row[2].geometry, width: .11 } }],
    [cell(1, .1, .1), cell(2, .25, .25), cell(3, .4, .4)],
    [cell(1, .1), cell(2, .15), cell(3, .2)],
  ];
  for (const values of cases) assert.equal(inferMapPattern(values), null);
});

test('mixed split types and a/b reversal do not prevent a regular geometry pattern', () => {
  const values: BoothCell[] = [row[0], { ...row[1], split: 'double', splitDirection: 'horizontal' },
    { ...row[2], split: 'double', splitDirection: 'diagonal', splitReversed: true }];
  const pattern = inferMapPattern(values);
  assert.ok(pattern);
  assert.equal(pattern.axis, 'horizontal');
  close(pattern.gap, .05);
  const next = extrapolateMapPattern(pattern, 'mixed-next', values);
  assert.ok(next);
  assert.equal(next.number, 6);
  assert.equal(next.split, 'double');
  assert.equal(next.splitDirection, 'diagonal');
  assert.equal(next.splitReversed, true);
  close(next.geometry.x, .55);
  assert.equal(next.geometry.width, row[2].geometry.width);
});

test('extrapolation clones the last booth shape and advances one consistent spatial and numeric step', () => {
  const values = row.map(value => ({ ...value, split: 'double' as const, splitDirection: 'diagonal' as const, splitReversed: true }));
  const pattern = inferMapPattern(values);
  assert.ok(pattern);
  const next = extrapolateMapPattern(pattern, 'new', values);
  assert.ok(next);
  assert.equal(next.id, 'new');
  assert.equal(next.number, 6);
  close(next.geometry.x, .55);
  assert.equal(next.splitDirection, 'diagonal');
  assert.equal(next.splitReversed, true);
  assert.equal(values.at(-1)?.number, 5);
});

test('extrapolation rejects occupied code, occupied geometry, duplicate identity and map overflow', () => {
  const pattern = inferMapPattern(row);
  assert.ok(pattern);
  assert.equal(extrapolateMapPattern(pattern, 'new', [cell(6, .8, .8, 'Ａ')]), null);
  assert.equal(extrapolateMapPattern(pattern, 'new', [cell(9, .56, .1, 'B')]), null);
  assert.equal(extrapolateMapPattern(pattern, 'A-3', row), null);
  assert.equal(extrapolateMapPattern(pattern, ''), null);
  const boundary = inferMapPattern([cell(1, .5), cell(2, .7), cell(3, .9)]);
  assert.ok(boundary);
  assert.equal(extrapolateMapPattern(boundary, 'outside'), null);
  const zero = inferMapPattern([cell(2, .1), cell(1, .25), cell(0, .4)]);
  assert.ok(zero);
  assert.equal(extrapolateMapPattern(zero, 'negative'), null);
});

test('edge-touching extrapolated booths are permitted and numerical overflow is rejected', () => {
  const touching = inferMapPattern([cell(1, .1), cell(2, .2), cell(3, .3)]);
  assert.ok(touching);
  assert.ok(extrapolateMapPattern(touching, 'next', [cell(9, .5, .1, 'B')]));
  const huge = { ...touching, last: { ...touching.last, number: Number.MAX_SAFE_INTEGER } };
  assert.equal(extrapolateMapPattern(huge, 'overflow'), null);
});

test('next booth number skips occupied normalized codes without combining cases', () => {
  const values = [cell(1, .1), cell(2, .3, .1, 'Ａ'), cell(4, .5), cell(3, .7, .1, 'a')];
  assert.equal(nextMapBoothNumber(values, ' A '), 3);
  assert.equal(nextMapBoothNumber(values, 'a'), 1);
  assert.equal(nextMapBoothNumber(values, 'A', 4), 5);
  assert.equal(nextMapBoothNumber(values, 'A', -1), null);
  assert.equal(nextMapBoothNumber([cell(Number.MAX_SAFE_INTEGER, .1)], 'A', Number.MAX_SAFE_INTEGER), null);
});

test('free fallback starts centered and clamps a requested center inside map bounds', () => {
  assert.deepEqual(nearestFreeMapRect([], { width: .2, height: .1 }), { x: .4, y: .45, width: .2, height: .1 });
  const edge = nearestFreeMapRect([], { width: .2, height: .1 }, { x: 1, y: 0 });
  assert.ok(edge);
  close(edge.x, .8);
  close(edge.y, 0);
});

test('occupied center fallback uses a nearest edge-touching position rather than stacking', () => {
  const obstacle = cell(1, .4, .4, 'A', { width: .2, height: .2 });
  const result = nearestFreeMapRect([obstacle], { width: .2, height: .2 });
  assert.ok(result);
  const distance = Math.hypot(result.x - .4, result.y - .4);
  close(distance, .2);
  assert.ok(result.x + result.width <= .4 + 1e-9 || result.x >= .6 - 1e-9 || result.y + result.height <= .4 + 1e-9 || result.y >= .6 - 1e-9);
});

test('free fallback reports exhausted space and rejects invalid requested sizes', () => {
  const fullMap = cell(1, 0, 0, 'A', { width: 1, height: 1 });
  assert.equal(nearestFreeMapRect([fullMap], { width: .1, height: .1 }), null);
  assert.equal(nearestFreeMapRect([], { width: 1.1, height: .1 }), null);
  assert.equal(nearestFreeMapRect([], { width: 0, height: .1 }), null);
  assert.equal(nearestFreeMapRect([], { width: .1, height: NaN }), null);
});

test('free cell fallback preserves its prototype and chooses a free number and location', () => {
  const prototype = cell(1, .1);
  const result = nearestFreePatternCell([cell(1, .4, .4)], prototype, 'new');
  assert.ok(result);
  assert.equal(result.number, 2);
  assert.equal(result.prefix, 'A');
  assert.equal(result.id, 'new');
  assert.equal(result.geometry.width, prototype.geometry.width);
  assert.equal(nearestFreePatternCell([prototype], prototype, prototype.id), null);
});

test('small hand-placement differences use all selected cells to infer a stable row without modifying originals', () => {
  const values = [cell(3, .1, .1), cell(4, .2504, .1002, 'A', { width: .1003 }), cell(5, .4001, .0999, 'A', { width: .1002 })];
  const before = structuredClone(values);
  const pattern = inferMapPattern(values);
  assert.ok(pattern);
  close(pattern.delta.x, .15005);
  close(pattern.alignment, .10003333333333334);
  const next = extrapolateMapPattern(pattern, 'new', values);
  assert.ok(next);
  close(next.geometry.x, .55015);
  close(next.geometry.y, pattern.alignment);
  assert.equal(next.geometry.width, values[2].geometry.width);
  assert.deepEqual(values, before);
});

test('long sequences tolerate small local noise but reject a different gap or gradually diagonal row', () => {
  const values = Array.from({ length: 7 }, (_, index) => cell(index + 1, .05 + index * .12 + (index % 2 ? .0003 : 0), .2));
  assert.ok(inferMapPattern(values));
  assert.equal(analyzeMapPattern(values.map((value, index) => index === 4 ? { ...value, geometry: { ...value.geometry, x: value.geometry.x + .004 } } : value)).issue, 'spacing');
  assert.equal(analyzeMapPattern(values.map((value, index) => ({ ...value, geometry: { ...value.geometry, y: .2 + index * .0005 } }))).issue, 'alignment');
});

test('pattern diagnostics distinguish correctable selection issues while mixed split shapes remain supported', () => {
  assert.equal(analyzeMapPattern(row.slice(0, 2)).issue, 'too-few');
  assert.equal(analyzeMapPattern([row[0], row[0], row[2]]).issue, 'identity');
  assert.equal(analyzeMapPattern([row[0], { ...row[1], prefix: 'B' }, row[2]]).issue, 'prefix');
  assert.equal(analyzeMapPattern([row[0], { ...row[1], number: 9 }, row[2]]).issue, 'numbering');
  assert.equal(analyzeMapPattern([row[0], row[1], { ...row[2], geometry: { ...row[2].geometry, width: .12 } }]).issue, 'size');
  assert.equal(analyzeMapPattern([row[0], row[1], { ...row[2], geometry: { ...row[2].geometry, x: 1 } }]).issue, 'bounds');
  assert.equal(analyzeMapPattern([cell(1, .1), cell(2, .15), cell(3, .2)]).issue, 'overlap');
  const mixed = analyzeMapPattern([row[0], { ...row[1], split: 'double', splitDirection: 'horizontal' }, row[2]]);
  assert.equal(mixed.issue, null);
  assert.ok(mixed.pattern);
});
