-- Run through authenticated RPCs using disposable, day-scoped accounts.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.flex_actor(actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  owner_id uuid:=gen_random_uuid(); buyer uuid:=gen_random_uuid(); other_day uuid:=gen_random_uuid();
  team uuid:=gen_random_uuid(); event uuid:=gen_random_uuid(); venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid();
  template uuid:=gen_random_uuid(); template_version uuid:=gen_random_uuid(); map1 uuid:=gen_random_uuid(); map2 uuid:=gen_random_uuid();
  booth1 uuid:=gen_random_uuid(); booth2 uuid:=gen_random_uuid(); day1 date:='2030-08-10'; day2 date:='2030-08-11';
  geometry jsonb:='{"x":0.1,"y":0.1,"width":0.2,"height":0.2}';
  add_book jsonb:='{"type":"add","itemName":"Book","customerName":"First","quantity":1,"unitPriceMinor":500,"note":""}';
  book text:=jsonb_build_array('Book',500,'件')::text; badge text:=jsonb_build_array('Badge',500,'件')::text;
  first_task uuid; second_task uuid; solo_book uuid; solo_badge uuid; edit_id uuid:=gen_random_uuid();
  operation uuid:=gen_random_uuid(); allocation_op uuid:=gen_random_uuid(); receipt_id uuid; item_id uuid;
  versions jsonb; input jsonb; products jsonb; lines jsonb; snapshot jsonb; pending jsonb;
  quantities jsonb; remainder jsonb; bad jsonb; response jsonb; report jsonb; item jsonb; cmd jsonb; frozen jsonb;
begin
  insert into auth.users(id) values(owner_id),(buyer),(other_day);
  insert into public.teams(id,name,created_by) values(team,'Flexible quantities',owner_id);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Owner','member'),(team,buyer,'member','Day one','event_guest'),(team,other_day,'member','Day two','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(event,team,'Field verification','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(team,event,owner_id,'owner');
  insert into public.venues(id,team_id,name) values(venue,team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(hall,team,venue,'East');
  insert into public.event_days(team_id,event_id,day) values(team,event,day1),(team,event,day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(team,event,buyer,day1),(team,event,other_day,day2);
  insert into public.map_templates(id,team_id,hall_id,name) values(template,team,hall,'East map');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(template_version,team,template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day)
    values(map1,team,event,hall,template_version,'Day 1',day1),(map2,team,event,hall,template_version,'Day 2',day2);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    values(booth1,team,event,map1,'one','','A-01',geometry),(booth2,team,event,map2,'one','','A-01',geometry);

  set local role authenticated;
  perform pg_temp.flex_actor(buyer);
  first_task:=(public.field_command(team,event,gen_random_uuid(),add_book||jsonb_build_object('boothId',booth1))->>'taskId')::uuid;
  second_task:=(public.field_command(team,event,gen_random_uuid(),add_book||jsonb_build_object('boothId',booth1,'customerName','Second'))->>'taskId')::uuid;
  lines:=jsonb_build_array(jsonb_build_object('taskId',first_task,'version','1','key',book),
    jsonb_build_object('taskId',second_task,'version','1','key',book));
  products:=jsonb_build_array(jsonb_build_object('key',book,'quantity',5,'amountMinor',1001,'actualUnitPriceMinor',250));
  input:=jsonb_build_object('outcome','purchased','note','receipt','amountSource','manual','amountMinor',1001,
    'imagePaths','[]'::jsonb,'products',products,'lines',lines);
  response:=public.record_field_booth_purchase(team,event,buyer,operation,first_task,input);
  if response is distinct from public.record_field_booth_purchase(team,event,buyer,operation,first_task,input) then
    raise exception 'Purchase replay changed.'; end if;
  snapshot:=public.field_snapshot(team,event);
  if snapshot->>'knownTotalMinor' is distinct from '1001' or snapshot->'unallocatedItems' is distinct from '[]'::jsonb
    or (select count(*) from jsonb_array_elements(snapshot->'tasks') t where t @> '{"boothPurchase":{"memberPendingAllocation":true}}')<>2
    then raise exception 'Ambiguous excess must remain pooled.'; end if;
  pending:=public.list_field_booth_purchase_allocations(team,event,buyer,day1,false)->0;
  receipt_id:=(pending->>'id')::uuid;
  quantities:=jsonb_build_object(first_task,2,second_task,1);
  remainder:=jsonb_build_object(book,2);
  for bad in select value from jsonb_array_elements(jsonb_build_array(
    '[]'::jsonb, jsonb_build_object('unknown',2), jsonb_build_object(book,-1), jsonb_build_object(book,1.5),
    jsonb_build_object(book,1000001),jsonb_build_object(book,1))) loop
    begin
      perform public.allocate_field_booth_purchase(team,event,buyer,allocation_op,receipt_id,pending->>'revision',quantities,bad);
      raise exception 'Invalid allocation accepted: %',bad;
    exception when invalid_parameter_value then null; end;
  end loop;
  response:=public.allocate_field_booth_purchase(team,event,buyer,allocation_op,receipt_id,pending->>'revision',quantities,remainder);
  if response is distinct from public.allocate_field_booth_purchase(team,event,buyer,allocation_op,receipt_id,pending->>'revision',quantities,remainder)
    then raise exception 'Allocation replay changed.'; end if;
  if not exists(select 1 from public.booth_tasks where id=first_task and result_status='purchased' and 'over_purchase'=any(exception_flags)) then
    raise exception 'Customer over-purchase flag missing.'; end if;
  report:=public.field_reconciliation_report(team,event,day1);
  select l into strict item from jsonb_array_elements(report->'lines') l where l?'unallocatedItemId';
  item_id:=(item->>'unallocatedItemId')::uuid;
  if (item @> jsonb_build_object('taskId',item_id,'purchaseId',receipt_id,'customerName','未分配','quantity',2,
    'actualMinor','401','unitPriceMinor',250,'plannedMinor','0','itemName','Book','unitLabel','件')) is not true
    or (select sum((l->>'actualMinor')::numeric) from jsonb_array_elements(report->'lines') l) is distinct from 1001::numeric
    then raise exception 'The last yen or the unallocated identity was lost: %',item; end if;
  snapshot:=public.field_snapshot(team,event);
  if snapshot->>'knownTotalMinor' is distinct from '1001' or snapshot->>'totalMinor' is distinct from '1001'
    or not(snapshot->'unallocatedItems' @> jsonb_build_array(jsonb_build_object('id',item_id,'eventDay',day1,'quantity',2,'amountMinor',401)))
    then raise exception 'Snapshot counted an allocated product incorrectly.'; end if;
  cmd:=jsonb_build_object('type','confirm','taskId',item_id,'purchaseId',receipt_id,'reviewRevision',null);
  perform pg_temp.flex_actor(other_day);
  if public.field_snapshot(team,event)->'unallocatedItems' is distinct from '[]'::jsonb or exists (
    select 1 from jsonb_array_elements(public.field_reconciliation_report(team,event,null)->'lines') l where l?'unallocatedItemId') then
    raise exception 'Cross-day read exposed unallocated merchandise.'; end if;
  begin
    perform public.field_reconciliation_command(team,event,gen_random_uuid(),cmd);
    raise exception 'Cross-day unallocated review accepted.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.flex_actor(buyer);
  response:=public.field_reconciliation_command(team,event,gen_random_uuid(),cmd);
  if public.field_snapshot(team,event)->>'knownTotalMinor' is distinct from '1001' then
    raise exception 'Confirming the original split changed the amount.'; end if;
  cmd:=cmd||jsonb_build_object('type','propose','quantity',3,'unitPriceMinor',250,'cancelled',false,
    'note','Counted again','reviewRevision',response->>'revision');
  response:=public.field_reconciliation_command(team,event,gen_random_uuid(),cmd);
  if public.field_snapshot(team,event)->>'knownTotalMinor' is distinct from '1001' then
    raise exception 'An unconfirmed correction changed the total.'; end if;
  for item in select l from jsonb_array_elements(public.field_reconciliation_report(team,event,day1)->'lines') l loop
    perform public.field_reconciliation_command(team,event,gen_random_uuid(),jsonb_build_object('type','confirm',
      'taskId',item->'taskId','purchaseId',item->'purchaseId','reviewRevision',item->'reviewRevision'));
  end loop;
  if public.field_snapshot(team,event)->>'knownTotalMinor' is distinct from '1350' then
    raise exception 'Confirmed unallocated count/price missing from the day.'; end if;
  perform pg_temp.flex_actor(owner_id);
  report:=public.field_formal_settlement_report(team,event,day1);
  perform public.field_formal_settlement_command(team,event,gen_random_uuid(),jsonb_build_object(
    'type','freeze','day',day1,'expectedRevision',report->>'revision'));
  frozen:=public.field_formal_settlement_report(team,event,day1)->'version';
  if frozen->>'actualMinor' is distinct from '1350' or (frozen->'lines' @> jsonb_build_array(jsonb_build_object(
    'unallocatedItemId',item_id,'originalActualMinor','401','originalQuantity',2,'quantity',3,'actualMinor','750'))) is not true then
    raise exception 'Frozen receipt values or corrected total missing.'; end if;
  cmd:=jsonb_build_object('type','propose','day',day1,'baseVersionId',frozen->>'id','taskId',item_id,
    'quantity',2,'unitPriceMinor',300,'cancelled',false,'reason','Recount');
  begin
    perform public.field_formal_settlement_command(team,event,gen_random_uuid(),cmd||'{"boothCode":"A-02"}'::jsonb);
    raise exception 'Frozen unallocated items changed booths.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.field_formal_settlement_command(team,event,gen_random_uuid(),jsonb_build_object(
      'type','propose_transfer','day',day1,'baseVersionId',frozen->>'id','taskId',item_id,'targetDay',day2,'reason','Transfer'));
    raise exception 'Unallocated items transferred between days.';
  exception when invalid_parameter_value then null; end;
  response:=public.field_formal_settlement_command(team,event,gen_random_uuid(),cmd);
  perform public.field_formal_settlement_command(team,event,gen_random_uuid(),jsonb_build_object('type','approve','proposalId',response->>'proposalId'));
  if public.field_formal_settlement_report(team,event,day1)#>>'{version,actualMinor}' is distinct from '1200' then
    raise exception 'Approved post-freeze item correction missing.'; end if;

  -- A different product's excess cannot offset a shortage, even at equal aggregate counts.
  perform pg_temp.flex_actor(other_day);
  solo_book:=(public.field_command(team,event,gen_random_uuid(),add_book||jsonb_build_object('boothId',booth2,'quantity',2))->>'taskId')::uuid;
  solo_badge:=(public.field_command(team,event,gen_random_uuid(),add_book||jsonb_build_object('boothId',booth2,'quantity',2,'itemName','Badge'))->>'taskId')::uuid;
  versions:=jsonb_build_object(solo_book,'1',solo_badge,'1');
  perform public.save_field_booth_product_edit(team,event,other_day,edit_id,solo_book,versions,book,'quantity',1000000,null);
  begin
    perform public.save_field_booth_product_edit(team,event,other_day,gen_random_uuid(),solo_book,versions,book,'quantity',1000001,edit_id);
    raise exception 'Out-of-range shared quantity accepted.';
  exception when invalid_parameter_value then null; end;
  perform public.save_field_booth_product_edit(team,event,other_day,gen_random_uuid(),solo_book,versions,book,'quantity',3,edit_id);
  perform public.save_field_booth_product_edit(team,event,other_day,gen_random_uuid(),solo_book,versions,badge,'quantity',1,null);
  perform public.execute_field_booth_action(team,event,other_day,gen_random_uuid(),booth2,day2,versions,'{"type":"completion","completed":true}');
  snapshot:=public.field_snapshot(team,event);
  if (snapshot->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',solo_book,'purchase','{"quantity":3,"resultStatus":"purchased"}'::jsonb,
    'boothPurchase','{"outcome":"partial","pendingAllocation":false}'::jsonb),
    jsonb_build_object('taskId',solo_badge,'purchase','{"quantity":1,"resultStatus":"partial"}'::jsonb))) is not true
    or public.list_field_booth_purchase_allocations(team,event,other_day,day2,false) is distinct from '[]'::jsonb then
    raise exception 'Mixed single-customer purchases were misclassified or left pending.'; end if;
  reset role;
end $$;

select 'Flexible purchase counts, unallocated merchandise, exact-yen splits, scoped review and frozen corrections verified.' verification;
rollback;
