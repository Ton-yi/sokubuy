-- Check the chat booth directory with a joined booth, empty booths and day-only access.
begin;

do $$
declare
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_owner uuid:=gen_random_uuid(); v_day_member uuid:=gen_random_uuid(); v_stranger uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid(); v_map1 uuid:=gen_random_uuid(); v_map2 uuid:=gen_random_uuid();
  v_joined uuid:=gen_random_uuid(); v_a uuid:=gen_random_uuid(); v_b uuid:=gen_random_uuid();
  v_empty1 uuid:=gen_random_uuid(); v_empty2 uuid:=gen_random_uuid();
  v_start uuid;
  v_day1 date:='2099-12-20'; v_day2 date:='2099-12-22';
  v_geometry constant jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_left constant jsonb:='{"x":0.1,"y":0.1,"width":0.05,"height":0.1}';
  v_right constant jsonb:='{"x":0.15,"y":0.1,"width":0.05,"height":0.1}';
  v_cells constant jsonb:='[{"id":"cell-A1","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},{"id":"cell-A2","prefix":"A","number":2,"split":"single","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}]';
  v_units jsonb;
  v_catalog jsonb;
begin
  if has_function_privilege('anon','public.list_field_chat_booths(uuid,uuid,uuid)','EXECUTE') then
    raise exception 'Anonymous viewers could execute the booth directory.';
  end if;

  insert into auth.users(id) values(v_owner),(v_day_member),(v_stranger);
  insert into public.teams(id,name,created_by) values(v_team,'Booth directory verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_day_member,'member','Day guest','event_guest'),
    (v_team,v_stranger,'member','Not participating','member');
  insert into public.events(id,team_id,name,membership_mode) values(v_event,v_team,'Booth directory verification','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_owner,'owner');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_day_member,v_day2);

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
  insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
    values(v_team,v_event,v_a,v_joined,'Circle name');
  v_start:=least(v_a,v_empty1,v_empty2);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_catalog:=public.list_field_chat_booths(v_team,v_event);
  if jsonb_array_length(v_catalog->'booths')<>3 or v_catalog->'next' is distinct from 'null'::jsonb
    or not (v_catalog->'booths' @> jsonb_build_array(jsonb_build_object('code','A-01ab','mapId',v_map1,
      'eventDay',v_day1,'hallName','Event hall','name','Circle name','aliases',jsonb_build_array('A-01a','A-01b'))))
    or not (v_catalog->'booths' @> jsonb_build_array(jsonb_build_object('code','A-02','mapId',v_map1,'eventDay',v_day1),
      jsonb_build_object('code','A-02','mapId',v_map2,'eventDay',v_day2)))
    or exists(select 1 from jsonb_array_elements(v_catalog->'booths') booth
      where booth-array['code','mapId','eventDay','hallName','name','aliases']<>'{}'::jsonb) then
    raise exception 'The directory lost mapped booths, join aliases or leaked non-directory fields.';
  end if;
  if (select jsonb_array_length(public.list_field_chat_booths(v_team,v_event,v_start)->'booths'))<>2 then
    raise exception 'The booth directory did not advance beyond the cursor.';
  end if;

  perform set_config('request.jwt.claim.sub',v_day_member::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_day_member,'role','authenticated','is_anonymous',false)::text,true);
  v_catalog:=public.list_field_chat_booths(v_team,v_event);
  if jsonb_array_length(v_catalog->'booths')<>1 or (v_catalog #>> '{booths,0,mapId}') is distinct from v_map2::text then
    raise exception 'The booth directory exposed a date outside the account scope.';
  end if;

  perform set_config('request.jwt.claim.sub',v_stranger::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_stranger,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.list_field_chat_booths(v_team,v_event);
    raise exception 'A nonparticipating team member could read the booth directory.';
  exception when insufficient_privilege then null; end;
  reset role;
end $$;

select 'Chat booth directory includes empty and joined booths with day-scoped access.' as verification;
rollback;
