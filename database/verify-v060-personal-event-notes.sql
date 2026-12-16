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
  e_purge uuid := gen_random_uuid();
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

  day1 date := date '2099-10-10';
  day2 date := date '2099-10-11';

  bucket constant text := 'stallrun-personal-note-images';
  empty_reads constant jsonb := '{"objects":[],"fallbackPaths":[]}'::jsonb;

  signature text;
  actor uuid;
  cnt integer;
  res jsonb;
  read_res jsonb;
  auth_reads_src text;
  bucket_row record;

  runner_img_s3 text;
  runner_img_s3_2 text;
  runner_img_legacy text;
  runner_img_unattached text;
  runner_img_unuploaded text;
  runner_img_extra text;
  runner_img_list jsonb := '[]'::jsonb;
  owner_img_tampered text;
  guest_img_s3 text;
  purge_img_1 text;
  purge_img_2 text;
  i integer;
  p text;
  img_status text;
  img_discarded_at timestamptz;
begin
  -- 1. Storage bucket configuration (private, 5 MiB, jpeg/png/webp)
  select id, public, file_size_limit, allowed_mime_types
    into bucket_row
    from storage.buckets
    where id = bucket;
  if not found then
    raise exception 'Bucket % is missing', bucket;
  end if;
  assert bucket_row.public = false;
  assert bucket_row.file_size_limit = 5242880;
  assert bucket_row.allowed_mime_types @> array['image/jpeg', 'image/png', 'image/webp'];
  assert cardinality(bucket_row.allowed_mime_types) = 3;

  -- 2. Table private.personal_event_notes exists with RLS enabled and zero browser grants
  if not exists (
    select 1 from pg_tables
    where schemaname = 'private' and tablename = 'personal_event_notes' and rowsecurity
  ) then
    raise exception 'Table private.personal_event_notes missing or RLS disabled';
  end if;

  if has_table_privilege('anon', 'private.personal_event_notes', 'select')
    or has_table_privilege('anon', 'private.personal_event_notes', 'insert')
    or has_table_privilege('anon', 'private.personal_event_notes', 'update')
    or has_table_privilege('anon', 'private.personal_event_notes', 'delete')
    or has_table_privilege('authenticated', 'private.personal_event_notes', 'select')
    or has_table_privilege('authenticated', 'private.personal_event_notes', 'insert')
    or has_table_privilege('authenticated', 'private.personal_event_notes', 'update')
    or has_table_privilege('authenticated', 'private.personal_event_notes', 'delete') then
    raise exception 'Browser roles must have zero direct privileges on private.personal_event_notes';
  end if;

  -- 3. Verify v_needs_owner whitelist in public.media_authorize_reads includes both buckets
  select p_fn.prosrc into strict auth_reads_src
  from pg_proc p_fn
  join pg_namespace n on n.oid = p_fn.pronamespace
  where n.nspname = 'public' and p_fn.proname = 'media_authorize_reads';
  assert auth_reads_src like '%stallrun-personal-note-images%';
  assert auth_reads_src like '%stallrun-team-assets%';

  -- 4. Function execute grants
  foreach signature in array array[
    'public.list_my_personal_event_notes(uuid[])',
    'public.upsert_personal_event_note(uuid,uuid,text,jsonb,integer)',
    'public.delete_personal_event_note(uuid,uuid,integer)',
    'public.discard_unattached_personal_note_images(uuid,uuid,text[])',
    'public.media_authorize_reads(text,text[])'
  ] loop
    if has_function_privilege('anon', signature, 'execute')
      or not has_function_privilege('authenticated', signature, 'execute') then
      raise exception 'Incorrect execute grants on %', signature;
    end if;
  end loop;

  foreach signature in array array[
    'private.media_allowed(text,text,boolean,text)',
    'private.purge_team_event(uuid,uuid)'
  ] loop
    if has_function_privilege('anon', signature, 'execute')
      or has_function_privilege('authenticated', signature, 'execute') then
      raise exception 'Internal function % must not be executable by browser roles', signature;
    end if;
  end loop;

  -- 5. Seed multi-team, full role matrix fixture
  insert into auth.users(id, is_anonymous)
    select id, id = anon_id from unnest(array[
      owner_id, admin_id, lead_id, member_id, runner_id,
      guest_id, day_id, revoked_id, outsider_id, anon_id
    ]) id;

  insert into public.teams(id, name, created_by) values
    (t, 'Stage3 Primary Team', owner_id),
    (other_team, 'Stage3 Other Team', outsider_id);

  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name, joined_at) values
    (t, owner_id, 'owner', 'member', 'active', 'Team Owner', '2026-01-01T00:00:00Z'),
    (t, admin_id, 'admin', 'member', 'active', 'Team Admin', '2026-01-02T00:00:00Z'),
    (t, lead_id, 'member', 'member', 'active', 'Event Lead', '2026-01-03T00:00:00Z'),
    (t, member_id, 'member', 'member', 'active', 'Formal Unjoined', '2026-01-04T00:00:00Z'),
    (t, runner_id, 'member', 'member', 'active', 'Runner', '2026-01-05T00:00:00Z'),
    (t, guest_id, 'member', 'event_guest', 'active', 'Event Guest', '2026-01-06T00:00:00Z'),
    (t, day_id, 'member', 'event_guest', 'active', 'Day Guest', '2026-01-07T00:00:00Z'),
    (t, revoked_id, 'member', 'member', 'revoked', 'Revoked Member', '2026-01-08T00:00:00Z'),
    (other_team, outsider_id, 'owner', 'member', 'active', 'Outsider Owner', '2026-01-09T00:00:00Z');

  insert into public.events(team_id, id, name, membership_mode, created_at) values
    (t, e1, 'Comic Market 109', 'selected', '2026-02-01T00:00:00Z'),
    (t, e2, 'M3 Autumn 2026', 'selected', '2026-02-02T00:00:00Z'),
    (t, e_legacy, 'Legacy Archive Event', 'legacy', '2026-02-03T00:00:00Z'),
    (t, e_purge, 'Purge Target Event', 'selected', '2026-02-04T00:00:00Z'),
    (other_team, other_event, 'Other Team Event', 'selected', '2026-02-05T00:00:00Z');

  insert into public.event_members(team_id, event_id, user_id, role, status, joined_at) values
    (t, e1, owner_id, 'owner', 'active', '2026-03-01T00:00:00Z'),
    (t, e1, admin_id, 'lead', 'active', '2026-03-02T00:00:00Z'),
    (t, e1, lead_id, 'lead', 'active', '2026-03-03T00:00:00Z'),
    (t, e1, runner_id, 'runner', 'active', '2026-03-04T00:00:00Z'),
    (t, e1, guest_id, 'viewer', 'active', '2026-03-05T00:00:00Z'),
    (t, e2, owner_id, 'owner', 'active', '2026-03-06T00:00:00Z'),
    (t, e2, runner_id, 'runner', 'active', '2026-03-07T00:00:00Z'),
    (t, e_purge, owner_id, 'owner', 'active', '2026-03-08T00:00:00Z'),
    (t, e_purge, runner_id, 'runner', 'active', '2026-03-09T00:00:00Z'),
    (other_team, other_event, outsider_id, 'owner', 'active', '2026-03-10T00:00:00Z');

  insert into public.event_days(team_id, event_id, day) values
    (t, e1, day1),
    (t, e1, day2);

  insert into private.event_day_members(team_id, event_id, user_id, day, active) values
    (t, e1, day_id, day1, true);

  -- 6. Prepare paths and verify upload authorization boundaries
  runner_img_s3 := format('%s/%s/%s/%s.webp', runner_id, t, e1, gen_random_uuid());
  runner_img_s3_2 := format('%s/%s/%s/%s.jpg', runner_id, t, e1, gen_random_uuid());
  runner_img_legacy := format('%s/%s/%s/%s.png', runner_id, t, e1, gen_random_uuid());
  runner_img_unattached := format('%s/%s/%s/%s.webp', runner_id, t, e1, gen_random_uuid());
  runner_img_unuploaded := format('%s/%s/%s/%s.webp', runner_id, t, e1, gen_random_uuid());
  runner_img_extra := format('%s/%s/%s/%s.webp', runner_id, t, e1, gen_random_uuid());
  owner_img_tampered := format('%s/%s/%s/%s.webp', owner_id, t, e1, gen_random_uuid());
  guest_img_s3 := format('%s/%s/%s/%s.webp', guest_id, t, e1, gen_random_uuid());

  set local role authenticated;
  perform pg_temp.set_actor(runner_id);

  -- Valid upload authorization for own 4-segment path
  res := public.media_authorize_upload(bucket, runner_img_s3, 'image/webp', 1024);
  assert res->>'status' = 'authorized';
  assert res->>'ownerId' = runner_id::text;

  -- Reject oversized (> 5 MiB) or disallowed MIME (image/gif)
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(%L, %L, ''image/webp'', 5242881)', bucket, runner_img_s3),
    '22023'
  );
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(%L, %L, ''image/gif'', 1024)', bucket, runner_img_s3),
    '22023'
  );
  -- Reject malformed path (3 segments, .gif extension, other owner's prefix, inaccessible event)
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(%L, %L, ''image/webp'', 1024)', bucket, format('%s/%s/%s.webp', t, e1, gen_random_uuid())),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(%L, %L, ''image/webp'', 1024)', bucket, format('%s/%s/%s/%s.gif', runner_id, t, e1, gen_random_uuid())),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(%L, %L, ''image/webp'', 1024)', bucket, owner_img_tampered),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(%L, %L, ''image/webp'', 1024)', bucket, format('%s/%s/%s/%s.webp', runner_id, other_team, other_event, gen_random_uuid())),
    '42501'
  );

  -- Even Team Owner CANNOT upload under runner_id's prefix
  perform pg_temp.set_actor(owner_id);
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(%L, %L, ''image/webp'', 1024)', bucket, runner_img_s3),
    '42501'
  );

  -- Seed S3 ready media_objects & legacy storage.objects rows as service/superuser
  reset role;
  perform public.media_register_ready_object(bucket, runner_img_s3, 's3-bucket', 'test/' || runner_img_s3, 'ap-northeast-1', runner_id, t, e1, 'image/webp', 1024);
  perform public.media_register_ready_object(bucket, runner_img_s3_2, 's3-bucket', 'test/' || runner_img_s3_2, 'ap-northeast-1', runner_id, t, e1, 'image/jpeg', 2048);
  perform public.media_register_ready_object(bucket, runner_img_unattached, 's3-bucket', 'test/' || runner_img_unattached, 'ap-northeast-1', runner_id, t, e1, 'image/webp', 512);
  insert into storage.objects(bucket_id, name, owner_id, metadata)
    values (bucket, runner_img_legacy, runner_id::text, '{"size":128,"mimetype":"image/png"}'::jsonb);

  -- 7. Validation guards: > 1000 chars, > 9 images, duplicate images, unuploaded image, wrong owner prefix
  set local role authenticated;
  perform pg_temp.set_actor(runner_id);

  -- Direct table access must be denied
  perform pg_temp.expect_error('select count(*) from private.personal_event_notes', '42501');

  -- 1001 Unicode characters rejected with 22023 (1000 allowed)
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, %L, ''[]''::jsonb, 0)', t, e1, repeat('あ', 1001)),
    '22023'
  );

  -- Unuploaded image rejected with 22023
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''note'', %L::jsonb, 0)', t, e1, jsonb_build_array(runner_img_unuploaded)::text),
    '22023'
  );

  -- Duplicate image path rejected with 22023
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''note'', %L::jsonb, 0)', t, e1, jsonb_build_array(runner_img_s3, runner_img_s3)::text),
    '22023'
  );

  -- Wrong event path rejected with 22023
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''note'', %L::jsonb, 0)', t, e2, jsonb_build_array(runner_img_s3)::text),
    '22023'
  );

  -- 10 images rejected with 22023 (9 images accepted)
  reset role;
  runner_img_list := jsonb_build_array(runner_img_s3, runner_img_s3_2, runner_img_legacy);
  for i in 4..9 loop
    p := format('%s/%s/%s/%s.webp', runner_id, t, e1, gen_random_uuid());
    perform public.media_register_ready_object(bucket, p, 's3-bucket', 'test/' || p, 'ap-northeast-1', runner_id, t, e1, 'image/webp', 256);
    runner_img_list := runner_img_list || jsonb_build_array(p);
  end loop;
  perform public.media_register_ready_object(bucket, runner_img_extra, 's3-bucket', 'test/' || runner_img_extra, 'ap-northeast-1', runner_id, t, e1, 'image/webp', 256);

  set local role authenticated;
  perform pg_temp.set_actor(runner_id);
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''ten'', %L::jsonb, 0)', t, e1, (runner_img_list || jsonb_build_array(runner_img_extra))::text),
    '22023'
  );

  -- 8. Valid save with 1000 Unicode chars + 9 images succeeds at revision 1
  res := public.upsert_personal_event_note(t, e1, repeat('あ', 1000), runner_img_list, 0);
  assert (res->>'deleted')::boolean = false;
  assert (res #>> '{note,revision}')::integer = 1;
  assert (res #>> '{note,teamId}') = t::text;
  assert (res #>> '{note,eventId}') = e1::text;
  assert char_length(res #>> '{note,markdown}') = 1000;
  assert jsonb_array_length(res #> '{note,images}') = 9;
  assert jsonb_array_length(res->'discardedImagePaths') = 0;

  -- Unattached upload cleanup discards ONLY unattached path, preserving attached runner_img_s3
  res := public.discard_unattached_personal_note_images(t, e1, array[runner_img_unattached, runner_img_s3]);
  assert (res->>'discardedCount')::integer = 1;
  reset role;
  select status, discarded_at into strict img_status, img_discarded_at
    from private.media_objects where logical_bucket = bucket and logical_path = runner_img_unattached;
  assert img_status = 'discarded' and img_discarded_at is not null;
  select status into strict img_status
    from private.media_objects where logical_bucket = bucket and logical_path = runner_img_s3;
  assert img_status = 'ready';

  -- 9. Strict Owner-Only Read Isolation (Notes + Signed Media Reads + Storage RLS)
  -- Runner CAN read own note & sign own S3 + legacy attached images (cannot sign discarded unattached image)
  set local role authenticated;
  perform pg_temp.set_actor(runner_id);
  res := public.list_my_personal_event_notes(array[e1]);
  assert jsonb_array_length(res->'notes') = 1;
  assert res #>> '{notes,0,eventId}' = e1::text;

  read_res := public.media_authorize_reads(bucket, array[runner_img_s3, runner_img_legacy, runner_img_unattached]);
  assert jsonb_array_length(read_res->'objects') = 1;
  assert read_res #>> '{objects,0,logical_path}' = runner_img_s3;
  assert read_res->'fallbackPaths' = jsonb_build_array(runner_img_legacy);

  -- Team Owner, Team Admin, Event Lead, Formal Member, Event Guest, Day Guest, Revoked, Outsider, Anon, Null
  -- MUST NEVER see runner_id's note or sign runner_id's S3/legacy images!
  foreach actor in array array[owner_id, admin_id, lead_id, member_id, guest_id, day_id, revoked_id, outsider_id, anon_id, null] loop
    perform pg_temp.set_actor(actor, actor is not distinct from anon_id);

    if actor is null or actor = anon_id then
      perform pg_temp.expect_error('select public.list_my_personal_event_notes(null)', '42501');
    else
      res := public.list_my_personal_event_notes(null);
      assert jsonb_array_length(res->'notes') = 0;
    end if;

    -- Attempting to sign runner's note images MUST yield empty objects & fallbackPaths (even for Team Owner!)
    read_res := public.media_authorize_reads(bucket, array[runner_img_s3, runner_img_s3_2, runner_img_legacy]);
    assert read_res = empty_reads;

    -- Direct storage.objects RLS SELECT MUST see 0 rows of runner's legacy image
    select count(*) into cnt from storage.objects where bucket_id = bucket and name = runner_img_legacy;
    assert cnt = 0;
  end loop;

  -- Tampered owner_id check: proves v_needs_owner is active in media_authorize_reads!
  -- Even if a media_objects row sits at owner_id's path prefix and is referenced in owner_id's note,
  -- if media_objects.owner_id != owner_id, media_authorize_reads MUST deny it!
  reset role;
  perform public.media_register_ready_object(bucket, owner_img_tampered, 's3-bucket', 'test/' || owner_img_tampered, 'ap-northeast-1', runner_id, t, e1, 'image/webp', 128);
  insert into private.personal_event_notes(owner_user_id, team_id, event_id, markdown, images)
    values (owner_id, t, e1, 'tamper check', jsonb_build_array(owner_img_tampered));
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  read_res := public.media_authorize_reads(bucket, array[owner_img_tampered]);
  assert read_res = empty_reads;
  reset role;
  delete from private.personal_event_notes where (owner_user_id, event_id) = (owner_id, e1);
  delete from private.media_objects where logical_bucket = bucket and logical_path = owner_img_tampered;

  -- 10. Optimistic concurrency (PT409), image removal -> discarded, and empty save -> auto-delete + discarded
  set local role authenticated;
  perform pg_temp.set_actor(runner_id);

  -- Stale expected_revision = 0 or 2 must raise PT409
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''stale create'', ''[]''::jsonb, 0)', t, e1),
    'PT409'
  );
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''stale update'', ''[]''::jsonb, 99)', t, e1),
    'PT409'
  );
  perform pg_temp.expect_error(
    format('select public.delete_personal_event_note(%L, %L, 99)', t, e1),
    'PT409'
  );

  -- Update note to keep ONLY [runner_img_s3, runner_img_legacy]: the other 7 images (including runner_img_s3_2) must be marked discarded!
  res := public.upsert_personal_event_note(
    t, e1, 'https://webcatalog.circle.ms/Circle/123',
    jsonb_build_array(runner_img_s3, runner_img_legacy), 1
  );
  assert (res->>'deleted')::boolean = false;
  assert (res #>> '{note,revision}')::integer = 2;
  assert jsonb_array_length(res #> '{note,images}') = 2;
  assert jsonb_array_length(res->'discardedImagePaths') = 7;

  reset role;
  select status, discarded_at into strict img_status, img_discarded_at
    from private.media_objects where logical_bucket = bucket and logical_path = runner_img_s3_2;
  assert img_status = 'discarded' and img_discarded_at is not null;
  select status into strict img_status
    from private.media_objects where logical_bucket = bucket and logical_path = runner_img_s3;
  assert img_status = 'ready';

  -- Removed image can no longer be signed even by runner_id
  set local role authenticated;
  perform pg_temp.set_actor(runner_id);
  read_res := public.media_authorize_reads(bucket, array[runner_img_s3_2]);
  assert read_res = empty_reads;

  -- Saving whitespace-only markdown + empty images auto-deletes the row and marks remaining runner_img_s3 discarded!
  res := public.upsert_personal_event_note(t, e1, E'   \n\t　 ', '[]'::jsonb, 2);
  assert (res->>'deleted')::boolean = true;
  assert (res->'note') = 'null'::jsonb;
  assert jsonb_array_length(res->'discardedImagePaths') = 2;

  res := public.list_my_personal_event_notes(array[e1]);
  assert jsonb_array_length(res->'notes') = 0;

  reset role;
  select count(*) into cnt from private.personal_event_notes where (owner_user_id, event_id) = (runner_id, e1);
  assert cnt = 0;
  select status, discarded_at into strict img_status, img_discarded_at
    from private.media_objects where logical_bucket = bucket and logical_path = runner_img_s3;
  assert img_status = 'discarded' and img_discarded_at is not null;

  -- 11. Event access matrix: event_guest, day_guest, unjoined formal member, revocation, and explicit delete RPC
  reset role;
  perform public.media_register_ready_object(bucket, guest_img_s3, 's3-bucket', 'test/' || guest_img_s3, 'ap-northeast-1', guest_id, t, e1, 'image/webp', 512);

  set local role authenticated;
  -- event_guest can save note on e1, cannot on e2 or e_legacy
  perform pg_temp.set_actor(guest_id);
  res := public.upsert_personal_event_note(t, e1, 'Guest memo', jsonb_build_array(guest_img_s3), 0);
  assert (res #>> '{note,revision}')::integer = 1;
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''denied'', ''[]''::jsonb, 0)', t, e2),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''denied'', ''[]''::jsonb, 0)', t, e_legacy),
    '42501'
  );

  -- day_guest can save and delete note on e1, cannot on e2
  perform pg_temp.set_actor(day_id);
  res := public.upsert_personal_event_note(t, e1, 'Day guest note', '[]'::jsonb, 0);
  assert (res #>> '{note,revision}')::integer = 1;
  res := public.delete_personal_event_note(t, e1, 1);
  assert (res->>'deleted')::boolean = true;
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''denied'', ''[]''::jsonb, 0)', t, e2),
    '42501'
  );

  -- Unjoined formal member cannot save on selected e1, CAN save on legacy e_legacy
  perform pg_temp.set_actor(member_id);
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''denied'', ''[]''::jsonb, 0)', t, e1),
    '42501'
  );
  res := public.upsert_personal_event_note(t, e_legacy, 'Legacy memo', '[]'::jsonb, 0);
  assert (res #>> '{note,revision}')::integer = 1;

  -- Revoking guest_id immediately hides their e1 note and blocks image read signing
  reset role;
  update public.event_members set status = 'revoked'
    where (team_id, event_id, user_id) = (t, e1, guest_id);
  set local role authenticated;
  perform pg_temp.set_actor(guest_id);
  res := public.list_my_personal_event_notes(null);
  assert jsonb_array_length(res->'notes') = 0;
  read_res := public.media_authorize_reads(bucket, array[guest_img_s3]);
  assert read_res = empty_reads;
  perform pg_temp.expect_error(
    format('select public.upsert_personal_event_note(%L, %L, ''after revoke'', ''[]''::jsonb, 1)', t, e1),
    '42501'
  );

  -- 12. private.purge_team_event cleans up personal notes and marks all their images discarded
  reset role;
  purge_img_1 := format('%s/%s/%s/%s.webp', owner_id, t, e_purge, gen_random_uuid());
  purge_img_2 := format('%s/%s/%s/%s.png', runner_id, t, e_purge, gen_random_uuid());
  -- Register purge_img_1 with (team_id, event_id), purge_img_2 with NULL (team_id, event_id) to verify path fallback too
  perform public.media_register_ready_object(bucket, purge_img_1, 's3-bucket', 'test/' || purge_img_1, 'ap-northeast-1', owner_id, t, e_purge, 'image/webp', 512);
  perform public.media_register_ready_object(bucket, purge_img_2, 's3-bucket', 'test/' || purge_img_2, 'ap-northeast-1', runner_id, null, null, 'image/png', 512);

  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  perform public.upsert_personal_event_note(t, e_purge, 'Owner purge note', jsonb_build_array(purge_img_1), 0);
  perform pg_temp.set_actor(runner_id);
  perform public.upsert_personal_event_note(t, e_purge, 'Runner purge note', jsonb_build_array(purge_img_2), 0);

  reset role;
  perform private.purge_team_event(t, e_purge);

  select count(*) into cnt from private.personal_event_notes where (team_id, event_id) = (t, e_purge);
  assert cnt = 0;
  select status, discarded_at into strict img_status, img_discarded_at
    from private.media_objects where logical_bucket = bucket and logical_path = purge_img_1;
  assert img_status = 'discarded' and img_discarded_at is not null;
  select status, discarded_at into strict img_status, img_discarded_at
    from private.media_objects where logical_bucket = bucket and logical_path = purge_img_2;
  assert img_status = 'discarded' and img_discarded_at is not null;

  reset role;
end $verify$;

select 'v060_personal_event_notes_verified' as verification;
rollback;
