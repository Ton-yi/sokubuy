-- Run after field-handoff-settlement.sql as administrator. All fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid(); v_receiver uuid:=gen_random_uuid();
  v_other uuid:=gen_random_uuid(); v_outsider uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid(); v_map_version uuid:=gen_random_uuid();
  v_map uuid:=gen_random_uuid(); v_booth uuid:=gen_random_uuid(); v_customer uuid:=gen_random_uuid();
  v_request uuid:=gen_random_uuid(); v_task uuid:=gen_random_uuid(); v_op uuid:=gen_random_uuid();
  v_geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_receipt jsonb; v_payload jsonb; v_report jsonb; v_final jsonb;
begin
  insert into auth.users(id) values(v_owner),(v_runner),(v_receiver),(v_other),(v_outsider);
  insert into public.teams(id,name,created_by) values(v_team,'Handoff verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Owner'),(v_team,v_runner,'member','Runner'),
    (v_team,v_receiver,'member','Receiver'),(v_team,v_other,'member','Other runner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Temporary handoff event');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (v_team,v_event,v_owner,'lead'),(v_team,v_event,v_runner,'runner'),
    (v_team,v_event,v_receiver,'runner'),(v_team,v_event,v_other,'runner');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Handoff venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Handoff hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Handoff template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_map_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name)
    values(v_map,v_team,v_event,v_hall,v_map_version,'Handoff map');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry)
    values(v_booth,v_team,v_event,v_map,'one','A-01',v_geometry);
  insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name)
    values(v_customer,v_team,'handoff.test','customer-one','Customer');
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,
    quantity_requested,max_unit_price_minor,event_booth_id,customer_id,unit_label)
    values(v_request,v_team,v_event,repeat('a',64),'A-01','Book',2,300,v_booth,v_customer,'件');
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
    values(v_task,v_team,v_event,v_request,v_booth);

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','claim','items',
    jsonb_build_array(jsonb_build_object('taskId',v_task,'version','1'))));
  v_receipt:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','mark',
    'taskId',v_task,'version','2','mark','partial'));
  if v_receipt->>'taskVersion' is distinct from '3' then raise exception 'Provisional mark lacks confirmed task version.'; end if;
  v_payload:=jsonb_build_object('type','handoff','taskId',v_task,'version','3','assigneeId',v_receiver);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),v_payload||jsonb_build_object('assigneeId',v_outsider));
    raise exception 'Transfer accepted an outsider.';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',v_other::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_other,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),v_payload);
    raise exception 'An unrelated runner could reassign another member’s task.';
  exception when serialization_failure then null; end;
  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  v_receipt:=public.field_command(v_team,v_event,v_op,v_payload);
  if v_receipt->>'taskVersion' is distinct from '4' or public.field_command(v_team,v_event,v_op,v_payload) is distinct from v_receipt
    or not exists(select 1 from public.booth_tasks where id=v_task and assigned_to=v_receiver and provisional_result='partial') then
    raise exception 'Transfer did not preserve the provisional result and idempotent receipt.';
  end if;

  perform set_config('request.jwt.claim.sub',v_receiver::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_receiver,'role','authenticated','is_anonymous',false)::text,true);
  perform public.field_command(v_team,v_event,gen_random_uuid(),v_payload||'{"version":"4","assigneeId":null}');
  if not exists(select 1 from public.booth_tasks where id=v_task and assigned_to is null and version=5 and provisional_result='partial') then
    raise exception 'Task release did not return an unfinished task to the shared list.';
  end if;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','claim','items',
    jsonb_build_array(jsonb_build_object('taskId',v_task,'version','5'))));
  reset role;
  update public.team_members set status='revoked' where (team_id,user_id)=(v_team,v_receiver);
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  perform public.field_command(v_team,v_event,gen_random_uuid(),v_payload||jsonb_build_object('version','6','assigneeId',v_runner));

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_settlement_report(v_team,v_event);
    raise exception 'A runner could request manager-only settlement details.';
  exception when insufficient_privilege then null; end;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task,
    'version','7','quantity',1,'unitPriceMinor',null,'resultStatus','partial','note','Unknown price'));

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_report:=public.field_settlement_report(v_team,v_event);
  if v_report->'settlementId' is distinct from 'null'::jsonb or v_report->'lines'->0->'amountMinor' is distinct from 'null'::jsonb
    or v_report->'lines'->0->>'customerId' is distinct from v_customer::text then
    raise exception 'Draft report changed unknown amounts or omitted the stable customer ID.';
  end if;
  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task,
    'version','8','quantity',1,'unitPriceMinor',450,'resultStatus','partial','note','Corrected price'));

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_report:=public.field_settlement_report(v_team,v_event);
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','finalize','expectedRevision',v_report->>'revision'));
  v_final:=public.field_settlement_report(v_team,v_event);
  if v_final->'settlementId' is not distinct from 'null'::jsonb or v_final->>'totalMinor' is distinct from '450'
    or v_final->'lines'->0->>'amountMinor' is distinct from '450' or v_final->'lines'->0->>'recordedBy' is distinct from v_runner::text
    or public.field_snapshot(v_team,v_event)->'canManageEvent' is distinct from 'true'::jsonb then
    raise exception 'Final settlement report does not match the immutable purchase and ledger.';
  end if;
  reset role;
  update public.team_members set display_name='Renamed runner' where (team_id,user_id)=(v_team,v_runner);
  set local role authenticated;
  if public.field_settlement_report(v_team,v_event) is distinct from v_final then
    raise exception 'Renaming a runner changed the finalized settlement export.';
  end if;
  reset role;
end $$;

set constraints all immediate;
rollback;
select 'Task handoff, release, withdrawn-assignee recovery and draft/frozen settlement checks passed.' as verification;
