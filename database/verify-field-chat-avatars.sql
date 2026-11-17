-- Verify room-scoped avatar discovery and authenticated Storage reads.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_author uuid:=gen_random_uuid(); v_reader uuid:=gen_random_uuid(); v_other_day uuid:=gen_random_uuid();
  v_silent uuid:=gen_random_uuid(); v_outsider uuid:=gen_random_uuid();
  v_day1 date:='2099-11-19'; v_day2 date:='2099-11-20'; v_room uuid;
  v_path text:=v_author::text||'/'||gen_random_uuid()::text||'.png';
  v_old text:=v_author::text||'/'||gen_random_uuid()::text||'.png';
  v_silent_path text:=v_silent::text||'/'||gen_random_uuid()::text||'.png';
  v_count integer;
begin
  if has_function_privilege('anon','public.list_field_chat_author_avatars(uuid,uuid,uuid,uuid[])','EXECUTE')
    or has_function_privilege('authenticated','private.current_field_chat_avatar_path(uuid)','EXECUTE') then
    raise exception 'Raw avatar metadata is exposed.';
  end if;

  insert into auth.users(id,raw_user_meta_data) values
    (v_author,jsonb_build_object('avatar_storage_path',v_path)),
    (v_reader,'{}'),(v_other_day,'{}'),(v_silent,jsonb_build_object('avatar_storage_path',v_silent_path)),(v_outsider,'{}');
  insert into public.teams(id,name,created_by) values(v_team,'Avatar verification',v_author);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_author,'owner','Sender','member'),(v_team,v_reader,'member','Reader','event_guest'),
    (v_team,v_other_day,'member','Other day','event_guest'),(v_team,v_silent,'member','No chat','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(v_event,v_team,'Avatar verification','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_author,'owner');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_reader,v_day1),(v_team,v_event,v_other_day,v_day2),(v_team,v_event,v_silent,v_day1);
  select id into strict v_room from private.field_chat_rooms where (team_id,event_id,kind,event_day)=(v_team,v_event,'day',v_day1);
  insert into storage.objects(bucket_id,name,owner_id) values
    ('stallrun-account-avatars',v_path,v_author::text),('stallrun-account-avatars',v_old,v_author::text),
    ('stallrun-account-avatars',v_silent_path,v_silent::text);

  perform set_config('request.jwt.claim.sub',v_author::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_author,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  perform public.send_field_chat_room_message(v_team,v_event,v_room,gen_random_uuid(),v_author,'message','Avatar fixture',null,'{}','{}',false,null);

  perform set_config('request.jwt.claim.sub',v_reader::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_reader,'role','authenticated','is_anonymous',false)::text,true);
  if public.list_field_chat_author_avatars(v_team,v_event,v_room,array[v_silent,v_author,v_author])
    is distinct from jsonb_build_array(jsonb_build_object('authorId',v_author,'path',v_path)) then
    raise exception 'Avatar lookup did not return only the current avatar of this room author.';
  end if;
  select count(*) into v_count from storage.objects where bucket_id='stallrun-account-avatars'
    and name in (v_path,v_old,v_silent_path);
  if v_count<>1 or not exists(select 1 from storage.objects where bucket_id='stallrun-account-avatars' and name=v_path) then
    raise exception 'Same-day chat readers could not read exactly the current avatar.';
  end if;
  begin
    delete from storage.objects where bucket_id='stallrun-account-avatars' and name=v_path;
    get diagnostics v_count=row_count;
    if v_count<>0 then raise exception 'A chat reader could delete another account photo.'; end if;
  exception when insufficient_privilege then
    -- Hosted Storage rejects direct SQL deletion before evaluating row policies.
    null;
  end;
  begin
    perform public.list_field_chat_author_avatars(v_team,v_event,v_room,array_fill(v_author,array[101]));
    raise exception 'An unbounded author batch is allowed.';
  exception when invalid_parameter_value then null; end;

  for v_count in 1..2 loop
    perform set_config('request.jwt.claim.sub',(case v_count when 1 then v_other_day else v_outsider end)::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',(case v_count when 1 then v_other_day else v_outsider end),
      'role','authenticated','is_anonymous',false)::text,true);
    if exists(select 1 from storage.objects where bucket_id='stallrun-account-avatars' and name=v_path) then
      raise exception 'An out-of-room account could read the avatar.';
    end if;
    begin
      perform public.list_field_chat_author_avatars(v_team,v_event,v_room,array[v_author]);
      raise exception 'An out-of-room account could discover the avatar path.';
    exception when insufficient_privilege then null; end;
  end loop;
  reset role;

  update auth.users set raw_user_meta_data=jsonb_build_object('avatar_storage_path',v_silent_path) where id=v_author;
  perform set_config('request.jwt.claim.sub',v_reader::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_reader,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  if public.list_field_chat_author_avatars(v_team,v_event,v_room,array[v_author]) is distinct from '[]'::jsonb
    or exists(select 1 from storage.objects where bucket_id='stallrun-account-avatars' and name in (v_path,v_silent_path)) then
    raise exception 'Older or forged avatar paths leaked across accounts.';
  end if;
  reset role;

  update auth.users set raw_user_meta_data=jsonb_build_object('avatar_storage_path',v_path) where id=v_author;
  update private.event_day_members set active=false where (team_id,event_id,user_id,day)=(v_team,v_event,v_reader,v_day1);
  set local role authenticated;
  if exists(select 1 from storage.objects where bucket_id='stallrun-account-avatars' and name=v_path) then
    raise exception 'Avatar access survived revocation of room access.';
  end if;
  reset role;
end $$;

select 'Chat avatars use private Storage and require an accessible room, an author message, and the current account-owned avatar.' as verification;
rollback;
