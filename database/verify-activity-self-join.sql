-- Roll back fixtures after exercising the authenticated directory and join RPCs.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.team_activity_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_team_guest uuid:=gen_random_uuid();
  v_event_guest uuid:=gen_random_uuid();
  v_admin uuid:=gen_random_uuid();
  v_day_guest uuid:=gen_random_uuid();
  v_day_revoked uuid:=gen_random_uuid();
  v_revoked_team_member uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_other_team uuid:=gen_random_uuid();
  v_event uuid;
  v_other_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_archived uuid:=gen_random_uuid();
  v_legacy uuid:=gen_random_uuid();
  v_day date:=date '2099-11-07';
  v_team_phrase text:='team-'||gen_random_uuid();
  v_event_phrase text:='event-'||gen_random_uuid();
  v_day_code text;
  v_directory jsonb;
  v_preview jsonb;
  v_member jsonb;
  v_join jsonb;
begin
  if has_function_privilege('anon','public.join_team_activity(uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','private.join_team_activity(uuid,uuid)','EXECUTE')
    or has_function_privilege('authenticated','private.can_join_team_activity(uuid,uuid,uuid)','EXECUTE') then
    raise exception 'Activity self-join privileges are too broad.';
  end if;
  insert into auth.users(id) values(v_owner),(v_team_guest),(v_event_guest),(v_admin),(v_day_guest),
    (v_day_revoked),(v_revoked_team_member);
  insert into public.teams(id,name,created_by) values(v_team,'Team directory fixture',v_owner),(v_other_team,'Unrelated team',v_owner);
  insert into public.team_members(team_id,user_id,role,status,display_name) values
    (v_team,v_owner,'owner','active','Owner'),
    (v_team,v_admin,'admin','active','Unselected admin'),
    (v_team,v_day_guest,'member','active','Day member'),
    (v_team,v_day_revoked,'member','active','Day membership revoked'),
    (v_team,v_revoked_team_member,'member','revoked','Team membership revoked');
  insert into public.events(team_id,id,name,status,membership_mode) values
    (v_team,v_legacy,'Legacy activity','draft','legacy'),
    (v_team,v_archived,'Archived activity','archived','selected'),
    (v_other_team,v_other_event,'Other team activity','draft','selected');

  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Preview venue'),(gen_random_uuid(),v_team,'Unattached venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Preview hall');

  set local role authenticated;
  perform pg_temp.team_activity_actor(v_owner);
  v_event:=(public.create_team_event_with_members(gen_random_uuid(),v_team,'New activity',array[v_day],
    '[null]'::jsonb,array[]::uuid[])->>'eventId')::uuid;
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day);
  perform public.save_access_role_settings(v_team,null,0,true,v_team_phrase,'guest',gen_random_uuid());
  perform public.save_access_role_settings(v_team,v_event,0,true,v_event_phrase,'member',gen_random_uuid());
  v_day_code:=public.set_event_day_invite(v_team,v_event,v_day,true)#>>'{invites,0,code}';

  perform pg_temp.team_activity_actor(v_team_guest);
  if public.join_by_passphrase('team',v_team_phrase,'Team phrase guest',gen_random_uuid())->>'ok' is distinct from 'true' then
    raise exception 'The team phrase failed to grant formal team membership.';
  end if;
  v_directory:=public.list_team_activity_directory(v_team)->'events';
  select item into v_preview from jsonb_array_elements(v_directory) item where item->>'id'=v_event::text;
  if jsonb_array_length(v_directory)<>3
    or (v_preview->>'canEnter') is distinct from 'false'
    or (v_preview->>'canJoin') is distinct from 'true'
    or (v_preview->>'canManage') is distinct from 'false'
    or v_preview->>'name' is distinct from 'New activity'
    or v_preview->'days' is distinct from to_jsonb(array[v_day])
    or v_preview->'locations' is distinct from '[{"venueName":"Preview venue","hallNames":["Preview hall"]}]'::jsonb
    or v_preview-array['id','name','status','startsAt','days','locations','canEnter','canJoin','canManage','membershipMode']<>'{}'::jsonb then
    raise exception 'The team catalog failed to return the scoped activity preview.';
  end if;
  if not exists(select 1 from jsonb_array_elements(v_directory) item where item->>'id'=v_archived::text and item->>'canJoin'='false')
    or not exists(select 1 from jsonb_array_elements(v_directory) item where item->>'id'=v_legacy::text
      and item->>'canEnter'='true' and item->>'canJoin'='false') then
    raise exception 'Archived or legacy activity visibility changed.';
  end if;
  if exists(select 1 from public.events e where e.id=v_event) then
    raise exception 'Preparing an activity preview granted workspace access.';
  end if;
  begin
    perform public.get_event_members(v_team,v_event);
    raise exception 'Activity member details were visible before confirmation.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_team_activity_directory(v_other_team);
    raise exception 'An unrelated team directory was visible.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.join_team_activity(v_other_team,v_other_event);
    raise exception 'An unrelated team activity was joinable.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.join_team_activity(v_team,v_other_event);
    raise exception 'An activity was joinable with a mismatched team ID.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.join_team_activity(v_team,v_archived);
    raise exception 'An archived activity was joinable.';
  exception when insufficient_privilege then null; end;

  v_join:=public.join_team_activity(v_team,v_event);
  if v_join is distinct from jsonb_build_object('teamId',v_team,'eventId',v_event)
    or public.join_team_activity(v_team,v_event) is distinct from v_join
    or not private.can_read_event(v_team,v_event) or private.can_manage_event(v_team,v_event) then
    raise exception 'Confirming activity membership was not correctly scoped or repeatable.';
  end if;
  select item into v_member from jsonb_array_elements(public.get_event_members(v_team,v_event)->'members') item
    where item->>'userId'=v_team_guest::text;
  if v_member->>'role' is distinct from 'viewer' then
    raise exception 'A guest team role did not opt in as an activity viewer.';
  end if;
  select item into v_preview from jsonb_array_elements(public.list_team_activity_directory(v_team)->'events') item
    where item->>'id'=v_event::text;
  if v_preview->>'canEnter' is distinct from 'true' or v_preview->>'canJoin' is distinct from 'false' then
    raise exception 'The catalog did not reflect confirmed activity membership.';
  end if;

  perform pg_temp.team_activity_actor(v_admin);
  perform public.join_team_activity(v_team,v_event);
  select item into v_member from jsonb_array_elements(public.get_event_members(v_team,v_event)->'members') item
    where item->>'userId'=v_admin::text;
  if v_member->>'role' is distinct from 'runner' or private.can_manage_event(v_team,v_event) then
    raise exception 'Team admin self-join escalated into an activity manager.';
  end if;

  perform pg_temp.team_activity_actor(v_event_guest);
  v_join:=public.join_by_passphrase('event',v_event_phrase,'Event phrase guest',gen_random_uuid());
  if v_join->>'ok' is distinct from 'true' or not private.can_read_event(v_team,v_event) then
    raise exception 'The separate event phrase failed to join this event.';
  end if;
  begin
    perform public.list_team_activity_directory(v_team);
    raise exception 'An activity-only member gained access to the team directory.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.join_team_activity(v_team,v_event);
    raise exception 'An activity-only member gained access to team self-join.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.team_activity_actor(v_day_guest);
  perform public.join_event_day(v_day_code,'Day member');
  select item into v_preview from jsonb_array_elements(public.list_team_activity_directory(v_team)->'events') item
    where item->>'id'=v_event::text;
  if v_preview->>'canEnter' is distinct from 'true' or v_preview->>'canJoin' is distinct from 'true'
    or private.can_read_event(v_team,v_event) then
    raise exception 'Day-only workspace access was treated as full activity membership.';
  end if;
  perform public.join_team_activity(v_team,v_event);
  if not private.can_read_event(v_team,v_event) then
    raise exception 'An eligible team member with day access did not opt into full membership.';
  end if;

  perform pg_temp.team_activity_actor(v_day_revoked);
  perform public.join_event_day(v_day_code,'Day member');
  perform pg_temp.team_activity_actor(v_owner);
  perform public.set_event_day_member_active(v_team,v_event,v_day_revoked,v_day,false);
  perform public.update_event_member(gen_random_uuid(),v_team,v_event,v_team_guest,'viewer','active','viewer','revoked');

  perform pg_temp.team_activity_actor(v_day_revoked);
  begin
    perform public.join_team_activity(v_team,v_event);
    raise exception 'Self-join bypassed a revoked day membership.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.team_activity_actor(v_team_guest);
  begin
    perform public.join_team_activity(v_team,v_event);
    raise exception 'Self-join restored a revoked activity membership.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.team_activity_actor(v_revoked_team_member);
  begin
    perform public.join_team_activity(v_team,v_event);
    raise exception 'A revoked team member could join the activity.';
  exception when insufficient_privilege then null; end;
  reset role;
end $$;

select 'StallRun verification: team activity preview, explicit self-join, and membership isolation passed' as verification;
rollback;
