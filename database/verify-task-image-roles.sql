-- Verify the active image roles without keeping any fixture data.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.task_image_role_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.task_image_refs(p_images jsonb) returns text[]
language sql immutable as $$
  select array(select coalesce(image->>'path',image->>'url') from jsonb_array_elements(p_images) image order by 1);
$$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_same_day uuid:=gen_random_uuid();
  v_other_day uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_map uuid;
  v_other_map uuid;
  v_booth uuid;
  v_other_booth uuid;
  v_a uuid;
  v_b uuid;
  v_desktop_task uuid:=gen_random_uuid();
  v_joined_task uuid:=gen_random_uuid();
  v_other_task uuid:=gen_random_uuid();
  v_added_task uuid:=gen_random_uuid();
  v_imported_task uuid;
  v_imported_companion uuid;
  v_day date:=date '2099-12-11';
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_template_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Task image role fixture",
    "numbering":{"format":"compact","numberWidth":2},"cells":[
      {"id":"single-01","prefix":"T","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},
      {"id":"split-02","prefix":"T","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.4,"y":0.1,"width":0.2,"height":0.2}}
    ]}';
  v_booth_url constant text:='https://example.com/stallrun-catalog.png';
  v_request_url constant text:='https://example.com/stallrun-demand.png';
  v_import_document jsonb:=jsonb_build_object('format','stallrun.demand-import.v2','sourceSystem','verify-task-image-roles','currency','JPY',
    'customers',jsonb_build_array(jsonb_build_object('customerRef','buyer','displayName','Buyer')),
    'booths',jsonb_build_array(jsonb_build_object('boothRef','ordinary','venueName','Tokyo','hallName','East','boothCode','T01','day',1,
      'boothImage',jsonb_build_array(jsonb_build_object('url',v_booth_url,'alt','Imported catalog')))),
    'requests',jsonb_build_array(
      jsonb_build_object('externalRequestId','first','customerRef','buyer','boothRef','ordinary','itemName','Imported first',
        'quantityRequested',1,'unitLabel','件','maxUnitPriceMinor',null,'requestImage',jsonb_build_array(
          jsonb_build_object('url',v_booth_url),jsonb_build_object('url',v_request_url,'alt','Imported demand'))),
      jsonb_build_object('externalRequestId','second','customerRef','buyer','boothRef','ordinary','itemName','Imported companion',
        'quantityRequested',1,'unitLabel','件','maxUnitPriceMinor',null,'requestImage',jsonb_build_array(jsonb_build_object('url',v_request_url)))));
  v_catalog_path text;
  v_joined_path text;
  v_desktop_path text;
  v_new_catalog_path text;
  v_added_catalog_path text;
  v_new_product_path text;
  v_field_product_path text;
  v_field_desktop_path text;
  v_legacy_field_path text;
  v_comment_path text;
  v_comment_id uuid:=gen_random_uuid();
  v_rows jsonb;
  v_row jsonb;
  v_preview jsonb;
  v_edit jsonb;
  v_receipt jsonb;
  v_edit_id uuid:=gen_random_uuid();
begin
  if not has_column_privilege('authenticated','public.booth_tasks','id','SELECT')
    or has_column_privilege('authenticated','public.booth_tasks','field_request_images','SELECT')
    or has_column_privilege('authenticated','public.booth_tasks','field_product_images','SELECT')
    or has_column_privilege('authenticated','public.source_requests','item_image_url','SELECT') then
    raise exception 'Direct task reads cannot expose raw image references or hide the existing task identity.';
  end if;
  insert into auth.users(id) values(v_owner),(v_same_day),(v_other_day);
  insert into public.teams(id,name,created_by) values(v_team,'Task image role verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_same_day,'member','Day one','event_guest'),
    (v_team,v_other_day,'member','Day two','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Task image role fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East');

  set local role authenticated;
  perform pg_temp.task_image_role_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_day+1],0);
  perform public.save_map_draft(v_team,null,v_template,0,v_template_file,v_location,null,gen_random_uuid());
  v_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
  v_other_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day+1)->>'published_map_id')::uuid;
  select id into strict v_booth from public.event_booths where event_map_id=v_map and normalized_booth_code='T01';
  select id into strict v_other_booth from public.event_booths where event_map_id=v_other_map and normalized_booth_code='T01';
  select id into strict v_a from public.event_booths where event_map_id=v_map and normalized_booth_code='T02a';
  select id into strict v_b from public.event_booths where event_map_id=v_map and normalized_booth_code='T02b';
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_same_day,v_day),(v_team,v_event,v_other_day,v_day+1);

  v_catalog_path:=concat_ws('/',v_team,v_event,v_booth,'note',v_owner||'-'||gen_random_uuid()||'.png');
  v_joined_path:=concat_ws('/',v_team,v_event,v_a,'note',v_owner||'-'||gen_random_uuid()||'.png');
  v_desktop_path:=concat_ws('/',v_team,v_event,v_booth,v_desktop_task,v_owner||'-'||gen_random_uuid()||'.png');
  v_new_catalog_path:=concat_ws('/',v_team,v_event,v_booth,'note',v_owner||'-'||gen_random_uuid()||'.png');
  v_added_catalog_path:=concat_ws('/',v_team,v_event,v_booth,'note',v_owner||'-'||gen_random_uuid()||'.png');

  set local role authenticated;
  perform pg_temp.task_image_role_actor(v_owner);
  v_preview:=public.preview_demand_import(v_team,v_event,v_import_document);
  if v_preview->'canCommit' is distinct from 'true'::jsonb then
    raise exception 'Could not prepare the legacy image fixture: %',v_preview;
  end if;
  perform public.commit_demand_import(v_team,v_event,(v_preview->>'batchId')::uuid);
  select (task->>'taskId')::uuid into strict v_imported_task from public.list_demand_tasks(v_team,v_event) task where task->>'itemName'='Imported first';
  select (task->>'taskId')::uuid into strict v_imported_companion from public.list_demand_tasks(v_team,v_event) task where task->>'itemName'='Imported companion';
  v_new_product_path:=concat_ws('/',v_team,v_event,v_imported_task,v_owner||'-'||gen_random_uuid()||'.png');
  v_field_product_path:=concat_ws('/',v_team,v_event,v_imported_companion,v_same_day||'-'||gen_random_uuid()||'.png');
  v_field_desktop_path:=concat_ws('/',v_team,v_event,v_desktop_task,v_same_day||'-'||gen_random_uuid()||'.png');
  v_legacy_field_path:=concat_ws('/',v_team,v_event,v_imported_companion,v_owner||'-'||gen_random_uuid()||'.png');
  v_comment_path:=concat_ws('/',v_team,v_event,v_same_day,v_imported_companion,v_comment_id,'1-'||repeat('a',64)||'.png');

  insert into storage.objects(bucket_id,name,owner_id) values
    ('stallrun-demand-images',v_catalog_path,v_owner::text),('stallrun-demand-images',v_joined_path,v_owner::text),
    ('stallrun-demand-images',v_desktop_path,v_owner::text),('stallrun-demand-images',v_legacy_field_path,v_owner::text);
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','images',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_imported_companion,'version','1')),
    'requestImages',jsonb_build_array(v_request_url,v_legacy_field_path)));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_booth,
    'boothNote',jsonb_build_object('text','Booth note','images',jsonb_build_array(v_catalog_path),'version',null),
    'customerName','Desktop buyer','priority','normal','items',jsonb_build_array(jsonb_build_object(
      'taskId',v_desktop_task,'name','Desktop item','referenceUnitPriceMinor',null,'quantity',1,'maxUnitPriceMinor',null,
      'images',jsonb_build_array(v_desktop_path)))));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_a,'joinedBoothId',v_b,
    'boothNote',jsonb_build_object('text','','images',jsonb_build_array(v_joined_path),'version',null),
    'customerName','Joined buyer','priority','normal','items',jsonb_build_array(jsonb_build_object(
      'taskId',v_joined_task,'name','Joined item','referenceUnitPriceMinor',null,'quantity',1,'maxUnitPriceMinor',null,'images','[]'::jsonb))));
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_other_booth,
    'customerName','Next day buyer','priority','normal','items',jsonb_build_array(jsonb_build_object(
      'taskId',v_other_task,'name','Next day item','referenceUnitPriceMinor',null,'quantity',1,'maxUnitPriceMinor',null,'images','[]'::jsonb))));

  select jsonb_object_agg(task->>'taskId',task) into v_rows from public.list_demand_tasks(v_team,v_event) task;
  for v_row in select value from jsonb_each(v_rows) loop
    if v_row->'boothPhoto' is distinct from 'null'::jsonb then
      raise exception 'A mapped task did not expose the reserved booth photo slot: %',v_row;
    end if;
  end loop;
  if exists(select 1 from jsonb_each(v_rows) r where key in (v_imported_task::text,v_imported_companion::text,v_desktop_task::text)
      and pg_temp.task_image_refs(value->'catalogImages') is distinct from array(select unnest(array[v_booth_url,v_request_url,v_catalog_path,v_legacy_field_path]) order by 1))
    or v_rows->v_imported_task::text->'productImages' is distinct from '[]'::jsonb
    or v_rows->v_imported_companion::text->'productImages' is distinct from '[]'::jsonb
    or pg_temp.task_image_refs(v_rows->v_desktop_task::text->'productImages') is distinct from array[v_desktop_path]
    or pg_temp.task_image_refs(v_rows->v_joined_task::text->'catalogImages') is distinct from array[v_joined_path]
    or v_rows->v_other_task::text->'catalogImages' is distinct from '[]'::jsonb then
    raise exception 'Legacy and staged images did not resolve to shared, deduplicated catalog and item-specific product roles: %',v_rows;
  end if;
  select booth into strict v_row from jsonb_array_elements(public.task_entry_catalog(v_team,v_event)->'halls') hall,
    jsonb_array_elements(hall->'booths') booth where booth->>'id'=v_booth::text;
  if pg_temp.task_image_refs(v_row->'catalogImages') is distinct from
      array(select unnest(array[v_booth_url,v_request_url,v_catalog_path,v_legacy_field_path]) order by 1) then
    raise exception 'Task entry did not expose the shared booth catalog before adding another task: %',v_row;
  end if;
  select booth into strict v_row from jsonb_array_elements(public.task_entry_catalog(v_team,v_event)->'halls') hall,
    jsonb_array_elements(hall->'booths') booth where booth->>'id'=v_b::text;
  if pg_temp.task_image_refs(v_row#>'{joinedBooth,catalogImages}') is distinct from array[v_joined_path] then
    raise exception 'Task entry did not expose the joined catalog from the other mapped half: %',v_row;
  end if;

  perform pg_temp.task_image_role_actor(v_same_day);
  if (select count(*) from storage.objects where bucket_id='stallrun-demand-images'
      and name in (v_catalog_path,v_desktop_path,v_joined_path,v_legacy_field_path))<>4 then
    raise exception 'Some staged or legacy images are unavailable to an authorized same-day participant.';
  end if;
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-field-task-comments',v_comment_path,v_same_day::text);
  v_row:=public.write_field_task_comment(v_team,v_event,v_imported_companion,v_comment_id,v_same_day,null,null,
    '',array[v_comment_path],'{}',false,'{}');
  if v_row->'images' is distinct from jsonb_build_array(v_comment_path)
    or exists(select 1 from public.list_demand_tasks(v_team,v_event) task
      where pg_temp.task_image_refs(task->'catalogImages') @> array[v_comment_path]
        or pg_temp.task_image_refs(task->'productImages') @> array[v_comment_path]) then
    raise exception 'An image-only comment was rejected or appeared as booth or product content.';
  end if;
  perform pg_temp.task_image_role_actor(v_other_day);
  if (select count(*) from public.list_demand_tasks(v_team,v_event))<>1
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name in (v_catalog_path,v_desktop_path,v_joined_path,v_legacy_field_path))
    or exists(select 1 from storage.objects where bucket_id='stallrun-field-task-comments' and name=v_comment_path) then
    raise exception 'Images were exposed to a participant on the other day.';
  end if;

  perform pg_temp.task_image_role_actor(v_owner);
  insert into storage.objects(bucket_id,name,owner_id) values
    ('stallrun-demand-images',v_new_catalog_path,v_owner::text),('stallrun-demand-images',v_new_product_path,v_owner::text);
  v_edit:=jsonb_build_object('boothId',v_booth,'expectedEventRevision',public.field_snapshot(v_team,v_event)->>'revision',
    'catalogImages',jsonb_build_array(v_request_url,v_legacy_field_path,v_new_catalog_path),'items',jsonb_build_array(jsonb_build_object(
      'taskId',v_imported_task,'version',v_rows->v_imported_task::text->>'taskVersion','productImages',jsonb_build_array(v_new_product_path))));
  perform pg_temp.task_image_role_actor(v_same_day);
  begin
    perform public.task_booth_edit(v_team,v_event,v_edit_id,v_edit);
    raise exception 'A day runner could replace a shared booth catalog through the manager RPC.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.task_image_role_actor(v_owner);
  begin
    perform public.task_booth_edit(v_team,v_event,v_edit_id,jsonb_set(v_edit,'{catalogImages}',jsonb_build_array(v_joined_path)));
    raise exception 'A staged image from the joined booth could be moved into the ordinary booth catalog.';
  exception when insufficient_privilege or foreign_key_violation or invalid_parameter_value then null; end;
  begin
    perform public.task_booth_edit(v_team,v_event,v_edit_id,jsonb_set(v_edit,'{items,0,productImages}',jsonb_build_array(v_desktop_path)));
    raise exception 'An item could adopt another item''s private product image.';
  exception when insufficient_privilege or foreign_key_violation or invalid_parameter_value then null; end;
  if exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name in (v_new_catalog_path,v_new_product_path)) then
    raise exception 'Rejected product editing left new attachments linked to the booth.';
  end if;
  v_receipt:=public.task_booth_edit(v_team,v_event,v_edit_id,v_edit);
  if public.task_booth_edit(v_team,v_event,v_edit_id,v_edit) is distinct from v_receipt then
    raise exception 'Canonical image edits did not replay an exact operation.';
  end if;
  select jsonb_object_agg(task->>'taskId',task) into v_rows from public.list_demand_tasks(v_team,v_event) task;
  if exists(select 1 from jsonb_each(v_rows) r where key in (v_imported_task::text,v_imported_companion::text,v_desktop_task::text)
      and pg_temp.task_image_refs(value->'catalogImages') is distinct from array(select unnest(array[v_request_url,v_new_catalog_path,v_legacy_field_path]) order by 1))
    or pg_temp.task_image_refs(v_rows->v_imported_task::text->'productImages') is distinct from array[v_new_product_path]
    or pg_temp.task_image_refs(v_rows->v_desktop_task::text->'productImages') is distinct from array[v_desktop_path]
    or v_rows->v_imported_task::text#>>'{boothTaskNote,text}' is distinct from 'Booth note'
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_catalog_path) then
    raise exception 'Editing the catalog or product changed another role, lost the text note, or left removed attachments visible: %',v_rows;
  end if;

  perform pg_temp.task_image_role_actor(v_same_day);
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_field_product_path,v_same_day::text);
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','images',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_imported_companion,'version',v_rows->v_imported_companion::text->>'taskVersion')),
    'productImages',jsonb_build_array(v_field_product_path)));
  select task into strict v_row from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_imported_companion::text;
  if pg_temp.task_image_refs(v_row->'productImages') is distinct from array[v_field_product_path]
    or pg_temp.task_image_refs(v_row->'catalogImages') is distinct from array(select unnest(array[v_request_url,v_new_catalog_path,v_legacy_field_path]) order by 1)
    or (select count(*) from storage.objects where bucket_id='stallrun-demand-images' and name in (v_field_product_path,v_legacy_field_path))<>2 then
    raise exception 'The on-site product edit was not kept separate from the booth catalog: %',v_row;
  end if;
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_field_desktop_path,v_same_day::text);
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','images',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_desktop_task,'version',v_rows->v_desktop_task::text->>'taskVersion')),
    'productImages',jsonb_build_array(v_desktop_path,v_field_desktop_path)));
  if not exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_desktop_task::text
      and pg_temp.task_image_refs(task->'productImages')=array(select unnest(array[v_desktop_path,v_field_desktop_path]) order by 1))
    or (select count(*) from storage.objects where bucket_id='stallrun-demand-images' and name in (v_desktop_path,v_field_desktop_path))<>2 then
    raise exception 'The on-site product editor could not retain a desktop product image.';
  end if;

  perform pg_temp.task_image_role_actor(v_owner);
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_added_catalog_path,v_owner::text);
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_booth,
    'boothNote',jsonb_build_object('text','Booth note','images',jsonb_build_array(v_added_catalog_path),'version',v_row#>>'{boothTaskNote,version}'),
    'customerName','Additional buyer','priority','normal','items',jsonb_build_array(jsonb_build_object(
      'taskId',v_added_task,'name','Additional item','referenceUnitPriceMinor',null,'quantity',1,'maxUnitPriceMinor',null,'images','[]'::jsonb))));
  select task into strict v_row from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_added_task::text;
  if pg_temp.task_image_refs(v_row->'catalogImages') is distinct from array(select unnest(array[v_request_url,v_new_catalog_path,v_added_catalog_path,v_legacy_field_path]) order by 1)
    or v_row->'productImages' is distinct from '[]'::jsonb then
    raise exception 'Later task entry lost edited catalog images or revived a removed legacy image: %',v_row;
  end if;
  select task into strict v_row from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_imported_companion::text;
  perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','relocate','targetDay',v_day+1,
    'items',jsonb_build_array(jsonb_build_object('taskId',v_imported_companion,'version',v_row->>'taskVersion'))));
  perform pg_temp.task_image_role_actor(v_other_day);
  select task into strict v_row from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_imported_companion::text;
  if v_row->'catalogImages' is distinct from '[]'::jsonb
    or v_row->'boothImage' is distinct from '[]'::jsonb or v_row->'requestImage' is distinct from '[]'::jsonb
    or pg_temp.task_image_refs(v_row->'productImages') is distinct from array[v_field_product_path]
    or not exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_field_product_path)
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_legacy_field_path) then
    raise exception 'Relocating a demand moved or exposed its original booth catalog: %',v_row;
  end if;
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','images',
      'items',jsonb_build_array(jsonb_build_object('taskId',v_imported_companion,'version',v_row->>'taskVersion')),
      'requestImages',jsonb_build_array('https://example.com/another-day.png')));
    raise exception 'A destination-only runner could edit the original booth catalog through a compatibility command.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.task_image_role_actor(v_owner);
  begin
    perform public.field_task_location_command(v_team,v_event,gen_random_uuid(),jsonb_build_object('type','images',
      'items',jsonb_build_array(jsonb_build_object('taskId',v_imported_companion,'version',v_row->>'taskVersion')),
      'productImages',jsonb_build_array(v_legacy_field_path)));
    raise exception 'A legacy booth catalog file could be reassigned to a product on another day.';
  exception when insufficient_privilege then null; end;
  perform pg_temp.task_image_role_actor(v_same_day);
  select task into strict v_row from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_added_task::text;
  if pg_temp.task_image_refs(v_row->'catalogImages') is distinct from array(select unnest(array[v_request_url,v_new_catalog_path,v_added_catalog_path,v_legacy_field_path]) order by 1)
    or not exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_legacy_field_path)
    or exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_field_product_path) then
    raise exception 'Original booth catalog links or storage were lost or exposed after relocation: %',v_row;
  end if;
  reset role;
  if not exists(select 1 from public.source_requests where team_id=v_team and event_id=v_event
      and request_images @> jsonb_build_array(jsonb_build_object('url',v_booth_url)))
    or not exists(select 1 from private.demand_booth_details where team_id=v_team and event_id=v_event
      and images @> jsonb_build_array(jsonb_build_object('url',v_booth_url))) then
    raise exception 'Catalog editing modified original imported data.';
  end if;
end;
$$;

select 'Task images verified shared catalog and independent product roles, legacy preservation, reserved booth photo, day and joined booth isolation, edits and exact retry.' as verification;
rollback;
