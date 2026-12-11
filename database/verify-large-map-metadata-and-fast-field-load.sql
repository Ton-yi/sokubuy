-- Rollback-safe verification for large-map metadata summaries, single-RPC fast field load,
-- single-day authorized member RLS access, and on-demand chat booth prefix search.
begin;
set local plpgsql.check_asserts = on;
do $$
declare
  v_owner uuid := gen_random_uuid();
  v_day_member uuid := gen_random_uuid();
  v_other_day uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid();
  v_venue uuid := gen_random_uuid();
  v_hall uuid := gen_random_uuid();
  v_draft_1 uuid := gen_random_uuid();
  v_draft_2 uuid := gen_random_uuid();
  v_day1 date := date '2099-08-15';
  v_day2 date := date '2099-08-16';
  v_cells jsonb;
  v_file_1 jsonb;
  v_file_2 jsonb;
  v_location jsonb;
  v_applied jsonb;
  v_map_id uuid;
  v_field_map jsonb;
  v_summary_count integer;
  v_summary_cells integer;
  v_summary_booths integer;
  v_summary_bytes integer;
  v_full_draft jsonb;
  v_assets jsonb;
  v_config_row record;
  v_applied_row record;
  v_search jsonb;
  started timestamptz;
begin
  insert into auth.users(id, is_anonymous) values
    (v_owner, false),
    (v_day_member, false),
    (v_other_day, false),
    (v_outsider, false);
  insert into public.teams(id, name, created_by) values (v_team, 'Large Map Scale Team', v_owner);
  insert into public.team_members(team_id, user_id, role, membership_kind, display_name) values
    (v_team, v_owner, 'owner', 'member', 'Owner'),
    (v_team, v_day_member, 'member', 'event_guest', 'Day1 Runner'),
    (v_team, v_other_day, 'member', 'event_guest', 'Day2 Runner');
  insert into public.events(id, team_id, name) values (v_event, v_team, 'COMITIA 5330 Scale');
  insert into public.venues(id, team_id, name) values (v_venue, v_team, '東京ビッグサイト');
  insert into public.halls(id, team_id, venue_id, name) values (v_hall, v_team, v_venue, '東456');

  -- Build 2,665 double cells = 5,330 booths.
  select jsonb_agg(jsonb_build_object(
    'id', 'cell-' || i,
    'prefix', chr(65 + ((i / 100) / 26)) || chr(65 + ((i / 100) % 26)),
    'number', (i % 100) + 1,
    'split', 'double',
    'splitDirection', 'vertical',
    'geometry', jsonb_build_object(
      'x', ((i % 52)::double precision) / 52.0,
      'y', ((i / 52)::double precision) / 52.0,
      'width', 1.0 / 52.0,
      'height', 1.0 / 52.0
    )
  )) into v_cells from generate_series(0, 2664) i;

  v_file_1 := jsonb_build_object(
    'format', 'stallrun.map-template.v1',
    'name', 'COMITIA158 東456 A',
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2, 'splitNumbering', 'suffix'),
    'cells', v_cells
  );
  v_file_2 := jsonb_build_object(
    'format', 'stallrun.map-template.v1',
    'name', 'COMITIA158 東456 B',
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2, 'splitNumbering', 'suffix'),
    'cells', v_cells
  );
  v_location := jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall, 'hallName', '東456');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'is_anonymous', false)::text, true);
  perform public.set_event_days(v_team, v_event, array[v_day1, v_day2], 0);
  perform public.save_map_draft(v_team, null, v_draft_1, 0, v_file_1, v_location, null, gen_random_uuid());
  perform public.save_map_draft(v_team, null, v_draft_2, 0, v_file_2, v_location, null, gen_random_uuid());
  v_applied := public.apply_activity_map_copy_for_day(v_team, v_event, v_hall, v_draft_1, 1, 0, gen_random_uuid(), v_day1);
  v_map_id := (v_applied->>'published_map_id')::uuid;

  reset role;
  insert into private.event_day_members(team_id, event_id, user_id, day, active) values
    (v_team, v_event, v_day_member, v_day1, true),
    (v_team, v_event, v_other_day, v_day2, true);

  -- 1. Owner: lightweight template summary lists must omit cells while keeping exact counts and small payload.
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'is_anonymous', false)::text, true);

  started := clock_timestamp();
  select count(*), min(cell_count), min(booth_count), sum(octet_length(file::text))
    into v_summary_count, v_summary_cells, v_summary_booths, v_summary_bytes
  from public.list_map_draft_summaries(v_team, null);
  assert v_summary_count = 2, 'Expected 2 team template summaries';
  assert v_summary_cells = 2665, 'Expected 2665 cells in summary';
  assert v_summary_booths = 5330, 'Expected 5330 booths in summary';
  assert v_summary_bytes < 4096, 'Summary files must omit large cells array';
  assert clock_timestamp() - started < interval '2 seconds', 'Summary list should be sub-second';

  -- Activity map asset summaries
  v_assets := public.list_activity_map_asset_summaries(v_team, v_event);
  assert jsonb_array_length(v_assets->'templates') = 2;
  assert (v_assets->'templates'->0->>'booth_count')::integer = 5330;
  assert jsonb_array_length(v_assets->'templates'->0->'file'->'cells') = 0;

  -- Activity configuration summaries & applied template summaries
  select * into v_config_row from public.list_event_map_configuration_summaries(v_team, v_event) limit 1;
  assert v_config_row.published_map_id = v_map_id;
  assert (v_config_row.draft->>'booth_count')::integer = 5330;
  assert jsonb_array_length(v_config_row.draft->'file'->'cells') = 0;

  select * into v_applied_row from public.list_applied_activity_map_template_summaries(v_team, v_event) limit 1;
  assert v_applied_row.published = true;
  assert (v_applied_row.template->>'booth_count')::integer = 5330;
  assert jsonb_array_length(v_applied_row.template->'file'->'cells') = 0;

  -- On-demand single draft full file fetch
  v_full_draft := public.get_map_draft_file(v_team, null, v_draft_1, 1);
  assert jsonb_array_length(v_full_draft->'file'->'cells') = 2665;

  -- 2. Single-day member: get_event_field_map must succeed with all 5,330 units & template_id without template_versions RLS failure.
  perform set_config('request.jwt.claim.sub', v_day_member::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_day_member, 'is_anonymous', false)::text, true);
  started := clock_timestamp();
  v_field_map := public.get_event_field_map(v_team, v_event, v_map_id);
  assert v_field_map->>'id' = v_map_id::text;
  assert v_field_map->>'template_id' is not null;
  assert jsonb_array_length(v_field_map->'units') = 5330;
  assert clock_timestamp() - started < interval '5 seconds', 'get_event_field_map took too long';

  -- On-demand chat booth prefix search for authorized day (including leading-zero compact query AA1 -> AA-01a/AA-01b)
  v_search := public.search_field_chat_booths(v_team, v_event, 'AA-01', 20);
  assert jsonb_array_length(v_search->'booths') = 2;
  v_search := public.search_field_chat_booths(v_team, v_event, 'AA1', 20);
  assert jsonb_array_length(v_search->'booths') >= 2;

  -- Event-only member pinned to team template rev 1 must NOT be able to read unpublished rev 2
  -- (neither explicitly nor via omitted p_revision).
  reset role;
  insert into public.event_members(team_id, event_id, user_id, role, status)
    values (v_team, v_event, v_day_member, 'runner', 'active');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'is_anonymous', false)::text, true);
  perform public.save_map_draft(v_team, null, v_draft_1, 1, v_file_1, v_location, null, gen_random_uuid());
  perform set_config('request.jwt.claim.sub', v_day_member::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_day_member, 'is_anonymous', false)::text, true);
  begin
    perform public.get_map_draft_file(v_team, null, v_draft_1, null, v_event);
    raise exception 'event-only member should not read unpinned rev 2 via null revision';
  exception when insufficient_privilege then null; end;
  begin
    perform public.get_map_draft_file(v_team, null, v_draft_1, 2, v_event);
    raise exception 'event-only member should not read unpinned rev 2 explicitly';
  exception when insufficient_privilege then null; end;

  -- 3. Other-day member & outsider must be rejected from day1 map and search must not leak day1 booths.
  perform set_config('request.jwt.claim.sub', v_other_day::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_other_day, 'is_anonymous', false)::text, true);
  begin
    perform public.get_event_field_map(v_team, v_event, v_map_id);
    raise exception 'other day member should not read day1 map';
  exception when insufficient_privilege then null; end;
  v_search := public.search_field_chat_booths(v_team, v_event, 'AA-01', 20);
  assert jsonb_array_length(v_search->'booths') = 0, 'other day member must not see day1 booths in search';

  perform set_config('request.jwt.claim.sub', v_outsider::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_outsider, 'is_anonymous', false)::text, true);
  begin
    perform public.get_event_field_map(v_team, v_event, v_map_id);
    raise exception 'outsider should not read field map';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_map_draft_summaries(v_team, null);
    raise exception 'outsider should not list draft summaries';
  exception when insufficient_privilege then null; end;
  begin
    perform public.get_map_draft_file(v_team, null, v_draft_1, 1);
    raise exception 'outsider should not fetch draft file';
  exception when insufficient_privilege then null; end;
  begin
    perform public.search_field_chat_booths(v_team, v_event, 'AA-01', 20);
    raise exception 'outsider should not search chat booths';
  exception when insufficient_privilege then null; end;
end;
$$;
select 'large_map_metadata_and_fast_field_load_verified' as verification;
rollback;
