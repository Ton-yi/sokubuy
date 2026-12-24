import test from 'node:test';
import assert from 'node:assert/strict';
import { canClearRejectedEventAttempt, clearEventAttempt, eventAttemptKey, readEventAttempt, saveEventAttempt, type EventAttempt } from '../src/lib/event-attempt.ts';
import { carryActivityHallSelections, normalizeActivityLocations } from '../src/lib/activity-locations.ts';

const project = 'abcdefghijklmnopqrst';
const otherProject = 'tsrqponmlkjihgfedcba';
const user = '10000000-0000-4000-8000-000000000001';
const otherUser = '10000000-0000-4000-8000-000000000002';
const attempt: EventAttempt = {
  id: '20000000-0000-4000-8000-000000000001', userId: user,
  input: { teamId: '30000000-0000-4000-8000-000000000001', eventName: '冬季即売会' },
};
function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test('activity hall drafts carry shared selections forward and save only venues and halls used on current dates', () => {
  const first = '2026-11-15', second = '2026-11-19', extra = '2026-11-21';
  const venue = '40000000-0000-4000-8000-000000000001';
  const hall = '50000000-0000-4000-8000-000000000001';
  const unusedHall = '50000000-0000-4000-8000-000000000002';
  const draft = { dayHalls: [{ day: first, hallIds: [hall] }, { day: second, hallIds: [hall] }],
    newVenues: [{ id: venue, name: '  東京ビッグサイト  ' }],
    newHalls: [{ id: hall, venueId: venue, name: ' 東１ホール ' }, { id: unusedHall, venueId: venue, name: '' }] };
  const carried = carryActivityHallSelections(draft, [first, second], [first, extra]);
  const ready = normalizeActivityLocations(carried, [first, extra], true);
  assert.deepEqual(ready, { dayHalls: [{ day: first, hallIds: [hall] }, { day: extra, hallIds: [hall] }],
    newVenues: [{ id: venue, name: '東京ビッグサイト' }], newHalls: [{ id: hall, venueId: venue, name: '東１ホール' }] });
  assert.throws(() => normalizeActivityLocations({ ...ready, dayHalls: [] }, [first, extra], true), /至少一个/);
});

test('creation retries preserve exact day-to-hall choices and permit a different day to remain empty', () => {
  const storage = memoryStorage();
  const eventDays = ['2026-11-15', '2026-11-19'];
  const hall = '50000000-0000-4000-8000-000000000001';
  const planned: EventAttempt = { ...attempt, input: { ...attempt.input, eventDays, eventHours: [null, null], memberIds: [],
    locations: { dayHalls: [{ day: eventDays[0], hallIds: [hall] }, { day: eventDays[1], hallIds: [] }], newHalls: [], newVenues: [] } } };
  saveEventAttempt(storage, project, planned);
  assert.deepEqual(readEventAttempt(storage, project, user), planned);
  assert.throws(() => saveEventAttempt(storage, project, { ...planned, input: { ...planned.input,
    locations: { ...planned.input.locations!, dayHalls: [{ day: eventDays[1], hallIds: [hall] }] } } }), /上次活动/);
});

test('passphrase-protected event creation saves its retry mode without the passphrase', () => {
  const storage = memoryStorage();
  const day = '2026-11-15';
  const hall = '50000000-0000-4000-8000-000000000001';
  const protectedInput: EventAttempt['input'] = {
    ...attempt.input, configurePassphrase: true, eventDays: [day], eventHours: [null], memberIds: [],
    locations: { dayHalls: [{ day, hallIds: [hall] }], newHalls: [], newVenues: [] },
  };
  const draft = { ...attempt, input: { ...protectedInput, passphrase: 'unpersisted-example' } };
  saveEventAttempt(storage, project, draft);
  assert.equal(storage.getItem(eventAttemptKey(project, user))?.includes(draft.input.passphrase), false);
  assert.deepEqual(readEventAttempt(storage, project, user), { ...attempt, input: protectedInput });
  assert.throws(() => saveEventAttempt(storage, project, { ...attempt, input: { ...protectedInput, configurePassphrase: undefined } }), /上次活动/);
});

test('event creation retries preserve the operation and exact input within its project and account', () => {
  const storage = memoryStorage();
  saveEventAttempt(storage, project, attempt);
  saveEventAttempt(storage, project, structuredClone(attempt));
  assert.deepEqual(readEventAttempt(storage, project, user), attempt);
  assert.equal(readEventAttempt(storage, otherProject, user), null);
  assert.equal(readEventAttempt(storage, project, otherUser), null);
});

test('a pending event creation cannot be replaced by another operation or changed payload', () => {
  const storage = memoryStorage();
  saveEventAttempt(storage, project, attempt);
  for (const changed of [
    { ...attempt, id: '20000000-0000-4000-8000-000000000002' },
    { ...attempt, input: { ...attempt.input, eventName: '夏季即売会' } },
    { ...attempt, input: { ...attempt.input, teamId: '30000000-0000-4000-8000-000000000002' } },
  ]) {
    assert.throws(() => saveEventAttempt(storage, project, changed), /上次活动/);
    assert.deepEqual(readEventAttempt(storage, project, user), attempt);
  }
});

test('a dated creation retry restores the same nonconsecutive days and rejects changes to the saved operation', () => {
  const storage = memoryStorage();
  const dates = ['2026-11-15', '2026-11-19'];
  const dated = { ...attempt, input: { ...attempt.input, eventDays: dates } };
  saveEventAttempt(storage, project, dated);
  assert.deepEqual(readEventAttempt(storage, project, user), dated);
  assert.throws(() => saveEventAttempt(storage, project, { ...dated, input: { ...dated.input, eventDays: ['2026-11-15'] } }), /上次活动/);
  assert.throws(() => saveEventAttempt(storage, project, { ...dated, input: { ...dated.input, eventDays: [...dates].reverse() } }), /无法恢复/);
  assert.deepEqual(readEventAttempt(storage, project, user), dated);
});

test('a scheduled event retry preserves overnight hours and rejects a changed clock pair', () => {
  const storage = memoryStorage();
  const scheduled: EventAttempt = { ...attempt, input: { ...attempt.input,
    eventDays: ['2026-11-15', '2026-11-19'], eventHours: [{ openTime: '21:00', closeTime: '01:00' }, null] } };
  saveEventAttempt(storage, project, scheduled);
  assert.deepEqual(readEventAttempt(storage, project, user), scheduled);
  assert.throws(() => saveEventAttempt(storage, project, { ...scheduled, input: { ...scheduled.input, eventHours: [null, null] } }), /上次活动/);
});

test('clearing a stale completed operation never removes a newer event creation', () => {
  const storage = memoryStorage();
  saveEventAttempt(storage, project, attempt);
  clearEventAttempt(storage, project, attempt);
  assert.equal(readEventAttempt(storage, project, user), null);
  const next = { ...attempt, id: '20000000-0000-4000-8000-000000000002' };
  saveEventAttempt(storage, project, next);
  clearEventAttempt(storage, project, attempt);
  assert.deepEqual(readEventAttempt(storage, project, user), next);
});

test('corrupted, future-version and cross-account event attempts cannot be replayed', () => {
  const storage = memoryStorage();
  for (const saved of [
    '{broken',
    JSON.stringify({ schemaVersion: 2, attempt }),
    JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, userId: otherUser } }),
    JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, id: 'bad-operation' } }),
    JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, input: { ...attempt.input, teamId: 'bad-team' } } }),
    JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, input: { ...attempt.input, eventName: ' ' } } }),
  ]) {
    storage.setItem(eventAttemptKey(project, user), saved);
    assert.throws(() => readEventAttempt(storage, project, user));
  }
});

test('storage failures prevent an event attempt from being treated as saved', () => {
  const storage = { ...memoryStorage(), setItem: () => { throw new Error('storage unavailable'); } };
  assert.throws(() => saveEventAttempt(storage, project, attempt), /storage unavailable/);
  assert.equal(readEventAttempt(storage, project, user), null);
});


test('a rejected replay preserves recovery evidence and only a definite first rejection can clear an attempt', () => {
  for (const code of ['42501', '22023', '22P02', '42883', 'PGRST202', 'PGRST301']) {
    assert.equal(canClearRejectedEventAttempt(true, 403, code), false);
    assert.equal(canClearRejectedEventAttempt(false, 400, code), true);
  }
  for (const status of [0, 408, 429, 500, 503]) {
    assert.equal(canClearRejectedEventAttempt(false, status, 'PGRST003'), false);
  }
  assert.equal(canClearRejectedEventAttempt(false, 408, 'unknown'), false);
  assert.equal(canClearRejectedEventAttempt(false, 403, 'unknown'), false);
  assert.equal(canClearRejectedEventAttempt(false, 500, '42501'), false);
});

test('a selected activity retries with the same members and rejects a changed selection', () => {
  const storage = memoryStorage();
  const selected: EventAttempt = { ...attempt, input: {
    ...attempt.input, eventDays: ['2026-11-15'], eventHours: [null], memberIds: [otherUser, user],
  } };
  saveEventAttempt(storage, project, selected);
  const saved = readEventAttempt(storage, project, user);
  assert.deepEqual(saved?.input.memberIds, [user, otherUser]);
  saveEventAttempt(storage, project, { ...selected, input: { ...selected.input, memberIds: [user, otherUser] } });
  assert.throws(() => saveEventAttempt(storage, project, { ...selected, input: { ...selected.input, memberIds: [] } }), /上次活动/);
  assert.throws(() => saveEventAttempt(storage, project, { ...selected, input: { ...selected.input, memberIds: [user, user] } }), /无法恢复/);
});

test('event creation retries preserve eventSlug and non-secret day-passphrase intent across reloads', () => {
  const storage = memoryStorage();
  const days = ['2026-12-30', '2026-12-31'];
  const withSlugAndDayCodes: EventAttempt = {
    ...attempt,
    input: {
      ...attempt.input,
      eventDays: days,
      eventHours: [null, null],
      memberIds: [],
      eventSlug: 'C109-Winter',
      configureDayPassphraseDays: ['2026-12-31', '2026-12-30'],
    },
  };
  saveEventAttempt(storage, project, withSlugAndDayCodes);
  const restored = readEventAttempt(storage, project, user);
  assert.equal(restored?.input.eventSlug, 'c109-winter');
  assert.deepEqual(restored?.input.configureDayPassphraseDays, ['2026-12-30', '2026-12-31']);
  assert.throws(
    () => saveEventAttempt(storage, project, { ...withSlugAndDayCodes, input: { ...withSlugAndDayCodes.input, eventSlug: 'c110' } }),
    /上次活动/,
  );
  assert.throws(
    () => saveEventAttempt(storage, project, { ...withSlugAndDayCodes, input: { ...withSlugAndDayCodes.input, configureDayPassphraseDays: ['2026-12-30'] } }),
    /上次活动/,
  );
  assert.throws(
    () => saveEventAttempt(storage, project, { ...withSlugAndDayCodes, input: { ...withSlugAndDayCodes.input, configureDayPassphraseDays: ['2027-01-01'] } }),
    /无法恢复/,
  );
  assert.throws(
    () => saveEventAttempt(storage, project, { ...withSlugAndDayCodes, input: { ...withSlugAndDayCodes.input, eventSlug: '!!bad!!' } }),
    /短路径/,
  );
});
