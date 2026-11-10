import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeWorkspaceSelection, workspaceFromAccessSpaces, readWorkspaceSelection, saveWorkspaceSelection, workspaceSelectionKey, type EventRow, type TeamRow } from '../src/lib/workspace-selection.ts';

const project = 'abcdefghijklmnopqrst';
const otherProject = 'tsrqponmlkjihgfedcba';
const user = '10000000-0000-4000-8000-000000000001';
const otherUser = '10000000-0000-4000-8000-000000000002';
const teamId = '30000000-0000-4000-8000-000000000001';
const otherTeamId = '30000000-0000-4000-8000-000000000002';
const eventId = '40000000-0000-4000-8000-000000000001';
const teams: TeamRow[] = [{ id: teamId, name: '跑摊组', role: 'owner' }, { id: otherTeamId, name: '另一个组', role: 'member' }];
const events: EventRow[] = [{ id: eventId, team_id: teamId, name: '冬季即売会', status: 'draft', starts_at: null, role: 'lead' }];
function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test('saved workspace choices stay within the project and account and require a new authorization check', () => {
  const storage = memoryStorage();
  const choice = { teamId, eventId };
  saveWorkspaceSelection(storage, project, user, choice);
  assert.deepEqual(readWorkspaceSelection(storage, project, user), choice);
  assert.equal(readWorkspaceSelection(storage, otherProject, user), null);
  assert.equal(readWorkspaceSelection(storage, project, otherUser), null);
  assert.deepEqual(authorizeWorkspaceSelection(choice, teams, events), choice);
  assert.equal(authorizeWorkspaceSelection(choice, [], events), null);
  saveWorkspaceSelection(storage, project, user, null);
  assert.equal(readWorkspaceSelection(storage, project, user), null);
});

test('revoked events clear the active event and cross-team event IDs never resolve', () => {
  assert.deepEqual(authorizeWorkspaceSelection({ teamId, eventId }, teams, []), { teamId, eventId: null });
  assert.deepEqual(authorizeWorkspaceSelection({ teamId: otherTeamId, eventId }, teams, events), { teamId: otherTeamId, eventId: null });
  assert.equal(authorizeWorkspaceSelection({ teamId, eventId }, teams.filter(team => team.id !== teamId), events), null);
  assert.equal(authorizeWorkspaceSelection(null, teams, events), null);
});

test('corrupted and future-version saved choices cannot restore an activity', () => {
  const storage = memoryStorage();
  for (const saved of ['{broken', 'null', JSON.stringify({ schemaVersion: 2, teamId, eventId }), JSON.stringify({ schemaVersion: 1, teamId: 'bad-team', eventId }), JSON.stringify({ schemaVersion: 1, teamId, eventId: 'bad-event' })]) {
    storage.setItem(workspaceSelectionKey(project, user), saved);
    assert.throws(() => readWorkspaceSelection(storage, project, user));
  }
  assert.throws(() => workspaceSelectionKey('bad-project', user));
  assert.throws(() => workspaceSelectionKey(project, 'bad-user'));
});

test('event-only participants get navigation labels without team asset membership', () => {
  const result = workspaceFromAccessSpaces({ teams: [], events: [{ id: eventId, teamId, teamName: '活动所属团队', name: '已加入活动',
    role: 'runner', teamRole: 'member', status: 'draft', startsAt: null, isMine: false, canManage: false,
    isGuest: true, membershipKind: 'event_guest', privacy: 'high', canViewMemberProfiles: false }] });
  assert.deepEqual(result.teams, [{ id: teamId, name: '活动所属团队', role: 'member', membershipKind: 'event_guest' }]);
  assert.equal(result.events[0].isGuest, true);
  assert.equal(result.events[0].canViewMemberProfiles, false);
  assert.deepEqual(authorizeWorkspaceSelection({ teamId, eventId }, result.teams, result.events), { teamId, eventId });
  const revoked = workspaceFromAccessSpaces({ teams: [], events: [] });
  assert.equal(authorizeWorkspaceSelection({ teamId, eventId }, revoked.teams, revoked.events), null);
});

test('a full team membership takes precedence over activity navigation labels', () => {
  const result = workspaceFromAccessSpaces({ teams: [{ id: teamId, name: '管理团队', role: 'admin', isMine: true, canManage: true, membershipKind: 'member' }],
    events: [{ id: eventId, teamId, teamName: '管理团队', name: '活动', role: 'lead', teamRole: 'admin', status: 'draft', startsAt: null,
      isMine: true, canManage: true, isGuest: false, membershipKind: 'member', privacy: 'low', canViewMemberProfiles: true }] });
  assert.equal(result.teams.length, 1);
  assert.equal(result.teams[0].role, 'admin');
  assert.equal(result.teams[0].membershipKind, 'member');
  assert.equal(result.events[0].role, 'lead');
});
