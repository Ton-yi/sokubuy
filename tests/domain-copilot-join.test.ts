import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { CopilotProposal } from '../src/lib/ai-copilot.ts';
import { joinCopilotTarget } from '../src/lib/copilot-join.ts';

const userId = randomUUID(), teamId = randomUUID(), eventId = randomUUID();
const draft: CopilotProposal = {
  kind: 'task_batch_proposal', teamId, previewEventId: eventId, eventId: null,
  canJoinToWrite: true, canManageEvent: false, targetEventAccess: 'unjoined_team_event',
  eventName: 'Preview', eventDay: null, hallName: null, boothCode: 'A-01a', boothName: null,
  customerName: 'Customer', boothInfoUrl: null, priority: 'high', orderNote: null,
  items: [{ itemName: 'Book', quantity: 1, unitPriceMinor: null }],
};

function fixture(joinRole: string, finalRole: string, joined = false) {
  const calls: string[] = [];
  const event = { id: eventId, teamId, name: 'Current event', status: 'prepared', startsAt: null,
    priorityMode: 'off', days: [], membershipMode: 'selected' };
  const client = {
    auth: { async getSession() { return { data: { session: { user: { id: userId }, access_token: 'test' } } }; } },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push(name);
      return { setHeader: () => ({ abortSignal: async () => {
        if (name === 'list_team_activity_directory') return { data: {
          teamId, teamName: 'Team', teamRole: 'admin', canManage: true, events: [{
            ...event, canEnter: joined, canManage: joined, canJoin: !joined, joinRole: joined ? null : joinRole,
          }],
        } };
        if (name === 'join_team_activity') {
          assert.deepEqual(args, { p_team_id: teamId, p_event_id: eventId });
          return { data: { teamId, eventId } };
        }
        assert.equal(name, 'list_my_access_spaces');
        return { data: {
          teams: [{ id: teamId, name: 'Team', role: 'admin', isMine: true, canManage: true, membershipKind: 'member' }],
          events: [{ ...event, role: finalRole, teamName: 'Team', teamRole: 'admin', isGuest: false,
            membershipKind: 'member', privacy: 'low', canViewMemberProfiles: true, isMine: finalRole === 'lead',
            canManage: finalRole === 'lead' }],
        } };
      } }) };
    },
  } as unknown as SupabaseClient;
  return { calls, client };
}

test('a stale join button cannot enroll a user whose available role no longer permits writing', async () => {
  const { client, calls } = fixture('runner', 'lead');
  await assert.rejects(joinCopilotTarget(client, userId, draft), /NO_PERMISSION/);
  assert.deepEqual(calls, ['list_team_activity_directory']);
});

test('a successful join RPC alone does not authorize writing a draft', async () => {
  const { client, calls } = fixture('lead', 'runner');
  await assert.rejects(joinCopilotTarget(client, userId, draft), /NO_PERMISSION/);
  assert.deepEqual(calls, ['list_team_activity_directory', 'join_team_activity', 'list_my_access_spaces']);
});

test('joining a preview uses fresh priority settings and retry skips an existing membership', async () => {
  for (const joined of [true, false]) {
    const { client, calls } = fixture('lead', 'lead', joined);
    const result = await joinCopilotTarget(client, userId, draft);
    assert.equal(result.eventId, eventId);
    assert.equal(result.previewEventId, null);
    assert.equal(result.targetEventAccess, 'writable');
    assert.equal(result.priority, 'normal');
    assert.equal(calls.includes('join_team_activity'), !joined);
  }
});
