begin;

create function private.resolve_open_booth_deferrals(p_team_id uuid, p_event_id uuid, p_booth_id uuid,
  p_event_day date, p_actor uuid, p_resolution text) returns void
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if p_resolution is null or p_resolution not in ('signed', 'cancelled') then
    raise exception 'Invalid follow-up outcome.' using errcode='22023';
  end if;
  update public.field_booth_deferrals set resolution=p_resolution, resolved_at=v_now, revision=revision+1
    where (team_id,event_id,booth_id)=(p_team_id,p_event_id,p_booth_id)
      and event_day is not distinct from p_event_day and resolution is null;

  with resolved as (
    update public.field_deferrals d set removed_at=v_now, updated_at=v_now, revision=d.revision+1
    from private.field_task_locations l
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id)
      and l.event_day is not distinct from p_event_day
      and (d.team_id,d.event_id,d.task_id)=(l.team_id,l.event_id,l.task_id) and d.removed_at is null
    returning d.team_id,d.event_id,d.task_id,d.revision,d.signing_note
  )
  insert into private.field_deferral_outcomes(team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note)
    select team_id,event_id,task_id,revision,p_resolution,v_now,p_actor,signing_note from resolved;
end $$;
revoke all on function private.resolve_open_booth_deferrals(uuid,uuid,uuid,date,uuid,text) from public,anon,authenticated,service_role;

create or replace function private.field_product_edit_receipt(t uuid,e uuid,b uuid,day date) returns jsonb
language sql stable security invoker set search_path='' as $$
  with groups as materialized (
    select g.*,ed.fields from private.field_edit_products(t,e,b,day) g left join private.field_booth_product_edits ed on
      (ed.team_id,ed.event_id,ed.booth_id,ed.product_key,ed.roster)=(t,e,b,g.product_key,g.roster) and ed.event_day is not distinct from day
  ), lines as materialized (
    select g.wire_key,id.task_id,bt.version,bt.provisional_result,p.id purchase_id,p.quantity,p.unit_price_minor,
      r.id receipt_id,coalesce(r.note,p.note) note,member.quantity is null and r.id is not null pending, rp.product
    from groups g cross join lateral unnest(g.task_ids) id(task_id)
    join public.booth_tasks bt on bt.id=id.task_id left join private.field_latest_purchases(t,e) p on p.task_id=id.task_id
    left join private.field_booth_purchase_members member on member.task_id=id.task_id and member.active and (member.quantity is null or member.purchase_id=p.id)
    left join private.field_booth_purchase_receipts r on r.id=member.receipt_id
    left join lateral (select product from jsonb_array_elements(r.products) product where (product->>'key')::jsonb=g.product_key) rp on true
  ), defaults as (
    select wire_key, bool_and(purchase_id is not null or pending) recorded,
      bool_or(provisional_result='partial') filter(where purchase_id is null and not pending) partial,
      bool_or(coalesce(provisional_result='unavailable',false)) filter(where purchase_id is null and not pending) any_unavailable,
      bool_and(coalesce(provisional_result='unavailable',false)) filter(where purchase_id is null and not pending) all_unavailable
    from lines group by wire_key
  ), submitted as (
    select g.wire_key,g.requested,
      not coalesce(g.fields ? 'quantity',false) and (d.partial is true or (d.any_unavailable and not d.all_unavailable) is true) needs_quantity,
      coalesce((g.fields->>'quantity')::bigint,case when d.recorded or d.all_unavailable or d.partial then
        coalesce((select sum(l.quantity) from lines l where l.wire_key=g.wire_key and not l.pending),0)+
        coalesce((select sum(x.qty) from (select distinct l.receipt_id,(l.product->>'quantity')::bigint qty from lines l
          where l.wire_key=g.wire_key and l.pending) x),0)+
        -- A replacement of the whole product also replaces its unallocated ledger line.
        coalesce((select sum(u.quantity) from private.field_booth_unallocated_items u
          where u.receipt_id in (select l.receipt_id from lines l where l.wire_key=g.wire_key)
            and u.product_key::jsonb=g.product_key and not exists (
              select 1 from private.field_booth_purchase_members m where m.receipt_id=u.receipt_id
                and m.product_key=u.product_key and m.active and not (m.task_id=any(g.task_ids))
            )),0)
        else g.requested end) qty,
      case when g.fields?'actualUnitPriceMinor' then (g.fields->>'actualUnitPriceMinor')::bigint
        when obs.n=1 then obs.price when obs.n>1 then null else (g.product_key->>1)::bigint end price
    from groups g join defaults d using(wire_key) cross join lateral (
      select count(*) n,min(v.price) price from (select distinct case when l.receipt_id is not null then (l.product->>'actualUnitPriceMinor')::bigint
        else l.unit_price_minor end price from lines l where l.wire_key=g.wire_key and
        ((l.receipt_id is not null and l.product?'actualUnitPriceMinor') or (l.receipt_id is null and l.purchase_id is not null))) v
    ) obs
  )
  select case when exists(select 1 from groups where fields is not null) then
    jsonb_build_object('needsQuantity', bool_or(needs_quantity),
      'note',coalesce((select string_agg(distinct nullif(note,''),E'\n' order by nullif(note,'')) from lines),''),
      'imagePaths','[]'::jsonb,'amountSource','products','outcome',case when sum(qty)=0 then 'unavailable' when bool_and(qty>=requested) then 'purchased' else 'partial' end,
      'amountMinor',case when bool_and(qty=0 or price is not null) then sum(case when qty=0 then 0 else qty::numeric*price end) end,
      'products',jsonb_agg(jsonb_build_object('key',wire_key,'quantity',qty,'actualUnitPriceMinor',price) order by wire_key),
      'lines',(select jsonb_agg(jsonb_build_object('taskId',task_id,'version',version::text,'key',wire_key) order by task_id) from lines))
    end from submitted;
$$;

-- A progress-only historical checkbox is still outstanding until a purchase or pending allocation exists.
create function private.booth_has_unfinished_purchase(p_team_id uuid,p_event_id uuid,p_booth_id uuid,p_event_day date)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select 1 from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id)
      and l.event_day is not distinct from p_event_day and l.archived_at is null
      and (t.execution_status<>'done' or (
        not exists(select 1 from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=t.id)
        and not exists(select 1 from private.field_booth_purchase_members m where m.task_id=t.id and m.active and m.quantity is null))));
$$;
revoke all on function private.booth_has_unfinished_purchase(uuid,uuid,uuid,date) from public,anon,authenticated,service_role;

create function private.complete_field_booth_tasks(p_team_id uuid, p_event_id uuid, p_actor uuid, p_operation_id uuid,
  p_booth_id uuid, p_event_day date, p_digest text, p_skip_completed_edits boolean default false) returns integer
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_open_recorded_ids uuid[]; v_unrecorded_ids uuid[]; v_unrecorded_done_ids uuid[];
  v_staged_ids uuid[]; v_staged_count integer:=0; v_ambiguous boolean;
  v_staged_purchase jsonb; v_purchase_record jsonb; v_op uuid;
  v_changes jsonb; v_revision bigint; v_task_id uuid;
begin
  with roster as materialized (
    select t.id, t.execution_status,
      (p.task_id is not null or exists(select 1 from private.field_booth_purchase_members m
        where m.task_id=t.id and m.active and m.quantity is null)) as has_purchase_fact
    from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
    left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id)
      and l.event_day is not distinct from p_event_day and l.archived_at is null
  )
  select array_agg(id) filter(where execution_status<>'done' and has_purchase_fact),
    array_agg(id) filter(where not has_purchase_fact),
    array_agg(id) filter(where execution_status='done' and not has_purchase_fact)
  into v_open_recorded_ids,v_unrecorded_ids,v_unrecorded_done_ids
  from roster having count(*)>0;
  if not found then return 0; end if;
  if p_skip_completed_edits and v_open_recorded_ids is null and v_unrecorded_ids is null then return 0; end if;

  if exists(select 1 from private.field_booth_product_edits ed
      where (ed.team_id,ed.event_id,ed.booth_id)=(p_team_id,p_event_id,p_booth_id)
        and ed.event_day is not distinct from p_event_day) then
    select array_agg(id) into v_staged_ids
    from private.field_edit_products(p_team_id,p_event_id,p_booth_id,p_event_day) g
    join private.field_booth_product_edits ed on (ed.team_id,ed.event_id,ed.booth_id,ed.product_key,ed.roster)
      =(p_team_id,p_event_id,p_booth_id,g.product_key,g.roster) and ed.event_day is not distinct from p_event_day
    cross join lateral unnest(g.task_ids) ids(id);
  end if;
  if v_staged_ids is null and v_open_recorded_ids is null and v_unrecorded_ids is null then return 0; end if;
  if exists(select 1 from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived'))
    or exists(select 1 from public.settlement_versions where (team_id,event_id)=(p_team_id,p_event_id) and status='finalized')
    or private.field_settlement_day_frozen(p_team_id,p_event_id,p_event_day) then
    raise exception 'Event or settlement closed.' using errcode='23514';
  end if;
  if v_staged_ids is not null then
    select array_agg(id) into v_open_recorded_ids from unnest(v_open_recorded_ids) ids(id)
      where not (id=any(v_staged_ids));
  end if;

  -- Reopened purchases and pending allocations already own their quantities and amounts.
  if v_open_recorded_ids is not null then
    v_op:=coalesce(case when v_unrecorded_ids is null and v_staged_ids is null then p_operation_id end,gen_random_uuid());
    update public.booth_tasks set execution_status='done', version=version+1, updated_at=now()
      where id=any(v_open_recorded_ids);
    select jsonb_agg(jsonb_build_object('entity','booth_task','entityId',id,'action','upsert','eventDay',p_event_day) order by id)
      into v_changes from unnest(v_open_recorded_ids) ids(id);
    insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
      values(p_team_id,p_event_id,v_op,'field_booth_complete',v_changes) returning revision into v_revision;
    insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
      values(p_team_id,p_event_id,v_op,p_actor,'field_booth_complete',
        coalesce(p_digest,encode(sha256(convert_to(v_changes::text,'UTF8')),'hex')),'accepted',v_revision,
        jsonb_build_object('operationId',v_op,'boothId',p_booth_id,'changedCount',cardinality(v_open_recorded_ids)));
    foreach v_task_id in array v_open_recorded_ids loop
      perform private.enqueue_field_task_notifications(p_team_id,p_event_id,v_task_id,v_op,p_actor,
        private.field_task_assignees_for_notification(p_team_id,p_event_id,v_task_id),'progress','指派给你的摊位任务已完成。');
    end loop;
  end if;

  if v_staged_ids is not null then
    -- On an already-done booth the writer would otherwise replace every product. Restrict
    -- the editable roster to the matched groups, keeping their fingerprint and versions.
    update public.booth_tasks set execution_status='assigned' where id=any(v_staged_ids) and execution_status='done';
    v_staged_purchase:=private.field_product_edit_receipt(p_team_id,p_event_id,p_booth_id,p_event_day);
    if v_staged_purchase is null then raise exception 'Staged product roster changed.' using errcode='40001'; end if;
    if v_staged_purchase->'needsQuantity'='true'::jsonb then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    v_staged_purchase:=v_staged_purchase-'needsQuantity';
    perform private.record_field_booth_purchase(p_team_id,p_event_id,p_actor,coalesce(p_operation_id,gen_random_uuid()),
      (v_staged_purchase#>>'{lines,0,taskId}')::uuid,v_staged_purchase);
    v_staged_count:=jsonb_array_length(v_staged_purchase->'lines');
    -- Staged receipts cover outstanding members. Repair historical done siblings separately.
    select array_agg(id) into v_unrecorded_ids from unnest(v_unrecorded_done_ids) ids(id)
      where not exists(select 1 from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=ids.id)
        and not exists(select 1 from private.field_booth_purchase_members m where m.task_id=ids.id and m.active and m.quantity is null);
    v_unrecorded_done_ids:=v_unrecorded_ids;
  end if;
  if v_unrecorded_ids is not null then
    if exists(select 1 from public.booth_tasks where id=any(v_unrecorded_ids) and provisional_result='partial') then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    -- The receipt writer selects outstanding rows. Include historical done rows with missing facts
    -- in that roster without consuming a version before it validates and materializes the receipt.
    update public.booth_tasks set execution_status='assigned' where id=any(v_unrecorded_done_ids);
    with demand as (
      select bt.id,bt.version,d.item_name,d.quantity_requested,coalesce(bt.provisional_result='unavailable',false) unavailable,
        case when d.has_reference_price then d.reference_unit_price_minor
          when raw.customer_demand_id is null then d.max_unit_price_minor end as price,
        coalesce(raw.unit_label,'件') as unit
      from public.booth_tasks bt
      join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(bt.team_id,bt.event_id,bt.source_request_id)
      join public.source_requests raw on raw.id=d.id where bt.id=any(v_unrecorded_ids)
    ), lines as (
      select demand.*,concat('[',to_json(item_name)::text,',',coalesce(price::text,'null'),',',to_json(unit)::text,']') wire_key
      from demand
    ), products as (
      select wire_key,price,sum(quantity_requested) requested,case when bool_and(unavailable) then 0 else sum(quantity_requested) end qty,
        bool_or(unavailable) and not bool_and(unavailable) ambiguous
      from lines group by wire_key,price
    )
    select bool_or(ambiguous),jsonb_build_object('outcome',case when sum(qty)=0 then 'unavailable'
        when bool_and(qty>=requested) then 'purchased' else 'partial' end,
      'amountSource','products','amountMinor',case when bool_and(qty=0 or price is not null)
        then sum(case when qty=0 then 0 else qty::numeric*price end) end,
      'note','','imagePaths','[]'::jsonb,
      'products',jsonb_agg(jsonb_build_object('key',wire_key,'quantity',qty,'actualUnitPriceMinor',price) order by wire_key),
      'lines',(select jsonb_agg(jsonb_build_object('taskId',id,'version',version::text,'key',wire_key) order by id) from lines))
    into v_ambiguous,v_purchase_record from products;
    if v_ambiguous then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    v_op:=coalesce(case when v_open_recorded_ids is null and v_staged_count=0 then p_operation_id end,gen_random_uuid());
    perform private.record_field_booth_purchase(p_team_id,p_event_id,p_actor,v_op,
      (v_purchase_record#>>'{lines,0,taskId}')::uuid,v_purchase_record);
  end if;
  return v_staged_count+coalesce(cardinality(v_open_recorded_ids),0)+coalesce(cardinality(v_unrecorded_ids),0);
end $$;
revoke all on function private.complete_field_booth_tasks(uuid,uuid,uuid,uuid,uuid,date,text,boolean) from public,anon,authenticated,service_role;

-- Preserve the staged-edit writer for older completion commands, including its original reminder semantics.
alter function private.record_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,jsonb) rename to record_field_booth_purchase_before_deferral_sync;
revoke all on function private.record_field_booth_purchase_before_deferral_sync(uuid,uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function private.record_field_booth_purchase(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_anchor_task_id uuid,p_record jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); anchor private.field_task_locations%rowtype; result jsonb; v_had_open boolean;
begin
  if actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode='42501'; end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  select * into anchor from private.field_task_locations where (team_id,event_id,task_id)=(p_team_id,p_event_id,p_anchor_task_id);
  if anchor.task_id is null or private.can_operate_event_day(p_team_id,p_event_id,actor,anchor.event_day) is not true then raise exception 'Activity day unavailable.' using errcode='42501'; end if;
  if exists(select 1 from public.operation_receipts where (team_id,event_id,op_id)=(p_team_id,p_event_id,p_operation_id)) then
    return private.record_field_booth_purchase_before_deferral_sync(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_anchor_task_id,p_record);
  end if;
  v_had_open:=private.booth_has_unfinished_purchase(p_team_id,p_event_id,anchor.booth_group_id,anchor.event_day);
  result:=private.record_field_booth_purchase_before_deferral_sync(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_anchor_task_id,p_record);
  if v_had_open and not private.booth_has_unfinished_purchase(p_team_id,p_event_id,anchor.booth_group_id,anchor.event_day) then
    perform private.resolve_open_booth_deferrals(p_team_id,p_event_id,anchor.booth_group_id,anchor.event_day,actor,'signed');
  end if;
  return result;
end $$;

revoke all on function private.record_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.record_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,jsonb) to authenticated;

alter function private.field_command(uuid,uuid,uuid,jsonb) rename to field_command_before_deferral_sync;
revoke all on function private.field_command_before_deferral_sync(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create function private.field_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); anchor private.field_task_locations%rowtype; result jsonb; terminal text; v_had_open boolean:=false;
begin
  if p_command->>'type' is distinct from 'record' then
    return private.field_command_before_deferral_sync(p_team_id,p_event_id,p_operation_id,p_command);
  end if;
  if not private.has_full_event_access(p_team_id,p_event_id,actor) and not private.has_day_event_access(p_team_id,p_event_id,actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  if not exists(select 1 from public.operation_receipts where (team_id,event_id,op_id)=(p_team_id,p_event_id,p_operation_id)) then
    select l.* into anchor from private.field_task_locations l
      where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,(p_command->>'taskId')::uuid)
        and l.archived_at is null;
    if found then v_had_open:=private.booth_has_unfinished_purchase(p_team_id,p_event_id,anchor.booth_group_id,anchor.event_day); end if;
  end if;
  result:=private.field_command_before_deferral_sync(p_team_id,p_event_id,p_operation_id,p_command);
  if v_had_open and not private.booth_has_unfinished_purchase(p_team_id,p_event_id,anchor.booth_group_id,anchor.event_day) then
    select case when bool_and(t.result_status='cancelled') then 'cancelled' else 'signed' end into terminal
    from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,anchor.booth_group_id)
      and l.event_day is not distinct from anchor.event_day and l.archived_at is null;
    perform private.resolve_open_booth_deferrals(p_team_id,p_event_id,anchor.booth_group_id,anchor.event_day,actor,terminal);
  end if;
  return result;
end $$;
revoke all on function private.field_command(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function private.execute_field_booth_action_base(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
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
      if v_kind='cancel' then
        -- The booth action owns this resolution even when an earlier member was purchased.
        perform private.field_command_before_deferral_sync(p_team_id,p_event_id,gen_random_uuid(),
          v_command||jsonb_build_object('taskId',v_task.id,'version',v_task.version::text));
      else
        perform public.field_command(p_team_id,p_event_id,gen_random_uuid(),v_command||jsonb_build_object('taskId',v_task.id,'version',v_task.version::text));
      end if;
      v_count:=v_count+1;
    end loop;
  end if;
  v_response:=jsonb_build_object('operationId',p_operation_id,'boothId',p_booth_id,'changedCount',v_count);
  insert into private.field_booth_action_receipts(team_id,event_id,operation_id,actor_id,digest,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_digest,v_response);
  return v_response;
end $$;

create or replace function private.execute_field_booth_action(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
  p_booth_id uuid,p_event_day date,p_versions jsonb,p_action jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor(); v_kind text:=p_action->>'type';
  v_digest text; v_previous private.field_booth_action_receipts%rowtype;
  v_versions jsonb; v_next_versions jsonb; v_count integer; v_response jsonb; v_legacy_ids uuid[]; v_legacy_purchase jsonb;
begin
  if v_actor is distinct from p_expected_user_id or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day) then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  if p_operation_id is null or p_booth_id is null or jsonb_typeof(p_versions) is distinct from 'object' or p_versions='{}'::jsonb
    or jsonb_typeof(p_action) is distinct from 'object' or v_kind is null or v_kind not in ('mark','cancel','assign','remove','completion','complete_purchase')
    or v_kind='complete_purchase' and p_action->'completed' is distinct from 'true'::jsonb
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

  if v_kind not in ('completion','complete_purchase') then
    -- The base remove writer retires legacy reminders and logs their removal. Remember
    -- which were open so their terminal revision can also carry the cancelled outcome.
    if v_kind='remove' then
      select array_agg(d.task_id) into v_legacy_ids from public.field_deferrals d
        where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.removed_at is null and v_versions ? d.task_id::text;
    end if;
    v_response:=private.execute_field_booth_action_base(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_booth_id,p_event_day,p_versions,p_action);
    if v_legacy_ids is not null then
      insert into private.field_deferral_outcomes(team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note)
        select team_id,event_id,task_id,revision,'cancelled',removed_at,v_actor,signing_note from public.field_deferrals
        where (team_id,event_id)=(p_team_id,p_event_id) and task_id=any(v_legacy_ids) and removed_at is not null;
    end if;
    if v_kind='remove' or (v_kind='cancel' and coalesce((v_response->>'changedCount')::integer,0)>0 and not exists(
      select 1 from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
      where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id)
        and l.event_day is not distinct from p_event_day and l.archived_at is null and t.execution_status<>'done')) then
      perform private.resolve_open_booth_deferrals(p_team_id,p_event_id,p_booth_id,p_event_day,v_actor,'cancelled');
    end if;
    return v_response;
  end if;
  if exists(select 1 from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived'))
    or exists(select 1 from public.settlement_versions where (team_id,event_id)=(p_team_id,p_event_id) and status='finalized')
    or private.field_settlement_day_frozen(p_team_id,p_event_id,p_event_day) then
    raise exception 'Event or settlement closed.' using errcode='23514';
  end if;

  if v_kind='completion' and p_action->'completed'='true'::jsonb and exists(
    select 1 from private.field_booth_product_edits where (team_id,event_id,booth_id)=(p_team_id,p_event_id,p_booth_id)
      and event_day is not distinct from p_event_day) then
    v_legacy_purchase:=private.field_product_edit_receipt(p_team_id,p_event_id,p_booth_id,p_event_day);
  end if;
  if v_kind='complete_purchase' then
    v_count:=private.complete_field_booth_tasks(p_team_id,p_event_id,v_actor,p_operation_id,p_booth_id,p_event_day,v_digest);
    if v_count>0 then
      perform private.resolve_open_booth_deferrals(p_team_id,p_event_id,p_booth_id,p_event_day,v_actor,'signed');
    end if;
  elsif v_legacy_purchase is not null then
    if v_legacy_purchase->'needsQuantity'='true'::jsonb then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    perform private.record_field_booth_purchase_before_deferral_sync(p_team_id,p_event_id,v_actor,p_operation_id,
      (v_legacy_purchase#>>'{lines,0,taskId}')::uuid,v_legacy_purchase-'needsQuantity');
    v_count:=jsonb_array_length(v_legacy_purchase->'lines');
  else
    -- Reuse the progress-only write, including its event log, receipt and notifications.
    v_response:=private.execute_field_booth_action_base(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_booth_id,p_event_day,p_versions,p_action);
    v_count:=(v_response->>'changedCount')::integer;
  end if;
  select jsonb_object_agg(t.id::text,t.version::text) into v_next_versions from public.booth_tasks t
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id) and l.event_day is not distinct from p_event_day and t.archived_at is null;
  v_response:=jsonb_build_object('operationId',p_operation_id,'boothId',p_booth_id,'changedCount',v_count,
    'taskVersions',coalesce(v_next_versions,'{}'::jsonb));
  insert into private.field_booth_action_receipts(team_id,event_id,operation_id,actor_id,digest,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_digest,v_response)
    on conflict(team_id,event_id,operation_id) do update set response=excluded.response;
  return v_response;
end $$;

create or replace function private.write_field_booth_deferral(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor(); v_manage boolean; v_event public.events%rowtype;
  v_kind text:=p_command->>'kind'; v_receipt private.field_deferral_receipts%rowtype;
  v_current public.field_booth_deferrals%rowtype; v_old public.field_deferrals%rowtype; v_loc private.field_task_locations%rowtype;
  v_task uuid:=(p_command->>'taskId')::uuid; v_booth uuid:=(p_command->>'boothId')::uuid;
  v_legacy uuid:=(p_command->>'legacyTaskId')::uuid; v_revision bigint:=(p_command->>'revision')::bigint;
  v_due timestamptz; v_lead integer; v_template text; v_note text; v_resolution text;
  v_audience text; v_user uuid; v_venue uuid; v_owner uuid; v_existing_revision bigint; v_versions jsonb;
begin
  if jsonb_typeof(p_command) is distinct from 'object' or p_operation_id is null
    or pg_column_size(case when v_kind='resolve_complete' then p_command-'taskVersions' else p_command end)>8192
    or v_kind is null or v_kind not in ('save','resolve','resolve_complete','schedule')
    or v_kind='resolve_complete' and (p_command->>'resolution' is distinct from 'signed'
      or jsonb_typeof(p_command->'taskVersions') is distinct from 'object') then
    raise exception 'Invalid booth follow-up.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor) then raise exception 'Activity unavailable.' using errcode='42501'; end if;
  select * into strict v_event from public.events where (team_id,id)=(p_team_id,p_event_id);
  v_manage:=coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
  select * into v_receipt from private.field_deferral_receipts where (team_id,event_id,operation_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_receipt.actor_id<>v_actor or v_receipt.command is distinct from p_command then
      raise exception 'Follow-up operation already used.' using errcode='22023';
    end if;
    return private.get_field_booth_deferrals(p_team_id,p_event_id);
  end if;
  if v_kind='schedule' then
    -- The existing schedule writer validates legacy follow-ups and all event-level permissions.
    perform private.write_field_deferral(p_team_id,p_event_id,p_operation_id,p_command);
    select * into strict v_event from public.events where (team_id,id)=(p_team_id,p_event_id);
    if exists(select 1 from public.field_booth_deferrals d where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.resolution is null
      and not private.field_deferral_time_allowed(v_event,d.event_day,d.due_at)) then
      raise exception 'A booth follow-up falls outside the new schedule.' using errcode='22023';
    end if;
    return private.get_field_booth_deferrals(p_team_id,p_event_id);
  end if;
  select * into v_current from public.field_booth_deferrals d where (d.team_id,d.event_id,d.booth_id)=(p_team_id,p_event_id,v_booth);
  select * into v_loc from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task)
    and l.archived_at is null;
  if not found and v_current.id=v_task then
    v_loc.event_day:=v_current.event_day; v_loc.booth_group_id:=v_current.booth_id;
    v_loc.hall_id:=v_current.hall_id; v_loc.map_id:=v_current.map_id; v_loc.booth_code:=v_current.booth_code;
  end if;
  if v_loc.booth_group_id is null or v_booth is distinct from v_loc.booth_group_id or not (p_command ? 'eventDay')
    or (p_command->>'eventDay')::date is distinct from v_loc.event_day
    or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_loc.event_day) then
    raise exception 'Booth unavailable.' using errcode='42501';
  end if;
  if v_legacy is not null then
    select d.* into v_old from public.field_deferrals d join private.field_task_locations l
      on (l.team_id,l.event_id,l.task_id)=(d.team_id,d.event_id,d.task_id)
      where (d.team_id,d.event_id,d.task_id,l.booth_group_id)=(p_team_id,p_event_id,v_legacy,v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null and d.removed_at is null;
    if not found then raise exception 'Follow-up changed.' using errcode='40001'; end if;
    v_owner:=v_old.recipient_id; v_existing_revision:=v_old.revision;
  elsif v_current.id is not null and v_current.resolution is null then
    v_owner:=v_current.recipient_id; v_existing_revision:=v_current.revision;
  elsif exists(select 1 from private.field_booth_deferral_entries d where
      (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth) and d.legacy and d.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='40001';
  end if;
  if v_owner is not null and v_owner<>v_actor and not v_manage then
    raise exception 'Follow-up belongs to another participant.' using errcode='42501';
  end if;
  if v_revision is distinct from v_existing_revision or (v_kind in ('resolve','resolve_complete') and v_existing_revision is null)
    or (v_kind='save' and v_legacy is not null and v_current.id is not null and v_current.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='40001';
  end if;
  if v_kind in ('resolve','resolve_complete') then
    v_resolution:=p_command->>'resolution';
    if v_resolution is null or v_resolution not in ('signed','cancelled') then raise exception 'Invalid follow-up outcome.' using errcode='22023'; end if;
    if v_kind='resolve_complete' then
      select coalesce(jsonb_object_agg(t.id::text,t.version::text),'{}'::jsonb) into v_versions
      from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
      where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null;
      if v_versions is distinct from p_command->'taskVersions' then
        raise exception 'Booth membership or tasks changed.' using errcode='40001';
      end if;
      perform private.complete_field_booth_tasks(p_team_id,p_event_id,v_actor,null,v_booth,v_loc.event_day,null,true);
      -- A purchase may already have closed the target. Only advance still-open reminders.
      perform private.resolve_open_booth_deferrals(p_team_id,p_event_id,v_booth,v_loc.event_day,v_actor,'signed');
    elsif v_legacy is not null then
      perform private.write_field_deferral(p_team_id,p_event_id,gen_random_uuid(),jsonb_build_object('kind','resolve','taskId',v_legacy,
        'revision',v_revision,'resolution',v_resolution));
    else
      update public.field_booth_deferrals set revision=revision+1,resolution=v_resolution,resolved_at=clock_timestamp()
        where (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth);
    end if;
  else
    v_due:=(p_command->>'dueAt')::timestamptz; v_lead:=(p_command->>'leadMinutes')::integer;
    v_template:=btrim(p_command->>'messageTemplate'); v_note:=coalesce(btrim(p_command->>'signingNote'),'');
    v_audience:=p_command->'audience'->>'kind'; v_user:=(p_command->'audience'->>'userId')::uuid; v_venue:=(p_command->'audience'->>'venueId')::uuid;
    if not private.field_deferral_time_allowed(v_event,v_loc.event_day,v_due) or v_lead is null or v_lead not between 0 and 45 or v_lead%5<>0
      or v_template is null or length(v_template) not between 1 and 300 or length(v_note)>500 or v_audience is null or v_audience not in ('self','all','person','venue')
      or (v_audience='person') is distinct from (v_user is not null) or (v_audience='venue') is distinct from (v_venue is not null) then
      raise exception 'Invalid follow-up time or audience.' using errcode='22023';
    end if;
    if v_user is not null and not private.can_view_event_day_reminders(p_team_id,p_event_id,v_user,v_loc.event_day)
      or v_venue is not null and not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
        where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,v_venue) and m.event_day is not distinct from v_loc.event_day) then
      raise exception 'Reminder audience unavailable.' using errcode='22023';
    end if;
    if v_legacy is not null then
      update public.field_deferrals set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
        where (team_id,event_id,task_id)=(p_team_id,p_event_id,v_legacy);
    end if;
    insert into public.field_booth_deferrals as d(team_id,event_id,booth_id,id,event_day,map_id,hall_id,booth_code,recipient_id,due_at,lead_minutes,
      message_template,signing_note,audience_kind,audience_user_id,audience_venue_id,revision)
    values(p_team_id,p_event_id,v_booth,case when v_legacy is not null and not exists(select 1 from public.field_booth_deferrals prior where prior.id=v_legacy)
        then v_legacy else gen_random_uuid() end,v_loc.event_day,v_loc.map_id,v_loc.hall_id,v_loc.booth_code,
      case when v_audience='self' then v_actor else coalesce(v_owner,v_actor) end,v_due,v_lead,v_template,v_note,v_audience,v_user,v_venue,coalesce(v_revision,0)+1)
    on conflict(team_id,event_id,booth_id) do update set revision=greatest(d.revision+1,excluded.revision),resolution=null,resolved_at=null,
      event_day=excluded.event_day,map_id=excluded.map_id,hall_id=excluded.hall_id,booth_code=excluded.booth_code,recipient_id=excluded.recipient_id,
      due_at=excluded.due_at,lead_minutes=excluded.lead_minutes,message_template=excluded.message_template,signing_note=excluded.signing_note,
      audience_kind=excluded.audience_kind,audience_user_id=excluded.audience_user_id,audience_venue_id=excluded.audience_venue_id;
  end if;
  insert into private.field_deferral_receipts(team_id,event_id,operation_id,actor_id,command) values(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
  return private.get_field_booth_deferrals(p_team_id,p_event_id);
end $$;

notify pgrst, 'reload schema';
commit;
