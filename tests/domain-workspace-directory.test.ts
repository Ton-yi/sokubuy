import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizedDirectoryActivity, parseTeamActivityDirectory, sortDirectoryActivities, teamDirectoryTab } from '../src/lib/workspace-directory.ts';
import type { EventRow } from '../src/lib/workspace-selection.ts';

const teamId = '10000000-0000-4000-8000-000000000001';
const otherTeamId = '10000000-0000-4000-8000-000000000002';
const eventId = '20000000-0000-4000-8000-000000000001';
const entry = { id: eventId, name: '秋季活动', status: 'prepared', startsAt: null, days: ['2026-11-14'], locations: [],
  canEnter: false, canJoin: true, canManage: false, membershipMode: 'selected' as const };
const directory = { teamId, teamName: '跑摊组', teamRole: 'owner', canManage: true, events: [entry] };
const authorized: EventRow = { id: eventId, team_id: teamId, name: '秋季活动', status: 'prepared', starts_at: null, role: 'runner' };

test('team tabs are mutually exclusive and never turn team ownership into an activity role', () => {
  assert.equal(teamDirectoryTab({ id: teamId, name: '组', role: 'owner' }), 'owned');
  assert.equal(teamDirectoryTab({ id: teamId, name: '组', role: 'admin' }), 'managing');
  assert.equal(teamDirectoryTab({ id: teamId, name: '组', role: 'member' }), 'participating');
  assert.equal(teamDirectoryTab({ id: teamId, name: '组', role: 'guest' }), 'participating');
  const result = authorizedDirectoryActivity({ ...entry, canEnter: true }, teamId, [authorized]);
  assert.equal(result?.role, 'runner');
});

test('directory visibility alone cannot authorize navigation and a fresh denial wins', () => {
  assert.equal(authorizedDirectoryActivity(entry, teamId, [authorized]), undefined);
  assert.equal(authorizedDirectoryActivity({ ...entry, canEnter: true }, teamId, []), undefined);
  assert.equal(authorizedDirectoryActivity({ ...entry, canEnter: true }, teamId, [{ ...authorized, team_id: otherTeamId }]), undefined);
  assert.equal(authorizedDirectoryActivity({ ...entry, canEnter: true }, teamId, [authorized]), authorized);
});

test('directory grants opt-in independently from existing access and defaults to read-only with older responses', () => {
  assert.equal(parseTeamActivityDirectory(directory, teamId).events[0].canJoin, true);
  assert.equal(parseTeamActivityDirectory({ ...directory, events: [{ ...entry, canJoin: undefined }] }, teamId).events[0].canJoin, false);
  assert.throws(() => parseTeamActivityDirectory({ ...directory, events: [{ ...entry, canJoin: 'yes' }] }, teamId));
});

test('preview uses only venue and hall names from a scoped directory response', () => {
  const location = { venueName: '展览中心', hallNames: ['第一展厅'], privateMapId: 'ignored' };
  assert.deepEqual(parseTeamActivityDirectory({ ...directory, events: [{ ...entry, locations: [location] }] }, teamId).events[0].locations,
    [{ venueName: '展览中心', hallNames: ['第一展厅'] }]);
  assert.deepEqual(parseTeamActivityDirectory({ ...directory, events: [{ ...entry, locations: undefined }] }, teamId).events[0].locations, []);
});

test('directory response is bound to its requested team and current server role', () => {
  assert.equal(parseTeamActivityDirectory(directory, teamId).events[0].canEnter, false);
  assert.throws(() => parseTeamActivityDirectory(directory, otherTeamId));
  assert.throws(() => parseTeamActivityDirectory({ ...directory, teamRole: 'member' }, teamId));
  assert.equal(parseTeamActivityDirectory({ ...directory, teamRole: 'member', canManage: false }, teamId).canManage, false);
});

test('directory rejects inconsistent grants, duplicate IDs and impossible dates', () => {
  assert.throws(() => parseTeamActivityDirectory({ ...directory, events: [{ ...entry, canManage: true }] }, teamId));
  assert.throws(() => parseTeamActivityDirectory({ ...directory, events: [entry, entry] }, teamId));
  assert.throws(() => parseTeamActivityDirectory({ ...directory, events: [{ ...entry, days: ['2026-02-30'] }] }, teamId));
  assert.throws(() => parseTeamActivityDirectory({ ...directory, events: [{ ...entry, days: ['2026-11-14', '2026-11-14'] }] }, teamId));
  assert.throws(() => parseTeamActivityDirectory({ ...directory, events: [{ ...entry, status: 'invented' }] }, teamId));
});

test('activity ordering prioritizes current work then dates without mutating the source', () => {
  const entries = [
    { id: 'closed', name: '旧活动', status: 'closed', startsAt: '2026-01-01T00:00:00Z' },
    { id: 'future', name: '后一天', status: 'prepared', startsAt: '2026-12-02T00:00:00Z' },
    { id: 'current', name: '当前', status: 'active', startsAt: null },
    { id: 'first', name: '前一天', status: 'prepared', startsAt: '2026-12-01T00:00:00Z' },
  ];
  assert.deepEqual(sortDirectoryActivities(entries).map(value => value.id), ['current', 'first', 'future', 'closed']);
  assert.equal(entries[0].id, 'closed');
});
