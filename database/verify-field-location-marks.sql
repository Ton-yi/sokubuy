-- Verify map marks, room anchors, ordering and day access with a rollback fixture.
begin;

do $$
declare
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_owner uuid:=gen_random_uuid(); v_day_member uuid:=gen_random_uuid(); v_stranger uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid(); v_map1 uuid:=gen_random_uuid(); v_map2 uuid:=gen_random_uuid();
  v_joined uuid:=gen_random_uuid(); v_a uuid:=gen_random_uuid(); v_b uuid:=gen_random_uuid();
  v_empty1 uuid:=gen_random_uuid(); v_empty2 uuid:=gen_random_uuid();
  v_direct_id uuid:=gen_random_uuid(); v_hall_id uuid:=gen_random_uuid();
  v_chat_id uuid:=gen_random_uuid(); v_main_id uuid:=gen_random_uuid(); v_bad_id uuid:=gen_random_uuid();
  v_day1 date:='2099-12-20'; v_day2 date:='2099-12-22';
  v_geometry constant jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_left constant jsonb:='{"x":0.1,"y":0.1,"width":0.05,"height":0.1}';
  v_right constant jsonb:='{"x":0.15,"y":0.1,"width":0.05,"height":0.1}';
  v_cells constant jsonb:='[{"id":"cell-A1","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},{"id":"cell-A2","prefix":"A","number":2,"split":"single","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}]';
  v_units jsonb;
  v_catalog jsonb; v_direct jsonb; v_message jsonb; v_marks jsonb; v_rooms jsonb; v_targets jsonb;
  v_room1 uuid; v_room2 uuid; v_main uuid;
begin
  if has_function_privilege('anon','public.mark_field_location(uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.list_field_location_marks(uuid,uuid,uuid,date,bigint)','EXECUTE')
    or has_function_privilege('authenticated','private.write_field_location_mark(uuid,uuid,uuid,uuid,uuid,uuid,uuid)','EXECUTE')
    or has_table_privilege('authenticated','public.field_location_marks','SELECT,INSERT,UPDATE,DELETE')
    or has_column_privilege('authenticated','public.field_location_marks','message_id','SELECT')
    or not has_column_privilege('authenticated','public.field_location_marks','id','SELECT') then
    raise exception 'Realtime readers have more than invalidation access.';
  end if;

  insert into auth.users(id) values(v_owner),(v_day_member),(v_stranger);
  insert into public.teams(id,name,created_by) values(v_team,'Location mark verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_day_member,'member','Day guest','event_guest'),
    (v_team,v_stranger,'member','Not participating','member');
  insert into public.events(id,team_id,name,membership_mode) values(v_event,v_team,'Location mark verification','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_owner,'owner');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_day_member,v_day1);

  v_units:=jsonb_build_array(
    jsonb_build_object('id','cell-A1:a','cellId','cell-A1','prefix','A','number',1,'suffix','a','code','A-01a','hitArea',v_left),
    jsonb_build_object('id','cell-A1:b','cellId','cell-A1','prefix','A','number',1,'suffix','b','code','A-01b','hitArea',v_right),
    jsonb_build_object('id','cell-A2:single','cellId','cell-A2','prefix','A','number',2,'suffix','','code','A-02','hitArea',v_geometry));
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Event venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Event hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Fixture template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',v_cells,v_units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day) values
    (v_map1,v_team,v_event,v_hall,v_version,'Day 1',v_day1),
    (v_map2,v_team,v_event,v_hall,v_version,'Day 2',v_day2);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry) values
    (v_a,v_team,v_event,v_map1,'cell-A1','a','A-01a',v_left),
    (v_b,v_team,v_event,v_map1,'cell-A1','b','A-01b',v_right),
    (v_empty1,v_team,v_event,v_map1,'cell-A2','','A-02',v_geometry),
    (v_empty2,v_team,v_event,v_map2,'cell-A2','','A-02',v_geometry);
  insert into private.task_joined_booths(team_id,event_id,id,event_map_id,booth_a_id,booth_b_id)
    values(v_team,v_event,v_joined,v_map1,v_a,v_b);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_rooms:=public.list_field_chat_rooms(v_team,v_event,v_day1);
  v_room1:=(v_rooms#>>'{rooms,0,id}')::uuid;
  v_main:=(v_rooms#>>'{rooms,1,id}')::uuid;
  v_room2:=(public.list_field_chat_rooms(v_team,v_event,v_day2)#>>'{rooms,0,id}')::uuid;
  v_catalog:=public.list_field_chat_booths(v_team,v_event);
  if not (v_catalog->'booths' @> jsonb_build_array(jsonb_build_object('mapId',v_map1,'hallId',v_hall,
    'boothId',v_joined,'code','A-01ab'),jsonb_build_object('mapId',v_map1,'hallId',v_hall,'boothId',v_empty1,'code','A-02'))) then
    raise exception 'The published booth catalog lacks canonical location identifiers.';
  end if;

  v_direct:=public.mark_field_location(v_team,v_event,v_owner,v_direct_id,v_map1,v_b);
  if not (v_direct @> jsonb_build_object('hallId',v_hall,'boothId',v_joined,'boothNumber','A-01ab',
    'roomId',null,'messageId',null,'actorId',v_owner,'actorName','Owner'))
    or public.mark_field_location(v_team,v_event,v_owner,v_direct_id,v_map1,v_b) is distinct from v_direct
    or not (public.get_field_booth_marks(v_team,v_event,v_owner,v_map1) @>
      jsonb_build_array(jsonb_build_object('boothId',v_a,'userId',v_owner))) then
    raise exception 'Joined booth marking did not return or retain one canonical pin.';
  end if;
  begin
    perform public.mark_field_location(v_team,v_event,v_owner,v_direct_id,v_map1,v_empty1);
    raise exception 'The same direct mark operation accepted a different location.';
  exception when unique_violation then null; end;
  begin
    perform public.mark_field_location(v_team,v_event,v_owner,gen_random_uuid(),v_map1,v_empty2);
    raise exception 'A direct mark accepted a booth from another map.';
  exception when invalid_parameter_value then null; end;

  v_marks:=public.mark_field_location(v_team,v_event,v_owner,v_hall_id,v_map1,null);
  if v_marks->>'boothId' is not null or v_marks->>'hallId' is distinct from v_hall::text
    or not (public.get_field_day_presence(v_team,v_event,v_owner,v_day1) @>
      jsonb_build_array(jsonb_build_object('hallId',v_hall,'userId',v_owner))) then
    raise exception 'A direct hall mark was not projected to hall presence.';
  end if;

  v_targets:=jsonb_build_array(jsonb_build_object('mapId',v_map1,'boothId',v_joined),
    jsonb_build_object('mapId',v_map1,'boothId',v_a),jsonb_build_object('mapId',v_map1,'boothId',v_empty1));
  v_message:=public.send_field_chat_room_message_with_mark(v_team,v_event,v_room1,v_chat_id,v_owner,
    'message','',null,'{}','{}',false,null,'{}',v_targets);
  if not (v_message @> jsonb_build_object('id',v_chat_id,'body','','mark',jsonb_build_object('boothId',v_joined),
    'marks',jsonb_build_array(jsonb_build_object('boothId',v_joined),jsonb_build_object('boothId',v_empty1))))
    or jsonb_array_length(v_message->'marks')<>2
    or public.send_field_chat_room_message_with_mark(v_team,v_event,v_room1,v_chat_id,v_owner,
      'message','',null,'{}','{}',false,null,'{}',v_targets) is distinct from v_message then
    raise exception 'The mark-only send lost targets, duplicated a joined booth, or was not idempotent.';
  end if;
  begin
    perform public.send_field_chat_room_message_with_mark(v_team,v_event,v_room1,v_bad_id,v_owner,
      'message','This message should roll back',null,'{}','{}',false,null,'{}',
      jsonb_build_array(jsonb_build_object('mapId',v_map1,'boothId',v_empty1),jsonb_build_object('mapId',v_map2,'boothId',v_empty2)));
    raise exception 'A day room accepted a mark from another date.';
  exception when invalid_parameter_value then null; end;
  if exists(select 1 from public.field_chat_messages where (team_id,event_id,id)=(v_team,v_event,v_bad_id)) then
    raise exception 'A failed target left behind a chat message.';
  end if;
  perform public.send_field_chat_room_message_with_mark(v_team,v_event,v_main,v_main_id,v_owner,
    'message','Room restricted',null,'{}','{}',false,null,'{}',jsonb_build_array(jsonb_build_object('mapId',v_map1)));
  perform public.mark_field_location(v_team,v_event,v_owner,gen_random_uuid(),v_map2,v_empty2);

  v_marks:=public.list_field_location_marks(v_team,v_event,v_owner,v_day1,(v_direct->>'sequence')::bigint);
  if jsonb_array_length(v_marks)<>4 or v_marks#>>'{0,id}' is distinct from v_hall_id::text
    or v_marks#>>'{1,roomId}' is distinct from v_room1::text or v_marks#>>'{1,messageId}' is distinct from v_chat_id::text
    or v_marks#>>'{1,messageSequence}' is distinct from v_message->>'sequence'
    or v_marks#>>'{3,messageId}' is distinct from v_main_id::text then
    raise exception 'The mark cursor skipped a row, retained a failed write, or lost its exact chat anchor.';
  end if;

  perform set_config('request.jwt.claim.sub',v_day_member::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_day_member,'role','authenticated','is_anonymous',false)::text,true);
  v_marks:=public.list_field_location_marks(v_team,v_event,v_day_member,v_day1,null);
  if jsonb_array_length(v_marks)<>5 or v_marks#>>'{4,roomId}' is not null or v_marks#>>'{4,messageId}' is not null
    or v_marks#>>'{2,messageId}' is distinct from v_chat_id::text or
    (select count(id) from public.field_location_marks where (team_id,event_id)=(v_team,v_event))<>5 then
    raise exception 'Same-day readers lost marks or learned a restricted chat anchor or date.';
  end if;
  if not (public.list_field_chat_room_messages(v_team,v_event,v_room1) @>
    jsonb_build_array(jsonb_build_object('id',v_chat_id,'mark',jsonb_build_object('boothId',v_joined)))) then
    raise exception 'A persisted mark could not be retrieved in room history.';
  end if;
  begin
    perform public.list_field_location_marks(v_team,v_event,v_day_member,v_day2,null);
    raise exception 'A day-only member read marks from another date.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.mark_field_location(v_team,v_event,v_day_member,gen_random_uuid(),v_map2,v_empty2);
    raise exception 'A day-only member marked another date.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.mark_field_location(v_team,v_event,v_owner,gen_random_uuid(),v_map1,v_empty1);
    raise exception 'A mark could impersonate another member.';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',v_stranger::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_stranger,'role','authenticated','is_anonymous',false)::text,true);
  if exists(select id from public.field_location_marks where (team_id,event_id)=(v_team,v_event)) then
    raise exception 'A nonparticipant received Realtime mark identifiers.';
  end if;
  reset role;
end $$;

select 'Location marks share projection, day-scoped alerts, and atomic chat references.' as verification;
rollback;
