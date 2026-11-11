-- Corrections change the working location of a task without rewriting its imported request.
begin;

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
commit;
