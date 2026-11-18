-- Direct mentions append assignees atomically with the comment in its task or booth timeline.
begin;

create function private.write_field_scoped_task_comment(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_operation_id uuid,p_expected_user uuid,
  p_comment_id uuid,p_expected_version text,p_body text,p_images text[],p_mention_users uuid[],
  p_mention_all boolean,p_mention_hall_ids uuid[],p_booth_scope boolean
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
  v_new_mentions uuid[];
  v_booth_id uuid;
  v_assignment_updates jsonb:='[]';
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
  if p_booth_scope is null or p_operation_id is null or p_task_id is null or length(v_body)>3000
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

  -- Keep the exact fingerprint of historical single-task operations.
  v_hash:=encode(sha256(convert_to((jsonb_build_array(p_task_id,p_comment_id,p_expected_version,
    v_body,v_images,v_users,v_all,v_halls)||case when p_booth_scope then '["booth"]'::jsonb else '[]'::jsonb end)::text,'UTF8')),'hex');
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

  -- Editing text or attachments must not restore an assignment someone removed.
  v_new_mentions:=array(select id from unnest(v_users) input(id)
    where not (id=any(coalesce(v_comment.mention_user_ids,'{}'::uuid[]))));
  if p_booth_scope or cardinality(v_new_mentions)>0 then
    select l.booth_group_id into v_booth_id from private.field_task_locations l
      where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,p_task_id) and l.archived_at is null;
    if not found or (p_booth_scope and v_booth_id is null) then
      raise exception 'The activity task is unavailable.' using errcode='42501';
    end if;
  end if;

  if cardinality(v_new_mentions)>0 then
    -- The activity lock above also serializes the manager's assignment and relocation commands.
    with targets as (
      select p_task_id as task_id where not p_booth_scope
      union all
      select l.task_id from private.field_task_locations l
        where p_booth_scope and (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth_id)
          and l.event_day is not distinct from v_day and l.archived_at is null
    ), added as (
      insert into private.field_task_assignments(team_id,event_id,task_id,assignee_id)
        select p_team_id,p_event_id,t.task_id,m.id from targets t cross join unnest(v_new_mentions) m(id)
        on conflict do nothing returning task_id,assignee_id
    ), changed as (
      update public.booth_tasks t set version=t.version+1,updated_at=now()
        from (select task_id,array_agg(assignee_id order by assignee_id) ids from added group by task_id) a
        where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,a.task_id)
        returning t.id,t.version,a.ids
    )
    select coalesce(jsonb_agg(jsonb_build_object('taskId',id,'taskVersion',version::text,
      'addedAssigneeIds',ids) order by id),'[]'::jsonb) into v_assignment_updates from changed;
    if exists(select 1 from jsonb_array_elements(v_assignment_updates) u(item)
      where (select count(*) from private.field_task_assignments a
        where (a.team_id,a.event_id,a.task_id)=(p_team_id,p_event_id,(u.item->>'taskId')::uuid))>100) then
      raise exception 'At most one hundred members may be assigned to a task.' using errcode='22023';
    end if;
  end if;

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
    where not r.id=any(v_prior_recipients) or r.id=any(v_new_mentions);
  perform private.enqueue_field_task_notifications(p_team_id,p_event_id,p_task_id,p_operation_id,v_actor,
    v_recipients,'mention',coalesce(nullif(v_body,''),'添加了图片评论'),v_comment.id);
  perform private.enqueue_field_task_notifications(p_team_id,p_event_id,p_task_id,p_operation_id,v_actor,
    private.field_task_assignees_for_notification(p_team_id,p_event_id,p_task_id),'progress',
    case when p_comment_id is null then '追加了任务评论' else '编辑了任务评论' end,v_comment.id);

  insert into public.event_changes(team_id,event_id,op_id,command_type,created_at,changes)
  values(p_team_id,p_event_id,p_operation_id,v_command,v_at,jsonb_build_array(jsonb_build_object(
    'entity','task_comment','entityId',v_comment.id,'action','upsert','taskId',p_task_id,'eventDay',v_day,
    'version',v_comment.version::text)||case when v_assignment_updates<>'[]'::jsonb
      then jsonb_build_object('assignmentUpdates',v_assignment_updates) else '{}'::jsonb end))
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

create or replace function private.write_field_task_comment(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_operation_id uuid,p_expected_user uuid,
  p_comment_id uuid,p_expected_version text,p_body text,p_images text[],p_mention_users uuid[],
  p_mention_all boolean,p_mention_hall_ids uuid[]
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.write_field_scoped_task_comment(p_team_id,p_event_id,p_task_id,p_operation_id,p_expected_user,
    p_comment_id,p_expected_version,p_body,p_images,p_mention_users,p_mention_all,p_mention_hall_ids,false);
$$;

create function public.write_field_booth_comment(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_operation_id uuid,p_expected_user uuid,
  p_comment_id uuid,p_expected_version text,p_body text,p_images text[],p_mention_users uuid[],
  p_mention_all boolean,p_mention_hall_ids uuid[]
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.write_field_scoped_task_comment(p_team_id,p_event_id,p_task_id,p_operation_id,p_expected_user,
    p_comment_id,p_expected_version,p_body,p_images,p_mention_users,p_mention_all,p_mention_hall_ids,true);
$$;

revoke all on function private.write_field_scoped_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[],boolean),
  public.write_field_booth_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]) from public,anon,authenticated;
grant execute on function private.write_field_scoped_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[],boolean),
  public.write_field_booth_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]) to authenticated;

notify pgrst,'reload schema';
commit;
