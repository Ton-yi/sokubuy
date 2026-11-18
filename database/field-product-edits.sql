-- Observed product fields may be shared before a visit is confirmed. They do not
-- change order demand, completion, allocation, or financial totals on their own.
begin;
create table private.field_booth_product_edits (
  team_id uuid not null, event_id uuid not null, booth_id uuid not null, event_day date,
  product_key jsonb not null, roster jsonb not null, fields jsonb not null,
  unique nulls not distinct (team_id,event_id,booth_id,event_day,product_key),
  foreign key(team_id,event_id) references public.events(team_id,id) on delete cascade
);
alter table private.field_booth_product_edits enable row level security;
revoke all on private.field_booth_product_edits from public,anon,authenticated,service_role;

-- Use the receipt writer's product identity and outstanding-only roster. Include
-- original demand and the last receipt in the fingerprint, not unrelated changes
-- such as assignment or an added comment.
create function private.field_edit_products(t uuid,e uuid,b uuid,day date)
returns table(product_key jsonb, roster jsonb, requested bigint, task_ids uuid[], wire_key text)
language sql stable security invoker set search_path='' as $$
  with lines as (
    select bt.id,bt.execution_status,d.quantity_requested qty,d.item_name,
      case when d.has_reference_price then d.reference_unit_price_minor when r.customer_demand_id is null then d.max_unit_price_minor end price,
      coalesce(r.unit_label,'件') unit,
      bool_or(bt.execution_status<>'done') over() has_open
    from private.field_task_locations l join public.booth_tasks bt on bt.id=l.task_id
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(t,e,bt.source_request_id)
    join public.source_requests r on r.id=d.id
    where (l.team_id,l.event_id,l.booth_group_id)=(t,e,b) and l.event_day is not distinct from day and l.archived_at is null
  )
  select jsonb_build_array(s.item_name,s.price,s.unit),jsonb_object_agg(s.id::text,jsonb_build_array(s.qty,m.receipt_id,p.id)),sum(s.qty)::bigint,
    array_agg(s.id order by s.id),concat('[',to_json(s.item_name)::text,',',coalesce(s.price::text,'null'),',',to_json(s.unit)::text,']')
  from lines s left join private.field_booth_purchase_members m on m.task_id=s.id and m.active
    left join private.field_latest_purchases(t,e) p on p.task_id=s.id
  where not s.has_open or s.execution_status<>'done'
  group by s.item_name,s.price,s.unit;
$$;

create function private.field_edits_snapshot(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare base jsonb:=private.field_booth_purchase_snapshot(p_team_id,p_event_id); adjusted jsonb;
begin
  if not exists(select 1 from private.field_booth_product_edits where (team_id,event_id)=(p_team_id,p_event_id)) then return base; end if;
  with scopes as (
    select distinct ed.booth_id,ed.event_day from private.field_booth_product_edits ed
    where (ed.team_id,ed.event_id)=(p_team_id,p_event_id) and private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),ed.event_day)
  ), edits as (
    select unnest(g.task_ids) id,ed.fields from scopes s cross join lateral private.field_edit_products(p_team_id,p_event_id,s.booth_id,s.event_day) g
    join private.field_booth_product_edits ed on (ed.team_id,ed.event_id,ed.booth_id,ed.product_key,ed.roster)=(p_team_id,p_event_id,s.booth_id,g.product_key,g.roster)
      and ed.event_day is not distinct from s.event_day
  )
  select coalesce(jsonb_agg(case when edits.id is null then task else task||jsonb_build_object('boothProductEdit',edits.fields) end order by ord),'[]')
    into adjusted from jsonb_array_elements(base->'tasks') with ordinality tasks(task,ord) left join edits on edits.id=(task->>'taskId')::uuid;
  return jsonb_set(base,'{tasks}',adjusted);
end $$;
create or replace function public.field_snapshot(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$ select private.field_edits_snapshot(p_team_id,p_event_id) $$;

create function private.save_field_booth_product_edit(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
  p_anchor_task_id uuid,p_versions jsonb,p_key text,p_field text,p_value bigint,p_expected_revision uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); anchor private.field_task_locations%rowtype; g record; previous jsonb; result jsonb; roster_versions jsonb;
  field_name text; revision_name text; digest text:=encode(sha256(convert_to(jsonb_build_array('field_product_edit',p_anchor_task_id,p_versions,p_key,p_field,p_value,p_expected_revision)::text,'UTF8')),'hex');
  replay jsonb; revision bigint;
begin
  if actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode='42501'; end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  select * into anchor from private.field_task_locations where (team_id,event_id,task_id)=(p_team_id,p_event_id,p_anchor_task_id);
  if anchor.task_id is null or private.can_operate_event_day(p_team_id,p_event_id,actor,anchor.event_day) is not true then raise exception 'Activity day unavailable.' using errcode='42501'; end if;
  replay:=private.booth_operation_replay(p_team_id,p_event_id,p_operation_id,actor,'field_product_edit',digest);
  if replay is not null then
    select response into strict result from private.field_booth_action_receipts
      where (team_id,event_id,operation_id,actor_id)=(p_team_id,p_event_id,p_operation_id,actor);
    return result;
  end if;
  if exists(select 1 from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived')) or
    exists(select 1 from public.settlement_versions where (team_id,event_id)=(p_team_id,p_event_id) and status='finalized') or
    private.field_settlement_day_frozen(p_team_id,p_event_id,anchor.event_day) then raise exception 'Closed ledger.' using errcode='23514'; end if;
  select jsonb_object_agg(bt.id::text,bt.version::text) into roster_versions from private.field_task_locations l join public.booth_tasks bt on bt.id=l.task_id
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,anchor.booth_group_id) and l.event_day is not distinct from anchor.event_day and l.archived_at is null;
  if roster_versions is distinct from p_versions or anchor.archived_at is not null then raise exception 'Booth changed.' using errcode='40001'; end if;
  select * into g from private.field_edit_products(p_team_id,p_event_id,anchor.booth_group_id,anchor.event_day) where product_key=p_key::jsonb;
  if not found then raise exception 'Product changed.' using errcode='40001'; end if;
  if p_field='price' then
    if p_value not between 0 and 9007199254740991 then raise exception 'Invalid price.' using errcode='22023'; end if;
    field_name:='actualUnitPriceMinor'; revision_name:='priceRevision';
  elsif p_field='quantity' then
    if p_value is null or p_value not between 0 and g.requested then raise exception 'Invalid quantity.' using errcode='22023'; end if;
    field_name:='quantity'; revision_name:='quantityRevision';
  else raise exception 'Unknown product field.' using errcode='22023'; end if;
  select ed.fields into previous from private.field_booth_product_edits ed where
    (ed.team_id,ed.event_id,ed.booth_id,ed.product_key,ed.roster)=(p_team_id,p_event_id,anchor.booth_group_id,g.product_key,g.roster) and ed.event_day is not distinct from anchor.event_day;
  if previous->>revision_name is distinct from p_expected_revision::text then raise exception 'Product field changed.' using errcode='40001'; end if;
  result:=coalesce(previous,'{}')||jsonb_build_object('key',g.wire_key,field_name,p_value,revision_name,p_operation_id);
  insert into private.field_booth_product_edits values(p_team_id,p_event_id,anchor.booth_group_id,anchor.event_day,g.product_key,g.roster,result)
    on conflict(team_id,event_id,booth_id,event_day,product_key) do update set roster=excluded.roster,fields=excluded.fields;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes) values(p_team_id,p_event_id,p_operation_id,'field_product_edit',
    jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',g.task_ids[1],'action','upsert','eventDay',anchor.event_day))) returning event_changes.revision into revision;
  -- The event-level operation log exposes only the acknowledgement. Keep actual
  -- field values in the private receipt read after the day-level access check.
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,actor,'field_product_edit',digest,'accepted',revision,jsonb_build_object('operationId',p_operation_id));
  insert into private.field_booth_action_receipts(team_id,event_id,operation_id,actor_id,digest,response)
    values(p_team_id,p_event_id,p_operation_id,actor,digest,result);
  return result;
end $$;
create function public.save_field_booth_product_edit(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_anchor_task_id uuid,p_versions jsonb,
  p_key text,p_field text,p_value bigint,p_expected_revision uuid) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.save_field_booth_product_edit(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_anchor_task_id,p_versions,p_key,p_field,p_value,p_expected_revision);
$$;

-- A confirmed receipt consumes the exact shared edits in its transaction.
-- Older clients can still acknowledge matching values without revision metadata.
alter function private.record_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,jsonb) rename to record_field_booth_purchase_base;
create function private.record_field_booth_purchase(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_anchor_task_id uuid,p_record jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); anchor private.field_task_locations%rowtype; row_edit record; product jsonb; accepted jsonb; result jsonb;
begin
  if actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode='42501'; end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  select * into anchor from private.field_task_locations where (team_id,event_id,task_id)=(p_team_id,p_event_id,p_anchor_task_id);
  if anchor.task_id is null or private.can_operate_event_day(p_team_id,p_event_id,actor,anchor.event_day) is not true then raise exception 'Activity day unavailable.' using errcode='42501'; end if;
  if exists(select 1 from public.operation_receipts where (team_id,event_id,op_id)=(p_team_id,p_event_id,p_operation_id)) then
    return private.record_field_booth_purchase_base(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_anchor_task_id,p_record);
  end if;
  for row_edit in select ed.* from private.field_booth_product_edits ed join private.field_edit_products(p_team_id,p_event_id,anchor.booth_group_id,anchor.event_day) g
    using(product_key,roster) where (ed.team_id,ed.event_id,ed.booth_id)=(p_team_id,p_event_id,anchor.booth_group_id) and ed.event_day is not distinct from anchor.event_day
  loop
    select item into product from jsonb_array_elements(p_record->'products') item where (item->>'key')::jsonb=row_edit.product_key;
    accepted:=p_record->'productEditRevisions'->(product->>'key');
    if ((row_edit.fields?'quantity' and row_edit.fields->'quantity' is distinct from product->'quantity') and
        row_edit.fields->>'quantityRevision' is distinct from accepted->>'quantityRevision') or
       ((row_edit.fields?'actualUnitPriceMinor' and row_edit.fields->'actualUnitPriceMinor' is distinct from product->'actualUnitPriceMinor') and
        row_edit.fields->>'priceRevision' is distinct from accepted->>'priceRevision') then raise exception 'Review shared edits before completing.' using errcode='40001'; end if;
  end loop;
  result:=private.record_field_booth_purchase_base(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_anchor_task_id,p_record);
  delete from private.field_booth_product_edits ed where (ed.team_id,ed.event_id,ed.booth_id)=(p_team_id,p_event_id,anchor.booth_group_id)
    and ed.event_day is not distinct from anchor.event_day;
  return result;
end $$;

-- Build the ordinary receipt for an explicit completion with staged values.
-- Reuse captured receipt prices and aggregate one unallocated product only once.
create function private.field_product_edit_receipt(t uuid,e uuid,b uuid,day date) returns jsonb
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
    select bool_and(purchase_id is not null or receipt_id is not null) recorded, bool_or(provisional_result='partial') is true partial,
      bool_and(coalesce(provisional_result='unavailable',false)) unavailable from lines
  ), submitted as (
    select g.wire_key,g.requested,
      coalesce((g.fields->>'quantity')::bigint,case when d.recorded or d.partial then
        coalesce((select sum(l.quantity) from lines l where l.wire_key=g.wire_key and not l.pending),0)+
        coalesce((select sum(x.qty) from (select distinct l.receipt_id,(l.product->>'quantity')::bigint qty from lines l
          where l.wire_key=g.wire_key and l.pending) x),0)
        when d.unavailable then 0 else g.requested end) qty,
      case when g.fields?'actualUnitPriceMinor' then (g.fields->>'actualUnitPriceMinor')::bigint
        when obs.n=1 then obs.price when obs.n>1 then null else (g.product_key->>1)::bigint end price
    from groups g cross join defaults d cross join lateral (
      select count(*) n,min(v.price) price from (select distinct case when l.receipt_id is not null then (l.product->>'actualUnitPriceMinor')::bigint
        else l.unit_price_minor end price from lines l where l.wire_key=g.wire_key and
        ((l.receipt_id is not null and l.product?'actualUnitPriceMinor') or (l.receipt_id is null and l.purchase_id is not null))) v
    ) obs
  )
  select case when exists(select 1 from groups where fields is not null) then
    jsonb_build_object('needsQuantity', (select partial and not recorded from defaults) and not exists(select 1 from groups where fields?'quantity')
        and sum(qty)=0,
      'note',coalesce((select string_agg(distinct nullif(note,''),E'\n' order by nullif(note,'')) from lines),''),
      'imagePaths','[]'::jsonb,'amountSource','products','outcome',case when sum(qty)=0 then 'unavailable' when sum(qty)=sum(requested) then 'purchased' else 'partial' end,
      'amountMinor',case when bool_and(qty=0 or price is not null) then sum(case when qty=0 then 0 else qty::numeric*price end) end,
      'products',jsonb_agg(jsonb_build_object('key',wire_key,'quantity',qty,'actualUnitPriceMinor',price) order by wire_key),
      'lines',(select jsonb_agg(jsonb_build_object('taskId',task_id,'version',version::text,'key',wire_key) order by task_id) from lines))
    end from submitted;
$$;

alter function private.execute_field_booth_action(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb) rename to execute_field_booth_action_base;
create function private.execute_field_booth_action(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
  p_booth_id uuid,p_event_day date,p_versions jsonb,p_action jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); purchase jsonb; response jsonb; digest text; live_versions jsonb;
begin
  if p_action @> '{"type":"completion","completed":true}' then
    if actor is distinct from p_expected_user_id or private.can_operate_event_day(p_team_id,p_event_id,actor,p_event_day) is not true then raise exception 'Activity day unavailable.' using errcode='42501'; end if;
    perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
    if exists(select 1 from private.field_booth_product_edits ed where (ed.team_id,ed.event_id,ed.booth_id)=(p_team_id,p_event_id,p_booth_id)
        and ed.event_day is not distinct from p_event_day) and
      not exists(select 1 from private.field_booth_action_receipts where (team_id,event_id,operation_id)=(p_team_id,p_event_id,p_operation_id)) then
      purchase:=private.field_product_edit_receipt(p_team_id,p_event_id,p_booth_id,p_event_day);
      if purchase is not null then
        if purchase->'needsQuantity'='true'::jsonb then raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101'; end if;
        purchase:=purchase-'needsQuantity';
        select jsonb_object_agg(bt.id::text,bt.version::text) into live_versions from private.field_task_locations l join public.booth_tasks bt on bt.id=l.task_id
          where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id) and l.event_day is not distinct from p_event_day and l.archived_at is null;
        if live_versions is distinct from p_versions then raise exception 'Booth changed.' using errcode='40001'; end if;
        perform private.record_field_booth_purchase(p_team_id,p_event_id,actor,p_operation_id,(purchase#>>'{lines,0,taskId}')::uuid,purchase);
        response:=jsonb_build_object('operationId',p_operation_id,'boothId',p_booth_id,'changedCount',jsonb_array_length(purchase->'lines'));
        digest:=encode(sha256(convert_to(jsonb_build_array(p_booth_id,p_event_day,p_versions,p_action)::text,'UTF8')),'hex');
        insert into private.field_booth_action_receipts(team_id,event_id,operation_id,actor_id,digest,response) values(p_team_id,p_event_id,p_operation_id,actor,digest,response);
        return response;
      end if;
    end if;
  end if;
  return private.execute_field_booth_action_base(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_booth_id,p_event_day,p_versions,p_action);
end $$;

-- Move drafts together with the tasks when an undated event adopts a schedule.
alter function private.adopt_undated_event_maps(uuid,uuid,date) rename to adopt_undated_maps_before_product_edits;
create function private.adopt_undated_event_maps(p_team uuid,p_event uuid,p_day date) returns void
language plpgsql volatile security invoker set search_path='' as $$
begin
  perform private.adopt_undated_maps_before_product_edits(p_team,p_event,p_day);
  update private.field_booth_product_edits ed set event_day=p_day,booth_id=coalesce((
    select l.booth_group_id from jsonb_object_keys(ed.roster) keys(id) join private.field_task_locations l on l.task_id=keys.id::uuid
    where (l.team_id,l.event_id,l.event_day)=(p_team,p_event,p_day) and l.archived_at is null order by l.task_id limit 1
  ),ed.booth_id) where (ed.team_id,ed.event_id)=(p_team,p_event) and ed.event_day is null;
end $$;

revoke all on function private.field_edit_products(uuid,uuid,uuid,date),private.field_product_edit_receipt(uuid,uuid,uuid,date),
  private.record_field_booth_purchase_base(uuid,uuid,uuid,uuid,uuid,jsonb),
  private.execute_field_booth_action_base(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb),
  private.adopt_undated_event_maps(uuid,uuid,date),private.adopt_undated_maps_before_product_edits(uuid,uuid,date) from public,anon,authenticated,service_role;
do $$
declare fn text;
begin
  foreach fn in array array['private.field_edits_snapshot(uuid,uuid)',
    'private.record_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,jsonb)','private.execute_field_booth_action(uuid,uuid,uuid,uuid,uuid,date,jsonb,jsonb)',
    'private.save_field_booth_product_edit(uuid,uuid,uuid,uuid,uuid,jsonb,text,text,bigint,uuid)',
    'public.save_field_booth_product_edit(uuid,uuid,uuid,uuid,uuid,jsonb,text,text,bigint,uuid)'] loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',fn);
    execute format('grant execute on function %s to authenticated',fn);
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
