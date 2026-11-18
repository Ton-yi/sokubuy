-- Verify shared comment history, exact cursor and day isolation, then roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.comment_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_writer uuid:=gen_random_uuid();
  v_reader uuid:=gen_random_uuid(); v_other_day uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_day1 date:='2026-12-20'; v_day2 date:='2026-12-22';
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid();
  v_map1 uuid:=gen_random_uuid(); v_map2 uuid:=gen_random_uuid(); v_booth1 uuid:=gen_random_uuid(); v_booth2 uuid:=gen_random_uuid();
  v_next_booth uuid:=gen_random_uuid(); v_next_task uuid; v_task1 uuid; v_task2 uuid;
  v_sibling uuid; v_comment1 uuid:=gen_random_uuid(); v_comment2 uuid:=gen_random_uuid(); v_rows jsonb;
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},{"id":"two","prefix":"A","number":2,"split":"single","geometry":{"x":0.4,"y":0.4,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_add constant jsonb:='{"type":"add","itemName":"Task comments fixture","customerName":"Customer","quantity":1,"unitPriceMinor":500,"note":""}';
begin
  insert into auth.users(id) values(v_owner),(v_writer),(v_reader),(v_other_day);
  insert into public.teams(id,name,created_by) values(v_team,'Task comment verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_writer,'member','Comment author','event_guest'),
    (v_team,v_reader,'member','Mentioned runner','event_guest'),(v_team,v_other_day,'member','Other day','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(v_event,v_team,'Two-day booth comments','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_owner,'owner');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East Hall');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Booth comments');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',v_cells,jsonb_build_array(
      jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_cells->0->'geometry'),
      jsonb_build_object('id','two:single','cellId','two','prefix','A','number',2,'suffix','','code','A-02','hitArea',v_cells->1->'geometry')
    ),v_rules,repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day) values
    (v_map1,v_team,v_event,v_hall,v_version,'Day one',v_day1),(v_map2,v_team,v_event,v_hall,v_version,'Day two',v_day2);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry) values
    (v_booth1,v_team,v_event,v_map1,'one','','A-01',v_cells->0->'geometry'),
    (v_next_booth,v_team,v_event,v_map1,'two','','A-02',v_cells->1->'geometry'),
    (v_booth2,v_team,v_event,v_map2,'one','','A-01',v_cells->0->'geometry');
  set local role authenticated;
  perform pg_temp.comment_actor(v_owner);
  v_task1:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1))->>'taskId')::uuid;
  v_task2:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2))->>'taskId')::uuid;
  v_sibling:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1,'customerName','Second customer'))->>'taskId')::uuid;
  v_next_task:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_next_booth))->>'taskId')::uuid;
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_writer,v_day1),(v_team,v_event,v_reader,v_day1),
    (v_team,v_event,v_other_day,v_day2);
  set local role authenticated;

  perform pg_temp.comment_actor(v_writer);
  perform public.write_field_task_comment(v_team,v_event,v_task1,v_comment1,v_writer,null,null,'first customer request','{}','{}',false,'{}');
  perform public.write_field_task_comment(v_team,v_event,v_sibling,v_comment2,v_writer,null,null,'second customer request','{}','{}',false,'{}');
  perform public.write_field_task_comment(v_team,v_event,v_next_task,gen_random_uuid(),v_writer,null,null,'next booth','{}','{}',false,'{}');
  perform pg_temp.comment_actor(v_reader);
  v_rows:=public.list_field_booth_comments(v_team,v_event,v_task1);
  if jsonb_array_length(v_rows)<>2 or not v_rows @> jsonb_build_array(
    jsonb_build_object('id',v_comment1,'taskId',v_task1), jsonb_build_object('id',v_comment2,'taskId',v_sibling)
  ) or v_rows is distinct from public.list_field_booth_comments(v_team,v_event,v_sibling) then
    raise exception 'Booth comments must be identical for both tasks.';
  end if;
  if public.list_field_booth_comments(v_team,v_event,v_task1,(v_rows#>>'{0,createdAt}')::timestamptz,(v_rows#>>'{0,id}')::uuid)
    is distinct from jsonb_build_array(v_rows->1) then
    raise exception 'Booth cursor must return the remaining comment exactly once.';
  end if;
  perform pg_temp.comment_actor(v_other_day);
  if public.list_field_booth_comments(v_team,v_event,v_task2)<>'[]'::jsonb then
    raise exception 'Day two leaked comments from another day.';
  end if;
  begin
    perform public.list_field_booth_comments(v_team,v_event,v_task1);
    raise exception 'An unauthorized day member read booth comments.';
  exception when insufficient_privilege then null; end;
  reset role;
end $$;

select 'Booth comment timelines merge existing tasks, preserve cursor order and isolate activity days.' as verification;
rollback;
