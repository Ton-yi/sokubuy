-- Shared markers stay inside the published map and the acting participant's day.
begin;

do $$
declare
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_owner uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid(); v_stranger uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid();
  v_map1 uuid:=gen_random_uuid(); v_map2 uuid:=gen_random_uuid();
  v_left_booth uuid:=gen_random_uuid(); v_right_booth uuid:=gen_random_uuid();
  v_empty uuid:=gen_random_uuid(); v_other uuid:=gen_random_uuid();
  v_day1 date:='2099-12-20'; v_day2 date:='2099-12-22';
  v_geometry constant jsonb:='{"x":0.3,"y":0.1,"width":0.1,"height":0.1}';
  v_left constant jsonb:='{"x":0.1,"y":0.1,"width":0.05,"height":0.1}';
  v_right constant jsonb:='{"x":0.15,"y":0.1,"width":0.05,"height":0.1}';
  v_cells constant jsonb:='[{"id":"cell-A1","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},{"id":"cell-A2","prefix":"A","number":2,"split":"single","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}]';
  v_units jsonb;
  v_pins jsonb;
  v_repeat jsonb;
begin
  if has_function_privilege('anon','public.get_field_booth_marks(uuid,uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.set_field_booth_mark(uuid,uuid,uuid,uuid,uuid,boolean)','EXECUTE')
    or has_table_privilege('authenticated','private.field_booth_marks','SELECT,INSERT,UPDATE,DELETE') then
    raise exception 'Anonymous or direct private-table access to field marks was not revoked.';
  end if;

  insert into auth.users(id) values(v_owner),(v_runner),(v_stranger);
  insert into public.teams(id,name,created_by) values(v_team,'Booth marks verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_runner,'member','Day runner','event_guest'),
    (v_team,v_stranger,'member','Not participating','member');
  insert into public.events(id,team_id,name,membership_mode) values(v_event,v_team,'Booth marks verification','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_owner,'owner');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_runner,v_day1);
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
    (v_map1,v_team,v_event,v_hall,v_version,'Day 1',v_day1),(v_map2,v_team,v_event,v_hall,v_version,'Day 2',v_day2);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry) values
    (v_left_booth,v_team,v_event,v_map1,'cell-A1','a','A-01a',v_left),
    (v_right_booth,v_team,v_event,v_map1,'cell-A1','b','A-01b',v_right),
    (v_empty,v_team,v_event,v_map1,'cell-A2','','A-02',v_geometry),
    (v_other,v_team,v_event,v_map2,'cell-A2','','A-02',v_geometry);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_pins:=public.set_field_booth_mark(v_team,v_event,v_owner,v_map1,v_empty,true);
  v_repeat:=public.set_field_booth_mark(v_team,v_event,v_owner,v_map1,v_empty,true);
  if v_repeat is distinct from v_pins or jsonb_array_length(v_pins)<>1
    or not (v_pins @> jsonb_build_array(jsonb_build_object('boothId',v_empty,'userId',v_owner)))
    or (v_pins #>> '{0,markedAt}') is null then
    raise exception 'Empty booth marking was not recorded or idempotent.';
  end if;
  begin
    perform public.set_field_booth_mark(v_team,v_event,v_owner,v_map1,v_other,true);
    raise exception 'A booth on another map could be marked.';
  exception when invalid_parameter_value then null; end;
  perform public.set_field_booth_mark(v_team,v_event,v_owner,v_map1,v_left_booth,true);
  perform public.set_field_booth_mark(v_team,v_event,v_owner,v_map1,v_right_booth,true);
  reset role;
  insert into private.task_joined_booths(team_id,event_id,event_map_id,booth_a_id,booth_b_id)
    values(v_team,v_event,v_map1,v_left_booth,v_right_booth);

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_pins:=public.set_field_booth_mark(v_team,v_event,v_runner,v_map1,v_right_booth,true);
  if jsonb_array_length(v_pins)<>3 or (v_pins #>> '{0,boothId}') is distinct from v_left_booth::text
    or (v_pins #>> '{0,userId}') is distinct from v_runner::text
    or not (v_pins @> jsonb_build_array(jsonb_build_object('boothId',v_left_booth,'userId',v_owner))) then
    raise exception 'Joined marks split the booth, lost another participant, or sorted incorrectly.';
  end if;
  if public.set_field_booth_mark(v_team,v_event,v_runner,v_map1,v_left_booth,true) is distinct from v_pins then
    raise exception 'Joined halves did not resolve to one mark.';
  end if;
  begin
    perform public.get_field_booth_marks(v_team,v_event,v_runner,v_map2);
    raise exception 'Single-day runner could read another date.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_field_booth_mark(v_team,v_event,v_runner,v_map2,v_other,true);
    raise exception 'Single-day runner could mark another date.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_field_booth_mark(v_team,v_event,v_owner,v_map1,v_left_booth,false);
    raise exception 'Runner could clear another participant’s mark.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_stranger::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_stranger,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.get_field_booth_marks(v_team,v_event,v_stranger,v_map1);
    raise exception 'Nonparticipating teammate could read the marks.';
  exception when insufficient_privilege then null; end;
  reset role;

  update private.event_day_members set active=false where (team_id,event_id,user_id,day)=(v_team,v_event,v_runner,v_day1);
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_pins:=public.get_field_booth_marks(v_team,v_event,v_owner,v_map1);
  if jsonb_array_length(v_pins)<>2 or not (v_pins @> jsonb_build_array(jsonb_build_object('boothId',v_left_booth,'userId',v_owner))) then
    raise exception 'An inactive participant’s pin was visible.';
  end if;
  v_pins:=public.set_field_booth_mark(v_team,v_event,v_owner,v_map1,v_right_booth,false);
  if jsonb_array_length(v_pins)<>1 or (v_pins #>> '{0,boothId}') is distinct from v_empty::text then
    raise exception 'Clearing a joined booth did not remove both original marks.';
  end if;
  reset role;
  if not exists(select 1 from pg_constraint where conrelid='private.field_booth_marks'::regclass
    and confrelid='public.event_booths'::regclass and confdeltype='c') then
    raise exception 'Pins would obstruct removal of unmatched booths during map replacement.';
  end if;
end $$;

select 'Shared booth marks passed day permissions, idempotence, joined resolution and booth cleanup.' as verification;
rollback;
