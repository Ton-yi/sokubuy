begin;
set local lock_timeout = '5s';

-- Only the event-aware entry points may opt into a blank product name.
alter table public.source_requests
  drop constraint if exists source_requests_item_name_check,
  add constraint source_requests_item_name_check check (length(btrim(item_name)) between 0 and 300);
alter table private.task_booth_request_edits
  drop constraint if exists task_booth_request_edits_item_name_check,
  add constraint task_booth_request_edits_item_name_check check (length(item_name) between 0 and 300);

-- CREATE OR REPLACE retains the deployed identities and grants, including the
-- service_role trigger grant and authenticated command grants. Definitions
-- include the cross-day sync and conflict handling installed at migration time.

CREATE OR REPLACE FUNCTION private.set_temporary_reference_price()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  new.reference_unit_price_minor := case when new.raw_payload->'referenceUnitPriceMinor' <> 'null'::jsonb
    then private.field_integer(new.raw_payload->'referenceUnitPriceMinor',0,9007199254740991) end;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION private.validate_purchase()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare q integer;
begin
  -- Same event lock as the command protocol serializes aggregate validation.
  perform 1 from public.events e where e.team_id=new.team_id and e.id=new.event_id for update;
  if exists (select 1 from public.settlement_versions v where v.team_id=new.team_id
    and v.event_id=new.event_id and v.status='finalized') then
    raise exception 'event is finalized; P0 has no reopen/correction-after-finalization command' using errcode='23514';
  end if;
  if new.supersedes_record_id is not null then
    -- Checking an existing predecessor before INSERT also rejects multi-row
    -- forward references that could otherwise create a rootless correction cycle.
    if not exists (select 1 from public.purchase_records p where p.team_id=new.team_id
      and p.event_id=new.event_id and p.source_request_id=new.source_request_id and p.id=new.supersedes_record_id) then
      raise exception 'correction predecessor must already exist in this request' using errcode='23503';
    end if;
    if exists (select 1 from public.purchase_records p where p.team_id=new.team_id
      and p.event_id=new.event_id and p.supersedes_record_id=new.supersedes_record_id) then
      raise exception 'correction predecessor is not the current result' using errcode='23514';
    end if;
  end if;
  select r.quantity_requested into q from private.task_booth_effective_requests r
    where r.team_id=new.team_id and r.event_id=new.event_id and r.id=new.source_request_id;
  new.exception_reason := nullif(btrim(new.exception_reason), '');
  if new.result_status in ('purchased','partial','unavailable','cancelled') then
    new.result_status := case
      when new.quantity=0 and new.result_status='cancelled' then 'cancelled'
      when new.quantity=0 then 'unavailable'
      when new.quantity < q then 'partial'
      when new.result_status = 'partial' then 'partial'
      else 'purchased'
    end;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION private.record_field_booth_purchase_base(p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_operation_id uuid, p_anchor_task_id uuid, p_record jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := private.member_actor(); anchor private.field_task_locations%rowtype; receipt private.field_booth_purchase_receipts%rowtype;
  task public.booth_tasks%rowtype; demand record; line jsonb; product jsonb; expected_ids uuid[]; submitted_ids uuid[];
  expected_keys jsonb; expected_product_key jsonb;
  new_paths text[]; saved_paths text[]; bought bigint; requested bigint; customers integer; amount bigint;
  priced_products jsonb := p_record->'products'; source text := p_record->>'amountSource';
  qty_sum bigint := 0; has_shortage boolean := false; amount_sum numeric := 0; all_known boolean := true;
  mode text := p_record->>'outcome'; total bigint; note text;
  kind constant text := 'field_booth_purchase';
  digest text := encode(sha256(convert_to(jsonb_build_array(p_anchor_task_id, p_record)::text, 'UTF8')), 'hex');
  replay jsonb;
begin
  if actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode = '42501'; end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[actor]);
  select * into anchor from private.field_task_locations where (team_id, event_id, task_id) = (p_team_id, p_event_id, p_anchor_task_id);
  if anchor.task_id is null or private.can_operate_event_day(p_team_id, p_event_id, actor, anchor.event_day) is not true then
    raise exception 'Activity day unavailable.' using errcode = '42501';
  end if;
  replay := private.booth_operation_replay(p_team_id, p_event_id, p_operation_id, actor, kind, digest);
  if replay is not null then return replay; end if;
  if anchor.archived_at is not null then raise exception 'Task archived.' using errcode = 'PT409'; end if;
  if exists(select 1 from public.events where (team_id, id) = (p_team_id, p_event_id) and status in ('closed', 'archived'))
    or exists(select 1 from public.settlement_versions where (team_id, event_id) = (p_team_id, p_event_id) and status = 'finalized')
    or private.field_settlement_day_frozen(p_team_id, p_event_id, anchor.event_day) then
    raise exception 'Event or settlement closed.' using errcode = '23514';
  end if;
  if mode is null or mode not in ('purchased', 'partial', 'unavailable') or not (p_record ? 'amountMinor')
    or jsonb_typeof(p_record->'products') is distinct from 'array' or jsonb_typeof(p_record->'lines') is distinct from 'array'
    or jsonb_typeof(p_record->'imagePaths') is distinct from 'array' or jsonb_typeof(p_record->'note') is distinct from 'string' then
    raise exception 'Invalid booth receipt.' using errcode = '22023';
  end if;
  note := p_record->>'note';
  if length(note) > 2000 then raise exception 'Note too long.' using errcode = '22023'; end if;
  if p_record->'amountMinor' <> 'null'::jsonb then total := private.field_integer(p_record->'amountMinor', 0, 9007199254740991); end if;
  if p_record ? 'amountSource' then
    priced_products := private.field_booth_priced_products(priced_products, source, total);
  elsif exists(select 1 from jsonb_array_elements(priced_products) x where x ?| array['actualUnitPriceMinor', 'referenceUnitPriceMinor']) then
    raise exception 'Product prices require a total source.' using errcode = '22023';
  end if;
  with group_rows as (
    select l.task_id, t.execution_status from private.field_task_locations l join public.booth_tasks t on t.id = l.task_id
    where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, anchor.booth_group_id)
      and l.event_day is not distinct from anchor.event_day and l.archived_at is null
  ) select coalesce(array_agg(task_id order by task_id) filter(where execution_status <> 'done'), array_agg(task_id order by task_id))
    into expected_ids from group_rows;
  select array_agg((x->>'taskId')::uuid order by (x->>'taskId')::uuid) into submitted_ids from jsonb_array_elements(p_record->'lines') x;
  if expected_ids is null or submitted_ids is distinct from expected_ids or not (p_anchor_task_id = any(expected_ids)) then
    raise exception 'Booth requests changed.' using errcode = 'PT409';
  end if;

  select jsonb_object_agg(g.task_id::text, g.product_key) into expected_keys
    from private.field_booth_product_groups_for_tasks(p_team_id, p_event_id, expected_ids) g;

  select coalesce(array_agg(path order by ordinal), '{}'::text[]) into new_paths
    from jsonb_array_elements_text(p_record->'imagePaths') with ordinality as paths(path, ordinal);
  if exists(select 1 from unnest(new_paths) path where path is null or
    split_part(path, '/', 1) <> p_team_id::text or split_part(path, '/', 2) <> p_event_id::text or split_part(path, '/', 3) <> p_anchor_task_id::text
    or private.field_photo_allowed(path, true) is not true or not exists(select 1 from private.media_storage_objects o
      where o.bucket_id = 'stallrun-booth-notes' and o.name = path and o.owner_id = actor::text)) then
    raise exception 'Invalid note image.' using errcode = '22023';
  end if;
  select coalesce(array_agg(path order by first_seen, ord, path), '{}'::text[]) into saved_paths from (
    select distinct on (path) path, first_seen, ord from (
      select path, r.created_at first_seen, ord from private.field_booth_purchase_members m
      join private.field_booth_purchase_receipts r on r.id = m.receipt_id,
        unnest(r.image_paths) with ordinality images(path, ord) where m.task_id = any(expected_ids) and m.active
      union all select path, clock_timestamp(), ord from unnest(new_paths) with ordinality images(path, ord)
    ) images order by path, first_seen, ord
  ) dedup;
  if exists(select 1 from private.field_booth_purchase_members touched
    join private.field_booth_purchase_members other using(receipt_id, product_key)
    where touched.active and other.active and touched.quantity is null and touched.task_id = any(expected_ids) and not (other.task_id = any(expected_ids))) then
    raise exception 'Reconcile the previous booth receipt first.' using errcode = '23514';
  end if;
  with deactivated as (
    update private.field_booth_purchase_members set active = false
    where active and task_id = any(expected_ids)
    returning receipt_id, product_key
  ),
  clear_unalloc as (
    update private.field_booth_unallocated_items u set active = false
    where u.active
      and (u.receipt_id, u.product_key) in (select distinct receipt_id, product_key from deactivated)
      and not exists (
        select 1 from private.field_booth_purchase_members m
        where m.receipt_id = u.receipt_id and m.product_key = u.product_key and m.active
      )
  )
  update private.field_booth_purchase_receipts r set expense_retained = false
  where r.expense_retained
    and r.id in (select distinct receipt_id from deactivated);
  insert into private.field_booth_purchase_receipts(team_id, event_id, event_day, booth_group_id, hall_id, booth_code, actor_id, outcome, amount_minor, note, products, image_paths, amount_source)
    values (p_team_id, p_event_id, anchor.event_day, anchor.booth_group_id, anchor.hall_id, anchor.booth_code, actor, mode, total, note, priced_products, saved_paths, source) returning * into receipt;

  for line in select value from jsonb_array_elements(p_record->'lines') loop
    task := private.field_task_for_write(p_team_id, p_event_id, line, null);
    select d.customer_id, d.quantity_requested, c.display_name into strict demand from private.task_booth_effective_requests d
      left join private.demand_customers c on c.id = d.customer_id
      where (d.team_id, d.event_id, d.id) = (task.team_id, task.event_id, task.source_request_id);
    expected_product_key := expected_keys->(task.id::text);
    if (line->>'key')::jsonb is distinct from expected_product_key then
      raise exception 'Item changed.' using errcode = 'PT409';
    end if;
    insert into private.field_booth_purchase_members(receipt_id, task_id, product_key, customer_id, customer_name, requested)
      values (receipt.id, task.id, line->>'key', demand.customer_id, coalesce(nullif(demand.display_name, ''), '未填写客户'), demand.quantity_requested);
  end loop;
  if jsonb_array_length(p_record->'products') <> (select count(distinct product_key) from private.field_booth_purchase_members where receipt_id = receipt.id)
    or (select count(distinct (x->>'key')::jsonb) from jsonb_array_elements(p_record->'products') x) <> jsonb_array_length(p_record->'products') then
    raise exception 'Product list mismatch.' using errcode = '22023';
  end if;
  for product in select value from jsonb_array_elements(receipt.products) loop
    select sum(m.requested), count(distinct coalesce(m.customer_id, m.task_id)) into requested, customers
      from private.field_booth_purchase_members m where m.receipt_id = receipt.id and m.product_key = product->>'key';
    if requested is null or not (product ? 'amountMinor') then raise exception 'Unknown product.' using errcode = '22023'; end if;
    bought := private.field_integer(product->'quantity', 0, 1000000);
    amount := case when product->'amountMinor' <> 'null'::jsonb then private.field_integer(product->'amountMinor', 0, 9007199254740991) end;
    if bought = 0 and amount is distinct from 0 then raise exception 'Unpurchased item has a charge.' using errcode = '22023'; end if;
    qty_sum := qty_sum + bought; has_shortage := has_shortage or bought < requested;
    all_known := all_known and amount is not null; amount_sum := amount_sum + coalesce(amount, 0);
    if bought > 0 and bought < requested and customers > 1 then
      update public.booth_tasks set execution_status = 'done', result_status = 'not_recorded', provisional_result = null,
        exception_flags = '{}', version = version + 1, updated_at = now() where id in (select task_id from private.field_booth_purchase_members
        where receipt_id = receipt.id and product_key = product->>'key');
    else
      -- Leave shared surplus outside customer purchases for materialization as unallocated items.
      if bought = 0 or bought = requested or (bought > requested and customers > 1) then
        update private.field_booth_purchase_members m set quantity = case when bought = 0 then 0 else m.requested end
          where m.receipt_id = receipt.id and m.product_key = product->>'key' and m.active;
      else
        with requests as (
          select m.task_id, m.requested,
            sum(m.requested) over (order by m.task_id) - m.requested as already_requested,
            lead(m.task_id) over (order by m.task_id) is null as last_request
          from private.field_booth_purchase_members m
          where m.receipt_id = receipt.id and m.product_key = product->>'key' and m.active
        ) update private.field_booth_purchase_members m set quantity = case
          when q.last_request then greatest(0, bought - q.already_requested)
          else least(q.requested, greatest(0, bought - q.already_requested)) end
          from requests q where (m.receipt_id, m.task_id) = (receipt.id, q.task_id);
      end if;
      perform private.materialize_booth_product(receipt, product);
    end if;
  end loop;
  if (mode = 'purchased' and has_shortage) or (mode = 'unavailable' and qty_sum <> 0)
    or (mode = 'partial' and qty_sum = 0)
    or (not (coalesce(source = 'manual', false) and qty_sum = 0) and total is distinct from (case when all_known then amount_sum end)) then
    raise exception 'Outcome or receipt total conflicts with product counts.' using errcode = '22023';
  end if;
  if source = 'manual' and qty_sum = 0 and total is distinct from 0 then
    update private.field_booth_purchase_receipts set has_booth_expense = true where id = receipt.id;
  end if;
  return private.finish_booth_purchase_operation(receipt, p_operation_id, actor, kind, digest, expected_ids);
end;
$function$;

CREATE OR REPLACE FUNCTION private.materialize_booth_product(r private.field_booth_purchase_receipts, product jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  m record; previous_id uuid; new_purchase_id uuid; status text; spent bigint;
  total bigint:=(product->>'amountMinor')::bigint; bought bigint:=(product->>'quantity')::bigint;
  cumulative bigint:=0; cumulative_spent bigint:=0; allocated_sum bigint; unalloc_qty bigint;
  unalloc_spent bigint; unalloc_unit bigint;
  receipt_has_shortage boolean := false;
begin
  -- Only a receipt with no physical shortage carries the manual label on every bought line.
  if r.outcome = 'partial' then
    select exists(
      select 1 from jsonb_array_elements(r.products) p
      join (
        select m2.product_key, sum(m2.requested) as req
        from private.field_booth_purchase_members m2
        where m2.receipt_id = r.id and m2.active
        group by m2.product_key
      ) reqs on reqs.product_key = p->>'key'
      where (p->>'quantity')::bigint < reqs.req
    ) into receipt_has_shortage;
  end if;
  select coalesce(sum(x.quantity),0) into allocated_sum from private.field_booth_purchase_members x
    where x.receipt_id=r.id and x.product_key=product->>'key' and x.active;
  unalloc_qty:=bought-allocated_sum;
  if unalloc_qty<0 then raise exception 'Allocated quantity exceeds purchase.' using errcode='22023'; end if;
  for m in select member.*,t.source_request_id,d.max_unit_price_minor from private.field_booth_purchase_members member
    join public.booth_tasks t on t.id=member.task_id
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(t.team_id,t.event_id,t.source_request_id)
    where member.receipt_id=r.id and member.product_key=product->>'key' and member.active order by member.task_id loop
    if m.quantity is null then raise exception 'Unallocated quantity.' using errcode='23514'; end if;
    spent:=case when m.quantity=0 then 0 else
      div(total::numeric*(cumulative+m.quantity),bought)-div(total::numeric*cumulative,bought) end;
    cumulative:=cumulative+m.quantity;
    cumulative_spent:=cumulative_spent+spent;
    status := case
      when m.quantity = 0 then 'unavailable'
      when m.quantity < m.requested then 'partial'
      when r.outcome = 'partial' and not receipt_has_shortage then 'partial'
      else 'purchased'
    end;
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
        case when m.quantity>m.requested then 'over_purchase' end,
        case when spent>m.max_unit_price_minor::numeric*m.quantity then 'price_exceeds_limit' end],null) where id=m.task_id;
  end loop;
  if unalloc_qty>0 then
    unalloc_spent:=total-cumulative_spent;
    unalloc_unit:=case when mod(unalloc_spent,unalloc_qty)=0 then unalloc_spent/unalloc_qty
      else (product->>'actualUnitPriceMinor')::bigint end;
    insert into private.field_booth_unallocated_items(team_id,event_id,receipt_id,product_key,quantity,unit_price_minor,amount_minor)
      values(r.team_id,r.event_id,r.id,product->>'key',unalloc_qty,unalloc_unit,unalloc_spent);
  end if;
end $function$;

CREATE OR REPLACE FUNCTION private.field_reconciliation_command(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.member_actor();
  v_action text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_task public.booth_tasks%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_head private.field_reconciliation_entries%rowtype;
  v_event_day date;
  v_effective_status text;
  v_requested integer;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_action is null or v_action not in ('propose', 'confirm')
    or jsonb_typeof(p_command->'taskId') is distinct from 'string'
    or jsonb_typeof(p_command->'purchaseId') is distinct from 'string'
    or not (p_command ? 'reviewRevision') or jsonb_typeof(p_command->'reviewRevision') not in ('string', 'null')
    or coalesce(p_command->>'reviewRevision', '1') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'Invalid reconciliation operation.' using errcode = '22023';
  end if;
  if private.has_full_event_access(p_team_id, p_event_id, v_user) is not true
    and private.has_day_event_access(p_team_id, p_event_id, v_user) is not true then
    raise exception 'The activity day is unavailable.' using errcode = '42501';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_user]);
  select t.* into v_task from public.booth_tasks t
    where (t.team_id, t.event_id, t.id) = (p_team_id, p_event_id, (p_command->>'taskId')::uuid);
  v_event_day := private.field_task_day(p_team_id, p_event_id, v_task.id);
  if v_task.id is null or v_task.archived_at is not null or private.can_operate_event_day(p_team_id, p_event_id, v_user, v_event_day) is not true then
    raise exception 'The activity day is unavailable.' using errcode = '42501';
  end if;

  v_command_type := 'field_reconciliation_' || v_action;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_existing.actor_id, v_existing.command_type, v_existing.payload_hash) <> (v_user, v_command_type, v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return v_existing.response;
  end if;

  v_effective_status := private.event_effective_status(p_team_id, p_event_id);
  if v_effective_status = 'archived' then
    raise exception 'Ledger is closed.' using errcode = '23514';
  end if;

  select p.* into v_purchase from private.field_latest_purchases(p_team_id, p_event_id) p where p.task_id = v_task.id;
  if v_purchase.id is distinct from (p_command->>'purchaseId')::uuid then
    raise exception 'The purchase record changed. Review the latest ledger line.' using errcode = 'PT409';
  end if;
  select x.* into v_head from private.field_reconciliation_entries x
    where (x.team_id, x.event_id, x.task_id, x.purchase_record_id) = (p_team_id, p_event_id, v_task.id, v_purchase.id)
    order by x.revision desc limit 1;
  if v_head.revision::text is distinct from p_command->>'reviewRevision'
    or (v_action = 'confirm' and v_head.action = 'confirm') then
    raise exception 'The reconciliation changed. Review the latest ledger line.' using errcode = 'PT409';
  end if;

  if v_action = 'propose' then
    v_quantity := private.field_integer(p_command->'quantity', 0, 1000000);
    if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
      raise exception 'Provide the unit price or an explicit null and the cancellation state.' using errcode = '22023';
    end if;
    if p_command->'unitPriceMinor' <> 'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991);
      if v_price::numeric * v_quantity > 9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode = '22023';
      end if;
    end if;
    select r.quantity_requested into strict v_requested from private.task_booth_effective_requests r
      where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
    v_status := case when v_quantity = 0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
      when v_quantity < v_requested then 'partial'
      when p_command ? 'resultStatus' and p_command->>'resultStatus' in ('purchased','partial') then p_command->>'resultStatus'
      when v_quantity = coalesce(v_head.quantity, v_purchase.quantity)
        and coalesce(v_head.result_status, v_purchase.result_status) = 'partial' then 'partial'
      else 'purchased' end;
    v_note := private.demand_text(p_command->'note', 0, 2000, 'reconciliation note');
  elsif v_head.action = 'propose' then
    v_quantity := v_head.quantity;
    v_price := v_head.unit_price_minor;
    v_status := v_head.result_status;
    v_note := v_head.note;
  else
    v_quantity := v_purchase.quantity;
    v_price := v_purchase.unit_price_minor;
    v_status := v_purchase.result_status;
    v_note := v_purchase.note;
  end if;

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command_type, jsonb_build_array(jsonb_build_object(
      'entity', 'field_reconciliation', 'entityId', v_task.id, 'eventDay', v_event_day, 'action', 'upsert')))
    returning revision into v_revision;
  insert into private.field_reconciliation_entries(team_id, event_id, revision, previous_revision, task_id, source_request_id,
    purchase_record_id, action, quantity, unit_price_minor, result_status, note, actor_id)
    values (p_team_id, p_event_id, v_revision, v_head.revision, v_task.id, v_task.source_request_id,
      v_purchase.id, v_action, v_quantity, v_price, v_status, v_note, v_user);
  v_response := jsonb_build_object('revision', v_revision::text, 'taskId', v_task.id);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_user, v_command_type, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$function$;

CREATE OR REPLACE FUNCTION private.field_formal_settlement_command(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := private.member_actor();
  v_action text := p_command->>'type';
  v_command_type text := 'field_formal_settlement_' || v_action;
  v_event public.events%rowtype;
  v_effective_status text;
  v_existing public.operation_receipts%rowtype;
  v_hash text;
  v_day date;
  v_head private.field_settlement_versions%rowtype;
  v_proposal private.field_settlement_proposals%rowtype;
  v_proposal_id uuid;
  v_version_id uuid;
  v_lines jsonb;
  v_adjustments jsonb;
  v_blockers jsonb;
  v_task uuid;
  v_before jsonb;
  v_after jsonb;
  v_quantity bigint;
  v_unit_price bigint;
  v_actual numeric;
  v_planned numeric;
  v_result text;
  v_reason text;
  v_booth_code text;
  v_actor_name text;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or
    v_action is null or v_action not in ('freeze', 'propose', 'propose_transfer', 'approve', 'reject') then
    raise exception 'Invalid formal settlement operation.' using errcode = '22023';
  end if;
  if not private.has_full_event_access(p_team_id, p_event_id, v_actor)
    and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if v_action in ('freeze', 'approve', 'reject') and not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'Only an activity manager can confirm a formal settlement.' using errcode = '42501';
  end if;
  select * into strict v_event from public.events a where (a.team_id, a.id) = (p_team_id, p_event_id);

  if v_action in ('freeze', 'propose', 'propose_transfer') then
    if not (p_command ? 'day') or jsonb_typeof(p_command->'day') not in ('string', 'null')
      or (p_command->>'day' is not null and p_command->>'day' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Select an activity day.' using errcode = '22023';
    end if;
    v_day := (p_command->>'day')::date;
    if not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_day) then
      raise exception 'The activity day is unavailable.' using errcode = '42501';
    end if;
  else
    select * into v_proposal from private.field_settlement_proposals p
    where (p.team_id, p.event_id, p.id) = (p_team_id, p_event_id, (p_command->>'proposalId')::uuid);
    if not found then raise exception 'The settlement proposal is unavailable.' using errcode = '42501'; end if;
    v_proposal_id := v_proposal.id;
    v_day := v_proposal.day;
    v_task := v_proposal.task_id;
  end if;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_existing.actor_id, v_existing.command_type, v_existing.payload_hash) <> (v_actor, v_command_type, v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return v_existing.response;
  end if;

  v_effective_status := private.compute_effective_event_status(
    v_event.status,
    private.event_effective_start_at(p_team_id, p_event_id),
    private.event_effective_end_at(p_team_id, p_event_id)
  );
  if v_effective_status = 'archived' then
    raise exception 'Ledger is closed.' using errcode = '23514';
  end if;

  v_head := private.field_settlement_head(p_team_id, p_event_id, v_day);
  if v_action = 'freeze' then
    if exists (select 1 from public.settlement_versions s where (s.team_id, s.event_id, s.status) = (p_team_id, p_event_id, 'finalized')) then
      raise exception 'This event already has an immutable event-wide settlement.' using errcode = '23514';
    end if;
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' or v_head.id is not null then
      raise exception 'The daily ledger has changed or already been frozen.' using errcode = 'PT409';
    end if;
    if v_day is not null and not exists (select 1 from public.event_days d
      where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, v_day)) then
      raise exception 'Select an existing activity day.' using errcode = '22023';
    end if;
    v_lines := private.field_settlement_day_lines(v_day,
      private.field_reconciliation_report(p_team_id, p_event_id, v_day)->'lines');
    if v_day is null and jsonb_array_length(v_lines) = 0 and exists (select 1 from public.event_days d
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)) then
      raise exception 'This activity does not have an undated ledger.' using errcode = '22023';
    end if;
    v_blockers := private.field_settlement_blockers(v_lines);
    if (v_blockers->>'unrecorded')::integer + (v_blockers->>'unpriced')::integer + (v_blockers->>'unconfirmed')::integer > 0 then
      raise exception 'Complete missing purchases, prices and confirmations first.' using errcode = '23514';
    end if;
    v_version_id := private.write_field_settlement_version(p_team_id, p_event_id, v_day, 'freeze', null, v_actor, null,
      private.field_settlement_snapshot_lines(p_team_id, p_event_id, v_lines),
      private.field_settlement_initial_adjustments(p_team_id, p_event_id, v_day));
  elsif v_action in ('propose', 'propose_transfer') then
    if v_head.id is null or v_head.id::text is distinct from p_command->>'baseVersionId' then
      raise exception 'The settlement version is no longer current.' using errcode = 'PT409';
    end if;
    v_task := (p_command->>'taskId')::uuid;
    select l into v_before from jsonb_array_elements(v_head.lines) l where l->>'taskId' = v_task::text;
    if v_before is null then raise exception 'This task is outside the daily settlement.' using errcode = '42501'; end if;
    v_reason := btrim(private.demand_text(p_command->'reason', 1, 1000, 'reason'));
    if v_reason = '' then raise exception 'Explain why the formal ledger should change.' using errcode = '22023'; end if;
    if v_action = 'propose_transfer' then
      v_proposal_id := private.propose_field_settlement_transfer(p_team_id, p_event_id, p_operation_id, v_actor, p_command);
    else
      v_quantity := private.field_integer(p_command->'quantity', 0, 1000000);
      if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
        raise exception 'Provide quantity, unit price and cancellation state.' using errcode = '22023';
      end if;
      if p_command->'unitPriceMinor' <> 'null'::jsonb then
        v_unit_price := private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991);
      end if;
      if v_quantity > 0 and v_unit_price is null then raise exception 'Provide the actual unit price.' using errcode = '22023'; end if;
      v_actual := case when v_quantity = 0 then 0 else v_quantity::numeric * v_unit_price end;
      if v_actual > 9007199254740991 then raise exception 'Purchase amount is outside the accepted range.' using errcode = '22023'; end if;
      v_result := case when v_quantity = 0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
        when v_quantity < (v_before->>'quantityRequested')::integer then 'partial'
        when p_command ? 'resultStatus' and p_command->>'resultStatus' in ('purchased','partial') then p_command->>'resultStatus'
        when v_quantity = (v_before->>'quantity')::bigint and v_before->>'resultStatus' = 'partial' then 'partial'
        else 'purchased' end;
      v_booth_code := v_before->>'boothCode';
      if p_command ? 'boothCode' then
        v_booth_code := private.normalize_field_booth_text(private.demand_text(p_command->'boothCode', 1, 80, 'booth code'));
        if v_booth_code = '' or v_booth_code ~ '[[:cntrl:]]' then
          raise exception 'Enter a booth code.' using errcode = '22023';
        end if;
      end if;
      if (v_before->>'quantity')::bigint = v_quantity and (v_before->>'unitPriceMinor')::bigint is not distinct from v_unit_price
        and v_before->>'resultStatus' = v_result and v_booth_code is not distinct from v_before->>'boothCode' then
        raise exception 'At least one ledger value must change.' using errcode = '22023';
      end if;
      v_planned := (v_before->>'plannedMinor')::numeric;
      v_after := v_before || jsonb_build_object('quantity', v_quantity, 'unitPriceMinor', v_unit_price, 'actualMinor', v_actual::text,
        'correctionMinor', (v_actual - v_planned)::text, 'resultStatus', v_result);
      if v_booth_code is distinct from v_before->>'boothCode' then
        v_after := v_after || jsonb_build_object('boothCode', v_booth_code, 'boothId', null, 'boothName', null);
      end if;
      select coalesce(nullif(m.display_name, ''), '成员') into strict v_actor_name
      from public.team_members m where (m.team_id, m.user_id) = (p_team_id, v_actor);
      insert into private.field_settlement_proposals(
        team_id, event_id, day, task_id, base_version_id, kind, reason, previous_line, next_line, created_by, created_by_name
      ) values (p_team_id, p_event_id, v_day, v_task, v_head.id, 'correction', v_reason, v_before, v_after, v_actor, v_actor_name)
      returning id into v_proposal_id;
    end if;
  else
    if exists (select 1 from private.field_settlement_resolutions r where r.proposal_id = v_proposal_id) then
      raise exception 'The proposal is already resolved.' using errcode = 'PT409';
    end if;
    if v_action = 'approve' then
      if v_head.id is distinct from v_proposal.base_version_id then
        raise exception 'The proposal refers to an older settlement version.' using errcode = 'PT409';
      end if;
      if v_proposal.kind = 'transfer' then
        v_version_id := private.approve_field_settlement_transfer(p_team_id, p_event_id, p_operation_id, v_actor, v_proposal);
      else
        select jsonb_agg(case when l->>'taskId' = v_task::text then v_proposal.next_line else l end order by ordinal)
          into v_lines from jsonb_array_elements(v_head.lines) with ordinality as entries(l, ordinal);
        v_adjustments := jsonb_build_array(jsonb_build_object(
          'taskId', v_task, 'kind', 'correction', 'previousActualMinor', v_proposal.previous_line->>'actualMinor',
          'nextActualMinor', v_proposal.next_line->>'actualMinor',
          'previousBoothCode', v_proposal.previous_line->>'boothCode', 'nextBoothCode', v_proposal.next_line->>'boothCode',
          'deltaMinor', ((v_proposal.next_line->>'actualMinor')::numeric - (v_proposal.previous_line->>'actualMinor')::numeric)::text));
        v_version_id := private.write_field_settlement_version(p_team_id, p_event_id, v_day, 'correction', v_proposal.reason,
          v_actor, v_head.id, v_lines, v_adjustments);
      end if;
    end if;
    insert into private.field_settlement_resolutions(proposal_id, resolved_by, action, version_id)
      values (v_proposal_id, v_actor, v_action, v_version_id);
  end if;

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes, created_at)
    values (p_team_id, p_event_id, p_operation_id, v_command_type, jsonb_build_array(jsonb_build_object(
      'entity', case when v_task is null then 'field_settlement_version' else 'field_reconciliation' end,
      'entityId', coalesce(v_task, v_version_id), 'taskId', v_task, 'eventDay', v_day, 'action', 'upsert',
      'boothCode', coalesce(v_before->>'boothCode', v_proposal.previous_line->>'boothCode'),
      'settlementVersionId', v_version_id, 'proposalId', v_proposal_id)), clock_timestamp()) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision', v_revision::text, 'versionId', v_version_id, 'proposalId', v_proposal_id));
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command_type, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$function$;

CREATE OR REPLACE FUNCTION private.field_product_edit_receipt(t uuid, e uuid, b uuid, day date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with groups as materialized (
    select g.*, ed.fields from private.field_edit_products(t, e, b, day) g left join private.field_booth_product_edits ed on
      (ed.team_id, ed.event_id, ed.booth_id, ed.product_key, ed.roster) = (t, e, b, g.product_key, g.roster) and ed.event_day is not distinct from day
  ), lines as materialized (
    select g.wire_key, id.task_id, bt.version, bt.provisional_result, p.id purchase_id, p.quantity, p.unit_price_minor,
      p.result_status as purchase_status, r.outcome as receipt_outcome,
      r.id receipt_id, member.product_key as member_product_key, coalesce(r.note, p.note) note, member.quantity is null and r.id is not null pending, rp.product
    from groups g cross join lateral unnest(g.task_ids) id(task_id)
    join public.booth_tasks bt on bt.id = id.task_id left join private.field_latest_purchases(t, e) p on p.task_id = id.task_id
    left join private.field_booth_purchase_members member on member.task_id = id.task_id and member.active and (member.quantity is null or member.purchase_id = p.id)
    left join private.field_booth_purchase_receipts r on r.id = member.receipt_id
    left join lateral (select product from jsonb_array_elements(r.products) product where product->>'key' = member.product_key) rp on true
  ), defaults as (
    select wire_key, bool_and(purchase_id is not null or pending) recorded,
      bool_or(provisional_result = 'partial') filter(where purchase_id is null and not pending) partial,
      bool_or(purchase_status = 'partial' or receipt_outcome = 'partial') as saved_partial,
      bool_or(coalesce(provisional_result = 'unavailable', false)) filter(where purchase_id is null and not pending) any_unavailable,
      bool_and(coalesce(provisional_result = 'unavailable', false)) filter(where purchase_id is null and not pending) all_unavailable
    from lines group by wire_key
  ), submitted as (
    select g.wire_key, g.requested,
      coalesce(d.saved_partial, false) as saved_partial,
      coalesce(g.fields ? 'quantity', false) as qty_edited,
      not coalesce(g.fields ? 'quantity', false) and (d.partial is true or (d.any_unavailable and not d.all_unavailable) is true) needs_quantity,
      coalesce((g.fields->>'quantity')::bigint, case when d.recorded or d.all_unavailable or d.partial then
        coalesce((select sum(l.quantity) from lines l where l.wire_key = g.wire_key and not l.pending), 0) +
        coalesce((select sum(x.qty) from (select distinct l.receipt_id, l.member_product_key, (l.product->>'quantity')::bigint qty from lines l
          where l.wire_key = g.wire_key and l.pending) x), 0) +
        coalesce((select sum(u.quantity) from private.field_booth_unallocated_items u
          where u.active
            and exists (select 1 from lines l where l.wire_key = g.wire_key and l.receipt_id = u.receipt_id and l.member_product_key = u.product_key)
            and not exists (
              select 1 from private.field_booth_purchase_members m where m.receipt_id = u.receipt_id
                and m.product_key = u.product_key and m.active and not (m.task_id = any(g.task_ids))
            )), 0)
        else g.requested end) qty,
      case when g.fields ? 'actualUnitPriceMinor' then (g.fields->>'actualUnitPriceMinor')::bigint
        when obs.n = 1 then obs.price when obs.n > 1 then null else (g.product_key->>1)::bigint end price
    from groups g join defaults d using(wire_key) cross join lateral (
      select count(*) n, min(v.price) price from (select distinct case when l.receipt_id is not null then (l.product->>'actualUnitPriceMinor')::bigint
        else l.unit_price_minor end price from lines l where l.wire_key = g.wire_key and
        ((l.receipt_id is not null and l.product ? 'actualUnitPriceMinor') or (l.receipt_id is null and l.purchase_id is not null))) v
    ) obs
  )
  select case when exists (
    select from groups g join private.field_booth_product_edits ed on (ed.team_id, ed.event_id, ed.booth_id) = (t, e, b)
      and ed.event_day is not distinct from day and ed.roster <> '{}'::jsonb and ed.roster <@ g.roster
      and (ed.product_key, ed.roster) is distinct from (g.product_key, g.roster)
  ) then jsonb_build_object('needsQuantity', true)
  when exists(select 1 from groups where fields is not null) then
    jsonb_build_object('needsQuantity', bool_or(needs_quantity),
      'note', coalesce((select string_agg(distinct nullif(note, ''), E'\n' order by nullif(note, '')) from lines), ''),
      'imagePaths', '[]'::jsonb, 'amountSource', 'products',
      'outcome', case
        when sum(qty) = 0 then 'unavailable'
        when not bool_and(qty >= requested) then 'partial'
        when not bool_or(qty_edited) and bool_or(saved_partial) then 'partial'
        else 'purchased'
      end,
      'amountMinor', case when bool_and(qty = 0 or price is not null) then sum(case when qty = 0 then 0 else qty::numeric * price end) end,
      'products', jsonb_agg(jsonb_build_object('key', wire_key, 'quantity', qty, 'actualUnitPriceMinor', price) order by wire_key),
      'lines', (select jsonb_agg(jsonb_build_object('taskId', task_id, 'version', version::text, 'key', wire_key) order by task_id) from lines))
    end from submitted;
$function$;

CREATE OR REPLACE FUNCTION private.complete_field_booth_tasks(p_team_id uuid, p_event_id uuid, p_actor uuid, p_operation_id uuid, p_booth_id uuid, p_event_day date, p_digest text, p_skip_completed_edits boolean DEFAULT false)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_open_recorded_ids uuid[]; v_unrecorded_ids uuid[]; v_unrecorded_done_ids uuid[];
  v_staged_ids uuid[]; v_staged_count integer:=0; v_ambiguous boolean;
  v_productless boolean; v_partial boolean;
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

  if exists(select 1 from private.field_booth_product_edits ed
      where (ed.team_id,ed.event_id,ed.booth_id)=(p_team_id,p_event_id,p_booth_id)
        and ed.event_day is not distinct from p_event_day) then
    if exists (
      select from private.field_edit_products(p_team_id,p_event_id,p_booth_id,p_event_day) g
      join private.field_booth_product_edits ed on (ed.team_id,ed.event_id,ed.booth_id)=(p_team_id,p_event_id,p_booth_id)
        and ed.event_day is not distinct from p_event_day and ed.roster <> '{}'::jsonb and ed.roster <@ g.roster
        and (ed.product_key,ed.roster) is distinct from (g.product_key,g.roster)
    ) then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    select array_agg(id) into v_staged_ids
    from private.field_edit_products(p_team_id,p_event_id,p_booth_id,p_event_day) g
    join private.field_booth_product_edits ed on (ed.team_id,ed.event_id,ed.booth_id,ed.product_key,ed.roster)
      =(p_team_id,p_event_id,p_booth_id,g.product_key,g.roster) and ed.event_day is not distinct from p_event_day
    cross join lateral unnest(g.task_ids) ids(id);
  end if;
  if p_skip_completed_edits and v_open_recorded_ids is null and v_unrecorded_ids is null then return 0; end if;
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
    if v_staged_purchase is null then raise exception 'Staged product roster changed.' using errcode='PT409'; end if;
    if v_staged_purchase->'needsQuantity'='true'::jsonb then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    v_staged_purchase:=v_staged_purchase-'needsQuantity';
    perform private.record_field_booth_purchase_before_deferral_sync(p_team_id,p_event_id,p_actor,coalesce(p_operation_id,gen_random_uuid()),
      (v_staged_purchase#>>'{lines,0,taskId}')::uuid,v_staged_purchase);
    v_staged_count:=jsonb_array_length(v_staged_purchase->'lines');
    -- Staged receipts cover outstanding members. Repair historical done siblings separately.
    select array_agg(id) into v_unrecorded_ids from unnest(v_unrecorded_done_ids) ids(id)
      where not exists(select 1 from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=ids.id)
        and not exists(select 1 from private.field_booth_purchase_members m where m.task_id=ids.id and m.active and m.quantity is null);
    v_unrecorded_done_ids:=v_unrecorded_ids;
  end if;
  if v_unrecorded_ids is not null then
    select bool_and(btrim(d.item_name) = ''), bool_or(bt.provisional_result = 'partial')
      into v_productless, v_partial
    from public.booth_tasks bt
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(bt.team_id,bt.event_id,bt.source_request_id)
    where bt.id=any(v_unrecorded_ids);
    if v_partial and not v_productless then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    -- The receipt writer selects outstanding rows. Include historical done rows with missing facts
    -- in that roster without consuming a version before it validates and materializes the receipt.
    update public.booth_tasks set execution_status='assigned' where id=any(v_unrecorded_done_ids);
    with lines as (
      select bt.id,bt.version,d.quantity_requested,coalesce(bt.provisional_result='unavailable',false) and not coalesce(v_partial,false) unavailable,
        g.wire_key,g.consensus_price as price
      from private.field_booth_product_groups_for_tasks(p_team_id,p_event_id,v_unrecorded_ids) g
      join public.booth_tasks bt on bt.id=g.task_id
      join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(bt.team_id,bt.event_id,bt.source_request_id)
    ), products as (
      select wire_key,price,sum(quantity_requested) requested,case when bool_and(unavailable) then 0 else sum(quantity_requested) end qty,
        bool_or(unavailable) and not bool_and(unavailable) ambiguous
      from lines group by wire_key,price
    )
    select bool_or(ambiguous),jsonb_build_object('outcome',case when v_partial then 'partial' when sum(qty)=0 then 'unavailable'
        when bool_and(qty>=requested) then 'purchased' else 'partial' end,
      'amountSource',case when v_productless then 'manual' else 'products' end,
      'amountMinor',case when v_productless and sum(qty)>0 then null when bool_and(qty=0 or price is not null)
        then sum(case when qty=0 then 0 else qty::numeric*price end) end,
      'note','','imagePaths','[]'::jsonb,
      'products',jsonb_agg(jsonb_build_object('key',wire_key,'quantity',qty,'actualUnitPriceMinor',price) order by wire_key),
      'lines',(select jsonb_agg(jsonb_build_object('taskId',id,'version',version::text,'key',wire_key) order by id) from lines))
    into v_ambiguous,v_purchase_record from products;
    if v_ambiguous then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    v_op:=coalesce(case when v_open_recorded_ids is null and v_staged_count=0 then p_operation_id end,gen_random_uuid());
    perform private.record_field_booth_purchase_before_deferral_sync(p_team_id,p_event_id,p_actor,v_op,
      (v_purchase_record#>>'{lines,0,taskId}')::uuid,v_purchase_record);
  end if;
  return v_staged_count+coalesce(cardinality(v_open_recorded_ids),0)+coalesce(cardinality(v_unrecorded_ids),0);
end $function$;

CREATE OR REPLACE FUNCTION private.task_entry_add(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid:=private.member_actor();
  v_source constant text:='stallrun.task-entry';
  v_command constant text:='task_entry_add';
  v_existing public.operation_receipts%rowtype;
  v_booth public.event_booths%rowtype;
  v_map public.event_maps%rowtype;
  v_day date;
  v_joined_id uuid;
  v_booth_name text;
  v_current_booth_name text;
  v_expected_booth_name text;
  v_info_url text;
  v_info_url_cleared boolean;
  v_note_version bigint;
  v_previous_note_text text;
  v_previous_note_images jsonb;
  v_hash text;
  v_name text;
  v_name_ref text;
  v_customer_id uuid;
  v_anchor_task_id uuid;
  v_priority text; v_priority_mode text; v_require_task_products boolean;
  v_note_command jsonb:=p_command->'boothNote';
  v_note_text text;
  v_note_images jsonb;
  v_items jsonb:=p_command->'items';
  v_item jsonb;
  v_task_id uuid;
  v_request_id uuid;
  v_item_name text;
  v_quantity integer;
  v_price bigint;
  v_limit bigint;
  v_images jsonb;
  v_task_ids uuid[]:=array[]::uuid[];
  v_changes jsonb:='[]'::jsonb;
  v_revision bigint;
  v_response jsonb; v_sync jsonb:='{}';
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072
    or jsonb_typeof(p_command->'boothId') is distinct from 'string' or jsonb_typeof(v_items) is distinct from 'array' then
    raise exception 'Choose a booth and enter the products to purchase.' using errcode='22023';
  end if;
  if jsonb_array_length(v_items) > 50 then
    raise exception 'Enter between one and fifty products.' using errcode='22023';
  end if;
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  select b.* into v_booth from public.event_booths b
  join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
  where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'boothId')::uuid);
  if not found then
    raise exception 'Choose a booth from the current activity map.' using errcode='PT409';
  end if;
  select * into strict v_map from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,v_booth.event_map_id);
  v_day:=v_map.event_day;
  if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  v_hash:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_existing.actor_id,v_existing.command_type,v_existing.payload_hash) is distinct from (v_actor,v_command,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;
  if not private.task_entry_current_booth(v_booth,v_map) then
    raise exception 'Choose a booth from the current activity map.' using errcode='PT409';
  end if;
  if p_command ? 'joinedBoothId' then
    if jsonb_typeof(p_command->'joinedBoothId') is distinct from 'string' then
      raise exception 'Select the two halves of the same booth.' using errcode='22023';
    end if;
    v_joined_id:=private.ensure_task_joined_booth(v_booth,(p_command->>'joinedBoothId')::uuid);
  end if;
  perform private.check_task_booth_overlap(p_team_id,p_event_id,v_booth.id,v_joined_id,null);
  if not private.task_entry_day_open(p_team_id,p_event_id,v_day) then
    raise exception 'The activity day no longer accepts requests.' using errcode='23514';
  end if;
  v_name:=private.task_entry_customer_name(private.demand_text(p_command->'customerName',1,case when p_command?'customerId' then 218 else 200 end,'customer name'));
  select priority_mode, require_task_products into strict v_priority_mode, v_require_task_products
    from public.events where (team_id,id)=(p_team_id,p_event_id);
  if jsonb_array_length(v_items) = 0 then
    if v_require_task_products then
      raise exception 'Enter between one and fifty products.' using errcode='22023';
    end if;
    -- Keep the original command hash for idempotent retries. The synthetic line owns the order note.
    v_items := jsonb_build_array(jsonb_build_object('taskId',gen_random_uuid(),'name','','quantity',1,
      'referenceUnitPriceMinor',null,'maxUnitPriceMinor',null,'images','[]'::jsonb)
      || case when p_command ? 'orderNote' then jsonb_build_object('orderNote',p_command->'orderNote') else '{}'::jsonb end);
  end if;
  v_priority:=case when p_command ? 'priority' then p_command->>'priority' else 'normal' end;
  if v_name='' or v_priority is null or not (private.event_priority_mode_allows(v_priority_mode,v_priority) or (v_priority_mode='off' and v_priority='normal')) then
    raise exception 'Enter a customer name and a valid priority.' using errcode='22023';
  end if;

  if p_command ? 'boothName' then
    v_booth_name:=private.demand_text(p_command->'boothName',1,200,'booth circle name');
    if private.task_entry_customer_name(v_booth_name)='' then
      raise exception 'Enter a booth circle name.' using errcode='22023';
    end if;
    if p_command ? 'expectedBoothName' and p_command->'expectedBoothName'<>'null'::jsonb then
      v_expected_booth_name:=private.demand_text(p_command->'expectedBoothName',1,200,'expected booth circle name');
    end if;
    -- The activity row lock serializes this check with other entry commands and map replacements.
    select c.booth_name into v_current_booth_name
      from private.activity_booth_circles c
      where (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,v_booth.id)
        and c.joined_booth_id is not distinct from v_joined_id;
    if v_booth_name collate "C" is distinct from v_current_booth_name then
      if v_expected_booth_name collate "C" is distinct from v_current_booth_name then
        raise exception 'The booth circle name changed. Refresh before saving.' using errcode='PT409';
      end if;
      insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
        values(p_team_id,p_event_id,v_booth.id,v_joined_id,v_booth_name)
      on conflict (team_id,event_id,event_booth_id,joined_booth_id) do update set booth_name=excluded.booth_name;
    end if;
  end if;

  if p_command ? 'boothInfoUrl' then
    v_info_url:=private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
    v_info_url_cleared:=v_info_url is null;
    if v_joined_id is null then
      update public.event_booths b
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_booth.id)
          and (b.info_url,b.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
    else
      update private.task_joined_booths j
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id)
          and (j.info_url,j.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
    end if;
  end if;

  if v_note_command is not null then
    if jsonb_typeof(v_note_command) is distinct from 'object'
      or not (v_note_command ? 'version')
      or jsonb_typeof(v_note_command->'version') not in ('string','null') then
      raise exception 'Provide the current booth note version.' using errcode='22023';
    end if;
    if v_joined_id is null then
      select n.version,n.note,n.image_paths into v_note_version,v_previous_note_text,v_previous_note_images
      from private.booth_task_notes n where (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,v_booth.id);
    else
      select j.version,j.note,j.image_paths into v_note_version,v_previous_note_text,v_previous_note_images
      from private.task_joined_booths j where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id);
    end if;
    if v_note_version::text is distinct from v_note_command->>'version' then
      raise exception 'The booth note changed. Refresh before saving.' using errcode='PT409';
    end if;
    v_note_text:=private.demand_text(v_note_command->'text',0,2000,'booth note');
    v_note_images:=coalesce(v_previous_note_images,'[]'::jsonb)||
      private.task_entry_images(v_note_command->'images',p_team_id,p_event_id,v_booth.id,'note',v_actor);
    select coalesce(jsonb_agg(path order by position),'[]'::jsonb) into v_note_images from (
      select image.path,min(image.position) position from jsonb_array_elements_text(v_note_images) with ordinality image(path,position)
      group by image.path
    ) unique_images;
    if jsonb_array_length(v_note_images)>10 then
      raise exception 'Up to ten booth note images are allowed.' using errcode='22023';
    end if;
    if (v_note_text,v_note_images) is distinct from (coalesce(v_previous_note_text,''),coalesce(v_previous_note_images,'[]'::jsonb)) then
      if v_joined_id is null then
        insert into private.booth_task_notes as current_note(team_id,event_id,event_booth_id,note,image_paths,version)
          values(p_team_id,p_event_id,v_booth.id,v_note_text,v_note_images,1)
        on conflict (team_id,event_id,event_booth_id) do update set
          note=excluded.note,image_paths=excluded.image_paths,version=current_note.version+1;
      else
        update private.task_joined_booths j set note=v_note_text,image_paths=v_note_images,version=coalesce(j.version,0)+1
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id);
      end if;
    end if;
  end if;

  if p_command ? 'customerId' or p_command ? 'anchorTaskId' then
    if jsonb_typeof(p_command->'customerId') is distinct from 'string' then
      raise exception 'Invalid customer ID.' using errcode='22023';
    end if;
    begin
      v_customer_id:=(p_command->>'customerId')::uuid;
    exception when invalid_text_representation then
      raise exception 'Invalid customer ID.' using errcode='22023';
    end;
    if p_command ? 'anchorTaskId' then
      if jsonb_typeof(p_command->'anchorTaskId') is distinct from 'string' then
        raise exception 'Invalid anchor task ID.' using errcode='22023';
      end if;
      begin
        v_anchor_task_id:=(p_command->>'anchorTaskId')::uuid;
      exception when invalid_text_representation then
        raise exception 'Invalid anchor task ID.' using errcode='22023';
      end;
      perform 1 from public.booth_tasks t
        join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
        left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
        join private.demand_customers c on (c.team_id,c.id)=(t.team_id,coalesce(e.customer_id,r.customer_id))
        where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_anchor_task_id) and t.archived_at is null
          and c.id=v_customer_id and (private.task_entry_customer_name(c.display_name)=v_name or exists (
        select from private.event_customer_identity_info(p_team_id,p_event_id,c.id) n
        where v_name in (private.task_entry_customer_name(n.base_name),private.task_entry_customer_name(n.display_name))))
        for update of t;
      if not found then
        raise exception 'The task customer changed. Refresh before saving.' using errcode='PT409';
      end if;
    elsif not exists(select from private.demand_customers c where (c.team_id,c.id)=(p_team_id,v_customer_id)
      and (private.task_entry_customer_name(c.display_name)=v_name or exists (
        select from private.event_customer_identity_info(p_team_id,p_event_id,c.id) n
        where v_name in (private.task_entry_customer_name(n.base_name),private.task_entry_customer_name(n.display_name))))) then
      raise exception 'The selected customer no longer matches.' using errcode='PT409';
    end if;
  else
    select c.id into v_customer_id from private.demand_customers c
      where c.team_id=p_team_id and private.task_entry_customer_name(c.display_name)=v_name
      order by (c.source_system=v_source) desc,(c.source_system='stallrun.field.temporary'),c.id limit 1;
    if v_customer_id is null then
      v_name_ref:=encode(sha256(convert_to(v_name,'UTF8')),'hex');
      insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
        values(p_team_id,v_source,v_name_ref,v_name) on conflict (team_id,source_system,customer_ref) do nothing;
      select c.id into v_customer_id from private.demand_customers c
        where (c.team_id,c.source_system,c.customer_ref)=(p_team_id,v_source,v_name_ref)
          and c.display_name=v_name;
      if v_customer_id is null then
        raise exception 'The customer name could not be matched.' using errcode='23505';
      end if;
    end if;
  end if;
  insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
    values(p_team_id,p_event_id,p_operation_id,v_booth.id,v_customer_id,v_priority);

  for v_item in select value from jsonb_array_elements(v_items) loop
    if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or not (v_item ?& array['referenceUnitPriceMinor','maxUnitPriceMinor']) then
      raise exception 'Provide a task ID and prices for every product.' using errcode='22023';
    end if;
    v_task_id:=(v_item->>'taskId')::uuid;
    if v_task_id=any(v_task_ids) then
      raise exception 'Each product needs its own task ID.' using errcode='22023';
    end if;
    v_item_name:=private.task_entry_customer_name(private.demand_text(v_item->'name',0,300,'item name'));
    if v_item_name='' and (v_require_task_products or jsonb_array_length(v_items)>1) then
      raise exception 'Enter the product name.' using errcode='22023';
    end if;
    v_quantity:=case when v_item_name='' and not (v_item ? 'quantity') then 1
      else private.field_integer(v_item->'quantity',1,1000000) end;
    v_price:=case when v_item->'referenceUnitPriceMinor'<>'null'::jsonb
      then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end;
    v_limit:=case when v_item->'maxUnitPriceMinor'<>'null'::jsonb
      then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end;
    v_images:=private.task_entry_images(v_item->'images',p_team_id,p_event_id,v_booth.id,v_task_id::text,v_actor);
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
      requested_booth_code,item_name,quantity_requested,max_unit_price_minor,reference_unit_price_minor,priority,
      event_booth_id,resolved_at,customer_id,customer_demand_id,joined_booth_id)
    values(p_team_id,p_event_id,v_source,v_task_id::text,v_item,encode(sha256(convert_to(v_item::text,'UTF8')),'hex'),
      v_booth.normalized_booth_code,v_item_name,v_quantity,v_limit,v_price,v_priority,v_booth.id,now(),v_customer_id,p_operation_id,v_joined_id)
    returning id into v_request_id;
    insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,field_request_images)
      values(v_task_id,p_team_id,p_event_id,v_request_id,v_booth.id,v_images);
    v_task_ids:=array_append(v_task_ids,v_task_id);
    v_changes:=v_changes||jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request_id,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert','eventDay',v_day));
  end loop;
  if p_command ? 'syncBoothToEventDays' then
    v_sync:=private.sync_booth_to_event_days(p_team_id,p_event_id,v_actor,v_booth.id,v_joined_id,p_command->'syncBoothToEventDays');
    v_changes:=v_changes||(v_sync->'changes');
    if v_changes='[]'::jsonb then
      v_changes:=jsonb_build_array(jsonb_build_object('entity','event_booth','entityId',p_command->>'boothId','action','upsert'));
    end if;
  end if;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command,v_changes) returning revision into v_revision;
  v_response:=jsonb_build_object('taskIds',to_jsonb(v_task_ids),'revision',v_revision::text);
  v_response:=v_response||(v_sync-'changes'); insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$function$;

CREATE OR REPLACE FUNCTION private.task_booth_edit(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := private.member_actor();
  v_command constant text := 'task_booth_edit';
  v_hash text;
  v_previous public.operation_receipts%rowtype;
  v_event_revision text;
  v_booth_id uuid;
  v_location private.field_task_locations%rowtype;
  v_booth_name text;
  v_previous_name text;
  v_info_url text;
  v_info_url_cleared boolean;
  v_previous_info_url text;
  v_note jsonb;
  v_note_text text;
  v_note_images jsonb;
  v_old_note_text text;
  v_old_note_images jsonb;
  v_current_note_refs jsonb;
  v_items jsonb := coalesce(p_command->'items', '[]'::jsonb);
  v_item jsonb;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_priority_mode text; v_require_task_products boolean;
  v_before private.task_booth_effective_requests%rowtype;
  v_after private.task_booth_effective_requests%rowtype;
  v_customer_name text;
  v_images jsonb;
  v_product_images jsonb;
  v_old_images jsonb;
  v_groups uuid[] := '{}';
  v_task_ids uuid[] := '{}';
  v_changes jsonb := '[]'::jsonb;
  v_shared boolean := false;
  v_revision bigint;
  v_response jsonb; v_sync jsonb:='{}';
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text) > 262144
    or (p_command - array['boothId', 'expectedEventRevision', 'boothName', 'boothNote', 'boothInfoUrl', 'catalogImages', 'items', 'syncBoothToEventDays']) <> '{}'::jsonb
    or jsonb_typeof(p_command->'boothId') is distinct from 'string'
    or jsonb_typeof(p_command->'expectedEventRevision') is distinct from 'string'
    or p_command->>'expectedEventRevision' !~ '^[0-9]{1,19}$'
    or jsonb_typeof(v_items) is distinct from 'array' then
    raise exception 'Provide the booth and its current activity revision.' using errcode = '22023';
  end if;
  if jsonb_array_length(v_items) > 200
    or (select count(distinct value->>'taskId') from jsonb_array_elements(v_items)) <> jsonb_array_length(v_items)
    or (jsonb_array_length(v_items) = 0 and not (p_command ?| array['boothName', 'boothNote', 'boothInfoUrl', 'catalogImages', 'syncBoothToEventDays'])) then
    raise exception 'Provide distinct edited task items or booth details.' using errcode = '22023';
  end if;
  v_booth_id := (p_command->>'boothId')::uuid;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_previous from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_previous.actor_id, v_previous.command_type, v_previous.payload_hash) is distinct from (v_actor, v_command, v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return v_previous.response;
  end if;
  select priority_mode, last_revision::text, require_task_products into strict v_priority_mode, v_event_revision, v_require_task_products from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id);
  if v_event_revision is distinct from p_command->>'expectedEventRevision' then
    raise exception 'The activity changed. Refresh the booth before saving.' using errcode = 'PT409';
  end if;
  select l.* into v_location from private.field_task_locations l
    where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth_id)
      and l.archived_at is null
    order by (l.mapped_booth_id is null), l.task_id limit 1;
  if not found or not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_location.event_day) then
    raise exception 'The selected booth is unavailable.' using errcode = '42501';
  end if;
  if v_location.mapped_booth_id is null
    and (p_command ?| array['boothName', 'boothInfoUrl', 'boothNote', 'catalogImages', 'syncBoothToEventDays']) then
    raise exception 'The selected booth is unavailable.' using errcode = '42501';
  end if;
  if not private.task_entry_day_open(p_team_id, p_event_id, v_location.event_day) then
    raise exception 'This activity day no longer accepts task edits.' using errcode = '23514';
  end if;
  if p_command ? 'boothName' then
    if p_command->'boothName' <> 'null'::jsonb then
      v_booth_name := private.demand_text(p_command->'boothName', 1, 200, 'booth circle name');
      if private.task_entry_customer_name(v_booth_name) = '' then
        raise exception 'Enter a booth circle name or clear it.' using errcode = '22023';
      end if;
    end if;
    select c.booth_name into v_previous_name from private.activity_booth_circles c
      where (c.team_id, c.event_id, c.event_booth_id) = (p_team_id, p_event_id, v_location.mapped_booth_id)
        and c.joined_booth_id is not distinct from v_location.joined_booth_id;
    if v_booth_name collate "C" is distinct from v_previous_name then
      if v_booth_name is null then
        delete from private.activity_booth_circles c
          where (c.team_id, c.event_id, c.event_booth_id) = (p_team_id, p_event_id, v_location.mapped_booth_id)
            and c.joined_booth_id is not distinct from v_location.joined_booth_id;
      else
        insert into private.activity_booth_circles(team_id, event_id, event_booth_id, joined_booth_id, booth_name)
          values (p_team_id, p_event_id, v_location.mapped_booth_id, v_location.joined_booth_id, v_booth_name)
          on conflict (team_id, event_id, event_booth_id, joined_booth_id) do update set booth_name = excluded.booth_name;
      end if;
      v_shared := true;
    end if;
  end if;
  if p_command ? 'boothInfoUrl' then
    v_info_url := private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
    v_info_url_cleared := v_info_url is null;
    if v_location.joined_booth_id is null then
      select private.effective_booth_info_url(b.info_url, b.info_url_cleared, d.booth_url)
        into v_previous_info_url
        from public.event_booths b
        left join private.demand_booth_details d
          on (d.team_id, d.event_id, d.event_booth_id) = (b.team_id, b.event_id, b.id)
        where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_location.mapped_booth_id);
      update public.event_booths b
        set info_url = v_info_url, info_url_cleared = v_info_url_cleared
        where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_location.mapped_booth_id)
          and (b.info_url, b.info_url_cleared) is distinct from (v_info_url, v_info_url_cleared);
    else
      select private.effective_booth_info_url(j.info_url, j.info_url_cleared, jd.booth_url)
        into v_previous_info_url
        from private.task_joined_booths j
        left join private.demand_joined_booth_details jd
          on (jd.team_id, jd.event_id, jd.joined_booth_id) = (j.team_id, j.event_id, j.id)
        where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_location.joined_booth_id);
      update private.task_joined_booths j
        set info_url = v_info_url, info_url_cleared = v_info_url_cleared
        where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_location.joined_booth_id)
          and (j.info_url, j.info_url_cleared) is distinct from (v_info_url, v_info_url_cleared);
    end if;
    if v_info_url collate "C" is distinct from v_previous_info_url then
      v_shared := true;
    end if;
  end if;
  if p_command ?| array['boothNote', 'catalogImages'] then
    v_note := p_command->'boothNote';
    if p_command ? 'boothNote' and (jsonb_typeof(v_note) is distinct from 'object'
      or (v_note - array['text', 'images']) <> '{}'::jsonb or not (v_note ? 'text')
      or (p_command ? 'catalogImages' and v_note ? 'images')) then
      raise exception 'Provide booth note text and one list of catalog images.' using errcode = '22023';
    end if;
    if v_location.joined_booth_id is null then
      select n.note, n.image_paths into v_old_note_text, v_old_note_images from private.booth_task_notes n
        where (n.team_id, n.event_id, n.event_booth_id) = (p_team_id, p_event_id, v_location.mapped_booth_id);
    else
      select j.note, j.image_paths into strict v_old_note_text, v_old_note_images from private.task_joined_booths j
        where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_location.joined_booth_id);
    end if;
    v_note_text := case when p_command ? 'boothNote' then private.demand_text(v_note->'text', 0, 2000, 'customer booth note')
      else coalesce(v_old_note_text, '') end;
    v_note_images := coalesce(v_old_note_images, '[]'::jsonb);
    if p_command ? 'catalogImages' then
      v_note_images := private.edit_activity_booth_catalog(p_team_id, p_event_id, v_location.mapped_booth_id,
        v_location.joined_booth_id, v_actor, p_command->'catalogImages', v_note_images);
      v_shared := true;
    elsif v_note ? 'images' then
      select coalesce(jsonb_agg(distinct ref) filter (where ref is not null), '[]'::jsonb) into v_current_note_refs
      from (
        select value as ref from jsonb_array_elements_text(coalesce(v_old_note_images, '[]'::jsonb))
        union all
        select coalesce(nullif(i->>'path', ''), nullif(i->>'url', '')) as ref
          from jsonb_array_elements(private.activity_booth_catalog_images(p_team_id, p_event_id,
            v_location.mapped_booth_id, v_location.joined_booth_id, v_old_note_images)) i
      ) refs;
      v_note_images := private.task_booth_edit_images(v_note->'images', v_current_note_refs, p_team_id, p_event_id,
        v_location.mapped_booth_id, null, v_actor);
    end if;
    if (v_note_text, v_note_images) is distinct from (coalesce(v_old_note_text, ''), coalesce(v_old_note_images, '[]'::jsonb)) then
      if v_location.joined_booth_id is null then
        insert into private.booth_task_notes as current_note(team_id, event_id, event_booth_id, note, image_paths, version)
          values (p_team_id, p_event_id, v_location.mapped_booth_id, v_note_text, v_note_images, 1)
          on conflict (team_id, event_id, event_booth_id) do update
            set note = excluded.note, image_paths = excluded.image_paths, version = current_note.version + 1;
      else
        update private.task_joined_booths j set note = v_note_text, image_paths = v_note_images, version = coalesce(j.version, 0) + 1
          where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_location.joined_booth_id);
      end if;
      v_shared := true;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(v_items) order by value->>'taskId' loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or (v_item - array['taskId', 'version', 'customerName', 'itemName', 'quantityRequested', 'referenceUnitPriceMinor',
        'maxUnitPriceMinor', 'priority', 'note', 'images', 'productImages']) <> '{}'::jsonb
      or (v_item ?& array['images', 'productImages'])
      or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or jsonb_typeof(v_item->'version') is distinct from 'string' then
      raise exception 'Provide each edited task and its current version.' using errcode = '22023';
    end if;
    select t.* into v_task from public.booth_tasks t
      join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
      where (t.team_id, t.event_id, t.id) = (p_team_id, p_event_id, (v_item->>'taskId')::uuid)
        and l.booth_group_id = v_booth_id and l.archived_at is null;
    if not found then raise exception 'The edited task does not belong to this booth.' using errcode = '42501'; end if;
    if v_task.version::text is distinct from v_item->>'version' then
      raise exception 'The task changed. Refresh the booth before saving.' using errcode = 'PT409';
    end if;
    select * into strict v_request from public.source_requests r
      where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
    select * into strict v_before from private.task_booth_effective_requests r
      where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
    v_after := v_before;
    if v_item ? 'customerName' then
      v_customer_name := private.task_entry_customer_name(private.demand_text(v_item->'customerName', 1, 200, 'customer name'));
      if v_customer_name = '' then raise exception 'Enter the customer name.' using errcode = '22023'; end if;
      if not exists(select 1 from private.demand_customers c where (c.team_id, c.id) = (p_team_id, v_before.customer_id)
        and c.display_name = v_customer_name) then
        v_after.customer_id := private.task_booth_edit_customer(p_team_id, v_customer_name);
      end if;
    end if;
    if v_item ? 'itemName' then
      v_after.item_name := private.task_entry_customer_name(private.demand_text(v_item->'itemName', 0, 300, 'item name'));
      if v_after.item_name = '' and v_require_task_products and v_before.item_name <> '' then raise exception 'Enter the product name.' using errcode = '22023'; end if;
    end if;
    if v_item ? 'quantityRequested' then
      v_after.quantity_requested := private.field_integer(v_item->'quantityRequested', 0, 1000000);
    end if;
    if v_item ? 'referenceUnitPriceMinor' then
      v_after.has_reference_price := true;
      v_after.reference_unit_price_minor := case when v_item->'referenceUnitPriceMinor' <> 'null'::jsonb
        then private.field_integer(v_item->'referenceUnitPriceMinor', 0, 9007199254740991) end;
    end if;
    if v_item ? 'maxUnitPriceMinor' then
      v_after.max_unit_price_minor := case when v_item->'maxUnitPriceMinor' <> 'null'::jsonb
        then private.field_integer(v_item->'maxUnitPriceMinor', 0, 9007199254740991) end;
    end if;
    if v_item ? 'priority' then
      v_after.priority := v_item->>'priority';
      if v_after.priority is null or not private.valid_priority(v_after.priority)
        or (v_after.priority is distinct from v_before.priority and not private.event_priority_mode_allows(v_priority_mode, v_after.priority)) then
        raise exception 'Choose a valid task priority.' using errcode = '22023';
      end if;
    end if;
    if (v_after.customer_id, v_after.item_name, v_after.quantity_requested, v_after.has_reference_price,
      v_after.reference_unit_price_minor, v_after.max_unit_price_minor, v_after.priority) is distinct from
      (v_before.customer_id, v_before.item_name, v_before.quantity_requested, v_before.has_reference_price,
      v_before.reference_unit_price_minor, v_before.max_unit_price_minor, v_before.priority)
      and (v_task.execution_status = 'done' or exists(select 1 from public.purchase_records p
        where (p.team_id, p.event_id, p.task_id) = (p_team_id, p_event_id, v_task.id))
        or private.field_settlement_pending_arrival(p_team_id, p_event_id, v_task.id, v_location.event_day)) then
      raise exception 'Purchased task demand values cannot be changed.' using errcode = '23514';
    end if;
    if v_request.customer_demand_id is not null and (v_after.customer_id, v_after.priority) is distinct from
      (v_before.customer_id, v_before.priority) then
      v_groups := array_append(v_groups, v_request.customer_demand_id);
    end if;
    if v_item ? 'note' then
      v_after.note := case when v_item->'note' <> 'null'::jsonb then
        nullif(private.demand_text(v_item->'note', 0, 2000, 'customer booth note'), '') end;
    end if;
    v_images := v_task.field_request_images;
    v_product_images := v_task.field_product_images;
    if v_item ? 'productImages' or (v_item ? 'images' and v_request.customer_demand_id is not null) then
      v_product_images := private.validate_task_product_images(coalesce(v_item->'productImages', v_item->'images'),
        v_task, v_request, v_actor);
    elsif v_item ? 'images' then
      if (v_task.event_booth_id, v_request.joined_booth_id) is distinct from
        (v_location.mapped_booth_id, v_location.joined_booth_id)
        or exists(select 1 from jsonb_array_elements_text(v_task.field_product_images) i(value) where v_item->'images' ? i.value) then
        raise exception 'Edit the catalog at the original activity booth.' using errcode = '42501';
      end if;
      select coalesce(jsonb_agg(distinct ref) filter (where ref is not null), '[]'::jsonb) into v_old_images
      from (
        select coalesce(nullif(i->>'path', ''), nullif(i->>'url', '')) as ref
          from jsonb_array_elements(private.field_demand_image_projection(v_request.request_images, v_task.field_request_images)) i
        union all
        select value as ref
          from jsonb_array_elements_text(coalesce(v_task.field_request_images, '[]'::jsonb))
      ) refs;
      v_images := private.task_booth_edit_images(v_item->'images', v_old_images, p_team_id, p_event_id, null, v_task.id, v_actor);
    end if;
    if v_after is distinct from v_before then
      insert into private.task_booth_request_edits(team_id, event_id, source_request_id, customer_id, item_name, quantity_requested,
        has_reference_price, reference_unit_price_minor, max_unit_price_minor, priority, note)
      values (p_team_id, p_event_id, v_task.source_request_id, v_after.customer_id, v_after.item_name, v_after.quantity_requested,
        v_after.has_reference_price, v_after.reference_unit_price_minor, v_after.max_unit_price_minor, v_after.priority, v_after.note)
      on conflict (team_id, event_id, source_request_id) do update set
        customer_id = excluded.customer_id, item_name = excluded.item_name, quantity_requested = excluded.quantity_requested,
        has_reference_price = excluded.has_reference_price, reference_unit_price_minor = excluded.reference_unit_price_minor,
        max_unit_price_minor = excluded.max_unit_price_minor, priority = excluded.priority, note = excluded.note;
    end if;
    if v_after is distinct from v_before or (v_images, v_product_images) is distinct from
      (v_task.field_request_images, v_task.field_product_images) then
      update public.booth_tasks t set version = version + 1, updated_at = clock_timestamp(),
        field_request_images = v_images, field_product_images = v_product_images
        where (t.team_id, t.event_id, t.id) = (p_team_id, p_event_id, v_task.id);
      v_task_ids := array_append(v_task_ids, v_task.id);
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'entity', 'booth_task', 'entityId', v_task.id, 'taskId', v_task.id, 'action', 'upsert',
        'eventDay', v_location.event_day, 'boothCode', v_location.booth_code, 'taskLabel', v_after.item_name,
        'changedFields', (select jsonb_agg(key order by key) from jsonb_object_keys(v_item - array['taskId', 'version']) key)));
    end if;
  end loop;

  if exists(
    select 1 from private.field_task_locations l
    join public.source_requests r on (r.team_id, r.event_id, r.id) = (l.team_id, l.event_id, l.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id, effective.event_id, effective.id) = (r.team_id, r.event_id, r.id)
    where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth_id) and l.archived_at is null
      and r.customer_demand_id = any(v_groups)
    group by r.customer_demand_id having count(distinct (effective.customer_id, effective.priority)) > 1
  ) then
    raise exception 'Update the customer and priority together for this booth demand group.' using errcode = '23514';
  end if;
  if v_shared then
    v_changes := v_changes || coalesce((select jsonb_agg(jsonb_build_object(
      'entity', 'booth_task', 'entityId', l.task_id, 'taskId', l.task_id, 'action', 'upsert',
      'eventDay', l.event_day, 'boothCode', l.booth_code, 'taskLabel', r.item_name) order by l.task_id)
      from private.field_task_locations l
      join private.task_booth_effective_requests r on (r.team_id, r.event_id, r.id) = (l.team_id, l.event_id, l.source_request_id)
      where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth_id)
        and l.archived_at is null and not (l.task_id = any(v_task_ids))), '[]'::jsonb);
  end if;
  if p_command ? 'syncBoothToEventDays' then
    v_sync:=private.sync_booth_to_event_days(p_team_id,p_event_id,v_actor,v_location.mapped_booth_id,v_location.joined_booth_id,p_command->'syncBoothToEventDays');
    v_changes:=v_changes||(v_sync->'changes');
    if v_changes='[]'::jsonb then
      v_changes:=jsonb_build_array(jsonb_build_object('entity','event_booth','entityId',p_command->>'boothId','action','upsert'));
    end if;
  end if;
  if v_changes = '[]'::jsonb then
    return jsonb_build_object('revision', v_event_revision, 'taskIds', '[]'::jsonb);
  end if;
  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command, v_changes) returning revision into v_revision;
  v_response := jsonb_build_object('revision', v_revision::text, 'taskIds', to_jsonb(v_task_ids));
  v_response:=v_response||(v_sync-'changes'); insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$function$;

CREATE OR REPLACE FUNCTION private.edit_field_task_product(p_task booth_tasks, p_day date, p_patch jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_before private.task_booth_effective_requests%rowtype;
  v_after private.task_booth_effective_requests%rowtype;
begin
  select * into strict v_before from private.task_booth_effective_requests r
    where (r.team_id,r.event_id,r.id)=(p_task.team_id,p_task.event_id,p_task.source_request_id);
  v_after:=v_before;
  if p_patch ? 'itemName' then
    v_after.item_name:=private.task_entry_customer_name(private.demand_text(p_patch->'itemName',0,300,'item name'));
    if v_after.item_name='' and v_before.item_name<>'' and exists(
      select 1 from public.events where (team_id,id)=(p_task.team_id,p_task.event_id) and require_task_products
    ) then
      raise exception 'Enter the product name.' using errcode='22023';
    end if;
  end if;
  if p_patch ? 'quantityRequested' then
    v_after.quantity_requested:=private.field_integer(p_patch->'quantityRequested',1,1000000);
  end if;
  if p_patch ? 'referenceUnitPriceMinor' then
    v_after.has_reference_price:=true;
    v_after.reference_unit_price_minor:=case when p_patch->'referenceUnitPriceMinor'<>'null'::jsonb
      then private.field_integer(p_patch->'referenceUnitPriceMinor',0,9007199254740991) end;
  end if;
  if p_patch ? 'maxUnitPriceMinor' then
    v_after.max_unit_price_minor:=case when p_patch->'maxUnitPriceMinor'<>'null'::jsonb
      then private.field_integer(p_patch->'maxUnitPriceMinor',0,9007199254740991) end;
  end if;
  if v_after is not distinct from v_before then return v_before.item_name; end if;
  if p_task.execution_status='done' or exists(select 1 from public.purchase_records p
    where (p.team_id,p.event_id,p.task_id)=(p_task.team_id,p_task.event_id,p_task.id))
    or private.field_settlement_pending_arrival(p_task.team_id,p_task.event_id,p_task.id,p_day) then
    raise exception 'Purchased task demand values cannot be changed.' using errcode='23514';
  end if;
  insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,
    has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
  values(p_task.team_id,p_task.event_id,p_task.source_request_id,v_after.customer_id,v_after.item_name,v_after.quantity_requested,
    v_after.has_reference_price,v_after.reference_unit_price_minor,v_after.max_unit_price_minor,v_after.priority,v_after.note)
  on conflict (team_id,event_id,source_request_id) do update set
    item_name=excluded.item_name,quantity_requested=excluded.quantity_requested,has_reference_price=excluded.has_reference_price,
    reference_unit_price_minor=excluded.reference_unit_price_minor,max_unit_price_minor=excluded.max_unit_price_minor;
  return v_after.item_name;
end;
$function$;

CREATE OR REPLACE FUNCTION private.field_command_before_deferral_sync(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_effective_status text;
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
    or v_type is null or v_type not in ('record', 'mark', 'add', 'finalize') then
    raise exception 'Invalid field operation.' using errcode = '22023';
  end if;
  v_command_type := 'field_' || v_type;
  if not private.has_full_event_access(p_team_id, p_event_id, v_user)
    and not private.has_day_event_access(p_team_id, p_event_id, v_user) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_user]);
  if (v_type = 'finalize' and not private.can_manage_event(p_team_id, p_event_id))
    or (v_type <> 'finalize' and not private.has_full_event_access(p_team_id, p_event_id, v_user)
      and not private.has_day_event_access(p_team_id, p_event_id, v_user)) then
    raise exception 'The account cannot perform this operation.' using errcode = '42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if v_existing.actor_id <> v_user or v_existing.command_type <> v_command_type or v_existing.payload_hash <> v_hash then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    if not private.has_full_event_access(p_team_id, p_event_id, v_user) and (
      (v_type = 'add' and not private.can_operate_event_day(p_team_id, p_event_id, v_user,
        private.event_booth_day(p_team_id, p_event_id, coalesce((
          select j.booth_a_id from private.task_joined_booths j
          where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, (p_command->>'boothId')::uuid)
        ), (p_command->>'boothId')::uuid))))
      or (v_type in ('record', 'mark') and not private.can_operate_event_day(p_team_id, p_event_id, v_user,
        private.field_task_day(p_team_id, p_event_id, (p_command->>'taskId')::uuid)))
    ) then
      raise exception 'The activity day is unavailable.' using errcode = '42501';
    end if;
    if v_type = 'record' and v_existing.outcome = 'accepted' and not (v_existing.response ? 'taskVersion')
      and v_existing.response->>'taskId' = p_command->>'taskId' and v_existing.response->>'purchaseId' is not null then
      return v_existing.response || jsonb_build_object('taskVersion', ((p_command->>'version')::bigint + 1)::text);
    end if;
    return v_existing.response;
  end if;

  select * into strict v_event from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id);
  v_effective_status := private.compute_effective_event_status(
    v_event.status,
    private.event_effective_start_at(p_team_id, p_event_id),
    private.event_effective_end_at(p_team_id, p_event_id)
  );
  if v_effective_status = 'archived'
    or (v_effective_status = 'closed' and not (v_type in ('record', 'finalize') and private.can_manage_event(p_team_id, p_event_id)))
    or exists (
      select 1 from public.settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized'
    ) then
    raise exception 'The activity has finished.' using errcode = '23514';
  end if;

  if v_type = 'record' then
    v_task := private.field_task_for_write(p_team_id, p_event_id, p_command, null);
    v_task_id := v_task.id;
    v_quantity := private.field_integer(p_command->'quantity', 0, 1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode = '22023';
    end if;
    if p_command->'unitPriceMinor' <> 'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991);
      if v_price::numeric * v_quantity > 9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode = '22023';
      end if;
    end if;
    v_note := private.demand_text(p_command->'note', 0, 2000, 'purchase note');
    v_status := p_command->>'resultStatus';
    if v_status is null or v_status not in ('purchased', 'partial', 'unavailable', 'cancelled') then
      raise exception 'Choose a purchase result.' using errcode = '22023';
    end if;
    select * into strict v_demand from private.task_booth_effective_requests r
      where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
    select p.id into v_prev from private.field_latest_purchases(p_team_id, p_event_id) p where p.task_id = v_task.id;
    insert into public.purchase_records(team_id, event_id, task_id, source_request_id, quantity,
      unit_price_minor, result_status, note, supersedes_record_id, recorded_by)
    values (p_team_id, p_event_id, v_task.id, v_task.source_request_id, v_quantity, v_price, v_status, v_note, v_prev, v_user)
    returning * into v_purchase;
    update public.booth_tasks set execution_status = 'done', result_status = v_purchase.result_status,
      provisional_result = null, version = version + 1, updated_at = now(),
      exception_flags = array_remove(array[
        case when v_purchase.result_status = 'partial' then 'partial_purchase' end,
        case when v_quantity > v_demand.quantity_requested then 'over_purchase' end,
        case when v_quantity > 0 and v_price > v_demand.max_unit_price_minor then 'price_exceeds_limit' end
      ], null)
    where id = v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity', 'booth_task', 'entityId', v_task.id, 'action', 'upsert'),
      jsonb_build_object('entity', 'purchase_record', 'entityId', v_purchase.id, 'action', 'upsert')
    );
  elsif v_type = 'mark' then
    v_task := private.field_task_for_write(p_team_id, p_event_id, p_command, null);
    v_task_id := v_task.id;
    if v_task.execution_status = 'done' then
      raise exception 'A completed task cannot receive a provisional result.' using errcode = 'PT409';
    end if;
    v_status := p_command->>'mark';
    if not (p_command ? 'mark') or (v_status is not null and v_status not in ('partial', 'unavailable')) then
      raise exception 'Choose a provisional result.' using errcode = '22023';
    end if;
    update public.booth_tasks set provisional_result = v_status, version = version + 1, updated_at = now()
      where id = v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity', 'booth_task', 'entityId', v_task.id, 'action', 'upsert'));
  elsif v_type = 'add' then
    if v_effective_status = 'settling' then
      raise exception 'The activity no longer accepts new requests.' using errcode = '23514';
    end if;
    v_booth_id := (p_command->>'boothId')::uuid;
    select j.id, j.booth_a_id into v_joined_id, v_booth_id from private.task_joined_booths j
      where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_booth_id);
    if not found then v_booth_id := (p_command->>'boothId')::uuid; end if;
    select * into v_booth from public.event_booths b
      where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_booth_id);
    if not found then raise exception 'Select a booth from the published activity map.' using errcode = '22023'; end if;
    if not private.can_operate_event_day(p_team_id, p_event_id, v_user,
      private.event_booth_day(p_team_id, p_event_id, v_booth.id)) then
      raise exception 'The activity booth is unavailable.' using errcode = '42501';
    end if;
    if p_command ? 'joinedBoothId' then
      if v_joined_id is not null or jsonb_typeof(p_command->'joinedBoothId') is distinct from 'string' then
        raise exception 'Select the two halves of the same booth.' using errcode = '22023';
      end if;
      v_joined_id := private.ensure_task_joined_booth(v_booth, (p_command->>'joinedBoothId')::uuid);
    end if;
    perform private.check_task_booth_overlap(p_team_id, p_event_id, v_booth.id, v_joined_id, null);
    v_item_name := private.task_entry_customer_name(private.demand_text(p_command->'itemName', 0, 300, 'item name'));
    if v_item_name = '' and v_event.require_task_products then
      raise exception 'Enter the product name.' using errcode='22023';
    end if;
    v_customer_name := btrim(private.demand_text(p_command->'customerName', 1, 200, 'customer name'));
    v_note := private.demand_text(p_command->'note', 0, 2000, 'request note');
    v_quantity := private.field_integer(p_command->'quantity', 1, 1000000);
    if v_item_name <> '' and not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode = '22023';
    end if;
    if p_command->'unitPriceMinor' <> 'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991);
    end if;
    insert into private.demand_customers(team_id, source_system, customer_ref, display_name)
      values (p_team_id, 'stallrun.field.temporary', p_event_id::text || ':' || p_operation_id::text, v_customer_name) returning id into v_customer;
    insert into public.source_requests(team_id, event_id, source_system, external_request_id, raw_payload, payload_hash,
      requested_booth_code, item_name, note, quantity_requested, max_unit_price_minor, event_booth_id, resolved_at, customer_id, unit_label, joined_booth_id)
    values (p_team_id, p_event_id, 'stallrun.field.temporary', p_operation_id::text, p_command, v_hash, v_booth.normalized_booth_code,
      v_item_name, nullif(v_note, ''), v_quantity, v_price, v_booth.id, now(), v_customer, '件', v_joined_id)
    returning * into v_request;
    insert into public.booth_tasks(team_id, event_id, source_request_id, event_booth_id)
      values (p_team_id, p_event_id, v_request.id, v_booth.id) returning id into v_task_id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity', 'source_request', 'entityId', v_request.id, 'action', 'upsert'),
      jsonb_build_object('entity', 'booth_task', 'entityId', v_task_id, 'action', 'upsert')
    );
  else
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' then
      raise exception 'The activity changed. Review the latest settlement before confirming.' using errcode = 'PT409';
    end if;
    select coalesce(max(s.version), 0) + 1 into v_version from public.settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id);
    insert into public.settlement_versions(team_id, event_id, version, based_on_revision)
      values (p_team_id, p_event_id, v_version, v_event.last_revision) returning id into v_settlement;
    insert into public.settlement_lines(team_id, event_id, settlement_version_id, purchase_record_id, source_request_id)
      select p_team_id, p_event_id, v_settlement, p.id, p.source_request_id
      from private.field_latest_purchases(p_team_id, p_event_id) p;
    select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_object(
      'purchaseRecordId', l.purchase_record_id, 'sourceRequestId', l.source_request_id, 'quantity', l.quantity,
      'unitPriceMinor', l.unit_price_minor, 'request', l.request_snapshot
    ) order by l.source_request_id), '[]'::jsonb)::text, 'UTF8')), 'hex')
      into v_snapshot_hash from public.settlement_lines l where l.settlement_version_id = v_settlement;
    update public.settlement_versions set status = 'finalized', finalized_by = v_user, finalized_at = now(),
      snapshot_hash = v_snapshot_hash, total_minor = 0 where id = v_settlement returning total_minor into v_total;
    v_changes := jsonb_build_array(jsonb_build_object('entity', 'settlement_version', 'entityId', v_settlement, 'action', 'upsert'));
  end if;

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command_type, v_changes) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision', v_revision::text, 'taskId', v_task_id, 'taskVersion', v_task_version::text, 'purchaseId', v_purchase.id,
    'settlementId', v_settlement, 'totalMinor', v_total
  ));
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_user, v_command_type, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$function$;

CREATE OR REPLACE FUNCTION private.catalog_booth_metadata(p_team uuid, p_event uuid, p_maps uuid[], p_portal boolean, p_prices boolean, p_point uuid)
 RETURNS TABLE(map_id uuid, booth_id uuid, payload jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with pairs as materialized (
    select j.* from private.task_joined_booths j
    where (j.team_id,j.event_id)=(p_team,p_event) and j.event_map_id=any(p_maps)
      and (p_point is null or p_point in (j.booth_a_id,j.booth_b_id))
  ), candidate_tasks as materialized (
    -- Direct tasks are anchored on a physical ID (half A for a pair).
    -- Relocations may inherit the original location, so resolve those in the view.
    select t.id from public.booth_tasks t
    where (t.team_id,t.event_id)=(p_team,p_event) and t.archived_at is null and p_point is null
    union all
    select t.id from (select p_point id union select booth_a_id from pairs) anchors
    join public.booth_tasks t on (t.team_id,t.event_id,t.event_booth_id)=(p_team,p_event,anchors.id)
    where t.archived_at is null and t.field_location_code is null and p_point is not null
    union all
    select t.id from public.booth_tasks t
    where (t.team_id,t.event_id)=(p_team,p_event) and t.archived_at is null
      and t.field_location_code is not null and p_point is not null
  ), locations as materialized (
    select l.booth_group_id,l.task_id,l.source_request_id from candidate_tasks k
    cross join lateral (
      select booth_group_id,task_id,source_request_id from private.field_task_locations
      where (team_id,event_id,task_id)=(p_team,p_event,k.id) offset 0
    ) l
    where p_point is null or l.booth_group_id=p_point or l.booth_group_id in (select id from pairs)
  ), occupied as materialized (
    select distinct booth_group_id from locations
  ), tasks as materialized (
    -- Same normalization, tie-break and price consensus as event_booth_existing_products,
    -- restricted to the task IDs above so a point read never builds an event-wide preset list.
    select l.booth_group_id,l.task_id,private.normalize_product_name(d.item_name) norm_name,
      private.trim_product_name(d.item_name) trimmed_name,case when d.has_reference_price then d.reference_unit_price_minor
        when not p_portal and r.customer_demand_id is null then d.max_unit_price_minor end price
    from locations l
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(p_team,p_event,l.source_request_id)
    join public.source_requests r on r.id=d.id
    where btrim(d.item_name) <> ''
  ), names as (
    select distinct on (booth_group_id, norm_name) booth_group_id, norm_name, trimmed_name canonical_name
    from tasks group by booth_group_id, norm_name, trimmed_name
    order by booth_group_id, norm_name, count(*) desc, min(task_id::text) collate "C" asc, trimmed_name collate "C" asc
  ), counts as (
    select t.booth_group_id, n.canonical_name, count(*) usage_count,
      case when p_prices and count(distinct t.price) filter (where t.price is not null)=1 then min(t.price) end consensus_price,
      p_prices and count(distinct t.price) filter (where t.price is not null)>1 price_conflict
    from tasks t join names n using (booth_group_id, norm_name)
    group by t.booth_group_id, t.norm_name, n.canonical_name
  ), products as materialized (
    select p.booth_group_id,jsonb_agg(jsonb_build_object('name',p.canonical_name,'referenceUnitPriceMinor',p.consensus_price)
      || case when p.price_conflict then '{"priceConflict":true}'::jsonb else '{}'::jsonb end
      order by p.usage_count desc,p.canonical_name collate "C" asc) items
    from counts p group by p.booth_group_id
  ), candidates(id) as materialized (
    select booth_group_id from occupied
    union select booth_group_id from products
    union select booth_a_id from pairs
    union select booth_b_id from pairs
    union select event_booth_id from private.activity_booth_circles where (team_id,event_id)=(p_team,p_event)
    union select event_booth_id from private.booth_task_notes where (team_id,event_id)=(p_team,p_event)
    union select event_booth_id from private.demand_booth_details where (team_id,event_id)=(p_team,p_event)
    union select event_booth_id from private.demand_joined_booth_details where (team_id,event_id)=(p_team,p_event)
    -- Imported images may remain on an archived or relocated task's source.
    union select event_booth_id from public.booth_tasks where (team_id,event_id)=(p_team,p_event)
    union select id from public.event_booths where (team_id,event_id)=(p_team,p_event) and event_map_id=any(p_maps)
      and is_current_unit and (info_url is not null or info_url_cleared)
  ), physical as materialized (
    select b.* from (
      select id from candidates where p_point is null
      union all select p_point where p_point is not null
    ) keys
    cross join lateral (
      select id, event_map_id, info_url, info_url_cleared from public.event_booths
      where (team_id,event_id,id)=(p_team,p_event,keys.id) and is_current_unit and event_map_id=any(p_maps)
      offset 0
    ) b
  ), images as materialized (
    select i.event_booth_id,i.joined_booth_id,i.images from private.event_booth_catalog_images(p_team,p_event) i
    where not p_portal and p_point is null
    union all
    select i.* from private.demand_page_catalog_images(p_team,p_event,(
      select coalesce(jsonb_agg(to_jsonb(k)),'[]'::jsonb) from (
        select id mapped_booth_id,null::uuid joined_booth_id from physical
        union all select booth_a_id,id from pairs
      ) k
    )) i where p_portal or p_point is not null
  ), joined as materialized (
    select j.event_map_id,j.booth_a_id,j.booth_b_id,
      jsonb_build_object('id',j.id,
        'code',private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix),
        'boothIds',array[a.id,b.id],'boothCodes',array[a.normalized_booth_code,b.normalized_booth_code],
        'hasTasks',o.booth_group_id is not null,'boothName',c.booth_name,'boothInfoUrl',link.url,
        'existingProducts',coalesce(p.items,'[]'::jsonb))
      || case when p_portal then jsonb_build_object('hasCatalogImages',coalesce(jsonb_array_length(i.images),0)>0)
         else jsonb_build_object('boothURL',link.url,'catalogImages',coalesce(i.images,'[]'::jsonb))
           || case when j.version is not null then jsonb_build_object('note',private.joined_booth_note(j::private.task_joined_booths)) else '{}'::jsonb end
         end as data
    from pairs j
    cross join lateral (
      select id,normalized_booth_code,unit_suffix from public.event_booths
      where (team_id,event_id,id)=(p_team,p_event,j.booth_a_id) offset 0
    ) a
    cross join lateral (
      select id,normalized_booth_code,unit_suffix from public.event_booths
      where (team_id,event_id,id)=(p_team,p_event,j.booth_b_id) offset 0
    ) b
    left join private.demand_joined_booth_details d on (d.team_id,d.event_id,d.joined_booth_id)=(p_team,p_event,j.id)
    left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id,c.joined_booth_id)
      =(p_team,p_event,j.booth_a_id,j.id)
    left join products p on p.booth_group_id=j.id
    left join occupied o on o.booth_group_id=j.id
    left join images i on (i.event_booth_id,i.joined_booth_id)=(j.booth_a_id,j.id)
    cross join lateral (values (private.effective_booth_info_url(j.info_url,j.info_url_cleared,d.booth_url))) link(url)
  ), halves as (
    select event_map_id,booth_a_id id,data from joined union all select event_map_id,booth_b_id,data from joined
  )
  select b.event_map_id,b.id,
    jsonb_build_object('id',b.id,'hasIndependentTasks',o.booth_group_id is not null,
      'boothName',c.booth_name,'boothInfoUrl',link.url,'existingProducts',coalesce(p.items,'[]'::jsonb))
    || case when p_portal then jsonb_build_object('hasCatalogImages',coalesce(jsonb_array_length(i.images),0)>0)
       else jsonb_build_object('boothURL',link.url,'catalogImages',coalesce(i.images,'[]'::jsonb))
         || case when n.version is not null then jsonb_build_object('note',private.task_entry_booth_note(n)) else '{}'::jsonb end
       end
    || case when j.data is not null then jsonb_build_object('joinedBooth',j.data) else '{}'::jsonb end
  from physical b
  left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(p_team,p_event,b.id)
  left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,b.id)
  left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=(p_team,p_event,b.id)
    and c.joined_booth_id is null
  left join products p on p.booth_group_id=b.id
  left join occupied o on o.booth_group_id=b.id
  left join images i on i.event_booth_id=b.id and i.joined_booth_id is null
  left join halves j on (j.event_map_id,j.id)=(b.event_map_id,b.id)
  cross join lateral (values (private.effective_booth_info_url(b.info_url,b.info_url_cleared,d.booth_url))) link(url);
$function$;

CREATE OR REPLACE FUNCTION private.event_booth_existing_products(p_team_id uuid, p_event_id uuid, p_include_prices boolean DEFAULT true, p_include_max_fallback boolean DEFAULT true)
 RETURNS TABLE(booth_group_id uuid, items jsonb)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with tasks as materialized (
    select l.booth_group_id, l.task_id, private.normalize_product_name(d.item_name) norm_name,
      private.trim_product_name(d.item_name) trimmed_name, case when d.has_reference_price then d.reference_unit_price_minor
        when p_include_max_fallback and r.customer_demand_id is null then d.max_unit_price_minor end price
    from private.field_task_locations l
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(l.team_id,l.event_id,l.source_request_id)
    join public.source_requests r on r.id=d.id
    where (l.team_id,l.event_id)=(p_team_id,p_event_id) and l.archived_at is null and btrim(d.item_name) <> ''
  ), names as (
    select distinct on (booth_group_id, norm_name) booth_group_id, norm_name, trimmed_name canonical_name
    from tasks group by booth_group_id, norm_name, trimmed_name
    order by booth_group_id, norm_name, count(*) desc, min(task_id::text) collate "C" asc, trimmed_name collate "C" asc
  ), products as (
    select t.booth_group_id, n.canonical_name, count(*) usage_count,
      case when p_include_prices and count(distinct t.price) filter (where t.price is not null)=1 then min(t.price) end consensus_price,
      p_include_prices and count(distinct t.price) filter (where t.price is not null)>1 price_conflict
    from tasks t join names n using (booth_group_id, norm_name)
    group by t.booth_group_id, t.norm_name, n.canonical_name
  )
  select p.booth_group_id, jsonb_agg(jsonb_build_object('name',p.canonical_name,'referenceUnitPriceMinor',p.consensus_price)
    || case when p.price_conflict then '{"priceConflict":true}'::jsonb else '{}'::jsonb end
    order by p.usage_count desc, p.canonical_name collate "C" asc)
  from products p group by p.booth_group_id;
$function$;

CREATE OR REPLACE FUNCTION private.write_field_chat_room_message_with_marks(p_team_id uuid, p_event_id uuid, p_room_id uuid, p_operation_id uuid, p_expected_user uuid, p_kind text, p_body text, p_task_id uuid, p_images text[], p_mention_users uuid[], p_mention_all boolean, p_mention_venue_id uuid, p_mention_hall_ids uuid[], p_booth_reference boolean, p_mark_targets jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_actor uuid:=private.member_actor();
  v_body text:=btrim(coalesce(p_body,''));
  v_images text[]:=coalesce(p_images,array[]::text[]);
  v_users uuid[]:=coalesce(p_mention_users,array[]::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false) or p_kind='rescue';
  v_halls uuid[]:=coalesce(p_mention_hall_ids,array[]::uuid[]);
  v_mark_targets jsonb;
  v_target record;
  v_is_mark boolean;
  v_payload jsonb;
  v_hash text;
  v_path text;
  v_name text;
  v_label text;
  v_venue_name text;
  v_hall_labels text[];
  v_labels text[];
  v_room private.field_chat_rooms%rowtype;
  v_existing public.field_chat_messages%rowtype;
begin
  if p_expected_user is distinct from v_actor then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  if jsonb_typeof(p_mark_targets) is distinct from 'array' or jsonb_array_length(p_mark_targets)>40 then
    raise exception 'Choose up to 40 locations to mark.' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_array_elements(p_mark_targets) target(value)
    where jsonb_typeof(target.value) is distinct from 'object' or (target.value->>'mapId') is null) then
    raise exception 'Each mark requires a map.' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('mapId',target.map_id,'boothId',target.booth_id)
    order by target.position),'[]'::jsonb) into v_mark_targets
  from (
    select (value->>'mapId')::uuid map_id,(value->>'boothId')::uuid booth_id,min(position) as position
    from jsonb_array_elements(p_mark_targets) with ordinality selected(value,position)
    group by 1,2
  ) target;
  v_is_mark:=jsonb_array_length(v_mark_targets)>0;
  if p_operation_id is null or p_team_id is null or p_event_id is null
    or p_kind is null or p_kind not in ('message','rescue') or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40 or cardinality(v_halls)>40
    or (v_body='' and p_task_id is null and cardinality(v_images)=0 and not v_is_mark)
    or p_booth_reference is null or (p_booth_reference and p_task_id is null)
    or (cardinality(v_halls)>0 and p_mention_venue_id is not null)
    or (p_kind='rescue' and v_body='') then
    raise exception 'Provide a valid message, attachment or task.' using errcode='22023';
  end if;
  if cardinality(v_halls)<>(select count(distinct h.id) from unnest(v_halls) h(id)) then
    raise exception 'Duplicate or missing mentioned hall.' using errcode='22023';
  end if;
  select coalesce(array_agg(h.id order by h.id),array[]::uuid[]) into v_halls from unnest(v_halls) h(id);
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor] || v_users);
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;
  select * into strict v_room from private.field_chat_rooms where (team_id,event_id,id)=(p_team_id,p_event_id,p_room_id);
  v_payload:=jsonb_build_array(p_kind,v_body,p_task_id,v_images,v_users,v_all,p_mention_venue_id);
  if cardinality(v_halls)>0 then v_payload:=v_payload||jsonb_build_array(v_halls); end if;
  if p_booth_reference then v_payload:=v_payload||jsonb_build_array('booth'::text); end if;
  if v_is_mark then v_payload:=v_payload||jsonb_build_array('location-mark'::text,v_mark_targets); end if;
  v_hash:=encode(sha256(convert_to(v_payload::text,'UTF8')),'hex');
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.room_id<>p_room_id or v_existing.author_kind<>'member'
      or v_existing.author_id is distinct from v_actor or v_existing.payload_hash<>v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.field_chat_message_json(v_existing,v_actor);
  end if;
  if p_task_id is not null then
    select case when p_booth_reference then concat_ws(' · ',l.booth_code,circle.booth_name)
      else concat_ws(' · ',l.booth_code,nullif(btrim(r.item_name),'')) end into v_label
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    left join private.activity_booth_circles circle on p_booth_reference
      and (circle.team_id,circle.event_id,circle.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,p_task_id) and l.archived_at is null
      and (v_room.kind='main' or l.event_day is not distinct from v_room.event_day)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day);
    if not found then raise exception 'The task does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if p_mention_venue_id is not null then
    select v.name into v_venue_name from public.venues v
    where (v.team_id,v.id)=(p_team_id,p_mention_venue_id)
      and exists(select 1 from public.halls h join public.event_maps m
        on m.team_id=h.team_id and m.hall_id=h.id
        where h.team_id=p_team_id and h.venue_id=v.id and m.event_id=p_event_id
          and (v_room.kind='main' or m.event_day is not distinct from v_room.event_day));
    if not found then raise exception 'The venue does not belong to this activity.' using errcode='22023'; end if;
  end if;
  if cardinality(v_halls)>0 then
    select array_agg(case when h.name_count>1 then h.hall_name||'（'||h.venue_name||'）' else h.hall_name end
      order by h.venue_name,h.hall_name,h.hall_id) into v_hall_labels
    from (select distinct_halls.*,count(*) over (partition by distinct_halls.hall_name) as name_count
      from (select distinct r.hall_id,r.hall_name,r.venue_name
        from private.field_chat_room_hall_days(p_team_id,p_event_id,p_room_id,v_actor) r) distinct_halls) h
    where h.hall_id=any(v_halls);
    if coalesce(cardinality(v_hall_labels),0)<>cardinality(v_halls) then
      raise exception 'A mentioned hall is unavailable.' using errcode='22023';
    end if;
  end if;
  if cardinality(v_images)<>(select count(distinct u.path) from unnest(v_images) u(path)) then
    raise exception 'Duplicate or missing attachment.' using errcode='22023';
  end if;
  foreach v_path in array v_images loop
    if not private.field_chat_image_path(v_path)
      or split_part(v_path,'/',1)<>p_team_id::text
      or split_part(v_path,'/',2)<>p_event_id::text
      or split_part(v_path,'/',3)<>v_actor::text
      or not (case when split_part(v_path,'/',6)<>'' then
        split_part(v_path,'/',4)=p_room_id::text and split_part(v_path,'/',5)=p_operation_id::text
        else v_room.kind='main' and split_part(v_path,'/',4)=p_operation_id::text end)
      or not exists(select 1 from private.media_storage_objects o where o.bucket_id='stallrun-field-chat' and o.name=v_path and o.owner_id=v_actor::text) then
      raise exception 'The image upload is unavailable.' using errcode='22023';
    end if;
  end loop;
  if exists(select 1 from unnest(v_users) u(id)
    where not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,u.id)) then
    raise exception 'A mentioned member is unavailable.' using errcode='22023';
  end if;
  select display_name into strict v_name from public.team_members where (team_id,user_id)=(p_team_id,v_actor);
  select coalesce(array_agg(tm.display_name order by tm.user_id),array[]::text[]) into v_labels
    from public.team_members tm where tm.team_id=p_team_id and tm.user_id=any(v_users);
  if v_all then v_labels:=array_prepend('全体成员',v_labels); end if;
  if v_venue_name is not null then v_labels:=array_append(v_labels,v_venue_name); end if;
  if v_hall_labels is not null then v_labels:=v_labels||v_hall_labels; end if;
  insert into public.field_chat_messages (
    team_id,event_id,room_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash,booth_reference,location_mark
  ) values (p_team_id,p_event_id,p_room_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash,p_booth_reference,v_is_mark)
  returning * into v_existing;
  if cardinality(v_halls)>0 then
    insert into private.field_chat_hall_mentions(team_id,event_id,message_id,hall_id,event_day)
      select distinct p_team_id,p_event_id,p_operation_id,h.hall_id,h.event_day
      from private.field_chat_room_hall_days(p_team_id,p_event_id,p_room_id,v_actor) h
      where h.hall_id=any(v_halls);
  end if;
  insert into private.field_chat_mentions(team_id,event_id,message_id,user_id)
    select p_team_id,p_event_id,p_operation_id,m.user_id
    from public.team_members m
    where m.team_id=p_team_id and m.status='active' and m.user_id<>v_actor
      and private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,m.user_id)
      and (v_all or m.user_id=any(v_users)
        or private.field_chat_venue_marked(p_team_id,p_event_id,p_room_id,p_mention_venue_id,m.user_id)
        or private.field_chat_hall_marked(p_team_id,p_event_id,p_operation_id,m.user_id));
  if v_is_mark then
    for v_target in
      select input.map_id,coalesce(b.booth_id,input.booth_id) booth_id
      from (
        select (value->>'mapId')::uuid map_id,(value->>'boothId')::uuid booth_id,position
        from jsonb_array_elements(v_mark_targets) with ordinality selected(value,position)
      ) input
      left join lateral private.field_location_booth(p_team_id,p_event_id,input.map_id,input.booth_id) b on input.booth_id is not null
      group by input.map_id,coalesce(b.booth_id,input.booth_id)
      order by min(input.position)
    loop
      perform private.write_field_location_mark(p_team_id,p_event_id,v_actor,gen_random_uuid(),
        v_target.map_id,v_target.booth_id,p_operation_id);
    end loop;
  end if;
  return private.field_chat_message_json(v_existing,v_actor);
end;
$function$;

notify pgrst, 'reload schema';
commit;
