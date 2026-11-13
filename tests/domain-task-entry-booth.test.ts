import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitTaskEntryBoothInput, taskEntryBoothCandidates } from '../src/lib/task-entry-booth.ts';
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

test('task entry preserves everything after the first ASCII or Japanese space', () => {
  const name = '  青空　Ｗｏｒｋｓ  ';
  for (const delimiter of [' ', '　']) {
    const input = splitTaskEntryBoothInput(`Ｔ２ａｂ${delimiter}${name}`);
    const match = taskEntryBoothCandidates([left, right], input.code).joined;
    assert.equal(match?.code, 'T-02ab');
    assert.equal(input.boothName, name);
    assert.equal(match?.code + input.suffix, `T-02ab${delimiter}${name}`);
  }
  assert.deepEqual(splitTaskEntryBoothInput(' T2a'), { code: 'T2a', suffix: '', boothName: undefined });
  assert.deepEqual(splitTaskEntryBoothInput('T2a　 　'), { code: 'T2a', suffix: '　 　', boothName: undefined });
  const spacedCode = splitTaskEntryBoothInput('T - 02a　青空 工房');
  assert.equal(taskEntryBoothCandidates([left, right], spacedCode.code).match, left);
  assert.equal(spacedCode.boothName, '青空 工房');
});
