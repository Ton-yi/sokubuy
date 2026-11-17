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
  assert.deepEqual(value.normal.image, { single: 'switch', double: 'view' });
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
  assert.equal(migrated.normal.body.single, 'catalog-images');
  assert.equal(migrated.normal.body.double, 'catalog-images');
  assert.deepEqual(migrated.normal.swipe.right.actions, ['catalog-images', 'camera']);
  assert.deepEqual(parseFieldPreferences(JSON.parse(JSON.stringify(migrated))), migrated);

  const current = parseFieldPreferences({ normal: { thumbnail: 'booth', body: { single: 'booth-photo' } } }, 2);
  assert.equal(current.normal.thumbnail, 'booth');
  assert.equal(current.normal.body.single, 'booth-photo');
});
