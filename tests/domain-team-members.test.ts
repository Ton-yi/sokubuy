import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import { parseTeamMemberAttempt, updateTeamMember, type TeamMemberAttempt } from '../src/lib/team-members.ts';
import { MemberRpcFailure } from '../src/lib/member-operations.ts';

const userId = '10000000-0000-4000-8000-000000000001';
const targetUserId = '10000000-0000-4000-8000-000000000002';
const opId = '20000000-0000-4000-8000-000000000001';
const teamId = '30000000-0000-4000-8000-000000000001';

function rpcClient(data: unknown, error: { code: string; message?: string } | null = null, status = 200) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const client = {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: userId, is_anonymous: false }, access_token: 'fixture-token' } },
        error: null,
      }),
    },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      return {
        setHeader() {
          return Promise.resolve({ data, error, status });
        },
      };
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

test('parseTeamMemberAttempt preserves valid syncEventLead only on admin promotion and rejects invalid combinations', () => {
  const withSync = parseTeamMemberAttempt({
    id: opId, revision: '3', action: 'set_role', targetUserId, role: 'admin', syncEventLead: true,
  });
  assert.deepEqual(withSync, { id: opId, revision: '3', action: 'set_role', targetUserId, role: 'admin', syncEventLead: true });

  const withoutSync = parseTeamMemberAttempt({
    id: opId, revision: '3', action: 'set_role', targetUserId, role: 'admin', syncEventLead: false,
  });
  assert.deepEqual(withoutSync, { id: opId, revision: '3', action: 'set_role', targetUserId, role: 'admin' });

  for (const invalid of [
    { id: opId, revision: '3', action: 'set_role', targetUserId, role: 'member', syncEventLead: true },
    { id: opId, revision: '3', action: 'set_role', targetUserId, role: 'admin', syncEventLead: 'yes' },
    { id: opId, revision: '3', action: 'remove', targetUserId, syncEventLead: true },
    { id: opId, revision: '3', action: 'transfer_ownership', targetUserId, syncEventLead: true },
  ]) {
    assert.equal(parseTeamMemberAttempt(invalid), null);
  }
});

test('updateTeamMember omits p_sync_event_lead unless explicitly requested and validates syncedEventCount', async () => {
  const baseAttempt: TeamMemberAttempt = {
    id: opId, revision: '4', action: 'set_role', targetUserId, role: 'admin',
  };
  const plain = rpcClient({ teamId, revision: '5', duplicate: false });
  assert.deepEqual(await updateTeamMember(plain.client, userId, teamId, baseAttempt), { duplicate: false });
  assert.deepEqual(plain.calls, [{
    name: 'update_team_member',
    args: {
      p_team_id: teamId, p_target_user_id: targetUserId, p_operation_id: opId,
      p_action: 'set_role', p_expected_revision: '4', p_role: 'admin',
    },
  }]);

  const syncedAttempt: TeamMemberAttempt = { ...baseAttempt, syncEventLead: true };
  const synced = rpcClient({ teamId, revision: '5', duplicate: false, syncedEventCount: 2 });
  assert.deepEqual(await updateTeamMember(synced.client, userId, teamId, syncedAttempt), { duplicate: false, syncedEventCount: 2 });
  assert.equal(synced.calls[0].args.p_sync_event_lead, true);

  const missingCount = rpcClient({ teamId, revision: '5', duplicate: false });
  await assert.rejects(() => updateTeamMember(missingCount.client, userId, teamId, syncedAttempt), /尚未确认/);

  const preMigration = rpcClient(null, { code: 'PGRST202', message: 'Could not find the function' }, 404);
  await assert.rejects(
    () => updateTeamMember(preMigration.client, userId, teamId, syncedAttempt),
    error => error instanceof MemberRpcFailure && error.code === 'PGRST202' && /尚未启用同步升级活动管理者/.test(error.message),
  );
});
