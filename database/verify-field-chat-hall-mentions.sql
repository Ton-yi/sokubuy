-- Verify exact hall marks, date-scoped chat targets and delivery, then roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid();
  v_owner uuid:=gen_random_uuid(); v_sender uuid:=gen_random_uuid();
  v_east uuid:=gen_random_uuid(); v_west uuid:=gen_random_uuid();
  v_late uuid:=gen_random_uuid(); v_next_day uuid:=gen_random_uuid();
  v_hall_east uuid:=gen_random_uuid(); v_hall_west uuid:=gen_random_uuid(); v_hall_next uuid:=gen_random_uuid();
  v_day1 date:='2026-12-20'; v_day2 date:='2026-12-22';
  v_day_room uuid; v_other_room uuid; v_main_room uuid;
  v_hall uuid; v_template uuid; v_version uuid;
  v_map_east uuid:=gen_random_uuid();
  v_single uuid:=gen_random_uuid(); v_multi uuid:=gen_random_uuid();
  v_main_message uuid:=gen_random_uuid(); v_legacy uuid:=gen_random_uuid();
  v_push_east uuid:=gen_random_uuid(); v_push_west uuid:=gen_random_uuid();
  v_push_late uuid:=gen_random_uuid(); v_push_next uuid:=gen_random_uuid();
  v_reply jsonb;
  v_cells constant jsonb:='[{"id":"cell-A1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
  v_units constant jsonb:='[{"id":"cell-A1:single","cellId":"cell-A1","prefix":"A","number":1,"suffix":"","code":"A-01","hitArea":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
begin
  insert into auth.users(id) values(v_owner),(v_sender),(v_east),(v_west),(v_late),(v_next_day);
  insert into public.teams(id,name,created_by) values(v_team,'Hall mention verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_sender,'member','Sender','event_guest'),
    (v_team,v_east,'member','East member','event_guest'),(v_team,v_west,'member','West member','event_guest'),
    (v_team,v_late,'member','Late member','event_guest'),(v_team,v_next_day,'member','Next day','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Hall mention verification');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_sender,v_day1),(v_team,v_event,v_east,v_day1),(v_team,v_event,v_west,v_day1),
    (v_team,v_event,v_late,v_day1),(v_team,v_event,v_next_day,v_day2);
  insert into private.field_chat_main_grants(team_id,event_id,user_id) values
    (v_team,v_event,v_sender),(v_team,v_event,v_east),(v_team,v_event,v_next_day);
  select id into strict v_day_room from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(v_team,v_event,'day',v_day1);
  select id into strict v_other_room from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(v_team,v_event,'day',v_day2);
  select id into strict v_main_room from private.field_chat_rooms where (team_id,event_id,kind)=(v_team,v_event,'main');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Hall verification venue');
  insert into public.halls(id,team_id,venue_id,name) values
    (v_hall_east,v_team,v_venue,'East 1'),(v_hall_west,v_team,v_venue,'East 2'),(v_hall_next,v_team,v_venue,'East 3');
  foreach v_hall in array array[v_hall_east,v_hall_west,v_hall_next] loop
    v_template:=gen_random_uuid(); v_version:=gen_random_uuid();
    insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Hall map template');
    insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
      values(v_version,v_team,v_template,1,'published',v_cells,v_units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
    if v_hall=v_hall_east then
      insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
        values(v_map_east,v_team,v_event,v_hall,v_version,'East first day',v_day1),
          (gen_random_uuid(),v_team,v_event,v_hall,v_version,'East second day',v_day2);
    else
      insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
        values(gen_random_uuid(),v_team,v_event,v_hall,v_version,'Hall map',case when v_hall=v_hall_west then v_day1 else v_day2 end);
    end if;
  end loop;
  insert into private.field_push_subscriptions(id,user_id,endpoint,p256dh,auth_secret,enrolled_at)
    select t.subscription,t.person,'https://fcm.googleapis.com/wp/hall-'||t.subscription,repeat('B',87),repeat('C',22),now()-interval '1 minute'
    from (values(v_push_east,v_east),(v_push_west,v_west),(v_push_late,v_late),(v_push_next,v_next_day)) t(subscription,person);

  perform set_config('request.jwt.claim.sub',v_east::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_east,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_reply:=public.set_field_day_hall_presence(v_team,v_event,v_east,v_day1,v_hall_east);
  if not v_reply @> jsonb_build_array(jsonb_build_object('userId',v_east,'venueId',v_venue,'hallId',v_hall_east,'hallName','East 1')) then
    raise exception 'Exact hall presence was not reflected with its containing venue.';
  end if;
  begin
    perform public.set_field_day_hall_presence(v_team,v_event,v_east,v_day1,v_hall_next);
    raise exception 'A hall without a published map on the date could be marked.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.set_field_day_hall_presence(v_team,v_event,v_west,v_day1,v_hall_west);
    raise exception 'Presence could be attributed to a different user.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_west::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_west,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_field_day_hall_presence(v_team,v_event,v_west,v_day1,v_hall_west);
  perform set_config('request.jwt.claim.sub',v_next_day::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_next_day,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_field_day_hall_presence(v_team,v_event,v_next_day,v_day2,v_hall_east);
  perform set_config('request.jwt.claim.sub',v_late::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_late,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_field_day_presence(v_team,v_event,v_late,v_day1,v_venue);

  perform set_config('request.jwt.claim.sub',v_sender::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_sender,'role','authenticated','is_anonymous',false)::text,true);
  v_reply:=public.list_field_chat_room_halls(v_team,v_event,v_day_room);
  if jsonb_array_length(v_reply)<>2 or not v_reply @> jsonb_build_array(
    jsonb_build_object('id',v_hall_east,'name','East 1','venueName','Hall verification venue'),jsonb_build_object('id',v_hall_west))
    or public.list_field_chat_room_halls(v_team,v_event,v_main_room) is distinct from v_reply then
    raise exception 'Chat hall options did not follow the caller’s joined date.';
  end if;
  begin
    perform public.list_field_chat_room_halls(v_team,v_event,v_other_room);
    raise exception 'A member read hall options in an inaccessible room.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.send_field_chat_room_message_with_halls(v_team,v_event,v_main_room,gen_random_uuid(),v_sender,
      'message','Wrong day',null,'{}','{}',false,array[v_hall_next]);
    raise exception 'An inaccessible hall was mentioned.';
  exception when invalid_parameter_value then null; end;

  perform public.send_field_chat_room_message_with_halls(v_team,v_event,v_day_room,v_single,v_sender,
    'message','One hall',null,'{}','{}',false,array[v_hall_east]);
  v_reply:=public.send_field_chat_room_message_with_halls(v_team,v_event,v_day_room,v_multi,v_sender,
    'message','Two halls',null,'{}','{}',false,array[v_hall_west,v_hall_east]);
  if v_reply->'mentionLabels' is distinct from '["East 1","East 2"]'::jsonb or v_reply is distinct from
    public.send_field_chat_room_message_with_halls(v_team,v_event,v_day_room,v_multi,v_sender,
      'message','Two halls',null,'{}','{}',false,array[v_hall_east,v_hall_west]) then
    raise exception 'Multiple hall labels or order-independent retry failed.';
  end if;
  begin
    perform public.send_field_chat_room_message_with_halls(v_team,v_event,v_day_room,v_multi,v_sender,
      'message','Two halls',null,'{}','{}',false,array[v_hall_west]);
    raise exception 'Changing the hall targets reused a message operation.';
  exception when unique_violation then null; end;
  perform public.send_field_chat_room_message_with_halls(v_team,v_event,v_main_room,v_main_message,v_sender,
    'message','Joined dates in main',null,'{}','{}',false,array[v_hall_east]);
  v_reply:=public.send_field_chat_room_message(v_team,v_event,v_day_room,v_legacy,v_sender,
    'message','Venue compatibility',null,'{}','{}',false,v_venue);
  if v_reply->'mentionLabels' is distinct from '["Hall verification venue"]'::jsonb or v_reply is distinct from
    public.send_field_chat_room_message(v_team,v_event,v_day_room,v_legacy,v_sender,
      'message','Venue compatibility',null,'{}','{}',false,v_venue) then
    raise exception 'Venue compatibility or message replay failed.';
  end if;

  perform set_config('request.jwt.claim.sub',v_west::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_west,'role','authenticated','is_anonymous',false)::text,true);
  v_reply:=public.list_field_chat_room_messages(v_team,v_event,v_day_room);
  if not v_reply @> jsonb_build_array(jsonb_build_object('id',v_single,'mentioned',false),
    jsonb_build_object('id',v_multi,'mentioned',true),jsonb_build_object('id',v_legacy,'mentioned',true)) then
    raise exception 'Single and multiple hall mentions did not distinguish two halls in one venue.';
  end if;
  perform set_config('request.jwt.claim.sub',v_next_day::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_next_day,'role','authenticated','is_anonymous',false)::text,true);
  if not public.list_field_chat_room_messages(v_team,v_event,v_main_room) @>
    jsonb_build_array(jsonb_build_object('id',v_main_message,'mentioned',false)) then
    raise exception 'A main room hall mention leaked across the sender’s joined dates.';
  end if;
  perform set_config('request.jwt.claim.sub',v_late::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_late,'role','authenticated','is_anonymous',false)::text,true);
  if not public.list_field_chat_room_messages(v_team,v_event,v_day_room) @>
    jsonb_build_array(jsonb_build_object('id',v_single,'mentioned',false),jsonb_build_object('id',v_legacy,'mentioned',true)) then
    raise exception 'A legacy venue-only mark matched an exact hall or lost its old venue mention.';
  end if;

  reset role;
  if not exists(select 1 from private.field_push_candidates(v_push_east,'chat',v_team,v_event,v_single)
    where (map_id,task_id)=(v_map_east,v_day_room))
    or exists(select 1 from private.field_push_candidates(v_push_west,'chat',v_team,v_event,v_single))
    or exists(select 1 from private.field_push_candidates(v_push_late,'chat',v_team,v_event,v_single))
    or exists(select 1 from private.field_push_candidates(v_push_next,'chat',v_team,v_event,v_main_message)) then
    raise exception 'Background push did not enforce the same exact hall and date scope.';
  end if;

  set local role authenticated;
  perform public.set_field_day_hall_presence(v_team,v_event,v_late,v_day1,v_hall_east);
  if not public.list_field_chat_room_messages(v_team,v_event,v_day_room) @>
    jsonb_build_array(jsonb_build_object('id',v_single,'mentioned',true)) then
    raise exception 'A late hall mark did not activate its mention.';
  end if;
  reset role;
  if not exists(select 1 from private.field_push_candidates(v_push_late,'chat',v_team,v_event,v_single)
    where (map_id,task_id)=(v_map_east,v_day_room)) then
    raise exception 'A late hall mark did not produce a background notification.';
  end if;
  set local role authenticated;
  v_reply:=public.set_field_day_presence(v_team,v_event,v_late,v_day1,v_venue);
  if not v_reply @> jsonb_build_array(jsonb_build_object('userId',v_late,'venueId',v_venue,'hallId',null::uuid))
    or not public.list_field_chat_room_messages(v_team,v_event,v_day_room) @>
      jsonb_build_array(jsonb_build_object('id',v_single,'mentioned',false)) then
    raise exception 'A legacy venue mark retained stale exact hall presence.';
  end if;
  perform public.set_field_day_hall_presence(v_team,v_event,v_late,v_day1,null);
  if public.get_field_day_presence(v_team,v_event,v_late,v_day1) @>
    jsonb_build_array(jsonb_build_object('userId',v_late)) then
    raise exception 'Clearing hall presence did not remove the mark.';
  end if;
  reset role;
end
$$;

select 'Hall chat mentions: exact presence, daily room and main date scope, retries, legacy mentions and background delivery passed.' as verification;
rollback;
