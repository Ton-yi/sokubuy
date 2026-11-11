begin;

-- Corrections change the working location of a task without rewriting its imported request.

alter table public.booth_tasks
  add column field_location_day date,
  add column field_location_code text check (field_location_code is null or length(btrim(field_location_code)) between 1 and 80),
  add column field_location_hall_id uuid,
  add column field_request_images jsonb check (field_request_images is null or jsonb_typeof(field_request_images)='array'),
  add column archived_at timestamptz,
  add foreign key (team_id,event_id,field_location_day) references public.event_days(team_id,event_id,day),
  add foreign key (team_id,field_location_hall_id) references public.halls(team_id,id),
  add check (field_location_code is not null or (field_location_day is null and field_location_hall_id is null));

create view private.field_task_locations as
select t.team_id,t.event_id,t.id task_id,t.source_request_id,t.archived_at,
  coalesce(t.field_location_day,original_map.event_day) event_day,
  coalesce(t.field_location_hall_id,original_map.hall_id) hall_id,
  case when t.field_location_code is null then original.id else matched.id end mapped_booth_id,
  case when t.field_location_code is null then original_map.id else target_map.id end map_id,
  original.id source_booth_id,
  case when t.field_location_code is null then original.id else coalesce(matched.id,
    md5(concat_ws('/',t.team_id,t.event_id,coalesce(t.field_location_day,original_map.event_day),
      coalesce(t.field_location_hall_id,original_map.hall_id),t.field_location_code))::uuid) end booth_group_id,
  coalesce(matched.normalized_booth_code,t.field_location_code,original.normalized_booth_code) booth_code
from public.booth_tasks t
join public.event_booths original on (original.team_id,original.event_id,original.id)=(t.team_id,t.event_id,t.event_booth_id)
join public.event_maps original_map on (original_map.team_id,original_map.event_id,original_map.id)=(original.team_id,original.event_id,original.event_map_id)
left join public.event_maps target_map on t.field_location_code is not null
  and (target_map.team_id,target_map.event_id,target_map.hall_id)=(t.team_id,t.event_id,coalesce(t.field_location_hall_id,original_map.hall_id))
  and target_map.event_day is not distinct from coalesce(t.field_location_day,original_map.event_day)
left join public.event_booths matched on (matched.team_id,matched.event_id,matched.event_map_id)=(t.team_id,t.event_id,target_map.id)
  and matched.normalized_booth_code=coalesce(private.demand_booth_code(t.field_location_code,target_map.template_snapshot->'rules'),t.field_location_code);
revoke all on private.field_task_locations from public,anon,authenticated;

create or replace function private.field_task_day(t uuid,e uuid,task uuid) returns date
language sql stable security invoker set search_path='' as $$
  select l.event_day from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(t,e,task);
$$;

create or replace function private.my_field_task_access(t uuid,e uuid,task uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.field_task_locations l
    where (l.team_id,l.event_id,l.task_id)=(t,e,task) and l.archived_at is null
      and private.my_event_day_operation(t,e,l.event_day));
$$;

create function private.my_field_request_access(t uuid,e uuid,r uuid,b uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select case when exists(select 1 from private.field_task_locations l where (l.team_id,l.event_id,l.source_request_id)=(t,e,r))
    then exists(select 1 from private.field_task_locations l where (l.team_id,l.event_id,l.source_request_id)=(t,e,r)
      and l.archived_at is null and private.my_event_day_operation(t,e,l.event_day))
    else private.my_event_booth_access(t,e,b) end;
$$;
revoke all on function private.my_field_request_access(uuid,uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function private.my_field_request_access(uuid,uuid,uuid,uuid) to authenticated;

alter policy event_member_read on public.source_requests using (private.can_read_event(team_id,event_id) or private.my_field_request_access(team_id,event_id,id,event_booth_id));
alter policy event_member_read on public.booth_tasks using (private.can_read_event(team_id,event_id) or private.my_field_task_access(team_id,event_id,id));

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('stallrun-demand-images','stallrun-demand-images',false,10485760,array['image/jpeg','image/png','image/webp','image/heic','image/heif']);

create function private.field_demand_image_path(p_path text) returns text[]
language sql immutable strict security invoker set search_path='' as $$
  select regexp_match(p_path,'^([0-9a-f-]{36})/([0-9a-f-]{36})/([0-9a-f-]{36})/([0-9a-f-]{36})-([0-9a-f-]{36})\.(jpg|jpeg|png|webp|heic|heif)$');
$$;

create function private.field_demand_image_allowed(p_path text,p_write boolean) returns boolean
language sql stable security definer set search_path='' as $$
  with split as (select private.field_demand_image_path(p_path) parts)
  select exists(select 1 from split
    join private.field_task_locations l on l.team_id::text=parts[1] and l.event_id::text=parts[2] and l.task_id::text=parts[3]
    join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(l.team_id,l.event_id,l.task_id)
    where l.archived_at is null and private.my_event_day_operation(l.team_id,l.event_id,l.event_day)
      and case when p_write then parts[4]=(select auth.uid())::text else t.field_request_images ? p_path end);
$$;
revoke all on function private.field_demand_image_path(text),private.field_demand_image_allowed(text,boolean) from public,anon,authenticated;
grant execute on function private.field_demand_image_allowed(text,boolean) to authenticated;

create policy demand_images_read on storage.objects for select to authenticated
  using (bucket_id='stallrun-demand-images' and private.field_demand_image_allowed(name,false));
create policy demand_images_create on storage.objects for insert to authenticated
  with check (bucket_id='stallrun-demand-images' and private.field_demand_image_allowed(name,true));

create function private.field_demand_image_projection(p_original jsonb,p_working jsonb) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select case when p_working is null then p_original else coalesce((
    select jsonb_agg(case when images.value like 'https://%' then coalesce((select image from jsonb_array_elements(p_original) imported(image) where image->>'url'=images.value limit 1),
        jsonb_build_object('url',value,'alt',''))
      else jsonb_build_object('url','','alt','','path',value) end order by position)
    from jsonb_array_elements_text(p_working) with ordinality images(value,position)), '[]'::jsonb) end;
$$;
revoke all on function private.field_demand_image_projection(jsonb,jsonb) from public,anon,authenticated;

create function private.field_task_location_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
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
  v_item jsonb;
  v_original_images jsonb;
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
    or (v_type='remove' and p_command ?| array['targetDay','boothCode','targetBoothId','requestImages'])
    or (v_type='images' and (not (p_command ? 'requestImages') or p_command ?| array['targetDay','boothCode','targetBoothId']))
    or (v_type='relocate' and not (p_command ?| array['targetDay','boothCode','targetBoothId','requestImages'])) then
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
  if p_command ? 'requestImages' then
    if v_count<>1 or jsonb_typeof(p_command->'requestImages') is distinct from 'array' then
      raise exception 'Edit demand images for one task at a time.' using errcode='22023';
    end if;
    v_images := p_command->'requestImages';
    if jsonb_array_length(v_images)>10 or exists (select 1 from jsonb_array_elements(v_images) i where jsonb_typeof(i)<>'string')
      or (select count(distinct value) from jsonb_array_elements_text(v_images))<>jsonb_array_length(v_images) then
      raise exception 'Up to ten distinct demand images are supported.' using errcode='22023';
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
    v_change := jsonb_build_object('entity','booth_task','entityId',v_task.id,'taskId',v_task.id,
      'action',case when v_type='remove' then 'archive' else 'upsert' end,
      'eventDay',v_before.event_day,'fromEventDay',v_before.event_day,'toEventDay',v_target_day,
      'fromBoothCode',v_before.booth_code,'toBoothCode',v_target_code,'taskVersion',(v_task.version+1)::text);
    if v_images is not null then
      select r.request_images into strict v_original_images from public.source_requests r where r.id=v_task.source_request_id;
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
      v_change := v_change || jsonb_build_object('beforeImageCount',jsonb_array_length(coalesce(v_task.field_request_images,v_original_images)),
        'afterImageCount',jsonb_array_length(v_images));
    end if;
    update public.booth_tasks t set
      field_location_day=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_day else t.field_location_day end,
      field_location_code=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_code else t.field_location_code end,
      field_location_hall_id=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_hall else t.field_location_hall_id end,
      field_request_images=coalesce(v_images,t.field_request_images),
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

create function public.field_task_location_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.field_task_location_command(p_team_id,p_event_id,p_operation_id,p_command);
$$;
revoke all on function private.field_task_location_command(uuid,uuid,uuid,jsonb),public.field_task_location_command(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function private.field_task_location_command(uuid,uuid,uuid,jsonb),public.field_task_location_command(uuid,uuid,uuid,jsonb) to authenticated;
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
      'assignedTo',t.assigned_to,'executionStatus',t.execution_status,'resultStatus',t.result_status)
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.halls h on (h.team_id,h.id)=(l.team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(l.team_id,l.event_id,l.source_booth_id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(l.team_id,l.event_id,l.source_booth_id,c.id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
      and l.archived_at is null
      and private.can_operate_event_day(t.team_id,t.event_id,v_user,l.event_day)
    order by t.id limit 100;
end;
$$;

create or replace function private.field_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_final public.settlement_versions%rowtype;
  v_open boolean;
  v_full boolean:=private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_tasks jsonb;
  v_remaining integer;
  v_pending_prices integer;
  v_known numeric;
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  select * into v_final from public.settlement_versions s
  where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  order by s.version desc limit 1;
  v_open := v_event.status not in ('closed','archived') and v_final.id is null;

  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',t.id,'version',t.version::text,'assignedTo',t.assigned_to,
    'executionStatus',t.execution_status,'resultStatus',t.result_status,'provisional',t.provisional_result,
    'purchase',case when p.id is not null then jsonb_build_object(
      'id',p.id,'quantity',p.quantity,'unitPriceMinor',p.unit_price_minor,
      'amountMinor',p.amount_minor,'note',p.note,'resultStatus',p.result_status,
      'recordedBy',p.recorded_by,'recordedAt',p.recorded_at
    ) else null end
  ) order by t.id),'[]'::jsonb),
    count(*) filter (where p.id is null)::integer,
    count(*) filter (where p.id is not null and p.amount_minor is null)::integer,
    coalesce(sum(p.amount_minor),0)
    into v_tasks,v_remaining,v_pending_prices,v_known
  from public.booth_tasks t
  left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
  where (t.team_id,t.event_id)=(p_team_id,p_event_id)
    and t.archived_at is null
    and private.can_operate_event_day(t.team_id,t.event_id,v_user,private.field_task_day(t.team_id,t.event_id,t.id));

  -- Older unresolved requests may not yet have a booth task. They still block
  -- settlement, so report them among the remaining original requests.
  select v_remaining+count(*)::integer into v_remaining from public.source_requests r
  where (r.team_id,r.event_id)=(p_team_id,p_event_id) and (v_full or
    private.can_operate_event_day(r.team_id,r.event_id,v_user,private.event_booth_day(r.team_id,r.event_id,r.event_booth_id))) and not exists(
    select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
  );

  return jsonb_build_object(
    'tasks',v_tasks,'revision',v_event.last_revision::text,'startsAt',v_event.starts_at,
    'canWrite',v_open,
    'canFinalize',v_open and private.can_manage_event(p_team_id,p_event_id),
    'finalized',v_final.id is not null,'settlementId',case when v_full then v_final.id end,
    'remainingCount',v_remaining,'pendingPriceCount',v_pending_prices,
    'knownTotalMinor',case when v_known<=9007199254740991 then v_known end,
    'totalMinor',case when v_full and v_final.id is not null then v_final.total_minor
      when jsonb_array_length(v_tasks)>0 and v_remaining=0 and v_pending_prices=0
        and v_known<=9007199254740991 then v_known end
  );
end;
$$;

create or replace function private.field_task_for_write(p_team_id uuid,p_event_id uuid,p_item jsonb,p_user uuid)
returns public.booth_tasks language plpgsql volatile security invoker set search_path='' as $$
declare v_task public.booth_tasks%rowtype;
begin
  if jsonb_typeof(p_item) is distinct from 'object'
    or jsonb_typeof(p_item->'version') is distinct from 'string'
    or coalesce(p_item->>'version','') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'A task and its current version are required.' using errcode='22023';
  end if;
  select * into v_task from public.booth_tasks t
  where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_item->>'taskId')::uuid);
  if found and not private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),
      private.field_task_day(p_team_id,p_event_id,v_task.id)) then
    raise exception 'The activity task is unavailable.' using errcode='42501';
  end if;
  if v_task.id is null or v_task.archived_at is not null or v_task.version::text is distinct from p_item->>'version'
    or (p_user is not null and v_task.assigned_to is not null and v_task.assigned_to<>p_user) then
    raise exception 'The task is no longer available at this version.' using errcode='40001';
  end if;
  return v_task;
end;
$$;

create or replace function private.field_latest_purchases(p_team_id uuid,p_event_id uuid)
returns setof public.purchase_records language sql stable security invoker set search_path='' as $$
  select p.* from public.purchase_records p
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(p.team_id,p.event_id,p.task_id) and t.archived_at is null
  where (p.team_id,p.event_id)=(p_team_id,p_event_id) and not exists(
    select 1 from public.purchase_records next
    where (next.team_id,next.event_id,next.supersedes_record_id)=(p.team_id,p.event_id,p.id)
  );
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
      r.item_name,r.unit_label,r.quantity_requested,r.max_unit_price_minor,
      case when r.quantity_requested=0 then 0 else r.quantity_requested::numeric*r.max_unit_price_minor end planned,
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
    'referencePriceMinor',l.max_unit_price_minor,'plannedMinor',l.planned::text,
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
    select r.quantity_requested into strict v_requested from public.source_requests r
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
    'unitLabel',r.unit_label,'customerId',r.customer_id,'customerName',c.display_name,
    'recorderName',tm.display_name)
    from public.source_requests r
    left join private.field_task_locations l on (l.team_id,l.event_id,l.source_request_id)=(r.team_id,r.event_id,r.id)
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join public.halls h on (h.team_id,h.id)=(r.team_id,coalesce(l.hall_id,m.hall_id))
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    left join public.team_members tm on (tm.team_id,tm.user_id)=(p_team_id,p_recorder_id)
    where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_request_id);
$$;

create or replace function private.guard_settlement_line() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare parent_status text; r public.purchase_records%rowtype; s public.source_requests%rowtype;
begin
  if tg_op='UPDATE' and (new.team_id,new.event_id,new.settlement_version_id,new.id)
    is distinct from (old.team_id,old.event_id,old.settlement_version_id,old.id) then
    raise exception 'settlement line identity cannot change' using errcode='23514';
  end if;
  if tg_op='DELETE' then
    select v.status into parent_status from public.settlement_versions v where v.team_id=old.team_id
      and v.event_id=old.event_id and v.id=old.settlement_version_id for update;
  else
    select v.status into parent_status from public.settlement_versions v where v.team_id=new.team_id
      and v.event_id=new.event_id and v.id=new.settlement_version_id for update;
  end if;
  if parent_status='finalized' then raise exception 'finalized settlement lines are immutable' using errcode='23514'; end if;
  if tg_op='DELETE' then return old; end if;
  select p.* into r from public.purchase_records p where p.team_id=new.team_id and p.event_id=new.event_id
    and p.id=new.purchase_record_id and p.source_request_id=new.source_request_id;
  if not found or exists (select 1 from public.booth_tasks t
    where (t.team_id,t.event_id,t.id)=(r.team_id,r.event_id,r.task_id) and t.archived_at is not null) then raise exception 'settlement purchase record mismatch' using errcode='23503'; end if;
  select sr.* into s from public.source_requests sr where sr.team_id=new.team_id and sr.event_id=new.event_id and sr.id=new.source_request_id;
  new.quantity := r.quantity; new.unit_price_minor := r.unit_price_minor;
  new.request_snapshot := jsonb_build_object('requestId',s.id,'sourceSystem',s.source_system,
    'externalRequestId',s.external_request_id,'itemName',s.item_name,'quantityRequested',s.quantity_requested,
    'requestedBoothCode',s.requested_booth_code,'eventBoothId',s.event_booth_id,'resultStatus',r.result_status,
    'exceptionReason',r.exception_reason)
    ||private.field_settlement_request_details(r.team_id,r.event_id,r.source_request_id,r.recorded_by);
  return new;
end;
$$;

create or replace function private.guard_settlement_version() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare calculated_total numeric; line_count bigint;
begin
  if tg_op in ('UPDATE','DELETE') and old.status='finalized' then
    raise exception 'finalized settlement version is immutable' using errcode='23514';
  end if;
  if tg_op='DELETE' then return old; end if;
  if tg_op='INSERT' and new.status='finalized' then
    raise exception 'create a draft before finalizing' using errcode='23514';
  end if;
  if new.status='finalized' then
    -- The same lock used by validate_purchase closes the finalize-vs-record race.
    perform 1 from public.events e where e.team_id=new.team_id and e.id=new.event_id for update;
    if exists (select 1 from public.settlement_lines l where l.team_id=new.team_id
      and l.event_id=new.event_id and l.settlement_version_id=new.id
      and l.quantity>0 and (l.unit_price_minor is null or l.amount_minor is null)) then
      raise exception 'positive purchase amounts must be confirmed before finalization' using errcode='23514';
    end if;
    select coalesce(sum(l.amount_minor),0),count(*) into calculated_total,line_count
      from public.settlement_lines l where l.team_id=new.team_id and l.event_id=new.event_id and l.settlement_version_id=new.id;
    if line_count=0 then raise exception 'cannot finalize an empty settlement' using errcode='23514'; end if;
    if calculated_total>9007199254740991 then raise exception 'settlement total exceeds safe integer range' using errcode='23514'; end if;
    if exists (select 1 from public.settlement_lines l join public.purchase_records p
      on p.team_id=l.team_id and p.event_id=l.event_id and p.supersedes_record_id=l.purchase_record_id
      where l.team_id=new.team_id and l.event_id=new.event_id and l.settlement_version_id=new.id) then
      raise exception 'settlement contains a superseded purchase record' using errcode='23514';
    end if;
    if exists (
      select 1 from public.source_requests r where r.team_id=new.team_id and r.event_id=new.event_id
      and not exists (select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id) and t.archived_at is not null)
      and not exists (select 1 from public.purchase_records p where p.team_id=r.team_id and p.event_id=r.event_id
        and p.source_request_id=r.id and not exists (select 1 from public.purchase_records c
          where c.team_id=p.team_id and c.event_id=p.event_id and c.supersedes_record_id=p.id))
    ) then raise exception 'every original request needs an explicit current result before finalization' using errcode='23514'; end if;
    if exists (
      select 1 from public.purchase_records p where p.team_id=new.team_id and p.event_id=new.event_id
      and not exists (select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(p.team_id,p.event_id,p.task_id) and t.archived_at is not null)
      and not exists (select 1 from public.purchase_records c where c.team_id=p.team_id and c.event_id=p.event_id and c.supersedes_record_id=p.id)
      and not exists (select 1 from public.settlement_lines l where l.team_id=p.team_id and l.event_id=p.event_id
        and l.settlement_version_id=new.id and l.purchase_record_id=p.id)
    ) then raise exception 'settlement must include every current purchase result exactly once' using errcode='23514'; end if;
    new.total_minor := calculated_total::bigint;
  end if;
  return new;
end;
$$;

create or replace function private.field_photo_allowed(p_name text,p_write boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := auth.uid();
  v_uuid constant text := '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
  v_path text[];
  v_team uuid;
  v_event uuid;
begin
  if v_user is null or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb then return false; end if;
  v_path := regexp_match(p_name,'^'||v_uuid||'/'||v_uuid||'/'||v_uuid||'/'||v_uuid||'-'||v_uuid||'$');
  if v_path is null then return false; end if;
  v_team := v_path[1]::uuid;
  v_event := v_path[2]::uuid;
  if p_write and (v_path[4]::uuid<>v_user) then
    return false;
  end if;
  return exists(
    select 1 from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(v_team,v_event,v_path[3]::uuid)
      and t.archived_at is null and private.can_operate_event_day(v_team,v_event,v_user,private.field_task_day(t.team_id,t.event_id,t.id))
  );
end;
$$;

create or replace function private.get_field_deferrals(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_access jsonb := private.member_access(p_team_id,p_event_id,v_actor);
  v_manage boolean := coalesce((v_access->>'canManage')::boolean,false);
  v_can_write boolean := private.can_write_field_deferrals(p_team_id,p_event_id,v_actor);
  v_result jsonb;
begin
  if not v_can_write then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select jsonb_build_object(
    'teamId',e.team_id,'eventId',e.id,'userId',v_actor,
    'startsAt',e.starts_at,'endsAt',e.ends_at,'scheduleRevision',e.field_schedule_revision::text,
    'canManage',v_manage,'canWrite',v_can_write,'serverNow',statement_timestamp(),
    'outcomes',coalesce((select jsonb_agg(jsonb_build_object(
      'taskId',o.task_id,'resolution',o.resolution,'resolvedAt',o.resolved_at,'signingNote',o.signing_note
    ) order by o.resolved_at desc,o.task_id)
      from private.field_deferral_outcomes o
      join public.field_deferrals d on (d.team_id,d.event_id,d.task_id)=(o.team_id,o.event_id,o.task_id)
        and d.removed_at is not null and d.revision=o.terminal_revision
      where o.team_id=e.team_id and o.event_id=e.id
        and private.can_operate_event_day(o.team_id,o.event_id,v_actor,private.field_task_day(o.team_id,o.event_id,o.task_id))),'[]'::jsonb),
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'taskId',d.task_id,'eventDay',l.event_day,'dueAt',d.due_at,'leadMinutes',d.lead_minutes,'messageTemplate',d.message_template,
      'signingNote',d.signing_note,'recipientId',d.recipient_id,'revision',d.revision::text,
      'boothCode',l.booth_code,'itemName',r.item_name,'recipientName',tm.display_name,
      'audience',jsonb_strip_nulls(jsonb_build_object('kind',d.audience_kind,'userId',d.audience_user_id,'venueId',d.audience_venue_id)),
      'audienceLabel',case d.audience_kind when 'all' then '全体成员' when 'person' then target.display_name
        when 'venue' then venue.name else tm.display_name end,
      'notifyMe',case d.audience_kind
        when 'all' then true
        when 'person' then d.audience_user_id=v_actor
        when 'venue' then coalesce(v_actor=any(private.event_day_venue_members(d.team_id,d.event_id,l.event_day,d.audience_venue_id)),false)
        else d.recipient_id=v_actor end,
      'canEdit',private.can_operate_event_day(d.team_id,d.event_id,v_actor,l.event_day) and (d.recipient_id=v_actor or v_manage)
    ) order by d.due_at,d.task_id)
      from public.field_deferrals d
      join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
      join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join public.team_members tm on (tm.team_id,tm.user_id)=(d.team_id,d.recipient_id)
      left join public.team_members target on (target.team_id,target.user_id)=(d.team_id,d.audience_user_id)
      left join public.venues venue on (venue.team_id,venue.id)=(d.team_id,d.audience_venue_id)
      where d.team_id=e.team_id and d.event_id=e.id and d.removed_at is null and l.archived_at is null
        and private.can_view_event_day_reminders(d.team_id,d.event_id,v_actor,l.event_day)),'[]'::jsonb)
  ) into v_result from public.events e where e.team_id=p_team_id and e.id=p_event_id;
  return v_result;
end $$;

create or replace function private.write_field_deferral(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_manage boolean;
  v_event public.events%rowtype;
  v_previous private.field_deferral_receipts%rowtype;
  v_existing public.field_deferrals%rowtype;
  v_kind text := p_command->>'kind';
  v_task_id uuid;
  v_revision bigint;
  v_due timestamptz;
  v_event_day date;
  v_start timestamptz;
  v_end timestamptz;
  v_lead integer;
  v_template text;
  v_note text;
  v_audience text;
  v_audience_user uuid;
  v_audience_venue uuid;
  v_resolution text;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or pg_column_size(p_command) > 8192 or v_kind is null or v_kind not in ('schedule','save','remove','resolve') then
    raise exception 'Invalid deferral command.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  select * into strict v_event from public.events where team_id=p_team_id and id=p_event_id;
  v_manage := coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
  if (v_kind='schedule' and not v_manage)
    or (v_kind<>'schedule' and not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor)) then
    raise exception 'The activity does not permit this follow-up action.' using errcode='42501';
  end if;

  select * into v_previous from private.field_deferral_receipts
    where team_id=p_team_id and event_id=p_event_id and operation_id=p_operation_id;
  if found then
    if v_previous.actor_id<>v_actor or v_previous.command is distinct from p_command then
      raise exception 'Operation identifier already used.' using errcode='22023';
    end if;
    return private.get_field_deferrals(p_team_id,p_event_id);
  end if;

  v_revision := (p_command->>'revision')::bigint;
  if v_kind='schedule' then
    v_start := (p_command->>'startsAt')::timestamptz;
    v_end := (p_command->>'endsAt')::timestamptz;
    if v_revision is distinct from v_event.field_schedule_revision then
      raise exception 'Activity schedule changed.' using errcode='40001';
    end if;
    if v_start is null or v_end is null or not isfinite(v_start) or not isfinite(v_end) or v_start>=v_end then
      raise exception 'Activity start and end times are required.' using errcode='22023';
    end if;
    if exists (select 1 from public.field_deferrals d
        join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
        join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
        where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.removed_at is null
          and (l.event_day is null or l.event_day between (v_start at time zone 'Asia/Tokyo')::date and (v_end at time zone 'Asia/Tokyo')::date)
          and not exists(select 1 from public.event_days day where
            (day.team_id,day.event_id,day.day)=(l.team_id,l.event_id,l.event_day) and day.hours_revision>0)
          and d.due_at not between v_start+interval '1 hour' and v_end+interval '1 hour') then
      raise exception 'A scheduled follow-up is outside the new activity time range.' using errcode='22023';
    end if;
    update public.events set starts_at=v_start,ends_at=v_end,field_schedule_revision=field_schedule_revision+1
      where team_id=p_team_id and id=p_event_id;
  else
    v_task_id := (p_command->>'taskId')::uuid;
    select l.event_day into v_event_day from public.booth_tasks t
      join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_task_id) and l.archived_at is null;
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_event_day) then
      raise exception 'The activity task is unavailable.' using errcode='42501';
    end if;
    select * into v_existing from public.field_deferrals d where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task_id);
    if v_existing.task_id is not null and v_existing.removed_at is null then
      if v_existing.recipient_id<>v_actor and not v_manage then
        raise exception 'Only the follow-up recipient or an activity manager can edit it.' using errcode='42501';
      end if;
      if v_revision is distinct from v_existing.revision then
        raise exception 'Follow-up changed.' using errcode='40001';
      end if;
    elsif v_revision is not null or v_kind in ('remove','resolve') then
      raise exception 'Follow-up changed.' using errcode='40001';
    end if;

    if v_kind in ('remove','resolve') then
      if v_kind='resolve' then
        v_resolution := p_command->>'resolution';
        if v_resolution is null or v_resolution not in ('signed','cancelled') then
          raise exception 'Invalid follow-up resolution.' using errcode='22023';
        end if;
        insert into private.field_deferral_outcomes(
          team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note
        ) values(p_team_id,p_event_id,v_task_id,v_existing.revision+1,v_resolution,now(),v_actor,v_existing.signing_note);
      end if;
      update public.field_deferrals set removed_at=now(),updated_at=now(),revision=revision+1
        where (team_id,event_id,task_id)=(p_team_id,p_event_id,v_task_id);
    else
      v_due := (p_command->>'dueAt')::timestamptz;
      v_lead := (p_command->>'leadMinutes')::integer;
      v_template := btrim(p_command->>'messageTemplate');
      v_note := coalesce(btrim(p_command->>'signingNote'),'');
      v_audience := p_command->'audience'->>'kind';
      v_audience_user := (p_command->'audience'->>'userId')::uuid;
      v_audience_venue := (p_command->'audience'->>'venueId')::uuid;
      if not private.field_deferral_time_allowed(v_event,v_event_day,v_due)
        or v_lead is null or v_lead not between 0 and 45 or v_lead % 5 <> 0
        or v_template is null or length(v_template) not between 1 and 300 or length(v_note)>500
        or v_audience is null or v_audience not in ('self','all','person','venue')
        or (v_audience='person') is distinct from (v_audience_user is not null)
        or (v_audience='venue') is distinct from (v_audience_venue is not null) then
        raise exception 'Invalid follow-up time or reminder.' using errcode='22023';
      end if;
      if v_audience='person' and not private.can_view_event_day_reminders(p_team_id,p_event_id,v_audience_user,v_event_day) then
        raise exception 'The reminder participant is unavailable.' using errcode='22023';
      end if;
      if v_audience='venue' and not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
          where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,v_audience_venue)
            and m.event_day is not distinct from v_event_day) then
        raise exception 'The reminder venue is unavailable.' using errcode='22023';
      end if;
      insert into public.field_deferrals as d(team_id,event_id,task_id,recipient_id,due_at,lead_minutes,message_template,signing_note,
          audience_kind,audience_user_id,audience_venue_id)
      values(p_team_id,p_event_id,v_task_id,v_actor,v_due,v_lead,v_template,v_note,v_audience,v_audience_user,v_audience_venue)
      on conflict (team_id,event_id,task_id) do update set
        recipient_id=case when d.removed_at is null and v_audience<>'self' then d.recipient_id else excluded.recipient_id end,
        due_at=excluded.due_at,lead_minutes=excluded.lead_minutes,message_template=excluded.message_template,
        audience_kind=excluded.audience_kind,audience_user_id=excluded.audience_user_id,audience_venue_id=excluded.audience_venue_id,
        signing_note=excluded.signing_note,revision=d.revision+1,updated_at=now(),removed_at=null;
    end if;
  end if;
  insert into private.field_deferral_receipts(team_id,event_id,operation_id,actor_id,command)
    values(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
  return private.get_field_deferrals(p_team_id,p_event_id);
end $$;

create or replace function private.field_deferral_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path='' as $$
  with eligible_subscribers as (
    select s.id,s.user_id,s.enrolled_at from private.field_push_subscriptions s
    where p_subscription_id is null or s.id=p_subscription_id
  )
  select s.id,'deferral'::text,d.team_id,d.event_id,d.task_id,
    extract(epoch from d.due_at)::text||':'||d.lead_minutes::text,
    case when private.can_operate_event_day(d.team_id,d.event_id,s.user_id,l.event_day)
      and l.map_id is not null then l.map_id else coalesce((
        select allowed.id from public.event_maps allowed
        where (allowed.team_id,allowed.event_id)=(d.team_id,d.event_id)
          and private.can_operate_event_day(d.team_id,d.event_id,s.user_id,allowed.event_day)
        order by allowed.event_day,allowed.created_at,allowed.id limit 1
      ),l.map_id) end,d.task_id,'StallRun · 滞后提醒'::text,
    replace(replace(replace(d.message_template,'{booth}',l.booth_code),
      '{time}',to_char(d.due_at at time zone 'Asia/Tokyo','HH24:MI')),'{lead}',d.lead_minutes::text),
    d.due_at - make_interval(mins=>d.lead_minutes)
  from public.field_deferrals d
  join public.events e on (e.team_id,e.id)=(d.team_id,d.event_id)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
  join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
  join eligible_subscribers s on s.enrolled_at<=d.due_at
  where (p_kind is null or p_kind='deferral')
    and (p_team_id is null or d.team_id=p_team_id) and (p_event_id is null or d.event_id=p_event_id)
    and (p_subject_id is null or d.task_id=p_subject_id)
    and d.removed_at is null and l.archived_at is null and e.status<>'archived'
    and statement_timestamp()>=d.due_at - make_interval(mins=>d.lead_minutes)
    and statement_timestamp()<=greatest(d.due_at,e.ends_at+interval '1 hour')+interval '1 hour'
    and private.can_view_event_day_reminders(d.team_id,d.event_id,s.user_id,l.event_day)
    and case d.audience_kind
      when 'self' then d.recipient_id=s.user_id
      when 'venue' then s.user_id=any(private.event_day_venue_members(d.team_id,d.event_id,l.event_day,d.audience_venue_id))
      else (d.audience_kind='all' or d.audience_user_id=s.user_id)
    end;
$$;

create or replace function private.send_field_chat_room_message_with_targets(
  p_team_id uuid,p_event_id uuid,p_room_id uuid,p_operation_id uuid,p_expected_user uuid,p_kind text,p_body text,
  p_task_id uuid,p_images text[],p_mention_users uuid[],p_mention_all boolean,p_mention_venue_id uuid,p_mention_hall_ids uuid[]
) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_body text:=btrim(coalesce(p_body,''));
  v_images text[]:=coalesce(p_images,array[]::text[]);
  v_users uuid[]:=coalesce(p_mention_users,array[]::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false) or p_kind='rescue';
  v_halls uuid[]:=coalesce(p_mention_hall_ids,array[]::uuid[]);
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
  if p_operation_id is null or p_team_id is null or p_event_id is null
    or p_kind is null or p_kind not in ('message','rescue') or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40 or cardinality(v_halls)>40
    or (v_body='' and p_task_id is null and cardinality(v_images)=0)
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
  v_hash:=encode(sha256(convert_to(v_payload::text,'UTF8')),'hex');
  select * into v_existing from public.field_chat_messages m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.room_id<>p_room_id or v_existing.author_id<>v_actor or v_existing.payload_hash<>v_hash then
      raise exception 'The chat operation is already used.' using errcode='23505';
    end if;
    return private.field_chat_message_json(v_existing,v_actor);
  end if;
  if p_task_id is not null then
    select l.booth_code||' · '||r.item_name into v_label
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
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
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-field-chat' and o.name=v_path and o.owner_id=v_actor::text) then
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
    team_id,event_id,room_id,id,author_id,author_name,kind,body,task_id,task_label,image_paths,mention_labels,mention_venue_id,payload_hash
  ) values (p_team_id,p_event_id,p_room_id,p_operation_id,v_actor,v_name,p_kind,v_body,p_task_id,v_label,v_images,v_labels,p_mention_venue_id,v_hash)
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
  return private.field_chat_message_json(v_existing,v_actor);
end;
$$;

notify pgrst,'reload schema';

-- Append task conversations and a private-to-recipient realtime notification feed.

create table public.field_task_comments (
  team_id uuid not null,
  event_id uuid not null,
  task_id uuid not null,
  id uuid not null,
  author_id uuid not null,
  author_name text not null,
  body text not null check (length(body)<=3000),
  image_paths text[] not null check (cardinality(image_paths)<=3),
  mention_user_ids uuid[] not null check (cardinality(mention_user_ids)<=40),
  mention_all boolean not null,
  mention_hall_ids uuid[] not null check (cardinality(mention_hall_ids)<=40),
  mention_labels text[] not null,
  created_at timestamptz not null,
  edited_at timestamptz,
  version bigint not null default 1 check (version>0),
  primary key (team_id,event_id,id),
  foreign key (team_id,event_id,task_id) references public.booth_tasks(team_id,event_id,id),
  foreign key (team_id,author_id) references public.team_members(team_id,user_id),
  check (body<>'' or cardinality(image_paths)>0)
);
create index field_task_comments_timeline
  on public.field_task_comments(team_id,event_id,task_id,created_at desc,id desc);
create index field_task_comments_author on public.field_task_comments(team_id,author_id);
alter table public.field_task_comments enable row level security;
revoke all on public.field_task_comments from public,anon,authenticated;
grant select on public.field_task_comments to authenticated;
create policy field_task_comment_read on public.field_task_comments for select to authenticated
  using (private.my_field_task_access(team_id,event_id,task_id));

-- Replay retains the exact result even if the author has edited it again.
-- The public receipt only exposes identifiers, not superseded comment content.
create table private.field_task_comment_history (
  team_id uuid not null,
  event_id uuid not null,
  operation_id uuid not null,
  comment_id uuid not null,
  snapshot jsonb not null check (jsonb_typeof(snapshot)='object'),
  primary key (team_id,event_id,operation_id),
  foreign key (team_id,event_id,comment_id) references public.field_task_comments(team_id,event_id,id)
);
create index field_task_comment_history_comment on private.field_task_comment_history(team_id,event_id,comment_id);
alter table private.field_task_comment_history enable row level security;
revoke all on private.field_task_comment_history from public,anon,authenticated;
create trigger field_task_comment_history_immutable before update or delete on private.field_task_comment_history
  for each row execute function private.reject_mutation();

create table public.field_task_notifications (
  team_id uuid not null,
  event_id uuid not null,
  task_id uuid not null,
  id uuid not null default gen_random_uuid(),
  sequence bigint generated always as identity,
  recipient_id uuid not null,
  actor_id uuid not null,
  actor_name text not null,
  operation_id uuid not null,
  kind text not null check (kind in ('mention','assignment','progress')),
  body text not null check (length(body) between 1 and 500),
  comment_id uuid,
  created_at timestamptz not null default clock_timestamp(),
  primary key (team_id,event_id,id),
  unique (team_id,event_id,task_id,recipient_id,operation_id),
  foreign key (team_id,event_id,task_id) references public.booth_tasks(team_id,event_id,id),
  foreign key (team_id,event_id,comment_id) references public.field_task_comments(team_id,event_id,id),
  foreign key (team_id,recipient_id) references public.team_members(team_id,user_id),
  foreign key (team_id,actor_id) references public.team_members(team_id,user_id)
);
create index field_task_notifications_recipient
  on public.field_task_notifications(team_id,event_id,recipient_id,sequence desc);
create index field_task_notifications_comment
  on public.field_task_notifications(team_id,event_id,comment_id) where comment_id is not null;
create index field_task_notifications_actor on public.field_task_notifications(team_id,actor_id);
alter table public.field_task_notifications enable row level security;
revoke all on public.field_task_notifications from public,anon,authenticated;
grant select on public.field_task_notifications to authenticated;
create policy field_task_notification_read on public.field_task_notifications for select to authenticated
  using (recipient_id=(select auth.uid()) and private.my_field_task_access(team_id,event_id,task_id));

create function private.require_field_task_comment_day(t uuid,e uuid,task uuid,actor uuid)
returns date language plpgsql stable security invoker set search_path='' as $$
declare v_day date;
begin
  if not exists(select 1 from public.booth_tasks b where (b.team_id,b.event_id,b.id)=(t,e,task)) then
    raise exception 'The activity task is unavailable.' using errcode='42501';
  end if;
  v_day:=private.field_task_day(t,e,task);
  if not private.can_operate_event_day(t,e,actor,v_day) then
    raise exception 'The activity task is unavailable.' using errcode='42501';
  end if;
  return v_day;
end;
$$;

create function private.enqueue_field_task_notifications(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_operation_id uuid,p_actor_id uuid,
  p_recipients uuid[],p_kind text,p_body text,p_comment_id uuid default null
) returns void language plpgsql volatile security invoker set search_path='' as $$
declare v_day date; v_actor_name text;
begin
  if coalesce(cardinality(p_recipients),0)=0 then return; end if;
  -- Serialize sequence allocation within this event, including caller retries.
  perform 1 from public.events where (team_id,id)=(p_team_id,p_event_id) for update;
  v_day:=private.field_task_day(p_team_id,p_event_id,p_task_id);
  select display_name into strict v_actor_name from public.team_members where (team_id,user_id)=(p_team_id,p_actor_id);
  insert into public.field_task_notifications
    (team_id,event_id,task_id,recipient_id,actor_id,actor_name,operation_id,kind,body,comment_id)
    select p_team_id,p_event_id,p_task_id,r.user_id,p_actor_id,v_actor_name,p_operation_id,p_kind,left(p_body,500),p_comment_id
    from (select distinct user_id from unnest(p_recipients) as recipients(user_id)) r
    where r.user_id<>p_actor_id and private.can_operate_event_day(p_team_id,p_event_id,r.user_id,v_day)
    on conflict (team_id,event_id,task_id,recipient_id,operation_id) do nothing;
end;
$$;

-- Assignment migration replaces this hook with the task's current explicit recipients.
create function private.field_task_assignees_for_notification(t uuid,e uuid,task uuid)
returns uuid[] language sql stable security invoker set search_path='' as $$select '{}'::uuid[]$$;

create function private.field_task_comment_image_path(p_path text)
returns boolean language sql immutable security invoker set search_path='' as $$
  select coalesce(p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){5}[1-3]-[0-9a-f]{64}\.(jpg|png|webp|gif)$',false);
$$;

create function private.can_access_field_task_comment_image(p_path text,p_upload boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare v_team uuid; v_event uuid; v_task uuid;
begin
  if not private.field_task_comment_image_path(p_path)
    or (select auth.jwt())->'is_anonymous' is distinct from 'false'::jsonb then return false; end if;
  v_team:=split_part(p_path,'/',1)::uuid;
  v_event:=split_part(p_path,'/',2)::uuid;
  v_task:=split_part(p_path,'/',4)::uuid;
  if not private.my_field_task_access(v_team,v_event,v_task) then return false; end if;
  if p_upload then
    return split_part(p_path,'/',3)=(select auth.uid())::text and
      exists(select 1 from public.booth_tasks b where (b.team_id,b.event_id,b.id)=(v_team,v_event,v_task));
  end if;
  return exists(select 1 from public.field_task_comments c
    where (c.team_id,c.event_id,c.task_id)=(v_team,v_event,v_task) and p_path=any(c.image_paths));
end;
$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values ('stallrun-field-task-comments','stallrun-field-task-comments',false,8388608,
  array['image/jpeg','image/png','image/webp','image/gif']);
create policy field_task_comment_image_upload on storage.objects for insert to authenticated
  with check (bucket_id='stallrun-field-task-comments' and owner_id=(select auth.uid())::text
    and private.can_access_field_task_comment_image(name,true));
create policy field_task_comment_image_read on storage.objects for select to authenticated
  using (bucket_id='stallrun-field-task-comments' and private.can_access_field_task_comment_image(name,false));

create function private.field_task_comment_json(c public.field_task_comments)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('id',c.id,'taskId',c.task_id,'authorId',c.author_id,'authorName',c.author_name,
    'body',c.body,'images',c.image_paths,'mentionUserIds',c.mention_user_ids,'mentionAll',c.mention_all,
    'mentionHallIds',c.mention_hall_ids,'mentionLabels',c.mention_labels,'createdAt',c.created_at,
    'editedAt',c.edited_at,'version',c.version::text);
$$;

create function private.list_field_task_comments(t uuid,e uuid,task uuid,p_before timestamptz,p_before_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_field_task_comment_day(t,e,task,private.member_actor());
  if (p_before is null)<>(p_before_id is null) then
    raise exception 'A timestamp and comment cursor are both required.' using errcode='22023';
  end if;
  return (select coalesce(jsonb_agg(private.field_task_comment_json(c.comment) order by c.created_at desc,c.id desc),'[]'::jsonb)
    from (select c as comment,c.created_at,c.id from public.field_task_comments c
      where (c.team_id,c.event_id,c.task_id)=(t,e,task)
        and (p_before is null or (c.created_at,c.id)<(p_before,p_before_id))
      order by c.created_at desc,c.id desc limit 100) c);
end;
$$;

create function private.get_field_task_comment(t uuid,e uuid,task uuid,p_comment_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  perform private.require_field_task_comment_day(t,e,task,private.member_actor());
  return (select private.field_task_comment_json(c) from public.field_task_comments c
    where (c.team_id,c.event_id,c.task_id,c.id)=(t,e,task,p_comment_id));
end;
$$;

create function private.field_task_comment_day_halls(t uuid,e uuid,d date)
returns table (id uuid,name text,venue_name text) language sql stable security invoker set search_path='' as $$
  select distinct h.id,h.name,v.name from public.event_maps m
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
  where (m.team_id,m.event_id)=(t,e) and m.event_day is not distinct from d;
$$;

create function private.list_field_task_comment_targets(t uuid,e uuid,task uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_day date:=private.require_field_task_comment_day(t,e,task,private.member_actor());
begin
  return jsonb_build_object(
    'members',(select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name)
      order by m.display_name,m.user_id),'[]'::jsonb) from private.event_day_participants(t,e,v_day) m),
    'halls',(select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'venueName',h.venue_name)
      order by h.venue_name,h.name,h.id),'[]'::jsonb) from private.field_task_comment_day_halls(t,e,v_day) h));
end;
$$;

create function private.field_task_comment_recipients(
  t uuid,e uuid,d date,actor uuid,p_users uuid[],p_all boolean,p_halls uuid[]
) returns uuid[] language sql stable security invoker set search_path='' as $$
  select coalesce(array_agg(m.user_id order by m.user_id),'{}'::uuid[])
  from private.event_day_participants(t,e,d) m
  where m.user_id<>actor and (p_all or m.user_id=any(p_users) or exists(
    select 1 from private.field_presence p
    where (p.team_id,p.event_id,p.user_id)=(t,e,m.user_id)
      and p.event_day is not distinct from d and p.hall_id=any(p_halls)));
$$;

create function private.write_field_task_comment(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_operation_id uuid,p_expected_user uuid,
  p_comment_id uuid,p_expected_version text,p_body text,p_images text[],p_mention_users uuid[],
  p_mention_all boolean,p_mention_hall_ids uuid[]
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_day date;
  v_at timestamptz;
  v_author_name text;
  v_command text:=case when p_comment_id is null then 'field_comment_add' else 'field_comment_edit' end;
  v_body text:=btrim(coalesce(p_body,''),E' \t\n\r');
  v_images text[]:=coalesce(p_images,'{}'::text[]);
  v_users uuid[]:=coalesce(p_mention_users,'{}'::uuid[]);
  v_all boolean:=coalesce(p_mention_all,false);
  v_halls uuid[]:=coalesce(p_mention_hall_ids,'{}'::uuid[]);
  v_labels text[];
  v_hall_labels text[];
  v_prior_recipients uuid[]:='{}';
  v_recipients uuid[];
  v_path text;
  v_hash text;
  v_comment public.field_task_comments%rowtype;
  v_receipt public.operation_receipts%rowtype;
  v_response jsonb;
  v_revision bigint;
begin
  if v_actor is distinct from p_expected_user then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  if p_operation_id is null or p_task_id is null or length(v_body)>3000
    or cardinality(v_images)>3 or cardinality(v_users)>40 or cardinality(v_halls)>40
    or (v_body='' and cardinality(v_images)=0)
    or (p_comment_id is not null and coalesce(p_expected_version,'') !~ '^[1-9][0-9]{0,18}$')
    or (p_comment_id is null and p_expected_version is not null)
    or cardinality(v_images)<>(select count(distinct path) from unnest(v_images) images(path))
    or cardinality(v_users)<>(select count(distinct id) from unnest(v_users) users(id))
    or cardinality(v_halls)<>(select count(distinct id) from unnest(v_halls) halls(id)) then
    raise exception 'Provide a valid comment, attachments and mentions.' using errcode='22023';
  end if;
  select coalesce(array_agg(id order by id),'{}'::uuid[]) into v_users from unnest(v_users) users(id);
  select coalesce(array_agg(id order by id),'{}'::uuid[]) into v_halls from unnest(v_halls) halls(id);
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]||v_users);
  v_day:=private.require_field_task_comment_day(p_team_id,p_event_id,p_task_id,v_actor);

  v_hash:=encode(sha256(convert_to(jsonb_build_array(p_task_id,p_comment_id,p_expected_version,
    v_body,v_images,v_users,v_all,v_halls)::text,'UTF8')),'hex');
  select * into v_receipt from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_receipt.actor_id,v_receipt.command_type,v_receipt.payload_hash) is distinct from (v_actor,v_command,v_hash) then
      raise exception 'The comment operation is already used.' using errcode='23505';
    end if;
    select h.snapshot into strict v_response from private.field_task_comment_history h
      where (h.team_id,h.event_id,h.operation_id)=(p_team_id,p_event_id,p_operation_id);
    return v_response;
  end if;

  if p_comment_id is not null then
    select * into v_comment from public.field_task_comments c
      where (c.team_id,c.event_id,c.task_id,c.id)=(p_team_id,p_event_id,p_task_id,p_comment_id);
    if not found or v_comment.author_id<>v_actor then
      raise exception 'Only the author may edit the comment.' using errcode='42501';
    end if;
    if v_comment.version::text<>p_expected_version then
      raise exception 'The comment changed. Load the newest version before editing.' using errcode='40001';
    end if;
    v_prior_recipients:=private.field_task_comment_recipients(p_team_id,p_event_id,v_day,v_actor,
      v_comment.mention_user_ids,v_comment.mention_all,v_comment.mention_hall_ids);
  end if;

  if exists(select 1 from unnest(v_users) input(id)
    where not private.can_operate_event_day(p_team_id,p_event_id,input.id,v_day)
      and not coalesce(input.id=any(v_comment.mention_user_ids),false)) then
    raise exception 'A mentioned member is unavailable.' using errcode='22023';
  end if;
  if exists(select 1 from unnest(v_halls) input(id)
    where not exists(select 1 from private.field_task_comment_day_halls(p_team_id,p_event_id,v_day) h where h.id=input.id)
      and not coalesce(input.id=any(v_comment.mention_hall_ids),false)) then
    raise exception 'A mentioned hall is unavailable.' using errcode='22023';
  end if;

  foreach v_path in array v_images loop
    if coalesce(v_path=any(v_comment.image_paths),false) then continue; end if;
    if not private.field_task_comment_image_path(v_path)
      or split_part(v_path,'/',1)<>p_team_id::text
      or split_part(v_path,'/',2)<>p_event_id::text
      or split_part(v_path,'/',3)<>v_actor::text
      or split_part(v_path,'/',4)<>p_task_id::text
      or split_part(v_path,'/',5)<>p_operation_id::text
      or not exists(select 1 from storage.objects o
        where o.bucket_id='stallrun-field-task-comments' and o.name=v_path and o.owner_id=v_actor::text) then
      raise exception 'A comment image upload is unavailable.' using errcode='22023';
    end if;
  end loop;

  select coalesce(array_agg(m.display_name order by m.display_name,m.user_id),'{}'::text[]) into v_labels
  from public.team_members m where m.team_id=p_team_id and m.user_id=any(v_users);
  if v_all then v_labels:=array_prepend('全体成员',v_labels); end if;
  select coalesce(array_agg(case when hall.same_name>1 then hall.name||'（'||hall.venue_name||'）' else hall.name end
    order by hall.venue_name,hall.name,hall.id),'{}'::text[]) into v_hall_labels
  from (select h.id,h.name,v.name as venue_name,count(*) over (partition by h.name) as same_name
    from public.halls h join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    where h.team_id=p_team_id and (h.id=any(v_halls) or exists(
      select 1 from private.field_task_comment_day_halls(p_team_id,p_event_id,v_day) day_hall where day_hall.id=h.id))) hall
  where hall.id=any(v_halls);
  v_labels:=v_labels||v_hall_labels;

  v_at:=clock_timestamp();
  if p_comment_id is null then
    select display_name into strict v_author_name from public.team_members
      where (team_id,user_id)=(p_team_id,v_actor);
    insert into public.field_task_comments (team_id,event_id,task_id,id,author_id,author_name,body,image_paths,
      mention_user_ids,mention_all,mention_hall_ids,mention_labels,created_at)
    values(p_team_id,p_event_id,p_task_id,p_operation_id,v_actor,v_author_name,v_body,v_images,v_users,v_all,v_halls,v_labels,v_at)
    returning * into v_comment;
  else
    update public.field_task_comments c set body=v_body,image_paths=v_images,mention_user_ids=v_users,
      mention_all=v_all,mention_hall_ids=v_halls,mention_labels=v_labels,edited_at=v_at,version=c.version+1
      where (c.team_id,c.event_id,c.task_id,c.id)=(p_team_id,p_event_id,p_task_id,p_comment_id)
      returning * into strict v_comment;
  end if;

  select coalesce(array_agg(r.id),'{}'::uuid[]) into v_recipients
    from unnest(private.field_task_comment_recipients(p_team_id,p_event_id,v_day,v_actor,v_users,v_all,v_halls)) r(id)
    where not r.id=any(v_prior_recipients);
  perform private.enqueue_field_task_notifications(p_team_id,p_event_id,p_task_id,p_operation_id,v_actor,
    v_recipients,'mention',coalesce(nullif(v_body,''),'添加了图片评论'),v_comment.id);
  perform private.enqueue_field_task_notifications(p_team_id,p_event_id,p_task_id,p_operation_id,v_actor,
    private.field_task_assignees_for_notification(p_team_id,p_event_id,p_task_id),'progress',
    case when p_comment_id is null then '追加了任务评论' else '编辑了任务评论' end,v_comment.id);

  insert into public.event_changes(team_id,event_id,op_id,command_type,created_at,changes)
  values(p_team_id,p_event_id,p_operation_id,v_command,v_at,jsonb_build_array(jsonb_build_object(
    'entity','task_comment','entityId',v_comment.id,'action','upsert','taskId',p_task_id,'eventDay',v_day,
    'version',v_comment.version::text)))
  returning revision into v_revision;
  v_response:=private.field_task_comment_json(v_comment);
  insert into private.field_task_comment_history(team_id,event_id,operation_id,comment_id,snapshot)
    values(p_team_id,p_event_id,p_operation_id,v_comment.id,v_response);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response,completed_at)
  values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,jsonb_build_object(
    'taskId',p_task_id,'commentId',v_comment.id,'version',v_comment.version::text),v_at);
  return v_response;
end;
$$;

create function private.search_field_task_comments(t uuid,e uuid,p_day date,p_query text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor(); v_query text:=btrim(lower(normalize(coalesce(p_query,''),NFKC)));
begin
  if not private.has_full_event_access(t,e,v_actor) and not private.has_day_event_access(t,e,v_actor)
    or (p_day is not null and not private.can_operate_event_day(t,e,v_actor,p_day)) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  if length(v_query)>500 then raise exception 'The search is too long.' using errcode='22023'; end if;
  if v_query='' then return '[]'::jsonb; end if;
  return (
    with terms as (
      select distinct term from regexp_split_to_table(v_query,'[[:space:]]+') as parts(term) where term<>''
    ), task_days as materialized (
      select b.id,private.field_task_day(t,e,b.id) as day from public.booth_tasks b where (b.team_id,b.event_id)=(t,e)
    ), allowed as materialized (
      select b.id from task_days b
      where (p_day is null or b.day=p_day) and private.can_operate_event_day(t,e,v_actor,b.day)
    ), text_matches as (
      select distinct c.task_id,terms.term
      from allowed a join public.field_task_comments c on (c.team_id,c.event_id,c.task_id)=(t,e,a.id)
      join terms on strpos(lower(normalize(c.body,NFKC)),terms.term)>0
    ), by_task as (
      select task_id,array_agg(term order by term) as terms from text_matches group by task_id
    )
    select coalesce(jsonb_agg(jsonb_build_object('taskId',task_id,'terms',terms) order by task_id),'[]'::jsonb) from by_task
  );
end;
$$;

create function private.list_field_task_notifications(t uuid,e uuid,p_after bigint)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  if not private.has_full_event_access(t,e,v_actor) and not private.has_day_event_access(t,e,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id',n.id,'sequence',n.sequence::text,'taskId',n.task_id,'actorId',n.actor_id,'actorName',n.actor_name,
    'kind',n.kind,'body',n.body,'commentId',n.comment_id,'createdAt',n.created_at) order by n.sequence),'[]'::jsonb)
    from (select * from public.field_task_notifications f
      where (f.team_id,f.event_id,f.recipient_id)=(t,e,v_actor) and (p_after is null or f.sequence>p_after)
        and private.can_operate_event_day(t,e,v_actor,private.field_task_day(t,e,f.task_id))
      order by case when p_after is null then f.sequence end desc,f.sequence
      limit 100) n);
end;
$$;

create function public.list_field_task_comments(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_before timestamptz default null,p_before_id uuid default null
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_task_comments(p_team_id,p_event_id,p_task_id,p_before,p_before_id);
$$;
create function public.get_field_task_comment(p_team_id uuid,p_event_id uuid,p_task_id uuid,p_comment_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.get_field_task_comment(p_team_id,p_event_id,p_task_id,p_comment_id);
$$;
create function public.list_field_task_comment_targets(p_team_id uuid,p_event_id uuid,p_task_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_task_comment_targets(p_team_id,p_event_id,p_task_id);
$$;
create function public.write_field_task_comment(
  p_team_id uuid,p_event_id uuid,p_task_id uuid,p_operation_id uuid,p_expected_user uuid,
  p_comment_id uuid,p_expected_version text,p_body text,p_images text[],p_mention_users uuid[],
  p_mention_all boolean,p_mention_hall_ids uuid[]
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.write_field_task_comment(p_team_id,p_event_id,p_task_id,p_operation_id,p_expected_user,
    p_comment_id,p_expected_version,p_body,p_images,p_mention_users,p_mention_all,p_mention_hall_ids);
$$;
create function public.search_field_task_comments(p_team_id uuid,p_event_id uuid,p_day date,p_query text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.search_field_task_comments(p_team_id,p_event_id,p_day,p_query);
$$;
create function public.list_field_task_notifications(p_team_id uuid,p_event_id uuid,p_after bigint default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_task_notifications(p_team_id,p_event_id,p_after);
$$;

revoke all on function
  private.require_field_task_comment_day(uuid,uuid,uuid,uuid),
  private.enqueue_field_task_notifications(uuid,uuid,uuid,uuid,uuid,uuid[],text,text,uuid),
  private.field_task_assignees_for_notification(uuid,uuid,uuid),
  private.field_task_comment_image_path(text),private.can_access_field_task_comment_image(text,boolean),
  private.field_task_comment_json(public.field_task_comments),private.field_task_comment_day_halls(uuid,uuid,date),
  private.field_task_comment_recipients(uuid,uuid,date,uuid,uuid[],boolean,uuid[]),
  private.list_field_task_comments(uuid,uuid,uuid,timestamptz,uuid),public.list_field_task_comments(uuid,uuid,uuid,timestamptz,uuid),
  private.get_field_task_comment(uuid,uuid,uuid,uuid),public.get_field_task_comment(uuid,uuid,uuid,uuid),
  private.list_field_task_comment_targets(uuid,uuid,uuid),public.list_field_task_comment_targets(uuid,uuid,uuid),
  private.write_field_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]),
  public.write_field_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]),
  private.search_field_task_comments(uuid,uuid,date,text),public.search_field_task_comments(uuid,uuid,date,text),
  private.list_field_task_notifications(uuid,uuid,bigint),public.list_field_task_notifications(uuid,uuid,bigint)
from public,anon,authenticated;
grant execute on function
  private.can_access_field_task_comment_image(text,boolean),
  private.list_field_task_comments(uuid,uuid,uuid,timestamptz,uuid),public.list_field_task_comments(uuid,uuid,uuid,timestamptz,uuid),
  private.get_field_task_comment(uuid,uuid,uuid,uuid),public.get_field_task_comment(uuid,uuid,uuid,uuid),
  private.list_field_task_comment_targets(uuid,uuid,uuid),public.list_field_task_comment_targets(uuid,uuid,uuid),
  private.write_field_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]),
  public.write_field_task_comment(uuid,uuid,uuid,uuid,uuid,uuid,text,text,text[],uuid[],boolean,uuid[]),
  private.search_field_task_comments(uuid,uuid,date,text),public.search_field_task_comments(uuid,uuid,date,text),
  private.list_field_task_notifications(uuid,uuid,bigint),public.list_field_task_notifications(uuid,uuid,bigint)
to authenticated;

do $$
begin
  if exists(select 1 from pg_publication where pubname='supabase_realtime' and not puballtables) then
    alter publication supabase_realtime add table public.field_task_comments,public.field_task_notifications;
  end if;
end;
$$;

-- Task assignment is a collaborative responsibility marker independent of purchase attribution.

create table private.field_task_assignments (
  team_id uuid not null,
  event_id uuid not null,
  task_id uuid not null,
  assignee_id uuid not null,
  primary key (team_id,event_id,task_id,assignee_id),
  foreign key (team_id,event_id,task_id) references public.booth_tasks(team_id,event_id,id),
  foreign key (assignee_id) references auth.users(id)
);
alter table private.field_task_assignments enable row level security;
revoke all on table private.field_task_assignments from public, anon, authenticated;

create or replace function private.field_task_assignees_for_notification(t uuid,e uuid,task uuid)
returns uuid[] language sql stable security invoker set search_path='' as $$
  select coalesce(array_agg(a.assignee_id order by a.assignee_id),'{}'::uuid[])
  from private.field_task_assignments a
  where (a.team_id,a.event_id,a.task_id)=(t,e,task)
    and private.can_operate_event_day(t,e,a.assignee_id,private.field_task_day(t,e,task));
$$;

create function private.field_shared_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_snapshot jsonb := private.field_snapshot(p_team_id,p_event_id);
  v_tasks jsonb;
begin
  select coalesce(jsonb_agg(item||jsonb_build_object(
    'assignedTo',null,'assigneeIds',private.field_task_assignees_for_notification(p_team_id,p_event_id,(item->>'taskId')::uuid)
  ) order by ordinal),'[]'::jsonb) into v_tasks
  from jsonb_array_elements(v_snapshot->'tasks') with ordinality task(item,ordinal);
  return v_snapshot||jsonb_build_object('tasks',v_tasks,'canManageEvent',private.can_manage_event(p_team_id,p_event_id));
end;
$$;

create or replace function public.field_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_shared_snapshot(p_team_id,p_event_id);
$$;

create or replace function private.field_task_for_write(p_team_id uuid,p_event_id uuid,p_item jsonb,p_user uuid)
returns public.booth_tasks language plpgsql volatile security invoker set search_path='' as $$
declare v_task public.booth_tasks%rowtype;
begin
  if jsonb_typeof(p_item) is distinct from 'object'
    or jsonb_typeof(p_item->'version') is distinct from 'string'
    or coalesce(p_item->>'version','') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'A task and its current version are required.' using errcode='22023';
  end if;
  select * into v_task from public.booth_tasks t
  where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_item->>'taskId')::uuid) and t.archived_at is null;
  if found and not private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),
      private.field_task_day(p_team_id,p_event_id,v_task.id)) then
    raise exception 'The activity task is unavailable.' using errcode='42501';
  end if;
  if v_task.id is null or v_task.version::text is distinct from p_item->>'version' then
    raise exception 'The task is no longer available at this version.' using errcode='40001';
  end if;
  return v_task;
end;
$$;

create function private.field_shared_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_hash text;
  v_receipt public.operation_receipts%rowtype;
  v_task public.booth_tasks%rowtype;
  v_event_day date;
  v_members uuid[];
  v_before uuid[];
  v_added uuid[];
  v_version bigint;
  v_revision bigint;
  v_response jsonb;
begin
  if v_type in ('claim','handoff') then
    raise exception 'Legacy claim actions have been replaced by assignment.' using errcode='22023';
  end if;
  if v_type is distinct from 'assign' then
    return private.field_command(p_team_id,p_event_id,p_operation_id,p_command);
  end if;
  if p_operation_id is null or jsonb_typeof(p_command->'assigneeIds') is distinct from 'array' then
    raise exception 'Provide the task and a list of assignees.' using errcode='22023';
  end if;
  if jsonb_array_length(p_command->'assigneeIds')>100 or exists(
      select 1 from jsonb_array_elements(p_command->'assigneeIds') member where jsonb_typeof(member)<>'string') then
    raise exception 'Provide no more than one hundred eligible assignees.' using errcode='22023';
  end if;
  select coalesce(array_agg(distinct member::uuid order by member::uuid),'{}'::uuid[]) into v_members
  from jsonb_array_elements_text(p_command->'assigneeIds') member;
  perform private.lock_member_scope(p_team_id,p_event_id,array_append(v_members,v_user));
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can assign tasks.' using errcode='42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_receipt from public.operation_receipts r
  where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_receipt.actor_id<>v_user or v_receipt.command_type<>'field_task_assign' or v_receipt.payload_hash<>v_hash then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_receipt.response;
  end if;
  v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,null);
  v_event_day := private.field_task_day(p_team_id,p_event_id,v_task.id);
  if exists(select 1 from unnest(v_members) person where
      not private.can_operate_event_day(p_team_id,p_event_id,person,v_event_day)) then
    raise exception 'An assignee cannot work on this activity day.' using errcode='42501';
  end if;
  select coalesce(array_agg(a.assignee_id order by a.assignee_id),'{}'::uuid[]) into v_before
  from private.field_task_assignments a
  where (a.team_id,a.event_id,a.task_id)=(p_team_id,p_event_id,v_task.id);
  delete from private.field_task_assignments a
  where (a.team_id,a.event_id,a.task_id)=(p_team_id,p_event_id,v_task.id) and not (a.assignee_id=any(v_members));
  insert into private.field_task_assignments(team_id,event_id,task_id,assignee_id)
    select p_team_id,p_event_id,v_task.id,person from unnest(v_members) person
    on conflict do nothing;

  update public.booth_tasks set version=version+1,updated_at=now() where id=v_task.id returning version into v_version;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
  values(p_team_id,p_event_id,p_operation_id,'field_task_assign',jsonb_build_array(jsonb_build_object(
    'entity','booth_task','entityId',v_task.id,'taskId',v_task.id,'eventDay',v_event_day,'action','upsert',
    'before',jsonb_build_object('assigneeIds',v_before),'after',jsonb_build_object('assigneeIds',v_members)
  ))) returning revision into v_revision;
  v_response := jsonb_build_object('revision',v_revision::text,'taskId',v_task.id,'taskVersion',v_version::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
  values(p_team_id,p_event_id,p_operation_id,v_user,'field_task_assign',v_hash,'accepted',v_revision,v_response);
  select array(select unnest(v_members) except select unnest(v_before)) into v_added;
  perform private.enqueue_field_task_notifications(p_team_id,p_event_id,v_task.id,p_operation_id,v_user,v_added,
    'assignment','你被指派了一项跑摊任务。');
  return v_response;
end;
$$;

create or replace function public.field_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.field_shared_command(p_team_id,p_event_id,p_operation_id,p_command);
$$;

-- Capture the day and resulting facts before they can be changed by a later operation.
create function private.notify_field_task_progress() returns trigger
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
        when 'field_task_relocate' then '指派给你的任务已调整摊位、日期或需求图。'
        when 'field_task_images' then '指派给你的任务有新的需求图。'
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
create trigger field_task_progress_notifications after insert on public.event_changes
  for each row when (new.command_type in ('field_record','field_mark','field_task_relocate','field_task_images',
    'field_reconciliation_propose','field_reconciliation_confirm'))
  execute function private.notify_field_task_progress();

revoke all on function private.field_task_assignees_for_notification(uuid,uuid,uuid),
  private.notify_field_task_progress(),private.field_shared_snapshot(uuid,uuid),
  private.field_shared_command(uuid,uuid,uuid,jsonb),private.field_command(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function private.field_shared_snapshot(uuid,uuid),
  private.field_shared_command(uuid,uuid,uuid,jsonb) to authenticated;

-- Task history is a scoped projection of accepted activity operations.

create function private.field_task_activity_kind(p_command_type text) returns text
language sql immutable security invoker set search_path='' as $$
  select case
    when p_command_type in ('field_add','commit_demand_import') then 'created'
    when p_command_type in ('field_claim','field_handoff','field_task_assign') then 'assignment'
    when p_command_type='field_record' then 'purchase'
    when p_command_type='field_mark' then 'mark'
    when p_command_type='field_task_relocate' then 'location'
    when p_command_type='field_task_images' then 'images'
    when p_command_type='field_task_remove' then 'removed'
    when p_command_type in ('field_comment_add','field_comment_edit','field_comment_remove') then 'comment'
    when p_command_type in ('field_reconciliation_propose','field_reconciliation_confirm','field_finalize') then 'settlement'
    else null
  end;
$$;

-- Capture labels and dates when the operation occurs, so moving a task never
-- reclassifies its old operations as belonging to the destination day.
create function private.stamp_field_task_activity() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if private.field_task_activity_kind(new.command_type) is null or new.command_type='field_finalize' then
    return new;
  end if;
  new.created_at := clock_timestamp();
  select jsonb_agg(j.item || jsonb_strip_nulls(jsonb_build_object(
    'taskId',t.id,
    'eventDay',case when not (j.item ? 'eventDay') then location.event_day end,
    'taskLabel',coalesce(j.item->>'taskLabel',r.item_name),
    'boothCode',coalesce(j.item->>'boothCode',j.item->>'fromBoothCode',location.booth_code),
    'resultStatus',case when new.command_type='field_record' and not (j.item ? 'resultStatus') then t.result_status end
  )) || case when new.command_type='field_mark' and t.id is not null and not (j.item ? 'provisional')
    then jsonb_build_object('provisional',t.provisional_result) else '{}'::jsonb end order by j.position) into new.changes
  from jsonb_array_elements(new.changes) with ordinality j(item,position)
  left join lateral (
    select case when raw.id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.id::uuid end id
    from (select coalesce(j.item->>'taskId',case when j.item->>'entity' in ('booth_task','field_reconciliation')
      then j.item->>'entityId' end) id) raw
  ) task on true
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(new.team_id,new.event_id,task.id)
  left join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
  left join private.field_task_locations location on (location.team_id,location.event_id,location.task_id)=(t.team_id,t.event_id,t.id);
  return new;
end;
$$;

create trigger stamp_field_task_activity before insert on public.event_changes
for each row execute function private.stamp_field_task_activity();

create index event_changes_timeline on public.event_changes(team_id,event_id,created_at desc,revision desc);

create function private.list_field_task_activity(
  p_team_id uuid,p_event_id uuid,p_event_day date,p_kind text,p_before text,p_limit integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_actor);
  v_days text[];
  v_before_at timestamptz;
  v_before_revision bigint;
  v_result jsonb;
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if p_event_day is not null and not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 or
      (p_kind is not null and p_kind not in ('created','assignment','purchase','mark','location','images','removed','comment','settlement')) then
    raise exception 'Invalid activity history filter.' using errcode='22023';
  end if;
  select coalesce(array_agg(d.day::text),'{}'::text[]) into v_days
    from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,d.day);
  if p_before is not null then
    if p_before !~ '^[0-9]{4}(-[0-9]{2}){2}T[0-9]{2}(:[0-9]{2}){2}[.][0-9]{6}Z[|][1-9][0-9]{0,18}$' then
      raise exception 'Invalid activity history cursor.' using errcode='22023';
    end if;
    begin
      v_before_at := split_part(p_before,'|',1)::timestamptz;
      v_before_revision := split_part(p_before,'|',2)::bigint;
    exception when datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
      raise exception 'Invalid activity history cursor.' using errcode='22023';
    end;
  end if;

  with page as materialized (
    select c.revision,c.command_type,c.created_at,kind.value,
      coalesce(nullif(actor.display_name,''),'成员') as actor_name,
      coalesce(details.items,'[]'::jsonb) as items,details.item_count
    from public.event_changes c
    join public.operation_receipts receipt on (receipt.team_id,receipt.event_id,receipt.revision,receipt.op_id)
      =(c.team_id,c.event_id,c.revision,c.op_id) and receipt.outcome='accepted'
    left join public.team_members actor on (actor.team_id,actor.user_id)=(receipt.team_id,receipt.actor_id)
    cross join lateral (select private.field_task_activity_kind(c.command_type) value) kind
    left join lateral (
      select coalesce(jsonb_agg(item.safe order by item.position) filter(where item.position<=12),'[]'::jsonb) items,
        count(*) item_count
      from (
        select row_number() over(order by j.position) position,
          jsonb_strip_nulls(jsonb_build_object(
            'taskId',case when location.task_id is not null and location.archived_at is null
              and (v_full or location.event_day::text=any(v_days)) then task.id end,
            'taskLabel',coalesce(j.item->>'taskLabel',case when v_full or location.event_day::text=dates.source_day
              then request.item_name end),
            'eventDay',case when scope.source_visible then dates.source_day end,
            'boothCode',case when scope.source_visible then coalesce(j.item->>'boothCode',j.item->>'fromBoothCode') end,
            'toEventDay',case when scope.destination_visible then dates.destination_day end,
            'toBoothCode',case when scope.destination_visible then j.item->>'toBoothCode' end,
            'resultStatus',case when kind.value='mark' then j.item->>'provisional'
              else coalesce(j.item->>'resultStatus',purchase.result_status) end,
            'markCleared',case when kind.value='mark' and j.item ? 'provisional' and j.item->>'provisional' is null then true end,
            'quantity',purchase.quantity,
            'assigneeCount',case when kind.value='assignment' and jsonb_typeof(j.item->'after'->'assigneeIds')='array'
              then jsonb_array_length(j.item->'after'->'assigneeIds') end,
            'imageCount',case when kind.value in ('images','location') and jsonb_typeof(j.item->'afterImageCount')='number'
              then j.item->'afterImageCount' end
          )) safe
        from jsonb_array_elements(c.changes) with ordinality j(item,position)
        cross join lateral (select coalesce(j.item->>'taskId',case when j.item->>'entity' in ('booth_task','field_reconciliation')
          then j.item->>'entityId' end) id,receipt.response->>'purchaseId' purchase_id) raw
        cross join lateral (select case when raw.id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.id::uuid end id,
          case when raw.purchase_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.purchase_id::uuid end purchase_id) task
        cross join lateral (select coalesce(j.item->>'eventDay',j.item->>'fromEventDay') source_day,
          j.item->>'toEventDay' destination_day) dates
        cross join lateral (select v_full or coalesce(dates.source_day=any(v_days),false) source_visible,
          kind.value in ('location','images','removed') and (j.item ? 'toBoothCode')
            and (v_full or coalesce(dates.destination_day=any(v_days),false)) destination_visible) scope
        left join private.field_task_locations location on (location.team_id,location.event_id,location.task_id)=(c.team_id,c.event_id,task.id)
        left join public.source_requests request on (request.team_id,request.event_id,request.id)
          =(location.team_id,location.event_id,location.source_request_id)
        left join public.purchase_records purchase on (purchase.team_id,purchase.event_id,purchase.task_id,purchase.id)
          =(c.team_id,c.event_id,task.id,task.purchase_id) and kind.value='purchase'
        where task.id is not null and j.item->>'entity' in ('booth_task','field_reconciliation','task_comment')
          and (scope.source_visible or scope.destination_visible)
          and (p_kind is distinct from 'images' or kind.value='images' or jsonb_typeof(j.item->'afterImageCount')='number')
          and (p_event_day is null or (scope.source_visible and dates.source_day=p_event_day::text)
            or (scope.destination_visible and dates.destination_day=p_event_day::text))
      ) item
    ) details on true
    where (c.team_id,c.event_id)=(p_team_id,p_event_id)
      and (p_before is null or (c.created_at,c.revision)<(v_before_at,v_before_revision))
      and kind.value is not null and (p_kind is null or p_kind=kind.value or (p_kind='images' and kind.value='location'))
      and (details.item_count>0 or (v_full and p_event_day is null and c.command_type='field_finalize'))
    order by c.created_at desc,c.revision desc limit (p_limit+1)
  ), output as (
    select page.*,row_number() over(order by created_at desc,revision desc) position from page
  )
  select jsonb_build_object('nextBefore',case when count(*)>p_limit then max(
    to_char(o.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')||'|'||o.revision::text
  ) filter(where o.position=p_limit) end,
    'entries',coalesce(jsonb_agg(jsonb_build_object('revision',o.revision::text,'command',o.command_type,
      'kind',o.value,'occurredAt',o.created_at,'actorName',o.actor_name,'tasks',o.items,'taskCount',o.item_count)
      order by o.position) filter(where o.position<=p_limit),'[]'::jsonb)) into v_result
  from output o;
  return v_result;
end;
$$;

create function public.list_field_task_activity(
  p_team_id uuid,p_event_id uuid,p_event_day date default null,p_kind text default null,
  p_before text default null,p_limit integer default 40
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_task_activity(p_team_id,p_event_id,p_event_day,p_kind,p_before,p_limit);
$$;

revoke all on function private.field_task_activity_kind(text),private.stamp_field_task_activity(),
  private.list_field_task_activity(uuid,uuid,date,text,text,integer),
  public.list_field_task_activity(uuid,uuid,date,text,text,integer) from public,anon,authenticated;
grant execute on function private.list_field_task_activity(uuid,uuid,date,text,text,integer),
  public.list_field_task_activity(uuid,uuid,date,text,text,integer) to authenticated;

notify pgrst,'reload schema';

commit;
