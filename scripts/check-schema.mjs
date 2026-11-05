/** Local, disposable PostgreSQL/WASM checks. Never connects to a cloud database. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const uid = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const A = uid(101), B = uid(102), ea = uid(201), ea2 = uid(202), eb = uid(203);
const alice = uid(1), bob = uid(2), runner = uid(3), hash = 'a'.repeat(64);
let checks = 0;
const pass = name => { checks++; console.log('ok ' + checks + ' - ' + name); };
const q = (sql, values = []) => db.query(sql, values);
async function rejects(name, action, codes = ['23514']) {
  try { await action(); assert.fail('Expected SQL rejection: ' + name); }
  catch (error) {
    assert.ok(codes.includes(error.code), name + ': expected ' + codes.join('/') + ' but got ' + error.code + ': ' + error.message);
    await db.exec('rollback');
    pass(name);
  }
}

try {
  // TEST-ONLY auth and role doubles; deliberately absent from database/schema.sql.
  await db.exec([
    'create role anon; create role authenticated; create role service_role bypassrls;',
    'create schema auth; create table auth.users(id uuid primary key);',
    "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;",
    'grant usage on schema auth to authenticated,service_role;',
    'grant execute on function auth.uid() to authenticated,service_role;'
  ].join('\n'));
  await db.exec(await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8'));
  console.log('Engine: ' + (await q('select version() as version')).rows[0].version);
  console.log('Auth is a test double. No hosted Supabase, HTTP endpoints, or multi-connection race validation.');
  const tables = (await q("select tablename,rowsecurity from pg_tables where schemaname='public'")).rows;
  assert.equal(tables.length, 18); assert.ok(tables.every(t => t.rowsecurity));
  pass('all 18 application tables have RLS enabled');
  assert.equal((await q("select count(*)::int as n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.prosecdef")).rows[0].n, 0);
  pass('no SECURITY DEFINER functions');

  await q('insert into auth.users(id) values ($1),($2),($3)', [alice,bob,runner]);
  await q('insert into public.teams(id,name,created_by) values ($1,$2,$3),($4,$5,$6)', [A,'Team A',alice,B,'Team B',bob]);
  await q("insert into public.team_members(team_id,user_id,role,display_name) values ($1,$2,'owner','Alice'),($1,$3,'member','Runner'),($4,$5,'owner','Bob')", [A,alice,runner,B,bob]);
  await q("insert into public.events(id,team_id,name) values ($1,$2,'A1'),($3,$2,'A2'),($4,$5,'B1')", [ea,A,ea2,eb,B]);
  await q("insert into public.event_members(team_id,event_id,user_id,role) values ($1,$2,$3,'lead'),($1,$2,$4,'runner'),($1,$5,$3,'lead'),($6,$7,$8,'lead')", [A,ea,alice,runner,ea2,B,eb,bob]);

  const geometry = { x: 0.1, y: 0.1, width: 0.1, height: 0.1 };
  const cells = [{ id: 'cell-A1', prefix: 'A', number: 1, split: 'single', geometry }];
  const units = [{ id: 'cell-A1:single', cellId: 'cell-A1', prefix: 'A', number: 1, suffix: '', code: 'A-01', hitArea: geometry }];
  for (const [team,venue,hall,template,version] of [[A,301,401,451,501],[B,302,402,452,502]]) {
    await q('insert into public.venues(id,team_id,name) values ($1,$2,$3)', [uid(venue),team,'Venue']);
    await q('insert into public.halls(id,team_id,venue_id,name) values ($1,$2,$3,$4)', [uid(hall),team,uid(venue),'Hall']);
    await q('insert into public.map_templates(id,team_id,hall_id,name) values ($1,$2,$3,$4)', [uid(template),team,uid(hall),'Template']);
    await q("insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at) values ($1,$2,$3,1,'published',$4,$5,$6,$7,now())",
      [uid(version),team,uid(template),JSON.stringify(cells),JSON.stringify(units),JSON.stringify({format:'hyphenated',numberWidth:2}),hash]);
  }
  for (const [team,event,hall,version,map,booth] of [[A,ea,401,501,551,601],[A,ea2,401,501,552,602],[B,eb,402,502,553,603]]) {
    await db.exec('begin');
    await q("insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name) values ($1,$2,$3,$4,$5,'Snapshot')", [uid(map),team,event,uid(hall),uid(version)]);
    await q("insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry) values ($1,$2,$3,$4,'cell-A1','A-01',$5)", [uid(booth),team,event,uid(map),JSON.stringify(geometry)]);
    await db.exec('commit');
  }
  pass('published template copied into complete event-map snapshots');
  await q("insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,max_unit_price_minor,event_booth_id) values ($1,$2,$3,$4,'A-01','Book',2,500,$5),($6,$2,$7,$4,'A-01','Other event book',2,500,$8)",
    [uid(701),A,ea,hash,uid(601),uid(702),ea2,uid(602)]);
  await q('insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,assigned_to) values ($1,$2,$3,$4,$5,$6),($7,$2,$8,$9,$10,$11)',
    [uid(801),A,ea,uid(701),uid(601),runner,uid(802),ea2,uid(702),uid(602),alice]);

  await rejects('cross-team event member rejected', () => q("insert into public.event_members(team_id,event_id,user_id,role) values ($1,$2,$3,'runner')",[A,eb,alice]), ['23503']);
  const requestSQL = 'insert into public.source_requests(team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id) values ($1,$2,$3,$4,$5,$6,$7)';
  await rejects('cross-event request booth rejected', () => q(requestSQL,[A,ea,hash,'A-01','Bad',1,uid(602)]), ['23503']);
  await rejects('partial external identity rejected', () => q("insert into public.source_requests(team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,external_request_id) values ($1,$2,$3,'A-01','Bad',1,'external-without-system')",[A,ea,hash]));
  await rejects('negative quantity rejected', () => q(requestSQL,[A,ea,hash,'A-01','Bad',-1,null]));
  await rejects('original request cannot be overwritten', () => q('update public.source_requests set quantity_requested=3 where id=$1',[uid(701)]));
  await rejects('published version cannot change', () => q("update public.template_versions set cells='[]' where id=$1",[uid(501)]));
  await rejects('event snapshot cannot change', () => q("update public.event_maps set name='Changed' where id=$1",[uid(551)]));
  await rejects('event booth cannot change', () => q('delete from public.event_booths where id=$1',[uid(601)]));
  await rejects('invented booth outside snapshot rejected', () => q("insert into public.event_booths(team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry) values ($1,$2,$3,'invented','Z-99',$4)",[A,ea,uid(551),JSON.stringify(geometry)]));
  for (const g of [{...geometry,x:-0.1},{...geometry,x:0.95}]) assert.equal((await q('select private.valid_geometry($1::jsonb) as valid',[JSON.stringify(g)])).rows[0].valid,false);
  pass('geometry rejects negative and out-of-canvas rectangles');
  await q("insert into public.events(id,team_id,name) values ($1,$2,'Incomplete map test')",[uid(204),A]);
  await rejects('incomplete event map cannot commit', async () => {
    await db.exec('begin');
    await q("insert into public.event_maps(team_id,event_id,hall_id,template_version_id,name) values ($1,$2,$3,$4,'Missing booths')",[A,uid(204),uid(401),uid(501)]);
    await db.exec('commit');
  });

  await db.exec('set role authenticated');
  await q("select set_config('request.jwt.claim.sub',$1,false)",[runner]);
  assert.deepEqual((await q('select id from public.events order by id')).rows.map(r=>r.id),[ea]);
  assert.deepEqual((await q('select id from public.source_requests order by id')).rows.map(r=>r.id),[uid(701)]);
  pass('runner RLS hides other team and unjoined same-team events');
  await rejects('browser cannot read raw import payload', () => q('select raw_payload from public.source_requests'), ['42501']);
  await rejects('browser cannot write task state', () => q("update public.booth_tasks set execution_status='buying' where id=$1",[uid(801)]), ['42501']);
  await rejects('browser cannot elevate membership', () => q("update public.team_members set role='owner' where user_id=$1",[runner]), ['42501']);
  await db.exec('reset role');
  await q("update public.team_members set status='revoked' where team_id=$1 and user_id=$2",[A,runner]);
  await db.exec('set role authenticated');
  assert.equal((await q('select count(*)::int as n from public.events')).rows[0].n,0);
  pass('membership revocation removes reads without JWT role metadata');
  await db.exec('reset role');
  await q("update public.team_members set status='active' where team_id=$1 and user_id=$2",[A,runner]);

  const purchase = (id,quantity,price,result='purchased',reason=null,supersedes=null,event=ea,task=uid(801),request=uid(701),actor=runner) =>
    q('insert into public.purchase_records(id,team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by,exception_reason,supersedes_record_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [uid(id),A,event,task,request,quantity,price,result,actor,reason,supersedes]);
  for (const [name, quantity, price, selectedResult, expectedResult] of [
    ['partial result accepts an omitted reason', 1, 100, 'partial', 'partial'],
    ['over purchase accepts an omitted reason', 3, 100, 'purchased', 'purchased'],
    ['price above limit accepts an omitted reason', 2, 600, 'purchased', 'purchased'],
    ['quantity determines the result when a selected status differs', 1, 100, 'purchased', 'partial'],
    ['zero quantity normalizes to unavailable and retains the entered price', 0, 100, 'purchased', 'unavailable'],
    ['zero quantity preserves an explicitly selected cancellation', 0, 100, 'cancelled', 'cancelled'],
  ]) {
    await db.exec('begin');
    try {
      await purchase(901, quantity, price, selectedResult);
      const row = (await q('select quantity,unit_price_minor,result_status,exception_reason,amount_minor from public.purchase_records where id=$1', [uid(901)])).rows[0];
      assert.equal(row.quantity, quantity);
      assert.equal(Number(row.unit_price_minor), price);
      assert.equal(row.result_status, expectedResult);
      assert.equal(row.exception_reason, null);
      assert.equal(Number(row.amount_minor), quantity * price);
    } finally {
      await db.exec('rollback');
    }
    pass(name);
  }
  // LOCAL v0.1.5 optional-price checks. Each scenario rolls back before the
  // original known-price baseline checks continue below.
  const optionalDraft = () => q('insert into public.settlement_versions(id,team_id,event_id,version,based_on_revision) values ($1,$2,$3,1,0)',[uid(1099),A,ea]);
  const optionalLine = record => q('insert into public.settlement_lines(id,team_id,event_id,settlement_version_id,purchase_record_id,source_request_id,quantity,unit_price_minor) values ($1,$2,$3,$4,$5,$6,999,999)',[uid(1199),A,ea,uid(1099),uid(record),uid(701)]);
  const optionalFinalize = () => q("update public.settlement_versions set status='finalized',finalized_by=$1,finalized_at=now(),snapshot_hash=$2,total_minor=999 where id=$3",[alice,hash,uid(1099)]);
  await db.exec('begin');
  await purchase(901,2,null);
  const unpriced = (await q('select unit_price_minor,amount_minor from public.purchase_records where id=$1',[uid(901)])).rows[0];
  assert.equal(unpriced.unit_price_minor,null); assert.equal(unpriced.amount_minor,null);
  pass('positive purchase with an unknown price saves as null, never zero');
  await optionalDraft(); await optionalLine(901);
  const unknownLine = (await q('select quantity,unit_price_minor,amount_minor from public.settlement_lines where id=$1',[uid(1199)])).rows[0];
  assert.equal(unknownLine.quantity,2); assert.equal(unknownLine.unit_price_minor,null); assert.equal(unknownLine.amount_minor,null);
  assert.equal((await q('select total_minor from public.settlement_versions where id=$1',[uid(1099)])).rows[0].total_minor,null);
  pass('settlement draft preserves unknown record values despite supplied replacement values');
  await rejects('unknown positive amount cannot be finalized or silently summed as zero',optionalFinalize);

  await db.exec('begin');
  try {
    await purchase(901,2,null);
    await purchase(902,2,0,'purchased',null,uid(901));
    const prices = (await q('select unit_price_minor,amount_minor from public.purchase_records order by id')).rows;
    assert.equal(prices[0].unit_price_minor,null); assert.equal(prices[0].amount_minor,null);
    assert.equal(Number(prices[1].unit_price_minor),0); assert.equal(Number(prices[1].amount_minor),0);
    pass('unknown-to-free correction preserves null history and an explicit zero current price');
    await optionalDraft(); await optionalLine(902); await optionalFinalize();
    const finalized = (await q('select status,total_minor from public.settlement_versions where id=$1',[uid(1099)])).rows[0];
    assert.equal(finalized.status,'finalized'); assert.equal(Number(finalized.total_minor),0);
    pass('an explicitly free positive purchase can finalize with a recomputed zero total');
  } finally { await db.exec('rollback'); }

  await db.exec('begin');
  try {
    await purchase(901,0,null,'unavailable');
    const zero = (await q('select unit_price_minor,amount_minor from public.purchase_records where id=$1',[uid(901)])).rows[0];
    assert.equal(zero.unit_price_minor,null); assert.equal(Number(zero.amount_minor),0);
    await optionalDraft(); await optionalLine(901); await optionalFinalize();
    assert.equal(Number((await q('select total_minor from public.settlement_versions where id=$1',[uid(1099)])).rows[0].total_minor),0);
    pass('zero quantity may retain an unknown price and finalizes as an exact zero amount');
  } finally { await db.exec('rollback'); }

  await db.exec('begin');
  await purchase(901,2,100);
  await purchase(902,2,null,'purchased',null,uid(901));
  const unknownCorrection = (await q('select unit_price_minor,amount_minor from public.purchase_records where id=$1',[uid(902)])).rows[0];
  assert.equal(unknownCorrection.unit_price_minor,null); assert.equal(unknownCorrection.amount_minor,null);
  await optionalDraft(); await optionalLine(902);
  await rejects('known-to-unknown correction remains a valid purchase but prevents final freezing',optionalFinalize);

  await rejects('money total cannot exceed safe integer', () => purchase(901,2,9007199254740991,'purchased','exception'), ['23514','22003']);
  await purchase(901,2,100);
  assert.equal(Number((await q('select amount_minor from public.purchase_records where id=$1',[uid(901)])).rows[0].amount_minor),200);
  pass('JPY total generated from integer quantity and unit price');
  await rejects('second root result rejected', () => purchase(902,2,100), ['23505']);
  await rejects('purchase history cannot be overwritten', () => q('update public.purchase_records set quantity=1 where id=$1',[uid(901)]));
  await purchase(902,2,120,'purchased',null,uid(901));
  assert.equal((await q('select count(*)::int as n from public.purchase_records p where not exists(select 1 from public.purchase_records n where n.supersedes_record_id=p.id)')).rows[0].n,1);
  pass('correction appends history leaving one current result');
  await rejects('stale correction predecessor rejected', () => purchase(904,2,120,'purchased',null,uid(901)));
  await rejects('rootless multi-row correction cycle rejected', () => q(
    'insert into public.purchase_records(id,team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by,supersedes_record_id) values ($1,$3,$4,$5,$6,2,120,\'purchased\',$7,$2),($2,$3,$4,$5,$6,2,120,\'purchased\',$7,$1)',
    [uid(904),uid(905),A,ea,uid(801),uid(701),runner]), ['23503']);
  await rejects('cross-event purchase task rejected', () => purchase(903,2,100,'purchased',null,null,ea2,uid(801),uid(702),alice), ['23503']);

  const casSQL = 'update public.booth_tasks set version=version+1,execution_status=$4 where team_id=$1 and event_id=$2 and id=$3 and version=1 returning version';
  assert.equal((await q(casSQL,[A,ea,uid(801),'buying'])).rows.length,1);
  assert.equal((await q(casSQL,[A,ea,uid(801),'queuing'])).rows.length,0);
  pass('stale task version rejected (sequential CAS check)');

  const op = uid(1001), changesSQL = "insert into public.event_changes(team_id,event_id,op_id,command_type,changes) values ($1,$2,$3,'record_purchase','[{\"entity\":\"task\",\"id\":\"test\",\"action\":\"upsert\"}]') returning revision";
  const receiptSQL = "insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response) values ($1,$2,$3,$4,'record_purchase',$5,$6,$7,'{}')";
  await db.exec('begin');
  const revision = (await q(changesSQL,[A,ea,op])).rows[0].revision;
  await q(receiptSQL,[A,ea,op,runner,hash,'accepted',revision]);
  await db.exec('commit');
  assert.equal(Number(revision),1);
  pass('accepted receipt and changeset commit as a pair');
  await rejects('receipt requires matching changeset', () => q(receiptSQL,[A,ea,uid(1002),runner,hash,'accepted',2]), ['23503']);
  await rejects('accepted receipt requires revision', () => q(receiptSQL,[A,ea,uid(1002),runner,hash,'accepted',null]));
  await rejects('orphan change rolls back allocated revision', () => q(changesSQL,[A,ea,uid(1002)]), ['23503']);
  await rejects('rejected receipt cannot carry a changeset', async () => {
    await db.exec('begin');
    await q(changesSQL,[A,ea,uid(1002)]);
    await q(receiptSQL,[A,ea,uid(1002),runner,hash,'rejected',null]);
    await db.exec('commit');
  }, ['23503']);
  assert.equal(Number((await q('select last_revision from public.events where id=$1',[ea])).rows[0].last_revision),1);
  pass('failed operation does not advance event cursor');
  await rejects('operation ID cannot be reused', () => q(receiptSQL,[A,ea,op,runner,hash,'rejected',null]), ['23505']);

  await q('insert into public.settlement_versions(id,team_id,event_id,version,based_on_revision) values ($1,$2,$3,1,1)',[uid(1101),A,ea]);
  const lineSQL = 'insert into public.settlement_lines(id,team_id,event_id,settlement_version_id,purchase_record_id,source_request_id,quantity,unit_price_minor) values ($1,$2,$3,$4,$5,$6,999,999)';
  await q(lineSQL,[uid(1201),A,ea,uid(1101),uid(902),uid(701)]);
  const line = (await q('select quantity,unit_price_minor,amount_minor from public.settlement_lines where id=$1',[uid(1201)])).rows[0];
  assert.equal(line.quantity,2); assert.equal(Number(line.unit_price_minor),120); assert.equal(Number(line.amount_minor),240);
  pass('settlement line takes exact recorded purchase values');
  await q(requestSQL,[A,ea,hash,'A-01','Second book',1,uid(601)]);
  const secondRequest = (await q("select id from public.source_requests where item_name='Second book'")).rows[0].id;
  const finalize = () => q("update public.settlement_versions set status='finalized',finalized_by=$1,finalized_at=now(),snapshot_hash=$2,total_minor=999 where id=$3",[alice,hash,uid(1101)]);
  await rejects('finalization rejects a request with no current result', finalize);
  await q('insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,assigned_to) values ($1,$2,$3,$4,$5,$6)',[uid(803),A,ea,secondRequest,uid(601),runner]);
  await purchase(903,1,50,'purchased',null,null,ea,uid(803),secondRequest,runner);
  await rejects('finalization rejects an omitted current result', finalize);
  await q(lineSQL,[uid(1202),A,ea,uid(1101),uid(903),secondRequest]);
  await finalize();
  assert.equal(Number((await q('select total_minor from public.settlement_versions where id=$1',[uid(1101)])).rows[0].total_minor),290);
  pass('finalized total recomputed from frozen lines');
  await rejects('finalized settlement cannot be edited', () => q('update public.settlement_versions set total_minor=0 where id=$1',[uid(1101)]));
  await rejects('finalized line cannot be edited', () => q('update public.settlement_lines set quantity=7 where id=$1',[uid(1201)]));
  await rejects('finalized line cannot be deleted', () => q('delete from public.settlement_lines where id=$1',[uid(1201)]));
  await rejects('cannot add line after finalization', () => q(lineSQL,[uid(1202),A,ea,uid(1101),uid(901),uid(701)]));
  await rejects('purchase correction after finalization is rejected', () => purchase(904,2,130,'purchased',null,uid(902)));
  console.log('\n' + checks + ' schema checks passed. No cloud database was used.');
} finally { await db.close(); }
