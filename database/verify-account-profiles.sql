-- Rollback verification script for private.account_profiles, member profile cards,
-- and stallrun-account-avatars subpath ACLs (cropped avatar / source / bio images).
begin;

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_teammate uuid := gen_random_uuid();
  v_event_guest uuid := gen_random_uuid();
  v_day1_guest uuid := gen_random_uuid();
  v_day2_guest uuid := gen_random_uuid();
  v_google_user uuid := gen_random_uuid();
  v_stranger uuid := gen_random_uuid();
  v_anon_user uuid := gen_random_uuid();

  v_team_a uuid := gen_random_uuid();
  v_team_b uuid := gen_random_uuid();
  v_event_a1 uuid := gen_random_uuid();

  v_bucket text := 'stallrun-account-avatars';
  v_avatar_path text := v_owner::text || '/' || gen_random_uuid()::text || '.webp';
  v_source_path text := v_owner::text || '/source/' || gen_random_uuid()::text || '.webp';
  v_bio_path text := v_owner::text || '/bio/' || gen_random_uuid()::text || '.webp';
  v_old_bio_path text := v_owner::text || '/bio/' || gen_random_uuid()::text || '.webp';
  v_bad_path text := v_owner::text || '/other/' || gen_random_uuid()::text || '.webp';
  v_foreign_path text := v_stranger::text || '/bio/' || gen_random_uuid()::text || '.webp';

  v_res jsonb;
  v_reads jsonb;
  v_empty constant jsonb := '{"objects":[],"fallbackPaths":[]}'::jsonb;
begin
  -- 1. Static privilege & invariant assertions.
  if has_table_privilege('anon', 'private.account_profiles', 'select')
    or has_table_privilege('authenticated', 'private.account_profiles', 'select')
    or has_table_privilege('authenticated', 'private.account_profiles', 'insert')
    or has_function_privilege('anon', 'public.get_my_account_profile()', 'execute')
    or has_function_privilege('anon', 'public.save_my_account_profile(text,jsonb,text,jsonb,boolean)', 'execute')
    or has_function_privilege('anon', 'public.get_member_profile_card(uuid,uuid,uuid)', 'execute')
    or has_function_privilege('anon', 'public.list_member_avatars(uuid[])', 'execute') then
    raise exception 'Unexpected table or anon execute privilege on account_profiles';
  end if;

  if exists (
    select 1 from pg_proc
    where pronamespace = 'private'::regnamespace
      and prosrc like '%storage.objects%'
  ) then
    raise exception 'Private business function directly references legacy storage.objects';
  end if;

  -- 2. Fixture setup (all rolled back at end of script).
  insert into auth.users (id, is_anonymous, raw_user_meta_data) values
    (v_owner, false, jsonb_build_object('display_name', 'Owner Alice', 'avatar_storage_path', v_avatar_path)),
    (v_teammate, false, jsonb_build_object('display_name', 'Teammate Bob')),
    (v_event_guest, false, jsonb_build_object('display_name', 'Event Guest Carol')),
    (v_day1_guest, false, jsonb_build_object('display_name', 'Day1 Guest Dave')),
    (v_day2_guest, false, jsonb_build_object('display_name', 'Day2 Guest Eve')),
    (v_google_user, false, jsonb_build_object('display_name', 'Google Frank', 'avatar_url', 'https://lh3.googleusercontent.com/a/example-photo')),
    (v_stranger, false, jsonb_build_object('display_name', 'Stranger Mallory')),
    (v_anon_user, true, '{}'::jsonb);

  insert into public.teams (id, name, created_by) values
    (v_team_a, 'Profile Verify Team A', v_owner),
    (v_team_b, 'Profile Verify Team B', v_stranger);

  insert into public.team_members (team_id, user_id, role, status, membership_kind, display_name) values
    (v_team_a, v_owner, 'owner', 'active', 'member', 'Team A Alice'),
    (v_team_a, v_teammate, 'member', 'active', 'member', 'Team A Bob'),
    (v_team_a, v_google_user, 'member', 'active', 'member', 'Team A Frank'),
    (v_team_a, v_event_guest, 'member', 'active', 'event_guest', 'Event Carol'),
    (v_team_a, v_day1_guest, 'member', 'active', 'event_guest', 'Day1 Dave'),
    (v_team_a, v_day2_guest, 'member', 'active', 'event_guest', 'Day2 Eve'),
    (v_team_b, v_stranger, 'owner', 'active', 'member', 'Team B Mallory');

  -- Use selected membership_mode so teammate (not in Event A1) is isolated from event_guest / day guests.
  insert into public.events (id, team_id, name, membership_mode) values
    (v_event_a1, v_team_a, 'Profile Verify Event A1', 'selected');

  insert into public.event_members (team_id, event_id, user_id, role, status) values
    (v_team_a, v_event_a1, v_owner, 'lead', 'active'),
    (v_team_a, v_event_a1, v_event_guest, 'runner', 'active');

  insert into public.event_days (team_id, event_id, day) values
    (v_team_a, v_event_a1, date '2099-08-15'),
    (v_team_a, v_event_a1, date '2099-08-16');

  insert into private.event_day_members (team_id, event_id, user_id, day, active) values
    (v_team_a, v_event_a1, v_day1_guest, date '2099-08-15', true),
    (v_team_a, v_event_a1, v_day2_guest, date '2099-08-16', true);

  -- 3. Owner uploads avatar, source, bio, old_bio and rejects invalid/foreign paths.
  perform set_config('request.jwt.claim.sub', v_owner::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_owner, 'role', 'authenticated', 'is_anonymous', false)::text, true);

  if public.media_authorize_upload(v_bucket, v_avatar_path, 'image/webp', 1024) ->> 'status' <> 'authorized'
    or public.media_authorize_upload(v_bucket, v_source_path, 'image/webp', 2048) ->> 'status' <> 'authorized'
    or public.media_authorize_upload(v_bucket, v_bio_path, 'image/webp', 2048) ->> 'status' <> 'authorized' then
    raise exception 'Owner subpath upload authorization failed';
  end if;

  begin
    perform public.media_authorize_upload(v_bucket, v_bad_path, 'image/webp', 1024);
    raise exception 'Invalid subpath accepted';
  exception when insufficient_privilege then null;
  end;

  begin
    perform public.media_authorize_upload(v_bucket, v_foreign_path, 'image/webp', 1024);
    raise exception 'Foreign owner path accepted';
  exception when insufficient_privilege then null;
  end;

  perform public.media_register_ready_object(v_bucket, v_avatar_path, 'test-s3', v_avatar_path, 'ap-northeast-1', v_owner, null, null, 'image/webp', 1024);
  perform public.media_register_ready_object(v_bucket, v_source_path, 'test-s3', v_source_path, 'ap-northeast-1', v_owner, null, null, 'image/webp', 2048);
  perform public.media_register_ready_object(v_bucket, v_bio_path, 'test-s3', v_bio_path, 'ap-northeast-1', v_owner, null, null, 'image/webp', 2048);
  perform public.media_register_ready_object(v_bucket, v_old_bio_path, 'test-s3', v_old_bio_path, 'ap-northeast-1', v_owner, null, null, 'image/webp', 2048);

  -- 4. Owner saves and reads own profile.
  v_res := public.save_my_account_profile(
    '常驻东馆企业摊与画集摊，联系请站内私信。',
    jsonb_build_array(v_bio_path),
    v_source_path,
    jsonb_build_object('x', 120, 'y', 80, 'size', 400, 'imageWidth', 1000, 'imageHeight', 800),
    true
  );
  if v_res ->> 'bio' <> '常驻东馆企业摊与画集摊，联系请站内私信。'
    or v_res ->> 'avatarSourcePath' <> v_source_path
    or jsonb_array_length(v_res -> 'bioImages') <> 1 then
    raise exception 'Owner profile save result mismatch: %', v_res;
  end if;

  -- Saving bio only with p_update_avatar_source = false preserves avatar_source_path & crop_state.
  v_res := public.save_my_account_profile('更新后的个人简介', jsonb_build_array(v_bio_path), null, null, false);
  if v_res ->> 'avatarSourcePath' <> v_source_path or v_res -> 'avatarCropState' is null then
    raise exception 'Bio-only save accidentally cleared avatar source state';
  end if;

  -- Owner can read own avatar, source, bio and old_bio.
  v_reads := public.media_authorize_reads(v_bucket, array[v_avatar_path, v_source_path, v_bio_path, v_old_bio_path]);
  if jsonb_array_length(v_reads -> 'objects') <> 4 then
    raise exception 'Owner cannot read all own media objects: %', v_reads;
  end if;

  -- 5. Same-team member (Bob) reads owner's card + avatar + active bio image, but NOT source or old_bio.
  perform set_config('request.jwt.claim.sub', v_teammate::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_teammate, 'role', 'authenticated', 'is_anonymous', false)::text, true);

  v_res := public.get_member_profile_card(v_owner, v_team_a, null);
  if v_res ->> 'displayName' <> 'Team A Alice'
    or v_res ->> 'bio' <> '更新后的个人简介'
    or v_res ->> 'avatarPath' <> v_avatar_path
    or (v_res ? 'avatarSourcePath')
    or (v_res ? 'avatarCropState') then
    raise exception 'Teammate member card payload invalid: %', v_res;
  end if;

  v_reads := public.media_authorize_reads(v_bucket, array[v_avatar_path, v_bio_path, v_source_path, v_old_bio_path]);
  if jsonb_array_length(v_reads -> 'objects') <> 2
    or exists (
      select 1 from jsonb_array_elements(v_reads -> 'objects') obj
      where obj ->> 'logical_path' in (v_source_path, v_old_bio_path)
    ) then
    raise exception 'Teammate media read ACL mismatch (source or old bio leaked): %', v_reads;
  end if;

  -- Check Google fallback URL visibility for Frank, then verify avatar_cleared revokes it.
  v_res := public.get_member_profile_card(v_google_user, v_team_a, null);
  if v_res ->> 'avatarPath' is not null
    or v_res ->> 'fallbackAvatarUrl' <> 'https://lh3.googleusercontent.com/a/example-photo' then
    raise exception 'Google fallback avatar URL missing for teammate: %', v_res;
  end if;

  -- 6. Same-event guest (Carol) reads owner's card & bio image, denied source image & denied non-event teammate Bob.
  perform set_config('request.jwt.claim.sub', v_event_guest::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_event_guest, 'role', 'authenticated', 'is_anonymous', false)::text, true);

  v_res := public.get_member_profile_card(v_owner, v_team_a, v_event_a1);
  if v_res ->> 'bio' <> '更新后的个人简介' then
    raise exception 'Event guest failed to read co-event owner card';
  end if;
  v_reads := public.media_authorize_reads(v_bucket, array[v_bio_path, v_source_path]);
  if jsonb_array_length(v_reads -> 'objects') <> 1
    or (v_reads -> 'objects' -> 0 ->> 'logical_path') <> v_bio_path then
    raise exception 'Event guest media ACL mismatch: %', v_reads;
  end if;
  begin
    perform public.get_member_profile_card(v_teammate, v_team_a, v_event_a1);
    raise exception 'Event guest read formal team member outside selected event';
  exception when insufficient_privilege then null;
  end;

  -- 7. Day1 guest reads owner (full event participant), but CANNOT read Day2 guest (disjoint days).
  perform set_config('request.jwt.claim.sub', v_day1_guest::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_day1_guest, 'role', 'authenticated', 'is_anonymous', false)::text, true);

  v_res := public.get_member_profile_card(v_owner, v_team_a, v_event_a1);
  if v_res ->> 'bio' <> '更新后的个人简介' then
    raise exception 'Day1 guest failed to read co-event owner card';
  end if;
  begin
    perform public.get_member_profile_card(v_day2_guest, v_team_a, v_event_a1);
    raise exception 'Day1 guest read disjoint Day2 guest card';
  exception when insufficient_privilege then null;
  end;

  -- 8. Stranger (Team B) is 100% blocked from owner's card, avatar list, and media reads.
  perform set_config('request.jwt.claim.sub', v_stranger::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_stranger, 'role', 'authenticated', 'is_anonymous', false)::text, true);

  begin
    perform public.get_member_profile_card(v_owner, v_team_a, null);
    raise exception 'Cross-team stranger read owner profile card';
  exception when insufficient_privilege then null;
  end;

  if public.list_member_avatars(array[v_owner, v_google_user]) <> '[]'::jsonb then
    raise exception 'Cross-team stranger received avatar entries';
  end if;

  if public.media_authorize_reads(v_bucket, array[v_avatar_path, v_bio_path, v_source_path]) <> v_empty then
    raise exception 'Cross-team stranger authorized for owner media';
  end if;

  -- 9. Anonymous user and unauthenticated (anon) JWT are 100% rejected.
  perform set_config('request.jwt.claim.sub', v_anon_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_anon_user, 'role', 'authenticated', 'is_anonymous', true)::text, true);
  begin
    perform public.get_member_profile_card(v_owner, null, null);
    raise exception 'Anonymous user read member profile card';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'anon')::text, true);
  begin
    perform public.get_my_account_profile();
    raise exception 'Unauthenticated anon read own profile';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.get_member_profile_card(v_owner, null, null);
    raise exception 'Unauthenticated anon read member profile card';
  exception when insufficient_privilege then null;
  end;

  -- 10. Active avatar clear revokes both fallback URL and stored avatar visibility.
  update auth.users
  set raw_user_meta_data = raw_user_meta_data || jsonb_build_object('avatar_cleared', true)
  where id in (v_owner, v_google_user);

  perform set_config('request.jwt.claim.sub', v_teammate::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_teammate, 'role', 'authenticated', 'is_anonymous', false)::text, true);

  v_res := public.get_member_profile_card(v_google_user, v_team_a, null);
  if v_res ->> 'fallbackAvatarUrl' is not null or v_res ->> 'avatarPath' is not null then
    raise exception 'avatar_cleared did not suppress Google fallback avatar';
  end if;
  if public.media_authorize_reads(v_bucket, array[v_avatar_path]) <> v_empty then
    raise exception 'avatar_cleared did not revoke teammate read on old avatar';
  end if;
end $$;

select 'Account profiles, member cards and avatar subpath ACLs verified.' as verification;
rollback;
