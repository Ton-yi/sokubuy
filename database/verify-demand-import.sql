-- Run after demand-import.sql as the database administrator. All fixtures roll back.
begin;

do $$
declare
  owner_user uuid := gen_random_uuid();
  lead_user uuid := gen_random_uuid();
  runner_user uuid := gen_random_uuid();
  outsider_user uuid := gen_random_uuid();
  team_key uuid := gen_random_uuid();
  outsider_team uuid := gen_random_uuid();
  event_key uuid := gen_random_uuid();
  other_event uuid := gen_random_uuid();
  venue_key uuid := gen_random_uuid();
  duplicate_venue uuid := gen_random_uuid();
  east_hall uuid := gen_random_uuid();
  west_hall uuid := gen_random_uuid();
  east_map uuid;
  west_map uuid;
  other_map uuid;
  east_booth uuid;
  west_booth uuid;
  other_booth uuid;
  preview jsonb;
  imported jsonb;
  stale_preview jsonb;
  remapped jsonb;
  first_batch uuid;
  list_rows jsonb;
  first_task uuid;
  revision_before bigint;
  cells constant jsonb := '[{"id":"row-07","prefix":"A","number":7,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.5,"height":0.4}}]';
  rules constant jsonb := '{"format":"hyphenated","numberWidth":2}';
  source constant jsonb := '{
    "format":"stallrun.demand-import.v2","sourceSystem":"verify-cloud-v2","currency":"JPY",
    "customers":[{"customerRef":"east","displayName":"青禾"},{"customerRef":"west","displayName":"白桃"}],
    "booths":[
      {"boothRef":"b123","venueName":"東京ビッグサイト","hallName":"東１２３","boothCode":"A-07a",
       "boothImage":[{"url":"https://example.com/east.png"}],"boothURL":"https://example.com/east"},
      {"boothRef":"b456","venueName":"東京ビッグサイト","hallName":"東456","boothCode":"A-07a"}
    ],
    "boothCustomerNotes":[{"boothRef":"b123","customerRef":"east","note":"东馆摊位备注"}],
    "requests":[
      {"externalRequestId":"v2-e1","customerRef":"east","boothRef":"b123","itemName":"同款新刊","quantityRequested":2,
       "unitLabel":"本","maxUnitPriceMinor":1800,"priority":"high","note":"商品行备注",
       "requestImage":[{"url":"https://example.com/1.png","alt":"封面"},{"url":"https://example.com/2.png"}]},
      {"externalRequestId":"v2-e2","customerRef":"west","boothRef":"b123","itemName":"同款新刊","quantityRequested":1,
       "unitLabel":"本","maxUnitPriceMinor":0},
      {"externalRequestId":"v2-w1","customerRef":"east","boothRef":"b456","itemName":"西馆套装","quantityRequested":1,
       "unitLabel":"套","maxUnitPriceMinor":null}
    ]
  }';
  new_demand jsonb := jsonb_set(source,'{requests,0,externalRequestId}','"v2-new"');
begin
  if has_function_privilege('anon','public.preview_demand_import(uuid,uuid,jsonb,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.commit_demand_import(uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.list_demand_tasks(uuid,uuid,uuid)','EXECUTE')
    or has_table_privilege('authenticated','public.import_batches','INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','public.source_requests','INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','public.booth_tasks','INSERT,UPDATE,DELETE')
    or has_column_privilege('authenticated','public.source_requests','raw_payload','SELECT') then
    raise exception 'Demand import gave the browser unintended read/write grants.';
  end if;

  insert into auth.users(id) values (owner_user),(lead_user),(runner_user),(outsider_user);
  insert into public.teams(id,name,created_by) values (team_key,'Temporary demand import team',owner_user),
    (outsider_team,'Temporary separate team',outsider_user);
  insert into public.team_members(team_id,user_id,role,display_name) values
    (team_key,owner_user,'owner','Owner'),(team_key,lead_user,'member','Lead'),
    (team_key,runner_user,'member','Runner'),(outsider_team,outsider_user,'owner','Outsider');
  insert into public.events(id,team_id,name,status) values (event_key,team_key,'Temporary demand event','draft'),
    (other_event,team_key,'Temporary separate event','draft');
  insert into public.event_members(team_id,event_id,user_id,role) values (team_key,event_key,lead_user,'lead'),
    (team_key,event_key,runner_user,'runner');
  insert into public.venues(id,team_id,name) values (venue_key,team_key,'東京ビッグサイト'),
    (duplicate_venue,team_key,'東京ビッグサイト');

  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',owner_user::text,true);
  set local role authenticated;
  east_map := (public.publish_event_map(team_key,event_key,gen_random_uuid(),venue_key,east_hall,
    '東１２３','Temporary East 123 map',cells,rules)->>'id')::uuid;
  west_map := (public.publish_event_map(team_key,event_key,gen_random_uuid(),venue_key,west_hall,
    '東４５６','Temporary East 456 map',cells,rules)->>'id')::uuid;
  other_map := (public.publish_event_map(team_key,other_event,gen_random_uuid(),venue_key,east_hall,
    '東１２３','Temporary other event map',cells,rules)->>'id')::uuid;
  select id into strict other_booth from public.event_booths where event_map_id=other_map and normalized_booth_code='A-07a';

  perform set_config('request.jwt.claims',jsonb_build_object('sub',lead_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',lead_user::text,true);
  select id into strict east_booth from public.event_booths where event_map_id=east_map and normalized_booth_code='A-07a';
  select id into strict west_booth from public.event_booths where event_map_id=west_map and normalized_booth_code='A-07a';
  preview := public.preview_demand_import(team_key,event_key,source);
  first_batch := (preview->>'batchId')::uuid;
  if first_batch is null or preview->'canCommit' is distinct from 'true'::jsonb
    or jsonb_array_length(preview->'rows')<>3
    or not (preview->'rows' @> jsonb_build_array(
      jsonb_build_object('externalRequestId','v2-e1','status','ready','eventBoothId',east_booth),
      jsonb_build_object('externalRequestId','v2-e2','status','ready','eventBoothId',east_booth),
      jsonb_build_object('externalRequestId','v2-w1','status','ready','eventBoothId',west_booth)))
    or exists (select 1 from public.booth_tasks where event_id=event_key) then
    raise exception 'Preview failed cross-hall matching or created tasks before confirmation: %',preview;
  end if;

  imported := public.commit_demand_import(team_key,event_key,first_batch);
  if imported->'added' is distinct from '3'::jsonb or imported->'duplicates' is distinct from '0'::jsonb
    or public.commit_demand_import(team_key,event_key,first_batch) is distinct from imported
    or (select count(*) from public.booth_tasks where event_id=event_key)<>3 then
    raise exception 'Commit did not atomically publish three tasks and replay its original result: %',imported;
  end if;
  select last_revision into strict revision_before from public.events where id=event_key;
  preview := public.preview_demand_import(team_key,event_key,source);
  if exists (select 1 from jsonb_array_elements(preview->'rows') r where r->>'status' is distinct from 'duplicate') then
    raise exception 'A new identical preview was not recognized as duplicate: %',preview;
  end if;
  imported := public.commit_demand_import(team_key,event_key,(preview->>'batchId')::uuid);
  if imported->'added' is distinct from '0'::jsonb or imported->'duplicates' is distinct from '3'::jsonb
    or (select last_revision from public.events where id=event_key)<>revision_before
    or (select count(*) from public.booth_tasks where event_id=event_key)<>3 then
    raise exception 'Duplicate-only confirmation changed tasks or event revision: %',imported;
  end if;

  preview := public.preview_demand_import(team_key,event_key,jsonb_set(source,'{requests,1,quantityRequested}','2'));
  if preview->'canCommit' is distinct from 'false'::jsonb
    or not (preview->'rows' @> '[{"externalRequestId":"v2-e2","status":"conflict"}]') then
    raise exception 'Changed demand for an imported external ID was not blocked: %',preview;
  end if;
  begin
    perform public.commit_demand_import(team_key,event_key,(preview->>'batchId')::uuid);
    raise exception 'A blocked conflicting preview was committed.';
  exception when invalid_parameter_value then null; end;

  preview := public.preview_demand_import(team_key,event_key,jsonb_set(new_demand,'{booths,0,boothCode}','"A-07"'));
  if preview->'canCommit' is distinct from 'false'::jsonb
    or not exists (select 1 from jsonb_array_elements(preview->'rows') r
      where r->>'externalRequestId'='v2-new' and r->>'status' in ('unmatched','ambiguous')) then
    raise exception 'A split booth with no suffix was automatically selected: %',preview;
  end if;
  begin
    perform public.preview_demand_import(team_key,event_key,new_demand,jsonb_build_object('b123',other_booth));
    raise exception 'A booth from another activity was accepted as a manual override.';
  exception when invalid_parameter_value then null; end;

  stale_preview := public.preview_demand_import(team_key,event_key,new_demand);
  if stale_preview->'canCommit' is distinct from 'true'::jsonb then
    raise exception 'A new demand could not be previewed before changing the maps.';
  end if;
  perform public.publish_event_map(team_key,event_key,gen_random_uuid(),duplicate_venue,gen_random_uuid(),
    '東１２３','Temporary ambiguous map',cells,rules);
  begin
    perform public.commit_demand_import(team_key,event_key,(stale_preview->>'batchId')::uuid);
    raise exception 'A preview with a newly ambiguous booth was committed.';
  exception when serialization_failure then null; end;
  if (select count(*) from public.booth_tasks where event_id=event_key)<>3 then
    raise exception 'Rejecting a stale preview partially changed tasks.';
  end if;

  preview := public.preview_demand_import(team_key,event_key,new_demand);
  if preview->'canCommit' is distinct from 'false'::jsonb
    or not (preview->'rows' @> '[{"externalRequestId":"v2-new","status":"ambiguous"}]') then
    raise exception 'An ambiguous booth did not require explicit confirmation: %',preview;
  end if;
  remapped := public.preview_demand_import(team_key,event_key,new_demand,jsonb_build_object('b123',east_booth));
  if remapped->'canCommit' is distinct from 'true'::jsonb
    or not (remapped->'rows' @> jsonb_build_array(
      jsonb_build_object('externalRequestId','v2-new','status','ready','eventBoothId',east_booth))) then
    raise exception 'Manual resolution did not select the requested same-activity booth: %',remapped;
  end if;

  -- The local runner injects a task failure. On hosted PostgreSQL, roll a
  -- successful call back to the surrounding savepoint instead of changing DDL.
  perform set_config('stallrun.verify_failed_demand_event',event_key::text,true);
  begin
    perform public.commit_demand_import(team_key,event_key,(remapped->>'batchId')::uuid);
    if current_setting('stallrun.verify_inject_task_failure',true)='on' then
      raise exception 'The injected task failure did not reject the commit.';
    end if;
    raise exception 'Roll back the fixture commit.' using errcode='P0010';
  exception when check_violation then
    if current_setting('stallrun.verify_inject_task_failure',true) is distinct from 'on'
      or sqlerrm not like '%verify_demand_task_insert_failure%' then raise; end if;
  when sqlstate 'P0010' then null;
  end;
  perform set_config('stallrun.verify_failed_demand_event','',true);
  if (select count(*) from public.source_requests where event_id=event_key)<>3
    or (select count(*) from public.booth_tasks where event_id=event_key)<>3
    or not exists (select 1 from public.import_batches where id=(remapped->>'batchId')::uuid and status='preview') then
    raise exception 'A failing task insertion left partial requests, tasks or a committed batch.';
  end if;
  imported := public.commit_demand_import(team_key,event_key,(remapped->>'batchId')::uuid);
  if imported->'added' is distinct from '1'::jsonb or imported->'duplicates' is distinct from '2'::jsonb then
    raise exception 'A manually resolved batch could not be committed after retry: %',imported;
  end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',runner_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',runner_user::text,true);
  select jsonb_agg(t.entry order by (t.entry->>'taskId')::uuid) into list_rows
    from public.list_demand_tasks(team_key,event_key) t(entry);
  if jsonb_array_length(list_rows) is distinct from 4
    or not exists (select 1 from jsonb_array_elements(list_rows) r where
      r @> jsonb_build_object('eventBoothId',east_booth,'eventMapId',east_map,'customerRef','east','customerName','青禾',
        'quantityRequested',2,'unitLabel','本','maxUnitPriceMinor',1800,'assignedTo',null,'note','商品行备注',
        'boothCustomerNote','东馆摊位备注','boothURL','https://example.com/east','resultStatus','not_recorded')
      and jsonb_array_length(r->'requestImage')=2 and (r->'requestImage'->0->>'url')='https://example.com/1.png'
      and jsonb_array_length(r->'boothImage')=1)
    or not exists (select 1 from jsonb_array_elements(list_rows) r where
      r @> jsonb_build_object('eventBoothId',east_booth,'customerRef','west','maxUnitPriceMinor',0)
      and r->>'boothCustomerNote' is null)
    or not exists (select 1 from jsonb_array_elements(list_rows) r where
      r @> jsonb_build_object('eventBoothId',west_booth,'eventMapId',west_map,'customerRef','east',
        'maxUnitPriceMinor',null,'unitLabel','套','hallName','東４５６')
      and r->>'boothCustomerNote' is null) then
    raise exception 'The invited runner did not see correctly isolated customers, media and halls: %',list_rows;
  end if;
  first_task := (list_rows->0->>'taskId')::uuid;
  if (select count(*) from public.list_demand_tasks(team_key,event_key,first_task))<>3 then
    raise exception 'The shared-task cursor did not resume after the specified task.';
  end if;
  begin
    perform public.preview_demand_import(team_key,event_key,source);
    raise exception 'A runner could preview a cloud import.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.commit_demand_import(team_key,event_key,first_batch);
    raise exception 'A runner could commit or replay another member’s import.';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',outsider_user,'role','authenticated','is_anonymous',false)::text,true);
  perform set_config('request.jwt.claim.sub',outsider_user::text,true);
  if exists (select 1 from public.booth_tasks where event_id=event_key)
    or exists (select 1 from public.source_requests where event_id=event_key) then
    raise exception 'An outsider could read cloud demand tables.';
  end if;
  begin
    if exists (select 1 from public.list_demand_tasks(team_key,event_key)) then
      raise exception 'An outsider could list another team’s tasks.';
    end if;
  exception when insufficient_privilege then null; end;
  reset role;
end;
$$;

set constraints all immediate;
rollback;
select 'Passed v2 preview, transactional confirmation, idempotent retry, stale and conflicting resolution, map/customer/media isolation, cursor pagination, and role checks. All fixtures rolled back.' as verification;
