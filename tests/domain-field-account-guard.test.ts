import test from 'node:test';
import assert from 'node:assert/strict';
import { createFieldAccountGuard } from '../src/lib/field-account-guard.ts';

test('a pending getUser for A cannot authorize an observed SIGNED_IN session for B', () => {
  const guard = createFieldAccountGuard();
  assert.equal(guard.observe('account-B'), true);
  assert.equal(guard.verify('account-A'), false);
  assert.equal(guard.verify('account-B'), false);
});

test('empty session or signout invalidates both pending and verified account reads', () => {
  for (const verified of [false, true]) {
    const guard = createFieldAccountGuard();
    if (verified) assert.equal(guard.verify('account-A'), true);
    assert.equal(guard.observe(null), false);
    assert.equal(guard.verify('account-A'), false);
    assert.equal(guard.observe('account-A'), false);
  }
});

test('same-account initial sessions and token refreshes remain valid, account changes do not', () => {
  const guard = createFieldAccountGuard();
  assert.equal(guard.observe('account-A'), true);
  assert.equal(guard.verify('account-A'), true);
  assert.equal(guard.observe('account-A'), true);
  assert.equal(guard.observe('account-B'), false);
  assert.equal(guard.verify('account-B'), false);
});

test('an account change observed before verification invalidates even a later matching getUser', () => {
  const guard = createFieldAccountGuard();
  assert.equal(guard.observe('account-A'), true);
  assert.equal(guard.observe('account-B'), false);
  assert.equal(guard.verify('account-B'), false);
});
