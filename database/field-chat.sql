-- Event chat is additive. Members can read their event and send through a
-- transaction that checks live membership, task references and private images.
begin;

create table public.field_chat_messages (
  team_id uuid not null,
  event_id uuid not null,
  id uuid not null,
  sequence bigint generated always as identity,
  author_id uuid not null,
  author_name text not null,
  kind text not null check (kind in ('message','rescue')),
  body text not null check (length(body)<=3000),
  task_id uuid,
  task_label text,
  image_paths text[] not null default '{}' check (cardinality(image_paths)<=3),
  mention_labels text[] not null default '{}',
  mention_venue_id uuid,
  payload_hash text not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key (team_id,event_id,id),
  unique (team_id,event_id,sequence),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,author_id) references public.team_members(team_id,user_id),
  foreign key (team_id,event_id,task_id) references public.booth_tasks(team_id,event_id,id),
  foreign key (team_id,mention_venue_id) references public.venues(team_id,id),
  check (body<>'' or task_id is not null or cardinality(image_paths)>0)
);
create index field_chat_author_idx on public.field_chat_messages(team_id,author_id);
create index field_chat_task_idx on public.field_chat_messages(team_id,event_id,task_id) where task_id is not null;
create index field_chat_venue_idx on public.field_chat_messages(team_id,mention_venue_id) where mention_venue_id is not null;
alter table public.field_chat_messages enable row level security;
revoke all on public.field_chat_messages from public,anon,authenticated;
grant select on public.field_chat_messages to authenticated;
create policy field_chat_event_read on public.field_chat_messages for select to authenticated
  using ((select auth.jwt())->'is_anonymous'='false'::jsonb and private.can_read_event(team_id,event_id));
create trigger field_chat_messages_immutable before update or delete on public.field_chat_messages
  for each row execute function private.reject_mutation();

create table private.field_chat_mentions (
  team_id uuid not null,
  event_id uuid not null,
  message_id uuid not null,
  user_id uuid not null,
  primary key (team_id,event_id,message_id,user_id),
  foreign key (team_id,event_id,message_id) references public.field_chat_messages(team_id,event_id,id),
  foreign key (team_id,user_id) references public.team_members(team_id,user_id)
);
create index field_chat_mention_user_idx on private.field_chat_mentions(team_id,user_id);
alter table private.field_chat_mentions enable row level security;
revoke all on private.field_chat_mentions from public,anon,authenticated;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('stallrun-field-chat','stallrun-field-chat',false,8388608,array['image/jpeg','image/png','image/webp','image/gif']);

create function private.field_chat_image_path(p_path text) returns boolean
language sql immutable security invoker set search_path='' as $$
  select coalesce(p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){4}[1-3]-[0-9a-f]{64}\.(jpg|png|webp|gif)$',false)
$$;

create function private.can_access_field_chat_image(p_path text,p_upload boolean)
returns boolean language sql stable security invoker set search_path='' as $$
  select case when private.field_chat_image_path(p_path)
    and (select auth.jwt())->'is_anonymous'='false'::jsonb
  then private.can_read_event(split_part(p_path,'/',1)::uuid,split_part(p_path,'/',2)::uuid)
    and (case when p_upload then split_part(p_path,'/',3)=(select auth.uid())::text
      else exists(select 1 from public.field_chat_messages m
        where m.team_id=split_part(p_path,'/',1)::uuid and m.event_id=split_part(p_path,'/',2)::uuid
          and m.id=split_part(p_path,'/',4)::uuid and p_path=any(m.image_paths))
      end)
  else false end
$$;

create policy field_chat_image_upload on storage.objects for insert to authenticated
  with check (bucket_id='stallrun-field-chat' and owner_id=(select auth.uid())::text
    and private.can_access_field_chat_image(name,true));
create policy field_chat_image_read on storage.objects for select to authenticated
  using (bucket_id='stallrun-field-chat' and private.can_access_field_chat_image(name,false));

-- The venue-presence migration may be applied separately. The optional helper
-- reads the member's latest explicitly marked venue in the current activity.
create function private.field_chat_venue_users(p_team uuid,p_event uuid,p_venue uuid) returns uuid[]
language plpgsql stable security invoker set search_path='' as $$
begin
  if p_venue is null or to_regprocedure('private.field_venue_members(uuid,uuid,uuid)') is null then
    return array[]::uuid[];
  end if;
  return coalesce(private.field_venue_members(p_team,p_event,p_venue),array[]::uuid[]);
end;
$$;

create function private.field_chat_message_json(m public.field_chat_messages,p_actor uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'id',m.id,'sequence',m.sequence::text,'authorId',m.author_id,'authorName',m.author_name,
    'body',m.body,'kind',m.kind,'taskId',m.task_id,'taskLabel',m.task_label,
    'images',m.image_paths,'mentionLabels',m.mention_labels,'createdAt',m.created_at,
    'mentioned',m.author_id<>p_actor and (
      exists(select 1 from private.field_chat_mentions n
        where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,p_actor))
      or p_actor=any(private.field_chat_venue_users(m.team_id,m.event_id,m.mention_venue_id))
    )
  )
$$;

create function private.list_field_chat(
  p_team_id uuid,p_event_id uuid,p_after bigint,p_before bigint
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_messages jsonb;
begin
  if not coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canRead')::boolean,false) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  if p_after is not null and p_before is not null then
    raise exception 'Choose one chat cursor.' using errcode='22023';
  end if;
  if p_after is not null then
    select coalesce(jsonb_agg(private.field_chat_message_json(m,v_actor) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=p_team_id and event_id=p_event_id and sequence>p_after
      order by sequence limit 50
    ) m;
  else
    select coalesce(jsonb_agg(private.field_chat_message_json(m,v_actor) order by m.sequence),'[]'::jsonb)
    into v_messages from (
      select * from public.field_chat_messages
      where team_id=p_team_id and event_id=p_event_id and (p_before is null or sequence<p_before)
      order by sequence desc limit 50
    ) m;
  end if;
  return v_messages;
end;
$$;

create function private.send_field_chat_message(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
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
  v_venue_users uuid[];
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
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canRead')::boolean,false) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_kind,v_body,p_task_id,v_images,v_users,v_all,p_mention_venue_id)::text,'UTF8')),'hex');
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.author_id<>v_actor or v_existing.payload_hash<>v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.field_chat_message_json(v_existing,v_actor);
  end if;
  if p_task_id is not null then
    select b.normalized_booth_code||' · '||r.item_name into v_label
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,p_task_id);
    if not found then raise exception 'The task does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if p_mention_venue_id is not null then
    select v.name into v_venue_name from public.venues v
    where (v.team_id,v.id)=(p_team_id,p_mention_venue_id)
      and exists(select 1 from public.halls h join public.event_maps m
        on m.team_id=h.team_id and m.hall_id=h.id
        where h.team_id=p_team_id and h.venue_id=v.id and m.event_id=p_event_id);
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
      or split_part(v_path,'/',4)<>p_operation_id::text
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-field-chat' and o.name=v_path and o.owner_id=v_actor::text) then
      raise exception 'The image upload is unavailable.' using errcode='22023';
    end if;
  end loop;
  if exists(select 1 from unnest(v_users) u(id)
    where not exists(select 1 from public.event_members em join public.team_members tm
      on (tm.team_id,tm.user_id)=(em.team_id,em.user_id)
      where (em.team_id,em.event_id,em.user_id)=(p_team_id,p_event_id,u.id)
        and em.status='active' and tm.status='active')) then
    raise exception 'A mentioned member is unavailable.' using errcode='22023';
  end if;
  select display_name into strict v_name from public.team_members where (team_id,user_id)=(p_team_id,v_actor);
  select coalesce(array_agg(tm.display_name order by tm.user_id),array[]::text[]) into v_labels
    from public.team_members tm where tm.team_id=p_team_id and tm.user_id=any(v_users);
  if v_all then v_labels:=array_prepend('全体成员',v_labels); end if;
  if v_venue_name is not null then v_labels:=array_append(v_labels,v_venue_name); end if;
  v_venue_users:=private.field_chat_venue_users(p_team_id,p_event_id,p_mention_venue_id);
  insert into public.field_chat_messages (
    team_id,event_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash
  ) values (p_team_id,p_event_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash)
  returning * into v_existing;
  insert into private.field_chat_mentions(team_id,event_id,message_id,user_id)
    select p_team_id,p_event_id,p_operation_id,em.user_id
    from public.event_members em join public.team_members tm on (tm.team_id,tm.user_id)=(em.team_id,em.user_id)
    where (em.team_id,em.event_id)=(p_team_id,p_event_id) and em.status='active' and tm.status='active' and em.user_id<>v_actor
      and (v_all or em.user_id=any(v_users) or em.user_id=any(v_venue_users));
  return private.field_chat_message_json(v_existing,v_actor);
end;
$$;

create function public.list_field_chat(p_team_id uuid,p_event_id uuid,p_after bigint default null,p_before bigint default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat(p_team_id,p_event_id,p_after,p_before)
$$;
create function public.send_field_chat_message(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.send_field_chat_message(p_team_id,p_event_id,p_operation_id,p_expected_user,p_kind,p_body,
    p_task_id,p_images,p_mention_users,p_mention_all,p_mention_venue_id)
$$;

revoke all on function private.field_chat_image_path(text),private.can_access_field_chat_image(text,boolean),
  private.field_chat_venue_users(uuid,uuid,uuid),private.field_chat_message_json(public.field_chat_messages,uuid),
  private.list_field_chat(uuid,uuid,bigint,bigint),public.list_field_chat(uuid,uuid,bigint,bigint),
  private.send_field_chat_message(uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  public.send_field_chat_message(uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid)
from public,anon,authenticated;
grant execute on function private.field_chat_image_path(text),private.can_access_field_chat_image(text,boolean),
  private.list_field_chat(uuid,uuid,bigint,bigint),public.list_field_chat(uuid,uuid,bigint,bigint),
  private.send_field_chat_message(uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid),
  public.send_field_chat_message(uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid)
to authenticated;

do $$
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime' and not puballtables)
    and not exists(select 1 from pg_publication_tables where pubname='supabase_realtime'
      and schemaname='public' and tablename='field_chat_messages') then
    alter publication supabase_realtime add table public.field_chat_messages;
  end if;
end
$$;

commit;
