-- Selected activity authorization and compatibility, with no retained records.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';
create function pg_temp.selected_actor(p_user uuid) returns void language plpgsql as $$begin
  perform set_config('request.jwt.claim.sub',p_user::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_user,'is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_admin uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid();
  v_other_admin uuid:=gen_random_uuid(); v_outside uuid:=gen_random_uuid(); v_day_user uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_legacy uuid:=gen_random_uuid(); v_event uuid; v_solo uuid;
  v_create uuid:=gen_random_uuid(); v_bootstrap uuid:=gen_random_uuid(); v_new_team uuid; v_first uuid;
  v_days date[]:=array[date '2099-08-02',date '2099-08-05'];
  v_hours jsonb:='[{"openTime":"10:00","closeTime":"16:00"},{"openTime":"21:00","closeTime":"01:00"}]';
  v_result jsonb; v_saved jsonb; v_roster jsonb; v_directory jsonb; v_revision bigint;
begin
  if has_function_privilege('anon','public.create_team_event_with_members(uuid,uuid,text,date[],jsonb,uuid[])','EXECUTE')
    or has_function_privilege('anon','public.create_team_and_event_selected(uuid,text,text,text,date[],jsonb)','EXECUTE')
    or has_function_privilege('anon','public.list_team_activity_directory(uuid)','EXECUTE')
    or has_function_privilege('anon','public.rename_team(uuid,text,text)','EXECUTE')
    or has_table_privilege('authenticated','private.activity_initial_members','SELECT') then
    raise exception 'Selected activity permissions are too broad.';
  end if;
  insert into auth.users(id) values(v_owner),(v_admin),(v_runner),(v_other_admin),(v_outside),(v_day_user);
  insert into public.teams(id,name,created_by) values(v_team,'Selected team',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Owner'),(v_team,v_admin,'admin','Selected manager'),
    (v_team,v_runner,'member','Selected runner'),(v_team,v_other_admin,'admin','Unselected manager');
  insert into public.events(team_id,id,name) values(v_team,v_legacy,'Historical activity');
  perform pg_temp.selected_actor(v_owner);
  set local role authenticated;
  v_saved:=public.create_team_event_with_members(v_create,v_team,'Selected activity',v_days,v_hours,array[v_admin,v_runner]);
  v_event:=(v_saved->>'eventId')::uuid;
  v_result:=public.create_team_event_with_members(v_create,v_team,'Selected activity',v_days,v_hours,array[v_runner,v_owner,v_admin,v_runner]);
  if not (v_result->>'duplicate')::boolean or v_result->>'eventId'<>v_saved->>'eventId' then
    raise exception 'Selected-member set normalization or replay failed.'; end if;
  v_result:=public.get_event_days(v_team,v_event);
  if v_result->'days'<>to_jsonb(v_days) or v_result->'schedules'->1->>'closeTime'<>'01:00' then
    raise exception 'Selected creation lost dates or overnight hours.'; end if;
  v_roster:=public.get_event_members(v_team,v_event);
  if jsonb_array_length(v_roster->'members')<>3 or not (v_roster->'members' @>
    jsonb_build_array(jsonb_build_object('userId',v_admin,'role','lead','teamRole',null),
      jsonb_build_object('userId',v_runner,'role','runner','teamRole',null))) then
    raise exception 'Initial activity role mapping is incorrect: %',v_roster; end if;
  begin
    perform public.create_team_event_with_members(v_create,v_team,'Selected activity',v_days,v_hours,array[v_admin]);
    raise exception 'A changed member selection replayed an old creation.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_event_with_members(gen_random_uuid(),v_team,'Invalid member',v_days,v_hours,array[v_outside]);
    raise exception 'An outside account was selected without team membership.';
  exception when serialization_failure then null; end;
  begin
    perform public.create_team_event_with_members(gen_random_uuid(),v_team,'Invalid schedule',v_days,'[null]',array[v_runner]);
    raise exception 'An invalid schedule left a selected activity.';
  exception when invalid_parameter_value then null; end;

  perform pg_temp.selected_actor(v_other_admin);
  v_directory:=public.list_team_activity_directory(v_team);
  if not (v_directory->>'canManage')::boolean or not (v_directory->'events' @>
    jsonb_build_array(jsonb_build_object('id',v_event,'canEnter',false,'canManage',false,'membershipMode','selected'))) then
    raise exception 'The unselected manager lost basic directory visibility or received entry: %',v_directory; end if;
  if exists(select 1 from public.events e where e.id=v_event)
    or private.can_read_event(v_team,v_event) or private.can_manage_event(v_team,v_event)
    or exists(select 1 from jsonb_array_elements(public.list_my_access_spaces()->'events') e(value) where e.value->>'id'=v_event::text) then
    raise exception 'An unselected team manager entered the selected activity.'; end if;
  if not private.can_manage_event(v_team,v_legacy) then raise exception 'Legacy inherited management was changed.'; end if;
  begin perform public.get_event_members(v_team,v_event); raise exception 'Unselected roster access succeeded.';
    exception when insufficient_privilege then null; end;
  begin perform public.get_event_days(v_team,v_event); raise exception 'Unselected day detail access succeeded.';
    exception when insufficient_privilege then null; end;
  begin perform public.list_field_chat_rooms(v_team,v_event,v_days[1]); raise exception 'Unselected chat access succeeded.';
    exception when insufficient_privilege then null; end;
  begin perform public.list_activity_map_assets(v_team,v_event); raise exception 'Unselected activity map access succeeded.';
    exception when insufficient_privilege then null; end;
  v_result:=public.rename_team(v_team,' Renamed team ','Selected team');
  if v_result->>'name'<>'Renamed team' or public.rename_team(v_team,'Renamed team','Selected team')<>v_result then
    raise exception 'Administrator rename or same-target retry failed.'; end if;
  begin perform public.rename_team(v_team,'Wrong overwrite','Selected team'); raise exception 'A stale team rename overwrote a newer name.';
    exception when serialization_failure then null; end;

  perform pg_temp.selected_actor(v_runner);
  if private.can_manage_event(v_team,v_event) then raise exception 'Selected runner manages the activity.'; end if;
  if not private.can_read_event(v_team,v_event) then raise exception 'Selected runner lost activity access.'; end if;
  begin perform public.rename_team(v_team,'Runner rename','Renamed team'); raise exception 'Runner renamed the team.';
    exception when insufficient_privilege then null; end;
  begin perform public.create_team_event_with_members(gen_random_uuid(),v_team,'Runner creation',v_days,v_hours,array[v_runner]);
    raise exception 'Runner created a team activity.'; exception when insufficient_privilege then null; end;
  begin perform public.save_map_venue(v_team,gen_random_uuid(),0,'Forbidden venue','','',gen_random_uuid());
    raise exception 'Runner edited the shared venue catalogue.'; exception when insufficient_privilege then null; end;

  perform pg_temp.selected_actor(v_owner);
  v_result:=public.update_team_member(v_team,v_runner,gen_random_uuid(),'set_role',0,'admin');
  v_revision:=(v_result->>'revision')::bigint;
  v_result:=public.update_team_member(v_team,v_admin,gen_random_uuid(),'set_role',v_revision,'member');
  v_revision:=(v_result->>'revision')::bigint;
  perform pg_temp.selected_actor(v_runner);
  if private.can_manage_event(v_team,v_event) then raise exception 'Team promotion overwrote an activity runner role.'; end if;
  perform pg_temp.selected_actor(v_admin);
  if not private.can_manage_event(v_team,v_event) then raise exception 'Team demotion removed independently assigned activity management.'; end if;
  -- The event manager may use activity assets, but does not gain team-catalogue edits.
  perform public.list_activity_map_assets(v_team,v_event);
  begin perform public.save_map_venue(v_team,gen_random_uuid(),0,'Forbidden venue','','',gen_random_uuid());
    raise exception 'Activity management leaked team-catalogue writes.'; exception when insufficient_privilege then null; end;

  perform pg_temp.selected_actor(v_owner);
  v_result:=public.create_team_event_with_members(gen_random_uuid(),v_team,'Sole manager activity',v_days,v_hours,array[v_admin]);
  v_solo:=(v_result->>'eventId')::uuid;
  perform public.update_event_member(gen_random_uuid(),v_team,v_solo,v_admin,'runner','active','lead','active');
  perform pg_temp.selected_actor(v_admin);
  perform public.update_event_member(gen_random_uuid(),v_team,v_solo,v_owner,'lead','active','runner','active');
  perform pg_temp.selected_actor(v_owner);
  begin perform public.update_team_member(v_team,v_admin,gen_random_uuid(),'remove',v_revision);
    raise exception 'Removing the sole selected activity manager succeeded.'; exception when check_violation then null; end;
  perform pg_temp.selected_actor(v_admin);
  perform public.update_event_member(gen_random_uuid(),v_team,v_solo,v_owner,'runner','active','lead','active');
  perform pg_temp.selected_actor(v_owner);
  v_result:=public.update_team_member(v_team,v_admin,gen_random_uuid(),'remove',v_revision);
  v_revision:=(v_result->>'revision')::bigint;
  perform pg_temp.selected_actor(v_admin);
  if private.can_read_event(v_team,v_event) then raise exception 'Team removal did not revoke existing activity access.'; end if;
  begin perform public.list_team_activity_directory(v_team); raise exception 'Removed member retained team directory.';
    exception when insufficient_privilege then null; end;

  perform pg_temp.selected_actor(v_owner);
  perform public.update_team_member(v_team,v_runner,gen_random_uuid(),'transfer_ownership',v_revision);
  perform pg_temp.selected_actor(v_runner);
  if not private.can_read_event(v_team,v_event) or private.can_manage_event(v_team,v_event) then
    raise exception 'Team ownership transfer absorbed or elevated a selected activity grant.'; end if;
  perform pg_temp.selected_actor(v_owner);
  v_result:=public.create_team_and_event_selected(v_bootstrap,'New selected team','First selected activity','Owner',v_days,v_hours);
  v_new_team:=(v_result->>'teamId')::uuid; v_first:=(v_result->>'eventId')::uuid;
  if not (public.create_team_and_event_selected(v_bootstrap,'New selected team','First selected activity','Owner',v_days,v_hours)->>'duplicate')::boolean then
    raise exception 'Selected bootstrap did not replay.'; end if;
  reset role;
  insert into public.team_members(team_id,user_id,role,display_name) values(v_new_team,v_outside,'admin','Later teammate');
  perform pg_temp.selected_actor(v_outside); set local role authenticated;
  if private.can_read_event(v_new_team,v_first) then raise exception 'A later team join entered the selected first activity.'; end if;
  if not (public.list_team_activity_directory(v_new_team)->'events' @>
    jsonb_build_array(jsonb_build_object('id',v_first,'canEnter',false,'membershipMode','selected'))) then
    raise exception 'Later teammate cannot inspect the basic activity directory.'; end if;
  reset role;
end $$;
select 'Selected activity roles, directory isolation, creation replay, schedules, team changes and legacy compatibility passed.' as verification;
rollback;
