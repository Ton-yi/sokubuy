begin;
set local lock_timeout = '5s';

-- Archived imports can still supply catalog images, so index those references too.
create index if not exists booth_tasks_request_image_paths
  on public.booth_tasks using gin (field_request_images)
  where field_request_images is not null and field_request_images <> '[]'::jsonb;

-- Only product attachments may use another explicit task target in this command.
-- Booth and order notes continue to use the six-argument task_entry_images.
create or replace function private.task_entry_batch_images(
  p_paths jsonb, p_team_id uuid, p_event_id uuid, p_booth_id uuid,
  p_target text, p_actor uuid, p_allowed_targets text[]
) returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_path text;
  v_parts text[];
begin
  if jsonb_typeof(p_paths) is distinct from 'array' then
    raise exception 'Provide a list of attached images.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_paths) > 10
    or exists (select from jsonb_array_elements(p_paths) i where jsonb_typeof(i) <> 'string')
    or (select count(distinct value) from jsonb_array_elements_text(p_paths)) <> jsonb_array_length(p_paths) then
    raise exception 'Up to ten distinct images are allowed.' using errcode = '22023';
  end if;
  for v_path in select value from jsonb_array_elements_text(p_paths) loop
    v_parts := private.task_entry_image_path(v_path);
    if v_parts is null
      or (v_parts[1], v_parts[2], v_parts[3], v_parts[5]) is distinct from
         (p_team_id::text, p_event_id::text, p_booth_id::text, p_actor::text)
      or v_parts[4] = 'note'
      or (v_parts[4] = p_target or (p_allowed_targets is not null and v_parts[4] = any(p_allowed_targets))) is not true
      or not exists (
        select from private.media_storage_objects o
        where o.bucket_id = 'stallrun-demand-images' and o.name = v_path
          and o.owner_id = p_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker, false)
      ) then
      raise exception 'An attached image is unavailable.' using errcode = '23503';
    end if;
  end loop;
  return p_paths;
end;
$$;
revoke all on function private.task_entry_batch_images(jsonb, uuid, uuid, uuid, text, uuid, text[])
  from public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.task_entry_add(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_info_url text;
  v_info_url_cleared boolean;
  v_note_version bigint;
  v_previous_note_text text;
  v_previous_note_images jsonb;
  v_hash text;
  v_name text;
  v_name_ref text;
  v_customer_id uuid;
  v_anchor_task_id uuid;
  v_priority text; v_priority_mode text; v_require_task_products boolean;
  v_note_command jsonb:=p_command->'boothNote';
  v_note_text text;
  v_note_images jsonb;
  v_multi constant boolean := p_command ? 'customers';
  v_customers jsonb := p_command->'customers';
  v_cust jsonb;
  v_cust_index integer;
  v_cust_items jsonb := p_command->'items';
  v_item_count integer := 0;
  v_batch_task_targets text[] := '{}';
  v_demand_ids uuid[] := '{}';
  v_demand_id uuid;
  v_cust_task_ids uuid[];
  v_customer_task_ids jsonb := '[]';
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
  v_response jsonb; v_sync jsonb:='{}';
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or octet_length(p_command::text) > (case when v_multi then 262144 else 131072 end)
    or jsonb_typeof(p_command->'boothId') is distinct from 'string' then
    raise exception 'Choose a booth and enter the products to purchase.' using errcode='22023';
  end if;
  if v_multi then
    if p_command ?| array['customerName','customerId','anchorTaskId','priority','items','orderNote']
      or jsonb_typeof(v_customers) is distinct from 'array' then
      raise exception 'Provide customer details only in the customers list.' using errcode='22023';
    end if;
    if jsonb_array_length(v_customers) not between 1 and 50 then
      raise exception 'Enter between one and fifty customers.' using errcode='22023';
    end if;
  else
    if jsonb_typeof(v_cust_items) is distinct from 'array' then
      raise exception 'Choose a booth and enter the products to purchase.' using errcode='22023';
    end if;
    if jsonb_array_length(v_cust_items) > 50 then
      raise exception 'Enter between one and fifty products.' using errcode='22023';
    end if;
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
    raise exception 'Choose a booth from the current activity map.' using errcode='PT409';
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
    raise exception 'Choose a booth from the current activity map.' using errcode='PT409';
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
  if not v_multi then
    v_name:=private.task_entry_customer_name(private.demand_text(p_command->'customerName',1,case when p_command?'customerId' then 218 else 200 end,'customer name'));
  end if;
  select priority_mode, require_task_products into strict v_priority_mode, v_require_task_products
    from public.events where (team_id,id)=(p_team_id,p_event_id);

  if v_multi then
    -- Resolve demand IDs in input order. Canonical UUID text also catches alternate
    -- spellings and lets the first item refer to a later item's upload.
    for v_cust in select value from jsonb_array_elements(v_customers) loop
      v_cust_items := v_cust->'items';
      if jsonb_typeof(v_cust) is distinct from 'object' or jsonb_typeof(v_cust_items) is distinct from 'array' then
        raise exception 'Provide a product list for each customer.' using errcode='22023';
      end if;
      if jsonb_array_length(v_cust_items) > 50 or (v_require_task_products and jsonb_array_length(v_cust_items) = 0) then
        raise exception 'Enter between one and fifty products.' using errcode='22023';
      end if;
      v_item_count := v_item_count + greatest(jsonb_array_length(v_cust_items), 1);
      if v_item_count > 100 then
        raise exception 'Enter at most one hundred tasks per batch.' using errcode='22023';
      end if;

      if v_cust ? 'demandId' and v_cust->'demandId' <> 'null'::jsonb then
        if jsonb_typeof(v_cust->'demandId') is distinct from 'string' then
          raise exception 'Invalid demand ID.' using errcode='22023';
        end if;
        begin
          v_demand_id := (v_cust->>'demandId')::uuid;
        exception when invalid_text_representation then
          raise exception 'Invalid demand ID.' using errcode='22023';
        end;
      else
        v_demand_id := gen_random_uuid();
      end if;
      if v_demand_id = any(v_demand_ids) then
        raise exception 'Each demand needs its own ID.' using errcode='22023';
      end if;
      v_demand_ids := array_append(v_demand_ids, v_demand_id);

      for v_item in select value from jsonb_array_elements(v_cust_items) loop
        if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string' then
          raise exception 'Provide a task ID for every product.' using errcode='22023';
        end if;
        begin
          v_task_id := (v_item->>'taskId')::uuid;
        exception when invalid_text_representation then
          raise exception 'Invalid task ID.' using errcode='22023';
        end;
        if v_task_id::text = any(v_batch_task_targets) then
          raise exception 'Each product needs its own task ID.' using errcode='22023';
        end if;
        v_batch_task_targets := array_append(v_batch_task_targets, v_task_id::text);
      end loop;
    end loop;
  else
    -- Keep the legacy validation order, receipt hash and operation-based demand ID.
    v_customers := jsonb_build_array(p_command);
    v_demand_ids := array[p_operation_id];
    if jsonb_array_length(v_cust_items) = 0 and v_require_task_products then
      raise exception 'Enter between one and fifty products.' using errcode='22023';
    end if;
    v_priority:=case when p_command ? 'priority' then p_command->>'priority' else 'normal' end;
    if v_name='' or v_priority is null or not (private.event_priority_mode_allows(v_priority_mode,v_priority) or (v_priority_mode='off' and v_priority='normal')) then
      raise exception 'Enter a customer name and a valid priority.' using errcode='22023';
    end if;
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
        raise exception 'The booth circle name changed. Refresh before saving.' using errcode='PT409';
      end if;
      insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
        values(p_team_id,p_event_id,v_booth.id,v_joined_id,v_booth_name)
      on conflict (team_id,event_id,event_booth_id,joined_booth_id) do update set booth_name=excluded.booth_name;
    end if;
  end if;

  if p_command ? 'boothInfoUrl' then
    v_info_url:=private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
    v_info_url_cleared:=v_info_url is null;
    if v_joined_id is null then
      update public.event_booths b
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_booth.id)
          and (b.info_url,b.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
    else
      update private.task_joined_booths j
        set info_url=v_info_url,info_url_cleared=v_info_url_cleared
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_joined_id)
          and (j.info_url,j.info_url_cleared) is distinct from (v_info_url,v_info_url_cleared);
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
      raise exception 'The booth note changed. Refresh before saving.' using errcode='PT409';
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

  for v_cust, v_cust_index in
    select value, ordinality from jsonb_array_elements(v_customers) with ordinality
  loop
    v_demand_id := v_demand_ids[v_cust_index];
    v_cust_task_ids := '{}';
    v_cust_items := v_cust->'items';
    if v_multi then
      -- Null optional IDs in batch entries have the same meaning as omitted IDs.
      if v_cust->'customerId' = 'null'::jsonb then v_cust := v_cust - 'customerId'; end if;
      if v_cust->'anchorTaskId' = 'null'::jsonb then v_cust := v_cust - 'anchorTaskId'; end if;
      v_name := private.task_entry_customer_name(private.demand_text(v_cust->'customerName', 1,
        case when v_cust ? 'customerId' then 218 else 200 end, 'customer name'));
      if v_cust ? 'priority' then
        if jsonb_typeof(v_cust->'priority') is distinct from 'string' then
          raise exception 'Enter a valid priority.' using errcode='22023';
        end if;
        v_priority := v_cust->>'priority';
      else
        v_priority := 'normal';
      end if;
      if v_name = '' or not (private.event_priority_mode_allows(v_priority_mode, v_priority)
        or (v_priority_mode = 'off' and v_priority = 'normal')) then
        raise exception 'Enter a customer name and a valid priority.' using errcode='22023';
      end if;
    end if;

    if v_cust ? 'customerId' or v_cust ? 'anchorTaskId' then
      if jsonb_typeof(v_cust->'customerId') is distinct from 'string' then
        raise exception 'Invalid customer ID.' using errcode='22023';
      end if;
      begin
        v_customer_id:=(v_cust->>'customerId')::uuid;
      exception when invalid_text_representation then
        raise exception 'Invalid customer ID.' using errcode='22023';
      end;
      if v_cust ? 'anchorTaskId' then
        if jsonb_typeof(v_cust->'anchorTaskId') is distinct from 'string' then
          raise exception 'Invalid anchor task ID.' using errcode='22023';
        end if;
        begin
          v_anchor_task_id:=(v_cust->>'anchorTaskId')::uuid;
        exception when invalid_text_representation then
          raise exception 'Invalid anchor task ID.' using errcode='22023';
        end;
        perform 1 from public.booth_tasks t
          join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
          left join private.task_booth_request_edits e on (e.team_id,e.event_id,e.source_request_id)=(r.team_id,r.event_id,r.id)
          join private.demand_customers c on (c.team_id,c.id)=(t.team_id,coalesce(e.customer_id,r.customer_id))
          where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_anchor_task_id) and t.archived_at is null
            and c.id=v_customer_id and (private.task_entry_customer_name(c.display_name)=v_name or exists (
          select from private.event_customer_identity_info(p_team_id,p_event_id,c.id) n
          where v_name in (private.task_entry_customer_name(n.base_name),private.task_entry_customer_name(n.display_name))))
          for update of t;
        if not found then
          raise exception 'The task customer changed. Refresh before saving.' using errcode='PT409';
        end if;
      elsif not exists(select from private.demand_customers c where (c.team_id,c.id)=(p_team_id,v_customer_id)
        and (private.task_entry_customer_name(c.display_name)=v_name or exists (
          select from private.event_customer_identity_info(p_team_id,p_event_id,c.id) n
          where v_name in (private.task_entry_customer_name(n.base_name),private.task_entry_customer_name(n.display_name))))) then
        raise exception 'The selected customer no longer matches.' using errcode='PT409';
      end if;
    else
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
    end if;
    insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
      values(p_team_id,p_event_id,v_demand_id,v_booth.id,v_customer_id,v_priority);

    if jsonb_array_length(v_cust_items) = 0 then
      v_cust_items := jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', '', 'quantity', 1,
        'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb)
        || case when v_cust ? 'orderNote' and (not v_multi or v_cust->'orderNote' <> 'null'::jsonb)
          then jsonb_build_object('orderNote', v_cust->'orderNote') else '{}'::jsonb end);
    end if;
    for v_item in select value from jsonb_array_elements(v_cust_items) loop
      if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string'
        or not (v_item ?& array['referenceUnitPriceMinor','maxUnitPriceMinor']) then
        raise exception 'Provide a task ID and prices for every product.' using errcode='22023';
      end if;
      v_task_id:=(v_item->>'taskId')::uuid;
      if v_task_id=any(v_task_ids) then
        raise exception 'Each product needs its own task ID.' using errcode='22023';
      end if;
      v_item_name:=private.task_entry_customer_name(private.demand_text(v_item->'name',0,300,'item name'));
      if v_item_name='' and (v_require_task_products or jsonb_array_length(v_cust_items)>1) then
        raise exception 'Enter the product name.' using errcode='22023';
      end if;
      if v_multi and v_item_name = '' and jsonb_array_length(v_cust_items) = 1
        and not (v_item ? 'orderNote') and v_cust ? 'orderNote' and v_cust->'orderNote' <> 'null'::jsonb then
        v_item := v_item || jsonb_build_object('orderNote', v_cust->'orderNote');
      end if;
      v_quantity:=case when v_item_name='' and not (v_item ? 'quantity') then 1
        else private.field_integer(v_item->'quantity',1,1000000) end;
      v_price:=case when v_item->'referenceUnitPriceMinor'<>'null'::jsonb
        then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end;
      v_limit:=case when v_item->'maxUnitPriceMinor'<>'null'::jsonb
        then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end;
      if v_multi then
        v_images := private.task_entry_batch_images(v_item->'images', p_team_id, p_event_id,
          v_booth.id, v_task_id::text, v_actor, v_batch_task_targets);
      else
        v_images:=private.task_entry_images(v_item->'images',p_team_id,p_event_id,v_booth.id,v_task_id::text,v_actor);
      end if;
      insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
        requested_booth_code,item_name,quantity_requested,max_unit_price_minor,reference_unit_price_minor,priority,
        event_booth_id,resolved_at,customer_id,customer_demand_id,joined_booth_id)
      values(p_team_id,p_event_id,v_source,v_task_id::text,v_item,encode(sha256(convert_to(v_item::text,'UTF8')),'hex'),
        v_booth.normalized_booth_code,v_item_name,v_quantity,v_limit,v_price,v_priority,v_booth.id,now(),v_customer_id,v_demand_id,v_joined_id)
      returning id into v_request_id;
      insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,field_request_images)
        values(v_task_id,p_team_id,p_event_id,v_request_id,v_booth.id,v_images);
      v_task_ids:=array_append(v_task_ids,v_task_id);
      v_cust_task_ids := array_append(v_cust_task_ids, v_task_id);
      v_changes:=v_changes||jsonb_build_array(
        jsonb_build_object('entity','source_request','entityId',v_request_id,'action','upsert'),
        jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert','eventDay',v_day));
    end loop;
    if v_multi then
      v_customer_task_ids := v_customer_task_ids || jsonb_build_array(jsonb_build_object(
        'customerId', v_customer_id, 'demandId', v_demand_id, 'taskIds', to_jsonb(v_cust_task_ids)));
    end if;
  end loop;

  if p_command ? 'syncBoothToEventDays' then
    v_sync:=private.sync_booth_to_event_days(p_team_id,p_event_id,v_actor,v_booth.id,v_joined_id,p_command->'syncBoothToEventDays');
    v_changes:=v_changes||(v_sync->'changes');
    if v_changes='[]'::jsonb then
      v_changes:=jsonb_build_array(jsonb_build_object('entity','event_booth','entityId',p_command->>'boothId','action','upsert'));
    end if;
  end if;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command,v_changes) returning revision into v_revision;
  v_response:=jsonb_build_object('taskIds',to_jsonb(v_task_ids),'revision',v_revision::text);
  if v_multi then
    v_response := v_response || jsonb_build_object('customerTaskIds', v_customer_task_ids);
  end if;
  v_response := v_response || (v_sync - 'changes');
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$function$;
revoke all on function private.task_entry_add(uuid, uuid, uuid, jsonb) from public, anon, service_role;

-- Preserve Wave 6's left joins for tasks whose original map has been detached.
create or replace function public.media_authorize_reads(p_bucket text, p_paths text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_non_anon boolean := coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false);
  v_result jsonb;
  v_empty constant jsonb := jsonb_build_object('objects', '[]'::jsonb, 'fallbackPaths', '[]'::jsonb);
  v_needs_owner boolean := p_bucket in ('stallrun-account-avatars', 'stallrun-event-maps', 'stallrun-personal-note-images', 'stallrun-team-assets');
begin
  perform private.media_check_paths(p_paths);
  if cardinality(p_paths) = 0 or v_user is null then
    return v_empty;
  end if;

  if p_bucket = 'stallrun-demand-images' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path)
      group by path
    ),
    parsed as materialized (
      select
        i.path,
        i.first_pos,
        prefix.parts[1]::uuid as team_id,
        prefix.parts[2]::uuid as event_id,
        (portal.parts is not null) as is_portal,
        (portal.parts is null and staged.parts is not null and staged.parts[4] = 'note') as is_staged_note,
        (portal.parts is null and staged.parts is not null and staged.parts[4] <> 'note') as is_staged_task,
        case when portal.parts is null and not (staged.parts is not null and staged.parts[4] = 'note')
          and taskp.parts is not null then taskp.parts[3]::uuid end as task_id
      from input_paths i
      cross join lateral (select private.customer_portal_demand_image_path(i.path) as parts) portal
      cross join lateral (select case when portal.parts is null then private.task_entry_image_path(i.path) end as parts) staged
      cross join lateral (select case when portal.parts is null and not (staged.parts is not null and staged.parts[4] = 'note')
        then private.field_demand_image_path(i.path) end as parts) taskp
      cross join lateral (select coalesce(portal.parts,
        regexp_match(i.path collate "C", '^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/')) as parts) prefix
      where prefix.parts is not null
    ),
    event_scopes as materialized (
      select s.team_id, s.event_id, sc.has_full, sc.allowed_days
      from (select distinct team_id, event_id from parsed) s
      cross join lateral private.event_user_day_scope(s.team_id, s.event_id, v_user) sc
      where sc.has_full or cardinality(sc.allowed_days) > 0
    ),
    scoped as materialized (
      select p.*, es.has_full, es.allowed_days
      from parsed p
      join event_scopes es using (team_id, event_id)
    ),
    portal_batches as materialized (
      select team_id, event_id, has_full, allowed_days, array_agg(path) as paths
      from scoped
      where is_portal
      group by team_id, event_id, has_full, allowed_days
    ),
    -- The upload booth may be gone. Check each current reference's day within the path's team and event.
    note_batches as materialized (
      select team_id, event_id, has_full, allowed_days, array_agg(path) as paths
      from scoped
      where is_portal or is_staged_note
      group by team_id, event_id, has_full, allowed_days
    ),
    all_batches as materialized (
      select team_id, event_id, has_full, allowed_days, array_agg(path) as paths
      from scoped
      group by team_id, event_id, has_full, allowed_days
    ),
    direct_task_allowed as materialized (
      -- Task product images & imported catalog images (with catalog exclusions enforced)
      select p.path
      from scoped p
      join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (p.team_id, p.event_id, p.task_id)
      join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
      left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      where p.task_id is not null and (
        (
          t.archived_at is null
          and (p.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(p.allowed_days))
          and coalesce(t.field_product_images, case when r.customer_demand_id is not null then t.field_request_images end) ? p.path
        )
        or (
          r.customer_demand_id is null
          and t.field_request_images ? p.path
          and (p.has_full or coalesce(orig_m.event_day, t.field_location_day) = any(p.allowed_days))
          and not exists (
            select 1 from private.activity_booth_catalog_exclusions e
            where (e.team_id, e.event_id, e.event_booth_id) = (t.team_id, t.event_id, t.event_booth_id)
              and e.joined_booth_id is not distinct from r.joined_booth_id
              and e.image_refs ? p.path
          )
        )
      )
    ),
    -- Only scan shared product references when the path's own task did not grant access.
    shared_staged_batches as materialized (
      select p.team_id, p.event_id, p.has_full, p.allowed_days, array_agg(p.path) as paths
      from scoped p
      where p.is_staged_task
        and not exists (select 1 from direct_task_allowed d where d.path = p.path)
      group by p.team_id, p.event_id, p.has_full, p.allowed_days
    ),
    allowed_paths as (
      select path from direct_task_allowed
      union
      -- #portal bound task product images (single GIN ?| scan per event)
      select img.path
      from portal_batches pb
      join public.booth_tasks t on (t.team_id, t.event_id) = (pb.team_id, pb.event_id)
        and t.archived_at is null
        and t.field_product_images is not null
        and t.field_product_images <> '[]'::jsonb
        and t.field_product_images ?| pb.paths
      left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      cross join lateral jsonb_array_elements_text(t.field_product_images) img(path)
      where (pb.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(pb.allowed_days))
        and img.path = any(pb.paths)
      union
      -- Explicit product images take precedence, including an explicit empty array.
      select img.path
      from shared_staged_batches sb
      join public.booth_tasks t on (t.team_id, t.event_id) = (sb.team_id, sb.event_id)
        and t.archived_at is null
        and t.field_product_images is not null
        and t.field_product_images <> '[]'::jsonb
        and t.field_product_images ?| sb.paths
      left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      cross join lateral jsonb_array_elements_text(t.field_product_images) img(path)
      where (sb.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(sb.allowed_days))
        and img.path = any(sb.paths)
      union
      -- Only customer demands can inherit product images from the original request.
      select img.path
      from shared_staged_batches sb
      join public.booth_tasks t on (t.team_id, t.event_id) = (sb.team_id, sb.event_id)
        and t.archived_at is null
        and t.field_product_images is null
        and t.field_request_images is not null
        and t.field_request_images <> '[]'::jsonb
        and t.field_request_images ?| sb.paths
      join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
        and r.customer_demand_id is not null
      left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      cross join lateral jsonb_array_elements_text(t.field_request_images) img(path)
      where (sb.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(sb.allowed_days))
        and img.path = any(sb.paths)
      union
      -- Portal and staged booth note catalog images
      select img.path
      from note_batches nb
      join private.booth_task_notes n on (n.team_id, n.event_id) = (nb.team_id, nb.event_id)
        and n.image_paths is not null and n.image_paths <> '[]'::jsonb and n.image_paths ?| nb.paths
      join public.event_booths b on (b.team_id, b.event_id, b.id) = (n.team_id, n.event_id, n.event_booth_id)
      join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
      cross join lateral jsonb_array_elements_text(n.image_paths) img(path)
      where (nb.has_full or m.event_day = any(nb.allowed_days))
        and img.path = any(nb.paths)
      union
      -- Portal and staged joined booth catalog images
      select img.path
      from note_batches nb
      join private.task_joined_booths j on (j.team_id, j.event_id) = (nb.team_id, nb.event_id)
        and j.image_paths is not null and j.image_paths <> '[]'::jsonb and j.image_paths ?| nb.paths
      join public.event_booths b on (b.team_id, b.event_id, b.id) = (j.team_id, j.event_id, j.booth_a_id)
      join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
      cross join lateral jsonb_array_elements_text(j.image_paths) img(path)
      where (nb.has_full or m.event_day = any(nb.allowed_days))
        and img.path = any(nb.paths)
      union
      -- Order note images (single GIN ?| scan per event)
      select img.path
      from all_batches eb
      join public.booth_tasks t on (t.team_id, t.event_id) = (eb.team_id, eb.event_id)
        and t.archived_at is null
        and t.field_order_note_images is not null
        and t.field_order_note_images <> '[]'::jsonb
        and t.field_order_note_images ?| eb.paths
      left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      cross join lateral jsonb_array_elements_text(t.field_order_note_images) img(path)
      where (eb.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(eb.allowed_days))
        and img.path = any(eb.paths)
    ),
    authorized as (
      select i.path, i.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from allowed_paths a
      join input_paths i on i.path = a.path
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = i.path and m.status = 'ready'
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  if p_bucket = 'stallrun-field-photos' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path)
      group by path
    ),
    parsed as materialized (
      select i.path, i.first_pos,
        parts[1]::uuid as team_id, parts[2]::uuid as event_id, parts[3]::uuid as task_id
      from input_paths i
      cross join lateral regexp_match(i.path collate "C",
        '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') as parts
      where parts is not null
    ),
    event_scopes as materialized (
      select s.team_id, s.event_id, sc.has_full, sc.allowed_days
      from (select distinct team_id, event_id from parsed) s
      cross join lateral private.event_user_day_scope(s.team_id, s.event_id, v_user) sc
      where sc.has_full or cardinality(sc.allowed_days) > 0
    ),
    authorized as (
      select p.path, p.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from parsed p
      join event_scopes es using (team_id, event_id)
      join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (p.team_id, p.event_id, p.task_id) and t.archived_at is null
      left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = p.path and m.status = 'ready'
      where es.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(es.allowed_days)
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  if p_bucket = 'stallrun-booth-notes' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path)
      group by path
    ),
    path_list as materialized (
      select coalesce(array_agg(path), '{}'::text[]) as paths from input_paths
    ),
    matching_receipts as materialized (
      select r.id, r.team_id, r.event_id, r.event_day, r.image_paths
      from private.field_booth_purchase_receipts r, path_list pl
      where cardinality(pl.paths) > 0 and r.image_paths && pl.paths
    ),
    event_scopes as materialized (
      select s.team_id, s.event_id, sc.has_full, sc.allowed_days
      from (select distinct team_id, event_id from matching_receipts) s
      cross join lateral private.event_user_day_scope(s.team_id, s.event_id, v_user) sc
      where sc.has_full or cardinality(sc.allowed_days) > 0
    ),
    allowed_paths as (
      select distinct img.path
      from matching_receipts r
      join event_scopes es using (team_id, event_id)
      cross join lateral unnest(r.image_paths) img(path)
      join input_paths i on i.path = img.path
      where (es.has_full or r.event_day = any(es.allowed_days))
        and exists (
          select 1
          from private.field_booth_purchase_members bm
          join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (r.team_id, r.event_id, bm.task_id) and t.archived_at is null
          left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
          left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
          where bm.receipt_id = r.id and bm.active
            and (es.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(es.allowed_days))
        )
    ),
    authorized as (
      select i.path, i.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from allowed_paths a
      join input_paths i on i.path = a.path
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = i.path and m.status = 'ready'
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  if p_bucket = 'stallrun-field-chat' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path)
      group by path
    ),
    parsed_raw as materialized (
      select i.path, i.first_pos,
        case
          when portal.parts is not null then 'portal'
          when private.field_chat_image_path(i.path) then 'member'
        end as kind,
        case
          when portal.parts is not null then portal.parts[1]::uuid
          when private.field_chat_image_path(i.path) then split_part(i.path, '/', 1)::uuid
        end as team_id,
        case
          when portal.parts is not null then portal.parts[2]::uuid
          when private.field_chat_image_path(i.path) then split_part(i.path, '/', 2)::uuid
        end as event_id,
        case
          when portal.parts is not null then portal.parts[3]::uuid
          when private.field_chat_image_path(i.path) and cardinality(string_to_array(i.path, '/')) = 6 then split_part(i.path, '/', 4)::uuid
        end as explicit_room_id,
        case
          when portal.parts is null and private.field_chat_image_path(i.path) then
            case when cardinality(string_to_array(i.path, '/')) = 6 then split_part(i.path, '/', 5)::uuid
              else split_part(i.path, '/', 4)::uuid end
        end as message_id
      from input_paths i
      cross join lateral (select private.customer_portal_chat_image_path(i.path) as parts) portal
      where portal.parts is not null or private.field_chat_image_path(i.path)
    ),
    parsed as materialized (
      select pr.path, pr.first_pos, pr.kind, pr.team_id, pr.event_id,
        coalesce(pr.explicit_room_id, main_room.id) as room_id, pr.message_id
      from parsed_raw pr
      left join private.field_chat_rooms main_room
        on pr.explicit_room_id is null
        and (main_room.team_id, main_room.event_id, main_room.kind) = (pr.team_id, pr.event_id, 'main')
      where coalesce(pr.explicit_room_id, main_room.id) is not null
    ),
    allowed_rooms as materialized (
      select r.team_id, r.event_id, r.room_id
      from (select distinct team_id, event_id, room_id from parsed) r
      where private.can_access_field_chat_room(r.team_id, r.event_id, r.room_id, v_user)
    ),
    portal_batches as materialized (
      select p.team_id, p.event_id, p.room_id, array_agg(p.path) as paths
      from parsed p
      join allowed_rooms ar using (team_id, event_id, room_id)
      where p.kind = 'portal'
      group by p.team_id, p.event_id, p.room_id
    ),
    allowed_paths as (
      select p.path
      from parsed p
      join allowed_rooms ar using (team_id, event_id, room_id)
      join public.field_chat_messages m
        on (m.team_id, m.event_id, m.room_id, m.id) = (p.team_id, p.event_id, p.room_id, p.message_id)
      where p.kind = 'member' and p.path = any(m.image_paths)
      union
      select img.path
      from portal_batches pb
      join public.field_chat_messages m
        on (m.team_id, m.event_id, m.room_id) = (pb.team_id, pb.event_id, pb.room_id)
        and m.author_kind = 'customer_portal'
        and cardinality(m.image_paths) > 0
        and m.image_paths && pb.paths
      cross join lateral unnest(m.image_paths) img(path)
      where img.path = any(pb.paths)
    ),
    authorized as (
      select i.path, i.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from allowed_paths a
      join input_paths i on i.path = a.path
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = i.path and m.status = 'ready'
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  if p_bucket = 'stallrun-field-task-comments' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path) and private.field_task_comment_image_path(path)
      group by path
    ),
    parsed as materialized (
      select i.path, i.first_pos,
        split_part(i.path, '/', 1)::uuid as team_id,
        split_part(i.path, '/', 2)::uuid as event_id,
        split_part(i.path, '/', 4)::uuid as task_id
      from input_paths i
    ),
    event_scopes as materialized (
      select s.team_id, s.event_id, sc.has_full, sc.allowed_days
      from (select distinct team_id, event_id from parsed) s
      cross join lateral private.event_user_day_scope(s.team_id, s.event_id, v_user) sc
      where sc.has_full or cardinality(sc.allowed_days) > 0
    ),
    authorized as (
      select p.path, p.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from parsed p
      join event_scopes es using (team_id, event_id)
      join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (p.team_id, p.event_id, p.task_id) and t.archived_at is null
      left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = p.path and m.status = 'ready'
      where (es.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(es.allowed_days))
        and exists (
          select 1 from public.field_task_comments c
          where (c.team_id, c.event_id, c.task_id) = (p.team_id, p.event_id, p.task_id)
            and p.path = any(c.image_paths)
        )
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  -- Remaining non-hot buckets preserve exact parity via private.media_allowed
  with input_paths as (
    select path, min(pos) as first_pos
    from unnest(p_paths) with ordinality as u(path, pos)
    group by path
  ),
  ready_media as (
    select m.logical_path, m.provider, m.object_key, m.storage_bucket, m.owner_id::text as owner_id
    from private.media_objects m
    join input_paths i on i.path = m.logical_path
    where m.logical_bucket = p_bucket
      and m.status = 'ready'
  ),
  legacy_objects as (
    select distinct on (s.name)
      s.name,
      true as row_exists,
      case when s.archived_at is null and not coalesce(s.is_delete_marker, false) then s.owner_id end as active_owner_id
    from storage.objects s
    join input_paths i on i.path = s.name
    where v_needs_owner and s.bucket_id = p_bucket
    order by s.name, (s.archived_at is not null or coalesce(s.is_delete_marker, false))
  ),
  candidates as (
    select
      i.path,
      i.first_pos,
      case when m.provider = 's3' then m.object_key end as object_key,
      case when m.provider = 's3' then m.storage_bucket end as storage_bucket,
      case
        when not v_needs_owner then null::text
        when m.provider = 's3' then m.owner_id
        when l.row_exists then l.active_owner_id
        else m.owner_id
      end as resolved_owner_id
    from input_paths i
    left join ready_media m on m.logical_path = i.path
    left join legacy_objects l on l.name = i.path
  ),
  authorized as (
    select c.path, c.first_pos, c.object_key, c.storage_bucket
    from candidates c
    where private.media_allowed(p_bucket, c.path, false, c.resolved_owner_id) is true
  )
  select jsonb_build_object(
    'objects', coalesce(
      jsonb_agg(
        jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
        order by a.first_pos
      ) filter (where a.object_key is not null),
      '[]'::jsonb
    ),
    'fallbackPaths', coalesce(
      jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
      '[]'::jsonb
    )
  )
  into v_result
  from authorized a;
  return coalesce(v_result, v_empty);
end;
$$;

revoke all on function public.media_authorize_reads(text, text[]) from public, anon, authenticated, service_role;
grant execute on function public.media_authorize_reads(text, text[]) to authenticated;

CREATE OR REPLACE FUNCTION private.field_demand_image_allowed(p_path text, p_write boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with portal as (select private.customer_portal_demand_image_path(p_path) parts),
  staged as (select private.task_entry_image_path(p_path) parts),
  task_path as (select private.field_demand_image_path(p_path) parts)
  select case
    when (select parts from portal) is not null then
      not p_write and (exists(
        select 1 from portal
        join public.booth_tasks t on t.team_id = parts[1]::uuid and t.event_id = parts[2]::uuid
        join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
        where t.archived_at is null and l.archived_at is null
          and t.field_product_images <> '[]'::jsonb and t.field_product_images ? p_path
          and private.my_event_day_operation(l.team_id, l.event_id, l.event_day))
        or exists(select from portal join private.booth_task_notes n on (n.team_id,n.event_id)=(parts[1]::uuid,parts[2]::uuid)
          where n.image_paths ? p_path and private.my_event_day_operation(n.team_id,n.event_id,
            private.event_booth_day(n.team_id,n.event_id,n.event_booth_id)))
        or exists(select from portal join private.task_joined_booths j on (j.team_id,j.event_id)=(parts[1]::uuid,parts[2]::uuid)
          where j.image_paths ? p_path and private.my_event_day_operation(j.team_id,j.event_id,
            private.event_booth_day(j.team_id,j.event_id,j.booth_a_id))))
    when p_write and (select parts from staged) is not null then exists(
      select 1 from staged
      join public.event_booths b on b.team_id=parts[1]::uuid and b.event_id=parts[2]::uuid and b.id=parts[3]::uuid
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
      join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
      where parts[5]=(select auth.uid())::text and private.my_event_day_operation(b.team_id,b.event_id,m.event_day)
        and private.can_manage_event(b.team_id,b.event_id) and private.task_entry_day_open(b.team_id,b.event_id,m.event_day)
        and b.is_current_unit)
    when not p_write and (select parts[4] from staged)='note' then exists(
      select 1 from staged
      join private.booth_task_notes n on n.team_id=parts[1]::uuid and n.event_id=parts[2]::uuid
      where n.image_paths ? p_path
        and private.my_event_day_operation(n.team_id,n.event_id,private.event_booth_day(n.team_id,n.event_id,n.event_booth_id)))
      or exists(select 1 from staged
        join private.task_joined_booths j on j.team_id=parts[1]::uuid and j.event_id=parts[2]::uuid
        where j.image_paths ? p_path
          and private.my_event_day_operation(j.team_id,j.event_id,private.event_booth_day(j.team_id,j.event_id,j.booth_a_id)))
    when p_write then exists(select 1 from task_path
      join private.field_task_locations l on l.team_id=parts[1]::uuid and l.event_id=parts[2]::uuid and l.task_id=parts[3]::uuid
      where l.archived_at is null and parts[4]=(select auth.uid())::text
        and private.my_event_day_operation(l.team_id,l.event_id,l.event_day))
    else exists(select 1 from task_path
      join public.booth_tasks t on t.id=parts[3]::uuid and t.team_id=parts[1]::uuid and t.event_id=parts[2]::uuid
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
      or ((select parts from staged) is not null and (select parts[4] from staged) <> 'note' and (
        exists (
          select from staged
          join public.booth_tasks t on (t.team_id, t.event_id) = (staged.parts[1]::uuid, staged.parts[2]::uuid)
          join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
          where t.archived_at is null and l.archived_at is null
            and t.field_product_images is not null and t.field_product_images <> '[]'::jsonb
            and t.field_product_images ? p_path
            and private.my_event_day_operation(l.team_id, l.event_id, l.event_day)
        ) or exists (
          select from staged
          join public.booth_tasks t on (t.team_id, t.event_id) = (staged.parts[1]::uuid, staged.parts[2]::uuid)
          join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
            and r.customer_demand_id is not null
          join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
          where t.archived_at is null and l.archived_at is null and t.field_product_images is null
            and t.field_request_images is not null and t.field_request_images <> '[]'::jsonb
            and t.field_request_images ? p_path
            and private.my_event_day_operation(l.team_id, l.event_id, l.event_day)
        )
      ))
  end;
$function$;
revoke all on function private.field_demand_image_allowed(text, boolean) from public, anon, service_role;

-- Evaluate references after the task change, including any surviving references
-- on this same row. Historical request arrays can be shadowed by product edits.
create or replace function private.release_unused_task_images()
returns trigger language plpgsql volatile security definer set search_path = '' as $$
begin
  if old.field_product_images is null and old.field_request_images is null
    and coalesce(old.field_order_note_images, '[]'::jsonb) = '[]'::jsonb then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    if (old.archived_at is not distinct from new.archived_at
        or (old.archived_at is not null and new.archived_at is null))
      and old.field_product_images is not distinct from new.field_product_images
      and old.field_request_images is not distinct from new.field_request_images
      and old.field_order_note_images is not distinct from new.field_order_note_images then
      return null;
    end if;
  end if;

  with candidates as (
    select value as path from jsonb_array_elements_text(old.field_product_images)
    union
    select value from jsonb_array_elements_text(old.field_request_images)
    union
    select value from jsonb_array_elements_text(old.field_order_note_images)
  ),
  parsed as materialized (
    select path, private.task_entry_image_path(path) as parts from candidates
  ),
  removed as (
    select path from parsed
    where parsed.parts is not null and parsed.parts[1] = old.team_id::text
      and parsed.parts[2] = old.event_id::text and parsed.parts[4] <> 'note'
  )
  update private.media_objects o
  set status = 'discarded', discarded_at = clock_timestamp()
  from removed
  where o.logical_bucket = 'stallrun-demand-images' and o.logical_path = removed.path and o.status = 'ready'
    and (o.team_id is null or o.team_id = old.team_id)
    and (o.event_id is null or o.event_id = old.event_id)
    and not exists (
      select from public.booth_tasks t
      where (t.team_id, t.event_id) = (old.team_id, old.event_id) and t.archived_at is null
        and t.field_product_images is not null and t.field_product_images <> '[]'::jsonb
        and t.field_product_images ? removed.path
    )
    and not exists (
      select from public.booth_tasks t
      join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
      where (t.team_id, t.event_id) = (old.team_id, old.event_id) and t.archived_at is null
        and t.field_product_images is null and r.customer_demand_id is not null
        and t.field_request_images is not null and t.field_request_images <> '[]'::jsonb
        and t.field_request_images ? removed.path
    )
    and not exists (
      select from public.booth_tasks t
      where (t.team_id, t.event_id) = (old.team_id, old.event_id) and t.archived_at is null
        and t.field_order_note_images <> '[]'::jsonb and t.field_order_note_images ? removed.path
    )
    -- A catalog entry survives task archival until explicitly excluded.
    and not exists (
      select from public.booth_tasks t
      join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
      where (t.team_id, t.event_id) = (old.team_id, old.event_id) and r.customer_demand_id is null
        and t.field_request_images is not null and t.field_request_images <> '[]'::jsonb
        and t.field_request_images ? removed.path
        and not exists (
          select from private.activity_booth_catalog_exclusions e
          where (e.team_id, e.event_id, e.event_booth_id) = (t.team_id, t.event_id, t.event_booth_id)
            and e.joined_booth_id is not distinct from r.joined_booth_id
            and e.image_refs ? removed.path
        )
    )
    and not exists (
      select from private.booth_task_notes n
      where (n.team_id, n.event_id) = (old.team_id, old.event_id)
        and n.image_paths <> '[]'::jsonb and n.image_paths ? removed.path
    )
    and not exists (
      select from private.task_joined_booths j
      where (j.team_id, j.event_id) = (old.team_id, old.event_id)
        and j.image_paths <> '[]'::jsonb and j.image_paths ? removed.path
    );
  return null;
end;
$$;
revoke all on function private.release_unused_task_images() from public, anon, authenticated, service_role;

drop trigger if exists release_unused_task_images on public.booth_tasks;
create trigger release_unused_task_images
  after update of archived_at, field_product_images, field_request_images, field_order_note_images or delete
  on public.booth_tasks
  for each row
  execute function private.release_unused_task_images();

notify pgrst, 'reload schema';
commit;
