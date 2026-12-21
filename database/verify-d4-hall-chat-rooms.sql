begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local plpgsql.check_asserts = on;

create function pg_temp.set_actor(actor uuid, anonymous boolean default false) returns void
language plpgsql set search_path = '' as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(actor::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', actor,
    'role', case when actor is null then 'anon' else 'authenticated' end,
    'is_anonymous', anonymous
  )::text, true);
end;
$$;

create function pg_temp.expect_error(statement text, expected text) returns void
language plpgsql set search_path = '' as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlstate = expected then return; end if;
    raise exception 'Expected SQLSTATE % but got % (%)', expected, sqlstate, sqlerrm;
  end;
  raise exception 'Expected SQLSTATE %', expected;
end;
$$;

do $acl$
declare
  signature text;
begin
  foreach signature in array array[
    'private.list_field_chat_rooms(uuid, uuid, date)',
    'public.list_field_chat_rooms(uuid, uuid, date)',
    'private.list_event_field_chat_rooms(uuid, uuid, boolean)',
    'public.list_event_field_chat_rooms(uuid, uuid, boolean)',
    'private.create_field_chat_room(uuid, uuid, text, uuid, date, integer)',
    'public.create_field_chat_room(uuid, uuid, text, uuid, date, integer)',
    'private.update_field_chat_room(uuid, uuid, uuid, text, uuid, boolean, date, boolean, integer, boolean, timestamptz)',
    'public.update_field_chat_room(uuid, uuid, uuid, text, uuid, boolean, date, boolean, integer, boolean, timestamptz)',
    'private.reorder_field_chat_rooms(uuid, uuid, uuid[])',
    'public.reorder_field_chat_rooms(uuid, uuid, uuid[])',
    'private.set_field_chat_room_name(uuid, uuid, uuid, text, text, uuid)',
    'public.set_field_chat_room_name(uuid, uuid, uuid, text, text, uuid)',
    'private.create_field_chat_venue_room(uuid, uuid, date, uuid, uuid)',
    'public.create_field_chat_venue_room(uuid, uuid, date, uuid, uuid)',
    'private.create_named_field_chat_venue_room(uuid, uuid, date, uuid, text, uuid)',
    'public.create_named_field_chat_venue_room(uuid, uuid, date, uuid, text, uuid)'
  ] loop
    assert has_function_privilege('authenticated', signature, 'execute')
      and not has_function_privilege('anon', signature, 'execute')
      and not has_function_privilege('service_role', signature, 'execute'), signature;
  end loop;
  foreach signature in array array[
    'private.guard_field_chat_custom_name()',
    'private.field_chat_hall_in_event(uuid, uuid, uuid, date)',
    'private.can_access_field_chat_room(uuid, uuid, uuid, uuid)',
    'private.customer_portal_chat_room_active(private.field_chat_rooms)',
    'private.field_chat_room_json(private.field_chat_rooms, text, text, text)',
    'private.field_chat_room_json(private.field_chat_rooms, text)',
    'private.check_field_chat_room_slot(private.field_chat_rooms, boolean)',
    'private.field_chat_room_hall_days(uuid, uuid, uuid, uuid)',
    'private.field_chat_venue_marked(uuid, uuid, uuid, uuid, uuid)',
    'private.write_field_location_mark(uuid, uuid, uuid, uuid, uuid, uuid, uuid)',
    'private.write_field_chat_room_message_with_marks(uuid, uuid, uuid, uuid, uuid, text, text, uuid, text[], uuid[], boolean, uuid, uuid[], boolean, jsonb)',
    'private.field_push_candidates(uuid, text, uuid, uuid, uuid)'
  ] loop
    assert not has_function_privilege('authenticated', signature, 'execute')
      and not has_function_privilege('anon', signature, 'execute')
      and not has_function_privilege('service_role', signature, 'execute'), signature;
  end loop;
end;
$acl$;

-- Exercise each surface as the caller, including RLS and the bulk media gate.
create function pg_temp.deny_room(t uuid, e uuid, r uuid, actor uuid, path text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_temp.expect_error(format('select public.list_field_chat_room_messages(%L,%L,%L)', t,e,r), '42501');
  perform pg_temp.expect_error(format('select public.list_field_chat_room_members(%L,%L,%L)', t,e,r), '42501');
  perform pg_temp.expect_error(format('select public.list_field_chat_room_halls(%L,%L,%L)', t,e,r), '42501');
  perform pg_temp.expect_error(format(
    'select public.send_field_chat_room_message(%L,%L,%L,gen_random_uuid(),%L,''message'',''denied'',null,''{}'',''{}'',false,null)',
    t,e,r,actor), '42501');
  assert not private.can_access_field_chat_image(path, false);
  assert not private.can_access_field_chat_image(format('%s/%s/%s/%s/%s/1-%s.png',
    t,e,actor,r,gen_random_uuid(),repeat('a',64)), true);
  assert public.media_authorize_reads('stallrun-field-chat', array[path]) = '{"objects":[],"fallbackPaths":[]}'::jsonb;
  assert not exists (select 1 from public.field_chat_messages where (team_id,event_id,room_id) = (t,e,r));
end;
$$;

create function pg_temp.deny_management(t uuid, e uuid, r uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_temp.expect_error(format('select public.create_field_chat_room(%L,%L,''Forbidden'')',t,e), '42501');
  perform pg_temp.expect_error(format('select public.update_field_chat_room(%L,%L,%L,''Forbidden'')',t,e,r), '42501');
  perform pg_temp.expect_error(format('select public.reorder_field_chat_rooms(%L,%L,%L)',t,e,array[r]), '42501');
end;
$$;

do $verify$
declare
  v_owner uuid := gen_random_uuid();
  v_first uuid := gen_random_uuid();
  v_runner uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid();
  v_other_event uuid := gen_random_uuid();
  v_other_team uuid := gen_random_uuid();
  v_venue uuid := gen_random_uuid();
  v_other_venue uuid := gen_random_uuid();
  v_hall uuid := gen_random_uuid();
  v_hall2 uuid := gen_random_uuid();
  v_unrelated uuid := gen_random_uuid();
  v_foreign uuid := gen_random_uuid();
  v_day1 date := '2026-12-28';
  v_day2 date := '2026-12-29';
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid(); v_map uuid:=gen_random_uuid();
  v_booth uuid:=gen_random_uuid(); v_request uuid:=gen_random_uuid(); v_task uuid:=gen_random_uuid();
  v_cells constant jsonb:='[{"id":"cell-A1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
  v_units constant jsonb:='[{"id":"cell-A1:single","cellId":"cell-A1","prefix":"A","number":1,"suffix":"","code":"A-01","hitArea":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
  v_main uuid;
  v_room1 uuid;
  v_room2 uuid;
  v_venue_room uuid;
  general uuid;
  hall_room uuid;
  daily uuid;
  hall_day1 uuid;
  hall_day2 uuid;
  replacement uuid;
  rid uuid;
  op uuid;
  ordered uuid[];
  path text;
  paths jsonb := '{}';
  rooms jsonb;
  res jsonb;
  first_msg jsonb;
  second_msg jsonb;
  token text;
  granted boolean;
begin
  insert into auth.users(id) values (v_owner),(v_first),(v_runner),(v_outsider);
  insert into public.teams(id,name,created_by) values
    (v_team,'D4 verification',v_owner),(v_other_team,'Other team',v_outsider);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_first,'member','First','event_guest'),
    (v_team,v_runner,'member','Runner','member'),(v_other_team,v_outsider,'owner','Other','member');
  insert into public.events(id,team_id,name,membership_mode) values
    (v_event,v_team,'Room verification','selected'),(v_other_event,v_team,'Other event','selected');
  insert into public.event_members(team_id,event_id,user_id,role,status) values
    (v_team,v_event,v_owner,'owner','active'),(v_team,v_event,v_runner,'runner','active');
  insert into public.event_days(team_id,event_id,day) values (v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values (v_team,v_event,v_first,v_day1);
  insert into public.venues(id,team_id,name) values (v_venue,v_team,'East'),(v_other_venue,v_other_team,'West');
  insert into public.halls(id,team_id,venue_id,name) values
    (v_hall,v_team,v_venue,'East 1'),(v_hall2,v_team,v_venue,'East 2'),
    (v_unrelated,v_team,v_venue,'Other'),(v_foreign,v_other_team,v_other_venue,'West 1');
  insert into private.event_map_halls(team_id,event_id,hall_id,event_day) values
    (v_team,v_event,v_hall2,v_day2),(v_team,v_other_event,v_unrelated,null);
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Push map template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',v_cells,v_units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
    values(v_map,v_team,v_event,v_hall,v_version,'Second date map',v_day2),
          (gen_random_uuid(),v_team,v_event,v_hall,v_version,'First date map',v_day1);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_event,v_map,'cell-A1','A-01',v_units#>'{0,hitArea}');
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(v_request,v_team,v_event,repeat('b',64),'A-01','Second date item',1,v_booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
    values(v_task,v_team,v_event,v_request,v_booth);

  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  v_venue_room := public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,'Gate',v_owner);
  assert public.create_field_chat_venue_room(v_team,v_event,v_day1,v_venue,v_owner) = v_venue_room;
  perform pg_temp.expect_error(format(
    'select public.create_named_field_chat_venue_room(%L,%L,%L,%L,''Different'',%L)',
    v_team,v_event,v_day1,v_venue,v_owner), 'PT409');
  res := public.list_field_chat_rooms(v_team,v_event,v_day1);
  rooms := res -> 'rooms';
  assert rooms #>> '{0,kind}' = 'day' and rooms #>> '{1,id}' = v_venue_room::text
    and rooms #>> '{2,kind}' = 'main' and res #>> '{hallOptions,0,id}' = v_hall::text;
  assert not exists (select 1 from jsonb_array_elements(rooms) x
    where not (x ?& array['hallId','hallName','archivedAt','sortOrder','isCustom','scope'])
      or x ->> 'scope' <> x ->> 'kind' or x ->> 'isCustom' <> 'false' or x ->> 'sortOrder' <> '0');
  v_room1 := (rooms #>> '{0,id}')::uuid;
  v_main := (rooms #>> '{2,id}')::uuid;
  v_room2 := (public.list_field_chat_rooms(v_team,v_event,v_day2) #>> '{rooms,0,id}')::uuid;
  assert public.set_field_chat_room_name(v_team,v_event,v_room1,' Morning ',null,v_owner) ->> 'label' = 'Morning';
  perform pg_temp.expect_error(format('select public.set_field_chat_room_name(%L,%L,%L,''New'',null,%L)',
    v_team,v_event,v_room1,v_owner), 'PT409');
  perform pg_temp.expect_error(format('select public.set_field_chat_room_name(%L,%L,%L,''New'',null,%L)',
    v_team,v_event,v_main,v_owner), '42501');
  perform pg_temp.expect_error(format('select public.update_field_chat_room(%L,%L,%L,p_archived=>true)',
    v_team,v_event,v_main), '23514');

  res := public.create_field_chat_room(v_team,v_event,'　Lobby　');
  general := (res ->> 'id')::uuid;
  assert res @> '{"label":"Lobby","scope":"event","isCustom":true,"sortOrder":1}';
  res := public.create_field_chat_room(v_team,v_event,null,v_hall);
  hall_room := (res ->> 'id')::uuid;
  assert res @> '{"scope":"hall","label":"East 1","hallVenueName":"East"}';
  res := public.create_field_chat_room(v_team,v_event,'Lobby',null,v_day1);
  daily := (res ->> 'id')::uuid;
  assert res @> '{"scope":"day","isCustom":true}';
  res := public.create_field_chat_room(v_team,v_event,null,v_hall,v_day1);
  hall_day1 := (res ->> 'id')::uuid;
  assert res @> '{"scope":"hall_day","hallName":"East 1"}';
  res := public.create_field_chat_room(v_team,v_event,'   ',v_hall,v_day2);
  hall_day2 := (res ->> 'id')::uuid;
  assert res @> '{"scope":"hall_day","label":"East 1","customName":null}';
  perform pg_temp.expect_error(format('select public.create_field_chat_room(%L,%L,''   '')',v_team,v_event),'22023');
  assert public.list_event_field_chat_rooms(v_team,v_event) #> '{hallOptions,0,eventDays}' = to_jsonb(array[v_day1,v_day2]);
  perform pg_temp.expect_error(format('select public.create_field_chat_room(%L,%L,''lObBy'')',v_team,v_event),'23505');
  perform pg_temp.expect_error(format('select public.create_field_chat_room(%L,%L,''Other'',%L,%L)',
    v_team,v_event,v_hall,v_day1),'23505');
  foreach rid in array array[v_unrelated,v_foreign,v_hall2] loop
    perform pg_temp.expect_error(format('select public.create_field_chat_room(%L,%L,null,%L,%L)',
      v_team,v_event,rid,v_day1),'22023');
  end loop;
  perform pg_temp.expect_error(format('select public.create_field_chat_room(%L,%L,''Bad'',null,%L)',
    v_team,v_event,v_day2+1),'22023');
  perform pg_temp.expect_error(format('select public.update_field_chat_room(%L,%L,%L,%L)',
    v_team,v_event,general,''),'22023');
  perform pg_temp.expect_error(format('select public.set_field_chat_room_name(%L,%L,%L,null,''Lobby'',%L)',
    v_team,v_event,general,v_owner),'22023');

  res := public.update_field_chat_room(v_team,v_event,hall_room,' Help ');
  assert res ->> 'label' = 'Help';
  res := public.update_field_chat_room(v_team,v_event,hall_room,'');
  assert res @> '{"label":"East 1","customName":null}';
  res := public.update_field_chat_room(v_team,v_event,general,'Moved',v_hall2,false,v_day2);
  assert res @> jsonb_build_object('scope','hall_day','hallId',v_hall2,'eventDay',v_day2);
  res := public.update_field_chat_room(v_team,v_event,general,p_clear_hall=>true,p_clear_event_day=>true);
  assert res @> '{"scope":"event","eventDay":null,"hallId":null,"label":"Moved"}';

  -- Seed real messages and images even in forbidden rooms so negative reads
  -- cannot pass merely because a room is empty.
  foreach rid in array array[v_main,v_room1,v_room2,general,daily,hall_room,hall_day1,hall_day2] loop
    op := gen_random_uuid();
    path := format('%s/%s/%s/%s/%s/1-%s.png',v_team,v_event,v_owner,rid,op,repeat('a',64));
    paths := paths || jsonb_build_object(rid,path);
    assert private.can_access_field_chat_image(path,true);
    reset role;
    insert into storage.objects(bucket_id,name,owner_id) values ('stallrun-field-chat',path,v_owner::text);
    set local role authenticated;
    first_msg := public.send_field_chat_room_message(v_team,v_event,rid,op,v_owner,
      'message','First',null,array[path],'{}',false,null);
    second_msg := public.send_field_chat_room_message(v_team,v_event,rid,gen_random_uuid(),v_owner,
      'message','Second',null,'{}','{}',false,null);
    assert public.list_field_chat_room_messages(v_team,v_event,rid,(first_msg->>'sequence')::bigint)
      = jsonb_build_array(second_msg);
    assert public.list_field_chat_room_messages(v_team,v_event,rid,null,(second_msg->>'sequence')::bigint)
      = jsonb_build_array(first_msg);
    assert jsonb_array_length(public.list_field_chat_room_members(v_team,v_event,rid)) >= 2;
    assert public.list_field_chat_room_halls(v_team,v_event,rid) #>> '{0,id}' = v_hall::text;
    assert private.can_access_field_chat_image(path,false);
    assert public.media_authorize_reads('stallrun-field-chat',array[path]) -> 'fallbackPaths' = jsonb_build_array(path);
  end loop;
  res := public.send_field_chat_room_message(v_team,v_event,hall_room,gen_random_uuid(),v_owner,
    'message','Day two quote',v_task,'{}','{}',false,v_venue);
  assert res ->> 'taskId' = v_task::text;
  perform pg_temp.expect_error(format(
    'select public.send_field_chat_room_message(%L,%L,%L,gen_random_uuid(),%L,''message'',''Day two'',%L,''{}'',''{}'',false,null)',
    v_team,v_event,hall_day1,v_owner,v_task),'22023');

  ordered := array[hall_day1,hall_room,v_room2,v_main,v_room1,daily,general,hall_day2,v_venue_room];
  res := public.reorder_field_chat_rooms(v_team,v_event,ordered);
  assert (select array_agg((x->>'id')::uuid order by pos)
    from jsonb_array_elements(res->'rooms') with ordinality a(x,pos)) = ordered;
  assert public.list_event_field_chat_rooms(v_team,v_event) -> 'rooms' = res -> 'rooms';
  rooms := public.list_field_chat_rooms(v_team,v_event,v_day1) -> 'rooms';
  assert (select array_agg((x->>'id')::uuid order by pos)
    from jsonb_array_elements(rooms) with ordinality a(x,pos))
    = array[hall_day1,hall_room,v_main,v_room1,daily,general,v_venue_room];
  perform pg_temp.expect_error(format('select public.reorder_field_chat_rooms(%L,%L,%L)',
    v_team,v_event,ordered[2:9]),'PT409');
  perform pg_temp.expect_error(format('select public.reorder_field_chat_rooms(%L,%L,%L)',
    v_team,v_event,ordered || general),'22023');

  -- Granting main chat expands only cross-day access, never the day roster.
  foreach granted in array array[false,true] loop
    if granted then
      perform pg_temp.set_actor(v_owner);
      perform public.set_field_chat_main_grant(v_team,v_event,v_first,true,v_owner);
    end if;
    perform pg_temp.set_actor(v_first);
    perform pg_temp.deny_management(v_team,v_event,daily);
    res := public.list_event_field_chat_rooms(v_team,v_event,true);
    assert res -> 'eventDays' = jsonb_build_array(v_day1) and res -> 'hallOptions' = '[]'::jsonb
      and res ->> 'canManage' = 'false';
    rooms := public.list_field_chat_rooms(v_team,v_event,v_day1) -> 'rooms';
    assert jsonb_array_length(rooms) = (case when granted then 7 else 4 end)
      and jsonb_array_length(res -> 'rooms') = jsonb_array_length(rooms);
    perform pg_temp.expect_error(format('select public.list_field_chat_rooms(%L,%L,%L)',v_team,v_event,v_day2),'42501');
    foreach rid in array array[v_main,v_room1,v_room2,general,daily,hall_room,hall_day1,hall_day2] loop
      path := paths ->> rid::text;
      if rid in (v_room2,hall_day2) or (not granted and rid in (v_main,general,hall_room)) then
        assert not (res -> 'rooms' @> jsonb_build_array(jsonb_build_object('id',rid)));
        assert not (rooms @> jsonb_build_array(jsonb_build_object('id',rid)));
        perform pg_temp.deny_room(v_team,v_event,rid,v_first,path);
      else
        assert res -> 'rooms' @> jsonb_build_array(jsonb_build_object('id',rid));
        assert rooms @> jsonb_build_array(jsonb_build_object('id',rid));
        assert private.can_access_field_chat_image(path,false);
        assert public.media_authorize_reads('stallrun-field-chat',array[path]) -> 'fallbackPaths' = jsonb_build_array(path);
        assert exists (select 1 from public.field_chat_messages where room_id = rid);
        assert jsonb_array_length(public.list_field_chat_room_members(v_team,v_event,rid)) >= 2;
        assert public.list_field_chat_room_halls(v_team,v_event,rid) #>> '{0,id}' = v_hall::text;
        first_msg := public.list_field_chat_room_messages(v_team,v_event,rid);
        assert first_msg #>> '{0,body}' = 'First';
        if rid = hall_room then
          assert first_msg #>> '{2,taskRestricted}' = 'true'
            and first_msg #>> '{2,taskId}' is null and first_msg #>> '{2,taskLabel}' is null;
        end if;
        perform public.send_field_chat_room_message(v_team,v_event,rid,gen_random_uuid(),v_first,
          'message','Allowed',null,'{}','{}',false,null);
      end if;
    end loop;
  end loop;

  perform pg_temp.set_actor(v_runner);
  perform pg_temp.deny_management(v_team,v_event,hall_day1);
  perform pg_temp.set_actor(v_outsider);
  perform pg_temp.deny_management(v_team,v_event,hall_day1);
  perform pg_temp.expect_error(format('select public.list_event_field_chat_rooms(%L,%L)',v_team,v_event),'42501');
  reset role;
  perform pg_temp.set_actor(null);
  set local role anon;
  perform pg_temp.deny_management(v_team,v_event,hall_day1);
  perform pg_temp.expect_error(format('select public.list_event_field_chat_rooms(%L,%L)',v_team,v_event),'42501');
  reset role;

  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  rooms := public.list_customer_portal_links(v_team,v_event) -> 'chatRooms';
  assert rooms @> jsonb_build_array(jsonb_build_object('id',hall_room,'hallName','East 1','scope','hall'));
  res := public.create_customer_portal_link(v_team,v_event,gen_random_uuid(),null,'D4 Guest','editable');
  token := res ->> 'token';
  perform public.set_customer_portal_chat_permissions(v_team,v_event,gen_random_uuid(),
    (res #>> '{link,linkId}')::uuid,1,jsonb_build_array(
      jsonb_build_object('roomId',hall_room,'permission','write'),
      jsonb_build_object('roomId',hall_day1,'permission','write')));
  reset role;
  perform pg_temp.set_actor(null);
  set local role anon;
  rooms := public.customer_portal_snapshot(token) #> '{portal,chatRooms}';
  assert jsonb_array_length(rooms) = 2 and rooms #>> '{0,roomId}' = hall_day1::text
    and rooms #>> '{1,roomId}' = hall_room::text and rooms #>> '{1,sortOrder}' = '1';
  foreach rid in array array[hall_room,hall_day1] loop
    assert rooms @> jsonb_build_array(jsonb_build_object('roomId',rid,'label','East 1',
      'hallId',v_hall,'hallName','East 1','canSend',true));
    perform public.customer_portal_send_chat_message(token,gen_random_uuid(),rid,'Portal post');
    assert public.customer_portal_list_chat_messages(token,rid) @> '[{"body":"Portal post"}]'::jsonb;
  end loop;
  reset role;

  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  res := public.update_field_chat_room(v_team,v_event,hall_day1,p_archived=>true);
  assert res ->> 'archivedAt' is not null;
  perform pg_temp.deny_room(v_team,v_event,hall_day1,v_owner,paths ->> hall_day1::text);
  assert not (public.list_field_chat_rooms(v_team,v_event,v_day1) -> 'rooms'
    @> jsonb_build_array(jsonb_build_object('id',hall_day1)));
  assert not (public.list_event_field_chat_rooms(v_team,v_event,false) -> 'rooms'
    @> jsonb_build_array(jsonb_build_object('id',hall_day1)));
  rooms := public.list_event_field_chat_rooms(v_team,v_event,true) -> 'rooms';
  assert rooms -> -1 @> jsonb_build_object('id',hall_day1,'messageCount',5);
  perform pg_temp.set_actor(v_runner);
  assert not (public.list_event_field_chat_rooms(v_team,v_event,true) -> 'rooms'
    @> jsonb_build_array(jsonb_build_object('id',hall_day1)));
  reset role;
  assert (select count(*) from public.field_chat_messages where room_id = hall_day1) = 5;
  perform pg_temp.set_actor(null);
  set local role anon;
  rooms := public.customer_portal_snapshot(token) #> '{portal,chatRooms}';
  assert jsonb_array_length(rooms) = 1 and rooms #>> '{0,roomId}' = hall_room::text;
  perform pg_temp.expect_error(format('select public.customer_portal_list_chat_messages(%L,%L)',token,hall_day1),'42501');
  perform pg_temp.expect_error(format(
    'select public.customer_portal_send_chat_message(%L,gen_random_uuid(),%L,''Archived'')',token,hall_day1),'42501');
  reset role;

  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  replacement := (public.create_field_chat_room(v_team,v_event,null,v_hall,v_day1) ->> 'id')::uuid;
  assert replacement <> hall_day1;
  perform pg_temp.expect_error(format('select public.update_field_chat_room(%L,%L,%L,p_archived=>false)',
    v_team,v_event,hall_day1),'23505');
  perform public.update_field_chat_room(v_team,v_event,replacement,p_archived=>true);
  perform public.update_field_chat_room(v_team,v_event,hall_day1,p_archived=>false);
  res := public.list_field_chat_room_messages(v_team,v_event,hall_day1);
  assert jsonb_array_length(res) = 5 and res #>> '{0,body}' = 'First' and res #>> '{4,body}' = 'Portal post';
  assert private.can_access_field_chat_image(paths ->> hall_day1::text,false);
  -- Neither legacy venue RPC may select an archived predecessor.
  perform public.update_field_chat_room(v_team,v_event,v_venue_room,p_archived=>true);
  rid := public.create_named_field_chat_venue_room(v_team,v_event,v_day1,v_venue,'New gate',v_owner);
  assert rid <> v_venue_room and public.create_field_chat_venue_room(v_team,v_event,v_day1,v_venue,v_owner) = rid;
  perform pg_temp.expect_error(format('select public.update_field_chat_room(%L,%L,%L,p_archived=>false)',
    v_team,v_event,v_venue_room),'23505');
  perform public.update_field_chat_room(v_team,v_event,rid,p_archived=>true);
  reset role;

  -- Fill the remaining active slots without relying on a fixed default room count.
  insert into private.field_chat_rooms(team_id,event_id,kind,custom_name)
    select v_team,v_event,'custom','Capacity ' || n
    from generate_series(1,100 - (select count(*)::integer from private.field_chat_rooms
      where (team_id,event_id) = (v_team,v_event) and archived_at is null)) n;
  set local role authenticated;
  perform pg_temp.expect_error(format('select public.create_field_chat_room(%L,%L,''Over cap'')',
    v_team,v_event),'23514');
  perform pg_temp.expect_error(format('select public.update_field_chat_room(%L,%L,%L,p_archived=>false)',
    v_team,v_event,v_venue_room),'23514');
  reset role;

  -- Optimistic concurrency on update_field_chat_room rejects stale updatedAt with PT409.
  set local role authenticated;
  res := public.update_field_chat_room(v_team,v_event,hall_day1,p_name=>'East 1 Synced');
  perform pg_temp.expect_error(format(
    'select public.update_field_chat_room(%L,%L,%L,p_name=>''Stale Overwrite'',p_expected_updated_at=>%L)',
    v_team,v_event,hall_day1,'2020-01-01T00:00:00Z'),'PT409');
  res := public.update_field_chat_room(v_team,v_event,hall_day1,p_name=>'',
    p_expected_updated_at=>(res ->> 'updatedAt')::timestamptz);
  assert res ->> 'label' = 'East 1';
  reset role;

  -- A nameless room cannot be created or unbound manually; deleting its hall preserves
  -- a fallback name and deterministically disambiguates collisions with unbound rooms.
  begin
    insert into private.field_chat_rooms(team_id,event_id,kind) values (v_team,v_other_event,'custom');
    raise exception 'Nameless general room accepted';
  exception when check_violation then null; end;
  insert into public.event_days(team_id,event_id,day)
    values (v_team,v_other_event,v_day1)
    on conflict do nothing;
  insert into private.field_chat_rooms(team_id,event_id,kind,event_day,custom_name)
    values (v_team,v_other_event,'custom',v_day1,'Collision Hall');
  insert into private.field_chat_rooms(team_id,event_id,kind,hall_id,event_day,custom_name)
    values (v_team,v_other_event,'custom',v_unrelated,v_day1,'Collision Hall') returning id into rid;
  insert into private.field_chat_rooms(team_id,event_id,kind,hall_id)
    values (v_team,v_other_event,'custom',v_unrelated) returning id into replacement;
  begin
    update private.field_chat_rooms set hall_id = null where id = replacement;
    raise exception 'Direct unbinding left a nameless room';
  exception when check_violation then null; end;
  delete from private.event_map_halls where (team_id,event_id,hall_id) = (v_team,v_other_event,v_unrelated);
  delete from public.halls where (team_id,id) = (v_team,v_unrelated);
  assert exists (select 1 from private.field_chat_rooms r where r.id = rid and r.hall_id is null
    and r.custom_name = 'Collision Hall（原展厅）');
  assert exists (select 1 from private.field_chat_rooms r where r.id = replacement and r.hall_id is null
    and r.custom_name is not null and char_length(r.custom_name) > 0);
  insert into public.event_members(team_id,event_id,user_id,role,status)
    values (v_team,v_other_event,v_owner,'owner','active')
    on conflict do nothing;
  perform pg_temp.set_actor(v_owner);
  set local role authenticated;
  res := public.update_field_chat_room(v_team,v_other_event,replacement,p_archived=>true);
  assert res ->> 'archivedAt' is not null;
  res := public.update_field_chat_room(v_team,v_other_event,replacement,p_archived=>false);
  assert res ->> 'archivedAt' is null;
  reset role;
end;
$verify$;

select 'v060_d4_hall_chat_rooms_verified' as verification;
rollback;
