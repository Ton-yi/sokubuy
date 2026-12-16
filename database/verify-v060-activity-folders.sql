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
    raise exception 'Expected SQLSTATE % but got % (%) for: %', expected, sqlstate, sqlerrm, statement;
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
  e_legacy uuid := gen_random_uuid();
  other_event uuid := gen_random_uuid();
  other_private_event uuid := gen_random_uuid();

  owner_id uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
  lead_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  runner_id uuid := gen_random_uuid();
  legacy_guest_id uuid := gen_random_uuid();
  guest_id uuid := gen_random_uuid();
  day_id uuid := gen_random_uuid();
  revoked_id uuid := gen_random_uuid();
  outsider_id uuid := gen_random_uuid();
  anon_id uuid := gen_random_uuid();

  day1 date := date '2099-09-10';
  day2 date := date '2099-09-11';

  tbl text;
  signature text;
  tone text;
  kind text;
  bad_val text;
  actor uuid;
  cnt integer;
  res jsonb;
  folder_a uuid;
  folder_b uuid;
  folder_other uuid;
  p_root uuid;
  p_child uuid;
  p_grandchild uuid;
  p_sibling uuid;
  p_other_user uuid;
  p_depth_ids uuid[] := array[]::uuid[];
  p_extra uuid;
  i integer;
  ids uuid[];
  expected_ids uuid[];
begin
  -- 1. Tables exist with RLS enabled and no direct write grants for browser roles
  foreach tbl in array array[
    'team_activity_folders',
    'team_activity_folder_items',
    'personal_activity_folders',
    'personal_activity_folder_items'
  ] loop
    if not exists (
      select 1 from pg_tables
      where schemaname = 'public' and tablename = tbl and rowsecurity
    ) then
      raise exception 'Table public.% missing or RLS disabled', tbl;
    end if;

    if has_table_privilege('anon', format('public.%I', tbl), 'select')
      or has_table_privilege('anon', format('public.%I', tbl), 'insert')
      or has_table_privilege('anon', format('public.%I', tbl), 'update')
      or has_table_privilege('anon', format('public.%I', tbl), 'delete') then
      raise exception 'anon must have zero privileges on public.%', tbl;
    end if;

    if not has_table_privilege('authenticated', format('public.%I', tbl), 'select')
      or has_table_privilege('authenticated', format('public.%I', tbl), 'insert')
      or has_table_privilege('authenticated', format('public.%I', tbl), 'update')
      or has_table_privilege('authenticated', format('public.%I', tbl), 'delete') then
      raise exception 'authenticated must have SELECT-only privilege on public.%', tbl;
    end if;
  end loop;

  -- 2. Function execute grants
  foreach signature in array array[
    'private.activity_folder_name_valid(text)',
    'private.activity_folder_tone_valid(text)',
    'private.activity_folder_icon_valid(text,text)',
    'private.can_read_team_activity_folders(uuid)',
    'private.can_enter_my_activity(uuid,uuid)',
    'public.list_team_activity_folders(uuid)',
    'public.create_team_activity_folder(uuid,text,text,text,text,uuid[])',
    'public.update_team_activity_folder(uuid,uuid,integer,text,text,text,text)',
    'public.delete_team_activity_folder(uuid,uuid,integer)',
    'public.reorder_team_activity_folders(uuid,uuid[],uuid[])',
    'public.set_team_activity_folder_items(uuid,uuid[],uuid,integer)',
    'public.list_personal_activity_folders()',
    'public.create_personal_activity_folder(text,text,text,text,uuid,uuid[])',
    'public.update_personal_activity_folder(uuid,integer,text,text,text,text,uuid,boolean)',
    'public.delete_personal_activity_folder(uuid,integer)',
    'public.reorder_personal_activity_folders(uuid[],uuid[])',
    'public.set_personal_activity_folder_items(uuid[],uuid,integer)'
  ] loop
    if has_function_privilege('anon', signature, 'execute')
      or not has_function_privilege('authenticated', signature, 'execute') then
      raise exception 'Incorrect execute grants on %', signature;
    end if;
  end loop;

  -- Internal-only helpers must NOT be executable by anon or authenticated
  foreach signature in array array[
    'private.can_manage_team_activity_folders(uuid,uuid)',
    'private.can_enter_activity(uuid,uuid,uuid)',
    'private.lock_and_verify_personal_activity_access(uuid,uuid[])'
  ] loop
    if has_function_privilege('anon', signature, 'execute')
      or has_function_privilege('authenticated', signature, 'execute') then
      raise exception 'Internal helper % must not be executable by browser roles', signature;
    end if;
  end loop;

  -- 3. Pure 9x9 validators & folder name validator
  foreach tone in array array[
    'pine', 'sky', 'terracotta', 'indigo', 'sakura', 'amber', 'jade', 'violet', 'slate'
  ] loop
    if not private.activity_folder_tone_valid(tone) then
      raise exception 'Valid folder tone rejected: %', tone;
    end if;
  end loop;

  foreach bad_val in array array['', 'red', 'Pine', 'PINE', 'pine ', 'default'] loop
    if private.activity_folder_tone_valid(bad_val) then
      raise exception 'Invalid folder tone accepted: %', bad_val;
    end if;
  end loop;
  if private.activity_folder_tone_valid(null) then
    raise exception 'NULL folder tone must return false';
  end if;

  foreach kind in array array['music', 'artbook', 'circle', 'square', 'triangle', 'folder', 'torii'] loop
    if not private.activity_folder_icon_valid(kind, null) then
      raise exception 'Valid non-badge icon kind rejected: %', kind;
    end if;
    if private.activity_folder_icon_valid(kind, '') or private.activity_folder_icon_valid(kind, 'A') then
      raise exception 'Non-badge icon kind must reject non-null badgeText: %', kind;
    end if;
  end loop;

  -- Latin badge: 1..3 ASCII alphanumeric
  if not private.activity_folder_icon_valid('latin', 'A')
    or not private.activity_folder_icon_valid('latin', 'M3')
    or not private.activity_folder_icon_valid('latin', 'C10')
    or not private.activity_folder_icon_valid('latin', 'a9Z') then
    raise exception 'Valid latin badge rejected';
  end if;

  foreach bad_val in array array['', ' ', 'C109', 'A-1', 'A 1', 'A_1', 'C1あ', 'Ａ', 'あ'] loop
    if private.activity_folder_icon_valid('latin', bad_val) then
      raise exception 'Invalid latin badge accepted: %', bad_val;
    end if;
  end loop;
  if private.activity_folder_icon_valid('latin', null) then
    raise exception 'NULL latin badge must return false';
  end if;

  -- Kana badge: 1 NFC Hiragana (U+3041..U+3096) or Katakana (U+30A1..U+30FA)
  if not private.activity_folder_icon_valid('kana', 'あ')
    or not private.activity_folder_icon_valid('kana', 'ぁ')
    or not private.activity_folder_icon_valid('kana', 'ゖ')
    or not private.activity_folder_icon_valid('kana', 'ボ')
    or not private.activity_folder_icon_valid('kana', 'ァ')
    or not private.activity_folder_icon_valid('kana', 'ヺ') then
    raise exception 'Valid kana badge rejected';
  end if;

  foreach bad_val in array array[
    '', ' ', 'ボマ', 'あい', 'A', '1', '音', '・', 'ー', 'ヽ', U&'\30DB\3099'
  ] loop
    if private.activity_folder_icon_valid('kana', bad_val) then
      raise exception 'Invalid kana badge accepted: %', bad_val;
    end if;
  end loop;
  if private.activity_folder_icon_valid('kana', null)
    or private.activity_folder_icon_valid('star', null)
    or private.activity_folder_icon_valid(null, null) then
    raise exception 'Invalid icon kind or NULL kana badge accepted';
  end if;

  -- Folder name validation (1..40 trimmed chars, no control chars)
  if not private.activity_folder_name_valid('コミケ精選')
    or not private.activity_folder_name_valid(repeat('あ', 40)) then
    raise exception 'Valid folder name rejected';
  end if;
  foreach bad_val in array array[
    '', '   ', ' leading', 'trailing ', repeat('a', 41), E'bad\nname', E'bad\tname'
  ] loop
    if private.activity_folder_name_valid(bad_val) then
      raise exception 'Invalid folder name accepted: %', bad_val;
    end if;
  end loop;

  -- 4. Seed fixture (multi-team + full role matrix)
  insert into auth.users(id, is_anonymous)
    select id, id = anon_id from unnest(array[
      owner_id, admin_id, lead_id, member_id, runner_id, legacy_guest_id,
      guest_id, day_id, revoked_id, outsider_id, anon_id
    ]) id;

  insert into public.teams(id, name, created_by) values
    (t, 'Stage2 Primary Team', owner_id),
    (other_team, 'Stage2 Other Team', outsider_id);

  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name, joined_at) values
    (t, owner_id, 'owner', 'member', 'active', 'Owner', '2026-01-01T00:00:00Z'),
    (t, admin_id, 'admin', 'member', 'active', 'Admin', '2026-01-02T00:00:00Z'),
    (t, lead_id, 'member', 'member', 'active', 'Event Lead', '2026-01-03T00:00:00Z'),
    (t, member_id, 'member', 'member', 'active', 'Formal Member', '2026-01-04T00:00:00Z'),
    (t, runner_id, 'member', 'member', 'active', 'Cross-Team Runner', '2026-01-05T00:00:00Z'),
    (t, legacy_guest_id, 'guest', 'member', 'active', 'Legacy Formal Guest', '2026-01-06T00:00:00Z'),
    (t, guest_id, 'member', 'event_guest', 'active', 'Event Guest', '2026-01-07T00:00:00Z'),
    (t, day_id, 'member', 'event_guest', 'active', 'Day Guest', '2026-01-08T00:00:00Z'),
    (t, revoked_id, 'member', 'member', 'revoked', 'Revoked Member', '2026-01-09T00:00:00Z'),
    (other_team, outsider_id, 'owner', 'member', 'active', 'Outsider Owner', '2026-01-10T00:00:00Z'),
    (other_team, runner_id, 'member', 'event_guest', 'active', 'Runner Guest In Other', '2026-01-11T00:00:00Z');

  insert into public.events(team_id, id, name, membership_mode, created_at) values
    (t, e1, 'Comic Market 109', 'selected', '2026-02-01T00:00:00Z'),
    (t, e2, 'M3 Autumn 2026', 'selected', '2026-02-02T00:00:00Z'),
    (t, e_legacy, 'Legacy Archive Event', 'legacy', '2026-02-03T00:00:00Z'),
    (other_team, other_event, 'Other Team Shared Event', 'selected', '2026-02-04T00:00:00Z'),
    (other_team, other_private_event, 'Other Team Private Event', 'selected', '2026-02-05T00:00:00Z');

  insert into public.event_members(team_id, event_id, user_id, role, status, joined_at) values
    (t, e1, owner_id, 'owner', 'active', '2026-03-01T00:00:00Z'),
    (t, e1, lead_id, 'lead', 'active', '2026-03-02T00:00:00Z'),
    (t, e1, runner_id, 'runner', 'active', '2026-03-03T00:00:00Z'),
    (t, e1, guest_id, 'viewer', 'active', '2026-03-04T00:00:00Z'),
    (t, e2, owner_id, 'owner', 'active', '2026-03-05T00:00:00Z'),
    (t, e2, runner_id, 'runner', 'active', '2026-03-06T00:00:00Z'),
    (other_team, other_event, outsider_id, 'owner', 'active', '2026-03-07T00:00:00Z'),
    (other_team, other_event, runner_id, 'runner', 'active', '2026-03-08T00:00:00Z'),
    (other_team, other_private_event, outsider_id, 'owner', 'active', '2026-03-09T00:00:00Z');

  insert into public.event_days(team_id, event_id, day) values
    (t, e1, day1),
    (t, e1, day2);

  insert into private.event_day_members(team_id, event_id, user_id, day, active) values
    (t, e1, day_id, day1, true);

  -- 5. Team folder creation (owner & admin), 9x9 metadata + NFD kana normalization, atomic initial assignment
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);

  -- Direct table write must fail with 42501 even for team owner
  perform pg_temp.expect_error(
    format('insert into public.team_activity_folders(team_id, name) values (%L, ''Direct'')', t),
    '42501'
  );

  -- Create Folder A with latin badge + initial batch assignment [e1, e2]
  res := public.create_team_activity_folder(t, '  コミケ系列  ', 'pine', 'latin', ' CMK ', array[e1, e2, e1]);
  folder_a := (res #>> '{folder,id}')::uuid;
  assert res->'updatedFolderRevisions' = '{}'::jsonb;
  assert res #>> '{folder,scope}' = 'team';
  assert res #>> '{folder,teamId}' = t::text;
  assert (res #> '{folder,parentId}') = 'null'::jsonb;
  assert res #>> '{folder,name}' = 'コミケ系列';
  assert res #>> '{folder,colorTone}' = 'pine';
  assert (res #> '{folder,icon}') = '{"kind":"latin","badgeText":"CMK"}'::jsonb;
  assert (res #>> '{folder,sortOrder}')::integer = 0;
  assert (res #>> '{folder,revision}')::integer = 1;
  assert jsonb_array_length(res #> '{folder,eventIds}') = 2;

  -- Duplicate case-insensitive name in same team rejected with 23505
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''コミケ系列'', ''sky'', ''folder'', null, null)', t),
    '23505'
  );

  -- Invalid tone / icon / badge / name rejected with 22023
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''   '', ''pine'', ''folder'', null, null)', t),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''Bad Tone'', ''crimson'', ''folder'', null, null)', t),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''Null Tone'', null, ''folder'', null, null)', t),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''Bad Icon'', ''pine'', ''star'', null, null)', t),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''Null Icon'', ''pine'', null, null, null)', t),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''Bad Latin'', ''pine'', ''latin'', ''C109'', null)', t),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''Bad Kana'', ''pine'', ''kana'', ''音'', null)', t),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''Bad NonBadge'', ''pine'', ''music'', ''M3'', null)', t),
    '22023'
  );
  -- Cross-team event during creation rejected with 42501
  perform pg_temp.expect_error(
    format('select public.create_team_activity_folder(%L, ''CrossEvent'', ''pine'', ''folder'', null, array[%L::uuid])', t, other_event),
    '42501'
  );

  -- Admin creates Folder B with NFD decomposed kana ('ホ' + combining dakuten -> 'ボ')
  perform pg_temp.set_actor(admin_id);
  res := public.create_team_activity_folder(t, 'ボマス合集', 'sakura', 'kana', U&'\30DB\3099', null);
  folder_b := (res #>> '{folder,id}')::uuid;
  assert (res #> '{folder,icon}') = '{"kind":"kana","badgeText":"ボ"}'::jsonb;
  assert (res #>> '{folder,colorTone}')::text = 'sakura';
  assert (res #>> '{folder,sortOrder}')::integer = 1;

  -- Outsider can create same folder name in other_team without collision
  perform pg_temp.set_actor(outsider_id);
  res := public.create_team_activity_folder(other_team, 'コミケ系列', 'indigo', 'torii', null, array[other_event]);
  folder_other := (res #>> '{folder,id}')::uuid;
  assert res #>> '{folder,teamId}' = other_team::text;

  -- 6. Team folder role matrix:
  --    - formal member / event lead / runner / legacy formal guest: READ-ONLY
  --    - event_guest / day_guest / revoked / outsider / anon / null: NO ACCESS (RPC 42501 & RLS 0 rows)
  foreach actor in array array[lead_id, member_id, runner_id, legacy_guest_id] loop
    perform pg_temp.set_actor(actor);
    res := public.list_team_activity_folders(t);
    assert (res->>'canManage')::boolean = false;
    assert jsonb_array_length(res->'folders') = 2;

    -- Direct RLS SELECT sees team t's folders & items only (never other_team)
    select count(*) into cnt from public.team_activity_folders where team_id in (t, other_team);
    assert cnt = 2;
    select count(*) into cnt from public.team_activity_folder_items where team_id in (t, other_team);
    assert cnt = 2;

    -- All writes rejected with 42501 (even for event lead!)
    perform pg_temp.expect_error(
      format('select public.create_team_activity_folder(%L, ''Denied'', ''pine'', ''folder'', null, null)', t),
      '42501'
    );
    perform pg_temp.expect_error(
      format('select public.update_team_activity_folder(%L, %L, 1, ''Hijack'', ''sky'', ''folder'', null)', t, folder_a),
      '42501'
    );
    perform pg_temp.expect_error(
      format('select public.delete_team_activity_folder(%L, %L, 1)', t, folder_a),
      '42501'
    );
    perform pg_temp.expect_error(
      format('select public.reorder_team_activity_folders(%L, array[%L::uuid, %L::uuid], array[%L::uuid, %L::uuid])', t, folder_b, folder_a, folder_a, folder_b),
      '42501'
    );
    perform pg_temp.expect_error(
      format('select public.set_team_activity_folder_items(%L, array[%L::uuid], %L, null)', t, e1, folder_b),
      '42501'
    );
  end loop;

  -- event_guest (full & day), revoked, outsider, anon, null: strictly forbidden on team t
  foreach actor in array array[guest_id, day_id, revoked_id, outsider_id, anon_id, null] loop
    perform pg_temp.set_actor(actor, actor is not distinct from anon_id);
    perform pg_temp.expect_error(format('select public.list_team_activity_folders(%L)', t), '42501');
    perform pg_temp.expect_error(
      format('select public.create_team_activity_folder(%L, ''GuestTry'', ''pine'', ''folder'', null, null)', t),
      '42501'
    );
    perform pg_temp.expect_error(
      format('select public.set_team_activity_folder_items(%L, array[%L::uuid], %L, null)', t, e1, folder_a),
      '42501'
    );

    -- Direct RLS SELECT sees 0 rows of team t
    select count(*) into cnt from public.team_activity_folders where team_id = t;
    assert cnt = 0;
    select count(*) into cnt from public.team_activity_folder_items where team_id = t;
    assert cnt = 0;
  end loop;

  -- Cross-team isolation for owner_id
  perform pg_temp.set_actor(owner_id);
  perform pg_temp.expect_error(format('select public.list_team_activity_folders(%L)', other_team), '42501');
  perform pg_temp.expect_error(
    format('select public.update_team_activity_folder(%L, %L, 1, ''Cross'', ''sky'', ''folder'', null)', t, folder_other),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.delete_team_activity_folder(%L, %L, 1)', t, folder_other),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.set_team_activity_folder_items(%L, array[%L::uuid], %L, null)', t, other_event, folder_a),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.set_team_activity_folder_items(%L, array[%L::uuid], %L, null)', t, e1, folder_other),
    '42501'
  );

  -- 7. Team folder update, PT409 conflict, concurrent reorder PT409, batch move (bumping revisions), unfile & delete
  res := public.update_team_activity_folder(t, folder_a, 1, 'コミケ厳選', 'violet', 'artbook', null);
  assert (res #>> '{folder,revision}')::integer = 2;
  assert res #>> '{folder,name}' = 'コミケ厳選';
  assert res #>> '{folder,colorTone}' = 'violet';
  assert (res #> '{folder,icon}') = '{"kind":"artbook"}'::jsonb;

  -- Stale revision on update, delete, and assign must raise PT409
  perform pg_temp.expect_error(
    format('select public.update_team_activity_folder(%L, %L, 1, ''Stale'', ''pine'', ''folder'', null)', t, folder_a),
    'PT409'
  );
  perform pg_temp.expect_error(
    format('select public.delete_team_activity_folder(%L, %L, 1)', t, folder_a),
    'PT409'
  );
  perform pg_temp.expect_error(
    format('select public.set_team_activity_folder_items(%L, array[%L::uuid], %L, 1)', t, e_legacy, folder_a),
    'PT409'
  );

  -- Case-insensitive duplicate rename check -> 23505
  perform pg_temp.expect_error(
    format('select public.update_team_activity_folder(%L, %L, 2, ''ボマス合集'', ''pine'', ''folder'', null)', t, folder_a),
    '23505'
  );

  -- Reorder: stale subset / mismatched expected order must raise PT409; non-permutation raises 22023
  perform pg_temp.expect_error(
    format('select public.reorder_team_activity_folders(%L, array[%L::uuid], array[%L::uuid])', t, folder_a, folder_a),
    'PT409'
  );
  perform pg_temp.expect_error(
    format('select public.reorder_team_activity_folders(%L, array[%L::uuid, %L::uuid], array[%L::uuid, %L::uuid])', t, folder_a, folder_b, folder_b, folder_a),
    'PT409'
  );
  perform pg_temp.expect_error(
    format('select public.reorder_team_activity_folders(%L, array[%L::uuid, %L::uuid], array[%L::uuid, %L::uuid])', t, folder_a, gen_random_uuid(), folder_a, folder_b),
    '22023'
  );
  res := public.reorder_team_activity_folders(t, array[folder_b, folder_a], array[folder_a, folder_b]);
  assert res #>> '{folders,0,id}' = folder_b::text;
  assert (res #>> '{folders,0,sortOrder}')::integer = 0;
  assert (res #>> '{folders,0,revision}')::integer = 2;
  assert res #>> '{folders,1,id}' = folder_a::text;
  assert (res #>> '{folders,1,sortOrder}')::integer = 1;
  assert (res #>> '{folders,1,revision}')::integer = 3;

  -- Second concurrent client still using old expected order [folder_a, folder_b] must fail with PT409
  perform pg_temp.expect_error(
    format('select public.reorder_team_activity_folders(%L, array[%L::uuid, %L::uuid], array[%L::uuid, %L::uuid])', t, folder_a, folder_b, folder_a, folder_b),
    'PT409'
  );

  -- Single-folder exclusivity: move e2 from folder_a (rev 3) -> folder_b (rev 2) + add e_legacy
  -- Must bump BOTH folder_a (3 -> 4) and folder_b (2 -> 3) so stale delete with rev 2 is blocked by PT409!
  res := public.set_team_activity_folder_items(t, array[e2, e_legacy], folder_b, 2);
  assert (res->>'affectedCount')::integer = 2;
  assert res->>'folderId' = folder_b::text;
  assert (res #>> array['updatedFolderRevisions', folder_a::text])::integer = 4;
  assert (res #>> array['updatedFolderRevisions', folder_b::text])::integer = 3;
  select count(*) into cnt from public.team_activity_folder_items where team_id = t and event_id = e2;
  assert cnt = 1;
  select count(*) into cnt from public.team_activity_folder_items where team_id = t and folder_id = folder_a;
  assert cnt = 1;
  select count(*) into cnt from public.team_activity_folder_items where team_id = t and folder_id = folder_b;
  assert cnt = 2;

  -- Stale delete of folder_b with pre-assignment revision 2 must fail with PT409!
  perform pg_temp.expect_error(
    format('select public.delete_team_activity_folder(%L, %L, 2)', t, folder_b),
    'PT409'
  );

  -- Unfile e1 (p_folder_id = null) returns it to derived unfiled state and bumps folder_a (4 -> 5)
  res := public.set_team_activity_folder_items(t, array[e1], null, null);
  assert (res->>'affectedCount')::integer = 1;
  assert (res->'folderId') = 'null'::jsonb;
  assert (res #>> array['updatedFolderRevisions', folder_a::text])::integer = 5;
  select count(*) into cnt from public.team_activity_folder_items where team_id = t and event_id = e1;
  assert cnt = 0;

  -- Deleting folder_b with current revision 3 cascades item mappings, preserves public.events rows
  res := public.delete_team_activity_folder(t, folder_b, 3);
  assert (res->>'deleted')::boolean = true;
  assert (res->>'unfiledEventCount')::integer = 2;
  select count(*) into cnt from public.team_activity_folder_items where team_id = t and folder_id = folder_b;
  assert cnt = 0;
  reset role;
  assert (select count(*) = 3 from public.events where team_id = t and id in (e1, e2, e_legacy));

  -- 8. Personal cross-team folders: isolation, cross-team filing, hierarchy, revocation & PT409
  set local role authenticated;
  perform pg_temp.set_actor(runner_id);

  -- Direct table write must fail with 42501
  perform pg_temp.expect_error(
    format('insert into public.personal_activity_folders(user_id, name) values (%L, ''Direct'')', runner_id),
    '42501'
  );

  -- runner_id creates root folder and files events from BOTH team t (e1) and other_team (other_event) atomically!
  res := public.create_personal_activity_folder('大型総合', 'jade', 'torii', null, null, array[e1, other_event]);
  p_root := (res #>> '{folder,id}')::uuid;
  assert res #>> '{folder,scope}' = 'personal';
  assert (res #> '{folder,parentId}') = 'null'::jsonb;
  assert jsonb_array_length(res #> '{folder,eventIds}') = 2;

  -- runner_id cannot file other_private_event (no access) -> 42501, atomic rollback
  perform pg_temp.expect_error(
    format('select public.set_personal_activity_folder_items(array[%L::uuid, %L::uuid], %L, null)', e2, other_private_event, p_root),
    '42501'
  );
  select count(*) into cnt from public.personal_activity_folder_items where user_id = runner_id and event_id = e2;
  assert cnt = 0;

  -- Nested child & grandchild + exclusive move of e1 from p_root -> p_child (bumps p_root rev 1 -> 2!)
  res := public.create_personal_activity_folder('コミケ歴代', 'amber', 'latin', 'C10', p_root, array[e1]);
  p_child := (res #>> '{folder,id}')::uuid;
  assert (res #>> array['updatedFolderRevisions', p_root::text])::integer = 2;
  assert res #>> '{folder,parentId}' = p_root::text;
  select count(*) into cnt from public.personal_activity_folder_items where user_id = runner_id and event_id = e1;
  assert cnt = 1;
  select count(*) into cnt from public.personal_activity_folder_items where user_id = runner_id and folder_id = p_root;
  assert cnt = 1;
  -- Stale delete of p_root with rev 1 must fail with PT409 because e1 moved out of p_root
  perform pg_temp.expect_error(
    format('select public.delete_personal_activity_folder(%L, 1)', p_root),
    'PT409'
  );

  res := public.create_personal_activity_folder('夏コミ枠', 'sky', 'kana', 'な', p_child, array[e2]);
  p_grandchild := (res #>> '{folder,id}')::uuid;
  assert res #>> '{folder,parentId}' = p_child::text;

  res := public.create_personal_activity_folder('音系チェック', 'slate', 'music', null, null, null);
  p_sibling := (res #>> '{folder,id}')::uuid;

  -- Hierarchy invariants: self-parent & cycle rejected with 22023 (p_root is now rev 2)
  perform pg_temp.expect_error(
    format('select public.update_personal_activity_folder(%L, 2, ''大型総合'', ''jade'', ''torii'', null, %L, true)', p_root, p_root),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.update_personal_activity_folder(%L, 2, ''大型総合'', ''jade'', ''torii'', null, %L, true)', p_root, p_grandchild),
    '22023'
  );

  -- Preserve parent when p_update_parent = false
  res := public.update_personal_activity_folder(p_child, 1, 'コミケ歴代改', 'terracotta', 'square', null, null, false);
  assert res #>> '{folder,parentId}' = p_root::text;
  assert (res #>> '{folder,revision}')::integer = 2;

  -- Stale revision on personal update, delete, assign, and reorder -> PT409
  perform pg_temp.expect_error(
    format('select public.update_personal_activity_folder(%L, 1, ''Stale'', ''pine'', ''folder'', null, null, false)', p_child),
    'PT409'
  );
  perform pg_temp.expect_error(
    format('select public.delete_personal_activity_folder(%L, 1)', p_child),
    'PT409'
  );
  perform pg_temp.expect_error(
    format('select public.set_personal_activity_folder_items(array[%L::uuid], %L, 1)', e2, p_child),
    'PT409'
  );
  perform pg_temp.expect_error(
    format('select public.reorder_personal_activity_folders(array[%L::uuid, %L::uuid], array[%L::uuid, %L::uuid])', p_root, p_child, p_root, p_child),
    'PT409'
  );

  -- Max depth 6 enforcement (0=root -> 1 -> 2 -> 3 -> 4 -> 5 -> 6 allowed; depth 7 rejected with 23514)
  p_depth_ids := array[p_root, p_child, p_grandchild];
  for i in 3..6 loop
    res := public.create_personal_activity_folder('Depth-' || i::text, 'pine', 'folder', null, p_depth_ids[i], null);
    p_depth_ids := array_append(p_depth_ids, (res #>> '{folder,id}')::uuid);
  end loop;
  -- Depth 7 child under depth-6 node rejected with 23514
  perform pg_temp.expect_error(
    format('select public.create_personal_activity_folder(''Depth-7'', ''pine'', ''folder'', null, %L, null)', p_depth_ids[7]),
    '23514'
  );
  -- Reparenting a 2-level subtree (p_sibling <- p_extra) under depth-5 node must also fail with 23514
  res := public.create_personal_activity_folder('SubLeaf', 'pine', 'folder', null, p_sibling, null);
  p_extra := (res #>> '{folder,id}')::uuid;
  perform pg_temp.expect_error(
    format('select public.update_personal_activity_folder(%L, 1, ''音系チェック'', ''slate'', ''music'', null, %L, true)', p_sibling, p_depth_ids[6]),
    '23514'
  );
  -- Clean up depth test nodes (7..4 and p_extra)
  perform public.delete_personal_activity_folder(p_extra, 1);
  for i in reverse 7..4 loop
    perform public.delete_personal_activity_folder(p_depth_ids[i], 1);
  end loop;

  -- Deleting middle parent (p_child) lifts p_grandchild to p_root and keeps p_grandchild's items intact!
  res := public.delete_personal_activity_folder(p_child, 2);
  assert (res->>'deleted')::boolean = true;
  assert (res->>'unfiledEventCount')::integer = 1;
  assert (res->>'reparentedChildCount')::integer = 1;
  res := public.list_personal_activity_folders();
  assert exists (
    select 1 from jsonb_array_elements(res->'folders') f
    where f->>'id' = p_grandchild::text
      and f->>'parentId' = p_root::text
      and (f->>'revision')::integer = 2
      and (f->'eventIds') @> to_jsonb(e2::text)
  );

  -- Reparent p_grandchild to root (p_update_parent = true, p_parent_id = null)
  res := public.update_personal_activity_folder(p_grandchild, 2, '夏コミ枠', 'sky', 'kana', 'な', null, true);
  assert (res #> '{folder,parentId}') = 'null'::jsonb;
  assert (res #>> '{folder,revision}')::integer = 3;

  -- Reorder personal folders succeeds with exact expected order, and concurrent stale reorder fails with PT409
  expected_ids := array[p_root, p_grandchild, p_sibling];
  ids := array[p_sibling, p_grandchild, p_root];
  res := public.reorder_personal_activity_folders(ids, expected_ids);
  assert res #>> '{folders,0,id}' = p_sibling::text;
  assert res #>> '{folders,1,id}' = p_grandchild::text;
  assert res #>> '{folders,2,id}' = p_root::text;
  perform pg_temp.expect_error(
    format('select public.reorder_personal_activity_folders(%L::uuid[], %L::uuid[])', array[p_grandchild, p_sibling, p_root], expected_ids),
    'PT409'
  );

  -- 9. Cross-user isolation on personal folders
  perform pg_temp.set_actor(owner_id);
  select count(*) into cnt from public.personal_activity_folders where user_id = runner_id;
  assert cnt = 0;
  select count(*) into cnt from public.personal_activity_folder_items where user_id = runner_id;
  assert cnt = 0;

  perform pg_temp.expect_error(
    format('select public.create_personal_activity_folder(''CrossParent'', ''pine'', ''folder'', null, %L, null)', p_root),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.update_personal_activity_folder(%L, 1, ''Steal'', ''pine'', ''folder'', null, null, false)', p_root),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.delete_personal_activity_folder(%L, 1)', p_root),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.set_personal_activity_folder_items(array[%L::uuid], %L, null)', e1, p_root),
    '42501'
  );

  -- Formal member who has NOT joined selected e1 cannot file e1 personally, but CAN file e_legacy
  perform pg_temp.set_actor(member_id);
  res := public.create_personal_activity_folder('Member Personal', 'pine', 'circle', null, null, array[e_legacy]);
  p_other_user := (res #>> '{folder,id}')::uuid;
  assert jsonb_array_length(res #> '{folder,eventIds}') = 1;
  perform pg_temp.expect_error(
    format('select public.set_personal_activity_folder_items(array[%L::uuid], %L, null)', e1, p_other_user),
    '42501'
  );

  -- event_guest & day_guest CAN use their own personal folders for e1 only (NOT e2, NOT e_legacy)
  foreach actor in array array[guest_id, day_id] loop
    perform pg_temp.set_actor(actor);
    res := public.create_personal_activity_folder('My Guest Folder', 'sky', 'triangle', null, null, array[e1]);
    p_other_user := (res #>> '{folder,id}')::uuid;
    assert jsonb_array_length(res #> '{folder,eventIds}') = 1;
    perform pg_temp.expect_error(
      format('select public.set_personal_activity_folder_items(array[%L::uuid], %L, null)', e2, p_other_user),
      '42501'
    );
    perform pg_temp.expect_error(
      format('select public.set_personal_activity_folder_items(array[%L::uuid], %L, null)', e_legacy, p_other_user),
      '42501'
    );
  end loop;

  -- Revocation immediately hides revoked event from BOTH RLS SELECT and personal folder RPC
  reset role;
  update public.event_members set status = 'revoked'
    where (team_id, event_id, user_id) = (t, e1, guest_id);
  set local role authenticated;
  perform pg_temp.set_actor(guest_id);
  select count(*) into cnt from public.personal_activity_folder_items where user_id = guest_id and event_id = e1;
  assert cnt = 0;
  res := public.list_personal_activity_folders();
  assert jsonb_array_length(res #> '{folders,0,eventIds}') = 0;
  -- Deleting guest_id's folder after revocation must report unfiledEventCount = 0 (no hidden-item count leak)
  res := public.delete_personal_activity_folder((res #>> '{folders,0,id}')::uuid, (res #>> '{folders,0,revision}')::integer);
  assert (res->>'deleted')::boolean = true;
  assert (res->>'unfiledEventCount')::integer = 0;

  -- Revoked team member cannot file e_legacy; anon & null cannot access personal folders at all
  perform pg_temp.set_actor(revoked_id);
  res := public.create_personal_activity_folder('Revoked Empty', 'slate', 'folder', null, null, null);
  perform pg_temp.expect_error(
    format('select public.set_personal_activity_folder_items(array[%L::uuid], %L, null)', e_legacy, (res #>> '{folder,id}')::uuid),
    '42501'
  );

  foreach actor in array array[anon_id, null] loop
    perform pg_temp.set_actor(actor, actor is not distinct from anon_id);
    perform pg_temp.expect_error('select public.list_personal_activity_folders()', '42501');
    perform pg_temp.expect_error(
      'select public.create_personal_activity_folder(''Anon'', ''pine'', ''folder'', null, null, null)',
      '42501'
    );
  end loop;

  reset role;
end $verify$;

select 'v060_activity_folders_verified' as verification;
rollback;
