-- Personal account profiles (bio text, bio images, avatar original source & 1:1 crop state),
-- internal member profile card RPCs, and expanded media ACLs for stallrun-account-avatars.
begin;

-- Strict path validators under logical bucket `stallrun-account-avatars`.
create function private.account_avatar_cropped_path(p_user uuid, p_path text) returns boolean
language sql immutable strict set search_path = '' as $$
  select split_part(p_path, '/', 1) = p_user::text
    and p_path ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$';
$$;

create function private.account_avatar_source_path(p_user uuid, p_path text) returns boolean
language sql immutable strict set search_path = '' as $$
  select split_part(p_path, '/', 1) = p_user::text
    and p_path ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/source/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$';
$$;

create function private.account_bio_image_path(p_user uuid, p_path text) returns boolean
language sql immutable strict set search_path = '' as $$
  select split_part(p_path, '/', 1) = p_user::text
    and p_path ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/bio/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$';
$$;

create function private.account_avatar_bucket_write_path(p_user uuid, p_path text) returns boolean
language sql immutable strict set search_path = '' as $$
  select private.account_avatar_cropped_path(p_user, p_path)
    or private.account_avatar_source_path(p_user, p_path)
    or private.account_bio_image_path(p_user, p_path);
$$;

create function private.account_bio_images_valid(p_user uuid, p_images jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select p_user is not null
    and p_images is not null
    and jsonb_typeof(p_images) = 'array'
    and jsonb_array_length(p_images) <= 6
    and not exists (
      select 1
      from jsonb_array_elements(p_images) as elem
      where jsonb_typeof(elem) <> 'string'
        or not private.account_bio_image_path(p_user, elem #>> '{}')
    )
    and (
      select count(distinct elem #>> '{}')
      from jsonb_array_elements(p_images) as elem
    ) = jsonb_array_length(p_images);
$$;

create function private.account_avatar_crop_valid(p_crop jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  v_x double precision;
  v_y double precision;
  v_size double precision;
  v_w double precision;
  v_h double precision;
begin
  if p_crop is null then
    return true;
  end if;
  if jsonb_typeof(p_crop) <> 'object' then
    return false;
  end if;
  if exists (
    select 1 from jsonb_object_keys(p_crop) as k
    where k not in ('x', 'y', 'size', 'imageWidth', 'imageHeight')
  ) then
    return false;
  end if;
  if jsonb_typeof(p_crop -> 'x') <> 'number'
    or jsonb_typeof(p_crop -> 'y') <> 'number'
    or jsonb_typeof(p_crop -> 'size') <> 'number' then
    return false;
  end if;
  v_x := (p_crop ->> 'x')::double precision;
  v_y := (p_crop ->> 'y')::double precision;
  v_size := (p_crop ->> 'size')::double precision;
  if v_x < 0 or v_y < 0 or v_size <= 0 or v_size > 100000 or v_x > 100000 or v_y > 100000 then
    return false;
  end if;
  if (p_crop ? 'imageWidth') <> (p_crop ? 'imageHeight') then
    return false;
  end if;
  if p_crop ? 'imageWidth' then
    if jsonb_typeof(p_crop -> 'imageWidth') <> 'number'
      or jsonb_typeof(p_crop -> 'imageHeight') <> 'number' then
      return false;
    end if;
    v_w := (p_crop ->> 'imageWidth')::double precision;
    v_h := (p_crop ->> 'imageHeight')::double precision;
    if v_w <= 0 or v_h <= 0 or v_w > 100000 or v_h > 100000 then
      return false;
    end if;
    if v_x + v_size > v_w + 0.01 or v_y + v_size > v_h + 0.01 then
      return false;
    end if;
  end if;
  return true;
exception when others then
  return false;
end;
$$;

-- Dedicated account profile table (keeps auth.users.user_metadata & JWTs lean).
create table private.account_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  bio text not null default '' check (char_length(bio) <= 2000),
  bio_images jsonb not null default '[]'::jsonb check (private.account_bio_images_valid(user_id, bio_images)),
  avatar_source_path text check (avatar_source_path is null or private.account_avatar_source_path(user_id, avatar_source_path)),
  avatar_crop_state jsonb check (private.account_avatar_crop_valid(avatar_crop_state)),
  updated_at timestamptz not null default now(),
  check (avatar_crop_state is null or avatar_source_path is not null)
);

alter table private.account_profiles enable row level security;
revoke all on table private.account_profiles from public, anon, authenticated, service_role;
create policy deny_clients on private.account_profiles for all to anon, authenticated using (false) with check (false);

-- Avatar helpers honoring explicit avatar_cleared marker.
create function private.current_account_avatar_path(p_user uuid) returns text
language sql stable security invoker set search_path = '' as $$
  select u.raw_user_meta_data ->> 'avatar_storage_path'
  from auth.users u
  where u.id = p_user
    and not u.is_anonymous
    and u.raw_user_meta_data -> 'avatar_cleared' is distinct from 'true'::jsonb
    and private.account_avatar_cropped_path(u.id, u.raw_user_meta_data ->> 'avatar_storage_path');
$$;

create function private.current_account_fallback_avatar_url(p_user uuid) returns text
language sql stable security invoker set search_path = '' as $$
  select candidate.url
  from auth.users u
  cross join lateral (
    select coalesce(
      nullif(btrim(u.raw_user_meta_data ->> 'avatar_url'), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'picture'), '')
    ) as url
  ) candidate
  where u.id = p_user
    and not u.is_anonymous
    and u.raw_user_meta_data -> 'avatar_cleared' is distinct from 'true'::jsonb
    and private.current_account_avatar_path(u.id) is null
    and candidate.url is not null
    and char_length(candidate.url) between 9 and 1000
    and candidate.url ~ '^https://[^[:space:][:cntrl:]]+$';
$$;

-- Keep field chat avatar path aligned with avatar_cleared.
create or replace function private.current_field_chat_avatar_path(p_author uuid) returns text
language sql stable security invoker set search_path = '' as $$
  select private.current_account_avatar_path(p_author);
$$;

-- Internal profile visibility: strictly self, same active formal team, or same active event / day / main chat.
create function private.can_read_account_profile(p_target uuid, p_reader uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_target is null or p_reader is null then
    return false;
  end if;
  if not exists (select 1 from auth.users u where u.id = p_reader and not u.is_anonymous) then
    return false;
  end if;
  if not exists (select 1 from auth.users u where u.id = p_target and not u.is_anonymous) then
    return false;
  end if;
  if p_target = p_reader then
    return true;
  end if;

  -- Same active formal team.
  if exists (
    select 1
    from public.team_members tm_r
    join public.team_members tm_t on tm_t.team_id = tm_r.team_id
    where tm_r.user_id = p_reader and tm_r.status = 'active' and tm_r.membership_kind = 'member'
      and tm_t.user_id = p_target and tm_t.status = 'active' and tm_t.membership_kind = 'member'
  ) then
    return true;
  end if;

  -- Same active event (full-event participants, full + day participant, same day, or shared main chat grant).
  return exists (
    select 1
    from public.team_members tm_r
    join public.team_members tm_t on tm_t.team_id = tm_r.team_id
    join public.events e on e.team_id = tm_r.team_id
    where tm_r.user_id = p_reader and tm_r.status = 'active'
      and tm_t.user_id = p_target and tm_t.status = 'active'
      and (
        (
          exists (select 1 from private.event_participants(e.team_id, e.id) pr where pr.user_id = p_reader)
          and (
            exists (select 1 from private.event_participants(e.team_id, e.id) pt where pt.user_id = p_target)
            or private.has_day_event_access(e.team_id, e.id, p_target)
          )
        )
        or (
          private.has_day_event_access(e.team_id, e.id, p_reader)
          and exists (select 1 from private.event_participants(e.team_id, e.id) pt where pt.user_id = p_target)
        )
        or exists (
          select 1
          from private.event_day_members dr
          join private.event_day_members dt
            on (dt.team_id, dt.event_id, dt.day) = (dr.team_id, dr.event_id, dr.day)
          where (dr.team_id, dr.event_id, dr.user_id) = (e.team_id, e.id, p_reader)
            and dr.active
            and dt.user_id = p_target
            and dt.active
        )
        or (
          private.has_day_event_access(e.team_id, e.id, p_reader)
          and private.has_day_event_access(e.team_id, e.id, p_target)
          and exists (
            select 1 from private.field_chat_main_grants gr
            where (gr.team_id, gr.event_id, gr.user_id) = (e.team_id, e.id, p_reader)
          )
          and exists (
            select 1 from private.field_chat_main_grants gt
            where (gt.team_id, gt.event_id, gt.user_id) = (e.team_id, e.id, p_target)
          )
        )
      )
  );
end;
$$;

-- Media read check for stallrun-account-avatars (current avatar & active bio images only; source/ stays owner-only).
create function private.can_read_account_profile_media(p_path text, p_owner text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_reader uuid := (select auth.uid());
  v_owner uuid;
begin
  if v_reader is null
    or (select auth.jwt()) -> 'is_anonymous' is distinct from 'false'::jsonb
    or p_path is null
    or p_owner is null
    or p_owner !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or split_part(p_path, '/', 1) <> p_owner then
    return false;
  end if;

  v_owner := p_owner::uuid;
  if v_reader = v_owner then
    return true;
  end if;

  if not private.can_read_account_profile(v_owner, v_reader) then
    return false;
  end if;

  if p_path = private.current_account_avatar_path(v_owner) then
    return true;
  end if;

  if private.account_bio_image_path(v_owner, p_path) then
    return exists (
      select 1
      from private.account_profiles ap
      where ap.user_id = v_owner
        and ap.bio_images ? p_path
    );
  end if;

  return false;
end;
$$;

-- Update S3/gateway media_allowed to accept <uid>/source/ and <uid>/bio/ writes and teammate profile media reads.
create or replace function private.media_allowed(p_bucket text, p_path text, p_write boolean, p_owner text)
returns boolean language sql stable set search_path = '' as $$
  select auth.uid() is not null and private.media_safe_path(p_path) and case p_bucket
    when 'stallrun-account-avatars' then
      ((auth.jwt() ->> 'is_anonymous') = 'false' and split_part(p_path, '/', 1) = auth.uid()::text and
        case when p_write then private.account_avatar_bucket_write_path(auth.uid(), p_path)
          else p_owner = auth.uid()::text end)
      or (not p_write and (private.can_read_field_chat_avatar(p_path, p_owner) or private.can_read_account_profile_media(p_path, p_owner)))
    when 'stallrun-booth-notes' then case when p_write then private.field_photo_allowed(p_path, true) else private.can_read_booth_purchase_image(p_path) end
    when 'stallrun-demand-images' then private.field_demand_image_allowed(p_path, p_write) or
      case when p_write then private.can_upload_temporary_product_image(p_path) else private.can_read_order_note_image(p_path) end
    when 'stallrun-event-maps' then ((p_write or p_owner = auth.uid()::text) and private.can_access_event_map_image(p_path, true, true))
      or (not p_write and p_path ~ '^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/){2}[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        and exists(select from public.event_maps m where m.team_id::text = split_part(p_path, '/', 1)
        and m.event_id::text = split_part(p_path, '/', 2) and m.template_snapshot #>> '{background,path}' = p_path
        and (private.can_read_event(m.team_id, m.event_id) or private.my_event_day_operation(m.team_id, m.event_id, m.event_day))))
    when 'stallrun-field-chat' then private.can_access_field_chat_image(p_path, p_write)
    when 'stallrun-field-photos' then private.field_photo_allowed(p_path, p_write)
    when 'stallrun-field-task-comments' then private.can_access_field_task_comment_image(p_path, p_write)
    when 'stallrun-map-drafts' then case when p_write then private.can_upload_map_draft_image(p_path) else
      private.can_access_map_draft_image(p_path) or exists(select from public.event_maps m
        where m.template_snapshot #>> '{background,bucket}' = p_bucket and m.template_snapshot #>> '{background,path}' = p_path
          and (private.can_read_event(m.team_id, m.event_id) or private.my_event_day_operation(m.team_id, m.event_id, m.event_day))) end
    when 'stallrun-portal-notice-images' then private.can_manage_portal_notice_image(p_path, p_write)
    else false end
$$;

-- Update legacy Supabase Storage policies for stallrun-account-avatars.
drop policy if exists account_avatar_insert on storage.objects;
create policy account_avatar_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'stallrun-account-avatars'
    and owner_id = (select auth.uid())::text
    and (select auth.jwt()) ->> 'is_anonymous' = 'false'
    and split_part(name, '/', 1) = (select auth.uid())::text
    and private.account_avatar_bucket_write_path((select auth.uid()), name)
  );

drop policy if exists account_profile_media_select on storage.objects;
create policy account_profile_media_select on storage.objects for select to authenticated
  using (
    bucket_id = 'stallrun-account-avatars'
    and private.can_read_account_profile_media(name, owner_id)
  );

-- Update field chat author avatars RPC so Google fallback URLs also show for teammates when no stored avatar exists yet.
create or replace function private.list_field_chat_author_avatars(p_team_id uuid, p_event_id uuid, p_room_id uuid, p_author_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_reader uuid := private.member_actor();
begin
  if p_author_ids is null or cardinality(p_author_ids) > 100 then
    raise exception 'Too many chat authors.' using errcode = '22023';
  end if;
  if not private.can_access_field_chat_room(p_team_id, p_event_id, p_room_id, v_reader) then
    raise exception 'The activity chat is unavailable.' using errcode = '42501';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object('authorId', a.id, 'path', a.verified_path)
      || case when a.verified_path is null and a.fallback_url is not null
        then jsonb_build_object('fallbackUrl', a.fallback_url) else '{}'::jsonb end
    )
    from (
      select
        author.id,
        case
          when raw_path is not null and private.media_object_exists('stallrun-account-avatars', raw_path, author.id, false)
            then raw_path
          else null
        end as verified_path,
        private.current_account_fallback_avatar_url(author.id) as fallback_url
      from (select distinct id from unnest(p_author_ids) as authors(id) where id is not null) author
      cross join lateral (select private.current_field_chat_avatar_path(author.id) as raw_path) p
      where private.can_access_field_chat_room(p_team_id, p_event_id, p_room_id, author.id)
        and exists (
          select 1 from public.field_chat_messages m
          where m.author_id is not null
            and (m.author_id, m.team_id, m.event_id, m.room_id) = (author.id, p_team_id, p_event_id, p_room_id)
        )
    ) a
    where a.verified_path is not null or a.fallback_url is not null
  ), '[]'::jsonb);
end;
$$;

-- Owner profile read RPC.
create function private.get_my_account_profile() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_row private.account_profiles%rowtype;
begin
  select * into v_row from private.account_profiles where user_id = v_user;
  if not found then
    return jsonb_build_object(
      'userId', v_user,
      'bio', '',
      'bioImages', '[]'::jsonb,
      'avatarSourcePath', null,
      'avatarCropState', null,
      'updatedAt', null
    );
  end if;
  return jsonb_build_object(
    'userId', v_user,
    'bio', v_row.bio,
    'bioImages', v_row.bio_images,
    'avatarSourcePath', v_row.avatar_source_path,
    'avatarCropState', v_row.avatar_crop_state,
    'updatedAt', v_row.updated_at
  );
end;
$$;

-- Owner profile save RPC.
create function private.save_my_account_profile(
  p_bio text,
  p_bio_images jsonb default '[]'::jsonb,
  p_avatar_source_path text default null,
  p_avatar_crop_state jsonb default null,
  p_update_avatar_source boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_bio text := btrim(replace(coalesce(p_bio, ''), E'\r\n', E'\n'));
  v_images jsonb := case when p_bio_images is null or p_bio_images = 'null'::jsonb then '[]'::jsonb else p_bio_images end;
  v_existing private.account_profiles%rowtype;
  v_source text;
  v_crop jsonb;
  v_img text;
  v_saved private.account_profiles%rowtype;
begin
  if char_length(v_bio) > 2000 then
    raise exception '个人简介不能超过 2000 字。' using errcode = '22023';
  end if;
  if not private.account_bio_images_valid(v_user, v_images) then
    raise exception '简介图片数量或路径无效。' using errcode = '22023';
  end if;
  for v_img in select value from jsonb_array_elements_text(v_images) loop
    if not private.media_object_exists('stallrun-account-avatars', v_img, v_user, false) then
      raise exception '简介图片尚未上传完成，请重试。' using errcode = '22023';
    end if;
  end loop;

  select * into v_existing from private.account_profiles where user_id = v_user for update;

  if coalesce(p_update_avatar_source, false) then
    v_source := nullif(btrim(coalesce(p_avatar_source_path, '')), '');
    v_crop := case when p_avatar_crop_state is null or p_avatar_crop_state = 'null'::jsonb then null else p_avatar_crop_state end;
    if v_source is not null then
      if not private.account_avatar_source_path(v_user, v_source) then
        raise exception '头像原图路径无效。' using errcode = '22023';
      end if;
      if not private.media_object_exists('stallrun-account-avatars', v_source, v_user, false) then
        raise exception '头像原图尚未上传完成，请重试。' using errcode = '22023';
      end if;
    end if;
    if v_crop is not null and v_source is null then
      raise exception '缺少头像原图，无法保存裁切选区。' using errcode = '22023';
    end if;
    if not private.account_avatar_crop_valid(v_crop) then
      raise exception '头像裁切选区参数无效。' using errcode = '22023';
    end if;
  else
    v_source := v_existing.avatar_source_path;
    v_crop := v_existing.avatar_crop_state;
  end if;

  insert into private.account_profiles (user_id, bio, bio_images, avatar_source_path, avatar_crop_state, updated_at)
  values (v_user, v_bio, v_images, v_source, v_crop, now())
  on conflict (user_id) do update set
    bio = excluded.bio,
    bio_images = excluded.bio_images,
    avatar_source_path = excluded.avatar_source_path,
    avatar_crop_state = excluded.avatar_crop_state,
    updated_at = excluded.updated_at
  returning * into v_saved;

  return jsonb_build_object(
    'userId', v_saved.user_id,
    'bio', v_saved.bio,
    'bioImages', v_saved.bio_images,
    'avatarSourcePath', v_saved.avatar_source_path,
    'avatarCropState', v_saved.avatar_crop_state,
    'updatedAt', v_saved.updated_at
  );
end;
$$;

-- Lightweight member profile card RPC (strictly self or shared internal team/event members).
create function private.get_member_profile_card(
  p_target_user_id uuid,
  p_team_id uuid default null,
  p_event_id uuid default null
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_reader uuid := private.member_actor();
  v_display_name text;
  v_avatar_path text;
  v_fallback_url text;
  v_bio text := '';
  v_bio_images jsonb := '[]'::jsonb;
begin
  if p_target_user_id is null then
    raise exception '成员标识无效。' using errcode = '22023';
  end if;
  if not private.can_read_account_profile(p_target_user_id, v_reader) then
    raise exception '无法查看该成员名片。' using errcode = '42501';
  end if;

  -- Prefer contextual team display name only when both reader and target share that team or an event in it.
  if p_team_id is not null and (
    p_target_user_id = v_reader
    or exists (
      select 1
      from public.team_members tm_r
      join public.team_members tm_t on tm_t.team_id = tm_r.team_id
      where tm_r.team_id = p_team_id
        and tm_r.user_id = v_reader and tm_r.status = 'active'
        and tm_t.user_id = p_target_user_id and tm_t.status = 'active'
        and (
          (tm_r.membership_kind = 'member' and tm_t.membership_kind = 'member')
          or (
            p_event_id is not null
            and (
              (
                exists (select 1 from private.event_participants(p_team_id, p_event_id) pr where pr.user_id = v_reader)
                and (
                  exists (select 1 from private.event_participants(p_team_id, p_event_id) pt where pt.user_id = p_target_user_id)
                  or private.has_day_event_access(p_team_id, p_event_id, p_target_user_id)
                )
              )
              or (
                private.has_day_event_access(p_team_id, p_event_id, v_reader)
                and exists (select 1 from private.event_participants(p_team_id, p_event_id) pt where pt.user_id = p_target_user_id)
              )
              or exists (
                select 1
                from private.event_day_members dr
                join private.event_day_members dt
                  on (dt.team_id, dt.event_id, dt.day) = (dr.team_id, dr.event_id, dr.day)
                where (dr.team_id, dr.event_id, dr.user_id) = (p_team_id, p_event_id, v_reader)
                  and dr.active and dt.user_id = p_target_user_id and dt.active
              )
              or (
                private.has_day_event_access(p_team_id, p_event_id, v_reader)
                and private.has_day_event_access(p_team_id, p_event_id, p_target_user_id)
                and exists (
                  select 1 from private.field_chat_main_grants gr
                  where (gr.team_id, gr.event_id, gr.user_id) = (p_team_id, p_event_id, v_reader)
                )
                and exists (
                  select 1 from private.field_chat_main_grants gt
                  where (gt.team_id, gt.event_id, gt.user_id) = (p_team_id, p_event_id, p_target_user_id)
                )
              )
            )
          )
        )
    )
  ) then
    select nullif(btrim(tm.display_name), '')
    into v_display_name
    from public.team_members tm
    where tm.team_id = p_team_id and tm.user_id = p_target_user_id and tm.status = 'active';
  end if;

  if v_display_name is null then
    select coalesce(
      nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'name'), '')
    )
    into v_display_name
    from auth.users u
    where u.id = p_target_user_id and not u.is_anonymous;
  end if;

  if v_display_name is null then
    select nullif(btrim(tm_t.display_name), '')
    into v_display_name
    from public.team_members tm_r
    join public.team_members tm_t on tm_t.team_id = tm_r.team_id
    where tm_r.user_id = v_reader and tm_r.status = 'active'
      and tm_t.user_id = p_target_user_id and tm_t.status = 'active'
    order by tm_t.joined_at desc
    limit 1;
  end if;

  v_avatar_path := private.current_account_avatar_path(p_target_user_id);
  if v_avatar_path is not null
    and not private.media_object_exists('stallrun-account-avatars', v_avatar_path, p_target_user_id, false) then
    v_avatar_path := null;
  end if;
  if v_avatar_path is null then
    v_fallback_url := private.current_account_fallback_avatar_url(p_target_user_id);
  end if;

  select ap.bio, ap.bio_images
  into v_bio, v_bio_images
  from private.account_profiles ap
  where ap.user_id = p_target_user_id;

  return jsonb_build_object(
    'userId', p_target_user_id,
    'displayName', coalesce(v_display_name, '成员'),
    'avatarPath', v_avatar_path,
    'fallbackAvatarUrl', v_fallback_url,
    'bio', coalesce(v_bio, ''),
    'bioImages', coalesce(v_bio_images, '[]'::jsonb)
  );
end;
$$;

-- Batch avatar lookup for TeamMembers & EventMembers rosters.
create function private.list_member_avatars(p_user_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_reader uuid := private.member_actor();
begin
  if p_user_ids is null or cardinality(p_user_ids) > 100 then
    raise exception '成员数量超出限制。' using errcode = '22023';
  end if;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'userId', a.id,
        'path', a.verified_path,
        'fallbackUrl', case when a.verified_path is null then a.fallback_url else null end
      )
    )
    from (
      select
        u.id,
        case
          when raw_path is not null and private.media_object_exists('stallrun-account-avatars', raw_path, u.id, false)
            then raw_path
          else null
        end as verified_path,
        private.current_account_fallback_avatar_url(u.id) as fallback_url
      from (select distinct id from unnest(p_user_ids) as ids(id) where id is not null) u
      cross join lateral (select private.current_account_avatar_path(u.id) as raw_path) p
      where private.can_read_account_profile(u.id, v_reader)
    ) a
    where a.verified_path is not null or a.fallback_url is not null
  ), '[]'::jsonb);
end;
$$;

-- Public RPC wrappers (security invoker, authenticated only).
create function public.get_my_account_profile() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select private.get_my_account_profile();
$$;

create function public.save_my_account_profile(
  p_bio text,
  p_bio_images jsonb default '[]'::jsonb,
  p_avatar_source_path text default null,
  p_avatar_crop_state jsonb default null,
  p_update_avatar_source boolean default false
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.save_my_account_profile(
    p_bio, p_bio_images, p_avatar_source_path, p_avatar_crop_state, p_update_avatar_source
  );
$$;

create function public.get_member_profile_card(
  p_target_user_id uuid,
  p_team_id uuid default null,
  p_event_id uuid default null
) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select private.get_member_profile_card(p_target_user_id, p_team_id, p_event_id);
$$;

create function public.list_member_avatars(p_user_ids uuid[]) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select private.list_member_avatars(p_user_ids);
$$;

-- Strict least-privilege grants (anon has zero access).
revoke all on function
  private.account_avatar_cropped_path(uuid, text),
  private.account_avatar_source_path(uuid, text),
  private.account_bio_image_path(uuid, text),
  private.account_avatar_bucket_write_path(uuid, text),
  private.account_bio_images_valid(uuid, jsonb),
  private.account_avatar_crop_valid(jsonb),
  private.current_account_avatar_path(uuid),
  private.current_account_fallback_avatar_url(uuid),
  private.current_field_chat_avatar_path(uuid),
  private.can_read_account_profile(uuid, uuid),
  private.can_read_account_profile_media(text, text),
  private.media_allowed(text, text, boolean, text),
  private.list_field_chat_author_avatars(uuid, uuid, uuid, uuid[]),
  private.get_my_account_profile(),
  private.save_my_account_profile(text, jsonb, text, jsonb, boolean),
  private.get_member_profile_card(uuid, uuid, uuid),
  private.list_member_avatars(uuid[]),
  public.get_my_account_profile(),
  public.save_my_account_profile(text, jsonb, text, jsonb, boolean),
  public.get_member_profile_card(uuid, uuid, uuid),
  public.list_member_avatars(uuid[])
  from public, anon, authenticated, service_role;

grant execute on function
  private.account_avatar_cropped_path(uuid, text),
  private.account_avatar_source_path(uuid, text),
  private.account_bio_image_path(uuid, text),
  private.account_avatar_bucket_write_path(uuid, text),
  private.can_read_account_profile_media(text, text),
  private.list_field_chat_author_avatars(uuid, uuid, uuid, uuid[]),
  private.get_my_account_profile(),
  private.save_my_account_profile(text, jsonb, text, jsonb, boolean),
  private.get_member_profile_card(uuid, uuid, uuid),
  private.list_member_avatars(uuid[]),
  public.get_my_account_profile(),
  public.save_my_account_profile(text, jsonb, text, jsonb, boolean),
  public.get_member_profile_card(uuid, uuid, uuid),
  public.list_member_avatars(uuid[])
  to authenticated;

notify pgrst, 'reload schema';
commit;
