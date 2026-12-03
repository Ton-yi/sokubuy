-- Rollback verification for v0.5.0 Item 3:
-- 1. Standalone team creation (idempotent, permission/validation checks)
-- 2. Non-admin denial on management, batch archive, batch delete, and single delete
-- 3. Batch delete strictly blocks events with tasks, purchase receipts, or settlement records
-- 4. Single force delete requires exact activity name confirmation and purges all child rows
-- 5. Schedule-based automatic status transitions (draft/prepared -> active -> closed)
--    with manual settling/archived protection
-- 6. Closed status allows managers to continue recording/reconciling/settling while blocking archived
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create function pg_temp.lifecycle_actor(p_actor uuid) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_actor::text, ''), true);
  perform set_config(
    'request.jwt.claims',
    case when p_actor is null then '{"role":"anon"}'::text
      else jsonb_build_object('sub', p_actor, 'role', 'authenticated', 'is_anonymous', false)::text
    end,
    true
  );
end;
$$;

create function pg_temp.expect_err(p_sql text, p_code text, p_label text) returns void
language plpgsql as $$
declare
  v_sqlstate text;
  v_msg text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_sqlstate = returned_sqlstate, v_msg = message_text;
    if v_sqlstate = p_code then
      return;
    end if;
    raise exception '[%] Expected SQLSTATE %, got % (%)', p_label, p_code, v_sqlstate, v_msg;
  end;
  raise exception '[%] Expected SQLSTATE %, but statement succeeded', p_label, p_code;
end;
$$;

do $$
declare
  v_owner uuid := gen_random_uuid();
  v_admin uuid := gen_random_uuid();
  v_member uuid := gen_random_uuid();
  v_outsider uuid := gen_random_uuid();
  v_team_op uuid := gen_random_uuid();
  v_team uuid;
  v_team_res jsonb;
  v_venue uuid := gen_random_uuid();
  v_hall uuid := gen_random_uuid();
  v_tpl uuid := gen_random_uuid();
  v_tpl_ver uuid := gen_random_uuid();
  v_ev_empty1 uuid;
  v_ev_empty2 uuid;
  v_ev_empty1_op uuid := gen_random_uuid();
  v_ev_task uuid;
  v_ev_archived_task uuid;
  v_ev_receipt uuid;
  v_ev_settlement uuid;
  v_ev_lifecycle uuid;
  v_ev_settling uuid;
  v_ev_archived uuid;
  v_ev_closed_ledger uuid;
  v_ev_late_today uuid;
  v_ev_init_status uuid;
  v_init_status_op uuid := gen_random_uuid();
  v_tpl_draft_id uuid := gen_random_uuid();
  v_linked_draft_id uuid := gen_random_uuid();
  v_media_id uuid := gen_random_uuid();
  v_map_id uuid := gen_random_uuid();
  v_booth_id uuid := gen_random_uuid();
  v_req_id uuid := gen_random_uuid();
  v_task_id uuid := gen_random_uuid();
  v_arch_map_id uuid := gen_random_uuid();
  v_arch_booth_id uuid := gen_random_uuid();
  v_arch_req_id uuid := gen_random_uuid();
  v_arch_task_id uuid := gen_random_uuid();
  v_closed_map_id uuid := gen_random_uuid();
  v_closed_booth_id uuid := gen_random_uuid();
  v_closed_req_id uuid := gen_random_uuid();
  v_closed_task_id uuid := gen_random_uuid();
  v_closed_purchase_id uuid;
  v_receipt_id uuid := gen_random_uuid();
  v_res jsonb;
  v_dir jsonb;
  v_entry jsonb;
  v_day date := date '2026-12-20';
  v_today_jst date := (clock_timestamp() at time zone 'Asia/Tokyo')::date;
  v_geometry jsonb := '{"x":0.1,"y":0.1,"width":0.1,"height":0.1}'::jsonb;
  v_before_start timestamptz := (date '2026-12-20' + time '09:59:59') at time zone 'Asia/Tokyo';
  v_at_start timestamptz := (date '2026-12-20' + time '10:00:00') at time zone 'Asia/Tokyo';
  v_at_end timestamptz := (date '2026-12-20' + time '16:00:00') at time zone 'Asia/Tokyo';
  v_rev_before bigint;
begin
  -- 1. Least-privilege grants check
  if has_function_privilege('anon', 'public.create_team(uuid,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.initialize_event_status(uuid,uuid,uuid,text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.update_event_management(uuid,uuid,text,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'public.batch_archive_team_events(uuid,uuid[])', 'EXECUTE')
    or has_function_privilege('anon', 'public.batch_delete_team_events(uuid,uuid[])', 'EXECUTE')
    or has_function_privilege('anon', 'public.delete_team_event(uuid,uuid,text)', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.create_team(uuid,text,text)', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.initialize_event_status(uuid,uuid,uuid,text)', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.batch_archive_team_events(uuid,uuid[])', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.batch_delete_team_events(uuid,uuid[])', 'EXECUTE')
    or not has_function_privilege('authenticated', 'public.delete_team_event(uuid,uuid,text)', 'EXECUTE') then
    raise exception 'Activity lifecycle RPC privileges are incorrect.';
  end if;

  insert into auth.users(id, is_anonymous) values
    (v_owner, false), (v_admin, false), (v_member, false), (v_outsider, false);

  -- 2. Standalone create_team (idempotent replay & conflict guard)
  perform pg_temp.lifecycle_actor(v_owner);
  set local role authenticated;
  v_team_res := public.create_team(v_team_op, 'Lifecycle Verify Team', 'Owner Display');
  v_team := (v_team_res->>'teamId')::uuid;
  if v_team is null or v_team_res->>'duplicate' is distinct from 'false' then
    raise exception 'create_team did not return expected result: %', v_team_res;
  end if;
  v_team_res := public.create_team(v_team_op, 'Lifecycle Verify Team', 'Owner Display');
  if (v_team_res->>'teamId')::uuid <> v_team or v_team_res->>'duplicate' is distinct from 'true' then
    raise exception 'create_team replay was not idempotent: %', v_team_res;
  end if;
  perform pg_temp.expect_err(
    format('select public.create_team(%L, ''Different Name'', ''Owner Display'')', v_team_op),
    '22023', 'create_team payload conflict'
  );

  reset role;
  insert into public.team_members(team_id, user_id, role, status, display_name, membership_kind) values
    (v_team, v_admin, 'admin', 'active', 'Admin User', 'member'),
    (v_team, v_member, 'member', 'active', 'Ordinary Member', 'member');

  insert into public.venues(id, team_id, name) values (v_venue, v_team, 'Verify Venue');
  insert into public.halls(id, team_id, venue_id, name) values (v_hall, v_team, v_venue, 'Hall A');
  insert into public.map_templates(id, team_id, hall_id, name) values (v_tpl, v_team, v_hall, 'Shared Template');
  insert into public.template_versions(id, team_id, template_id, version, status, cells, units, rules, content_hash, published_at)
    values (
      v_tpl_ver, v_team, v_tpl, 1, 'published',
      jsonb_build_array(jsonb_build_object('id', 'one', 'prefix', 'A', 'number', 1, 'split', 'single', 'geometry', v_geometry)),
      jsonb_build_array(jsonb_build_object('id', 'one:single', 'cellId', 'one', 'prefix', 'A', 'number', 1, 'suffix', '', 'code', 'A-01', 'hitArea', v_geometry)),
      '{"format":"hyphenated","numberWidth":2}'::jsonb,
      repeat('a', 64), now()
    );

  -- Create test activities under the team
  perform pg_temp.lifecycle_actor(v_owner);
  set local role authenticated;
  v_ev_empty1 := (public.create_team_event_with_members(v_ev_empty1_op, v_team, 'Empty Event 1', array[date '2099-05-01'], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin, v_member])->>'eventId')::uuid;
  v_ev_empty2 := (public.create_team_event_with_members(gen_random_uuid(), v_team, 'Empty Event 2', array[date '2099-05-02'], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin, v_member])->>'eventId')::uuid;
  v_ev_task := (public.create_team_event_with_members(gen_random_uuid(), v_team, 'Task Protected Event', array[date '2099-05-03'], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin, v_member])->>'eventId')::uuid;
  v_ev_archived_task := (public.create_team_event_with_members(gen_random_uuid(), v_team, 'Archived Task Event', array[date '2099-05-06'], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin])->>'eventId')::uuid;
  v_ev_receipt := (public.create_team_event_with_members(gen_random_uuid(), v_team, 'Receipt Protected Event', array[date '2099-05-04'], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin])->>'eventId')::uuid;
  v_ev_settlement := (public.create_team_event_with_members(gen_random_uuid(), v_team, 'Settlement Protected Event', array[date '2099-05-05'], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin])->>'eventId')::uuid;
  v_ev_lifecycle := (public.create_team_event_with_members(gen_random_uuid(), v_team, 'Auto Lifecycle Event', array[v_day], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin, v_member])->>'eventId')::uuid;
  v_ev_settling := (public.create_team_event_with_members(gen_random_uuid(), v_team, 'Manual Settling Event', array[v_day], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin])->>'eventId')::uuid;
  v_ev_archived := (public.create_team_event_with_members(gen_random_uuid(), v_team, 'Manual Archived Event', array[v_day], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin])->>'eventId')::uuid;
  v_ev_closed_ledger := (public.create_team_event_with_members(gen_random_uuid(), v_team, 'Closed Ledger Event', array[date '2026-01-10'], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_member])->>'eventId')::uuid;
  v_ev_init_status := (public.create_team_event_with_members(v_init_status_op, v_team, 'Init Status Event', array[date '2099-05-07'], '[{"openTime":"10:00","closeTime":"16:00"}]'::jsonb, array[v_admin])->>'eventId')::uuid;

  -- Creating a draft scheduled later today (23:58-23:59 JST) must NOT prematurely activate during creation
  if (clock_timestamp() at time zone 'Asia/Tokyo')::time < time '23:57:00' then
    v_ev_late_today := (public.create_team_event_with_members(
      gen_random_uuid(), v_team, 'Late Today Event', array[v_today_jst], '[{"openTime":"23:58","closeTime":"23:59"}]'::jsonb, array[v_admin]
    )->>'eventId')::uuid;
    reset role;
    if (select status from public.events where id = v_ev_late_today) <> 'draft' then
      raise exception 'Creating an event opening later today prematurely transitioned stored status away from draft.';
    end if;
    set local role authenticated;
  end if;

  -- Idempotent initial status initialization must not reopen an archived event on replay
  v_res := public.initialize_event_status(v_team, v_ev_init_status, v_init_status_op, 'prepared');
  if v_res->>'status' <> 'prepared' or v_res->>'applied' <> 'true' then
    raise exception 'initialize_event_status did not set prepared: %', v_res;
  end if;
  perform public.batch_archive_team_events(v_team, array[v_ev_init_status]);
  v_res := public.initialize_event_status(v_team, v_ev_init_status, v_init_status_op, 'prepared');
  if v_res->>'status' <> 'archived' or v_res->>'applied' <> 'false' then
    raise exception 'initialize_event_status replay overwrote archived status: %', v_res;
  end if;

  -- Seed protected records on v_ev_task, v_ev_archived_task, v_ev_receipt, v_ev_settlement, and v_ev_closed_ledger
  reset role;
  -- Task + map + booth + linked legacy map draft + media_object on v_ev_task
  insert into public.event_maps(id, team_id, event_id, hall_id, template_version_id, name, event_day)
    values (v_map_id, v_team, v_ev_task, v_hall, v_tpl_ver, 'Hall A Map', date '2099-05-03');
  insert into public.event_booths(id, team_id, event_id, event_map_id, cell_key, normalized_booth_code, geometry)
    values (v_booth_id, v_team, v_ev_task, v_map_id, 'one', 'A-01', v_geometry);
  insert into public.source_requests(id, team_id, event_id, payload_hash, requested_booth_code, item_name, quantity_requested, event_booth_id)
    values (v_req_id, v_team, v_ev_task, repeat('b', 64), 'A-01', 'Artbook', 1, v_booth_id);
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id)
    values (v_task_id, v_team, v_ev_task, v_req_id, v_booth_id);

  -- Linked legacy map_draft referencing a team map_draft_version (verifies full origin tuple clearing)
  insert into private.map_drafts(owner_id, team_id, id, event_id, revision, hall_id)
    values (v_owner, v_team, v_tpl_draft_id, null, 1, v_hall);
  insert into private.map_draft_versions(owner_id, team_id, draft_id, revision, operation_id, file, location, saved_by, hall_id)
    values (v_owner, v_team, v_tpl_draft_id, 1, gen_random_uuid(), '{"format":"stallrun.map-template.v1","cells":[]}'::jsonb, '{}'::jsonb, v_owner, v_hall);
  insert into private.map_drafts(owner_id, team_id, id, event_id, event_day, revision, hall_id, source_template_id, source_template_revision, source_applied_at)
    values (v_owner, v_team, v_linked_draft_id, v_ev_task, date '2099-05-03', 1, v_hall, v_tpl_draft_id, 1, now());
  insert into private.map_draft_versions(owner_id, team_id, draft_id, revision, operation_id, file, location, saved_by, hall_id)
    values (v_owner, v_team, v_linked_draft_id, 1, gen_random_uuid(), '{"format":"stallrun.map-template.v1","cells":[]}'::jsonb, '{}'::jsonb, v_owner, v_hall);

  -- Media object on v_ev_task (must be marked discarded, not hard-deleted, so S3/Storage keys survive for async cleanup)
  insert into private.media_objects(id, logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, team_id, event_id, mime_type, byte_size, status)
    values (v_media_id, 'stallrun-field-photos', v_team::text || '/' || v_ev_task::text || '/photo.webp', 's3', 'test-bucket', 's3-key-photo.webp', v_owner, v_team, v_ev_task, 'image/webp', 1024, 'ready');

  -- Soft-deleted task history on v_ev_archived_task must still block batch deletion
  insert into public.event_maps(id, team_id, event_id, hall_id, template_version_id, name, event_day)
    values (v_arch_map_id, v_team, v_ev_archived_task, v_hall, v_tpl_ver, 'Archived Task Map', date '2099-05-06');
  insert into public.event_booths(id, team_id, event_id, event_map_id, cell_key, normalized_booth_code, geometry)
    values (v_arch_booth_id, v_team, v_ev_archived_task, v_arch_map_id, 'one', 'A-01', v_geometry);
  insert into public.source_requests(id, team_id, event_id, payload_hash, requested_booth_code, item_name, quantity_requested, event_booth_id)
    values (v_arch_req_id, v_team, v_ev_archived_task, repeat('d', 64), 'A-01', 'Archived Book', 1, v_arch_booth_id);
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id, archived_at)
    values (v_arch_task_id, v_team, v_ev_archived_task, v_arch_req_id, v_arch_booth_id, now());

  -- Purchase receipt only on v_ev_receipt
  insert into private.field_booth_purchase_receipts(
    id, team_id, event_id, event_day, booth_group_id, hall_id, booth_code, actor_id, outcome, amount_minor, note, products, image_paths
  ) values (
    v_receipt_id, v_team, v_ev_receipt, date '2099-05-04', gen_random_uuid(), v_hall, 'B01', v_owner, 'purchased', 1500, 'receipt', '[]'::jsonb, '{}'::text[]
  );

  -- Settlement version only on v_ev_settlement
  insert into private.field_settlement_versions(
    team_id, event_id, day, version, kind, created_by, created_by_name, event_name, lines, adjustments, actual_minor
  ) values (
    v_team, v_ev_settlement, date '2099-05-05', 1, 'freeze', v_owner, 'Owner Display', 'Settlement Protected Event', '[]'::jsonb, '[]'::jsonb, 0
  );

  -- Closed ledger fixture with map, booth, request, task
  insert into public.event_maps(id, team_id, event_id, hall_id, template_version_id, name, event_day)
    values (v_closed_map_id, v_team, v_ev_closed_ledger, v_hall, v_tpl_ver, 'Closed Hall Map', date '2026-01-10');
  insert into public.event_booths(id, team_id, event_id, event_map_id, cell_key, normalized_booth_code, geometry)
    values (v_closed_booth_id, v_team, v_ev_closed_ledger, v_closed_map_id, 'one', 'A-01', v_geometry);
  insert into public.source_requests(id, team_id, event_id, payload_hash, requested_booth_code, item_name, quantity_requested, event_booth_id)
    values (v_closed_req_id, v_team, v_ev_closed_ledger, repeat('c', 64), 'A-01', 'Closed Book', 1, v_closed_booth_id);
  insert into public.booth_tasks(id, team_id, event_id, source_request_id, event_booth_id)
    values (v_closed_task_id, v_team, v_ev_closed_ledger, v_closed_req_id, v_closed_booth_id);
  update public.events set status = 'closed' where id = v_ev_closed_ledger;

  -- 3. Non-admin & outsider denial checks
  set local role authenticated;
  perform pg_temp.lifecycle_actor(v_member);
  perform pg_temp.expect_err(
    format('select public.delete_team_event(%L, %L, null)', v_team, v_ev_empty1),
    '42501', 'ordinary member single delete denied'
  );
  perform pg_temp.expect_err(
    format('select public.batch_delete_team_events(%L, array[%L]::uuid[])', v_team, v_ev_empty1),
    '42501', 'ordinary member batch delete denied'
  );
  perform pg_temp.expect_err(
    format('select public.batch_archive_team_events(%L, array[%L]::uuid[])', v_team, v_ev_empty1),
    '42501', 'ordinary member batch archive denied'
  );
  perform pg_temp.expect_err(
    format('select public.update_event_management(%L, %L, ''Hijacked'', null, null)', v_team, v_ev_empty1),
    '42501', 'ordinary member update management denied'
  );

  perform pg_temp.lifecycle_actor(v_outsider);
  perform pg_temp.expect_err(
    format('select public.delete_team_event(%L, %L, null)', v_team, v_ev_empty1),
    '42501', 'outsider single delete denied'
  );

  -- 4. Batch delete strictly blocks events with active/archived tasks, purchase receipts, or settlements
  perform pg_temp.lifecycle_actor(v_owner);
  perform pg_temp.expect_err(
    format('select public.batch_delete_team_events(%L, array[%L, %L]::uuid[])', v_team, v_ev_empty1, v_ev_task),
    '23514', 'batch delete blocks task-bearing activity'
  );
  perform pg_temp.expect_err(
    format('select public.batch_delete_team_events(%L, array[%L]::uuid[])', v_team, v_ev_archived_task),
    '23514', 'batch delete blocks soft-deleted task history'
  );
  perform pg_temp.expect_err(
    format('select public.batch_delete_team_events(%L, array[%L]::uuid[])', v_team, v_ev_receipt),
    '23514', 'batch delete blocks receipt-bearing activity'
  );
  perform pg_temp.expect_err(
    format('select public.batch_delete_team_events(%L, array[%L]::uuid[])', v_team, v_ev_settlement),
    '23514', 'batch delete blocks settlement-bearing activity'
  );

  -- Ensure atomicity: v_ev_empty1 was NOT deleted when batch failed
  reset role;
  if not exists (select 1 from public.events where id = v_ev_empty1) then
    raise exception 'Rejected batch delete partially removed empty event.';
  end if;

  -- Batch delete succeeds on purely empty activities, and creation tombstone blocks re-creating deleted event
  set local role authenticated;
  perform pg_temp.lifecycle_actor(v_owner);
  v_res := public.batch_delete_team_events(v_team, array[v_ev_empty1, v_ev_empty2]);
  if (v_res->>'deletedCount')::integer <> 2 then
    raise exception 'Batch delete of empty activities failed: %', v_res;
  end if;
  perform pg_temp.expect_err(
    format('select public.create_team_event(%L, %L, ''Empty Event 1'')', v_ev_empty1_op, v_team),
    '23514', 'deleted event creation operation tombstone prevents recreation'
  );
  reset role;
  if exists (select 1 from public.events where id in (v_ev_empty1, v_ev_empty2)) then
    raise exception 'Empty activities still exist after batch delete.';
  end if;

  -- 5. Single force delete requires exact activity name confirmation
  set local role authenticated;
  perform pg_temp.lifecycle_actor(v_owner);
  perform pg_temp.expect_err(
    format('select public.delete_team_event(%L, %L, null)', v_team, v_ev_task),
    '22023', 'force delete requires confirm name'
  );
  perform pg_temp.expect_err(
    format('select public.delete_team_event(%L, %L, ''wrong name'')', v_team, v_ev_task),
    '22023', 'force delete rejects wrong confirm name'
  );
  -- Exact match succeeds and purges linked legacy drafts + child rows without harming team templates or media keys!
  v_res := public.delete_team_event(v_team, v_ev_task, 'Task Protected Event');
  if v_res->>'forced' is distinct from 'true' then
    raise exception 'Force delete response did not report forced=true: %', v_res;
  end if;
  v_res := public.delete_team_event(v_team, v_ev_archived_task, 'Archived Task Event');
  v_res := public.delete_team_event(v_team, v_ev_receipt, 'Receipt Protected Event');
  v_res := public.delete_team_event(v_team, v_ev_settlement, 'Settlement Protected Event');

  reset role;
  if exists (select 1 from public.events where id in (v_ev_task, v_ev_archived_task, v_ev_receipt, v_ev_settlement)) then
    raise exception 'Force-deleted activities still exist.';
  end if;
  if exists (select 1 from private.map_drafts where id = v_linked_draft_id) then
    raise exception 'Linked event map draft was not purged.';
  end if;
  if not exists (select 1 from public.map_templates where id = v_tpl)
    or not exists (select 1 from public.template_versions where id = v_tpl_ver)
    or not exists (select 1 from private.map_drafts where id = v_tpl_draft_id) then
    raise exception 'Force-deleting an event must NEVER remove reusable team map templates or team drafts.';
  end if;
  if not exists (
    select 1 from private.media_objects
    where id = v_media_id and status = 'discarded' and discarded_at is not null and storage_deleted_at is null
  ) then
    raise exception 'Event purge must mark media_objects as discarded while retaining storage keys for async cleanup.';
  end if;

  -- 6. Batch archive, priority revision stream, effective status persistence & fixture-scoped auto lifecycle
  select last_revision into v_rev_before from public.events where id = v_ev_settling;
  set local role authenticated;
  perform pg_temp.lifecycle_actor(v_owner);
  v_res := public.update_event_management(v_team, v_ev_settling, null, 'settling', 'five_tier');
  perform public.batch_archive_team_events(v_team, array[v_ev_archived]);

  reset role;
  if (select last_revision from public.events where id = v_ev_settling) <= v_rev_before
    or not exists (
      select 1 from public.event_changes
      where (team_id, event_id) = (v_team, v_ev_settling) and command_type = 'update_event_priority_mode'
    ) then
    raise exception 'update_event_management did not emit event_changes / advance revision on priority mode change.';
  end if;

  -- Before start: draft stays draft, prepared stays prepared
  update public.events set status = 'draft' where id = v_ev_lifecycle;
  if private.sync_event_status(v_team, v_ev_lifecycle, v_before_start) <> 'draft' then
    raise exception 'Event transitioned before start time.';
  end if;
  update public.events set status = 'prepared' where id = v_ev_lifecycle;
  if private.sync_event_status(v_team, v_ev_lifecycle, v_before_start) <> 'prepared' then
    raise exception 'Prepared event transitioned before start time.';
  end if;

  -- Fixture-scoped sync at start time (never locks unrelated teams on shared staging):
  -- prepared -> active; settling/archived remain untouched!
  perform private.sync_event_status(v_team, v_ev_lifecycle, v_at_start);
  perform private.sync_event_status(v_team, v_ev_settling, v_at_start);
  perform private.sync_event_status(v_team, v_ev_archived, v_at_start);
  if (select status from public.events where id = v_ev_lifecycle) <> 'active' then
    raise exception 'Prepared event did not auto-transition to active at start time.';
  end if;
  if (select status from public.events where id = v_ev_settling) <> 'settling' then
    raise exception 'Manual settling status was overwritten at start time.';
  end if;
  if (select status from public.events where id = v_ev_archived) <> 'archived' then
    raise exception 'Manual archived status was overwritten at start time.';
  end if;

  -- Fixture-scoped sync at end time: active -> closed; settling/archived remain untouched!
  perform private.sync_event_status(v_team, v_ev_lifecycle, v_at_end);
  perform private.sync_event_status(v_team, v_ev_settling, v_at_end);
  perform private.sync_event_status(v_team, v_ev_archived, v_at_end);
  if (select status from public.events where id = v_ev_lifecycle) <> 'closed' then
    raise exception 'Active event did not auto-transition to closed at end time.';
  end if;
  if (select status from public.events where id = v_ev_settling) <> 'settling' then
    raise exception 'Manual settling status was overwritten at end time.';
  end if;
  if (select status from public.events where id = v_ev_archived) <> 'archived' then
    raise exception 'Manual archived status was overwritten at end time.';
  end if;

  -- Also verify draft directly -> active at start, and draft directly -> closed at end
  update public.events set status = 'draft' where id = v_ev_lifecycle;
  if private.sync_event_status(v_team, v_ev_lifecycle, v_at_start) <> 'active' then
    raise exception 'Draft event did not auto-transition to active at start time.';
  end if;
  update public.events set status = 'draft' where id = v_ev_lifecycle;
  if private.sync_event_status(v_team, v_ev_lifecycle, v_at_end) <> 'closed' then
    raise exception 'Draft event did not auto-transition to closed at end time.';
  end if;

  -- Manually setting an already-ended event to active must persist effective status 'closed' immediately
  set local role authenticated;
  perform pg_temp.lifecycle_actor(v_owner);
  v_res := public.update_event_management(v_team, v_ev_closed_ledger, null, 'active', null);
  reset role;
  if v_res->>'storedStatus' <> 'closed' or (select status from public.events where id = v_ev_closed_ledger) <> 'closed' then
    raise exception 'update_event_management failed to persist effective closed status on already-ended event: %', v_res;
  end if;

  -- 7. Closed status preserves day-member reconciliation & manager recording/settlement, while archived blocks all
  set local role authenticated;
  -- Ordinary member cannot record new floor purchases on a closed event
  perform pg_temp.lifecycle_actor(v_member);
  perform pg_temp.expect_err(
    format(
      'select public.field_command(%L, %L, gen_random_uuid(), %L::jsonb)',
      v_team, v_ev_closed_ledger,
      jsonb_build_object('type', 'record', 'taskId', v_closed_task_id, 'version', '1', 'quantity', 1, 'unitPriceMinor', 1200, 'resultStatus', 'purchased', 'note', 'member blocked')::text
    ),
    '23514', 'non-manager record blocked on closed event'
  );

  -- Manager CAN record on a closed event
  perform pg_temp.lifecycle_actor(v_owner);
  v_res := public.field_command(
    v_team, v_ev_closed_ledger, gen_random_uuid(),
    jsonb_build_object('type', 'record', 'taskId', v_closed_task_id, 'version', '1', 'quantity', 1, 'unitPriceMinor', 1200, 'resultStatus', 'purchased', 'note', 'closed ledger record')
  );
  v_closed_purchase_id := (v_res->>'purchaseId')::uuid;
  if v_closed_purchase_id is null then
    raise exception 'Manager failed to record purchase on closed event: %', v_res;
  end if;

  -- Day-scoped ordinary member retains reconciliation rights on closed event!
  perform pg_temp.lifecycle_actor(v_member);
  v_res := public.field_reconciliation_command(
    v_team, v_ev_closed_ledger, gen_random_uuid(),
    jsonb_build_object('type', 'confirm', 'taskId', v_closed_task_id, 'purchaseId', v_closed_purchase_id, 'reviewRevision', null)
  );

  -- Manager freezes daily settlement on closed event
  perform pg_temp.lifecycle_actor(v_owner);
  v_res := public.field_formal_settlement_command(
    v_team, v_ev_closed_ledger, gen_random_uuid(),
    jsonb_build_object('type', 'freeze', 'day', '2026-01-10', 'expectedRevision', v_res->>'revision')
  );
  if v_res->>'versionId' is null then
    raise exception 'Manager failed to freeze formal settlement on closed event: %', v_res;
  end if;

  -- Verify directory exposes lifecycle metadata & recordCounts for manager
  v_dir := public.list_team_activity_directory(v_team);
  select item into v_entry from jsonb_array_elements(v_dir->'events') item
    where item->>'id' = v_ev_closed_ledger::text;
  if v_entry->>'status' <> 'closed' or v_entry#>>'{recordCounts,hasRecords}' <> 'true' then
    raise exception 'Team directory missing expected closed status or recordCounts: %', v_entry;
  end if;

  -- Archiving blocks subsequent formal settlement proposals even for manager
  perform public.batch_archive_team_events(v_team, array[v_ev_closed_ledger]);
  perform pg_temp.expect_err(
    format(
      'select public.field_formal_settlement_command(%L, %L, gen_random_uuid(), %L::jsonb)',
      v_team, v_ev_closed_ledger,
      jsonb_build_object('type', 'propose', 'day', '2026-01-10', 'baseVersionId', v_res->>'versionId', 'taskId', v_closed_task_id, 'reason', 'blocked after archive', 'quantity', 1, 'unitPriceMinor', 1300, 'cancelled', false)::text
    ),
    '23514', 'archived event blocks formal settlement mutation'
  );

  reset role;
end $$;

select 'Activity lifecycle auto-transitions, closed-event reconciliation continuity, standalone team creation, and safe batch/force delete verified.' as verification;
rollback;
