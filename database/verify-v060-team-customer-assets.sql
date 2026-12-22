begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';
set local plpgsql.check_asserts = on;
set local time zone 'UTC';

create function pg_temp.expect_err(stmt text, expected text) returns void
language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = expected then return; end if;
    raise exception 'Expected SQLSTATE %, received % (%) for: %', expected, sqlstate, sqlerrm, stmt;
  end;
  raise exception 'Expected SQLSTATE % but succeeded for: %', expected, stmt;
end $$;

create function pg_temp.set_actor(actor uuid, anonymous boolean default false) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(actor::text, ''), true);
  perform set_config('request.jwt.claims', case when actor is null
    then '{"role":"anon"}'
    else jsonb_build_object('sub', actor, 'role', 'authenticated', 'is_anonymous', anonymous)::text
  end, true);
end $$;

-- 1. Security metadata, RLS, table ACLs, and function privilege hygiene
do $$
declare
  f record;
  body text;
begin
  assert (
    select c.relrowsecurity
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where (n.nspname, c.relname) = ('public', 'team_customer_presets')
  ), 'public.team_customer_presets must have RLS enabled';

  assert (
    select c.relrowsecurity
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where (n.nspname, c.relname) = ('private', 'team_customer_preset_states')
  ), 'private.team_customer_preset_states must have RLS enabled';

  assert not has_table_privilege('anon', 'public.team_customer_presets', 'select')
    and not has_table_privilege('anon', 'public.team_customer_presets', 'insert')
    and not has_table_privilege('anon', 'public.team_customer_presets', 'update')
    and not has_table_privilege('anon', 'public.team_customer_presets', 'delete')
    and not has_table_privilege('anon', 'public.team_customer_presets', 'truncate')
    and not has_table_privilege('authenticated', 'public.team_customer_presets', 'truncate')
    and not has_table_privilege('authenticated', 'public.team_customer_presets', 'references')
    and not has_table_privilege('authenticated', 'public.team_customer_presets', 'trigger')
    and has_table_privilege('authenticated', 'public.team_customer_presets', 'select')
    and has_table_privilege('authenticated', 'public.team_customer_presets', 'delete')
    and has_column_privilege('authenticated', 'public.team_customer_presets', 'display_name', 'insert')
    and has_column_privilege('authenticated', 'public.team_customer_presets', 'display_name', 'update')
    and not has_column_privilege('authenticated', 'public.team_customer_presets', 'team_id', 'update')
    and not has_column_privilege('authenticated', 'public.team_customer_presets', 'id', 'update'),
    'Table/column ACL mismatch on public.team_customer_presets';

  assert not has_table_privilege('anon', 'private.team_customer_preset_states', 'select')
    and not has_table_privilege('authenticated', 'private.team_customer_preset_states', 'select')
    and not has_table_privilege('authenticated', 'private.team_customer_preset_states', 'insert'),
    'Direct access must be revoked on private.team_customer_preset_states';

  assert exists (
    select 1 from pg_policies
    where (schemaname, tablename, policyname) = ('private', 'team_customer_preset_states', 'deny_clients')
      and cmd = 'ALL' and roles @> array['anon', 'authenticated']::name[]
      and qual = 'false' and with_check = 'false'
  ), 'private.team_customer_preset_states must have deny_clients policy';

  for f in select * from (values
    ('public.list_team_customer_presets(uuid)', true, 's', false, true),
    ('public.save_team_customer_presets(uuid,uuid,integer,jsonb)', true, 'v', false, true),
    ('private.task_entry_catalog_customers(uuid,uuid,boolean,boolean,boolean,date[])', false, 's', false, false),
    ('private.task_entry_catalog(uuid,uuid)', true, 's', false, true),
    ('public.task_entry_catalog_sparse(uuid,uuid)', true, 's', false, true)
  ) as funcs(signature, definer, volatility, allow_anon, allow_authenticated) loop
    assert (
      select p.prosecdef = f.definer
        and p.provolatile::text = f.volatility
        and p.proconfig = array['search_path=""']
        and not exists (
          select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        )
      from pg_proc p where p.oid = f.signature::regprocedure
    ), 'Security metadata mismatch for ' || f.signature;
    assert has_function_privilege('anon', f.signature, 'execute') = f.allow_anon
      and has_function_privilege('authenticated', f.signature, 'execute') = f.allow_authenticated
      and not has_function_privilege('service_role', f.signature, 'execute'),
      'Privilege mismatch for ' || f.signature;
  end loop;

  select prosrc into strict body from pg_proc where oid = 'private.task_entry_catalog(uuid,uuid)'::regprocedure;
  assert body !~* 'template_snapshot', 'private.task_entry_catalog must not read template_snapshot';
  select prosrc into strict body from pg_proc where oid = 'public.task_entry_catalog_sparse(uuid,uuid)'::regprocedure;
  assert body !~* 'template_snapshot', 'public.task_entry_catalog_sparse must not read template_snapshot';
end $$;

-- 2. End-to-end RLS, RPC CRUD, Cross-Event Isolation, Delete Safety, and Backward Compatibility
do $$
declare
  team_a uuid := gen_random_uuid();
  team_b uuid := gen_random_uuid();
  ev_a1 uuid := gen_random_uuid();
  ev_a2 uuid := gen_random_uuid();
  ev_b1 uuid := gen_random_uuid();
  owner_a uuid := gen_random_uuid();
  admin_a uuid := gen_random_uuid();
  member_a uuid := gen_random_uuid();
  legacy_guest_a uuid := gen_random_uuid();
  event_guest_a uuid := gen_random_uuid();
  event_guest_lead_a uuid := gen_random_uuid();
  day_guest_a uuid := gen_random_uuid();
  revoked_admin_a uuid := gen_random_uuid();
  owner_b uuid := gen_random_uuid();
  dual_admin uuid := gen_random_uuid();
  anon_u uuid := gen_random_uuid();
  non_admin uuid;
  unauth_reader uuid;

  venue_a uuid := gen_random_uuid();
  hall_a uuid := gen_random_uuid();
  tpl_a uuid := gen_random_uuid();
  venue_b uuid := gen_random_uuid();
  hall_b uuid := gen_random_uuid();
  tpl_b uuid := gen_random_uuid();
  day1 date := date '2099-12-29';
  day2 date := date '2099-12-30';
  map_file constant jsonb := '{"format":"stallrun.map-template.v1","name":"Asset Test","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"c1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]}';
  map_a1_d1 uuid;
  map_a1_d2 uuid;
  map_a2_d1 uuid;
  map_b1_d1 uuid;
  booth_a1_d1 uuid;
  booth_a1_d2 uuid;
  booth_a2_d1 uuid;
  booth_b1_d1 uuid;

  direct_a_id uuid;
  direct_b_id uuid;
  cnt integer;
  res jsonb;
  op1 uuid := gen_random_uuid();
  op2 uuid := gen_random_uuid();
  p1_id uuid;
  p2_id uuid;
  p3_id uuid;
  preset_b_id uuid;
  bulk_presets jsonb;
  rev integer;

  task_vip1 uuid := gen_random_uuid();
  task_adhoc uuid := gen_random_uuid();
  task_day2 uuid := gen_random_uuid();
  demand_vip1 uuid := gen_random_uuid();
  orphan_cust uuid := gen_random_uuid();
  cat_full jsonb;
  cat_sparse jsonb;
  rec_report jsonb;
  rec_line jsonb;
  adhoc_cust_id uuid;
  rename_res jsonb;
begin
  insert into auth.users(id, is_anonymous)
    select id, id = anon_u from unnest(array[
      owner_a, admin_a, member_a, legacy_guest_a, event_guest_a,
      event_guest_lead_a, day_guest_a, revoked_admin_a, owner_b, dual_admin, anon_u
    ]) id;

  insert into public.teams(id, name, created_by) values
    (team_a, 'Customer Asset Team A', owner_a),
    (team_b, 'Customer Asset Team B', owner_b);

  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (team_a, owner_a, 'owner', 'member', 'active', 'Owner A'),
    (team_a, admin_a, 'admin', 'member', 'active', 'Admin A'),
    (team_a, member_a, 'member', 'member', 'active', 'Member A'),
    (team_a, legacy_guest_a, 'guest', 'member', 'active', 'Legacy Guest A'),
    (team_a, event_guest_a, 'member', 'event_guest', 'active', 'Event Guest A'),
    (team_a, event_guest_lead_a, 'member', 'event_guest', 'active', 'Event Guest Lead A'),
    (team_a, day_guest_a, 'member', 'event_guest', 'active', 'Day Guest A'),
    (team_a, revoked_admin_a, 'admin', 'member', 'revoked', 'Revoked Admin A'),
    (team_a, dual_admin, 'admin', 'member', 'active', 'Dual Admin'),
    (team_b, owner_b, 'owner', 'member', 'active', 'Owner B'),
    (team_b, dual_admin, 'admin', 'member', 'active', 'Dual Admin');

  insert into public.events(id, team_id, name, membership_mode) values
    (ev_a1, team_a, 'Team A Event 1', 'selected'),
    (ev_a2, team_a, 'Team A Event 2', 'selected'),
    (ev_b1, team_b, 'Team B Event 1', 'selected');

  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (team_a, ev_a1, owner_a, 'owner', 'active'),
    (team_a, ev_a1, admin_a, 'lead', 'active'),
    (team_a, ev_a1, member_a, 'runner', 'active'),
    (team_a, ev_a1, event_guest_a, 'runner', 'active'),
    (team_a, ev_a1, event_guest_lead_a, 'lead', 'active'),
    (team_a, ev_a2, owner_a, 'owner', 'active'),
    (team_a, ev_a2, admin_a, 'lead', 'active'),
    (team_b, ev_b1, owner_b, 'owner', 'active');

  insert into public.venues(id, team_id, name) values
    (venue_a, team_a, 'Venue A'),
    (venue_b, team_b, 'Venue B');
  insert into public.halls(id, team_id, venue_id, name) values
    (hall_a, team_a, venue_a, 'Hall A'),
    (hall_b, team_b, venue_b, 'Hall B');

  -- Pre-existing unattached demand_customers row must NEVER leak into event catalogs
  insert into private.demand_customers(id, team_id, source_system, customer_ref, display_name)
    values (orphan_cust, team_a, 'external.legacy', 'orphan-1', 'Orphan Legacy Customer');

  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  perform public.set_event_days(team_a, ev_a1, array[day1, day2], 0);
  perform public.set_event_days(team_a, ev_a2, array[day1], 0);
  perform public.save_map_draft(team_a, null, tpl_a, 0, map_file,
    jsonb_build_object('venueId', venue_a, 'venueName', 'Venue A', 'hallId', hall_a, 'hallName', 'Hall A'),
    null, gen_random_uuid());
  map_a1_d1 := (public.apply_activity_map_for_day(team_a, ev_a1, hall_a, tpl_a, 1, 0, gen_random_uuid(), day1)->>'published_map_id')::uuid;
  map_a1_d2 := (public.apply_activity_map_for_day(team_a, ev_a1, hall_a, tpl_a, 1, 0, gen_random_uuid(), day2)->>'published_map_id')::uuid;
  map_a2_d1 := (public.apply_activity_map_for_day(team_a, ev_a2, hall_a, tpl_a, 1, 0, gen_random_uuid(), day1)->>'published_map_id')::uuid;

  perform pg_temp.set_actor(owner_b);
  perform public.set_event_days(team_b, ev_b1, array[day1], 0);
  perform public.save_map_draft(team_b, null, tpl_b, 0, map_file,
    jsonb_build_object('venueId', venue_b, 'venueName', 'Venue B', 'hallId', hall_b, 'hallName', 'Hall B'),
    null, gen_random_uuid());
  map_b1_d1 := (public.apply_activity_map_for_day(team_b, ev_b1, hall_b, tpl_b, 1, 0, gen_random_uuid(), day1)->>'published_map_id')::uuid;
  reset role;

  insert into private.event_day_members(team_id, event_id, user_id, day, active)
    values (team_a, ev_a1, day_guest_a, day1, true);

  select id into strict booth_a1_d1 from public.event_booths where event_map_id = map_a1_d1;
  select id into strict booth_a1_d2 from public.event_booths where event_map_id = map_a1_d2;
  select id into strict booth_a2_d1 from public.event_booths where event_map_id = map_a2_d1;
  select id into strict booth_b1_d1 from public.event_booths where event_map_id = map_b1_d1;

  -- =========================================================================
  -- A. Direct RLS & constraint checks on public.team_customer_presets
  -- =========================================================================
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  insert into public.team_customer_presets(team_id, display_name, sort_order, created_by, updated_by)
    values (team_a, 'Direct Preset A', 0, owner_a, owner_a)
    returning id into direct_a_id;

  -- CHECK constraints reject untrimmed, empty, control chars, >200 chars, negative sort_order
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, '''', 1)', team_a), '23514');
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, '' LeadSpace'', 1)', team_a), '23514');
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, U&''\3000Wide'', 1)', team_a), '23514');
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, E''Bad\nLine'', 1)', team_a), '23514');
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, repeat(''a'', 201), 1)', team_a), '23514');
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, ''NegOrder'', -1)', team_a), '23514');
  -- Case-insensitive uniqueness within team
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, ''direct preset a'', 1)', team_a), '23505');

  -- Admin can update direct row
  perform pg_temp.set_actor(admin_a);
  update public.team_customer_presets set display_name = 'Direct Preset A Renamed' where id = direct_a_id;
  get diagnostics cnt = row_count;
  assert cnt = 1, 'Admin must be able to update own team preset via RLS';

  -- Member and legacy guest can SELECT, cannot INSERT/UPDATE/DELETE
  foreach non_admin in array array[member_a, legacy_guest_a] loop
    perform pg_temp.set_actor(non_admin);
    select count(*) into cnt from public.team_customer_presets where team_id = team_a;
    assert cnt = 1, 'Formal member must see own team presets via RLS';
    perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, ''Nope'', 9)', team_a), '42501');
    update public.team_customer_presets set display_name = 'Tampered' where id = direct_a_id;
    get diagnostics cnt = row_count;
    assert cnt = 0, 'Formal non-admin must not update presets via RLS';
    delete from public.team_customer_presets where id = direct_a_id;
    get diagnostics cnt = row_count;
    assert cnt = 0, 'Formal non-admin must not delete presets via RLS';
  end loop;

  -- Team B inserts its own preset; cross-team RLS must be strictly isolated
  perform pg_temp.set_actor(owner_b);
  insert into public.team_customer_presets(team_id, display_name, sort_order, created_by, updated_by)
    values (team_b, 'Team B Secret Client', 0, owner_b, owner_b)
    returning id into direct_b_id;

  -- Unauthorized actors (cross-team owner_b, event/day guests, revoked admin, anonymous JWT) see 0 Team A rows and cannot write
  foreach unauth_reader in array array[owner_b, event_guest_a, event_guest_lead_a, day_guest_a, revoked_admin_a] loop
    perform pg_temp.set_actor(unauth_reader);
    select count(*) into cnt from public.team_customer_presets where team_id = team_a;
    assert cnt = 0, 'Unauthorized actor saw Team A presets via RLS';
    perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, ''Intrude'', 9)', team_a), '42501');
    update public.team_customer_presets set display_name = 'Hijack' where id = direct_a_id;
    get diagnostics cnt = row_count;
    assert cnt = 0, 'Unauthorized actor updated Team A preset via RLS';
    delete from public.team_customer_presets where id = direct_a_id;
    get diagnostics cnt = row_count;
    assert cnt = 0, 'Unauthorized actor deleted Team A preset via RLS';
  end loop;

  -- Team B owner and dual-team admin cannot reassign Team B's row to Team A (immutable team_id & column ACL)
  perform pg_temp.set_actor(owner_b);
  perform pg_temp.expect_err(format('update public.team_customer_presets set team_id = %L where id = %L', team_a, direct_b_id), '42501');
  perform pg_temp.set_actor(dual_admin);
  perform pg_temp.expect_err(format('update public.team_customer_presets set team_id = %L where id = %L', team_a, direct_b_id), '42501');

  -- Anonymous JWT (both anonymous user and authorized member carrying is_anonymous=true claim) cannot select or write
  perform pg_temp.set_actor(anon_u, true);
  select count(*) into cnt from public.team_customer_presets;
  assert cnt = 0, 'Anonymous JWT saw team presets';
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, ''Anon'', 0)', team_a), '42501');
  perform pg_temp.set_actor(owner_a, true);
  select count(*) into cnt from public.team_customer_presets;
  assert cnt = 0, 'Owner with is_anonymous=true JWT saw team presets';
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, ''AnonOwner'', 0)', team_a), '42501');

  -- Direct writes must increment revision cleanly (INSERT=1, UPDATE=2, DELETE=3) and enforce 200 cap
  perform pg_temp.set_actor(owner_a);
  select count(*) into cnt from public.team_customer_presets where team_id = team_b;
  assert cnt = 0, 'Team A owner saw Team B presets via RLS';
  assert (public.list_team_customer_presets(team_a)->>'revision')::integer = 2,
    'Expected revision=2 after direct INSERT + UPDATE';
  delete from public.team_customer_presets where id = direct_a_id;
  get diagnostics cnt = row_count;
  assert cnt = 1;
  assert (public.list_team_customer_presets(team_a)->>'revision')::integer = 3,
    'Expected revision=3 after direct DELETE';

  -- Direct insert cap check (200 allowed, 201st rejected with 23514) inside isolated savepoint
  insert into public.team_customer_presets(team_id, display_name, sort_order)
    select team_a, 'Cap-' || g, g from generate_series(1, 200) g;
  perform pg_temp.expect_err(format('insert into public.team_customer_presets(team_id,display_name,sort_order) values (%L, ''Cap-201'', 201)', team_a), '23514');
  delete from public.team_customer_presets where team_id = team_a;

  -- =========================================================================
  -- B. RPC RBAC, Validation, Idempotency, PT409 Concurrency, Rename/Swap/Reorder
  -- =========================================================================
  perform pg_temp.set_actor(owner_b);
  res := public.list_team_customer_presets(team_b);
  assert (res->>'canManage')::boolean = true and jsonb_array_length(res->'presets') = 1;
  preset_b_id := (res#>>'{presets,0,id}')::uuid;

  perform pg_temp.set_actor(member_a);
  res := public.list_team_customer_presets(team_a);
  assert (res->>'canManage')::boolean = false and jsonb_array_length(res->'presets') = 0;

  foreach unauth_reader in array array[owner_b, event_guest_a, event_guest_lead_a, day_guest_a, revoked_admin_a] loop
    perform pg_temp.set_actor(unauth_reader);
    perform pg_temp.expect_err(format('select public.list_team_customer_presets(%L)', team_a), '42501');
  end loop;
  perform pg_temp.set_actor(anon_u, true);
  perform pg_temp.expect_err(format('select public.list_team_customer_presets(%L)', team_a), '42501');

  foreach non_admin in array array[member_a, legacy_guest_a, event_guest_a, event_guest_lead_a, day_guest_a, revoked_admin_a, owner_b] loop
    perform pg_temp.set_actor(non_admin);
    perform pg_temp.expect_err(format(
      'select public.save_team_customer_presets(%L, %L, 0, %L::jsonb)',
      team_a, gen_random_uuid(), '[{"displayName":"Blocked"}]'
    ), '42501');
  end loop;
  perform pg_temp.set_actor(anon_u, true);
  perform pg_temp.expect_err(format(
    'select public.save_team_customer_presets(%L, %L, 0, %L::jsonb)',
    team_a, gen_random_uuid(), '[]'
  ), '42501');

  -- Owner reads current revision (bumped by direct RLS writes above) and saves presets
  perform pg_temp.set_actor(owner_a);
  res := public.list_team_customer_presets(team_a);
  rev := (res->>'revision')::integer;
  assert (res->>'canManage')::boolean = true and rev >= 0;

  -- Stale revision must raise PT409 (never 40001)
  perform pg_temp.expect_err(format(
    'select public.save_team_customer_presets(%L, %L, %s, %L::jsonb)',
    team_a, gen_random_uuid(), rev + 99, '[{"displayName":"Stale"}]'
  ), 'PT409');

  -- Reject cross-team ID
  perform pg_temp.expect_err(format(
    'select public.save_team_customer_presets(%L, %L, %s, %L::jsonb)',
    team_a, gen_random_uuid(), rev,
    jsonb_build_array(jsonb_build_object('id', preset_b_id, 'displayName', 'Stolen'))::text
  ), '22023');

  -- Reject case-insensitive duplicate within payload
  perform pg_temp.expect_err(format(
    'select public.save_team_customer_presets(%L, %L, %s, %L::jsonb)',
    team_a, gen_random_uuid(), rev, '[{"displayName":"Alice"},{"displayName":"  alice  "}]'
  ), '23505');

  -- Reject invalid names and >200 cap
  perform pg_temp.expect_err(format(
    'select public.save_team_customer_presets(%L, %L, %s, %L::jsonb)',
    team_a, gen_random_uuid(), rev, '[{"displayName":"   "}]'
  ), '22023');
  perform pg_temp.expect_err(format(
    'select public.save_team_customer_presets(%L, %L, %s, %L::jsonb)',
    team_a, gen_random_uuid(), rev, jsonb_build_array(jsonb_build_object('displayName', E'Bad\tName'))::text
  ), '22023');
  select jsonb_agg(jsonb_build_object('displayName', 'Bulk ' || g)) into bulk_presets from generate_series(1, 201) g;
  perform pg_temp.expect_err(format(
    'select public.save_team_customer_presets(%L, %L, %s, %L::jsonb)',
    team_a, gen_random_uuid(), rev, bulk_presets::text
  ), '23514');

  -- Valid 200-item UTF-8 collection (long multibyte CJK names) must round-trip cleanly without hitting byte cap
  select jsonb_agg(jsonb_build_object('displayName', repeat('客', 180) || lpad(g::text, 3, '0'))) into bulk_presets from generate_series(1, 200) g;
  res := public.save_team_customer_presets(team_a, gen_random_uuid(), rev, bulk_presets);
  assert (res->>'revision')::integer = rev + 1 and jsonb_array_length(res->'presets') = 200,
    '200-item multibyte UTF-8 preset batch must succeed';
  rev := rev + 1;

  -- Valid save with trimming + ordering (replaces bulk batch)
  res := public.save_team_customer_presets(team_a, op1, rev, jsonb_build_array(
    jsonb_build_object('displayName', '  TeamVIP-Z  '),
    jsonb_build_object('displayName', 'TeamVIP-A'),
    jsonb_build_object('displayName', 'TeamVIP-M')
  ));
  assert (res->>'revision')::integer = rev + 1
    and jsonb_array_length(res->'presets') = 3
    and res#>>'{presets,0,displayName}' = 'TeamVIP-Z'
    and res#>>'{presets,1,displayName}' = 'TeamVIP-A'
    and res#>>'{presets,2,displayName}' = 'TeamVIP-M',
    'Unexpected initial save payload: ' || res::text;
  p1_id := (res#>>'{presets,0,id}')::uuid;
  p2_id := (res#>>'{presets,1,id}')::uuid;
  p3_id := (res#>>'{presets,2,id}')::uuid;

  -- Idempotent replay succeeds; reused op1 with different payload raises 23505
  assert public.save_team_customer_presets(team_a, op1, rev, jsonb_build_array(
    jsonb_build_object('displayName', 'TeamVIP-Z'),
    jsonb_build_object('displayName', 'TeamVIP-A'),
    jsonb_build_object('displayName', 'TeamVIP-M')
  )) = res, 'Idempotent replay must return identical snapshot';
  perform pg_temp.expect_err(format(
    'select public.save_team_customer_presets(%L, %L, %s, %L::jsonb)',
    team_a, op1, rev, '[{"displayName":"Different"}]'
  ), '23505');

  -- Admin renames + swaps names & reorders in one atomic batch, preserving IDs
  perform pg_temp.set_actor(admin_a);
  rev := rev + 1;
  res := public.save_team_customer_presets(team_a, op2, rev, jsonb_build_array(
    jsonb_build_object('id', p2_id, 'displayName', 'TeamVIP-Z'),
    jsonb_build_object('id', p1_id, 'displayName', 'TeamVIP-A')
  ));
  assert (res->>'revision')::integer = rev + 1
    and jsonb_array_length(res->'presets') = 2
    and res#>>'{presets,0,id}' = p2_id::text and res#>>'{presets,0,displayName}' = 'TeamVIP-Z'
    and res#>>'{presets,1,id}' = p1_id::text and res#>>'{presets,1,displayName}' = 'TeamVIP-A',
    'Swap/reorder/delete batch mismatch: ' || res::text;
  rev := rev + 1;

  -- =========================================================================
  -- C. Cross-Event Isolation & Team Global Asset Visibility
  -- =========================================================================
  perform pg_temp.set_actor(owner_a);

  -- Event A1 adds:
  -- 1) Team global preset customer 'TeamVIP-Z' (with price 1000 * 2)
  -- 2) Event-local ad-hoc customer 'EventA-Only'
  -- 3) Day 2 event-local customer 'EventA-Day2-Only'
  -- 4) Active portal link customer 'EventA-PortalOnly' (0 tasks)
  perform public.task_entry_add(team_a, ev_a1, demand_vip1, jsonb_build_object(
    'boothId', booth_a1_d1,
    'customerName', 'TeamVIP-Z',
    'priority', 'high',
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', task_vip1, 'name', 'VIP Book', 'quantity', 2,
      'referenceUnitPriceMinor', 1000, 'maxUnitPriceMinor', 1200, 'images', '[]'::jsonb
    ))
  ));
  perform public.task_entry_add(team_a, ev_a1, gen_random_uuid(), jsonb_build_object(
    'boothId', booth_a1_d1,
    'customerName', 'EventA-Only',
    'priority', 'normal',
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', task_adhoc, 'name', 'AdHoc Book', 'quantity', 1,
      'referenceUnitPriceMinor', 500, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb
    ))
  ));
  perform public.task_entry_add(team_a, ev_a1, gen_random_uuid(), jsonb_build_object(
    'boothId', booth_a1_d2,
    'customerName', 'EventA-Day2-Only',
    'priority', 'normal',
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', task_day2, 'name', 'Day2 Book', 'quantity', 1,
      'referenceUnitPriceMinor', 600, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb
    ))
  ));
  perform public.create_customer_portal_link(team_a, ev_a1, gen_random_uuid(), null, 'EventA-PortalOnly');
  -- Also create an expired taskless portal link in Event A1; it must NOT show up in task entry catalogs
  res := public.create_customer_portal_link(team_a, ev_a1, gen_random_uuid(), null, 'EventA-ExpiredPortal');
  reset role;
  update private.customer_portal_links
    set expires_at = clock_timestamp() - interval '1 hour'
    where id = (res#>>'{link,linkId}')::uuid;
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);

  -- Record purchase for TeamVIP-Z in Event A1 so bill/reconciliation exists
  perform public.field_command(team_a, ev_a1, gen_random_uuid(), jsonb_build_object(
    'type', 'record', 'taskId', task_vip1, 'version', '1',
    'quantity', 2, 'unitPriceMinor', 1000, 'resultStatus', 'purchased', 'note', 'Paid VIP'
  ));

  -- 1) Event A1 manager sees: Team presets UNION Event A1 customers; NO orphan; NO Team B
  cat_full := public.task_entry_catalog(team_a, ev_a1);
  cat_sparse := public.task_entry_catalog_sparse(team_a, ev_a1);
  assert (cat_sparse - 'halls') = (cat_full - 'halls'),
    format('Sparse vs full parity mismatch in Event A1: sparse=%s full=%s', cat_sparse - 'halls', cat_full - 'halls');
  assert cat_full->'teamCustomers' = '["TeamVIP-Z","TeamVIP-A"]'::jsonb,
    'Event A1 teamCustomers must preserve sort_order: ' || (cat_full->'teamCustomers')::text;
  assert (cat_full->'customers' ?& array['TeamVIP-Z', 'TeamVIP-A', 'EventA-Only', 'EventA-Day2-Only', 'EventA-PortalOnly'])
    and jsonb_array_length(cat_full->'customers') = 5
    and not (cat_full->'customers' ? 'EventA-ExpiredPortal')
    and not (cat_full->'customers' ? 'Orphan Legacy Customer')
    and not (cat_full->'customers' ? 'Team B Secret Client'),
    'Event A1 customers mismatch: ' || (cat_full->'customers')::text;

  -- 2) Event A2 manager sees ONLY Team presets! Event A1's ad-hoc / day2 / portal / orphan customers NEVER leak!
  cat_full := public.task_entry_catalog(team_a, ev_a2);
  cat_sparse := public.task_entry_catalog_sparse(team_a, ev_a2);
  assert (cat_sparse - 'halls') = (cat_full - 'halls'),
    'Sparse vs full parity mismatch in Event A2';
  assert cat_full->'teamCustomers' = '["TeamVIP-Z","TeamVIP-A"]'::jsonb
    and cat_full->'customers' = '["TeamVIP-A","TeamVIP-Z"]'::jsonb
    and not (cat_full->'customers' ? 'EventA-Only')
    and not (cat_full->'customers' ? 'EventA-Day2-Only')
    and not (cat_full->'customers' ? 'EventA-PortalOnly')
    and not (cat_full->'customers' ? 'Orphan Legacy Customer'),
    'Event A2 leaked Event A1 or orphan customers: ' || (cat_full->'customers')::text;

  -- 3) Event B1 manager sees ONLY Team B preset ('Team B Secret Client'), zero Team A leakage
  perform pg_temp.set_actor(owner_b);
  cat_sparse := public.task_entry_catalog_sparse(team_b, ev_b1);
  assert cat_sparse->'teamCustomers' = '["Team B Secret Client"]'::jsonb
    and cat_sparse->'customers' = '["Team B Secret Client"]'::jsonb,
    'Team B catalog mismatch: ' || (cat_sparse - 'halls')::text;

  -- 4) Event Guest Lead in Event A1 sees Event A1 customers (tasks + portal links), NOT unused team preset 'TeamVIP-A'
  perform pg_temp.set_actor(event_guest_lead_a);
  cat_full := public.task_entry_catalog(team_a, ev_a1);
  cat_sparse := public.task_entry_catalog_sparse(team_a, ev_a1);
  assert (cat_sparse - 'halls') = (cat_full - 'halls');
  assert cat_full->'teamCustomers' = '[]'::jsonb
    and (cat_full->'customers' ?& array['TeamVIP-Z', 'EventA-Only', 'EventA-Day2-Only', 'EventA-PortalOnly'])
    and not (cat_full->'customers' ? 'TeamVIP-A'),
    'Event guest lead must not receive unused team presets: ' || (cat_full - 'halls')::text;

  -- 5) Day Guest (Day 1 only) sees ONLY Day 1 task customers (NO Day 2, NO portal-only, NO unused team presets)
  perform pg_temp.set_actor(day_guest_a);
  cat_full := public.task_entry_catalog(team_a, ev_a1);
  cat_sparse := public.task_entry_catalog_sparse(team_a, ev_a1);
  assert (cat_sparse - 'halls') = (cat_full - 'halls');
  assert cat_full->'teamCustomers' = '[]'::jsonb
    and cat_full->'customers' = '["EventA-Only","TeamVIP-Z"]'::jsonb,
    'Day guest saw out-of-scope customers: ' || (cat_full - 'halls')::text;

  -- =========================================================================
  -- D. Deleting Team Preset Does NOT Break Existing Event Tasks or Bills
  -- =========================================================================
  perform pg_temp.set_actor(admin_a);
  res := public.save_team_customer_presets(team_a, gen_random_uuid(), rev, jsonb_build_array(
    jsonb_build_object('id', p1_id, 'displayName', 'TeamVIP-A')
  ));
  assert res#>>'{presets,0,displayName}' = 'TeamVIP-A' and jsonb_array_length(res->'presets') = 1;

  perform pg_temp.set_actor(owner_a);
  -- Event A1 existing task, demand, and reconciliation bill remain 100% intact
  assert exists (
    select 1 from public.list_demand_tasks(team_a, ev_a1) t
    where t->>'taskId' = task_vip1::text and t->>'customerName' = 'TeamVIP-Z'
      and t->>'customerDemandId' = demand_vip1::text
  ), 'Deleting team preset broke existing Event A1 task or demand!';

  rec_report := public.field_reconciliation_report(team_a, ev_a1, day1);
  select line into strict rec_line
  from jsonb_array_elements(rec_report->'lines') line
  where line->>'taskId' = task_vip1::text;
  assert rec_line->>'customerName' = 'TeamVIP-Z'
    and (rec_line->>'actualMinor')::bigint = 2000,
    'Deleting team preset broke Event A1 reconciliation bill: ' || rec_line::text;

  -- Event A1 catalog STILL retains 'TeamVIP-Z' (active task in Event A1), while teamCustomers only has 'TeamVIP-A'
  cat_sparse := public.task_entry_catalog_sparse(team_a, ev_a1);
  assert cat_sparse->'teamCustomers' = '["TeamVIP-A"]'::jsonb
    and (cat_sparse->'customers' ? 'TeamVIP-Z')
    and (cat_sparse->'customers' ? 'TeamVIP-A'),
    'Event A1 lost active event customer after team preset deletion: ' || (cat_sparse - 'halls')::text;

  -- Event A2 catalog NO LONGER shows deleted 'TeamVIP-Z'
  cat_sparse := public.task_entry_catalog_sparse(team_a, ev_a2);
  assert cat_sparse->'teamCustomers' = '["TeamVIP-A"]'::jsonb
    and cat_sparse->'customers' = '["TeamVIP-A"]'::jsonb
    and not (cat_sparse->'customers' ? 'TeamVIP-Z'),
    'Event A2 still showed deleted team preset: ' || (cat_sparse - 'halls')::text;

  -- =========================================================================
  -- E. Event Customer Rename/Merge Compatibility + Zero Cross-Event Leak
  -- =========================================================================
  reset role;
  select c.id into strict adhoc_cust_id
  from private.demand_customers c
  where c.team_id = team_a and c.display_name = 'EventA-Only';

  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  rename_res := public.execute_event_customer_rename_merge(
    team_a, ev_a1, adhoc_cust_id, 'EventA-Renamed', gen_random_uuid(), false, null
  );
  assert rename_res->>'mode' = 'rename' and rename_res->>'targetName' = 'EventA-Renamed';

  cat_sparse := public.task_entry_catalog_sparse(team_a, ev_a1);
  assert (cat_sparse->'customers' ? 'EventA-Renamed')
    and not (cat_sparse->'customers' ? 'EventA-Only'),
    'Event A1 catalog did not reflect customer rename: ' || (cat_sparse->'customers')::text;

  cat_sparse := public.task_entry_catalog_sparse(team_a, ev_a2);
  assert not (cat_sparse->'customers' ? 'EventA-Renamed')
    and not (cat_sparse->'customers' ? 'EventA-Only'),
    'Event A1 customer rename leaked into Event A2: ' || (cat_sparse->'customers')::text;
end $$;

select 'v060_team_customer_assets_verified' as verification;
rollback;
