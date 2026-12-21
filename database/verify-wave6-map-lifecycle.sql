begin;

-- All IDs, users, maps and purchase evidence are local to this transaction.
do $verify$
declare
  tm uuid := gen_random_uuid();
  other_team uuid := gen_random_uuid();
  ev uuid := gen_random_uuid();
  undated uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid();
  runner uuid := gen_random_uuid();
  viewer uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  actor uuid;
  va uuid := gen_random_uuid();
  vb uuid := gen_random_uuid();
  ha uuid := gen_random_uuid();
  ha2 uuid := gen_random_uuid();
  hb uuid := gen_random_uuid();
  hall uuid;
  src uuid := gen_random_uuid();
  src2 uuid := gen_random_uuid();
  src3 uuid := gen_random_uuid();
  draft uuid;
  d1 date := '2026-12-28';
  d2 date := '2026-12-29';
  d3 date := '2026-12-30';
  file_data jsonb := '{
    "format":"stallrun.map-template.v1","name":"Original",
    "numbering":{"format":"compact","numberWidth":2,"splitNumbering":"suffix"},
    "cells":[
      {"id":"one","number":1,"prefix":"あ","split":"double","splitDirection":"vertical",
       "geometry":{"x":0,"y":0,"width":0.3,"height":0.4}},
      {"id":"two","number":2,"prefix":"あ","split":"double","splitDirection":"vertical",
       "geometry":{"x":0.4,"y":0,"width":0.3,"height":0.4}}
    ]}';
  before_source jsonb;
  before_map jsonb;
  op uuid;
  plans jsonb;
  res jsonb;
  replay jsonb;
  map1 uuid;
  map2 uuid;
  shared_version uuid;
  cfg1 integer;
  cfg2 integer;
  booth_ids uuid[];
  codes text[] := array['あ01a','あ01b','あ02ab'];
  task_ids uuid[] := array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  req_ids uuid[] := array[gen_random_uuid(),gen_random_uuid(),gen_random_uuid()];
  cust uuid := gen_random_uuid();
  demand uuid := gen_random_uuid();
  pair_id uuid;
  route uuid := gen_random_uuid();
  check_name text;
  expected text;
  snapshot jsonb;
  expected_order uuid[];
  i integer;
begin
  insert into auth.users(id,is_anonymous) select x,false from unnest(array[owner_id,runner,viewer,outsider]) x;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','is_anonymous',false)::text,true);
  insert into public.teams(id,name,created_by) values (tm,'Wave 6',owner_id),(other_team,'Outside',outsider);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (tm,owner_id,'owner','Owner'),(tm,runner,'member','Runner'),(tm,viewer,'guest','Viewer'),
    (other_team,outsider,'owner','Outside');
  insert into public.events(id,team_id,name,status,membership_mode)
    values (ev,tm,'Three days','active','selected'),(undated,tm,'Undated','draft','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (tm,ev,owner_id,'owner'),(tm,ev,runner,'runner'),(tm,ev,viewer,'viewer'),(tm,undated,owner_id,'owner');
  insert into public.event_days(team_id,event_id,day) values (tm,ev,d1),(tm,ev,d2),(tm,ev,d3);
  insert into public.venues(team_id,id,name) values (tm,va,'A'),(tm,vb,'B');
  insert into public.halls(team_id,id,venue_id,name) values (tm,ha,va,'A1'),(tm,ha2,va,'A2'),(tm,hb,vb,'B1');
  for hall,draft in select * from (values (ha,src),(ha2,src2),(hb,src3)) f(h,s) loop
    insert into private.map_drafts(owner_id,team_id,id,revision,hall_id) values (owner_id,tm,draft,1,hall);
    insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,saved_by,hall_id)
      values (owner_id,tm,draft,1,gen_random_uuid(),file_data,private.map_library_hall_location(tm,hall,true),owner_id,hall);
  end loop;
  select jsonb_agg(jsonb_build_array(to_jsonb(d),to_jsonb(s)) order by s.revision) into before_source
    from private.map_drafts d join private.map_draft_versions s on s.draft_id = d.id where d.id = src;

  -- One undated hall. Exercise both representations of an undated target.
  plans := '[{"eventDay":null,"expectedConfigurationRevision":0}]';
  res := public.apply_activity_map_with_preferences(tm,undated,ha,src,1,plans,gen_random_uuid());
  if res#>>'{results,0,mapName}' is distinct from 'Original' or res#>>'{results,0,boothHyphenated}' is distinct from 'false'
    then raise exception 'Source preferences were lost'; end if;
  draft := (res#>>'{results,0,configuration,draft_id}')::uuid;
  set constraints public.event_map_complete immediate;
  set constraints public.event_map_complete deferred;
  op := gen_random_uuid();
  res := public.unapply_activity_map(tm,undated,ha,null,op);
  if not (res @> '{"unapplied":true,"eventDays":[null],"unappliedMapCount":1,"unmappedTaskCount":0,
      "configurations":[{"draft_id":null,"published_map_id":null,"source_template_id":null}]}')
    or (select count(*) from public.list_event_map_configuration_for_days(tm,undated)
      where hall_id = ha and event_day is null and draft_id is null and published_map_id is null) <> 1
    or not exists (select from private.map_drafts where id = draft and event_id = undated and archived_at is not null)
    or exists (select from public.map_templates where event_id = undated)
    or public.unapply_activity_map(tm,undated,ha,array[null::date],op) is distinct from res then
    raise exception 'Undated single-hall unapply failed: %',res;
  end if;

  -- Uniform two-day publish, then remove just one reference to the shared version.
  plans := '[{"eventDay":"2026-12-28","expectedConfigurationRevision":0,"mapName":"  Uniform  ","boothHyphenated":true},
             {"eventDay":"2026-12-29","expectedConfigurationRevision":0,"mapName":"Uniform","boothHyphenated":true}]';
  op := gen_random_uuid();
  res := public.apply_activity_map_with_preferences(tm,ev,ha,src,1,plans,op);
  map1 := (res#>>'{results,0,mapId}')::uuid;
  map2 := (res#>>'{results,1,mapId}')::uuid;
  select to_jsonb(m),m.template_version_id into strict before_map,shared_version from public.event_maps m where id = map2;
  if public.apply_activity_map_with_preferences(tm,ev,ha,src,1,plans,op) is distinct from res
    or (select count(*) from public.event_maps m join public.event_booths b on b.event_map_id=m.id
        where m.id in (map1,map2) and m.template_version_id=shared_version and m.name='Uniform'
          and b.normalized_booth_code='あ-01a') <> 2
    or (select count(distinct draft_id) from private.event_map_halls where event_id=ev and draft_id<>src) <> 2
    or (select jsonb_array_length(changes) from public.event_changes where event_id=ev and op_id=op) is distinct from 2
    or (select count(*) from public.operation_receipts where event_id=ev and op_id=op) <> 1
    or (select count(*) from private.map_asset_command_receipts where event_id=ev and operation_id=op) <> 1 then
    raise exception 'Uniform CoW apply or replay failed: %',res;
  end if;
  set constraints public.event_map_complete immediate;
  set constraints public.event_map_complete deferred;
  op := gen_random_uuid();
  res := public.unapply_activity_map(tm,ev,ha,array[d1],op);
  if public.unapply_activity_map(tm,ev,ha,array[d1],op) is distinct from res
    or not (res @> '{"unapplied":true,"unappliedMapCount":1}')
    or exists (select from public.event_maps where id=map1)
    or (select to_jsonb(m) from public.event_maps m where id=map2) is distinct from before_map
    or not exists (select from public.template_versions where id=shared_version)
    or (select count(*) from public.event_booths where event_map_id=map2) <> 4
    or not exists (select from public.list_event_map_configuration_for_days(tm,ev)
        where hall_id=ha and event_day=d1 and draft_id is null and published_map_id is null) then
    raise exception 'Day 1 removal damaged the shared map or attachment';
  end if;
  res := public.unapply_activity_map(tm,ev,ha,array[d2],gen_random_uuid());
  if exists (select from public.template_versions where id=shared_version) then
    raise exception 'Last reference failed to release the shared version';
  end if;
  select revision into strict cfg1 from private.event_map_halls where event_id=ev and hall_id=ha and event_day=d1;
  select revision into strict cfg2 from private.event_map_halls where event_id=ev and hall_id=ha and event_day=d2;
  plans := jsonb_set(jsonb_set(plans,'{0,expectedConfigurationRevision}',to_jsonb(cfg1)),
    '{1,expectedConfigurationRevision}',to_jsonb(cfg2)) ||
    '{"eventDay":"2026-12-30","expectedConfigurationRevision":0,"mapName":"最終日特設","boothHyphenated":false}'::jsonb;

  op := gen_random_uuid();
  begin
    perform public.apply_activity_map_with_preferences(tm,ev,ha,src,1,
      jsonb_set(plans,'{1,expectedConfigurationRevision}','0'),op);
    raise exception 'Stale second day accepted';
  exception when sqlstate 'PT409' then null;
  end;
  if exists (select from public.event_maps where event_id=ev)
    or exists (select from private.map_drafts where event_id=ev and archived_at is null)
    or exists (select from public.event_changes where op_id=op)
    or exists (select from private.map_asset_command_receipts where operation_id=op) then
    raise exception 'Partial multi-day apply leaked';
  end if;
  res := public.apply_activity_map_with_preferences(tm,ev,ha,src,1,plans,op);
  map1 := (res#>>'{results,0,mapId}')::uuid;
  select template_version_id into strict shared_version from public.event_maps where id=map1;
  if jsonb_array_length(res->'results') <> 3 or (select count(*) from public.event_maps m
    join public.event_booths b on b.event_map_id=m.id where m.event_id=ev and m.hall_id=ha and
      ((m.event_day in (d1,d2) and m.template_version_id=shared_version and m.name='Uniform'
        and m.numbering_rules->>'format'='hyphenated' and b.normalized_booth_code='あ-01a')
       or (m.event_day=d3 and m.template_version_id<>shared_version and m.name='最終日特設'
        and m.numbering_rules->>'format'='compact' and b.normalized_booth_code='あ01a'))) <> 3 then
    raise exception 'Multi-day separator isolation failed';
  end if;
  set constraints public.event_map_complete immediate;
  set constraints public.event_map_complete deferred;

  -- Saving a name-only edit to Day 1's draft must NOT overwrite Day 3's compact separator.
  declare
    d1_draft_id uuid;
    d1_draft_rev integer;
    d1_draft_file jsonb;
    d1_draft_loc jsonb;
  begin
    select draft_id into strict d1_draft_id from private.event_map_halls where event_id=ev and hall_id=ha and event_day=d1;
    select revision, file, location into strict d1_draft_rev, d1_draft_file, d1_draft_loc
      from private.map_draft_versions where draft_id=d1_draft_id order by revision desc limit 1;
    perform public.save_map_draft(tm, ev, d1_draft_id, d1_draft_rev,
      jsonb_set(d1_draft_file, '{name}', '"Uniform Renamed"'), d1_draft_loc, null, gen_random_uuid());
    if (select numbering_rules->>'format' from public.event_maps where event_id=ev and hall_id=ha and event_day=d3) <> 'compact' then
      raise exception 'Name-only save on Day 1 clobbered Day 3 separator format';
    end if;
  end;

  -- A standalone request, a customer demand and a joined pair on distinct units.
  booth_ids := array(select id from public.event_booths where event_map_id=map1 order by normalized_booth_code);
  insert into private.demand_customers(team_id,id,source_system,customer_ref,display_name)
    values (tm,cust,'wave6',cust::text,'Customer');
  insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
    values (tm,ev,demand,booth_ids[2],cust,'normal');
  insert into private.demand_booth_customer_notes(team_id,event_id,event_booth_id,customer_id,note)
    values (tm,ev,booth_ids[2],cust,'請保留客戶重要備註');
  insert into private.task_joined_booths(team_id,event_id,event_map_id,booth_a_id,booth_b_id)
    values (tm,ev,map1,booth_ids[3],booth_ids[4]) returning id into pair_id;
  for i in 1..3 loop
    insert into public.source_requests(team_id,event_id,id,payload_hash,requested_booth_code,item_name,quantity_requested,
      event_booth_id,customer_id,customer_demand_id,joined_booth_id)
      values (tm,ev,req_ids[i],repeat(i::text,64),replace(codes[i],'あ','あ-'),'Test item',1,
        booth_ids[i],case when i=2 then cust end,case when i=2 then demand end,case when i=3 then pair_id end);
    insert into public.booth_tasks(team_id,event_id,id,source_request_id,event_booth_id)
      values (tm,ev,task_ids[i],req_ids[i],booth_ids[i]);
  end loop;
  -- Also create a task originally on Day 1 relocated to a Day 2 joined booth, and a task relocated by code on Day 1.
  declare
    reloc_d2_task uuid := gen_random_uuid();
    reloc_d2_req uuid := gen_random_uuid();
    reloc_d1_task uuid := gen_random_uuid();
    reloc_d1_req uuid := gen_random_uuid();
    d2_map_id uuid;
    d2_booths uuid[];
    d2_pair uuid;
    preview_res jsonb;
    second_ver uuid;
  begin
    select id into strict d2_map_id from public.event_maps where event_id=ev and hall_id=ha and event_day=d2;
    d2_booths := array(select id from public.event_booths where event_map_id=d2_map_id order by normalized_booth_code);
    insert into private.task_joined_booths(team_id,event_id,event_map_id,booth_a_id,booth_b_id)
      values (tm,ev,d2_map_id,d2_booths[3],d2_booths[4]) returning id into d2_pair;
    insert into public.source_requests(team_id,event_id,id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
      values (tm,ev,reloc_d2_req,repeat('8',64),'あ-01a','Moved to D2',1,booth_ids[1]);
    insert into public.booth_tasks(team_id,event_id,id,source_request_id,event_booth_id,field_location_day,field_location_hall_id,field_location_code,field_joined_booth_id)
      values (tm,ev,reloc_d2_task,reloc_d2_req,booth_ids[1],d2,ha,'あ-02ab',d2_pair);
    insert into public.source_requests(team_id,event_id,id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
      values (tm,ev,reloc_d1_req,repeat('9',64),'あ-01a','Relocated on D1',1,booth_ids[1]);
    insert into public.booth_tasks(team_id,event_id,id,source_request_id,event_booth_id,field_location_day,field_location_hall_id,field_location_code)
      values (tm,ev,reloc_d1_task,reloc_d1_req,booth_ids[1],d1,ha,'あ-01b');

    -- Preference-aware preview must match the final apply RPC with zero false positives.
    preview_res := public.preview_activity_map_replacement_with_preferences(tm,ev,map1,src,1,false);
    if preview_res->'blocked' <> '[]'::jsonb or preview_res->>'template_version_id' <> shared_version::text then
      raise exception 'Preference preview disagreed with apply: %', preview_res;
    end if;

    insert into public.field_routes(id,team_id,event_id,event_map_id,name,stops,style,owner_user_id,created_by,updated_by)
      values (route,tm,ev,map1,'Route',jsonb_build_array(jsonb_build_object('mapId',map1,'boothId',booth_ids[1],'boothCode','あ-01a')),
        '{"color":"#112233","opacity":90,"width":2,"pattern":"solid","arrowHead":"standard","startCap":"circle",
          "startCapSize":8,"startOffset":0,"endOffset":0}',owner_id,owner_id,owner_id);
    select revision into strict cfg1 from private.event_map_halls where event_id=ev and hall_id=ha and event_day=d1;
    plans := jsonb_build_array(jsonb_build_object('eventDay',d1,'expectedConfigurationRevision',cfg1,'mapName','Replacement',
      'boothHyphenated',false,'replaceMapId',map1,'expectedVersionId',shared_version));
    op := gen_random_uuid();
    res := public.apply_activity_map_with_preferences(tm,ev,ha,src,1,plans,op);
    if res#>>'{results,0,action}' is distinct from 'replace'
      or public.apply_activity_map_with_preferences(tm,ev,ha,src,1,plans,op) is distinct from res
      or not exists (select from public.event_maps where id=map1 and name='Replacement' and template_version_id<>shared_version)
      or not exists (select from public.event_maps where event_id=ev and event_day=d2 and template_version_id=shared_version)
      or (select count(*) from public.booth_tasks t join public.event_booths b on b.id=t.event_booth_id
        where t.id=any(task_ids) and b.id=booth_ids[array_position(task_ids,t.id)] and b.event_map_id=map1
          and b.normalized_booth_code in ('あ01a','あ01b','あ02a')) <> 3
      or (select stops#>>'{0,boothCode}' from public.field_routes where id=route) is distinct from 'あ01a'
      or not exists (select from private.event_map_replacements where map_id=map1 and previous_version_id=shared_version) then
      raise exception 'Live replacement lost tasks, route labels or version history';
    end if;
    -- Relocated single-booth task on Day 1 must stay mapped toあ01b after separator change.
    if not exists (select from private.field_task_locations where task_id=reloc_d1_task and map_id=map1
      and mapped_booth_id=booth_ids[2] and booth_code='あ01b') then
      raise exception 'Relocated Day 1 task lost mapping after separator replacement';
    end if;

    -- Repeated replacement (compact -> compact name-only) must still preserve booth identity for hyphenated requests.
    select template_version_id into strict second_ver from public.event_maps where id=map1;
    select revision into strict cfg1 from private.event_map_halls where event_id=ev and hall_id=ha and event_day=d1;
    preview_res := public.preview_activity_map_replacement_with_preferences(tm,ev,map1,src,1,false);
    if preview_res->'blocked' <> '[]'::jsonb then
      raise exception 'Repeated separator preview failed: %', preview_res;
    end if;
    plans := jsonb_build_array(jsonb_build_object('eventDay',d1,'expectedConfigurationRevision',cfg1,'mapName','Replacement 2',
      'boothHyphenated',false,'replaceMapId',map1,'expectedVersionId',second_ver));
    res := public.apply_activity_map_with_preferences(tm,ev,ha,src,1,plans,gen_random_uuid());
    if not exists (select from public.event_maps where id=map1 and name='Replacement 2') then
      raise exception 'Repeated replacement failed';
    end if;

    -- Stale expected target must be rejected with PT409 before deleting anything.
    begin
      perform public.unapply_activity_map(tm,ev,ha,array[d1],gen_random_uuid(),true,5,
        jsonb_build_array(jsonb_build_object('eventDay',d1,'expectedConfigurationRevision',cfg1,'expectedMapId',map1,'expectedVersionId',shared_version)));
      raise exception 'Stale expected target was accepted';
    exception when sqlstate 'PT409' then null;
    end;

    -- Savepoint to prove unapplying Day 1 preserves Day-2 relocated joined booth, customer note, and rebound-task guard.
    -- Remove our two extra test tasks after verifying Day-2 anchor preservation in a nested subtransaction, or verify inline!
    -- Wait: let's keep reloc_d2_task & reloc_d1_task clean by testing their unapply behavior in a subtransaction that rolls back,
    -- so the subsequent 3-task assertions below remain exact!
    begin
      select revision into strict cfg1 from private.event_map_halls where event_id=ev and hall_id=ha and event_day=d1;
      select template_version_id into strict second_ver from public.event_maps where id=map1;
      res := public.unapply_activity_map(tm,ev,ha,array[d1],gen_random_uuid(),true,5,
        jsonb_build_array(jsonb_build_object('eventDay',d1,'expectedConfigurationRevision',cfg1,'expectedMapId',map1,'expectedVersionId',second_ver)));
      if not (res @> '{"unapplied":true}') then raise exception 'Unapply with expected targets failed: %', res; end if;
      -- Day-2 relocated task MUST still be bound to Day-2 joined booth!
      if not exists (select from public.booth_tasks where id=reloc_d2_task and field_joined_booth_id=d2_pair and event_booth_id is null)
        or not exists (select from private.field_task_locations where task_id=reloc_d2_task and map_id=d2_map_id and joined_booth_id=d2_pair and mapped_booth_id is not null) then
        raise exception 'Unapplying Day 1 cleared Day 2 relocated joined booth anchor';
      end if;
      -- Customer imported order note MUST survive unapply!
      if not exists (select from private.list_demand_tasks(tm,ev,null) x
        where x->>'taskId' = task_ids[2]::text and x#>>'{importedOrderNote,text}' = '請保留客戶重要備註') then
        raise exception 'Imported customer order note lost after unapply';
      end if;
      -- Reapply Day 1, mark rebound single-booth task as purchased, and verify a second unapply refuses with purchased_tasks!
      cfg1 := (res#>>'{configurations,0,configuration_revision}')::integer;
      res := public.apply_activity_map_with_preferences(tm,ev,ha,src,1,
        jsonb_build_array(jsonb_build_object('eventDay',d1,'expectedConfigurationRevision',cfg1)), gen_random_uuid());
      -- Count check on rebound tasks: reloc_d1_task + 3 original tasks = 4 tasks on Day 1 (reloc_d2_task is on Day 2)
      res := public.unapply_activity_map(tm,ev,ha,array[d1],gen_random_uuid(),false,null);
      if not (res @> '{"unapplied":false,"reason":"active_tasks","activeTaskCount":4}') then
        raise exception 'Rebound tasks undercounted on second unapply: %', res;
      end if;
      update public.booth_tasks set result_status='purchased' where id=task_ids[1];
      res := public.unapply_activity_map(tm,ev,ha,array[d1],gen_random_uuid(),true,4);
      if not (res @> '{"unapplied":false,"reason":"purchased_tasks"}') then
        raise exception 'Purchased rebound single-booth task bypassed unapply guard: %', res;
      end if;
      raise sqlstate 'P6002' using message='Roll back nested Wave 6 review checks';
    exception when sqlstate 'P6002' then null;
    end;

    -- Clean up the two extra relocation tasks so the main 3-task guard loop below starts with exactly 3 tasks.
    insert into private.event_purge_locks(team_id,event_id) values (tm,ev);
    delete from public.booth_tasks where id in (reloc_d2_task, reloc_d1_task);
    delete from public.source_requests where id in (reloc_d2_req, reloc_d1_req);
    delete from private.task_joined_booths where id = d2_pair;
    delete from private.event_purge_locks where team_id=tm and event_id=ev and transaction_id=txid_current();
  end;

  -- Each evidence type is independently sufficient. Roll back just its fixture.
  select to_jsonb(m) into strict before_map from public.event_maps m where id=map1;
  foreach check_name in array array['freeze','record','status','receipt','archived','provisional'] loop
    op := gen_random_uuid();
    expected := case when check_name='freeze' then 'settled_day' else 'purchased_tasks' end;
    begin
      case check_name
        when 'freeze' then
          insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,
            event_name,lines,adjustments,actual_minor)
            values (tm,ev,d1,1,'freeze',owner_id,'Owner','Three days','[]','[]',0);
        when 'record' then
          insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
            values (tm,ev,task_ids[1],req_ids[1],1,500,'purchased',owner_id);
        when 'status' then
          update public.booth_tasks set result_status='purchased' where id=task_ids[1];
        when 'receipt' then
          insert into private.field_booth_purchase_receipts(team_id,event_id,event_day,booth_group_id,hall_id,
            booth_code,actor_id,outcome,note,products,image_paths)
            values (tm,ev,d1,booth_ids[1],ha,codes[1],owner_id,'purchased','','[]','{}');
        when 'archived' then
          update public.booth_tasks set archived_at=clock_timestamp(),result_status='purchased' where id=task_ids[1];
        when 'provisional' then
          update public.booth_tasks set provisional_result='partial' where id=task_ids[1];
      end case;
      res := public.unapply_activity_map(tm,ev,ha,array[d1],op,true);
      if res->>'reason' is distinct from expected or res->'unapplied' is distinct from 'false'::jsonb
        or (select to_jsonb(m) from public.event_maps m where id=map1) is distinct from before_map
        or (select count(*) from public.event_booths where event_map_id=map1) <> 4
        or exists (select from public.operation_receipts where op_id=op)
        or exists (select from private.map_asset_command_receipts where operation_id=op) then
        raise exception 'Guard % failed: %',check_name,res;
      end if;
      raise sqlstate 'P6001' using message='Roll back guard fixture';
    exception when sqlstate 'P6001' then null;
    end;
  end loop;

  op := gen_random_uuid();
  res := public.unapply_activity_map(tm,ev,ha,array[d1],op);
  replay := public.unapply_activity_map(tm,ev,ha,array[d1],op,true,2);
  if not (res @> '{"unapplied":false,"reason":"active_tasks","activeTaskCount":3}') or replay is distinct from res
    or (select to_jsonb(m) from public.event_maps m where id=map1) is distinct from before_map
    or exists (select from public.operation_receipts where op_id=op)
    or exists (select from private.map_asset_command_receipts where operation_id=op) then
    raise exception 'Missing active task count guard: %',res;
  end if;
  begin
    update private.customer_demands set event_booth_id=null where id=demand;
    raise exception 'Customer demand was mutable outside purge';
  exception when check_violation then null;
  end;
  res := public.unapply_activity_map(tm,ev,ha,array[d1],op,true,3);
  if not (res @> '{"unapplied":true,"activeTaskCount":3,"unmappedTaskCount":3,"unappliedMapCount":1}')
    or public.unapply_activity_map(tm,ev,ha,array[d1],op,true,3) is distinct from res
    or exists (select from public.event_maps where id=map1)
    or exists (select from private.event_map_replacements where map_id=map1)
    or exists (select from private.event_purge_locks where event_id=ev)
    or (select count(*) from public.source_requests where id=any(req_ids) and joined_booth_id is null and event_booth_id is null) <> 3
    or not exists (select from private.customer_demands where id=demand and event_booth_id is null and customer_id=cust)
    or (select count(*) from public.booth_tasks t join private.field_task_locations l on l.task_id=t.id
        where t.id=any(task_ids) and t.event_booth_id is null and t.field_joined_booth_id is null and t.field_location_booth_id is null
          and t.field_location_day=d1 and t.field_location_hall_id=ha and t.field_location_code=codes[array_position(task_ids,t.id)]
          and l.booth_code=t.field_location_code and l.mapped_booth_id is null and l.map_id is null) <> 3 then
    raise exception 'Retained task locations or immutable sources lost: %',res;
  end if;
  for snapshot in
    select jsonb_agg(x) from private.list_demand_tasks(tm,ev,null) x
    union all select private.field_snapshot(tm,ev)->'tasks'
    union all select private.field_edits_snapshot(tm,ev)->'tasks'
  loop
    if (select count(distinct x->>'taskId') from jsonb_array_elements(snapshot) x
      where (x->>'taskId')::uuid=any(task_ids) and x->'boothIsMapped'='false'::jsonb) <> 3 then
      raise exception 'Unmapped tasks missing from read: %',snapshot;
    end if;
  end loop;
  cfg1 := (res#>>'{configurations,0,configuration_revision}')::integer;
  plans := jsonb_build_array(jsonb_build_object('eventDay',d1,'expectedConfigurationRevision',cfg1));
  res := public.apply_activity_map_with_preferences(tm,ev,ha,src,1,plans,gen_random_uuid());
  map1 := (res#>>'{results,0,mapId}')::uuid;
  if (select count(*) from private.field_task_locations l where l.task_id=any(task_ids)
    and l.map_id=map1 and l.mapped_booth_id is not null and l.booth_code=codes[array_position(task_ids,l.task_id)]) <> 3 then
    raise exception 'Matching booth codes were not rebound';
  end if;

  -- A day-wide order that differs from alphabetical order at both levels.
  plans := jsonb_build_array(jsonb_build_object('eventDay',d1,'expectedConfigurationRevision',0));
  perform public.apply_activity_map_with_preferences(tm,ev,ha2,src2,1,plans,gen_random_uuid());
  perform public.apply_activity_map_with_preferences(tm,ev,hb,src3,1,plans,gen_random_uuid());
  op := gen_random_uuid();
  res := public.reorder_activity_map_locations(tm,ev,'venue',array[vb,va],null,0,op);
  if res->>'orderRevision' is distinct from '1'
    or public.reorder_activity_map_locations(tm,ev,'venue',array[vb,va],null,0,op) is distinct from res then
    raise exception 'Venue reorder replay failed';
  end if;
  begin
    perform public.reorder_activity_map_locations(tm,ev,'hall',array[ha2,ha],va,0,gen_random_uuid());
    raise exception 'Stale location revision accepted';
  exception when sqlstate 'PT409' then null;
  end;
  begin
    perform public.reorder_activity_map_locations(tm,ev,'hall',array[hb,ha],va,1,gen_random_uuid());
    raise exception 'Hall from wrong venue accepted';
  exception when foreign_key_violation then null;
  end;
  op := gen_random_uuid();
  res := public.reorder_activity_map_locations(tm,ev,'hall',array[ha2,ha],va,1,op);
  if res->>'orderRevision' is distinct from '2'
    or public.reorder_activity_map_locations(tm,ev,'hall',array[ha2,ha],va,1,op) is distinct from res then
    raise exception 'Hall reorder replay failed';
  end if;
  res := public.list_activity_map_venues(tm,ev);
  if res->>'orderRevision' is distinct from '2' or res->'venues' is distinct from jsonb_build_array(
      jsonb_build_object('id',vb,'name','B','sortOrder',0),jsonb_build_object('id',va,'name','A','sortOrder',1))
    or res->'hallOrders' is distinct from jsonb_build_object(ha2::text,0,ha::text,1) then
    raise exception 'Venue list order or hall orders incorrect: %',res;
  end if;
  expected_order := array[hb,ha2,ha,ha,ha];
  if array(select hall_id from public.list_event_map_configuration(tm,ev)) is distinct from expected_order[1:3]
    or array(select hall_id from public.list_event_map_configuration_for_days(tm,ev)) is distinct from expected_order
    or array(select hall_id from public.list_event_map_configuration_summaries(tm,ev)) is distinct from expected_order then
    raise exception 'Configuration order differs';
  end if;
  res := public.list_event_maps_ordered(tm,ev);
  if array(select (x#>>'{hall,id}')::uuid from jsonb_array_elements(res) x) is distinct from expected_order
    or res#>>'{1,hall,sort_order}' is distinct from '0' or res#>>'{1,hall,venue,sort_order}' is distinct from '1'
    or res#>>'{1,venue_sort_order}' is distinct from '1' or res#>>'{1,hall_sort_order}' is distinct from '0'
    or res#>>'{4,event_day}' is distinct from d3::text then
    raise exception 'Published map order differs: %',res;
  end if;
  for snapshot in select public.task_entry_catalog_sparse(tm,ev) union all select private.task_entry_catalog(tm,ev) loop
    if array(select (x->>'id')::uuid from jsonb_array_elements(snapshot->'halls') x) is distinct from expected_order
      or snapshot#>>'{halls,1,venueSortOrder}' is distinct from '1' or snapshot#>>'{halls,1,hallSortOrder}' is distinct from '0'
      then raise exception 'Task catalog order differs: %',snapshot->'halls'; end if;
  end loop;
  if (select jsonb_agg(jsonb_build_array(to_jsonb(d),to_jsonb(s)) order by s.revision)
      from private.map_drafts d join private.map_draft_versions s on s.draft_id=d.id where d.id=src)
      is distinct from before_source then
    raise exception 'Team template or version history changed';
  end if;

  -- Validate the actual public grants and role checks, including a foreign team owner.
  set local role authenticated;
  foreach actor in array array[runner,viewer,outsider] loop
    perform set_config('request.jwt.claim.sub',actor::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
    if actor <> outsider and jsonb_array_length(public.list_event_maps_ordered(tm,ev)) <> 5 then
      raise exception 'Participant cannot see live maps';
    end if;
    begin
      perform public.unapply_activity_map(tm,ev,ha,array[d1],gen_random_uuid());
      raise exception 'Unapply allowed for %',actor;
    exception when sqlstate '42501' then
      if sqlerrm <> 'The map asset workspace is unavailable.' then raise; end if;
    end;
    begin
      perform public.apply_activity_map_with_preferences(tm,ev,ha,src,1,plans,gen_random_uuid());
      raise exception 'Apply allowed for %',actor;
    exception when sqlstate '42501' then
      if sqlerrm <> 'The map asset workspace is unavailable.' then raise; end if;
    end;
    begin
      perform public.reorder_activity_map_locations(tm,ev,'venue',array[va,vb],null,2,gen_random_uuid());
      raise exception 'Reorder allowed for %',actor;
    exception when sqlstate '42501' then
      if sqlerrm <> 'The map asset workspace is unavailable.' then raise; end if;
    end;
  end loop;
  reset role;
end;
$verify$;

set constraints all immediate;
select 'v060_wave6_map_lifecycle_verified' as verification;
rollback;
