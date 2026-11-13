-- Edit active booth tasks without rewriting their original imported requests.
begin;

create table private.task_booth_request_edits (
  team_id uuid not null,
  event_id uuid not null,
  source_request_id uuid not null,
  customer_id uuid,
  item_name text not null check (length(item_name) between 1 and 300),
  quantity_requested integer not null check (quantity_requested between 0 and 1000000),
  has_reference_price boolean not null,
  reference_unit_price_minor bigint check (reference_unit_price_minor between 0 and 9007199254740991),
  max_unit_price_minor bigint check (max_unit_price_minor between 0 and 9007199254740991),
  priority text not null check (priority in ('high','normal','low')),
  note text check (length(note)<=2000),
  primary key (team_id,event_id,source_request_id),
  foreign key (team_id,event_id,source_request_id) references public.source_requests(team_id,event_id,id),
  foreign key (team_id,customer_id) references private.demand_customers(team_id,id)
);
alter table private.task_booth_request_edits enable row level security;
revoke all on private.task_booth_request_edits from public,anon,authenticated,service_role;

create view private.task_booth_effective_requests as
select r.team_id,r.event_id,r.id,
  case when e.source_request_id is not null then e.customer_id else r.customer_id end customer_id,
  coalesce(e.item_name,r.item_name) item_name,
  coalesce(e.quantity_requested,r.quantity_requested) quantity_requested,
  coalesce(e.has_reference_price,r.customer_demand_id is not null) has_reference_price,
  case when e.source_request_id is not null then e.reference_unit_price_minor else r.reference_unit_price_minor end reference_unit_price_minor,
  case when e.source_request_id is not null then e.max_unit_price_minor else r.max_unit_price_minor end max_unit_price_minor,
  coalesce(e.priority,r.priority) priority,
  case when e.source_request_id is not null then e.note else r.note end note
from public.source_requests r
left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id);
revoke all on private.task_booth_effective_requests from public,anon,authenticated,service_role;
grant select on private.task_booth_effective_requests to service_role;

create function private.task_booth_edit_customer(p_team_id uuid,p_name text) returns uuid
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_customer uuid;
  v_ref text;
  v_source constant text:='stallrun.task-entry';
begin
  select c.id into v_customer from private.demand_customers c
    where c.team_id=p_team_id and private.task_entry_customer_name(c.display_name)=p_name
    order by (c.source_system=v_source) desc,(c.source_system='stallrun.field.temporary'),c.id limit 1;
  if found then return v_customer; end if;
  v_ref:=encode(sha256(convert_to(p_name,'UTF8')),'hex');
  insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
    values(p_team_id,v_source,v_ref,p_name) on conflict (team_id,source_system,customer_ref) do nothing;
  select c.id into v_customer from private.demand_customers c
    where (c.team_id,c.source_system,c.customer_ref,c.display_name)=(p_team_id,v_source,v_ref,p_name);
  if not found then raise exception 'The customer name could not be matched.' using errcode='23505'; end if;
  return v_customer;
end;
$$;

create function private.task_booth_edit_images(
  p_paths jsonb,p_current jsonb,p_team uuid,p_event uuid,p_booth uuid,p_task uuid,p_actor uuid
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_path text;
  v_parts text[];
begin
  if jsonb_typeof(p_paths) is distinct from 'array' then
    raise exception 'Provide a list of attached images.' using errcode='22023';
  end if;
  if jsonb_array_length(p_paths)>10 or exists(select 1 from jsonb_array_elements(p_paths) i where jsonb_typeof(i)<>'string')
    or (select count(distinct value) from jsonb_array_elements_text(p_paths))<>jsonb_array_length(p_paths) then
    raise exception 'Up to ten distinct images are allowed.' using errcode='22023';
  end if;
  for v_path in select value from jsonb_array_elements_text(p_paths) loop
    if coalesce(p_current ? v_path,false) then continue; end if;
    if p_task is null then
      perform private.task_entry_images(jsonb_build_array(v_path),p_team,p_event,p_booth,'note',p_actor);
    else
      v_parts:=private.field_demand_image_path(v_path);
      if (v_parts[1],v_parts[2],v_parts[3],v_parts[4]) is distinct from
        (p_team::text,p_event::text,p_task::text,p_actor::text)
        or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-demand-images' and o.name=v_path
          and o.owner_id=p_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker,false)) then
        raise exception 'A task image is unavailable.' using errcode='23503';
      end if;
    end if;
  end loop;
  return p_paths;
end;
$$;

create function private.task_booth_edit(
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
  v_old_images jsonb;
  v_groups uuid[]:='{}';
  v_task_ids uuid[]:='{}';
  v_changes jsonb:='[]'::jsonb;
  v_shared boolean:=false;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>262144
    or (p_command-array['boothId','expectedEventRevision','boothName','boothNote','items'])<>'{}'::jsonb
    or jsonb_typeof(p_command->'boothId') is distinct from 'string'
    or jsonb_typeof(p_command->'expectedEventRevision') is distinct from 'string'
    or p_command->>'expectedEventRevision' !~ '^[0-9]{1,19}$'
    or jsonb_typeof(v_items) is distinct from 'array' then
    raise exception 'Provide the booth and its current activity revision.' using errcode='22023';
  end if;
  if jsonb_array_length(v_items)>200
    or (select count(distinct value->>'taskId') from jsonb_array_elements(v_items))<>jsonb_array_length(v_items)
    or (jsonb_array_length(v_items)=0 and not (p_command ?| array['boothName','boothNote'])) then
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
  if p_command ? 'boothNote' then
    v_note:=p_command->'boothNote';
    if jsonb_typeof(v_note) is distinct from 'object' or (v_note-array['text','images'])<>'{}'::jsonb then
      raise exception 'Provide the booth note text and images.' using errcode='22023';
    end if;
    v_note_text:=private.demand_text(v_note->'text',0,2000,'customer booth note');
    if v_location.joined_booth_id is null then
      select n.note,n.image_paths into v_old_note_text,v_old_note_images from private.booth_task_notes n
        where (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,v_location.mapped_booth_id);
    else
      select j.note,j.image_paths into strict v_old_note_text,v_old_note_images from private.task_joined_booths j
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_location.joined_booth_id);
    end if;
    v_note_images:=private.task_booth_edit_images(v_note->'images',v_old_note_images,p_team_id,p_event_id,v_location.mapped_booth_id,null,v_actor);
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
        'maxUnitPriceMinor','priority','note','images'])<>'{}'::jsonb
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
    if v_item ? 'images' then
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
    if v_after is distinct from v_before or v_images is distinct from v_task.field_request_images then
      update public.booth_tasks t set version=version+1,updated_at=clock_timestamp(),field_request_images=v_images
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

create function public.task_booth_edit(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.task_booth_edit(p_team_id,p_event_id,p_operation_id,p_command);
$$;

revoke all on function private.task_booth_edit_customer(uuid,text),
  private.task_booth_edit_images(jsonb,jsonb,uuid,uuid,uuid,uuid,uuid),
  private.task_booth_edit(uuid,uuid,uuid,jsonb),public.task_booth_edit(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function private.task_booth_edit(uuid,uuid,uuid,jsonb),public.task_booth_edit(uuid,uuid,uuid,jsonb) to authenticated;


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
      'maxUnitPriceMinor',effective.max_unit_price_minor,'priority',effective.priority,'requestImage',private.field_demand_image_projection(r.request_images,t.field_request_images),'note',effective.note,
      'boothCustomerNote',n.note,'boothImage',coalesce(d.images,'[]'::jsonb),'boothURL',d.booth_url,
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
      effective.item_name,r.unit_label,effective.quantity_requested,prices.reference_price_minor,
      case when effective.quantity_requested=0 then 0 else effective.quantity_requested::numeric*prices.reference_price_minor end planned,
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
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    cross join lateral (select case when effective.has_reference_price then effective.reference_unit_price_minor
      else effective.max_unit_price_minor end reference_price_minor) prices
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
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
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

create or replace function private.validate_purchase() returns trigger
language plpgsql security invoker set search_path = '' as $$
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
      else 'purchased'
    end;
  end if;
  return new;
end;
$$;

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
    where id=v_task.id;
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

create or replace function private.field_reconciliation_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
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
  v_requested integer;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_action is null or v_action not in ('propose','confirm')
    or jsonb_typeof(p_command->'taskId') is distinct from 'string'
    or jsonb_typeof(p_command->'purchaseId') is distinct from 'string'
    or not (p_command ? 'reviewRevision') or jsonb_typeof(p_command->'reviewRevision') not in ('string','null')
    or coalesce(p_command->>'reviewRevision','1') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'Invalid reconciliation operation.' using errcode='22023';
  end if;
  if private.has_full_event_access(p_team_id,p_event_id,v_user) is not true
    and private.has_day_event_access(p_team_id,p_event_id,v_user) is not true then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  select t.* into v_task from public.booth_tasks t
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_command->>'taskId')::uuid);
  v_event_day := private.field_task_day(p_team_id,p_event_id,v_task.id);
  if v_task.id is null or v_task.archived_at is not null or private.can_operate_event_day(p_team_id,p_event_id,v_user,v_event_day) is not true then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;

  v_command_type := 'field_reconciliation_'||v_action;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_existing.actor_id,v_existing.command_type,v_existing.payload_hash)<>(v_user,v_command_type,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;

  select p.* into v_purchase from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=v_task.id;
  if v_purchase.id is distinct from (p_command->>'purchaseId')::uuid then
    raise exception 'The purchase record changed. Review the latest ledger line.' using errcode='40001';
  end if;
  select x.* into v_head from private.field_reconciliation_entries x
    where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(p_team_id,p_event_id,v_task.id,v_purchase.id)
    order by x.revision desc limit 1;
  if v_head.revision::text is distinct from p_command->>'reviewRevision'
    or (v_action='confirm' and v_head.action='confirm') then
    raise exception 'The reconciliation changed. Review the latest ledger line.' using errcode='40001';
  end if;

  if v_action='propose' then
    v_quantity := private.field_integer(p_command->'quantity',0,1000000);
    if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
      raise exception 'Provide the unit price or an explicit null and the cancellation state.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      if v_price::numeric*v_quantity>9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode='22023';
      end if;
    end if;
    select r.quantity_requested into strict v_requested from private.task_booth_effective_requests r
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
    v_status := case when v_quantity=0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
      when v_quantity<v_requested then 'partial' else 'purchased' end;
    v_note := private.demand_text(p_command->'note',0,2000,'reconciliation note');
  elsif v_head.action='propose' then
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

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,jsonb_build_array(jsonb_build_object(
      'entity','field_reconciliation','entityId',v_task.id,'eventDay',v_event_day,'action','upsert')))
    returning revision into v_revision;
  insert into private.field_reconciliation_entries(team_id,event_id,revision,previous_revision,task_id,source_request_id,
    purchase_record_id,action,quantity,unit_price_minor,result_status,note,actor_id)
    values(p_team_id,p_event_id,v_revision,v_head.revision,v_task.id,v_task.source_request_id,
      v_purchase.id,v_action,v_quantity,v_price,v_status,v_note,v_user);
  v_response := jsonb_build_object('revision',v_revision::text,'taskId',v_task.id);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_user,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.field_settlement_request_details(p_team_id uuid,p_event_id uuid,p_request_id uuid,p_recorder_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'boothCode',coalesce(l.booth_code,b.normalized_booth_code,r.requested_booth_code),
    'venueName',v.name,'hallName',h.name,'eventDay',case when l.task_id is not null then l.event_day else m.event_day end,
    'unitLabel',r.unit_label,'customerId',effective.customer_id,'customerName',c.display_name,
    'itemName',effective.item_name,'quantityRequested',effective.quantity_requested,
    'recorderName',tm.display_name)
    from public.source_requests r
    left join private.field_task_locations l on (l.team_id,l.event_id,l.source_request_id)=(r.team_id,r.event_id,r.id)
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join public.halls h on (h.team_id,h.id)=(r.team_id,coalesce(l.hall_id,m.hall_id))
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
    left join public.team_members tm on (tm.team_id,tm.user_id)=(p_team_id,p_recorder_id)
    where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_request_id);
$$;

create or replace function private.field_task_activity_kind(p_command_type text) returns text
language sql immutable security invoker set search_path='' as $$
  select case
    when p_command_type in ('field_add','task_entry_add','commit_demand_import') then 'created'
    when p_command_type in ('field_claim','field_handoff','field_task_assign') then 'assignment'
    when p_command_type='field_record' then 'purchase'
    when p_command_type='field_mark' then 'mark'
    when p_command_type in ('field_task_relocate','task_booth_edit') then 'location'
    when p_command_type='field_task_images' then 'images'
    when p_command_type='field_task_remove' then 'removed'
    when p_command_type in ('field_comment_add','field_comment_edit','field_comment_remove') then 'comment'
    when p_command_type in ('field_reconciliation_propose','field_reconciliation_confirm','field_finalize',
      'field_formal_settlement_freeze','field_formal_settlement_propose','field_formal_settlement_propose_transfer',
      'field_formal_settlement_approve','field_formal_settlement_reject') then 'settlement'
    else null
  end;
$$;

notify pgrst,'reload schema';
commit;
