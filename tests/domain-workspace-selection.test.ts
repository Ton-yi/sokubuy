import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { authorizeWorkspaceSelection, loadAuthorizedWorkspace, readWorkspaceSelection, saveWorkspaceSelection, workspaceSelectionKey, type EventRow, type TeamRow } from '../src/lib/workspace-selection.ts';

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

type RecordRow = Record<string, unknown>;
function pagedClient(tables: Record<string, RecordRow[]>, cap: number, failTable?: string) {
  const calls: Array<{ table: string; from: number; filters: Array<[string, unknown]> }> = [];
  const client = {
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const query = {
        select: (_columns: string, options: { count: string }) => { assert.equal(options.count, 'exact'); return query; },
        order: (_field: string) => query,
        eq: (field: string, value: unknown) => { filters.push([field, value]); return query; },
        range: async (from: number, to: number) => {
          calls.push({ table, from, filters: [...filters] });
          if (table === failTable) return { data: null, count: null, error: new Error('read denied') };
          const rows = tables[table].filter(row => filters.every(([field, value]) => row[field] === value));
          return { data: rows.slice(from, Math.min(to + 1, from + cap)), count: rows.length, error: null };
        },
      };
      return query;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

test('workspace loading follows exact counts past server page caps and filters memberships to this active account', async () => {
  const manyEvents = Array.from({ length: 123 }, (_, index) => ({ id: `event-${index}`, team_id: teamId, name: `活动 ${index}`, status: 'draft', starts_at: null }));
  const tables = {
    teams: [{ id: teamId, name: '管理团队' }, { id: otherTeamId, name: '普通团队' }, { id: 'foreign-team', name: '外部团队' }],
    events: [...manyEvents, { id: 'member-event', team_id: otherTeamId }, { id: 'unjoined-event', team_id: otherTeamId }, { id: 'foreign-event', team_id: 'foreign-team' }],
    team_members: [
      { team_id: teamId, user_id: user, status: 'active', role: 'admin' },
      { team_id: otherTeamId, user_id: user, status: 'active', role: 'member' },
      { team_id: 'foreign-team', user_id: otherUser, status: 'active', role: 'owner' },
      { team_id: 'foreign-team', user_id: user, status: 'revoked', role: 'owner' },
    ],
    event_members: [
      { team_id: teamId, event_id: 'event-122', user_id: user, status: 'active', role: 'lead' },
      { team_id: otherTeamId, event_id: 'member-event', user_id: user, status: 'active', role: 'runner' },
      { team_id: otherTeamId, event_id: 'unjoined-event', user_id: otherUser, status: 'active', role: 'lead' },
      { team_id: otherTeamId, event_id: 'unjoined-event', user_id: user, status: 'revoked', role: 'lead' },
    ],
  };
  const { client, calls } = pagedClient(tables, 17);
  const result = await loadAuthorizedWorkspace(client, user);
  assert.equal(result.teams.length, 2);
  assert.equal(result.events.length, 124);
  assert.equal(result.events.find(event => event.id === 'event-122')?.role, 'lead');
  assert.equal(result.events.find(event => event.id === 'event-0')?.role, null);
  assert.equal(result.events.find(event => event.id === 'member-event')?.role, 'runner');
  assert.equal(result.events.some(event => event.id === 'unjoined-event' || event.id === 'foreign-event'), false);
  assert.ok(calls.some(call => call.table === 'events' && call.from > 50));
  for (const call of calls.filter(call => call.table.endsWith('_members'))) {
    assert.deepEqual(call.filters, [['user_id', user], ['status', 'active']]);
  }
});

test('an incomplete workspace read fails instead of presenting a partial authorized list', async () => {
  const { client } = pagedClient({ teams: [], events: [], team_members: [], event_members: [] }, 17, 'event_members');
  await assert.rejects(loadAuthorizedWorkspace(client, user), /完整读取/);
});
