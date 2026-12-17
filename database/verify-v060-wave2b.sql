begin;
set local lock_timeout = '5s';
set local plpgsql.check_asserts = on;

create temporary table wave2b_fixture (
  team uuid default gen_random_uuid(),
  ev uuid default gen_random_uuid(),
  owner_id uuid default gen_random_uuid(),
  runner_id uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(),
  east uuid default gen_random_uuid(),
  day1 date default '2099-12-29',
  day2 date default '2099-12-30'
) on commit drop;
insert into wave2b_fixture default values;

create temporary table wave2b_booths (
  label text primary key,
  map_id uuid not null,
  booth_id uuid not null
) on commit drop;

grant select on wave2b_fixture, wave2b_booths to authenticated;

create function pg_temp.login(who uuid, anonymous boolean default false) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(who::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', who,
    'role', case when who is null then 'anon' else 'authenticated' end,
    'is_anonymous', anonymous
  )::text, true);
end $$;

do $setup$
declare
  f wave2b_fixture;
  tpl uuid := gen_random_uuid();
  map1 uuid;
  map2 uuid;
  b_ record;
  cells jsonb;
  file_ jsonb;
begin
  select * into strict f from wave2b_fixture;
  insert into auth.users(id, is_anonymous) values
    (f.owner_id, false),
    (f.runner_id, false);

  insert into public.teams(id, name, created_by) values
    (f.team, 'Wave 2-B Team', f.owner_id);

  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (f.team, f.owner_id, 'owner', 'member', 'active', 'Owner'),
    (f.team, f.runner_id, 'member', 'member', 'active', 'Runner');

  insert into public.events(id, team_id, name, membership_mode) values
    (f.ev, f.team, 'Wave 2-B Comiket', 'selected');

  insert into public.event_members(team_id, event_id, user_id, role) values
    (f.team, f.ev, f.owner_id, 'owner'),
    (f.team, f.ev, f.runner_id, 'runner');

  insert into public.venues(id, team_id, name) values
    (f.venue, f.team, 'Big Sight');

  insert into public.halls(id, team_id, venue_id, name) values
    (f.east, f.team, f.venue, '東4');

  select jsonb_agg(jsonb_build_object(
    'id', 'cell-' || i,
    'prefix', 'A',
    'number', i,
    'split', 'single',
    'geometry', jsonb_build_object('x', (i - 1) * 0.08, 'y', 0.1, 'width', 0.07, 'height', 0.07)
  ) order by i)
  into strict cells
  from generate_series(1, 10) i;

  file_ := jsonb_build_object(
    'format', 'stallrun.map-template.v1',
    'name', 'Wave2B East',
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2),
    'cells', cells
  );

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.set_event_days(f.team, f.ev, array[f.day1, f.day2], 0);
  perform public.save_map_draft(f.team, null, tpl, 0, file_,
    jsonb_build_object('venueId', f.venue, 'venueName', 'Big Sight', 'hallId', f.east, 'hallName', '東4'),
    null, gen_random_uuid());
  map1 := (public.apply_activity_map_copy_for_day(f.team, f.ev, f.east, tpl, 1, 0, gen_random_uuid(), f.day1)->>'published_map_id')::uuid;
  map2 := (public.apply_activity_map_copy_for_day(f.team, f.ev, f.east, tpl, 1, 0, gen_random_uuid(), f.day2)->>'published_map_id')::uuid;
  reset role;

  for b_ in select id, normalized_booth_code from public.event_booths where event_map_id = map1 loop
    insert into wave2b_booths(label, map_id, booth_id) values ('d1:' || b_.normalized_booth_code, map1, b_.id);
  end loop;
  for b_ in select id, normalized_booth_code from public.event_booths where event_map_id = map2 loop
    insert into wave2b_booths(label, map_id, booth_id) values ('d2:' || b_.normalized_booth_code, map2, b_.id);
  end loop;
end $setup$;

-- case: price zero is stored distinctly from null across entry, edit, temporary add, purchase, reconciliation, settlement, and portal
savepoint wave2b_case_1;
do $$
declare
  f wave2b_fixture;
  b1 uuid;
  b2 uuid;
  free_task uuid := gen_random_uuid();
  unpriced_task uuid := gen_random_uuid();
  cust_a uuid;
  temp_zero uuid;
  temp_null uuid;
  ev_rev text;
  task_ver text;
  snap jsonb;
  report jsonb;
  line jsonb;
  portal_link jsonb;
  portal_snap jsonb;
  portal_task jsonb;
  freeze_blocked boolean := false;
begin
  select * into strict f from wave2b_fixture;
  select booth_id into strict b1 from wave2b_booths where label = 'd1:A-01';
  select booth_id into strict b2 from wave2b_booths where label = 'd1:A-02';

  set local role authenticated;
  perform pg_temp.login(f.owner_id);

  -- 1. Entry with explicit 0 vs null
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b1,
    'boothName', '无料社团',
    'customerName', '顾客甲',
    'items', jsonb_build_array(
      jsonb_build_object(
        'taskId', free_task, 'name', '无料折页', 'quantity', 2,
        'referenceUnitPriceMinor', 0, 'maxUnitPriceMinor', 0, 'images', '[]'::jsonb
      ),
      jsonb_build_object(
        'taskId', unpriced_task, 'name', '待补价画册', 'quantity', 1,
        'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb
      )
    )
  ));

  -- 2. Booth edit toggles null -> 0 -> null without losing 0 distinction
  select last_revision::text into strict ev_rev from public.events where id = f.ev;
  select version::text into strict task_ver from public.booth_tasks where id = unpriced_task;
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b1,
    'expectedEventRevision', ev_rev,
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', unpriced_task, 'version', task_ver,
      'referenceUnitPriceMinor', 0, 'maxUnitPriceMinor', 0
    ))
  ));

  reset role;
  assert exists (
    select 1 from private.task_booth_effective_requests r
    join public.booth_tasks t on t.source_request_id = r.id
    where t.id = unpriced_task and r.reference_unit_price_minor = 0 and r.max_unit_price_minor = 0
  ), 'Editing price to 0 must persist as 0, not null.';

  select last_revision::text into strict ev_rev from public.events where id = f.ev;
  select version::text into strict task_ver from public.booth_tasks where id = unpriced_task;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b1,
    'expectedEventRevision', ev_rev,
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', unpriced_task, 'version', task_ver,
      'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null
    ))
  ));

  reset role;
  assert exists (
    select 1 from private.task_booth_effective_requests r
    join public.booth_tasks t on t.source_request_id = r.id
    where t.id = unpriced_task and r.reference_unit_price_minor is null and r.max_unit_price_minor is null
  ), 'Clearing price to null must persist as null.';

  -- 3. Temporary field order accepts 0 AND explicit JSON null for referenceUnitPriceMinor
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  temp_zero := (public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'add', 'boothId', b2, 'customerName', '顾客乙',
    'itemName', '现场无料贴纸', 'quantity', 1,
    'referenceUnitPriceMinor', 0, 'unitPriceMinor', 0, 'note', ''
  ))->>'taskId')::uuid;

  temp_null := (public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'add', 'boothId', b2, 'customerName', '顾客乙',
    'itemName', '现场待定刊', 'quantity', 1,
    'referenceUnitPriceMinor', null, 'unitPriceMinor', null, 'note', ''
  ))->>'taskId')::uuid;

  reset role;
  assert exists (
    select 1 from public.source_requests r join public.booth_tasks t on t.source_request_id = r.id
    where t.id = temp_zero and r.reference_unit_price_minor = 0 and r.max_unit_price_minor = 0
  ), 'Temporary add must keep 0 prices.';

  assert exists (
    select 1 from public.source_requests r join public.booth_tasks t on t.source_request_id = r.id
    where t.id = temp_null and r.reference_unit_price_minor is null and r.max_unit_price_minor is null
  ), 'Temporary add with explicit JSON null prices must store null without 22023.';

  -- 4. Record ¥0 freebie purchase on b1 alongside unpriced item (mark unpriced as ¥0 too on b1, test unpriced on b2)
  set local role authenticated;
  perform pg_temp.login(f.runner_id);
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), free_task, jsonb_build_object(
    'outcome', 'purchased',
    'amountSource', 'products',
    'amountMinor', 0,
    'note', '免费无料',
    'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(
      jsonb_build_object('key', '["无料折页",0,"件"]', 'quantity', 2, 'actualUnitPriceMinor', 0, 'amountMinor', 0),
      jsonb_build_object('key', '["待补价画册",null,"件"]', 'quantity', 1, 'actualUnitPriceMinor', 0, 'amountMinor', 0)
    ),
    'lines', jsonb_build_array(
      jsonb_build_object('taskId', free_task, 'version', '1', 'key', '["无料折页",0,"件"]'),
      jsonb_build_object('taskId', unpriced_task, 'version', (select version::text from public.booth_tasks where id = unpriced_task), 'key', '["待补价画册",null,"件"]')
    )
  ));

  -- Record b2: temp_zero at ¥0, temp_null left unpriced (null)
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), temp_zero, jsonb_build_object(
    'outcome', 'purchased',
    'amountSource', 'products',
    'amountMinor', null,
    'note', '',
    'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(
      jsonb_build_object('key', '["现场无料贴纸",0,"件"]', 'quantity', 1, 'actualUnitPriceMinor', 0, 'amountMinor', 0),
      jsonb_build_object('key', '["现场待定刊",null,"件"]', 'quantity', 1, 'actualUnitPriceMinor', null, 'amountMinor', null)
    ),
    'lines', jsonb_build_array(
      jsonb_build_object('taskId', temp_zero, 'version', '1', 'key', '["现场无料贴纸",0,"件"]'),
      jsonb_build_object('taskId', temp_null, 'version', '1', 'key', '["现场待定刊",null,"件"]')
    )
  ));

  report := public.field_reconciliation_report(f.team, f.ev, f.day1);
  select l into strict line from jsonb_array_elements(report->'lines') l where (l->>'taskId')::uuid = free_task;
  assert line->>'plannedMinor' = '0', 'Free item plannedMinor must be 0, got: ' || coalesce(line->>'plannedMinor', 'NULL');
  assert line->>'actualMinor' = '0', 'Free item actualMinor must be 0, got: ' || coalesce(line->>'actualMinor', 'NULL');
  assert line->>'unitPriceMinor' = '0', 'Free item unitPriceMinor must be 0.';

  select l into strict line from jsonb_array_elements(report->'lines') l where (l->>'taskId')::uuid = temp_null;
  assert line->'actualMinor' = 'null'::jsonb and line->'unitPriceMinor' = 'null'::jsonb, 'Unpriced item must stay null.';

  -- Formal settlement must block while temp_null is unpriced
  perform pg_temp.login(f.owner_id);
  snap := public.field_formal_settlement_report(f.team, f.ev, f.day1);
  begin
    perform public.field_formal_settlement_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'type', 'freeze', 'day', f.day1, 'expectedRevision', snap->>'revision'
    ));
  exception when check_violation then
    freeze_blocked := true;
  end;
  assert freeze_blocked, 'Unpriced item (null) must still block formal settlement freeze.';

  -- Confirm temp_null at ¥0 -> freeze MUST succeed for all-¥0 day!
  perform public.field_reconciliation_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'propose', 'taskId', temp_null,
    'purchaseId', (select l->>'purchaseId' from jsonb_array_elements(report->'lines') l where (l->>'taskId')::uuid = temp_null),
    'quantity', 1, 'unitPriceMinor', 0, 'cancelled', false, 'note', '确认免费配布', 'reviewRevision', null
  ));
  report := public.field_reconciliation_report(f.team, f.ev, f.day1);
  for line in select value from jsonb_array_elements(report->'lines') loop
    perform public.field_reconciliation_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'type', 'confirm', 'taskId', line->'taskId', 'purchaseId', line->'purchaseId', 'reviewRevision', line->'reviewRevision'
    ));
  end loop;
  snap := public.field_formal_settlement_report(f.team, f.ev, f.day1);
  perform public.field_formal_settlement_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'freeze', 'day', f.day1, 'expectedRevision', snap->>'revision'
  ));
  assert (public.field_formal_settlement_report(f.team, f.ev, f.day1)#>>'{version,actualMinor}') = '0',
    'Frozen all-¥0 settlement must record actualMinor = 0.';

  -- 5. Portal read-only snapshot preserves 0 vs null
  reset role;
  select r.customer_id into strict cust_a
    from public.source_requests r join public.booth_tasks t on t.source_request_id = r.id
    where t.id = free_task;
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  portal_link := public.create_customer_portal_link(
    p_team_id => f.team, p_event_id => f.ev, p_operation_id => gen_random_uuid(),
    p_customer_id => cust_a, p_access_mode => 'read_only'
  );
  set local role anon;
  perform pg_temp.login(null);
  portal_snap := public.customer_portal_snapshot(portal_link->>'token', 'full');
  select t into strict portal_task from jsonb_array_elements(portal_snap->'tasks') t where (t->>'taskId')::uuid = free_task;
  assert portal_task->>'referenceUnitPriceMinor' = '0' and portal_task->>'maxUnitPriceMinor' = '0'
    and portal_task#>>'{purchase,unitPriceMinor}' = '0' and portal_task#>>'{purchase,amountMinor}' = '0',
    'Portal snapshot must preserve 0 prices distinctly from null: ' || portal_task::text;
  reset role;
end $$;
rollback to savepoint wave2b_case_1;
release savepoint wave2b_case_1;

-- case: decoupled partial status succeeds when single-customer quantities meet or exceed demand without pendingAllocation
savepoint wave2b_case_2;
do $$
declare
  f wave2b_fixture;
  b3 uuid;
  t1 uuid := gen_random_uuid();
  snap jsonb;
  task_snap jsonb;
  report jsonb;
  line jsonb;
  allocs jsonb;
  propose_res jsonb;
  expected_status text;
  frozen jsonb;
begin
  select * into strict f from wave2b_fixture;
  select booth_id into strict b3 from wave2b_booths where label = 'd1:A-03';

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b3, 'boothName', '特典社团', 'customerName', '顾客丙',
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', t1, 'name', '新刊套装', 'quantity', 2,
      'referenceUnitPriceMinor', 500, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb
    ))
  ));

  -- Record outcome='partial' with bought=2 (exact requested quantity!)
  perform pg_temp.login(f.runner_id);
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), t1, jsonb_build_object(
    'outcome', 'partial',
    'amountSource', 'products',
    'amountMinor', 1000,
    'note', '主刊齐但特典袋已发完',
    'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(
      jsonb_build_object('key', '["新刊套装",500,"件"]', 'quantity', 2, 'actualUnitPriceMinor', 500, 'amountMinor', 1000)
    ),
    'lines', jsonb_build_array(
      jsonb_build_object('taskId', t1, 'version', '1', 'key', '["新刊套装",500,"件"]')
    )
  ));

  snap := public.field_snapshot(f.team, f.ev);
  select t into strict task_snap from jsonb_array_elements(snap->'tasks') t where (t->>'taskId')::uuid = t1;
  assert task_snap->>'resultStatus' = 'partial', 'booth_tasks.resultStatus must remain partial: ' || task_snap::text;
  assert task_snap#>>'{purchase,resultStatus}' = 'partial', 'purchase.resultStatus must remain partial: ' || task_snap::text;
  assert (task_snap#>>'{purchase,quantity}')::int = 2 and (task_snap#>>'{purchase,amountMinor}')::bigint = 1000,
    'purchase quantity/amount must be recorded normally: ' || task_snap::text;
  assert task_snap#>>'{boothPurchase,outcome}' = 'partial'
    and (task_snap#>>'{boothPurchase,pendingAllocation}')::boolean = false
    and (task_snap#>>'{boothPurchase,memberPendingAllocation}')::boolean = false,
    'Decoupled partial with exact qty must NOT enter pendingAllocation: ' || task_snap::text;

  allocs := public.list_field_booth_purchase_allocations(f.team, f.ev, f.runner_id, f.day1, false);
  assert allocs = '[]'::jsonb, 'Allocation queue must stay empty: ' || allocs::text;

  -- Reopening and staging a price-only edit must preserve decoupled partial status on re-completion.
  perform public.execute_field_booth_action(
    f.team, f.ev, f.runner_id, gen_random_uuid(), b3, f.day1,
    jsonb_build_object(t1, task_snap->>'version'), '{"type":"completion","completed":false}'::jsonb
  );
  snap := public.field_snapshot(f.team, f.ev);
  select t into strict task_snap from jsonb_array_elements(snap->'tasks') t where (t->>'taskId')::uuid = t1;
  perform public.save_field_booth_product_edit(
    f.team, f.ev, f.runner_id, gen_random_uuid(), t1,
    jsonb_build_object(t1, task_snap->>'version'), '["新刊套装",500,"件"]', 'price', 550, null
  );
  perform public.execute_field_booth_action(
    f.team, f.ev, f.runner_id, gen_random_uuid(), b3, f.day1,
    jsonb_build_object(t1, task_snap->>'version'), '{"type":"complete_purchase","completed":true}'::jsonb
  );
  snap := public.field_snapshot(f.team, f.ev);
  select t into strict task_snap from jsonb_array_elements(snap->'tasks') t where (t->>'taskId')::uuid = t1;
  assert task_snap->>'resultStatus' = 'partial'
    and task_snap#>>'{purchase,resultStatus}' = 'partial'
    and (task_snap#>>'{purchase,amountMinor}')::bigint = 1100
    and task_snap#>>'{boothPurchase,outcome}' = 'partial'
    and (task_snap#>>'{boothPurchase,pendingAllocation}')::boolean = false,
    'Price-only staged edit on reopened decoupled partial booth must preserve partial status: ' || task_snap::text;

  report := public.field_reconciliation_report(f.team, f.ev, f.day1);
  select l into strict line from jsonb_array_elements(report->'lines') l where (l->>'taskId')::uuid = t1;
  assert line->>'resultStatus' = 'partial' and line->>'actualMinor' = '1100'
    and (line#>>'{boothPricing,pendingAllocation}')::boolean = false,
    'Reconciliation must account 1100 and preserve partial badge: ' || line::text;

  -- Price correction in reconciliation at same quantity=2 preserves partial status
  propose_res := public.field_reconciliation_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'propose', 'taskId', t1, 'purchaseId', line->'purchaseId',
    'quantity', 2, 'unitPriceMinor', 600, 'cancelled', false, 'note', '现场调价', 'reviewRevision', null
  ));
  perform public.field_reconciliation_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'confirm', 'taskId', t1, 'purchaseId', line->'purchaseId', 'reviewRevision', propose_res->'revision'
  ));
  report := public.field_reconciliation_report(f.team, f.ev, f.day1);
  select l into strict line from jsonb_array_elements(report->'lines') l where (l->>'taskId')::uuid = t1;
  assert line->>'resultStatus' = 'partial' and line->>'actualMinor' = '1200',
    'Reconciliation price correction must preserve partial status: ' || line::text;

  -- A status-only correction can clear a mistaken mark, then restore it before freezing.
  foreach expected_status in array array['purchased', 'partial'] loop
    propose_res := public.field_reconciliation_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'type', 'propose', 'taskId', t1, 'purchaseId', line->'purchaseId', 'reviewRevision', line->'reviewRevision',
      'quantity', 2, 'unitPriceMinor', 600, 'cancelled', false, 'note', '现场调价', 'resultStatus', expected_status
    ));
    perform public.field_reconciliation_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'type', 'confirm', 'taskId', t1, 'purchaseId', line->'purchaseId', 'reviewRevision', propose_res->'revision'
    ));
    report := public.field_reconciliation_report(f.team, f.ev, f.day1);
    select l into strict line from jsonb_array_elements(report->'lines') l where (l->>'taskId')::uuid = t1;
    assert line->>'resultStatus' = expected_status and line->>'actualMinor' = '1200',
      'Explicit reconciliation status correction failed: ' || line::text;
  end loop;

  -- Freeze formal settlement must succeed directly
  perform pg_temp.login(f.owner_id);
  snap := public.field_formal_settlement_report(f.team, f.ev, f.day1);
  perform public.field_formal_settlement_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'freeze', 'day', f.day1, 'expectedRevision', snap->>'revision'
  ));
  frozen := public.field_formal_settlement_report(f.team, f.ev, f.day1)->'version';
  assert frozen->>'actualMinor' = '1200', 'Frozen settlement total must equal 1200: ' || frozen::text;
  assert exists (
    select 1 from jsonb_array_elements(frozen->'lines') fl
    where (fl->>'taskId')::uuid = t1 and fl->>'resultStatus' = 'partial' and fl->>'actualMinor' = '1200'
  ), 'Frozen settlement line must preserve partial status and 1200 amount.';

  -- Approve a price-only correction, then clear the mark without changing its amount.
  foreach expected_status in array array['partial', 'purchased'] loop
    propose_res := public.field_formal_settlement_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'type', 'propose', 'taskId', t1, 'day', f.day1, 'baseVersionId', frozen->'id', 'reason', '核对实购',
      'quantity', 2, 'unitPriceMinor', 650, 'cancelled', false
    ) || case when expected_status = 'purchased' then '{"resultStatus":"purchased"}'::jsonb else '{}'::jsonb end);
    perform public.field_formal_settlement_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'type', 'approve', 'proposalId', propose_res->'proposalId'
    ));
    frozen := public.field_formal_settlement_report(f.team, f.ev, f.day1)->'version';
    select l into strict line from jsonb_array_elements(frozen->'lines') l where (l->>'taskId')::uuid = t1;
    assert line->>'resultStatus' = expected_status and line->>'actualMinor' = '1300',
      'Formal correction must preserve omitted status and honor explicit purchased: ' || line::text;
  end loop;
  reset role;
end $$;
rollback to savepoint wave2b_case_2;
release savepoint wave2b_case_2;

-- case: multi-customer decoupled partial at exact or excess quantity avoids pendingAllocation while real shortage enters allocation
savepoint wave2b_case_3;
do $$
declare
  f wave2b_fixture;
  b4 uuid; b5 uuid; b6 uuid;
  ex_a uuid := gen_random_uuid(); ex_b uuid := gen_random_uuid();
  ov_a uuid := gen_random_uuid(); ov_b uuid := gen_random_uuid();
  sh_a uuid := gen_random_uuid(); sh_b uuid := gen_random_uuid();
  snap jsonb;
  t_snap jsonb;
  allocs jsonb;
  pending jsonb;
  report jsonb;
  freeze_blocked boolean := false;
begin
  select * into strict f from wave2b_fixture;
  select booth_id into strict b4 from wave2b_booths where label = 'd1:A-04';
  select booth_id into strict b5 from wave2b_booths where label = 'd1:A-05';
  select booth_id into strict b6 from wave2b_booths where label = 'd1:A-06';

  set local role authenticated;
  perform pg_temp.login(f.owner_id);

  -- Booth A-04: 2 customers, req 1+1=2, bought 2 with outcome='partial'
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b4, 'customerName', '客户A',
    'items', jsonb_build_array(jsonb_build_object('taskId', ex_a, 'name', '限定本', 'quantity', 1, 'referenceUnitPriceMinor', 1000, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b4, 'customerName', '客户B',
    'items', jsonb_build_array(jsonb_build_object('taskId', ex_b, 'name', '限定本', 'quantity', 1, 'referenceUnitPriceMinor', 1000, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));

  -- Booth A-05: 2 customers, req 1+1=2, bought 3 (excess!) with outcome='partial'
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b5, 'customerName', '客户A',
    'items', jsonb_build_array(jsonb_build_object('taskId', ov_a, 'name', '挂件', 'quantity', 1, 'referenceUnitPriceMinor', 500, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b5, 'customerName', '客户B',
    'items', jsonb_build_array(jsonb_build_object('taskId', ov_b, 'name', '挂件', 'quantity', 1, 'referenceUnitPriceMinor', 500, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));

  perform pg_temp.login(f.runner_id);
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), ex_a, jsonb_build_object(
    'outcome', 'partial', 'amountSource', 'products', 'amountMinor', 2000, 'note', '少无料小卡', 'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(jsonb_build_object('key', '["限定本",1000,"件"]', 'quantity', 2, 'actualUnitPriceMinor', 1000, 'amountMinor', 2000)),
    'lines', jsonb_build_array(
      jsonb_build_object('taskId', ex_a, 'version', '1', 'key', '["限定本",1000,"件"]'),
      jsonb_build_object('taskId', ex_b, 'version', '1', 'key', '["限定本",1000,"件"]')
    )
  ));

  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), ov_a, jsonb_build_object(
    'outcome', 'partial', 'amountSource', 'products', 'amountMinor', 1500, 'note', '多买1件备品但缺特典', 'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(jsonb_build_object('key', '["挂件",500,"件"]', 'quantity', 3, 'actualUnitPriceMinor', 500, 'amountMinor', 1500)),
    'lines', jsonb_build_array(
      jsonb_build_object('taskId', ov_a, 'version', '1', 'key', '["挂件",500,"件"]'),
      jsonb_build_object('taskId', ov_b, 'version', '1', 'key', '["挂件",500,"件"]')
    )
  ));

  allocs := public.list_field_booth_purchase_allocations(f.team, f.ev, f.runner_id, f.day1, false);
  assert allocs = '[]'::jsonb, 'Exact and excess multi-customer purchases must NOT enter pendingAllocation: ' || allocs::text;

  snap := public.field_snapshot(f.team, f.ev);
  for t_snap in select value from jsonb_array_elements(snap->'tasks') loop
    assert (t_snap#>>'{boothPurchase,pendingAllocation}')::boolean = false
      and (t_snap#>>'{boothPurchase,memberPendingAllocation}')::boolean = false
      and t_snap#>>'{purchase,resultStatus}' = 'partial'
      and (t_snap#>>'{purchase,quantity}')::int = 1,
      'Each customer task on exact/excess partial booth must be materialized as qty=1 partial: ' || t_snap::text;
  end loop;
  assert jsonb_array_length(snap->'unallocatedItems') = 1
    and (snap#>>'{unallocatedItems,0,quantity}')::int = 1
    and (snap#>>'{unallocatedItems,0,amountMinor}')::bigint = 500,
    'Multi-customer over-purchase surplus must go directly to unallocatedItems: ' || (snap->'unallocatedItems')::text;

  -- Booth A-06: 2 customers, req 1+1=2, bought 1 (REAL shortage!) -> MUST enter pendingAllocation!
  perform pg_temp.login(f.owner_id);
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b6, 'customerName', '客户A',
    'items', jsonb_build_array(jsonb_build_object('taskId', sh_a, 'name', '色纸', 'quantity', 1, 'referenceUnitPriceMinor', 600, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b6, 'customerName', '客户B',
    'items', jsonb_build_array(jsonb_build_object('taskId', sh_b, 'name', '色纸', 'quantity', 1, 'referenceUnitPriceMinor', 600, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));

  perform pg_temp.login(f.runner_id);
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), sh_a, jsonb_build_object(
    'outcome', 'partial', 'amountSource', 'products', 'amountMinor', 600, 'note', '限购1张', 'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(jsonb_build_object('key', '["色纸",600,"件"]', 'quantity', 1, 'actualUnitPriceMinor', 600, 'amountMinor', 600)),
    'lines', jsonb_build_array(
      jsonb_build_object('taskId', sh_a, 'version', '1', 'key', '["色纸",600,"件"]'),
      jsonb_build_object('taskId', sh_b, 'version', '1', 'key', '["色纸",600,"件"]')
    )
  ));

  allocs := public.list_field_booth_purchase_allocations(f.team, f.ev, f.runner_id, f.day1, false);
  assert jsonb_array_length(allocs) = 1, 'Real multi-customer shortage MUST enter pendingAllocation.';
  pending := allocs->0;

  perform pg_temp.login(f.owner_id);
  snap := public.field_formal_settlement_report(f.team, f.ev, f.day1);
  begin
    perform public.field_formal_settlement_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'type', 'freeze', 'day', f.day1, 'expectedRevision', snap->>'revision'
    ));
  exception when check_violation then
    freeze_blocked := true;
  end;
  assert freeze_blocked, 'Unallocated real shortage must block formal settlement freeze.';

  -- Allocate sh_a=1, sh_b=0 -> unblocks settlement, sh_a gets purchased, sh_b gets unavailable
  perform pg_temp.login(f.runner_id);
  perform public.allocate_field_booth_purchase(
    f.team, f.ev, f.runner_id, gen_random_uuid(),
    (pending->>'id')::uuid, pending->>'revision',
    jsonb_build_object(sh_a, 1, sh_b, 0), '{}'::jsonb
  );
  report := public.field_reconciliation_report(f.team, f.ev, f.day1);
  assert exists (select 1 from jsonb_array_elements(report->'lines') l where (l->>'taskId')::uuid = sh_a and l->>'resultStatus' = 'purchased')
    and exists (select 1 from jsonb_array_elements(report->'lines') l where (l->>'taskId')::uuid = sh_b and l->>'resultStatus' = 'unavailable'),
    'Allocated real shortage must classify fulfilled customer as purchased and unfulfilled as unavailable.';
  reset role;
end $$;
rollback to savepoint wave2b_case_3;
release savepoint wave2b_case_3;

-- case: mixed-product receipt with real shortage on one item keeps full item purchased while shortage item is partial
savepoint wave2b_case_4;
do $$
declare
  f wave2b_fixture;
  b7 uuid;
  book_id uuid := gen_random_uuid();
  badge_id uuid := gen_random_uuid();
  snap jsonb;
begin
  select * into strict f from wave2b_fixture;
  select booth_id into strict b7 from wave2b_booths where label = 'd1:A-07';

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b7, 'customerName', '顾客丁',
    'items', jsonb_build_array(
      jsonb_build_object('taskId', book_id, 'name', '画集', 'quantity', 2, 'referenceUnitPriceMinor', 500, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb),
      jsonb_build_object('taskId', badge_id, 'name', '徽章', 'quantity', 2, 'referenceUnitPriceMinor', 500, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb)
    )
  ));

  perform pg_temp.login(f.runner_id);
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), book_id, jsonb_build_object(
    'outcome', 'partial', 'amountSource', 'products', 'amountMinor', 2000, 'note', '', 'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(
      jsonb_build_object('key', '["画集",500,"件"]', 'quantity', 3, 'actualUnitPriceMinor', 500, 'amountMinor', 1500),
      jsonb_build_object('key', '["徽章",500,"件"]', 'quantity', 1, 'actualUnitPriceMinor', 500, 'amountMinor', 500)
    ),
    'lines', jsonb_build_array(
      jsonb_build_object('taskId', book_id, 'version', '1', 'key', '["画集",500,"件"]'),
      jsonb_build_object('taskId', badge_id, 'version', '1', 'key', '["徽章",500,"件"]')
    )
  ));

  snap := public.field_snapshot(f.team, f.ev);
  assert (snap->'tasks' @> jsonb_build_array(
    jsonb_build_object('taskId', book_id, 'purchase', '{"quantity":3,"resultStatus":"purchased"}'::jsonb, 'boothPurchase', '{"outcome":"partial","pendingAllocation":false}'::jsonb),
    jsonb_build_object('taskId', badge_id, 'purchase', '{"quantity":1,"resultStatus":"partial"}'::jsonb)
  )), 'Mixed-product receipt with a real shortage must preserve existing per-item classification.';
  reset role;
end $$;
rollback to savepoint wave2b_case_4;
release savepoint wave2b_case_4;

-- case: require_task_products enforces non-empty products when true and allows productless booth tasks when false
savepoint wave2b_case_5;
do $$
declare
  f wave2b_fixture;
  b8 uuid;
  b9 uuid;
  named_task uuid := gen_random_uuid();
  explicit_blank uuid := gen_random_uuid();
  empty_res jsonb;
  explicit_res jsonb;
  temp_blank uuid;
  ev_rev text;
  task_ver text;
  meta jsonb;
  rejected boolean;
begin
  select * into strict f from wave2b_fixture;
  select booth_id into strict b8 from wave2b_booths where label = 'd1:A-08';
  select booth_id into strict b9 from wave2b_booths where label = 'd1:A-09';

  set local role authenticated;
  perform pg_temp.login(f.owner_id);

  -- Default require_task_products = true rejects empty items, blank item name, and blank temporary add
  rejected := false;
  begin
    perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'boothId', b8, 'customerName', '顾客戊', 'items', '[]'::jsonb
    ));
  exception when invalid_parameter_value then rejected := true; end;
  assert rejected, 'require_task_products=true must reject items=[]';

  rejected := false;
  begin
    perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'boothId', b8, 'customerName', '顾客戊',
      'items', jsonb_build_array(jsonb_build_object('taskId', gen_random_uuid(), 'name', '', 'quantity', 1, 'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
    ));
  exception when invalid_parameter_value then rejected := true; end;
  assert rejected, 'require_task_products=true must reject blank item name';

  rejected := false;
  begin
    perform public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'type', 'add', 'boothId', b8, 'customerName', '顾客戊', 'itemName', '', 'quantity', 1, 'note', ''
    ));
  exception when invalid_parameter_value then rejected := true; end;
  assert rejected, 'require_task_products=true must reject blank temporary order itemName';

  -- Create a named task while true, confirm clearing itemName fails while true
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b9, 'customerName', '顾客戊',
    'items', jsonb_build_array(jsonb_build_object('taskId', named_task, 'name', '暂定本', 'quantity', 1, 'referenceUnitPriceMinor', 500, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));
  select last_revision::text into strict ev_rev from public.events where id = f.ev;
  select version::text into strict task_ver from public.booth_tasks where id = named_task;
  rejected := false;
  begin
    perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'boothId', b9, 'expectedEventRevision', ev_rev,
      'items', jsonb_build_array(jsonb_build_object('taskId', named_task, 'version', task_ver, 'itemName', ''))
    ));
  exception when invalid_parameter_value then rejected := true; end;
  assert rejected, 'require_task_products=true must reject clearing itemName in task_booth_edit';

  -- Disable require_task_products
  perform public.update_event_preferences(f.team, f.ev, '{"requireTaskProducts":false}'::jsonb);

  -- 1) task_entry_add with items: [] creates 1 productless booth task
  empty_res := public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b8, 'boothName', '纯摊位社团', 'customerName', '顾客戊',
    'boothNote', jsonb_build_object('text', '只看现场新品', 'version', null, 'images', '[]'::jsonb),
    'items', '[]'::jsonb
  ));
  assert jsonb_array_length(empty_res->'taskIds') = 1, 'items=[] with require_task_products=false must create 1 productless task: ' || empty_res::text;
  assert exists (
    select 1 from public.booth_tasks t join public.source_requests r on r.id = t.source_request_id
    where t.id = (empty_res#>>'{taskIds,0}')::uuid and r.item_name = '' and r.quantity_requested = 1
  ), 'Productless task must persist item_name='''' and quantity_requested=1.';

  -- 2) task_entry_add with explicit single blank product item + cross-day syncBoothToEventDays works
  explicit_res := public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b8, 'boothName', '纯摊位社团', 'expectedBoothName', '纯摊位社团', 'customerName', '顾客己',
    'syncBoothToEventDays', jsonb_build_array(f.day2::text),
    'items', jsonb_build_array(jsonb_build_object(
      'taskId', explicit_blank, 'name', '', 'quantity', 1,
      'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb,
      'orderNote', jsonb_build_object('text', '有新刊直接全套', 'images', '[]'::jsonb)
    ))
  ));
  assert explicit_res#>>'{taskIds,0}' = explicit_blank::text and explicit_res ? 'syncedDays',
    'Explicit productless task must keep taskId and cross-day syncBoothToEventDays response: ' || explicit_res::text;

  -- 3) Mixed named + blank item in multi-item submission is still rejected
  rejected := false;
  begin
    perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'boothId', b8, 'customerName', '顾客庚',
      'items', jsonb_build_array(
        jsonb_build_object('taskId', gen_random_uuid(), 'name', '新刊', 'quantity', 1, 'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb),
        jsonb_build_object('taskId', gen_random_uuid(), 'name', '', 'quantity', 1, 'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb)
      )
    ));
  exception when invalid_parameter_value then rejected := true; end;
  assert rejected, 'Mixed named + blank multi-item submission must still be rejected.';

  -- 4) task_booth_edit allows clearing itemName to '' when require_task_products=false
  select last_revision::text into strict ev_rev from public.events where id = f.ev;
  select version::text into strict task_ver from public.booth_tasks where id = named_task;
  perform public.task_booth_edit(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b9, 'expectedEventRevision', ev_rev,
    'items', jsonb_build_array(jsonb_build_object('taskId', named_task, 'version', task_ver, 'itemName', ''))
  ));
  reset role;
  assert exists (
    select 1 from private.task_booth_effective_requests r join public.booth_tasks t on t.source_request_id = r.id
    where t.id = named_task and r.item_name = ''
  ), 'task_booth_edit must allow clearing itemName to empty when require_task_products=false.';
  set local role authenticated;
  perform pg_temp.login(f.owner_id);

  -- 5) field_command temporary add allows blank itemName when require_task_products=false
  temp_blank := (public.field_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'add', 'boothId', b9, 'customerName', '顾客辛', 'itemName', '', 'quantity', 1, 'note', '路过加单'
  ))->>'taskId')::uuid;
  assert exists (
    select 1 from public.source_requests r join public.booth_tasks t on t.source_request_id = r.id
    where t.id = temp_blank and r.item_name = '' and r.quantity_requested = 1
  ), 'Temporary field add must allow productless task when require_task_products=false.';

  -- 6) task_entry_booth_meta excludes productless tasks from existingProducts presets
  meta := public.task_entry_booth_meta(f.team, f.ev, b8);
  assert not exists (
    select 1 from jsonb_array_elements(coalesce(meta->'existingProducts', '[]'::jsonb)) p
    where btrim(coalesce(p->>'name', '')) = ''
  ), 'Productless tasks must never pollute booth existingProducts presets: ' || meta::text;
  reset role;
end $$;
rollback to savepoint wave2b_case_5;
release savepoint wave2b_case_5;

-- case: productless booth tasks support full, partial, unavailable marking, booth-level paid amounts, reconciliation, and settlement
savepoint wave2b_case_6;
do $$
declare
  f wave2b_fixture;
  b8 uuid; b9 uuid; b10 uuid;
  t_full uuid := gen_random_uuid();
  t_unavail uuid := gen_random_uuid();
  t_prov uuid := gen_random_uuid();
  snap jsonb;
  report jsonb;
  line jsonb;
  frozen jsonb;
begin
  select * into strict f from wave2b_fixture;
  select booth_id into strict b8 from wave2b_booths where label = 'd1:A-08';
  select booth_id into strict b9 from wave2b_booths where label = 'd1:A-09';
  select booth_id into strict b10 from wave2b_booths where label = 'd1:A-10';

  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.update_event_preferences(f.team, f.ev, '{"requireTaskProducts":false}'::jsonb);

  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b8, 'boothName', '摊位8', 'customerName', '客户一',
    'items', jsonb_build_array(jsonb_build_object('taskId', t_full, 'name', '', 'quantity', 1, 'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b9, 'boothName', '摊位9', 'customerName', '客户二',
    'items', jsonb_build_array(jsonb_build_object('taskId', t_unavail, 'name', '', 'quantity', 1, 'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', b10, 'boothName', '摊位10', 'customerName', '客户三',
    'items', jsonb_build_array(jsonb_build_object('taskId', t_prov, 'name', '', 'quantity', 1, 'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));

  perform pg_temp.login(f.runner_id);
  -- 1) Productless booth: mark purchased with manual booth paid amount ¥1500
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), t_full, jsonb_build_object(
    'outcome', 'purchased', 'amountSource', 'manual', 'amountMinor', 1500, 'note', '现场买全套', 'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(jsonb_build_object('key', '["",null,"件"]', 'quantity', 1, 'actualUnitPriceMinor', null, 'amountMinor', 1500)),
    'lines', jsonb_build_array(jsonb_build_object('taskId', t_full, 'version', '1', 'key', '["",null,"件"]'))
  ));

  snap := public.field_snapshot(f.team, f.ev);
  assert exists (
    select 1 from jsonb_array_elements(snap->'tasks') t
    where (t->>'taskId')::uuid = t_full
      and t#>>'{purchase,resultStatus}' = 'purchased'
      and (t#>>'{purchase,amountMinor}')::bigint = 1500
      and (t#>>'{boothPurchase,pendingAllocation}')::boolean = false
  ), 'Productless booth purchased with ¥1500 failed.';

  -- 2) Update productless booth to decoupled partial with ¥0 (freebie partial!)
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), t_full, jsonb_build_object(
    'outcome', 'partial', 'amountSource', 'manual', 'amountMinor', 0, 'note', '只领到无料少买本子', 'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(jsonb_build_object('key', '["",null,"件"]', 'quantity', 1, 'actualUnitPriceMinor', null, 'amountMinor', 0)),
    'lines', jsonb_build_array(jsonb_build_object('taskId', t_full, 'version', (select version::text from public.booth_tasks where id = t_full), 'key', '["",null,"件"]'))
  ));

  -- 3) Productless booth marked unavailable (¥0)
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), t_unavail, jsonb_build_object(
    'outcome', 'unavailable', 'amountSource', 'manual', 'amountMinor', 0, 'note', '已完售', 'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(jsonb_build_object('key', '["",null,"件"]', 'quantity', 0, 'actualUnitPriceMinor', null, 'amountMinor', 0)),
    'lines', jsonb_build_array(jsonb_build_object('taskId', t_unavail, 'version', '1', 'key', '["",null,"件"]'))
  ));

  -- 4) Productless booth provisional partial -> complete_purchase succeeds without SR101, then update manual amount ¥800
  perform public.execute_field_booth_action(f.team, f.ev, f.runner_id, gen_random_uuid(), b10, f.day1,
    jsonb_build_object(t_prov, '1'), '{"type":"mark","mark":"partial"}'::jsonb);
  perform public.execute_field_booth_action(f.team, f.ev, f.runner_id, gen_random_uuid(), b10, f.day1,
    jsonb_build_object(t_prov, (select version::text from public.booth_tasks where id = t_prov)),
    '{"type":"complete_purchase","completed":true}'::jsonb);
  perform public.record_field_booth_purchase(f.team, f.ev, f.runner_id, gen_random_uuid(), t_prov, jsonb_build_object(
    'outcome', 'partial', 'amountSource', 'manual', 'amountMinor', 800, 'note', '补录金额', 'imagePaths', '[]'::jsonb,
    'products', jsonb_build_array(jsonb_build_object('key', '["",null,"件"]', 'quantity', 1, 'actualUnitPriceMinor', null, 'amountMinor', 800)),
    'lines', jsonb_build_array(jsonb_build_object('taskId', t_prov, 'version', (select version::text from public.booth_tasks where id = t_prov), 'key', '["",null,"件"]'))
  ));

  report := public.field_reconciliation_report(f.team, f.ev, f.day1);
  select l into strict line from jsonb_array_elements(report->'lines') l where (l->>'taskId')::uuid = t_full;
  assert line->>'resultStatus' = 'partial' and line->>'actualMinor' = '0', 't_full must reconcile as partial ¥0: ' || line::text;

  for line in select value from jsonb_array_elements(report->'lines') loop
    perform public.field_reconciliation_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
      'type', 'confirm', 'taskId', line->'taskId', 'purchaseId', line->'purchaseId', 'reviewRevision', line->'reviewRevision'
    ));
  end loop;

  perform pg_temp.login(f.owner_id);
  snap := public.field_formal_settlement_report(f.team, f.ev, f.day1);
  perform public.field_formal_settlement_command(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'type', 'freeze', 'day', f.day1, 'expectedRevision', snap->>'revision'
  ));
  frozen := public.field_formal_settlement_report(f.team, f.ev, f.day1)->'version';
  assert frozen->>'actualMinor' = '800', 'Frozen settlement total for productless booths must be 800: ' || frozen::text;
  reset role;
end $$;
rollback to savepoint wave2b_case_6;
release savepoint wave2b_case_6;

-- case: mixed booth completion consumes a staged productless price and preserves the named line
savepoint wave2b_case_7;
do $$
declare
  f wave2b_fixture;
  booth uuid;
  named uuid := gen_random_uuid();
  blank uuid := gen_random_uuid();
  versions jsonb := jsonb_build_object(named, '1', blank, '1');
  snap jsonb;
begin
  select * into strict f from wave2b_fixture;
  select booth_id into strict booth from wave2b_booths where label = 'd1:A-08';
  set local role authenticated;
  perform pg_temp.login(f.owner_id);
  perform public.update_event_preferences(f.team, f.ev, '{"requireTaskProducts":false}'::jsonb);
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', booth, 'boothName', '混合摊位', 'customerName', '顾客甲',
    'items', jsonb_build_array(jsonb_build_object('taskId', named, 'name', '新刊', 'quantity', 1,
      'referenceUnitPriceMinor', 500, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));
  perform public.task_entry_add(f.team, f.ev, gen_random_uuid(), jsonb_build_object(
    'boothId', booth, 'boothName', '混合摊位', 'customerName', '顾客乙',
    'items', jsonb_build_array(jsonb_build_object('taskId', blank, 'name', '', 'quantity', 1,
      'referenceUnitPriceMinor', null, 'maxUnitPriceMinor', null, 'images', '[]'::jsonb))
  ));
  perform pg_temp.login(f.runner_id);
  perform public.save_field_booth_product_edit(f.team, f.ev, f.runner_id, gen_random_uuid(), blank,
    versions, '["",null,"件"]', 'price', 300, null);
  perform public.execute_field_booth_action(f.team, f.ev, f.runner_id, gen_random_uuid(), booth, f.day1,
    versions, '{"type":"complete_purchase","completed":true}'::jsonb);
  snap := public.field_snapshot(f.team, f.ev);
  assert exists (select from jsonb_array_elements(snap->'tasks') t where t->>'taskId' = named::text
    and t#>>'{purchase,amountMinor}' = '500' and t#>>'{boothPurchase,amountMinor}' = '800'),
    'Named line must retain its ¥500 amount in the ¥800 receipt';
  assert exists (select from jsonb_array_elements(snap->'tasks') t where t->>'taskId' = blank::text
    and t#>>'{purchase,amountMinor}' = '300' and t#>>'{boothPurchase,amountMinor}' = '800'),
    'Blank line must retain its staged ¥300 amount';
  reset role;
end $$;
rollback to savepoint wave2b_case_7;
release savepoint wave2b_case_7;

-- case: no regression in PT409 conflict codes or cross-day syncBoothToEventDays
savepoint wave2b_case_8;
do $$
declare
  bad_count integer;
begin
  select count(*) into strict bad_count
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'private')
    and (p.prosrc ~* 'errcode\s*=\s*''(40001|40P01)''' or p.prosrc ~* '\b(serialization_failure|deadlock_detected)\b');
  assert bad_count = 0, 'No public/private function may raise 40001/40P01 instead of PT409.';
end $$;
rollback to savepoint wave2b_case_8;
release savepoint wave2b_case_8;

rollback;
