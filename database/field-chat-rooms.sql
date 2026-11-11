-- Activity main chat, dated chat, and optional venue rooms within a date.
-- Apply after the activity-day access migration.
begin;

create table private.field_chat_rooms (
  team_id uuid not null,event_id uuid not null,id uuid not null default gen_random_uuid(),
  kind text not null check(kind in ('main','day','venue')),
  event_day date,venue_id uuid,
  primary key(team_id,event_id,id),
  unique nulls not distinct(team_id,event_id,kind,event_day,venue_id),
  foreign key(team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key(team_id,venue_id) references public.venues(team_id,id),
  check ((kind='main' and event_day is null and venue_id is null)
    or (kind='day' and venue_id is null)
    or (kind='venue' and event_day is not null and venue_id is not null))
);
create index field_chat_room_venue on private.field_chat_rooms(team_id,venue_id) where venue_id is not null;
create table private.field_chat_main_grants (
  team_id uuid not null,event_id uuid not null,user_id uuid not null,
  primary key(team_id,event_id,user_id),
  foreign key(team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key(team_id,user_id) references public.team_members(team_id,user_id)
);
create index field_chat_main_grant_user on private.field_chat_main_grants(team_id,user_id);
alter table private.field_chat_rooms enable row level security;
alter table private.field_chat_main_grants enable row level security;
revoke all on private.field_chat_rooms,private.field_chat_main_grants from public,anon,authenticated;

create function private.clear_inactive_field_chat_main_grant() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not private.has_day_event_access(old.team_id,old.event_id,old.user_id)
    and not private.has_full_event_access(old.team_id,old.event_id,old.user_id) then
    delete from private.field_chat_main_grants g
    where (g.team_id,g.event_id,g.user_id)=(old.team_id,old.event_id,old.user_id);
  end if;
  return old;
end;
$$;
create trigger field_chat_clear_inactive_main_grant
  after update of active or delete on private.event_day_members
  for each row when (old.active) execute function private.clear_inactive_field_chat_main_grant();

insert into private.field_chat_rooms(team_id,event_id,kind)
select team_id,id,'main' from public.events;
insert into private.field_chat_rooms(team_id,event_id,kind,event_day)
select e.team_id,e.id,'day',d.day from public.events e left join public.event_days d
  on (d.team_id,d.event_id)=(e.team_id,e.id);

create function private.create_default_field_chat_rooms() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='events' then
    insert into private.field_chat_rooms(team_id,event_id,kind)
      values (new.team_id,new.id,'main'),(new.team_id,new.id,'day');
  else
    -- On the first schedule assignment, keep the undated room's identity and messages.
    if new.day=(select min(d.day) from public.event_days d where (d.team_id,d.event_id)=(new.team_id,new.event_id)) then
      update private.field_chat_rooms r set event_day=new.day
      where (r.team_id,r.event_id,r.kind)=(new.team_id,new.event_id,'day') and r.event_day is null
        and not exists(select 1 from private.field_chat_rooms prior
          where (prior.team_id,prior.event_id,prior.kind,prior.event_day)=(new.team_id,new.event_id,'day',new.day));
    end if;
    insert into private.field_chat_rooms(team_id,event_id,kind,event_day) values (new.team_id,new.event_id,'day',new.day)
      on conflict do nothing;
  end if;
  return new;
end;
$$;
create trigger field_chat_rooms_after_event after insert on public.events
  for each row execute function private.create_default_field_chat_rooms();
create trigger field_chat_rooms_after_day after insert on public.event_days
  for each row execute function private.create_default_field_chat_rooms();

-- Removed calendar days keep their history in case the date is restored.
create function private.restore_undated_field_chat_room() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if not exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(old.team_id,old.event_id)) then
    insert into private.field_chat_rooms(team_id,event_id,kind) values (old.team_id,old.event_id,'day')
      on conflict do nothing;
  end if;
  return old;
end;
$$;
create trigger field_chat_rooms_after_day_removed after delete on public.event_days
  for each row execute function private.restore_undated_field_chat_room();

alter table public.field_chat_messages add column room_id uuid;
alter table public.field_chat_messages disable trigger field_chat_messages_immutable;
update public.field_chat_messages m set room_id=r.id
from private.field_chat_rooms r where (r.team_id,r.event_id,r.kind)=(m.team_id,m.event_id,'main');
alter table public.field_chat_messages enable trigger field_chat_messages_immutable;
alter table public.field_chat_messages alter column room_id set not null,
  add foreign key(team_id,event_id,room_id) references private.field_chat_rooms(team_id,event_id,id);
create index field_chat_room_sequence on public.field_chat_messages(team_id,event_id,room_id,sequence desc);

create function private.can_access_field_chat_room(t uuid,e uuid,r uuid,u uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.field_chat_rooms room
    where (room.team_id,room.event_id,room.id)=(t,e,r) and case
      when room.kind='main' then private.has_full_event_access(t,e,u) or
        (private.has_day_event_access(t,e,u) and exists(select 1 from private.field_chat_main_grants g
          where (g.team_id,g.event_id,g.user_id)=(t,e,u)))
      when room.event_day is null then private.has_full_event_access(t,e,u) and not exists(
        select 1 from public.event_days d where (d.team_id,d.event_id)=(t,e))
      else private.can_operate_event_day(t,e,u,room.event_day) and exists(
        select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(t,e,room.event_day))
    end);
$$;

create function private.can_read_field_chat_room(t uuid,e uuid,r uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
    and private.can_access_field_chat_room(t,e,r,(select auth.uid()));
$$;
drop policy field_chat_event_read on public.field_chat_messages;
create policy field_chat_room_read on public.field_chat_messages for select to authenticated
  using (private.can_read_field_chat_room(team_id,event_id,room_id));
-- Realtime subscribers can identify new rows. Structured task details go
-- through the room RPC, which checks the reader's access to the task's date.
revoke select on public.field_chat_messages from authenticated;
grant select (team_id,event_id,id,sequence,author_id,author_name,kind,body,image_paths,mention_labels,
  mention_venue_id,payload_hash,created_at,room_id) on public.field_chat_messages to authenticated;

create or replace function private.field_chat_image_path(p_path text) returns boolean
language sql immutable security invoker set search_path='' as $$
  select coalesce(p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){4,5}[1-3]-[0-9a-f]{64}\.(jpg|png|webp|gif)$',false);
$$;

create or replace function private.can_access_field_chat_image(p_path text,p_upload boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  v_parts text[];
  v_room uuid;
  v_message uuid;
begin
  if not private.field_chat_image_path(p_path)
    or (select auth.jwt())->'is_anonymous' is distinct from 'false'::jsonb then
    return false;
  end if;
  v_parts:=string_to_array(p_path,'/');
  if cardinality(v_parts)=6 then
    v_room:=v_parts[4]::uuid;
    v_message:=v_parts[5]::uuid;
  else
    select r.id into v_room from private.field_chat_rooms r
      where (r.team_id,r.event_id,r.kind)=(v_parts[1]::uuid,v_parts[2]::uuid,'main');
    v_message:=v_parts[4]::uuid;
  end if;
  if not private.can_access_field_chat_room(v_parts[1]::uuid,v_parts[2]::uuid,v_room,(select auth.uid())) then return false; end if;
  if p_upload then return v_parts[3]=(select auth.uid())::text; end if;
  return exists(select 1 from public.field_chat_messages m
    where (m.team_id,m.event_id,m.room_id,m.id)=(v_parts[1]::uuid,v_parts[2]::uuid,v_room,v_message) and p_path=any(m.image_paths));
end;
$$;

create function private.field_chat_venue_marked(t uuid,e uuid,r uuid,v uuid,u uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from private.field_presence p
    join private.field_chat_rooms room on (room.team_id,room.event_id,room.id)=(p.team_id,p.event_id,r)
    where (p.team_id,p.event_id,p.user_id,p.venue_id)=(t,e,u,v)
      and (room.kind='main' or p.event_day is not distinct from room.event_day));
$$;

create function private.field_chat_venue_in_day(t uuid,e uuid,d date,v uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.halls h where (h.team_id,h.venue_id)=(t,v)
    and (exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(t,e,h.id)
      and m.event_day is not distinct from d)
      or exists(select 1 from private.event_map_halls eh where (eh.team_id,eh.event_id,eh.hall_id)=(t,e,h.id)
        and eh.event_day is not distinct from d)));
$$;

create or replace function private.field_chat_message_json(m public.field_chat_messages,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',m.id,'roomId',m.room_id,'sequence',m.sequence::text,'authorId',m.author_id,'authorName',m.author_name,
    'body',m.body,'kind',m.kind,
    'taskId',case when scope.can_read_task then m.task_id end,
    'taskLabel',case when scope.can_read_task then m.task_label end,
    'taskRestricted',not scope.can_read_task,
    'images',m.image_paths,'mentionLabels',m.mention_labels,'createdAt',m.created_at,
    'mentioned',m.author_id<>p_actor and (
      exists(select 1 from private.field_chat_mentions n
        where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,p_actor))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,p_actor)
    )
  )
  from (select m.task_id is null or private.can_operate_event_day(m.team_id,m.event_id,p_actor,
    private.field_task_day(m.team_id,m.event_id,m.task_id)) as can_read_task) scope;
$$;

create function private.list_field_chat_room_messages(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_after bigint,p_before bigint
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_messages jsonb;
begin
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  if p_after is not null and p_before is not null then
    raise exception 'Choose one chat cursor.' using errcode='22023';
  end if;
  if p_after is not null then
    select coalesce(jsonb_agg(private.field_chat_message_json(m,v_actor) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=p_team_id and event_id=p_event_id and room_id=p_room_id and sequence>p_after
      order by sequence limit 50
    ) m;
  else
    select coalesce(jsonb_agg(private.field_chat_message_json(m,v_actor) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=p_team_id and event_id=p_event_id and room_id=p_room_id and (p_before is null or sequence<p_before)
      order by sequence desc limit 50
    ) m;
  end if;
  return v_messages;
end;
$$;

create function private.send_field_chat_room_message(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_body text:=btrim(coalesce(p_body,''));
  v_images text[]:=coalesce(p_images,array[]::text[]);
  v_users uuid[]:=coalesce(p_mention_users,array[]::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false) or p_kind='rescue';
  v_hash text;
  v_path text;
  v_name text;
  v_label text;
  v_venue_name text;
  v_labels text[];
  v_room private.field_chat_rooms%rowtype;
  v_existing public.field_chat_messages%rowtype;
begin
  if p_expected_user is distinct from v_actor then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  if p_operation_id is null or p_team_id is null or p_event_id is null
    or p_kind is null or p_kind not in ('message','rescue') or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40
    or (v_body='' and p_task_id is null and cardinality(v_images)=0)
    or (p_kind='rescue' and v_body='') then
    raise exception 'Provide a valid message, attachment or task.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor] || v_users);
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  select * into strict v_room from private.field_chat_rooms where (team_id,event_id,id)=(p_team_id,p_event_id,p_room_id);
  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_kind,v_body,p_task_id,v_images,v_users,v_all,p_mention_venue_id)::text,'UTF8')),'hex');
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.room_id<>p_room_id or v_existing.author_id<>v_actor or v_existing.payload_hash<>v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.field_chat_message_json(v_existing,v_actor);
  end if;
  if p_task_id is not null then
    select b.normalized_booth_code||' · '||r.item_name into v_label
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,p_task_id)
      and (v_room.kind='main' or m.event_day is not distinct from v_room.event_day)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,m.event_day);
    if not found then raise exception 'The task does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if p_mention_venue_id is not null then
    select v.name into v_venue_name from public.venues v
    where (v.team_id,v.id)=(p_team_id,p_mention_venue_id)
      and exists(select 1 from public.halls h join public.event_maps m
        on m.team_id=h.team_id and m.hall_id=h.id
        where h.team_id=p_team_id and h.venue_id=v.id and m.event_id=p_event_id
          and (v_room.kind='main' or m.event_day is not distinct from v_room.event_day));
    if not found then raise exception 'The venue does not belong to this activity.' using errcode='22023'; end if;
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
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-field-chat' and o.name=v_path and o.owner_id=v_actor::text) then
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
  insert into public.field_chat_messages (
    team_id,event_id,room_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash
  ) values (p_team_id,p_event_id,p_room_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash)
  returning * into v_existing;
  insert into private.field_chat_mentions(team_id,event_id,message_id,user_id)
    select p_team_id,p_event_id,p_operation_id,m.user_id
    from public.team_members m
    where m.team_id=p_team_id and m.status='active' and m.user_id<>v_actor
      and private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,m.user_id)
      and (v_all or m.user_id=any(v_users) or private.field_chat_venue_marked(p_team_id,p_event_id,p_room_id,p_mention_venue_id,m.user_id));
  return private.field_chat_message_json(v_existing,v_actor);
end;
$$;

create function private.list_field_chat_rooms(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_manage boolean:=private.can_manage_event(p_team_id,p_event_id);
begin
  if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day)
    or not exists(select 1 from private.field_chat_rooms room
      where (room.team_id,room.event_id,room.kind)=(p_team_id,p_event_id,'day')
        and room.event_day is not distinct from p_event_day
        and private.can_access_field_chat_room(p_team_id,p_event_id,room.id,v_actor)) then
    raise exception 'This activity day chat is unavailable.' using errcode='42501';
  end if;
  return jsonb_build_object(
    'rooms',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,
      'eventDay',r.event_day,'venueId',r.venue_id,'label',case r.kind
        when 'main' then '主聊天室' when 'day' then '当天聊天室' else v.name end
      ) order by case r.kind when 'day' then 0 when 'venue' then 1 else 2 end,v.name,r.id),'[]'::jsonb)
      from private.field_chat_rooms r left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id)
      where (r.team_id,r.event_id)=(p_team_id,p_event_id)
        and (r.kind='main' or r.event_day is not distinct from p_event_day)
        and private.can_access_field_chat_room(p_team_id,p_event_id,r.id,v_actor)),
    'canManage',v_manage,
    'venueOptions',case when v_manage and p_event_day is not null then
      (select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',v.name) order by v.name,v.id),'[]'::jsonb)
      from public.venues v where v.team_id=p_team_id and private.field_chat_venue_in_day(p_team_id,p_event_id,p_event_day,v.id))
      else '[]'::jsonb end
  );
end;
$$;

create function private.list_field_chat_room_members(p_team_id uuid,p_event_id uuid,p_room_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('userId',tm.user_id,'displayName',tm.display_name)
    order by tm.display_name,tm.user_id),'[]'::jsonb)
    from public.team_members tm where tm.team_id=p_team_id and tm.status='active'
      and private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,tm.user_id));
end;
$$;

create function private.create_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,p_venue_id uuid,p_expected_user_id uuid)
returns uuid language plpgsql volatile security definer set search_path='' as $$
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
  insert into private.field_chat_rooms(team_id,event_id,kind,event_day,venue_id)
    values (p_team_id,p_event_id,'venue',p_event_day,p_venue_id) on conflict do nothing;
  select r.id into strict v_room from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.kind,r.event_day,r.venue_id)=(p_team_id,p_event_id,'venue',p_event_day,p_venue_id);
  return v_room;
end;
$$;

create function private.list_field_chat_main_grants(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can see main chat access.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,'granted',g.user_id is not null)
    order by m.display_name,m.user_id),'[]'::jsonb)
    from public.team_members m left join private.field_chat_main_grants g
      on (g.team_id,g.event_id,g.user_id)=(m.team_id,p_event_id,m.user_id)
    where m.team_id=p_team_id and m.status='active'
      and not private.has_full_event_access(p_team_id,p_event_id,m.user_id)
      and private.has_day_event_access(p_team_id,p_event_id,m.user_id));
end;
$$;

create function private.set_field_chat_main_grant(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_granted boolean,p_expected_user_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor,p_user_id]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can edit main chat access.' using errcode='42501';
  end if;
  if p_user_id is null or p_granted is null or (p_granted and
    (private.has_full_event_access(p_team_id,p_event_id,p_user_id) or not private.has_day_event_access(p_team_id,p_event_id,p_user_id))) then
    raise exception 'Choose an active day-only member.' using errcode='22023';
  end if;
  if p_granted then
    insert into private.field_chat_main_grants(team_id,event_id,user_id)
      values (p_team_id,p_event_id,p_user_id) on conflict do nothing;
  else
    delete from private.field_chat_main_grants g where (g.team_id,g.event_id,g.user_id)=(p_team_id,p_event_id,p_user_id);
  end if;
  return private.list_field_chat_main_grants(p_team_id,p_event_id);
end;
$$;

-- Legacy clients and stored references keep using the activity main room.
create or replace function private.list_field_chat(
  p_team_id uuid,p_event_id uuid,p_after bigint,p_before bigint
) returns jsonb language sql stable security definer set search_path='' as $$
  select private.list_field_chat_room_messages(p_team_id,p_event_id,
    (select id from private.field_chat_rooms where (team_id,event_id,kind)=(p_team_id,p_event_id,'main')),p_after,p_before)
$$;
create or replace function private.send_field_chat_message(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.send_field_chat_room_message(p_team_id,p_event_id,
    (select id from private.field_chat_rooms where (team_id,event_id,kind)=(p_team_id,p_event_id,'main')),
    p_operation_id,p_expected_user,p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id)
$$;

create function public.list_field_chat_rooms(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_rooms(p_team_id,p_event_id,p_event_day)
$$;
create function public.list_field_chat_room_messages(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_after bigint default null,p_before bigint default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_room_messages(p_team_id,p_event_id,p_room_id,p_after,p_before)
$$;
create function public.send_field_chat_room_message(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.send_field_chat_room_message(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id)
$$;
create function public.list_field_chat_room_members(p_team_id uuid,p_event_id uuid,p_room_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_room_members(p_team_id,p_event_id,p_room_id)
$$;
create function public.create_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,p_venue_id uuid,p_expected_user_id uuid)
returns uuid language sql volatile security invoker set search_path='' as $$
  select private.create_field_chat_venue_room(p_team_id,p_event_id,p_event_day,p_venue_id,p_expected_user_id)
$$;
create function public.list_field_chat_main_grants(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_main_grants(p_team_id,p_event_id)
$$;
create function public.set_field_chat_main_grant(p_team_id uuid,p_event_id uuid,p_user_id uuid,p_granted boolean,p_expected_user_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.set_field_chat_main_grant(p_team_id,p_event_id,p_user_id,p_granted,p_expected_user_id)
$$;

revoke all on function
  private.clear_inactive_field_chat_main_grant(),
  private.create_default_field_chat_rooms(),
  private.restore_undated_field_chat_room(),
  private.can_access_field_chat_room(uuid,uuid,uuid,uuid),
  private.field_chat_venue_marked(uuid,uuid,uuid,uuid,uuid),
  private.field_chat_venue_in_day(uuid,uuid,date,uuid),
  private.list_field_chat_rooms(uuid,uuid,date),
  public.list_field_chat_rooms(uuid,uuid,date),
  private.list_field_chat_room_messages(uuid,uuid,uuid,bigint,bigint),
  public.list_field_chat_room_messages(uuid,uuid,uuid,bigint,bigint),
  private.send_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  public.send_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  private.list_field_chat_room_members(uuid,uuid,uuid),
  public.list_field_chat_room_members(uuid,uuid,uuid),
  private.create_field_chat_venue_room(uuid,uuid,date,uuid,uuid),
  public.create_field_chat_venue_room(uuid,uuid,date,uuid,uuid),
  private.list_field_chat_main_grants(uuid,uuid),
  public.list_field_chat_main_grants(uuid,uuid),
  private.set_field_chat_main_grant(uuid,uuid,uuid,boolean,uuid),
  public.set_field_chat_main_grant(uuid,uuid,uuid,boolean,uuid),
  private.can_read_field_chat_room(uuid,uuid,uuid)
from public,anon,authenticated;
grant execute on function
  private.list_field_chat_rooms(uuid,uuid,date),
  public.list_field_chat_rooms(uuid,uuid,date),
  private.list_field_chat_room_messages(uuid,uuid,uuid,bigint,bigint),
  public.list_field_chat_room_messages(uuid,uuid,uuid,bigint,bigint),
  private.send_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  public.send_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  private.list_field_chat_room_members(uuid,uuid,uuid),
  public.list_field_chat_room_members(uuid,uuid,uuid),
  private.create_field_chat_venue_room(uuid,uuid,date,uuid,uuid),
  public.create_field_chat_venue_room(uuid,uuid,date,uuid,uuid),
  private.list_field_chat_main_grants(uuid,uuid),
  public.list_field_chat_main_grants(uuid,uuid),
  private.set_field_chat_main_grant(uuid,uuid,uuid,boolean,uuid),
  public.set_field_chat_main_grant(uuid,uuid,uuid,boolean,uuid),
  private.can_read_field_chat_room(uuid,uuid,uuid)
to authenticated;

create or replace function private.field_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path='' as $$
  select * from private.field_deferral_push_candidates(p_subscription_id,p_kind,p_team_id,p_event_id,p_subject_id)
  union all
  select s.id,'chat'::text,m.team_id,m.event_id,m.id,''::text,
    target_map.id,r.id,
    case when m.kind='rescue' then 'StallRun · 活动救援呼叫' else 'StallRun · 聊天提及' end,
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
  join private.field_push_subscriptions s on s.enrolled_at<=m.created_at and s.user_id<>m.author_id
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(m.team_id,m.event_id,m.task_id)
  left join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join lateral (
    select em.id from public.event_maps em join public.halls h on (h.team_id,h.id)=(em.team_id,em.hall_id)
    where (em.team_id,em.event_id)=(e.team_id,e.id)
      and (r.kind='main' or em.event_day is not distinct from r.event_day)
      and private.can_operate_event_day(e.team_id,e.id,s.user_id,em.event_day)
    order by (em.id is not distinct from b.event_map_id) desc,
      (h.venue_id is not distinct from r.venue_id) desc,em.created_at,em.id limit 1
  ) target_map on true
  where (p_kind is null or p_kind='chat') and (p_subscription_id is null or s.id=p_subscription_id)
    and (p_team_id is null or e.team_id=p_team_id) and (p_event_id is null or e.id=p_event_id)
    and e.status not in ('closed','archived')
    and private.can_access_field_chat_room(r.team_id,r.event_id,r.id,s.user_id)
    and (exists(select 1 from private.field_chat_mentions n
      where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,s.user_id))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,s.user_id));
$$;

commit;
