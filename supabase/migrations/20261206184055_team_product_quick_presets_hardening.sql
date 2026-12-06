-- Hardening patch for team product quick presets visibility controls:
-- 1. Prevent `private.customer_portal_apply_intake_payload` from failing open to `true`
--    when a custom `fieldPolicyOverride` is combined with explicit JSON `null` (or omitted)
--    `showProductQuickPresets`.
-- 2. Preserve effective quick-preset visibility across `private.create_customer_portal_link`
--    rotations and `private.customer_portal_change_link` transitions to custom field policy
--    when `p_show_product_quick_presets` is null.
begin;

create or replace function private.create_customer_portal_link(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid,
  p_customer_id uuid default null, p_customer_name text default null, p_access_mode text default 'read_only',
  p_expires_at timestamptz default null, p_rotate boolean default false,
  p_expected_link_id uuid default null, p_expected_revision integer default null,
  p_field_policy_override jsonb default null, p_notice_override jsonb default null,
  p_realtime_mode text default 'keep', p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null, p_chat_permissions_mode text default 'keep', p_chat_permissions jsonb default null,
  p_policy_mode text default null, p_notice_mode text default null,
  p_show_product_quick_presets boolean default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id, p_event_id);
  v_scope text := 'manager:' || v_actor;
  v_name text := nullif(private.task_entry_customer_name(p_customer_name), '');
  v_duplicate_name constant text := 'A customer with this name already exists. Select the customer from the list.';
  v_team_member boolean;
  v_hash text := private.customer_portal_payload_hash(
    jsonb_build_array(
      p_team_id, p_event_id, p_customer_id, p_customer_name,
      p_access_mode, p_expires_at at time zone 'UTC', p_rotate, p_expected_link_id, p_expected_revision
    )
    || case when p_field_policy_override is null and p_notice_override is null then '[]'::jsonb
      else jsonb_build_array(p_field_policy_override, p_notice_override) end
    || case when p_realtime_mode = 'keep' and p_allow_realtime_import_override is null and p_cutoff_locked is null
      and p_chat_permissions_mode = 'keep' and p_chat_permissions is null then '[]'::jsonb
      else jsonb_build_array(p_realtime_mode, p_allow_realtime_import_override, p_cutoff_locked, p_chat_permissions_mode, p_chat_permissions) end
    || case when coalesce(p_policy_mode, 'keep') = 'keep' and coalesce(p_notice_mode, 'keep') = 'keep' then '[]'::jsonb
      else jsonb_build_array(coalesce(p_policy_mode, 'keep'), coalesce(p_notice_mode, 'keep')) end
    || case when p_show_product_quick_presets is null then '[]'::jsonb
      else jsonb_build_array('showProductQuickPresets', p_show_product_quick_presets) end
  );
  v_result jsonb;
  v_receipt jsonb;
  v_customer uuid := p_customer_id;
  v_source_system text;
  v_existing private.customer_portal_links;
  v_grants jsonb;
  v_policy_override jsonb;
  v_show_quick_presets boolean;
  v_notice record;
  v_token text;
  v_link private.customer_portal_links;
begin
  v_result := private.customer_portal_replay(v_scope, p_operation_id, 'link_created', v_hash);
  if v_result is not null then
    select * into v_link from private.customer_portal_links
      where (team_id, event_id, id) = (p_team_id, p_event_id, (v_result #>> '{link,linkId}')::uuid);
    return jsonb_set(v_result, '{link,token}', case when found and v_link.revoked_at is null and v_link.token_ciphertext is not null
      then to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)) else 'null'::jsonb end);
  end if;
  if (p_realtime_mode in ('keep', 'inherit', 'custom')) is not true
    or (p_realtime_mode = 'custom') <> (p_allow_realtime_import_override is not null)
    or (p_chat_permissions_mode in ('keep', 'inherit', 'custom')) is not true
    or (p_chat_permissions_mode = 'custom') <> (p_chat_permissions is not null) then
    raise exception 'Invalid override mode or value.' using errcode = '22023';
  end if;
  if p_chat_permissions_mode = 'custom' then
    v_grants := private.customer_portal_parse_chat_permissions(p_team_id, p_event_id, p_chat_permissions);
  end if;
  if coalesce(p_policy_mode, 'keep') not in ('keep', 'inherit', 'custom') or coalesce(p_notice_mode, 'keep') not in ('keep', 'inherit', 'custom')
    or (p_policy_mode = 'custom' and p_field_policy_override is null) or (p_policy_mode = 'inherit' and p_field_policy_override is not null)
    or (p_notice_mode = 'custom' and p_notice_override is null) or (p_notice_mode = 'inherit' and p_notice_override is not null) then
    raise exception 'Invalid policy or notice override mode or value.' using errcode = '22023';
  end if;
  if p_field_policy_override is not null and not private.customer_portal_valid_field_policy(p_field_policy_override) then
    raise exception 'Invalid field policy override.' using errcode = '22023';
  end if;
  perform private.customer_portal_check_event_priorities(p_team_id, p_event_id, p_field_policy_override);
  if p_notice_override is not null then
    select * into strict v_notice from private.customer_portal_parse_notice(p_notice_override, p_team_id, p_event_id, v_actor);
  end if;
  perform private.customer_portal_settings(p_access_mode, p_expires_at);
  if (p_customer_id is null) = (v_name is null) or p_rotate is null then
    raise exception 'Choose one customer or enter one name.' using errcode = '22023';
  end if;
  if p_rotate and (p_expected_link_id is null or p_expected_revision is null or p_expected_revision <= 0) then
    raise exception 'Choose the current link and revision before rotating.' using errcode = '22023';
  elsif not p_rotate and (p_expected_link_id is not null or p_expected_revision is not null) then
    raise exception 'Link expectations apply only to rotation.' using errcode = '22023';
  end if;
  v_team_member := exists(select from public.team_members tm where (tm.team_id, tm.user_id) = (p_team_id, v_actor)
    and tm.membership_kind = 'member' and tm.status = 'active');
  if p_customer_id is null then
    v_name := nullif(private.task_entry_customer_name(private.demand_text(to_jsonb(p_customer_name), 1, 200, 'customer name')), '');
  end if;
  if not v_team_member then
    with event_customers as (
      select q.customer_id from public.booth_tasks t join private.task_booth_effective_requests q
        on (q.team_id, q.event_id, q.id) = (t.team_id, t.event_id, t.source_request_id)
      where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.archived_at is null
      union
      select l.customer_id from private.customer_portal_links l where (l.team_id, l.event_id) = (p_team_id, p_event_id)
    )
    select c.id, c.source_system into v_customer, v_source_system
    from event_customers ec join private.demand_customers c on (c.team_id, c.id) = (p_team_id, ec.customer_id)
    where c.id = p_customer_id or (p_customer_id is null and not private.customer_portal_is_temporary_customer(p_team_id, c.id, c.source_system)
      and private.customer_portal_name_for_match(c.display_name) = private.customer_portal_name_for_match(v_name))
    limit 1;
    if p_customer_id is null then
      if found then raise exception using errcode = '23505', message = v_duplicate_name; end if;
      raise exception 'Only team members can create new customer records.' using errcode = '42501';
    elsif not found then
      raise exception 'This customer is unavailable.' using errcode = '42501';
    end if;
  elsif p_customer_id is null then
    if exists(select from private.demand_customers c where c.team_id = p_team_id
      and private.customer_portal_name_for_match(c.display_name) = private.customer_portal_name_for_match(v_name)
      and not private.customer_portal_is_temporary_customer(p_team_id, c.id, c.source_system)) then
      raise exception using errcode = '23505', message = v_duplicate_name;
    end if;
    insert into private.demand_customers(team_id, source_system, customer_ref, display_name)
      values(p_team_id, 'stallrun.task-entry', encode(sha256(convert_to(v_name, 'UTF8')), 'hex'), v_name)
      on conflict (team_id, source_system, customer_ref) do nothing returning id into v_customer;
    if v_customer is null then raise exception using errcode = '23505', message = v_duplicate_name; end if;
  else
    select c.source_system into v_source_system from private.demand_customers c
      where (c.team_id, c.id) = (p_team_id, p_customer_id);
    if not found then raise exception 'This customer is unavailable.' using errcode = '42501'; end if;
  end if;
  if private.customer_portal_is_temporary_customer(p_team_id, v_customer, v_source_system) then
    raise exception 'Temporary field additions cannot use share links.' using errcode = '22023';
  end if;
  select * into v_existing from private.customer_portal_links where (team_id, event_id, customer_id) = (p_team_id, p_event_id, v_customer)
    and revoked_at is null for update;
  if p_rotate then
    if not found or (v_existing.id, v_existing.revision) is distinct from (p_expected_link_id, p_expected_revision) then
      raise exception 'The share link changed. Refresh before rotating.' using errcode = '40001';
    end if;
    if p_notice_override is null and p_notice_mode is distinct from 'inherit' then
      perform private.customer_portal_check_image_access(v_existing.notice_override_images, p_team_id, p_event_id, v_actor);
    end if;
    update private.customer_portal_links set revoked_at = clock_timestamp(), revoked_by = v_actor, token_ciphertext = null,
      updated_at = clock_timestamp(), updated_by = v_actor, revision = revision + 1 where id = v_existing.id;
  elsif found then
    raise exception 'A link already exists for this customer.' using errcode = '23505';
  end if;
  v_policy_override := coalesce(p_field_policy_override, case when p_rotate and p_policy_mode is distinct from 'inherit' then v_existing.field_policy_override end);
  v_show_quick_presets := case
    when p_show_product_quick_presets is not null then p_show_product_quick_presets
    when p_rotate and v_policy_override is not null then private.customer_portal_effective_show_product_quick_presets(v_existing)
    when p_rotate and p_policy_mode is distinct from 'inherit' then coalesce(v_existing.show_product_quick_presets, true)
    when v_policy_override is null then true
    else coalesce((
      select s.show_product_quick_presets
      from private.customer_portal_event_settings s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id)
    ), true)
  end;
  if p_notice_override is not null then
    if v_notice.enabled and (v_existing.notice_override_enabled is distinct from true or coalesce(v_existing.notice_override_version, 0) = 0
      or (v_existing.notice_override_title, v_existing.notice_override_body, v_existing.notice_override_images)
        is distinct from (v_notice.title, v_notice.body, v_notice.images)) then
      v_existing.notice_override_version := coalesce(v_existing.notice_override_version, 0) + 1;
    end if;
    v_existing.notice_override_enabled := v_notice.enabled;
    v_existing.notice_override_title := v_notice.title;
    v_existing.notice_override_body := v_notice.body;
    v_existing.notice_override_images := v_notice.images;
  elsif p_notice_mode = 'inherit' then
    v_existing.notice_override_enabled := null;
    v_existing.notice_override_title := null;
    v_existing.notice_override_body := null;
    v_existing.notice_override_images := null;
  end if;
  v_token := private.customer_portal_random();
  insert into private.customer_portal_links(
    team_id, event_id, customer_id, access_mode, expires_at, token_hash, token_hint,
    token_ciphertext, source_intake_id, created_by, updated_by, field_policy_override,
    notice_override_enabled, notice_override_title, notice_override_body, notice_override_images, notice_override_version,
    allow_realtime_import_override, cutoff_locked, show_product_quick_presets, chat_permissions_override
  )
  values(
    p_team_id, p_event_id, v_customer, p_access_mode, p_expires_at, private.customer_portal_digest(v_token), right(v_token, 4),
    private.customer_portal_encrypt(v_token), case when p_rotate then v_existing.source_intake_id end, v_actor, v_actor, v_policy_override,
    v_existing.notice_override_enabled, v_existing.notice_override_title, v_existing.notice_override_body, v_existing.notice_override_images, coalesce(v_existing.notice_override_version, 0),
    case when p_realtime_mode = 'custom' then p_allow_realtime_import_override
      when p_rotate and p_realtime_mode = 'keep' then v_existing.allow_realtime_import_override end,
    coalesce(p_cutoff_locked, case when p_rotate then v_existing.cutoff_locked end, false),
    v_show_quick_presets,
    p_chat_permissions_mode = 'custom' or (p_rotate and p_chat_permissions_mode = 'keep' and v_existing.chat_permissions_override)
  )
  returning * into v_link;
  if p_chat_permissions_mode = 'custom' then
    insert into private.customer_portal_chat_permissions(team_id, event_id, link_id, room_id, permission, updated_by)
    select v_link.team_id, v_link.event_id, v_link.id, g."roomId", g.permission, v_actor
      from jsonb_to_recordset(v_grants) g("roomId" uuid, permission text);
  elsif p_rotate and v_link.chat_permissions_override then
    insert into private.customer_portal_chat_permissions(team_id, event_id, link_id, room_id, permission, updated_by)
    select v_link.team_id, v_link.event_id, v_link.id, g.room_id, g.permission, v_actor
      from private.customer_portal_effective_chat_permissions(v_existing) g;
  end if;
  perform private.customer_portal_audit(v_link, case when p_rotate then 'link_rotated' else 'link_created' end, v_actor,
    jsonb_strip_nulls(jsonb_build_object('replacedLinkId', v_existing.id, 'accessMode', p_access_mode, 'expiresAt', p_expires_at)));
  v_receipt := jsonb_build_object('link', private.customer_portal_link_summary(v_link, false), 'token', null, 'duplicate', true);
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(v_scope, p_operation_id, 'link_created', v_hash, v_receipt);
  return jsonb_build_object('link', private.customer_portal_link_summary(v_link, true), 'token', v_token, 'duplicate', false);
end $$;
revoke all on function private.create_customer_portal_link(
  uuid, uuid, uuid, uuid, text, text, timestamptz, boolean, uuid, integer,
  jsonb, jsonb, text, boolean, boolean, text, jsonb, text, text, boolean
) from public, anon, authenticated, service_role;
grant execute on function private.create_customer_portal_link(
  uuid, uuid, uuid, uuid, text, text, timestamptz, boolean, uuid, integer,
  jsonb, jsonb, text, boolean, boolean, text, jsonb, text, text, boolean
) to authenticated;

create or replace function private.customer_portal_change_link(
  p_team uuid, p_event uuid, p_op uuid, p_id uuid, p_version integer,
  p_kind text, p_mode text, p_expires timestamptz,
  p_policy_mode text default 'keep', p_field_policy_override jsonb default null,
  p_notice_mode text default 'keep', p_notice_override jsonb default null,
  p_realtime_mode text default 'keep', p_allow_realtime_import_override boolean default null,
  p_cutoff_locked boolean default null, p_chat_permissions_mode text default 'keep', p_chat_permissions jsonb default null,
  p_show_product_quick_presets boolean default null
) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team, p_event);
  v_scope text := 'manager:' || v_actor;
  v_hash text := private.customer_portal_payload_hash(
    jsonb_build_array(p_team, p_event, p_id, p_version, p_mode, p_expires at time zone 'UTC')
    || case when p_policy_mode = 'keep' and p_notice_mode = 'keep' and p_field_policy_override is null and p_notice_override is null
      then '[]'::jsonb else jsonb_build_array(p_policy_mode, p_field_policy_override, p_notice_mode, p_notice_override) end
    || case when p_realtime_mode = 'keep' and p_allow_realtime_import_override is null and p_cutoff_locked is null
      and p_chat_permissions_mode = 'keep' and p_chat_permissions is null then '[]'::jsonb
      else jsonb_build_array(p_realtime_mode, p_allow_realtime_import_override, p_cutoff_locked, p_chat_permissions_mode, p_chat_permissions) end
    || case when p_show_product_quick_presets is null then '[]'::jsonb
      else jsonb_build_array('showProductQuickPresets', p_show_product_quick_presets) end
  );
  v_grants jsonb;
  v_notice record;
  v_link private.customer_portal_links;
  v_result jsonb;
begin
  v_result := private.customer_portal_replay(v_scope, p_op, p_kind, v_hash);
  if v_result is not null then
    if p_kind <> 'link_revoked' then
      select * into v_link from private.customer_portal_links where (team_id, event_id, id) = (p_team, p_event, p_id);
      if found and v_link.revoked_at is null and v_link.token_ciphertext is not null then
        return jsonb_set(v_result, '{link,token}', to_jsonb(private.customer_portal_decrypt(v_link.token_ciphertext)));
      end if;
    end if;
    return jsonb_set(v_result, '{link,token}', 'null'::jsonb);
  end if;
  select * into v_link from private.customer_portal_links where (team_id, event_id, id) = (p_team, p_event, p_id) for update;
  if not found then raise exception 'This link is unavailable.' using errcode = '42501'; end if;
  if v_link.revoked_at is not null then raise exception 'This link has been revoked.' using errcode = '23514'; end if;
  if p_kind <> 'link_revoked' and exists(select from private.demand_customers c
    where (c.team_id, c.id) = (p_team, v_link.customer_id)
      and private.customer_portal_is_temporary_customer(p_team, c.id, c.source_system)) then
    raise exception 'Temporary field additions cannot use share links.' using errcode = '22023';
  end if;
  if v_link.revision is distinct from p_version then raise exception 'Refresh this link before saving.' using errcode = '40001'; end if;
  if p_kind = 'link_revoked' then
    v_link.revoked_at := clock_timestamp();
    v_link.revoked_by := v_actor;
    v_link.token_ciphertext := null;
  else
    perform private.customer_portal_settings(p_mode, case when p_expires is distinct from v_link.expires_at then p_expires end);
    if (p_policy_mode in ('keep', 'inherit', 'custom')) is not true or (p_notice_mode in ('keep', 'inherit', 'custom')) is not true
      or (p_policy_mode <> 'custom' and p_field_policy_override is not null)
      or (p_notice_mode <> 'custom' and p_notice_override is not null) then
      raise exception 'Invalid override mode or value.' using errcode = '22023';
    end if;
    if p_policy_mode = 'custom' then
      if not private.customer_portal_valid_field_policy(p_field_policy_override) then
        raise exception 'Invalid field policy override.' using errcode = '22023';
      end if;
      perform private.customer_portal_check_event_priorities(p_team, p_event, p_field_policy_override);
      if p_show_product_quick_presets is null and v_link.field_policy_override is null then
        v_link.show_product_quick_presets := private.customer_portal_effective_show_product_quick_presets(v_link);
      end if;
      v_link.field_policy_override := p_field_policy_override;
    elsif p_policy_mode = 'inherit' then
      v_link.field_policy_override := null;
    end if;
    if p_show_product_quick_presets is not null then
      v_link.show_product_quick_presets := p_show_product_quick_presets;
    elsif p_policy_mode = 'inherit' then
      v_link.show_product_quick_presets := true;
    end if;
    if p_notice_mode = 'custom' then
      select * into strict v_notice from private.customer_portal_parse_notice(p_notice_override, p_team, p_event, v_actor);
      if v_notice.enabled and (v_link.notice_override_enabled is distinct from true or v_link.notice_override_version = 0
        or (v_link.notice_override_title, v_link.notice_override_body, v_link.notice_override_images) is distinct from (v_notice.title, v_notice.body, v_notice.images)) then
        v_link.notice_override_version := v_link.notice_override_version + 1;
      end if;
      v_link.notice_override_enabled := v_notice.enabled;
      v_link.notice_override_title := v_notice.title;
      v_link.notice_override_body := v_notice.body;
      v_link.notice_override_images := v_notice.images;
    elsif p_notice_mode = 'inherit' then
      v_link.notice_override_enabled := null;
      v_link.notice_override_title := null;
      v_link.notice_override_body := null;
      v_link.notice_override_images := null;
    else
      perform private.customer_portal_check_image_access(v_link.notice_override_images, p_team, p_event, v_actor);
    end if;
    if (p_realtime_mode in ('keep', 'inherit', 'custom')) is not true
      or (p_realtime_mode = 'custom') <> (p_allow_realtime_import_override is not null)
      or (p_chat_permissions_mode in ('keep', 'inherit', 'custom')) is not true
      or (p_chat_permissions_mode = 'custom') <> (p_chat_permissions is not null) then
      raise exception 'Invalid override mode or value.' using errcode = '22023';
    end if;
    if p_chat_permissions_mode = 'custom' then
      v_grants := private.customer_portal_parse_chat_permissions(p_team, p_event, p_chat_permissions);
    end if;
    if p_realtime_mode <> 'keep' then
      v_link.allow_realtime_import_override := p_allow_realtime_import_override;
    end if;
    v_link.cutoff_locked := coalesce(p_cutoff_locked, v_link.cutoff_locked);
    if p_chat_permissions_mode <> 'keep' then
      v_link.chat_permissions_override := p_chat_permissions_mode = 'custom';
      delete from private.customer_portal_chat_permissions where link_id = v_link.id;
      if v_link.chat_permissions_override then
        insert into private.customer_portal_chat_permissions(team_id, event_id, link_id, room_id, permission, updated_by)
        select v_link.team_id, v_link.event_id, v_link.id, g."roomId", g.permission, v_actor
          from jsonb_to_recordset(v_grants) g("roomId" uuid, permission text);
      end if;
    end if;
    v_link.access_mode := p_mode;
    v_link.expires_at := p_expires;
  end if;
  update private.customer_portal_links set
    revoked_at = v_link.revoked_at,
    revoked_by = v_link.revoked_by,
    token_ciphertext = v_link.token_ciphertext,
    field_policy_override = v_link.field_policy_override,
    notice_override_enabled = v_link.notice_override_enabled,
    notice_override_title = v_link.notice_override_title,
    notice_override_body = v_link.notice_override_body,
    notice_override_images = v_link.notice_override_images,
    notice_override_version = v_link.notice_override_version,
    allow_realtime_import_override = v_link.allow_realtime_import_override,
    cutoff_locked = v_link.cutoff_locked,
    show_product_quick_presets = v_link.show_product_quick_presets,
    chat_permissions_override = v_link.chat_permissions_override,
    access_mode = v_link.access_mode,
    expires_at = v_link.expires_at,
    updated_at = clock_timestamp(),
    updated_by = v_actor,
    revision = revision + 1
  where id = p_id
  returning * into v_link;
  perform private.customer_portal_audit(v_link, p_kind, v_actor, jsonb_build_object('accessMode', v_link.access_mode, 'expiresAt', v_link.expires_at));
  insert into private.customer_portal_receipts(scope_key, operation_id, command_type, payload_hash, response)
    values(v_scope, p_op, p_kind, v_hash, jsonb_build_object('link', private.customer_portal_link_summary(v_link, false)));
  return jsonb_build_object('link', private.customer_portal_link_summary(v_link, true));
end $$;
revoke all on function private.customer_portal_change_link(
  uuid, uuid, uuid, uuid, integer, text, text, timestamptz, text, jsonb, text, jsonb,
  text, boolean, boolean, text, jsonb, boolean
) from public, anon, authenticated, service_role;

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
  verification_keys constant text[] := array['maxClaims', 'maxVisits', 'verificationMode', 'verificationQuestion', 'passcode', 'answers'];
begin
  if jsonb_typeof(p) is distinct from 'object' or
    (p - verification_keys) - array[
      'label', 'expiresAt', 'accessMode', 'childExpiryMode', 'childExpiryDays',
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
  foreach key in array array['cutoffLocked', 'chatPermissionsOverride', 'allowRealtimeImportOverride', 'showProductQuickPresets'] loop
    if p ? key and jsonb_typeof(p->key) <> 'boolean'
      and not (key in ('allowRealtimeImportOverride', 'showProductQuickPresets') and p->key = 'null'::jsonb) then
      raise exception 'Invalid %.', key using errcode = '22023';
    end if;
  end loop;
  i.label := coalesce(p->>'label', i.label);
  i.access_mode := coalesce(p->>'accessMode', i.access_mode);
  i.child_expiry_mode := coalesce(p->>'childExpiryMode', i.child_expiry_mode);
  if p ? 'childExpiryDays' then
    i.child_expiry_days := case when p->'childExpiryDays' <> 'null'::jsonb then private.field_integer(p->'childExpiryDays', 1, 365) end;
  elsif i.child_expiry_mode <> 'days' then i.child_expiry_days := null;
  end if;
  if length(i.label) > 120 or i.access_mode not in ('editable', 'read_only') or i.child_expiry_mode not in ('days', 'inherit', 'never', 'until_event_end')
    or (i.child_expiry_mode = 'days') <> (i.child_expiry_days is not null) then raise exception 'Invalid intake settings.' using errcode = '22023'; end if;
  if p ? 'expiresAt' then
    if jsonb_typeof(p->'expiresAt') not in ('null', 'string') or (p->>'expiresAt') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}([Tt ]|$)' then
      raise exception 'Invalid expiry.' using errcode = '22023';
    end if;
    i.expires_at := (p->>'expiresAt')::timestamptz;
    if not isfinite(i.expires_at) or i.expires_at <= clock_timestamp() then raise exception 'Invalid expiry.' using errcode = '22023'; end if;
  end if;
  if p ? 'allowRealtimeImportOverride' then i.allow_realtime_import_override := (p->>'allowRealtimeImportOverride')::boolean; end if;
  i.cutoff_locked := coalesce((p->>'cutoffLocked')::boolean, i.cutoff_locked);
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

notify pgrst, 'reload schema';

commit;
