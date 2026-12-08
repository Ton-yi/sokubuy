import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAccessSettingsDraftCache, joinByPassphrase, loadAccessSettings, loadMyAccessSpaces, normalizeAccessDisplayName, normalizeAccessPassphrase, saveAccessSettings, type AccessSettingsDraft } from '../src/lib/access-passphrases.ts';

const user = '60000000-0000-4000-8000-000000000001';
const team = '60000000-0000-4000-8000-000000000002';
const event = '60000000-0000-4000-8000-000000000003';
const operation = '60000000-0000-4000-8000-000000000004';
const other = '70000000-0000-4000-8000-000000000001';
const passphrase = '東京の夏に集まる仲間たち2026';
const settings = { teamId: team, eventId: event, enabled: true, revision: 2, joinRole: 'member' as const, passphrase: null };
const teamRow = { id: team, name: 'Tokyo チーム', role: 'owner', isMine: true, canManage: true, membershipKind: 'member' };
const eventRow = { id: event, teamId: team, name: '即売会', teamName: teamRow.name, role: 'runner', teamRole: 'member',
  status: 'draft', startsAt: null, isMine: false, canManage: false, isGuest: true, membershipKind: 'event_guest', privacy: 'high', canViewMemberProfiles: false };
const joined = { ok: true, teamId: team, eventId: event, teamName: teamRow.name, eventName: eventRow.name, membershipKind: 'event_guest', duplicate: false };
type Params = Record<string, unknown>;
function fixture(reply?: (name: string, args: Params) => { data: unknown; error: { code?: string } | null } | undefined) {
  const calls: { name: string; args: Params; headers: Record<string, string> }[] = [];
  const state = { userId: user, token: 'test-first-user', anonymous: false, beforeAuth: undefined as (() => Promise<void> | void) | undefined,
    beforeResponse: undefined as (() => Promise<void> | void) | undefined };
  const client = { auth: { async getSession() { const session = { user: { id: state.userId, is_anonymous: state.anonymous }, access_token: state.token }; await state.beforeAuth?.(); return { data: { session }, error: null }; } },
    rpc(name: string, args: Params) { const call = { name, args: structuredClone(args), headers: {} as Record<string, string> }; calls.push(call); const request = {
      setHeader(key: string, value: string) { call.headers[key.toLowerCase()] = value; return request; }, abortSignal() { return request; },
      async then(resolve: (value: unknown) => unknown, reject: (cause: unknown) => unknown) {
        try { await state.beforeResponse?.(); return resolve(reply?.(name, call.args) ?? { data: name === 'list_my_access_spaces' ? { teams: [teamRow], events: [eventRow] } : name === 'join_by_passphrase' ? joined : name === 'save_access_role_settings' ? { ...settings, teamId: args.p_team_id, eventId: args.p_event_id, enabled: args.p_enabled, joinRole: args.p_join_role, passphrase: args.p_passphrase, revision: Number(args.p_expected_revision) + 1 } : settings, error: null }); }
        catch (cause) { return reject(cause); }
      },
    }; return request; },
  } as unknown as SupabaseClient;
  return { client, state, calls };
}

test('passphrases normalize width and trim while preserving case and rejecting invalid length, byte size and controls', () => {
  assert.equal(normalizeAccessPassphrase('  Ｔｏｋｙｏ－Ａｃｃｅｓｓ２０２６  '), 'Tokyo-Access2026');
  assert.notEqual(normalizeAccessPassphrase('Tokyo-Access2026'), normalizeAccessPassphrase('tokyo-access2026'));
  assert.equal(normalizeAccessPassphrase('😀'.repeat(32)), '😀'.repeat(32));
  for (const invalid of ['short', 'x'.repeat(65), '😀'.repeat(33), 'abcde\nfghijklm', 'abcdef\u0080ghijklm']) assert.throws(() => normalizeAccessPassphrase(invalid));
  assert.equal(normalizeAccessDisplayName('  ｱｵｲ  '), 'アオイ');
  for (const invalid of ['', 'x'.repeat(81), 'abc\nname']) assert.throws(() => normalizeAccessDisplayName(invalid));
});
test('the minimum is six normalized UTF-8 bytes rather than six characters', () => {
  for (const value of ['abcdef', '東京', 'ééé', '😀ab', 'ＡＢＣＤＥＦ']) assert.doesNotThrow(() => normalizeAccessPassphrase(value));
  assert.equal(normalizeAccessPassphrase('  東京  '), '東京');
  assert.equal(normalizeAccessPassphrase('ＡＢＣＤＥＦ'), 'ABCDEF');
  for (const value of ['abcde', '東a', 'éé', '😀a', 'ＡＢＣＤＥ', '   ']) assert.throws(() => normalizeAccessPassphrase(value), /6 字节/);
});
test('in-memory settings drafts stay within their original team, event and account and retain the CAS revision', () => {
  const cache = createAccessSettingsDraftCache();
  const draft: AccessSettingsDraft = { settings, enabled: false, joinRole: 'guest', passphrase: 'retained-input', attempt: { key: 'unknown-request', id: operation } };
  cache.write(user, draft);
  const read = cache.read(user, team, event)!;
  assert.deepEqual(read, draft); assert.equal(cache.hasDrafts(user), true);
  assert.equal(cache.read(user, team, null), undefined);
  assert.equal(cache.read(user, other, event), undefined);
  read.passphrase = 'modified-copy'; read.settings.revision = 999;
  assert.equal(cache.read(user, team, event)?.passphrase, 'retained-input');
  assert.equal(cache.read(user, team, event)?.settings.revision, 2);
  cache.write(user, { ...draft, settings: { ...draft.settings, eventId: null }, passphrase: 'team-input' });
  cache.remove(user, team, event);
  assert.equal(cache.read(user, team, event), undefined); assert.equal(cache.read(user, team, null)?.passphrase, 'team-input');
  assert.equal(cache.hasDrafts(other), false);
  assert.equal(cache.read(user, team, null), undefined, 'returning to an earlier account must not recover its previous secret');
  cache.write(user, draft); cache.clear(); assert.equal(cache.hasDrafts(user), false);
});
test('personal lists preserve server-derived management groups and keep event guests separate from team membership', async () => {
  const { client, calls } = fixture(); const spaces = await loadMyAccessSpaces(client, user);
  assert.equal(spaces.teams[0].isMine, true); assert.equal(spaces.events[0].isMine, false);
  assert.equal(spaces.events[0].membershipKind, 'event_guest'); assert.equal(spaces.events[0].canViewMemberProfiles, false);
  assert.equal(calls[0].headers.authorization, 'Bearer test-first-user'); assert.deepEqual(calls[0].args, {});
  const guestOnly = fixture(() => ({ data: { teams: [], events: [eventRow] }, error: null }));
  assert.equal((await loadMyAccessSpaces(guestOnly.client, user)).teams.length, 0);
});
test('personal list decoding rejects malformed or inconsistent guest authorization and duplicate objects', async () => {
  for (const data of [
    { teams: [{ ...teamRow, membershipKind: 'event_guest' }], events: [] },
    { teams: [teamRow, teamRow], events: [] }, { teams: [], events: [eventRow, eventRow] },
    { teams: [], events: [{ ...eventRow, isGuest: false }] }, { teams: [], events: [{ ...eventRow, canViewMemberProfiles: true }] },
    { teams: [], events: [{ ...eventRow, teamId: 'bad' }] }, { teams: [], events: [{ ...eventRow, status: 'unknown' }] },
  ]) { const { client } = fixture(() => ({ data, error: null })); await assert.rejects(loadMyAccessSpaces(client, user)); }
});
test('activity owner survives the legacy manager wire role and remains independent of team role', async () => {
  const owner = { ...eventRow, role: 'lead', activityRole: 'owner', canManage: true, canViewMemberProfiles: true };
  const { client } = fixture(() => ({ data: { teams: [], events: [owner] }, error: null }));
  const spaces = await loadMyAccessSpaces(client, user);
  assert.equal(spaces.events[0].role, 'owner');
  assert.equal(spaces.events[0].teamRole, 'member');
});
test('settings commands pin exact scope, role, revision and operation ID and decode the normalized revealed phrase', async () => {
  const { client, calls } = fixture();
  assert.deepEqual(await loadAccessSettings(client, user, team, event), settings);
  const result = await saveAccessSettings(client, user, { teamId: team, eventId: event, expectedRevision: 2, enabled: true,
    joinRole: 'guest', passphrase: `  ${passphrase}  `, operationId: operation });
  assert.equal(result.revision, 3); assert.equal(result.joinRole, 'guest'); assert.equal(result.passphrase, passphrase);
  assert.deepEqual(calls[1].args, { p_team_id: team, p_event_id: event, p_expected_revision: 2, p_enabled: true,
    p_passphrase: passphrase, p_join_role: 'guest', p_operation_id: operation });
});
test('settings can retain an existing secret or disable joining without exposing a placeholder as a secret', async () => {
  const { client, calls } = fixture();
  await saveAccessSettings(client, user, { teamId: team, eventId: null, expectedRevision: 0, enabled: false, joinRole: 'member', passphrase: null, operationId: operation });
  assert.equal(calls[0].args.p_passphrase, null); assert.equal(calls[0].args.p_event_id, null);
  await saveAccessSettings(client, user, { teamId: team, eventId: event, expectedRevision: 2, enabled: true, joinRole: 'member', passphrase: null, operationId: operation });
  assert.equal(calls[1].args.p_passphrase, null);
});
test('settings reject stale or cross-scope responses and surface conflicts without server detail', async () => {
  const input = { teamId: team, eventId: event, expectedRevision: 2, enabled: true, joinRole: 'member' as const, passphrase: null, operationId: operation };
  for (const row of [{ ...settings, teamId: other, revision: 3 }, { ...settings, eventId: other, revision: 3 }, { ...settings, revision: 2 }]) {
    const { client } = fixture(() => ({ data: row, error: null })); await assert.rejects(saveAccessSettings(client, user, input));
  }
  const conflict = fixture(() => ({ data: null, error: { code: 'PT409' } })); await assert.rejects(saveAccessSettings(conflict.client, user, input), /其他页面修改/);
  const occupied = fixture(() => ({ data: null, error: { code: '23505' } })); await assert.rejects(saveAccessSettings(occupied.client, user, input), /合言葉已被其他团队或活动占用/);
});
test('joining a specific kind validates success scope and represents unavailable and throttled outcomes without leaking target data', async () => {
  const input = { kind: 'event' as const, passphrase, displayName: ' ｱｵｲ ', operationId: operation };
  const { client, calls } = fixture(); assert.deepEqual(await joinByPassphrase(client, user, input), joined);
  assert.equal(calls[0].args.p_display_name, 'アオイ'); assert.equal(calls[0].args.p_operation_id, operation);
  for (const data of [{ ok: false, reason: 'unavailable', teamName: 'must not leak' }, { ok: false, reason: 'rate_limited', retryAfterSeconds: 60 }]) {
    const result = await joinByPassphrase(fixture(() => ({ data, error: null })).client, user, input);
    assert.equal(result.ok, false); assert.equal('teamName' in result, false);
  }
  const wrongKind = fixture(() => ({ data: joined, error: null }));
  await assert.rejects(joinByPassphrase(wrongKind.client, user, { ...input, kind: 'team' }));
});
test('invalid join fields, scope and revoked credentials fail before dispatch', async () => {
  const { client, state, calls } = fixture();
  await assert.rejects(joinByPassphrase(client, user, { kind: 'team', passphrase: 'bad', displayName: 'A', operationId: operation }));
  await assert.rejects(joinByPassphrase(client, user, { kind: 'team', passphrase, displayName: '', operationId: operation }));
  await assert.rejects(loadAccessSettings(client, user, 'bad', null));
  state.userId = other; await assert.rejects(loadMyAccessSpaces(client, user));
  state.userId = user; state.anonymous = true; await assert.rejects(loadMyAccessSpaces(client, user));
  const request = new AbortController(); request.abort(); state.anonymous = false;
  await assert.rejects(loadMyAccessSpaces(client, user, request.signal), { name: 'AbortError' });
  assert.equal(calls.length, 0);
});
test('in-flight account changes discard the result while preserving the initiating JWT', async () => {
  const { client, state, calls } = fixture(); state.beforeResponse = () => { state.userId = other; state.token = 'test-other-user'; };
  await assert.rejects(joinByPassphrase(client, user, { kind: 'event', passphrase, displayName: 'A', operationId: operation }), /账号已变化/);
  assert.equal(calls[0].headers.authorization, 'Bearer test-first-user');
});
test('join snapshots its sensitive input before authentication awaits', async () => {
  const { client, state, calls } = fixture(); let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { entered = resolve; });
  let authCount = 0; state.beforeAuth = async () => { if (++authCount === 1) { entered(); await gate; } };
  const input = { kind: 'event' as const, passphrase, displayName: 'A', operationId: operation };
  const pending = joinByPassphrase(client, user, input); await ready; Object.assign(input, { passphrase: 'different-phrase', displayName: 'B', operationId: other }); release();
  await pending; assert.equal(calls[0].args.p_passphrase, passphrase); assert.equal(calls[0].args.p_display_name, 'A'); assert.equal(calls[0].args.p_operation_id, operation);
});
