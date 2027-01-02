import assert from 'node:assert/strict';
import test from 'node:test';
import {
  dueFieldDeferralReminders, fieldBoothDeferralIndex, fieldDeferralSummaries,
  filterDeferralsByDay, matchesDeferralEventDay, resolveDeferralEventDay,
} from '../src/lib/field-deferrals.ts';
import { fieldTodoCandidates, filterFieldDayRows } from '../src/lib/field-task-search.ts';

const days = ['2026-12-29', '2026-12-30', '2026-12-31'];
const [day1, day2, day3] = days;
const maps = days.map((event_day, i) => ({ id: 'hall-' + i, event_day }));
const tasks = days.map((eventDay, i) => ({
  taskId: 'task-' + i, eventBoothId: 'shared-booth', eventMapId: maps[i].id, eventDay,
}));
const entries = tasks.map(({ taskId, eventDay }) => ({
  taskId, eventDay, deferralKind: 'general', dueAt: eventDay + 'T12:00:00+09:00', leadMinutes: 10, notifyMe: true,
}));
const now = Date.parse(day1 + 'T12:00:00+09:00');
const deferred = { inDeferred: true, searchTerms: [], assignedToMe: false };

test('deferred candidates follow all maps on just the selected day, including a day with no map', () => {
  const rows = [...tasks, { ...tasks[0], taskId: 'west', eventMapId: 'west' }];
  for (const [i, selectedDay] of days.entries()) {
    const mapId = maps[i].id;
    const dayRows = filterFieldDayRows(rows, { selectedDay, maps, mapId, activeMap: maps[i] });
    assert.deepEqual(dayRows, rows.filter(row => row.eventDay === selectedDay));
    assert.equal(fieldTodoCandidates(rows, dayRows, { ...deferred, mapId }), dayRows);
  }
  const dayRows = filterFieldDayRows(rows, { selectedDay: day3, maps: [], mapId: '' });
  assert.deepEqual(dayRows, [tasks[2]]);
  assert.equal(fieldTodoCandidates(rows, dayRows, { ...deferred, mapId: '', dayWithoutMap: day3 }), dayRows);
});

test('an undated task on a dated map needs membership in dayRows to bring its legacy deferral', () => {
  const undated = maps.map(({ id }, i) => ({ taskId: 'legacy-' + i, eventMapId: id, eventBoothId: 'old', eventDay: null }));
  const active = { ...undated[1], taskId: 'active', eventMapId: 'loading' };
  const rows = [...undated, active, { ...tasks[0], eventMapId: active.eventMapId }];
  const reminders = rows.map(({ taskId }) => ({ taskId }));
  const dayRows = filterFieldDayRows(rows, { selectedDay: day2, maps, mapId: active.eventMapId });
  assert.deepEqual(dayRows, [undated[1], active]);
  assert.deepEqual(filterDeferralsByDay(reminders, day2, dayRows, rows), [reminders[1], reminders[3]]);
  assert.deepEqual(filterDeferralsByDay(reminders, day2, undefined, rows), []);
  assert.equal(matchesDeferralEventDay(reminders[1], day2), false);
  assert.equal(matchesDeferralEventDay(reminders[1], day2, { dayTaskIds: new Set([undated[1].taskId]) }), true);
  assert.equal(fieldBoothDeferralIndex([reminders[1]], dayRows, undefined, day2).get(active.taskId), reminders[1]);
});

test('explicit dates take precedence, blank dates fall back to the task, and task dates beat membership', () => {
  const tasksById = new Map([[tasks[0].taskId, { eventDay: '  ' + day1 + ' ' }]]);
  const scope = { tasksById, dayTaskIds: new Set([tasks[0].taskId]) };
  const moved = { taskId: tasks[0].taskId, eventDay: ' ' + day2 + ' ' };
  assert.equal(resolveDeferralEventDay(moved, tasksById), day2);
  assert.equal(matchesDeferralEventDay(moved, day1, scope), false);
  assert.equal(matchesDeferralEventDay(moved, ' ' + day2, scope), true);
  const index = fieldBoothDeferralIndex([moved], tasks, undefined, day2);
  assert.equal(index.has(tasks[0].taskId), false);
  assert.equal(index.get(tasks[1].taskId), moved);
  for (const eventDay of [undefined, null, '', '  ']) {
    const legacy = { taskId: tasks[0].taskId, eventDay };
    assert.equal(resolveDeferralEventDay(legacy), null);
    assert.equal(resolveDeferralEventDay(legacy, tasksById), day1);
    assert.equal(matchesDeferralEventDay(legacy, day1, scope), true);
    assert.equal(matchesDeferralEventDay(legacy, day2, scope), false);
    assert.equal(matchesDeferralEventDay(legacy, null, scope), false);
    assert.equal(fieldBoothDeferralIndex([legacy], tasks, undefined, day1).get(legacy.taskId), legacy);
  }
});

test('merge both task sources for legacy outcomes and only keep explicitly dated reminder-only entries on dated days', () => {
  const legacy = tasks.map(({ taskId }) => ({ taskId, resolution: 'signed' }));
  const reminders = days.map((eventDay, i) => ({ taskId: 'remote-' + i, eventDay }));
  const rows = [...legacy, ...reminders, { taskId: 'unknown' }];
  for (const [i, day] of days.entries()) {
    assert.deepEqual(filterDeferralsByDay(rows, day, [tasks[i]], tasks), [legacy[i], reminders[i]]);
    assert.deepEqual(filterDeferralsByDay(rows, day), [reminders[i]]);
    const index = fieldBoothDeferralIndex(rows, tasks, undefined, day);
    assert.equal(index.size, 2);
    assert.equal(index.get(tasks[i].taskId), legacy[i]);
    assert.equal(index.get(reminders[i].taskId), reminders[i]);
  }
  assert.deepEqual(filterDeferralsByDay(legacy, day1, [tasks[1]], [tasks[0]]), [legacy[0]]);
  assert.deepEqual(filterDeferralsByDay(legacy, day2, [tasks[1]], [tasks[0]]), [legacy[1]]);
});

test('undated events keep undated tasks and reminders, excluding legacy entries with known task dates', () => {
  const undated = { ...tasks[0], taskId: 'undated', eventDay: null };
  const rows = [...tasks, undated];
  const dayRows = filterFieldDayRows(rows, { selectedDay: null, maps, mapId: '', activityDay: null });
  assert.deepEqual(dayRows, [undated]);
  assert.deepEqual(filterFieldDayRows(rows, { selectedDay: null, maps, mapId: maps[1].id, activeMap: maps[1] }), dayRows);
  assert.deepEqual(filterFieldDayRows(rows, { selectedDay: null, maps: [], mapId: maps[1].id }), [tasks[1]]);
  assert.equal(fieldTodoCandidates(rows, dayRows, { ...deferred, mapId: '' }), dayRows);
  const local = { ...entries[0], taskId: undated.taskId, eventDay: null };
  const remote = { ...local, taskId: 'remote', eventDay: '  ' };
  const reminders = [...entries, { ...entries[0], eventDay: undefined }, local, remote];
  for (const selectedDay of [null, '', '  ']) {
    assert.deepEqual(filterDeferralsByDay(reminders, selectedDay, dayRows, rows), [local, remote]);
  }
  const index = fieldBoothDeferralIndex(reminders, rows, undefined, null);
  assert.equal(index.size, 2);
  assert.equal(index.get(local.taskId), local);
  assert.equal(index.get(remote.taskId), remote);
  assert.deepEqual(fieldDeferralSummaries(reminders, rows, now, [], null).general, { count: 2, dueCount: 2 });
  assert.deepEqual(dueFieldDeferralReminders(reminders, now, null, rows), [local, remote]);
});

test('a shared booth covers only that day’s customer tasks and counts once per list, including due status', () => {
  const sibling = { ...tasks[0], taskId: 'sibling' };
  const rows = [...tasks, sibling];
  const duplicate = { ...entries[0], taskId: sibling.taskId, eventDay: null, legacy: true, dueAt: entries[1].dueAt };
  const signing = { ...entries[1], taskId: 'signing-only', deferralKind: 'signing' };
  const reminders = [duplicate, ...entries, signing];
  for (const [i, day] of days.entries()) {
    const index = fieldBoothDeferralIndex(reminders, rows, 'general', day);
    assert.deepEqual([...index.keys()], day === day1 ? [tasks[0].taskId, sibling.taskId] : [tasks[i].taskId]);
    for (const entry of index.values()) assert.equal(entry, entries[i]);
    const summary = fieldDeferralSummaries(reminders, rows, now, [{ id: 'custom' }], day);
    assert.deepEqual(summary.general, { count: 1, dueCount: day === day1 ? 1 : 0 });
    assert.deepEqual(summary.signing, { count: day === day2 ? 1 : 0, dueCount: 0 });
    assert.deepEqual(summary.custom, { count: 0, dueCount: 0 });
  }
});

test('reminders apply lead time and notifyMe within the selected day even when earlier days are overdue', () => {
  const legacy = entries.map(({ eventDay, ...row }) => row);
  for (const [i, day] of days.entries()) {
    const alertAt = Date.parse(entries[i].dueAt) - 10 * 60_000;
    assert.deepEqual(dueFieldDeferralReminders(entries, alertAt - 1, day), []);
    assert.deepEqual(dueFieldDeferralReminders(entries, alertAt, day), [entries[i]]);
    assert.deepEqual(dueFieldDeferralReminders(legacy, alertAt, day, tasks), [legacy[i]]);
    assert.deepEqual(dueFieldDeferralReminders(legacy, alertAt, day), []);
    assert.deepEqual(dueFieldDeferralReminders([{ ...entries[i], notifyMe: false }], alertAt, day), []);
  }
  assert.deepEqual(dueFieldDeferralReminders(entries, now, day2), []);
  assert.deepEqual(dueFieldDeferralReminders(entries, now, day3), []);
});

test('omitting the day preserves event-wide filtering, indexing, deletion counts and reminders', () => {
  const rows = [...entries, { ...entries[0], taskId: 'unknown', eventDay: null }];
  const copy = filterDeferralsByDay(rows, undefined, [tasks[0]], tasks);
  assert.notEqual(copy, rows);
  assert.deepEqual(copy, rows);
  assert.ok(rows.every(row => matchesDeferralEventDay(row, undefined)));
  assert.equal(fieldBoothDeferralIndex(rows, tasks).size, 4);
  assert.deepEqual(fieldDeferralSummaries(rows, tasks, now).general, { count: 4, dueCount: 2 });
  assert.deepEqual(dueFieldDeferralReminders(rows, now), [rows[0], rows[3]]);
  const timing = { dueAt: entries[0].dueAt, leadMinutes: 0, notifyMe: true };
  assert.deepEqual(dueFieldDeferralReminders([timing], now), [timing]);
});
