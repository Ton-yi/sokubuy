import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { after, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
// @ts-expect-error -- untyped ESM PGlite test helper
import { loadFieldTestBaseline } from '../scripts/field-test-database.mjs';

const db = new PGlite({ extensions: { pgcrypto } });
after(() => db.close());
const migrations = new URL('../supabase/migrations/', import.meta.url);
const target = '20261212100000_v050_sql_perf_and_transacted_task_delete.sql';
const verify = new URL('../database/verify-v050-sql-perf-and-transacted-delete.sql', import.meta.url);
const historical = new Set([
  '20261110133632_optional_purchase_prices.sql',
  '20261111022807_stallrun_schedule_field_notifications.sql',
]);

function checkEncoding(bytes: Buffer, name: string) {
  assert.ok(!bytes.includes(13), `${name} must use LF`);
  assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${name} must omit the UTF-8 BOM`);
}

async function execute(sql: string, stage: string) {
  try {
    return await db.exec(sql);
  } catch (e) {
    // PGlite attaches the entire SQL file to errors. Keep the PostgreSQL diagnostic.
    const error = e as Error & { code?: string, detail?: string, where?: string };
    throw new Error([stage, error.code, error.message, error.detail, error.where].filter(Boolean).join('\n'));
  }
}

async function seedUpgrade() {
  await execute(`
    create temporary table upgrade_map(map_id uuid primary key);
    do $$
    declare
      actor uuid := gen_random_uuid(); team uuid := gen_random_uuid(); event uuid := gen_random_uuid();
      venue uuid := gen_random_uuid(); hall uuid := gen_random_uuid(); draft uuid := gen_random_uuid(); m uuid;
    begin
      insert into auth.users(id) values(actor);
      insert into public.teams(id,name,created_by) values(team,'Upgrade',actor);
      insert into public.team_members(team_id,user_id,role,display_name) values(team,actor,'owner','Owner');
      insert into public.events(id,team_id,name) values(event,team,'Before migration');
      insert into public.venues(id,team_id,name) values(venue,team,'V');
      insert into public.halls(id,team_id,venue_id,name) values(hall,team,venue,'H');
      set local role authenticated;
      perform set_config('request.jwt.claim.sub',actor::text,true);
      perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'is_anonymous',false)::text,true);
      perform public.set_event_days(team,event,array[date '2099-01-01'],0);
      perform public.save_map_draft(team,null,draft,0,'{"format":"stallrun.map-template.v1","name":"Before",
        "numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"one","prefix":"A","number":1,
        "split":"double","splitDirection":"vertical","geometry":{"x":0,"y":0,"width":0.2,"height":0.2}}]}',
        jsonb_build_object('venueId',venue,'venueName','V','hallId',hall,'hallName','H'),null,gen_random_uuid());
      m := (public.apply_activity_map_copy_for_day(team,event,hall,draft,1,0,gen_random_uuid(),'2099-01-01')->>'published_map_id')::uuid;
      reset role;
      insert into upgrade_map values(m);
    end $$;
  `, 'publish pre-upgrade map');
  // The old copy has already passed its deferred completeness check. Simulate
  // an extra historical row, as in check-large-map-performance-db.mjs.
  await execute(`
    begin;
    alter table public.event_booths disable trigger event_booth_snapshot;
    insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry,is_current_unit)
      select team_id,event_id,event_map_id,cell_key,unit_suffix,'A-99',geometry,false
      from public.event_booths join upgrade_map on map_id=event_map_id limit 1;
    alter table public.event_booths enable trigger event_booth_snapshot;
    commit;
  `, 'seed historical booth');
}

test('apply sorted migrations and verify the populated map upgrade when present', async () => {
  await loadFieldTestBaseline(db);
  for (const file of (await readdir(migrations)).sort()) {
    if (!file.endsWith('.sql') || historical.has(file)) continue;
    const bytes = await readFile(new URL(file, migrations));
    if (file === target) {
      checkEncoding(bytes, file);
      await seedUpgrade();
    }
    await execute(bytes.toString('utf8'), file);
    if (file === target) {
      const { rows } = await db.query<{ code: string; current: boolean; position: number | null }>(`
        select normalized_booth_code as code, is_current_unit as current, unit_order as position
        from public.event_booths join upgrade_map on map_id=event_map_id order by normalized_booth_code
      `);
      assert.deepEqual(rows.map(r => [r.code, r.current]), [['A-01a', true], ['A-01b', true], ['A-99', false]]);
      assert.ok(Number.isInteger(rows[0].position) && Number.isInteger(rows[1].position));
      assert.ok(Number(rows[0].position) < Number(rows[1].position));
      await assert.rejects(db.exec('update public.event_booths set unit_order=999 where event_map_id in (select map_id from upgrade_map)'),
        { code: '55000' });
    }
  }
});

test('verify the five large-map RPCs, transacted deletion ledger and PT409 invariant', async () => {
  const bytes = await readFile(verify);
  checkEncoding(bytes, verify.pathname);
  const conflicts = await db.query(String.raw`
    select p.oid::regprocedure::text as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and p.prokind='f'
      and p.prosrc ~* '(?:\merrcode\s*(?::=|=)\s*''|\mraise\s+(?:exception\s+)?(?:sqlstate\s+'')?)(?:40001|40P01|serialization_failure|deadlock_detected)\M'
  `);
  assert.deepEqual(conflicts.rows, [], 'Business conflicts must use PT409');
  const results = await execute(bytes.toString('utf8'), 'verify-v050-sql-perf-and-transacted-delete.sql');
  assert.deepEqual(results.flatMap(r => r.rows).filter(row => 'verification' in row),
    [{ verification: 'Large-map RPCs and transacted deletion ledger verified' }]);
});
