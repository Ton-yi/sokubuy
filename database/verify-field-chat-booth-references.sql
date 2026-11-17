-- Verify booth references use the existing chat and task scope, then roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_owner uuid:=gen_random_uuid(); v_member uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid(); v_map uuid:=gen_random_uuid();
  v_booth uuid:=gen_random_uuid(); v_request uuid:=gen_random_uuid(); v_task uuid:=gen_random_uuid();
  v_day1 date:='2099-12-20'; v_day2 date:='2099-12-22';
  v_main uuid; v_day_room uuid; v_other_day_room uuid;
  v_legacy uuid:=gen_random_uuid(); v_message uuid:=gen_random_uuid(); v_daily_message uuid:=gen_random_uuid();
  v_cells constant jsonb:='[{"id":"cell-A1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
  v_units constant jsonb:='[{"id":"cell-A1:single","cellId":"cell-A1","prefix":"A","number":1,"suffix":"","code":"A-01","hitArea":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
  v_legacy_hash text; v_path text;
  v_quote jsonb; v_task_quote jsonb; v_row jsonb;
begin
  if has_function_privilege('anon','public.send_field_chat_room_message_with_booth(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[])','EXECUTE')
    or has_function_privilege('authenticated','private.write_field_chat_room_message(uuid,uuid,uuid,uuid,uuid,text,text,uuid,text[],uuid[],boolean,uuid,uuid[],boolean)','EXECUTE')
    or has_column_privilege('authenticated','public.field_chat_messages','booth_reference','SELECT') then
    raise exception 'Booth-reference permissions exceeded the authenticated chat RPC.';
  end if;

  insert into auth.users(id) values(v_owner),(v_member);
  insert into public.teams(id,name,created_by) values(v_team,'Booth reference verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_member,'member','Other date','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(v_event,v_team,'Booth reference verification','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_owner,'owner');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_member,v_day2);
  insert into private.field_chat_main_grants(team_id,event_id,user_id) values(v_team,v_event,v_member);
  select id into strict v_main from private.field_chat_rooms where (team_id,event_id,kind)=(v_team,v_event,'main');
  select id into strict v_day_room from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(v_team,v_event,'day',v_day1);
  select id into strict v_other_day_room from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(v_team,v_event,'day',v_day2);

  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Event venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Event hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Fixture template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',v_cells,v_units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
    values(v_map,v_team,v_event,v_hall,v_version,'Event map',v_day1);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_event,v_map,'cell-A1','A-01',v_units#>'{0,hitArea}');
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(v_request,v_team,v_event,repeat('b',64),'A-01','Precise product detail',1,v_booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
    values(v_task,v_team,v_event,v_request,v_booth);
  insert into private.activity_booth_circles(team_id,event_id,event_booth_id,booth_name)
    values(v_team,v_event,v_booth,'Circle name');
  v_path:=format('%s/%s/%s/%s/%s/1-%s.png',v_team,v_event,v_owner,v_day_room,v_daily_message,repeat('a',64));
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-field-chat',v_path,v_owner::text);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_task_quote:=public.send_field_chat_room_message(v_team,v_event,v_main,v_legacy,v_owner,'message','',v_task,'{}','{}',false,null);
  v_quote:=public.send_field_chat_room_message_with_booth(v_team,v_event,v_main,v_message,v_owner,'message','',v_task,'{}','{}',false,null,'{}');
  if v_task_quote->>'taskLabel' is distinct from 'A-01 · Precise product detail' or v_task_quote->>'referenceKind' is not null
    or v_quote->>'taskLabel' is distinct from 'A-01 · Circle name' or v_quote->>'referenceKind' is distinct from 'booth'
    or v_quote->>'taskId' is distinct from v_task::text or v_quote->>'taskRestricted' is distinct from 'false'
    or public.send_field_chat_room_message_with_booth(v_team,v_event,v_main,v_message,v_owner,'message','',v_task,'{}','{}',false,null,'{}')
      is distinct from v_quote then
    raise exception 'Booth and task quotes were mislabeled or not replayed exactly.';
  end if;
  begin
    perform public.send_field_chat_room_message(v_team,v_event,v_main,v_message,v_owner,'message','',v_task,'{}','{}',false,null);
    raise exception 'A booth operation could be replayed as a task quote.';
  exception when unique_violation then null; end;
  begin
    perform public.send_field_chat_room_message_with_booth(v_team,v_event,v_main,v_legacy,v_owner,'message','',v_task,'{}','{}',false,null,'{}');
    raise exception 'A task operation could be replayed as a booth quote.';
  exception when unique_violation then null; end;
  v_row:=public.send_field_chat_room_message_with_booth(v_team,v_event,v_day_room,v_daily_message,v_owner,'message','',v_task,
    array[v_path],'{}',false,null,array[v_hall]);
  if v_row->'images' is distinct from to_jsonb(array[v_path]) or v_row->'mentionLabels' is distinct from '["Event hall"]'::jsonb then
    raise exception 'Booth quotes did not retain scoped attachments and hall mentions.';
  end if;

  begin
    perform public.send_field_chat_room_message_with_booth(v_team,v_event,v_other_day_room,gen_random_uuid(),v_owner,'message','',v_task,'{}','{}',false,null,'{}');
    raise exception 'A booth quote crossed room dates.';
  exception when invalid_parameter_value then null; end;
  perform set_config('request.jwt.claim.sub',v_member::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_member,'role','authenticated','is_anonymous',false)::text,true);
  select item into strict v_row from jsonb_array_elements(public.list_field_chat_room_messages(v_team,v_event,v_main)) item
    where item->>'id'=v_message::text;
  if v_row->>'taskRestricted' is distinct from 'true' or v_row->>'taskId' is not null
    or v_row->>'taskLabel' is not null or v_row->>'referenceKind' is not null then
    raise exception 'An out-of-day reader saw details from a booth quote.';
  end if;
  begin
    perform public.send_field_chat_room_message_with_booth(v_team,v_event,v_main,gen_random_uuid(),v_member,'message','',v_task,'{}','{}',false,null,'{}');
    raise exception 'An out-of-day user could quote a booth in main chat.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.send_field_chat_room_message_with_booth(v_team,v_event,v_main,gen_random_uuid(),v_owner,'message','',v_task,'{}','{}',false,null,'{}');
    raise exception 'A booth quote could be attributed to another user.';
  exception when insufficient_privilege then null; end;
  reset role;

  select payload_hash into strict v_legacy_hash from public.field_chat_messages where id=v_legacy;
  if v_legacy_hash is distinct from encode(sha256(convert_to(
    jsonb_build_array('message'::text,''::text,v_task,array[]::text[],array[]::uuid[],false,null::uuid)::text,'UTF8')),'hex') then
    raise exception 'The existing task sender no longer used the historical operation hash.';
  end if;
end $$;

select 'Chat booth references preserve scoped labels, receipts, attachments, and day permissions.' as verification;
rollback;
