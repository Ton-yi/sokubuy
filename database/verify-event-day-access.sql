-- Exercise day-only join and read/write scope using authenticated RPC and RLS.
begin;

create function pg_temp.day_access_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_first uuid:=gen_random_uuid();
  v_second uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_other uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_due timestamptz:=now()+interval '1 minute';
  v_day2 date:=(v_due at time zone 'Asia/Tokyo')::date;
  v_day1 date:=v_day2-2;
  v_subscription uuid:=gen_random_uuid();
  v_team_code text:='team-'||gen_random_uuid();
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_add constant jsonb:='{"type":"add","itemName":"Day purchase","customerName":"Customer","quantity":1,"unitPriceMinor":500,"note":""}';
  v_map1 uuid; v_map2 uuid; v_booth1 uuid; v_booth2 uuid; v_task1 uuid; v_task2 uuid;
  v_code1 text; v_code2 text; v_result jsonb; v_reminder2 jsonb;
begin
  if has_function_privilege('anon','public.join_event_day(text,text)','EXECUTE') or
    has_function_privilege('authenticated','private.has_day_event_access(uuid,uuid,uuid)','EXECUTE') or
    has_table_privilege('authenticated','private.event_day_invites','SELECT') then
    raise exception 'Day membership credentials or private predicates are exposed.';
  end if;
  insert into auth.users(id) values(v_owner),(v_first),(v_second);
  insert into public.teams(id,name,created_by) values(v_team,'Day access test',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values(v_team,v_owner,'owner','Owner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two days'),(v_other,v_team,'Other activity');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Hall');
  insert into private.field_push_subscriptions(id,user_id,endpoint,p256dh,auth_secret,enrolled_at)
    values(v_subscription,v_first,'https://fcm.googleapis.com/wp/day-access-'||v_subscription,
      repeat('B',87),repeat('C',22),now()-interval '1 minute');

  set local role authenticated;
  perform pg_temp.day_access_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day1,v_day2],0);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day1);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day2);
  v_map1:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'Hall','Day one',v_cells,v_rules,v_day1)->>'id')::uuid;
  v_map2:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'Hall','Day two',v_cells,v_rules,v_day2)->>'id')::uuid;
  select id into strict v_booth1 from public.event_booths where event_map_id=v_map1;
  select id into strict v_booth2 from public.event_booths where event_map_id=v_map2;
  v_task1:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1))->>'taskId')::uuid;
  v_task2:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2))->>'taskId')::uuid;
  v_reminder2:=jsonb_build_object('kind','save','taskId',v_task2,
    'dueAt',v_due,'leadMinutes',5,'messageTemplate','{booth} {time}',
    'audience',jsonb_build_object('kind','all'));
  perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_reminder2);

  v_code1:=public.set_event_day_invite(v_team,v_event,v_day1,true)#>>'{invites,0,code}';
  v_code2:=public.set_event_day_invite(v_team,v_event,v_day2,true)#>>'{invites,1,code}';
  if v_code1 is null or v_code2 is null or v_code1=v_code2 then
    raise exception 'Day codes must be distinct and available to managers.';
  end if;

  perform pg_temp.day_access_actor(v_second);
  perform public.join_event_day(v_code2,'Second day');
  perform pg_temp.day_access_actor(v_first);
  v_result:=public.join_event_day(v_code1,'First day');
  if v_result->>'day' is distinct from v_day1::text
    or public.get_my_event_day_scope(v_team,v_event) is distinct from jsonb_build_object(
      'full',false,'days',array[v_day1],'visibleDays',array[v_day1])
    or jsonb_array_length(public.list_my_access_spaces()->'events')<>1 then
    raise exception 'Day join did not yield the intended workspace scope.';
  end if;
  if (select count(*) from public.events where team_id=v_team)<>1
    or (select count(*) from public.event_maps where event_id=v_event)<>1
    or (select count(*) from public.event_booths where event_id=v_event)<>1
    or (select count(*) from public.booth_tasks where event_id=v_event)<>1
    or (select count(*) from public.list_demand_tasks(v_team,v_event,null))<>1
    or jsonb_array_length(public.field_snapshot(v_team,v_event)->'tasks')<>1
    or jsonb_array_length(public.get_event_day_roster(v_team,v_event,v_day1))<>2
    or jsonb_array_length(public.get_field_deferrals(v_team,v_event)->'rows')<>0 then
    raise exception 'Day-only view leaked another day or omitted the joined day.';
  end if;
  begin
    perform public.get_event_day_roster(v_team,v_event,v_day2);
    raise exception 'Another day roster was visible by default.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.get_event_day_access_settings(v_team,v_event);
    raise exception 'A day runner could read invite codes.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2));
    raise exception 'A day runner added a task to another day.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','claim','items',jsonb_build_array(jsonb_build_object('taskId',v_task2,'version','1'))));
    raise exception 'A day runner claimed another day task.';
  exception when insufficient_privilege then null; end;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','claim','items',jsonb_build_array(jsonb_build_object('taskId',v_task1,'version','1'))));
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','handoff','taskId',v_task1,'version','2','assigneeId',v_second));
    raise exception 'Handoff accepted a different-day participant.';
  exception when insufficient_privilege then null; end;
  perform public.set_field_day_presence(v_team,v_event,v_first,v_day1,v_venue);
  if jsonb_array_length(public.get_field_day_presence(v_team,v_event,v_first,v_day1))<>1 then
    raise exception 'The day venue mark was not accessible.';
  end if;

  reset role;
  if exists(select 1 from private.field_deferral_push_candidates(v_subscription,'deferral',v_team,v_event,v_task2)) then
    raise exception 'A deferral push escaped the joined day.';
  end if;
  set local role authenticated;
  perform pg_temp.day_access_actor(v_owner);
  begin
    perform public.set_event_day_visibility(v_team,v_event,v_first,false,array[v_day2+10]);
    raise exception 'Invalid expanded day was accepted.';
  exception when invalid_parameter_value then null; end;
  perform public.set_event_day_visibility(v_team,v_event,v_first,false,array[v_day2]);
  perform pg_temp.day_access_actor(v_first);
  v_result:=public.get_field_deferrals(v_team,v_event)->'rows'->0;
  if jsonb_array_length(public.get_event_day_roster(v_team,v_event,v_day2))<>2
    or v_result->>'eventDay' is distinct from v_day2::text
    or v_result->>'canEdit' is distinct from 'false'
    or v_result->>'notifyMe' is distinct from 'true'
    or jsonb_array_length(public.field_snapshot(v_team,v_event)->'tasks')<>1 then
    raise exception 'Expanded read scope did not isolate operations from roster/reminders.';
  end if;
  begin
    perform public.write_field_deferral(v_team,v_event,gen_random_uuid(),v_reminder2);
    raise exception 'Reminder visibility allowed a write to another day.';
  exception when insufficient_privilege then null; end;

  reset role;
  if not exists(select 1 from private.field_deferral_push_candidates(v_subscription,'deferral',v_team,v_event,v_task2)
      where map_id=v_map1 and task_id=v_task2) then
    raise exception 'Expanded reminder push does not land on an operable map.';
  end if;
  set local role authenticated;
  perform pg_temp.day_access_actor(v_owner);
  perform public.set_event_day_visibility(v_team,v_event,v_first,true,array[]::date[]);
  perform public.set_event_day_member_active(v_team,v_event,v_first,v_day1,false);
  perform pg_temp.day_access_actor(v_first);
  if jsonb_array_length(public.list_my_access_spaces()->'events')<>0 then
    raise exception 'Revoked day access remained in workspaces.';
  end if;
  begin
    perform public.join_event_day(v_code1,'First day');
    raise exception 'A revoked participant reused an invitation.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.day_access_actor(v_owner);
  perform public.set_event_day_member_active(v_team,v_event,v_first,v_day1,true);
  perform public.set_event_day_invite(v_team,v_event,v_day1,false);
  perform pg_temp.day_access_actor(v_first);
  if public.get_my_event_day_scope(v_team,v_event)->'visibleDays' is distinct from to_jsonb(array[v_day1]) then
    raise exception 'Restored membership incorrectly recovered old additional visibility.';
  end if;
  begin
    perform public.join_event_day(v_code1,'First day');
    raise exception 'A disabled day code remained usable.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.day_access_actor(v_owner);
  perform public.save_access_role_settings(v_team,null,0,true,v_team_code,'member',gen_random_uuid());
  perform pg_temp.day_access_actor(v_first);
  perform public.join_by_passphrase('team',v_team_code,'First day',gen_random_uuid());
  if public.get_my_event_day_scope(v_team,v_event) is distinct from jsonb_build_object(
      'full',true,'days',array[v_day1,v_day2],'visibleDays',array[v_day1,v_day2])
    or jsonb_array_length(public.list_my_access_spaces()->'events')<>2 then
    raise exception 'Formal team join did not supersede the day restriction.';
  end if;
  reset role;
end $$;

rollback;
select 'Activity-day access and visibility verification passed.' as verification;
