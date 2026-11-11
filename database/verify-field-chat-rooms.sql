-- Dated room authorization, private attachments and manager-granted main chat.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_first uuid:=gen_random_uuid(); v_second uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_day1 date:='2026-12-20'; v_day2 date:='2026-12-22';
  v_main uuid; v_room1 uuid; v_room2 uuid; v_venue_room uuid;
  v_message uuid:=gen_random_uuid(); v_main_message uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid(); v_map uuid:=gen_random_uuid();
  v_booth uuid:=gen_random_uuid(); v_request uuid:=gen_random_uuid(); v_task uuid:=gen_random_uuid();
  v_task_message uuid:=gen_random_uuid();
  v_push_first uuid:=gen_random_uuid(); v_push_second uuid:=gen_random_uuid(); v_push_message uuid:=gen_random_uuid();
  v_cells constant jsonb:='[{"id":"cell-A1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
  v_units constant jsonb:='[{"id":"cell-A1:single","cellId":"cell-A1","prefix":"A","number":1,"suffix":"","code":"A-01","hitArea":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
  v_rows jsonb; v_path text;
begin
  insert into auth.users(id) values(v_owner),(v_first),(v_second);
  insert into public.teams(id,name,created_by) values(v_team,'Room verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_first,'member','First','event_guest'),(v_team,v_second,'member','Second','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Room verification');
  select id into strict v_room1 from private.field_chat_rooms where (team_id,event_id,kind)=(v_team,v_event,'day');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day2),(v_team,v_event,v_day1);
  if not exists(select 1 from private.field_chat_rooms where (team_id,event_id,id,event_day)=(v_team,v_event,v_room1,v_day1)) then
    raise exception 'The initial day room identity was lost when dates were set.';
  end if;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_first,v_day1),(v_team,v_event,v_second,v_day2);
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'East');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East 1');
  insert into private.event_map_halls(team_id,event_id,hall_id,event_day) values(v_team,v_event,v_hall,v_day1);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  if has_column_privilege('public.field_chat_messages','task_id','SELECT')
    or has_column_privilege('public.field_chat_messages','task_label','SELECT')
    or not has_column_privilege('public.field_chat_messages','room_id','SELECT')
    or not has_column_privilege('public.field_chat_messages','id','SELECT') then
    raise exception 'Realtime row privileges exposed structured task details or hid room identifiers.';
  end if;
  v_rows:=public.list_field_chat_rooms(v_team,v_event,v_day1);
  if v_rows #>> '{rooms,0,id}' is distinct from v_room1::text
    or v_rows #>> '{rooms,1,kind}' is distinct from 'main' or v_rows->>'canManage' is distinct from 'true' then
    raise exception 'The manager did not see the default day room and the main room.';
  end if;
  v_main:=(v_rows #>> '{rooms,1,id}')::uuid;
  v_room2:=(public.list_field_chat_rooms(v_team,v_event,v_day2)#>>'{rooms,0,id}')::uuid;
  v_venue_room:=public.create_field_chat_venue_room(v_team,v_event,v_day1,v_venue,v_owner);
  if public.create_field_chat_venue_room(v_team,v_event,v_day1,v_venue,v_owner) is distinct from v_venue_room then
    raise exception 'Retrying venue room creation created a second room.';
  end if;
  begin
    perform public.create_field_chat_venue_room(v_team,v_event,v_day2,v_venue,v_owner);
    raise exception 'A room was created on a day without that venue.';
  exception when invalid_parameter_value then null; end;
  perform public.send_field_chat_message(v_team,v_event,v_main_message,v_owner,'message','Activity-wide',null,'{}','{}',false,null);
  perform public.send_field_chat_room_message(v_team,v_event,v_room2,gen_random_uuid(),v_owner,'message','Second day',null,'{}','{}',false,null);

  perform set_config('request.jwt.claim.sub',v_first::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_first,'role','authenticated','is_anonymous',false)::text,true);
  v_rows:=public.list_field_chat_rooms(v_team,v_event,v_day1);
  if jsonb_array_length(v_rows->'rooms')<>2 or v_rows #>> '{rooms,1,id}' is distinct from v_venue_room::text
    or v_rows->>'canManage' is distinct from 'false' then
    raise exception 'A day member was not allowed to see the venue room or was granted main access.';
  end if;
  if jsonb_array_length(public.list_field_chat_room_members(v_team,v_event,v_venue_room))<>2 then
    raise exception 'Venue room members did not match the day roster.';
  end if;
  begin
    perform public.list_field_chat_room_messages(v_team,v_event,v_main);
    raise exception 'The day member read main chat without a grant.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.list_field_chat_room_messages(v_team,v_event,v_room2);
    raise exception 'The day member read the other day.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.send_field_chat_room_message(v_team,v_event,v_room1,gen_random_uuid(),v_first,'message','Cross-day mention',null,'{}',array[v_second],false,null);
    raise exception 'A cross-day mention was accepted.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.create_field_chat_venue_room(v_team,v_event,v_day1,v_venue,v_first);
    raise exception 'A day member was allowed to create venue rooms.';
  exception when insufficient_privilege then null; end;
  if exists(select 1 from public.field_chat_messages where (team_id,event_id)=(v_team,v_event)) then
    raise exception 'Raw table or Realtime reads exposed another chat room.';
  end if;
  v_path:=format('%s/%s/%s/%s/%s/1-%s.png',v_team,v_event,v_first,v_venue_room,v_message,repeat('a',64));
  if not private.can_access_field_chat_image(v_path,true) or private.can_access_field_chat_image(v_path,false)
    or private.can_access_field_chat_image(replace(v_path,v_venue_room::text,v_room2::text),true) then
    raise exception 'Attachment authorization did not use the room and upload state.';
  end if;
  perform public.send_field_chat_room_message(v_team,v_event,v_venue_room,v_message,v_first,'message','Venue room',null,'{}','{}',true,null);
  begin
    perform public.send_field_chat_room_message(v_team,v_event,v_room1,v_message,v_first,'message','Venue room',null,'{}','{}',true,null);
    raise exception 'An operation replay was allowed in a different room.';
  exception when unique_violation then null; end;
  if jsonb_array_length(public.list_field_chat_room_messages(v_team,v_event,v_room1))<>0 then
    raise exception 'The venue message also appeared in the day room.';
  end if;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  if public.list_field_chat_room_messages(v_team,v_event,v_venue_room) #>> '{0,mentioned}' is distinct from 'true' then
    raise exception 'A room mention did not reach another active room member.';
  end if;
  perform public.set_field_chat_main_grant(v_team,v_event,v_first,true,v_owner);

  perform set_config('request.jwt.claim.sub',v_first::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_first,'role','authenticated','is_anonymous',false)::text,true);
  if public.list_field_chat(v_team,v_event) #>> '{0,id}' is distinct from v_main_message::text
    or jsonb_array_length(public.list_field_chat_rooms(v_team,v_event,v_day1)->'rooms')<>3
    or exists(select 1 from public.field_chat_messages where (team_id,event_id,room_id)=(v_team,v_event,v_room2)) then
    raise exception 'Main access did not grant exactly the main room.';
  end if;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_field_chat_main_grant(v_team,v_event,v_first,false,v_owner);
  perform set_config('request.jwt.claim.sub',v_first::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_first,'role','authenticated','is_anonymous',false)::text,true);
  if exists(select 1 from public.field_chat_messages where (team_id,event_id,room_id)=(v_team,v_event,v_main)) then
    raise exception 'Revoking main access did not revoke raw main chat reads.';
  end if;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_field_chat_main_grant(v_team,v_event,v_first,true,v_owner);
  reset role;
  update private.event_day_members set active=false where (team_id,event_id,user_id,day)=(v_team,v_event,v_first,v_day1);
  update private.event_day_members set active=true where (team_id,event_id,user_id,day)=(v_team,v_event,v_first,v_day1);
  if exists(select 1 from private.field_chat_main_grants where (team_id,event_id,user_id)=(v_team,v_event,v_first)) then
    raise exception 'A reinstated day member silently regained their prior main chat grant.';
  end if;

  insert into private.field_presence(team_id,event_id,user_id,venue_id,event_day,marked_at)
    values(v_team,v_event,v_owner,v_venue,v_day1,clock_timestamp());
  if not private.field_chat_venue_marked(v_team,v_event,v_room1,v_venue,v_owner)
    or not private.field_chat_venue_marked(v_team,v_event,v_main,v_venue,v_owner)
    or private.field_chat_venue_marked(v_team,v_event,v_room2,v_venue,v_owner) then
    raise exception 'A daily room mention used a mark from another activity day.';
  end if;

  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Push map template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',v_cells,v_units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
    values(v_map,v_team,v_event,v_hall,v_version,'First date map',v_day1);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_event,v_map,'cell-A1','A-01',v_units#>'{0,hitArea}');
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(v_request,v_team,v_event,repeat('b',64),'A-01','First date item',1,v_booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
    values(v_task,v_team,v_event,v_request,v_booth);
  insert into private.field_push_subscriptions(id,user_id,endpoint,p256dh,auth_secret,enrolled_at) values
    (v_push_first,v_first,'https://fcm.googleapis.com/wp/room-'||v_push_first,repeat('B',87),repeat('C',22),now()-interval '1 minute'),
    (v_push_second,v_second,'https://fcm.googleapis.com/wp/room-'||v_push_second,repeat('B',87),repeat('C',22),now()-interval '1 minute');
  insert into private.field_presence(team_id,event_id,user_id,venue_id,event_day,marked_at) values
    (v_team,v_event,v_first,v_venue,v_day1,clock_timestamp()),(v_team,v_event,v_second,v_venue,v_day2,clock_timestamp());
  set local role authenticated;
  perform public.send_field_chat_room_message(v_team,v_event,v_venue_room,v_push_message,v_owner,'message','Venue mention',
    null,'{}','{}',false,v_venue);
  perform public.set_field_chat_main_grant(v_team,v_event,v_second,true,v_owner);
  v_rows:=public.send_field_chat_room_message(v_team,v_event,v_main,v_task_message,v_owner,'message','',v_task,'{}','{}',false,null);
  if v_rows->>'taskId' is distinct from v_task::text then
    raise exception 'The sender could not read their own task attachment.';
  end if;
  perform set_config('request.jwt.claim.sub',v_second::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_second,'role','authenticated','is_anonymous',false)::text,true);
  v_rows:=public.list_field_chat_room_messages(v_team,v_event,v_main);
  if v_rows#>>'{1,id}' is distinct from v_task_message::text or v_rows#>>'{1,taskRestricted}' is distinct from 'true'
    or v_rows#>>'{1,taskId}' is not null or v_rows#>>'{1,taskLabel}' is not null then
    raise exception 'An out-of-day reader was shown structured task attachment details.';
  end if;
  reset role;
  if not exists(select 1 from private.field_push_candidates(v_push_first,'chat',v_team,v_event,v_push_message)
    where (map_id,task_id)=(v_map,v_venue_room))
    or exists(select 1 from private.field_push_candidates(v_push_second,'chat',v_team,v_event,v_push_message)) then
    raise exception 'The venue notification did not route to the right room/date or crossed room membership.';
  end if;
end
$$;

select 'Day chat isolation, venue rooms, room mentions and main grants passed' as verification;
rollback;
