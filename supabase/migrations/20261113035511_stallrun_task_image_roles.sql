-- Assign task image references to the booth catalog or to the individual product.
-- Original import payloads and private Storage objects remain intact.
begin;

alter table public.booth_tasks add column field_product_images jsonb
  check (field_product_images is null or (jsonb_typeof(field_product_images)='array'
    and jsonb_array_length(field_product_images)<=10));

-- Browser task rows stay readable, but picture references are projected through
-- their role- and day-scoped RPCs instead of raw columns on moved tasks.
revoke select on public.booth_tasks from authenticated;
grant select (id,team_id,event_id,source_request_id,event_booth_id,assigned_to,execution_status,result_status,
  exception_flags,version,updated_at,provisional_result,field_location_day,field_location_code,
  field_location_hall_id,archived_at,field_joined_booth_id) on public.booth_tasks to authenticated;

create table private.activity_booth_catalog_exclusions (
  team_id uuid not null,
  event_id uuid not null,
  event_booth_id uuid not null,
  joined_booth_id uuid,
  image_refs jsonb not null check (jsonb_typeof(image_refs)='array'),
  booth_group_id uuid generated always as (coalesce(joined_booth_id,event_booth_id)) stored,
  primary key (team_id,event_id,booth_group_id),
  unique nulls not distinct (team_id,event_id,event_booth_id,joined_booth_id),
  foreign key (team_id,event_id,event_booth_id) references public.event_booths(team_id,event_id,id),
  foreign key (team_id,event_id,joined_booth_id,event_booth_id)
    references private.task_joined_booths(team_id,event_id,id,booth_a_id)
);
alter table private.activity_booth_catalog_exclusions enable row level security;
revoke all on private.activity_booth_catalog_exclusions from public,anon,authenticated,service_role;

create function private.task_product_images(p_task public.booth_tasks,p_request public.source_requests) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select private.field_demand_image_projection(
    case when p_request.customer_demand_id is not null then p_request.request_images else '[]'::jsonb end,
    coalesce(p_task.field_product_images,case when p_request.customer_demand_id is not null
      then p_task.field_request_images else '[]'::jsonb end));
$$;

-- Legacy request attachments remain in their original activity booth, even when
-- an individual product is moved. These two sources are folded into one catalog.
create function private.activity_booth_catalog_images(
  p_team uuid,p_event uuid,p_booth uuid,p_joined uuid,p_booth_paths jsonb
) returns jsonb
language sql stable security invoker set search_path='' as $$
  with candidates as (
    select image,1 as source,'' as owner,position
    from jsonb_array_elements(private.field_demand_image_projection('[]'::jsonb,coalesce(p_booth_paths,'[]'::jsonb)))
      with ordinality as i(image,position)
    union all
    select image,2,'',position from private.demand_booth_details d
    cross join lateral jsonb_array_elements(d.images) with ordinality as i(image,position)
    where (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,p_booth) and p_joined is null
    union all
    select image,3,t.id::text,position from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    cross join lateral jsonb_array_elements(private.field_demand_image_projection(r.request_images,t.field_request_images))
      with ordinality as i(image,position)
    where (t.team_id,t.event_id,t.event_booth_id)=(p_team,p_event,p_booth)
      and r.customer_demand_id is null and r.joined_booth_id is not distinct from p_joined
  ), distinct_images as (
    select distinct on (ref) image,source,owner,position
    from candidates c cross join lateral (select coalesce(c.image->>'path',c.image->>'url') as ref) image_ref
    where ref is not null and not exists(
      select 1 from private.activity_booth_catalog_exclusions e
      where (e.team_id,e.event_id,e.event_booth_id)=(p_team,p_event,p_booth)
        and e.joined_booth_id is not distinct from p_joined and e.image_refs ? ref)
    order by ref,source,owner,position
  )
  select coalesce(jsonb_agg(image order by source,owner,position),'[]'::jsonb) from distinct_images;
$$;

-- Preserve the old task entry storage paths. Legacy catalog URLs and old
-- task-path files can be retained or hidden, but cannot be attached to another booth.
create function private.edit_activity_booth_catalog(
  p_team uuid,p_event uuid,p_booth uuid,p_joined uuid,p_actor uuid,p_images jsonb,p_current_paths jsonb
) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_current jsonb;
  v_hidden jsonb;
  v_path text;
  v_paths jsonb:='[]'::jsonb;
begin
  if jsonb_typeof(p_images) is distinct from 'array'
    or exists(select 1 from jsonb_array_elements(p_images) i where jsonb_typeof(i)<>'string')
    or (select count(distinct value) from jsonb_array_elements_text(p_images))<>jsonb_array_length(p_images) then
    raise exception 'Provide distinct catalog images.' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(coalesce(i->>'path',i->>'url')),'[]'::jsonb) into v_current
  from jsonb_array_elements(private.activity_booth_catalog_images(p_team,p_event,p_booth,p_joined,p_current_paths)) i;
  for v_path in select value from jsonb_array_elements_text(p_images) loop
    if not (v_current ? v_path) then
      perform private.task_entry_images(jsonb_build_array(v_path),p_team,p_event,p_booth,'note',p_actor);
    end if;
    if v_current ? v_path and not (coalesce(p_current_paths,'[]'::jsonb) ? v_path) then continue; end if;
    v_paths:=v_paths||to_jsonb(v_path);
  end loop;
  if jsonb_array_length(v_paths)>10 then
    raise exception 'Up to ten uploaded catalog images are allowed per booth.' using errcode='22023';
  end if;
  select coalesce(jsonb_agg(distinct value),'[]'::jsonb) into v_hidden from (
    select value from jsonb_array_elements_text(v_current)
      where not (p_images ? value) and not (coalesce(p_current_paths,'[]'::jsonb) ? value)
    union all
    select value from private.activity_booth_catalog_exclusions e cross join lateral jsonb_array_elements_text(e.image_refs)
      where (e.team_id,e.event_id,e.event_booth_id)=(p_team,p_event,p_booth)
        and e.joined_booth_id is not distinct from p_joined and not (p_images ? value)
  ) exclusions;
  if v_hidden<>'[]'::jsonb then
    insert into private.activity_booth_catalog_exclusions(team_id,event_id,event_booth_id,joined_booth_id,image_refs)
      values(p_team,p_event,p_booth,p_joined,v_hidden)
      on conflict (team_id,event_id,event_booth_id,joined_booth_id) do update set image_refs=excluded.image_refs;
  end if;
  return v_paths;
end;
$$;
create function private.validate_task_product_images(
  p_images jsonb,p_task public.booth_tasks,p_request public.source_requests,p_actor uuid
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_current jsonb;
begin
  if jsonb_typeof(p_images) is distinct from 'array' then
    raise exception 'Provide a list of product images.' using errcode='22023';
  end if;
  if p_request.customer_demand_id is null
    and exists(select 1 from jsonb_array_elements_text(p_images) i(value) where p_task.field_request_images ? i.value) then
    raise exception 'An existing catalog image cannot be assigned to a product.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(coalesce(i->>'path',i->>'url')),'[]'::jsonb) into v_current
    from jsonb_array_elements(private.task_product_images(p_task,p_request)) i;
  return private.task_booth_edit_images(p_images,v_current,p_task.team_id,p_task.event_id,null,p_task.id,p_actor);
end;
$$;
revoke all on function private.task_product_images(public.booth_tasks,public.source_requests),
  private.validate_task_product_images(jsonb,public.booth_tasks,public.source_requests,uuid),
  private.activity_booth_catalog_images(uuid,uuid,uuid,uuid,jsonb),
  private.edit_activity_booth_catalog(uuid,uuid,uuid,uuid,uuid,jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function private.task_booth_edit(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_command constant text:='task_booth_edit';
  v_hash text;
  v_previous public.operation_receipts%rowtype;
  v_event_revision text;
  v_booth_id uuid;
  v_location private.field_task_locations%rowtype;
  v_booth_name text;
  v_previous_name text;
  v_note jsonb;
  v_note_text text;
  v_note_images jsonb;
  v_old_note_text text;
  v_old_note_images jsonb;
  v_items jsonb:=coalesce(p_command->'items','[]'::jsonb);
  v_item jsonb;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_before private.task_booth_effective_requests%rowtype;
  v_after private.task_booth_effective_requests%rowtype;
  v_customer_name text;
  v_images jsonb;
  v_product_images jsonb;
  v_old_images jsonb;
  v_groups uuid[]:='{}';
  v_task_ids uuid[]:='{}';
  v_changes jsonb:='[]'::jsonb;
  v_shared boolean:=false;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>262144
    or (p_command-array['boothId','expectedEventRevision','boothName','boothNote','catalogImages','items'])<>'{}'::jsonb
    or jsonb_typeof(p_command->'boothId') is distinct from 'string'
    or jsonb_typeof(p_command->'expectedEventRevision') is distinct from 'string'
    or p_command->>'expectedEventRevision' !~ '^[0-9]{1,19}$'
    or jsonb_typeof(v_items) is distinct from 'array' then
    raise exception 'Provide the booth and its current activity revision.' using errcode='22023';
  end if;
  if jsonb_array_length(v_items)>200
    or (select count(distinct value->>'taskId') from jsonb_array_elements(v_items))<>jsonb_array_length(v_items)
    or (jsonb_array_length(v_items)=0 and not (p_command ?| array['boothName','boothNote','catalogImages'])) then
    raise exception 'Provide distinct edited task items or booth details.' using errcode='22023';
  end if;
  v_booth_id:=(p_command->>'boothId')::uuid;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  v_hash:=encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_previous from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_previous.actor_id,v_previous.command_type,v_previous.payload_hash) is distinct from (v_actor,v_command,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_previous.response;
  end if;
  select last_revision::text into strict v_event_revision from public.events e
    where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event_revision is distinct from p_command->>'expectedEventRevision' then
    raise exception 'The activity changed. Refresh the booth before saving.' using errcode='40001';
  end if;
  select l.* into v_location from private.field_task_locations l
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth_id)
      and l.archived_at is null and l.mapped_booth_id is not null
    order by l.task_id limit 1;
  if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_location.event_day) then
    raise exception 'The selected booth is unavailable.' using errcode='42501';
  end if;
  if not private.task_entry_day_open(p_team_id,p_event_id,v_location.event_day) then
    raise exception 'This activity day no longer accepts task edits.' using errcode='23514';
  end if;
  if p_command ? 'boothName' then
    if p_command->'boothName'<>'null'::jsonb then
      v_booth_name:=private.demand_text(p_command->'boothName',1,200,'booth circle name');
      if private.task_entry_customer_name(v_booth_name)='' then
        raise exception 'Enter a booth circle name or clear it.' using errcode='22023';
      end if;
    end if;
    select c.booth_name into v_previous_name from private.activity_booth_circles c
      where (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,v_location.mapped_booth_id)
        and c.joined_booth_id is not distinct from v_location.joined_booth_id;
    if v_booth_name collate "C" is distinct from v_previous_name then
      if v_booth_name is null then
        delete from private.activity_booth_circles c
          where (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,v_location.mapped_booth_id)
            and c.joined_booth_id is not distinct from v_location.joined_booth_id;
      else
        insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
          values(p_team_id,p_event_id,v_location.mapped_booth_id,v_location.joined_booth_id,v_booth_name)
          on conflict (team_id,event_id,event_booth_id,joined_booth_id) do update set booth_name=excluded.booth_name;
      end if;
      v_shared:=true;
    end if;
  end if;
  if p_command ?| array['boothNote','catalogImages'] then
    v_note:=p_command->'boothNote';
    if p_command ? 'boothNote' and (jsonb_typeof(v_note) is distinct from 'object'
      or (v_note-array['text','images'])<>'{}'::jsonb or not (v_note ? 'text')
      or (p_command ? 'catalogImages' and v_note ? 'images')) then
      raise exception 'Provide booth note text and one list of catalog images.' using errcode='22023';
    end if;
    if v_location.joined_booth_id is null then
      select n.note,n.image_paths into v_old_note_text,v_old_note_images from private.booth_task_notes n
        where (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,v_location.mapped_booth_id);
    else
      select j.note,j.image_paths into strict v_old_note_text,v_old_note_images from private.task_joined_booths j
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_location.joined_booth_id);
    end if;
    v_note_text:=case when p_command ? 'boothNote' then private.demand_text(v_note->'text',0,2000,'customer booth note')
      else coalesce(v_old_note_text,'') end;
    v_note_images:=coalesce(v_old_note_images,'[]'::jsonb);
    if p_command ? 'catalogImages' then
      v_note_images:=private.edit_activity_booth_catalog(p_team_id,p_event_id,v_location.mapped_booth_id,
        v_location.joined_booth_id,v_actor,p_command->'catalogImages',v_note_images);
      v_shared:=true;
    elsif v_note ? 'images' then
      v_note_images:=private.task_booth_edit_images(v_note->'images',v_old_note_images,p_team_id,p_event_id,v_location.mapped_booth_id,null,v_actor);
    end if;
    if (v_note_text,v_note_images) is distinct from (coalesce(v_old_note_text,''),coalesce(v_old_note_images,'[]'::jsonb)) then
      if v_location.joined_booth_id is null then
        insert into private.booth_task_notes as current_note(team_id,event_id,event_booth_id,note,image_paths,version)
          values(p_team_id,p_event_id,v_location.mapped_booth_id,v_note_text,v_note_images,1)
          on conflict (team_id,event_id,event_booth_id) do update
            set note=excluded.note,image_paths=excluded.image_paths,version=current_note.version+1;
      else
        update private.task_joined_booths j set note=v_note_text,image_paths=v_note_images,version=coalesce(j.version,0)+1
          where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_location.joined_booth_id);
      end if;
      v_shared:=true;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(v_items) order by value->>'taskId' loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or (v_item-array['taskId','version','customerName','itemName','quantityRequested','referenceUnitPriceMinor',
        'maxUnitPriceMinor','priority','note','images','productImages'])<>'{}'::jsonb
      or (v_item ?& array['images','productImages'])
      or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or jsonb_typeof(v_item->'version') is distinct from 'string' then
      raise exception 'Provide each edited task and its current version.' using errcode='22023';
    end if;
    select t.* into v_task from public.booth_tasks t
      join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(v_item->>'taskId')::uuid)
        and l.booth_group_id=v_booth_id and l.archived_at is null;
    if not found then raise exception 'The edited task does not belong to this booth.' using errcode='42501'; end if;
    if v_task.version::text is distinct from v_item->>'version' then
      raise exception 'The task changed. Refresh the booth before saving.' using errcode='40001';
    end if;
    select * into strict v_request from public.source_requests r
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
    select * into strict v_before from private.task_booth_effective_requests r
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
    v_after:=v_before;
    if v_item ? 'customerName' then
      v_customer_name:=private.task_entry_customer_name(private.demand_text(v_item->'customerName',1,200,'customer name'));
      if v_customer_name='' then raise exception 'Enter the customer name.' using errcode='22023'; end if;
      if not exists(select 1 from private.demand_customers c where (c.team_id,c.id)=(p_team_id,v_before.customer_id)
        and c.display_name=v_customer_name) then
        v_after.customer_id:=private.task_booth_edit_customer(p_team_id,v_customer_name);
      end if;
    end if;
    if v_item ? 'itemName' then
      v_after.item_name:=private.task_entry_customer_name(private.demand_text(v_item->'itemName',1,300,'item name'));
      if v_after.item_name='' then raise exception 'Enter the product name.' using errcode='22023'; end if;
    end if;
    if v_item ? 'quantityRequested' then
      v_after.quantity_requested:=private.field_integer(v_item->'quantityRequested',0,1000000);
    end if;
    if v_item ? 'referenceUnitPriceMinor' then
      v_after.has_reference_price:=true;
      v_after.reference_unit_price_minor:=case when v_item->'referenceUnitPriceMinor'<>'null'::jsonb
        then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end;
    end if;
    if v_item ? 'maxUnitPriceMinor' then
      v_after.max_unit_price_minor:=case when v_item->'maxUnitPriceMinor'<>'null'::jsonb
        then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end;
    end if;
    if v_item ? 'priority' then
      v_after.priority:=v_item->>'priority';
      if v_after.priority is null or v_after.priority not in ('high','normal','low') then
        raise exception 'Choose a valid task priority.' using errcode='22023';
      end if;
    end if;
    if (v_after.customer_id,v_after.item_name,v_after.quantity_requested,v_after.has_reference_price,
      v_after.reference_unit_price_minor,v_after.max_unit_price_minor,v_after.priority) is distinct from
      (v_before.customer_id,v_before.item_name,v_before.quantity_requested,v_before.has_reference_price,
      v_before.reference_unit_price_minor,v_before.max_unit_price_minor,v_before.priority)
      and (v_task.execution_status='done' or exists(select 1 from public.purchase_records p
        where (p.team_id,p.event_id,p.task_id)=(p_team_id,p_event_id,v_task.id))
        or private.field_settlement_pending_arrival(p_team_id,p_event_id,v_task.id,v_location.event_day)) then
      raise exception 'Purchased task demand values cannot be changed.' using errcode='23514';
    end if;
    if v_request.customer_demand_id is not null and (v_after.customer_id,v_after.priority) is distinct from
      (v_before.customer_id,v_before.priority) then
      v_groups:=array_append(v_groups,v_request.customer_demand_id);
    end if;
    if v_item ? 'note' then
      v_after.note:=case when v_item->'note'<>'null'::jsonb then
        nullif(private.demand_text(v_item->'note',0,2000,'customer booth note'),'') end;
    end if;
    v_images:=v_task.field_request_images;
    v_product_images:=v_task.field_product_images;
    if v_item ? 'productImages' or (v_item ? 'images' and v_request.customer_demand_id is not null) then
      v_product_images:=private.validate_task_product_images(coalesce(v_item->'productImages',v_item->'images'),
        v_task,v_request,v_actor);
    elsif v_item ? 'images' then
      if (v_task.event_booth_id,v_request.joined_booth_id) is distinct from
        (v_location.mapped_booth_id,v_location.joined_booth_id)
        or exists(select 1 from jsonb_array_elements_text(v_task.field_product_images) i(value) where v_item->'images' ? i.value) then
        raise exception 'Edit the catalog at the original activity booth.' using errcode='42501';
      end if;
      select coalesce(jsonb_agg(coalesce(i->>'path',i->>'url')),'[]'::jsonb) into v_old_images
        from jsonb_array_elements(private.field_demand_image_projection(v_request.request_images,v_task.field_request_images)) i;
      v_images:=private.task_booth_edit_images(v_item->'images',v_old_images,p_team_id,p_event_id,null,v_task.id,v_actor);
    end if;
    if v_after is distinct from v_before then
      insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,
        has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
      values(p_team_id,p_event_id,v_task.source_request_id,v_after.customer_id,v_after.item_name,v_after.quantity_requested,
        v_after.has_reference_price,v_after.reference_unit_price_minor,v_after.max_unit_price_minor,v_after.priority,v_after.note)
      on conflict (team_id,event_id,source_request_id) do update set
        customer_id=excluded.customer_id,item_name=excluded.item_name,quantity_requested=excluded.quantity_requested,
        has_reference_price=excluded.has_reference_price,reference_unit_price_minor=excluded.reference_unit_price_minor,
        max_unit_price_minor=excluded.max_unit_price_minor,priority=excluded.priority,note=excluded.note;
    end if;
    if v_after is distinct from v_before or (v_images,v_product_images) is distinct from
      (v_task.field_request_images,v_task.field_product_images) then
      update public.booth_tasks t set version=version+1,updated_at=clock_timestamp(),
        field_request_images=v_images,field_product_images=v_product_images
        where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_task.id);
      v_task_ids:=array_append(v_task_ids,v_task.id);
      v_changes:=v_changes||jsonb_build_array(jsonb_build_object(
        'entity','booth_task','entityId',v_task.id,'taskId',v_task.id,'action','upsert',
        'eventDay',v_location.event_day,'boothCode',v_location.booth_code,'taskLabel',v_after.item_name,
        'changedFields',(select jsonb_agg(key order by key) from jsonb_object_keys(v_item-array['taskId','version']) key)));
    end if;
  end loop;

  if exists(
    select 1 from private.field_task_locations l
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(l.team_id,l.event_id,l.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth_id) and l.archived_at is null
      and r.customer_demand_id=any(v_groups)
    group by r.customer_demand_id having count(distinct (effective.customer_id,effective.priority))>1
  ) then
    raise exception 'Update the customer and priority together for this booth demand group.' using errcode='23514';
  end if;
  if v_shared then
    v_changes:=v_changes||coalesce((select jsonb_agg(jsonb_build_object(
      'entity','booth_task','entityId',l.task_id,'taskId',l.task_id,'action','upsert',
      'eventDay',l.event_day,'boothCode',l.booth_code,'taskLabel',r.item_name) order by l.task_id)
      from private.field_task_locations l
      join private.task_booth_effective_requests r on (r.team_id,r.event_id,r.id)=(l.team_id,l.event_id,l.source_request_id)
      where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth_id)
        and l.archived_at is null and not (l.task_id=any(v_task_ids))), '[]'::jsonb);
  end if;
  if v_changes='[]'::jsonb then
    return jsonb_build_object('revision',v_event_revision,'taskIds','[]'::jsonb);
  end if;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command,v_changes) returning revision into v_revision;
  v_response:=jsonb_build_object('revision',v_revision::text,'taskIds',to_jsonb(v_task_ids));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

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
      'catalogImages',private.activity_booth_catalog_images(b.team_id,b.event_id,b.id,null,n.image_paths))
      || case when n.version is not null then jsonb_build_object('note',private.task_entry_booth_note(n)) else '{}'::jsonb end
      || case when j.id is not null then jsonb_build_object('joinedBooth',jsonb_build_object(
        'id',j.id,'code',a.normalized_booth_code||'b','boothIds',jsonb_build_array(a.id,other_half.id),
        'boothCodes',jsonb_build_array(a.normalized_booth_code,other_half.normalized_booth_code),
        'hasTasks',combined.booth_group_id is not null,'boothName',joined_circle.booth_name,
        'catalogImages',private.activity_booth_catalog_images(j.team_id,j.event_id,j.booth_a_id,j.id,j.image_paths))
        || case when j.version is not null then jsonb_build_object('note',private.joined_booth_note(j)) else '{}'::jsonb end)
        else '{}'::jsonb end
      order by u.value->>'prefix',(u.value->>'number')::bigint,b.unit_suffix,b.id) items
    from jsonb_array_elements(h.template_snapshot->'units') u(value)
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,h.map_id)
      and (b.cell_key,b.unit_suffix,b.normalized_booth_code)=(u.value->>'cellId',u.value->>'suffix',u.value->>'code')
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join private.activity_booth_circles circle on (circle.team_id,circle.event_id,circle.event_booth_id)
      =(b.team_id,b.event_id,b.id) and circle.joined_booth_id is null
    left join booth_usage independent on independent.booth_group_id=b.id
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id)=(b.team_id,b.event_id,b.event_map_id)
      and ((b.unit_suffix='a' and j.booth_a_id=b.id) or (b.unit_suffix='b' and j.booth_b_id=b.id))
    left join public.event_booths a on (a.team_id,a.event_id,a.id)=(j.team_id,j.event_id,j.booth_a_id)
    left join public.event_booths other_half on (other_half.team_id,other_half.event_id,other_half.id)=(j.team_id,j.event_id,j.booth_b_id)
    left join private.activity_booth_circles joined_circle
      on (joined_circle.team_id,joined_circle.event_id,joined_circle.event_booth_id,joined_circle.joined_booth_id)
      =(j.team_id,j.event_id,j.booth_a_id,j.id)
    left join booth_usage combined on combined.booth_group_id=j.id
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
      'boothCode',l.booth_code,'boothName',circle.booth_name,'sourceSystem',coalesce(c.source_system,r.source_system),'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',effective.item_name,'quantityRequested',effective.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',effective.max_unit_price_minor,'priority',effective.priority,'note',effective.note,
      'requestImage',case when r.customer_demand_id is not null then private.task_product_images(t,r)
        when private.can_operate_event_day(l.team_id,l.event_id,v_user,private.event_booth_day(l.team_id,l.event_id,l.source_booth_id))
        then private.field_demand_image_projection(r.request_images,t.field_request_images) else '[]'::jsonb end,
      'productImages',private.task_product_images(t,r),
      'catalogImages',private.activity_booth_catalog_images(l.team_id,l.event_id,l.mapped_booth_id,l.joined_booth_id,
        case when l.joined_booth_id is not null then joined_note.image_paths else booth_note.image_paths end),
      'boothPhoto',null,
      'boothCustomerNote',n.note,'boothImage',case when private.can_operate_event_day(l.team_id,l.event_id,v_user,
        private.event_booth_day(l.team_id,l.event_id,l.source_booth_id)) then coalesce(d.images,'[]'::jsonb) else '[]'::jsonb end,'boothURL',d.booth_url,
      'assignedTo',null,'executionStatus',t.execution_status,'resultStatus',t.result_status)
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId',r.customer_demand_id) else '{}'::jsonb end
      || case when effective.has_reference_price then jsonb_build_object('referenceUnitPriceMinor',effective.reference_unit_price_minor)
        else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds',l.joined_booth_ids,'joinedBoothCodes',l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote',private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote',private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.halls h on (h.team_id,h.id)=(l.team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(l.team_id,l.event_id,l.source_booth_id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(l.team_id,l.event_id,l.source_booth_id,r.customer_id)
    left join private.activity_booth_circles circle
      on (circle.team_id,circle.event_id,circle.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    left join private.task_joined_booths joined_note on (joined_note.team_id,joined_note.event_id,joined_note.id)
      =(l.team_id,l.event_id,l.joined_booth_id)
    left join private.booth_task_notes booth_note on (booth_note.team_id,booth_note.event_id,booth_note.event_booth_id)
      =(l.team_id,l.event_id,l.mapped_booth_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
      and l.archived_at is null
      and private.can_operate_event_day(t.team_id,t.event_id,v_user,l.event_day)
    order by t.id limit 100;
end;
$$;

create or replace function private.field_demand_image_allowed(p_path text,p_write boolean) returns boolean
language sql stable security definer set search_path='' as $$
  with staged as (select private.task_entry_image_path(p_path) parts),
  task_path as (select private.field_demand_image_path(p_path) parts)
  select case
    when p_write and (select parts from staged) is not null then exists(
      select 1 from staged
      join public.event_booths b on b.team_id::text=parts[1] and b.event_id::text=parts[2] and b.id::text=parts[3]
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
      join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
      where parts[5]=(select auth.uid())::text and private.my_event_day_operation(b.team_id,b.event_id,m.event_day)
        and private.can_manage_event(b.team_id,b.event_id) and private.task_entry_day_open(b.team_id,b.event_id,m.event_day)
        and private.task_entry_current_booth(b,m))
    when not p_write and (select parts[4] from staged)='note' then exists(
      select 1 from staged
      join private.booth_task_notes n on n.team_id::text=parts[1] and n.event_id::text=parts[2] and n.event_booth_id::text=parts[3]
      where n.image_paths ? p_path
        and private.my_event_day_operation(n.team_id,n.event_id,private.event_booth_day(n.team_id,n.event_id,n.event_booth_id)))
      or exists(select 1 from staged
        join private.task_joined_booths j on j.team_id::text=parts[1] and j.event_id::text=parts[2] and j.booth_a_id::text=parts[3]
        where j.image_paths ? p_path
          and private.my_event_day_operation(j.team_id,j.event_id,private.event_booth_day(j.team_id,j.event_id,j.booth_a_id)))
    when p_write then exists(select 1 from task_path
      join private.field_task_locations l on l.team_id::text=parts[1] and l.event_id::text=parts[2] and l.task_id::text=parts[3]
      where l.archived_at is null and parts[4]=(select auth.uid())::text
        and private.my_event_day_operation(l.team_id,l.event_id,l.event_day))
    else exists(select 1 from task_path
      join public.booth_tasks t on t.id::text=parts[3] and t.team_id::text=parts[1] and t.event_id::text=parts[2]
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      left join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (l.archived_at is null and l.task_id is not null
        and private.my_event_day_operation(l.team_id,l.event_id,l.event_day)
        and coalesce(t.field_product_images,case when r.customer_demand_id is not null then t.field_request_images end) ? p_path)
      or (r.customer_demand_id is null and t.field_request_images ? p_path
        and private.my_event_day_operation(t.team_id,t.event_id,private.event_booth_day(t.team_id,t.event_id,t.event_booth_id))
        and not exists(select 1 from private.activity_booth_catalog_exclusions e
          where (e.team_id,e.event_id,e.event_booth_id)=(t.team_id,t.event_id,t.event_booth_id)
            and e.joined_booth_id is not distinct from r.joined_booth_id and e.image_refs ? p_path)))
  end;
$$;

create or replace function private.field_task_location_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_previous public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_task public.booth_tasks%rowtype;
  v_before private.field_task_locations%rowtype;
  v_after private.field_task_locations%rowtype;
  v_target_day date;
  v_target_hall uuid;
  v_target_code text;
  v_explicit_day date;
  v_explicit_hall uuid;
  v_explicit_code text;
  v_target_joined_id uuid;
  v_item jsonb;
  v_request public.source_requests%rowtype;
  v_original_images jsonb;
  v_product_images boolean;
  v_current_images jsonb;
  v_images jsonb;
  v_image text;
  v_path text[];
  v_changes jsonb := '[]'::jsonb;
  v_change jsonb;
  v_revision bigint;
  v_response jsonb;
  v_count integer;
  v_reminder_change text;
  v_reminder_due timestamptz;
  v_reminder_fits boolean;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('relocate','remove','images')
    or jsonb_typeof(p_command->'items') is distinct from 'array' or octet_length(p_command::text)>32768 then
    raise exception 'Invalid task correction.' using errcode='22023';
  end if;
  v_count := jsonb_array_length(p_command->'items');
  if v_count not between 1 and 100 or (select count(distinct item->>'taskId') from jsonb_array_elements(p_command->'items') item)<>v_count
    or (p_command ?& array['requestImages','productImages'])
    or (v_type='remove' and p_command ?| array['targetDay','boothCode','targetBoothId','requestImages','productImages'])
    or (v_type='images' and (not (p_command ?| array['requestImages','productImages']) or p_command ?| array['targetDay','boothCode','targetBoothId']))
    or (v_type='relocate' and not (p_command ?| array['targetDay','boothCode','targetBoothId','requestImages','productImages'])) then
    raise exception 'Choose tasks and specify a valid correction.' using errcode='22023';
  end if;
  if p_command ? 'targetDay' then
    if jsonb_typeof(p_command->'targetDay') not in ('string','null')
      or (p_command->>'targetDay' is not null and p_command->>'targetDay' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Choose an activity day.' using errcode='22023';
    end if;
    v_explicit_day := (p_command->>'targetDay')::date;
  end if;
  if p_command ? 'boothCode' then
    v_explicit_code := translate(private.demand_location_key(private.demand_text(p_command->'boothCode',1,80,'booth code')),'－‐‑‒–—―−','--------');
    if v_explicit_code='' or v_explicit_code ~ '[[:cntrl:]]' then
      raise exception 'Enter a booth code.' using errcode='22023';
    end if;
  end if;
  if p_command ?| array['requestImages','productImages'] then
    v_images := coalesce(p_command->'productImages',p_command->'requestImages');
    if v_count<>1 or jsonb_typeof(v_images) is distinct from 'array' then
      raise exception 'Edit images for one task at a time.' using errcode='22023';
    end if;
    if jsonb_array_length(v_images)>10 or exists (select 1 from jsonb_array_elements(v_images) i where jsonb_typeof(i)<>'string')
      or (select count(distinct value) from jsonb_array_elements_text(v_images))<>jsonb_array_length(v_images) then
      raise exception 'Up to ten distinct task images are supported.' using errcode='22023';
    end if;
  end if;
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor) and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor) and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;

  v_command_type := 'field_task_'||v_type;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_previous from public.operation_receipts r where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_previous.actor_id,v_previous.command_type,v_previous.payload_hash) is distinct from (v_actor,v_command_type,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_previous.response;
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event.status in ('closed','archived') or exists(select 1 from public.settlement_versions s where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized') then
    raise exception 'The activity has already closed or settled.' using errcode='23514';
  end if;
  if p_command ? 'targetDay' then
    if (v_explicit_day is not null and not exists(select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,v_explicit_day)))
      or (v_explicit_day is null and exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id))) then
      raise exception 'Choose an existing activity day.' using errcode='22023';
    end if;
  end if;
  if p_command ? 'targetBoothId' then
    select m.event_day,m.hall_id,b.normalized_booth_code into v_explicit_day,v_explicit_hall,v_explicit_code
    from public.event_booths b join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'targetBoothId')::uuid)
      and (not (p_command ? 'targetDay') or m.event_day is not distinct from v_explicit_day)
      and (not (p_command ? 'boothCode') or b.normalized_booth_code=coalesce(private.demand_booth_code(v_explicit_code,m.template_snapshot->'rules'),v_explicit_code));
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_explicit_day) then
      raise exception 'The selected map booth is unavailable.' using errcode='42501';
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(p_command->'items') order by value->>'taskId' loop
    if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or jsonb_typeof(v_item->'version') is distinct from 'string' or coalesce(v_item->>'version','') !~ '^[1-9][0-9]{0,18}$' then
      raise exception 'A task and its current version are required.' using errcode='22023';
    end if;
    select * into v_task from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(v_item->>'taskId')::uuid);
    select * into v_before from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task.id);
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_before.event_day) then
      raise exception 'The activity task is unavailable.' using errcode='42501';
    end if;
    if v_task.archived_at is not null or v_task.version::text is distinct from v_item->>'version' then
      raise exception 'The task changed. Refresh before retrying.' using errcode='40001';
    end if;
    v_target_day := v_before.event_day;
    v_target_hall := v_before.hall_id;
    v_target_code := v_before.booth_code;
    if p_command ?| array['targetDay','targetBoothId'] then v_target_day := v_explicit_day; end if;
    if p_command ? 'targetBoothId' then v_target_hall := v_explicit_hall; end if;
    if p_command ?| array['boothCode','targetBoothId'] then v_target_code := v_explicit_code; end if;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_target_day) then
      raise exception 'The destination activity day is unavailable.' using errcode='42501';
    end if;
    v_target_joined_id:=v_task.field_joined_booth_id;
    if p_command ?| array['targetDay','boothCode','targetBoothId'] then
      v_target_joined_id:=null;
      if private.is_joined_booth_label(v_target_code) then
        v_target_joined_id:=private.resolve_task_joined_booth(p_team_id,p_event_id,v_target_day,v_target_hall,v_target_code);
      end if;
    end if;
    v_change := jsonb_build_object('entity','booth_task','entityId',v_task.id,'taskId',v_task.id,
      'action',case when v_type='remove' then 'archive' else 'upsert' end,
      'eventDay',v_before.event_day,'fromEventDay',v_before.event_day,'toEventDay',v_target_day,
      'fromBoothCode',v_before.booth_code,'toBoothCode',v_target_code,'taskVersion',(v_task.version+1)::text);
    if v_images is not null then
      select * into strict v_request from public.source_requests r
        where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
      v_product_images := p_command ? 'productImages' or v_request.customer_demand_id is not null;
      if v_product_images then
        select coalesce(jsonb_agg(coalesce(i->>'path',i->>'url')),'[]'::jsonb) into v_current_images
          from jsonb_array_elements(private.task_product_images(v_task,v_request)) i;
        begin
          perform private.validate_task_product_images(v_images,v_task,v_request,v_actor);
        exception when foreign_key_violation then
          raise exception 'The product image is unavailable.' using errcode='42501';
        end;
      else
        if v_before.event_day is distinct from private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id)
          or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,
            private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id))
          or exists(select 1 from jsonb_array_elements_text(v_task.field_product_images) i(value) where v_images ? i.value) then
          raise exception 'Edit the catalog at the original activity booth.' using errcode='42501';
        end if;
        v_original_images:=v_request.request_images;
        for v_image in select value from jsonb_array_elements_text(v_images) loop
          if v_image like 'https://%' then
            perform private.demand_link(to_jsonb(v_image));
          else
            v_path := private.field_demand_image_path(v_image);
            if v_path is null or (v_path[1],v_path[2],v_path[3]) is distinct from (p_team_id::text,p_event_id::text,v_task.id::text)
              or (not coalesce(v_task.field_request_images ? v_image,false) and (v_path[4]<>v_actor::text
                or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-demand-images' and o.name=v_image and o.owner_id=v_actor::text))) then
              raise exception 'The demand image is unavailable.' using errcode='42501';
            end if;
          end if;
        end loop;
        v_current_images:=coalesce(v_task.field_request_images,v_original_images);
      end if;
      v_change := v_change || jsonb_build_object('beforeImageCount',jsonb_array_length(v_current_images),
        'afterImageCount',jsonb_array_length(v_images));
    end if;
    update public.booth_tasks t set
      field_location_day=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_day else t.field_location_day end,
      field_location_code=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_code else t.field_location_code end,
      field_location_hall_id=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_hall else t.field_location_hall_id end,
      field_joined_booth_id=v_target_joined_id,
      field_request_images=case when not v_product_images then coalesce(v_images,t.field_request_images) else t.field_request_images end,
      field_product_images=case when v_product_images then coalesce(v_images,t.field_product_images) else t.field_product_images end,
      archived_at=case when v_type='remove' then clock_timestamp() else null end,
      version=version+1,updated_at=clock_timestamp()
    where t.id=v_task.id;
    select * into strict v_after from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task.id);
    v_change := v_change || jsonb_build_object('toBoothCode',v_after.booth_code);
    v_reminder_change := null;
    if v_type='remove' then
      update public.field_deferrals d set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
      where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task.id) and d.removed_at is null;
      if found then v_reminder_change := 'removed'; end if;
    elsif v_target_day is distinct from v_before.event_day then
      select ((d.due_at at time zone 'Asia/Tokyo') +
        (v_target_day-coalesce(v_before.event_day,(d.due_at at time zone 'Asia/Tokyo')::date))*interval '1 day') at time zone 'Asia/Tokyo'
      into v_reminder_due from public.field_deferrals d
      where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task.id) and d.removed_at is null;
      if found then
        v_reminder_fits := private.field_deferral_time_allowed(v_event,v_target_day,v_reminder_due);
        update public.field_deferrals d set due_at=case when v_reminder_fits then v_reminder_due else d.due_at end,
          removed_at=case when not v_reminder_fits then clock_timestamp() end,
          updated_at=clock_timestamp(),revision=revision+1
        where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task.id);
        v_reminder_change := case when v_reminder_fits then 'moved' else 'removed_outside_hours' end;
      end if;
    end if;
    if v_reminder_change is not null then v_change := v_change || jsonb_build_object('reminder',v_reminder_change); end if;
    v_changes := v_changes||jsonb_build_array(v_change);
  end loop;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,v_changes) returning revision into v_revision;
  v_response := jsonb_build_object('revision',v_revision::text,'updatedCount',v_count);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.notify_field_task_progress() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v_task_id uuid;
  v_body text;
begin
  for v_task_id in select distinct (item->>'entityId')::uuid
    from jsonb_array_elements(new.changes) item where item->>'entity' in ('booth_task','field_reconciliation')
  loop
    if new.command_type in ('field_record','field_mark') then
      select case coalesce(t.provisional_result,t.result_status)
        when 'purchased' then '指派给你的任务已标记买全。'
        when 'partial' then '指派给你的任务已标记少货。'
        when 'unavailable' then '指派给你的任务已标记无货。'
        when 'cancelled' then '指派给你的任务已取消。'
        else '指派给你的任务状态已更新。' end into v_body
      from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(new.team_id,new.event_id,v_task_id);
    else
      v_body := case new.command_type
        when 'field_task_relocate' then '指派给你的任务已调整摊位、日期或图片。'
        when 'field_task_images' then '指派给你的任务的图片已更新。'
        when 'field_reconciliation_propose' then '指派给你的任务有新的账目补正。'
        when 'field_reconciliation_confirm' then '指派给你的任务的账目已核对。'
      end;
    end if;
    perform private.enqueue_field_task_notifications(new.team_id,new.event_id,v_task_id,new.op_id,private.member_actor(),
      private.field_task_assignees_for_notification(new.team_id,new.event_id,v_task_id),'progress',v_body);
  end loop;
  return new;
end;
$$;

commit;
