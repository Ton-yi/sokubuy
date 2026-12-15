begin;
set local plpgsql.check_asserts = on;
set local lock_timeout = '3s';

-- Each "-- case" is also an independent node:test subtest against this same fixture.
create temporary table nano (
  team uuid default gen_random_uuid(), ev uuid default gen_random_uuid(),
  other_team uuid default gen_random_uuid(), other_ev uuid default gen_random_uuid(), sibling uuid default gen_random_uuid(),
  owner_id uuid default gen_random_uuid(), runner uuid default gen_random_uuid(),
  observer_id uuid default gen_random_uuid(), stranger uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(), hall uuid default gen_random_uuid(),
  d1 date default '2099-10-10', d2 date default '2099-10-11',
  m1 uuid, m2 uuid, single_id uuid, half_a uuid, half_b uuid, joined_id uuid default gen_random_uuid(),
  buyer uuid default gen_random_uuid(), receipt uuid default gen_random_uuid(), extra uuid default gen_random_uuid(),
  route uuid default gen_random_uuid(), settlement uuid default gen_random_uuid(), proposal uuid default gen_random_uuid()
) on commit drop;
insert into nano default values;
create temporary table tasks(n integer primary key, id uuid unique, req uuid, booth uuid) on commit drop;
create temporary table timings(metric text, ms numeric) on commit drop;
grant select on nano,tasks to authenticated,anon;
grant insert on timings to authenticated;

create function pg_temp.actor(who uuid, anonymous boolean default false) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',who::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',who,'role',current_user,'is_anonymous',anonymous)::text,true);
end $$;

create function pg_temp.timed(label text, started timestamptz, budget_ms int default 2000) returns void language plpgsql as $$
declare elapsed numeric := extract(epoch from clock_timestamp()-started)*1000;
begin
  insert into pg_temp.timings values(label,elapsed);
  assert elapsed < budget_ms, format('%s took %s ms (limit %s)',label,round(elapsed,2),budget_ms);
end $$;

create function pg_temp.map_file(cells integer, singles integer) returns jsonb language sql as $$
  select jsonb_build_object('format','stallrun.map-template.v1','name','Nano map',
    'numbering',jsonb_build_object('format','hyphenated','numberWidth',2),
    'cells',jsonb_agg(jsonb_build_object('id','cell-'||i,
      'prefix',chr(65+i/100/26)||chr(65+i/100%26),'number',i%100+1,
      'geometry',jsonb_build_object('x',(i%52)/52.0,'y',(i/52)/52.0,'width',1/52.0,'height',1/52.0))
      || case when i<singles then '{"split":"single"}'::jsonb else '{"split":"double","splitDirection":"vertical"}' end
      order by i desc))
  from generate_series(0,cells-1) i
$$;

create function pg_temp.draft(s pg_temp.nano, file jsonb) returns uuid language plpgsql as $$
declare draft uuid := gen_random_uuid();
begin
  perform public.save_map_draft(s.team,null,draft,0,file,jsonb_build_object(
    'venueId',s.venue,'venueName','Venue','hallId',s.hall,'hallName','Hall'),null,gen_random_uuid());
  return draft;
end $$;

do $fixture$
declare s pg_temp.nano; n int; b uuid; rid uuid; tid uuid; next_day_booth uuid;
begin
  select * into strict s from pg_temp.nano;
  insert into auth.users(id) select unnest(array[s.owner_id,s.runner,s.observer_id,s.stranger]);
  insert into public.teams(id,name,created_by) values(s.team,'Nano',s.owner_id),(s.other_team,'Other',s.stranger);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (s.team,s.owner_id,'owner','member','Owner'),(s.team,s.runner,'member','event_guest','Runner'),
    (s.team,s.observer_id,'member','event_guest','Observer'),(s.other_team,s.stranger,'owner','member','Other');
  insert into public.events(team_id,id,name,membership_mode) values
    (s.team,s.ev,'Nano event','selected'),(s.other_team,s.other_ev,'Other event','selected'),
    (s.team,s.sibling,'Sibling event','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(s.team,s.ev,s.owner_id,'owner');
  insert into public.venues(team_id,id,name) values(s.team,s.venue,'Venue');
  insert into public.halls(team_id,id,venue_id,name) values(s.team,s.hall,s.venue,'Hall');
  set local role authenticated;
  perform pg_temp.actor(s.owner_id);
  perform public.set_event_days(s.team,s.ev,array[s.d1,s.d2],0);
  s.m1 := (public.apply_activity_map_copy_for_day(s.team,s.ev,s.hall,
    pg_temp.draft(s,pg_temp.map_file(2665,30)),1,0,gen_random_uuid(),s.d1)->>'published_map_id')::uuid;
  s.m2 := (public.apply_activity_map_copy_for_day(s.team,s.ev,s.hall,
    pg_temp.draft(s,pg_temp.map_file(1138,0)),1,0,gen_random_uuid(),s.d2)->>'published_map_id')::uuid;
  reset role;
  assert (select count(*)=7576 from public.event_booths where event_id=s.ev);
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (s.team,s.ev,s.runner,s.d1),(s.team,s.ev,s.observer_id,s.d2);
  insert into private.event_day_visibility(team_id,event_id,user_id,all_days,days)
    values(s.team,s.ev,s.observer_id,false,array[s.d1]);
  select id into strict s.single_id from public.event_booths where event_map_id=s.m1 and cell_key='cell-0';
  select id into strict s.half_a from public.event_booths where event_map_id=s.m1 and cell_key='cell-30' and unit_suffix='a';
  select id into strict s.half_b from public.event_booths where event_map_id=s.m1 and cell_key='cell-30' and unit_suffix='b';
  select id into strict next_day_booth from public.event_booths where event_map_id=s.m2 and cell_key='cell-0' and unit_suffix='a';
  insert into private.task_joined_booths(team_id,event_id,id,event_map_id,booth_a_id,booth_b_id,note,image_paths,version)
    values(s.team,s.ev,s.joined_id,s.m1,s.half_a,s.half_b,'Joined note','["joined-note","dup"]',1);
  insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name)
    values(s.buyer,s.team,'nano','buyer','Buyer');
  for n in 1..106 loop
    b := case n when 2 then s.half_a when 4 then next_day_booth when 5 then next_day_booth else s.single_id end;
    insert into public.source_requests(team_id,event_id,event_booth_id,joined_booth_id,customer_id,payload_hash,
      requested_booth_code,item_name,quantity_requested,unit_label,request_images)
      select s.team,s.ev,b,case when n=2 then s.joined_id end,s.buyer,repeat('a',64),
        normalized_booth_code,'Item '||n,1,'pcs',case when n in (1,2) then
        '[{"url":"https://example.test/import","alt":"import"},{"path":"blocked"},{"path":"dup"}]'::jsonb else '[]' end
      from public.event_booths where id=b returning id into rid;
    insert into public.booth_tasks(team_id,event_id,event_booth_id,source_request_id,field_location_day,field_location_hall_id,field_location_code)
      values(s.team,s.ev,b,rid,case when n=3 then s.d1 end,case when n=3 then s.hall end,
        case when n=3 then 'UNMAPPED-77' end) returning id into tid;
    insert into pg_temp.tasks values(n,tid,rid,b);
  end loop;
  insert into private.booth_task_notes(team_id,event_id,event_booth_id,note,image_paths,version)
    values(s.team,s.ev,s.single_id,'Single note','["single-note","dup"]',1);
  insert into private.demand_booth_details(team_id,event_id,event_booth_id,images)
    values(s.team,s.ev,s.single_id,'[{"path":"single-detail"},{"path":"dup","alt":"loses"}]');
  insert into private.demand_joined_booth_details(team_id,event_id,event_booth_id,joined_booth_id,images)
    values(s.team,s.ev,s.half_a,s.joined_id,'[{"path":"joined-detail"},{"path":"dup","alt":"loses"}]');
  insert into private.activity_booth_catalog_exclusions(team_id,event_id,event_booth_id,joined_booth_id,image_refs)
    values(s.team,s.ev,s.single_id,null,'["blocked"]'),(s.team,s.ev,s.half_a,s.joined_id,'["blocked"]');
  update pg_temp.nano set m1=s.m1,m2=s.m2,single_id=s.single_id,half_a=s.half_a,half_b=s.half_b;
end $fixture$;

-- Give the planner a multi-map, multi-event distribution. A one-event database
-- makes even a perfectly indexed lookup look like a query for the entire table.
do $distribution$
declare s pg_temp.nano; dates date[]; day date; draft uuid;
begin
  select * into strict s from pg_temp.nano;
  select array_agg(s.d1+i order by i) into dates from generate_series(1,12) i;
  insert into public.event_members(team_id,event_id,user_id,role) values(s.team,s.sibling,s.owner_id,'owner');
  set local role authenticated;
  perform pg_temp.actor(s.owner_id);
  perform public.set_event_days(s.team,s.sibling,dates,0);
  draft:=pg_temp.draft(s,pg_temp.map_file(1,1));
  foreach day in array dates loop
    perform public.apply_activity_map_copy_for_day(s.team,s.sibling,s.hall,draft,1,0,gen_random_uuid(),day);
  end loop;
  reset role;
  with requests as (
    insert into public.source_requests(team_id,event_id,event_booth_id,payload_hash,requested_booth_code,item_name,quantity_requested)
      select s.team,s.sibling,b.id,repeat('d',64),b.normalized_booth_code,'Control '||i,1
      from public.event_booths b cross join generate_series(1,100) i where b.event_id=s.sibling
      returning id,event_booth_id
  ) insert into public.booth_tasks(team_id,event_id,event_booth_id,source_request_id)
    select s.team,s.sibling,event_booth_id,id from requests;
end $distribution$;

-- In-memory PostgreSQL starts without statistics, unlike the hosted project.
do $$ begin
  if current_setting('nano.local_pglite',true)='yes' then
    analyze public.event_booths,public.event_maps,public.source_requests,public.booth_tasks;
  end if;
end $$;

create function pg_temp.denied(statement text) returns void language plpgsql as $$
begin
  execute statement;
  raise exception 'Expected 42501 for %',statement;
exception when insufficient_privilege then null;
end $$;

-- Counts only scans by this backend in this transaction, including SQL inside SECURITY DEFINER RPCs.
create function pg_temp.booth_scans() returns bigint language sql volatile as $$
  select seq_scan from pg_catalog.pg_stat_xact_user_tables where relid='public.event_booths'::regclass
$$;

create function pg_temp.index_plan(label text, statement text, relation_name text) returns void language plpgsql as $$
declare plan jsonb; uses_index boolean; scans_all boolean; json_loop boolean;
begin
  execute 'explain (generic_plan, verbose, format json) '||statement into plan;
  with recursive nodes(node) as (
    select plan#>'{0,Plan}' union all
    select child from nodes cross join lateral jsonb_array_elements(node->'Plans') child
  ) select bool_or(node->>'Relation Name'=relation_name and
      node->>'Node Type' in ('Index Scan','Index Only Scan','Bitmap Heap Scan')),
    bool_or(node->>'Relation Name'=relation_name and node->>'Node Type'='Seq Scan'),
    bool_or(node->>'Node Type'='Nested Loop' and node::text like '%jsonb_array_elements%')
    into uses_index,scans_all,json_loop from nodes;
  assert coalesce(uses_index,false) and not coalesce(scans_all,false) and not coalesce(json_loop,false),
    format('%s has no bounded index path: %s',label,plan);
end $$;

-- Reference image precedence, field projections and deduplication as of 20261210230000.
create function pg_temp.reference_images(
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

-- Frozen paging oracle from 20261212100000. Keep the pre-optimization projection here
-- so accidentally changing any JSON field, image order or cursor row is observable on hosted too.
create function pg_temp.reference_page(p_team_id uuid, p_event_id uuid, p_after uuid)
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
      select k.mapped_booth_id, k.joined_booth_id,
        pg_temp.reference_images(p_team_id, p_event_id, k.mapped_booth_id, k.joined_booth_id,
          case when k.joined_booth_id is not null then j.image_paths else b.image_paths end) as images
      from (select distinct mapped_booth_id, joined_booth_id from page) k
      left join private.task_joined_booths j on (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, k.joined_booth_id)
      left join private.booth_task_notes b on k.joined_booth_id is null
        and (b.team_id, b.event_id, b.event_booth_id) = (p_team_id, p_event_id, k.mapped_booth_id)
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
      'catalogImages', catalog.images,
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
    join catalogs catalog on catalog.mapped_booth_id is not distinct from l.mapped_booth_id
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

create function pg_temp.expected_map(s pg_temp.nano, mid uuid) returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('id',m.id,'hall_id',m.hall_id,'name',m.name,'event_day',m.event_day,
    'created_at',m.created_at,'template_id',tv.template_id,'template_version_id',tv.id,'event_name',e.name,
    'venue_name',v.name,'hall_name',h.name,'schema_version',m.template_snapshot->'schemaVersion',
    'rules',m.template_snapshot->'rules','background',coalesce(m.template_snapshot->'background','{}'),
    'zoom_rule',m.template_snapshot->'zoomRule','label_style',m.template_snapshot->'labelStyle',
    'cell_label_styles',m.template_snapshot->'cellLabelStyles','units',a.units,
    'units_complete',a.matches>0 and a.matches=jsonb_array_length(m.template_snapshot->'units')
      and a.matches=(select count(*) from public.event_booths b where b.event_map_id=mid))
  from public.event_maps m join public.events e on e.id=m.event_id join public.halls h on h.id=m.hall_id
  join public.venues v on v.id=h.venue_id join public.template_versions tv on tv.id=m.template_version_id
  cross join lateral (select count(*) matches,coalesce(jsonb_agg(u.elem||jsonb_build_object('id',b.id,'hitArea',b.geometry)
    order by u.ord),'[]') units from jsonb_array_elements(m.template_snapshot->'units') with ordinality u(elem,ord)
    join public.event_booths b on b.event_map_id=m.id and b.normalized_booth_code=u.elem->>'code') a
  where (m.team_id,m.event_id,m.id)=(s.team,s.ev,mid)
$$;

create function pg_temp.check_map(s pg_temp.nano, mid uuid, complete boolean, label text) returns void language plpgsql as $$
declare expected jsonb:=pg_temp.expected_map(s,mid); actual jsonb; started timestamptz:=clock_timestamp();
begin
  actual:=public.get_event_field_map(s.team,s.ev,mid);
  perform pg_temp.timed(label,started);
  assert expected->'units_complete'=to_jsonb(complete) and actual=expected, label||': map JSON differs from the published snapshot';
end $$;

-- The scheduler is global. Exercise its invoker body using the fixture subscriber's RLS
-- scope instead of deleting other users' subscriptions, messages, deliveries or keys.
-- Hosted Vault and pg_net are never invoked. On PGlite they are local service doubles.
create function pg_temp.nano_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer)
returns bigint language plpgsql as $$
begin
  assert headers->>'x-stallrun-worker-token'='fixture-only' and body='{}' and url like '%/stallrun-field-push';
  perform set_config('nano.post_count',(current_setting('nano.post_count')::int+1)::text,true);
  return 73001;
end $$;

create function pg_temp.prepare_push() returns void language plpgsql as $$
declare s pg_temp.nano; definition text; fn regprocedure:='private.kick_field_push()'::regprocedure;
begin
  select * into strict s from pg_temp.nano;
  assert not exists(select from pg_proc p,aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where p.oid=fn and a.grantee=0 and a.privilege_type='EXECUTE');
  assert not has_function_privilege('anon',fn,'execute') and not has_function_privilege('authenticated',fn,'execute')
    and not has_function_privilege('service_role',fn,'execute'),'kick_field_push ACL';
  assert (select not prosecdef from pg_proc where oid=fn),'The private tick must respect invoker privileges';
  perform pg_temp.actor(s.owner_id);
  perform set_config('nano.post_count','0',true);
  perform set_config('nano.config_visible','yes',true);
  perform set_config('nano.event',s.ev::text,true);
  insert into private.field_push_config(public_key) values('fixture-only') on conflict(singleton) do nothing;

  if current_setting('nano.local_pglite',true)='yes' then
    create schema net;
    create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
      returns bigint language sql as $stub$select pg_temp.nano_post(url,headers,body,timeout_milliseconds)$stub$;
    insert into vault.secrets(name,secret) values('stallrun_field_push_worker','fixture-only');
    grant usage on schema net,vault to authenticated;
    grant select on vault.decrypted_secrets to authenticated;
  else
    -- Replace *only* the two I/O references in the installed body. No real Vault lookup
    -- or queued network request occurs, even if an assertion later aborts this transaction.
    definition:=pg_get_functiondef(fn);
    assert position('vault.decrypted_secrets' in definition)>0 and position('net.http_post' in definition)>0;
    create temporary view nano_vault as select 'stallrun_field_push_worker'::text name,'fixture-only'::text decrypted_secret;
    grant select on pg_temp.nano_vault to authenticated;
    execute replace(replace(definition,'vault.decrypted_secrets','pg_temp.nano_vault'),'net.http_post','pg_temp.nano_post');
  end if;
  -- Grants and policies disappear at the case savepoint. Only the fixture actor's
  -- rows can satisfy these policies in the verifying session.
  grant execute on function private.kick_field_push(),
    private.field_push_candidates(uuid,text,uuid,uuid,uuid),
    private.field_deferral_push_candidates(uuid,text,uuid,uuid,uuid),
    private.demand_booth_code(text,jsonb),private.joined_booth_code(text,text,text,text),
    private.event_map_prefix(text),private.map_prefix_pattern(),private.map_han_ranges(),private.can_view_event_day_people(uuid,uuid,uuid,date),
    private.field_chat_venue_marked(uuid,uuid,uuid,uuid,uuid),private.field_chat_hall_marked(uuid,uuid,uuid,uuid),
    private.can_access_field_chat_room(uuid,uuid,uuid,uuid),private.can_operate_event_day(uuid,uuid,uuid,date),
    private.can_view_event_day_reminders(uuid,uuid,uuid,date),private.event_day_venue_members(uuid,uuid,date,uuid) to authenticated;
  grant select on private.field_push_config,private.field_push_deliveries,private.field_push_subscriptions,
    private.field_booth_deferral_entries,private.field_chat_rooms,private.field_chat_mentions,
    private.field_chat_hall_mentions,private.field_presence,private.field_deferral_outcomes,
    public.field_chat_messages,public.field_booth_deferrals,public.field_deferrals to authenticated;
  create policy nano_config on private.field_push_config for select to authenticated
    using (current_setting('nano.config_visible',true)='yes');
  create policy nano_subscription on private.field_push_subscriptions for select to authenticated using (user_id=auth.uid());
  create policy nano_delivery on private.field_push_deliveries for select to authenticated
    using (event_id=current_setting('nano.event',true)::uuid);
  create policy nano_rooms on private.field_chat_rooms for select to authenticated using (event_id=current_setting('nano.event',true)::uuid);
  create policy nano_mentions on private.field_chat_mentions for select to authenticated using (event_id=current_setting('nano.event',true)::uuid);
  create policy nano_halls on private.field_chat_hall_mentions for select to authenticated using (event_id=current_setting('nano.event',true)::uuid);
  create policy nano_presence on private.field_presence for select to authenticated using (user_id=auth.uid());
  create policy nano_outcomes on private.field_deferral_outcomes for select to authenticated using (event_id=current_setting('nano.event',true)::uuid);
end $$;

create function pg_temp.subscribe() returns void language sql as $$
  insert into private.field_push_subscriptions(id,user_id,endpoint,p256dh,auth_secret,enrolled_at)
  select extra,owner_id,'https://example.invalid/'||extra,'fixture','fixture',now()-interval '1 day' from pg_temp.nano
$$;

create function pg_temp.tick(label text, should_post boolean) returns void language plpgsql as $$
declare previous int:=current_setting('nano.post_count')::int; result bigint;
begin
  set local role authenticated;
  result:=private.kick_field_push();
  reset role;
  assert result is not distinct from case when should_post then 73001::bigint end
    and current_setting('nano.post_count')::int=previous+should_post::int,label;
end $$;

create function pg_temp.push_subject(kind text) returns uuid language plpgsql as $$
declare s pg_temp.nano; msg uuid:=gen_random_uuid(); room uuid; subj uuid;
begin
  select * into strict s from pg_temp.nano;
  if kind='booth' then
    insert into public.field_booth_deferrals(team_id,event_id,booth_id,event_day,hall_id,map_id,booth_code,
      recipient_id,due_at,lead_minutes,message_template,signing_note,audience_kind)
      values(s.team,s.ev,s.single_id,s.d1,s.hall,s.m1,'AA-01',s.owner_id,now()+interval '4 minutes',5,'Return','','self')
      returning id into subj;
  elsif kind='legacy' then
    insert into public.field_deferrals(team_id,event_id,task_id,recipient_id,audience_kind,due_at,lead_minutes,message_template)
      select s.team,s.ev,id,s.owner_id,'self',now()-interval '1 minute',0,'Return' from pg_temp.tasks where n=2 returning task_id into subj;
  else
    select r.id into strict room from private.field_chat_rooms r where r.event_id=s.ev and r.event_day=s.d1 and r.kind='day';
    insert into public.field_chat_messages(team_id,event_id,id,room_id,author_id,author_name,kind,body,mention_venue_id,payload_hash)
      values(s.team,s.ev,msg,room,s.runner,'Runner',case when kind in ('rescue','rescue_only') then 'rescue' else 'message' end,
        'Help',case when kind='venue' then s.venue end,repeat('a',64));
    if kind in ('mention','rescue') then
      -- The rescue writer expands @all into per-recipient mention rows.
      insert into private.field_chat_mentions(team_id,event_id,message_id,user_id) values(s.team,s.ev,msg,s.owner_id);
    elsif kind in ('hall','venue') then
      insert into private.field_presence(team_id,event_id,user_id,venue_id,marked_at,event_day,hall_id)
        values(s.team,s.ev,s.owner_id,s.venue,now(),s.d1,s.hall);
      if kind='hall' then
        insert into private.field_chat_hall_mentions(team_id,event_id,message_id,hall_id,event_day)
          values(s.team,s.ev,msg,s.hall,s.d1);
      end if;
    end if;
    subj:=msg;
  end if;
  return subj;
end $$;

create function pg_temp.trip_candidates() returns void language plpgsql as $$
begin
  create or replace function private.field_push_candidates(
    p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
    p_event_id uuid default null,p_subject_id uuid default null)
  returns table(subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
    map_id uuid,task_id uuid,title text,body text,due_at timestamptz) language plpgsql stable set search_path='' as $trip$
  begin raise exception 'field_push_candidates called on a short-circuit path'; end $trip$;
end $$;


-- case: map contract, day access, historical and missing rows, real replacement
savepoint map_cases;
do $map$
declare s pg_temp.nano; ver uuid; draft uuid; swapped uuid; who uuid;
begin
  select * into strict s from pg_temp.nano;
  set local role authenticated;
  foreach who in array array[s.owner_id,s.runner] loop
    perform pg_temp.actor(who);
    perform pg_temp.check_map(s,s.m1,true,'5300 units '||who);
  end loop;
  foreach who in array array[s.observer_id,s.stranger] loop
    perform pg_temp.actor(who);
    perform pg_temp.denied(format('select public.get_event_field_map(%L,%L,%L)',s.team,s.ev,s.m1));
  end loop;
  reset role;
  perform pg_temp.actor(s.owner_id);
  -- A fresh small map can be replaced by a 5300-unit revision without re-binding thousands of existing purchases.
  set local role authenticated;
  perform public.set_event_days(s.team,s.ev,array[s.d1,s.d2,s.d2+1],
    1);
  swapped:=(public.apply_activity_map_copy_for_day(s.team,s.ev,s.hall,pg_temp.draft(s,pg_temp.map_file(1,1)),
    1,0,gen_random_uuid(),s.d2+1)->>'published_map_id')::uuid;
  select template_version_id into strict ver from public.event_maps where id=swapped;
  set constraints public.event_map_complete immediate;
  set constraints public.event_map_complete deferred;
  draft:=pg_temp.draft(s,pg_temp.map_file(2665,30));
  perform public.replace_event_map(s.team,s.ev,swapped,ver,draft,1,gen_random_uuid());
  assert (select template_version_id<>ver and jsonb_array_length(template_snapshot->'units')=5300
    from public.event_maps where id=swapped);
  perform pg_temp.check_map(s,swapped,true,'replacement map');
  reset role;
end $map$;
-- Only fixture rows are changed. Flush deferred checks before briefly changing the two named guards.
set constraints all immediate;
alter table public.event_booths disable trigger event_booth_snapshot;
insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry,is_current_unit)
  select b.team_id,b.event_id,b.event_map_id,'historical-cell','','HIST-99',b.geometry,false
  from pg_temp.nano s join public.event_booths b on b.id=s.single_id;
alter table public.event_booths enable trigger event_booth_snapshot;
select pg_temp.check_map(s,m1,false,'extra historical row') from pg_temp.nano s;
alter table public.event_booths disable trigger event_booth_immutable;
delete from public.event_booths where event_map_id=(select m1 from pg_temp.nano) and cell_key in ('historical-cell','cell-29');
alter table public.event_booths enable trigger event_booth_immutable;
select pg_temp.check_map(s,m1,false,'missing current row') from pg_temp.nano s;
select metric,round(ms,2) as elapsed_ms from pg_temp.timings order by metric;
rollback to map_cases;
release map_cases;

-- case: map implementation and index plan
do $map_plan$
declare s pg_temp.nano; scans bigint; seq_before bigint; body text; actual jsonb;
begin
  select * into strict s from pg_temp.nano;
  select prosrc into strict body from pg_proc where oid='public.get_event_field_map(uuid,uuid,uuid)'::regprocedure;
  perform pg_temp.index_plan('map units','select id,geometry,unit_order from public.event_booths
    where team_id=$1::uuid and event_id=$2::uuid and event_map_id=$3::uuid and is_current_unit order by unit_order','event_booths');
  perform pg_temp.actor(s.owner_id);
  set local plan_cache_mode=force_generic_plan;
  select idx_scan into scans from pg_stat_xact_user_tables where relid='public.event_booths'::regclass;
  seq_before:=pg_temp.booth_scans();
  actual:=public.get_event_field_map(s.team,s.ev,s.m1);
  assert pg_temp.booth_scans()=seq_before,'A real map read scanned the entire event_booths table';
  assert (select idx_scan-scans between 1 and jsonb_array_length(actual->'units')-1 from pg_stat_xact_user_tables
    where relid='public.event_booths'::regclass), 'One index probe per snapshot unit';
  assert body !~* 'jsonb_array_elements\s*\([^;]*with ordinality[^;]*join\s+public\.event_booths[^;]*snap\.elem',
    'Still joining snapshot elements to individual booth rows';
  set local plan_cache_mode=auto;
end $map_plan$;

-- case: catalog image equivalence on every page under a scalar tripwire
savepoint catalog;
create temporary table expected_pages(actor_id uuid, cursor_id uuid, payload jsonb) on commit drop;
grant select,insert on expected_pages to authenticated;
do $reference$
declare s pg_temp.nano; who uuid; cur uuid; page jsonb; last_page int; fixture_number int; sample_item jsonb; refs text[];
begin
  select * into strict s from pg_temp.nano;
  set local role authenticated;
  foreach who in array array[s.owner_id,s.runner] loop
    perform pg_temp.actor(who);
    cur:=null; last_page:=0;
    loop
      select coalesce(jsonb_agg(item order by ord),'[]') into page
        from pg_temp.reference_page(s.team,s.ev,cur) with ordinality p(item,ord);
      insert into pg_temp.expected_pages values(who,cur,page);
      exit when page='[]';
      assert jsonb_array_length(page)=case when cur is null then 100 when who=s.runner then 4 else 6 end;
      cur:=(page#>>'{-1,taskId}')::uuid;
      last_page:=last_page+1;
      assert last_page<=2;
    end loop;
    assert last_page=2;
  end loop;
  for fixture_number in 1..4 loop
    select row_value into strict sample_item from pg_temp.expected_pages p
      cross join lateral jsonb_array_elements(p.payload) row_value
      where p.actor_id=s.owner_id and row_value->>'taskId'=(select q.id::text from pg_temp.tasks q where q.n=fixture_number);
    select array(select coalesce(im->>'path',im->>'url') from jsonb_array_elements(sample_item->'catalogImages')
      with ordinality imgs(im,position) order by position) into refs;
    assert refs=case fixture_number when 1 then array['single-note','dup','single-detail','https://example.test/import']
      when 2 then array['joined-note','dup','joined-detail','https://example.test/import'] else '{}'::text[] end,
      format('Image fixture %s produced %s',fixture_number,refs);
    if fixture_number in (1,2) then
      assert sample_item#>>'{boothTaskNote,text}'=case fixture_number when 1 then 'Single note' else 'Joined note' end;
    end if;
  end loop;
  reset role;
end $reference$;

create or replace function private.activity_booth_catalog_images(
  p_team uuid,p_event uuid,p_booth uuid,p_joined uuid,p_booth_paths jsonb
) returns jsonb language plpgsql stable set search_path='' as $$
begin raise exception 'scalar catalog tripwire fired'; end $$;
do $pages$
declare s pg_temp.nano; p record; actual jsonb; fn regprocedure;
begin
  select * into strict s from pg_temp.nano;
  set local role authenticated;
  for p in select * from pg_temp.expected_pages loop
    perform pg_temp.actor(p.actor_id);
    select coalesce(jsonb_agg(item order by ord),'[]') into actual
      from public.list_demand_tasks(s.team,s.ev,p.cursor_id) with ordinality q(item,ord);
    assert actual=p.payload,'list_demand_tasks page differs (including image order, metadata, duplicates or empty arrays)';
  end loop;
  reset role;
  foreach fn in array array['private.list_demand_tasks(uuid,uuid,uuid)'::regprocedure,
    'private.list_demand_tasks_before_order_notes(uuid,uuid,uuid)'::regprocedure] loop
    assert (select prosrc !~* 'private\s*\.\s*activity_booth_catalog_images\s*\(' from pg_proc where oid=fn),fn||' calls the scalar';
  end loop;
end $pages$;
rollback to catalog;
release catalog;

-- case: deferral rows and outcomes for full, day-only and reminder-only access
savepoint deferral_read;
create function pg_temp.reference_deferrals(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_manage boolean:=coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
begin
  if not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor) then
    raise exception 'Activity unavailable.' using errcode='42501';
  end if;
  return (select jsonb_build_object('teamId',e.team_id,'eventId',e.id,'userId',v_actor,'startsAt',e.starts_at,'endsAt',e.ends_at,
    'scheduleRevision',e.field_schedule_revision::text,'canManage',v_manage,'canWrite',true,'serverNow',statement_timestamp(),
    'rows',coalesce(records.rows,'[]'::jsonb),'outcomes',coalesce(records.outcomes,'[]'::jsonb))
    from public.events e cross join lateral (
      select jsonb_agg(jsonb_build_object(
        'deferralKind','general','taskId',d.task_id,'deferralId',d.delivery_id,'boothId',d.booth_id,'eventDay',d.event_day,'legacy',d.legacy,
        'dueAt',d.due_at,'leadMinutes',d.lead_minutes,'messageTemplate',d.message_template,'signingNote',d.signing_note,
        'recipientId',d.recipient_id,'recipientName',tm.display_name,'revision',d.revision::text,'boothCode',d.booth_code,'itemName','返摊',
        'audience',jsonb_strip_nulls(jsonb_build_object('kind',d.audience_kind,'userId',d.audience_user_id,'venueId',d.audience_venue_id)),
        'audienceLabel',case d.audience_kind when 'all' then '全体成员' when 'person' then target.display_name when 'venue' then v.name else tm.display_name end,
        'notifyMe',case d.audience_kind when 'all' then true when 'person' then d.audience_user_id=v_actor
          when 'venue' then coalesce(v_actor=any(private.event_day_venue_members(d.team_id,d.event_id,d.event_day,d.audience_venue_id)),false)
          else d.recipient_id=v_actor end,
        'canEdit',private.can_operate_event_day(d.team_id,d.event_id,v_actor,d.event_day) and (d.recipient_id=v_actor or v_manage)
      ) order by d.due_at,d.delivery_id) filter(where d.resolution is null) as rows,
      jsonb_agg(jsonb_build_object('deferralKind','general','taskId',d.task_id,'deferralId',d.delivery_id,'boothId',d.booth_id,'eventDay',d.event_day,'legacy',d.legacy,
        'resolution',d.resolution,'resolvedAt',d.resolved_at,'signingNote',d.signing_note) order by d.resolved_at desc)
        filter(where d.resolution is not null and private.can_operate_event_day(d.team_id,d.event_id,v_actor,d.event_day)) as outcomes
      from private.field_booth_deferral_entries d
      join public.team_members tm on (tm.team_id,tm.user_id)=(d.team_id,d.recipient_id)
      left join public.team_members target on (target.team_id,target.user_id)=(d.team_id,d.audience_user_id)
      left join public.venues v on (v.team_id,v.id)=(d.team_id,d.audience_venue_id)
      where (d.team_id,d.event_id)=(e.team_id,e.id) and private.can_view_event_day_reminders(d.team_id,d.event_id,v_actor,d.event_day)
    ) records where (e.team_id,e.id)=(p_team_id,p_event_id));
end $$;

do $reminders$
declare s pg_temp.nano; who uuid; expected jsonb; actual jsonb; started timestamptz;
begin
  select * into strict s from pg_temp.nano;
  insert into public.field_booth_deferrals(team_id,event_id,booth_id,event_day,hall_id,map_id,booth_code,
    recipient_id,due_at,lead_minutes,message_template,signing_note,audience_kind)
    select s.team,s.ev,l.booth_group_id,l.event_day,l.hall_id,l.map_id,'stale code',
      s.runner,now()+make_interval(hours=>q.n),5,'Return','Book','self'
    from pg_temp.tasks q join private.field_task_locations l on l.task_id=q.id where q.n between 1 and 4;
  assert (select count(distinct booth_id)=4 from public.field_booth_deferrals where event_id=s.ev);
  insert into public.field_deferrals(team_id,event_id,task_id,recipient_id,due_at,lead_minutes,message_template,audience_kind,removed_at)
    select s.team,s.ev,q.id,s.owner_id,now()+make_interval(days=>q.n),10,'Legacy','all',
      case when q.n in (5,7,8) then now() end from pg_temp.tasks q where q.n in (5,6,7,8);
  insert into private.field_deferral_outcomes(team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note)
    select s.team,s.ev,id,1,'signed',now()+make_interval(mins=>n),s.owner_id,'Collected' from pg_temp.tasks where n in (5,7);
  set local role authenticated;
  foreach who in array array[s.owner_id,s.runner,s.observer_id] loop
    perform pg_temp.actor(who);
    expected:=pg_temp.reference_deferrals(s.team,s.ev);
    assert jsonb_array_length(expected->'rows')=case when who=s.runner then 4 else 5 end;
    assert jsonb_array_length(expected->'outcomes')=case when who=s.owner_id then 2 else 1 end;
    started:=clock_timestamp();
    actual:=public.get_field_booth_deferrals(s.team,s.ev);
    perform pg_temp.timed('deferrals '||who,started,500);
    assert actual->'rows'=expected->'rows' and actual->'outcomes'=expected->'outcomes',
      'Reminder projection, anchor, order, editability, audience or outcome visibility changed';
  end loop;
  reset role;
end $reminders$;
select metric,round(ms,2) as elapsed_ms from pg_temp.timings order by metric;
rollback to deferral_read;
release deferral_read;

-- case: physical deferral index paths and derived group scan guard
do $deferral_plan$
declare body text;
begin
  select prosrc into strict body from pg_proc where oid='private.get_field_booth_deferrals(uuid,uuid)'::regprocedure;
  perform pg_temp.index_plan('physical booth anchor','select t.id from public.booth_tasks t
    where (t.team_id,t.event_id,t.event_booth_id)=($1::uuid,$2::uuid,$3::uuid) and t.archived_at is null
    order by t.id limit 1','booth_tasks');
  perform pg_temp.index_plan('legacy task anchor','select t.id,b.id from public.booth_tasks t
    join public.event_booths b on b.id=t.event_booth_id where (t.team_id,t.event_id,t.id)=($1::uuid,$2::uuid,$3::uuid)
    and t.archived_at is null','booth_tasks');
  assert body !~* 'from\s+private\.field_task_locations\s+\w+\s+where[^;]*?\w+\.booth_group_id\s+in\s*\('
    and body !~* 'from\s+private\.field_task_locations\s+\w+\s+where\s*\([^)]*booth_group_id\)\s*=',
    'Still filtering unbounded field_task_locations by derived booth_group_id';
end $deferral_plan$;

-- case: PT409 business conflicts
do $conflicts$
declare offenders text;
begin
  select string_agg(p.oid::regprocedure::text,', ') into offenders
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and p.prokind='f' and p.prosrc ~*
    '(?:\merrcode\s*(?::=|=)\s*''|\mraise\s+(?:exception\s+)?(?:sqlstate\s+'')?)(?:40001|40P01|serialization_failure|deadlock_detected)\M';
  assert offenders is null,'Business conflicts must use PT409: '||offenders;
end $conflicts$;

-- case: watermark signature, ACL, membership, JSON types, stability and scan budget
savepoint watermark_access;
do $access$
declare s pg_temp.nano; fn regprocedure:=to_regprocedure('public.get_field_sync_watermarks(uuid,uuid)');
  who uuid; role_name text; key text; w jsonb; expected_revision bigint; schedule bigint; started timestamptz; scans bigint;
  call_sql text:='select public.get_field_sync_watermarks(%L,%L)';
begin
  select * into strict s from pg_temp.nano;
  assert fn is not null,'Missing public.get_field_sync_watermarks(uuid,uuid)';
  assert (select prosecdef and prorettype='jsonb'::regtype and not proretset and
    proargnames=array['p_team_id','p_event_id'] and exists(select from pg_options_to_table(proconfig)
      where option_name='search_path' and option_value in ('','""')) from pg_proc where oid=fn);
  assert not exists(select from pg_proc p,aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where p.oid=fn and a.privilege_type='EXECUTE' and a.grantee not in (p.proowner,'authenticated'::regrole::oid)),
    'Unexpected execute grant (including PUBLIC)';
  foreach role_name in array array['anon','service_role','authenticated'] loop
    assert has_function_privilege(role_name,fn,'EXECUTE')=(role_name='authenticated'),role_name;
  end loop;
  select last_revision,field_schedule_revision into strict expected_revision,schedule from public.events where id=s.ev;
  set local role authenticated;
  foreach who in array array[s.owner_id,s.runner] loop
    perform pg_temp.actor(who);
    scans:=pg_temp.booth_scans(); started:=clock_timestamp();
    w:=public.get_field_sync_watermarks(s.team,s.ev);
    perform pg_temp.timed('watermarks '||who,started,250);
    assert pg_temp.booth_scans()=scans,'Watermark RPC performed a sequential scan of public.event_booths';
    assert w=public.get_field_sync_watermarks(s.team,s.ev),'Unstable watermarks without writes';
    assert jsonb_typeof(w)='object' and (select count(*)=6 from jsonb_object_keys(w));
    assert w->'event_revision'=to_jsonb(expected_revision) and w->'schedule_revision'=to_jsonb(schedule);
    foreach key in array array['field_data_watermark','marks_watermark','routes_watermark','deferrals_watermark'] loop
      assert jsonb_typeof(w->key)='string' and length(btrim(w->>key))>0,key;
    end loop;
  end loop;
  perform pg_temp.actor(s.owner_id);
  perform pg_temp.denied(format(call_sql,s.other_team,s.ev));
  perform pg_temp.denied(format(call_sql,s.team,s.other_ev));
  perform pg_temp.actor(s.runner);
  perform pg_temp.denied(format(call_sql,s.team,s.sibling));
  perform pg_temp.actor(s.stranger);
  perform pg_temp.denied(format(call_sql,s.team,s.ev));
  perform pg_temp.actor(s.owner_id,true);
  perform pg_temp.denied(format(call_sql,s.team,s.ev));
  set local role anon;
  perform pg_temp.denied(format(call_sql,s.team,s.ev));
  reset role;
  update private.event_day_members set active=false where event_id=s.ev and user_id=s.runner;
  update public.team_members set status='revoked' where team_id=s.team and user_id=s.observer_id;
  set local role authenticated;
  foreach who in array array[s.runner,s.observer_id] loop
    perform pg_temp.actor(who);
    perform pg_temp.denied(format(call_sql,s.team,s.ev));
  end loop;
  reset role;
  delete from private.event_day_members where event_id=s.ev and user_id=s.runner;
  set local role authenticated;
  perform pg_temp.actor(s.runner);
  perform pg_temp.denied(format(call_sql,s.team,s.ev));
  reset role;
end $access$;
select metric,round(ms,2) as elapsed_ms from pg_temp.timings order by metric;
rollback to watermark_access;
release watermark_access;

-- case: independent watermark invalidations (one physical write per probe)
savepoint mutations;
create temporary view subject as select s.*,q.id task,q.req from pg_temp.nano s join pg_temp.tasks q on q.n=1;

create function pg_temp.mutation(label text, keys text, command text) returns void language plpgsql as $$
declare s pg_temp.nano; before_write jsonb; after_write jsonb; k text; touched integer;
begin
  select * into strict s from pg_temp.nano;
  perform pg_temp.actor(s.owner_id);
  set local role authenticated;
  before_write:=public.get_field_sync_watermarks(s.team,s.ev);
  assert before_write=public.get_field_sync_watermarks(s.team,s.ev),label||': unstable before write';
  reset role;
  execute command;
  get diagnostics touched=row_count;
  assert touched=1,label||': fixture must change exactly one row';
  set local role authenticated;
  after_write:=public.get_field_sync_watermarks(s.team,s.ev);
  if label<>'event revision' then
    assert before_write->'event_revision'=after_write->'event_revision',label||': unexpected event revision bump';
  end if;
  if label<>'schedule revision' then
    assert before_write->'schedule_revision'=after_write->'schedule_revision',label||': unexpected schedule bump';
  end if;
  foreach k in array string_to_array(keys,',') loop
    assert length(before_write->>(k||'_watermark'))>0 and length(after_write->>(k||'_watermark'))>0
      and before_write->>(k||'_watermark')<>after_write->>(k||'_watermark'),label||': stale '||k||'_watermark';
  end loop;
  assert after_write=public.get_field_sync_watermarks(s.team,s.ev),label||': unstable after write';
  reset role;
  assert (select after_write->'event_revision'=to_jsonb(e.last_revision)
    and after_write->'schedule_revision'=to_jsonb(e.field_schedule_revision) from public.events e where e.id=s.ev);
end $$;

select pg_temp.mutation('event revision','field_data',$write$
  update public.events e set last_revision=e.last_revision+1 from nano s where e.id=s.ev
$write$);
select pg_temp.mutation('receipt','field_data',$write$
  insert into private.field_booth_purchase_receipts(id,team_id,event_id,event_day,booth_group_id,hall_id,booth_code,actor_id,outcome,amount_minor,note,products,image_paths)
  select receipt,team,ev,d1,single_id,hall,'AA-01',owner_id,'purchased',500,'receipt','[]','{}' from nano
$write$);
select pg_temp.mutation('receipt member','field_data',$write$
  insert into private.field_booth_purchase_members(receipt_id,task_id,product_key,customer_name,requested,quantity)
  select receipt,task,'Book','Buyer',1,1 from subject
$write$);
select pg_temp.mutation('receipt note edit','field_data',$write$
  update private.field_booth_purchase_receipts r set note='Edited receipt' from nano s where r.id=s.receipt
$write$);
select pg_temp.mutation('cancel member','field_data',$write$
  update private.field_booth_purchase_members m set active=false from subject s where m.receipt_id=s.receipt and m.task_id=s.task
$write$);
select pg_temp.mutation('observed product','field_data',$write$
  insert into private.field_booth_product_edits(team_id,event_id,event_day,booth_id,product_key,roster,fields)
  select team,ev,d1,single_id,'["Book",500,"pcs"]',jsonb_build_object(task::text,'[]'::jsonb),'{"quantity":2}' from subject
$write$);
select pg_temp.mutation('clear observed product','field_data',$write$
  delete from private.field_booth_product_edits p using nano s where p.event_id=s.ev and p.booth_id=s.single_id
$write$);
select pg_temp.mutation('unallocated item','field_data',$write$
  insert into private.field_booth_unallocated_items(id,team_id,event_id,receipt_id,product_key,quantity,amount_minor)
  select extra,team,ev,receipt,'Book',1,500 from nano
$write$);
select pg_temp.mutation('unallocated review','field_data',$write$
  insert into private.field_booth_unallocated_reviews(unallocated_id,revision,action,quantity,amount_minor,note,actor_id)
  select extra,1,'propose',1,400,'review',owner_id from nano
$write$);
select pg_temp.mutation('cancel unallocated review','field_data',$write$
  insert into private.field_booth_unallocated_reviews(unallocated_id,revision,action,quantity,amount_minor,cancelled,note,actor_id)
  select extra,2,'confirm',0,0,true,'cancel',owner_id from nano
$write$);
select pg_temp.mutation('cancel unallocated item','field_data',$write$
  update private.field_booth_unallocated_items u set active=false from nano s where u.id=s.extra
$write$);
select pg_temp.mutation('expense review','field_data',$write$
  insert into private.field_booth_expense_reviews(receipt_id,revision,action,amount_minor,note,actor_id)
  select receipt,1,'propose',400,'review',owner_id from nano
$write$);
select pg_temp.mutation('comment','field_data',$write$
  insert into public.field_task_comments(team_id,event_id,task_id,id,author_id,author_name,body,image_paths,mention_user_ids,mention_all,mention_hall_ids,mention_labels,created_at)
  select team,ev,task,gen_random_uuid(),owner_id,'Owner','Comment','{}','{}',false,'{}','{}',now() from subject
$write$);
select pg_temp.mutation('assignment','field_data',$write$
  insert into private.field_task_assignments(team_id,event_id,task_id,assignee_id) select team,ev,task,runner from subject
$write$);
select pg_temp.mutation('edit comment','field_data',$write$
  update public.field_task_comments c set body='Edited',version=c.version+1 from subject s where c.task_id=s.task
$write$);
select pg_temp.mutation('unassign','field_data',$write$
  delete from private.field_task_assignments a using subject s where a.event_id=s.ev and a.task_id=s.task
$write$);
select pg_temp.mutation('booth note edit','field_data',$write$
  update private.booth_task_notes n set note='Edited',version=n.version+1 from nano s where n.event_id=s.ev and n.event_booth_id=s.single_id
$write$);
select pg_temp.mutation('joined note edit','field_data',$write$
  update private.task_joined_booths j set note='Edited joined',version=j.version+1 from nano s where j.id=s.joined_id
$write$);
select pg_temp.mutation('circle','field_data',$write$
  insert into private.activity_booth_circles(team_id,event_id,event_booth_id,booth_name) select team,ev,single_id,'Circle' from nano
$write$);
select pg_temp.mutation('remove circle','field_data',$write$
  delete from private.activity_booth_circles c using nano s where c.event_id=s.ev and c.event_booth_id=s.single_id
$write$);
select pg_temp.mutation('excluded image edit','field_data',$write$
  update private.activity_booth_catalog_exclusions e set image_refs='["single-detail"]' from nano s where e.event_id=s.ev and e.event_booth_id=s.single_id
$write$);
select pg_temp.mutation('effective request','field_data',$write$
  insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,has_reference_price,priority)
  select team,ev,req,buyer,'Changed',2,false,'normal' from subject
$write$);
select pg_temp.mutation('identity','field_data',$write$
  insert into private.event_customer_identities(team_id,event_id,customer_id,base_name,name_suffix)
  select team,ev,buyer,'Alias','2' from nano on conflict (team_id,event_id,customer_id) do update set base_name='Alias',name_suffix='2'
$write$);
select pg_temp.mutation('event priority mode','field_data',$write$
  update public.events e set priority_mode='five_tier' from nano s where e.id=s.ev
$write$);
select pg_temp.mutation('hall label','field_data',$write$
  update public.halls h set name='Renamed hall' from nano s where h.id=s.hall
$write$);
select pg_temp.mutation('venue label','field_data',$write$
  update public.venues v set name='Renamed venue' from nano s where v.id=s.venue
$write$);
select pg_temp.mutation('single catalog detail','field_data',$write$
  update private.demand_booth_details d set images='[{"path":"changed"}]' from nano s where d.event_id=s.ev and d.event_booth_id=s.single_id
$write$);
select pg_temp.mutation('joined catalog detail','field_data',$write$
  update private.demand_joined_booth_details d set images='[{"path":"changed"}]' from nano s where d.joined_booth_id=s.joined_id
$write$);
select pg_temp.mutation('demand_booth_customer_notes','field_data',$write$
  insert into private.demand_booth_customer_notes(team_id,event_id,event_booth_id,customer_id,note)
  select team,ev,single_id,buyer,'order note' from nano
$write$);
select pg_temp.mutation('demand_order_note_images','field_data',$write$
  insert into private.demand_order_note_images(team_id,event_id,booth_id,customer_id,images)
  select team,ev,single_id,buyer,'[{"url":"https://example.test/order"}]' from nano
$write$);
select pg_temp.mutation('demand_joined_booth_customer_notes','field_data',$write$
  insert into private.demand_joined_booth_customer_notes(team_id,event_id,joined_booth_id,event_booth_id,customer_id,note)
  select team,ev,joined_id,half_a,buyer,'order note' from nano
$write$);
select pg_temp.mutation('demand_joined_order_note_images','field_data',$write$
  insert into private.demand_joined_order_note_images(team_id,event_id,joined_booth_id,event_booth_id,customer_id,images)
  select team,ev,joined_id,half_a,buyer,'[{"url":"https://example.test/order"}]' from nano
$write$);
select pg_temp.mutation('task edit','field_data',$write$
  update public.booth_tasks t set field_order_note_images='["other-order-image"]',version=t.version+1 from subject s where t.id=s.task
$write$);
select pg_temp.mutation('orphan source request','field_data',$write$
  insert into public.source_requests(team_id,event_id,event_booth_id,payload_hash,requested_booth_code,item_name,quantity_requested)
  select team,ev,single_id,repeat('f',64),'AA-01','orphan',1 from nano
$write$);
select pg_temp.mutation('purchase record','field_data',$write$
  insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
  select team,ev,task,req,1,500,'purchased',owner_id from subject
$write$);
select pg_temp.mutation('daily freeze','field_data',$write$
  insert into private.field_settlement_versions(id,team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
  select settlement,team,ev,d1,1,'freeze',owner_id,'Owner','Nano','[]','[]',500 from nano
$write$);
select pg_temp.mutation('settlement proposal','field_data',$write$
  insert into private.field_settlement_proposals(id,team_id,event_id,day,task_id,base_version_id,kind,reason,previous_line,next_line,created_by,created_by_name)
  select proposal,team,ev,d1,task,settlement,'correction','Review','{}','{}',owner_id,'Owner' from subject
$write$);
select pg_temp.mutation('settlement resolution','field_data',$write$
  insert into private.field_settlement_resolutions(proposal_id,resolved_by,action) select proposal,owner_id,'reject' from nano
$write$);
-- Legacy public.settlement_versions is read-only (field_legacy_settlement_creation_guard).
-- The three daily settlement writes above are its supported successors.
select pg_temp.mutation('location mark','marks',$write$
  insert into public.field_location_marks(team_id,event_id,id,event_day,map_id,hall_id,hall_name,actor_id,actor_name)
  select team,ev,gen_random_uuid(),d1,m1,hall,'Hall',owner_id,'Owner' from nano
$write$);
select pg_temp.mutation('mark booth','marks',$write$
  insert into private.field_booth_marks(team_id,event_id,booth_id,user_id) select team,ev,single_id,owner_id from nano
$write$);
select pg_temp.mutation('unmark booth','marks',$write$
  delete from private.field_booth_marks b using nano s where b.event_id=s.ev and b.booth_id=s.single_id
$write$);
select pg_temp.mutation('create route','routes',$write$
  insert into public.field_routes(id,team_id,event_id,event_map_id,name,stops,style,owner_user_id,created_by,updated_by)
  select route,team,ev,m1,'Route',jsonb_build_array(jsonb_build_object('mapId',m1,'boothId',single_id,'boothCode','AA-01')),
    '{"color":"#aa0000","width":2,"opacity":100,"pattern":"solid","arrowHead":"standard","startCap":"none","startCapSize":4,"startOffset":0,"endOffset":0}',owner_id,owner_id,owner_id from nano
$write$);
select pg_temp.mutation('edit route','routes',$write$
  update public.field_routes r set name='Edited',version=r.version+1 from nano s where r.id=s.route
$write$);
select pg_temp.mutation('personal route style','routes',$write$
  insert into public.field_route_user_preferences(user_id,route_id,use_personal_style) select owner_id,route,true from nano
$write$);
select pg_temp.mutation('remove preference','routes',$write$
  delete from public.field_route_user_preferences p using nano s where p.route_id=s.route
$write$);
select pg_temp.mutation('delete route','routes',$write$
  delete from public.field_routes r using nano s where r.id=s.route
$write$);
select pg_temp.mutation('route change','routes',$write$
  insert into public.field_route_changes(team_id,event_id,event_map_id) select team,ev,m1 from nano
$write$);
select pg_temp.mutation('booth reminder','field_data,deferrals',$write$
  insert into public.field_booth_deferrals(team_id,event_id,booth_id,event_day,hall_id,map_id,booth_code,recipient_id,due_at,lead_minutes,message_template,signing_note,audience_kind)
  select team,ev,single_id,d1,hall,m1,'AA-01',owner_id,now(),0,'Return','','all' from nano
$write$);
select pg_temp.mutation('postpone booth reminder','field_data,deferrals',$write$
  update public.field_booth_deferrals d set due_at=d.due_at+interval '1 hour',revision=d.revision+1 from nano s where d.event_id=s.ev
$write$);
select pg_temp.mutation('close booth reminder','field_data,deferrals',$write$
  update public.field_booth_deferrals d set resolution='signed',resolved_at=now(),revision=d.revision+1 from nano s where d.event_id=s.ev
$write$);
select pg_temp.mutation('legacy reminder','deferrals',$write$
  insert into public.field_deferrals(team_id,event_id,task_id,recipient_id,audience_kind,due_at,lead_minutes,message_template)
  select team,ev,task,owner_id,'all',now(),5,'Return' from subject
$write$);
select pg_temp.mutation('postpone legacy reminder','deferrals',$write$
  update public.field_deferrals d set due_at=d.due_at+interval '1 hour',revision=d.revision+1 from subject s where d.task_id=s.task
$write$);
select pg_temp.mutation('remove legacy reminder','deferrals',$write$
  update public.field_deferrals d set removed_at=now(),revision=d.revision+1 from subject s where d.task_id=s.task
$write$);
select pg_temp.mutation('legacy outcome','deferrals',$write$
  insert into private.field_deferral_outcomes(team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note)
  select team,ev,task,3,'cancelled',now(),owner_id,'cancelled' from subject
$write$);
select pg_temp.mutation('schedule revision','deferrals',$write$
  update public.events e set field_schedule_revision=e.field_schedule_revision+1 from nano s where e.id=s.ev
$write$);
rollback to mutations;
release mutations;

-- case: push A - empty subscription short circuit
savepoint push_a;
select pg_temp.prepare_push();
select pg_temp.trip_candidates();
select pg_temp.tick('configured without subscriptions',false);
rollback to push_a;
release push_a;

-- case: push B - subscribed, no due reminder and no targeted chat
savepoint push_b;
select pg_temp.prepare_push();
select pg_temp.subscribe();
select pg_temp.trip_candidates();
select pg_temp.tick('idle subscription',false);
select pg_temp.push_subject('ordinary');
select pg_temp.tick('ordinary chat has no recipient',false);
rollback to push_b;
release push_b;

-- case: push B - finished occurrences, future retry and unexpired lease
savepoint push_finished;
select pg_temp.prepare_push();
select pg_temp.subscribe();
select pg_temp.push_subject('booth');
select pg_temp.push_subject('mention');
insert into private.field_push_deliveries(subscription_id,kind,team_id,event_id,subject_id,occurrence,finished_at)
  select c.subscription_id,c.kind,c.team_id,c.event_id,c.subject_id,c.occurrence,now()
  from pg_temp.nano s cross join lateral private.field_push_candidates(s.extra,null,s.team,s.ev,null) c;
do $$ begin assert (select count(*)=2 and count(distinct kind)=2 from private.field_push_deliveries where subscription_id=(select extra from pg_temp.nano)); end $$;
select pg_temp.trip_candidates();
select pg_temp.tick('both chat and reminder already delivered',false);
update private.field_push_deliveries set finished_at=null,retry_at=now()+interval '1 hour'
  where subscription_id=(select extra from pg_temp.nano) and kind='chat';
select pg_temp.tick('future retry',false);
update private.field_push_deliveries set retry_at=now()-interval '1 minute',lease_until=now()+interval '1 minute'
  where subscription_id=(select extra from pg_temp.nano) and kind='chat';
select pg_temp.tick('live lease wins over past retry_at',false);
rollback to push_finished;
release push_finished;

-- case: push C - bootstrap without config or subscriptions
savepoint push_init;
select pg_temp.prepare_push();
set local nano.config_visible='no';
select pg_temp.tick('VAPID initialization',true);
rollback to push_init;
release push_init;

-- case: push C - booth
savepoint push_positive;
select pg_temp.prepare_push();
select pg_temp.subscribe();
select pg_temp.push_subject('booth');
select pg_temp.tick('booth is deliverable',true);
rollback to push_positive;
release push_positive;

-- case: push C - legacy
savepoint push_positive;
select pg_temp.prepare_push();
select pg_temp.subscribe();
select pg_temp.push_subject('legacy');
select pg_temp.tick('legacy is deliverable',true);
rollback to push_positive;
release push_positive;

-- case: push C - mention
savepoint push_positive;
select pg_temp.prepare_push();
select pg_temp.subscribe();
select pg_temp.push_subject('mention');
select pg_temp.tick('mention is deliverable',true);
rollback to push_positive;
release push_positive;

-- case: push C - rescue
savepoint push_positive;
select pg_temp.prepare_push();
select pg_temp.subscribe();
select pg_temp.push_subject('rescue');
select pg_temp.tick('rescue is deliverable',true);
rollback to push_positive;
release push_positive;

-- case: push C - hall
savepoint push_positive;
select pg_temp.prepare_push();
select pg_temp.subscribe();
select pg_temp.push_subject('hall');
select pg_temp.tick('hall is deliverable',true);
rollback to push_positive;
release push_positive;

-- case: push C - rescue kind alone passes the preflight
savepoint push_positive;
select pg_temp.prepare_push();
select pg_temp.subscribe();
select pg_temp.push_subject('rescue_only');
select pg_temp.tick('rescue kind without a materialized mention should wake the worker',true);
rollback to push_positive;
release push_positive;

-- case: push C - venue
savepoint push_positive;
select pg_temp.prepare_push();
select pg_temp.subscribe();
select pg_temp.push_subject('venue');
select pg_temp.tick('venue is deliverable',true);
rollback to push_positive;
release push_positive;

-- case: push C - due retry and expired lease, independently of fresh candidates
savepoint push_retry;
select pg_temp.prepare_push();
select pg_temp.subscribe();
insert into private.field_push_deliveries(subscription_id,kind,team_id,event_id,subject_id,occurrence,retry_at)
  select extra,'chat',team,ev,gen_random_uuid(),'',now()-interval '1 second' from pg_temp.nano;
select pg_temp.tick('due durable retry',true);
update private.field_push_deliveries set retry_at=now()+interval '1 hour',lease_until=now()-interval '1 second'
  where subscription_id=(select extra from pg_temp.nano);
select pg_temp.tick('expired lease despite future retry_at',true);
rollback to push_retry;
release push_retry;


select metric,round(ms,2) as elapsed_ms from pg_temp.timings;
rollback;
