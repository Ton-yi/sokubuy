-- Hosted-compatible verification. All activity fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_manager uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_day_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_other_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_other_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_empty uuid:=gen_random_uuid();
  v_foreign uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_operation uuid:=gen_random_uuid();
  v_day date:=date '2099-07-03';
  v_attached jsonb;
begin
  if has_function_privilege('anon','public.attach_activity_map_venue(uuid,uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.list_activity_map_venues(uuid,uuid)','EXECUTE')
    or has_table_privilege('authenticated','private.activity_map_venues','SELECT') then
    raise exception 'Activity venue associations are exposed outside the scoped commands.';
  end if;
  insert into auth.users(id) values(v_owner),(v_manager),(v_runner),(v_day_guest);
  insert into public.teams(id,name,created_by) values
    (v_team,'Activity venue fixture',v_owner),(v_other_team,'Foreign venue fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (v_team,v_owner,'owner','member','Owner'),(v_team,v_manager,'member','event_guest','Activity manager'),
    (v_team,v_runner,'member','member','Runner'),(v_team,v_day_guest,'member','event_guest','Day guest');
  insert into public.events(id,team_id,name) values
    (v_event,v_team,'Activity venue fixture'),(v_other_event,v_team,'Other activity fixture');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_manager,'lead');
  insert into public.venues(id,team_id,name) values
    (v_venue,v_team,'Venue with hall'),(v_empty,v_team,'Venue without hall'),(v_foreign,v_other_team,'Foreign venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Main hall');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1],0);
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_day_guest,v_day);
  set local role authenticated;

  perform set_config('request.jwt.claim.sub',v_manager::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_manager,'role','authenticated','is_anonymous',false)::text,true);
  if public.list_activity_map_venues(v_team,v_event)->'venues' is distinct from '[]'::jsonb then
    raise exception 'The full team directory appeared in an empty activity.';
  end if;
  begin
    perform public.attach_activity_map_venue(v_team,v_event,v_foreign,gen_random_uuid());
    raise exception 'A foreign team venue was attached.';
  exception when foreign_key_violation then null; end;
  begin
    perform public.attach_activity_map_venue(v_team,v_other_event,v_venue,gen_random_uuid());
    raise exception 'An activity manager attached a venue to another activity.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_activity_map_venues(v_team,v_other_event);
    raise exception 'An activity manager read the standalone venues of another activity.';
  exception when insufficient_privilege then null; end;

  v_attached:=public.attach_activity_map_venue(v_team,v_event,v_empty,v_operation);
  if v_attached is distinct from jsonb_build_object('teamId',v_team,'eventId',v_event,'venueId',v_empty)
    or public.attach_activity_map_venue(v_team,v_event,v_empty,v_operation) is distinct from v_attached
    or public.attach_activity_map_venue(v_team,v_event,v_empty,gen_random_uuid()) is distinct from v_attached
    or public.list_activity_map_venues(v_team,v_event)->'venues' is distinct from
      jsonb_build_array(jsonb_build_object('id',v_empty,'name','Venue without hall'))
    or exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event)) then
    raise exception 'An empty venue association failed, changed on replay, duplicated, or created a hall.';
  end if;
  begin
    perform public.attach_activity_map_venue(v_team,v_event,v_venue,v_operation);
    raise exception 'An operation ID was reused for a different venue.';
  exception when invalid_parameter_value then null; end;

  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day+1);
  if (select count(*) from public.list_event_map_configuration_for_days(v_team,v_event))<>1
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event) c
      where c.venue_id=v_venue and c.hall_id=v_hall and c.event_day=v_day+1) then
    raise exception 'Existing hall attachment lost its day or venue.';
  end if;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  if public.list_activity_map_venues(v_team,v_event)->'venues' is distinct from
    jsonb_build_array(jsonb_build_object('id',v_empty,'name','Venue without hall')) then
    raise exception 'An activity-wide runner did not see the scoped standalone venue.';
  end if;
  begin
    perform public.attach_activity_map_venue(v_team,v_event,v_venue,gen_random_uuid());
    raise exception 'A runner attached a venue.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_day_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_day_guest,'role','authenticated','is_anonymous',false)::text,true);
  if public.list_activity_map_venues(v_team,v_event)->'venues' is distinct from '[]'::jsonb then
    raise exception 'A day-only guest saw a standalone activity-wide venue.';
  end if;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  if public.list_activity_map_venues(v_team,v_other_event)->'venues' is distinct from '[]'::jsonb then
    raise exception 'Activity venue association leaked to another activity of the same team.';
  end if;
  if (public.delete_team_map_asset(v_team,'venue',v_empty,1,gen_random_uuid())->>'removed')::boolean is distinct from true then
    raise exception 'The empty venue could not be removed from the team directory.';
  end if;
  if public.list_activity_map_venues(v_team,v_event)->'venues' is distinct from '[]'::jsonb then
    raise exception 'An archived empty venue remained in the activity picker.';
  end if;
  begin
    perform public.attach_activity_map_venue(v_team,v_event,v_empty,gen_random_uuid());
    raise exception 'An archived venue was attached.';
  exception when foreign_key_violation then null; end;
end;
$$;
select 'Activity venue attachment: standalone association, day-specific halls, scope, replay, and archive filtering passed.' as verification;
rollback;
