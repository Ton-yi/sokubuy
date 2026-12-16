-- v0.6.0 Stage 1:
--   - Add validated official_url and dual-aspect banner_crop (16:9 + 9:16) to public.events.
--   - Add public.set_event_official_url and public.set_event_banner_with_crop while keeping
--     legacy 3-arg public.set_event_banner and 5-arg public.update_event_management signatures intact.
--   - Extend private.list_team_activity_directory and private.list_my_access_spaces with
--     officialUrl, bannerCrop, taskCount, and personal directory summary fields (joinedAt, days, venueNames, hallCount).
begin;
set local lock_timeout = '5s';

create or replace function private.event_official_url_valid(p_url text)
returns boolean language plpgsql immutable strict set search_path = '' as $$
declare
  v_authority text;
  v_host text;
  v_port_text text;
  v_port integer;
  v_colon_pos integer;
begin
  if char_length(p_url) < 10 or char_length(p_url) > 1000 then
    return false;
  end if;
  if p_url !~* '^https?://[^[:space:][:cntrl:]/\\?#]+(?:[/?#][^[:space:][:cntrl:]\\]*)?$' then
    return false;
  end if;
  if strpos(p_url, chr(92)) > 0 then
    return false;
  end if;
  v_authority := regexp_replace(regexp_replace(p_url, '^https?://', '', 'i'), '[/?#].*$', '');
  if v_authority = '' or strpos(v_authority, '@') > 0 then
    return false;
  end if;
  v_colon_pos := strpos(v_authority, ':');
  if v_colon_pos > 0 then
    v_host := left(v_authority, v_colon_pos - 1);
    v_port_text := substr(v_authority, v_colon_pos + 1);
    if v_port_text !~ '^[1-9][0-9]{0,4}$' then
      return false;
    end if;
    v_port := v_port_text::integer;
    if v_port < 1 or v_port > 65535 then
      return false;
    end if;
  else
    v_host := v_authority;
  end if;
  if char_length(v_host) > 253 then
    return false;
  end if;
  if v_host ~* '^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.(?:[a-z]{2,63}|xn--[a-z0-9](?:[a-z0-9-]{0,57}[a-z0-9])?)$' then
    return true;
  end if;
  if v_host ~ '^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])$' then
    return true;
  end if;
  return false;
exception when others then
  return false;
end;
$$;

create or replace function private.norm_crop_rect_valid(p_rect jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  v_x double precision;
  v_y double precision;
  v_w double precision;
  v_h double precision;
  v_key_count integer;
begin
  if p_rect is null or jsonb_typeof(p_rect) <> 'object' then
    return false;
  end if;
  select count(*) into v_key_count from jsonb_object_keys(p_rect);
  if v_key_count <> 4
    or exists (select 1 from jsonb_object_keys(p_rect) as k where k not in ('x', 'y', 'width', 'height')) then
    return false;
  end if;
  if jsonb_typeof(p_rect -> 'x') <> 'number'
    or jsonb_typeof(p_rect -> 'y') <> 'number'
    or jsonb_typeof(p_rect -> 'width') <> 'number'
    or jsonb_typeof(p_rect -> 'height') <> 'number' then
    return false;
  end if;
  v_x := (p_rect ->> 'x')::double precision;
  v_y := (p_rect ->> 'y')::double precision;
  v_w := (p_rect ->> 'width')::double precision;
  v_h := (p_rect ->> 'height')::double precision;
  return v_x >= 0 and v_x <= 1
    and v_y >= 0 and v_y <= 1
    and v_w > 0 and v_w <= 1
    and v_h > 0 and v_h <= 1
    and v_x + v_w <= 1.000001
    and v_y + v_h <= 1.000001;
exception when others then
  return false;
end;
$$;

create or replace function private.dual_aspect_crop_valid(p_crop jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  v_key_count integer;
begin
  if p_crop is null or jsonb_typeof(p_crop) <> 'object' then
    return false;
  end if;
  select count(*) into v_key_count from jsonb_object_keys(p_crop);
  if v_key_count <> 2
    or not (p_crop ? 'landscape')
    or not (p_crop ? 'portrait') then
    return false;
  end if;
  return private.norm_crop_rect_valid(p_crop -> 'landscape')
    and private.norm_crop_rect_valid(p_crop -> 'portrait');
exception when others then
  return false;
end;
$$;

alter table public.events
  add column if not exists official_url text,
  add column if not exists banner_crop jsonb,
  drop constraint if exists events_official_url_check,
  drop constraint if exists events_banner_crop_check;

alter table public.events
  add constraint events_official_url_check
    check (official_url is null or private.event_official_url_valid(official_url)),
  add constraint events_banner_crop_check
    check (banner_crop is null or (banner_path is not null and private.dual_aspect_crop_valid(banner_crop)));

create or replace function public.set_event_official_url(
  p_team_id uuid,
  p_event_id uuid,
  p_official_url text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_url text;
begin
  if p_team_id is null or p_event_id is null then
    raise exception 'Select a valid team and activity.' using errcode = '22023';
  end if;
  perform 1 from public.teams where id = p_team_id for no key update;
  select * into v_event from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id) for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  v_url := nullif(btrim(coalesce(p_official_url, '')), '');
  if v_url is not null and not private.event_official_url_valid(v_url) then
    raise exception 'Invalid official URL.' using errcode = '22023';
  end if;
  update public.events
    set official_url = v_url
    where (team_id, id) = (p_team_id, p_event_id)
    returning * into v_event;
  return jsonb_build_object(
    'teamId', v_event.team_id,
    'eventId', v_event.id,
    'officialUrl', v_event.official_url
  );
end;
$$;

-- Keep legacy 3-arg signature & exact 4-key return contract intact while ensuring banner_crop stays consistent.
create or replace function public.set_event_banner(p_team_id uuid, p_event_id uuid, p_banner_path text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_next_media_id uuid;
begin
  if p_team_id is null or p_event_id is null then
    raise exception 'Select a valid team and activity.' using errcode = '22023';
  end if;
  perform 1 from public.teams where id = p_team_id for no key update;
  select * into v_event from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id) for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  if p_banner_path is not null then
    if not private.event_banner_path(p_team_id, p_event_id, p_banner_path) then
      raise exception 'Invalid event banner path.' using errcode = '22023';
    end if;
    if not private.media_object_exists('stallrun-event-banners', p_banner_path) then
      raise exception 'The banner image has not been uploaded.' using errcode = '22023';
    end if;
    select m.id into v_next_media_id from private.media_objects m
      where m.logical_bucket = 'stallrun-event-banners' and m.logical_path = p_banner_path and m.status = 'ready'
      limit 1;
  end if;
  if (v_event.banner_path is not null and v_event.banner_path is distinct from p_banner_path)
    or (v_event.banner_media_id is not null and v_event.banner_media_id is distinct from v_next_media_id) then
    update private.media_objects
      set status = 'discarded', discarded_at = coalesce(discarded_at, clock_timestamp())
      where status in ('pending', 'ready')
        and ((v_event.banner_media_id is not null and id = v_event.banner_media_id and id is distinct from v_next_media_id)
          or (v_event.banner_path is not null and v_event.banner_path is distinct from p_banner_path
            and logical_bucket = 'stallrun-event-banners' and logical_path = v_event.banner_path));
  end if;
  update public.events
    set banner_path = p_banner_path,
        banner_media_id = v_next_media_id,
        banner_crop = case
          when p_banner_path is null or v_event.banner_path is distinct from p_banner_path then null
          else v_event.banner_crop
        end
    where (team_id, id) = (p_team_id, p_event_id)
    returning * into v_event;
  return jsonb_build_object(
    'teamId', v_event.team_id,
    'eventId', v_event.id,
    'bannerPath', v_event.banner_path,
    'bannerMediaId', v_event.banner_media_id
  );
end;
$$;

create or replace function public.set_event_banner_with_crop(
  p_team_id uuid,
  p_event_id uuid,
  p_banner_path text default null,
  p_banner_crop jsonb default null,
  p_recrop_only boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_next_media_id uuid;
  v_crop jsonb := case when p_banner_crop is null or p_banner_crop = 'null'::jsonb then null else p_banner_crop end;
begin
  if p_team_id is null or p_event_id is null then
    raise exception 'Select a valid team and activity.' using errcode = '22023';
  end if;
  perform 1 from public.teams where id = p_team_id for no key update;
  select * into v_event from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id) for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  if coalesce(p_recrop_only, false) then
    if p_banner_path is null or v_crop is null then
      raise exception 'Recrop requires an existing banner image and crop.' using errcode = '22023';
    end if;
    if v_event.banner_path is distinct from p_banner_path then
      raise exception 'Event banner changed before recrop was saved.' using errcode = 'PT409';
    end if;
  end if;
  if p_banner_path is null and v_crop is not null then
    raise exception 'Banner crop requires a banner image.' using errcode = '22023';
  end if;
  if v_crop is not null and not private.dual_aspect_crop_valid(v_crop) then
    raise exception 'Invalid event banner crop.' using errcode = '22023';
  end if;
  if p_banner_path is not null then
    if not private.event_banner_path(p_team_id, p_event_id, p_banner_path) then
      raise exception 'Invalid event banner path.' using errcode = '22023';
    end if;
    if not private.media_object_exists('stallrun-event-banners', p_banner_path) then
      raise exception 'The banner image has not been uploaded.' using errcode = '22023';
    end if;
    select m.id into v_next_media_id from private.media_objects m
      where m.logical_bucket = 'stallrun-event-banners' and m.logical_path = p_banner_path and m.status = 'ready'
      limit 1;
  end if;
  if (v_event.banner_path is not null and v_event.banner_path is distinct from p_banner_path)
    or (v_event.banner_media_id is not null and v_event.banner_media_id is distinct from v_next_media_id) then
    update private.media_objects
      set status = 'discarded', discarded_at = coalesce(discarded_at, clock_timestamp())
      where status in ('pending', 'ready')
        and ((v_event.banner_media_id is not null and id = v_event.banner_media_id and id is distinct from v_next_media_id)
          or (v_event.banner_path is not null and v_event.banner_path is distinct from p_banner_path
            and logical_bucket = 'stallrun-event-banners' and logical_path = v_event.banner_path));
  end if;
  update public.events
    set banner_path = p_banner_path,
        banner_media_id = v_next_media_id,
        banner_crop = v_crop
    where (team_id, id) = (p_team_id, p_event_id)
    returning * into v_event;
  return jsonb_build_object(
    'teamId', v_event.team_id,
    'eventId', v_event.id,
    'bannerPath', v_event.banner_path,
    'bannerMediaId', v_event.banner_media_id,
    'bannerCrop', v_event.banner_crop
  );
end;
$$;

create or replace function public.discard_unattached_event_banner(
  p_team_id uuid,
  p_event_id uuid,
  p_banner_path text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_discarded integer := 0;
begin
  if p_team_id is null or p_event_id is null or p_banner_path is null then
    raise exception 'Select a valid team, activity and banner path.' using errcode = '22023';
  end if;
  perform 1 from public.teams where id = p_team_id for no key update;
  select * into v_event from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id) for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  if not private.event_banner_path(p_team_id, p_event_id, p_banner_path) then
    raise exception 'Invalid event banner path.' using errcode = '22023';
  end if;
  if v_event.banner_path is not distinct from p_banner_path then
    return jsonb_build_object('discarded', false);
  end if;
  update private.media_objects
    set status = 'discarded', discarded_at = coalesce(discarded_at, clock_timestamp())
    where logical_bucket = 'stallrun-event-banners'
      and logical_path = p_banner_path
      and status in ('pending', 'ready')
      and id is distinct from v_event.banner_media_id;
  get diagnostics v_discarded = row_count;
  return jsonb_build_object('discarded', v_discarded > 0);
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
  ) order by t.name, t.id), '[]'::jsonb)
  into v_teams
  from public.teams t
  join public.team_members m on m.team_id = t.id and m.user_id = v_user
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

create or replace function private.list_team_activity_directory(p_team_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_name text;
  v_role text;
  v_events jsonb;
begin
  select t.name, m.role into v_name, v_role
  from public.teams t join public.team_members m on (m.team_id, m.user_id) = (t.id, v_user)
  where t.id = p_team_id and m.status = 'active' and m.membership_kind = 'member';
  if not found then raise exception 'The team directory is unavailable.' using errcode = '42501'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id,
    'name', e.name,
    'bannerPath', e.banner_path,
    'bannerCrop', e.banner_crop,
    'officialUrl', e.official_url,
    'status', private.compute_effective_event_status(e.status, bounds.starts_at, bounds.ends_at),
    'storedStatus', e.status,
    'startsAt', e.starts_at,
    'effectiveStartsAt', bounds.starts_at,
    'effectiveEndsAt', bounds.ends_at,
    'priorityMode', e.priority_mode,
    'mapBoothHyphenated', e.map_booth_hyphenated,
    'assignmentEnabled', e.assignment_enabled, 'aiBoothNoteEnabled', e.ai_booth_note_enabled,
    'dualDeferralEnabled', e.dual_deferral_enabled, 'requireTaskProducts', e.require_task_products,
    'days', coalesce((
      select jsonb_agg(d.day order by d.day) from public.event_days d
      where (d.team_id, d.event_id) = (e.team_id, e.id)
    ), '[]'::jsonb),
    'daySchedules', coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', d.day,
        'openTime', case when d.open_time is not null then left(d.open_time::text, 5) else null end,
        'closeTime', case when d.close_time is not null then left(d.close_time::text, 5) else null end,
        'revision', d.hours_revision::text
      ) order by d.day)
      from public.event_days d
      where (d.team_id, d.event_id) = (e.team_id, e.id)
    ), '[]'::jsonb),
    'locations', coalesce((
      select jsonb_agg(jsonb_build_object('venueName', v.name, 'hallNames', location.halls) order by v.name, v.id)
      from public.venues v join (
        select place.venue_id, coalesce(jsonb_agg(distinct place.hall_name order by place.hall_name)
          filter (where place.hall_name is not null), '[]'::jsonb) as halls
        from (
          select a.venue_id, null::text as hall_name from private.activity_map_venues a
            where (a.team_id, a.event_id) = (e.team_id, e.id)
          union all
          select h.venue_id, h.name from public.halls h join (
            select c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (e.team_id, e.id)
            union
            select m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (e.team_id, e.id)
          ) linked on linked.hall_id = h.id
          where h.team_id = e.team_id and h.archived_at is null
        ) place group by place.venue_id
      ) location on location.venue_id = v.id
      where v.team_id = e.team_id and v.archived_at is null
    ), '[]'::jsonb),
    'canEnter', perms.has_full or perms.has_day,
    'hasFullAccess', perms.has_full,
    'canManage', private.can_manage_event(e.team_id, e.id),
    'canManageLifecycle', perms.can_manage_lifecycle,
    'membershipMode', e.membership_mode,
    'canJoin', private.can_join_team_activity(e.team_id, e.id, v_user),
    'taskCount', case
      when perms.has_full or perms.can_manage_lifecycle then (
        select count(*)::integer from public.booth_tasks bt
        where (bt.team_id, bt.event_id) = (e.team_id, e.id) and bt.archived_at is null
      )
      when perms.has_day then (
        select count(*)::integer from public.booth_tasks bt
        where (bt.team_id, bt.event_id) = (e.team_id, e.id) and bt.archived_at is null
          and exists (
            select 1 from private.event_day_members dm
            where (dm.team_id, dm.event_id, dm.user_id) = (e.team_id, e.id, v_user)
              and dm.active
              and dm.day = coalesce(bt.field_location_day, private.event_booth_day(bt.team_id, bt.event_id, bt.event_booth_id))
          )
      )
      else null
    end,
    'recordCounts', case when perms.can_manage_lifecycle
      then private.event_record_counts(e.team_id, e.id) else null end
  ) || case when private.can_join_team_activity(e.team_id, e.id, v_user) then
    jsonb_build_object('joinRole', case v_role
      when 'owner' then 'owner'
      when 'admin' then 'lead'
      when 'guest' then 'viewer'
      else 'runner'
    end)
    else '{}'::jsonb end
    order by coalesce(bounds.starts_at, e.starts_at) nulls last, e.name, e.id), '[]'::jsonb)
  into v_events
  from public.events e
  left join lateral (
    select private.event_effective_start_at(e.team_id, e.id) as starts_at,
           private.event_effective_end_at(e.team_id, e.id) as ends_at
  ) bounds on true
  cross join lateral (
    select private.has_full_event_access(e.team_id, e.id, v_user) as has_full,
           private.has_day_event_access(e.team_id, e.id, v_user) as has_day,
           private.can_manage_event_lifecycle(e.team_id, e.id) as can_manage_lifecycle
  ) perms
  where e.team_id = p_team_id;

  return jsonb_build_object(
    'teamId', p_team_id,
    'teamName', v_name,
    'teamRole', v_role,
    'canManage', v_role in ('owner', 'admin'),
    'events', v_events
  );
end;
$$;

revoke all on function
  private.event_official_url_valid(text),
  private.norm_crop_rect_valid(jsonb),
  private.dual_aspect_crop_valid(jsonb),
  public.set_event_official_url(uuid, uuid, text),
  public.set_event_banner(uuid, uuid, text),
  public.set_event_banner_with_crop(uuid, uuid, text, jsonb, boolean),
  public.discard_unattached_event_banner(uuid, uuid, text)
  from public, anon, authenticated, service_role;

grant execute on function
  private.event_official_url_valid(text),
  private.dual_aspect_crop_valid(jsonb),
  public.set_event_official_url(uuid, uuid, text),
  public.set_event_banner(uuid, uuid, text),
  public.set_event_banner_with_crop(uuid, uuid, text, jsonb, boolean),
  public.discard_unattached_event_banner(uuid, uuid, text)
  to authenticated;

notify pgrst, 'reload schema';
commit;
