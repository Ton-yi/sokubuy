-- Verify independent Tokyo activity-day hours and overnight reminders. All records roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.hours_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid(); v_outside uuid:=gen_random_uuid();
  v_operation uuid:=gen_random_uuid(); v_other_operation uuid:=gen_random_uuid();
  v_team uuid; v_event uuid; v_other uuid;
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid();
  v_version uuid:=gen_random_uuid(); v_map uuid:=gen_random_uuid(); v_booth uuid:=gen_random_uuid();
  v_request uuid:=gen_random_uuid(); v_task uuid:=gen_random_uuid();
  v_first date:=date '2099-04-03'; v_second date:=date '2099-04-06'; v_third date:=date '2099-04-08';
  v_days date[]:=array[v_first,v_second,v_third];
  v_geometry constant jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_hours constant jsonb:='[{"openTime":"21:00","closeTime":"01:00"},{"openTime":"21:00","closeTime":"01:00"},null]';
  v_result jsonb; v_saved jsonb; v_command jsonb;
begin
  if has_function_privilege('anon','public.set_event_day_hours(uuid,uuid,date,text,text,bigint)','EXECUTE')
    or has_function_privilege('anon','public.create_team_and_event_with_schedule(uuid,text,text,text,date[],jsonb)','EXECUTE')
    or has_table_privilege('authenticated','private.activity_initial_hours','SELECT') then
    raise exception 'Activity hours permissions are too broad.';
  end if;
  insert into auth.users(id) values(v_owner),(v_runner),(v_outside);
  set local role authenticated;
  perform pg_temp.hours_actor(v_owner);
  begin
    perform public.create_team_and_event_with_schedule(v_operation,'Night events','Late opening','Owner',v_days,'[null]');
    raise exception 'A mismatched schedule length was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_and_event_with_schedule(v_operation,'Night events','Late opening','Owner',v_days,'[null,42,null]');
    raise exception 'A non-hour scalar was accepted.';
  exception when invalid_parameter_value then null; end;
  v_result:=public.create_team_and_event_with_schedule(v_operation,'Night events','Late opening','Owner',v_days,v_hours);
  v_team:=(v_result->>'teamId')::uuid;
  v_event:=(v_result->>'eventId')::uuid;
  v_result:=public.get_event_days(v_team,v_event);
  if v_result->'days' is distinct from to_jsonb(v_days)
    or v_result->'schedules' is distinct from jsonb_build_array(
      jsonb_build_object('date',v_first,'openTime','21:00','closeTime','01:00','revision','1'),
      jsonb_build_object('date',v_second,'openTime','21:00','closeTime','01:00','revision','1'),
      jsonb_build_object('date',v_third,'openTime',null,'closeTime',null,'revision','1')) then
    raise exception 'The activity was not created with its own hours for each day.';
  end if;

  v_saved:=public.set_event_day_hours(v_team,v_event,v_second,'10:00','17:30',1);
  if v_saved is distinct from jsonb_build_object('date',v_second,'openTime','10:00','closeTime','17:30','revision','2')
    or public.set_event_day_hours(v_team,v_event,v_second,'10:00','17:30',1) is distinct from v_saved then
    raise exception 'Editing an activity day was not versioned or safely retryable.';
  end if;
  begin
    perform public.set_event_day_hours(v_team,v_event,v_second,'10:00','18:00',1);
    raise exception 'A conflicting change was not rejected.';
  exception when serialization_failure then null; end;
  begin
    perform public.set_event_day_hours(v_team,v_event,v_second,'10:00',null,2);
    raise exception 'Partial hours were accepted.';
  exception when invalid_parameter_value then null; end;

  v_result:=public.create_team_and_event_with_schedule(v_operation,'Night events','Late opening','Owner',v_days,v_hours);
  if (v_result->>'duplicate')::boolean is distinct from true
    or public.get_event_days(v_team,v_event)->'schedules'->1 is distinct from v_saved then
    raise exception 'Creation retry restored original day hours.';
  end if;
  begin
    perform public.create_team_and_event_with_schedule(v_operation,'Night events','Late opening','Owner',v_days,'[null,null,null]');
    raise exception 'A creation retry accepted different hours.';
  exception when invalid_parameter_value then null; end;
  v_other:=(public.create_team_event_with_schedule(v_other_operation,v_team,'Daytime event',array[v_third],
    '[{"openTime":"10:00","closeTime":"17:00"}]')->>'eventId')::uuid;
  if public.get_event_days(v_team,v_other)#>>'{schedules,0,openTime}' is distinct from '10:00' then
    raise exception 'The existing team creation path did not store hours.';
  end if;

  reset role;
  insert into public.team_members(team_id,user_id,role,display_name) values(v_team,v_runner,'member','Runner');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'East venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Night map template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
    values(v_map,v_team,v_event,v_hall,v_version,'Night map',v_first);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_event,v_map,'one','A-01',v_geometry);
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(v_request,v_team,v_event,repeat('b',64),'A-01','Signed book',1,v_booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
    values(v_task,v_team,v_event,v_request,v_booth);

  set local role authenticated;
  perform pg_temp.hours_actor(v_runner);
  if public.get_event_days(v_team,v_event)->'schedules'->1 is distinct from v_saved then
    raise exception 'An activity runner cannot view the current hours.';
  end if;
  begin
    perform public.set_event_day_hours(v_team,v_event,v_first,null,null,1);
    raise exception 'An activity runner could change its hours.';
  exception when insufficient_privilege then null; end;
  v_command:=jsonb_build_object('kind','save','taskId',v_task,'revision',null,'dueAt','2099-04-04T02:00:00+09:00',
    'leadMinutes',10,'messageTemplate','{booth} at {time}','audience',jsonb_build_object('kind','self'));
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_command||'{"dueAt":"2099-04-03T21:55:00+09:00"}');
    raise exception 'A deferral was accepted before opening plus an hour.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_command||'{"dueAt":"2099-04-04T02:05:00+09:00"}');
    raise exception 'A deferral was accepted after closing plus an hour.';
  exception when invalid_parameter_value then null; end;
  if public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_command)#>>'{rows,0,taskId}' is distinct from v_task::text then
    raise exception 'An overnight follow-up was not accepted for the original activity day.';
  end if;

  perform pg_temp.hours_actor(v_owner);
  perform public.set_event_day_hours(v_team,v_event,v_first,null,null,1);
  if public.get_event_days(v_team,v_event)#>>'{schedules,0,revision}' is distinct from '2' then
    raise exception 'Clearing hours did not save a day-specific override.';
  end if;
  perform pg_temp.hours_actor(v_runner);
  v_command:=v_command||'{"revision":"1","dueAt":"2099-04-03T08:00:00+09:00"}';
  if public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_command)#>>'{rows,0,revision}' is distinct from '2' then
    raise exception 'A day with unset hours should permit the whole calendar date.';
  end if;

  perform pg_temp.hours_actor(v_outside);
  begin
    perform public.get_event_days(v_team,v_event);
    raise exception 'An outsider viewed activity hours.';
  exception when insufficient_privilege then null; end;
  reset role;
end $$;

set constraints all immediate;
rollback;
select 'Activity day hours: independent editing, exact creation replay, authorization and overnight reminder windows passed.' as verification;
