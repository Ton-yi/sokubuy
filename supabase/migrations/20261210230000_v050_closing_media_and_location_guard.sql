-- v0.5.0 closing:
--   1(a) Allow item-level task_booth_edit on unmapped booths while keeping booth-metadata guard (42501).
--   1(b) Preserve legitimate existing #portal, importedOrderNote, external URL and teammate legacy image
--        paths across task_booth_edit, task_booth_edit_with_order_images, edit_activity_booth_catalog,
--        validate_task_product_images, field_task_location_command and can_read_order_note_image,
--        while keeping unauthorized foreign/arbitrary storage path and URL injection blocked.
--   1(c) Allow immediate same-owner cleanup_required recovery in public.media_register_pending_upload
--        after aborted/timed-out uploads (strictly using PT409 for business conflicts).
--   3(a) Refactor public.media_authorize_reads into a set-based CTE/JOIN batch query.
--   4    Enforce last_venue and last_hall deletion guards in private.detach_activity_map_location.
begin;
set local lock_timeout = '5s';

create or replace function private.activity_booth_catalog_images(
  p_team uuid, p_event uuid, p_booth uuid, p_joined uuid, p_booth_paths jsonb
) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with candidates as (
    select image, 1 as source, '' as owner, position
    from jsonb_array_elements(private.field_demand_image_projection('[]'::jsonb, coalesce(p_booth_paths, '[]'::jsonb)))
      with ordinality as i(image, position)
    union all
    select image, 2, '', position from private.demand_booth_details d
    cross join lateral jsonb_array_elements(d.images) with ordinality as i(image, position)
    where (d.team_id, d.event_id, d.event_booth_id) = (p_team, p_event, p_booth) and p_joined is null
    union all
    select image, 2, '', position from private.demand_joined_booth_details d
    cross join lateral jsonb_array_elements(d.images) with ordinality as i(image, position)
    where (d.team_id, d.event_id, d.joined_booth_id, d.event_booth_id) = (p_team, p_event, p_joined, p_booth)
    union all
    select image, 3, t.id::text, position from public.booth_tasks t
    join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    cross join lateral jsonb_array_elements(private.field_demand_image_projection(r.request_images, t.field_request_images))
      with ordinality as i(image, position)
    where (t.team_id, t.event_id, t.event_booth_id) = (p_team, p_event, p_booth)
      and r.customer_demand_id is null and r.joined_booth_id is not distinct from p_joined
  ), distinct_images as (
    select distinct on (ref) image, source, owner, position
    from candidates c cross join lateral (
      select coalesce(nullif(c.image->>'path', ''), nullif(c.image->>'url', '')) as ref
    ) image_ref
    where ref is not null and not exists(
      select 1 from private.activity_booth_catalog_exclusions e
      where (e.team_id, e.event_id, e.event_booth_id) = (p_team, p_event, p_booth)
        and e.joined_booth_id is not distinct from p_joined and e.image_refs ? ref)
    order by ref, source, owner, position
  )
  select coalesce(jsonb_agg(image order by source, owner, position), '[]'::jsonb) from distinct_images;
$$;

create or replace function private.task_booth_edit_images(
  p_paths jsonb, p_current jsonb, p_team uuid, p_event uuid, p_booth uuid, p_task uuid, p_actor uuid
) returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_path text;
  v_parts text[];
begin
  if jsonb_typeof(p_paths) is distinct from 'array' then
    raise exception 'Provide a list of attached images.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_paths) > 10
    or exists(select 1 from jsonb_array_elements(p_paths) i where jsonb_typeof(i) <> 'string')
    or (select count(distinct value) from jsonb_array_elements_text(p_paths)) <> jsonb_array_length(p_paths) then
    raise exception 'Up to ten distinct images are allowed.' using errcode = '22023';
  end if;
  for v_path in select value from jsonb_array_elements_text(p_paths) loop
    if coalesce(p_current ? v_path, false) then continue; end if;
    if p_task is null then
      perform private.task_entry_images(jsonb_build_array(v_path), p_team, p_event, p_booth, 'note', p_actor);
    else
      v_parts := private.field_demand_image_path(v_path);
      if v_parts is null
        or (v_parts[1], v_parts[2], v_parts[3], v_parts[4]) is distinct from
          (p_team::text, p_event::text, p_task::text, p_actor::text)
        or not exists(select 1 from private.media_storage_objects o
          where o.bucket_id = 'stallrun-demand-images' and o.name = v_path
            and o.owner_id = p_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker, false)) then
        raise exception 'A task image is unavailable.' using errcode = '23503';
      end if;
    end if;
  end loop;
  return p_paths;
end;
$$;

create or replace function private.edit_activity_booth_catalog(
  p_team uuid, p_event uuid, p_booth uuid, p_joined uuid, p_actor uuid, p_images jsonb, p_current_paths jsonb
) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_current jsonb;
  v_hidden jsonb;
  v_path text;
  v_paths jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_images) is distinct from 'array'
    or exists(select 1 from jsonb_array_elements(p_images) i where jsonb_typeof(i) <> 'string')
    or (select count(distinct value) from jsonb_array_elements_text(p_images)) <> jsonb_array_length(p_images) then
    raise exception 'Provide distinct catalog images.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(distinct ref) filter (where ref is not null), '[]'::jsonb) into v_current
  from (
    select coalesce(nullif(i->>'path', ''), nullif(i->>'url', '')) as ref
      from jsonb_array_elements(private.activity_booth_catalog_images(p_team, p_event, p_booth, p_joined, p_current_paths)) i
    union all
    select value as ref
      from jsonb_array_elements_text(coalesce(p_current_paths, '[]'::jsonb))
  ) refs;
  for v_path in select value from jsonb_array_elements_text(p_images) loop
    if not (v_current ? v_path) then
      perform private.task_entry_images(jsonb_build_array(v_path), p_team, p_event, p_booth, 'note', p_actor);
    end if;
    if v_current ? v_path and not (coalesce(p_current_paths, '[]'::jsonb) ? v_path) then continue; end if;
    v_paths := v_paths || to_jsonb(v_path);
  end loop;
  if jsonb_array_length(v_paths) > 10 then
    raise exception 'Up to ten uploaded catalog images are allowed per booth.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(distinct value), '[]'::jsonb) into v_hidden from (
    select value from jsonb_array_elements_text(v_current)
      where not (p_images ? value) and not (coalesce(p_current_paths, '[]'::jsonb) ? value)
    union all
    select value from private.activity_booth_catalog_exclusions e cross join lateral jsonb_array_elements_text(e.image_refs)
      where (e.team_id, e.event_id, e.event_booth_id) = (p_team, p_event, p_booth)
        and e.joined_booth_id is not distinct from p_joined and not (p_images ? value)
  ) exclusions;
  if v_hidden <> '[]'::jsonb then
    insert into private.activity_booth_catalog_exclusions(team_id, event_id, event_booth_id, joined_booth_id, image_refs)
      values (p_team, p_event, p_booth, p_joined, v_hidden)
      on conflict (team_id, event_id, event_booth_id, joined_booth_id) do update set image_refs = excluded.image_refs;
  end if;
  return v_paths;
end;
$$;

create or replace function private.validate_task_product_images(
  p_images jsonb, p_task public.booth_tasks, p_request public.source_requests, p_actor uuid
) returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_current jsonb;
begin
  if jsonb_typeof(p_images) is distinct from 'array' then
    raise exception 'Provide a list of product images.' using errcode = '22023';
  end if;
  if p_request.customer_demand_id is null
    and exists(select 1 from jsonb_array_elements_text(p_images) i(value)
      where coalesce(p_task.field_request_images ? i.value, false)
        and not coalesce(p_task.field_product_images ? i.value, false)) then
    raise exception 'An existing catalog image cannot be assigned to a product.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(distinct ref) filter (where ref is not null), '[]'::jsonb) into v_current
  from (
    select coalesce(nullif(i->>'path', ''), nullif(i->>'url', '')) as ref
      from jsonb_array_elements(private.task_product_images(p_task, p_request)) i
    union all
    select value as ref
      from jsonb_array_elements_text(coalesce(p_task.field_product_images, '[]'::jsonb))
  ) refs;
  return private.task_booth_edit_images(p_images, v_current, p_task.team_id, p_task.event_id, null, p_task.id, p_actor);
end;
$$;

create or replace function private.can_read_order_note_image(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  with portal as (select private.customer_portal_demand_image_path(p_path) as parts)
  select exists(
    select 1 from public.booth_tasks t
    join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
    where t.team_id::text = coalesce((select parts[1] from portal), split_part(p_path, '/', 1))
      and t.event_id::text = coalesce((select parts[2] from portal), split_part(p_path, '/', 2))
      and t.field_order_note_images <> '[]'::jsonb and t.field_order_note_images ? p_path
      and t.archived_at is null and private.my_event_day_operation(t.team_id, t.event_id, l.event_day)
  );
$$;

create or replace function private.task_booth_edit(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_command constant text := 'task_booth_edit';
  v_hash text;
  v_previous public.operation_receipts%rowtype;
  v_event_revision text;
  v_booth_id uuid;
  v_location private.field_task_locations%rowtype;
  v_booth_name text;
  v_previous_name text;
  v_info_url text;
  v_info_url_cleared boolean;
  v_previous_info_url text;
  v_note jsonb;
  v_note_text text;
  v_note_images jsonb;
  v_old_note_text text;
  v_old_note_images jsonb;
  v_current_note_refs jsonb;
  v_items jsonb := coalesce(p_command->'items', '[]'::jsonb);
  v_item jsonb;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_priority_mode text;
  v_before private.task_booth_effective_requests%rowtype;
  v_after private.task_booth_effective_requests%rowtype;
  v_customer_name text;
  v_images jsonb;
  v_product_images jsonb;
  v_old_images jsonb;
  v_groups uuid[] := '{}';
  v_task_ids uuid[] := '{}';
  v_changes jsonb := '[]'::jsonb;
  v_shared boolean := false;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text) > 262144
    or (p_command - array['boothId', 'expectedEventRevision', 'boothName', 'boothNote', 'boothInfoUrl', 'catalogImages', 'items']) <> '{}'::jsonb
    or jsonb_typeof(p_command->'boothId') is distinct from 'string'
    or jsonb_typeof(p_command->'expectedEventRevision') is distinct from 'string'
    or p_command->>'expectedEventRevision' !~ '^[0-9]{1,19}$'
    or jsonb_typeof(v_items) is distinct from 'array' then
    raise exception 'Provide the booth and its current activity revision.' using errcode = '22023';
  end if;
  if jsonb_array_length(v_items) > 200
    or (select count(distinct value->>'taskId') from jsonb_array_elements(v_items)) <> jsonb_array_length(v_items)
    or (jsonb_array_length(v_items) = 0 and not (p_command ?| array['boothName', 'boothNote', 'boothInfoUrl', 'catalogImages'])) then
    raise exception 'Provide distinct edited task items or booth details.' using errcode = '22023';
  end if;
  v_booth_id := (p_command->>'boothId')::uuid;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_previous from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_previous.actor_id, v_previous.command_type, v_previous.payload_hash) is distinct from (v_actor, v_command, v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return v_previous.response;
  end if;
  select priority_mode, last_revision::text into strict v_priority_mode, v_event_revision from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id);
  if v_event_revision is distinct from p_command->>'expectedEventRevision' then
    raise exception 'The activity changed. Refresh the booth before saving.' using errcode = 'PT409';
  end if;
  select l.* into v_location from private.field_task_locations l
    where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth_id)
      and l.archived_at is null
    order by (l.mapped_booth_id is null), l.task_id limit 1;
  if not found or not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_location.event_day) then
    raise exception 'The selected booth is unavailable.' using errcode = '42501';
  end if;
  if v_location.mapped_booth_id is null
    and (p_command ?| array['boothName', 'boothInfoUrl', 'boothNote', 'catalogImages']) then
    raise exception 'The selected booth is unavailable.' using errcode = '42501';
  end if;
  if not private.task_entry_day_open(p_team_id, p_event_id, v_location.event_day) then
    raise exception 'This activity day no longer accepts task edits.' using errcode = '23514';
  end if;
  if p_command ? 'boothName' then
    if p_command->'boothName' <> 'null'::jsonb then
      v_booth_name := private.demand_text(p_command->'boothName', 1, 200, 'booth circle name');
      if private.task_entry_customer_name(v_booth_name) = '' then
        raise exception 'Enter a booth circle name or clear it.' using errcode = '22023';
      end if;
    end if;
    select c.booth_name into v_previous_name from private.activity_booth_circles c
      where (c.team_id, c.event_id, c.event_booth_id) = (p_team_id, p_event_id, v_location.mapped_booth_id)
        and c.joined_booth_id is not distinct from v_location.joined_booth_id;
    if v_booth_name collate "C" is distinct from v_previous_name then
      if v_booth_name is null then
        delete from private.activity_booth_circles c
          where (c.team_id, c.event_id, c.event_booth_id) = (p_team_id, p_event_id, v_location.mapped_booth_id)
            and c.joined_booth_id is not distinct from v_location.joined_booth_id;
      else
        insert into private.activity_booth_circles(team_id, event_id, event_booth_id, joined_booth_id, booth_name)
          values (p_team_id, p_event_id, v_location.mapped_booth_id, v_location.joined_booth_id, v_booth_name)
          on conflict (team_id, event_id, event_booth_id, joined_booth_id) do update set booth_name = excluded.booth_name;
      end if;
      v_shared := true;
    end if;
  end if;
  if p_command ? 'boothInfoUrl' then
    v_info_url := private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
    v_info_url_cleared := v_info_url is null;
    if v_location.joined_booth_id is null then
      select private.effective_booth_info_url(b.info_url, b.info_url_cleared, d.booth_url)
        into v_previous_info_url
        from public.event_booths b
        left join private.demand_booth_details d
          on (d.team_id, d.event_id, d.event_booth_id) = (b.team_id, b.event_id, b.id)
        where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_location.mapped_booth_id);
      update public.event_booths b
        set info_url = v_info_url, info_url_cleared = v_info_url_cleared
        where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_location.mapped_booth_id)
          and (b.info_url, b.info_url_cleared) is distinct from (v_info_url, v_info_url_cleared);
    else
      select private.effective_booth_info_url(j.info_url, j.info_url_cleared, jd.booth_url)
        into v_previous_info_url
        from private.task_joined_booths j
        left join private.demand_joined_booth_details jd
          on (jd.team_id, jd.event_id, jd.joined_booth_id) = (j.team_id, j.event_id, j.id)
        where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_location.joined_booth_id);
      update private.task_joined_booths j
        set info_url = v_info_url, info_url_cleared = v_info_url_cleared
        where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_location.joined_booth_id)
          and (j.info_url, j.info_url_cleared) is distinct from (v_info_url, v_info_url_cleared);
    end if;
    if v_info_url collate "C" is distinct from v_previous_info_url then
      v_shared := true;
    end if;
  end if;
  if p_command ?| array['boothNote', 'catalogImages'] then
    v_note := p_command->'boothNote';
    if p_command ? 'boothNote' and (jsonb_typeof(v_note) is distinct from 'object'
      or (v_note - array['text', 'images']) <> '{}'::jsonb or not (v_note ? 'text')
      or (p_command ? 'catalogImages' and v_note ? 'images')) then
      raise exception 'Provide booth note text and one list of catalog images.' using errcode = '22023';
    end if;
    if v_location.joined_booth_id is null then
      select n.note, n.image_paths into v_old_note_text, v_old_note_images from private.booth_task_notes n
        where (n.team_id, n.event_id, n.event_booth_id) = (p_team_id, p_event_id, v_location.mapped_booth_id);
    else
      select j.note, j.image_paths into strict v_old_note_text, v_old_note_images from private.task_joined_booths j
        where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_location.joined_booth_id);
    end if;
    v_note_text := case when p_command ? 'boothNote' then private.demand_text(v_note->'text', 0, 2000, 'customer booth note')
      else coalesce(v_old_note_text, '') end;
    v_note_images := coalesce(v_old_note_images, '[]'::jsonb);
    if p_command ? 'catalogImages' then
      v_note_images := private.edit_activity_booth_catalog(p_team_id, p_event_id, v_location.mapped_booth_id,
        v_location.joined_booth_id, v_actor, p_command->'catalogImages', v_note_images);
      v_shared := true;
    elsif v_note ? 'images' then
      select coalesce(jsonb_agg(distinct ref) filter (where ref is not null), '[]'::jsonb) into v_current_note_refs
      from (
        select value as ref from jsonb_array_elements_text(coalesce(v_old_note_images, '[]'::jsonb))
        union all
        select coalesce(nullif(i->>'path', ''), nullif(i->>'url', '')) as ref
          from jsonb_array_elements(private.activity_booth_catalog_images(p_team_id, p_event_id,
            v_location.mapped_booth_id, v_location.joined_booth_id, v_old_note_images)) i
      ) refs;
      v_note_images := private.task_booth_edit_images(v_note->'images', v_current_note_refs, p_team_id, p_event_id,
        v_location.mapped_booth_id, null, v_actor);
    end if;
    if (v_note_text, v_note_images) is distinct from (coalesce(v_old_note_text, ''), coalesce(v_old_note_images, '[]'::jsonb)) then
      if v_location.joined_booth_id is null then
        insert into private.booth_task_notes as current_note(team_id, event_id, event_booth_id, note, image_paths, version)
          values (p_team_id, p_event_id, v_location.mapped_booth_id, v_note_text, v_note_images, 1)
          on conflict (team_id, event_id, event_booth_id) do update
            set note = excluded.note, image_paths = excluded.image_paths, version = current_note.version + 1;
      else
        update private.task_joined_booths j set note = v_note_text, image_paths = v_note_images, version = coalesce(j.version, 0) + 1
          where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_location.joined_booth_id);
      end if;
      v_shared := true;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(v_items) order by value->>'taskId' loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or (v_item - array['taskId', 'version', 'customerName', 'itemName', 'quantityRequested', 'referenceUnitPriceMinor',
        'maxUnitPriceMinor', 'priority', 'note', 'images', 'productImages']) <> '{}'::jsonb
      or (v_item ?& array['images', 'productImages'])
      or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or jsonb_typeof(v_item->'version') is distinct from 'string' then
      raise exception 'Provide each edited task and its current version.' using errcode = '22023';
    end if;
    select t.* into v_task from public.booth_tasks t
      join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
      where (t.team_id, t.event_id, t.id) = (p_team_id, p_event_id, (v_item->>'taskId')::uuid)
        and l.booth_group_id = v_booth_id and l.archived_at is null;
    if not found then raise exception 'The edited task does not belong to this booth.' using errcode = '42501'; end if;
    if v_task.version::text is distinct from v_item->>'version' then
      raise exception 'The task changed. Refresh the booth before saving.' using errcode = 'PT409';
    end if;
    select * into strict v_request from public.source_requests r
      where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
    select * into strict v_before from private.task_booth_effective_requests r
      where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
    v_after := v_before;
    if v_item ? 'customerName' then
      v_customer_name := private.task_entry_customer_name(private.demand_text(v_item->'customerName', 1, 200, 'customer name'));
      if v_customer_name = '' then raise exception 'Enter the customer name.' using errcode = '22023'; end if;
      if not exists(select 1 from private.demand_customers c where (c.team_id, c.id) = (p_team_id, v_before.customer_id)
        and c.display_name = v_customer_name) then
        v_after.customer_id := private.task_booth_edit_customer(p_team_id, v_customer_name);
      end if;
    end if;
    if v_item ? 'itemName' then
      v_after.item_name := private.task_entry_customer_name(private.demand_text(v_item->'itemName', 1, 300, 'item name'));
      if v_after.item_name = '' then raise exception 'Enter the product name.' using errcode = '22023'; end if;
    end if;
    if v_item ? 'quantityRequested' then
      v_after.quantity_requested := private.field_integer(v_item->'quantityRequested', 0, 1000000);
    end if;
    if v_item ? 'referenceUnitPriceMinor' then
      v_after.has_reference_price := true;
      v_after.reference_unit_price_minor := case when v_item->'referenceUnitPriceMinor' <> 'null'::jsonb
        then private.field_integer(v_item->'referenceUnitPriceMinor', 0, 9007199254740991) end;
    end if;
    if v_item ? 'maxUnitPriceMinor' then
      v_after.max_unit_price_minor := case when v_item->'maxUnitPriceMinor' <> 'null'::jsonb
        then private.field_integer(v_item->'maxUnitPriceMinor', 0, 9007199254740991) end;
    end if;
    if v_item ? 'priority' then
      v_after.priority := v_item->>'priority';
      if v_after.priority is null or not private.valid_priority(v_after.priority)
        or (v_after.priority is distinct from v_before.priority and not private.event_priority_mode_allows(v_priority_mode, v_after.priority)) then
        raise exception 'Choose a valid task priority.' using errcode = '22023';
      end if;
    end if;
    if (v_after.customer_id, v_after.item_name, v_after.quantity_requested, v_after.has_reference_price,
      v_after.reference_unit_price_minor, v_after.max_unit_price_minor, v_after.priority) is distinct from
      (v_before.customer_id, v_before.item_name, v_before.quantity_requested, v_before.has_reference_price,
      v_before.reference_unit_price_minor, v_before.max_unit_price_minor, v_before.priority)
      and (v_task.execution_status = 'done' or exists(select 1 from public.purchase_records p
        where (p.team_id, p.event_id, p.task_id) = (p_team_id, p_event_id, v_task.id))
        or private.field_settlement_pending_arrival(p_team_id, p_event_id, v_task.id, v_location.event_day)) then
      raise exception 'Purchased task demand values cannot be changed.' using errcode = '23514';
    end if;
    if v_request.customer_demand_id is not null and (v_after.customer_id, v_after.priority) is distinct from
      (v_before.customer_id, v_before.priority) then
      v_groups := array_append(v_groups, v_request.customer_demand_id);
    end if;
    if v_item ? 'note' then
      v_after.note := case when v_item->'note' <> 'null'::jsonb then
        nullif(private.demand_text(v_item->'note', 0, 2000, 'customer booth note'), '') end;
    end if;
    v_images := v_task.field_request_images;
    v_product_images := v_task.field_product_images;
    if v_item ? 'productImages' or (v_item ? 'images' and v_request.customer_demand_id is not null) then
      v_product_images := private.validate_task_product_images(coalesce(v_item->'productImages', v_item->'images'),
        v_task, v_request, v_actor);
    elsif v_item ? 'images' then
      if (v_task.event_booth_id, v_request.joined_booth_id) is distinct from
        (v_location.mapped_booth_id, v_location.joined_booth_id)
        or exists(select 1 from jsonb_array_elements_text(v_task.field_product_images) i(value) where v_item->'images' ? i.value) then
        raise exception 'Edit the catalog at the original activity booth.' using errcode = '42501';
      end if;
      select coalesce(jsonb_agg(distinct ref) filter (where ref is not null), '[]'::jsonb) into v_old_images
      from (
        select coalesce(nullif(i->>'path', ''), nullif(i->>'url', '')) as ref
          from jsonb_array_elements(private.field_demand_image_projection(v_request.request_images, v_task.field_request_images)) i
        union all
        select value as ref
          from jsonb_array_elements_text(coalesce(v_task.field_request_images, '[]'::jsonb))
      ) refs;
      v_images := private.task_booth_edit_images(v_item->'images', v_old_images, p_team_id, p_event_id, null, v_task.id, v_actor);
    end if;
    if v_after is distinct from v_before then
      insert into private.task_booth_request_edits(team_id, event_id, source_request_id, customer_id, item_name, quantity_requested,
        has_reference_price, reference_unit_price_minor, max_unit_price_minor, priority, note)
      values (p_team_id, p_event_id, v_task.source_request_id, v_after.customer_id, v_after.item_name, v_after.quantity_requested,
        v_after.has_reference_price, v_after.reference_unit_price_minor, v_after.max_unit_price_minor, v_after.priority, v_after.note)
      on conflict (team_id, event_id, source_request_id) do update set
        customer_id = excluded.customer_id, item_name = excluded.item_name, quantity_requested = excluded.quantity_requested,
        has_reference_price = excluded.has_reference_price, reference_unit_price_minor = excluded.reference_unit_price_minor,
        max_unit_price_minor = excluded.max_unit_price_minor, priority = excluded.priority, note = excluded.note;
    end if;
    if v_after is distinct from v_before or (v_images, v_product_images) is distinct from
      (v_task.field_request_images, v_task.field_product_images) then
      update public.booth_tasks t set version = version + 1, updated_at = clock_timestamp(),
        field_request_images = v_images, field_product_images = v_product_images
        where (t.team_id, t.event_id, t.id) = (p_team_id, p_event_id, v_task.id);
      v_task_ids := array_append(v_task_ids, v_task.id);
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'entity', 'booth_task', 'entityId', v_task.id, 'taskId', v_task.id, 'action', 'upsert',
        'eventDay', v_location.event_day, 'boothCode', v_location.booth_code, 'taskLabel', v_after.item_name,
        'changedFields', (select jsonb_agg(key order by key) from jsonb_object_keys(v_item - array['taskId', 'version']) key)));
    end if;
  end loop;

  if exists(
    select 1 from private.field_task_locations l
    join public.source_requests r on (r.team_id, r.event_id, r.id) = (l.team_id, l.event_id, l.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id, effective.event_id, effective.id) = (r.team_id, r.event_id, r.id)
    where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth_id) and l.archived_at is null
      and r.customer_demand_id = any(v_groups)
    group by r.customer_demand_id having count(distinct (effective.customer_id, effective.priority)) > 1
  ) then
    raise exception 'Update the customer and priority together for this booth demand group.' using errcode = '23514';
  end if;
  if v_shared then
    v_changes := v_changes || coalesce((select jsonb_agg(jsonb_build_object(
      'entity', 'booth_task', 'entityId', l.task_id, 'taskId', l.task_id, 'action', 'upsert',
      'eventDay', l.event_day, 'boothCode', l.booth_code, 'taskLabel', r.item_name) order by l.task_id)
      from private.field_task_locations l
      join private.task_booth_effective_requests r on (r.team_id, r.event_id, r.id) = (l.team_id, l.event_id, l.source_request_id)
      where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, v_booth_id)
        and l.archived_at is null and not (l.task_id = any(v_task_ids))), '[]'::jsonb);
  end if;
  if v_changes = '[]'::jsonb then
    return jsonb_build_object('revision', v_event_revision, 'taskIds', '[]'::jsonb);
  end if;
  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command, v_changes) returning revision into v_revision;
  v_response := jsonb_build_object('revision', v_revision::text, 'taskIds', to_jsonb(v_task_ids));
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$$;

create or replace function private.task_booth_edit_with_order_images(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  booth uuid := (p_command->>'boothId')::uuid;
  day date;
  digest text;
  prior private.field_booth_action_receipts%rowtype;
  items jsonb := coalesce(p_command->'items', '[]'::jsonb);
  stripped jsonb;
  result jsonb;
  rev bigint;
  item jsonb;
  task public.booth_tasks%rowtype;
  req public.source_requests%rowtype;
  current_note_images jsonb;
  paths jsonb;
  changes jsonb := '[]';
  ids jsonb := '[]';
begin
  perform private.lock_member_scope(p_team_id, p_event_id, array[actor]);
  select l.event_day into day from private.field_task_locations l
    where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, booth)
      and l.archived_at is null
    order by (l.mapped_booth_id is null), l.task_id limit 1;
  if not found or not private.can_manage_event(p_team_id, p_event_id) or not private.can_operate_event_day(p_team_id, p_event_id, actor, day) then
    raise exception 'This booth cannot be edited.' using errcode = '42501';
  end if;
  if p_operation_id is null or jsonb_typeof(items) is distinct from 'array' or octet_length(p_command::text) > 524288 then
    raise exception 'Invalid booth edit.' using errcode = '22023';
  end if;
  digest := encode(sha256(convert_to(jsonb_build_array('order_note_images', p_command)::text, 'UTF8')), 'hex');
  select * into prior from private.field_booth_action_receipts r
    where (r.team_id, r.event_id, r.operation_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (prior.actor_id, prior.digest) is distinct from (actor, digest) then raise exception 'Operation ID reused.' using errcode = '23505'; end if;
    return prior.response;
  end if;
  select coalesce(jsonb_agg(i.value - 'noteImages' order by i.position), '[]'::jsonb) into stripped
    from jsonb_array_elements(items) with ordinality i(value, position);
  -- This verifies every input task, version, settlement, booth, expected event revision and all regular edit fields.
  result := private.task_booth_edit(p_team_id, p_event_id, gen_random_uuid(), jsonb_set(p_command, '{items}', stripped, true));
  for item in select value from jsonb_array_elements(items) where value ? 'noteImages' order by value->>'taskId' loop
    select * into strict task from public.booth_tasks t where (t.team_id, t.event_id, t.id) = (p_team_id, p_event_id, (item->>'taskId')::uuid);
    select * into strict req from public.source_requests r where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, task.source_request_id);
    select coalesce(jsonb_agg(distinct ref) filter (where ref is not null), '[]'::jsonb) into current_note_images
    from (
      select value as ref
        from jsonb_array_elements_text(coalesce(task.field_order_note_images, '[]'::jsonb))
      union all
      select coalesce(nullif(img->>'path', ''), nullif(img->>'url', '')) as ref
        from private.demand_order_note_images i
        cross join lateral jsonb_array_elements(i.images) img
        where req.joined_booth_id is null
          and (i.team_id, i.event_id, i.booth_id, i.customer_id) = (req.team_id, req.event_id, req.event_booth_id, req.customer_id)
          and private.can_operate_event_day(p_team_id, p_event_id, actor, private.event_booth_day(p_team_id, p_event_id, req.event_booth_id))
      union all
      select coalesce(nullif(img->>'path', ''), nullif(img->>'url', '')) as ref
        from private.demand_joined_order_note_images ji
        cross join lateral jsonb_array_elements(ji.images) img
        where req.joined_booth_id is not null
          and (ji.team_id, ji.event_id, ji.joined_booth_id, ji.customer_id) = (req.team_id, req.event_id, req.joined_booth_id, req.customer_id)
          and private.can_operate_event_day(p_team_id, p_event_id, actor, private.event_booth_day(p_team_id, p_event_id, req.event_booth_id))
    ) refs;
    paths := private.task_booth_edit_images(item->'noteImages', current_note_images, p_team_id, p_event_id, null, task.id, actor);
    if paths is distinct from task.field_order_note_images then
      update public.booth_tasks set field_order_note_images = paths, version = version + 1, updated_at = clock_timestamp() where id = task.id;
      changes := changes || jsonb_build_array(jsonb_build_object('entity', 'booth_task', 'entityId', task.id, 'taskId', task.id, 'action', 'upsert',
        'eventDay', day, 'changedFields', jsonb_build_array('noteImages')));
      if not ((result->'taskIds') ? task.id::text) then ids := ids || jsonb_build_array(task.id); end if;
    end if;
  end loop;
  if changes <> '[]' then
    insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
      values (p_team_id, p_event_id, gen_random_uuid(), 'task_booth_edit', changes)
      returning revision into rev;
    result := jsonb_build_object('revision', rev::text, 'taskIds', (result->'taskIds') || ids);
  end if;
  insert into private.field_booth_action_receipts values (p_team_id, p_event_id, p_operation_id, actor, digest, result);
  return result;
end;
$$;

create or replace function private.field_task_location_command(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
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
  v_mapped_code text;
  v_storage_code text;
  v_long_input boolean := false;
  v_explicit_day date;
  v_explicit_hall uuid;
  v_explicit_code text;
  v_target_joined_id uuid;
  v_explicit_booth public.event_booths%rowtype;
  v_explicit_joined_code text;
  v_canonical_joined text;
  v_second_booth public.event_booths%rowtype;
  v_target_map public.event_maps%rowtype;
  v_match record;
  v_item jsonb;
  v_product jsonb := p_command->'product';
  v_item_name text;
  v_booth_name text;
  v_expected_booth_name text;
  v_changed_booth_name boolean;
  v_info_url text;
  v_info_url_cleared boolean;
  v_previous_info_url text;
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
    or v_type is null or v_type not in ('relocate', 'remove', 'images', 'edit')
    or jsonb_typeof(p_command->'items') is distinct from 'array' or octet_length(p_command::text) > 32768 then
    raise exception 'Invalid task correction.' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_command->'items');
  if v_count not between 1 and 100 or (select count(distinct item->>'taskId') from jsonb_array_elements(p_command->'items') item) <> v_count
    or (p_command ?& array['requestImages', 'productImages'])
    or (v_type <> 'edit' and p_command ?| array['product', 'targetJoinedBoothId', 'boothName', 'expectedBoothName', 'boothInfoUrl'])
    or (v_type = 'edit' and (v_count <> 1
      or (p_command - array['type', 'items', 'product', 'productImages', 'targetDay', 'boothCode', 'targetBoothId',
        'targetJoinedBoothId', 'boothName', 'expectedBoothName', 'boothInfoUrl']) <> '{}'::jsonb
      or not (p_command ?| array['product', 'productImages', 'targetDay', 'boothCode', 'targetBoothId', 'boothName', 'boothInfoUrl'])
      or (p_command ? 'targetJoinedBoothId' and not (p_command ? 'targetBoothId'))
      or (p_command ? 'boothName') <> (p_command ? 'expectedBoothName')))
    or (v_type = 'remove' and p_command ?| array['targetDay', 'boothCode', 'targetBoothId', 'requestImages', 'productImages'])
    or (v_type = 'images' and (not (p_command ?| array['requestImages', 'productImages']) or p_command ?| array['targetDay', 'boothCode', 'targetBoothId']))
    or (v_type = 'relocate' and not (p_command ?| array['targetDay', 'boothCode', 'targetBoothId', 'requestImages', 'productImages'])) then
    raise exception 'Choose tasks and specify a valid correction.' using errcode = '22023';
  end if;
  if v_type = 'edit' then
    if (p_command ? 'product' and (jsonb_typeof(v_product) is distinct from 'object' or v_product = '{}'::jsonb
        or (v_product - array['itemName', 'quantityRequested', 'referenceUnitPriceMinor', 'maxUnitPriceMinor']) <> '{}'::jsonb))
      or (p_command ? 'targetBoothId' and jsonb_typeof(p_command->'targetBoothId') is distinct from 'string')
      or (p_command ? 'targetJoinedBoothId' and jsonb_typeof(p_command->'targetJoinedBoothId') is distinct from 'string') then
      raise exception 'Choose a map booth or provide valid product fields.' using errcode = '22023';
    end if;
    if p_command ? 'boothName' then
      v_booth_name := private.demand_text(p_command->'boothName', 1, 200, 'booth circle name');
      if private.task_entry_customer_name(v_booth_name) = '' then
        raise exception 'Enter a booth circle name.' using errcode = '22023';
      end if;
      if p_command->'expectedBoothName' <> 'null'::jsonb then
        v_expected_booth_name := private.demand_text(p_command->'expectedBoothName', 1, 200, 'expected booth circle name');
      end if;
    end if;
    if p_command ? 'boothInfoUrl' then
      v_info_url := private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
      v_info_url_cleared := v_info_url is null;
    end if;
  end if;
  if p_command ? 'targetDay' then
    if jsonb_typeof(p_command->'targetDay') not in ('string', 'null')
      or (p_command->>'targetDay' is not null and p_command->>'targetDay' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Choose an activity day.' using errcode = '22023';
    end if;
    v_explicit_day := (p_command->>'targetDay')::date;
  end if;
  if p_command ? 'boothCode' then
    v_explicit_code := private.normalize_field_booth_text(private.demand_text(p_command->'boothCode', 1, 97, 'booth code'));
    v_long_input := length(p_command->>'boothCode') > 80;
    if v_explicit_code = '' or v_explicit_code ~ '[[:cntrl:]]' then
      raise exception 'Enter a booth code.' using errcode = '22023';
    end if;
  end if;
  if p_command ?| array['requestImages', 'productImages'] then
    v_images := coalesce(p_command->'productImages', p_command->'requestImages');
    if v_count <> 1 or jsonb_typeof(v_images) is distinct from 'array' then
      raise exception 'Edit images for one task at a time.' using errcode = '22023';
    end if;
    if jsonb_array_length(v_images) > 10 or exists (select 1 from jsonb_array_elements(v_images) i where jsonb_typeof(i) <> 'string')
      or (select count(distinct value) from jsonb_array_elements_text(v_images)) <> jsonb_array_length(v_images) then
      raise exception 'Up to ten distinct task images are supported.' using errcode = '22023';
    end if;
  end if;
  if not private.has_full_event_access(p_team_id, p_event_id, v_actor) and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.has_full_event_access(p_team_id, p_event_id, v_actor) and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;

  if v_type = 'edit' and not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;

  v_command_type := 'field_task_' || v_type;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_previous from public.operation_receipts r where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_previous.actor_id, v_previous.command_type, v_previous.payload_hash) is distinct from (v_actor, v_command_type, v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return v_previous.response;
  end if;
  select * into strict v_event from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id);
  if v_event.status in ('closed', 'archived') or exists(select 1 from public.settlement_versions s where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized') then
    raise exception 'The activity has already closed or settled.' using errcode = '23514';
  end if;
  if p_command ? 'targetDay' then
    if (v_explicit_day is not null and not exists(select 1 from public.event_days d where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, v_explicit_day)))
      or (v_explicit_day is null and exists(select 1 from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id))) then
      raise exception 'Choose an existing activity day.' using errcode = '22023';
    end if;
  end if;
  if p_command ? 'targetBoothId' then
    v_explicit_joined_code := case when p_command ? 'targetJoinedBoothId' then v_explicit_code end;
    select m.event_day, m.hall_id, b.normalized_booth_code into v_explicit_day, v_explicit_hall, v_explicit_code
    from public.event_booths b join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
    where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, (p_command->>'targetBoothId')::uuid)
      and (not (p_command ? 'targetDay') or m.event_day is not distinct from v_explicit_day)
      and (v_type <> 'edit' or private.task_entry_current_booth(b, m))
      and (not (p_command ? 'boothCode') or p_command ? 'targetJoinedBoothId'
        or b.normalized_booth_code = coalesce(private.demand_booth_code(v_explicit_code, m.template_snapshot->'rules'),
          private.match_map_single_code(p_team_id, p_event_id, m.id, m.template_snapshot->'rules', v_explicit_code), v_explicit_code));
    if not found or not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_explicit_day) then
      raise exception 'The selected map booth is unavailable.' using errcode = '42501';
    end if;
    if p_command ? 'targetJoinedBoothId' then
      select b.* into strict v_explicit_booth from public.event_booths b
        where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, (p_command->>'targetBoothId')::uuid);
      select b.* into v_second_booth from public.event_booths b
        where (b.team_id, b.event_id, b.event_map_id, b.id) = (p_team_id, p_event_id, v_explicit_booth.event_map_id, (p_command->>'targetJoinedBoothId')::uuid);
      select * into strict v_target_map from public.event_maps m
        where (m.team_id, m.event_id, m.id) = (p_team_id, p_event_id, v_explicit_booth.event_map_id);
      v_canonical_joined := private.joined_booth_code(v_explicit_booth.normalized_booth_code, v_explicit_booth.unit_suffix,
        v_second_booth.normalized_booth_code, v_second_booth.unit_suffix);
      if v_second_booth.id is null or (v_explicit_joined_code is not null
        and v_explicit_joined_code is distinct from v_canonical_joined and not exists (
          select 1 from private.match_map_joined_booth(p_team_id, p_event_id, v_target_map.id, v_target_map.template_snapshot->'rules', v_explicit_joined_code) m
          where (m.booth_a_id, m.booth_b_id) = (v_explicit_booth.id, v_second_booth.id))) then
        raise exception 'Select the two halves of the same booth.' using errcode = '22023';
      end if;
      v_explicit_code := v_canonical_joined;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(p_command->'items') order by value->>'taskId' loop
    if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or jsonb_typeof(v_item->'version') is distinct from 'string' or coalesce(v_item->>'version', '') !~ '^[1-9][0-9]{0,18}$' then
      raise exception 'A task and its current version are required.' using errcode = '22023';
    end if;
    select * into v_task from public.booth_tasks t where (t.team_id, t.event_id, t.id) = (p_team_id, p_event_id, (v_item->>'taskId')::uuid);
    select * into v_before from private.field_task_locations l where (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, v_task.id);
    if not found or not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_before.event_day) then
      raise exception 'The activity task is unavailable.' using errcode = '42501';
    end if;
    if v_task.archived_at is not null or v_task.version::text is distinct from v_item->>'version' then
      raise exception 'The task changed. Refresh before retrying.' using errcode = 'PT409';
    end if;
    v_target_day := v_before.event_day;
    v_target_hall := v_before.hall_id;
    v_target_code := v_before.booth_code;
    if p_command ?| array['targetDay', 'targetBoothId'] then v_target_day := v_explicit_day; end if;
    if p_command ? 'targetBoothId' then v_target_hall := v_explicit_hall; end if;
    if p_command ?| array['boothCode', 'targetBoothId'] then v_target_code := v_explicit_code; end if;
    if not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_target_day) then
      raise exception 'The destination activity day is unavailable.' using errcode = '42501';
    end if;
    if v_type = 'edit' and (not private.task_entry_day_open(p_team_id, p_event_id, v_before.event_day)
      or not private.task_entry_day_open(p_team_id, p_event_id, v_target_day)) then
      raise exception 'This activity day no longer accepts task edits.' using errcode = '23514';
    end if;
    v_target_joined_id := v_task.field_joined_booth_id;
    if p_command ?| array['targetDay', 'boothCode', 'targetBoothId'] then
      v_target_joined_id := null;
      if p_command ? 'targetJoinedBoothId' then
        v_target_joined_id := private.ensure_task_joined_booth(v_explicit_booth, (p_command->>'targetJoinedBoothId')::uuid);
      elsif not (p_command ? 'targetBoothId') and (p_command ? 'boothCode' or v_before.joined_booth_id is not null) then
        select m.* into v_target_map from public.event_maps m
          where (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, v_target_hall)
            and m.event_day is not distinct from v_target_day;
        if not (p_command ? 'boothCode') or private.is_joined_booth_label(v_target_code) then
          v_target_joined_id := private.resolve_task_joined_booth(p_team_id, p_event_id, v_target_day, v_target_hall, v_target_code);
          select resolved.booth_number into strict v_target_code
            from private.field_location_booth(p_team_id, p_event_id, v_target_map.id, v_target_joined_id) resolved;
        elsif v_target_map.id is not null then
          select * into v_match from private.match_map_joined_booth(p_team_id, p_event_id, v_target_map.id, v_target_map.template_snapshot->'rules', v_target_code);
          if found then
            select * into strict v_explicit_booth from public.event_booths b
              where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_match.booth_a_id);
            v_target_joined_id := private.ensure_task_joined_booth(v_explicit_booth, v_match.booth_b_id);
            v_target_code := v_match.joined_code;
          else
            select b.normalized_booth_code into v_mapped_code from public.event_booths b
              where (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, v_target_map.id)
                and b.normalized_booth_code = coalesce(private.demand_booth_code(v_target_code, v_target_map.template_snapshot->'rules'),
                  private.match_map_single_code(p_team_id, p_event_id, v_target_map.id, v_target_map.template_snapshot->'rules', v_target_code))
                and private.task_entry_current_booth(b, v_target_map);
            if found then v_target_code := v_mapped_code; end if;
          end if;
        end if;
      end if;
    end if;
    if v_long_input and (v_target_joined_id is null or (p_command->>'boothCode') is distinct from v_target_code) then
      raise exception 'Only a mapped joined booth can have a display label longer than 80 characters.' using errcode = '22023';
    end if;
    v_change := jsonb_build_object('entity', 'booth_task', 'entityId', v_task.id, 'taskId', v_task.id,
      'action', case when v_type = 'remove' then 'archive' else 'upsert' end,
      'eventDay', v_before.event_day, 'fromEventDay', v_before.event_day, 'toEventDay', v_target_day,
      'fromBoothCode', v_before.booth_code, 'toBoothCode', v_target_code, 'taskVersion', (v_task.version + 1)::text);
    if v_product is not null then
      v_item_name := private.edit_field_task_product(v_task, v_before.event_day, v_product);
      v_change := v_change || jsonb_build_object('taskLabel', v_item_name,
        'changedFields', (select jsonb_agg(key order by key) from jsonb_object_keys(v_product) key));
    end if;
    if v_images is not null then
      select * into strict v_request from public.source_requests r
        where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
      v_product_images := p_command ? 'productImages' or v_request.customer_demand_id is not null;
      if v_product_images then
        select coalesce(jsonb_agg(coalesce(nullif(i->>'path', ''), nullif(i->>'url', ''))), '[]'::jsonb) into v_current_images
          from jsonb_array_elements(private.task_product_images(v_task, v_request)) i;
        begin
          perform private.validate_task_product_images(v_images, v_task, v_request, v_actor);
        exception when foreign_key_violation then
          raise exception 'The product image is unavailable.' using errcode = '42501';
        end;
      else
        if v_before.event_day is distinct from private.event_booth_day(p_team_id, p_event_id, v_task.event_booth_id)
          or not private.can_operate_event_day(p_team_id, p_event_id, v_actor,
            private.event_booth_day(p_team_id, p_event_id, v_task.event_booth_id))
          or exists(select 1 from jsonb_array_elements_text(v_task.field_product_images) i(value) where v_images ? i.value) then
          raise exception 'Edit the catalog at the original activity booth.' using errcode = '42501';
        end if;
        v_original_images := v_request.request_images;
        for v_image in select value from jsonb_array_elements_text(v_images) loop
          if coalesce(v_task.field_request_images ? v_image, false) then
            continue;
          elsif v_image like 'https://%' then
            perform private.demand_link(to_jsonb(v_image));
          else
            v_path := private.field_demand_image_path(v_image);
            if v_path is null or (v_path[1], v_path[2], v_path[3]) is distinct from (p_team_id::text, p_event_id::text, v_task.id::text)
              or v_path[4] <> v_actor::text
              or not exists(select 1 from private.media_storage_objects o
                where o.bucket_id = 'stallrun-demand-images' and o.name = v_image
                  and o.owner_id = v_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker, false)) then
              raise exception 'The demand image is unavailable.' using errcode = '42501';
            end if;
          end if;
        end loop;
        v_current_images := coalesce(v_task.field_request_images, v_original_images);
      end if;
      v_change := v_change || jsonb_build_object('beforeImageCount', jsonb_array_length(v_current_images),
        'afterImageCount', jsonb_array_length(v_images));
    end if;
    v_storage_code := v_target_code;
    if v_target_joined_id is not null and length(v_target_code) > 80 then
      select a.normalized_booth_code into strict v_storage_code
        from private.task_joined_booths j join public.event_booths a
          on (a.team_id, a.event_id, a.id) = (j.team_id, j.event_id, j.booth_a_id)
        where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_target_joined_id);
    end if;
    update public.booth_tasks t set
      field_location_day = case when p_command ?| array['targetDay', 'boothCode', 'targetBoothId'] then v_target_day else t.field_location_day end,
      field_location_code = case when p_command ?| array['targetDay', 'boothCode', 'targetBoothId'] then v_storage_code else t.field_location_code end,
      field_location_hall_id = case when p_command ?| array['targetDay', 'boothCode', 'targetBoothId'] then v_target_hall else t.field_location_hall_id end,
      field_joined_booth_id = v_target_joined_id,
      field_request_images = case when not v_product_images then coalesce(v_images, t.field_request_images) else t.field_request_images end,
      field_product_images = case when v_product_images then coalesce(v_images, t.field_product_images) else t.field_product_images end,
      archived_at = case when v_type = 'remove' then clock_timestamp() else null end,
      version = version + 1, updated_at = clock_timestamp()
    where t.id = v_task.id;
    select * into strict v_after from private.field_task_locations l where (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, v_task.id);
    if v_type = 'edit' and p_command ?| array['boothCode', 'targetBoothId', 'boothName', 'boothInfoUrl']
      and not exists(select 1 from public.event_booths b
        join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
        join public.halls h on (h.team_id, h.id) = (m.team_id, m.hall_id) and h.archived_at is null
        join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id) and v.archived_at is null
        where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_after.mapped_booth_id)
          and private.task_entry_current_booth(b, m)) then
      raise exception 'Choose a booth on the current activity map.' using errcode = '22023';
    end if;
    v_change := v_change || jsonb_build_object('toBoothCode', v_after.booth_code);
    if p_command ? 'boothName' then
      v_changed_booth_name := private.edit_field_task_booth_name(v_after, v_booth_name, v_expected_booth_name);
      if v_changed_booth_name then
        v_change := v_change || jsonb_build_object('changedFields',
          coalesce(v_change->'changedFields', '[]'::jsonb) || jsonb_build_array('boothName'));
      end if;
    end if;
    if p_command ? 'boothInfoUrl' then
      if v_after.joined_booth_id is null then
        select private.effective_booth_info_url(b.info_url, b.info_url_cleared, d.booth_url)
          into v_previous_info_url
          from public.event_booths b
          left join private.demand_booth_details d
            on (d.team_id, d.event_id, d.event_booth_id) = (b.team_id, b.event_id, b.id)
          where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_after.mapped_booth_id);
        update public.event_booths b
          set info_url = v_info_url, info_url_cleared = v_info_url_cleared
          where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_after.mapped_booth_id)
            and (b.info_url, b.info_url_cleared) is distinct from (v_info_url, v_info_url_cleared);
      else
        select private.effective_booth_info_url(j.info_url, j.info_url_cleared, jd.booth_url)
          into v_previous_info_url
          from private.task_joined_booths j
          left join private.demand_joined_booth_details jd
            on (jd.team_id, jd.event_id, jd.joined_booth_id) = (j.team_id, j.event_id, j.id)
          where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_after.joined_booth_id);
        update private.task_joined_booths j
          set info_url = v_info_url, info_url_cleared = v_info_url_cleared
          where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_after.joined_booth_id)
            and (j.info_url, j.info_url_cleared) is distinct from (v_info_url, v_info_url_cleared);
      end if;
      if v_info_url collate "C" is distinct from v_previous_info_url then
        v_change := v_change || jsonb_build_object('changedFields',
          coalesce(v_change->'changedFields', '[]'::jsonb) || jsonb_build_array('boothInfoUrl'));
      end if;
    end if;
    if v_type = 'edit' and (v_before.event_day, v_before.hall_id, v_before.booth_group_id) is distinct from
      (v_after.event_day, v_after.hall_id, v_after.booth_group_id) then
      v_change := v_change || jsonb_build_object('locationChanged', true);
    end if;
    v_reminder_change := null;
    if v_type = 'remove' then
      update public.field_deferrals d set removed_at = clock_timestamp(), updated_at = clock_timestamp(), revision = revision + 1
      where (d.team_id, d.event_id, d.task_id) = (p_team_id, p_event_id, v_task.id) and d.removed_at is null;
      if found then v_reminder_change := 'removed'; end if;
    elsif v_target_day is distinct from v_before.event_day then
      select ((d.due_at at time zone 'Asia/Tokyo') +
        (v_target_day - coalesce(v_before.event_day, (d.due_at at time zone 'Asia/Tokyo')::date)) * interval '1 day') at time zone 'Asia/Tokyo'
      into v_reminder_due from public.field_deferrals d
      where (d.team_id, d.event_id, d.task_id) = (p_team_id, p_event_id, v_task.id) and d.removed_at is null;
      if found then
        v_reminder_fits := private.field_deferral_time_allowed(v_event, v_target_day, v_reminder_due);
        update public.field_deferrals d set due_at = case when v_reminder_fits then v_reminder_due else d.due_at end,
          removed_at = case when not v_reminder_fits then clock_timestamp() end,
          updated_at = clock_timestamp(), revision = revision + 1
        where (d.team_id, d.event_id, d.task_id) = (p_team_id, p_event_id, v_task.id);
        v_reminder_change := case when v_reminder_fits then 'moved' else 'removed_outside_hours' end;
      end if;
    end if;
    if v_reminder_change is not null then v_change := v_change || jsonb_build_object('reminder', v_reminder_change); end if;
    v_changes := v_changes || jsonb_build_array(v_change);
  end loop;

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command_type, v_changes) returning revision into v_revision;
  v_response := jsonb_build_object('revision', v_revision::text, 'updatedCount', v_count);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command_type, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$$;

create or replace function public.media_register_pending_upload(
  p_bucket text, p_path text, p_storage_bucket text, p_object_key text, p_region text,
  p_owner_id uuid, p_team_id uuid, p_event_id uuid, p_mime_type text, p_byte_size bigint, p_sha256 text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  existing private.media_objects;
  cutoff timestamptz := clock_timestamp() - interval '10 minutes';
begin
  if p_owner_id is null then
    if not (p_bucket = 'stallrun-demand-images' and exists(select from private.customer_portal_demand_uploads
        where (team_id, event_id, storage_path, byte_size, mime_type) = (p_team_id, p_event_id, p_path, p_byte_size, p_mime_type)
          and deleted_at is null and uploaded_at is null))
      and not (p_bucket = 'stallrun-field-chat' and exists(select from private.customer_portal_chat_uploads
        where (team_id, event_id, storage_path, byte_size, mime_type, sha256) = (p_team_id, p_event_id, p_path, p_byte_size, p_mime_type, p_sha256)
          and deleted_at is null and uploaded_at is null)) then raise insufficient_privilege; end if;
  else
    perform pg_advisory_xact_lock(hashtextextended(p_owner_id::text, 1));
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_bucket || '/' || p_path, 2));
  select * into existing from private.media_objects where logical_bucket = p_bucket and logical_path = p_path for update;
  if existing.status = 'ready' then
    if p_bucket = 'stallrun-map-drafts' then
      if existing.mime_type not in ('image/png', 'image/jpeg', 'image/webp') or existing.byte_size not between 1 and 20971520 then
        raise exception 'serialization_failure' using errcode = 'PT409'; end if;
    elsif existing.owner_id is distinct from p_owner_id then raise insufficient_privilege; end if;
    return jsonb_build_object('status', 'already_exists');
  end if;
  if existing.status = 'pending' then
    if existing.owner_id is not distinct from p_owner_id
      and (existing.byte_size, existing.mime_type, existing.sha256, existing.storage_bucket, existing.object_key)
        is not distinct from (p_byte_size, p_mime_type, p_sha256, p_storage_bucket, p_object_key) then
      if existing.created_at <= cutoff and p_owner_id is not null
        and (select count(*) from private.media_objects where owner_id = p_owner_id and status = 'pending' and created_at > cutoff) >= 60 then
        raise exception 'Too many pending uploads' using errcode = '54000'; end if;
      update private.media_objects set created_at = clock_timestamp() where id = existing.id;
      return jsonb_build_object('id', existing.id, 'status', 'pending');
    end if;
    if existing.owner_id is not distinct from p_owner_id and existing.owner_id is not null and existing.storage_deleted_at is null then
      return jsonb_build_object('status', 'cleanup_required', 'id', existing.id, 'owner_id', existing.owner_id,
        'storage_bucket', existing.storage_bucket, 'object_key', existing.object_key);
    end if;
    if existing.created_at > cutoff then
      if p_bucket = 'stallrun-map-drafts' and existing.owner_id is distinct from p_owner_id then
        raise exception 'serialization_failure' using errcode = 'PT409'; end if;
      if existing.owner_id is distinct from p_owner_id then raise insufficient_privilege; end if;
      raise exception 'serialization_failure' using errcode = 'PT409';
    end if;
    if existing.owner_id is not null and existing.storage_deleted_at is null then
      return jsonb_build_object('status', 'cleanup_required', 'id', existing.id, 'owner_id', existing.owner_id,
        'storage_bucket', existing.storage_bucket, 'object_key', existing.object_key);
    end if;
  end if;
  if existing.status = 'aborted' and existing.storage_deleted_at is null and existing.owner_id is not null
    and existing.owner_id is not distinct from p_owner_id then
    return jsonb_build_object('status', 'cleanup_required', 'id', existing.id, 'owner_id', existing.owner_id,
      'storage_bucket', existing.storage_bucket, 'object_key', existing.object_key);
  end if;
  if existing.status in ('aborted', 'discarded') and existing.discarded_at > cutoff
    and (existing.storage_deleted_at is null or existing.status = 'discarded') then
    raise exception 'serialization_failure' using errcode = 'PT409'; end if;
  if existing.status = 'aborted' and existing.storage_deleted_at is null and existing.owner_id is not null then
    return jsonb_build_object('status', 'cleanup_required', 'id', existing.id, 'owner_id', existing.owner_id,
      'storage_bucket', existing.storage_bucket, 'object_key', existing.object_key);
  end if;
  if existing.owner_id is distinct from p_owner_id and existing.created_at > cutoff then raise insufficient_privilege; end if;
  if (select count(*) from private.media_objects where owner_id = p_owner_id and status = 'pending' and created_at > cutoff) >= 60 then
    raise exception 'Too many pending uploads' using errcode = '54000'; end if;
  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, region, owner_id, team_id, event_id,
    mime_type, byte_size, sha256, status)
  values (p_bucket, p_path, 's3', p_storage_bucket, p_object_key, p_region, p_owner_id, p_team_id, p_event_id, p_mime_type, p_byte_size, p_sha256, 'pending')
  on conflict (logical_bucket, logical_path) do update set id = excluded.id, storage_bucket = excluded.storage_bucket, object_key = excluded.object_key,
    region = excluded.region, owner_id = excluded.owner_id, team_id = excluded.team_id, event_id = excluded.event_id, mime_type = excluded.mime_type,
    byte_size = excluded.byte_size, sha256 = excluded.sha256, status = 'pending', etag = null, provider = 's3', verified_at = null,
    created_at = clock_timestamp(), discarded_at = null, storage_deleted_at = null returning * into existing;
  return jsonb_build_object('id', existing.id, 'status', 'pending');
end;
$$;

create or replace function public.media_authorize_reads(p_bucket text, p_paths text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_result jsonb;
  v_needs_owner boolean := p_bucket in ('stallrun-account-avatars', 'stallrun-event-maps');
begin
  perform private.media_check_paths(p_paths);
  if cardinality(p_paths) = 0 then
    return jsonb_build_object('objects', '[]'::jsonb, 'fallbackPaths', '[]'::jsonb);
  end if;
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
  return coalesce(v_result, jsonb_build_object('objects', '[]'::jsonb, 'fallbackPaths', '[]'::jsonb));
end;
$$;

create or replace function private.detach_activity_map_location(
  p_team_id uuid, p_event_id uuid, p_kind text, p_location_id uuid, p_operation_id uuid,
  p_confirm_cascade boolean default false, p_expected_task_count integer default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $detach$
declare
  actor uuid;
  payload jsonb := jsonb_build_object('eventId', p_event_id, 'kind', p_kind, 'locationId', p_location_id);
  result jsonb;
  venue uuid;
  halls uuid[];
  maps uuid[];
  booths uuid[];
  groups_ uuid[];
  tasks uuid[];
  requests uuid[];
  demands uuid[];
  receipts uuid[];
  rooms uuid[];
  messages uuid[];
  active_count integer;
  rev bigint;
  cmd constant text := 'detach_activity_map_location';
begin
  if p_event_id is null or p_location_id is null or p_kind is null or p_kind not in ('venue', 'hall')
     or p_confirm_cascade is null or p_expected_task_count < 0 then
    raise exception 'Invalid activity location removal.' using errcode = '22023';
  end if;
  actor := private.lock_map_asset_scope(p_team_id, p_event_id, 'write');
  if p_confirm_cascade or p_expected_task_count is not null then
    payload := payload || jsonb_build_object('confirmCascade', p_confirm_cascade, 'expectedTaskCount', p_expected_task_count);
  end if;
  result := private.map_asset_replay(p_team_id, p_operation_id, actor, cmd, payload);
  if result is not null then return result; end if;

  if p_kind = 'hall' then
    select h.venue_id into venue from public.halls h where (h.team_id, h.id) = (p_team_id, p_location_id);
    halls := array[p_location_id];
  else
    select v.id into venue from public.venues v where (v.team_id, v.id) = (p_team_id, p_location_id);
    halls := array(select h.id from public.halls h where (h.team_id, h.venue_id) = (p_team_id, venue));
  end if;
  if venue is null then raise exception 'The activity location is unavailable.' using errcode = '23503'; end if;
  maps := array(select id from public.event_maps where team_id = p_team_id and event_id = p_event_id and hall_id = any(halls));
  booths := array(select id from public.event_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps));
  groups_ := booths || array(select id from private.task_joined_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps));
  tasks := array(select id from public.booth_tasks where team_id = p_team_id and event_id = p_event_id
                 and (field_location_hall_id = any(halls) or event_booth_id = any(booths) or field_joined_booth_id = any(groups_)));
  requests := array(select id from public.source_requests where team_id = p_team_id and event_id = p_event_id
                    and (event_booth_id = any(booths) or id in (select source_request_id from public.booth_tasks where id = any(tasks))));
  demands := array(select distinct customer_demand_id from public.source_requests
                   where id = any(requests) and customer_demand_id is not null);
  receipts := array(select id from private.field_booth_purchase_receipts where team_id = p_team_id and event_id = p_event_id
                    and (hall_id = any(halls) or booth_group_id = any(groups_) or id in
                      (select m.receipt_id from private.field_booth_purchase_members m where m.task_id = any(tasks))));
  select count(*) into active_count from public.booth_tasks where id = any(tasks) and archived_at is null;
  result := jsonb_build_object('teamId', p_team_id, 'eventId', p_event_id, 'kind', p_kind, 'locationId', p_location_id,
                               'removed', false, 'activeTaskCount', active_count);
  if exists(select from public.settlement_lines l join public.settlement_versions v
              on (v.team_id, v.event_id, v.id) = (l.team_id, l.event_id, l.settlement_version_id)
            where (l.team_id, l.event_id) = (p_team_id, p_event_id) and l.source_request_id = any(requests) and v.status = 'finalized')
     or exists(select from public.booth_tasks t where t.id = any(tasks)
               and private.field_settlement_day_frozen(p_team_id, p_event_id, coalesce(t.field_location_day, private.event_booth_day(p_team_id, p_event_id, t.event_booth_id))))
     or exists(select from private.field_booth_purchase_receipts r where r.id = any(receipts)
               and private.field_settlement_day_frozen(p_team_id, p_event_id, r.event_day))
     or exists(select from private.field_settlement_versions v cross join lateral jsonb_array_elements(v.lines) l
               where (v.team_id, v.event_id) = (p_team_id, p_event_id) and l->>'taskId' = any(tasks::text[]))
     or exists(select from private.field_settlement_proposals p where (p.team_id, p.event_id) = (p_team_id, p_event_id)
               and (p.task_id = any(tasks) or p.demand_task_id = any(tasks) or p.expense_receipt_id = any(receipts)
                 or p.unallocated_item_id in (select id from private.field_booth_unallocated_items where receipt_id = any(receipts)))) then
    return result || jsonb_build_object('reason', 'settled_tasks');
  end if;
  if exists(select from private.field_task_locations l where (l.team_id, l.event_id) = (p_team_id, p_event_id)
            and l.task_id = any(tasks) and l.archived_at is null and not (l.hall_id = any(halls)))
     or exists(select from private.field_booth_purchase_members m where m.receipt_id = any(receipts) and not (m.task_id = any(tasks)))
     or exists(select from private.field_booth_purchase_receipts r where r.id = any(receipts)
               and not coalesce(r.hall_id = any(halls) or r.booth_group_id = any(groups_), false)
               and (r.has_booth_expense or exists(select from private.field_booth_unallocated_items u where u.receipt_id = r.id)))
     or exists(select from private.customer_demands d join public.source_requests s
               on (s.team_id, s.event_id, s.customer_demand_id) = (d.team_id, d.event_id, d.id)
               where (d.team_id, d.event_id) = (p_team_id, p_event_id) and d.event_booth_id = any(booths) and not (s.id = any(requests))) then
    return result || jsonb_build_object('reason', 'relocated_tasks');
  end if;

  -- Do not leave an activity with zero associated venues or zero associated halls.
  if p_kind = 'venue' then
    if (
      exists(select 1 from private.activity_map_venues a
        join public.venues v on (v.team_id, v.id) = (a.team_id, a.venue_id)
        where (a.team_id, a.event_id, a.venue_id) = (p_team_id, p_event_id, venue) and v.archived_at is null)
      or exists(select 1 from private.event_map_halls c
        where (c.team_id, c.event_id) = (p_team_id, p_event_id) and c.hall_id = any(halls))
      or cardinality(maps) > 0
      or exists(select 1 from private.map_drafts d
        where (d.team_id, d.event_id) = (p_team_id, p_event_id) and d.hall_id = any(halls) and d.archived_at is null)
    ) and not exists(
      select 1 from (
        select a.venue_id from private.activity_map_venues a
          join public.venues v on (v.team_id, v.id) = (a.team_id, a.venue_id)
          where (a.team_id, a.event_id) = (p_team_id, p_event_id) and v.archived_at is null
        union
        select h.venue_id from public.halls h
          where h.team_id = p_team_id
            and (
              exists(select 1 from private.event_map_halls c where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, h.id))
              or exists(select 1 from public.event_maps m where (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id))
              or exists(select 1 from private.map_drafts d where (d.team_id, d.event_id, d.hall_id) = (p_team_id, p_event_id, h.id) and d.archived_at is null)
            )
      ) av
      where av.venue_id <> venue
    ) then
      return result || jsonb_build_object('reason', 'last_venue');
    end if;
  else
    if (
      exists(select 1 from private.event_map_halls c where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, p_location_id))
      or cardinality(maps) > 0
      or exists(select 1 from private.map_drafts d where (d.team_id, d.event_id, d.hall_id) = (p_team_id, p_event_id, p_location_id) and d.archived_at is null)
    ) and not exists(
      select 1 from (
        select c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
        union
        select m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (p_team_id, p_event_id)
        union
        select d.hall_id from private.map_drafts d where (d.team_id, d.event_id) = (p_team_id, p_event_id) and d.archived_at is null and d.hall_id is not null
      ) ah
      where ah.hall_id <> p_location_id
    ) then
      return result || jsonb_build_object('reason', 'last_hall');
    end if;
  end if;

  if active_count > 0 and (not p_confirm_cascade or (p_expected_task_count is not null and p_expected_task_count <> active_count)) then
    return result || jsonb_build_object('reason', 'active_tasks');
  end if;

  if p_kind = 'venue' or (
    (cardinality(maps) > 0 or exists(select from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id) and c.hall_id = any(halls))
     or exists(select from private.map_drafts d where (d.team_id, d.event_id) = (p_team_id, p_event_id) and d.hall_id = any(halls) and d.archived_at is null))
    and not exists(select from public.halls h where (h.team_id, h.venue_id) = (p_team_id, venue) and h.id <> p_location_id and
        (exists(select from private.event_map_halls c where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, h.id))
         or exists(select from public.event_maps m where (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id))
         or exists(select from private.map_drafts d where (d.team_id, d.event_id, d.hall_id) = (p_team_id, p_event_id, h.id) and d.archived_at is null)))) then
    rooms := array(select id from private.field_chat_rooms where team_id = p_team_id and event_id = p_event_id and venue_id = venue and kind = 'venue');
  end if;
  messages := array(select id from public.field_chat_messages where (team_id, event_id) = (p_team_id, p_event_id)
                    and (room_id = any(rooms) or task_id = any(tasks)));
  insert into private.event_purge_locks(team_id, event_id) values (p_team_id, p_event_id);

  delete from private.field_booth_expense_reviews where receipt_id = any(receipts);
  delete from private.field_booth_purchase_members where receipt_id = any(receipts) or task_id = any(tasks);
  delete from private.field_booth_purchase_receipts where team_id = p_team_id and event_id = p_event_id and id = any(receipts);
  delete from private.field_reconciliation_entries where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from public.settlement_lines where team_id = p_team_id and event_id = p_event_id and source_request_id = any(requests);
  delete from public.purchase_records where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);

  delete from private.field_push_deliveries where team_id = p_team_id and event_id = p_event_id and
    (subject_id = any(messages) or subject_id = any(tasks) or subject_id in
      (select id from public.field_task_notifications where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks))
     or subject_id in (select id from public.field_booth_deferrals where team_id = p_team_id and event_id = p_event_id
                       and (map_id = any(maps) or hall_id = any(halls) or booth_id = any(groups_))));
  delete from public.field_task_notifications where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from private.field_task_comment_history where team_id = p_team_id and event_id = p_event_id and comment_id in
    (select id from public.field_task_comments where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks));
  delete from public.field_task_comments where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from private.field_task_assignments where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from private.field_deferral_outcomes where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from public.field_deferrals where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from public.field_booth_deferrals where team_id = p_team_id and event_id = p_event_id
    and (map_id = any(maps) or hall_id = any(halls) or booth_id = any(groups_));
  delete from public.field_location_marks where team_id = p_team_id and event_id = p_event_id and (map_id = any(maps) or hall_id = any(halls) or message_id = any(messages));
  delete from private.field_chat_hall_mentions where team_id = p_team_id and event_id = p_event_id and (message_id = any(messages) or hall_id = any(halls));
  delete from private.field_chat_mentions where team_id = p_team_id and event_id = p_event_id and message_id = any(messages);
  delete from public.field_chat_messages where team_id = p_team_id and event_id = p_event_id and id = any(messages);
  delete from private.field_chat_rooms where team_id = p_team_id and event_id = p_event_id and id = any(rooms);
  delete from private.field_presence where team_id = p_team_id and event_id = p_event_id
    and (hall_id = any(halls) or (p_kind = 'venue' and venue_id = venue));
  delete from private.field_booth_product_edits where team_id = p_team_id and event_id = p_event_id and booth_id = any(groups_);
  delete from private.field_route_migration_items where team_id = p_team_id and event_id = p_event_id and route_id in
    (select id from public.field_routes where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps));

  update private.customer_portal_demand_uploads set deleted_at = coalesce(deleted_at, now())
    where team_id = p_team_id and event_id = p_event_id and (target_task_id = any(tasks) or target_booth_id = any(booths) or target_joined_booth_id = any(groups_));
  delete from private.task_booth_request_edits where team_id = p_team_id and event_id = p_event_id and source_request_id = any(requests);
  delete from public.booth_tasks where team_id = p_team_id and event_id = p_event_id and id = any(tasks);
  delete from public.source_requests where team_id = p_team_id and event_id = p_event_id and id = any(requests);
  delete from private.customer_demands d where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and (d.event_booth_id = any(booths) or d.id = any(demands))
    and not exists(select from public.source_requests s where (s.team_id, s.event_id, s.customer_demand_id) = (d.team_id, d.event_id, d.id));
  delete from private.activity_booth_catalog_exclusions where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.activity_booth_circles where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.booth_task_notes where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_joined_booth_customer_notes where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_joined_booth_details where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_joined_order_note_images where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_booth_customer_notes where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_booth_details where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_order_note_images where team_id = p_team_id and event_id = p_event_id and booth_id = any(booths);
  delete from private.task_joined_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps);
  delete from public.event_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps);
  delete from private.event_map_replacements where team_id = p_team_id and event_id = p_event_id and map_id = any(maps);
  delete from public.event_maps where team_id = p_team_id and event_id = p_event_id and id = any(maps);

  if p_kind = 'hall' then
    insert into private.activity_map_venues(team_id, event_id, venue_id, attached_by)
      select p_team_id, p_event_id, venue, actor from public.venues v where (v.team_id, v.id) = (p_team_id, venue)
        and v.archived_at is null and exists(select from private.event_map_halls c
          where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, p_location_id)) on conflict do nothing;
  end if;
  update private.map_drafts d set archived_at = now() where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and d.archived_at is null and (d.hall_id = any(halls) or d.id in
      (select c.draft_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id) and c.hall_id = any(halls)));
  delete from private.event_map_halls where team_id = p_team_id and event_id = p_event_id and hall_id = any(halls);
  update private.activity_map_templates p set removed_at = now() from private.map_draft_versions v
    where (p.team_id, p.event_id) = (p_team_id, p_event_id) and p.removed_at is null
      and (v.team_id, v.draft_id, v.revision) = (p.team_id, p.template_id, p.template_revision) and v.hall_id = any(halls)
      and not exists(select from private.event_map_halls c where (c.team_id, c.event_id, c.applied_template_id, c.applied_template_revision)
        = (p.team_id, p.event_id, p.template_id, p.template_revision));
  delete from public.template_versions v using public.map_templates t
    where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.hall_id = any(halls)
      and (v.team_id, v.template_id) = (t.team_id, t.id)
      and not exists(select from public.event_maps m where m.template_version_id = v.id)
      and not exists(select from private.event_map_replacements r where r.previous_version_id = v.id or r.replacement_version_id = v.id);
  delete from public.map_templates t where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.hall_id = any(halls)
      and not exists(select from public.template_versions v where v.template_id = t.id);
  if p_kind = 'venue' then
    delete from private.activity_map_venues where team_id = p_team_id and event_id = p_event_id and venue_id = venue;
  end if;
  delete from private.event_purge_locks where team_id = p_team_id and event_id = p_event_id and transaction_id = txid_current();

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, cmd,
      jsonb_build_array(jsonb_build_object('entity', 'activity_map_location', 'entityId', p_location_id, 'kind', p_kind, 'action', 'remove')))
    returning revision into rev;
  result := result || jsonb_build_object('removed', true, 'revision', rev::text);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, actor, cmd, encode(sha256(convert_to(payload::text, 'UTF8')), 'hex'), 'accepted', rev, result);
  insert into private.map_asset_command_receipts(team_id, operation_id, actor_id, command_type, event_id, payload, result)
    values (p_team_id, p_operation_id, actor, cmd, p_event_id, payload, result);
  return result;
end;
$detach$;

revoke all on function
  private.activity_booth_catalog_images(uuid, uuid, uuid, uuid, jsonb),
  private.task_booth_edit_images(jsonb, jsonb, uuid, uuid, uuid, uuid, uuid),
  private.edit_activity_booth_catalog(uuid, uuid, uuid, uuid, uuid, jsonb, jsonb),
  private.validate_task_product_images(jsonb, public.booth_tasks, public.source_requests, uuid),
  private.can_read_order_note_image(text),
  private.task_booth_edit(uuid, uuid, uuid, jsonb),
  private.task_booth_edit_with_order_images(uuid, uuid, uuid, jsonb),
  private.field_task_location_command(uuid, uuid, uuid, jsonb),
  private.detach_activity_map_location(uuid, uuid, text, uuid, uuid, boolean, integer),
  public.media_register_pending_upload(text, text, text, text, text, uuid, uuid, uuid, text, bigint, text),
  public.media_authorize_reads(text, text[])
  from public, anon, authenticated, service_role;

grant execute on function
  private.can_read_order_note_image(text),
  private.task_booth_edit(uuid, uuid, uuid, jsonb),
  private.task_booth_edit_with_order_images(uuid, uuid, uuid, jsonb),
  private.field_task_location_command(uuid, uuid, uuid, jsonb),
  private.detach_activity_map_location(uuid, uuid, text, uuid, uuid, boolean, integer),
  public.media_authorize_reads(text, text[])
  to authenticated;

grant execute on function
  public.media_register_pending_upload(text, text, text, text, text, uuid, uuid, uuid, text, bigint, text)
  to service_role;

notify pgrst, 'reload schema';
commit;
