-- Exact hall marks and chat mentions, with the venue APIs retained for existing clients.
begin;

alter table private.field_presence add column hall_id uuid,
  add foreign key (team_id,hall_id) references public.halls(team_id,id);
create index field_presence_hall_idx on private.field_presence(team_id,hall_id) where hall_id is not null;

-- Each message captures the eligible dates for its hall selections. A grant
-- to activity-wide chat does not extend a single-day member's hall access.
create table private.field_chat_hall_mentions (
  team_id uuid not null,event_id uuid not null,message_id uuid not null,hall_id uuid not null,event_day date,
  unique nulls not distinct(team_id,event_id,message_id,hall_id,event_day),
  foreign key (team_id,event_id,message_id) references public.field_chat_messages(team_id,event_id,id),
  foreign key (team_id,hall_id) references public.halls(team_id,id)
);
create index field_chat_hall_mention_hall_idx on private.field_chat_hall_mentions(team_id,hall_id);
alter table private.field_chat_hall_mentions enable row level security;
revoke all on private.field_chat_hall_mentions from public,anon,authenticated;

create function private.write_field_presence_mark(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date,p_venue_id uuid,p_hall_id uuid,p_legacy boolean
) returns void language plpgsql volatile security invoker set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_venue uuid;
begin
  if v_user is distinct from p_expected_user_id then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if (p_legacy and not private.can_read_event(p_team_id,p_event_id))
    or (not p_legacy and not private.can_operate_event_day(p_team_id,p_event_id,v_user,p_day)) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if p_hall_id is null and p_venue_id is null then
    delete from private.field_presence where (team_id,event_id,user_id)=(p_team_id,p_event_id,v_user);
    return;
  end if;
  if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
    and e.status not in ('closed','archived')) then
    raise exception 'Presence marking is closed for this activity.' using errcode='42501';
  end if;
  select h.venue_id into v_venue from public.event_maps m
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    where (m.team_id,m.event_id)=(p_team_id,p_event_id)
      and (case when p_hall_id is null then h.venue_id=p_venue_id else h.id=p_hall_id end)
      and (p_legacy or m.event_day is not distinct from p_day)
    limit 1;
  if not found then
    raise exception 'Choose a published location for this activity.' using errcode='22023';
  end if;
  insert into private.field_presence (team_id,event_id,user_id,venue_id,hall_id,marked_at,event_day)
    values (p_team_id,p_event_id,v_user,v_venue,p_hall_id,clock_timestamp(),p_day)
    on conflict (team_id,event_id,user_id) do update set venue_id=excluded.venue_id,hall_id=excluded.hall_id,
      marked_at=excluded.marked_at,event_day=excluded.event_day;
end;
$$;

create or replace function private.get_field_day_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  if v_user is distinct from p_expected_user_id or not private.can_view_event_day_people(p_team_id,p_event_id,v_user,p_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'userId',p.user_id,'displayName',m.display_name,'venueId',v.id,'venueName',v.name,
    'hallId',h.id,'hallName',h.name,'markedAt',p.marked_at
  ) order by p.marked_at desc,p.user_id),'[]'::jsonb)
    from private.event_day_participants(p_team_id,p_event_id,p_day) m
    join private.field_presence p on (p.team_id,p.event_id,p.user_id)=(p_team_id,p_event_id,m.user_id)
    join public.venues v on (v.team_id,v.id)=(p.team_id,p.venue_id)
    left join public.halls h on (h.team_id,h.id)=(p.team_id,p.hall_id)
    where p.event_day is not distinct from p_day and exists (
      select 1 from public.event_maps em join public.halls mh on (mh.team_id,mh.id)=(em.team_id,em.hall_id)
      where (em.team_id,em.event_id,mh.venue_id)=(p_team_id,p_event_id,v.id)
        and (p.hall_id is null or em.hall_id=p.hall_id) and em.event_day is not distinct from p_day));
end;
$$;

create or replace function private.save_field_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
begin
  perform private.write_field_presence_mark(p_team_id,p_event_id,p_expected_user_id,null,p_venue_id,null,true);
  return private.get_field_presence(p_team_id,p_event_id,p_expected_user_id);
end;
$$;

create or replace function private.set_field_day_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date,p_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
begin
  perform private.write_field_presence_mark(p_team_id,p_event_id,p_expected_user_id,p_day,p_venue_id,null,false);
  return private.get_field_day_presence(p_team_id,p_event_id,p_expected_user_id,p_day);
end;
$$;

create function private.set_field_day_hall_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date,p_hall_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
begin
  perform private.write_field_presence_mark(p_team_id,p_event_id,p_expected_user_id,p_day,null,p_hall_id,false);
  return private.get_field_day_presence(p_team_id,p_event_id,p_expected_user_id,p_day);
end;
$$;

create function public.set_field_day_hall_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_day date,p_hall_id uuid
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.set_field_day_hall_presence(p_team_id,p_event_id,p_expected_user_id,p_day,p_hall_id);
$$;

create function private.field_chat_room_hall_days(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_user_id uuid)
returns table (hall_id uuid,hall_name text,venue_name text,event_day date)
language sql stable security invoker set search_path='' as $$
  select h.id,h.name,v.name,m.event_day
  from private.field_chat_rooms r
  join public.event_maps m on (m.team_id,m.event_id)=(r.team_id,r.event_id)
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
  where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_room_id)
    and (r.kind='main' or m.event_day is not distinct from r.event_day)
    and private.can_operate_event_day(m.team_id,m.event_id,p_user_id,m.event_day);
$$;

create function private.list_field_chat_room_halls(p_team_id uuid,p_event_id uuid,p_room_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',h.hall_id,'name',h.hall_name,'venueName',h.venue_name)
    order by h.venue_name,h.hall_name,h.hall_id),'[]'::jsonb)
    from (select distinct room.hall_id,room.hall_name,room.venue_name
      from private.field_chat_room_hall_days(p_team_id,p_event_id,p_room_id,v_actor) room) h);
end;
$$;

create function public.list_field_chat_room_halls(p_team_id uuid,p_event_id uuid,p_room_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_room_halls(p_team_id,p_event_id,p_room_id);
$$;

create function private.field_chat_hall_marked(t uuid,e uuid,m uuid,u uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select 1 from private.field_presence p
    join private.field_chat_hall_mentions target on (target.team_id,target.event_id,target.hall_id)=(p.team_id,p.event_id,p.hall_id)
      and target.event_day is not distinct from p.event_day
    where (p.team_id,p.event_id,p.user_id,target.message_id)=(t,e,u,m)
      and private.can_operate_event_day(t,e,u,p.event_day));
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
      or private.field_chat_hall_marked(m.team_id,m.event_id,m.id,p_actor)
    )
  )
  from (select m.task_id is null or private.can_operate_event_day(m.team_id,m.event_id,p_actor,
    private.field_task_day(m.team_id,m.event_id,m.task_id)) as can_read_task) scope;
$$;

create function private.send_field_chat_room_message_with_targets(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[]
) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_body text:=btrim(coalesce(p_body,''));
  v_images text[]:=coalesce(p_images,array[]::text[]);
  v_users uuid[]:=coalesce(p_mention_users,array[]::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false) or p_kind='rescue';
  v_halls uuid[]:=coalesce(p_mention_hall_ids,array[]::uuid[]);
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
  if p_operation_id is null or p_team_id is null or p_event_id is null
    or p_kind is null or p_kind not in ('message','rescue') or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40 or cardinality(v_halls)>40
    or (v_body='' and p_task_id is null and cardinality(v_images)=0)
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
    team_id,event_id,room_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash
  ) values (p_team_id,p_event_id,p_room_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash)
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
  return private.field_chat_message_json(v_existing,v_actor);
end;
$$;

create or replace function private.send_field_chat_room_message(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.send_field_chat_room_message_with_targets(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,
    p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id,null);
$$;

create function private.send_field_chat_room_message_with_halls(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_hall_ids uuid[]
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.send_field_chat_room_message_with_targets(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,
    p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,null,p_mention_hall_ids);
$$;

create function public.send_field_chat_room_message_with_halls(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_hall_ids uuid[]
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.send_field_chat_room_message_with_halls(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,
    p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_hall_ids);
$$;

revoke all on function
  private.write_field_presence_mark(uuid,uuid,uuid,date,uuid,uuid,boolean),
  private.field_chat_room_hall_days(uuid,uuid,uuid,uuid),
  private.field_chat_hall_marked(uuid,uuid,uuid,uuid),
  private.send_field_chat_room_message_with_targets(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[]),
  private.set_field_day_hall_presence(uuid,uuid,uuid,date,uuid),public.set_field_day_hall_presence(uuid,uuid,uuid,date,uuid),
  private.list_field_chat_room_halls(uuid,uuid,uuid),public.list_field_chat_room_halls(uuid,uuid,uuid),
  private.send_field_chat_room_message_with_halls(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid[]),
  public.send_field_chat_room_message_with_halls(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid[])
from public,anon,authenticated;
grant execute on function
  private.set_field_day_hall_presence(uuid,uuid,uuid,date,uuid),public.set_field_day_hall_presence(uuid,uuid,uuid,date,uuid),
  private.list_field_chat_room_halls(uuid,uuid,uuid),public.list_field_chat_room_halls(uuid,uuid,uuid),
  private.send_field_chat_room_message_with_halls(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid[]),
  public.send_field_chat_room_message_with_halls(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid[])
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
  left join private.field_presence mark on (mark.team_id,mark.event_id,mark.user_id)=(m.team_id,m.event_id,s.user_id)
    and private.field_chat_hall_marked(m.team_id,m.event_id,m.id,s.user_id)
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(m.team_id,m.event_id,m.task_id)
  left join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join lateral (
    select em.id from public.event_maps em join public.halls h on (h.team_id,h.id)=(em.team_id,em.hall_id)
    where (em.team_id,em.event_id)=(e.team_id,e.id)
      and (r.kind='main' or em.event_day is not distinct from r.event_day)
      and private.can_operate_event_day(e.team_id,e.id,s.user_id,em.event_day)
    order by (em.id is not distinct from b.event_map_id) desc,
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

notify pgrst,'reload schema';
commit;
