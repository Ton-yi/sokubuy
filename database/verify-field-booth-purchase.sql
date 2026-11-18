-- Verify field receipts, allocation and final settlement together in a rollback-only fixture.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.booth_purchase_actor(p_actor uuid) returns void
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
  v_next_booth uuid:=gen_random_uuid(); v_task1 uuid; v_task2 uuid;
  v_sibling uuid;
  v_req_key text; v_old uuid; v_op uuid:=gen_random_uuid(); v_alloc_op uuid:=gen_random_uuid();
  v_input jsonb; v_receipt jsonb; v_snapshot jsonb; v_list jsonb; v_r jsonb; v_assign jsonb; v_formal jsonb; v_line jsonb; v_photo text; v_book jsonb; v_done_key text; v_result jsonb;
  v_unscheduled uuid:=gen_random_uuid(); v_unscheduled_map uuid:=gen_random_uuid(); v_unscheduled_booth uuid:=gen_random_uuid();
  v_unscheduled_one uuid; v_unscheduled_two uuid; v_earlier_revision text; v_undated_photo text;
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},{"id":"two","prefix":"A","number":2,"split":"single","geometry":{"x":0.4,"y":0.4,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_add constant jsonb:='{"type":"add","itemName":"Shared book","customerName":"Customer","quantity":1,"unitPriceMinor":500,"note":""}';
begin
  insert into auth.users(id) values(v_owner),(v_writer),(v_reader),(v_other_day);
  insert into public.teams(id,name,created_by) values(v_team,'Booth receipt verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_writer,'member','Buyer','event_guest'),
    (v_team,v_reader,'member','Reviewer','event_guest'),(v_team,v_other_day,'member','Other day','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(v_event,v_team,'Two-day booth purchases','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_owner,'owner');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East Hall');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Booth receipt');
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
  perform pg_temp.booth_purchase_actor(v_owner);
  v_task1:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1,'quantity',2))->>'taskId')::uuid;
  v_task2:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2))->>'taskId')::uuid;
  v_sibling:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1,'customerName','Second customer'))->>'taskId')::uuid;

  v_old:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1,'itemName','Earlier book'))->>'taskId')::uuid;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_old,'version','1','quantity',1,
    'unitPriceMinor',330,'note','previous field work','resultStatus','purchased'));
  reset role;
  select jsonb_build_array(item_name,max_unit_price_minor,coalesce(unit_label,'件'))::text into v_req_key from public.source_requests
    where id=(select source_request_id from public.booth_tasks where id=v_task1);
  select jsonb_build_array(item_name,max_unit_price_minor,coalesce(unit_label,'件'))::text into v_done_key from public.source_requests
    where id=(select source_request_id from public.booth_tasks where id=v_old);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_writer,v_day1),(v_team,v_event,v_reader,v_day1),(v_team,v_event,v_other_day,v_day2);
  insert into private.field_task_assignments(team_id,event_id,task_id,assignee_id) values(v_team,v_event,v_task1,v_reader);
  v_photo:=concat_ws('/',v_team,v_event,v_task1,v_writer::text||'-'||gen_random_uuid()::text);
  set local role authenticated;
  perform pg_temp.booth_purchase_actor(v_writer);
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-booth-notes',v_photo,v_writer::text);
  v_book:=jsonb_build_object('key',v_req_key,'quantity',2,'amountMinor',101);
  v_input:=jsonb_build_object('outcome','partial','note','two shared copies','amountMinor',101,'imagePaths',jsonb_build_array(v_photo),
    'products',jsonb_build_array(v_book),'lines',jsonb_build_array(jsonb_build_object('taskId',v_task1,'version','1','key',v_req_key),
    jsonb_build_object('taskId',v_sibling,'version','1','key',v_req_key)));

  begin
    perform public.record_field_booth_purchase(v_team,v_event,v_writer,gen_random_uuid(),v_task1,jsonb_set(v_input,'{lines,1,version}','"5"'));
    raise exception 'Stale sibling did not abort whole booth.';
  exception when serialization_failure then null; end;
  if (public.field_snapshot(v_team,v_event)->>'remainingCount')::int<>2 then raise exception 'Partial failure changed the booth.'; end if;
  v_receipt:=public.record_field_booth_purchase(v_team,v_event,v_writer,v_op,v_task1,v_input);
  if public.record_field_booth_purchase(v_team,v_event,v_writer,v_op,v_task1,v_input) is distinct from v_receipt
    or v_receipt->'purchaseIds'<>'[]'::jsonb then raise exception 'Ambiguous receipt fabricated purchase or replay failed.'; end if;
  begin
    perform public.record_field_booth_purchase(v_team,v_event,v_writer,v_op,v_task1,v_input||'{"note":"modified"}'::jsonb);
    raise exception 'Reused operation was accepted.';
  exception when unique_violation then null; end;
  v_snapshot:=public.field_snapshot(v_team,v_event);
  if not(v_snapshot @> '{"remainingCount":0,"knownTotalMinor":431,"totalMinor":431}'::jsonb) or not(v_snapshot->'tasks' @>
      jsonb_build_array(jsonb_build_object('taskId',v_task1,'executionStatus','done','resultStatus','not_recorded','purchase',null,
        'boothPurchase',jsonb_build_object('pendingAllocation',true,'unallocatedAmountMinor',101,'outcome','partial')),
        jsonb_build_object('taskId',v_old,'purchase',jsonb_build_object('note','previous field work','amountMinor',330)))) then
    raise exception 'Mixed previous records or unassigned totals incorrect: %',v_snapshot;
  end if;
  v_list:=public.list_field_booth_purchase_allocations(v_team,v_event,v_writer,v_day1,false);
  v_r:=v_list->0;
  if jsonb_array_length(v_list)<>1 or jsonb_array_length(v_r#>'{products,0,requests}')<>2
    or v_r#>>'{products,0,quantity}'<>'2' or public.list_field_booth_purchase_images(v_team,v_event,v_writer,array[v_sibling])<>jsonb_build_array(v_photo)
    then raise exception 'Allocation candidates or note images are incomplete: %',v_list; end if;
  if not exists(select 1 from storage.objects where name=v_photo and bucket_id='stallrun-booth-notes') then raise exception 'Committed note image not visible.'; end if;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task1,'version','2',
      'quantity',2,'unitPriceMinor',500,'note','legacy bypass','resultStatus','purchased'));
    raise exception 'Single-task write bypassed an unresolved purchase.';
  exception when check_violation then null; end;

  perform pg_temp.booth_purchase_actor(v_other_day);
  if public.list_field_booth_purchase_allocations(v_team,v_event,v_other_day,null,true)<>'[]'::jsonb
    or exists(select 1 from storage.objects where name=v_photo) then raise exception 'Other day could see pending receipt or photo.'; end if;
  begin
    perform public.record_field_booth_purchase(v_team,v_event,v_other_day,v_op,v_task1,v_input);
    raise exception 'Other day replayed field operation.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.booth_purchase_actor(v_owner);
  v_formal:=public.field_formal_settlement_report(v_team,v_event,v_day1);
  if not(v_formal->'days' @> jsonb_build_array(jsonb_build_object('day',v_day1,'blockers',jsonb_build_object('unrecorded',2)))) then
    raise exception 'Pending allocations absent from settlement blockers: %',v_formal; end if;
  begin
    perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','freeze','day',v_day1,'expectedRevision',v_formal->>'revision'));
    raise exception 'Unassigned product allowed settlement freeze.';
  exception when check_violation then null; end;

  perform pg_temp.booth_purchase_actor(v_reader);
  if not exists(select 1 from public.field_task_notifications n where n.operation_id=v_op and n.recipient_id=v_reader and n.task_id=v_task1)
    or not(public.list_field_task_activity(v_team,v_event,v_day1,'purchase')->'entries' @>
      '[{"command":"field_booth_purchase","kind":"purchase","taskCount":2}]'::jsonb) then
    raise exception 'Booth completion was absent from activity log or assignee notifications.'; end if;
  v_assign:=jsonb_build_object(v_task1,2,v_sibling,0);
  begin
    perform public.allocate_field_booth_purchase(v_team,v_event,v_reader,gen_random_uuid(),(v_r->>'id')::uuid,v_r->>'revision',jsonb_build_object(v_task1,0,v_sibling,1));
    raise exception 'Allocation accepted a mismatched total.';
  exception when invalid_parameter_value then null; end;
  v_result:=public.allocate_field_booth_purchase(v_team,v_event,v_reader,v_alloc_op,(v_r->>'id')::uuid,v_r->>'revision',v_assign);
  if public.allocate_field_booth_purchase(v_team,v_event,v_reader,v_alloc_op,(v_r->>'id')::uuid,v_r->>'revision',v_assign)<>v_result
    or public.list_field_booth_purchase_allocations(v_team,v_event,v_reader,v_day1,false)<>'[]'::jsonb then raise exception 'Allocation replay or cursor failed.'; end if;
  begin
    perform public.allocate_field_booth_purchase(v_team,v_event,v_reader,gen_random_uuid(),(v_r->>'id')::uuid,v_r->>'revision',v_assign);
    raise exception 'Stale allocation accepted.';
  exception when serialization_failure then null; end;
  v_snapshot:=public.field_snapshot(v_team,v_event);
  if not(v_snapshot->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',v_task1,'purchase',jsonb_build_object(
    'quantity',2,'unitPriceMinor',null,'amountMinor',101,'recordedBy',v_writer)),jsonb_build_object('taskId',v_sibling,'purchase',jsonb_build_object('quantity',0,'amountMinor',0)))) then
    raise exception 'Incorrect final entitlement, amount, or buyer: %',v_snapshot;
  end if;
  if not(public.list_field_task_activity(v_team,v_event,v_day1,'settlement')->'entries' @>
    '[{"command":"field_booth_allocate","kind":"settlement","taskCount":2}]'::jsonb) then raise exception 'Allocation missing from audit log.'; end if;
  -- Correcting a completed booth can suppress superseded, previously-known
  -- customer charges again. The note photo survives with the replacement receipt.
  v_input:=v_input||jsonb_build_object('imagePaths','[]'::jsonb,'amountMinor',431,'products',jsonb_build_array(v_book,
    jsonb_build_object('key',v_done_key,'quantity',1,'amountMinor',330)),
    'lines',(select jsonb_agg(jsonb_build_object('taskId',t->>'taskId','version',t->>'version','key',
      case when t->>'taskId'=v_old::text then v_done_key else v_req_key end)) from jsonb_array_elements(v_snapshot->'tasks') t));
  perform public.record_field_booth_purchase(v_team,v_event,v_reader,gen_random_uuid(),v_task1,v_input);
  v_snapshot:=public.field_snapshot(v_team,v_event);
  if not(v_snapshot->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',v_task1,'purchase',null))) or
     public.list_field_booth_purchase_images(v_team,v_event,v_reader,array[v_task1])<>jsonb_build_array(v_photo) then
    raise exception 'Old customer allocation leaked or correction dropped image.';
  end if;
  v_r:=public.list_field_booth_purchase_allocations(v_team,v_event,v_reader,v_day1,false)->0;
  perform public.allocate_field_booth_purchase(v_team,v_event,v_reader,gen_random_uuid(),(v_r->>'id')::uuid,v_r->>'revision',v_assign);
  v_snapshot:=public.field_snapshot(v_team,v_event);
  for v_line in select value from jsonb_array_elements(v_snapshot->'tasks') loop
    perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','confirm','taskId',v_line->>'taskId',
      'purchaseId',v_line#>>'{purchase,id}','reviewRevision',null));
  end loop;
  perform pg_temp.booth_purchase_actor(v_owner);
  v_formal:=public.field_formal_settlement_report(v_team,v_event,v_day1);
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','freeze','day',v_day1,'expectedRevision',v_formal->>'revision'));
  v_formal:=public.field_formal_settlement_report(v_team,v_event,v_day1);
  if v_formal#>>'{version,actualMinor}' is distinct from '431' then raise exception 'Frozen total lost indivisible yen: %',v_formal; end if;
  reset role;
  insert into public.events(id,team_id,name,membership_mode) values(v_unscheduled,v_team,'Initially undated','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_unscheduled,v_owner,'owner');
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name) values(v_unscheduled_map,v_team,v_unscheduled,v_hall,v_version,'Originally undated');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    values(v_unscheduled_booth,v_team,v_unscheduled,v_unscheduled_map,'one','','A-01',v_cells#>'{0,geometry}');
  set local role authenticated;
  perform pg_temp.booth_purchase_actor(v_owner);
  v_unscheduled_one:=(public.field_command(v_team,v_unscheduled,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_unscheduled_booth))->>'taskId')::uuid;
  v_unscheduled_two:=(public.field_command(v_team,v_unscheduled,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_unscheduled_booth,'customerName','Second customer'))->>'taskId')::uuid;
  v_undated_photo:=concat_ws('/',v_team,v_unscheduled,v_unscheduled_one,v_owner::text||'-'||gen_random_uuid()::text);
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-booth-notes',v_undated_photo,v_owner::text);
  v_input:=jsonb_build_object('outcome','partial','note','first-day adoption','amountMinor',550,'imagePaths',jsonb_build_array(v_undated_photo),
    'products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',1,'amountMinor',550)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',v_unscheduled_one,'version','1','key',v_req_key),
    jsonb_build_object('taskId',v_unscheduled_two,'version','1','key',v_req_key)));
  perform public.record_field_booth_purchase(v_team,v_unscheduled,v_owner,gen_random_uuid(),v_unscheduled_one,v_input);
  v_r:=public.list_field_booth_purchase_allocations(v_team,v_unscheduled,v_owner,null,false)->0;
  v_earlier_revision:=v_r->>'revision';
  perform public.set_event_days(v_team,v_unscheduled,array[v_day1,v_day2],0);
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_unscheduled,v_reader,v_day1),(v_team,v_unscheduled,v_other_day,v_day2);
  set local role authenticated;
  perform pg_temp.booth_purchase_actor(v_other_day);
  if public.list_field_booth_purchase_allocations(v_team,v_unscheduled,v_other_day,null,true)<>'[]'::jsonb or
    exists(select 1 from storage.objects where name=v_undated_photo) then raise exception 'New day two can read day one receipt.'; end if;
  perform pg_temp.booth_purchase_actor(v_reader);
  v_r:=public.list_field_booth_purchase_allocations(v_team,v_unscheduled,v_reader,v_day1,false)->0;
  if v_r is null or v_r->>'revision'=v_earlier_revision or not exists(select 1 from storage.objects where name=v_undated_photo) then
    raise exception 'Previously undated receipt, revision or attachment did not follow first-day adoption.'; end if;
  perform public.allocate_field_booth_purchase(v_team,v_unscheduled,v_reader,gen_random_uuid(),(v_r->>'id')::uuid,v_r->>'revision',
    jsonb_build_object(v_unscheduled_one,0,v_unscheduled_two,1));
  reset role;
end $$;
select 'Booth receipt, pending allocation, closed-day protection, note photo access, mixed work, immutable exact totals and replay verified.' verification;
rollback;
