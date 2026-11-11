-- Run after field-task-location.sql as administrator. All fixtures roll back.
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
  v_day1 date:='2031-06-01'; v_day2 date:='2031-06-05'; v_day3 date:='2031-06-08';
  v_geometry jsonb:='{"x":0.1,"y":0.1,"width":0.1,"height":0.1}';
  v_payload jsonb; v_first_purchase jsonb; v_second_purchase jsonb; v_third_purchase jsonb;
  v_op uuid:=gen_random_uuid(); v_proposed jsonb; v_confirmed jsonb;
  v_report jsonb; v_line jsonb; v_photo text; v_corrected jsonb; v_remove jsonb; v_final jsonb;
begin
  insert into auth.users(id) values(v_owner),(v_first_buyer),(v_second_buyer),(v_day_member);
  insert into public.teams(id,name,created_by) values(v_team,'Ledger verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_first_buyer,'member','First buyer','member'),
    (v_team,v_second_buyer,'guest','Second buyer','member'),(v_team,v_day_member,'member','Day member','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Ledger event');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2),(v_team,v_event,v_day3);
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
    jsonb_build_object('type','record','taskId',v_first_task,'version','1','quantity',2,
      'unitPriceMinor',400,'resultStatus','purchased','note','Bought'));
  v_second_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','record','taskId',v_second_task,'version','1','quantity',0,
      'unitPriceMinor',null,'resultStatus','unavailable','note','Out of stock'));
  v_third_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),
    jsonb_build_object('type','record','taskId',v_third_task,'version','1','quantity',1,
      'unitPriceMinor',0,'resultStatus','partial','note','Free'));

  perform set_config('request.jwt.claim.sub',v_day_member::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_day_member,'role','authenticated','is_anonymous',false)::text,true);
  v_photo:=v_team::text||'/'||v_event::text||'/'||v_first_task::text||'/'||v_day_member::text||'-'||gen_random_uuid()::text||'.jpeg';
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_photo,v_day_member::text);
  if exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_photo) then
    raise exception 'An unlinked upload was visible in Storage.';
  end if;
  v_payload:=jsonb_build_object('type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_first_task,'version','2')),
    'boothCode','Ｂ－９９','requestImages',jsonb_build_array('https://example.com/reference.jpg',v_photo));
  v_corrected:=public.field_task_location_command(v_team,v_event,v_op,v_payload);
  if v_corrected is distinct from public.field_task_location_command(v_team,v_event,v_op,v_payload) then
    raise exception 'Correction replay did not return the original receipt.';
  end if;
  select r into v_line from public.list_demand_tasks(v_team,v_event) r where r->>'taskId'=v_first_task::text;
  if v_line->>'boothCode' is distinct from 'B-99' or v_line->>'boothIsMapped' is distinct from 'false'
    or v_line->'requestImage'->0->>'url' is distinct from 'https://example.com/reference.jpg'
    or v_line->'requestImage'->1->>'path' is distinct from v_photo
    or not exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_photo) then
    raise exception 'Field booth correction or image projection mismatch: %',v_line;
  end if;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','images',
      'items',jsonb_build_array(jsonb_build_object('taskId',v_second_task,'version','2')),'requestImages',jsonb_build_array(v_photo)));
    raise exception 'An image could be attached to a different task.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','remove',
      'items',jsonb_build_array(jsonb_build_object('taskId',v_third_task,'version','2'))));
    raise exception 'A member could delete a task in an unauthorized day.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','relocate','targetDay',v_day3,
      'items',jsonb_build_array(jsonb_build_object('taskId',v_first_task,'version','3'),jsonb_build_object('taskId',v_second_task,'version','1'))));
    raise exception 'A stale batch operation should be rejected.';
  exception when serialization_failure then null; end;
  if not exists(select 1 from public.list_demand_tasks(v_team,v_event) r where r->>'taskId'=v_first_task::text and r->>'eventDay'=v_day1::text) then
    raise exception 'Partial update survived a failed batch.';
  end if;
  v_payload:=jsonb_build_object('type','relocate','targetDay',v_day3,'boothCode','A-1',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_first_task,'version','3'),jsonb_build_object('taskId',v_second_task,'version','2')));
  v_op:=gen_random_uuid();
  v_corrected:=public.field_task_location_command(v_team,v_event,v_op,v_payload);
  if v_corrected->>'updatedCount' is distinct from '2'
    or v_corrected is distinct from public.field_task_location_command(v_team,v_event,v_op,v_payload)
    or exists(select 1 from public.list_demand_tasks(v_team,v_event))
    or exists(select 1 from public.booth_tasks where id in (v_first_task,v_second_task))
    or exists(select id from public.source_requests where id in (v_first_request,v_second_request))
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_photo)
    or exists(select 1 from public.event_changes c where c.op_id=v_op) then
    raise exception 'Cross-day move, receipt replay or source day access mismatch.';
  end if;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record',
      'taskId',v_first_task,'version','4','quantity',2,'unitPriceMinor',800,'resultStatus','purchased','note','Wrong day'));
    raise exception 'Source-only member could change a moved purchase.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_report:=public.field_reconciliation_report(v_team,v_event,v_day3);
  select r into v_line from jsonb_array_elements(v_report->'lines') r where r->>'taskId'=v_first_task::text;
  if jsonb_array_length(v_report->'lines')<>2 or v_line->>'actualMinor' is distinct from '800'
    or v_line->>'purchaseId' is distinct from v_first_purchase->>'purchaseId'
    or v_line->>'buyerId' is distinct from v_first_buyer::text then
    raise exception 'Move to an unmapped day lost reconciliation or purchase history.';
  end if;
  select r into v_line from public.list_demand_tasks(v_team,v_event) r where r->>'taskId'=v_first_task::text;
  if v_line->>'eventMapId' is distinct from '' or v_line->>'eventDay' is distinct from v_day3::text then
    raise exception 'An unmapped target day should retain task access without pretending to have a map.';
  end if;
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','relocate','targetDay',v_day2,
    'items',jsonb_build_array(jsonb_build_object('taskId',v_first_task,'version','4'))));
  select r into v_line from public.list_demand_tasks(v_team,v_event) r where r->>'taskId'=v_first_task::text;
  if v_line->>'boothCode' is distinct from 'A-01' or v_line->>'boothIsMapped' is distinct from 'true'
    or v_line->>'eventBoothId' is distinct from v_booth_day2::text or v_line->>'eventMapId' is distinct from v_map_day2::text then
    raise exception 'Corrected task did not match the published destination day booth.';
  end if;
  v_remove:=public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','remove',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_first_task,'version','5'))));
  if exists(select 1 from public.list_demand_tasks(v_team,v_event) r where r->>'taskId'=v_first_task::text)
    or exists(select 1 from jsonb_array_elements(public.field_snapshot(v_team,v_event)->'tasks') r where r->>'taskId'=v_first_task::text)
    or exists(select 1 from jsonb_array_elements(public.field_reconciliation_report(v_team,v_event,v_day2)->'lines') r
      where r->>'taskId'=v_first_task::text) then
    raise exception 'Archived task leaked into active views.';
  end if;
  v_final:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','finalize',
    'expectedRevision',public.field_snapshot(v_team,v_event)->>'revision'));
  if v_final->>'totalMinor' is distinct from '0' then raise exception 'Archived purchase leaked into the frozen total.'; end if;
  reset role;
  if not exists(select 1 from public.purchase_records where id=(v_first_purchase->>'purchaseId')::uuid and amount_minor=800)
    or not exists(select 1 from public.source_requests where id=v_first_request and requested_booth_code='A-01' and event_booth_id=v_booth)
    or not exists(select 1 from public.event_changes c, jsonb_array_elements(c.changes) change
      where c.op_id=v_op and change->>'fromEventDay'=v_day1::text and change->>'toEventDay'=v_day3::text)
    or not exists(select 1 from public.event_changes c where c.revision::text=v_remove->>'revision' and c.event_id=v_event and c.command_type='field_task_remove') then
    raise exception 'Immutable purchase, request or location audit evidence was lost.';
  end if;
end;
$$;

select 'Task location: guest correction, mixed images, unmapped dates, map rematch, atomic groups, audit and soft archive passed.' as verification;
rollback;
