import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectedAssignees } from '../src/components/useAssigneeSelection.ts';

test('a new comment mention survives saving an already open assignment form', () => {
  const choices = new Map([['original', false], ['manually added', true]]);
  assert.deepEqual([...selectedAssignees(['original'], choices)], ['manually added']);
  assert.deepEqual([...selectedAssignees(['original', 'just mentioned'], choices)].sort(),
    ['just mentioned', 'manually added']);
});

test('saving a local addition leaves a concurrent removal intact', () => {
  const choices = new Map([['manually added', true]]);
  assert.deepEqual([...selectedAssignees(['removed remotely'], choices)], ['removed remotely', 'manually added']);
  assert.deepEqual([...selectedAssignees([], choices)], ['manually added']);
});
