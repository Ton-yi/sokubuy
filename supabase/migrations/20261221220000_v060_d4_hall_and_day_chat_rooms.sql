-- D4: preserve room IDs, grants, message history and attachment paths.
begin;
set local lock_timeout = '5s';

do $$
declare
  c record;
begin
  for c in select conname from pg_constraint
    where conrelid = 'private.field_chat_rooms'::regclass and contype in ('u', 'c')
  loop
    execute format('alter table private.field_chat_rooms drop constraint %I', c.conname);
  end loop;
end;
$$;

alter table private.field_chat_rooms
  add column hall_id uuid,
  add column archived_at timestamptz,
  add column sort_order integer not null default 0 check (sort_order >= 0),
  add column created_at timestamptz not null default clock_timestamp(),
  add column updated_at timestamptz not null default clock_timestamp(),
  add foreign key (team_id, hall_id) references public.halls(team_id, id) on delete set null (hall_id),
  add constraint field_chat_room_kind check (kind in ('main', 'day', 'venue', 'custom')),
  add constraint field_chat_room_scope check (
    (kind = 'main' and event_day is null and venue_id is null and hall_id is null and archived_at is null)
    or (kind = 'day' and venue_id is null and hall_id is null)
    or (kind = 'venue' and event_day is not null and venue_id is not null and hall_id is null)
    or (kind = 'custom' and venue_id is null)
  ),
  -- A hall deletion can leave an unnamed custom room. Writers require a hall or name.
  add constraint field_chat_room_custom_name check (custom_name is null or (
    char_length(custom_name) between 1 and 80
    and custom_name = btrim(custom_name, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
    and custom_name collate "C" !~ U&'[\0001-\001F\007F-\009F]'
  ));

-- A CHECK cannot distinguish the FK's SET NULL from a nameless insert.
-- Preserve the resulting orphan on later reorders, but reject direct unbinding.
create or replace function private.guard_field_chat_custom_name()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.kind = 'custom' then
    if old.hall_id is not null and not exists (
      select 1 from public.halls h where (h.team_id, h.id) = (old.team_id, old.hall_id)
    ) then
      return new;
    end if;
    if old.hall_id is null and old.custom_name is null and old.archived_at is null then
      return new;
    end if;
  end if;
  raise exception 'A custom room requires a name or hall.' using errcode = '23514';
end;
$$;

create or replace function private.preserve_orphaned_hall_chat_rooms()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_room private.field_chat_rooms%rowtype;
  v_base text;
  v_candidate text;
  v_suffix integer;
  v_trim constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
begin
  for v_room in
    select * from private.field_chat_rooms r
    where (r.team_id, r.hall_id) = (old.team_id, old.id)
    order by r.id
    for update
  loop
    v_base := coalesce(
      nullif(btrim(v_room.custom_name, v_trim), ''),
      nullif(btrim(old.name, v_trim), ''),
      '已删除展厅'
    );
    v_base := left(v_base, 80);
    v_candidate := v_base;
    if v_room.archived_at is null and exists (
      select 1 from private.field_chat_rooms other
      where (other.team_id, other.event_id) = (v_room.team_id, v_room.event_id)
        and other.kind = 'custom' and other.hall_id is null and other.archived_at is null
        and other.event_day is not distinct from v_room.event_day
        and other.id <> v_room.id
        and lower(other.custom_name) = lower(v_candidate)
    ) then
      v_candidate := left(v_base, 74) || '（原展厅）';
      if exists (
        select 1 from private.field_chat_rooms other
        where (other.team_id, other.event_id) = (v_room.team_id, v_room.event_id)
          and other.kind = 'custom' and other.hall_id is null and other.archived_at is null
          and other.event_day is not distinct from v_room.event_day
          and other.id <> v_room.id
          and lower(other.custom_name) = lower(v_candidate)
      ) then
        v_candidate := left(v_base, 70) || ' (' || left(v_room.id::text, 6) || ')';
        v_suffix := 2;
        while exists (
          select 1 from private.field_chat_rooms other
          where (other.team_id, other.event_id) = (v_room.team_id, v_room.event_id)
            and other.kind = 'custom' and other.hall_id is null and other.archived_at is null
            and other.event_day is not distinct from v_room.event_day
            and other.id <> v_room.id
            and lower(other.custom_name) = lower(v_candidate)
        ) loop
          v_candidate := left(v_base, 66) || ' (' || left(v_room.id::text, 6) || '-' || v_suffix::text || ')';
          v_suffix := v_suffix + 1;
        end loop;
      end if;
    end if;
    update private.field_chat_rooms r
      set custom_name = v_candidate, hall_id = null, updated_at = clock_timestamp()
      where (r.team_id, r.event_id, r.id) = (v_room.team_id, v_room.event_id, v_room.id);
  end loop;
  return old;
end;
$$;

create trigger field_chat_preserve_orphaned_hall_rooms
  before delete on public.halls
  for each row
  execute function private.preserve_orphaned_hall_chat_rooms();

create trigger field_chat_custom_name_guard
  before insert or update on private.field_chat_rooms
  for each row when (new.kind = 'custom' and new.archived_at is null
    and new.hall_id is null and new.custom_name is null)
  execute function private.guard_field_chat_custom_name();

create unique index field_chat_rooms_main_uidx on private.field_chat_rooms (team_id, event_id)
  where kind = 'main';
create unique index field_chat_rooms_day_uidx on private.field_chat_rooms (team_id, event_id, event_day)
  nulls not distinct where kind = 'day';
create unique index field_chat_rooms_venue_active_uidx
  on private.field_chat_rooms (team_id, event_id, event_day, venue_id)
  where kind = 'venue' and archived_at is null;
create unique index field_chat_rooms_custom_hall_day_active_uidx
  on private.field_chat_rooms (team_id, event_id, hall_id, event_day) nulls not distinct
  where kind = 'custom' and hall_id is not null and archived_at is null;
create unique index field_chat_rooms_custom_general_name_active_uidx
  on private.field_chat_rooms (team_id, event_id, event_day, lower(custom_name)) nulls not distinct
  where kind = 'custom' and hall_id is null and custom_name is not null and archived_at is null;
create index field_chat_rooms_hall_idx on private.field_chat_rooms (team_id, hall_id)
  where hall_id is not null;
create index field_chat_rooms_event_sort_idx on private.field_chat_rooms (team_id, event_id, sort_order, created_at, id)
  where archived_at is null;

create or replace function private.field_chat_hall_in_event(t uuid, e uuid, h uuid, d date default null)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.halls hall
    where (hall.team_id, hall.id) = (t, h) and hall.archived_at is null and (
      exists (select 1 from private.event_map_halls m where (m.team_id, m.event_id, m.hall_id) = (t, e, h)
        and (d is null or m.event_day is not distinct from d))
      or exists (select 1 from public.event_maps m where (m.team_id, m.event_id, m.hall_id) = (t, e, h)
        and (d is null or m.event_day is not distinct from d))
      or exists (select 1 from private.map_drafts m where (m.team_id, m.event_id, m.hall_id) = (t, e, h)
        and m.archived_at is null and m.source_template_id is null
        and (d is null or m.event_day is not distinct from d))
    )
  );
$$;

create or replace function private.can_access_field_chat_room(t uuid,e uuid,r uuid,u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from private.field_chat_rooms room
    where (room.team_id,room.event_id,room.id)=(t,e,r) and room.archived_at is null and case
      when room.kind='main' or (room.kind='custom' and room.event_day is null) then private.has_full_event_access(t,e,u) or
        (private.has_day_event_access(t,e,u) and exists(select 1 from private.field_chat_main_grants g
          where (g.team_id,g.event_id,g.user_id)=(t,e,u)))
      when room.kind='day' and room.event_day is null then private.has_full_event_access(t,e,u) and not exists(
        select 1 from public.event_days d where (d.team_id,d.event_id)=(t,e))
      else private.can_operate_event_day(t,e,u,room.event_day) and exists(
        select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(t,e,room.event_day))
    end);
$$;

create or replace function private.customer_portal_chat_room_active(r private.field_chat_rooms)
returns boolean language sql stable security invoker set search_path = '' as $$
  select r.archived_at is null and case
    when r.kind='main' or (r.kind='custom' and r.event_day is null) then true
    when r.event_day is null then not exists(
      select 1 from public.event_days d where (d.team_id,d.event_id)=(r.team_id,r.event_id))
    else exists(
      select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(r.team_id,r.event_id,r.event_day))
  end;
$$;

create or replace function private.field_chat_room_json(
  r private.field_chat_rooms, p_venue_name text, p_hall_name text, p_hall_venue_name text default null
) returns jsonb language sql immutable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', r.id, 'kind', r.kind,
    'scope', case
      when r.kind in ('main', 'day', 'venue') then r.kind
      when r.hall_id is not null and r.event_day is not null then 'hall_day'
      when r.hall_id is not null then 'hall'
      when r.event_day is not null then 'day'
      else 'event' end,
    'isCustom', r.kind = 'custom', 'eventDay', r.event_day, 'venueId', r.venue_id,
    'hallId', r.hall_id, 'hallName', p_hall_name, 'hallVenueName', p_hall_venue_name,
    'defaultLabel', default_label, 'customName', r.custom_name, 'label', coalesce(r.custom_name, default_label),
    'sortOrder', r.sort_order, 'archivedAt', r.archived_at, 'updatedAt', r.updated_at
  )
  from (select case r.kind when 'main' then '主聊天室' when 'day' then '当天聊天室'
    when 'venue' then p_venue_name else coalesce(p_hall_name, r.custom_name, '自定义聊天室') end as default_label) labels;
$$;

create or replace function private.field_chat_room_json(r private.field_chat_rooms, p_venue_name text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select case when r.hall_id is null then private.field_chat_room_json(r, p_venue_name, null, null)
    else (select private.field_chat_room_json(r, p_venue_name, h.name, hv.name)
      from public.halls h left join public.venues hv on (hv.team_id, hv.id) = (h.team_id, h.venue_id)
      where (h.team_id, h.id) = (r.team_id, r.hall_id)) end;
$$;

-- Keep scheduled-day restrictions for mentions, task quotes, marks and push targets.
create or replace function private.field_chat_room_hall_days(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_user_id uuid)
returns table (hall_id uuid,hall_name text,venue_name text,event_day date)
language sql stable security invoker set search_path = '' as $$
  select h.id,h.name,v.name,m.event_day
  from private.field_chat_rooms r
  join public.event_maps m on (m.team_id,m.event_id)=(r.team_id,r.event_id)
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
  where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_room_id)
    and ((r.kind in ('main','custom') and r.event_day is null) or m.event_day is not distinct from r.event_day)
    and private.can_operate_event_day(m.team_id,m.event_id,p_user_id,m.event_day);
$$;

create or replace function private.field_chat_venue_marked(t uuid,e uuid,r uuid,v uuid,u uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists(select 1 from private.field_presence p
    join private.field_chat_rooms room on (room.team_id,room.event_id,room.id)=(p.team_id,p.event_id,r)
    where (p.team_id,p.event_id,p.user_id,p.venue_id)=(t,e,u,v)
      and ((room.kind in ('main','custom') and room.event_day is null) or p.event_day is not distinct from room.event_day));
$$;

create or replace function private.write_field_location_mark(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_map_id uuid,p_booth_id uuid,p_message_id uuid
) returns public.field_location_marks language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_actor uuid:=private.member_actor();
  v_day date;
  v_hall_id uuid;
  v_hall_name text;
  v_booth_id uuid;
  v_booth_number text;
  v_anchor_booth_id uuid;
  v_actor_name text;
  v_mark public.field_location_marks%rowtype;
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception 'The activity map is unavailable.' using errcode='42501';
  end if;
  if p_operation_id is null or p_map_id is null then
    raise exception 'Choose a location to mark.' using errcode='22023';
  end if;
  -- The shared event lock also orders committed marks within the event.
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  select m.event_day,h.id,h.name into v_day,v_hall_id,v_hall_name
  from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
  where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id) for share of m;
  if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_day) then
    raise exception 'The activity map is unavailable.' using errcode='42501';
  end if;

  select * into v_mark from public.field_location_marks m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_mark.actor_id<>v_actor or v_mark.map_id<>p_map_id
      or v_mark.requested_booth_id is distinct from p_booth_id or v_mark.message_id is distinct from p_message_id then
      raise exception 'The mark operation is already used.' using errcode='23505';
    end if;
    return v_mark;
  end if;

  if p_message_id is not null and not exists(
    select 1 from public.field_chat_messages m
    join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(m.team_id,m.event_id,m.room_id)
    where (m.team_id,m.event_id,m.id,m.author_id)=(p_team_id,p_event_id,p_message_id,v_actor)
      and ((r.kind in ('main','custom') and r.event_day is null) or r.event_day is not distinct from v_day)
  ) then
    raise exception 'The marked location is unavailable in this chat room.' using errcode='22023';
  end if;

  if p_booth_id is null then
    perform private.write_field_presence_mark(p_team_id,p_event_id,v_actor,v_day,null,v_hall_id,false);
  else
    select b.booth_id,b.booth_number,b.anchor_booth_id into v_booth_id,v_booth_number,v_anchor_booth_id
      from private.field_location_booth(p_team_id,p_event_id,p_map_id,p_booth_id) b;
    if not found then
      raise exception 'Choose a booth on this map.' using errcode='22023';
    end if;
    perform private.set_field_booth_mark(p_team_id,p_event_id,v_actor,p_map_id,v_anchor_booth_id,true);
  end if;

  select display_name into strict v_actor_name from public.team_members where (team_id,user_id)=(p_team_id,v_actor);
  insert into public.field_location_marks (
    team_id,event_id,id,event_day,map_id,hall_id,hall_name,booth_id,booth_number,requested_booth_id,actor_id,actor_name,message_id
  ) values (
    p_team_id,p_event_id,p_operation_id,v_day,p_map_id,v_hall_id,v_hall_name,v_booth_id,v_booth_number,p_booth_id,
    v_actor,v_actor_name,p_message_id
  ) returning * into v_mark;
  return v_mark;
end;
$$;

CREATE OR REPLACE FUNCTION private.write_field_chat_room_message_with_marks(p_team_id uuid, p_event_id uuid, p_room_id uuid, p_operation_id uuid, p_expected_user uuid, p_kind text, p_body text, p_task_id uuid, p_images text[], p_mention_users uuid[], p_mention_all boolean, p_mention_venue_id uuid, p_mention_hall_ids uuid[], p_booth_reference boolean, p_mark_targets jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 set search_path = ''
AS $function$
declare
  v_actor uuid:=private.member_actor();
  v_body text:=btrim(coalesce(p_body,''));
  v_images text[]:=coalesce(p_images,array[]::text[]);
  v_users uuid[]:=coalesce(p_mention_users,array[]::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false) or p_kind='rescue';
  v_halls uuid[]:=coalesce(p_mention_hall_ids,array[]::uuid[]);
  v_mark_targets jsonb;
  v_target record;
  v_is_mark boolean;
  v_payload jsonb;
  v_hash text;
  v_path text;
  v_name text;
  v_label text;
  v_venue_name text;
  v_hall_labels text[];
  v_labels text[];
  v_room private.field_chat_rooms%rowtype;
  v_existing public.field_chat_messages%rowtype;
begin
  if p_expected_user is distinct from v_actor then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  if jsonb_typeof(p_mark_targets) is distinct from 'array' or jsonb_array_length(p_mark_targets)>40 then
    raise exception 'Choose up to 40 locations to mark.' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_mark_targets) target(value)
    where jsonb_typeof(target.value) is distinct from 'object' or (target.value->>'mapId') is null) then
    raise exception 'Each mark requires a map.' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('mapId',target.map_id,'boothId',target.booth_id)
    order by target.position),'[]'::jsonb) into v_mark_targets
  from (
    select (value->>'mapId')::uuid map_id,(value->>'boothId')::uuid booth_id,min(position) as position
    from jsonb_array_elements(p_mark_targets) with ordinality selected(value,position)
    group by 1,2
  ) target;
  v_is_mark:=jsonb_array_length(v_mark_targets)>0;
  if p_operation_id is null or p_team_id is null or p_event_id is null
    or p_kind is null or p_kind not in ('message','rescue') or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40 or cardinality(v_halls)>40
    or (v_body='' and p_task_id is null and cardinality(v_images)=0 and not v_is_mark)
    or p_booth_reference is null or (p_booth_reference and p_task_id is null)
    or (cardinality(v_halls)>0 and p_mention_venue_id is not null)
    or (p_kind='rescue' and v_body='') then
    raise exception 'Provide a valid message, attachment or task.' using errcode='22023';
  end if;
  if cardinality(v_halls)<>(select count(distinct h.id) from unnest(v_halls) h(id)) then
    raise exception 'Duplicate or missing mentioned hall.' using errcode='22023';
  end if;
  select coalesce(array_agg(h.id order by h.id),array[]::uuid[]) into v_halls from unnest(v_halls) h(id);
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor] || v_users);
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  select * into strict v_room from private.field_chat_rooms where (team_id,event_id,id)=(p_team_id,p_event_id,p_room_id);
  v_payload:=jsonb_build_array(p_kind,v_body,p_task_id,v_images,v_users,v_all,p_mention_venue_id);
  if cardinality(v_halls)>0 then v_payload:=v_payload||jsonb_build_array(v_halls); end if;
  if p_booth_reference then v_payload:=v_payload||jsonb_build_array('booth'::text); end if;
  if v_is_mark then v_payload:=v_payload||jsonb_build_array('location-mark'::text,v_mark_targets); end if;
  v_hash:=encode(sha256(convert_to(v_payload::text,'UTF8')),'hex');
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.room_id<>p_room_id or v_existing.author_kind<>'member'
      or v_existing.author_id is distinct from v_actor or v_existing.payload_hash<>v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.field_chat_message_json(v_existing,v_actor);
  end if;
  if p_task_id is not null then
    select case when p_booth_reference then concat_ws(' · ',l.booth_code,circle.booth_name)
      else concat_ws(' · ',l.booth_code,nullif(btrim(r.item_name),'')) end into v_label
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    left join private.activity_booth_circles circle on p_booth_reference
      and (circle.team_id,circle.event_id,circle.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,p_task_id) and l.archived_at is null
      and ((v_room.kind in ('main','custom') and v_room.event_day is null) or l.event_day is not distinct from v_room.event_day)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day);
    if not found then raise exception 'The task does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if p_mention_venue_id is not null then
    select v.name into v_venue_name from public.venues v
    where (v.team_id,v.id)=(p_team_id,p_mention_venue_id)
      and exists(select 1 from public.halls h join public.event_maps m
        on m.team_id=h.team_id and m.hall_id=h.id
        where h.team_id=p_team_id and h.venue_id=v.id and m.event_id=p_event_id
          and ((v_room.kind in ('main','custom') and v_room.event_day is null) or m.event_day is not distinct from v_room.event_day));
    if not found then raise exception 'The venue does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if cardinality(v_halls)>0 then
    select array_agg(case when h.name_count>1 then h.hall_name||'（'||h.venue_name||'）' else h.hall_name end
      order by h.venue_name,h.hall_name,h.hall_id) into v_hall_labels
    from (select distinct_halls.*,count(*) over (partition by distinct_halls.hall_name) as name_count
      from (select distinct r.hall_id,r.hall_name,r.venue_name
        from private.field_chat_room_hall_days(p_team_id,p_event_id,p_room_id,v_actor) r) distinct_halls) h
    where h.hall_id=any(v_halls);
    if coalesce(cardinality(v_hall_labels),0)<>cardinality(v_halls) then
      raise exception 'A mentioned hall is unavailable.' using errcode='22023';
    end if;
  end if;
  if cardinality(v_images)<>(select count(distinct u.path) from unnest(v_images) u(path)) then
    raise exception 'Duplicate or missing attachment.' using errcode='22023';
  end if;
  foreach v_path in array v_images loop
    if not private.field_chat_image_path(v_path)
      or split_part(v_path,'/',1)<>p_team_id::text
      or split_part(v_path,'/',2)<>p_event_id::text
      or split_part(v_path,'/',3)<>v_actor::text
      or not (case when split_part(v_path,'/',6)<>'' then
        split_part(v_path,'/',4)=p_room_id::text and split_part(v_path,'/',5)=p_operation_id::text
        else v_room.kind='main' and split_part(v_path,'/',4)=p_operation_id::text end)
      or not exists(select 1 from private.media_storage_objects o where o.bucket_id='stallrun-field-chat' and o.name=v_path and o.owner_id=v_actor::text) then
      raise exception 'The image upload is unavailable.' using errcode='22023';
    end if;
  end loop;
  if exists(select 1 from unnest(v_users) u(id)
    where not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,u.id)) then
    raise exception 'A mentioned member is unavailable.' using errcode='22023';
  end if;
  select display_name into strict v_name from public.team_members where (team_id,user_id)=(p_team_id,v_actor);
  select coalesce(array_agg(tm.display_name order by tm.user_id),array[]::text[]) into v_labels
    from public.team_members tm where tm.team_id=p_team_id and tm.user_id=any(v_users);
  if v_all then v_labels:=array_prepend('全体成员',v_labels); end if;
  if v_venue_name is not null then v_labels:=array_append(v_labels,v_venue_name); end if;
  if v_hall_labels is not null then v_labels:=v_labels||v_hall_labels; end if;
  insert into public.field_chat_messages (
    team_id,event_id,room_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash,booth_reference,location_mark
  ) values (p_team_id,p_event_id,p_room_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash,p_booth_reference,v_is_mark)
  returning * into v_existing;
  if cardinality(v_halls)>0 then
    insert into private.field_chat_hall_mentions(team_id,event_id,message_id,hall_id,event_day)
      select distinct p_team_id,p_event_id,p_operation_id,h.hall_id,h.event_day
      from private.field_chat_room_hall_days(p_team_id,p_event_id,p_room_id,v_actor) h
      where h.hall_id=any(v_halls);
  end if;
  insert into private.field_chat_mentions(team_id,event_id,message_id,user_id)
    select p_team_id,p_event_id,p_operation_id,m.user_id
    from public.team_members m
    where m.team_id=p_team_id and m.status='active' and m.user_id<>v_actor
      and private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,m.user_id)
      and (v_all or m.user_id=any(v_users)
        or private.field_chat_venue_marked(p_team_id,p_event_id,p_room_id,p_mention_venue_id,m.user_id)
        or private.field_chat_hall_marked(p_team_id,p_event_id,p_operation_id,m.user_id));
  if v_is_mark then
    for v_target in
      select input.map_id,coalesce(b.booth_id,input.booth_id) booth_id
      from (
        select (value->>'mapId')::uuid map_id,(value->>'boothId')::uuid booth_id,position
        from jsonb_array_elements(v_mark_targets) with ordinality selected(value,position)
      ) input
      left join lateral private.field_location_booth(p_team_id,p_event_id,input.map_id,input.booth_id) b on input.booth_id is not null
      group by input.map_id,coalesce(b.booth_id,input.booth_id)
      order by min(input.position)
    loop
      perform private.write_field_location_mark(p_team_id,p_event_id,v_actor,gen_random_uuid(),
        v_target.map_id,v_target.booth_id,p_operation_id);
    end loop;
  end if;
  return private.field_chat_message_json(v_existing,v_actor);
end;
$function$;

create or replace function private.field_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path = '' as $$
  select * from private.field_deferral_push_candidates(p_subscription_id,p_kind,p_team_id,p_event_id,p_subject_id)
  union all
  select s.id,'chat'::text,m.team_id,m.event_id,m.id,''::text,
    target_map.id,r.id,
    case when m.kind='rescue' then 'ソクバイ · 活动救援呼叫' else 'ソクバイ · 聊天提及' end,
    case when m.kind='rescue' then '有人在活动聊天发出了救援呼叫。' else '你在活动聊天中被提及。' end,
    m.created_at
  from public.events e
  join private.field_chat_rooms r on (r.team_id,r.event_id)=(e.team_id,e.id)
  join lateral (
    select recent.* from public.field_chat_messages recent
    where (recent.team_id,recent.event_id,recent.room_id)=(r.team_id,r.event_id,r.id)
      and (p_subject_id is null or recent.id=p_subject_id)
    order by recent.sequence desc limit 50
  ) m on true
  join private.field_push_subscriptions s on s.enrolled_at<=m.created_at and s.user_id is distinct from m.author_id
  left join private.field_presence mark on (mark.team_id,mark.event_id,mark.user_id)=(m.team_id,m.event_id,s.user_id)
    and private.field_chat_hall_marked(m.team_id,m.event_id,m.id,s.user_id)
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(m.team_id,m.event_id,m.task_id)
  left join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join lateral (
    select em.id from public.event_maps em join public.halls h on (h.team_id,h.id)=(em.team_id,em.hall_id)
    where (em.team_id,em.event_id)=(e.team_id,e.id)
      and ((r.kind in ('main','custom') and r.event_day is null) or em.event_day is not distinct from r.event_day)
      and private.can_operate_event_day(e.team_id,e.id,s.user_id,em.event_day)
    order by (em.hall_id is not distinct from r.hall_id) desc,
      (em.id is not distinct from b.event_map_id) desc,
      (mark.hall_id is not null and em.hall_id=mark.hall_id and em.event_day is not distinct from mark.event_day) desc,
      (h.venue_id is not distinct from r.venue_id) desc,em.created_at,em.id limit 1
  ) target_map on true
  where (p_kind is null or p_kind='chat') and (p_subscription_id is null or s.id=p_subscription_id)
    and (p_team_id is null or e.team_id=p_team_id) and (p_event_id is null or e.id=p_event_id)
    and e.status not in ('closed','archived')
    and private.can_access_field_chat_room(r.team_id,r.event_id,r.id,s.user_id)
    and (exists(select 1 from private.field_chat_mentions n
      where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,s.user_id))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,s.user_id)
      or mark.hall_id is not null);
$$;

-- The catalog mode defaults to 'full'. Change only the room projection, retaining
-- the existing token-based anon entry point and all catalog / quoting logic.
do $$
declare
  definition text := pg_get_functiondef('public.customer_portal_snapshot(text,text)'::regprocedure);
  old_rooms constant text := $old$  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId', r.id, 'kind', r.kind, 'eventDay', r.event_day, 'venueId', r.venue_id,
    'label', coalesce(r.custom_name, case r.kind when 'main' then '主聊天室' when 'day' then '当天聊天室' else v.name end),
    'permission', cp.permission,
    'canSend', (cp.permission = 'write' and v_has_valid_name and not v_closed)
  ) order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id), '[]'::jsonb)
  into v_chat_rooms
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id, r.event_id, r.id) = (v_link.team_id, v_link.event_id, cp.room_id)
  left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id);$old$;
  new_rooms constant text := $new$  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId', r.id, 'kind', r.kind, 'eventDay', r.event_day, 'venueId', r.venue_id,
    'hallId', r.hall_id, 'hallName', h.name, 'sortOrder', r.sort_order,
    'label', private.field_chat_room_json(r, v.name, h.name) ->> 'label',
    'permission', cp.permission,
    'canSend', (cp.permission = 'write' and v_has_valid_name and not v_closed)
  ) order by r.sort_order, case r.kind when 'main' then 0 when 'day' then 1 when 'venue' then 2 else 3 end,
    r.event_day nulls first, coalesce(h.name, v.name) nulls first, r.id), '[]'::jsonb)
  into v_chat_rooms
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id, r.event_id, r.id) = (v_link.team_id, v_link.event_id, cp.room_id)
  left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id)
  left join public.halls h on (h.team_id, h.id) = (r.team_id, r.hall_id);$new$;
begin
  definition := replace(definition, chr(13), '');
  if strpos(definition, old_rooms) = 0 then
    raise exception 'Unexpected customer portal chat projection.';
  end if;
  execute replace(definition, old_rooms, new_rooms);
end;
$$;

create or replace function private.list_field_chat_rooms(p_team_id uuid, p_event_id uuid, p_event_day date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_manage boolean := private.can_manage_event(p_team_id, p_event_id);
begin
  if not private.can_operate_event_day(p_team_id, p_event_id, v_actor, p_event_day)
    or (p_event_day is null and exists (select 1 from public.event_days d
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)))
    or (p_event_day is not null and not exists (select 1 from public.event_days d
      where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, p_event_day))) then
    raise exception 'This activity day chat is unavailable.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'rooms', (select coalesce(jsonb_agg(private.field_chat_room_json(r, v.name, h.name, hv.name)
      order by r.sort_order, case r.kind when 'day' then 0 when 'venue' then 1 when 'custom' then 2 else 3 end,
        coalesce(h.name, v.name), r.created_at, r.id), '[]'::jsonb)
      from private.field_chat_rooms r
      left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id)
      left join public.halls h on (h.team_id, h.id) = (r.team_id, r.hall_id)
      left join public.venues hv on (hv.team_id, hv.id) = (h.team_id, h.venue_id)
      where (r.team_id, r.event_id) = (p_team_id, p_event_id) and r.archived_at is null
        and (r.kind = 'main' or (r.kind = 'custom' and r.event_day is null)
          or r.event_day is not distinct from p_event_day)
        and private.can_access_field_chat_room(p_team_id, p_event_id, r.id, v_actor)),
    'canManage', v_manage,
    'venueOptions', case when v_manage and p_event_day is not null then
      (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name) order by v.name, v.id), '[]'::jsonb)
        from public.venues v where v.team_id = p_team_id
          and private.field_chat_venue_in_day(p_team_id, p_event_id, p_event_day, v.id))
      else '[]'::jsonb end,
    'hallOptions', case when v_manage then
      (select coalesce(jsonb_agg(jsonb_build_object(
        'id', h.id, 'name', h.name, 'venueId', h.venue_id, 'venueName', v.name
      ) order by v.name, h.name, h.id), '[]'::jsonb)
      from public.halls h join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
      where h.team_id = p_team_id and private.field_chat_hall_in_event(p_team_id, p_event_id, h.id, p_event_day))
      else '[]'::jsonb end
  );
end;
$$;

create or replace function private.list_event_field_chat_rooms(
  p_team_id uuid, p_event_id uuid, p_include_archived boolean default false
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_manage boolean := private.can_manage_event(p_team_id, p_event_id);
begin
  if not v_manage and not private.has_full_event_access(p_team_id, p_event_id, v_actor)
    and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'teamId', p_team_id, 'eventId', p_event_id, 'canManage', v_manage,
    'eventDays', array(select d.day from public.event_days d
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)
        and (v_manage or private.can_operate_event_day(p_team_id, p_event_id, v_actor, d.day))
      order by d.day),
    'hallOptions', case when v_manage then
      (select coalesce(jsonb_agg(jsonb_build_object(
        'id', h.id, 'name', h.name, 'venueId', h.venue_id, 'venueName', v.name,
        'eventDays', array(select d.day from public.event_days d
          where (d.team_id, d.event_id) = (p_team_id, p_event_id)
            and private.field_chat_hall_in_event(p_team_id, p_event_id, h.id, d.day) order by d.day)
      ) order by v.name, h.name, h.id), '[]'::jsonb)
      from public.halls h join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
      where h.team_id = p_team_id and private.field_chat_hall_in_event(p_team_id, p_event_id, h.id))
      else '[]'::jsonb end,
    'rooms', (select coalesce(jsonb_agg(
      private.field_chat_room_json(r, v.name, h.name, hv.name) ||
        jsonb_build_object('messageCount', coalesce(msg.n, 0))
      order by (r.archived_at is not null), r.sort_order,
        case r.kind when 'main' then 0 when 'day' then 1 when 'venue' then 2 else 3 end,
        r.event_day nulls first, coalesce(h.name, v.name) nulls first, r.created_at, r.id), '[]'::jsonb)
      from private.field_chat_rooms r
      left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id)
      left join public.halls h on (h.team_id, h.id) = (r.team_id, r.hall_id)
      left join public.venues hv on (hv.team_id, hv.id) = (h.team_id, h.venue_id)
      left join (
        select m.room_id, count(*)::integer as n from public.field_chat_messages m
        where (m.team_id, m.event_id) = (p_team_id, p_event_id) group by m.room_id
      ) msg on msg.room_id = r.id
      where (r.team_id, r.event_id) = (p_team_id, p_event_id)
        and case when v_manage then
          (r.archived_at is not null and coalesce(p_include_archived, false)) or private.customer_portal_chat_room_active(r)
        else r.archived_at is null and private.can_access_field_chat_room(p_team_id, p_event_id, r.id, v_actor) end)
  );
end;
$$;

-- Called under lock_member_scope's event lock. The partial indexes also protect
-- writes outside the RPCs. The cap only applies when adding an active room.
create or replace function private.check_field_chat_room_slot(
  p_room private.field_chat_rooms, p_adding boolean
) returns void language plpgsql volatile security invoker set search_path = '' as $$
begin
  if p_adding and (select count(*) from private.field_chat_rooms r
    where (r.team_id, r.event_id) = (p_room.team_id, p_room.event_id) and r.archived_at is null) >= 100 then
    raise exception 'An activity can have at most 100 active chat rooms.' using errcode = '23514';
  end if;
  if exists (
    select 1 from private.field_chat_rooms r
    where (r.team_id, r.event_id, r.kind) = (p_room.team_id, p_room.event_id, p_room.kind)
      and r.archived_at is null and r.id is distinct from p_room.id
      and r.event_day is not distinct from p_room.event_day
      and (r.kind in ('main', 'day') or (r.kind = 'venue' and r.venue_id = p_room.venue_id)
        or (r.kind = 'custom' and r.hall_id is not distinct from p_room.hall_id
          and (r.hall_id is not null or lower(r.custom_name) = lower(p_room.custom_name))))
  ) then
    raise exception 'An active chat room already exists for this selection.' using errcode = '23505';
  end if;
end;
$$;

create or replace function private.create_field_chat_room(
  p_team_id uuid, p_event_id uuid, p_name text, p_hall_id uuid default null,
  p_event_day date default null, p_sort_order integer default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_room private.field_chat_rooms%rowtype;
begin
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'Only activity managers can create chat rooms.' using errcode = '42501';
  end if;
  v_room.team_id := p_team_id;
  v_room.event_id := p_event_id;
  v_room.kind := 'custom';
  v_room.event_day := p_event_day;
  v_room.hall_id := p_hall_id;
  v_room.custom_name := nullif(btrim(p_name, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), '');
  if (v_room.custom_name is null and p_hall_id is null)
    or char_length(v_room.custom_name) not between 1 and 80
    or v_room.custom_name collate "C" ~ U&'[\0001-\001F\007F-\009F]' or p_sort_order < 0 then
    raise exception 'Invalid chat room name or order.' using errcode = '22023';
  end if;
  if p_event_day is not null and not exists (select 1 from public.event_days d
    where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, p_event_day)) then
    raise exception 'Choose a scheduled activity day.' using errcode = '22023';
  end if;
  if p_hall_id is not null and not private.field_chat_hall_in_event(p_team_id, p_event_id, p_hall_id, p_event_day) then
    raise exception 'Choose a hall configured for this activity.' using errcode = '22023';
  end if;
  perform private.check_field_chat_room_slot(v_room, true);
  insert into private.field_chat_rooms(team_id, event_id, kind, custom_name, hall_id, event_day, sort_order)
  values (p_team_id, p_event_id, 'custom', v_room.custom_name, p_hall_id, p_event_day,
    coalesce(p_sort_order, (select coalesce(max(r.sort_order), 0) + 1 from private.field_chat_rooms r
      where (r.team_id, r.event_id) = (p_team_id, p_event_id) and r.archived_at is null)))
  returning * into v_room;
  return private.field_chat_room_json(v_room, null);
end;
$$;

create or replace function private.update_field_chat_room(
  p_team_id uuid, p_event_id uuid, p_room_id uuid, p_name text default null,
  p_hall_id uuid default null, p_clear_hall boolean default false,
  p_event_day date default null, p_clear_event_day boolean default false,
  p_sort_order integer default null, p_archived boolean default null,
  p_expected_updated_at timestamptz default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_room private.field_chat_rooms%rowtype;
  v_next private.field_chat_rooms%rowtype;
  v_restoring boolean;
begin
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'Only activity managers can edit chat rooms.' using errcode = '42501';
  end if;
  if p_clear_hall is null or p_clear_event_day is null or (p_clear_hall and p_hall_id is not null)
    or (p_clear_event_day and p_event_day is not null) or p_sort_order < 0 then
    raise exception 'Invalid chat room changes.' using errcode = '22023';
  end if;
  select * into v_room from private.field_chat_rooms r
    where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, p_room_id) for update;
  if not found then
    raise exception 'This chat room is unavailable.' using errcode = '42501';
  end if;
  if p_expected_updated_at is not null and v_room.updated_at is distinct from p_expected_updated_at then
    raise exception 'This chat room was updated by another member. Refresh and try again.' using errcode = 'PT409';
  end if;
  if v_room.kind = 'main' and p_archived then
    raise exception 'The main chat room cannot be archived.' using errcode = '23514';
  end if;
  if v_room.kind <> 'custom' and (p_hall_id is not null or p_clear_hall
    or p_event_day is not null or p_clear_event_day) then
    raise exception 'Only custom rooms can change scope.' using errcode = '22023';
  end if;

  v_next := v_room;
  v_next.hall_id := case when not p_clear_hall then coalesce(p_hall_id, v_room.hall_id) end;
  v_next.event_day := case when not p_clear_event_day then coalesce(p_event_day, v_room.event_day) end;
  v_next.sort_order := coalesce(p_sort_order, v_room.sort_order);
  v_next.archived_at := case when p_archived then coalesce(v_room.archived_at, clock_timestamp())
    when p_archived is null then v_room.archived_at end;
  v_restoring := v_room.archived_at is not null and v_next.archived_at is null;
  if p_name is not null then
    v_next.custom_name := nullif(btrim(p_name, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'), '');
  end if;
  if (v_next.archived_at is null and v_next.kind = 'custom' and v_next.hall_id is null and v_next.custom_name is null)
    or char_length(v_next.custom_name) > 80 or v_next.custom_name collate "C" ~ U&'[\0001-\001F\007F-\009F]' then
    raise exception 'Invalid chat room name.' using errcode = '22023';
  end if;
  if v_next.event_day is not null and (v_restoring or v_next.event_day is distinct from v_room.event_day)
    and not exists (select 1 from public.event_days d
      where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, v_next.event_day)) then
    raise exception 'Choose a scheduled activity day.' using errcode = '22023';
  end if;
  if v_next.hall_id is not null and (v_restoring or v_next.hall_id is distinct from v_room.hall_id
    or v_next.event_day is distinct from v_room.event_day)
    and not private.field_chat_hall_in_event(p_team_id, p_event_id, v_next.hall_id, v_next.event_day) then
    raise exception 'Choose a hall configured for this activity.' using errcode = '22023';
  end if;
  if v_next.archived_at is null then
    perform private.check_field_chat_room_slot(v_next, v_restoring);
  end if;
  update private.field_chat_rooms r
    set custom_name = v_next.custom_name, hall_id = v_next.hall_id, event_day = v_next.event_day,
        sort_order = v_next.sort_order, archived_at = v_next.archived_at, updated_at = clock_timestamp()
    where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, p_room_id) returning * into v_room;
  return private.field_chat_room_json(v_room, (select v.name from public.venues v
    where (v.team_id, v.id) = (p_team_id, v_room.venue_id)));
end;
$$;

create or replace function private.reorder_field_chat_rooms(
  p_team_id uuid, p_event_id uuid, p_room_ids uuid[]
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
begin
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'Only activity managers can reorder chat rooms.' using errcode = '42501';
  end if;
  if p_room_ids is null or cardinality(p_room_ids) <> (select count(distinct x) from unnest(p_room_ids) x) then
    raise exception 'Provide distinct chat room IDs.' using errcode = '22023';
  end if;
  perform 1 from private.field_chat_rooms r
    where (r.team_id, r.event_id) = (p_team_id, p_event_id) and r.archived_at is null order by r.id for update;
  if cardinality(p_room_ids) <> (select count(*) from private.field_chat_rooms r
    where (r.team_id, r.event_id) = (p_team_id, p_event_id) and r.id = any(p_room_ids)) then
    raise exception 'Invalid chat room selection.' using errcode = '22023';
  end if;
  if array(select x from unnest(p_room_ids) x order by x) is distinct from
    array(select r.id from private.field_chat_rooms r
      where (r.team_id, r.event_id) = (p_team_id, p_event_id)
        and r.archived_at is null and private.customer_portal_chat_room_active(r) order by r.id) then
    raise exception 'Chat rooms changed. Refresh before reordering.' using errcode = 'PT409';
  end if;
  update private.field_chat_rooms r set sort_order = (ord.pos - 1)::integer, updated_at = clock_timestamp()
    from unnest(p_room_ids) with ordinality ord(id, pos)
    where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, ord.id);
  return private.list_event_field_chat_rooms(p_team_id, p_event_id, false);
end;
$$;

-- Legacy naming and venue entry points retain optimistic retries.
create or replace function private.set_field_chat_room_name(p_team_id uuid,p_event_id uuid,p_room_id uuid,
  p_name text,p_expected_name text,p_expected_user_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid:=private.member_actor();
  v_room private.field_chat_rooms%rowtype;
  v_name text:=nullif(btrim(p_name,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),'');
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can edit chat room names.' using errcode='42501';
  end if;
  select r.* into v_room from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_room_id) and r.kind in ('day','venue','custom') and r.archived_at is null
      and private.can_access_field_chat_room(p_team_id,p_event_id,r.id,v_actor) for update;
  if not found then
    raise exception 'This chat room cannot be edited.' using errcode='42501';
  end if;
  if (v_room.kind='custom' and v_room.hall_id is null and v_name is null)
    or length(v_name)>80 or v_name collate "C" ~ U&'[\0001-\001F\007F-\009F]' then
    raise exception 'Invalid chat room name.' using errcode='22023';
  end if;
  if v_room.custom_name is distinct from v_name then
    if v_room.custom_name is distinct from p_expected_name then
      raise exception 'The chat room name changed.' using errcode='PT409';
    end if;
    update private.field_chat_rooms r set custom_name=v_name, updated_at=clock_timestamp()
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_room_id) returning r.* into v_room;
  end if;
  return private.field_chat_room_json(v_room,(select v.name from public.venues v
    where (v.team_id,v.id)=(v_room.team_id,v_room.venue_id)));
end;
$$;

create or replace function private.create_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,p_venue_id uuid,p_expected_user_id uuid)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid:=private.member_actor();
  v_room uuid;
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can create venue chat rooms.' using errcode='42501';
  end if;
  if p_event_day is null or not private.field_chat_venue_in_day(p_team_id,p_event_id,p_event_day,p_venue_id) then
    raise exception 'Choose a venue configured for this activity day.' using errcode='22023';
  end if;
  if not exists (select 1 from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.kind,r.event_day,r.venue_id)=(p_team_id,p_event_id,'venue',p_event_day,p_venue_id)
      and r.archived_at is null) and (select count(*) from private.field_chat_rooms r
      where (r.team_id,r.event_id)=(p_team_id,p_event_id) and r.archived_at is null) >= 100 then
    raise exception 'An activity can have at most 100 active chat rooms.' using errcode = '23514';
  end if;
  insert into private.field_chat_rooms(team_id,event_id,kind,event_day,venue_id)
    values (p_team_id,p_event_id,'venue',p_event_day,p_venue_id) on conflict do nothing;
  select r.id into strict v_room from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.kind,r.event_day,r.venue_id)=(p_team_id,p_event_id,'venue',p_event_day,p_venue_id) and r.archived_at is null;
  return v_room;
end;
$$;

create or replace function private.create_named_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,
  p_venue_id uuid,p_name text,p_expected_user_id uuid)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid:=private.member_actor();
  v_room private.field_chat_rooms%rowtype;
  v_name text:=nullif(btrim(p_name,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),'');
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can create venue chat rooms.' using errcode='42501';
  end if;
  if p_event_day is null or not private.field_chat_venue_in_day(p_team_id,p_event_id,p_event_day,p_venue_id) then
    raise exception 'Choose a venue configured for this activity day.' using errcode='22023';
  end if;
  if v_name is null or length(v_name)>80 or v_name collate "C" ~ U&'[\0001-\001F\007F-\009F]' then
    raise exception 'A chat room name of 1 to 80 characters is required.' using errcode='22023';
  end if;
  if not exists (select 1 from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.kind,r.event_day,r.venue_id)=(p_team_id,p_event_id,'venue',p_event_day,p_venue_id)
      and r.archived_at is null) and (select count(*) from private.field_chat_rooms r
      where (r.team_id,r.event_id)=(p_team_id,p_event_id) and r.archived_at is null) >= 100 then
    raise exception 'An activity can have at most 100 active chat rooms.' using errcode = '23514';
  end if;
  insert into private.field_chat_rooms(team_id,event_id,kind,event_day,venue_id,custom_name)
    values(p_team_id,p_event_id,'venue',p_event_day,p_venue_id,v_name) on conflict do nothing;
  select r.* into strict v_room from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.kind,r.event_day,r.venue_id)=(p_team_id,p_event_id,'venue',p_event_day,p_venue_id) and r.archived_at is null
    for update;
  -- An uncertain result can be retried, but creating must never rename an existing room.
  if v_room.custom_name is distinct from v_name then
    raise exception 'The venue chat room already exists with a different name.' using errcode='PT409';
  end if;
  return v_room.id;
end;
$$;

create or replace function public.list_field_chat_rooms(p_team_id uuid, p_event_id uuid, p_event_day date)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.list_field_chat_rooms(p_team_id, p_event_id, p_event_day);
$$;

create or replace function public.list_event_field_chat_rooms(
  p_team_id uuid, p_event_id uuid, p_include_archived boolean default false
)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.list_event_field_chat_rooms(p_team_id, p_event_id, p_include_archived);
$$;

create or replace function public.create_field_chat_room(
  p_team_id uuid, p_event_id uuid, p_name text, p_hall_id uuid default null,
  p_event_day date default null, p_sort_order integer default null
)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.create_field_chat_room(p_team_id, p_event_id, p_name, p_hall_id, p_event_day, p_sort_order);
$$;

create or replace function public.update_field_chat_room(
  p_team_id uuid, p_event_id uuid, p_room_id uuid, p_name text default null,
  p_hall_id uuid default null, p_clear_hall boolean default false,
  p_event_day date default null, p_clear_event_day boolean default false,
  p_sort_order integer default null, p_archived boolean default null,
  p_expected_updated_at timestamptz default null
)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.update_field_chat_room(p_team_id, p_event_id, p_room_id, p_name, p_hall_id,
    p_clear_hall, p_event_day, p_clear_event_day, p_sort_order, p_archived, p_expected_updated_at);
$$;

create or replace function public.reorder_field_chat_rooms(
  p_team_id uuid, p_event_id uuid, p_room_ids uuid[]
)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.reorder_field_chat_rooms(p_team_id, p_event_id, p_room_ids);
$$;

create or replace function public.set_field_chat_room_name(p_team_id uuid,p_event_id uuid,p_room_id uuid,
  p_name text,p_expected_name text,p_expected_user_id uuid)
returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.set_field_chat_room_name(p_team_id, p_event_id, p_room_id, p_name, p_expected_name, p_expected_user_id);
$$;

create or replace function public.create_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,p_venue_id uuid,p_expected_user_id uuid)
returns uuid language sql volatile security invoker set search_path = '' as $$
  select private.create_field_chat_venue_room(p_team_id, p_event_id, p_event_day, p_venue_id, p_expected_user_id);
$$;

create or replace function public.create_named_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,
  p_venue_id uuid,p_name text,p_expected_user_id uuid)
returns uuid language sql volatile security invoker set search_path = '' as $$
  select private.create_named_field_chat_venue_room(p_team_id, p_event_id, p_event_day, p_venue_id, p_name, p_expected_user_id);
$$;

revoke all on function
  private.guard_field_chat_custom_name(),
  private.preserve_orphaned_hall_chat_rooms(),
  private.field_chat_hall_in_event(uuid, uuid, uuid, date),
  private.can_access_field_chat_room(uuid, uuid, uuid, uuid),
  private.customer_portal_chat_room_active(private.field_chat_rooms),
  private.field_chat_room_json(private.field_chat_rooms, text, text, text),
  private.field_chat_room_json(private.field_chat_rooms, text),
  private.check_field_chat_room_slot(private.field_chat_rooms, boolean),
  private.field_chat_room_hall_days(uuid, uuid, uuid, uuid),
  private.field_chat_venue_marked(uuid, uuid, uuid, uuid, uuid),
  private.write_field_location_mark(uuid, uuid, uuid, uuid, uuid, uuid, uuid),
  private.write_field_chat_room_message_with_marks(uuid, uuid, uuid, uuid, uuid, text, text, uuid, text[], uuid[], boolean, uuid, uuid[], boolean, jsonb),
  private.field_push_candidates(uuid, text, uuid, uuid, uuid),
  private.list_field_chat_rooms(uuid, uuid, date),
  public.list_field_chat_rooms(uuid, uuid, date),
  private.list_event_field_chat_rooms(uuid, uuid, boolean),
  public.list_event_field_chat_rooms(uuid, uuid, boolean),
  private.create_field_chat_room(uuid, uuid, text, uuid, date, integer),
  public.create_field_chat_room(uuid, uuid, text, uuid, date, integer),
  private.update_field_chat_room(uuid, uuid, uuid, text, uuid, boolean, date, boolean, integer, boolean, timestamptz),
  public.update_field_chat_room(uuid, uuid, uuid, text, uuid, boolean, date, boolean, integer, boolean, timestamptz),
  private.reorder_field_chat_rooms(uuid, uuid, uuid[]),
  public.reorder_field_chat_rooms(uuid, uuid, uuid[]),
  private.set_field_chat_room_name(uuid, uuid, uuid, text, text, uuid),
  public.set_field_chat_room_name(uuid, uuid, uuid, text, text, uuid),
  private.create_field_chat_venue_room(uuid, uuid, date, uuid, uuid),
  public.create_field_chat_venue_room(uuid, uuid, date, uuid, uuid),
  private.create_named_field_chat_venue_room(uuid, uuid, date, uuid, text, uuid),
  public.create_named_field_chat_venue_room(uuid, uuid, date, uuid, text, uuid)
  from public, anon, authenticated, service_role;

grant execute on function
  private.list_field_chat_rooms(uuid, uuid, date),
  public.list_field_chat_rooms(uuid, uuid, date),
  private.list_event_field_chat_rooms(uuid, uuid, boolean),
  public.list_event_field_chat_rooms(uuid, uuid, boolean),
  private.create_field_chat_room(uuid, uuid, text, uuid, date, integer),
  public.create_field_chat_room(uuid, uuid, text, uuid, date, integer),
  private.update_field_chat_room(uuid, uuid, uuid, text, uuid, boolean, date, boolean, integer, boolean, timestamptz),
  public.update_field_chat_room(uuid, uuid, uuid, text, uuid, boolean, date, boolean, integer, boolean, timestamptz),
  private.reorder_field_chat_rooms(uuid, uuid, uuid[]),
  public.reorder_field_chat_rooms(uuid, uuid, uuid[]),
  private.set_field_chat_room_name(uuid, uuid, uuid, text, text, uuid),
  public.set_field_chat_room_name(uuid, uuid, uuid, text, text, uuid),
  private.create_field_chat_venue_room(uuid, uuid, date, uuid, uuid),
  public.create_field_chat_venue_room(uuid, uuid, date, uuid, uuid),
  private.create_named_field_chat_venue_room(uuid, uuid, date, uuid, text, uuid),
  public.create_named_field_chat_venue_room(uuid, uuid, date, uuid, text, uuid)
  to authenticated;

notify pgrst, 'reload schema';
commit;
