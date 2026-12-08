import assert from 'node:assert/strict';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadAuthorizedWorkspace } from '../src/lib/workspace-selection.ts';
import {
  AccessPassphraseError,
  createAccessSettingsDraftCache,
  describeAccessReadFailure,
  formatAuthRestoreError,
  formatWorkspaceReadError,
  joinByPassphrase,
  loadAccessSettings,
  loadMyAccessSpaces,
  normalizeAccessDisplayName,
  normalizeAccessPassphrase,
  saveAccessSettings,
  type AccessSettingsDraft,
} from '../src/lib/access-passphrases.ts';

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
type RpcReply = {
  data: unknown;
  error: { code?: string; message?: string; details?: string | null; hint?: string | null } | null;
  status?: number;
  statusText?: string;
};
function fixture(reply?: (name: string, args: Params) => RpcReply | undefined) {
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

test('access RPC errors classify service unavailable, timeout, network, auth, permission, conflict, schema mismatch and rate limit accurately', async () => {
  // 1. PostgREST 503 PGRST002 (schema cache unavailable) / PGRST003 (pool exhausted)
  for (const code of ['PGRST000', 'PGRST001', 'PGRST002', 'PGRST003']) {
    const { client } = fixture(() => ({
      data: null,
      error: { code, message: 'Could not query the database for the schema cache. Retrying.' },
      status: 503,
      statusText: 'Service Unavailable',
    }));
    await assert.rejects(
      loadMyAccessSpaces(client, user),
      (cause: unknown) => {
        assert.ok(cause instanceof AccessPassphraseError);
        assert.equal(cause.kind, 'service_unavailable');
        assert.equal(cause.code, code);
        assert.equal(cause.status, 503);
        assert.equal(cause.operation, 'list_my_access_spaces');
        assert.match(cause.message, /云端数据服务暂时不可用/);
        assert.doesNotMatch(cause.message, /检查网络|操作结果尚未确认/);
        assert.equal(formatWorkspaceReadError(cause), `云端数据服务暂时不可用，请稍后刷新重试。（${code} / HTTP 503）`);
        assert.deepEqual(describeAccessReadFailure(cause), {
          kind: 'service_unavailable',
          operation: 'list_my_access_spaces',
          code,
          status: 503,
          reason: cause.message,
        });
        return true;
      },
    );
  }

  // 2. Gateway 502 / 503 / 520 without PostgREST JSON code
  for (const status of [500, 502, 503, 520, 522]) {
    const { client } = fixture(() => ({
      data: null,
      error: { message: '<html>Bad Gateway</html>' },
      status,
    }));
    await assert.rejects(
      loadMyAccessSpaces(client, user),
      (cause: unknown) => {
        assert.ok(cause instanceof AccessPassphraseError);
        assert.equal(cause.kind, 'service_unavailable');
        assert.equal(cause.code, undefined);
        assert.equal(cause.status, status);
        assert.equal(formatWorkspaceReadError(cause), `云端数据服务暂时不可用，请稍后刷新重试。（HTTP ${status}）`);
        assert.doesNotMatch(formatWorkspaceReadError(cause), /html|Bad Gateway/i);
        return true;
      },
    );
  }

  // 3. Statement timeout (57014) and gateway timeout (504 / 408)
  const dbTimeout = fixture(() => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' }, status: 500 }));
  await assert.rejects(
    loadMyAccessSpaces(dbTimeout.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'timeout');
      assert.equal(cause.code, '57014');
      assert.equal(cause.status, 500);
      assert.equal(formatWorkspaceReadError(cause), '活动目录读取超时，请稍后刷新重试。（57014 / HTTP 500）');
      return true;
    },
  );
  const gwTimeout = fixture(() => ({ data: null, error: { message: 'Gateway Timeout' }, status: 504 }));
  await assert.rejects(
    loadMyAccessSpaces(gwTimeout.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'timeout');
      assert.equal(formatWorkspaceReadError(cause), '活动目录读取超时，请稍后刷新重试。（HTTP 504）');
      return true;
    },
  );

  // 4. Real network failure from postgrest-js (status === 0, empty code)
  const netDown = fixture(() => ({
    data: null,
    error: { code: '', message: 'TypeError: Failed to fetch', details: 'TypeError: Failed to fetch', hint: '' },
    status: 0,
    statusText: '',
  }));
  await assert.rejects(
    loadMyAccessSpaces(netDown.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'network');
      assert.equal(cause.status, undefined);
      assert.equal(cause.code, undefined);
      assert.equal(formatWorkspaceReadError(cause), '无法连接云端服务，请检查网络后刷新。');
      return true;
    },
  );

  // 5. Server auth / JWT expiry (PGRST301 / HTTP 401)
  const expiredJwt = fixture(() => ({ data: null, error: { code: 'PGRST301', message: 'JWT expired' }, status: 401 }));
  await assert.rejects(
    loadMyAccessSpaces(expiredJwt.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'auth');
      assert.equal(formatWorkspaceReadError(cause), '登录凭证已失效，请刷新页面或重新登录后重试。（PGRST301 / HTTP 401）');
      return true;
    },
  );

  // 6. Permission denied (42501) distinguishes read vs write wording
  const deniedSpaces = fixture(() => ({ data: null, error: { code: '42501', message: 'permission denied' }, status: 403 }));
  await assert.rejects(
    loadMyAccessSpaces(deniedSpaces.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'permission');
      assert.doesNotMatch(cause.message, /无权修改/);
      assert.equal(formatWorkspaceReadError(cause), '当前账号暂时无权读取活动目录，请刷新或重新登录。（42501 / HTTP 403）');
      return true;
    },
  );
  const deniedSettingsRead = fixture(() => ({ data: null, error: { code: '42501' }, status: 403 }));
  await assert.rejects(loadAccessSettings(deniedSettingsRead.client, user, team, event), /无权查看/);
  const deniedSettingsWrite = fixture(() => ({ data: null, error: { code: '42501' }, status: 403 }));
  await assert.rejects(
    saveAccessSettings(deniedSettingsWrite.client, user, { teamId: team, eventId: event, expectedRevision: 2, enabled: true, joinRole: 'member', passphrase: null, operationId: operation }),
    /无权修改/,
  );

  // 7. Forward-compatible conflict recognition (PT409 and HTTP 409 alongside 40001)
  const pt409 = fixture(() => ({ data: null, error: { code: 'PT409', message: 'Stale revision' }, status: 409 }));
  await assert.rejects(
    saveAccessSettings(pt409.client, user, { teamId: team, eventId: event, expectedRevision: 2, enabled: true, joinRole: 'member', passphrase: null, operationId: operation }),
    (cause: unknown) => cause instanceof AccessPassphraseError && cause.kind === 'conflict' && /其他页面修改/.test(cause.message),
  );

  // 8. Schema / migration mismatch (PGRST202 / 42883) and rate limit (429)
  const missingRpc = fixture(() => ({ data: null, error: { code: 'PGRST202', message: 'Could not find function' }, status: 404 }));
  await assert.rejects(
    loadMyAccessSpaces(missingRpc.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'schema_mismatch');
      assert.equal(formatWorkspaceReadError(cause), '云端接口版本尚未同步，请稍后刷新或联系管理员检查数据库迁移。（PGRST202 / HTTP 404）');
      return true;
    },
  );
  const throttled = fixture(() => ({ data: null, error: { message: 'Too Many Requests' }, status: 429 }));
  await assert.rejects(
    loadMyAccessSpaces(throttled.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'rate_limited');
      assert.equal(formatWorkspaceReadError(cause), '请求过于频繁，请稍后刷新重试。（HTTP 429）');
      return true;
    },
  );

  // 9. Write RPC 503 preserves input-retention guidance while reporting service unavailability
  const write503 = fixture(() => ({ data: null, error: { code: 'PGRST002' }, status: 503 }));
  await assert.rejects(
    saveAccessSettings(write503.client, user, { teamId: team, eventId: event, expectedRevision: 2, enabled: true, joinRole: 'member', passphrase: null, operationId: operation }),
    (cause: unknown) => cause instanceof AccessPassphraseError && cause.kind === 'service_unavailable'
      && /云端数据服务暂时不可用/.test(cause.message) && /保留当前输入/.test(cause.message),
  );
});

test('decode failures, unknown errors and arbitrary raw messages are classified without leaking server internals', async () => {
  // Invalid payload preserves decode classification instead of blaming the network
  const malformed = fixture(() => ({ data: { teams: [], events: [{ ...eventRow, status: 'future_status' }] }, error: null }));
  await assert.rejects(
    loadMyAccessSpaces(malformed.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'invalid_response');
      assert.match(cause.message, /活动清单资料无效/);
      const displayed = formatWorkspaceReadError(cause);
      assert.match(displayed, /活动清单资料无效/);
      assert.match(displayed, /响应校验失败/);
      assert.doesNotMatch(displayed, /检查网络/);
      return true;
    },
  );

  // Unknown RPC error with undefined status must NOT be misclassified as network, and must redact non-allowlisted code/message
  const unsafe = fixture(() => ({
    data: null,
    error: { code: '<script>secret</script>', message: 'relation "private.secret_table" does not exist; bearer=xyz' },
  }));
  await assert.rejects(
    loadMyAccessSpaces(unsafe.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'unknown');
      assert.equal(cause.code, undefined);
      const displayed = formatWorkspaceReadError(cause);
      assert.equal(displayed, '活动暂时无法完整读取，请稍后刷新重试。');
      assert.doesNotMatch(displayed, /secret|script|private\.secret_table|bearer|检查网络/i);
      const diag = describeAccessReadFailure(cause);
      assert.equal(diag.code, undefined);
      assert.doesNotMatch(JSON.stringify(diag), /secret|script|private\.secret_table|bearer/i);
      return true;
    },
  );

  // Unknown RPC error with valid SQLSTATE still exposes safe allowlisted code
  const sqlErr = fixture(() => ({ data: null, error: { code: 'XX000', message: 'internal postgres detail' }, status: 400 }));
  await assert.rejects(
    loadMyAccessSpaces(sqlErr.client, user),
    (cause: unknown) => {
      assert.ok(cause instanceof AccessPassphraseError);
      assert.equal(cause.kind, 'unknown');
      assert.equal(cause.code, 'XX000');
      assert.equal(formatWorkspaceReadError(cause), '活动暂时无法完整读取，请稍后刷新重试。（XX000 / HTTP 400）');
      return true;
    },
  );

  // Non-AccessPassphraseError formatting (e.g. raw fetch rejection, AuthRetryableFetchError, AuthApiError, or unexpected Error)
  assert.equal(formatWorkspaceReadError(new TypeError('Failed to fetch')), '无法连接云端服务，请检查网络后刷新。');
  assert.equal(formatWorkspaceReadError(new Error('raw internal stack token=secret')), '活动暂时无法完整读取，请稍后刷新重试。');
  assert.equal(formatAuthRestoreError(new TypeError('Failed to fetch')), '无法连接登录服务，请检查网络后重试。');
  assert.equal(formatAuthRestoreError(new Error('unexpected auth failure')), '暂时无法确认登录状态，请重试。');

  // Supabase auth-js returned error objects (AuthRetryableFetchError / AuthApiError)
  const authNetErr = Object.assign(new Error('Failed to fetch'), { name: 'AuthRetryableFetchError', status: 0 });
  assert.equal(formatAuthRestoreError(authNetErr), '无法连接登录服务，请检查网络后重试。');
  assert.deepEqual(describeAccessReadFailure(authNetErr), { kind: 'network', reason: 'AuthRetryableFetchError' });

  const auth503 = Object.assign(new Error('Service Unavailable'), { name: 'AuthRetryableFetchError', status: 503 });
  assert.equal(formatAuthRestoreError(auth503), '登录服务暂时不可用，请稍后重试。（HTTP 503）');
  assert.deepEqual(describeAccessReadFailure(auth503), { kind: 'service_unavailable', status: 503, reason: 'AuthRetryableFetchError' });

  const auth504 = Object.assign(new Error('Gateway Timeout'), { name: 'AuthRetryableFetchError', status: 504 });
  assert.equal(formatAuthRestoreError(auth504), '登录状态确认超时，请稍后重试。（HTTP 504）');
  assert.deepEqual(describeAccessReadFailure(auth504), { kind: 'timeout', status: 504, reason: 'AuthRetryableFetchError' });

  const auth429 = Object.assign(new Error('Too Many Requests'), { name: 'AuthApiError', status: 429 });
  assert.equal(formatAuthRestoreError(auth429), '登录请求过于频繁，请稍后重试。（HTTP 429）');

  const auth401 = Object.assign(new Error('JWT secret_token invalid'), { name: 'AuthApiError', status: 401, code: 'bad_jwt' });
  assert.equal(formatAuthRestoreError(auth401), '登录凭证已失效，请重新登录。（HTTP 401）');
  assert.doesNotMatch(JSON.stringify(describeAccessReadFailure(auth401)), /secret_token/);
});

test('aborted in-flight RPCs reject with AbortError rather than network error', async () => {
  const controller = new AbortController();
  const { client, state } = fixture(() => ({
    data: null,
    error: { code: '', message: 'AbortError: The user aborted a request.' },
    status: 0,
  }));
  state.beforeResponse = () => { controller.abort(); };
  await assert.rejects(loadMyAccessSpaces(client, user, controller.signal), { name: 'AbortError' });
});

test('loadAuthorizedWorkspace preserves structured errors for rejected transports and client-side timeouts', async () => {
  const timeoutResp = fixture(() => ({
    data: null,
    error: { code: '', message: 'TimeoutError: The operation timed out.' },
    status: 0,
  }));
  await assert.rejects(
    loadAuthorizedWorkspace(timeoutResp.client, user),
    (cause: unknown) => cause instanceof AccessPassphraseError && cause.kind === 'timeout'
      && formatWorkspaceReadError(cause) === '活动目录读取超时，请稍后刷新重试。',
  );

  const rejectedNet = fixture(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(
    loadAuthorizedWorkspace(rejectedNet.client, user),
    (cause: unknown) => cause instanceof AccessPassphraseError && cause.kind === 'network'
      && formatWorkspaceReadError(cause) === '无法连接云端服务，请检查网络后刷新。',
  );

  const rejectedTimeout = fixture(() => { throw new DOMException('Timed out', 'TimeoutError'); });
  await assert.rejects(
    loadAuthorizedWorkspace(rejectedTimeout.client, user),
    (cause: unknown) => cause instanceof AccessPassphraseError && cause.kind === 'timeout',
  );
});
