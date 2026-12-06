-- Portal presets 3-scope isolation, full expiry rules, cross-event reuse,
-- public intake mother/child relative & custom expiry, and server-side
-- team/event name visibility redaction (v0.5.0 Item 5).
begin;

-- ============================================================================
-- 1. Helper Functions
-- ============================================================================

create or replace function private.customer_portal_event_start_at(p_team_id uuid, p_event_id uuid)
returns timestamptz
language sql stable security invoker set search_path = '' as $$
  select private.event_effective_start_at(p_team_id, p_event_id);
$$;
revoke all on function private.customer_portal_event_start_at(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.customer_portal_parse_timestamptz(p_value jsonb)
returns timestamptz
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_ts timestamptz;
begin
  if p_value is null or p_value = 'null'::jsonb then
    return null;
  end if;
  if jsonb_typeof(p_value) <> 'string'
    or (p_value #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([Tt ]|$)' then
    raise exception 'Invalid expiry.' using errcode = '22023';
  end if;
  begin
    v_ts := (p_value #>> '{}')::timestamptz;
  exception when invalid_datetime_format or datetime_field_overflow or invalid_parameter_value then
    raise exception 'Invalid expiry.' using errcode = '22023';
  end;
  if not isfinite(v_ts) then
    raise exception 'Invalid expiry.' using errcode = '22023';
  end if;
  return v_ts;
end $$;
revoke all on function private.customer_portal_parse_timestamptz(jsonb)
  from public, anon, authenticated, service_role;

-- ============================================================================
-- 2. Team Portal Profiles (`private.customer_portal_profiles`)
-- ============================================================================

alter table private.customer_portal_profiles
  add column scope_kind text not null default 'existing_customer'
    check (scope_kind in ('existing_customer', 'new_customer', 'public_intake')),
  add column expiry_mode text not null default 'days'
    check (expiry_mode in ('days', 'never', 'exact_datetime', 'until_event_end')),
  add column expiry_exact_at timestamptz
    check (expiry_exact_at is null or isfinite(expiry_exact_at)),
  add column intake_child_expiry_mode text not null default 'follow_mother'
    check (intake_child_expiry_mode in ('follow_mother', 'inherit', 'until_event_end', 'days', 'never', 'custom')),
  add column intake_child_expiry_offset_days integer not null default 0
    check (intake_child_expiry_offset_days between -365 and 365),
  add column intake_child_expiry_days integer
    check (intake_child_expiry_days is null or intake_child_expiry_days between 1 and 365),
  add column intake_child_expiry_exact_at timestamptz
    check (intake_child_expiry_exact_at is null or isfinite(intake_child_expiry_exact_at)),
  add column intake_show_team_name boolean not null default false,
  add column intake_show_event_name boolean not null default true;

update private.customer_portal_profiles
  set expiry_mode = case when default_expiry_days is null then 'never' else 'days' end;

alter table private.customer_portal_profiles
  add constraint customer_portal_profiles_expiry_check check (
    (expiry_mode = 'days') = (default_expiry_days is not null)
    and (expiry_mode = 'exact_datetime') = (expiry_exact_at is not null)
  ),
  add constraint customer_portal_profiles_intake_child_expiry_check check (
    not (intake_child_expiry_exact_at is not null and intake_child_expiry_days is not null)
    and (intake_child_expiry_mode <> 'days' or intake_child_expiry_days is not null)
    and (intake_child_expiry_mode in ('days', 'custom')
      or (intake_child_expiry_days is null and intake_child_expiry_exact_at is null))
    and (intake_child_expiry_mode in ('follow_mother', 'inherit')
      or intake_child_expiry_offset_days = 0)
  );

drop index private.customer_portal_profiles_unique_name;
drop index private.customer_portal_profiles_one_default;

create unique index customer_portal_profiles_unique_name
  on private.customer_portal_profiles (team_id, event_id, scope_kind, lower(btrim(name)))
  where archived_at is null;

create unique index customer_portal_profiles_one_default
  on private.customer_portal_profiles (team_id, event_id, scope_kind)
  where is_default and archived_at is null;

create index customer_portal_profiles_team_active_idx
  on private.customer_portal_profiles (team_id, is_default desc, updated_at desc, id)
  where archived_at is null;

create or replace function private.customer_portal_profile_json(p private.customer_portal_profiles)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'intakeDefaults', private.customer_portal_intake_defaults(
      p.intake_max_claims, p.intake_max_visits, p.intake_verification_mode,
      p.intake_verification_question, p.intake_verification_secret_ciphertext
    ),
    'profileId', p.id,
    'sourceEventId', p.event_id,
    'scopeKind', p.scope_kind,
    'name', p.name,
    'description', p.description,
    'isDefault', p.is_default,
    'accessMode', p.access_mode,
    'defaultExpiryDays', p.default_expiry_days,
    'expiryMode', p.expiry_mode,
    'expiryExactAt', p.expiry_exact_at,
    'intakeChildExpiryMode', p.intake_child_expiry_mode,
    'intakeChildExpiryOffsetDays', p.intake_child_expiry_offset_days,
    'intakeChildExpiryDays', p.intake_child_expiry_days,
    'intakeChildExpiryExactAt', p.intake_child_expiry_exact_at,
    'intakeShowTeamName', p.intake_show_team_name,
    'intakeShowEventName', p.intake_show_event_name,
    'allowRealtimeImport', p.allow_realtime_import,
    'cutoffLocked', p.cutoff_locked,
    'showProductQuickPresets', p.show_product_quick_presets,
    'defaultChatPermissions', private.customer_portal_active_chat_grants(p.team_id, p.event_id, p.default_chat_permissions),
    'fieldPolicy', p.field_policy,
    'notice', jsonb_build_object(
      'enabled', p.notice_enabled,
      'title', p.notice_title,
      'body', p.notice_body,
      'images', p.notice_images,
      'version', p.notice_version
    ),
    'revision', p.revision,
    'updatedAt', p.updated_at
  );
$$;
revoke all on function private.customer_portal_profile_json(private.customer_portal_profiles)
  from public, anon, authenticated, service_role;

create or replace function private.save_customer_portal_profile(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_profile_id uuid default null,
  p_expected_revision integer default null, p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id, p_event_id);
  v_scope text := 'manager:' || v_actor;
  v_hash text := private.customer_portal_payload_hash(
    jsonb_build_array(p_team_id, p_event_id, p_profile_id, p_expected_revision, p_payload)
  );
  v_result jsonb;
  v_profile private.customer_portal_profiles;
  v_notice record;
  v_scope_kind text;
  v_expiry_mode text;
  v_expiry integer;
  v_expiry_exact_at timestamptz;
  v_intake_child_mode text;
  v_intake_child_offset integer;
  v_intake_child_days integer;
  v_intake_child_exact_at timestamptz;
  v_intake_show_team_name boolean;
  v_intake_show_event_name boolean;
  v_name text;
  v_description text;
  v_is_default boolean;
  v_grants jsonb;
  v_allow_realtime boolean;
  v_cutoff_locked boolean;
  v_show_quick_presets boolean;
  v_custom_days integer;
begin
  if p_payload ? 'intakeDefaults' then v_hash := private.customer_portal_digest(v_hash); end if;
  v_result := private.customer_portal_replay(v_scope, p_operation_id, 'profile_saved', v_hash);
  if v_result ? 'cipher' then return private.customer_portal_decrypt_text(decode(v_result->>'cipher', 'hex'))::jsonb; end if;
  if v_result is not null then return v_result; end if;

  if (p_profile_id is null and p_expected_revision is not null)
    or (p_profile_id is not null and coalesce(p_expected_revision, 0) < 1)
    or jsonb_typeof(p_payload) is distinct from 'object'
    or p_payload - array[
      'scopeKind', 'name', 'description', 'isDefault', 'accessMode',
      'defaultExpiryDays', 'expiryMode', 'expiryExactAt',
      'intakeChildExpiryMode', 'intakeChildExpiryOffsetDays',
      'intakeChildExpiryDays', 'intakeChildExpiryExactAt',
      'intakeShowTeamName', 'intakeShowEventName',
      'fieldPolicy', 'notice', 'allowRealtimeImport', 'cutoffLocked',
      'showProductQuickPresets', 'defaultChatPermissions', 'intakeDefaults'
    ] <> '{}'::jsonb
    or not (p_payload ?& array['name', 'fieldPolicy', 'notice'])
    or (p_payload ? 'scopeKind' and (jsonb_typeof(p_payload->'scopeKind') <> 'string'
      or (p_payload->>'scopeKind') not in ('existing_customer', 'new_customer', 'public_intake')))
    or (p_payload ? 'isDefault' and jsonb_typeof(p_payload->'isDefault') is distinct from 'boolean')
    or (p_payload ? 'accessMode' and (p_payload->>'accessMode' in ('read_only', 'editable')) is not true)
    or (p_payload ? 'expiryMode' and (jsonb_typeof(p_payload->'expiryMode') <> 'string'
      or (p_payload->>'expiryMode') not in ('days', 'never', 'exact_datetime', 'until_event_end')))
    or (p_payload ? 'intakeChildExpiryMode' and (jsonb_typeof(p_payload->'intakeChildExpiryMode') <> 'string'
      or (p_payload->>'intakeChildExpiryMode') not in ('follow_mother', 'inherit', 'until_event_end', 'days', 'never', 'custom')))
    or (p_payload ? 'intakeShowTeamName' and jsonb_typeof(p_payload->'intakeShowTeamName') is distinct from 'boolean')
    or (p_payload ? 'intakeShowEventName' and jsonb_typeof(p_payload->'intakeShowEventName') is distinct from 'boolean')
    or (p_payload ? 'allowRealtimeImport' and jsonb_typeof(p_payload->'allowRealtimeImport') is distinct from 'boolean')
    or (p_payload ? 'cutoffLocked' and jsonb_typeof(p_payload->'cutoffLocked') is distinct from 'boolean')
    or (p_payload ? 'showProductQuickPresets' and jsonb_typeof(p_payload->'showProductQuickPresets') is distinct from 'boolean')
    or not private.customer_portal_valid_field_policy(p_payload->'fieldPolicy') then
    raise exception 'Invalid portal profile.' using errcode = '22023';
  end if;

  select t.name, t.description into strict v_name, v_description
    from private.customer_portal_parse_profile_text(p_payload->'name', p_payload->'description') t;
  v_is_default := coalesce((p_payload->>'isDefault')::boolean, false);

  select * into strict v_notice from private.customer_portal_parse_notice(p_payload->'notice', p_team_id, p_event_id, v_actor);

  if p_profile_id is not null then
    select * into v_profile from private.customer_portal_profiles
      where (team_id, event_id, id) = (p_team_id, p_event_id, p_profile_id) and archived_at is null for update;
    if not found then raise exception 'This portal profile is unavailable.' using errcode = '42501'; end if;
    if v_profile.revision is distinct from p_expected_revision then
      raise exception 'This portal profile changed. Refresh before saving.' using errcode = '40001';
    end if;
    v_scope_kind := coalesce(p_payload->>'scopeKind', v_profile.scope_kind);
  else
    v_scope_kind := coalesce(p_payload->>'scopeKind', 'existing_customer');
  end if;

  -- Resolve profile primary expiry rule (preserving exact_datetime / until_event_end on legacy updates).
  if p_payload ? 'expiryMode' then
    v_expiry_mode := p_payload->>'expiryMode';
    if v_expiry_mode = 'days' then
      if not (p_payload ? 'defaultExpiryDays') or p_payload->'defaultExpiryDays' = 'null'::jsonb then
        raise exception 'Invalid portal profile.' using errcode = '22023';
      end if;
      v_expiry := private.field_integer(p_payload->'defaultExpiryDays', 1, 365);
      if p_payload ? 'expiryExactAt' and p_payload->'expiryExactAt' <> 'null'::jsonb then
        raise exception 'Invalid portal profile.' using errcode = '22023';
      end if;
      v_expiry_exact_at := null;
    elsif v_expiry_mode = 'exact_datetime' then
      if not (p_payload ? 'expiryExactAt') or p_payload->'expiryExactAt' = 'null'::jsonb then
        raise exception 'Invalid portal profile.' using errcode = '22023';
      end if;
      v_expiry_exact_at := private.customer_portal_parse_timestamptz(p_payload->'expiryExactAt');
      v_expiry := null;
    else
      if p_payload ? 'expiryExactAt' and p_payload->'expiryExactAt' <> 'null'::jsonb then
        raise exception 'Invalid portal profile.' using errcode = '22023';
      end if;
      v_expiry := null;
      v_expiry_exact_at := null;
    end if;
  else
    if p_payload ? 'expiryExactAt' and p_payload->'expiryExactAt' <> 'null'::jsonb then
      raise exception 'Invalid portal profile.' using errcode = '22023';
    end if;
    if p_payload ? 'defaultExpiryDays' and p_payload->'defaultExpiryDays' <> 'null'::jsonb then
      v_expiry := private.field_integer(p_payload->'defaultExpiryDays', 1, 365);
      v_expiry_mode := 'days';
      v_expiry_exact_at := null;
    elsif p_profile_id is not null and v_profile.expiry_mode in ('exact_datetime', 'until_event_end') then
      v_expiry := null;
      v_expiry_mode := v_profile.expiry_mode;
      v_expiry_exact_at := v_profile.expiry_exact_at;
    else
      v_expiry := null;
      v_expiry_mode := 'never';
      v_expiry_exact_at := null;
    end if;
  end if;

  -- Resolve optional intake child-expiry and display fields (preserving existing values on legacy update).
  v_intake_child_mode := case when p_payload ? 'intakeChildExpiryMode'
    then p_payload->>'intakeChildExpiryMode'
    else coalesce(v_profile.intake_child_expiry_mode, 'follow_mother') end;

  if v_intake_child_mode = 'days' then
    if p_payload ? 'intakeChildExpiryDays' then
      if p_payload->'intakeChildExpiryDays' = 'null'::jsonb then
        raise exception 'Invalid portal profile.' using errcode = '22023';
      end if;
      v_intake_child_days := private.field_integer(p_payload->'intakeChildExpiryDays', 1, 365);
    else
      v_intake_child_days := v_profile.intake_child_expiry_days;
    end if;
    if v_intake_child_days is null then
      raise exception 'Invalid portal profile.' using errcode = '22023';
    end if;
    if p_payload ? 'intakeChildExpiryExactAt' and p_payload->'intakeChildExpiryExactAt' <> 'null'::jsonb then
      raise exception 'Invalid portal profile.' using errcode = '22023';
    end if;
    if p_payload ? 'intakeChildExpiryOffsetDays' and p_payload->'intakeChildExpiryOffsetDays' <> 'null'::jsonb
      and private.field_integer(p_payload->'intakeChildExpiryOffsetDays', -365, 365) <> 0 then
      raise exception 'Invalid portal profile.' using errcode = '22023';
    end if;
    v_intake_child_exact_at := null;
    v_intake_child_offset := 0;
  elsif v_intake_child_mode = 'custom' then
    if p_payload ? 'intakeChildExpiryOffsetDays' and p_payload->'intakeChildExpiryOffsetDays' <> 'null'::jsonb
      and private.field_integer(p_payload->'intakeChildExpiryOffsetDays', -365, 365) <> 0 then
      raise exception 'Invalid portal profile.' using errcode = '22023';
    end if;
    v_intake_child_offset := 0;
    if p_payload ? 'intakeChildExpiryExactAt' then
      v_intake_child_exact_at := private.customer_portal_parse_timestamptz(p_payload->'intakeChildExpiryExactAt');
    elsif v_profile.intake_child_expiry_mode is distinct from 'custom'
      or (p_payload ? 'intakeChildExpiryDays' and p_payload->'intakeChildExpiryDays' <> 'null'::jsonb) then
      v_intake_child_exact_at := null;
    else
      v_intake_child_exact_at := v_profile.intake_child_expiry_exact_at;
    end if;
    if p_payload ? 'intakeChildExpiryDays' then
      if p_payload->'intakeChildExpiryDays' = 'null'::jsonb then
        v_intake_child_days := null;
      else
        v_custom_days := private.field_integer(p_payload->'intakeChildExpiryDays', 0, 365);
        v_intake_child_days := nullif(v_custom_days, 0);
      end if;
    elsif v_intake_child_exact_at is not null or v_profile.intake_child_expiry_mode is distinct from 'custom' then
      v_intake_child_days := null;
    else
      v_intake_child_days := v_profile.intake_child_expiry_days;
    end if;
    if v_intake_child_exact_at is not null and v_intake_child_days is not null then
      raise exception 'Invalid portal profile.' using errcode = '22023';
    end if;
  elsif v_intake_child_mode in ('follow_mother', 'inherit') then
    if (p_payload ? 'intakeChildExpiryDays' and p_payload->'intakeChildExpiryDays' <> 'null'::jsonb)
      or (p_payload ? 'intakeChildExpiryExactAt' and p_payload->'intakeChildExpiryExactAt' <> 'null'::jsonb) then
      raise exception 'Invalid portal profile.' using errcode = '22023';
    end if;
    v_intake_child_days := null;
    v_intake_child_exact_at := null;
    if p_payload ? 'intakeChildExpiryOffsetDays' then
      v_intake_child_offset := case when p_payload->'intakeChildExpiryOffsetDays' = 'null'::jsonb then 0
        else private.field_integer(p_payload->'intakeChildExpiryOffsetDays', -365, 365) end;
    elsif v_profile.intake_child_expiry_mode in ('follow_mother', 'inherit') then
      v_intake_child_offset := coalesce(v_profile.intake_child_expiry_offset_days, 0);
    else
      v_intake_child_offset := 0;
    end if;
  else
    if (p_payload ? 'intakeChildExpiryDays' and p_payload->'intakeChildExpiryDays' <> 'null'::jsonb)
      or (p_payload ? 'intakeChildExpiryExactAt' and p_payload->'intakeChildExpiryExactAt' <> 'null'::jsonb) then
      raise exception 'Invalid portal profile.' using errcode = '22023';
    end if;
    if p_payload ? 'intakeChildExpiryOffsetDays' and p_payload->'intakeChildExpiryOffsetDays' <> 'null'::jsonb
      and private.field_integer(p_payload->'intakeChildExpiryOffsetDays', -365, 365) <> 0 then
      raise exception 'Invalid portal profile.' using errcode = '22023';
    end if;
    v_intake_child_days := null;
    v_intake_child_exact_at := null;
    v_intake_child_offset := 0;
  end if;

  v_intake_show_team_name := case when p_payload ? 'intakeShowTeamName'
    then (p_payload->>'intakeShowTeamName')::boolean else coalesce(v_profile.intake_show_team_name, false) end;
  v_intake_show_event_name := case when p_payload ? 'intakeShowEventName'
    then (p_payload->>'intakeShowEventName')::boolean else coalesce(v_profile.intake_show_event_name, true) end;

  if (p_profile_id is null or v_scope_kind is distinct from v_profile.scope_kind)
    and (select count(*) from private.customer_portal_profiles
      where (team_id, event_id, scope_kind) = (p_team_id, p_event_id, v_scope_kind)
        and archived_at is null and id is distinct from p_profile_id) >= 30 then
    raise exception 'An event can have at most 30 active portal profiles.' using errcode = '23514';
  end if;

  if exists (select from private.customer_portal_profiles
    where (team_id, event_id, scope_kind) = (p_team_id, p_event_id, v_scope_kind)
      and archived_at is null
      and id is distinct from p_profile_id
      and lower(btrim(name)) = lower(v_name)) then
    raise exception 'A portal profile with this name already exists.' using errcode = '23505';
  end if;

  if v_is_default then
    update private.customer_portal_profiles
      set is_default = false, revision = revision + 1, updated_by = v_actor, updated_at = clock_timestamp()
      where (team_id, event_id, scope_kind) = (p_team_id, p_event_id, v_scope_kind)
        and archived_at is null and is_default and id is distinct from p_profile_id;
  end if;

  v_grants := case when p_payload ? 'defaultChatPermissions' then
    private.customer_portal_parse_chat_permissions(p_team_id, p_event_id, p_payload->'defaultChatPermissions')
    else coalesce(v_profile.default_chat_permissions, '[]'::jsonb) end;
  v_allow_realtime := case when p_payload ? 'allowRealtimeImport'
    then (p_payload->>'allowRealtimeImport')::boolean else coalesce(v_profile.allow_realtime_import, true) end;
  v_cutoff_locked := case when p_payload ? 'cutoffLocked'
    then (p_payload->>'cutoffLocked')::boolean else coalesce(v_profile.cutoff_locked, false) end;
  v_show_quick_presets := case when p_payload ? 'showProductQuickPresets'
    then (p_payload->>'showProductQuickPresets')::boolean else coalesce(v_profile.show_product_quick_presets, true) end;

  if p_profile_id is null then
    insert into private.customer_portal_profiles(
      team_id, event_id, scope_kind, name, description, is_default, access_mode,
      default_expiry_days, expiry_mode, expiry_exact_at,
      intake_child_expiry_mode, intake_child_expiry_offset_days,
      intake_child_expiry_days, intake_child_expiry_exact_at,
      intake_show_team_name, intake_show_event_name,
      allow_realtime_import, cutoff_locked, show_product_quick_presets, default_chat_permissions,
      field_policy, notice_enabled, notice_title, notice_body, notice_images, notice_version, created_by, updated_by
    )
    values(
      p_team_id, p_event_id, v_scope_kind, v_name, v_description, v_is_default, coalesce(p_payload->>'accessMode', 'editable'),
      v_expiry, v_expiry_mode, v_expiry_exact_at,
      v_intake_child_mode, v_intake_child_offset,
      v_intake_child_days, v_intake_child_exact_at,
      v_intake_show_team_name, v_intake_show_event_name,
      v_allow_realtime, v_cutoff_locked, v_show_quick_presets, v_grants,
      p_payload->'fieldPolicy', v_notice.enabled, v_notice.title, v_notice.body, v_notice.images, v_notice.enabled::integer, v_actor, v_actor
    )
    returning * into v_profile;
  else
    update private.customer_portal_profiles set
      scope_kind = v_scope_kind,
      name = v_name,
      description = v_description,
      is_default = v_is_default,
      access_mode = coalesce(p_payload->>'accessMode', 'editable'),
      default_expiry_days = v_expiry,
      expiry_mode = v_expiry_mode,
      expiry_exact_at = v_expiry_exact_at,
      intake_child_expiry_mode = v_intake_child_mode,
      intake_child_expiry_offset_days = v_intake_child_offset,
      intake_child_expiry_days = v_intake_child_days,
      intake_child_expiry_exact_at = v_intake_child_exact_at,
      intake_show_team_name = v_intake_show_team_name,
      intake_show_event_name = v_intake_show_event_name,
      allow_realtime_import = v_allow_realtime,
      default_chat_permissions = v_grants,
      cutoff_locked = v_cutoff_locked,
      show_product_quick_presets = v_show_quick_presets,
      field_policy = p_payload->'fieldPolicy',
      notice_version = notice_version + case when v_notice.enabled and (not notice_enabled or notice_version = 0
        or (notice_title, notice_body, notice_images) is distinct from (v_notice.title, v_notice.body, v_notice.images)) then 1 else 0 end,
      notice_enabled = v_notice.enabled,
      notice_title = v_notice.title,
      notice_body = v_notice.body,
      notice_images = v_notice.images,
      revision = revision + 1,
      updated_by = v_actor,
      updated_at = clock_timestamp()
    where (team_id, event_id, id) = (p_team_id, p_event_id, p_profile_id)
    returning * into v_profile;
  end if;

  if p_payload ? 'intakeDefaults' then
    update private.customer_portal_profiles s set
      intake_max_claims = d.max_claims,
      intake_max_visits = d.max_visits,
      intake_verification_mode = d.verification_mode,
      intake_verification_question = d.verification_question,
      intake_verification_secret_ciphertext = d.secret
    from private.customer_portal_parse_intake_defaults(p_payload->'intakeDefaults') d
    where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.id = v_profile.id
    returning s.* into v_profile;
  end if;

  v_result := jsonb_build_object('profile', private.customer_portal_profile_json(v_profile));
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(v_scope, p_operation_id, 'profile_saved', v_hash,
      jsonb_build_object('cipher', encode(private.customer_portal_encrypt_text(v_result::text), 'hex')));
  return v_result;
end $$;
revoke all on function private.save_customer_portal_profile(uuid, uuid, uuid, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.save_customer_portal_profile(uuid, uuid, uuid, uuid, integer, jsonb) to authenticated;

-- ============================================================================
-- 3. Public Intake Mother Link (`private.customer_portal_intake_links`) & RPCs
-- ============================================================================

alter table private.customer_portal_intake_links
  add column child_expiry_offset_days integer not null default 0
    check (child_expiry_offset_days between -365 and 365),
  add column child_expiry_exact_at timestamptz
    check (child_expiry_exact_at is null or isfinite(child_expiry_exact_at)),
  add column show_team_name boolean not null default false,
  add column show_event_name boolean not null default true;

do $$
declare
  v_constraint name;
begin
  for v_constraint in
    select distinct c.conname
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a
      on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
    where c.conrelid = 'private.customer_portal_intake_links'::regclass
      and c.contype = 'c'
      and a.attname in ('child_expiry_mode', 'child_expiry_days')
  loop
    execute format('alter table private.customer_portal_intake_links drop constraint %I', v_constraint);
  end loop;
end $$;

alter table private.customer_portal_intake_links
  add constraint customer_portal_intake_links_child_expiry_mode_check
    check (child_expiry_mode in ('inherit', 'follow_mother', 'until_event_end', 'days', 'never', 'custom')),
  add constraint customer_portal_intake_links_child_expiry_consistency_check
    check (
      (child_expiry_mode = 'days'
        and child_expiry_days is not null
        and child_expiry_days between 1 and 365
        and child_expiry_exact_at is null
        and child_expiry_offset_days = 0)
      or (child_expiry_mode = 'custom'
        and not (child_expiry_days is not null and child_expiry_exact_at is not null)
        and (child_expiry_days is null or child_expiry_days between 1 and 365)
        and child_expiry_offset_days = 0)
      or (child_expiry_mode in ('inherit', 'follow_mother')
        and child_expiry_days is null
        and child_expiry_exact_at is null
        and child_expiry_offset_days between -365 and 365)
      or (child_expiry_mode in ('until_event_end', 'never')
        and child_expiry_days is null
        and child_expiry_exact_at is null
        and child_expiry_offset_days = 0)
    );

create or replace function private.customer_portal_intake_summary(i private.customer_portal_intake_links)
returns jsonb
language sql stable security invoker set search_path = '' as $$
  select private.customer_portal_intake_defaults(
    i.max_claims, i.max_visits, i.verification_mode, i.verification_question, i.verification_secret_ciphertext
  )
    || jsonb_build_object(
      'intakeId', i.id,
      'label', i.label,
      'status', case when i.revoked_at is not null then 'revoked'
        when i.expires_at <= clock_timestamp() then 'expired'
        when i.max_claims > 0 and i.claim_count >= i.max_claims then 'full'
        when i.max_visits > 0 and i.visit_count >= i.max_visits then 'visit_limit_reached'
        else 'active' end,
      'token', private.customer_portal_decrypt(i.token_ciphertext),
      'tokenHint', i.token_hint,
      'expiresAt', i.expires_at,
      'revokedAt', i.revoked_at,
      'claimCount', i.claim_count,
      'visitCount', i.visit_count,
      'activeSpawnedCount', counts.active,
      'spawnedWithRecordedCount', counts.recorded,
      'accessMode', i.access_mode,
      'childExpiryMode', i.child_expiry_mode,
      'childExpiryDays', i.child_expiry_days,
      'childExpiryOffsetDays', i.child_expiry_offset_days,
      'childExpiryExactAt', i.child_expiry_exact_at,
      'showTeamName', i.show_team_name,
      'showEventName', i.show_event_name,
      'allowRealtimeImportOverride', i.allow_realtime_import_override,
      'cutoffLocked', i.cutoff_locked,
      'showProductQuickPresets', i.show_product_quick_presets,
      'effectiveShowProductQuickPresets', private.customer_portal_intake_effective_show_product_quick_presets(i),
      'fieldPolicyOverride', i.field_policy_override,
      'effectiveFieldPolicy', coalesce(i.field_policy_override, s.field_policy, private.customer_portal_default_field_policy()),
      'noticeOverride', case when i.notice_override_enabled is not null then jsonb_build_object(
        'enabled', i.notice_override_enabled,
        'title', i.notice_override_title,
        'body', i.notice_override_body,
        'images', i.notice_override_images,
        'version', i.notice_override_version
      ) end,
      'effectiveNotice', private.customer_portal_intake_notice(i),
      'chatPermissionsOverride', i.chat_permissions_override,
      'chatPermissions', i.chat_permissions_grants,
      'effectiveChatPermissions', private.customer_portal_active_chat_grants(
        i.team_id, i.event_id,
        case when i.chat_permissions_override then i.chat_permissions_grants else s.default_chat_permissions end
      ),
      'lastClaimedAt', i.last_claimed_at,
      'lastVisitedAt', i.last_visited_at,
      'createdAt', i.created_at,
      'updatedAt', i.updated_at,
      'revision', i.revision
    )
  from (
    select
      count(*) filter (where l.revoked_at is null and (l.expires_at is null or l.expires_at > clock_timestamp())) active,
      count(*) filter (where private.customer_portal_intake_recorded(l)) recorded
    from private.customer_portal_links l
    where (l.team_id, l.event_id, l.source_intake_id) = (i.team_id, i.event_id, i.id)
  ) counts
  left join private.customer_portal_event_settings s on (s.team_id, s.event_id) = (i.team_id, i.event_id);
$$;
revoke all on function private.customer_portal_intake_summary(private.customer_portal_intake_links)
  from public, anon, authenticated, service_role;

create or replace function private.customer_portal_apply_intake_payload(
  i private.customer_portal_intake_links, p jsonb, actor uuid
) returns private.customer_portal_intake_links
language plpgsql volatile security invoker set search_path = '' as $$
declare
  defaults jsonb;
  parsed record;
  notice record;
  key text;
  prev_had_policy_override boolean;
  prev_effective_show_quick_presets boolean;
  prev_child_expiry_mode text;
  prev_child_expiry_exact_at timestamptz;
  v_custom_days integer;
  verification_keys constant text[] := array['maxClaims', 'maxVisits', 'verificationMode', 'verificationQuestion', 'passcode', 'answers'];
begin
  if jsonb_typeof(p) is distinct from 'object' or
    (p - verification_keys) - array[
      'label', 'expiresAt', 'accessMode',
      'childExpiryMode', 'childExpiryDays', 'childExpiryOffsetDays', 'childExpiryExactAt',
      'showTeamName', 'showEventName',
      'allowRealtimeImportOverride', 'cutoffLocked', 'showProductQuickPresets',
      'fieldPolicyOverride', 'noticeOverride', 'chatPermissionsOverride', 'chatPermissions'
    ] <> '{}' then
    raise exception 'Invalid intake payload.' using errcode = '22023';
  end if;
  if p ?| verification_keys then
    defaults := private.customer_portal_intake_defaults(
      i.max_claims, i.max_visits, i.verification_mode, i.verification_question, i.verification_secret_ciphertext
    );
    if p ? 'verificationMode' and (p->>'verificationMode') is distinct from i.verification_mode then
      defaults := defaults - array['verificationQuestion', 'passcode', 'answers'];
    end if;
    select * into strict parsed from private.customer_portal_parse_intake_defaults(defaults ||
      (select coalesce(jsonb_object_agg(k, v), '{}') from jsonb_each(p) x(k, v) where k = any(verification_keys)));
    i.max_claims := parsed.max_claims;
    i.max_visits := parsed.max_visits;
    i.verification_mode := parsed.verification_mode;
    i.verification_question := parsed.verification_question;
    i.verification_secret_ciphertext := parsed.secret;
  end if;
  foreach key in array array['label', 'accessMode', 'childExpiryMode'] loop
    if p ? key and jsonb_typeof(p->key) <> 'string' then raise exception 'Invalid %.', key using errcode = '22023'; end if;
  end loop;
  foreach key in array array['cutoffLocked', 'chatPermissionsOverride', 'allowRealtimeImportOverride', 'showProductQuickPresets', 'showTeamName', 'showEventName'] loop
    if p ? key and jsonb_typeof(p->key) <> 'boolean'
      and not (key in ('allowRealtimeImportOverride', 'showProductQuickPresets') and p->key = 'null'::jsonb) then
      raise exception 'Invalid %.', key using errcode = '22023';
    end if;
  end loop;

  i.label := coalesce(p->>'label', i.label);
  i.access_mode := coalesce(p->>'accessMode', i.access_mode);
  if length(i.label) > 120 or i.access_mode not in ('editable', 'read_only') then
    raise exception 'Invalid intake settings.' using errcode = '22023';
  end if;

  if p ? 'expiresAt' then
    i.expires_at := private.customer_portal_parse_timestamptz(p->'expiresAt');
    if i.expires_at is not null and i.expires_at <= clock_timestamp() then
      raise exception 'Invalid expiry.' using errcode = '22023';
    end if;
  end if;

  prev_child_expiry_mode := i.child_expiry_mode;
  prev_child_expiry_exact_at := i.child_expiry_exact_at;
  i.child_expiry_mode := coalesce(p->>'childExpiryMode', i.child_expiry_mode);

  if i.child_expiry_mode = 'days' then
    if p ? 'childExpiryDays' then
      i.child_expiry_days := case when p->'childExpiryDays' <> 'null'::jsonb
        then private.field_integer(p->'childExpiryDays', 1, 365) end;
    end if;
    if i.child_expiry_days is null then
      raise exception 'Invalid intake settings.' using errcode = '22023';
    end if;
    if p ? 'childExpiryExactAt' and p->'childExpiryExactAt' <> 'null'::jsonb then
      raise exception 'Invalid intake settings.' using errcode = '22023';
    end if;
    if p ? 'childExpiryOffsetDays' and p->'childExpiryOffsetDays' <> 'null'::jsonb
      and private.field_integer(p->'childExpiryOffsetDays', -365, 365) <> 0 then
      raise exception 'Invalid child expiry offset.' using errcode = '22023';
    end if;
    i.child_expiry_exact_at := null;
    i.child_expiry_offset_days := 0;
  elsif i.child_expiry_mode = 'custom' then
    if p ? 'childExpiryOffsetDays' and p->'childExpiryOffsetDays' <> 'null'::jsonb
      and private.field_integer(p->'childExpiryOffsetDays', -365, 365) <> 0 then
      raise exception 'Invalid child expiry offset.' using errcode = '22023';
    end if;
    i.child_expiry_offset_days := 0;
    if p ? 'childExpiryExactAt' then
      i.child_expiry_exact_at := private.customer_portal_parse_timestamptz(p->'childExpiryExactAt');
      if i.child_expiry_exact_at is not null
        and i.child_expiry_exact_at is distinct from prev_child_expiry_exact_at
        and i.child_expiry_exact_at <= clock_timestamp() then
        raise exception 'Invalid expiry.' using errcode = '22023';
      end if;
    elsif prev_child_expiry_mode is distinct from 'custom'
      or (p ? 'childExpiryDays' and p->'childExpiryDays' <> 'null'::jsonb) then
      i.child_expiry_exact_at := null;
    end if;
    if p ? 'childExpiryDays' then
      if p->'childExpiryDays' = 'null'::jsonb then
        i.child_expiry_days := null;
      else
        v_custom_days := private.field_integer(p->'childExpiryDays', 0, 365);
        i.child_expiry_days := nullif(v_custom_days, 0);
      end if;
    elsif i.child_expiry_exact_at is not null or prev_child_expiry_mode is distinct from 'custom' then
      i.child_expiry_days := null;
    end if;
    if i.child_expiry_exact_at is not null and i.child_expiry_days is not null then
      raise exception 'Invalid intake settings.' using errcode = '22023';
    end if;
  elsif i.child_expiry_mode in ('follow_mother', 'inherit') then
    if (p ? 'childExpiryDays' and p->'childExpiryDays' <> 'null'::jsonb)
      or (p ? 'childExpiryExactAt' and p->'childExpiryExactAt' <> 'null'::jsonb) then
      raise exception 'Invalid intake settings.' using errcode = '22023';
    end if;
    i.child_expiry_days := null;
    i.child_expiry_exact_at := null;
    if p ? 'childExpiryOffsetDays' then
      i.child_expiry_offset_days := case when p->'childExpiryOffsetDays' = 'null'::jsonb then 0
        else private.field_integer(p->'childExpiryOffsetDays', -365, 365) end;
    elsif prev_child_expiry_mode not in ('follow_mother', 'inherit') then
      i.child_expiry_offset_days := 0;
    end if;
    if i.expires_at is not null
      and i.expires_at + make_interval(days => i.child_expiry_offset_days) <= clock_timestamp() then
      raise exception 'Invalid child expiry offset.' using errcode = '22023';
    end if;
  elsif i.child_expiry_mode in ('until_event_end', 'never') then
    if (p ? 'childExpiryDays' and p->'childExpiryDays' <> 'null'::jsonb)
      or (p ? 'childExpiryExactAt' and p->'childExpiryExactAt' <> 'null'::jsonb) then
      raise exception 'Invalid intake settings.' using errcode = '22023';
    end if;
    if p ? 'childExpiryOffsetDays' and p->'childExpiryOffsetDays' <> 'null'::jsonb
      and private.field_integer(p->'childExpiryOffsetDays', -365, 365) <> 0 then
      raise exception 'Invalid child expiry offset.' using errcode = '22023';
    end if;
    i.child_expiry_days := null;
    i.child_expiry_exact_at := null;
    i.child_expiry_offset_days := 0;
  else
    raise exception 'Invalid intake settings.' using errcode = '22023';
  end if;

  i.show_team_name := coalesce((p->>'showTeamName')::boolean, i.show_team_name);
  i.show_event_name := coalesce((p->>'showEventName')::boolean, i.show_event_name);

  if p ? 'allowRealtimeImportOverride' then i.allow_realtime_import_override := (p->>'allowRealtimeImportOverride')::boolean; end if;
  i.cutoff_locked := coalesce((p->>'cutoffLocked')::boolean, i.cutoff_locked);

  -- Preserve PR #70 fail-closed hardening for showProductQuickPresets.
  prev_had_policy_override := i.field_policy_override is not null;
  prev_effective_show_quick_presets := private.customer_portal_intake_effective_show_product_quick_presets(i);
  if p ? 'fieldPolicyOverride' then
    i.field_policy_override := nullif(p->'fieldPolicyOverride', 'null'::jsonb);
    if i.field_policy_override is not null then
      if not private.customer_portal_valid_field_policy(i.field_policy_override) then raise exception 'Invalid field policy.' using errcode = '22023'; end if;
      perform private.customer_portal_check_event_priorities(i.team_id, i.event_id, i.field_policy_override);
    end if;
  end if;
  if p ? 'showProductQuickPresets' and p->'showProductQuickPresets' <> 'null'::jsonb then
    i.show_product_quick_presets := (p->>'showProductQuickPresets')::boolean;
  elsif i.field_policy_override is not null then
    i.show_product_quick_presets := prev_effective_show_quick_presets;
  elsif (p ? 'showProductQuickPresets' and p->'showProductQuickPresets' = 'null'::jsonb)
    or (p ? 'fieldPolicyOverride' and prev_had_policy_override) then
    i.show_product_quick_presets := true;
  end if;

  if p ? 'noticeOverride' then
    if p->'noticeOverride' = 'null'::jsonb then
      i.notice_override_enabled := null; i.notice_override_title := null; i.notice_override_body := null; i.notice_override_images := null;
    else
      select * into strict notice from private.customer_portal_parse_notice(p->'noticeOverride', i.team_id, i.event_id, actor);
      if notice.enabled and (i.notice_override_enabled is distinct from true or
        (notice.title, notice.body, notice.images) is distinct from (i.notice_override_title, i.notice_override_body, i.notice_override_images)) then
        i.notice_override_version := i.notice_override_version + 1;
      end if;
      i.notice_override_enabled := notice.enabled; i.notice_override_title := notice.title;
      i.notice_override_body := notice.body; i.notice_override_images := notice.images;
    end if;
  end if;
  i.chat_permissions_override := coalesce((p->>'chatPermissionsOverride')::boolean, i.chat_permissions_override);
  if p ? 'chatPermissions' then i.chat_permissions_grants := private.customer_portal_parse_chat_permissions(i.team_id, i.event_id, p->'chatPermissions'); end if;
  return i;
end $$;
revoke all on function private.customer_portal_apply_intake_payload(private.customer_portal_intake_links, jsonb, uuid)
  from public, anon, authenticated, service_role;

create or replace function private.customer_portal_manage_intake(
  t uuid, e uuid, op uuid, id_arg uuid, expected integer, p jsonb, command text
) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  actor uuid := private.customer_portal_manager(t, e);
  scope text := 'manager:' || actor;
  fingerprint text := private.customer_portal_digest(jsonb_build_array(t, e, id_arg, expected, p)::text);
  result jsonb; receipt jsonb; token text;
  i private.customer_portal_intake_links;
  l private.customer_portal_links;
  revoked integer := 0; recorded integer := 0;
begin
  receipt := private.customer_portal_replay(scope, op, command, fingerprint);
  if receipt is not null then
    if command = 'intake_bulk_revoke' then return receipt; end if;
    result := private.customer_portal_decrypt_text(decode(receipt->>'cipher', 'hex'))::jsonb;
    select private.customer_portal_decrypt(token_ciphertext) into token from private.customer_portal_intake_links
      where (team_id, event_id, id) = (t, e, (result #>> '{intakeLink,intakeId}')::uuid) and revoked_at is null;
    result := jsonb_set(result, '{intakeLink,token}', coalesce(to_jsonb(token), 'null'));
    if command = 'intake_created' then result := result || jsonb_build_object('token', token); end if;
    return result;
  end if;
  if command = 'intake_created' then
    token := private.customer_portal_random();
    insert into private.customer_portal_intake_links(team_id, event_id, created_by, updated_by, access_mode, token_hash, token_hint, token_ciphertext)
      values(t, e, actor, actor, coalesce((select default_access_mode from private.customer_portal_event_settings where (team_id, event_id) = (t, e)), 'editable'),
        private.customer_portal_digest(token), right(token, 4), private.customer_portal_encrypt(token)) returning * into i;
  else
    select * into i from private.customer_portal_intake_links where (team_id, event_id, id) = (t, e, id_arg) for update;
    if not found then raise exception 'Intake unavailable.' using errcode = '42501'; end if;
    if command <> 'intake_bulk_revoke' then
      if i.revision is distinct from expected then raise exception 'Intake changed. Refresh before saving.' using errcode = '40001'; end if;
      if i.revoked_at is not null then raise exception 'Intake revoked.' using errcode = '42501'; end if;
    end if;
  end if;
  if command in ('intake_updated', 'intake_created') then
    i := private.customer_portal_apply_intake_payload(i, p, actor);
    update private.customer_portal_intake_links set
      label = i.label,
      expires_at = i.expires_at,
      max_claims = i.max_claims,
      max_visits = i.max_visits,
      verification_mode = i.verification_mode,
      verification_question = i.verification_question,
      verification_secret_ciphertext = i.verification_secret_ciphertext,
      access_mode = i.access_mode,
      child_expiry_mode = i.child_expiry_mode,
      child_expiry_days = i.child_expiry_days,
      child_expiry_offset_days = i.child_expiry_offset_days,
      child_expiry_exact_at = i.child_expiry_exact_at,
      show_team_name = i.show_team_name,
      show_event_name = i.show_event_name,
      allow_realtime_import_override = i.allow_realtime_import_override,
      cutoff_locked = i.cutoff_locked,
      show_product_quick_presets = i.show_product_quick_presets,
      field_policy_override = i.field_policy_override,
      notice_override_enabled = i.notice_override_enabled,
      notice_override_title = i.notice_override_title,
      notice_override_body = i.notice_override_body,
      notice_override_images = i.notice_override_images,
      notice_override_version = i.notice_override_version,
      chat_permissions_override = i.chat_permissions_override,
      chat_permissions_grants = i.chat_permissions_grants,
      updated_at = clock_timestamp(),
      updated_by = actor,
      revision = i.revision + (command = 'intake_updated')::integer
    where id = i.id
    returning * into i;
  elsif command = 'intake_revoked' then
    update private.customer_portal_intake_links set revoked_at = clock_timestamp(), revoked_by = actor, token_ciphertext = null,
      updated_at = clock_timestamp(), updated_by = actor, revision = revision + 1 where id = i.id returning * into i;
  elsif command = 'intake_bulk_revoke' then
    for l in update private.customer_portal_links set revoked_at = clock_timestamp(), revoked_by = actor, token_ciphertext = null,
      updated_at = clock_timestamp(), updated_by = actor, revision = revision + 1 where (team_id, event_id, source_intake_id) = (t, e, i.id)
      and revoked_at is null returning *
    loop
      revoked := revoked + 1;
      recorded := recorded + private.customer_portal_intake_recorded(l)::integer;
      perform private.customer_portal_audit(l, 'link_revoked', actor, jsonb_build_object('reason', 'intake_bulk_revoke', 'sourceIntakeId', i.id));
    end loop;
    result := jsonb_build_object('intakeId', i.id, 'revokedCount', revoked, 'affectedRecordedCount', recorded);
  end if;
  if command = 'intake_bulk_revoke' then receipt := result;
  else
    result := jsonb_build_object('intakeLink', private.customer_portal_intake_summary(i));
    receipt := jsonb_build_object('cipher', encode(private.customer_portal_encrypt_text((result #- '{intakeLink,token}')::text), 'hex'));
    if command = 'intake_created' then result := result || jsonb_build_object('token', token); end if;
  end if;
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(scope, op, command, fingerprint, receipt);
  return result;
end $$;
revoke all on function private.customer_portal_manage_intake(uuid, uuid, uuid, uuid, integer, jsonb, text)
  from public, anon, authenticated, service_role;

create or replace function public.customer_portal_intake_snapshot(
  p_token text, p_visitor_key text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  i private.customer_portal_intake_links := private.customer_portal_intake_resolve(p_token);
  e public.events;
  t public.teams;
  v_child_expires_at timestamptz;
  reason text;
begin
  select * into strict e from public.events where (team_id, id) = (i.team_id, i.event_id);
  select * into strict t from public.teams where id = i.team_id;
  v_child_expires_at := case i.child_expiry_mode
    when 'until_event_end' then private.customer_portal_event_end_at(i.team_id, i.event_id)
    when 'follow_mother' then case when i.expires_at is null then null else i.expires_at + make_interval(days => i.child_expiry_offset_days) end
    when 'inherit' then case when i.expires_at is null then null else i.expires_at + make_interval(days => i.child_expiry_offset_days) end
    when 'custom' then i.child_expiry_exact_at
    else null
  end;
  if private.customer_portal_intake_event_closed(i.team_id, i.event_id)
    or (v_child_expires_at is not null and v_child_expires_at <= clock_timestamp()) then
    reason := 'event_closed';
  elsif not private.customer_portal_intake_visit(i, p_visitor_key) then
    reason := 'visit_limit_reached';
  elsif i.max_claims > 0 and i.claim_count >= i.max_claims then
    reason := 'claim_limit_reached';
  end if;
  return jsonb_build_object(
    'intakeId', i.id,
    'label', i.label,
    'showTeamName', i.show_team_name,
    'showEventName', i.show_event_name,
    'teamName', case when i.show_team_name then t.name else null end,
    'eventName', case when i.show_event_name then e.name else '' end,
    'eventStatus', case when e.status = 'settling' then 'active' else e.status end,
    'eventPriorityMode', e.priority_mode,
    'available', reason is null,
    'unavailableReason', reason,
    'canRecoverExisting', true,
    'claimCount', i.claim_count,
    'maxClaims', i.max_claims,
    'accessMode', i.access_mode,
    'verificationMode', i.verification_mode,
    'verificationQuestion', i.verification_question,
    'notice', private.customer_portal_intake_notice(i),
    'expiresAt', i.expires_at
  );
end $$;
revoke all on function public.customer_portal_intake_snapshot(text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_intake_snapshot(text, text) to anon, authenticated;

create or replace function public.customer_portal_intake_claim(
  p_token text, p_operation_id uuid, p_customer_name text,
  p_verification_input text default null, p_visitor_key text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  i private.customer_portal_intake_links := private.customer_portal_intake_auth_lock(p_token);
  scope text := 'intake:' || i.id;
  scopes text[] := array[scope || ':claim:' || private.customer_portal_intake_visitor_scope(p_visitor_key)];
  failure_scopes text[] := array_append(scopes, scope || ':gate_global');
  base text := private.customer_portal_valid_customer_name(p_customer_name);
  fingerprint text := private.customer_portal_digest(jsonb_build_array(base, p_verification_input)::text);
  v_event_end timestamptz;
  v_child_expires_at timestamptz;
  retry integer; result jsonb; token text; cid uuid; affected_peer uuid; lid uuid := gen_random_uuid(); l private.customer_portal_links;
begin
  i := private.customer_portal_intake_resolve(p_token);
  if base is null or length(base) > 200 then raise exception 'Invalid customer name.' using errcode = '22023'; end if;
  if private.customer_portal_intake_event_closed(i.team_id, i.event_id) then raise exception 'Event closed.' using errcode = '23514'; end if;
  retry := private.customer_portal_intake_retry(failure_scopes);
  if retry > 0 then return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retryAfterSeconds', retry); end if;
  if i.verification_mode <> 'none' then
    if not private.customer_portal_intake_gate(i, p_verification_input) then return private.customer_portal_intake_failure(failure_scopes, 'verification_failed'); end if;
    delete from private.customer_portal_intake_auth_failures where scope_key = any(scopes);
  end if;
  result := private.customer_portal_replay(scope, p_operation_id, 'intake_claimed', fingerprint);
  if result is not null then
    select * into l from private.customer_portal_links where (team_id, event_id, source_intake_id, id) = (i.team_id, i.event_id, i.id, (result->>'linkId')::uuid)
      and revoked_at is null and (expires_at is null or expires_at > clock_timestamp()) and token_hash = result->>'tokenHash';
    if not found then raise exception 'Claimed link unavailable.' using errcode = '42501'; end if;
    return (result - 'tokenHash') || jsonb_build_object('token', private.customer_portal_decrypt(l.token_ciphertext));
  end if;
  if i.child_expiry_mode = 'until_event_end' then
    v_event_end := private.customer_portal_event_end_at(i.team_id, i.event_id);
    if v_event_end is not null and v_event_end <= clock_timestamp() then
      raise exception 'Event closed.' using errcode = '23514';
    end if;
  end if;
  v_child_expires_at := case i.child_expiry_mode
    when 'follow_mother' then case when i.expires_at is null then null else i.expires_at + make_interval(days => i.child_expiry_offset_days) end
    when 'inherit' then case when i.expires_at is null then null else i.expires_at + make_interval(days => i.child_expiry_offset_days) end
    when 'custom' then case
      when i.child_expiry_exact_at is not null then i.child_expiry_exact_at
      when i.child_expiry_days is not null then clock_timestamp() + make_interval(days => i.child_expiry_days)
      else null
    end
    when 'until_event_end' then v_event_end
    when 'days' then clock_timestamp() + make_interval(days => i.child_expiry_days)
    when 'never' then null
  end;
  if v_child_expires_at is not null and v_child_expires_at <= clock_timestamp() then
    raise exception 'Child link expiry has passed.' using errcode = '23514';
  end if;
  if i.max_claims > 0 and i.claim_count >= i.max_claims then raise exception 'Claim limit reached.' using errcode = '23514'; end if;
  if not private.customer_portal_intake_visit(i, p_visitor_key) then raise exception 'Visit limit reached.' using errcode = '23514'; end if;
  insert into private.demand_customers(team_id, source_system, customer_ref, display_name)
    values(i.team_id, 'stallrun.public-intake', i.event_id::text || ':' || lid, base) returning id into cid;
  token := private.customer_portal_random();
  insert into private.customer_portal_links(
    id, team_id, event_id, customer_id, access_mode, token_hash, token_hint, token_ciphertext, source_intake_id,
    expires_at, allow_realtime_import_override, cutoff_locked, show_product_quick_presets, field_policy_override,
    notice_override_enabled, notice_override_title, notice_override_body, notice_override_images, notice_override_version,
    chat_permissions_override, created_by, updated_by
  )
  values(
    lid, i.team_id, i.event_id, cid, i.access_mode, private.customer_portal_digest(token), right(token, 4), private.customer_portal_encrypt(token), i.id,
    v_child_expires_at,
    i.allow_realtime_import_override, i.cutoff_locked, i.show_product_quick_presets, i.field_policy_override,
    i.notice_override_enabled, i.notice_override_title, i.notice_override_body, i.notice_override_images, i.notice_override_version,
    i.chat_permissions_override, i.created_by, i.created_by
  )
  returning * into l;
  if i.chat_permissions_override then
    insert into private.customer_portal_chat_permissions(team_id, event_id, link_id, room_id, permission, updated_by)
      select i.team_id, i.event_id, lid, g."roomId", g.permission, i.created_by from jsonb_to_recordset(
        private.customer_portal_active_chat_grants(i.team_id, i.event_id, i.chat_permissions_grants)) g("roomId" uuid, permission text);
  end if;
  insert into private.event_customer_identities(team_id, event_id, customer_id, base_name, name_suffix)
    values(i.team_id, i.event_id, cid, base, private.event_customer_generate_suffix(i.team_id, i.event_id, base));
  perform private.event_customer_ensure_collision_suffixes(i.team_id, i.event_id, base);
  -- Only the second active namesake changes a previously unsuffixed peer's label.
  select peer.customer_id into affected_peer from (
    select n.customer_id, count(*) over () peers from private.event_customer_identities_map(i.team_id, i.event_id) n
    where private.customer_portal_name_for_match(n.base_name) = private.customer_portal_name_for_match(base)
  ) peer where peers = 2 and peer.customer_id <> cid and exists (
    select from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    where (t.team_id, t.event_id, r.customer_id) = (i.team_id, i.event_id, peer.customer_id) and t.archived_at is null);
  if affected_peer is not null then
    insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
      values(i.team_id, i.event_id, gen_random_uuid(), 'customer_identity_updated',
        jsonb_build_array(jsonb_build_object('entity', 'customer_identity_updated', 'action', 'upsert', 'entityId', affected_peer)));
  end if;
  update private.customer_portal_intake_links set claim_count = claim_count + 1, last_claimed_at = clock_timestamp() where id = i.id;
  perform private.customer_portal_audit(l, 'intake_claimed', null, '{}');
  select jsonb_build_object('ok', true, 'linkId', lid, 'customerName', display_name, 'baseName', base_name, 'nameSuffix', name_suffix,
    'hasCollision', has_collision, 'expiresAt', l.expires_at) into strict result from private.event_customer_identity_info(i.team_id, i.event_id, cid);
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(scope, p_operation_id, 'intake_claimed', fingerprint, result || jsonb_build_object('tokenHash', l.token_hash));
  return result || jsonb_build_object('token', token);
end $$;
revoke all on function public.customer_portal_intake_claim(text, uuid, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_intake_claim(text, uuid, text, text, text) to anon, authenticated;

-- ============================================================================
-- 4. Manager Listing (`private.list_customer_portal_links`)
-- ============================================================================

create or replace function private.list_customer_portal_links(p_team_id uuid, p_event_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id, p_event_id);
  v_team_member boolean;
  v_result jsonb;
begin
  v_team_member := exists(select from public.team_members m where (m.team_id, m.user_id) = (p_team_id, v_actor)
    and m.membership_kind = 'member' and m.status = 'active');
  with links as materialized (
    select l.customer_id, l.created_at, l.id, l.revoked_at, private.customer_portal_link_summary(l, true) summary
    from private.customer_portal_links l where (l.team_id, l.event_id) = (p_team_id, p_event_id)
  ), intake_links as materialized (
    select i.created_at, i.id, i.child_expiry_mode, private.customer_portal_intake_summary(i) summary
    from private.customer_portal_intake_links i where (i.team_id, i.event_id) = (p_team_id, p_event_id)
  ), counts as (
    select r.customer_id, count(*) tasks, count(*) filter (where t.result_status <> 'not_recorded' or exists(
      select from public.purchase_records p where (p.team_id, p.event_id, p.task_id) = (t.team_id, t.event_id, t.id))) recorded
    from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.archived_at is null group by r.customer_id
  ), recent as (
    select a.*, n.display_name customer_name, case when a.actor_kind = 'manager' then coalesce(nullif(tm.display_name, ''), '成员')
      else '客户自主维护（' || coalesce(nullif(n.display_name, ''), '客户') || '）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id, c.id) = (a.team_id, a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id, a.event_id, a.customer_id) n
    left join public.team_members tm on (tm.team_id, tm.user_id) = (a.team_id, a.actor_user_id)
    where (a.team_id, a.event_id) = (p_team_id, p_event_id)
      and a.event_kind in ('link_created', 'link_rotated', 'link_updated', 'link_revoked',
        'portal_accessed', 'demand_added', 'demand_edited', 'demand_removed')
    order by a.occurred_at desc, a.id limit 50
  ), extended_recent as (
    select a.*, n.display_name customer_name, case when a.actor_kind = 'manager' then coalesce(nullif(tm.display_name, ''), '成员')
      else '客户自主维护（' || coalesce(nullif(n.display_name, ''), '客户') || '）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id, c.id) = (a.team_id, a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id, a.event_id, a.customer_id) n
    left join public.team_members tm on (tm.team_id, tm.user_id) = (a.team_id, a.actor_user_id)
    where (a.team_id, a.event_id) = (p_team_id, p_event_id)
      -- The deployed manager client strictly decodes these ten event kinds.
      and a.event_kind in ('link_created', 'link_rotated', 'link_updated', 'link_revoked', 'portal_accessed',
        'demand_added', 'demand_edited', 'demand_removed', 'chat_permissions_updated', 'chat_message_sent')
    order by a.occurred_at desc, a.id limit 50
  ), intake_recent as (
    select a.*, n.display_name customer_name, case when a.actor_kind = 'manager' then coalesce(nullif(tm.display_name, ''), '成员')
      else '客户自主维护（' || coalesce(nullif(n.display_name, ''), '客户') || '）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id, c.id) = (a.team_id, a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id, a.event_id, a.customer_id) n
    left join public.team_members tm on (tm.team_id, tm.user_id) = (a.team_id, a.actor_user_id)
    where (a.team_id, a.event_id) = (p_team_id, p_event_id)
      and a.event_kind in ('intake_claimed', 'intake_pin_set', 'intake_pin_cleared', 'intake_pin_recovered', 'customer_identity_updated')
    order by a.occurred_at desc, a.id limit 50
  ), booth_metadata_recent as (
    select a.*, n.display_name customer_name, case when a.actor_kind = 'manager' then coalesce(nullif(tm.display_name, ''), '成员')
      else '客户自主维护（' || coalesce(nullif(n.display_name, ''), '客户') || '）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id, c.id) = (a.team_id, a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id, a.event_id, a.customer_id) n
    left join public.team_members tm on (tm.team_id, tm.user_id) = (a.team_id, a.actor_user_id)
    where (a.team_id, a.event_id) = (p_team_id, p_event_id)
      and a.event_kind = 'booth_metadata_filled'
    order by a.occurred_at desc, a.id limit 50
  )
  select jsonb_build_object(
    'eventId', e.id,
    'eventName', e.name,
    'teamName', t.name,
    'eventPriorityMode', e.priority_mode,
    'eventStatus', case when e.status = 'settling' then 'active' else e.status end,
    'eventStartsAt', private.customer_portal_event_start_at(p_team_id, p_event_id),
    'eventEndsAt', private.customer_portal_event_end_at(p_team_id, p_event_id),
    'eventDays', coalesce((
      select jsonb_agg(to_char(d.day, 'YYYY-MM-DD') order by d.day)
      from public.event_days d
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    ), '[]'::jsonb),
    'isTeamMember', v_team_member,
    'eventSettings', private.customer_portal_event_settings_json(p_team_id, p_event_id),
    'profiles', coalesce((
      select jsonb_agg(
        case when row_num > 1 and is_default
          then profile_json || '{"isDefault":false}'::jsonb
          else profile_json end
        order by row_num
      )
      from (
        select
          private.customer_portal_profile_json(p) as profile_json,
          p.is_default,
          row_number() over (order by p.is_default desc, p.updated_at desc, p.id) as row_num
        from private.customer_portal_profiles p
        where (p.team_id, p.event_id) = (p_team_id, p_event_id) and p.archived_at is null
        order by p.is_default desc, p.updated_at desc, p.id
        limit 30
      ) legacy_profiles
    ), '[]'::jsonb),
    'teamProfiles', coalesce((
      select jsonb_agg(team_profile_json order by sort_current desc, sort_default desc, sort_updated desc, sort_id)
      from (
        select
          case when p.event_id = p_event_id then
            private.customer_portal_profile_json(p) || jsonb_build_object('sourceEventName', pe.name)
          else
            jsonb_set(
              private.customer_portal_profile_json(p) || jsonb_build_object('sourceEventName', pe.name),
              '{intakeDefaults}',
              jsonb_build_object(
                'maxClaims', p.intake_max_claims,
                'maxVisits', p.intake_max_visits,
                'verificationMode', 'none',
                'verificationQuestion', '',
                'passcode', '',
                'answers', '[]'::jsonb
              )
            )
          end as team_profile_json,
          (p.event_id = p_event_id) as sort_current,
          p.is_default as sort_default,
          p.updated_at as sort_updated,
          p.id as sort_id
        from private.customer_portal_profiles p
        join public.events pe on (pe.team_id, pe.id) = (p.team_id, p.event_id)
        where p.team_id = p_team_id
          and p.archived_at is null
          and (
            p.event_id = p_event_id
            or (
              v_team_member
              and pe.status <> 'archived'
              and (
                exists (
                  select from public.team_members tm
                  where (tm.team_id, tm.user_id) = (p_team_id, v_actor)
                    and tm.membership_kind = 'member'
                    and tm.status = 'active'
                    and tm.role in ('owner', 'admin')
                )
                or exists (
                  select from public.event_members em
                  where (em.team_id, em.event_id, em.user_id) = (p_team_id, p.event_id, v_actor)
                    and em.role in ('owner', 'lead')
                )
              )
            )
          )
        order by (p.event_id = p_event_id) desc, p.is_default desc, p.updated_at desc, p.id
        limit 120
      ) scoped_team_profiles
    ), '[]'::jsonb),
    'chatRooms', coalesce((
      select jsonb_agg(private.field_chat_room_json(r, v.name)
        order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id)
      from private.field_chat_rooms r
      left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id)
      where (r.team_id, r.event_id) = (p_team_id, p_event_id)
        and private.customer_portal_chat_room_active(r)
    ), '[]'::jsonb),
    'intakeLinks', coalesce((
      select jsonb_agg(
        case when child_expiry_mode not in ('inherit', 'days', 'never')
          then summary || '{"childExpiryMode":"never","childExpiryDays":null}'::jsonb
          else summary end
        order by created_at desc, id
      ) from intake_links
    ), '[]'::jsonb),
    'extendedIntakeLinks', coalesce((
      select jsonb_agg(
        case
          when child_expiry_mode = 'follow_mother' then
            summary || '{"childExpiryMode":"inherit","childExpiryDays":null}'::jsonb
          when child_expiry_mode = 'custom' then
            case when (summary->>'childExpiryDays') is not null
              then summary || '{"childExpiryMode":"days"}'::jsonb
              else summary || '{"childExpiryMode":"never","childExpiryDays":null}'::jsonb
            end
          else summary
        end
        order by created_at desc, id
      ) from intake_links
    ), '[]'::jsonb),
    'v050IntakeLinks', coalesce((
      select jsonb_agg(summary order by created_at desc, id) from intake_links
    ), '[]'::jsonb),
    'links', coalesce((select jsonb_agg(summary order by created_at desc, id) from links), '[]'::jsonb),
    'customers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'customerId', c.id,
        'customerName', identity->>'displayName',
        'customerIdentity', identity,
        'sourceSystem', case when c.source_system = 'stallrun.field.temporary' then 'stallrun.task-entry' else c.source_system end,
        'taskCount', coalesce(n.tasks, 0),
        'recordedCount', coalesce(n.recorded, 0),
        'activeLink', (select summary from links l where l.customer_id = c.id and l.revoked_at is null)
      ) order by scope.in_event desc, identity->>'displayName', c.id)
      from private.demand_customers c
      left join counts n on n.customer_id = c.id
      cross join lateral (select coalesce(n.tasks, 0) > 0 or exists(select from links l where l.customer_id = c.id) as in_event) scope
      cross join lateral private.event_customer_identity_json(p_team_id, p_event_id, c.id) identity
      where c.team_id = p_team_id and not private.customer_portal_is_temporary_customer(p_team_id, c.id, c.source_system)
        and (v_team_member or scope.in_event)
    ), '[]'::jsonb),
    'recentEvents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'linkId', link_id, 'customerId', customer_id,
        'customerName', customer_name, 'eventKind', event_kind, 'actorKind', actor_kind, 'actorName', actor_name,
        'details', details, 'occurredAt', occurred_at
      ) order by occurred_at desc, id) from recent
    ), '[]'::jsonb),
    'intakeRecentEvents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'linkId', link_id, 'customerId', customer_id,
        'customerName', customer_name, 'eventKind', event_kind, 'actorKind', actor_kind, 'actorName', actor_name,
        'details', details, 'occurredAt', occurred_at
      ) order by occurred_at desc, id) from intake_recent
    ), '[]'::jsonb),
    'boothMetadataRecentEvents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'linkId', link_id, 'customerId', customer_id,
        'customerName', customer_name, 'eventKind', event_kind, 'actorKind', actor_kind, 'actorName', actor_name,
        'details', details, 'occurredAt', occurred_at
      ) order by occurred_at desc, id) from booth_metadata_recent
    ), '[]'::jsonb),
    'extendedRecentEvents', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'linkId', link_id, 'customerId', customer_id,
        'customerName', customer_name, 'eventKind', event_kind, 'actorKind', actor_kind, 'actorName', actor_name,
        'details', details, 'occurredAt', occurred_at
      ) order by occurred_at desc, id) from extended_recent
    ), '[]'::jsonb)
  )
  into strict v_result
  from public.events e
  join public.teams t on t.id = e.team_id
  where (e.team_id, e.id) = (p_team_id, p_event_id);
  return v_result;
end $$;
revoke all on function private.list_customer_portal_links(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function private.list_customer_portal_links(uuid, uuid) to authenticated;

-- 5. Anonymous child portal snapshot redacts hidden eventName for links spawned from public intake

create or replace function public.customer_portal_snapshot(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve(p_token, false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_allow_realtime boolean; v_cutoff_locked boolean; v_show_quick_presets boolean;
  v_show_event_name boolean := true;
  v_quick_presets jsonb;
  v_write_lock text; v_has_valid_name boolean;
  identity jsonb;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb; v_chat_rooms jsonb;
begin
  if v_link.last_accessed_at is null or v_link.last_accessed_at < clock_timestamp() - interval '60 seconds'
    or not exists(select from private.customer_portal_events where link_id = v_link.id and event_kind = 'portal_accessed'
    and occurred_at >= clock_timestamp() - interval '5 minutes') then
    v_link := private.customer_portal_lock_for_access(v_link);
    if v_link.last_accessed_at is null or v_link.last_accessed_at < clock_timestamp() - interval '60 seconds' then
      update private.customer_portal_links set last_accessed_at = clock_timestamp() where id = v_link.id and revoked_at is null;
    end if;
    if not exists(select from private.customer_portal_events where link_id = v_link.id and event_kind = 'portal_accessed'
      and occurred_at >= clock_timestamp() - interval '5 minutes') then
      perform private.customer_portal_audit(v_link, 'portal_accessed', null, '{}');
    end if;
  end if;
  v_policy := private.customer_portal_effective_field_policy(v_link);
  v_notice := private.customer_portal_effective_notice(v_link);
  select * into strict v_event from public.events where (team_id, id) = (v_link.team_id, v_link.event_id);
  if v_link.source_intake_id is not null then
    select coalesce(i.show_event_name, true) into v_show_event_name
    from private.customer_portal_intake_links i
    where (i.team_id, i.event_id, i.id) = (v_link.team_id, v_link.event_id, v_link.source_intake_id);
    v_show_event_name := coalesce(v_show_event_name, true);
  end if;
  identity := private.event_customer_identity_json(v_link.team_id, v_link.event_id, v_link.customer_id);
  v_customer := identity->>'displayName';
  v_closed := v_event.status in ('closed', 'archived');
  v_finalized := exists(select from public.settlement_versions where (team_id, event_id) = (v_link.team_id, v_link.event_id) and status = 'finalized');
  v_allow_realtime := private.customer_portal_effective_allow_realtime_import(v_link);
  v_cutoff_locked := private.customer_portal_effective_cutoff_locked(v_link);
  v_show_quick_presets := private.customer_portal_effective_show_product_quick_presets(v_link);
  v_write_lock := case
    when v_closed then 'event_closed'
    when v_finalized then 'event_finalized'
    when v_cutoff_locked then 'cutoff_locked'
    when v_event.status in ('active', 'settling') and not v_allow_realtime then 'realtime_import_disabled'
  end;
  v_has_valid_name := private.customer_portal_valid_customer_name(v_customer) is not null;
  v_edit := v_link.access_mode = 'editable' and v_write_lock is null;
  v_quick_presets := case when v_edit and v_show_quick_presets
    then private.team_product_quick_presets_public_json(v_link.team_id)
    else '[]'::jsonb
  end;
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_days from public.event_days where (team_id, event_id) = (v_link.team_id, v_link.event_id);
  v_catalog_days := case when v_days = '[]'::jsonb then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id, v_link.event_id, day::date);

  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId', r.id, 'kind', r.kind, 'eventDay', r.event_day, 'venueId', r.venue_id,
    'label', coalesce(r.custom_name, case r.kind when 'main' then '主聊天室' when 'day' then '当天聊天室' else v.name end),
    'permission', cp.permission,
    'canSend', (cp.permission = 'write' and v_has_valid_name and not v_closed)
  ) order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id), '[]'::jsonb)
  into v_chat_rooms
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id, r.event_id, r.id) = (v_link.team_id, v_link.event_id, cp.room_id)
  left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id);

  with customer_tasks as materialized (
    select t, r, l, q.item_name, q.quantity_requested, q.reference_unit_price_minor, q.max_unit_price_minor, q.priority, q.note
    from public.booth_tasks t join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id, q.event_id, q.id) = (r.team_id, r.event_id, r.id)
    join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
    where (t.team_id, t.event_id, q.customer_id) = (v_link.team_id, v_link.event_id, v_link.customer_id) and t.archived_at is null
  ), settled_days as (
    select distinct (ct.l).event_day from customer_tasks ct
  ), settled_heads as materialized (
    select d.event_day, h.lines, h.created_at from settled_days d
    cross join lateral private.field_settlement_head(v_link.team_id, v_link.event_id, d.event_day) h
  ), settled_lines as materialized (
    select h.event_day, h.created_at, (line->>'taskId')::uuid task_id, (line->>'requestId')::uuid request_id, line
    from settled_heads h cross join lateral jsonb_array_elements(h.lines) as entries(line)
    where not (line ?| array['boothExpenseId', 'unallocatedItemId'])
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId', (ct.t).id, 'taskVersion', (ct.t).version::text, 'requestId', (ct.r).id, 'eventBoothId', (ct.l).booth_group_id, 'eventMapId', coalesce((ct.l).map_id::text, ''),
    'boothIsMapped', (ct.l).mapped_booth_id is not null, 'eventDay', (ct.l).event_day, 'venueName', v.name, 'hallName', h.name,
    'boothCode', (ct.l).booth_code, 'boothName', c.booth_name, 'boothInfoUrl', case when (ct.l).mapped_booth_id is not null then
      private.booth_group_info_url((ct.l).team_id, (ct.l).event_id, (ct.l).booth_group_id) end,
    'sourceType', (ct.r).source_type, 'externalOrderId', (ct.r).external_order_id, 'externalItemId', (ct.r).external_item_id,
    'itemName', ct.item_name, 'quantityRequested', ct.quantity_requested, 'unitLabel', coalesce((ct.r).unit_label, '件'),
    'referenceUnitPriceMinor', ct.reference_unit_price_minor, 'maxUnitPriceMinor', ct.max_unit_price_minor, 'priority', ct.priority, 'note', ct.note,
    'demandImages', private.customer_portal_task_demand_images(ct.t, v_link),
    'externalImages', private.customer_portal_images(ct.t, ct.r, ct.l), 'executionStatus', (ct.t).execution_status,
    'resultStatus', case when sl.line is not null then sl.line->>'resultStatus' else (ct.t).result_status end, 'provisional', (ct.t).provisional_result,
    'purchase', case when sl.line is not null then jsonb_build_object('quantity', (sl.line->>'quantity')::integer,
      'unitPriceMinor', (sl.line->>'unitPriceMinor')::bigint, 'amountMinor', (sl.line->>'actualMinor')::bigint,
      'resultStatus', sl.line->>'resultStatus', 'recordedAt', coalesce(p.recorded_at, (sl.line->>'boughtAt')::timestamptz, sl.created_at))
    when p.id is not null then jsonb_build_object('quantity', coalesce(x.quantity, p.quantity),
      'unitPriceMinor', case when x.revision is not null then x.unit_price_minor else p.unit_price_minor end,
      'amountMinor', case when x.revision is not null then x.amount_minor else p.amount_minor end,
      'resultStatus', coalesce(x.result_status, p.result_status), 'recordedAt', p.recorded_at) end,
    'pendingAllocation', exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts b on b.id = m.receipt_id
      where (b.team_id, b.event_id, m.task_id) = ((ct.t).team_id, (ct.t).event_id, (ct.t).id) and m.active and m.quantity is null),
    'settlementFrozen', private.field_settlement_day_frozen((ct.t).team_id, (ct.t).event_id, (ct.l).event_day),
    'settlementLocationLocked', private.field_settlement_pending_arrival((ct.t).team_id, (ct.t).event_id, (ct.t).id, (ct.l).event_day),
    'locked', reason.value is not null, 'lockReason', reason.value,
    'priorityLocked', reason.value is not null or ((ct.r).customer_demand_id is not null
      and private.customer_portal_demand_priority_locked(v_link, (ct.r).customer_demand_id)))
    || case when (ct.l).joined_booth_id is null then '{}'::jsonb else jsonb_build_object('joinedBoothIds', (ct.l).joined_booth_ids,
      'joinedBoothCodes', (ct.l).joined_booth_codes) end order by (ct.l).event_day, h.name, (ct.l).booth_code, (ct.t).id), '[]'::jsonb) into v_tasks
  from customer_tasks ct
  join public.halls h on (h.team_id, h.id) = ((ct.l).team_id, (ct.l).hall_id) join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
  left join private.activity_booth_circles c on (c.team_id, c.event_id, c.event_booth_id) = ((ct.l).team_id, (ct.l).event_id, (ct.l).mapped_booth_id)
    and c.joined_booth_id is not distinct from (ct.l).joined_booth_id
  left join private.field_latest_purchases(v_link.team_id, v_link.event_id) p on p.task_id = (ct.t).id
  left join settled_lines sl on sl.event_day is not distinct from (ct.l).event_day and sl.task_id = (ct.t).id and sl.request_id = (ct.r).id
  left join lateral (select e.* from private.field_reconciliation_entries e where
    (e.team_id, e.event_id, e.task_id, e.purchase_record_id) = ((ct.t).team_id, (ct.t).event_id, (ct.t).id, p.id) and e.action = 'confirm'
    order by e.revision desc limit 1) x on true
  cross join lateral (select private.customer_portal_task_lock_reason((ct.t).team_id, (ct.t).event_id, ct.t, (ct.l).event_day) value) reason;

  return jsonb_build_object(
    'portal', jsonb_build_object(
      'chatImagesSupported', true,
      'linkId', v_link.id,
      'showEventName', v_show_event_name,
      'eventName', case when v_show_event_name then v_event.name else '' end,
      'eventStatus', case when v_event.status = 'settling' then 'active' else v_event.status end,
      'identity', identity || jsonb_build_object(
        'canEditIdentity', not v_closed and not v_finalized
          and not private.event_customer_has_frozen_tasks(v_link.team_id, v_link.event_id, v_link.customer_id)
      ),
      'recoveryPin', jsonb_build_object(
        'enabled', v_link.recovery_pin_hash is not null,
        'updatedAt', v_link.recovery_pin_updated_at,
        'locked', v_link.recovery_pin_locked_at is not null,
        'fromPublicIntake', v_link.source_intake_id is not null
      ),
      'eventClosed', v_closed,
      'eventFinalized', v_finalized,
      'customerName', v_customer,
      'accessMode', v_link.access_mode,
      'effectiveCanEdit', v_edit,
      'allowRealtimeImport', v_allow_realtime,
      'cutoffLocked', v_cutoff_locked,
      'showProductQuickPresets', v_show_quick_presets,
      'productQuickPresets', v_quick_presets,
      'writeLockReason', v_write_lock,
      'hasValidCustomerName', v_has_valid_name,
      'chatRooms', v_chat_rooms,
      'priorityMode', v_event.priority_mode,
      'allowedPriorities', private.customer_portal_effective_allowed_priorities(v_event.priority_mode, v_policy),
      'fieldPolicy', v_policy,
      'notice', v_notice,
      'expiresAt', v_link.expires_at,
      'tokenHint', v_link.token_hint,
      'revision', v_event.last_revision::text,
      'days', v_days,
      'frozenDays', v_frozen
    ),
    'tasks', v_tasks,
    'catalog', case when v_edit and coalesce((v_policy->>'allowAdd')::boolean, true) then
      private.customer_portal_catalog_with_prices(
        v_link.team_id, v_link.event_id, v_catalog_days,
        coalesce((v_policy->>'referenceUnitPriceMinor') is distinct from 'hidden', true)
      ) end
  );
end $$;
revoke all on function public.customer_portal_snapshot(text)
  from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_snapshot(text) to anon, authenticated;

notify pgrst, 'reload schema';

commit;
