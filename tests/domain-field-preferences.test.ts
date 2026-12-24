import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';
import { FIELD_MAP_COLORS, resolveFieldMapHighlight, type FieldMapHighlightRule } from '../src/lib/field-map-preferences.ts';

test('booth detail order preserves valid saved sections and restores missing sections once', () => {
  const defaults = ['goods', 'purchase', 'notes', 'images', 'comments', 'deferral'];
  assert.deepEqual(parseFieldPreferences({}, 1).detailOrder, defaults);
  const value = parseFieldPreferences({ detailOrder: ['comments', 'unknown', 'goods', 'comments', null] });
  assert.deepEqual(value.detailOrder, ['comments', 'goods', 'purchase', 'notes', 'images', 'deferral']);
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(value))).detailOrder, value.detailOrder);
});

test('detail section visibility survives sorting, older profiles, and future or repeated keys', () => {
  const original = parseFieldPreferences({ detailOrder: ['images', 'purchase'] }, 1);
  assert.deepEqual(original.hiddenDetailSections, []);
  const stored = parseFieldPreferences({ ...original, hiddenDetailSections: ['goods', 'future', 'goods', false, 'purchase'] });
  assert.deepEqual(stored.hiddenDetailSections, ['goods', 'purchase']);
  assert.deepEqual(stored.detailOrder, original.detailOrder);
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(stored))).hiddenDetailSections, ['goods', 'purchase']);
  assert.deepEqual(parseFieldPreferences({ hiddenDetailSections: original.detailOrder }).hiddenDetailSections, original.detailOrder);
});

test('the map tab uses a hold for deferral so double tap can switch maps', () => {
  const map = parseFieldPreferences({ deferral: { trigger: { tab: 'map', gesture: 'double' } } });
  const tasks = parseFieldPreferences({ deferral: { trigger: { tab: 'tasks', gesture: 'double' } } });
  assert.deepEqual(map.deferral.trigger, { tab: 'map', gesture: 'hold' });
  assert.deepEqual(tasks.deferral.trigger, { tab: 'tasks', gesture: 'double' });
});

test('older profiles receive the default map gestures and highlight order', () => {
  const { map } = parseFieldPreferences({ rotate: false }, 1);
  assert.deepEqual(map.gestures, { double: 'focus-todo', hold: 'catalog-images' });
  assert.deepEqual(map.highlights.map(entry => entry.rule), [
    'teammate', 'focused', 'route-current', 'previous', 'route-next', 'deferred', 'normal', 'high', 'low', 'completed', 'incomplete',
  ]);
  assert.equal(Object.keys(FIELD_MAP_COLORS).length, 12);
  assert.equal(map.backgroundOpacity, 100);
  assert.equal(map.boothPrefix, 'template');
  assert.equal(map.mapControlsCorner, 'bottom-right');
  assert.equal(map.routeNavLowCorner, 'bottom-right');
  assert.equal(map.routeNavMiddlePlacement, 'sheet');
});

test('personal map prefix settings survive reload and use the template by default', () => {
  for (const boothPrefix of ['template', 'show', 'hide'] as const) {
    const value = parseFieldPreferences({ map: { boothPrefix, backgroundOpacity: 50 } });
    assert.equal(value.map.boothPrefix, boothPrefix);
    assert.equal(value.map.backgroundOpacity, 50);
    assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(value))), value);
  }
  assert.equal(parseFieldPreferences({ map: { boothPrefix: true } }).map.boothPrefix, 'template');
});

test('personal map sheet height defaults on old profiles and round-trips a bounded integer percentage', () => {
  assert.equal(defaultFieldPreferences().map.mapSheetMiddlePercent, 42);
  for (const version of [1, 2, 3] as const) {
    const legacy = parseFieldPreferences({ map: { boothPrefix: 'hide' } }, version);
    assert.equal(legacy.map.mapSheetMiddlePercent, 42);
    assert.equal(legacy.map.boothPrefix, 'hide');
  }
  for (const [saved, expected] of [[25, 25], [42, 42], [75, 75], [52.7, 53], [-8, 25], [100, 75]]) {
    const value = parseFieldPreferences({ map: { mapSheetMiddlePercent: saved } });
    assert.equal(value.map.mapSheetMiddlePercent, expected);
    assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(value))), value);
  }
  for (const invalid of ['50', null, NaN, Infinity, true]) {
    assert.equal(parseFieldPreferences({ map: { mapSheetMiddlePercent: invalid } }).map.mapSheetMiddlePercent, 42);
  }
});

test('map sheet drag mode defaults to snap on old profiles and persists free mode safely', () => {
  assert.equal(defaultFieldPreferences().map.sheetDragMode, 'snap');
  for (const version of [1, 2, 3] as const) {
    const legacy = parseFieldPreferences({ map: { backgroundOpacity: 80 } }, version);
    assert.equal(legacy.map.sheetDragMode, 'snap');
    assert.equal(legacy.map.backgroundOpacity, 80);
  }
  for (const sheetDragMode of ['snap', 'free'] as const) {
    const value = parseFieldPreferences({ map: { sheetDragMode } });
    assert.equal(value.map.sheetDragMode, sheetDragMode);
    assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(value))), value);
  }
  for (const invalid of ['floating', null, true, 123, '']) {
    assert.equal(parseFieldPreferences({ map: { sheetDragMode: invalid } }).map.sheetDragMode, 'snap');
  }
});

test('map gestures, color, opacity and highlight precedence survive reload with invalid entries repaired', () => {
  const value = parseFieldPreferences({ map: {
    gestures: { single: 'mark', double: 'mark-chat', hold: 'focus-comparison' },
    highlights: [
      { rule: 'completed', color: 'blue', opacity: 0 },
      { rule: 'focused', color: 'rose', opacity: 32.4 },
      { rule: 'focused', color: 'red', opacity: 100 },
      { rule: 'unknown', color: 'green', opacity: 999 },
      { rule: 'teammate', color: 'constructor', opacity: -20 },
    ],
    backgroundOpacity: 52, showZoomButtons: false,
  } });
  assert.deepEqual(value.map.gestures, { double: 'mark-chat', hold: 'focus-comparison' });
  assert.deepEqual(value.map.highlights.slice(0, 3), [
    { rule: 'completed', color: 'blue', opacity: 0 },
    { rule: 'focused', color: 'rose', opacity: 32 },
    { rule: 'teammate', color: 'rose', opacity: 0 },
  ]);
  assert.equal(value.map.highlights.length, 11);
  assert.equal(value.map.backgroundOpacity, 52);
  assert.equal(value.map.showZoomButtons, false);
  assert.equal(parseFieldPreferences({ map: { backgroundOpacity: 52 } }).map.showZoomButtons, true);
  assert.equal(parseFieldPreferences({ map: { showZoomButtons: 'false' } }).map.showZoomButtons, true);
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(value))), value);

  const matching = new Set<FieldMapHighlightRule>(['completed', 'focused', 'teammate']);
  assert.deepEqual(resolveFieldMapHighlight(value.map, matching), { color: FIELD_MAP_COLORS.rose.hex, opacity: .32 });
  assert.equal(resolveFieldMapHighlight(value.map, new Set(['completed'])), undefined);

  const reordered = parseFieldPreferences({ map: { highlights: [
    { rule: 'completed', color: 'blue', opacity: 75 },
    { rule: 'focused', color: 'rose', opacity: 100 },
  ] } });
  assert.deepEqual(resolveFieldMapHighlight(reordered.map, matching), { color: FIELD_MAP_COLORS.blue.hex, opacity: .75 });
});

test('task multi-select gestures survive reloading saved preferences', () => {
  const value = parseFieldPreferences({
    normal: { checkbox: { single: 'select' }, image: { double: 'select' } },
    deferred: {
      checkbox: { hold: 'select' },
      image: { single: 'select' },
      body: { double: 'select' },
      swipe: { right: { mode: 'icons', actions: ['select', 'detail'] } },
    },
    deferral: { checkbox: { single: 'select' } },
  });

  assert.equal(value.normal.checkbox.single, 'select');
  assert.equal(value.normal.image.double, 'select');
  assert.equal(value.deferred.checkbox.hold, 'select');
  assert.equal(value.deferred.image.single, 'select');
  assert.equal(value.deferred.body.double, 'select');
  assert.deepEqual(value.deferred.swipe.right.actions, ['select', 'detail']);
  assert.equal(Object.hasOwn(value.deferral, 'checkbox'), false);
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(value))), value);
});

test('existing task controls retain their saved behavior and defaults', () => {
  const defaults = defaultFieldPreferences();
  assert.deepEqual(parseFieldPreferences(null), defaults);
  // Global defaults ship with the catalog thumbnail on the right and the "⋯" button hidden.
  assert.equal(defaults.normal.thumbnail, 'catalog');
  assert.equal(defaults.normal.imageSide, 'right');
  assert.equal(defaults.normal.showMoreActions, false);
  assert.equal(defaults.deferred.thumbnail, 'catalog');
  assert.equal(defaults.deferred.imageSide, 'right');
  assert.equal(defaults.deferred.showMoreActions, false);
  const value = parseFieldPreferences({
    normal: { checkbox: { single: 'complete-cancelled' }, image: { single: 'switch', double: 'view' } },
  });
  assert.deepEqual(value.normal.image, { single: 'switch', double: 'view', hold: 'select' });
  assert.equal(value.normal.checkbox.single, 'complete-cancelled');
  assert.equal(value.normal.checkbox.hold, defaults.normal.checkbox.hold);
  // Explicit overrides survive the default change — a user who flipped these
  // before the update keeps their customization through reload.
  const customized = parseFieldPreferences({
    normal: { thumbnail: 'map', imageSide: 'left', showMoreActions: true },
    deferred: { thumbnail: 'booth', imageSide: 'left', showMoreActions: true },
  });
  assert.equal(customized.normal.thumbnail, 'map');
  assert.equal(customized.normal.imageSide, 'left');
  assert.equal(customized.normal.showMoreActions, true);
  assert.equal(customized.deferred.thumbnail, 'booth');
  assert.equal(customized.deferred.imageSide, 'left');
  assert.equal(customized.deferred.showMoreActions, true);
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(customized))), customized);
});

test('purchase sync intervals retain supported settings and default older or invalid settings to 30 seconds', () => {
  assert.equal(defaultFieldPreferences().purchaseSyncSeconds, 30);
  assert.equal(parseFieldPreferences({ rotate: false }, 1).purchaseSyncSeconds, 30);
  assert.equal(parseFieldPreferences({ rotate: false }).purchaseSyncSeconds, 30);
  for (const interval of [15, 30, 60, 120, 300]) {
    const value = parseFieldPreferences({ purchaseSyncSeconds: interval });
    assert.equal(value.purchaseSyncSeconds, interval);
    assert.equal(parseFieldPreferences(JSON.parse(JSON.stringify(value))).purchaseSyncSeconds, interval);
  }
  for (const invalid of [0, 10, 31, 301, '60', null]) {
    assert.equal(parseFieldPreferences({ purchaseSyncSeconds: invalid }).purchaseSyncSeconds, 30);
  }
});

test('old reference shortcuts merge while saved map thumbnails keep their meaning', () => {
  const migrated = parseFieldPreferences({
    normal: {
      thumbnail: 'booth',
      body: { single: 'booth-image', double: 'demand-images' },
      swipe: { right: { mode: 'icons', actions: ['booth-image', 'demand-images', 'camera'] } },
    },
    deferred: { thumbnail: 'catalog' },
  }, 1);

  assert.equal(migrated.normal.thumbnail, 'map');
  assert.equal(migrated.deferred.thumbnail, 'catalog');
  assert.equal(migrated.normal.body.single, 'detail');
  assert.equal(migrated.normal.body.double, 'catalog-images');
  assert.deepEqual(migrated.normal.swipe.right.actions, ['catalog-images', 'camera']);
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(migrated))), migrated);

  const current = parseFieldPreferences({ normal: { thumbnail: 'booth', body: { single: 'booth-photo' } } }, 2);
  assert.equal(current.normal.thumbnail, 'booth');
  assert.equal(current.normal.body.single, 'detail');
});

test('v2 hidden thumbnails and old body defaults migrate without changing stored checkbox gestures', () => {
  const value = parseFieldPreferences({
    normal: {
      thumbnail: 'none',
      checkbox: { double: 'complete-cancelled' },
      body: { single: 'focus-price', double: 'mark-unavailable', hold: 'edit-partial' },
    },
    deferred: { thumbnail: 'booth', body: { double: 'booth-photo', hold: 'select' } },
  }, 2);
  assert.equal(value.normal.controls, 'checkbox');
  assert.equal(value.normal.thumbnail, 'catalog');
  assert.equal(value.normal.showMoreActions, false);
  assert.equal(value.normal.checkbox.double, 'complete-cancelled');
  assert.deepEqual(value.normal.body, { single: 'detail', double: 'locate', hold: 'share' });
  assert.equal(value.deferred.controls, 'both');
  assert.equal(value.deferred.thumbnail, 'booth');
  assert.deepEqual(value.deferred.body, { single: 'detail', double: 'booth-photo', hold: 'select' });
});

test('hidden controls, more actions and grouped gesture choices survive a reload per list', () => {
  const value = parseFieldPreferences({
    normal: {
      controls: 'image', showMoreActions: false,
      image: { single: 'complete-full', double: 'complete-unavailable', hold: 'complete-cancelled' },
      checkbox: { hold: 'select' },
      body: { single: 'select', double: 'none', hold: 'edit-partial' },
    },
    deferred: { controls: 'checkbox', thumbnail: 'catalog', image: { hold: 'complete-partial' }, body: { double: 'share', hold: 'locate' } },
  });
  assert.equal(value.normal.controls, 'image');
  assert.equal(value.normal.showMoreActions, false);
  assert.equal(value.normal.checkbox.hold, 'select');
  assert.deepEqual(value.normal.image, { single: 'complete-full', double: 'complete-unavailable', hold: 'complete-cancelled' });
  assert.deepEqual(value.normal.body, { single: 'detail', double: 'none', hold: 'edit-partial' });
  assert.equal(value.deferred.controls, 'checkbox');
  assert.equal(value.deferred.showMoreActions, false);
  assert.equal(value.deferred.thumbnail, 'catalog');
  assert.equal(value.deferred.image.hold, 'complete-partial');
  assert.deepEqual(value.deferred.body, { single: 'detail', double: 'share', hold: 'locate' });
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(value))), value);
});
