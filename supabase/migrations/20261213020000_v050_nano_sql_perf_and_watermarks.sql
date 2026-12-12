begin;
set local lock_timeout = '5s';

create index if not exists event_booths_current_unit_order_idx
  on public.event_booths (team_id, event_id, event_map_id, unit_order, id) where is_current_unit;
create index if not exists event_booths_historical_map_idx
  on public.event_booths (team_id, event_id, event_map_id) where not is_current_unit;

-- Publish/replace already supply one-based ordinals. Older insert paths can omit
-- the ordinal; recover it at write time so field readers never search by code.
create or replace function private.sync_event_booth_unit_fields() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_base text;
  v_parts text[];
begin
  if new.unit_prefix is null or new.unit_number is null then
    v_base := case
      when new.unit_suffix <> '' and right(new.normalized_booth_code, length(new.unit_suffix)) = new.unit_suffix
        then left(new.normalized_booth_code, -length(new.unit_suffix))
      else new.normalized_booth_code
    end;
    v_parts := regexp_match(v_base collate "C", '^(.+?)-?([0-9]+)$');
    if v_parts is not null then
      if new.unit_prefix is null then new.unit_prefix := v_parts[1]; end if;
      if new.unit_number is null then new.unit_number := v_parts[2]::bigint; end if;
    end if;
  end if;
  if coalesce(new.unit_order, 0) = 0 and new.is_current_unit then
    select u.ord::integer into new.unit_order
    from public.event_maps m
    cross join lateral jsonb_array_elements(m.template_snapshot->'units') with ordinality u(unit, ord)
    where (m.team_id, m.event_id, m.id) = (new.team_id, new.event_id, new.event_map_id)
      and u.unit->>'code' = new.normalized_booth_code;
  end if;
  return new;
end;
$$;

-- Repair only current units inserted with the old zero sentinel. The map file
-- and historical booth identities are immutable throughout the upgrade.
do $repair$
begin
  if exists (select from public.event_booths where is_current_unit and coalesce(unit_order, 0) = 0) then
    alter table public.event_booths disable trigger event_booth_immutable;
    with affected as materialized (
      select distinct team_id, event_id, event_map_id from public.event_booths
      where is_current_unit and coalesce(unit_order, 0) = 0
    ), units as materialized (
      select a.*, u.unit->>'code' as code, u.ord::integer as ordinal
      from affected a join public.event_maps m on (m.team_id, m.event_id, m.id) = (a.team_id, a.event_id, a.event_map_id)
      cross join lateral jsonb_array_elements(m.template_snapshot->'units') with ordinality u(unit, ord)
    )
    update public.event_booths b set unit_order = u.ordinal from units u
    where (b.team_id, b.event_id, b.event_map_id, b.normalized_booth_code) = (u.team_id, u.event_id, u.event_map_id, u.code)
      and b.is_current_unit and coalesce(b.unit_order, 0) = 0;
    alter table public.event_booths enable trigger event_booth_immutable;
  end if;
end;
$repair$;

create or replace function public.get_event_field_map(p_team_id uuid, p_event_id uuid, p_map_id uuid)
-- Map sizes are highly skewed. Plan this parameterized range once across maps
-- so a dominant map on the first call uses the same ordered path as later calls.
returns jsonb language plpgsql stable security definer set search_path = ''
set plan_cache_mode = force_generic_plan as $$
declare
  v_row record;
  v_units jsonb;
  v_expected_count integer;
  v_published_units jsonb;
  v_matched_count integer;
begin
  perform private.member_actor();
  select
    m.id, m.hall_id, m.name, m.event_day, m.created_at, m.template_version_id,
    m.template_snapshot,
    tv.template_id,
    e.name as event_name,
    h.name as hall_name,
    v.name as venue_name
  into v_row
  from public.event_maps m
  join public.events e on (e.team_id, e.id) = (m.team_id, m.event_id)
  join public.halls h on (h.team_id, h.id) = (m.team_id, m.hall_id)
  left join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
  join public.template_versions tv on (tv.team_id, tv.id) = (m.team_id, m.template_version_id)
  where (m.team_id, m.event_id, m.id) = (p_team_id, p_event_id, p_map_id);

  if not found or not coalesce(
    private.can_read_event(p_team_id, p_event_id)
    or private.my_event_day_operation(p_team_id, p_event_id, v_row.event_day),
    false
  ) then
    raise exception 'Map is unavailable.' using errcode = '42501';
  end if;

  -- Detoast the published array once. Positional JSONB access also preserves
  -- optional fields from old template formats without expanding the snapshot.
  v_published_units := v_row.template_snapshot->'units';
  v_expected_count := case when jsonb_typeof(v_published_units) = 'array'
    then jsonb_array_length(v_published_units) else 0 end;
  select count(*)::integer, coalesce(jsonb_agg(
    (v_published_units -> (b.unit_order - 1)) || jsonb_build_object('id', b.id, 'hitArea', b.geometry)
    order by b.unit_order, b.id), '[]'::jsonb)
    into v_matched_count, v_units
  from public.event_booths b
  where (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, p_map_id)
    and b.is_current_unit and b.unit_order between 1 and v_expected_count;

  return jsonb_build_object(
    'id', v_row.id,
    'hall_id', v_row.hall_id,
    'name', v_row.name,
    'event_day', v_row.event_day,
    'created_at', v_row.created_at,
    'template_id', v_row.template_id,
    'template_version_id', v_row.template_version_id,
    'event_name', v_row.event_name,
    'venue_name', v_row.venue_name,
    'hall_name', v_row.hall_name,
    'schema_version', v_row.template_snapshot->'schemaVersion',
    'rules', v_row.template_snapshot->'rules',
    'background', coalesce(v_row.template_snapshot->'background', '{}'::jsonb),
    'zoom_rule', v_row.template_snapshot->'zoomRule',
    'label_style', v_row.template_snapshot->'labelStyle',
    'cell_label_styles', v_row.template_snapshot->'cellLabelStyles',
    'units', v_units,
    'units_complete', (v_expected_count > 0 and v_matched_count = v_expected_count
      and not exists (select from public.event_booths b where (b.team_id, b.event_id, b.event_map_id)
        = (p_team_id, p_event_id, p_map_id) and not b.is_current_unit))
  );
end;
$$;

-- Share the batch projection between both paging contracts. The page supplies
-- distinct physical keys. Imported images can come from a task on another page.
create function private.demand_page_catalog_images(p_team uuid, p_event uuid, p_keys jsonb)
returns table(mapped_booth_id uuid, joined_booth_id uuid, images jsonb)
language sql stable security invoker set search_path = '' as $$
  with keys as materialized (
    select * from jsonb_to_recordset(p_keys) as k(mapped_booth_id uuid, joined_booth_id uuid)
  ), sources as (
    select k.*, 1 as priority, ''::text as owner,
      private.field_demand_image_projection('[]', coalesce(j.image_paths, n.image_paths, '[]')) as images
    from keys k
    left join private.task_joined_booths j on (j.team_id, j.event_id, j.id) = (p_team, p_event, k.joined_booth_id)
    left join private.booth_task_notes n on k.joined_booth_id is null
      and (n.team_id, n.event_id, n.event_booth_id) = (p_team, p_event, k.mapped_booth_id)
    union all
    select k.*, 2, '', d.images from keys k
    join private.demand_booth_details d on k.joined_booth_id is null
      and (d.team_id, d.event_id, d.event_booth_id) = (p_team, p_event, k.mapped_booth_id)
    union all
    select k.*, 2, '', d.images from keys k
    join private.demand_joined_booth_details d on (d.team_id, d.event_id, d.event_booth_id, d.joined_booth_id)
      = (p_team, p_event, k.mapped_booth_id, k.joined_booth_id)
    union all
    select k.*, 3, t.id::text, private.field_demand_image_projection(r.request_images, t.field_request_images)
    from keys k
    join public.booth_tasks t on (t.team_id, t.event_id, t.event_booth_id) = (p_team, p_event, k.mapped_booth_id)
    join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
      and r.customer_demand_id is null and r.joined_booth_id is not distinct from k.joined_booth_id
    where coalesce(t.field_request_images, r.request_images) <> '[]'::jsonb
  ), exclusions as materialized (
    select e.event_booth_id, e.joined_booth_id, e.image_refs from keys k
    join private.activity_booth_catalog_exclusions e on (e.team_id, e.event_id, e.event_booth_id)
      = (p_team, p_event, k.mapped_booth_id) and e.joined_booth_id is not distinct from k.joined_booth_id
  ), winners as (
    select distinct on (s.mapped_booth_id, s.joined_booth_id, ref)
      s.mapped_booth_id, s.joined_booth_id, s.priority, s.owner, i.position, i.image
    from sources s cross join lateral jsonb_array_elements(s.images) with ordinality i(image, position)
    cross join lateral (select coalesce(nullif(i.image->>'path', ''), nullif(i.image->>'url', '')) as ref) r
    where r.ref is not null and not exists (
      select from exclusions e where e.event_booth_id = s.mapped_booth_id
        and e.joined_booth_id is not distinct from s.joined_booth_id and e.image_refs ? r.ref
    )
    order by s.mapped_booth_id, s.joined_booth_id, ref, s.priority, s.owner, i.position
  )
  select w.mapped_booth_id, w.joined_booth_id, jsonb_agg(w.image order by w.priority, w.owner, w.position)
  from winners w group by w.mapped_booth_id, w.joined_booth_id;
$$;
revoke all on function private.demand_page_catalog_images(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

create or replace function private.list_demand_tasks_before_order_notes(p_team_id uuid, p_event_id uuid, p_after uuid)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_user) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  return query
    with page as materialized (
      select l.*,
        (v_full or coalesce(picked.source_event_day = any(v_allowed_days), false)) as can_read_source
      from (
        select t.id as task_id, orig_m.event_day as source_event_day
        from public.booth_tasks t
        join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
        join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
        where (t.team_id, t.event_id) = (p_team_id, p_event_id)
          and t.archived_at is null
          and (p_after is null or t.id > p_after)
          and (v_full or coalesce(t.field_location_day, orig_m.event_day) = any(v_allowed_days))
        order by t.id limit 100
      ) picked
      join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, picked.task_id)
    ), catalogs as materialized (
      select * from private.demand_page_catalog_images(p_team_id, p_event_id, (
        select jsonb_agg(to_jsonb(k)) from (select distinct mapped_booth_id, joined_booth_id from page) k
      ))
    ), labels as materialized (
      select customer_id, display_name from private.event_customer_identities_map(p_team_id, p_event_id)
    )
    select jsonb_build_object(
      'taskId', t.id, 'taskVersion', t.version::text, 'requestId', r.id, 'eventBoothId', l.booth_group_id,
      'eventMapId', coalesce(l.map_id::text, ''), 'boothIsMapped', l.mapped_booth_id is not null,
      'eventDay', l.event_day, 'venueName', v.name, 'hallName', h.name,
      'boothCode', l.booth_code, 'boothName', circle.booth_name,
      'sourceSystem', coalesce(c.source_system, r.source_system),
      'sourceType', r.source_type, 'externalOrderId', r.external_order_id, 'externalItemId', r.external_item_id,
      'customerRef', coalesce(c.customer_ref, r.id::text),
      'customerName', coalesce(labels.display_name, '未指定客户'),
      'itemName', effective.item_name, 'quantityRequested', effective.quantity_requested,
      'unitLabel', coalesce(r.unit_label, '件'),
      'maxUnitPriceMinor', effective.max_unit_price_minor, 'priority', effective.priority, 'note', effective.note,
      'requestImage', case when r.customer_demand_id is not null then private.task_product_images(t, r)
        when l.can_read_source then private.field_demand_image_projection(r.request_images, t.field_request_images)
        else '[]'::jsonb end,
      'productImages', private.task_product_images(t, r),
      'catalogImages', coalesce(catalog.images, '[]'::jsonb),
      'boothPhoto', null,
      'boothCustomerNote', coalesce(jn.note, n.note),
      'boothImage', case when l.can_read_source then coalesce(jd.images, d.images, '[]'::jsonb) else '[]'::jsonb end,
      'boothURL', effective_url.value,
      'boothInfoUrl', effective_url.value,
      'assignedTo', null, 'executionStatus', t.execution_status, 'resultStatus', t.result_status)
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId', r.customer_demand_id) else '{}'::jsonb end
      || case when effective.has_reference_price then jsonb_build_object('referenceUnitPriceMinor', effective.reference_unit_price_minor) else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds', l.joined_booth_ids, 'joinedBoothCodes', l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote', private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote', private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
    from page l
    join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (l.team_id, l.event_id, l.task_id)
    join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id, effective.event_id, effective.id) = (r.team_id, r.event_id, r.id)
    left join labels on labels.customer_id = effective.customer_id
    left join private.demand_customers c on (c.team_id, c.id) = (r.team_id, effective.customer_id)
    left join catalogs catalog on catalog.mapped_booth_id is not distinct from l.mapped_booth_id
      and catalog.joined_booth_id is not distinct from l.joined_booth_id
    join public.halls h on (h.team_id, h.id) = (l.team_id, l.hall_id)
    join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
    left join private.demand_booth_details d on r.joined_booth_id is null
      and (d.team_id, d.event_id, d.event_booth_id) = (r.team_id, r.event_id, r.event_booth_id)
    left join private.demand_joined_booth_details jd on (jd.team_id, jd.event_id, jd.joined_booth_id) = (r.team_id, r.event_id, r.joined_booth_id)
    left join private.demand_booth_customer_notes n on r.joined_booth_id is null
      and (n.team_id, n.event_id, n.event_booth_id, n.customer_id) = (r.team_id, r.event_id, r.event_booth_id, r.customer_id)
    left join private.demand_joined_booth_customer_notes jn on (jn.team_id, jn.event_id, jn.joined_booth_id, jn.customer_id) = (r.team_id, r.event_id, r.joined_booth_id, r.customer_id)
    left join private.activity_booth_circles circle
      on (circle.team_id, circle.event_id, circle.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    left join private.task_joined_booths joined_note on (joined_note.team_id, joined_note.event_id, joined_note.id) = (l.team_id, l.event_id, l.joined_booth_id)
    left join private.booth_task_notes booth_note on (booth_note.team_id, booth_note.event_id, booth_note.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join public.event_booths mapped_booth on l.joined_booth_id is null
      and (mapped_booth.team_id, mapped_booth.event_id, mapped_booth.id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join private.demand_booth_details mapped_d on l.joined_booth_id is null
      and (mapped_d.team_id, mapped_d.event_id, mapped_d.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join private.demand_joined_booth_details mapped_jd on (mapped_jd.team_id, mapped_jd.event_id, mapped_jd.joined_booth_id) = (l.team_id, l.event_id, l.joined_booth_id)
    cross join lateral (
      select case
        when l.joined_booth_id is not null then
          case when coalesce(joined_note.info_url_cleared, false) then null else coalesce(joined_note.info_url, mapped_jd.booth_url) end
        when l.mapped_booth_id is not null then
          case when coalesce(mapped_booth.info_url_cleared, false) then null else coalesce(mapped_booth.info_url, mapped_d.booth_url) end
        else null
      end as value
    ) effective_url
    order by t.id;
end;
$$;

create or replace function private.list_demand_tasks(p_team_id uuid, p_event_id uuid, p_after uuid)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_user) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  return query
    with page as materialized (
      select l.*,
        (v_full or coalesce(picked.source_event_day = any(v_allowed_days), false)) as can_read_source
      from (
        select t.id as task_id, orig_m.event_day as source_event_day
        from public.booth_tasks t
        join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
        join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
        where (t.team_id, t.event_id) = (p_team_id, p_event_id)
          and t.archived_at is null
          and (p_after is null or t.id > p_after)
          and (v_full or coalesce(t.field_location_day, orig_m.event_day) = any(v_allowed_days))
        order by t.id limit 100
      ) picked
      join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, picked.task_id)
    ), catalogs as materialized (
      select * from private.demand_page_catalog_images(p_team_id, p_event_id, (
        select jsonb_agg(to_jsonb(k)) from (select distinct mapped_booth_id, joined_booth_id from page) k
      ))
    ), labels as materialized (
      select customer_id, display_name from private.event_customer_identities_map(p_team_id, p_event_id)
    )
    select jsonb_build_object(
      'taskId', t.id, 'taskVersion', t.version::text, 'requestId', r.id, 'eventBoothId', l.booth_group_id,
      'eventMapId', coalesce(l.map_id::text, ''), 'boothIsMapped', l.mapped_booth_id is not null,
      'eventDay', l.event_day, 'venueName', v.name, 'hallName', h.name,
      'boothCode', l.booth_code, 'boothName', circle.booth_name,
      'sourceSystem', coalesce(c.source_system, r.source_system),
      'sourceType', r.source_type, 'externalOrderId', r.external_order_id, 'externalItemId', r.external_item_id,
      'customerRef', coalesce(c.customer_ref, r.id::text),
      'customerName', coalesce(eff_labels.display_name, '未指定客户'),
      'itemName', effective.item_name, 'quantityRequested', effective.quantity_requested,
      'unitLabel', coalesce(r.unit_label, '件'),
      'maxUnitPriceMinor', effective.max_unit_price_minor, 'priority', effective.priority, 'note', effective.note,
      'requestImage', case when r.customer_demand_id is not null then private.task_product_images(t, r)
        when l.can_read_source then private.field_demand_image_projection(r.request_images, t.field_request_images)
        else '[]'::jsonb end,
      'productImages', private.task_product_images(t, r),
      'catalogImages', coalesce(catalog.images, '[]'::jsonb),
      'boothPhoto', null,
      'boothCustomerNote', note.text,
      'boothImage', case when l.can_read_source then coalesce(jd.images, d.images, '[]'::jsonb) else '[]'::jsonb end,
      'boothURL', effective_url.value,
      'boothInfoUrl', effective_url.value,
      'assignedTo', null, 'executionStatus', t.execution_status, 'resultStatus', t.result_status,
      'orderNoteImages', private.field_demand_image_projection('[]', t.field_order_note_images))
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId', r.customer_demand_id) else '{}'::jsonb end
      || case when effective.has_reference_price then jsonb_build_object('referenceUnitPriceMinor', effective.reference_unit_price_minor) else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds', l.joined_booth_ids, 'joinedBoothCodes', l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote', private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote', private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
      || jsonb_strip_nulls(jsonb_build_object('orderNoteCustomerId',
        case when edit.source_request_id is null then r.customer_id else edit.customer_id end))
      || case when owner.id is not null and (note.text is not null or coalesce(ji.images, i.images) is not null) then
        jsonb_build_object('importedOrderNote', jsonb_build_object(
          'customerId', owner.id,
          'customerName', coalesce(owner_labels.display_name, identity_name.base_name, owner.display_name),
          'text', coalesce(note.text, ''),
          'images', case when l.can_read_source then coalesce(ji.images, i.images, '[]') else '[]'::jsonb end))
        else '{}'::jsonb end
    from page l
    join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (l.team_id, l.event_id, l.task_id)
    join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id, effective.event_id, effective.id) = (r.team_id, r.event_id, r.id)
    left join private.task_booth_request_edits edit on (edit.team_id, edit.event_id, edit.source_request_id) = (r.team_id, r.event_id, r.id)
    left join labels eff_labels on eff_labels.customer_id = effective.customer_id
    left join private.demand_customers c on (c.team_id, c.id) = (r.team_id, effective.customer_id)
    left join private.demand_customers owner on (owner.team_id, owner.id) = (r.team_id, coalesce(edit.imported_note_customer_id, r.customer_id))
    left join labels owner_labels on owner_labels.customer_id = owner.id
    left join private.event_customer_identities identity_name on (identity_name.team_id, identity_name.event_id, identity_name.customer_id) = (p_team_id, p_event_id, owner.id)
    left join catalogs catalog on catalog.mapped_booth_id is not distinct from l.mapped_booth_id
      and catalog.joined_booth_id is not distinct from l.joined_booth_id
    join public.halls h on (h.team_id, h.id) = (l.team_id, l.hall_id)
    join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
    left join private.demand_booth_details d on r.joined_booth_id is null
      and (d.team_id, d.event_id, d.event_booth_id) = (r.team_id, r.event_id, r.event_booth_id)
    left join private.demand_joined_booth_details jd on (jd.team_id, jd.event_id, jd.joined_booth_id) = (r.team_id, r.event_id, r.joined_booth_id)
    left join private.demand_booth_customer_notes n on r.joined_booth_id is null
      and (n.team_id, n.event_id, n.event_booth_id, n.customer_id) = (r.team_id, r.event_id, r.event_booth_id, coalesce(edit.imported_note_customer_id, r.customer_id))
    left join private.demand_joined_booth_customer_notes jn on (jn.team_id, jn.event_id, jn.joined_booth_id, jn.customer_id)
      = (r.team_id, r.event_id, r.joined_booth_id, coalesce(edit.imported_note_customer_id, r.customer_id))
    cross join lateral (select coalesce(jn.note, n.note) as text) note
    left join private.demand_order_note_images i on r.joined_booth_id is null
      and (i.team_id, i.event_id, i.booth_id, i.customer_id) = (r.team_id, r.event_id, r.event_booth_id, r.customer_id)
    left join private.demand_joined_order_note_images ji on (ji.team_id, ji.event_id, ji.joined_booth_id, ji.customer_id)
      = (r.team_id, r.event_id, r.joined_booth_id, r.customer_id)
    left join private.activity_booth_circles circle
      on (circle.team_id, circle.event_id, circle.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    left join private.task_joined_booths joined_note on (joined_note.team_id, joined_note.event_id, joined_note.id) = (l.team_id, l.event_id, l.joined_booth_id)
    left join private.booth_task_notes booth_note on (booth_note.team_id, booth_note.event_id, booth_note.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join public.event_booths mapped_booth on l.joined_booth_id is null
      and (mapped_booth.team_id, mapped_booth.event_id, mapped_booth.id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join private.demand_booth_details mapped_d on l.joined_booth_id is null
      and (mapped_d.team_id, mapped_d.event_id, mapped_d.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join private.demand_joined_booth_details mapped_jd on (mapped_jd.team_id, mapped_jd.event_id, mapped_jd.joined_booth_id) = (l.team_id, l.event_id, l.joined_booth_id)
    cross join lateral (
      select case
        when l.joined_booth_id is not null then
          case when coalesce(joined_note.info_url_cleared, false) then null else coalesce(joined_note.info_url, mapped_jd.booth_url) end
        when l.mapped_booth_id is not null then
          case when coalesce(mapped_booth.info_url_cleared, false) then null else coalesce(mapped_booth.info_url, mapped_d.booth_url) end
        else null
      end as value
    ) effective_url
    order by t.id;
end;
$$;

create index if not exists booth_tasks_active_booth_anchor_idx
  on public.booth_tasks (team_id, event_id, event_booth_id, id) where archived_at is null;
create index if not exists booth_tasks_relocated_day_idx
  on public.booth_tasks (team_id, event_id, field_location_day, id)
  where archived_at is null and field_location_code is not null;

create or replace function private.get_field_booth_deferrals(p_team_id uuid, p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_manage boolean;
  v_full boolean;
  v_allowed_days date[];
  v_reminder_days date[];
begin
  if not private.can_write_field_deferrals(p_team_id, p_event_id, v_actor) then
    raise exception 'Activity unavailable.' using errcode = '42501';
  end if;
  v_manage := coalesce((private.member_access(p_team_id, p_event_id, v_actor)->>'canManage')::boolean, false);
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_actor) sc;
  if v_full then
    v_reminder_days := null;
  elsif coalesce(cardinality(v_allowed_days), 0) > 0 then
    select coalesce(array_agg(distinct day_val), '{}'::date[]) into v_reminder_days
    from (
      select unnest(v_allowed_days) as day_val
      union
      select calendar.day
      from private.event_day_visibility v
      join public.event_days calendar on (calendar.team_id, calendar.event_id) = (v.team_id, v.event_id)
      where (v.team_id, v.event_id, v.user_id) = (p_team_id, p_event_id, v_actor)
        and (v.all_days or calendar.day = any(v.days))
    ) d;
  else
    v_reminder_days := '{}'::date[];
  end if;

  return (
    with booth_raw as materialized (
      select d.*
      from public.field_booth_deferrals d
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)
        and (v_full or d.event_day = any(v_reminder_days))
    ),
    -- An uncorrected joined task is anchored on booth_a by the request FK.
    -- A correction may inherit its original day or hall and may normalize its
    -- code under the target map's rules. Resolve those candidates in the view.
    anchors as materialized (
      select booth_id as source_id from booth_raw
      union
      select j.booth_a_id from booth_raw d join private.task_joined_booths j
        on (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, d.booth_id)
    ),
    candidate_tasks as materialized (
      select t.id from anchors a join public.booth_tasks t
        on (t.team_id, t.event_id, t.event_booth_id) = (p_team_id, p_event_id, a.source_id)
      where t.archived_at is null and t.field_location_code is null
      union all
      select t.id from public.booth_tasks t
      where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.archived_at is null
        and t.field_location_code is not null and exists (select from booth_raw d
          where t.field_location_day is null or d.event_day = t.field_location_day)
    ),
    booth_locs as materialized (
      select distinct on (d.booth_id, d.event_day)
        d.booth_id as booth_group_id, d.event_day, l.task_id, l.map_id, l.booth_code
      from candidate_tasks t join private.field_task_locations l
        on (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, t.id)
      join booth_raw d on d.booth_id = l.booth_group_id and l.event_day is not distinct from d.event_day
      order by d.booth_id, d.event_day, l.task_id
    ),
    legacy_raw as materialized (
      select d.team_id, d.event_id, d.task_id, d.recipient_id, d.due_at, d.lead_minutes,
        d.message_template, d.signing_note, d.audience_kind, d.audience_user_id, d.audience_venue_id,
        d.revision, o.resolution, o.resolved_at
      from public.field_deferrals d
      left join private.field_deferral_outcomes o
        on (o.team_id, o.event_id, o.task_id, o.terminal_revision) = (d.team_id, d.event_id, d.task_id, d.revision)
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)
        and (d.removed_at is null or o.task_id is not null)
    ),
    entries as materialized (
      select d.team_id, d.event_id, d.id as delivery_id, coalesce(l.task_id, d.id) as task_id,
        d.booth_id, d.event_day, coalesce(l.map_id, d.map_id) as map_id, coalesce(l.booth_code, d.booth_code) as booth_code,
        d.recipient_id, d.due_at, d.lead_minutes, d.message_template, d.signing_note,
        d.audience_kind, d.audience_user_id, d.audience_venue_id, d.revision, d.resolution, d.resolved_at,
        false as legacy
      from booth_raw d
      left join booth_locs l on l.booth_group_id = d.booth_id and l.event_day is not distinct from d.event_day
      union all
      select d.team_id, d.event_id,
        case when exists (select 1 from public.field_booth_deferrals n where n.id = d.task_id)
          then md5('legacy-field-reminder/' || d.task_id::text)::uuid else d.task_id end as delivery_id,
        d.task_id, l.booth_group_id as booth_id, l.event_day, l.map_id, l.booth_code,
        d.recipient_id, d.due_at, d.lead_minutes, d.message_template, d.signing_note,
        d.audience_kind, d.audience_user_id, d.audience_venue_id, d.revision, d.resolution, d.resolved_at,
        true as legacy
      from legacy_raw d
      join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (d.team_id, d.event_id, d.task_id)
      where l.archived_at is null
        and (v_full or l.event_day = any(v_reminder_days))
    ),
    venue_checks as materialized (
      select vs.event_day, vs.audience_venue_id,
        coalesce(v_actor = any(private.event_day_venue_members(p_team_id, p_event_id, vs.event_day, vs.audience_venue_id)), false) as in_venue
      from (select distinct event_day, audience_venue_id from entries where audience_kind = 'venue') vs
    ),
    records as (
      select
        jsonb_agg(jsonb_build_object(
          'taskId', d.task_id, 'deferralId', d.delivery_id, 'boothId', d.booth_id, 'eventDay', d.event_day, 'legacy', d.legacy,
          'dueAt', d.due_at, 'leadMinutes', d.lead_minutes, 'messageTemplate', d.message_template, 'signingNote', d.signing_note,
          'recipientId', d.recipient_id, 'recipientName', tm.display_name, 'revision', d.revision::text, 'boothCode', d.booth_code, 'itemName', '返摊',
          'audience', jsonb_strip_nulls(jsonb_build_object('kind', d.audience_kind, 'userId', d.audience_user_id, 'venueId', d.audience_venue_id)),
          'audienceLabel', case d.audience_kind when 'all' then '全体成员' when 'person' then target.display_name when 'venue' then v.name else tm.display_name end,
          'notifyMe', case d.audience_kind
            when 'all' then true
            when 'person' then d.audience_user_id = v_actor
            when 'venue' then coalesce(vc.in_venue, false)
            else d.recipient_id = v_actor end,
          'canEdit', (v_full or coalesce(d.event_day = any(v_allowed_days), false)) and (d.recipient_id = v_actor or v_manage)
        ) order by d.due_at, d.delivery_id) filter (where d.resolution is null) as rows,
        jsonb_agg(jsonb_build_object(
          'taskId', d.task_id, 'deferralId', d.delivery_id, 'boothId', d.booth_id, 'eventDay', d.event_day, 'legacy', d.legacy,
          'resolution', d.resolution, 'resolvedAt', d.resolved_at, 'signingNote', d.signing_note
        ) order by d.resolved_at desc)
          filter (where d.resolution is not null and (v_full or coalesce(d.event_day = any(v_allowed_days), false))) as outcomes
      from entries d
      join public.team_members tm on (tm.team_id, tm.user_id) = (d.team_id, d.recipient_id)
      left join public.team_members target on (target.team_id, target.user_id) = (d.team_id, d.audience_user_id)
      left join public.venues v on (v.team_id, v.id) = (d.team_id, d.audience_venue_id)
      left join venue_checks vc on d.audience_kind = 'venue'
        and vc.event_day is not distinct from d.event_day and vc.audience_venue_id = d.audience_venue_id
    )
    select jsonb_build_object(
      'teamId', e.team_id, 'eventId', e.id, 'userId', v_actor, 'startsAt', e.starts_at, 'endsAt', e.ends_at,
      'scheduleRevision', e.field_schedule_revision::text, 'canManage', v_manage, 'canWrite', true,
      'serverNow', statement_timestamp(),
      'rows', coalesce(records.rows, '[]'::jsonb), 'outcomes', coalesce(records.outcomes, '[]'::jsonb)
    )
    from public.events e cross join records
    where (e.team_id, e.id) = (p_team_id, p_event_id)
  );
end;
$$;

-- NULL event_id is the team-wide label/access generation. Existing events start
-- at zero without scanning or backfilling any of their ledger tables.
create table private.field_sync_versions (
  team_id uuid not null references public.teams(id) on delete cascade,
  event_id uuid,
  field_data bigint not null, marks bigint not null, routes bigint not null, deferrals bigint not null,
  constraint field_sync_versions_scope_key unique nulls not distinct (team_id, event_id),
  foreign key (team_id, event_id) references public.events(team_id, id) on delete cascade
);
alter table private.field_sync_versions enable row level security;
revoke all on private.field_sync_versions from public, anon, authenticated, service_role;

-- Transition tables make a multi-row import one increment per affected scope.
-- UPDATE includes both owners. If a parent has already cascaded away, its own
-- trigger invalidates the old event. Acquire counter rows in a consistent order.
create function private.advance_field_sync_versions() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  scope_query text;
  affected text;
  channels text[] := string_to_array(tg_argv[0], ',');
begin
  scope_query := case tg_argv[1]
    when 'team' then 'select c.team_id, null::uuid as event_id from %I c'
    when 'receipt' then 'select p.team_id, p.event_id from %I c join private.field_booth_purchase_receipts p on p.id = c.receipt_id'
    when 'item' then 'select p.team_id, p.event_id from %I c join private.field_booth_unallocated_items p on p.id = c.unallocated_id'
    when 'proposal' then 'select p.team_id, p.event_id from %I c join private.field_settlement_proposals p on p.id = c.proposal_id'
    when 'route' then 'select p.team_id, p.event_id from %I c join public.field_routes p on p.id = c.route_id'
    else 'select c.team_id, c.event_id from %I c'
  end;
  affected := concat_ws(' union all ',
    case when tg_op <> 'INSERT' then format(scope_query, 'previous_rows') end,
    case when tg_op <> 'DELETE' then format(scope_query, 'written_rows') end);
  execute format($increment$
    insert into private.field_sync_versions as v (team_id, event_id, field_data, marks, routes, deferrals)
    select k.team_id, k.event_id, $1, $2, $3, $4 from (select distinct team_id, event_id from (%s) changed) k
    where exists (select from public.teams t where t.id = k.team_id)
      and (k.event_id is null or exists (select from public.events e where (e.team_id, e.id) = (k.team_id, k.event_id)))
    order by k.team_id, k.event_id
    on conflict on constraint field_sync_versions_scope_key do update set
      field_data = v.field_data + excluded.field_data, marks = v.marks + excluded.marks,
      routes = v.routes + excluded.routes, deferrals = v.deferrals + excluded.deferrals
  $increment$, affected)
  using ('data' = any(channels))::int, ('marks' = any(channels))::int,
        ('routes' = any(channels))::int, ('deferrals' = any(channels))::int;
  return null;
end;
$$;
revoke all on function private.advance_field_sync_versions() from public, anon, authenticated, service_role;

do $triggers$
declare
  entry record;
  relation regclass;
begin
  for entry in select * from (values
    ('data', 'event', array[
      'public.source_requests', 'public.booth_tasks', 'public.purchase_records', 'public.settlement_versions',
      'public.field_task_comments', 'private.field_task_assignments', 'private.field_reconciliation_entries',
      'private.field_booth_purchase_receipts', 'private.field_booth_product_edits', 'private.field_booth_unallocated_items',
      'private.field_settlement_versions', 'private.field_settlement_proposals',
      'private.booth_task_notes', 'private.activity_booth_circles',
      'private.activity_booth_catalog_exclusions', 'private.task_booth_request_edits',
      'private.event_customer_identities', 'private.customer_demands', 'private.demand_booth_details',
      'private.demand_joined_booth_details', 'private.demand_booth_customer_notes', 'private.demand_order_note_images',
      'private.demand_joined_booth_customer_notes', 'private.demand_joined_order_note_images']),
    ('data,marks,deferrals', 'event', array['public.event_booths', 'private.task_joined_booths']),
    ('data', 'team', array['private.demand_customers']),
    ('data', 'receipt', array['private.field_booth_purchase_members', 'private.field_booth_expense_reviews']),
    ('data', 'item', array['private.field_booth_unallocated_reviews']),
    ('data', 'proposal', array['private.field_settlement_resolutions', 'private.field_settlement_transfer_permissions']),
    ('data,deferrals', 'team', array['public.halls', 'public.venues']),
    ('data,deferrals', 'event', array['public.field_booth_deferrals']),
    ('deferrals', 'event', array['public.field_deferrals', 'private.field_deferral_outcomes', 'private.event_day_visibility']),
    ('marks,deferrals', 'event', array['private.field_presence']),
    ('marks', 'event', array['public.field_location_marks', 'private.field_booth_marks']),
    ('routes', 'event', array['public.field_routes', 'public.field_route_changes']),
    ('routes', 'route', array['public.field_route_user_preferences']),
    ('data,marks,routes,deferrals', 'event', array[
      'public.event_maps', 'public.event_days', 'public.event_members', 'private.event_day_members']),
    ('data,marks,routes,deferrals', 'team', array['public.team_members'])
  ) s(channels, scope_kind, relations)
  loop
    foreach relation in array entry.relations::regclass[] loop
      execute format('create trigger field_sync_insert after insert on %s referencing new table as written_rows
        for each statement execute function private.advance_field_sync_versions(%L, %L)', relation, entry.channels, entry.scope_kind);
      execute format('create trigger field_sync_update after update on %s referencing old table as previous_rows new table as written_rows
        for each statement execute function private.advance_field_sync_versions(%L, %L)', relation, entry.channels, entry.scope_kind);
      execute format('create trigger field_sync_delete after delete on %s referencing old table as previous_rows
        for each statement execute function private.advance_field_sync_versions(%L, %L)', relation, entry.channels, entry.scope_kind);
    end loop;
  end loop;
end;
$triggers$;

create function public.get_field_sync_watermarks(p_team_id uuid, p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  result jsonb;
begin
  select jsonb_build_object(
    'event_revision', e.last_revision, 'schedule_revision', e.field_schedule_revision,
    'field_data_watermark', md5(jsonb_build_array(coalesce(v.field_data, 0), coalesce(t.field_data, 0),
      e.last_revision, e.name, e.status, e.priority_mode, e.membership_mode,
      extract(epoch from e.starts_at), extract(epoch from e.ends_at))::text),
    'marks_watermark', md5(jsonb_build_array(coalesce(v.marks, 0), coalesce(t.marks, 0), e.membership_mode)::text),
    'routes_watermark', md5(jsonb_build_array(coalesce(v.routes, 0), coalesce(t.routes, 0), e.membership_mode,
      team.members_can_manage_route_visibility, team.members_can_delete_routes, pref.style)::text),
    'deferrals_watermark', md5(jsonb_build_array(coalesce(v.deferrals, 0), coalesce(t.deferrals, 0), e.membership_mode,
      e.field_schedule_revision, extract(epoch from e.starts_at), extract(epoch from e.ends_at))::text)
  ) into result
  from public.events e
  join public.teams team on team.id = e.team_id
  cross join private.event_user_day_scope(p_team_id, p_event_id, actor) access
  left join public.user_field_route_style_defaults pref on pref.user_id = actor
  left join private.field_sync_versions v on (v.team_id, v.event_id) = (e.team_id, e.id)
  left join private.field_sync_versions t on t.team_id = e.team_id and t.event_id is null
  where (e.team_id, e.id) = (p_team_id, p_event_id)
    and (access.has_full or cardinality(access.allowed_days) > 0);
  if not found then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  return result;
end;
$$;
revoke all on function public.get_field_sync_watermarks(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_field_sync_watermarks(uuid, uuid) to authenticated;

-- The wake time is lease_until while a lease exists, otherwise retry_at.
create index if not exists field_push_unfinished_wake_idx
  on private.field_push_deliveries ((coalesce(lease_until, retry_at))) where finished_at is null;
create index if not exists field_deferrals_open_due_idx
  on public.field_deferrals (due_at) where removed_at is null;
create index if not exists field_chat_push_signal_idx
  on public.field_chat_messages (team_id, event_id, room_id, sequence desc)
  where kind = 'rescue' or mention_venue_id is not null;

create or replace function private.kick_field_push()
returns bigint language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_token text;
  pending record;
  tick_time timestamptz := statement_timestamp();
begin
  <<preflight>>
  begin
    if not exists (select from private.field_push_config) then exit preflight; end if;
    if not exists (select from private.field_push_subscriptions) then return null; end if;
    if exists (select from private.field_push_deliveries
      where finished_at is null and coalesce(lease_until, retry_at) <= tick_time) then exit preflight; end if;

    -- Both reminder tables cap lead_minutes at 45. The first bound uses their
    -- due_at indexes. Compare the precise lead, expiry and durable occurrence
    -- before asking the worker's day/audience rules about this one subscriber.
    for pending in
      with reminders as (
        select d.team_id, d.event_id, d.id as subject_id, d.due_at, d.lead_minutes,
          d.audience_kind, d.recipient_id, d.audience_user_id
        from public.field_booth_deferrals d
        where d.resolution is null and d.due_at <= tick_time + interval '45 minutes'
        union all
        select d.team_id, d.event_id, case when exists (select from public.field_booth_deferrals b where b.id = d.task_id)
          then md5('legacy-field-reminder/' || d.task_id::text)::uuid else d.task_id end,
          d.due_at, d.lead_minutes, d.audience_kind, d.recipient_id, d.audience_user_id
        from public.field_deferrals d
        where d.removed_at is null and d.due_at <= tick_time + interval '45 minutes'
      )
      select r.team_id, r.event_id, r.subject_id, s.id as subscription_id
      from reminders r join public.events e on (e.team_id, e.id) = (r.team_id, r.event_id)
      join private.field_push_subscriptions s on s.enrolled_at <= r.due_at
        and case r.audience_kind when 'self' then s.user_id = r.recipient_id
          when 'person' then s.user_id = r.audience_user_id else true end
      where e.status <> 'archived' and tick_time between r.due_at - make_interval(mins => r.lead_minutes)
        and greatest(r.due_at, e.ends_at + interval '1 hour') + interval '1 hour'
        and not exists (select from private.field_push_deliveries d
          where (d.subscription_id, d.kind, d.team_id, d.event_id, d.subject_id, d.occurrence) =
            (s.id, 'deferral', r.team_id, r.event_id, r.subject_id, extract(epoch from r.due_at)::text || ':' || r.lead_minutes))
    loop
      if exists (select from private.field_deferral_push_candidates(pending.subscription_id, 'deferral',
        pending.team_id, pending.event_id, pending.subject_id)) then exit preflight; end if;
    end loop;

    if not exists (select from private.field_chat_mentions)
      and not exists (select from private.field_chat_hall_mentions)
      and not exists (select from public.field_chat_messages where kind = 'rescue' or mention_venue_id is not null)
    then return null; end if;

    -- Only the newest 50 messages in each open room can wake the worker.
    -- Apply this limit before filtering signals, exactly as the worker does.
    for pending in
      with signals as materialized (
        select r.team_id, r.event_id, r.id as room_id, m.*
        from public.events e join private.field_chat_rooms r on (r.team_id, r.event_id) = (e.team_id, e.id)
        cross join lateral (
          select recent.id, recent.author_id, recent.kind, recent.created_at, recent.mention_venue_id
          from public.field_chat_messages recent
          where (recent.team_id, recent.event_id, recent.room_id) = (r.team_id, r.event_id, r.id)
          order by recent.sequence desc limit 50
        ) m
        where e.status not in ('closed', 'archived') and (m.kind = 'rescue' or m.mention_venue_id is not null
          or exists (select from private.field_chat_mentions n
            where (n.team_id, n.event_id, n.message_id) = (r.team_id, r.event_id, m.id))
          or exists (select from private.field_chat_hall_mentions h
            where (h.team_id, h.event_id, h.message_id) = (r.team_id, r.event_id, m.id)))
      )
      select m.id as subject_id, m.team_id, m.event_id, s.id as subscription_id, m.kind, m.room_id, s.user_id
      from signals m join private.field_push_subscriptions s
        on s.enrolled_at <= m.created_at and s.user_id is distinct from m.author_id
      where not exists (select from private.field_push_deliveries d
          where (d.subscription_id, d.kind, d.team_id, d.event_id, d.subject_id, d.occurrence) =
            (s.id, 'chat', m.team_id, m.event_id, m.id, ''))
        and ((m.kind = 'rescue' and not exists (select from private.field_chat_mentions materialized_recipient
            where (materialized_recipient.team_id, materialized_recipient.event_id, materialized_recipient.message_id)
              = (m.team_id, m.event_id, m.id)))
          or exists (select from private.field_chat_mentions n where (n.team_id, n.event_id, n.message_id, n.user_id)
            = (m.team_id, m.event_id, m.id, s.user_id))
          or (m.mention_venue_id is not null and private.field_chat_venue_marked(
            m.team_id, m.event_id, m.room_id, m.mention_venue_id, s.user_id))
          or exists (select from private.field_chat_hall_mentions h
            where (h.team_id, h.event_id, h.message_id) = (m.team_id, m.event_id, m.id))
            and private.field_chat_hall_marked(m.team_id, m.event_id, m.id, s.user_id))
    loop
      -- A rescue may arrive before its recipient mentions are materialized.
      if pending.kind = 'rescue' and private.can_access_field_chat_room(
        pending.team_id, pending.event_id, pending.room_id, pending.user_id) then exit preflight; end if;
      if exists (select from private.field_push_candidates(pending.subscription_id, 'chat',
        pending.team_id, pending.event_id, pending.subject_id)) then exit preflight; end if;
    end loop;
    return null;
  end preflight;

  select decrypted_secret into strict v_token from vault.decrypted_secrets where name = 'stallrun_field_push_worker';
  return net.http_post(
    url := 'https://muatxhjhpynhkpogkbog.supabase.co/functions/v1/stallrun-field-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-stallrun-worker-token', v_token),
    body := '{}'::jsonb, timeout_milliseconds := 45000
  );
end;
$$;
revoke all on function private.kick_field_push() from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
