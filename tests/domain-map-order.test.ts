import assert from 'node:assert/strict';
import test from 'node:test';
import { applyMapBoothRange, compareMapBoothCells, compareMapPrefixes, mapPrefixOrder, nextFreeMapPrefix,
  normalizeMapPrefix, selectOrderedMapBoothRange, stepMapPrefix } from '../src/domain/map-order.ts';
import type { BoothCell } from '../src/domain/types.ts';

function cell(prefix: string, number: number, id = `${prefix}-${number}`): BoothCell {
  return { id, prefix, number, split: 'single', geometry: { x: .1, y: .1, width: .1, height: .1 } };
}

test('prefix order places all uppercase Latin letters before lowercase, then hiragana and katakana', () => {
  const shuffled = ['ン', 'b', 'あ', 'A', 'ア', 'z', 'ん', 'a', 'Z', 'B'];
  assert.deepEqual(shuffled.sort(compareMapPrefixes), ['A', 'B', 'Z', 'a', 'b', 'z', 'あ', 'ん', 'ア', 'ン']);
  assert.equal(mapPrefixOrder.slice(0, 52).join(''), 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
  assert.ok(compareMapPrefixes('か', 'き') < 0);
  assert.ok(compareMapPrefixes('ワ', 'ヲ') < 0);
});

test('all hiragana variants remain ahead of katakana', () => {
  for (const hiragana of ['ぁ', 'が', 'ぱ', 'ゔ', 'ゕ', 'ゖ']) assert.ok(compareMapPrefixes(hiragana, 'ア') < 0, `${hiragana} must sort before ア`);
});

test('prefix normalization folds width and whitespace while retaining case and kana distinctions', () => {
  assert.equal(normalizeMapPrefix('　Ａ \n ｂ '), 'Ab');
  assert.equal(normalizeMapPrefix('ｱ'), 'ア');
  assert.equal(compareMapPrefixes('Ａ ', 'A'), 0);
  assert.notEqual(compareMapPrefixes('A', 'a'), 0);
  assert.notEqual(compareMapPrefixes('あ', 'ア'), 0);
  assert.equal(compareMapPrefixes('か\u3099', 'が'), 0);
});

test('compound prefixes sort character by character and booth numbers are numeric', () => {
  assert.deepEqual(['Ab', 'Aa', 'AA', 'A'].sort(compareMapPrefixes), ['A', 'AA', 'Aa', 'Ab']);
  assert.deepEqual([cell('B', 1), cell('A', 10), cell('a', 1), cell('A', 2)].sort(compareMapBoothCells).map(value => value.id),
    ['A-2', 'A-10', 'B-1', 'a-1']);
});

test('next free prefix follows the explicit sequence and treats normalized spellings as occupied', () => {
  assert.equal(nextFreeMapPrefix([]), 'A');
  assert.equal(nextFreeMapPrefix(['Ａ', 'a', ' B '], 'A'), 'C');
  assert.equal(nextFreeMapPrefix([], 'Z'), 'a');
  assert.equal(nextFreeMapPrefix([], 'z'), 'あ');
  assert.equal(nextFreeMapPrefix([], 'ん'), 'ア');
  assert.equal(nextFreeMapPrefix(['ア', 'イ'], 'ん'), 'ウ');
  assert.equal(nextFreeMapPrefix([], 'ン'), 'AA');
  assert.equal(nextFreeMapPrefix(['AA', 'Aa'], 'ン'), 'AB');
  assert.equal(nextFreeMapPrefix(['Ab'], 'AB'), 'AC');
});

test('an exact prefix step is reversible across case, kana and compound prefix boundaries', () => {
  for (const [before, after] of [['Z', 'a'], ['z', 'あ'], ['う', 'え'], ['ん', 'ア'], ['ン', 'AA'], ['Az', 'BA'], ['zz', 'AAA']]) {
    assert.equal(stepMapPrefix(before, 1), after);
    assert.equal(stepMapPrefix(after, -1), before);
  }
  assert.equal(stepMapPrefix(' Ａ ', -1), undefined);
  assert.equal(stepMapPrefix('東', 1), undefined);
});

test('same-prefix ranges include numeric endpoints in either direction and preserve case boundaries', () => {
  const cells = [cell('A', 9), cell('A', 5), cell('a', 6), cell(' A ', 7, 'normalized7'), cell('A', 4), cell('A', 6)];
  const expected = ['A-5', 'A-6', 'normalized7', 'A-9'];
  assert.deepEqual(selectOrderedMapBoothRange(cells, 'A-5', 'A-9'), expected);
  assert.deepEqual(selectOrderedMapBoothRange(cells, 'A-9', 'A-5'), expected);
});

test('same-number cross-prefix ranges select only that number across the prefix interval', () => {
  const cells = [cell('c', 2), cell('C', 2), cell('B', 2), cell('a', 2), cell('A', 2), cell('B', 3), cell('b', 2)];
  const expected = ['A-2', 'B-2', 'C-2'];
  assert.deepEqual(selectOrderedMapBoothRange(cells, 'A-2', 'C-2'), expected);
  assert.deepEqual(selectOrderedMapBoothRange(cells, 'C-2', 'A-2'), expected);
});

test('different prefix and number ranges use a continuous tuple interval rather than a number rectangle', () => {
  const cells = [cell('C', 3), cell('B', 9), cell('A', 1), cell('C', 2), cell('B', 1), cell('A', 3), cell('A', 2), cell('C', 1)];
  const expected = ['A-2', 'A-3', 'B-1', 'B-9', 'C-1'];
  assert.deepEqual(selectOrderedMapBoothRange(cells, 'A-2', 'C-1'), expected);
  assert.deepEqual(selectOrderedMapBoothRange(cells, 'C-1', 'A-2'), expected);
});

test('range addition and subtraction retain unrelated selections and return deterministic booth order', () => {
  const cells = [cell('B', 1), cell('A', 3), cell('A', 2), cell('A', 1)];
  assert.deepEqual(applyMapBoothRange(cells, ['B-1', 'A-2'], 'A-1', 'A-3', 'add'), ['A-1', 'A-2', 'A-3', 'B-1']);
  assert.deepEqual(applyMapBoothRange(cells, ['B-1', 'A-1', 'A-2', 'A-3'], 'A-1', 'A-2', 'remove'), ['A-3', 'B-1']);
  assert.deepEqual(selectOrderedMapBoothRange(cells, 'missing', 'A-2'), ['A-2']);
  assert.deepEqual(selectOrderedMapBoothRange(cells, 'A-1', 'missing'), []);
});
