import assert from 'node:assert/strict';
import { test } from 'node:test';
import { taskEntryBoothCandidates } from '../src/lib/task-entry-booth.ts';
import type { TaskEntryBooth } from '../src/lib/task-entry.ts';

const left: TaskEntryBooth = { id: 'left', code: 'T-02a', prefix: 'T', number: 2, suffix: 'a', cellId: 'cell' };
const right: TaskEntryBooth = { id: 'right', code: 'T-02b', prefix: 'T', number: 2, suffix: 'b', cellId: 'cell' };

test('task entry only resolves a combined booth after its combined code is entered', () => {
  const booths = [left, right];
  assert.deepEqual(taskEntryBoothCandidates(booths, '').suggestions, booths);
  assert.deepEqual(taskEntryBoothCandidates(booths, 'T2'), { match: undefined, suggestions: booths });
  assert.equal(taskEntryBoothCandidates(booths, 'T2a').match, left);
  assert.deepEqual(taskEntryBoothCandidates(booths, 'Ｔ２ａｂ'), {
    joinedRequested: true, joined: { left, right, code: 'T-02ab' }, suggestions: [],
  });
});

test('task entry rejects combined codes without one matching pair from the same cell', () => {
  for (const booths of [[left], [left, { ...right, cellId: 'other-cell' }],
    [left, { ...right, cellId: undefined }], [left, { ...right, prefix: 't' }], [left, right, { ...right, id: 'duplicate' }]]) {
    assert.deepEqual(taskEntryBoothCandidates(booths, 'T02ab'), { joinedRequested: true, suggestions: [] });
  }
});
