begin;
set local lock_timeout = '5s';
set local plpgsql.check_asserts = on;

create temporary table fixture (
  team uuid default gen_random_uuid(),
  other_team uuid default gen_random_uuid(),
  ev uuid default gen_random_uuid(),
  other_ev uuid default gen_random_uuid(),
  foreign_ev uuid default gen_random_uuid(),
  owner_id uuid default gen_random_uuid(),
  viewer_id uuid default gen_random_uuid(),
  outsider_id uuid default gen_random_uuid(),
  anon_id uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(),
  east uuid default gen_random_uuid(),
  other_venue uuid default gen_random_uuid(),
  other_hall uuid default gen_random_uuid(),
  day1 date default '2099-12-29',
  day2 date default '2099-12-30'
) on commit drop;
insert into fixture default values;

create temporary table booths (
  label text primary key,
  map_id uuid not null,
  booth uuid not null,
  partner uuid not null
) on commit drop;

grant select on fixture, booths to authenticated;

create function pg_temp.login(who uuid, anonymous boolean default false) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', who,
    'role', case when who is null then 'anon' else 'authenticated' end,
    'is_anonymous', anonymous
  )::text, true);
end $$;

do $setup$
declare
  f fixture;
  tpl uuid;
  map_ uuid;
  b_ uuid;
  p_ uuid;
  d date;
  file_ jsonb := '{"format":"stallrun.map-template.v1","name":"C109","numbering":{"format":"compact","numberWidth":2},
    "cells":[{"id":"cell-a","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0,"y":0,"width":0.1,"height":0.1}}]}';
begin
  select * into strict f from fixture;
  insert into auth.users(id, is_anonymous) values
    (f.owner_id, false),
    (f.viewer_id, false),
    (f.outsider_id, false),
    (f.anon_id, true);

  insert into public.teams(id, name, created_by) values
    (f.team, 'Primary Team', f.owner_id),
    (f.other_team, 'Foreign Team', f.outsider_id);

  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (f.team, f.owner_id, 'owner', 'member', 'active', 'Owner'),
    (f.team, f.viewer_id, 'member', 'event_guest', 'active', 'Day2 Guest'),
    (f.other_team, f.outsider_id, 'owner', 'member', 'active', 'Outsider');

  insert into public.events(id, team_id, name, membership_mode) values
    (f.ev, f.team, 'C109 Primary', 'selected'),
    (f.other_ev, f.team, 'C109 Other Event', 'selected'),
    (f.foreign_ev, f.other_team, 'Foreign Event', 'selected');

  insert into public.event_members(team_id, event_id, user_id, role) values
    (f.team, f.ev, f.owner_id, 'owner'),
    (f.team, f.other_ev, f.owner_id, 'owner'),
    (f.other_team, f.foreign_ev, f.outsider_id, 'owner');

  insert into public.venues(id, team_id, name) values
    (f.venue, f.team, 'Primary Venue'),
    (f.other_venue, f.other_team, 'Foreign Venue');

  insert into public.halls(id, team_id, venue_id, name) values
    (f.east, f.team, f.venue, '東4'),
    (f.other_hall, f.other_team, f.other_venue, '外1');

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.set_event_days(f.team, f.ev, array[f.day1, f.day2], 0);
  perform public.set_event_days(f.team, f.other_ev, array[f.day1], 0);
  reset role;

  insert into private.event_day_members(team_id, event_id, user_id, day, active)
    values (f.team, f.ev, f.viewer_id, f.day2, true);

  tpl := gen_random_uuid();
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.save_map_draft(f.team, null, tpl, 0, file_,
    jsonb_build_object('venueId', f.venue, 'venueName', 'Primary Venue', 'hallId', f.east, 'hallName', '東4'),
    null, gen_random_uuid());
  foreach d in array array[f.day1, f.day2] loop
    map_ := (public.apply_activity_map_copy_for_day(f.team, f.ev, f.east, tpl, 1, 0, gen_random_uuid(), d)->>'published_map_id')::uuid;
    reset role;
    select id into strict b_ from public.event_booths where event_map_id = map_ and unit_suffix = 'a';
    select id into strict p_ from public.event_booths where event_map_id = map_ and unit_suffix = 'b';
    insert into booths values (case when d = f.day1 then 'day1' else 'day2' end, map_, b_, p_);
    set local role authenticated;
  end loop;
  map_ := (public.apply_activity_map_copy_for_day(f.team, f.other_ev, f.east, tpl, 1, 0, gen_random_uuid(), f.day1)->>'published_map_id')::uuid;
  reset role;
  select id into strict b_ from public.event_booths where event_map_id = map_ and unit_suffix = 'a';
  select id into strict p_ from public.event_booths where event_map_id = map_ and unit_suffix = 'b';
  insert into booths values ('other_ev', map_, b_, p_);

  tpl := gen_random_uuid();
  set local role authenticated;
  perform pg_temp.login(f.outsider_id);
  perform public.set_event_days(f.other_team, f.foreign_ev, array[f.day1], 0);
  perform public.save_map_draft(f.other_team, null, tpl, 0, file_,
    jsonb_build_object('venueId', f.other_venue, 'venueName', 'Foreign Venue', 'hallId', f.other_hall, 'hallName', '外1'),
    null, gen_random_uuid());
  map_ := (public.apply_activity_map_copy_for_day(f.other_team, f.foreign_ev, f.other_hall, tpl, 1, 0, gen_random_uuid(), f.day1)->>'published_map_id')::uuid;
  reset role;
  select id into strict b_ from public.event_booths where event_map_id = map_ and unit_suffix = 'a';
  select id into strict p_ from public.event_booths where event_map_id = map_ and unit_suffix = 'b';
  insert into booths values ('foreign', map_, b_, p_);
end $setup$;

create temporary table media_fixture as
select
  f.*,
  d1.map_id as m1, d1.booth as b1, d1.partner as p1,
  d2.map_id as m2, d2.booth as b2, d2.partner as p2,
  oe.booth as other_b,
  fe.booth as foreign_b,
  format('%s/%s/%s/note/%s-%s.webp', f.team, f.ev, d1.booth, f.owner_id, gen_random_uuid()) as s3_path,
  format('%s/%s/%s/note/%s-%s.webp', f.team, f.ev, d1.booth, f.owner_id, gen_random_uuid()) as legacy_path,
  format('%s/%s/%s/note/%s-%s.webp', f.team, f.ev, d1.booth, f.owner_id, gen_random_uuid()) as joined_path,
  format('%s/%s/%s/note/%s-%s.webp', f.team, f.ev, d1.booth, f.owner_id, gen_random_uuid()) as unattached_path,
  format('%s/%s/%s/note/%s-%s.webp', f.team, f.other_ev, oe.booth, f.owner_id, gen_random_uuid()) as other_ev_path,
  format('%s/%s/%s/note/%s-%s.webp', f.other_team, f.foreign_ev, fe.booth, f.outsider_id, gen_random_uuid()) as foreign_path,
  format('%s/icon/%s.jpg', f.team, gen_random_uuid()) as team_icon_path,
  format('%s/gallery/%s.webp', f.team, gen_random_uuid()) as team_orphan_path,
  format('%s/%s/%s/%s.webp', f.owner_id, f.team, f.ev, gen_random_uuid()) as owner_personal_path,
  format('%s/%s/%s/%s.webp', f.viewer_id, f.team, f.ev, gen_random_uuid()) as viewer_personal_path
from fixture f
join booths d1 on d1.label = 'day1'
join booths d2 on d2.label = 'day2'
join booths oe on oe.label = 'other_ev'
join booths fe on fe.label = 'foreign';

grant select on media_fixture to authenticated;

do $seed_media$
declare f media_fixture;
begin
  select * into strict f from media_fixture;
  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, team_id, event_id, mime_type, byte_size, status) values
    ('stallrun-demand-images', f.s3_path, 's3', 'fixture-s3', 'obj/' || f.s3_path, f.owner_id, f.team, f.ev, 'image/webp', 123, 'ready'),
    ('stallrun-demand-images', f.joined_path, 's3', 'fixture-s3', 'obj/' || f.joined_path, f.owner_id, f.team, f.ev, 'image/webp', 124, 'ready'),
    ('stallrun-demand-images', f.unattached_path, 's3', 'fixture-s3', 'obj/' || f.unattached_path, f.owner_id, f.team, f.ev, 'image/webp', 125, 'ready'),
    ('stallrun-demand-images', f.other_ev_path, 's3', 'fixture-s3', 'obj/' || f.other_ev_path, f.owner_id, f.team, f.other_ev, 'image/webp', 126, 'ready'),
    ('stallrun-demand-images', f.foreign_path, 's3', 'fixture-s3', 'obj/' || f.foreign_path, f.outsider_id, f.other_team, f.foreign_ev, 'image/webp', 127, 'ready'),
    ('stallrun-team-assets', f.team_icon_path, 's3', 'fixture-s3', 'obj/' || f.team_icon_path, f.owner_id, f.team, null, 'image/jpeg', 200, 'ready'),
    ('stallrun-team-assets', f.team_orphan_path, 's3', 'fixture-s3', 'obj/' || f.team_orphan_path, f.owner_id, f.team, null, 'image/webp', 201, 'ready'),
    ('stallrun-personal-note-images', f.owner_personal_path, 's3', 'fixture-s3', 'obj/' || f.owner_personal_path, f.owner_id, f.team, f.ev, 'image/webp', 300, 'ready'),
    ('stallrun-personal-note-images', f.viewer_personal_path, 's3', 'fixture-s3', 'obj/' || f.viewer_personal_path, f.viewer_id, f.team, f.ev, 'image/webp', 301, 'ready');

  insert into storage.objects(bucket_id, name, owner_id, metadata) values
    ('stallrun-demand-images', f.legacy_path, f.owner_id::text, '{"size":111,"mimetype":"image/webp"}'::jsonb);
end $seed_media$;

create function pg_temp.entry(booth_id uuid, imgs jsonb default null) returns jsonb language sql as $$
  select jsonb_build_object(
    'boothId', booth_id,
    'customerName', 'Reader',
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', gen_random_uuid(),
      'name', 'Catalog Book',
      'quantity', 1,
      'images', '[]'::jsonb,
      'referenceUnitPriceMinor', 500,
      'maxUnitPriceMinor', null
    ))
  ) || case when imgs is null then '{}'::jsonb else jsonb_build_object(
    'boothName', 'Studio',
    'boothNote', jsonb_build_object('text', 'Catalog Note', 'images', imgs, 'version', null)
  ) end;
$$;

create function pg_temp.edit(team_id uuid, event_id uuid, booth_id uuid, patch jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'boothId', booth_id,
    'expectedEventRevision', public.field_snapshot(team_id, event_id)->>'revision'
  ) || patch;
$$;

create function pg_temp.expected_reads(s3_paths text[], fallback_paths text[] default '{}'::text[]) returns jsonb language sql as $$
  select jsonb_build_object(
    'objects', coalesce((
      select jsonb_agg(jsonb_build_object(
        'logical_path', p,
        'object_key', 'obj/' || p,
        'storage_bucket', 'fixture-s3'
      ) order by ord)
      from unnest(s3_paths) with ordinality as u(p, ord)
    ), '[]'::jsonb),
    'fallbackPaths', coalesce((
      select jsonb_agg(p order by ord)
      from unnest(fallback_paths) with ordinality as u(p, ord)
    ), '[]'::jsonb)
  );
$$;

-- case: Day 2 guest is denied before reference, authorized after booth_task_notes reference, retains access after Day 1 removes reference, and is denied once all references are removed
savepoint case_booth_notes;
do $$
declare
  f media_fixture;
  empty_reads constant jsonb := '{"objects":[],"fallbackPaths":[]}'::jsonb;
begin
  select * into strict f from media_fixture;

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), pg_temp.entry(f.b1, jsonb_build_array(f.s3_path, f.legacy_path)));

  -- Owner sees Day 1 attached S3 + legacy paths, never unattached paths
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path, f.legacy_path, f.unattached_path])
    = pg_temp.expected_reads(array[f.s3_path], array[f.legacy_path]),
    'owner must receive attached Day 1 S3 and fallback paths only';

  -- Day 2 guest MUST be denied before Day 2 references the path
  perform pg_temp.login(f.viewer_id);
  assert not private.field_demand_image_allowed(f.s3_path, false);
  assert not private.field_demand_image_allowed(f.legacy_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path, f.legacy_path, f.unattached_path]) = empty_reads,
    'Day 2 guest must be denied before Day 2 references the image';

  -- Owner syncs booth note images to Day 2 and adds a Day 2 task so Day 2 can be edited independently
  perform pg_temp.login(f.owner_id);
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(),
    pg_temp.edit(f.team, f.ev, f.b1, jsonb_build_object('syncBoothToEventDays', array[f.day2])));
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), pg_temp.entry(f.b2));

  -- Day 2 guest MUST now be authorized for both S3 and legacy fallback paths (and still denied unattached)
  perform pg_temp.login(f.viewer_id);
  assert private.field_demand_image_allowed(f.s3_path, false);
  assert private.field_demand_image_allowed(f.legacy_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path, f.legacy_path, f.unattached_path])
    = pg_temp.expected_reads(array[f.s3_path], array[f.legacy_path]),
    'Day 2 guest must be authorized via media_authorize_reads once Day 2 references the image';

  -- Owner removes Day 1 reference; Day 2 still references the images
  perform pg_temp.login(f.owner_id);
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(),
    pg_temp.edit(f.team, f.ev, f.b1, '{"catalogImages":[]}'::jsonb));

  -- Both Day 2 guest and owner MUST still be authorized
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path, f.legacy_path])
    = pg_temp.expected_reads(array[f.s3_path], array[f.legacy_path]),
    'owner must retain media_authorize_reads after Day 1 removes its reference while Day 2 still holds it';
  perform pg_temp.login(f.viewer_id);
  assert private.field_demand_image_allowed(f.s3_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path, f.legacy_path])
    = pg_temp.expected_reads(array[f.s3_path], array[f.legacy_path]),
    'Day 2 guest must retain media_authorize_reads after Day 1 removes its reference';

  -- Owner removes the last remaining reference on Day 2
  perform pg_temp.login(f.owner_id);
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(),
    pg_temp.edit(f.team, f.ev, f.b2, '{"catalogImages":[]}'::jsonb));

  -- Both owner and Day 2 guest MUST now be denied
  assert not private.field_demand_image_allowed(f.s3_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path, f.legacy_path]) = empty_reads,
    'owner must be denied once all references are removed';
  perform pg_temp.login(f.viewer_id);
  assert not private.field_demand_image_allowed(f.s3_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path, f.legacy_path]) = empty_reads,
    'Day 2 guest must be denied once all references are removed';
  reset role;

  assert (select status = 'discarded' from private.media_objects where logical_path = f.s3_path);
end $$;
rollback to case_booth_notes;

-- case: Day 2 guest and owner retain S3 signing after original Day 1 booth and map are detached
savepoint case_detached_origin;
do $$
declare
  f media_fixture;
  empty_reads constant jsonb := '{"objects":[],"fallbackPaths":[]}'::jsonb;
begin
  select * into strict f from media_fixture;

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  -- Attach the Day-1-scoped staged path to Day 2 directly (Day 1 has no tasks so its map can be detached cleanly)
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(),
    pg_temp.entry(f.b2, jsonb_build_array(f.s3_path)));
  assert public.detach_activity_map_location(f.team, f.ev, 'hall', f.east, gen_random_uuid(), true, 0, f.day1) @> '{"removed":true}';
  reset role;

  assert not exists (select 1 from public.event_booths where id = f.b1),
    'original Day 1 booth row must be removed after detaching Day 1 map';

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  assert private.field_demand_image_allowed(f.s3_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path])
    = pg_temp.expected_reads(array[f.s3_path]),
    'owner must retain media_authorize_reads after original Day 1 booth is deleted';

  perform pg_temp.login(f.viewer_id);
  assert private.field_demand_image_allowed(f.s3_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path])
    = pg_temp.expected_reads(array[f.s3_path]),
    'Day 2 guest must retain media_authorize_reads after original Day 1 booth is deleted';

  -- Remove Day 2 reference as well: all references vanish, both roles must be denied
  perform pg_temp.login(f.owner_id);
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(),
    pg_temp.edit(f.team, f.ev, f.b2, '{"catalogImages":[]}'::jsonb));
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path]) = empty_reads;
  perform pg_temp.login(f.viewer_id);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path]) = empty_reads;
  reset role;
end $$;
rollback to case_detached_origin;

-- case: cross-day task_joined_booths references follow referencing day before, during, and after Day 1 removal
savepoint case_joined_booths;
do $$
declare
  f media_fixture;
  pair1 uuid;
  pair2 uuid;
  empty_reads constant jsonb := '{"objects":[],"fallbackPaths":[]}'::jsonb;
begin
  select * into strict f from media_fixture;

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(),
    pg_temp.entry(f.b1, jsonb_build_array(f.joined_path)) || jsonb_build_object('joinedBoothId', f.p1));
  reset role;

  select id into strict pair1 from private.task_joined_booths where booth_a_id = f.b1 and booth_b_id = f.p1;

  -- Before Day 2 sync: Day 2 guest denied
  set local role authenticated;
  perform pg_temp.login(f.viewer_id);
  assert not private.field_demand_image_allowed(f.joined_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.joined_path]) = empty_reads,
    'Day 2 guest must be denied joined booth image before Day 2 reference';

  -- Sync joined booth to Day 2 and add a Day 2 joined task so Day 2 can be edited independently
  perform pg_temp.login(f.owner_id);
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(),
    pg_temp.edit(f.team, f.ev, pair1, jsonb_build_object('syncBoothToEventDays', array[f.day2])));
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(),
    pg_temp.entry(f.b2) || jsonb_build_object('joinedBoothId', f.p2));
  reset role;

  select id into strict pair2 from private.task_joined_booths where booth_a_id = f.b2 and booth_b_id = f.p2;

  -- After Day 2 sync: Day 2 guest authorized
  set local role authenticated;
  perform pg_temp.login(f.viewer_id);
  assert private.field_demand_image_allowed(f.joined_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.joined_path])
    = pg_temp.expected_reads(array[f.joined_path]),
    'Day 2 guest must be authorized for cross-day task_joined_booths image';

  -- Remove Day 1 joined booth reference: Day 2 guest and owner still authorized
  perform pg_temp.login(f.owner_id);
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(),
    pg_temp.edit(f.team, f.ev, pair1, '{"catalogImages":[]}'::jsonb));
  assert public.media_authorize_reads('stallrun-demand-images', array[f.joined_path])
    = pg_temp.expected_reads(array[f.joined_path]);
  perform pg_temp.login(f.viewer_id);
  assert private.field_demand_image_allowed(f.joined_path, false);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.joined_path])
    = pg_temp.expected_reads(array[f.joined_path]),
    'Day 2 guest must retain joined booth image access after Day 1 removes reference';

  -- Remove Day 2 joined booth reference: both denied
  perform pg_temp.login(f.owner_id);
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(),
    pg_temp.edit(f.team, f.ev, pair2, '{"catalogImages":[]}'::jsonb));
  assert public.media_authorize_reads('stallrun-demand-images', array[f.joined_path]) = empty_reads;
  perform pg_temp.login(f.viewer_id);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.joined_path]) = empty_reads;
  reset role;
end $$;
rollback to case_joined_booths;

-- case: cross-event, cross-team, unreferenced, forged, and anonymous requests are strictly denied without breaking valid batch siblings
savepoint case_isolation_and_forged;
do $$
declare
  f media_fixture;
  empty_reads constant jsonb := '{"objects":[],"fallbackPaths":[]}'::jsonb;
  forged_hyphens text;
  forged_ext text;
  forged_kind text;
  forged_traversal constant text := '../etc/passwd';
begin
  select * into strict f from media_fixture;
  forged_hyphens := format('%s/%s/------------------------------------/note/%s-%s.webp', f.team, f.ev, f.owner_id, gen_random_uuid());
  forged_ext := format('%s/%s/%s/note/%s-%s.svg', f.team, f.ev, f.b2, f.owner_id, gen_random_uuid());
  forged_kind := format('%s/%s/%s/not-note/%s-%s.webp', f.team, f.ev, f.b2, f.owner_id, gen_random_uuid());

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(),
    pg_temp.entry(f.b1, jsonb_build_array(f.s3_path)) || jsonb_build_object('syncBoothToEventDays', array[f.day2]));
  perform public.task_entry_add(f.team, f.other_ev, gen_random_uuid(),
    pg_temp.entry(f.other_b, jsonb_build_array(f.other_ev_path)));
  perform pg_temp.login(f.outsider_id);
  perform public.task_entry_add(f.other_team, f.foreign_ev, gen_random_uuid(),
    pg_temp.entry(f.foreign_b, jsonb_build_array(f.foreign_path)));
  reset role;

  -- Simulate tampered cross-event reference inside ev's Day 2 booth note: prefix scope MUST still block it
  update private.booth_task_notes
    set image_paths = jsonb_build_array(f.s3_path, f.other_ev_path, f.foreign_path)
    where team_id = f.team and event_id = f.ev and event_booth_id = f.b2;

  set local role authenticated;
  -- Path traversal must be rejected upfront by private.media_check_paths
  perform pg_temp.login(f.viewer_id);
  begin
    perform public.media_authorize_reads('stallrun-demand-images', array[forged_traversal]);
    raise exception 'path traversal was accepted';
  exception when invalid_parameter_value then null; end;

  -- Day 2 guest in ev: only s3_path succeeds; cross-event, cross-team, unattached, and forged paths are rejected without erroring
  assert public.media_authorize_reads('stallrun-demand-images', array[
    f.s3_path, f.other_ev_path, f.foreign_path, f.unattached_path,
    forged_hyphens, forged_ext, forged_kind
  ]) = pg_temp.expected_reads(array[f.s3_path]),
    'Day 2 guest batch must return only authorized same-event Day 2 path and deny cross-event/foreign/forged paths';

  -- Outsider in foreign team: denied primary team paths, authorized only for own foreign path
  perform pg_temp.login(f.outsider_id);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path, f.other_ev_path, f.unattached_path]) = empty_reads;
  assert public.media_authorize_reads('stallrun-demand-images', array[f.foreign_path])
    = pg_temp.expected_reads(array[f.foreign_path]);

  -- Owner in primary team: denied foreign team path, unattached path, and forged paths
  perform pg_temp.login(f.owner_id);
  assert public.media_authorize_reads('stallrun-demand-images', array[
    f.foreign_path, f.unattached_path, forged_hyphens, forged_ext, forged_kind
  ]) = empty_reads;

  -- Anonymous user: always denied
  perform pg_temp.login(f.anon_id, true);
  assert public.media_authorize_reads('stallrun-demand-images', array[f.s3_path]) = empty_reads;
  reset role;
end $$;
rollback to case_isolation_and_forged;

-- case: existing stallrun-team-assets, stallrun-personal-note-images, and RPC ACLs remain intact
savepoint case_regression_other_buckets;
do $$
declare
  f media_fixture;
  empty_reads constant jsonb := '{"objects":[],"fallbackPaths":[]}'::jsonb;
  auth_reads_src text;
begin
  select * into strict f from media_fixture;

  -- Function ACLs & owner-resolution bucket whitelist
  assert has_function_privilege('authenticated', 'public.media_authorize_reads(text,text[])', 'execute');
  assert not has_function_privilege('anon', 'public.media_authorize_reads(text,text[])', 'execute');
  assert not has_function_privilege('service_role', 'public.media_authorize_reads(text,text[])', 'execute');

  select p.prosrc into strict auth_reads_src
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'media_authorize_reads';
  assert auth_reads_src like '%stallrun-team-assets%';
  assert auth_reads_src like '%stallrun-personal-note-images%';

  -- Seed team profile icon and personal notes for owner and viewer
  insert into private.team_profiles(team_id, icon_path, updated_by)
    values (f.team, f.team_icon_path, f.owner_id);
  insert into private.personal_event_notes(owner_user_id, team_id, event_id, markdown, images) values
    (f.owner_id, f.team, f.ev, 'Owner private note', jsonb_build_array(f.owner_personal_path)),
    (f.viewer_id, f.team, f.ev, 'Viewer private note', jsonb_build_array(f.viewer_personal_path));

  set local role authenticated;
  -- stallrun-team-assets: active formal member gets referenced icon only; event_guest and outsider denied
  perform pg_temp.login(f.owner_id);
  assert public.media_authorize_reads('stallrun-team-assets', array[f.team_icon_path, f.team_orphan_path])
    = pg_temp.expected_reads(array[f.team_icon_path]),
    'stallrun-team-assets must continue authorizing referenced team assets for formal members';
  perform pg_temp.login(f.viewer_id);
  assert public.media_authorize_reads('stallrun-team-assets', array[f.team_icon_path, f.team_orphan_path]) = empty_reads,
    'stallrun-team-assets must deny event_guest';
  perform pg_temp.login(f.outsider_id);
  assert public.media_authorize_reads('stallrun-team-assets', array[f.team_icon_path]) = empty_reads,
    'stallrun-team-assets must deny outsider';

  -- stallrun-personal-note-images: strict owner-only isolation
  perform pg_temp.login(f.owner_id);
  assert public.media_authorize_reads('stallrun-personal-note-images', array[f.owner_personal_path, f.viewer_personal_path])
    = pg_temp.expected_reads(array[f.owner_personal_path]),
    'stallrun-personal-note-images must authorize only caller own note images';
  perform pg_temp.login(f.viewer_id);
  assert public.media_authorize_reads('stallrun-personal-note-images', array[f.owner_personal_path, f.viewer_personal_path])
    = pg_temp.expected_reads(array[f.viewer_personal_path]),
    'stallrun-personal-note-images must authorize Day 2 guest own note images only';
  perform pg_temp.login(f.outsider_id);
  assert public.media_authorize_reads('stallrun-personal-note-images', array[f.owner_personal_path, f.viewer_personal_path]) = empty_reads;
  reset role;
end $$;
rollback to case_regression_other_buckets;

rollback;
