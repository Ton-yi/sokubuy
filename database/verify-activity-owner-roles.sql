-- Hosted-compatible verification. All activity and account fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.activity_owner_actor(p_user uuid) returns void
language plpgsql as $$begin
  perform set_config('request.jwt.claim.sub',p_user::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_user,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_admin uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_legacy uuid:=gen_random_uuid();
  v_event uuid;
  v_other uuid;
  v_manager_only uuid;
  v_revision bigint:=0;
  v_create uuid:=gen_random_uuid();
  v_bootstrap uuid:=gen_random_uuid();
  v_token text:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  v_day date:=date '2099-08-02';
  v_roster jsonb;
  v_space jsonb;
  v_result jsonb;
begin
  insert into auth.users(id) values(v_owner),(v_admin),(v_member);
  insert into public.teams(id,name,created_by) values(v_team,'Activity owners fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Team owner'),(v_team,v_admin,'admin','Team manager'),(v_team,v_member,'member','Team member');
  insert into public.events(team_id,id,name) values(v_team,v_legacy,'Historical activity');

  set local role authenticated;
  perform pg_temp.activity_owner_actor(v_owner);
  select e.value into strict v_space from jsonb_array_elements(public.list_my_access_spaces()->'events') e(value)
    where e.value->>'id'=v_legacy::text;
  v_roster:=public.get_event_members(v_team,v_legacy);
  if v_space->>'role' is distinct from 'lead' or v_space->>'activityRole' is distinct from 'owner'
    or not (v_roster->'members' @> jsonb_build_array(jsonb_build_object(
      'userId',v_owner,'role','lead','activityRole','owner','teamRole','owner'))) then
    raise exception 'Legacy ownership display changed its original role or failed to include the owner label.';
  end if;

  -- A manager can choose the team owner, who joins as owner, while the creator
  -- keeps their manager role and the general member joins without edit rights.
  perform pg_temp.activity_owner_actor(v_admin);
  v_result:=public.create_team_event_with_members(v_create,v_team,'Selected activity',array[v_day],'[null]',array[v_owner,v_member]);
  v_event:=(v_result->>'eventId')::uuid;
  v_roster:=public.get_event_members(v_team,v_event);
  if v_roster->>'canManageLeads' is distinct from 'true' or not (v_roster->'members' @>
    jsonb_build_array(jsonb_build_object('userId',v_owner,'role','lead','activityRole','owner','teamRole',null),
      jsonb_build_object('userId',v_admin,'role','lead','teamRole',null),
      jsonb_build_object('userId',v_member,'role','runner','teamRole',null))) then
    raise exception 'Selected activity roles did not inherit the initial team roles: %',v_roster;
  end if;
  v_result:=public.create_team_event_with_members(v_create,v_team,'Selected activity',array[v_day],'[null]',array[v_member,v_owner,v_admin]);
  if v_result->>'duplicate' is distinct from 'true' or v_result->>'eventId' is distinct from v_event::text then
    raise exception 'The manager could not replay selected creation.';
  end if;

  perform public.create_event_invitation(gen_random_uuid(),v_team,v_event,'runner',v_token);
  v_result:=public.create_team_event_with_members(gen_random_uuid(),v_team,'Manager only',array[v_day],'[null]',array[]::uuid[]);
  v_manager_only:=(v_result->>'eventId')::uuid;
  perform pg_temp.activity_owner_actor(v_owner);
  if private.can_read_event(v_team,v_manager_only) or private.can_manage_event(v_team,v_manager_only)
    or public.get_map_asset_capabilities(v_team,v_manager_only)->>'canEditActivity' is distinct from 'false' then
    raise exception 'An unselected team owner received activity authority.';
  end if;
  v_result:=public.accept_event_invitation(v_token,'Team owner');
  if v_result->>'duplicate' is distinct from 'true' or v_result->>'role' is distinct from 'lead'
    or v_result->>'activityRole' is distinct from 'owner' then
    raise exception 'Accepting an invitation as an existing owner changed the grant or its compatible role response.';
  end if;
  v_result:=public.create_team_event_with_members(v_create,v_team,'Owner activity',array[v_day],'[null]',array[]::uuid[]);
  v_other:=(v_result->>'eventId')::uuid;
  v_result:=public.create_team_event_with_members(v_create,v_team,'Owner activity',array[v_day],'[null]',array[v_owner]);
  if v_result->>'duplicate' is distinct from 'true' or v_result->>'eventId' is distinct from v_other::text then
    raise exception 'The owner could not replay selected creation.';
  end if;
  select e.value into strict v_space from jsonb_array_elements(public.list_my_access_spaces()->'events') e(value)
    where e.value->>'id'=v_event::text;
  if v_space->>'role' is distinct from 'lead' or v_space->>'activityRole' is distinct from 'owner'
    or v_space->>'canManage' is distinct from 'true'
    or public.get_event_members(v_team,v_event)->>'canManageLeads' is distinct from 'true'
    or public.get_map_asset_capabilities(v_team,v_event)->>'canEditActivity' is distinct from 'true'
    or public.get_event_day_roster(v_team,v_event,v_day) @>
      jsonb_build_array(jsonb_build_object('userId',v_owner,'role','lead','activityRole','owner')) is not true then
    raise exception 'The selected activity owner lacks the manager capabilities or separate roster role.';
  end if;
  perform public.list_activity_map_assets(v_team,v_event);

  perform pg_temp.activity_owner_actor(v_admin);
  if private.can_read_event(v_team,v_other) or private.can_manage_event(v_team,v_other)
    or public.get_map_asset_capabilities(v_team,v_other)->>'canEditActivity' is distinct from 'false' then
    raise exception 'An unselected team manager received activity authority.';
  end if;
  perform public.update_event_member(gen_random_uuid(),v_team,v_event,v_member,'runner','active','owner','active');
  perform pg_temp.activity_owner_actor(v_member);
  if public.get_event_members(v_team,v_event)->>'canManageLeads' is distinct from 'true'
    or public.get_map_asset_capabilities(v_team,v_event) is distinct from jsonb_build_object(
      'canReadTemplates',true,'canEditTemplates',false,'canManageCatalogue',false,
      'canReadActivity',true,'canEditActivity',true,'canPublishActivity',true) then
    raise exception 'Activity owner capabilities leaked to the team or excluded activity management.';
  end if;
  begin
    perform public.save_map_venue(v_team,gen_random_uuid(),0,'Forbidden venue','','',gen_random_uuid());
    raise exception 'A team general member changed the team catalogue.';
  exception when insufficient_privilege then null; end;
  perform public.update_event_member(gen_random_uuid(),v_team,v_event,v_admin,'lead','active','runner','active');
  perform public.update_event_member(gen_random_uuid(),v_team,v_event,v_owner,'owner','active','runner','active');

  -- Team role and activity role do not override each other. Removing the sole
  -- owner through team membership cannot bypass the activity's manager guard.
  perform pg_temp.activity_owner_actor(v_owner);
  if private.can_manage_event(v_team,v_event) then
    raise exception 'Team ownership overrode the explicitly changed activity role.';
  end if;
  begin
    perform public.update_team_member(v_team,v_member,gen_random_uuid(),'remove',v_revision);
    raise exception 'Team removal removed the last activity owner.';
  exception when check_violation then null; end;

  perform pg_temp.activity_owner_actor(v_member);
  perform public.update_event_member(gen_random_uuid(),v_team,v_event,v_admin,'runner','active','lead','active');
  perform pg_temp.activity_owner_actor(v_owner);
  perform public.update_team_member(v_team,v_member,gen_random_uuid(),'remove',v_revision);
  perform pg_temp.activity_owner_actor(v_member);
  if private.can_manage_event(v_team,v_event) or private.can_read_event(v_team,v_event) then
    raise exception 'A removed team member retained the selected activity owner grant.';
  end if;

  perform pg_temp.activity_owner_actor(v_owner);
  v_result:=public.create_team_and_event_selected(v_bootstrap,'Bootstrap owners fixture','First activity','Owner',array[v_day],'[null]');
  v_roster:=public.get_event_members((v_result->>'teamId')::uuid,(v_result->>'eventId')::uuid);
  if not (v_roster->'members' @> jsonb_build_array(jsonb_build_object('userId',v_owner,'role','lead','activityRole','owner'))) then
    raise exception 'A new team founder did not join the first activity as owner.';
  end if;
  if public.create_team_and_event_selected(v_bootstrap,'Bootstrap owners fixture','First activity','Owner',array[v_day],'[null]')->>'duplicate'
    is distinct from 'true' then
    raise exception 'The team founder could not replay first activity creation.';
  end if;
  reset role;
end $$;

select 'Activity owner inheritance, roster, management, isolation, replay and last-manager protection passed.' as verification;
rollback;
