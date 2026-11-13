-- Exercise circle names through the same RPCs as task entry and settlement.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.booth_circle_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.booth_circle_entry(p_booth uuid,p_task uuid) returns jsonb
language sql immutable as $$
  select jsonb_build_object('boothId',p_booth,'customerName','Circle customer','priority','normal','items',jsonb_build_array(
    jsonb_build_object('taskId',p_task,'name','Book','referenceUnitPriceMinor',500,'quantity',1,'maxUnitPriceMinor',600,'images','[]'::jsonb)));
$$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_map uuid;
  v_map_version uuid;
  v_second_map uuid;
  v_booth uuid;
  v_second_booth uuid;
  v_a uuid;
  v_b uuid;
  v_a_second uuid;
  v_task uuid:=gen_random_uuid();
  v_repeat_task uuid:=gen_random_uuid();
  v_rejected_task uuid:=gen_random_uuid();
  v_joined_task uuid:=gen_random_uuid();
  v_destination_task uuid:=gen_random_uuid();
  v_half_task uuid:=gen_random_uuid();
  v_other_half_task uuid:=gen_random_uuid();
  v_entry_id uuid:=gen_random_uuid();
  v_day date:=date '2099-12-08';
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Circle fixture",
    "numbering":{"format":"compact","numberWidth":2},"cells":[
      {"id":"single-01","prefix":"T","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},
      {"id":"split-02","prefix":"T","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.4,"y":0.1,"width":0.2,"height":0.2}}
    ]}';
  v_exact_name constant text:='  サークル　名  A　';
  v_new_name constant text:='改名後　サークル';
  v_joined_name constant text:='合同　サークル';
  v_destination_name constant text:='二日目 サークル';
  v_half_name constant text:='半摊社团';
  v_entry jsonb;
  v_catalog jsonb;
  v_report jsonb;
  v_receipt jsonb;
  v_purchase jsonb;
  v_record_task jsonb;
  v_freeze_id uuid;
  v_frozen jsonb;
  v_proposal jsonb;
  v_error text;
begin
  if has_table_privilege('authenticated','private.activity_booth_circles','SELECT')
    or has_table_privilege('authenticated','private.activity_booth_circles','INSERT')
    or has_table_privilege('anon','private.activity_booth_circles','SELECT') then
    raise exception 'Circle metadata bypasses activity-day task access checks.';
  end if;
  insert into auth.users(id) values(v_owner),(v_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Circle verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Manager','member'),(v_team,v_guest,'member','Day guest','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Circle fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform pg_temp.booth_circle_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_template,1,
    jsonb_set(v_file,'{cells,0,geometry,y}','0.2'::jsonb),v_location,null,gen_random_uuid());
  v_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
  v_second_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day+1)->>'published_map_id')::uuid;
  select template_version_id into strict v_map_version from public.event_maps where id=v_map;
  select id into strict v_booth from public.event_booths where event_map_id=v_map and normalized_booth_code='T01';
  select id into strict v_second_booth from public.event_booths where event_map_id=v_second_map and normalized_booth_code='T01';
  select id into strict v_a from public.event_booths where event_map_id=v_map and normalized_booth_code='T02a';
  select id into strict v_b from public.event_booths where event_map_id=v_map and normalized_booth_code='T02b';
  select id into strict v_a_second from public.event_booths where event_map_id=v_second_map and normalized_booth_code='T02a';
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(v_team,v_event,v_guest,v_day+1);

  set local role authenticated;
  perform pg_temp.booth_circle_actor(v_owner);
  v_entry:=pg_temp.booth_circle_entry(v_booth,v_task)||jsonb_build_object('boothName',v_exact_name);
  v_receipt:=public.task_entry_add(v_team,v_event,v_entry_id,v_entry);
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),pg_temp.booth_circle_entry(v_booth,v_repeat_task));
  if (select count(*) from public.list_demand_tasks(v_team,v_event) task
      where task->>'taskId' in (v_task::text,v_repeat_task::text) and task->>'boothName'=v_exact_name)<>2 then
    raise exception 'Circle name whitespace or inheritance was lost in the task list.';
  end if;
  v_report:=public.field_reconciliation_report(v_team,v_event,v_day)->'lines';
  if (select count(*) from jsonb_array_elements(v_report) line where line->>'boothName'=v_exact_name)<>2 then
    raise exception 'The settlement draft did not project the exact shared name: %',v_report;
  end if;
  begin
    perform public.task_entry_add(v_team,v_event,gen_random_uuid(),pg_temp.booth_circle_entry(v_booth,v_rejected_task)||
      jsonb_build_object('boothName',v_new_name));
    raise exception 'A stale or absent expected name overwrote a circle name.';
  exception when serialization_failure then
    get stacked diagnostics v_error=message_text;
    if v_error is distinct from 'The booth circle name changed. Refresh before saving.' then raise; end if;
  end;
  begin
    perform public.task_entry_add(v_team,v_event,gen_random_uuid(),pg_temp.booth_circle_entry(v_booth,v_rejected_task)||
      jsonb_build_object('boothName',' 　 ','expectedBoothName',v_exact_name));
    raise exception 'An all-whitespace circle name was stored.';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_set(pg_temp.booth_circle_entry(v_booth,v_rejected_task),
      '{items,0,quantity}','0'::jsonb)||jsonb_build_object('boothName',v_new_name,'expectedBoothName',v_exact_name));
    raise exception 'An invalid task was accepted with a circle rename.';
  exception when invalid_parameter_value then null; end;
  if exists(select 1 from public.booth_tasks where id=v_rejected_task) or
    not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_task::text and task->>'boothName'=v_exact_name) then
    raise exception 'A rejected task left a task row or a partial name update.';
  end if;
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),pg_temp.booth_circle_entry(v_booth,gen_random_uuid())||
    jsonb_build_object('boothName',v_new_name,'expectedBoothName',v_exact_name));
  if public.task_entry_add(v_team,v_event,v_entry_id,v_entry) is distinct from v_receipt or
    not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_task::text and task->>'boothName'=v_new_name) then
    raise exception 'Replaying an older request changed the renamed booth.';
  end if;

  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),pg_temp.booth_circle_entry(v_second_booth,v_destination_task)||
    jsonb_build_object('boothName',v_destination_name,'expectedBoothName',null));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),pg_temp.booth_circle_entry(v_a_second,v_other_half_task)||
    jsonb_build_object('boothName','二日目 半摊社团'));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),pg_temp.booth_circle_entry(v_a,v_half_task)||
    jsonb_build_object('boothName',v_half_name));
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','relocate','targetDay',v_day+1,
    'items',jsonb_build_array(jsonb_build_object('taskId',v_half_task,'version','1'))));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),pg_temp.booth_circle_entry(v_a,v_joined_task)||
    jsonb_build_object('joinedBoothId',v_b,'boothName',v_joined_name,'expectedBoothName',null));
  v_catalog:=public.task_entry_catalog(v_team,v_event);
  if not (v_catalog->'halls' @> jsonb_build_array(jsonb_build_object('day',v_day,'booths',jsonb_build_array(
    jsonb_build_object('id',v_booth,'boothName',v_new_name),
    jsonb_build_object('id',v_a,'boothName',v_half_name,'joinedBooth',jsonb_build_object('boothName',v_joined_name)),
    jsonb_build_object('id',v_b,'joinedBooth',jsonb_build_object('boothName',v_joined_name)))))) or exists(
      select 1 from jsonb_array_elements(v_catalog->'halls') hall cross join lateral jsonb_array_elements(hall->'booths') booth
      where booth->>'id'=v_b::text and booth->>'boothName' is not null) then
    raise exception 'A joined circle was not kept separate from physical half metadata.';
  end if;
  if not exists(select 1 from public.list_demand_tasks(v_team,v_event) task
    where task->>'taskId'=v_joined_task::text and task->>'boothName'=v_joined_name and task->>'boothCode'='T02ab') then
    raise exception 'A joined task did not project the joined circle name.';
  end if;

  perform pg_temp.booth_circle_actor(v_guest);
  v_catalog:=public.task_entry_catalog(v_team,v_event);
  if v_catalog->'days' is distinct from jsonb_build_array(v_day+1) or exists(select 1 from public.list_demand_tasks(v_team,v_event) task
      where task->>'boothName' in (v_new_name,v_joined_name)) then
    raise exception 'A guest could read circle names from another activity day.';
  end if;
  perform pg_temp.booth_circle_actor(v_owner);
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','relocate','targetDay',v_day+1,
    'items',jsonb_build_array(jsonb_build_object('taskId',v_repeat_task,'version','1'))));
  if not exists(select 1 from public.list_demand_tasks(v_team,v_event) task
      where task->>'taskId'=v_repeat_task::text and task->>'boothName'=v_destination_name) then
    raise exception 'Moving a task carried the old booth name to the destination.';
  end if;

  perform public.add_event_map_template(v_team,v_event,v_template,2);
  perform public.replace_event_map(v_team,v_event,v_map,v_map_version,v_template,2,gen_random_uuid());
  v_catalog:=public.task_entry_catalog(v_team,v_event);
  if not (v_catalog->'halls' @> jsonb_build_array(jsonb_build_object('day',v_day,'booths',jsonb_build_array(
    jsonb_build_object('id',v_booth,'boothName',v_new_name),
    jsonb_build_object('id',v_a,'joinedBooth',jsonb_build_object('boothName',v_joined_name)))))) then
    raise exception 'A compatible map replacement changed named booth identities or metadata.';
  end if;

  for v_record_task in select task from public.list_demand_tasks(v_team,v_event) task loop
    v_purchase:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_record_task->>'taskId',
      'version',v_record_task->>'taskVersion','quantity',1,'unitPriceMinor',500,'resultStatus','purchased','note',''));
    perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','confirm',
      'taskId',v_record_task->>'taskId','purchaseId',v_purchase->>'purchaseId','reviewRevision',null));
  end loop;
  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day);
  v_freeze_id:=(public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','freeze','day',v_day,
    'expectedRevision',v_report->>'revision'))->>'versionId')::uuid;
  v_frozen:=public.field_formal_settlement_report(v_team,v_event,v_day,v_freeze_id)->'version';
  if not (v_frozen->'lines' @> jsonb_build_array(jsonb_build_object('taskId',v_task,'boothName',v_new_name),
    jsonb_build_object('taskId',v_joined_task,'boothName',v_joined_name))) then
    raise exception 'A frozen settlement did not retain the names printed at freeze time.';
  end if;
  v_proposal:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','propose','day',v_day,
    'taskId',v_task,'baseVersionId',v_freeze_id,'reason','Fixture correction','quantity',1,'unitPriceMinor',450,'cancelled',false));
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','approve',
    'proposalId',v_proposal->>'proposalId'));
  if public.field_formal_settlement_report(v_team,v_event,v_day,v_freeze_id)->'version' is distinct from v_frozen or not (
    public.field_formal_settlement_report(v_team,v_event,v_day)#>'{version,lines}' @>
      jsonb_build_array(jsonb_build_object('taskId',v_task,'boothName',v_new_name,'actualMinor','450'))) then
    raise exception 'Formal correction changed historical circle names or omitted the name from its successor.';
  end if;

  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day+1);
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','freeze','day',v_day+1,
    'expectedRevision',v_report->>'revision'));
  v_report:=public.field_formal_settlement_report(v_team,v_event,v_day);
  v_proposal:=public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','propose_transfer','day',v_day,
    'taskId',v_task,'baseVersionId',v_report#>>'{version,id}','targetDay',v_day+1,'reason','Fixture transfer'));
  perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','approve',
    'proposalId',v_proposal->>'proposalId'));
  if public.field_formal_settlement_report(v_team,v_event,v_day,v_freeze_id)->'version' is distinct from v_frozen or not (
    public.field_formal_settlement_report(v_team,v_event,v_day+1)#>'{version,lines}' @>
      jsonb_build_array(jsonb_build_object('taskId',v_task,'boothName',v_destination_name,'actualMinor','450'))) then
    raise exception 'Formal transfer changed history or displayed the source name at the destination.';
  end if;
  reset role;
end;
$$;

select 'Activity booth circles verified exact names, joined and day scope, optimistic writes, movement, map replacement and frozen settlement history.' as verification;
rollback;
