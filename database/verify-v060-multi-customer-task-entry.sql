begin;
set local lock_timeout = '5s';
set local plpgsql.check_asserts = on;

create temporary table wave10_fixture (
  team uuid default gen_random_uuid(),
  ev uuid default gen_random_uuid(),
  owner_id uuid default gen_random_uuid(),
  runner_id uuid default gen_random_uuid(),
  guest1 uuid default gen_random_uuid(),
  guest2 uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(),
  hall uuid default gen_random_uuid(),
  day1 date default '2099-12-29',
  day2 date default '2099-12-30',
  b1 uuid, b2 uuid,
  task_a uuid default gen_random_uuid(),
  task_b uuid default gen_random_uuid(),
  task_c uuid default gen_random_uuid(),
  demand_a uuid default gen_random_uuid(),
  shared_path text, note_a text, note_b text,
  other_booth text, other_actor text, other_target text, wrong_owner text, catalog_path text
) on commit drop;
insert into wave10_fixture default values;
grant select on wave10_fixture to authenticated;

create function pg_temp.login(who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', who::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', who, 'role', 'authenticated', 'is_anonymous', false
  )::text, true);
end $$;

do $setup$
declare
  f wave10_fixture;
  tpl uuid := gen_random_uuid();
  map1 uuid;
  map2 uuid;
  file_ jsonb := '{"format":"stallrun.map-template.v1","name":"Wave 10","numbering":{"format":"compact","numberWidth":2},
    "cells":[{"id":"cell-a","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0,"y":0,"width":0.1,"height":0.1}}]}';
begin
  select * into strict f from wave10_fixture;
  insert into auth.users(id, is_anonymous) values
    (f.owner_id, false), (f.runner_id, false), (f.guest1, false), (f.guest2, false);
  insert into public.teams(id, name, created_by) values (f.team, 'Wave 10 Team', f.owner_id);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (f.team, f.owner_id, 'owner', 'member', 'active', 'Owner'),
    (f.team, f.runner_id, 'member', 'member', 'active', 'Runner'),
    (f.team, f.guest1, 'member', 'event_guest', 'active', 'Day 1 guest'),
    (f.team, f.guest2, 'member', 'event_guest', 'active', 'Day 2 guest');
  insert into public.events(id, team_id, name, membership_mode, priority_mode, require_task_products)
    values (f.ev, f.team, 'Wave 10 Event', 'selected', 'five_tier', true);
  insert into public.event_members(team_id, event_id, user_id, role) values
    (f.team, f.ev, f.owner_id, 'owner'), (f.team, f.ev, f.runner_id, 'runner');
  insert into public.venues(id, team_id, name) values (f.venue, f.team, 'Wave 10 Venue');
  insert into public.halls(id, team_id, venue_id, name) values (f.hall, f.team, f.venue, 'East');

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.set_event_days(f.team, f.ev, array[f.day1, f.day2], 0);
  perform public.save_map_draft(f.team, null, tpl, 0, file_,
    jsonb_build_object('venueId', f.venue, 'venueName', 'Wave 10 Venue', 'hallId', f.hall, 'hallName', 'East'),
    null, gen_random_uuid());
  map1 := (public.apply_activity_map_copy_for_day(f.team, f.ev, f.hall, tpl, 1, 0, gen_random_uuid(), f.day1)->>'published_map_id')::uuid;
  map2 := (public.apply_activity_map_copy_for_day(f.team, f.ev, f.hall, tpl, 1, 0, gen_random_uuid(), f.day2)->>'published_map_id')::uuid;
  reset role;
  insert into private.event_day_members(team_id, event_id, user_id, day, active) values
    (f.team, f.ev, f.guest1, f.day1, true), (f.team, f.ev, f.guest2, f.day2, true);
  select id into strict f.b1 from public.event_booths where event_map_id = map1 and unit_suffix = 'a';
  select id into strict f.b2 from public.event_booths where event_map_id = map2 and unit_suffix = 'a';

  update wave10_fixture set b1 = f.b1, b2 = f.b2,
    shared_path = format('%s/%s/%s/%s/%s-%s.webp', f.team, f.ev, f.b1, f.task_a, f.owner_id, gen_random_uuid()),
    note_a = format('%s/%s/%s/%s/%s-%s.webp', f.team, f.ev, f.b1, f.task_a, f.owner_id, gen_random_uuid()),
    note_b = format('%s/%s/%s/%s/%s-%s.webp', f.team, f.ev, f.b1, f.task_b, f.owner_id, gen_random_uuid()),
    other_booth = format('%s/%s/%s/%s/%s-%s.webp', f.team, f.ev, f.b2, f.task_a, f.owner_id, gen_random_uuid()),
    other_actor = format('%s/%s/%s/%s/%s-%s.webp', f.team, f.ev, f.b1, f.task_a, f.runner_id, gen_random_uuid()),
    other_target = format('%s/%s/%s/%s/%s-%s.webp', f.team, f.ev, f.b1, gen_random_uuid(), f.owner_id, gen_random_uuid()),
    wrong_owner = format('%s/%s/%s/%s/%s-%s.webp', f.team, f.ev, f.b1, f.task_a, f.owner_id, gen_random_uuid()),
    catalog_path = format('%s/%s/%s/note/%s-%s.webp', f.team, f.ev, f.b1, f.owner_id, gen_random_uuid())
    returning * into strict f;

  -- Seed real registry rows even for the invalid paths, isolating each scope/ownership check.
  insert into private.media_objects(logical_bucket, logical_path, provider, storage_bucket, object_key,
    owner_id, team_id, event_id, mime_type, byte_size, status)
  select 'stallrun-demand-images', path, 's3', 'fixture-s3', 'obj/' || path,
    case when path in (f.other_actor, f.wrong_owner) then f.runner_id else f.owner_id end,
    f.team, f.ev, 'image/webp', 123, 'ready'
  from unnest(array[f.shared_path, f.note_a, f.note_b, f.other_booth, f.other_actor,
    f.other_target, f.wrong_owner, f.catalog_path]) u(path);
end $setup$;

create function pg_temp.item(task_id uuid, imgs jsonb default '[]') returns jsonb language sql as $$
  select jsonb_build_object('taskId', task_id, 'name', 'Book', 'quantity', 1,
    'referenceUnitPriceMinor', 500, 'maxUnitPriceMinor', null, 'images', imgs);
$$;

create function pg_temp.batch(f wave10_fixture) returns jsonb language sql as $$
  select jsonb_build_object(
    'boothId', f.b1, 'boothName', 'Studio', 'expectedBoothName', null,
    'boothNote', jsonb_build_object('text', 'Shared booth note', 'images', jsonb_build_array(f.catalog_path), 'version', null),
    'customers', jsonb_build_array(
      jsonb_build_object('customerName', 'Cust1', 'demandId', f.demand_a, 'items', jsonb_build_array(
        pg_temp.item(f.task_a, jsonb_build_array(f.shared_path)) || jsonb_build_object(
          'orderNote', jsonb_build_object('text', 'Note A', 'images', jsonb_build_array(f.note_a))))),
      jsonb_build_object('customerName', 'Cust2', 'items', jsonb_build_array(
        pg_temp.item(f.task_b, jsonb_build_array(f.shared_path)) || jsonb_build_object(
          'orderNote', jsonb_build_object('text', 'Note B', 'images', jsonb_build_array(f.note_b))))),
      jsonb_build_object('customerName', 'Cust3', 'demandId', null, 'items', jsonb_build_array(
        pg_temp.item(f.task_c, jsonb_build_array(f.shared_path)) || '{"orderNote":{"text":"Note C","images":[]}}'::jsonb))
    )
  );
$$;

-- Only swallow the expected SQLSTATE. Unexpected success fails outside the subtransaction.
create function pg_temp.reject_entry(f wave10_fixture, cmd jsonb, expected text, op uuid default gen_random_uuid())
returns void language plpgsql as $$
begin
  begin
    perform public.task_entry_add(f.team, f.ev, op, cmd);
  exception when others then
    if sqlstate <> expected then raise; end if;
    return;
  end;
  raise exception 'Expected task_entry_add to reject command with %', expected;
end $$;

create function pg_temp.assert_unchanged(f wave10_fixture) returns void language plpgsql as $$
begin
  assert not exists (select from private.demand_customers where team_id = f.team);
  assert not exists (select from private.customer_demands where team_id = f.team and event_id = f.ev);
  assert not exists (select from public.source_requests where team_id = f.team and event_id = f.ev);
  assert not exists (select from public.booth_tasks where team_id = f.team and event_id = f.ev);
  assert not exists (select from private.activity_booth_circles where team_id = f.team and event_id = f.ev);
  assert not exists (select from private.booth_task_notes where team_id = f.team and event_id = f.ev);
  assert not exists (select from public.operation_receipts where event_id = f.ev and command_type = 'task_entry_add');
  assert not exists (select from public.event_changes where event_id = f.ev and command_type = 'task_entry_add');
end $$;

-- 1. Legacy commands retain their operation ID, response shape and replay semantics.
savepoint legacy_entry;
do $$
declare
  f wave10_fixture;
  op uuid := gen_random_uuid();
  cmd jsonb;
  res jsonb;
begin
  select * into strict f from wave10_fixture;
  cmd := jsonb_build_object('boothId', f.b1, 'customerName', 'Legacy',
    'items', jsonb_build_array(pg_temp.item(f.task_a, jsonb_build_array(f.shared_path))));
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  res := public.task_entry_add(f.team, f.ev, op, cmd);
  assert res = jsonb_build_object('taskIds', array[f.task_a], 'revision', res->>'revision')
    and res->>'revision' is not null and not (res ? 'customerTaskIds');
  assert public.task_entry_add(f.team, f.ev, op, cmd) = res;
  perform pg_temp.reject_entry(f, cmd || '{"customerName":"Changed"}'::jsonb, '23505', op);
  reset role;
  assert exists (select from private.customer_demands where team_id = f.team and event_id = f.ev and id = op);
  assert (select count(*) = 1 from public.source_requests where event_id = f.ev and customer_demand_id = op);
end $$;
rollback to savepoint legacy_entry;

savepoint legacy_productless;
do $$
declare
  f wave10_fixture;
  op uuid := gen_random_uuid();
  cmd jsonb;
  res jsonb;
begin
  select * into strict f from wave10_fixture;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.update_event_preferences(f.team, f.ev, '{"requireTaskProducts":false}'::jsonb);
  cmd := jsonb_build_object('boothId', f.b1, 'customerName', 'Legacy', 'items', '[]'::jsonb,
    'orderNote', '{"text":"Legacy note","images":[]}'::jsonb);
  res := public.task_entry_add(f.team, f.ev, op, cmd);
  assert jsonb_array_length(res->'taskIds') = 1 and res ? 'revision' and not (res ? 'customerTaskIds');
  assert public.task_entry_add(f.team, f.ev, op, cmd) = res;
  reset role;
  assert exists (
    select from public.booth_tasks t join public.source_requests r on r.id = t.source_request_id
    where t.id = (res#>>'{taskIds,0}')::uuid and r.customer_demand_id = op
      and r.item_name = '' and r.quantity_requested = 1 and r.note = 'Legacy note' and t.field_order_note_images = '[]'
  );
end $$;
rollback to savepoint legacy_productless;

savepoint mixed_shapes;
do $$
declare f wave10_fixture; k text;
begin
  select * into strict f from wave10_fixture;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  foreach k in array array['customerName','customerId','anchorTaskId','items','priority','orderNote'] loop
    perform pg_temp.reject_entry(f, pg_temp.batch(f) || jsonb_build_object(k, null), '22023');
  end loop;
  reset role;
  perform pg_temp.assert_unchanged(f);
end $$;
rollback to savepoint mixed_shapes;

-- 2. Reuse the exact IDs of the success case before anything has been inserted.
-- A unique violation or stale booth note must not mask a rejected order note.
savepoint private_order_notes;
do $$
declare f wave10_fixture;
begin
  select * into strict f from wave10_fixture;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform pg_temp.reject_entry(f, jsonb_set(pg_temp.batch(f),
    '{customers,1,items,0,orderNote,images}', jsonb_build_array(f.note_a)), '23503');
  reset role;
  perform pg_temp.assert_unchanged(f);
end $$;
rollback to savepoint private_order_notes;

-- 3. The invalid priority fails after the booth edits and the first customer's inserts.
-- Duplicate IDs must also fail as input errors before hitting a unique constraint.
savepoint atomic_entry;
do $$
declare f wave10_fixture; cmd jsonb; bad jsonb;
begin
  select * into strict f from wave10_fixture;
  cmd := pg_temp.batch(f) #- '{customers,2}';
  foreach bad in array array[
    jsonb_set(cmd, '{customers,1,priority}', '"invalid"'),
    jsonb_set(cmd, '{customers,1,priority}', 'null'),
    jsonb_set(cmd, '{customers,1,items,0,taskId}', to_jsonb(f.task_a)),
    jsonb_set(cmd, '{customers,1,demandId}', to_jsonb(f.demand_a)),
    jsonb_set(cmd, '{customers,1,demandId}', '"invalid"'),
    jsonb_set(cmd, '{customers,1,items,0,taskId}', '"invalid"')
  ] loop
    set local role authenticated;
    perform pg_temp.login(f.owner_id);
    perform pg_temp.reject_entry(f, bad, '22023');
    reset role;
    perform pg_temp.assert_unchanged(f);
  end loop;
end $$;
rollback to savepoint atomic_entry;

-- 4. A batch only widens the task target, never the booth, owner or kind of upload.
savepoint invalid_product_images;
do $$
declare f wave10_fixture; path_ text; cmd jsonb;
begin
  select * into strict f from wave10_fixture;
  cmd := pg_temp.batch(f);
  set local role authenticated;
  perform pg_temp.login(f.runner_id);
  perform pg_temp.reject_entry(f, cmd, '42501');
  perform pg_temp.login(f.owner_id);
  foreach path_ in array array[f.other_booth, f.other_actor, f.wrong_owner, f.other_target, f.catalog_path] loop
    perform pg_temp.reject_entry(f, jsonb_set(cmd, '{customers,1,items,0,images}', jsonb_build_array(path_)), '23503');
  end loop;
  perform pg_temp.reject_entry(f, jsonb_set(cmd, '{customers,1,items,0,images}',
    jsonb_build_array(f.shared_path, f.shared_path)), '22023');
  reset role;
  perform pg_temp.assert_unchanged(f);
end $$;
rollback to savepoint invalid_product_images;

-- Check both read APIs for every principal, including an empty fallback list on denial.
create function pg_temp.assert_shared(f wave10_fixture, on_day1 boolean, on_day2 boolean)
returns void language plpgsql as $$
declare
  live boolean := on_day1 or on_day2;
  who uuid;
  permitted boolean;
  expected jsonb;
begin
  assert (select status = case when live then 'ready' else 'discarded' end
      and (discarded_at is null) = live
    from private.media_objects where logical_bucket = 'stallrun-demand-images' and logical_path = f.shared_path),
    'Unexpected shared product image lifecycle state';
  set local role authenticated;
  for who, permitted in values (f.owner_id, live), (f.guest1, on_day1), (f.guest2, on_day2) loop
    perform pg_temp.login(who);
    expected := jsonb_build_object('fallbackPaths', '[]'::jsonb, 'objects',
      case when permitted then jsonb_build_array(jsonb_build_object(
        'logical_path', f.shared_path, 'object_key', 'obj/' || f.shared_path, 'storage_bucket', 'fixture-s3'))
      else '[]'::jsonb end);
    assert public.media_authorize_reads('stallrun-demand-images', array[f.shared_path]) = expected,
      format('Unexpected shared S3 read for %s, expected access %s', who, permitted);
    assert private.field_demand_image_allowed(f.shared_path, false) = permitted,
      format('Unexpected shared Storage read for %s, expected access %s', who, permitted);
  end loop;
  reset role;
end $$;

-- Always use the latest task version for the next correction.
create function pg_temp.location_change(f wave10_fixture, task uuid, patch jsonb)
returns void language plpgsql as $$
declare res jsonb; ver text;
begin
  select version::text into strict ver from public.booth_tasks where id = task and archived_at is null;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  res := public.field_task_location_command(f.team, f.ev, gen_random_uuid(),
    patch || jsonb_build_object('items', jsonb_build_array(jsonb_build_object('taskId', task, 'version', ver))));
  reset role;
  assert res->>'updatedCount' = '1';
  assert (select version = ver::bigint + 1 and (archived_at is not null) = (patch->>'type' = 'remove')
    from public.booth_tasks where id = task);
end $$;

create function pg_temp.booth_edit(f wave10_fixture, booth uuid, task uuid, patch jsonb)
returns void language plpgsql as $$
declare res jsonb; ver text; rev text;
begin
  select version::text into strict ver from public.booth_tasks where id = task and archived_at is null;
  select last_revision::text into strict rev from public.events where id = f.ev;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  res := public.task_booth_edit(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', booth, 'expectedEventRevision', rev,
    'items', jsonb_build_array(jsonb_build_object('taskId', task, 'version', ver) || patch)));
  reset role;
  assert res->'taskIds' = jsonb_build_array(task);
end $$;

-- 2 and 5. Create the batch once and follow those same tasks through both edit APIs.
savepoint shared_entry;
do $$
declare
  f wave10_fixture;
  op uuid := gen_random_uuid();
  cmd jsonb;
  res jsonb;
  groups_ jsonb;
  expected_tasks uuid[];
  expected_notes text[];
begin
  select * into strict f from wave10_fixture;
  expected_tasks := array[f.task_a, f.task_b, f.task_c];
  expected_notes := array[f.note_a, f.note_b, null];
  cmd := pg_temp.batch(f);
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  res := public.task_entry_add(f.team, f.ev, op, cmd);
  assert res->'taskIds' = to_jsonb(expected_tasks) and jsonb_typeof(res->'revision') = 'string';
  groups_ := res->'customerTaskIds';
  assert jsonb_array_length(groups_) = 3 and groups_#>>'{0,demandId}' = f.demand_a::text;
  assert (select count(distinct (x->>'customerId')::uuid) = 3 and count(distinct (x->>'demandId')::uuid) = 3
    from jsonb_array_elements(groups_) x);
  assert public.task_entry_add(f.team, f.ev, op, cmd) = res;
  perform pg_temp.reject_entry(f, jsonb_set(cmd, '{customers,1,customerName}', '"Changed"'), '23505', op);
  reset role;

  assert (select count(*) = 3 from private.customer_demands where event_id = f.ev);
  assert (select count(*) = 3 from public.source_requests where event_id = f.ev);
  assert (select count(*) = 3 from public.booth_tasks where event_id = f.ev);
  assert (select count(*) = 1 from public.operation_receipts where event_id = f.ev and op_id = op and response = res);
  assert (select count(*) = 1 from public.event_changes where event_id = f.ev and op_id = op
    and revision::text = res->>'revision' and jsonb_array_length(changes) = 6);
  assert (select booth_name = 'Studio' from private.activity_booth_circles where event_booth_id = f.b1);
  assert (select note = 'Shared booth note' and version = 1 and image_paths = jsonb_build_array(f.catalog_path)
    from private.booth_task_notes where event_booth_id = f.b1);
  for i in 1..3 loop
    assert groups_->(i-1)->'taskIds' = jsonb_build_array(expected_tasks[i]);
    assert exists (
      select from public.booth_tasks t
      join public.source_requests r on r.id = t.source_request_id
      join private.customer_demands d on d.id = r.customer_demand_id and d.customer_id = r.customer_id
      join private.demand_customers c on c.id = d.customer_id
      where t.id = expected_tasks[i] and t.event_id = f.ev and t.event_booth_id = f.b1
        and d.id::text = groups_->(i-1)->>'demandId' and c.id::text = groups_->(i-1)->>'customerId'
        and c.display_name = 'Cust' || i and r.note = 'Note ' || chr(64+i)
        and t.field_product_images is null and t.field_request_images = jsonb_build_array(f.shared_path)
        and t.field_order_note_images = case when i = 3 then '[]'::jsonb else jsonb_build_array(expected_notes[i]) end
    ), format('Unexpected task, note or demand mapping for customer %s', i);
  end loop;
  perform pg_temp.assert_shared(f, true, false);

  perform pg_temp.location_change(f, f.task_a, '{"type":"remove"}');
  perform pg_temp.assert_shared(f, true, false);
  assert (select status = 'discarded' and discarded_at is not null from private.media_objects where logical_path = f.note_a);
  assert (select status = 'ready' from private.media_objects where logical_path = f.note_b);

  perform pg_temp.booth_edit(f, f.b1, f.task_b,
    jsonb_build_object('itemName', 'Book B', 'productImages', jsonb_build_array(f.shared_path)));
  assert exists (
    select from public.booth_tasks t join private.task_booth_effective_requests r on r.id = t.source_request_id
    where t.id = f.task_b and r.item_name = 'Book B' and t.field_product_images = jsonb_build_array(f.shared_path)
  );
  perform pg_temp.location_change(f, f.task_b,
    jsonb_build_object('type', 'edit', 'productImages', jsonb_build_array(f.shared_path)));
  assert (select field_product_images = jsonb_build_array(f.shared_path) from public.booth_tasks where id = f.task_b);

  perform pg_temp.location_change(f, f.task_c,
    jsonb_build_object('type', 'relocate', 'targetDay', f.day2, 'targetBoothId', f.b2));
  assert (select event_day = f.day2 and booth_group_id = f.b2 from private.field_task_locations where task_id = f.task_c);
  -- Day 1 now requires the explicit product branch, Day 2 the request fallback.
  perform pg_temp.assert_shared(f, true, true);
  perform pg_temp.location_change(f, f.task_b, '{"type":"remove"}');
  perform pg_temp.assert_shared(f, false, true);
end $$;

savepoint archive_last;
do $$
declare f wave10_fixture;
begin
  select * into strict f from wave10_fixture;
  perform pg_temp.location_change(f, f.task_c, '{"type":"remove"}');
  perform pg_temp.assert_shared(f, false, false);
  assert (select status = 'ready' from private.media_objects where logical_path = f.catalog_path);
end $$;
rollback to savepoint archive_last;

savepoint clear_last;
do $$
declare f wave10_fixture;
begin
  select * into strict f from wave10_fixture;
  perform pg_temp.assert_shared(f, false, true);
  perform pg_temp.booth_edit(f, f.b2, f.task_c, '{"productImages":[]}');
  assert (select archived_at is null and field_product_images = '[]'::jsonb
      and field_request_images = jsonb_build_array(f.shared_path)
    from public.booth_tasks where id = f.task_c);
  perform pg_temp.assert_shared(f, false, false);
end $$;
rollback to savepoint clear_last;
rollback to savepoint shared_entry;

-- A forward upload reference is valid. Equal names reuse the customer, not
-- the demand. Sync only the booth note, never the product or order notes.
savepoint forward_reference;
do $$
declare
  f wave10_fixture;
  cmd jsonb;
  res jsonb;
  cust uuid;
  anchored jsonb;
begin
  select * into strict f from wave10_fixture;
  cmd := pg_temp.batch(f);
  cmd := cmd || jsonb_build_object('syncBoothToEventDays', array[f.day2], 'customers', jsonb_build_array(
    (cmd#>'{customers,1}') || '{"customerName":"Cust1","customerId":null,"anchorTaskId":null}'::jsonb,
    cmd#>'{customers,0}'));
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  res := public.task_entry_add(f.team, f.ev, gen_random_uuid(), cmd);
  assert res->'taskIds' = jsonb_build_array(f.task_b, f.task_a);
  assert res->'syncedDays' = jsonb_build_array(f.day2) and res->'skippedSyncDays' = '[]'::jsonb;
  cust := (res#>>'{customerTaskIds,0,customerId}')::uuid;
  assert res#>>'{customerTaskIds,1,customerId}' = cust::text
    and res#>>'{customerTaskIds,0,demandId}' <> res#>>'{customerTaskIds,1,demandId}';
  anchored := jsonb_build_object('boothId', f.b1, 'customers', jsonb_build_array(
    jsonb_build_object('customerName', 'Cust1', 'customerId', cust, 'anchorTaskId', f.task_a,
      'items', jsonb_build_array(pg_temp.item(f.task_c)))));
  perform pg_temp.reject_entry(f, jsonb_set(anchored, '{customers,0,anchorTaskId}', to_jsonb(gen_random_uuid())), 'PT409');
  res := public.task_entry_add(f.team, f.ev, gen_random_uuid(), anchored);
  assert res#>>'{customerTaskIds,0,customerId}' = cust::text;
  perform pg_temp.login(f.guest2);
  assert private.field_demand_image_allowed(f.catalog_path, false);
  assert public.media_authorize_reads('stallrun-demand-images',
    array[f.shared_path, f.note_a, f.note_b, f.catalog_path]) = jsonb_build_object(
      'objects', jsonb_build_array(jsonb_build_object('logical_path', f.catalog_path,
        'object_key', 'obj/' || f.catalog_path, 'storage_bucket', 'fixture-s3')), 'fallbackPaths', '[]'::jsonb);
  reset role;
  assert (select version = 1 and image_paths = jsonb_build_array(f.catalog_path)
    from private.booth_task_notes where event_booth_id = f.b2);
end $$;
rollback to savepoint forward_reference;

-- 6. Both forms of productless entry inherit the customer note. Only an explicit
-- task can already have an uploaded order note image.
savepoint productless_batch;
do $$
declare
  f wave10_fixture;
  cmd jsonb;
  res jsonb;
  op uuid := gen_random_uuid();
  generated_task uuid;
begin
  select * into strict f from wave10_fixture;
  cmd := jsonb_build_object('boothId', f.b1, 'customers', jsonb_build_array(
    jsonb_build_object('customerName', 'Cust1', 'priority', 'high', 'items', '[]'::jsonb,
      'orderNote', '{"text":"Cust1 productless note","images":[]}'::jsonb),
    jsonb_build_object('customerName', 'Cust2', 'priority', 'low',
      'items', jsonb_build_array(jsonb_build_object('taskId', f.task_b, 'name', '', 'quantity', 1,
        'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb)),
      'orderNote', jsonb_build_object('text', 'Cust2 note with img', 'images', jsonb_build_array(f.note_b)))
  ));
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform pg_temp.reject_entry(f, jsonb_set(cmd, '{customers,1,items,0,name}', '"Book"'), '22023');
  perform public.update_event_preferences(f.team, f.ev, '{"requireTaskProducts":false}'::jsonb);
  res := public.task_entry_add(f.team, f.ev, op, cmd);
  assert public.task_entry_add(f.team, f.ev, op, cmd) = res;
  reset role;
  generated_task := (res#>>'{taskIds,0}')::uuid;
  assert generated_task <> f.task_b and res->'taskIds' = jsonb_build_array(generated_task, f.task_b);
  assert res#>'{customerTaskIds,0,taskIds}' = jsonb_build_array(generated_task)
    and res#>'{customerTaskIds,1,taskIds}' = jsonb_build_array(f.task_b);
  assert (select count(*) = 2
    from public.booth_tasks t
    join public.source_requests r on r.id = t.source_request_id
    join private.customer_demands d on d.id = r.customer_demand_id
    where t.event_id = f.ev and r.item_name = '' and r.quantity_requested = 1 and d.priority = r.priority
      and r.reference_unit_price_minor is null and r.max_unit_price_minor is null
      and ((t.id = generated_task and r.priority = 'high' and r.note = 'Cust1 productless note'
            and t.field_order_note_images = '[]'::jsonb)
        or (t.id = f.task_b and r.priority = 'low' and r.note = 'Cust2 note with img'
            and t.field_order_note_images = jsonb_build_array(f.note_b)))
  ), 'Productless customers must keep independent priorities and notes';
end $$;
rollback to savepoint productless_batch;

-- 7. Every large batch below uses distinct valid UUIDs, so duplicate detection
-- cannot accidentally make an ineffective size limit look correct.
savepoint batch_limits;
do $$
declare
  f wave10_fixture;
  base jsonb;
  customers jsonb;
  extra jsonb;
  res jsonb;
begin
  select * into strict f from wave10_fixture;
  base := jsonb_build_object('boothId', f.b1);
  select jsonb_agg(jsonb_build_object('customerName', 'Cust' || n, 'items', items) order by n)
  into customers from (
    select (i - 1) / 50 as n, jsonb_agg(pg_temp.item(gen_random_uuid()) order by i) as items
    from generate_series(1, 100) i group by (i - 1) / 50
  ) batches;
  extra := jsonb_build_object('customerName', 'Extra', 'items', jsonb_build_array(pg_temp.item(gen_random_uuid())));
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform pg_temp.reject_entry(f, base || '{"customers":[]}'::jsonb, '22023');
  perform pg_temp.reject_entry(f, base || '{"customers":null}'::jsonb, '22023');
  perform pg_temp.reject_entry(f, base || jsonb_build_object('customers', customers || extra), '22023');
  perform pg_temp.reject_entry(f, base || jsonb_build_object('customers',
    jsonb_build_array(jsonb_set(customers->0, '{items}', (customers#>'{0,items}') || (extra->'items')))), '22023');
  perform pg_temp.reject_entry(f, base || jsonb_build_object('customers', (
    select jsonb_agg(jsonb_build_object('customerName', 'Cust' || i, 'items', jsonb_build_array(pg_temp.item(gen_random_uuid()))))
    from generate_series(1, 51) i)), '22023');
  perform public.update_event_preferences(f.team, f.ev, '{"requireTaskProducts":false}'::jsonb);
  perform pg_temp.reject_entry(f, base || jsonb_build_object('customers',
    customers || '{"customerName":"Extra","items":[]}'::jsonb), '22023');
  res := public.task_entry_add(f.team, f.ev, gen_random_uuid(), base || jsonb_build_object('customers', customers));
  assert jsonb_array_length(res->'taskIds') = 100
    and jsonb_array_length(res#>'{customerTaskIds,0,taskIds}') = 50
    and jsonb_array_length(res#>'{customerTaskIds,1,taskIds}') = 50;
  reset role;
end $$;
rollback to savepoint batch_limits;

select 'v060_multi_customer_task_entry_verified' as verification;
rollback;
