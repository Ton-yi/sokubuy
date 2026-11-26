-- Published maps can be corrected without rebuilding existing tasks, imports or settlement.
begin;
set local lock_timeout='5s';

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_runner uuid:=gen_random_uuid(); v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid(); v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid(); v_op uuid:=gen_random_uuid(); v_day date:=date '2031-05-03';
  v_seed_template uuid:=gen_random_uuid();
  v_current_apply boolean:=to_regprocedure('public.apply_activity_map_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date)') is not null;
  v_image_hash text:=repeat('c',64);
  v_draft_path text:=v_team||'/'||v_team||'/template/'||v_image_hash;
  v_published_path text:=v_team||'/'||v_event||'/'||v_op;
  v_map uuid; v_other_map uuid; v_version uuid; v_other_version uuid;
  v_booth_one uuid; v_booth_two uuid; v_batch uuid;
  v_preview jsonb; v_result jsonb; v_original jsonb; v_import jsonb; v_frozen jsonb; v_task record;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_first jsonb:='{"format":"stallrun.map-template.v1","name":"Original","numbering":{"format":"hyphenated","numberWidth":2},"cells":[
    {"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
    {"id":"b","prefix":"A","number":2,"split":"single","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}}]}';
  v_replacement jsonb:='{"format":"stallrun.map-template.v1","name":"Corrected","numbering":{"format":"hyphenated","numberWidth":1},
    "background":{"name":"corrected.png","width":640,"height":480,"opacity":0.7},"cells":[
    {"id":"b","prefix":"A","number":1,"split":"single","geometry":{"x":0.3,"y":0.3,"width":0.1,"height":0.1}},
    {"id":"a","prefix":"A","number":2,"split":"single","geometry":{"x":0.1,"y":0.3,"width":0.1,"height":0.1}},
    {"id":"c","prefix":"A","number":3,"split":"single","geometry":{"x":0.5,"y":0.3,"width":0.1,"height":0.1}}]}';
  v_broken jsonb:=jsonb_set(v_replacement,'{cells,0,prefix}','"B"');
  v_document jsonb:='{"format":"stallrun.demand-import.v2","sourceSystem":"verify-map-replace","currency":"JPY",
    "customers":[{"customerRef":"buyer","displayName":"Buyer"}],
    "booths":[{"boothRef":"one","venueName":"Tokyo","hallName":"East","boothCode":"A-1","day":1},
      {"boothRef":"two","venueName":"Tokyo","hallName":"East","boothCode":"A-2","day":1}],
    "requests":[{"externalRequestId":"one","customerRef":"buyer","boothRef":"one","itemName":"First item","quantityRequested":1,"unitLabel":"件","maxUnitPriceMinor":10},
      {"externalRequestId":"two","customerRef":"buyer","boothRef":"two","itemName":"Second item","quantityRequested":1,"unitLabel":"件","maxUnitPriceMinor":20}]}';
begin
  if has_function_privilege('anon','public.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid)','EXECUTE')
    or has_function_privilege('anon','public.preview_event_map_replacement(uuid,uuid,uuid,uuid,integer)','EXECUTE')
    or has_table_privilege('authenticated','private.event_map_replacements','SELECT') then
    raise exception 'Map replacement grants exceed the intended RPC surface.';
  end if;
  insert into auth.users(id) values(v_owner),(v_runner);
  insert into public.teams(id,name,created_by) values(v_team,'Map replacement fixture',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (v_team,v_owner,'owner','Owner'),(v_team,v_runner,'member','Runner');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Two-day map replacement');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+2],0);
  if v_current_apply then
    perform public.save_map_draft(v_team,null,v_seed_template,0,v_first,v_location,null,gen_random_uuid());
    v_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_seed_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
    v_other_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_seed_template,1,0,gen_random_uuid(),v_day+2)->>'published_map_id')::uuid;
  else
    v_map:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'East','Original',
      v_first->'cells',v_first->'numbering',v_day)->>'id')::uuid;
    v_other_map:=(public.publish_event_map_for_day(v_team,v_event,gen_random_uuid(),v_venue,v_hall,'East','Other day',
      v_first->'cells',v_first->'numbering',v_day+2)->>'id')::uuid;
  end if;
  select template_version_id,to_jsonb(m) into strict v_version,v_original from public.event_maps m where id=v_map;
  select template_version_id into strict v_other_version from public.event_maps where id=v_other_map;
  select id into strict v_booth_one from public.event_booths where event_map_id=v_map and normalized_booth_code='A-01';
  select id into strict v_booth_two from public.event_booths where event_map_id=v_map and normalized_booth_code='A-02';
  v_batch:=(public.preview_demand_import(v_team,v_event,v_document)->>'batchId')::uuid;
  v_import:=public.commit_demand_import(v_team,v_event,v_batch);
  if v_import->'added' is distinct from '2'::jsonb then raise exception 'Fixture import failed: %',v_import; end if;
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('stallrun-map-drafts',v_draft_path,v_owner::text,'{"size":100,"mimetype":"image/png"}');
  perform public.save_map_draft(v_team,null,v_template,0,v_first,v_location,null,gen_random_uuid());
  perform public.save_map_draft(v_team,null,v_template,1,v_replacement,v_location,v_image_hash,gen_random_uuid(),v_draft_path);
  perform public.save_map_draft(v_team,null,v_template,2,v_broken,v_location,null,gen_random_uuid());
  perform public.add_event_map_template(v_team,v_event,v_template,1);
  perform public.add_event_map_template(v_team,v_event,v_template,3);
  begin
    perform public.preview_event_map_replacement(v_team,v_event,v_map,v_template,2);
    raise exception 'The replacement preview accepted an unpinned template.';
  exception when foreign_key_violation then null; end;
  v_preview:=public.preview_event_map_replacement(v_team,v_event,v_map,v_template,3);
  if v_preview->'blocked' is distinct from '["A-01"]'::jsonb then
    raise exception 'The replacement missed an unmatched requested booth: %',v_preview;
  end if;
  begin
    perform public.replace_event_map(v_team,v_event,v_map,v_version,v_template,3,gen_random_uuid());
    raise exception 'The replacement accepted an unmatched requested booth.';
  exception when check_violation then null; end;
  perform public.add_event_map_template(v_team,v_event,v_template,2);

  perform set_config('request.jwt.claim.sub',v_runner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_runner,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.preview_event_map_replacement(v_team,v_event,v_map,v_template,2);
    raise exception 'A runner could preview a replacement.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.replace_event_map(v_team,v_event,v_map,v_version,v_template,2,gen_random_uuid());
    raise exception 'A runner could replace a published map.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub',v_owner::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated','is_anonymous',false)::text,true);
  v_preview:=public.preview_event_map_replacement(v_team,v_event,v_map,v_template,2);
  if v_preview->'blocked' is distinct from '[]'::jsonb or v_preview->>'matched_count' is distinct from '2'
    or v_preview->>'template_version_id' is distinct from v_version::text then
    raise exception 'The replacement did not match both original requests using the new numbering: %',v_preview;
  end if;
  begin
    perform public.replace_event_map(v_team,v_event,v_map,v_version,v_template,2,v_op);
    raise exception 'An image template was published without its event-scoped image.';
  exception when foreign_key_violation then null; end;
  insert into storage.objects(bucket_id,name,owner_id,metadata)
    values('stallrun-event-maps',v_published_path,v_owner::text,'{"size":100,"mimetype":"image/png"}');
  v_result:=public.replace_event_map(v_team,v_event,v_map,v_version,v_template,2,v_op);
  if v_result->>'id' is distinct from v_map::text or v_result->>'booth_count' is distinct from '3'
    or public.replace_event_map(v_team,v_event,v_map,v_version,v_template,2,v_op) is distinct from v_result then
    raise exception 'Map replacement failed or lost its retry identity: %',v_result;
  end if;
  begin
    perform public.replace_event_map(v_team,v_event,v_map,v_version,v_template,2,gen_random_uuid());
    raise exception 'The replacement accepted a stale map version.';
  exception when serialization_failure then null; end;
  if not exists(select 1 from public.event_booths where id=v_booth_one and event_map_id=v_map and normalized_booth_code='A-1' and cell_key='b')
    or not exists(select 1 from public.event_booths where id=v_booth_two and event_map_id=v_map and normalized_booth_code='A-2' and cell_key='a')
    or not exists(select 1 from public.event_maps where id=v_other_map and template_version_id=v_other_version)
    or not exists(select 1 from public.event_maps where id=v_map and template_snapshot#>>'{background,path}'=v_published_path)
    or (select count(*) from public.event_booths where event_map_id=v_map)<>3 then
    raise exception 'Map replacement lost stable booth identity, missed a new unit, or affected another day.';
  end if;
  if public.commit_demand_import(v_team,v_event,v_batch) is distinct from v_import then
    raise exception 'Committed import lost its operation retry after replacing a map.';
  end if;
  v_preview:=public.preview_demand_import(v_team,v_event,v_document);
  if v_preview->'canCommit' is distinct from 'true'::jsonb
    or exists(select 1 from jsonb_array_elements(v_preview->'rows') r where r->>'status' is distinct from 'duplicate') then
    raise exception 'Previously imported requests no longer deduplicate after map correction: %',v_preview;
  end if;
  v_preview:=public.preview_demand_import(v_team,v_event,jsonb_set(jsonb_set(v_document #- '{booths,1}' #- '{requests,1}',
    '{booths,0,boothCode}','"A-3"'),'{requests,0,externalRequestId}','"new"'));
  if v_preview->'canCommit' is distinct from 'true'::jsonb or v_preview->'rows'->0->>'status' is distinct from 'ready' then
    raise exception 'A new import did not match the corrected published snapshot: %',v_preview;
  end if;
  reset role;
  if not exists (select 1 from private.event_map_replacements r where r.map_id=v_map and r.previous_version_id=v_version
    and r.previous_map=v_original and jsonb_array_length(r.previous_booths)=2)
    or not exists (select 1 from public.template_versions where id=v_version and status='published' and version=1) then
    raise exception 'Map correction overwrote its immutable historical publication.';
  end if;
  begin
    update public.event_maps set name='Unauthorized edit' where id=v_map;
    raise exception 'The map accepted a direct update.';
  exception when sqlstate '55000' then null; end;
  begin
    update public.event_booths set geometry=geometry where id=v_booth_one;
    raise exception 'The booth accepted a direct update.';
  exception when sqlstate '55000' then null; end;

  set local role authenticated;
  for v_task in select id,version from public.booth_tasks where event_id=v_event loop
    if not v_current_apply then
      perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','claim','items',
        jsonb_build_array(jsonb_build_object('taskId',v_task.id,'version',v_task.version::text))));
      v_task.version:=v_task.version+1;
    end if;
    v_result:=public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','record','taskId',v_task.id,
      'version',v_task.version::text,'quantity',1,'unitPriceMinor',10,'resultStatus','purchased','note',''));
    if v_current_apply then
      perform public.field_reconciliation_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
        'type','confirm','taskId',v_task.id,'purchaseId',v_result->>'purchaseId','reviewRevision',null));
    end if;
  end loop;
  if v_current_apply then
    perform public.field_formal_settlement_command(v_team,v_event,gen_random_uuid(),jsonb_build_object(
      'type','freeze','day',v_day,'expectedRevision',public.field_formal_settlement_report(v_team,v_event,v_day)->>'revision'));
    v_frozen:=public.field_formal_settlement_report(v_team,v_event,v_day)->'version';
    if v_frozen->>'id' is null then raise exception 'The fixture did not produce a frozen day settlement.'; end if;
  else
    perform public.field_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','finalize',
      'expectedRevision',public.field_settlement_report(v_team,v_event)->>'revision'));
    v_frozen:=public.field_settlement_report(v_team,v_event)-'revision';
    if v_frozen->>'settlementId' is null then raise exception 'The fixture did not produce a frozen settlement.'; end if;
  end if;
  select template_version_id into strict v_version from public.event_maps where id=v_map;
  perform public.replace_event_map(v_team,v_event,v_map,v_version,v_template,1,gen_random_uuid());
  if v_current_apply then
    v_result:=public.field_formal_settlement_report(v_team,v_event,v_day)->'version';
  else
    v_result:=public.field_settlement_report(v_team,v_event)-'revision';
  end if;
  if v_result is distinct from v_frozen then
    raise exception 'Map correction changed a frozen settlement.';
  end if;
  reset role;
end;
$$;
rollback;
select 'Map replacement: pinned template, published history, task and booth identity, import deduplication, stale write and permissions, independent day, and frozen settlement passed.' as verification;
