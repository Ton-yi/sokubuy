-- A field receipt records what was bought. Ambiguous shortages remain at product
-- level until reconciliation explicitly chooses quantities for each request.
begin;

create table private.field_booth_purchase_receipts (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null, event_id uuid not null, event_day date, booth_group_id uuid not null, hall_id uuid not null,
  booth_code text not null, actor_id uuid not null, created_at timestamptz not null default now(),
  outcome text not null check (outcome in ('partial','unavailable','purchased')),
  amount_minor bigint check(amount_minor between 0 and 9007199254740991),
  note text not null check(length(note)<=2000), products jsonb not null,
  image_paths text[] not null, revision bigint not null default 0,
  foreign key(team_id,event_id) references public.events(team_id,id),
  foreign key(team_id,actor_id) references public.team_members(team_id,user_id)
);
create index field_booth_receipts_day on private.field_booth_purchase_receipts(team_id,event_id,event_day);
create index field_booth_receipts_images on private.field_booth_purchase_receipts using gin(image_paths);
create table private.field_booth_purchase_members (
  receipt_id uuid not null references private.field_booth_purchase_receipts(id),
  task_id uuid not null references public.booth_tasks(id), product_key text not null,
  customer_id uuid, customer_name text not null, requested integer not null check(requested>0),
  quantity integer check(quantity between 0 and requested), purchase_id uuid references public.purchase_records(id),
  active boolean not null default true, primary key(receipt_id,task_id)
);
create unique index field_booth_member_current on private.field_booth_purchase_members(task_id) where active;
create index field_booth_member_pending on private.field_booth_purchase_members(receipt_id,product_key) where active and quantity is null;
alter table private.field_booth_purchase_members enable row level security;
alter table private.field_booth_purchase_receipts enable row level security;
revoke all on private.field_booth_purchase_receipts,private.field_booth_purchase_members from public,anon,authenticated;

-- set_event_days adopts every previously undated map together, including
-- reminders. Move receipt ownership in that same transaction before a day guest
-- can read, sign an image, or allocate the previously undated purchase.
alter function private.adopt_undated_event_maps(uuid,uuid,date) rename to adopt_undated_maps_and_deferrals;
create function private.adopt_undated_event_maps(p_team uuid,p_event uuid,p_day date) returns void
language plpgsql volatile security invoker set search_path='' as $$
begin
  perform private.adopt_undated_maps_and_deferrals(p_team,p_event,p_day);
  if p_day is null then return; end if;
  update private.field_booth_purchase_receipts r set event_day=p_day, revision=r.revision+1,
    booth_group_id=case when r.booth_group_id=md5(concat_ws('/',p_team,p_event,r.hall_id,r.booth_code))::uuid then
      md5(concat_ws('/',p_team,p_event,p_day,r.hall_id,r.booth_code))::uuid else r.booth_group_id end
  where (r.team_id,r.event_id)=(p_team,p_event) and r.event_day is null;
end $$;
revoke all on function private.adopt_undated_event_maps(uuid,uuid,date) from public,anon,authenticated,service_role;

-- Keep historical generated values. New observations also allow an exact total
-- when the amount cannot be expressed as an integer yen unit price.
alter table public.purchase_records alter column amount_minor drop expression;
alter table private.field_reconciliation_entries alter column amount_minor drop expression;
create function private.field_booth_purchase_amount() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from private.field_booth_purchase_members m where m.task_id=new.task_id and m.active and m.quantity is null) then
    raise exception 'Allocate the pending booth purchase first.' using errcode='23514';
  end if;
  if new.quantity=0 then new.amount_minor:=0;
  elsif new.unit_price_minor is not null then new.amount_minor:=new.quantity::bigint*new.unit_price_minor; end if;
  return new;
end $$;
create trigger field_booth_purchase_amount before insert on public.purchase_records
  for each row execute function private.field_booth_purchase_amount();

create function private.field_booth_reconciled_amount() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.quantity=0 then new.amount_minor:=0;
  elsif new.unit_price_minor is not null then new.amount_minor:=new.quantity::bigint*new.unit_price_minor;
  elsif new.action='propose' then new.amount_minor:=null;
  elsif new.previous_revision is not null then
    select previous.amount_minor into new.amount_minor from private.field_reconciliation_entries previous
    where (previous.team_id,previous.event_id,previous.revision)=(new.team_id,new.event_id,new.previous_revision)
      and previous.quantity=new.quantity and previous.unit_price_minor is null;
  else
    select p.amount_minor into new.amount_minor from public.purchase_records p
      where p.id=new.purchase_record_id and p.quantity=new.quantity and p.unit_price_minor is null;
  end if;
  return new;
end $$;
create trigger field_booth_reconciled_amount before insert on private.field_reconciliation_entries
  for each row execute function private.field_booth_reconciled_amount();

create function private.field_booth_pending_move_guard() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if (old.archived_at,old.event_booth_id,old.field_location_day,old.field_location_code,old.field_location_hall_id,old.field_joined_booth_id)
     is distinct from (new.archived_at,new.event_booth_id,new.field_location_day,new.field_location_code,new.field_location_hall_id,new.field_joined_booth_id)
    and exists(select 1 from private.field_booth_purchase_members m where m.task_id=old.id and m.active and m.quantity is null) then
    raise exception 'Allocate the pending booth purchase before moving a request.' using errcode='23514';
  end if;
  return new;
end $$;
create trigger field_booth_pending_move_guard before update on public.booth_tasks
  for each row execute function private.field_booth_pending_move_guard();

create or replace function private.field_latest_purchases(p_team_id uuid,p_event_id uuid)
returns setof public.purchase_records language sql stable security invoker set search_path='' as $$
  select p.* from public.purchase_records p
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(p.team_id,p.event_id,p.task_id) and t.archived_at is null
  where (p.team_id,p.event_id)=(p_team_id,p_event_id) and not exists(
    select 1 from public.purchase_records next
    where (next.team_id,next.event_id,next.supersedes_record_id)=(p.team_id,p.event_id,p.id)
  ) and not exists(select 1 from private.field_booth_purchase_members m where m.task_id=t.id and m.active and m.quantity is null);
$$;

create function private.booth_operation_replay(t uuid,e uuid,op uuid,actor uuid,kind text,digest text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare receipt public.operation_receipts%rowtype;
begin
  if op is null then raise exception 'An operation ID is required.' using errcode='22023'; end if;
  select * into receipt from public.operation_receipts where (team_id,event_id,op_id)=(t,e,op);
  if found and (receipt.actor_id,receipt.command_type,receipt.payload_hash) is distinct from (actor,kind,digest) then
    raise exception 'Operation ID already used.' using errcode='23505';
  end if;
  return receipt.response;
end $$;

create or replace function private.field_task_activity_kind(p_command_type text) returns text
language sql immutable security invoker set search_path='' as $$
  select case
    when p_command_type in ('field_add','task_entry_add','commit_demand_import') then 'created'
    when p_command_type in ('field_claim','field_handoff','field_task_assign') then 'assignment'
    when p_command_type in ('field_record','field_booth_purchase') then 'purchase'
    when p_command_type='field_mark' then 'mark'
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

create function private.finish_booth_purchase_operation(r private.field_booth_purchase_receipts,op uuid,actor uuid,kind text,digest text,task_ids uuid[])
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare rev bigint; changes jsonb; response jsonb; purchase_ids jsonb; member_id uuid;
begin
  select jsonb_agg(jsonb_build_object('entity','booth_task','entityId',m.task_id,'action','upsert','eventDay',r.event_day,
    'resultStatus',case when m.quantity is not null then t.result_status end) order by m.task_id),
    coalesce(jsonb_agg(m.purchase_id order by m.task_id) filter(where m.purchase_id is not null),'[]'::jsonb) into changes,purchase_ids
    from private.field_booth_purchase_members m join public.booth_tasks t on t.id=m.task_id where m.receipt_id=r.id and m.task_id=any(task_ids);
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes) values(r.team_id,r.event_id,op,kind,changes)
    returning revision into rev;
  update private.field_booth_purchase_receipts set revision=rev where id=r.id;
  response:=jsonb_build_object('revision',rev::text,'purchaseIds',purchase_ids);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(r.team_id,r.event_id,op,actor,kind,digest,'accepted',rev,response);
  foreach member_id in array task_ids loop
    perform private.enqueue_field_task_notifications(r.team_id,r.event_id,member_id,op,actor,
      private.field_task_assignees_for_notification(r.team_id,r.event_id,member_id),'progress',
      case when kind='field_booth_allocate' then '指派给你的摊位任务已完成商品分配。' else '指派给你的摊位任务已记录购买情况。' end);
  end loop;
  return response;
end $$;

-- The product's total is split by cumulative integer proportions, conserving the
-- last yen. Allocation is persisted only after either entitlement is certain or
-- an operator has explicitly assigned all quantities of the product.
create function private.materialize_booth_product(r private.field_booth_purchase_receipts,product jsonb) returns void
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
    update public.booth_tasks set execution_status='done',result_status=status,provisional_result=null,version=version+1,updated_at=now(),
      exception_flags=array_remove(array[case when status='partial' then 'partial_purchase' end,
        case when spent>m.max_unit_price_minor::numeric*m.quantity then 'price_exceeds_limit' end],null) where id=m.task_id;
  end loop;
end $$;

create function private.record_field_booth_purchase(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_anchor_task_id uuid,p_record jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); anchor private.field_task_locations%rowtype; receipt private.field_booth_purchase_receipts%rowtype;
  task public.booth_tasks%rowtype; demand record; line jsonb; product jsonb; expected_ids uuid[]; submitted_ids uuid[];
  new_paths text[]; saved_paths text[]; bought bigint; requested bigint; customers integer; amount bigint;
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
  insert into private.field_booth_purchase_receipts(team_id,event_id,event_day,booth_group_id,hall_id,booth_code,actor_id,outcome,amount_minor,note,products,image_paths)
    values(p_team_id,p_event_id,anchor.event_day,anchor.booth_group_id,anchor.hall_id,anchor.booth_code,actor,mode,total,note,p_record->'products',saved_paths) returning * into receipt;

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
    or total is distinct from (case when all_known then amount_sum end) then
    raise exception 'Outcome or receipt total conflicts with product counts.' using errcode='22023';
  end if;
  return private.finish_booth_purchase_operation(receipt,p_operation_id,actor,kind,digest,expected_ids);
end $$;

create function private.list_field_booth_purchase_allocations(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_event_day date,p_all_days boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); result jsonb;
begin
  if actor is distinct from p_expected_user_id or not(
    private.has_full_event_access(p_team_id,p_event_id,actor) or private.has_day_event_access(p_team_id,p_event_id,actor))
    or (not p_all_days and private.can_operate_event_day(p_team_id,p_event_id,actor,p_event_day) is not true) then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'revision',r.revision::text,'eventDay',r.event_day,'boothCode',r.booth_code,
      'note',r.note,'amountMinor',r.amount_minor,'products',pending.products) order by r.event_day,r.created_at,r.id),'[]'::jsonb) into result
    from private.field_booth_purchase_receipts r cross join lateral (
      select jsonb_agg(jsonb_build_object('key',p->>'key','quantity',p->'quantity','amountMinor',p->'amountMinor',
        'name',(p->>'key')::jsonb->>0,'unitLabel',(p->>'key')::jsonb->>2,'requests',unassigned.requests) order by ord) products
      from jsonb_array_elements(r.products) with ordinality product(p,ord)
      cross join lateral (select jsonb_agg(jsonb_build_object('taskId',m.task_id,'customerName',m.customer_name,
        'requested',m.requested) order by m.customer_name,m.task_id) requests from private.field_booth_purchase_members m
        where m.receipt_id=r.id and m.active and m.quantity is null and m.product_key=p->>'key') unassigned
      where unassigned.requests is not null
    ) pending where (r.team_id,r.event_id)=(p_team_id,p_event_id) and (p_all_days or r.event_day is not distinct from p_event_day)
      and private.can_operate_event_day(p_team_id,p_event_id,actor,r.event_day) and pending.products is not null;
  return result;
end $$;

create function private.allocate_field_booth_purchase(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_receipt_id uuid,p_expected_revision text,p_quantities jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); r private.field_booth_purchase_receipts%rowtype; expected_ids uuid[]; submitted_ids uuid[];
  m private.field_booth_purchase_members%rowtype; product jsonb; replay jsonb;
  kind constant text:='field_booth_allocate'; digest text:=encode(sha256(convert_to(jsonb_build_array(p_receipt_id,p_expected_revision,p_quantities)::text,'UTF8')),'hex');
begin
  if actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode='42501'; end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  select * into r from private.field_booth_purchase_receipts where (team_id,event_id,id)=(p_team_id,p_event_id,p_receipt_id);
  if not found or private.can_operate_event_day(p_team_id,p_event_id,actor,r.event_day) is not true then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  replay:=private.booth_operation_replay(p_team_id,p_event_id,p_operation_id,actor,kind,digest);
  if replay is not null then return replay; end if;
  select array_agg(task_id order by task_id) into expected_ids from private.field_booth_purchase_members
    where receipt_id=r.id and active and quantity is null;
  if r.revision::text is distinct from p_expected_revision or expected_ids is null then
    raise exception 'Allocation changed.' using errcode='40001';
  end if;
  if exists(select 1 from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived'))
    or private.field_settlement_day_frozen(p_team_id,p_event_id,r.event_day) then raise exception 'Activity closed.' using errcode='23514'; end if;
  if jsonb_typeof(p_quantities) is distinct from 'object' then raise exception 'Allocation required.' using errcode='22023'; end if;
  select array_agg(key::uuid order by key::uuid) into submitted_ids from jsonb_object_keys(p_quantities) key;
  if submitted_ids is distinct from expected_ids then raise exception 'Provide all pending quantities.' using errcode='22023'; end if;
  for m in select * from private.field_booth_purchase_members where receipt_id=r.id and task_id=any(expected_ids) loop
    update private.field_booth_purchase_members set quantity=private.field_integer(p_quantities->m.task_id::text,0,m.requested)
      where receipt_id=r.id and task_id=m.task_id;
  end loop;
  for product in select p from jsonb_array_elements(r.products) p where exists(select 1 from private.field_booth_purchase_members member
    where member.receipt_id=r.id and member.product_key=p->>'key' and member.task_id=any(expected_ids)) loop
    if (select sum(quantity) from private.field_booth_purchase_members where receipt_id=r.id and product_key=product->>'key' and active)
       is distinct from (product->>'quantity')::bigint then raise exception 'Allocated quantity differs from purchase.' using errcode='22023'; end if;
    perform private.materialize_booth_product(r,product);
  end loop;
  return private.finish_booth_purchase_operation(r,p_operation_id,actor,kind,digest,expected_ids);
end $$;

create function private.list_field_booth_purchase_images(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_task_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.member_actor();
begin
  if actor is distinct from p_expected_user_id or exists(select 1 from unnest(p_task_ids) id where not exists(select 1 from private.field_task_locations l
    where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,id) and l.archived_at is null and private.can_operate_event_day(p_team_id,p_event_id,actor,l.event_day))) then
    raise exception 'Activity day unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(path order by created_at,ord,path),'[]'::jsonb) from (
    select distinct on(path) path,r.created_at,ord from private.field_booth_purchase_members m
    join private.field_booth_purchase_receipts r on r.id=m.receipt_id,unnest(r.image_paths) with ordinality images(path,ord)
    where m.active and m.task_id=any(p_task_ids) and (r.team_id,r.event_id)=(p_team_id,p_event_id)
      and private.can_operate_event_day(p_team_id,p_event_id,actor,r.event_day) order by path,r.created_at,ord
  ) unique_images);
end $$;

create function private.can_read_booth_purchase_image(path text) returns boolean
language sql stable security definer set search_path='' as $$
  select auth.uid() is not null and auth.jwt()->'is_anonymous'='false'::jsonb and exists(
    select 1 from private.field_booth_purchase_receipts r join private.field_booth_purchase_members m on m.receipt_id=r.id and m.active
      join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(r.team_id,r.event_id,m.task_id) and l.archived_at is null
    where r.image_paths @> array[path] and private.can_operate_event_day(r.team_id,r.event_id,auth.uid(),r.event_day)
      and private.can_operate_event_day(r.team_id,r.event_id,auth.uid(),l.event_day));
$$;
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('stallrun-booth-notes','stallrun-booth-notes',false,10485760,
  array['image/jpeg','image/png','image/webp','image/heic','image/heif']);
create policy field_booth_note_upload on storage.objects for insert to authenticated
  with check(bucket_id='stallrun-booth-notes' and private.field_photo_allowed(name,true));
create policy field_booth_note_read on storage.objects for select to authenticated
  using(bucket_id='stallrun-booth-notes' and private.can_read_booth_purchase_image(name));

create function private.field_booth_purchase_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  base jsonb:=private.field_shared_snapshot(p_team_id,p_event_id); tasks jsonb; pending_count int; pending_price int;
  pending_known numeric; updated_known numeric; remaining int; unknowns int;
begin
  select coalesce(jsonb_agg(case when r.id is null then task else task||jsonb_build_object('boothPurchase',jsonb_build_object(
    'id',r.id,'outcome',r.outcome,'note',r.note,'amountMinor',r.amount_minor,'products',r.products,'pendingAllocation',pending.n>0,'memberPendingAllocation',m.quantity is null,'unallocatedAmountMinor',pending.known,'unpricedProductCount',pending.unknown)) end order by ord),'[]'::jsonb),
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
  updated_known:=(base->>'knownTotalMinor')::numeric+pending_known;
  remaining:=(base->>'remainingCount')::int-pending_count;
  unknowns:=(base->>'pendingPriceCount')::int+pending_price;
  return base||jsonb_build_object('tasks',tasks,'knownTotalMinor',case when updated_known<=9007199254740991 then updated_known end,
    'remainingCount',remaining,'pendingPriceCount',unknowns,'totalMinor',case when pending_count=0 then base->'totalMinor'
      when remaining=0 and unknowns=0 and updated_known<=9007199254740991 then to_jsonb(updated_known) end);
end $$;

create or replace function public.field_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_booth_purchase_snapshot(p_team_id,p_event_id);
$$;
create function public.record_field_booth_purchase(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_anchor_task_id uuid,p_record jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.record_field_booth_purchase(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_anchor_task_id,p_record);
$$;
create function public.list_field_booth_purchase_allocations(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_event_day date,p_all_days boolean)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_booth_purchase_allocations(p_team_id,p_event_id,p_expected_user_id,p_event_day,p_all_days);
$$;
create function public.allocate_field_booth_purchase(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_receipt_id uuid,p_expected_revision text,p_quantities jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.allocate_field_booth_purchase(p_team_id,p_event_id,p_expected_user_id,p_operation_id,p_receipt_id,p_expected_revision,p_quantities);
$$;
create function public.list_field_booth_purchase_images(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_task_ids uuid[])
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_booth_purchase_images(p_team_id,p_event_id,p_expected_user_id,p_task_ids);
$$;
revoke all on function private.field_booth_purchase_amount(),private.field_booth_reconciled_amount(),private.field_booth_pending_move_guard(),
  private.booth_operation_replay(uuid,uuid,uuid,uuid,text,text),
  private.finish_booth_purchase_operation(private.field_booth_purchase_receipts,uuid,uuid,text,text,uuid[]),
  private.materialize_booth_product(private.field_booth_purchase_receipts,jsonb)
  from public,anon,authenticated;
do $$
declare signature text;
begin
  foreach signature in array array['private.field_booth_purchase_snapshot(uuid,uuid)','private.can_read_booth_purchase_image(text)',
    'private.record_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,jsonb)','public.record_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,jsonb)',
    'private.list_field_booth_purchase_allocations(uuid,uuid,uuid,date,boolean)','public.list_field_booth_purchase_allocations(uuid,uuid,uuid,date,boolean)',
    'private.allocate_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,text,jsonb)','public.allocate_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,text,jsonb)',
    'private.list_field_booth_purchase_images(uuid,uuid,uuid,uuid[])','public.list_field_booth_purchase_images(uuid,uuid,uuid,uuid[])'] loop
    execute 'revoke all on function '||signature||' from public,anon,authenticated';
    execute 'grant execute on function '||signature||' to authenticated';
  end loop;
end $$;
notify pgrst,'reload schema';
commit;
