begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local plpgsql.check_asserts = on;

create function pg_temp.set_actor(actor uuid, anonymous boolean default false) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(actor::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', actor,
    'role', case when actor is null then 'anon' else 'authenticated' end,
    'is_anonymous', anonymous
  )::text, true);
end;
$$;

create function pg_temp.expect_error(statement text, expected text) returns void
language plpgsql as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlstate = expected then return; end if;
    raise;
  end;
  raise exception 'Expected SQLSTATE % for: %', expected, statement;
end;
$$;

do $verify$
declare
  user_a uuid := gen_random_uuid();
  user_b uuid := gen_random_uuid();
  anon_u uuid := gen_random_uuid();
  team_a uuid := gen_random_uuid();
  event_a uuid := gen_random_uuid();
  thread_a uuid;
  thread_b uuid;
  msg_user_a uuid;
  msg_asst_a uuid;
  img_id uuid := gen_random_uuid();
  path_a text;
  path_b text;
  res jsonb;
  sig text;
begin
  -- 1. Verify RLS enabled & deny_clients on all three private tables
  if (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'private'
        and c.relname in ('ai_copilot_user_prefs', 'ai_copilot_threads', 'ai_copilot_messages')
        and c.relrowsecurity) <> 3 then
    raise exception 'Expected RLS enabled on all 3 private.ai_copilot_* tables.';
  end if;

  -- 2. Verify grants on all public Copilot RPCs (authenticated only, never anon)
  foreach sig in array array[
    'public.ai_copilot_get_prefs()',
    'public.ai_copilot_set_prefs(text)',
    'public.ai_copilot_list_threads(integer)',
    'public.ai_copilot_create_thread(text,uuid,uuid)',
    'public.ai_copilot_delete_thread(uuid)',
    'public.ai_copilot_list_messages(uuid,integer)',
    'public.ai_copilot_append_message(uuid,text,text,jsonb,jsonb,jsonb,text)',
    'public.ai_copilot_update_proposal_status(uuid,text,jsonb)',
    case when to_regprocedure('public.ai_copilot_read_workspace_summary(uuid,uuid,boolean)') is not null then 'public.ai_copilot_read_workspace_summary(uuid,uuid,boolean)' else 'public.ai_copilot_read_workspace_summary(uuid,uuid)' end
  ] loop
    if has_function_privilege('anon', sig, 'execute')
      or not has_function_privilege('authenticated', sig, 'execute') then
      raise exception 'Incorrect execute grants on %', sig;
    end if;
  end loop;

  -- 3. Seed users & team/event fixture
  insert into auth.users(id, is_anonymous) values
    (user_a, false), (user_b, false), (anon_u, true);
  insert into public.teams(id, name, created_by) values (team_a, 'Team Alpha', user_a);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name)
    values (team_a, user_a, 'owner', 'member', 'active', 'Alice');
  insert into public.events(team_id, id, name, membership_mode, search_keywords)
    values (team_a, event_a, 'C109 Winter', 'selected', 'C109 コミケ109');
  insert into public.event_members(team_id, event_id, user_id, role, status)
    values (team_a, event_a, user_a, 'owner', 'active');

  -- 4. Anonymous user rejected everywhere
  set local role authenticated;
  perform pg_temp.set_actor(anon_u, true);
  perform pg_temp.expect_error('select public.ai_copilot_get_prefs()', '42501');
  perform pg_temp.expect_error('select public.ai_copilot_set_prefs(''sidebar'')', '42501');
  perform pg_temp.expect_error('select public.ai_copilot_list_threads(20)', '42501');
  perform pg_temp.expect_error('select public.ai_copilot_create_thread(''Hi'', null, null)', '42501');
  perform pg_temp.expect_error('select public.ai_copilot_read_workspace_summary(null, null)', '42501');

  -- 5. User A prefs roundtrip (default floating -> sidebar -> reject invalid)
  perform pg_temp.set_actor(user_a, false);
  res := public.ai_copilot_get_prefs();
  if res->>'desktopEntryMode' <> 'floating' then
    raise exception 'Expected default desktopEntryMode=floating, got %', res;
  end if;
  res := public.ai_copilot_set_prefs('sidebar');
  if res->>'desktopEntryMode' <> 'sidebar' then
    raise exception 'Expected sidebar after update, got %', res;
  end if;
  perform pg_temp.expect_error('select public.ai_copilot_set_prefs(''invalid_mode'')', '22023');

  -- 6. User A creates thread & uploads copilot image under <user_a>/<thread_a>/<uuid>.webp
  res := public.ai_copilot_create_thread('C109 建单助手', team_a, event_a);
  thread_a := (res->>'id')::uuid;
  path_a := user_a::text || '/' || thread_a::text || '/' || img_id::text || '.webp';

  res := public.media_authorize_upload('stallrun-copilot-images', path_a, 'image/webp', 120000, null);
  if res->>'status' <> 'authorized' or res->>'ownerId' <> user_a::text then
    raise exception 'Expected User A copilot image upload authorized, got %', res;
  end if;

  -- Reject traversal / wrong extension / wrong user path on upload
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(''stallrun-copilot-images'', %L, ''image/webp'', 1000, null)',
      user_b::text || '/' || thread_a::text || '/' || img_id::text || '.webp'),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(''stallrun-copilot-images'', %L, ''image/webp'', 1000, null)',
      user_a::text || '/' || thread_a::text || '/' || img_id::text || '.gif'),
    '42501'
  );

  reset role;
  -- Simulate uploaded ready object in private.media_objects
  insert into private.media_objects(
    logical_bucket, logical_path, provider, storage_bucket, object_key, owner_id, mime_type, byte_size, status
  ) values (
    'stallrun-copilot-images', path_a, 's3', 's3-bucket', 'media/stallrun-copilot-images/' || path_a,
    user_a, 'image/webp', 120000, 'ready'
  );

  -- 7. User A appends user message + assistant message with pending proposal & reads own media
  set local role authenticated;
  perform pg_temp.set_actor(user_a, false);
  res := public.media_authorize_reads('stallrun-copilot-images', array[path_a]);
  if jsonb_array_length(res->'objects') <> 1 then
    raise exception 'User A should read own copilot image, got %', res;
  end if;

  res := public.ai_copilot_append_message(
    thread_a, 'user', '帮我把这张品书录入 C109 A-01a',
    jsonb_build_array(jsonb_build_object('bucket', 'stallrun-copilot-images', 'path', path_a, 'mimeType', 'image/webp', 'byteSize', 120000)),
    '[]'::jsonb, null, null
  );
  msg_user_a := (res->>'id')::uuid;

  res := public.ai_copilot_append_message(
    thread_a, 'assistant', '已识别 2 件商品草稿，请确认。',
    '[]'::jsonb,
    jsonb_build_array(jsonb_build_object('label', '前往任务管理', 'route', 'tasks', 'teamId', team_a, 'eventId', event_a)),
    jsonb_build_object('kind', 'task_batch_proposal', 'teamId', team_a, 'eventId', event_a, 'items', jsonb_build_array(jsonb_build_object('itemName', '新刊セット', 'quantity', 1, 'unitPriceMinor', 1500))),
    'pending'
  );
  msg_asst_a := (res->>'id')::uuid;

  -- Verify workspace summary returns Team Alpha / Event C109 for User A
  res := public.ai_copilot_read_workspace_summary(team_a, event_a);
  if jsonb_array_length(res->'events') <> 1 or (res->'events'->0->>'name') <> 'C109 Winter' then
    raise exception 'Unexpected workspace summary for User A: %', res;
  end if;

  -- 8. STRICT CROSS-ACCOUNT ISOLATION: User B sees ZERO of User A's prefs, threads, messages, proposals, media, or workspace
  perform pg_temp.set_actor(user_b, false);
  res := public.ai_copilot_get_prefs();
  if res->>'desktopEntryMode' <> 'floating' then
    raise exception 'User B prefs leaked User A setting: %', res;
  end if;

  res := public.ai_copilot_list_threads(30);
  if jsonb_array_length(res->'threads') <> 0 then
    raise exception 'User B saw User A threads: %', res;
  end if;

  perform pg_temp.expect_error(format('select public.ai_copilot_list_messages(%L::uuid, 50)', thread_a), '42501');
  perform pg_temp.expect_error(
    format('select public.ai_copilot_append_message(%L::uuid, ''user'', ''hijack'', ''[]''::jsonb, ''[]''::jsonb, null, null)', thread_a),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.ai_copilot_update_proposal_status(%L::uuid, ''executed'', ''{}''::jsonb)', msg_asst_a),
    '42501'
  );
  perform pg_temp.expect_error(format('select public.ai_copilot_delete_thread(%L::uuid)', thread_a), '42501');

  -- User B cannot authorize read or upload on User A's copilot image path
  res := public.media_authorize_reads('stallrun-copilot-images', array[path_a]);
  if jsonb_array_length(res->'objects') <> 0 or jsonb_array_length(res->'fallbackPaths') <> 0 then
    raise exception 'CRITICAL LEAK: User B authorized read on User A copilot image: %', res;
  end if;
  perform pg_temp.expect_error(
    format('select public.media_authorize_upload(''stallrun-copilot-images'', %L, ''image/webp'', 1000, null)', path_a),
    '42501'
  );

  -- User B cannot see Team Alpha / Event C109 in workspace summary
  res := public.ai_copilot_read_workspace_summary(team_a, event_a);
  if jsonb_array_length(res->'events') <> 0 then
    raise exception 'CRITICAL LEAK: User B saw Team Alpha event in summary: %', res;
  end if;

  -- User B creating own thread works cleanly and stays isolated
  res := public.ai_copilot_create_thread('B Thread', null, null);
  thread_b := (res->>'id')::uuid;
  path_b := user_b::text || '/' || thread_b::text || '/' || gen_random_uuid()::text || '.png';
  -- User B cannot attach User A's path into User B's message
  perform pg_temp.expect_error(
    format('select public.ai_copilot_append_message(%L::uuid, ''user'', ''steal'', %L::jsonb, ''[]''::jsonb, null, null)',
      thread_b, jsonb_build_array(jsonb_build_object('bucket', 'stallrun-copilot-images', 'path', path_a, 'mimeType', 'image/webp'))::text),
    '22023'
  );

  -- 8b. Cross-device proposal execution claim & release isolation
  perform pg_temp.expect_error(
    format('select public.ai_copilot_claim_proposal_execution(%L::uuid, %L::uuid, 90)', msg_asst_a, gen_random_uuid()),
    '42501'
  );
  perform pg_temp.expect_error(
    format('select public.ai_copilot_release_proposal_claim(%L::uuid, %L::uuid)', msg_asst_a, gen_random_uuid()),
    '42501'
  );

  -- 9. User A claims proposal on Device 1; Device 2 is blocked until released, then executed
  perform pg_temp.set_actor(user_a, false);
  declare
    claim_dev1 uuid := gen_random_uuid();
    claim_dev2 uuid := gen_random_uuid();
    msg_receipt_a uuid;
    msg_dismiss_receipt_a uuid;
  begin
    res := public.ai_copilot_claim_proposal_execution(msg_asst_a, claim_dev1, 90, team_a, event_a);
    if (res->>'claimed')::boolean is not true or (res->>'operationId')::uuid <> msg_asst_a then
      raise exception 'Device 1 should claim pending proposal: %', res;
    end if;
    -- Same device token is idempotent
    res := public.ai_copilot_claim_proposal_execution(msg_asst_a, claim_dev1, 90, team_a, event_a);
    if (res->>'claimed')::boolean is not true then
      raise exception 'Device 1 re-claim with same token should succeed: %', res;
    end if;
    -- Device 2 cannot claim while Device 1 holds active lease
    res := public.ai_copilot_claim_proposal_execution(msg_asst_a, claim_dev2, 90, team_a, event_a);
    if (res->>'claimed')::boolean is not false or res->>'reason' <> 'in_progress' then
      raise exception 'Device 2 must be blocked with in_progress while leased: %', res;
    end if;
    -- Dismiss while actively claimed must fail with PT409
    perform pg_temp.expect_error(
      format('select public.ai_copilot_update_proposal_status(%L::uuid, ''dismissed'', null)', msg_asst_a),
      'PT409'
    );
    -- Wrong token cannot release Device 1 lease
    res := public.ai_copilot_release_proposal_claim(msg_asst_a, claim_dev2);
    if (res->>'released')::boolean is not false then
      raise exception 'Wrong claim token must not release lease: %', res;
    end if;
    -- Device 1 releases lease after pre-write failure -> Device 2 can now claim
    res := public.ai_copilot_release_proposal_claim(msg_asst_a, claim_dev1);
    if (res->>'released')::boolean is not true then
      raise exception 'Owner claim token must release lease: %', res;
    end if;
    res := public.ai_copilot_claim_proposal_execution(msg_asst_a, claim_dev2, 90, team_a, event_a);
    if (res->>'claimed')::boolean is not true then
      raise exception 'Device 2 should claim after Device 1 released lease: %', res;
    end if;
    -- Simulate stale expired lease -> Device 1 can safely recover after expiry
    reset role;
    update private.ai_copilot_messages
      set execution_claimed_at = clock_timestamp() - interval '120 seconds'
      where id = msg_asst_a;
    set local role authenticated;
    perform pg_temp.set_actor(user_a, false);
    res := public.ai_copilot_claim_proposal_execution(msg_asst_a, claim_dev1, 90, team_a, event_a);
    if (res->>'claimed')::boolean is not true then
      raise exception 'Expired lease must be reclaimable: %', res;
    end if;

    -- Receipt reconciliation test A: lost task_entry_add response reconciles on next claim instead of re-writing
    res := public.ai_copilot_append_message(
      thread_a, 'assistant', 'Draft B', '[]'::jsonb, '[]'::jsonb,
      jsonb_build_object('kind', 'task_batch_proposal', 'teamId', team_a, 'eventId', event_a, 'boothCode', 'A-01a', 'customerName', 'Alice', 'items', '[]'::jsonb),
      'pending'
    );
    msg_receipt_a := (res->>'id')::uuid;
    perform public.ai_copilot_claim_proposal_execution(msg_receipt_a, claim_dev1, 90, team_a, event_a);
    reset role;
    insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (team_a, event_a, msg_receipt_a, user_a, 'task_entry_add', repeat('a', 64), 'accepted', 9991, jsonb_build_object('taskIds', jsonb_build_array(gen_random_uuid())));
    set local role authenticated;
    perform pg_temp.set_actor(user_a, false);
    res := public.ai_copilot_claim_proposal_execution(msg_receipt_a, claim_dev2, 90, team_a, event_a);
    if (res->>'claimed')::boolean is not false or res->>'reason' <> 'already_resolved' or res->>'proposalStatus' <> 'executed' then
      raise exception 'Committed receipt must reconcile proposal to executed on claim: %', res;
    end if;

    -- Receipt reconciliation test B: attempting to dismiss a proposal with committed receipt reconciles to executed
    res := public.ai_copilot_append_message(
      thread_a, 'assistant', 'Draft C', '[]'::jsonb, '[]'::jsonb,
      jsonb_build_object('kind', 'task_batch_proposal', 'teamId', team_a, 'eventId', event_a, 'boothCode', 'A-02a', 'customerName', 'Bob', 'items', '[]'::jsonb),
      'pending'
    );
    msg_dismiss_receipt_a := (res->>'id')::uuid;
    perform public.ai_copilot_claim_proposal_execution(msg_dismiss_receipt_a, claim_dev1, 90, team_a, event_a);
    perform public.ai_copilot_release_proposal_claim(msg_dismiss_receipt_a, claim_dev1);
    reset role;
    insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (team_a, event_a, msg_dismiss_receipt_a, user_a, 'task_entry_add', repeat('b', 64), 'accepted', 9992, jsonb_build_object('taskIds', jsonb_build_array(gen_random_uuid())));
    set local role authenticated;
    perform pg_temp.set_actor(user_a, false);
    res := public.ai_copilot_update_proposal_status(msg_dismiss_receipt_a, 'dismissed', null);
    if res->>'proposalStatus' <> 'executed' then
      raise exception 'Dismissing a proposal with committed receipt must reconcile to executed, got %', res;
    end if;
  end;

  res := public.ai_copilot_update_proposal_status(msg_asst_a, 'executed', jsonb_build_object('createdCount', 2));
  if res->>'proposalStatus' <> 'executed' or (res->'executedResult'->>'createdCount')::int <> 2 then
    raise exception 'Unexpected proposal execution result: %', res;
  end if;
  -- Claiming an already-executed proposal returns already_resolved with stored result
  res := public.ai_copilot_claim_proposal_execution(msg_asst_a, gen_random_uuid(), 90);
  if (res->>'claimed')::boolean is not false or res->>'reason' <> 'already_resolved'
    or res->>'proposalStatus' <> 'executed' or (res->'executedResult'->>'createdCount')::int <> 2 then
    raise exception 'Expected already_resolved on executed proposal: %', res;
  end if;
  -- Already executed cannot be re-executed (prevents duplicate replay)
  perform pg_temp.expect_error(
    format('select public.ai_copilot_update_proposal_status(%L::uuid, ''executed'', ''{}''::jsonb)', msg_asst_a),
    'PT409'
  );

  -- 10. Direct table access on private.ai_copilot_* denied to authenticated role
  perform pg_temp.expect_error('select * from private.ai_copilot_threads', '42501');
  perform pg_temp.expect_error('select * from private.ai_copilot_messages', '42501');
  perform pg_temp.expect_error('select * from private.ai_copilot_user_prefs', '42501');

  -- 11. Delete (archive) thread hides it from list_threads
  perform public.ai_copilot_delete_thread(thread_a);
  res := public.ai_copilot_list_threads(30);
  if jsonb_array_length(res->'threads') <> 0 then
    raise exception 'Expected archived thread hidden from list_threads, got %', res;
  end if;

  reset role;
end;
$verify$;

select 'ai_copilot_cloud_sync_verified' as verification;

rollback;
