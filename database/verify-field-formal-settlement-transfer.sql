-- Verify approved transfers preserve original settlement and purchase facts.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid(); v_template_version uuid:=gen_random_uuid();
  v_map1 uuid:=gen_random_uuid(); v_map3 uuid:=gen_random_uuid(); v_booth1 uuid:=gen_random_uuid(); v_booth3 uuid:=gen_random_uuid();
  v_request1 uuid:=gen_random_uuid(); v_request3 uuid:=gen_random_uuid();
  v_task1 uuid:=gen_random_uuid(); v_task3 uuid:=gen_random_uuid();
  v_day1 date:='2032-08-01'; v_day2 date:='2032-08-06'; v_day3 date:='2032-08-08';
  v_geom jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_task_version text; v_purchase1 jsonb; v_purchase3 jsonb; v_command jsonb; v_response jsonb;
  v_v1 uuid; v_corrected uuid; v_v2 uuid; v_v3 uuid; v_proposal uuid; v_approval uuid;
  v_source jsonb; v_target jsonb; v_draft jsonb; v_previous jsonb; v_audit jsonb;
begin
  if has_table_privilege('authenticated','private.field_settlement_transfer_permissions','insert')
    or has_function_privilege('authenticated','private.field_settlement_transfer_authorized(uuid,uuid,uuid,date,date)','execute') then
    raise exception 'Transfer exception is exposed to ordinary users.';
  end if;
  insert into auth.users(id) values(v_owner),(v_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Transfer verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_guest,'member','Day guest','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Transfer event');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2),(v_team,v_event,v_day3);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_guest,v_day1);
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Transfer venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Transfer hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Transfer template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_template_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geom)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geom)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,event_day,name) values
    (v_map1,v_team,v_event,v_hall,v_template_version,v_day1,'Source'),
    (v_map3,v_team,v_event,v_hall,v_template_version,v_day3,'Frozen target');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry) values
    (v_booth1,v_team,v_event,v_map1,'one','A-01',v_geom),(v_booth3,v_team,v_event,v_map3,'one','A-01',v_geom);
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,
    max_unit_price_minor,event_booth_id) values
    (v_request1,v_team,v_event,repeat('a',64),'A-01','Transferred book',2,300,v_booth1),
    (v_request3,v_team,v_event,repeat('b',64),'A-01','Destination book',1,100,v_booth3);
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id) values
    (v_task1,v_team,v_event,v_request1,v_booth1),(v_task3,v_team,v_event,v_request3,v_booth3);

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_purchase1:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','record','taskId',v_task1,'version','1','quantity',2,'unitPriceMinor',400,'resultStatus','purchased','note',''));
  v_purchase3:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','record','taskId',v_task3,'version','1','quantity',1,'unitPriceMinor',100,'resultStatus','purchased','note',''));
  v_response:=public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','confirm','taskId',v_task1,'purchaseId',v_purchase1->>'purchaseId','reviewRevision',null));
  v_response:=public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','confirm','taskId',v_task3,'purchaseId',v_purchase3->>'purchaseId','reviewRevision',null));
  v_response:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','freeze','day',v_day1,'expectedRevision',v_response->>'revision'));
  v_v1:=(v_response->>'versionId')::uuid;
  v_response:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','propose','day',v_day1,'taskId',v_task1,'baseVersionId',v_v1,'quantity',2,'unitPriceMinor',250,
    'cancelled',false,'reason','Actual price was 250 yen'));
  v_response:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','approve','proposalId',v_response->>'proposalId'));
  v_corrected:=(v_response->>'versionId')::uuid;
  v_response:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','freeze','day',v_day3,'expectedRevision',v_response->>'revision'));
  v_v3:=(v_response->>'versionId')::uuid;

  perform set_config('request.jwt.claim.sub',v_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_guest,'role','authenticated','is_anonymous',false)::text,true);
  v_command:=jsonb_build_object('type','propose_transfer','day',v_day1,'taskId',v_task1,'baseVersionId',v_corrected,
    'targetDay',v_day2,'boothCode','Ｂ－０２','reason','Recorded on the wrong activity day');
  begin
    perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),
      v_command||jsonb_build_object('targetDay','2032-08-07'));
    raise exception 'An unlisted destination was accepted.';
  exception when invalid_parameter_value then null; end;
  v_response:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),v_command);
  v_proposal:=(v_response->>'proposalId')::uuid;
  begin
    perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','approve','proposalId',v_proposal));
    raise exception 'A day member could approve a transfer.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.field_formal_settlement_report(v_team,v_event,v_day2);
    raise exception 'A source-only participant could see destination figures.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_command:=jsonb_build_object('type','approve','proposalId',v_proposal);
  v_approval:=gen_random_uuid();
  v_response:=public.field_formal_settlement_command(v_team,v_event,v_approval,v_command);
  if public.field_formal_settlement_command(v_team,v_event,v_approval,v_command) is distinct from v_response then
    raise exception 'Transfer approval did not return the same receipt.';
  end if;
  v_source:=public.field_formal_settlement_report(v_team,v_event,v_day1)->'version';
  v_previous:=public.field_formal_settlement_report(v_team,v_event,v_day1,v_v1)->'version';
  v_draft:=public.field_reconciliation_report(v_team,v_event,v_day2)->'lines';
  if v_source->>'actualMinor' is distinct from '0' or v_source->'lines' is distinct from '[]'::jsonb
    or v_source->'adjustments'->0->>'deltaMinor' is distinct from '-500'
    or v_source->'adjustments'->0->>'transferId' is distinct from v_proposal::text
    or v_previous->>'actualMinor' is distinct from '800'
    or jsonb_array_length(v_draft)<>1 or v_draft->0->>'actualMinor' is distinct from '500'
    or v_draft->0->>'boothCode' is distinct from 'B-02'
    or v_draft->0->>'purchaseId' is distinct from v_purchase1->>'purchaseId' then
    raise exception 'Open-day transfer amounts or purchase lineage were not preserved: %, %, %',v_source,v_previous,v_draft;
  end if;
  select item->>'taskVersion' into strict v_task_version
  from public.list_demand_tasks(v_team,v_event) item where item->>'taskId'=v_task1::text;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','remove','items',jsonb_build_array(jsonb_build_object('taskId',v_task1,'version',v_task_version))));
    raise exception 'An approved arrival was archived before the target was frozen.';
  exception when check_violation then null; end;
  if not exists(select 1 from jsonb_array_elements(public.field_snapshot(v_team,v_event)->'tasks') item
    where item->>'taskId'=v_task1::text and item->>'settlementLocationLocked'='true') then
    raise exception 'An approved arrival did not expose the pending location lock.';
  end if;
  perform set_config('request.jwt.claim.sub',v_guest::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_guest,'role','authenticated','is_anonymous',false)::text,true);
  v_source:=public.field_formal_settlement_report(v_team,v_event,v_day1)->'version';
  select item into strict v_audit from jsonb_array_elements(
    public.list_field_task_activity(v_team,v_event,v_day1,'settlement')->'entries') item
    where item->>'revision'=v_response->>'revision';
  if v_source->'adjustments'->0 ? 'targetDay' or v_audit->'tasks'->0->>'boothCode' is distinct from 'A-01'
    or v_audit->'tasks'->0 ? 'toBoothCode' then
    raise exception 'The source-only settlement exposed restricted destination details.';
  end if;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_response:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','freeze','day',v_day2,'expectedRevision',v_response->>'revision'));
  v_v2:=(v_response->>'versionId')::uuid;
  v_target:=public.field_formal_settlement_report(v_team,v_event,v_day2)->'version';
  if v_target->>'actualMinor' is distinct from '500' or v_target->'adjustments'->0->>'deltaMinor' is distinct from '500'
    or v_target->'adjustments'->0->>'transferId' is distinct from v_proposal::text then
    raise exception 'The initial target settlement did not carry the matching arrival: %',v_target;
  end if;

  v_response:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
    'type','propose_transfer','day',v_day2,'taskId',v_task1,'baseVersionId',v_v2,'targetDay',v_day3,
    'reason','Reviewed again and corrected the second date'));
  v_proposal:=(v_response->>'proposalId')::uuid;
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','approve','proposalId',v_proposal));
  v_source:=public.field_formal_settlement_report(v_team,v_event,v_day2)->'version';
  v_target:=public.field_formal_settlement_report(v_team,v_event,v_day3)->'version';
  v_previous:=public.field_formal_settlement_report(v_team,v_event,v_day3,v_v3)->'version';
  if v_source->>'actualMinor' is distinct from '0' or v_source->'adjustments'->0->>'deltaMinor' is distinct from '-500'
    or v_target->>'actualMinor' is distinct from '600' or v_target->'adjustments'->0->>'deltaMinor' is distinct from '500'
    or v_target->'adjustments'->0->>'transferId' is distinct from v_proposal::text
    or v_target->'adjustments'->0->>'transferId' is distinct from v_source->'adjustments'->0->>'transferId'
    or jsonb_array_length(v_target->'lines')<>2 or v_previous->>'actualMinor' is distinct from '100' then
    raise exception 'Frozen destination did not receive one linked new version: %, %, %',v_source,v_target,v_previous;
  end if;
  reset role;
  if exists(select 1 from private.field_settlement_transfer_permissions)
    or (select count(*) from public.purchase_records where task_id=v_task1)<>1
    or private.field_task_day(v_team,v_event,v_task1) is distinct from v_day3 then
    raise exception 'Working task relocation or permission lifetime failed.';
  end if;
end;
$$;

select 'Formal settlement transfers: open and frozen destinations, paired adjustments, corrected figures, protected arrivals, immutable prior versions, scoped proposal approval, and replay passed.' as verification;
rollback;
