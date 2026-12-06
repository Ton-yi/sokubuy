begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function pg_temp.banner_actor(actor uuid, anonymous boolean default false) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(actor::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', actor, 'role',
    case when actor is null then 'anon' else 'authenticated' end, 'is_anonymous', anonymous)::text, true);
end;
$$;

create function pg_temp.banner_expect_error(statement text, expected text) returns void
language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlstate = expected then return; end if;
    raise;
  end;
  raise exception 'Expected % for %', expected, statement;
end;
$$;

-- Check the wire response against the stored columns and both directory views.
-- JSON null must be present as a key, including immediately after clearing.
create function pg_temp.check_banner_save(t uuid, e uuid, path text, media uuid) returns void
language plpgsql as $$
declare
  result jsonb;
  directory jsonb;
  entry jsonb;
begin
  result := public.set_event_banner(t, e, path);
  if result is distinct from jsonb_build_object('teamId', t, 'eventId', e, 'bannerPath', path, 'bannerMediaId', media)
    or not exists (select 1 from public.events where (team_id, id) = (t, e)
      and banner_path is not distinct from path and banner_media_id is not distinct from media) then
    raise exception 'Saved banner differs from expected path or media ID: %', result;
  end if;
  foreach directory in array array[public.list_team_activity_directory(t), public.list_my_access_spaces()] loop
    select item into strict entry from jsonb_array_elements(directory->'events') item where item->>'id' = e::text;
    if not (entry ? 'bannerPath') or entry->>'bannerPath' is distinct from path then
      raise exception 'Directory omitted or changed the banner path';
    end if;
  end loop;
end;
$$;

do $$
declare
  bucket constant text := 'stallrun-event-banners';
  t uuid := gen_random_uuid();
  e uuid := gen_random_uuid();
  other_team uuid := gen_random_uuid();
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
  prefix text := t::text || '/' || e::text || '/';
  first_path text := prefix || gen_random_uuid()::text || '.webp';
  next_path text := prefix || gen_random_uuid()::text || '.jpg';
  legacy_path text := prefix || gen_random_uuid()::text || '.png';
  last_path text := prefix || gen_random_uuid()::text || '.webp';
  orphan_path text := prefix || gen_random_uuid()::text || '.png';
  unrelated_path text := other_team::text || '/' || other_event::text || '/' || gen_random_uuid()::text || '.png';
  first_id uuid;
  next_id uuid;
  last_id uuid;
  actor uuid;
  path text;
  signature text;
  reads jsonb;
begin
  foreach signature in array array['private.event_banner_path(uuid,uuid,text)', 'private.can_access_event_banner(text,boolean)',
    'public.set_event_banner(uuid,uuid,text)', 'private.list_team_activity_directory(uuid)', 'private.list_my_access_spaces()'] loop
    if has_function_privilege('anon', signature, 'execute') or not has_function_privilege('authenticated', signature, 'execute') then
      raise exception 'Incorrect client grants on %', signature;
    end if;
  end loop;
  foreach signature in array array['private.media_allowed(text,text,boolean,text)', 'private.purge_team_event(uuid,uuid)'] loop
    if has_function_privilege('anon', signature, 'execute') or has_function_privilege('authenticated', signature, 'execute')
      or has_function_privilege('service_role', signature, 'execute') then
      raise exception 'Unexpected client/service grant on %', signature;
    end if;
  end loop;
  if not exists (select 1 from storage.buckets b where b.id = bucket and b.name = bucket and b.public = false
    and file_size_limit = 5242880 and allowed_mime_types @> array['image/jpeg','image/png','image/webp']
    and cardinality(allowed_mime_types) = 3) then raise exception 'Incorrect banner bucket configuration'; end if;

  insert into auth.users(id, is_anonymous)
    select id, id = anon_id from unnest(array[owner_id, admin_id, lead_id, member_id, runner_id,
      guest_id, day_id, revoked_id, outsider_id, anon_id]) id;
  insert into public.teams(id, name, created_by) values (t, 'Banner team', owner_id), (other_team, 'Other team', outsider_id);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (t, owner_id, 'owner', 'member', 'active', 'Owner'), (t, admin_id, 'admin', 'member', 'active', 'Admin'),
    (t, lead_id, 'member', 'member', 'active', 'Lead'), (t, member_id, 'member', 'member', 'active', 'Member'),
    (t, runner_id, 'member', 'member', 'active', 'Runner'), (t, guest_id, 'member', 'event_guest', 'active', 'Guest'),
    (t, day_id, 'member', 'event_guest', 'active', 'Day guest'), (t, revoked_id, 'member', 'member', 'revoked', 'Revoked'),
    (other_team, outsider_id, 'owner', 'member', 'active', 'Outsider');
  insert into public.events(team_id, id, name, membership_mode) values
    (t, e, 'Banner activity', 'selected'), (other_team, other_event, 'Other activity', 'selected');
  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (t, e, owner_id, 'lead', 'active'), (t, e, lead_id, 'lead', 'active'),
    (t, e, runner_id, 'runner', 'active'), (t, e, guest_id, 'viewer', 'active');
  insert into public.event_days(team_id, event_id, day) values (t, e, date '2099-01-01');
  insert into private.event_day_members(team_id, event_id, user_id, day, active)
    values (t, e, day_id, date '2099-01-01', true);

  set local role authenticated;
  foreach actor in array array[owner_id, admin_id, lead_id] loop
    perform pg_temp.banner_actor(actor);
    if public.media_authorize_upload(bucket, first_path, 'image/webp', 5242880)->>'status' is distinct from 'authorized'
      or public.media_authorize_upload(bucket, next_path, 'image/jpeg', 1)->>'status' is distinct from 'authorized'
      or public.media_authorize_upload(bucket, legacy_path, 'image/png', 4096)->>'status' is distinct from 'authorized' then
      raise exception 'Manager cannot authorize a valid upload';
    end if;
  end loop;
  perform pg_temp.banner_expect_error(format('select public.media_authorize_upload(%L,%L,%L,1)', bucket, first_path, 'image/gif'), '22023');
  perform pg_temp.banner_expect_error(format('select public.media_authorize_upload(%L,%L,%L,5242881)', bucket, first_path, 'image/webp'), '22023');
  foreach path in array array[
    prefix || 'AAAAAAAA-0000-0000-0000-000000000000.webp', first_path || '/extra',
    other_team::text || '/' || e::text || '/' || gen_random_uuid()::text || '.webp',
    t::text || '/' || other_event::text || '/' || gen_random_uuid()::text || '.webp', unrelated_path
  ] loop
    perform pg_temp.banner_expect_error(format('select public.media_authorize_upload(%L,%L,%L,1)', bucket, path, 'image/webp'), '42501');
    perform pg_temp.banner_expect_error(format('select public.set_event_banner(%L,%L,%L)', t, e, path), '22023');
  end loop;
  foreach path in array array[first_path, '', '  '] loop
    perform pg_temp.banner_expect_error(format('select public.set_event_banner(%L,%L,%L)', t, e, path), '22023');
  end loop;
  perform pg_temp.banner_expect_error(format('select public.set_event_banner(null,%L,null)', e), '22023');
  perform pg_temp.banner_expect_error(format('select public.set_event_banner(%L,null,null)', t), '22023');
  perform pg_temp.banner_expect_error(format('insert into storage.objects(bucket_id,name,owner_id) values (%L,%L,%L)',
    bucket, legacy_path, owner_id), '42501');
  insert into storage.objects(bucket_id, name, owner_id) values (bucket, legacy_path, lead_id::text);
  reset role;

  first_id := (public.media_register_ready_object(bucket, first_path, 'test-s3', first_path, 'ap-northeast-1',
    owner_id, t, e, 'image/webp', 512)->>'id')::uuid;
  next_id := (public.media_register_ready_object(bucket, next_path, 'test-s3', next_path, 'ap-northeast-1',
    admin_id, t, e, 'image/jpeg', 512)->>'id')::uuid;
  set local role authenticated;
  foreach actor in array array[owner_id, admin_id, lead_id, member_id, runner_id, guest_id, day_id, revoked_id, outsider_id, anon_id, null] loop
    perform pg_temp.banner_actor(actor, actor is not distinct from anon_id);
    reads := public.media_authorize_reads(bucket, array[first_path, legacy_path]);
    if actor = any(array[owner_id, admin_id, lead_id, member_id, runner_id, guest_id, day_id]) then
      if jsonb_array_length(reads->'objects') is distinct from 1
        or reads#>>'{objects,0,logical_path}' is distinct from first_path
        or reads->'fallbackPaths' is distinct from jsonb_build_array(legacy_path)
        or not exists (select 1 from storage.objects where bucket_id = bucket and name = legacy_path) then
        raise exception 'Authorized member cannot read both banner providers: %', reads;
      end if;
    elsif reads is distinct from '{"objects":[],"fallbackPaths":[]}'::jsonb
      or exists (select 1 from storage.objects where bucket_id = bucket and name = legacy_path) then
      raise exception 'Unauthorized read returned a banner: %', reads;
    end if;
    if actor is null or actor <> all(array[owner_id, admin_id, lead_id]) then
      perform pg_temp.banner_expect_error(format('select public.media_authorize_upload(%L,%L,%L,1)', bucket, last_path, 'image/webp'), '42501');
      perform pg_temp.banner_expect_error(format('select public.set_event_banner(%L,%L,%L)', t, e, first_path), '42501');
      perform pg_temp.banner_expect_error(format('insert into storage.objects(bucket_id,name,owner_id) values (%L,%L,%L)',
        bucket, last_path, actor), '42501');
    end if;
  end loop;
  perform pg_temp.banner_actor(owner_id);
  perform pg_temp.check_banner_save(t, e, first_path, first_id);
  perform pg_temp.check_banner_save(t, e, next_path, next_id);
  perform pg_temp.check_banner_save(t, e, next_path, next_id);
  reset role;
  if not exists (select 1 from private.media_objects where id = first_id and status = 'discarded'
    and discarded_at is not null and storage_deleted_at is null)
    or not exists (select 1 from private.media_objects where id = next_id and status = 'ready' and discarded_at is null) then
    raise exception 'Replacement or same-path retry changed the wrong media row';
  end if;
  set local role authenticated;
  perform pg_temp.check_banner_save(t, e, null, null);
  perform pg_temp.check_banner_save(t, e, legacy_path, null);
  reset role;
  if not exists (select 1 from private.media_objects where id = next_id and status = 'discarded'
    and discarded_at is not null and storage_deleted_at is null) then raise exception 'Clear left media active'; end if;

  -- Purge must also find uploads with missing scope metadata, including unattached reservations.
  last_id := (public.media_register_ready_object(bucket, last_path, 'test-s3', last_path, 'ap-northeast-1',
    owner_id, null, null, 'image/webp', 512)->>'id')::uuid;
  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, mime_type, byte_size, status)
    values (bucket, orphan_path, 's3', 'test-s3', orphan_path, 'image/png', 128, 'pending'),
           (bucket, unrelated_path, 's3', 'test-s3', unrelated_path, 'image/png', 128, 'ready');
  set local role authenticated;
  perform pg_temp.check_banner_save(t, e, last_path, last_id);
  perform public.delete_team_event(t, e, 'Banner activity');
  reset role;
  if exists (select 1 from public.events where (team_id, id) = (t, e))
    or (select count(*) from private.media_objects where logical_bucket = bucket and logical_path in (last_path, orphan_path)
      and status = 'discarded' and discarded_at is not null and storage_deleted_at is null) <> 2
    or not exists (select 1 from private.media_objects where logical_bucket = bucket and logical_path = unrelated_path and status = 'ready') then
    raise exception 'Purge failed to isolate and discard the activity banners';
  end if;
end;
$$;

select 'Activity banner upload, read ACLs, directories, replacement, fallback and purge verified.' as verification;
rollback;
