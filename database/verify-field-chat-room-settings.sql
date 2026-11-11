-- Check room labels, identity and permission boundaries without keeping test data.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_manager uuid:=gen_random_uuid(); v_member uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_other_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_day1 date:='2026-12-20'; v_day2 date:='2026-12-22'; v_day3 date:='2026-12-25';
  v_daily uuid; v_main uuid; v_venue_room uuid; v_other_venue_room uuid;
  v_message uuid:=gen_random_uuid(); v_rows jsonb; v_result jsonb;
begin
  if has_function_privilege('anon','public.set_field_chat_room_name(uuid,uuid,uuid,text,text,uuid)','EXECUTE')
    or has_table_privilege('authenticated','private.field_chat_rooms','UPDATE') then
    raise exception 'Browser roles received broad room edit privileges.';
  end if;

  insert into auth.users(id) values(v_owner),(v_manager),(v_member);
  insert into public.teams(id,name,created_by) values(v_team,'Room settings verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_manager,'admin','Manager','member'),
    (v_team,v_member,'member','Day member','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Room settings'),(v_other_event,v_team,'Other event');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2),(v_team,v_event,v_day3);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_member,v_day1);
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'East');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East 1');
  insert into private.event_map_halls(team_id,event_id,hall_id,event_day) values
    (v_team,v_event,v_hall,v_day1),(v_team,v_event,v_hall,v_day2);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_rows:=public.list_field_chat_rooms(v_team,v_event,v_day1);
  v_daily:=(v_rows#>>'{rooms,0,id}')::uuid;
  v_main:=(v_rows#>>'{rooms,1,id}')::uuid;
  if v_rows#>>'{rooms,0,label}' is distinct from '当天聊天室' or v_rows#>>'{rooms,0,defaultLabel}' is distinct from '当天聊天室'
    or v_rows#>'{rooms,0,customName}' is distinct from 'null'::jsonb or v_rows#>>'{venueOptions,0,id}' is distinct from v_venue::text then
    raise exception 'The default day label or configured unpublished venue is missing.';
  end if;
  v_venue_room:=public.create_field_chat_venue_room(v_team,v_event,v_day1,v_venue,v_owner);
  v_other_venue_room:=public.create_field_chat_venue_room(v_team,v_event,v_day2,v_venue,v_owner);
  begin
    perform public.create_field_chat_venue_room(v_team,v_event,v_day3,v_venue,v_owner);
    raise exception 'The venue room was created for a date with no venue configuration.';
  exception when invalid_parameter_value then null; end;
  perform public.send_field_chat_room_message(v_team,v_event,v_venue_room,v_message,v_owner,'message','Same room history',null,'{}','{}',false,null);
  perform public.set_field_chat_main_grant(v_team,v_event,v_member,true,v_owner);

  v_result:=public.set_field_chat_room_name(v_team,v_event,v_daily,'  第一天联络  ',null,v_owner);
  if v_result->>'id' is distinct from v_daily::text or v_result->>'label' is distinct from '第一天联络'
    or v_result->>'customName' is distinct from '第一天联络' or v_result->>'defaultLabel' is distinct from '当天聊天室' then
    raise exception 'Renaming the day room did not return its stable identity and names.';
  end if;
  if public.set_field_chat_room_name(v_team,v_event,v_daily,'第一天联络',null,v_owner) is distinct from v_result then
    raise exception 'Retrying an already committed rename did not return the same room.';
  end if;
  begin
    perform public.set_field_chat_room_name(v_team,v_event,v_daily,'冲突改名',null,v_owner);
    raise exception 'A stale expected name was accepted for a different update.';
  exception when serialization_failure then null; end;
  begin
    perform public.set_field_chat_room_name(v_team,v_event,v_main,'主房间改名',null,v_owner);
    raise exception 'The main room name was editable.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_field_chat_room_name(v_team,v_other_event,v_daily,'跨活动改名',null,v_owner);
    raise exception 'A room could be renamed through another activity.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_field_chat_room_name(v_team,v_event,v_daily,'账号不符','第一天联络',v_manager);
    raise exception 'A mismatched expected actor was accepted.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_field_chat_room_name(v_team,v_event,v_daily,repeat('名',81),'第一天联络',v_owner);
    raise exception 'An oversized room name was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.set_field_chat_room_name(v_team,v_event,v_daily,E'第一天\n联络','第一天联络',v_owner);
    raise exception 'A multiline room name was accepted.';
  exception when invalid_parameter_value then null; end;

  perform set_config('request.jwt.claim.sub',v_manager::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_manager,'role','authenticated','is_anonymous',false)::text,true);
  v_result:=public.set_field_chat_room_name(v_team,v_event,v_venue_room,'东馆跑摊',null,v_manager);
  if v_result->>'id' is distinct from v_venue_room::text or v_result->>'defaultLabel' is distinct from 'East'
    or v_result->>'label' is distinct from '东馆跑摊' or v_result->>'venueId' is distinct from v_venue::text then
    raise exception 'A manager could not rename the configured venue room.';
  end if;
  v_rows:=public.list_field_chat_rooms(v_team,v_event,v_day2);
  if v_rows#>>'{rooms,0,label}' is distinct from '当天聊天室'
    or v_rows#>>'{rooms,1,id}' is distinct from v_other_venue_room::text or v_rows#>>'{rooms,1,label}' is distinct from 'East' then
    raise exception 'Renaming rooms affected another date.';
  end if;

  perform set_config('request.jwt.claim.sub',v_member::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_member,'role','authenticated','is_anonymous',false)::text,true);
  v_rows:=public.list_field_chat_rooms(v_team,v_event,v_day1);
  if v_rows#>>'{rooms,0,label}' is distinct from '第一天联络' or v_rows#>>'{rooms,1,label}' is distinct from '东馆跑摊'
    or v_rows#>>'{rooms,2,id}' is distinct from v_main::text
    or public.list_field_chat_room_messages(v_team,v_event,v_venue_room)#>>'{0,id}' is distinct from v_message::text then
    raise exception 'The room rename changed visible history, main grants, or member reads.';
  end if;
  begin
    perform public.set_field_chat_room_name(v_team,v_event,v_venue_room,'一般成员修改','东馆跑摊',v_member);
    raise exception 'A regular day member was allowed to rename their room.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_field_chat_rooms(v_team,v_event,v_day2);
    raise exception 'A day member could see another date after a room rename.';
  exception when insufficient_privilege then null; end;

  reset role;
  update public.venues set name='New East' where (team_id,id)=(v_team,v_venue);
  perform set_config('request.jwt.claim.sub',v_manager::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_manager,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_rows:=public.list_field_chat_rooms(v_team,v_event,v_day1);
  if v_rows#>>'{rooms,1,defaultLabel}' is distinct from 'New East' or v_rows#>>'{rooms,1,label}' is distinct from '东馆跑摊' then
    raise exception 'Changing venue metadata overwrote the custom label or froze the default label.';
  end if;
  v_result:=public.set_field_chat_room_name(v_team,v_event,v_venue_room,U&'\3000\0020\0009','东馆跑摊',v_manager);
  if v_result->'customName' is distinct from 'null'::jsonb or v_result->>'label' is distinct from 'New East'
    or public.set_field_chat_room_name(v_team,v_event,v_venue_room,null,'东馆跑摊',v_manager) is distinct from v_result then
    raise exception 'A whitespace reset did not restore the current default or allow safe retry.';
  end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_manager,'role','authenticated','is_anonymous',true)::text,true);
  begin
    perform public.set_field_chat_room_name(v_team,v_event,v_daily,null,'第一天联络',v_manager);
    raise exception 'An anonymous identity could rename an activity room.';
  exception when insufficient_privilege then null; end;
  reset role;
end
$$;

rollback;
select 'Chat room settings: daily and venue labels, safe retry, stale updates, date scope and permissions passed.' as verification;
