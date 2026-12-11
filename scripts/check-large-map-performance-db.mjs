import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { loadFieldTestBaseline } from './field-test-database.mjs';

const db = new PGlite({ extensions: { pgcrypto } });
const migrations = new URL('../supabase/migrations/', import.meta.url);
const skipped = new Set(['20261110133632_optional_purchase_prices.sql', '20261111022807_stallrun_schedule_field_notifications.sql']);
const targetMigration = '20261211160000_large_map_metadata_and_fast_field_load.sql';
let stage = 'baseline';

try {
  await loadFieldTestBaseline(db);
  const files = (await readdir(migrations)).sort();
  assert.ok(files.includes(targetMigration), `Missing migration ${targetMigration}`);
  for (const file of files) {
    if (!file.endsWith('.sql') || skipped.has(file)) continue;
    if (file === targetMigration) {
      // Seed pre-existing draft revisions (including a grouped template) BEFORE applying the new migration
      // to verify the backfill safely works around `map_draft_versions_immutable` and omits `groups`.
      stage = 'seed pre-existing draft revisions for populated upgrade check';
      await db.exec(`
        do $$
        declare
          v_owner uuid := '10000000-0000-4000-8000-000000000001';
          v_team uuid := '10000000-0000-4000-8000-000000000002';
          v_venue uuid := '10000000-0000-4000-8000-000000000003';
          v_hall uuid := '10000000-0000-4000-8000-000000000004';
          v_draft uuid := '10000000-0000-4000-8000-000000000005';
          v_file_v1 jsonb := '{
            "format":"stallrun.map-template.v1","name":"Grouped Pre-Upgrade",
            "numbering":{"format":"hyphenated","numberWidth":2},
            "groups":[{"id":"g1","name":"Row A","cellIds":["c1","c2"]}],
            "cells":[
              {"id":"c1","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
              {"id":"c2","prefix":"A","number":2,"split":"single","geometry":{"x":0.25,"y":0.1,"width":0.1,"height":0.1}}
            ]
          }';
          v_file_v2 jsonb := '{
            "format":"stallrun.map-template.v1","name":"Grouped Pre-Upgrade v2",
            "numbering":{"format":"hyphenated","numberWidth":2},
            "groups":[{"id":"g1","name":"Row A","cellIds":["c1","c2","c3"]}],
            "cells":[
              {"id":"c1","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
              {"id":"c2","prefix":"A","number":2,"split":"single","geometry":{"x":0.25,"y":0.1,"width":0.1,"height":0.1}},
              {"id":"c3","prefix":"A","number":3,"split":"single","geometry":{"x":0.4,"y":0.1,"width":0.1,"height":0.1}}
            ]
          }';
          v_loc jsonb := jsonb_build_object('venueId', v_venue, 'venueName', 'V', 'hallId', v_hall, 'hallName', 'H');
        begin
          insert into auth.users(id, is_anonymous) values (v_owner, false);
          insert into public.teams(id, name, created_by) values (v_team, 'Upgrade Team', v_owner);
          insert into public.team_members(team_id, user_id, role, membership_kind, display_name) values (v_team, v_owner, 'owner', 'member', 'Owner');
          insert into public.venues(id, team_id, name) values (v_venue, v_team, 'V');
          insert into public.halls(id, team_id, venue_id, name) values (v_hall, v_team, v_venue, 'H');
          set local role authenticated;
          perform set_config('request.jwt.claim.sub', v_owner::text, true);
          perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'is_anonymous', false)::text, true);
          perform public.save_map_draft(v_team, null, v_draft, 0, v_file_v1, v_loc, null, gen_random_uuid());
          perform public.save_map_draft(v_team, null, v_draft, 1, v_file_v2, v_loc, null, gen_random_uuid());
          reset role;
        end;
        $$;
      `);
    }
    stage = file;
    const raw = await readFile(new URL(file, migrations));
    if (file === targetMigration) {
      assert.ok(!raw.includes(13), `${targetMigration} requires LF line endings.`);
      assert.ok(!raw.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${targetMigration} must omit UTF-8 BOM.`);
    }
    await db.exec(raw.toString('utf8'));
  }

  stage = 'verify populated-DB backfill and restored immutability trigger';
  const backfilled = await db.query(`
    select revision, cell_count, booth_count, (file_summary ? 'groups') as has_groups, jsonb_array_length(file_summary->'cells') as summary_cells
    from private.map_draft_versions
    where draft_id = '10000000-0000-4000-8000-000000000005'
    order by revision
  `);
  assert.deepEqual(backfilled.rows, [
    { revision: 1, cell_count: 2, booth_count: 3, has_groups: false, summary_cells: 0 },
    { revision: 2, cell_count: 3, booth_count: 4, has_groups: false, summary_cells: 0 },
  ]);
  await assert.rejects(
    db.query(`update private.map_draft_versions set cell_count = 99 where draft_id = '10000000-0000-4000-8000-000000000005'`),
    /append-only|immutable/i,
    'Immutability trigger must be re-enabled after migration backfill.',
  );

  stage = 'verify-large-map-metadata-and-fast-field-load.sql';
  const verifyBytes = await readFile(new URL('../database/verify-large-map-metadata-and-fast-field-load.sql', import.meta.url));
  assert.ok(!verifyBytes.includes(13), 'verify SQL requires LF line endings.');
  assert.ok(!verifyBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'verify SQL must omit UTF-8 BOM.');
  const results = await db.exec(verifyBytes.toString('utf8'));
  assert.ok(results.some(({ rows }) => rows.some(row => row.verification)), 'Expected verification summary row.');

  stage = 'check PT409 invariant';
  const badConflicts = await db.query(`
    select p.oid::regprocedure::text as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f'
      and p.prosrc ~* '(?:\\merrcode\\s*(?::=|=)\\s*''|\\mraise\\s+(?:exception\\s+)?(?:sqlstate\\s+'')?)(?:40001|40P01|serialization_failure|deadlock_detected)\\M'
  `);
  assert.deepEqual(badConflicts.rows, [], 'Found non-PT409 business conflict raise.');

  console.log('Large map metadata summaries, populated-DB upgrade backfill, single-RPC fast field load, single-day RLS, and on-demand chat booth search verified.');
} catch (error) {
  console.error(stage, error.code ?? '', error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  await db.close();
}
