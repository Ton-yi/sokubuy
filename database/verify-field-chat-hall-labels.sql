-- Verify the public send/room history responses against the same historical data.
begin;
set local lock_timeout='5s';
set local statement_timeout='45s';

do $$
declare
  t uuid:=gen_random_uuid(); e uuid:=gen_random_uuid(); author_id uuid:=gen_random_uuid(); guest uuid:=gen_random_uuid();
  venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template_id uuid:=gen_random_uuid(); version_id uuid:=gen_random_uuid();
  map1 uuid:=gen_random_uuid(); main_room uuid; d1 date:='2099-07-11'; d2 date:='2099-07-12';
  legacy uuid:=gen_random_uuid(); marked uuid:=gen_random_uuid(); member_only uuid:=gen_random_uuid(); response jsonb;
  cells jsonb:='[{"id":"cell-A1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
  units jsonb:='[{"id":"cell-A1:single","cellId":"cell-A1","prefix":"A","number":1,"suffix":"","code":"A-01","hitArea":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]';
begin
  insert into auth.users(id) values(author_id),(guest);
  insert into public.teams(id,name,created_by) values(t,'Chat label check',author_id);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (t,author_id,'owner','Author','member'),(t,guest,'member','East','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(e,t,'Chat label check','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(t,e,author_id,'owner');
  insert into public.event_days(team_id,event_id,day) values(t,e,d1),(t,e,d2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(t,e,guest,d2);
  insert into private.field_chat_main_grants(team_id,event_id,user_id) values(t,e,guest);
  select id into strict main_room from private.field_chat_rooms where (team_id,event_id,kind)=(t,e,'main');
  insert into public.venues(id,team_id,name) values(venue,t,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(hall,t,venue,'East');
  insert into public.map_templates(id,team_id,hall_id,name) values(template_id,t,hall,'Hall map');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(version_id,t,template_id,1,'published',cells,units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
    values(map1,t,e,hall,version_id,'First map',d1),(gen_random_uuid(),t,e,hall,version_id,'Second map',d2);

  perform set_config('request.jwt.claim.sub',author_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',author_id,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  response:=public.send_field_chat_room_message_with_halls(t,e,main_room,legacy,author_id,
    'message','@East hello',null,'{}',array[guest],false,array[hall]);
  if response->'hallMentionLabels' is distinct from '["East"]'::jsonb or response->'mentionLabels' is distinct from '["East","East"]'::jsonb then
    raise exception 'Hall names must be counted once across dates while retaining the same-name member.';
  end if;
  response:=public.send_field_chat_room_message(t,e,main_room,member_only,author_id,'message','@East hello',null,'{}',array[guest],false,null);
  if response->'hallMentionLabels' is distinct from '[]'::jsonb or response->'mentionLabels' is distinct from '["East"]'::jsonb then
    raise exception 'A plain member with a hall name was classified as a hall.';
  end if;
  response:=public.send_field_chat_room_message_with_mark(t,e,main_room,marked,author_id,
    'message','@East meet here',null,'{}','{}',false,null,array[hall],jsonb_build_array(jsonb_build_object('mapId',map1)));
  if response#>>'{marks,0,mapId}' is distinct from map1::text then raise exception 'The accessible map link was lost.'; end if;
  reset role;

  update public.halls set name='East renamed' where (team_id,id)=(t,hall);
  perform set_config('request.jwt.claim.sub',guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',guest,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  response:=public.list_field_chat_room_messages(t,e,main_room);
  if not response @> jsonb_build_array(
    jsonb_build_object('id',legacy,'mentioned',true,'mentionLabels',jsonb_build_array('East','East'),'hallMentionLabels',jsonb_build_array('East')),
    jsonb_build_object('id',member_only,'hallMentionLabels','[]'::jsonb)) then
    raise exception 'History lost the name at send time or the separate user notification.';
  end if;
  select item into strict response from jsonb_array_elements(response) item where item->>'id'=marked::text;
  if response->'hallMentionLabels' is distinct from '["East"]'::jsonb or response->'marks' is distinct from '[]'::jsonb
    or response->'mark' is distinct from 'null'::jsonb then raise exception 'Reading a hall label disclosed a restricted location.'; end if;
  reset role;
end $$;

select 'Chat hall labels remain distinct from member names across rename, dates, and restricted map history.' as verification;
rollback;
