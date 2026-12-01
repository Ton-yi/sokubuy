-- Booth product presets and normalized field receipts (v0.4.0 item 8).

begin;

create function private.normalize_product_name(p_name text) returns text
language sql immutable security invoker set search_path='' as $$
  select coalesce(
    nullif(lower(btrim(regexp_replace(normalize(coalesce(p_name, ''), NFKC) collate "C",
      U&'[[:space:]\1680\2028\2029\FEFF]+', ' ', 'g')) collate "und-x-icu"), ''),
    coalesce(p_name, '')
  );
$$;
revoke all on function private.normalize_product_name(text) from public, anon, authenticated, service_role;

-- Trim ECMAScript WhiteSpace and LineTerminator without changing interior spelling.
create function private.trim_product_name(p_name text) returns text
language sql immutable security invoker set search_path='' as $$
  select regexp_replace(coalesce(p_name, '') collate "C",
    U&'^[[:space:]\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+|[[:space:]\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+$',
    '', 'g');
$$;
revoke all on function private.trim_product_name(text) from public, anon, authenticated, service_role;

-- Rank variants over exactly the tasks the caller will edit or record.
create function private.field_booth_product_groups_for_tasks(p_team_id uuid, p_event_id uuid, p_task_ids uuid[])
returns table(task_id uuid, norm_name text, canonical_name text, consensus_price bigint, canonical_unit text, product_key jsonb, wire_key text)
language sql stable security invoker set search_path='' as $$
  with tasks as materialized (
    select bt.id task_id, d.item_name raw_name, coalesce(nullif(private.trim_product_name(d.item_name), ''), d.item_name) trimmed_name,
      private.normalize_product_name(d.item_name) norm_name,
      case when d.has_reference_price then d.reference_unit_price_minor
        when raw.customer_demand_id is null then d.max_unit_price_minor end price,
      coalesce(raw.unit_label, '件') unit
    from public.booth_tasks bt
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(bt.team_id,bt.event_id,bt.source_request_id)
    join public.source_requests raw on raw.id=d.id
    where (bt.team_id,bt.event_id)=(p_team_id,p_event_id) and bt.id=any(p_task_ids)
  ), names as (
    select distinct on (norm_name) norm_name, trimmed_name from tasks
    group by norm_name, trimmed_name
    order by norm_name, count(*) desc, min(task_id::text) collate "C" asc, trimmed_name collate "C" asc
  ), units as (
    select distinct on (norm_name) norm_name, unit from tasks
    group by norm_name, unit
    order by norm_name, count(*) desc, (unit <> '件') desc, min(task_id::text) collate "C" asc, unit collate "C" asc
  ), groups as (
    select t.norm_name,
      case when count(distinct t.raw_name)=1 then min(t.raw_name) else n.trimmed_name end canonical_name,
      case when count(distinct t.price) filter (where t.price is not null)=1 then min(t.price) end consensus_price,
      u.unit canonical_unit
    from tasks t join names n using (norm_name) join units u using (norm_name)
    group by t.norm_name, n.trimmed_name, u.unit
  )
  select t.task_id, g.norm_name, g.canonical_name, g.consensus_price, g.canonical_unit,
    jsonb_build_array(g.canonical_name, g.consensus_price, g.canonical_unit),
    concat('[', to_json(g.canonical_name)::text, ',', coalesce(g.consensus_price::text,'null'), ',', to_json(g.canonical_unit)::text, ']')
  from tasks t join groups g using (norm_name);
$$;
revoke all on function private.field_booth_product_groups_for_tasks(uuid,uuid,uuid[]) from public, anon, authenticated, service_role;

create or replace function private.field_edit_products(t uuid,e uuid,b uuid,day date)
returns table(product_key jsonb, roster jsonb, requested bigint, task_ids uuid[], wire_key text)
language sql stable security invoker set search_path='' as $$
  with lines as (
    select bt.id, bt.execution_status, d.quantity_requested qty, bool_or(bt.execution_status<>'done') over () has_open
    from private.field_task_locations l join public.booth_tasks bt on bt.id=l.task_id
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(t,e,bt.source_request_id)
    where (l.team_id,l.event_id,l.booth_group_id)=(t,e,b) and l.event_day is not distinct from day and l.archived_at is null
  ), working as materialized (
    select s.id, s.qty from lines s where not s.has_open or s.execution_status<>'done'
  )
  select g.product_key, jsonb_object_agg(s.id::text,jsonb_build_array(s.qty,m.receipt_id,p.id)),
    sum(s.qty)::bigint, array_agg(s.id order by s.id), g.wire_key
  from private.field_booth_product_groups_for_tasks(t,e,array(select id from working)) g
  join working s on s.id=g.task_id
  left join private.field_booth_purchase_members m on m.task_id=s.id and m.active
  left join private.field_latest_purchases(t,e) p on p.task_id=s.id
  group by g.product_key, g.wire_key;
$$;

-- Hold staged writes until their old fingerprints and the replacement functions commit together.
lock table private.field_booth_product_edits in share row exclusive mode;
do $$
declare
  g record; ed record; merged_fields jsonb; matched_keys jsonb[]; covered jsonb;
  merged_qty bigint; incompatible boolean;
begin
  for g in
    with scopes as (select distinct team_id,event_id,booth_id,event_day from private.field_booth_product_edits)
    select s.*,p.* from scopes s
    cross join lateral private.field_edit_products(s.team_id,s.event_id,s.booth_id,s.event_day) p
    -- Keep an exact edit. Also reserve a destination key owned by an unrelated
    -- roster, so migrating this group cannot overwrite another group's history.
    where not exists (select from private.field_booth_product_edits dest
      where (dest.team_id,dest.event_id,dest.booth_id,dest.product_key)=(s.team_id,s.event_id,s.booth_id,p.product_key)
        and dest.event_day is not distinct from s.event_day
        and (dest.roster=p.roster or dest.roster='{}'::jsonb or not (dest.roster <@ p.roster)))
  loop
    merged_fields:=jsonb_build_object('key',g.wire_key);
    matched_keys:='{}'; covered:='{}'; merged_qty:=0; incompatible:=false;
    -- Stable key order selects one original revision per field, including an explicitly unknown price.
    for ed in select e.product_key,e.roster,e.fields from private.field_booth_product_edits e
      where (e.team_id,e.event_id,e.booth_id)=(g.team_id,g.event_id,g.booth_id)
        and e.event_day is not distinct from g.event_day and e.roster <> '{}'::jsonb and e.roster <@ g.roster
        and (e.product_key,e.roster) is distinct from (g.product_key,g.roster)
      order by e.product_key::text collate "C"
    loop
      -- JSONB array containment ignores order and duplicates. Only carry a staged
      -- observation forward if each [requested, receipt, purchase] tuple still matches.
      if exists(select from jsonb_each(ed.roster) member where member.value is distinct from g.roster->member.key) then
        incompatible:=true; exit;
      end if;
      matched_keys:=array_append(matched_keys,ed.product_key);
      if ed.fields ? 'actualUnitPriceMinor' then
        if merged_fields ? 'actualUnitPriceMinor' and merged_fields->'actualUnitPriceMinor' <> ed.fields->'actualUnitPriceMinor' then
          incompatible:=true; exit;
        end if;
        if not (merged_fields ? 'actualUnitPriceMinor') then
          merged_fields:=merged_fields||jsonb_build_object('actualUnitPriceMinor',ed.fields->'actualUnitPriceMinor',
            'priceRevision',ed.fields->'priceRevision');
        end if;
      end if;
      if ed.fields ? 'quantity' then
        if covered ?| array(select jsonb_object_keys(ed.roster)) then incompatible:=true; exit; end if;
        covered:=covered||ed.roster;
        merged_qty:=merged_qty+(ed.fields->>'quantity')::bigint;
        if not (merged_fields ? 'quantityRevision') then
          merged_fields:=merged_fields||jsonb_build_object('quantityRevision',ed.fields->'quantityRevision');
        end if;
      end if;
    end loop;
    if incompatible or cardinality(matched_keys)=0 then continue; end if;
    if covered <> '{}'::jsonb then
      select merged_qty+coalesce(sum((g.roster->(tid::text)->>0)::bigint),0) into merged_qty
        from unnest(g.task_ids) tid where not (covered ? tid::text);
      if merged_qty not between 0 and g.requested then continue; end if;
      merged_fields:=merged_fields||jsonb_build_object('quantity',merged_qty);
    end if;
    delete from private.field_booth_product_edits e where (e.team_id,e.event_id,e.booth_id)=(g.team_id,g.event_id,g.booth_id)
      and e.event_day is not distinct from g.event_day and e.product_key=any(matched_keys);
    insert into private.field_booth_product_edits(team_id,event_id,booth_id,event_day,product_key,roster,fields)
      values(g.team_id,g.event_id,g.booth_id,g.event_day,g.product_key,g.roster,merged_fields)
      on conflict(team_id,event_id,booth_id,event_day,product_key) do update set roster=excluded.roster,fields=excluded.fields;
  end loop;
end $$;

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
  -- A fresh, version-checked observation supersedes unresolved edits to this group.
  delete from private.field_booth_product_edits ed
    where (ed.team_id,ed.event_id,ed.booth_id)=(p_team_id,p_event_id,anchor.booth_group_id)
      and ed.event_day is not distinct from anchor.event_day
      and ed.roster <> '{}'::jsonb and ed.roster <@ g.roster and ed.product_key is distinct from g.product_key;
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

create or replace function private.record_field_booth_purchase_base(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_operation_id uuid,p_anchor_task_id uuid,p_record jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.member_actor(); anchor private.field_task_locations%rowtype; receipt private.field_booth_purchase_receipts%rowtype;
  task public.booth_tasks%rowtype; demand record; line jsonb; product jsonb; expected_ids uuid[]; submitted_ids uuid[];
  expected_keys jsonb; expected_product_key jsonb;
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

  select jsonb_object_agg(g.task_id::text,g.product_key) into expected_keys
    from private.field_booth_product_groups_for_tasks(p_team_id,p_event_id,expected_ids) g;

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
    select d.customer_id,d.quantity_requested,c.display_name into strict demand from private.task_booth_effective_requests d
      left join private.demand_customers c on c.id=d.customer_id
      where (d.team_id,d.event_id,d.id)=(task.team_id,task.event_id,task.source_request_id);
    expected_product_key:=expected_keys->(task.id::text);
    if (line->>'key')::jsonb is distinct from expected_product_key then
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

create or replace function private.field_product_edit_receipt(t uuid,e uuid,b uuid,day date) returns jsonb
language sql stable security invoker set search_path='' as $$
  with groups as materialized (
    select g.*,ed.fields from private.field_edit_products(t,e,b,day) g left join private.field_booth_product_edits ed on
      (ed.team_id,ed.event_id,ed.booth_id,ed.product_key,ed.roster)=(t,e,b,g.product_key,g.roster) and ed.event_day is not distinct from day
  ), lines as materialized (
    select g.wire_key,id.task_id,bt.version,bt.provisional_result,p.id purchase_id,p.quantity,p.unit_price_minor,
      r.id receipt_id,member.product_key as member_product_key,coalesce(r.note,p.note) note,member.quantity is null and r.id is not null pending, rp.product
    from groups g cross join lateral unnest(g.task_ids) id(task_id)
    join public.booth_tasks bt on bt.id=id.task_id left join private.field_latest_purchases(t,e) p on p.task_id=id.task_id
    left join private.field_booth_purchase_members member on member.task_id=id.task_id and member.active and (member.quantity is null or member.purchase_id=p.id)
    left join private.field_booth_purchase_receipts r on r.id=member.receipt_id
    left join lateral (select product from jsonb_array_elements(r.products) product where product->>'key'=member.product_key) rp on true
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
        coalesce((select sum(x.qty) from (select distinct l.receipt_id,l.member_product_key,(l.product->>'quantity')::bigint qty from lines l
          where l.wire_key=g.wire_key and l.pending) x),0)+
        -- A replacement of the whole product also replaces its unallocated ledger line.
        coalesce((select sum(u.quantity) from private.field_booth_unallocated_items u
          where exists (select 1 from lines l where l.wire_key=g.wire_key and l.receipt_id=u.receipt_id and l.member_product_key=u.product_key)
            and not exists (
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
  -- Older completion commands also build their receipt here, including a mixed booth
  -- with an exact edit on another product. Ask for review before materializing any line.
  select case when exists (
    select from groups g join private.field_booth_product_edits ed on (ed.team_id,ed.event_id,ed.booth_id)=(t,e,b)
      and ed.event_day is not distinct from day and ed.roster <> '{}'::jsonb and ed.roster <@ g.roster
      and (ed.product_key,ed.roster) is distinct from (g.product_key,g.roster)
  ) then jsonb_build_object('needsQuantity',true)
  when exists(select 1 from groups where fields is not null) then
    jsonb_build_object('needsQuantity', bool_or(needs_quantity),
      'note',coalesce((select string_agg(distinct nullif(note,''),E'\n' order by nullif(note,'')) from lines),''),
      'imagePaths','[]'::jsonb,'amountSource','products','outcome',case when sum(qty)=0 then 'unavailable' when bool_and(qty>=requested) then 'purchased' else 'partial' end,
      'amountMinor',case when bool_and(qty=0 or price is not null) then sum(case when qty=0 then 0 else qty::numeric*price end) end,
      'products',jsonb_agg(jsonb_build_object('key',wire_key,'quantity',qty,'actualUnitPriceMinor',price) order by wire_key),
      'lines',(select jsonb_agg(jsonb_build_object('taskId',task_id,'version',version::text,'key',wire_key) order by task_id) from lines))
    end from submitted;
$$;

create or replace function private.complete_field_booth_tasks(p_team_id uuid, p_event_id uuid, p_actor uuid, p_operation_id uuid,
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
    with lines as (
      select bt.id,bt.version,d.quantity_requested,coalesce(bt.provisional_result='unavailable',false) unavailable,
        g.wire_key,g.consensus_price as price
      from private.field_booth_product_groups_for_tasks(p_team_id,p_event_id,v_unrecorded_ids) g
      join public.booth_tasks bt on bt.id=g.task_id
      join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(bt.team_id,bt.event_id,bt.source_request_id)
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

-- Project only public preset fields. Counts and task IDs rank the display names internally.
create function private.event_booth_existing_products(p_team_id uuid, p_event_id uuid, p_include_prices boolean default true,
  p_include_max_fallback boolean default true)
returns table(booth_group_id uuid, items jsonb)
language sql stable security invoker set search_path='' as $$
  with tasks as materialized (
    select l.booth_group_id, l.task_id, private.normalize_product_name(d.item_name) norm_name,
      private.trim_product_name(d.item_name) trimmed_name, case when d.has_reference_price then d.reference_unit_price_minor
        when p_include_max_fallback and r.customer_demand_id is null then d.max_unit_price_minor end price
    from private.field_task_locations l
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(l.team_id,l.event_id,l.source_request_id)
    join public.source_requests r on r.id=d.id
    where (l.team_id,l.event_id)=(p_team_id,p_event_id) and l.archived_at is null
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
$$;
revoke all on function private.event_booth_existing_products(uuid,uuid,boolean,boolean) from public, anon, authenticated, service_role;

create or replace function private.task_entry_catalog(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_can_manage boolean;
  v_team_member boolean;
  v_days jsonb;
  v_halls jsonb;
  v_customers jsonb;
  v_can_add boolean;
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor)
    and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  v_can_manage:=private.can_manage_event(p_team_id,p_event_id);
  v_team_member:=exists(select 1 from public.team_members member
    where (member.team_id,member.user_id)=(p_team_id,v_actor) and member.membership_kind='member' and member.status='active');
  select coalesce(jsonb_agg(d.day order by d.day),'[]'::jsonb) into v_days
  from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
    and private.can_operate_event_day(p_team_id,p_event_id,v_actor,d.day);
  if v_days='[]'::jsonb and private.can_operate_event_day(p_team_id,p_event_id,v_actor,null)
    and not exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)) then
    v_days:='[null]'::jsonb;
  end if;
  with locations as (
    select c.event_day,c.hall_id from private.event_map_halls c where (c.team_id,c.event_id)=(p_team_id,p_event_id)
    union
    select m.event_day,m.hall_id from public.event_maps m where (m.team_id,m.event_id)=(p_team_id,p_event_id)
  ), booth_usage as materialized (
    select l.booth_group_id from private.field_task_locations l
    where (l.team_id,l.event_id)=(p_team_id,p_event_id) and l.archived_at is null
    group by l.booth_group_id
  ), booth_products as materialized (
    select booth_group_id,items from private.event_booth_existing_products(p_team_id,p_event_id,true,true)
  ), halls as (
    select l.event_day,h.id,h.name,v.id venue_id,v.name venue_name,m.id map_id,m.template_snapshot
    from locations l
    join public.halls h on (h.team_id,h.id)=(p_team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(p_team_id,h.venue_id)
    left join public.event_maps m on (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,h.id)
      and m.event_day is not distinct from l.event_day
    where h.archived_at is null and v.archived_at is null
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'day',h.event_day,'name',h.name,
    'venueId',h.venue_id,'venueName',h.venue_name,'mapId',h.map_id,'numbering',h.template_snapshot->'rules',
    'canAdd',v_can_manage and booths.items is not null and private.task_entry_day_open(p_team_id,p_event_id,h.event_day),
    'booths',coalesce(booths.items,'[]'::jsonb)) order by h.event_day,h.venue_name,h.name,h.id),'[]'::jsonb),
    v_can_manage and coalesce(bool_or(booths.items is not null and private.task_entry_day_open(p_team_id,p_event_id,h.event_day)),false)
  into v_halls,v_can_add
  from halls h
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',b.id,'code',b.normalized_booth_code,
      'prefix',u.value->>'prefix','number',u.value->'number','suffix',b.unit_suffix,'cellId',b.cell_key,
      'hasIndependentTasks',independent.booth_group_id is not null,'boothName',circle.booth_name,
      'existingProducts',coalesce(single_products.items,'[]'::jsonb),
      'boothInfoUrl',single_url.value,'boothURL',single_url.value,
      'catalogImages',private.activity_booth_catalog_images(b.team_id,b.event_id,b.id,null,n.image_paths))
      || case when n.version is not null then jsonb_build_object('note',private.task_entry_booth_note(n)) else '{}'::jsonb end
      || case when j.id is not null then jsonb_build_object('joinedBooth',jsonb_build_object(
        'id',j.id,'code',private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,other_half.normalized_booth_code,other_half.unit_suffix),'boothIds',jsonb_build_array(a.id,other_half.id),
        'boothCodes',jsonb_build_array(a.normalized_booth_code,other_half.normalized_booth_code),
        'hasTasks',combined.booth_group_id is not null,'boothName',joined_circle.booth_name,
        'existingProducts',coalesce(joined_products.items,'[]'::jsonb),
        'boothInfoUrl',joined_url.value,'boothURL',joined_url.value,
        'catalogImages',private.activity_booth_catalog_images(j.team_id,j.event_id,j.booth_a_id,j.id,j.image_paths))
        || case when j.version is not null then jsonb_build_object('note',private.joined_booth_note(j)) else '{}'::jsonb end)
        else '{}'::jsonb end
      order by u.value->>'prefix',(u.value->>'number')::bigint,b.unit_suffix,b.id) items
    from jsonb_array_elements(h.template_snapshot->'units') u(value)
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,h.map_id)
      and (b.cell_key,b.unit_suffix,b.normalized_booth_code)=(u.value->>'cellId',u.value->>'suffix',u.value->>'code')
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join private.demand_booth_details details on (details.team_id,details.event_id,details.event_booth_id)
      =(b.team_id,b.event_id,b.id)
    left join private.activity_booth_circles circle on (circle.team_id,circle.event_id,circle.event_booth_id)
      =(b.team_id,b.event_id,b.id) and circle.joined_booth_id is null
    left join booth_usage independent on independent.booth_group_id=b.id
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id)=(b.team_id,b.event_id,b.event_map_id)
      and (j.booth_a_id=b.id or j.booth_b_id=b.id)
    left join public.event_booths a on (a.team_id,a.event_id,a.id)=(j.team_id,j.event_id,j.booth_a_id)
    left join public.event_booths other_half on (other_half.team_id,other_half.event_id,other_half.id)=(j.team_id,j.event_id,j.booth_b_id)
    left join private.demand_joined_booth_details joined_details on (joined_details.team_id,joined_details.event_id,joined_details.joined_booth_id)
      =(j.team_id,j.event_id,j.id)
    left join private.activity_booth_circles joined_circle
      on (joined_circle.team_id,joined_circle.event_id,joined_circle.event_booth_id,joined_circle.joined_booth_id)
      =(j.team_id,j.event_id,j.booth_a_id,j.id)
    left join booth_products single_products on single_products.booth_group_id=b.id
    left join booth_products joined_products on joined_products.booth_group_id=j.id
    left join booth_usage combined on combined.booth_group_id=j.id
    cross join lateral (select private.effective_booth_info_url(b.info_url,b.info_url_cleared,details.booth_url) value) single_url
    cross join lateral (select private.effective_booth_info_url(j.info_url,j.info_url_cleared,joined_details.booth_url) value) joined_url
  ) booths on true;
  select coalesce(jsonb_agg(c.name order by c.name),'[]'::jsonb) into v_customers from (
    select distinct private.task_entry_customer_name(c.display_name) name from private.demand_customers c
    where c.team_id=p_team_id and (v_team_member and v_can_manage or exists(
      select 1 from private.task_booth_effective_requests r join private.field_task_locations l
        on (l.team_id,l.event_id,l.source_request_id)=(r.team_id,r.event_id,r.id)
      where (r.team_id,r.event_id,r.customer_id)=(p_team_id,p_event_id,c.id) and l.archived_at is null
        and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day)))
  ) c where c.name<>'';
  return jsonb_build_object('days',v_days,'halls',v_halls,'customers',v_customers,'canAdd',v_can_add);
end;
$$;

create function private.customer_portal_catalog_with_prices(p_team uuid,p_event uuid,p_days jsonb,p_include_prices boolean) returns jsonb
language sql stable set search_path='' as $$
  with locations as (
    select event_day,hall_id from private.event_map_halls where (team_id,event_id)=(p_team,p_event)
    union select event_day,hall_id from public.event_maps where (team_id,event_id)=(p_team,p_event)
  ), occupied as materialized (
    select distinct booth_group_id from private.field_task_locations where (team_id,event_id)=(p_team,p_event) and archived_at is null
  ), booth_products as materialized (
    select booth_group_id,items from private.event_booth_existing_products(p_team,p_event,p_include_prices,false)
  ), halls as (
    select h.id,h.name,v.name venue,l.event_day,m.id map_id,
      case when m.id is not null then jsonb_strip_nulls(jsonb_build_object('format',m.template_snapshot#>'{rules,format}',
        'numberWidth',m.template_snapshot#>'{rules,numberWidth}','splitNumbering',m.template_snapshot#>'{rules,splitNumbering}')) end numbering,
      coalesce(booths.items,'[]'::jsonb) booths,
      booths.items is not null and private.task_entry_day_open(p_team,p_event,l.event_day) can_add
    from locations l join public.halls h on (h.team_id,h.id)=(p_team,l.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(p_team,h.venue_id) and v.archived_at is null
    left join public.event_maps m on (m.team_id,m.event_id,m.hall_id)=(p_team,p_event,h.id) and m.event_day is not distinct from l.event_day
    left join lateral (
      select jsonb_agg(jsonb_build_object('id',b.id,'code',b.normalized_booth_code,'prefix',u->>'prefix','number',u->'number',
        'suffix',b.unit_suffix,'cellId',b.cell_key,'hasIndependentTasks',exists(select from occupied where booth_group_id=b.id),
        'existingProducts',coalesce(single_products.items,'[]'::jsonb),
        'boothName',c.booth_name,'boothInfoUrl',private.booth_group_info_url(p_team,p_event,b.id))
        || case when j.id is null then '{}'::jsonb else jsonb_build_object('joinedBooth',jsonb_build_object(
          'id',j.id,'code',private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,z.normalized_booth_code,z.unit_suffix),
          'boothIds',array[a.id,z.id],'boothCodes',array[a.normalized_booth_code,z.normalized_booth_code],
          'existingProducts',coalesce(joined_products.items,'[]'::jsonb),
          'hasTasks',exists(select from occupied where booth_group_id=j.id),'boothName',jc.booth_name,
          'boothInfoUrl',private.booth_group_info_url(p_team,p_event,j.id))) end
        order by u->>'prefix',(u->>'number')::bigint,b.unit_suffix,b.id) items
      from jsonb_array_elements(m.template_snapshot->'units') u
      join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team,p_event,m.id)
        and (b.cell_key,b.unit_suffix,b.normalized_booth_code)=(u->>'cellId',u->>'suffix',u->>'code')
      left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=(p_team,p_event,b.id) and c.joined_booth_id is null
      left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id)=(p_team,p_event,m.id) and b.id in (j.booth_a_id,j.booth_b_id)
      left join booth_products single_products on single_products.booth_group_id=b.id
      left join booth_products joined_products on joined_products.booth_group_id=j.id
      left join public.event_booths a on a.id=j.booth_a_id left join public.event_booths z on z.id=j.booth_b_id
      left join private.activity_booth_circles jc on (jc.team_id,jc.event_id,jc.joined_booth_id)=(p_team,p_event,j.id)
    ) booths on true
  )
  select jsonb_build_object('days',p_days,'canAdd',coalesce(bool_or(can_add),false),'halls',coalesce(jsonb_agg(
    jsonb_build_object('id',id,'day',event_day,'name',name,'venueName',venue,'mapId',map_id,'canAdd',can_add,'booths',booths)
    || case when numbering is null then '{}'::jsonb else jsonb_build_object('numbering',numbering) end
    order by event_day,venue,name,id),'[]'::jsonb)) from halls;
$$;
revoke all on function private.customer_portal_catalog_with_prices(uuid,uuid,jsonb,boolean) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_catalog(p_team uuid,p_event uuid,p_days jsonb) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.customer_portal_catalog_with_prices(p_team,p_event,p_days,true);
$$;
revoke all on function private.customer_portal_catalog(uuid,uuid,jsonb) from public, anon, authenticated, service_role;

create or replace function public.customer_portal_snapshot(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_allow_realtime boolean; v_cutoff_locked boolean; v_write_lock text; v_has_valid_name boolean;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb; v_chat_rooms jsonb;
begin
  if v_link.last_accessed_at is null or v_link.last_accessed_at<clock_timestamp()-interval '60 seconds'
    or not exists(select from private.customer_portal_events where link_id=v_link.id and event_kind='portal_accessed'
    and occurred_at>=clock_timestamp()-interval '5 minutes') then
    v_link:=private.customer_portal_lock_for_access(v_link);
    if v_link.last_accessed_at is null or v_link.last_accessed_at<clock_timestamp()-interval '60 seconds' then
      update private.customer_portal_links set last_accessed_at=clock_timestamp() where id=v_link.id and revoked_at is null;
    end if;
    if not exists(select from private.customer_portal_events where link_id=v_link.id and event_kind='portal_accessed'
      and occurred_at>=clock_timestamp()-interval '5 minutes') then
      perform private.customer_portal_audit(v_link,'portal_accessed',null,'{}');
    end if;
  end if;
  v_policy:=private.customer_portal_effective_field_policy(v_link);
  v_notice:=private.customer_portal_effective_notice(v_link);
  select * into strict v_event from public.events where (team_id,id)=(v_link.team_id,v_link.event_id);
  select display_name into strict v_customer from private.demand_customers where (team_id,id)=(v_link.team_id,v_link.customer_id);
  v_closed:=v_event.status in ('closed','archived');
  v_finalized:=exists(select from public.settlement_versions where (team_id,event_id)=(v_link.team_id,v_link.event_id) and status='finalized');
  v_allow_realtime:=private.customer_portal_effective_allow_realtime_import(v_link);
  v_cutoff_locked:=private.customer_portal_effective_cutoff_locked(v_link);
  v_write_lock:=case
    when v_closed then 'event_closed'
    when v_finalized then 'event_finalized'
    when v_cutoff_locked then 'cutoff_locked'
    when v_event.status in ('active','settling') and not v_allow_realtime then 'realtime_import_disabled'
  end;
  v_has_valid_name:=private.customer_portal_valid_customer_name(v_customer) is not null;
  v_edit:=v_link.access_mode='editable' and v_write_lock is null;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_days from public.event_days where (team_id,event_id)=(v_link.team_id,v_link.event_id);
  v_catalog_days:=case when v_days='[]'::jsonb then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id,v_link.event_id,day::date);

  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId',r.id,'kind',r.kind,'eventDay',r.event_day,'venueId',r.venue_id,
    'label',coalesce(r.custom_name,case r.kind when 'main' then '主聊天室' when 'day' then '当天聊天室' else v.name end),
    'permission',cp.permission,
    'canSend',(cp.permission='write' and v_has_valid_name and not v_closed)
  ) order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id),'[]'::jsonb)
  into v_chat_rooms
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id,r.event_id,r.id)=(v_link.team_id,v_link.event_id,cp.room_id)
  left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id);

  with customer_tasks as materialized (
    select t,r,l,q.item_name,q.quantity_requested,q.reference_unit_price_minor,q.max_unit_price_minor,q.priority,q.note
    from public.booth_tasks t join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where (t.team_id,t.event_id,q.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id) and t.archived_at is null
  ), settled_days as (
    select distinct (ct.l).event_day from customer_tasks ct
  ), settled_heads as materialized (
    select d.event_day,h.lines,h.created_at from settled_days d
    cross join lateral private.field_settlement_head(v_link.team_id,v_link.event_id,d.event_day) h
  ), settled_lines as materialized (
    select h.event_day,h.created_at,(line->>'taskId')::uuid task_id,(line->>'requestId')::uuid request_id,line
    from settled_heads h cross join lateral jsonb_array_elements(h.lines) as entries(line)
    where not (line ?| array['boothExpenseId','unallocatedItemId'])
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',(ct.t).id,'taskVersion',(ct.t).version::text,'requestId',(ct.r).id,'eventBoothId',(ct.l).booth_group_id,'eventMapId',coalesce((ct.l).map_id::text,''),
    'boothIsMapped',(ct.l).mapped_booth_id is not null,'eventDay',(ct.l).event_day,'venueName',v.name,'hallName',h.name,
    'boothCode',(ct.l).booth_code,'boothName',c.booth_name,'boothInfoUrl',case when (ct.l).mapped_booth_id is not null then
      private.booth_group_info_url((ct.l).team_id,(ct.l).event_id,(ct.l).booth_group_id) end,
    'sourceType',(ct.r).source_type,'externalOrderId',(ct.r).external_order_id,'externalItemId',(ct.r).external_item_id,
    'itemName',ct.item_name,'quantityRequested',ct.quantity_requested,'unitLabel',coalesce((ct.r).unit_label,'件'),
    'referenceUnitPriceMinor',ct.reference_unit_price_minor,'maxUnitPriceMinor',ct.max_unit_price_minor,'priority',ct.priority,'note',ct.note,
    'demandImages',private.customer_portal_task_demand_images(ct.t,v_link),
    'externalImages',private.customer_portal_images(ct.t,ct.r,ct.l),'executionStatus',(ct.t).execution_status,
    'resultStatus',case when sl.line is not null then sl.line->>'resultStatus' else (ct.t).result_status end,'provisional',(ct.t).provisional_result,
    'purchase',case when sl.line is not null then jsonb_build_object('quantity',(sl.line->>'quantity')::integer,
      'unitPriceMinor',(sl.line->>'unitPriceMinor')::bigint,'amountMinor',(sl.line->>'actualMinor')::bigint,
      'resultStatus',sl.line->>'resultStatus','recordedAt',coalesce(p.recorded_at,(sl.line->>'boughtAt')::timestamptz,sl.created_at))
    when p.id is not null then jsonb_build_object('quantity',coalesce(x.quantity,p.quantity),
      'unitPriceMinor',case when x.revision is not null then x.unit_price_minor else p.unit_price_minor end,
      'amountMinor',case when x.revision is not null then x.amount_minor else p.amount_minor end,
      'resultStatus',coalesce(x.result_status,p.result_status),'recordedAt',p.recorded_at) end,
    'pendingAllocation',exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts b on b.id=m.receipt_id
      where (b.team_id,b.event_id,m.task_id)=((ct.t).team_id,(ct.t).event_id,(ct.t).id) and m.active and m.quantity is null),
    'settlementFrozen',private.field_settlement_day_frozen((ct.t).team_id,(ct.t).event_id,(ct.l).event_day),
    'settlementLocationLocked',private.field_settlement_pending_arrival((ct.t).team_id,(ct.t).event_id,(ct.t).id,(ct.l).event_day),
    'locked',reason.value is not null,'lockReason',reason.value,
    'priorityLocked',reason.value is not null or ((ct.r).customer_demand_id is not null
      and private.customer_portal_demand_priority_locked(v_link,(ct.r).customer_demand_id)))
    || case when (ct.l).joined_booth_id is null then '{}'::jsonb else jsonb_build_object('joinedBoothIds',(ct.l).joined_booth_ids,
      'joinedBoothCodes',(ct.l).joined_booth_codes) end order by (ct.l).event_day,h.name,(ct.l).booth_code,(ct.t).id),'[]'::jsonb) into v_tasks
  from customer_tasks ct
  join public.halls h on (h.team_id,h.id)=((ct.l).team_id,(ct.l).hall_id) join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
  left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=((ct.l).team_id,(ct.l).event_id,(ct.l).mapped_booth_id)
    and c.joined_booth_id is not distinct from (ct.l).joined_booth_id
  left join private.field_latest_purchases(v_link.team_id,v_link.event_id) p on p.task_id=(ct.t).id
  left join settled_lines sl on sl.event_day is not distinct from (ct.l).event_day and sl.task_id=(ct.t).id and sl.request_id=(ct.r).id
  left join lateral (select e.* from private.field_reconciliation_entries e where
    (e.team_id,e.event_id,e.task_id,e.purchase_record_id)=((ct.t).team_id,(ct.t).event_id,(ct.t).id,p.id) and e.action='confirm'
    order by e.revision desc limit 1) x on true
  cross join lateral (select private.customer_portal_task_lock_reason((ct.t).team_id,(ct.t).event_id,ct.t,(ct.l).event_day) value) reason;

  return jsonb_build_object('portal',jsonb_build_object('chatImagesSupported',true,'linkId',v_link.id,'eventName',v_event.name,
    'eventStatus',case when v_event.status='settling' then 'active' else v_event.status end,
    'eventClosed',v_closed,'eventFinalized',v_finalized,'customerName',v_customer,'accessMode',v_link.access_mode,'effectiveCanEdit',v_edit,
    'allowRealtimeImport',v_allow_realtime,'cutoffLocked',v_cutoff_locked,'writeLockReason',v_write_lock,
    'hasValidCustomerName',v_has_valid_name,'chatRooms',v_chat_rooms,
    'priorityMode',v_event.priority_mode,'allowedPriorities',private.customer_portal_effective_allowed_priorities(v_event.priority_mode,v_policy),
    'fieldPolicy',v_policy,'notice',v_notice,
    'expiresAt',v_link.expires_at,'tokenHint',v_link.token_hint,'revision',v_event.last_revision::text,'days',v_days,'frozenDays',v_frozen),
    'tasks',v_tasks,'catalog',case when v_edit and coalesce((v_policy->>'allowAdd')::boolean,true) then
      private.customer_portal_catalog_with_prices(v_link.team_id,v_link.event_id,v_catalog_days,
        coalesce((v_policy->>'referenceUnitPriceMinor') is distinct from 'hidden',true)) end);
end $$;
grant execute on function public.customer_portal_snapshot(text) to anon, authenticated;

notify pgrst, 'reload schema';
commit;
