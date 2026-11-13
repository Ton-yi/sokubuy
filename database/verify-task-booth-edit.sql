-- Exercise the booth editor without keeping fixture activity or storage data.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.booth_edit_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.booth_edit_item(p_task uuid,p_name text,p_images jsonb default '[]'::jsonb) returns jsonb
language sql immutable as $$
  select jsonb_build_object('taskId',p_task,'name',p_name,'referenceUnitPriceMinor',500,'quantity',1,
    'maxUnitPriceMinor',600,'images',p_images);
$$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_editor uuid:=gen_random_uuid();
  v_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_map uuid;
  v_second_map uuid;
  v_booth uuid;
  v_second_booth uuid;
  v_a uuid;
  v_b uuid;
  v_joined_booth uuid;
  v_task uuid:=gen_random_uuid();
  v_companion uuid:=gen_random_uuid();
  v_joined_task uuid:=gen_random_uuid();
  v_second_task uuid:=gen_random_uuid();
  v_entry_id uuid:=gen_random_uuid();
  v_edit_id uuid:=gen_random_uuid();
  v_day date:=date '2099-12-10';
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Booth editing fixture",
    "numbering":{"format":"compact","numberWidth":2},"cells":[
      {"id":"single-01","prefix":"T","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},
      {"id":"split-02","prefix":"T","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.4,"y":0.1,"width":0.2,"height":0.2}}
    ]}';
  v_name constant text:='  改名後　サークル';
  v_original_item_image text;
  v_original_note_image text;
  v_new_item_image text;
  v_new_note_image text;
  v_revision text;
  v_edit jsonb;
  v_receipt jsonb;
  v_row jsonb;
  v_history jsonb;
  v_report jsonb;
  v_record_task jsonb;
  v_purchase jsonb;
  v_review jsonb;
  v_freeze_id uuid;
  v_original jsonb;
begin
  if has_function_privilege('anon','public.task_booth_edit(uuid,uuid,uuid,jsonb)','EXECUTE') then
    raise exception 'Anonymous clients can execute booth edits.';
  end if;
  insert into auth.users(id) values(v_owner),(v_editor),(v_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Booth edit verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Manager','member'),(v_team,v_editor,'admin','Editor','member'),
    (v_team,v_guest,'member','Day guest','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Booth edit fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform pg_temp.booth_edit_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,gen_random_uuid());
  v_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
  v_second_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day+1)->>'published_map_id')::uuid;
  select id into strict v_booth from public.event_booths where event_map_id=v_map and normalized_booth_code='T01';
  select id into strict v_second_booth from public.event_booths where event_map_id=v_second_map and normalized_booth_code='T01';
  select id into strict v_a from public.event_booths where event_map_id=v_map and normalized_booth_code='T02a';
  select id into strict v_b from public.event_booths where event_map_id=v_map and normalized_booth_code='T02b';
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_guest,v_day+1);

  v_original_item_image:=concat_ws('/',v_team,v_event,v_booth,v_task,v_owner||'-'||gen_random_uuid()||'.png');
  v_original_note_image:=concat_ws('/',v_team,v_event,v_booth,'note',v_owner||'-'||gen_random_uuid()||'.png');
  v_new_item_image:=concat_ws('/',v_team,v_event,v_task,v_editor||'-'||gen_random_uuid()||'.png');
  v_new_note_image:=concat_ws('/',v_team,v_event,v_booth,'note',v_editor||'-'||gen_random_uuid()||'.png');

  set local role authenticated;
  perform pg_temp.booth_edit_actor(v_owner);
  insert into storage.objects(bucket_id,name,owner_id) values
    ('stallrun-demand-images',v_original_item_image,v_owner::text),('stallrun-demand-images',v_original_note_image,v_owner::text);
  perform public.task_entry_add(v_team,v_event,v_entry_id,jsonb_build_object('boothId',v_booth,'boothName','旧名',
    'boothNote',jsonb_build_object('text','Old note','images',jsonb_build_array(v_original_note_image),'version',null),
    'customerName','Original customer','priority','normal','items',jsonb_build_array(
      pg_temp.booth_edit_item(v_task,'Original item',jsonb_build_array(v_original_item_image)),
      pg_temp.booth_edit_item(v_companion,'Companion item'))));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_a,'joinedBoothId',v_b,
    'boothName','Joined original','customerName','Joined customer','priority','normal','items',
    jsonb_build_array(pg_temp.booth_edit_item(v_joined_task,'Joined item'))));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_second_booth,
    'boothName','Second day','customerName','Second-day customer','priority','normal','items',
    jsonb_build_array(pg_temp.booth_edit_item(v_second_task,'Second-day item'))));
  select (task->>'eventBoothId')::uuid into strict v_joined_booth
    from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_joined_task::text;
  reset role;
  select to_jsonb(r) into strict v_original from public.source_requests r join public.booth_tasks t on t.source_request_id=r.id where t.id=v_task;

  set local role authenticated;
  perform pg_temp.booth_edit_actor(v_editor);
  insert into storage.objects(bucket_id,name,owner_id) values
    ('stallrun-demand-images',v_new_item_image,v_editor::text),('stallrun-demand-images',v_new_note_image,v_editor::text);
  v_revision:=public.field_snapshot(v_team,v_event)->>'revision';
  v_edit:=jsonb_build_object('boothId',v_booth,'expectedEventRevision',v_revision,'boothName',v_name,
    'boothNote',jsonb_build_object('text','Edited booth note','images',jsonb_build_array(v_original_note_image,v_new_note_image)),
    'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version','1','customerName','Edited customer',
      'itemName','Edited item','quantityRequested',3,'referenceUnitPriceMinor',null,'maxUnitPriceMinor',400,
      'priority','high','note','New item note','images',jsonb_build_array(v_original_item_image,v_new_item_image)),
      jsonb_build_object('taskId',v_companion,'version','1','customerName','Edited customer','priority','high')));

  perform pg_temp.booth_edit_actor(v_guest);
  begin
    perform public.task_booth_edit(v_team,v_event,v_edit_id,v_edit);
    raise exception 'A day-only guest could update another day''s booth.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.booth_edit_actor(v_editor);
  begin
    perform public.task_booth_edit(v_team,v_event,v_edit_id,jsonb_set(v_edit,'{expectedEventRevision}','"0"'));
    raise exception 'A stale event revision was accepted.';
  exception when serialization_failure then null; end;
  begin
    perform public.task_booth_edit(v_team,v_event,v_edit_id,jsonb_set(v_edit,'{items,0,version}','"2"'));
    raise exception 'A stale task version was accepted.';
  exception when serialization_failure then null; end;
  begin
    perform public.task_booth_edit(v_team,v_event,v_edit_id,jsonb_set(v_edit,'{items,1,taskId}',to_jsonb(v_second_task)));
    raise exception 'A booth edit modified a different activity day.';
  exception when invalid_parameter_value or insufficient_privilege or serialization_failure or check_violation then null; end;
  begin
    perform public.task_booth_edit(v_team,v_event,v_edit_id,jsonb_set(v_edit,'{items,1,customerName}','"Other customer"'));
    raise exception 'A shared customer demand accepted conflicting customer names.';
  exception when invalid_parameter_value or check_violation then null; end;
  if exists(select 1 from public.list_demand_tasks(v_team,v_event) task
      where task->>'taskId'=v_task::text and (task->>'boothName'=v_name or task->>'itemName'='Edited item'))
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name in (v_new_item_image,v_new_note_image)) then
    raise exception 'A rejected multi-item edit left partial changes or linked storage.';
  end if;

  v_receipt:=public.task_booth_edit(v_team,v_event,v_edit_id,v_edit);
  if v_receipt->>'revision' is null or (v_receipt->>'revision')::bigint<=(v_revision)::bigint
    or not (v_receipt->'taskIds' @> jsonb_build_array(v_task,v_companion))
    or public.task_booth_edit(v_team,v_event,v_edit_id,v_edit) is distinct from v_receipt then
    raise exception 'The booth edit did not return a stable receipt for an exact retry.';
  end if;
  begin
    perform public.task_booth_edit(v_team,v_event,v_edit_id,jsonb_set(v_edit,'{boothName}','"Other name"'));
    raise exception 'A used booth edit operation ID accepted a different payload.';
  exception when unique_violation then null; end;
  select task into strict v_row from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_task::text;
  if not (v_row @> jsonb_build_object('taskVersion','2','boothName',v_name,'customerName','Edited customer','itemName','Edited item',
      'quantityRequested',3,'referenceUnitPriceMinor',null,'maxUnitPriceMinor',400,'priority','high','note','New item note'))
    or (v_row#>>'{requestImage,0,path}',v_row#>>'{requestImage,1,path}',v_row#>>'{boothTaskNote,text}',
        v_row#>>'{boothTaskNote,images,0,path}',v_row#>>'{boothTaskNote,images,1,path}')
      is distinct from (v_original_item_image,v_new_item_image,'Edited booth note',v_original_note_image,v_new_note_image)
    or not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_companion::text
      and task @> jsonb_build_object('boothName',v_name,'customerName','Edited customer','priority','high')) then
    raise exception 'The booth edit did not project all updated fields and retained images: %',v_row;
  end if;
  v_history:=public.list_field_task_activity(v_team,v_event,v_day,'location');
  if not (v_history->'entries' @> jsonb_build_array(jsonb_build_object('command','task_booth_edit','revision',v_receipt->>'revision',
    'actorName','Editor','tasks',jsonb_build_array(jsonb_build_object('taskId',v_task,'taskLabel','Edited item','eventDay',v_day)))))
    or v_history::text like '%New item note%' or v_history::text like '%Edited booth note%' then
    raise exception 'Task activity did not show a scoped booth edit summary.';
  end if;
  perform pg_temp.booth_edit_actor(v_guest);
  if public.list_field_task_activity(v_team,v_event,v_day+1,'location')->'entries' is distinct from '[]'::jsonb then
    raise exception 'Task activity exposed edits from another activity day.';
  end if;
  perform pg_temp.booth_edit_actor(v_editor);
  reset role;
  if (select to_jsonb(r) from public.source_requests r join public.booth_tasks t on t.source_request_id=r.id where t.id=v_task)
      is distinct from v_original then
    raise exception 'Editing a working demand mutated its original source request.';
  end if;

  set local role authenticated;
  perform pg_temp.booth_edit_actor(v_editor);
  perform public.task_booth_edit(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_joined_booth,
    'expectedEventRevision',v_receipt->>'revision','boothName','Joined edited','boothNote',jsonb_build_object('text','Joined note','images','[]'::jsonb)));
  if not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_joined_task::text
      and task->>'boothName'='Joined edited' and task#>>'{boothTaskNote,text}'='Joined note')
    or not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_second_task::text
      and task->>'boothName'='Second day')
    or exists(select 1 from jsonb_array_elements(public.task_entry_catalog(v_team,v_event)->'halls') hall,
      jsonb_array_elements(hall->'booths') booth where booth->>'id' in (v_a::text,v_b::text) and booth->>'boothName'='Joined edited') then
    raise exception 'Joined booth changes leaked to another day or a physical half.';
  end if;

  v_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task,
    'version','2','quantity',2,'unitPriceMinor',450,'resultStatus','purchased','note',''));
  if not exists(select 1 from public.booth_tasks t where t.id=v_task and t.result_status='partial'
      and t.exception_flags @> array['partial_purchase','price_exceeds_limit'] and not (t.exception_flags @> array['over_purchase'])) then
    raise exception 'Field purchase validation did not use the edited quantity and price cap.';
  end if;
  select line into strict v_row from jsonb_array_elements(public.field_reconciliation_report(v_team,v_event,v_day)->'lines') line
    where line->>'taskId'=v_task::text;
  if not (v_row @> jsonb_build_object('boothName',v_name,'customerName','Edited customer','itemName','Edited item','quantityRequested',3,
    'referencePriceMinor',null,'plannedMinor',null,'actualMinor','900','resultStatus','partial')) then
    raise exception 'Reconciliation ignored the updated demand or changed the actual purchase: %',v_row;
  end if;
  v_revision:=v_purchase->>'revision';
  begin
    perform public.task_booth_edit(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_booth,'expectedEventRevision',v_revision,
      'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version','3','quantityRequested',5))));
    raise exception 'A recorded purchase accepted edits to its commercial fields.';
  exception when check_violation then null; end;
  perform public.task_booth_edit(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_booth,'expectedEventRevision',v_revision,
    'boothName',null,'boothNote',jsonb_build_object('text','','images','[]'::jsonb),
    'items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version','3','note',null,'images','[]'::jsonb))));
  select task into strict v_row from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_task::text;
  if v_row->>'boothName' is not null or v_row->>'note' is not null or v_row->'requestImage' is distinct from '[]'::jsonb
    or coalesce(v_row#>>'{boothTaskNote,text}','')<>'' or coalesce(v_row#>'{boothTaskNote,images}','[]'::jsonb)<>'[]'::jsonb
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images'
      and name in (v_original_item_image,v_new_item_image,v_original_note_image,v_new_note_image)) then
    raise exception 'Removing attachments did not clear task and booth projections or revoke access.';
  end if;

  v_review:=public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','propose',
    'taskId',v_task,'purchaseId',v_purchase->>'purchaseId','reviewRevision',null,'quantity',2,'unitPriceMinor',460,
    'cancelled',false,'note','Receipt correction'));
  select line into strict v_row from jsonb_array_elements(public.field_reconciliation_report(v_team,v_event,v_day)->'lines') line
    where line->>'taskId'=v_task::text;
  if not (v_row->'proposal' @> jsonb_build_object('resultStatus','partial','amountMinor','920'))
    or v_row->>'actualMinor' is distinct from '900' then
    raise exception 'Reconciliation did not classify the correction against the edited quantity.';
  end if;
  perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','confirm',
    'taskId',v_task,'purchaseId',v_purchase->>'purchaseId','reviewRevision',v_review->>'revision'));
  for v_record_task in select task from public.list_demand_tasks(v_team,v_event) task
    where task->>'taskId' in (v_companion::text,v_joined_task::text) loop
    v_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_record_task->>'taskId',
      'version',v_record_task->>'taskVersion','quantity',1,'unitPriceMinor',500,'resultStatus','purchased','note',''));
    perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','confirm',
      'taskId',v_record_task->>'taskId','purchaseId',v_purchase->>'purchaseId','reviewRevision',null));
  end loop;
  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day);
  v_freeze_id:=(public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','freeze','day',v_day,
    'expectedRevision',v_report->>'revision'))->>'versionId')::uuid;
  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day,v_freeze_id);
  if not (v_report#>'{version,lines}' @> jsonb_build_array(jsonb_build_object('taskId',v_task,'itemName','Edited item',
    'customerName','Edited customer','quantityRequested',3,'actualMinor','920','resultStatus','partial'))) then
    raise exception 'The frozen settlement did not preserve the edited demand and actual purchase.';
  end if;
  begin
    perform public.task_booth_edit(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_booth,
      'expectedEventRevision',public.field_snapshot(v_team,v_event)->>'revision','boothName','Forbidden name'));
    raise exception 'A frozen day accepted a booth edit.';
  exception when check_violation then null; end;
  if public.field_formal_settlement_report(v_team,v_event,v_day,v_freeze_id) is distinct from v_report then
    raise exception 'Rejecting a frozen booth edit changed its settlement history.';
  end if;
  reset role;
end;
$$;

select 'Booth edit verified scoped atomic changes, shared and joined booth details, customer and item overlays, attachment access, purchase validation and frozen settlement history.' as verification;
rollback;
