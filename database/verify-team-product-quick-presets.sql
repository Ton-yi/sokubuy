begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';
set local plpgsql.check_asserts = on;
set local time zone 'UTC';

create function pg_temp.expect_err(stmt text, expected text) returns void
language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate = expected then return; end if;
    raise exception 'Expected SQLSTATE %, received % (%) for: %', expected, sqlstate, sqlerrm, stmt;
  end;
  raise exception 'Expected SQLSTATE % but succeeded for: %', expected, stmt;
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

-- 1. Verify function security attributes, search_path, and role privileges
do $$
declare
  f record;
begin
  for f in select * from (values
    ('private.valid_product_quick_preset_short_label(text)', false, 'i', false, false),
    ('private.valid_product_quick_preset_fill_text(text)', false, 'i', false, false),
    ('private.can_read_team_product_quick_presets(uuid,uuid,uuid)', false, 's', false, false),
    ('private.can_manage_team_product_quick_presets(uuid,uuid)', false, 's', false, false),
    ('private.team_product_quick_presets_public_json(uuid)', false, 's', false, false),
    ('private.list_team_product_quick_presets(uuid,uuid)', true, 's', false, true),
    ('public.list_team_product_quick_presets(uuid,uuid)', false, 's', false, true),
    ('private.save_team_product_quick_presets(uuid,uuid,integer,jsonb)', true, 'v', false, true),
    ('public.save_team_product_quick_presets(uuid,uuid,integer,jsonb)', false, 'v', false, true),
    ('private.customer_portal_effective_show_product_quick_presets(private.customer_portal_links)', false, 's', false, false),
    ('private.customer_portal_intake_effective_show_product_quick_presets(private.customer_portal_intake_links)', false, 's', false, false),
    ('private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer,jsonb,jsonb,text,boolean,boolean,text,jsonb,text,text,boolean)', true, 'v', false, true),
    ('private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamptz,text,jsonb,text,jsonb,text,boolean,boolean,text,jsonb,boolean)', false, 'v', false, false),
    ('private.customer_portal_apply_intake_payload(private.customer_portal_intake_links,jsonb,uuid)', false, 'v', false, false),
    (case when to_regprocedure('public.customer_portal_snapshot(text,text)') is not null then 'public.customer_portal_snapshot(text,text)' else 'public.customer_portal_snapshot(text)' end, true, 'v', true, true),
    ('public.customer_portal_intake_claim(text,uuid,text,text,text)', true, 'v', true, true)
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

  assert not has_table_privilege('anon', 'private.team_product_quick_presets', 'select')
    and not has_table_privilege('authenticated', 'private.team_product_quick_presets', 'select')
    and not has_table_privilege('anon', 'private.team_product_quick_preset_states', 'select')
    and not has_table_privilege('authenticated', 'private.team_product_quick_preset_states', 'select'),
    'Direct table access must be revoked';
end $$;

-- 2. Verify short_label and fill_text validation rules
do $$
declare
  v text;
begin
  foreach v in array array[
    '新作', '既刊', '特典', '新', 'NEW', 'SET123', 'A1新',
    '🔥', '⭐', '✨', '🆕', '❤️', '🏷️', '1️⃣', '👍🏻', '🇯🇵', '❤️‍🔥'
  ] loop
    assert private.valid_product_quick_preset_short_label(v), 'Expected valid short_label: ' || v;
  end loop;

  foreach v in array array[
    '', '   ', ' 新作', '新作 ', '新作品', 'ABCDEFG', '新作A',
    '🔥🔥', '🏷️新', '🔥新作', '🇯🇵🇺🇸', '1️⃣2️⃣', E'新\n作', E'ab\tc'
  ] loop
    assert not private.valid_product_quick_preset_short_label(v), 'Expected invalid short_label: ' || v;
  end loop;

  assert private.valid_product_quick_preset_fill_text('新作');
  assert private.valid_product_quick_preset_fill_text('新刊 ');
  assert private.valid_product_quick_preset_fill_text(' 特典付');
  assert private.valid_product_quick_preset_fill_text(repeat('あ', 120));
  assert not private.valid_product_quick_preset_fill_text('');
  assert not private.valid_product_quick_preset_fill_text('   ');
  assert not private.valid_product_quick_preset_fill_text(repeat('あ', 121));
  assert not private.valid_product_quick_preset_fill_text(E'line1\nline2');
end $$;

-- 3. End-to-end RBAC, concurrency, portal toggle inheritance, and anon isolation
do $$
declare
  team_a uuid := gen_random_uuid();
  team_b uuid := gen_random_uuid();
  ev_a uuid := gen_random_uuid();
  ev_b uuid := gen_random_uuid();
  owner_a uuid := gen_random_uuid();
  admin_a uuid := gen_random_uuid();
  lead_member_a uuid := gen_random_uuid();
  member_a uuid := gen_random_uuid();
  guest_a uuid := gen_random_uuid();
  event_guest_a uuid := gen_random_uuid();
  event_guest_lead_a uuid := gen_random_uuid();
  day_guest_a uuid := gen_random_uuid();
  event_guest_no_ev uuid := gen_random_uuid();
  revoked_a uuid := gen_random_uuid();
  owner_b uuid := gen_random_uuid();
  anon_u uuid := gen_random_uuid();
  non_admin_actor uuid;

  res jsonb;
  op1 uuid := gen_random_uuid();
  op2 uuid := gen_random_uuid();
  preset_a_id uuid;
  preset_b_id uuid;
  profile_id uuid;
  link_inherit_id uuid;
  link_inherit_token text;
  link_custom_id uuid;
  link_custom_token text;
  link_b_token text;
  link_rot_id uuid;
  link_rot_token text;
  link_rot_cust_id uuid;
  link_rot_evoff_id uuid;
  link_rot_evoff_token text;
  link_chg_off_id uuid;
  link_chg_off_token text;
  link_exp_id uuid;
  link_exp_token text;
  intake_token text;
  intake_null_id uuid;
  intake_null_token text;
  intake_inh_id uuid;
  intake_inh_off_id uuid;
  intake_exp_id uuid;
  intake_exp_token text;
  child_token text;
  snap jsonb;
  base_policy jsonb := '{"allowAdd":true,"allowRemove":true,"referenceUnitPriceMinor":"optional","maxUnitPriceMinor":"optional","priority":"optional","note":"optional"}'::jsonb;
  base_notice jsonb := '{"enabled":false,"title":"","body":"","images":[]}'::jsonb;
begin
  insert into auth.users(id, is_anonymous)
    select id, id = anon_u from unnest(array[
      owner_a, admin_a, lead_member_a, member_a, guest_a,
      event_guest_a, event_guest_lead_a, day_guest_a, event_guest_no_ev, revoked_a, owner_b, anon_u
    ]) id;

  -- Inserting new teams must auto-seed default "新作" preset
  insert into public.teams(id, name, created_by) values
    (team_a, 'Preset Team A', owner_a),
    (team_b, 'Preset Team B', owner_b);

  insert into public.team_members(team_id, user_id, role, membership_kind, status, display_name) values
    (team_a, owner_a, 'owner', 'member', 'active', 'Owner A'),
    (team_a, admin_a, 'admin', 'member', 'active', 'Admin A'),
    (team_a, lead_member_a, 'member', 'member', 'active', 'Lead Member A'),
    (team_a, member_a, 'member', 'member', 'active', 'Member A'),
    (team_a, guest_a, 'guest', 'member', 'active', 'Legacy Guest A'),
    (team_a, event_guest_a, 'member', 'event_guest', 'active', 'Event Guest A'),
    (team_a, event_guest_lead_a, 'member', 'event_guest', 'active', 'Event Guest Lead A'),
    (team_a, day_guest_a, 'member', 'event_guest', 'active', 'Day Guest A'),
    (team_a, event_guest_no_ev, 'member', 'event_guest', 'active', 'Event Guest No Ev'),
    (team_a, revoked_a, 'admin', 'member', 'revoked', 'Revoked A'),
    (team_b, owner_b, 'owner', 'member', 'active', 'Owner B');

  insert into public.events(team_id, id, name, membership_mode) values
    (team_a, ev_a, 'Event A', 'selected'),
    (team_b, ev_b, 'Event B', 'selected');
  insert into public.event_days(team_id, event_id, day) values
    (team_a, ev_a, date '2026-12-30');
  insert into public.event_members(team_id, event_id, user_id, role, status) values
    (team_a, ev_a, owner_a, 'lead', 'active'),
    (team_a, ev_a, lead_member_a, 'lead', 'active'),
    (team_a, ev_a, event_guest_a, 'runner', 'active'),
    (team_a, ev_a, event_guest_lead_a, 'lead', 'active'),
    (team_b, ev_b, owner_b, 'lead', 'active');
  insert into private.event_day_members(team_id, event_id, user_id, day, active) values
    (team_a, ev_a, day_guest_a, date '2026-12-30', true);

  -- A. Verify default seed & read permissions
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  res := public.list_team_product_quick_presets(team_a);
  assert (res->>'canManage')::boolean = true
    and (res->>'revision')::integer = 1
    and jsonb_array_length(res->'presets') = 1
    and res#>>'{presets,0,shortLabel}' = '新作'
    and res#>>'{presets,0,fillText}' = '新作'
    and res#>>'{presets,0,applyMode}' = 'overwrite',
    'Default seed mismatch: ' || res::text;
  preset_a_id := (res#>>'{presets,0,id}')::uuid;

  -- Team B default seed exists independently
  perform pg_temp.set_actor(owner_b);
  res := public.list_team_product_quick_presets(team_b);
  preset_b_id := (res#>>'{presets,0,id}')::uuid;
  res := public.save_team_product_quick_presets(team_b, gen_random_uuid(), 1, jsonb_build_array(
    jsonb_build_object('shortLabel', 'B密', 'fillText', 'Team B Secret Preset', 'applyMode', 'overwrite')
  ));
  assert res#>>'{presets,0,fillText}' = 'Team B Secret Preset';
  preset_b_id := (res#>>'{presets,0,id}')::uuid;

  -- Member / event lead / legacy guest / event_guest with event access can read with canManage=false
  perform pg_temp.set_actor(member_a);
  res := public.list_team_product_quick_presets(team_a);
  assert (res->>'canManage')::boolean = false and jsonb_array_length(res->'presets') = 1;

  perform pg_temp.set_actor(lead_member_a);
  res := public.list_team_product_quick_presets(team_a, ev_a);
  assert (res->>'canManage')::boolean = false;

  perform pg_temp.set_actor(guest_a);
  res := public.list_team_product_quick_presets(team_a);
  assert (res->>'canManage')::boolean = false;

  perform pg_temp.set_actor(event_guest_a);
  perform pg_temp.expect_err(format('select public.list_team_product_quick_presets(%L)', team_a), '42501');
  res := public.list_team_product_quick_presets(team_a, ev_a);
  assert (res->>'canManage')::boolean = false and jsonb_array_length(res->'presets') = 1;

  perform pg_temp.set_actor(day_guest_a);
  perform pg_temp.expect_err(format('select public.list_team_product_quick_presets(%L)', team_a), '42501');
  res := public.list_team_product_quick_presets(team_a, ev_a);
  assert (res->>'canManage')::boolean = false and jsonb_array_length(res->'presets') = 1;

  -- Unauthorized actors cannot read
  perform pg_temp.set_actor(event_guest_no_ev);
  perform pg_temp.expect_err(format('select public.list_team_product_quick_presets(%L, %L)', team_a, ev_a), '42501');
  perform pg_temp.set_actor(revoked_a);
  perform pg_temp.expect_err(format('select public.list_team_product_quick_presets(%L)', team_a), '42501');
  perform pg_temp.set_actor(owner_b);
  perform pg_temp.expect_err(format('select public.list_team_product_quick_presets(%L)', team_a), '42501');
  perform pg_temp.set_actor(anon_u, true);
  perform pg_temp.expect_err(format('select public.list_team_product_quick_presets(%L)', team_a), '42501');

  -- Every non-owner/non-admin role (including event leads, legacy guests, event/day guests, revoked admins, other teams, and anonymous JWTs) cannot write
  foreach non_admin_actor in array array[
    lead_member_a, member_a, guest_a, event_guest_a, event_guest_lead_a,
    day_guest_a, event_guest_no_ev, revoked_a, owner_b
  ] loop
    perform pg_temp.set_actor(non_admin_actor);
    perform pg_temp.expect_err(format(
      'select public.save_team_product_quick_presets(%L, %L, 1, %L::jsonb)',
      team_a, gen_random_uuid(), '[{"shortLabel":"限","fillText":"【限定】","applyMode":"prefix"}]'
    ), '42501');
  end loop;
  perform pg_temp.set_actor(anon_u, true);
  perform pg_temp.expect_err(format(
    'select public.save_team_product_quick_presets(%L, %L, 1, %L::jsonb)',
    team_a, gen_random_uuid(), '[]'
  ), '42501');

  -- B. Admin can save, reorder, validate, idempotent replay, reject cross-team ID & stale revision
  perform pg_temp.set_actor(admin_a);
  -- Reject cross-team preset ID
  perform pg_temp.expect_err(format(
    'select public.save_team_product_quick_presets(%L, %L, 1, %L::jsonb)',
    team_a, gen_random_uuid(),
    jsonb_build_array(jsonb_build_object('id', preset_b_id, 'shortLabel', '盗', 'fillText', 'stolen', 'applyMode', 'overwrite'))::text
  ), '22023');
  -- Reject > 6 bytes non-emoji shortLabel
  perform pg_temp.expect_err(format(
    'select public.save_team_product_quick_presets(%L, %L, 1, %L::jsonb)',
    team_a, gen_random_uuid(), '[{"shortLabel":"新作品","fillText":"新作品","applyMode":"overwrite"}]'
  ), '22023');

  res := public.save_team_product_quick_presets(team_a, op1, 1, jsonb_build_array(
    jsonb_build_object('id', preset_a_id, 'shortLabel', '新作', 'fillText', '新作', 'applyMode', 'overwrite'),
    jsonb_build_object('shortLabel', '🏷️', 'fillText', '【限定】', 'applyMode', 'prefix'),
    jsonb_build_object('shortLabel', '特典', 'fillText', ' （特典付）', 'applyMode', 'suffix')
  ));
  assert (res->>'revision')::integer = 2
    and jsonb_array_length(res->'presets') = 3
    and res#>>'{presets,0,id}' = preset_a_id::text
    and res#>>'{presets,1,shortLabel}' = '🏷️'
    and res#>>'{presets,2,fillText}' = ' （特典付）',
    'Admin save mismatch: ' || res::text;

  -- Idempotent replay with same op1 & payload succeeds
  res := public.save_team_product_quick_presets(team_a, op1, 1, jsonb_build_array(
    jsonb_build_object('id', preset_a_id, 'shortLabel', '新作', 'fillText', '新作', 'applyMode', 'overwrite'),
    jsonb_build_object('shortLabel', '🏷️', 'fillText', '【限定】', 'applyMode', 'prefix'),
    jsonb_build_object('shortLabel', '特典', 'fillText', ' （特典付）', 'applyMode', 'suffix')
  ));
  assert (res->>'revision')::integer = 2;

  -- Same op1 with different payload raises 23505
  perform pg_temp.expect_err(format(
    'select public.save_team_product_quick_presets(%L, %L, 1, %L::jsonb)',
    team_a, op1, '[]'
  ), '23505');

  -- Stale revision raises PT409
  perform pg_temp.expect_err(format(
    'select public.save_team_product_quick_presets(%L, %L, 1, %L::jsonb)',
    team_a, gen_random_uuid(), '[]'
  ), 'PT409');

  -- Reorder: move 特典 first, 新作 last
  res := public.save_team_product_quick_presets(team_a, op2, 2, jsonb_build_array(
    jsonb_build_object('id', (res#>>'{presets,2,id}')::uuid, 'shortLabel', '特典', 'fillText', ' （特典付）', 'applyMode', 'suffix'),
    jsonb_build_object('id', (res#>>'{presets,1,id}')::uuid, 'shortLabel', '🏷️', 'fillText', '【限定】', 'applyMode', 'prefix'),
    jsonb_build_object('id', preset_a_id, 'shortLabel', '新作', 'fillText', '新作', 'applyMode', 'overwrite')
  ));
  assert (res->>'revision')::integer = 3
    and res#>>'{presets,0,shortLabel}' = '特典'
    and (res#>>'{presets,0,sortOrder}')::integer = 0
    and res#>>'{presets,2,shortLabel}' = '新作'
    and (res#>>'{presets,2,sortOrder}')::integer = 2;

  -- C. Portal profiles, event settings, single links, intake links & anon isolation
  perform pg_temp.set_actor(owner_a);

  -- Save profile with showProductQuickPresets = false
  res := public.save_customer_portal_profile(team_a, ev_a, gen_random_uuid(), null, null, jsonb_build_object(
    'name', 'No Presets Profile', 'description', '', 'isDefault', false, 'accessMode', 'editable',
    'defaultExpiryDays', 30, 'showProductQuickPresets', false, 'fieldPolicy', base_policy, 'notice', base_notice
  ));
  profile_id := (res#>>'{profile,profileId}')::uuid;
  assert (res#>>'{profile,showProductQuickPresets}')::boolean = false;

  -- Create inheriting link (default event settings -> show = true)
  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), null, 'Customer Inherit', 'editable', null, false, null, null,
    null, null, 'keep', null, false, 'keep', null, 'inherit', 'inherit', null
  );
  link_inherit_id := (res#>>'{link,linkId}')::uuid;
  link_inherit_token := res->>'token';
  assert (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = true;

  -- Create custom link with showProductQuickPresets = false
  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), null, 'Customer Custom Off', 'editable', null, false, null, null,
    base_policy, null, 'keep', null, false, 'keep', null, 'custom', 'inherit', false
  );
  link_custom_id := (res#>>'{link,linkId}')::uuid;
  link_custom_token := res->>'token';
  assert (res#>>'{link,showProductQuickPresets}')::boolean = false
    and (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false;

  -- Create public intake mother link with custom policy & showProductQuickPresets = false
  res := public.create_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), jsonb_build_object(
    'label', 'Intake No Presets', 'accessMode', 'editable', 'childExpiryMode', 'never',
    'fieldPolicyOverride', base_policy, 'showProductQuickPresets', false
  ));
  intake_token := res->>'token';
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = false
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false;

  -- Create Team B link for cross-team isolation check
  perform pg_temp.set_actor(owner_b);
  res := public.create_customer_portal_link(team_b, ev_b, gen_random_uuid(), null, 'Customer B', 'editable');
  link_b_token := res->>'token';

  -- Switch to anon role for portal checks!
  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);

  -- Anon cannot call internal team preset RPCs (read or write)
  perform pg_temp.expect_err(format('select public.list_team_product_quick_presets(%L)', team_a), '42501');
  perform pg_temp.expect_err(format(
    'select public.save_team_product_quick_presets(%L, %L, 3, %L::jsonb)',
    team_a, gen_random_uuid(), '[]'
  ), '42501');

  -- Valid Team A inheriting link (show=true) receives ONLY Team A presets with NO internal keys
  snap := public.customer_portal_snapshot(link_inherit_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = true
    and jsonb_array_length(snap#>'{portal,productQuickPresets}') = 3
    and snap#>>'{portal,productQuickPresets,0,shortLabel}' = '特典'
    and not ((snap#>'{portal,productQuickPresets,0}') ?| array['teamId', 'team_id', 'createdBy', 'updatedBy', 'createdAt', 'updatedAt'])
    and snap::text not like '%Team B Secret Preset%',
    'Anon snapshot Team A mismatch: ' || snap::text;

  -- Valid Team B link receives ONLY Team B presets, ZERO Team A presets
  snap := public.customer_portal_snapshot(link_b_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = true
    and jsonb_array_length(snap#>'{portal,productQuickPresets}') = 1
    and snap#>>'{portal,productQuickPresets,0,fillText}' = 'Team B Secret Preset'
    and snap::text not like '%（特典付）%';

  -- Custom-off link receives showProductQuickPresets=false and empty array
  snap := public.customer_portal_snapshot(link_custom_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;

  -- Claiming from intake mother link propagates showProductQuickPresets=false to child link
  res := public.customer_portal_intake_claim(intake_token, gen_random_uuid(), 'Claimed Customer', null, 'visitor-1');
  child_token := res->>'token';
  snap := public.customer_portal_snapshot(child_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;

  -- Invalid token rejected
  perform pg_temp.expect_err(format('select public.customer_portal_snapshot(%L)', repeat('0', 64)), '42501');

  -- Event default switched OFF -> inheriting link now hides presets, while custom link switched ON shows them!
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  res := public.update_customer_portal_event_settings(team_a, ev_a, gen_random_uuid(), 0, jsonb_build_object(
    'defaultAccessMode', 'editable', 'defaultExpiryDays', 30, 'showProductQuickPresets', false,
    'fieldPolicy', base_policy, 'notice', base_notice
  ));
  assert (res#>>'{eventSettings,showProductQuickPresets}')::boolean = false;

  res := public.update_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), link_custom_id, 1, 'editable', null,
    'custom', base_policy, 'keep', null, 'keep', null, null, 'keep', null, true
  );
  assert (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = true;

  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  snap := public.customer_portal_snapshot(link_inherit_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;
  snap := public.customer_portal_snapshot(link_custom_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = true
    and jsonb_array_length(snap#>'{portal,productQuickPresets}') = 3;

  -- Switching an inheriting link (event default=false) to custom with omitted p_show_product_quick_presets must NOT fail open to true,
  -- and read_only links must not expose team presets in snapshot.
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  res := public.update_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), link_inherit_id, 1, 'editable', null,
    'custom', base_policy, 'keep', null, 'keep', null, null, 'keep', null, null
  );
  assert (res#>>'{link,showProductQuickPresets}')::boolean = false
    and (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false;

  res := public.update_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), link_custom_id, 2, 'read_only', null,
    'keep', null, 'keep', null, 'keep', null, null, 'keep', null, null
  );
  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  snap := public.customer_portal_snapshot(link_inherit_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;
  snap := public.customer_portal_snapshot(link_custom_token);
  assert (snap#>>'{portal,effectiveCanEdit}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;

  -- D. Hardening: mother link explicit JSON null showProductQuickPresets (P1),
  --    link rotation / switch-to-custom effective visibility preservation (P2), and expired tokens.
  -- Event default is currently OFF (`showProductQuickPresets = false`).
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);

  -- P1-1: Creating an intake mother link with custom fieldPolicyOverride + explicit JSON null showProductQuickPresets
  --       when event default is false must NOT fail open to true.
  res := public.create_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), jsonb_build_object(
    'label', 'Intake Custom Null When Event Off', 'accessMode', 'editable', 'childExpiryMode', 'never',
    'fieldPolicyOverride', base_policy, 'showProductQuickPresets', null
  ));
  intake_null_id := (res#>>'{intakeLink,intakeId}')::uuid;
  intake_null_token := res->>'token';
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = false
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false,
    'Intake create with custom policy + JSON null failed open: ' || res::text;

  -- P1-2: Creating an inheriting intake mother link when event default is false, then updating to custom
  --       with explicit JSON null showProductQuickPresets must also preserve false.
  res := public.create_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), jsonb_build_object(
    'label', 'Intake Inherit To Custom Null', 'accessMode', 'editable', 'childExpiryMode', 'never',
    'fieldPolicyOverride', null, 'showProductQuickPresets', null
  ));
  intake_inh_id := (res#>>'{intakeLink,intakeId}')::uuid;
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = true
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false;

  res := public.update_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), intake_inh_id, 1, jsonb_build_object(
    'fieldPolicyOverride', base_policy, 'showProductQuickPresets', null
  ));
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = false
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false,
    'Intake update inherit->custom with JSON null failed open: ' || res::text;

  -- P2-1: Rotating an inheriting link while event default is false and switching to custom with null toggle must preserve false.
  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), null, 'Customer Rotate Event Off', 'editable', null, false, null, null,
    null, null, 'keep', null, false, 'keep', null, 'inherit', 'inherit', null
  );
  link_rot_evoff_id := (res#>>'{link,linkId}')::uuid;
  assert (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false;

  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), (res#>>'{link,customerId}')::uuid, null, 'editable', null, true, link_rot_evoff_id, 1,
    base_policy, null, 'keep', null, null, 'keep', null, 'custom', 'keep', null
  );
  link_rot_evoff_token := res->>'token';
  assert (res#>>'{link,showProductQuickPresets}')::boolean = false
    and (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false,
    'Rotate inherit->custom while event default false failed open: ' || res::text;

  -- Verify anon claim from P1-1 intake link and anon snapshot from P2-1 rotated link stay hidden
  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  res := public.customer_portal_intake_claim(intake_null_token, gen_random_uuid(), 'Claimed Custom Null', null, 'visitor-null-1');
  snap := public.customer_portal_snapshot(res->>'token');
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;
  snap := public.customer_portal_snapshot(link_rot_evoff_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;

  -- Switch event default back ON (`showProductQuickPresets = true`) so any fail-open leaks all 3 Team A presets.
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  res := public.update_customer_portal_event_settings(team_a, ev_a, gen_random_uuid(), 1, jsonb_build_object(
    'defaultAccessMode', 'editable', 'defaultExpiryDays', 30, 'showProductQuickPresets', true,
    'fieldPolicy', base_policy, 'notice', base_notice
  ));
  assert (res#>>'{eventSettings,showProductQuickPresets}')::boolean = true;

  -- P1-3: Updating an already-custom-off intake link with explicit JSON null showProductQuickPresets
  --       (both with and without fieldPolicyOverride) must preserve false even when event default is now true.
  res := public.update_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), intake_null_id, 1, jsonb_build_object(
    'fieldPolicyOverride', base_policy, 'showProductQuickPresets', null
  ));
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = false
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false;

  res := public.update_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), intake_null_id, 2, jsonb_build_object(
    'showProductQuickPresets', null
  ));
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = false
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false;

  -- P1-4: An inheriting intake link explicitly set to showProductQuickPresets=false while event default=true:
  --       a legacy update echoing fieldPolicyOverride=null (omitting showProductQuickPresets) keeps false,
  --       switching to custom with JSON null preserves false, and switching back to inherit+null resets to true.
  res := public.create_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), jsonb_build_object(
    'label', 'Intake Inherit Explicit Off', 'accessMode', 'editable', 'childExpiryMode', 'never',
    'fieldPolicyOverride', null, 'showProductQuickPresets', false
  ));
  intake_inh_off_id := (res#>>'{intakeLink,intakeId}')::uuid;
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = false
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false;

  res := public.update_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), intake_inh_off_id, 1, jsonb_build_object(
    'label', 'Intake Inherit Explicit Off Renamed', 'fieldPolicyOverride', null
  ));
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = false
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false;

  res := public.update_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), intake_inh_off_id, 2, jsonb_build_object(
    'fieldPolicyOverride', base_policy, 'showProductQuickPresets', null
  ));
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = false
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = false;

  res := public.update_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), intake_inh_off_id, 3, jsonb_build_object(
    'fieldPolicyOverride', null, 'showProductQuickPresets', null
  ));
  assert (res#>>'{intakeLink,showProductQuickPresets}')::boolean = true
    and (res#>>'{intakeLink,effectiveShowProductQuickPresets}')::boolean = true;

  -- P2-2: Rotating an inheriting link that had showProductQuickPresets=false (while event default=true):
  --       keep-inherit rotation preserves false, inherit->custom rotation preserves false, and custom->custom rotation preserves false.
  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), null, 'Customer Rotate Inherit Off', 'editable', null, false, null, null,
    null, null, 'keep', null, false, 'keep', null, 'inherit', 'inherit', false
  );
  link_rot_id := (res#>>'{link,linkId}')::uuid;
  link_rot_cust_id := (res#>>'{link,customerId}')::uuid;
  assert (res#>>'{link,showProductQuickPresets}')::boolean = false
    and (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false;

  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), link_rot_cust_id, null, 'editable', null, true, link_rot_id, 1,
    null, null, 'keep', null, null, 'keep', null, 'keep', 'keep', null
  );
  link_rot_id := (res#>>'{link,linkId}')::uuid;
  link_rot_token := res->>'token';
  assert (res#>'{link,fieldPolicyOverride}') = 'null'::jsonb
    and (res#>>'{link,showProductQuickPresets}')::boolean = false
    and (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false,
    'Rotate keep-inherit lost showProductQuickPresets=false: ' || res::text;

  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  snap := public.customer_portal_snapshot(link_rot_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;

  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), link_rot_cust_id, null, 'editable', null, true, link_rot_id, 1,
    base_policy, null, 'keep', null, null, 'keep', null, 'custom', 'keep', null
  );
  link_rot_id := (res#>>'{link,linkId}')::uuid;
  link_rot_token := res->>'token';
  assert (res#>>'{link,showProductQuickPresets}')::boolean = false
    and (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false,
    'Rotate inherit-off->custom failed open: ' || res::text;

  -- Rotate custom-off keeping custom with omitted toggle preserves false
  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), link_rot_cust_id, null, 'editable', null, true, link_rot_id, 1,
    null, null, 'keep', null, null, 'keep', null, 'keep', 'keep', null
  );
  link_rot_token := res->>'token';
  assert (res#>>'{link,showProductQuickPresets}')::boolean = false
    and (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false;

  -- P2-3: Updating an inheriting-off link to custom via update_customer_portal_link (customer_portal_change_link)
  --       while event default is true must preserve effective false (not fail open to event default true).
  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), null, 'Customer Change Inherit Off', 'editable', null, false, null, null,
    null, null, 'keep', null, false, 'keep', null, 'inherit', 'inherit', false
  );
  link_chg_off_id := (res#>>'{link,linkId}')::uuid;
  link_chg_off_token := res->>'token';
  assert (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false;

  res := public.update_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), link_chg_off_id, 1, 'editable', null,
    'custom', base_policy, 'keep', null, 'keep', null, null, 'keep', null, null
  );
  assert (res#>>'{link,showProductQuickPresets}')::boolean = false
    and (res#>>'{link,effectiveShowProductQuickPresets}')::boolean = false,
    'Update inherit-off->custom failed open: ' || res::text;

  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  snap := public.customer_portal_snapshot(link_rot_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;
  snap := public.customer_portal_snapshot(link_chg_off_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = false
    and snap#>'{portal,productQuickPresets}' = '[]'::jsonb;

  -- Expired tokens (both single portal link and public intake mother link) must be rejected for anon.
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  res := public.create_customer_portal_link(
    team_a, ev_a, gen_random_uuid(), null, 'Customer Expiring', 'editable', clock_timestamp() + interval '1 hour', false, null, null,
    null, null, 'keep', null, false, 'keep', null, 'inherit', 'inherit', null
  );
  link_exp_id := (res#>>'{link,linkId}')::uuid;
  link_exp_token := res->>'token';

  res := public.create_customer_portal_intake_link(team_a, ev_a, gen_random_uuid(), jsonb_build_object(
    'label', 'Intake Expiring', 'accessMode', 'editable', 'childExpiryMode', 'never',
    'expiresAt', to_char((clock_timestamp() + interval '1 hour') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  ));
  intake_exp_id := (res#>>'{intakeLink,intakeId}')::uuid;
  intake_exp_token := res->>'token';

  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  snap := public.customer_portal_snapshot(link_exp_token);
  assert (snap#>>'{portal,showProductQuickPresets}')::boolean = true
    and jsonb_array_length(snap#>'{portal,productQuickPresets}') = 3;

  reset role;
  update private.customer_portal_links set expires_at = clock_timestamp() - interval '1 second' where id = link_exp_id;
  update private.customer_portal_intake_links set expires_at = clock_timestamp() - interval '1 second' where id = intake_exp_id;

  set local role anon;
  perform pg_temp.set_actor(null);
  perform pg_temp.expect_err(format('select public.customer_portal_snapshot(%L)', link_exp_token), '42501');
  perform pg_temp.expect_err(format(
    'select public.customer_portal_intake_claim(%L, %L, %L, null, %L)',
    intake_exp_token, gen_random_uuid(), 'Late Customer', 'visitor-late'
  ), '42501');

  -- Deleting ALL team presets persists empty array (does not resurrect default "新作")
  reset role;
  set local role authenticated;
  perform pg_temp.set_actor(owner_a);
  res := public.save_team_product_quick_presets(team_a, gen_random_uuid(), 3, '[]'::jsonb);
  assert (res->>'revision')::integer = 4 and res->'presets' = '[]'::jsonb;
  res := public.list_team_product_quick_presets(team_a);
  assert res->'presets' = '[]'::jsonb;

  -- Revoking link rejects anon access
  perform public.revoke_customer_portal_link(team_a, ev_a, gen_random_uuid(), link_custom_id, 3);
  reset role;
  set local role anon;
  perform pg_temp.set_actor(null);
  perform pg_temp.expect_err(format('select public.customer_portal_snapshot(%L)', link_custom_token), '42501');
  reset role;
end $$;

select 'team product quick presets verification passed' as verification;
rollback;
