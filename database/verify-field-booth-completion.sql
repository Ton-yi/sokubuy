-- The field checkmark changes execution independently of customer and booth purchase facts.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.completion_actor(actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.completion_versions(booth uuid) returns jsonb language sql stable as $$
  select jsonb_object_agg(id::text,version::text) from public.booth_tasks where event_booth_id=booth and archived_at is null;
$$;

-- Compare every persisted purchase field, including receipt links, actor, evidence, totals and allocations.
-- Read this as the fixture owner so row-level security cannot mask a write.
create function pg_temp.completion_facts(activity uuid) returns jsonb language sql stable as $$
  select jsonb_build_object(
    'tasks',(select jsonb_agg(to_jsonb(t)-array['execution_status','version','updated_at'] order by id) from public.booth_tasks t where event_id=activity),
    'purchases',(select jsonb_agg(to_jsonb(p) order by id) from public.purchase_records p where event_id=activity),
    'receipts',(select jsonb_agg(to_jsonb(r) order by id) from private.field_booth_purchase_receipts r where event_id=activity),
    'members',(select jsonb_agg(to_jsonb(m) order by m.receipt_id,m.task_id) from private.field_booth_purchase_members m
      join private.field_booth_purchase_receipts r on r.id=m.receipt_id where r.event_id=activity),
    'reviews',(select jsonb_agg(to_jsonb(e) order by e.revision) from private.field_reconciliation_entries e where e.event_id=activity)
  );
$$;

do $$
declare
  owner_id uuid:=gen_random_uuid(); day_member uuid:=gen_random_uuid();
  team uuid:=gen_random_uuid(); activity uuid:=gen_random_uuid(); venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid();
  template uuid:=gen_random_uuid(); template_version uuid:=gen_random_uuid();
  day_one date:='2026-12-20'; day_two date:='2026-12-21';
  map_one uuid:=gen_random_uuid(); map_two uuid:=gen_random_uuid(); booth uuid:=gen_random_uuid(); other_booth uuid:=gen_random_uuid();
  added constant jsonb:='{"type":"add","itemName":"Book","customerName":"Customer","quantity":2,"unitPriceMinor":500,"note":""}';
  cell constant jsonb:='{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}';
  check_it constant jsonb:='{"type":"completion","completed":true}'; uncheck_it constant jsonb:='{"type":"completion","completed":false}';
  op uuid:=gen_random_uuid(); denied_op uuid:=gen_random_uuid(); full_task uuid; short_task uuid; empty_task uuid; marked uuid; untouched uuid;
  sibling_one uuid; sibling_two uuid; product text; facts jsonb; expected_versions jsonb; response jsonb; review jsonb; line jsonb; pending jsonb; revision_before text;
begin
  insert into auth.users(id) values(owner_id),(day_member);
  insert into public.teams(id,name,created_by) values(team,'Completion verification',owner_id);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Owner','member'),(team,day_member,'member','Day member','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(activity,team,'Completion verification','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(team,activity,owner_id,'owner');
  insert into public.venues(id,team_id,name) values(venue,team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(hall,team,venue,'Hall');
  insert into public.event_days(team_id,event_id,day) values(team,activity,day_one),(team,activity,day_two);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(team,activity,day_member,day_one);
  insert into public.map_templates(id,team_id,hall_id,name) values(template,team,hall,'Template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(template_version,team,template,1,'published',jsonb_build_array(cell),jsonb_build_array(jsonb_build_object(
      'id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',cell->'geometry')),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day) values
    (map_one,team,activity,hall,template_version,'Day one',day_one),(map_two,team,activity,hall,template_version,'Day two',day_two);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry) values
    (booth,team,activity,map_one,'one','','A-01',cell->'geometry'),(other_booth,team,activity,map_two,'one','','A-01',cell->'geometry');
  set local role authenticated;
  perform pg_temp.completion_actor(owner_id);
  full_task:=(public.field_command(team,activity,gen_random_uuid(),added||jsonb_build_object('boothId',booth))->>'taskId')::uuid;
  short_task:=(public.field_command(team,activity,gen_random_uuid(),added||jsonb_build_object('boothId',booth,'customerName','Short'))->>'taskId')::uuid;
  empty_task:=(public.field_command(team,activity,gen_random_uuid(),added||jsonb_build_object('boothId',booth,'customerName','Unavailable'))->>'taskId')::uuid;
  marked:=(public.field_command(team,activity,gen_random_uuid(),added||jsonb_build_object('boothId',booth,'customerName','Marked'))->>'taskId')::uuid;
  untouched:=(public.field_command(team,activity,gen_random_uuid(),added||jsonb_build_object('boothId',booth,'customerName','Open'))->>'taskId')::uuid;
  perform public.field_command(team,activity,gen_random_uuid(),jsonb_build_object('type','record','taskId',full_task,'version','1','quantity',2,'unitPriceMinor',475,'resultStatus','purchased','note','Two observed at 475'));
  perform public.field_command(team,activity,gen_random_uuid(),jsonb_build_object('type','record','taskId',short_task,'version','1','quantity',1,'unitPriceMinor',420,'resultStatus','partial','note','Last copy'));
  perform public.field_command(team,activity,gen_random_uuid(),jsonb_build_object('type','record','taskId',empty_task,'version','1','quantity',0,'unitPriceMinor',null,'resultStatus','unavailable','note','Sold out'));
  perform public.field_command(team,activity,gen_random_uuid(),jsonb_build_object('type','mark','taskId',marked,'version','1','mark','partial'));
  reset role;
  update public.booth_tasks set execution_status='queuing' where id=untouched;
  facts:=pg_temp.completion_facts(activity);
  set local role authenticated;
  perform pg_temp.completion_actor(day_member);
  expected_versions:=pg_temp.completion_versions(booth);
  begin perform public.execute_field_booth_action(team,activity,owner_id,denied_op,booth,day_one,expected_versions,uncheck_it);
    raise exception 'Expected-actor mismatch accepted.'; exception when insufficient_privilege then null; end;
  begin perform public.execute_field_booth_action(team,activity,day_member,denied_op,booth,day_one,expected_versions-untouched::text,uncheck_it);
    raise exception 'Incomplete booth roster accepted.'; exception when serialization_failure then null; end;
  begin perform public.execute_field_booth_action(team,activity,day_member,denied_op,booth,day_one,expected_versions,'{"type":"completion","completed":"false"}');
    raise exception 'Textual completion accepted.'; exception when invalid_parameter_value then null; end;
  begin perform public.execute_field_booth_action(team,activity,day_member,denied_op,booth,day_two,expected_versions,uncheck_it);
    raise exception 'Other day accepted.'; exception when insufficient_privilege then null; end;

  response:=public.execute_field_booth_action(team,activity,day_member,op,booth,day_one,expected_versions,uncheck_it);
  if response->>'changedCount' is distinct from '3' or
    (select execution_status from public.booth_tasks where id=untouched) is distinct from 'queuing' or
    exists(select 1 from public.booth_tasks where id in (full_task,short_task,empty_task) and execution_status<>'assigned') then
    raise exception 'Reopening changed an ongoing task or failed to reopen recorded purchases.'; end if;
  revision_before:=public.field_snapshot(team,activity)->>'revision';
  if public.execute_field_booth_action(team,activity,day_member,op,booth,day_one,expected_versions,uncheck_it) is distinct from response then
    raise exception 'Repeated completion request returned a different receipt.'; end if;
  begin perform public.execute_field_booth_action(team,activity,day_member,op,booth,day_one,expected_versions,check_it);
    raise exception 'Conflicting operation reuse accepted.'; exception when unique_violation then null; end;
  begin perform public.execute_field_booth_action(team,activity,day_member,denied_op,booth,day_one,expected_versions,check_it);
    raise exception 'Stale task versions accepted.'; exception when serialization_failure then null; end;
  expected_versions:=pg_temp.completion_versions(booth);
  response:=public.execute_field_booth_action(team,activity,day_member,gen_random_uuid(),booth,day_one,expected_versions,uncheck_it);
  if response->>'changedCount' is distinct from '0' or pg_temp.completion_versions(booth) is distinct from expected_versions
    or public.field_snapshot(team,activity)->>'revision' is distinct from revision_before then
    raise exception 'Reapplying an explicit target changed tasks.'; end if;
  response:=public.execute_field_booth_action(team,activity,day_member,gen_random_uuid(),booth,day_one,expected_versions,check_it);
  if response->>'changedCount' is distinct from '5' or exists(select 1 from public.booth_tasks where event_booth_id=booth and execution_status<>'done') then
    raise exception 'Completing the full booth omitted one or more tasks.'; end if;
  if public.field_formal_settlement_report(team,activity,day_one)#>>'{days,0,blockers,unrecorded}' is distinct from '2' then
    raise exception 'Checking an unrecorded task bypassed settlement blockers.'; end if;
  reset role;
  if pg_temp.completion_facts(activity) is distinct from facts then raise exception 'Checking or reopening changed a financial or provisional fact.'; end if;
  if not exists(select 1 from public.event_changes c join public.operation_receipts r
    on (r.team_id,r.event_id,r.revision,r.op_id)=(c.team_id,c.event_id,c.revision,c.op_id)
    where c.op_id=op and c.command_type='field_booth_reopen' and r.actor_id=day_member and jsonb_array_length(c.changes)=3) then
    raise exception 'Missing actor-stamped reopening change for the three affected tasks.'; end if;
  if exists(select 1 from private.field_booth_action_receipts where operation_id=denied_op) then raise exception 'Rejected command left a receipt.'; end if;

  -- A single manual payment is awaiting customer allocation on the other day.
  set local role authenticated;
  perform pg_temp.completion_actor(owner_id);
  sibling_one:=(public.field_command(team,activity,gen_random_uuid(),added||jsonb_build_object('boothId',other_booth))->>'taskId')::uuid;
  sibling_two:=(public.field_command(team,activity,gen_random_uuid(),added||jsonb_build_object('boothId',other_booth,'customerName','Second'))->>'taskId')::uuid;
  reset role;
  select jsonb_build_array(d.item_name,d.max_unit_price_minor,coalesce(d.unit_label,'件'))::text into strict product
    from public.source_requests d join public.booth_tasks t on t.source_request_id=d.id where t.id=sibling_one;
  set local role authenticated;
  perform public.record_field_booth_purchase(team,activity,owner_id,gen_random_uuid(),sibling_one,jsonb_build_object(
    'outcome','partial','note','Last copy, payment includes wrapping','amountSource','manual','amountMinor',491,'imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',product,'quantity',1,'amountMinor',491,'actualUnitPriceMinor',480)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',sibling_one,'version','1','key',product),jsonb_build_object('taskId',sibling_two,'version','1','key',product))));
  pending:=public.list_field_booth_purchase_allocations(team,activity,owner_id,day_two,false)->0;
  if not(pending @> '{"amountMinor":491,"amountSource":"manual","products":[{"actualUnitPriceMinor":480}]}') then raise exception 'Missing pending test receipt.'; end if;
  reset role;
  facts:=pg_temp.completion_facts(activity);
  set local role authenticated;
  perform public.execute_field_booth_action(team,activity,owner_id,gen_random_uuid(),other_booth,day_two,pg_temp.completion_versions(other_booth),uncheck_it);
  if public.list_field_booth_purchase_allocations(team,activity,owner_id,day_two,false)->0 is distinct from pending then
    raise exception 'Reopening resolved or changed the pending allocation.'; end if;
  perform public.execute_field_booth_action(team,activity,owner_id,gen_random_uuid(),other_booth,day_two,pg_temp.completion_versions(other_booth),check_it);
  reset role;
  if pg_temp.completion_facts(activity) is distinct from facts then raise exception 'Aggregate receipt, links or original payment changed.'; end if;
  set local role authenticated;
  perform public.execute_field_booth_action(team,activity,owner_id,gen_random_uuid(),other_booth,day_two,pg_temp.completion_versions(other_booth),uncheck_it);
  perform public.allocate_field_booth_purchase(team,activity,owner_id,gen_random_uuid(),(pending->>'id')::uuid,pending->>'revision',jsonb_build_object(sibling_one,1,sibling_two,0));
  if exists(select 1 from public.booth_tasks where event_booth_id=other_booth and execution_status<>'assigned')
    or not(public.field_reconciliation_report(team,activity,day_two)->'lines' @> '[{"quantity":1,"actualMinor":"491","boothPricing":{"actualUnitPriceMinor":480,"pendingAllocation":false}}]') then
    raise exception 'Allocating a reopened booth changed its execution state or lost the actual payment.'; end if;
  perform public.execute_field_booth_action(team,activity,owner_id,gen_random_uuid(),other_booth,day_two,pg_temp.completion_versions(other_booth),check_it);
  for line in select value from jsonb_array_elements(public.field_reconciliation_report(team,activity,day_two)->'lines') loop
    perform public.field_reconciliation_command(team,activity,gen_random_uuid(),jsonb_build_object(
      'type','confirm','taskId',line->>'taskId','purchaseId',line->>'purchaseId','reviewRevision',line->'reviewRevision'));
  end loop;
  review:=public.field_formal_settlement_report(team,activity,day_two);
  perform public.field_formal_settlement_command(team,activity,gen_random_uuid(),jsonb_build_object('type','freeze','day',day_two,'expectedRevision',review->>'revision'));
  begin perform public.execute_field_booth_action(team,activity,owner_id,denied_op,other_booth,day_two,pg_temp.completion_versions(other_booth),uncheck_it);
    raise exception 'A frozen day allowed reopening.'; exception when check_violation then null; end;
  reset role;
  update public.events set status='closed' where id=activity;
  set local role authenticated;
  begin perform public.execute_field_booth_action(team,activity,owner_id,denied_op,booth,day_one,pg_temp.completion_versions(booth),uncheck_it);
    raise exception 'A closed event allowed reopening.'; exception when check_violation then null; end;
  reset role;
end $$;
select 'Booth completion and reopening preserve purchase history, unresolved allocations, provisional marks, and independent settlement blockers.' as verification;
rollback;
