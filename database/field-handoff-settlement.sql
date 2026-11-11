-- Add versioned field handoff and a read-only draft/final settlement report.
-- Existing purchase facts, write receipts and finalized lines remain unchanged.
begin;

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
  where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_item->>'taskId')::uuid);
  if not found or v_task.version::text is distinct from p_item->>'version'
    or (p_user is not null and v_task.assigned_to is not null and v_task.assigned_to<>p_user) then
    raise exception 'The task is no longer available at this version.' using errcode='40001';
  end if;
  return v_task;
end;
$$;

create or replace function private.field_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_prev uuid;
  v_task_id uuid;
  v_assignee uuid;
  v_task_version bigint;
  v_booth public.event_booths%rowtype;
  v_customer uuid;
  v_settlement uuid;
  v_version integer;
  v_total bigint;
  v_snapshot_hash text;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_item_name text;
  v_customer_name text;
  v_changes jsonb := '[]'::jsonb;
  v_response jsonb;
  v_entry jsonb;
  v_revision bigint;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('claim','handoff','record','mark','add','finalize') then
    raise exception 'Invalid field operation.' using errcode='22023';
  end if;
  v_command_type := 'field_'||v_type;
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canRead')::boolean,false) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if v_type='handoff' then
    if not (p_command ? 'assigneeId')
      or jsonb_typeof(p_command->'assigneeId') not in ('null','string') then
      raise exception 'Choose an eligible assignee or release the task.' using errcode='22023';
    end if;
    v_assignee := (p_command->>'assigneeId')::uuid;
  end if;
  -- Serialize assignment, membership and purchase writes in the same event.
  perform private.lock_member_scope(p_team_id,p_event_id,array_remove(array[v_user,v_assignee],null));
  if (v_type='finalize' and not private.can_manage_event(p_team_id,p_event_id))
    or (v_type<>'finalize' and not private.can_write_field(p_team_id,p_event_id,v_user)) then
    raise exception 'The account cannot perform this operation.' using errcode='42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.actor_id<>v_user or v_existing.command_type<>v_command_type or v_existing.payload_hash<>v_hash then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;

  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event.status in ('closed','archived') or exists(
    select 1 from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  ) then raise exception 'The activity has finished.' using errcode='23514'; end if;

  if v_type='claim' then
    if jsonb_typeof(p_command->'items') is distinct from 'array' then
      raise exception 'Task selections are required.' using errcode='22023';
    end if;
    if jsonb_array_length(p_command->'items') not between 1 and 100 then
      raise exception 'Select between one and one hundred tasks.' using errcode='22023';
    end if;
    for v_entry in select value from jsonb_array_elements(p_command->'items') loop
      v_task := private.field_task_for_write(p_team_id,p_event_id,v_entry,v_user);
      if v_task.execution_status='done' then
        raise exception 'A completed task cannot be claimed.' using errcode='40001';
      end if;
      update public.booth_tasks set assigned_to=v_user,version=version+1,updated_at=now()
        where id=v_task.id;
      v_changes := v_changes||jsonb_build_array(
        jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert')
      );
    end loop;
  elsif v_type='handoff' then
    -- A manager can recover tasks assigned to a participant who has lost access.
    -- All other actors are still limited to their own current assignment.
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,
      case when private.can_manage_event(p_team_id,p_event_id) then null else v_user end);
    if v_task.assigned_to is null or v_task.execution_status='done' then
      raise exception 'Only a claimed, unfinished task can be handed off.' using errcode='40001';
    end if;
    if v_task.assigned_to is not distinct from v_assignee then
      raise exception 'Choose a different assignee.' using errcode='22023';
    end if;
    if v_assignee is not null and not private.can_write_field(p_team_id,p_event_id,v_assignee) then
      raise exception 'The new assignee cannot work on this activity.' using errcode='42501';
    end if;
    v_task_id := v_task.id;
    update public.booth_tasks set assigned_to=v_assignee,execution_status='assigned',
      version=version+1,updated_at=now() where id=v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.id,
      'action','upsert','assignedFrom',v_task.assigned_to,'assignedTo',v_assignee));
  elsif v_type='record' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,v_user);
    v_task_id := v_task.id;
    v_quantity := private.field_integer(p_command->'quantity',0,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      if v_price::numeric*v_quantity>9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode='22023';
      end if;
    end if;
    v_note := private.demand_text(p_command->'note',0,2000,'purchase note');
    v_status := p_command->>'resultStatus';
    if v_status is null or v_status not in ('purchased','partial','unavailable','cancelled') then
      raise exception 'Choose a purchase result.' using errcode='22023';
    end if;
    select * into strict v_request from public.source_requests r where r.id=v_task.source_request_id;
    select p.id into v_prev from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=v_task.id;
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,
      unit_price_minor,result_status,note,supersedes_record_id,recorded_by)
    values(p_team_id,p_event_id,v_task.id,v_task.source_request_id,v_quantity,v_price,v_status,v_note,v_prev,v_user)
    returning * into v_purchase;
    update public.booth_tasks set assigned_to=v_user,execution_status='done',result_status=v_purchase.result_status,
      provisional_result=null,version=version+1,updated_at=now(),
      exception_flags=array_remove(array[
        case when v_purchase.result_status='partial' then 'partial_purchase' end,
        case when v_quantity>v_request.quantity_requested then 'over_purchase' end,
        case when v_quantity>0 and v_price>v_request.max_unit_price_minor then 'price_exceeds_limit' end
      ],null)
    where id=v_task.id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'),
      jsonb_build_object('entity','purchase_record','entityId',v_purchase.id,'action','upsert')
    );
  elsif v_type='mark' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,v_user);
    v_task_id := v_task.id;
    if v_task.execution_status='done' then
      raise exception 'A completed task cannot receive a provisional result.' using errcode='40001';
    end if;
    v_status := p_command->>'mark';
    if not (p_command ? 'mark') or (v_status is not null and v_status not in ('partial','unavailable')) then
      raise exception 'Choose a provisional result.' using errcode='22023';
    end if;
    update public.booth_tasks set provisional_result=v_status,version=version+1,updated_at=now()
      where id=v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'));
  elsif v_type='add' then
    if v_event.status='settling' then
      raise exception 'The activity no longer accepts new requests.' using errcode='23514';
    end if;
    select * into v_booth from public.event_booths b
      where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'boothId')::uuid);
    if not found then raise exception 'Select a booth from the published activity map.' using errcode='22023'; end if;
    v_item_name := btrim(private.demand_text(p_command->'itemName',1,300,'item name'));
    v_customer_name := btrim(private.demand_text(p_command->'customerName',1,200,'customer name'));
    v_note := private.demand_text(p_command->'note',0,2000,'request note');
    v_quantity := private.field_integer(p_command->'quantity',1,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
    end if;
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(p_team_id,'stallrun.field.temporary',p_event_id::text||':'||p_operation_id::text,v_customer_name) returning id into v_customer;
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
      requested_booth_code,item_name,note,quantity_requested,max_unit_price_minor,event_booth_id,resolved_at,customer_id,unit_label)
    values(p_team_id,p_event_id,'stallrun.field.temporary',p_operation_id::text,p_command,v_hash,v_booth.normalized_booth_code,
      v_item_name,nullif(v_note,''),v_quantity,v_price,v_booth.id,now(),v_customer,'件')
    returning * into v_request;
    insert into public.booth_tasks(team_id,event_id,source_request_id,event_booth_id)
      values(p_team_id,p_event_id,v_request.id,v_booth.id) returning id into v_task_id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request.id,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert')
    );
  else
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' then
      raise exception 'The activity changed. Review the latest settlement before confirming.' using errcode='40001';
    end if;
    select coalesce(max(s.version),0)+1 into v_version from public.settlement_versions s
      where (s.team_id,s.event_id)=(p_team_id,p_event_id);
    insert into public.settlement_versions(team_id,event_id,version,based_on_revision)
      values(p_team_id,p_event_id,v_version,v_event.last_revision) returning id into v_settlement;
    insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
      select p_team_id,p_event_id,v_settlement,p.id,p.source_request_id
      from private.field_latest_purchases(p_team_id,p_event_id) p;
    select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_object(
      'purchaseRecordId',l.purchase_record_id,'sourceRequestId',l.source_request_id,'quantity',l.quantity,
      'unitPriceMinor',l.unit_price_minor,'request',l.request_snapshot
    ) order by l.source_request_id),'[]'::jsonb)::text,'UTF8')),'hex')
      into v_snapshot_hash from public.settlement_lines l where l.settlement_version_id=v_settlement;
    -- The existing guard recomputes the total and rejects missing or unpriced facts.
    update public.settlement_versions set status='finalized',finalized_by=v_user,finalized_at=now(),
      snapshot_hash=v_snapshot_hash,total_minor=0 where id=v_settlement returning total_minor into v_total;
    v_changes := jsonb_build_array(jsonb_build_object('entity','settlement_version','entityId',v_settlement,'action','upsert'));
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,v_changes) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision',v_revision::text,'taskId',v_task_id,'taskVersion',v_task_version::text,'purchaseId',v_purchase.id,
    'settlementId',v_settlement,'totalMinor',v_total
  ));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_user,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function public.field_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_snapshot(p_team_id,p_event_id)||jsonb_build_object(
    'canManageEvent',private.can_manage_event(p_team_id,p_event_id));
$$;

create function private.field_settlement_request_details(p_team_id uuid,p_event_id uuid,p_request_id uuid,p_recorder_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'boothCode',coalesce(b.normalized_booth_code,r.requested_booth_code),
    'venueName',v.name,'hallName',h.name,'eventDay',to_jsonb(m)->>'event_day',
    'unitLabel',r.unit_label,'customerId',r.customer_id,'customerName',c.display_name,
    'recorderName',tm.display_name)
    from public.source_requests r
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    left join public.team_members tm on (tm.team_id,tm.user_id)=(p_team_id,p_recorder_id)
    where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_request_id);
$$;
revoke all on function private.field_settlement_request_details(uuid,uuid,uuid,uuid) from public,anon,authenticated;

create or replace function private.guard_settlement_line() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare parent_status text; r public.purchase_records%rowtype; s public.source_requests%rowtype;
begin
  if tg_op='UPDATE' and (new.team_id,new.event_id,new.settlement_version_id,new.id)
    is distinct from (old.team_id,old.event_id,old.settlement_version_id,old.id) then
    raise exception 'settlement line identity cannot change' using errcode='23514';
  end if;
  if tg_op='DELETE' then
    select v.status into parent_status from public.settlement_versions v where v.team_id=old.team_id
      and v.event_id=old.event_id and v.id=old.settlement_version_id for update;
  else
    select v.status into parent_status from public.settlement_versions v where v.team_id=new.team_id
      and v.event_id=new.event_id and v.id=new.settlement_version_id for update;
  end if;
  if parent_status='finalized' then raise exception 'finalized settlement lines are immutable' using errcode='23514'; end if;
  if tg_op='DELETE' then return old; end if;
  select p.* into r from public.purchase_records p where p.team_id=new.team_id and p.event_id=new.event_id
    and p.id=new.purchase_record_id and p.source_request_id=new.source_request_id;
  if not found then raise exception 'settlement purchase record mismatch' using errcode='23503'; end if;
  select sr.* into s from public.source_requests sr where sr.team_id=new.team_id and sr.event_id=new.event_id and sr.id=new.source_request_id;
  new.quantity := r.quantity; new.unit_price_minor := r.unit_price_minor;
  new.request_snapshot := jsonb_build_object('requestId',s.id,'sourceSystem',s.source_system,
    'externalRequestId',s.external_request_id,'itemName',s.item_name,'quantityRequested',s.quantity_requested,
    'requestedBoothCode',s.requested_booth_code,'eventBoothId',s.event_booth_id,'resultStatus',r.result_status,
    'exceptionReason',r.exception_reason)
    ||private.field_settlement_request_details(r.team_id,r.event_id,r.source_request_id,r.recorded_by);
  return new;
end;
$$;
create function private.field_settlement_report(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_final public.settlement_versions%rowtype;
  v_revision bigint;
  v_lines jsonb;
begin
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canManage')::boolean,false) then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select last_revision into strict v_revision from public.events
    where (team_id,id)=(p_team_id,p_event_id);
  select * into v_final from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
    order by s.version desc limit 1;

  with selected_purchases as (
    select p.id,p.quantity,p.unit_price_minor,p.amount_minor,null::jsonb request_snapshot
      from private.field_latest_purchases(p_team_id,p_event_id) p where v_final.id is null
    union all
    select l.purchase_record_id,l.quantity,l.unit_price_minor,l.amount_minor,l.request_snapshot
      from public.settlement_lines l
      where (l.team_id,l.event_id,l.settlement_version_id)=(p_team_id,p_event_id,v_final.id)
  )
  select coalesce(jsonb_agg(
    (case when s.request_snapshot ? 'recorderName' then s.request_snapshot
      else private.field_settlement_request_details(p_team_id,p_event_id,r.id,p.recorded_by) end)
    ||jsonb_build_object(
      'requestId',r.id,'itemName',r.item_name,'quantityRequested',r.quantity_requested,
      'quantity',s.quantity,'unitPriceMinor',s.unit_price_minor,'amountMinor',s.amount_minor,
      'resultStatus',p.result_status,'note',p.note,'recordedBy',p.recorded_by,'recordedAt',p.recorded_at
    ) order by r.id),'[]'::jsonb)
    into v_lines
    from selected_purchases s
    join public.purchase_records p on (p.team_id,p.event_id,p.id)=(p_team_id,p_event_id,s.id)
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p.source_request_id);

  return jsonb_build_object('revision',v_revision::text,'settlementId',v_final.id,
    'version',v_final.version,'basedOnRevision',v_final.based_on_revision::text,
    'totalMinor',v_final.total_minor,'lines',v_lines);
end;
$$;

create function public.field_settlement_report(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_settlement_report(p_team_id,p_event_id);
$$;

revoke all on function private.field_settlement_report(uuid,uuid),public.field_settlement_report(uuid,uuid)
  from public,anon,authenticated;
grant execute on function private.field_settlement_report(uuid,uuid),public.field_settlement_report(uuid,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
