-- Rollback-safe PGlite verification harness for Wave 4:
-- C109 33,000+ booth no-TOAST map summary RPCs & fast set-based get_event_field_map.
begin;
set local plpgsql.check_asserts = on;

create temporary table c109_fixture (
  team uuid default gen_random_uuid(),
  ev uuid default gen_random_uuid(),
  owner_id uuid default gen_random_uuid(),
  day1_runner uuid default gen_random_uuid(),
  day2_runner uuid default gen_random_uuid(),
  outsider uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(),
  day1 date default date '2099-12-29',
  day2 date default date '2099-12-30',
  day3 date default date '2099-12-31'
) on commit drop;
insert into c109_fixture default values;

create temporary table c109_halls (
  ord int primary key,
  id uuid not null,
  name text not null,
  template_id uuid not null
) on commit drop;

create temporary table c109_maps (
  hall_id uuid not null,
  event_day date not null,
  map_id uuid not null,
  draft_id uuid not null,
  primary key (hall_id, event_day)
) on commit drop;

grant select on c109_fixture, c109_halls, c109_maps to authenticated;

create function pg_temp.login(who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', who::text, true);
  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', who, 'role', 'authenticated', 'is_anonymous', false)::text,
    true
  );
end;
$$;

-- Build a 1,120-double-cell (2,240-booth) realistic map draft file (~300KB+ JSONB, guaranteed TOASTed).
-- Across 5 halls x 3 days = 15 maps -> 33,600 booths total!
create function pg_temp.build_c109_file(p_name text, p_prefix_offset int, p_x_shift numeric default 0)
returns jsonb language sql as $$
  select jsonb_build_object(
    'format', 'stallrun.map-template.v1',
    'name', p_name,
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2, 'splitNumbering', 'suffix'),
    'cells', (
      select jsonb_agg(
        jsonb_build_object(
          'id', 'cell-' || p_prefix_offset || '-' || i,
          'prefix', chr(65 + ((p_prefix_offset * 12 + (i / 100)) / 26) % 26)
                 || chr(65 + ((p_prefix_offset * 12 + (i / 100)) % 26)),
          'number', (i % 100) + 1,
          'split', 'double',
          'splitDirection', 'vertical',
          'geometry', jsonb_build_object(
            'x', round((((i % 40)::numeric) / 40.0 + p_x_shift)::numeric, 6),
            'y', round((((i / 40)::numeric) / 30.0)::numeric, 6),
            'width', 0.02,
            'height', 0.025
          )
        )
        order by i
      )
      from generate_series(0, 1119) i
    )
  );
$$;

do $setup$
declare
  f c109_fixture;
  h record;
  d date;
  v_file jsonb;
  v_loc jsonb;
  v_applied jsonb;
  v_map_id uuid;
  v_draft_id uuid;
  v_names text[] := array['東1', '東2', '東3', '西1', '西2'];
  i int;
begin
  select * into strict f from c109_fixture;
  insert into auth.users(id, is_anonymous) values
    (f.owner_id, false),
    (f.day1_runner, false),
    (f.day2_runner, false),
    (f.outsider, false);
  insert into public.teams(id, name, created_by) values (f.team, 'C109 Scale Team', f.owner_id);
  insert into public.team_members(team_id, user_id, role, membership_kind, display_name) values
    (f.team, f.owner_id, 'owner', 'member', 'C109 Owner'),
    (f.team, f.day1_runner, 'member', 'event_guest', 'Day 1 Runner'),
    (f.team, f.day2_runner, 'member', 'event_guest', 'Day 2 Runner');
  insert into public.events(id, team_id, name, membership_mode)
    values (f.ev, f.team, 'C109 33k Scale', 'selected');
  insert into public.event_members(team_id, event_id, user_id, role)
    values (f.team, f.ev, f.owner_id, 'owner');
  insert into public.venues(id, team_id, name) values (f.venue, f.team, '東京ビッグサイト');

  for i in 1..5 loop
    insert into c109_halls(ord, id, name, template_id)
      values (i, gen_random_uuid(), v_names[i], gen_random_uuid());
  end loop;
  insert into public.halls(id, team_id, venue_id, name)
    select id, f.team, f.venue, name from c109_halls order by ord;

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.set_event_days(f.team, f.ev, array[f.day1, f.day2, f.day3], 0);
  reset role;

  insert into private.event_day_members(team_id, event_id, user_id, day, active) values
    (f.team, f.ev, f.day1_runner, f.day1, true),
    (f.team, f.ev, f.day2_runner, f.day2, true);

  for h in select * from c109_halls order by ord loop
    v_file := pg_temp.build_c109_file('C109 ' || h.name, h.ord);
    v_loc := jsonb_build_object('venueId', f.venue, 'venueName', '東京ビッグサイト', 'hallId', h.id, 'hallName', h.name);

    set local role authenticated;
    perform pg_temp.login(f.owner_id);
    perform public.save_map_draft(f.team, null, h.template_id, 0, v_file, v_loc, null, gen_random_uuid());
    reset role;

    foreach d in array array[f.day1, f.day2, f.day3] loop
      set local role authenticated;
      perform pg_temp.login(f.owner_id);
      v_applied := public.apply_activity_map_copy_for_day(
        f.team, f.ev, h.id, h.template_id, 1, 0, gen_random_uuid(), d
      );
      reset role;
      v_map_id := (v_applied->>'published_map_id')::uuid;
      select draft_id into strict v_draft_id
        from private.event_map_halls
        where team_id = f.team and event_id = f.ev and hall_id = h.id and event_day = d;
      insert into c109_maps(hall_id, event_day, map_id, draft_id)
        values (h.id, d, v_map_id, v_draft_id);
    end loop;
  end loop;

  assert (select count(*) = 15 from c109_maps), 'Expected 15 hall-day maps';
  assert (select count(*) = 33600 from public.event_booths where team_id = f.team and event_id = f.ev),
    'Expected 33,600 total booths across 15 maps';
end $setup$;

-- Exercise A -> B -> A -> B replacement history on Hall 1 Day 1 to ensure
-- private.latest_event_map_replacements semantics are preserved without multiplying summary rows.
do $replacements$
declare
  f c109_fixture;
  h1 c109_halls;
  m1 c109_maps;
  v_loc jsonb;
  v_ver_a uuid;
  v_ver_b uuid;
  v_ver_a2 uuid;
  v_ver_b2 uuid;
begin
  select * into strict f from c109_fixture;
  select * into strict h1 from c109_halls where ord = 1;
  select * into strict m1 from c109_maps where hall_id = h1.id and event_day = f.day1;
  v_loc := jsonb_build_object('venueId', f.venue, 'venueName', '東京ビッグサイト', 'hallId', h1.id, 'hallName', h1.name);

  select template_version_id into strict v_ver_a from public.event_maps where id = m1.map_id;

  set local role authenticated;
  perform pg_temp.login(f.owner_id);

  -- Rev 2 (version B)
  perform public.save_map_draft(f.team, f.ev, m1.draft_id, 1, pg_temp.build_c109_file('C109 東1 Rev2', 1, 0.001), v_loc, null, gen_random_uuid());
  perform public.replace_event_map(f.team, f.ev, m1.map_id, v_ver_a, m1.draft_id, 2, gen_random_uuid());
  select template_version_id into strict v_ver_b from public.event_maps where id = m1.map_id;
  assert v_ver_b <> v_ver_a, 'Expected distinct version B';

  -- Back to version A (reusing immutable snapshot v_ver_a via CoW)
  perform public.save_map_draft(f.team, f.ev, m1.draft_id, 2, pg_temp.build_c109_file('C109 東1', 1, 0), v_loc, null, gen_random_uuid());
  perform public.replace_event_map(f.team, f.ev, m1.map_id, v_ver_b, m1.draft_id, 3, gen_random_uuid());
  select template_version_id into strict v_ver_a2 from public.event_maps where id = m1.map_id;
  assert v_ver_a2 = v_ver_a, 'Expected CoW reuse of version A';

  -- Back to version B again (revisiting v_ver_b -> multiple event_map_replacements rows for same replacement_version_id!)
  perform public.save_map_draft(f.team, f.ev, m1.draft_id, 3, pg_temp.build_c109_file('C109 東1 Rev2', 1, 0.001), v_loc, null, gen_random_uuid());
  perform public.replace_event_map(f.team, f.ev, m1.map_id, v_ver_a2, m1.draft_id, 4, gen_random_uuid());
  select template_version_id into strict v_ver_b2 from public.event_maps where id = m1.map_id;
  assert v_ver_b2 = v_ver_b, 'Expected CoW reuse of version B';

  reset role;

  assert (
    select count(*) = 2
    from private.event_map_replacements r
    where r.team_id = f.team and r.event_id = f.ev and r.map_id = m1.map_id and r.replacement_version_id = v_ver_b
  ), 'Expected 2 historical replacement visits for version B';
end $replacements$;

-- 1. Structural & anti-TOAST invariants on SQL function definitions.
do $sql_structure$
declare
  v_applied_src text;
  v_assets_src text;
  v_config_src text;
  v_field_map_src text;
  v_fn regprocedure;
begin
  select prosrc into strict v_applied_src
    from pg_proc where oid = 'private.list_applied_activity_map_template_summaries(uuid,uuid)'::regprocedure;
  select prosrc into strict v_assets_src
    from pg_proc where oid = 'private.list_activity_map_asset_summaries(uuid,uuid)'::regprocedure;
  select prosrc into strict v_config_src
    from pg_proc where oid = 'private.event_map_configuration_summary_row(private.event_map_halls)'::regprocedure;
  select prosrc into strict v_field_map_src
    from pg_proc where oid = 'public.get_event_field_map(uuid,uuid,uuid)'::regprocedure;

  assert strpos(v_applied_src, 'map_draft_summary_row') = 0,
    'list_applied_activity_map_template_summaries must not pass whole private.map_draft_versions row to map_draft_summary_row';
  assert strpos(v_assets_src, 'map_draft_summary_row') = 0,
    'list_activity_map_asset_summaries must not pass whole private.map_draft_versions row to map_draft_summary_row';
  assert strpos(v_config_src, 'map_draft_summary_row') = 0,
    'event_map_configuration_summary_row must not pass whole private.map_draft_versions row to map_draft_summary_row';

  assert strpos(v_config_src, 'latest_event_map_replacements') > 0,
    'event_map_configuration_summary_row must preserve private.latest_event_map_replacements';

  assert strpos(v_field_map_src, 'jsonb_array_elements') > 0 and strpos(v_field_map_src, 'ordinality') > 0,
    'get_event_field_map must expand units once via jsonb_array_elements(...) with ordinality';
  assert strpos(v_field_map_src, 'v_published_units -> (b.unit_order - 1)') = 0,
    'get_event_field_map must not perform per-row random indexing into v_published_units';

  -- Ensure no private scalar helper leaks execute privilege to exposed roles.
  for v_fn in
    select p.oid::regprocedure
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and p.proname in ('event_map_configuration_summary_row', 'map_draft_summary_row', 'map_draft_summary_json')
  loop
    assert not has_function_privilege('public', v_fn, 'execute')
       and not has_function_privilege('anon', v_fn, 'execute')
       and not has_function_privilege('authenticated', v_fn, 'execute')
       and not has_function_privilege('service_role', v_fn, 'execute'),
       format('Private helper %s leaked execute privilege', v_fn);
  end loop;
end $sql_structure$;

-- 2. Parity, replacement history, and runtime zero-TOAST verification on 15 maps (33,600 booths).
do $parity_and_toast$
declare
  f c109_fixture;
  h1 c109_halls;
  m1 c109_maps;
  v_toast_rel oid;
  v_applied_actual jsonb;
  v_applied_expected jsonb;
  v_assets_actual jsonb;
  v_assets_expected jsonb;
  v_config_count int;
  v_mismatched_configs int;
  v_rev4_draft_rev int;
  v_rev4_pub_rev int;
  v_rev4_name text;
  v_plan_fast jsonb;
  v_plan_toast jsonb;
  v_fast_blocks bigint;
  v_toast_blocks bigint;
begin
  select * into strict f from c109_fixture;
  select * into strict h1 from c109_halls where ord = 1;
  select * into strict m1 from c109_maps where hall_id = h1.id and event_day = f.day1;

  -- Confirm private.map_draft_versions actually has a populated TOAST table for our large files.
  select reltoastrelid into strict v_toast_rel from pg_class where oid = 'private.map_draft_versions'::regclass;
  assert pg_relation_size(v_toast_rel) > 0, 'Expected TOAST storage on private.map_draft_versions for C109 files';

  -- Reference expected outputs via the legacy composite helper (inside superuser scope for comparison only).
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'event_day', e.event_day,
      'hall_id', e.hall_id,
      'published', e.published,
      'template', private.map_draft_summary_row(v)
    ) order by e.event_day, e.hall_id
  ), '[]'::jsonb)
  into v_applied_expected
  from private.current_activity_map_sources(f.team, f.ev) e
  join private.map_draft_versions v
    on (v.team_id, v.draft_id, v.revision, v.hall_id) = (f.team, e.source_template_id, e.source_template_revision, e.hall_id);

  select coalesce(jsonb_agg(private.map_draft_summary_row(v) order by v.saved_at desc, d.id), '[]'::jsonb)
  into v_assets_expected
  from private.map_drafts d
  join private.map_draft_versions v on (v.team_id, v.draft_id, v.revision) = (d.team_id, d.id, d.revision)
  where d.team_id = f.team and d.event_id is null and d.archived_at is null and d.hall_id is not null;

  set local role authenticated;
  perform pg_temp.login(f.owner_id);

  -- A. list_applied_activity_map_template_summaries: exact 15 rows, 100% JSON parity with map_draft_summary_row.
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'event_day', r.event_day,
      'hall_id', r.hall_id,
      'published', r.published,
      'template', r.template
    ) order by r.event_day, r.hall_id
  ), '[]'::jsonb)
  into v_applied_actual
  from public.list_applied_activity_map_template_summaries(f.team, f.ev) r;

  assert jsonb_array_length(v_applied_actual) = 15, 'Expected 15 applied template summaries';
  assert v_applied_actual = v_applied_expected, 'list_applied_activity_map_template_summaries diverged from reference schema';

  -- B. list_activity_map_asset_summaries: exact 5 team templates, 100% JSON parity with map_draft_summary_row.
  v_assets_actual := public.list_activity_map_asset_summaries(f.team, f.ev);
  assert jsonb_array_length(v_assets_actual->'venues') = 1;
  assert jsonb_array_length(v_assets_actual->'halls') = 5;
  assert jsonb_array_length(v_assets_actual->'templates') = 5;
  assert v_assets_actual->'templates' = v_assets_expected,
    'list_activity_map_asset_summaries templates diverged from reference schema';

  -- C. list_event_map_configuration_summaries: exact 15 rows (no duplication from A->B->A->B), latest revision 4.
  select count(*) into v_config_count
  from public.list_event_map_configuration_summaries(f.team, f.ev);
  assert v_config_count = 15, format('Expected 15 configuration summaries after A->B->A->B, got %s', v_config_count);

  select draft_revision, published_draft_revision, draft_name
    into strict v_rev4_draft_rev, v_rev4_pub_rev, v_rev4_name
  from public.list_event_map_configuration_summaries(f.team, f.ev)
  where hall_id = h1.id and event_day = f.day1;
  assert v_rev4_draft_rev = 4 and v_rev4_pub_rev = 4 and v_rev4_name = 'C109 東1 Rev2',
    format('Expected latest replacement revision 4, got draft=%s pub=%s name=%s', v_rev4_draft_rev, v_rev4_pub_rev, v_rev4_name);

  reset role;

  -- Verify every configuration summary's `draft` JSON matches private.map_draft_summary_row(v) 100%.
  select count(*) into v_mismatched_configs
  from private.event_map_halls c
  left join private.map_drafts d on (d.team_id, d.event_id, d.id) = (c.team_id, c.event_id, c.draft_id) and d.archived_at is null
  left join private.map_draft_versions v on (v.team_id, v.draft_id, v.revision) = (d.team_id, d.id, d.revision)
  where c.team_id = f.team and c.event_id = f.ev
    and (private.event_map_configuration_summary_row(c)->'draft')
      is distinct from (case when v.draft_id is not null then private.map_draft_summary_row(v) end);
  assert v_mismatched_configs = 0, format('%s configuration summaries mismatched reference draft JSON', v_mismatched_configs);

  -- Runtime buffer proof: reading all 15 applied template summaries must NOT detoast the 15 large `v.file` payloads.
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  execute format(
    'explain (analyze, buffers, format json) select * from public.list_applied_activity_map_template_summaries(%L::uuid, %L::uuid)',
    f.team, f.ev
  ) into v_plan_fast;
  reset role;

  execute format(
    'explain (analyze, buffers, format json)
     select private.map_draft_summary_row(v)
     from private.current_activity_map_sources(%L::uuid, %L::uuid) e
     join private.map_draft_versions v
       on (v.team_id, v.draft_id, v.revision, v.hall_id) = (%L::uuid, e.source_template_id, e.source_template_revision, e.hall_id)',
    f.team, f.ev, f.team
  ) into v_plan_toast;

  v_fast_blocks := coalesce((v_plan_fast->0->'Plan'->>'Shared Hit Blocks')::bigint, 0)
                 + coalesce((v_plan_fast->0->'Plan'->>'Shared Read Blocks')::bigint, 0);
  v_toast_blocks := coalesce((v_plan_toast->0->'Plan'->>'Shared Hit Blocks')::bigint, 0)
                  + coalesce((v_plan_toast->0->'Plan'->>'Shared Read Blocks')::bigint, 0);
  assert v_toast_blocks > 0, 'Expected non-zero buffer baseline from legacy helper';
  assert v_fast_blocks * 2 < v_toast_blocks or v_fast_blocks < 400,
    format('Summary RPC touched too many blocks (fast=%s vs toast=%s); TOAST detoast likely occurred', v_fast_blocks, v_toast_blocks);
end $parity_and_toast$;

-- 3. Single-row fallback verification when file_summary IS NULL (legacy unbackfilled row).
savepoint null_summary_fallback;
do $fallback$
declare
  f c109_fixture;
  h2 c109_halls;
  m2 c109_maps;
  v_expected_team jsonb;
  v_expected_activity jsonb;
  v_assets jsonb;
  v_applied jsonb;
  v_cfg record;
begin
  select * into strict f from c109_fixture;
  select * into strict h2 from c109_halls where ord = 2;
  select * into strict m2 from c109_maps where hall_id = h2.id and event_day = f.day1;

  select private.map_draft_summary_row(v) into strict v_expected_team
    from private.map_draft_versions v where v.team_id = f.team and v.draft_id = h2.template_id and v.revision = 1;
  select private.map_draft_summary_row(v) into strict v_expected_activity
    from private.map_draft_versions v where v.team_id = f.team and v.draft_id = m2.draft_id and v.revision = 1;

  alter table private.map_draft_versions disable trigger map_draft_versions_immutable;
  update private.map_draft_versions
    set file_summary = null
    where team_id = f.team and draft_id in (h2.template_id, m2.draft_id) and revision = 1;
  alter table private.map_draft_versions enable trigger map_draft_versions_immutable;

  set local role authenticated;
  perform pg_temp.login(f.owner_id);

  v_assets := public.list_activity_map_asset_summaries(f.team, f.ev);
  assert exists (
    select 1 from jsonb_array_elements(v_assets->'templates') elem
    where elem->>'id' = h2.template_id::text and elem = v_expected_team
  ), 'list_activity_map_asset_summaries fallback failed when file_summary is null';

  select r.template into strict v_applied
    from public.list_applied_activity_map_template_summaries(f.team, f.ev) r
    where r.hall_id = h2.id and r.event_day = f.day1;
  assert v_applied = v_expected_activity,
    'list_applied_activity_map_template_summaries fallback failed when file_summary is null';

  select * into strict v_cfg
    from public.list_event_map_configuration_summaries(f.team, f.ev)
    where hall_id = h2.id and event_day = f.day1;
  assert v_cfg.draft = v_expected_activity,
    'list_event_map_configuration_summaries draft fallback failed when file_summary is null';
  assert v_cfg.draft_name = v_expected_activity->'file'->>'name',
    'list_event_map_configuration_summaries draft_name fallback failed when file_summary is null';

  reset role;
end $fallback$;
rollback to null_summary_fallback;

-- 4. Fast public.get_event_field_map contract, ordering, authorization & units_complete checks.
do $field_map$
declare
  f c109_fixture;
  h1 c109_halls;
  m1 c109_maps;
  v_map jsonb;
  v_expected_units jsonb;
  v_started timestamptz;
  v_elapsed interval;
begin
  select * into strict f from c109_fixture;
  select * into strict h1 from c109_halls where ord = 1;
  select * into strict m1 from c109_maps where hall_id = h1.id and event_day = f.day1;

  -- Reference expected units matching 20261213020000 contract.
  select jsonb_agg(
    (m.template_snapshot->'units'->(b.unit_order - 1)) || jsonb_build_object('id', b.id, 'hitArea', b.geometry)
    order by b.unit_order, b.id
  )
  into v_expected_units
  from public.event_maps m
  join public.event_booths b
    on (b.team_id, b.event_id, b.event_map_id) = (m.team_id, m.event_id, m.id)
   and b.is_current_unit
  where m.id = m1.map_id;

  -- Authorized Day 1 runner succeeds with exact 2,240 units and units_complete = true.
  set local role authenticated;
  perform pg_temp.login(f.day1_runner);
  v_started := clock_timestamp();
  v_map := public.get_event_field_map(f.team, f.ev, m1.map_id);
  v_elapsed := clock_timestamp() - v_started;

  assert v_map->>'id' = m1.map_id::text;
  assert v_map->>'hall_id' = h1.id::text;
  assert v_map->>'event_day' = f.day1::text;
  assert v_map->>'template_id' is not null;
  assert (v_map->>'units_complete')::boolean = true, 'Expected units_complete = true';
  assert jsonb_array_length(v_map->'units') = 2240, 'Expected 2,240 units';
  assert v_map->'units' = v_expected_units, 'get_event_field_map units diverged from reference ordering/payload';
  assert v_elapsed < interval '3 seconds', format('get_event_field_map took too long: %s', v_elapsed);

  -- Unauthorized Day 2 runner & outsider must receive 42501.
  perform pg_temp.login(f.day2_runner);
  begin
    perform public.get_event_field_map(f.team, f.ev, m1.map_id);
    raise exception 'Day 2 runner must not read Day 1 field map';
  exception when insufficient_privilege then null; end;

  perform pg_temp.login(f.outsider);
  begin
    perform public.get_event_field_map(f.team, f.ev, m1.map_id);
    raise exception 'Outsider must not read field map';
  exception when insufficient_privilege then null; end;

  reset role;
end $field_map$;

-- Historical non-current booth flips units_complete to false without breaking unit payload.
savepoint historical_booth_check;
do $historical$
declare
  f c109_fixture;
  h1 c109_halls;
  m1 c109_maps;
  v_map jsonb;
begin
  select * into strict f from c109_fixture;
  select * into strict h1 from c109_halls where ord = 1;
  select * into strict m1 from c109_maps where hall_id = h1.id and event_day = f.day1;

  alter table public.event_booths disable trigger event_booth_snapshot;
  insert into public.event_booths(
    team_id, event_id, event_map_id, cell_key, unit_suffix, normalized_booth_code, geometry, is_current_unit, unit_order
  )
  select team_id, event_id, event_map_id, 'legacy-cell', '', 'ZZ-99', geometry, false, 0
  from public.event_booths
  where event_map_id = m1.map_id
  limit 1;
  alter table public.event_booths enable trigger event_booth_snapshot;

  set local role authenticated;
  perform pg_temp.login(f.day1_runner);
  v_map := public.get_event_field_map(f.team, f.ev, m1.map_id);
  assert jsonb_array_length(v_map->'units') = 2240;
  assert (v_map->>'units_complete')::boolean = false, 'Historical booth must flip units_complete to false';
  reset role;
end $historical$;
rollback to historical_booth_check;

select 'v060_c109_load_relief_verified' as verification;
rollback;
