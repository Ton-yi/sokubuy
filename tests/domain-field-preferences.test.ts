import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultFieldPreferences, parseFieldPreferences } from '../src/lib/field-preferences.ts';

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
  assert.equal(value.deferral.checkbox.single, 'complete-full');
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(value))), value);
});

test('existing task controls retain their saved behavior and defaults', () => {
  const defaults = defaultFieldPreferences();
  assert.deepEqual(parseFieldPreferences(null), defaults);
  const value = parseFieldPreferences({
    normal: { checkbox: { single: 'complete-cancelled' }, image: { single: 'switch', double: 'view' } },
  });
  assert.deepEqual(value.normal.image, { single: 'switch', double: 'view', hold: 'select' });
  assert.equal(value.normal.checkbox.single, 'complete-cancelled');
  assert.equal(value.normal.checkbox.hold, defaults.normal.checkbox.hold);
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
  assert.equal(value.normal.showMoreActions, true);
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
  assert.equal(value.deferred.showMoreActions, true);
  assert.equal(value.deferred.thumbnail, 'catalog');
  assert.equal(value.deferred.image.hold, 'complete-partial');
  assert.deepEqual(value.deferred.body, { single: 'detail', double: 'share', hold: 'locate' });
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(value))), value);
});
