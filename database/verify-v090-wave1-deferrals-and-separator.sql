-- Isolated fixtures only. Run with a migration role on a fully migrated database.
begin;
set local plpgsql.check_asserts = on;

create function pg_temp.login(who uuid) returns void language plpgsql set search_path = '' as $$
begin
  perform set_config('request.jwt.claim.sub', who::text, true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub', who, 'role', 'authenticated', 'is_anonymous', false)::text, true);
end $$;

-- Include ctid because xmin can stay the same across writes in this transaction.
create function pg_temp.map_state(team uuid, ev uuid) returns jsonb language sql set search_path = '' as $$
  select jsonb_build_object(
    'templates', (select count(*) from public.template_versions where team_id = team),
    'drafts', (select count(*) from private.map_draft_versions where team_id = team),
    'maps', (select jsonb_agg(jsonb_build_array(id, template_version_id, xmin::text, ctid::text) order by id)
      from public.event_maps where (team_id, event_id) = (team, ev)),
    'booths', (select jsonb_agg(jsonb_build_array(id, normalized_booth_code, xmin::text, ctid::text) order by id)
      from public.event_booths where (team_id, event_id) = (team, ev)),
    'routes', (select jsonb_agg(jsonb_build_array(id, stops, version, xmin::text, ctid::text) order by id)
      from public.field_routes where (team_id, event_id) = (team, ev))
  )
$$;

do $verify$
declare
  team uuid := gen_random_uuid();
  ev uuid := gen_random_uuid();
  manager uuid := gen_random_uuid();
  runner uuid := gen_random_uuid();
  other_runner uuid := gen_random_uuid();
  venue uuid := gen_random_uuid();
  hall uuid := gen_random_uuid();
  draft uuid := gen_random_uuid();
  day date := '2099-08-15';
  published uuid;
  booth uuid;
  task uuid;
  portal_token text;
  defaults jsonb := '[{"id":"general","name":"","icon":"clock","color":"amber"},
                      {"id":"signing","name":"","icon":"pen","color":"violet"}]';
  lists jsonb := '[{"id":"general","name":" Later ","icon":"bell","color":"sky","builtIn":true},
                   {"id":"signing","name":"Sign","icon":"heart","color":"rose"},
                   {"id":"urgent","name":"Urgent","icon":"flame","color":"orange"},
                   {"id":"preorder","name":"Preorder","icon":"shopping-bag","color":"teal"}]';
  invalid jsonb;
  prefs jsonb;
  cmd jsonb;
  kind text;
  snap jsonb;
  before_marks jsonb;
  after_marks jsonb;
  old_gen_rev bigint;
  prior public.field_booth_deferrals%rowtype;
  moved public.field_booth_deferrals%rowtype;
  saved_op uuid := gen_random_uuid();
  baseline jsonb;
  enabled boolean;
  expected jsonb;
begin
  assert exists (select from pg_index where indexrelid = 'public.field_booth_deferrals_one_active_per_booth'::regclass
    and indisvalid and indisunique and indpred is not null);
  assert not has_function_privilege('anon', 'public.update_event_preferences(uuid,uuid,jsonb)', 'execute');
  assert not has_function_privilege('authenticated', 'private.normalize_event_deferral_lists(jsonb)', 'execute');
  assert position('align_event_map_formats' in pg_get_functiondef('public.update_event_preferences(uuid,uuid,jsonb)'::regprocedure)) = 0;

  insert into auth.users(id) values (manager), (runner), (other_runner);
  insert into public.teams(id, name, created_by) values (team, 'Wave 1 verification', manager);
  insert into public.team_members(team_id, user_id, role, display_name) values
    (team, manager, 'owner', 'Owner'), (team, runner, 'member', 'Runner'), (team, other_runner, 'member', 'Other');
  insert into public.events(team_id, id, name, membership_mode) values (team, ev, 'Wave 1', 'selected');
  assert (select deferral_mode = 'single' and not dual_deferral_enabled and deferral_lists = defaults
    from public.events where id = ev);
  insert into public.event_members(team_id, event_id, user_id, role) values
    (team, ev, manager, 'owner'), (team, ev, runner, 'runner'), (team, ev, other_runner, 'runner');
  insert into public.venues(team_id, id, name) values (team, venue, 'Venue');
  insert into public.halls(team_id, id, venue_id, name) values (team, hall, venue, 'Hall');

  set local role authenticated;
  perform pg_temp.login(manager);
  perform public.set_event_days(team, ev, array[day], 0);
  perform public.save_map_draft(team, null, draft, 0,
    '{"format":"stallrun.map-template.v1","name":"Wave 1 Map","numbering":{"format":"hyphenated","numberWidth":2},
      "cells":[{"id":"cell-1","prefix":"A","number":1,"split":"double","splitDirection":"vertical",
      "geometry":{"x":0.1,"y":0.1,"width":0.08,"height":0.08}}]}',
    jsonb_build_object('venueId', venue, 'venueName', 'Venue', 'hallId', hall, 'hallName', 'Hall'), null, gen_random_uuid());
  published := (public.apply_activity_map_copy_for_day(team, ev, hall, draft, 1, 0, gen_random_uuid(), day)->>'published_map_id')::uuid;
  reset role;
  assert (select not map_booth_hyphenated from public.events where id = ev), 'Publishing changed the separator';
  select id into strict booth from public.event_booths where event_map_id = published and unit_suffix = 'a';
  insert into public.field_routes(id,team_id,event_id,event_map_id,name,stops,style,owner_user_id,created_by,updated_by)
    values(gen_random_uuid(),team,ev,published,'Route',jsonb_build_array(jsonb_build_object(
      'mapId',published,'boothId',booth,'boothCode','A-01a')),
      '{"color":"#aa0000","width":2,"opacity":100,"pattern":"solid","arrowHead":"standard","startCap":"none","startCapSize":4,"startOffset":0,"endOffset":0}',
      manager,manager,manager);

  set local role authenticated;
  task := (public.field_command(team, ev, gen_random_uuid(), jsonb_build_object(
    'type','add','boothId',booth,'itemName','Book','customerName','Cust','quantity',1,'unitPriceMinor',500,'note',''
  ))->>'taskId')::uuid;
  portal_token := public.create_customer_portal_link(team, ev, gen_random_uuid(), null, 'Portal', 'editable')->>'token';
  assert task is not null and portal_token is not null;
  perform pg_temp.login(runner);
  begin
    perform public.update_event_preferences(team, ev, '{"deferralMode":"multi"}');
    raise exception 'Non-manager updated preferences';
  exception when sqlstate '42501' then null;
  end;
  perform pg_temp.login(manager);
  prefs := public.update_event_preferences(team, ev, '{"deferralMode":"dual"}');
  assert prefs @> '{"deferralMode":"dual","dualDeferralEnabled":true}' and prefs->'deferralLists' = defaults;
  assert (select count(*) = 7 from jsonb_object_keys(prefs));
  before_marks := public.get_field_sync_watermarks(team, ev);
  prefs := public.update_event_preferences(team, ev, '{"deferralMode":"multi","dualDeferralEnabled":true}');
  assert prefs @> '{"deferralMode":"multi","dualDeferralEnabled":true}';
  after_marks := public.get_field_sync_watermarks(team, ev);
  assert before_marks->>'deferrals_watermark' <> after_marks->>'deferrals_watermark', 'Mode change invisible';
  prefs := public.update_event_preferences(team, ev, '{"dualDeferralEnabled":true}');
  assert prefs->>'deferralMode' = 'multi';
  prefs := public.update_event_preferences(team, ev, '{"dualDeferralEnabled":false}');
  assert prefs @> '{"deferralMode":"single","dualDeferralEnabled":false}';
  prefs := public.update_event_preferences(team, ev, '{"dualDeferralEnabled":true}');
  assert prefs->>'deferralMode' = 'dual';
  prefs := public.update_event_preferences(team, ev, '{"deferralMode":"single"}');
  assert prefs @> '{"deferralMode":"single","dualDeferralEnabled":false}';

  for invalid in select value from jsonb_array_elements('[
    {}, [], {"unknown":false}, {"assignmentEnabled":null}, {"mapBoothHyphenated":1}, {"dualDeferralEnabled":"true"},
    {"deferralMode":"single","dualDeferralEnabled":true}, {"deferralMode":"multi","dualDeferralEnabled":false},
    {"deferralMode":"invalid"}, {"deferralMode":null}, {"deferralLists":{}}, {"deferralLists":null}
  ]') loop
    begin
      perform public.update_event_preferences(team, ev, invalid);
      raise exception 'Invalid patch accepted: %', invalid;
    exception when sqlstate '22023' then null;
    end;
  end loop;
  for invalid in
    select bad from (values
      (lists - 0), (lists - 1), (defaults - 1), (defaults || '[null]'::jsonb),
      (jsonb_set(lists,'{0,name}','"12345678901"')), (jsonb_set(lists,'{2,name}','"12345678901"')),
      (jsonb_set(lists,'{2,name}','"   "')), (jsonb_set(lists,'{2,name}','null')),
      (jsonb_set(lists,'{2,name}',to_jsonb(E'bad\nname'::text))), (jsonb_set(lists,'{2,id}','"X!"')),
      (jsonb_set(lists,'{2,id}','"a"')), (jsonb_set(lists,'{2,id}','"signing"')),
      (jsonb_set(lists,'{2,icon}','"bad"')), (jsonb_set(lists,'{2,color}','"bad"')),
      (jsonb_set(lists,'{2,extra}','true')), (lists #- '{1,icon}'),
      (defaults || (select jsonb_agg(jsonb_build_object('id','id'||i,'name','Test','icon','tag','color','pink'))
        from generate_series(1,11) i))
    ) as cases(bad)
  loop
    begin
      perform public.update_event_preferences(team, ev, jsonb_build_object('deferralLists', invalid));
      raise exception 'Invalid lists accepted: %', invalid;
    exception when sqlstate '22023' then
      if invalid in (lists - 0, lists - 1, defaults - 1) then assert sqlerrm = 'Built-in deferral lists cannot be deleted.'; end if;
    end;
  end loop;
  before_marks := public.get_field_sync_watermarks(team, ev);
  prefs := public.update_event_preferences(team, ev, jsonb_build_object('deferralLists', lists));
  lists := jsonb_set(lists #- '{0,builtIn}', '{0,name}', '"Later"');
  assert prefs->'deferralLists' = lists and prefs->>'deferralMode' = 'single';
  after_marks := public.get_field_sync_watermarks(team, ev);
  assert before_marks->>'deferrals_watermark' <> after_marks->>'deferrals_watermark', 'List change invisible';
  assert before_marks->>'field_data_watermark' <> after_marks->>'field_data_watermark';

  cmd := jsonb_build_object('kind','save','boothId',booth,'taskId',task,'eventDay',day,
    'dueAt',(day + time '11:00') at time zone 'Asia/Tokyo','leadMinutes',5,
    'messageTemplate','{booth}','signingNote','Preserve me','audience',jsonb_build_object('kind','all'));
  begin
    perform public.write_field_booth_deferral(team, ev, gen_random_uuid(), cmd || '{"deferralKind":"urgent"}');
    raise exception 'Custom list used in single mode';
  exception when sqlstate '22023' then null;
  end;
  perform public.update_event_preferences(team, ev, '{"deferralMode":"multi"}');
  foreach kind in array array['general','signing','urgent','preorder'] loop
    perform pg_temp.login(runner);
    snap := public.write_field_booth_deferral(team, ev, case when kind = 'preorder' then saved_op else gen_random_uuid() end,
      cmd || jsonb_build_object('deferralKind',kind));
    assert jsonb_array_length(snap->'rows') = 1 and snap#>>'{rows,0,deferralKind}' = kind, 'Incorrect active list';
    assert snap->'deferralLists' = lists and snap->>'deferralMode' = 'multi';
    reset role;
    assert (select count(*) = 1 and min(deferral_kind) = kind from public.field_booth_deferrals
      where (team_id,event_id,booth_id) = (team,ev,booth) and resolution is null);
    set local role authenticated;
    perform pg_temp.login(other_runner);
    begin
      perform public.write_field_booth_deferral(team, ev, gen_random_uuid(),
        cmd || jsonb_build_object('deferralKind',case when kind = 'urgent' then 'preorder' else 'urgent' end));
      raise exception 'Another runner took over an active reminder';
    exception when sqlstate '42501' then assert sqlerrm = 'Follow-up belongs to another participant.';
    end;
  end loop;
  reset role;
  select * into strict prior from public.field_booth_deferrals where booth_id = booth and resolution is null;
  select revision into strict old_gen_rev from public.field_booth_deferrals
    where booth_id = booth and deferral_kind = 'general' and resolution = 'cancelled';
  assert prior.deferral_kind = 'preorder' and old_gen_rev > prior.revision;
  set local role authenticated;
  perform pg_temp.login(manager);
  lists := lists - 3;
  prefs := public.update_event_preferences(team, ev, jsonb_build_object('deferralLists', lists));
  assert prefs->'deferralLists' = lists;
  reset role;
  select * into strict moved from public.field_booth_deferrals where booth_id = booth and resolution is null;
  assert moved.deferral_kind = 'general' and moved.revision = greatest(old_gen_rev, prior.revision) + 1;
  assert (to_jsonb(moved) - array['revision','deferral_kind']) = (to_jsonb(prior) - array['revision','deferral_kind']),
    'List deletion changed delivery identity, timing, audience or note';
  assert not exists (select from public.field_booth_deferrals
    where event_id = ev and resolution is null and deferral_kind = 'preorder');
  set local role authenticated;
  perform pg_temp.login(runner);
  snap := public.write_field_booth_deferral(team, ev, saved_op, cmd || '{"deferralKind":"preorder"}');
  assert jsonb_array_length(snap->'rows') = 1 and snap#>>'{rows,0,deferralKind}' = 'general';
  assert snap#>>'{rows,0,revision}' = moved.revision::text;
  foreach kind in array array['preorder','unknown','BAD'] loop
    begin
      perform public.write_field_booth_deferral(team, ev, gen_random_uuid(), cmd || jsonb_build_object('deferralKind',kind));
      raise exception 'Deleted or unknown list accepted: %', kind;
    exception when sqlstate '22023' then null;
    end;
  end loop;
  begin
    perform public.write_field_booth_deferral(team, ev, gen_random_uuid(), cmd || jsonb_build_object(
      'deferralKind','general','revision',old_gen_rev));
    raise exception 'Stale revision accepted';
  exception when sqlstate 'PT409' then null;
  end;

  reset role;
  baseline := pg_temp.map_state(team, ev);
  assert (baseline->>'templates')::int > 0 and (baseline->>'drafts')::int > 0
    and jsonb_array_length(baseline->'booths') = 2 and jsonb_array_length(baseline->'routes') = 1;
  perform private.align_event_map_formats(team, ev, manager, false);
  perform private.record_activity_map_format(team, ev, 'hyphenated', manager);
  assert (select not map_booth_hyphenated from public.events where id = ev);
  assert pg_temp.map_state(team, ev) = baseline;
  foreach enabled in array array[true,false,true] loop
    perform pg_temp.login(manager);
    set local role authenticated;
    before_marks := public.get_field_sync_watermarks(team, ev);
    prefs := public.update_event_preferences(team, ev, jsonb_build_object('mapBoothHyphenated',enabled));
    expected := jsonb_build_object('mapBoothHyphenated',enabled,'deferralMode','multi','deferralLists',lists);
    assert prefs @> expected;
    assert public.field_snapshot(team, ev) @> expected;
    assert public.get_field_booth_deferrals(team, ev) @> expected;
    assert (select item @> expected from jsonb_array_elements(public.list_my_access_spaces()->'events') item
      where item->>'id' = ev::text);
    assert (select item @> expected from jsonb_array_elements(public.list_team_activity_directory(team)->'events') item
      where item->>'id' = ev::text);
    after_marks := public.get_field_sync_watermarks(team, ev);
    assert after_marks->>'field_data_watermark' <> before_marks->>'field_data_watermark';
    assert after_marks->>'routes_watermark' = before_marks->>'routes_watermark';
    assert after_marks->>'deferrals_watermark' = before_marks->>'deferrals_watermark';
    reset role;
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
    assert public.customer_portal_snapshot(portal_token, 'full')#>'{portal,mapBoothHyphenated}' = to_jsonb(enabled);
    reset role;
    assert pg_temp.map_state(team, ev) = baseline, 'Separator rewrote stored map, booth, draft or route data';
  end loop;

  -- Verify P1/P2 Round 1 hardening: source revision guard, preserveRecipient on manager move,
  -- and residual active custom-list deferral updates after downgrading from multi mode.
  set local role authenticated;
  perform pg_temp.login(runner);
  snap := public.write_field_booth_deferral(team, ev, gen_random_uuid(), cmd || jsonb_build_object(
    'deferralKind','general',
    'revision',moved.revision::text,
    'audience',jsonb_build_object('kind','self'),
    'signingNote','Runner self note'));
  assert snap#>>'{rows,0,recipientId}' = runner::text;

  -- Partial or malformed source guard rejected with 22023.
  perform pg_temp.login(manager);
  begin
    perform public.write_field_booth_deferral(team, ev, gen_random_uuid(), cmd || jsonb_build_object(
      'deferralKind','urgent',
      'expectedSourceKind','general'));
    raise exception 'Partial source guard accepted';
  exception when sqlstate '22023' then null;
  end;

  -- Stale expectedSourceRevision rejected with PT409 under booth lock.
  begin
    perform public.write_field_booth_deferral(team, ev, gen_random_uuid(), cmd || jsonb_build_object(
      'deferralKind','urgent',
      'expectedSourceKind','general',
      'expectedSourceRevision',999999,
      'preserveRecipient',true,
      'audience',jsonb_build_object('kind','self')));
    raise exception 'Stale expectedSourceRevision accepted';
  exception when sqlstate 'PT409' then null;
  end;

  -- Manager moving runner's self reminder with matching source guard + preserveRecipient keeps runner as recipient.
  snap := public.write_field_booth_deferral(team, ev, gen_random_uuid(), cmd || jsonb_build_object(
    'deferralKind','urgent',
    'expectedSourceKind','general',
    'expectedSourceRevision',(snap#>>'{rows,0,revision}')::int,
    'preserveRecipient',true,
    'audience',jsonb_build_object('kind','self'),
    'signingNote','Moved by manager'));
  assert jsonb_array_length(snap->'rows') = 1
    and snap#>>'{rows,0,deferralKind}' = 'urgent'
    and snap#>>'{rows,0,recipientId}' = runner::text,
    'preserveRecipient must keep original runner recipient_id';

  -- Downgrade from multi to dual: updating the active residual custom-list deferral succeeds,
  -- while creating a brand-new custom-list deferral after resolving it is rejected with 22023.
  perform public.update_event_preferences(team, ev, '{"deferralMode":"dual"}');
  snap := public.write_field_booth_deferral(team, ev, gen_random_uuid(), cmd || jsonb_build_object(
    'deferralKind','urgent',
    'revision',snap#>>'{rows,0,revision}',
    'preserveRecipient',true,
    'audience',jsonb_build_object('kind','self'),
    'signingNote','Updated while downgraded'));
  assert snap#>>'{rows,0,deferralKind}' = 'urgent'
    and snap#>>'{rows,0,signingNote}' = 'Updated while downgraded'
    and snap#>>'{rows,0,recipientId}' = runner::text;

  snap := public.write_field_booth_deferral(team, ev, gen_random_uuid(), jsonb_build_object(
    'kind','resolve','deferralKind','urgent','boothId',booth,'taskId',task,'eventDay',day,
    'revision',snap#>>'{rows,0,revision}','resolution','cancelled'));
  assert jsonb_array_length(snap->'rows') = 0;

  begin
    perform public.write_field_booth_deferral(team, ev, gen_random_uuid(), cmd || '{"deferralKind":"urgent"}');
    raise exception 'New custom-list deferral accepted in dual mode';
  exception when sqlstate '22023' then null;
  end;
  reset role;
end $verify$;

set constraints all immediate;
select 'v090_wave1_deferrals_and_separator_verified' as verification;
rollback;
