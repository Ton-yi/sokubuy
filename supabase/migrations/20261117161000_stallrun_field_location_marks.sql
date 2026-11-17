-- One location mark drives the map projection, alert and optional chat reference.
begin;

create table public.field_location_marks (
  team_id uuid not null,
  event_id uuid not null,
  id uuid not null,
  sequence bigint generated always as identity,
  event_day date,
  map_id uuid not null,
  hall_id uuid not null,
  hall_name text not null,
  booth_id uuid,
  booth_number text,
  requested_booth_id uuid,
  actor_id uuid not null,
  actor_name text not null,
  message_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  primary key(team_id,event_id,id),
  foreign key(team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key(team_id,event_id,message_id) references public.field_chat_messages(team_id,event_id,id),
  check ((booth_id is null)=(booth_number is null) and (booth_id is null)=(requested_booth_id is null))
);
create index field_location_marks_day_sequence on public.field_location_marks(team_id,event_id,event_day,sequence);
create index field_location_marks_message on public.field_location_marks(team_id,event_id,message_id) where message_id is not null;
alter table public.field_location_marks enable row level security;
revoke all on public.field_location_marks from public,anon,authenticated,service_role;
-- Realtime publishes an invalidation. The RPC supplies the authorized alert and chat anchor.
grant select (team_id,event_id,id) on public.field_location_marks to authenticated;

create function private.can_read_field_location_mark(p_team_id uuid,p_event_id uuid,p_event_day date)
returns boolean language sql stable security definer set search_path='' as $$
  select coalesce((select auth.jwt())->'is_anonymous'='false'::jsonb,false)
    and private.can_operate_event_day(p_team_id,p_event_id,(select auth.uid()),p_event_day);
$$;
create policy field_location_marks_day_read on public.field_location_marks for select to authenticated
  using (private.can_read_field_location_mark(team_id,event_id,event_day));

do $$
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime')
    and not exists(select 1 from pg_publication_tables
      where (pubname,schemaname,tablename)=('supabase_realtime','public','field_location_marks')) then
    alter publication supabase_realtime add table public.field_location_marks;
  end if;
end;
$$;

create function private.field_location_target_json(p_mark public.field_location_marks)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('mapId',p_mark.map_id,'hallId',p_mark.hall_id,'hallName',p_mark.hall_name,
    'boothId',p_mark.booth_id,'boothNumber',p_mark.booth_number);
$$;

create function private.field_location_mark_json(p_mark public.field_location_marks,p_actor uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_location_target_json(p_mark) || jsonb_build_object(
    'id',p_mark.id,'sequence',p_mark.sequence::text,'eventDay',p_mark.event_day,'actorId',p_mark.actor_id,
    'actorName',p_mark.actor_name,'roomId',m.room_id,'messageId',m.id,'messageSequence',m.sequence::text,
    'createdAt',p_mark.created_at)
  from (values (1)) empty_anchor(ignored)
  left join public.field_chat_messages m
    on (m.team_id,m.event_id,m.id)=(p_mark.team_id,p_mark.event_id,p_mark.message_id)
    and private.can_access_field_chat_room(m.team_id,m.event_id,m.room_id,p_actor);
$$;

create function private.field_location_booth(p_team_id uuid,p_event_id uuid,p_map_id uuid,p_booth_id uuid)
returns table(booth_id uuid,booth_number text,anchor_booth_id uuid)
language sql stable security invoker set search_path='' as $$
  select j.id,b.normalized_booth_code||'b',b.id
  from private.task_joined_booths j
  join public.event_booths b on (b.team_id,b.event_id,b.id)=(j.team_id,j.event_id,j.booth_a_id)
  where (j.team_id,j.event_id,j.event_map_id)=(p_team_id,p_event_id,p_map_id)
    and p_booth_id in (j.id,j.booth_a_id,j.booth_b_id)
  union all
  select b.id,b.normalized_booth_code,b.id from public.event_booths b
  where (b.team_id,b.event_id,b.event_map_id,b.id)=(p_team_id,p_event_id,p_map_id,p_booth_id)
    and not exists(select 1 from private.task_joined_booths j
      where (j.team_id,j.event_id,j.event_map_id)=(b.team_id,b.event_id,b.event_map_id) and b.id in (j.booth_a_id,j.booth_b_id));
$$;

create function private.write_field_location_mark(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_map_id uuid,p_booth_id uuid,p_message_id uuid
) returns public.field_location_marks language plpgsql volatile security invoker set search_path='' as $$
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
      and (r.kind='main' or r.event_day is not distinct from v_day)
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

create function private.mark_field_location(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_map_id uuid,p_booth_id uuid
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.field_location_mark_json(
    private.write_field_location_mark(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_map_id,p_booth_id,null),
    p_expected_user_id);
$$;

create function public.mark_field_location(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_map_id uuid,p_booth_id uuid
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.mark_field_location(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_map_id,p_booth_id);
$$;

create function private.list_field_location_marks(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_event_day date,p_after_sequence bigint
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
begin
  if v_actor is distinct from p_expected_user_id or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  if p_after_sequence<0 then
    raise exception 'Provide a nonnegative mark cursor.' using errcode='22023';
  end if;
  if p_after_sequence is null then
    return (select coalesce(jsonb_agg(private.field_location_mark_json(m,v_actor) order by m.sequence),'[]'::jsonb)
      from (select * from public.field_location_marks m
        where (m.team_id,m.event_id)=(p_team_id,p_event_id) and m.event_day is not distinct from p_event_day
        order by m.sequence desc limit 100) m);
  end if;
  return (select coalesce(jsonb_agg(private.field_location_mark_json(m,v_actor) order by m.sequence),'[]'::jsonb)
    from (select * from public.field_location_marks m
      where (m.team_id,m.event_id)=(p_team_id,p_event_id) and m.event_day is not distinct from p_event_day
        and m.sequence>p_after_sequence
      order by m.sequence limit 100) m);
end;
$$;

create function public.list_field_location_marks(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_event_day date,p_after_sequence bigint
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_location_marks(p_team_id,p_event_id,p_expected_user_id,p_event_day,p_after_sequence);
$$;

-- A submitted location mark can be the sole content of a chat message.
alter table public.field_chat_messages drop constraint field_chat_messages_check,
  add column location_mark boolean not null default false,
  add constraint field_chat_nonempty_content check (body<>'' or task_id is not null or cardinality(image_paths)>0 or location_mark);

create or replace function private.field_chat_message_json(m public.field_chat_messages,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',m.id,'roomId',m.room_id,'sequence',m.sequence::text,'authorId',m.author_id,'authorName',m.author_name,
    'body',m.body,'kind',m.kind,
    'taskId',case when scope.can_read_task then m.task_id end,
    'taskLabel',case when scope.can_read_task then m.task_label end,
    'referenceKind',case when scope.can_read_task and m.booth_reference then 'booth' end,
    'taskRestricted',not scope.can_read_task,
    'mark',marks.targets->0,'marks',coalesce(marks.targets,'[]'::jsonb),
    'images',m.image_paths,'mentionLabels',m.mention_labels,'createdAt',m.created_at,
    'mentioned',m.author_id<>p_actor and (
      exists(select 1 from private.field_chat_mentions n
        where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,p_actor))
      or private.field_chat_venue_marked(m.team_id,m.event_id,m.room_id,m.mention_venue_id,p_actor)
      or private.field_chat_hall_marked(m.team_id,m.event_id,m.id,p_actor)
    )
  )
  from (select m.task_id is null or private.can_operate_event_day(m.team_id,m.event_id,p_actor,
    private.field_task_day(m.team_id,m.event_id,m.task_id)) as can_read_task) scope
  cross join lateral (
    select jsonb_agg(private.field_location_target_json(f) order by f.sequence) as targets
    from public.field_location_marks f
    where m.location_mark and (f.team_id,f.event_id,f.message_id)=(m.team_id,m.event_id,m.id)
      and private.can_operate_event_day(f.team_id,f.event_id,p_actor,f.event_day)
  ) marks;
$$;

create function private.write_field_chat_room_message_with_marks(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[],p_booth_reference boolean,p_mark_targets jsonb
) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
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
  -- Historical task and plain-message retries keep their original hashes.
  if p_booth_reference then v_payload:=v_payload||jsonb_build_array('booth'::text); end if;
  if v_is_mark then v_payload:=v_payload||jsonb_build_array('location-mark'::text,v_mark_targets); end if;
  v_hash:=encode(sha256(convert_to(v_payload::text,'UTF8')),'hex');
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.room_id<>p_room_id or v_existing.author_id<>v_actor or v_existing.payload_hash<>v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.field_chat_message_json(v_existing,v_actor);
  end if;
  if p_task_id is not null then
    select case when p_booth_reference then concat_ws(' · ',l.booth_code,circle.booth_name)
      else l.booth_code||' · '||r.item_name end into v_label
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    left join private.activity_booth_circles circle on p_booth_reference
      and (circle.team_id,circle.event_id,circle.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,p_task_id) and l.archived_at is null
      and (v_room.kind='main' or l.event_day is not distinct from v_room.event_day)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day);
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
    -- Several references can point to one message. Joined booth aliases count as one location.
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
$$;

-- Keep the existing senders and their exact signatures. Route all sends
-- through the same scoped implementation for images, mentions and replay.
-- Older callers keep their signatures and idempotency keys.
create or replace function private.write_field_chat_room_message(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[],p_booth_reference boolean
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.write_field_chat_room_message_with_marks(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,
    p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id,p_mention_hall_ids,p_booth_reference,'[]'::jsonb);
$$;

create function private.send_field_chat_room_message_with_mark(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[],
  p_mark_targets jsonb,p_mark_map_id uuid,p_mark_booth_id uuid,p_booth_reference boolean
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_targets jsonb:=p_mark_targets;
begin
  if jsonb_typeof(p_mark_targets) is distinct from 'array' or (p_mark_map_id is null and p_mark_booth_id is not null) then
    raise exception 'Choose locations to mark.' using errcode='22023';
  end if;
  if p_mark_map_id is not null then
    v_targets:=jsonb_build_array(jsonb_build_object('mapId',p_mark_map_id,'boothId',p_mark_booth_id))||v_targets;
  end if;
  if jsonb_array_length(v_targets)=0 then
    raise exception 'Choose locations to mark.' using errcode='22023';
  end if;
  return private.write_field_chat_room_message_with_marks(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,
    p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id,p_mention_hall_ids,p_booth_reference,v_targets);
end;
$$;

create function public.send_field_chat_room_message_with_mark(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[],
  p_mark_targets jsonb default '[]'::jsonb,p_mark_map_id uuid default null,p_mark_booth_id uuid default null,p_booth_reference boolean default false
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.send_field_chat_room_message_with_mark(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,
    p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id,p_mention_hall_ids,p_mark_targets,
    p_mark_map_id,p_mark_booth_id,p_booth_reference);
$$;

create or replace function private.list_field_chat_booths(p_team_id uuid,p_event_id uuid,p_after uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_full_access boolean:=private.has_full_event_access(p_team_id,p_event_id,v_actor);
  v_page_size constant integer:=1000;
  v_result jsonb;
begin
  if not v_full_access and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;

  -- Restrict maps first so the cursor and neighboring rows cannot expose other dates.
  with maps as materialized (
    select m.id,m.event_day,h.id hall_id,h.name hall_name
    from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    where (m.team_id,m.event_id)=(p_team_id,p_event_id)
      and (v_full_access or private.can_operate_event_day(p_team_id,p_event_id,v_actor,m.event_day))
  ), page as materialized (
    select b.id,b.normalized_booth_code code,m.id map_id,m.event_day,m.hall_id,m.hall_name,j.id joined_id,
      other.normalized_booth_code other_code
    from maps m
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,m.id)
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id,j.booth_a_id)=(p_team_id,p_event_id,m.id,b.id)
    left join public.event_booths other on (other.team_id,other.event_id,other.event_map_id,other.id)=(p_team_id,p_event_id,m.id,j.booth_b_id)
    where (p_after is null or b.id>p_after) and not exists (
      select 1 from private.task_joined_booths pair
      where (pair.team_id,pair.event_id,pair.event_map_id,pair.booth_b_id)=(p_team_id,p_event_id,m.id,b.id))
    order by b.id limit v_page_size+1
  ), batch as materialized (
    select * from page order by id limit v_page_size
  )
  select jsonb_build_object(
    'booths',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'code',case when batch.other_code is null then batch.code else batch.code||'b' end,
        'mapId',batch.map_id,'hallId',batch.hall_id,'hallName',batch.hall_name,'name',c.booth_name,
        'boothId',coalesce(batch.joined_id,batch.id),
        'aliases',case when batch.other_code is not null then jsonb_build_array(batch.code,batch.other_code) end
      ))||jsonb_build_object('eventDay',batch.event_day) order by batch.id)
      from batch left join private.activity_booth_circles c
        on (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,batch.id)
        and c.joined_booth_id is not distinct from batch.joined_id),'[]'::jsonb),
    'next',case when (select count(*) from page)>v_page_size then (select id from batch order by id desc limit 1) end
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function
  private.can_read_field_location_mark(uuid,uuid,date),private.field_location_target_json(public.field_location_marks),
  private.field_location_mark_json(public.field_location_marks,uuid),private.field_location_booth(uuid,uuid,uuid,uuid),
  private.write_field_location_mark(uuid,uuid,uuid,uuid,uuid,uuid,uuid),
  private.write_field_chat_room_message_with_marks(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[],boolean,jsonb),
  private.mark_field_location(uuid,uuid,uuid,uuid,uuid,uuid),public.mark_field_location(uuid,uuid,uuid,uuid,uuid,uuid),
  private.list_field_location_marks(uuid,uuid,uuid,date,bigint),public.list_field_location_marks(uuid,uuid,uuid,date,bigint),
  private.send_field_chat_room_message_with_mark(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[],jsonb,uuid,uuid,boolean),
  public.send_field_chat_room_message_with_mark(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[],jsonb,uuid,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function
  private.can_read_field_location_mark(uuid,uuid,date),
  private.mark_field_location(uuid,uuid,uuid,uuid,uuid,uuid),public.mark_field_location(uuid,uuid,uuid,uuid,uuid,uuid),
  private.list_field_location_marks(uuid,uuid,uuid,date,bigint),public.list_field_location_marks(uuid,uuid,uuid,date,bigint),
  private.send_field_chat_room_message_with_mark(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[],jsonb,uuid,uuid,boolean),
  public.send_field_chat_room_message_with_mark(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[],jsonb,uuid,uuid,boolean)
  to authenticated;

notify pgrst,'reload schema';
commit;
