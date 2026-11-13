-- Exercise joined booths against live task RPCs without retaining fixture data.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.joined_booth_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_runner uuid:=gen_random_uuid();
  v_other_runner uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_day date:=date '2099-11-24';
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_template_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Joined booth fixture",
    "numbering":{"format":"compact","numberWidth":2},"cells":[
      {"id":"split-02","prefix":"T","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},
      {"id":"split-03","prefix":"T","number":3,"split":"double","splitDirection":"horizontal","geometry":{"x":0.4,"y":0.1,"width":0.2,"height":0.2}}
    ]}';
  v_single_file jsonb:=jsonb_set(v_template_file,'{cells,0}',((v_template_file#>'{cells,0}')-'splitDirection')||'{"split":"single"}'::jsonb);
  v_replacement_file jsonb:=jsonb_set(jsonb_set(jsonb_set(v_template_file,'{numbering,numberWidth}','1'),'{cells,0,id}','"shifted"'),
    '{cells,0,splitDirection}','"diagonal"');
  v_map uuid;
  v_other_map uuid;
  v_map_version uuid;
  v_a uuid;
  v_b uuid;
  v_other_a uuid;
  v_other_b uuid;
  v_unrelated_b uuid;
  v_joined_id uuid;
  v_other_joined_id uuid;
  v_independent_id uuid;
  v_field_id uuid;
  v_item_id uuid:=gen_random_uuid();
  v_moved_id uuid:=gen_random_uuid();
  v_entry_id uuid:=gen_random_uuid();
  v_field_op uuid:=gen_random_uuid();
  v_import_batch uuid;
  v_note_path text;
  v_entry jsonb;
  v_field_add jsonb;
  v_import_document constant jsonb:='{"format":"stallrun.demand-import.v2","sourceSystem":"verify-joined-booth","currency":"JPY",
    "customers":[{"customerRef":"buyer","displayName":"Buyer"}],
    "booths":[{"boothRef":"half","venueName":"Tokyo","hallName":"East","boothCode":"T02b","day":1}],
    "requests":[{"externalRequestId":"half","customerRef":"buyer","boothRef":"half","itemName":"Independent import",
      "quantityRequested":1,"unitLabel":"件","maxUnitPriceMinor":null}]}';
  v_relocate jsonb;
  v_result jsonb;
  v_preview jsonb;
  v_booth jsonb;
  v_task jsonb;
  v_report jsonb;
begin
  if has_table_privilege('authenticated','private.task_joined_booths','SELECT')
    or has_table_privilege('authenticated','private.task_joined_booths','INSERT') then
    raise exception 'The joined booth mapping bypasses task RPC access checks.';
  end if;
  insert into auth.users(id) values(v_owner),(v_runner),(v_other_runner);
  insert into public.teams(id,name,created_by) values(v_team,'Joined booth verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),
    (v_team,v_runner,'member','Day runner','event_guest'),
    (v_team,v_other_runner,'member','Other runner','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Joined booth fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform pg_temp.joined_booth_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1,v_day+2],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_template_file,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_template,1,v_single_file,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_template,2,v_replacement_file,v_location,null,gen_random_uuid());
  v_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
  v_other_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day+1)->>'published_map_id')::uuid;
  perform public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,2,0,gen_random_uuid(),v_day+2);
  select id into strict v_a from public.event_booths where event_map_id=v_map and normalized_booth_code='T02a';
  select id into strict v_b from public.event_booths where event_map_id=v_map and normalized_booth_code='T02b';
  select id into strict v_unrelated_b from public.event_booths where event_map_id=v_map and normalized_booth_code='T03b';
  select id into strict v_other_a from public.event_booths where event_map_id=v_other_map and normalized_booth_code='T02a';
  select id into strict v_other_b from public.event_booths where event_map_id=v_other_map and normalized_booth_code='T02b';
  select template_version_id into strict v_map_version from public.event_maps where id=v_map;
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_runner,v_day),(v_team,v_event,v_other_runner,v_day+1);

  v_note_path:=concat_ws('/',v_team,v_event,v_a,'note',v_owner||'-'||gen_random_uuid()||'.png');
  v_entry:=jsonb_build_object('boothId',v_a,'joinedBoothId',v_b,'customerName','Buyer','priority','high',
    'boothNote',jsonb_build_object('text','Shared booth note','images',jsonb_build_array(v_note_path),'version',null),
    'items',jsonb_build_array(
      jsonb_build_object('taskId',v_item_id,'name','New book','referenceUnitPriceMinor',500,'quantity',2,'maxUnitPriceMinor',650,'images','[]'::jsonb),
      jsonb_build_object('taskId',v_moved_id,'name','Pin','referenceUnitPriceMinor',null,'quantity',1,'maxUnitPriceMinor',null,'images','[]'::jsonb)));
  v_field_add:=jsonb_build_object('type','add','boothId',v_a,'itemName','Independent book','quantity',1,
    'unitPriceMinor',null,'customerName','Field buyer','note','');

  set local role authenticated;
  perform pg_temp.joined_booth_actor(v_owner);
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_note_path,v_owner::text);
  v_independent_id:=(public.field_command(v_team,v_event,gen_random_uuid(),v_field_add)->>'taskId')::uuid;
  select booth into strict v_booth from jsonb_array_elements(public.task_entry_catalog(v_team,v_event)->'halls') hall,
    jsonb_array_elements(hall->'booths') booth where booth->>'id'=v_a::text;
  if v_booth->>'hasIndependentTasks' is distinct from 'true' or v_booth->>'cellId' is distinct from 'split-02'
    or v_booth->>'joinedBooth' is not null then
    raise exception 'The catalog did not identify the occupied physical half: %',v_booth;
  end if;
  begin
    perform public.task_entry_add(v_team,v_event,v_entry_id,v_entry);
    raise exception 'Joined entry accepted an occupied half.';
  exception when exclusion_violation then null; end;
  if exists(select 1 from public.booth_tasks where id in (v_item_id,v_moved_id))
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_note_path) then
    raise exception 'A rejected joined entry left visible tasks or attachments.';
  end if;
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','relocate','targetDay',v_day+1,
    'items',jsonb_build_array(jsonb_build_object('taskId',v_independent_id,'version','1'))));
  for v_result in select to_jsonb(id) from unnest(array[v_unrelated_b,v_other_b]) id loop
    begin
      perform public.task_entry_add(v_team,v_event,v_entry_id,jsonb_set(v_entry,'{joinedBoothId}',v_result));
      raise exception 'Joined entry accepted a half in another cell or day.';
    exception when invalid_parameter_value or check_violation then null; end;
  end loop;
  v_result:=public.task_entry_add(v_team,v_event,v_entry_id,v_entry);
  if v_result->'taskIds' is distinct from jsonb_build_array(v_item_id,v_moved_id)
    or public.task_entry_add(v_team,v_event,v_entry_id,v_entry) is distinct from v_result then
    raise exception 'Joined entry lost task identities on exact replay.';
  end if;
  select task into strict v_task from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_item_id::text;
  v_joined_id:=(v_task->>'eventBoothId')::uuid;
  if v_joined_id is null or v_joined_id in (v_a,v_b) or v_task->>'boothCode' is distinct from 'T02ab'
    or v_task->'joinedBoothIds' is distinct from jsonb_build_array(v_a,v_b)
    or v_task->'joinedBoothCodes' is distinct from '["T02a","T02b"]'::jsonb
    or v_task#>>'{boothTaskNote,text}' is distinct from 'Shared booth note'
    or v_task#>>'{boothTaskNote,images,0,path}' is distinct from v_note_path then
    raise exception 'Joined task does not expose a shared identity, both physical halves and its own note: %',v_task;
  end if;
  select booth into strict v_booth from jsonb_array_elements(public.task_entry_catalog(v_team,v_event)->'halls') hall,
    jsonb_array_elements(hall->'booths') booth where booth->>'id'=v_b::text;
  if v_booth#>>'{joinedBooth,id}' is distinct from v_joined_id::text
    or v_booth#>>'{joinedBooth,hasTasks}' is distinct from 'true' or v_booth->>'hasIndependentTasks'='true' then
    raise exception 'The other physical half did not expose the active joined task: %',v_booth;
  end if;
  begin
    perform public.task_entry_add(v_team,v_event,gen_random_uuid(),(v_entry-'joinedBoothId'-'boothNote')||jsonb_build_object('boothId',v_b,
      'items',jsonb_build_array(jsonb_set(v_entry->'items'->0,'{taskId}',to_jsonb(gen_random_uuid())))));
    raise exception 'Independent desktop entry accepted an occupied joined half.';
  exception when exclusion_violation then null; end;
  begin
    perform public.field_command(v_team,v_event,gen_random_uuid(),v_field_add);
    raise exception 'Independent field entry accepted an occupied joined half.';
  exception when exclusion_violation then null; end;
  v_preview:=public.preview_demand_import(v_team,v_event,v_import_document);
  if (v_preview->>'canCommit')::boolean then
    v_import_batch:=(v_preview->>'batchId')::uuid;
    begin
      perform public.commit_demand_import(v_team,v_event,v_import_batch);
      raise exception 'Independent import accepted an occupied joined half.';
    exception when exclusion_violation then null; end;
  end if;

  perform pg_temp.joined_booth_actor(v_other_runner);
  if exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'eventBoothId'=v_joined_id::text)
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_note_path) then
    raise exception 'The joined booth exposed tasks or its note outside the activity day.';
  end if;
  perform pg_temp.joined_booth_actor(v_runner);
  if not exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_note_path) then
    raise exception 'The joined note image is unavailable to a runner on the correct day.';
  end if;
  v_field_add:=v_field_add||jsonb_build_object('boothId',v_joined_id);
  v_result:=public.field_command(v_team,v_event,v_field_op,v_field_add);
  v_field_id:=(v_result->>'taskId')::uuid;
  if public.field_command(v_team,v_event,v_field_op,v_field_add) is distinct from v_result then
    raise exception 'Field quick add did not replay as a day-only participant.';
  end if;
  if not exists(select 1 from public.list_demand_tasks(v_team,v_event) task
    where task->>'taskId'=v_field_id::text and task->>'eventBoothId'=v_joined_id::text and task->>'boothCode'='T02ab') then
    raise exception 'Field quick add did not reuse the active joined identity.';
  end if;
  perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_item_id,
    'version','1','quantity',2,'unitPriceMinor',700,'resultStatus','purchased','note','Bought both'));
  v_report:=public.field_reconciliation_report(v_team,v_event,v_day)->'lines';
  if jsonb_array_length(v_report)<>3 or not (v_report @> jsonb_build_array(jsonb_build_object('taskId',v_item_id,'boothId',v_joined_id,
    'boothCode','T02ab','referencePriceMinor',500,'plannedMinor','1000','unitPriceMinor',700,'actualMinor','1400')))
    or not exists(select 1 from public.booth_tasks where id=v_item_id and exception_flags @> array['price_exceeds_limit']) then
    raise exception 'Joined reconciliation duplicated lines or changed purchase and budget accounting: %',v_report;
  end if;

  perform pg_temp.joined_booth_actor(v_owner);
  v_relocate:=jsonb_build_object('type','relocate','items',jsonb_build_array(jsonb_build_object('taskId',v_moved_id,'version','1')));
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),v_relocate||jsonb_build_object('targetDay',v_day+1));
    raise exception 'Joined relocation accepted a destination with an independent half task.';
  exception when exclusion_violation then null; end;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),v_relocate||jsonb_build_object('targetDay',v_day+2));
    raise exception 'Joined relocation accepted a map without the pair.';
  exception when invalid_parameter_value then null; end;
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','remove',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_independent_id,'version','2'))));
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),v_relocate||jsonb_build_object('targetDay',v_day+1,'boothCode','T2ab'));
  select task into strict v_task from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_moved_id::text;
  v_other_joined_id:=(v_task->>'eventBoothId')::uuid;
  if v_other_joined_id is null or v_other_joined_id=v_joined_id or v_task->>'eventMapId' is distinct from v_other_map::text
    or v_task->>'boothCode' is distinct from 'T02ab' or v_task->'joinedBoothIds' is distinct from jsonb_build_array(v_other_a,v_other_b)
    or v_task#>>'{boothTaskNote,text}' is not null then
    raise exception 'Relocation did not bind the two real destination halves and keep the old booth note separate: %',v_task;
  end if;

  perform public.add_event_map_template(v_team,v_event,v_template,3);
  v_preview:=public.preview_event_map_replacement(v_team,v_event,v_map,v_template,2);
  if not (v_preview->'blocked' @> '["T02a","T02b"]'::jsonb) then
    raise exception 'Map replacement did not protect both physical halves: %',v_preview;
  end if;
  begin
    perform public.replace_event_map(v_team,v_event,v_map,v_map_version,v_template,2,gen_random_uuid());
    raise exception 'Replacing the map silently removed a joined half.';
  exception when check_violation then null; end;
  v_preview:=public.preview_event_map_replacement(v_team,v_event,v_map,v_template,3);
  if v_preview->'blocked' is distinct from '[]'::jsonb then
    raise exception 'A complete replacement pair did not match: %',v_preview;
  end if;
  perform public.replace_event_map(v_team,v_event,v_map,v_map_version,v_template,3,gen_random_uuid());
  select task into strict v_task from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_item_id::text;
  if v_task->>'eventBoothId' is distinct from v_joined_id::text or v_task->>'boothCode' is distinct from 'T2ab'
    or v_task->'joinedBoothIds' is distinct from jsonb_build_array(v_a,v_b)
    or v_task->'joinedBoothCodes' is distinct from '["T2a","T2b"]'::jsonb then
    raise exception 'The replacement changed stable task/half identities or retained an obsolete label: %',v_task;
  end if;
  v_independent_id:=(public.field_command(v_team,v_event,gen_random_uuid(),v_field_add||jsonb_build_object('boothId',
    (select id from public.event_booths where event_map_id=v_other_map and normalized_booth_code='T03b')))->>'taskId')::uuid;
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','relocate',
    'targetDay',v_day,'boothCode','T02a','items',jsonb_build_array(jsonb_build_object('taskId',v_independent_id,'version','1'))));
  if not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_independent_id::text
    and task->>'boothIsMapped'='false') then
    raise exception 'Expected an independent correction that only maps under the replacement numbering.';
  end if;
  v_preview:=public.preview_event_map_replacement(v_team,v_event,v_map,v_template,1);
  if not (v_preview->'blocked' ? 'T2a') then
    raise exception 'A replacement would map an independent task onto an active joined half: %',v_preview;
  end if;
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','remove',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_independent_id,'version','2'))));
  v_preview:=public.preview_event_map_replacement(v_team,v_event,v_map,v_template,1);
  if v_preview->'blocked' is distinct from '[]'::jsonb then
    raise exception 'An archived location correction still blocks a compatible map replacement: %',v_preview;
  end if;
  reset role;
end;
$$;

select 'Joined booths verified shared identity, occupied halves, day-scoped notes, field purchases, relocation and replacement.' as verification;
rollback;
