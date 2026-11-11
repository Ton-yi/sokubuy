-- Verify collaborative assignment, recipient de-duplication and unchanged purchase attribution.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.assignment_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_first uuid:=gen_random_uuid(); v_second uuid:=gen_random_uuid();
  v_buyer uuid:=gen_random_uuid(); v_other_day uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_day date:='2026-12-20'; v_day2 date:='2026-12-22';
  v_map uuid; v_booth uuid; v_task uuid;
  v_op uuid:=gen_random_uuid(); v_command jsonb; v_receipt jsonb; v_rows jsonb;
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_add constant jsonb:='{"type":"add","itemName":"Assignment fixture","customerName":"Customer","quantity":2,"unitPriceMinor":500,"note":""}';
begin
  if has_table_privilege('authenticated','private.field_task_assignments','SELECT')
    or has_function_privilege('anon','public.field_command(uuid,uuid,uuid,jsonb)','EXECUTE') then
    raise exception 'Task assignment internals are exposed.';
  end if;
  insert into auth.users(id) values(v_owner),(v_first),(v_second),(v_buyer),(v_other_day);
  insert into public.teams(id,name,created_by) values(v_team,'Assignment verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_first,'member','First assignee','event_guest'),
    (v_team,v_second,'member','Second assignee','event_guest'),(v_team,v_buyer,'member','Actual buyer','event_guest'),
    (v_team,v_other_day,'member','Different day','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two-day assignment');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Hall');
  set local role authenticated;
  perform pg_temp.assignment_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day2],0);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day);
  v_map:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'Hall','Map',v_cells,v_rules,v_day)->>'id')::uuid;
  select id into strict v_booth from public.event_booths where event_map_id=v_map;
  v_task:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth))->>'taskId')::uuid;
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_first,v_day),(v_team,v_event,v_second,v_day),(v_team,v_event,v_buyer,v_day),(v_team,v_event,v_other_day,v_day2);
  set local role authenticated;
  v_command:=jsonb_build_object('type','assign','taskId',v_task,'version','1','assigneeIds',array[v_first,v_second]);
  perform pg_temp.assignment_actor(v_first);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),v_command);
    raise exception 'A day runner assigned a task.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.assignment_actor(v_owner);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),v_command||jsonb_build_object('assigneeIds',array[v_other_day]));
    raise exception 'A task was assigned to a participant from a different day.';
  exception when insufficient_privilege then null; end;
  v_receipt:=public.field_command(v_team,v_event,v_op,v_command);
  if public.field_command(v_team,v_event,v_op,v_command) is distinct from v_receipt then
    raise exception 'Assignment retry did not replay.';
  end if;
  perform pg_temp.assignment_actor(v_buyer);
  v_rows:=public.field_snapshot(v_team,v_event)->'tasks';
  if not (v_rows->0->'assigneeIds') @> to_jsonb(array[v_first,v_second]) then
    raise exception 'Both assignees must appear in the shared snapshot.';
  end if;
  perform public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','mark','taskId',v_task,'version','2','mark','partial'));
  perform public.write_field_task_comment(v_team,v_event,v_task,gen_random_uuid(),v_buyer,null,null,
    '试读样本已售完','{}',array[v_first],false,'{}');
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','record','taskId',v_task,'version','3','quantity',2,'unitPriceMinor',500,'note','','resultStatus','purchased'));
  v_rows:=public.field_snapshot(v_team,v_event)->'tasks';
  if v_rows->0->'purchase'->>'recordedBy' is distinct from v_buyer::text
    or not (v_rows->0->'assigneeIds') @> to_jsonb(array[v_first,v_second]) then
    raise exception 'A purchase changed assignments or did not record the actual buyer.';
  end if;
  perform pg_temp.assignment_actor(v_first);
  v_rows:=public.list_field_task_notifications(v_team,v_event);
  if jsonb_array_length(v_rows)<>4 or v_rows->0->>'kind'<>'assignment'
    or v_rows->1->>'kind'<>'progress' or v_rows->2->>'kind'<>'mention' or v_rows->3->>'kind'<>'progress' then
    raise exception 'Assignment, mark, comment deduplication or completion notice missing. %',v_rows;
  end if;
  perform pg_temp.assignment_actor(v_second);
  v_rows:=public.list_field_task_notifications(v_team,v_event);
  if jsonb_array_length(v_rows)<>4 or v_rows->2->>'kind'<>'progress' then
    raise exception 'The second assignee missed a progress notice.';
  end if;
  perform pg_temp.assignment_actor(v_other_day);
  if public.list_field_task_notifications(v_team,v_event)<>'[]'::jsonb then
    raise exception 'Another day received a task notification.';
  end if;
  perform pg_temp.assignment_actor(v_owner);
  perform public.field_command(v_team,v_event,gen_random_uuid(),v_command||'{"version":"4","assigneeIds":[]}'::jsonb);
  if public.field_snapshot(v_team,v_event)->'tasks'->0->'assigneeIds'<>'[]'::jsonb then
    raise exception 'Clearing assignments did not make the task shared again.';
  end if;
end $$;

select 'Task assignments: multiple same-day recipients, shared buying, comments, deduplicated progress, manager permissions, and replay passed.' as verification;
rollback;
