-- Hosted-compatible verification. All task, purchase and history fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.shared_purchase_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_previous uuid:=gen_random_uuid();
  v_buyer uuid:=gen_random_uuid();
  v_other_day uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_day date:='2099-04-20';
  v_day2 date:='2099-04-22';
  v_map uuid;
  v_booth uuid;
  v_shared uuid;
  v_legacy uuid;
  v_claim uuid:=gen_random_uuid();
  v_record uuid:=gen_random_uuid();
  v_purchase uuid;
  v_correction uuid;
  v_revision bigint;
  v_command jsonb;
  v_claim_command jsonb;
  v_receipt jsonb;
  v_task jsonb;
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_add constant jsonb:='{"type":"add","itemName":"Shared fixture","customerName":"Customer","quantity":2,"unitPriceMinor":500,"note":""}';
begin
  if has_function_privilege('anon','public.field_command(uuid,uuid,uuid,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','private.field_command(uuid,uuid,uuid,jsonb)','EXECUTE')
    or has_function_privilege('service_role','private.field_command(uuid,uuid,uuid,jsonb)','EXECUTE') then
    raise exception 'The shared command boundary is not enforced.';
  end if;

  insert into auth.users(id) values(v_owner),(v_previous),(v_buyer),(v_other_day);
  insert into public.teams(id,name,created_by) values(v_team,'Shared purchase verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),
    (v_team,v_previous,'member','Earlier runner','event_guest'),
    (v_team,v_buyer,'member','Current buyer','event_guest'),
    (v_team,v_other_day,'member','Different day','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Shared purchase');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Hall');

  set local role authenticated;
  perform pg_temp.shared_purchase_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day2],0);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_hall,gen_random_uuid(),v_day);
  v_map:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'Hall','Map',v_cells,v_rules,v_day)->>'id')::uuid;
  select id into strict v_booth from public.event_booths where event_map_id=v_map;
  v_legacy:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object(
    'boothId',v_booth,'itemName','Historical task'))->>'taskId')::uuid;
  reset role;

  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_previous,v_day),(v_team,v_event,v_buyer,v_day),(v_team,v_event,v_other_day,v_day2);
  -- Seed the same stored facts an old accepted claim left in the database.
  v_claim_command:=jsonb_build_object('type','claim','items',jsonb_build_array(jsonb_build_object('taskId',v_legacy,'version','1')));
  update public.booth_tasks set assigned_to=v_previous,version=2 where id=v_legacy;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(v_team,v_event,v_claim,'field_claim',jsonb_build_array(jsonb_build_object(
      'entity','booth_task','entityId',v_legacy,'action','upsert'))) returning revision into v_revision;
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(v_team,v_event,v_claim,v_previous,'field_claim',encode(sha256(convert_to(v_claim_command::text,'UTF8')),'hex'),
      'accepted',v_revision,jsonb_build_object('revision',v_revision::text));

  set local role authenticated;
  perform pg_temp.shared_purchase_actor(v_previous);
  begin
    perform public.field_command(v_team,v_event,v_claim,v_claim_command);
    raise exception 'The public command replayed a retired claim.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),
      jsonb_build_object('type','handoff','taskId',v_legacy,'version','2','assigneeId',v_buyer));
    raise exception 'The public command accepted a retired handoff.';
  exception when invalid_parameter_value then null; end;

  perform pg_temp.shared_purchase_actor(v_buyer);
  v_shared:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth))->>'taskId')::uuid;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','claim',
      'items',jsonb_build_array(jsonb_build_object('taskId',v_shared,'version','1'))));
    raise exception 'The public command accepted a fresh claim.';
  exception when invalid_parameter_value then null; end;

  v_command:=jsonb_build_object('type','record','taskId',v_shared,'version','1','quantity',1,
    'unitPriceMinor',500,'note','','resultStatus','partial');
  perform pg_temp.shared_purchase_actor(v_other_day);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),v_command);
    raise exception 'A participant from a different day bought a task outside their scope.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.shared_purchase_actor(v_buyer);
  v_receipt:=public.field_command(v_team,v_event,v_record,v_command);
  v_purchase:=(v_receipt->>'purchaseId')::uuid;
  if public.field_command(v_team,v_event,v_record,v_command) is distinct from v_receipt then
    raise exception 'Shared purchase replay changed its accepted receipt.';
  end if;
  perform public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','mark','taskId',v_legacy,'version','2','mark','partial'));
  perform public.field_command(v_team,v_event,gen_random_uuid(),v_command||jsonb_build_object(
    'taskId',v_legacy,'version','3','quantity',2,'resultStatus','purchased'));
  select task.item into strict v_task from jsonb_array_elements(public.field_snapshot(v_team,v_event)->'tasks') task(item)
    where task.item->>'taskId'=v_legacy::text;
  if v_task->>'assignedTo' is not null or v_task->'assigneeIds' is distinct from '[]'::jsonb
    or v_task->'purchase'->>'recordedBy' is distinct from v_buyer::text
    or exists(select 1 from public.list_demand_tasks(v_team,v_event) demand where demand->>'assignedTo' is not null) then
    raise exception 'An old claim remained active or replaced the real buyer.';
  end if;
  if public.list_field_task_activity(v_team,v_event,v_day,'assignment',null,20)->'entries' @>
    jsonb_build_array(jsonb_build_object('command','field_claim','actorName','Earlier runner','kind','assignment')) is not true then
    raise exception 'The accepted historical claim is missing from the activity log.';
  end if;

  perform pg_temp.shared_purchase_actor(v_previous);
  v_correction:=(public.field_command(v_team,v_event,gen_random_uuid(),v_command||jsonb_build_object(
    'version','2','quantity',2,'resultStatus','purchased'))->>'purchaseId')::uuid;
  reset role;
  if not exists(select 1 from public.booth_tasks where id=v_shared and assigned_to is null and execution_status='done')
    or not exists(select 1 from public.booth_tasks where id=v_legacy and assigned_to=v_previous and execution_status='done')
    or not exists(select 1 from public.purchase_records where id=v_purchase and recorded_by=v_buyer)
    or not exists(select 1 from public.purchase_records where id=v_correction and supersedes_record_id=v_purchase and recorded_by=v_previous)
    or not exists(select 1 from public.operation_receipts where op_id=v_claim and actor_id=v_previous and command_type='field_claim') then
    raise exception 'Shared buying rewrote historic attribution or lost a purchase correction or receipt.';
  end if;
end $$;

select 'Retired claim commands, shared same-day buying, corrections, replay and historical attribution passed.' as verification;
rollback;
