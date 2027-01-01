begin;
set local plpgsql.check_asserts = on;

create temporary table fixture (
  team uuid default gen_random_uuid(), ev uuid default gen_random_uuid(), owner_id uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(), east uuid default gen_random_uuid(), west uuid default gen_random_uuid(),
  south uuid default gen_random_uuid(), day1 date default '2099-12-29', day2 date default '2099-12-30'
) on commit drop;
insert into fixture default values;
create temporary table hall_maps (
  hall uuid, day date, template uuid, map_id uuid, draft uuid, booth uuid, task uuid, request_id uuid,
  primary key (hall,day)
) on commit drop;
grant select on fixture,hall_maps to authenticated;
create function pg_temp.login(who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',who::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',who,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $setup$
declare f fixture; h record; d date; template_id uuid; map_ uuid; booth_ uuid; draft_ uuid;
  customer uuid := gen_random_uuid(); demand uuid; req uuid; task_ uuid;
  file_ jsonb := '{"format":"stallrun.map-template.v1","name":"C109","numbering":{"format":"compact","numberWidth":2},
    "cells":[{"id":"cell-a","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0,"y":0,"width":0.1,"height":0.1}}]}';
begin
  select * into strict f from fixture;
  insert into auth.users(id) values (f.owner_id);
  insert into public.teams(id,name,created_by) values (f.team,'C109 team',f.owner_id);
  insert into public.team_members(team_id,user_id,role,display_name) values(f.team,f.owner_id,'owner','Owner');
  insert into public.events(id,team_id,name) values(f.ev,f.team,'C109');
  insert into public.venues(id,team_id,name) values(f.venue,f.team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(f.east,f.team,f.venue,'東4'),(f.west,f.team,f.venue,'西1'),(f.south,f.team,f.venue,'南1');
  insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name)
    values(customer,f.team,'fixture','c109','Reader');
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.set_event_days(f.team,f.ev,array[f.day1,f.day2],0);
  reset role;
  for h in select id,name from public.halls where team_id=f.team loop
    template_id := gen_random_uuid();
    set local role authenticated;
    perform public.save_map_draft(f.team,null,template_id,0,file_,
      jsonb_build_object('venueId',f.venue,'venueName','Venue','hallId',h.id,'hallName',h.name),null,gen_random_uuid());
    reset role;
    foreach d in array array[f.day1,f.day2] loop
      continue when (h.id=f.west and d=f.day2) or (h.id=f.south and d=f.day1);
      set local role authenticated;
      map_ := (public.apply_activity_map_copy_for_day(f.team,f.ev,h.id,template_id,1,0,gen_random_uuid(),d)->>'published_map_id')::uuid;
      reset role;
      select draft_id into strict draft_ from private.event_map_halls where team_id=f.team and event_id=f.ev and hall_id=h.id and event_day=d;
      select id into strict booth_ from public.event_booths where event_map_id=map_ and unit_suffix='a';
      insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
        values(f.team,f.ev,gen_random_uuid(),booth_,customer,'normal') returning id into demand;
      insert into public.source_requests(team_id,event_id,event_booth_id,payload_hash,requested_booth_code,item_name,quantity_requested,customer_demand_id,customer_id)
        values(f.team,f.ev,booth_,repeat('c',64),'A01a','Book',1,demand,customer) returning id into req;
      insert into public.booth_tasks(team_id,event_id,event_booth_id,source_request_id)
        values(f.team,f.ev,booth_,req) returning id into task_;
      insert into hall_maps values(h.id,d,template_id,map_,draft_,booth_,task_,req);
    end loop;
  end loop;
  assert (select count(*)=4 from hall_maps);
end $setup$;
set constraints all immediate;
set constraints all deferred;

-- case: separator preference changes display only, preserving published maps, drafts and booth identities
savepoint separator_forward;
do $separator$
declare
  f fixture; sample hall_maps; requested boolean; result jsonb;
  route_id uuid:=gen_random_uuid(); demand_id uuid:=gen_random_uuid(); customer uuid:=gen_random_uuid();
  maps_before jsonb; drafts_before jsonb; booths_before jsonb; prior_version uuid; version_count bigint;
begin
  select * into strict f from fixture;
  select * into strict sample from hall_maps where hall=f.east and day=f.day1;
  assert (select not map_booth_hyphenated from public.events where id=f.ev);
  assert (select normalized_booth_code='A01a' from public.event_booths where id=sample.booth);
  select template_version_id into strict prior_version from public.event_maps where id=sample.map_id;
  select count(*) into version_count from public.template_versions where team_id=f.team;
  select jsonb_agg(to_jsonb(m) order by m.id) into maps_before from public.event_maps m where event_id=f.ev;
  select jsonb_agg(to_jsonb(b) order by b.id) into booths_before from public.event_booths b where event_id=f.ev;
  select jsonb_agg(to_jsonb(v) order by v.draft_id,v.revision) into drafts_before
    from private.map_draft_versions v join private.map_drafts d on d.team_id=v.team_id and d.id=v.draft_id
    where d.team_id=f.team;
  assert drafts_before is not null;
  insert into private.demand_customers(team_id,id,source_system,customer_ref,display_name)
    values(f.team,customer,'manual','separator-customer','Customer');
  insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
    values(f.team,f.ev,demand_id,sample.booth,customer,'normal');
  insert into public.field_routes(id,team_id,event_id,event_map_id,name,stops,style,owner_user_id,created_by,updated_by)
    values(route_id,f.team,f.ev,sample.map_id,'Route',jsonb_build_array(jsonb_build_object(
      'mapId',sample.map_id,'boothId',sample.booth,'boothCode','A01a')),
      '{"color":"#aa0000","width":2,"opacity":100,"pattern":"solid","arrowHead":"standard","startCap":"none","startCapSize":4,"startOffset":0,"endOffset":0}',
      f.owner_id,f.owner_id,f.owner_id);
  perform pg_temp.login(f.owner_id);
  set local role authenticated;
  perform public.write_field_booth_deferral(f.team,f.ev,gen_random_uuid(),jsonb_build_object('kind','save',
    'boothId',sample.booth,'taskId',sample.task,'eventDay',f.day1,'dueAt',(f.day1+time '10:00') at time zone 'Asia/Tokyo',
    'leadMinutes',5,'messageTemplate','{booth}','audience',jsonb_build_object('kind','self')));
  reset role;
  foreach requested in array array[true,false] loop
    set local role authenticated;
    result:=public.update_event_preferences(f.team,f.ev,jsonb_build_object('mapBoothHyphenated',requested));
    assert result @> jsonb_build_object('mapBoothHyphenated',requested);
    assert public.field_snapshot(f.team,f.ev) @> jsonb_build_object('mapBoothHyphenated',requested);
    assert exists(select from jsonb_array_elements(public.list_my_access_spaces()->'events') row
      where row->>'id'=f.ev::text and row @> jsonb_build_object('mapBoothHyphenated',requested));
    assert exists(select from jsonb_array_elements(public.list_team_activity_directory(f.team)->'events') row
      where row->>'id'=f.ev::text and row @> jsonb_build_object('mapBoothHyphenated',requested));
    -- Old clients updating other fields cannot reset an already chosen separator.
    assert public.update_event_preferences(f.team,f.ev,'{"requireTaskProducts":false}')
      @> jsonb_build_object('mapBoothHyphenated',requested);
    reset role;
    assert (select map_booth_hyphenated=requested from public.events where id=f.ev);
    assert (select template_version_id=prior_version from public.event_maps where id=sample.map_id);
    assert (select count(*)=version_count from public.template_versions where team_id=f.team);
    assert (select jsonb_agg(to_jsonb(m) order by m.id)=maps_before from public.event_maps m where event_id=f.ev);
    assert (select jsonb_agg(to_jsonb(b) order by b.id)=booths_before from public.event_booths b where event_id=f.ev);
    assert (select count(*)=4 from hall_maps h join public.event_booths b on b.id=h.booth and b.normalized_booth_code='A01a');
    assert (select count(*)=4 from hall_maps h join public.booth_tasks t on (t.id,t.event_booth_id)=(h.task,h.booth)
      join public.source_requests r on (r.id,r.event_booth_id)=(h.request_id,h.booth)
      join private.customer_demands d on (d.id,d.event_booth_id)=(r.customer_demand_id,h.booth));
    assert exists(select from private.customer_demands where id=demand_id and event_booth_id=sample.booth);
    assert exists(select from public.field_routes where id=route_id and stops#>>'{0,boothId}'=sample.booth::text and stops#>>'{0,boothCode}'='A01a');
    assert exists(select from public.field_booth_deferrals where event_id=f.ev and booth_id=sample.booth);
    assert (select jsonb_agg(to_jsonb(v) order by v.draft_id,v.revision)=drafts_before
      from private.map_draft_versions v join private.map_drafts d on d.team_id=v.team_id and d.id=v.draft_id
      where d.team_id=f.team);
  end loop;
end $separator$;
rollback to separator_forward;

-- case: editing an activity copy preserves event preferences, published codes and the shared team source
savepoint separator_editor;
do $editor$
declare f fixture; sample hall_maps; version private.map_draft_versions; original jsonb; r jsonb; op uuid:=gen_random_uuid();
begin
  select * into strict f from fixture;
  select * into strict sample from hall_maps where hall=f.east and day=f.day1;
  select v.* into strict version from private.map_drafts d join private.map_draft_versions v
    on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision) where d.id=sample.draft;
  select file into strict original from private.map_draft_versions where draft_id=sample.template and revision=1;
  perform pg_temp.login(f.owner_id);
  set local role authenticated;
  r:=public.save_map_draft(f.team,f.ev,sample.draft,version.revision,
    jsonb_set(version.file,'{numbering,format}','"hyphenated"'),version.location,null,op);
  assert r->>'id'=sample.draft::text;
  assert public.save_map_draft(f.team,f.ev,sample.draft,version.revision,
    jsonb_set(version.file,'{numbering,format}','"hyphenated"'),version.location,null,op)=r;
  reset role;
  assert (select not map_booth_hyphenated from public.events where id=f.ev);
  assert (select revision=version.revision+1 from private.map_drafts where id=sample.draft);
  assert (select file#>>'{numbering,format}'='hyphenated' from private.map_draft_versions
    where draft_id=sample.draft and revision=version.revision+1);
  assert (select count(*)=4 from hall_maps h join public.event_booths b on b.id=h.booth and b.normalized_booth_code='A01a');
  assert (select revision=1 from private.map_drafts where id=sample.template);
  assert (select file=original from private.map_draft_versions where draft_id=sample.template and revision=1);
end $editor$;
rollback to separator_editor;

-- case: distinct daily hall sets and atomic current/all-day attachment
savepoint attach_test;
do $attach$
declare f fixture; extra uuid := gen_random_uuid(); op uuid := gen_random_uuid(); r jsonb;
begin
  select * into strict f from fixture;
  assert (select array_agg(hall_id order by hall_id) from private.event_map_halls where event_id=f.ev and event_day=f.day1)
    = array(select x from unnest(array[f.east,f.west]) x order by x);
  assert (select array_agg(hall_id order by hall_id) from private.event_map_halls where event_id=f.ev and event_day=f.day2)
    = array(select x from unnest(array[f.east,f.south]) x order by x);
  insert into public.halls(id,team_id,venue_id,name) values(extra,f.team,f.venue,'Extra');
  set local role authenticated;
  perform public.attach_event_map_hall_for_day(f.team,f.ev,extra,gen_random_uuid(),f.day2);
  reset role;
  assert (select count(*)=1 and min(event_day)=f.day2 from private.event_map_halls where event_id=f.ev and hall_id=extra);
  set local role authenticated;
  r:=public.attach_event_map_hall_all_days(f.team,f.ev,extra,op);
  assert jsonb_array_length(r)=2;
  assert public.attach_event_map_hall_all_days(f.team,f.ev,extra,op)=r;
  reset role;
  assert (select count(*)=2 from private.event_map_halls where event_id=f.ev and hall_id=extra);
end $attach$;
rollback to attach_test;

-- case: day-local cascade preserves sibling maps, units, drafts, requests, tasks and team originals
savepoint detached;
do $detach$
declare f fixture; target hall_maps; survivor hall_maps; r jsonb; op uuid:=gen_random_uuid();
begin
  select * into strict f from fixture;
  select * into strict target from hall_maps where day=f.day2 and hall=f.east;
  set local role authenticated;
  r:=public.detach_activity_map_location(f.team,f.ev,'hall',f.east,op,false,null,f.day2);
  assert r @> '{"reason":"active_tasks","activeTaskCount":1,"removed":false}';
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.east,op,true,2,f.day2) @> '{"reason":"active_tasks","removed":false}';
  r:=public.detach_activity_map_location(f.team,f.ev,'hall',f.east,op,true,1,f.day2);
  assert r @> jsonb_build_object('eventDay',f.day2,'removed',true);
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.east,op,true,1,f.day2)=r;
  reset role;
  assert not exists(select from private.event_map_halls where event_id=f.ev and hall_id=f.east and event_day=f.day2);
  assert not exists(select from public.event_maps where id=target.map_id);
  assert not exists(select from public.event_booths where event_map_id=target.map_id);
  assert not exists(select from public.booth_tasks where id=target.task);
  assert not exists(select from public.source_requests where id=target.request_id);
  assert not exists(select from private.map_drafts where id=target.draft and archived_at is null);
  for survivor in select * from hall_maps where map_id<>target.map_id loop
    assert exists(select from private.event_map_halls where event_day=survivor.day and draft_id=survivor.draft and hall_id=survivor.hall);
    assert exists(select from private.map_drafts where id=survivor.draft and archived_at is null and revision=1);
    assert exists(select from public.event_maps where id=survivor.map_id and event_day=survivor.day);
    assert (select count(*)=2 from public.event_booths where event_map_id=survivor.map_id);
    assert exists(select from public.event_booths b join public.booth_tasks t on t.event_booth_id=b.id
      join public.source_requests s on s.id=t.source_request_id where b.id=survivor.booth and t.id=survivor.task and s.id=survivor.request_id);
  end loop;
  assert exists(select from private.map_drafts where id=target.template and event_id is null and revision=1 and archived_at is null);
end $detach$;
rollback to detached;

-- case: settled target day and cross-day relocations veto cascade, other days remain independently removable
savepoint guards;
do $guards$
declare f fixture; target hall_maps; other hall_maps; purchase uuid; result jsonb;
begin
  select * into strict f from fixture;
  select * into strict target from hall_maps where day=f.day2 and hall=f.east;
  select * into strict other from hall_maps where day=f.day1 and hall=f.east;
  update public.booth_tasks set field_location_day=f.day1,field_location_hall_id=f.east,field_location_code='A01a' where id=target.task;
  set local role authenticated;
  result:=public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,1,f.day2);
  assert result @> '{"removed":false,"reason":"relocated_tasks"}';
  reset role;
  update public.booth_tasks set field_location_day=null,field_location_hall_id=null,field_location_code=null where id=target.task;
  insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
    values(f.team,f.ev,target.task,target.request_id,1,150,'purchased',f.owner_id) returning id into purchase;
  insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
    values(f.team,f.ev,f.day2,1,'freeze',f.owner_id,'Owner','C109',jsonb_build_array(jsonb_build_object('taskId',target.task,'recordId',purchase)),'[]',150);
  set local role authenticated;
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,1,f.day2)
    @> '{"removed":false,"reason":"settled_tasks"}';
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,1,f.day1) @> '{"removed":true}';
  reset role;
  assert exists(select from public.booth_tasks where id=target.task);
  assert exists(select from public.purchase_records where id=purchase);
end $guards$;
rollback to guards;

-- case: keep the final hall across the entire activity, counting same hall on a sibling day
savepoint last_hall;
do $guard$
declare f fixture;
begin
  select * into strict f from fixture;
  set local role authenticated;
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.west,gen_random_uuid(),true,1) @> '{"removed":true}';
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.south,gen_random_uuid(),true,1) @> '{"removed":true}';
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,1,f.day1) @> '{"removed":true}';
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,1,f.day2) @> '{"removed":false,"reason":"last_hall"}';
  reset role;
end $guard$;
rollback to last_hall;

-- case: copying a saved activity draft to an unassociated day attaches and publishes just that day
savepoint copy_day;
do $copy$
declare f fixture; source hall_maps; r jsonb; op uuid:=gen_random_uuid(); new_map uuid;
begin
  select * into strict f from fixture;
  select * into strict source from hall_maps where hall=f.west and day=f.day1;
  set local role authenticated;
  r:=public.copy_activity_draft_to_day(f.team,f.ev,f.west,source.draft,1,f.day2,op,0);
  assert public.copy_activity_draft_to_day(f.team,f.ev,f.west,source.draft,1,f.day2,op,0)=r;
  new_map:=(r->>'published_map_id')::uuid;
  reset role;
  assert exists(select from public.event_maps where id=new_map and hall_id=f.west and event_day=f.day2);
  assert exists(select from private.event_map_halls where hall_id=f.west and event_day=f.day2 and draft_id<>source.draft);
  assert exists(select from public.booth_tasks where id=source.task and event_booth_id=source.booth);
end $copy$;
rollback to copy_day;
rollback;
