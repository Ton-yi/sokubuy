-- Retire self-claim and handoff while preserving old task assignments, receipts
-- and event changes. New work is shared, and assignees are only notifications
-- and responsibility markers. Purchase attribution stays in purchase_records.
begin;

alter table public.booth_tasks drop constraint booth_tasks_check;
comment on column public.booth_tasks.assigned_to is
  'Historical single-assignee value. Collaborative assignment uses private.field_task_assignments and purchase attribution uses purchase_records.';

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
  v_revision bigint;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('record','mark','add','finalize') then
    raise exception 'Invalid field operation.' using errcode='22023';
  end if;
  v_command_type := 'field_'||v_type;
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  -- Serialize assignment, membership and purchase writes in the same event.
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if (v_type='finalize' and not private.can_manage_event(p_team_id,p_event_id))
    or (v_type<>'finalize' and not private.has_full_event_access(p_team_id,p_event_id,v_user)
      and not private.has_day_event_access(p_team_id,p_event_id,v_user)) then
    raise exception 'The account cannot perform this operation.' using errcode='42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.actor_id<>v_user or v_existing.command_type<>v_command_type or v_existing.payload_hash<>v_hash then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    if not private.has_full_event_access(p_team_id,p_event_id,v_user) and (
      (v_type='add' and not private.can_operate_event_day(p_team_id,p_event_id,v_user,
        private.event_booth_day(p_team_id,p_event_id,(p_command->>'boothId')::uuid)))
      or (v_type in ('record','mark') and not private.can_operate_event_day(p_team_id,p_event_id,v_user,
        private.field_task_day(p_team_id,p_event_id,(p_command->>'taskId')::uuid)))
    ) then
      raise exception 'The activity day is unavailable.' using errcode='42501';
    end if;
    return v_existing.response;
  end if;

  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event.status in ('closed','archived') or exists(
    select 1 from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  ) then raise exception 'The activity has finished.' using errcode='23514'; end if;

  if v_type='record' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,null);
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
    update public.booth_tasks set execution_status='done',result_status=v_purchase.result_status,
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
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,null);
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
    if not private.can_operate_event_day(p_team_id,p_event_id,v_user,
      private.event_booth_day(p_team_id,p_event_id,v_booth.id)) then
      raise exception 'The activity booth is unavailable.' using errcode='42501';
    end if;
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

create or replace function private.field_shared_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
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

-- Keep the nullable field for installed clients without projecting an old
-- single-assignee value as a current assignment.

create or replace function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language plpgsql stable security definer set search_path='' as $$
declare v_user uuid := private.member_actor();
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return query
    select jsonb_build_object(
      'taskId',t.id,'taskVersion',t.version::text,'requestId',r.id,'eventBoothId',l.booth_group_id,'eventMapId',coalesce(l.map_id::text,''),
      'boothIsMapped',l.mapped_booth_id is not null,'eventDay',l.event_day,'venueName',v.name,'hallName',h.name,
      'boothCode',l.booth_code,'sourceSystem',coalesce(c.source_system,r.source_system),'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',r.item_name,'quantityRequested',r.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',r.max_unit_price_minor,'priority',r.priority,'requestImage',private.field_demand_image_projection(r.request_images,t.field_request_images),'note',r.note,
      'boothCustomerNote',n.note,'boothImage',coalesce(d.images,'[]'::jsonb),'boothURL',d.booth_url,
      'assignedTo',null,'executionStatus',t.execution_status,'resultStatus',t.result_status)
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.halls h on (h.team_id,h.id)=(l.team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(l.team_id,l.event_id,l.source_booth_id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(l.team_id,l.event_id,l.source_booth_id,c.id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
      and l.archived_at is null
      and private.can_operate_event_day(t.team_id,t.event_id,v_user,l.event_day)
    order by t.id limit 100;
end;
$$;

create or replace function private.field_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_final public.settlement_versions%rowtype;
  v_open boolean;
  v_full boolean:=private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_tasks jsonb;
  v_remaining integer;
  v_pending_prices integer;
  v_known numeric;
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  select * into v_final from public.settlement_versions s
  where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  order by s.version desc limit 1;
  v_open := v_event.status not in ('closed','archived') and v_final.id is null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',t.id,'version',t.version::text,'assignedTo',null,
    'executionStatus',t.execution_status,'resultStatus',t.result_status,'provisional',t.provisional_result,
    'purchase',case when p.id is not null then jsonb_build_object(
      'id',p.id,'quantity',p.quantity,'unitPriceMinor',p.unit_price_minor,
      'amountMinor',p.amount_minor,'note',p.note,'resultStatus',p.result_status,
      'recordedBy',p.recorded_by,'recordedAt',p.recorded_at
    ) else null end
  ) order by t.id),'[]'::jsonb),
    count(*) filter (where p.id is null)::integer,
    count(*) filter (where p.id is not null and p.amount_minor is null)::integer,
    coalesce(sum(p.amount_minor),0)
    into v_tasks,v_remaining,v_pending_prices,v_known
  from public.booth_tasks t
  left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
  where (t.team_id,t.event_id)=(p_team_id,p_event_id)
    and t.archived_at is null
    and private.can_operate_event_day(t.team_id,t.event_id,v_user,private.field_task_day(t.team_id,t.event_id,t.id));

  -- Older unresolved requests may not yet have a booth task. They still block
  -- settlement, so report them among the remaining original requests.
  select v_remaining+count(*)::integer into v_remaining from public.source_requests r
  where (r.team_id,r.event_id)=(p_team_id,p_event_id) and (v_full or
    private.can_operate_event_day(r.team_id,r.event_id,v_user,private.event_booth_day(r.team_id,r.event_id,r.event_booth_id))) and not exists(
    select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
  );

  return jsonb_build_object(
    'tasks',v_tasks,'revision',v_event.last_revision::text,'startsAt',v_event.starts_at,
    'canWrite',v_open,
    'canFinalize',v_open and private.can_manage_event(p_team_id,p_event_id),
    'finalized',v_final.id is not null,'settlementId',case when v_full then v_final.id end,
    'remainingCount',v_remaining,'pendingPriceCount',v_pending_prices,
    'knownTotalMinor',case when v_known<=9007199254740991 then v_known end,
    'totalMinor',case when v_full and v_final.id is not null then v_final.total_minor
      when jsonb_array_length(v_tasks)>0 and v_remaining=0 and v_pending_prices=0
        and v_known<=9007199254740991 then v_known end
  );
end;
$$;

notify pgrst,'reload schema';
commit;
