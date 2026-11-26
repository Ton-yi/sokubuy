import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { generateBoothUnits } from '../src/domain/booths.ts';
import type { EventMapSnapshot } from '../src/domain/types.ts';
import {
  defaultFieldRouteArrowStyle,
  fieldRouteArrowColorLabel,
  hasFieldRouteArrowStyleOverride,
  isFieldRouteArrowStyleEqual,
  normalizeFieldRouteArrowColor,
  parseFieldRouteArrowStyle,
  parseFieldRouteArrowStyleOverride,
  resolveFieldRouteArrowStyle,
  updateFieldRouteArrowStyleOverride,
  type FieldRouteArrowStyle,
} from '../src/lib/field-route-arrow-style.ts';
import { readFileSync } from 'node:fs';
import {
  commitSavedFieldRoute,
  fieldRouteLibraryKeys,
  fieldRouteStyleFieldKey,
  patchFieldRouteStyleOverride,
  patchStoredFieldRouteStyleOverride,
  readFieldRouteLibrary,
  saveFieldRoute,
  updateFieldRouteStyleOverride,
  writeFieldRouteStyleOverride,
} from '../src/lib/field-route-library.ts';
import {
  fieldRouteArrowEndpoints,
  fieldRouteArrowMetrics,
  fieldRouteMapGeometry,
  fieldRouteSegmentShaft,
  fieldRouteSegmentShapes,
} from '../src/lib/field-route-map.ts';
import {
  FIELD_SETTINGS_SUBPAGES,
  FIELD_SETTINGS_SUBPAGE_TITLES,
  summarizeRouteArrowStyle,
} from '../src/lib/field-settings-presets.ts';

test('FieldRouteArrowStyle parsing preserves legacy stored objects and normalizes new fields', () => {
  const legacy = parseFieldRouteArrowStyle({ opacity: 65, width: 3.5, pattern: 'dashed', startOffset: 6, endOffset: 12 });
  assert.deepEqual(legacy, {
    ...defaultFieldRouteArrowStyle,
    opacity: 65,
    width: 3.5,
    pattern: 'dashed',
    startOffset: 6,
    endOffset: 12,
  });

  const normalized = parseFieldRouteArrowStyle({
    color: ' #AbC ',
    opacity: 140,
    width: 2.3,
    pattern: 'invalid',
    arrowHead: 'wide',
    startCap: 'square',
    startOffset: -5,
    endOffset: 15.6,
  });
  assert.deepEqual(normalized, {
    color: '#aabbcc',
    opacity: 100,
    width: 2.5,
    pattern: 'solid',
    arrowHead: 'wide',
    startCap: 'square',
    startOffset: 0,
    endOffset: 16,
  });

  assert.equal(normalizeFieldRouteArrowColor('red'), undefined);
  assert.equal(normalizeFieldRouteArrowColor('#12345g'), undefined);
  assert.equal(fieldRouteArrowColorLabel('#e52521'), '朱红');
  assert.equal(fieldRouteArrowColorLabel('#12ab34'), '#12AB34');
});

test('per-route styleOverride merges cleanly over account defaults and clears back to default', () => {
  const accountBase: FieldRouteArrowStyle = {
    ...defaultFieldRouteArrowStyle,
    color: '#2563eb',
    width: 3,
  };

  assert.equal(parseFieldRouteArrowStyleOverride({ color: 'invalid', arrowHead: 'triangle' }), undefined);

  const override1 = updateFieldRouteArrowStyleOverride(accountBase, undefined, { color: '#16a34a', startCap: 'circle' });
  assert.deepEqual(override1, { color: '#16a34a', startCap: 'circle' });
  assert.equal(hasFieldRouteArrowStyleOverride(override1), true);

  const resolved = resolveFieldRouteArrowStyle(accountBase, override1);
  assert.equal(resolved.color, '#16a34a');
  assert.equal(resolved.startCap, 'circle');
  assert.equal(resolved.width, 3);

  // Updating account default propagates to non-overridden fields while keeping overridden ones.
  const updatedAccountBase: FieldRouteArrowStyle = { ...accountBase, width: 4.5, pattern: 'dashed' };
  const resolvedAfterAccountChange = resolveFieldRouteArrowStyle(updatedAccountBase, override1);
  assert.equal(resolvedAfterAccountChange.color, '#16a34a');
  assert.equal(resolvedAfterAccountChange.width, 4.5);
  assert.equal(resolvedAfterAccountChange.pattern, 'dashed');

  // Setting overridden keys back to account defaults prunes them automatically.
  const override2 = updateFieldRouteArrowStyleOverride(accountBase, override1, { color: '#2563eb' });
  assert.deepEqual(override2, { startCap: 'circle' });
  const cleared = updateFieldRouteArrowStyleOverride(accountBase, override2, { startCap: 'none' });
  assert.equal(cleared, undefined);
  assert.equal(hasFieldRouteArrowStyleOverride(cleared), false);
  assert.equal(isFieldRouteArrowStyleEqual(resolveFieldRouteArrowStyle(accountBase, cleared), accountBase), true);
});

test('saved routes persist per-route styleOverride independently and reset cleanly', () => {
  const keys = fieldRouteLibraryKeys({ teamId: 't1', eventId: 'e1', userId: 'u1', eventDay: '2026-11-26' });
  const maps = new Set(['east']);
  const stops = [
    { mapId: 'east', boothId: 'b1', boothCode: 'A-01a', visited: false },
    { mapId: 'east', boothId: 'b2', boothCode: 'A-02a', visited: false },
  ];

  const base = saveFieldRoute({ routes: [], nextNumber: 1 }, {
    id: 'r1',
    name: '东馆冲刺',
    mapId: 'east',
    stops,
    styleOverride: { color: '#0d9488', arrowHead: 'wide', startCap: 'square' },
  }, maps);
  assert.ok(base);
  const withSecond = saveFieldRoute(base, { id: 'r2', name: '补买路线', mapId: 'east', stops }, maps);
  assert.ok(withSecond);

  const reloaded = readFieldRouteLibrary({ getItem: key => key === keys.saved ? JSON.stringify(withSecond) : null }, keys, maps);
  assert.deepEqual(reloaded.routes[0].styleOverride, { color: '#0d9488', arrowHead: 'wide', startCap: 'square' });
  assert.equal('styleOverride' in reloaded.routes[1], false);

  const updated = updateFieldRouteStyleOverride(reloaded, 'r2', { pattern: 'dashed', opacity: 85 });
  assert.ok(updated);
  assert.deepEqual(updated.routes[0].styleOverride, { color: '#0d9488', arrowHead: 'wide', startCap: 'square' });
  assert.deepEqual(updated.routes[1].styleOverride, { pattern: 'dashed', opacity: 85 });

  const reset = updateFieldRouteStyleOverride(updated, 'r1', undefined);
  assert.ok(reset);
  assert.equal('styleOverride' in reset.routes[0], false);
  assert.deepEqual(reset.routes[1].styleOverride, { pattern: 'dashed', opacity: 85 });
  assert.equal(updateFieldRouteStyleOverride(reset, 'missing', { color: '#2563eb' }), null);

  // Field-level patching merges against the latest saved route without clobbering concurrent edits.
  const tab1Saved = patchFieldRouteStyleOverride(reset, 'r1', defaultFieldRouteArrowStyle, { color: '#2563eb' });
  assert.ok(tab1Saved);
  const tab2Saved = patchFieldRouteStyleOverride(tab1Saved, 'r1', defaultFieldRouteArrowStyle, { width: 4 });
  assert.ok(tab2Saved);
  assert.deepEqual(tab2Saved.routes[0].styleOverride, { color: '#2563eb', width: 4 });
  const tab2ClearedColor = patchFieldRouteStyleOverride(tab2Saved, 'r1', defaultFieldRouteArrowStyle, { color: defaultFieldRouteArrowStyle.color });
  assert.ok(tab2ClearedColor);
  assert.deepEqual(tab2ClearedColor.routes[0].styleOverride, { width: 4 });

  // Saving an older draft that only renamed/reordered stops preserves newer style edits saved from another tab.
  const staleDraftSaved = saveFieldRoute(tab1Saved, {
    id: 'r1',
    name: '东馆冲刺线（改名）',
    mapId: 'east',
    stops,
    styleOverride: { color: '#0d9488' },
    stylePatch: {},
  }, maps);
  assert.ok(staleDraftSaved);
  assert.deepEqual(staleDraftSaved.routes[0].styleOverride, { color: '#2563eb' });

  // Saving a draft that modified only width merges with the newer color from another tab.
  const partialDraftSaved = saveFieldRoute(tab1Saved, {
    id: 'r1',
    name: '东馆冲刺线（改粗细）',
    mapId: 'east',
    stops,
    stylePatch: { width: 5 },
  }, maps);
  assert.ok(partialDraftSaved);
  assert.deepEqual(partialDraftSaved.routes[0].styleOverride, { color: '#2563eb', width: 5 });

  // An explicit reset inside the draft clears the stored override on save.
  const resetDraftSaved = saveFieldRoute(tab1Saved, {
    id: 'r1',
    name: '东馆冲刺线（恢复默认）',
    mapId: 'east',
    stops,
    stylePatch: {},
    styleReset: true,
  }, maps);
  assert.ok(resetDraftSaved);
  assert.equal('styleOverride' in resetDraftSaved.routes[0], false);

  // Per-field style storage keys isolate unrelated style writes and route content writes across tabs.
  const store = new Map<string, string>([[keys.saved, JSON.stringify({
    nextNumber: 2,
    routes: [{ id: 'r1', name: '原名', mapId: 'east', stops }],
  })]]);
  const memStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
  assert.equal(patchStoredFieldRouteStyleOverride(memStorage, keys, maps, 'r1', defaultFieldRouteArrowStyle, { color: '#2563eb' }), true);
  assert.equal(patchStoredFieldRouteStyleOverride(memStorage, keys, maps, 'r1', defaultFieldRouteArrowStyle, { width: 4.5 }), true);
  assert.ok(store.has(fieldRouteStyleFieldKey(keys, 'r1', 'color')));
  assert.ok(store.has(fieldRouteStyleFieldKey(keys, 'r1', 'width')));
  // Concurrent tab renames route content in keys.saved without touching per-field style keys.
  store.set(keys.saved, JSON.stringify({
    nextNumber: 2,
    routes: [{ id: 'r1', name: '并发改名后', mapId: 'east', stops }],
  }));
  const merged = readFieldRouteLibrary(memStorage, keys, maps);
  assert.equal(merged.routes[0].name, '并发改名后');
  assert.deepEqual(merged.routes[0].styleOverride, { color: '#2563eb', width: 4.5 });

  // Atomic draft commit rolls back style mutations if writing keys.saved throws (e.g. quota exceeded).
  const snapshotBeforeQuota = new Map(store);
  const quotaStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === keys.saved) throw new Error('QuotaExceededError');
      store.set(key, value);
    },
    removeItem: (key: string) => { store.delete(key); },
  };
  assert.equal(commitSavedFieldRoute(quotaStorage, keys, maps, {
    id: 'r1',
    name: '超限未保存',
    mapId: 'east',
    stops,
    stylePatch: { color: '#16a34a' },
  }), false);
  assert.deepEqual(store, snapshotBeforeQuota);

  assert.equal(writeFieldRouteStyleOverride(memStorage, keys, maps, 'r1', undefined), true);
  const afterReset = readFieldRouteLibrary(memStorage, keys, maps);
  assert.equal('styleOverride' in afterReset.routes[0], false);

  // Day-scoped reset suppresses undated style overrides without reviving old undated fields.
  const undatedKeys = fieldRouteLibraryKeys({ teamId: 't1', eventId: 'e1', userId: 'u1', eventDay: null });
  const datedStore = new Map<string, string>([
    [undatedKeys.saved, JSON.stringify({ nextNumber: 2, routes: [{ id: 'r-day', name: '跨日路线', mapId: 'east', stops }] })],
    [fieldRouteStyleFieldKey(undatedKeys, 'r-day', 'width'), '5'],
  ]);
  const datedStorage = {
    getItem: (key: string) => datedStore.get(key) ?? null,
    setItem: (key: string, value: string) => { datedStore.set(key, value); },
    removeItem: (key: string) => { datedStore.delete(key); },
  };
  assert.deepEqual(readFieldRouteLibrary(datedStorage, keys, maps).routes[0].styleOverride, { width: 5 });
  assert.equal(writeFieldRouteStyleOverride(datedStorage, keys, maps, 'r-day', undefined), true);
  assert.equal('styleOverride' in readFieldRouteLibrary(datedStorage, keys, maps).routes[0], false);
  assert.equal(patchStoredFieldRouteStyleOverride(datedStorage, keys, maps, 'r-day', defaultFieldRouteArrowStyle, { color: '#16a34a' }), true);
  assert.deepEqual(readFieldRouteLibrary(datedStorage, keys, maps).routes[0].styleOverride, { color: '#16a34a' });

  // Saving a width-only draft patch preserves untouched legacy inline styleOverride fields.
  const inlineStore = new Map<string, string>([
    [keys.saved, JSON.stringify({
      nextNumber: 2,
      routes: [{ id: 'r-inline', name: '旧内联路线', mapId: 'east', stops, styleOverride: { color: '#2563eb' } }],
    })],
  ]);
  const inlineStorage = {
    getItem: (key: string) => inlineStore.get(key) ?? null,
    setItem: (key: string, value: string) => { inlineStore.set(key, value); },
    removeItem: (key: string) => { inlineStore.delete(key); },
  };
  assert.equal(commitSavedFieldRoute(inlineStorage, keys, maps, {
    id: 'r-inline',
    name: '旧内联路线（加粗）',
    mapId: 'east',
    stops,
    stylePatch: { width: 4 },
  }), true);
  assert.deepEqual(readFieldRouteLibrary(inlineStorage, keys, maps).routes[0].styleOverride, { color: '#2563eb', width: 4 });

  // Single-route style patch on a 210-route library does O(1) storage reads (does not scan unrelated routes).
  const largeRoutes = Array.from({ length: 210 }, (_, idx) => ({ id: `r-${idx}`, name: `路线${idx + 1}`, mapId: 'east', stops }));
  const largeStore = new Map<string, string>([[keys.saved, JSON.stringify({ nextNumber: 211, routes: largeRoutes })]]);
  let getItemCalls = 0;
  const countedStorage = {
    getItem: (key: string) => { getItemCalls += 1; return largeStore.get(key) ?? null; },
    setItem: (key: string, value: string) => { largeStore.set(key, value); },
    removeItem: (key: string) => { largeStore.delete(key); },
  };
  assert.equal(patchStoredFieldRouteStyleOverride(countedStorage, keys, maps, 'r-0', defaultFieldRouteArrowStyle, { width: 3.5 }), true);
  assert.ok(getItemCalls <= 5, `expected O(1) getItem calls for single-route patch, got ${getItemCalls}`);
});

test('short segments scale arrowheads and start caps proportionally so tips land strictly on target', () => {
  const split = { x: 0.125, y: 0.125, width: 0.25, height: 0.25 };
  const units = generateBoothUnits([
    { id: 'split', prefix: 'A', number: 1, split: 'double', splitDirection: 'diagonal', geometry: split },
    { id: 'far', prefix: 'A', number: 2, split: 'single', geometry: { x: 0.7, y: 0.125, width: 0.15, height: 0.25 } },
  ], { format: 'hyphenated', numberWidth: 2 });
  const [firstHalf, secondHalf, far] = units;
  const canvas = { width: 1000, height: 800 };

  const boldStyle: FieldRouteArrowStyle = {
    color: '#7c3aed',
    opacity: 90,
    width: 6,
    pattern: 'dashed',
    arrowHead: 'wide',
    startCap: 'square',
    startOffset: 30,
    endOffset: 30,
  };
  const metrics = fieldRouteArrowMetrics(boldStyle);
  assert.ok(metrics.arrowWidthPixels > metrics.baseArrowPixels);
  assert.ok(metrics.capPixels > boldStyle.width);

  // Adjacent split halves stay oriented in the original direction.
  const [tightSegment] = fieldRouteMapGeometry(units, undefined, [{ boothCode: firstHalf.code }, { boothCode: secondHalf.code }]).segments;
  const tightEndpoints = fieldRouteArrowEndpoints(tightSegment, canvas, 1, boldStyle, metrics.minArrowPixels);
  const tightShaft = fieldRouteSegmentShaft(tightEndpoints, canvas, 1, boldStyle);
  const originalDx = (tightEndpoints.to.x - tightEndpoints.from.x) * canvas.width;
  const originalDy = (tightEndpoints.to.y - tightEndpoints.from.y) * canvas.height;
  const shaftDx = tightShaft.x2 - tightShaft.x1;
  const shaftDy = tightShaft.y2 - tightShaft.y1;
  assert.ok(shaftDx * originalDx + shaftDy * originalDy > 0, 'trimmed shaft must stay oriented along the segment');

  // Extreme short 4px horizontal segment with width 6: arrowhead tip MUST land strictly at x = 104 (never overshoot)
  // and every arrowhead / start-cap vertex MUST remain within [100, 104].
  const shortEndpoints = { from: { x: 0.1, y: 0.5 }, to: { x: 0.104, y: 0.5 } };
  for (const arrowHead of ['standard', 'wide'] as const) {
    for (const startCap of ['none', 'circle', 'square'] as const) {
      const shapes = fieldRouteSegmentShapes(shortEndpoints, canvas, 1, { width: 6, arrowHead, startCap });
      assert.ok(shapes);
      assert.ok(shapes.fit < 1, '4px segment must scale markers down');
      assert.ok(Math.abs(shapes.tip.x - 104) < 1e-6);
      assert.ok(Math.abs(shapes.tip.y - 400) < 1e-6);
      assert.ok(shapes.arrowHeadPath);
      const coords = [...shapes.arrowHeadPath.matchAll(/([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)/g)]
        .map(([, x, y]) => ({ x: Number(x), y: Number(y) }));
      assert.ok(coords.some(pt => Math.abs(pt.x - 104) < 1e-2 && Math.abs(pt.y - 400) < 1e-2), 'tip lands on target');
      for (const pt of coords) {
        assert.ok(pt.x >= 100 - 1e-2 && pt.x <= 104 + 1e-2, `arrowhead x=${pt.x} must stay within [100, 104]`);
      }
      if (shapes.startCap?.kind === 'circle') {
        assert.ok(shapes.startCap.cx - shapes.startCap.r >= 100 - 1e-3);
        assert.ok(shapes.startCap.cx + shapes.startCap.r <= 104 + 1e-3);
      } else if (shapes.startCap?.kind === 'square') {
        const sqX = shapes.startCap.points.split(' ').map(pair => Number(pair.split(',')[0]));
        for (const x of sqX) assert.ok(x >= 100 - 1e-2 && x <= 104 + 1e-2);
      }
      assert.ok(shapes.x1 >= 100 - 1e-3 && shapes.x2 <= 104 + 1e-3 && shapes.x1 <= shapes.x2 + 1e-3);
    }
  }

  // With no arrowhead and no start cap, shaft matches endpoints directly and honors tight booth gaps.
  const plainStyle: FieldRouteArrowStyle = { ...defaultFieldRouteArrowStyle, width: 6, arrowHead: 'none', startCap: 'none', startOffset: 2, endOffset: 2 };
  const [farSegment] = fieldRouteMapGeometry(units, undefined, [{ boothCode: secondHalf.code }, { boothCode: far.code }]).segments;
  const farEndpoints = fieldRouteArrowEndpoints(farSegment, canvas, 1, plainStyle, fieldRouteArrowMetrics(plainStyle).minArrowPixels);
  const farShaft = fieldRouteSegmentShaft(farEndpoints, canvas, 1, plainStyle);
  assert.ok(Math.abs(farShaft.x1 - farEndpoints.from.x * canvas.width) < 1e-8);
  assert.ok(Math.abs(farShaft.x2 - farEndpoints.to.x * canvas.width) < 1e-8);

  // 18px gap between two booths with width=6, no arrowhead, no start cap, 2px offsets => exact 2px gaps (14px shaft).
  const closeBooths = generateBoothUnits([
    { id: 'c1', prefix: 'C', number: 1, split: 'single', geometry: { x: 0.1, y: 0.2, width: 0.1, height: 0.2 } },
    { id: 'c2', prefix: 'C', number: 2, split: 'single', geometry: { x: 0.218, y: 0.2, width: 0.1, height: 0.2 } },
  ], { format: 'hyphenated', numberWidth: 2 });
  const [closeSegment] = fieldRouteMapGeometry(closeBooths, undefined, [{ boothCode: 'C-01' }, { boothCode: 'C-02' }]).segments;
  const closeEndpoints = fieldRouteArrowEndpoints(closeSegment, canvas, 1, plainStyle, fieldRouteArrowMetrics(plainStyle).minArrowPixels);
  assert.ok(Math.abs((closeEndpoints.from.x - 0.2) * canvas.width - 2) < 1e-6);
  assert.ok(Math.abs((0.218 - closeEndpoints.to.x) * canvas.width - 2) < 1e-6);
});

test('route style settings subpage metadata and summary reflect all properties', () => {
  assert.ok(FIELD_SETTINGS_SUBPAGES.includes('route-style'));
  assert.equal(FIELD_SETTINGS_SUBPAGE_TITLES['route-style'], '默认路线样式');
  assert.equal(summarizeRouteArrowStyle(defaultFieldRouteArrowStyle), '实线 · 2 px · 40% · 标准箭头');
  assert.equal(summarizeRouteArrowStyle({
    ...defaultFieldRouteArrowStyle,
    pattern: 'dashed',
    width: 3.5,
    opacity: 80,
    arrowHead: 'wide',
    startCap: 'circle',
  }), '虚线 · 3.5 px · 80% · 宽大箭头 · 圆形起点');
});

test('FieldMapCanvas and FieldRouteArrowSettings render custom route styles and expandable title capsule', async () => {
  const units = generateBoothUnits([
    { id: 'a1', prefix: 'A', number: 1, split: 'single', geometry: { x: 0.1, y: 0.2, width: 0.12, height: 0.16 } },
    { id: 'a2', prefix: 'A', number: 2, split: 'single', geometry: { x: 0.6, y: 0.2, width: 0.12, height: 0.16 } },
  ], { format: 'hyphenated', numberWidth: 2 });
  const map: EventMapSnapshot = {
    id: 'map-1',
    eventId: 'event-1',
    hallId: 'hall-1',
    templateId: 'template-1',
    templateVersionId: 'version-1',
    name: '东1厅',
    createdAt: '2026-11-26T00:00:00.000Z',
    numbering: { format: 'hyphenated', numberWidth: 2 },
    units,
  };

  const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  try {
    const { default: FieldMapCanvas } = await server.ssrLoadModule('/src/components/FieldMapCanvas.tsx') as typeof import('../src/components/FieldMapCanvas.tsx');
    const { default: FieldRouteArrowSettings, FieldRouteArrowPreview } = await server.ssrLoadModule('/src/components/FieldRouteArrowSettings.tsx') as typeof import('../src/components/FieldRouteArrowSettings.tsx');

    const customStyle: FieldRouteArrowStyle = {
      color: '#2563eb',
      opacity: 75,
      width: 3.5,
      pattern: 'dashed',
      arrowHead: 'wide',
      startCap: 'circle',
      startOffset: 6,
      endOffset: 10,
    };

    const canvasMarkup = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map,
      zoom: 1,
      labelScale: 1,
      published: true,
      tone: () => 'empty',
      requestCount: () => 0,
      open() {},
      route: {
        stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }],
        currentIndex: 0,
        arrowStyle: customStyle,
      },
    }));
    assert.match(canvasMarkup, /data-field-route-color="#2563eb"/);
    assert.match(canvasMarkup, /data-field-route-head="wide"/);
    assert.match(canvasMarkup, /data-field-route-start-cap="circle"/);
    assert.match(canvasMarkup, /stroke="#2563eb"/);
    assert.match(canvasMarkup, /stroke-dasharray="/);
    assert.match(canvasMarkup, /<circle data-field-route-start-cap="circle"[^>]*fill="#2563eb"/);
    assert.match(canvasMarkup, /<path data-field-route-head-shape="wide"[^>]*fill="#2563eb"/);

    const noHeadSquareMarkup = renderToStaticMarkup(createElement(FieldMapCanvas, {
      map,
      zoom: 1,
      labelScale: 1,
      published: true,
      tone: () => 'empty',
      requestCount: () => 0,
      open() {},
      route: {
        stops: [{ boothCode: 'A-01' }, { boothCode: 'A-02' }],
        arrowStyle: { ...customStyle, arrowHead: 'none', startCap: 'square', pattern: 'solid' },
      },
    }));
    assert.match(noHeadSquareMarkup, /<polygon data-field-route-start-cap="square"[^>]*fill="#2563eb"/);
    assert.doesNotMatch(noHeadSquareMarkup, /data-field-route-head-shape=/);
    assert.doesNotMatch(noHeadSquareMarkup, /stroke-dasharray=/);

    const collapsedCapsule = renderToStaticMarkup(createElement(FieldRouteArrowSettings, {
      routeName: '东馆1号路线',
      progress: 'A-01 · 1 / 2',
      editable: true,
      open: false,
      onOpenChange() {},
      value: defaultFieldRouteArrowStyle,
      hasOverride: false,
      onPatch() {},
      onResetOverride() {},
    }));
    assert.match(collapsedCapsule, /<button[^>]*class="live-field-route-map-title"[^>]*aria-expanded="false"/);
    assert.doesNotMatch(collapsedCapsule, />箭头样式</);
    assert.match(collapsedCapsule, /class="field-route-arrow-settings__collapse"[^>]*aria-hidden="true"[^>]*inert=""/);
    assert.match(collapsedCapsule, /跟随默认/);
    assert.match(collapsedCapsule, /aria-label="恢复跟随个人默认"[^>]*disabled=""[^>]*><svg[^>]*>[\s\S]*<\/svg>恢复默认/);

    const expandedCapsule = renderToStaticMarkup(createElement(FieldRouteArrowSettings, {
      routeName: '东馆1号路线',
      progress: 'A-01 · 1 / 2',
      practice: true,
      editable: true,
      open: true,
      onOpenChange() {},
      value: customStyle,
      hasOverride: true,
      saveNotice: '此设备暂时无法保存路线样式，当前调整仅在本次查看生效。',
      onPatch() {},
      onResetOverride() {},
    }));
    assert.match(expandedCapsule, /<button[^>]*class="live-field-route-map-title"[^>]*aria-expanded="true"/);
    assert.match(expandedCapsule, /演练 · A-01 · 1 \/ 2/);
    assert.match(expandedCapsule, /class="field-route-arrow-settings__collapse"[^>]*data-open="true"/);
    assert.doesNotMatch(expandedCapsule, /class="field-route-arrow-settings__collapse"[^>]*inert/);
    assert.match(expandedCapsule, /已自定义/);
    assert.match(expandedCapsule, /此设备暂时无法保存路线样式，当前调整仅在本次查看生效。/);
    assert.doesNotMatch(expandedCapsule, /aria-label="恢复跟随个人默认"[^>]*disabled=""/);

    const previewMarkup = renderToStaticMarkup(createElement(FieldRouteArrowPreview, { style: customStyle }));
    assert.match(previewMarkup, /data-field-route-preview-layer=""/);
    assert.match(previewMarkup, /data-field-route-color="#2563eb"/);
    assert.match(previewMarkup, /<circle data-field-route-start-cap="circle"[^>]*fill="#2563eb"/);

    // Ensure route title text truncation rules stay scoped to the text wrapper so the indicator dot stays visible.
    const liveCss = readFileSync(new URL('../src/components/live-field-page.css', import.meta.url), 'utf8');
    assert.match(liveCss, /\.live-field-route-map-title > div :is\(strong,span\)/);
    assert.doesNotMatch(liveCss, /\.live-field-route-map-title :is\(strong,span\)/);
  } finally {
    await server.close();
  }
});
