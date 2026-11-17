-- Verify the app's protected creation RPCs, with all fixtures rolled back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.activity_passphrase_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_member uuid:=gen_random_uuid();
  v_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_first_venue uuid:=gen_random_uuid();
  v_first_hall uuid:=gen_random_uuid();
  v_failed_venue uuid:=gen_random_uuid();
  v_failed_hall uuid:=gen_random_uuid();
  v_create uuid:=gen_random_uuid();
  v_bootstrap uuid:=gen_random_uuid();
  v_plain uuid:=gen_random_uuid();
  v_failed uuid:=gen_random_uuid();
  v_unauthorized uuid:=gen_random_uuid();
  v_missing uuid:=gen_random_uuid();
  v_day date:='2099-06-15';
  v_days date[]:=array[v_day];
  v_hours constant jsonb:='[{"openTime":"10:00","closeTime":"16:00"}]';
  v_phrase text:='Activity-'||v_create;
  v_rotated text:='Rotated-'||v_create;
  v_first_phrase text:='First-'||v_bootstrap;
  v_event uuid;
  v_first_team uuid;
  v_first_event uuid;
  v_plain_event uuid;
  v_plan jsonb:=jsonb_build_array(jsonb_build_object('day',v_day,'hallIds',array[v_hall]));
  v_first_plan jsonb:=jsonb_build_array(jsonb_build_object('day',v_day,'hallIds',array[v_first_hall]));
  v_first_venues jsonb:=jsonb_build_array(jsonb_build_object('id',v_first_venue,'name','First venue'));
  v_first_halls jsonb:=jsonb_build_array(jsonb_build_object('id',v_first_hall,'venueId',v_first_venue,'name','First hall'));
  v_result jsonb;
  v_settings jsonb;
begin
  if has_function_privilege('anon','public.create_team_event_with_halls_and_passphrase(uuid,uuid,text,date[],jsonb,uuid[],jsonb,jsonb,jsonb,text)','execute')
    or has_function_privilege('anon','public.create_team_and_event_with_halls_and_passphrase(uuid,text,text,text,date[],jsonb,jsonb,jsonb,jsonb,text)','execute')
    or has_table_privilege('authenticated','private.activity_creation_passphrases','select') then
    raise exception 'Protected activity creation exposed private state or anonymous access.';
  end if;

  insert into auth.users(id) values(v_owner),(v_member),(v_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Activity passphrase fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Owner'),(v_team,v_member,'member','Member');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Hall');

  set local role authenticated;
  perform pg_temp.activity_passphrase_actor(v_owner);
  if public.create_team_event_with_halls_and_passphrase(v_missing,v_team,'Missing receipt',v_days,v_hours,
      array[]::uuid[],v_plan,'[]','[]',null) is not null then
    raise exception 'Checking a missing protected creation receipt wrote or reported an activity.';
  end if;

  v_result:=public.create_team_event_with_halls_and_passphrase(v_create,v_team,'Protected activity',v_days,v_hours,
    array[v_member],v_plan,'[]','[]','  '||v_phrase||'  ');
  v_event:=(v_result->>'eventId')::uuid;
  v_settings:=public.get_access_settings(v_team,v_event);
  if v_result->>'duplicate' is distinct from 'false' or v_result?'passphrase'
    or v_settings->>'enabled' is distinct from 'true'
    or v_settings->>'revision' is distinct from '1'
    or v_settings->>'joinRole' is distinct from 'member'
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_team,v_event)
      where (event_day,venue_id,hall_id)=(v_day,v_venue,v_hall))
    or public.get_event_days(v_team,v_event)#>>'{schedules,0,openTime}' is distinct from '10:00'
    or public.get_event_members(v_team,v_event)->'members' @>
      jsonb_build_array(jsonb_build_object('userId',v_member,'role','runner')) is not true then
    raise exception 'Protected activity creation failed to preserve its phrase, member, hall or schedule.';
  end if;

  v_result:=public.create_team_event_with_halls_and_passphrase(v_create,v_team,'Protected activity',v_days,v_hours,
    array[v_member],v_plan,'[]','[]',null);
  if v_result is distinct from jsonb_build_object('teamId',v_team,'eventId',v_event,'duplicate',true) then
    raise exception 'The original protected creation could not be recovered without the phrase.';
  end if;
  begin
    perform public.create_team_event_with_halls_and_passphrase(v_create,v_team,'Changed activity name',v_days,v_hours,
      array[v_member],v_plan,'[]','[]',null);
    raise exception 'A changed creation payload recovered the original receipt.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_team_event_with_halls_and_passphrase(v_create,v_team,'Protected activity',v_days,v_hours,
      array[v_member],v_plan,'[]','[]',v_rotated);
    raise exception 'A changed passphrase replayed the original creation.';
  exception when invalid_parameter_value then null; end;

  -- A separate activity cannot reuse an active phrase. Its inline hall,
  -- venue and other creation state must all disappear with the failed command.
  begin
    perform public.create_team_event_with_halls_and_passphrase(v_failed,v_team,'Duplicate phrase activity',v_days,v_hours,
      array[]::uuid[],jsonb_build_array(jsonb_build_object('day',v_day,'hallIds',array[v_failed_hall])),
      jsonb_build_array(jsonb_build_object('id',v_failed_venue,'name','Rolled back venue')),
      jsonb_build_array(jsonb_build_object('id',v_failed_hall,'venueId',v_failed_venue,'name','Rolled back hall')),v_phrase);
    raise exception 'Two activities accepted the same joining phrase.';
  exception when unique_violation then
    if sqlerrm<>'The passphrase is already in use for this joining type. Choose another.' then
      raise;
    end if;
  end;

  v_result:=public.create_team_and_event_with_halls_and_passphrase(v_bootstrap,'First protected team','Protected first activity',
    'Founder',v_days,v_hours,v_first_plan,v_first_venues,v_first_halls,v_first_phrase);
  v_first_team:=(v_result->>'teamId')::uuid;
  v_first_event:=(v_result->>'eventId')::uuid;
  v_settings:=public.get_access_settings(v_first_team,v_first_event);
  if v_result->>'duplicate' is distinct from 'false' or v_result?'passphrase'
    or v_settings->>'enabled' is distinct from 'true' or v_settings->>'joinRole' is distinct from 'member'
    or not exists(select 1 from public.list_event_map_configuration_for_days(v_first_team,v_first_event)
      where (event_day,venue_id,hall_id)=(v_day,v_first_venue,v_first_hall)) then
    raise exception 'The initial activity failed to create its team, own phrase and hall together.';
  end if;
  v_result:=public.create_team_and_event_with_halls_and_passphrase(v_bootstrap,'First protected team','Protected first activity',
    'Founder',v_days,v_hours,v_first_plan,v_first_venues,v_first_halls,null);
  if v_result is distinct from jsonb_build_object('teamId',v_first_team,'eventId',v_first_event,'duplicate',true) then
    raise exception 'The initial activity could not be recovered without the phrase.';
  end if;
  v_result:=public.create_team_and_event_with_halls_and_passphrase(v_bootstrap,'First protected team','Protected first activity',
    'Founder',v_days,v_hours,v_first_plan,v_first_venues,v_first_halls,v_first_phrase);
  if v_result->>'duplicate' is distinct from 'true' or v_result->>'eventId' is distinct from v_first_event::text then
    raise exception 'Retrying the initial activity created a different activity.';
  end if;

  v_result:=public.create_team_event_with_halls(v_plain,v_team,'Unprotected creation',v_days,v_hours,array[]::uuid[],v_plan);
  v_plain_event:=(v_result->>'eventId')::uuid;
  begin
    perform public.create_team_event_with_halls_and_passphrase(v_plain,v_team,'Unprotected creation',v_days,v_hours,
      array[]::uuid[],v_plan,'[]','[]',v_rotated);
    raise exception 'An unprotected receipt was reused to set a phrase.';
  exception when invalid_parameter_value then null; end;
  if public.get_access_settings(v_team,v_plain_event)->>'enabled' is distinct from 'false' then
    raise exception 'The old creation route unexpectedly configured a phrase.';
  end if;

  perform public.save_access_role_settings(v_team,v_event,1,true,v_rotated,'guest',gen_random_uuid());
  v_result:=public.create_team_event_with_halls_and_passphrase(v_create,v_team,'Protected activity',v_days,v_hours,
    array[v_member],v_plan,'[]','[]',v_phrase);
  v_settings:=public.get_access_settings(v_team,v_event);
  if v_result is distinct from jsonb_build_object('teamId',v_team,'eventId',v_event,'duplicate',true)
    or v_settings->>'revision' is distinct from '2' or v_settings->>'joinRole' is distinct from 'guest' then
    raise exception 'A creation retry overwrote the later activity settings.';
  end if;

  perform pg_temp.activity_passphrase_actor(v_member);
  if public.create_team_event_with_halls_and_passphrase(v_create,v_team,'Protected activity',v_days,v_hours,
      array[v_member],v_plan,'[]','[]',null) is not null then
    raise exception 'Another account retrieved the owner''s creation receipt.';
  end if;
  begin
    perform public.create_team_event_with_halls_and_passphrase(v_unauthorized,v_team,'Forbidden creation',v_days,v_hours,
      array[]::uuid[],v_plan,'[]','[]',v_rotated);
    raise exception 'A team member created an activity without management rights.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.activity_passphrase_actor(v_guest);
  v_result:=public.join_by_passphrase('event',v_phrase,'External guest',gen_random_uuid());
  if v_result->>'ok' is distinct from 'false' then
    raise exception 'The creation retry restored an old activity phrase.';
  end if;
  v_result:=public.join_by_passphrase('event',v_rotated,'External guest',gen_random_uuid());
  if v_result->>'ok' is distinct from 'true' or v_result->>'eventId' is distinct from v_event::text
    or private.is_team_member(v_team) then
    raise exception 'Activity phrase joining failed or extended to the team.';
  end if;
  v_result:=public.join_by_passphrase('event',v_first_phrase,'External guest',gen_random_uuid());
  if v_result->>'ok' is distinct from 'true' or v_result->>'eventId' is distinct from v_first_event::text
    or v_result->>'teamId' is distinct from v_first_team::text or private.is_team_member(v_first_team) then
    raise exception 'The first activity phrase could not be used to join only that activity.';
  end if;
  reset role;

  if exists(select 1 from private.event_creation_receipts where operation_id in (v_failed,v_missing,v_unauthorized))
    or exists(select 1 from public.events where team_id=v_team and name in ('Duplicate phrase activity','Missing receipt','Forbidden creation'))
    or exists(select 1 from public.venues where id=v_failed_venue)
    or exists(select 1 from public.halls where id=v_failed_hall)
    or (select count(*) from private.activity_creation_passphrases where user_id=v_owner)<>2
    or exists(select 1 from private.activity_creation_passphrases p where p.user_id=v_owner
      and (position(v_phrase in p::text)>0 or position(v_first_phrase in p::text)>0)) then
    raise exception 'Creation wrote partial state, an invalid receipt or a plaintext phrase.';
  end if;
  set constraints all immediate;
end $$;

select 'Protected activity creation, first activity setup, receipt recovery, phrase rotation, joining, permissions and atomic rollback passed.' as verification;
rollback;
