-- Record a customer's booth demand as one operation and preserve line-level purchase history.
begin;

create table private.customer_demands (
  team_id uuid not null,
  event_id uuid not null,
  id uuid not null,
  event_booth_id uuid not null,
  customer_id uuid not null,
  priority text not null check (priority in ('high','normal','low')),
  created_at timestamptz not null default now(),
  primary key (team_id,event_id,id),
  unique (team_id,event_id,id,customer_id),
  foreign key (team_id,event_id,event_booth_id) references public.event_booths(team_id,event_id,id),
  foreign key (team_id,customer_id) references private.demand_customers(team_id,id)
);
create table private.booth_task_notes (
  team_id uuid not null,
  event_id uuid not null,
  event_booth_id uuid not null,
  note text not null check (length(note)<=2000),
  image_paths jsonb not null check (jsonb_typeof(image_paths)='array' and jsonb_array_length(image_paths)<=10),
  version bigint not null check (version>0),
  primary key (team_id,event_id,event_booth_id),
  foreign key (team_id,event_id,event_booth_id) references public.event_booths(team_id,event_id,id)
);
alter table private.customer_demands enable row level security;
alter table private.booth_task_notes enable row level security;
revoke all on private.customer_demands,private.booth_task_notes from public,anon,authenticated,service_role;
create trigger customer_demand_immutable before update or delete on private.customer_demands
  for each row execute function private.reject_mutation();

alter table public.source_requests
  drop constraint source_requests_customer_unit_check,
  add column customer_demand_id uuid,
  add column reference_unit_price_minor bigint check (reference_unit_price_minor between 0 and 9007199254740991),
  add constraint source_requests_customer_demand_fk foreign key (team_id,event_id,customer_demand_id,customer_id)
    references private.customer_demands(team_id,event_id,id,customer_id),
  add constraint source_requests_customer_unit_check check (
    (customer_demand_id is null and (customer_id is null)=(unit_label is null))
    or (customer_demand_id is not null and customer_id is not null and unit_label is null));
create index source_requests_customer_demand on public.source_requests(team_id,event_id,customer_demand_id)
  where customer_demand_id is not null;

create function private.task_entry_customer_name(p_name text) returns text
language sql immutable strict security invoker set search_path='' as $$
  select btrim(p_name,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
$$;
create index demand_customers_entry_name on private.demand_customers(team_id,private.task_entry_customer_name(display_name));

create function private.task_entry_day_open(p_team_id uuid,p_event_id uuid,p_day date) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
    and e.status in ('draft','prepared','active'))
    and not exists(select 1 from public.settlement_versions s
      where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized')
    and not private.field_settlement_day_frozen(p_team_id,p_event_id,p_day);
$$;

create function private.task_entry_current_booth(p_booth public.event_booths,p_map public.event_maps) returns boolean
language sql stable strict security invoker set search_path='' as $$
  select exists(select 1 from jsonb_array_elements(p_map.template_snapshot->'units') unit
    where (unit->>'cellId',unit->>'suffix',unit->>'code')=(p_booth.cell_key,p_booth.unit_suffix,p_booth.normalized_booth_code));
$$;

create function private.task_entry_booth_note(p_note private.booth_task_notes) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('text',p_note.note,'images',private.field_demand_image_projection('[]'::jsonb,p_note.image_paths),
    'version',p_note.version::text);
$$;

-- Staged uploads carry the actual booth ID so storage can authorize them before the task exists.
create function private.task_entry_image_path(p_path text) returns text[]
language sql immutable strict security invoker set search_path='' as $$
  select regexp_match(p_path,'^([0-9a-f-]{36})/([0-9a-f-]{36})/([0-9a-f-]{36})/([0-9a-f-]{36}|note)/([0-9a-f-]{36})-([0-9a-f-]{36})\.(jpg|jpeg|png|webp|heic|heif)$');
$$;

-- Preserve the path contract used by the existing editor when it retains/removes images.
create or replace function private.field_demand_image_path(p_path text) returns text[]
language sql immutable strict security invoker set search_path='' as $$
  select coalesce(regexp_match(p_path,'^([0-9a-f-]{36})/([0-9a-f-]{36})/([0-9a-f-]{36})/([0-9a-f-]{36})-([0-9a-f-]{36})\.(jpg|jpeg|png|webp|heic|heif)$'),
    case when parts[4]<>'note' then array[parts[1],parts[2],parts[4],parts[5],parts[6],parts[7]] end)
  from private.task_entry_image_path(p_path) as staged(parts);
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
    else exists(select 1 from task_path
      join private.field_task_locations l on l.team_id::text=parts[1] and l.event_id::text=parts[2] and l.task_id::text=parts[3]
      join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(l.team_id,l.event_id,l.task_id)
      where l.archived_at is null and private.my_event_day_operation(l.team_id,l.event_id,l.event_day)
        and case when p_write then parts[4]=(select auth.uid())::text else t.field_request_images ? p_path end)
  end;
$$;

create function private.task_entry_images(p_paths jsonb,p_team_id uuid,p_event_id uuid,p_booth_id uuid,p_target text,p_actor uuid)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_path text;
  v_parts text[];
begin
  if jsonb_typeof(p_paths) is distinct from 'array' then
    raise exception 'Provide a list of attached images.' using errcode='22023';
  end if;
  if jsonb_array_length(p_paths)>10 or exists(select 1 from jsonb_array_elements(p_paths) image where jsonb_typeof(image)<>'string')
    or (select count(distinct value) from jsonb_array_elements_text(p_paths))<>jsonb_array_length(p_paths) then
    raise exception 'Up to ten distinct images are allowed.' using errcode='22023';
  end if;
  for v_path in select value from jsonb_array_elements_text(p_paths) loop
    v_parts:=private.task_entry_image_path(v_path);
    if (v_parts[1],v_parts[2],v_parts[3],v_parts[4],v_parts[5]) is distinct from
        (p_team_id::text,p_event_id::text,p_booth_id::text,p_target,p_actor::text)
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-demand-images' and o.name=v_path
        and o.owner_id=p_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker,false)) then
      raise exception 'An attached image is unavailable.' using errcode='23503';
    end if;
  end loop;
  return p_paths;
end;
$$;

create function private.task_entry_catalog(p_team_id uuid,p_event_id uuid) returns jsonb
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
      'prefix',u.value->>'prefix','number',u.value->'number','suffix',b.unit_suffix)
      || case when n.version is not null then jsonb_build_object('note',private.task_entry_booth_note(n)) else '{}'::jsonb end
      order by u.value->>'prefix',(u.value->>'number')::bigint,b.unit_suffix,b.id) items
    from jsonb_array_elements(h.template_snapshot->'units') u(value)
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,h.map_id)
      and (b.cell_key,b.unit_suffix,b.normalized_booth_code)=(u.value->>'cellId',u.value->>'suffix',u.value->>'code')
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(b.team_id,b.event_id,b.id)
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

create function private.task_entry_add(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_source constant text:='stallrun.task-entry';
  v_command constant text:='task_entry_add';
  v_existing public.operation_receipts%rowtype;
  v_booth public.event_booths%rowtype;
  v_map public.event_maps%rowtype;
  v_day date;
  v_hash text;
  v_name text;
  v_name_ref text;
  v_customer_id uuid;
  v_priority text;
  v_note_command jsonb:=p_command->'boothNote';
  v_note private.booth_task_notes%rowtype;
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
  if not private.task_entry_day_open(p_team_id,p_event_id,v_day) then
    raise exception 'The activity day no longer accepts requests.' using errcode='23514';
  end if;
  v_name:=private.task_entry_customer_name(private.demand_text(p_command->'customerName',1,200,'customer name'));
  v_priority:=p_command->>'priority';
  if v_name='' or v_priority is null or v_priority not in ('high','normal','low') then
    raise exception 'Enter a customer name and a valid priority.' using errcode='22023';
  end if;

  if v_note_command is not null then
    if jsonb_typeof(v_note_command) is distinct from 'object'
      or not (v_note_command ? 'version')
      or jsonb_typeof(v_note_command->'version') not in ('string','null') then
      raise exception 'Provide the current booth note version.' using errcode='22023';
    end if;
    select * into v_note from private.booth_task_notes n where (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,v_booth.id);
    if v_note.version::text is distinct from v_note_command->>'version' then
      raise exception 'The booth note changed. Refresh before saving.' using errcode='40001';
    end if;
    v_note_text:=private.demand_text(v_note_command->'text',0,2000,'booth note');
    v_note_images:=coalesce(v_note.image_paths,'[]'::jsonb)||
      private.task_entry_images(v_note_command->'images',p_team_id,p_event_id,v_booth.id,'note',v_actor);
    select coalesce(jsonb_agg(path order by position),'[]'::jsonb) into v_note_images from (
      select image.path,min(image.position) position from jsonb_array_elements_text(v_note_images) with ordinality image(path,position)
      group by image.path
    ) unique_images;
    if jsonb_array_length(v_note_images)>10 then
      raise exception 'Up to ten booth note images are allowed.' using errcode='22023';
    end if;
    if (v_note_text,v_note_images) is distinct from (coalesce(v_note.note,''),coalesce(v_note.image_paths,'[]'::jsonb)) then
      insert into private.booth_task_notes as current_note(team_id,event_id,event_booth_id,note,image_paths,version)
        values(p_team_id,p_event_id,v_booth.id,v_note_text,v_note_images,1)
      on conflict (team_id,event_id,event_booth_id) do update set
        note=excluded.note,image_paths=excluded.image_paths,version=current_note.version+1;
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
      event_booth_id,resolved_at,customer_id,customer_demand_id)
    values(p_team_id,p_event_id,v_source,v_task_id::text,v_item,encode(sha256(convert_to(v_item::text,'UTF8')),'hex'),
      v_booth.normalized_booth_code,v_item_name,v_quantity,v_limit,v_price,v_priority,v_booth.id,now(),v_customer_id,p_operation_id)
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

create function public.task_entry_catalog(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.task_entry_catalog(p_team_id,p_event_id);
$$;
create function public.task_entry_add(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.task_entry_add(p_team_id,p_event_id,p_operation_id,p_command);
$$;

revoke all on function private.task_entry_customer_name(text),private.task_entry_day_open(uuid,uuid,date),
  private.task_entry_booth_note(private.booth_task_notes),private.task_entry_image_path(text),
  private.task_entry_current_booth(public.event_booths,public.event_maps),
  private.task_entry_images(jsonb,uuid,uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
revoke all on function private.task_entry_catalog(uuid,uuid),public.task_entry_catalog(uuid,uuid),
  private.task_entry_add(uuid,uuid,uuid,jsonb),public.task_entry_add(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function private.task_entry_catalog(uuid,uuid),public.task_entry_catalog(uuid,uuid),
  private.task_entry_add(uuid,uuid,uuid,jsonb),public.task_entry_add(uuid,uuid,uuid,jsonb) to authenticated;

-- Keep the shared field reader and formal settlement on the existing task lines.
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
      'boothCode',l.booth_code,'sourceSystem',coalesce(c.source_system,r.source_system),'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',r.item_name,'quantityRequested',r.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',r.max_unit_price_minor,'priority',r.priority,'requestImage',private.field_demand_image_projection(r.request_images,t.field_request_images),'note',r.note,
      'boothCustomerNote',n.note,'boothImage',coalesce(d.images,'[]'::jsonb),'boothURL',d.booth_url,
      'assignedTo',null,'executionStatus',t.execution_status,'resultStatus',t.result_status)
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId',r.customer_demand_id,
        'referenceUnitPriceMinor',r.reference_unit_price_minor) else '{}'::jsonb end
      || case when booth_note.version is not null then jsonb_build_object('boothTaskNote',private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.halls h on (h.team_id,h.id)=(l.team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(l.team_id,l.event_id,l.source_booth_id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(l.team_id,l.event_id,l.source_booth_id,c.id)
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
      coalesce(l.booth_code,b.normalized_booth_code,r.requested_booth_code) booth_code,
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
    'requestId',l.id,'taskId',l.task_id,'boothId',l.booth_id,'boothCode',l.booth_code,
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

create or replace function private.field_task_activity_kind(p_command_type text) returns text
language sql immutable security invoker set search_path='' as $$
  select case
    when p_command_type in ('field_add','task_entry_add','commit_demand_import') then 'created'
    when p_command_type in ('field_claim','field_handoff','field_task_assign') then 'assignment'
    when p_command_type='field_record' then 'purchase'
    when p_command_type='field_mark' then 'mark'
    when p_command_type='field_task_relocate' then 'location'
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
