-- Run after field-reconciliation.sql as administrator. All fixtures roll back.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_first_buyer uuid:=gen_random_uuid();
  v_second_buyer uuid:=gen_random_uuid(); v_day_member uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid(); v_template uuid:=gen_random_uuid(); v_template_version uuid:=gen_random_uuid();
  v_map uuid:=gen_random_uuid(); v_map_day2 uuid:=gen_random_uuid();
  v_booth uuid:=gen_random_uuid(); v_booth_day2 uuid:=gen_random_uuid(); v_customer uuid:=gen_random_uuid();
  v_first_request uuid:=gen_random_uuid(); v_second_request uuid:=gen_random_uuid(); v_third_request uuid:=gen_random_uuid();
  v_first_task uuid:=gen_random_uuid(); v_second_task uuid:=gen_random_uuid(); v_third_task uuid:=gen_random_uuid();
  v_day1 date:='2031-06-01'; v_day2 date:='2031-06-05';
  v_geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_payload jsonb; v_first_purchase jsonb; v_second_purchase jsonb; v_third_purchase jsonb;
  v_op uuid:=gen_random_uuid(); v_proposed jsonb; v_confirmed jsonb;
  v_report jsonb; v_line jsonb;
begin
  insert into auth.users(id) values(v_owner),(v_first_buyer),(v_second_buyer),(v_day_member);
  insert into public.teams(id,name,created_by) values(v_team,'Ledger verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_first_buyer,'member','First buyer','member'),
    (v_team,v_second_buyer,'guest','Second buyer','member'),(v_team,v_day_member,'member','Day member','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Ledger event');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_day_member,v_day1);
  insert into private.event_day_visibility(team_id,event_id,user_id,all_days,days)
    values(v_team,v_event,v_day_member,true,'{}');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Ledger venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'Ledger hall');
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Ledger template');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_template_version,v_team,v_template,1,'published',
      jsonb_build_array(jsonb_build_object('id','one','prefix','A','number',1,'split','single','geometry',v_geometry)),
      jsonb_build_array(jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_geometry)),
      '{"format":"hyphenated","numberWidth":2}',repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,event_day,name) values
    (v_map,v_team,v_event,v_hall,v_template_version,v_day1,'Day 1'),
    (v_map_day2,v_team,v_event,v_hall,v_template_version,v_day2,'Day 2');
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,normalized_booth_code,geometry) values
    (v_booth,v_team,v_event,v_map,'one','A-01',v_geometry),
    (v_booth_day2,v_team,v_event,v_map_day2,'one','A-01',v_geometry);
  insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name)
    values(v_customer,v_team,'ledger.test','external-42','Customer');
  insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,
    quantity_requested,max_unit_price_minor,event_booth_id,customer_id,unit_label) values
    (v_first_request,v_team,v_event,repeat('a',64),'A-01','Book one',2,300,v_booth,v_customer,'册'),
    (v_second_request,v_team,v_event,repeat('b',64),'A-01','Book two',1,200,v_booth,null,null),
    (v_third_request,v_team,v_event,repeat('c',64),'A-01','Day 2 book',1000000,9007199254740991,v_booth_day2,v_customer,'件');
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id) values
    (v_first_task,v_team,v_event,v_first_request,v_booth),(v_second_task,v_team,v_event,v_second_request,v_booth),
    (v_third_task,v_team,v_event,v_third_request,v_booth_day2);

  perform set_config('request.jwt.claim.sub',v_first_buyer::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_first_buyer,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  v_first_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','record','taskId',v_first_task,'version','1','quantity',1,
      'unitPriceMinor',null,'resultStatus','partial','note','Initial price unknown'));
  perform set_config('request.jwt.claim.sub',v_second_buyer::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_second_buyer,'role','authenticated','is_anonymous',false)::text,true);
  v_second_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','record','taskId',v_second_task,'version','1','quantity',0,
      'unitPriceMinor',null,'resultStatus','unavailable','note','Out of stock'));
  v_third_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','record','taskId',v_third_task,'version','1','quantity',1,
      'unitPriceMinor',0,'resultStatus','partial','note','Free'));

  perform set_config('request.jwt.claim.sub',v_day_member::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_day_member,'role','authenticated','is_anonymous',false)::text,true);
  v_report:=public.field_reconciliation_report(v_team,v_event);
  if jsonb_array_length(v_report->'lines') is distinct from 2
    or v_report->>'eventName' is distinct from 'Ledger event'
    or v_report->'lines'->0->>'eventDay' is distinct from v_day1::text
    or v_report->'lines'->0->>'venueName' is distinct from 'Ledger venue'
    or v_report->'lines'->0->>'hallName' is distinct from 'Ledger hall'
    or v_report->'lines'->0->>'boothId' is distinct from v_booth::text
    or v_report->'lines'->1->>'boothId' is distinct from v_booth::text
    or v_report->'lines'->0->>'buyerId' is distinct from v_first_buyer::text
    or v_report->'lines'->1->>'buyerId' is distinct from v_second_buyer::text
    or v_report->'lines'->0->>'customerRef' is distinct from 'external-42'
    or v_report->'lines'->0->>'plannedMinor' is distinct from '600'
    or v_report->'lines'->0->'actualMinor' is distinct from 'null'::jsonb
    or v_report->'lines'->1->>'actualMinor' is distinct from '0'
    or v_report->'lines'->1->>'correctionMinor' is distinct from '-200' then
    raise exception 'Day ledger lost booth identity, external customer, purchaser, or unknown price.';
  end if;
  begin
    perform public.field_reconciliation_report(v_team,v_event,v_day2);
    raise exception 'Roster visibility exposed another day ledger.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','confirm',
      'taskId',v_third_task,'purchaseId',v_third_purchase->>'purchaseId','reviewRevision',null));
    raise exception 'A day member confirmed an unrelated day.';
  exception when insufficient_privilege then null; end;

  v_payload:=jsonb_build_object('type','propose','taskId',v_first_task,'purchaseId',v_first_purchase->>'purchaseId',
    'reviewRevision',null,'quantity',1,'unitPriceMinor',500,'note','Price on receipt','cancelled',false);
  v_proposed:=public.field_reconciliation_command(v_team,v_event,v_op,v_payload);
  if public.field_reconciliation_command(v_team,v_event,v_op,v_payload) is distinct from v_proposed then
    raise exception 'A repeated proposal did not return its receipt.';
  end if;
  begin
    perform public.field_reconciliation_command(v_team,v_event,v_op,v_payload||'{"unitPriceMinor":510}');
    raise exception 'An operation id accepted a different payload.';
  exception when unique_violation then null; end;
  v_line:=public.field_reconciliation_report(v_team,v_event,v_day1)->'lines'->0;
  if v_line->'actualMinor' is distinct from 'null'::jsonb
    or v_line->'proposal'->>'amountMinor' is distinct from '500'
    or v_line->'proposal'->>'actorName' is distinct from 'Day member' then
    raise exception 'An unconfirmed proposal replaced the effective amount.';
  end if;
  v_payload:=jsonb_build_object('type','confirm','taskId',v_first_task,'purchaseId',v_first_purchase->>'purchaseId','reviewRevision',null);
  begin
    perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),v_payload);
    raise exception 'A stale confirmation silently approved a new proposal.';
  exception when serialization_failure then null; end;
  v_confirmed:=public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),
    v_payload||jsonb_build_object('reviewRevision',v_proposed->>'revision'));
  v_line:=public.field_reconciliation_report(v_team,v_event,v_day1)->'lines'->0;
  if v_line->>'buyerId' is distinct from v_first_buyer::text
    or v_line->>'recorderId' is distinct from v_day_member::text
    or v_line->>'actualMinor' is distinct from '500'
    or v_line->>'correctionMinor' is distinct from '-100'
    or v_line->'proposal' is distinct from 'null'::jsonb
    or v_line->>'reviewRevision' is distinct from v_confirmed->>'revision' then
    raise exception 'Confirmed corrections did not preserve the purchaser, confirmer, and effective amount.';
  end if;
  perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','confirm',
    'taskId',v_second_task,'purchaseId',v_second_purchase->>'purchaseId','reviewRevision',null));

  perform set_config('request.jwt.claim.sub',v_second_buyer::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_second_buyer,'role','authenticated','is_anonymous',false)::text,true);
  v_line:=public.field_reconciliation_report(v_team,v_event,v_day2)->'lines'->0;
  if v_line->>'boothId' is distinct from v_booth_day2::text
    or v_line->>'dayNumber' is distinct from '2'
    or v_line->>'plannedMinor' is distinct from '9007199254740991000000'
    or v_line->>'correctionMinor' is distinct from '-9007199254740991000000' then
    raise exception 'A distinct activity day or exact large amounts were lost.';
  end if;
  perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','propose',
    'taskId',v_first_task,'purchaseId',v_first_purchase->>'purchaseId','reviewRevision',v_confirmed->>'revision',
    'quantity',1,'unitPriceMinor',null,'note','Review the receipt again','cancelled',false));
  v_line:=public.field_reconciliation_report(v_team,v_event,v_day1)->'lines'->0;
  if v_line->>'actualMinor' is distinct from '500' or v_line->>'recorderId' is distinct from v_day_member::text
    or v_line->'proposal'->'amountMinor' is distinct from 'null'::jsonb then
    raise exception 'A second proposal displaced a previously confirmed amount.';
  end if;

  perform set_config('request.jwt.claim.sub',v_first_buyer::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_first_buyer,'role','authenticated','is_anonymous',false)::text,true);
  perform public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','record','taskId',v_first_task,'version','2','quantity',1,
      'unitPriceMinor',450,'resultStatus','partial','note','New field observation'));
  v_line:=public.field_reconciliation_report(v_team,v_event,v_day1)->'lines'->0;
  if v_line->>'buyerId' is distinct from v_first_buyer::text or v_line->>'actualMinor' is distinct from '450'
    or v_line->'recorderId' is distinct from 'null'::jsonb or v_line->'proposal' is distinct from 'null'::jsonb then
    raise exception 'A replacement field observation kept obsolete ledger review.';
  end if;
  reset role;

  if not exists(select 1 from public.purchase_records where id=(v_first_purchase->>'purchaseId')::uuid and amount_minor is null)
    or (select count(*) from private.field_reconciliation_entries where (team_id,event_id)=(v_team,v_event))<>4 then
    raise exception 'Ledger review modified purchase facts or lost its audit entries.';
  end if;
  set local role anon;
  begin
    perform public.field_reconciliation_report(v_team,v_event);
    raise exception 'Anonymous access to reconciliation was permitted.';
  exception when insufficient_privilege then null; end;
  reset role;
end;
$$;

rollback;
select 'Field reconciliation verification passed' as verification;
