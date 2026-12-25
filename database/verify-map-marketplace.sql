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
  draft_a_second uuid := gen_random_uuid();
  draft_a_empty uuid := gen_random_uuid();
  draft_a_foreign_bg uuid := gen_random_uuid();
  draft_b_own uuid := gen_random_uuid();
  event_a uuid := gen_random_uuid();
  tpl_a uuid := gen_random_uuid();
  tpl_ver_a uuid := gen_random_uuid();
  event_map_a uuid := gen_random_uuid();
  draft_a_rev_before integer;
  draft_a_rev_after integer;
  event_map_count_after integer;
  org_res jsonb;
  my_team_res jsonb;
  no_bg_listing_id uuid;
  v_custom_tag text := 'Verify-' || left(team_a::text, 8);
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
    (owner_a, team_a, draft_a_second, 1, hall_a),
    (owner_a, team_a, draft_a_empty, 1, hall_a),
    (owner_a, team_a, draft_a_foreign_bg, 1, hall_a),
    (owner_b, team_b, draft_b_own, 1, hall_b);

  insert into private.map_draft_versions(owner_id, team_id, draft_id, revision, operation_id, file, location, image_hash, image_path, saved_by, hall_id) values
    (owner_a, team_a, draft_a, 1, gen_random_uuid(), file_a, private.map_library_hall_location(team_a, hall_a, true), img_hash_a, img_path_a, owner_a, hall_a),
    (owner_a, team_a, draft_a_second, 1, gen_random_uuid(), file_a, private.map_library_hall_location(team_a, hall_a, true), img_hash_a, img_path_a, owner_a, hall_a),
    (owner_a, team_a, draft_a_empty, 1, gen_random_uuid(), file_empty, private.map_library_hall_location(team_a, hall_a, true), null, null, owner_a, hall_a),
    (owner_a, team_a, draft_a_foreign_bg, 1, gen_random_uuid(), file_b, private.map_library_hall_location(team_a, hall_a, true), img_hash_b, img_path_b, owner_a, hall_a),
    (owner_b, team_b, draft_b_own, 1, gen_random_uuid(), file_b, private.map_library_hall_location(team_b, hall_b, true), img_hash_b, img_path_b, owner_b, hall_b);

  insert into public.events(id, team_id, name, status) values
    (event_a, team_a, 'Winter Event A', 'active');
  insert into public.map_templates(id, team_id, hall_id, name) values
    (tpl_a, team_a, hall_a, 'East Hall 4-6 Published');
  insert into public.template_versions(id, team_id, template_id, version, status, cells, units, content_hash, published_at) values
    (tpl_ver_a, team_a, tpl_a, 1, 'published', '[{"id":"c1"}]'::jsonb, '[{"id":"u1"}]'::jsonb, img_hash_a, now());
  insert into public.event_maps(id, team_id, event_id, hall_id, template_version_id, name, template_content_hash) values
    (event_map_a, team_a, event_a, hall_a, tpl_ver_a, 'Live Applied East 4-6', img_hash_a);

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

  -- ==========================================================================
  -- Wave F2 (v0.8.1): Map Template Organization, Direct Team Listings & No-BG Publish
  -- ==========================================================================
  execute 'reset role';

  -- 14. Verify private.map_template_organization RLS & zero direct client privileges
  select c.relrowsecurity into rls_enabled
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'map_template_organization';
  if coalesce(rls_enabled, false) is not true then
    raise exception 'private.map_template_organization must have RLS enabled';
  end if;

  select (
    has_table_privilege('anon', 'private.map_template_organization', 'SELECT')
    or has_table_privilege('authenticated', 'private.map_template_organization', 'SELECT')
    or has_table_privilege('authenticated', 'private.map_template_organization', 'INSERT')
    or has_table_privilege('authenticated', 'private.map_template_organization', 'UPDATE')
    or has_table_privilege('authenticated', 'private.map_template_organization', 'DELETE')
  ) into direct_privs;
  if direct_privs then
    raise exception 'Clients must not hold direct privileges on private.map_template_organization';
  end if;

  select revision into draft_a_rev_before from private.map_drafts where team_id = team_a and id = draft_a;

  execute 'set local role authenticated';

  -- 15. Cross-team read/write isolation on organization & team marketplace RPCs (42501)
  perform set_config('request.jwt.claim.sub', owner_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_b, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  begin
    perform public.list_team_map_template_organization(team_a);
    raise exception 'Team B owner must not list Team A template organization';
  exception when sqlstate '42501' then
    null;
  end;
  begin
    perform public.update_team_map_template_organization(team_a, array[draft_a], '{"pinned":true}'::jsonb);
    raise exception 'Team B owner must not update Team A template organization';
  exception when sqlstate '42501' then
    null;
  end;
  begin
    perform public.list_my_team_marketplace_maps(team_a);
    raise exception 'Team B owner must not list Team A marketplace maps directly';
  exception when sqlstate '42501' then
    null;
  end;
  -- Cross-team draft ID passed under Team B must be rejected cleanly (P0002)
  begin
    perform public.update_team_map_template_organization(team_b, array[draft_a], '{"series":"C109"}'::jsonb);
    raise exception 'Cross-team draft ID must not be accepted in Team B organization update';
  exception when sqlstate 'P0002' then
    null;
  end;

  -- General member_a can read organization & team marketplace listings, but cannot write organization (canEditTemplates = false)
  perform set_config('request.jwt.claim.sub', member_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', member_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  org_res := public.list_team_map_template_organization(team_a);
  if jsonb_typeof(org_res) <> 'array' or jsonb_array_length(org_res) <> 0 then
    raise exception 'Expected empty org array initially for team_a: %', org_res;
  end if;
  begin
    perform public.update_team_map_template_organization(team_a, array[draft_a], '{"pinned":true}'::jsonb);
    raise exception 'General member without canEditTemplates must not update template organization';
  exception when sqlstate '42501' then
    null;
  end;

  -- 16. Admin A (canEditTemplates) batch pins, sets series, archives & restores without touching map_drafts.revision or event_maps
  perform set_config('request.jwt.claim.sub', admin_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', admin_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  org_res := public.update_team_map_template_organization(
    team_a,
    array[draft_a, draft_a_second],
    '{"series":"C109","pinned":true}'::jsonb
  );
  if jsonb_array_length(org_res) <> 2
    or org_res#>>'{0,series}' <> 'C109'
    or (org_res#>>'{0,pinnedAt}') is null
    or (org_res#>>'{0,archivedAt}') is not null then
    raise exception 'Unexpected batch pin/series result: %', org_res;
  end if;

  -- Archive draft_a_second, then restore it cleanly
  org_res := public.update_team_map_template_organization(team_a, array[draft_a_second], '{"archived":true}'::jsonb);
  if (org_res#>>'{0,archivedAt}') is null or org_res#>>'{0,series}' <> 'C109' then
    raise exception 'Archive patch should set archivedAt while preserving series: %', org_res;
  end if;
  org_res := public.update_team_map_template_organization(team_a, array[draft_a_second], '{"archived":false}'::jsonb);
  if (org_res#>>'{0,archivedAt}') is not null then
    raise exception 'Restore patch should clear archivedAt: %', org_res;
  end if;

  -- Member A now sees both organization entries
  perform set_config('request.jwt.claim.sub', member_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', member_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  org_res := public.list_team_map_template_organization(team_a);
  if jsonb_array_length(org_res) <> 2 then
    raise exception 'Expected 2 org entries for team_a: %', org_res;
  end if;

  execute 'reset role';
  select revision into draft_a_rev_after from private.map_drafts where team_id = team_a and id = draft_a;
  select count(*)::integer into event_map_count_after from public.event_maps where id = event_map_a;
  if draft_a_rev_after <> draft_a_rev_before or event_map_count_after <> 1 then
    raise exception 'Template organization must not bump draft revision (% -> %) or alter event_maps (%)', draft_a_rev_before, draft_a_rev_after, event_map_count_after;
  end if;

  -- 17. Publish with p_include_background = false strips background_path/background_meta and blocks outsider media_authorize_reads
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  res := public.publish_team_map_to_marketplace(
    team_a, draft_a_second, 'C109 East 4-6 Grid Only', 'No background image', 'Tokyo Big Sight', 'East 4-6', 'comiket', false
  );
  no_bg_listing_id := (res->>'id')::uuid;
  if no_bg_listing_id is null
    or res->>'backgroundPath' is not null
    or (res->'backgroundMeta') <> 'null'::jsonb then
    raise exception 'Expected background-free publish result, got: %', res;
  end if;
  detail := public.get_map_marketplace_detail(no_bg_listing_id);
  if (detail->'templatePayload') ? 'background' then
    raise exception 'Background-free marketplace detail must strip background from templatePayload: %', detail;
  end if;

  -- Outsider C must NOT be authorized to read Team A's background image via media_authorize_reads
  perform set_config('request.jwt.claim.sub', outsider_c::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', outsider_c, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  media_res := public.media_authorize_reads('stallrun-map-drafts', array[img_path_a]);
  if jsonb_array_length(media_res->'objects') <> 0 or jsonb_array_length(media_res->'fallbackPaths') <> 0 then
    raise exception 'Outsider must not read team background when published with p_include_background=false: %', media_res;
  end if;

  -- Re-publish same listing with p_include_background = true (outsider gains read), then republish with false (outsider loses read)
  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  perform public.publish_team_map_to_marketplace(
    team_a, draft_a_second, 'C109 East 4-6 With BG', 'Temp bg', 'Tokyo Big Sight', 'East 4-6', 'comiket', true
  );
  perform set_config('request.jwt.claim.sub', outsider_c::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', outsider_c, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  media_res := public.media_authorize_reads('stallrun-map-drafts', array[img_path_a]);
  if not exists (
    select 1 from jsonb_array_elements(media_res->'objects') elem where elem->>'logical_path' = img_path_a
  ) then
    raise exception 'Outsider should read background once republished with p_include_background=true: %', media_res;
  end if;
  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  perform public.publish_team_map_to_marketplace(
    team_a, draft_a_second, 'C109 East 4-6 Grid Only Again', 'Revoked bg', 'Tokyo Big Sight', 'East 4-6', 'comiket', false
  );
  perform set_config('request.jwt.claim.sub', outsider_c::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', outsider_c, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  media_res := public.media_authorize_reads('stallrun-map-drafts', array[img_path_a]);
  if jsonb_array_length(media_res->'objects') <> 0 or jsonb_array_length(media_res->'fallbackPaths') <> 0 then
    raise exception 'Republishing with p_include_background=false must revoke outsider background read: %', media_res;
  end if;

  -- Anonymous caller must be rejected by all three new Wave F2 RPCs
  perform set_config('request.jwt.claim.sub', anon_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', anon_user, 'role', 'authenticated', 'is_anonymous', true)::text, true);
  begin
    perform public.list_team_map_template_organization(team_a);
    raise exception 'Anonymous user must not list template organization';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.update_team_map_template_organization(team_a, array[draft_a], '{"pinned":true}'::jsonb);
    raise exception 'Anonymous user must not update template organization';
  exception when sqlstate '42501' then null;
  end;
  begin
    perform public.list_my_team_marketplace_maps(team_a);
    raise exception 'Anonymous user must not list team marketplace maps';
  exception when sqlstate '42501' then null;
  end;

  -- 18. list_my_team_marketplace_maps returns exact published listings for Team A without templatePayload
  perform set_config('request.jwt.claim.sub', member_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', member_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  my_team_res := public.list_my_team_marketplace_maps(team_a);
  if jsonb_array_length(my_team_res->'items') <> 1
    or (my_team_res#>>'{items,0,id}')::uuid <> no_bg_listing_id
    or (my_team_res->'items'->0) ? 'templatePayload'
    or (my_team_res#>>'{items,0,canUnpublish}')::boolean is not false then
    raise exception 'Unexpected list_my_team_marketplace_maps result for member_a: %', my_team_res;
  end if;

  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  my_team_res := public.list_my_team_marketplace_maps(team_a);
  if jsonb_array_length(my_team_res->'items') <> 1
    or (my_team_res#>>'{items,0,canUnpublish}')::boolean is not true then
    raise exception 'Expected canUnpublish=true for owner_a in list_my_team_marketplace_maps: %', my_team_res;
  end if;

  -- 19. v0.8.2 Custom marketplace series tags: publish, normalize, filter case-insensitively, expose seriesTags, reject invalid
  begin
    perform public.publish_team_map_to_marketplace(team_a, draft_a_second, 'Bad All Tag', '', '', '', 'ALL', false);
    raise exception 'Series tag "ALL" must be rejected';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.publish_team_map_to_marketplace(team_a, draft_a_second, 'Blank Tag', '', '', '', '   ', false);
    raise exception 'Whitespace-only series tag must be rejected';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.publish_team_map_to_marketplace(team_a, draft_a_second, 'NBSP Only Tag', '', '', '', U&'\00A0\200B\FEFF', false);
    raise exception 'Unicode-whitespace-only series tag must be rejected';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.publish_team_map_to_marketplace(team_a, draft_a_second, 'Too Long Tag', '', '', '', repeat('A', 41), false);
    raise exception 'Overlong series tag (>40 chars) must be rejected';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.publish_team_map_to_marketplace(team_a, draft_a_second, 'Control Char Tag', '', '', '', E'Bad\nTag', false);
    raise exception 'Control characters in series tag must be rejected';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.publish_team_map_to_marketplace(team_a, draft_a_second, 'C1 Control Tag', '', '', '', U&'Bad\0085Tag', false);
    raise exception 'C1 control characters in series tag must be rejected';
  exception when sqlstate '22023' then null;
  end;

  -- Built-in tag canonicalization (' COMIKET ' -> 'comiket')
  res := public.publish_team_map_to_marketplace(
    team_a, draft_a_second, 'Canonical Builtin Check', '', '', '', ' COMIKET ', false
  );
  if res->>'seriesTag' <> 'comiket' then
    raise exception 'Built-in tag COMIKET must canonicalize to comiket, got: %', res->>'seriesTag';
  end if;

  -- Publish custom series tag with extra spaces + fullwidth space + NBSP -> normalized cleanly
  res := public.publish_team_map_to_marketplace(
    team_a, draft_a_second, 'Reitaisai East 4-6', 'Touhou custom tag test', 'Tokyo Big Sight', 'East 4-6', U&'  博麗神社\3000\00A0例大祭  ', false
  );
  if res->>'seriesTag' <> '博麗神社 例大祭' then
    raise exception 'Expected normalized custom seriesTag, got: %', res->>'seriesTag';
  end if;

  -- Publish isolated per-run custom tag whose title/venue/hall do NOT contain v_custom_tag
  res := public.publish_team_map_to_marketplace(
    team_a, draft_a_second, 'Neutral Hall Layout', 'Isolated tag test', 'Venue X', 'Hall Y', '  ' || v_custom_tag || '  ', false
  );
  if res->>'seriesTag' <> v_custom_tag then
    raise exception 'Expected trimmed custom tag %, got: %', v_custom_tag, res->>'seriesTag';
  end if;

  -- Member B filters case-insensitively by lower(v_custom_tag) and receives distinct seriesTags list
  perform set_config('request.jwt.claim.sub', member_b::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', member_b, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  res := public.list_map_marketplace('', lower(v_custom_tag), 20, 0);
  if jsonb_array_length(res->'items') <> 1 or (res#>>'{items,0,id}')::uuid <> no_bg_listing_id then
    raise exception 'Case-insensitive custom series_tag filter failed: %', res;
  end if;
  if not exists (select 1 from jsonb_array_elements_text(res->'seriesTags') t(val) where t.val = v_custom_tag) then
    raise exception 'Expected list_map_marketplace seriesTags to include published custom tag %: %', v_custom_tag, res->'seriesTags';
  end if;
  -- Search query matches custom series_tag even though title/venue/hall do not contain it
  res := public.list_map_marketplace(lower(v_custom_tag), 'all', 20, 0);
  if jsonb_array_length(res->'items') <> 1 or (res#>>'{items,0,id}')::uuid <> no_bg_listing_id then
    raise exception 'Search query should match custom series_tag independently of title: %', res;
  end if;
  -- Invalid filter control char rejected cleanly
  begin
    perform public.list_map_marketplace('', E'cp\n31', 20, 0);
    raise exception 'Control char in series filter must be rejected';
  exception when sqlstate '22023' then null;
  end;

  -- Unpublishing listing removes its custom tag from seriesTags
  perform set_config('request.jwt.claim.sub', owner_a::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_a, 'role', 'authenticated', 'is_anonymous', false)::text, true);
  perform public.unpublish_marketplace_map(no_bg_listing_id);
  res := public.list_map_marketplace('', 'all', 20, 0);
  if exists (select 1 from jsonb_array_elements_text(res->'seriesTags') t(val) where t.val = v_custom_tag) then
    raise exception 'Unpublished custom series tag leaked into seriesTags: %', res->'seriesTags';
  end if;

  execute 'reset role';
end;
$verify$;

select 'v080_map_marketplace_verified' as verification;

rollback;
