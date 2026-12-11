-- Verification-first rollback test suite for v0.5.0 closing:
--   1(a) Unmapped booth task item edits vs mapped-only booth metadata guard
--   1(b) Path-preservation for #portal, importedOrderNote, external URLs & teammate legacy paths
--        while strictly blocking foreign/arbitrary path injection
--   1(c) Same-owner media upload timeout/abort immediate cleanup_required recovery (PT409 preserved)
--   3(a) Set-based batch public.media_authorize_reads parity, ordering, fallback & isolation
--   4    detach_activity_map_location last_venue and last_hall guards
begin;
set local plpgsql.check_asserts = on;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function pg_temp.v050_actor(p_actor uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated', 'is_anonymous', false)::text, true);
end;
$$;

-- ============================================================================
-- 1(a) & 1(b): Unmapped task edits + image path preservation + injection blocks
-- ============================================================================
do $verify_tasks_and_images$
declare
  v_owner uuid := gen_random_uuid();
  v_teammate uuid := gen_random_uuid();
  v_day_runner uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_event uuid := gen_random_uuid();
  v_venue uuid := gen_random_uuid();
  v_hall uuid := gen_random_uuid();
  v_template uuid := gen_random_uuid();
  v_day date := date '2099-07-01';
  v_map uuid;
  v_booth1 uuid;
  v_booth2 uuid;
  v_task_unmapped uuid := gen_random_uuid();
  v_task_portal uuid := gen_random_uuid();
  v_task_imported uuid;
  v_task_foreign uuid := gen_random_uuid();
  v_customer uuid := gen_random_uuid();
  v_link uuid := gen_random_uuid();
  v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  v_file constant jsonb := '{
    "format":"stallrun.map-template.v1","name":"v050 task edit fixture",
    "numbering":{"format":"compact","numberWidth":2},
    "cells":[
      {"id":"c1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},
      {"id":"c2","prefix":"A","number":2,"split":"single","geometry":{"x":0.4,"y":0.1,"width":0.2,"height":0.2}}
    ]}';
  v_loc jsonb;
  v_row jsonb;
  v_rev text;
  v_receipt jsonb;
  v_unmapped_booth_id uuid;
  v_note_img_1 text;
  v_note_img_2 text;
  v_teammate_product_img text;
  v_teammate_note_img text;
  v_owner_new_product_img text;
  v_owner_new_note_img text;
  v_owner_new_catalog_img text;
  v_portal_product_img text;
  v_portal_catalog_img text;
  v_portal_foreign_img text;
  v_foreign_task_img text;
  v_imported_note_url constant text := 'https://example.test/imported-order-note.png';
  v_imported_catalog_url constant text := 'https://example.test/imported-catalog.png';
  v_external_product_url constant text := 'https://example.test/external-product.png';
  v_import_doc jsonb;
  v_preview jsonb;
begin
  v_loc := jsonb_build_object('venueId', v_venue, 'venueName', 'V', 'hallId', v_hall, 'hallName', 'H');

  insert into auth.users(id) values (v_owner), (v_teammate), (v_day_runner);
  insert into public.teams(id, name, created_by) values (v_team, 'v050 Closing Team', v_owner);
  insert into public.team_members(team_id, user_id, role, display_name, membership_kind) values
    (v_team, v_owner, 'owner', 'Owner', 'member'),
    (v_team, v_teammate, 'admin', 'Teammate', 'member'),
    (v_team, v_day_runner, 'member', 'Runner', 'event_guest');
  insert into public.events(id, team_id, name) values (v_event, v_team, 'v050 Closing Event');
  insert into public.venues(id, team_id, name) values (v_venue, v_team, 'V');
  insert into public.halls(id, team_id, venue_id, name) values (v_hall, v_team, v_venue, 'H');

  set local role authenticated;
  perform pg_temp.v050_actor(v_owner);
  perform public.set_event_days(v_team, v_event, array[v_day], 0);
  perform public.save_map_draft(v_team, null, v_template, 0, v_file, v_loc, null, gen_random_uuid());
  v_map := (public.apply_activity_map_for_day(v_team, v_event, v_hall, v_template, 1, 0, gen_random_uuid(), v_day)->>'published_map_id')::uuid;
  select id into strict v_booth1 from public.event_booths where event_map_id = v_map and normalized_booth_code = 'A01';
  select id into strict v_booth2 from public.event_booths where event_map_id = v_map and normalized_booth_code = 'A02';
  reset role;

  insert into private.event_day_members(team_id, event_id, user_id, day) values (v_team, v_event, v_day_runner, v_day);
  insert into private.demand_customers(id, team_id, source_system, customer_ref, display_name)
    values (v_customer, v_team, 'fixture', 'cust-1', 'Alice');
  insert into private.customer_portal_links(id, team_id, event_id, customer_id, created_by, updated_by, access_mode, token_hash, token_hint)
    values (v_link, v_team, v_event, v_customer, v_owner, v_owner, 'editable', private.customer_portal_digest(v_token), right(v_token, 4));

  -- Seed teammate-uploaded staged images + portal uploads in media_objects
  v_teammate_product_img := format('%s/%s/%s/%s/%s-%s.webp', v_team, v_event, v_booth1, v_task_unmapped, v_teammate, gen_random_uuid());
  v_teammate_note_img := format('%s/%s/%s/%s/%s-%s.webp', v_team, v_event, v_booth1, v_task_unmapped, v_teammate, gen_random_uuid());
  v_foreign_task_img := format('%s/%s/%s/%s/%s-%s.webp', v_team, v_event, v_booth2, v_task_foreign, v_owner, gen_random_uuid());
  v_portal_product_img := format('portal/%s/%s/%s/%s.webp', v_team, v_event, v_link, gen_random_uuid());
  v_portal_catalog_img := format('portal/%s/%s/%s/%s.webp', v_team, v_event, v_link, gen_random_uuid());
  v_portal_foreign_img := format('portal/%s/%s/%s/%s.webp', v_team, v_event, v_link, gen_random_uuid());

  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, team_id, event_id, mime_type, byte_size, status)
  values
    ('stallrun-demand-images', v_teammate_product_img, 's3', 'test', v_teammate_product_img, v_teammate, v_team, v_event, 'image/webp', 128, 'ready'),
    ('stallrun-demand-images', v_teammate_note_img, 's3', 'test', v_teammate_note_img, v_teammate, v_team, v_event, 'image/webp', 128, 'ready'),
    ('stallrun-demand-images', v_foreign_task_img, 's3', 'test', v_foreign_task_img, v_owner, v_team, v_event, 'image/webp', 128, 'ready'),
    ('stallrun-demand-images', v_portal_product_img, 's3', 'test', v_portal_product_img, null, v_team, v_event, 'image/webp', 128, 'ready'),
    ('stallrun-demand-images', v_portal_catalog_img, 's3', 'test', v_portal_catalog_img, null, v_team, v_event, 'image/webp', 128, 'ready'),
    ('stallrun-demand-images', v_portal_foreign_img, 's3', 'test', v_portal_foreign_img, null, v_team, v_event, 'image/webp', 128, 'ready');

  -- Teammate creates task on A01 with product image + order note image
  set local role authenticated;
  perform pg_temp.v050_actor(v_teammate);
  perform public.task_entry_add(v_team, v_event, gen_random_uuid(), jsonb_build_object(
    'boothId', v_booth1,
    'customerName', 'Alice',
    'priority', 'normal',
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', v_task_unmapped,
      'name', 'Unmapped Item',
      'referenceUnitPriceMinor', 1000,
      'maxUnitPriceMinor', null,
      'quantity', 1,
      'images', jsonb_build_array(v_teammate_product_img),
      'orderNote', jsonb_build_object('text', 'Original note', 'images', jsonb_build_array(v_teammate_note_img))
    ))
  ));

  -- Owner creates a separate foreign task on A02 with its own image
  perform pg_temp.v050_actor(v_owner);
  perform public.task_entry_add(v_team, v_event, gen_random_uuid(), jsonb_build_object(
    'boothId', v_booth2,
    'customerName', 'Bob',
    'priority', 'normal',
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', v_task_foreign,
      'name', 'Foreign Item',
      'referenceUnitPriceMinor', 500,
      'maxUnitPriceMinor', null,
      'quantity', 1,
      'images', jsonb_build_array(v_foreign_task_img)
    ))
  ));

  -- Move v_task_unmapped to an UNMAPPED booth code ('Z99') via field_task_location_command
  select task into strict v_row from public.list_demand_tasks(v_team, v_event) task where task->>'taskId' = v_task_unmapped::text;
  perform public.field_task_location_command(v_team, v_event, gen_random_uuid(), jsonb_build_object(
    'type', 'relocate',
    'boothCode', 'Z99',
    'items', jsonb_build_array(jsonb_build_object('taskId', v_task_unmapped, 'version', v_row->>'taskVersion'))
  ));
  select task into strict v_row from public.list_demand_tasks(v_team, v_event) task where task->>'taskId' = v_task_unmapped::text;
  assert (v_row->>'boothIsMapped')::boolean = false, 'Fixture task must be unmapped';
  v_unmapped_booth_id := (v_row->>'eventBoothId')::uuid;

  -- Test 1(a)-1: Booth-level metadata on an unmapped booth MUST still fail with 42501
  v_rev := public.field_snapshot(v_team, v_event)->>'revision';
  begin
    perform public.task_booth_edit(v_team, v_event, gen_random_uuid(), jsonb_build_object(
      'boothId', v_unmapped_booth_id,
      'expectedEventRevision', v_rev,
      'boothName', 'Illegal unmapped booth name'
    ));
    raise exception 'Unmapped booth accepted booth-level metadata edit';
  exception when insufficient_privilege then null;
  end;

  -- Test 1(a)-2: Item-level edit (note + noteImages preserving teammate legacy path + new owner upload)
  -- on an UNMAPPED booth MUST succeed without 42501!
  v_note_img_1 := format('%s/%s/%s/%s-%s.webp', v_team, v_event, v_task_unmapped, v_owner, gen_random_uuid());
  reset role;
  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, team_id, event_id, mime_type, byte_size, status)
    values ('stallrun-demand-images', v_note_img_1, 's3', 'test', v_note_img_1, v_owner, v_team, v_event, 'image/webp', 128, 'ready');
  set local role authenticated;
  perform pg_temp.v050_actor(v_owner);

  v_receipt := public.task_booth_edit_with_order_images(v_team, v_event, gen_random_uuid(), jsonb_build_object(
    'boothId', v_unmapped_booth_id,
    'expectedEventRevision', v_rev,
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', v_task_unmapped,
      'version', v_row->>'taskVersion',
      'note', 'Edited while unmapped',
      'noteImages', jsonb_build_array(v_teammate_note_img, v_note_img_1)
    ))
  ));
  assert v_receipt->>'revision' is not null, 'Unmapped item edit did not return a revision';
  select task into strict v_row from public.list_demand_tasks(v_team, v_event) task where task->>'taskId' = v_task_unmapped::text;
  assert v_row->>'note' = 'Edited while unmapped', 'Unmapped item note did not persist';
  assert v_row#>>'{orderNoteImages,0,path}' = v_teammate_note_img, 'Teammate legacy orderNoteImage was lost';
  assert v_row#>>'{orderNoteImages,1,path}' = v_note_img_1, 'New orderNoteImage on unmapped task was not saved';

  -- Test 1(a)-3: Relocate unmapped task back to mapped A01 AND then edit note + noteImages on mapped A01
  perform public.field_task_location_command(v_team, v_event, gen_random_uuid(), jsonb_build_object(
    'type', 'edit',
    'targetDay', v_day,
    'targetBoothId', v_booth1,
    'items', jsonb_build_array(jsonb_build_object('taskId', v_task_unmapped, 'version', v_row->>'taskVersion'))
  ));
  select task into strict v_row from public.list_demand_tasks(v_team, v_event) task where task->>'taskId' = v_task_unmapped::text;
  assert (v_row->>'boothIsMapped')::boolean = true, 'Relocated task must now be mapped';
  v_note_img_2 := format('%s/%s/%s/%s-%s.webp', v_team, v_event, v_task_unmapped, v_owner, gen_random_uuid());
  reset role;
  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, team_id, event_id, mime_type, byte_size, status)
    values ('stallrun-demand-images', v_note_img_2, 's3', 'test', v_note_img_2, v_owner, v_team, v_event, 'image/webp', 128, 'ready');
  set local role authenticated;
  perform pg_temp.v050_actor(v_owner);
  v_rev := public.field_snapshot(v_team, v_event)->>'revision';
  perform public.task_booth_edit_with_order_images(v_team, v_event, gen_random_uuid(), jsonb_build_object(
    'boothId', v_booth1,
    'expectedEventRevision', v_rev,
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', v_task_unmapped,
      'version', v_row->>'taskVersion',
      'note', 'Relocated and edited',
      'noteImages', jsonb_build_array(v_teammate_note_img, v_note_img_1, v_note_img_2)
    ))
  ));

  -- Test 1(b)-1: #portal demand image + #portal catalog image + external product URL + teammate legacy path preservation
  -- Seed a task with a #portal product image and an external URL, and a #portal catalog image on A01
  reset role;
  insert into private.customer_demands(team_id, event_id, id, event_booth_id, customer_id, priority)
    values (v_team, v_event, v_task_portal, v_booth1, v_customer, 'normal');
  insert into public.source_requests(team_id, event_id, source_system, source_type, external_request_id, payload_hash,
    requested_booth_code, item_name, quantity_requested, event_booth_id, customer_id, customer_demand_id, request_images)
    values (v_team, v_event, 'stallrun.customer-portal', 'portal', v_task_portal::text, repeat('1', 64),
      'A01', 'Portal Item', 1, v_booth1, v_customer, v_task_portal, jsonb_build_array(jsonb_build_object('url', v_external_product_url, 'alt', 'Ext')));
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id, field_product_images)
    select v_task_portal, v_team, v_event, r.id, v_booth1, jsonb_build_array(v_portal_product_img, v_external_product_url)
    from public.source_requests r where r.external_request_id = v_task_portal::text and r.event_id = v_event;
  insert into private.booth_task_notes(team_id, event_id, event_booth_id, note, image_paths, version)
    values (v_team, v_event, v_booth1, 'Portal catalog', jsonb_build_array(v_portal_catalog_img), 1)
    on conflict (team_id, event_id, event_booth_id) do update set image_paths = excluded.image_paths;

  v_owner_new_product_img := format('%s/%s/%s/%s-%s.webp', v_team, v_event, v_task_portal, v_owner, gen_random_uuid());
  v_owner_new_catalog_img := format('%s/%s/%s/note/%s-%s.webp', v_team, v_event, v_booth1, v_owner, gen_random_uuid());
  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, team_id, event_id, mime_type, byte_size, status)
  values
    ('stallrun-demand-images', v_owner_new_product_img, 's3', 'test', v_owner_new_product_img, v_owner, v_team, v_event, 'image/webp', 128, 'ready'),
    ('stallrun-demand-images', v_owner_new_catalog_img, 's3', 'test', v_owner_new_catalog_img, v_owner, v_team, v_event, 'image/webp', 128, 'ready');

  set local role authenticated;
  perform pg_temp.v050_actor(v_owner);
  select task into strict v_row from public.list_demand_tasks(v_team, v_event) task where task->>'taskId' = v_task_portal::text;
  v_rev := public.field_snapshot(v_team, v_event)->>'revision';

  -- Preserving #portal product image + external URL + #portal catalog image while appending new images MUST succeed
  perform public.task_booth_edit(v_team, v_event, gen_random_uuid(), jsonb_build_object(
    'boothId', v_booth1,
    'expectedEventRevision', v_rev,
    'catalogImages', jsonb_build_array(v_portal_catalog_img, v_owner_new_catalog_img),
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', v_task_portal,
      'version', v_row->>'taskVersion',
      'productImages', jsonb_build_array(v_portal_product_img, v_external_product_url, v_owner_new_product_img)
    ))
  ));
  select task into strict v_row from public.list_demand_tasks(v_team, v_event) task where task->>'taskId' = v_task_portal::text;
  assert jsonb_array_length(v_row->'productImages') = 3, 'Expected 3 product images after append';
  assert v_row#>>'{productImages,0,path}' = v_portal_product_img, 'Portal product image was lost';
  assert v_row#>>'{productImages,1,url}' = v_external_product_url, 'External product URL was lost';
  assert v_row#>>'{productImages,2,path}' = v_owner_new_product_img, 'Appended product image was lost';
  assert (v_row->'catalogImages') @> jsonb_build_array(jsonb_build_object('path', v_portal_catalog_img)), 'Portal catalog image was lost';
  assert (v_row->'catalogImages') @> jsonb_build_array(jsonb_build_object('path', v_owner_new_catalog_img)), 'Appended catalog image was lost';

  -- Test 1(b)-2: importedOrderNote URL preservation when appending a new order note image!
  v_import_doc := jsonb_build_object(
    'format', 'stallrun.demand-import.v2',
    'sourceSystem', 'v050-note-import',
    'currency', 'JPY',
    'customers', jsonb_build_array(jsonb_build_object('customerRef', 'imp-c', 'displayName', 'Imported Buyer')),
    'booths', jsonb_build_array(jsonb_build_object('boothRef', 'imp-b', 'day', 1, 'venueName', 'V', 'hallName', 'H', 'boothCode', 'A01',
      'boothImage', jsonb_build_array(jsonb_build_object('url', v_imported_catalog_url)))),
    'boothCustomerNotes', jsonb_build_array(jsonb_build_object('boothRef', 'imp-b', 'customerRef', 'imp-c',
      'note', 'Imported note', 'images', jsonb_build_array(jsonb_build_object('url', v_imported_note_url)))),
    'requests', jsonb_build_array(jsonb_build_object('externalRequestId', 'imp-r1', 'customerRef', 'imp-c', 'boothRef', 'imp-b',
      'itemName', 'Imported Book', 'quantityRequested', 1, 'unitLabel', '本', 'maxUnitPriceMinor', null))
  );
  v_preview := public.preview_demand_import(v_team, v_event, v_import_doc);
  assert v_preview->>'canCommit' = 'true', 'Imported fixture preview failed';
  perform public.commit_demand_import(v_team, v_event, (v_preview->>'batchId')::uuid);
  select task into strict v_row from public.list_demand_tasks(v_team, v_event) task where task->>'itemName' = 'Imported Book';
  v_task_imported := (v_row->>'taskId')::uuid;
  v_owner_new_note_img := format('%s/%s/%s/%s-%s.webp', v_team, v_event, v_task_imported, v_owner, gen_random_uuid());
  reset role;
  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, team_id, event_id, mime_type, byte_size, status)
    values ('stallrun-demand-images', v_owner_new_note_img, 's3', 'test', v_owner_new_note_img, v_owner, v_team, v_event, 'image/webp', 128, 'ready');
  set local role authenticated;
  perform pg_temp.v050_actor(v_owner);
  v_rev := public.field_snapshot(v_team, v_event)->>'revision';

  -- Retaining importedOrderNote URL alongside new uploaded note image MUST succeed!
  perform public.task_booth_edit_with_order_images(v_team, v_event, gen_random_uuid(), jsonb_build_object(
    'boothId', v_booth1,
    'expectedEventRevision', v_rev,
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', v_task_imported,
      'version', v_row->>'taskVersion',
      'noteImages', jsonb_build_array(v_imported_note_url, v_owner_new_note_img)
    ))
  ));
  select task into strict v_row from public.list_demand_tasks(v_team, v_event) task where task->>'taskId' = v_task_imported::text;
  assert v_row#>>'{orderNoteImages,0,url}' = v_imported_note_url, 'importedOrderNote URL was not preserved in orderNoteImages';
  assert v_row#>>'{orderNoteImages,1,path}' = v_owner_new_note_img, 'New orderNoteImage alongside importedOrderNote URL failed';

  -- Test 1(b)-3: Unauthorized foreign/arbitrary storage path & external URL injection MUST STILL BE BLOCKED!
  v_rev := public.field_snapshot(v_team, v_event)->>'revision';
  -- (i) Foreign task image injection into productImages
  begin
    perform public.task_booth_edit(v_team, v_event, gen_random_uuid(), jsonb_build_object(
      'boothId', v_booth1,
      'expectedEventRevision', v_rev,
      'items', jsonb_build_array(jsonb_build_object(
        'taskId', v_task_portal,
        'version', (select task->>'taskVersion' from public.list_demand_tasks(v_team, v_event) task where task->>'taskId' = v_task_portal::text),
        'productImages', jsonb_build_array(v_foreign_task_img)
      ))
    ));
    raise exception 'Foreign task image injection was accepted';
  exception when foreign_key_violation then null;
  end;
  -- (ii) Unattached portal path injection into productImages
  begin
    perform public.task_booth_edit(v_team, v_event, gen_random_uuid(), jsonb_build_object(
      'boothId', v_booth1,
      'expectedEventRevision', v_rev,
      'items', jsonb_build_array(jsonb_build_object(
        'taskId', v_task_portal,
        'version', (select task->>'taskVersion' from public.list_demand_tasks(v_team, v_event) task where task->>'taskId' = v_task_portal::text),
        'productImages', jsonb_build_array(v_portal_foreign_img)
      ))
    ));
    raise exception 'Unattached portal path injection was accepted';
  exception when foreign_key_violation then null;
  end;
  -- (iii) Arbitrary external URL injection into noteImages
  begin
    perform public.task_booth_edit_with_order_images(v_team, v_event, gen_random_uuid(), jsonb_build_object(
      'boothId', v_booth1,
      'expectedEventRevision', v_rev,
      'items', jsonb_build_array(jsonb_build_object(
        'taskId', v_task_imported,
        'version', v_row->>'taskVersion',
        'noteImages', jsonb_build_array('https://evil.example.test/injected.png')
      ))
    ));
    raise exception 'Arbitrary external URL injection into noteImages was accepted';
  exception when foreign_key_violation then null;
  end;
  -- (iv) Foreign task image injection into noteImages
  begin
    perform public.task_booth_edit_with_order_images(v_team, v_event, gen_random_uuid(), jsonb_build_object(
      'boothId', v_booth1,
      'expectedEventRevision', v_rev,
      'items', jsonb_build_array(jsonb_build_object(
        'taskId', v_task_imported,
        'version', v_row->>'taskVersion',
        'noteImages', jsonb_build_array(v_foreign_task_img)
      ))
    ));
    raise exception 'Foreign task image injection into noteImages was accepted';
  exception when foreign_key_violation then null;
  end;
  -- (v) Unattached portal path injection into catalogImages
  begin
    perform public.task_booth_edit(v_team, v_event, gen_random_uuid(), jsonb_build_object(
      'boothId', v_booth1,
      'expectedEventRevision', v_rev,
      'catalogImages', jsonb_build_array(v_portal_foreign_img)
    ));
    raise exception 'Unattached portal path injection into catalogImages was accepted';
  exception when foreign_key_violation then null;
  end;

  -- Test 3(a): Set-based public.media_authorize_reads parity, order, fallback & isolation
  declare
    v_avatar_s3 text := v_owner::text || '/' || gen_random_uuid()::text || '.webp';
    v_avatar_legacy text := v_owner::text || '/' || gen_random_uuid()::text || '.png';
    v_avatar_archived text := v_owner::text || '/' || gen_random_uuid()::text || '.png';
    v_marked text := v_owner::text || '/' || gen_random_uuid()::text || '.png';
    v_avatar_stranger text := v_teammate::text || '/' || gen_random_uuid()::text || '.png';
    v_read_result jsonb;
    v_bucket text;
    v_paths text[];
    v_expected jsonb;
    v_path text;
    v_one jsonb;
  begin
    reset role;
    insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, mime_type, byte_size, status)
    values
      ('stallrun-account-avatars', v_avatar_s3, 's3', 'test', 'k/' || v_avatar_s3, v_owner, 'image/webp', 64, 'ready'),
      ('stallrun-account-avatars', v_avatar_archived, 'supabase', 'stallrun-account-avatars', v_avatar_archived, v_owner, 'image/png', 64, 'ready'),
      ('stallrun-account-avatars', v_avatar_stranger, 's3', 'test', 'k/' || v_avatar_stranger, v_teammate, 'image/png', 64, 'ready');
    insert into storage.objects(bucket_id, name, owner_id, archived_at)
    values
      ('stallrun-account-avatars', v_avatar_legacy, v_owner::text, null),
      ('stallrun-account-avatars', v_avatar_archived, v_owner::text, now());
    insert into storage.objects(bucket_id, name, owner_id, is_delete_marker)
      values ('stallrun-account-avatars', v_marked, v_owner::text, true),
             ('stallrun-account-avatars', v_avatar_s3, v_teammate::text, true);

    set local role authenticated;
    perform pg_temp.v050_actor(v_owner);
    -- Empty array returns empty result
    assert public.media_authorize_reads('stallrun-demand-images', array[]::text[]) = '{"objects":[],"fallbackPaths":[]}'::jsonb;
    -- Mixed S3 + legacy fallback + archived legacy (must be denied!) + duplicate path + stranger (must be denied!)
    v_read_result := public.media_authorize_reads('stallrun-account-avatars',
      array[v_avatar_legacy, v_avatar_s3, v_avatar_archived, v_avatar_stranger, v_avatar_s3]);
    assert jsonb_array_length(v_read_result->'objects') = 1
      and v_read_result#>>'{objects,0,logical_path}' = v_avatar_s3
      and v_read_result#>>'{objects,0,object_key}' = 'k/' || v_avatar_s3,
      'Set-based media_authorize_reads S3 avatar mismatch: ' || v_read_result::text;
    assert v_read_result->'fallbackPaths' = jsonb_build_array(v_avatar_legacy),
      'Set-based media_authorize_reads must exclude archived legacy & stranger avatars: ' || v_read_result::text;

    -- Batch demand images preserving input order (portal product + portal catalog + order note + product) while filtering unattached portal path
    v_read_result := public.media_authorize_reads('stallrun-demand-images',
      array[v_owner_new_note_img, v_portal_product_img, v_portal_foreign_img, v_portal_catalog_img, v_owner_new_product_img, v_portal_product_img]);
    assert (select array_agg(elem->>'logical_path' order by pos) from jsonb_array_elements(v_read_result->'objects') with ordinality e(elem, pos))
      = array[v_owner_new_note_img, v_portal_product_img, v_portal_catalog_img, v_owner_new_product_img],
      'Batch demand image authorization order or filtering mismatch: ' || v_read_result::text;
    assert v_read_result->'fallbackPaths' = '[]'::jsonb;

    -- Compare the ordered batch with the pre-#98 per-path ownership predicate
    -- and storage selection, in the presence of ready S3, legacy and missing rows.
    reset role;
    v_paths := array[v_avatar_legacy, v_avatar_s3, v_marked, v_avatar_archived, v_avatar_stranger,
      v_owner_new_note_img, v_portal_catalog_img, v_owner_new_product_img,
      format('%s/%s/%s', v_team, v_event, gen_random_uuid()),
      format('%s/%s/%s.png', v_team, v_event, gen_random_uuid()),
      format('%s/%s/template/%s', v_team, v_team, repeat('a', 64))];
    foreach v_bucket in array array['stallrun-account-avatars', 'stallrun-booth-notes', 'stallrun-demand-images',
      'stallrun-event-banners', 'stallrun-event-maps', 'stallrun-field-chat', 'stallrun-field-photos',
      'stallrun-field-task-comments', 'stallrun-map-drafts', 'stallrun-portal-notice-images'] loop
      v_expected := '{"objects":[],"fallbackPaths":[]}';
      foreach v_path in array v_paths loop
        if private.media_allowed(v_bucket, v_path, false,
            (select owner_id from private.media_storage_objects where bucket_id = v_bucket and name = v_path
             and archived_at is null and not coalesce(is_delete_marker, false) limit 1)) then
          v_one := private.media_read_result(v_bucket, array[v_path]);
          v_expected := jsonb_build_object('objects', (v_expected->'objects') || (v_one->'objects'),
            'fallbackPaths', (v_expected->'fallbackPaths') || (v_one->'fallbackPaths'));
        end if;
      end loop;
      assert public.media_authorize_reads(v_bucket, v_paths || v_paths) = v_expected,
        'Batch routing, deduplication or permission differs for ' || v_bucket;
    end loop;
  end;

  reset role;
end;
$verify_tasks_and_images$;

-- ============================================================================
-- 1(c): Same-owner aborted/timeout upload immediate cleanup_required recovery
-- ============================================================================
do $verify_media_retry$
declare
  v_owner uuid := gen_random_uuid();
  v_other uuid := gen_random_uuid();
  v_bucket text := 'stallrun-demand-images';
  v_path text := v_owner::text || '/' || gen_random_uuid()::text || '.webp';
  v_path_other text := v_owner::text || '/' || gen_random_uuid()::text || '.webp';
  v_path_discard text := v_owner::text || '/' || gen_random_uuid()::text || '.webp';
  v_id uuid;
  v_res jsonb;
begin
  -- 1. Same owner aborts upload without S3 delete completing (storage_deleted_at IS NULL, discarded_at within 10m)
  v_id := (public.media_register_pending_upload(v_bucket, v_path, 'bkt', 'k1', 'auto', v_owner, null, null, 'image/webp', 100)->>'id')::uuid;
  perform public.media_abort_pending_upload(v_id, v_owner, false);

  -- Immediate same-owner retry MUST return cleanup_required (NOT PT409 lockout for 10 minutes!)
  v_res := public.media_register_pending_upload(v_bucket, v_path, 'bkt', 'k1', 'auto', v_owner, null, null, 'image/webp', 100);
  assert v_res->>'status' = 'cleanup_required' and (v_res->>'id')::uuid = v_id and (v_res->>'owner_id')::uuid = v_owner,
    'Same-owner immediate retry after unfinished abort must return cleanup_required, got: ' || v_res::text;

  -- Cross-owner immediate retry on freshly aborted upload MUST still be blocked with PT409
  begin
    perform public.media_register_pending_upload(v_bucket, v_path, 'bkt', 'k1', 'auto', v_other, null, null, 'image/webp', 100);
    raise exception 'Cross-owner immediate takeover of aborted upload was accepted';
  exception when sqlstate 'PT409' then null;
  end;

  -- Once gateway finishes S3 delete and marks storage_deleted=true, same-owner re-registration immediately succeeds!
  perform public.media_abort_pending_upload(v_id, v_owner, true);
  v_res := public.media_register_pending_upload(v_bucket, v_path, 'bkt', 'k1', 'auto', v_owner, null, null, 'image/webp', 100);
  assert v_res->>'status' = 'pending' and (v_res->>'id')::uuid <> v_id,
    'Re-registration after cleanup must create a fresh pending reservation';

  -- 2. A changed size cannot displace a live PUT, but is recoverable after reservation expiry.
  v_id := (public.media_register_pending_upload(v_bucket, v_path_other, 'bkt', 'k2', 'auto', v_owner, null, null, 'image/webp', 100)->>'id')::uuid;
  begin
    perform public.media_register_pending_upload(v_bucket, v_path_other, 'bkt', 'k2', 'auto', v_owner, null, null, 'image/webp', 250);
    raise exception 'A live PUT reservation was displaced';
  exception when sqlstate 'PT409' then null;
  end;
  assert exists(select from private.media_objects where id = v_id and status = 'pending' and byte_size = 100);
  update private.media_objects set created_at = clock_timestamp() - interval '10 minutes' where id = v_id;
  v_res := public.media_register_pending_upload(v_bucket, v_path_other, 'bkt', 'k2', 'auto', v_owner, null, null, 'image/webp', 250);
  assert v_res->>'status' = 'cleanup_required' and (v_res->>'id')::uuid = v_id,
    'Same-owner metadata-changed retry must request cleanup_required, got: ' || v_res::text;

  -- 3. Discarded row within 10m grace period MUST still raise PT409
  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, mime_type, byte_size, status, discarded_at)
    values (v_bucket, v_path_discard, 's3', 'bkt', 'k3', v_owner, 'image/webp', 100, 'discarded', clock_timestamp());
  begin
    perform public.media_register_pending_upload(v_bucket, v_path_discard, 'bkt', 'k3', 'auto', v_owner, null, null, 'image/webp', 100);
    raise exception 'Freshly discarded path accepted immediate reuse';
  exception when sqlstate 'PT409' then null;
  end;
end;
$verify_media_retry$;

-- ============================================================================
-- 4: detach_activity_map_location last_venue and last_hall guards
-- ============================================================================
do $verify_last_location_guard$
declare
  v_owner uuid := gen_random_uuid();
  v_team uuid := gen_random_uuid();
  v_event_single uuid := gen_random_uuid();
  v_event_multi uuid := gen_random_uuid();
  v_venue1 uuid := gen_random_uuid();
  v_venue2 uuid := gen_random_uuid();
  v_hall1a uuid := gen_random_uuid();
  v_hall1b uuid := gen_random_uuid();
  v_hall2a uuid := gen_random_uuid();
  v_template1 uuid := gen_random_uuid();
  v_day date := date '2099-08-01';
  v_file constant jsonb := '{
    "format":"stallrun.map-template.v1","name":"Guard fixture",
    "numbering":{"format":"compact","numberWidth":2},
    "cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
  v_map uuid;
  v_booth uuid;
  v_req uuid;
  v_res jsonb;
begin
  insert into auth.users(id) values (v_owner);
  insert into public.teams(id, name, created_by) values (v_team, 'Guard team', v_owner);
  insert into public.team_members(team_id, user_id, role, display_name) values (v_team, v_owner, 'owner', 'Owner');
  insert into public.events(id, team_id, name) values (v_event_single, v_team, 'Single'), (v_event_multi, v_team, 'Multi');
  insert into public.venues(id, team_id, name) values (v_venue1, v_team, 'Venue 1'), (v_venue2, v_team, 'Venue 2');
  insert into public.halls(id, team_id, venue_id, name) values
    (v_hall1a, v_team, v_venue1, 'Hall 1A'),
    (v_hall1b, v_team, v_venue1, 'Hall 1B'),
    (v_hall2a, v_team, v_venue2, 'Hall 2A');

  set local role authenticated;
  perform pg_temp.v050_actor(v_owner);
  perform public.set_event_days(v_team, v_event_single, array[v_day], 0);
  perform public.set_event_days(v_team, v_event_multi, array[v_day, v_day+1], 0);
  perform public.save_map_draft(v_team, null, v_template1, 0, v_file,
    jsonb_build_object('venueId', v_venue1, 'venueName', 'Venue 1', 'hallId', v_hall1a, 'hallName', 'Hall 1A'), null, gen_random_uuid());

  -- (a) Activity with 1 standalone venue and 0 halls -> detaching that venue returns last_venue
  perform public.attach_activity_map_venue(v_team, v_event_single, v_venue1, gen_random_uuid());
  v_res := public.detach_activity_map_location(v_team, v_event_single, 'venue', v_venue1, gen_random_uuid());
  assert v_res @> '{"removed":false,"reason":"last_venue"}'::jsonb,
    'Expected last_venue for sole standalone venue, got: ' || v_res::text;

  -- (b) Apply map for Hall 1A + seed an active task on Hall 1A:
  --     BOTH venue and hall detach must return last_venue / last_hall (even with active tasks or confirm_cascade=true)!
  v_map := (public.apply_activity_map_copy_for_day(v_team, v_event_single, v_hall1a, v_template1, 1, 0, gen_random_uuid(), v_day)->>'published_map_id')::uuid;
  reset role;
  select id into strict v_booth from public.event_booths where event_map_id = v_map;
  insert into public.source_requests(team_id, event_id, event_booth_id, payload_hash, requested_booth_code, item_name, quantity_requested)
    values (v_team, v_event_single, v_booth, repeat('2', 64), 'A01', 'Task 1', 1) returning id into v_req;
  insert into public.booth_tasks(team_id, event_id, event_booth_id, source_request_id)
    values (v_team, v_event_single, v_booth, v_req);
  set local role authenticated;
  perform pg_temp.v050_actor(v_owner);

  v_res := public.detach_activity_map_location(v_team, v_event_single, 'hall', v_hall1a, gen_random_uuid(), false);
  assert v_res @> '{"removed":false,"reason":"last_hall","activeTaskCount":1}'::jsonb,
    'Expected last_hall before active_tasks prompt, got: ' || v_res::text;
  v_res := public.detach_activity_map_location(v_team, v_event_single, 'hall', v_hall1a, gen_random_uuid(), true, 1);
  assert v_res @> '{"removed":false,"reason":"last_hall","activeTaskCount":1}'::jsonb,
    'Expected last_hall even with confirm_cascade=true, got: ' || v_res::text;
  v_res := public.detach_activity_map_location(v_team, v_event_single, 'venue', v_venue1, gen_random_uuid(), true, 1);
  assert v_res @> '{"removed":false,"reason":"last_venue","activeTaskCount":1}'::jsonb,
    'Expected last_venue even with confirm_cascade=true, got: ' || v_res::text;

  -- A retained historical attachment under an archived catalogue entry is
  -- not a second usable location when the activity is managed again.
  perform public.attach_event_map_hall_for_day(v_team, v_event_single, v_hall2a, gen_random_uuid(), v_day);
  reset role;
  update public.halls set archived_at = now() where id = v_hall2a;
  set local role authenticated;
  v_res := public.detach_activity_map_location(v_team, v_event_single, 'hall', v_hall1a, gen_random_uuid());
  assert v_res @> '{"removed":false,"reason":"last_hall"}',
    'Archived hall must not count as a surviving hall: ' || v_res::text;
  v_res := public.detach_activity_map_location(v_team, v_event_single, 'venue', v_venue1, gen_random_uuid());
  assert v_res @> '{"removed":false,"reason":"last_venue"}',
    'Archived hall must not imply a surviving venue: ' || v_res::text;
  reset role;
  update public.halls set archived_at = null where id = v_hall2a;
  update public.venues set archived_at = now() where id = v_venue2;
  set local role authenticated;
  v_res := public.detach_activity_map_location(v_team, v_event_single, 'hall', v_hall1a, gen_random_uuid(), true, 1);
  assert v_res @> '{"removed":false,"reason":"last_hall"}',
    'A hall in an archived venue must not enable a confirmed cascade: ' || v_res::text;
  reset role;
  delete from private.event_map_halls where event_id = v_event_single and hall_id = v_hall2a;
  update public.venues set archived_at = null where id = v_venue2;
  set local role authenticated;

  perform public.attach_activity_map_venue(v_team, v_event_single, v_venue2, gen_random_uuid());
  v_res := public.detach_activity_map_location(v_team, v_event_single, 'venue', v_venue1, gen_random_uuid(), true, 1);
  assert v_res @> '{"removed":false,"reason":"last_hall"}'::jsonb,
    'An empty second venue cannot protect the only published hall: ' || v_res::text;
  assert exists(select from public.event_maps where id = v_map);

  -- (c) Multi-venue / multi-hall activity: removing non-last succeeds, then removing the final one is blocked!
  perform public.attach_activity_map_venue(v_team, v_event_multi, v_venue1, gen_random_uuid());
  perform public.attach_activity_map_venue(v_team, v_event_multi, v_venue2, gen_random_uuid());
  perform public.attach_event_map_hall_for_day(v_team, v_event_multi, v_hall1a, gen_random_uuid(), v_day);
  perform public.attach_event_map_hall_for_day(v_team, v_event_multi, v_hall1b, gen_random_uuid(), v_day);
  perform public.attach_event_map_hall_for_day(v_team, v_event_multi, v_hall2a, gen_random_uuid(), v_day+1);
  perform public.attach_event_map_hall_for_day(v_team, v_event_multi, v_hall2a, gen_random_uuid(), v_day);

  -- Detach Hall 1B (2 halls left: 1A, 2A) -> succeeds
  v_res := public.detach_activity_map_location(v_team, v_event_multi, 'hall', v_hall1b, gen_random_uuid());
  assert v_res->'removed' = 'true'::jsonb, 'Removing non-last hall should succeed';
  -- Detach Venue 1 (removes Hall 1A; Venue 2 + Hall 2A remain) -> succeeds
  v_res := public.detach_activity_map_location(v_team, v_event_multi, 'venue', v_venue1, gen_random_uuid());
  assert v_res->'removed' = 'true'::jsonb, 'Removing non-last venue should succeed';
  -- Now only Venue 2 and Hall 2A remain -> BOTH are blocked!
  v_res := public.detach_activity_map_location(v_team, v_event_multi, 'hall', v_hall2a, gen_random_uuid());
  assert v_res @> '{"removed":false,"reason":"last_hall"}'::jsonb,
    'Expected last_hall for final remaining hall, got: ' || v_res::text;
  v_res := public.detach_activity_map_location(v_team, v_event_multi, 'venue', v_venue2, gen_random_uuid());
  assert v_res @> '{"removed":false,"reason":"last_venue"}'::jsonb,
    'Expected last_venue for final remaining venue, got: ' || v_res::text;

  reset role;
end;
$verify_last_location_guard$;

do $acl$
declare schema_name text; f regprocedure;
begin
  foreach schema_name in array array['public', 'private'] loop
    assert to_regprocedure(schema_name || '.detach_activity_map_location(uuid,uuid,text,uuid,uuid)') is null,
      'Obsolete detach overload still exists';
    f := (schema_name || '.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer)')::regprocedure;
    assert (select pronargdefaults = 2 and prosecdef = (schema_name = 'private') and proconfig = array['search_path=""']
      from pg_proc where oid = f);
    assert has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute')
      and not has_function_privilege('service_role', f, 'execute');
  end loop;
end $acl$;

select 'v0.5.0 closing DB verification (unmapped task edit, image preservation, media retry, batch reads, last venue/hall guard) passed.' as verification;
rollback;
