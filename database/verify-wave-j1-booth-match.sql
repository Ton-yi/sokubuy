-- Wave J1 verification: tolerant booth matching, prefix case preservation,
-- joined booth variants, hall modifier stripping, homoglyph candidate rescue,
-- circle reverse lookup, and ai_copilot_lookup_booth authorization boundaries.
begin;
set local statement_timeout = '90s';
set local lock_timeout = '5s';
set local plpgsql.check_asserts = on;

create function pg_temp.check_j1(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is not true then
    raise exception 'Wave J1 booth match verification failed: %', label;
  end if;
end $$;

create function pg_temp.expect_j1(stmt text, expected_state text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = expected_state then return; end if;
    raise exception 'Wave J1 expected sqlstate %, received % (%) for %', expected_state, sqlstate, sqlerrm, stmt;
  end;
  raise exception 'Wave J1 expected sqlstate % for %', expected_state, stmt;
end $$;

create function pg_temp.actor_j1(u uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(u::text, ''), true);
  perform set_config(
    'request.jwt.claims',
    case
      when u is null then '{"role":"anon"}'
      else jsonb_build_object('sub', u, 'role', 'authenticated', 'is_anonymous', false)::text
    end,
    true
  );
end $$;

create function pg_temp.has_candidate(payload jsonb, target_booth_id uuid, target_code text, target_hall text default null)
returns boolean language sql immutable as $$
  select exists (
    select 1
    from jsonb_array_elements(coalesce(payload->'candidates', '[]'::jsonb)) as item
    where item->>'boothId' = target_booth_id::text
      and item->>'boothCode' = target_code
      and (target_hall is null or item->>'hallName' = target_hall)
  );
$$;

-- 1. Function signatures, SECURITY DEFINER, search_path, and ACL isolation
do $acl$
declare
  v_match_count integer;
  v_lookup_sig regprocedure;
  v_match_sig regprocedure;
  r record;
begin
  select count(*) into v_match_count
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'tweet_ai_match_booth';
  perform pg_temp.check_j1(v_match_count = 1, 'public.tweet_ai_match_booth must have exactly one non-ambiguous overload');

  select p.oid::regprocedure into v_match_sig
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'tweet_ai_match_booth'
  limit 1;

  v_lookup_sig := to_regprocedure('public.ai_copilot_lookup_booth(uuid,uuid,date,text,text,text)');
  perform pg_temp.check_j1(v_lookup_sig is not null, 'public.ai_copilot_lookup_booth(uuid,uuid,date,text,text,text) must exist');

  for r in
    select p.oid, p.proname, p.prosecdef, p.proconfig
    from pg_proc p
    where p.oid in (v_match_sig, v_lookup_sig)
  loop
    perform pg_temp.check_j1(r.prosecdef is true, r.proname || ' must be SECURITY DEFINER');
    perform pg_temp.check_j1(r.proconfig = array['search_path=""'], r.proname || ' must lock search_path=""');
  end loop;

  perform pg_temp.check_j1(has_function_privilege('service_role', v_match_sig, 'execute'), 'service_role can execute tweet_ai_match_booth');
  perform pg_temp.check_j1(not has_function_privilege('authenticated', v_match_sig, 'execute'), 'authenticated cannot execute tweet_ai_match_booth');
  perform pg_temp.check_j1(not has_function_privilege('anon', v_match_sig, 'execute'), 'anon cannot execute tweet_ai_match_booth');

  perform pg_temp.check_j1(has_function_privilege('authenticated', v_lookup_sig, 'execute'), 'authenticated can execute ai_copilot_lookup_booth');
  perform pg_temp.check_j1(not has_function_privilege('anon', v_lookup_sig, 'execute'), 'anon cannot execute ai_copilot_lookup_booth');
  perform pg_temp.check_j1(not has_function_privilege('service_role', v_lookup_sig, 'execute'), 'service_role cannot execute ai_copilot_lookup_booth');
end
$acl$;

-- 2. Pure SQL helpers: trailing suffix folding ONLY + explicit joined variants
do $helpers$
declare
  v_hyph jsonb := '{"format":"hyphenated","numberWidth":2}'::jsonb;
  v_comp jsonb := '{"format":"compact","numberWidth":2}'::jsonb;
  v_joined text;
begin
  -- Trailing suffix case folding while preserving prefix case strictly
  perform pg_temp.check_j1(private.demand_booth_code('A-04A', v_hyph) = 'A-04a', 'demand_booth_code A-04A -> A-04a');
  perform pg_temp.check_j1(private.demand_booth_code('a-04B', v_hyph) = 'a-04b', 'demand_booth_code a-04B -> a-04b (prefix stays lowercase)');
  perform pg_temp.check_j1(private.demand_booth_code('ア-49A', v_hyph) = 'ア-49a', 'demand_booth_code ア-49A -> ア-49a');
  perform pg_temp.check_j1(private.demand_booth_code('A04B', v_comp) = 'A04b', 'demand_booth_code compact A04B -> A04b');
  perform pg_temp.check_j1(private.demand_booth_code('a04A', v_comp) = 'a04a', 'demand_booth_code compact a04A -> a04a');

  -- Explicit joined suffix pair formats
  foreach v_joined in array array[
    'ア-49ab',
    'ア49AB',
    'ア-49aB',
    'ア-49a・b',
    'ア-49a·b',
    'ア49a/b',
    'ア49A/B',
    'ア-49a,b',
    'ア-49a、b',
    'ア-49a+b',
    'ア-49a-b',
    'ア-49a&b',
    'ア-49a・49b',
    'ア-49A/49B',
    'ア-49a-49b'
  ] loop
    perform pg_temp.check_j1(
      private.explicit_joined_parts(v_joined) = array['ア', '49'],
      'explicit_joined_parts must parse ' || v_joined || ' -> {ア,49}'
    );
  end loop;

  perform pg_temp.check_j1(private.explicit_joined_parts('A-04A/B') = array['A', '04'], 'explicit_joined_parts preserves uppercase A');
  perform pg_temp.check_j1(private.explicit_joined_parts('a-04A/B') = array['a', '04'], 'explicit_joined_parts preserves lowercase a');
end
$helpers$;

-- 3. Seed temporary fixtures and run end-to-end SQL assertions
do $verify$
declare
  v_owner uuid := gen_random_uuid();
  v_day_runner uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_ev uuid := gen_random_uuid();
  v_venue uuid := gen_random_uuid();
  v_hall_e123 uuid := gen_random_uuid();
  v_hall_e7 uuid := gen_random_uuid();
  v_hall_w12 uuid := gen_random_uuid();
  v_hall_sp uuid := gen_random_uuid();
  v_tpl_e123 uuid := gen_random_uuid();
  v_tpl_e7 uuid := gen_random_uuid();
  v_tpl_w12 uuid := gen_random_uuid();
  v_tpl_sp uuid := gen_random_uuid();
  v_tpl_d2 uuid := gen_random_uuid();
  v_map_e123 uuid;
  v_map_e7 uuid;
  v_map_w12 uuid;
  v_map_sp uuid;
  v_map_d2 uuid;
  v_day1 date := date '2099-12-30';
  v_day2 date := date '2099-12-31';

  v_booth_a49a uuid;
  v_booth_a49b uuid;
  v_booth_si12a uuid;
  v_booth_upper_a uuid;
  v_booth_upper_b uuid;
  v_booth_lower_a uuid;
  v_booth_lower_b uuid;
  v_booth_me12b uuid;
  v_booth_dir_prefix uuid;
  v_booth_day2_c uuid;

  v_res jsonb;
  v_code text;
begin
  insert into auth.users(id, is_anonymous) values (v_owner, false), (v_day_runner, false), (v_outsider, false);
  insert into public.teams(id, name, created_by) values (v_team, 'Wave J1 Fixture Team', v_owner);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (v_team, v_owner, 'owner', 'member', 'active', 'Owner'),
    (v_team, v_day_runner, 'member', 'member', 'active', 'Day1 Runner');
  insert into public.events(id, team_id, name, membership_mode) values (v_ev, v_team, 'C109 Wave J1', 'selected');
  insert into public.event_members(team_id, event_id, user_id, role) values (v_team, v_ev, v_owner, 'owner');
  insert into public.venues(id, team_id, name) values (v_venue, v_team, '東京ビッグサイト');
  insert into public.halls(id, team_id, venue_id, name) values
    (v_hall_e123, v_team, v_venue, '東123'),
    (v_hall_e7, v_team, v_venue, '東7'),
    (v_hall_w12, v_team, v_venue, '西12'),
    (v_hall_sp, v_team, v_venue, '特別館');

  perform pg_temp.actor_j1(v_owner);
  set local role authenticated;
  perform public.set_event_days(v_team, v_ev, array[v_day1, v_day2], 0);

  -- East 123: ア-49a/b, シ-12a/b
  perform public.save_map_draft(
    v_team, null, v_tpl_e123, 0,
    '{"format":"stallrun.map-template.v1","name":"East 123","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"e123-q10","prefix":"Q","number":10,"split":"double","splitDirection":"vertical","geometry":{"x":0.5,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"e123-a49","prefix":"ア","number":49,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"e123-si12","prefix":"シ","number":12,"split":"double","splitDirection":"vertical","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}
    ]}'::jsonb,
    jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall_e123, 'hallName', '東123'),
    null, gen_random_uuid()
  );
  v_map_e123 := (public.apply_activity_map_copy_for_day(v_team, v_ev, v_hall_e123, v_tpl_e123, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;

  -- East 7: A-04a/b, B-01a/b
  perform public.save_map_draft(
    v_team, null, v_tpl_e7, 0,
    '{"format":"stallrun.map-template.v1","name":"East 7","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"e7-q10","prefix":"Q","number":10,"split":"double","splitDirection":"vertical","geometry":{"x":0.5,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"e7-a04","prefix":"A","number":4,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"e7-b01","prefix":"B","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}
    ]}'::jsonb,
    jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall_e7, 'hallName', '東7'),
    null, gen_random_uuid()
  );
  v_map_e7 := (public.apply_activity_map_copy_for_day(v_team, v_ev, v_hall_e7, v_tpl_e7, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;

  -- West 12: め-12a/b, lowercase a-04a/b
  perform public.save_map_draft(
    v_team, null, v_tpl_w12, 0,
    '{"format":"stallrun.map-template.v1","name":"West 12","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"w12-me12","prefix":"め","number":12,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"w12-lower-a04","prefix":"a","number":4,"split":"double","splitDirection":"vertical","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}
    ]}'::jsonb,
    jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall_w12, 'hallName', '西12'),
    null, gen_random_uuid()
  );
  v_map_w12 := (public.apply_activity_map_copy_for_day(v_team, v_ev, v_hall_w12, v_tpl_w12, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;

  -- Special hall with legitimate direction-kanji prefix 東-01
  perform public.save_map_draft(
    v_team, null, v_tpl_sp, 0,
    '{"format":"stallrun.map-template.v1","name":"Special Hall","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"sp-east01","prefix":"東","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}
    ]}'::jsonb,
    jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall_sp, 'hallName', '特別館'),
    null, gen_random_uuid()
  );
  v_map_sp := (public.apply_activity_map_copy_for_day(v_team, v_ev, v_hall_sp, v_tpl_sp, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;

  -- Day 2 hall (unauthorized for v_day_runner)
  perform public.save_map_draft(
    v_team, null, v_tpl_d2, 0,
    '{"format":"stallrun.map-template.v1","name":"East 7 Day2","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"d2-q10","prefix":"Q","number":10,"split":"double","splitDirection":"vertical","geometry":{"x":0.5,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"d2-c09","prefix":"C","number":9,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}
    ]}'::jsonb,
    jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall_e7, 'hallName', '東7'),
    null, gen_random_uuid()
  );
  v_map_d2 := (public.apply_activity_map_copy_for_day(v_team, v_ev, v_hall_e7, v_tpl_d2, 1, 0, gen_random_uuid(), v_day2)->>'published_map_id')::uuid;
  reset role;
  perform pg_temp.actor_j1(null);

  -- Authorize day_runner for day 1 only
  insert into private.event_day_members(team_id, event_id, user_id, day) values (v_team, v_ev, v_day_runner, v_day1);

  select id into strict v_booth_a49a from public.event_booths where event_map_id = v_map_e123 and normalized_booth_code = 'ア-49a';
  select id into strict v_booth_a49b from public.event_booths where event_map_id = v_map_e123 and normalized_booth_code = 'ア-49b';
  select id into strict v_booth_si12a from public.event_booths where event_map_id = v_map_e123 and normalized_booth_code = 'シ-12a';
  select id into strict v_booth_upper_a from public.event_booths where event_map_id = v_map_e7 and normalized_booth_code = 'A-04a';
  select id into strict v_booth_upper_b from public.event_booths where event_map_id = v_map_e7 and normalized_booth_code = 'A-04b';
  select id into strict v_booth_lower_a from public.event_booths where event_map_id = v_map_w12 and normalized_booth_code = 'a-04a';
  select id into strict v_booth_lower_b from public.event_booths where event_map_id = v_map_w12 and normalized_booth_code = 'a-04b';
  select id into strict v_booth_me12b from public.event_booths where event_map_id = v_map_w12 and normalized_booth_code = 'め-12b';
  select id into strict v_booth_dir_prefix from public.event_booths where event_map_id = v_map_sp and normalized_booth_code = '東-01';
  select id into strict v_booth_day2_c from public.event_booths where event_map_id = v_map_d2 and normalized_booth_code = 'C-09';

  -- Seed circle names for reverse lookup
  insert into private.activity_booth_circles(team_id, event_id, event_booth_id, joined_booth_id, booth_name) values
    (v_team, v_ev, v_booth_upper_a, null, '70年式悠久機関'),
    (v_team, v_ev, v_booth_day2_c, null, '二日目限定サークル');

  insert into private.activity_booth_circles(team_id, event_id, event_booth_id, joined_booth_id, booth_name)
    select v_team, v_ev, id, null, 'Common Circle' from public.event_booths
    where event_map_id in (v_map_e7, v_map_d2) and normalized_booth_code = 'Q-10a';

  -- 3A. service_role checks via public.tweet_ai_match_booth
  set local role service_role;

  -- Suffix case folding + strict prefix case distinction
  v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, 'A-04A', 'member', v_owner);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'true' and v_res->>'boothId' = v_booth_upper_a::text
      and v_res->>'boothCode' = 'A-04a' and v_res->>'hallName' = '東7'
      and v_res->>'existingBoothName' = '70年式悠久機関',
    'tweet_ai_match_booth A-04A matches uppercase A-04a (東7)'
  );

  v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, 'a-04B', 'member', v_owner);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'true' and v_res->>'boothId' = v_booth_lower_b::text
      and v_res->>'boothCode' = 'a-04b' and v_res->>'hallName' = '西12',
    'tweet_ai_match_booth a-04B matches lowercase a-04b (西12), not uppercase A-04b'
  );

  v_res := public.tweet_ai_match_booth(v_team, v_ev, v_hall_e7, v_day1, 'a-04a', 'member', v_owner);
  perform pg_temp.check_j1(v_res->>'matched' = 'false', 'tweet_ai_match_booth a-04a must NOT match uppercase A-04a in 東7');

  v_res := public.tweet_ai_match_booth(v_team, v_ev, v_hall_w12, v_day1, 'A-04a', 'member', v_owner);
  perform pg_temp.check_j1(v_res->>'matched' = 'false', 'tweet_ai_match_booth A-04a must NOT match lowercase a-04a in 西12');

  -- Joined booth variants
  foreach v_code in array array[
    'ア49AB',
    'ア-49a・b',
    'ア49a/b',
    'ア49A/B',
    'ア-49a,b',
    'ア-49a+b',
    'ア-49a-b',
    'ア-49a・49b'
  ] loop
    v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, v_code, 'member', v_owner);
    perform pg_temp.check_j1(
      v_res->>'matched' = 'true'
        and v_res->>'boothId' = v_booth_a49a::text
        and v_res->>'joinedBoothId' = v_booth_a49b::text
        and v_res->>'boothCode' = 'ア-49ab'
        and v_res->>'hallName' = '東123',
      'tweet_ai_match_booth joined variant ' || v_code || ' -> ア-49ab'
    );
  end loop;

  -- Hall-sticky, quotes, noise stripping & legitimate direction-kanji prefix preservation
  foreach v_code in array array['東ア-49ab', '東地区“ア”49ab'] loop
    v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, v_code, 'member', v_owner);
    perform pg_temp.check_j1(
      v_res->>'matched' = 'true'
        and v_res->>'boothId' = v_booth_a49a::text
        and v_res->>'joinedBoothId' = v_booth_a49b::text
        and v_res->>'boothCode' = 'ア-49ab'
        and v_res->>'hallName' = '東123',
      'tweet_ai_match_booth hall-stripped ' || v_code || ' -> ア-49ab'
    );
  end loop;

  v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, '東7 A-04a', 'member', v_owner);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'true' and v_res->>'boothId' = v_booth_upper_a::text
      and v_res->>'boothCode' = 'A-04a' and v_res->>'hallName' = '東7',
    'tweet_ai_match_booth 東7 A-04a -> A-04a (東7)'
  );

  v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, '西め-12b', 'member', v_owner);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'true' and v_res->>'boothId' = v_booth_me12b::text
      and v_res->>'boothCode' = 'め-12b' and v_res->>'hallName' = '西12',
    'tweet_ai_match_booth 西め-12b -> め-12b (西12)'
  );

  v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, '東-01', 'member', v_owner);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'true' and v_res->>'boothId' = v_booth_dir_prefix::text
      and v_res->>'boothCode' = '東-01' and v_res->>'hallName' = '特別館',
    'tweet_ai_match_booth preserves legitimate direction-kanji prefix 東-01'
  );

  -- Homoglyph candidate rescue & circle reverse lookup
  v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, '東人-04a', 'member', v_owner);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'false'
      and jsonb_array_length(coalesce(v_res->'candidates', '[]'::jsonb)) between 1 and 3
      and pg_temp.has_candidate(v_res, v_booth_upper_a, 'A-04a', '東7'),
    'tweet_ai_match_booth 東人-04a rescues A-04a (東7) in candidates without silent mutation'
  );

  v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, 'ツ-12a', 'member', v_owner);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'false'
      and pg_temp.has_candidate(v_res, v_booth_si12a, 'シ-12a', '東123'),
    'tweet_ai_match_booth ツ-12a rescues katakana homoglyph シ-12a (東123) in candidates'
  );

  v_res := public.tweet_ai_match_booth(v_team, v_ev, null, v_day1, null, 'member', v_owner, '70年式悠久機関');
  perform pg_temp.check_j1(
    (v_res->>'matched' = 'true' and v_res->>'boothId' = v_booth_upper_a::text)
      or pg_temp.has_candidate(v_res, v_booth_upper_a, 'A-04a', '東7'),
    'tweet_ai_match_booth circle reverse lookup finds 70年式悠久機関 -> A-04a'
  );

  reset role;

  -- 3B. authenticated member checks via public.ai_copilot_lookup_booth
  perform pg_temp.actor_j1(v_owner);
  set local role authenticated;

  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, null, 'A-04A', null);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'true' and v_res#>>'{match,boothId}' = v_booth_upper_a::text
      and v_res#>>'{match,boothCode}' = 'A-04a' and v_res#>>'{match,hallName}' = '東7',
    'ai_copilot_lookup_booth A-04A -> A-04a'
  );

  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, null, 'a-04B', null);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'true' and v_res#>>'{match,boothId}' = v_booth_lower_b::text
      and v_res#>>'{match,boothCode}' = 'a-04b' and v_res#>>'{match,hallName}' = '西12',
    'ai_copilot_lookup_booth a-04B -> a-04b (prefix case preserved)'
  );

  foreach v_code in array array['ア49AB', 'ア-49a・b', 'ア49a/b', '東ア-49ab', '東地区“ア”49ab'] loop
    v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, null, v_code, null);
    perform pg_temp.check_j1(
      v_res->>'matched' = 'true'
        and v_res#>>'{match,boothId}' = v_booth_a49a::text
        and v_res#>>'{match,joinedBoothId}' = v_booth_a49b::text
        and v_res#>>'{match,boothCode}' = 'ア-49ab'
        and v_res#>>'{match,hallName}' = '東123',
      'ai_copilot_lookup_booth ' || v_code || ' -> ア-49ab'
    );
  end loop;

  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, null, '東7 A-04a', null);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'true' and v_res#>>'{match,boothId}' = v_booth_upper_a::text
      and v_res#>>'{match,boothCode}' = 'A-04a' and v_res#>>'{match,hallName}' = '東7',
    'ai_copilot_lookup_booth 東7 A-04a -> A-04a'
  );

  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, null, '東-01', null);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'true' and v_res#>>'{match,boothId}' = v_booth_dir_prefix::text
      and v_res#>>'{match,boothCode}' = '東-01' and v_res#>>'{match,hallName}' = '特別館',
    'ai_copilot_lookup_booth preserves legitimate prefix 東-01'
  );

  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, null, '東人-04a', null);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'false'
      and jsonb_array_length(coalesce(v_res->'candidates', '[]'::jsonb)) between 1 and 3
      and pg_temp.has_candidate(v_res, v_booth_upper_a, 'A-04a', '東7'),
    'ai_copilot_lookup_booth 東人-04a rescues A-04a candidate in 東7'
  );

  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, null, 'ツ-12a', null);
  perform pg_temp.check_j1(
    v_res->>'matched' = 'false'
      and pg_temp.has_candidate(v_res, v_booth_si12a, 'シ-12a', '東123'),
    'ai_copilot_lookup_booth ツ-12a rescues シ-12a candidate'
  );

  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, null, '', '70年式悠久機関');
  perform pg_temp.check_j1(
    (v_res->>'matched' = 'true' and v_res#>>'{match,boothId}' = v_booth_upper_a::text)
      or pg_temp.has_candidate(v_res, v_booth_upper_a, 'A-04a', '東7'),
    'ai_copilot_lookup_booth circle reverse lookup finds 70年式悠久機関 -> A-04a'
  );

  -- Duplicate codes in two halls on one day and namesakes on different days are candidates only.
  foreach v_code in array array['Ｑ－１０Ａ', 'Q-10b', 'Q10A/B'] loop
    v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, null, v_code, null);
    perform pg_temp.check_j1(v_res->>'matched' = 'false' and jsonb_array_length(v_res->'candidates') = 2
      and (select count(distinct c->>'hallId') = 2 and bool_and(c->>'eventDay' = v_day1::text)
        from jsonb_array_elements(v_res->'candidates') c), 'Ambiguous day-one booth ' || v_code);
  end loop;
  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, null, null, null, 'Common Circle');
  perform pg_temp.check_j1(v_res->>'matched' = 'false' and
    (select count(distinct c->>'eventDay') = 2 from jsonb_array_elements(v_res->'candidates') c),
    'Namesake circles on separate days must not be auto-bound');
  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, '東7', 'Q-10ab', null);
  perform pg_temp.check_j1(v_res#>>'{match,hallId}' = v_hall_e7::text and v_res#>>'{match,joinedBoothId}' is not null,
    'Explicit hall and day disambiguate a joined booth');

  -- Verify-bar edits can carry an old selected day or hall alongside a newly pasted booth code.
  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, '東7', '2日目 Q-10a', null);
  perform pg_temp.check_j1(v_res->>'matched' = 'false', 'Conflicting day tag must not silently select day one');
  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, '東123', '東7 Q-10a', null);
  perform pg_temp.check_j1(v_res->>'matched' = 'false', 'Conflicting hall tag must not silently select 東123');

  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day1, '東123', '1日目 東2 Q-10a', null);
  perform pg_temp.check_j1(v_res#>>'{match,hallId}' = v_hall_e123::text, 'Combined hall accepts 東2 for 東123');

  -- A multi-digit hall is not a combined hall like 東123 or 西12.
  reset role;
  update public.halls set name = '東10' where id = v_hall_e7;
  set local role authenticated;
  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, v_day2, '東1', 'C-09', null);
  perform pg_temp.check_j1(v_res->>'matched' = 'false', '東1 must not bind a booth in 東10');

  -- Day-member isolation: v_day_runner cannot see day 2 booths or circles
  perform pg_temp.actor_j1(v_day_runner);
  v_res := public.ai_copilot_lookup_booth(v_team, v_ev, null, null, 'C-09', '二日目限定サークル');
  perform pg_temp.check_j1(
    v_res->>'matched' = 'false' and jsonb_array_length(coalesce(v_res->'candidates', '[]'::jsonb)) = 0,
    'day-restricted member cannot see unauthorized day booths or circles'
  );

  -- Non-member access denied (42501)
  perform pg_temp.actor_j1(v_outsider);
  perform pg_temp.expect_j1(
    format('select public.ai_copilot_lookup_booth(%L, %L, %L, null, %L, null)', v_team, v_ev, v_day1, 'A-04a'),
    '42501'
  );

  reset role;
  perform pg_temp.actor_j1(null);
end
$verify$;

select 'wave_j1_booth_match_verified' as verification;
rollback;
