begin;

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_buyer uuid:=gen_random_uuid();
  v_day_guest uuid:=gen_random_uuid(); v_other_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_undated uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_template_version uuid:=gen_random_uuid();
  v_map uuid:=gen_random_uuid(); v_second_map uuid:=gen_random_uuid();
  v_booth uuid:=gen_random_uuid(); v_second_booth uuid:=gen_random_uuid();
  v_request uuid:=gen_random_uuid(); v_second_request uuid:=gen_random_uuid();
  v_customer uuid:=gen_random_uuid();
  v_task uuid:=gen_random_uuid(); v_second_task uuid:=gen_random_uuid();
  v_day date:='2031-06-01'; v_second_day date:='2031-06-05';
  v_geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_payload jsonb; v_report jsonb; v_purchase jsonb; v_reconcile jsonb;
  v_freeze_op uuid:=gen_random_uuid(); v_proposal_op uuid:=gen_random_uuid(); v_approve_op uuid:=gen_random_uuid();
  v_frozen jsonb; v_before jsonb; v_after jsonb; v_prop jsonb; v_stale jsonb;
  v_version uuid; v_new_version uuid; v_task_version text;
begin
  insert into auth.users(id) values(v_owner),(v_buyer),(v_day_guest),(v_other_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Formal ledger verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Manager','member'),(v_team,v_buyer,'member','Buyer','member'),
    (v_team,v_day_guest,'member','Day one reviewer','event_guest'),(v_team,v_other_guest,'member','Day two reviewer','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Ledger event'),(v_undated,v_team,'Undated ledger');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day),(v_team,v_event,v_second_day);
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_day_guest,v_day),(v_team,v_event,v_other_guest,v_second_day);
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Frozen venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Frozen hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Ledger template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_template_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,event_day,name) values
    (v_map,v_team,v_event,v_hall,v_template_version,v_day,'Day 1'),
    (v_second_map,v_team,v_event,v_hall,v_template_version,v_second_day,'Day 2');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry) values
    (v_booth,v_team,v_event,v_map,'one','A-01',v_geometry),
    (v_second_booth,v_team,v_event,v_second_map,'one','A-01',v_geometry);
  insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name)
    values(v_customer,v_team,'settlement.test','external-141','Customer');
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,
    quantity_requested,max_unit_price_minor,event_booth_id,customer_id,unit_label) values
    (v_request,v_team,v_event,repeat('a',64),'A-01','First day book',2,200,v_booth,v_customer,'册'),
    (v_second_request,v_team,v_event,repeat('b',64),'A-01','Second day book',1,400,v_second_booth,v_customer,'册');
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id) values
    (v_task,v_team,v_event,v_request,v_booth),(v_second_task,v_team,v_event,v_second_request,v_second_booth);

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_day_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_day_guest,'role','authenticated','is_anonymous',false)::text,true);
  v_report:=public.field_formal_settlement_report(v_team,v_event);
  if jsonb_array_length(v_report->'days')<>1 or v_report->'days'->0->>'day' is distinct from v_day::text
    or v_report->'days'->0->'blockers'->>'unrecorded' is distinct from '1' then
    raise exception 'Day-only summary leaked another day or missed an unrecorded purchase.';
  end if;
  begin
    perform public.field_formal_settlement_report(v_team,v_event,v_second_day);
    raise exception 'A day-only member read the other day.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','freeze','day',v_day,'expectedRevision',v_report->>'revision'));
    raise exception 'A guest could freeze a day.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','freeze','day',v_day,'expectedRevision',v_report->>'revision'));
    raise exception 'An unrecorded purchase did not block freezing.';
  exception when check_violation then null; end;

  perform set_config('request.jwt.claim.sub',v_buyer::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_buyer,'role','authenticated','is_anonymous',false)::text,true);
  v_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task,
    'version','1','quantity',2,'unitPriceMinor',100,'resultStatus','purchased','note','Original purchase'));

  perform set_config('request.jwt.claim.sub',v_day_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_day_guest,'role','authenticated','is_anonymous',false)::text,true);
  v_payload:=jsonb_build_object('type','propose','taskId',v_task,'purchaseId',v_purchase->>'purchaseId',
    'reviewRevision',null,'quantity',2,'unitPriceMinor',null,'note','Pending price','cancelled',false);
  v_reconcile:=public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),v_payload);
  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day);
  if v_report->'days'->0->'blockers'->>'unconfirmed' is distinct from '1'
    or v_report->'days'->0->'blockers'->>'unpriced' is distinct from '1' then
    raise exception 'Unconfirmed or unpriced reconciliations were missed.';
  end if;
  v_reconcile:=public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),v_payload||jsonb_build_object(
    'reviewRevision',v_reconcile->>'revision','unitPriceMinor',130,'note','Reviewed against receipt'));
  v_reconcile:=public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),v_payload||jsonb_build_object(
    'type','confirm','reviewRevision',v_reconcile->>'revision'));

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','freeze','day',v_day,'expectedRevision',v_report->>'revision'));
    raise exception 'A stale draft froze a newer ledger.';
  exception when serialization_failure then null; end;
  v_payload:=jsonb_build_object('type','freeze','day',v_day,'expectedRevision',v_reconcile->>'revision');
  v_frozen:=public.field_formal_settlement_command(v_team,v_event,v_freeze_op,v_payload);
  if public.field_formal_settlement_command(v_team,v_event,v_freeze_op,v_payload) is distinct from v_frozen then
    raise exception 'Freeze retries did not return the original version.';
  end if;
  v_version:=(v_frozen->>'versionId')::uuid;
  v_before:=public.field_formal_settlement_report(v_team,v_event,v_day,v_version)->'version';
  if not v_before @> jsonb_build_object('id',v_version,'kind','freeze','version',1,'actualMinor','260','plannedMinor','400',
      'correctionMinor','-140','createdByName','Manager','eventName','Ledger event','lines',jsonb_build_array(jsonb_build_object(
      'taskId',v_task,'venueName','Frozen venue','hallName','Frozen hall','boothCode','A-01',
      'quantity',2,'originalQuantity',2,'originalActualMinor','200','actualMinor','260',
      'buyerName','Buyer','recorderName','Day one reviewer'))) then
    raise exception 'The frozen version omitted original facts or replaced confirmed amounts: %',v_before;
  end if;

  select t->>'version' into strict v_task_version from jsonb_array_elements(public.field_snapshot(v_team,v_event)->'tasks') t
    where t->>'taskId'=v_task::text;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task,
      'version',v_task_version,'quantity',1,'unitPriceMinor',250,'resultStatus','partial','note','Frozen edit'));
    raise exception 'A direct purchase changed a frozen day.';
  exception when check_violation then null; end;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','mark','taskId',v_task,
      'version',v_task_version,'mark','partial'));
    raise exception 'A direct mark changed a frozen day.';
  exception when check_violation or serialization_failure then null; end;
  begin
    perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','propose','taskId',v_task,'purchaseId',v_purchase->>'purchaseId','reviewRevision',v_reconcile->>'revision',
      'quantity',2,'unitPriceMinor',132,'note','Frozen edit','cancelled',false));
    raise exception 'A direct reconciliation changed a frozen day.';
  exception when check_violation then null; end;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_task,'version',v_task_version)),
      'targetDay',v_second_day));
    raise exception 'A direct task move changed a frozen day.';
  exception when check_violation then null; end;

  perform set_config('request.jwt.claim.sub',v_day_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_day_guest,'role','authenticated','is_anonymous',false)::text,true);
  v_payload:=jsonb_build_object('type','propose','day',v_day,'taskId',v_task,'baseVersionId',v_version,
    'reason','One item returned','quantity',1,'unitPriceMinor',90,'cancelled',false);
  v_prop:=public.field_formal_settlement_command(v_team,v_event,v_proposal_op,v_payload);
  if public.field_formal_settlement_command(v_team,v_event,v_proposal_op,v_payload) is distinct from v_prop then
    raise exception 'Correction proposal retries were not idempotent.';
  end if;
  v_stale:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),v_payload||'{"unitPriceMinor":95}'::jsonb);
  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day);
  if v_report->'version' is distinct from v_before or v_report->'proposals'->0->>'deltaMinor' is distinct from '-170' then
    raise exception 'A pending correction changed the formal ledger.';
  end if;
  begin
    perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),
      jsonb_build_object('type','approve','proposalId',v_prop->>'proposalId'));
    raise exception 'A guest approved a formal correction.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_payload:=jsonb_build_object('type','approve','proposalId',v_prop->>'proposalId');
  v_after:=public.field_formal_settlement_command(v_team,v_event,v_approve_op,v_payload);
  v_new_version:=(v_after->>'versionId')::uuid;
  if public.field_formal_settlement_command(v_team,v_event,v_approve_op,v_payload) is distinct from v_after then
    raise exception 'Correction approval retries created a duplicate version.';
  end if;
  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day);
  if v_report->'version'->>'id' is distinct from v_new_version::text
    or v_report->'version'->>'previousId' is distinct from v_version::text
    or v_report->'version'->>'actualMinor' is distinct from '90'
    or v_report->'version'->'adjustments'->0->>'deltaMinor' is distinct from '-170'
    or v_report->'version'->>'reason' is distinct from 'One item returned'
    or v_report->'version'->'lines'->0->>'originalActualMinor' is distinct from '200'
    or v_report->'proposals'->0->>'status' is distinct from 'stale'
    or public.field_formal_settlement_report(v_team,v_event,v_day,v_version)->'version' is distinct from v_before then
    raise exception 'Correction did not create an exact successor while retaining original version and detecting stale proposals.';
  end if;
  begin
    perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),
      jsonb_build_object('type','approve','proposalId',v_stale->>'proposalId'));
    raise exception 'A stale correction was approved.';
  exception when serialization_failure then null; end;
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','reject','proposalId',v_stale->>'proposalId'));
  if jsonb_array_length(public.field_formal_settlement_report(v_team,v_event,v_day)->'proposals')<>0 then
    raise exception 'A resolved proposal remained pending.';
  end if;
  v_prop:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','propose','day',v_day,'taskId',v_task,'baseVersionId',v_new_version,'reason','Booth corrected',
    'quantity',1,'unitPriceMinor',90,'cancelled',false,'boothCode','Ｂ－２０'));
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','approve','proposalId',v_prop->>'proposalId'));
  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day);
  if v_report->'version'->'lines'->0->>'boothCode' is distinct from 'B-20'
    or v_report->'version'->'lines'->0->'boothId' is distinct from 'null'::jsonb
    or v_report->'version'->'adjustments'->0->>'deltaMinor' is distinct from '0'
    or public.field_formal_settlement_report(v_team,v_event,v_day,v_new_version)->'version'->'lines'->0->>'boothCode' is distinct from 'A-01' then
    raise exception 'A booth-only amendment failed to preserve historical snapshots.';
  end if;

  perform set_config('request.jwt.claim.sub',v_other_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_other_guest,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.field_formal_settlement_report(v_team,v_event,null,v_version);
    raise exception 'An exact version ID bypassed day scope.';
  exception when insufficient_privilege then null; end;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_second_task,
    'version','1','quantity',1,'unitPriceMinor',350,'resultStatus','purchased','note','Unfrozen second day'));
  if public.field_reconciliation_report(v_team,v_event,v_second_day)->'lines'->0->>'actualMinor' is distinct from '350'
    or jsonb_array_length(public.list_field_task_activity(v_team,v_event,null,'settlement')->'entries')<>0 then
    raise exception 'Freezing one day blocked a separate day or leaked its settlement audit.';
  end if;

  perform set_config('request.jwt.claim.sub',v_day_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_day_guest,'role','authenticated','is_anonymous',false)::text,true);
  if not public.list_field_task_activity(v_team,v_event,v_day,'settlement')->'entries'
    @> '[{"command":"field_formal_settlement_freeze"},{"command":"field_formal_settlement_approve"}]'::jsonb then
    raise exception 'Scoped audit did not include formal freeze and correction.';
  end if;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_report:=public.field_formal_settlement_report(v_team,v_undated);
  perform public.field_formal_settlement_command(v_team,v_undated,gen_random_uuid(),jsonb_build_object(
    'type','freeze','day',null,'expectedRevision',v_report->>'revision'));
  if public.field_formal_settlement_report(v_team,v_undated)->'version'->>'actualMinor' is distinct from '0'
    or public.field_formal_settlement_report(v_team,v_undated)->'days'->0->'day' is distinct from 'null'::jsonb then
    raise exception 'An explicitly undated legacy ledger could not be read and frozen.';
  end if;

  reset role;
  begin
    update private.field_settlement_versions set actual_minor=999 where id=v_version;
    raise exception 'An immutable snapshot could be updated.';
  exception when check_violation then null; end;
end $$;

select 'Formal daily settlement: pending blockers, confirmed snapshots, exact history, scoped proposals, immutable correction, independent days and live-write guards passed.' as verification;
rollback;
