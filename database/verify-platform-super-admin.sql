-- Verification harness for Item 12: Platform Super Admin Panel & AI Governance.
-- Safe to run against both local PGlite and hosted Supabase (everything rolls back).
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

-- 1. Verify catalog security metadata, privileges, RLS, and zero self-elevation surface
do $$
declare
  f record;
  offenders text;
begin
  -- Verify RLS enabled and direct client privileges revoked on private governance tables
  assert (
    select bool_and(c.relrowsecurity)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'private'
      and c.relname in ('platform_super_admins', 'platform_ai_settings', 'team_ai_quotas', 'platform_user_governance')
  ), 'RLS must be enabled on all private AI & user governance tables';

  for f in select * from (values
    ('private.platform_super_admins'),
    ('private.platform_ai_settings'),
    ('private.team_ai_quotas'),
    ('private.platform_user_governance')
  ) as tbls(tbl) loop
    assert not has_table_privilege('anon', f.tbl, 'select')
      and not has_table_privilege('anon', f.tbl, 'insert')
      and not has_table_privilege('anon', f.tbl, 'update')
      and not has_table_privilege('anon', f.tbl, 'delete')
      and not has_table_privilege('authenticated', f.tbl, 'select')
      and not has_table_privilege('authenticated', f.tbl, 'insert')
      and not has_table_privilege('authenticated', f.tbl, 'update')
      and not has_table_privilege('authenticated', f.tbl, 'delete'),
      'Direct table privileges must be revoked for anon and authenticated on ' || f.tbl;
  end loop;

  -- Verify exact security attributes & role grants for all governance functions
  for f in select * from (values
    ('private.require_platform_super_admin()', false, 's', false, false, false),
    ('private.tweet_ai_valid_model_order(text[])', false, 'i', false, false, false),
    ('private.tweet_ai_valid_channel_order(text[])', false, 'i', false, false, false),
    ('private.tweet_ai_valid_model_override_name(text)', false, 'i', false, false, false),
    ('private.tweet_ai_valid_channel_order_by_model(jsonb)', false, 'i', false, false, false),
    ('private.tweet_ai_valid_model_overrides(jsonb)', false, 'i', false, false, false),
    ('private.tweet_ai_valid_feature_overrides(jsonb)', false, 'i', false, false, false),
    ('private.platform_ai_settings_json(private.platform_ai_settings)', false, 'i', false, false, false),
    ('private.tweet_ai_access(text,uuid,uuid,uuid,text,boolean)', false, 'v', false, false, false),
    ('public.is_platform_super_admin()', true, 's', false, true, false),
    ('public.platform_admin_get_ai_settings()', true, 's', false, true, false),
    ('public.platform_admin_update_ai_settings(integer,text[],text[],text[],jsonb,jsonb,jsonb)', true, 'v', false, true, false),
    ('public.platform_admin_list_team_ai_quotas(text,integer,integer)', true, 's', false, true, false),
    ('public.platform_admin_update_team_ai_quota(uuid,integer,boolean,text[],boolean,integer)', true, 'v', false, true, false),
    ('public.tweet_ai_get_platform_settings()', true, 's', false, false, true),
    ('public.tweet_ai_check_platform_super_admin(uuid)', true, 's', false, false, true),
    ('private.is_current_user_platform_suspended()', true, 's', false, false, false),
    ('private.is_platform_super_admin_user(uuid)', true, 's', false, false, false),
    ('public.platform_admin_list_users(text,text,integer,integer)', true, 's', false, true, false),
    ('public.platform_admin_get_user_detail(uuid)', true, 's', false, true, false),
    ('public.platform_admin_update_user_governance(uuid,integer,boolean,text,text)', true, 'v', false, true, false)
  ) as funcs(signature, definer, volatility, allow_anon, allow_authenticated, allow_service_role) loop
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
      and has_function_privilege('service_role', f.signature, 'execute') = f.allow_service_role,
      'Execute privilege mismatch for ' || f.signature;
  end loop;

  -- Zero self-elevation catalog check: NO public.* function executable by anon/authenticated
  -- (and in fact no public/private function at all) may modify private.platform_super_admins.
  select string_agg(p.oid::regprocedure::text, E'\n' order by p.oid::regprocedure::text)
    into offenders
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and p.prokind = 'f'
      and p.prosrc ~* '(?:\minsert\s+into|\mupdate|\mdelete\s+from|\mtruncate(?:\s+table)?)\s+(?:private\.)?platform_super_admins\M';
  if offenders is not null then
    raise exception 'Self-elevation risk: function(s) write to private.platform_super_admins:%', E'\n' || offenders;
  end if;

  select string_agg(p.oid::regprocedure::text, E'\n' order by p.oid::regprocedure::text)
    into offenders
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.prokind = 'f'
      and (
        has_function_privilege('anon', p.oid, 'execute')
        or has_function_privilege('authenticated', p.oid, 'execute')
      )
      and p.prosrc ~* '(?:\minsert|\mupdate|\mdelete|\mtruncate)[\s\S]*platform_super_admins';
  if offenders is not null then
    raise exception 'Client-callable public function touches platform_super_admins:%', E'\n' || offenders;
  end if;
end $$;

-- 2. End-to-end isolation, governance CRUD, PT409 optimistic locking, and tweet_ai_access enforcement
do $$
declare
  super_u uuid := gen_random_uuid();
  owner_u uuid := gen_random_uuid();
  member_u uuid := gen_random_uuid();
  anon_auth_u uuid := gen_random_uuid();
  team_alpha uuid := gen_random_uuid();
  team_beta uuid := gen_random_uuid();
  team_gamma uuid := gen_random_uuid();
  ev_alpha uuid := gen_random_uuid();
  ev_beta uuid := gen_random_uuid();
  unique_tag text := 'PsaVerify_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  res jsonb;
  ctx jsonb;
  resv jsonb;
  item jsonb;
  ym text := to_char(clock_timestamp() at time zone 'Asia/Tokyo', 'YYYY-MM');
  saved_settings_ver integer;
begin
  insert into auth.users(id, is_anonymous) values
    (super_u, false),
    (owner_u, false),
    (member_u, false),
    (anon_auth_u, true);

  -- Grant super admin ONLY via direct backend SQL
  insert into private.platform_super_admins(user_id, note)
    values (super_u, 'Verification super admin');

  insert into public.teams(id, name, created_by) values
    (team_alpha, unique_tag || ' Alpha', owner_u),
    (team_beta, unique_tag || ' Beta_100%', owner_u),
    (team_gamma, unique_tag || ' Gamma', member_u);

  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (team_alpha, owner_u, 'owner', 'member', 'active', 'Team Owner'),
    (team_alpha, member_u, 'member', 'member', 'active', 'Team Member'),
    (team_beta, owner_u, 'owner', 'member', 'active', 'Team Owner'),
    (team_gamma, member_u, 'owner', 'member', 'active', 'Gamma Owner');

  insert into public.events(team_id, id, name, status, membership_mode) values
    (team_alpha, ev_alpha, 'Alpha Comiket', 'active', 'selected'),
    (team_beta, ev_beta, 'Beta Event', 'prepared', 'selected');

  insert into public.event_days(team_id, event_id, day) values
    (team_alpha, ev_alpha, date '2026-12-30');

  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (team_alpha, ev_alpha, owner_u, 'lead', 'active'),
    (team_alpha, ev_alpha, member_u, 'runner', 'active'),
    (team_beta, ev_beta, owner_u, 'lead', 'active');

  -- ==========================================================================
  -- A. ANON isolation: all RPCs and direct private table access rejected 42501
  -- ==========================================================================
  set local role anon;
  perform pg_temp.set_actor(null);

  perform pg_temp.expect_err('select public.is_platform_super_admin()', '42501');
  perform pg_temp.expect_err('select public.platform_admin_get_ai_settings()', '42501');
  perform pg_temp.expect_err(
    $q$select public.platform_admin_update_ai_settings(1, array['agnes','gemini','openai','kimi'], array['agnes'], array['direct'], '{}'::jsonb, '{}'::jsonb)$q$,
    '42501'
  );
  perform pg_temp.expect_err('select public.platform_admin_list_team_ai_quotas(null, 20, 0)', '42501');
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_team_ai_quota(%L, 0, true, array['agnes'], true, 500)$q$, team_alpha),
    '42501'
  );
  perform pg_temp.expect_err('select public.tweet_ai_get_platform_settings()', '42501');
  perform pg_temp.expect_err(format('select public.tweet_ai_check_platform_super_admin(%L)', super_u), '42501');

  -- Direct table access as anon
  perform pg_temp.expect_err('select * from private.platform_super_admins', '42501');
  perform pg_temp.expect_err(format('insert into private.platform_super_admins(user_id) values (%L)', owner_u), '42501');
  perform pg_temp.expect_err('update private.platform_super_admins set note = ''x''', '42501');
  perform pg_temp.expect_err('delete from private.platform_super_admins', '42501');
  perform pg_temp.expect_err('select * from private.platform_ai_settings', '42501');
  perform pg_temp.expect_err('update private.platform_ai_settings set version = 99', '42501');
  perform pg_temp.expect_err('select * from private.team_ai_quotas', '42501');
  perform pg_temp.expect_err(format('insert into private.team_ai_quotas(team_id) values (%L)', team_alpha), '42501');

  -- ==========================================================================
  -- B. Non-super-admin AUTHENTICATED (explicitly including Team OWNER & anon JWT)
  -- ==========================================================================
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_u);

  assert public.is_platform_super_admin() = false, 'Team owner must NOT be super admin';
  perform pg_temp.expect_err('select public.platform_admin_get_ai_settings()', '42501');
  perform pg_temp.expect_err(
    $q$select public.platform_admin_update_ai_settings(1, array['agnes','gemini','openai','kimi'], array['agnes'], array['direct'], '{}'::jsonb, '{}'::jsonb)$q$,
    '42501'
  );
  perform pg_temp.expect_err('select public.platform_admin_list_team_ai_quotas(null, 20, 0)', '42501');
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_team_ai_quota(%L, 0, true, array['agnes'], true, 500)$q$, team_alpha),
    '42501'
  );
  perform pg_temp.expect_err('select public.tweet_ai_get_platform_settings()', '42501');
  perform pg_temp.expect_err(format('select public.tweet_ai_check_platform_super_admin(%L)', super_u), '42501');

  -- Direct table access as team owner
  perform pg_temp.expect_err('select * from private.platform_super_admins', '42501');
  perform pg_temp.expect_err(format('insert into private.platform_super_admins(user_id) values (%L)', owner_u), '42501');
  perform pg_temp.expect_err('update private.platform_super_admins set note = ''x''', '42501');
  perform pg_temp.expect_err('delete from private.platform_super_admins', '42501');
  perform pg_temp.expect_err('select * from private.platform_ai_settings', '42501');
  perform pg_temp.expect_err('insert into private.platform_ai_settings(id) values (1)', '42501');
  perform pg_temp.expect_err('update private.platform_ai_settings set version = 99', '42501');
  perform pg_temp.expect_err('delete from private.platform_ai_settings', '42501');
  perform pg_temp.expect_err('select * from private.team_ai_quotas', '42501');
  perform pg_temp.expect_err(format('insert into private.team_ai_quotas(team_id) values (%L)', team_alpha), '42501');
  perform pg_temp.expect_err('update private.team_ai_quotas set monthly_call_limit = 9999', '42501');
  perform pg_temp.expect_err('delete from private.team_ai_quotas', '42501');

  -- Anonymous-JWT authenticated user
  perform pg_temp.set_actor(anon_auth_u, true);
  assert public.is_platform_super_admin() = false;
  perform pg_temp.expect_err('select public.platform_admin_get_ai_settings()', '42501');

  -- ==========================================================================
  -- C. Super-admin AUTHENTICATED: direct table access STILL rejected 42501,
  --    service_role RPCs STILL rejected 42501, governance RPCs work with PT409
  -- ==========================================================================
  perform pg_temp.set_actor(super_u);
  assert public.is_platform_super_admin() = true, 'Inserted super admin must return true';

  -- Direct table access STILL fails for super admin authenticated role
  perform pg_temp.expect_err('select * from private.platform_super_admins', '42501');
  perform pg_temp.expect_err(format('insert into private.platform_super_admins(user_id) values (%L)', member_u), '42501');
  perform pg_temp.expect_err('update private.platform_super_admins set note = ''hack''', '42501');
  perform pg_temp.expect_err('delete from private.platform_super_admins', '42501');
  perform pg_temp.expect_err('select * from private.platform_ai_settings', '42501');
  perform pg_temp.expect_err('update private.platform_ai_settings set version = 99', '42501');
  perform pg_temp.expect_err('select * from private.team_ai_quotas', '42501');
  perform pg_temp.expect_err('update private.team_ai_quotas set monthly_call_limit = 9999', '42501');

  -- Service-role-only RPCs STILL fail for super admin authenticated role
  perform pg_temp.expect_err('select public.tweet_ai_get_platform_settings()', '42501');
  perform pg_temp.expect_err(format('select public.tweet_ai_check_platform_super_admin(%L)', super_u), '42501');

  -- Read initial singleton settings
  res := public.platform_admin_get_ai_settings();
  saved_settings_ver := (res->>'version')::integer;
  assert saved_settings_ver >= 1
    and jsonb_array_length(res->'modelOrder') = 4
    and jsonb_typeof(res->'channelOrderByModel') = 'object'
    and jsonb_typeof(res->'modelOverrides') = 'object'
    and jsonb_typeof(res->'featureOverrides') = 'object',
    'Unexpected initial platform_ai_settings: ' || res::text;
  assert res->'inheritsEnvironmentChannelOrder' = to_jsonb(saved_settings_ver = 1),
    'Only untouched platform settings inherit the Edge environment routing order';

  -- Validation checks: bad modelOrder / bad channelOrder / path traversal model override -> 22023
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai'], array['agnes'], array['direct'], '{}'::jsonb, '{}'::jsonb)$q$, saved_settings_ver),
    '22023'
  );
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['agnes'], array['bogus'], '{}'::jsonb, '{}'::jsonb)$q$, saved_settings_ver),
    '22023'
  );
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['agnes'], array['direct'], '{"unknown":["direct"]}'::jsonb, '{}'::jsonb)$q$, saved_settings_ver),
    '22023'
  );
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['agnes'], array['direct'], '{}'::jsonb, '{"gemini":{"directModel":"../secret"}}'::jsonb)$q$, saved_settings_ver),
    '22023'
  );
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['agnes'], array['direct'], '{}'::jsonb, '{"gemini":{"tokenRouterModel":"google//gemini"}}'::jsonb)$q$, saved_settings_ver),
    '22023'
  );

  -- Update 1: permutation + subset + ['tokenrouter','direct'] + per-slot channel override + model overrides
  res := public.platform_admin_update_ai_settings(
    saved_settings_ver,
    array['kimi', 'gemini', 'openai', 'agnes'],
    array['gemini', 'kimi'],
    array['tokenrouter', 'direct'],
    '{"openai":["direct"],"gemini":["tokenrouter"],"agnes":null}'::jsonb,
    '{"gemini":{"directModel":"gemini-3.5-flash","tokenRouterModel":"google/gemini-3.5-flash-lite"},"openai":{"directModel":"  ","tokenRouterModel":"openai/gpt-5.4-mini"}}'::jsonb
  );
  assert (res->>'version')::integer = saved_settings_ver + 1
    and res->'modelOrder' = '["kimi","gemini","openai","agnes"]'::jsonb
    and res->'enabledModels' = '["kimi","gemini"]'::jsonb
    and res->'defaultChannelOrder' = '["tokenrouter","direct"]'::jsonb
    and res->'channelOrderByModel' = '{"openai":["direct"],"gemini":["tokenrouter"]}'::jsonb
    and res->'modelOverrides' = '{"gemini":{"directModel":"gemini-3.5-flash","tokenRouterModel":"google/gemini-3.5-flash-lite"},"openai":{"tokenRouterModel":"openai/gpt-5.4-mini"}}'::jsonb
    and (res->>'updatedBy')::uuid = super_u,
    'Update 1 mismatch: ' || res::text;
  assert res->'inheritsEnvironmentChannelOrder' = 'false'::jsonb,
    'An explicitly saved channel order must override the environment';

  -- Stale version MUST raise PT409
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['agnes'], array['direct'], '{}'::jsonb, '{}'::jsonb)$q$, saved_settings_ver),
    'PT409'
  );

  -- Update 2 & 3: verify ['direct'] and ['tokenrouter'] single-channel defaultChannelOrder values
  res := public.platform_admin_update_ai_settings(
    saved_settings_ver + 1,
    array['kimi', 'gemini', 'openai', 'agnes'],
    array['kimi', 'gemini'],
    array['direct'],
    '{}'::jsonb,
    '{}'::jsonb
  );
  assert (res->>'version')::integer = saved_settings_ver + 2
    and res->'defaultChannelOrder' = '["direct"]'::jsonb;

  res := public.platform_admin_update_ai_settings(
    saved_settings_ver + 2,
    array['kimi', 'gemini', 'openai', 'agnes'],
    array['kimi', 'gemini'],
    array['tokenrouter'],
    '{}'::jsonb,
    '{}'::jsonb
  );
  assert (res->>'version')::integer = saved_settings_ver + 3
    and res->'defaultChannelOrder' = '["tokenrouter"]'::jsonb;

  -- Feature-override validation checks (22023)
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['gemini'], array['direct'], '{}'::jsonb, '{}'::jsonb, '{"bogus":{"modelId":"gemini"}}'::jsonb)$q$, saved_settings_ver + 3),
    '22023'
  );
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['gemini'], array['direct'], '{}'::jsonb, '{}'::jsonb, '{"catalog_finder_grounding":{"modelId":"openai"}}'::jsonb)$q$, saved_settings_ver + 3),
    '22023'
  );
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['gemini'], array['direct'], '{}'::jsonb, '{}'::jsonb, '{"catalog_finder_grounding":{"tokenRouterModel":"google/gemini-2.5-flash"}}'::jsonb)$q$, saved_settings_ver + 3),
    '22023'
  );
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['gemini'], array['direct'], '{}'::jsonb, '{}'::jsonb, '{"copilot":{"directModel":"../bad"}}'::jsonb)$q$, saved_settings_ver + 3),
    '22023'
  );
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['agnes','gemini'], array['direct'], '{}'::jsonb, '{}'::jsonb, '{"copilot":{"modelId":"agnes","channelOrder":["tokenrouter"]}}'::jsonb)$q$, saved_settings_ver + 3),
    '22023'
  );
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_ai_settings(%s, array['agnes','gemini','openai','kimi'], array['agnes','gemini'], array['direct'], '{}'::jsonb, '{}'::jsonb, '{"copilot":{"modelId":"agnes","tokenRouterModel":"agnes/custom"}}'::jsonb)$q$, saved_settings_ver + 3),
    '22023'
  );

  -- Update 4: set per-feature overrides for copilot, catalog_finder_vision, catalog_finder_grounding, map_ai_draft
  res := public.platform_admin_update_ai_settings(
    saved_settings_ver + 3,
    array['kimi', 'gemini', 'openai', 'agnes'],
    array['kimi', 'gemini', 'openai'],
    array['tokenrouter', 'direct'],
    '{}'::jsonb,
    '{}'::jsonb,
    '{"copilot":{"modelId":"openai","channelOrder":["tokenrouter","direct"],"tokenRouterModel":"openai/gpt-5.4-mini"},"catalog_finder_vision":{"modelId":"gemini","directModel":"gemini-2.5-flash"},"catalog_finder_grounding":{"directModel":"gemini-2.5-flash"},"map_ai_draft":{"directModel":"gemini-2.5-pro"}}'::jsonb
  );
  assert (res->>'version')::integer = saved_settings_ver + 4
    and res#>>'{featureOverrides,copilot,modelId}' = 'openai'
    and res#>>'{featureOverrides,copilot,tokenRouterModel}' = 'openai/gpt-5.4-mini'
    and res#>>'{featureOverrides,catalog_finder_vision,directModel}' = 'gemini-2.5-flash'
    and res#>>'{featureOverrides,catalog_finder_grounding,directModel}' = 'gemini-2.5-flash'
    and res#>>'{featureOverrides,map_ai_draft,directModel}' = 'gemini-2.5-pro',
    'Update 4 featureOverrides mismatch: ' || res::text;

  -- Legacy 6-arg call (p_feature_overrides omitted = NULL) preserves existing featureOverrides
  res := public.platform_admin_update_ai_settings(
    saved_settings_ver + 4,
    array['kimi', 'gemini', 'openai', 'agnes'],
    array['kimi', 'gemini'],
    array['tokenrouter'],
    '{}'::jsonb,
    '{}'::jsonb
  );
  assert (res->>'version')::integer = saved_settings_ver + 5
    and res#>>'{featureOverrides,copilot,modelId}' = 'openai',
    'Legacy 6-arg update must preserve featureOverrides: ' || res::text;

  -- Explicit empty object clears featureOverrides cleanly
  res := public.platform_admin_update_ai_settings(
    saved_settings_ver + 5,
    array['kimi', 'gemini', 'openai', 'agnes'],
    array['kimi', 'gemini'],
    array['tokenrouter'],
    '{}'::jsonb,
    '{}'::jsonb,
    '{}'::jsonb
  );
  assert (res->>'version')::integer = saved_settings_ver + 6
    and res->'featureOverrides' = '{}'::jsonb,
    'Explicit empty featureOverrides must clear cleanly: ' || res::text;

  -- ==========================================================================
  -- D. Team AI Quotas listing (search & pagination) + CRUD + PT409
  -- ==========================================================================
  -- Search by unique tag finds our 3 teams
  res := public.platform_admin_list_team_ai_quotas(unique_tag, 2, 0);
  assert (res->>'total')::integer = 3
    and (res->>'limit')::integer = 2
    and (res->>'offset')::integer = 0
    and res->>'usageYm' = ym
    and jsonb_array_length(res->'items') = 2,
    'Pagination page 1 mismatch: ' || res::text;

  res := public.platform_admin_list_team_ai_quotas(unique_tag, 2, 2);
  assert (res->>'total')::integer = 3
    and jsonb_array_length(res->'items') = 1,
    'Pagination page 2 mismatch: ' || res::text;

  -- Search with literal % and _ escapes wildcards properly
  res := public.platform_admin_list_team_ai_quotas('Beta_100%', 10, 0);
  assert (res->>'total')::integer = 1
    and (res#>>'{items,0,teamId}')::uuid = team_beta,
    'Escaped wildcard search mismatch: ' || res::text;

  -- Search by team UUID
  res := public.platform_admin_list_team_ai_quotas(team_alpha::text, 10, 0);
  assert (res->>'total')::integer = 1
    and (res#>>'{items,0,teamId}')::uuid = team_alpha
    and (res#>>'{items,0,memberCount}')::integer = 2
    and (res#>>'{items,0,eventCount}')::integer = 1
    and (res#>>'{items,0,version}')::integer = 0
    and (res#>>'{items,0,hasCustomQuota}')::boolean = false
    and (res#>>'{items,0,aiEnabled}')::boolean = true
    and (res#>>'{items,0,monthlyCallLimit}')::integer = 500
    and (res#>>'{items,0,usedCalls}')::integer = 0,
    'Team Alpha initial quota item mismatch: ' || res::text;

  -- An administrator can leave a new team's v0 editor open while its first AI call runs.
  item := public.platform_admin_list_team_ai_quotas(team_beta::text, 10, 0)#>'{items,0}';
  assert item->'version' = '0' and item->'hasCustomQuota' = 'false';
  reset role;
  set local role service_role;
  resv := public.tweet_ai_reserve_quota('member', owner_u, team_beta, ev_beta, null, 'kimi', false);
  perform public.tweet_ai_finalize_quota((resv->>'reservationId')::uuid);
  res := public.tweet_ai_upsert_team_quota(team_beta);
  assert res->'version' = '0' and res->'usedCalls' = '1',
    'An empty legacy upsert must not mark the default quota as customized';
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(super_u);
  res := public.platform_admin_list_team_ai_quotas(team_beta::text, 10, 0)#>'{items,0}';
  assert res->'version' = '0' and res->'hasCustomQuota' = 'false' and res->'usedCalls' = '1',
    'First reservation must keep the settings version and default quota status: ' || res::text;
  res := public.platform_admin_update_team_ai_quota(
    team_beta, (item->>'version')::integer, true, array['agnes','gemini','openai','kimi'], true, 500
  );
  assert res->'version' = '1' and res->'hasCustomQuota' = 'true' and res->'usedCalls' = '1',
    'First explicit save must accept the open editor version, even when saving default values';
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_team_ai_quota(%L, 0, true, array['kimi'], true, 100)$q$, team_beta),
    'PT409'
  );

  -- A writer that saw the preceding month must not overwrite the now-advanced usage bucket.
  -- Stage the post-rollover state directly so this check is deterministic at any time of day.
  reset role;
  update private.team_ai_quotas
    set usage_ym = to_char((clock_timestamp() at time zone 'Asia/Tokyo') + interval '1 month', 'YYYY-MM'),
        used_calls = 17
    where team_id = team_beta;
  set local role authenticated;
  perform pg_temp.set_actor(super_u);
  item := public.platform_admin_update_team_ai_quota(team_beta, 1, true, array['kimi'], true, 501);
  assert item->'version' = '2' and item->>'usageYm' = ym and item->'usedCalls' = '0'
    and item->'remainingCalls' = '501', 'The editor returns usage for its own current month';
  reset role;
  assert (select usage_ym > ym and used_calls = 17 from private.team_ai_quotas where team_id = team_beta),
    'Admin edit must preserve a different-month usage bucket';
  set local role service_role;
  item := public.tweet_ai_upsert_team_quota(team_beta, p_monthly_call_limit => 502);
  assert item->'version' = '3' and item->>'usageYm' = ym and item->'usedCalls' = '0'
    and item->'remainingCalls' = '502', 'Legacy upsert returns the same current-month usage view';
  reset role;
  assert (select usage_ym > ym and used_calls = 17 from private.team_ai_quotas where team_id = team_beta),
    'Legacy upsert must also preserve a different-month usage bucket';
  set local role authenticated;
  perform pg_temp.set_actor(super_u);

  -- Team Alpha has no quota row yet: expected_version = 1 MUST fail PT409
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_team_ai_quota(%L, 1, true, array['agnes','gemini','kimi'], true, 300)$q$, team_alpha),
    'PT409'
  );

  -- Create quota row with expected_version = 0 -> becomes version = 1
  item := public.platform_admin_update_team_ai_quota(
    team_alpha, 0, true, array['kimi', 'agnes', 'gemini'], true, 300
  );
  assert (item->>'teamId')::uuid = team_alpha
    and (item->>'version')::integer = 1
    and (item->>'hasCustomQuota')::boolean = true
    and (item->>'monthlyCallLimit')::integer = 300
    and item->'allowedModels' = '["agnes","gemini","kimi"]'::jsonb
    and (item->>'usedCalls')::integer = 0,
    'Team Alpha create quota mismatch: ' || item::text;

  -- Stale expected_version = 0 MUST now fail PT409
  perform pg_temp.expect_err(
    format($q$select public.platform_admin_update_team_ai_quota(%L, 0, true, array['agnes'], true, 100)$q$, team_alpha),
    'PT409'
  );

  -- Update existing row version 1 -> version 2
  item := public.platform_admin_update_team_ai_quota(
    team_alpha, 1, true, array['agnes', 'gemini', 'kimi'], false, 250
  );
  assert (item->>'version')::integer = 2
    and (item->>'allowVision')::boolean = false
    and (item->>'monthlyCallLimit')::integer = 250;

  -- ==========================================================================
  -- E. Service-role runtime integration: tweet_ai_get_platform_settings,
  --    tweet_ai_check_platform_super_admin, tweet_ai_access intersection & ordering,
  --    and used_calls preservation without bumping config version
  -- ==========================================================================
  reset role;
  set local role service_role;

  assert public.tweet_ai_check_platform_super_admin(super_u) = true;
  assert public.tweet_ai_check_platform_super_admin(owner_u) = false;
  assert public.tweet_ai_check_platform_super_admin(anon_auth_u) = false;
  assert public.tweet_ai_check_platform_super_admin(null) = false;

  res := public.tweet_ai_get_platform_settings();
  assert (res->>'version')::integer = saved_settings_ver + 6
    and res->'modelOrder' = '["kimi","gemini","openai","agnes"]'::jsonb
    and res->'enabledModels' = '["kimi","gemini"]'::jsonb
    and res->'featureOverrides' = '{}'::jsonb;

  -- Team Alpha allows ['agnes','gemini','kimi']; platform order=['kimi','gemini','openai','agnes'], enabled=['kimi','gemini']
  -- Effective intersection ordered by platform model_order MUST be ['kimi','gemini']!
  ctx := public.tweet_ai_resolve_context('member', owner_u, team_alpha, ev_alpha, null);
  assert ctx->'platformAiGovernanceVersion' = '1'::jsonb,
    'The existing context RPC must identify a migrated database independently of the settings RPC';
  assert (ctx->>'canUseAi')::boolean = true
    and ctx->'allowedModels' = '["kimi","gemini"]'::jsonb
    and (ctx->>'allowVision')::boolean = false,
    'Resolved context intersection/ordering mismatch: ' || ctx::text;

  -- Globally disabled model ('agnes') MUST be rejected by tweet_ai_reserve_quota with 42501
  perform pg_temp.expect_err(
    format($q$select public.tweet_ai_reserve_quota('member', %L, %L, %L, null, 'agnes', false)$q$, owner_u, team_alpha, ev_alpha),
    '42501'
  );

  -- Allowed & globally enabled model ('kimi') succeeds and increments used_calls WITHOUT bumping version!
  resv := public.tweet_ai_reserve_quota('member', owner_u, team_alpha, ev_alpha, null, 'kimi', false);
  assert (resv->>'usedCalls')::integer = 1;
  perform public.tweet_ai_finalize_quota((resv->>'reservationId')::uuid);

  -- Switch back to super admin: version MUST still be 2, usedCalls = 1, and updating to version 3 preserves usedCalls = 1!
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(super_u);

  res := public.platform_admin_list_team_ai_quotas(team_alpha::text, 10, 0);
  assert (res#>>'{items,0,version}')::integer = 2
    and (res#>>'{items,0,usedCalls}')::integer = 1
    and (res#>>'{items,0,remainingCalls}')::integer = 249,
    'Normal AI call must not bump quota config version: ' || res::text;

  item := public.platform_admin_update_team_ai_quota(
    team_alpha, 2, true, array['agnes', 'gemini', 'openai', 'kimi'], true, 400
  );
  assert (item->>'version')::integer = 3
    and (item->>'usedCalls')::integer = 1
    and (item->>'remainingCalls')::integer = 399
    and (item->>'monthlyCallLimit')::integer = 400,
    'Quota edit must preserve current-month used_calls: ' || item::text;

  -- Global kill switch: enabledModels = [] disables AI across teams
  res := public.platform_admin_update_ai_settings(
    saved_settings_ver + 6,
    array['agnes', 'gemini', 'openai', 'kimi'],
    array[]::text[],
    array['direct', 'tokenrouter'],
    '{}'::jsonb,
    '{}'::jsonb
  );
  assert res->'enabledModels' = '[]'::jsonb;

  reset role;
  set local role service_role;
  ctx := public.tweet_ai_resolve_context('member', owner_u, team_alpha, ev_alpha, null);
  assert (ctx->>'canUseAi')::boolean = false
    and ctx->>'denyReason' = 'no_models_allowed'
    and ctx->'allowedModels' = '[]'::jsonb;
  perform pg_temp.expect_err(
    format($q$select public.tweet_ai_reserve_quota('member', %L, %L, %L, null, 'kimi', false)$q$, owner_u, team_alpha, ev_alpha),
    '42501'
  );

  -- Restore default singleton settings -> backwards-compatible canonical order
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(super_u);
  res := public.platform_admin_update_ai_settings(
    saved_settings_ver + 7,
    array['agnes', 'gemini', 'openai', 'kimi'],
    array['agnes', 'gemini', 'openai', 'kimi'],
    array['direct', 'tokenrouter'],
    '{}'::jsonb,
    '{}'::jsonb
  );

  reset role;
  set local role service_role;
  ctx := public.tweet_ai_resolve_context('member', owner_u, team_alpha, ev_alpha, null);
  assert (ctx->>'canUseAi')::boolean = true
    and ctx->'allowedModels' = '["agnes","gemini","openai","kimi"]'::jsonb;

  reset role;
  -- Every committed governance revision remains attributable, including after later saves.
  -- Normal reservations, finalization and rejected stale edits must not create revisions.
  assert (select count(*) = 8 from private.platform_ai_governance_audit
    where actor_id = super_u and team_id is null
      and version between saved_settings_ver + 1 and saved_settings_ver + 8);
  assert (select (settings#>>'{feature_overrides,copilot,modelId}') = 'openai'
    from private.platform_ai_governance_audit
    where actor_id = super_u and team_id is null and version = saved_settings_ver + 4);
  assert (select array_agg((settings->>'monthly_call_limit')::integer order by version) = array[300,250,400]
    from private.platform_ai_governance_audit where actor_id = super_u and team_id = team_alpha);
  assert not exists (select from private.platform_ai_governance_audit where team_id = team_beta and version = 0);
  assert (select bool_and(not has_table_privilege(r, 'private.platform_ai_governance_audit', p))
    from unnest(array['anon','authenticated','service_role']) r,
         unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) p);
end $$;

-- 3. Wave E2: Platform Super Admin User Directory & Account Governance Verification
do $$
declare
  super_a uuid := gen_random_uuid();
  super_b uuid := gen_random_uuid();
  normal_u uuid := gen_random_uuid();
  dormant_u uuid := gen_random_uuid();
  decoy_u uuid := gen_random_uuid();
  anon_u uuid := gen_random_uuid();
  t_owned uuid := gen_random_uuid();
  ev_owned uuid := gen_random_uuid();
  tag text := 'E2UserGov_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  res jsonb;
  detail jsonb;
  updated jsonb;
  spaces jsonb;
begin
  insert into auth.users(id, is_anonymous, email, raw_user_meta_data, raw_app_meta_data, created_at, last_sign_in_at) values
    (super_a, false, lower(tag) || '_sa@example.com', jsonb_build_object('display_name', tag || ' SuperA'), '{"provider":"google"}'::jsonb, now() - interval '30 days', now() - interval '1 hour'),
    (super_b, false, lower(tag) || '_sb@example.com', jsonb_build_object('display_name', tag || ' SuperB'), '{"provider":"email"}'::jsonb, now() - interval '20 days', now() - interval '2 days'),
    (normal_u, false, lower(tag) || '_norm@example.com', jsonb_build_object('display_name', tag || ' Alice_100%'), '{"provider":"google"}'::jsonb, now() - interval '15 days', now() - interval '3 hours'),
    (decoy_u, false, lower(tag) || '_decoy@example.com', jsonb_build_object('display_name', tag || ' AliceX100Z'), '{"provider":"email"}'::jsonb, now() - interval '10 days', now() - interval '5 days'),
    (dormant_u, false, lower(tag) || '_old@example.com', jsonb_build_object('display_name', tag || ' Dormant'), '{"provider":"email"}'::jsonb, now() - interval '60 days', now() - interval '20 days'),
    (anon_u, true, null, '{}'::jsonb, '{}'::jsonb, now(), now());

  insert into private.platform_super_admins(user_id, note) values
    (super_a, 'E2 verify super A'),
    (super_b, 'E2 verify super B');

  insert into public.teams(id, name, created_by) values (t_owned, tag || ' Team', normal_u);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (t_owned, normal_u, 'owner', 'member', 'active', 'Alice Owner');
  insert into public.events(team_id, id, name, status, membership_mode, starts_at) values
    (t_owned, ev_owned, tag || ' Event', 'active', 'selected', now() + interval '5 days');
  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (t_owned, ev_owned, normal_u, 'lead', 'active');

  -- Non-super-admin (anon & normal authenticated) rejected with 42501
  set local role anon;
  perform pg_temp.set_actor(null);
  perform pg_temp.expect_err('select public.platform_admin_list_users(null, ''all'', 20, 0)', '42501');
  perform pg_temp.expect_err(format('select public.platform_admin_get_user_detail(%L)', normal_u), '42501');
  perform pg_temp.expect_err(format('select public.platform_admin_update_user_governance(%L, 0, true, ''bad'', ''note'')', normal_u), '42501');
  perform pg_temp.expect_err('select * from private.platform_user_governance', '42501');

  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(normal_u);
  perform pg_temp.expect_err('select public.platform_admin_list_users(null, ''all'', 20, 0)', '42501');
  perform pg_temp.expect_err(format('select public.platform_admin_get_user_detail(%L)', normal_u), '42501');
  perform pg_temp.expect_err(format('select public.platform_admin_update_user_governance(%L, 0, true, ''bad'', ''note'')', normal_u), '42501');
  perform pg_temp.expect_err('select * from private.platform_user_governance', '42501');

  -- Normal user can load workspace before suspension
  spaces := public.list_my_access_spaces();
  assert coalesce((spaces->>'platformSuspended')::boolean, false) = false;
  assert jsonb_array_length(spaces->'teams') = 1, 'Normal user should see their team before suspension';

  -- Super admin lists users, searches with wildcard escaping, checks stats & pagination
  perform pg_temp.set_actor(super_a);
  res := public.platform_admin_list_users(tag, 'all', 2, 0);
  assert (res->>'total')::integer = 5, 'Must exclude anonymous user and match 5 tagged users, got: ' || res::text;
  assert jsonb_array_length(res->'items') = 2, 'Pagination limit=2 must return 2 rows';
  assert (res#>>'{stats,totalUsers}')::integer >= 4;
  assert (res#>>'{stats,activeLast7Days}')::integer >= 3;
  assert (res#>>'{stats,superAdminUsers}')::integer >= 2;

  -- Literal % search escaping
  res := public.platform_admin_list_users('Alice_100%', 'all', 20, 0);
  assert (res->>'total')::integer = 1 and (res#>>'{items,0,userId}')::uuid = normal_u,
    'Wildcard-escaped search must match Alice_100% only: ' || res::text;
  assert (res#>>'{items,0,ownedTeamCount}')::integer = 1
    and (res#>>'{items,0,joinedTeamCount}')::integer = 1
    and (res#>>'{items,0,eventCount}')::integer = 1
    and (res#>>'{items,0,authProvider}') = 'google';

  -- Invalid filter rejected with 22023
  perform pg_temp.expect_err('select public.platform_admin_list_users(null, ''bogus'', 20, 0)', '22023');

  -- Detail RPC returns teams & recent events
  detail := public.platform_admin_get_user_detail(normal_u);
  assert (detail->>'userId')::uuid = normal_u
    and (detail->>'email') = lower(tag) || '_norm@example.com'
    and jsonb_array_length(detail->'teams') = 1
    and (detail#>>'{teams,0,teamId}')::uuid = t_owned
    and (detail#>>'{teams,0,role}') = 'owner'
    and jsonb_array_length(detail->'recentEvents') = 1
    and (detail#>>'{recentEvents,0,eventId}')::uuid = ev_owned,
    'Detail payload mismatch: ' || detail::text;

  -- Anti-self-lock & peer super-admin protection (42501)
  perform pg_temp.expect_err(
    format('select public.platform_admin_update_user_governance(%L, 0, true, ''self lock'', '''')', super_a),
    '42501'
  );
  perform pg_temp.expect_err(
    format('select public.platform_admin_update_user_governance(%L, 0, true, ''peer lock'', '''')', super_b),
    '42501'
  );

  -- Admin note update on peer super admin with is_suspended=false IS allowed
  updated := public.platform_admin_update_user_governance(super_b, 0, false, '', 'Trusted ops peer');
  assert (updated->>'version')::integer = 1 and (updated->>'isSuspended')::boolean = false and (updated->>'adminNote') = 'Trusted ops peer';

  -- Suspend normal user (version 0 -> 1)
  updated := public.platform_admin_update_user_governance(normal_u, 0, true, 'Abusive requests', 'Flagged by ops');
  assert (updated->>'version')::integer = 1
    and (updated->>'isSuspended')::boolean = true
    and (updated->>'suspendReason') = 'Abusive requests'
    and (updated->>'adminNote') = 'Flagged by ops';

  -- PT409 optimistic lock conflict on stale expected_version=0
  perform pg_temp.expect_err(
    format('select public.platform_admin_update_user_governance(%L, 0, false, '''', ''stale'')', normal_u),
    'PT409'
  );

  -- Suspended filter returns normal_u and stats reflect suspended count
  res := public.platform_admin_list_users(tag, 'suspended', 20, 0);
  assert (res->>'total')::integer = 1 and (res#>>'{items,0,userId}')::uuid = normal_u;
  assert (res#>>'{stats,suspendedUsers}')::integer >= 1;

  -- Switch to suspended user: list_my_access_spaces reports platformSuspended=true with empty workspaces, and mutations fail 42501
  perform pg_temp.set_actor(normal_u);
  spaces := public.list_my_access_spaces();
  assert (spaces->>'platformSuspended')::boolean = true
    and (spaces->>'suspendReason') = 'Abusive requests'
    and jsonb_array_length(spaces->'teams') = 0
    and jsonb_array_length(spaces->'events') = 0,
    'Suspended user workspace must be blocked cleanly: ' || spaces::text;

  perform pg_temp.expect_err(
    format('select public.create_team_event(%L, %L, ''Blocked Event'')', gen_random_uuid(), t_owned),
    '42501'
  );
  perform pg_temp.expect_err(
    format('select public.create_team_and_event(%L, ''Blocked Team'', ''Blocked Event'', ''Alice'')', gen_random_uuid()),
    '42501'
  );

  -- Super admin restores normal user (version 1 -> 2)
  perform pg_temp.set_actor(super_a);
  updated := public.platform_admin_update_user_governance(normal_u, 1, false, '', 'Cleared after review');
  assert (updated->>'version')::integer = 2
    and (updated->>'isSuspended')::boolean = false
    and (updated->>'suspendReason') = ''
    and (updated->>'adminNote') = 'Cleared after review';

  -- Restored user immediately regains workspace access and can create an event
  perform pg_temp.set_actor(normal_u);
  spaces := public.list_my_access_spaces();
  assert coalesce((spaces->>'platformSuspended')::boolean, false) = false
    and jsonb_array_length(spaces->'teams') = 1;
  assert (public.create_team_event(gen_random_uuid(), t_owned, 'Restored Event')->>'teamId')::uuid = t_owned;

  reset role;
end $$;

select 'platform super admin verification passed' as verification;
rollback;
