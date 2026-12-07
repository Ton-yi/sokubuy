begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';
set local plpgsql.check_asserts = on;
set local time zone 'UTC';

create function pg_temp.expect_err(stmt text, expected text, message text default null) returns void
language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = expected and (message is null or sqlerrm = message) then return; end if;
    raise exception 'Expected % (%), received % (%) for: %', expected, message, sqlstate, sqlerrm, stmt;
  end;
  raise exception 'Expected SQLSTATE % (%) but succeeded for: %', expected, message, stmt;
end $$;

create function pg_temp.set_actor(actor uuid, anonymous boolean default false) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(actor::text, ''), true);
  perform set_config('request.jwt.claims', case when actor is null
    then '{"role":"anon"}'
    else jsonb_build_object('sub', actor, 'role', 'authenticated', 'is_anonymous', anonymous)::text
  end, true);
end $$;

-- 1. Verify function security attributes, volatility, search_path, and role privileges
do $$
declare
  f record;
begin
  for f in select * from (values
    ('private.customer_portal_event_start_at(uuid,uuid)', false, 's', false, false),
    ('private.customer_portal_parse_timestamptz(jsonb)', false, 's', false, false),
    ('private.customer_portal_profile_json(private.customer_portal_profiles)', false, 's', false, false),
    ('private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb)', true, 'v', false, true),
    ('private.customer_portal_intake_summary(private.customer_portal_intake_links)', false, 's', false, false),
    ('private.customer_portal_apply_intake_payload(private.customer_portal_intake_links,jsonb,uuid)', false, 'v', false, false),
    ('private.customer_portal_manage_intake(uuid,uuid,uuid,uuid,integer,jsonb,text)', false, 'v', false, false),
    ('public.customer_portal_intake_snapshot(text,text)', true, 'v', true, true),
    ('public.customer_portal_intake_claim(text,uuid,text,text,text)', true, 'v', true, true),
    ('private.list_customer_portal_links(uuid,uuid)', true, 'v', false, true)
  ) as funcs(signature, definer, volatility, allow_anon, allow_authenticated) loop
    assert (
      select p.prosecdef = f.definer
        and p.provolatile::text = f.volatility
        and p.proconfig = array['search_path=""']
        and not exists (
          select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'
        )
      from pg_proc p where p.oid = f.signature::regprocedure
    ), 'Security metadata mismatch for ' || f.signature;
    assert has_function_privilege('anon', f.signature, 'execute') = f.allow_anon
      and has_function_privilege('authenticated', f.signature, 'execute') = f.allow_authenticated
      and not has_function_privilege('service_role', f.signature, 'execute'),
      'Privilege mismatch for ' || f.signature;
  end loop;
end $$;

-- 2. End-to-end verification of 3-scope profiles, cross-event reuse, intake expiry modes,
--    server-side team/event redaction, and PR #69/#70 quick-presets hardening preservation.
do $$
declare
  v_team uuid := gen_random_uuid();
  ev1 uuid := gen_random_uuid();
  ev2 uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid();
  guest_ev2 uuid := gen_random_uuid();
  revoked_lead uuid := gen_random_uuid();

  secret_team_name constant text := 'SecretTeamNameV050';
  secret_ev1_name constant text := 'SecretEventOneV050';
  secret_ev2_name constant text := 'SecretEventTwoV050';

  base_policy jsonb := private.customer_portal_default_field_policy();
  base_notice jsonb := '{"enabled":false,"title":"","body":"","images":[]}'::jsonb;
  today_jst date := (clock_timestamp() at time zone 'Asia/Tokyo')::date;
  ev1_day date := today_jst + 15;
  ev2_day1 date := today_jst + 20;
  ev2_day2 date := today_jst + 21;
  exact_ts timestamptz := date_trunc('second', clock_timestamp() + interval '12 days');
  mother_ts timestamptz := date_trunc('second', clock_timestamp() + interval '10 days');
  custom_exact_ts timestamptz := date_trunc('second', clock_timestamp() + interval '14 days');

  res jsonb;
  listing jsonb;
  snap jsonb;
  p_existing uuid;
  p_new uuid;
  p_intake uuid;
  p_ev2 uuid;

  intake_id uuid;
  mother_token text;
  child_token text;
  child_expiry timestamptz;
  claim_started timestamptz;
  claim_finished timestamptz;
  offset_val integer;
  combo record;
begin
  insert into auth.users(id, is_anonymous) values (owner_id, false), (guest_ev2, false), (revoked_lead, false);
  insert into public.teams(id, name, created_by) values (v_team, secret_team_name, owner_id);
  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (v_team, owner_id, 'owner', 'member', 'active', 'Owner'),
    (v_team, guest_ev2, 'member', 'event_guest', 'active', 'Guest Ev2'),
    (v_team, revoked_lead, 'member', 'member', 'active', 'Revoked Lead');

  insert into public.events(team_id, id, name, membership_mode) values
    (v_team, ev1, secret_ev1_name, 'selected'),
    (v_team, ev2, secret_ev2_name, 'selected');
  insert into public.event_days(team_id, event_id, day, open_time, close_time) values
    (v_team, ev1, ev1_day, time '10:00', time '16:00'),
    (v_team, ev2, ev2_day1, time '09:30', time '16:00'),
    (v_team, ev2, ev2_day2, time '10:00', time '17:00');
  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (v_team, ev1, owner_id, 'owner', 'active'),
    (v_team, ev2, owner_id, 'owner', 'active'),
    (v_team, ev2, guest_ev2, 'lead', 'active'),
    (v_team, ev1, revoked_lead, 'lead', 'revoked'),
    (v_team, ev2, revoked_lead, 'lead', 'active');

  -- ==========================================================================
  -- A. 3-scope profile isolation, full expiry modes, label rejection, teamProfiles
  -- ==========================================================================
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);

  -- Reject forbidden `label` key on profile save
  perform pg_temp.expect_err(format(
    'select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L::jsonb)',
    v_team, ev1,
    jsonb_build_object(
      'scopeKind', 'public_intake', 'name', 'Has Label', 'label', 'Mother Remark',
      'fieldPolicy', base_policy, 'notice', base_notice
    )::text
  ), '22023');

  -- Reject invalid expiry combinations
  perform pg_temp.expect_err(format(
    'select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L::jsonb)',
    v_team, ev1,
    jsonb_build_object(
      'scopeKind', 'existing_customer', 'name', 'Bad Exact', 'expiryMode', 'exact_datetime',
      'expiryExactAt', null, 'fieldPolicy', base_policy, 'notice', base_notice
    )::text
  ), '22023');
  perform pg_temp.expect_err(format(
    'select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L::jsonb)',
    v_team, ev1,
    jsonb_build_object(
      'scopeKind', 'existing_customer', 'name', 'Bad Days', 'expiryMode', 'days',
      'defaultExpiryDays', null, 'fieldPolicy', base_policy, 'notice', base_notice
    )::text
  ), '22023');
  perform pg_temp.expect_err(format(
    'select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L::jsonb)',
    v_team, ev1,
    jsonb_build_object(
      'name', 'Bad Legacy Zero', 'defaultExpiryDays', 0, 'fieldPolicy', base_policy, 'notice', base_notice
    )::text
  ), '22023');

  -- Same friendly name 'Standard' + isDefault=true allowed independently in all 3 scopes!
  res := public.save_customer_portal_profile(v_team, ev1, gen_random_uuid(), null, null, jsonb_build_object(
    'scopeKind', 'existing_customer', 'name', 'Standard', 'isDefault', true, 'accessMode', 'editable',
    'expiryMode', 'days', 'defaultExpiryDays', 14, 'fieldPolicy', base_policy, 'notice', base_notice
  ));
  p_existing := (res#>>'{profile,profileId}')::uuid;
  assert res#>>'{profile,scopeKind}' = 'existing_customer'
    and res#>>'{profile,expiryMode}' = 'days'
    and (res#>>'{profile,defaultExpiryDays}')::int = 14
    and res#>'{profile,expiryExactAt}' = 'null'::jsonb
    and res#>>'{profile,sourceEventId}' = ev1::text
    and (res#>>'{profile,isDefault}')::boolean = true;

  res := public.save_customer_portal_profile(v_team, ev1, gen_random_uuid(), null, null, jsonb_build_object(
    'scopeKind', 'new_customer', 'name', 'Standard', 'isDefault', true, 'accessMode', 'editable',
    'expiryMode', 'exact_datetime', 'expiryExactAt', to_char(exact_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'fieldPolicy', base_policy, 'notice', base_notice
  ));
  p_new := (res#>>'{profile,profileId}')::uuid;
  assert res#>>'{profile,scopeKind}' = 'new_customer'
    and res#>>'{profile,expiryMode}' = 'exact_datetime'
    and res#>'{profile,defaultExpiryDays}' = 'null'::jsonb
    and (res#>>'{profile,expiryExactAt}')::timestamptz = exact_ts
    and (res#>>'{profile,isDefault}')::boolean = true;

  res := public.save_customer_portal_profile(v_team, ev1, gen_random_uuid(), null, null, jsonb_build_object(
    'scopeKind', 'public_intake', 'name', 'Standard', 'isDefault', true, 'accessMode', 'editable',
    'expiryMode', 'until_event_end',
    'intakeChildExpiryMode', 'follow_mother', 'intakeChildExpiryOffsetDays', -2,
    'intakeShowTeamName', true, 'intakeShowEventName', false,
    'fieldPolicy', base_policy, 'notice', base_notice
  ));
  p_intake := (res#>>'{profile,profileId}')::uuid;
  assert res#>>'{profile,scopeKind}' = 'public_intake'
    and res#>>'{profile,expiryMode}' = 'until_event_end'
    and res#>'{profile,defaultExpiryDays}' = 'null'::jsonb
    and res#>'{profile,expiryExactAt}' = 'null'::jsonb
    and res#>>'{profile,intakeChildExpiryMode}' = 'follow_mother'
    and (res#>>'{profile,intakeChildExpiryOffsetDays}')::int = -2
    and (res#>>'{profile,intakeShowTeamName}')::boolean = true
    and (res#>>'{profile,intakeShowEventName}')::boolean = false
    and (res#>>'{profile,isDefault}')::boolean = true;

  -- Duplicate name within the SAME scope still raises 23505
  perform pg_temp.expect_err(format(
    'select public.save_customer_portal_profile(%L,%L,gen_random_uuid(),null,null,%L::jsonb)',
    v_team, ev1,
    jsonb_build_object(
      'scopeKind', 'public_intake', 'name', ' STANDARD ', 'fieldPolicy', base_policy, 'notice', base_notice
    )::text
  ), '23505');

  -- Legacy update on p_intake omitting new scope/expiry/intake fields preserves them (including until_event_end)!
  res := public.save_customer_portal_profile(v_team, ev1, gen_random_uuid(), p_intake, 1, jsonb_build_object(
    'name', 'Standard', 'description', 'Updated via legacy payload', 'isDefault', true, 'accessMode', 'editable',
    'defaultExpiryDays', null, 'fieldPolicy', base_policy, 'notice', base_notice
  ));
  assert res#>>'{profile,scopeKind}' = 'public_intake'
    and res#>>'{profile,expiryMode}' = 'until_event_end'
    and res#>>'{profile,intakeChildExpiryMode}' = 'follow_mother'
    and (res#>>'{profile,intakeChildExpiryOffsetDays}')::int = -2
    and (res#>>'{profile,intakeShowTeamName}')::boolean = true
    and (res#>>'{profile,intakeShowEventName}')::boolean = false;

  -- All 3 defaults remain true simultaneously (one per scope)
  reset role;
  assert (select count(*) = 3 from private.customer_portal_profiles p
    where (p.team_id, p.event_id) = (v_team, ev1) and p.archived_at is null and p.is_default),
    'Each scope must maintain its own independent default.';
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);

  -- Create an Event 2 profile
  res := public.save_customer_portal_profile(v_team, ev2, gen_random_uuid(), null, null, jsonb_build_object(
    'scopeKind', 'existing_customer', 'name', 'Ev2 Profile', 'isDefault', true, 'accessMode', 'editable',
    'expiryMode', 'never', 'fieldPolicy', base_policy, 'notice', base_notice
  ));
  p_ev2 := (res#>>'{profile,profileId}')::uuid;

  -- Team member listing Event 2 sees current event profiles in `profiles`, ALL team profiles in `teamProfiles` (current event first + sourceEventName),
  -- plus teamName, eventStartsAt, eventDays!
  listing := public.list_customer_portal_links(v_team, ev2);
  assert listing->>'teamName' = secret_team_name
    and (listing->>'eventStartsAt')::timestamptz = ((ev2_day1 + time '09:30') at time zone 'Asia/Tokyo')
    and (listing->>'eventEndsAt')::timestamptz = ((ev2_day2 + time '17:00') at time zone 'Asia/Tokyo')
    and listing->'eventDays' = jsonb_build_array(to_char(ev2_day1, 'YYYY-MM-DD'), to_char(ev2_day2, 'YYYY-MM-DD'))
    and jsonb_array_length(listing->'profiles') = 1
    and listing#>>'{profiles,0,profileId}' = p_ev2::text
    and jsonb_array_length(listing->'teamProfiles') = 4
    and listing#>>'{teamProfiles,0,profileId}' = p_ev2::text
    and listing#>>'{teamProfiles,0,sourceEventName}' = secret_ev2_name
    and exists (
      select 1 from jsonb_array_elements(listing->'teamProfiles') tp
      where tp->>'profileId' = p_intake::text and tp->>'sourceEventName' = secret_ev1_name
    ),
    'Team member cross-event teamProfiles or metadata mismatch: ' || listing::text;

  -- Verify legacy profile update omitting expiryMode preserves exact_datetime (P2-2)
  res := public.save_customer_portal_profile(v_team, ev1, gen_random_uuid(), p_new, 1, jsonb_build_object(
    'name', 'Renamed Exact', 'defaultExpiryDays', null, 'fieldPolicy', base_policy, 'notice', base_notice
  ));
  assert res#>>'{profile,expiryMode}' = 'exact_datetime'
    and (res#>>'{profile,expiryExactAt}')::timestamptz = exact_ts,
    'Legacy profile update unexpectedly wiped exact_datetime: ' || res::text;

  -- Verify cross-event teamProfiles scrubs intakeDefaults passcode/answers (P2-3)
  res := public.save_customer_portal_profile(v_team, ev1, gen_random_uuid(), p_intake, 2, jsonb_build_object(
    'scopeKind', 'public_intake', 'name', 'Standard', 'isDefault', true, 'accessMode', 'editable',
    'expiryMode', 'until_event_end', 'fieldPolicy', base_policy, 'notice', base_notice,
    'intakeDefaults', jsonb_build_object(
      'maxClaims', 40, 'maxVisits', 200, 'verificationMode', 'passcode',
      'verificationQuestion', '', 'passcode', 'TOP_SECRET_EV1_CODE', 'answers', '[]'::jsonb
    )
  ));
  listing := public.list_customer_portal_links(v_team, ev2);
  assert strpos((listing->'teamProfiles')::text, 'TOP_SECRET_EV1_CODE') = 0
    and exists (
      select 1 from jsonb_array_elements(listing->'teamProfiles') tp
      where tp->>'profileId' = p_intake::text
        and tp#>>'{intakeDefaults,verificationMode}' = 'none'
        and tp#>>'{intakeDefaults,passcode}' = ''
        and (tp#>>'{intakeDefaults,maxClaims}')::int = 40
    ), 'Cross-event teamProfiles leaked intakeDefaults secret: ' || (listing->'teamProfiles')::text;

  -- Single-event guest manager on Event 2 MUST NOT see Event 1 profiles in `teamProfiles`!
  perform pg_temp.set_actor(guest_ev2);
  listing := public.list_customer_portal_links(v_team, ev2);
  assert jsonb_array_length(listing->'profiles') = 1
    and jsonb_array_length(listing->'teamProfiles') = 1
    and listing#>>'{teamProfiles,0,profileId}' = p_ev2::text
    and strpos((listing->'teamProfiles')::text, secret_ev1_name) = 0,
    'Guest manager leaked cross-event teamProfiles: ' || (listing->'teamProfiles')::text;

  -- Formal team member whose Event 1 lead membership was REVOKED MUST NOT see Event 1 profiles when listing Event 2!
  perform pg_temp.set_actor(revoked_lead);
  listing := public.list_customer_portal_links(v_team, ev2);
  assert jsonb_array_length(listing->'profiles') = 1
    and jsonb_array_length(listing->'teamProfiles') = 1
    and listing#>>'{teamProfiles,0,profileId}' = p_ev2::text
    and strpos((listing->'teamProfiles')::text, secret_ev1_name) = 0,
    'Revoked event lead leaked cross-event teamProfiles: ' || (listing->'teamProfiles')::text;

  -- ==========================================================================
  -- B. Public Intake: follow_mother (-3, 0, +5), long-term mother + offset,
  --    expired offset rejection, and custom (0/null, 7d, exact datetime)
  -- ==========================================================================
  perform pg_temp.set_actor(owner_id);

  -- B1. follow_mother with -3, 0, +5 offsets when mother has finite expiresAt
  foreach offset_val in array array[-3, 0, 5] loop
    res := public.create_customer_portal_intake_link(v_team, ev1, gen_random_uuid(), jsonb_build_object(
      'label', 'Offset ' || offset_val,
      'expiresAt', to_char(mother_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'accessMode', 'editable',
      'childExpiryMode', 'follow_mother',
      'childExpiryOffsetDays', offset_val
    ));
    intake_id := (res#>>'{intakeLink,intakeId}')::uuid;
    mother_token := res->>'token';
    assert res#>>'{intakeLink,childExpiryMode}' = 'follow_mother'
      and (res#>>'{intakeLink,childExpiryOffsetDays}')::int = offset_val
      and res#>'{intakeLink,childExpiryDays}' = 'null'::jsonb
      and res#>'{intakeLink,childExpiryExactAt}' = 'null'::jsonb;

    reset role;
    set local role anon;
    perform pg_temp.set_actor(null);
    snap := public.customer_portal_intake_snapshot(mother_token, 'vis-off-' || offset_val);
    assert (snap->>'available')::boolean = true;
    res := public.customer_portal_intake_claim(mother_token, gen_random_uuid(), 'Cust ' || offset_val, null, 'vis-off-' || offset_val);
    assert (res->>'ok')::boolean = true;
    reset role;
    select l.expires_at into strict child_expiry from private.customer_portal_links l where l.id = (res->>'linkId')::uuid;
    assert child_expiry = mother_ts + make_interval(days => offset_val),
      format('Offset %s mismatch: got %s expected %s', offset_val, child_expiry, mother_ts + make_interval(days => offset_val));
    set local role authenticated;
    perform pg_temp.set_actor(owner_id);
  end loop;

  -- B2. Mother long-term (expiresAt: null) + non-zero offset => allowed & derives child expires_at = null
  res := public.create_customer_portal_intake_link(v_team, ev1, gen_random_uuid(), jsonb_build_object(
    'label', 'Long-term mother with offset',
    'expiresAt', null,
    'accessMode', 'editable',
    'childExpiryMode', 'follow_mother',
    'childExpiryOffsetDays', -7
  ));
  mother_token := res->>'token';
  assert (res#>>'{intakeLink,childExpiryOffsetDays}')::int = -7;

  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  res := public.customer_portal_intake_claim(mother_token, gen_random_uuid(), 'LongTerm Cust', null, 'vis-longterm');
  reset role;
  select l.expires_at into strict child_expiry from private.customer_portal_links l where l.id = (res->>'linkId')::uuid;
  assert child_expiry is null, 'Long-term mother with offset must yield null child expiry.';

  -- B3. Negative offset already expired on create is rejected with 22023
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  perform pg_temp.expect_err(format(
    'select public.create_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L::jsonb)',
    v_team, ev1,
    jsonb_build_object(
      'label', 'Expired offset',
      'expiresAt', to_char((clock_timestamp() + interval '2 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      'accessMode', 'editable',
      'childExpiryMode', 'follow_mother',
      'childExpiryOffsetDays', -3
    )::text
  ), '22023', 'Invalid child expiry offset.');

  -- B4. follow_mother whose derived child expiry later passes => snapshot unavailable + claim raises 23514
  res := public.create_customer_portal_intake_link(v_team, ev1, gen_random_uuid(), jsonb_build_object(
    'label', 'Will pass child cutoff',
    'expiresAt', to_char((clock_timestamp() + interval '5 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'accessMode', 'editable',
    'childExpiryMode', 'follow_mother',
    'childExpiryOffsetDays', -3
  ));
  intake_id := (res#>>'{intakeLink,intakeId}')::uuid;
  mother_token := res->>'token';
  reset role;
  update private.customer_portal_intake_links il
    set expires_at = clock_timestamp() + interval '1 day'
    where il.id = intake_id;
  set local role anon;
  perform pg_temp.set_actor(null);
  snap := public.customer_portal_intake_snapshot(mother_token, 'vis-passed-offset');
  assert (snap->>'available')::boolean = false and snap->>'unavailableReason' = 'event_closed',
    'Passed derived child expiry must mark snapshot unavailable: ' || snap::text;
  perform pg_temp.expect_err(format(
    'select public.customer_portal_intake_claim(%L,gen_random_uuid(),''Late'',null,''vis-passed-offset'')',
    mother_token
  ), '23514', 'Child link expiry has passed.');

  -- B5. custom child expiry: 0/null days => long-term (null), 7 days => ~7d, exact datetime => exact match
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);

  -- custom with 0 days => null
  res := public.create_customer_portal_intake_link(v_team, ev1, gen_random_uuid(), jsonb_build_object(
    'label', 'Custom Zero', 'accessMode', 'editable', 'childExpiryMode', 'custom', 'childExpiryDays', 0
  ));
  mother_token := res->>'token';
  assert res#>>'{intakeLink,childExpiryMode}' = 'custom'
    and res#>'{intakeLink,childExpiryDays}' = 'null'::jsonb
    and res#>'{intakeLink,childExpiryExactAt}' = 'null'::jsonb;
  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  res := public.customer_portal_intake_claim(mother_token, gen_random_uuid(), 'Custom Zero Cust', null, 'vis-cz');
  reset role;
  select l.expires_at into strict child_expiry from private.customer_portal_links l where l.id = (res->>'linkId')::uuid;
  assert child_expiry is null, 'custom 0 days must produce null expires_at.';

  -- custom with 7 days => ~7 days
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  res := public.create_customer_portal_intake_link(v_team, ev1, gen_random_uuid(), jsonb_build_object(
    'label', 'Custom 7d', 'accessMode', 'editable', 'childExpiryMode', 'custom', 'childExpiryDays', 7
  ));
  intake_id := (res#>>'{intakeLink,intakeId}')::uuid;
  mother_token := res->>'token';
  assert res#>>'{intakeLink,childExpiryMode}' = 'custom'
    and (res#>>'{intakeLink,childExpiryDays}')::int = 7
    and res#>'{intakeLink,childExpiryExactAt}' = 'null'::jsonb;

  -- Check legacy intakeLinks normalizes custom + days=7 to never + null,
  -- extendedIntakeLinks normalizes custom + days=7 to legacy 'days' + 7 (for cached PR #70 PWAs),
  -- while v050IntakeLinks preserves full custom + 7!
  listing := public.list_customer_portal_links(v_team, ev1);
  assert exists (
    select 1 from jsonb_array_elements(listing->'intakeLinks') il
    where il->>'intakeId' = intake_id::text and il->>'childExpiryMode' = 'never' and il->'childExpiryDays' = 'null'::jsonb
  ) and exists (
    select 1 from jsonb_array_elements(listing->'extendedIntakeLinks') il
    where il->>'intakeId' = intake_id::text and il->>'childExpiryMode' = 'days' and (il->>'childExpiryDays')::int = 7
  ) and exists (
    select 1 from jsonb_array_elements(listing->'v050IntakeLinks') il
    where il->>'intakeId' = intake_id::text and il->>'childExpiryMode' = 'custom' and (il->>'childExpiryDays')::int = 7
  ), 'Legacy intakeLinks / extendedIntakeLinks / v050IntakeLinks normalization mismatch.';

  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  claim_started := clock_timestamp();
  res := public.customer_portal_intake_claim(mother_token, gen_random_uuid(), 'Custom 7d Cust', null, 'vis-c7');
  claim_finished := clock_timestamp();
  reset role;
  select l.expires_at into strict child_expiry from private.customer_portal_links l where l.id = (res->>'linkId')::uuid;
  assert child_expiry between claim_started + interval '7 days' and claim_finished + interval '7 days';

  -- custom with exact datetime => exact match; past exact rejected on create; later passed exact closes intake
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  perform pg_temp.expect_err(format(
    'select public.create_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L::jsonb)',
    v_team, ev1,
    jsonb_build_object(
      'label', 'Custom Past Exact', 'accessMode', 'editable', 'childExpiryMode', 'custom',
      'childExpiryExactAt', to_char((clock_timestamp() - interval '1 hour') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    )::text
  ), '22023');
  perform pg_temp.expect_err(format(
    'select public.create_customer_portal_intake_link(%L,%L,gen_random_uuid(),%L::jsonb)',
    v_team, ev1,
    jsonb_build_object(
      'label', 'Custom Both', 'accessMode', 'editable', 'childExpiryMode', 'custom',
      'childExpiryDays', 7,
      'childExpiryExactAt', to_char(custom_exact_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    )::text
  ), '22023');

  res := public.create_customer_portal_intake_link(v_team, ev1, gen_random_uuid(), jsonb_build_object(
    'label', 'Custom Exact', 'accessMode', 'editable', 'childExpiryMode', 'custom',
    'childExpiryExactAt', to_char(custom_exact_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  ));
  intake_id := (res#>>'{intakeLink,intakeId}')::uuid;
  mother_token := res->>'token';
  assert (res#>>'{intakeLink,childExpiryExactAt}')::timestamptz = custom_exact_ts
    and res#>'{intakeLink,childExpiryDays}' = 'null'::jsonb;

  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  res := public.customer_portal_intake_claim(mother_token, gen_random_uuid(), 'Custom Exact Cust', null, 'vis-ce');
  reset role;
  select l.expires_at into strict child_expiry from private.customer_portal_links l where l.id = (res->>'linkId')::uuid;
  assert child_expiry = custom_exact_ts;

  -- Simulate custom_exact_ts passing: snapshot unavailable, claim rejected, editing label keeping unchanged exact_at still works
  update private.customer_portal_intake_links il
    set child_expiry_exact_at = clock_timestamp() - interval '1 minute'
    where il.id = intake_id;
  set local role anon;
  perform pg_temp.set_actor(null);
  snap := public.customer_portal_intake_snapshot(mother_token, 'vis-ce-late');
  assert (snap->>'available')::boolean = false and snap->>'unavailableReason' = 'event_closed';
  perform pg_temp.expect_err(format(
    'select public.customer_portal_intake_claim(%L,gen_random_uuid(),''Late Exact'',null,''vis-ce-late'')',
    mother_token
  ), '23514', 'Child link expiry has passed.');
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  res := public.update_customer_portal_intake_link(v_team, ev1, gen_random_uuid(), intake_id, 1, jsonb_build_object(
    'label', 'Custom Exact Renamed'
  ));
  assert res#>>'{intakeLink,label}' = 'Custom Exact Renamed';

  -- ==========================================================================
  -- C. Server-side redaction of teamName / eventName in intake snapshot
  -- ==========================================================================
  for combo in select * from (values
    (false, false),
    (false, true),
    (true, false),
    (true, true)
  ) as c(show_team, show_event) loop
    set local role authenticated;
    perform pg_temp.set_actor(owner_id);
    res := public.create_customer_portal_intake_link(v_team, ev1, gen_random_uuid(), jsonb_build_object(
      'label', format('Redact T=%s E=%s', combo.show_team, combo.show_event),
      'accessMode', 'editable',
      'childExpiryMode', 'follow_mother',
      'showTeamName', combo.show_team,
      'showEventName', combo.show_event
    ));
    mother_token := res->>'token';
    assert (res#>>'{intakeLink,showTeamName}')::boolean = combo.show_team
      and (res#>>'{intakeLink,showEventName}')::boolean = combo.show_event;

    reset role;
    set local role anon;
    perform pg_temp.set_actor(null);
    snap := public.customer_portal_intake_snapshot(mother_token, format('vis-red-%s-%s', combo.show_team, combo.show_event));
    assert (snap->>'showTeamName')::boolean = combo.show_team
      and (snap->>'showEventName')::boolean = combo.show_event;
    if combo.show_team then
      assert snap->>'teamName' = secret_team_name and strpos(snap::text, secret_team_name) > 0;
    else
      assert snap->'teamName' = 'null'::jsonb and strpos(snap::text, secret_team_name) = 0,
        'Team name leaked when showTeamName=false: ' || snap::text;
    end if;
    if combo.show_event then
      assert snap->>'eventName' = secret_ev1_name and strpos(snap::text, secret_ev1_name) > 0;
    else
      assert snap->>'eventName' = '' and strpos(snap::text, secret_ev1_name) = 0,
        'Event name leaked when showEventName=false: ' || snap::text;
    end if;

    -- Also verify claimed child customer_portal_snapshot respects showEventName redaction (P1-1)
    if not combo.show_event and not combo.show_team then
      res := public.customer_portal_intake_claim(mother_token, gen_random_uuid(), 'Hidden Event Child', null, 'vis-child-redact');
      child_token := res->>'token';
      snap := public.customer_portal_snapshot(child_token);
      assert (snap#>>'{portal,showEventName}')::boolean = false
        and snap#>>'{portal,eventName}' = ''
        and strpos(snap::text, secret_ev1_name) = 0,
        'Child portal snapshot leaked hidden eventName: ' || snap::text;
    end if;
    reset role;
  end loop;

  -- ==========================================================================
  -- D. Verify PR #69/#70 show_product_quick_presets hardening preserved end-to-end
  -- ==========================================================================
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  perform public.update_customer_portal_event_settings(v_team, ev1, gen_random_uuid(), 0, jsonb_build_object(
    'defaultAccessMode', 'editable', 'defaultExpiryDays', 30, 'showProductQuickPresets', false,
    'fieldPolicy', base_policy, 'notice', base_notice
  ));
  res := public.create_customer_portal_intake_link(v_team, ev1, gen_random_uuid(), jsonb_build_object(
    'label', 'PR70 Hardening Check',
    'accessMode', 'editable',
    'childExpiryMode', 'follow_mother',
    'childExpiryOffsetDays', 0,
    'showTeamName', true,
    'showEventName', true,
    'fieldPolicyOverride', base_policy,
    'showProductQuickPresets', null
  ));
  mother_token := res->>'token';
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = false
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false,
    'PR #70 fail-closed showProductQuickPresets regressed on intake create.';

  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  res := public.customer_portal_intake_claim(mother_token, gen_random_uuid(), 'Hardening Cust', null, 'vis-pr70');
  child_token := res->>'token';
  snap := public.customer_portal_snapshot(child_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb,
    'PR #69/#70 show_product_quick_presets propagation regressed on intake claim.';
  reset role;
end $$;

select 'portal presets, expiry, and markdown v0.5.0 verification passed' as verification;
rollback;
