import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventMapSnapshot, generateBoothUnits, publishTemplate } from '../src/domain/booths.ts';
import { pasteMapBoothCells } from '../src/domain/map-cell-transforms.ts';
import { MAP_TEMPLATE_FILE_FORMAT, parseMapTemplateFile, serializeMapTemplateFile, type MapTemplateFile } from '../src/domain/map-template-file.ts';

const template: MapTemplateFile = {
  format: MAP_TEMPLATE_FILE_FORMAT,
  name: '即売会・東展厅',
  numbering: { format: 'hyphenated', numberWidth: 2 },
  cells: [
    { id: 'first', prefix: 'Ａ', number: 1, split: 'single', geometry: { x: 0, y: 0, width: .2, height: .2 } },
    { id: 'second', prefix: 'あ', number: 2, split: 'double', splitDirection: 'vertical', geometry: { x: .2, y: 0, width: .2, height: .2 } },
  ],
};

test('portable templates round-trip stable grid IDs and editable numbering and accept a UTF-8 BOM', () => {
  const text = serializeMapTemplateFile(template);
  const imported = parseMapTemplateFile('\uFEFF' + text);
  assert.deepEqual(imported, template);
  assert.equal(serializeMapTemplateFile(imported), text);

  const edited = { ...imported, cells: imported.cells.map(cell => cell.id === 'first' ? { ...cell, number: 3 } : cell) };
  const reopened = parseMapTemplateFile(serializeMapTemplateFile(edited));
  assert.deepEqual(reopened.cells.map(cell => cell.id), ['first', 'second']);
  assert.deepEqual(generateBoothUnits(reopened.cells, reopened.numbering).map(unit => unit.code), ['A-03', 'あ-02a', 'あ-02b']);
  assert.equal(template.cells[0].number, 1);
});

test('an empty portable template is valid and carries its numbering rule', () => {
  const empty = { ...template, cells: [] };
  assert.deepEqual(parseMapTemplateFile(serializeMapTemplateFile(empty)), empty);
});

test('default zoom is optional in legacy templates and portable across saved revisions', () => {
  assert.equal(parseMapTemplateFile(serializeMapTemplateFile(template)).zoomRule, undefined);
  for (const mode of ['width', 'height', 'percent'] as const) {
    const customized: MapTemplateFile = { ...template, zoomRule: { mode, percent: 175 } };
    assert.deepEqual(parseMapTemplateFile(serializeMapTemplateFile(customized)), customized);
  }
  for (const zoomRule of [null, { mode: 'width' }, { mode: 'bad', percent: 100 },
    { mode: 'height', percent: '175' }, { mode: 'height', percent: 101.5 }, { mode: 'percent', percent: 401 },
    { mode: 'percent', percent: 100, extra: true }]) {
    assert.throws(() => parseMapTemplateFile(JSON.stringify({ ...template, zoomRule })), /默认放大规则/u);
  }
});

test('numbering display follows legacy defaults and round-trips independent per-cell overrides', () => {
  const legacy = parseMapTemplateFile(serializeMapTemplateFile(template));
  assert.equal(legacy.labelStyle, undefined);
  assert.ok(legacy.cells.every(cell => cell.labelStyle === undefined));

  const styled: MapTemplateFile = { ...template, labelStyle: { mode: 'auto', showPrefix: true, fontScale: 1.25, splitZoom: 2.25 },
    cells: [{ ...template.cells[0], labelStyle: { showPrefix: false, mode: 'split' } }, { ...template.cells[1], labelStyle: { fontScale: 1.5 } }] };
  const reopened = parseMapTemplateFile(serializeMapTemplateFile(styled));
  assert.deepEqual(reopened, styled);
  assert.deepEqual(generateBoothUnits(reopened.cells, reopened.numbering), generateBoothUnits(template.cells, template.numbering));

  const ids = ['copy-1', 'copy-2'];
  const copies = pasteMapBoothCells(reopened.cells, reopened.cells, () => ids.shift()!, { x: .6, y: .4 });
  assert.deepEqual(copies.map(cell => cell.labelStyle), reopened.cells.map(cell => cell.labelStyle));

  const createdAt = '2026-11-17T00:00:00Z';
  const published = publishTemplate({ ...reopened, id: 'team-template', hallId: 'hall', revision: 2 }, { versionId: 'rev-2', publishedAt: createdAt });
  const snapshot = createEventMapSnapshot(published, { id: 'applied-map', eventId: 'event', createdAt });
  assert.deepEqual(snapshot.labelStyle, styled.labelStyle);
  assert.deepEqual(snapshot.cellLabelStyles, { first: { showPrefix: false, mode: 'split' }, second: { fontScale: 1.5 } });
  assert.ok(Object.isFrozen(snapshot.cellLabelStyles?.second));
});

test('portable files reject invalid numbering display settings and per-cell zoom thresholds', () => {
  const labelStyle = { showPrefix: true, fontScale: 1, mode: 'auto', splitZoom: 2 };
  for (const style of [null, {}, { ...labelStyle, mode: 'invalid' }, { ...labelStyle, showPrefix: 1 },
    { ...labelStyle, fontScale: 8 }, { ...labelStyle, splitZoom: .05 }, { ...labelStyle, extra: false }]) {
    assert.throws(() => parseMapTemplateFile(JSON.stringify({ ...template, labelStyle: style })), /编号显示设置/u);
  }
  for (const style of [null, [], { splitZoom: 2 }, { mode: 'invalid' }, { fontScale: .1 }, { showPrefix: 'false' }]) {
    assert.throws(() => parseMapTemplateFile(JSON.stringify({ ...template, cells: [{ ...template.cells[0], labelStyle: style }] })), /编号显示设置/u);
  }
});

test('optional groups round-trip stable cell membership without changing booth units', () => {
  const grouped: MapTemplateFile = { ...template, groups: [{ id: 'row-east', name: '东侧一列', cellIds: ['second', 'first'] }] };
  const text = serializeMapTemplateFile(grouped);
  assert.deepEqual(parseMapTemplateFile(text), grouped);
  assert.equal(serializeMapTemplateFile(parseMapTemplateFile(text)), text);
  assert.deepEqual(generateBoothUnits(grouped.cells, grouped.numbering), generateBoothUnits(template.cells, template.numbering));
  assert.deepEqual(parseMapTemplateFile(serializeMapTemplateFile({ ...template, groups: [] })).groups, []);
  assert.equal(Object.hasOwn(parseMapTemplateFile(serializeMapTemplateFile(template)), 'groups'), false);
});

test('groups require unique identities and distinct existing cells with one group per cell', () => {
  const group = { id: 'row', name: '一列', cellIds: ['first', 'second'] };
  const invalidGroups = [
    null, {}, [null], [{ ...group, id: '' }], [{ ...group, id: 'row\n' }],
    [{ ...group, name: ' ' }], [{ ...group, name: 'x'.repeat(201) }],
    [{ ...group, cellIds: [] }], [{ ...group, cellIds: ['first'] }],
    [{ ...group, cellIds: ['first', 'first'] }], [{ ...group, cellIds: ['first', 'missing'] }],
    [{ ...group, cellIds: ['first', 2] }], [{ ...group, groups: [] }],
    [group, { ...group, id: 'another' }], [group, { ...group }],
    [{ ...group, cellIds: ['first', 'nested'] }, { ...group, id: 'nested' }],
  ];
  for (const groups of invalidGroups) {
    const value = { ...template, groups };
    assert.throws(() => parseMapTemplateFile(JSON.stringify(value)));
    assert.throws(() => serializeMapTemplateFile(value as MapTemplateFile));
  }
});

test('legacy padding round-trips and minimum width never truncates a booth number', () => {
  const legacy = { ...template, numbering: { ...template.numbering, numberWidth: 8 } };
  const imported = parseMapTemplateFile(serializeMapTemplateFile(legacy));
  assert.equal(generateBoothUnits(imported.cells, imported.numbering)[0].code, 'A-00000001');

  const cells = [{ ...template.cells[0], number: 1234 }];
  assert.equal(generateBoothUnits(cells, { ...template.numbering, numberWidth: 3 })[0].code, 'A-1234');
});

test('portable files reject unsupported versions, cloud IDs, or nonrectangular geometry', () => {
  const cell = template.cells[0];
  for (const value of [
    null,
    { ...template, format: 'stallrun.map-template.v2' },
    { ...template, name: '' },
    { ...template, eventId: 'not-portable' },
    { ...template, cells: [{ ...cell, geometry: { ...cell.geometry, rotation: 90 } }] },
    { ...template, cells: [{ ...cell, geometry: { ...cell.geometry, x: '0' } }] },
    { ...template, cells: [{ ...cell, split: 'diagonal' }] },
  ]) assert.throws(() => parseMapTemplateFile(JSON.stringify(value)));
  assert.throws(() => parseMapTemplateFile('{invalid JSON'), /无法读取/);
});

test('the file cannot bypass grid collision or numbering validation on import or export', () => {
  const [first, second] = template.cells;
  for (const invalid of [
    { ...template, numbering: { ...template.numbering, numberWidth: 0 } },
    { ...template, cells: [first, { ...second, id: first.id }] },
    { ...template, cells: [first, { ...second, geometry: first.geometry }] },
    { ...template, cells: [first, { ...first, id: second.id, prefix: 'A', geometry: second.geometry }] },
    { ...template, cells: [first, { ...second, splitDirection: undefined }] },
  ]) {
    assert.throws(() => parseMapTemplateFile(JSON.stringify(invalid)));
    assert.throws(() => serializeMapTemplateFile(invalid));
  }
});
