-- Verify initial hall setup with the same RPCs used by the app; roll back fixtures.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.initial_hall_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_other_team uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_other_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_other_hall uuid:=gen_random_uuid();
  v_new_venue uuid:=gen_random_uuid();
  v_new_hall uuid:=gen_random_uuid();
  v_failed_venue uuid:=gen_random_uuid();
  v_failed_hall uuid:=gen_random_uuid();
  v_first_venue uuid:=gen_random_uuid();
  v_first_hall uuid:=gen_random_uuid();
  v_create uuid:=gen_random_uuid();
  v_failed uuid:=gen_random_uuid();
  v_empty uuid:=gen_random_uuid();
  v_legacy uuid:=gen_random_uuid();
  v_bootstrap uuid:=gen_random_uuid();
  v_day1 date:='2099-05-02';
  v_day2 date:='2099-05-04';
  v_day3 date:='2099-05-05';
  v_days date[]:=array[v_day1,v_day2,v_day3];
  v_hours constant jsonb:='[{"openTime":"21:00","closeTime":"01:00"},null,null]';
  v_event uuid;
  v_first_event uuid;
  v_first_team uuid;
  v_saved jsonb;
  v_result jsonb;
  v_plan jsonb;
  v_retry jsonb;
  v_venues jsonb;
  v_halls jsonb;
begin
  if has_function_privilege('anon','public.create_team_event_with_halls(uuid,uuid,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.create_team_and_event_with_halls(uuid,text,text,text,date[],jsonb,jsonb,jsonb,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.complete_initial_activity_hall_plan(jsonb,date[],jsonb,jsonb,jsonb)','EXECUTE')
    or has_table_privilege('authenticated','private.activity_initial_hall_plans','SELECT') then
    raise exception 'Initial hall plan is directly accessible outside the authorized RPCs.';
  end if;
  insert into auth.users(id) values(v_owner),(v_member);
  insert into public.teams(id,name,created_by) values(v_team,'Initial halls fixture',v_owner),(v_other_team,'Unrelated team',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Owner'),(v_team,v_member,'member','General member');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Existing venue'),(v_other_venue,v_other_team,'Other venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Existing hall'),
    (v_other_hall,v_other_team,v_other_venue,'Other hall');

  set local role authenticated;
  perform pg_temp.initial_hall_actor(v_owner);
  v_plan:=jsonb_build_array(jsonb_build_object('day',v_day1,'hallIds',array[v_hall,v_new_hall]),
    jsonb_build_object('day',v_day2,'hallIds',array[v_new_hall]),jsonb_build_object('day',v_day3,'hallIds','[]'::jsonb));
  v_venues:=jsonb_build_array(jsonb_build_object('id',v_new_venue,'name',' New venue '));
  v_halls:=jsonb_build_array(jsonb_build_object('id',v_new_hall,'venueId',v_new_venue,'name','New hall'));
  v_saved:=public.create_team_event_with_halls(v_create,v_team,'Selected halls',v_days,v_hours,array[v_member],v_plan,v_venues,v_halls);
  v_event:=(v_saved->>'eventId')::uuid;
  if (select count(*) from public.list_event_map_configuration_for_days(v_team,v_event))<>3
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event)
      where (event_day,hall_id,venue_id)=(v_day1,v_hall,v_venue))
    or (select count(*) from public.list_event_map_configuration_for_days(v_team,v_event)
      where event_day in (v_day1,v_day2) and hall_id=v_new_hall and venue_id=v_new_venue and venue_name='New venue'
        and configuration_revision=1 and draft_id is null)<>2
    or public.get_event_days(v_team,v_event)->'schedules'->0->>'closeTime' is distinct from '01:00'
    or (public.get_event_members(v_team,v_event)->'members') @>
      jsonb_build_array(jsonb_build_object('userId',v_member,'role','runner')) is not true then
    raise exception 'Activity creation did not save the correct daily halls, venue, hours or membership.';
  end if;

  -- A retry reads the immutable original plan. It never rewrites later changes.
  perform public.save_map_hall(v_team,v_new_venue,v_new_hall,1,'Renamed hall',gen_random_uuid());
  v_retry:=jsonb_build_array(jsonb_build_object('day',v_day2,'hallIds',array[v_new_hall]),
    jsonb_build_object('day',v_day1,'hallIds',array[v_new_hall,v_hall,v_hall]));
  v_result:=public.create_team_event_with_halls(v_create,v_team,'Selected halls',v_days,v_hours,array[v_owner,v_member],
    v_retry,jsonb_build_array(jsonb_build_object('id',v_new_venue,'name','New venue')),v_halls);
  if v_result->>'duplicate' is distinct from 'true' or v_result->>'eventId' is distinct from v_event::text
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event)
      where hall_id=v_new_hall and hall_name='Renamed hall') then
    raise exception 'Equivalent retry failed or changed the existing catalogue.';
  end if;
  begin
    perform public.create_team_event_with_halls(v_create,v_team,'Selected halls',v_days,v_hours,array[v_member],
      jsonb_build_array(jsonb_build_object('day',v_day1,'hallIds',array[v_hall])),v_venues,v_halls);
    raise exception 'An altered hall plan replayed an earlier creation.';
  exception when invalid_parameter_value then null; end;

  begin
    perform public.create_team_event_with_halls(v_empty,v_team,'No halls',v_days,v_hours,array[]::uuid[],'[]');
    raise exception 'A new activity was created without any selected halls.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_event_with_halls(gen_random_uuid(),v_team,'Unknown date',v_days,v_hours,array[]::uuid[],
      jsonb_build_array(jsonb_build_object('day',v_day1-1,'hallIds',array[v_hall])));
    raise exception 'A hall was attached to a date outside the new activity.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_event_with_halls(v_failed,v_team,'Foreign hall',v_days,v_hours,array[]::uuid[],
      jsonb_build_array(jsonb_build_object('day',v_day1,'hallIds',array[v_hall]),
        jsonb_build_object('day',v_day2,'hallIds',array[v_other_hall])),
      jsonb_build_array(jsonb_build_object('id',v_failed_venue,'name','Rolled back venue')),
      jsonb_build_array(jsonb_build_object('id',v_failed_hall,'venueId',v_failed_venue,'name','Rolled back hall')));
    raise exception 'A hall from another team was attached.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.create_team_event_with_halls(gen_random_uuid(),v_team,'Foreign venue',v_days,v_hours,array[]::uuid[],
      jsonb_build_array(jsonb_build_object('day',v_day1,'hallIds',array[v_hall])),
      '[]',jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'venueId',v_other_venue,'name','Foreign venue hall')));
    raise exception 'An inline hall was created under another team venue.';
  exception when foreign_key_violation then null; end;

  perform pg_temp.initial_hall_actor(v_member);
  begin
    perform public.create_team_event_with_halls(gen_random_uuid(),v_team,'Unauthorized',v_days,v_hours,array[]::uuid[],
      jsonb_build_array(jsonb_build_object('day',v_day1,'hallIds',array[v_hall])));
    raise exception 'A team general member created an activity with halls.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.initial_hall_actor(v_owner);
  perform public.create_team_event_with_members(v_legacy,v_team,'Original API',v_days,v_hours,array[]::uuid[]);
  begin
    perform public.create_team_event_with_halls(v_legacy,v_team,'Original API',v_days,v_hours,array[]::uuid[],
      jsonb_build_array(jsonb_build_object('day',v_day1,'hallIds',array[v_hall])));
    raise exception 'The new RPC changed a creation recorded through the original API.';
  exception when invalid_parameter_value then null; end;

  v_plan:=jsonb_build_array(jsonb_build_object('day',v_day2,'hallIds',array[v_first_hall]));
  v_venues:=jsonb_build_array(jsonb_build_object('id',v_first_venue,'name','First venue'));
  v_halls:=jsonb_build_array(jsonb_build_object('id',v_first_hall,'venueId',v_first_venue,'name','First hall'));
  v_saved:=public.create_team_and_event_with_halls(v_bootstrap,'New team','First activity','Founder',
    v_days,v_hours,v_plan,v_venues,v_halls);
  v_first_team:=(v_saved->>'teamId')::uuid;
  v_first_event:=(v_saved->>'eventId')::uuid;
  v_result:=public.create_team_and_event_with_halls(v_bootstrap,'New team','First activity','Founder',
    v_days,v_hours,v_plan,v_venues,v_halls);
  if v_result->>'duplicate' is distinct from 'true' or v_result->>'eventId' is distinct from v_first_event::text
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_first_team,v_first_event)
      where (event_day,venue_id,hall_id)=(v_day2,v_first_venue,v_first_hall))
    or public.get_event_members(v_first_team,v_first_event)->'members' @>
      jsonb_build_array(jsonb_build_object('userId',v_owner,'activityRole','owner')) is not true then
    raise exception 'First activity did not atomically create its own catalogue, date or owner membership.';
  end if;
  reset role;

  if exists(select 1 from private.event_creation_receipts where operation_id in (v_failed,v_empty))
    or exists(select 1 from public.events where team_id=v_team and name in ('Foreign hall','Foreign venue','No halls','Unknown date','Unauthorized'))
    or exists(select 1 from public.venues where id=v_failed_venue)
    or exists(select 1 from public.halls where id=v_failed_hall)
    or (select count(*) from private.map_asset_command_receipts
      where (team_id,event_id,command_type)=(v_team,v_event,'attach_event_map_hall'))<>3 then
    raise exception 'Failed creation left partial state or a retry created extra attachments.';
  end if;
end $$;

select 'Activity creation attached scoped halls by day, preserved schedules and members, replayed safely and rolled back failed plans.' as verification;
rollback;
