/** Disposable PostgreSQL/WASM checks. Authentication is a test double, not a live Supabase session. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const uid = value => '00000000-0000-4000-8000-' + String(value).padStart(12, '0');
const alice = uid(1);
const bob = uid(2);
const operationId = uid(101);
const signature = 'public.create_team_and_event(uuid,text,text,text)';
const query = (sql, values = []) => db.query(sql, values);
let checks = 0;
function pass(name) {
  checks += 1;
  console.log('ok ' + checks + ' - ' + name);
}
async function rejects(name, action, code) {
  await assert.rejects(action, error => error.code === code, name);
  pass(name);
}
async function authenticate(userId, claims = { is_anonymous: false }, role = 'authenticated') {
  await db.exec('reset role');
  await query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)", [userId ?? '', JSON.stringify(claims)]);
  await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
}
async function create(operation = operationId, team = '  同一跑摊组  ', event = '  冬季即売会  ', display = '  同一  ') {
  return (await query('select public.create_team_and_event($1,$2,$3,$4) as result', [operation, team, event, display])).rows[0].result;
}
async function counts() {
  return (await query(`select
    (select count(*)::int from public.teams) as teams,
    (select count(*)::int from public.team_members) as team_members,
    (select count(*)::int from public.events) as events,
    (select count(*)::int from public.event_members) as event_members,
    (select count(*)::int from private.bootstrap_receipts) as receipts`)).rows[0];
}

try {
  // These doubles are deliberately absent from both deployment SQL files.
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    create function auth.jwt() returns jsonb language sql stable as $$
      select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb
    $$;
    grant usage on schema auth to authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;
  `);
  await db.exec(await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../database/bootstrap.sql', import.meta.url), 'utf8'));
  console.log('Engine: ' + (await query('select version() as version')).rows[0].version);
  console.log('Local authentication doubles and one database connection. No hosted Auth, mail, or multi-connection race verification.');

  const tables = (await query("select tablename,rowsecurity from pg_tables where schemaname='public'")).rows;
  assert.equal(tables.length, 18);
  assert.ok(tables.every(table => table.rowsecurity));
  assert.equal((await query("select rowsecurity from pg_tables where schemaname='private' and tablename='bootstrap_receipts'")).rows[0].rowsecurity, true);
  pass('18 public tables retain RLS and bootstrap receipts have private RLS');

  const wrapper = (await query(`select prosecdef,proconfig from pg_proc where oid=$1::regprocedure`, [signature])).rows[0];
  assert.equal(wrapper.prosecdef, false);
  assert.ok(wrapper.proconfig.some(value => /^search_path=(?:""|)$/.test(value)));
  const helpers = (await query(`select p.oid,p.proconfig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' and p.prosecdef`)).rows;
  assert.equal(helpers.length, 1);
  assert.ok(helpers[0].proconfig.some(value => /^search_path=(?:""|)$/.test(value)));
  pass('public entry is invoker and only private helper elevates with an empty search path');

  for (const role of ['anon', 'authenticated']) {
    const grants = (await query('select has_function_privilege($1,$2,\'EXECUTE\') as wrapper,has_function_privilege($1,$3::oid,\'EXECUTE\') as helper', [role, signature, helpers[0].oid])).rows[0];
    assert.equal(grants.wrapper, role === 'authenticated');
    assert.equal(grants.helper, role === 'authenticated');
  }
  const publicExecutions = (await query(`select count(*)::int as total from pg_proc p,
    lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where p.oid in ($1::regprocedure,$2::oid) and a.grantee=0 and a.privilege_type='EXECUTE'`, [signature, helpers[0].oid])).rows[0].total;
  assert.equal(publicExecutions, 0);
  pass('function execution is explicitly restricted to authenticated callers');

  await query('insert into auth.users(id) values ($1),($2)', [alice, bob]);
  await authenticate(alice);
  const first = await create();
  assert.equal(first.duplicate, false);
  assert.match(first.teamId, /^[0-9a-f-]{36}$/);
  assert.match(first.eventId, /^[0-9a-f-]{36}$/);
  const team = (await query('select * from public.teams')).rows[0];
  const member = (await query('select * from public.team_members')).rows[0];
  const event = (await query('select * from public.events')).rows[0];
  const eventMember = (await query('select * from public.event_members')).rows[0];
  assert.equal(team.id, first.teamId);
  assert.equal(team.name, '同一跑摊组');
  assert.equal(team.created_by, alice);
  assert.equal(member.role, 'owner');
  assert.equal(member.status, 'active');
  assert.equal(member.display_name, '同一');
  assert.equal(event.id, first.eventId);
  assert.equal(event.team_id, first.teamId);
  assert.equal(event.name, '冬季即売会');
  assert.equal(event.timezone, 'Asia/Tokyo');
  assert.equal(eventMember.role, 'lead');
  assert.equal(eventMember.status, 'active');
  pass('one signed-in caller atomically receives a team, owner membership, event, and lead membership');

  assert.deepEqual(await create(), { ...first, duplicate: true });
  assert.equal((await query('select count(*)::int as total from public.teams')).rows[0].total, 1);
  pass('same operation and payload replays the original IDs without duplicate rows');
  await rejects('same operation cannot carry a different event', () => create(operationId, '  同一跑摊组  ', '另一个活动'), '22023');
  await rejects('whitespace changes cannot silently reuse an operation with different raw input', () => create(operationId, '同一跑摊组', '冬季即売会', '同一'), '22023');
  for (const [name, args] of [
    ['missing operation ID', [null]],
    ['blank team', [uid(110), '   ']],
    ['blank event', [uid(111), 'Team', '   ']],
    ['blank display name', [uid(112), 'Team', 'Event', '   ']],
    ['null team', [uid(113), null]],
    ['overlong team', [uid(114), 'a'.repeat(121)]],
    ['overlong event', [uid(115), 'Team', 'a'.repeat(201)]],
    ['overlong display name', [uid(116), 'Team', 'Event', 'a'.repeat(81)]],
  ]) await rejects(name + ' is rejected before creating rows', () => create(...args), '22023');

  await rejects('authenticated browser cannot inspect bootstrap receipts', () => query('select * from private.bootstrap_receipts'), '42501');
  for (const [table, sql, values] of [
    ['teams', 'insert into public.teams(name,created_by) values ($1,$2)', ['Direct', alice]],
    ['team_members', 'insert into public.team_members(team_id,user_id,role,display_name) values ($1,$2,$3,$4)', [first.teamId, bob, 'owner', 'Direct']],
    ['events', 'insert into public.events(team_id,name) values ($1,$2)', [first.teamId, 'Direct']],
    ['event_members', 'insert into public.event_members(team_id,event_id,user_id,role) values ($1,$2,$3,$4)', [first.teamId, first.eventId, bob, 'lead']],
  ]) await rejects('browser has no direct insert grant on ' + table, () => query(sql, values), '42501');

  for (const [name, user, claims, role] of [
    ['no signed-in user', null, { is_anonymous: false }],
    ['anonymous signed-in user', alice, { is_anonymous: true }],
    ['missing non-anonymous assertion', alice, {}],
    ['unknown auth user', uid(999), { is_anonymous: false }],
    ['anon database role', alice, { is_anonymous: false }, 'anon'],
  ]) {
    await authenticate(user, claims, role);
    await rejects(name + ' cannot bootstrap', () => create(uid(120)), '42501');
  }

  await authenticate(bob);
  const second = await create();
  assert.equal(second.duplicate, false);
  assert.notEqual(second.teamId, first.teamId);
  assert.notEqual(second.eventId, first.eventId);
  assert.deepEqual((await query('select id from public.teams')).rows.map(row => row.id), [second.teamId]);
  assert.deepEqual((await query('select id from public.events')).rows.map(row => row.id), [second.eventId]);
  assert.deepEqual(await create(), { ...second, duplicate: true });
  await authenticate(alice);
  assert.deepEqual((await query('select id from public.teams')).rows.map(row => row.id), [first.teamId]);
  assert.deepEqual((await query('select id from public.events')).rows.map(row => row.id), [first.eventId]);
  pass('operation IDs are user-scoped and RLS isolates both users after bootstrap');

  for (const table of ['team_members', 'event_members']) {
    await db.exec('reset role');
    await query(`update public.${table} set status='revoked' where team_id=$1 and user_id=$2`, [first.teamId, alice]);
    await authenticate(alice);
    await rejects('revoked ' + table + ' membership prevents receipt replay', () => create(), '42501');
    await db.exec('reset role');
    await query(`update public.${table} set status='active' where team_id=$1 and user_id=$2`, [first.teamId, alice]);
  }

  await db.exec(`
    create function private.bootstrap_forced_failure() returns trigger language plpgsql as $$
    begin raise exception 'test failure after earlier bootstrap inserts' using errcode='23514'; end;
    $$;
    create trigger bootstrap_test_failure before insert on public.event_members for each row execute function private.bootstrap_forced_failure();
  `);
  const beforeFailure = await counts();
  await authenticate(alice);
  await rejects('a late event membership failure rolls back the bootstrap transaction', () => create(uid(130)), '23514');
  await db.exec('reset role');
  assert.deepEqual(await counts(), beforeFailure);
  await db.exec('drop trigger bootstrap_test_failure on public.event_members; drop function private.bootstrap_forced_failure();');
  pass('failed bootstrap leaves no team, membership, event, or receipt behind');
  assert.deepEqual(await counts(), { teams: 2, team_members: 2, events: 2, event_members: 2, receipts: 2 });
  console.log('\n' + checks + ' bootstrap checks passed. No cloud database was used.');
} finally {
  await db.close();
}
