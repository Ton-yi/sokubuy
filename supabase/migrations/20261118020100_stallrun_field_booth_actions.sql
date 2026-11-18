-- A booth operation reuses the task writers and their settlement, assignment and notification rules.
begin;

create table private.field_booth_action_receipts (
  team_id uuid not null, event_id uuid not null, operation_id uuid not null, actor_id uuid not null,
  digest text not null, response jsonb not null,
  primary key(team_id,event_id,operation_id),
  foreign key(team_id,event_id) references public.events(team_id,id) on delete cascade
);
alter table private.field_booth_action_receipts enable row level security;
revoke all on private.field_booth_action_receipts from public,anon,authenticated,service_role;

create function private.execute_field_booth_action(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
  p_booth_id uuid,p_event_day date,p_versions jsonb,p_action jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor(); v_kind text:=p_action->>'type';
  v_digest text; v_previous private.field_booth_action_receipts%rowtype;
  v_versions jsonb; v_task record; v_command jsonb; v_count integer:=0; v_response jsonb;
begin
  if v_actor is distinct from p_expected_user_id or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day) then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  if p_operation_id is null or p_booth_id is null or jsonb_typeof(p_versions) is distinct from 'object' or p_versions='{}'::jsonb
    or jsonb_typeof(p_action) is distinct from 'object' or v_kind is null or v_kind not in ('mark','cancel','assign')
    or v_kind='mark' and coalesce(p_action->>'mark','') not in ('partial','unavailable')
    or v_kind='assign' and jsonb_typeof(p_action->'assigneeIds') is distinct from 'array' then
    raise exception 'Invalid booth action.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day) or
    v_kind='assign' and not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Action unavailable.' using errcode='42501';
  end if;
  v_digest:=encode(sha256(convert_to(jsonb_build_array(p_booth_id,p_event_day,p_versions,p_action)::text,'UTF8')),'hex');
  select * into v_previous from private.field_booth_action_receipts where
    (team_id,event_id,operation_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_previous.actor_id,v_previous.digest) is distinct from (v_actor,v_digest) then raise exception 'Operation ID reused.' using errcode='23505'; end if;
    return v_previous.response;
  end if;
  select jsonb_object_agg(t.id::text,t.version::text) into v_versions from public.booth_tasks t
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id) and l.event_day is not distinct from p_event_day and t.archived_at is null;
  if v_versions is distinct from p_versions then raise exception 'Booth membership or tasks changed.' using errcode='40001'; end if;

  v_command:=case v_kind when 'cancel' then jsonb_build_object('type','record','quantity',0,'unitPriceMinor',null,'note','','resultStatus','cancelled')
    when 'mark' then jsonb_build_object('type','mark','mark',p_action->>'mark') else jsonb_build_object('type','assign','assigneeIds',p_action->'assigneeIds') end;
  for v_task in select t.id,t.version,t.execution_status,t.provisional_result from jsonb_object_keys(v_versions) ids(id)
    join public.booth_tasks t on t.id=ids.id::uuid order by t.id
  loop
    if v_kind in ('mark','cancel') and v_task.execution_status='done' then continue; end if;
    if v_kind='mark' and v_task.provisional_result=p_action->>'mark' then continue; end if;
    perform public.field_command(p_team_id,p_event_id,gen_random_uuid(),v_command||jsonb_build_object('taskId',v_task.id,'version',v_task.version::text));
    v_count:=v_count+1;
  end loop;
  v_response:=jsonb_build_object('operationId',p_operation_id,'boothId',p_booth_id,'changedCount',v_count);
  insert into private.field_booth_action_receipts(team_id,event_id,operation_id,actor_id,digest,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_digest,v_response);
  return v_response;
end $$;

create function public.execute_field_booth_action(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
  p_booth_id uuid,p_event_day date,p_versions jsonb,p_action jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.execute_field_booth_action(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_booth_id,p_event_day,p_versions,p_action)
$$;
revoke all on function private.execute_field_booth_action(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb),
  public.execute_field_booth_action(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb) from public,anon,authenticated;
grant execute on function private.execute_field_booth_action(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb),
  public.execute_field_booth_action(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
