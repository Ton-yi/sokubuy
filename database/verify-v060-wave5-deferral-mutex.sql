begin;
set local plpgsql.check_asserts = on;

create temporary table fixture (
  team uuid default gen_random_uuid(),
  ev uuid default gen_random_uuid(),
  owner_id uuid default gen_random_uuid(),
  lead_id uuid default gen_random_uuid(),
  runner_a uuid default gen_random_uuid(),
  runner_b uuid default gen_random_uuid(),
  outsider uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(),
  hall uuid default gen_random_uuid(),
  day date default '2099-08-15',
  booth_a uuid,
  task_a uuid,
  booth_b uuid,
  task_b uuid,
  booth_c uuid,
  task_c uuid
) on commit drop;
insert into fixture default values;
grant select on fixture to authenticated;

create function pg_temp.login(who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', who::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', who, 'role', 'authenticated', 'is_anonymous', false)::text, true);
end $$;

do $setup$
declare
  f fixture;
  draft uuid := gen_random_uuid();
  map_id uuid;
  map_file jsonb;
begin
  select * into strict f from fixture;
  insert into auth.users(id) values (f.owner_id), (f.lead_id), (f.runner_a), (f.runner_b), (f.outsider);
  insert into public.teams(id, name, created_by) values (f.team, 'Wave5 Mutex Verification', f.owner_id);
  insert into public.team_members(team_id, user_id, role, display_name) values
    (f.team, f.owner_id, 'owner', 'Owner'),
    (f.team, f.lead_id, 'member', 'Lead'),
    (f.team, f.runner_a, 'member', 'Runner A'),
    (f.team, f.runner_b, 'member', 'Runner B');
  insert into public.events(team_id, id, name, membership_mode) values (f.team, f.ev, 'Wave5 Event', 'selected');
  insert into public.event_members(team_id, event_id, user_id, role) values
    (f.team, f.ev, f.owner_id, 'owner'),
    (f.team, f.ev, f.lead_id, 'lead'),
    (f.team, f.ev, f.runner_a, 'runner'),
    (f.team, f.ev, f.runner_b, 'runner');
  insert into public.venues(team_id, id, name) values (f.team, f.venue, 'Venue');
  insert into public.halls(team_id, id, venue_id, name) values (f.team, f.hall, f.venue, 'Hall');

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.set_event_days(f.team, f.ev, array[f.day], 0);
  perform public.update_event_preferences(f.team, f.ev, '{"dualDeferralEnabled":true}');
  select jsonb_build_object(
    'format', 'stallrun.map-template.v1',
    'name', 'Wave5 Mutex Map',
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2),
    'cells', jsonb_agg(jsonb_build_object(
      'id', 'cell-' || i,
      'prefix', 'A',
      'number', i + 1,
      'split', 'double',
      'splitDirection', 'vertical',
      'geometry', jsonb_build_object('x', i * 0.1, 'y', 0.1, 'width', 0.08, 'height', 0.08)
    ) order by i)
  ) into map_file from generate_series(0, 4) i;
  perform public.save_map_draft(f.team, null, draft, 0, map_file, jsonb_build_object(
    'venueId', f.venue, 'venueName', 'Venue', 'hallId', f.hall, 'hallName', 'Hall'
  ), null, gen_random_uuid());
  map_id := (public.apply_activity_map_copy_for_day(f.team, f.ev, f.hall, draft, 1, 0, gen_random_uuid(), f.day)->>'published_map_id')::uuid;
  reset role;

  select id into strict f.booth_a from public.event_booths where event_map_id = map_id and cell_key = 'cell-0' and unit_suffix = 'a';
  select id into strict f.booth_b from public.event_booths where event_map_id = map_id and cell_key = 'cell-1' and unit_suffix = 'a';
  select id into strict f.booth_c from public.event_booths where event_map_id = map_id and cell_key = 'cell-2' and unit_suffix = 'a';

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  f.task_a := (public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'add', 'boothId', f.booth_a, 'itemName', 'Item A', 'customerName', 'Cust', 'quantity', 1, 'unitPriceMinor', 500, 'note', ''
  ))->>'taskId')::uuid;
  f.task_b := (public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'add', 'boothId', f.booth_b, 'itemName', 'Item B', 'customerName', 'Cust', 'quantity', 1, 'unitPriceMinor', 600, 'note', ''
  ))->>'taskId')::uuid;
  f.task_c := (public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'add', 'boothId', f.booth_c, 'itemName', 'Item C', 'customerName', 'Cust', 'quantity', 1, 'unitPriceMinor', 700, 'note', ''
  ))->>'taskId')::uuid;
  reset role;

  update fixture set
    booth_a = f.booth_a, task_a = f.task_a,
    booth_b = f.booth_b, task_b = f.task_b,
    booth_c = f.booth_c, task_c = f.task_c;
end $setup$;

create function pg_temp.save_deferral(
  f fixture,
  p_booth uuid,
  p_task uuid,
  p_extra jsonb default '{}'::jsonb,
  p_op_id uuid default gen_random_uuid()
) returns jsonb language sql as $$
  select public.write_field_booth_deferral(
    f.team,
    f.ev,
    p_op_id,
    jsonb_build_object(
      'kind', 'save',
      'boothId', p_booth,
      'taskId', p_task,
      'eventDay', f.day,
      'dueAt', (f.day + time '11:00') at time zone 'Asia/Tokyo',
      'leadMinutes', 5,
      'messageTemplate', '{booth}',
      'audience', jsonb_build_object('kind', 'self')
    ) || p_extra
  )
$$;

-- case 1: bidirectional reassignment strictly enforces one active queue per booth
savepoint case_bidirectional;
do $mutex_bidirectional$
declare
  f fixture;
  r jsonb;
  v_general_rev bigint;
  v_signing_rev bigint;
  v_general_id uuid;
  v_signing_id uuid;
  v_reopened_rev bigint;
begin
  select * into strict f from fixture;
  set local role authenticated;
  perform pg_temp.login(f.runner_a);

  -- 1) Save Booth A into general
  r := pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"general","signingNote":"first-gen"}');
  assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text);
  assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'general');
  v_general_rev := (r#>>'{rows,0,revision}')::bigint;
  v_general_id := (r#>>'{rows,0,deferralId}')::uuid;

  -- 2) Save Booth A into signing -> general MUST be auto-cancelled in the same transaction
  r := pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"signing","signingNote":"moved-to-sign"}');
  assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text),
    'Expected strictly 1 active row for booth_a after moving general -> signing';
  assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'signing');
  assert (select count(*) = 0 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'general');
  assert exists (
    select 1 from jsonb_array_elements(r->'outcomes') o
    where o->>'boothId' = f.booth_a::text and o->>'deferralKind' = 'general' and o->>'resolution' = 'cancelled'
  ), 'Expected general slot to be recorded as cancelled outcome';
  v_signing_rev := (
    select (x->>'revision')::bigint from jsonb_array_elements(r->'rows') x
    where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'signing'
  );
  v_signing_id := (
    select (x->>'deferralId')::uuid from jsonb_array_elements(r->'rows') x
    where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'signing'
  );
  assert v_general_id <> v_signing_id;

  reset role;
  assert (
    select resolution = 'cancelled' and resolved_at is not null and revision = v_general_rev + 1
    from public.field_booth_deferrals
    where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_a, 'general')
  ), 'Expected general row to have cancelled resolution, resolved_at, and revision + 1';

  -- 3) Move Booth A BACK from signing -> general -> signing MUST be auto-cancelled & general revision increases monotonically
  set local role authenticated;
  perform pg_temp.login(f.runner_a);
  r := pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"general","signingNote":"back-to-gen"}');
  assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text),
    'Expected strictly 1 active row for booth_a after moving signing -> general';
  assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'general');
  assert exists (
    select 1 from jsonb_array_elements(r->'outcomes') o
    where o->>'boothId' = f.booth_a::text and o->>'deferralKind' = 'signing' and o->>'resolution' = 'cancelled'
  ), 'Expected signing slot to be recorded as cancelled outcome';
  v_reopened_rev := (
    select (x->>'revision')::bigint from jsonb_array_elements(r->'rows') x
    where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'general'
  );
  assert v_reopened_rev > v_general_rev + 1, 'Expected reopened general slot revision to increase monotonically';

  reset role;
  assert (
    select resolution = 'cancelled' and resolved_at is not null and revision = v_signing_rev + 1
    from public.field_booth_deferrals
    where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_a, 'signing')
  ), 'Expected signing row to have cancelled resolution, resolved_at, and revision + 1';
end $mutex_bidirectional$;
rollback to savepoint case_bidirectional;
release savepoint case_bidirectional;

-- case 2: distinct booths remain isolated across general and signing queues
savepoint case_multi_booth;
do $multi_booth_isolation$
declare
  f fixture;
  r jsonb;
begin
  select * into strict f from fixture;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);

  perform pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"general"}');
  r := pg_temp.save_deferral(f, f.booth_b, f.task_b, '{"deferralKind":"signing"}');
  assert jsonb_array_length(r->'rows') = 2, 'Two different booths should coexist in general and signing';
  assert exists (select 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'general');
  assert exists (select 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_b::text and x->>'deferralKind' = 'signing');
  reset role;
end $multi_booth_isolation$;
rollback to savepoint case_multi_booth;
release savepoint case_multi_booth;

-- case 3: legacy field_deferrals row is also cancelled when booth moves into signing
savepoint case_legacy;
do $legacy_mutex$
declare
  f fixture;
  r jsonb;
begin
  select * into strict f from fixture;
  insert into public.field_deferrals(
    team_id, event_id, task_id, recipient_id, due_at, lead_minutes, message_template, signing_note, audience_kind
  ) values (
    f.team, f.ev, f.task_c, f.runner_a, (f.day + time '11:00') at time zone 'Asia/Tokyo', 5, '{booth}', 'legacy-note', 'self'
  );

  set local role authenticated;
  perform pg_temp.login(f.runner_a);
  r := pg_temp.save_deferral(f, f.booth_c, f.task_c, '{"deferralKind":"signing","signingNote":"from-legacy"}');
  assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_c::text),
    'Legacy general deferral must be auto-cancelled when booth moves to signing';
  assert (select count(*) = 1 from jsonb_array_elements(r->'rows') x where x->>'boothId' = f.booth_c::text and x->>'deferralKind' = 'signing');
  reset role;
  assert (select removed_at is not null from public.field_deferrals where task_id = f.task_c);
  assert exists (select 1 from private.field_deferral_outcomes where task_id = f.task_c and resolution = 'cancelled');
end $legacy_mutex$;
rollback to savepoint case_legacy;
release savepoint case_legacy;

-- case 4: permission boundaries on cross-slot reassignment + unauthorized actor + replay idempotency
savepoint case_perms;
do $permissions_and_idempotency$
declare
  f fixture;
  r1 jsonb;
  r2 jsonb;
  op_move uuid := gen_random_uuid();
  cmd_move jsonb;
  v_rev_before bigint;
begin
  select * into strict f from fixture;

  -- Runner A creates general deferral on booth_a
  set local role authenticated;
  perform pg_temp.login(f.runner_a);
  perform pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"general"}');

  -- Runner B (non-manager) MUST NOT cancel/hijack Runner A's active general deferral via signing slot
  perform pg_temp.login(f.runner_b);
  begin
    perform pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"signing"}');
    raise exception 'Runner B should not be allowed to reassign Runner A active deferral';
  exception when sqlstate '42501' then null;
  end;

  -- Outsider MUST be rejected with 42501
  perform pg_temp.login(f.outsider);
  begin
    perform pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"signing"}');
    raise exception 'Outsider should not be allowed to write deferrals';
  exception when sqlstate '42501' then null;
  end;

  -- Lead (canManage = true) CAN reassign Runner A's active deferral from general -> signing
  perform pg_temp.login(f.lead_id);
  cmd_move := jsonb_build_object(
    'kind', 'save',
    'deferralKind', 'signing',
    'boothId', f.booth_a,
    'taskId', f.task_a,
    'eventDay', f.day,
    'dueAt', (f.day + time '12:00') at time zone 'Asia/Tokyo',
    'leadMinutes', 5,
    'messageTemplate', '{booth}',
    'signingNote', 'lead-reassigned',
    'audience', jsonb_build_object('kind', 'all')
  );
  r1 := public.write_field_booth_deferral(f.team, f.ev, op_move, cmd_move);
  assert (select count(*) = 1 from jsonb_array_elements(r1->'rows') x where x->>'boothId' = f.booth_a::text and x->>'deferralKind' = 'signing');

  reset role;
  select revision into strict v_rev_before from public.field_booth_deferrals
    where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_a, 'signing');

  -- Replay with identical op_id + command MUST be idempotent (no revision bump, same rows)
  set local role authenticated;
  perform pg_temp.login(f.lead_id);
  r2 := public.write_field_booth_deferral(f.team, f.ev, op_move, cmd_move);
  assert r2->'rows' = r1->'rows';
  reset role;
  assert (
    select revision = v_rev_before from public.field_booth_deferrals
    where (team_id, event_id, booth_id, deferral_kind) = (f.team, f.ev, f.booth_a, 'signing')
  ), 'Idempotent replay must not increment revision';

  -- Reusing the same op_id with a different command MUST raise 22023
  set local role authenticated;
  perform pg_temp.login(f.lead_id);
  begin
    perform public.write_field_booth_deferral(f.team, f.ev, op_move, cmd_move || '{"signingNote":"tampered"}');
    raise exception 'Reusing op_id with a different command must fail';
  exception when sqlstate '22023' then null;
  end;
  reset role;
end $permissions_and_idempotency$;
rollback to savepoint case_perms;
release savepoint case_perms;

-- case 5: partial unique index enforces single active queue at the storage layer
savepoint case_unique_index;
do $partial_unique_index$
declare
  f fixture;
begin
  select * into strict f from fixture;
  assert exists (
    select 1 from pg_indexes
    where schemaname = 'public'
      and tablename = 'field_booth_deferrals'
      and indexname = 'field_booth_deferrals_one_active_per_booth'
  ), 'Expected partial unique index field_booth_deferrals_one_active_per_booth';

  insert into public.field_booth_deferrals(
    team_id, event_id, booth_id, deferral_kind, event_day, hall_id, booth_code, recipient_id,
    due_at, lead_minutes, message_template, signing_note, audience_kind
  ) values (
    f.team, f.ev, f.booth_b, 'general', f.day, f.hall, 'A-02a', f.owner_id,
    (f.day + time '11:00') at time zone 'Asia/Tokyo', 5, '{booth}', '', 'self'
  );

  begin
    insert into public.field_booth_deferrals(
      team_id, event_id, booth_id, deferral_kind, event_day, hall_id, booth_code, recipient_id,
      due_at, lead_minutes, message_template, signing_note, audience_kind
    ) values (
      f.team, f.ev, f.booth_b, 'signing', f.day, f.hall, 'A-02a', f.owner_id,
      (f.day + time '11:30') at time zone 'Asia/Tokyo', 5, '{booth}', '', 'self'
    );
    raise exception 'Partial unique index must reject two concurrent active slots for the same booth';
  exception when unique_violation then null;
  end;
end $partial_unique_index$;
rollback to savepoint case_unique_index;
release savepoint case_unique_index;

-- case 6: the task-based writer must respect ownership and replace the signing queue
savepoint case_legacy_save;
do $legacy_save$
declare
  f fixture;
  cmd jsonb;
  op uuid := gen_random_uuid();
  r jsonb;
begin
  select * into strict f from fixture;
  cmd := jsonb_build_object(
    'kind', 'save', 'taskId', f.task_a,
    'dueAt', (f.day + time '12:00') at time zone 'Asia/Tokyo',
    'leadMinutes', 5, 'messageTemplate', '{booth}', 'audience', jsonb_build_object('kind', 'self')
  );
  set local role authenticated;
  perform pg_temp.login(f.runner_a);
  perform pg_temp.save_deferral(f, f.booth_a, f.task_a, '{"deferralKind":"signing"}');

  perform pg_temp.login(f.runner_b);
  begin
    perform public.write_field_deferral(f.team, f.ev, gen_random_uuid(), cmd);
    raise exception 'Legacy save must not take over another runner''s signing reminder';
  exception when sqlstate '42501' then
    assert sqlerrm = 'Follow-up belongs to another participant.';
  end;
  reset role;
  assert exists (select from public.field_booth_deferrals
    where booth_id = f.booth_a and deferral_kind = 'signing' and resolution is null and revision = 1);
  assert not exists (select from public.field_deferrals where task_id = f.task_a);

  set local role authenticated;
  perform pg_temp.login(f.runner_a);
  perform public.write_field_deferral(f.team, f.ev, op, cmd);
  perform public.write_field_deferral(f.team, f.ev, op, cmd);
  r := public.get_field_booth_deferrals(f.team, f.ev);
  assert jsonb_array_length(r->'rows') = 1 and r#>>'{rows,0,boothId}' = f.booth_a::text
    and r#>>'{rows,0,deferralKind}' = 'general' and (r#>>'{rows,0,legacy}')::boolean;
  assert exists (select from jsonb_array_elements(r->'outcomes') o
    where o->>'boothId' = f.booth_a::text and o->>'deferralKind' = 'signing' and o->>'resolution' = 'cancelled');
  reset role;
  assert exists (select from public.field_booth_deferrals where booth_id = f.booth_a and deferral_kind = 'signing'
    and resolution = 'cancelled' and resolved_at is not null and revision = 2);
  assert exists (select from public.field_deferrals where task_id = f.task_a and removed_at is null and revision = 1);
end $legacy_save$;
rollback to savepoint case_legacy_save;
release savepoint case_legacy_save;

select 'v060_wave5_deferral_mutex_verified' as verification;
rollback;
