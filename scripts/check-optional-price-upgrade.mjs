/** Disposable legacy-schema upgrade checks. Never connects to a hosted database. */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const read = name => readFile(new URL('../' + name, import.meta.url), 'utf8');
let checks = 0;
const pass = name => { checks++; console.log('ok ' + checks + ' - ' + name); };
function replaceExactly(source, from, to, count = 1) {
  assert.equal(source.split(from).length - 1, count, 'Legacy reconstruction drift: ' + from);
  return source.replaceAll(from, to);
}
async function snapshot() {
  const rows = {};
  for (const table of ['purchase_records', 'settlement_lines', 'settlement_versions']) {
    rows[table] = (await db.query('select * from public.' + table + ' order by id')).rows;
  }
  rows.catalog = (await db.query(`select c.oid,c.relname,c.relacl::text,c.relrowsecurity,
      a.attnum,a.attname,a.attacl::text
    from pg_class c join pg_attribute a on a.attrelid=c.oid
    where c.oid in ('public.purchase_records'::regclass,'public.settlement_lines'::regclass,'public.settlement_versions'::regclass)
      and a.attnum>0 and not a.attisdropped order by c.relname,a.attnum`)).rows;
  rows.triggers = (await db.query(`select oid,tgrelid,tgname,tgfoid,tgenabled,tgtype from pg_trigger
    where tgrelid in ('public.purchase_records'::regclass,'public.settlement_lines'::regclass,'public.settlement_versions'::regclass)
    order by tgrelid,tgname`)).rows;
  rows.guard = (await db.query(`select oid,proacl::text,prosecdef,proconfig from pg_proc
    where oid='private.guard_settlement_version()'::regprocedure`)).rows;
  rows.policies = (await db.query(`select * from pg_policies where schemaname='public'
    and tablename in ('purchase_records','settlement_lines','settlement_versions') order by tablename,policyname`)).rows;
  // PostgreSQL may rebuild a generated column's range-check object during SET
  // EXPRESSION. Preserve its semantics; NOT NULL catalog objects differ in PG18.
  rows.otherConstraints = (await db.query(`select conrelid,conname,pg_get_constraintdef(oid) as definition
    from pg_constraint where conrelid in ('public.purchase_records'::regclass,'public.settlement_lines'::regclass,'public.settlement_versions'::regclass)
      and conname<>'settlement_versions_check' and contype<>'n' order by conrelid,conname`)).rows;
  return rows;
}
async function rejectsUpgrade(name, prepare, migration) {
  await db.exec('begin;');
  await prepare();
  let rejected = false;
  try { await db.exec(migration); }
  catch (error) {
    assert.equal(error.code, '55000', name + ': ' + error.message);
    rejected = true;
  } finally { await db.exec('rollback;'); }
  assert.equal(rejected, true, name + ' must fail before modifying the schema.');
  pass(name);
}

try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as
      $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema auth to authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;`);

  // Reconstruct only the reviewed v0.1.3 declarations from the fresh baseline.
  // Exact substitutions intentionally fail if that baseline changes. Keeping
  // unrelated tables/guards real exercises data, FKs, immutability and RLS too.
  let legacy = await read('database/schema.sql');
  legacy = replaceExactly(legacy,
    'unit_price_minor bigint check (unit_price_minor between 0 and 9007199254740991),',
    'unit_price_minor bigint not null check (unit_price_minor between 0 and 9007199254740991),', 2);
  // The second declaration had an additional legacy default.
  const linesStart = legacy.indexOf('create table public.settlement_lines');
  legacy = legacy.slice(0, linesStart) + replaceExactly(legacy.slice(linesStart),
    'unit_price_minor bigint not null check', 'unit_price_minor bigint not null default 0 check');
  legacy = replaceExactly(legacy,
    'amount_minor bigint generated always as (case when quantity=0 then 0\n    when unit_price_minor is null then null else quantity::bigint * unit_price_minor end) stored',
    'amount_minor bigint generated always as (quantity::bigint * unit_price_minor) stored', 2);
  legacy = replaceExactly(legacy,
    'total_minor bigint check (total_minor between 0 and 9007199254740991),',
    'total_minor bigint not null default 0 check (total_minor between 0 and 9007199254740991),');
  legacy = replaceExactly(legacy, 'and snapshot_hash is not null and total_minor is not null))', 'and snapshot_hash is not null))');
  legacy = replaceExactly(legacy,
    `    if exists (select 1 from public.settlement_lines l where l.team_id=new.team_id
      and l.event_id=new.event_id and l.settlement_version_id=new.id
      and l.quantity>0 and (l.unit_price_minor is null or l.amount_minor is null)) then
      raise exception 'positive purchase amounts must be confirmed before finalization' using errcode='23514';
    end if;
`, '');
  await db.exec(legacy);
  assert.equal((await db.query(`select md5(prosrc) as checksum from pg_proc
    where oid='private.guard_settlement_version()'::regprocedure`)).rows[0].checksum, '2f1fc3d1474b5b0ad779e17deb58c1d0');
  pass('legacy guard body matches the reviewed deployed baseline');

  await db.exec(`begin;
    do $$ declare
      actor uuid:=gen_random_uuid(); team_key uuid:=gen_random_uuid(); venue_key uuid:=gen_random_uuid();
      hall_key uuid:=gen_random_uuid(); template_key uuid:=gen_random_uuid(); version_key uuid:=gen_random_uuid();
      event_key uuid; map_key uuid; booth_key uuid; request_key uuid; task_key uuid; record_key uuid; settlement_key uuid;
      geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}'; cells jsonb; units jsonb; i integer;
    begin
      insert into auth.users(id) values(actor);
      insert into public.teams(id,name,created_by) values(team_key,'Legacy optional price upgrade fixture',actor);
      insert into public.team_members(team_id,user_id,role,display_name) values(team_key,actor,'owner','Legacy owner');
      insert into public.venues(id,team_id,name) values(venue_key,team_key,'Legacy venue');
      insert into public.halls(id,team_id,venue_id,name) values(hall_key,team_key,venue_key,'Legacy hall');
      insert into public.map_templates(id,team_id,hall_id,name) values(template_key,team_key,hall_key,'Legacy template');
      cells:=jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',geometry));
      units:=jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',geometry));
      insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
        values(version_key,team_key,template_key,1,'published',cells,units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
      for i in 1..2 loop
        event_key:=gen_random_uuid(); map_key:=gen_random_uuid(); booth_key:=gen_random_uuid();
        request_key:=gen_random_uuid(); task_key:=gen_random_uuid(); record_key:=gen_random_uuid(); settlement_key:=gen_random_uuid();
        insert into public.events(id,team_id,name) values(event_key,team_key,'Legacy event '||i);
        insert into public.event_members(team_id,event_id,user_id,role) values(team_key,event_key,actor,'lead');
        insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name)
          values(map_key,team_key,event_key,hall_key,version_key,'Legacy frozen map');
        insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
          values(booth_key,team_key,event_key,map_key,'one','A-01',geometry);
        insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
          values(request_key,team_key,event_key,repeat('a',64),'A-01','Legacy priced item',2,booth_key);
        insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,assigned_to)
          values(task_key,team_key,event_key,request_key,booth_key,actor);
        insert into public.purchase_records(id,team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
          values(record_key,team_key,event_key,task_key,request_key,2,123*i,'purchased',actor);
        insert into public.settlement_versions(id,team_id,event_id,version,based_on_revision)
          values(settlement_key,team_key,event_key,1,0);
        insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
          values(team_key,event_key,settlement_key,record_key,request_key);
        if i=2 then
          update public.settlement_versions set status='finalized',finalized_by=actor,finalized_at=now(),snapshot_hash=repeat('b',64)
            where id=settlement_key;
        end if;
      end loop;
    end $$;
    commit;`);
  const before = await snapshot();
  assert.equal(before.purchase_records.length, 2);
  assert.equal(before.settlement_versions.find(row => row.status === 'draft').total_minor, 0);
  assert.equal(before.settlement_versions.find(row => row.status === 'finalized').total_minor, 492);
  pass('legacy fixtures include priced purchases, an unchanged zero-total draft and finalized facts');

  const migration = await read('database/optional-purchase-prices.sql');
  const names = (await readdir(new URL('../supabase/migrations/', import.meta.url)))
    .filter(name => name.endsWith('_optional_purchase_prices.sql'));
  assert.equal(names.length, 1, 'Exactly one recorded optional-price migration is required.');
  assert.equal(await read('supabase/migrations/' + names[0]), migration, 'Recorded migration must match reviewed canonical SQL.');
  pass('recorded migration exactly matches the reviewed incremental SQL');
  await rejectsUpgrade('unexpected nullable legacy column stops the upgrade',
    () => db.exec('alter table public.purchase_records alter column unit_price_minor drop not null;'), migration);
  assert.deepEqual(await snapshot(), before);
  const oldGuard = (await db.query(`select pg_get_functiondef('private.guard_settlement_version()'::regprocedure) as definition`)).rows[0].definition;
  await rejectsUpgrade('an unrecognized legacy guard body stops the upgrade',
    () => db.exec(replaceExactly(oldGuard, 'declare calculated_total numeric; line_count bigint;',
      'declare calculated_total numeric; line_count bigint; -- unreviewed guard change')), migration);
  assert.deepEqual(await snapshot(), before);

  await db.exec(migration);
  assert.deepEqual(await snapshot(), before, 'Upgrade must preserve complete old rows, column identities, ACLs, RLS and trigger identities.');
  pass('upgrade preserves every old row and all column, trigger and permission identities');
  const guard = (await db.query(`select prosrc from pg_proc where oid='private.guard_settlement_version()'::regprocedure`)).rows[0].prosrc;
  const target = await read('database/schema.sql');
  const targetBody = target.match(/create function private\.guard_settlement_version\(\) returns trigger[\s\S]*?as \$\$([\s\S]*?)\$\$;/)?.[1];
  assert.ok(targetBody, 'Fresh baseline guard must exist.');
  assert.equal(guard, targetBody, 'Incremental and fresh-baseline guards must remain identical.');
  pass('upgraded settlement guard equals the fresh target baseline');

  const results = await db.exec(await read('database/verify-optional-purchase-prices.sql'));
  const verification = results.flatMap(result => result.rows ?? []).find(row => row.verification);
  assert.ok(verification, 'Hosted verification SQL must report its actual result.');
  console.log(verification.checks + ' rollback-only SQL assertions passed.');
  assert.deepEqual(await snapshot(), before, 'Verification SQL must roll back all purchase/settlement fixtures.');
  assert.equal((await db.query('select count(*)::integer as count from auth.users')).rows[0].count, 1);
  pass('shared hosted verification passes and rolls back all temporary account and business data');

  await rejectsUpgrade('reapplying the one-time increment fails without changing upgraded data', async () => {}, migration);
  assert.deepEqual(await snapshot(), before);
  console.log(checks + ' upgrade checks passed. In-memory PostgreSQL only; no hosted connection or real concurrent sessions.');
} catch (error) {
  console.error(error.message, error.code ?? '', error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally { await db.close(); }
