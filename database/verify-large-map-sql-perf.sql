-- A real published copy, including the full snapshot, exercises the public RPC paths.
begin;
set local plpgsql.check_asserts = on;
create temporary table perf_results(metric text primary key, ms numeric) on commit drop;
grant insert on perf_results to authenticated, service_role;
create function pg_temp.perf_record(label text, started timestamptz) returns void language plpgsql as $$
declare elapsed numeric := round(extract(epoch from clock_timestamp() - started) * 1000, 2);
begin
  insert into pg_temp.perf_results values (label, elapsed);
  assert elapsed < 2000, format('%s took %s ms on the 5,300-booth fixture', label, elapsed);
end $$;
do $verify$
declare
  owner_id uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  runner uuid := gen_random_uuid();
  other_team uuid := gen_random_uuid();
  team uuid := gen_random_uuid();
  event uuid := gen_random_uuid();
  venue uuid := gen_random_uuid();
  hall uuid := gen_random_uuid();
  draft uuid := gen_random_uuid();
  draft2 uuid := gen_random_uuid();
  hall2 uuid := gen_random_uuid();
  other_map uuid;
  hash text := repeat('b', 64);
  map_path text := format('%s/%s/template/%s', team, team, hash);
  request_id uuid;
  task_id uuid;
  task2 uuid;
  code text;
  paths text[];
  path text;
  body text;
  plan json;
  day1 date := date '2099-08-15';
  template jsonb;
  location jsonb;
  map_id uuid;
  booth uuid;
  started timestamptz;
  result jsonb;
  page_ids uuid[] := '{}';
begin
  insert into auth.users(id, is_anonymous) values (owner_id, false), (outsider, false), (runner, false);
  insert into public.teams(id, name, created_by) values (team, 'Large maps', owner_id), (other_team, 'Other', outsider);
  insert into public.team_members(team_id, user_id, role, membership_kind, display_name)
    values (team, owner_id, 'owner', 'member', 'Owner'), (team, runner, 'member', 'event_guest', 'Runner'),
      (other_team, outsider, 'owner', 'member', 'Other');
  insert into public.events(id, team_id, name) values (event, team, 'Large-map RPC benchmark');
  insert into public.venues(id, team_id, name) values (venue, team, 'Venue');
  insert into public.halls(id, team_id, venue_id, name) values (hall, team, venue, 'Hall'), (hall2, team, venue, 'Hall 2');
  perform public.media_register_ready_object('stallrun-map-drafts', map_path, team::text, map_path, null, owner_id, team, null, 'image/png', 128, hash);

  -- 30 single cells + 2,635 double cells = 5,300 units.
  select jsonb_build_object(
    'format', 'stallrun.map-template.v1', 'name', 'Large map',
    'background', jsonb_build_object('name','map.png','width',800,'height',600,'opacity',1),
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2, 'splitNumbering', 'suffix'),
    'cells', jsonb_agg(jsonb_build_object(
      'id', 'cell-' || i,
      'prefix', chr(65 + (i / 100) / 26) || chr(65 + (i / 100) % 26),
      'number', i % 100 + 1,
      'geometry', jsonb_build_object('x', (i % 52) / 52.0, 'y', (i / 52) / 52.0,
        'width', 1.0 / 52.0, 'height', 1.0 / 52.0)
    ) || case when i < 30 then '{"split":"single"}'::jsonb
      else '{"split":"double","splitDirection":"vertical"}'::jsonb end order by i)
  ) into template from generate_series(0, 2664) i;
  location := jsonb_build_object('venueId', venue, 'venueName', 'Venue', 'hallId', hall, 'hallName', 'Hall');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'is_anonymous', false)::text, true);
  perform public.set_event_days(team, event, array[day1], 0);
  perform public.save_map_draft(team, null, draft, 0, template, location, hash, gen_random_uuid(), map_path);
  result := public.apply_activity_map_copy_for_day(team, event, hall, draft, 1, 0, gen_random_uuid(), day1);
  map_id := (result->>'published_map_id')::uuid;
  reset role;
  assert (select count(*) = 5300 from public.event_booths where event_map_id = map_id);
  assert (select jsonb_array_length(template_snapshot->'units') = 5300
    and jsonb_array_length(template_snapshot->'cells') = 2665 from public.event_maps where id = map_id);

  -- Another 1,138 double cells bring the activity to 7,576 published booths.
  -- Use incremental numbering so both joined formats run against large maps.
  select jsonb_build_object(
    'format','stallrun.map-template.v1', 'name','Increment',
    'numbering', jsonb_build_object('format','hyphenated','numberWidth',2,'splitNumbering','increment'),
    'cells', jsonb_agg(jsonb_build_object(
      'id', 'inc-' || i, 'prefix', case when i < 50 then 'X' else 'Q' || chr(65 + i / 50) end,
      'number', (i % 50) * 2 + 1, 'split', 'double', 'splitDirection','vertical',
      'geometry', jsonb_build_object('x', (i % 34) / 34.0, 'y', (i / 34) / 34.0,
        'width', 1.0 / 34.0, 'height', 1.0 / 34.0)
    ) order by i)
  ) into template from generate_series(0, 1137) i;
  set local role authenticated;
  perform public.save_map_draft(team, null, draft2, 0, template,
    jsonb_build_object('venueId', venue, 'venueName', 'Venue', 'hallId', hall2, 'hallName', 'Hall 2'), null, gen_random_uuid());
  result := public.apply_activity_map_copy_for_day(team, event, hall2, draft2, 1, 0, gen_random_uuid(), day1);
  other_map := (result->>'published_map_id')::uuid;
  reset role;
  assert (select count(*) = 7576 from public.event_booths where event_id = event);
  analyze public.event_booths;

  -- Check installed code, since SECURITY DEFINER functions are opaque in a caller's EXPLAIN.
  assert not exists (
    select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where (n.nspname, p.proname) in (('private', 'task_entry_current_booth'),
      ('private', 'match_map_single_code'), ('private', 'match_map_joined_booth'), ('public', 'tweet_ai_match_booth'))
      and p.prosrc ilike '%template_snapshot%'
  ), 'Large-map hot path still scans template_snapshot in a 5,300-booth event';
  assert pg_get_viewdef('private.field_task_locations'::regclass) not ilike '%template_snapshot%';
  assert not exists (
    select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private' and p.proname in ('list_demand_tasks', 'field_reconciliation_request_report')
      and p.prosrc ~ 'event_customer_identity_info\s*\('
  ), 'Do not re-evaluate customer identities per task';
  select prosrc into strict body from pg_proc
    where oid = 'private.list_demand_tasks_before_order_notes(uuid,uuid,uuid)'::regprocedure;
  assert body ~* 'page\s+as\s+materialized' and body ~* 'catalogs\s+as\s+materialized',
    'Bound the task page before projecting catalog images per distinct booth';
  select prosrc into strict body from pg_proc
    where oid = 'private.list_hall_map_backgrounds(uuid,uuid)'::regprocedure;
  assert body ilike '%file_summary%' and body !~ 'v\.file\s*(->|\?)';

  select id into strict booth from public.event_booths
    where event_map_id = map_id and normalized_booth_code = 'AA-01';
  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested)
    values (team, event, booth, repeat('2', 64), 'AA-01', 'Book', 1) returning id into request_id;
  insert into public.booth_tasks(team_id, event_id, event_booth_id, source_request_id)
    values (team, event, booth, request_id) returning id into task_id;
  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested)
    values (team, event, booth, repeat('3', 64), 'AA-01', 'Keyring', 2) returning id into request_id;
  insert into public.booth_tasks(team_id, event_id, event_booth_id, source_request_id)
    values (team, event, booth, request_id) returning id into task2;
  insert into private.event_day_members(team_id, event_id, user_id, day, active) values (team, event, runner, day1, true);
  paths := array[
    format('%s/%s/%s/note/%s-%s.webp', team, event, booth, owner_id, gen_random_uuid()),
    format('%s/%s/%s/%s/%s-%s.webp', team, event, booth, task_id, owner_id, gen_random_uuid()),
    format('%s/%s/%s/field/%s/%s-%s.webp', team, event, booth, task_id, runner, gen_random_uuid())
  ];

  -- EXPLAIN the installed access checks behind media_authorize_upload. Use a
  -- representative parameter for each branch so it actually visits the booth.
  foreach body in array array[
    (select prosrc from pg_proc where oid = 'private.field_demand_image_allowed(text,boolean)'::regprocedure),
    (select prosrc from pg_proc where oid = 'private.can_upload_temporary_product_image(text)'::regprocedure)
  ] loop
    assert body !~ 'b\.(id|team_id|event_id)::text';
    path := case when body like '%p_write%' then paths[1] else replace(paths[3], runner::text, owner_id::text) end;
    execute 'explain (analyze, format json, costs off) ' ||
      replace(replace(body, 'p_path', '$1'), 'p_write', 'true') into plan using path;
    assert jsonb_path_exists(plan::jsonb,
      '$.** ? (@."Index Name" like_regex "^event_booths_(team_id_event_id_id_key|pkey)$" && @."Actual Rows" > 0)')
      and plan::text not like '%jsonb_array_elements%',
      'Image access must use an event_booths index without expanding map units: ' || plan::text;
  end loop;

  set local role authenticated;
  for i in 1..3 loop
    if i = 3 then
      perform set_config('request.jwt.claim.sub', runner::text, true);
      perform set_config('request.jwt.claims', jsonb_build_object('sub', runner, 'is_anonymous', false)::text, true);
    end if;
    started := clock_timestamp();
    result := public.media_authorize_upload('stallrun-demand-images', paths[i], 'image/webp', 128);
    perform pg_temp.perf_record((array['upload note','upload product','upload field'])[i], started);
    assert result->>'status' = 'authorized', 'Upload not authorized: ' || result;
  end loop;
  -- A runner can upload the field product but cannot write a manager's note.
  begin
    perform public.media_authorize_upload('stallrun-demand-images', replace(paths[1], owner_id::text, runner::text), 'image/webp', 128);
    raise exception 'Runner could write a booth note';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'is_anonymous', false)::text, true);
  started := clock_timestamp();
  select jsonb_agg(item) into result from public.list_demand_tasks(team, event) item;
  perform pg_temp.perf_record('list_demand_tasks', started);
  assert jsonb_array_length(result) = 2 and result @> jsonb_build_array(
    jsonb_build_object('taskId', task_id, 'boothCode', 'AA-01', 'itemName', 'Book'),
    jsonb_build_object('taskId', task2, 'boothCode', 'AA-01', 'itemName', 'Keyring'));
  select item into strict result from public.list_demand_tasks(team, event, least(task_id, task2)) item;
  assert result->>'taskId' = greatest(task_id, task2)::text, 'Cursor lost the second task on the same booth';
  started := clock_timestamp();
  result := public.field_reconciliation_report(team, event, day1);
  perform pg_temp.perf_record('field_reconciliation_report', started);
  assert jsonb_array_length(result->'lines') = 2 and result->'lines' @> jsonb_build_array(
    jsonb_build_object('taskId', task_id, 'boothCode', 'AA-01'),
    jsonb_build_object('taskId', task2, 'boothCode', 'AA-01'));
  started := clock_timestamp();
  select background into strict result from public.list_hall_map_backgrounds(team, hall) where image_path = map_path;
  perform pg_temp.perf_record('list_hall_map_backgrounds', started);
  assert result->>'name' = 'map.png';

  reset role;
  set local role service_role;
  foreach code in array array['AA-01','AA-31ab','X-0102','YY-999'] loop
    started := clock_timestamp();
    result := public.tweet_ai_match_booth(team, event, null, day1, code, 'member', owner_id);
    perform pg_temp.perf_record('tweet_ai_match_booth ' || code, started);
    if code = 'YY-999' then
      assert result->>'matched' = 'false';
    elsif code = 'AA-01' then
      assert result->>'boothId' = booth::text and result->>'joinedBoothId' is null;
    else
      assert result->>'joinedBoothId' is not null and result->>'boothCode' =
        case when code = 'X-0102' then 'X-01·02' else code end, 'Lost joined match: ' || result;
    end if;
  end loop;
  begin
    perform public.tweet_ai_match_booth(team, event, hall, day1, 'AA-01', 'member', outsider);
    raise exception 'Member of another team matched a private booth';
  exception when insufficient_privilege then null; end;
  reset role;
  set local role authenticated;
  -- A malformed UUID or a real other team paired with our booth must fail closed.
  foreach path in array array[replace(paths[1], team::text, repeat('-',36)), replace(paths[1], team::text, other_team::text)] loop
    begin
      perform public.media_authorize_upload('stallrun-demand-images', path, 'image/webp', 128);
      raise exception 'Wrong team or malformed booth path was authorized';
    exception when insufficient_privilege then null; end;
  end loop;
  perform set_config('request.jwt.claim.sub', outsider::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', outsider, 'is_anonymous', false)::text, true);
  foreach path in array paths loop
    begin
      perform public.media_authorize_upload('stallrun-demand-images',
        replace(replace(path, owner_id::text, outsider::text), runner::text, outsider::text), 'image/webp', 128);
      raise exception 'Member of another team could upload an image';
    exception when insufficient_privilege then null; end;
  end loop;
  begin
    perform public.list_demand_tasks(team, event);
    raise exception 'Member of another team read tasks';
  exception when insufficient_privilege then null; end;
  begin
    perform public.field_reconciliation_report(team, event, day1);
    raise exception 'Member of another team read reconciliation';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_hall_map_backgrounds(team, hall);
    raise exception 'Member of another team read backgrounds';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'is_anonymous', false)::text, true);
  -- Exercise full pages across distinct booths as well as the shared-booth cursor above.
  reset role;
  with new_requests as (
    insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested)
    select team, event, b.id, repeat(md5(b.id::text), 2), b.normalized_booth_code, 'Postcard', 1
    from public.event_booths b where b.event_map_id = map_id and b.id <> booth order by b.id limit 300
    returning id, event_booth_id
  )
  insert into public.booth_tasks(team_id, event_id, event_booth_id, source_request_id)
    select team, event, q.event_booth_id, q.id from new_requests q;
  analyze public.source_requests;
  analyze public.booth_tasks;
  set local role authenticated;
  for i in 1..4 loop
    started := clock_timestamp();
    select jsonb_agg(item) into result from public.list_demand_tasks(team, event, page_ids[cardinality(page_ids)]) item;
    if i = 1 then perform pg_temp.perf_record('list_demand_tasks (full page)', started); end if;
    assert jsonb_array_length(result) = (case when i = 4 then 2 else 100 end), 'Unexpected page length';
    page_ids := page_ids || array(select (item->>'taskId')::uuid from jsonb_array_elements(result) item);
  end loop;
  started := clock_timestamp();
  result := public.field_reconciliation_report(team, event, day1);
  perform pg_temp.perf_record('reconciliation (302 tasks)', started);
  assert jsonb_array_length(result->'lines') = 302;
  reset role;
  assert page_ids = array(select id from public.booth_tasks where event_id = event order by id),
    'Pagination lost, repeated or reordered tasks';
  set local role authenticated;
  result := public.detach_activity_map_location(team, event, 'hall', hall2, gen_random_uuid());
  assert result->>'removed' = 'true';
  reset role;
  assert not exists(select from public.event_maps where id = other_map);
  assert not exists(select from public.event_booths where event_map_id = other_map);
  assert (select count(*) = 5300 and bool_and(is_current_unit) from public.event_booths where event_map_id = map_id);
  set local role service_role;
  assert public.tweet_ai_match_booth(team, event, null, day1, 'X-0102', 'member', owner_id)->>'matched' = 'false';
  reset role;
end
$verify$;
select * from perf_results order by metric;
rollback;
