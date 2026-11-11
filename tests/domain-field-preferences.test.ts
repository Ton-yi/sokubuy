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
