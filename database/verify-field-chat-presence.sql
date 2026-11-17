-- Verify that online status uses the same membership scope as chat.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_guest uuid:=gen_random_uuid(); v_other_day uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_room1 uuid; v_room2 uuid; v_main uuid; v_actor uuid; v_rows jsonb;
  v_day1 date:='2099-11-19'; v_day2 date:='2099-11-20';
begin
  if not exists(select 1 from pg_class where oid='private.field_chat_presence'::regclass and relrowsecurity)
    or has_table_privilege('anon','private.field_chat_presence','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','private.field_chat_presence','SELECT,INSERT,UPDATE,DELETE')
    or has_function_privilege('anon','public.pulse_field_chat_presence(uuid,uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.list_field_chat_presence(uuid,uuid,uuid,uuid)','EXECUTE') then
    raise exception 'The presence table or RPC is exposed outside its authenticated boundary.';
  end if;

  insert into auth.users(id) values(v_owner),(v_guest),(v_other_day);
  insert into public.teams(id,name,created_by) values(v_team,'Chat presence verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_guest,'member','First day','event_guest'),
    (v_team,v_other_day,'member','Second day','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(v_event,v_team,'Chat presence verification','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_owner,'owner');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_guest,v_day1),(v_team,v_event,v_other_day,v_day2);
  select id into strict v_room1 from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(v_team,v_event,'day',v_day1);
  select id into strict v_room2 from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(v_team,v_event,'day',v_day2);
  select id into strict v_main from private.field_chat_rooms where (team_id,event_id,kind)=(v_team,v_event,'main');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_rows:=public.list_field_chat_presence(v_team,v_event,v_room1,v_owner);
  if jsonb_array_length(v_rows) is distinct from 2
    or not (v_rows @> jsonb_build_array(jsonb_build_object('userId',v_owner,'displayName','Owner','online',false),
      jsonb_build_object('userId',v_guest,'displayName','First day','online',false)))
    or exists(select 1 from jsonb_array_elements(v_rows) as m where m - array['displayName','userId','online'] <> '{}'::jsonb) then
    raise exception 'The presence roster differs from room membership or exposes additional data.';
  end if;
  perform public.pulse_field_chat_presence(v_team,v_event,v_room1,v_owner);
  if not (public.list_field_chat_presence(v_team,v_event,v_room1,v_owner)
    @> jsonb_build_array(jsonb_build_object('userId',v_owner,'online',true)))
    or not (public.list_field_chat_presence(v_team,v_event,v_room2,v_owner)
    @> jsonb_build_array(jsonb_build_object('userId',v_owner,'online',false))) then
    raise exception 'The heartbeat was not immediately online or leaked to a different day room.';
  end if;

  perform set_config('request.jwt.claim.sub',v_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_guest,'role','authenticated','is_anonymous',false)::text,true);
  foreach v_actor in array array[v_owner,null::uuid] loop
    begin
      perform public.pulse_field_chat_presence(v_team,v_event,v_room1,v_actor);
      raise exception 'A heartbeat was accepted for a different or unspecified account.';
    exception when insufficient_privilege then null; end;
    begin
      perform public.list_field_chat_presence(v_team,v_event,v_room1,v_actor);
      raise exception 'A roster was returned for a different or unspecified account.';
    exception when insufficient_privilege then null; end;
  end loop;
  foreach v_actor in array array[v_main,v_room2] loop
    begin
      perform public.pulse_field_chat_presence(v_team,v_event,v_actor,v_guest);
      raise exception 'An ungranted chat room accepted a heartbeat.';
    exception when insufficient_privilege then null; end;
    begin
      perform public.list_field_chat_presence(v_team,v_event,v_actor,v_guest);
      raise exception 'An ungranted chat room exposed its presence roster.';
    exception when insufficient_privilege then null; end;
  end loop;
  perform public.pulse_field_chat_presence(v_team,v_event,v_room1,v_guest);
  v_rows:=public.list_field_chat_presence(v_team,v_event,v_room1,v_guest);
  if not (v_rows @> jsonb_build_array(jsonb_build_object('userId',v_owner,'online',true),
      jsonb_build_object('userId',v_guest,'online',true))) then
    raise exception 'A same-room member did not see both recent heartbeats.';
  end if;

  reset role;
  update private.field_chat_presence set seen_at=clock_timestamp()-interval '56 seconds'
    where (team_id,event_id,room_id,user_id)=(v_team,v_event,v_room1,v_guest);
  set local role authenticated;
  if not (public.list_field_chat_presence(v_team,v_event,v_room1,v_guest)
    @> jsonb_build_array(jsonb_build_object('userId',v_guest,'online',false))) then
    raise exception 'The expired heartbeat did not return to offline.';
  end if;
  perform public.pulse_field_chat_presence(v_team,v_event,v_room1,v_guest);
  if not (public.list_field_chat_presence(v_team,v_event,v_room1,v_guest)
    @> jsonb_build_array(jsonb_build_object('userId',v_guest,'online',true))) then
    raise exception 'A new heartbeat did not refresh the expired one.';
  end if;

  reset role;
  update private.event_day_members set active=false where (team_id,event_id,user_id,day)=(v_team,v_event,v_guest,v_day1);
  set local role authenticated;
  begin
    perform public.pulse_field_chat_presence(v_team,v_event,v_room1,v_guest);
    raise exception 'A revoked room member could refresh presence.';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_rows:=public.list_field_chat_presence(v_team,v_event,v_room1,v_owner);
  if jsonb_array_length(v_rows) is distinct from 1
    or not (v_rows @> jsonb_build_array(jsonb_build_object('userId',v_owner,'online',true))) then
    raise exception 'A recent heartbeat exposed a revoked member to the room.';
  end if;
  reset role;
end $$;

select 'Chat presence follows room membership and isolates activity days, account IDs and expired heartbeats.' as verification;
rollback;
