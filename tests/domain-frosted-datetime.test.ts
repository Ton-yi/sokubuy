import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CALENDAR_WEEKDAY_LABELS,
  DEFAULT_CHILD_LINK_EXPIRY,
  THIRTY_MIN_TIME_SLOTS,
  activateFollowMotherTab,
  buildCalendarMonthGrid,
  clampCustomExpiryDays,
  clampFollowMotherOffset,
  clickCustomExpiryTab,
  describeFollowMotherOffset,
  formatFrostedDateTimeLabel,
  fromChildExpiryDbFields,
  getCustomExpiryTabLabel,
  getEventDayHighlight,
  getFollowMotherTabLabel,
  localPartsToIso,
  parseIsoToLocalParts,
  resolveEffectiveChildExpiry,
  resolveEventDayBounds,
  resolveInitialViewMonth,
  roundUpToNextThirtyMinSlot,
  selectCustomExactDateTime,
  selectDateKeyPreservingTime,
  selectTimeSlotPreservingDate,
  setCustomExpiryDays,
  setFollowMotherOffset,
  shiftCalendarMonth,
  shiftIsoByDays,
  snapToThirtyMinSlot,
  toChildExpiryDbFields,
  toLocalDateKey,
  type ChildLinkExpiryValue,
  type LocalDateTimeParts,
} from '../src/lib/frosted-datetime-model.ts';

const DAY_MS = 86_400_000;

/** Local-time ISO helper so every assertion is independent of the runner's timezone. */
function localIso(year: number, month: number, day: number, hour = 0, minute = 0): string {
  return localPartsToIso({ year, month, day, hour, minute });
}

function partsOf(iso: string): LocalDateTimeParts {
  const parts = parseIsoToLocalParts(iso);
  assert.ok(parts, `expected parsable ISO: ${iso}`);
  return parts;
}

// ---------------------------------------------------------------------------
// 1. 30-minute slots
// ---------------------------------------------------------------------------

test('THIRTY_MIN_TIME_SLOTS lists 48 frozen, zero-padded, monotonic 30-minute slots', () => {
  assert.equal(THIRTY_MIN_TIME_SLOTS.length, 48);
  assert.deepEqual(THIRTY_MIN_TIME_SLOTS[0], { hour: 0, minute: 0, label: '00:00' });
  assert.deepEqual(THIRTY_MIN_TIME_SLOTS[1], { hour: 0, minute: 30, label: '00:30' });
  assert.deepEqual(THIRTY_MIN_TIME_SLOTS[47], { hour: 23, minute: 30, label: '23:30' });
  for (let index = 1; index < THIRTY_MIN_TIME_SLOTS.length; index += 1) {
    const previous = THIRTY_MIN_TIME_SLOTS[index - 1];
    const current = THIRTY_MIN_TIME_SLOTS[index];
    assert.equal(current.hour * 60 + current.minute - (previous.hour * 60 + previous.minute), 30);
    assert.match(current.label, /^\d{2}:(00|30)$/);
  }
  assert.ok(Object.isFrozen(THIRTY_MIN_TIME_SLOTS));
  assert.ok(Object.isFrozen(THIRTY_MIN_TIME_SLOTS[10]));
  assert.throws(() => {
    (THIRTY_MIN_TIME_SLOTS as ThirtyMinSlotArray).push({ hour: 24, minute: 0, label: '24:00' });
  });
});

type ThirtyMinSlotArray = { hour: number; minute: 0 | 30; label: string }[];

// ---------------------------------------------------------------------------
// 2. snapToThirtyMinSlot / roundUpToNextThirtyMinSlot
// ---------------------------------------------------------------------------

test('snapToThirtyMinSlot rounds to the nearest slot and clamps the last quarter hour to 23:30', () => {
  assert.deepEqual(snapToThirtyMinSlot(0, 0), { hour: 0, minute: 0 });
  assert.deepEqual(snapToThirtyMinSlot(14, 30), { hour: 14, minute: 30 });
  assert.deepEqual(snapToThirtyMinSlot(14, 14), { hour: 14, minute: 0 });
  assert.deepEqual(snapToThirtyMinSlot(14, 15), { hour: 14, minute: 30 });
  assert.deepEqual(snapToThirtyMinSlot(14, 44), { hour: 14, minute: 30 });
  assert.deepEqual(snapToThirtyMinSlot(14, 45), { hour: 15, minute: 0 });
  assert.deepEqual(snapToThirtyMinSlot(23, 45), { hour: 23, minute: 30 });
  assert.deepEqual(snapToThirtyMinSlot(23, 59), { hour: 23, minute: 30 });
  // Out-of-range / non-finite input is clamped, never wrapped back to 00:00.
  assert.deepEqual(snapToThirtyMinSlot(30, 10), { hour: 23, minute: 0 });
  assert.deepEqual(snapToThirtyMinSlot(-4, 10), { hour: 0, minute: 0 });
  assert.deepEqual(snapToThirtyMinSlot(Number.NaN, Number.NaN), { hour: 0, minute: 0 });
});

test('roundUpToNextThirtyMinSlot rounds up in local time and rolls past midnight', () => {
  assert.deepEqual(roundUpToNextThirtyMinSlot(new Date(2026, 11, 7, 14, 1)), { year: 2026, month: 12, day: 7, hour: 14, minute: 30 });
  assert.deepEqual(roundUpToNextThirtyMinSlot(new Date(2026, 11, 7, 14, 30, 0, 0)), { year: 2026, month: 12, day: 7, hour: 14, minute: 30 });
  assert.deepEqual(roundUpToNextThirtyMinSlot(new Date(2026, 11, 7, 14, 30, 0, 1)), { year: 2026, month: 12, day: 7, hour: 15, minute: 0 });
  assert.deepEqual(roundUpToNextThirtyMinSlot(new Date(2026, 11, 7, 14, 31)), { year: 2026, month: 12, day: 7, hour: 15, minute: 0 });
  assert.deepEqual(roundUpToNextThirtyMinSlot(new Date(2026, 11, 31, 23, 45)), { year: 2027, month: 1, day: 1, hour: 0, minute: 0 });
});

// ---------------------------------------------------------------------------
// 3. Date key / ISO conversions / label
// ---------------------------------------------------------------------------

test('toLocalDateKey passes through real YYYY-MM-DD keys and rejects invalid input', () => {
  assert.equal(toLocalDateKey('2026-12-31'), '2026-12-31');
  assert.equal(toLocalDateKey('  2026-12-31  '), '2026-12-31');
  assert.equal(toLocalDateKey('2028-02-29'), '2028-02-29');
  assert.equal(toLocalDateKey('2026-02-29'), null);
  assert.equal(toLocalDateKey('2026-02-30'), null);
  assert.equal(toLocalDateKey('2026-13-01'), null);
  assert.equal(toLocalDateKey('2026-00-10'), null);
  assert.equal(toLocalDateKey('invalid'), null);
  assert.equal(toLocalDateKey(''), null);
  assert.equal(toLocalDateKey('   '), null);
  assert.equal(toLocalDateKey(null), null);
  assert.equal(toLocalDateKey(undefined), null);
  assert.equal(toLocalDateKey(new Date(Number.NaN)), null);
});

test('toLocalDateKey converts Dates and ISO timestamps to the local calendar date', () => {
  assert.equal(toLocalDateKey(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
  assert.equal(toLocalDateKey(new Date(2027, 0, 1, 0, 0)), '2027-01-01');
  assert.equal(toLocalDateKey(localIso(2026, 12, 31, 23, 30)), '2026-12-31');
  assert.equal(toLocalDateKey(localIso(2026, 3, 1, 0, 0)), '2026-03-01');
});

test('parseIsoToLocalParts / localPartsToIso round-trip local wall-clock time', () => {
  const parts: LocalDateTimeParts = { year: 2026, month: 12, day: 31, hour: 16, minute: 0 };
  const iso = localPartsToIso(parts);
  assert.match(iso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/);
  assert.deepEqual(parseIsoToLocalParts(iso), parts);
  assert.equal(localPartsToIso(partsOf(iso)), iso);

  const leap: LocalDateTimeParts = { year: 2028, month: 2, day: 29, hour: 9, minute: 30 };
  assert.deepEqual(parseIsoToLocalParts(localPartsToIso(leap)), leap);

  // Bare date keys are local midnight (not UTC midnight).
  assert.deepEqual(parseIsoToLocalParts('2026-12-29'), { year: 2026, month: 12, day: 29, hour: 0, minute: 0 });
  assert.equal(parseIsoToLocalParts('2026-02-30'), null);
  assert.equal(parseIsoToLocalParts('invalid'), null);
  assert.equal(parseIsoToLocalParts(''), null);
  assert.equal(parseIsoToLocalParts(null), null);
  assert.equal(parseIsoToLocalParts(undefined), null);
});

test('formatFrostedDateTimeLabel renders zero-padded YYYY/MM/DD HH:mm or the empty label', () => {
  assert.equal(formatFrostedDateTimeLabel(localIso(2026, 12, 31, 16, 0)), '2026/12/31 16:00');
  assert.equal(formatFrostedDateTimeLabel(localIso(2027, 1, 5, 7, 5)), '2027/01/05 07:05');
  assert.equal(formatFrostedDateTimeLabel(null), '未设置');
  assert.equal(formatFrostedDateTimeLabel(undefined), '未设置');
  assert.equal(formatFrostedDateTimeLabel(''), '未设置');
  assert.equal(formatFrostedDateTimeLabel('invalid'), '未设置');
  assert.equal(formatFrostedDateTimeLabel(null, '长期有效'), '长期有效');
  assert.equal(formatFrostedDateTimeLabel('nope', '—'), '—');
});

// ---------------------------------------------------------------------------
// 4. shiftIsoByDays (上一天 / 下一天)
// ---------------------------------------------------------------------------

test('shiftIsoByDays: 上一天 / 下一天 preserve local HH:mm', () => {
  const base = localIso(2026, 12, 30, 16, 30);
  assert.deepEqual(partsOf(shiftIsoByDays(base, -1)), { year: 2026, month: 12, day: 29, hour: 16, minute: 30 });
  assert.deepEqual(partsOf(shiftIsoByDays(base, 1)), { year: 2026, month: 12, day: 31, hour: 16, minute: 30 });
  assert.deepEqual(partsOf(shiftIsoByDays(base, 0)), partsOf(base));
  // Fractional deltas are truncated.
  assert.deepEqual(partsOf(shiftIsoByDays(base, 1.9)), { year: 2026, month: 12, day: 31, hour: 16, minute: 30 });
});

test('shiftIsoByDays rolls over months, leap days and years', () => {
  assert.deepEqual(partsOf(shiftIsoByDays(localIso(2026, 3, 1, 9, 0), -1)), { year: 2026, month: 2, day: 28, hour: 9, minute: 0 });
  assert.deepEqual(partsOf(shiftIsoByDays(localIso(2028, 3, 1, 9, 0), -1)), { year: 2028, month: 2, day: 29, hour: 9, minute: 0 });
  assert.deepEqual(partsOf(shiftIsoByDays(localIso(2026, 12, 31, 23, 30), 1)), { year: 2027, month: 1, day: 1, hour: 23, minute: 30 });
  assert.deepEqual(partsOf(shiftIsoByDays(localIso(2027, 1, 1, 0, 0), -1)), { year: 2026, month: 12, day: 31, hour: 0, minute: 0 });
});

test('shiftIsoByDays seeds an empty value from the fallback anchor, else now rounded up', () => {
  const anchor = localIso(2026, 12, 31, 9, 15);
  assert.deepEqual(partsOf(shiftIsoByDays(null, 1, anchor)), { year: 2027, month: 1, day: 1, hour: 9, minute: 15 });
  assert.deepEqual(partsOf(shiftIsoByDays('', -1, anchor)), { year: 2026, month: 12, day: 30, hour: 9, minute: 15 });
  assert.deepEqual(partsOf(shiftIsoByDays('garbage', 0, anchor)), { year: 2026, month: 12, day: 31, hour: 9, minute: 15 });

  const now = new Date(2026, 11, 7, 14, 1);
  assert.deepEqual(partsOf(shiftIsoByDays(null, 0, null, now)), { year: 2026, month: 12, day: 7, hour: 14, minute: 30 });
  assert.deepEqual(partsOf(shiftIsoByDays(undefined, 1, undefined, now)), { year: 2026, month: 12, day: 8, hour: 14, minute: 30 });
  assert.deepEqual(partsOf(shiftIsoByDays(null, -1, 'invalid', now)), { year: 2026, month: 12, day: 6, hour: 14, minute: 30 });
  assert.deepEqual(
    partsOf(shiftIsoByDays(null, 0, null, new Date(2026, 11, 31, 23, 45))),
    { year: 2027, month: 1, day: 1, hour: 0, minute: 0 },
  );
});

test('selectDateKeyPreservingTime / selectTimeSlotPreservingDate keep the other half of the value', () => {
  const current = localIso(2026, 12, 30, 16, 30);
  assert.deepEqual(partsOf(selectDateKeyPreservingTime(current, '2027-01-02') as string), { year: 2027, month: 1, day: 2, hour: 16, minute: 30 });
  assert.equal(selectDateKeyPreservingTime(current, '2026-02-30'), null);
  // No value: anchor time snapped to a slot, else now rounded up.
  assert.deepEqual(
    partsOf(selectDateKeyPreservingTime(null, '2026-12-29', localIso(2026, 12, 31, 16, 10)) as string),
    { year: 2026, month: 12, day: 29, hour: 16, minute: 0 },
  );
  assert.deepEqual(
    partsOf(selectDateKeyPreservingTime(null, '2026-12-29', null, new Date(2026, 11, 7, 10, 5)) as string),
    { year: 2026, month: 12, day: 29, hour: 10, minute: 30 },
  );

  assert.deepEqual(partsOf(selectTimeSlotPreservingDate(current, 9, 0)), { year: 2026, month: 12, day: 30, hour: 9, minute: 0 });
  assert.deepEqual(
    partsOf(selectTimeSlotPreservingDate(null, 18, 30, localIso(2026, 12, 31, 7, 0))),
    { year: 2026, month: 12, day: 31, hour: 18, minute: 30 },
  );
  assert.deepEqual(
    partsOf(selectTimeSlotPreservingDate(null, 23, 30, null, new Date(2026, 11, 7, 23, 50))),
    { year: 2026, month: 12, day: 7, hour: 23, minute: 30 },
  );
});

// ---------------------------------------------------------------------------
// 5. Event day highlighting
// ---------------------------------------------------------------------------

test('getEventDayHighlight marks start, in_range and end for a multi-day event', () => {
  const start = '2026-12-29';
  const end = '2026-12-31';
  assert.equal(getEventDayHighlight('2026-12-28', start, end), 'none');
  assert.equal(getEventDayHighlight('2026-12-29', start, end), 'start');
  assert.equal(getEventDayHighlight('2026-12-30', start, end), 'in_range');
  assert.equal(getEventDayHighlight('2026-12-31', start, end), 'end');
  assert.equal(getEventDayHighlight('2027-01-01', start, end), 'none');
  assert.deepEqual(resolveEventDayBounds(start, end), { kind: 'range', startKey: start, endKey: end });
});

test('getEventDayHighlight tags a single-day event exactly once as single', () => {
  const day = '2026-12-31';
  const highlight = getEventDayHighlight(day, day, day);
  assert.equal(highlight, 'single');
  assert.notEqual(highlight, 'start');
  assert.notEqual(highlight, 'end');
  assert.equal(getEventDayHighlight('2026-12-30', day, day), 'none');
  assert.equal(getEventDayHighlight('2027-01-01', day, day), 'none');
  assert.deepEqual(resolveEventDayBounds(day, day), { kind: 'single', dateKey: day });
});

test('getEventDayHighlight handles a single bound, no bounds, inverted bounds and invalid keys', () => {
  assert.equal(getEventDayHighlight('2026-12-29', '2026-12-29', null), 'single');
  assert.equal(getEventDayHighlight('2026-12-30', '2026-12-29', null), 'none');
  assert.equal(getEventDayHighlight('2026-12-31', undefined, '2026-12-31'), 'single');
  assert.equal(getEventDayHighlight('2026-12-31', '', '2026-12-31'), 'single');
  assert.equal(getEventDayHighlight('2026-12-31', null, null), 'none');
  assert.equal(getEventDayHighlight('2026-12-31', 'bad', 'worse'), 'none');

  // Inverted bounds are swapped defensively.
  assert.equal(getEventDayHighlight('2026-12-29', '2026-12-31', '2026-12-29'), 'start');
  assert.equal(getEventDayHighlight('2026-12-30', '2026-12-31', '2026-12-29'), 'in_range');
  assert.equal(getEventDayHighlight('2026-12-31', '2026-12-31', '2026-12-29'), 'end');

  assert.equal(getEventDayHighlight('2026-02-30', '2026-02-01', '2026-03-31'), 'none');
  assert.equal(getEventDayHighlight('not-a-date', '2026-12-29', '2026-12-31'), 'none');
});

test('getEventDayHighlight normalizes ISO timestamps to local date keys', () => {
  const start = localIso(2026, 12, 29, 10, 0);
  const end = localIso(2026, 12, 31, 17, 30);
  assert.equal(getEventDayHighlight('2026-12-29', start, end), 'start');
  assert.equal(getEventDayHighlight('2026-12-30', start, end), 'in_range');
  assert.equal(getEventDayHighlight('2026-12-31', start, end), 'end');
  // Same local day, different times → still a single-day event.
  assert.equal(getEventDayHighlight('2026-12-31', localIso(2026, 12, 31, 9, 0), end), 'single');
});

// ---------------------------------------------------------------------------
// 6. Calendar month grid
// ---------------------------------------------------------------------------

test('buildCalendarMonthGrid always returns 42 Monday-first cells', () => {
  assert.deepEqual([...CALENDAR_WEEKDAY_LABELS], ['一', '二', '三', '四', '五', '六', '日']);
  for (let month = 1; month <= 12; month += 1) {
    const cells = buildCalendarMonthGrid(2026, month, new Date(2026, 0, 1, 12));
    assert.equal(cells.length, 42, `month ${month}`);
    for (let row = 0; row < 6; row += 1) {
      const cell = cells[row * 7];
      assert.equal(new Date(cell.year, cell.month - 1, cell.day).getDay(), 1, `month ${month} row ${row} starts on Monday`);
    }
    const first = cells.findIndex(cell => cell.inCurrentMonth);
    assert.equal(cells[first].day, 1);
    assert.ok(first < 7);
  }
});

test('buildCalendarMonthGrid flags in-month cells and today', () => {
  // 2026-12-01 is a Tuesday → one leading cell from November.
  const december = buildCalendarMonthGrid(2026, 12, new Date(2026, 11, 7, 9, 0));
  assert.equal(december[0].dateKey, '2026-11-30');
  assert.equal(december[0].inCurrentMonth, false);
  assert.equal(december[1].dateKey, '2026-12-01');
  assert.equal(december[1].inCurrentMonth, true);
  assert.equal(december[31].dateKey, '2026-12-31');
  assert.equal(december[41].dateKey, '2027-01-10');
  assert.equal(december[41].inCurrentMonth, false);
  assert.equal(december.filter(cell => cell.inCurrentMonth).length, 31);
  assert.deepEqual(december.filter(cell => cell.isToday).map(cell => cell.dateKey), ['2026-12-07']);
  assert.equal(new Set(december.map(cell => cell.dateKey)).size, 42);

  // 2026-06-01 is a Monday → no leading cells.
  const june = buildCalendarMonthGrid(2026, 6, new Date(2026, 11, 7, 9, 0));
  assert.equal(june[0].dateKey, '2026-06-01');
  assert.equal(june.filter(cell => cell.isToday).length, 0);

  // 2026-02-01 is a Sunday → six leading cells from January.
  const february = buildCalendarMonthGrid(2026, 2, new Date(2026, 1, 28, 12));
  assert.equal(february[0].dateKey, '2026-01-26');
  assert.equal(february[6].dateKey, '2026-02-01');
  assert.equal(february.filter(cell => cell.inCurrentMonth).length, 28);
  assert.equal(february.find(cell => cell.isToday)?.dateKey, '2026-02-28');
});

test('shiftCalendarMonth and resolveInitialViewMonth', () => {
  assert.deepEqual(shiftCalendarMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(shiftCalendarMonth(2026, 1, -1), { year: 2025, month: 12 });
  assert.deepEqual(shiftCalendarMonth(2026, 5, -17), { year: 2024, month: 12 });
  assert.deepEqual(shiftCalendarMonth(2026, 5, 0), { year: 2026, month: 5 });

  const today = new Date(2026, 11, 7, 12);
  assert.deepEqual(resolveInitialViewMonth(localIso(2027, 2, 3, 10), null, '2026-12-29', null, today), { year: 2027, month: 2 });
  assert.deepEqual(resolveInitialViewMonth(null, localIso(2027, 3, 1, 10), '2026-12-29', null, today), { year: 2027, month: 3 });
  assert.deepEqual(resolveInitialViewMonth(null, null, '2027-01-04', '2027-01-05', today), { year: 2027, month: 1 });
  assert.deepEqual(resolveInitialViewMonth(null, null, null, null, today), { year: 2026, month: 12 });
});

// ---------------------------------------------------------------------------
// 7. ChildLinkExpiryTabs state machine
// ---------------------------------------------------------------------------

test('clamp helpers produce finite integers within range', () => {
  assert.equal(clampFollowMotherOffset(Number.NaN), 0);
  assert.equal(clampFollowMotherOffset(Number.POSITIVE_INFINITY), 0);
  assert.equal(clampFollowMotherOffset(400), 365);
  assert.equal(clampFollowMotherOffset(-400), -365);
  assert.equal(clampFollowMotherOffset(2.7), 2);
  assert.equal(clampFollowMotherOffset(-2.7), -2);
  assert.ok(Object.is(clampFollowMotherOffset(-0.4), 0));

  assert.equal(clampCustomExpiryDays(Number.NaN), 0);
  assert.equal(clampCustomExpiryDays(Number.NEGATIVE_INFINITY), 0);
  assert.equal(clampCustomExpiryDays(-5), 0);
  assert.equal(clampCustomExpiryDays(500), 365);
  assert.equal(clampCustomExpiryDays(7.9), 7);
});

test('default follows the mother link; offsets relabel Tab 1 and clamp', () => {
  assert.deepEqual(DEFAULT_CHILD_LINK_EXPIRY, { mode: 'follow_mother', offsetDays: 0 });
  assert.ok(Object.isFrozen(DEFAULT_CHILD_LINK_EXPIRY));
  assert.equal(getFollowMotherTabLabel(DEFAULT_CHILD_LINK_EXPIRY), '跟随母链接');
  assert.equal(getCustomExpiryTabLabel(DEFAULT_CHILD_LINK_EXPIRY), '自定日期时间');

  const before = setFollowMotherOffset(DEFAULT_CHILD_LINK_EXPIRY, -3);
  assert.deepEqual(before, { mode: 'follow_mother', offsetDays: -3 });
  assert.equal(getFollowMotherTabLabel(before), '母链接前 3 天');

  const after = setFollowMotherOffset(before, 5);
  assert.equal(getFollowMotherTabLabel(after), '母链接后 5 天');

  assert.deepEqual(setFollowMotherOffset(after, 999), { mode: 'follow_mother', offsetDays: 365 });
  assert.deepEqual(setFollowMotherOffset(after, -999), { mode: 'follow_mother', offsetDays: -365 });
  assert.deepEqual(setFollowMotherOffset(after, Number.NaN), { mode: 'follow_mother', offsetDays: 0 });

  assert.equal(describeFollowMotherOffset(-3), '提前 3 天');
  assert.equal(describeFollowMotherOffset(0), '与母链接同步');
  assert.equal(describeFollowMotherOffset(7), '延后 7 天');
});

test('follow_mother with a long-term mother degrades to long-term', () => {
  for (const offsetDays of [-3, 5]) {
    assert.deepEqual(
      resolveEffectiveChildExpiry({ mode: 'follow_mother', offsetDays }, null),
      { expiresAt: null, isLongTerm: true, degradedBecauseMotherLongTerm: true },
    );
  }
  assert.deepEqual(
    resolveEffectiveChildExpiry({ mode: 'follow_mother', offsetDays: 0 }, null),
    { expiresAt: null, isLongTerm: true, degradedBecauseMotherLongTerm: false },
  );
  // Empty / invalid mother expiry is treated as long-term too.
  assert.equal(resolveEffectiveChildExpiry({ mode: 'follow_mother', offsetDays: 2 }, '').isLongTerm, true);
  assert.equal(resolveEffectiveChildExpiry({ mode: 'follow_mother', offsetDays: 2 }, 'invalid').isLongTerm, true);
});

test('follow_mother with a finite mother shifts by exact whole days', () => {
  const mother = '2026-12-31T07:00:00.000Z';
  assert.deepEqual(
    resolveEffectiveChildExpiry({ mode: 'follow_mother', offsetDays: -2 }, mother),
    { expiresAt: '2026-12-29T07:00:00.000Z', isLongTerm: false, degradedBecauseMotherLongTerm: false },
  );
  assert.deepEqual(
    resolveEffectiveChildExpiry({ mode: 'follow_mother', offsetDays: 3 }, mother),
    { expiresAt: '2027-01-03T07:00:00.000Z', isLongTerm: false, degradedBecauseMotherLongTerm: false },
  );
  assert.equal(resolveEffectiveChildExpiry({ mode: 'follow_mother', offsetDays: 0 }, mother).expiresAt, mother);
});

test('custom tab flow: long-term → days → exact datetime → reset to days → back to follow_mother', () => {
  const nowMs = Date.UTC(2026, 11, 7, 3, 0, 0);
  const exactIso = localIso(2026, 12, 31, 16, 0);

  // Tab 1 with a remembered offset, then switch to Tab 2.
  const follow = setFollowMotherOffset(DEFAULT_CHILD_LINK_EXPIRY, -3);
  const firstClick = clickCustomExpiryTab(follow);
  assert.deepEqual(firstClick, { next: { mode: 'custom', days: 0, exactAt: null }, resetToDays: false });
  assert.equal(getCustomExpiryTabLabel(firstClick.next), '自定（长期有效）');
  assert.equal(getFollowMotherTabLabel(firstClick.next), '跟随母链接');
  assert.deepEqual(
    resolveEffectiveChildExpiry(firstClick.next, '2026-12-31T07:00:00.000Z', nowMs),
    { expiresAt: null, isLongTerm: true, degradedBecauseMotherLongTerm: false },
  );

  // Remembered days are restored when re-entering Tab 2.
  assert.deepEqual(clickCustomExpiryTab(follow, 30).next, { mode: 'custom', days: 30, exactAt: null });

  // Clicking the already-active Tab 2 without an exact datetime is a no-op (popover toggles).
  const idle = clickCustomExpiryTab(firstClick.next);
  assert.equal(idle.next, firstClick.next);
  assert.equal(idle.resetToDays, false);

  // Top days input.
  const fourteen = setCustomExpiryDays(firstClick.next, 14);
  assert.deepEqual(fourteen, { mode: 'custom', days: 14, exactAt: null });
  assert.equal(getCustomExpiryTabLabel(fourteen), '领取后 14 天');
  assert.deepEqual(
    resolveEffectiveChildExpiry(fourteen, null, nowMs),
    { expiresAt: new Date(nowMs + 14 * DAY_MS).toISOString(), isLongTerm: false, degradedBecauseMotherLongTerm: false },
  );
  assert.deepEqual(setCustomExpiryDays(fourteen, 400), { mode: 'custom', days: 365, exactAt: null });

  // Exact datetime below: preserves days, relabels Tab 2, locks the days input.
  const exact = selectCustomExactDateTime(fourteen, exactIso);
  assert.deepEqual(exact, { mode: 'custom', days: 14, exactAt: exactIso });
  assert.equal(getCustomExpiryTabLabel(exact), '2026/12/31 16:00');
  assert.equal(setCustomExpiryDays(exact, 30), exact);
  assert.deepEqual(
    resolveEffectiveChildExpiry(exact, null, nowMs),
    { expiresAt: exactIso, isLongTerm: false, degradedBecauseMotherLongTerm: false },
  );

  // Clicking Tab 2 again resets to days.
  const reset = clickCustomExpiryTab(exact);
  assert.deepEqual(reset, { next: { mode: 'custom', days: 14, exactAt: null }, resetToDays: true });
  assert.equal(getCustomExpiryTabLabel(reset.next), '领取后 14 天');
  assert.deepEqual(setCustomExpiryDays(reset.next, 30), { mode: 'custom', days: 30, exactAt: null });

  // Back to Tab 1 restores the remembered offset.
  const back = activateFollowMotherTab(reset.next, -3);
  assert.deepEqual(back, { mode: 'follow_mother', offsetDays: -3 });
  assert.equal(getFollowMotherTabLabel(back), '母链接前 3 天');
  assert.equal(getCustomExpiryTabLabel(back), '自定日期时间');
  // Already on Tab 1: keeps the current offset regardless of the remembered one.
  assert.deepEqual(activateFollowMotherTab({ mode: 'follow_mother', offsetDays: 7 }, -3), { mode: 'follow_mother', offsetDays: 7 });
  assert.deepEqual(activateFollowMotherTab(reset.next), { mode: 'follow_mother', offsetDays: 0 });
});

test('selectCustomExactDateTime from follow_mother starts with days 0', () => {
  const iso = localIso(2027, 1, 3, 10, 30);
  assert.deepEqual(selectCustomExactDateTime(DEFAULT_CHILD_LINK_EXPIRY, iso), { mode: 'custom', days: 0, exactAt: iso });
});

// ---------------------------------------------------------------------------
// 8. DB field mapping
// ---------------------------------------------------------------------------

test('toChildExpiryDbFields / fromChildExpiryDbFields round-trip follow_mother offsets', () => {
  for (const offsetDays of [0, -3, 7]) {
    const value: ChildLinkExpiryValue = { mode: 'follow_mother', offsetDays };
    const fields = toChildExpiryDbFields(value);
    assert.deepEqual(fields, {
      childExpiryMode: 'follow_mother',
      childExpiryOffsetDays: offsetDays,
      childExpiryDays: null,
      childExpiryExactAt: null,
    });
    assert.deepEqual(fromChildExpiryDbFields(fields), value);
  }
});

test('toChildExpiryDbFields / fromChildExpiryDbFields round-trip custom values', () => {
  const longTerm: ChildLinkExpiryValue = { mode: 'custom', days: 0, exactAt: null };
  const longTermFields = toChildExpiryDbFields(longTerm);
  assert.deepEqual(longTermFields, {
    childExpiryMode: 'custom',
    childExpiryOffsetDays: 0,
    childExpiryDays: null,
    childExpiryExactAt: null,
  });
  assert.deepEqual(fromChildExpiryDbFields(longTermFields), longTerm);

  const days: ChildLinkExpiryValue = { mode: 'custom', days: 14, exactAt: null };
  const daysFields = toChildExpiryDbFields(days);
  assert.deepEqual(daysFields, {
    childExpiryMode: 'custom',
    childExpiryOffsetDays: 0,
    childExpiryDays: 14,
    childExpiryExactAt: null,
  });
  assert.deepEqual(fromChildExpiryDbFields(daysFields), days);

  const iso = localIso(2026, 12, 31, 16, 0);
  const exactFields = toChildExpiryDbFields({ mode: 'custom', days: 14, exactAt: iso });
  assert.deepEqual(exactFields, {
    childExpiryMode: 'custom',
    childExpiryOffsetDays: 0,
    childExpiryDays: null,
    childExpiryExactAt: iso,
  });
  // The DB keeps only the exact datetime, so the remembered days do not survive.
  assert.deepEqual(fromChildExpiryDbFields(exactFields), { mode: 'custom', days: 0, exactAt: iso });
});

test('toChildExpiryDbFields always satisfies the DB CHECK invariants', () => {
  const iso = localIso(2026, 12, 31, 16, 0);
  const samples: ChildLinkExpiryValue[] = [
    { mode: 'follow_mother', offsetDays: 0 },
    { mode: 'follow_mother', offsetDays: -999 },
    { mode: 'follow_mother', offsetDays: Number.NaN },
    { mode: 'custom', days: 0, exactAt: null },
    { mode: 'custom', days: -4, exactAt: null },
    { mode: 'custom', days: 1, exactAt: null },
    { mode: 'custom', days: 9999, exactAt: null },
    { mode: 'custom', days: 14, exactAt: iso },
    { mode: 'custom', days: 0, exactAt: iso },
  ];
  for (const sample of samples) {
    const fields = toChildExpiryDbFields(sample);
    assert.ok(!(fields.childExpiryDays !== null && fields.childExpiryExactAt !== null), 'days and exactAt never both set');
    if (fields.childExpiryDays !== null) {
      assert.ok(Number.isInteger(fields.childExpiryDays) && fields.childExpiryDays >= 1 && fields.childExpiryDays <= 365);
    }
    assert.ok(Number.isInteger(fields.childExpiryOffsetDays));
    assert.ok(fields.childExpiryOffsetDays >= -365 && fields.childExpiryOffsetDays <= 365);
    if (fields.childExpiryMode === 'custom') assert.equal(fields.childExpiryOffsetDays, 0);
    else {
      assert.equal(fields.childExpiryDays, null);
      assert.equal(fields.childExpiryExactAt, null);
    }
  }
});

test('fromChildExpiryDbFields maps legacy modes and falls back safely', () => {
  const iso = '2026-12-31T07:00:00.000Z';

  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'inherit', childExpiryOffsetDays: 2 }), { mode: 'follow_mother', offsetDays: 2 });
  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'inherit', childExpiryOffsetDays: null }), { mode: 'follow_mother', offsetDays: 0 });
  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'follow_mother', childExpiryOffsetDays: -900 }), { mode: 'follow_mother', offsetDays: -365 });

  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'until_event_end', childExpiryExactAt: iso }), { mode: 'custom', days: 0, exactAt: iso });
  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'until_event_end' }), { mode: 'follow_mother', offsetDays: 0 });
  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'until_event_end', childExpiryExactAt: 'nope' }), { mode: 'follow_mother', offsetDays: 0 });

  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'days', childExpiryDays: 30 }), { mode: 'custom', days: 30, exactAt: null });
  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'days', childExpiryDays: 999 }), { mode: 'custom', days: 365, exactAt: null });
  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'days', childExpiryDays: null }), { mode: 'custom', days: 0, exactAt: null });

  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'never' }), { mode: 'custom', days: 0, exactAt: null });

  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'custom', childExpiryExactAt: '', childExpiryDays: 5 }), { mode: 'custom', days: 5, exactAt: null });
  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'custom', childExpiryExactAt: 'garbage', childExpiryDays: 5 }), { mode: 'custom', days: 5, exactAt: null });

  const fromNull = fromChildExpiryDbFields(null);
  assert.deepEqual(fromNull, DEFAULT_CHILD_LINK_EXPIRY);
  assert.notEqual(fromNull, DEFAULT_CHILD_LINK_EXPIRY, 'fallback is a fresh, mutable copy');
  assert.equal(Object.isFrozen(fromNull), false);
  assert.deepEqual(fromChildExpiryDbFields(undefined), DEFAULT_CHILD_LINK_EXPIRY);
  assert.deepEqual(fromChildExpiryDbFields({}), DEFAULT_CHILD_LINK_EXPIRY);
  assert.deepEqual(fromChildExpiryDbFields({ childExpiryMode: 'weird', childExpiryDays: 9 }), DEFAULT_CHILD_LINK_EXPIRY);
});
