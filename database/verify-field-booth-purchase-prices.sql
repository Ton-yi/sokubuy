-- Verify field receipts, allocation and final settlement together in a rollback-only fixture.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.price_actor(p_actor uuid) returns void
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
  v_expense jsonb; v_review jsonb; v_price jsonb; v_cmd jsonb; v_head jsonb; v_version_id uuid;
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
  perform pg_temp.price_actor(v_owner);
  v_task1:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1,'quantity',2))->>'taskId')::uuid;
  v_task2:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2))->>'taskId')::uuid;
  v_sibling:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1,'customerName','Second customer'))->>'taskId')::uuid;


  reset role;
  select jsonb_build_array(d.item_name,d.max_unit_price_minor,coalesce(d.unit_label,'件'))::text into v_req_key
    from public.source_requests d join public.booth_tasks t on t.source_request_id=d.id where t.id=v_task1;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_writer,v_day1),(v_team,v_event,v_reader,v_day1),(v_team,v_event,v_other_day,v_day2);
  set local role authenticated;
  perform pg_temp.price_actor(v_writer);
  v_input:=jsonb_build_object('outcome','partial','note','receipt','amountSource','manual','amountMinor',901,'imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',2,'amountMinor',901,'actualUnitPriceMinor',480)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',v_task1,'version','1','key',v_req_key),jsonb_build_object('taskId',v_sibling,'version','1','key',v_req_key)));
  begin
    perform public.record_field_booth_purchase(v_team,v_event,v_writer,gen_random_uuid(),v_task1,v_input||'{"amountSource":"products"}'::jsonb);
    raise exception 'Invalid automatic total accepted.'; exception when invalid_parameter_value then null; end;
  v_receipt:=public.record_field_booth_purchase(v_team,v_event,v_writer,v_op,v_task1,v_input);
  if public.record_field_booth_purchase(v_team,v_event,v_writer,v_op,v_task1,v_input)<>v_receipt then raise exception 'Price replay failed.'; end if;
  v_snapshot:=public.field_snapshot(v_team,v_event);
  if v_snapshot->>'knownTotalMinor'<>'901' or not(v_snapshot->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',v_task1,
    'boothPurchase',jsonb_build_object('memberProductKey',v_req_key)))) or not(v_snapshot->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',v_task1,'boothPurchase',
    '{"amountSource":"manual","amountMinor":901,"products":[{"referenceUnitPriceMinor":500,"actualUnitPriceMinor":480,"requestedQuantity":3,"quantity":2,"amountMinor":901}]}'::jsonb))) then
    raise exception 'Payment or product unit price changed in snapshot: %',v_snapshot; end if;
  v_list:=public.list_field_booth_purchase_allocations(v_team,v_event,v_writer,v_day1,false);
  v_r:=v_list->0;
  if not(v_r @> '{"amountSource":"manual","amountMinor":901,"products":[{"actualUnitPriceMinor":480,"referenceUnitPriceMinor":500}]}'::jsonb) then
    raise exception 'Pending allocation lost prices.'; end if;
  v_review:=public.field_reconciliation_report(v_team,v_event,v_day1);
  if not(v_review->'lines' @> '[{"boothPricing":{"pendingAllocation":true,"productRequestedQuantity":3,"productQuantity":2,"actualUnitPriceMinor":480,"receiptAmountMinor":901},"actualMinor":null}]'::jsonb) then
    raise exception 'Pending review attributed goods or lost original/current price: %',v_review; end if;
  perform pg_temp.price_actor(v_reader);
  perform public.allocate_field_booth_purchase(v_team,v_event,v_reader,v_alloc_op,(v_r->>'id')::uuid,v_r->>'revision',jsonb_build_object(v_task1,2,v_sibling,0));
  v_review:=public.field_reconciliation_report(v_team,v_event,v_day1);
  if not(v_review->'lines' @> '[{"actualMinor":"901","quantity":2,"unitPriceMinor":null,"boothPricing":{"pendingAllocation":false,"productRequestedQuantity":3,"referenceUnitPriceMinor":500,"actualUnitPriceMinor":480,"productQuantity":2,"productAmountMinor":901,"receiptAmountMinor":901}}]'::jsonb) then
    raise exception 'Post-allocation ledger price or accounting amount wrong.'; end if;
  v_snapshot:=public.field_snapshot(v_team,v_event);
  v_input:=v_input||jsonb_build_object('products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',0,'actualUnitPriceMinor',0,'amountMinor',0)),
    'outcome','unavailable','amountMinor',200,'lines',(select jsonb_agg(jsonb_build_object('taskId',t->>'taskId','version',t->>'version','key',v_req_key)) from jsonb_array_elements(v_snapshot->'tasks') t));
  perform public.record_field_booth_purchase(v_team,v_event,v_reader,gen_random_uuid(),v_task1,v_input);
  v_snapshot:=public.field_snapshot(v_team,v_event);
  if v_snapshot->>'knownTotalMinor'<>'200' or not(v_snapshot->'tasks' @> '[{"purchase":{"quantity":0,"amountMinor":0},"boothPurchase":{"boothExpenseMinor":200}}]'::jsonb) then
    raise exception 'Expense was lost or attributed to merchandise: %',v_snapshot; end if;
  perform pg_temp.price_actor(v_other_day);
  if exists(select 1 from jsonb_array_elements(public.field_reconciliation_report(v_team,v_event,null)->'lines') l where l?'boothExpenseId' or l?'boothPricing') then
    raise exception 'Cross-day expense disclosure.'; end if;
  perform pg_temp.price_actor(v_reader);
  v_review:=public.field_reconciliation_report(v_team,v_event,v_day1);
  select l into strict v_expense from jsonb_array_elements(v_review->'lines') l where l?'boothExpenseId';
  if not(v_expense @> '{"customerName":null,"actualMinor":"200","originalReceiptAmountMinor":200}'::jsonb) or
    (select sum((l->>'actualMinor')::numeric) from jsonb_array_elements(v_review->'lines') l)<>200 then raise exception 'Expense doubled in ledger.'; end if;
  -- Correct the one expense before freezing, with the ordinary review protocol.
  v_cmd:=jsonb_build_object('taskId',v_expense->>'taskId','purchaseId',v_expense->>'purchaseId','type','propose','quantity',1,'unitPriceMinor',250,'cancelled',false,'note','receipt checked','reviewRevision',null);
  v_result:=public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),v_cmd);
  for v_line in select l from jsonb_array_elements(public.field_reconciliation_report(v_team,v_event,v_day1)->'lines') l loop
    perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','confirm','taskId',v_line->'taskId','purchaseId',v_line->'purchaseId','reviewRevision',v_line->'reviewRevision'));
  end loop;
  perform pg_temp.price_actor(v_owner);
  v_formal:=public.field_formal_settlement_report(v_team,v_event,v_day1);
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','freeze','day',v_day1,'expectedRevision',v_formal->>'revision'));
  v_formal:=public.field_formal_settlement_report(v_team,v_event,v_day1);
  if v_formal#>>'{version,actualMinor}' is distinct from '250' or not(v_formal#>'{version,lines}' @>
    '[{"itemName":"摊位费用","actualMinor":"250","originalActualMinor":"200"},{"boothPricing":{"actualUnitPriceMinor":0,"referenceUnitPriceMinor":500,"productRequestedQuantity":3,"productQuantity":0}}]'::jsonb) then
    raise exception 'Frozen expense or price history missing: %',v_formal; end if;
  v_result:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','propose','day',v_day1,
    'baseVersionId',v_formal#>>'{version,id}','taskId',v_expense->>'taskId','quantity',1,'unitPriceMinor',210,'cancelled',false,'reason','check independent fee'));
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','approve','proposalId',v_result->>'proposalId'));
  if public.field_formal_settlement_report(v_team,v_event,v_day1)#>>'{version,actualMinor}' is distinct from '210' then
    raise exception 'Frozen expense correction did not preserve validated total.'; end if;

  -- A v0.1.93 payload can still replay without inventing an observed item
  -- price. A later product-priced correction preserves explicit zero pricing.
  perform pg_temp.price_actor(v_other_day);
  v_input:=jsonb_build_object('outcome','purchased','note','old offline receipt','amountMinor',455,'imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',1,'amountMinor',455)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',v_task2,'version','1','key',v_req_key)));
  v_op:=gen_random_uuid();
  v_result:=public.record_field_booth_purchase(v_team,v_event,v_other_day,v_op,v_task2,v_input);
  if public.record_field_booth_purchase(v_team,v_event,v_other_day,v_op,v_task2,v_input)<>v_result then raise exception 'Old offline replay changed.'; end if;
  select l->'boothPricing' into strict v_price from jsonb_array_elements(public.field_reconciliation_report(v_team,v_event,v_day2)->'lines') l;
  if v_price?'actualUnitPriceMinor' or not(v_price @> '{"receiptAmountMinor":455,"referenceUnitPriceMinor":500,"productRequestedQuantity":1,"productQuantity":1}'::jsonb) then
    raise exception 'Legacy receipt fabrication or amount loss: %',v_price; end if;
  v_input:=v_input||jsonb_build_object('amountSource','products','amountMinor',0,
    'products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',1,'actualUnitPriceMinor',0,'amountMinor',0)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',v_task2,'version','2','key',v_req_key)));
  perform public.record_field_booth_purchase(v_team,v_event,v_other_day,gen_random_uuid(),v_task2,v_input);
  if not(public.field_snapshot(v_team,v_event)->'tasks' @> '[{"boothPurchase":{"amountSource":"products","amountMinor":0,"products":[{"actualUnitPriceMinor":0}]}}]'::jsonb) then
    raise exception 'Explicit free product became unknown.'; end if;

  reset role;
  insert into public.events(id,team_id,name,membership_mode) values(v_unscheduled,v_team,'Undated payment','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_unscheduled,v_owner,'owner');
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name) values(v_unscheduled_map,v_team,v_unscheduled,v_hall,v_version,'Undated');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    values(v_unscheduled_booth,v_team,v_unscheduled,v_unscheduled_map,'one','','A-01',v_cells#>'{0,geometry}');
  set local role authenticated;
  perform pg_temp.price_actor(v_owner);
  v_unscheduled_one:=(public.field_command(v_team,v_unscheduled,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_unscheduled_booth))->>'taskId')::uuid;
  v_input:=jsonb_build_object('outcome','unavailable','amountSource','manual','amountMinor',10,'note','undated cost','imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',0,'actualUnitPriceMinor',null,'amountMinor',0)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',v_unscheduled_one,'version','1','key',v_req_key)));
  perform public.record_field_booth_purchase(v_team,v_unscheduled,v_owner,gen_random_uuid(),v_unscheduled_one,v_input);
  perform public.set_event_days(v_team,v_unscheduled,array[v_day1,v_day2],0);
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_unscheduled,v_reader,v_day1),(v_team,v_unscheduled,v_other_day,v_day2);
  set local role authenticated;
  perform pg_temp.price_actor(v_reader);
  v_review:=public.field_reconciliation_report(v_team,v_unscheduled,v_day1);
  if not(v_review->'lines' @> jsonb_build_array(jsonb_build_object('itemName','摊位费用','actualMinor','10','eventDay',v_day1))) then
    raise exception 'Independent payment did not follow first-day adoption.'; end if;
  v_snapshot:=public.field_snapshot(v_team,v_unscheduled);
  v_input:=jsonb_set(jsonb_set(v_input,'{amountMinor}','0'),'{lines,0,version}',v_snapshot#>'{tasks,0,version}');
  perform public.record_field_booth_purchase(v_team,v_unscheduled,v_reader,gen_random_uuid(),v_unscheduled_one,v_input);
  if exists(select 1 from jsonb_array_elements(public.field_reconciliation_report(v_team,v_unscheduled,v_day1)->'lines') l where l?'boothExpenseId')
    or public.field_snapshot(v_team,v_unscheduled)->>'knownTotalMinor'<>'0' then raise exception 'Replaced receipt retained superseded expense.'; end if;
  reset role;
end $$;
select 'Receipt-level requested and actual quantities, observed units, independent payment, unresolved and resolved allocations, expense-only receipts, scoped review and frozen corrections verified.' verification;
rollback;
