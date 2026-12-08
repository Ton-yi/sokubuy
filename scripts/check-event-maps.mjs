import { beforeConflictMigration } from './historical-conflict-fixture.mjs';
/** Disposable PostgreSQL checks with local Supabase Auth and Storage metadata doubles. */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { generateBoothUnits, normalizeBoothPrefix } from '../src/domain/booths.ts';
import { checkMapGroupsUpgrade } from './check-map-groups-upgrade.mjs';
import { loadFieldTestBaseline } from './field-test-database.mjs';

async function checkTaskEntryCatalogBeforeAfter(db, migrationSql) {
  const withoutBegin = migrationSql.replace(/^(?:\s*--[^\n]*\n)*\s*begin\s*;\s*/i, '');
  assert.notEqual(withoutBegin, migrationSql, 'Expected leading begin; in catalog migration.');
  const migrationBody = withoutBegin.replace(/\s*commit\s*;\s*(?:--[^\n]*\s*)*$/i, '');
  assert.notEqual(migrationBody, withoutBegin, 'Expected trailing commit; in catalog migration.');
  assert.ok(!/^\s*(?:begin|commit)\s*;/im.test(migrationBody), 'Expected migration body without nested transaction statements.');
  await db.exec('begin');
  try {
    const ids = (await db.query(`
      select gen_random_uuid() owner_id, gen_random_uuid() team_id, gen_random_uuid() event_id,
             gen_random_uuid() other_event_id, gen_random_uuid() venue_id, gen_random_uuid() hall_id,
             gen_random_uuid() draft_id, gen_random_uuid() customer_id, gen_random_uuid() cd_id,
             gen_random_uuid() joined_id
    `)).rows[0];
    await db.exec(`
      do $parity$
      declare
        v_owner uuid := '${ids.owner_id}';
        v_team uuid := '${ids.team_id}';
        v_event uuid := '${ids.event_id}';
        v_other_event uuid := '${ids.other_event_id}';
        v_venue uuid := '${ids.venue_id}';
        v_hall uuid := '${ids.hall_id}';
        v_draft uuid := '${ids.draft_id}';
        v_customer uuid := '${ids.customer_id}';
        v_cd uuid := '${ids.cd_id}';
        v_joined uuid := '${ids.joined_id}';
        v_day1 date := date '2099-09-20';
        v_day2 date := date '2099-09-21';
        v_map1 uuid;
        v_map2 uuid;
        v_other_map uuid;
        v_a01 uuid;
        v_a02a uuid;
        v_a02b uuid;
        v_a03 uuid;
        v_req uuid;
        v_hash constant text := repeat('c', 64);
        v_file constant jsonb := '{
          "format":"stallrun.map-template.v1","name":"Parity",
          "numbering":{"format":"compact","numberWidth":2},
          "cells":[
            {"id":"c1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
            {"id":"c2","prefix":"A","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}},
            {"id":"c3","prefix":"A","number":3,"split":"single","geometry":{"x":0.5,"y":0.1,"width":0.1,"height":0.1}}
          ]}';
        v_loc jsonb := jsonb_build_object('venueId', v_venue, 'venueName', 'V', 'hallId', v_hall, 'hallName', 'H');
      begin
        insert into auth.users(id, is_anonymous) values (v_owner, false);
        insert into public.teams(id, name, created_by) values (v_team, 'Parity Team', v_owner);
        insert into public.team_members(team_id, user_id, role, membership_kind, display_name) values (v_team, v_owner, 'owner', 'member', 'Owner');
        insert into public.events(id, team_id, name) values (v_event, v_team, 'Parity Event'), (v_other_event, v_team, 'Other');
        insert into public.venues(id, team_id, name) values (v_venue, v_team, 'V');
        insert into public.halls(id, team_id, venue_id, name) values (v_hall, v_team, v_venue, 'H');
        insert into private.demand_customers(id, team_id, source_system, customer_ref, display_name) values (v_customer, v_team, 'parity', 'c1', 'Buyer');
        set local role authenticated;
        perform set_config('request.jwt.claim.sub', v_owner::text, true);
        perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'is_anonymous', false)::text, true);
        perform public.set_event_days(v_team, v_event, array[v_day1, v_day2], 0);
        perform public.set_event_days(v_team, v_other_event, array[v_day1], 0);
        perform public.save_map_draft(v_team, null, v_draft, 0, v_file, v_loc, null, gen_random_uuid());
        v_map1 := (public.apply_activity_map_copy_for_day(v_team, v_event, v_hall, v_draft, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;
        v_map2 := (public.apply_activity_map_copy_for_day(v_team, v_event, v_hall, v_draft, 1, 0, gen_random_uuid(), v_day2)->>'published_map_id')::uuid;
        v_other_map := (public.apply_activity_map_copy_for_day(v_team, v_other_event, v_hall, v_draft, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;
        reset role;
        select id into strict v_a01 from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A01';
        select id into strict v_a02a from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A02a';
        select id into strict v_a02b from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A02b';
        select id into strict v_a03 from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A03';
        insert into private.booth_task_notes(team_id, event_id, event_booth_id, note, image_paths, version) values
          (v_team, v_event, v_a01, 'n1', jsonb_build_array('p/z.png', 'https://ex.test/shared.png', 'https://ex.test/drop.png'), 1),
          (v_team, v_event, v_a02a, 'n2a', jsonb_build_array('p/a2.png', 'https://ex.test/single-drop.png'), 1);
        insert into private.demand_booth_details(team_id, event_id, event_booth_id, images, booth_url) values
          (v_team, v_event, v_a01, '[{"url":"https://ex.test/shared.png","alt":"lose"},{"url":"https://ex.test/s2.png","alt":"keep"},{"alt":"noref"}]'::jsonb, 'https://a01.example');
        insert into private.activity_booth_circles(team_id, event_id, event_booth_id, joined_booth_id, booth_name) values
          (v_team, v_event, v_a01, null, 'Circle A01');
        insert into private.task_joined_booths(team_id, event_id, id, event_map_id, booth_a_id, booth_b_id, note, image_paths, version) values
          (v_team, v_event, v_joined, v_map1, v_a02a, v_a02b, 'jn', jsonb_build_array('p/jz.png', 'https://ex.test/single-drop.png', 'https://ex.test/joined-drop.png'), 1);
        insert into private.demand_joined_booth_details(team_id, event_id, joined_booth_id, event_booth_id, images, booth_url) values
          (v_team, v_event, v_joined, v_a02a, '[{"url":"https://ex.test/js2.png","alt":"j"}]'::jsonb, 'https://j.example');
        insert into private.activity_booth_circles(team_id, event_id, event_booth_id, joined_booth_id, booth_name) values
          (v_team, v_event, v_a02a, v_joined, 'Joined Circle');
        insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
        values (v_team, v_event, v_a01, v_hash, 'A01', 'I1', 1, '[{"url":"https://ex.test/s3a.png","alt":"t1"},{"url":"https://ex.test/s2.png","alt":"lose"}]'::jsonb)
        returning id into strict v_req;
        insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id)
        values ('00000001-0000-4000-8000-000000000001', v_team, v_event, v_req, v_a01);
        insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
        values (v_team, v_event, v_a01, v_hash, 'A01', 'I2', 1, '[{"url":"https://ex.test/s3b.png","alt":"kept"}]'::jsonb)
        returning id into strict v_req;
        insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id, field_request_images, field_location_code)
        values ('00000002-0000-4000-8000-000000000002', v_team, v_event, v_req, v_a01, '["https://ex.test/s3a.png","https://ex.test/s3b.png","p/t2.png"]'::jsonb, 'A03');
        insert into private.customer_demands(team_id, event_id, id, event_booth_id, customer_id, priority)
        values (v_team, v_event, v_cd, v_a01, v_customer, 'normal');
        insert into public.source_requests(team_id, event_id, event_booth_id, customer_demand_id, customer_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
        values (v_team, v_event, v_a01, v_cd, v_customer, v_hash, 'A01', 'CD', 1, '[{"url":"https://ex.test/hidden.png","alt":"no"}]'::jsonb)
        returning id into strict v_req;
        insert into public.booth_tasks(team_id, event_id, source_request_id, event_booth_id) values (v_team, v_event, v_req, v_a01);
        insert into public.source_requests(team_id, event_id, event_booth_id, joined_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
        values (v_team, v_event, v_a02a, v_joined, v_hash, 'A02ab', 'JI1', 1, '[{"url":"https://ex.test/js3.png","alt":"j3"}]'::jsonb)
        returning id into strict v_req;
        insert into public.booth_tasks(team_id, event_id, source_request_id, event_booth_id) values (v_team, v_event, v_req, v_a02a);
        insert into private.activity_booth_catalog_exclusions(team_id, event_id, event_booth_id, joined_booth_id, image_refs) values
          (v_team, v_event, v_a01, null, '["https://ex.test/drop.png"]'::jsonb),
          (v_team, v_event, v_a02a, null, '["https://ex.test/single-drop.png"]'::jsonb),
          (v_team, v_event, v_a02a, v_joined, '["https://ex.test/joined-drop.png"]'::jsonb);
      end $parity$;
    `);
    await db.exec(`
      set local role authenticated;
      select set_config('request.jwt.claim.sub', '${ids.owner_id}', true);
      select set_config('request.jwt.claims', '{"sub":"${ids.owner_id}","is_anonymous":false}', true);
    `);
    const before = (await db.query('select public.task_entry_catalog($1, $2)::text as payload', [ids.team_id, ids.event_id])).rows[0].payload;
    await db.exec('reset role');
    await db.exec(migrationBody);
    await db.exec(`
      set local role authenticated;
      select set_config('request.jwt.claim.sub', '${ids.owner_id}', true);
      select set_config('request.jwt.claims', '{"sub":"${ids.owner_id}","is_anonymous":false}', true);
    `);
    const after = (await db.query('select public.task_entry_catalog($1, $2)::text as payload', [ids.team_id, ids.event_id])).rows[0].payload;
    assert.equal(after, before, 'task_entry_catalog output must match byte-for-byte before and after optimization.');
  } finally {
    await db.exec('rollback');
  }
}

async function checkIncrementParity(splits) {
  const upgraded = new PGlite({ extensions: { pgcrypto } });
  try {
    await loadFieldTestBaseline(upgraded);
    const migrations = new URL('../supabase/migrations/', import.meta.url);
    const prevStageMigration = '20261208060000_optimize_large_event_booth_reads.sql';
    const stageMigration = '20261208124125_optimize_task_entry_catalog_images.sql';
    const [catalogMigBytes, catalogVerifyBytes, largeVerifyBytes] = await Promise.all([
      readFile(new URL(stageMigration, migrations)),
      readFile(new URL('../database/verify-task-entry-catalog-images.sql', import.meta.url)),
      readFile(new URL('../database/verify-large-map-booth-reads.sql', import.meta.url)),
    ]);
    for (const bytes of [catalogMigBytes, catalogVerifyBytes, largeVerifyBytes]) {
      assert.ok(!bytes.includes(13), 'Task catalog optimization SQL requires LF line endings.');
      assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), 'Task catalog optimization SQL must omit the BOM.');
    }
    // Optional prices are in the fresh schema. The push scheduler requires hosted pg_cron and pg_net.
    const skip = new Set(['20261110133632_optional_purchase_prices.sql', '20261111022807_stallrun_schedule_field_notifications.sql']);
    for (const name of (await readdir(migrations)).sort()) {
      if (name <= prevStageMigration && name.endsWith('.sql') && !skip.has(name)) {
        await upgraded.exec(await readFile(new URL(name, migrations), 'utf8'));
      }
    }
    const catalogMigSql = catalogMigBytes.toString('utf8');
    await checkTaskEntryCatalogBeforeAfter(upgraded, catalogMigSql);
    await upgraded.exec(catalogMigSql);
    await upgraded.exec(catalogVerifyBytes.toString('utf8'));
    await upgraded.exec(largeVerifyBytes.toString('utf8'));
    const prefixes = ['Ａ', 'か\u3099', 'ｶﾞ', ...'広廣广沢澤泽竜龍龙芸藝艺邨神神々〆ヶ𠀀',
      '가', '나', 'ㄱ', 'ㅏ', '가', '각', 'ﾡ', '神가Ａｶﾞ', '\uFEFF𠀀　가'];
    for (const format of ['compact', 'hyphenated']) {
      const rules = { format, numberWidth: 2, splitNumbering: 'increment' };
      for (const prefix of prefixes) {
        const cells = splits.map((split, i) => ({
          id: 'cell-' + i, prefix, number: i === 7 ? Number.MAX_SAFE_INTEGER - 1 : i * 2,
          split: 'double', ...split,
          geometry: { x: (i % 4) * 0.25, y: Math.floor(i / 4) * 0.5, width: 0.2, height: 0.3 },
        }));
        const { rows } = await upgraded.query('select private.derive_event_map_units($1,$2) as units',
          [JSON.stringify(cells), JSON.stringify(rules)]);
        assert.deepEqual(rows[0].units, generateBoothUnits(cells, rules), format + ' ' + prefix);
      }
    }
    const largeCells = Array.from({ length: 3000 }, (_, i) => {
      const col = i % 60;
      const row = Math.floor(i / 60);
      return {
        id: 'large-' + i,
        prefix: ['A', 'あ', '東', '가'][row % 4],
        number: (Math.floor(row / 4) * 60 + col) * 2 + 1,
        split: 'double',
        splitDirection: row % 2 === 0 ? 'vertical' : 'horizontal',
        splitReversed: col % 2 === 1,
        geometry: {
          x: Number((col * 0.015 + 0.01).toFixed(6)),
          y: Number((row * 0.018 + 0.01).toFixed(6)),
          width: 0.015,
          height: 0.018,
        },
      };
    });
    const largeRules = { format: 'compact', numberWidth: 2, splitNumbering: 'increment' };
    const largeResult = await upgraded.query('select private.derive_event_map_units($1,$2) as units',
      [JSON.stringify(largeCells), JSON.stringify(largeRules)]);
    assert.deepEqual(largeResult.rows[0].units, generateBoothUnits(largeCells, largeRules), '3,000-cell JS/SQL derivation parity');
    // Exercise every mapped halfwidth jamo and both ends of every supplementary block.
    const samples = [];
    for (const [low, high] of [[0xffa1, 0xffbe], [0xffc2, 0xffc7], [0xffca, 0xffcf], [0xffd2, 0xffd7], [0xffda, 0xffdc]]) {
      for (let code = low; code <= high; code++) samples.push(String.fromCodePoint(code));
    }
    for (const code of [0x20000, 0x2a6df, 0x2a700, 0x2b73f, 0x2b740, 0x2b81f, 0x2b820, 0x2ceaf,
      0x2ceb0, 0x2ebef, 0x2ebf0, 0x2ee5f, 0x2f800, 0x2fa1f, 0x30000, 0x3134f, 0x31350, 0x323af]) {
      samples.push(String.fromCodePoint(code));
    }
    const { rows } = await upgraded.query(`select private.event_map_prefix(s) as normalized,
      private.valid_booth_prefix(private.event_map_prefix(s)) as valid
      from jsonb_array_elements_text($1) with ordinality as chars(s,n) order by n`, [JSON.stringify(samples)]);
    assert.deepEqual(rows, samples.map(s => ({ normalized: normalizeBoothPrefix(s), valid: true })));
    console.log('Increment split units, hit areas and Unicode prefixes match PostgreSQL in both map formats.');
  } finally {
    await upgraded.close();
  }
}

const db = new PGlite();
try {
  await db.exec(String.raw`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as
      $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
    grant usage on schema auth to authenticated,service_role;
    grant execute on function auth.uid(),auth.jwt() to authenticated,service_role;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text references storage.buckets,
      name text,owner_id text,metadata jsonb,archived_at timestamptz,is_delete_marker boolean,unique(bucket_id,name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to authenticated;
    grant select,insert,update,delete on storage.objects to authenticated;
  `);
  for (const file of ['schema.sql', 'bootstrap.sql', 'workspace.sql', 'members.sql', 'venues.sql', 'event-maps.sql', 'map-drafts.sql']) {
    await db.exec(await readFile(new URL('../database/' + file, import.meta.url), 'utf8'));
  }
  const groupMigrations = (await readdir(new URL('../supabase/migrations/', import.meta.url))).filter(file => file.endsWith('_map_groups.sql'));
  assert.equal(groupMigrations.length, 1);
  const groupMigration = await readFile(new URL('../supabase/migrations/' + groupMigrations[0], import.meta.url), 'utf8');
  await db.exec(groupMigration);
  const result = await db.exec(await readFile(new URL('../database/verify-event-maps.sql', import.meta.url), 'utf8'));
  console.log(result.at(-1).rows[0].verification);
  const drafts = await db.exec(beforeConflictMigration(await readFile(new URL('../database/verify-map-drafts.sql', import.meta.url), 'utf8')));
  console.log(drafts.at(-1).rows[0].verification);
  const groups = await db.exec(await readFile(new URL('../database/verify-map-groups.sql', import.meta.url), 'utf8'));
  console.log(groups.at(-1).rows[0].verification);

  const splits = ['vertical', 'horizontal', 'diagonal', 'anti-diagonal']
    .flatMap(splitDirection => [false, true].map(splitReversed => ({ splitDirection, splitReversed })));
  const cells = splits.map((split, index) => ({
    id: 'cell-' + index,
    prefix: ['Ａ', 'ア', 'ｶﾞ', 'ぁ'][index % 4],
    number: index === 7 ? Number.MAX_SAFE_INTEGER : index,
    split: 'double',
    ...split,
    geometry: { x: index % 4 * 0.25 + 0.02, y: Math.floor(index / 4) * 0.5 + 0.03, width: 0.13, height: 0.21 },
  }));
  const numbering = { format: 'hyphenated', numberWidth: 3 };
  const { rows } = await db.query('select private.derive_event_map_units($1::jsonb,$2::jsonb) as units',
    [JSON.stringify(cells), JSON.stringify(numbering)]);
  assert.deepEqual(rows[0].units, generateBoothUnits(cells, numbering));
  console.log('All eight server split permutations match the editor numbering and hit areas exactly.');
  await checkMapGroupsUpgrade(db, groupMigration);
  await checkIncrementParity(splits);
} catch (error) {
  console.error(error.message, error.code ?? '', error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  await db.close();
}
