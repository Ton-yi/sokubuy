-- Rollback-only multi-customer booth operation checks.
begin;

create function pg_temp.remove_booth_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_first uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_due timestamptz:=now()+interval '1 minute';
  v_day2 date:=(v_due at time zone 'Asia/Tokyo')::date;
  v_day1 date:=v_day2-2;
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]';
  v_add constant jsonb:='{"type":"add","itemName":"Day purchase","customerName":"Customer","quantity":1,"unitPriceMinor":500,"note":""}';
  v_map1 uuid:=gen_random_uuid(); v_map2 uuid:=gen_random_uuid(); v_booth1 uuid:=gen_random_uuid(); v_booth2 uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid();
  v_units jsonb:=jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_cells#>'{0,geometry}')); v_task1 uuid; v_task2 uuid;
  v_versions jsonb; v_third uuid; v_result jsonb; v_operation uuid:=gen_random_uuid();
  v_protected uuid; v_receipt uuid:=gen_random_uuid(); v_purchase_id uuid; i integer; v_denied boolean:=false;

begin
  insert into auth.users(id) values(v_owner),(v_first);
  insert into public.teams(id,name,created_by) values(v_team,'Day access test',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values(v_team,v_owner,'owner','Owner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two days');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Hall');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Fixture template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',v_cells,v_units,'{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day) values
    (v_map1,v_team,v_event,v_hall,v_version,'Day 1',v_day1),
    (v_map2,v_team,v_event,v_hall,v_version,'Day 2',v_day2);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry) values
    (v_booth1,v_team,v_event,v_map1,'one','','A-01',v_cells#>'{0,geometry}'),
    (v_booth2,v_team,v_event,v_map2,'one','','A-01',v_cells#>'{0,geometry}');
  set local role authenticated;
  perform pg_temp.remove_booth_actor(v_owner);
  v_task1:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1))->>'taskId')::uuid;
  v_task2:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2))->>'taskId')::uuid;
  v_third:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2,'customerName','Other customer'))->>'taskId')::uuid;

  for i in 3..102 loop
    perform public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2,'customerName','Customer '||i));
  end loop;
  v_result:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task2,'version','1',
    'quantity',1,'unitPriceMinor',500,'resultStatus','purchased','note','Original receipt'));
  v_purchase_id:=(v_result->>'purchaseId')::uuid;
  select jsonb_object_agg(id::text,version::text) into v_versions from public.booth_tasks where event_booth_id=v_booth2;
  perform public.write_field_booth_deferral(v_team,v_event,gen_random_uuid(),jsonb_build_object('kind','save','boothId',v_booth2,'taskId',v_task2,'eventDay',v_day2,
    'dueAt',v_due,'leadMinutes',5,'messageTemplate','{booth}','audience',jsonb_build_object('kind','all')));
  perform pg_temp.remove_booth_actor(v_first);
  begin perform public.execute_field_booth_action(v_team,v_event,v_first,v_operation,v_booth2,v_day2,v_versions,'{"type":"remove"}');
    raise exception 'Unrelated member removed a booth.'; exception when insufficient_privilege then null; end;
  perform pg_temp.remove_booth_actor(v_owner);
  begin perform public.execute_field_booth_action(v_team,v_event,v_owner,v_operation,v_booth2,v_day2,v_versions-v_task2::text,'{"type":"remove"}');
    raise exception 'Incomplete roster removed a booth.'; exception when serialization_failure then null; end;

  -- Guard a task in the second internal change payload, after the first 100 would have been archived.
  reset role;
  select id into strict v_protected from public.booth_tasks where event_booth_id=v_booth2 order by id desc limit 1;
  insert into private.field_booth_purchase_receipts(id,team_id,event_id,event_day,booth_group_id,hall_id,booth_code,actor_id,outcome,note,products,image_paths)
    values(v_receipt,v_team,v_event,v_day2,v_booth2,v_hall,'A-01',v_owner,'partial','','[]','{}');
  insert into private.field_booth_purchase_members(receipt_id,task_id,product_key,customer_name,requested)
    values(v_receipt,v_protected,'Snack','Pending',1);
  set local role authenticated;
  begin perform public.execute_field_booth_action(v_team,v_event,v_owner,v_operation,v_booth2,v_day2,v_versions,'{"type":"remove"}');
    exception when check_violation then v_denied:=true; end;
  reset role;
  if not v_denied or (select count(*) from public.booth_tasks where event_booth_id=v_booth2 and archived_at is null)<>102
    or exists(select 1 from private.field_booth_action_receipts where operation_id=v_operation)
    or exists(select 1 from public.field_booth_deferrals where booth_id=v_booth2 and resolution is not null) then
    raise exception 'Partial booth removal survived a late failure.'; end if;
  update private.field_booth_purchase_members set active=false where receipt_id=v_receipt;
  set local role authenticated;
  v_result:=public.execute_field_booth_action(v_team,v_event,v_owner,v_operation,v_booth2,v_day2,v_versions,'{"type":"remove"}');
  if v_result->>'changedCount' is distinct from '102' or public.execute_field_booth_action(v_team,v_event,v_owner,v_operation,v_booth2,v_day2,v_versions,'{"type":"remove"}') is distinct from v_result then
    raise exception 'Large removal or exact replay failed.'; end if;
  reset role;
  if exists(select 1 from public.booth_tasks where event_booth_id=v_booth2 and archived_at is null)
    or not exists(select 1 from public.field_booth_deferrals where booth_id=v_booth2 and resolution='cancelled')
    or not exists(select 1 from public.purchase_records where id=v_purchase_id and note='Original receipt')
    or not exists(select 1 from public.event_booths where id=v_booth2)
    or (select count(*) from public.source_requests where event_booth_id=v_booth2)<>102
    or not exists(select 1 from public.booth_tasks where event_booth_id=v_booth1 and archived_at is null) then
    raise exception 'Deletion changed source orders, map, purchase history, other booths or reminders.'; end if;

  set local role authenticated;
  v_result:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task1,'version','1',
    'quantity',1,'unitPriceMinor',500,'resultStatus','purchased','note','Settled'));
  perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','confirm','taskId',v_task1,
    'purchaseId',v_result->>'purchaseId','reviewRevision',null));
  v_result:=public.field_formal_settlement_report(v_team,v_event,v_day1);
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','freeze','day',v_day1,'expectedRevision',v_result->>'revision'));
  select jsonb_object_agg(id::text,version::text) into v_versions from public.booth_tasks where event_booth_id=v_booth1;
  begin perform public.execute_field_booth_action(v_team,v_event,v_owner,gen_random_uuid(),v_booth1,v_day1,v_versions,'{"type":"remove"}');
    raise exception 'Settled day allowed deletion.'; exception when check_violation then null; end;
  reset role;
end $$;
select 'Atomic booth removal preserves maps and receipts, cancels visits, protects settled days and rolls back earlier chunks.' as verification;
rollback;
