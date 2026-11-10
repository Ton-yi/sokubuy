import assert from 'node:assert/strict';
import test from 'node:test';
import { buildMapObjectsView, mapObjectsPrefixRevealCount, toggleMapObjectCellSelection } from '../src/domain/map-objects-view.ts';
import type { MapTemplateFile } from '../src/domain/map-template-file.ts';
import type { BoothCell } from '../src/domain/types.ts';

const cell = (id: string, prefix: string, number: number): BoothCell => ({ id, prefix, number, split: 'single', geometry: { x: .1, y: .1, width: .05, height: .04 } });
const file = (cells: readonly BoothCell[], groups: MapTemplateFile['groups'] = []): MapTemplateFile => ({ format: 'stallrun.map-template.v1', name: 'view test', numbering: { format: 'hyphenated', numberWidth: 2 }, cells, groups });
const options = { query: '', ascending: true, collapsedGroups: new Set<string>(), collapsedPrefixes: new Set<string>() };

test('ungrouped prefix sections normalize width but preserve Latin case and hiragana-before-katakana ordering without creating real groups', () => {
  const cells = [cell('katakana', 'ア', 1), cell('low', 'a', 1), cell('hiragana-last', 'ん', 1), cell('upper', 'Ａ', 2), cell('hiragana', 'あ', 1), cell('upper-first', ' A ', 1), cell('other', 'B', 1)];
  const value = file(cells, [{ id: 'actual', name: '真正分组', cellIds: ['hiragana', 'other'] }]);
  const snapshot = structuredClone(value);
  const view = buildMapObjectsView(value, options);
  assert.deepEqual(view.prefixIndex.map(row => row.prefix), ['A', 'a', 'ん', 'ア']);
  assert.deepEqual(view.rows.flatMap(row => row.kind === 'cell' && !row.grouped ? [row.cell.id] : []), ['upper-first', 'upper', 'low', 'hiragana-last', 'katakana']);
  assert.equal(view.rows.filter(row => row.kind === 'group').length, 1);
  assert.deepEqual(value, snapshot);
  assert.equal(view.rows.flatMap(row => row.kind === 'cell' && row.cell.id === 'upper' ? [row.cell] : [])[0], cells[3]);
  const reversed = buildMapObjectsView(value, { ...options, ascending: false });
  assert.deepEqual(reversed.prefixIndex.map(row => row.prefix), ['ア', 'ん', 'a', 'A']);
});

test('prefix index respects search results and search reveals collapsed matches while retaining exact cell identity', () => {
  const value = file([cell('a', 'A', 1), cell('b', 'B', 2), cell('c', 'C', 3), cell('d', 'D', 4)], [{ id: 'g', name: '测试组', cellIds: ['c', 'd'] }]);
  const collapsed = { ...options, collapsedGroups: new Set(['g']), collapsedPrefixes: new Set(['B']) };
  const hidden = buildMapObjectsView(value, collapsed);
  assert.equal(hidden.rows.some(row => row.kind === 'cell' && row.cell.id === 'b'), false);
  assert.deepEqual(hidden.prefixIndex.map(row => row.prefix), ['A', 'B']);
  const matched = buildMapObjectsView(value, { ...collapsed, query: 'Ｂ-０２' });
  assert.deepEqual(matched.prefixIndex.map(row => row.prefix), ['B']);
  assert.deepEqual(matched.rows.filter(row => row.kind === 'cell').map(row => row.cell.id), ['b']);
  const group = buildMapObjectsView(value, { ...collapsed, query: '测试组' });
  assert.deepEqual(group.prefixIndex, []);
  assert.deepEqual(group.rows.filter(row => row.kind === 'cell').map(row => row.cell.id), ['c', 'd']);
});

test('a prefix jump can reveal a collapsed target after several pages of real groups and ungrouped cells', () => {
  const cells = Array.from({ length: 220 }, (_, index) => cell(`a${index}`, 'A', index + 1));
  cells.push(cell('b1', 'B', 1), cell('b2', 'B', 2), cell('c1', 'C', 1));
  const value = file(cells, [{ id: 'real', name: '真实组', cellIds: ['b1', 'b2'] }]);
  const collapsed = buildMapObjectsView(value, { ...options, collapsedPrefixes: new Set(['C']) });
  assert.ok(collapsed.prefixIndex.find(row => row.prefix === 'C')!.rowIndex > 160);
  const expanded = buildMapObjectsView(value, options);
  const reveal = mapObjectsPrefixRevealCount(expanded, 'C', 160);
  const visible = expanded.rows.slice(0, reveal);
  assert.ok(visible.some(row => row.kind === 'prefix' && row.prefix === 'C'));
  assert.ok(visible.some(row => row.kind === 'cell' && row.cell.id === 'c1'));
  assert.equal(mapObjectsPrefixRevealCount(expanded, 'missing', 160), 160);
  assert.equal(mapObjectsPrefixRevealCount(expanded, 'A', 500), 500);
});

test('checkbox selection toggles only one stable cell ID and preserves all filtered-out choices', () => {
  const selected = ['outside-filter', 'a1'];
  assert.deepEqual(toggleMapObjectCellSelection(selected, 'b1', true), ['outside-filter', 'a1', 'b1']);
  assert.deepEqual(toggleMapObjectCellSelection(selected, 'a1', false), ['outside-filter']);
  assert.deepEqual(toggleMapObjectCellSelection(selected, 'a1', true), selected);
  assert.deepEqual(selected, ['outside-filter', 'a1']);
});
