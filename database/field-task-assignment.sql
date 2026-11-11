-- Task assignment is a collaborative responsibility marker independent of purchase attribution.
begin;

create table private.field_task_assignments (
  team_id uuid not null,
  event_id uuid not null,
  task_id uuid not null,
  assignee_id uuid not null,
  primary key (team_id,event_id,task_id,assignee_id),
  foreign key (team_id,event_id,task_id) references public.booth_tasks(team_id,event_id,id),
  foreign key (assignee_id) references auth.users(id)
);
alter table private.field_task_assignments enable row level security;
revoke all on table private.field_task_assignments from public, anon, authenticated;

create or replace function private.field_task_assignees_for_notification(t uuid,e uuid,task uuid)
returns uuid[] language sql stable security invoker set search_path='' as $$
  select coalesce(array_agg(a.assignee_id order by a.assignee_id),'{}'::uuid[])
  from private.field_task_assignments a
  where (a.team_id,a.event_id,a.task_id)=(t,e,task)
    and private.can_operate_event_day(t,e,a.assignee_id,private.field_task_day(t,e,task));
$$;

create function private.field_shared_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_snapshot jsonb := private.field_snapshot(p_team_id,p_event_id);
  v_tasks jsonb;
begin
  select coalesce(jsonb_agg(item||jsonb_build_object(
    'assignedTo',null,'assigneeIds',private.field_task_assignees_for_notification(p_team_id,p_event_id,(item->>'taskId')::uuid)
  ) order by ordinal),'[]'::jsonb) into v_tasks
  from jsonb_array_elements(v_snapshot->'tasks') with ordinality task(item,ordinal);
  return v_snapshot||jsonb_build_object('tasks',v_tasks,'canManageEvent',private.can_manage_event(p_team_id,p_event_id));
end;
$$;

create or replace function public.field_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_shared_snapshot(p_team_id,p_event_id);
$$;

create or replace function private.field_task_for_write(p_team_id uuid,p_event_id uuid,p_item jsonb,p_user uuid)
returns public.booth_tasks language plpgsql volatile security invoker set search_path='' as $$
declare v_task public.booth_tasks%rowtype;
begin
  if jsonb_typeof(p_item) is distinct from 'object'
    or jsonb_typeof(p_item->'version') is distinct from 'string'
    or coalesce(p_item->>'version','') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'A task and its current version are required.' using errcode='22023';
  end if;
  select * into v_task from public.booth_tasks t
  where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_item->>'taskId')::uuid) and t.archived_at is null;
  if found and not private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),
      private.field_task_day(p_team_id,p_event_id,v_task.id)) then
    raise exception 'The activity task is unavailable.' using errcode='42501';
  end if;
  if v_task.id is null or v_task.version::text is distinct from p_item->>'version' then
    raise exception 'The task is no longer available at this version.' using errcode='40001';
  end if;
  return v_task;
end;
$$;

create function private.field_shared_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_hash text;
  v_receipt public.operation_receipts%rowtype;
  v_task public.booth_tasks%rowtype;
  v_event_day date;
  v_members uuid[];
  v_before uuid[];
  v_added uuid[];
  v_version bigint;
  v_revision bigint;
  v_response jsonb;
begin
  if v_type in ('claim','handoff') then
    raise exception 'Legacy claim actions have been replaced by assignment.' using errcode='22023';
  end if;
  if v_type is distinct from 'assign' then
    return private.field_command(p_team_id,p_event_id,p_operation_id,p_command);
  end if;
  if p_operation_id is null or jsonb_typeof(p_command->'assigneeIds') is distinct from 'array' then
    raise exception 'Provide the task and a list of assignees.' using errcode='22023';
  end if;
  if jsonb_array_length(p_command->'assigneeIds')>100 or exists(
      select 1 from jsonb_array_elements(p_command->'assigneeIds') member where jsonb_typeof(member)<>'string') then
    raise exception 'Provide no more than one hundred eligible assignees.' using errcode='22023';
  end if;
  select coalesce(array_agg(distinct member::uuid order by member::uuid),'{}'::uuid[]) into v_members
  from jsonb_array_elements_text(p_command->'assigneeIds') member;
  perform private.lock_member_scope(p_team_id,p_event_id,array_append(v_members,v_user));
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can assign tasks.' using errcode='42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_receipt from public.operation_receipts r
  where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_receipt.actor_id<>v_user or v_receipt.command_type<>'field_task_assign' or v_receipt.payload_hash<>v_hash then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_receipt.response;
  end if;
  v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,null);
  v_event_day := private.field_task_day(p_team_id,p_event_id,v_task.id);
  if exists(select 1 from unnest(v_members) person where
      not private.can_operate_event_day(p_team_id,p_event_id,person,v_event_day)) then
    raise exception 'An assignee cannot work on this activity day.' using errcode='42501';
  end if;
  select coalesce(array_agg(a.assignee_id order by a.assignee_id),'{}'::uuid[]) into v_before
  from private.field_task_assignments a
  where (a.team_id,a.event_id,a.task_id)=(p_team_id,p_event_id,v_task.id);
  delete from private.field_task_assignments a
  where (a.team_id,a.event_id,a.task_id)=(p_team_id,p_event_id,v_task.id) and not (a.assignee_id=any(v_members));
  insert into private.field_task_assignments(team_id,event_id,task_id,assignee_id)
    select p_team_id,p_event_id,v_task.id,person from unnest(v_members) person
    on conflict do nothing;

  update public.booth_tasks set version=version+1,updated_at=now() where id=v_task.id returning version into v_version;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
  values(p_team_id,p_event_id,p_operation_id,'field_task_assign',jsonb_build_array(jsonb_build_object(
    'entity','booth_task','entityId',v_task.id,'taskId',v_task.id,'eventDay',v_event_day,'action','upsert',
    'before',jsonb_build_object('assigneeIds',v_before),'after',jsonb_build_object('assigneeIds',v_members)
  ))) returning revision into v_revision;
  v_response := jsonb_build_object('revision',v_revision::text,'taskId',v_task.id,'taskVersion',v_version::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
  values(p_team_id,p_event_id,p_operation_id,v_user,'field_task_assign',v_hash,'accepted',v_revision,v_response);
  select array(select unnest(v_members) except select unnest(v_before)) into v_added;
  perform private.enqueue_field_task_notifications(p_team_id,p_event_id,v_task.id,p_operation_id,v_user,v_added,
    'assignment','你被指派了一项跑摊任务。');
  return v_response;
end;
$$;

create or replace function public.field_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.field_shared_command(p_team_id,p_event_id,p_operation_id,p_command);
$$;

-- Capture the day and resulting facts before they can be changed by a later operation.
create function private.notify_field_task_progress() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v_task_id uuid;
  v_body text;
begin
  for v_task_id in select distinct (item->>'entityId')::uuid
    from jsonb_array_elements(new.changes) item where item->>'entity' in ('booth_task','field_reconciliation')
  loop
    if new.command_type in ('field_record','field_mark') then
      select case coalesce(t.provisional_result,t.result_status)
        when 'purchased' then '指派给你的任务已标记买全。'
        when 'partial' then '指派给你的任务已标记少货。'
        when 'unavailable' then '指派给你的任务已标记无货。'
        when 'cancelled' then '指派给你的任务已取消。'
        else '指派给你的任务状态已更新。' end into v_body
      from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(new.team_id,new.event_id,v_task_id);
    else
      v_body := case new.command_type
        when 'field_task_relocate' then '指派给你的任务已调整摊位、日期或需求图。'
        when 'field_task_images' then '指派给你的任务有新的需求图。'
        when 'field_reconciliation_propose' then '指派给你的任务有新的账目补正。'
        when 'field_reconciliation_confirm' then '指派给你的任务的账目已核对。'
      end;
    end if;
    perform private.enqueue_field_task_notifications(new.team_id,new.event_id,v_task_id,new.op_id,private.member_actor(),
      private.field_task_assignees_for_notification(new.team_id,new.event_id,v_task_id),'progress',v_body);
  end loop;
  return new;
end;
$$;
create trigger field_task_progress_notifications after insert on public.event_changes
  for each row when (new.command_type in ('field_record','field_mark','field_task_relocate','field_task_images',
    'field_reconciliation_propose','field_reconciliation_confirm'))
  execute function private.notify_field_task_progress();

revoke all on function private.field_task_assignees_for_notification(uuid,uuid,uuid),
  private.notify_field_task_progress(),private.field_shared_snapshot(uuid,uuid),
  private.field_shared_command(uuid,uuid,uuid,jsonb),private.field_command(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function private.field_shared_snapshot(uuid,uuid),
  private.field_shared_command(uuid,uuid,uuid,jsonb) to authenticated;

commit;
