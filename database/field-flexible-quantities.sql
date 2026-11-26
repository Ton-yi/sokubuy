-- Record physical purchases independently of the number of copies requested.
begin;

-- The old inline check may have a generated name. Identify it by the columns
-- used in the check, preserving the independent positive-demand constraint.
do $$
declare previous_name name;
begin
  select c.conname into strict previous_name
    from pg_catalog.pg_constraint c
    where c.conrelid='private.field_booth_purchase_members'::regclass and c.contype='c'
      and (select array_agg(a.attname::text order by a.attname)
        from unnest(c.conkey) k(attnum) join pg_catalog.pg_attribute a
          on (a.attrelid,a.attnum)=(c.conrelid,k.attnum))
        in (array['quantity'],array['quantity','requested']);
  execute format('alter table private.field_booth_purchase_members drop constraint %I',previous_name);
end $$;
alter table private.field_booth_purchase_members add constraint field_booth_purchase_members_quantity_range
  check (quantity between 0 and 1000000);

create table private.field_booth_unallocated_items (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  event_id uuid not null,
  receipt_id uuid not null,
  product_key text not null,
  quantity integer not null check (quantity between 1 and 1000000),
  unit_price_minor bigint check (unit_price_minor between 0 and 9007199254740991),
  amount_minor bigint check (amount_minor between 0 and 9007199254740991),
  unique (team_id,event_id,id),
  unique (receipt_id,product_key),
  foreign key (team_id,event_id,receipt_id)
    references private.field_booth_purchase_receipts(team_id,event_id,id) on delete cascade
);
create index field_booth_unallocated_by_event on private.field_booth_unallocated_items(team_id,event_id,receipt_id);
create table private.field_booth_unallocated_reviews (
  unallocated_id uuid not null references private.field_booth_unallocated_items(id) on delete cascade,
  revision bigint not null,
  action text not null check (action in ('propose','confirm')),
  quantity integer not null check (quantity between 0 and 1000000),
  unit_price_minor bigint check (unit_price_minor between 0 and 9007199254740991),
  amount_minor bigint check (amount_minor between 0 and 9007199254740991),
  cancelled boolean not null default false check (not cancelled or quantity=0),
  note text not null check (length(note)<=2000),
  actor_id uuid not null references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  primary key (unallocated_id,revision)
);
create trigger immutable_field_booth_unallocated_reviews before update or delete on private.field_booth_unallocated_reviews
  for each row execute function private.reject_mutation();
alter table private.field_booth_unallocated_items enable row level security;
alter table private.field_booth_unallocated_reviews enable row level security;
revoke all on private.field_booth_unallocated_items,private.field_booth_unallocated_reviews
  from public,anon,authenticated,service_role;

create or replace function private.save_field_booth_product_edit(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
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
    if p_value is null or p_value not between 0 and 1000000 then raise exception 'Invalid quantity.' using errcode='22023'; end if;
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
    select bool_and(purchase_id is not null or receipt_id is not null) recorded, bool_or(provisional_result='partial') is true partial,
      bool_and(coalesce(provisional_result='unavailable',false)) unavailable from lines
  ), submitted as (
    select g.wire_key,g.requested,
      coalesce((g.fields->>'quantity')::bigint,case when d.recorded or d.partial then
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
      'imagePaths','[]'::jsonb,'amountSource','products','outcome',case when sum(qty)=0 then 'unavailable' when bool_and(qty>=requested) then 'purchased' else 'partial' end,
      'amountMinor',case when bool_and(qty=0 or price is not null) then sum(case when qty=0 then 0 else qty::numeric*price end) end,
      'products',jsonb_agg(jsonb_build_object('key',wire_key,'quantity',qty,'actualUnitPriceMinor',price) order by wire_key),
      'lines',(select jsonb_agg(jsonb_build_object('taskId',task_id,'version',version::text,'key',wire_key) order by task_id) from lines))
    end from submitted;
$$;

create or replace function private.materialize_booth_product(r private.field_booth_purchase_receipts,product jsonb) returns void
language plpgsql volatile security invoker set search_path='' as $$
declare
  m record; previous_id uuid; new_purchase_id uuid; status text; spent bigint;
  total bigint:=(product->>'amountMinor')::bigint; bought bigint:=(product->>'quantity')::bigint;
  cumulative bigint:=0; cumulative_spent bigint:=0; allocated_sum bigint; unalloc_qty bigint;
  unalloc_spent bigint; unalloc_unit bigint;
begin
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
end $$;

create or replace function private.record_field_booth_purchase_base(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_anchor_task_id uuid,p_record jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); anchor private.field_task_locations%rowtype; receipt private.field_booth_purchase_receipts%rowtype;
  task public.booth_tasks%rowtype; demand record; line jsonb; product jsonb; expected_ids uuid[]; submitted_ids uuid[];
  new_paths text[]; saved_paths text[]; bought bigint; requested bigint; customers integer; amount bigint;
  priced_products jsonb:=p_record->'products'; source text:=p_record->>'amountSource';
  qty_sum bigint:=0; has_shortage boolean:=false; amount_sum numeric:=0; all_known boolean:=true;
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
    bought:=private.field_integer(product->'quantity',0,1000000);
    amount:=case when product->'amountMinor'<>'null'::jsonb then private.field_integer(product->'amountMinor',0,9007199254740991) end;
    if bought=0 and amount is distinct from 0 then raise exception 'Unpurchased item has a charge.' using errcode='22023'; end if;
    qty_sum:=qty_sum+bought; has_shortage:=has_shortage or bought<requested;
    all_known:=all_known and amount is not null; amount_sum:=amount_sum+coalesce(amount,0);
    if bought>0 and bought<>requested and customers>1 then
      update public.booth_tasks set execution_status='done',result_status='not_recorded',provisional_result=null,
        exception_flags='{}',version=version+1,updated_at=now() where id in(select task_id from private.field_booth_purchase_members
        where receipt_id=receipt.id and product_key=product->>'key');
    else
      if bought=0 or bought=requested then
        update private.field_booth_purchase_members m set quantity=case when bought=0 then 0 else m.requested end
          where m.receipt_id=receipt.id and m.product_key=product->>'key' and m.active;
      else
        -- One customer can own several requests. Fill them in the existing order
        -- and put any surplus on the last request so every copy is counted once.
        with requests as (
          select m.task_id,m.requested,
            sum(m.requested) over (order by m.task_id) - m.requested as already_requested,
            lead(m.task_id) over (order by m.task_id) is null as last_request
          from private.field_booth_purchase_members m
          where m.receipt_id=receipt.id and m.product_key=product->>'key' and m.active
        ) update private.field_booth_purchase_members m set quantity=case
          when q.last_request then greatest(0,bought-q.already_requested)
          else least(q.requested,greatest(0,bought-q.already_requested)) end
          from requests q where (m.receipt_id,m.task_id)=(receipt.id,q.task_id);
      end if;
      perform private.materialize_booth_product(receipt,product);
    end if;
  end loop;
  if (mode='purchased' and has_shortage) or (mode='unavailable' and qty_sum<>0)
    or (mode='partial' and (qty_sum=0 or not has_shortage))
    or (not(coalesce(source='manual',false) and qty_sum=0) and total is distinct from (case when all_known then amount_sum end)) then
    raise exception 'Outcome or receipt total conflicts with product counts.' using errcode='22023';
  end if;
  if source='manual' and qty_sum=0 and total is distinct from 0 then
    update private.field_booth_purchase_receipts set has_booth_expense=true where id=receipt.id;
  end if;
  return private.finish_booth_purchase_operation(receipt,p_operation_id,actor,kind,digest,expected_ids);
end $$;

-- One optional tail argument keeps the seven-argument RPC and its replay digest valid.
drop function public.allocate_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,text,jsonb);
drop function private.allocate_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,text,jsonb);

create function private.allocate_field_booth_purchase(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_receipt_id uuid,p_expected_revision text,p_quantities jsonb,p_unallocated jsonb default '{}'::jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); r private.field_booth_purchase_receipts%rowtype; expected_ids uuid[]; submitted_ids uuid[];
  m private.field_booth_purchase_members%rowtype; product jsonb; replay jsonb; v_unalloc bigint;
  kind constant text:='field_booth_allocate'; digest text:=encode(sha256(convert_to(
    (case when coalesce(p_unallocated,'{}'::jsonb)='{}'::jsonb then jsonb_build_array(p_receipt_id,p_expected_revision,p_quantities)
      else jsonb_build_array(p_receipt_id,p_expected_revision,p_quantities,p_unallocated) end)::text,'UTF8')),'hex');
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
  if jsonb_typeof(coalesce(p_unallocated,'{}'::jsonb))<>'object' then
    raise exception 'Unallocated quantities must be an object.' using errcode='22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_unallocated) k where not exists (
    select 1 from private.field_booth_purchase_members member where member.receipt_id=r.id
      and member.task_id=any(expected_ids) and member.product_key=k)) then
    raise exception 'Unknown pending product.' using errcode='22023';
  end if;
  for m in select * from private.field_booth_purchase_members where receipt_id=r.id and task_id=any(expected_ids) loop
    update private.field_booth_purchase_members set quantity=private.field_integer(p_quantities->m.task_id::text,0,1000000)
      where receipt_id=r.id and task_id=m.task_id;
  end loop;
  for product in select p from jsonb_array_elements(r.products) p where exists(select 1 from private.field_booth_purchase_members member
    where member.receipt_id=r.id and member.product_key=p->>'key' and member.task_id=any(expected_ids)) loop
    v_unalloc:=case when p_unallocated ? (product->>'key') then
      private.field_integer(p_unallocated->(product->>'key'),0,1000000) else 0 end;
    if v_unalloc+(select sum(quantity) from private.field_booth_purchase_members where receipt_id=r.id and product_key=product->>'key' and active)
       is distinct from (product->>'quantity')::bigint then raise exception 'Allocated quantity differs from purchase.' using errcode='22023'; end if;
    perform private.materialize_booth_product(r,product);
  end loop;
  return private.finish_booth_purchase_operation(r,p_operation_id,actor,kind,digest,expected_ids);
end $$;

-- The public entry point alone has an execute grant. Its private implementation
-- authorizes the session against the receipt's team/event/day before any replay.
create function public.allocate_field_booth_purchase(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,
  p_receipt_id uuid,p_expected_revision text,p_quantities jsonb,p_unallocated jsonb default '{}'::jsonb)
returns jsonb language sql volatile security definer set search_path='' as $$
  select private.allocate_field_booth_purchase(p_team_id,p_event_id,p_expected_user_id,p_operation_id,
    p_receipt_id,p_expected_revision,p_quantities,p_unallocated);
$$;
revoke all on function private.allocate_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb),
  public.allocate_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.allocate_field_booth_purchase(uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb) to authenticated;

-- Both read models use the same live product identity and confirmed values.
-- A superseded receipt remains available to historical settlement snapshots.
create view private.field_current_unallocated_items with (security_invoker=true) as
select u.id,u.team_id,u.event_id,u.receipt_id,u.product_key,r.event_day,
  r.booth_group_id,r.booth_code,c.booth_name,h.name hall_name,v.name venue_name,
  r.actor_id,r.created_at,r.amount_minor receipt_amount_minor,r.amount_source,
  case when confirmed.revision is null then u.quantity else confirmed.quantity end quantity,
  case when confirmed.revision is null then u.unit_price_minor else confirmed.unit_price_minor end unit_price_minor,
  case when confirmed.revision is null then u.amount_minor else confirmed.amount_minor end amount_minor,
  coalesce(confirmed.cancelled,false) cancelled,coalesce(confirmed.note,r.note) note,
  confirmed.actor_id recorder_id,confirmed.created_at reconciled_at
from private.field_booth_unallocated_items u
join private.field_booth_purchase_receipts r on r.id=u.receipt_id
join public.halls h on (h.team_id,h.id)=(r.team_id,r.hall_id)
join public.venues v on (v.team_id,v.id)=(r.team_id,h.venue_id)
left join lateral (
  select circle.booth_name from private.activity_booth_circles circle
  where (circle.team_id,circle.event_id)=(r.team_id,r.event_id) and
    (circle.joined_booth_id=r.booth_group_id or (circle.joined_booth_id is null and circle.event_booth_id=r.booth_group_id))
  order by circle.joined_booth_id nulls last,circle.event_booth_id limit 1
) c on true
left join lateral (
  select x.* from private.field_booth_unallocated_reviews x
  where x.unallocated_id=u.id and x.action='confirm' order by x.revision desc limit 1
) confirmed on true
where exists(select 1 from private.field_booth_purchase_members m
  where m.receipt_id=u.receipt_id and m.product_key=u.product_key and m.active);
revoke all on private.field_current_unallocated_items from public,anon,authenticated,service_role;

create function private.field_booth_unallocated_review(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor();
  u private.field_booth_unallocated_items%rowtype;
  r private.field_booth_purchase_receipts%rowtype;
  head private.field_booth_unallocated_reviews%rowtype;
  action text:=p_command->>'type';
  kind text:='field_reconciliation_'||action;
  digest text:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  quantity integer; price bigint; amount numeric; cancelled boolean:=false; note text;
  rev bigint; response jsonb;
begin
  if p_operation_id is null or action is null or action not in ('confirm','propose')
    or not (p_command ? 'reviewRevision') or jsonb_typeof(p_command->'reviewRevision') not in ('string','null') then
    raise exception 'Invalid unallocated item review.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  select item.* into u from private.field_booth_unallocated_items item
    where (item.team_id,item.event_id,item.id)=(p_team_id,p_event_id,(p_command->>'taskId')::uuid);
  select receipt.* into r from private.field_booth_purchase_receipts receipt where receipt.id=u.receipt_id;
  if r.id is null or private.can_operate_event_day(p_team_id,p_event_id,actor,r.event_day) is not true then
    raise exception 'Day unavailable.' using errcode='42501';
  end if;
  response:=private.booth_operation_replay(p_team_id,p_event_id,p_operation_id,actor,kind,digest);
  if response is not null then return response; end if;
  if (p_command->>'purchaseId')::uuid is distinct from r.id or not exists (
    select 1 from private.field_booth_purchase_members m
    where m.receipt_id=r.id and m.product_key=u.product_key and m.active
  ) then raise exception 'Receipt replaced.' using errcode='40001'; end if;
  if private.field_settlement_day_frozen(p_team_id,p_event_id,r.event_day) or exists (
    select 1 from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived')
  ) then raise exception 'Ledger is closed.' using errcode='23514'; end if;
  select * into head from private.field_booth_unallocated_reviews x
    where x.unallocated_id=u.id order by x.revision desc limit 1;
  if head.revision::text is distinct from p_command->>'reviewRevision' or (action='confirm' and head.action='confirm') then
    raise exception 'Ledger changed.' using errcode='40001';
  end if;
  if action='propose' then
    quantity:=private.field_integer(p_command->'quantity',0,1000000);
    if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean'
      or (quantity>0 and p_command->'cancelled'<>'false'::jsonb) then
      raise exception 'Invalid price or cancellation state.' using errcode='22023';
    end if;
    price:=case when p_command->'unitPriceMinor'<>'null'::jsonb then private.field_integer(p_command->'unitPriceMinor',0,9007199254740991) end;
    cancelled:=(p_command->>'cancelled')::boolean;
    note:=private.demand_text(p_command->'note',0,2000,'reconciliation note');
  elsif head.action='propose' then
    quantity:=head.quantity; price:=head.unit_price_minor; amount:=head.amount_minor;
    cancelled:=head.cancelled; note:=head.note;
  else
    quantity:=u.quantity; price:=u.unit_price_minor; amount:=u.amount_minor; note:=r.note;
  end if;
  -- A receipt's allocated remainder can differ from its indicative unit price.
  -- Confirming that receipt accepts the recorded yen, including rounding.
  amount:=case when quantity=0 then 0 when action='confirm' and amount is not null then amount
    when price is not null then quantity::numeric*price end;
  if amount>9007199254740991 then raise exception 'Purchase amount is outside the accepted range.' using errcode='22023'; end if;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,kind,jsonb_build_array(jsonb_build_object(
      'entity','booth_unallocated_item','entityId',u.id,'action','upsert','eventDay',r.event_day))) returning revision into rev;
  insert into private.field_booth_unallocated_reviews(unallocated_id,revision,action,quantity,unit_price_minor,amount_minor,cancelled,note,actor_id)
    values(u.id,rev,action,quantity,price,amount,cancelled,note,actor);
  response:=jsonb_build_object('revision',rev::text,'taskId',u.id);
  insert into public.operation_receipts(team_id,event_id,actor_id,op_id,command_type,outcome,revision,response,payload_hash)
    values(p_team_id,p_event_id,actor,p_operation_id,kind,'accepted',rev,response,digest);
  return response;
end $$;
revoke all on function private.field_booth_unallocated_review(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create or replace function private.reconcile_field_line(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
begin
  if exists(select 1 from private.field_booth_unallocated_items u
    where (u.team_id,u.event_id,u.id)=(p_team_id,p_event_id,(p_command->>'taskId')::uuid)) then
    return private.field_booth_unallocated_review(p_team_id,p_event_id,p_operation_id,p_command);
  elsif p_command->>'taskId'=p_command->>'purchaseId' then
    return private.field_booth_expense_review(p_team_id,p_event_id,p_operation_id,p_command);
  end if;
  return private.field_reconciliation_command(p_team_id,p_event_id,p_operation_id,p_command);
end $$;

create or replace function private.field_booth_purchase_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  expense_known numeric; expense_count int; expense_unknown int; expense_rows jsonb;
  unallocated_known numeric; unallocated_count int; unallocated_unknown int; unallocated_rows jsonb;
  base jsonb:=private.field_shared_snapshot(p_team_id,p_event_id); tasks jsonb; pending_count int; pending_price int;
  pending_known numeric; updated_known numeric; remaining int; unknowns int;
begin
  select coalesce(jsonb_agg(case when r.id is null then task else task||jsonb_build_object('boothPurchase',jsonb_build_object(
    'id',r.id,'outcome',r.outcome,'note',r.note,'amountMinor',r.amount_minor,'amountSource',r.amount_source,'products',pending.products,'memberProductKey',m.product_key,'pendingAllocation',pending.n>0,'memberPendingAllocation',m.quantity is null,'unallocatedAmountMinor',pending.known,'unpricedProductCount',pending.unknown)||case when r.has_booth_expense then jsonb_build_object('boothExpenseMinor',r.amount_minor) else '{}'::jsonb end) end order by ord),'[]'::jsonb),
    count(*) filter(where r.id is not null and m.quantity is null) into tasks,pending_count
    from jsonb_array_elements(base->'tasks') with ordinality entries(task,ord)
    left join private.field_booth_purchase_members m on m.task_id=(task->>'taskId')::uuid and m.active
    left join private.field_booth_purchase_receipts r on r.id=m.receipt_id and private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),r.event_day)
      and (m.quantity is null or m.purchase_id=(task#>>'{purchase,id}')::uuid)
    left join lateral (
      select jsonb_agg(p || jsonb_build_object('requestedQuantity',members.requested) order by position) products,
        count(*) filter(where members.pending) n,
        coalesce(sum((p->>'amountMinor')::numeric) filter(where members.pending),0) known,
        count(*) filter(where members.pending and p->>'amountMinor' is null) unknown
      from jsonb_array_elements(r.products) with ordinality products(p,position)
      cross join lateral (
        select sum(x.requested) requested, bool_or(x.active and x.quantity is null) pending
        from private.field_booth_purchase_members x where x.receipt_id=r.id and x.product_key=p->>'key'
      ) members
    ) pending on true;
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
  select coalesce(sum(u.amount_minor),0), count(*), count(*) filter(where u.amount_minor is null),
    coalesce(jsonb_agg(jsonb_build_object(
      'id',u.id,'receiptId',u.receipt_id,'eventDay',u.event_day,'hallName',u.hall_name,
      'boothCode',u.booth_code,'boothName',u.booth_name,'itemName',u.product_key::jsonb->>0,
      'unitLabel',u.product_key::jsonb->>2,'quantity',u.quantity,'unitPriceMinor',u.unit_price_minor,'amountMinor',u.amount_minor
    ) order by u.event_day,u.created_at,u.id),'[]'::jsonb)
    into unallocated_known,unallocated_count,unallocated_unknown,unallocated_rows
    from private.field_current_unallocated_items u where (u.team_id,u.event_id)=(p_team_id,p_event_id)
      and private.can_operate_event_day(u.team_id,u.event_id,private.member_actor(),u.event_day);
  updated_known:=(base->>'knownTotalMinor')::numeric+pending_known+expense_known+unallocated_known;
  remaining:=(base->>'remainingCount')::int-pending_count;
  unknowns:=(base->>'pendingPriceCount')::int+pending_price+expense_unknown+unallocated_unknown;
  return base||jsonb_build_object('tasks',tasks,'boothExpenses',expense_rows,'unallocatedItems',unallocated_rows,'knownTotalMinor',case when updated_known<=9007199254740991 then updated_known end,
    'remainingCount',remaining,'pendingPriceCount',unknowns,'totalMinor',case when pending_count=0 and expense_count=0 and unallocated_count=0 then base->'totalMinor'
      when remaining=0 and unknowns=0 and updated_known<=9007199254740991 then to_jsonb(updated_known) end);
end $$;

create or replace function private.field_reconciliation_report(p_team_id uuid,p_event_id uuid,p_event_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); base jsonb:=private.field_reconciliation_request_report(p_team_id,p_event_id,p_event_day); merchandise jsonb; expenses jsonb; unallocated_lines jsonb;
begin
  select coalesce(jsonb_agg(case when r.id is null then line else line||jsonb_build_object('boothPricing',jsonb_build_object(
      'receiptId',r.id,'amountSource',r.amount_source,'productKey',m.product_key,'productRequestedQuantity',members.requested,
      'pendingRequestCount',case when m.quantity is null then members.pending else 0 end,'receiptAmountMinor',r.amount_minor,'productQuantity',p->'quantity',
      'productAmountMinor',p->'amountMinor','pendingAllocation',m.quantity is null,
      'referenceUnitPriceMinor',(p->>'key')::jsonb->1)||case when r.amount_source is not null then
        jsonb_build_object('actualUnitPriceMinor',p->'actualUnitPriceMinor') else '{}'::jsonb end) end order by ord),'[]'::jsonb) into merchandise
    from jsonb_array_elements(base->'lines') with ordinality entries(line,ord)
    left join private.field_booth_purchase_members m on m.task_id=(line->>'taskId')::uuid and m.active
      and (m.quantity is null or m.purchase_id=(line->>'purchaseId')::uuid)
    left join private.field_booth_purchase_receipts r on r.id=m.receipt_id and private.can_operate_event_day(r.team_id,r.event_id,actor,r.event_day)
    left join lateral (
      select sum(other.requested) requested, count(*) filter(where other.active and other.quantity is null) pending
      from private.field_booth_purchase_members other where other.receipt_id=r.id and other.product_key=m.product_key
    ) members on true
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
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',u.id,'requestId',u.id,'unallocatedItemId',u.id,'purchaseId',u.receipt_id,
    'boothId',u.booth_group_id,'boothCode',u.booth_code,'boothName',u.booth_name,'venueName',u.venue_name,'hallName',u.hall_name,
    'eventDay',u.event_day,'dayNumber',case when u.event_day is not null then
      (select count(*) from public.event_days d where (d.team_id,d.event_id)=(u.team_id,u.event_id) and d.day<=u.event_day) end,
    'itemName',u.product_key::jsonb->>0,'unitLabel',u.product_key::jsonb->>2,'quantityRequested',0,
    'referencePriceMinor',u.product_key::jsonb->1,'plannedMinor','0','actualMinor',u.amount_minor::text,'correctionMinor',u.amount_minor::text,
    'quantity',u.quantity,'unitPriceMinor',u.unit_price_minor,
    'resultStatus',case when u.cancelled then 'cancelled' when u.quantity=0 then 'unavailable' else 'purchased' end,
    'customerName','未分配','customerRef',null,'customerSource',null,'note',u.note,
    'buyerId',u.actor_id,'buyerName',buyer.display_name,'boughtAt',u.created_at,
    'recorderId',u.recorder_id,'recorderName',recorder.display_name,'reconciledAt',u.reconciled_at,'reviewRevision',head.revision::text,
    'proposal',case when head.action='propose' then jsonb_build_object(
      'quantity',head.quantity,'unitPriceMinor',head.unit_price_minor,'amountMinor',head.amount_minor::text,
      'resultStatus',case when head.cancelled then 'cancelled' when head.quantity=0 then 'unavailable' else 'purchased' end,
      'note',head.note,'actorName',proposer.display_name,'proposedAt',head.created_at) end,
    'boothPricing',jsonb_build_object('receiptId',u.receipt_id,'productKey',u.product_key,'amountSource',u.amount_source,
      'receiptAmountMinor',u.receipt_amount_minor,'productQuantity',p->'quantity','productAmountMinor',p->'amountMinor',
      'productRequestedQuantity',(select sum(m.requested) from private.field_booth_purchase_members m
        where m.receipt_id=u.receipt_id and m.product_key=u.product_key),
      'referenceUnitPriceMinor',u.product_key::jsonb->1,'pendingRequestCount',0,'pendingAllocation',false)
      ||case when p?'actualUnitPriceMinor' then jsonb_build_object('actualUnitPriceMinor',p->'actualUnitPriceMinor') else '{}'::jsonb end
    ) order by u.event_day,u.created_at,u.id),'[]'::jsonb) into unallocated_lines
    from private.field_current_unallocated_items u
    join private.field_booth_purchase_receipts r on r.id=u.receipt_id
    cross join lateral jsonb_array_elements(r.products) products(p)
    join public.team_members buyer on (buyer.team_id,buyer.user_id)=(u.team_id,u.actor_id)
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(u.team_id,u.recorder_id)
    left join lateral (select x.* from private.field_booth_unallocated_reviews x
      where x.unallocated_id=u.id order by x.revision desc limit 1) head on true
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(u.team_id,head.actor_id)
    where (u.team_id,u.event_id)=(p_team_id,p_event_id) and p->>'key'=u.product_key
      and (p_event_day is null or u.event_day=p_event_day) and private.can_operate_event_day(u.team_id,u.event_id,actor,u.event_day);
  return base||jsonb_build_object('lines',merchandise||expenses||unallocated_lines);
end $$;

-- Frozen versions retain original receipt values alongside the reviewed line.
create or replace function private.field_settlement_snapshot_lines(t uuid,e uuid,p_lines jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(l||case
    when l?'unallocatedItemId' then jsonb_build_object(
      'originalActualMinor',u.amount_minor::text,'originalQuantity',u.quantity,
      'originalUnitPriceMinor',u.unit_price_minor,'originalResultStatus','purchased')
    when l?'boothExpenseId' then jsonb_build_object(
      'originalActualMinor',l->>'originalReceiptAmountMinor','originalQuantity',1,
      'originalUnitPriceMinor',l->'originalReceiptAmountMinor','originalResultStatus','purchased')
    else jsonb_build_object('originalActualMinor',p.amount_minor::text,'originalQuantity',p.quantity,
      'originalUnitPriceMinor',p.unit_price_minor,'originalResultStatus',p.result_status) end order by ordinal),'[]'::jsonb)
  from jsonb_array_elements(p_lines) with ordinality as entries(l,ordinal)
  left join public.purchase_records p on (p.team_id,p.event_id,p.id)=(t,e,(l->>'purchaseId')::uuid)
  left join private.field_booth_unallocated_items u on (u.team_id,u.event_id,u.id)=(t,e,(l->>'unallocatedItemId')::uuid);
$$;

-- Each proposal refers to exactly one scoped task, expense or unallocated item.
alter table private.field_settlement_proposals
  drop constraint field_settlement_proposals_team_id_event_id_demand_task_id_fkey,
  drop column demand_task_id,
  add column unallocated_item_id uuid;
alter table private.field_settlement_proposals
  add column demand_task_id uuid generated always as
    (case when expense_receipt_id is null and unallocated_item_id is null then task_id end) stored,
  add foreign key(team_id,event_id,demand_task_id) references public.booth_tasks(team_id,event_id,id),
  add foreign key(team_id,event_id,unallocated_item_id) references private.field_booth_unallocated_items(team_id,event_id,id),
  add check(unallocated_item_id is null or
    (unallocated_item_id=task_id and expense_receipt_id is null and kind='correction'));

create or replace function private.field_settlement_expense_subject() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.previous_line?'boothExpenseId' then
    new.expense_receipt_id:=(new.previous_line->>'boothExpenseId')::uuid;
    if new.kind<>'correction' or new.next_line->>'quantity' is distinct from '1'
      or new.next_line->>'boothCode' is distinct from new.previous_line->>'boothCode' then
      raise exception 'Only the booth expense amount may be corrected.' using errcode='22023';
    end if;
  elsif new.previous_line?'unallocatedItemId' then
    new.unallocated_item_id:=(new.previous_line->>'unallocatedItemId')::uuid;
    if new.kind<>'correction' or new.next_line->>'boothCode' is distinct from new.previous_line->>'boothCode' then
      raise exception 'Unallocated items must stay at the original booth and day.' using errcode='22023';
    end if;
  end if;
  return new;
end $$;

notify pgrst, 'reload schema';
commit;
