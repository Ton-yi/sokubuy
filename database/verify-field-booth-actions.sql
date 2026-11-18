-- Rollback-only multi-customer booth operation checks.
begin;

create function pg_temp.booth_action_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_first uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_due timestamptz:=now()+interval '1 minute';
  v_day2 date:=(v_due at time zone 'Asia/Tokyo')::date;
  v_day1 date:=v_day2-2;
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_add constant jsonb:='{"type":"add","itemName":"Day purchase","customerName":"Customer","quantity":1,"unitPriceMinor":500,"note":""}';
  v_map1 uuid:=gen_random_uuid(); v_map2 uuid:=gen_random_uuid(); v_booth1 uuid:=gen_random_uuid(); v_booth2 uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid();
  v_units jsonb:=jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_cells#>'{0,geometry}')); v_task1 uuid; v_task2 uuid;
  v_versions jsonb; v_third uuid; v_result jsonb; v_operation uuid:=gen_random_uuid(); v_mark jsonb:='{"type":"mark","mark":"partial"}';
  v_denied boolean:=false; v_stale boolean:=false; v_rollback boolean:=false; v_changed integer;
begin
  insert into auth.users(id) values(v_owner),(v_first);
  insert into public.teams(id,name,created_by) values(v_team,'Day access test',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values(v_team,v_owner,'owner','Owner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two days');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Hall');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Fixture template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',v_cells,v_units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day) values
    (v_map1,v_team,v_event,v_hall,v_version,'Day 1',v_day1),
    (v_map2,v_team,v_event,v_hall,v_version,'Day 2',v_day2);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry) values
    (v_booth1,v_team,v_event,v_map1,'one','','A-01',v_cells#>'{0,geometry}'),
    (v_booth2,v_team,v_event,v_map2,'one','','A-01',v_cells#>'{0,geometry}');
  set local role authenticated;
  perform pg_temp.booth_action_actor(v_owner);
  v_task1:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1))->>'taskId')::uuid;
  v_task2:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2))->>'taskId')::uuid;
  v_third:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2,'customerName','Other customer'))->>'taskId')::uuid;
  select jsonb_object_agg(id::text,version::text) into v_versions from public.booth_tasks where id in (v_task2,v_third);
  v_result:=public.execute_field_booth_action(v_team,v_event,v_owner,v_operation,v_booth2,v_day2,v_versions,v_mark);
  if v_result->>'changedCount'<>'2' or public.execute_field_booth_action(v_team,v_event,v_owner,v_operation,v_booth2,v_day2,v_versions,v_mark) is distinct from v_result then
    raise exception 'Booth mark or exact replay failed.'; end if;
  begin perform public.execute_field_booth_action(v_team,v_event,v_owner,gen_random_uuid(),v_booth2,v_day2,v_versions,v_mark);
  exception when serialization_failure then v_stale:=true; end;
  if not v_stale then raise exception 'Stale booth action accepted.'; end if;
  select jsonb_object_agg(id::text,version::text) into v_versions from public.booth_tasks where id in (v_task2,v_third);
  begin perform public.execute_field_booth_action(v_team,v_event,v_owner,gen_random_uuid(),v_booth2,v_day2,v_versions-v_third::text,v_mark);
    raise exception 'Partial roster unexpectedly accepted.';
  exception when serialization_failure then null; end;
  begin perform public.execute_field_booth_action(v_team,v_event,v_first,gen_random_uuid(),v_booth2,v_day2,v_versions,v_mark);
  exception when insufficient_privilege then v_denied:=true; end;
  if not v_denied then raise exception 'Wrong account accepted.'; end if;
  v_result:=public.execute_field_booth_action(v_team,v_event,v_owner,gen_random_uuid(),v_booth2,v_day2,v_versions,
    jsonb_build_object('type','assign','assigneeIds',jsonb_build_array(v_owner)));
  if v_result->>'changedCount'<>'2' then raise exception 'Not all tasks assigned.'; end if;
  reset role;
  select count(*) into v_changed from private.field_task_assignments where task_id in (v_task2,v_third) and assignee_id=v_owner;
  if v_changed<>2 then raise exception 'Assignment not persisted for both customers.'; end if;
  set local role authenticated;
  select jsonb_object_agg(id::text,version::text) into v_versions from public.booth_tasks where id in (v_task2,v_third);
  begin perform public.execute_field_booth_action(v_team,v_event,v_owner,gen_random_uuid(),v_booth2,v_day2,v_versions,
    jsonb_build_object('type','assign','assigneeIds',jsonb_build_array(v_first)));
  exception when insufficient_privilege then v_rollback:=true; end;
  if not v_rollback then raise exception 'Ineligible assignee accepted.'; end if;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task2,'version',v_versions->>v_task2::text,
    'quantity',1,'unitPriceMinor',500,'resultStatus','purchased','note','Already completed'));
  select jsonb_object_agg(id::text,version::text) into v_versions from public.booth_tasks where id in (v_task2,v_third);
  v_result:=public.execute_field_booth_action(v_team,v_event,v_owner,gen_random_uuid(),v_booth2,v_day2,v_versions,'{"type":"cancel"}');
  if v_result->>'changedCount'<>'1' or not exists(select 1 from public.booth_tasks where id=v_task2 and result_status='purchased')
    or not exists(select 1 from public.booth_tasks where id=v_third and result_status='cancelled') then
    raise exception 'Cancellation overwrote an existing purchase or failed to cancel the outstanding customer.'; end if;
  reset role;
end $$;
select 'Booth actions verify the full roster, preserve completed work, assign atomically and replay safely.' as verification;
rollback;
