-- Exercise the single-product editor and its move in a rollback transaction.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.single_edit_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.single_edit_entry_item(p_task uuid,p_name text) returns jsonb
language sql immutable as $$
  select jsonb_build_object('taskId',p_task,'name',p_name,'referenceUnitPriceMinor',500,'quantity',1,
    'maxUnitPriceMinor',600,'images','[]'::jsonb);
$$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_other_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_other_template uuid:=gen_random_uuid();
  v_task uuid:=gen_random_uuid();
  v_companion uuid:=gen_random_uuid();
  v_blocker uuid:=gen_random_uuid();
  v_op uuid:=gen_random_uuid();
  v_day date:=date '2099-12-20';
  v_map uuid;
  v_destination_map uuid;
  v_same_day_other_map uuid;
  v_source_booth uuid;
  v_target_a uuid;
  v_target_b uuid;
  v_blocked_a uuid;
  v_blocked_b uuid;
  v_wrong_hall_b uuid;
  v_image text;
  v_item jsonb;
  v_edit jsonb;
  v_receipt jsonb;
  v_row jsonb;
  v_original jsonb;
  v_revision text;
  v_purchase jsonb;
  v_record_task jsonb;
  v_report jsonb;
  v_frozen jsonb;
  v_freeze_id uuid;
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Single product edit fixture",
    "numbering":{"format":"hyphenated","numberWidth":2},"cells":[
      {"id":"single-01","prefix":"T","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},
      {"id":"split-02","prefix":"T","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.4,"y":0.1,"width":0.2,"height":0.2}},
      {"id":"split-03","prefix":"T","number":3,"split":"double","splitDirection":"vertical","geometry":{"x":0.7,"y":0.1,"width":0.2,"height":0.2}}
    ]}';
begin
  insert into auth.users(id) values(v_owner),(v_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Single product edit verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Manager','member'),(v_team,v_guest,'member','Day guest','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Single product edit fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East'),(v_other_hall,v_team,v_venue,'West');

  set local role authenticated;
  perform pg_temp.single_edit_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1,v_day+2],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,
    jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East'),null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_other_template,0,v_file,
    jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_other_hall,'hallName','West'),null,gen_random_uuid());
  v_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
  v_same_day_other_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day+1)->>'published_map_id')::uuid;
  v_destination_map:=(public.apply_activity_map_for_day(v_team,v_event,v_other_hall,v_other_template,1,0,gen_random_uuid(),v_day+1)->>'published_map_id')::uuid;
  select id into strict v_source_booth from public.event_booths where event_map_id=v_map and normalized_booth_code='T-01';
  select id into strict v_target_a from public.event_booths where event_map_id=v_destination_map and normalized_booth_code='T-03a';
  select id into strict v_target_b from public.event_booths where event_map_id=v_destination_map and normalized_booth_code='T-03b';
  select id into strict v_blocked_a from public.event_booths where event_map_id=v_destination_map and normalized_booth_code='T-02a';
  select id into strict v_blocked_b from public.event_booths where event_map_id=v_destination_map and normalized_booth_code='T-02b';
  select id into strict v_wrong_hall_b from public.event_booths where event_map_id=v_same_day_other_map and normalized_booth_code='T-03b';
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_guest,v_day);

  set local role authenticated;
  perform pg_temp.single_edit_actor(v_owner);
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_source_booth,
    'boothName','Source circle','customerName','Original customer','priority','normal','items',jsonb_build_array(
      pg_temp.single_edit_entry_item(v_task,'Original item'),pg_temp.single_edit_entry_item(v_companion,'Companion item'))));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_blocked_b,
    'customerName','Other customer','priority','normal','items',jsonb_build_array(pg_temp.single_edit_entry_item(v_blocker,'Independent half'))));
  reset role;
  select to_jsonb(r) into strict v_original from public.source_requests r
    join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id) where t.id=v_task;

  set local role authenticated;
  perform pg_temp.single_edit_actor(v_owner);
  v_image:=concat_ws('/',v_team,v_event,v_task,v_owner||'-'||gen_random_uuid()||'.png');
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_image,v_owner::text);
  v_item:=jsonb_build_object('taskId',v_task,'version','1');
  v_edit:=jsonb_build_object('type','edit','items',jsonb_build_array(v_item),
    'product',jsonb_build_object('itemName','Edited item','quantityRequested',3,'referenceUnitPriceMinor',800,'maxUnitPriceMinor',850),
    'productImages',jsonb_build_array(v_image),'targetDay',v_day+1,'boothCode','T-03ab','targetBoothId',v_target_a,
    'targetJoinedBoothId',v_target_b,'boothName','Joined destination circle','expectedBoothName',null);
  v_revision:=public.field_snapshot(v_team,v_event)->>'revision';

  perform pg_temp.single_edit_actor(v_guest);
  begin
    perform public.field_task_location_command(v_team,v_event,v_op,v_edit-'targetDay'-'boothCode'-'targetBoothId'-'targetJoinedBoothId'-'boothName'-'expectedBoothName');
    raise exception 'A day guest could edit product fields on their own day.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.single_edit_actor(v_owner);
  begin
    perform public.field_task_location_command(v_team,v_event,v_op,jsonb_set(v_edit,'{items,0,version}','"2"'));
    raise exception 'A stale task version was accepted.';
  exception when serialization_failure then null; end;
  begin
    perform public.field_task_location_command(v_team,v_event,v_op,v_edit||jsonb_build_object('targetJoinedBoothId',v_wrong_hall_b));
    raise exception 'A pair spanning two halls was accepted.';
  exception when invalid_parameter_value or insufficient_privilege or exclusion_violation then null; end;
  begin
    perform public.field_task_location_command(v_team,v_event,v_op,v_edit||jsonb_build_object('boothCode','T-02ab',
      'targetBoothId',v_blocked_a,'targetJoinedBoothId',v_blocked_b));
    raise exception 'A joined booth overlapped an active independent task.';
  exception when exclusion_violation then null; end;
  begin
    perform public.field_task_location_command(v_team,v_event,v_op,jsonb_set(v_edit,'{expectedBoothName}','"Someone else"'));
    raise exception 'A stale circle name was overwritten.';
  exception when serialization_failure then null; end;
  if public.field_snapshot(v_team,v_event)->>'revision' is distinct from v_revision
    or not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_task::text
      and task @> jsonb_build_object('taskVersion','1','itemName','Original item','quantityRequested',1,'eventBoothId',v_source_booth,
        'boothName','Source circle','productImages','[]'::jsonb))
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_image) then
    raise exception 'A rejected edit wrote part of the command or exposed an unattached file.';
  end if;

  v_receipt:=public.field_task_location_command(v_team,v_event,v_op,v_edit);
  if v_receipt->>'revision' is distinct from ((v_revision::bigint+1)::text) or v_receipt->>'updatedCount' is distinct from '1'
    or public.field_task_location_command(v_team,v_event,v_op,v_edit) is distinct from v_receipt then
    raise exception 'Combined edits did not increment once or preserve an exact receipt: %',v_receipt;
  end if;
  begin
    perform public.field_task_location_command(v_team,v_event,v_op,jsonb_set(v_edit,'{product,itemName}','"Different replay"'));
    raise exception 'A used operation ID accepted a different edit.';
  exception when unique_violation then null; end;
  select task into strict v_row from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_task::text;
  if not (v_row @> jsonb_build_object('taskVersion','2','eventMapId',v_destination_map,'eventDay',v_day+1,'hallName','West',
      'boothCode','T-03ab','joinedBoothIds',jsonb_build_array(v_target_a,v_target_b),'boothName','Joined destination circle',
      'customerName','Original customer','itemName','Edited item','quantityRequested',3,'referenceUnitPriceMinor',800,
      'maxUnitPriceMinor',850,'productImages',jsonb_build_array(jsonb_build_object('path',v_image))))
    or not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_companion::text
      and task->>'customerDemandId'=v_row->>'customerDemandId'
      and task @> jsonb_build_object('taskVersion','1','eventBoothId',v_source_booth,'boothName','Source circle','itemName','Companion item'))
    or not exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_image) then
    raise exception 'The combined edit lost product details, selected hall, joined halves, attachment access, or sibling integrity: %',v_row;
  end if;
  if not (public.list_field_task_activity(v_team,v_event,v_day+1,null)->'entries' @> jsonb_build_array(jsonb_build_object(
      'command','field_task_edit','revision',v_receipt->>'revision','tasks',jsonb_build_array(jsonb_build_object(
        'taskId',v_task,'taskLabel','Edited item','toEventDay',v_day+1,'toBoothCode','T-03ab'))))) then
    raise exception 'Task history did not record the combined edit and destination.';
  end if;
  reset role;
  if (select to_jsonb(r) from public.source_requests r join public.booth_tasks t
      on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id) where t.id=v_task) is distinct from v_original then
    raise exception 'The single-item edit modified its original source row.';
  end if;

  set local role authenticated;
  perform pg_temp.single_edit_actor(v_owner);
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','relocate',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_companion,'version','1')),'targetDay',v_day+2));
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','edit',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_companion,'version','2')),
    'product',jsonb_build_object('itemName','Unmapped edit','referenceUnitPriceMinor',null,'maxUnitPriceMinor',null)));
  if not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_companion::text
    and task @> jsonb_build_object('eventDay',v_day+2,'boothIsMapped',false,'itemName','Unmapped edit',
      'referenceUnitPriceMinor',null,'maxUnitPriceMinor',null)) then
    raise exception 'An existing unmapped task could not edit product fields or clear optional prices.';
  end if;

  for v_record_task in select task from public.list_demand_tasks(v_team,v_event) task
    where task->>'taskId' in (v_task::text,v_blocker::text) loop
    v_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_record_task->>'taskId',
      'version',v_record_task->>'taskVersion','quantity',(v_record_task->>'quantityRequested')::integer,
      'unitPriceMinor',500,'resultStatus','purchased','note',''));
    perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','confirm',
      'taskId',v_record_task->>'taskId','purchaseId',v_purchase->>'purchaseId','reviewRevision',null));
  end loop;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','edit',
      'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version','3')),
      'product',jsonb_build_object('quantityRequested',4),'productImages','[]'::jsonb));
    raise exception 'A purchased product allowed its requested quantity to change.';
  exception when check_violation then null; end;
  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day+1);
  v_freeze_id:=(public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','freeze','day',v_day+1,
    'expectedRevision',v_report->>'revision'))->>'versionId')::uuid;
  v_frozen:=public.field_formal_settlement_report(v_team,v_event,v_day+1,v_freeze_id);
  if not (v_frozen#>'{version,lines}' @> jsonb_build_array(jsonb_build_object('taskId',v_task,'itemName','Edited item',
      'quantityRequested',3,'actualMinor','1500'))) then
    raise exception 'Settlement did not preserve the updated requested values and actual purchase.';
  end if;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','edit',
      'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version','3')),'productImages','[]'::jsonb));
    raise exception 'A frozen activity day accepted a product image edit.';
  exception when check_violation then null; end;
  if public.field_formal_settlement_report(v_team,v_event,v_day+1,v_freeze_id) is distinct from v_frozen then
    raise exception 'A rejected edit changed settlement history.';
  end if;
  reset role;
end;
$$;

select 'Single-product edit verified atomic product, picture and joined-booth changes, precise hall selection, permission and version guards, safe replay, legacy unmapped editing and immutable settlement.' as verification;
rollback;
