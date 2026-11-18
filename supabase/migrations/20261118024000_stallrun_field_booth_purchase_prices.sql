-- Separate observed product prices from the total paid and its allocation to requests.
begin;
alter table private.field_booth_purchase_receipts add column amount_source text
  check(amount_source in ('manual','products'));
alter table private.field_booth_purchase_receipts add column has_booth_expense boolean not null default false;
create index field_booth_independent_expenses on private.field_booth_purchase_receipts(team_id,event_id,event_day) where has_booth_expense;

create function private.field_booth_priced_products(items jsonb,source text,total bigint) returns jsonb
language plpgsql immutable security invoker set search_path='' as $$
declare
  p jsonb; qty bigint; price bigint; subtotal numeric; part numeric; all_known boolean:=true;
  estimate numeric:=0; bought numeric:=0; weight numeric:=0; denominator numeric; previous numeric:=0;
  apportioned numeric; result jsonb:='[]';
begin
  if source is null or source not in ('products','manual') then raise exception 'Invalid total source.' using errcode='22023'; end if;
  for p in select value from jsonb_array_elements(items) loop
    qty:=private.field_integer(p->'quantity',0,9007199254740991);
    if not(p?'actualUnitPriceMinor') then raise exception 'Missing observed product price.' using errcode='22023'; end if;
    price:=case when p->'actualUnitPriceMinor'<>'null'::jsonb then private.field_integer(p->'actualUnitPriceMinor',0,9007199254740991) end;
    bought:=bought+qty;
    estimate:=estimate+coalesce(qty::numeric*price,0);
    all_known:=all_known and (qty=0 or price is not null);
  end loop;
  if source='products' and total is distinct from (case when all_known then estimate end) then
    raise exception 'Automatic total must match item prices.' using errcode='22023';
  end if;
  denominator:=case when all_known and estimate>0 then estimate else bought end;
  for p in select value from jsonb_array_elements(items) loop
    qty:=(p->>'quantity')::bigint; price:=(p->>'actualUnitPriceMinor')::bigint;
    subtotal:=case when qty=0 then 0 else qty::numeric*price end;
    weight:=weight+case when all_known and estimate>0 then subtotal else qty end;
    if qty=0 then part:=0;
    elsif source='products' then part:=subtotal;
    elsif total is null then part:=null;
    else
      apportioned:=div(total::numeric*weight,denominator);
      part:=apportioned-previous; previous:=apportioned;
    end if;
    if p?'amountMinor' and p->'amountMinor' is distinct from coalesce(to_jsonb(part),'null'::jsonb) then
      raise exception 'Allocated amount differs from booth total.' using errcode='22023';
    end if;
    result:=result||jsonb_build_array(jsonb_build_object('key',p->>'key','quantity',qty,'amountMinor',part,
      'referenceUnitPriceMinor',(p->>'key')::jsonb->1,'actualUnitPriceMinor',price));
  end loop;
  return result;
end $$;
revoke all on function private.field_booth_priced_products(jsonb,text,bigint) from public,anon,authenticated;

create or replace function private.record_field_booth_purchase(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_anchor_task_id uuid,p_record jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); anchor private.field_task_locations%rowtype; receipt private.field_booth_purchase_receipts%rowtype;
  task public.booth_tasks%rowtype; demand record; line jsonb; product jsonb; expected_ids uuid[]; submitted_ids uuid[];
  new_paths text[]; saved_paths text[]; bought bigint; requested bigint; customers integer; amount bigint;
  priced_products jsonb:=p_record->'products'; source text:=p_record->>'amountSource';
  qty_sum bigint:=0; requested_sum bigint:=0; amount_sum numeric:=0; all_known boolean:=true;
  mode text:=p_record->>'outcome'; total bigint; note text;
  kind constant text:='field_booth_purchase'; digest text:=encode(sha256(convert_to(jsonb_build_array(p_anchor_task_id,p_record)::text,'UTF8')),'hex'); replay jsonb;
begin
  if actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode='42501'; end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  select * into anchor from private.field_task_locations where (team_id,event_id,task_id)=(p_team_id,p_event_id,p_anchor_task_id);
  if anchor.task_id is null or private.can_operate_event_day(p_team_id,p_event_id,actor,anchor.event_day) is not true then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  replay:=private.booth_operation_replay(p_team_id,p_event_id,p_operation_id,actor,kind,digest);
  if replay is not null then return replay; end if;
  if anchor.archived_at is not null then raise exception 'Task archived.' using errcode='40001'; end if;
  if exists(select 1 from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived'))
    or exists(select 1 from public.settlement_versions where (team_id,event_id)=(p_team_id,p_event_id) and status='finalized')
    or private.field_settlement_day_frozen(p_team_id,p_event_id,anchor.event_day) then
    raise exception 'Event or settlement closed.' using errcode='23514';
  end if;
  if mode is null or mode not in ('purchased','partial','unavailable') or not (p_record?'amountMinor')
    or jsonb_typeof(p_record->'products') is distinct from 'array' or jsonb_typeof(p_record->'lines') is distinct from 'array'
    or jsonb_typeof(p_record->'imagePaths') is distinct from 'array' or jsonb_typeof(p_record->'note') is distinct from 'string' then
    raise exception 'Invalid booth receipt.' using errcode='22023';
  end if;
  note:=p_record->>'note';
  if length(note)>2000 then raise exception 'Note too long.' using errcode='22023'; end if;
  if p_record->'amountMinor'<>'null'::jsonb then total:=private.field_integer(p_record->'amountMinor',0,9007199254740991); end if;
  if p_record?'amountSource' then
    priced_products:=private.field_booth_priced_products(priced_products,source,total);
  elsif exists(select 1 from jsonb_array_elements(priced_products) x where x ?| array['actualUnitPriceMinor','referenceUnitPriceMinor']) then
    raise exception 'Product prices require a total source.' using errcode='22023';
  end if;
  with group_rows as (
    select l.task_id,t.execution_status from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,anchor.booth_group_id)
      and l.event_day is not distinct from anchor.event_day and l.archived_at is null
  ) select coalesce(array_agg(task_id order by task_id) filter(where execution_status<>'done'),array_agg(task_id order by task_id))
    into expected_ids from group_rows;
  select array_agg((x->>'taskId')::uuid order by (x->>'taskId')::uuid) into submitted_ids from jsonb_array_elements(p_record->'lines') x;
  if expected_ids is null or submitted_ids is distinct from expected_ids or not (p_anchor_task_id=any(expected_ids)) then
    raise exception 'Booth requests changed.' using errcode='40001';
  end if;

  select coalesce(array_agg(path order by ordinal),'{}'::text[]) into new_paths
    from jsonb_array_elements_text(p_record->'imagePaths') with ordinality as paths(path,ordinal);
  if exists(select 1 from unnest(new_paths) path where path is null or
    split_part(path,'/',1)<>p_team_id::text or split_part(path,'/',2)<>p_event_id::text or split_part(path,'/',3)<>p_anchor_task_id::text
    or private.field_photo_allowed(path,true) is not true or not exists(select 1 from storage.objects o
      where o.bucket_id='stallrun-booth-notes' and o.name=path and o.owner_id=actor::text)) then
    raise exception 'Invalid note image.' using errcode='22023';
  end if;
  -- Preserve attachments when replacing an observation. An offline retry uploads
  -- the same path, and deduplication retains chronological gallery order.
  select coalesce(array_agg(path order by first_seen,ord,path),'{}'::text[]) into saved_paths from (
    select distinct on(path) path,first_seen,ord from (
      select path,r.created_at first_seen,ord from private.field_booth_purchase_members m
      join private.field_booth_purchase_receipts r on r.id=m.receipt_id,
        unnest(r.image_paths) with ordinality images(path,ord) where m.task_id=any(expected_ids) and m.active
      union all select path,clock_timestamp(),ord from unnest(new_paths) with ordinality images(path,ord)
    ) images order by path,first_seen,ord
  ) dedup;
  -- This operation now owns every member of a former unresolved product it
  -- touches. Never leave only some candidates associated with the old total.
  if exists(select 1 from private.field_booth_purchase_members touched
    join private.field_booth_purchase_members other using(receipt_id,product_key)
    where touched.active and other.active and touched.quantity is null and touched.task_id=any(expected_ids) and not(other.task_id=any(expected_ids))) then
    raise exception 'Reconcile the previous booth receipt first.' using errcode='23514';
  end if;
  update private.field_booth_purchase_members set active=false where active and task_id=any(expected_ids);
  insert into private.field_booth_purchase_receipts(team_id,event_id,event_day,booth_group_id,hall_id,booth_code,actor_id,outcome,amount_minor,note,products,image_paths,amount_source)
    values(p_team_id,p_event_id,anchor.event_day,anchor.booth_group_id,anchor.hall_id,anchor.booth_code,actor,mode,total,note,priced_products,saved_paths,source) returning * into receipt;

  for line in select value from jsonb_array_elements(p_record->'lines') loop
    task:=private.field_task_for_write(p_team_id,p_event_id,line,null);
    select d.*,c.display_name,raw.unit_label,raw.customer_demand_id into strict demand from private.task_booth_effective_requests d
      join public.source_requests raw on raw.id=d.id left join private.demand_customers c on c.id=d.customer_id
      where (d.team_id,d.event_id,d.id)=(task.team_id,task.event_id,task.source_request_id);
    if (line->>'key')::jsonb is distinct from jsonb_build_array(demand.item_name,
        case when demand.has_reference_price then demand.reference_unit_price_minor when demand.customer_demand_id is null then demand.max_unit_price_minor end,coalesce(demand.unit_label,'件')) then
      raise exception 'Item changed.' using errcode='40001';
    end if;
    insert into private.field_booth_purchase_members(receipt_id,task_id,product_key,customer_id,customer_name,requested)
      values(receipt.id,task.id,line->>'key',demand.customer_id,coalesce(nullif(demand.display_name,''),'未填写客户'),demand.quantity_requested);
  end loop;
  if jsonb_array_length(p_record->'products')<>(select count(distinct product_key) from private.field_booth_purchase_members where receipt_id=receipt.id)
    or (select count(distinct (x->>'key')::jsonb) from jsonb_array_elements(p_record->'products') x)<>jsonb_array_length(p_record->'products') then
    raise exception 'Product list mismatch.' using errcode='22023';
  end if;
  for product in select value from jsonb_array_elements(receipt.products) loop
    select sum(m.requested),count(distinct coalesce(m.customer_id,m.task_id)) into requested,customers
      from private.field_booth_purchase_members m where m.receipt_id=receipt.id and m.product_key=product->>'key';
    if requested is null or not(product?'amountMinor') then raise exception 'Unknown product.' using errcode='22023'; end if;
    bought:=private.field_integer(product->'quantity',0,requested);
    amount:=case when product->'amountMinor'<>'null'::jsonb then private.field_integer(product->'amountMinor',0,9007199254740991) end;
    if bought=0 and amount is distinct from 0 then raise exception 'Unpurchased item has a charge.' using errcode='22023'; end if;
    qty_sum:=qty_sum+bought; requested_sum:=requested_sum+requested;
    all_known:=all_known and amount is not null; amount_sum:=amount_sum+coalesce(amount,0);
    if bought>0 and bought<requested and customers>1 then
      update public.booth_tasks set execution_status='done',result_status='not_recorded',provisional_result=null,
        exception_flags='{}',version=version+1,updated_at=now() where id in(select task_id from private.field_booth_purchase_members
        where receipt_id=receipt.id and product_key=product->>'key');
    else
      with counts as (
        select m.task_id,least(m.requested,greatest(0,bought-coalesce(sum(m.requested) over(order by m.task_id rows between unbounded preceding and 1 preceding),0))) quantity
          from private.field_booth_purchase_members m where m.receipt_id=receipt.id and m.product_key=product->>'key'
      ) update private.field_booth_purchase_members m set quantity=c.quantity from counts c where m.receipt_id=receipt.id and m.task_id=c.task_id;
      perform private.materialize_booth_product(receipt,product);
    end if;
  end loop;
  if (mode='purchased' and qty_sum<>requested_sum) or (mode='unavailable' and qty_sum<>0)
    or (mode='partial' and qty_sum not between 1 and requested_sum-1)
    or (not(coalesce(source='manual',false) and qty_sum=0) and total is distinct from (case when all_known then amount_sum end)) then
    raise exception 'Outcome or receipt total conflicts with product counts.' using errcode='22023';
  end if;
  if source='manual' and qty_sum=0 and total is distinct from 0 then
    update private.field_booth_purchase_receipts set has_booth_expense=true where id=receipt.id;
  end if;
  return private.finish_booth_purchase_operation(receipt,p_operation_id,actor,kind,digest,expected_ids);
end $$;

create or replace function private.field_booth_purchase_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  expense_known numeric; expense_count int; expense_unknown int; expense_rows jsonb;
  base jsonb:=private.field_shared_snapshot(p_team_id,p_event_id); tasks jsonb; pending_count int; pending_price int;
  pending_known numeric; updated_known numeric; remaining int; unknowns int;
begin
  select coalesce(jsonb_agg(case when r.id is null then task else task||jsonb_build_object('boothPurchase',jsonb_build_object(
    'id',r.id,'outcome',r.outcome,'note',r.note,'amountMinor',r.amount_minor,'amountSource',r.amount_source,'products',r.products,'pendingAllocation',pending.n>0,'memberPendingAllocation',m.quantity is null,'unallocatedAmountMinor',pending.known,'unpricedProductCount',pending.unknown)||case when r.has_booth_expense then jsonb_build_object('boothExpenseMinor',r.amount_minor) else '{}'::jsonb end) end order by ord),'[]'::jsonb),
    count(*) filter(where r.id is not null and m.quantity is null) into tasks,pending_count
    from jsonb_array_elements(base->'tasks') with ordinality entries(task,ord)
    left join private.field_booth_purchase_members m on m.task_id=(task->>'taskId')::uuid and m.active
    left join private.field_booth_purchase_receipts r on r.id=m.receipt_id and private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),r.event_day)
      and (m.quantity is null or m.purchase_id=(task#>>'{purchase,id}')::uuid)
    left join lateral (select count(*) n,coalesce(sum((p->>'amountMinor')::numeric),0) known,count(*) filter(where p->>'amountMinor' is null) unknown
      from jsonb_array_elements(r.products) p where exists(select 1 from private.field_booth_purchase_members x
        where x.receipt_id=r.id and x.active and x.quantity is null and x.product_key=p->>'key')) pending on true;
  select coalesce(sum((p->>'amountMinor')::numeric),0),count(*) filter(where p->>'amountMinor' is null) into pending_known,pending_price
    from private.field_booth_purchase_receipts r,jsonb_array_elements(r.products) p
    where (r.team_id,r.event_id)=(p_team_id,p_event_id) and private.can_operate_event_day(r.team_id,r.event_id,private.member_actor(),r.event_day)
      and exists(select 1 from private.field_booth_purchase_members m where m.receipt_id=r.id and m.active and m.quantity is null and m.product_key=p->>'key');
  select coalesce(sum(r.amount_minor),0),count(*),count(*) filter(where r.amount_minor is null),
    coalesce(jsonb_agg(jsonb_build_object('receiptId',r.id,'eventDay',r.event_day,'amountMinor',r.amount_minor) order by r.id),'[]'::jsonb)
    into expense_known,expense_count,expense_unknown,expense_rows
    from private.field_booth_purchase_receipts r where r.has_booth_expense and (r.team_id,r.event_id)=(p_team_id,p_event_id)
      and private.can_operate_event_day(r.team_id,r.event_id,private.member_actor(),r.event_day)
      and exists(select 1 from private.field_booth_purchase_members m where m.receipt_id=r.id and m.active);
  updated_known:=(base->>'knownTotalMinor')::numeric+pending_known+expense_known;
  remaining:=(base->>'remainingCount')::int-pending_count;
  unknowns:=(base->>'pendingPriceCount')::int+pending_price+expense_unknown;
  return base||jsonb_build_object('tasks',tasks,'boothExpenses',expense_rows,'knownTotalMinor',case when updated_known<=9007199254740991 then updated_known end,
    'remainingCount',remaining,'pendingPriceCount',unknowns,'totalMinor',case when pending_count=0 and expense_count=0 then base->'totalMinor'
      when remaining=0 and unknowns=0 and updated_known<=9007199254740991 then to_jsonb(updated_known) end);
end $$;

create or replace function private.list_field_booth_purchase_allocations(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_event_day date,p_all_days boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); result jsonb;
begin
  if actor is distinct from p_expected_user_id or not(
    private.has_full_event_access(p_team_id,p_event_id,actor) or private.has_day_event_access(p_team_id,p_event_id,actor))
    or (not p_all_days and private.can_operate_event_day(p_team_id,p_event_id,actor,p_event_day) is not true) then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'revision',r.revision::text,'eventDay',r.event_day,'boothCode',r.booth_code,
      'note',r.note,'amountSource',r.amount_source,'amountMinor',r.amount_minor,'products',pending.products) order by r.event_day,r.created_at,r.id),'[]'::jsonb) into result
    from private.field_booth_purchase_receipts r cross join lateral (
      select jsonb_agg(jsonb_build_object('key',p->>'key','quantity',p->'quantity','amountMinor',p->'amountMinor',
        'name',(p->>'key')::jsonb->>0,'unitLabel',(p->>'key')::jsonb->>2,'requests',unassigned.requests)||case when p?'actualUnitPriceMinor' then jsonb_build_object(
        'actualUnitPriceMinor',p->'actualUnitPriceMinor','referenceUnitPriceMinor',p->'referenceUnitPriceMinor') else '{}'::jsonb end order by ord) products
      from jsonb_array_elements(r.products) with ordinality product(p,ord)
      cross join lateral (select jsonb_agg(jsonb_build_object('taskId',m.task_id,'customerName',m.customer_name,
        'requested',m.requested) order by m.customer_name,m.task_id) requests from private.field_booth_purchase_members m
        where m.receipt_id=r.id and m.active and m.quantity is null and m.product_key=p->>'key') unassigned
      where unassigned.requests is not null
    ) pending where (r.team_id,r.event_id)=(p_team_id,p_event_id) and (p_all_days or r.event_day is not distinct from p_event_day)
      and private.can_operate_event_day(p_team_id,p_event_id,actor,r.event_day) and pending.products is not null;
  return result;
end $$;

-- A receipt with no goods has no customer to charge. Its independent expense has
-- its own ledger identity, confirmation history and original amount.
create table private.field_booth_expense_reviews (
  receipt_id uuid not null references private.field_booth_purchase_receipts(id),
  revision bigint not null, action text not null check(action in ('propose','confirm')),
  amount_minor bigint check(amount_minor between 0 and 9007199254740991), note text not null check(length(note)<=2000),
  actor_id uuid not null references auth.users(id), created_at timestamptz not null default clock_timestamp(),
  primary key(receipt_id,revision)
);
alter table private.field_booth_expense_reviews enable row level security;
revoke all on private.field_booth_expense_reviews from public,anon,authenticated;
create trigger field_booth_expense_review_immutable before update or delete on private.field_booth_expense_reviews
  for each row execute function private.reject_mutation();

create function private.field_booth_expense_review(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); r private.field_booth_purchase_receipts%rowtype;
  last_review private.field_booth_expense_reviews%rowtype; action text:=p_command->>'type'; kind text:='field_reconciliation_'||action;
  digest text:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex'); response jsonb; rev bigint; amount bigint; note text;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  select * into r from private.field_booth_purchase_receipts where (team_id,event_id,id)=(p_team_id,p_event_id,(p_command->>'taskId')::uuid) and has_booth_expense;
  if not found or private.can_operate_event_day(p_team_id,p_event_id,actor,r.event_day) is not true then raise exception 'Day unavailable.' using errcode='42501'; end if;
  response:=private.booth_operation_replay(p_team_id,p_event_id,p_operation_id,actor,kind,digest);
  if response is not null then return response; end if;
  if not exists(select 1 from private.field_booth_purchase_members m where m.receipt_id=r.id and m.active) then
    raise exception 'Receipt replaced.' using errcode='40001'; end if;
  if private.field_settlement_day_frozen(p_team_id,p_event_id,r.event_day) or exists(select 1 from public.events
    where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived')) then raise exception 'Ledger is closed.' using errcode='23514'; end if;
  if action is null or action not in ('confirm','propose') or (p_command->>'purchaseId')::uuid is distinct from r.id then
    raise exception 'Invalid booth expense command.' using errcode='22023'; end if;
  select * into last_review from private.field_booth_expense_reviews where receipt_id=r.id order by revision desc limit 1;
  if last_review.revision::text is distinct from p_command->>'reviewRevision' or (action='confirm' and last_review.action='confirm') then
    raise exception 'Ledger changed.' using errcode='40001'; end if;
  if action='propose' then
    if private.field_integer(p_command->'quantity',1,1)<>1 or p_command->'cancelled' is distinct from 'false'::jsonb or not(p_command?'unitPriceMinor') then
      raise exception 'A booth expense is one payment.' using errcode='22023'; end if;
    amount:=case when p_command->'unitPriceMinor'<>'null'::jsonb then private.field_integer(p_command->'unitPriceMinor',0,9007199254740991) end;
    note:=private.demand_text(p_command->'note',0,2000,'expense note');
  elsif last_review.action='propose' then amount:=last_review.amount_minor; note:=last_review.note;
  else amount:=r.amount_minor; note:=r.note; end if;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes) values(p_team_id,p_event_id,p_operation_id,kind,
    jsonb_build_array(jsonb_build_object('entity','booth_expense','entityId',r.id,'action','upsert','eventDay',r.event_day))) returning revision into rev;
  insert into private.field_booth_expense_reviews(receipt_id,revision,action,amount_minor,note,actor_id) values(r.id,rev,action,amount,note,actor);
  response:=jsonb_build_object('revision',rev::text,'taskId',r.id);
  insert into public.operation_receipts(team_id,event_id,actor_id,op_id,command_type,outcome,revision,response,payload_hash)
    values(p_team_id,p_event_id,actor,p_operation_id,kind,'accepted',rev,response,digest);
  return response;
end $$;

create function private.reconcile_field_line(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
begin
  if p_command->>'taskId'=p_command->>'purchaseId' then
    return private.field_booth_expense_review(p_team_id,p_event_id,p_operation_id,p_command);
  end if;
  return private.field_reconciliation_command(p_team_id,p_event_id,p_operation_id,p_command);
end $$;
create or replace function public.field_reconciliation_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.reconcile_field_line(p_team_id,p_event_id,p_operation_id,p_command);
$$;

alter function private.field_reconciliation_report(uuid,uuid,date) rename to field_reconciliation_request_report;
create function private.field_reconciliation_report(p_team_id uuid,p_event_id uuid,p_event_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); base jsonb:=private.field_reconciliation_request_report(p_team_id,p_event_id,p_event_day); merchandise jsonb; expenses jsonb;
begin
  select coalesce(jsonb_agg(case when r.id is null then line else line||jsonb_build_object('boothPricing',jsonb_build_object(
      'receiptId',r.id,'amountSource',r.amount_source,'productKey',m.product_key,'pendingRequestCount',case when m.quantity is null then
        (select count(*) from private.field_booth_purchase_members other where other.receipt_id=r.id and other.active and other.quantity is null and other.product_key=m.product_key) else 0 end,'receiptAmountMinor',r.amount_minor,'productQuantity',p->'quantity',
      'productAmountMinor',p->'amountMinor','pendingAllocation',m.quantity is null,
      'referenceUnitPriceMinor',(p->>'key')::jsonb->1)||case when r.amount_source is not null then
        jsonb_build_object('actualUnitPriceMinor',p->'actualUnitPriceMinor') else '{}'::jsonb end) end order by ord),'[]'::jsonb) into merchandise
    from jsonb_array_elements(base->'lines') with ordinality entries(line,ord)
    left join private.field_booth_purchase_members m on m.task_id=(line->>'taskId')::uuid and m.active
      and (m.quantity is null or m.purchase_id=(line->>'purchaseId')::uuid)
    left join private.field_booth_purchase_receipts r on r.id=m.receipt_id and private.can_operate_event_day(r.team_id,r.event_id,actor,r.event_day)
    left join lateral(select product from jsonb_array_elements(r.products) product where product->>'key'=m.product_key) item(p) on true;
  select coalesce(jsonb_agg(jsonb_build_object('requestId',r.id,'taskId',r.id,'boothExpenseId',r.id,'boothId',r.booth_group_id,'boothCode',r.booth_code,
    'eventDay',r.event_day,'dayNumber',case when r.event_day is not null then (select count(*) from public.event_days d
      where (d.team_id,d.event_id)=(r.team_id,r.event_id) and d.day<=r.event_day) end,
    'venueName',v.name,'hallName',h.name,'itemName','摊位费用','unitLabel','笔','quantityRequested',0,'referencePriceMinor',0,'plannedMinor','0',
    'actualMinor',a.amount::text,'correctionMinor',a.amount::text,'unitPriceMinor',a.amount,'quantity',1,'resultStatus','purchased',
    'customerName',null,'customerRef',null,'customerSource',null,'purchaseId',r.id,'buyerId',r.actor_id,'buyerName',buyer.display_name,'boughtAt',r.created_at,
    'recorderId',confirmed.actor_id,'recorderName',recorder.display_name,'reconciledAt',confirmed.created_at,'reviewRevision',head.revision::text,
    'originalReceiptAmountMinor',r.amount_minor,'note',coalesce(confirmed.note,r.note),'proposal',case when head.action='propose' then jsonb_build_object(
      'quantity',1,'unitPriceMinor',head.amount_minor,'amountMinor',head.amount_minor::text,'resultStatus','purchased','note',head.note,
      'actorName',proposer.display_name,'proposedAt',head.created_at) end) order by r.event_day,r.created_at,r.id),'[]'::jsonb) into expenses
    from private.field_booth_purchase_receipts r join public.halls h on (h.team_id,h.id)=(r.team_id,r.hall_id)
    join public.venues v on (v.team_id,v.id)=(r.team_id,h.venue_id) join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,r.actor_id)
    left join lateral(select x.* from private.field_booth_expense_reviews x where x.receipt_id=r.id order by revision desc limit 1) head on true
    left join lateral(select x.* from private.field_booth_expense_reviews x where x.receipt_id=r.id and x.action='confirm' order by revision desc limit 1) confirmed on true
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    cross join lateral(select case when confirmed.revision is not null then confirmed.amount_minor else r.amount_minor end amount) a
    where r.has_booth_expense and (r.team_id,r.event_id)=(p_team_id,p_event_id) and private.can_operate_event_day(r.team_id,r.event_id,actor,r.event_day)
      and (p_event_day is null or r.event_day=p_event_day) and exists(select 1 from private.field_booth_purchase_members m where m.receipt_id=r.id and m.active);
  return base||jsonb_build_object('lines',merchandise||expenses);
end $$;

create or replace function private.field_settlement_snapshot_lines(t uuid,e uuid,p_lines jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(l||case when l?'boothExpenseId' then jsonb_build_object(
    'originalActualMinor',l->>'originalReceiptAmountMinor','originalQuantity',1,'originalUnitPriceMinor',l->'originalReceiptAmountMinor','originalResultStatus','purchased'
  ) else jsonb_build_object('originalActualMinor',p.amount_minor::text,'originalQuantity',p.quantity,
    'originalUnitPriceMinor',p.unit_price_minor,'originalResultStatus',p.result_status) end order by ordinal),'[]'::jsonb)
  from jsonb_array_elements(p_lines) with ordinality as entries(l,ordinal)
  left join public.purchase_records p on (p.team_id,p.event_id,p.id)=(t,e,(l->>'purchaseId')::uuid);
$$;

-- Formal correction subjects are either a demand task or an independent receipt
-- expense. Both carry a same-team, same-event foreign key. Fees never transfer
-- as customer merchandise.
create unique index field_booth_receipt_scoped_id on private.field_booth_purchase_receipts(team_id,event_id,id);
alter table private.field_settlement_proposals add column expense_receipt_id uuid,
  add column demand_task_id uuid generated always as (case when expense_receipt_id is null then task_id end) stored;
alter table private.field_settlement_proposals drop constraint field_settlement_proposals_team_id_event_id_task_id_fkey,
  add foreign key(team_id,event_id,demand_task_id) references public.booth_tasks(team_id,event_id,id),
  add foreign key(team_id,event_id,expense_receipt_id) references private.field_booth_purchase_receipts(team_id,event_id,id),
  add check(expense_receipt_id is null or (expense_receipt_id=task_id and kind='correction'));
create function private.field_settlement_expense_subject() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.previous_line?'boothExpenseId' then
    new.expense_receipt_id:=(new.previous_line->>'boothExpenseId')::uuid;
    if new.kind<>'correction' or new.next_line->>'quantity' is distinct from '1'
      or new.next_line->>'boothCode' is distinct from new.previous_line->>'boothCode' then
      raise exception 'Only the booth expense amount may be corrected.' using errcode='22023';
    end if;
  end if;
  return new;
end $$;
create trigger field_settlement_expense_subject before insert on private.field_settlement_proposals
  for each row execute function private.field_settlement_expense_subject();
revoke all on function private.field_settlement_expense_subject(),private.field_booth_expense_review(uuid,uuid,uuid,jsonb),
  private.reconcile_field_line(uuid,uuid,uuid,jsonb),private.field_reconciliation_request_report(uuid,uuid,date),
  private.field_reconciliation_report(uuid,uuid,date) from public,anon,authenticated;
grant execute on function private.reconcile_field_line(uuid,uuid,uuid,jsonb),private.field_reconciliation_report(uuid,uuid,date) to authenticated;
notify pgrst,'reload schema';
commit;
