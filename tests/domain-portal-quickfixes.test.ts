import assert from 'node:assert/strict';
import test from 'node:test';
import { expiryDaysToState, resolveExpiryDays, tryResolveExpiryDays } from '../src/lib/customer-portal-settings.ts';

test('restoring an event or preset selects the matching expiry control and preserves its saved value', () => {
  for (const [saved, expectedChoice] of [[null, 'none'], [7, '7d'], [30, '30d'], [1, 'custom'], [365, 'custom']] as const) {
    const { choice, customDays } = expiryDaysToState(saved);
    assert.equal(choice, expectedChoice);
    assert.equal(tryResolveExpiryDays(choice, customDays), saved);
    assert.equal(resolveExpiryDays(choice, customDays), saved);
  }
});

test('invalid custom days disable saving until the draft is corrected', () => {
  for (const draft of ['', ' ', '-1', '0', '366', '1.5', '1e2', '99999999999999999999']) {
    assert.equal(tryResolveExpiryDays('custom', draft), 'invalid', draft);
    assert.throws(() => resolveExpiryDays('custom', draft));
  }
  assert.equal(tryResolveExpiryDays('custom', ' 14 '), 14);
});

test('leaving custom mode ignores any invalid value in its hidden input', () => {
  assert.equal(tryResolveExpiryDays('none', ''), null);
  assert.equal(tryResolveExpiryDays('7d', '366'), 7);
  assert.equal(tryResolveExpiryDays('30d', '-1'), 30);
});
