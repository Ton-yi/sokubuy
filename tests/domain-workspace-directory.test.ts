import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizedDirectoryActivity, defaultTeamDirectoryTab, describeTeamDirectoryActivity, parseTeamActivityDirectory, sortDirectoryActivities, teamDirectoryTab } from '../src/lib/workspace-directory.ts';
import type { EventRow, TeamRow } from '../src/lib/workspace-selection.ts';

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
  const withMeta = parseTeamActivityDirectory({ ...directory, events: [{ ...entry, hasFullAccess: false, joinRole: 'owner' }] }, teamId).events[0];
  assert.equal(withMeta.hasFullAccess, false);
  assert.equal(withMeta.joinRole, 'owner');
  assert.throws(() => parseTeamActivityDirectory({ ...directory, events: [{ ...entry, canJoin: false, joinRole: 'lead' }] }, teamId));
  assert.throws(() => parseTeamActivityDirectory({ ...directory, events: [{ ...entry, canEnter: false, hasFullAccess: true }] }, teamId));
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

test('defaultTeamDirectoryTab selects the first non-empty formal team tab and ignores event guests', () => {
  const guestOnly: TeamRow[] = [{ id: teamId, name: '单场访客', role: 'member', membershipKind: 'event_guest' }];
  assert.equal(defaultTeamDirectoryTab([]), 'participating');
  assert.equal(defaultTeamDirectoryTab(guestOnly), 'participating');
  assert.equal(defaultTeamDirectoryTab([...guestOnly, { id: otherTeamId, name: 'ララバイ', role: 'admin', membershipKind: 'member' }]), 'managing');
  assert.equal(defaultTeamDirectoryTab([{ id: teamId, name: '自有组', role: 'owner', membershipKind: 'member' }]), 'owned');
  assert.equal(defaultTeamDirectoryTab([
    { id: teamId, name: '参与组', role: 'member', membershipKind: 'member' },
    { id: otherTeamId, name: '管理组', role: 'admin', membershipKind: 'member' },
  ]), 'participating');
});

test('describeTeamDirectoryActivity communicates join role, pre-migration fallback, day-only access, and manager mismatch hints', () => {
  const joinableAdmin = describeTeamDirectoryActivity({ ...entry, hasFullAccess: false, joinRole: 'lead' }, 'admin', undefined);
  assert.equal(joinableAdmin.statusLabel, '未加入 · 可作为活动管理者加入');
  assert.equal(joinableAdmin.joinActionLabel, '作为活动管理者加入');
  assert.equal(joinableAdmin.openActionLabel, '查看预览');
  assert.equal(joinableAdmin.tone, 'info');

  const joinableOwner = describeTeamDirectoryActivity({ ...entry, hasFullAccess: false, joinRole: 'owner' }, 'owner', undefined);
  assert.equal(joinableOwner.statusLabel, '未加入 · 可作为活动拥有者加入');
  assert.equal(joinableOwner.joinActionLabel, '作为活动拥有者加入');

  const preMigrationJoinable = describeTeamDirectoryActivity(entry, 'admin', undefined);
  assert.equal(preMigrationJoinable.statusLabel, '未加入 · 可加入活动');
  assert.equal(preMigrationJoinable.joinActionLabel, '加入活动');

  const partialDayAdmin = describeTeamDirectoryActivity({ ...entry, canEnter: true, hasFullAccess: false, canJoin: true, joinRole: 'lead' }, 'admin', authorized);
  assert.equal(partialDayAdmin.statusLabel, '部分举办日已加入 · 可作为活动管理者加入整场');
  assert.equal(partialDayAdmin.joinActionLabel, '以活动管理者加入整场');
  assert.equal(partialDayAdmin.openActionLabel, '进入已加入日期');

  const settlingDayOnlyAdmin = describeTeamDirectoryActivity({ ...entry, status: 'settling', canEnter: true, hasFullAccess: false, canJoin: false }, 'admin', authorized);
  assert.equal(settlingDayOnlyAdmin.statusLabel, '仅部分举办日可访问');
  assert.equal(settlingDayOnlyAdmin.tone, 'neutral');
  assert.equal(settlingDayOnlyAdmin.openActionLabel, '进入已加入日期');
  assert.equal(settlingDayOnlyAdmin.hint, undefined);

  const preMigrationJoinedRunner = describeTeamDirectoryActivity({ ...entry, status: 'settling', canEnter: true, canJoin: false }, 'admin', authorized);
  assert.equal(preMigrationJoinedRunner.statusLabel, '已加入');
  assert.equal(preMigrationJoinedRunner.tone, 'ok');
  assert.equal(preMigrationJoinedRunner.hint, undefined);

  const demotedTeamAdmin = describeTeamDirectoryActivity({ ...entry, canEnter: true, hasFullAccess: true, canJoin: false }, 'admin', authorized);
  assert.equal(demotedTeamAdmin.statusLabel, '已加入 · 活动一般者');
  assert.equal(demotedTeamAdmin.tone, 'warn');
  assert.match(demotedTeamAdmin.hint ?? '', /活动成员/);

  const joinedLead = describeTeamDirectoryActivity({ ...entry, canEnter: true, hasFullAccess: true, canJoin: false }, 'admin', { ...authorized, role: 'lead' });
  assert.equal(joinedLead.statusLabel, '已加入 · 活动管理者');
  assert.equal(joinedLead.tone, 'ok');
  assert.equal(joinedLead.hint, undefined);

  const archived = describeTeamDirectoryActivity({ ...entry, status: 'archived', canEnter: false, hasFullAccess: false, canJoin: false }, 'member', undefined);
  assert.equal(archived.statusLabel, '未加入 · 已归档');
  assert.equal(archived.tone, 'neutral');
});
