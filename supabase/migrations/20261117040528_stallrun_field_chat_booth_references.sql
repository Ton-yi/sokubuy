-- Booth quotes use a scoped task as their anchor, with the booth code and
-- circle name stored at send time. Existing task quotes and receipts remain valid.
begin;

alter table public.field_chat_messages add column booth_reference boolean not null default false,
  add constraint field_chat_booth_reference_has_task check (not booth_reference or task_id is not null);

create or replace function private.field_chat_message_json(m public.field_chat_messages,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',m.id,'roomId',m.room_id,'sequence',m.sequence::text,'authorId',m.author_id,'authorName',m.author_name,
    'body',m.body,'kind',m.kind,
    'taskId',case when scope.can_read_task then m.task_id end,
    'taskLabel',case when scope.can_read_task then m.task_label end,
    'referenceKind',case when scope.can_read_task and m.booth_reference then 'booth' end,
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

create function private.write_field_chat_room_message(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[],p_booth_reference boolean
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
    team_id,event_id,room_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash,booth_reference
  ) values (p_team_id,p_event_id,p_room_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash,p_booth_reference)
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

-- Keep the existing senders and their exact signatures. Route all sends
-- through the same scoped implementation for images, mentions and replay.
create or replace function private.send_field_chat_room_message_with_targets(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[]
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.write_field_chat_room_message(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,
    p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id,p_mention_hall_ids,false);
$$;

create function private.send_field_chat_room_message_with_booth(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[]
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.write_field_chat_room_message(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,
    p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id,p_mention_hall_ids,true);
$$;

create function public.send_field_chat_room_message_with_booth(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[]
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.send_field_chat_room_message_with_booth(p_team_id,p_event_id,p_room_id,p_operation_id,p_expected_user,
    p_kind,p_body,p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id,p_mention_hall_ids);
$$;

revoke all on function
  private.write_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[],boolean),
  private.send_field_chat_room_message_with_booth(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[]),
  public.send_field_chat_room_message_with_booth(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[])
  from public,anon,authenticated,service_role;
grant execute on function
  private.send_field_chat_room_message_with_booth(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[]),
  public.send_field_chat_room_message_with_booth(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[])
  to authenticated;

notify pgrst,'reload schema';
commit;
