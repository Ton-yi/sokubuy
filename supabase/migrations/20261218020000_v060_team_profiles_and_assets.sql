begin;
set local lock_timeout = '5s';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('stallrun-team-assets', 'stallrun-team-assets', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set name = excluded.name,
      public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

do $$
declare
  v_constraint name;
begin
  for v_constraint in select conname from pg_constraint
    where conrelid = 'private.media_objects'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ~ '\mlogical_bucket\M'
  loop
    execute format('alter table private.media_objects drop constraint %I', v_constraint);
  end loop;
  alter table private.media_objects add constraint media_objects_logical_bucket_check
    check (logical_bucket in ('stallrun-account-avatars', 'stallrun-booth-notes', 'stallrun-demand-images',
      'stallrun-event-banners', 'stallrun-event-maps', 'stallrun-field-chat', 'stallrun-field-photos',
      'stallrun-field-task-comments', 'stallrun-map-drafts', 'stallrun-personal-note-images', 'stallrun-portal-notice-images', 'stallrun-team-assets'));
end;
$$;

create function private.team_asset_path(p_team_id uuid, p_kind text, p_path text)
returns boolean language sql immutable strict set search_path = '' as $$
  select p_path collate "C" ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/(icon|banner|gallery)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$'
    and split_part(p_path, '/', 1) = p_team_id::text and split_part(p_path, '/', 2) = p_kind
$$;

create function private.team_profile_gallery_valid(p_team_id uuid, p_gallery jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(p_gallery) is distinct from 'array' then false
    when jsonb_array_length(p_gallery) > 9 then false
    else (
      select count(distinct item->>'path') filter (where case when jsonb_typeof(item) = 'object' then
        item - 'path' - 'caption' = '{}'::jsonb
        and jsonb_typeof(item->'path') = 'string'
        and private.team_asset_path(p_team_id, 'gallery', item->>'path')
        and (not (item ? 'caption') or (jsonb_typeof(item->'caption') = 'string' and char_length(item->>'caption') <= 80))
      else false end) = jsonb_array_length(p_gallery)
      from jsonb_array_elements(p_gallery) item
    )
  end
$$;

create table private.team_profiles (
  team_id uuid primary key references public.teams(id) on delete cascade,
  short_code text not null default '' check (char_length(short_code) <= 6),
  summary text not null default '' check (char_length(summary) <= 120),
  palette text not null default 'pine' check (palette in ('pine','sky','terracotta','indigo')),
  banner_motif text not null default 'comiket' check (banner_motif in ('comiket','comitia','vocalo','music','shrine','grid')),
  icon_initial text not null default '' check (char_length(icon_initial) <= 2),
  icon_path text check (icon_path is null or private.team_asset_path(team_id, 'icon', icon_path)),
  banner_path text check (banner_path is null or private.team_asset_path(team_id, 'banner', banner_path)),
  banner_crop jsonb check (banner_crop is null or (banner_path is not null and private.dual_aspect_crop_valid(banner_crop))),
  bio_markdown text not null default '' check (char_length(bio_markdown) <= 4000),
  gallery jsonb not null default '[]'::jsonb check (private.team_profile_gallery_valid(team_id, gallery)),
  revision integer not null default 1 check (revision >= 1),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table private.team_profiles enable row level security;
revoke all on private.team_profiles from public, anon, authenticated, service_role;
create policy deny_clients on private.team_profiles for all to anon, authenticated using (false) with check (false);

create function private.team_profile_paths(p_icon text, p_banner text, p_gallery jsonb)
returns text[] language sql immutable set search_path = '' as $$
  select array_remove(array[p_icon, p_banner], null) ||
    array(select item->>'path' from jsonb_array_elements(p_gallery) item)
$$;

create function private.team_profile_actor()
returns uuid language sql stable set search_path = '' as $$
  select id from auth.users where id = (select auth.uid()) and not is_anonymous
    and (select auth.jwt())->'is_anonymous' = 'false'::jsonb
$$;

create function private.can_access_team_asset(p_path text, p_write boolean, p_owner text default null)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.team_profile_actor();
  v_team_id uuid;
begin
  if v_user is null or private.media_safe_path(p_path) is not true
    or split_part(p_path, '/', 1) collate "C" !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_team_id := split_part(p_path, '/', 1)::uuid;
  if not private.team_asset_path(v_team_id, split_part(p_path, '/', 2), p_path) then return false; end if;
  return exists (
    select from public.team_members m
    where (m.team_id, m.user_id) = (v_team_id, v_user) and m.status = 'active' and m.membership_kind = 'member'
      and case when p_write then m.role in ('owner','admin') and (p_owner is null or p_owner = v_user::text)
      else exists (
        select from private.team_profiles p where p.team_id = v_team_id
          and p_path = any(private.team_profile_paths(p.icon_path, p.banner_path, p.gallery))
      ) end
  );
end;
$$;

create policy team_asset_select on storage.objects for select to authenticated
  using (bucket_id = 'stallrun-team-assets' and private.can_access_team_asset(name, false, owner_id));
create policy team_asset_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'stallrun-team-assets' and owner_id = (select auth.uid())::text
    and private.can_access_team_asset(name, true, owner_id));
create policy team_asset_delete on storage.objects for delete to authenticated
  using (bucket_id = 'stallrun-team-assets' and owner_id = (select auth.uid())::text
    and private.can_access_team_asset(name, true, owner_id)
    and not private.can_access_team_asset(name, false, owner_id));

-- media_authorize_reads already resolves the owner for this bucket and dispatches here.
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
    when 'stallrun-event-banners' then private.can_access_event_banner(p_path, p_write)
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
    when 'stallrun-personal-note-images' then private.can_access_personal_event_note_image(p_path, p_write, p_owner)
    when 'stallrun-team-assets' then private.can_access_team_asset(p_path, p_write, p_owner)
    else false end
$$;

-- Same projection for the directory and detail, including teams without a profile row.
create function private.team_profile_summary(p_team_id uuid, p private.team_profiles)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'shortCode', coalesce(p.short_code,''), 'summary', coalesce(p.summary,''),
    'palette', coalesce(p.palette,'pine'), 'bannerMotif', coalesce(p.banner_motif,'comiket'),
    'iconInitial', coalesce(p.icon_initial,''), 'iconPath', p.icon_path,
    'bannerPath', p.banner_path, 'bannerCrop', p.banner_crop,
    'galleryCount', coalesce(jsonb_array_length(p.gallery),0), 'profileRevision', coalesce(p.revision,0),
    'memberCount', (select count(*) from public.team_members m where m.team_id = p_team_id
      and m.status = 'active' and m.membership_kind = 'member'),
    'totalEventCount', count(*),
    'activeEventCount', count(*) filter (where private.compute_effective_event_status(e.status,
      private.event_effective_start_at(e.team_id,e.id), private.event_effective_end_at(e.team_id,e.id)) = 'active')
  ) from public.events e where e.team_id = p_team_id
$$;

create function public.get_team_profile(p_team_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.team_profile_actor();
  v_result jsonb;
begin
  select (private.team_profile_summary(t.id, p) - 'galleryCount' - 'profileRevision') || jsonb_build_object(
    'teamId', t.id, 'teamName', t.name, 'teamRole', m.role, 'canEdit', m.role in ('owner','admin'),
    'bioMarkdown', coalesce(p.bio_markdown,''), 'gallery', coalesce(p.gallery,'[]'::jsonb),
    'revision', coalesce(p.revision,0), 'updatedAt', p.updated_at
  ) into v_result
  from public.teams t
  join public.team_members m on (m.team_id,m.user_id) = (t.id,v_actor)
  left join private.team_profiles p on p.team_id = t.id
  where t.id = p_team_id and m.status = 'active' and m.membership_kind = 'member';
  if not found then raise insufficient_privilege; end if;
  return v_result;
end;
$$;

-- Serialize first saves and cleanup on the parent even when no profile exists yet.
create function private.lock_team_profile(p_team_id uuid, p_actor uuid)
returns private.team_profiles language plpgsql set search_path = '' as $$
declare
  v_old private.team_profiles;
begin
  perform from public.teams where id = p_team_id for no key update;
  perform from public.team_members m where (m.team_id,m.user_id) = (p_team_id,p_actor)
    and m.status = 'active' and m.membership_kind = 'member' and m.role in ('owner','admin') for update;
  if not found then raise insufficient_privilege; end if;
  select * into v_old from private.team_profiles where team_id = p_team_id for update;
  return v_old;
end;
$$;

create function public.save_team_profile(
  p_team_id uuid, p_expected_revision integer, p_name text default null, p_short_code text default '',
  p_summary text default '', p_palette text default 'pine', p_banner_motif text default 'comiket',
  p_icon_initial text default '', p_icon_path text default null, p_banner_path text default null,
  p_banner_crop jsonb default null, p_bio_markdown text default '', p_gallery jsonb default '[]'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.team_profile_actor();
  v_old private.team_profiles := private.lock_team_profile(p_team_id, v_actor);
  v_revision integer := coalesce(v_old.revision, 0);
  v_name text := btrim(p_name);
  v_gallery jsonb;
  v_paths text[];
  v_discarded text[];
begin
  if p_expected_revision is distinct from v_revision then
    raise exception 'Team profile changed; reload before saving.' using errcode = 'PT409';
  end if;
  if (v_name is not null and (char_length(v_name) not between 1 and 120 or v_name ~ '[[:cntrl:]]'))
    or not private.team_profile_gallery_valid(p_team_id,p_gallery) then raise invalid_parameter_value; end if;
  select coalesce(jsonb_agg(jsonb_build_object('path',item->>'path','caption',coalesce(item->>'caption',''))
    order by pos),'[]'::jsonb) into v_gallery from jsonb_array_elements(p_gallery) with ordinality g(item,pos);
  v_paths := private.team_profile_paths(p_icon_path,p_banner_path,v_gallery);
  if exists (
    select from unnest(v_paths) path
    where not private.media_object_exists('stallrun-team-assets',path)
      or exists (select from private.media_objects m where m.logical_bucket = 'stallrun-team-assets'
        and m.logical_path = path and m.status = 'discarded')
  ) then raise invalid_parameter_value; end if;

  -- Keep length, enum, path and crop rules in the table constraints, including explicit NULLs.
  begin
    insert into private.team_profiles(team_id,short_code,summary,palette,banner_motif,icon_initial,
      icon_path,banner_path,banner_crop,bio_markdown,gallery,revision,updated_by)
    values (p_team_id,p_short_code,p_summary,p_palette,p_banner_motif,p_icon_initial,
      p_icon_path,p_banner_path,p_banner_crop,p_bio_markdown,v_gallery,v_revision+1,v_actor)
    on conflict (team_id) do update set
      short_code = excluded.short_code, summary = excluded.summary, palette = excluded.palette,
      banner_motif = excluded.banner_motif, icon_initial = excluded.icon_initial, icon_path = excluded.icon_path,
      banner_path = excluded.banner_path, banner_crop = excluded.banner_crop, bio_markdown = excluded.bio_markdown,
      gallery = excluded.gallery, revision = excluded.revision, updated_by = excluded.updated_by,
      updated_at = clock_timestamp();
  exception when check_violation or not_null_violation then
    raise invalid_parameter_value;
  end;
  if v_name is not null then
    update public.teams set name = v_name where id = p_team_id and name <> v_name;
  end if;
  v_discarded := array(
    select path from unnest(private.team_profile_paths(v_old.icon_path,v_old.banner_path,v_old.gallery)) path
      where not (path = any(v_paths))
  );
  update private.media_objects set status = 'discarded', discarded_at = coalesce(discarded_at,clock_timestamp())
    where logical_bucket = 'stallrun-team-assets' and logical_path = any(v_discarded) and status in ('pending','ready');
  return public.get_team_profile(p_team_id) || jsonb_build_object('discardedPaths',v_discarded);
end;
$$;

create function public.discard_unattached_team_assets(p_team_id uuid, p_paths text[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.team_profile_actor();
  v_profile private.team_profiles := private.lock_team_profile(p_team_id,v_actor);
  v_count integer;
begin
  perform private.media_check_paths(p_paths);
  update private.media_objects m set status = 'discarded', discarded_at = coalesce(m.discarded_at,clock_timestamp())
    where m.logical_bucket = 'stallrun-team-assets' and m.status in ('pending','ready')
      and m.owner_id = v_actor and m.logical_path = any(p_paths)
      and private.team_asset_path(p_team_id,split_part(m.logical_path,'/',2),m.logical_path)
      and not (m.logical_path = any(private.team_profile_paths(v_profile.icon_path,v_profile.banner_path,v_profile.gallery)));
  get diagnostics v_count = row_count;
  return jsonb_build_object('discardedCount',v_count);
end;
$$;

create or replace function private.list_my_access_spaces() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_teams jsonb;
  v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'name', t.name, 'role', m.role, 'membershipKind', m.membership_kind,
    'isMine', m.role in ('owner', 'admin'), 'canManage', m.role in ('owner', 'admin')
  ) || private.team_profile_summary(t.id, profile) order by t.name, t.id), '[]'::jsonb)
  into v_teams
  from public.teams t
  join public.team_members m on m.team_id = t.id and m.user_id = v_user
  left join private.team_profiles profile on profile.team_id = t.id
  where m.status = 'active' and m.membership_kind = 'member';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id, 'teamId', e.team_id, 'priorityMode', e.priority_mode,
    'mapBoothHyphenated', e.map_booth_hyphenated,
    'assignmentEnabled', e.assignment_enabled, 'aiBoothNoteEnabled', e.ai_booth_note_enabled,
    'dualDeferralEnabled', e.dual_deferral_enabled, 'requireTaskProducts', e.require_task_products,
    'name', e.name, 'teamName', t.name,
    'bannerPath', e.banner_path,
    'bannerCrop', e.banner_crop,
    'officialUrl', e.official_url,
    'joinedAt', coalesce(em_self.joined_at, greatest(m.joined_at, e.created_at)),
    'days', coalesce((
      select jsonb_agg(d.day order by d.day)
      from public.event_days d
      where (d.team_id, d.event_id) = (e.team_id, e.id)
        and (
          access_flags.has_full
          or m.membership_kind = 'member'
          or exists (
            select 1 from private.event_day_members dm
            where (dm.team_id, dm.event_id, dm.user_id, dm.day) = (e.team_id, e.id, v_user, d.day)
              and dm.active
          )
        )
    ), '[]'::jsonb),
    'venueNames', coalesce((
      select jsonb_agg(v.name order by v.name, v.id)
      from public.venues v
      where v.team_id = e.team_id and v.archived_at is null
        and v.id in (
          select a.venue_id from private.activity_map_venues a
            where (a.team_id, a.event_id) = (e.team_id, e.id)
              and (access_flags.has_full or m.membership_kind = 'member')
          union
          select h.venue_id from public.halls h
            where h.team_id = e.team_id and h.archived_at is null
              and (
                exists (
                  select 1 from private.event_map_halls c
                  where (c.team_id, c.event_id, c.hall_id) = (e.team_id, e.id, h.id)
                    and (
                      access_flags.has_full
                      or m.membership_kind = 'member'
                      or exists (
                        select 1 from private.event_day_members dm
                        where (dm.team_id, dm.event_id, dm.user_id, dm.day) = (e.team_id, e.id, v_user, c.event_day)
                          and dm.active
                      )
                    )
                )
                or exists (
                  select 1 from public.event_maps emap
                  where (emap.team_id, emap.event_id, emap.hall_id) = (e.team_id, e.id, h.id)
                    and (
                      access_flags.has_full
                      or m.membership_kind = 'member'
                      or exists (
                        select 1 from private.event_day_members dm
                        where (dm.team_id, dm.event_id, dm.user_id, dm.day) = (e.team_id, e.id, v_user, emap.event_day)
                          and dm.active
                      )
                    )
                )
              )
        )
    ), '[]'::jsonb),
    'hallCount', (
      select count(*)::integer
      from public.halls h
      where h.team_id = e.team_id and h.archived_at is null
        and (
          exists (
            select 1 from private.event_map_halls c
            where (c.team_id, c.event_id, c.hall_id) = (e.team_id, e.id, h.id)
              and (
                access_flags.has_full
                or m.membership_kind = 'member'
                or exists (
                  select 1 from private.event_day_members dm
                  where (dm.team_id, dm.event_id, dm.user_id, dm.day) = (e.team_id, e.id, v_user, c.event_day)
                    and dm.active
                )
              )
          )
          or exists (
            select 1 from public.event_maps emap
            where (emap.team_id, emap.event_id, emap.hall_id) = (e.team_id, e.id, h.id)
              and (
                access_flags.has_full
                or m.membership_kind = 'member'
                or exists (
                  select 1 from private.event_day_members dm
                  where (dm.team_id, dm.event_id, dm.user_id, dm.day) = (e.team_id, e.id, v_user, emap.event_day)
                    and dm.active
                )
              )
          )
        )
    ),
    'taskCount', case
      when access_flags.has_full then (
        select count(*)::integer from public.booth_tasks bt
        where (bt.team_id, bt.event_id) = (e.team_id, e.id) and bt.archived_at is null
      )
      else (
        select count(*)::integer from public.booth_tasks bt
        where (bt.team_id, bt.event_id) = (e.team_id, e.id) and bt.archived_at is null
          and exists (
            select 1 from private.event_day_members dm
            where (dm.team_id, dm.event_id, dm.user_id) = (e.team_id, e.id, v_user)
              and dm.active
              and dm.day = coalesce(bt.field_location_day, private.event_booth_day(bt.team_id, bt.event_id, bt.event_booth_id))
          )
      )
    end,
    'teamRole', m.role,
    'role', case when participant.role = 'owner' then 'lead' else coalesce(participant.role, 'runner') end,
    'status', private.compute_effective_event_status(e.status, bounds.starts_at, bounds.ends_at),
    'storedStatus', e.status,
    'startsAt', e.starts_at,
    'effectiveStartsAt', bounds.starts_at,
    'effectiveEndsAt', bounds.ends_at,
    'isMine', private.can_manage_event(e.team_id, e.id),
    'canManage', private.can_manage_event(e.team_id, e.id),
    'isGuest', m.membership_kind = 'event_guest',
    'membershipKind', m.membership_kind,
    'privacy', e.outsider_privacy,
    'canViewMemberProfiles', private.can_view_event_member_profiles(e.team_id, e.id)
  ) || case when participant.role = 'owner' or participant.team_role = 'owner'
    then jsonb_build_object('activityRole', 'owner') else '{}'::jsonb end
    order by coalesce(bounds.starts_at, e.starts_at) nulls last, e.name, e.id), '[]'::jsonb)
  into v_events
  from public.team_members m
  join public.events e on e.team_id = m.team_id
  join public.teams t on t.id = e.team_id
  left join public.event_members em_self
    on (em_self.team_id, em_self.event_id, em_self.user_id) = (e.team_id, e.id, v_user)
    and em_self.status = 'active'
  left join lateral (
    select private.event_effective_start_at(e.team_id, e.id) as starts_at,
           private.event_effective_end_at(e.team_id, e.id) as ends_at
  ) bounds on true
  left join lateral (
    select p.role, p.team_role from private.event_participants(e.team_id, e.id) p
    where p.user_id = v_user
  ) participant on true
  cross join lateral (
    select (participant.role is not null) as has_full
  ) access_flags
  where m.user_id = v_user and m.status = 'active' and
    (access_flags.has_full or private.has_day_event_access(e.team_id, e.id, v_user));

  return jsonb_build_object('teams', v_teams, 'events', v_events);
end;
$$;

revoke all on function
  private.team_asset_path(uuid, text, text),
  private.team_profile_gallery_valid(uuid, jsonb),
  private.team_profile_paths(text, text, jsonb),
  private.team_profile_actor(),
  private.team_profile_summary(uuid, private.team_profiles),
  private.lock_team_profile(uuid, uuid),
  private.media_allowed(text, text, boolean, text),
  private.can_access_team_asset(text, boolean, text),
  private.list_my_access_spaces(),
  public.get_team_profile(uuid),
  public.save_team_profile(uuid, integer, text, text, text, text, text, text, text, text, jsonb, text, jsonb),
  public.discard_unattached_team_assets(uuid, text[])
from public, anon, authenticated, service_role;

-- Storage policies and the existing security-invoker public directory wrapper require these private entry points.
grant execute on function
  private.can_access_team_asset(text, boolean, text),
  private.list_my_access_spaces(),
  public.get_team_profile(uuid),
  public.save_team_profile(uuid, integer, text, text, text, text, text, text, text, text, jsonb, text, jsonb),
  public.discard_unattached_team_assets(uuid, text[])
to authenticated;

notify pgrst, 'reload schema';
commit;
