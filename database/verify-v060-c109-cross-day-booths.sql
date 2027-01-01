begin;
set local plpgsql.check_asserts = on;

create temporary table fixture (
  team uuid default gen_random_uuid(), ev uuid default gen_random_uuid(), viewer uuid default gen_random_uuid(), owner_id uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(), east uuid default gen_random_uuid(), west uuid default gen_random_uuid(),
  south uuid default gen_random_uuid(), day1 date default '2099-12-29', day2 date default '2099-12-30'
) on commit drop;
insert into fixture default values;
create temporary table hall_maps (
  hall uuid, day date, template uuid, map_id uuid, draft uuid, booth uuid, partner uuid,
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

  file_ jsonb := '{"format":"stallrun.map-template.v1","name":"C109","numbering":{"format":"compact","numberWidth":2},
    "cells":[{"id":"cell-a","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0,"y":0,"width":0.1,"height":0.1}}]}';
begin
  select * into strict f from fixture;
  insert into auth.users(id) values (f.owner_id),(f.viewer);
  insert into public.teams(id,name,created_by) values (f.team,'C109 team',f.owner_id);
  insert into public.team_members(team_id,user_id,role,display_name) values(f.team,f.owner_id,'owner','Owner');
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind)
    values(f.team,f.viewer,'member','Day Two','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(f.ev,f.team,'C109','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(f.team,f.ev,f.owner_id,'owner');
  insert into public.venues(id,team_id,name) values(f.venue,f.team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(f.east,f.team,f.venue,'東4'),(f.west,f.team,f.venue,'西1'),(f.south,f.team,f.venue,'南1');

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.set_event_days(f.team,f.ev,array[f.day1,f.day2,f.day2+1],0);
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(f.team,f.ev,f.viewer,f.day2);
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
      insert into hall_maps select h.id,d,template_id,map_,draft_,booth_,id from public.event_booths
        where event_map_id=map_ and unit_suffix='b';
    end loop;
  end loop;
  assert (select count(*)=4 from hall_maps);
end $setup$;
set constraints all immediate;
set constraints all deferred;

create temporary view sample as
  select f.*, a.map_id m1,b.map_id m2,a.booth b1,b.booth b2,a.partner p1,b.partner p2,a.draft d1,b.draft d2,
    a.template original,format('%s/%s/%s/note/%s-%s.webp',team,ev,a.booth,owner_id,a.draft) path
  from fixture f join hall_maps a on a.hall=f.east and a.day=f.day1
  join hall_maps b on b.hall=f.east and b.day=f.day2;
grant select on sample to authenticated;
insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,owner_id,team_id,event_id,mime_type,byte_size,status)
  select 'stallrun-demand-images',path,'s3','fixture',path,owner_id,team,ev,'image/webp',123,'ready' from sample;

create function pg_temp.entry(id uuid, img text default null) returns jsonb language sql as $$
  select jsonb_build_object('boothId',id,'customerName','Reader','items',jsonb_build_array(jsonb_build_object(
    'taskId',gen_random_uuid(),'name','C109 Book','quantity',1,'images','[]'::jsonb,
    'referenceUnitPriceMinor',100,'maxUnitPriceMinor',null))) ||
    case when img is null then '{}'::jsonb else jsonb_build_object('boothName','Studio','boothInfoUrl','https://example.org/info',
      'boothNote',jsonb_build_object('text','Catalogue','images',jsonb_build_array(img),'version',null)) end;
$$;
create function pg_temp.edit(id uuid, patch jsonb) returns jsonb language sql as $$
  select jsonb_build_object('boothId',id,'expectedEventRevision',public.field_snapshot(team,ev)->>'revision')||patch from sample;
$$;
create function pg_temp.version(id_ uuid) returns uuid language sql as $$
  select template_version_id from public.event_maps where id=id_;
$$;

-- case: two daily publications share one immutable snapshot, with distinct booth IDs and hall scope
savepoint wave3_0;
do $$
declare f sample;
begin
  select * into strict f from sample;
  assert f.b1<>f.b2 and f.m1<>f.m2 and f.d1<>f.d2;
  assert pg_temp.version(f.m1)=pg_temp.version(f.m2), 'same hall published twice';
  assert (select count(*)=1 from public.template_versions v join public.map_templates t on t.id=v.template_id
    where t.event_id=f.ev and t.hall_id=f.east);
  assert (select count(distinct template_version_id)=3 from public.event_maps where event_id=f.ev);
end $$;
rollback to wave3_0;

-- case: replace forks just one day, reuses on convergence and retains PT409 and separator hooks
savepoint wave3_1;
do $$
declare f sample; old_id uuid; fork_id uuid; d uuid; v private.map_draft_versions; m uuid;
begin
  select * into strict f from sample;
  old_id:=pg_temp.version(f.m2);
  foreach d in array array[f.d1,f.d2] loop
    select * into strict v from private.map_draft_versions where draft_id=d and revision=1;
    m:=case when d=f.d1 then f.m1 else f.m2 end;
    perform public.save_map_draft(f.team,f.ev,d,1,jsonb_set(v.file,'{cells,0,geometry,x}','0.25'),v.location,null,gen_random_uuid());
    perform public.replace_event_map(f.team,f.ev,m,pg_temp.version(m),d,2,gen_random_uuid());
    if d=f.d1 then
      fork_id:=pg_temp.version(m);
      assert fork_id<>old_id and pg_temp.version(f.m2)=old_id;
      begin
        perform public.replace_event_map(f.team,f.ev,m,old_id,d,2,gen_random_uuid());
        raise exception 'accepted stale publication';
      exception when sqlstate 'PT409' then null; end;
    else
      assert pg_temp.version(m)=fork_id, 'converged publications duplicated';
    end if;
  end loop;
  perform public.replace_event_map(f.team,f.ev,f.m1,fork_id,f.d1,2,gen_random_uuid());
  assert pg_temp.version(f.m1)=fork_id;
  -- v0.9.0 decoupled mapBoothHyphenated into an O(1) display preference: editing a draft's
  -- legacy numbering.format or toggling mapBoothHyphenated must not rewrite booths or fork versions.
  perform public.save_map_draft(f.team,f.ev,f.d2,2,jsonb_set(jsonb_set(v.file,'{cells,0,geometry,x}','0.25'),
    '{numbering,format}','"hyphenated"'),v.location,null,gen_random_uuid());
  assert (select not map_booth_hyphenated from public.events where id=f.ev);
  assert (select count(*)=2 from public.event_booths where id in(f.b1,f.b2) and normalized_booth_code='A01a');
  assert pg_temp.version(f.m1)=fork_id and pg_temp.version(f.m2)=fork_id;
  perform public.update_event_preferences(f.team,f.ev,'{"mapBoothHyphenated":true}');
  assert (select map_booth_hyphenated from public.events where id=f.ev);
  assert pg_temp.version(f.m1)=fork_id and pg_temp.version(f.m2)=fork_id;
  assert (select count(*)=2 from public.event_booths where id in(f.b1,f.b2) and normalized_booth_code='A01a');
  assert (select count(*)=2 from public.template_versions v1 join public.map_templates t on t.id=v1.template_id
    where t.event_id=f.ev and t.hall_id=f.east);
  -- Repeated separator toggles must remain O(1) without multiplying source rows or template versions.
  perform public.update_event_preferences(f.team,f.ev,'{"mapBoothHyphenated":false}');
  perform public.update_event_preferences(f.team,f.ev,'{"mapBoothHyphenated":true}');
  perform public.update_event_preferences(f.team,f.ev,'{"mapBoothHyphenated":false}');
  assert pg_temp.version(f.m1)=fork_id and pg_temp.version(f.m2)=fork_id;
  assert (select count(*)=2 from public.template_versions v1 join public.map_templates t on t.id=v1.template_id
    where t.event_id=f.ev and t.hall_id=f.east);
  assert (select count(*)=2 from private.current_activity_map_sources(f.team,f.ev) s where s.hall_id=f.east),
    'repeated preference toggles duplicated the current source';
end $$;
rollback to wave3_1;

-- case: day-local removal retains sibling and history references until the last detach
savepoint wave3_2;
do $$
declare f sample; initial uuid; after_replace uuid; parent uuid; v private.map_draft_versions;
begin
  select * into strict f from sample;
  initial:=pg_temp.version(f.m1);
  select template_id into parent from public.template_versions where id=initial;
  select * into strict v from private.map_draft_versions where draft_id=f.d1 and revision=1;
  perform public.save_map_draft(f.team,f.ev,f.d1,1,jsonb_set(v.file,'{cells,0,geometry,x}','0.25'),v.location,null,gen_random_uuid());
  perform public.replace_event_map(f.team,f.ev,f.m1,initial,f.d1,2,gen_random_uuid());
  select * into strict v from private.map_draft_versions where draft_id=f.d2 and revision=1;
  perform public.save_map_draft(f.team,f.ev,f.d2,1,jsonb_set(v.file,'{cells,0,geometry,x}','0.25'),v.location,null,gen_random_uuid());
  perform public.replace_event_map(f.team,f.ev,f.m2,initial,f.d2,2,gen_random_uuid());
  after_replace:=pg_temp.version(f.m1);
  assert after_replace<>initial and pg_temp.version(f.m2)=after_replace;
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,0,f.day1) @> '{"removed":true}';
  assert pg_temp.version(f.m2)=after_replace;
  assert (select count(*)=2 from public.template_versions where template_id=parent and id in(initial,after_replace));
  assert exists(select from private.event_map_replacements where map_id=f.m2 and previous_version_id=initial);
  assert public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,0,f.day2) @> '{"removed":true}';
  assert not exists(select from public.map_templates where id=parent);
  assert not exists(select from public.template_versions where template_id=parent);
end $$;
rollback to wave3_2;

-- case: add and edit can reuse a single registered path and day-only reads follow actual references
savepoint wave3_3;
do $$
declare f sample; point jsonb; t jsonb; r jsonb;
begin
  select * into strict f from sample;
  set local role authenticated;
  perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b1,f.path));
  point:=public.task_entry_booth_meta(f.team,f.ev,f.b2)->'crossDayBooths';
  assert jsonb_array_length(point)=1 and point->0 @> jsonb_build_object('day',f.day1,'mapId',f.m1,'boothId',f.b1,
    'code','A01a','boothName','Studio','boothInfoUrl','https://example.org/info','boothURL','https://example.org/info');
  assert point#>>'{0,note,text}'='Catalogue' and point#>>'{0,catalogImages,0,path}'=f.path
    and point#>>'{0,existingProducts,0,name}'='C109 Book';
  perform pg_temp.login(f.viewer);
  assert not private.field_demand_image_allowed(f.path,false);
  assert public.task_entry_booth_meta(f.team,f.ev,f.b2)->'crossDayBooths'='[]'::jsonb;
  begin
    perform public.task_entry_booth_meta(f.team,f.ev,f.b1);
    raise exception 'other day leaked';
  exception when insufficient_privilege then null; end;
  perform pg_temp.login(f.owner_id);
  perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b2,f.path));
  perform public.task_booth_edit(f.team,f.ev,gen_random_uuid(),pg_temp.edit(f.b2,'{"catalogImages":[]}'));
  perform public.task_booth_edit(f.team,f.ev,gen_random_uuid(),pg_temp.edit(f.b2,jsonb_build_object('catalogImages',jsonb_build_array(f.path))));
  perform public.task_booth_edit(f.team,f.ev,gen_random_uuid(),pg_temp.edit(f.b1,'{"catalogImages":[]}'));
  reset role;
  assert (select count(*)=1 and bool_and(status='ready') from private.media_objects where event_id=f.ev);
  assert (select count(distinct event_booth_id)=2 and count(distinct source_request_id)=2 from public.booth_tasks where event_id=f.ev);
  perform pg_temp.login(f.viewer);
  assert private.field_demand_image_allowed(f.path,false) and not private.field_demand_image_allowed(f.path,true);
  perform pg_temp.login(f.owner_id);
  perform public.task_booth_edit(f.team,f.ev,gen_random_uuid(),pg_temp.edit(f.b2,'{"catalogImages":[]}'));
  assert not private.field_demand_image_allowed(f.path,false);
  assert (select status='discarded' from private.media_objects where logical_path=f.path);
end $$;
rollback to wave3_3;

-- case: sync only metadata to another day, replay both receipts, skip missing and frozen targets
savepoint wave3_4;
do $$
declare f sample; cmd jsonb; op uuid:=gen_random_uuid(); result jsonb; saved jsonb; saved_request jsonb; target_task uuid; target_request uuid;
begin
  select * into strict f from sample;
  cmd:=pg_temp.entry(f.b1,f.path)||jsonb_build_object('syncBoothToEventDays',array[f.day2,f.day2+1]);
  set local role authenticated;
  result:=public.task_entry_add(f.team,f.ev,op,cmd);
  assert result->'syncedDays'=jsonb_build_array(f.day2) and result->'skippedSyncDays'=jsonb_build_array(f.day2+1);
  assert public.task_entry_add(f.team,f.ev,op,cmd)=result;
  reset role;
  assert not exists(select from public.booth_tasks where event_booth_id=f.b2);
  assert not exists(select from public.source_requests where event_booth_id=f.b2);
  assert (select note='Catalogue' and image_paths=jsonb_build_array(f.path) from private.booth_task_notes where event_booth_id=f.b2);
  assert (select booth_name='Studio' from private.activity_booth_circles where event_booth_id=f.b2);
  assert (select info_url='https://example.org/info' from public.event_booths where id=f.b2);
  perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b2));
  select id,source_request_id,to_jsonb(t) into strict target_task,target_request,saved from public.booth_tasks t where event_booth_id=f.b2;
  select to_jsonb(r) into strict saved_request from public.source_requests r where id=target_request;
  op:=gen_random_uuid();
  cmd:=pg_temp.edit(f.b1,jsonb_build_object('syncBoothToEventDays',array[f.day2],'boothName','New',
    'boothInfoUrl','https://example.org/new','boothNote',jsonb_build_object('text','Updated')));
  result:=public.task_booth_edit(f.team,f.ev,op,cmd);
  assert result->'syncedDays'=jsonb_build_array(f.day2) and public.task_booth_edit(f.team,f.ev,op,cmd)=result;
  assert (select response=result from public.operation_receipts where op_id=op);
  assert (select note='Updated' and image_paths=jsonb_build_array(f.path) from private.booth_task_notes where event_booth_id=f.b2);
  assert (select booth_name='New' from private.activity_booth_circles where event_booth_id=f.b2);
  assert (select info_url='https://example.org/new' from public.event_booths where id=f.b2);
  assert (select to_jsonb(t)=saved from public.booth_tasks t where id=target_task);
  insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
    values(f.team,f.ev,f.day2,1,'freeze',f.owner_id,'Owner','C109','[]','[]',0);
  op:=gen_random_uuid();
  cmd:=pg_temp.edit(f.b1,jsonb_build_object('syncBoothToEventDays',array[f.day2]));
  result:=public.task_booth_edit(f.team,f.ev,op,cmd);
  assert result->'syncedDays'='[]'::jsonb and result->'skippedSyncDays'=jsonb_build_array(f.day2);
  assert (select response=result from public.operation_receipts where op_id=op);
  assert public.task_booth_edit(f.team,f.ev,op,cmd)=result;
  result:=public.task_booth_edit(f.team,f.ev,gen_random_uuid(),
    pg_temp.edit(f.b1,jsonb_build_object('boothName','Only first','syncBoothToEventDays',array[f.day2])));
  assert result->'skippedSyncDays'=jsonb_build_array(f.day2);
  assert (select booth_name='New' from private.activity_booth_circles where event_booth_id=f.b2);
  assert (select count(*)=1 and bool_and(day=f.day2) from private.field_settlement_versions where event_id=f.ev);
  assert (select to_jsonb(t)=saved from public.booth_tasks t where id=target_task);
  assert (select to_jsonb(r)=saved_request from public.source_requests r where id=target_request);
end $$;
rollback to wave3_4;

-- case: joined pairs share paths without overwriting either half or creating sibling tasks
savepoint wave3_5;
do $$
declare f sample; pair uuid; result jsonb;
begin
  select * into strict f from sample;
  result:=public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b1,f.path)
    ||jsonb_build_object('joinedBoothId',f.p1,'syncBoothToEventDays',array[f.day2]));
  assert result->'syncedDays'=jsonb_build_array(f.day2);
  select id into strict pair from private.task_joined_booths where booth_a_id=f.b2 and booth_b_id=f.p2
    and note='Catalogue' and image_paths=jsonb_build_array(f.path) and info_url='https://example.org/info';
  assert (select booth_name='Studio' from private.activity_booth_circles where joined_booth_id=pair);
  assert not exists(select from private.booth_task_notes where event_booth_id in(f.b2,f.p2));
  assert (select count(*)=1 from public.booth_tasks where event_id=f.ev);
  assert public.task_entry_booth_meta(f.team,f.ev,pair)#>>'{crossDayBooths,0,boothName}'='Studio';
  perform public.task_booth_edit(f.team,f.ev,gen_random_uuid(),
    pg_temp.edit((select id from private.task_joined_booths where booth_a_id=f.b1),'{"catalogImages":[]}'));
  perform pg_temp.login(f.viewer);
  assert private.field_demand_image_allowed(f.path,false);
  assert (select status='ready' from private.media_objects where logical_path=f.path);
end $$;
rollback to wave3_5;

-- case: forged, discarded and foreign activity paths and invalid dates roll back the entire command
savepoint wave3_6;
do $$
declare f sample; bad text; days jsonb; bogus text; other_event uuid:=gen_random_uuid(); other_team uuid:=gen_random_uuid();
begin
  select * into strict f from sample;
  perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b2));
  update private.media_objects set status='discarded',discarded_at=now() where logical_path=f.path;
  foreach bad in array array[f.path,replace(f.path,f.d1::text,gen_random_uuid()::text),replace(f.path,f.ev::text,other_event::text),
    replace(f.path,f.team::text,other_team::text),'forged/path'] loop
    if bad like '%'||other_event||'%' or bad like '%'||other_team||'%' then
      insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,owner_id,team_id,event_id,mime_type,byte_size,status)
        values('stallrun-demand-images',bad,'s3','fixture',bad,f.owner_id,split_part(bad,'/',1)::uuid,split_part(bad,'/',2)::uuid,'image/webp',123,'ready');
    end if;
    begin
      perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b2,bad));
      raise exception 'add accepted %',bad;
    exception when invalid_parameter_value or insufficient_privilege then null; end;
    begin
      perform public.task_booth_edit(f.team,f.ev,gen_random_uuid(),pg_temp.edit(f.b2,jsonb_build_object('catalogImages',jsonb_build_array(bad))));
      raise exception 'edit accepted %',bad;
    exception when invalid_parameter_value or insufficient_privilege then null; end;
  end loop;
  for days in select unnest(array['null'::jsonb,'{}','[null]','["2099-02-30"]','["tomorrow"]',
      jsonb_build_array(f.day1),jsonb_build_array(f.day2+2),jsonb_build_array(f.day2,f.day2)]) loop
    begin
      perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b1)||jsonb_build_object('syncBoothToEventDays',days));
      raise exception 'invalid date list accepted %',days;
    exception when invalid_parameter_value then null; end;
  end loop;
  assert (select count(*)=1 from public.booth_tasks where event_id=f.ev);
  assert not exists(select from private.booth_task_notes where event_booth_id in(f.b1,f.b2));
end $$;
rollback to wave3_6;

-- case: removing a booth cannot discard a remaining task image, and sync-only saves are replayable
savepoint wave3_7;
do $$
declare f sample; cmd jsonb; op uuid:=gen_random_uuid(); result jsonb;
begin
  select * into strict f from sample;
  perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b1,f.path));
  perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b2));
  cmd:=pg_temp.edit(f.b1,jsonb_build_object('syncBoothToEventDays',array[f.day2]));
  result:=public.task_booth_edit(f.team,f.ev,op,cmd);
  assert result->'syncedDays'=jsonb_build_array(f.day2) and public.task_booth_edit(f.team,f.ev,op,cmd)=result;
  assert (select version=1 from private.booth_task_notes where event_booth_id=f.b2);
  update public.booth_tasks set field_product_images=jsonb_build_array(f.path) where event_booth_id=f.b2;
  perform public.task_booth_edit(f.team,f.ev,gen_random_uuid(),
    pg_temp.edit(f.b1,jsonb_build_object('catalogImages','[]'::jsonb,'syncBoothToEventDays',array[f.day2])));
  assert not exists(select from private.booth_task_notes where image_paths ? f.path);
  assert (select status='ready' from private.media_objects where logical_path=f.path);
end $$;
rollback to wave3_7;

-- case: helper ACLs are private and an unauthorized target day is skipped
savepoint wave3_8;
do $$
declare f sample; fn regprocedure; result jsonb;
begin
  select * into strict f from sample;
  for fn in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' and p.proname in ('find_or_publish_event_template_version','event_catalog_image_allowed',
      'release_unused_catalog_images','sync_booth_to_event_days','task_entry_images') loop
    assert not has_function_privilege('anon',fn,'execute') and not has_function_privilege('authenticated',fn,'execute')
      and not has_function_privilege('service_role',fn,'execute'),fn::text;
  end loop;
  perform pg_temp.login(f.viewer);
  result:=private.sync_booth_to_event_days(f.team,f.ev,f.viewer,f.b2,null,jsonb_build_array(f.day1));
  assert result->'skippedSyncDays'=jsonb_build_array(f.day1) and result->'syncedDays'='[]'::jsonb;
  assert not exists(select from private.booth_task_notes where event_booth_id=f.b1);
end $$;
rollback to wave3_8;

-- case: shared portal catalog paths require visible booth registration and retain their original lifecycle
savepoint wave3_9;
do $$
declare f sample; path_ text;
begin
  select * into strict f from sample;
  path_:=format('portal/%s/%s/%s/%s.webp',f.team,f.ev,gen_random_uuid(),gen_random_uuid());
  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,team_id,event_id,mime_type,byte_size,status)
    values('stallrun-demand-images',path_,'s3','fixture',path_,f.team,f.ev,'image/webp',123,'ready');
  assert not private.event_catalog_image_allowed(f.team,f.ev,path_,f.owner_id);
  insert into private.booth_task_notes(team_id,event_id,event_booth_id,note,image_paths,version)
    values(f.team,f.ev,f.b1,'Portal',jsonb_build_array(path_),1);
  assert not private.event_catalog_image_allowed(f.team,f.ev,path_,f.viewer);
  perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b2,path_));
  delete from private.booth_task_notes where event_booth_id=f.b1;
  perform pg_temp.login(f.viewer);
  assert private.field_demand_image_allowed(path_,false);
  assert (select status='ready' from private.media_objects where logical_path=path_);
end $$;
rollback to wave3_9;

-- case: a combined order-photo edit keeps the sync result in its outer receipt
savepoint wave3_10;
do $$
declare f sample; op uuid:=gen_random_uuid(); task public.booth_tasks; img text; cmd jsonb; result jsonb;
begin
  select * into strict f from sample;
  perform public.task_entry_add(f.team,f.ev,gen_random_uuid(),pg_temp.entry(f.b1,f.path));
  select * into strict task from public.booth_tasks where event_booth_id=f.b1;
  img:=format('%s/%s/%s/%s-%s.webp',f.team,f.ev,task.id,f.owner_id,gen_random_uuid());
  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,owner_id,team_id,event_id,mime_type,byte_size,status)
    values('stallrun-demand-images',img,'s3','fixture',img,f.owner_id,f.team,f.ev,'image/webp',123,'ready');
  cmd:=pg_temp.edit(f.b1,jsonb_build_object('syncBoothToEventDays',array[f.day2],
    'items',jsonb_build_array(jsonb_build_object('taskId',task.id,'version',task.version::text,'noteImages',array[img]))));
  set local role authenticated;
  result:=public.task_booth_edit_with_order_images(f.team,f.ev,op,cmd);
  assert result->'syncedDays'=jsonb_build_array(f.day2) and result->'skippedSyncDays'='[]'::jsonb;
  assert public.task_booth_edit_with_order_images(f.team,f.ev,op,cmd)=result;
  reset role;
  assert (select field_order_note_images=jsonb_build_array(img) from public.booth_tasks where id=task.id);
  assert (select image_paths=jsonb_build_array(f.path) from private.booth_task_notes where event_booth_id=f.b2);
end $$;
rollback to wave3_10;

-- case: a pre-CoW hall with multiple parents cleans up both current and historical snapshots
savepoint wave3_11;
do $$
declare f sample; legacy uuid; parent uuid:='00000000-0000-4000-8000-000000000001'; reused uuid;
begin
  select * into strict f from sample;
  select template_id into strict legacy from public.template_versions where id=pg_temp.version(f.m1);
  insert into public.map_templates(id,team_id,hall_id,name,event_id) values(parent,f.team,f.east,'Prior copy',f.ev);
  insert into public.template_versions(team_id,template_id,version,status,schema_version,cells,units,rules,
    background,groups,zoom_rule,label_style,content_hash,published_at)
    select team_id,parent,1,status,schema_version,cells,units,rules,background,groups,zoom_rule,label_style,content_hash,now()
      from public.template_versions where id=pg_temp.version(f.m1) returning id into reused;
  perform public.replace_event_map(f.team,f.ev,f.m1,pg_temp.version(f.m1),f.d1,1,gen_random_uuid());
  perform public.replace_event_map(f.team,f.ev,f.m2,pg_temp.version(f.m2),f.d2,1,gen_random_uuid());
  assert pg_temp.version(f.m1)=reused and pg_temp.version(f.m2)=reused;
  perform public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,0,f.day1);
  assert (select count(*)=2 from public.map_templates where id in(legacy,parent));
  perform public.detach_activity_map_location(f.team,f.ev,'hall',f.east,gen_random_uuid(),true,0,f.day2);
  assert not exists(select from public.map_templates where id in(legacy,parent)), 'orphan pre-CoW parent';
end $$;
rollback to wave3_11;
rollback;
