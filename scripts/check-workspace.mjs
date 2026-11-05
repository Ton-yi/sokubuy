/** Disposable PostgreSQL/WASM checks; authentication is a local test double. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const uid = value => '00000000-0000-4000-8000-' + String(value).padStart(12, '0');
const [owner, admin, member, outsider] = [1, 2, 3, 4].map(uid);
const operation = uid(101);
const signature = 'public.create_team_event(uuid,uuid,text)';
const helperSignature = 'private.create_team_event(uuid,uuid,text)';
const query = (sql, values = []) => db.query(sql, values);
let checks = 0;
function pass(name) { console.log('ok ' + ++checks + ' - ' + name); }
async function rejects(name, action, code) {
  await assert.rejects(action, error => error.code === code, name);
  pass(name);
}
async function authenticate(userId, claims = { is_anonymous: false }, role = 'authenticated') {
  await db.exec('reset role');
  await query("select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claims',$2,false)", [userId ?? '', JSON.stringify(claims)]);
  await db.exec(role === 'anon' ? 'set role anon' : 'set role authenticated');
}
async function create(teamId, id = operation, name = '  第二场即売会  ') {
  return (await query('select public.create_team_event($1,$2,$3) as result', [id, teamId, name])).rows[0].result;
}
async function counts() {
  return (await query(`select
    (select count(*)::int from public.events) as events,
    (select count(*)::int from public.event_members) as members,
    (select count(*)::int from private.event_creation_receipts) as receipts`)).rows[0];
}

try {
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
  for (const file of ['schema.sql', 'bootstrap.sql', 'workspace.sql']) {
    await db.exec(await readFile(new URL('../database/' + file, import.meta.url), 'utf8'));
  }
  console.log('Engine: ' + (await query('select version() as version')).rows[0].version);
  console.log('One local connection with authentication doubles; not a hosted Auth or concurrency test.');

  assert.equal((await query("select rowsecurity from pg_tables where schemaname='private' and tablename='event_creation_receipts'")).rows[0].rowsecurity, true);
  for (const role of ['anon', 'authenticated']) {
    const grants = (await query(`select has_function_privilege($1,$2,'EXECUTE') as wrapper,
      has_function_privilege($1,$3,'EXECUTE') as helper,
      has_table_privilege($1,'private.event_creation_receipts','SELECT,INSERT,UPDATE,DELETE') as receipts`, [role, signature, helperSignature])).rows[0];
    assert.equal(grants.wrapper, role === 'authenticated');
    assert.equal(grants.helper, role === 'authenticated');
    assert.equal(grants.receipts, false);
  }
  pass('private receipts have RLS and no browser table grants; only authenticated callers execute');
  const functions = (await query(`select p.prosecdef,p.proconfig,n.nspname from pg_proc p
    join pg_namespace n on n.oid=p.pronamespace where p.oid in ($1::regprocedure,$2::regprocedure)`, [signature, helperSignature])).rows;
  assert.equal(functions.length, 2);
  assert.ok(functions.every(row => row.proconfig.some(value => /^search_path=(?:""|)$/.test(value))));
  assert.equal(functions.find(row => row.nspname === 'public').prosecdef, false);
  assert.equal(functions.find(row => row.nspname === 'private').prosecdef, true);
  assert.equal((await query(`select count(*)::int as total from pg_proc p,
    lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where p.oid in ($1::regprocedure,$2::regprocedure) and a.grantee=0 and a.privilege_type='EXECUTE'`, [signature, helperSignature])).rows[0].total, 0);
  pass('only private helper elevates, empty search paths and no PUBLIC execute grants');

  await query('insert into auth.users(id) values ($1),($2),($3),($4)', [owner, admin, member, outsider]);
  await authenticate(owner);
  const teamA = (await query('select public.create_team_and_event($1,$2,$3,$4) as result', [uid(10), 'Team A', 'Initial A', 'Owner display'])).rows[0].result;
  await authenticate(outsider);
  const teamB = (await query('select public.create_team_and_event($1,$2,$3,$4) as result', [uid(10), 'Team B', 'Initial B', 'Other display'])).rows[0].result;
  await db.exec('reset role');
  await query(`insert into public.team_members(team_id,user_id,role,display_name) values
    ($1,$2,'admin','Admin display'),($1,$3,'member','Member display')`, [teamA.teamId, admin, member]);
  await authenticate(owner);
  const first = await create(teamA.teamId);
  assert.equal(first.duplicate, false);
  assert.equal(first.teamId, teamA.teamId);
  assert.notEqual(first.eventId, teamA.eventId);
  const event = (await query('select * from public.events where id=$1', [first.eventId])).rows[0];
  const eventMember = (await query('select * from public.event_members where event_id=$1', [first.eventId])).rows[0];
  assert.equal(event.name, '第二场即売会');
  assert.equal(event.status, 'draft');
  assert.equal(event.timezone, 'Asia/Tokyo');
  assert.equal(eventMember.user_id, owner);
  assert.equal(eventMember.role, 'lead');
  assert.equal(eventMember.status, 'active');
  assert.equal((await query('select display_name from public.team_members where team_id=$1 and user_id=$2', [teamA.teamId, owner])).rows[0].display_name, 'Owner display');
  pass('owner atomically creates a draft event and own lead membership without changing team display name');
  assert.deepEqual(await create(teamA.teamId), { ...first, duplicate: true });
  await db.exec('reset role');
  assert.deepEqual(await counts(), { events: 3, members: 3, receipts: 1 });
  pass('same operation and exact payload return the same event without additional rows');
  await authenticate(owner);
  await rejects('changed event name cannot reuse an operation', () => create(teamA.teamId, operation, 'Changed'), '22023');
  await rejects('changed raw whitespace cannot reuse an operation', () => create(teamA.teamId, operation, '第二场即売会'), '22023');
  for (const [name, args] of [
    ['missing operation', [teamA.teamId, null]],
    ['missing team', [null, uid(110)]],
    ['null event name', [teamA.teamId, uid(111), null]],
    ['blank event name', [teamA.teamId, uid(112), '   ']],
    ['overlong event name', [teamA.teamId, uid(113), 'a'.repeat(201)]],
  ]) await rejects(name + ' is rejected', () => create(...args), '22023');

  await authenticate(admin);
  const adminResult = await create(teamA.teamId);
  assert.equal(adminResult.duplicate, false);
  assert.notEqual(adminResult.eventId, first.eventId);
  assert.deepEqual(await create(teamA.teamId), { ...adminResult, duplicate: true });
  assert.equal((await query('select role from public.event_members where event_id=$1', [adminResult.eventId])).rows[0].role, 'lead');
  pass('active admin creates own event and same operation UUID is scoped to the account');

  for (const [label, userId, claims, role] of [
    ['ordinary team member', member, { is_anonymous: false }],
    ['other team owner', outsider, { is_anonymous: false }],
    ['missing signed-in user', null, { is_anonymous: false }],
    ['anonymous signed-in user', owner, { is_anonymous: true }],
    ['missing permanent-account claim', owner, {}],
    ['unknown account', uid(999), { is_anonymous: false }],
    ['anon role', owner, { is_anonymous: false }, 'anon'],
  ]) {
    await authenticate(userId, claims, role);
    await rejects(label + ' cannot create an event in Team A', () => create(teamA.teamId, uid(120)), '42501');
  }
  await authenticate(owner);
  await rejects('cannot create in another team', () => create(teamB.teamId, uid(121)), '42501');
  await rejects('cannot create in nonexistent team', () => create(uid(999), uid(122)), '42501');
  assert.equal((await query('select count(*)::int as count from public.events where team_id=$1', [teamB.teamId])).rows[0].count, 0);
  await authenticate(outsider);
  assert.equal((await query('select count(*)::int as count from public.events where team_id=$1', [teamA.teamId])).rows[0].count, 0);
  pass('RLS hides other teams events from both owners');

  await authenticate(owner);
  await rejects('client cannot inspect event-creation receipts', () => query('select * from private.event_creation_receipts'), '42501');
  await rejects('client cannot create events directly', () => query('insert into public.events(team_id,name) values ($1,$2)', [teamA.teamId, 'Direct']), '42501');
  await rejects('client cannot create lead membership directly', () => query('insert into public.event_members(team_id,event_id,user_id,role) values ($1,$2,$3,$4)', [teamA.teamId, first.eventId, member, 'lead']), '42501');

  for (const [label, table, assignments, whereValues] of [
    ['revoked team', 'team_members', "status='revoked'", [teamA.teamId, owner]],
    ['demoted team', 'team_members', "role='member'", [teamA.teamId, owner]],
    ['revoked event', 'event_members', "status='revoked'", [teamA.teamId, owner, first.eventId]],
    ['demoted event', 'event_members', "role='viewer'", [teamA.teamId, owner, first.eventId]],
  ]) {
    await db.exec('reset role');
    await query(`update public.${table} set ${assignments} where team_id=$1 and user_id=$2${table === 'event_members' ? ' and event_id=$3' : ''}`, whereValues);
    await authenticate(owner);
    await rejects(label + ' authorization rejects old receipt replay', () => create(teamA.teamId), '42501');
    await db.exec('reset role');
    await query(`update public.${table} set status='active',role=$${table === 'event_members' ? '4' : '3'} where team_id=$1 and user_id=$2${table === 'event_members' ? ' and event_id=$3' : ''}`, [...whereValues, table === 'event_members' ? 'lead' : 'owner']);
  }
  await query("update public.team_members set status='revoked' where team_id=$1 and user_id=$2", [teamA.teamId, admin]);
  await authenticate(admin);
  await rejects('revoked admin cannot create a fresh event', () => create(teamA.teamId, uid(130)), '42501');
  await db.exec('reset role');
  await query("update public.team_members set status='active' where team_id=$1 and user_id=$2", [teamA.teamId, admin]);

  await db.exec(`
    create function private.workspace_test_failure() returns trigger language plpgsql as $$
    begin raise exception 'test receipt failure' using errcode='23514'; end; $$;
    create trigger workspace_test_failure before insert on private.event_creation_receipts
      for each row execute function private.workspace_test_failure();
  `);
  const beforeFailure = await counts();
  await authenticate(owner);
  await rejects('late receipt failure rejects the command', () => create(teamA.teamId, uid(140)), '23514');
  await db.exec('reset role');
  assert.deepEqual(await counts(), beforeFailure);
  await db.exec('drop trigger workspace_test_failure on private.event_creation_receipts; drop function private.workspace_test_failure();');
  pass('receipt failure rolls back event and lead membership together');
  await rejects('receipts cannot be changed even through administrative SQL', () => query("update private.event_creation_receipts set payload='{}'::jsonb"), '23514');
  await rejects('receipts cannot be deleted', () => query('delete from private.event_creation_receipts'), '23514');
  assert.deepEqual(await counts(), { events: 4, members: 4, receipts: 2 });
  pass('all rejected operations leave only the two intended new events and receipts');
  await db.exec(await readFile(new URL('../database/venues.sql', import.meta.url), 'utf8'));
  await db.exec(await readFile(new URL('../database/verify-venues.sql', import.meta.url), 'utf8'));
  pass('venue creation, replay, validation, membership privileges and event history');
  console.log('\n' + checks + ' workspace checks passed. No cloud database was used.');
} finally {
  await db.close();
}
