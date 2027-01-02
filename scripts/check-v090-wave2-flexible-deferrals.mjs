import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { openFullMigratedDatabase } from './pglite-snapshot.mjs';

const migrationsDir = new URL('../supabase/migrations/', import.meta.url);
const verifySqlUrl = new URL('../database/verify-v090-wave2-flexible-deferrals.sql', import.meta.url);

let stage = 'v0.9.0 Wave 2 migration discovery & encoding check';
let db;

try {
  const migrationFiles = (await readdir(migrationsDir))
    .filter(name => /^20270102020000_.*\.sql$/i.test(name))
    .sort();
  assert.ok(
    migrationFiles.length >= 1,
    'Expected v0.9.0 Wave 2 incremental migration (20270102020000_*.sql).',
  );

  for (const file of migrationFiles) {
    const bytes = await readFile(new URL(file, migrationsDir));
    assert.ok(!bytes.includes(13), `${file} requires LF line endings.`);
    assert.ok(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${file} must omit UTF-8 BOM.`);
  }

  stage = 'open full migrated PGlite database';
  db = await openFullMigratedDatabase();

  stage = 'verify database/verify-v090-wave2-flexible-deferrals.sql';
  const verifyBytes = await readFile(verifySqlUrl);
  assert.ok(!verifyBytes.includes(13), 'verify-v090-wave2-flexible-deferrals.sql requires LF line endings.');
  assert.ok(
    !verifyBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
    'verify-v090-wave2-flexible-deferrals.sql must omit UTF-8 BOM.',
  );
  const verifySql = verifyBytes.toString('utf8');
  assert.match(verifySql, /^\s*begin\s*;/im, 'verify SQL must start with begin;');
  assert.match(verifySql, /\brollback\s*;\s*$/im, 'verify SQL must end with rollback;');
  await db.exec(verifySql);

  stage = 'v0.9.0 Wave 2 acceptance harness (PGlite real DB)';
  await db.exec('begin; set local plpgsql.check_asserts = on;');

  try {
    // 1. Schema, index, and ACL invariants
    stage = 'check schema columns, partial unique index, and private helper ACLs';
    const schemaCheck = await db.query(`
      select
        exists (
          select 1 from information_schema.columns
          where table_schema = 'public' and table_name = 'events'
            and column_name = 'deferral_defaults' and data_type = 'jsonb' and is_nullable = 'NO'
        ) as has_deferral_defaults,
        exists (
          select 1 from pg_indexes
          where schemaname = 'public'
            and tablename = 'field_booth_deferrals'
            and indexname = 'field_booth_deferrals_one_active_per_booth'
        ) as has_single_active_index,
        has_function_privilege('anon', 'public.update_event_preferences(uuid,uuid,jsonb)', 'execute') as anon_update_prefs,
        has_function_privilege('authenticated', 'private.normalize_event_deferral_defaults(jsonb)', 'execute') as auth_norm_defaults,
        has_function_privilege('anon', 'private.normalize_event_deferral_defaults(jsonb)', 'execute') as anon_norm_defaults
    `);
    assert.equal(schemaCheck.rows[0].has_deferral_defaults, true, 'public.events.deferral_defaults jsonb NOT NULL must exist');
    assert.equal(schemaCheck.rows[0].has_single_active_index, true, 'field_booth_deferrals_one_active_per_booth must be preserved');
    assert.equal(schemaCheck.rows[0].anon_update_prefs, false, 'anon must not execute update_event_preferences');
    assert.equal(schemaCheck.rows[0].auth_norm_defaults, false, 'authenticated must not execute private.normalize_event_deferral_defaults');
    assert.equal(schemaCheck.rows[0].anon_norm_defaults, false, 'anon must not execute private.normalize_event_deferral_defaults');

    // 2. Fixture setup
    stage = 'setup v0.9.0 Wave 2 PGlite fixture';
    await db.exec(`
      create temporary table v090_w2_fx (
        team uuid default gen_random_uuid(),
        ev uuid default gen_random_uuid(),
        owner_id uuid default gen_random_uuid(),
        lead_id uuid default gen_random_uuid(),
        runner_a uuid default gen_random_uuid(),
        runner_b uuid default gen_random_uuid(),
        outsider uuid default gen_random_uuid(),
        venue uuid default gen_random_uuid(),
        hall uuid default gen_random_uuid(),
        day date default '2099-08-16',
        map_id uuid,
        booth_a uuid,
        task_a uuid,
        booth_b uuid,
        task_b uuid,
        booth_c uuid,
        task_c uuid
      ) on commit drop;
      insert into v090_w2_fx default values;
      grant select on v090_w2_fx to authenticated;

      create or replace function pg_temp.login(who uuid) returns void language plpgsql as $$
      begin
        perform set_config('request.jwt.claim.sub', who::text, true);
        perform set_config('request.jwt.claims', jsonb_build_object('sub', who, 'role', 'authenticated', 'is_anonymous', false)::text, true);
      end $$;

      do $setup$
      declare
        f v090_w2_fx;
        draft uuid := gen_random_uuid();
        map_file jsonb;
      begin
        select * into strict f from v090_w2_fx;
        insert into auth.users(id) values (f.owner_id), (f.lead_id), (f.runner_a), (f.runner_b), (f.outsider);
        insert into public.teams(id, name, created_by) values (f.team, 'v090 Wave2 Team', f.owner_id);
        insert into public.team_members(team_id, user_id, role, display_name) values
          (f.team, f.owner_id, 'owner', 'Owner'),
          (f.team, f.lead_id, 'member', 'Lead'),
          (f.team, f.runner_a, 'member', 'Runner A'),
          (f.team, f.runner_b, 'member', 'Runner B');
        insert into public.events(team_id, id, name, membership_mode) values (f.team, f.ev, 'v090 Wave2 Event', 'selected');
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
          'name', 'v090 Wave2 Map',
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

        update v090_w2_fx set
          map_id = f.map_id,
          booth_a = f.booth_a, task_a = f.task_a,
          booth_b = f.booth_b, task_b = f.task_b,
          booth_c = f.booth_c, task_c = f.task_c;
      end $setup$;

      create or replace function pg_temp.save_deferral(
        f v090_w2_fx,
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

    // 3. Default single general list, auto-derived modes (1->single, 2->dual, 3+->multi), general-only protection
    stage = 'check default single list, flexible auto-mode derivation, and general protection';
    await db.exec(`
      do $flex_modes$
      declare
        f v090_w2_fx;
        r jsonb;
        default_defs jsonb := '{"defaultTime":"12:00","timeStep":10,"leadMinutes":0,"reminderTemplate":"{booth} · {time} 的滞后任务到了"}'::jsonb;
      begin
        select * into strict f from v090_w2_fx;

        -- Default new event: 1 list (general), single mode, default deferral_defaults
        assert (
          select deferral_mode = 'single'
            and not dual_deferral_enabled
            and jsonb_array_length(deferral_lists) = 1
            and deferral_lists->0->>'id' = 'general'
            and deferral_defaults = default_defs
          from public.events where id = f.ev
        ), 'New event must default to 1 general list (single) and default deferral_defaults';

        set local role authenticated;
        perform pg_temp.login(f.lead_id);

        -- 1 -> 2 lists (add signing) auto-derives dual
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'deferralLists', jsonb_build_array(
            jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
            jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet')
          )
        ));
        assert r->>'deferralMode' = 'dual' and (r->>'dualDeferralEnabled')::boolean = true;
        assert jsonb_array_length(r->'deferralLists') = 2;

        -- 2 -> 3 lists auto-derives multi
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'deferralLists', jsonb_build_array(
            jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
            jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
            jsonb_build_object('id', 'custom_a', 'name', '一般滞后2', 'icon', 'star', 'color', 'rose')
          )
        ));
        assert r->>'deferralMode' = 'multi' and (r->>'dualDeferralEnabled')::boolean = true;
        assert jsonb_array_length(r->'deferralLists') = 3;

        -- Delete signing -> 2 lists ([general, custom_a]) succeeds and auto-derives dual!
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'deferralLists', jsonb_build_array(
            jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
            jsonb_build_object('id', 'custom_a', 'name', '一般滞后2', 'icon', 'star', 'color', 'rose')
          )
        ));
        assert r->>'deferralMode' = 'dual' and (r->>'dualDeferralEnabled')::boolean = true;
        assert jsonb_array_length(r->'deferralLists') = 2 and r#>>'{deferralLists,1,id}' = 'custom_a';

        -- Delete custom_a -> 1 list ([general]) succeeds and auto-derives single!
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'deferralLists', jsonb_build_array(
            jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber')
          )
        ));
        assert r->>'deferralMode' = 'single' and (r->>'dualDeferralEnabled')::boolean = false;
        assert jsonb_array_length(r->'deferralLists') = 1;

        -- Deleting general is ALWAYS rejected with 22023
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object('deferralLists', '[]'::jsonb));
          raise exception 'Empty deferralLists must fail';
        exception when sqlstate '22023' then null;
        end;

        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet')
            )
          ));
          raise exception 'Omitting general must fail';
        exception when sqlstate '22023' then null;
        end;

        -- general not at index 0 must fail with 22023
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber')
            )
          ));
          raise exception 'general not first must fail';
        exception when sqlstate '22023' then null;
        end;

        -- Conflicting explicit deferralMode vs deferralLists length rejected with 22023
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'deferralMode', 'single',
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet')
            )
          ));
          raise exception 'Conflicting deferralMode=single with 2 lists must fail';
        exception when sqlstate '22023' then null;
        end;

        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'dualDeferralEnabled', false,
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
              jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet')
            )
          ));
          raise exception 'Conflicting dualDeferralEnabled=false with 2 lists must fail';
        exception when sqlstate '22023' then null;
        end;

        -- Legacy client compatibility: sending deferralMode='dual' from single appends default signing
        r := public.update_event_preferences(f.team, f.ev, '{"deferralMode":"dual"}');
        assert r->>'deferralMode' = 'dual' and (r->>'dualDeferralEnabled')::boolean = true;
        assert jsonb_array_length(r->'deferralLists') = 2 and r#>>'{deferralLists,1,id}' = 'signing';

        -- Legacy client compatibility: sending deferralMode='single' truncates back to [general]
        r := public.update_event_preferences(f.team, f.ev, '{"deferralMode":"single"}');
        assert r->>'deferralMode' = 'single' and (r->>'dualDeferralEnabled')::boolean = false;
        assert jsonb_array_length(r->'deferralLists') = 1 and r#>>'{deferralLists,0,id}' = 'general';

        reset role;
      end $flex_modes$;
    `);

    // 4. CRITICAL INVARIANT: Deleting a list with active deferrals CANCELS them (no migration to general!)
    stage = 'check deleting a list cancels active deferrals directly (back to un-deferred) and preserves mutex';
    await db.exec(`
      do $delete_cancels$
      declare
        f v090_w2_fx;
        r jsonb;
        rev_a bigint;
        rev_b bigint;
        rev_c bigint;
      begin
        select * into strict f from v090_w2_fx;

        set local role authenticated;
        perform pg_temp.login(f.owner_id);
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'deferralLists', jsonb_build_array(
            jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
            jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
            jsonb_build_object('id', 'custom_vip', 'name', 'VIP优先', 'icon', 'star', 'color', 'rose'),
            jsonb_build_object('id', 'custom_pack', 'name', '打包', 'icon', 'shopping-bag', 'color', 'sky')
          )
        ));
        assert r->>'deferralMode' = 'multi';

        -- Runner A creates active deferrals in signing (Booth A), custom_vip (Booth B), custom_pack (Booth C)
        perform pg_temp.login(f.runner_a);
        r := pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"signing","signingNote":"sign-a"}');
        rev_a := (select (x->>'revision')::bigint from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text);
        r := pg_temp.save_deferral(f, f.booth_b, f.task_b, '{"deferralKind":"custom_vip","signingNote":"vip-b"}');
        rev_b := (select (x->>'revision')::bigint from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_b::text);
        r := pg_temp.save_deferral(f, f.booth_c, f.task_c, '{"deferralKind":"custom_pack","signingNote":"pack-c"}');
        rev_c := (select (x->>'revision')::bigint from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_c::text);
        reset role;

        -- Direct storage-layer mutex check remains active
        begin
          insert into public.field_booth_deferrals(
            team_id, event_id, booth_id, deferral_kind, event_day, hall_id, booth_code, recipient_id,
            due_at, lead_minutes, message_template, signing_note, audience_kind
          ) values (
            f.team, f.ev, f.booth_a, 'general', f.day, f.hall, 'A01a', f.owner_id,
            (f.day + time '11:30') at time zone 'Asia/Tokyo', 5, '{booth}', '', 'self'
          );
          raise exception 'Partial unique index field_booth_deferrals_one_active_per_booth must reject duplicate active deferral';
        exception when unique_violation then null;
        end;

        -- Round 1 P1 CAS regression: stale expectedDeferralListIds rejected with PT409 BEFORE cancelling active reminders!
        set local role authenticated;
        perform pg_temp.login(f.owner_id);
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object(
            'expectedDeferralListIds', jsonb_build_array('general', 'signing'),
            'deferralLists', jsonb_build_array(
              jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
              jsonb_build_object('id', 'signing', 'name', '改名', 'icon', 'pen', 'color', 'violet')
            )
          ));
          raise exception 'Stale expectedDeferralListIds must be rejected with PT409';
        exception when sqlstate 'PT409' then null;
        end;
        reset role;
        assert exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_b, 'custom_vip')
            and resolution is null and revision = rev_b
        ), 'Stale PT409 rejection must NOT cancel active deferrals in concurrent lists';

        -- Delete custom_vip with matching expectedDeferralListIds -> Booth B active deferral MUST be cancelled (resolution='cancelled'), NOT moved to general!
        set local role authenticated;
        perform pg_temp.login(f.owner_id);
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'expectedDeferralListIds', jsonb_build_array('general', 'signing', 'custom_vip', 'custom_pack'),
          'deferralLists', jsonb_build_array(
            jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
            jsonb_build_object('id', 'signing', 'name', '', 'icon', 'pen', 'color', 'violet'),
            jsonb_build_object('id', 'custom_pack', 'name', '打包', 'icon', 'shopping-bag', 'color', 'sky')
          )
        ));
        assert r->>'deferralMode' = 'multi' and jsonb_array_length(r->'deferralLists') = 3;
        reset role;

        assert exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_b, 'custom_vip')
            and resolution = 'cancelled'
            and resolved_at is not null
            and revision = rev_b + 1
        ), 'Deleted custom_vip active row must be cancelled with resolved_at and incremented revision';

        assert not exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id) = (f.team, f.ev, f.booth_b)
            and resolution is null
        ), 'Booth B must return to no-deferral state (0 active rows across ALL lists, never moved to general)';

        -- Writing to deleted custom_vip must be rejected with 22023
        set local role authenticated;
        perform pg_temp.login(f.runner_a);
        begin
          perform pg_temp.save_deferral(f, f.booth_b, f.task_b, '{"deferralKind":"custom_vip"}');
          raise exception 'Saving to deleted custom_vip must fail';
        exception when sqlstate '22023' then null;
        end;

        -- Now delete signing -> Booth A active signing deferral MUST be cancelled (NOT moved to general), mode becomes dual!
        perform pg_temp.login(f.owner_id);
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'deferralLists', jsonb_build_array(
            jsonb_build_object('id', 'general', 'name', '', 'icon', 'clock', 'color', 'amber'),
            jsonb_build_object('id', 'custom_pack', 'name', '打包', 'icon', 'shopping-bag', 'color', 'sky')
          )
        ));
        assert r->>'deferralMode' = 'dual' and (r->>'dualDeferralEnabled')::boolean = true;
        reset role;

        assert exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_a, 'signing')
            and resolution = 'cancelled'
            and resolved_at is not null
            and revision = rev_a + 1
        ), 'Deleted signing active row must be cancelled with resolved_at and incremented revision';

        assert not exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id) = (f.team, f.ev, f.booth_a)
            and resolution is null
        ), 'Booth A must return to no-deferral state (0 active rows across ALL lists, never moved to general)';

        -- Surviving custom_pack on Booth C remains active and untouched
        assert exists (
          select 1 from public.field_booth_deferrals
          where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_c, 'custom_pack')
            and resolution is null and revision = rev_c and signing_note = 'pack-c'
        ), 'Surviving custom_pack deferral on Booth C must stay untouched';

        -- Writing to deleted signing must fail with 22023
        set local role authenticated;
        perform pg_temp.login(f.runner_a);
        begin
          perform pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"signing"}');
          raise exception 'Saving to deleted signing list must fail';
        exception when sqlstate '22023' then null;
        end;

        -- Writing to configured custom_pack MUST SUCCEED even in dual mode ([general, custom_pack])
        r := pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"custom_pack","signingNote":"re-added-pack"}');
        assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'custom_pack'),
          'Saving to any configured list in events.deferral_lists must succeed in dual mode';
        assert (select count(*) = 0 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_b::text),
          'Booth B must remain un-deferred in get_field_booth_deferrals snapshot';
        reset role;
      end $delete_cancels$;
    `);

    // 5. Activity cloud deferralDefaults: permissions, validation, read paths, watermarks
    stage = 'check activity cloud deferralDefaults permissions, validation, read paths, and watermarks';
    await db.exec(`
      do $cloud_defaults$
      declare
        f v090_w2_fx;
        r jsonb;
        wm_before jsonb;
        wm_after jsonb;
        invalid jsonb;
        expected jsonb := '{"defaultTime":"13:30","timeStep":15,"leadMinutes":15,"reminderTemplate":"{booth} 马上回摊"}'::jsonb;
        fallback_tpl text := '{booth} · {time} 的滞后任务到了';
      begin
        select * into strict f from v090_w2_fx;

        set local role authenticated;

        -- Non-manager and outsider rejected with 42501
        perform pg_temp.login(f.runner_a);
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object('deferralDefaults', expected));
          raise exception 'Runner must not update deferralDefaults';
        exception when sqlstate '42501' then null;
        end;

        perform pg_temp.login(f.outsider);
        begin
          perform public.update_event_preferences(f.team, f.ev, jsonb_build_object('deferralDefaults', expected));
          raise exception 'Outsider must not update deferralDefaults';
        exception when sqlstate '42501' then null;
        end;

        -- Manager validation checks (invalid payloads must fail with 22023)
        perform pg_temp.login(f.lead_id);
        for invalid in
          select bad from (values
            ('null'::jsonb),
            ('[]'::jsonb),
            ('{}'::jsonb),
            ('{"defaultTime":"12:00","timeStep":10,"leadMinutes":0}'::jsonb),
            ('{"defaultTime":"12:00","timeStep":10,"leadMinutes":0,"reminderTemplate":"ok","extra":1}'::jsonb),
            ('{"defaultTime":"25:00","timeStep":10,"leadMinutes":0,"reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":"9:00","timeStep":10,"leadMinutes":0,"reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":"12:60","timeStep":10,"leadMinutes":0,"reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":1200,"timeStep":10,"leadMinutes":0,"reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":"12:00","timeStep":7,"leadMinutes":0,"reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":"12:00","timeStep":"10","leadMinutes":0,"reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":"12:00","timeStep":10,"leadMinutes":3,"reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":"12:00","timeStep":10,"leadMinutes":50,"reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":"12:00","timeStep":10,"leadMinutes":-5,"reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":"12:00","timeStep":10,"leadMinutes":"15","reminderTemplate":"ok"}'::jsonb),
            ('{"defaultTime":"12:00","timeStep":10,"leadMinutes":0,"reminderTemplate":null}'::jsonb),
            (jsonb_build_object('defaultTime','12:00','timeStep',10,'leadMinutes',0,'reminderTemplate',repeat('a', 241))),
            (jsonb_build_object('defaultTime','12:00','timeStep',10,'leadMinutes',0,'reminderTemplate',E'bad\nline'))
          ) as cases(bad)
        loop
          begin
            perform public.update_event_preferences(f.team, f.ev, jsonb_build_object('deferralDefaults', invalid));
            raise exception 'Invalid deferralDefaults accepted: %', invalid;
          exception when sqlstate '22023' then null;
          end;
        end loop;

        -- Valid update succeeds, returns 8 keys, and bumps both watermarks
        wm_before := public.get_field_sync_watermarks(f.team, f.ev);
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object('deferralDefaults', expected));
        assert (select count(*) = 8 from jsonb_object_keys(r)), 'update_event_preferences must return 8 keys including deferralDefaults';
        assert r->'deferralDefaults' = expected, 'Returned deferralDefaults mismatch';

        wm_after := public.get_field_sync_watermarks(f.team, f.ev);
        assert wm_after->>'field_data_watermark' <> wm_before->>'field_data_watermark',
          'field_data_watermark must reflect deferralDefaults update';
        assert wm_after->>'deferrals_watermark' <> wm_before->>'deferrals_watermark',
          'deferrals_watermark must reflect deferralDefaults update';

        -- Verify all 4 read paths return updated deferralDefaults
        assert public.field_snapshot(f.team, f.ev)->'deferralDefaults' = expected,
          'field_snapshot must expose deferralDefaults';
        assert public.get_field_booth_deferrals(f.team, f.ev)->'deferralDefaults' = expected,
          'get_field_booth_deferrals must expose deferralDefaults';
        assert exists (
          select 1 from jsonb_array_elements(public.list_my_access_spaces()->'events') ev
          where ev->>'id' = f.ev::text and ev->'deferralDefaults' = expected
        ), 'list_my_access_spaces must expose deferralDefaults';
        perform pg_temp.login(f.owner_id);
        assert exists (
          select 1 from jsonb_array_elements(public.list_team_activity_directory(f.team)->'events') ev
          where ev->>'id' = f.ev::text and ev->'deferralDefaults' = expected
        ), 'list_team_activity_directory must expose deferralDefaults';

        -- Whitespace reminderTemplate falls back to default template
        r := public.update_event_preferences(f.team, f.ev, jsonb_build_object(
          'deferralDefaults', jsonb_build_object(
            'defaultTime', '14:00',
            'timeStep', 5,
            'leadMinutes', 10,
            'reminderTemplate', '   '
          )
        ));
        assert r#>>'{deferralDefaults,reminderTemplate}' = fallback_tpl,
          'Blank reminderTemplate must fall back to default template';

        reset role;
      end $cloud_defaults$;
    `);
  } finally {
    await db.exec('rollback');
  }

  // 6. Check PT409 invariant across all public/private functions
  stage = 'check PT409 invariant';
  const badConflicts = await db.query(`
    select p.oid::regprocedure::text as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f'
      and p.prosrc ~* '(?:\\merrcode\\s*(?::=|=)\\s*''|\\mraise\\s+(?:exception\\s+)?(?:sqlstate\\s+'')?)(?:40001|40P01|serialization_failure|deadlock_detected)\\M'
  `);
  assert.deepEqual(badConflicts.rows, [], 'Found non-PT409 business conflict raise after v0.9.0 Wave 2 migration.');

  console.log('v0.9.0 Wave 2 flexible deferrals, cancel-on-delete invariant, and cloud deferralDefaults verified.');
} catch (error) {
  console.error(stage, error.code ?? '', error.message, error.detail ?? '', error.where ?? '');
  process.exitCode = 1;
} finally {
  if (db) await db.close();
}
