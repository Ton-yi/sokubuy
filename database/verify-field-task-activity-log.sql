-- Verify chronological pagination and source/destination data isolation.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_first uuid:=gen_random_uuid(); v_second uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid();
  v_map uuid:=gen_random_uuid(); v_booth uuid:=gen_random_uuid();
  v_request uuid:=gen_random_uuid(); v_task uuid:=gen_random_uuid(); v_other_request uuid:=gen_random_uuid();
  v_other_task uuid:=gen_random_uuid(); v_op uuid; v_revision bigint; v_log jsonb; v_item jsonb;
  v_day1 date:='2031-06-01'; v_day2 date:='2031-06-05';
  v_geometry constant jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_started timestamptz:=clock_timestamp();
begin
  insert into auth.users(id) values(v_owner),(v_first),(v_second);
  insert into public.teams(id,name,created_by) values(v_team,'Log verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_first,'member','First runner','event_guest'),
    (v_team,v_second,'member','Second runner','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Log event');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_first,v_day1),(v_team,v_event,v_second,v_day2);
  insert into private.event_day_visibility(team_id,event_id,user_id,all_days,days) values(v_team,v_event,v_first,true,'{}');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,event_day,name)
    values(v_map,v_team,v_event,v_hall,v_version,v_day1,'First day');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_event,v_map,'one','A-01',v_geometry);
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
    values(v_request,v_team,v_event,repeat('a',64),'A-01','Moving item',2,v_booth),
      (v_other_request,v_team,v_event,repeat('b',64),'A-01','First day item',1,v_booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id) values
    (v_task,v_team,v_event,v_request,v_booth),(v_other_task,v_team,v_event,v_other_request,v_booth);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  perform public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','record','taskId',v_task,'version','1','quantity',1,'unitPriceMinor',300,
      'resultStatus','partial','note','Private purchase note'));
  reset role;

  update public.booth_tasks set field_location_day=v_day2,field_location_code='B-SECRET' where id=v_task;
  v_op:=gen_random_uuid();
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(v_team,v_event,v_op,'field_task_relocate',jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task,
      'eventDay',v_day1,'fromBoothCode','A-01','toEventDay',v_day2,'toBoothCode','B-SECRET',
      'beforeImageCount',0,'afterImageCount',2))) returning revision into v_revision;
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(v_team,v_event,v_op,v_first,'field_task_relocate',repeat('c',64),'accepted',v_revision,'{}');

  v_op:=gen_random_uuid();
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(v_team,v_event,v_op,'field_comment_add',jsonb_build_array(jsonb_build_object('entity','task_comment','entityId',gen_random_uuid(),
      'taskId',v_task,'eventDay',v_day2,'body','Never expose comment text'))) returning revision into v_revision;
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(v_team,v_event,v_op,v_second,'field_comment_add',repeat('d',64),'accepted',v_revision,'{}');

  v_op:=gen_random_uuid();
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(v_team,v_event,v_op,'unknown_event',jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_other_task,
      'eventDay',v_day1,'body','Never expose unknown event'))) returning revision into v_revision;
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(v_team,v_event,v_op,v_first,'unknown_event',repeat('e',64),'accepted',v_revision,'{}');

  perform set_config('request.jwt.claim.sub',v_first::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_first,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_log:=public.list_field_task_activity(v_team,v_event,null,null,null,1);
  v_item:=v_log->'entries'->0->'tasks'->0;
  if v_log->'entries'->0->>'actorName' is distinct from 'First runner'
    or (v_log->'entries'->0->>'occurredAt')::timestamptz not between v_started and clock_timestamp()
    or v_item->>'boothCode' is distinct from 'A-01' or v_item ?| array['toBoothCode','toEventDay','taskId']
    or v_log->>'nextBefore' is null then raise exception 'Source log leaked destination or lost the move.'; end if;
  v_log:=public.list_field_task_activity(v_team,v_event,null,null,v_log->>'nextBefore',1);
  v_item:=v_log->'entries'->0->'tasks'->0;
  if jsonb_array_length(v_log->'entries')<>1 or v_log->'entries'->0->>'kind' is distinct from 'purchase'
    or jsonb_array_length(v_log->'entries'->0->'tasks')<>1
    or v_item->>'eventDay' is distinct from v_day1::text or v_item->>'resultStatus' is distinct from 'partial'
    or v_item->>'quantity' is distinct from '1' or v_item ? 'taskId' or v_log->>'nextBefore' is not null
    or v_log::text like '%Private purchase note%' then raise exception 'Purchase history moved dates or pagination failed.'; end if;
  if jsonb_array_length(public.list_field_task_activity(v_team,v_event,null,'comment')->'entries')<>0 then
    raise exception 'Day-only user read a comment from the other day.';
  end if;
  v_log:=public.list_field_task_activity(v_team,v_event,null,'images');
  if jsonb_array_length(v_log->'entries')<>1 or v_log->'entries'->0->'tasks'->0->>'imageCount' is distinct from '2' then
    raise exception 'Combined location and image changes were not included in the image filter.';
  end if;
  begin
    perform public.list_field_task_activity(v_team,v_event,v_day2);
    raise exception 'Roster visibility granted operation history.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_second::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_second,'role','authenticated','is_anonymous',false)::text,true);
  v_log:=public.list_field_task_activity(v_team,v_event,v_day2);
  v_item:=v_log->'entries'->1->'tasks'->0;
  if jsonb_array_length(v_log->'entries')<>2 or v_log->'entries'->0->>'kind' is distinct from 'comment'
    or v_item->>'taskId' is distinct from v_task::text or v_item->>'toBoothCode' is distinct from 'B-SECRET'
    or v_item ? 'boothCode' or v_log::text like '%Never expose%' then
    raise exception 'Destination log leaked source details or failed to show the arrival.';
  end if;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_log:=public.list_field_task_activity(v_team,v_event,null,'location');
  v_item:=v_log->'entries'->0->'tasks'->0;
  if jsonb_array_length(v_log->'entries')<>1 or v_item->>'boothCode' is distinct from 'A-01'
    or v_item->>'toBoothCode' is distinct from 'B-SECRET' or v_item->>'taskId' is distinct from v_task::text then
    raise exception 'All-days users lost the source or destination details.';
  end if;
  perform public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','mark','taskId',v_other_task,'version','1','mark','partial'));
  perform public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','mark','taskId',v_other_task,'version','2','mark',null));
  v_log:=public.list_field_task_activity(v_team,v_event,null,'mark');
  if v_log->'entries'->0->'tasks'->0->>'markCleared' is distinct from 'true'
    or v_log->'entries'->1->'tasks'->0->>'resultStatus' is distinct from 'partial' then
    raise exception 'Provisional purchase changes did not show their recorded result.';
  end if;
  reset role;
end;
$$;

select 'Task activity log: chronological pagination, type filters, immutable source dates, scoped move details, and private bodies passed.' as verification;
rollback;
