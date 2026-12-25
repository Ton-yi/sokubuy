begin;

-- Wave E3 Map Template Marketplace transaction verification (rolls back cleanly).
do $verify$
declare
  team_a uuid := gen_random_uuid();
  team_b uuid := gen_random_uuid();
  owner_a uuid := gen_random_uuid();
  admin_a uuid := gen_random_uuid();
  member_a uuid := gen_random_uuid();
  owner_b uuid := gen_random_uuid();
  member_b uuid := gen_random_uuid();
  super_admin uuid := gen_random_uuid();
  outsider_c uuid := gen_random_uuid();
  anon_user uuid := gen_random_uuid();

  venue_a uuid := gen_random_uuid();
  hall_a uuid := gen_random_uuid();
  venue_b uuid := gen_random_uuid();
  hall_b uuid := gen_random_uuid();

  draft_a uuid := gen_random_uuid();
  draft_a_empty uuid := gen_random_uuid();
  draft_a_foreign_bg uuid := gen_random_uuid();
  draft_b_own uuid := gen_random_uuid();
  img_hash_a text := repeat('a', 64);
  img_hash_b text := repeat('b', 64);
  img_path_a text := team_a::text || '/' || team_a::text || '/template/' || img_hash_a;
  img_path_b text := team_b::text || '/' || team_b::text || '/template/' || img_hash_b;
  img_path_a_in_b text := team_b::text || '/' || team_b::text || '/template/' || img_hash_a;

  file_a jsonb := '{
    "format":"stallrun.map-template.v1",
    "name":"East Hall 4-6 Layout",
    "numbering":{"format":"compact","numberWidth":2,"splitNumbering":"suffix"},
    "background":{"name":"east46.png","width":1600,"height":1200,"opacity":0.85},
    "cells":[
      {"id":"c1","number":1,"prefix":"ア","split":"double","splitDirection":"vertical","geometry":{"x":0.05,"y":0.05,"width":0.08,"height":0.08}},
      {"id":"c2","number":2,"prefix":"ア","split":"single","geometry":{"x":0.15,"y":0.05,"width":0.08,"height":0.08}}
    ]
  }';
  file_empty jsonb := '{
    "format":"stallrun.map-template.v1",
    "name":"Empty Layout",
    "numbering":{"format":"hyphenated","numberWidth":2,"splitNumbering":"suffix"},
    "cells":[]
  }';
  file_b jsonb := '{
    "format":"stallrun.map-template.v1",
    "name":"Comitia Hall 1",
    "numbering":{"format":"hyphenated","numberWidth":2,"splitNumbering":"suffix"},
    "background":{"name":"comitia1.png","width":1200,"height":900,"opacity":0.8},
    "cells":[
      {"id":"b1","number":1,"prefix":"A","split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}
    ]
  }';

  res jsonb;
  listing_id uuid;
  listing_b_id uuid;
  detail jsonb;
  imported jsonb;
  imported_draft_id uuid;
  saved_again jsonb;
  media_res jsonb;
  rls_enabled boolean;
  direct_privs boolean;
  err_code text;
begin
  -- 1. Verify private table RLS & zero direct client privileges
  select c.relrowsecurity into rls_enabled
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'map_marketplace_listings';
  if coalesce(rls_enabled, false) is not true then
    raise exception 'private.map_marketplace_listings must have RLS enabled';
  end if;

  select (
    has_table_privilege('anon', 'private.map_marketplace_listings', 'SELECT')
    or has_table_privilege('authenticated', 'private.map_marketplace_listings', 'SELECT')
    or has_table_privilege('authenticated', 'private.map_marketplace_listings', 'INSERT')
    or has_table_privilege('authenticated', 'private.map_marketplace_listings', 'UPDATE')
    or has_table_privilege('authenticated', 'private.map_marketplace_listings', 'DELETE')
  ) into direct_privs;
  if direct_privs then
    raise exception 'Clients must not hold direct privileges on private.map_marketplace_listings';
  end if;

  -- Seed users, super admin, teams, halls, backgrounds, and drafts
  insert into auth.users(id, is_anonymous) values
    (owner_a, false), (admin_a, false), (member_a, false),
    (owner_b, false), (member_b, false), (super_admin, false), (outsider_c, false), (anon_user, true);
  insert into private.platform_super_admins(user_id, note) values (super_admin, 'marketplace test');

  insert into public.teams(id, name, created_by) values
    (team_a, 'Alpha Mapmakers', owner_a),
    (team_b, 'Beta Circle Crew', owner_b);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (team_a, owner_a, 'owner', 'member', 'active', 'Owner A'),
    (team_a, admin_a, 'admin', 'member', 'active', 'Admin A'),
    (team_a, member_a, 'member', 'member', 'active', 'Member A'),
    (team_b, owner_b, 'owner', 'member', 'active', 'Owner B'),
    (team_b, member_b, 'member', 'member', 'active', 'Member B');

  insert into public.venues(id, team_id, name) values
    (venue_a, team_a, 'Tokyo Big Sight'),
    (venue_b, team_b, 'Big Sight Local');
  insert into public.halls(id, team_id, venue_id, name) values
    (hall_a, team_a, venue_a, 'East 4-6'),
    (hall_b, team_b, venue_b, 'East Hall Copy');

  insert into storage.objects(bucket_id, name, owner_id, metadata) values
    ('stallrun-map-drafts', img_path_a, owner_a::text, '{"mimetype":"image/png","size":123456}'::jsonb),
    ('stallrun-map-drafts', img_path_b, owner_b::text, '{"mimetype":"image/png","size":65432}'::jsonb);
  insert into private.media_objects(
    logical_bucket, logical_path, provider, storage_bucket, object_key,
    owner_id, team_id, mime_type, byte_size, sha256, status, verified_at
  ) values (
    'stallrun-map-drafts', img_path_a, 's3', 'sokubuy-media-test', 'map-drafts/' || img_path_a,
    owner_a, team_a, 'image/png', 123456, img_hash_a, 'ready', now()
  );

  insert into private.map_drafts(owner_id, team_id, id, revision, hall_id) values
    (owner_a, team_a, draft_a, 1, hall_a),
    (owner_a, team_a, draft_a_empty, 1, hall_a),
    (owner_a, team_a, draft_a_foreign_bg, 1, hall_a),
    (owner_b, team_b, draft_b_own, 1, hall_b);

  insert into private.map_draft_versions(owner_id, team_id, draft_id, revision, operation_id, file, location, image_hash, image_path, saved_by, hall_id) values
    (owner_a, team_a, draft_a, 1, gen_random_uuid(), file_a, private.map_library_hall_location(team_a, hall_a, true), img_hash_a, img_path_a, owner_a, hall_a),
    (owner_a, team_a, draft_a_empty, 1, gen_random_uuid(), file_empty, private.map_library_hall_location(team_a, hall_a, true), null, null, owner_a, hall_a),
    (owner_a, team_a, draft_a_foreign_bg, 1, gen_random_uuid(), file_b, private.map_library_hall_location(team_a, hall_a, true), img_hash_b, img_path_b, owner_a, hall_a),
    (owner_b, team_b, draft_b_own, 1, gen_random_uuid(), file_b, private.map_library_hall_location(team_b, hall_b, true), img_hash_b, img_path_b, owner_b, hall_b);

  -- 2. Non-owner/non-admin (general member_a) must be rejected on publish (42501)
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', member_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', member_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  begin
    perform public.publish_team_map_to_marketplace(team_a, draft_a, 'C109 East 4-6', 'Main layout', 'Tokyo Big Sight', 'East 4-6', 'comiket');
    raise exception 'General member should not publish to marketplace';
  exception when sqlstate '42501' then
    null;
  end;

  -- 3. Owner A cannot publish empty map (22023) or foreign-team background path (42501/22023)
  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  begin
    perform public.publish_team_map_to_marketplace(team_a, draft_a_empty, 'Empty Map', '', '', '', 'other');
    raise exception 'Empty draft should not be publishable';
  exception when sqlstate '22023' then
    null;
  end;

  begin
    perform public.publish_team_map_to_marketplace(team_a, draft_a_foreign_bg, 'Stolen BG', '', '', '', 'other');
    raise exception 'Draft referencing foreign team image prefix must be rejected on publish';
  exception when others then
    err_code := sqlstate;
    if err_code not in ('42501', '22023') then
      raise exception 'Unexpected error code for foreign background publish: % (%)', err_code, sqlerrm;
    end if;
  end;

  -- 4. Owner A publishes valid map template
  res := public.publish_team_map_to_marketplace(
    team_a, draft_a, 'C109 East 4-6%Exact', 'Verified grid for winter event', 'Tokyo Big Sight', 'East 4-6', 'comiket'
  );
  listing_id := (res->>'id')::uuid;
  if listing_id is null or (res->>'version')::int <> 1 or (res->>'boothCount')::int <> 3
    or (res->>'mapBoothHyphenated')::boolean is not false
    or res->>'publisherTeamName' <> 'Alpha Mapmakers'
    or res->>'backgroundPath' <> img_path_a
    or res->>'seriesTag' <> 'comiket'
    or res->>'status' <> 'published'
    or (res ? 'templatePayload') then
    raise exception 'Unexpected publish result: %', res;
  end if;

  -- Owner B also publishes a Comitia decoy listing to test filters and LIKE wildcard escaping
  perform set_config('request.jwt.claim.sub', owner_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_b, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  res := public.publish_team_map_to_marketplace(
    team_b, draft_b_own, 'C109 East 4-6XYZExact', 'Original works hall', 'Tokyo Big Sight', 'West 1', 'comitia'
  );
  listing_b_id := (res->>'id')::uuid;

  -- 5. Any signed-in formal user (member_b) can list & filter marketplace WITHOUT templatePayload
  perform set_config('request.jwt.claim.sub', member_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', member_b, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  res := public.list_map_marketplace('4-6%Exact', 'all', 20, 0);
  if jsonb_array_length(res->'items') <> 1 or (res#>>'{items,0,id}')::uuid <> listing_id then
    raise exception 'Wildcard-escaped search failed: %', res;
  end if;
  if (res->'items'->0) ? 'templatePayload' then
    raise exception 'list_map_marketplace must never include templatePayload TOAST column';
  end if;

  res := public.list_map_marketplace('', 'comitia', 20, 0);
  if jsonb_array_length(res->'items') <> 1 or (res#>>'{items,0,id}')::uuid <> listing_b_id then
    raise exception 'series_tag filter failed: %', res;
  end if;

  -- Empty search and out-of-range offset must return [] (never a phantom null row)
  res := public.list_map_marketplace('__no_such_listing_xyz__', 'all', 20, 0);
  if jsonb_array_length(res->'items') <> 0 or (res->>'totalCount')::int <> 0 then
    raise exception 'Empty search should return empty items and totalCount 0: %', res;
  end if;
  res := public.list_map_marketplace('', 'all', 20, 999);
  if jsonb_array_length(res->'items') <> 0 or (res->>'totalCount')::int < 2 then
    raise exception 'Out-of-range offset should return empty items while keeping totalCount: %', res;
  end if;

  -- 6. Detail endpoint loads full templatePayload on demand
  detail := public.get_map_marketplace_detail(listing_id);
  if detail#>>'{templatePayload,format}' <> 'stallrun.map-template.v1'
    or jsonb_array_length(detail#>'{templatePayload,cells}') <> 2 then
    raise exception 'get_map_marketplace_detail missing templatePayload: %', detail;
  end if;

  -- 7. media_authorize_reads allows cross-team signed-in user (member_b) to read published marketplace background (S3 object)
  media_res := public.media_authorize_reads('stallrun-map-drafts', array[img_path_a]);
  if not exists (
    select 1 from jsonb_array_elements(media_res->'objects') elem where elem->>'logical_path' = img_path_a
  ) then
    raise exception 'Expected member_b to authorize published S3 marketplace background read, got: %', media_res;
  end if;

  -- Anonymous user must be rejected from marketplace RPCs and media read
  perform set_config('request.jwt.claim.sub', anon_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', anon_user, 'role', 'authenticated', 'is_anonymous', true)::text, true);
  begin
    perform public.list_map_marketplace('', 'all', 10, 0);
    raise exception 'Anonymous user must not list marketplace';
  exception when sqlstate '42501' then
    null;
  end;
  media_res := public.media_authorize_reads('stallrun-map-drafts', array[img_path_a]);
  if jsonb_array_length(media_res->'fallbackPaths') <> 0 or jsonb_array_length(media_res->'objects') <> 0 then
    raise exception 'Anonymous user must not read marketplace background: %', media_res;
  end if;

  -- 8. General member_b cannot import into team_b (requires team map edit / owner or admin)
  perform set_config('request.jwt.claim.sub', member_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', member_b, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  begin
    perform public.import_marketplace_map_to_team(listing_id, team_b, venue_b, hall_b, 'Imported East');
    raise exception 'General member should not import into team library';
  exception when sqlstate '42501' then
    null;
  end;

  -- 9. Owner B imports S3-backed listing into Team B library -> server bridges S3 media_objects into Team B scope
  perform set_config('request.jwt.claim.sub', owner_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_b, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  imported := public.import_marketplace_map_to_team(listing_id, team_b, venue_b, hall_b, 'Team B Imported East');
  imported_draft_id := (imported#>>'{draft,id}')::uuid;
  if imported_draft_id is null or (imported->>'importsCount')::int <> 1
    or imported#>>'{draft,file,name}' <> 'Team B Imported East'
    or imported#>>'{draft,hall_id}' <> hall_b::text
    or imported#>>'{draft,image_path}' <> img_path_a_in_b then
    raise exception 'Unexpected S3-bridged import result: %', imported;
  end if;

  -- Legacy Storage-only listing (listing_b_id) without target-team copy must reject cleanly (23503) rather than storing a foreign path
  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  begin
    perform public.import_marketplace_map_to_team(listing_b_id, team_a, venue_a, hall_a, 'Unbridged Legacy Import');
    raise exception 'Legacy storage listing without target-team copy should reject with 23503';
  exception when sqlstate '23503' then
    null;
  end;

  -- 10. Admin A re-publishes updated snapshot -> bumps version to 2 while preserving imports_count = 1
  perform set_config('request.jwt.claim.sub', admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  res := public.publish_team_map_to_marketplace(
    team_a, draft_a, 'C109 East 4-6 v2', 'Updated notes', 'Tokyo Big Sight', 'East 4-6', 'comiket'
  );
  if (res->>'id')::uuid <> listing_id or (res->>'version')::int <> 2 or (res->>'importsCount')::int <> 1 then
    raise exception 'Re-publish should bump version and preserve imports_count: %', res;
  end if;

  -- 11. Unrelated owner_b cannot unpublish team_a listing (42501)
  perform set_config('request.jwt.claim.sub', owner_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_b, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  begin
    perform public.unpublish_marketplace_map(listing_id);
    raise exception 'Unrelated team owner should not unpublish another team listing';
  exception when sqlstate '42501' then
    null;
  end;

  -- 12. Admin A unpublishes listing_id -> hidden from marketplace list, rejected for unrelated user,
  --     AND Team B's already-imported template STILL reads & re-saves its background!
  perform set_config('request.jwt.claim.sub', admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  res := public.unpublish_marketplace_map(listing_id);
  if res->>'status' <> 'unpublished' then
    raise exception 'Expected unpublished status: %', res;
  end if;
  res := public.list_map_marketplace('C109 East 4-6 v2', 'all', 20, 0);
  if jsonb_array_length(res->'items') <> 0 then
    raise exception 'Unpublished listing must disappear from list_map_marketplace: %', res;
  end if;

  -- Team B owner_b still has authorized background read & can edit+re-save imported draft under Team B scope
  perform set_config('request.jwt.claim.sub', owner_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_b, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  media_res := public.media_authorize_reads('stallrun-map-drafts', array[img_path_a_in_b]);
  if not exists (
    select 1 from jsonb_array_elements(media_res->'objects') elem where elem->>'logical_path' = img_path_a_in_b
  ) then
    raise exception 'Team B imported draft must retain background read access after unpublish: %', media_res;
  end if;
  saved_again := public.save_map_draft(
    team_b, null, imported_draft_id, 1,
    jsonb_set(file_a, '{name}', '"Team B Edited After Unpublish"'::jsonb, true),
    jsonb_build_object('venueId', venue_b, 'venueName', 'Big Sight Local', 'hallId', hall_b, 'hallName', 'East Hall Copy'),
    img_hash_a, gen_random_uuid(), img_path_a_in_b
  );
  if (saved_again->>'revision')::int <> 2 or saved_again->>'image_path' <> img_path_a_in_b then
    raise exception 'Team B failed to re-save imported draft after unpublish: %', saved_again;
  end if;

  -- Unrelated outsider_c can read listing_b_id's background while published, then loses access after super admin unpublishes
  perform set_config('request.jwt.claim.sub', outsider_c::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', outsider_c, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  media_res := public.media_authorize_reads('stallrun-map-drafts', array[img_path_b]);
  if not ((media_res->'fallbackPaths') @> to_jsonb(img_path_b)) then
    raise exception 'Outsider should read published listing_b background: %', media_res;
  end if;

  -- 13. Platform Super Admin can unpublish any team's listing (listing_b_id),
  --     and the publishing team cannot immediately republish a moderated listing (42501)
  perform set_config('request.jwt.claim.sub', super_admin::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', super_admin, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  res := public.unpublish_marketplace_map(listing_b_id);
  if res->>'status' <> 'unpublished' then
    raise exception 'Platform super admin failed to unpublish listing: %', res;
  end if;

  perform set_config('request.jwt.claim.sub', owner_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_b, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  begin
    perform public.publish_team_map_to_marketplace(team_b, draft_b_own, 'Bypass Attempt', '', '', '', 'comitia');
    raise exception 'Team owner must not bypass platform super admin takedown';
  exception when sqlstate '42501' then
    null;
  end;

  -- Unrelated outsider_c can no longer read unpublished listing_b_id's background
  perform set_config('request.jwt.claim.sub', outsider_c::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', outsider_c, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  media_res := public.media_authorize_reads('stallrun-map-drafts', array[img_path_b]);
  if jsonb_array_length(media_res->'fallbackPaths') <> 0 then
    raise exception 'Unrelated user should not read unpublished listing background: %', media_res;
  end if;

  execute 'reset role';
end;
$verify$;

select 'v080_map_marketplace_verified' as verification;

rollback;
