import assert from 'node:assert/strict';
import test from 'node:test';
import { blankDayHours, displayDayHours, eventDayTimes, resolveEventHours, validEventHours } from '../src/lib/event-calendar.ts';
import { defaultDeferralTime, deferralDueTime, deferralTimeWindow, fieldTokyoDateTime } from '../src/lib/field-deferrals.ts';

test('creation snapshots the first day’s default and allows independent hours or a blank day', () => {
  const first = { openTime: '18:00', closeTime: '02:00' };
  const other = { openTime: '10:00', closeTime: '17:00' };
  const dates = ['2026-11-13', '2026-11-14', '2026-11-16', '2026-11-19'];
  const hours = resolveEventHours([first, undefined, other, blankDayHours], dates.length);
  assert.deepEqual(hours, [first, first, other, null]);
  assert.ok(validEventHours(hours, dates));
  assert.equal(validEventHours([first], dates), false);
  assert.throws(() => resolveEventHours([{ openTime: '09:00', closeTime: '' }], 1));
  assert.throws(() => resolveEventHours([{ openTime: '09:00', closeTime: '09:00' }], 1));
});

test('overnight activity hours preserve the logical activity day and map clock choices into the reminder window', () => {
  const date = '2026-11-13';
  const hours = { date, openTime: '21:30', closeTime: '01:00', revision: '1' };
  assert.equal(displayDayHours(hours), '21:30–次日 01:00');
  const times = eventDayTimes(hours)!;
  assert.deepEqual(fieldTokyoDateTime(times.startsAt!), { day: date, time: '21:30' });
  assert.deepEqual(fieldTokyoDateTime(times.endsAt!), { day: '2026-11-14', time: '01:00' });
  const window = deferralTimeWindow(times.startsAt, times.endsAt, date)!;
  assert.equal(defaultDeferralTime(date, window, '00:44', 10, true), '00:40');
  assert.deepEqual(fieldTokyoDateTime(deferralDueTime(date, '00:40', window, true)), { day: '2026-11-14', time: '00:40' });
  assert.equal(defaultDeferralTime(date, window, '12:00', 10, true), '22:30');
  assert.ok(deferralDueTime(date, '02:10', window, true) < window.min);
  assert.equal(eventDayTimes({ ...hours, revision: '0' }), undefined);
  assert.deepEqual(eventDayTimes({ ...hours, openTime: null, closeTime: null }), { startsAt: null, endsAt: null });
});
