import assert from 'node:assert/strict';
import test from 'node:test';
import { generateBoothUnits, hitTestBooth } from '../src/domain/booths.ts';
import {
  countSplitBoothLabels, defaultMapLabelStyle, layoutMapBoothLabels, validMapCellLabelStyle, validMapLabelStyle,
} from '../src/domain/map-label-style.ts';
import type { BoothCell, EventMapSnapshot, NumberingRule } from '../src/domain/types.ts';

const numbering: NumberingRule = { format: 'hyphenated', numberWidth: 2 };
const canvas = { width: 1000, height: 800 };
const geometry = { x: .1, y: .2, width: .12, height: .1 };
const cell: BoothCell = { id: 'a', prefix: 'A', number: 7, split: 'double', splitDirection: 'vertical', geometry };

test('merged labels group only by main cell and preserve exact split hit regions', () => {
  for (const splitDirection of ['vertical', 'horizontal', 'diagonal', 'anti-diagonal'] as const) {
    for (const splitReversed of [false, true]) {
      const cells: BoothCell[] = [
        { ...cell, splitDirection, splitReversed },
        { ...cell, id: 'b', prefix: 'B', split: 'single', geometry: { ...geometry, x: .3 } },
      ];
      const units = generateBoothUnits(cells, numbering);
      const map: EventMapSnapshot = { id: 'map', eventId: 'event', hallId: 'hall', templateId: 'template', templateVersionId: 'version',
        name: 'Test', createdAt: '', units, numbering };
      const layout = layoutMapBoothLabels(units, numbering, canvas, defaultMapLabelStyle);

      assert.deepEqual(layout.fixed.map(label => label.text), ['B-07']);
      assert.equal(layout.auto.length, 1);
      const pair = layout.auto[0];
      assert.equal(pair.merged.text, 'A-07');
      assert.ok(Math.abs(pair.merged.x - 160) < 1e-9);
      assert.ok(Math.abs(pair.merged.y - 200) < 1e-9);
      assert.deepEqual(pair.separated.map(label => label.text), ['A-07a', 'A-07b']);
      for (const label of pair.separated) {
        assert.equal(hitTestBooth(map, { x: label.x / canvas.width, y: label.y / canvas.height })?.code, label.text);
      }
    }
  }
});

test('prefix, size and mode can be overridden independently and work on displayed code only', () => {
  const units = generateBoothUnits([cell], numbering);
  const base = layoutMapBoothLabels(units, numbering, canvas, defaultMapLabelStyle).auto[0];
  const shorter = layoutMapBoothLabels(units, numbering, canvas, { ...defaultMapLabelStyle, showPrefix: false }).auto[0];
  assert.equal(shorter.merged.text, '07');
  assert.deepEqual(shorter.separated.map(label => label.text), ['07a', '07b']);
  assert.ok(shorter.merged.fontSize > base.merged.fontSize);
  assert.ok(shorter.separated[0].fontSize > base.separated[0].fontSize);

  const fontOnly = layoutMapBoothLabels(units, numbering, canvas,
    { ...defaultMapLabelStyle, showPrefix: false, mode: 'merged' }, { a: { fontScale: 1.2 } });
  assert.equal(fontOnly.fixed[0].text, '07');
  assert.ok(fontOnly.fixed[0].fontSize > shorter.merged.fontSize);
  assert.equal(fontOnly.auto.length, 0);
  const largeFont = (fontScale: number) => layoutMapBoothLabels(units, numbering, canvas,
    { ...defaultMapLabelStyle, mode: 'merged', fontScale }).fixed[0].fontSize;
  assert.ok(largeFont(2) > largeFont(1.8));
  assert.ok(largeFont(1.8) > largeFont(1.5));

  const changedTemplate = layoutMapBoothLabels(units, numbering, canvas,
    { ...defaultMapLabelStyle, showPrefix: true, mode: 'split' }, { a: { showPrefix: false, fontScale: 1.2 } });
  assert.deepEqual(changedTemplate.fixed.map(label => label.text), ['07a', '07b']);

  const cleared = layoutMapBoothLabels(units, numbering, canvas, { ...defaultMapLabelStyle, mode: 'split' }, { a: {} });
  assert.deepEqual(cleared.fixed.map(label => label.text), ['A-07a', 'A-07b']);
});

test('ordinary single booths and genuine joined tasks have one label in all modes', () => {
  const [single] = generateBoothUnits([{ ...cell, split: 'single' }], numbering);
  const joined = { ...single, suffix: 'ab', code: 'A-07ab' };
  for (const mode of ['auto', 'merged', 'split'] as const) {
    const style = { ...defaultMapLabelStyle, showPrefix: false, mode };
    assert.deepEqual(layoutMapBoothLabels([single], numbering, canvas, style).fixed.map(label => label.text), ['07']);
    assert.deepEqual(layoutMapBoothLabels([joined], numbering, canvas, style).fixed.map(label => label.text), ['07ab']);
  }
});

test('a personal map override changes display only and takes precedence over both template and cell settings', () => {
  const single = { ...cell, id: 'b', prefix: 'B', number: 8, split: 'single', geometry: { ...geometry, x: .3 } } as const;
  const units = generateBoothUnits([cell, single], numbering);
  const template = { ...defaultMapLabelStyle, showPrefix: false, mode: 'merged' } as const;
  const cellStyles = { a: { showPrefix: true, mode: 'split', fontScale: 1.5 } } as const;
  const render = (override?: boolean) => layoutMapBoothLabels(units, numbering, canvas, template, cellStyles, override).fixed;

  assert.deepEqual(render().map(label => label.text), ['A-07a', 'A-07b', '08']);
  assert.deepEqual(render(true).map(label => label.text), ['A-07a', 'A-07b', 'B-08']);
  assert.deepEqual(render(false).map(label => label.text), ['07a', '07b', '08']);
  assert.deepEqual(render(false).map(label => label.code), units.map(unit => unit.code));
  assert.equal(render(true)[0].fontSize, render()[0].fontSize);
  assert.equal(template.showPrefix, false);
  assert.equal(cellStyles.a.showPrefix, true);
});

test('auto split checks readability and uses hysteresis on both zoom and screen-space size', () => {
  const wide = { ...cell, geometry: { ...geometry, width: .2 } };
  const narrow = { ...cell, id: 'b', prefix: 'あ', geometry: { ...geometry, x: .5, width: .03 } };
  const layout = layoutMapBoothLabels(generateBoothUnits([wide, narrow], numbering), numbering, canvas, defaultMapLabelStyle);
  const { auto } = layout, threshold = defaultMapLabelStyle.splitZoom;
  assert.deepEqual(auto.map(pair => pair.cellId), ['a', 'b']);
  const wideScale = auto[0].minPixelsPerUnit, narrowScale = auto[1].minPixelsPerUnit;
  const count = (previous: number, zoom: number, scale: number) => countSplitBoothLabels(auto, previous, zoom, threshold, scale);
  assert.equal(count(0, threshold * .99, narrowScale), 0);
  assert.equal(count(0, threshold, wideScale * .99), 0);
  assert.equal(count(0, threshold, wideScale), 1);
  assert.equal(count(1, threshold * .99, wideScale * .99), 1);
  assert.equal(count(1, threshold, wideScale * .91), 1);
  assert.equal(count(1, threshold, wideScale * .89), 0);
  assert.equal(count(1, threshold * .89, narrowScale), 0);
  assert.equal(count(1, threshold, narrowScale), 2);
  assert.equal(count(2, threshold, narrowScale * .89), 1);
  assert.ok(auto.every(pair => pair.separated.every(label => label.fontSize * pair.minPixelsPerUnit >= 10 - 1e-9)));
});

test('display style validation distinguishes complete template settings from sparse cell overrides', () => {
  assert.ok(validMapLabelStyle(defaultMapLabelStyle));
  assert.ok(validMapLabelStyle({ showPrefix: false, mode: 'merged', fontScale: .5, splitZoom: 4 }));
  assert.ok(!validMapLabelStyle({ ...defaultMapLabelStyle, splitZoom: NaN }));
  assert.ok(!validMapLabelStyle({ ...defaultMapLabelStyle, fontScale: Infinity }));
  assert.ok(!validMapLabelStyle({ ...defaultMapLabelStyle, threshold: 2 }));
  assert.ok(!validMapLabelStyle({ fontScale: 1.2 }));
  assert.ok(validMapCellLabelStyle({ fontScale: 1.2 }));
  assert.ok(validMapCellLabelStyle({}));
  assert.ok(!validMapCellLabelStyle({ showPrefix: undefined }));
  assert.ok(!validMapCellLabelStyle({ splitZoom: 2 }));
});
