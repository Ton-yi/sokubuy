-- Verify that field observations are shared before they enter a completed purchase.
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
  v_undated uuid:=gen_random_uuid(); v_undated_map uuid:=gen_random_uuid(); v_undated_booth uuid:=gen_random_uuid(); v_undated_task uuid;
  v_day1 date:='2026-12-20'; v_day2 date:='2026-12-22';
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid();
  v_map1 uuid:=gen_random_uuid(); v_map2 uuid:=gen_random_uuid(); v_booth1 uuid:=gen_random_uuid(); v_booth2 uuid:=gen_random_uuid();
  v_next_booth uuid:=gen_random_uuid(); v_task1 uuid; v_task2 uuid;
  v_sibling uuid;
  v_req_key text; v_input jsonb; v_snapshot jsonb; v_review jsonb; v_r jsonb;
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},{"id":"two","prefix":"A","number":2,"split":"single","geometry":{"x":0.4,"y":0.4,"width":0.2,"height":0.2}}]';
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  versions jsonb; price_op uuid:=gen_random_uuid(); qty_op uuid:=gen_random_uuid(); complete_op uuid:=gen_random_uuid();
  edit jsonb;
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
  versions:=jsonb_build_object(v_task1,'1',v_sibling,'1');
  edit:=public.save_field_booth_product_edit(v_team,v_event,v_writer,price_op,v_task1,versions,v_req_key,'price',420,null);
  if edit->>'actualUnitPriceMinor'<>'420' or edit->>'priceRevision'<>price_op::text then raise exception 'Price write missing.'; end if;
  if public.save_field_booth_product_edit(v_team,v_event,v_writer,price_op,v_task1,versions,v_req_key,'price',420,null)<>edit then raise exception 'Price replay failed.'; end if;
  perform pg_temp.price_actor(v_reader);
  perform public.save_field_booth_product_edit(v_team,v_event,v_reader,qty_op,v_task1,versions,v_req_key,'quantity',1,null);
  v_snapshot:=public.field_snapshot(v_team,v_event);
  if (select count(*) from jsonb_array_elements(v_snapshot->'tasks') t where t @> '{"version":"1","boothProductEdit":{"quantity":1,"actualUnitPriceMinor":420}}' and t->>'executionStatus'<>'done' and t->>'purchase' is null)<>2
    then raise exception 'Staged edits not shared or prematurely completed: %',v_snapshot; end if;
  begin
    perform public.save_field_booth_product_edit(v_team,v_event,v_reader,gen_random_uuid(),v_task1,versions,v_req_key,'price',510,null);
    raise exception 'Stale patch accepted.'; exception when serialization_failure then null; end;
  begin
    -- Before flexible quantities, the cap was the three requested copies.
    -- Later schemas allow extra copies up to the physical purchase limit.
    perform public.save_field_booth_product_edit(v_team,v_event,v_reader,gen_random_uuid(),v_task1,versions,v_req_key,'quantity',
      case when to_regclass('private.field_booth_unallocated_items') is null then 4 else 1000001 end,qty_op);
    raise exception 'Excess quantity accepted.'; exception when invalid_parameter_value then null; end;
  perform pg_temp.price_actor(v_other_day);
  if exists(select 1 from jsonb_array_elements(public.field_snapshot(v_team,v_event)->'tasks') t where t?'boothProductEdit') then raise exception 'Cross-day preview leaked.'; end if;
  begin
    perform public.save_field_booth_product_edit(v_team,v_event,v_other_day,gen_random_uuid(),v_task1,versions,v_req_key,'price',510,price_op);
    raise exception 'Cross-day patch accepted.'; exception when insufficient_privilege then null; end;
  perform pg_temp.price_actor(v_writer);
  v_input:=jsonb_build_object('outcome','purchased','note','','amountSource','products','amountMinor',1500,'imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',3,'actualUnitPriceMinor',500)),
    'lines',jsonb_build_array(jsonb_build_object('taskId',v_task1,'version','1','key',v_req_key),jsonb_build_object('taskId',v_sibling,'version','1','key',v_req_key)));
  begin
    perform public.record_field_booth_purchase(v_team,v_event,v_writer,gen_random_uuid(),v_task1,v_input);
    raise exception 'Stale receipt discarded newer fields.'; exception when serialization_failure then null; end;
  v_r:=public.execute_field_booth_action(v_team,v_event,v_writer,complete_op,v_booth1,v_day1,versions,'{"type":"completion","completed":true}');
  if v_r is distinct from public.execute_field_booth_action(v_team,v_event,v_writer,complete_op,v_booth1,v_day1,versions,'{"type":"completion","completed":true}') then raise exception 'Completion replay failed.'; end if;
  v_snapshot:=public.field_snapshot(v_team,v_event);
  if exists(select 1 from jsonb_array_elements(v_snapshot->'tasks') t where t?'boothProductEdit')
    or not(v_snapshot->'tasks' @> '[{"executionStatus":"done","boothPurchase":{"pendingAllocation":true,"amountMinor":420,"products":[{"quantity":1,"actualUnitPriceMinor":420,"referenceUnitPriceMinor":500}]}}]') then
    raise exception 'Checkbox did not consume staged observations in the ordinary receipt: %',v_snapshot; end if;
  begin
    perform public.save_field_booth_product_edit(v_team,v_event,v_writer,gen_random_uuid(),v_task1,versions,v_req_key,'price',777,price_op);
    raise exception 'Delayed blur resurrected consumed edit.'; exception when serialization_failure then null; end;
  perform public.save_field_booth_product_edit(v_team,v_event,v_writer,price_op,v_task1,versions,v_req_key,'price',420,null);
  if exists(select 1 from jsonb_array_elements(public.field_snapshot(v_team,v_event)->'tasks') t where t?'boothProductEdit') then raise exception 'Replay resurrected consumed draft.'; end if;
  v_review:=public.field_reconciliation_report(v_team,v_event,v_day1);
  if not(v_review->'lines' @> '[{"boothPricing":{"pendingAllocation":true,"referenceUnitPriceMinor":500,"actualUnitPriceMinor":420,"productQuantity":1}}]') then raise exception 'Receipt observations lost in reconciliation.'; end if;
  perform pg_temp.price_actor(v_other_day);
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','mark','mark','partial','taskId',v_task2,'version','1'));
  versions:=jsonb_build_object(v_task2,'2');
  perform public.save_field_booth_product_edit(v_team,v_event,v_other_day,gen_random_uuid(),v_task2,versions,v_req_key,'price',490,null);
  begin
    perform public.execute_field_booth_action(v_team,v_event,v_other_day,gen_random_uuid(),v_booth2,v_day2,versions,'{"type":"completion","completed":true}');
    raise exception 'A price-only edit and an unspecified partial quantity fabricated an unavailable receipt.'; exception when sqlstate 'SR101' then null; end;
  perform public.save_field_booth_product_edit(v_team,v_event,v_other_day,gen_random_uuid(),v_task2,versions,v_req_key,'quantity',0,null);
  perform public.execute_field_booth_action(v_team,v_event,v_other_day,gen_random_uuid(),v_booth2,v_day2,versions,'{"type":"completion","completed":true}');
  if not(public.field_snapshot(v_team,v_event)->'tasks' @> '[{"executionStatus":"done","boothPurchase":{"outcome":"unavailable","products":[{"quantity":0,"actualUnitPriceMinor":490}]}}]') then raise exception 'Explicit zero was not preserved.'; end if;
  reset role;
  insert into public.events(id,team_id,name,membership_mode) values(v_undated,v_team,'Pending field edits','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_undated,v_owner,'owner');
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name) values(v_undated_map,v_team,v_undated,v_hall,v_version,'Undated');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    values(v_undated_booth,v_team,v_undated,v_undated_map,'one','','A-01',v_cells#>'{0,geometry}');
  set local role authenticated;
  perform pg_temp.price_actor(v_owner);
  v_undated_task:=(public.field_command(v_team,v_undated,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_undated_booth))->>'taskId')::uuid;
  versions:=jsonb_build_object(v_undated_task,'1');
  edit:=public.save_field_booth_product_edit(v_team,v_undated,v_owner,gen_random_uuid(),v_undated_task,versions,v_req_key,'price',null,null);
  if not(edit?'actualUnitPriceMinor') or edit->'actualUnitPriceMinor'<>'null' then raise exception 'Cleared price became a missing field.'; end if;
  perform public.set_event_days(v_team,v_undated,array[v_day1,v_day2],0);
  v_snapshot:=public.field_snapshot(v_team,v_undated);
  if not(v_snapshot->'tasks' @> '[{"boothProductEdit":{"actualUnitPriceMinor":null}}]') then raise exception 'Staged fields failed first-day adoption.'; end if;
  v_input:=jsonb_build_object('outcome','purchased','note','','amountSource','products','amountMinor',450,'imagePaths','[]'::jsonb,
    'products',jsonb_build_array(jsonb_build_object('key',v_req_key,'quantity',1,'actualUnitPriceMinor',450)),
    'productEditRevisions',jsonb_build_object(v_req_key,jsonb_build_object('priceRevision',edit->>'priceRevision')),
    'lines',jsonb_build_array(jsonb_build_object('taskId',v_undated_task,'version',v_snapshot#>>'{tasks,0,version}','key',v_req_key)));
  perform public.record_field_booth_purchase(v_team,v_undated,v_owner,gen_random_uuid(),v_undated_task,v_input);
  if not(public.field_snapshot(v_team,v_undated)->'tasks' @> '[{"boothPurchase":{"products":[{"actualUnitPriceMinor":450}]}}]') then raise exception 'Acknowledged price revision failed confirmation.'; end if;
  reset role;
end $$;
select 'Validated field-by-field shared blur writes, day isolation, versions, exact replay, ordinary checkbox receipt and preserved comparison.' verification;
rollback;
