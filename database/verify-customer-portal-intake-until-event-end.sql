begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';
set local plpgsql.check_asserts = on;
set local time zone 'UTC';

create function pg_temp.expect_err(stmt text, expected text, message text default null) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = expected and (message is null or sqlerrm = message) then return; end if;
    raise exception 'Expected % (%), received % (%)', expected, message, sqlstate, sqlerrm;
  end;
  raise exception 'Expected SQLSTATE % (%)', expected, message;
end $$;

create function pg_temp.actor(id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(id::text, ''), true);
  perform set_config('request.jwt.claims', case when id is null then '{"role":"anon"}'
    else jsonb_build_object('sub', id, 'role', 'authenticated', 'is_anonymous', false)::text end, true);
end $$;

do $$
declare
  f record;
begin
  for f in select * from (values
    ('private.customer_portal_event_end_at(uuid,uuid)', false, 's', false, false),
    ('private.customer_portal_apply_intake_payload(private.customer_portal_intake_links,jsonb,uuid)', false, 'v', false, false),
    ('public.customer_portal_intake_snapshot(text,text)', true, 'v', true, true),
    ('public.customer_portal_intake_claim(text,uuid,text,text,text)', true, 'v', true, true),
    ('private.list_customer_portal_links(uuid,uuid)', true, 'v', false, true)
  ) as funcs(signature, definer, volatility, allow_anon, allow_authenticated) loop
    assert (select p.prosecdef = f.definer and p.provolatile::text = f.volatility
      and p.proconfig = array['search_path=""']
      and not exists (select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      where a.grantee = 0 and a.privilege_type = 'EXECUTE')
      from pg_proc p where p.oid = f.signature::regprocedure), f.signature;
    assert has_function_privilege('anon', f.signature, 'execute') = f.allow_anon
      and has_function_privilege('authenticated', f.signature, 'execute') = f.allow_authenticated
      and not has_function_privilege('service_role', f.signature, 'execute'), f.signature;
  end loop;
end $$;

do $$
declare
  team uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid();
  ev uuid;
  past_event uuid;
  intake uuid;
  mother text;
  result jsonb;
  payload jsonb;
  child_expiry timestamptz;
  claim_operation uuid := gen_random_uuid();
  child_token text;
  today_jst date := (clock_timestamp() at time zone 'Asia/Tokyo')::date;
  last_day date := today_jst + 10;
  midnight_end timestamptz := (last_day + time '00:05:06.123456') at time zone 'Asia/Tokyo';
  later_end timestamptz := midnight_end + interval '1 day';
  day_end timestamptz := (last_day + time '23:59:59') at time zone 'Asia/Tokyo';
  scenario record;
  mode text;
  claim_started timestamptz;
  claim_finished timestamptz;
begin
  insert into auth.users(id) values (owner_id);
  insert into public.teams(id,name,created_by) values (team,'Intake event end rollback fixture',owner_id);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name)
    values (team,owner_id,'owner','member','Owner');

  for scenario in select * from (values
    ('undated', null::date, null::time, null::time, null::timestamptz, null::timestamptz, false),
    ('event timestamp alone', null, null, null, midnight_end, midnight_end, false),
    ('last day without hours', last_day, null, null, null, day_end, false),
    ('event timestamp before last day', last_day, null, null, midnight_end - interval '1 day', day_end, false),
    ('event timestamp on last JST day', last_day, null, null, midnight_end, midnight_end, false),
    ('event timestamp after last day', last_day, null, null, later_end, later_end, false),
    ('closing time', last_day, time '10:00', time '16:30', later_end,
      (last_day + time '16:30') at time zone 'Asia/Tokyo', false),
    ('overnight closing time', last_day, time '22:00', time '02:00', later_end,
      ((last_day + 1) + time '02:00') at time zone 'Asia/Tokyo', false),
    ('past last day', today_jst - 2, null, null, null,
      ((today_jst - 2) + time '23:59:59') at time zone 'Asia/Tokyo', true),
    ('past event timestamp', null, null, null, midnight_end - interval '20 days', midnight_end - interval '20 days', true),
    ('past closing time', today_jst - 1, time '10:00', time '16:30', later_end,
      ((today_jst - 1) + time '16:30') at time zone 'Asia/Tokyo', true)
  ) as cases(label, day, open_time, close_time, ends_at, expected, closed) loop
    ev := gen_random_uuid();
    insert into public.events(team_id,id,name,starts_at,ends_at)
      values (team,ev,scenario.label,scenario.ends_at - interval '1 day',scenario.ends_at);
    if scenario.day is not null then
      insert into public.event_days(team_id,event_id,day,open_time,close_time) values
        (team,ev,scenario.day - 1,time '10:00',time '12:00'),
        (team,ev,scenario.day,scenario.open_time,scenario.close_time);
    end if;
    perform pg_temp.actor(owner_id);
    set local role authenticated;
    payload := '{"childExpiryMode":"until_event_end"}';
    if scenario.closed then
      payload := payload || '{"verificationMode":"passcode","passcode":"Fixture Secret"}'::jsonb;
    end if;
    result := public.create_customer_portal_intake_link(team,ev,gen_random_uuid(),payload);
    intake := (result#>>'{intakeLink,intakeId}')::uuid;
    mother := result->>'token';
    assert result#>>'{intakeLink,childExpiryMode}' = 'until_event_end'
      and result#>'{intakeLink,childExpiryDays}' = 'null'::jsonb, scenario.label;

    if scenario.label = 'undated' then
      perform pg_temp.expect_err(format('select public.create_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L)',
        team,ev,payload || '{"childExpiryDays":3}'::jsonb),'22023');
      result := public.update_customer_portal_intake_link(team,ev,gen_random_uuid(),intake,1,
        '{"childExpiryMode":"days","childExpiryDays":3}');
      assert result#>>'{intakeLink,childExpiryDays}' = '3', 'set day count';
      perform pg_temp.expect_err(format('select public.update_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L,2,%L)',
        team,ev,intake,payload || '{"childExpiryDays":3}'::jsonb),'22023');
      result := public.update_customer_portal_intake_link(team,ev,gen_random_uuid(),intake,2,payload);
      assert result#>>'{intakeLink,childExpiryMode}' = 'until_event_end'
        and result#>'{intakeLink,childExpiryDays}' = 'null'::jsonb, 'switch clears previously stored days';
      reset role;
      perform pg_temp.expect_err(format('update private.customer_portal_intake_links set child_expiry_days=3 where id=%L',intake),'23514');
      perform pg_temp.expect_err(format('update private.customer_portal_intake_links set child_expiry_mode=''unknown'' where id=%L',intake),'23514');
      perform pg_temp.expect_err(format('update private.customer_portal_intake_links set child_expiry_mode=''days'' where id=%L',intake),'23514');
      perform pg_temp.expect_err(format('update private.customer_portal_intake_links set child_expiry_mode=''days'',child_expiry_days=366 where id=%L',intake),'23514');
      perform pg_temp.expect_err(format('insert into private.customer_portal_intake_links
        (team_id,event_id,created_by,updated_by,token_hash,token_hint,child_expiry_mode,child_expiry_days)
        values (%L,%L,%L,%L,private.customer_portal_random(),''1234'',''until_event_end'',3)',team,ev,owner_id,owner_id),'23514');
      set local role authenticated;
    end if;

    result := public.list_customer_portal_links(team,ev);
    assert result ? 'eventEndsAt' and (result->>'eventEndsAt')::timestamptz is not distinct from scenario.expected, scenario.label;
    assert result#>>'{extendedIntakeLinks,0,childExpiryMode}' = 'until_event_end'
      and result#>'{extendedIntakeLinks,0,childExpiryDays}' = 'null'::jsonb, scenario.label;
    assert result->'intakeLinks' = jsonb_set(result->'extendedIntakeLinks','{0,childExpiryMode}','"never"'), scenario.label;
    perform pg_temp.actor(null);
    set local role anon;
    result := public.customer_portal_intake_snapshot(mother,'snapshot-visitor');
    if scenario.closed then
      past_event := ev;
      assert result->'available' = 'false'::jsonb and result->>'unavailableReason' = 'event_closed', scenario.label;
      perform pg_temp.expect_err(format('select public.customer_portal_intake_claim(%L,gen_random_uuid(),''Buyer'',''Fixture Secret'',''claim-visitor'')',
        mother),'23514','Event closed.');
      reset role;
      assert (select visit_count = 0 and claim_count = 0 from private.customer_portal_intake_links where id = intake), scenario.label;
      assert not exists (select from private.customer_portal_links where source_intake_id = intake), scenario.label;
    else
      assert result->'available' = 'true'::jsonb, scenario.label;
      result := public.customer_portal_intake_claim(mother,gen_random_uuid(),'Buyer',null,'claim-visitor');
      assert result->'ok' = 'true'::jsonb, scenario.label;
      reset role;
      select l.expires_at into strict child_expiry from private.customer_portal_links l
        where l.id = (result->>'linkId')::uuid and l.source_intake_id = intake;
      assert child_expiry is not distinct from scenario.expected, scenario.label;
    end if;
  end loop;

  -- Shortening the schedule closes new claims but preserves the issued child's receipt.
  ev := gen_random_uuid();
  insert into public.events(team_id,id,name,starts_at,ends_at)
    values (team,ev,'Shortened schedule',midnight_end - interval '1 day',midnight_end);
  perform pg_temp.actor(owner_id);
  set local role authenticated;
  result := public.create_customer_portal_intake_link(team,ev,gen_random_uuid(),'{"childExpiryMode":"until_event_end"}');
  intake := (result#>>'{intakeLink,intakeId}')::uuid;
  mother := result->>'token';
  perform pg_temp.actor(null);
  set local role anon;
  result := public.customer_portal_intake_claim(mother,claim_operation,'Buyer',null,'original-visitor');
  child_token := result->>'token';
  assert result->'ok' = 'true'::jsonb and child_token is not null, 'initial claim';
  reset role;
  update public.events set starts_at = now() - interval '2 days', ends_at = now() - interval '1 day'
    where (team_id,id) = (team,ev);
  assert private.customer_portal_event_end_at(team,ev) < clock_timestamp(), 'shortened event cutoff';
  assert (select expires_at = midnight_end and expires_at > clock_timestamp() from private.customer_portal_links
    where source_intake_id = intake), 'issued child still valid';
  set local role anon;
  result := public.customer_portal_intake_claim(mother,claim_operation,'Buyer',null,'original-visitor');
  assert result->'ok' = 'true'::jsonb and result->>'token' = child_token, 'replay returns the issued token';
  perform pg_temp.expect_err(format('select public.customer_portal_intake_claim(%L,gen_random_uuid(),''Buyer'',null,''new-visitor'')',
    mother),'23514','Event closed.');
  reset role;
  assert (select claim_count = 1 and visit_count = 1 from private.customer_portal_intake_links where id = intake),
    'replay and rejected claim preserve counts';

  -- A past event end must not close intake for the three existing modes.
  foreach mode in array array['inherit','days','never'] loop
    perform pg_temp.actor(owner_id);
    set local role authenticated;
    payload := jsonb_build_object('expiresAt',later_end,'childExpiryMode',mode);
    if mode = 'days' then payload := payload || '{"childExpiryDays":3}'::jsonb; end if;
    result := public.create_customer_portal_intake_link(team,past_event,gen_random_uuid(),payload);
    intake := (result#>>'{intakeLink,intakeId}')::uuid;
    mother := result->>'token';
    perform pg_temp.actor(null);
    set local role anon;
    assert public.customer_portal_intake_snapshot(mother,'legacy-visitor')->'available' = 'true'::jsonb, mode;
    claim_started := clock_timestamp();
    result := public.customer_portal_intake_claim(mother,gen_random_uuid(),mode,null,'legacy-visitor');
    claim_finished := clock_timestamp();
    reset role;
    select l.expires_at into strict child_expiry from private.customer_portal_links l
      where l.id = (result->>'linkId')::uuid and l.source_intake_id = intake;
    case mode
      when 'inherit' then assert child_expiry = later_end, mode;
      when 'days' then assert child_expiry between claim_started + interval '3 days' and claim_finished + interval '3 days', mode;
      when 'never' then assert child_expiry is null, mode;
    end case;
  end loop;
end $$;

select 'customer portal intake until event end verification passed' as verification;
rollback;
