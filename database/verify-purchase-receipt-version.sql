-- Exercise new and historical purchase receipts without retaining fixture data.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_outsider uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_template_version uuid:=gen_random_uuid();
  v_map uuid:=gen_random_uuid();
  v_booth uuid:=gen_random_uuid();
  v_request uuid:=gen_random_uuid();
  v_task uuid:=gen_random_uuid();
  v_legacy_purchase uuid:=gen_random_uuid();
  v_legacy_op uuid:=gen_random_uuid();
  v_new_op uuid:=gen_random_uuid();
  v_legacy_revision bigint;
  v_geometry constant jsonb:='{"x":0.1,"y":0.1,"width":0.2,"height":0.2}';
  v_legacy_command jsonb:=jsonb_build_object('type','record','taskId',v_task,'version','1',
    'quantity',2,'unitPriceMinor',null,'resultStatus','purchased','note','');
  v_new_command jsonb:=v_legacy_command||jsonb_build_object('version','2','unitPriceMinor',420);
  v_legacy_receipt jsonb;
  v_new_receipt jsonb;
begin
  insert into auth.users(id) values(v_owner),(v_outsider);
  insert into public.teams(id,name,created_by) values(v_team,'Purchase receipt verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind)
    values(v_team,v_owner,'owner','Owner','member');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Purchase receipt fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Receipt venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Receipt hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Receipt template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_template_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name)
    values(v_map,v_team,v_event,v_hall,v_template_version,'Receipt map');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_event,v_map,'one','A-01',v_geometry);
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,
    quantity_requested,event_booth_id) values(v_request,v_team,v_event,repeat('a',64),'A-01','Receipt item',2,v_booth);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
    values(v_task,v_team,v_event,v_request,v_booth);
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);

  -- Match the purchase, event change and response stored by the prior deployment.
  insert into public.purchase_records(id,team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,note,recorded_by)
    values(v_legacy_purchase,v_team,v_event,v_task,v_request,2,null,'purchased','',v_owner);
  update public.booth_tasks set execution_status='done',result_status='purchased',version=2 where id=v_task;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(v_team,v_event,v_legacy_op,'field_record',jsonb_build_array(
      jsonb_build_object('entity','booth_task','entityId',v_task,'action','upsert'),
      jsonb_build_object('entity','purchase_record','entityId',v_legacy_purchase,'action','upsert')))
    returning revision into v_legacy_revision;
  v_legacy_receipt:=jsonb_build_object('revision',v_legacy_revision::text,'taskId',v_task,'purchaseId',v_legacy_purchase);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(v_team,v_event,v_legacy_op,v_owner,'field_record',encode(sha256(convert_to(v_legacy_command::text,'UTF8')),'hex'),
      'accepted',v_legacy_revision,v_legacy_receipt);

  set local role authenticated;
  v_new_receipt:=public.field_command(v_team,v_event,v_new_op,v_new_command);
  if v_new_receipt->>'taskVersion' is distinct from '3'
    or v_new_receipt->>'taskId' is distinct from v_task::text or v_new_receipt->>'purchaseId' is null
    or public.field_command(v_team,v_event,v_new_op,v_new_command) is distinct from v_new_receipt then
    raise exception 'New or replayed purchase lost its task version or identity.';
  end if;
  if public.field_command(v_team,v_event,v_legacy_op,v_legacy_command) is distinct from
      (v_legacy_receipt||jsonb_build_object('taskVersion','2')) then
    raise exception 'An old receipt was not enriched with its original accepted task version.';
  end if;
  begin
    perform public.field_command(v_team,v_event,v_legacy_op,v_legacy_command||jsonb_build_object('note','Changed'));
    raise exception 'A historical operation ID accepted a changed command.';
  exception when unique_violation then null; end;

  perform set_config('request.jwt.claim.sub',v_outsider::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_outsider,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_command(v_team,v_event,v_legacy_op,v_legacy_command);
    raise exception 'An outsider accessed a historical purchase receipt.';
  exception when insufficient_privilege then null; end;
  reset role;

  if (select response from public.operation_receipts where team_id=v_team and event_id=v_event and op_id=v_legacy_op)
      is distinct from v_legacy_receipt
    or (select response from public.operation_receipts where team_id=v_team and event_id=v_event and op_id=v_new_op)
      is distinct from v_new_receipt
    or (select count(*) from public.purchase_records where team_id=v_team and event_id=v_event and task_id=v_task)<>2
    or (select version from public.booth_tasks where id=v_task)<>3 then
    raise exception 'Replay changed historical receipts, purchases or the current task version.';
  end if;
end;
$$;

select 'Purchase receipt versions verified for new writes and historical retries without duplicating purchases or rewriting receipts.' as verification;
rollback;
