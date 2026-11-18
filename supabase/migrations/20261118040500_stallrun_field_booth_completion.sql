-- Keep the booth's progress independent of its provisional mark and purchase records.
begin;

-- The original multi-column check was unnamed. Match its referenced columns
-- rather than relying on PostgreSQL's generated constraint name.
do $$
declare previous_name name;
begin
  select c.conname into strict previous_name
  from pg_catalog.pg_constraint c
  where c.conrelid='public.booth_tasks'::regclass and c.contype='c'
    and (select array_agg(a.attname::text order by a.attname)
      from unnest(c.conkey) key(attnum)
      join pg_catalog.pg_attribute a on (a.attrelid,a.attnum)=(c.conrelid,key.attnum))
      =array['execution_status','provisional_result'];
  execute format('alter table public.booth_tasks drop constraint %I', previous_name);
end $$;
alter table public.booth_tasks add constraint booth_tasks_provisional_result_values
  check (provisional_result in ('partial','unavailable'));

create or replace function private.execute_field_booth_action(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
  p_booth_id uuid,p_event_day date,p_versions jsonb,p_action jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor(); v_kind text:=p_action->>'type';
  v_digest text; v_previous private.field_booth_action_receipts%rowtype;
  v_versions jsonb; v_task record; v_command jsonb; v_count integer:=0; v_response jsonb;
  v_complete boolean; v_change_type text; v_changes jsonb; v_revision bigint; v_task_id uuid;
begin
  if v_actor is distinct from p_expected_user_id or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day) then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  if p_operation_id is null or p_booth_id is null or jsonb_typeof(p_versions) is distinct from 'object' or p_versions='{}'::jsonb
    or jsonb_typeof(p_action) is distinct from 'object' or v_kind is null or v_kind not in ('mark','cancel','assign','remove','completion')
    or v_kind='completion' and jsonb_typeof(p_action->'completed') is distinct from 'boolean'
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

  if v_kind='completion' then
    if exists(select 1 from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived'))
      or exists(select 1 from public.settlement_versions where (team_id,event_id)=(p_team_id,p_event_id) and status='finalized')
      or private.field_settlement_day_frozen(p_team_id,p_event_id,p_event_day) then
      raise exception 'Event or settlement closed.' using errcode='23514';
    end if;
    v_complete:=(p_action->>'completed')::boolean;
    v_change_type:=case when v_complete then 'field_booth_complete' else 'field_booth_reopen' end;
    with changed as (
      update public.booth_tasks t set execution_status=case when v_complete then 'done' else 'assigned' end,
        version=t.version+1,updated_at=now()
      from jsonb_each_text(v_versions) expected(task_id,version)
      where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,expected.task_id::uuid)
        and (t.execution_status='done')<>v_complete
      returning t.id
    )
    select count(*),jsonb_agg(jsonb_build_object('entity','booth_task','entityId',id,'action','upsert','eventDay',p_event_day) order by id)
      into v_count,v_changes from changed;
    if v_count>0 then
      insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
        values(p_team_id,p_event_id,p_operation_id,v_change_type,v_changes) returning revision into v_revision;
      insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
        values(p_team_id,p_event_id,p_operation_id,v_actor,v_change_type,v_digest,'accepted',v_revision,
          jsonb_build_object('operationId',p_operation_id,'boothId',p_booth_id,'changedCount',v_count));
      for v_task_id in select (item->>'entityId')::uuid from jsonb_array_elements(v_changes) item loop
        perform private.enqueue_field_task_notifications(p_team_id,p_event_id,v_task_id,p_operation_id,v_actor,
          private.field_task_assignees_for_notification(p_team_id,p_event_id,v_task_id),'progress',
          case when v_complete then '指派给你的摊位任务已完成。' else '指派给你的摊位任务已取消完成。' end);
      end loop;
    end if;
  elsif v_kind='remove' then
    -- The task writer limits each change payload to 100 records. Every internal call and
    -- the booth receipt share this one transaction and the same activity lock.
    for v_command in
      select jsonb_build_object('type','remove','items',jsonb_agg(jsonb_build_object('taskId',task_id,'version',version) order by task_id))
      from (select key as task_id,value as version,(row_number() over(order by key)-1)/100 as batch from jsonb_each_text(v_versions)) items
      group by batch order by batch
    loop
      perform private.field_task_location_command(p_team_id,p_event_id,gen_random_uuid(),v_command);
      v_count:=v_count+jsonb_array_length(v_command->'items');
    end loop;
    update public.field_booth_deferrals set resolution='cancelled',resolved_at=clock_timestamp(),revision=revision+1
      where (team_id,event_id,booth_id)=(p_team_id,p_event_id,p_booth_id) and event_day is not distinct from p_event_day and resolution is null;
  else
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
  end if;
  v_response:=jsonb_build_object('operationId',p_operation_id,'boothId',p_booth_id,'changedCount',v_count);
  insert into private.field_booth_action_receipts(team_id,event_id,operation_id,actor_id,digest,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_digest,v_response);
  return v_response;
end $$;

create or replace function private.field_task_activity_kind(p_command_type text) returns text
language sql immutable security invoker set search_path='' as $$
  select case
    when p_command_type in ('field_add','task_entry_add','commit_demand_import') then 'created'
    when p_command_type in ('field_claim','field_handoff','field_task_assign') then 'assignment'
    when p_command_type in ('field_record','field_booth_purchase') then 'purchase'
    when p_command_type in ('field_mark','field_booth_complete','field_booth_reopen') then 'mark'
    when p_command_type in ('field_task_relocate','field_task_edit','task_booth_edit') then 'location'
    when p_command_type='field_task_images' then 'images'
    when p_command_type='field_task_remove' then 'removed'
    when p_command_type in ('field_comment_add','field_comment_edit','field_comment_remove') then 'comment'
    when p_command_type in ('field_booth_allocate','field_reconciliation_propose','field_reconciliation_confirm','field_finalize',
      'field_formal_settlement_freeze','field_formal_settlement_propose','field_formal_settlement_propose_transfer',
      'field_formal_settlement_approve','field_formal_settlement_reject') then 'settlement'
    else null
  end;
$$;

create or replace function private.materialize_booth_product(r private.field_booth_purchase_receipts,product jsonb) returns void
language plpgsql volatile security invoker set search_path='' as $$
declare
  m record; previous_id uuid; new_purchase_id uuid; status text; spent bigint;
  total bigint:=(product->>'amountMinor')::bigint; bought bigint:=(product->>'quantity')::bigint;
  cumulative bigint:=0;
begin
  for m in select member.*,t.source_request_id,d.max_unit_price_minor from private.field_booth_purchase_members member
    join public.booth_tasks t on t.id=member.task_id
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(t.team_id,t.event_id,t.source_request_id)
    where member.receipt_id=r.id and member.product_key=product->>'key' and member.active order by member.task_id loop
    if m.quantity is null then raise exception 'Unallocated quantity.' using errcode='23514'; end if;
    spent:=case when m.quantity=0 then 0 else
      div(total::numeric*(cumulative+m.quantity),bought)-div(total::numeric*cumulative,bought) end;
    cumulative:=cumulative+m.quantity;
    status:=case when m.quantity=0 then 'unavailable' when m.quantity<m.requested then 'partial' else 'purchased' end;
    select p.id into previous_id from public.purchase_records p where p.task_id=m.task_id and not exists(
      select 1 from public.purchase_records next where next.supersedes_record_id=p.id and (next.team_id,next.event_id)=(p.team_id,p.event_id));
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,amount_minor,
      result_status,note,supersedes_record_id,recorded_by,recorded_at) values(r.team_id,r.event_id,m.task_id,m.source_request_id,
      m.quantity,case when m.quantity>0 and mod(spent,nullif(m.quantity,0))=0 then spent/m.quantity end,spent,status,r.note,previous_id,r.actor_id,r.created_at)
      returning id into new_purchase_id;
    update private.field_booth_purchase_members x set purchase_id=new_purchase_id where (x.receipt_id,x.task_id)=(r.id,m.task_id);
    -- A new receipt completes the visit. Later allocation only assigns the items
    -- already bought, and must preserve any subsequent reopening or provisional mark.
    update public.booth_tasks set result_status=status,
      execution_status=case when r.revision=0 then 'done' else execution_status end,
      provisional_result=case when r.revision=0 then null else provisional_result end,
      version=version+1,updated_at=now(),
      exception_flags=array_remove(array[case when status='partial' then 'partial_purchase' end,
        case when spent>m.max_unit_price_minor::numeric*m.quantity then 'price_exceeds_limit' end],null) where id=m.task_id;
  end loop;
end $$;

notify pgrst,'reload schema';
commit;
