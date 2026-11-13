-- Store a circle name on the effective booth identity for one activity map.
begin;

create table private.activity_booth_circles (
  team_id uuid not null,
  event_id uuid not null,
  event_booth_id uuid not null,
  joined_booth_id uuid,
  booth_name text not null check (
    length(booth_name) between 1 and 200
    and private.task_entry_customer_name(booth_name)<>''),
  unique nulls not distinct (team_id,event_id,event_booth_id,joined_booth_id),
  foreign key (team_id,event_id,event_booth_id)
    references public.event_booths(team_id,event_id,id),
  foreign key (team_id,event_id,joined_booth_id,event_booth_id)
    references private.task_joined_booths(team_id,event_id,id,booth_a_id)
);
alter table private.activity_booth_circles enable row level security;
revoke all on private.activity_booth_circles from public,anon,authenticated,service_role;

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
      'hasIndependentTasks',independent.booth_group_id is not null,'boothName',circle.booth_name)
      || case when n.version is not null then jsonb_build_object('note',private.task_entry_booth_note(n)) else '{}'::jsonb end
      || case when j.id is not null then jsonb_build_object('joinedBooth',jsonb_build_object(
        'id',j.id,'code',a.normalized_booth_code||'b','boothIds',jsonb_build_array(a.id,other_half.id),
        'boothCodes',jsonb_build_array(a.normalized_booth_code,other_half.normalized_booth_code),
        'hasTasks',combined.booth_group_id is not null,'boothName',joined_circle.booth_name)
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
      select 1 from public.source_requests r join private.field_task_locations l
        on (l.team_id,l.event_id,l.source_request_id)=(r.team_id,r.event_id,r.id)
      where (r.team_id,r.event_id,r.customer_id)=(p_team_id,p_event_id,c.id) and l.archived_at is null
        and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day)))
  ) c where c.name<>'';
  return jsonb_build_object('days',v_days,'halls',v_halls,'customers',v_customers,'canAdd',v_can_add);
end;
$$;

create or replace function private.task_entry_add(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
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
  v_note_version bigint;
  v_previous_note_text text;
  v_previous_note_images jsonb;
  v_hash text;
  v_name text;
  v_name_ref text;
  v_customer_id uuid;
  v_priority text;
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
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072
    or jsonb_typeof(p_command->'boothId') is distinct from 'string' or jsonb_typeof(v_items) is distinct from 'array' then
    raise exception 'Choose a booth and enter the products to purchase.' using errcode='22023';
  end if;
  if jsonb_array_length(v_items) not between 1 and 50 then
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
    raise exception 'Choose a booth from the current activity map.' using errcode='40001';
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
    raise exception 'Choose a booth from the current activity map.' using errcode='40001';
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
  v_name:=private.task_entry_customer_name(private.demand_text(p_command->'customerName',1,200,'customer name'));
  v_priority:=p_command->>'priority';
  if v_name='' or v_priority is null or v_priority not in ('high','normal','low') then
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
        raise exception 'The booth circle name changed. Refresh before saving.' using errcode='40001';
      end if;
      insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
        values(p_team_id,p_event_id,v_booth.id,v_joined_id,v_booth_name)
      on conflict (team_id,event_id,event_booth_id,joined_booth_id) do update set booth_name=excluded.booth_name;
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
      raise exception 'The booth note changed. Refresh before saving.' using errcode='40001';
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
    v_item_name:=private.task_entry_customer_name(private.demand_text(v_item->'name',1,300,'item name'));
    if v_item_name='' then
      raise exception 'Enter the product name.' using errcode='22023';
    end if;
    v_quantity:=private.field_integer(v_item->'quantity',1,1000000);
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
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command,v_changes) returning revision into v_revision;
  v_response:=jsonb_build_object('taskIds',to_jsonb(v_task_ids),'revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,v_response);
  return v_response;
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
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',r.item_name,'quantityRequested',r.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',r.max_unit_price_minor,'priority',r.priority,'requestImage',private.field_demand_image_projection(r.request_images,t.field_request_images),'note',r.note,
      'boothCustomerNote',n.note,'boothImage',coalesce(d.images,'[]'::jsonb),'boothURL',d.booth_url,
      'assignedTo',null,'executionStatus',t.execution_status,'resultStatus',t.result_status)
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId',r.customer_demand_id,
        'referenceUnitPriceMinor',r.reference_unit_price_minor) else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds',l.joined_booth_ids,'joinedBoothCodes',l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote',private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote',private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.halls h on (h.team_id,h.id)=(l.team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(l.team_id,l.event_id,l.source_booth_id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(l.team_id,l.event_id,l.source_booth_id,c.id)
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

create or replace function private.field_reconciliation_report(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_lines jsonb;
begin
  if (v_full is not true and private.has_day_event_access(p_team_id,p_event_id,v_user) is not true)
    or (p_event_day is not null and private.can_operate_event_day(p_team_id,p_event_id,v_user,p_event_day) is not true) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);

  with day_numbers as materialized (
    select d.day,row_number() over (order by d.day)::integer as day_number,
      v_full or private.can_operate_event_day(p_team_id,p_event_id,v_user,d.day) as can_read
      from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
  ), ledger_lines as (
    select r.id,t.id task_id,coalesce(l.booth_group_id,b.id) booth_id,case when l.task_id is not null then l.event_day else m.event_day end event_day,d.day_number,v.name venue,h.name hall,
      coalesce(l.booth_code,b.normalized_booth_code,r.requested_booth_code) booth_code,circle.booth_name,
      r.item_name,r.unit_label,r.quantity_requested,prices.reference_price_minor,
      case when r.quantity_requested=0 then 0 else r.quantity_requested::numeric*prices.reference_price_minor end planned,
      c.display_name customer_name,c.customer_ref,c.source_system,p.id purchase_id,head.revision review_revision,
      coalesce(root.recorded_by,p.recorded_by) buyer_id,buyer.display_name buyer_name,
      coalesce(root.recorded_at,p.recorded_at) bought_at,
      confirmed.actor_id recorder_id,recorder.display_name recorder_name,confirmed.created_at reconciled_at,
      coalesce(confirmed.quantity,p.quantity) quantity,
      case when confirmed.revision is not null then confirmed.unit_price_minor else p.unit_price_minor end unit_price,
      case when confirmed.revision is not null then confirmed.amount_minor else p.amount_minor end actual,
      coalesce(confirmed.result_status,p.result_status) result_status,coalesce(confirmed.note,p.note) note,
      case when head.action='propose' then jsonb_build_object(
        'quantity',head.quantity,'unitPriceMinor',head.unit_price_minor,'amountMinor',head.amount_minor::text,
        'resultStatus',head.result_status,'note',head.note,'actorName',proposer.display_name,
        'proposedAt',head.created_at) end proposal
    from public.source_requests r
    cross join lateral (select case when r.customer_demand_id is null then r.max_unit_price_minor
      else r.reference_unit_price_minor end reference_price_minor) prices
    left join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
    left join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join private.activity_booth_circles circle
      on (circle.team_id,circle.event_id,circle.event_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
      and circle.joined_booth_id is not distinct from
        (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join day_numbers d on d.day=(case when l.task_id is not null then l.event_day else m.event_day end)
    left join public.halls h on (h.team_id,h.id)=(r.team_id,coalesce(l.hall_id,m.hall_id))
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
    left join public.purchase_records root on (root.team_id,root.event_id,root.source_request_id)=(r.team_id,r.event_id,r.id)
      and root.supersedes_record_id is null
    left join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,coalesce(root.recorded_by,p.recorded_by))
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
      order by x.revision desc limit 1
    ) head on true
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
        and x.action='confirm'
      order by x.revision desc limit 1
    ) confirmed on true
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    where (r.team_id,r.event_id)=(p_team_id,p_event_id)
      and l.archived_at is null
      and (p_event_day is null or d.day=p_event_day)
      and (v_full or d.can_read)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'requestId',l.id,'taskId',l.task_id,'boothId',l.booth_id,'boothCode',l.booth_code,'boothName',l.booth_name,
    'eventDay',l.event_day,'dayNumber',l.day_number,'venueName',l.venue,'hallName',l.hall,
    'itemName',l.item_name,'unitLabel',l.unit_label,'quantityRequested',l.quantity_requested,
    'referencePriceMinor',l.reference_price_minor,'plannedMinor',l.planned::text,
    'actualMinor',l.actual::text,'correctionMinor',(l.actual-l.planned)::text,
    'quantity',l.quantity,'unitPriceMinor',l.unit_price,'resultStatus',l.result_status,'note',l.note,
    'customerName',l.customer_name,'customerRef',l.customer_ref,'customerSource',l.source_system,
    'purchaseId',l.purchase_id,'buyerId',l.buyer_id,'buyerName',l.buyer_name,'boughtAt',l.bought_at,
    'recorderId',l.recorder_id,'recorderName',l.recorder_name,'reconciledAt',l.reconciled_at,
    'reviewRevision',l.review_revision::text,'proposal',l.proposal
  ) order by l.event_day,l.venue,l.hall,l.booth_code,l.booth_id,l.item_name,l.id),'[]'::jsonb)
  into v_lines from ledger_lines l;
  return jsonb_build_object('eventName',v_event.name,'revision',v_event.last_revision::text,'lines',v_lines);
end;
$$;

create or replace function private.field_formal_settlement_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_action text := p_command->>'type';
  v_command_type text := 'field_formal_settlement_'||v_action;
  v_event public.events%rowtype;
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
    v_action is null or v_action not in ('freeze','propose','propose_transfer','approve','reject') then
    raise exception 'Invalid formal settlement operation.' using errcode='22023';
  end if;
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor)
    and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if v_action in ('freeze','approve','reject') and not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only an activity manager can confirm a formal settlement.' using errcode='42501';
  end if;
  select * into strict v_event from public.events a where (a.team_id,a.id)=(p_team_id,p_event_id);

  if v_action in ('freeze','propose','propose_transfer') then
    if not (p_command ? 'day') or jsonb_typeof(p_command->'day') not in ('string','null')
      or (p_command->>'day' is not null and p_command->>'day' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Select an activity day.' using errcode='22023';
    end if;
    v_day := (p_command->>'day')::date;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_day) then
      raise exception 'The activity day is unavailable.' using errcode='42501';
    end if;
  else
    select * into v_proposal from private.field_settlement_proposals p
    where (p.team_id,p.event_id,p.id)=(p_team_id,p_event_id,(p_command->>'proposalId')::uuid);
    if not found then raise exception 'The settlement proposal is unavailable.' using errcode='42501'; end if;
    v_proposal_id := v_proposal.id;
    v_day := v_proposal.day;
    v_task := v_proposal.task_id;
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_existing.actor_id,v_existing.command_type,v_existing.payload_hash)<>(v_actor,v_command_type,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;

  v_head := private.field_settlement_head(p_team_id,p_event_id,v_day);
  if v_action='freeze' then
    if exists(select 1 from public.settlement_versions s where (s.team_id,s.event_id,s.status)=(p_team_id,p_event_id,'finalized')) then
      raise exception 'This event already has an immutable event-wide settlement.' using errcode='23514';
    end if;
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' or v_head.id is not null then
      raise exception 'The daily ledger has changed or already been frozen.' using errcode='40001';
    end if;
    if v_day is not null and not exists(select 1 from public.event_days d
      where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,v_day)) then
      raise exception 'Select an existing activity day.' using errcode='22023';
    end if;
    v_lines := private.field_settlement_day_lines(v_day,
      private.field_reconciliation_report(p_team_id,p_event_id,v_day)->'lines');
    if v_day is null and jsonb_array_length(v_lines)=0 and exists(select 1 from public.event_days d
      where (d.team_id,d.event_id)=(p_team_id,p_event_id)) then
      raise exception 'This activity does not have an undated ledger.' using errcode='22023';
    end if;
    v_blockers := private.field_settlement_blockers(v_lines);
    if (v_blockers->>'unrecorded')::integer + (v_blockers->>'unpriced')::integer + (v_blockers->>'unconfirmed')::integer > 0 then
      raise exception 'Complete missing purchases, prices and confirmations first.' using errcode='23514';
    end if;
    v_version_id := private.write_field_settlement_version(p_team_id,p_event_id,v_day,'freeze',null,v_actor,null,
      private.field_settlement_snapshot_lines(p_team_id,p_event_id,v_lines),
      private.field_settlement_initial_adjustments(p_team_id,p_event_id,v_day));
  elsif v_action in ('propose','propose_transfer') then
    if v_head.id is null or v_head.id::text is distinct from p_command->>'baseVersionId' then
      raise exception 'The settlement version is no longer current.' using errcode='40001';
    end if;
    v_task := (p_command->>'taskId')::uuid;
    select l into v_before from jsonb_array_elements(v_head.lines) l where l->>'taskId'=v_task::text;
    if v_before is null then raise exception 'This task is outside the daily settlement.' using errcode='42501'; end if;
    v_reason := btrim(private.demand_text(p_command->'reason',1,1000,'reason'));
    if v_reason='' then raise exception 'Explain why the formal ledger should change.' using errcode='22023'; end if;
    if v_action='propose_transfer' then
      v_proposal_id := private.propose_field_settlement_transfer(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
    else
      v_quantity := private.field_integer(p_command->'quantity',0,1000000);
      if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
        raise exception 'Provide quantity, unit price and cancellation state.' using errcode='22023';
      end if;
      if p_command->'unitPriceMinor'<>'null'::jsonb then
        v_unit_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      end if;
      if v_quantity>0 and v_unit_price is null then raise exception 'Provide the actual unit price.' using errcode='22023'; end if;
      v_actual := case when v_quantity=0 then 0 else v_quantity::numeric*v_unit_price end;
      if v_actual>9007199254740991 then raise exception 'Purchase amount is outside the accepted range.' using errcode='22023'; end if;
      v_result := case when v_quantity=0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
        when v_quantity<(v_before->>'quantityRequested')::integer then 'partial' else 'purchased' end;
      v_booth_code := v_before->>'boothCode';
      if p_command ? 'boothCode' then
        v_booth_code := translate(private.demand_location_key(private.demand_text(p_command->'boothCode',1,80,'booth code')),
          '－‐‑‒–—―−','--------');
        if v_booth_code='' or v_booth_code ~ '[[:cntrl:]]' then
          raise exception 'Enter a booth code.' using errcode='22023';
        end if;
      end if;
      if (v_before->>'quantity')::bigint=v_quantity and (v_before->>'unitPriceMinor')::bigint is not distinct from v_unit_price
        and v_before->>'resultStatus'=v_result and v_booth_code is not distinct from v_before->>'boothCode' then
        raise exception 'At least one ledger value must change.' using errcode='22023';
      end if;
      v_planned := (v_before->>'plannedMinor')::numeric;
      v_after := v_before||jsonb_build_object('quantity',v_quantity,'unitPriceMinor',v_unit_price,'actualMinor',v_actual::text,
        'correctionMinor',(v_actual-v_planned)::text,'resultStatus',v_result);
      if v_booth_code is distinct from v_before->>'boothCode' then
        v_after := v_after||jsonb_build_object('boothCode',v_booth_code,'boothId',null,'boothName',null);
      end if;
      select coalesce(nullif(m.display_name,''),'成员') into strict v_actor_name
      from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_actor);
      insert into private.field_settlement_proposals(
        team_id,event_id,day,task_id,base_version_id,kind,reason,previous_line,next_line,created_by,created_by_name
      ) values(p_team_id,p_event_id,v_day,v_task,v_head.id,'correction',v_reason,v_before,v_after,v_actor,v_actor_name)
      returning id into v_proposal_id;
    end if;
  else
    if exists(select 1 from private.field_settlement_resolutions r where r.proposal_id=v_proposal_id) then
      raise exception 'The proposal is already resolved.' using errcode='40001';
    end if;
    if v_action='approve' then
      if v_head.id is distinct from v_proposal.base_version_id then
        raise exception 'The proposal refers to an older settlement version.' using errcode='40001';
      end if;
      if v_proposal.kind='transfer' then
        v_version_id := private.approve_field_settlement_transfer(p_team_id,p_event_id,p_operation_id,v_actor,v_proposal);
      else
        select jsonb_agg(case when l->>'taskId'=v_task::text then v_proposal.next_line else l end order by ordinal)
          into v_lines from jsonb_array_elements(v_head.lines) with ordinality as entries(l,ordinal);
        v_adjustments := jsonb_build_array(jsonb_build_object(
          'taskId',v_task,'kind','correction','previousActualMinor',v_proposal.previous_line->>'actualMinor',
          'nextActualMinor',v_proposal.next_line->>'actualMinor',
          'previousBoothCode',v_proposal.previous_line->>'boothCode','nextBoothCode',v_proposal.next_line->>'boothCode',
          'deltaMinor',((v_proposal.next_line->>'actualMinor')::numeric-(v_proposal.previous_line->>'actualMinor')::numeric)::text));
        v_version_id := private.write_field_settlement_version(p_team_id,p_event_id,v_day,'correction',v_proposal.reason,
          v_actor,v_head.id,v_lines,v_adjustments);
      end if;
    end if;
    insert into private.field_settlement_resolutions(proposal_id,resolved_by,action,version_id)
      values(v_proposal_id,v_actor,v_action,v_version_id);
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes,created_at)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,jsonb_build_array(jsonb_build_object(
      'entity',case when v_task is null then 'field_settlement_version' else 'field_reconciliation' end,
      'entityId',coalesce(v_task,v_version_id),'taskId',v_task,'eventDay',v_day,'action','upsert',
      'boothCode',coalesce(v_before->>'boothCode',v_proposal.previous_line->>'boothCode'),
      'settlementVersionId',v_version_id,'proposalId',v_proposal_id)),clock_timestamp()) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision',v_revision::text,'versionId',v_version_id,'proposalId',v_proposal_id));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.approve_field_settlement_transfer(
  t uuid,e uuid,op uuid,actor uuid,p_proposal private.field_settlement_proposals
) returns uuid language plpgsql volatile security invoker set search_path='' as $$
declare
  v_from private.field_settlement_versions%rowtype;
  v_to private.field_settlement_versions%rowtype;
  v_task public.booth_tasks%rowtype;
  v_source_line jsonb;
  v_target_line jsonb;
  v_draft_line jsonb;
  v_source_lines jsonb;
  v_move jsonb;
  v_source_version uuid;
  v_amount numeric;
begin
  v_from:=private.field_settlement_head(t,e,p_proposal.day);
  v_to:=private.field_settlement_head(t,e,p_proposal.target_day);
  if v_from.id is null or v_from.id is distinct from p_proposal.base_version_id
    or v_to.id is distinct from p_proposal.target_version_id then
    raise exception 'A settlement version changed. Review the transfer again.' using errcode='40001';
  end if;
  select item into v_source_line from jsonb_array_elements(v_from.lines) item
  where item->>'taskId'=p_proposal.task_id::text;
  if v_source_line is null or v_source_line is distinct from p_proposal.previous_line
    or exists(select 1 from jsonb_array_elements(v_to.lines) item where item->>'taskId'=p_proposal.task_id::text) then
    raise exception 'The task is no longer available to transfer between these ledgers.' using errcode='40001';
  end if;
  select * into v_task from public.booth_tasks b
  where (b.team_id,b.event_id,b.id)=(t,e,p_proposal.task_id) and b.archived_at is null;
  if v_task.id is null or private.field_task_day(t,e,v_task.id) is distinct from p_proposal.day then
    raise exception 'The task no longer belongs to the source day.' using errcode='40001';
  end if;

  insert into private.field_settlement_transfer_permissions(proposal_id,transaction_id,actor_id)
  values(p_proposal.id,txid_current(),actor);
  v_move:=private.field_task_location_command(t,e,gen_random_uuid(),jsonb_build_object(
    'type','relocate','targetDay',p_proposal.target_day,'boothCode',p_proposal.next_line->>'boothCode',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_task.id,'version',v_task.version::text))
  ));
  delete from private.field_settlement_transfer_permissions a where a.proposal_id=p_proposal.id;

  select item into v_draft_line
  from jsonb_array_elements(private.field_reconciliation_report(t,e,p_proposal.target_day)->'lines') item
  where item->>'taskId'=v_task.id::text;
  if v_draft_line is null or v_draft_line->>'purchaseId' is distinct from v_source_line->>'purchaseId' then
    raise exception 'The transferred purchase no longer matches the source settlement.' using errcode='40001';
  end if;
  v_target_line:=v_source_line||jsonb_build_object(
    'eventDay',v_draft_line->'eventDay','dayNumber',v_draft_line->'dayNumber',
    'boothId',v_draft_line->'boothId','boothCode',v_draft_line->'boothCode','boothName',v_draft_line->'boothName',
    'venueName',v_draft_line->'venueName','hallName',v_draft_line->'hallName'
  );
  v_amount:=(v_source_line->>'actualMinor')::numeric;

  if v_to.id is not null then
    perform private.write_field_settlement_version(t,e,p_proposal.target_day,'transfer',p_proposal.reason,actor,v_to.id,
      v_to.lines||jsonb_build_array(v_target_line),
      jsonb_build_array(private.field_settlement_transfer_adjustment(
        p_proposal.id,v_task.id,p_proposal.day,p_proposal.target_day,v_amount,true)));
  elsif row(v_source_line->>'quantity',v_source_line->>'unitPriceMinor',v_source_line->>'resultStatus',v_source_line->>'note')
    is distinct from row(v_draft_line->>'quantity',v_draft_line->>'unitPriceMinor',v_draft_line->>'resultStatus',v_draft_line->>'note') then
    -- Carry any formally corrected figures into the open day's ordinary ledger.
    insert into private.field_reconciliation_entries(
      team_id,event_id,revision,previous_revision,task_id,source_request_id,purchase_record_id,
      action,quantity,unit_price_minor,result_status,note,actor_id
    ) values (t,e,(v_move->>'revision')::bigint,(v_draft_line->>'reviewRevision')::bigint,v_task.id,v_task.source_request_id,
      (v_source_line->>'purchaseId')::uuid,'confirm',(v_source_line->>'quantity')::integer,
      (v_source_line->>'unitPriceMinor')::bigint,v_source_line->>'resultStatus',coalesce(v_source_line->>'note',''),actor);
  end if;

  select coalesce(jsonb_agg(item order by position),'[]'::jsonb) into v_source_lines
  from jsonb_array_elements(v_from.lines) with ordinality lines(item,position)
  where item->>'taskId' is distinct from v_task.id::text;
  v_source_version:=private.write_field_settlement_version(t,e,p_proposal.day,'transfer',p_proposal.reason,actor,v_from.id,
    v_source_lines,jsonb_build_array(private.field_settlement_transfer_adjustment(
      p_proposal.id,v_task.id,p_proposal.day,p_proposal.target_day,v_amount,false)));
  return v_source_version;
end;
$$;

notify pgrst,'reload schema';
commit;
