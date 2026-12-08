-- Replace per-booth private.activity_booth_catalog_images(...) calls and
-- outer-joined event_booths self-joins in private.task_entry_catalog with
-- single event-scoped materialized CTEs.
begin;

create or replace function private.event_booth_catalog_images(p_team_id uuid, p_event_id uuid)
returns table(event_booth_id uuid, joined_booth_id uuid, images jsonb)
language sql stable security invoker set search_path = '' as $$
  with candidates as (
    select n.event_booth_id, null::uuid as joined_booth_id, i.image, 1 as source, ''::text as owner, i.position
    from private.booth_task_notes n
    cross join lateral jsonb_array_elements(private.field_demand_image_projection('[]'::jsonb, n.image_paths))
      with ordinality as i(image, position)
    where (n.team_id, n.event_id) = (p_team_id, p_event_id)
      and jsonb_array_length(n.image_paths) > 0
    union all
    select j.booth_a_id as event_booth_id, j.id as joined_booth_id, i.image, 1 as source, ''::text as owner, i.position
    from private.task_joined_booths j
    cross join lateral jsonb_array_elements(private.field_demand_image_projection('[]'::jsonb, j.image_paths))
      with ordinality as i(image, position)
    where (j.team_id, j.event_id) = (p_team_id, p_event_id)
      and jsonb_array_length(j.image_paths) > 0
    union all
    select d.event_booth_id, null::uuid as joined_booth_id, i.image, 2 as source, ''::text as owner, i.position
    from private.demand_booth_details d
    cross join lateral jsonb_array_elements(d.images) with ordinality as i(image, position)
    where (d.team_id, d.event_id) = (p_team_id, p_event_id)
      and jsonb_array_length(d.images) > 0
    union all
    select d.event_booth_id, d.joined_booth_id, i.image, 2 as source, ''::text as owner, i.position
    from private.demand_joined_booth_details d
    cross join lateral jsonb_array_elements(d.images) with ordinality as i(image, position)
    where (d.team_id, d.event_id) = (p_team_id, p_event_id)
      and jsonb_array_length(d.images) > 0
    union all
    select t.event_booth_id, r.joined_booth_id, i.image, 3 as source, t.id::text as owner, i.position
    from public.booth_tasks t
    join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    cross join lateral jsonb_array_elements(private.field_demand_image_projection(r.request_images, t.field_request_images))
      with ordinality as i(image, position)
    where (t.team_id, t.event_id) = (p_team_id, p_event_id)
      and r.customer_demand_id is null
      and jsonb_array_length(coalesce(t.field_request_images, r.request_images)) > 0
  ), exclusions as materialized (
    select e.event_booth_id, e.joined_booth_id, e.image_refs
    from private.activity_booth_catalog_exclusions e
    where (e.team_id, e.event_id) = (p_team_id, p_event_id)
  ), distinct_images as (
    select distinct on (c.event_booth_id, c.joined_booth_id, image_ref.ref)
      c.event_booth_id, c.joined_booth_id, c.image, c.source, c.owner, c.position
    from candidates c
    cross join lateral (select coalesce(c.image->>'path', c.image->>'url') as ref) image_ref
    left join exclusions e
      on e.event_booth_id = c.event_booth_id
      and e.joined_booth_id is not distinct from c.joined_booth_id
    where image_ref.ref is not null
      and not coalesce(e.image_refs ? image_ref.ref, false)
    order by c.event_booth_id, c.joined_booth_id, image_ref.ref, c.source, c.owner, c.position
  )
  select d.event_booth_id, d.joined_booth_id,
    jsonb_agg(d.image order by d.source, d.owner, d.position) as images
  from distinct_images d
  group by d.event_booth_id, d.joined_booth_id;
$$;
revoke all on function private.event_booth_catalog_images(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function private.task_entry_catalog(p_team_id uuid, p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_can_manage boolean;
  v_team_member boolean;
  v_days jsonb;
  v_halls jsonb;
  v_customers jsonb;
  v_can_add boolean;
begin
  if not private.has_full_event_access(p_team_id, p_event_id, v_actor)
    and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  v_can_manage := private.can_manage_event(p_team_id, p_event_id);
  v_team_member := exists(select 1 from public.team_members member
    where (member.team_id, member.user_id) = (p_team_id, v_actor) and member.membership_kind = 'member' and member.status = 'active');
  select coalesce(jsonb_agg(d.day order by d.day), '[]'::jsonb) into v_days
  from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and private.can_operate_event_day(p_team_id, p_event_id, v_actor, d.day);
  if v_days = '[]'::jsonb and private.can_operate_event_day(p_team_id, p_event_id, v_actor, null)
    and not exists(select 1 from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id)) then
    v_days := '[null]'::jsonb;
  end if;
  with locations as (
    select c.event_day, c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
    union
    select m.event_day, m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (p_team_id, p_event_id)
  ), booth_usage as materialized (
    select l.booth_group_id from private.field_task_locations l
    where (l.team_id, l.event_id) = (p_team_id, p_event_id) and l.archived_at is null
    group by l.booth_group_id
  ), booth_products as materialized (
    select booth_group_id, items from private.event_booth_existing_products(p_team_id, p_event_id, true, true)
  ), booth_catalog_images as materialized (
    select event_booth_id, joined_booth_id, images from private.event_booth_catalog_images(p_team_id, p_event_id)
  ), joined_booths as materialized (
    select
      j.event_map_id,
      j.booth_a_id,
      j.booth_b_id,
      jsonb_build_object(
        'id', j.id,
        'code', private.joined_booth_code(a.normalized_booth_code, a.unit_suffix, other_half.normalized_booth_code, other_half.unit_suffix),
        'boothIds', jsonb_build_array(a.id, other_half.id),
        'boothCodes', jsonb_build_array(a.normalized_booth_code, other_half.normalized_booth_code),
        'hasTasks', combined.booth_group_id is not null,
        'boothName', joined_circle.booth_name,
        'existingProducts', coalesce(joined_products.items, '[]'::jsonb),
        'boothInfoUrl', joined_url.value,
        'boothURL', joined_url.value,
        'catalogImages', coalesce(joined_catalog_images.images, '[]'::jsonb)
      )
      || case when j.version is not null then jsonb_build_object('note', private.joined_booth_note(j)) else '{}'::jsonb end as payload
    from private.task_joined_booths j
    join lateral (
      select a.id, a.team_id, a.event_id, a.normalized_booth_code, a.unit_suffix
      from public.event_booths a
      where a.id = j.booth_a_id
      limit 1
    ) a on true
    join lateral (
      select other_half.id, other_half.team_id, other_half.event_id, other_half.normalized_booth_code, other_half.unit_suffix
      from public.event_booths other_half
      where other_half.id = j.booth_b_id
      limit 1
    ) other_half on true
    left join private.demand_joined_booth_details joined_details
      on (joined_details.team_id, joined_details.event_id, joined_details.joined_booth_id) = (j.team_id, j.event_id, j.id)
    left join private.activity_booth_circles joined_circle
      on (joined_circle.team_id, joined_circle.event_id, joined_circle.event_booth_id, joined_circle.joined_booth_id)
      = (j.team_id, j.event_id, j.booth_a_id, j.id)
    left join booth_products joined_products on joined_products.booth_group_id = j.id
    left join booth_usage combined on combined.booth_group_id = j.id
    left join booth_catalog_images joined_catalog_images
      on joined_catalog_images.event_booth_id = j.booth_a_id and joined_catalog_images.joined_booth_id = j.id
    cross join lateral (select private.effective_booth_info_url(j.info_url, j.info_url_cleared, joined_details.booth_url) value) joined_url
    where (j.team_id, j.event_id) = (p_team_id, p_event_id)
      and (a.team_id, a.event_id) = (j.team_id, j.event_id)
      and (other_half.team_id, other_half.event_id) = (j.team_id, j.event_id)
  ), joined_booth_links as materialized (
    select event_map_id, booth_a_id as event_booth_id, payload from joined_booths
    union all
    select event_map_id, booth_b_id as event_booth_id, payload from joined_booths
  ), halls as (
    select l.event_day, h.id, h.name, v.id venue_id, v.name venue_name, m.id map_id, m.template_snapshot
    from locations l
    join public.halls h on (h.team_id, h.id) = (p_team_id, l.hall_id)
    join public.venues v on (v.team_id, v.id) = (p_team_id, h.venue_id)
    left join public.event_maps m on (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id)
      and m.event_day is not distinct from l.event_day
    where h.archived_at is null and v.archived_at is null
      and private.can_operate_event_day(p_team_id, p_event_id, v_actor, l.event_day)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'day', h.event_day, 'name', h.name,
    'venueId', h.venue_id, 'venueName', h.venue_name, 'mapId', h.map_id, 'numbering', h.template_snapshot->'rules',
    'canAdd', v_can_manage and booths.items is not null and private.task_entry_day_open(p_team_id, p_event_id, h.event_day),
    'booths', coalesce(booths.items, '[]'::jsonb)) order by h.event_day, h.venue_name, h.name, h.id), '[]'::jsonb),
    v_can_manage and coalesce(bool_or(booths.items is not null and private.task_entry_day_open(p_team_id, p_event_id, h.event_day)), false)
  into v_halls, v_can_add
  from halls h
  left join lateral (
    select jsonb_agg(jsonb_build_object('id', b.id, 'code', b.normalized_booth_code,
      'prefix', u.value->>'prefix', 'number', u.value->'number', 'suffix', b.unit_suffix, 'cellId', b.cell_key,
      'hasIndependentTasks', independent.booth_group_id is not null, 'boothName', circle.booth_name,
      'existingProducts', coalesce(single_products.items, '[]'::jsonb),
      'boothInfoUrl', single_url.value, 'boothURL', single_url.value,
      'catalogImages', coalesce(single_catalog_images.images, '[]'::jsonb))
      || case when n.version is not null then jsonb_build_object('note', private.task_entry_booth_note(n)) else '{}'::jsonb end
      || case when jb.payload is not null then jsonb_build_object('joinedBooth', jb.payload) else '{}'::jsonb end
      order by u.value->>'prefix', (u.value->>'number')::bigint, b.unit_suffix, b.id) items
    from jsonb_array_elements(h.template_snapshot->'units') u(value)
    join public.event_booths b on (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, h.map_id)
      and (b.cell_key, b.unit_suffix, b.normalized_booth_code) = (u.value->>'cellId', u.value->>'suffix', u.value->>'code')
    left join private.booth_task_notes n on (n.team_id, n.event_id, n.event_booth_id) = (b.team_id, b.event_id, b.id)
    left join private.demand_booth_details details on (details.team_id, details.event_id, details.event_booth_id)
      = (b.team_id, b.event_id, b.id)
    left join private.activity_booth_circles circle on (circle.team_id, circle.event_id, circle.event_booth_id)
      = (b.team_id, b.event_id, b.id) and circle.joined_booth_id is null
    left join booth_usage independent on independent.booth_group_id = b.id
    left join booth_products single_products on single_products.booth_group_id = b.id
    left join booth_catalog_images single_catalog_images
      on single_catalog_images.event_booth_id = b.id and single_catalog_images.joined_booth_id is null
    left join joined_booth_links jb
      on jb.event_map_id = b.event_map_id and jb.event_booth_id = b.id
    cross join lateral (select private.effective_booth_info_url(b.info_url, b.info_url_cleared, details.booth_url) value) single_url
  ) booths on true;
  select coalesce(jsonb_agg(c.name order by c.name), '[]'::jsonb) into v_customers from (
    select distinct private.task_entry_customer_name(c.display_name) name from private.demand_customers c
    where c.team_id = p_team_id and (v_team_member and v_can_manage or exists(
      select 1 from private.task_booth_effective_requests r join private.field_task_locations l
        on (l.team_id, l.event_id, l.source_request_id) = (r.team_id, r.event_id, r.id)
      where (r.team_id, r.event_id, r.customer_id) = (p_team_id, p_event_id, c.id) and l.archived_at is null
        and private.can_operate_event_day(p_team_id, p_event_id, v_actor, l.event_day)))
  ) c where c.name <> '';
  return jsonb_build_object('days', v_days, 'halls', v_halls, 'customers', v_customers, 'canAdd', v_can_add);
end;
$$;

commit;
