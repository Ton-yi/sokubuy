-- Append task conversations and a private-to-recipient realtime notification feed.
begin;

create table public.field_task_comments (
  team_id uuid not null,
  event_id uuid not null,
  task_id uuid not null,
  id uuid not null,
  author_id uuid not null,
  author_name text not null,
  body text not null check (length(body)<=3000),
  image_paths text[] not null check (cardinality(image_paths)<=3),
  mention_user_ids uuid[] not null check (cardinality(mention_user_ids)<=40),
  mention_all boolean not null,
  mention_hall_ids uuid[] not null check (cardinality(mention_hall_ids)<=40),
  mention_labels text[] not null,
  created_at timestamptz not null,
  edited_at timestamptz,
  version bigint not null default 1 check (version>0),
  primary key (team_id,event_id,id),
  foreign key (team_id,event_id,task_id) references public.booth_tasks(team_id,event_id,id),
  foreign key (team_id,author_id) references public.team_members(team_id,user_id),
  check (body<>'' or cardinality(image_paths)>0)
);
create index field_task_comments_timeline
  on public.field_task_comments(team_id,event_id,task_id,created_at desc,id desc);
create index field_task_comments_author on public.field_task_comments(team_id,author_id);
alter table public.field_task_comments enable row level security;
revoke all on public.field_task_comments from public,anon,authenticated;
grant select on public.field_task_comments to authenticated;
create policy field_task_comment_read on public.field_task_comments for select to authenticated
  using (private.my_field_task_access(team_id,event_id,task_id));

-- Replay retains the exact result even if the author has edited it again.
-- The public receipt only exposes identifiers, not superseded comment content.
create table private.field_task_comment_history (
  team_id uuid not null,
  event_id uuid not null,
  operation_id uuid not null,
  comment_id uuid not null,
  snapshot jsonb not null check (jsonb_typeof(snapshot)='object'),
  primary key (team_id,event_id,operation_id),
  foreign key (team_id,event_id,comment_id) references public.field_task_comments(team_id,event_id,id)
);
create index field_task_comment_history_comment on private.field_task_comment_history(team_id,event_id,comment_id);
alter table private.field_task_comment_history enable row level security;
revoke all on private.field_task_comment_history from public,anon,authenticated;
create trigger field_task_comment_history_immutable before update or delete on private.field_task_comment_history
  for each row execute function private.reject_mutation();

create table public.field_task_notifications (
  team_id uuid not null,
  event_id uuid not null,
  task_id uuid not null,
  id uuid not null default gen_random_uuid(),
  sequence bigint generated always as identity,
  recipient_id uuid not null,
  actor_id uuid not null,
  actor_name text not null,
  operation_id uuid not null,
  kind text not null check (kind in ('mention','assignment','progress')),
  body text not null check (length(body) between 1 and 500),
  comment_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  primary key (team_id,event_id,id),
  unique (team_id,event_id,task_id,recipient_id,operation_id),
  foreign key (team_id,event_id,task_id) references public.booth_tasks(team_id,event_id,id),
  foreign key (team_id,event_id,comment_id) references public.field_task_comments(team_id,event_id,id),
  foreign key (team_id,recipient_id) references public.team_members(team_id,user_id),
  foreign key (team_id,actor_id) references public.team_members(team_id,user_id)
);
create index field_task_notifications_recipient
  on public.field_task_notifications(team_id,event_id,recipient_id,sequence desc);
create index field_task_notifications_comment
  on public.field_task_notifications(team_id,event_id,comment_id) where comment_id is not null;
create index field_task_notifications_actor on public.field_task_notifications(team_id,actor_id);
alter table public.field_task_notifications enable row level security;
revoke all on public.field_task_notifications from public,anon,authenticated;
grant select on public.field_task_notifications to authenticated;
create policy field_task_notification_read on public.field_task_notifications for select to authenticated
  using (recipient_id=(select auth.uid()) and private.my_field_task_access(team_id,event_id,task_id));

create function private.require_field_task_comment_day(t uuid,e uuid,task uuid,actor uuid)
returns date language plpgsql stable security invoker set search_path='' as $$
declare v_day date;
begin
  if not exists(select 1 from public.booth_tasks b where (b.team_id,b.event_id,b.id)=(t,e,task)) then
    raise exception 'The activity task is unavailable.' using errcode='42501';
  end if;
  v_day:=private.field_task_day(t,e,task);
  if not private.can_operate_event_day(t,e,actor,v_day) then
    raise exception 'The activity task is unavailable.' using errcode='42501';
  end if;
  return v_day;
end;
$$;

create function private.enqueue_field_task_notifications(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_operation_id uuid,p_actor_id uuid,
  p_recipients uuid[],p_kind text,p_body text,p_comment_id uuid default null
) returns void language plpgsql volatile security invoker set search_path='' as $$
declare v_day date; v_actor_name text;
begin
  if coalesce(cardinality(p_recipients),0)=0 then return; end if;
  -- Serialize sequence allocation within this event, including caller retries.
  perform 1 from public.events where (team_id,id)=(p_team_id,p_event_id) for update;
  v_day:=private.field_task_day(p_team_id,p_event_id,p_task_id);
  select display_name into strict v_actor_name from public.team_members where (team_id,user_id)=(p_team_id,p_actor_id);
  insert into public.field_task_notifications
    (team_id,event_id,task_id,recipient_id,actor_id,actor_name,operation_id,kind,body,comment_id)
    select p_team_id,p_event_id,p_task_id,r.user_id,p_actor_id,v_actor_name,p_operation_id,p_kind,left(p_body,500),p_comment_id
    from (select distinct user_id from unnest(p_recipients) as recipients(user_id)) r
    where r.user_id<>p_actor_id and private.can_operate_event_day(p_team_id,p_event_id,r.user_id,v_day)
    on conflict (team_id,event_id,task_id,recipient_id,operation_id) do nothing;
end;
$$;

-- Assignment migration replaces this hook with the task's current explicit recipients.
create function private.field_task_assignees_for_notification(t uuid,e uuid,task uuid)
returns uuid[] language sql stable security invoker set search_path='' as $$select '{}'::uuid[]$$;

create function private.field_task_comment_image_path(p_path text)
returns boolean language sql immutable security invoker set search_path='' as $$
  select coalesce(p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){5}[1-3]-[0-9a-f]{64}\.(jpg|png|webp|gif)$',false);
$$;

create function private.can_access_field_task_comment_image(p_path text,p_upload boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare v_team uuid; v_event uuid; v_task uuid;
begin
  if not private.field_task_comment_image_path(p_path)
    or (select auth.jwt())->'is_anonymous' is distinct from 'false'::jsonb then return false; end if;
  v_team:=split_part(p_path,'/',1)::uuid;
  v_event:=split_part(p_path,'/',2)::uuid;
  v_task:=split_part(p_path,'/',4)::uuid;
  if not private.my_field_task_access(v_team,v_event,v_task) then return false; end if;
  if p_upload then
    return split_part(p_path,'/',3)=(select auth.uid())::text and
      exists(select 1 from public.booth_tasks b where (b.team_id,b.event_id,b.id)=(v_team,v_event,v_task));
  end if;
  return exists(select 1 from public.field_task_comments c
    where (c.team_id,c.event_id,c.task_id)=(v_team,v_event,v_task) and p_path=any(c.image_paths));
end;
$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('stallrun-field-task-comments','stallrun-field-task-comments',false,8388608,
  array['image/jpeg','image/png','image/webp','image/gif']);
create policy field_task_comment_image_upload on storage.objects for insert to authenticated
  with check (bucket_id='stallrun-field-task-comments' and owner_id=(select auth.uid())::text
    and private.can_access_field_task_comment_image(name,true));
create policy field_task_comment_image_read on storage.objects for select to authenticated
  using (bucket_id='stallrun-field-task-comments' and private.can_access_field_task_comment_image(name,false));

create function private.field_task_comment_json(c public.field_task_comments)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('id',c.id,'taskId',c.task_id,'authorId',c.author_id,'authorName',c.author_name,
    'body',c.body,'images',c.image_paths,'mentionUserIds',c.mention_user_ids,'mentionAll',c.mention_all,
    'mentionHallIds',c.mention_hall_ids,'mentionLabels',c.mention_labels,'createdAt',c.created_at,
    'editedAt',c.edited_at,'version',c.version::text);
$$;

create function private.list_field_task_comments(t uuid,e uuid,task uuid,p_before timestamptz,p_before_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_field_task_comment_day(t,e,task,private.member_actor());
  if (p_before is null)<>(p_before_id is null) then
    raise exception 'A timestamp and comment cursor are both required.' using errcode='22023';
  end if;
  return (select coalesce(jsonb_agg(private.field_task_comment_json(c.comment) order by c.created_at desc,c.id desc),'[]'::jsonb)
    from (select c as comment,c.created_at,c.id from public.field_task_comments c
      where (c.team_id,c.event_id,c.task_id)=(t,e,task)
        and (p_before is null or (c.created_at,c.id)<(p_before,p_before_id))
      order by c.created_at desc,c.id desc limit 100) c);
end;
$$;

create function private.get_field_task_comment(t uuid,e uuid,task uuid,p_comment_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_field_task_comment_day(t,e,task,private.member_actor());
  return (select private.field_task_comment_json(c) from public.field_task_comments c
    where (c.team_id,c.event_id,c.task_id,c.id)=(t,e,task,p_comment_id));
end;
$$;

create function private.field_task_comment_day_halls(t uuid,e uuid,d date)
returns table (id uuid,name text,venue_name text) language sql stable security invoker set search_path='' as $$
  select distinct h.id,h.name,v.name from public.event_maps m
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
  where (m.team_id,m.event_id)=(t,e) and m.event_day is not distinct from d;
$$;

create function private.list_field_task_comment_targets(t uuid,e uuid,task uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_day date:=private.require_field_task_comment_day(t,e,task,private.member_actor());
begin
  return jsonb_build_object(
    'members',(select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name)
      order by m.display_name,m.user_id),'[]'::jsonb) from private.event_day_participants(t,e,v_day) m),
    'halls',(select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'venueName',h.venue_name)
      order by h.venue_name,h.name,h.id),'[]'::jsonb) from private.field_task_comment_day_halls(t,e,v_day) h));
end;
$$;

create function private.field_task_comment_recipients(
  t uuid,e uuid,d date,actor uuid,p_users uuid[],p_all boolean,p_halls uuid[]
) returns uuid[] language sql stable security invoker set search_path='' as $$
  select coalesce(array_agg(m.user_id order by m.user_id),'{}'::uuid[])
  from private.event_day_participants(t,e,d) m
  where m.user_id<>actor and (p_all or m.user_id=any(p_users) or exists(
    select 1 from private.field_presence p
    where (p.team_id,p.event_id,p.user_id)=(t,e,m.user_id)
      and p.event_day is not distinct from d and p.hall_id=any(p_halls)));
$$;

create function private.write_field_task_comment(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_operation_id uuid,p_expected_user uuid,
  p_comment_id uuid,p_expected_version text,p_body text,p_images text[],p_mention_users uuid[],
  p_mention_all boolean,p_mention_hall_ids uuid[]
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_day date;
  v_at timestamptz;
  v_author_name text;
  v_command text:=case when p_comment_id is null then 'field_comment_add' else 'field_comment_edit' end;
  v_body text:=btrim(coalesce(p_body,''),E' \t\n\r');
  v_images text[]:=coalesce(p_images,'{}'::text[]);
  v_users uuid[]:=coalesce(p_mention_users,'{}'::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false);
  v_halls uuid[]:=coalesce(p_mention_hall_ids,'{}'::uuid[]);
  v_labels text[];
  v_hall_labels text[];
  v_prior_recipients uuid[]:='{}';
  v_recipients uuid[];
  v_path text;
  v_hash text;
  v_comment public.field_task_comments%rowtype;
  v_receipt public.operation_receipts%rowtype;
  v_response jsonb;
  v_revision bigint;
begin
  if v_actor is distinct from p_expected_user then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  if p_operation_id is null or p_task_id is null or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40 or cardinality(v_halls)>40
    or (v_body='' and cardinality(v_images)=0)
    or (p_comment_id is not null and coalesce(p_expected_version,'') !~ '^[1-9][0-9]{0,18}$')
    or (p_comment_id is null and p_expected_version is not null)
    or cardinality(v_images)<>(select count(distinct path) from unnest(v_images) images(path))
    or cardinality(v_users)<>(select count(distinct id) from unnest(v_users) users(id))
    or cardinality(v_halls)<>(select count(distinct id) from unnest(v_halls) halls(id)) then
    raise exception 'Provide a valid comment, attachments and mentions.' using errcode='22023';
  end if;
  select coalesce(array_agg(id order by id),'{}'::uuid[]) into v_users from unnest(v_users) users(id);
  select coalesce(array_agg(id order by id),'{}'::uuid[]) into v_halls from unnest(v_halls) halls(id);
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]||v_users);
  v_day:=private.require_field_task_comment_day(p_team_id,p_event_id,p_task_id,v_actor);

  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_task_id,p_comment_id,p_expected_version,
    v_body,v_images,v_users,v_all,v_halls)::text,'UTF8')),'hex');
  select * into v_receipt from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_receipt.actor_id,v_receipt.command_type,v_receipt.payload_hash) is distinct from (v_actor,v_command,v_hash) then
      raise exception 'The comment operation is already used.' using errcode='23505';
    end if;
    select h.snapshot into strict v_response from private.field_task_comment_history h
      where (h.team_id,h.event_id,h.operation_id)=(p_team_id,p_event_id,p_operation_id);
    return v_response;
  end if;

  if p_comment_id is not null then
    select * into v_comment from public.field_task_comments c
      where (c.team_id,c.event_id,c.task_id,c.id)=(p_team_id,p_event_id,p_task_id,p_comment_id);
    if not found or v_comment.author_id<>v_actor then
      raise exception 'Only the author may edit the comment.' using errcode='42501';
    end if;
    if v_comment.version::text<>p_expected_version then
      raise exception 'The comment changed. Load the newest version before editing.' using errcode='40001';
    end if;
    v_prior_recipients:=private.field_task_comment_recipients(p_team_id,p_event_id,v_day,v_actor,
      v_comment.mention_user_ids,v_comment.mention_all,v_comment.mention_hall_ids);
  end if;

  if exists(select 1 from unnest(v_users) input(id)
    where not private.can_operate_event_day(p_team_id,p_event_id,input.id,v_day)
      and not coalesce(input.id=any(v_comment.mention_user_ids),false)) then
    raise exception 'A mentioned member is unavailable.' using errcode='22023';
  end if;
  if exists(select 1 from unnest(v_halls) input(id)
    where not exists(select 1 from private.field_task_comment_day_halls(p_team_id,p_event_id,v_day) h where h.id=input.id)
      and not coalesce(input.id=any(v_comment.mention_hall_ids),false)) then
    raise exception 'A mentioned hall is unavailable.' using errcode='22023';
  end if;

  foreach v_path in array v_images loop
    if coalesce(v_path=any(v_comment.image_paths),false) then continue; end if;
    if not private.field_task_comment_image_path(v_path)
      or split_part(v_path,'/',1)<>p_team_id::text
      or split_part(v_path,'/',2)<>p_event_id::text
      or split_part(v_path,'/',3)<>v_actor::text
      or split_part(v_path,'/',4)<>p_task_id::text
      or split_part(v_path,'/',5)<>p_operation_id::text
      or not exists(select 1 from storage.objects o
        where o.bucket_id='stallrun-field-task-comments' and o.name=v_path and o.owner_id=v_actor::text) then
      raise exception 'A comment image upload is unavailable.' using errcode='22023';
    end if;
  end loop;

  select coalesce(array_agg(m.display_name order by m.display_name,m.user_id),'{}'::text[]) into v_labels
  from public.team_members m where m.team_id=p_team_id and m.user_id=any(v_users);
  if v_all then v_labels:=array_prepend('全体成员',v_labels); end if;
  select coalesce(array_agg(case when hall.same_name>1 then hall.name||'（'||hall.venue_name||'）' else hall.name end
    order by hall.venue_name,hall.name,hall.id),'{}'::text[]) into v_hall_labels
  from (select h.id,h.name,v.name as venue_name,count(*) over (partition by h.name) as same_name
    from public.halls h join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    where h.team_id=p_team_id and (h.id=any(v_halls) or exists(
      select 1 from private.field_task_comment_day_halls(p_team_id,p_event_id,v_day) day_hall where day_hall.id=h.id))) hall
  where hall.id=any(v_halls);
  v_labels:=v_labels||v_hall_labels;

  v_at:=clock_timestamp();
  if p_comment_id is null then
    select display_name into strict v_author_name from public.team_members
      where (team_id,user_id)=(p_team_id,v_actor);
    insert into public.field_task_comments (team_id,event_id,task_id,id,author_id,author_name,body,image_paths,
      mention_user_ids,mention_all,mention_hall_ids,mention_labels,created_at)
    values(p_team_id,p_event_id,p_task_id,p_operation_id,v_actor,v_author_name,v_body,v_images,v_users,v_all,v_halls,v_labels,v_at)
    returning * into v_comment;
  else
    update public.field_task_comments c set body=v_body,image_paths=v_images,mention_user_ids=v_users,
      mention_all=v_all,mention_hall_ids=v_halls,mention_labels=v_labels,edited_at=v_at,version=c.version+1
      where (c.team_id,c.event_id,c.task_id,c.id)=(p_team_id,p_event_id,p_task_id,p_comment_id)
      returning * into strict v_comment;
  end if;

  select coalesce(array_agg(r.id),'{}'::uuid[]) into v_recipients
    from unnest(private.field_task_comment_recipients(p_team_id,p_event_id,v_day,v_actor,v_users,v_all,v_halls)) r(id)
    where not r.id=any(v_prior_recipients);
  perform private.enqueue_field_task_notifications(p_team_id,p_event_id,p_task_id,p_operation_id,v_actor,
    v_recipients,'mention',coalesce(nullif(v_body,''),'添加了图片评论'),v_comment.id);
  perform private.enqueue_field_task_notifications(p_team_id,p_event_id,p_task_id,p_operation_id,v_actor,
    private.field_task_assignees_for_notification(p_team_id,p_event_id,p_task_id),'progress',
    case when p_comment_id is null then '追加了任务评论' else '编辑了任务评论' end,v_comment.id);

  insert into public.event_changes(team_id,event_id,op_id,command_type,created_at,changes)
  values(p_team_id,p_event_id,p_operation_id,v_command,v_at,jsonb_build_array(jsonb_build_object(
    'entity','task_comment','entityId',v_comment.id,'action','upsert','taskId',p_task_id,'eventDay',v_day,
    'version',v_comment.version::text)))
  returning revision into v_revision;
  v_response:=private.field_task_comment_json(v_comment);
  insert into private.field_task_comment_history(team_id,event_id,operation_id,comment_id,snapshot)
    values(p_team_id,p_event_id,p_operation_id,v_comment.id,v_response);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response,completed_at)
  values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,jsonb_build_object(
    'taskId',p_task_id,'commentId',v_comment.id,'version',v_comment.version::text),v_at);
  return v_response;
end;
$$;

create function private.search_field_task_comments(t uuid,e uuid,p_day date,p_query text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor(); v_query text:=btrim(lower(normalize(coalesce(p_query,''),NFKC)));
begin
  if not private.has_full_event_access(t,e,v_actor) and not private.has_day_event_access(t,e,v_actor)
    or (p_day is not null and not private.can_operate_event_day(t,e,v_actor,p_day)) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  if length(v_query)>500 then raise exception 'The search is too long.' using errcode='22023'; end if;
  if v_query='' then return '[]'::jsonb; end if;
  return (
    with terms as (
      select distinct term from regexp_split_to_table(v_query,'[[:space:]]+') as parts(term) where term<>''
    ), task_days as materialized (
      select b.id,private.field_task_day(t,e,b.id) as day from public.booth_tasks b where (b.team_id,b.event_id)=(t,e)
    ), allowed as materialized (
      select b.id from task_days b
      where (p_day is null or b.day=p_day) and private.can_operate_event_day(t,e,v_actor,b.day)
    ), text_matches as (
      select distinct c.task_id,terms.term
      from allowed a join public.field_task_comments c on (c.team_id,c.event_id,c.task_id)=(t,e,a.id)
      join terms on strpos(lower(normalize(c.body,NFKC)),terms.term)>0
    ), by_task as (
      select task_id,array_agg(term order by term) as terms from text_matches group by task_id
    )
    select coalesce(jsonb_agg(jsonb_build_object('taskId',task_id,'terms',terms) order by task_id),'[]'::jsonb) from by_task
  );
end;
$$;

create function private.list_field_task_notifications(t uuid,e uuid,p_after bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  if not private.has_full_event_access(t,e,v_actor) and not private.has_day_event_access(t,e,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',n.id,'sequence',n.sequence::text,'taskId',n.task_id,'actorId',n.actor_id,'actorName',n.actor_name,
    'kind',n.kind,'body',n.body,'commentId',n.comment_id,'createdAt',n.created_at) order by n.sequence),'[]'::jsonb)
    from (select * from public.field_task_notifications f
      where (f.team_id,f.event_id,f.recipient_id)=(t,e,v_actor) and (p_after is null or f.sequence>p_after)
        and private.can_operate_event_day(t,e,v_actor,private.field_task_day(t,e,f.task_id))
      order by case when p_after is null then f.sequence end desc,f.sequence
      limit 100) n);
end;
$$;

create function public.list_field_task_comments(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_before timestamptz default null,p_before_id uuid default null
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_task_comments(p_team_id,p_event_id,p_task_id,p_before,p_before_id);
$$;
create function public.get_field_task_comment(p_team_id uuid,p_event_id uuid,p_task_id uuid,p_comment_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.get_field_task_comment(p_team_id,p_event_id,p_task_id,p_comment_id);
$$;
create function public.list_field_task_comment_targets(p_team_id uuid,p_event_id uuid,p_task_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_task_comment_targets(p_team_id,p_event_id,p_task_id);
$$;
create function public.write_field_task_comment(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_operation_id uuid,p_expected_user uuid,
  p_comment_id uuid,p_expected_version text,p_body text,p_images text[],p_mention_users uuid[],
  p_mention_all boolean,p_mention_hall_ids uuid[]
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.write_field_task_comment(p_team_id,p_event_id,p_task_id,p_operation_id,p_expected_user,
    p_comment_id,p_expected_version,p_body,p_images,p_mention_users,p_mention_all,p_mention_hall_ids);
$$;
create function public.search_field_task_comments(p_team_id uuid,p_event_id uuid,p_day date,p_query text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.search_field_task_comments(p_team_id,p_event_id,p_day,p_query);
$$;
create function public.list_field_task_notifications(p_team_id uuid,p_event_id uuid,p_after bigint default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_task_notifications(p_team_id,p_event_id,p_after);
$$;

revoke all on function
  private.require_field_task_comment_day(uuid,uuid,uuid,uuid),
  private.enqueue_field_task_notifications(uuid,uuid,uuid,uuid,uuid,uuid[],text,text,uuid),
  private.field_task_assignees_for_notification(uuid,uuid,uuid),
  private.field_task_comment_image_path(text),private.can_access_field_task_comment_image(text,boolean),
  private.field_task_comment_json(public.field_task_comments),private.field_task_comment_day_halls(uuid,uuid,date),
  private.field_task_comment_recipients(uuid,uuid,date,uuid,uuid[],boolean,uuid[]),
  private.list_field_task_comments(uuid,uuid,uuid,timestamptz,uuid),public.list_field_task_comments(uuid,uuid,uuid,timestamptz,uuid),
  private.get_field_task_comment(uuid,uuid,uuid,uuid),public.get_field_task_comment(uuid,uuid,uuid,uuid),
  private.list_field_task_comment_targets(uuid,uuid,uuid),public.list_field_task_comment_targets(uuid,uuid,uuid),
  private.write_field_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]),
  public.write_field_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]),
  private.search_field_task_comments(uuid,uuid,date,text),public.search_field_task_comments(uuid,uuid,date,text),
  private.list_field_task_notifications(uuid,uuid,bigint),public.list_field_task_notifications(uuid,uuid,bigint)
from public,anon,authenticated;
grant execute on function
  private.can_access_field_task_comment_image(text,boolean),
  private.list_field_task_comments(uuid,uuid,uuid,timestamptz,uuid),public.list_field_task_comments(uuid,uuid,uuid,timestamptz,uuid),
  private.get_field_task_comment(uuid,uuid,uuid,uuid),public.get_field_task_comment(uuid,uuid,uuid,uuid),
  private.list_field_task_comment_targets(uuid,uuid,uuid),public.list_field_task_comment_targets(uuid,uuid,uuid),
  private.write_field_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]),
  public.write_field_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]),
  private.search_field_task_comments(uuid,uuid,date,text),public.search_field_task_comments(uuid,uuid,date,text),
  private.list_field_task_notifications(uuid,uuid,bigint),public.list_field_task_notifications(uuid,uuid,bigint)
to authenticated;

do $$
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime' and not puballtables) then
    alter publication supabase_realtime add table public.field_task_comments,public.field_task_notifications;
  end if;
end;
$$;

commit;
