-- Verify atomic date and hour edits against the existing activity data and permissions.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.schedule_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_member uuid:=gen_random_uuid(); v_team uuid; v_event uuid;
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_first date:=date '2099-04-03'; v_second date:=date '2099-04-06'; v_third date:=date '2099-04-08';
  v_initial jsonb; v_saved jsonb; v_current jsonb; v_fresh_revisions jsonb;
  v_expected jsonb:=jsonb_build_object('2099-04-03','0');
  v_hours constant jsonb:='[{"openTime":"21:00","closeTime":"01:00"},{"openTime":"09:00","closeTime":"17:00"}]';
begin
  if has_function_privilege('anon','public.set_event_schedule(uuid,uuid,date[],jsonb,bigint,jsonb)','EXECUTE') then
    raise exception 'Anonymous users can invoke activity calendar edits.';
  end if;
  insert into auth.users(id) values(v_owner),(v_member);
  set local role authenticated;
  perform pg_temp.schedule_actor(v_owner);
  v_initial:=public.create_team_and_event_with_days(gen_random_uuid(),'Schedule team','Calendar test','Owner',array[v_first]);
  v_team:=(v_initial->>'teamId')::uuid;
  v_event:=(v_initial->>'eventId')::uuid;
  v_initial:=public.get_event_days(v_team,v_event);

  if public.set_event_schedule(v_team,v_event,array[v_first],'[null]',(v_initial->>'revision')::bigint,v_expected) is distinct from v_initial
    or v_initial#>>'{schedules,0,revision}' is distinct from '0' then
    raise exception 'Saving unmodified dates changed a legacy unscheduled day.';
  end if;
  begin
    perform public.set_event_schedule(v_team,v_event,array[v_first,v_second],
      '[{"openTime":"21:00","closeTime":"01:00"},{"openTime":"09:00"}]',(v_initial->>'revision')::bigint,v_expected);
    raise exception 'A partial time pair was accepted.';
  exception when invalid_parameter_value then null; end;
  if public.get_event_days(v_team,v_event) is distinct from v_initial then
    raise exception 'A rejected save partially changed the date or its time.';
  end if;

  v_saved:=public.set_event_schedule(v_team,v_event,array[v_first,v_second],v_hours,(v_initial->>'revision')::bigint,v_expected);
  if v_saved->'days' is distinct from to_jsonb(array[v_first,v_second])
    or v_saved#>>'{schedules,0,openTime}' is distinct from '21:00'
    or v_saved#>>'{schedules,0,closeTime}' is distinct from '01:00'
    or v_saved#>>'{schedules,0,revision}' is distinct from '1'
    or v_saved#>>'{schedules,1,openTime}' is distinct from '09:00'
    or public.set_event_schedule(v_team,v_event,array[v_first,v_second],v_hours,(v_initial->>'revision')::bigint,v_expected) is distinct from v_saved then
    raise exception 'Saving dates and independent overnight hours failed or repeated a committed write.';
  end if;

  perform public.set_event_day_hours(v_team,v_event,v_second,'10:00','18:00',1);
  v_current:=public.get_event_days(v_team,v_event);
  begin
    perform public.set_event_schedule(v_team,v_event,array[v_first,v_second,v_third],v_hours||'[null]',
      (v_saved->>'revision')::bigint,'{"2099-04-03":"1","2099-04-06":"1"}');
    raise exception 'The calendar editor overwrote a newer individual day edit.';
  exception when serialization_failure then null; end;
  if public.get_event_days(v_team,v_event) is distinct from v_current then
    raise exception 'A stale calendar edit partially added another date.';
  end if;

  reset role;
  insert into public.team_members(team_id,user_id,role,display_name) values(v_team,v_member,'member','Member');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Calendar venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Calendar hall');
  set local role authenticated;
  v_fresh_revisions:='{"2099-04-03":"1","2099-04-06":"2"}';
  perform pg_temp.schedule_actor(v_member);
  begin
    perform public.set_event_schedule(v_team,v_event,array[v_first],'[null]',(v_current->>'revision')::bigint,v_fresh_revisions);
    raise exception 'An ordinary member could edit the activity calendar.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.schedule_actor(v_owner);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_second);
  begin
    perform public.set_event_schedule(v_team,v_event,array[v_first],'[null]',(v_current->>'revision')::bigint,v_fresh_revisions);
    raise exception 'The calendar editor removed an activity date associated with a map.';
  exception when foreign_key_violation then null; end;
  if public.get_event_days(v_team,v_event) is distinct from v_current then
    raise exception 'Removing a protected date partially cleared the first day hours.';
  end if;

  v_saved:=public.set_event_schedule(v_team,v_event,array[v_first,v_second,v_third],
    '[null,{"openTime":"10:00","closeTime":"18:00"},null]',(v_current->>'revision')::bigint,v_fresh_revisions);
  if v_saved#>>'{schedules,0,revision}' is distinct from '2' or v_saved#>>'{schedules,0,openTime}' is not null
    or v_saved#>>'{schedules,1,revision}' is distinct from '2' or v_saved#>>'{schedules,1,openTime}' is distinct from '10:00'
    or v_saved#>>'{schedules,2,revision}' is distinct from '1' or v_saved#>>'{schedules,2,openTime}' is not null then
    raise exception 'Clearing hours or adding an explicitly unscheduled day did not preserve other dates.';
  end if;
  reset role;
end $$;

set constraints all immediate;
rollback;
select 'Activity calendar settings: atomic dates and hours, overnight times, exact retry, stale and protected dates, and permissions passed.' as verification;
