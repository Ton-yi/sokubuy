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
  bucket constant text := 'stallrun-event-banners';
  t uuid := gen_random_uuid();
  other_team uuid := gen_random_uuid();
  e1 uuid := gen_random_uuid();
  e2 uuid := gen_random_uuid();
  e_legacy uuid := gen_random_uuid();
  other_event uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid();
  admin_id uuid := gen_random_uuid();
  lead_id uuid := gen_random_uuid();
  member_id uuid := gen_random_uuid();
  runner_id uuid := gen_random_uuid();
  guest_id uuid := gen_random_uuid();
  day_id uuid := gen_random_uuid();
  revoked_id uuid := gen_random_uuid();
  outsider_id uuid := gen_random_uuid();
  anon_id uuid := gen_random_uuid();
  venue_id uuid := gen_random_uuid();
  venue2_id uuid := gen_random_uuid();
  hall1_id uuid := gen_random_uuid();
  hall2_id uuid := gen_random_uuid();
  day1 date := date '2099-08-10';
  day2 date := date '2099-08-11';
  prefix text := t::text || '/' || e1::text || '/';
  path_a text := prefix || gen_random_uuid()::text || '.webp';
  path_b text := prefix || gen_random_uuid()::text || '.jpg';
  path_c text := prefix || gen_random_uuid()::text || '.png';
  media_a uuid;
  media_b uuid;
  media_c uuid;
  crop_1 constant jsonb := '{"landscape":{"x":0,"y":0.125,"width":1,"height":0.75},"portrait":{"x":0.25,"y":0,"width":0.5,"height":1}}'::jsonb;
  crop_2 constant jsonb := '{"landscape":{"x":0.1,"y":0.1,"width":0.8,"height":0.6},"portrait":{"x":0.3,"y":0.05,"width":0.4,"height":0.9}}'::jsonb;
  signature text;
  actor uuid;
  bad_url text;
  bad_crop jsonb;
  res jsonb;
  dir jsonb;
  spaces jsonb;
  entry jsonb;
  entry2 jsonb;
  entry_legacy jsonb;
  draft1 uuid := gen_random_uuid();
  draft2 uuid := gen_random_uuid();
  map1 uuid;
  map2 uuid;
  b1 uuid;
  b2 uuid;
  t3 uuid;
  map_file1 constant jsonb := '{"format":"stallrun.map-template.v1","name":"East Hall 1","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"c1","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}'::jsonb;
  map_file2 constant jsonb := '{"format":"stallrun.map-template.v1","name":"West Hall 1","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"c2","prefix":"B","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.2,"y":0.2,"width":0.1,"height":0.1}}]}'::jsonb;
begin
  -- 1. Grants & backward-compatible signatures
  foreach signature in array array[
    'private.event_official_url_valid(text)',
    'private.dual_aspect_crop_valid(jsonb)',
    'public.set_event_official_url(uuid,uuid,text)',
    'public.set_event_banner_with_crop(uuid,uuid,text,jsonb,boolean)',
    'public.discard_unattached_event_banner(uuid,uuid,text)',
    'public.set_event_banner(uuid,uuid,text)',
    'public.update_event_management(uuid,uuid,text,text,text)'
  ] loop
    if has_function_privilege('anon', signature, 'execute')
      or not has_function_privilege('authenticated', signature, 'execute') then
      raise exception 'Incorrect execute grants on %', signature;
    end if;
  end loop;

  -- 2. Pure SQL validators: official_url (must match TS normalizeEventOfficialUrl)
  if not private.event_official_url_valid('https://comiket.co.jp/')
    or not private.event_official_url_valid('http://example.com/path?a=1&b=2#top')
    or not private.event_official_url_valid('https://x.com/comiket_air')
    or not private.event_official_url_valid('https://example.com:65535/ok')
    or not private.event_official_url_valid('http://203.0.113.10:8080/event')
    or not private.event_official_url_valid('https://xn--r8jz45g.jp/') then
    raise exception 'Valid official URL rejected by private.event_official_url_valid';
  end if;

  foreach bad_url in array array[
    '',
    '   ',
    'javascript:alert(1)',
    'data:text/html,hi',
    'ftp://example.com/file',
    'https://user:pass@example.com/',
    'https://user@example.com/',
    'https://example.com/with space',
    E'https://example.com/line\nbreak',
    E'https://example.com/back\\slash',
    'https://a',
    'https://example.com:0/',
    'https://example.com:080/',
    'https://example.com:65536/',
    'https://example.com:70000/',
    'https://example.com:abc/',
    'https://example.com:80:80/',
    'https://999.999.999.999/',
    'https://-bad.example.com/',
    'https://bad-.example.com/',
    'https://example.com/' || repeat('a', 990)
  ] loop
    if private.event_official_url_valid(bad_url) then
      raise exception 'Invalid official URL unexpectedly accepted: %', bad_url;
    end if;
  end loop;

  -- 3. Pure SQL validators: dual_aspect_crop_valid
  if not private.dual_aspect_crop_valid(crop_1)
    or not private.dual_aspect_crop_valid(crop_2) then
    raise exception 'Valid dual-aspect crop rejected';
  end if;

  if private.dual_aspect_crop_valid(null) then
    raise exception 'NULL dual-aspect crop must return false';
  end if;

  foreach bad_crop in array array[
    '[]'::jsonb,
    '{}'::jsonb,
    '{"landscape":{"x":0,"y":0,"width":1,"height":1}}'::jsonb,
    '{"landscape":{"x":0,"y":0,"width":1,"height":1},"portrait":{"x":0,"y":0,"width":1,"height":1},"extra":{}}'::jsonb,
    '{"landscape":{"x":0,"y":0,"width":1},"portrait":{"x":0,"y":0,"width":1,"height":1}}'::jsonb,
    '{"landscape":{"x":0,"y":0,"width":1,"height":1,"zoom":2},"portrait":{"x":0,"y":0,"width":1,"height":1}}'::jsonb,
    '{"landscape":{"x":"0","y":0,"width":1,"height":1},"portrait":{"x":0,"y":0,"width":1,"height":1}}'::jsonb,
    '{"landscape":{"x":-0.01,"y":0,"width":0.5,"height":0.5},"portrait":{"x":0,"y":0,"width":1,"height":1}}'::jsonb,
    '{"landscape":{"x":0,"y":0,"width":0,"height":0.5},"portrait":{"x":0,"y":0,"width":1,"height":1}}'::jsonb,
    '{"landscape":{"x":0.6,"y":0,"width":0.5,"height":0.5},"portrait":{"x":0,"y":0,"width":1,"height":1}}'::jsonb,
    '{"landscape":{"x":0,"y":0,"width":1,"height":1},"portrait":{"x":0,"y":0.7,"width":0.5,"height":0.4}}'::jsonb
  ] loop
    if private.dual_aspect_crop_valid(bad_crop) then
      raise exception 'Invalid dual-aspect crop unexpectedly accepted: %', bad_crop;
    end if;
  end loop;

  -- 4. Seed fixture
  insert into auth.users(id, is_anonymous)
    select id, id = anon_id from unnest(array[
      owner_id, admin_id, lead_id, member_id, runner_id,
      guest_id, day_id, revoked_id, outsider_id, anon_id
    ]) id;

  insert into public.teams(id, name, created_by) values
    (t, 'Stage1 Team', owner_id),
    (other_team, 'Other Team', outsider_id);

  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name, joined_at) values
    (t, owner_id, 'owner', 'member', 'active', 'Owner', '2026-01-01T00:00:00Z'),
    (t, admin_id, 'admin', 'member', 'active', 'Admin', '2026-01-02T00:00:00Z'),
    (t, lead_id, 'member', 'member', 'active', 'Lead', '2026-01-03T00:00:00Z'),
    (t, member_id, 'member', 'member', 'active', 'Member', '2026-01-04T00:00:00Z'),
    (t, runner_id, 'member', 'member', 'active', 'Runner', '2026-01-05T00:00:00Z'),
    (t, guest_id, 'member', 'event_guest', 'active', 'Guest', '2026-01-06T00:00:00Z'),
    (t, day_id, 'member', 'event_guest', 'active', 'Day Guest', '2026-03-05T00:00:00Z'),
    (t, revoked_id, 'member', 'member', 'revoked', 'Revoked', '2026-01-08T00:00:00Z'),
    (other_team, outsider_id, 'owner', 'member', 'active', 'Outsider', '2026-01-09T00:00:00Z');

  insert into public.events(team_id, id, name, membership_mode, created_at) values
    (t, e1, 'Comic Market 109', 'selected', '2026-02-01T00:00:00Z'),
    (t, e2, 'M3 Autumn 2026', 'selected', '2026-02-02T00:00:00Z'),
    (t, e_legacy, 'Legacy Event', 'legacy', '2026-02-03T00:00:00Z'),
    (other_team, other_event, 'Other Event', 'selected', '2026-02-04T00:00:00Z');

  insert into public.event_members(team_id, event_id, user_id, role, status, joined_at) values
    (t, e1, owner_id, 'owner', 'active', '2026-03-01T00:00:00Z'),
    (t, e1, lead_id, 'lead', 'active', '2026-03-02T00:00:00Z'),
    (t, e1, runner_id, 'runner', 'active', '2026-03-03T00:00:00Z'),
    (t, e1, guest_id, 'viewer', 'active', '2026-03-04T00:00:00Z'),
    (t, e2, owner_id, 'owner', 'active', '2026-04-15T12:00:00Z'),
    (t, e2, runner_id, 'runner', 'active', '2026-04-16T12:00:00Z');

  insert into public.event_days(team_id, event_id, day) values
    (t, e1, day1),
    (t, e1, day2);

  insert into private.event_day_members(team_id, event_id, user_id, day, active) values
    (t, e1, day_id, day1, true);

  insert into public.venues(team_id, id, name) values
    (t, venue_id, 'Tokyo Big Sight'),
    (t, venue2_id, 'Makuhari Messe');
  insert into public.halls(team_id, id, venue_id, name) values
    (t, hall1_id, venue_id, 'East Hall 1'),
    (t, hall2_id, venue2_id, 'Hall 9');
  insert into private.activity_map_venues(team_id, event_id, venue_id, attached_by) values
    (t, e1, venue2_id, owner_id);

  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  perform public.save_map_draft(t, null, draft1, 0, map_file1, jsonb_build_object(
    'venueId', venue_id, 'venueName', 'Tokyo Big Sight', 'hallId', hall1_id, 'hallName', 'East Hall 1'), null, gen_random_uuid());
  perform public.save_map_draft(t, null, draft2, 0, map_file2, jsonb_build_object(
    'venueId', venue2_id, 'venueName', 'Makuhari Messe', 'hallId', hall2_id, 'hallName', 'Hall 9'), null, gen_random_uuid());
  map1 := (public.apply_activity_map_copy_for_day(t, e1, hall1_id, draft1, 1, 0, gen_random_uuid(), day1)->>'published_map_id')::uuid;
  map2 := (public.apply_activity_map_copy_for_day(t, e1, hall2_id, draft2, 1, 0, gen_random_uuid(), day2)->>'published_map_id')::uuid;
  reset role;

  select id into strict b1 from public.event_booths where event_map_id = map1 and cell_key = 'c1' and unit_suffix = 'a';
  select id into strict b2 from public.event_booths where event_map_id = map2 and cell_key = 'c2' and unit_suffix = 'a';

  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  perform public.field_command(t, e1, gen_random_uuid(), jsonb_build_object('type', 'add', 'boothId', b1,
    'itemName', 'Artbook 1', 'customerName', 'Alice', 'quantity', 1, 'unitPriceMinor', 1000, 'note', ''));
  perform public.field_command(t, e1, gen_random_uuid(), jsonb_build_object('type', 'add', 'boothId', b2,
    'itemName', 'Artbook 2', 'customerName', 'Bob', 'quantity', 1, 'unitPriceMinor', 1000, 'note', ''));
  t3 := (public.field_command(t, e1, gen_random_uuid(), jsonb_build_object('type', 'add', 'boothId', b1,
    'itemName', 'Archived Item', 'customerName', 'Carol', 'quantity', 1, 'unitPriceMinor', 500, 'note', ''))->>'taskId')::uuid;
  reset role;
  update public.booth_tasks set archived_at = now() where id = t3;

  media_a := (public.media_register_ready_object(bucket, path_a, 'test-s3', path_a, 'ap-northeast-1',
    owner_id, t, e1, 'image/webp', 1024)->>'id')::uuid;
  media_b := (public.media_register_ready_object(bucket, path_b, 'test-s3', path_b, 'ap-northeast-1',
    admin_id, t, e1, 'image/jpeg', 1024)->>'id')::uuid;
  media_c := (public.media_register_ready_object(bucket, path_c, 'test-s3', path_c, 'ap-northeast-1',
    lead_id, t, e1, 'image/png', 1024)->>'id')::uuid;

  -- 5. Role & cross-team permission isolation
  set local role authenticated;
  foreach actor in array array[member_id, runner_id, guest_id, day_id, revoked_id, outsider_id, anon_id, null] loop
    perform pg_temp.set_actor(actor, actor is not distinct from anon_id);
    perform pg_temp.expect_error(format('select public.set_event_official_url(%L,%L,%L)', t, e1, 'https://comiket.co.jp/'), '42501');
    perform pg_temp.expect_error(format('select public.set_event_banner_with_crop(%L,%L,%L,%L::jsonb)', t, e1, path_a, crop_1::text), '42501');
    perform pg_temp.expect_error(format('select public.discard_unattached_event_banner(%L,%L,%L)', t, e1, path_a), '42501');
  end loop;

  perform pg_temp.set_actor(owner_id);
  perform pg_temp.expect_error(format('select public.set_event_official_url(%L,%L,%L)', other_team, e1, 'https://comiket.co.jp/'), '42501');
  perform pg_temp.expect_error(format('select public.set_event_official_url(%L,%L,%L)', t, other_event, 'https://comiket.co.jp/'), '42501');
  perform pg_temp.expect_error(format('select public.set_event_banner_with_crop(%L,%L,%L,%L::jsonb)', other_team, e1, path_a, crop_1::text), '42501');
  perform pg_temp.expect_error(format('select public.set_event_banner_with_crop(%L,%L,%L,%L::jsonb)', t, other_event, path_a, crop_1::text), '42501');

  -- 6. Official URL set / validation / legacy update_event_management preservation / clear
  foreach actor in array array[owner_id, admin_id, lead_id] loop
    perform pg_temp.set_actor(actor);
    res := public.set_event_official_url(t, e1, '  https://comiket.co.jp/info  ');
    assert res = jsonb_build_object('teamId', t, 'eventId', e1, 'officialUrl', 'https://comiket.co.jp/info');
  end loop;

  perform pg_temp.set_actor(owner_id);
  perform pg_temp.expect_error(format('select public.set_event_official_url(%L,%L,%L)', t, e1, 'javascript:alert(1)'), '22023');
  perform pg_temp.expect_error(format('select public.set_event_official_url(%L,%L,%L)', t, e1, 'https://user@comiket.co.jp/'), '22023');
  perform pg_temp.expect_error(format('select public.set_event_official_url(%L,%L,%L)', t, e1, 'https://comiket.co.jp/has space'), '22023');

  -- Legacy 5-arg update_event_management must preserve official_url
  res := public.update_event_management(t, e1, 'Comic Market 109 Updated', null, null);
  assert res->>'name' = 'Comic Market 109 Updated';
  dir := public.list_team_activity_directory(t);
  select item into strict entry from jsonb_array_elements(dir->'events') item where item->>'id' = e1::text;
  assert entry->>'officialUrl' = 'https://comiket.co.jp/info';
  assert entry ? 'mapBoothHyphenated';

  spaces := public.list_my_access_spaces();
  select item into strict entry from jsonb_array_elements(spaces->'events') item where item->>'id' = e1::text;
  assert entry->>'officialUrl' = 'https://comiket.co.jp/info';
  assert entry ? 'mapBoothHyphenated';

  -- Clear official_url via empty string and null
  res := public.set_event_official_url(t, e1, '   ');
  assert res = jsonb_build_object('teamId', t, 'eventId', e1, 'officialUrl', null);
  res := public.set_event_official_url(t, e1, 'https://comiket.co.jp/final');
  assert res->>'officialUrl' = 'https://comiket.co.jp/final';
  res := public.set_event_official_url(t, e1, null);
  assert res = jsonb_build_object('teamId', t, 'eventId', e1, 'officialUrl', null);

  -- 7. Dual-aspect banner crop save, same-path recrop (no discard), replace (discards old), legacy 3-arg compat
  perform pg_temp.expect_error(format('select public.set_event_banner_with_crop(%L,%L,null,%L::jsonb)', t, e1, crop_1::text), '22023');
  perform pg_temp.expect_error(format('select public.set_event_banner_with_crop(%L,%L,%L,%L::jsonb)', t, e1, path_a, '{"landscape":{"x":0,"y":0,"width":2,"height":1},"portrait":{"x":0,"y":0,"width":1,"height":1}}'::text), '22023');

  res := public.set_event_banner_with_crop(t, e1, path_a, crop_1);
  assert res = jsonb_build_object('teamId', t, 'eventId', e1, 'bannerPath', path_a, 'bannerMediaId', media_a, 'bannerCrop', crop_1);

  -- Re-cropping the SAME banner path with recrop_only=true must update banner_crop without discarding media_a
  res := public.set_event_banner_with_crop(t, e1, path_a, crop_2, true);
  assert res = jsonb_build_object('teamId', t, 'eventId', e1, 'bannerPath', path_a, 'bannerMediaId', media_a, 'bannerCrop', crop_2);
  reset role;
  assert (select status = 'ready' from private.media_objects where id = media_a);
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);

  -- Stale recrop against an outdated path must fail with PT409 and never overwrite or discard current media
  perform pg_temp.expect_error(format('select public.set_event_banner_with_crop(%L,%L,%L,%L::jsonb,true)', t, e1, path_b, crop_1::text), 'PT409');
  reset role;
  assert (select banner_path = path_a and banner_crop = crop_2 from public.events where id = e1);
  assert (select status = 'ready' from private.media_objects where id = media_a);
  assert (select status = 'ready' from private.media_objects where id = media_b);
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);

  -- discard_unattached_event_banner must refuse to discard the active banner, and discard an unattached one
  res := public.discard_unattached_event_banner(t, e1, path_a);
  assert res = jsonb_build_object('discarded', false);
  reset role;
  assert (select status = 'ready' from private.media_objects where id = media_a);
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);

  -- Directory & access spaces expose bannerCrop
  dir := public.list_team_activity_directory(t);
  select item into strict entry from jsonb_array_elements(dir->'events') item where item->>'id' = e1::text;
  assert entry->'bannerCrop' = crop_2;
  spaces := public.list_my_access_spaces();
  select item into strict entry from jsonb_array_elements(spaces->'events') item where item->>'id' = e1::text;
  assert entry->'bannerCrop' = crop_2;

  -- Replacing with path_b + crop_1 discards media_a
  res := public.set_event_banner_with_crop(t, e1, path_b, crop_1);
  assert res = jsonb_build_object('teamId', t, 'eventId', e1, 'bannerPath', path_b, 'bannerMediaId', media_b, 'bannerCrop', crop_1);
  reset role;
  assert (select status = 'discarded' from private.media_objects where id = media_a);
  assert (select status = 'ready' from private.media_objects where id = media_b);
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);

  -- Legacy 3-arg set_event_banner with new path_c resets banner_crop to null & returns exact 4-key legacy shape
  res := public.set_event_banner(t, e1, path_c);
  assert res = jsonb_build_object('teamId', t, 'eventId', e1, 'bannerPath', path_c, 'bannerMediaId', media_c);
  reset role;
  assert (select banner_crop is null and banner_path = path_c from public.events where id = e1);
  assert (select status = 'discarded' from private.media_objects where id = media_b);
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);

  -- Attach crop_1 to path_c, then clear with legacy 3-arg set_event_banner(t, e1, null) -> must clear banner_crop too
  perform public.set_event_banner_with_crop(t, e1, path_c, crop_1);
  res := public.set_event_banner(t, e1, null);
  assert res = jsonb_build_object('teamId', t, 'eventId', e1, 'bannerPath', null, 'bannerMediaId', null);
  reset role;
  assert (select banner_path is null and banner_crop is null from public.events where id = e1);
  -- Register a fresh unattached upload and verify discard_unattached_event_banner marks it discarded
  path_b := prefix || gen_random_uuid()::text || '.webp';
  media_b := (public.media_register_ready_object(bucket, path_b, 'test-s3', 'orphan-key', 'ap-northeast-1',
    owner_id, t, e1, 'image/webp', 512)->>'id')::uuid;
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  res := public.discard_unattached_event_banner(t, e1, path_b);
  assert res = jsonb_build_object('discarded', true);
  reset role;
  assert (select status = 'discarded' from private.media_objects where id = media_b);

  -- 8. list_my_access_spaces summary fields (joinedAt, days, venueNames, hallCount, taskCount) & day-guest isolation
  set local role authenticated;
  perform pg_temp.set_actor(runner_id);
  spaces := public.list_my_access_spaces();
  select item into strict entry from jsonb_array_elements(spaces->'events') item where item->>'id' = e1::text;
  select item into strict entry2 from jsonb_array_elements(spaces->'events') item where item->>'id' = e2::text;
  select item into strict entry_legacy from jsonb_array_elements(spaces->'events') item where item->>'id' = e_legacy::text;
  assert (entry2->>'joinedAt')::timestamptz > (entry->>'joinedAt')::timestamptz;
  assert (entry->>'joinedAt')::timestamptz = '2026-03-03T00:00:00Z'::timestamptz;
  assert (entry_legacy->>'joinedAt')::timestamptz = '2026-02-03T00:00:00Z'::timestamptz;
  assert entry->'days' = jsonb_build_array(day1::text, day2::text);
  assert entry->'venueNames' = '["Makuhari Messe","Tokyo Big Sight"]'::jsonb;
  assert (entry->>'hallCount')::integer = 2;
  assert (entry->>'taskCount')::integer = 2;

  -- Unjoined formal team member must not see taskCount for selected event in team directory
  perform pg_temp.set_actor(member_id);
  dir := public.list_team_activity_directory(t);
  select item into strict entry from jsonb_array_elements(dir->'events') item where item->>'id' = e1::text;
  assert entry->'taskCount' = 'null'::jsonb;

  -- Joined runner sees taskCount in team directory
  perform pg_temp.set_actor(runner_id);
  dir := public.list_team_activity_directory(t);
  select item into strict entry from jsonb_array_elements(dir->'events') item where item->>'id' = e1::text;
  assert (entry->>'taskCount')::integer = 2;

  -- Day-only event_guest sees only their authorized day, venue, hall count, and active task count
  perform pg_temp.set_actor(day_id);
  spaces := public.list_my_access_spaces();
  select item into strict entry from jsonb_array_elements(spaces->'events') item where item->>'id' = e1::text;
  assert entry->'days' = jsonb_build_array(day1::text);
  assert entry->'venueNames' = '["Tokyo Big Sight"]'::jsonb;
  assert (entry->>'hallCount')::integer = 1;
  assert (entry->>'taskCount')::integer = 1;
  assert (entry->>'joinedAt')::timestamptz = '2026-03-05T00:00:00Z'::timestamptz;
  reset role;
end $verify$;

select 'v060_event_url_and_dual_banner_verified' as verification;
rollback;
