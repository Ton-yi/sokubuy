begin;
set local plpgsql.check_asserts = on;

create function pg_temp.login(who uuid) returns void language plpgsql set search_path = '' as $$
begin
  perform set_config('request.jwt.claim.sub', who::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', who, 'role', 'authenticated', 'is_anonymous', false)::text, true);
end $$;

do $verify$
declare
  team uuid := gen_random_uuid();
  ev uuid := gen_random_uuid();
  manager uuid := gen_random_uuid();
  runner uuid := gen_random_uuid();
  venue uuid := gen_random_uuid();
  hall uuid := gen_random_uuid();
  draft uuid := gen_random_uuid();
  day date := '2099-08-15';
  published uuid;
  booth uuid;
  task uuid;
  commands jsonb[] := '{}';
  op_a uuid := gen_random_uuid();
  prior_a public.field_booth_deferrals%rowtype;
  prior_b public.field_booth_deferrals%rowtype;
  index_name text;
  normalizer regprocedure;
  general jsonb := '{"id":"general","name":"","icon":"clock","color":"amber"}';
  signing jsonb := '{"id":"signing","name":"","icon":"pen","color":"violet"}';
  custom_a jsonb := '{"id":"custom_a","name":"Priority","icon":"star","color":"rose"}';
  custom_b jsonb := '{"id":"custom_b","name":"Later","icon":"flag","color":"teal"}';
  defaults jsonb := '{"defaultTime":"12:00","timeStep":10,"leadMinutes":0,"reminderTemplate":"{booth} · {time} 的滞后任务到了"}';
  edited jsonb := '{"defaultTime":"23:59","timeStep":15,"leadMinutes":45,"reminderTemplate":"{booth} at {time}"}';
  before_marks jsonb;
  after_marks jsonb;
  invalid jsonb;
  lists jsonb;
  prefs jsonb;
  snap jsonb;
begin
  foreach normalizer in array array[
    'private.normalize_event_deferral_lists(jsonb)'::regprocedure,
    'private.normalize_event_deferral_defaults(jsonb)'::regprocedure
  ] loop
    assert not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
      where p.oid = normalizer and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'), 'PUBLIC can execute normalizer';
    assert not has_function_privilege('anon', normalizer, 'execute');
    assert not has_function_privilege('authenticated', normalizer, 'execute');
    assert not has_function_privilege('service_role', normalizer, 'execute');
  end loop;
  assert has_function_privilege('authenticated', 'public.update_event_preferences(uuid,uuid,jsonb)', 'execute');
  assert not has_function_privilege('anon', 'public.update_event_preferences(uuid,uuid,jsonb)', 'execute');
  assert not has_function_privilege('service_role', 'public.update_event_preferences(uuid,uuid,jsonb)', 'execute');

  insert into auth.users(id) values (manager), (runner);
  insert into public.teams(id, name, created_by) values (team, 'Wave 2 verification', manager);
  insert into public.team_members(team_id, user_id, role, display_name) values
    (team, manager, 'owner', 'Manager'), (team, runner, 'member', 'Runner');
  insert into public.events(team_id, id, name, membership_mode) values (team, ev, 'Wave 2', 'selected');
  assert (select deferral_mode = 'single' and not dual_deferral_enabled
      and deferral_lists = jsonb_build_array(general) and deferral_defaults = defaults
    from public.events where (team_id, id) = (team, ev)), 'Incorrect new event defaults';
  insert into public.event_members(team_id, event_id, user_id, role) values
    (team, ev, manager, 'owner'), (team, ev, runner, 'runner');
  insert into public.venues(team_id, id, name) values (team, venue, 'Venue');
  insert into public.halls(team_id, id, venue_id, name) values (team, hall, venue, 'Hall');

  set local role authenticated;
  perform pg_temp.login(manager);
  perform public.set_event_days(team, ev, array[day], 0);
  perform public.save_map_draft(team, null, draft, 0, jsonb_build_object(
    'format', 'stallrun.map-template.v1', 'name', 'Wave 2 map',
    'numbering', jsonb_build_object('format', 'hyphenated', 'numberWidth', 2),
    'cells', (select jsonb_agg(jsonb_build_object(
      'id', 'cell-' || i, 'prefix', 'A', 'number', i, 'split', 'double', 'splitDirection', 'vertical',
      'geometry', jsonb_build_object('x', i * 0.1, 'y', 0.1, 'width', 0.08, 'height', 0.08)
    ) order by i) from generate_series(1, 3) i)),
    jsonb_build_object('venueId', venue, 'venueName', 'Venue', 'hallId', hall, 'hallName', 'Hall'), null, gen_random_uuid());
  published := (public.apply_activity_map_copy_for_day(team, ev, hall, draft, 1, 0, gen_random_uuid(), day)->>'published_map_id')::uuid;

  -- A, B, C have distinct tasks and outstanding reminders in signing, custom_a and general respectively.
  for i in 1..3 loop
    reset role;
    select id into strict booth from public.event_booths
      where event_map_id = published and cell_key = 'cell-' || i and unit_suffix = 'a';
    set local role authenticated;
    task := (public.field_command(team, ev, gen_random_uuid(), jsonb_build_object(
      'type','add','boothId',booth,'itemName','Book ' || i,'customerName','Cust','quantity',1,'unitPriceMinor',500,'note',''
    ))->>'taskId')::uuid;
    assert task is not null;
    commands[i] := jsonb_build_object('kind','save','boothId',booth,'taskId',task,'eventDay',day,
      'deferralKind', (array['signing','custom_a','general'])[i],
      'dueAt',(day + time '11:00') at time zone 'Asia/Tokyo','leadMinutes',5,
      'messageTemplate','{booth}','signingNote','Booth ' || i,'audience',jsonb_build_object('kind','self'));
  end loop;

  perform pg_temp.login(runner);
  begin
    perform public.update_event_preferences(team, ev, jsonb_build_object('deferralDefaults', edited));
    raise exception 'Runner changed event defaults';
  exception when sqlstate '42501' then null;
  end;
  perform pg_temp.login(manager);
  before_marks := public.get_field_sync_watermarks(team, ev);
  prefs := public.update_event_preferences(team, ev, jsonb_build_object('deferralDefaults',
    edited || '{"reminderTemplate":"  {booth} at {time}  "}'::jsonb));
  assert (select count(*) = 8 from jsonb_object_keys(prefs));
  assert prefs->'deferralDefaults' = edited and prefs->'deferralLists' = jsonb_build_array(general);
  after_marks := public.get_field_sync_watermarks(team, ev);
  assert before_marks->>'field_data_watermark' <> after_marks->>'field_data_watermark', 'Field data missed defaults';
  assert before_marks->>'deferrals_watermark' <> after_marks->>'deferrals_watermark', 'Deferrals missed defaults';
  assert public.field_snapshot(team, ev)->'deferralDefaults' = edited;
  assert public.get_field_booth_deferrals(team, ev)->'deferralDefaults' = edited;
  assert (select item->'deferralDefaults' = edited from jsonb_array_elements(public.list_my_access_spaces()->'events') item
    where item->>'id' = ev::text);
  assert (select item->'deferralDefaults' = edited from jsonb_array_elements(public.list_team_activity_directory(team)->'events') item
    where item->>'id' = ev::text);
  reset role;
  assert (select deferral_defaults = edited from public.events where (team_id, id) = (team, ev));
  set local role authenticated;

  for invalid in
    select bad from (values
      ('null'::jsonb), ('[]'::jsonb), ('{}'::jsonb),
      (edited - 'defaultTime'), (edited - 'timeStep'), (edited - 'leadMinutes'), (edited - 'reminderTemplate'),
      (edited || '{"unknown":true}'), (edited || '{"defaultTime":"24:00"}'),
      (edited || '{"defaultTime":"9:00"}'), (edited || '{"defaultTime":null}'), (edited || '{"defaultTime":"00:60"}'),
      (edited || '{"timeStep":7}'), (edited || '{"timeStep":"10"}'), (edited || '{"timeStep":10.5}'),
      (edited || '{"leadMinutes":3}'), (edited || '{"leadMinutes":50}'), (edited || '{"leadMinutes":-5}'),
      (edited || '{"leadMinutes":"5"}'), (edited || '{"reminderTemplate":null}'),
      (edited || jsonb_build_object('reminderTemplate', E'bad\ntext')),
      (edited || jsonb_build_object('reminderTemplate', repeat(' ', 241))),
      (edited || jsonb_build_object('reminderTemplate', repeat('滞', 241)))
    ) as cases(bad)
  loop
    begin
      perform public.update_event_preferences(team, ev, jsonb_build_object('deferralDefaults', invalid));
      raise exception 'Invalid defaults accepted: %', invalid;
    exception when sqlstate '22023' then null;
    end;
  end loop;
  prefs := public.update_event_preferences(team, ev, jsonb_build_object('deferralDefaults',
    defaults || jsonb_build_object('reminderTemplate', repeat('🔔', 240))));
  assert prefs#>>'{deferralDefaults,reminderTemplate}' = repeat('🔔', 240);
  foreach snap in array array['{"reminderTemplate":""}'::jsonb, '{"reminderTemplate":"   "}'::jsonb] loop
    prefs := public.update_event_preferences(team, ev, jsonb_build_object('deferralDefaults', defaults || snap));
    assert prefs->'deferralDefaults' = defaults;
  end loop;

  -- One required list, optional signing, and normalized custom list fields.
  lists := jsonb_build_array(general, signing);
  prefs := public.update_event_preferences(team, ev, jsonb_build_object('deferralLists', lists));
  assert prefs @> '{"deferralMode":"dual","dualDeferralEnabled":true}' and prefs->'deferralLists' = lists;
  lists := lists || custom_a;
  prefs := public.update_event_preferences(team, ev, jsonb_build_object('deferralLists',
    jsonb_set(lists, '{2}', custom_a || '{"builtIn":true,"name":" Priority "}'::jsonb)));
  assert prefs @> '{"deferralMode":"multi","dualDeferralEnabled":true}' and prefs->'deferralLists' = lists;
  prefs := public.update_event_preferences(team, ev, jsonb_build_object('deferralLists', lists - 1));
  assert prefs @> '{"deferralMode":"dual","dualDeferralEnabled":true}' and prefs->'deferralLists' = lists - 1;

  for invalid in
    select bad from (values
      ('[]'::jsonb), (lists - 0), (jsonb_build_array(signing, general)),
      (lists || custom_a), (lists || '[null]'), (lists #- '{0,icon}'),
      (jsonb_set(lists, '{2,name}', '"   "')), (jsonb_set(lists, '{2,name}', '"12345678901"')),
      (jsonb_set(lists, '{2,name}', to_jsonb(E'bad\nname'::text))), (jsonb_set(lists, '{2,id}', '"X!"')),
      (jsonb_set(lists, '{2,icon}', '"bad"')), (jsonb_set(lists, '{2,color}', '"bad"')),
      (jsonb_set(lists, '{2,extra}', 'true')), (jsonb_set(lists, '{2,name}', 'null')),
      (lists || (select jsonb_agg(custom_a || jsonb_build_object('id', 'more_' || i)) from generate_series(1,10) i))
    ) as cases(bad)
  loop
    begin
      perform public.update_event_preferences(team, ev, jsonb_build_object('deferralLists', invalid));
      raise exception 'Invalid lists accepted: %', invalid;
    exception when sqlstate '22023' then
      if invalid in ('[]'::jsonb, lists - 0) then
        assert sqlerrm = 'Built-in deferral lists cannot be deleted.';
      elsif invalid = jsonb_build_array(signing, general) then
        assert sqlerrm = 'General deferral list must be first.';
      end if;
    end;
  end loop;
  for invalid in
    select bad from (values
      (jsonb_build_object('deferralLists', lists - 1, 'deferralMode', 'multi')),
      (jsonb_build_object('deferralLists', lists, 'dualDeferralEnabled', false)),
      (jsonb_build_object('deferralLists', jsonb_build_array(general), 'dualDeferralEnabled', true)),
      ('{"deferralMode":"single","dualDeferralEnabled":true}'::jsonb)
    ) as cases(bad)
  loop
    begin
      perform public.update_event_preferences(team, ev, invalid);
      raise exception 'Conflicting patch accepted: %', invalid;
    exception when sqlstate '22023' then assert sqlerrm = 'Conflicting deferral preferences.';
    end;
  end loop;

  perform pg_temp.login(runner);
  snap := public.write_field_booth_deferral(team, ev, gen_random_uuid(), commands[2]);
  assert snap->>'deferralMode' = 'dual' and snap->'deferralLists' = lists - 1;
  assert snap#>>'{rows,0,deferralKind}' = 'custom_a' and snap#>>'{rows,0,boothId}' = commands[2]->>'boothId';
  begin
    perform public.write_field_booth_deferral(team, ev, gen_random_uuid(), commands[1]);
    raise exception 'Deleted signing list accepted';
  exception when sqlstate '22023' then assert sqlerrm = 'Unknown deferral list.';
  end;
  perform pg_temp.login(manager);
  perform public.update_event_preferences(team, ev, jsonb_build_object('deferralLists', lists));
  perform pg_temp.login(runner);
  perform public.write_field_booth_deferral(team, ev, op_a, commands[1]);
  snap := public.write_field_booth_deferral(team, ev, gen_random_uuid(), commands[3]);
  assert jsonb_array_length(snap->'rows') = 3;
  reset role;
  select * into strict prior_a from public.field_booth_deferrals
    where event_id = ev and booth_id = (commands[1]->>'boothId')::uuid and deferral_kind = 'signing' and resolution is null;
  select * into strict prior_b from public.field_booth_deferrals
    where event_id = ev and booth_id = (commands[2]->>'boothId')::uuid and deferral_kind = 'custom_a' and resolution is null;

  set local role authenticated;
  perform pg_temp.login(manager);
  prefs := public.update_event_preferences(team, ev, jsonb_build_object('deferralLists', jsonb_build_array(general)));
  assert prefs @> '{"deferralMode":"single","dualDeferralEnabled":false}' and prefs->'deferralLists' = jsonb_build_array(general);
  snap := public.get_field_booth_deferrals(team, ev);
  assert jsonb_array_length(snap->'rows') = 1 and snap#>>'{rows,0,deferralKind}' = 'general'
    and snap#>>'{rows,0,boothId}' = commands[3]->>'boothId', 'Only C should remain deferred';
  assert jsonb_array_length(snap->'outcomes') = 2 and snap->'outcomes' @> jsonb_build_array(
    jsonb_build_object('boothId',prior_a.booth_id,'deferralKind','signing','resolution','cancelled','deferralId',prior_a.id),
    jsonb_build_object('boothId',prior_b.booth_id,'deferralKind','custom_a','resolution','cancelled','deferralId',prior_b.id));
  reset role;
  assert (select resolution = 'cancelled' and resolved_at is not null and revision = prior_a.revision + 1
    and deferral_kind = 'signing' and booth_id = prior_a.booth_id from public.field_booth_deferrals where id = prior_a.id);
  assert (select resolution = 'cancelled' and resolved_at is not null and revision = prior_b.revision + 1
    and deferral_kind = 'custom_a' and booth_id = prior_b.booth_id from public.field_booth_deferrals where id = prior_b.id);
  assert not exists (select 1 from public.field_booth_deferrals
    where event_id = ev and booth_id in (prior_a.booth_id, prior_b.booth_id) and deferral_kind = 'general'),
    'List deletion moved a reminder to general';

  assert exists (select from pg_index where indexrelid = 'public.field_booth_deferrals_one_active_per_booth'::regclass
    and indisvalid and indisunique and indpred is not null);
  begin
    insert into public.field_booth_deferrals(
      team_id,event_id,booth_id,deferral_kind,event_day,hall_id,booth_code,recipient_id,
      due_at,lead_minutes,message_template,signing_note,audience_kind)
    select team_id,event_id,booth_id,'signing',event_day,hall_id,booth_code,recipient_id,
      due_at,lead_minutes,message_template,signing_note,audience_kind
    from public.field_booth_deferrals where event_id = ev and booth_id = (commands[3]->>'boothId')::uuid;
    raise exception 'Duplicate active slot accepted';
  exception when unique_violation then
    get stacked diagnostics index_name = constraint_name;
    assert index_name = 'field_booth_deferrals_one_active_per_booth';
  end;

  -- A matching receipt still replays after deletion. Fresh operations must fail.
  set local role authenticated;
  perform pg_temp.login(runner);
  snap := public.write_field_booth_deferral(team, ev, op_a, commands[1]);
  assert jsonb_array_length(snap->'rows') = 1 and snap#>>'{rows,0,boothId}' = commands[3]->>'boothId';
  for i in 1..2 loop
    begin
      perform public.write_field_booth_deferral(team, ev, gen_random_uuid(), commands[i]);
      raise exception 'Removed list accepted: %', commands[i]->>'deferralKind';
    exception when sqlstate '22023' then assert sqlerrm = 'Unknown deferral list.';
    end;
  end loop;

  -- Legacy toggles preserve the general customization and cancel newly hidden slots.
  perform pg_temp.login(manager);
  general := general || '{"name":"Return","color":"sky","icon":"bell"}';
  perform public.update_event_preferences(team, ev, jsonb_build_object('deferralLists', jsonb_build_array(general)));
  prefs := public.update_event_preferences(team, ev, '{"dualDeferralEnabled":true}');
  assert prefs @> '{"deferralMode":"dual","dualDeferralEnabled":true}'
    and prefs->'deferralLists' = jsonb_build_array(general, signing);
  snap := public.write_field_booth_deferral(team, ev, gen_random_uuid(), commands[1]);
  assert jsonb_array_length(snap->'rows') = 2;
  prefs := public.update_event_preferences(team, ev, '{"dualDeferralEnabled":false}');
  assert prefs @> '{"deferralMode":"single","dualDeferralEnabled":false}' and prefs->'deferralLists' = jsonb_build_array(general);
  snap := public.get_field_booth_deferrals(team, ev);
  assert jsonb_array_length(snap->'rows') = 1 and snap#>>'{rows,0,boothId}' = commands[3]->>'boothId';
  assert snap->'outcomes' @> jsonb_build_array(
    jsonb_build_object('boothId',prior_a.booth_id,'deferralKind','signing','resolution','cancelled'));
  reset role;
  assert (select resolution = 'cancelled' and resolved_at is not null and revision = prior_a.revision + 3
    from public.field_booth_deferrals where id = prior_a.id), 'Legacy downgrade did not cancel the reopened slot';

  set local role authenticated;
  prefs := public.update_event_preferences(team, ev, '{"deferralMode":"multi"}');
  assert prefs @> '{"deferralMode":"multi","dualDeferralEnabled":true}'
    and prefs->'deferralLists' = jsonb_build_array(general, signing);
  prefs := public.update_event_preferences(team, ev, '{"dualDeferralEnabled":true}');
  assert prefs->>'deferralMode' = 'multi';
  signing := signing || '{"name":"Sign","icon":"heart","color":"pink"}';
  perform public.update_event_preferences(team, ev,
    jsonb_build_object('deferralLists', jsonb_build_array(general, custom_a, signing)));
  prefs := public.update_event_preferences(team, ev, '{"deferralMode":"dual"}');
  assert prefs->'deferralLists' = jsonb_build_array(general, signing);
  perform public.update_event_preferences(team, ev,
    jsonb_build_object('deferralLists', jsonb_build_array(general, custom_a, custom_b)));
  prefs := public.update_event_preferences(team, ev, '{"deferralMode":"dual"}');
  assert prefs->'deferralLists' = jsonb_build_array(general, custom_a);
  prefs := public.update_event_preferences(team, ev, '{"dualDeferralEnabled":true}');
  assert prefs->'deferralLists' = jsonb_build_array(general, custom_a);

  -- Moving C into a custom slot still checks the source revision and keeps the runner's reminder.
  snap := public.get_field_booth_deferrals(team, ev);
  assert snap#>>'{rows,0,recipientId}' = runner::text;
  begin
    perform public.write_field_booth_deferral(team, ev, gen_random_uuid(), commands[3] || jsonb_build_object(
      'deferralKind','custom_a','expectedSourceKind','general','expectedSourceRevision',
      (snap#>>'{rows,0,revision}')::bigint + 1,'preserveRecipient',true));
    raise exception 'Stale source revision accepted';
  exception when sqlstate 'PT409' then null;
  end;
  snap := public.write_field_booth_deferral(team, ev, gen_random_uuid(), commands[3] || jsonb_build_object(
    'deferralKind','custom_a','expectedSourceKind','general','expectedSourceRevision',
    snap#>>'{rows,0,revision}','preserveRecipient',true));
  assert jsonb_array_length(snap->'rows') = 1 and snap#>>'{rows,0,deferralKind}' = 'custom_a'
    and snap#>>'{rows,0,recipientId}' = runner::text;
  assert snap->'outcomes' @> jsonb_build_array(jsonb_build_object(
    'boothId',commands[3]->>'boothId','deferralKind','general','resolution','cancelled'));
  -- CAS guard expectedDeferralListIds prevents stale overwrite from cancelling active reminders.
  set local role authenticated;
  perform pg_temp.login(manager);
  for invalid in
    select bad from (values
      ('null'::jsonb), ('"general"'::jsonb), ('[]'::jsonb), ('[123]'::jsonb),
      ('["general","general"]'::jsonb), ('["BAD"]'::jsonb),
      ((select jsonb_agg('id_' || i) from generate_series(1, 13) i))
    ) as cases(bad)
  loop
    begin
      perform public.update_event_preferences(team, ev, jsonb_build_object(
        'deferralLists', jsonb_build_array(general),
        'expectedDeferralListIds', invalid));
      raise exception 'Invalid expectedDeferralListIds accepted: %', invalid;
    exception when sqlstate '22023' then null;
    end;
  end loop;
  -- Currently deferral_lists = [general, custom_a] and Booth C has an active custom_a deferral.
  -- Stale expectedDeferralListIds (missing custom_a, wrong order, or extra ID) MUST raise PT409
  -- without cancelling Booth C's active custom_a reminder or mutating deferral_lists.
  for invalid in
    select bad from (values
      ('["general"]'::jsonb),
      ('["custom_a","general"]'::jsonb),
      ('["general","signing","custom_a"]'::jsonb)
    ) as cases(bad)
  loop
    begin
      perform public.update_event_preferences(team, ev, jsonb_build_object(
        'deferralLists', jsonb_build_array(general),
        'expectedDeferralListIds', invalid));
      raise exception 'Stale expectedDeferralListIds accepted: %', invalid;
    exception when sqlstate 'PT409' then null;
    end;
  end loop;
  snap := public.get_field_booth_deferrals(team, ev);
  assert jsonb_array_length(snap->'rows') = 1
    and snap#>>'{rows,0,deferralKind}' = 'custom_a'
    and snap#>>'{rows,0,boothId}' = commands[3]->>'boothId',
    'Rejected stale CAS update must not cancel active reminders';
  assert snap->'deferralLists' = jsonb_build_array(general, custom_a);

  -- Matching expectedDeferralListIds succeeds and returns the 8 preference keys cleanly.
  prefs := public.update_event_preferences(team, ev, jsonb_build_object(
    'deferralLists', jsonb_build_array(general, custom_a, custom_b),
    'expectedDeferralListIds', jsonb_build_array('general', 'custom_a')));
  assert (select count(*) = 8 from jsonb_object_keys(prefs));
  assert prefs @> '{"deferralMode":"multi","dualDeferralEnabled":true}'
    and prefs->'deferralLists' = jsonb_build_array(general, custom_a, custom_b);
  reset role;
end $verify$;

set constraints all immediate;
select 'v090_wave2_flexible_deferrals_verified' as verification;
rollback;
