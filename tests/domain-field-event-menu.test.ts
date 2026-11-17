import assert from 'node:assert/strict';
import test from 'node:test';
import type { EventMapRow } from '../src/lib/event-maps.ts';
import { fieldEventDayLabel, groupFieldEventMaps } from '../src/lib/field-event-menu.ts';

const first = '2026-11-17';
const second = '2026-11-18';
const third = '2026-11-19';
const venue = { id: 'venue', name: '会展中心' };
const hall = { id: 'hall', name: '展厅', venue };

function map(id: string, day: string | null, location = hall): EventMapRow {
  return { id, name: id, event_day: day, hall: location, template: { version: 1 } };
}

test('field event menu keeps each map from the same hall and day selectable', () => {
  const groups = groupFieldEventMaps([map('一般地图', first), map('摊位图', first), map('第二天地图', second)], second);
  assert.deepEqual(groups.map(group => group.date), [second, first]);
  assert.deepEqual(groups[1].halls, [{ key: hall.id, name: hall.name, venueName: venue.name,
    maps: [map('一般地图', first), map('摊位图', first)] }]);
});

test('field event menu preserves accessible task-only days, undated maps and separate hall identities', () => {
  const otherHall = { ...hall, id: 'other-hall', venue: { ...venue, id: 'other-venue' } };
  const groups = groupFieldEventMaps([map('第一地图', first), map('异会场地图', first, otherHall), map('无指定日期', null)], third, [third]);
  assert.deepEqual(groups.map(group => [group.date, group.halls.length]), [[third, 0], [first, 2], [null, 1]]);
  assert.equal(fieldEventDayLabel(third, [first, second, third]), '第3天 · 2026-11-19');
  assert.equal(fieldEventDayLabel(null), '未指定日期');
});
