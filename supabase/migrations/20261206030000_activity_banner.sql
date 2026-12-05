begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('stallrun-event-banners', 'stallrun-event-banners', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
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
      'stallrun-field-task-comments', 'stallrun-map-drafts', 'stallrun-portal-notice-images'));
end;
$$;

create or replace function private.event_banner_path(p_team_id uuid, p_event_id uuid, p_path text)
returns boolean language sql immutable strict set search_path = '' as $$
  select p_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
    and split_part(p_path, '/', 1) = p_team_id::text
    and split_part(p_path, '/', 2) = p_event_id::text
$$;

create or replace function private.can_access_event_banner(p_path text, p_write boolean)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_team_id uuid;
  v_event_id uuid;
begin
  if v_user is null or (select auth.jwt()) -> 'is_anonymous' is distinct from 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id = v_user and not u.is_anonymous) then
    return false;
  end if;
  if p_path is null or private.media_safe_path(p_path) is not true
    or p_path !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$' then
    return false;
  end if;
  v_team_id := split_part(p_path, '/', 1)::uuid;
  v_event_id := split_part(p_path, '/', 2)::uuid;
  if not private.event_banner_path(v_team_id, v_event_id, p_path)
    or not exists (select 1 from public.events e where (e.team_id, e.id) = (v_team_id, v_event_id)) then
    return false;
  end if;
  if coalesce(p_write, false) then
    return private.can_manage_event_lifecycle(v_team_id, v_event_id);
  end if;
  return private.can_manage_event_lifecycle(v_team_id, v_event_id)
    or exists (select 1 from public.team_members tm where (tm.team_id, tm.user_id) = (v_team_id, v_user)
      and tm.status = 'active' and tm.membership_kind = 'member')
    or private.has_full_event_access(v_team_id, v_event_id, v_user)
    or private.has_day_event_access(v_team_id, v_event_id, v_user);
end;
$$;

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
    else false end
$$;

drop policy if exists event_banner_select on storage.objects;
create policy event_banner_select on storage.objects for select to authenticated
  using (bucket_id = 'stallrun-event-banners' and private.can_access_event_banner(name, false));
drop policy if exists event_banner_insert on storage.objects;
create policy event_banner_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'stallrun-event-banners' and owner_id = (select auth.uid())::text
    and private.can_access_event_banner(name, true));
drop policy if exists event_banner_delete on storage.objects;
create policy event_banner_delete on storage.objects for delete to authenticated
  using (bucket_id = 'stallrun-event-banners' and private.can_access_event_banner(name, true));

alter table public.events
  add column if not exists banner_path text,
  add column if not exists banner_media_id uuid references private.media_objects(id) on delete set null,
  drop constraint if exists events_banner_path_check,
  drop constraint if exists events_banner_media_consistency_check;
alter table public.events
  add constraint events_banner_path_check check (banner_path is null or private.event_banner_path(team_id, id, banner_path)),
  add constraint events_banner_media_consistency_check check (banner_media_id is null or banner_path is not null);
create index if not exists events_banner_media_id_idx on public.events (banner_media_id) where banner_media_id is not null;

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
  update public.events set banner_path = p_banner_path, banner_media_id = v_next_media_id
    where (team_id, id) = (p_team_id, p_event_id) returning * into v_event;
  return jsonb_build_object('teamId', v_event.team_id, 'eventId', v_event.id,
    'bannerPath', v_event.banner_path, 'bannerMediaId', v_event.banner_media_id);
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
    'status', private.compute_effective_event_status(e.status, bounds.starts_at, bounds.ends_at),
    'storedStatus', e.status,
    'startsAt', e.starts_at,
    'effectiveStartsAt', bounds.starts_at,
    'effectiveEndsAt', bounds.ends_at,
    'priorityMode', e.priority_mode,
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
    'canEnter', private.has_full_event_access(e.team_id, e.id, v_user) or private.has_day_event_access(e.team_id, e.id, v_user),
    'hasFullAccess', private.has_full_event_access(e.team_id, e.id, v_user),
    'canManage', private.can_manage_event(e.team_id, e.id),
    'canManageLifecycle', private.can_manage_event_lifecycle(e.team_id, e.id),
    'membershipMode', e.membership_mode,
    'canJoin', private.can_join_team_activity(e.team_id, e.id, v_user),
    'recordCounts', case when private.can_manage_event_lifecycle(e.team_id, e.id)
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
    'id', e.id, 'teamId', e.team_id, 'priorityMode', e.priority_mode, 'name', e.name, 'teamName', t.name,
    'bannerPath', e.banner_path,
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
  left join lateral (
    select private.event_effective_start_at(e.team_id, e.id) as starts_at,
           private.event_effective_end_at(e.team_id, e.id) as ends_at
  ) bounds on true
  left join lateral (
    select p.role, p.team_role from private.event_participants(e.team_id, e.id) p
    where p.user_id = v_user
  ) participant on true
  where m.user_id = v_user and m.status = 'active' and
    (participant.role is not null or private.has_day_event_access(e.team_id, e.id, v_user));

  return jsonb_build_object('teams', v_teams, 'events', v_events);
end;
$$;

create or replace function private.purge_team_event(p_team_id uuid, p_event_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  insert into private.event_purge_locks(team_id, event_id, transaction_id)
    values (p_team_id, p_event_id, txid_current())
    on conflict do nothing;

  -- Group 1: Settlement, reconciliation, booth receipts, purchases
  delete from private.field_settlement_transfer_permissions
    where proposal_id in (select id from private.field_settlement_proposals where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_settlement_resolutions
    where proposal_id in (select id from private.field_settlement_proposals where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_settlement_proposals where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_settlement_versions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_expense_reviews
    where receipt_id in (select id from private.field_booth_purchase_receipts where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_booth_unallocated_reviews
    where unallocated_id in (select id from private.field_booth_unallocated_items where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_booth_unallocated_items where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_purchase_members
    where receipt_id in (select id from private.field_booth_purchase_receipts where (team_id, event_id) = (p_team_id, p_event_id))
       or task_id in (select id from public.booth_tasks where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_booth_purchase_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_reconciliation_entries where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.settlement_lines where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.settlement_versions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.purchase_records where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 2: Notifications, comments, deferrals, chat, marks, routes, presence, assignments
  delete from private.field_push_deliveries where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_task_notifications where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_task_comment_history where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_task_comments where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_deferral_outcomes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_deferrals where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_booth_deferrals where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_deferral_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_location_marks where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_hall_mentions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_mentions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_chat_messages where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_presence where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_main_grants where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_marks where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_product_edits where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_action_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_presence where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.shared_field_mark_commands where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_route_command_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_route_migration_items where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_route_changes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_route_user_preferences
    where route_id in (select id from public.field_routes where (team_id, event_id) = (p_team_id, p_event_id));
  delete from public.field_routes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_task_assignments where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 3: Customer portal, AI cache/usage, event-scoped media metadata
  delete from private.tweet_ai_usage_events where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.tweet_ai_parse_cache where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_chat_permissions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_chat_uploads where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_demand_uploads where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_events where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_links where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_intake_visits
    where intake_id in (select id from private.customer_portal_intake_links where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.customer_portal_intake_links where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_event_settings where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_profiles where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_customer_identities where (team_id, event_id) = (p_team_id, p_event_id);
  -- Mark event-scoped media objects as discarded so object keys stay available
  -- for asynchronous S3/Storage cleanup while immediately hiding them from views.
  update private.media_objects
    set status = 'discarded',
        discarded_at = coalesce(discarded_at, now())
    where status in ('pending', 'ready') and (
      (team_id, event_id) = (p_team_id, p_event_id)
      or (logical_bucket = 'stallrun-event-banners' and logical_path like p_team_id::text || '/' || p_event_id::text || '/%')
      or id in (select e.banner_media_id from public.events e
        where (e.team_id, e.id) = (p_team_id, p_event_id) and e.banner_media_id is not null)
    );

  -- Group 4: Tasks, source requests, demands, booth details/notes, joined booths
  delete from private.task_booth_request_edits where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.booth_tasks where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.source_requests where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.import_batches where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_demands where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_booth_catalog_exclusions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_booth_circles where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.booth_task_notes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_joined_order_note_images where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_joined_booth_customer_notes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_joined_booth_details where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_order_note_images where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_booth_customer_notes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_booth_details where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.task_joined_booths where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 5: Maps, booths, event-scoped drafts & detached templates (team templates untouched)
  delete from public.event_booths where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_map_replacements where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_maps where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_map_halls where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_map_templates where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_map_venues where (team_id, event_id) = (p_team_id, p_event_id);

  delete from private.map_draft_publications
    where (team_id, draft_id) in (
      select team_id, id from private.map_drafts where (team_id, event_id) = (p_team_id, p_event_id)
    );
  update private.map_drafts
    set source_template_id = null, source_template_revision = null, source_applied_at = null
    where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.map_draft_versions
    where (team_id, draft_id) in (
      select team_id, id from private.map_drafts where (team_id, event_id) = (p_team_id, p_event_id)
    );
  delete from private.map_drafts where (team_id, event_id) = (p_team_id, p_event_id);

  delete from public.template_versions
    where (team_id, template_id) in (
      select team_id, id from public.map_templates where (team_id, event_id) = (p_team_id, p_event_id)
    );
  delete from public.map_templates where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 6: Chat rooms, days, members, access, receipts, event row
  delete from private.field_chat_rooms where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_day_visibility where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_day_members where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_day_invites where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_days where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_members where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_invitations where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.access_passphrases where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_creation_passphrases where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_initial_days where event_id = p_event_id;
  delete from private.activity_initial_hours where event_id = p_event_id;
  delete from private.activity_initial_members where event_id = p_event_id;
  delete from private.activity_initial_hall_plans where event_id = p_event_id;
  delete from private.event_priority_mode_inits where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_initial_status_inits where (team_id, event_id) = (p_team_id, p_event_id);
  insert into private.deleted_event_operation_tombstones(user_id, operation_id, kind, deleted_team_id, deleted_event_id)
    select r.user_id, r.operation_id, 'bootstrap', r.team_id, r.event_id
    from private.bootstrap_receipts r
    where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    on conflict do nothing;
  insert into private.deleted_event_operation_tombstones(user_id, operation_id, kind, deleted_team_id, deleted_event_id)
    select r.user_id, r.operation_id, 'event_create', r.team_id, r.event_id
    from private.event_creation_receipts r
    where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    on conflict do nothing;
  delete from private.bootstrap_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_creation_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.map_asset_command_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.member_command_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.operation_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_changes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.events where (team_id, id) = (p_team_id, p_event_id);

  delete from private.event_purge_locks
    where (team_id, event_id, transaction_id) = (p_team_id, p_event_id, txid_current());
end;
$$;

revoke all on function private.event_banner_path(uuid, uuid, text), private.can_access_event_banner(text, boolean),
  private.media_allowed(text, text, boolean, text), public.set_event_banner(uuid, uuid, text),
  private.purge_team_event(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.event_banner_path(uuid, uuid, text), private.can_access_event_banner(text, boolean),
  public.set_event_banner(uuid, uuid, text) to authenticated;

notify pgrst, 'reload schema';
commit;
