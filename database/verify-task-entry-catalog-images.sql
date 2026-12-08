-- Rollback-safe equivalence and security verification for set-based
-- task_entry_catalog catalogImages projection (single, joined, dedup, order, exclusions).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local plpgsql.check_asserts = on;

create function pg_temp.catalog_img_actor(p_actor uuid, p_anonymous boolean default false)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', p_actor, 'role', 'authenticated', 'is_anonymous', p_anonymous)::text, true);
end;
$$;

create function pg_temp.catalog_booth(p_catalog jsonb, p_map_id uuid, p_code text)
returns jsonb language sql immutable as $$
  select booth
  from jsonb_array_elements(p_catalog->'halls') hall,
       jsonb_array_elements(hall->'booths') booth
  where hall->>'mapId' = p_map_id::text
    and booth->>'code' = p_code;
$$;

-- 1. Verify function security attributes, privileges, and set-based rewrite.
do $$
declare
  f record;
  v_src text;
begin
  assert to_regprocedure('private.event_booth_catalog_images(uuid,uuid)') is not null,
    'private.event_booth_catalog_images(uuid,uuid) is missing.';

  for f in select * from (values
    ('private.event_booth_catalog_images(uuid,uuid)', false, 's', false),
    ('private.task_entry_catalog(uuid,uuid)', true, 's', true),
    ('public.task_entry_catalog(uuid,uuid)', false, 's', true)
  ) as funcs(signature, definer, volatility, allow_authenticated) loop
    assert (
      select p.prosecdef = f.definer
        and p.provolatile::text = f.volatility
        and p.proconfig = array['search_path=""']
        and not exists (
          select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        )
      from pg_proc p where p.oid = f.signature::regprocedure
    ), 'Security metadata mismatch for ' || f.signature;

    assert not has_function_privilege('anon', f.signature, 'execute')
      and has_function_privilege('authenticated', f.signature, 'execute') = f.allow_authenticated
      and not has_function_privilege('service_role', f.signature, 'execute'),
      'Privilege mismatch for ' || f.signature;
  end loop;

  select p.prosrc into strict v_src
  from pg_proc p where p.oid = 'private.task_entry_catalog(uuid,uuid)'::regprocedure;

  assert strpos(v_src, 'activity_booth_catalog_images') = 0,
    'private.task_entry_catalog must not call private.activity_booth_catalog_images per booth.';
  assert strpos(v_src, 'event_booth_catalog_images') > 0
    and v_src ~* 'booth_catalog_images\s+as\s+materialized',
    'private.task_entry_catalog must materialize booth_catalog_images once per event.';
end;
$$;

-- 2. Verify exact byte-for-byte catalogImages equivalence across single/joined booths,
--    source precedence, intra-source and cross-task dedup, ordering, exclusions, and isolation.
do $$
declare
  v_owner uuid := gen_random_uuid();
  v_day1_guest uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid();
  v_other_event uuid := gen_random_uuid();
  v_venue uuid := gen_random_uuid();
  v_hall uuid := gen_random_uuid();
  v_draft_id uuid := gen_random_uuid();
  v_day1 date := date '2099-09-10';
  v_day2 date := date '2099-09-11';
  v_map1 uuid;
  v_map2 uuid;
  v_other_map uuid;
  v_location jsonb;
  v_file constant jsonb := '{
    "format": "stallrun.map-template.v1",
    "name": "Catalog Image Equivalence Fixture",
    "numbering": {"format": "compact", "numberWidth": 2},
    "cells": [
      {"id": "c-a01", "prefix": "A", "number": 1, "split": "single", "geometry": {"x": 0.05, "y": 0.05, "width": 0.1, "height": 0.1}},
      {"id": "c-a02", "prefix": "A", "number": 2, "split": "double", "splitDirection": "vertical", "geometry": {"x": 0.20, "y": 0.05, "width": 0.1, "height": 0.1}},
      {"id": "c-a03", "prefix": "A", "number": 3, "split": "single", "geometry": {"x": 0.35, "y": 0.05, "width": 0.1, "height": 0.1}},
      {"id": "c-a04", "prefix": "A", "number": 4, "split": "single", "geometry": {"x": 0.50, "y": 0.05, "width": 0.1, "height": 0.1}},
      {"id": "c-a05", "prefix": "A", "number": 5, "split": "double", "splitDirection": "vertical", "geometry": {"x": 0.65, "y": 0.05, "width": 0.1, "height": 0.1}}
    ]
  }';

  v_a01 uuid;
  v_a02a uuid;
  v_a02b uuid;
  v_a03 uuid;
  v_a04 uuid;
  v_a05a uuid;
  v_a05b uuid;
  v_day2_a01 uuid;
  v_other_a01 uuid;

  v_j1 uuid := gen_random_uuid();
  v_j2 uuid := gen_random_uuid();
  v_customer uuid := gen_random_uuid();
  v_cd1 uuid := gen_random_uuid();
  v_cd2 uuid := gen_random_uuid();

  -- Deterministic task UUIDs so owner ordering (t.id::text) is explicitly verified.
  v_t1 uuid := '00000001-0000-4000-8000-000000000001';
  v_t2 uuid := '00000002-0000-4000-8000-000000000002';
  v_t3 uuid := '00000003-0000-4000-8000-000000000003';
  v_t4 uuid := '00000004-0000-4000-8000-000000000004';
  v_t5 uuid := '00000005-0000-4000-8000-000000000005';
  v_t6 uuid := '00000006-0000-4000-8000-000000000006';
  v_ta_single uuid := '00000010-0000-4000-8000-000000000010';
  v_jt1 uuid := '10000001-0000-4000-8000-000000000001';
  v_jt2 uuid := '10000002-0000-4000-8000-000000000002';
  v_jt3 uuid := '10000003-0000-4000-8000-000000000003';
  v_t_a03 uuid := '20000001-0000-4000-8000-000000000001';

  v_hash constant text := repeat('b', 64);

  v_path_s1_z text;
  v_path_excl_1 text;
  v_path_t2_a text;
  v_path_a_single text;
  v_path_b_single text;
  v_path_j_z text;
  v_path_j_t2 text;
  v_path_a03 text;
  v_path_j2_excl text;
  v_path_day2 text;

  v_url_shared_123 constant text := 'https://example.com/shared-123.png';
  v_url_excl_123 constant text := 'https://example.com/excl-123.png';
  v_url_s2_m constant text := 'https://example.com/z-s2-m.png';
  v_url_shared_23 constant text := 'https://example.com/shared-23.png';
  v_url_s2_b constant text := 'https://example.com/a-s2-b.png';
  v_url_shared_33 constant text := 'https://example.com/shared-33.png';
  v_url_t1_z constant text := 'https://example.com/z-t1.png';
  v_url_t2_alt constant text := 'https://example.com/m-t2-alt.png';
  v_url_t2_new constant text := 'https://example.com/a-t2-new.png';
  v_url_archived constant text := 'https://example.com/archived-legacy.png';
  v_url_relocated constant text := 'https://example.com/relocated-legacy.png';
  v_url_cleared constant text := 'https://example.com/cleared-by-working.png';
  v_url_cd constant text := 'https://example.com/customer-demand-hidden.png';

  v_url_overlap_sj constant text := 'https://example.com/overlap-single-joined.png';
  v_url_excl_single_only constant text := 'https://example.com/excl-single-only.png';
  v_url_excl_joined_only constant text := 'https://example.com/excl-joined-only.png';
  v_url_a_s2 constant text := 'https://example.com/a02a-s2.png';
  v_url_a_s3 constant text := 'https://example.com/a02a-s3.png';
  v_url_j_12 constant text := 'https://example.com/j-shared-12.png';
  v_url_j_s2_m constant text := 'https://example.com/j-z-s2-m.png';
  v_url_j_23 constant text := 'https://example.com/j-shared-23.png';
  v_url_j_33 constant text := 'https://example.com/j-shared-33.png';
  v_url_j_t1_z constant text := 'https://example.com/j-z-t1.png';
  v_url_j_t2_alt constant text := 'https://example.com/j-a-t2-alt.png';
  v_url_j_cd constant text := 'https://example.com/j-customer-demand-hidden.png';
  v_url_a03_s2 constant text := 'https://example.com/a03-s2.png';
  v_url_a03_s3 constant text := 'https://example.com/a03-s3.png';
  v_url_other_event constant text := 'https://example.com/other-event-only.png';

  v_req uuid;
  v_catalog jsonb;
  v_guest_catalog jsonb;
  v_booth jsonb;
  v_booth_b jsonb;
  v_expected jsonb;
  v_oracle jsonb;
  v_rec record;
  v_checked_booths integer := 0;
  v_checked_joined integer := 0;
begin
  insert into auth.users(id, is_anonymous) values (v_owner, false), (v_day1_guest, false);
  insert into public.teams(id, name, created_by) values (v_team, 'Catalog Images Team', v_owner);
  insert into public.team_members(team_id, user_id, role, membership_kind, display_name) values
    (v_team, v_owner, 'owner', 'member', 'Owner'),
    (v_team, v_day1_guest, 'member', 'event_guest', 'Day 1 Guest');
  insert into public.events(id, team_id, name) values
    (v_event, v_team, 'Catalog Images Event'),
    (v_other_event, v_team, 'Other Isolation Event');
  insert into public.venues(id, team_id, name) values (v_venue, v_team, 'Tokyo Big Sight');
  insert into public.halls(id, team_id, venue_id, name) values (v_hall, v_team, v_venue, 'East 1');
  insert into private.demand_customers(id, team_id, source_system, customer_ref, display_name) values
    (v_customer, v_team, 'verify', 'c1', 'Buyer One');

  v_location := jsonb_build_object('venueId', v_venue, 'venueName', 'Tokyo Big Sight', 'hallId', v_hall, 'hallName', 'East 1');

  set local role authenticated;
  perform pg_temp.catalog_img_actor(v_owner);
  perform public.set_event_days(v_team, v_event, array[v_day1, v_day2], 0);
  perform public.set_event_days(v_team, v_other_event, array[v_day1], 0);
  perform public.save_map_draft(v_team, null, v_draft_id, 0, v_file, v_location, null, gen_random_uuid());
  v_map1 := (public.apply_activity_map_copy_for_day(v_team, v_event, v_hall, v_draft_id, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;
  v_map2 := (public.apply_activity_map_copy_for_day(v_team, v_event, v_hall, v_draft_id, 1, 0, gen_random_uuid(), v_day2)->>'published_map_id')::uuid;
  v_other_map := (public.apply_activity_map_copy_for_day(v_team, v_other_event, v_hall, v_draft_id, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;
  reset role;

  insert into private.event_day_members(team_id, event_id, user_id, day, active)
    values (v_team, v_event, v_day1_guest, v_day1, true);

  select id into strict v_a01 from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A01';
  select id into strict v_a02a from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A02a';
  select id into strict v_a02b from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A02b';
  select id into strict v_a03 from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A03';
  select id into strict v_a04 from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A04';
  select id into strict v_a05a from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A05a';
  select id into strict v_a05b from public.event_booths where event_map_id = v_map1 and normalized_booth_code = 'A05b';
  select id into strict v_day2_a01 from public.event_booths where event_map_id = v_map2 and normalized_booth_code = 'A01';
  select id into strict v_other_a01 from public.event_booths where event_map_id = v_other_map and normalized_booth_code = 'A01';

  v_path_s1_z := concat_ws('/', v_team, v_event, v_a01, 'note', 'z-s1.png');
  v_path_excl_1 := concat_ws('/', v_team, v_event, v_a01, 'note', 'excl-1.png');
  v_path_t2_a := concat_ws('/', v_team, v_event, v_t2, 'a-t2.png');
  v_path_a_single := concat_ws('/', v_team, v_event, v_a02a, 'note', 'a02a-single.png');
  v_path_b_single := concat_ws('/', v_team, v_event, v_a02b, 'note', 'a02b-single.png');
  v_path_j_z := concat_ws('/', v_team, v_event, v_a02a, 'note', 'z-joined.png');
  v_path_j_t2 := concat_ws('/', v_team, v_event, v_jt2, 'a-jt2.png');
  v_path_a03 := concat_ws('/', v_team, v_event, v_a03, 'note', 'a03-all-excl.png');
  v_path_j2_excl := concat_ws('/', v_team, v_event, v_a05a, 'note', 'j2-all-excl.png');
  v_path_day2 := concat_ws('/', v_team, v_event, v_day2_a01, 'note', 'day2-only.png');

  -- A01: Source 1 (note), Source 2 (demand_booth_details), Source 3 (legacy tasks), exclusions.
  insert into private.booth_task_notes(team_id, event_id, event_booth_id, note, image_paths, version) values
    (v_team, v_event, v_a01, 'A01 note',
      jsonb_build_array(v_path_s1_z, v_url_shared_123, v_url_excl_123, v_path_excl_1, v_path_s1_z), 1),
    (v_team, v_event, v_a02a, 'A02a single note',
      jsonb_build_array(v_path_a_single, v_url_overlap_sj, v_url_excl_single_only), 1),
    (v_team, v_event, v_a02b, 'A02b single note',
      jsonb_build_array(v_path_b_single), 1),
    (v_team, v_event, v_a03, 'A03 excluded note',
      jsonb_build_array(v_path_a03), 1),
    (v_team, v_event, v_day2_a01, 'Day 2 note',
      jsonb_build_array(v_path_day2), 1);

  insert into private.demand_booth_details(team_id, event_id, event_booth_id, images) values
    (v_team, v_event, v_a01, jsonb_build_array(
      jsonb_build_object('url', v_url_shared_123, 'alt', 'S2 loses to S1'),
      jsonb_build_object('url', v_url_s2_m, 'alt', 'S2 M first'),
      jsonb_build_object('alt', 'missing-ref'),
      jsonb_build_object('url', v_url_shared_23, 'alt', 'S2 wins over S3'),
      jsonb_build_object('url', v_url_s2_m, 'alt', 'S2 M dup later'),
      jsonb_build_object('url', v_url_excl_123, 'alt', 'S2 excluded'),
      jsonb_build_object('url', v_url_s2_b, 'alt', 'S2 B')
    )),
    (v_team, v_event, v_a02a, jsonb_build_array(
      jsonb_build_object('url', v_url_a_s2, 'alt', 'A02a S2'),
      jsonb_build_object('url', v_url_excl_joined_only, 'alt', 'Kept on single A02a')
    )),
    (v_team, v_event, v_a03, jsonb_build_array(
      jsonb_build_object('url', v_url_a03_s2, 'alt', 'A03 S2')
    )),
    (v_team, v_other_event, v_other_a01, jsonb_build_array(
      jsonb_build_object('url', v_url_other_event, 'alt', 'Other event')
    ));

  -- Joined booths j1 (A02a+A02b) and j2 (A05a+A05b).
  insert into private.task_joined_booths(team_id, event_id, id, event_map_id, booth_a_id, booth_b_id, note, image_paths, version) values
    (v_team, v_event, v_j1, v_map1, v_a02a, v_a02b, 'Joined 1',
      jsonb_build_array(v_path_j_z, v_url_j_12, v_url_overlap_sj, v_url_excl_single_only, v_url_excl_joined_only), 1),
    (v_team, v_event, v_j2, v_map1, v_a05a, v_a05b, 'Joined 2',
      jsonb_build_array(v_path_j2_excl), 1);

  insert into private.demand_joined_booth_details(team_id, event_id, joined_booth_id, event_booth_id, images) values
    (v_team, v_event, v_j1, v_a02a, jsonb_build_array(
      jsonb_build_object('url', v_url_j_12, 'alt', 'J S2 loses'),
      jsonb_build_object('url', v_url_j_s2_m, 'alt', 'J S2 M'),
      jsonb_build_object('url', v_url_j_23, 'alt', 'J S2 wins')
    ));

  -- Source 3 tasks on A01 (legacy, working override, archived, relocated, empty override, customer demand).
  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a01, v_hash, 'A01', 'Legacy T1', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_shared_123, 'alt', 'S3 loses to S1'),
    jsonb_build_object('url', v_url_shared_23, 'alt', 'S3 loses to S2'),
    jsonb_build_object('url', v_url_shared_33, 'alt', 'T1 wins over T2'),
    jsonb_build_object('url', v_url_excl_123, 'alt', 'S3 excluded'),
    jsonb_build_object('url', v_url_t1_z, 'alt', 'T1 Z')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id)
  values (v_t1, v_team, v_event, v_req, v_a01);

  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a01, v_hash, 'A01', 'Legacy T2', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_t2_alt, 'alt', 'T2 kept alt')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id, field_request_images)
  values (v_t2, v_team, v_event, v_req, v_a01,
    jsonb_build_array(v_url_shared_33, v_url_t2_alt, v_path_t2_a, v_url_t2_new));

  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a01, v_hash, 'A01', 'Archived T3', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_archived, 'alt', 'Archived legacy')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id, archived_at)
  values (v_t3, v_team, v_event, v_req, v_a01, now());

  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a01, v_hash, 'A01', 'Relocated T4', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_relocated, 'alt', 'Relocated stays on A01')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id, field_location_code)
  values (v_t4, v_team, v_event, v_req, v_a01, 'A04');

  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a01, v_hash, 'A01', 'Cleared T5', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_cleared, 'alt', 'Cleared')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id, field_request_images)
  values (v_t5, v_team, v_event, v_req, v_a01, '[]'::jsonb);

  insert into private.customer_demands(team_id, event_id, id, event_booth_id, customer_id, priority)
  values (v_team, v_event, v_cd1, v_a01, v_customer, 'normal'),
         (v_team, v_event, v_cd2, v_a02a, v_customer, 'normal');

  insert into public.source_requests(team_id, event_id, event_booth_id, customer_demand_id, customer_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a01, v_cd1, v_customer, v_hash, 'A01', 'Customer demand T6', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_cd, 'alt', 'Customer demand hidden')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id)
  values (v_t6, v_team, v_event, v_req, v_a01);

  -- Archived single legacy task on A02a (independent of active joined tasks on j1).
  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a02a, v_hash, 'A02a', 'A02a single task', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_a_s3, 'alt', 'A02a S3')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id, archived_at)
  values (v_ta_single, v_team, v_event, v_req, v_a02a, now());

  -- Joined legacy tasks + customer-demand task on j1 (event_booth_id = A02a, joined_booth_id = j1).
  insert into public.source_requests(team_id, event_id, event_booth_id, joined_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a02a, v_j1, v_hash, 'A02ab', 'Joined T1', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_j_23, 'alt', 'J S3 loses'),
    jsonb_build_object('url', v_url_j_33, 'alt', 'J T1 wins'),
    jsonb_build_object('url', v_url_j_t1_z, 'alt', 'J T1 Z')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id)
  values (v_jt1, v_team, v_event, v_req, v_a02a);

  insert into public.source_requests(team_id, event_id, event_booth_id, joined_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a02a, v_j1, v_hash, 'A02ab', 'Joined T2', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_j_t2_alt, 'alt', 'J T2 kept')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id, field_request_images)
  values (v_jt2, v_team, v_event, v_req, v_a02a,
    jsonb_build_array(v_url_j_33, v_url_j_t2_alt, v_path_j_t2));

  insert into public.source_requests(team_id, event_id, event_booth_id, joined_booth_id, customer_demand_id, customer_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a02a, v_j1, v_cd2, v_customer, v_hash, 'A02ab', 'Joined CD', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_j_cd, 'alt', 'Joined CD hidden')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id)
  values (v_jt3, v_team, v_event, v_req, v_a02a);

  -- A03 legacy task (will be excluded along with S1 and S2).
  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested, request_images)
  values (v_team, v_event, v_a03, v_hash, 'A03', 'A03 task', 1, jsonb_build_array(
    jsonb_build_object('url', v_url_a03_s3, 'alt', 'A03 S3')
  )) returning id into strict v_req;
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id)
  values (v_t_a03, v_team, v_event, v_req, v_a03);

  -- Exclusions across single, joined, all-excluded, and cross-event isolation.
  insert into private.activity_booth_catalog_exclusions(team_id, event_id, event_booth_id, joined_booth_id, image_refs) values
    (v_team, v_event, v_a01, null, jsonb_build_array(v_url_excl_123, v_path_excl_1)),
    (v_team, v_event, v_a02a, null, jsonb_build_array(v_url_excl_single_only)),
    (v_team, v_event, v_a02a, v_j1, jsonb_build_array(v_url_excl_joined_only)),
    (v_team, v_event, v_a03, null, jsonb_build_array(v_path_a03, v_url_a03_s2, v_url_a03_s3)),
    (v_team, v_event, v_a05a, v_j2, jsonb_build_array(v_path_j2_excl)),
    (v_team, v_other_event, v_other_a01, null, jsonb_build_array(v_url_shared_123));

  -- Read catalog under real authenticated grants.
  set local role authenticated;
  perform pg_temp.catalog_img_actor(v_owner);
  v_catalog := public.task_entry_catalog(v_team, v_event);

  -- Verify day-guest scoping only sees Day 1 and matches Day 1 payload byte-for-byte.
  perform pg_temp.catalog_img_actor(v_day1_guest);
  v_guest_catalog := public.task_entry_catalog(v_team, v_event);
  assert jsonb_array_length(v_guest_catalog->'halls') = 1
    and v_guest_catalog#>>'{halls,0,mapId}' = v_map1::text,
    'Day guest must only receive authorized Day 1 hall.';
  assert (v_guest_catalog#>'{halls,0,booths}')::text = (
    select (hall->'booths')::text from jsonb_array_elements(v_catalog->'halls') hall
    where hall->>'mapId' = v_map1::text
  ), 'Day guest Day 1 booths must match owner Day 1 booths byte-for-byte.';

  -- Anonymous JWT with owner sub and anon role must be rejected.
  perform pg_temp.catalog_img_actor(v_owner, true);
  begin
    perform public.task_entry_catalog(v_team, v_event);
    raise exception 'anonymous JWT catalog read';
  exception when insufficient_privilege then null; end;
  set local role anon;
  begin
    perform public.task_entry_catalog(v_team, v_event);
    raise exception 'anon role catalog read';
  exception when insufficient_privilege then null; end;

  reset role;

  -- Oracle check: every single booth and every joinedBooth in v_catalog must match
  -- private.activity_booth_catalog_images(...) byte-for-byte.
  for v_rec in
    select
      (booth->>'id')::uuid as booth_id,
      booth->'catalogImages' as actual_single,
      case when booth ? 'joinedBooth' then (booth#>>'{joinedBooth,id}')::uuid end as joined_id,
      case when booth ? 'joinedBooth' then booth#>'{joinedBooth,catalogImages}' end as actual_joined
    from jsonb_array_elements(v_catalog->'halls') hall,
         jsonb_array_elements(hall->'booths') booth
  loop
    v_checked_booths := v_checked_booths + 1;
    select private.activity_booth_catalog_images(v_team, v_event, v_rec.booth_id, null, n.image_paths)
      into strict v_oracle
    from (select 1) s
    left join private.booth_task_notes n
      on (n.team_id, n.event_id, n.event_booth_id) = (v_team, v_event, v_rec.booth_id);

    assert v_rec.actual_single = v_oracle and v_rec.actual_single::text = v_oracle::text,
      format('Single catalogImages oracle mismatch for booth %s: actual=%s oracle=%s',
        v_rec.booth_id, v_rec.actual_single::text, v_oracle::text);

    if v_rec.joined_id is not null then
      v_checked_joined := v_checked_joined + 1;
      select private.activity_booth_catalog_images(v_team, v_event, j.booth_a_id, j.id, j.image_paths)
        into strict v_oracle
      from private.task_joined_booths j
      where (j.team_id, j.event_id, j.id) = (v_team, v_event, v_rec.joined_id);

      assert v_rec.actual_joined = v_oracle and v_rec.actual_joined::text = v_oracle::text,
        format('Joined catalogImages oracle mismatch for booth %s / joined %s: actual=%s oracle=%s',
          v_rec.booth_id, v_rec.joined_id, v_rec.actual_joined::text, v_oracle::text);
    end if;
  end loop;

  assert v_checked_booths = 14 and v_checked_joined = 4,
    format('Unexpected booth/joined check counts: booths=%s joined=%s', v_checked_booths, v_checked_joined);

  -- Explicit golden JSON checks for every scenario.
  v_booth := pg_temp.catalog_booth(v_catalog, v_map1, 'A01');
  v_expected := jsonb_build_array(
    jsonb_build_object('url', '', 'alt', '', 'path', v_path_s1_z),
    jsonb_build_object('url', v_url_shared_123, 'alt', ''),
    jsonb_build_object('url', v_url_s2_m, 'alt', 'S2 M first'),
    jsonb_build_object('url', v_url_shared_23, 'alt', 'S2 wins over S3'),
    jsonb_build_object('url', v_url_s2_b, 'alt', 'S2 B'),
    jsonb_build_object('url', v_url_shared_33, 'alt', 'T1 wins over T2'),
    jsonb_build_object('url', v_url_t1_z, 'alt', 'T1 Z'),
    jsonb_build_object('url', v_url_t2_alt, 'alt', 'T2 kept alt'),
    jsonb_build_object('url', '', 'alt', '', 'path', v_path_t2_a),
    jsonb_build_object('url', v_url_t2_new, 'alt', ''),
    jsonb_build_object('url', v_url_archived, 'alt', 'Archived legacy'),
    jsonb_build_object('url', v_url_relocated, 'alt', 'Relocated stays on A01')
  );
  assert (v_booth->'catalogImages')::text = v_expected::text,
    format('A01 catalogImages mismatch: actual=%s expected=%s', (v_booth->'catalogImages')::text, v_expected::text);

  v_booth := pg_temp.catalog_booth(v_catalog, v_map1, 'A02a');
  v_booth_b := pg_temp.catalog_booth(v_catalog, v_map1, 'A02b');
  v_expected := jsonb_build_array(
    jsonb_build_object('url', '', 'alt', '', 'path', v_path_a_single),
    jsonb_build_object('url', v_url_overlap_sj, 'alt', ''),
    jsonb_build_object('url', v_url_a_s2, 'alt', 'A02a S2'),
    jsonb_build_object('url', v_url_excl_joined_only, 'alt', 'Kept on single A02a'),
    jsonb_build_object('url', v_url_a_s3, 'alt', 'A02a S3')
  );
  assert (v_booth->'catalogImages')::text = v_expected::text,
    format('A02a single catalogImages mismatch: actual=%s expected=%s', (v_booth->'catalogImages')::text, v_expected::text);

  v_expected := jsonb_build_array(jsonb_build_object('url', '', 'alt', '', 'path', v_path_b_single));
  assert (v_booth_b->'catalogImages')::text = v_expected::text,
    format('A02b single catalogImages mismatch: actual=%s expected=%s', (v_booth_b->'catalogImages')::text, v_expected::text);

  v_expected := jsonb_build_array(
    jsonb_build_object('url', '', 'alt', '', 'path', v_path_j_z),
    jsonb_build_object('url', v_url_j_12, 'alt', ''),
    jsonb_build_object('url', v_url_overlap_sj, 'alt', ''),
    jsonb_build_object('url', v_url_excl_single_only, 'alt', ''),
    jsonb_build_object('url', v_url_j_s2_m, 'alt', 'J S2 M'),
    jsonb_build_object('url', v_url_j_23, 'alt', 'J S2 wins'),
    jsonb_build_object('url', v_url_j_33, 'alt', 'J T1 wins'),
    jsonb_build_object('url', v_url_j_t1_z, 'alt', 'J T1 Z'),
    jsonb_build_object('url', v_url_j_t2_alt, 'alt', 'J T2 kept'),
    jsonb_build_object('url', '', 'alt', '', 'path', v_path_j_t2)
  );
  assert (v_booth#>'{joinedBooth,catalogImages}')::text = v_expected::text
    and (v_booth_b#>'{joinedBooth,catalogImages}')::text = v_expected::text,
    format('Joined j1 catalogImages mismatch: a=%s b=%s expected=%s',
      (v_booth#>'{joinedBooth,catalogImages}')::text,
      (v_booth_b#>'{joinedBooth,catalogImages}')::text,
      v_expected::text);

  assert (pg_temp.catalog_booth(v_catalog, v_map1, 'A03')->'catalogImages')::text = '[]',
    'All-excluded booth A03 must return empty array.';
  assert (pg_temp.catalog_booth(v_catalog, v_map1, 'A04')->'catalogImages')::text = '[]',
    'Empty relocation-target booth A04 must return empty array.';
  assert (pg_temp.catalog_booth(v_catalog, v_map1, 'A05a')#>'{joinedBooth,catalogImages}')::text = '[]'
    and (pg_temp.catalog_booth(v_catalog, v_map1, 'A05b')#>'{joinedBooth,catalogImages}')::text = '[]',
    'All-excluded joined booth j2 must return empty array on both halves.';

  v_expected := jsonb_build_array(jsonb_build_object('url', '', 'alt', '', 'path', v_path_day2));
  assert (pg_temp.catalog_booth(v_catalog, v_map2, 'A01')->'catalogImages')::text = v_expected::text,
    'Day 2 A01 catalogImages mismatch.';
  assert strpos(v_catalog::text, v_url_other_event) = 0,
    'Cross-event image leaked into task_entry_catalog.';
end;
$$;

select 'Task entry catalog images set-based equivalence and security verification passed.' as verification;
rollback;
