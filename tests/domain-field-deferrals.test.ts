import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultDeferralTime, deferralTimeWindow, fieldTokyoDateTime, fieldTokyoTimestamp } from '../src/lib/field-deferrals.ts';

test('deferral time remains on the task calendar date in Tokyo', () => {
  const firstDay = '2026-11-13';
  const laterDay = '2026-11-16';
  const startsAt = '2026-11-13T10:05:00+09:00';
  const endsAt = '2026-11-13T16:05:00+09:00';
  const firstWindow = deferralTimeWindow(startsAt, endsAt, firstDay);
  assert.equal(defaultDeferralTime(firstDay, firstWindow, '08:27', 10), '11:10');
  assert.equal(defaultDeferralTime(firstDay, firstWindow, '19:27', 10), '17:00');
  const laterWindow = deferralTimeWindow(startsAt, endsAt, laterDay);
  assert.equal(laterWindow, null);
  const time = defaultDeferralTime(laterDay, laterWindow, '08:27', 10);
  assert.deepEqual(fieldTokyoDateTime(fieldTokyoTimestamp(laterDay, time)), { day: laterDay, time: '08:20' });
  assert.equal(new Date(fieldTokyoTimestamp(laterDay, time)).toISOString(), '2026-11-15T23:20:00.000Z');
});
