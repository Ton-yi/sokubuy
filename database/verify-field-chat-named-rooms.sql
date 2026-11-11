-- Atomic named venue room creation and permission checks; all fixture data is rolled back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_member uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_other_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_day1 date:='2026-12-20'; v_day2 date:='2026-12-22'; v_day3 date:='2026-12-25';
  v_room uuid; v_other_room uuid; v_message uuid:=gen_random_uuid(); v_rows jsonb; v_result jsonb;
begin
  if has_function_privilege('anon','public.create_named_field_chat_venue_room(uuid,uuid,date,uuid,text,uuid)','EXECUTE')
    or has_table_privilege('authenticated','private.field_chat_rooms','INSERT') then
    raise exception 'Browser roles received broad room creation privileges.';
  end if;
  insert into auth.users(id) values(v_owner),(v_member);
  insert into public.teams(id,name,created_by) values(v_team,'Named room verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_member,'member','Day member','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Named room verification');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2),(v_team,v_event,v_day3);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_member,v_day1);
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'East'),(v_other_venue,v_team,'West');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East 1');
  insert into private.event_map_halls(team_id,event_id,hall_id,event_day) values
    (v_team,v_event,v_hall,v_day1),(v_team,v_event,v_hall,v_day2);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  begin
    perform public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,U&'\3000\0020\0009',v_owner);
    raise exception 'An empty room name was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,repeat('名',81),v_owner);
    raise exception 'An oversized room name was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,E'东馆\n联络',v_owner);
    raise exception 'A multiline room name was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_other_venue,'未加入活动的场馆',v_owner);
    raise exception 'A venue not configured for the day was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_named_field_chat_venue_room(v_team,v_event,v_day3,v_venue,'未加入场馆的日期',v_owner);
    raise exception 'A date without this venue was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,'账号不符',v_member);
    raise exception 'A mismatched actor was accepted.';
  exception when insufficient_privilege then null; end;

  v_rows:=public.list_field_chat_rooms(v_team,v_event,v_day1);
  if exists(select 1 from jsonb_array_elements(v_rows->'rooms') r where r->>'kind'='venue') then
    raise exception 'Invalid creation left an unnamed room behind.';
  end if;
  v_room:=public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,'  东馆现场联络  ',v_owner);
  if public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,'东馆现场联络',v_owner) is distinct from v_room then
    raise exception 'Retrying named creation changed room identity.';
  end if;
  v_other_room:=public.create_named_field_chat_venue_room(v_team,v_event,v_day2,v_venue,'第二天东馆',v_owner);
  if v_other_room=v_room then raise exception 'Two activity days shared a venue room.'; end if;
  begin
    perform public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,'另一设备的名称',v_owner);
    raise exception 'Creation overwrote an existing room name.';
  exception when serialization_failure then null; end;
  perform public.send_field_chat_room_message(v_team,v_event,v_room,v_message,v_owner,'message','Named room history',null,'{}','{}',false,null);
  v_result:=public.set_field_chat_room_name(v_team,v_event,v_room,'东馆新名称','东馆现场联络',v_owner);
  begin
    perform public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,'东馆现场联络',v_owner);
    raise exception 'A stale retry reverted a renamed room.';
  exception when serialization_failure then null; end;

  perform set_config('request.jwt.claim.sub',v_member::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_member,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,'成员创建',v_member);
    raise exception 'A regular day member created a room.';
  exception when insufficient_privilege then null; end;
  v_rows:=public.list_field_chat_rooms(v_team,v_event,v_day1);
  if v_rows#>>'{rooms,1,id}' is distinct from v_room::text or v_rows#>>'{rooms,1,label}' is distinct from '东馆新名称'
    or v_rows#>>'{rooms,1,venueId}' is distinct from v_venue::text
    or public.list_field_chat_room_messages(v_team,v_event,v_room)#>>'{0,id}' is distinct from v_message::text then
    raise exception 'Named creation lost venue mapping, label, identity, or readable history.';
  end if;
  begin
    perform public.list_field_chat_rooms(v_team,v_event,v_day2);
    raise exception 'Named creation granted access to another date.';
  exception when insufficient_privilege then null; end;
  reset role;
end;
$$;

rollback;
select 'Named venue rooms: atomic name and existing venue, idempotent retry, conflict preservation and day permissions passed.' as verification;
