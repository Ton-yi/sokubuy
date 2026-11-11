-- Run after field-operations.sql as administrator. All fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid();
  v_competitor uuid:=gen_random_uuid(); v_viewer uuid:=gen_random_uuid(); v_outsider uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid(); v_map_version uuid:=gen_random_uuid();
  v_map uuid:=gen_random_uuid(); v_booth uuid:=gen_random_uuid();
  v_request_one uuid:=gen_random_uuid(); v_request_two uuid:=gen_random_uuid();
  v_first uuid:=gen_random_uuid(); v_second uuid:=gen_random_uuid();
  v_claim uuid:=gen_random_uuid(); v_add uuid:=gen_random_uuid(); v_finalize uuid:=gen_random_uuid();
  v_geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_snapshot jsonb; v_row jsonb; v_payload jsonb; v_receipt jsonb; v_temp uuid;
  v_version text; v_photo text; v_old_result uuid;
begin
  insert into auth.users(id) values(v_owner),(v_runner),(v_competitor),(v_viewer),(v_outsider);
  insert into public.teams(id,name,created_by) values(v_team,'Temporary field operations verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Owner'),(v_team,v_runner,'member','Runner'),
    (v_team,v_competitor,'member','Competitor'),(v_team,v_viewer,'member','Viewer');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Temporary field operation event');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (v_team,v_event,v_owner,'lead'),(v_team,v_event,v_runner,'runner'),
    (v_team,v_event,v_competitor,'runner'),(v_team,v_event,v_viewer,'viewer');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Field venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Field hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Field map template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_map_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name)
    values(v_map,v_team,v_event,v_hall,v_map_version,'Field map');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_event,v_map,'one','A-01',v_geometry);
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,
    quantity_requested,max_unit_price_minor,event_booth_id)
    values(v_request_one,v_team,v_event,repeat('a',64),'A-01','Book one',2,300,v_booth),
          (v_request_two,v_team,v_event,repeat('a',64),'A-01','Book two',1,null,v_booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id) values
    (v_first,v_team,v_event,v_request_one,v_booth),(v_second,v_team,v_event,v_request_two,v_booth);
  v_photo:=format('%s/%s/%s/%s-%s',v_team,v_event,v_first,v_runner,gen_random_uuid());

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_snapshot:=public.field_snapshot(v_team,v_event);
  if v_snapshot->'canWrite' is distinct from 'true'::jsonb
    or v_snapshot->'canFinalize' is distinct from 'false'::jsonb
    or (v_snapshot->>'remainingCount')::integer<>2 then
    raise exception 'Runner read/write permissions or initial snapshot are wrong.';
  end if;
  if not private.field_photo_allowed(v_photo,true) or private.field_photo_allowed(v_photo||'/x',true)
    or private.field_photo_allowed(format('%s/%s/%s/%s-%s',v_team,v_event,v_first,v_owner,gen_random_uuid()),true)
    or private.field_photo_allowed(format('%s/%s/%s/%s-%s',v_team,v_event,gen_random_uuid(),v_runner,gen_random_uuid()),true) then
    raise exception 'Photo path authorization failed.';
  end if;
  v_payload:=jsonb_build_object('type','claim','items',jsonb_build_array(jsonb_build_object('taskId',v_first,'version','1')));
  v_receipt:=public.field_command(v_team,v_event,v_claim,v_payload);
  if public.field_command(v_team,v_event,v_claim,v_payload) is distinct from v_receipt then
    raise exception 'Claim retry did not return the original receipt.';
  end if;
  begin
    perform public.field_command(v_team,v_event,v_claim,v_payload||'{"extra":true}');
    raise exception 'An operation ID accepted a different payload.';
  exception when unique_violation then null; end;

  perform set_config('request.jwt.claim.sub',v_competitor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_competitor,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','claim','items',
      jsonb_build_array(jsonb_build_object('taskId',v_second,'version','1'),jsonb_build_object('taskId',v_first,'version','2'))));
    raise exception 'A second runner was able to claim a task already assigned.';
  exception when serialization_failure then null; end;
  if exists(select 1 from public.booth_tasks where id=v_second and (assigned_to is not null or version<>1)) then
    raise exception 'A conflicting batch partially claimed tasks.';
  end if;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','record','taskId',v_first,'version','2','quantity',0,'unitPriceMinor',null,'resultStatus','unavailable','note',''));
    raise exception 'A second runner recorded an assigned task.';
  exception when serialization_failure then null; end;

  perform set_config('request.jwt.claim.sub',v_viewer::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_viewer,'role','authenticated','is_anonymous',false)::text,true);
  if not private.field_photo_allowed(v_photo,false) or private.field_photo_allowed(v_photo,true)
    or (public.field_snapshot(v_team,v_event)->>'canWrite')::boolean then
    raise exception 'Viewer access was overgranted or failed to read the photo.';
  end if;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),v_payload);
    raise exception 'Viewer wrote field state.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_outsider::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_outsider,'role','authenticated','is_anonymous',false)::text,true);
  if private.field_photo_allowed(v_photo,false) then raise exception 'Outside account can read photo.'; end if;
  begin
    perform public.field_snapshot(v_team,v_event);
    raise exception 'Outside account read activity field state.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','mark','taskId',v_second,'version','1','mark','partial'));
  v_snapshot:=public.field_snapshot(v_team,v_event);
  select item into strict v_row from jsonb_array_elements(v_snapshot->'tasks') item where item->>'taskId'=v_second::text;
  if v_row->>'provisional' is distinct from 'partial' or v_row->'purchase' is distinct from 'null'::jsonb
    or v_row->'assignedTo' is distinct from 'null'::jsonb or v_row->>'resultStatus' is distinct from 'not_recorded' then
    raise exception 'Provisional mark changed purchase or assignment.';
  end if;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','record','taskId',v_second,'version','2','quantity',0,'unitPriceMinor',null,'resultStatus','unavailable','note','Sold out'));
  v_receipt:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','record','taskId',v_first,'version','2','quantity',2,'unitPriceMinor',null,'resultStatus','purchased','note','Price unknown'));
  v_old_result:=(v_receipt->>'purchaseId')::uuid;
  v_snapshot:=public.field_snapshot(v_team,v_event);
  if v_snapshot->'totalMinor' is distinct from 'null'::jsonb or (v_snapshot->>'pendingPriceCount')::integer<>1
    or (v_snapshot->>'remainingCount')::integer<>0 then raise exception 'Unknown purchase price was misrepresented.'; end if;
  select item into strict v_row from jsonb_array_elements(v_snapshot->'tasks') item where item->>'taskId'=v_second::text;
  if v_row->>'assignedTo' is distinct from v_runner::text or v_row->>'executionStatus' is distinct from 'done'
    or v_row->'provisional' is distinct from 'null'::jsonb or (v_row->'purchase'->>'amountMinor')::integer<>0 then
    raise exception 'Record on an unclaimed task did not atomically claim it and save a zero amount.';
  end if;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','finalize','expectedRevision',v_snapshot->>'revision'));
    raise exception 'Runner was able to finalize.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','finalize','expectedRevision',v_snapshot->>'revision'));
    raise exception 'Settlement accepted an unknown positive unit price.';
  exception when check_violation then null; end;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','record','taskId',v_first,'version','3','quantity',1,'unitPriceMinor',350,'resultStatus','partial','note','One left'));
  if not exists(select 1 from public.purchase_records where task_id=v_first and supersedes_record_id=v_old_result and amount_minor=350)
    or not exists(select 1 from public.purchase_records where id=v_old_result and amount_minor is null) then
    raise exception 'Correction did not preserve previous purchase.';
  end if;
  v_payload:=jsonb_build_object('type','add','boothId',v_booth,'itemName','Extra book','customerName','Last-minute customer',
    'quantity',2,'unitPriceMinor',600,'note','Late order');
  v_receipt:=public.field_command(v_team,v_event,v_add,v_payload);
  v_temp:=(v_receipt->>'taskId')::uuid;
  if public.field_command(v_team,v_event,v_add,v_payload) is distinct from v_receipt
    or not exists(select 1 from public.list_demand_tasks(v_team,v_event) r
      where r->>'taskId'=v_temp::text and r->>'customerName'='Last-minute customer' and r->>'eventMapId'=v_map::text) then
    raise exception 'Temporary order failed to appear once in the published map task list.';
  end if;
  v_version:=public.field_snapshot(v_team,v_event)->>'revision';

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','finalize','expectedRevision',v_version));
    raise exception 'Settlement accepted an unrecorded temporary order.';
  exception when check_violation then null; end;

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','record','taskId',v_temp,'version','1','quantity',2,'unitPriceMinor',600,'resultStatus','purchased','note',''));
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','finalize','expectedRevision',v_version));
    raise exception 'Settlement accepted a stale snapshot revision.';
  exception when serialization_failure then null; end;
  v_snapshot:=public.field_snapshot(v_team,v_event);
  v_payload:=jsonb_build_object('type','finalize','expectedRevision',v_snapshot->>'revision');
  v_receipt:=public.field_command(v_team,v_event,v_finalize,v_payload);
  if (v_receipt->>'totalMinor')::integer<>1550
    or public.field_command(v_team,v_event,v_finalize,v_payload) is distinct from v_receipt
    or (select count(*) from public.settlement_versions where event_id=v_event)<>1
    or (select count(*) from public.settlement_lines where event_id=v_event)<>3 then
    raise exception 'Finalized total, revisioned lines or retry behavior is wrong.';
  end if;
  if public.field_snapshot(v_team,v_event)->'finalized' is distinct from 'true'::jsonb then
    raise exception 'Finalized activity was not marked in snapshot.';
  end if;
  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','record','taskId',v_temp,'version','2','quantity',2,'unitPriceMinor',700,'resultStatus','purchased','note',''));
    raise exception 'A finalized purchase was modified.';
  exception when check_violation then null; end;
  reset role;

  if has_table_privilege('authenticated','public.booth_tasks','INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','public.purchase_records','INSERT,UPDATE,DELETE')
    or has_function_privilege('anon','public.field_command(uuid,uuid,uuid,jsonb)','EXECUTE')
    or (select count(*) from public.operation_receipts where event_id=v_event)<>8
    or (select count(*) from public.event_changes where event_id=v_event)<>8 then
    raise exception 'Field mutation grants or one-event-change-per-operation invariant are wrong.';
  end if;
end;
$$;
set constraints all immediate;
rollback;
select 'Field operations authorization, idempotency, atomic writes, photo scope, correction, and settlement passed.' as verification;
