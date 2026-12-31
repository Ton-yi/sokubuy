-- Wave K Verification-First Harness:
-- 1. platform_ai_settings allows 'tweet_ai_autofill' feature overrides (4 slots, agnes direct-only, invalid key rejection)
-- 2. public.tweet_ai_resolve_context indexed fast path (< 15 ms on 30k-booth / large activity, exact current prefixes)
-- 3. Public intake mother link & profile scope normalization/validation (dedup ascending, empty array 22023, cross-team rejection)
-- 4. Four Fail-Closed Scope Defenses + instant propagation to already-claimed child links without re-issue
--
-- Safe to run against both local Postgres/PGlite and hosted staging (entire script rolls back).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';
set local plpgsql.check_asserts = on;
set local time zone 'UTC';

create temporary table scope_perf (
  metric text primary key,
  elapsed_ms numeric not null,
  details text
) on commit drop;

create function pg_temp.check_k(ok boolean, label text) returns void
language plpgsql as $$
begin
  if ok is not true then
    raise exception 'Wave K portal-intake-scope verification failed: %', label;
  end if;
end $$;

create function pg_temp.expect_k(stmt text, expected_state text, expected_msg text default null) returns void
language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = expected_state and (expected_msg is null or sqlerrm = expected_msg) then
      return;
    end if;
    raise exception 'Expected SQLSTATE % (%), received % (%) for: %',
      expected_state, expected_msg, sqlstate, sqlerrm, stmt;
  end;
  raise exception 'Expected SQLSTATE % (%) but succeeded for: %', expected_state, expected_msg, stmt;
end $$;

create function pg_temp.expect_k_in(stmt text, expected_states text[]) returns void
language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = any(expected_states) then
      return;
    end if;
    raise exception 'Expected SQLSTATE in %, received % (%) for: %',
      expected_states, sqlstate, sqlerrm, stmt;
  end;
  raise exception 'Expected SQLSTATE in % but succeeded for: %', expected_states, stmt;
end $$;

create function pg_temp.set_actor(u uuid, anonymous boolean default false) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(u::text, ''), true);
  perform set_config(
    'request.jwt.claims',
    case
      when u is null then '{"role":"anon"}'
      else jsonb_build_object('sub', u, 'role', 'authenticated', 'is_anonymous', anonymous)::text
    end,
    true
  );
end $$;

-- ============================================================================
-- 1. Security metadata, least-privilege ACLs, schema columns & static fast-path check
-- ============================================================================
do $sec$
declare
  v_match_count integer;
  v_resolve_src text;
  v_sig text;
  f record;
begin
  -- Required schema columns
  perform pg_temp.check_k(
    exists (
      select 1 from information_schema.columns
      where table_schema = 'private' and table_name = 'customer_portal_intake_links'
        and column_name = 'allowed_event_days' and udt_name = '_date'
    ) and exists (
      select 1 from information_schema.columns
      where table_schema = 'private' and table_name = 'customer_portal_intake_links'
        and column_name = 'allowed_hall_ids' and udt_name = '_uuid'
    ),
    'private.customer_portal_intake_links must define allowed_event_days date[] and allowed_hall_ids uuid[]'
  );

  perform pg_temp.check_k(
    exists (
      select 1 from information_schema.columns
      where table_schema = 'private' and table_name = 'customer_portal_profiles'
        and column_name = 'intake_allowed_event_days' and udt_name = '_date'
    ) and exists (
      select 1 from information_schema.columns
      where table_schema = 'private' and table_name = 'customer_portal_profiles'
        and column_name = 'intake_allowed_hall_ids' and udt_name = '_uuid'
    ),
    'private.customer_portal_profiles must define intake_allowed_event_days date[] and intake_allowed_hall_ids uuid[]'
  );

  -- public.tweet_ai_match_booth must have exactly one non-ambiguous 9-arg overload
  select count(*) into v_match_count
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'tweet_ai_match_booth';
  perform pg_temp.check_k(
    v_match_count = 1
      and to_regprocedure('public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid)') is not null,
    'public.tweet_ai_match_booth must have a single 9-arg overload with trailing p_portal_link_id uuid default null'
  );

  -- public.tweet_ai_resolve_context must NOT expand template_snapshot->'units' via jsonb_array_elements
  select p.prosrc into strict v_resolve_src
  from pg_proc p
  where p.oid = 'public.tweet_ai_resolve_context(text,uuid,uuid,uuid,text)'::regprocedure;
  perform pg_temp.check_k(
    v_resolve_src !~* 'jsonb_array_elements\s*\([^)]*units',
    'public.tweet_ai_resolve_context must not expand template_snapshot->units via jsonb_array_elements'
  );

  -- Private helper ACLs: strictly inaccessible to public/anon/authenticated/service_role
  foreach v_sig in array array[
    'private.customer_portal_effective_scope(private.customer_portal_links)',
    'private.tweet_ai_valid_feature_overrides(jsonb)'
  ] loop
    perform pg_temp.check_k(
      to_regprocedure(v_sig) is not null,
      v_sig || ' must exist'
    );
    perform pg_temp.check_k(
      (
        select p.proconfig = array['search_path=""']
          and not exists (
            select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where a.grantee = 0 and a.privilege_type = 'EXECUTE'
          )
        from pg_proc p where p.oid = v_sig::regprocedure
      )
      and not has_function_privilege('anon', v_sig, 'execute')
      and not has_function_privilege('authenticated', v_sig, 'execute')
      and not has_function_privilege('service_role', v_sig, 'execute'),
      'Private helper ACL/search_path mismatch for ' || v_sig
    );
  end loop;

  -- Every live SECURITY DEFINER from PRs 186–191, plus portal upload and recovery entry points.
  for f in select * from (values
    ('public.ai_copilot_append_reply(uuid,uuid,text,jsonb,jsonb)', true, false, true, false),
    ('public.ai_copilot_list_messages(uuid,integer)', true, false, true, false),
    ('public.ai_copilot_read_workspace_summary(uuid,uuid,boolean)', true, false, true, false),
    ('public.ai_copilot_append_reply_batch(uuid,uuid,integer,text,jsonb,jsonb)', true, false, true, false),
    ('public.ai_copilot_claim_proposal_execution(uuid,uuid,integer,uuid,uuid)', true, false, true, false),
    ('public.ai_copilot_update_proposal_status(uuid,text,jsonb)', true, false, true, false),
    ('public.ai_copilot_commit_batch(jsonb)', true, false, true, false),
    ('public.ai_copilot_lookup_booth(uuid,uuid,date,text,text,text)', true, false, true, false),
    ('private.ai_copilot_reconcile_receipt(private.ai_copilot_messages,uuid,uuid,uuid)', true, false, false, false),
    ('private.ai_copilot_lock_message(uuid,uuid)', true, false, false, false),
    ('private.task_entry_add(uuid,uuid,uuid,jsonb)', true, false, true, false),
    ('private.list_customer_portal_links(uuid,uuid)', true, false, true, false),
    ('private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb)', true, false, true, false),
    ('public.customer_portal_intake_claim(text,uuid,text,text,text)', true, true, true, false),
    ('public.customer_portal_intake_recover_link(text,text,text,text,text)', true, true, true, false),
    ('public.customer_portal_prepare_demand_image_upload(text,text,text,integer,uuid,uuid)', true, false, false, true),
    ('public.portal_catalog_image_prepare_upload(text,text,integer,uuid,uuid)', true, false, false, true),
    ('public.customer_portal_finalize_demand_image_upload(text,uuid)', true, false, false, true),
    ('public.tweet_ai_resolve_context(text,uuid,uuid,uuid,text)', true, false, false, true),
    ('public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid)', true, false, false, true),
    ('public.platform_admin_update_ai_settings(integer,text[],text[],text[],jsonb,jsonb,jsonb)', true, false, true, false),
    ('public.customer_portal_intake_snapshot(text,text)', true, true, true, false),
    ('public.customer_portal_snapshot(text,text)', true, true, true, false),
    ('public.customer_portal_map_booth_dictionary(text,uuid[])', true, true, true, false),
    ('public.customer_portal_add_demand(text,uuid,jsonb)', true, true, true, false),
    ('public.customer_portal_fill_booth_metadata(text,uuid,jsonb)', true, true, true, false)
  ) as funcs(signature, definer, allow_anon, allow_authenticated, allow_service_role) loop
    perform pg_temp.check_k(
      (
        select p.prosecdef = f.definer
          and p.proconfig = array['search_path=""']
          and not exists (
            select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where a.grantee = 0 and a.privilege_type = 'EXECUTE'
          )
        from pg_proc p where p.oid = f.signature::regprocedure
      ),
      'Security definer / search_path / PUBLIC ACL mismatch for ' || f.signature
    );
    perform pg_temp.check_k(
      has_function_privilege('anon', f.signature, 'execute') = f.allow_anon
        and has_function_privilege('authenticated', f.signature, 'execute') = f.allow_authenticated
        and has_function_privilege('service_role', f.signature, 'execute') = f.allow_service_role,
      'Execute privilege mismatch for ' || f.signature
    );
  end loop;
end
$sec$;

-- ============================================================================
-- 2. platform_ai_settings: 'tweet_ai_autofill' feature key (4 slots + guards)
-- ============================================================================
do $ai_settings$
declare
  v_super uuid := gen_random_uuid();
  v_norm uuid := gen_random_uuid();
  v_res jsonb;
  v_ver integer;
  v_bad jsonb;
  v_valid jsonb;
begin
  -- Pure validator positive cases (all 4 slots)
  foreach v_valid in array array[
    '{"tweet_ai_autofill":{"modelId":"gemini","channelOrder":["direct","tokenrouter"],"directModel":"gemini-2.5-flash","tokenRouterModel":"google/gemini-2.5-flash"}}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"openai","channelOrder":["tokenrouter","direct"],"directModel":"gpt-5.4-mini","tokenRouterModel":"openai/gpt-5.4-mini"}}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"kimi","channelOrder":["tokenrouter"],"directModel":"kimi-k2.5","tokenRouterModel":"moonshotai/kimi-k2.5"}}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"agnes","channelOrder":["direct"],"directModel":"agnes-fast"}}'::jsonb
  ] loop
    perform pg_temp.check_k(
      private.tweet_ai_valid_feature_overrides(v_valid),
      'tweet_ai_valid_feature_overrides must accept: ' || v_valid::text
    );
  end loop;

  -- Pure validator negative cases (unknown key, agnes non-direct, agnes tokenRouterModel, bad modelId, path traversal)
  foreach v_bad in array array[
    '{"bogus_feature":{"modelId":"gemini"}}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"agnes","channelOrder":["tokenrouter"]}}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"agnes","tokenRouterModel":"agnes/custom"}}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"unknown_slot"}}'::jsonb,
    '{"tweet_ai_autofill":{"directModel":"../secret"}}'::jsonb,
    '{"tweet_ai_autofill":{"channelOrder":[]}}'::jsonb
  ] loop
    perform pg_temp.check_k(
      not private.tweet_ai_valid_feature_overrides(v_bad),
      'tweet_ai_valid_feature_overrides must reject: ' || v_bad::text
    );
  end loop;

  insert into auth.users(id, is_anonymous) values (v_super, false), (v_norm, false);
  insert into private.platform_super_admins(user_id, note) values (v_super, 'Wave K verify');

  -- Non-super-admin must be rejected 42501
  set local role authenticated;
  perform pg_temp.set_actor(v_norm);
  perform pg_temp.expect_k('select public.platform_admin_get_ai_settings()', '42501');
  perform pg_temp.expect_k('select public.tweet_ai_get_platform_settings()', '42501');
  perform pg_temp.expect_k('select feature_overrides from private.platform_ai_settings', '42501');
  perform pg_temp.expect_k(
    $q$select public.platform_admin_update_ai_settings(1, array['agnes','gemini','openai','kimi'], array['gemini'], array['direct'], '{}'::jsonb, '{}'::jsonb, '{"tweet_ai_autofill":{"modelId":"gemini"}}'::jsonb)$q$,
    '42501'
  );

  -- Super admin end-to-end updates for all 4 slots + negative rejections
  perform pg_temp.set_actor(v_super);
  v_res := public.platform_admin_get_ai_settings();
  v_ver := (v_res->>'version')::integer;

  foreach v_bad in array array[
    '{"unknown_feature":{"modelId":"gemini"}}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"agnes","channelOrder":["tokenrouter"]}}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"agnes","tokenRouterModel":"agnes/bad"}}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"bogus"}}'::jsonb,
    '{"tweet_ai_autofill":{"directModel":"../bad"}}'::jsonb
  ] loop
    perform pg_temp.expect_k(
      format(
        $q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['agnes','gemini','openai','kimi'], array['direct','tokenrouter'], '{}'::jsonb, '{}'::jsonb, %L::jsonb)$q$,
        v_ver, v_bad::text
      ),
      '22023'
    );
  end loop;

  -- Slot 1: gemini
  v_res := public.platform_admin_update_ai_settings(
    v_ver,
    array['agnes','gemini','openai','kimi'],
    array['agnes','gemini','openai','kimi'],
    array['direct','tokenrouter'],
    '{}'::jsonb, '{}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"gemini","channelOrder":["direct","tokenrouter"],"directModel":"gemini-2.5-flash","tokenRouterModel":"google/gemini-2.5-flash"}}'::jsonb
  );
  v_ver := (v_res->>'version')::integer;
  perform pg_temp.check_k(
    v_res#>>'{featureOverrides,tweet_ai_autofill,modelId}' = 'gemini'
      and v_res#>>'{featureOverrides,tweet_ai_autofill,directModel}' = 'gemini-2.5-flash'
      and v_res#>>'{featureOverrides,tweet_ai_autofill,tokenRouterModel}' = 'google/gemini-2.5-flash',
    'platform_admin_update_ai_settings gemini slot mismatch: ' || v_res::text
  );

  -- Slot 2: openai
  v_res := public.platform_admin_update_ai_settings(
    v_ver,
    array['agnes','gemini','openai','kimi'],
    array['agnes','gemini','openai','kimi'],
    array['direct','tokenrouter'],
    '{}'::jsonb, '{}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"openai","channelOrder":["tokenrouter","direct"],"directModel":"gpt-5.4-mini","tokenRouterModel":"openai/gpt-5.4-mini"}}'::jsonb
  );
  v_ver := (v_res->>'version')::integer;
  perform pg_temp.check_k(
    v_res#>>'{featureOverrides,tweet_ai_autofill,modelId}' = 'openai'
      and v_res#>'{featureOverrides,tweet_ai_autofill,channelOrder}' = '["tokenrouter","direct"]'::jsonb,
    'platform_admin_update_ai_settings openai slot mismatch: ' || v_res::text
  );

  -- Slot 3: kimi
  v_res := public.platform_admin_update_ai_settings(
    v_ver,
    array['agnes','gemini','openai','kimi'],
    array['agnes','gemini','openai','kimi'],
    array['direct','tokenrouter'],
    '{}'::jsonb, '{}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"kimi","channelOrder":["tokenrouter"],"directModel":"kimi-k2.5","tokenRouterModel":"moonshotai/kimi-k2.5"}}'::jsonb
  );
  v_ver := (v_res->>'version')::integer;
  perform pg_temp.check_k(
    v_res#>>'{featureOverrides,tweet_ai_autofill,modelId}' = 'kimi'
      and v_res#>'{featureOverrides,tweet_ai_autofill,channelOrder}' = '["tokenrouter"]'::jsonb,
    'platform_admin_update_ai_settings kimi slot mismatch: ' || v_res::text
  );

  -- Slot 4: agnes (direct only)
  v_res := public.platform_admin_update_ai_settings(
    v_ver,
    array['agnes','gemini','openai','kimi'],
    array['agnes','gemini','openai','kimi'],
    array['direct','tokenrouter'],
    '{}'::jsonb, '{}'::jsonb,
    '{"tweet_ai_autofill":{"modelId":"agnes","channelOrder":["direct"],"directModel":"agnes-fast"}}'::jsonb
  );
  perform pg_temp.check_k(
    v_res#>>'{featureOverrides,tweet_ai_autofill,modelId}' = 'agnes'
      and v_res#>'{featureOverrides,tweet_ai_autofill,channelOrder}' = '["direct"]'::jsonb
      and v_res#>>'{featureOverrides,tweet_ai_autofill,directModel}' = 'agnes-fast',
    'platform_admin_update_ai_settings agnes slot mismatch: ' || v_res::text
  );

  -- Verify service_role sees the persisted tweet_ai_autofill feature override
  reset role;
  perform pg_temp.set_actor(null);
  set local role service_role;
  v_res := public.tweet_ai_get_platform_settings();
  perform pg_temp.check_k(
    v_res#>>'{featureOverrides,tweet_ai_autofill,modelId}' = 'agnes'
      and v_res#>>'{featureOverrides,tweet_ai_autofill,directModel}' = 'agnes-fast',
    'service_role tweet_ai_get_platform_settings missing tweet_ai_autofill override'
  );
  reset role;
end
$ai_settings$;

-- ============================================================================
-- 3. public.tweet_ai_resolve_context: 30,000-booth benchmark (< 15 ms) & exact prefixes
-- ============================================================================
do $perf$
declare
  v_owner uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_ev uuid := gen_random_uuid();
  v_venue uuid := gen_random_uuid();
  v_hall uuid;
  v_first_hall uuid;
  v_first_map uuid;
  v_draft uuid;
  v_day0 date := date '2099-08-15';
  v_file jsonb;
  v_ctx jsonb;
  v_expected_prefixes jsonb;
  v_first_hall_ctx jsonb;
  v_started timestamptz;
  v_elapsed_ms numeric;
  v_real record;
  i integer;
  j integer;
begin
  -- 3A. Build a 30,000-booth multi-day multi-hall activity (5 halls x 3 days x 1,000 double cells = 30,000 units)
  insert into auth.users(id, is_anonymous) values (v_owner, false);
  insert into public.teams(id, name, created_by) values (v_team, 'Wave K 30k Perf Team', v_owner);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name)
    values (v_team, v_owner, 'owner', 'member', 'active', 'Perf Owner');
  insert into public.events(id, team_id, name, membership_mode)
    values (v_ev, v_team, 'Wave K 30k Perf Event', 'selected');
  insert into public.event_members(team_id, event_id, user_id, role, status)
    values (v_team, v_ev, v_owner, 'owner', 'active');
  insert into public.venues(id, team_id, name) values (v_venue, v_team, 'Big Sight');

  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  perform public.set_event_days(v_team, v_ev, array[v_day0, v_day0 + 1, v_day0 + 2], 0);
  reset role;

  select jsonb_build_object(
    'format', 'stallrun.map-template.v1',
    'name', '30k Scale Map',
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2, 'splitNumbering', 'suffix'),
    'cells', jsonb_agg(jsonb_build_object(
      'id', 'cell-' || c,
      'prefix', case when c < 100 then 'シ' else chr(65 + (c / 100) / 26) || chr(65 + (c / 100) % 26) end,
      'number', (c % 100) + 1,
      'geometry', jsonb_build_object(
        'x', (c % 60) / 60.0,
        'y', (c / 60) / 60.0,
        'width', 0.015,
        'height', 0.015
      ),
      'split', 'double',
      'splitDirection', 'vertical'
    ) order by c desc)
  )
  into v_file
  from generate_series(0, 999) c;

  for i in 1..5 loop
    v_hall := gen_random_uuid();
    if i = 1 then v_first_hall := v_hall; end if;
    insert into public.halls(team_id, id, venue_id, name)
      values (v_team, v_hall, v_venue, 'Hall ' || i);

    v_draft := gen_random_uuid();
    set local role authenticated;
    perform public.save_map_draft(
      v_team, null, v_draft, 0, v_file,
      jsonb_build_object('venueId', v_venue, 'venueName', 'Big Sight', 'hallId', v_hall, 'hallName', 'Hall ' || i),
      null, gen_random_uuid()
    );
    for j in 0..2 loop
      if i = 1 and j = 0 then
        v_first_map := (public.apply_activity_map_copy_for_day(
          v_team, v_ev, v_hall, v_draft, 1, 0, gen_random_uuid(), v_day0 + j
        )->>'published_map_id')::uuid;
      else
        perform public.apply_activity_map_copy_for_day(
          v_team, v_ev, v_hall, v_draft, 1, 0, gen_random_uuid(), v_day0 + j
        );
      end if;
    end loop;
    reset role;
  end loop;
  perform pg_temp.set_actor(null);

  perform pg_temp.check_k(
    (select count(*) = 30000 and count(distinct event_map_id) = 15 from public.event_booths where event_id = v_ev),
    '30k fixture must have exactly 30,000 booths across 15 maps'
  );

  -- Insert a historical non-current unit on map 1; tweet_ai_resolve_context must NOT leak its prefix.
  alter table public.event_booths disable trigger event_booth_snapshot;
  insert into public.event_booths(
    team_id, event_id, event_map_id, cell_key, unit_suffix, normalized_booth_code,
    geometry, is_current_unit, unit_order, unit_prefix, unit_number
  )
  select v_team, v_ev, v_first_map, 'legacy-hist', '', 'ZZOLD-99', geometry, false, 0, 'ZZOLD', 99
  from public.event_booths
  where event_map_id = v_first_map
  limit 1;
  alter table public.event_booths enable trigger event_booth_snapshot;

  select jsonb_agg(distinct b.unit_prefix order by b.unit_prefix)
  into strict v_expected_prefixes
  from public.event_booths b
  where b.event_map_id = v_first_map and b.is_current_unit and nullif(btrim(b.unit_prefix), '') is not null;

  perform pg_temp.check_k(
    jsonb_array_length(v_expected_prefixes) = 10
      and v_expected_prefixes @> '["シ","AB","AJ"]'::jsonb
      and not (v_expected_prefixes ? 'ZZOLD'),
    'Expected 10 distinct current prefixes excluding ZZOLD'
  );

  analyze public.event_maps, public.event_booths;

  set local role service_role;
  -- Warm up statement plan & shared buffers once, then measure execution latency.
  v_ctx := public.tweet_ai_resolve_context('member', v_owner, v_team, v_ev);
  v_started := clock_timestamp();
  v_ctx := public.tweet_ai_resolve_context('member', v_owner, v_team, v_ev);
  v_elapsed_ms := round(extract(epoch from clock_timestamp() - v_started) * 1000, 2);
  reset role;

  insert into scope_perf(metric, elapsed_ms, details)
    values ('tweet_ai_resolve_context (30k synthetic, 15 maps)', v_elapsed_ms,
      format('halls=%s', jsonb_array_length(v_ctx->'halls')));

  perform pg_temp.check_k(
    v_elapsed_ms < 15,
    format('tweet_ai_resolve_context took %s ms on 30,000-booth fixture (budget < 15 ms)', v_elapsed_ms)
  );
  perform pg_temp.check_k(
    jsonb_array_length(v_ctx->'halls') = 15,
    '30k fixture must return 15 map-halls'
  );

  select item into strict v_first_hall_ctx
  from jsonb_array_elements(v_ctx->'halls') item
  where item->>'id' = v_first_hall::text and item->>'day' = v_day0::text;

  perform pg_temp.check_k(
    v_first_hall_ctx->'prefixes' = v_expected_prefixes
      and v_first_hall_ctx#>>'{numbering,format}' = 'hyphenated'
      and v_first_hall_ctx#>'{numbering,numberWidth}' = '2'::jsonb
      and v_first_hall_ctx#>>'{numbering,splitNumbering}' = 'suffix',
    '30k fixture prefixes or numbering mismatch: ' || v_first_hall_ctx::text
  );

  -- 3B. If hosted DB already contains a real large event (>= 10,000 current booths, e.g. C109), benchmark it too!
  select b.team_id, b.event_id, em.user_id, count(*) as booth_count
  into v_real
  from public.event_booths b
  join public.event_members em on (em.team_id, em.event_id) = (b.team_id, b.event_id) and em.status = 'active'
  join public.team_members tm on (tm.team_id, tm.user_id) = (b.team_id, em.user_id) and tm.status = 'active'
  where b.is_current_unit and b.event_id <> v_ev
  group by b.team_id, b.event_id, em.user_id
  having count(*) >= 10000
  order by count(*) desc
  limit 1;

  if found then
    set local role service_role;
    v_ctx := public.tweet_ai_resolve_context('member', v_real.user_id, v_real.team_id, v_real.event_id);
    v_started := clock_timestamp();
    v_ctx := public.tweet_ai_resolve_context('member', v_real.user_id, v_real.team_id, v_real.event_id);
    v_elapsed_ms := round(extract(epoch from clock_timestamp() - v_started) * 1000, 2);
    reset role;

    insert into scope_perf(metric, elapsed_ms, details)
      values ('tweet_ai_resolve_context (existing large event)', v_elapsed_ms,
        format('event=%s booths=%s halls=%s', v_real.event_id, v_real.booth_count, jsonb_array_length(v_ctx->'halls')));

    perform pg_temp.check_k(
      v_elapsed_ms < 15,
      format('tweet_ai_resolve_context took %s ms on existing large event %s (%s booths, budget < 15 ms)',
        v_elapsed_ms, v_real.event_id, v_real.booth_count)
    );
    perform pg_temp.check_k(
      jsonb_array_length(v_ctx->'halls') > 0
        and exists (
          select 1 from jsonb_array_elements(v_ctx->'halls') h
          where jsonb_array_length(h->'prefixes') > 0
        ),
      'Existing large event resolve_context must return non-empty prefixes'
    );
  end if;
end
$perf$;

-- ============================================================================
-- 4. Mother Link & Profile Scope Validation + Four Fail-Closed Defenses + Instant Effect
-- ============================================================================
do $scope$
declare
  v_owner uuid := gen_random_uuid();
  v_other_owner uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_other_team uuid := gen_random_uuid();
  v_ev uuid := gen_random_uuid();
  v_other_ev uuid := gen_random_uuid();

  v_venue uuid := gen_random_uuid();
  v_other_venue uuid := gen_random_uuid();
  v_hall1 uuid := gen_random_uuid();
  v_hall2 uuid := gen_random_uuid();
  v_hall3_unmapped uuid := gen_random_uuid();
  v_hall4_archived uuid := gen_random_uuid();
  v_other_hall uuid := gen_random_uuid();

  v_day1 date := date '2099-09-01';
  v_day2 date := date '2099-09-02';
  v_sorted_halls uuid[];

  v_tpl_d1h1 uuid := gen_random_uuid();
  v_tpl_d2h1 uuid := gen_random_uuid();
  v_tpl_d1h2 uuid := gen_random_uuid();
  v_tpl_d2h2 uuid := gen_random_uuid();
  v_map_d1h1 uuid;
  v_map_d2h1 uuid;
  v_map_d1h2 uuid;
  v_map_d2h2 uuid;

  -- Booth IDs across (day, hall) quadrants
  v_b_d1h1_ambig uuid;
  v_b_d1h1_uniq uuid;
  v_b_d1h1_ja uuid;
  v_b_d1h1_jb uuid;
  v_b_d2h1_ambig uuid;
  v_b_d2h1_uniq uuid;
  v_b_d2h1_ja uuid;
  v_b_d2h1_jb uuid;
  v_b_d1h2_uniq uuid;
  v_b_d1h2_ja uuid;
  v_b_d1h2_jb uuid;
  v_b_d2h2_uniq uuid;

  v_policy jsonb := private.customer_portal_default_field_policy();
  v_notice jsonb := '{"enabled":false,"title":"","body":"","images":[]}'::jsonb;

  v_res jsonb;
  v_listing jsonb;
  v_snap jsonb;
  v_snap_sparse jsonb;
  v_ctx jsonb;
  v_match jsonb;
  v_dict jsonb;

  v_profile_id uuid;
  v_scratch_intake_id uuid;
  v_mother_id uuid;
  v_mother_token text;
  v_mother_rev integer;

  v_child_token text;
  v_child_link_id uuid;
  v_second_mother text;
  v_second_intake_id uuid;
  v_second_child text;
  v_pending_catalog uuid;
  v_pending_demand uuid;
  v_pending_unbound uuid;
  v_child_customer_id uuid;
  v_child_rev integer;
  v_rotated_token text;
  v_rotated_link_id uuid;

  v_manual_token text;
  v_manual_link_id uuid;
  v_other_ev_link_id uuid;
  v_revoked_link_id uuid;
  v_expired_link_id uuid;

  v_task_in_scope uuid := gen_random_uuid();
  v_task_out_day uuid := gen_random_uuid();
  v_task_out_hall uuid := gen_random_uuid();
  v_task_in_ver text;
  v_task_out_day_ver text;
  v_task_out_hall_ver text;

  v_hash_unrestricted text;
  v_hash_scoped text;
  v_hash_alt_scope text;
  v_bad_payload jsonb;
  v_dict_rejected boolean;
  v_h1_obj jsonb;
  v_h2_obj jsonb;
  v_h3_obj jsonb;
begin
  -- Seed users, teams, events, venues, halls
  insert into auth.users(id, is_anonymous) values (v_owner, false), (v_other_owner, false);
  insert into public.teams(id, name, created_by) values
    (v_team, 'Wave K Scope Team', v_owner),
    (v_other_team, 'Wave K Other Team', v_other_owner);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (v_team, v_owner, 'owner', 'member', 'active', 'Scope Owner'),
    (v_other_team, v_other_owner, 'owner', 'member', 'active', 'Other Owner');
  insert into public.events(id, team_id, name, membership_mode, priority_mode) values
    (v_ev, v_team, 'Wave K Scope Event', 'selected', 'five_tier'),
    (v_other_ev, v_other_team, 'Wave K Other Event', 'selected', 'three_tier');
  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (v_team, v_ev, v_owner, 'owner', 'active'),
    (v_other_team, v_other_ev, v_other_owner, 'owner', 'active');

  insert into public.venues(id, team_id, name) values
    (v_venue, v_team, '東京ビッグサイト'),
    (v_other_venue, v_other_team, 'インテックス大阪');
  insert into public.halls(id, team_id, venue_id, name, archived_at) values
    (v_hall1, v_team, v_venue, '東123', null),
    (v_hall2, v_team, v_venue, '西12', null),
    (v_hall3_unmapped, v_team, v_venue, '南12', null),
    (v_hall4_archived, v_team, v_venue, '旧東4', clock_timestamp()),
    (v_other_hall, v_other_team, v_other_venue, '大阪1号館', null);

  v_sorted_halls := array(select u from unnest(array[v_hall2, v_hall1]) u order by u asc);

  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  perform public.set_event_days(v_team, v_ev, array[v_day1, v_day2], 0);

  -- Map 1: (day1, hall1) -> A-01 (ambiguous across days), K-01 (unique), シ-01a/b (joined)
  perform public.save_map_draft(
    v_team, null, v_tpl_d1h1, 0,
    '{"format":"stallrun.map-template.v1","name":"D1H1","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"d1h1-ambig","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"d1h1-uniq","prefix":"K","number":1,"split":"single","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"d1h1-join","prefix":"シ","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.5,"y":0.1,"width":0.1,"height":0.1}}
    ]}'::jsonb,
    jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall1, 'hallName', '東123'),
    null, gen_random_uuid()
  );
  v_map_d1h1 := (public.apply_activity_map_copy_for_day(v_team, v_ev, v_hall1, v_tpl_d1h1, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;

  -- Map 2: (day2, hall1) -> A-01 (ambiguous across days), D-02 (unique day2), シ-02a/b (joined)
  perform public.save_map_draft(
    v_team, null, v_tpl_d2h1, 0,
    '{"format":"stallrun.map-template.v1","name":"D2H1","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"d2h1-ambig","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"d2h1-uniq","prefix":"D","number":2,"split":"single","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"d2h1-join","prefix":"シ","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.5,"y":0.1,"width":0.1,"height":0.1}}
    ]}'::jsonb,
    jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall1, 'hallName', '東123'),
    null, gen_random_uuid()
  );
  v_map_d2h1 := (public.apply_activity_map_copy_for_day(v_team, v_ev, v_hall1, v_tpl_d2h1, 1, 0, gen_random_uuid(), v_day2)->>'published_map_id')::uuid;

  -- Map 3: (day1, hall2) -> W-01 (unique hall2), メ-01a/b (joined)
  perform public.save_map_draft(
    v_team, null, v_tpl_d1h2, 0,
    '{"format":"stallrun.map-template.v1","name":"D1H2","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"d1h2-uniq","prefix":"W","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
      {"id":"d1h2-join","prefix":"メ","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}
    ]}'::jsonb,
    jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall2, 'hallName', '西12'),
    null, gen_random_uuid()
  );
  v_map_d1h2 := (public.apply_activity_map_copy_for_day(v_team, v_ev, v_hall2, v_tpl_d1h2, 1, 0, gen_random_uuid(), v_day1)->>'published_map_id')::uuid;

  -- Map 4: (day2, hall2) -> Z-02 (unique day2+hall2)
  perform public.save_map_draft(
    v_team, null, v_tpl_d2h2, 0,
    '{"format":"stallrun.map-template.v1","name":"D2H2","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"d2h2-uniq","prefix":"Z","number":2,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}
    ]}'::jsonb,
    jsonb_build_object('venueId', v_venue, 'venueName', '東京ビッグサイト', 'hallId', v_hall2, 'hallName', '西12'),
    null, gen_random_uuid()
  );
  v_map_d2h2 := (public.apply_activity_map_copy_for_day(v_team, v_ev, v_hall2, v_tpl_d2h2, 1, 0, gen_random_uuid(), v_day2)->>'published_map_id')::uuid;
  reset role;

  -- Attach hall3_unmapped to the event without publishing any map for it (tests mappedDays = [] in eventHalls)
  insert into private.event_map_halls(team_id, event_id, event_day, hall_id)
    values (v_team, v_ev, v_day1, v_hall3_unmapped)
    on conflict do nothing;

  select id into strict v_b_d1h1_ambig from public.event_booths where event_map_id = v_map_d1h1 and normalized_booth_code = 'A-01';
  select id into strict v_b_d1h1_uniq  from public.event_booths where event_map_id = v_map_d1h1 and normalized_booth_code = 'K-01';
  select id into strict v_b_d1h1_ja    from public.event_booths where event_map_id = v_map_d1h1 and normalized_booth_code = 'シ-01a';
  select id into strict v_b_d1h1_jb    from public.event_booths where event_map_id = v_map_d1h1 and normalized_booth_code = 'シ-01b';
  select id into strict v_b_d2h1_ambig from public.event_booths where event_map_id = v_map_d2h1 and normalized_booth_code = 'A-01';
  select id into strict v_b_d2h1_uniq  from public.event_booths where event_map_id = v_map_d2h1 and normalized_booth_code = 'D-02';
  select id into strict v_b_d2h1_ja    from public.event_booths where event_map_id = v_map_d2h1 and normalized_booth_code = 'シ-02a';
  select id into strict v_b_d2h1_jb    from public.event_booths where event_map_id = v_map_d2h1 and normalized_booth_code = 'シ-02b';
  select id into strict v_b_d1h2_uniq  from public.event_booths where event_map_id = v_map_d1h2 and normalized_booth_code = 'W-01';
  select id into strict v_b_d1h2_ja    from public.event_booths where event_map_id = v_map_d1h2 and normalized_booth_code = 'メ-01a';
  select id into strict v_b_d1h2_jb    from public.event_booths where event_map_id = v_map_d1h2 and normalized_booth_code = 'メ-01b';
  select id into strict v_b_d2h2_uniq  from public.event_booths where event_map_id = v_map_d2h2 and normalized_booth_code = 'Z-02';

  -- Seed circle names for reverse lookup scope-leak tests
  insert into private.activity_booth_circles(team_id, event_id, event_booth_id, joined_booth_id, booth_name) values
    (v_team, v_ev, v_b_d1h1_uniq, null, 'CircleInScope'),
    (v_team, v_ev, v_b_d2h1_uniq, null, 'CircleOutDay'),
    (v_team, v_ev, v_b_d1h2_uniq, null, 'CircleOutHall');

  -- --------------------------------------------------------------------------
  -- 4A. Mother link & profile scope validation, dedup/sort normalization, CHECKs
  -- --------------------------------------------------------------------------
  perform pg_temp.set_actor(v_owner);
  set local role authenticated;

  -- Reject empty arrays, bad date formats, non-UUIDs, non-arrays with 22023
  foreach v_bad_payload in array array[
    '{"label":"Empty days","allowedEventDays":[]}'::jsonb,
    '{"label":"Empty halls","allowedHallIds":[]}'::jsonb,
    '{"label":"Invalid calendar date","allowedEventDays":["2099-02-30"]}'::jsonb,
    '{"label":"Bad date format","allowedEventDays":["2099/09/01"]}'::jsonb,
    '{"label":"Non-string day","allowedEventDays":[20990901]}'::jsonb,
    '{"label":"Non-array days","allowedEventDays":"2099-09-01"}'::jsonb,
    '{"label":"Bad UUID","allowedHallIds":["not-a-uuid"]}'::jsonb,
    '{"label":"Null hall elem","allowedHallIds":[null]}'::jsonb,
    '{"label":"Non-array halls","allowedHallIds":"bad"}'::jsonb
  ] loop
    perform pg_temp.expect_k(
      format('select public.create_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L::jsonb)',
        v_team, v_ev, v_bad_payload::text),
      '22023'
    );
  end loop;

  -- Reject cross-team hall & non-existent hall UUID on mother link creation
  perform pg_temp.expect_k_in(
    format('select public.create_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L::jsonb)',
      v_team, v_ev, jsonb_build_object('label', 'Cross-team hall', 'allowedHallIds', jsonb_build_array(v_other_hall))::text),
    array['22023', '23503', '42501']
  );
  perform pg_temp.expect_k_in(
    format('select public.create_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L::jsonb)',
      v_team, v_ev, jsonb_build_object('label', 'Missing hall', 'allowedHallIds', jsonb_build_array(gen_random_uuid()))::text),
    array['22023', '23503', '42501']
  );

  -- Create a scratch mother link with unsorted + duplicate days and halls -> dedup ascending
  v_res := public.create_customer_portal_intake_link(
    v_team, v_ev, gen_random_uuid(),
    jsonb_build_object(
      'label', 'Normalized Scratch',
      'allowedEventDays', jsonb_build_array(v_day2::text, v_day1::text, v_day2::text),
      'allowedHallIds', jsonb_build_array(v_hall2::text, v_hall1::text, v_hall2::text)
    )
  );
  v_scratch_intake_id := (v_res#>>'{intakeLink,intakeId}')::uuid;
  perform pg_temp.check_k(
    v_res#>'{intakeLink,allowedEventDays}' = jsonb_build_array(v_day1::text, v_day2::text)
      and v_res#>'{intakeLink,allowedHallIds}' = to_jsonb(v_sorted_halls),
    'Mother link create must normalize dedup+asc: ' || (v_res->'intakeLink')::text
  );

  -- Verify DB table storage and CHECK constraints against empty arrays
  reset role;
  perform pg_temp.check_k(
    (
      select allowed_event_days = array[v_day1, v_day2]
        and allowed_hall_ids = v_sorted_halls
      from private.customer_portal_intake_links
      where id = v_scratch_intake_id
    ),
    'Normalized arrays must be stored in private.customer_portal_intake_links'
  );
  perform pg_temp.expect_k(
    format('update private.customer_portal_intake_links set allowed_event_days = ''{}''::date[] where id = %L', v_scratch_intake_id),
    '23514'
  );
  perform pg_temp.expect_k(
    format('update private.customer_portal_intake_links set allowed_hall_ids = ''{}''::uuid[] where id = %L', v_scratch_intake_id),
    '23514'
  );

  -- Update scratch mother link: reject empty arrays & cross-team hall; clear back to null
  set local role authenticated;
  perform pg_temp.set_actor(v_owner);
  perform pg_temp.expect_k(
    format('select public.update_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L,1,%L::jsonb)',
      v_team, v_ev, v_scratch_intake_id, '{"allowedEventDays":[]}'),
    '22023'
  );
  perform pg_temp.expect_k(
    format('select public.update_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L,1,%L::jsonb)',
      v_team, v_ev, v_scratch_intake_id, '{"allowedHallIds":[]}'),
    '22023'
  );
  perform pg_temp.expect_k_in(
    format('select public.update_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L,1,%L::jsonb)',
      v_team, v_ev, v_scratch_intake_id, jsonb_build_object('allowedHallIds', jsonb_build_array(v_other_hall))::text),
    array['22023', '23503', '42501']
  );

  -- Partial update omitting scope preserves existing scope
  v_res := public.update_customer_portal_intake_link(
    v_team, v_ev, gen_random_uuid(), v_scratch_intake_id, 1, '{"label":"Normalized Scratch 2"}'::jsonb
  );
  perform pg_temp.check_k(
    v_res#>'{intakeLink,allowedEventDays}' = jsonb_build_array(v_day1::text, v_day2::text)
      and v_res#>'{intakeLink,allowedHallIds}' = to_jsonb(v_sorted_halls),
    'Partial intake update omitting scope must preserve scope'
  );

  -- Explicit null clears scope back to unrestricted
  v_res := public.update_customer_portal_intake_link(
    v_team, v_ev, gen_random_uuid(), v_scratch_intake_id, 2,
    '{"allowedEventDays":null,"allowedHallIds":null}'::jsonb
  );
  perform pg_temp.check_k(
    v_res#>'{intakeLink,allowedEventDays}' = 'null'::jsonb
      and v_res#>'{intakeLink,allowedHallIds}' = 'null'::jsonb,
    'Explicit null must clear mother link scope'
  );

  -- Profile storage & validation for intakeAllowedEventDays / intakeAllowedHallIds
  perform pg_temp.expect_k(
    format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L::jsonb)',
      v_team, v_ev, jsonb_build_object(
        'scopeKind', 'public_intake', 'name', 'Bad Empty Days', 'fieldPolicy', v_policy, 'notice', v_notice,
        'intakeAllowedEventDays', '[]'::jsonb
      )::text),
    '22023'
  );
  perform pg_temp.expect_k(
    format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L::jsonb)',
      v_team, v_ev, jsonb_build_object(
        'scopeKind', 'public_intake', 'name', 'Bad Empty Halls', 'fieldPolicy', v_policy, 'notice', v_notice,
        'intakeAllowedHallIds', '[]'::jsonb
      )::text),
    '22023'
  );
  perform pg_temp.expect_k_in(
    format('select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L::jsonb)',
      v_team, v_ev, jsonb_build_object(
        'scopeKind', 'public_intake', 'name', 'Cross Team Hall Profile', 'fieldPolicy', v_policy, 'notice', v_notice,
        'intakeAllowedHallIds', jsonb_build_array(v_other_hall)
      )::text),
    array['22023', '23503', '42501']
  );

  v_res := public.save_customer_portal_profile(
    v_team, v_ev, gen_random_uuid(), null, null,
    jsonb_build_object(
      'scopeKind', 'public_intake',
      'name', 'Scoped Intake Profile',
      'isDefault', true,
      'accessMode', 'editable',
      'expiryMode', 'never',
      'fieldPolicy', v_policy,
      'notice', v_notice,
      'intakeAllowedEventDays', jsonb_build_array(v_day2::text, v_day1::text, v_day1::text),
      'intakeAllowedHallIds', jsonb_build_array(v_hall2::text, v_hall1::text, v_hall2::text)
    )
  );
  v_profile_id := (v_res#>>'{profile,profileId}')::uuid;
  perform pg_temp.check_k(
    v_res#>'{profile,intakeAllowedEventDays}' = jsonb_build_array(v_day1::text, v_day2::text)
      and v_res#>'{profile,intakeAllowedHallIds}' = to_jsonb(v_sorted_halls),
    'Profile create must normalize and return intake scope: ' || (v_res->'profile')::text
  );

  reset role;
  perform pg_temp.check_k(
    (
      select intake_allowed_event_days = array[v_day1, v_day2]
        and intake_allowed_hall_ids = v_sorted_halls
      from private.customer_portal_profiles
      where id = v_profile_id
    ),
    'Profile scope columns must persist in private.customer_portal_profiles'
  );

  -- Legacy profile update omitting scope preserves it; explicit null clears it
  set local role authenticated;
  perform pg_temp.set_actor(v_owner);
  v_res := public.save_customer_portal_profile(
    v_team, v_ev, gen_random_uuid(), v_profile_id, 1,
    jsonb_build_object(
      'scopeKind', 'public_intake', 'name', 'Scoped Intake Profile', 'description', 'Legacy update',
      'isDefault', true, 'accessMode', 'editable', 'expiryMode', 'never',
      'fieldPolicy', v_policy, 'notice', v_notice
    )
  );
  perform pg_temp.check_k(
    v_res#>'{profile,intakeAllowedEventDays}' = jsonb_build_array(v_day1::text, v_day2::text)
      and v_res#>'{profile,intakeAllowedHallIds}' = to_jsonb(v_sorted_halls),
    'Legacy profile update omitting intake scope must preserve it'
  );
  v_res := public.save_customer_portal_profile(
    v_team, v_ev, gen_random_uuid(), v_profile_id, 2,
    jsonb_build_object(
      'scopeKind', 'public_intake', 'name', 'Scoped Intake Profile',
      'isDefault', true, 'accessMode', 'editable', 'expiryMode', 'never',
      'fieldPolicy', v_policy, 'notice', v_notice,
      'intakeAllowedEventDays', null, 'intakeAllowedHallIds', null
    )
  );
  perform pg_temp.check_k(
    v_res#>'{profile,intakeAllowedEventDays}' = 'null'::jsonb
      and v_res#>'{profile,intakeAllowedHallIds}' = 'null'::jsonb,
    'Explicit null must clear profile intake scope'
  );
  -- Restore scoped profile for listing check
  v_res := public.save_customer_portal_profile(
    v_team, v_ev, gen_random_uuid(), v_profile_id, 3,
    jsonb_build_object(
      'scopeKind', 'public_intake', 'name', 'Scoped Intake Profile',
      'isDefault', true, 'accessMode', 'editable', 'expiryMode', 'never',
      'fieldPolicy', v_policy, 'notice', v_notice,
      'intakeAllowedEventDays', jsonb_build_array(v_day1::text),
      'intakeAllowedHallIds', jsonb_build_array(v_hall1::text)
    )
  );

  -- --------------------------------------------------------------------------
  -- 4B. Create unrestricted mother link + claim child link (Instant Effect Setup)
  -- --------------------------------------------------------------------------
  v_res := public.create_customer_portal_intake_link(
    v_team, v_ev, gen_random_uuid(),
    jsonb_build_object(
      'label', 'Live Scope Mother',
      'accessMode', 'editable',
      'childExpiryMode', 'never',
      'maxClaims', 0,
      'maxVisits', 0,
      'showTeamName', true,
      'showEventName', true
    )
  );
  v_mother_id := (v_res#>>'{intakeLink,intakeId}')::uuid;
  v_mother_token := v_res->>'token';
  v_mother_rev := (v_res#>>'{intakeLink,revision}')::integer;
  perform pg_temp.check_k(
    v_res#>'{intakeLink,allowedEventDays}' = 'null'::jsonb
      and v_res#>'{intakeLink,allowedHallIds}' = 'null'::jsonb,
    'Unrestricted mother link must default allowedEventDays/allowedHallIds to null'
  );

  v_res := public.create_customer_portal_intake_link(v_team, v_ev, gen_random_uuid(), jsonb_build_object(
    'accessMode', 'editable', 'childExpiryMode', 'never',
    'allowedEventDays', jsonb_build_array(v_day2), 'allowedHallIds', jsonb_build_array(v_hall2)));
  v_second_mother := v_res->>'token';
  v_second_intake_id := (v_res#>>'{intakeLink,intakeId}')::uuid;

  -- Manual link (control) & extra links for invalid-link negative tests on tweet_ai_match_booth
  v_res := public.create_customer_portal_link(v_team, v_ev, gen_random_uuid(), null, 'Manual Control', 'editable');
  v_manual_token := v_res->>'token';
  v_manual_link_id := (v_res#>>'{link,linkId}')::uuid;

  v_res := public.create_customer_portal_link(v_team, v_ev, gen_random_uuid(), null, 'Revoked Cust', 'editable');
  v_revoked_link_id := (v_res#>>'{link,linkId}')::uuid;
  perform public.revoke_customer_portal_link(v_team, v_ev, gen_random_uuid(), v_revoked_link_id, 1);

  v_res := public.create_customer_portal_link(v_team, v_ev, gen_random_uuid(), null, 'Expired Cust', 'editable');
  v_expired_link_id := (v_res#>>'{link,linkId}')::uuid;

  perform pg_temp.set_actor(v_other_owner);
  v_res := public.create_customer_portal_link(v_other_team, v_other_ev, gen_random_uuid(), null, 'Other Ev Cust', 'editable');
  v_other_ev_link_id := (v_res#>>'{link,linkId}')::uuid;

  reset role;
  update private.customer_portal_links set expires_at = clock_timestamp() - interval '1 minute' where id = v_expired_link_id;

  -- Check list_customer_portal_links returns eventHalls (with mappedDays), profiles scope, and intake summary scope
  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  v_listing := public.list_customer_portal_links(v_team, v_ev);
  perform pg_temp.check_k(
    jsonb_typeof(v_listing->'eventHalls') = 'array'
      and not exists (
        select 1 from jsonb_array_elements(v_listing->'eventHalls') h
        where h->>'id' in (v_hall4_archived::text, v_other_hall::text)
      ),
    'eventHalls must exclude archived and cross-team halls: ' || coalesce((v_listing->'eventHalls')::text, 'null')
  );

  select item into strict v_h1_obj from jsonb_array_elements(v_listing->'eventHalls') item where item->>'id' = v_hall1::text;
  select item into strict v_h2_obj from jsonb_array_elements(v_listing->'eventHalls') item where item->>'id' = v_hall2::text;
  select item into strict v_h3_obj from jsonb_array_elements(v_listing->'eventHalls') item where item->>'id' = v_hall3_unmapped::text;
  perform pg_temp.check_k(
    v_h1_obj->>'name' = '東123' and v_h1_obj->>'venueId' = v_venue::text and v_h1_obj->>'venueName' = '東京ビッグサイト'
      and jsonb_typeof(v_h1_obj->'sortOrder') = 'number'
      and v_h1_obj->'mappedDays' = jsonb_build_array(v_day1::text, v_day2::text)
      and v_h2_obj->>'name' = '西12' and v_h2_obj->'mappedDays' = jsonb_build_array(v_day1::text, v_day2::text)
      and v_h3_obj->>'name' = '南12' and v_h3_obj->'mappedDays' = '[]'::jsonb,
    'list_customer_portal_links eventHalls payload mismatch'
  );
  perform pg_temp.check_k(
    exists (
      select 1 from jsonb_array_elements(v_listing->'profiles') p
      where p->>'profileId' = v_profile_id::text
        and p->'intakeAllowedEventDays' = jsonb_build_array(v_day1::text)
        and p->'intakeAllowedHallIds' = jsonb_build_array(v_hall1::text)
    ) and exists (
      select 1 from jsonb_array_elements(v_listing->'v050IntakeLinks') il
      where il->>'intakeId' = v_mother_id::text
        and il->'allowedEventDays' = 'null'::jsonb
        and il->'allowedHallIds' = 'null'::jsonb
    ),
    'list_customer_portal_links missing profile or intake summary scope fields'
  );

  -- Claim child link BEFORE narrowing mother link!
  reset role;
  perform pg_temp.set_actor(null);
  set local role anon;

  v_snap := public.customer_portal_intake_snapshot(v_mother_token, 'scope-visitor');
  perform pg_temp.check_k(
    v_snap->'allowedEventDays' = 'null'::jsonb and v_snap->'allowedHalls' = 'null'::jsonb,
    'Unrestricted intake snapshot must return null allowedEventDays/allowedHalls'
  );

  v_res := public.customer_portal_intake_claim(v_mother_token, gen_random_uuid(), 'Scope Customer', null, 'scope-visitor');
  v_child_token := v_res->>'token';
  v_child_link_id := (v_res->>'linkId')::uuid;

  -- Seed 3 existing tasks across (day1,hall1), (day2,hall1), and (day1,hall2) while unrestricted
  perform public.customer_portal_add_demand(v_child_token, gen_random_uuid(), jsonb_build_object(
    'boothId', v_b_d1h1_uniq,
    'items', jsonb_build_array(jsonb_build_object('taskId', v_task_in_scope, 'name', 'In-Scope Book', 'quantity', 1))
  ));
  perform public.customer_portal_add_demand(v_child_token, gen_random_uuid(), jsonb_build_object(
    'boothId', v_b_d2h1_uniq,
    'items', jsonb_build_array(jsonb_build_object('taskId', v_task_out_day, 'name', 'Out-Day Book', 'quantity', 1))
  ));
  perform public.customer_portal_add_demand(v_child_token, gen_random_uuid(), jsonb_build_object(
    'boothId', v_b_d1h2_uniq,
    'items', jsonb_build_array(jsonb_build_object('taskId', v_task_out_hall, 'name', 'Out-Hall Book', 'quantity', 1))
  ));

  v_snap := public.customer_portal_snapshot(v_child_token, 'full');
  perform pg_temp.check_k(
    jsonb_array_length(v_snap->'tasks') = 3
      and not exists (
        select 1 from jsonb_array_elements(v_snap->'tasks') t where (t->>'locked')::boolean
      ),
    'All 3 tasks must be unlocked prior to narrowing mother scope'
  );

  -- Upload reservations made before narrowing must still be rechecked at finalize.
  reset role;
  set local role service_role;
  v_pending_catalog := (public.portal_catalog_image_prepare_upload(
    v_child_token, 'image/png', 8, v_b_d2h1_ja, v_b_d2h1_jb)->>'uploadId')::uuid;
  v_pending_demand := (public.customer_portal_prepare_demand_image_upload(
    v_child_token, 'edit', 'image/png', 8, v_task_out_hall)->>'uploadId')::uuid;

  -- Record unrestricted AI context & contextHash
  v_ctx := public.tweet_ai_resolve_context('customer_portal', p_portal_token => v_child_token);
  v_hash_unrestricted := v_ctx->>'contextHash';
  perform pg_temp.check_k(
    v_ctx->'days' = jsonb_build_array(v_day1::text, v_day2::text)
      and jsonb_array_length(v_ctx->'halls') = 4
      and v_hash_unrestricted ~ '^[0-9a-f]{64}$',
    'Unrestricted portal AI context must include 2 days and 4 mapped halls'
  );
  -- Without portal scope narrowing, A-01 is ambiguous across day1 & day2 -> miss
  v_match := public.tweet_ai_match_booth(
    v_team, v_ev, null, null, 'A-01',
    p_actor_kind => 'customer_portal', p_portal_link_id => v_child_link_id
  );
  perform pg_temp.check_k(v_match->>'matched' = 'false', 'Unrestricted A-01 across 2 days must be ambiguous');
  reset role;

  -- --------------------------------------------------------------------------
  -- 4C. INSTANT EFFECT: Narrow mother link to (day1, hall1) WITHOUT re-issuing child!
  -- --------------------------------------------------------------------------
  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  v_res := public.update_customer_portal_intake_link(
    v_team, v_ev, gen_random_uuid(), v_mother_id, v_mother_rev,
    jsonb_build_object(
      'allowedEventDays', jsonb_build_array(v_day1::text, v_day1::text),
      'allowedHallIds', jsonb_build_array(v_hall1::text, v_hall1::text)
    )
  );
  v_mother_rev := (v_res#>>'{intakeLink,revision}')::integer;
  perform pg_temp.check_k(
    v_res#>'{intakeLink,allowedEventDays}' = jsonb_build_array(v_day1::text)
      and v_res#>'{intakeLink,allowedHallIds}' = jsonb_build_array(v_hall1::text),
    'Mother link update did not return normalized narrowed scope'
  );

  -- Verify list_customer_portal_links intake summary reflects the narrowed scope immediately
  v_listing := public.list_customer_portal_links(v_team, v_ev);
  perform pg_temp.check_k(
    exists (
      select 1 from jsonb_array_elements(v_listing->'v050IntakeLinks') il
      where il->>'intakeId' = v_mother_id::text
        and il->'allowedEventDays' = jsonb_build_array(v_day1::text)
        and il->'allowedHallIds' = jsonb_build_array(v_hall1::text)
    ),
    'customer_portal_intake_summary in list_customer_portal_links did not reflect narrowed scope'
  );

  -- --------------------------------------------------------------------------
  -- 4D. Defense 1: customer_portal_intake_snapshot
  -- --------------------------------------------------------------------------
  reset role;
  perform pg_temp.set_actor(null);
  set local role anon;

  v_snap := public.customer_portal_intake_snapshot(v_mother_token, 'scope-visitor');
  perform pg_temp.check_k(
    v_snap->'allowedEventDays' = jsonb_build_array(v_day1::text)
      and v_snap->'allowedHalls' = jsonb_build_array(
        jsonb_build_object('id', v_hall1, 'name', '東123', 'venueName', '東京ビッグサイト')
      ),
    'Defense 1 failed: intake snapshot allowedEventDays/allowedHalls mismatch: ' || v_snap::text
  );

  -- --------------------------------------------------------------------------
  -- 4E. Defense 2: customer_portal_snapshot (full & sparse), catalog_mode,
  --     map_booth_dictionary, and out_of_portal_scope read-only task lock
  -- --------------------------------------------------------------------------
  v_snap := public.customer_portal_snapshot(v_child_token, 'full');
  v_snap_sparse := public.customer_portal_snapshot(v_child_token, 'sparse');

  perform pg_temp.check_k(
    v_snap#>'{portal,allowedEventDays}' = jsonb_build_array(v_day1::text)
      and v_snap#>'{portal,allowedHalls}' = jsonb_build_array(
        jsonb_build_object('id', v_hall1, 'name', '東123', 'venueName', '東京ビッグサイト')
      )
      and v_snap#>'{portal,days}' = jsonb_build_array(v_day1::text)
      and v_snap#>'{catalog,days}' = jsonb_build_array(v_day1::text)
      and jsonb_array_length(v_snap#>'{catalog,halls}') = 1
      and v_snap#>>'{catalog,halls,0,id}' = v_hall1::text
      and v_snap#>>'{catalog,halls,0,day}' = v_day1::text
      and jsonb_array_length(v_snap#>'{catalog,halls,0,booths}') = 4,
    'Defense 2 (full snapshot) failed: ' || (v_snap->'catalog')::text
  );

  perform pg_temp.check_k(
    v_snap_sparse#>'{portal,allowedEventDays}' = jsonb_build_array(v_day1::text)
      and v_snap_sparse#>'{portal,allowedHalls}' = jsonb_build_array(
        jsonb_build_object('id', v_hall1, 'name', '東123', 'venueName', '東京ビッグサイト')
      )
      and v_snap_sparse#>'{portal,days}' = jsonb_build_array(v_day1::text)
      and v_snap_sparse#>'{catalog,days}' = jsonb_build_array(v_day1::text)
      and jsonb_array_length(v_snap_sparse#>'{catalog,halls}') = 1
      and v_snap_sparse#>>'{catalog,halls,0,id}' = v_hall1::text
      and v_snap_sparse#>>'{catalog,halls,0,day}' = v_day1::text
      and (v_snap_sparse#>>'{catalog,halls,0,boothCount}')::integer = 4,
    'Defense 2 (sparse snapshot / catalog_mode) failed: ' || (v_snap_sparse->'catalog')::text
  );

  -- Existing out-of-scope tasks preserved read-only with locked=true & lockReason='out_of_portal_scope'
  perform pg_temp.check_k(
    jsonb_array_length(v_snap->'tasks') = 3
      and exists (
        select 1 from jsonb_array_elements(v_snap->'tasks') t
        where t->>'taskId' = v_task_in_scope::text
          and t->'locked' = 'false'::jsonb
          and t->'lockReason' = 'null'::jsonb
      )
      and exists (
        select 1 from jsonb_array_elements(v_snap->'tasks') t
        where t->>'taskId' = v_task_out_day::text
          and t->'locked' = 'true'::jsonb
          and t->>'lockReason' = 'out_of_portal_scope'
          and t->'priorityLocked' = 'true'::jsonb
      )
      and exists (
        select 1 from jsonb_array_elements(v_snap->'tasks') t
        where t->>'taskId' = v_task_out_hall::text
          and t->'locked' = 'true'::jsonb
          and t->>'lockReason' = 'out_of_portal_scope'
          and t->'priorityLocked' = 'true'::jsonb
      ),
    'Defense 2 task lock status mismatch: ' || (v_snap->'tasks')::text
  );

  select t->>'taskVersion' into strict v_task_in_ver
    from jsonb_array_elements(v_snap->'tasks') t where t->>'taskId' = v_task_in_scope::text;
  select t->>'taskVersion' into strict v_task_out_day_ver
    from jsonb_array_elements(v_snap->'tasks') t where t->>'taskId' = v_task_out_day::text;
  select t->>'taskVersion' into strict v_task_out_hall_ver
    from jsonb_array_elements(v_snap->'tasks') t where t->>'taskId' = v_task_out_hall::text;

  -- Portal edits cannot move a task by smuggling in location fields.
  perform pg_temp.expect_k(format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L::jsonb)',
    v_child_token, jsonb_build_object('taskId', v_task_in_scope, 'expectedVersion', v_task_in_ver,
      'boothId', v_b_d2h2_uniq, 'eventDay', v_day2, 'hallId', v_hall2, 'itemName', 'Moved')), '22023');

  -- Editing (content or priority) or deleting out-of-scope tasks MUST fail with 23514
  perform pg_temp.expect_k(
    format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('taskId', v_task_out_day, 'expectedVersion', v_task_out_day_ver, 'itemName', 'Blocked edit')::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('taskId', v_task_out_day, 'expectedVersion', v_task_out_day_ver, 'priority', 'must')::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_remove_task(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('taskId', v_task_out_day, 'expectedVersion', v_task_out_day_ver)::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_edit_task(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('taskId', v_task_out_hall, 'expectedVersion', v_task_out_hall_ver, 'itemName', 'Blocked hall edit')::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_remove_task(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('taskId', v_task_out_hall, 'expectedVersion', v_task_out_hall_ver)::text),
    '23514'
  );
  -- Booth-level priority mutation on out-of-scope day or out-of-scope hall MUST also fail with 23514
  perform pg_temp.expect_k(
    format('select public.customer_portal_update_booth_priority(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('eventBoothId', v_b_d2h1_uniq, 'eventDay', v_day2::text, 'priority', 'must')::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_update_booth_priority(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('eventBoothId', v_b_d1h2_uniq, 'eventDay', v_day1::text, 'priority', 'must')::text),
    '23514'
  );

  -- In-scope task edit & booth priority update MUST still succeed
  v_res := public.customer_portal_edit_task(
    v_child_token, gen_random_uuid(),
    jsonb_build_object('taskId', v_task_in_scope, 'expectedVersion', v_task_in_ver, 'itemName', 'In-Scope Book Edited')
  );
  perform pg_temp.check_k(v_res->>'taskId' = v_task_in_scope::text, 'In-scope task edit must succeed');
  v_res := public.customer_portal_update_booth_priority(
    v_child_token, gen_random_uuid(),
    jsonb_build_object('eventBoothId', v_b_d1h1_uniq, 'eventDay', v_day1::text, 'priority', 'high')
  );
  perform pg_temp.check_k(v_res->>'priority' = 'high', 'In-scope booth priority update must succeed');

  -- customer_portal_map_booth_dictionary: in-scope succeeds; out-of-scope strictly rejected or empty
  v_dict := public.customer_portal_map_booth_dictionary(v_child_token, array[v_map_d1h1]);
  perform pg_temp.check_k(
    jsonb_array_length(v_dict) = 1 and v_dict#>>'{0,mapId}' = v_map_d1h1::text
      and jsonb_array_length(v_dict#>'{0,booths}') = 4,
    'In-scope customer_portal_map_booth_dictionary must return map booths'
  );

  -- Out-of-scope day map
  v_dict_rejected := false;
  begin
    v_dict := public.customer_portal_map_booth_dictionary(v_child_token, array[v_map_d2h1]);
  exception when sqlstate '42501' or sqlstate '23514' then
    v_dict_rejected := true;
  end;
  perform pg_temp.check_k(
    v_dict_rejected or v_dict = '[]'::jsonb,
    'Out-of-scope day map_booth_dictionary must reject or return empty: ' || coalesce(v_dict::text, 'null')
  );

  -- Out-of-scope hall map
  v_dict_rejected := false;
  begin
    v_dict := public.customer_portal_map_booth_dictionary(v_child_token, array[v_map_d1h2]);
  exception when sqlstate '42501' or sqlstate '23514' then
    v_dict_rejected := true;
  end;
  perform pg_temp.check_k(
    v_dict_rejected or v_dict = '[]'::jsonb,
    'Out-of-scope hall map_booth_dictionary must reject or return empty: ' || coalesce(v_dict::text, 'null')
  );

  -- Mixed [in-scope, out-of-scope] map list must never leak out-of-scope map
  v_dict_rejected := false;
  begin
    v_dict := public.customer_portal_map_booth_dictionary(v_child_token, array[v_map_d1h1, v_map_d2h1]);
  exception when sqlstate '42501' or sqlstate '23514' then
    v_dict_rejected := true;
  end;
  perform pg_temp.check_k(
    v_dict_rejected or (
      jsonb_typeof(v_dict) = 'array'
      and not exists (select 1 from jsonb_array_elements(v_dict) item where item->>'mapId' = v_map_d2h1::text)
    ),
    'Mixed map_booth_dictionary leaked out-of-scope map: ' || coalesce(v_dict::text, 'null')
  );

  -- Control manual link remains completely unrestricted (may omit scope keys to preserve legacy snapshot parity)
  v_snap := public.customer_portal_snapshot(v_manual_token, 'sparse');
  perform pg_temp.check_k(
    coalesce(v_snap#>'{portal,allowedEventDays}', 'null'::jsonb) = 'null'::jsonb
      and coalesce(v_snap#>'{portal,allowedHalls}', 'null'::jsonb) = 'null'::jsonb
      and v_snap#>'{portal,days}' = jsonb_build_array(v_day1::text, v_day2::text)
      and jsonb_array_length(v_snap#>'{catalog,halls}') >= 4,
    'Manual link must remain unaffected by mother link scope'
  );

  -- --------------------------------------------------------------------------
  -- 4F. Defense 3: customer_portal_add_demand & customer_portal_fill_booth_metadata -> 23514
  -- --------------------------------------------------------------------------
  -- Out-of-scope day (single & joined)
  perform pg_temp.expect_k(
    format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object(
        'boothId', v_b_d2h1_uniq,
        'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', 'Blocked Day2', 'quantity', 1))
      )::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object(
        'boothId', v_b_d2h1_ja, 'joinedBoothId', v_b_d2h1_jb,
        'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', 'Blocked Day2 Joined', 'quantity', 1))
      )::text),
    '23514'
  );

  -- Out-of-scope hall (single & joined)
  perform pg_temp.expect_k(
    format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object(
        'boothId', v_b_d1h2_uniq,
        'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', 'Blocked Hall2', 'quantity', 1))
      )::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object(
        'boothId', v_b_d1h2_ja, 'joinedBoothId', v_b_d1h2_jb,
        'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', 'Blocked Hall2 Joined', 'quantity', 1))
      )::text),
    '23514'
  );

  -- Out-of-scope day AND hall
  perform pg_temp.expect_k(
    format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object(
        'boothId', v_b_d2h2_uniq,
        'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', 'Blocked Both', 'quantity', 1))
      )::text),
    '23514'
  );

  -- Out-of-scope fill_booth_metadata (day, hall, both, joined)
  perform pg_temp.expect_k(
    format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('boothId', v_b_d2h1_uniq, 'boothName', 'Blocked Meta Day')::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('boothId', v_b_d1h2_uniq, 'boothName', 'Blocked Meta Hall')::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('boothId', v_b_d1h2_ja, 'joinedBoothId', v_b_d1h2_jb, 'boothName', 'Blocked Meta Joined')::text),
    '23514'
  );
  perform pg_temp.expect_k(
    format('select public.customer_portal_fill_booth_metadata(%L,gen_random_uuid(),%L::jsonb)',
      v_child_token, jsonb_build_object('boothId', v_b_d2h2_uniq, 'boothInfoUrl', 'https://example.test/blocked')::text),
    '23514'
  );

  -- In-scope add_demand (single & joined) + fill_booth_metadata MUST succeed
  v_res := public.customer_portal_add_demand(v_child_token, gen_random_uuid(), jsonb_build_object(
    'boothId', v_b_d1h1_ambig,
    'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', 'Allowed Single', 'quantity', 1))
  ));
  perform pg_temp.check_k(jsonb_array_length(v_res->'taskIds') = 1, 'In-scope single add_demand must succeed');

  v_res := public.customer_portal_add_demand(v_child_token, gen_random_uuid(), jsonb_build_object(
    'boothId', v_b_d1h1_ja, 'joinedBoothId', v_b_d1h1_jb,
    'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', 'Allowed Joined', 'quantity', 2))
  ));
  perform pg_temp.check_k(jsonb_array_length(v_res->'taskIds') = 1, 'In-scope joined add_demand must succeed');

  v_res := public.customer_portal_fill_booth_metadata(v_child_token, gen_random_uuid(), jsonb_build_object(
    'boothId', v_b_d1h1_ambig, 'boothName', 'Allowed Circle', 'boothInfoUrl', 'https://example.test/allowed'
  ));
  perform pg_temp.check_k(
    v_res->>'boothNameFilled' = 'true' and v_res->>'boothInfoUrlFilled' = 'true',
    'In-scope fill_booth_metadata must succeed: ' || v_res::text
  );

  -- --------------------------------------------------------------------------
  -- 4G. Defense 4: tweet_ai_resolve_context & tweet_ai_match_booth scoped filtering
  -- --------------------------------------------------------------------------
  reset role;
  set local role service_role;

  v_ctx := public.tweet_ai_resolve_context('customer_portal', p_portal_token => v_child_token);
  v_hash_scoped := v_ctx->>'contextHash';
  perform pg_temp.check_k(
    v_ctx->'days' = jsonb_build_array(v_day1::text)
      and jsonb_array_length(v_ctx->'halls') = 1
      and v_ctx#>>'{halls,0,id}' = v_hall1::text
      and v_ctx#>>'{halls,0,day}' = v_day1::text
      and v_ctx#>'{halls,0,prefixes}' @> '["A","K","シ"]'::jsonb
      and v_hash_scoped ~ '^[0-9a-f]{64}$'
      and v_hash_scoped <> v_hash_unrestricted,
    'Defense 4 resolve_context scope filtering or contextHash failed: ' || v_ctx::text
  );

  perform pg_temp.expect_k(format('select public.portal_catalog_image_prepare_upload(%L,''image/png'',8,%L,%L)',
    v_child_token, v_b_d1h2_ja, v_b_d1h2_jb), '23514');
  perform pg_temp.expect_k(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',8,null,%L)',
    v_child_token, v_b_d2h1_uniq), '23514');
  perform pg_temp.expect_k(format('select public.customer_portal_prepare_demand_image_upload(%L,''edit'',''image/png'',8,%L)',
    v_child_token, v_task_out_hall), '23514');
  perform pg_temp.expect_k(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',
    v_child_token, v_pending_catalog), '23514');
  perform pg_temp.expect_k(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',
    v_child_token, v_pending_demand), '23514');

  -- In-scope unique match
  v_match := public.tweet_ai_match_booth(
    v_team, v_ev, null, null, 'K-01',
    p_actor_kind => 'customer_portal', p_portal_link_id => v_child_link_id
  );
  perform pg_temp.check_k(
    v_match->>'matched' = 'true' and v_match->>'boothId' = v_b_d1h1_uniq::text
      and v_match->>'hallId' = v_hall1::text and v_match->>'eventDay' = v_day1::text,
    'Defense 4 in-scope match K-01 failed: ' || v_match::text
  );

  -- Previously ambiguous A-01 resolves unambiguously to day1/hall1 once scoped!
  v_match := public.tweet_ai_match_booth(
    v_team, v_ev, null, null, 'A-01',
    p_actor_kind => 'customer_portal', p_portal_link_id => v_child_link_id
  );
  perform pg_temp.check_k(
    v_match->>'matched' = 'true' and v_match->>'boothId' = v_b_d1h1_ambig::text
      and v_match->>'hallId' = v_hall1::text and v_match->>'eventDay' = v_day1::text,
    'Defense 4 scoped disambiguation of A-01 failed: ' || v_match::text
  );

  -- Out-of-scope day booth & circle lookup MUST miss with zero candidates
  v_match := public.tweet_ai_match_booth(
    v_team, v_ev, null, null, 'D-02',
    p_actor_kind => 'customer_portal', p_circle_name => 'CircleOutDay', p_portal_link_id => v_child_link_id
  );
  perform pg_temp.check_k(
    v_match->>'matched' = 'false' and jsonb_array_length(coalesce(v_match->'candidates', '[]'::jsonb)) = 0,
    'Defense 4 leaked out-of-scope day booth/circle: ' || v_match::text
  );
  v_match := public.tweet_ai_match_booth(
    v_team, v_ev, v_hall1, v_day2, 'D-02',
    p_actor_kind => 'customer_portal', p_portal_link_id => v_child_link_id
  );
  perform pg_temp.check_k(
    v_match->>'matched' = 'false' and jsonb_array_length(coalesce(v_match->'candidates', '[]'::jsonb)) = 0,
    'Defense 4 leaked explicit out-of-scope day booth: ' || v_match::text
  );

  -- Out-of-scope hall booth & circle lookup MUST miss with zero candidates
  v_match := public.tweet_ai_match_booth(
    v_team, v_ev, null, v_day1, 'W-01',
    p_actor_kind => 'customer_portal', p_circle_name => 'CircleOutHall', p_portal_link_id => v_child_link_id
  );
  perform pg_temp.check_k(
    v_match->>'matched' = 'false' and jsonb_array_length(coalesce(v_match->'candidates', '[]'::jsonb)) = 0,
    'Defense 4 leaked out-of-scope hall booth/circle: ' || v_match::text
  );
  v_match := public.tweet_ai_match_booth(
    v_team, v_ev, v_hall2, v_day1, 'W-01',
    p_actor_kind => 'customer_portal', p_portal_link_id => v_child_link_id
  );
  perform pg_temp.check_k(
    v_match->>'matched' = 'false' and jsonb_array_length(coalesce(v_match->'candidates', '[]'::jsonb)) = 0,
    'Defense 4 leaked explicit out-of-scope hall booth: ' || v_match::text
  );

  -- Invalid / cross-event / revoked / expired p_portal_link_id MUST fail closed (miss)
  foreach v_res in array array[
    public.tweet_ai_match_booth(v_team, v_ev, v_hall1, v_day1, 'K-01', p_actor_kind => 'customer_portal', p_portal_link_id => gen_random_uuid()),
    public.tweet_ai_match_booth(v_team, v_ev, v_hall1, v_day1, 'K-01', p_actor_kind => 'customer_portal', p_portal_link_id => v_other_ev_link_id),
    public.tweet_ai_match_booth(v_team, v_ev, v_hall1, v_day1, 'K-01', p_actor_kind => 'customer_portal', p_portal_link_id => v_revoked_link_id),
    public.tweet_ai_match_booth(v_team, v_ev, v_hall1, v_day1, 'K-01', p_actor_kind => 'customer_portal', p_portal_link_id => v_expired_link_id)
  ] loop
    perform pg_temp.check_k(
      v_res->>'matched' = 'false' and jsonb_array_length(coalesce(v_res->'candidates', '[]'::jsonb)) = 0,
      'Invalid/cross-event/revoked/expired portal_link_id must fail closed: ' || v_res::text
    );
  end loop;

  -- A legacy portal call still parses, but cannot authorize a cross-scope match without its link.
  v_match := public.tweet_ai_match_booth(v_team, v_ev, v_hall2, v_day1, 'W-01', 'customer_portal', null, null);
  perform pg_temp.check_k(
    v_match->>'matched' = 'false' and v_match->'candidates' = '[]'::jsonb,
    'Portal match without p_portal_link_id must fail closed'
  );
  reset role;

  -- --------------------------------------------------------------------------
  -- Claims and PIN recovery are isolated by mother even for an identical customer name.
  perform pg_temp.set_actor(null);
  set local role anon;
  v_second_child := public.customer_portal_intake_claim(
    v_second_mother, gen_random_uuid(), 'Scope Customer', null, 'scope-visitor')->>'token';
  perform pg_temp.check_k(v_second_child <> v_child_token, 'Namesakes on two mothers must have distinct links');
  perform public.customer_portal_set_recovery_pin(v_child_token, gen_random_uuid(), '123456');
  perform public.customer_portal_set_recovery_pin(v_second_child, gen_random_uuid(), '654321');
  perform pg_temp.check_k(
    public.customer_portal_intake_recover_link(v_second_mother, 'Scope Customer', '123456')->>'ok' = 'false'
    and public.customer_portal_intake_recover_link(v_second_mother, 'Scope Customer', '654321')->>'token' = v_second_child
    and public.customer_portal_intake_recover_link(v_mother_token, 'Scope Customer', '123456')->>'token' = v_child_token,
    'Recovery must never return a namesake from another mother');
  v_snap := public.customer_portal_snapshot(v_second_child, 'sparse');
  perform pg_temp.check_k(v_snap->'tasks' = '[]'::jsonb and v_snap#>>'{catalog,halls,0,id}' = v_hall2::text
    and v_snap#>'{catalog,days}' = jsonb_build_array(v_day2), 'Second child must inherit only its own scope');
  v_snap := public.customer_portal_snapshot(v_child_token, 'sparse');
  perform pg_temp.check_k(exists(select from jsonb_array_elements(v_snap->'tasks') t
    where t->>'taskId' = v_task_in_scope::text and t->>'locked' = 'false')
    and v_snap#>'{catalog,days}' = jsonb_build_array(v_day1)
    and v_snap#>>'{catalog,halls,0,id}' = v_hall1::text, 'Original scope and editable tasks survive another claim');
  reset role;

  -- Unbound add drafts are possible before choosing a booth, only when an allowed map is open.
  set local role service_role;
  v_pending_unbound := (public.customer_portal_prepare_demand_image_upload(
    v_second_child, 'add', 'image/png', 8)->>'uploadId')::uuid;
  reset role;
  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  perform public.update_customer_portal_intake_link(v_team, v_ev, gen_random_uuid(), v_second_intake_id, 1,
    jsonb_build_object('allowedHallIds', jsonb_build_array(v_hall3_unmapped)));
  reset role;
  perform pg_temp.set_actor(null);
  set local role service_role;
  perform pg_temp.expect_k(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',8)',
    v_second_child), '23514');
  perform pg_temp.expect_k(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',
    v_second_child, v_pending_unbound), '23514');
  reset role;

  -- 4H. Day-only / Hall-only scopes, child rotation inheritance, and clearing back to unrestricted
  -- --------------------------------------------------------------------------
  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  -- Day-only scope: day1, all halls
  v_res := public.update_customer_portal_intake_link(
    v_team, v_ev, gen_random_uuid(), v_mother_id, v_mother_rev,
    jsonb_build_object('allowedEventDays', jsonb_build_array(v_day1::text), 'allowedHallIds', null)
  );
  v_mother_rev := (v_res#>>'{intakeLink,revision}')::integer;

  reset role;
  perform pg_temp.set_actor(null);
  set local role anon;
  v_snap := public.customer_portal_snapshot(v_child_token, 'sparse');
  perform pg_temp.check_k(
    v_snap#>'{portal,allowedEventDays}' = jsonb_build_array(v_day1::text)
      and v_snap#>'{portal,allowedHalls}' = 'null'::jsonb
      and not exists (select 1 from jsonb_array_elements(v_snap#>'{catalog,halls}') h where h->>'day' <> v_day1::text)
      and exists (select 1 from jsonb_array_elements(v_snap#>'{catalog,halls}') h where h->>'id' = v_hall1::text)
      and exists (select 1 from jsonb_array_elements(v_snap#>'{catalog,halls}') h where h->>'id' = v_hall2::text)
      and exists (select 1 from jsonb_array_elements(v_snap->'tasks') t where t->>'taskId' = v_task_out_hall::text and t->'locked' = 'false'::jsonb)
      and exists (select 1 from jsonb_array_elements(v_snap->'tasks') t where t->>'taskId' = v_task_out_day::text and t->>'lockReason' = 'out_of_portal_scope'),
    'Day-only scope did not immediately unlock hall2 task while keeping day2 task locked'
  );

  -- Hall-only scope: all days, hall2 only
  reset role;
  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  v_res := public.update_customer_portal_intake_link(
    v_team, v_ev, gen_random_uuid(), v_mother_id, v_mother_rev,
    jsonb_build_object('allowedEventDays', null, 'allowedHallIds', jsonb_build_array(v_hall2::text))
  );
  v_mother_rev := (v_res#>>'{intakeLink,revision}')::integer;

  reset role;
  set local role service_role;
  v_ctx := public.tweet_ai_resolve_context('customer_portal', p_portal_token => v_child_token);
  v_hash_alt_scope := v_ctx->>'contextHash';
  perform pg_temp.check_k(
    v_ctx->'days' = jsonb_build_array(v_day1::text, v_day2::text)
      and jsonb_array_length(v_ctx->'halls') = 2
      and not exists (select 1 from jsonb_array_elements(v_ctx->'halls') h where h->>'id' <> v_hall2::text)
      and v_hash_alt_scope <> v_hash_scoped and v_hash_alt_scope <> v_hash_unrestricted,
    'Hall-only AI context mismatch: ' || v_ctx::text
  );
  reset role;

  -- Rotate child link while scoped -> rotated child MUST still enforce live mother scope!
  select customer_id, revision into strict v_child_customer_id, v_child_rev
    from private.customer_portal_links where id = v_child_link_id;
  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  v_res := public.create_customer_portal_link(
    v_team, v_ev, gen_random_uuid(), v_child_customer_id, null, 'editable', null, true, v_child_link_id, v_child_rev
  );
  v_rotated_token := v_res->>'token';
  v_rotated_link_id := (v_res#>>'{link,linkId}')::uuid;

  reset role;
  perform pg_temp.set_actor(null);
  set local role anon;
  perform pg_temp.expect_k(
    format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L::jsonb)',
      v_rotated_token, jsonb_build_object(
        'boothId', v_b_d1h1_uniq,
        'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', 'Blocked After Rotate', 'quantity', 1))
      )::text),
    '23514'
  );

  -- Clear mother link scope back to unrestricted -> rotated child IMMEDIATELY regains full access
  reset role;
  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  v_res := public.update_customer_portal_intake_link(
    v_team, v_ev, gen_random_uuid(), v_mother_id, v_mother_rev,
    '{"allowedEventDays":null,"allowedHallIds":null}'::jsonb
  );

  reset role;
  perform pg_temp.set_actor(null);
  set local role anon;
  v_snap := public.customer_portal_snapshot(v_rotated_token, 'sparse');
  perform pg_temp.check_k(
    v_snap#>'{portal,allowedEventDays}' = 'null'::jsonb
      and v_snap#>'{portal,allowedHalls}' = 'null'::jsonb
      and not exists (
        select 1 from jsonb_array_elements(v_snap->'tasks') t
        where t->>'lockReason' = 'out_of_portal_scope'
      ),
    'Clearing mother link scope must immediately unlock all tasks on already-claimed child'
  );
  v_res := public.customer_portal_add_demand(v_rotated_token, gen_random_uuid(), jsonb_build_object(
    'boothId', v_b_d2h2_uniq,
    'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', 'Restored Full Access', 'quantity', 1))
  ));
  perform pg_temp.check_k(jsonb_array_length(v_res->'taskIds') = 1, 'Restored unrestricted scope must allow add_demand');
  reset role;
end
$scope$;

select metric, elapsed_ms, details from scope_perf order by metric;
select 'wave_k_portal_intake_scope_verified' as verification;
rollback;
