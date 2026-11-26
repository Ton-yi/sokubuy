-- Verify team member administration and replay without keeping fixture data.
begin;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_admin uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_scoped uuid:=gen_random_uuid();
  v_external uuid:=gen_random_uuid();
  v_anonymous uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_admin_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_transfer uuid:=gen_random_uuid();
  v_demote uuid:=gen_random_uuid();
  v_roster jsonb;
  v_result jsonb;
begin
  if has_function_privilege('anon','public.get_team_members(uuid)','EXECUTE')
    or coalesce(
      has_function_privilege('anon',to_regprocedure('public.update_team_member(uuid,uuid,uuid,text,bigint,text,text,boolean)'),'EXECUTE'),
      has_function_privilege('anon',to_regprocedure('public.update_team_member(uuid,uuid,uuid,text,bigint,text,text)'),'EXECUTE'),
      true
    )
    or has_table_privilege('authenticated','private.team_member_command_receipts','SELECT') then
    raise exception 'Team member grants are too broad.';
  end if;
  insert into auth.users(id,is_anonymous)
  values(v_owner,false),(v_admin,false),(v_runner,false),(v_scoped,false),(v_external,false),(v_anonymous,true);
  insert into public.teams(id,name,created_by)
  values(v_team,'Team administration',v_owner),(v_admin_team,'Team with one manager',v_admin);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Current owner','member'),
    (v_team,v_admin,'admin','Manager','member'),
    (v_team,v_runner,'guest','Legacy guest','member'),
    (v_team,v_scoped,'member','Activity participant','event_guest'),
    (v_admin_team,v_admin,'admin','Sole manager','member'),
    (v_admin_team,v_runner,'member','Ordinary member','member');
  insert into public.events(team_id,id,name) values(v_team,v_event,'Activity with direct access');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_scoped,'lead');

  perform set_config('request.jwt.claim.sub',v_scoped::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_scoped,'is_anonymous',false)::text,true);
  set local role authenticated;
  begin
    perform public.get_team_members(v_team);
    raise exception 'An activity manager read the formal team roster.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.update_team_member(v_team,v_runner,gen_random_uuid(),'set_role',0,'admin');
    raise exception 'An activity manager promoted a formal member.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'is_anonymous',false)::text,true);
  v_roster:=public.get_team_members(v_team);
  if v_roster->>'revision'<>'0' or (v_roster->>'canManage')::boolean
    or jsonb_array_length(v_roster->'members')<>3 or not (v_roster->'members' @>
      jsonb_build_array(jsonb_build_object('userId',v_runner,'role','guest','formerOwner',false))) then
    raise exception 'An ordinary formal member received an incorrect roster: %',v_roster;
  end if;
  begin
    perform public.update_team_member(v_team,v_runner,gen_random_uuid(),'set_role',0,'admin');
    raise exception 'An ordinary member elevated their own role.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_admin::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_admin,'is_anonymous',false)::text,true);
  begin
    perform public.update_team_member(v_team,v_external,gen_random_uuid(),'transfer_ownership',0);
    raise exception 'A manager transferred ownership.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.update_team_member(v_team,v_owner,gen_random_uuid(),'set_role',0,'member');
    raise exception 'A manager demoted the current owner.';
  exception when insufficient_privilege then null; end;
  v_result:=public.update_team_member(v_team,v_runner,gen_random_uuid(),'set_role',0,'admin');
  if v_result is distinct from jsonb_build_object('teamId',v_team,'revision','1','duplicate',false) then
    raise exception 'A manager could not promote an ordinary member.';
  end if;
  begin
    perform public.update_team_member(v_team,v_runner,gen_random_uuid(),'remove',1);
    raise exception 'A manager removed another active manager directly.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.update_team_member(v_team,v_runner,gen_random_uuid(),'set_role',0,'member');
    raise exception 'A stale team revision overwrote a concurrent role change.';
  exception when serialization_failure then null; end;
  perform public.update_team_member(v_team,v_runner,gen_random_uuid(),'set_role',1,'member');
  perform public.update_team_member(v_team,v_runner,gen_random_uuid(),'remove',2);
  if jsonb_array_length(public.get_team_members(v_team)->'members')<>2 then
    raise exception 'Revoked team member remained on the active roster.';
  end if;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'is_anonymous',false)::text,true);
  begin
    perform public.get_team_members(v_team);
    raise exception 'A removed member read the team roster.';
  exception when insufficient_privilege then null; end;
  if exists(select 1 from public.events where id=v_event) then
    raise exception 'A removed formal member retained access to the team activity.';
  end if;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'is_anonymous',false)::text,true);
  begin
    perform public.update_team_member(v_team,v_anonymous,gen_random_uuid(),'transfer_ownership',3);
    raise exception 'An anonymous account became team owner.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.update_team_member(v_team,gen_random_uuid(),gen_random_uuid(),'transfer_ownership',3);
    raise exception 'An unregistered account became team owner.';
  exception when invalid_parameter_value then null; end;
  v_result:=public.update_team_member(v_team,v_external,v_transfer,'transfer_ownership',3,p_display_name=>'External owner');
  if v_result is distinct from jsonb_build_object('teamId',v_team,'revision','4','duplicate',false) then
    raise exception 'Ownership transfer to a registered nonmember failed.';
  end if;
  v_result:=public.update_team_member(v_team,v_external,v_transfer,'transfer_ownership',3,p_display_name=>'External owner');
  if v_result is distinct from jsonb_build_object('teamId',v_team,'revision','4','duplicate',true) then
    raise exception 'Transfer replay did not match its committed receipt.';
  end if;
  begin
    perform public.update_team_member(v_team,v_external,v_transfer,'transfer_ownership',3,p_display_name=>'Different input');
    raise exception 'Transfer accepted different input on replay.';
  exception when invalid_parameter_value then null; end;
  v_roster:=public.get_team_members(v_team);
  if (v_roster->>'canManage')::boolean is distinct from true or (v_roster->>'canTransferOwnership')::boolean
    or not (v_roster->'members' @> jsonb_build_array(
      jsonb_build_object('userId',v_owner,'role','admin','formerOwner',true),
      jsonb_build_object('userId',v_external,'role','owner','formerOwner',false,'displayName','External owner'))) then
    raise exception 'The transfer did not record both resulting roles: %',v_roster;
  end if;

  perform set_config('request.jwt.claim.sub',v_external::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_external,'is_anonymous',false)::text,true);
  perform public.update_team_member(v_team,v_scoped,gen_random_uuid(),'transfer_ownership',4);
  perform set_config('request.jwt.claim.sub',v_scoped::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_scoped,'is_anonymous',false)::text,true);
  if (public.get_team_members(v_team)->>'canTransferOwnership')::boolean is distinct from true then
    raise exception 'A direct activity member did not become a full team owner.';
  end if;
  reset role;
  if (select created_by from public.teams where id=v_team)<>v_owner
    or not exists(select 1 from public.event_members where team_id=v_team and user_id=v_scoped and absorbed_at is not null) then
    raise exception 'Transfer altered team creation history or retained direct access on promotion.';
  end if;

  perform set_config('request.jwt.claim.sub',v_admin::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_admin,'is_anonymous',false)::text,true);
  set local role authenticated;
  begin
    perform public.update_team_member(v_admin_team,v_admin,v_demote,'set_role',0,'member');
    raise exception 'The last team manager was demoted.';
  exception when check_violation then null; end;
  v_roster:=public.get_team_members(v_admin_team);
  if v_roster->>'revision'<>'0' or (v_roster->>'canManage')::boolean is distinct from true then
    raise exception 'An invalid last-manager change left partial writes.';
  end if;
  perform public.update_team_member(v_admin_team,v_runner,gen_random_uuid(),'set_role',0,'admin');
  perform public.update_team_member(v_admin_team,v_admin,v_demote,'set_role',1,'member');
  v_result:=public.update_team_member(v_admin_team,v_admin,v_demote,'set_role',1,'member');
  if (v_result->>'duplicate')::boolean is distinct from true or
    (public.get_team_members(v_admin_team)->>'canManage')::boolean is distinct from false then
    raise exception 'A manager who demoted themself could not verify the completed command.';
  end if;
  reset role;
end;
$$;

set constraints all immediate;
rollback;
select 'Team management: scoped roster, role changes, removal, ownership transfer, replay and last-manager protection passed.' as verification;
