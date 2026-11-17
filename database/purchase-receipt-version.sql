-- Return the accepted task version for purchase submissions and exact retries.
begin;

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
  v_demand private.task_booth_effective_requests%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_prev uuid;
  v_task_id uuid;
  v_task_version bigint;
  v_booth public.event_booths%rowtype;
  v_joined_id uuid;
  v_booth_id uuid;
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
        private.event_booth_day(p_team_id,p_event_id,coalesce((
          select j.booth_a_id from private.task_joined_booths j
          where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,(p_command->>'boothId')::uuid)
        ),(p_command->>'boothId')::uuid))))
      or (v_type in ('record','mark') and not private.can_operate_event_day(p_team_id,p_event_id,v_user,
        private.field_task_day(p_team_id,p_event_id,(p_command->>'taskId')::uuid)))
    ) then
      raise exception 'The activity day is unavailable.' using errcode='42501';
    end if;
    -- Older purchase receipts omitted the accepted version. Reconstruct it from
    -- the exact command that passed the version check and incremented it once.
    if v_type='record' and v_existing.outcome='accepted' and not (v_existing.response ? 'taskVersion')
      and v_existing.response->>'taskId'=p_command->>'taskId' and v_existing.response->>'purchaseId' is not null then
      return v_existing.response||jsonb_build_object('taskVersion',((p_command->>'version')::bigint+1)::text);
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
    select * into strict v_demand from private.task_booth_effective_requests r
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
    select p.id into v_prev from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=v_task.id;
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,
      unit_price_minor,result_status,note,supersedes_record_id,recorded_by)
    values(p_team_id,p_event_id,v_task.id,v_task.source_request_id,v_quantity,v_price,v_status,v_note,v_prev,v_user)
    returning * into v_purchase;
    update public.booth_tasks set execution_status='done',result_status=v_purchase.result_status,
      provisional_result=null,version=version+1,updated_at=now(),
      exception_flags=array_remove(array[
        case when v_purchase.result_status='partial' then 'partial_purchase' end,
        case when v_quantity>v_demand.quantity_requested then 'over_purchase' end,
        case when v_quantity>0 and v_price>v_demand.max_unit_price_minor then 'price_exceeds_limit' end
      ],null)
    where id=v_task.id returning version into v_task_version;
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
    v_booth_id:=(p_command->>'boothId')::uuid;
    select j.id,j.booth_a_id into v_joined_id,v_booth_id from private.task_joined_booths j
      where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_booth_id);
    if not found then v_booth_id:=(p_command->>'boothId')::uuid; end if;
    select * into v_booth from public.event_booths b
      where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_booth_id);
    if not found then raise exception 'Select a booth from the published activity map.' using errcode='22023'; end if;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_user,
      private.event_booth_day(p_team_id,p_event_id,v_booth.id)) then
      raise exception 'The activity booth is unavailable.' using errcode='42501';
    end if;
    if p_command ? 'joinedBoothId' then
      if v_joined_id is not null or jsonb_typeof(p_command->'joinedBoothId') is distinct from 'string' then
        raise exception 'Select the two halves of the same booth.' using errcode='22023';
      end if;
      v_joined_id:=private.ensure_task_joined_booth(v_booth,(p_command->>'joinedBoothId')::uuid);
    end if;
    perform private.check_task_booth_overlap(p_team_id,p_event_id,v_booth.id,v_joined_id,null);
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
      requested_booth_code,item_name,note,quantity_requested,max_unit_price_minor,event_booth_id,resolved_at,customer_id,unit_label,joined_booth_id)
    values(p_team_id,p_event_id,'stallrun.field.temporary',p_operation_id::text,p_command,v_hash,v_booth.normalized_booth_code,
      v_item_name,nullif(v_note,''),v_quantity,v_price,v_booth.id,now(),v_customer,'件',v_joined_id)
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

commit;
