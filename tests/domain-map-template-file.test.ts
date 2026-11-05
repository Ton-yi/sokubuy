import test from 'node:test';
import assert from 'node:assert/strict';
import { generateBoothUnits } from '../src/domain/booths.ts';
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
