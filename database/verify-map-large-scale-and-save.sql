-- Rollback-safe verification for large-scale map derivation, save validation,
-- statement-level booth snapshot checks, and apply/replace performance.
-- Run against a database that already has 20261207150000_optimize_map_units_and_save_validation.sql applied.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local plpgsql.check_asserts = on;

create function pg_temp.map_check(ok boolean, message text) returns void language plpgsql as $$
begin
  if ok is not true then
    raise exception 'Large map & save verification failed: %', message;
  end if;
end;
$$;

create function pg_temp.map_actor(actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', actor::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', actor, 'role', 'authenticated', 'is_anonymous', false)::text, true);
end;
$$;

create function pg_temp.expect_err(stmt text, expected_code text, expected_message text default null)
returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = expected_code and (expected_message is null or sqlerrm = expected_message) then
      return;
    end if;
    raise exception 'Expected % (%), got % (%) for: %', expected_code, expected_message, sqlstate, sqlerrm, stmt;
  end;
  raise exception 'Expected SQLSTATE % (%) but succeeded for: %', expected_code, expected_message, stmt;
end;
$$;
grant execute on function pg_temp.map_check(boolean,text), pg_temp.map_actor(uuid), pg_temp.expect_err(text,text,text) to authenticated;

-- 1. Verify function security attributes, volatility, search_path, and privileges.
do $$
declare
  f record;
begin
  for f in select * from (values
    ('private.derive_event_map_units(jsonb,jsonb)', false, 'i', false),
    ('private.validate_map_draft_file_core(jsonb,jsonb,boolean)', false, 'i', false),
    ('private.validate_map_draft_file(jsonb,jsonb)', false, 'i', false),
    ('private.copy_activity_map_version_impl(uuid,uuid,uuid,date,uuid,jsonb,jsonb,text,text,uuid,uuid,timestamptz,boolean)', false, 'v', false),
    ('private.copy_activity_map_version(uuid,uuid,uuid,date,uuid,jsonb,jsonb,text,text,uuid,uuid,timestamptz)', false, 'v', false),
    ('private.apply_activity_map_for_day_impl(uuid,uuid,uuid,uuid,integer,integer,uuid,date,boolean)', false, 'v', false),
    ('private.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid)', true, 'v', true),
    ('private.validate_booth_snapshot_batch()', false, 'v', false),
    ('private.validate_booth_snapshot_update_batch()', false, 'v', false),
    ('private.event_map_replacement_plan(public.event_maps,jsonb,jsonb)', false, 's', false)
  ) as funcs(signature, definer, volatility, allow_authenticated) loop
    perform pg_temp.map_check((
      select p.prosecdef = f.definer
        and p.provolatile::text = f.volatility
        and p.proconfig = array['search_path=""']
        and not exists (
          select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        )
      from pg_proc p where p.oid = f.signature::regprocedure
    ), 'security metadata mismatch for ' || f.signature);

    perform pg_temp.map_check(
      not has_function_privilege('anon', f.signature, 'execute')
      and has_function_privilege('authenticated', f.signature, 'execute') = f.allow_authenticated
      and not has_function_privilege('service_role', f.signature, 'execute'),
      'privilege mismatch for ' || f.signature
    );
  end loop;

  perform pg_temp.map_check(exists (
    select 1 from pg_trigger t
    where t.tgrelid = 'public.event_booths'::regclass
      and t.tgname = 'event_booth_snapshot'
      and not t.tgisinternal
      and pg_get_triggerdef(t.oid) ilike '%AFTER INSERT%'
      and pg_get_triggerdef(t.oid) ilike '%FOR EACH STATEMENT%'
  ), 'event_booth_snapshot must be an AFTER INSERT statement trigger');

  perform pg_temp.map_check(exists (
    select 1 from pg_trigger t
    where t.tgrelid = 'public.event_booths'::regclass
      and t.tgname = 'event_booth_snapshot_update'
      and not t.tgisinternal
      and pg_get_triggerdef(t.oid) ilike '%AFTER UPDATE%'
      and pg_get_triggerdef(t.oid) ilike '%FOR EACH STATEMENT%'
  ), 'event_booth_snapshot_update must be an AFTER UPDATE statement trigger');
end;
$$;

-- 2. Verify overlap equivalence (touching edges, epsilon boundary, strict overlap, oversized cells, invalid types).
do $$
declare
  v_rules jsonb := '{"format":"hyphenated","numberWidth":2,"splitNumbering":"suffix"}'::jsonb;
  v_touching jsonb := '[
    {"id":"c1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
    {"id":"c2","prefix":"A","number":2,"split":"single","geometry":{"x":0.2,"y":0.1,"width":0.1,"height":0.1}},
    {"id":"c3","prefix":"A","number":3,"split":"single","geometry":{"x":0.1,"y":0.2,"width":0.1,"height":0.1}},
    {"id":"c4","prefix":"A","number":4,"split":"single","geometry":{"x":0.1999999995,"y":0.2,"width":0.1,"height":0.1}}
  ]'::jsonb;
  v_overlap_small jsonb := '[
    {"id":"c1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
    {"id":"c2","prefix":"A","number":2,"split":"single","geometry":{"x":0.19999999,"y":0.1,"width":0.1,"height":0.1}}
  ]'::jsonb;
  v_large_and_tiny_ok jsonb;
  v_large_and_tiny_overlap jsonb;
  v_bad_type jsonb := '[
    {"id":"c1","prefix":"A","number":1,"split":"single","geometry":{"x":"bad","y":0.1,"width":0.1,"height":0.1}}
  ]'::jsonb;
  v_units jsonb;
begin
  -- Touching edges and sub-1e-9 drift must remain valid.
  v_units := private.derive_event_map_units(v_touching, v_rules);
  perform pg_temp.map_check(jsonb_array_length(v_units) = 4, 'touching and <=1e-9 boundary cells must succeed');

  -- Overlap > 1e-9 must raise 22023.
  perform pg_temp.expect_err(
    format('select private.derive_event_map_units(%L::jsonb, %L::jsonb)', v_overlap_small::text, v_rules::text),
    '22023', 'Booth cells overlap.'
  );

  -- Non-numeric geometry field must raise 22023 (never 22P02).
  perform pg_temp.expect_err(
    format('select private.derive_event_map_units(%L::jsonb, %L::jsonb)', v_bad_type::text, v_rules::text),
    '22023', 'Invalid booth cell.'
  );

  -- Oversized cell (> 64 buckets) alongside 100 tiny cells: non-overlapping passes, overlapping rejects.
  select jsonb_agg(cell) into v_large_and_tiny_ok from (
    select jsonb_build_object(
      'id', 'tiny-' || i, 'prefix', 'T', 'number', i + 1, 'split', 'single',
      'geometry', jsonb_build_object('x', (i % 10) * 0.005, 'y', (i / 10) * 0.005, 'width', 0.005, 'height', 0.005)
    ) as cell from generate_series(0, 99) i
    union all
    select '{"id":"giant","prefix":"G","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.85,"height":0.85}}'::jsonb
  ) q;
  v_units := private.derive_event_map_units(v_large_and_tiny_ok, v_rules);
  perform pg_temp.map_check(jsonb_array_length(v_units) = 101, 'oversized + tiny non-overlapping layout must succeed');

  v_large_and_tiny_overlap := v_large_and_tiny_ok || jsonb_build_array(
    '{"id":"inside-giant","prefix":"G","number":2,"split":"single","geometry":{"x":0.5,"y":0.5,"width":0.005,"height":0.005}}'::jsonb
  );
  perform pg_temp.expect_err(
    format('select private.derive_event_map_units(%L::jsonb, %L::jsonb)', v_large_and_tiny_overlap::text, v_rules::text),
    '22023', 'Booth cells overlap.'
  );
end;
$$;

-- 3. End-to-end COMITIA158-scale test (2,665 double cells = 5,330 booths):
--    save_map_draft, apply_activity_map_copy_for_day, preview_event_map_replacement,
--    replace_event_map, stale location 23503 error, and booth snapshot trigger integrity.
do $$
declare
  v_owner uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_other_team uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid();
  v_venue uuid := gen_random_uuid();
  v_other_venue uuid := gen_random_uuid();
  v_hall uuid := gen_random_uuid();
  v_other_hall uuid := gen_random_uuid();
  v_draft_id uuid := gen_random_uuid();
  v_day date := date '2099-08-15';
  v_cells jsonb;
  v_cells_v2 jsonb;
  v_file jsonb;
  v_file_v2 jsonb;
  v_location jsonb;
  v_stale_location jsonb;
  v_renamed_location jsonb;
  v_saved jsonb;
  v_applied jsonb;
  v_preview jsonb;
  v_replaced jsonb;
  v_map_id uuid;
  v_version_id uuid;
  v_booth_id uuid;
  t0 timestamptz; t1 timestamptz; t2 timestamptz; t3 timestamptz; t4 timestamptz;
  v_save_ms numeric;
  v_apply_ms numeric;
  v_preview_ms numeric;
  v_replace_ms numeric;
begin
  insert into auth.users(id, is_anonymous) values (v_owner, false);
  insert into public.teams(id, name, created_by) values (v_team, 'Large Map Team', v_owner), (v_other_team, 'Other Team', v_owner);
  insert into public.team_members(team_id, user_id, role, membership_kind, display_name) values
    (v_team, v_owner, 'owner', 'member', 'Owner'),
    (v_other_team, v_owner, 'owner', 'member', 'Owner');
  insert into public.events(id, team_id, name) values (v_event, v_team, 'COMITIA Scale Test');
  insert into public.venues(id, team_id, name) values
    (v_venue, v_team, '東京ビッグサイト'),
    (v_other_venue, v_other_team, '他チーム会場');
  insert into public.halls(id, team_id, venue_id, name) values
    (v_hall, v_team, v_venue, '東456'),
    (v_other_hall, v_other_team, v_other_venue, '他展庁');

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

  v_file := jsonb_build_object(
    'format', 'stallrun.map-template.v1',
    'name', 'COMITIA158 東456',
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2, 'splitNumbering', 'suffix'),
    'cells', v_cells
  );
  -- Shift slightly in v2 to verify update + snapshot validation during replace_event_map.
  v_cells_v2 := jsonb_set(v_cells, '{0,geometry,width}', to_jsonb((1.0 / 52.0) * 0.9));
  v_file_v2 := jsonb_set(jsonb_set(v_file, '{name}', '"COMITIA158 東456 v2"'), '{cells}', v_cells_v2);

  v_location := jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall, 'hallName', '東456');
  v_stale_location := jsonb_build_object('venueId', v_other_venue, 'venueName', '他チーム会場', 'hallId', v_other_hall, 'hallName', '他展庁');
  v_renamed_location := jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall, 'hallName', '旧名');

  set local role authenticated;
  perform pg_temp.map_actor(v_owner);
  perform public.set_event_days(v_team, v_event, array[v_day], 0);

  -- Cross-team or stale hallName on new draft must still reject with 23503 and specific message.
  perform pg_temp.expect_err(
    format('select public.save_map_draft(%L::uuid, null, %L::uuid, 0, %L::jsonb, %L::jsonb, null, %L::uuid)',
      v_team, gen_random_uuid(), jsonb_set(v_file, '{cells}', '[]'::jsonb)::text, v_stale_location::text, gen_random_uuid()),
    '23503', 'Choose a cloud venue and hall from this team.'
  );
  perform pg_temp.expect_err(
    format('select public.save_map_draft(%L::uuid, null, %L::uuid, 0, %L::jsonb, %L::jsonb, null, %L::uuid)',
      v_team, gen_random_uuid(), jsonb_set(v_file, '{cells}', '[]'::jsonb)::text, v_renamed_location::text, gen_random_uuid()),
    '23503', 'Choose a cloud venue and hall from this team.'
  );

  -- Save 2,665-cell draft (rev 1) + apply (Copy & Detach) + save rev 2 + preview + replace, all under 8s budget.
  t0 := clock_timestamp();
  v_saved := public.save_map_draft(v_team, null, v_draft_id, 0, v_file, v_location, null, gen_random_uuid());
  t1 := clock_timestamp();
  v_save_ms := round(extract(epoch from (t1 - t0)) * 1000);

  v_applied := public.apply_activity_map_copy_for_day(v_team, v_event, v_hall, v_draft_id, 1, 0, gen_random_uuid(), v_day);
  t2 := clock_timestamp();
  v_apply_ms := round(extract(epoch from (t2 - t1)) * 1000);

  perform pg_temp.map_check((v_saved->>'revision')::integer = 1, 'initial large save revision');
  perform pg_temp.map_check((v_applied->>'booth_count')::integer = 5330, 'applied booth_count = 5330');
  v_map_id := (v_applied->>'published_map_id')::uuid;

  perform public.save_map_draft(v_team, null, v_draft_id, 1, v_file_v2, v_location, null, gen_random_uuid());
  t2 := clock_timestamp();
  v_preview := public.preview_event_map_replacement(v_team, v_event, v_map_id, v_draft_id, 2);
  t3 := clock_timestamp();
  v_preview_ms := round(extract(epoch from (t3 - t2)) * 1000);
  v_version_id := (v_preview->>'template_version_id')::uuid;
  perform pg_temp.map_check((v_preview->>'booth_count')::integer = 5330 and v_preview->'blocked' = '[]'::jsonb, 'preview large replacement');

  v_replaced := public.replace_event_map(v_team, v_event, v_map_id, v_version_id, v_draft_id, 2, gen_random_uuid());
  t4 := clock_timestamp();
  v_replace_ms := round(extract(epoch from (t4 - t3)) * 1000);
  perform pg_temp.map_check((v_replaced->>'booth_count')::integer = 5330, 'replaced booth_count = 5330');

  -- Verify pure info_url update on a booth still works without triggering snapshot mismatch.
  reset role;
  select b.id into strict v_booth_id from public.event_booths b
    where (b.team_id, b.event_id, b.event_map_id) = (v_team, v_event, v_map_id) limit 1;
  update public.event_booths set info_url = 'https://example.com/circle' where id = v_booth_id;
  perform pg_temp.map_check((select info_url from public.event_booths where id = v_booth_id) = 'https://example.com/circle', 'info_url update succeeds');

  -- Verify statement-level snapshot trigger still rejects invented booths on INSERT with 23514.
  perform pg_temp.expect_err(
    format('insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry) values (%L,%L,%L,''invented'','''',''ZZ-99'',''{"x":0,"y":0,"width":0.1,"height":0.1}''::jsonb)',
      v_team, v_event, v_map_id),
    '23514', 'booth must exactly match a published snapshot unit'
  );

  -- Verify statement-level snapshot trigger also rejects mismatched geometry on UPDATE during replacement.
  perform set_config('stallrun.map_replacement', (select template_version_id::text from public.event_maps where id = v_map_id), true);
  perform pg_temp.expect_err(
    format('update public.event_booths set geometry = ''{"x":0.9,"y":0.9,"width":0.05,"height":0.05}''::jsonb where id = %L', v_booth_id),
    '23514', 'booth must exactly match a published snapshot unit'
  );
  perform set_config('stallrun.map_replacement', '', true);

  raise notice 'Large-map timings (2665 cells / 5330 booths): save=%ms, apply=%ms, preview=%ms, replace=%ms',
    v_save_ms, v_apply_ms, v_preview_ms, v_replace_ms;

  -- Every individual RPC must finish below the 8,000ms authenticated statement_timeout.
  perform pg_temp.map_check(v_save_ms < 7500, 'save_map_draft exceeded 7500ms: ' || v_save_ms);
  perform pg_temp.map_check(v_apply_ms < 7500, 'apply_activity_map_copy_for_day exceeded 7500ms: ' || v_apply_ms);
  perform pg_temp.map_check(v_preview_ms < 7500, 'preview_event_map_replacement exceeded 7500ms: ' || v_preview_ms);
  perform pg_temp.map_check(v_replace_ms < 7500, 'replace_event_map exceeded 7500ms: ' || v_replace_ms);
end;
$$;

select 'Large-scale map unit derivation, save validation, and apply/replace verification passed.' as verification;
rollback;
