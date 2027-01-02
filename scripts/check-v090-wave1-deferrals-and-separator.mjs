import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const verifySqlUrl = new URL('../database/verify-v090-wave1-deferrals-and-separator.sql', import.meta.url);

let stage = 'v0.9.0 migration discovery & encoding check';
let db;

try {
  const migrationFiles = (await readdir(migrationsDir))
    .filter(name => /^20270102\d+_v090_.*\.sql$/i.test(name))
    .sort();
  assert.ok(
    migrationFiles.length >= 1,
    'Expected at least one v0.9.0 Wave 1 incremental migration (20270102*_v090_*.sql).',
  );

  for (const file of migrationFiles) {
    const bytes = await readFile(new URL(file, migrationsDir));
    assert.ok(!bytes.includes(13), `${file} requires LF line endings.`);
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${file} must omit UTF-8 BOM.`);
  }

  stage = 'open full migrated PGlite database';
  db = await openFullMigratedDatabase();

  stage = 'verify database/verify-v090-wave1-deferrals-and-separator.sql';
  const verifyBytes = await readFile(verifySqlUrl);
  assert.ok(!verifyBytes.includes(13), 'verify-v090-wave1-deferrals-and-separator.sql requires LF line endings.');
  assert.ok(
    !verifyBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
    'verify-v090-wave1-deferrals-and-separator.sql must omit UTF-8 BOM.',
  );
  const verifySql = verifyBytes.toString('utf8');
  assert.match(verifySql, /^\s*begin\s*;/im, 'verify SQL must start with begin;');
  assert.match(verifySql, /\brollback\s*;\s*$/im, 'verify SQL must end with rollback;');
  await db.exec(verifySql);

  stage = 'v0.9.0 Wave 1 acceptance harness (PGlite real DB)';
  await db.exec('begin; set local plpgsql.check_asserts = on;');

  try {
    // 1. Schema & index invariants
    stage = 'check schema columns and partial unique index';
    const schemaCheck = await db.query(`
      select
        exists (
          select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'events' and column_name = 'deferral_mode'
        ) as has_deferral_mode,
        exists (
          select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'events' and column_name = 'deferral_lists'
        ) as has_deferral_lists,
        exists (
          select 1 from pg_indexes
          where schemaname = 'public'
            and tablename = 'field_booth_deferrals'
            and indexname = 'field_booth_deferrals_one_active_per_booth'
        ) as has_single_active_index
    `);
    assert.equal(schemaCheck.rows[0].has_deferral_mode, true, 'public.events.deferral_mode must exist');
    assert.equal(schemaCheck.rows[0].has_deferral_lists, true, 'public.events.deferral_lists must exist');
    assert.equal(
      schemaCheck.rows[0].has_single_active_index,
      true,
      'Partial unique index field_booth_deferrals_one_active_per_booth must be preserved',
    );

    // 2. Fixture setup (team, owner, lead, runner_a, runner_b, outsider, event, map, booths, tasks)
    stage = 'setup v0.9.0 PGlite fixture';
    await db.exec(`
      create temporary table v090_fx (
        team uuid default gen_random_uuid(),
        ev uuid default gen_random_uuid(),
        owner_id uuid default gen_random_uuid(),
        lead_id uuid default gen_random_uuid(),
        runner_a uuid default gen_random_uuid(),
        runner_b uuid default gen_random_uuid(),
        outsider uuid default gen_random_uuid(),
        venue uuid default gen_random_uuid(),
        hall uuid default gen_random_uuid(),
        day date default '2099-08-15',
        map_id uuid,
        booth_a uuid,
        task_a uuid,
        booth_b uuid,
        task_b uuid,
        booth_c uuid,
        task_c uuid
      ) on commit drop;
      insert into v090_fx default values;
      grant select on v090_fx to authenticated;

      create or replace function pg_temp.login(who uuid) returns void language plpgsql as $$
      begin
        perform set_config('request.jwt.claim.sub', who::text, true);
        perform set_config('request.jwt.claims', jsonb_build_object('sub', who, 'role', 'authenticated', 'is_anonymous', false)::text, true);
      end $$;

      do $setup$
      declare
        f v090_fx;
        draft uuid := gen_random_uuid();
        map_file jsonb;
      begin
        select * into strict f from v090_fx;
        insert into auth.users(id) values (f.owner_id), (f.lead_id), (f.runner_a), (f.runner_b), (f.outsider);
        insert into public.teams(id, name, created_by) values (f.team, 'v090 Wave1 Team', f.owner_id);
        insert into public.team_members(team_id, user_id, role, display_name) values
          (f.team, f.owner_id, 'owner', 'Owner'),
          (f.team, f.lead_id, 'member', 'Lead'),
          (f.team, f.runner_a, 'member', 'Runner A'),
          (f.team, f.runner_b, 'member', 'Runner B');
        insert into public.events(team_id, id, name, membership_mode) values (f.team, f.ev, 'v090 Wave1 Event', 'selected');
        insert into public.event_members(team_id, event_id, user_id, role) values
          (f.team, f.ev, f.owner_id, 'owner'),
          (f.team, f.ev, f.lead_id, 'lead'),
          (f.team, f.ev, f.runner_a, 'runner'),
          (f.team, f.ev, f.runner_b, 'runner');
        insert into public.venues(team_id, id, name) values (f.team, f.venue, 'Venue');
        insert into public.halls(team_id, id, venue_id, name) values (f.team, f.hall, f.venue, 'Hall');

        set local role authenticated;
        perform pg_temp.login(f.owner_id);
        perform public.set_event_days(f.team, f.ev, array[f.day], 0);
        select jsonb_build_object(
          'format', 'stallrun.map-template.v1',
          'name', 'v090 Map',
          'numbering', jsonb_build_object('format', 'compact', 'numberWidth', 2),
          'cells', jsonb_agg(jsonb_build_object(
            'id', 'cell-' || i,
            'prefix', 'A',
            'number', i + 1,
            'split', 'double',
            'splitDirection', 'vertical',
            'geometry', jsonb_build_object('x', i * 0.12, 'y', 0.1, 'width', 0.1, 'height', 0.1)
          ) order by i)
        ) into map_file from generate_series(0, 3) i;
        perform public.save_map_draft(f.team, null, draft, 0, map_file, jsonb_build_object(
          'venueId', f.venue, 'venueName', 'Venue', 'hallId', f.hall, 'hallName', 'Hall'
        ), null, gen_random_uuid());
        f.map_id := (public.apply_activity_map_copy_for_day(f.team, f.ev, f.hall, draft, 1, 0, gen_random_uuid(), f.day)->>'published_map_id')::uuid;
        reset role;

        select id into strict f.booth_a from public.event_booths where event_map_id = f.map_id and cell_key = 'cell-0' and unit_suffix = 'a';
        select id into strict f.booth_b from public.event_booths where event_map_id = f.map_id and cell_key = 'cell-1' and unit_suffix = 'a';
        select id into strict f.booth_c from public.event_booths where event_map_id = f.map_id and cell_key = 'cell-2' and unit_suffix = 'a';

        set local role authenticated;
        perform pg_temp.login(f.owner_id);
        f.task_a := (public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
          'type', 'add', 'boothId', f.booth_a, 'itemName', '新刊A', 'customerName', '客户甲', 'quantity', 1, 'unitPriceMinor', 500, 'note', ''
        ))->>'taskId')::uuid;
        f.task_b := (public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
          'type', 'add', 'boothId', f.booth_b, 'itemName', '新刊B', 'customerName', '客户乙', 'quantity', 1, 'unitPriceMinor', 600, 'note', ''
        ))->>'taskId')::uuid;
        f.task_c := (public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
          'type', 'add', 'boothId', f.booth_c, 'itemName', '新刊C', 'customerName', '客户丙', 'quantity', 1, 'unitPriceMinor', 700, 'note', ''
        ))->>'taskId')::uuid;
        reset role;

        update v090_fx set
          map_id = f.map_id,
          booth_a = f.booth_a, task_a = f.task_a,
          booth_b = f.booth_b, task_b = f.task_b,
          booth_c = f.booth_c, task_c = f.task_c;
      end $setup$;

      create or replace function pg_temp.save_deferral(
        f v090_fx,
        p_booth uuid,
        p_task uuid,
        p_extra jsonb default '{}'::jsonb,
        p_op_id uuid default gen_random_uuid()
      ) returns jsonb language sql as $$
        select public.write_field_booth_deferral(
          f.team,
          f.ev,
          p_op_id,
          jsonb_build_object(
            'kind', 'save',
            'boothId', p_booth,
            'taskId', p_task,
            'eventDay', f.day,
            'dueAt', (f.day + time '11:00') at time zone 'Asia/Tokyo',
            'leadMinutes', 5,
            'messageTemplate', '{booth}',
            'audience', jsonb_build_object('kind', 'self')
          ) || p_extra
        )
      $$;
    `);

    // 3. Mode switching (single / dual / multi), permissions, read paths, watermarks
    stage = 'check single/dual/multi mode switching, permissions, read paths, watermarks';
    await db.exec(`
      do $modes$
      declare
        f v090_fx;
        r jsonb;
        wm1 jsonb;
        wm2 jsonb;
        wm3 jsonb;
        wm4 jsonb;
      begin
        select * into strict f from v090_fx;

        -- Default state (Wave 2: single general list)
        assert (select deferral_mode = 'single' and not dual_deferral_enabled from public.events where id = f.ev);
        assert (
          select jsonb_array_length(deferral_lists) = 1
            and deferral_lists->0->>'id' = 'general'
          from public.events where id = f.ev
        ), 'Default deferral_lists must contain general';

        -- Non-manager and outsider rejected with 42501
        set local role authenticated;
        perform pg_temp.login(f.runner_a);
        begin
          perform public.update_event_preferences(f.team, f.ev, '{"deferralMode":"multi"}');
          raise exception 'Runner must not update event preferences';
        exception when sqlstate '42501' then null;
        end;

        perform pg_temp.login(f.outsider);
        begin
          perform public.update_event_preferences(f.team, f.ev, '{"deferralMode":"dual"}');
          raise exception 'Outsider must not update event preferences';
        exception when sqlstate '42501' then null;
        end;

        -- Lead (canManage=true) switches single -> dual -> multi -> single
        perform pg_temp.login(f.lead_id);
        wm1 := public.get_field_sync_watermarks(f.team, f.ev);

        r := public.update_event_preferences(f.team, f.ev, '{"deferralMode":"dual"}');
        assert r->>'deferralMode' = 'dual' and (r->>'dualDeferralEnabled')::boolean = true;

        r := public.update_event_preferences(f.team, f.ev, '{"deferralMode":"multi"}');
        assert r->>'deferralMode' = 'multi' and (r->>'dualDeferralEnabled')::boolean = true;
        wm2 := public.get_field_sync_watermarks(f.team, f.ev);
        assert wm2->>'field_data_watermark' <> wm1->>'field_data_watermark', 'field_data_watermark must reflect deferralMode change';
        assert wm2->>'deferrals_watermark' <> wm1->>'deferrals_watermark', 'deferrals_watermark must reflect deferralMode change';

        -- Verify all read paths return deferralMode and deferralLists
        assert public.field_snapshot(f.team, f.ev)->>'deferralMode' = 'multi';
        assert jsonb_array_length(public.field_snapshot(f.team, f.ev)->'deferralLists') = 2;
        assert public.get_field_booth_deferrals(f.team, f.ev)->>'deferralMode' = 'multi';
        assert jsonb_array_length(public.get_field_booth_deferrals(f.team, f.ev)->'deferralLists') = 2;
        assert exists (
          select 1 from jsonb_array_elements(public.list_my_access_spaces()->'events') ev
          where ev->>'id' = f.ev::text and ev->>'deferralMode' = 'multi' and jsonb_array_length(ev->'deferralLists') = 2
        ), 'list_my_access_spaces must expose deferralMode and deferralLists';
        perform pg_temp.login(f.owner_id);
        assert exists (
          select 1 from jsonb_array_elements(public.list_team_activity_directory(f.team)->'events') ev
          where ev->>'id' = f.ev::text and ev->>'deferralMode' = 'multi' and jsonb_array_length(ev->'deferralLists') = 2
        ), 'list_team_activity_directory must expose deferralMode and deferralLists';

        -- Contradictory deferralMode + dualDeferralEnabled rejected with 22023
        begin
          perform public.update_event_preferences(f.team, f.ev, '{"deferralMode":"single","dualDeferralEnabled":true}');
          raise exception 'Contradictory single + dualDeferralEnabled=true must fail';
        exception when sqlstate '22023' then null;
        end;
        begin
          perform public.update_event_preferences(f.team, f.ev, '{"deferralMode":"multi","dualDeferralEnabled":false}');
          raise exception 'Contradictory multi + dualDeferralEnabled=false must fail';
        exception when sqlstate '22023' then null;
        end;

        -- Bidirectional legacy sync
        r := public.update_event_preferences(f.team, f.ev, '{"dualDeferralEnabled":false}');
        assert r->>'deferralMode' = 'single' and (r->>'dualDeferralEnabled')::boolean = false;
        r := public.update_event_preferences(f.team, f.ev, '{"dualDeferralEnabled":true}');
        assert r->>'deferralMode' = 'dual' and (r->>'dualDeferralEnabled')::boolean = true;

        -- Watermark reflects mapBoothHyphenated and deferralLists changes
        wm3 := public.get_field_sync_watermarks(f.team, f.ev);
        perform public.update_event_preferences(f.team, f.ev, '{"mapBoothHyphenated":true}');
        wm4 := public.get_field_sync_watermarks(f.team, f.ev);
        assert wm4->>'field_data_watermark' <> wm3->>'field_data_watermark', 'field_data_watermark must reflect mapBoothHyphenated change';
        perform public.update_event_preferences(f.team, f.ev, '{"mapBoothHyphenated":false}');
        reset role;
      end $modes$;
    `);

    // 4. Built-in list protection, appearance customization, custom list validation
    stage = 'check multi-deferral list CRUD validation and built-in protection';
    await db.exec(`
      do $lists_crud$
      declare
        f v090_fx;
        r jsonb;
        too_many jsonb;
        wm_before jsonb;
        wm_after jsonb;
      begin
        select * into strict f from v090_fx;
        set local role authenticated;
        perform pg_temp.login(f.owner_id);
        perform public.update_event_preferences(f.team, f.ev, '{"deferralMode":"multi"}');

        -- Deleting general must be rejected with 22023 (Wave 2: signing is deletable)
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet')
            )
          ));
          raise exception 'Omitting general must fail';
        exception when sqlstate '22023' then null;
        end;

        -- Customizing built-in appearance (icon / <=10 char name / color) + adding custom lists succeeds
        wm_before := public.get_field_sync_watermarks(f.team, f.ev);
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'deferralLists', jsonb_build_array(
            jsonb_build_object('id', 'general', 'name', '一二三四五六七八九十', 'icon', 'bell', 'color', 'teal'),
            jsonb_build_object('id', 'signing', 'name', '签绘色纸', 'icon', 'sparkles', 'color', 'indigo'),
            jsonb_build_object('id', 'custom_vip', 'name', 'VIP优先', 'icon', 'star', 'color', 'rose'),
            jsonb_build_object('id', 'custom_pack', 'name', '场贩打包', 'icon', 'shopping-bag', 'color', 'sky')
          )
        ));
        assert jsonb_array_length(r->'deferralLists') = 4;
        assert r#>>'{deferralLists,0,name}' = '一二三四五六七八九十';
        assert r#>>'{deferralLists,0,icon}' = 'bell';
        assert r#>>'{deferralLists,0,color}' = 'teal';
        assert r#>>'{deferralLists,2,id}' = 'custom_vip';
        wm_after := public.get_field_sync_watermarks(f.team, f.ev);
        assert wm_after->>'deferrals_watermark' <> wm_before->>'deferrals_watermark',
          'deferrals_watermark must change when deferralLists changes';

        -- Invalid custom list cases (all rejected with 22023):
        -- a) Custom name empty
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
              jsonb_build_object('id', 'custom_empty', 'name', '   ', 'icon', 'star', 'color', 'rose')
            )
          ));
          raise exception 'Empty custom list name must fail';
        exception when sqlstate '22023' then null;
        end;

        -- b) Name > 10 Unicode characters
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
              jsonb_build_object('id', 'custom_long', 'name', '一二三四五六七八九十超', 'icon', 'star', 'color', 'rose')
            )
          ));
          raise exception 'Name > 10 chars must fail';
        exception when sqlstate '22023' then null;
        end;

        -- c) Control character in name
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
              jsonb_build_object('id', 'custom_ctrl', 'name', E'bad\nname', 'icon', 'star', 'color', 'rose')
            )
          ));
          raise exception 'Control char in name must fail';
        exception when sqlstate '22023' then null;
        end;

        -- d) Invalid id format
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
              jsonb_build_object('id', 'Bad_ID', 'name', '坏ID', 'icon', 'star', 'color', 'rose')
            )
          ));
          raise exception 'Invalid list id must fail';
        exception when sqlstate '22023' then null;
        end;

        -- e) Duplicate id
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
              jsonb_build_object('id', 'dup_list', 'name', 'A', 'icon', 'star', 'color', 'rose'),
              jsonb_build_object('id', 'dup_list', 'name', 'B', 'icon', 'flag', 'color', 'sky')
            )
          ));
          raise exception 'Duplicate list id must fail';
        exception when sqlstate '22023' then null;
        end;

        -- f) Invalid icon / color
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'invalid_icon', 'color', 'amber'),
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet')
            )
          ));
          raise exception 'Invalid icon must fail';
        exception when sqlstate '22023' then null;
        end;

        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'neon_rainbow'),
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet')
            )
          ));
          raise exception 'Invalid color must fail';
        exception when sqlstate '22023' then null;
        end;

        -- g) > 12 total lists rejected
        select jsonb_build_array(
          jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
          jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet')
        ) || (
          select jsonb_agg(jsonb_build_object('id', 'list_' || i, 'name', '列表' || i, 'icon', 'tag', 'color', 'sky'))
          from generate_series(1, 11) i
        ) into too_many;
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object('deferralLists', too_many));
          raise exception 'More than 12 deferral lists must fail';
        exception when sqlstate '22023' then null;
        end;
        reset role;
      end $lists_crud$;
    `);

    // 5. Single-active-queue mutex across custom lists & safe custom list deletion
    stage = 'check single-active-queue mutex across custom lists and safe deletion migration';
    await db.exec(`
      do $mutex_and_delete$
      declare
        f v090_fx;
        r jsonb;
        v_booth_b_general_rev bigint;
        v_booth_b_custom_id uuid;
        v_booth_b_custom_rev bigint;
        v_booth_a_custom_id uuid;
      begin
        select * into strict f from v090_fx;

        -- Runner A saves Booth A into custom_vip
        set local role authenticated;
        perform pg_temp.login(f.runner_a);
        r := pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"custom_vip","signingNote":"vip-a"}');
        assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'custom_vip');

        -- Unknown custom deferralKind rejected with 22023
        begin
          perform pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"ghost_list"}');
          raise exception 'Unknown custom deferralKind must fail';
        exception when sqlstate '22023' then null;
        end;

        -- Runner B cannot hijack Runner A's active custom_vip deferral into custom_pack
        perform pg_temp.login(f.runner_b);
        begin
          perform pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"custom_pack"}');
          raise exception 'Runner B must not hijack Runner A custom deferral';
        exception when sqlstate '42501' then null;
        end;

        -- Runner A moves Booth A from custom_vip -> custom_pack -> strictly 1 active row
        perform pg_temp.login(f.runner_a);
        r := pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"custom_pack","signingNote":"pack-a"}');
        assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text),
          'Expected strictly 1 active row for booth_a after custom_vip -> custom_pack';
        assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'custom_pack');
        assert exists (
          select 1 from jsonb_array_elements(r->'outcomes') o
          where o->>'boothId' = f.booth_a::text and o->>'deferralKind' = 'custom_vip' and o->>'resolution' = 'cancelled'
        ), 'Previous custom_vip slot must be cancelled when moving to custom_pack';

        -- Lead moves Booth A back to custom_vip
        perform pg_temp.login(f.lead_id);
        r := pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"custom_vip","signingNote":"keep-a-vip"}');
        assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'custom_vip');
        v_booth_a_custom_id := (
          select (x->>'deferralId')::uuid from jsonb_array_elements(r->'rows') x
          where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'custom_vip'
        );

        -- Prepare Booth B with a HISTORICAL resolved general row, THEN an active custom_vip row!
        -- This proves deleting custom_vip handles PK collision with historical resolved general rows cleanly.
        r := pg_temp.save_deferral(f, f.booth_b, f.task_b, '{"deferralKind":"general","signingNote":"old-gen-b"}');
        v_booth_b_general_rev := (
          select (x->>'revision')::bigint from jsonb_array_elements(r->'rows') x
          where x->>'boothId' = f.booth_b::text and x->>'deferralKind' = 'general'
        );
        perform public.write_field_booth_deferral(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
          'kind', 'resolve', 'deferralKind', 'general', 'boothId', f.booth_b, 'taskId', f.task_b,
          'eventDay', f.day, 'revision', v_booth_b_general_rev::text, 'resolution', 'cancelled'
        ));
        r := pg_temp.save_deferral(f, f.booth_b, f.task_b, jsonb_build_object(
          'deferralKind', 'custom_vip',
          'signingNote', 'keep-b-vip',
          'audience', jsonb_build_object('kind', 'all')
        ));
        v_booth_b_custom_id := (
          select (x->>'deferralId')::uuid from jsonb_array_elements(r->'rows') x
          where x->>'boothId' = f.booth_b::text and x->>'deferralKind' = 'custom_vip'
        );
        v_booth_b_custom_rev := (
          select (x->>'revision')::bigint from jsonb_array_elements(r->'rows') x
          where x->>'boothId' = f.booth_b::text and x->>'deferralKind' = 'custom_vip'
        );

        -- Legacy field_deferrals on Booth C is auto-cancelled when saved into custom_pack
        reset role;
        insert into public.field_deferrals(
          team_id, event_id, task_id, recipient_id, due_at, lead_minutes, message_template, signing_note, audience_kind
        ) values (
          f.team, f.ev, f.task_c, f.runner_a, (f.day + time '11:00') at time zone 'Asia/Tokyo', 5, '{booth}', 'legacy-c', 'self'
        );

        -- Direct SQL storage-layer mutex check on custom lists
        begin
          insert into public.field_booth_deferrals(
            team_id, event_id, booth_id, deferral_kind, event_day, hall_id, booth_code, recipient_id,
            due_at, lead_minutes, message_template, signing_note, audience_kind
          ) values (
            f.team, f.ev, f.booth_a, 'custom_pack', f.day, f.hall, 'A01a', f.owner_id,
            (f.day + time '11:30') at time zone 'Asia/Tokyo', 5, '{booth}', '', 'self'
          );
          raise exception 'Storage-layer partial unique index must reject concurrent custom active slots';
        exception when unique_violation then null;
        end;

        set local role authenticated;
        perform pg_temp.login(f.runner_a);
        r := pg_temp.save_deferral(f, f.booth_c, f.task_c, '{"deferralKind":"custom_pack","signingNote":"from-legacy-c"}');
        assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_c::text and x->>'deferralKind' = 'custom_pack');
        reset role;
        assert (select removed_at is not null from public.field_deferrals where task_id = f.task_c),
          'Legacy field_deferrals row must be cancelled when moving to a custom deferral list';

        -- Now delete custom_vip -> Wave 2 invariant: active rows on Booth A and Booth B are cancelled directly (not moved to general)
        set local role authenticated;
        perform pg_temp.login(f.owner_id);
        perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'deferralLists', jsonb_build_array(
            jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
            jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
            jsonb_build_object('id', 'custom_pack', 'name', '场贩打包', 'icon', 'shopping-bag', 'color', 'sky')
          )
        ));
        r := public.get_field_booth_deferrals(f.team, f.ev);
        reset role;

        assert not exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id) = (f.team, f.ev) and deferral_kind = 'custom_vip' and resolution is null
        ), 'No active rows may remain in deleted custom_vip list';

        assert exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_a, 'custom_vip')
            and resolution = 'cancelled' and resolved_at is not null and id = v_booth_a_custom_id
        ), 'Booth A active deferral must be cancelled when custom_vip is deleted';

        assert not exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id) = (f.team, f.ev, f.booth_a) and resolution is null
        ), 'Booth A must return to un-deferred state after custom_vip deletion';

        assert exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_b, 'custom_vip')
            and resolution = 'cancelled' and resolved_at is not null and id = v_booth_b_custom_id
            and revision = v_booth_b_custom_rev + 1
        ), 'Booth B active deferral must be cancelled cleanly when custom_vip is deleted';

        assert not exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id) = (f.team, f.ev, f.booth_b) and resolution is null
        ), 'Booth B must return to un-deferred state after custom_vip deletion';

        -- Booth C in surviving custom_pack stays untouched
        assert exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_c, 'custom_pack')
            and resolution is null and signing_note = 'from-legacy-c'
        ), 'Surviving custom_pack deferrals must remain intact';
      end $mutex_and_delete$;
    `);

    // 6. O(1) mapBoothHyphenated decoupling: 0 new template_versions, 0 event_booths updates, 0 draft rewrites
    stage = 'check O(1) mapBoothHyphenated decoupling (zero template_versions growth & zero event_booths updates)';
    await db.exec(`
      do $o1_separator$
      declare
        f v090_fx;
        tv_count_before bigint;
        tv_count_after bigint;
        draft_ver_before bigint;
        draft_ver_after bigint;
        map_ver_before uuid;
        map_ver_after uuid;
        booths_before jsonb;
        booths_after jsonb;
        toggle boolean;
        snap jsonb;
      begin
        select * into strict f from v090_fx;

        select count(*) into strict tv_count_before from public.template_versions;
        select count(*) into strict draft_ver_before from private.map_draft_versions;
        select template_version_id into strict map_ver_before from public.event_maps where id = f.map_id;
        select jsonb_agg(jsonb_build_object('id', id, 'ctid', ctid::text, 'code', normalized_booth_code) order by id)
          into strict booths_before
        from public.event_booths where event_id = f.ev;

        foreach toggle in array array[true, false, true] loop
          set local role authenticated;
          perform pg_temp.login(f.owner_id);
          assert (public.update_event_preferences(f.team, f.ev, jsonb_build_object('mapBoothHyphenated', toggle))->>'mapBoothHyphenated')::boolean = toggle;
          snap := public.field_snapshot(f.team, f.ev);
          assert (snap->>'mapBoothHyphenated')::boolean = toggle;
          reset role;
        end loop;

        select count(*) into strict tv_count_after from public.template_versions;
        select count(*) into strict draft_ver_after from private.map_draft_versions;
        select template_version_id into strict map_ver_after from public.event_maps where id = f.map_id;
        select jsonb_agg(jsonb_build_object('id', id, 'ctid', ctid::text, 'code', normalized_booth_code) order by id)
          into strict booths_after
        from public.event_booths where event_id = f.ev;

        assert tv_count_after = tv_count_before,
          format('template_versions must NOT grow on mapBoothHyphenated toggle (%s -> %s)', tv_count_before, tv_count_after);
        assert draft_ver_after = draft_ver_before,
          format('map_draft_versions must NOT grow on mapBoothHyphenated toggle (%s -> %s)', draft_ver_before, draft_ver_after);
        assert map_ver_after = map_ver_before,
          'event_maps.template_version_id must NOT change on mapBoothHyphenated toggle';
        assert booths_after = booths_before,
          'event_booths must have 0 updates (identical ctid and normalized_booth_code) on mapBoothHyphenated toggle';
      end $o1_separator$;
    `);

    // 7. Verify customer_portal_snapshot exposes portal.mapBoothHyphenated
    stage = 'check customer_portal_snapshot exposes portal.mapBoothHyphenated';
    const portalFn = await db.query(`
      select pg_get_functiondef('public.customer_portal_snapshot(text,text)'::regprocedure) as ddl
    `);
    assert.match(
      portalFn.rows[0].ddl,
      /mapBoothHyphenated/,
      'public.customer_portal_snapshot must expose mapBoothHyphenated in portal payload',
    );
  } finally {
    await db.exec('rollback');
  }

  // 8. Check PT409 invariant across all public/private functions
  stage = 'check PT409 invariant';
  const badConflicts = await db.query(`
    select p.oid::regprocedure::text as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f'
      and p.prosrc ~* '(?:\\merrcode\\s*(?::=|=)\\s*''|\\mraise\\s+(?:exception\\s+)?(?:sqlstate\\s+'')?)(?:40001|40P01|serialization_failure|deadlock_detected)\\M'
  `);
  assert.deepEqual(badConflicts.rows, [], 'Found non-PT409 business conflict raise after v0.9.0 migration.');

  console.log('v0.9.0 Wave 1 multi-deferral lists, single-active-queue mutex, safe list deletion, and O(1) map separator verified.');
} catch (error) {
  console.error(stage, error.code ?? '', error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  if (db) await db.close();
}
