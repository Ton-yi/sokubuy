import { beforeConflictMigration } from './historical-conflict-fixture.mjs';
/** Disposable PostgreSQL/WASM membership checks. Auth claims are local doubles. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const uid = value => '00000000-0000-4000-8000-' + String(value).padStart(12, '0');
const token = value => value.toString(16).padStart(64, '0');
const [owner, admin, lead, runner, viewer, newcomer, existingAdmin, outsider, revokedTeam, revokedEvent, issuer] = Array.from({ length: 11 }, (_, index) => uid(index + 1));
const query = (sql, args = []) => db.query(sql, args);
let checks = 0, operation = 100;
const op = () => uid(++operation);
function pass(name) { console.log('ok ' + ++checks + ' - ' + name); }
async function rejects(name, action, codes = ['42501']) {
  await assert.rejects(action, error => codes.includes(error.code), name);
  pass(name);
}
async function authenticate(userId, claims = { is_anonymous: false }, role = 'authenticated') {
  await db.exec('reset role');
  await query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)", [userId ?? '', JSON.stringify(claims)]);
  await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
}
async function result(sql, values) { return (await query(sql, values)).rows[0].result; }
let teamA, teamB;
const roster = (team = teamA.teamId, event = teamA.eventId) => result('select public.get_event_members($1,$2) as result', [team, event]);
const invite = (value, role = 'runner', operationId = op(), team = teamA.teamId, event = teamA.eventId) => result('select public.create_event_invitation($1,$2,$3,$4,$5) as result', [operationId, team, event, role, value]);
const accept = (value, display = '新成员') => result('select public.accept_event_invitation($1,$2) as result', [value, display]);
const revoke = (id, operationId = op(), team = teamA.teamId, event = teamA.eventId) => result('select public.revoke_event_invitation($1,$2,$3,$4) as result', [operationId, team, event, id]);
const update = (userId, expectedRole, expectedStatus, role, status, operationId = op(), team = teamA.teamId, event = teamA.eventId) => result('select public.update_event_member($1,$2,$3,$4,$5,$6,$7,$8) as result', [operationId, team, event, userId, expectedRole, expectedStatus, role, status]);
async function rawMembership(userId) {
  await db.exec('reset role');
  return (await query('select tm.role as team_role,tm.status as team_status,tm.display_name,em.role,em.status from public.team_members tm left join public.event_members em on em.team_id=tm.team_id and em.user_id=tm.user_id and em.event_id=$3 where tm.team_id=$1 and tm.user_id=$2', [teamA.teamId, userId, teamA.eventId])).rows[0];
}
async function counts() {
  return (await query(`select (select count(*)::int from public.team_members) as team_members,
    (select count(*)::int from public.event_members) as event_members,
    (select count(*)::int from private.event_invitations) as invitations,
    (select count(*)::int from private.member_command_receipts) as receipts`)).rows[0];
}

try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema auth to authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;`);
  for (const file of ['schema.sql', 'bootstrap.sql', 'workspace.sql', 'members.sql']) await db.exec(await readFile(new URL('../database/' + file, import.meta.url), 'utf8'));
  console.log('Engine: ' + (await query('select version() as version')).rows[0].version);
  console.log('One connection and local Auth doubles; no hosted Auth sessions, mail or concurrent-connection proof.');
  const signatures = [
    'public.get_event_members(uuid,uuid)',
    'public.create_event_invitation(uuid,uuid,uuid,text,text)',
    'public.accept_event_invitation(text,text)',
    'public.revoke_event_invitation(uuid,uuid,uuid,uuid)',
    'public.update_event_member(uuid,uuid,uuid,uuid,text,text,text,text)',
  ];
  for (const signature of signatures) {
    const info = (await query("select p.prosecdef,p.proconfig,has_function_privilege('authenticated',p.oid,'EXECUTE') as authenticated,has_function_privilege('anon',p.oid,'EXECUTE') as anon from pg_proc p where p.oid=$1::regprocedure", [signature])).rows[0];
    assert.equal(info.prosecdef, false);
    assert.equal(info.authenticated, true);
    assert.equal(info.anon, false);
    assert.ok(info.proconfig.some(value => /^search_path=(?:""|)$/.test(value)));
  }
  pass('all five public RPCs are invokers, pin search_path, and require authenticated execution');
  for (const table of ['event_invitations', 'member_command_receipts']) {
    assert.equal((await query("select rowsecurity from pg_tables where schemaname='private' and tablename=$1", [table])).rows[0].rowsecurity, true);
    for (const role of ['anon', 'authenticated']) assert.equal((await query('select has_table_privilege($1,$2,\'SELECT,INSERT,UPDATE,DELETE\') as allowed', [role, 'private.' + table])).rows[0].allowed, false);
  }
  pass('new private tables have RLS and no anon or authenticated table privileges');
  assert.equal((await query("select count(*)::int as n from pg_tables where schemaname='public' and rowsecurity")).rows[0].n, 18);
  pass('membership slice preserves the 18 existing public tables and their RLS');
  await query('insert into auth.users(id) select unnest($1::uuid[])', [Array.from({ length: 25 }, (_, index) => uid(index + 1))]);
  await authenticate(owner);
  teamA = await result('select public.create_team_and_event($1,$2,$3,$4) as result', [op(), 'Team A', 'Activity A', 'Owner']);
  await authenticate(outsider);
  teamB = await result('select public.create_team_and_event($1,$2,$3,$4) as result', [op(), 'Team B', 'Activity B', 'Other owner']);
  await db.exec('reset role');
  for (const [id, role, status, name] of [
    [admin, 'admin', 'active', 'Admin'], [lead, 'member', 'active', 'Lead'], [runner, 'member', 'active', 'Runner'],
    [viewer, 'member', 'active', 'Viewer'], [existingAdmin, 'admin', 'active', 'Keep original name'],
    [revokedTeam, 'member', 'revoked', 'Revoked team member'], [revokedEvent, 'member', 'active', 'Revoked event member'],
    [issuer, 'member', 'active', 'Second lead'],
  ]) await query('insert into public.team_members(team_id,user_id,role,status,display_name) values($1,$2,$3,$4,$5)', [teamA.teamId, id, role, status, name]);
  for (const [id, role, status] of [[lead, 'lead', 'active'], [runner, 'runner', 'active'], [viewer, 'viewer', 'active'], [revokedEvent, 'viewer', 'revoked'], [issuer, 'lead', 'active']]) {
    await query('insert into public.event_members(team_id,event_id,user_id,role,status) values($1,$2,$3,$4,$5)', [teamA.teamId, teamA.eventId, id, role, status]);
  }

  await authenticate(owner);
  let list = await roster();
  assert.equal(list.canManage, true); assert.equal(list.canManageLeads, true);
  assert.ok(list.members.some(row => row.userId === revokedEvent && row.status === 'revoked'));
  for (const row of list.members) assert.deepEqual(Object.keys(row).sort(), ['displayName', 'role', 'status', 'userId']);
  pass('manager roster exposes only member whitelist fields, including revoked activity members');
  await authenticate(lead); list = await roster();
  assert.equal(list.canManage, true); assert.equal(list.canManageLeads, false);
  pass('activity leads can manage ordinary roles without team-administrator powers');
  for (const person of [runner, viewer]) {
    await authenticate(person); list = await roster();
    assert.equal(list.canManage, false); assert.equal(list.canManageLeads, false);
    assert.ok(list.members.every(row => row.status === 'active')); assert.deepEqual(list.invitations, []);
  }
  pass('runner and viewer rosters show only active members and no invitation list');
  for (const [name, person, claims, role] of [
    ['other team owner', outsider], ['unjoined account', newcomer], ['revoked team member', revokedTeam], ['revoked event member', revokedEvent],
    ['missing session', null], ['anonymous account', owner, { is_anonymous: true }], ['missing permanent claim', owner, {}], ['anon database role', owner, { is_anonymous: false }, 'anon'],
  ]) { await authenticate(person, claims, role); await rejects(name + ' cannot read activity roster', () => roster()); }

  await authenticate(owner);
  const firstOp = op(), firstToken = token(1);
  const firstInvite = await invite(firstToken, 'runner', firstOp);
  assert.equal(firstInvite.role, 'runner'); assert.equal(firstInvite.duplicate, false);
  assert.equal(firstInvite.teamId, teamA.teamId); assert.equal(firstInvite.eventId, teamA.eventId);
  assert.ok(Math.abs(Date.parse(firstInvite.expiresAt) - Date.now() - 86400000) < 10000);
  assert.deepEqual(await invite(firstToken, 'runner', firstOp), { ...firstInvite, duplicate: true });
  pass('invitation is single-role scoped, server-expiring in 24 hours, and exact retries reuse its ID');
  await db.exec('reset role');
  const stored = (await query('select * from private.event_invitations where id=$1', [firstInvite.invitationId])).rows[0];
  assert.match(stored.token_hash, /^[0-9a-f]{64}$/); assert.notEqual(stored.token_hash, firstToken);
  assert.equal(stored.token_hash, (await query("select encode(sha256(convert_to($1,'UTF8')),'hex') as digest", [firstToken])).rows[0].digest);
  assert.equal(JSON.stringify(stored).includes(firstToken), false);
  pass('server stores only the SHA-256 token digest, not the invitation secret');
  await authenticate(owner);
  await rejects('same create operation cannot change role', () => invite(firstToken, 'viewer', firstOp), ['22023']);
  await rejects('same create operation cannot change token', () => invite(token(2), 'runner', firstOp), ['22023']);
  for (const bad of ['lead', 'owner', '', null]) await rejects('invites cannot grant unsupported role ' + bad, () => invite(token(3), bad), ['22023']);
  for (const bad of ['', 'a'.repeat(63), 'G'.repeat(64), 'A'.repeat(64), null]) await rejects('invalid invitation secret is rejected', () => invite(bad), ['22023']);
  for (const person of [runner, viewer, outsider]) { await authenticate(person); await rejects('ordinary or foreign member cannot create an invitation', () => invite(token(4))); }
  await authenticate(admin); const adminInvite = await invite(token(5), 'viewer');
  await authenticate(lead); const leadInvite = await invite(token(6), 'viewer');
  assert.equal(adminInvite.role, 'viewer'); assert.equal(leadInvite.role, 'viewer');
  pass('active team administrator and event lead can issue runner/viewer invitations');

  await authenticate(newcomer);
  const accepted = await accept(firstToken, '  New display  ');
  assert.equal(accepted.teamId, teamA.teamId); assert.equal(accepted.eventId, teamA.eventId); assert.equal(accepted.role, 'runner'); assert.equal(accepted.duplicate, false);
  assert.deepEqual(await accept(firstToken, '  New display  '), { ...accepted, duplicate: true });
  assert.deepEqual(await rawMembership(newcomer), { team_role: 'member', team_status: 'active', display_name: 'New display', role: 'runner', status: 'active' });
  pass('accept creates team member plus requested activity role atomically and repeats without duplication');
  await authenticate(owner);
  assert.deepEqual(await invite(firstToken, 'runner', firstOp), { ...firstInvite, duplicate: true });
  await db.exec('reset role');
  assert.equal((await query('select status from private.event_invitations where id=$1', [firstInvite.invitationId])).rows[0].status, 'accepted');
  pass('lost create response can be recovered after acceptance without making the invitation pending again');
  await authenticate(uid(12)); await rejects('another account cannot reuse a consumed invitation', () => accept(firstToken));
  await authenticate(owner);
  const preserve = await invite(token(7), 'viewer');
  await authenticate(existingAdmin); await accept(token(7), 'Do not overwrite');
  assert.deepEqual(await rawMembership(existingAdmin), { team_role: 'admin', team_status: 'active', display_name: 'Keep original name', role: 'viewer', status: 'active' });
  pass('joining preserves an existing team administrator role and display name');
  await authenticate(owner); const existingInvite = await invite(token(8));
  await authenticate(runner); await rejects('existing active event members are not silently changed or consume an invite', () => accept(token(8)), ['22023', '42501']);
  await authenticate(uid(12)); await accept(token(8));
  pass('rejected active-member acceptance leaves the one-use invitation available to a new member');

  await authenticate(owner);
  const expired = await invite(token(9));
  await db.exec('reset role'); await query("update private.event_invitations set expires_at=now()-interval '1 second' where id=$1", [expired.invitationId]);
  await authenticate(uid(13)); await rejects('expired invitation cannot be accepted', () => accept(token(9)), ['42501', '22023']);
  await authenticate(owner); assert.equal((await roster()).invitations.find(row => row.invitationId === expired.invitationId).status, 'expired');
  pass('roster projects elapsed pending invitations as expired');
  const revoked = await invite(token(10)); const revokeOp = op();
  const revokedResult = await revoke(revoked.invitationId, revokeOp);
  assert.equal(revokedResult.duplicate, false); assert.equal((await revoke(revoked.invitationId, revokeOp)).duplicate, true);
  await rejects('a command operation cannot be reused for a different command', () => revoke(revoked.invitationId, firstOp), ['22023']);
  await authenticate(uid(13)); await rejects('revoked invitation cannot be accepted', () => accept(token(10)), ['42501', '22023']);
  await authenticate(owner); await rejects('accepted invitation cannot be revoked as pending', () => revoke(firstInvite.invitationId), ['40001']);
  await authenticate(issuer); const issuerOp = op(); const staleIssuer = await invite(token(11), 'runner', issuerOp);
  await db.exec('reset role'); await query("update public.event_members set status='revoked' where team_id=$1 and event_id=$2 and user_id=$3", [teamA.teamId, teamA.eventId, issuer]);
  await authenticate(uid(13)); await rejects('invitation from a revoked issuer cannot add a new member', () => accept(token(11)), ['42501']);
  await authenticate(issuer); await rejects('revoked invitation creator cannot replay the old create command', () => invite(token(11), 'runner', issuerOp), ['42501']);
  await db.exec('reset role'); await query("update public.event_members set status='active' where team_id=$1 and event_id=$2 and user_id=$3", [teamA.teamId, teamA.eventId, issuer]);

  await authenticate(owner); await invite(token(12)); await invite(token(13));
  await authenticate(revokedTeam); await rejects('an invitation never resurrects revoked team membership', () => accept(token(12)));
  await authenticate(revokedEvent); await rejects('an invitation never resurrects revoked activity membership', () => accept(token(13)));
  for (const [name, person, claims, role] of [['no session', null], ['anonymous sign-in', uid(13), { is_anonymous: true }], ['unknown account', uid(999)], ['anon role', uid(13), { is_anonymous: false }, 'anon']]) {
    await authenticate(person, claims, role); await rejects(name + ' cannot accept an invitation', () => accept(token(12)));
  }

  await authenticate(lead);
  const roleOp = op();
  const changed = await update(newcomer, 'runner', 'active', 'viewer', 'active', roleOp);
  assert.equal(changed.role, 'viewer'); assert.equal(changed.status, 'active'); assert.equal(changed.duplicate, false);
  assert.equal((await update(newcomer, 'runner', 'active', 'viewer', 'active', roleOp)).duplicate, true);
  pass('lead changes ordinary event roles and exact replay does not repeat the mutation');
  await rejects('stale expected role cannot overwrite another change', () => update(newcomer, 'runner', 'active', 'runner', 'active'), ['40001', '22023', '23514']);
  await rejects('lead cannot promote a runner or viewer to lead', () => update(newcomer, 'viewer', 'active', 'lead', 'active'));
  await rejects('lead cannot change another lead', () => update(owner, 'lead', 'active', 'viewer', 'active'));
  await rejects('lead cannot change their own membership', () => update(lead, 'lead', 'active', 'runner', 'active'));
  await update(newcomer, 'viewer', 'active', 'viewer', 'revoked');
  await authenticate(newcomer); await rejects('accepted token replay cannot restore a later-revoked membership', () => accept(firstToken));
  await authenticate(lead); await rejects('old successful role operation cannot revive or overwrite a newer member state', () => update(newcomer, 'runner', 'active', 'viewer', 'active', roleOp), ['40001', '22023', '23514', '42501']);
  await rejects('lead cannot explicitly restore revoked activity membership', () => update(newcomer, 'viewer', 'revoked', 'runner', 'active'));
  await authenticate(admin); await update(newcomer, 'viewer', 'revoked', 'runner', 'active');
  assert.equal((await rawMembership(newcomer)).status, 'active');
  pass('owner/admin can explicitly restore a revoked activity member whose team membership remains active');
  await authenticate(admin); await update(newcomer, 'runner', 'active', 'lead', 'active');
  assert.equal((await rawMembership(newcomer)).role, 'lead');
  pass('team administrator can designate an activity lead without changing any team role');
  await authenticate(newcomer); const roleAfterAccept = await accept(firstToken);
  assert.equal(roleAfterAccept.duplicate, true); assert.equal(roleAfterAccept.role, 'lead');
  pass('accepted-token replay returns the current active role without restoring the original invite role');
  await authenticate(owner);
  await update(newcomer, 'lead', 'active', 'runner', 'active');
  await update(lead, 'lead', 'active', 'runner', 'active');
  await update(issuer, 'lead', 'active', 'viewer', 'active');
  await authenticate(admin);
  await rejects('the last active lead cannot be demoted', () => update(owner, 'lead', 'active', 'runner', 'active'), ['22023', '23514', '42501']);
  await rejects('the last active lead cannot be revoked', () => update(owner, 'lead', 'active', 'lead', 'revoked'), ['22023', '23514', '42501']);
  for (const person of [runner, viewer, outsider]) { await authenticate(person); await rejects('ordinary or foreign member cannot change activity membership', () => update(newcomer, 'runner', 'active', 'viewer', 'active')); }
  await authenticate(owner);
  await rejects('cannot change a member in another team', () => update(outsider, 'lead', 'active', 'viewer', 'active', op(), teamB.teamId, teamB.eventId));
  await rejects('role changes never modify team owner/admin roles through unsupported event values', () => update(newcomer, 'runner', 'active', 'admin', 'active'), ['22023']);
  await rejects('revoked team member cannot be explicitly restored through the event endpoint', () => update(revokedTeam, 'viewer', 'revoked', 'viewer', 'active'), ['42501', '22023']);

  await authenticate(owner); list = await roster();
  for (const row of list.invitations) assert.deepEqual(Object.keys(row).sort(), ['expiresAt', 'invitationId', 'role', 'status']);
  assert.equal(JSON.stringify(list).includes('token_hash'), false); assert.equal(JSON.stringify(list).includes(firstToken), false);
  pass('invitation projection exposes neither token digests nor secrets or recipient emails');
  await rejects('browser cannot directly inspect invitation records', () => query('select * from private.event_invitations'));
  await rejects('browser cannot directly inspect command receipts', () => query('select * from private.member_command_receipts'));
  await rejects('browser cannot directly change membership rows', () => query("update public.event_members set role='lead' where user_id=$1", [runner]));

  // Fail after membership and invitation writes to prove the entire accept rolls back.
  const failureInvite = await invite(token(14));
  await db.exec('reset role');
  await db.exec(`create function private.members_test_failure() returns trigger language plpgsql as $$begin raise exception 'test late failure' using errcode='23514';end;$$;
    create trigger members_test_failure before update on private.event_invitations for each row execute function private.members_test_failure();`);
  const beforeAcceptFailure = await counts();
  await authenticate(uid(14)); await rejects('late invitation write failure rejects acceptance', () => accept(token(14)), ['23514']);
  await db.exec('reset role'); assert.deepEqual(await counts(), beforeAcceptFailure);
  assert.equal((await query('select status from private.event_invitations where id=$1', [failureInvite.invitationId])).rows[0].status, 'pending');
  await db.exec('drop trigger members_test_failure on private.event_invitations; drop function private.members_test_failure();');
  pass('failed acceptance rolls back team membership, activity membership and invitation consumption together');

  await authenticate(owner);
  const waitingInvite = await invite(token(15));
  await db.exec('reset role');
  await db.exec(`create function private.members_test_wait() returns trigger language plpgsql as $$begin
    perform pg_sleep_until((select expires_at + interval '5 milliseconds' from private.event_invitations where id=current_setting('stallrun_test.waiting_invite')::uuid));
    return new;
  end;$$;
    create trigger members_test_wait before insert on public.team_members for each row execute function private.members_test_wait();`);
  await query("select set_config('stallrun_test.waiting_invite',$1,false)", [waitingInvite.invitationId]);
  const beforeWait = await counts();
  await authenticate(uid(15));
  await db.exec('reset role');
  await query("update private.event_invitations set expires_at=clock_timestamp()+interval '1 second' where id=$1", [waitingInvite.invitationId]);
  await db.exec('set role authenticated');
  await assert.rejects(() => accept(token(15)), error => error.code === '42501' && error.message.includes('expired before acceptance completed'));
  await db.exec('reset role'); assert.deepEqual(await counts(), beforeWait);
  assert.equal((await query('select status from private.event_invitations where id=$1', [waitingInvite.invitationId])).rows[0].status, 'pending');
  await db.exec('drop trigger members_test_wait on public.team_members; drop function private.members_test_wait();');
  pass('acceptance delayed past the expiry rolls back the tentative team membership');

  await db.exec(`create function private.members_test_failure() returns trigger language plpgsql as $$begin raise exception 'test late receipt failure' using errcode='23514';end;$$;
    create trigger members_test_failure before insert on private.member_command_receipts for each row execute function private.members_test_failure();`);
  const beforeUpdateFailure = await counts();
  await authenticate(owner); await rejects('late receipt failure rejects role mutation', () => update(newcomer, 'runner', 'active', 'viewer', 'active'), ['23514']);
  assert.equal((await rawMembership(newcomer)).role, 'runner'); assert.deepEqual(await counts(), beforeUpdateFailure);
  await db.exec('drop trigger members_test_failure on private.member_command_receipts; drop function private.members_test_failure();');
  pass('role change and receipt insertion roll back atomically');
  await rejects('command receipts cannot be overwritten by administrative SQL', () => query("update private.member_command_receipts set payload='{}'::jsonb"), ['23514']);
  await rejects('command receipts cannot be deleted', () => query('delete from private.member_command_receipts'), ['23514']);

  // The same script used on the hosted database is validated against fresh fixtures here.
  const beforeHosted = await counts();
  const usersBeforeHosted = (await query('select count(*)::int as total from auth.users')).rows[0].total;
  await db.exec(beforeConflictMigration(await readFile(new URL('../database/verify-members.sql', import.meta.url), 'utf8')));
  assert.deepEqual(await counts(), beforeHosted);
  assert.equal((await query('select count(*)::int as total from auth.users')).rows[0].total, usersBeforeHosted);
  pass('hosted verification SQL executes and rolls back its independent fixtures');
  console.log('\n' + checks + ' member checks passed. No cloud database was used.');
} finally { await db.close(); }
