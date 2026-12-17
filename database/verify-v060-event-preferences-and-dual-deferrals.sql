begin;
set local plpgsql.check_asserts = on;

create temporary table fixture (
  team uuid default gen_random_uuid(), ev uuid default gen_random_uuid(), owner_id uuid default gen_random_uuid(),
  runner uuid default gen_random_uuid(), lead_id uuid default gen_random_uuid(), hall uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(), day date default '2099-07-10',
  booth_a uuid, task_a uuid, booth_b uuid, task_b uuid
) on commit drop;
insert into fixture default values;
grant select on fixture to authenticated;

create function pg_temp.login(who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',who::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',who,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $setup$
declare f fixture; draft uuid:=gen_random_uuid(); map_id uuid; map_file jsonb;
begin
  select * into strict f from fixture;
  insert into auth.users(id) values(f.owner_id),(f.runner),(f.lead_id);
  insert into public.teams(id,name,created_by) values(f.team,'Deferral verification',f.owner_id);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (f.team,f.owner_id,'owner','Owner'),(f.team,f.runner,'member','Runner'),(f.team,f.lead_id,'member','Lead');
  insert into public.events(team_id,id,name,membership_mode) values(f.team,f.ev,'Test event','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (f.team,f.ev,f.owner_id,'owner'),(f.team,f.ev,f.runner,'runner'),(f.team,f.ev,f.lead_id,'lead');
  insert into public.venues(team_id,id,name) values(f.team,f.venue,'Venue');
  insert into public.halls(team_id,id,venue_id,name) values(f.team,f.hall,f.venue,'Hall');

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.set_event_days(f.team,f.ev,array[f.day],0);
  select jsonb_build_object('format','stallrun.map-template.v1','name','Dual reminders',
    'numbering',jsonb_build_object('format','hyphenated','numberWidth',2),
    'cells',jsonb_agg(jsonb_build_object('id','cell-'||i,'prefix',chr(65+i/100),'number',i%100+1,
      'split','double','splitDirection','vertical','geometry',jsonb_build_object(
        'x',(i%51)/51.0,'y',(i/51)/51.0,'width',1/51.0,'height',1/51.0)) order by i))
    into map_file from generate_series(0,2501) i;
  perform public.save_map_draft(f.team,null,draft,0,map_file,jsonb_build_object(
    'venueId',f.venue,'venueName','Venue','hallId',f.hall,'hallName','Hall'),null,gen_random_uuid());
  map_id:=(public.apply_activity_map_copy_for_day(f.team,f.ev,f.hall,draft,1,0,gen_random_uuid(),f.day)->>'published_map_id')::uuid;
  reset role;
  assert (select count(*)=5004 from public.event_booths where event_map_id=map_id);
  select id into strict f.booth_a from public.event_booths where event_map_id=map_id and cell_key='cell-0' and unit_suffix='a';
  select id into strict f.booth_b from public.event_booths where event_map_id=map_id and cell_key='cell-1' and unit_suffix='a';
  set local role authenticated;
  f.task_a:=(public.field_command(f.team,f.ev,gen_random_uuid(),jsonb_build_object('type','add','boothId',f.booth_a,
    'itemName','Stand','customerName','Customer','quantity',1,'unitPriceMinor',500,'note',''))->>'taskId')::uuid;
  f.task_b:=(public.field_command(f.team,f.ev,gen_random_uuid(),jsonb_build_object('type','add','boothId',f.booth_b,
    'itemName','Book','customerName','Customer','quantity',1,'unitPriceMinor',600,'note',''))->>'taskId')::uuid;
  reset role;
  update fixture set booth_a=f.booth_a,task_a=f.task_a,booth_b=f.booth_b,task_b=f.task_b;
end $setup$;
analyze public.event_booths,public.booth_tasks;

create function pg_temp.write_slot(f fixture, command jsonb) returns jsonb language sql as $$
  select public.write_field_booth_deferral(f.team,f.ev,gen_random_uuid(),
    jsonb_build_object('kind','save','eventDay',f.day,
      'boothId',case when command->>'deferralKind'='signing' then f.booth_b else f.booth_a end,
      'taskId',case when command->>'deferralKind'='signing' then f.task_b else f.task_a end,
      'dueAt',(f.day+time '10:00') at time zone 'Asia/Tokyo','leadMinutes',5,
      'messageTemplate','{booth}','audience',jsonb_build_object('kind','self')) || command)
$$;

-- case: manager-only preferences, defaults and atomic partial updates
do $prefs$
declare f fixture; prefs jsonb; k text; who uuid;
  defaults constant jsonb:='{"assignmentEnabled":true,"aiBoothNoteEnabled":false,"dualDeferralEnabled":false,"requireTaskProducts":true}';
  changed constant jsonb:='{"assignmentEnabled":false,"aiBoothNoteEnabled":true,"dualDeferralEnabled":true,"requireTaskProducts":false}';
begin
  select * into strict f from fixture;
  assert (select assignment_enabled and not ai_booth_note_enabled and not dual_deferral_enabled and require_task_products
    from public.events where id=f.ev);
  set local role authenticated;
  perform pg_temp.login(f.runner);
  assert public.field_snapshot(f.team,f.ev) @> defaults;
  for k in select jsonb_object_keys(changed) loop
    begin
      perform public.update_event_preferences(f.team,f.ev,jsonb_build_object(k,changed->k));
      raise exception 'Runner was allowed to edit %',k;
    exception when sqlstate '42501' then null; end;
  end loop;
  foreach who in array array[f.owner_id,f.lead_id] loop
    perform pg_temp.login(who);
    prefs:=public.update_event_preferences(f.team,f.ev,changed);
    assert prefs @> changed;
    assert public.field_snapshot(f.team,f.ev) @> changed;
    assert exists(select from jsonb_array_elements(public.list_my_access_spaces()->'events') e
      where e->>'id'=f.ev::text and e @> changed);
    assert public.update_event_preferences(f.team,f.ev,'{"assignmentEnabled":true}') @>
      (changed||'{"assignmentEnabled":true}');
    perform public.update_event_preferences(f.team,f.ev,defaults);
  end loop;
  reset role;
end $prefs$;

-- case: separate delivery IDs, isolated revisions and terminal outcomes
savepoint slots;
do $slots$
declare f fixture; r jsonb; g jsonb; s jsonb;
begin
  select * into strict f from fixture;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  if to_regprocedure('public.update_event_preferences(uuid,uuid,jsonb)') is not null then
    perform public.update_event_preferences(f.team,f.ev,'{"dualDeferralEnabled":true}');
  end if;
  r:=pg_temp.write_slot(f,'{}');
  g:=r#>'{rows,0}';
  assert g->>'deferralKind'='general' and g->>'boothId'=f.booth_a::text;
  r:=pg_temp.write_slot(f,'{"deferralKind":"signing"}');
  assert jsonb_array_length(r->'rows')=2;
  select row into strict s from jsonb_array_elements(r->'rows') row where row->>'deferralKind'='signing';
  assert s->>'boothId'=f.booth_b::text and g->>'deferralId'<>s->>'deferralId';
  r:=pg_temp.write_slot(f,'{"deferralKind":"signing","revision":"1","signingNote":"new"}');
  assert r->'rows' @> jsonb_build_array(g);
  assert r->'rows' @> jsonb_build_array(s || '{"revision":"2","signingNote":"new"}'::jsonb);
  r:=pg_temp.write_slot(f,'{"kind":"resolve","resolution":"cancelled","revision":"1"}');
  assert r->'outcomes' @> jsonb_build_array(jsonb_build_object('boothId',f.booth_a,'deferralKind','general','resolution','cancelled'));
  assert jsonb_array_length(r->'rows')=1 and r#>>'{rows,0,deferralKind}'='signing';
  perform pg_temp.write_slot(f,'{}');
  r:=pg_temp.write_slot(f,'{"kind":"resolve_complete","deferralKind":"signing","resolution":"signed","revision":"2"}'
    || jsonb_build_object('taskVersions',jsonb_build_object(f.task_b::text,
      (select version::text from public.booth_tasks where id=f.task_b))));
  assert r->'outcomes' @> jsonb_build_array(jsonb_build_object('boothId',f.booth_b,'deferralKind','signing','resolution','signed'));
  assert jsonb_array_length(r->'rows')=1 and r#>>'{rows,0,deferralKind}'='general';
  reset role;
end $slots$;
rollback to slots;

-- case: removing one booth cancels its open slot and leaves the other booth unchanged
savepoint removal;
do $remove$
declare f fixture; r jsonb; versions jsonb; signing jsonb;
begin
  select * into strict f from fixture;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  if to_regprocedure('public.update_event_preferences(uuid,uuid,jsonb)') is not null then
    perform public.update_event_preferences(f.team,f.ev,'{"dualDeferralEnabled":true}');
  end if;
  perform pg_temp.write_slot(f,'{}');
  r:=pg_temp.write_slot(f,'{"deferralKind":"signing"}');
  select row into strict signing from jsonb_array_elements(r->'rows') row where row->>'boothId'=f.booth_b::text;
  select jsonb_build_object(f.task_a::text,version::text) into strict versions from public.booth_tasks where id=f.task_a;
  perform public.execute_field_booth_action(f.team,f.ev,f.owner_id,gen_random_uuid(),f.booth_a,f.day,versions,'{"type":"remove"}');
  r:=public.get_field_booth_deferrals(f.team,f.ev);
  assert r->'rows'=jsonb_build_array(signing);
  assert jsonb_array_length(r->'outcomes')=1 and r->'outcomes' @>
    jsonb_build_array(jsonb_build_object('boothId',f.booth_a,'deferralKind','general','resolution','cancelled'));
  reset role;
end $remove$;
rollback to removal;

-- case: two-slot query and indexed watermarks on 5004 booths
do $perf$
declare f fixture; r jsonb; scans bigint; started timestamptz; w jsonb; body text;
begin
  select * into strict f from fixture;
  select pg_get_functiondef('private.get_field_booth_deferrals(uuid,uuid)'::regprocedure) into body;
  assert body not ilike '%template_snapshot%' and body ilike '%candidate_tasks as materialized%';
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  if to_regprocedure('public.update_event_preferences(uuid,uuid,jsonb)') is not null then
    perform public.update_event_preferences(f.team,f.ev,'{"dualDeferralEnabled":true}');
  end if;
  perform pg_temp.write_slot(f,'{}');
  w:=public.get_field_sync_watermarks(f.team,f.ev);
  perform pg_temp.write_slot(f,'{"deferralKind":"signing"}');
  select seq_scan into scans from pg_stat_xact_user_tables where relid='public.event_booths'::regclass;
  started:=clock_timestamp();
  r:=public.get_field_booth_deferrals(f.team,f.ev);
  assert clock_timestamp()-started < interval '500 milliseconds';
  assert jsonb_array_length(r->'rows')=2;
  assert r->'rows' @> jsonb_build_array(
    jsonb_build_object('boothId',f.booth_a,'deferralKind','general'),
    jsonb_build_object('boothId',f.booth_b,'deferralKind','signing'));
  assert public.get_field_sync_watermarks(f.team,f.ev)->'deferrals_watermark' is distinct from w->'deferrals_watermark';
  assert (select seq_scan=scans from pg_stat_xact_user_tables where relid='public.event_booths'::regclass);
  reset role;
end $perf$;
rollback;
