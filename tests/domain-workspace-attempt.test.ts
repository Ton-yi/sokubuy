import test from 'node:test';
import assert from 'node:assert/strict';
import { clearWorkspaceAttempt, readWorkspaceAttempt, saveWorkspaceAttempt, workspaceAttemptKey, type WorkspaceAttempt } from '../src/lib/workspace-attempt.ts';

const project = 'abcdefghijklmnopqrst';
const otherProject = 'tsrqponmlkjihgfedcba';
const attempt: WorkspaceAttempt = {
  id: '20000000-0000-4000-8000-000000000001', userId: '10000000-0000-4000-8000-000000000001',
  input: { teamName: '跑摊组', eventName: '冬季即売会', displayName: '同一' },
};
const otherUser = '10000000-0000-4000-8000-000000000002';
function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test('a pending workspace operation restores the same ID and input only in its project and account', () => {
  const storage = memoryStorage();
  saveWorkspaceAttempt(storage, project, attempt);
  assert.deepEqual(readWorkspaceAttempt(storage, project, attempt.userId), attempt);
  assert.equal(readWorkspaceAttempt(storage, otherProject, attempt.userId), null);
  assert.equal(readWorkspaceAttempt(storage, project, otherUser), null);
  const changed = { ...attempt, id: '20000000-0000-4000-8000-000000000002', input: { ...attempt.input, teamName: '另一个组' } };
  saveWorkspaceAttempt(storage, project, changed);
  clearWorkspaceAttempt(storage, project, attempt);
  assert.deepEqual(readWorkspaceAttempt(storage, project, attempt.userId), changed);
  clearWorkspaceAttempt(storage, project, changed);
  assert.equal(readWorkspaceAttempt(storage, project, attempt.userId), null);
});

test('first activity dates survive pending workspace creation and invalid calendars are rejected', () => {
  const storage = memoryStorage();
  const dates = ['2026-11-15', '2026-11-19'];
  const dated = { ...attempt, input: { ...attempt.input, eventDays: dates } };
  saveWorkspaceAttempt(storage, project, dated);
  assert.deepEqual(readWorkspaceAttempt(storage, project, attempt.userId), dated);
  for (const eventDays of [[], ['2026-02-29'], [dates[0], dates[0]], [...dates].reverse()]) {
    assert.throws(() => saveWorkspaceAttempt(storage, project, { ...attempt, input: { ...attempt.input, eventDays } }), /无法恢复/);
  }
  assert.deepEqual(readWorkspaceAttempt(storage, project, attempt.userId), dated);
});

test('first activity hours survive workspace creation recovery', () => {
  const storage = memoryStorage();
  const scheduled: WorkspaceAttempt = { ...attempt, input: { ...attempt.input,
    eventDays: ['2026-11-15', '2026-11-19'], eventHours: [null, { openTime: '10:00', closeTime: '18:30' }] } };
  saveWorkspaceAttempt(storage, project, scheduled);
  assert.deepEqual(readWorkspaceAttempt(storage, project, attempt.userId), scheduled);
  assert.throws(() => saveWorkspaceAttempt(storage, project, { ...scheduled, input: { ...scheduled.input, eventHours: [null] } }), /无法恢复/);
});

test('first activity creation recovers in passphrase mode without storing the requested phrase', () => {
  const storage = memoryStorage();
  const day = '2026-11-15';
  const venue = '40000000-0000-4000-8000-000000000001';
  const hall = '50000000-0000-4000-8000-000000000001';
  const protectedInput: WorkspaceAttempt['input'] = {
    ...attempt.input, configurePassphrase: true, membershipMode: 'selected', eventDays: [day], eventHours: [null],
    locations: { dayHalls: [{ day, hallIds: [hall] }], newHalls: [{ id: hall, venueId: venue, name: '展厅' }],
      newVenues: [{ id: venue, name: '会场' }] },
  };
  const draft = { ...attempt, input: { ...protectedInput, passphrase: 'unpersisted-example' } };
  saveWorkspaceAttempt(storage, project, draft);
  assert.equal(storage.getItem(workspaceAttemptKey(project, attempt.userId))?.includes(draft.input.passphrase), false);
  assert.deepEqual(readWorkspaceAttempt(storage, project, attempt.userId), { ...attempt, input: protectedInput });
});

test('corrupted, future-version, or cross-account saved operations remain unavailable for replay', () => {
  const storage = memoryStorage();
  for (const invalid of ['{broken', JSON.stringify({ schemaVersion: 2, attempt }), JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, userId: otherUser } }), JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, input: { ...attempt.input, displayName: '' } } })]) {
    storage.setItem(workspaceAttemptKey(project, attempt.userId), invalid);
    assert.throws(() => readWorkspaceAttempt(storage, project, attempt.userId));
  }
});

test('storage failures propagate before a workspace operation can be sent', () => {
  const storage = { ...memoryStorage(), setItem: () => { throw new Error('unavailable'); } };
  assert.throws(() => saveWorkspaceAttempt(storage, project, attempt));
});
