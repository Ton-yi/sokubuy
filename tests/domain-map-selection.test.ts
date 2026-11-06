import assert from 'node:assert/strict';
import test from 'node:test';
import { selectMapBooth, selectMapBoothsInRect } from '../src/domain/map-selection.ts';
import type { BoothCell } from '../src/domain/types.ts';

function cell(id: string, prefix: string, number: number, x: number): BoothCell {
  return { id, prefix, number, split: 'single', geometry: { x, y: .2, width: .1, height: .1 } };
}

test('booth ranges use numbers within the same normalized prefix, including both endpoints', () => {
  const cells = [cell('a10', 'A', 10, .1), cell('b4', 'B', 4, .2), cell('a2', 'Ａ', 2, .3),
    cell('a11', 'A', 11, .4), cell('a4', ' A ', 4, .5), cell('lower4', 'a', 4, .6)];
  assert.deepEqual(selectMapBooth(cells, { ids: ['a10'], anchor: 'a10' }, 'a2', 'range'), {
    ids: ['a10', 'a2', 'a4'], anchor: 'a10',
  });
  assert.deepEqual(selectMapBooth(cells, { ids: ['a10', 'a2', 'a4'], anchor: 'a10' }, 'b4', 'range'), {
    ids: ['b4'], anchor: 'b4',
  });
});

test('modifier toggles preserve existing selections and move a removed anchor to a selected booth', () => {
  const cells = [cell('a1', 'A', 1, .1), cell('b1', 'B', 1, .2), cell('a3', 'A', 3, .3)];
  const added = selectMapBooth(cells, { ids: ['a1'], anchor: 'a1' }, 'b1', 'toggle');
  assert.deepEqual(added, { ids: ['a1', 'b1'], anchor: 'b1' });
  assert.deepEqual(selectMapBooth(cells, added, 'b1', 'toggle'), { ids: ['a1'], anchor: 'a1' });
});

test('marquee selects whole cells on its boundary and leaves partially enclosed cells out', () => {
  const first = cell('a1', 'A', 1, .2);
  const cells: BoothCell[] = [{ ...first, split: 'double', splitDirection: 'vertical' }, cell('a2', 'A', 2, .35)];
  assert.deepEqual(selectMapBoothsInRect(cells, { x: .2, y: .2, width: .2, height: .1 }), ['a1']);
});
