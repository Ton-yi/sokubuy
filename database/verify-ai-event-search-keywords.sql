begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local plpgsql.check_asserts = on;

create function pg_temp.set_actor(actor uuid, anonymous boolean default false) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(actor::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', actor,
    'role', case when actor is null then 'anon' else 'authenticated' end,
    'is_anonymous', anonymous
  )::text, true);
end;
$$;

create function pg_temp.expect_error(statement text, expected text) returns void
language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlstate = expected then return; end if;
    raise;
  end;
  raise exception 'Expected SQLSTATE % for: %', expected, statement;
end;
$$;

do $verify$
declare
  t uuid := gen_random_uuid();
  other_team uuid := gen_random_uuid();
  e1 uuid := gen_random_uuid();
  e2 uuid := gen_random_uuid();
  other_event uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
  lead_id uuid := gen_random_uuid();
  runner_id uuid := gen_random_uuid();
  viewer_id uuid := gen_random_uuid();
  outsider_id uuid := gen_random_uuid();
  anon_id uuid := gen_random_uuid();
  signature text;
  actor uuid;
  res jsonb;
  spaces jsonb;
  dir jsonb;
  ctx jsonb;
  entry jsonb;
  kw_300 text := repeat('あ', 300);
  kw_301 text := repeat('あ', 301);
begin
  -- 1. Column & constraint existence
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'events'
      and column_name = 'search_keywords' and data_type = 'text' and is_nullable = 'YES'
  ) then
    raise exception 'Missing nullable text column public.events.search_keywords.';
  end if;

  -- 2. Execute grants & backward-compatible signatures
  foreach signature in array array[
    'public.set_event_search_keywords(uuid,uuid,text)',
    'public.booth_catalog_finder_check_access(uuid,uuid)',
    'public.update_event_management(uuid,uuid,text,text,text)',
    'public.set_event_official_url(uuid,uuid,text)'
  ] loop
    if has_function_privilege('anon', signature, 'execute')
      or not has_function_privilege('authenticated', signature, 'execute') then
      raise exception 'Incorrect execute grants on %', signature;
    end if;
  end loop;

  -- 3. Seed fixture
  insert into auth.users(id, is_anonymous)
    select id, id = anon_id from unnest(array[
      owner_id, admin_id, lead_id, runner_id, viewer_id, outsider_id, anon_id
    ]) id;

  insert into public.teams(id, name, created_by) values
    (t, 'Catalog Finder Team', owner_id),
    (other_team, 'Other Team', outsider_id);

  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (t, owner_id, 'owner', 'member', 'active', 'Owner'),
    (t, admin_id, 'admin', 'member', 'active', 'Admin'),
    (t, lead_id, 'member', 'member', 'active', 'Lead'),
    (t, runner_id, 'member', 'member', 'active', 'Runner'),
    (t, viewer_id, 'member', 'event_guest', 'active', 'Viewer'),
    (other_team, outsider_id, 'owner', 'member', 'active', 'Outsider');

  insert into public.events(team_id, id, name, membership_mode, official_url) values
    (t, e1, '冬季同人展 2026', 'selected', 'https://www.comiket.co.jp/'),
    (t, e2, 'M3 秋 2026', 'selected', null),
    (other_team, other_event, 'Other Event', 'selected', null);

  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (t, e1, owner_id, 'owner', 'active'),
    (t, e1, lead_id, 'lead', 'active'),
    (t, e1, runner_id, 'runner', 'active'),
    (t, e1, viewer_id, 'viewer', 'active'),
    (t, e2, owner_id, 'owner', 'active');

  -- 4. Table-level CHECK constraint enforces char_length <= 300
  perform pg_temp.expect_error(
    format('update public.events set search_keywords = %L where id = %L', kw_301, e1),
    '23514'
  );
  update public.events set search_keywords = kw_300 where id = e1;
  update public.events set search_keywords = null where id = e1;

  -- 5. RPC authorization: reject anon, runner, viewer, outsider
  set local role authenticated;
  perform pg_temp.set_actor(anon_id, true);
  perform pg_temp.expect_error(
    format('select public.set_event_search_keywords(%L::uuid, %L::uuid, %L)', t, e1, 'C109'),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.booth_catalog_finder_check_access(%L::uuid, %L::uuid)', t, e1),
    '42501'
  );

  foreach actor in array array[runner_id, viewer_id, outsider_id] loop
    perform pg_temp.set_actor(actor, false);
    perform pg_temp.expect_error(
      format('select public.set_event_search_keywords(%L::uuid, %L::uuid, %L)', t, e1, 'C109'),
      '42501'
    );
    perform pg_temp.expect_error(
      format('select public.booth_catalog_finder_check_access(%L::uuid, %L::uuid)', t, e1),
      '42501'
    );
  end loop;

  -- 6. RPC validation & write/read roundtrip by owner, admin, lead
  perform pg_temp.set_actor(owner_id, false);
  perform pg_temp.expect_error(
    format('select public.set_event_search_keywords(%L::uuid, %L::uuid, %L)', t, e1, kw_301),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.set_event_search_keywords(%L::uuid, %L::uuid, %L)', t, e1, E'C109\nコミケ109'),
    '22023'
  );

  res := public.set_event_search_keywords(t, e1, '  C109 コミケ109 コミックマーケット109  ');
  if res->>'teamId' <> t::text
    or res->>'eventId' <> e1::text
    or res->>'searchKeywords' <> 'C109 コミケ109 コミックマーケット109' then
    raise exception 'Unexpected set_event_search_keywords return: %', res;
  end if;

  -- Lead can update and clear to null via whitespace-only input
  perform pg_temp.set_actor(lead_id, false);
  res := public.set_event_search_keywords(t, e1, kw_300);
  if char_length(res->>'searchKeywords') <> 300 then
    raise exception 'Expected 300-char searchKeywords to persist.';
  end if;

  res := public.set_event_search_keywords(t, e1, '   ');
  if (res->'searchKeywords') <> 'null'::jsonb then
    raise exception 'Expected whitespace searchKeywords to normalize to null, got: %', res;
  end if;

  -- Re-set for projection checks
  perform pg_temp.set_actor(admin_id, false);
  res := public.set_event_search_keywords(t, e1, 'C109 コミケ109 冬コミ');
  if res->>'searchKeywords' <> 'C109 コミケ109 冬コミ' then
    raise exception 'Admin update failed: %', res;
  end if;

  -- 7. Check projections in list_my_access_spaces, list_team_activity_directory, booth_catalog_finder_check_access
  perform pg_temp.set_actor(owner_id, false);
  spaces := public.list_my_access_spaces();
  select item into entry from jsonb_array_elements(spaces->'events') item where item->>'id' = e1::text;
  if entry is null or entry->>'searchKeywords' <> 'C109 コミケ109 冬コミ'
    or entry->>'officialUrl' <> 'https://www.comiket.co.jp/' then
    raise exception 'list_my_access_spaces missing searchKeywords or regressed officialUrl: %', entry;
  end if;

  dir := public.list_team_activity_directory(t);
  select item into entry from jsonb_array_elements(dir->'events') item where item->>'id' = e1::text;
  if entry is null or entry->>'searchKeywords' <> 'C109 コミケ109 冬コミ'
    or entry->>'officialUrl' <> 'https://www.comiket.co.jp/' then
    raise exception 'list_team_activity_directory missing searchKeywords or regressed officialUrl: %', entry;
  end if;

  res := public.booth_catalog_finder_check_access(t, e1);
  if (res->>'canWriteTasks')::boolean is not true
    or res->>'eventName' <> '冬季同人展 2026'
    or res->>'searchKeywords' <> 'C109 コミケ109 冬コミ'
    or res->>'officialUrl' <> 'https://www.comiket.co.jp/' then
    raise exception 'Unexpected booth_catalog_finder_check_access output: %', res;
  end if;

  reset role;

  -- 8. Service-role tweet_ai_resolve_context exposes eventSearchKeywords
  ctx := public.tweet_ai_resolve_context('member', owner_id, t, e1, null);
  if ctx->>'eventSearchKeywords' <> 'C109 コミケ109 冬コミ' then
    raise exception 'tweet_ai_resolve_context missing eventSearchKeywords: %', ctx;
  end if;
end;
$verify$;

select 'ai_event_search_keywords_verified' as verification;

rollback;
