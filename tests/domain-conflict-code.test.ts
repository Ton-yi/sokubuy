import assert from 'node:assert/strict';
import test from 'node:test';
import { isConflictCode } from '../src/lib/conflict-code.ts';
import { canClearMemberAttempt } from '../src/lib/member-operations.ts';

test('both conflict codes discard a fresh rejected write but preserve an uncertain replay', () => {
  for (const code of ['PT409', '40001']) {
    assert.equal(canClearMemberAttempt(false, 409, code), true);
    assert.equal(canClearMemberAttempt(true, 409, code), false);
  }
});

test('distinct authorization, constraint and deadlock errors keep their own handling', () => {
  for (const code of ['42501', '23505', '40P01', 'P0001', undefined, 409]) {
    assert.equal(isConflictCode(code), false);
  }
});
