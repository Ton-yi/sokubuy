import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BOOTH_PREFIX_PATTERN, boothLabelPoint, buildBoothCode, generateBoothUnits, isValidBoothPrefix,
  matchBoothLabel, normalizeBoothCodeInput, normalizeBoothPrefix, normalizeBoothText, occupiedBoothNumbers,
} from '../src/domain/booths.ts';
import { planBoothEdits, planBoothMatrix, planBoothNumberReverse } from '../src/domain/map-batch.ts';
import { pasteMapBoothCells } from '../src/domain/map-cell-transforms.ts';
import { planMapGroupPatternFill } from '../src/domain/map-group-pattern-fill.ts';
import { mergeMapPrefixes } from '../src/domain/map-groups.ts';
import { defaultMapLabelStyle, layoutMapBoothLabels } from '../src/domain/map-label-style.ts';
import { buildMapObjectsView } from '../src/domain/map-objects-view.ts';
import { compareMapPrefixes, stepMapPrefix } from '../src/domain/map-order.ts';
import { analyzeMapPattern, extrapolateMapPattern, nearestFreePatternCell, nextMapBoothNumber } from '../src/domain/map-pattern.ts';
import { planMapPatternFill } from '../src/domain/map-pattern-fill.ts';
import { MAP_TEMPLATE_FILE_FORMAT, parseMapTemplateFile, serializeMapTemplateFile, validateMapTemplateFile } from '../src/domain/map-template-file.ts';
import type { BoothCell, EventMapSnapshot, NumberingRule } from '../src/domain/types.ts';
import { validDrawPreset } from '../src/lib/map-draw-presets.ts';

const legacy: NumberingRule = { format: 'hyphenated', numberWidth: 2 };
const numbering = { ...legacy, splitNumbering: 'increment' } as const;
const empty = { format: MAP_TEMPLATE_FILE_FORMAT, name: '展示場', numbering, cells: [] } as const;
const makeId = (index: number) => `cell-${index}`;
function cell(number: number, x = 0, split: BoothCell['split'] = 'double', prefix = 'A'): BoothCell {
  return { id: `${prefix}-${number}`, prefix, number, split, ...(split === 'double' ? { splitDirection: 'vertical' } : {}),
    geometry: { x, y: 0, width: .06, height: .1 } };
}
const matrix = { x: 0, y: 0, width: .06, height: .1, rows: 1, columns: 3, gapX: .04, gapY: 0, prefix: 'A',
  startNumber: 1, shape: 'vertical', order: 'rows' } as const;
const max = Number.MAX_SAFE_INTEGER;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('selective normalization preserves each Han variant and composes only the intended runs', () => {
  const prefixes = [...'広廣广沢澤泽竜龍龙芸藝艺邨神神々〆ヶ𠀀가나힣ㄱㅎㅏㅣ'];
  const cells = prefixes.map((prefix, index) => ({ ...cell(1, 0, 'single', prefix),
    geometry: { x: index / 32, y: 0, width: 1 / 32, height: 1 } }));
  const units = generateBoothUnits(cells, numbering);
  const map: EventMapSnapshot = { id: 'm', eventId: 'e', hallId: 'h', templateId: 't', templateVersionId: 'v',
    name: '', createdAt: '', numbering, units };
  for (const prefix of prefixes) {
    assert.equal(normalizeBoothText(prefix), prefix);
    assert.ok(isValidBoothPrefix(prefix));
    assert.equal(matchBoothLabel(map, `${prefix}－０１`)?.code, `${prefix}-01`);
  }
  assert.deepEqual(units.map(unit => unit.prefix), prefixes);
  assert.equal(normalizeBoothText('神 ｶﾞ 각　神'), '神 ガ 각 神');
  assert.equal(normalizeBoothPrefix(' 가\uFEFF神\tか\u3099'), '가神が');
  assert.equal(normalizeBoothCodeInput(' 東－０１　'), '東-01');
  assert.equal(normalizeBoothCodeInput('가＋０２'), '가+02');
  assert.equal(normalizeBoothCodeInput('Ａ　−　０１．０２'), 'A-01.02');
  assert.equal(buildBoothCode({ prefix: 'Ａ神ﾡ가', number: 1 }, legacy), 'A神ㄱ가-01');
  const results = buildMapObjectsView({ ...empty, cells }, { query: '神', ascending: true,
    collapsedGroups: new Set(), collapsedPrefixes: new Set() });
  assert.equal(results.matchingCells, 1);
  assert.equal(results.prefixIndex[0].prefix, '神');
});

test('all 51 halfwidth Hangul letters map to compatibility Jamo and supplementary Han uses code point limits', () => {
  const half = 'ﾡﾢﾣﾤﾥﾦﾧﾨﾩﾪﾫﾬﾭﾮﾯﾰﾱﾲﾳﾴﾵﾶﾷﾸﾹﾺﾻﾼﾽﾾￂￃￄￅￆￇￊￋￌￍￎￏￒￓￔￕￖￗￚￛￜ';
  assert.equal([...half].length, 51);
  assert.equal(normalizeBoothPrefix(half), Array.from({ length: 51 }, (_, i) => String.fromCodePoint(0x3131 + i)).join(''));
  for (const cp of [0x3400, 0x4dbf, 0x9fff, 0xf900, 0xfaff, 0x20000, 0x2a6df, 0x2a700, 0x2b73f, 0x2b740,
    0x2b81f, 0x2b820, 0x2ceaf, 0x2ceb0, 0x2ebef, 0x2ebf0, 0x2ee5f, 0x2f800, 0x2fa1f, 0x30000, 0x3134f, 0x31350, 0x323af]) {
    const letter = String.fromCodePoint(cp);
    assert.ok(isValidBoothPrefix(letter));
    assert.equal(normalizeBoothPrefix(letter), letter);
  }
  for (const cp of [0x2a6e0, 0x2ee60, 0x2fa20, 0x323b0, 0x3164, 0x1100, 0x1f600]) {
    assert.equal(BOOTH_PREFIX_PATTERN.test(String.fromCodePoint(cp)), false);
  }
  const preset = (prefix: string) => ({ prefix, shape: 'single', width: .2, height: .2 });
  assert.ok(validDrawPreset(preset('𠀀'.repeat(16))));
  assert.equal(validDrawPreset(preset('𠀀'.repeat(17))), false);
  assert.ok(validDrawPreset(preset('가'.repeat(16))));
  assert.throws(() => buildBoothCode({ prefix: '𠀀'.repeat(17), number: 7 }, numbering), { code: 'INVALID_PREFIX' });
  assert.throws(() => buildBoothCode({ prefix: 'A'.repeat(16) + '가', number: 7 }, numbering), { code: 'INVALID_PREFIX' });
  assert.equal(buildBoothCode({ prefix: '𠀀'.repeat(16), number: 7 }, numbering), '𠀀'.repeat(16) + '-07');
  const longLegacy = { ...empty, numbering: legacy, cells: [cell(7, 0, 'single', 'Aあ'.repeat(15))] };
  assert.deepEqual(parseMapTemplateFile(serializeMapTemplateFile(longLegacy)), longLegacy);
});

test('map order keeps Latin and Kana order, then Jamo, syllables, and distinct Han code points', () => {
  const ordered = ['A', 'a', 'あ', 'ア', 'ㄱ', 'ㅏ', '가', '힣', ...[...'広廣广沢澤泽竜龍龙芸藝艺邨神神々〆𠀀']
    .sort((a, b) => a.codePointAt(0)! - b.codePointAt(0)!)];
  assert.deepEqual([...ordered].reverse().sort(compareMapPrefixes), ordered);
  ordered.slice(1).forEach((prefix, i) => assert.ok(compareMapPrefixes(ordered[i], prefix) < 0));
  assert.equal(compareMapPrefixes('가', '가'), 0);
  assert.equal(compareMapPrefixes('ﾡ', 'ㄱ'), 0);
  for (const prefix of ['東', '가', 'ㄱ', '𠀀', '東z', 'ㄱA', 'a神']) {
    assert.equal(stepMapPrefix(prefix, 1), undefined);
    assert.equal(stepMapPrefix(prefix, -1), undefined);
  }
});

test('increment units preserve the hit regions of every split and identify both halves independently', () => {
  for (const splitDirection of ['vertical', 'horizontal', 'diagonal', 'anti-diagonal'] as const) {
    for (const splitReversed of [false, true]) {
      const input = { ...cell(1), splitDirection, splitReversed };
      const halves = generateBoothUnits([input], numbering);
      const suffix = generateBoothUnits([input], legacy);
      assert.deepEqual(halves.map(({ id, number, code, suffix }) => [id, number, code, suffix]),
        [['A-1:1', 1, 'A-01', ''], ['A-1:2', 2, 'A-02', '']]);
      assert.deepEqual(halves.map(u => u.hitArea), suffix.map(u => u.hitArea));
      assert.deepEqual(suffix.map(u => u.id), ['A-1:a', 'A-1:b']);
      const canvas = { width: 1200, height: 800 };
      const labels = layoutMapBoothLabels([...halves].reverse(), numbering, canvas, defaultMapLabelStyle).auto[0];
      assert.equal(labels.merged.text, 'A-01·02');
      labels.separated.forEach((label, index) => {
        assert.equal(label.text, halves[index].code);
        const point = boothLabelPoint(halves[index].hitArea);
        near(label.x, point.x * canvas.width);
        near(label.y, point.y * canvas.height);
      });
    }
  }
  assert.deepEqual(occupiedBoothNumbers(cell(max - 1), numbering), [max - 1, max]);
  assert.throws(() => generateBoothUnits([cell(max)], numbering), { code: 'INVALID_INTEGER' });
  assert.throws(() => generateBoothUnits([cell(1), cell(2, .2, 'single')], numbering), { code: 'DUPLICATE_BOOTH_CODE' });
  assert.equal(generateBoothUnits([cell(2, 0, 'single')], numbering)[0].id, 'A-2:single');
});

test('template files omit the default split setting and strictly round-trip increment numbering', () => {
  const file = { ...empty, cells: [cell(1)] };
  assert.deepEqual(parseMapTemplateFile(serializeMapTemplateFile(file)), file);
  const legacyFile = { ...file, numbering: legacy };
  assert.equal(serializeMapTemplateFile({ ...legacyFile, numbering: { ...legacy, splitNumbering: 'suffix' } }), serializeMapTemplateFile(legacyFile));
  for (const splitNumbering of [null, false, 'other']) {
    assert.throws(() => validateMapTemplateFile({ ...empty, numbering: { ...legacy, splitNumbering } }));
  }
});

test('increment labels show each format, honor prefix overrides, and size every CJK glyph once', () => {
  const layout = (prefix: string, format: NumberingRule['format'], showPrefix = true) => {
    const rule = { ...numbering, format };
    const units = generateBoothUnits([cell(1, 0, 'double', prefix)], rule);
    return layoutMapBoothLabels(units, rule, { width: 1000, height: 1000 }, { ...defaultMapLabelStyle, mode: 'merged' },
      undefined, showPrefix).fixed[0];
  };
  assert.equal(layout('東', 'hyphenated').text, '東-01·02');
  assert.equal(layout('A', 'compact').text, 'A01·02');
  assert.equal(layout('가', 'compact', false).text, '01·02');
  const east = layout('東', 'hyphenated').fontSize;
  for (const prefix of ['𠀀', 'あ', '가', 'ㄱ', '々', '〆']) assert.equal(layout(prefix, 'hyphenated').fontSize, east);
  near(east, .78 * .86 * 60 / (1.05 + .46 + .68 * 4 + .42));
  assert.ok(layout('I', 'hyphenated').fontSize > east);
});

test('matrix, mixed batch edits, and reverse reserve both numbers including the final safe value', () => {
  const plan = planBoothMatrix(empty, matrix, makeId);
  assert.deepEqual(plan.previewUnits.map(u => u.code), ['A-01', 'A-02', 'A-03', 'A-04', 'A-05', 'A-06']);
  assert.throws(() => planBoothMatrix(empty, { ...matrix, startNumber: max - 4 }, makeId), /末尾编号/);
  assert.deepEqual(planBoothMatrix(empty, { ...matrix, columns: 1, startNumber: max - 1 }, makeId).previewUnits.map(u => u.number), [max - 1, max]);
  const reversed = planBoothNumberReverse(plan.value, plan.value.cells.map(c => c.id));
  assert.deepEqual(reversed.value.cells.map(c => c.number), [5, 3, 1]);
  const cells = [cell(3, 0), cell(1, .2, 'single'), cell(6, .4)];
  const ids = cells.map(c => c.id);
  const edits = planBoothEdits({ ...empty, cells }, ids, { startNumber: 10 });
  assert.deepEqual(edits.value.cells.map(c => c.number), [11, 10, 13]);
  assert.deepEqual(planBoothEdits({ ...empty, cells }, ids, { startNumber: 7, shape: 'vertical' }).value.cells.map(c => c.number), [9, 7, 11]);
  assert.throws(() => planBoothEdits({ ...empty, cells }, ids, { startNumber: max - 3 }), { code: 'INVALID_INTEGER' });
  const collision = [cell(1), cell(3, .2, 'single'), cell(4, .4, 'single')];
  assert.throws(() => planBoothNumberReverse({ ...empty, cells: collision }, ['A-1', 'A-3']), { code: 'DUPLICATE_BOOTH_CODE' });
  assert.deepEqual(collision.map(c => c.number), [1, 3, 4]);
});

test('increment pattern and placement check every occupied number in both directions', () => {
  const cells = [cell(1, .2), cell(3, .3), cell(5, .4)];
  const selectedIds = cells.map(c => c.id);
  const pattern = analyzeMapPattern(cells, numbering).pattern!;
  assert.equal(pattern.numberStep, 2);
  assert.equal(analyzeMapPattern([...cells].reverse(), numbering).pattern?.numberStep, -2);
  assert.equal(analyzeMapPattern([cells[0], cell(3, .3, 'single'), cells[2]], numbering).issue, 'numbering');
  assert.equal(extrapolateMapPattern(pattern, 'next', cells, numbering)?.number, 7);
  const occupied = [...cells, cell(8, .8, 'single')];
  assert.equal(extrapolateMapPattern(pattern, 'next', occupied, numbering), null);
  const fill = (existing: BoothCell[]) => planMapPatternFill({ cells: existing, selectedIds, numbering, makeId, delta: { x: -.21, y: 0 } });
  assert.deepEqual(fill(cells).map(c => c.number), [7, 9]);
  assert.deepEqual(fill(occupied), []);
  assert.equal(nextMapBoothNumber(occupied, 'Ａ', 1, numbering), 7);
  assert.equal(nextMapBoothNumber(occupied, 'A', 1, numbering, 'double'), 9);
  assert.equal(nextMapBoothNumber([], 'A', max, numbering, 'double'), null);
  assert.equal(nearestFreePatternCell(occupied, cell(2), 'free', undefined, numbering)?.number, 9);
});

test('paste, prefix merge, and group pattern fill retain complete increment pairs', () => {
  const cells = [cell(1), cell(4, .2, 'single')];
  let id = 0;
  assert.deepEqual(pasteMapBoothCells(cells, cells, () => makeId(id++), { x: .6, y: .6 }, numbering).map(c => c.number), [5, 7]);
  const target = cell(9, .4, 'double', '東');
  assert.deepEqual(mergeMapPrefixes([...cells, target], cells.map(c => c.id), '東', numbering).map(c => c.number), [11, 13, 9]);
  const nearMax = [cell(max - 1)];
  let calls = 0;
  assert.throws(() => pasteMapBoothCells(nearMax, cells, () => String(++calls), { x: .6, y: .6 }, numbering), { code: 'INVALID_INTEGER' });
  assert.equal(calls, 0);
  const grouped = ['A', 'B', 'C'].flatMap((prefix, i) => [cell(1, i * .2, 'double', prefix), cell(3, i * .2 + .07, 'single', prefix)]);
  const groups = ['A', 'B', 'C'].map(prefix => ({ id: prefix, name: prefix, cellIds: grouped.filter(c => c.prefix === prefix).map(c => c.id) }));
  const plan = planMapGroupPatternFill({ cells: grouped, groups, selectedGroupIds: groups.map(g => g.id), delta: { x: .2, y: 0 }, makeId, numbering });
  assert.deepEqual(generateBoothUnits(plan.cells, numbering).map(u => u.code), ['D-01', 'D-02', 'D-03']);
});
