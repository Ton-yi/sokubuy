-- Verify grouped entry, privacy, and compatibility without retaining fixtures.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.task_entry_test_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_day_guest uuid:=gen_random_uuid();
  v_other_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_empty_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_map uuid;
  v_other_map uuid;
  v_booth uuid;
  v_other_booth uuid;
  v_item uuid:=gen_random_uuid();
  v_second_item uuid:=gen_random_uuid();
  v_legacy_task uuid;
  v_group uuid:=gen_random_uuid();
  v_invalid_group uuid:=gen_random_uuid();
  v_imported_customer uuid:=gen_random_uuid();
  v_other_customer uuid:=gen_random_uuid();
  v_day date:=date '2099-12-02';
  v_other_day date:=v_day+1;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Entry fixture","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"single","prefix":"F","number":8,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]}';
  v_product_photo text;
  v_booth_photo text;
  v_invalid_photo text;
  v_command jsonb;
  v_second jsonb;
  v_receipt jsonb;
  v_purchase jsonb;
  v_catalog jsonb;
  v_task jsonb;
  v_line jsonb;
begin
  if has_function_privilege('anon','public.task_entry_add(uuid,uuid,uuid,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.task_entry_catalog(uuid,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.task_entry_add(uuid,uuid,uuid,jsonb)','EXECUTE')
    or has_table_privilege('authenticated','private.customer_demands','INSERT')
    or has_table_privilege('authenticated','private.booth_task_notes','SELECT') then
    raise exception 'Desktop entry exposes a private operation.';
  end if;

  insert into auth.users(id) values(v_owner),(v_day_guest),(v_other_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Task entry verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),
    (v_team,v_day_guest,'member','Day guest','event_guest'),
    (v_team,v_other_guest,'member','Other day guest','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Task entry fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East'),(v_empty_hall,v_team,v_venue,'North');
  insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name) values
    (v_imported_customer,v_team,'external.example','101','  Imported customer  '),
    (v_other_customer,v_team,'external.example','102','Unrelated customer');

  set local role authenticated;
  perform pg_temp.task_entry_test_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_other_day],0);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_empty_hall,gen_random_uuid(),v_day);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,gen_random_uuid());
  v_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
  v_other_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_other_day)->>'published_map_id')::uuid;
  select id into strict v_booth from public.event_booths where event_map_id=v_map;
  select id into strict v_other_booth from public.event_booths where event_map_id=v_other_map;
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_day_guest,v_day),(v_team,v_event,v_other_guest,v_other_day);

  v_product_photo:=concat_ws('/',v_team,v_event,v_booth,v_item,v_owner||'-'||gen_random_uuid()||'.png');
  v_booth_photo:=concat_ws('/',v_team,v_event,v_booth,'note',v_owner||'-'||gen_random_uuid()||'.png');
  v_invalid_photo:=concat_ws('/',v_team,v_event,v_other_booth,v_item,v_owner||'-'||gen_random_uuid()||'.png');
  v_command:=jsonb_build_object('boothId',v_booth,'customerName','Imported customer','priority','high',
    'boothNote',jsonb_build_object('text','Ask for the new edition','images',jsonb_build_array(v_booth_photo),'version',null),
    'items',jsonb_build_array(jsonb_build_object('taskId',v_item,'name','New book','referenceUnitPriceMinor',500,'quantity',2,
      'maxUnitPriceMinor',650,'images',jsonb_build_array(v_product_photo)),
      jsonb_build_object('taskId',v_second_item,'name','Pin','referenceUnitPriceMinor',null,'quantity',1,'maxUnitPriceMinor',400,'images','[]'::jsonb)));

  set local role authenticated;
  perform pg_temp.task_entry_test_actor(v_day_guest);
  v_catalog:=public.task_entry_catalog(v_team,v_event);
  if (v_catalog->'days') is distinct from jsonb_build_array(v_day) or v_catalog->>'canAdd' is distinct from 'false'
    or v_catalog->'customers' is distinct from '[]'::jsonb or jsonb_array_length(v_catalog->'halls')<>2 then
    raise exception 'A day participant catalog revealed other days or team names.';
  end if;
  begin
    perform public.task_entry_add(v_team,v_event,v_group,v_command);
    raise exception 'A runner can submit a desktop batch.';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_product_photo,v_day_guest::text);
    raise exception 'A runner can stage desktop entry attachments.';
  exception when insufficient_privilege then null; end;

  perform pg_temp.task_entry_test_actor(v_owner);
  v_catalog:=public.task_entry_catalog(v_team,v_event);
  if v_catalog->>'canAdd' is distinct from 'true'
    or (to_regclass('public.team_customer_presets') is null
      and (not (v_catalog->'customers' ? 'Imported customer') or not (v_catalog->'customers' ? 'Unrelated customer')))
    or (to_regclass('public.team_customer_presets') is not null
      and ((v_catalog->'customers' ? 'Imported customer') or (v_catalog->'customers' ? 'Unrelated customer')))
    or jsonb_array_length(v_catalog->'halls')<>3
    or not (v_catalog->'halls' @> jsonb_build_array(jsonb_build_object('id',v_empty_hall,'booths','[]'::jsonb)))
    or not (v_catalog->'halls' @> jsonb_build_array(jsonb_build_object('id',v_hall,'day',v_day,'booths',
      jsonb_build_array(jsonb_build_object('id',v_booth,'code','F-08','prefix','F','number',8,'suffix',''))))) then
    raise exception 'The manager catalog did not project live booth numbering, empty halls and reusable names.';
  end if;
  insert into storage.objects(bucket_id,name,owner_id) values ('stallrun-demand-images',v_product_photo,v_owner::text),
    ('stallrun-demand-images',v_booth_photo,v_owner::text),('stallrun-demand-images',v_invalid_photo,v_owner::text);
  if exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name in (v_product_photo,v_booth_photo)) then
    raise exception 'Unlinked staged images are readable.';
  end if;
  begin
    perform public.task_entry_add(v_team,v_event,v_invalid_group,jsonb_set(v_command,'{items,1,quantity}','0'));
    raise exception 'A batch accepted an invalid second line.';
  exception when invalid_parameter_value then null; end;
  if exists(select 1 from public.booth_tasks where id in (v_item,v_second_item))
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name in (v_product_photo,v_booth_photo)) then
    raise exception 'An invalid second line left a partial demand or visible attachment.';
  end if;
  begin
    perform public.task_entry_add(v_team,v_event,v_invalid_group,jsonb_set(v_command,'{items,0,images}',jsonb_build_array(v_invalid_photo)));
    raise exception 'A batch accepted a staged image from another booth.';
  exception when foreign_key_violation then null; end;

  v_receipt:=public.task_entry_add(v_team,v_event,v_group,v_command);
  if v_receipt->'taskIds' is distinct from jsonb_build_array(v_item,v_second_item)
    or public.task_entry_add(v_team,v_event,v_group,v_command) is distinct from v_receipt then
    raise exception 'Atomic entry did not return stable task IDs on retry.';
  end if;
  begin
    perform public.task_entry_add(v_team,v_event,v_group,jsonb_set(v_command,'{priority}','"low"'));
    raise exception 'A used operation ID accepted another payload.';
  exception when unique_violation then null; end;

  v_second:=(v_command-'boothNote')||jsonb_build_object('customerName',' New customer ', 'items',
    jsonb_build_array(jsonb_set(v_command->'items'->1,'{taskId}',to_jsonb(gen_random_uuid()))));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),v_second);
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_set(
    jsonb_set(v_second,'{customerName}','"New customer"'),'{items,0,taskId}',to_jsonb(gen_random_uuid())));
  begin
    perform public.task_entry_add(v_team,v_event,gen_random_uuid(),
      jsonb_set(v_second,'{items,0,taskId}',to_jsonb(gen_random_uuid()))||jsonb_build_object('boothNote',
        jsonb_build_object('text','stale','images','[]'::jsonb,'version',null)));
    raise exception 'A stale shared note edit was applied.';
  exception when sqlstate 'PT409' then null; end;

  perform pg_temp.task_entry_test_actor(v_other_guest);
  if exists(select 1 from public.list_demand_tasks(v_team,v_event))
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name in (v_product_photo,v_booth_photo))
    or public.task_entry_catalog(v_team,v_event)->'customers' is distinct from '[]'::jsonb then
    raise exception 'Another day could read the new tasks, names or images.';
  end if;
  perform pg_temp.task_entry_test_actor(v_day_guest);
  select task into strict v_task from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_item::text;
  if v_task->>'customerDemandId' is distinct from v_group::text or v_task->>'referenceUnitPriceMinor' is distinct from '500'
    or v_task->>'maxUnitPriceMinor' is distinct from '650' or v_task->>'priority' is distinct from 'high'
    or v_task->'requestImage'->0->>'path' is distinct from v_product_photo
    or v_task->'boothTaskNote'->'images'->0->>'path' is distinct from v_booth_photo
    or v_task->'boothTaskNote'->>'text' is distinct from 'Ask for the new edition'
    or (select count(*) from storage.objects where bucket_id='stallrun-demand-images' and name in (v_product_photo,v_booth_photo))<>2 then
    raise exception 'The field reader lost grouped demand, price, or authorized attachments.';
  end if;
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','images','items',
    jsonb_build_array(jsonb_build_object('taskId',v_item,'version','1')),'requestImages',jsonb_build_array(v_product_photo)));
  v_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_item,
    'version','2','quantity',2,'unitPriceMinor',700,'resultStatus','purchased','note','Bought both'));
  if not exists(select 1 from public.booth_tasks t where t.id=v_item and t.exception_flags @> array['price_exceeds_limit'])
    or v_purchase->>'purchaseId' is null then
    raise exception 'Field purchase did not retain the per-line unit price cap.';
  end if;
  select line into strict v_line from jsonb_array_elements(public.field_reconciliation_report(v_team,v_event,v_day)->'lines') line
    where line->>'taskId'=v_item::text;
  if v_line->>'referencePriceMinor' is distinct from '500' or v_line->>'plannedMinor' is distinct from '1000'
    or v_line->>'unitPriceMinor' is distinct from '700' or v_line->>'actualMinor' is distinct from '1400'
    or exists(select 1 from jsonb_array_elements(public.field_reconciliation_report(v_team,v_event,v_day)->'lines') line
      where line->>'taskId'=v_second_item::text and (line->>'referencePriceMinor' is not null or line->>'plannedMinor' is not null))
    or not ((public.list_field_task_activity(v_team,v_event,v_day,'created',null,20)->'entries') @>
      jsonb_build_array(jsonb_build_object('command','task_entry_add','taskCount',2))) then
    raise exception 'Reconciliation or activity log did not preserve the desktop task details.';
  end if;
  perform pg_temp.task_entry_test_actor(v_owner);
  v_legacy_task:=(public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','add','boothId',v_other_booth,
    'itemName','Legacy addition','quantity',1,'unitPriceMinor',100,'customerName','Legacy customer','note',''))->>'taskId')::uuid;
  if not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_legacy_task::text
    and task->>'unitLabel'='件' and task->>'maxUnitPriceMinor'='100' and not (task ? 'customerDemandId')) then
    raise exception 'Legacy additions changed shape.';
  end if;
  reset role;
  if exists(select 1 from public.source_requests where customer_demand_id=v_group and unit_label is not null)
    or not exists(select 1 from private.customer_demands where id=v_group and customer_id=v_imported_customer)
    or (select count(*) from private.demand_customers where team_id=v_team and display_name='New customer')<>1
    or (select count(*) from private.customer_demands where team_id=v_team)<>3 then
    raise exception 'Local name reuse or imported customer mapping failed.';
  end if;
end;
$$;

select 'Desktop task entry verified atomic batch, idempotency, day and image access, customer reuse and existing reconciliation.' as verification;
rollback;
