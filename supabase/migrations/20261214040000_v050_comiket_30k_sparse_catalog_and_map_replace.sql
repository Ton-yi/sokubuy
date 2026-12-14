begin;
set local lock_timeout = '5s';

-- Keep the trigger order: immutable checks the submitted row before replace_copy
-- and sync_numbering_rules derive fields from the new immutable publication.
alter table public.event_maps add column published_booth_count integer;
alter table public.event_maps disable trigger event_map_immutable;
update public.event_maps set published_booth_count = jsonb_array_length(template_snapshot->'units');
alter table public.event_maps enable trigger event_map_immutable;
alter table public.event_maps alter column published_booth_count set not null;

create or replace function private.sync_event_map_numbering_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.numbering_rules := new.template_snapshot->'rules';
  new.published_booth_count := jsonb_array_length(new.template_snapshot->'units');
  return new;
end;
$$;

create index event_booths_current_info_url_idx on public.event_booths(team_id, event_id, event_map_id, id)
  where is_current_unit and (info_url is not null or info_url_cleared);

-- Bind exactly one ordered range of event_booths_current_catalog_idx per
-- map. Keep the planner setting local to this one simple, index-ordered query.
create function private.catalog_map_units(p_team uuid,p_event uuid,p_map uuid)
returns table(id uuid,normalized_booth_code text,unit_prefix text,unit_number bigint,unit_suffix text,cell_key text)
language sql stable security invoker set search_path = '' set enable_sort = off as $$
  select b.id,b.normalized_booth_code,b.unit_prefix,b.unit_number,b.unit_suffix,b.cell_key
  from public.event_booths b
  where (b.team_id,b.event_id,b.event_map_id)=(p_team,p_event,p_map) and b.is_current_unit
  order by b.unit_prefix,b.unit_number,b.unit_suffix,b.id;
$$;
revoke all on function private.catalog_map_units(uuid,uuid,uuid) from public,anon,authenticated,service_role;

-- Validate the whole requested set before reading a single unit. Return unique
-- maps in first-request order, with tuples in the legacy catalog sort order.
create function private.map_booth_dictionary(p_team uuid, p_event uuid, p_ids uuid[], p_all boolean, p_days date[])
returns jsonb language plpgsql stable security invoker set search_path = ''
set plan_cache_mode = force_generic_plan as $$
begin
  if p_ids is null or exists (
    select from unnest(p_ids) requested(id)
    where not exists (
      select from public.event_maps m
      join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
      join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
      where (m.team_id,m.event_id,m.id)=(p_team,p_event,requested.id)
        and (p_all or m.event_day=any(p_days))
    )
  ) then
    raise exception 'Map is unavailable.' using errcode='42501';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'mapId',m.id,'templateVersionId',m.template_version_id,'booths',coalesce(u.items,'[]'::jsonb)
    ) order by requested.pos),'[]'::jsonb)
    from (select id,min(ord) as pos from unnest(p_ids) with ordinality x(id,ord) group by id) requested
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(p_team,p_event,requested.id)
    cross join lateral (
      select jsonb_agg(jsonb_build_array(b.id,b.normalized_booth_code,b.unit_prefix,b.unit_number,b.unit_suffix,b.cell_key)
        order by b.unit_prefix,b.unit_number,b.unit_suffix,b.id) items
      from private.catalog_map_units(p_team,p_event,requested.id) b
    ) u
  );
end;
$$;
revoke all on function private.map_booth_dictionary(uuid,uuid,uuid[],boolean,date[]) from public,anon,authenticated,service_role;

create function public.get_event_map_booth_dictionary(p_team_id uuid, p_event_id uuid, p_map_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_full boolean; v_days date[];
begin
  select has_full,allowed_days into v_full,v_days
  from private.event_user_day_scope(p_team_id,p_event_id,private.member_actor());
  if not coalesce(v_full,false) and coalesce(cardinality(v_days),0)=0 then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return private.map_booth_dictionary(p_team_id,p_event_id,p_map_ids,v_full,v_days);
end;
$$;

create function public.customer_portal_map_booth_dictionary(p_token text, p_map_ids uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l private.customer_portal_links := private.customer_portal_resolve(p_token,false);
begin
  -- Same catalog capability as the snapshot, including inherited policy and locks.
  if l.access_mode is distinct from 'editable' or private.customer_portal_link_write_lock_reason(l) is not null
    or not coalesce((private.customer_portal_effective_field_policy(l)->>'allowAdd')::boolean,true) then
    raise exception 'Catalog is unavailable.' using errcode='42501';
  end if;
  return private.map_booth_dictionary(l.team_id,l.event_id,p_map_ids,true,null);
end;
$$;

-- Keep task location semantics unchanged. Fresh publications may have no
-- statistics yet: constrain both the original and relocated lookup before
-- joining, and never probe the target code for an unrelocated task.
create or replace view private.field_task_locations as
select t.team_id,t.event_id,t.id task_id,t.source_request_id,t.archived_at,
  coalesce(t.field_location_day,original_map.event_day) event_day,
  coalesce(t.field_location_hall_id,original_map.hall_id) hall_id,
  case when j.id is not null then j.booth_a_id when t.field_location_code is null then original.id else matched.id end mapped_booth_id,
  case when t.field_location_code is null then original_map.id else target_map.id end map_id,
  original.id source_booth_id,
  case when j.id is not null then j.id when t.field_location_code is null then original.id else coalesce(matched.id,
    md5(concat_ws('/',t.team_id,t.event_id,coalesce(t.field_location_day,original_map.event_day),
      coalesce(t.field_location_hall_id,original_map.hall_id),t.field_location_code))::uuid) end booth_group_id,
  coalesce(private.joined_booth_code(joined_a.normalized_booth_code,joined_a.unit_suffix,
    joined_b.normalized_booth_code,joined_b.unit_suffix),matched.normalized_booth_code,t.field_location_code,original.normalized_booth_code) booth_code,
  j.id joined_booth_id,
  case when j.id is not null then array[j.booth_a_id,j.booth_b_id] end joined_booth_ids,
  case when j.id is not null then array[joined_a.normalized_booth_code,joined_b.normalized_booth_code] end joined_booth_codes
from public.booth_tasks t
join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
cross join lateral (
  select b.id,b.normalized_booth_code,b.event_map_id from public.event_booths b
  where (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id) offset 0
) original
cross join lateral (
  select m.id,m.event_day,m.hall_id from public.event_maps m
  where (m.team_id,m.event_id,m.id)=(t.team_id,t.event_id,original.event_map_id) offset 0
) original_map
left join public.event_maps target_map on t.field_location_code is not null
  and (target_map.team_id,target_map.event_id,target_map.hall_id)=(t.team_id,t.event_id,coalesce(t.field_location_hall_id,original_map.hall_id))
  and target_map.event_day is not distinct from coalesce(t.field_location_day,original_map.event_day)
left join lateral (
  select b.id,b.normalized_booth_code from public.event_booths b
  where t.field_location_code is not null and target_map.id is not null
    and (b.team_id,b.event_id,b.event_map_id)=(t.team_id,t.event_id,target_map.id)
    and b.normalized_booth_code=coalesce(private.demand_booth_code(t.field_location_code,target_map.numbering_rules),t.field_location_code)
  offset 0
) matched on true
left join private.task_joined_booths j on (j.team_id,j.event_id,j.id,j.event_map_id)=(t.team_id,t.event_id,
  case when t.field_location_code is null then r.joined_booth_id else t.field_joined_booth_id end,
  case when t.field_location_code is null then original_map.id else target_map.id end)
left join public.event_booths joined_a on (joined_a.team_id,joined_a.event_id,joined_a.id)=(j.team_id,j.event_id,j.booth_a_id)
left join public.event_booths joined_b on (joined_b.team_id,joined_b.event_id,joined_b.id)=(j.team_id,j.event_id,j.booth_b_id);

-- Each physical ID is fetched at most once from the candidate set. OFFSET 0
-- keeps the parameterized lookup even when statistics favor a whole-event join.
-- Portal rows have their own whitelist: never expose notes, paths or fallback prices.
create function private.catalog_booth_metadata(
  p_team uuid, p_event uuid, p_maps uuid[], p_portal boolean, p_prices boolean, p_point uuid
) returns table(map_id uuid, booth_id uuid, payload jsonb)
language sql stable security invoker set search_path = '' as $$
  with pairs as materialized (
    select j.* from private.task_joined_booths j
    where (j.team_id,j.event_id)=(p_team,p_event) and j.event_map_id=any(p_maps)
      and (p_point is null or p_point in (j.booth_a_id,j.booth_b_id))
  ), candidate_tasks as materialized (
    -- Direct tasks are anchored on a physical ID (half A for a pair).
    -- Relocations may inherit the original location, so resolve those in the view.
    select t.id from public.booth_tasks t
    where (t.team_id,t.event_id)=(p_team,p_event) and t.archived_at is null and p_point is null
    union all
    select t.id from (select p_point id union select booth_a_id from pairs) anchors
    join public.booth_tasks t on (t.team_id,t.event_id,t.event_booth_id)=(p_team,p_event,anchors.id)
    where t.archived_at is null and t.field_location_code is null and p_point is not null
    union all
    select t.id from public.booth_tasks t
    where (t.team_id,t.event_id)=(p_team,p_event) and t.archived_at is null
      and t.field_location_code is not null and p_point is not null
  ), locations as materialized (
    select l.booth_group_id,l.task_id,l.source_request_id from candidate_tasks k
    cross join lateral (
      select booth_group_id,task_id,source_request_id from private.field_task_locations
      where (team_id,event_id,task_id)=(p_team,p_event,k.id) offset 0
    ) l
    where p_point is null or l.booth_group_id=p_point or l.booth_group_id in (select id from pairs)
  ), occupied as materialized (
    select distinct booth_group_id from locations
  ), tasks as materialized (
    -- Same normalization, tie-break and price consensus as event_booth_existing_products,
    -- restricted to the task IDs above so a point read never builds an event-wide preset list.
    select l.booth_group_id,l.task_id,private.normalize_product_name(d.item_name) norm_name,
      private.trim_product_name(d.item_name) trimmed_name,case when d.has_reference_price then d.reference_unit_price_minor
        when not p_portal and r.customer_demand_id is null then d.max_unit_price_minor end price
    from locations l
    join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(p_team,p_event,l.source_request_id)
    join public.source_requests r on r.id=d.id
  ), names as (
    select distinct on (booth_group_id, norm_name) booth_group_id, norm_name, trimmed_name canonical_name
    from tasks group by booth_group_id, norm_name, trimmed_name
    order by booth_group_id, norm_name, count(*) desc, min(task_id::text) collate "C" asc, trimmed_name collate "C" asc
  ), counts as (
    select t.booth_group_id, n.canonical_name, count(*) usage_count,
      case when p_prices and count(distinct t.price) filter (where t.price is not null)=1 then min(t.price) end consensus_price,
      p_prices and count(distinct t.price) filter (where t.price is not null)>1 price_conflict
    from tasks t join names n using (booth_group_id, norm_name)
    group by t.booth_group_id, t.norm_name, n.canonical_name
  ), products as materialized (
    select p.booth_group_id,jsonb_agg(jsonb_build_object('name',p.canonical_name,'referenceUnitPriceMinor',p.consensus_price)
      || case when p.price_conflict then '{"priceConflict":true}'::jsonb else '{}'::jsonb end
      order by p.usage_count desc,p.canonical_name collate "C" asc) items
    from counts p group by p.booth_group_id
  ), candidates(id) as materialized (
    select booth_group_id from occupied
    union select booth_group_id from products
    union select booth_a_id from pairs
    union select booth_b_id from pairs
    union select event_booth_id from private.activity_booth_circles where (team_id,event_id)=(p_team,p_event)
    union select event_booth_id from private.booth_task_notes where (team_id,event_id)=(p_team,p_event)
    union select event_booth_id from private.demand_booth_details where (team_id,event_id)=(p_team,p_event)
    union select event_booth_id from private.demand_joined_booth_details where (team_id,event_id)=(p_team,p_event)
    -- Imported images may remain on an archived or relocated task's source.
    union select event_booth_id from public.booth_tasks where (team_id,event_id)=(p_team,p_event)
    union select id from public.event_booths where (team_id,event_id)=(p_team,p_event) and event_map_id=any(p_maps)
      and is_current_unit and (info_url is not null or info_url_cleared)
  ), physical as materialized (
    select b.* from (
      select id from candidates where p_point is null
      union all select p_point where p_point is not null
    ) keys
    cross join lateral (
      select id, event_map_id, info_url, info_url_cleared from public.event_booths
      where (team_id,event_id,id)=(p_team,p_event,keys.id) and is_current_unit and event_map_id=any(p_maps)
      offset 0
    ) b
  ), images as materialized (
    select i.event_booth_id,i.joined_booth_id,i.images from private.event_booth_catalog_images(p_team,p_event) i
    where not p_portal and p_point is null
    union all
    select i.* from private.demand_page_catalog_images(p_team,p_event,(
      select coalesce(jsonb_agg(to_jsonb(k)),'[]'::jsonb) from (
        select id mapped_booth_id,null::uuid joined_booth_id from physical
        union all select booth_a_id,id from pairs
      ) k
    )) i where p_portal or p_point is not null
  ), joined as materialized (
    select j.event_map_id,j.booth_a_id,j.booth_b_id,
      jsonb_build_object('id',j.id,
        'code',private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix),
        'boothIds',array[a.id,b.id],'boothCodes',array[a.normalized_booth_code,b.normalized_booth_code],
        'hasTasks',o.booth_group_id is not null,'boothName',c.booth_name,'boothInfoUrl',link.url,
        'existingProducts',coalesce(p.items,'[]'::jsonb))
      || case when p_portal then jsonb_build_object('hasCatalogImages',coalesce(jsonb_array_length(i.images),0)>0)
         else jsonb_build_object('boothURL',link.url,'catalogImages',coalesce(i.images,'[]'::jsonb))
           || case when j.version is not null then jsonb_build_object('note',private.joined_booth_note(j::private.task_joined_booths)) else '{}'::jsonb end
         end as data
    from pairs j
    cross join lateral (
      select id,normalized_booth_code,unit_suffix from public.event_booths
      where (team_id,event_id,id)=(p_team,p_event,j.booth_a_id) offset 0
    ) a
    cross join lateral (
      select id,normalized_booth_code,unit_suffix from public.event_booths
      where (team_id,event_id,id)=(p_team,p_event,j.booth_b_id) offset 0
    ) b
    left join private.demand_joined_booth_details d on (d.team_id,d.event_id,d.joined_booth_id)=(p_team,p_event,j.id)
    left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id,c.joined_booth_id)
      =(p_team,p_event,j.booth_a_id,j.id)
    left join products p on p.booth_group_id=j.id
    left join occupied o on o.booth_group_id=j.id
    left join images i on (i.event_booth_id,i.joined_booth_id)=(j.booth_a_id,j.id)
    cross join lateral (values (private.effective_booth_info_url(j.info_url,j.info_url_cleared,d.booth_url))) link(url)
  ), halves as (
    select event_map_id,booth_a_id id,data from joined union all select event_map_id,booth_b_id,data from joined
  )
  select b.event_map_id,b.id,
    jsonb_build_object('id',b.id,'hasIndependentTasks',o.booth_group_id is not null,
      'boothName',c.booth_name,'boothInfoUrl',link.url,'existingProducts',coalesce(p.items,'[]'::jsonb))
    || case when p_portal then jsonb_build_object('hasCatalogImages',coalesce(jsonb_array_length(i.images),0)>0)
       else jsonb_build_object('boothURL',link.url,'catalogImages',coalesce(i.images,'[]'::jsonb))
         || case when n.version is not null then jsonb_build_object('note',private.task_entry_booth_note(n)) else '{}'::jsonb end
       end
    || case when j.data is not null then jsonb_build_object('joinedBooth',j.data) else '{}'::jsonb end
  from physical b
  left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(p_team,p_event,b.id)
  left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,b.id)
  left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=(p_team,p_event,b.id)
    and c.joined_booth_id is null
  left join products p on p.booth_group_id=b.id
  left join occupied o on o.booth_group_id=b.id
  left join images i on i.event_booth_id=b.id and i.joined_booth_id is null
  left join halves j on (j.event_map_id,j.id)=(b.event_map_id,b.id)
  cross join lateral (values (private.effective_booth_info_url(b.info_url,b.info_url_cleared,d.booth_url))) link(url);
$$;
revoke all on function private.catalog_booth_metadata(uuid,uuid,uuid[],boolean,boolean,uuid)
  from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.task_entry_catalog_sparse(p_team_id uuid, p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
  v_can_manage boolean;
  v_team_member boolean;
  v_event_open boolean;
  v_frozen_days date[];
  v_null_day_frozen boolean;
  v_days jsonb;
  v_halls jsonb;
  v_customers jsonb;
  v_can_add boolean;
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_actor) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  v_can_manage := private.can_manage_event(p_team_id, p_event_id);
  v_team_member := exists(select 1 from public.team_members member
    where (member.team_id, member.user_id) = (p_team_id, v_actor)
      and member.membership_kind = 'member' and member.status = 'active');
  v_event_open := exists(select 1 from public.events e
      where (e.team_id, e.id) = (p_team_id, p_event_id) and e.status in ('draft', 'prepared', 'active'))
    and not exists(select 1 from public.settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized');
  select coalesce(array_agg(distinct v.day) filter (where v.day is not null), '{}'::date[]),
    coalesce(bool_or(v.day is null), false)
  into v_frozen_days, v_null_day_frozen
  from private.field_settlement_versions v
  where (v.team_id, v.event_id) = (p_team_id, p_event_id);

  select coalesce(jsonb_agg(d.day order by d.day), '[]'::jsonb) into v_days
  from public.event_days d
  where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and (v_full or d.day = any(v_allowed_days));
  if v_days = '[]'::jsonb and v_full
    and not exists(select 1 from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id)) then
    v_days := '[null]'::jsonb;
  end if;

  with locations as (
    select c.event_day, c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
    union
    select m.event_day, m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (p_team_id, p_event_id)
  ), halls as materialized (
    select l.event_day, h.id, h.name, v.id as venue_id, v.name as venue_name,
      m.id as map_id, m.numbering_rules, m.template_version_id, coalesce(m.published_booth_count, 0) as booth_count,
      (v_event_open and not case when l.event_day is null then v_null_day_frozen
        else coalesce(l.event_day = any(v_frozen_days), false) end) as day_open
    from locations l
    join public.halls h on (h.team_id, h.id) = (p_team_id, l.hall_id)
    join public.venues v on (v.team_id, v.id) = (p_team_id, h.venue_id)
    left join public.event_maps m on (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id)
      and m.event_day is not distinct from l.event_day
    where h.archived_at is null and v.archived_at is null
      and (v_full or l.event_day = any(v_allowed_days))
  ), booths_by_map as (
    select map_id, jsonb_agg(payload order by booth_id) as items
    from private.catalog_booth_metadata(p_team_id,p_event_id,
      array(select map_id from halls where map_id is not null),false,true,null)
    group by map_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id, 'day', h.event_day, 'name', h.name,
      'venueId', h.venue_id, 'venueName', h.venue_name, 'mapId', h.map_id, 'numbering', h.numbering_rules,
      'canAdd', v_can_manage and h.booth_count > 0 and h.day_open,
      'templateVersionId', h.template_version_id, 'boothCount', h.booth_count,
      'activeBooths', coalesce(booths.items, '[]'::jsonb)
    ) order by h.event_day, h.venue_name, h.name, h.id), '[]'::jsonb),
    v_can_manage and coalesce(bool_or(h.booth_count > 0 and h.day_open), false)
  into v_halls, v_can_add
  from halls h
  left join booths_by_map booths on booths.map_id = h.map_id;

  if v_team_member and v_can_manage then
    select coalesce(jsonb_agg(c.name order by c.name), '[]'::jsonb) into v_customers from (
      select distinct private.task_entry_customer_name(c.display_name) as name
      from private.demand_customers c
      where c.team_id = p_team_id
    ) c where c.name <> '';
  else
    select coalesce(jsonb_agg(c.name order by c.name), '[]'::jsonb) into v_customers from (
      select distinct private.task_entry_customer_name(c.display_name) as name
      from public.booth_tasks t
      join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      join private.task_booth_effective_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
      join private.demand_customers c on (c.team_id, c.id) = (p_team_id, r.customer_id)
      where (t.team_id, t.event_id) = (p_team_id, p_event_id)
        and t.archived_at is null
        and (v_full or coalesce(t.field_location_day, orig_m.event_day) = any(v_allowed_days))
    ) c where c.name <> '';
  end if;
  return jsonb_build_object('days', v_days, 'halls', v_halls, 'customers', v_customers, 'canAdd', v_can_add);
end;
$function$;

-- Resolve a joined target to half A. A physical target (including B) stays put.
-- All reads, including the field revision, share the same stable statement snapshot.
create function public.task_entry_booth_meta(p_team_id uuid, p_event_id uuid, p_booth_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_full boolean; v_days date[]; v_target record; v_meta jsonb;
begin
  select has_full,allowed_days into v_full,v_days
  from private.event_user_day_scope(p_team_id,p_event_id,private.member_actor());
  if not coalesce(v_full,false) and coalesce(cardinality(v_days),0)=0 then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  select b.id,b.normalized_booth_code,b.unit_prefix,b.unit_number,b.unit_suffix,b.cell_key,
    m.id map_id,m.event_day,e.last_revision into v_target
  from (
    select * from public.event_booths
    where (team_id,event_id)=(p_team_id,p_event_id) and is_current_unit
      and id=coalesce((select booth_a_id from private.task_joined_booths
        where (team_id,event_id,id)=(p_team_id,p_event_id,p_booth_id)),p_booth_id)
    offset 0
  ) b
  join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
  join public.events e on (e.team_id,e.id)=(m.team_id,m.event_id)
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
  where v_full or m.event_day=any(v_days);
  if not found then raise exception 'Booth is unavailable.' using errcode='42501'; end if;
  select payload into strict v_meta from private.catalog_booth_metadata(
    p_team_id,p_event_id,array[v_target.map_id],false,true,v_target.id);
  return jsonb_build_object('revision',v_target.last_revision::text,'mapId',v_target.map_id,'day',v_target.event_day,
    'booth',v_meta||jsonb_build_object('code',v_target.normalized_booth_code,'prefix',v_target.unit_prefix,
      'number',v_target.unit_number,'suffix',v_target.unit_suffix,'cellId',v_target.cell_key));
end;
$$;

-- Only the full path visits empty units. The sparse path shares exactly the
-- same whitelist and day-open calculation. Empty halls retain their legacy shape.
create function private.customer_portal_catalog_mode(
  p_team uuid, p_event uuid, p_days jsonb, p_include_prices boolean, p_sparse boolean
) returns jsonb language sql stable security invoker set search_path = '' as $$
  with locations as (
    select event_day,hall_id from private.event_map_halls where (team_id,event_id)=(p_team,p_event)
    union select event_day,hall_id from public.event_maps where (team_id,event_id)=(p_team,p_event)
  ), halls as materialized (
    select h.id,h.name,v.name venue,l.event_day,m.id map_id,m.template_version_id,
      coalesce(m.published_booth_count,0) booth_count,
      case when m.id is not null then jsonb_strip_nulls(jsonb_build_object('format',m.numbering_rules->'format',
        'numberWidth',m.numbering_rules->'numberWidth','splitNumbering',m.numbering_rules->'splitNumbering')) end numbering,
      coalesce(m.published_booth_count,0)>0 and private.task_entry_day_open(p_team,p_event,l.event_day) can_add
    from locations l join public.halls h on (h.team_id,h.id)=(p_team,l.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(p_team,h.venue_id) and v.archived_at is null
    left join public.event_maps m on (m.team_id,m.event_id,m.hall_id)=(p_team,p_event,h.id)
      and m.event_day is not distinct from l.event_day
  ), metadata as materialized (
    select * from private.catalog_booth_metadata(p_team,p_event,
      array(select map_id from halls where map_id is not null),true,p_include_prices,null)
  ), by_map as materialized (
    select map_id,jsonb_agg(payload order by booth_id) items from metadata where p_sparse group by map_id
    union all
    select h.map_id,jsonb_agg(
      jsonb_build_object('id',b.id,'code',b.normalized_booth_code,'prefix',b.unit_prefix,'number',b.unit_number,
        'suffix',b.unit_suffix,'cellId',b.cell_key)
      || coalesce(x.payload,'{"hasIndependentTasks":false,"hasCatalogImages":false,"existingProducts":[],"boothName":null,"boothInfoUrl":null}'::jsonb)
      order by b.unit_prefix,b.unit_number,b.unit_suffix,b.id)
    from halls h cross join lateral private.catalog_map_units(p_team,p_event,h.map_id) b
    left join metadata x on (x.map_id,x.booth_id)=(h.map_id,b.id)
    where not p_sparse and h.map_id is not null
    group by h.map_id
  )
  select jsonb_build_object('days',p_days,'canAdd',coalesce(bool_or(h.can_add),false),'halls',coalesce(jsonb_agg(
    jsonb_build_object('id',h.id,'day',h.event_day,'name',h.name,'venueName',h.venue,'mapId',h.map_id,'canAdd',h.can_add)
    || case when h.numbering is null then '{}'::jsonb else jsonb_build_object('numbering',h.numbering) end
    || case when p_sparse then jsonb_build_object('templateVersionId',h.template_version_id,'boothCount',h.booth_count,
         'activeBooths',coalesce(b.items,'[]'::jsonb)) else jsonb_build_object('booths',coalesce(b.items,'[]'::jsonb)) end
    order by h.event_day,h.venue,h.name,h.id),'[]'::jsonb))
  from halls h left join by_map b on b.map_id=h.map_id;
$$;
revoke all on function private.customer_portal_catalog_mode(uuid,uuid,jsonb,boolean,boolean)
  from public,anon,authenticated,service_role;

create or replace function private.customer_portal_catalog_with_prices(
  p_team uuid,p_event uuid,p_days jsonb,p_include_prices boolean
) returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.customer_portal_catalog_mode(p_team,p_event,p_days,p_include_prices,false);
$$;

-- Preserve the access audit, identity, task and policy projections. Remove the
-- original arity before installing the defaulted overload for PostgREST.
drop function if exists public.customer_portal_snapshot(text);
CREATE OR REPLACE FUNCTION public.customer_portal_snapshot(p_token text, p_catalog_mode text default 'full')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve(p_token, false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_allow_realtime boolean; v_cutoff_locked boolean; v_show_quick_presets boolean;
  v_show_event_name boolean := true;
  v_quick_presets jsonb;
  v_write_lock text; v_has_valid_name boolean;
  identity jsonb;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb; v_chat_rooms jsonb;
begin
  if p_catalog_mode is null or p_catalog_mode not in ('full','sparse') then
    raise exception 'Unknown catalog mode.' using errcode='22023';
  end if;
  if v_link.last_accessed_at is null or v_link.last_accessed_at < clock_timestamp() - interval '60 seconds'
    or not exists(select from private.customer_portal_events where link_id = v_link.id and event_kind = 'portal_accessed'
    and occurred_at >= clock_timestamp() - interval '5 minutes') then
    v_link := private.customer_portal_lock_for_access(v_link);
    if v_link.last_accessed_at is null or v_link.last_accessed_at < clock_timestamp() - interval '60 seconds' then
      update private.customer_portal_links set last_accessed_at = clock_timestamp() where id = v_link.id and revoked_at is null;
    end if;
    if not exists(select from private.customer_portal_events where link_id = v_link.id and event_kind = 'portal_accessed'
      and occurred_at >= clock_timestamp() - interval '5 minutes') then
      perform private.customer_portal_audit(v_link, 'portal_accessed', null, '{}');
    end if;
  end if;
  v_policy := private.customer_portal_effective_field_policy(v_link);
  v_notice := private.customer_portal_effective_notice(v_link);
  select * into strict v_event from public.events where (team_id, id) = (v_link.team_id, v_link.event_id);
  if v_link.source_intake_id is not null then
    select coalesce(i.show_event_name, true) into v_show_event_name
    from private.customer_portal_intake_links i
    where (i.team_id, i.event_id, i.id) = (v_link.team_id, v_link.event_id, v_link.source_intake_id);
    v_show_event_name := coalesce(v_show_event_name, true);
  end if;
  identity := private.event_customer_identity_json(v_link.team_id, v_link.event_id, v_link.customer_id);
  v_customer := identity->>'displayName';
  v_closed := v_event.status in ('closed', 'archived');
  v_finalized := exists(select from public.settlement_versions where (team_id, event_id) = (v_link.team_id, v_link.event_id) and status = 'finalized');
  v_allow_realtime := private.customer_portal_effective_allow_realtime_import(v_link);
  v_cutoff_locked := private.customer_portal_effective_cutoff_locked(v_link);
  v_show_quick_presets := private.customer_portal_effective_show_product_quick_presets(v_link);
  v_write_lock := case
    when v_closed then 'event_closed'
    when v_finalized then 'event_finalized'
    when v_cutoff_locked then 'cutoff_locked'
    when v_event.status in ('active', 'settling') and not v_allow_realtime then 'realtime_import_disabled'
  end;
  v_has_valid_name := private.customer_portal_valid_customer_name(v_customer) is not null;
  v_edit := v_link.access_mode = 'editable' and v_write_lock is null;
  v_quick_presets := case when v_edit and v_show_quick_presets
    then private.team_product_quick_presets_public_json(v_link.team_id)
    else '[]'::jsonb
  end;
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_days from public.event_days where (team_id, event_id) = (v_link.team_id, v_link.event_id);
  v_catalog_days := case when v_days = '[]'::jsonb then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id, v_link.event_id, day::date);

  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId', r.id, 'kind', r.kind, 'eventDay', r.event_day, 'venueId', r.venue_id,
    'label', coalesce(r.custom_name, case r.kind when 'main' then '主聊天室' when 'day' then '当天聊天室' else v.name end),
    'permission', cp.permission,
    'canSend', (cp.permission = 'write' and v_has_valid_name and not v_closed)
  ) order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id), '[]'::jsonb)
  into v_chat_rooms
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id, r.event_id, r.id) = (v_link.team_id, v_link.event_id, cp.room_id)
  left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id);

  with customer_items as materialized (
    select t, r, q.item_name, q.quantity_requested, q.reference_unit_price_minor, q.max_unit_price_minor, q.priority, q.note
    from public.booth_tasks t join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id, q.event_id, q.id) = (r.team_id, r.event_id, r.id)
    where (t.team_id, t.event_id, q.customer_id) = (v_link.team_id, v_link.event_id, v_link.customer_id) and t.archived_at is null
  ), customer_tasks as materialized (
    select item.*,loc.l from customer_items item
    cross join lateral (
      select l from private.field_task_locations l
      where (l.team_id,l.event_id,l.task_id)=(v_link.team_id,v_link.event_id,(item.t).id) offset 0
    ) loc
  ), settled_days as (
    select distinct (ct.l).event_day from customer_tasks ct
  ), settled_heads as materialized (
    select d.event_day, h.lines, h.created_at from settled_days d
    cross join lateral private.field_settlement_head(v_link.team_id, v_link.event_id, d.event_day) h
  ), settled_lines as materialized (
    select h.event_day, h.created_at, (line->>'taskId')::uuid task_id, (line->>'requestId')::uuid request_id, line
    from settled_heads h cross join lateral jsonb_array_elements(h.lines) as entries(line)
    where not (line ?| array['boothExpenseId', 'unallocatedItemId'])
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId', (ct.t).id, 'taskVersion', (ct.t).version::text, 'requestId', (ct.r).id, 'eventBoothId', (ct.l).booth_group_id, 'eventMapId', coalesce((ct.l).map_id::text, ''),
    'boothIsMapped', (ct.l).mapped_booth_id is not null, 'eventDay', (ct.l).event_day, 'venueName', v.name, 'hallName', h.name,
    'boothCode', (ct.l).booth_code, 'boothName', c.booth_name, 'boothInfoUrl', case when (ct.l).mapped_booth_id is not null then
      private.booth_group_info_url((ct.l).team_id, (ct.l).event_id, (ct.l).booth_group_id) end,
    'sourceType', (ct.r).source_type, 'externalOrderId', (ct.r).external_order_id, 'externalItemId', (ct.r).external_item_id,
    'itemName', ct.item_name, 'quantityRequested', ct.quantity_requested, 'unitLabel', coalesce((ct.r).unit_label, '件'),
    'referenceUnitPriceMinor', ct.reference_unit_price_minor, 'maxUnitPriceMinor', ct.max_unit_price_minor, 'priority', ct.priority, 'note', ct.note,
    'demandImages', private.customer_portal_task_demand_images(ct.t, v_link),
    'externalImages', private.customer_portal_images(ct.t, ct.r, ct.l), 'executionStatus', (ct.t).execution_status,
    'resultStatus', case when sl.line is not null then sl.line->>'resultStatus' else (ct.t).result_status end, 'provisional', (ct.t).provisional_result,
    'purchase', case when sl.line is not null then jsonb_build_object('quantity', (sl.line->>'quantity')::integer,
      'unitPriceMinor', (sl.line->>'unitPriceMinor')::bigint, 'amountMinor', (sl.line->>'actualMinor')::bigint,
      'resultStatus', sl.line->>'resultStatus', 'recordedAt', coalesce(p.recorded_at, (sl.line->>'boughtAt')::timestamptz, sl.created_at))
    when p.id is not null then jsonb_build_object('quantity', coalesce(x.quantity, p.quantity),
      'unitPriceMinor', case when x.revision is not null then x.unit_price_minor else p.unit_price_minor end,
      'amountMinor', case when x.revision is not null then x.amount_minor else p.amount_minor end,
      'resultStatus', coalesce(x.result_status, p.result_status), 'recordedAt', p.recorded_at) end,
    'pendingAllocation', exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts b on b.id = m.receipt_id
      where (b.team_id, b.event_id, m.task_id) = ((ct.t).team_id, (ct.t).event_id, (ct.t).id) and m.active and m.quantity is null),
    'settlementFrozen', private.field_settlement_day_frozen((ct.t).team_id, (ct.t).event_id, (ct.l).event_day),
    'settlementLocationLocked', private.field_settlement_pending_arrival((ct.t).team_id, (ct.t).event_id, (ct.t).id, (ct.l).event_day),
    'locked', reason.value is not null, 'lockReason', reason.value,
    'priorityLocked', reason.value is not null or ((ct.r).customer_demand_id is not null
      and private.customer_portal_demand_priority_locked(v_link, (ct.r).customer_demand_id)))
    || case when (ct.l).joined_booth_id is null then '{}'::jsonb else jsonb_build_object('joinedBoothIds', (ct.l).joined_booth_ids,
      'joinedBoothCodes', (ct.l).joined_booth_codes) end order by (ct.l).event_day, h.name, (ct.l).booth_code, (ct.t).id), '[]'::jsonb) into v_tasks
  from customer_tasks ct
  join public.halls h on (h.team_id, h.id) = ((ct.l).team_id, (ct.l).hall_id) join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
  left join private.activity_booth_circles c on (c.team_id, c.event_id, c.event_booth_id) = ((ct.l).team_id, (ct.l).event_id, (ct.l).mapped_booth_id)
    and c.joined_booth_id is not distinct from (ct.l).joined_booth_id
  left join private.field_latest_purchases(v_link.team_id, v_link.event_id) p on p.task_id = (ct.t).id
  left join settled_lines sl on sl.event_day is not distinct from (ct.l).event_day and sl.task_id = (ct.t).id and sl.request_id = (ct.r).id
  left join lateral (select e.* from private.field_reconciliation_entries e where
    (e.team_id, e.event_id, e.task_id, e.purchase_record_id) = ((ct.t).team_id, (ct.t).event_id, (ct.t).id, p.id) and e.action = 'confirm'
    order by e.revision desc limit 1) x on true
  cross join lateral (select private.customer_portal_task_lock_reason((ct.t).team_id, (ct.t).event_id, ct.t, (ct.l).event_day) value) reason;

  return jsonb_build_object(
    'portal', jsonb_build_object(
      'chatImagesSupported', true,
      'linkId', v_link.id,
      'showEventName', v_show_event_name,
      'eventName', case when v_show_event_name then v_event.name else '' end,
      'eventStatus', case when v_event.status = 'settling' then 'active' else v_event.status end,
      'identity', identity || jsonb_build_object(
        'canEditIdentity', not v_closed and not v_finalized
          and not private.event_customer_has_frozen_tasks(v_link.team_id, v_link.event_id, v_link.customer_id)
      ),
      'recoveryPin', jsonb_build_object(
        'enabled', v_link.recovery_pin_hash is not null,
        'updatedAt', v_link.recovery_pin_updated_at,
        'locked', v_link.recovery_pin_locked_at is not null,
        'fromPublicIntake', v_link.source_intake_id is not null
      ),
      'eventClosed', v_closed,
      'eventFinalized', v_finalized,
      'customerName', v_customer,
      'accessMode', v_link.access_mode,
      'effectiveCanEdit', v_edit,
      'allowRealtimeImport', v_allow_realtime,
      'cutoffLocked', v_cutoff_locked,
      'showProductQuickPresets', v_show_quick_presets,
      'productQuickPresets', v_quick_presets,
      'writeLockReason', v_write_lock,
      'hasValidCustomerName', v_has_valid_name,
      'chatRooms', v_chat_rooms,
      'priorityMode', v_event.priority_mode,
      'allowedPriorities', private.customer_portal_effective_allowed_priorities(v_event.priority_mode, v_policy),
      'fieldPolicy', v_policy,
      'notice', v_notice,
      'expiresAt', v_link.expires_at,
      'tokenHint', v_link.token_hint,
      'revision', v_event.last_revision::text,
      'days', v_days,
      'frozenDays', v_frozen
    ),
    'tasks', v_tasks,
    'catalog', case when v_edit and coalesce((v_policy->>'allowAdd')::boolean, true) then
      private.customer_portal_catalog_mode(
        v_link.team_id, v_link.event_id, v_catalog_days,
        coalesce((v_policy->>'referenceUnitPriceMinor') is distinct from 'hidden', true), p_catalog_mode='sparse'
      ) end
  );
end $function$;

revoke all on function public.get_event_map_booth_dictionary(uuid,uuid,uuid[]),
  public.task_entry_catalog_sparse(uuid,uuid), public.task_entry_booth_meta(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.get_event_map_booth_dictionary(uuid,uuid,uuid[]),
  public.task_entry_catalog_sparse(uuid,uuid), public.task_entry_booth_meta(uuid,uuid,uuid)
  to authenticated;
revoke all on function public.customer_portal_map_booth_dictionary(text,uuid[]),
  public.customer_portal_snapshot(text,text) from public,anon,authenticated,service_role;
grant execute on function public.customer_portal_map_booth_dictionary(text,uuid[]),
  public.customer_portal_snapshot(text,text) to anon,authenticated;

-- A custom GUC alone is user-settable. Only trust it for the two direct
-- publishing statements, outside any nested DML performed by a trigger.
CREATE OR REPLACE FUNCTION private.validate_booth_snapshot_batch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_mismatch_count bigint;
  v_context text;
begin
  if current_setting('sokubuy.skip_booth_snapshot_validation', true) = 'on' and pg_trigger_depth() = 1 then
    get diagnostics v_context = pg_context;
    if v_context ~ 'PL/pgSQL function private\.(apply_activity_map_for_day_impl|replace_event_map)\(' then
      return null;
    end if;
  end if;
  with scopes as materialized (
    select distinct team_id,event_id,event_map_id from inserted_booths
  ), units as materialized (
    select s.team_id,s.event_id,s.event_map_id,
      u->>'cellId' as cell_key,u->>'suffix' as suffix,
      u->>'code' as code,u->'hitArea' as geometry
    from scopes s join public.event_maps m
      on (m.team_id,m.event_id,m.id)=(s.team_id,s.event_id,s.event_map_id)
    cross join lateral jsonb_array_elements(m.template_snapshot->'units') u
  )
  select count(*) into v_mismatch_count
  from inserted_booths b
  left join units u
    on u.team_id=b.team_id and u.event_id=b.event_id and u.event_map_id=b.event_map_id
    and u.cell_key=b.cell_key and u.suffix=b.unit_suffix
    and u.code=b.normalized_booth_code and u.geometry=b.geometry
  where u.event_map_id is null;
  if v_mismatch_count > 0 then
    raise exception 'booth must exactly match a published snapshot unit' using errcode='23514';
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.validate_booth_snapshot_update_batch()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_mismatch_count bigint;
  v_context text;
begin
  if current_setting('sokubuy.skip_booth_snapshot_validation', true) = 'on' and pg_trigger_depth() = 1 then
    get diagnostics v_context = pg_context;
    if v_context ~ 'PL/pgSQL function private\.(replace_event_map)\(' then
      return null;
    end if;
  end if;
  -- Pure info_url/info_url_cleared updates do not alter published booth identity or geometry.
  with changed as materialized (
    select n.team_id,n.event_id,n.event_map_id,
      n.cell_key,n.unit_suffix,n.normalized_booth_code,n.geometry
    from inserted_booths n
    left join old_booths o on o.id=n.id
    where o.id is null
      or (n.team_id,n.event_id,n.event_map_id,n.cell_key,n.unit_suffix,n.normalized_booth_code,n.geometry)
        is distinct from (o.team_id,o.event_id,o.event_map_id,o.cell_key,o.unit_suffix,o.normalized_booth_code,o.geometry)
      or (n.info_url,n.info_url_cleared) is not distinct from (o.info_url,o.info_url_cleared)
  ), scopes as materialized (
    select distinct team_id,event_id,event_map_id from changed
  ), units as materialized (
    select s.team_id,s.event_id,s.event_map_id,
      u->>'cellId' as cell_key,u->>'suffix' as suffix,
      u->>'code' as code,u->'hitArea' as geometry
    from scopes s join public.event_maps m
      on (m.team_id,m.event_id,m.id)=(s.team_id,s.event_id,s.event_map_id)
    cross join lateral jsonb_array_elements(m.template_snapshot->'units') u
  )
  select count(*) into v_mismatch_count
  from changed b
  left join units u
    on u.team_id=b.team_id and u.event_id=b.event_id and u.event_map_id=b.event_map_id
    and u.cell_key=b.cell_key and u.suffix=b.unit_suffix
    and u.code=b.normalized_booth_code and u.geometry=b.geometry
  where u.event_map_id is null;
  if v_mismatch_count > 0 then
    raise exception 'booth must exactly match a published snapshot unit' using errcode='23514';
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.apply_activity_map_for_day(p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_source_id uuid, p_source_revision integer, p_expected_configuration_revision integer, p_operation_id uuid, p_event_day date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  set local statement_timeout = '25s';
  return private.apply_activity_map_for_day_impl(p_team_id,p_event_id,p_hall_id,p_source_id,p_source_revision,
    p_expected_configuration_revision,p_operation_id,p_event_day,false);
end;
$function$;

CREATE OR REPLACE FUNCTION private.apply_activity_map_copy_for_day(p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_source_id uuid, p_source_revision integer, p_expected_configuration_revision integer, p_operation_id uuid, p_event_day date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  set local statement_timeout = '25s';
  return private.apply_activity_map_for_day_impl(p_team_id,p_event_id,p_hall_id,p_source_id,p_source_revision,
    p_expected_configuration_revision,p_operation_id,p_event_day,true);
end;
$function$;

-- Linked halls with an explicitly pinned replacement source still follow
-- the legacy version and event-image contract. Detached activity drafts and
-- unlinked library copies retain the Copy & Detach publication behavior.
create function private.uses_pinned_map_source(p_map public.event_maps, p_template_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists(
    select from private.event_map_halls c
    join private.activity_map_templates p on (p.team_id,p.event_id)=(c.team_id,c.event_id)
    where (c.team_id,c.event_id,c.hall_id)=(p_map.team_id,p_map.event_id,p_map.hall_id)
      and c.event_day is not distinct from p_map.event_day and c.applied_template_id is not null
      -- Applying the original source also auto-pins it. That alone must
      -- not prevent a later revision of the same source from replacing it.
      and p.template_id=p_template_id and c.applied_template_id<>p_template_id
  );
$$;
revoke all on function private.uses_pinned_map_source(public.event_maps,uuid) from public,anon,authenticated,service_role;

create or replace function private.event_map_replacement_source(
  p_map public.event_maps,p_template_id uuid,p_template_revision integer
) returns private.map_draft_versions language plpgsql stable security invoker set search_path = '' as $$
declare v_source private.map_draft_versions%rowtype;
begin
  if private.uses_pinned_map_source(p_map,p_template_id) and not exists(
    select from private.activity_map_templates p
    where (p.team_id,p.event_id,p.template_id,p.template_revision)
      =(p_map.team_id,p_map.event_id,p_template_id,p_template_revision) and p.removed_at is null
  ) then
    raise exception 'Choose a pinned template revision for this hall.' using errcode='23503';
  end if;
  select v.* into v_source from private.map_drafts d join private.map_draft_versions v
    on (v.team_id,v.draft_id)=(d.team_id,d.id)
    where (d.team_id,d.id)=(p_map.team_id,p_template_id) and d.archived_at is null
      and (d.event_id is null or (d.event_id=p_map.event_id and d.event_day is not distinct from p_map.event_day))
      and v.revision=p_template_revision and v.hall_id=p_map.hall_id;
  if not found then raise exception 'Choose an available template revision for this hall and day.' using errcode='23503'; end if;
  return v_source;
end;
$$;

CREATE OR REPLACE FUNCTION private.preview_event_map_replacement(p_team_id uuid, p_event_id uuid, p_map_id uuid, p_template_id uuid, p_template_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_map public.event_maps%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_plan jsonb;
begin
  set local statement_timeout = '25s';
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'write') then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_map from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id);
  if not found then raise exception 'The published map is unavailable.' using errcode='23503'; end if;
  v_source := private.event_map_replacement_source(v_map,p_template_id,p_template_revision);
  v_plan := private.event_map_replacement_plan(v_map,
    private.derive_event_map_units(v_source.file->'cells',v_source.file->'numbering'),v_source.file->'numbering');
  return (v_plan-'bindings') || jsonb_build_object('template_version_id',v_map.template_version_id);
end;
$function$;

CREATE OR REPLACE FUNCTION private.replace_event_map(p_team_id uuid, p_event_id uuid, p_map_id uuid, p_expected_version_id uuid, p_template_id uuid, p_template_revision integer, p_operation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid;
  v_command constant text := 'replace_event_map';
  v_receipt public.operation_receipts%rowtype;
  v_map public.event_maps%rowtype;
  v_version public.template_versions%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_name text;
  v_event_path text;
  v_source_draft private.map_drafts%rowtype;
  v_configuration private.event_map_halls%rowtype;
  v_copy private.map_draft_versions%rowtype;
  v_location jsonb;
  v_effective_id uuid;
  v_effective_revision integer;
  v_now timestamptz := clock_timestamp();
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_zoom_rule jsonb;
  v_label_style jsonb;
  v_units jsonb;
  v_plan jsonb;
  v_bindings jsonb;
  v_payload_hash text;
  v_content_hash text;
  v_version_id uuid;
  v_revision bigint;
  v_result jsonb;
begin
  set local statement_timeout = '25s';
  if p_event_id is null or p_map_id is null or p_expected_version_id is null or p_template_id is null
    or p_template_revision is null or p_operation_id is null then
    raise exception 'The map, expected version, template and operation are required.' using errcode = '22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id, p_event_id, 'write');
  v_payload_hash := encode(sha256(convert_to(jsonb_build_array(
    p_map_id, p_expected_version_id, p_template_id, p_template_revision)::text, 'UTF8')), 'hex');
  select * into v_receipt from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_receipt.actor_id, v_receipt.command_type, v_receipt.payload_hash) is distinct from (v_actor, v_command, v_payload_hash) then
      raise exception 'The operation ID was used with different content.' using errcode = '22023';
    end if;
    return v_receipt.response;
  end if;
  if not exists (select 1 from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id)
    and e.status in ('draft', 'prepared', 'active')) then
    raise exception 'The activity no longer accepts maps.' using errcode = '42501';
  end if;
  select * into v_map from public.event_maps m where (m.team_id, m.event_id, m.id) = (p_team_id, p_event_id, p_map_id) for update;
  if not found then raise exception 'The published map is unavailable.' using errcode = '23503'; end if;
  if v_map.template_version_id <> p_expected_version_id then
    raise exception 'The published map changed. Preview again.' using errcode = 'PT409';
  end if;
  select * into v_source_draft from private.map_drafts d where (d.team_id, d.id) = (p_team_id, p_template_id)
    and d.archived_at is null for share;
  if not found then raise exception 'The selected template is unavailable.' using errcode = '23503'; end if;
  v_source := private.event_map_replacement_source(v_map, p_template_id, p_template_revision);
  v_name := btrim(v_source.file->>'name');
  v_cells := v_source.file->'cells';
  v_rules := v_source.file->'numbering';
  v_groups := coalesce(v_source.file->'groups', '[]'::jsonb);
  v_background := coalesce(v_source.file->'background', '{}'::jsonb);
  v_zoom_rule := v_source.file->'zoomRule';
  v_label_style := v_source.file->'labelStyle';
  v_units := private.derive_event_map_units(v_cells, v_rules);
  perform private.validate_event_map_groups(v_cells, v_groups);
  v_plan := private.event_map_replacement_plan(v_map, v_units, v_rules);
  if v_plan->'blocked' <> '[]'::jsonb then
    raise exception 'Existing requests cannot be uniquely matched to the replacement map.' using errcode = '23514';
  end if;
  if v_source.image_hash is not null then
    v_event_path := p_team_id::text || '/' || p_event_id::text || '/' || p_operation_id::text;
    if private.map_library_image_available('stallrun-event-maps', v_event_path, v_actor) then
      v_background := v_background || jsonb_build_object('path', v_event_path);
    elsif not private.uses_pinned_map_source(v_map,p_template_id)
      and private.map_asset_image_matches(v_source.image_path, p_team_id, v_source_draft.event_id, v_source.image_hash)
      and private.map_library_image_available('stallrun-map-drafts', v_source.image_path) then
      v_background := v_background || jsonb_build_object('bucket', 'stallrun-map-drafts', 'path', v_source.image_path);
    else
      raise exception 'The map image has not been uploaded.' using errcode = '23503';
    end if;
  end if;
  insert into private.event_map_halls(team_id, event_id, hall_id, event_day, updated_by)
    values (p_team_id, p_event_id, v_map.hall_id, v_map.event_day, v_actor) on conflict do nothing;
  select * into strict v_configuration from private.event_map_halls c
    where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, v_map.hall_id)
      and c.event_day is not distinct from v_map.event_day for update;
  if v_configuration.revision >= 2147483647 then raise exception 'The hall revision limit was reached.' using errcode = 'PT409'; end if;
  v_location := private.map_library_hall_location(p_team_id, v_map.hall_id, false);
  if v_source_draft.event_id is null then
    v_copy := private.copy_activity_map_version_impl(p_team_id, p_event_id, v_map.hall_id, v_map.event_day, v_configuration.draft_id,
      v_source.file, v_location, v_source.image_hash, v_source.image_path, p_operation_id, v_actor, v_now, true);
    v_effective_id := v_copy.draft_id;
    v_effective_revision := v_copy.revision;
  else
    v_effective_id := p_template_id;
    v_effective_revision := p_template_revision;
    if v_source_draft.source_template_id is not null then
      update private.map_drafts set source_template_id = null, source_template_revision = null, source_applied_at = null
        where (team_id, id) = (p_team_id, p_template_id);
    end if;
  end if;
  select * into strict v_version from public.template_versions v where (v.team_id, v.id) = (p_team_id, v_map.template_version_id);
  v_content_hash := encode(sha256(convert_to(private.event_map_snapshot_json(1, v_cells, v_units, v_rules, v_background, v_groups, v_zoom_rule, v_label_style)::text, 'UTF8')), 'hex');
  insert into public.template_versions(team_id, template_id, version, status, cells, units, rules, background, groups, zoom_rule, label_style, content_hash, published_at)
    values (p_team_id, v_version.template_id,
      (select max(v.version) + 1 from public.template_versions v where (v.team_id, v.template_id) = (p_team_id, v_version.template_id)),
      'published', v_cells, v_units, v_rules, v_background, v_groups, v_zoom_rule, v_label_style, v_content_hash, now()) returning id into v_version_id;
  update private.event_map_halls c set draft_id = v_effective_id, published_draft_revision = v_effective_revision,
    published_version_id = v_version_id, applied_template_id = null, applied_template_revision = null, applied_template_at = null,
    revision = c.revision + 1, updated_at = v_now, updated_by = v_actor
    where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, v_map.hall_id)
      and c.event_day is not distinct from v_map.event_day;
  insert into private.event_map_replacements(team_id, event_id, map_id, previous_version_id, replacement_version_id,
      source_template_id, source_template_revision, previous_map, previous_booths, replaced_by)
    select p_team_id, p_event_id, v_map.id, v_map.template_version_id, v_version_id, v_effective_id, v_effective_revision,
      to_jsonb(v_map), coalesce(jsonb_agg(to_jsonb(b) order by b.normalized_booth_code), '[]'::jsonb), v_actor
    from public.event_booths b where (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, v_map.id);
  perform set_config('stallrun.map_replacement', v_version_id::text, true);
  update public.event_maps m set template_version_id = v_version_id, name = v_name where m.id = v_map.id;

  set constraints public.event_booths_map_code_key, public.event_booths_map_cell_suffix_key deferred;
  v_bindings := v_plan->'bindings';
  -- DML CTEs share a snapshot. Bound, obsolete and new rows are disjoint,
  -- and the existing deferred uniqueness checks cover swaps of cells/codes.
  perform set_config('sokubuy.skip_booth_snapshot_validation', 'on', true);
  with bound_map as materialized (
    select key as code, value::uuid as booth_id from jsonb_each_text(v_bindings)
  ), units as materialized (
    select bm.booth_id, u.val->>'cellId' as cell_key, u.val->>'suffix' as unit_suffix,
      u.val->>'code' as code, u.val->'hitArea' as geometry, u.ord::integer as unit_order,
      u.val->>'prefix' as unit_prefix, (u.val->>'number')::bigint as unit_number
    from jsonb_array_elements(v_units) with ordinality as u(val, ord)
    left join bound_map bm on bm.code = u.val->>'code'
  ), obsolete as (
    delete from public.event_booths b
    where (b.team_id,b.event_id,b.event_map_id) = (p_team_id,p_event_id,v_map.id)
      and not exists(select from bound_map bm where bm.booth_id=b.id)
  ), rebound as (
    update public.event_booths b
    set cell_key = u.cell_key, unit_suffix = u.unit_suffix, normalized_booth_code = u.code,
      geometry = u.geometry, is_current_unit = true, unit_order = u.unit_order,
      unit_prefix = u.unit_prefix, unit_number = u.unit_number
    from units u
    where (b.team_id,b.event_id,b.event_map_id,b.id) = (p_team_id,p_event_id,v_map.id,u.booth_id)
      and (b.cell_key,b.unit_suffix,b.normalized_booth_code,b.geometry,b.is_current_unit,b.unit_order,b.unit_prefix,b.unit_number)
        is distinct from (u.cell_key,u.unit_suffix,u.code,u.geometry,true,u.unit_order,u.unit_prefix,u.unit_number)
  )
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry,
    unit_order,unit_prefix,unit_number)
    select p_team_id,p_event_id,v_map.id,cell_key,unit_suffix,code,geometry,unit_order,unit_prefix,unit_number
    from units where booth_id is null;
  perform set_config('sokubuy.skip_booth_snapshot_validation', '', true);
  set constraints public.event_booths_map_code_key, public.event_booths_map_cell_suffix_key immediate;
  perform set_config('stallrun.map_replacement', '', true);

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command,
      jsonb_build_array(jsonb_build_object('entity', 'event_map', 'entityId', v_map.id, 'action', 'upsert')))
    returning revision into v_revision;
  v_result := jsonb_build_object('id', v_map.id, 'hall_id', v_map.hall_id, 'event_day', v_map.event_day,
    'booth_count', jsonb_array_length(v_units), 'revision', v_revision::text, 'draft_id', v_effective_id, 'draft_revision', v_effective_revision);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command, v_payload_hash, 'accepted', v_revision, v_result);
  return v_result;
end;
$function$;

CREATE OR REPLACE FUNCTION private.apply_activity_map_for_day_impl(p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_source_id uuid, p_source_revision integer, p_expected_configuration_revision integer, p_operation_id uuid, p_event_day date, p_detach_team_template boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_command constant text := case when p_detach_team_template then 'apply_activity_map_copy_for_day' else 'apply_activity_map_for_day' end;
  v_existing_command text;
  v_payload jsonb := jsonb_build_object('eventId', p_event_id, 'hallId', p_hall_id, 'sourceId', p_source_id,
    'sourceRevision', p_source_revision, 'expectedConfigurationRevision', p_expected_configuration_revision, 'eventDay', p_event_day);
  v_actor uuid;
  v_day date;
  v_location jsonb;
  v_copy private.map_draft_versions%rowtype;
  v_effective_id uuid;
  v_effective_revision integer;
  v_configuration private.event_map_halls%rowtype;
  v_source_draft private.map_drafts%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_name text;
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_zoom_rule jsonb;
  v_label_style jsonb;
  v_units jsonb;
  v_content_hash text;
  v_template_id uuid;
  v_version_id uuid;
  v_map_id uuid;
  v_revision bigint;
  v_result jsonb;
  v_now timestamptz := clock_timestamp();
begin
  set local statement_timeout = '25s';
  if p_team_id is null or p_event_id is null or p_hall_id is null or p_source_id is null
    or p_source_revision is null or p_source_revision < 1
    or p_expected_configuration_revision is null or p_expected_configuration_revision < 0 then
    raise exception 'Choose a saved map revision and the current activity hall configuration.' using errcode = '22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id, p_event_id, 'write');
  select cr.command_type into v_existing_command from private.map_asset_command_receipts cr
    where (cr.team_id, cr.operation_id) = (p_team_id, p_operation_id)
      and cr.command_type in ('apply_activity_map', 'apply_activity_map_for_day');
  if found then
    return private.map_asset_replay(p_team_id, p_operation_id, v_actor, v_existing_command, v_payload);
  end if;
  v_result := private.map_asset_replay(p_team_id, p_operation_id, v_actor, v_command, v_payload);
  if v_result is not null then return v_result; end if;
  if not exists(select 1 from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id)
    and e.status in ('draft', 'prepared', 'active')) then
    raise exception 'The activity no longer accepts maps.' using errcode = '42501';
  end if;

  v_day := private.event_effective_day(p_team_id, p_event_id, p_event_day);
  if v_day is distinct from p_event_day then
    raise exception 'The activity day was updated elsewhere.' using errcode = 'PT409';
  end if;
  v_location := private.map_library_hall_location(p_team_id, p_hall_id, true);
  select * into v_configuration from private.event_map_halls c
    where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, p_hall_id) and c.event_day is not distinct from v_day
    for update;
  if coalesce(v_configuration.revision, 0) <> p_expected_configuration_revision or v_configuration.revision >= 2147483647 then
    raise exception 'The activity hall configuration was updated elsewhere.' using errcode = 'PT409';
  end if;
  if exists(select 1 from public.event_maps m where (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, p_hall_id)
    and m.event_day is not distinct from v_day) then
    raise exception 'The hall already has an applied map for this day.' using errcode = '23505';
  end if;

  select * into v_source_draft from private.map_drafts d where (d.team_id, d.id) = (p_team_id, p_source_id)
    and (d.event_id is null or d.event_id = p_event_id) and d.archived_at is null for share;
  if not found then raise exception 'The saved map is unavailable.' using errcode = '23503'; end if;
  if v_source_draft.event_id is not null and (v_source_draft.event_day is distinct from v_day
    or v_source_draft.hall_id is distinct from p_hall_id or v_configuration.draft_id is distinct from p_source_id
    or v_source_draft.revision <> p_source_revision) then
    raise exception 'The selected activity draft or its revision changed.' using errcode = 'PT409';
  end if;
  select * into v_source from private.map_draft_versions v
    where (v.team_id, v.draft_id, v.revision) = (p_team_id, p_source_id, p_source_revision);
  if not found then raise exception 'The saved map revision is unavailable.' using errcode = '23503'; end if;
  if v_source.hall_id is distinct from p_hall_id or (v_source.location->>'venueId')::uuid is distinct from (v_location->>'venueId')::uuid then
    raise exception 'Choose a map revision assigned to this hall.' using errcode = '22023';
  end if;

  v_name := regexp_replace(v_source.file->>'name', '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_cells := v_source.file->'cells';
  v_rules := v_source.file->'numbering';
  v_groups := coalesce(v_source.file->'groups', '[]'::jsonb);
  v_background := coalesce(v_source.file->'background', '{}'::jsonb);
  v_zoom_rule := v_source.file->'zoomRule';
  v_label_style := v_source.file->'labelStyle';
  v_units := private.derive_event_map_units(v_cells, v_rules);
  perform private.validate_event_map_groups(v_cells, v_groups);
  if v_source.image_hash is not null then
    if v_background = '{}'::jsonb or not private.map_asset_image_matches(v_source.image_path, p_team_id, v_source_draft.event_id, v_source.image_hash)
      or not private.map_library_image_available('stallrun-map-drafts', v_source.image_path) then
      raise exception 'The saved map background is unavailable.' using errcode = '23503';
    end if;
    v_background := v_background || jsonb_build_object('bucket', 'stallrun-map-drafts', 'path', v_source.image_path);
  end if;

  if p_expected_configuration_revision = 0 then
    insert into private.event_map_halls(team_id, event_id, hall_id, event_day, updated_by)
      values (p_team_id, p_event_id, p_hall_id, v_day, v_actor);
  end if;
  if v_source_draft.event_id is null and p_detach_team_template then
    v_copy := private.copy_activity_map_version_impl(p_team_id, p_event_id, p_hall_id, v_day, null, v_source.file, v_location,
      v_source.image_hash, v_source.image_path, p_operation_id, v_actor, v_now, true);
    v_effective_id := v_copy.draft_id;
    v_effective_revision := v_copy.revision;
  elsif v_source_draft.event_id is not null then
    v_effective_id := p_source_id;
    v_effective_revision := p_source_revision;
    if v_source_draft.source_template_id is not null then
      update private.map_drafts set source_template_id = null, source_template_revision = null, source_applied_at = null
        where (team_id, id) = (p_team_id, p_source_id);
    end if;
  else
    perform private.validate_map_draft_file_core(v_source.file, v_source.location, false);
    insert into private.activity_map_templates as pin(team_id, event_id, template_id, template_revision, added_at)
      values (p_team_id, p_event_id, p_source_id, p_source_revision, v_now)
      on conflict (team_id, event_id, template_id, template_revision) do update set removed_at = null where pin.removed_at is not null;
  end if;
  v_content_hash := encode(sha256(convert_to(private.event_map_snapshot_json(1, v_cells, v_units, v_rules, v_background, v_groups, v_zoom_rule, v_label_style)::text, 'UTF8')), 'hex');
  insert into public.map_templates(team_id, hall_id, name, event_id) values (p_team_id, p_hall_id, v_name, p_event_id)
    returning id into v_template_id;
  insert into public.template_versions(team_id, template_id, version, status, cells, units, rules, background, groups, zoom_rule, label_style, content_hash, published_at)
    values (p_team_id, v_template_id, 1, 'published', v_cells, v_units, v_rules, v_background, v_groups, v_zoom_rule, v_label_style, v_content_hash, v_now)
    returning id into v_version_id;
  update private.event_map_halls c set draft_id = v_effective_id, published_draft_revision = v_effective_revision,
    published_version_id = case when v_effective_id is not null then v_version_id end,
    applied_template_id = case when v_effective_id is null then p_source_id end,
    applied_template_revision = case when v_effective_id is null then p_source_revision end,
    applied_template_at = case when v_effective_id is null then v_now end,
    revision = c.revision + 1, updated_at = v_now, updated_by = v_actor
    where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, p_hall_id) and c.event_day is not distinct from v_day
    returning * into strict v_configuration;

  insert into public.event_maps(team_id, event_id, hall_id, event_day, template_version_id, name)
    values (p_team_id, p_event_id, p_hall_id, v_day, v_version_id, v_name) returning id into v_map_id;
  perform set_config('sokubuy.skip_booth_snapshot_validation', 'on', true);
  insert into public.event_booths(team_id, event_id, event_map_id, cell_key, unit_suffix, normalized_booth_code, geometry,
      unit_order, unit_prefix, unit_number)
    select p_team_id, p_event_id, v_map_id, u.val->>'cellId', u.val->>'suffix', u.val->>'code', u.val->'hitArea',
      u.ord::integer, u.val->>'prefix', (u.val->>'number')::bigint
    from jsonb_array_elements(v_units) with ordinality as u(val, ord);
  perform set_config('sokubuy.skip_booth_snapshot_validation', '', true);
  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command,
      jsonb_build_array(jsonb_build_object('entity', 'event_map', 'entityId', v_map_id, 'action', 'upsert')))
    returning revision into v_revision;
  v_result := private.event_map_configuration_row(v_configuration) || jsonb_build_object('booth_count', jsonb_array_length(v_units),
    'map_revision', v_revision::text);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command, encode(sha256(convert_to(v_payload::text, 'UTF8')), 'hex'),
      'accepted', v_revision, v_result);
  insert into private.map_asset_command_receipts(team_id, operation_id, actor_id, command_type, event_id, payload, result)
    values (p_team_id, p_operation_id, v_actor, v_command, p_event_id, v_payload, v_result);
  return v_result;
end;
$function$;

commit;
