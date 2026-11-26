import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  canClearMemberAttempt, clearMemberAttempt, clearPendingInviteToken, createInvitationToken,
  formatInvitationLink, invokeMemberOperation, loadEventMembers, memberAttemptKey, parseInvitationToken,
  parseMemberOperationData, parseMemberRoster, readMemberAttempt, readPendingInviteToken,
  saveMemberAttempt, savePendingInviteToken, type MemberAttempt,
} from '../src/lib/member-operations.ts';

const project = 'abcdefghijklmnopqrst';
const otherProject = 'tsrqponmlkjihgfedcba';
const userId = '10000000-0000-4000-8000-000000000001';
const otherUser = '10000000-0000-4000-8000-000000000002';
const id = '20000000-0000-4000-8000-000000000001';
const teamId = '30000000-0000-4000-8000-000000000001';
const eventId = '40000000-0000-4000-8000-000000000001';
const invitationId = '50000000-0000-4000-8000-000000000001';
const token = 'ab'.repeat(32);
const secondToken = 'cd'.repeat(32);
const expiresAt = '2026-11-06T04:00:00+00:00';
const attempt: MemberAttempt = { id, userId, kind: 'create_invitation', input: { teamId, eventId, role: 'runner', token } };
function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}
function fakeToken(account: string) { return `fixture-session-${account}`; }
function rpcClient(data: unknown, error: { code: string } | null = null, status = 200, options: { sessionUserId?: string | null; switchOnRpcTo?: string } = {}) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const headers: Array<[string, string]> = [];
  let currentUserId = options.sessionUserId === undefined ? userId : options.sessionUserId;
  const client = {
    auth: { getSession: async () => ({ data: { session: currentUserId ? { user: { id: currentUserId }, access_token: fakeToken(currentUserId) } : null }, error: null }) },
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      if (options.switchOnRpcTo) currentUserId = options.switchOnRpcTo;
      return { setHeader(name: string, value: string) { headers.push([name, value]); return Promise.resolve({ data, error, status }); } };
    },
  } as unknown as SupabaseClient;
  return { client, calls, headers, currentUser: () => currentUserId };
}

test('invitation generation obtains all 32 bytes from the cryptographic source and encodes lowercase hex', () => {
  let calls = 0;
  const source = { getRandomValues(bytes: Uint8Array) {
    calls += 1; assert.equal(bytes.length, 32);
    for (let index = 0; index < bytes.length; index++) bytes[index] = index;
    return bytes;
  } } as Pick<Crypto, 'getRandomValues'>;
  assert.equal(createInvitationToken(source), '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
  assert.equal(calls, 1);
  const first = createInvitationToken();
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.notEqual(first, createInvitationToken());
  assert.throws(() => createInvitationToken(null as unknown as Pick<Crypto, 'getRandomValues'>), /安全生成/);
});

test('an unconfirmed operation keeps its exact identity and secret only within the saved project and account', () => {
  const storage = memoryStorage();
  saveMemberAttempt(storage, project, attempt);
  saveMemberAttempt(storage, project, structuredClone(attempt));
  assert.deepEqual(readMemberAttempt(storage, project, userId), attempt);
  assert.equal(readMemberAttempt(storage, otherProject, userId), null);
  assert.equal(readMemberAttempt(storage, project, otherUser), null);
  const accepted: MemberAttempt = { id, userId, kind: 'accept_invitation', input: { token, displayName: '  跑摊人  ' } };
  saveMemberAttempt(storage, otherProject, accepted);
  assert.deepEqual(readMemberAttempt(storage, otherProject, userId), accepted);
});

test('a pending invitation cannot be replaced by another context, token, operation, or member action', () => {
  const storage = memoryStorage();
  saveMemberAttempt(storage, project, attempt);
  const replacements: MemberAttempt[] = [
    { ...attempt, id: '20000000-0000-4000-8000-000000000002' },
    { ...attempt, input: { ...attempt.input, token: secondToken } },
    { ...attempt, input: { ...attempt.input, eventId: '40000000-0000-4000-8000-000000000002' } },
    { id, userId, kind: 'revoke_invitation', input: { teamId, eventId, invitationId } },
  ];
  for (const replacement of replacements) {
    assert.throws(() => saveMemberAttempt(storage, project, replacement), /核对上次/);
    clearMemberAttempt(storage, project, replacement);
    assert.deepEqual(readMemberAttempt(storage, project, userId), attempt);
  }
  clearMemberAttempt(storage, project, attempt);
  assert.equal(readMemberAttempt(storage, project, userId), null);
});

test('corrupt, future, cross-account, and privilege-shaped saved inputs cannot restore an operation', () => {
  const storage = memoryStorage();
  for (const saved of [
    '{broken', 'null', JSON.stringify({ schemaVersion: 2, attempt }),
    JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, userId: otherUser } }),
    JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, kind: 'set_team_owner' } }),
    JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, input: { ...attempt.input, role: 'lead' } } }),
    JSON.stringify({ schemaVersion: 1, attempt: { ...attempt, input: { ...attempt.input, token: token.toUpperCase() } } }),
    JSON.stringify({ schemaVersion: 1, attempt: { id, userId, kind: 'accept_invitation', input: { token, displayName: '' } } }),
  ]) {
    storage.setItem(memberAttemptKey(project, userId), saved);
    assert.throws(() => readMemberAttempt(storage, project, userId));
  }
  assert.throws(() => memberAttemptKey('bad-project', userId));
  assert.throws(() => memberAttemptKey(project, 'bad-user'));
});

test('storage failure propagates before an operation can be treated as recoverable', () => {
  const storage = { ...memoryStorage(), setItem: () => { throw new Error('storage unavailable'); } };
  assert.throws(() => saveMemberAttempt(storage, project, attempt), /storage unavailable/);
  assert.equal(readMemberAttempt(storage, project, userId), null);
});

test('invitation links place credentials only in fragments and reject foreign or ambiguous complete URLs', () => {
  assert.equal(formatInvitationLink(token, 'https://s.bbeday.cc/?tracking=old#environment'), `https://s.bbeday.cc/#join=${token}`);
  assert.equal(formatInvitationLink(token, 'http://terminal.local:4173/app/?tracking=old'), `http://terminal.local:4173/app/#join=${token}`);
  assert.equal(parseInvitationToken(`#join=${token}`), token);
  assert.equal(parseInvitationToken(token), token);
  assert.equal(parseInvitationToken(`https://s.bbeday.cc/#join=${token}`, 'https://s.bbeday.cc'), token);
  assert.equal(parseInvitationToken(`http://terminal.local:4173/#join=${token}`, 'http://terminal.local:4173'), token);
  for (const value of [
    `https://elsewhere.example/#join=${token}`, `https://s.bbeday.cc/?join=${token}`,
    `https://s.bbeday.cc/?tracking=1#join=${token}`, `#join=${token}&role=lead`,
    `#join=${token.toUpperCase()}`, `javascript:join=${token}`,
  ]) assert.equal(parseInvitationToken(value, 'https://s.bbeday.cc'), null);
  assert.throws(() => formatInvitationLink('bad', 'https://s.bbeday.cc/'));
  assert.throws(() => formatInvitationLink(token, 'https://name:password@s.bbeday.cc/'));
});

test('an invitation pending sign-in survives reload within the environment and stale completion cannot erase a newer link', () => {
  const storage = memoryStorage();
  savePendingInviteToken(storage, project, token);
  assert.equal(readPendingInviteToken(storage, project), token);
  assert.equal(readPendingInviteToken(storage, otherProject), null);
  savePendingInviteToken(storage, project, secondToken);
  clearPendingInviteToken(storage, project, token);
  assert.equal(readPendingInviteToken(storage, project), secondToken);
  clearPendingInviteToken(storage, project, secondToken);
  assert.equal(readPendingInviteToken(storage, project), null);
});

test('member rosters expose a strict whitelist and reject inconsistent visibility, duplicates, and invalid roles', () => {
  const full = {
    canManage: true, canManageLeads: true, internal: 'discarded',
    members: [{ userId, displayName: '领队', role: 'lead', status: 'active', email: 'private@example.invalid' }],
    invitations: [{ invitationId, role: 'viewer', status: 'pending', expiresAt, token, tokenHash: 'discarded' }],
  };
  assert.deepEqual(parseMemberRoster(full), {
    canManage: true, canManageLeads: true,
    members: [{ userId, displayName: '领队', role: 'lead', status: 'active' }],
    invitations: [{ invitationId, role: 'viewer', status: 'pending', expiresAt }],
  });
  const expired = parseMemberRoster({ ...full, invitations: [{ ...full.invitations[0], status: 'expired' }] });
  assert.equal(expired.invitations[0].status, 'expired');
  assert.equal(expired.members.length, 1);
  for (const invalid of [
    { ...full, canManage: false },
    { ...full, members: [...full.members, ...full.members] },
    { ...full, invitations: [{ ...full.invitations[0], role: 'lead' }] },
    { ...full, canManage: false, canManageLeads: false, invitations: [], members: [{ ...full.members[0], status: 'revoked' }] },
    { ...full, members: [{ ...full.members[0], memberTeamRole: 'superadmin' }] },
  ]) assert.throws(() => parseMemberRoster(invalid));

  const withFormalRole = parseMemberRoster({
    canManage: true, canManageLeads: true, invitations: [],
    members: [{ userId, displayName: '管理员', role: 'runner', teamRole: null, memberTeamRole: 'admin', status: 'active' }],
  });
  assert.deepEqual(withFormalRole.members, [{ userId, displayName: '管理员', role: 'runner', memberTeamRole: 'admin', status: 'active' }]);
});

test('RPC dispatch uses exact command inputs without transmitting a caller-supplied actor or an accept operation ID', async () => {
  const cases: Array<{ attempt: MemberAttempt; data: unknown; name: string; args: Record<string, string> }> = [
    { attempt, data: { invitationId, teamId, eventId, role: 'runner', expiresAt, duplicate: false }, name: 'create_event_invitation', args: { p_operation_id: id, p_team_id: teamId, p_event_id: eventId, p_role: 'runner', p_token: token } },
    { attempt: { id, userId, kind: 'revoke_invitation', input: { teamId, eventId, invitationId } }, data: { invitationId, duplicate: false }, name: 'revoke_event_invitation', args: { p_operation_id: id, p_team_id: teamId, p_event_id: eventId, p_invitation_id: invitationId } },
    { attempt: { id, userId, kind: 'update_member', input: { teamId, eventId, targetUserId: otherUser, expectedRole: 'runner', expectedStatus: 'active', role: 'viewer', status: 'active' } }, data: { userId: otherUser, role: 'viewer', status: 'active', duplicate: false }, name: 'update_event_member', args: { p_operation_id: id, p_team_id: teamId, p_event_id: eventId, p_user_id: otherUser, p_expected_role: 'runner', p_expected_status: 'active', p_role: 'viewer', p_status: 'active' } },
    { attempt: { id, userId, kind: 'accept_invitation', input: { token, displayName: '  新成员  ' } }, data: { teamId, eventId, role: 'viewer', duplicate: true }, name: 'accept_event_invitation', args: { p_token: token, p_display_name: '  新成员  ' } },
  ];
  for (const example of cases) {
    const { client, calls, headers } = rpcClient({ ...(example.data as object), internalSecret: 'discarded' });
    const result = await invokeMemberOperation(client, example.attempt);
    assert.deepEqual(calls, [{ name: example.name, args: example.args }]);
    assert.deepEqual(headers, [['Authorization', `Bearer ${fakeToken(userId)}`]]);
    assert.deepEqual(result.data, example.data);
    assert.equal(result.error, null);
  }
});
test('owner roster entries retain the independent role for subsequent member edits', async () => {
  const roster = parseMemberRoster({ canManage: true, canManageLeads: true, invitations: [],
    members: [{ userId: otherUser, displayName: '活动拥有者', role: 'lead', activityRole: 'owner', status: 'active' }] });
  const owner = roster.members[0];
  assert.equal(owner.role, 'owner');
  const change: MemberAttempt = { id, userId, kind: 'update_member', input: { teamId, eventId,
    targetUserId: owner.userId, expectedRole: owner.role, expectedStatus: owner.status, role: 'lead', status: 'active' } };
  const { client, calls } = rpcClient({ userId: otherUser, role: 'lead', status: 'active', duplicate: false });
  await invokeMemberOperation(client, change);
  assert.equal(calls[0].args.p_expected_role, 'owner');
});

test('an invalid or mismatched successful response remains unconfirmed without discarding recovery evidence', async () => {
  const storage = memoryStorage();
  saveMemberAttempt(storage, project, attempt);
  for (const invalid of [
    { invitationId, teamId, eventId, role: 'lead', expiresAt, duplicate: false },
    { invitationId, teamId, eventId: '40000000-0000-4000-8000-000000000002', role: 'runner', expiresAt, duplicate: false },
    { invitationId, teamId, eventId, role: 'runner', expiresAt },
  ]) {
    const { client } = rpcClient(invalid);
    await assert.rejects(invokeMemberOperation(client, attempt), /结果尚未确认/);
    assert.deepEqual(readMemberAttempt(storage, project, userId), attempt);
  }
  const update: MemberAttempt = { id, userId, kind: 'update_member', input: { teamId, eventId, targetUserId: otherUser, expectedRole: 'runner', expectedStatus: 'active', role: 'viewer', status: 'revoked' } };
  assert.throws(() => parseMemberOperationData(update, { userId, role: 'viewer', status: 'revoked', duplicate: false }));
});

test('permission rejection of a replay never clears a potentially committed earlier operation', async () => {
  const storage = memoryStorage();
  saveMemberAttempt(storage, project, attempt);
  const { client } = rpcClient(null, { code: '42501' }, 403);
  const response = await invokeMemberOperation(client, attempt);
  assert.equal(response.error?.code, '42501');
  assert.equal(response.data, null);
  for (const code of ['42501', '22023', '40001', '23505', '23514', 'PGRST202']) {
    assert.equal(canClearMemberAttempt(true, 403, code), false);
    assert.equal(canClearMemberAttempt(false, 400, code), true);
  }
  for (const status of [0, 408, 429, 500, 503]) assert.equal(canClearMemberAttempt(false, status, 'unknown'), false);
  assert.equal(canClearMemberAttempt(false, 403, 'unknown'), false);
  assert.deepEqual(readMemberAttempt(storage, project, userId), attempt);
});

test('roster reading sends only the selected scope and does not treat an access failure as an empty roster', async () => {
  const { client, calls, headers } = rpcClient({ canManage: false, canManageLeads: false, members: [], invitations: [] });
  assert.deepEqual(await loadEventMembers(client, teamId, eventId, userId), { canManage: false, canManageLeads: false, members: [], invitations: [] });
  assert.deepEqual(calls, [{ name: 'get_event_members', args: { p_team_id: teamId, p_event_id: eventId } }]);
  assert.deepEqual(headers, [['Authorization', `Bearer ${fakeToken(userId)}`]]);
  const denied = rpcClient(null, { code: '42501' }, 403);
  await assert.rejects(loadEventMembers(denied.client, teamId, eventId, userId), error => error instanceof Error && 'code' in error && error.code === '42501');
});

test('a stale account cannot consume an invitation or read its roster after another tab changes or clears the session', async () => {
  const pending: MemberAttempt = { id, userId, kind: 'accept_invitation', input: { token, displayName: '跑摊人' } };
  const storage = memoryStorage();
  saveMemberAttempt(storage, project, pending);
  for (const sessionUserId of [otherUser, null]) {
    const fixture = rpcClient(null, null, 200, { sessionUserId });
    const sessionChanged = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'SESSION_CHANGED';
    await assert.rejects(invokeMemberOperation(fixture.client, pending), sessionChanged);
    await assert.rejects(loadEventMembers(fixture.client, teamId, eventId, userId), sessionChanged);
    assert.deepEqual(fixture.calls, []);
    assert.deepEqual(readMemberAttempt(storage, project, userId), pending);
  }
});

test('invitation acceptance pins the original account bearer even when the current session changes before dispatch', async () => {
  const pending: MemberAttempt = { id, userId, kind: 'accept_invitation', input: { token, displayName: '跑摊人' } };
  const expected = { teamId, eventId, role: 'runner', duplicate: false };
  const fixture = rpcClient(expected, null, 200, { switchOnRpcTo: otherUser });
  assert.deepEqual((await invokeMemberOperation(fixture.client, pending)).data, expected);
  assert.equal(fixture.currentUser(), otherUser);
  assert.deepEqual(fixture.headers, [['Authorization', `Bearer ${fakeToken(userId)}`]]);
});
