begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';
set local plpgsql.check_asserts = on;

create function pg_temp.set_actor(actor uuid, anonymous boolean default false) returns void
language plpgsql set search_path = '' as $$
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
language plpgsql set search_path = '' as $$
begin
  begin
    execute statement;
  exception when others then
    if sqlstate = expected then return; end if;
    raise exception 'Expected SQLSTATE % but got % (%)', expected, sqlstate, sqlerrm;
  end;
  raise exception 'Expected SQLSTATE %', expected;
end;
$$;

do $acl$
declare
  signature text;
begin
  foreach signature in array array[
    'public.list_team_activity_folders(uuid)',
    'public.reorder_team_activity_folders(uuid, uuid[], uuid[])',
    'public.create_team_activity_folder(uuid, text, text, text, text, uuid[])',
    'public.set_team_activity_folder_items(uuid, uuid[], uuid, integer)',
    'public.delete_team_activity_folder(uuid, uuid, integer)',
    'public.list_personal_activity_folders()',
    'public.reorder_personal_activity_folders(uuid[], uuid[])',
    'public.create_personal_activity_folder(text, text, text, text, uuid, uuid[])',
    'public.set_personal_activity_folder_items(uuid[], uuid, integer)',
    'public.delete_personal_activity_folder(uuid, integer)',
    'public.assign_team_activity_folder_items(uuid, uuid[], uuid[], text, jsonb)',
    'public.assign_personal_activity_folder_items(uuid[], uuid[], text, jsonb)'
  ] loop
    assert has_function_privilege('authenticated', signature, 'execute')
      and not has_function_privilege('anon', signature, 'execute')
      and not has_function_privilege('service_role', signature, 'execute'), signature;
  end loop;
  foreach signature in array array[
    'private.guard_team_activity_folder_item_limit()',
    'private.guard_personal_activity_folder_item_limit()',
    'private.validate_activity_folder_assignment(uuid[], uuid[], text, jsonb)'
  ] loop
    assert not has_function_privilege('authenticated', signature, 'execute')
      and not has_function_privilege('anon', signature, 'execute')
      and not has_function_privilege('service_role', signature, 'execute'), signature;
  end loop;
end;
$acl$;

do $verify$
declare
  t uuid := gen_random_uuid();
  t2 uuid := gen_random_uuid();
  e1 uuid := gen_random_uuid();
  e2 uuid := gen_random_uuid();
  shared uuid := gen_random_uuid();
  hidden uuid := gen_random_uuid();
  boss uuid := gen_random_uuid();
  runner uuid := gen_random_uuid();
  guest uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid();
  actor uuid;
  foreign_folder uuid;
  foreign_personal uuid;
  team_ids uuid[] := '{}';
  personal_ids uuid[] := '{}';
  rev integer;
  before_state jsonb;
  original_item jsonb;
  res jsonb;
  i integer;
begin
  insert into auth.users(id) values (boss), (runner), (guest), (outsider);
  insert into public.teams(id, name, created_by) values (t, 'Tag tests', boss), (t2, 'Other team', outsider);
  insert into public.team_members(team_id, user_id, role, membership_kind, display_name) values
    (t, boss, 'owner', 'member', 'Owner'), (t, runner, 'member', 'member', 'Runner'),
    (t, guest, 'member', 'event_guest', 'Guest'), (t2, outsider, 'owner', 'member', 'Other'),
    (t2, runner, 'member', 'event_guest', 'Visitor');
  insert into public.events(team_id, id, name, membership_mode) values
    (t, e1, 'Activity one', 'selected'), (t, e2, 'Activity two', 'selected'),
    (t2, shared, 'Shared', 'selected'), (t2, hidden, 'Private', 'selected');
  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (t, e1, boss, 'owner', 'active'), (t, e2, boss, 'owner', 'active'),
    (t, e1, runner, 'runner', 'active'), (t, e1, guest, 'viewer', 'active'),
    (t2, shared, outsider, 'owner', 'active'), (t2, shared, runner, 'runner', 'active'),
    (t2, hidden, outsider, 'owner', 'active');

  set local role authenticated;
  perform pg_temp.set_actor(outsider);
  foreign_folder := (public.create_team_activity_folder(t2, 'Other') #>> '{folder,id}')::uuid;
  foreign_personal := (public.create_personal_activity_folder('Other') #>> '{folder,id}')::uuid;

  -- Team tags: start with an exclusive legacy assignment.
  perform pg_temp.set_actor(boss);
  for i in 1..6 loop
    res := public.create_team_activity_folder(t, 'Folder ' || i,
      p_assign_event_ids => case when i = 1 then array[e1] end);
    team_ids := array_append(team_ids, (res #>> '{folder,id}')::uuid);
  end loop;
  assert public.list_team_activity_folders(t) -> 'eventFolderIds' -> e1::text = to_jsonb(team_ids[1:1]);
  select to_jsonb(item) into strict original_item from public.team_activity_folder_items item
    where (item.team_id, item.event_id) = (t, e1);
  res := public.assign_team_activity_folder_items(t, array[e1], team_ids[2:2], 'add');
  assert exists (select 1 from public.team_activity_folder_items item
    where (item.team_id, item.event_id) = (t, e1) and to_jsonb(item) = original_item);
  assert res #> '{items,0,folderIds}' = to_jsonb(team_ids[1:2])
    and res -> 'updatedFolderRevisions' = jsonb_build_object(team_ids[2], 2);
  perform public.set_team_activity_folder_items(t, array[e1], team_ids[2]);
  assert public.list_team_activity_folders(t) -> 'eventFolderIds' -> e1::text = to_jsonb(team_ids[2:2]);

  for i in 1..5 loop
    res := public.assign_team_activity_folder_items(t, array[e1], team_ids[1:i]);
    assert res #> '{items,0,folderIds}' = to_jsonb(team_ids[1:i]);
    res := public.assign_team_activity_folder_items(t, array[e1, e2], team_ids[1:i], 'set');
    assert jsonb_array_length(res -> 'items') = 2
      and res #> '{items,0,folderIds}' = to_jsonb(team_ids[1:i])
      and res #> '{items,1,folderIds}' = to_jsonb(team_ids[1:i])
      and res #>> '{items,0,eventId}' = least(e1, e2)::text;
  end loop;
  res := public.list_team_activity_folders(t);
  assert res ->> 'maxFoldersPerEvent' = '5'
    and res -> 'eventFolderIds' = jsonb_build_object(e1, team_ids[1:5], e2, team_ids[1:5]);
  assert (select count(*) from jsonb_array_elements(res -> 'folders') f
    where f -> 'eventIds' @> to_jsonb(array[e1, e2])) = 5;
  res := public.reorder_team_activity_folders(t, team_ids[2:6] || team_ids[1], team_ids);
  assert res -> 'eventFolderIds' -> e1::text = to_jsonb(team_ids[2:5] || team_ids[1])
    and res ->> 'maxFoldersPerEvent' = '5';
  perform public.reorder_team_activity_folders(t, team_ids, team_ids[2:6] || team_ids[1]);

  reset role;
  begin
    insert into public.team_activity_folder_items(team_id, event_id, folder_id)
      values (t, e1, team_ids[6]);
    raise exception 'Direct sixth team tag succeeded';
  exception when check_violation then
    assert sqlerrm = 'An activity can belong to at most 5 team folders.';
  end;
  set local role authenticated;
  perform public.assign_team_activity_folder_items(t, array[e2], team_ids[1:1]);
  before_state := public.list_team_activity_folders(t);
  rev := (before_state #>> '{folders,0,revision}')::integer;
  res := public.assign_team_activity_folder_items(t, array[e1, e2], team_ids[1:1], 'add', jsonb_build_object(team_ids[1], rev));
  assert res @> '{"affectedCount":0}' and res -> 'updatedFolderRevisions' = '{}'::jsonb;
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L)',
    t, array[e1], team_ids, 'set'), '23514');
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L)',
    t, array[e1, e2], team_ids[6:6], 'add'), '23514');
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L, %L)',
    t, array[e1], team_ids[2:2], 'remove', jsonb_build_object(team_ids[1], rev + 1)), 'PT409');
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L, %L)',
    t, array[e1], team_ids[2:2], 'remove', jsonb_build_object(gen_random_uuid(), 1)), 'PT409');
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L, %L)',
    t, array[e1], team_ids[2:2], 'remove', jsonb_build_object(team_ids[1], '1')), '22023');
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L)',
    t, array[e1], '{}', 'add'), '22023');
  assert public.list_team_activity_folders(t) = before_state, 'Unexpected partial writes or revision changes';

  res := public.assign_team_activity_folder_items(t, array[e1], team_ids[1:1], 'remove');
  assert res #> '{items,0,folderIds}' = to_jsonb(team_ids[2:5])
    and res -> 'updatedFolderRevisions' = jsonb_build_object(team_ids[1], rev + 1);
  res := public.assign_team_activity_folder_items(t, array[e1], team_ids[1:1], 'remove');
  assert res -> 'updatedFolderRevisions' = '{}'::jsonb and res ->> 'affectedCount' = '0';
  res := public.assign_team_activity_folder_items(t, array[e1, e2], array[]::uuid[]);
  assert res #> '{items,0,folderIds}' = '[]'::jsonb and res #> '{items,1,folderIds}' = '[]'::jsonb
    and public.list_team_activity_folders(t) -> 'eventFolderIds' = '{}'::jsonb;

  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L)',
    t, array[e1], array[foreign_folder], 'set'), '42501');
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L)',
    t, array[shared], team_ids[1:1], 'set'), '42501');
  foreach actor in array array[runner, guest, outsider] loop
    perform pg_temp.set_actor(actor);
    perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L)',
      t, array[e1], team_ids[1:1]), '42501');
  end loop;
  perform pg_temp.set_actor(boss);

  perform public.assign_team_activity_folder_items(t, array[e1], team_ids[1:2]);
  for i in 1..2 loop
    rev := (public.list_team_activity_folders(t) #>> '{folders,0,revision}')::integer;
    res := public.delete_team_activity_folder(t, team_ids[i], rev);
    assert (res ->> 'unfiledEventCount')::integer = i - 1;
    if i = 1 then
      assert public.list_team_activity_folders(t) -> 'eventFolderIds' -> e1::text = to_jsonb(team_ids[2:2]);
    end if;
  end loop;

  -- Personal tags across two teams: start with an exclusive legacy assignment.
  perform pg_temp.set_actor(runner);
  for i in 1..6 loop
    res := public.create_personal_activity_folder('Folder ' || i,
      p_assign_event_ids => case when i = 1 then array[e1] end);
    personal_ids := array_append(personal_ids, (res #>> '{folder,id}')::uuid);
  end loop;
  assert public.list_personal_activity_folders() -> 'eventFolderIds' -> e1::text = to_jsonb(personal_ids[1:1]);
  select to_jsonb(item) into strict original_item from public.personal_activity_folder_items item
    where (item.user_id, item.event_id) = (runner, e1);
  res := public.assign_personal_activity_folder_items(array[e1], personal_ids[2:2], 'add');
  assert exists (select 1 from public.personal_activity_folder_items item
    where (item.user_id, item.event_id) = (runner, e1) and to_jsonb(item) = original_item);
  assert res #> '{items,0,folderIds}' = to_jsonb(personal_ids[1:2])
    and res -> 'updatedFolderRevisions' = jsonb_build_object(personal_ids[2], 2);
  perform public.set_personal_activity_folder_items(array[e1], personal_ids[2]);
  assert public.list_personal_activity_folders() -> 'eventFolderIds' -> e1::text = to_jsonb(personal_ids[2:2]);

  for i in 1..5 loop
    res := public.assign_personal_activity_folder_items(array[e1], personal_ids[1:i]);
    assert res #> '{items,0,folderIds}' = to_jsonb(personal_ids[1:i]);
    res := public.assign_personal_activity_folder_items(array[e1, shared], personal_ids[1:i], 'set');
    assert jsonb_array_length(res -> 'items') = 2
      and res #> '{items,0,folderIds}' = to_jsonb(personal_ids[1:i])
      and res #> '{items,1,folderIds}' = to_jsonb(personal_ids[1:i])
      and res #>> '{items,0,eventId}' = least(e1, shared)::text;
  end loop;
  res := public.list_personal_activity_folders();
  assert res ->> 'maxFoldersPerEvent' = '5'
    and res -> 'eventFolderIds' = jsonb_build_object(e1, personal_ids[1:5], shared, personal_ids[1:5]);
  assert (select count(*) from jsonb_array_elements(res -> 'folders') f
    where f -> 'eventIds' @> to_jsonb(array[e1, shared])) = 5;
  res := public.reorder_personal_activity_folders(personal_ids[2:6] || personal_ids[1], personal_ids);
  assert res -> 'eventFolderIds' -> e1::text = to_jsonb(personal_ids[2:5] || personal_ids[1])
    and res ->> 'maxFoldersPerEvent' = '5';
  perform public.reorder_personal_activity_folders(personal_ids, personal_ids[2:6] || personal_ids[1]);

  reset role;
  begin
    insert into public.personal_activity_folder_items(user_id, team_id, event_id, folder_id)
      values (runner, t, e1, personal_ids[6]);
    raise exception 'Direct sixth personal tag succeeded';
  exception when check_violation then
    assert sqlerrm = 'An activity can belong to at most 5 personal folders.';
  end;
  set local role authenticated;
  perform public.assign_personal_activity_folder_items(array[shared], personal_ids[1:1]);
  before_state := public.list_personal_activity_folders();
  rev := (before_state #>> '{folders,0,revision}')::integer;
  res := public.assign_personal_activity_folder_items(array[e1, shared], personal_ids[1:1], 'add', jsonb_build_object(personal_ids[1], rev));
  assert res @> '{"affectedCount":0}' and res -> 'updatedFolderRevisions' = '{}'::jsonb;
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L)',
    array[e1], personal_ids, 'set'), '23514');
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L)',
    array[e1, shared], personal_ids[6:6], 'add'), '23514');
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L, %L)',
    array[e1], personal_ids[2:2], 'remove', jsonb_build_object(personal_ids[1], rev + 1)), 'PT409');
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L, %L)',
    array[e1], personal_ids[2:2], 'remove', jsonb_build_object(gen_random_uuid(), 1)), 'PT409');
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L, %L)',
    array[e1], personal_ids[2:2], 'remove', jsonb_build_object(personal_ids[1], '1')), '22023');
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L)',
    array[e1], '{}', 'add'), '22023');
  assert public.list_personal_activity_folders() = before_state, 'Unexpected partial writes or revision changes';

  res := public.assign_personal_activity_folder_items(array[e1], personal_ids[1:1], 'remove');
  assert res #> '{items,0,folderIds}' = to_jsonb(personal_ids[2:5])
    and res -> 'updatedFolderRevisions' = jsonb_build_object(personal_ids[1], rev + 1);
  res := public.assign_personal_activity_folder_items(array[e1], personal_ids[1:1], 'remove');
  assert res -> 'updatedFolderRevisions' = '{}'::jsonb and res ->> 'affectedCount' = '0';
  res := public.assign_personal_activity_folder_items(array[e1, shared], array[]::uuid[]);
  assert res #> '{items,0,folderIds}' = '[]'::jsonb and res #> '{items,1,folderIds}' = '[]'::jsonb
    and public.list_personal_activity_folders() -> 'eventFolderIds' = '{}'::jsonb;

  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L)',
    array[e1], array[foreign_personal], 'set'), '42501');
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L)',
    array[hidden], personal_ids[1:1], 'set'), '42501');
  perform public.assign_personal_activity_folder_items(array[shared], personal_ids[3:4]);
  reset role;
  update public.event_members set status = 'revoked'
    where (team_id, event_id, user_id) = (t2, shared, runner);
  set local role authenticated;
  res := public.list_personal_activity_folders();
  assert not (res -> 'eventFolderIds' ? shared::text)
    and not exists (select 1 from jsonb_array_elements(res -> 'folders') f where f -> 'eventIds' ? shared::text);
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L)',
    array[shared], personal_ids[1:1], 'remove'), '42501');

  perform public.assign_personal_activity_folder_items(array[e1], personal_ids[1:2]);
  -- Guarded set replacement rejects stale membership snapshots (another tag appeared) with PT409.
  rev := (select f.revision from public.personal_activity_folders f where f.id = personal_ids[1]);
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L, %L)',
    array[e1], personal_ids[3:3], 'set',
    jsonb_build_object(
      personal_ids[1], rev,
      personal_ids[3], (select f.revision from public.personal_activity_folders f where f.id = personal_ids[3])
    )), 'PT409');
  assert public.list_personal_activity_folders() -> 'eventFolderIds' -> e1::text = to_jsonb(personal_ids[1:2]);
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L, %L, %L)',
    array[e1], array[]::uuid[], 'set', '{}'::jsonb), 'PT409');
  for i in 1..2 loop
    rev := (public.list_personal_activity_folders() #>> '{folders,0,revision}')::integer;
    res := public.delete_personal_activity_folder(personal_ids[i], rev);
    assert (res ->> 'unfiledEventCount')::integer = i - 1;
    if i = 1 then
      assert public.list_personal_activity_folders() -> 'eventFolderIds' -> e1::text = to_jsonb(personal_ids[2:2]);
    end if;
  end loop;

  -- Team guarded set replacement also rejects stale membership snapshots with PT409.
  reset role;
  perform pg_temp.set_actor(boss);
  set local role authenticated;
  perform public.assign_team_activity_folder_items(t, array[e1], team_ids[3:4], 'set');
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L, %L)',
    t, array[e1], team_ids[5:5], 'set',
    jsonb_build_object(
      team_ids[3], (select f.revision from public.team_activity_folders f where f.id = team_ids[3]),
      team_ids[5], (select f.revision from public.team_activity_folders f where f.id = team_ids[5])
    )), 'PT409');
  assert public.list_team_activity_folders(t) -> 'eventFolderIds' -> e1::text = to_jsonb(team_ids[3:4]);
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L, %L, %L)',
    t, array[e1], array[]::uuid[], 'set', '{}'::jsonb), 'PT409');

  reset role;
  perform pg_temp.set_actor(null);
  set local role anon;
  perform pg_temp.expect_error(format('select public.assign_team_activity_folder_items(%L, %L, %L)',
    t, array[e1], team_ids[3:3]), '42501');
  perform pg_temp.expect_error(format('select public.assign_personal_activity_folder_items(%L, %L)',
    array[e1], personal_ids[3:3]), '42501');
  reset role;
end;
$verify$;

select 'v060_d1_plus_multi_folders_verified' as verification;
rollback;
