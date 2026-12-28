begin;
set local lock_timeout = '5s';

-- Normalize any pre-Wave-K Agnes feature overrides that listed TokenRouter alongside Direct
-- before tightening private.tweet_ai_valid_feature_overrides(jsonb) used by the table CHECK.
update private.platform_ai_settings
set feature_overrides = coalesce((
  select jsonb_object_agg(
    entry.k,
    case
      when jsonb_typeof(entry.v) = 'object'
        and entry.v->>'modelId' = 'agnes'
        and entry.v ? 'channelOrder'
        and entry.v->'channelOrder' <> '["direct"]'::jsonb
        and exists (
          select 1
          from jsonb_array_elements_text(entry.v->'channelOrder') as ch
          where ch = 'direct'
        )
      then jsonb_set(entry.v, '{channelOrder}', '["direct"]'::jsonb)
      else entry.v
    end
  )
  from jsonb_each(feature_overrides) as entry(k, v)
), '{}'::jsonb)
where exists (
  select 1
  from jsonb_each(feature_overrides) as entry(k, v)
  where jsonb_typeof(entry.v) = 'object'
    and entry.v->>'modelId' = 'agnes'
    and entry.v ? 'channelOrder'
    and entry.v->'channelOrder' <> '["direct"]'::jsonb
);

-- Per-feature routing for tweet autofill. Agnes has no TokenRouter route.
create or replace function private.tweet_ai_valid_feature_overrides(p_map jsonb)
returns boolean language sql immutable security invoker set search_path = '' as $$
  select p_map is not null
    and jsonb_typeof(p_map) = 'object'
    and not exists (
      select 1
      from jsonb_each(p_map) as entry(k, v)
      where k not in ('copilot', 'catalog_finder_vision', 'catalog_finder_grounding', 'map_ai_draft', 'tweet_ai_autofill')
        or jsonb_typeof(v) <> 'object'
        or exists (
          select 1
          from jsonb_each(v) as sub(sk, sv)
          where sk not in ('modelId', 'channelOrder', 'directModel', 'tokenRouterModel')
            or (
              sk = 'modelId'
              and (
                jsonb_typeof(sv) <> 'string'
                or (sv #>> '{}') not in ('agnes', 'gemini', 'openai', 'kimi')
                or (k in ('catalog_finder_grounding', 'map_ai_draft') and (sv #>> '{}') <> 'gemini')
              )
            )
            or (
              sk = 'channelOrder'
              and (
                jsonb_typeof(sv) <> 'array'
                or jsonb_array_length(sv) not between 1 and 2
                or exists (
                  select 1
                  from jsonb_array_elements(sv) as elem
                  where jsonb_typeof(elem) <> 'string'
                    or (elem #>> '{}') not in ('direct', 'tokenrouter')
                    or (k = 'catalog_finder_grounding' and (elem #>> '{}') <> 'direct')
                )
                or (
                  select count(distinct elem #>> '{}')
                  from jsonb_array_elements(sv) as elem
                ) <> jsonb_array_length(sv)
              )
            )
            or (
              sk = 'directModel'
              and (
                jsonb_typeof(sv) <> 'string'
                or not private.tweet_ai_valid_model_override_name(sv #>> '{}')
              )
            )
            or (
              sk = 'tokenRouterModel'
              and (
                k = 'catalog_finder_grounding'
                or jsonb_typeof(sv) <> 'string'
                or not private.tweet_ai_valid_model_override_name(sv #>> '{}')
              )
            )
        )
        or (
          (v->>'modelId') = 'agnes'
          and (
            (
              v ? 'channelOrder'
              and v->'channelOrder' <> '["direct"]'::jsonb
            )
            or (v ? 'tokenRouterModel')
          )
        )
    );
$$;
revoke all on function private.tweet_ai_valid_feature_overrides(jsonb) from public, anon, authenticated, service_role;

create or replace function public.platform_admin_update_ai_settings(
  p_expected_version integer, p_model_order text[], p_enabled_models text[],
  p_default_channel_order text[], p_channel_order_by_model jsonb default '{}'::jsonb,
  p_model_overrides jsonb default '{}'::jsonb, p_feature_overrides jsonb default null
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.require_platform_super_admin();
  v_row private.platform_ai_settings;
  v_enabled text[];
  v_channel_map jsonb := '{}'::jsonb;
  v_override_map jsonb := '{}'::jsonb;
  v_feature_map jsonb := null;
  v_key text;
  v_val jsonb;
  v_sub_key text;
  v_sub_val jsonb;
  v_trimmed text;
  v_slot_obj jsonb;
  v_channels text[];
begin
  if p_expected_version is null or p_expected_version < 1 then
    raise exception 'Invalid expected settings version.' using errcode = '22023';
  end if;
  if not private.tweet_ai_valid_model_order(p_model_order) then
    raise exception 'Invalid model order permutation.' using errcode = '22023';
  end if;
  if not private.tweet_ai_valid_models(p_enabled_models) then
    raise exception 'Invalid enabled AI models.' using errcode = '22023';
  end if;
  if not private.tweet_ai_valid_channel_order(p_default_channel_order) then
    raise exception 'Invalid default channel order.' using errcode = '22023';
  end if;

  if p_channel_order_by_model is null then
    v_channel_map := '{}'::jsonb;
  elsif jsonb_typeof(p_channel_order_by_model) <> 'object' then
    raise exception 'channelOrderByModel must be a JSON object.' using errcode = '22023';
  else
    for v_key, v_val in select key, value from jsonb_each(p_channel_order_by_model) loop
      if v_key not in ('agnes', 'gemini', 'openai', 'kimi') then
        raise exception 'Unknown AI slot in channelOrderByModel.' using errcode = '22023';
      end if;
      if v_val = 'null'::jsonb then
        continue;
      end if;
      if jsonb_typeof(v_val) <> 'array' then
        raise exception 'Per-slot channel order must be an array.' using errcode = '22023';
      end if;
      if exists (select 1 from jsonb_array_elements(v_val) e where jsonb_typeof(e) <> 'string') then
        raise exception 'Per-slot channel order entries must be strings.' using errcode = '22023';
      end if;
      v_channels := array(select jsonb_array_elements_text(v_val));
      if not private.tweet_ai_valid_channel_order(v_channels) then
        raise exception 'Invalid per-slot channel order.' using errcode = '22023';
      end if;
      v_channel_map := v_channel_map || jsonb_build_object(v_key, to_jsonb(v_channels));
    end loop;
  end if;

  if p_model_overrides is null then
    v_override_map := '{}'::jsonb;
  elsif jsonb_typeof(p_model_overrides) <> 'object' then
    raise exception 'modelOverrides must be a JSON object.' using errcode = '22023';
  else
    for v_key, v_val in select key, value from jsonb_each(p_model_overrides) loop
      if v_key not in ('agnes', 'gemini', 'openai', 'kimi') then
        raise exception 'Unknown AI slot in modelOverrides.' using errcode = '22023';
      end if;
      if v_val = 'null'::jsonb then
        continue;
      end if;
      if jsonb_typeof(v_val) <> 'object' then
        raise exception 'Per-slot model override must be a JSON object.' using errcode = '22023';
      end if;
      v_slot_obj := '{}'::jsonb;
      for v_sub_key, v_sub_val in select key, value from jsonb_each(v_val) loop
        if v_sub_key not in ('directModel', 'tokenRouterModel') then
          raise exception 'Unknown model override key.' using errcode = '22023';
        end if;
        if v_sub_val = 'null'::jsonb then
          continue;
        end if;
        if jsonb_typeof(v_sub_val) <> 'string' then
          raise exception 'Model override value must be a string.' using errcode = '22023';
        end if;
        v_trimmed := btrim(v_sub_val #>> '{}');
        if v_trimmed = '' then
          continue;
        end if;
        if not private.tweet_ai_valid_model_override_name(v_trimmed) then
          raise exception 'Invalid model override identifier.' using errcode = '22023';
        end if;
        v_slot_obj := v_slot_obj || jsonb_build_object(v_sub_key, v_trimmed);
      end loop;
      if v_slot_obj <> '{}'::jsonb then
        v_override_map := v_override_map || jsonb_build_object(v_key, v_slot_obj);
      end if;
    end loop;
  end if;

  if p_feature_overrides is not null then
    if jsonb_typeof(p_feature_overrides) <> 'object' then
      raise exception 'featureOverrides must be a JSON object.' using errcode = '22023';
    end if;
    v_feature_map := '{}'::jsonb;
    for v_key, v_val in select key, value from jsonb_each(p_feature_overrides) loop
      if v_key not in ('copilot', 'catalog_finder_vision', 'catalog_finder_grounding', 'map_ai_draft', 'tweet_ai_autofill') then
        raise exception 'Unknown AI feature key in featureOverrides.' using errcode = '22023';
      end if;
      if v_val = 'null'::jsonb then
        continue;
      end if;
      if jsonb_typeof(v_val) <> 'object' then
        raise exception 'Per-feature override must be a JSON object.' using errcode = '22023';
      end if;
      v_slot_obj := '{}'::jsonb;
      for v_sub_key, v_sub_val in select key, value from jsonb_each(v_val) loop
        if v_sub_key not in ('modelId', 'channelOrder', 'directModel', 'tokenRouterModel') then
          raise exception 'Unknown feature override key.' using errcode = '22023';
        end if;
        if v_sub_val = 'null'::jsonb then
          continue;
        end if;
        if v_sub_key = 'modelId' then
          if jsonb_typeof(v_sub_val) <> 'string' then
            raise exception 'Feature modelId must be a string.' using errcode = '22023';
          end if;
          v_trimmed := btrim(v_sub_val #>> '{}');
          if v_trimmed = '' then
            continue;
          end if;
          if v_trimmed not in ('agnes', 'gemini', 'openai', 'kimi') then
            raise exception 'Invalid feature modelId.' using errcode = '22023';
          end if;
          if v_key in ('catalog_finder_grounding', 'map_ai_draft') and v_trimmed <> 'gemini' then
            raise exception 'This AI feature only supports the gemini slot.' using errcode = '22023';
          end if;
          v_slot_obj := v_slot_obj || jsonb_build_object('modelId', v_trimmed);
        elsif v_sub_key = 'channelOrder' then
          if jsonb_typeof(v_sub_val) <> 'array' then
            raise exception 'Feature channelOrder must be an array.' using errcode = '22023';
          end if;
          if exists (select 1 from jsonb_array_elements(v_sub_val) e where jsonb_typeof(e) <> 'string') then
            raise exception 'Feature channelOrder entries must be strings.' using errcode = '22023';
          end if;
          v_channels := array(select jsonb_array_elements_text(v_sub_val));
          if not private.tweet_ai_valid_channel_order(v_channels) then
            raise exception 'Invalid feature channelOrder.' using errcode = '22023';
          end if;
          if v_key = 'catalog_finder_grounding' and v_channels <> array['direct'] then
            raise exception 'Grounding search only supports direct channel.' using errcode = '22023';
          end if;
          v_slot_obj := v_slot_obj || jsonb_build_object('channelOrder', to_jsonb(v_channels));
        else
          if v_sub_key = 'tokenRouterModel' and v_key = 'catalog_finder_grounding' then
            raise exception 'Grounding search does not support TokenRouter overrides.' using errcode = '22023';
          end if;
          if jsonb_typeof(v_sub_val) <> 'string' then
            raise exception 'Feature model override must be a string.' using errcode = '22023';
          end if;
          v_trimmed := btrim(v_sub_val #>> '{}');
          if v_trimmed = '' then
            continue;
          end if;
          if not private.tweet_ai_valid_model_override_name(v_trimmed) then
            raise exception 'Invalid feature model override identifier.' using errcode = '22023';
          end if;
          v_slot_obj := v_slot_obj || jsonb_build_object(v_sub_key, v_trimmed);
        end if;
      end loop;
      if (v_slot_obj->>'modelId') = 'agnes' then
        if (v_slot_obj ? 'channelOrder')
          and v_slot_obj->'channelOrder' <> '["direct"]'::jsonb
        then
          raise exception 'Agnes AI only supports the direct channel.' using errcode = '22023';
        end if;
        if (v_slot_obj ? 'tokenRouterModel') then
          raise exception 'Agnes AI does not support TokenRouter overrides.' using errcode = '22023';
        end if;
      end if;
      if v_slot_obj <> '{}'::jsonb then
        v_feature_map := v_feature_map || jsonb_build_object(v_key, v_slot_obj);
      end if;
    end loop;
  end if;

  v_enabled := array(
    select m
    from unnest(p_model_order) with ordinality as ord(m, i)
    where m = any(p_enabled_models)
    order by i
  );

  insert into private.platform_ai_settings (id) values (1) on conflict (id) do nothing;
  select * into strict v_row from private.platform_ai_settings where id = 1 for update;

  if v_row.version <> p_expected_version then
    raise exception 'Platform AI settings have changed. Reload and try again.' using errcode = 'PT409';
  end if;

  update private.platform_ai_settings
    set model_order = p_model_order,
        enabled_models = v_enabled,
        default_channel_order = p_default_channel_order,
        channel_order_by_model = v_channel_map,
        model_overrides = v_override_map,
        feature_overrides = coalesce(v_feature_map, v_row.feature_overrides),
        version = version + 1,
        updated_at = clock_timestamp(),
        updated_by = v_actor
    where id = 1
    returning * into strict v_row;

  return private.platform_ai_settings_json(v_row);
end;
$$;
revoke all on function public.platform_admin_update_ai_settings(integer,text[],text[],text[],jsonb,jsonb,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.platform_admin_update_ai_settings(integer,text[],text[],text[],jsonb,jsonb,jsonb) to authenticated;

-- NULL means unrestricted. Children always resolve scope from the intake link.
alter table private.customer_portal_intake_links
  add column if not exists allowed_event_days date[] default null,
  add column if not exists allowed_hall_ids uuid[] default null;
alter table private.customer_portal_profiles
  add column if not exists intake_allowed_event_days date[] default null,
  add column if not exists intake_allowed_hall_ids uuid[] default null;

do $$
begin
  if not exists (select from pg_constraint where conrelid = 'private.customer_portal_intake_links'::regclass
    and conname = 'customer_portal_intake_links_allowed_event_days_check') then
    alter table private.customer_portal_intake_links add constraint customer_portal_intake_links_allowed_event_days_check
      check (allowed_event_days is null or
        (cardinality(allowed_event_days) > 0 and array_position(allowed_event_days, null) is null));
  end if;
  if not exists (select from pg_constraint where conrelid = 'private.customer_portal_intake_links'::regclass
    and conname = 'customer_portal_intake_links_allowed_hall_ids_check') then
    alter table private.customer_portal_intake_links add constraint customer_portal_intake_links_allowed_hall_ids_check
      check (allowed_hall_ids is null or
        (cardinality(allowed_hall_ids) > 0 and array_position(allowed_hall_ids, null) is null));
  end if;
  if not exists (select from pg_constraint where conrelid = 'private.customer_portal_profiles'::regclass
    and conname = 'customer_portal_profiles_intake_allowed_event_days_check') then
    alter table private.customer_portal_profiles add constraint customer_portal_profiles_intake_allowed_event_days_check
      check (intake_allowed_event_days is null or
        (cardinality(intake_allowed_event_days) > 0 and array_position(intake_allowed_event_days, null) is null));
  end if;
  if not exists (select from pg_constraint where conrelid = 'private.customer_portal_profiles'::regclass
    and conname = 'customer_portal_profiles_intake_allowed_hall_ids_check') then
    alter table private.customer_portal_profiles add constraint customer_portal_profiles_intake_allowed_hall_ids_check
      check (intake_allowed_hall_ids is null or
        (cardinality(intake_allowed_hall_ids) > 0 and array_position(intake_allowed_hall_ids, null) is null));
  end if;
end;
$$;

create or replace function private.customer_portal_parse_scope_days(p_value jsonb)
returns date[] language plpgsql immutable security invoker set search_path = '' as $$
declare
  elem jsonb;
  v_s text;
  v_d date;
  days date[] := '{}';
begin
  if p_value is null or p_value = 'null'::jsonb then return null; end if;
  if jsonb_typeof(p_value) <> 'array' or jsonb_array_length(p_value) not between 1 and 366 then
    raise exception 'Choose between 1 and 366 event days.' using errcode = '22023';
  end if;
  for elem in select value from jsonb_array_elements(p_value) loop
    v_s := elem #>> '{}';
    if jsonb_typeof(elem) <> 'string' or v_s !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or left(v_s, 4) = '0000' then
      raise exception 'Invalid event day.' using errcode = '22023';
    end if;
    begin
      v_d := v_s::date;
    exception when datetime_field_overflow or invalid_datetime_format or invalid_parameter_value then
      raise exception 'Invalid event day.' using errcode = '22023';
    end;
    if to_char(v_d, 'YYYY-MM-DD') <> v_s then
      raise exception 'Invalid event day.' using errcode = '22023';
    end if;
    days := array_append(days, v_d);
  end loop;
  return array(select distinct d from unnest(days) d order by d);
end;
$$;
revoke all on function private.customer_portal_parse_scope_days(jsonb) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_parse_scope_hall_ids(p_team_id uuid, p_value jsonb)
returns uuid[] language plpgsql stable security invoker set search_path = '' as $$
declare
  ids uuid[];
begin
  if p_value is null or p_value = 'null'::jsonb then return null; end if;
  if jsonb_typeof(p_value) <> 'array' or jsonb_array_length(p_value) not between 1 and 200 then
    raise exception 'Choose between 1 and 200 halls.' using errcode = '22023';
  end if;
  ids := array(select distinct private.customer_portal_uuid(elem) as id
    from jsonb_array_elements(p_value) elem order by id);
  if cardinality(ids) <> (
    select count(*) from public.halls h
    join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
    where h.team_id = p_team_id and h.id = any(ids)
      and h.archived_at is null and v.archived_at is null
  ) then
    raise exception 'Choose active halls belonging to this team.' using errcode = '22023';
  end if;
  return ids;
end;
$$;
revoke all on function private.customer_portal_parse_scope_hall_ids(uuid,jsonb) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_effective_scope(p_link private.customer_portal_links)
returns table(allowed_event_days date[], allowed_hall_ids uuid[])
language sql stable security invoker set search_path = '' as $$
  select i.allowed_event_days, i.allowed_hall_ids
  from (values (p_link.source_intake_id)) as source(id)
  left join private.customer_portal_intake_links i
    on (i.team_id, i.event_id, i.id) = (p_link.team_id, p_link.event_id, source.id);
$$;
revoke all on function private.customer_portal_effective_scope(private.customer_portal_links) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_location_in_scope(
  p_allowed_days date[], p_allowed_halls uuid[], p_event_day date, p_hall_id uuid
) returns boolean language sql immutable security invoker set search_path = '' as $$
  select (p_allowed_days is null or (p_event_day is not null and p_event_day = any(p_allowed_days)))
     and (p_allowed_halls is null or (p_hall_id is not null and p_hall_id = any(p_allowed_halls)));
$$;
revoke all on function private.customer_portal_location_in_scope(date[],uuid[],date,uuid) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_scope_days_json(p_allowed_days date[])
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select case when p_allowed_days is not null then
    coalesce(jsonb_agg(to_char(d, 'YYYY-MM-DD') order by d), '[]'::jsonb) end
  from unnest(p_allowed_days) d;
$$;
revoke all on function private.customer_portal_scope_days_json(date[]) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_scope_halls_json(p_team_id uuid, p_allowed_halls uuid[])
returns jsonb language sql stable security invoker set search_path = '' as $$
  select case when p_allowed_halls is not null then
    coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'name', h.name, 'venueName', v.name)
      order by v.name, h.name, h.id), '[]'::jsonb) end
  from public.halls h
  join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
  where h.team_id = p_team_id and h.id = any(p_allowed_halls)
    and h.archived_at is null and v.archived_at is null;
$$;
revoke all on function private.customer_portal_scope_halls_json(uuid,uuid[]) from public, anon, authenticated, service_role;

-- Profiles store optional defaults. Omitted fields on update retain their value.
create or replace function private.customer_portal_profile_json(p private.customer_portal_profiles)
returns jsonb language sql stable security invoker set search_path = '' as $$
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
    'intakeAllowedEventDays', private.customer_portal_scope_days_json(p.intake_allowed_event_days),
    'intakeAllowedHallIds', to_jsonb(p.intake_allowed_hall_ids),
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
revoke all on function private.customer_portal_profile_json(private.customer_portal_profiles) from public, anon, authenticated, service_role;

create or replace function private.save_customer_portal_profile(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_profile_id uuid default null,
  p_expected_revision integer default null, p_payload jsonb default '{}'
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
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
  v_intake_allowed_days date[];
  v_intake_allowed_halls uuid[];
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
      'intakeAllowedEventDays', 'intakeAllowedHallIds',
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
      raise exception 'This portal profile changed. Refresh before saving.' using errcode = 'PT409';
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

  v_intake_allowed_days := case when p_payload ? 'intakeAllowedEventDays'
    then private.customer_portal_parse_scope_days(p_payload->'intakeAllowedEventDays')
    else v_profile.intake_allowed_event_days end;
  v_intake_allowed_halls := case when p_payload ? 'intakeAllowedHallIds'
    then private.customer_portal_parse_scope_hall_ids(p_team_id, p_payload->'intakeAllowedHallIds')
    else v_profile.intake_allowed_hall_ids end;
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
      intake_allowed_event_days, intake_allowed_hall_ids,
      allow_realtime_import, cutoff_locked, show_product_quick_presets, default_chat_permissions,
      field_policy, notice_enabled, notice_title, notice_body, notice_images, notice_version, created_by, updated_by
    )
    values(
      p_team_id, p_event_id, v_scope_kind, v_name, v_description, v_is_default, coalesce(p_payload->>'accessMode', 'editable'),
      v_expiry, v_expiry_mode, v_expiry_exact_at,
      v_intake_child_mode, v_intake_child_offset,
      v_intake_child_days, v_intake_child_exact_at,
      v_intake_show_team_name, v_intake_show_event_name,
      v_intake_allowed_days, v_intake_allowed_halls,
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
      intake_allowed_event_days = v_intake_allowed_days,
      intake_allowed_hall_ids = v_intake_allowed_halls,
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
end;
$$;
revoke all on function private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb) from public, anon, authenticated, service_role;
grant execute on function private.save_customer_portal_profile(uuid,uuid,uuid,uuid,integer,jsonb) to authenticated;

create or replace function private.customer_portal_intake_summary(i private.customer_portal_intake_links)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.customer_portal_intake_defaults(
    i.max_claims, i.max_visits, i.verification_mode, i.verification_question, i.verification_secret_ciphertext
  )
    || jsonb_build_object(
      'intakeId', i.id,
      'allowedEventDays', private.customer_portal_scope_days_json(i.allowed_event_days),
      'allowedHallIds', to_jsonb(i.allowed_hall_ids),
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
revoke all on function private.customer_portal_intake_summary(private.customer_portal_intake_links) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_apply_intake_payload(
  i private.customer_portal_intake_links, p jsonb, actor uuid
)
returns private.customer_portal_intake_links language plpgsql volatile security invoker set search_path = '' as $$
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
      'showTeamName', 'showEventName', 'allowedEventDays', 'allowedHallIds',
      'allowRealtimeImportOverride', 'cutoffLocked', 'showProductQuickPresets',
      'fieldPolicyOverride', 'noticeOverride', 'chatPermissionsOverride', 'chatPermissions'
    ] <> '{}' then
    raise exception 'Invalid intake payload.' using errcode = '22023';
  end if;
  if p ? 'allowedEventDays' then
    i.allowed_event_days := private.customer_portal_parse_scope_days(p->'allowedEventDays');
  end if;
  if p ? 'allowedHallIds' then
    i.allowed_hall_ids := private.customer_portal_parse_scope_hall_ids(i.team_id, p->'allowedHallIds');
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
end;
$$;
revoke all on function private.customer_portal_apply_intake_payload(private.customer_portal_intake_links,jsonb,uuid) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_manage_intake(
  t uuid, e uuid, op uuid, id_arg uuid, expected integer, p jsonb, command text
)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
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
      if i.revision is distinct from expected then raise exception 'Intake changed. Refresh before saving.' using errcode = 'PT409'; end if;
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
      allowed_event_days = i.allowed_event_days,
      allowed_hall_ids = i.allowed_hall_ids,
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
end;
$$;
revoke all on function private.customer_portal_manage_intake(uuid,uuid,uuid,uuid,integer,jsonb,text) from public, anon, authenticated, service_role;

create or replace function public.customer_portal_intake_snapshot(p_token text, p_visitor_key text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  i private.customer_portal_intake_links := private.customer_portal_intake_resolve(p_token);
  e public.events;
  t public.teams;
  v_child_expires_at timestamptz;
  reason text;
begin
  if auth.uid() is null and nullif(btrim(p_token),'') is null then raise insufficient_privilege; end if;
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
    'allowedEventDays', private.customer_portal_scope_days_json(i.allowed_event_days),
    'allowedHalls', private.customer_portal_scope_halls_json(i.team_id, i.allowed_hall_ids),
    'priorityDisplayStyle', private.event_priority_display_style_json(e.team_id, e.priority_display_preset, e.priority_display_style_id),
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
end;
$$;
revoke all on function public.customer_portal_intake_snapshot(text,text) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_intake_snapshot(text,text) to anon, authenticated;

create or replace function private.list_customer_portal_links(p_team_id uuid, p_event_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.customer_portal_manager(p_team_id, p_event_id);
  v_team_member boolean;
  v_result jsonb;
begin
  if v_actor is distinct from auth.uid() then raise insufficient_privilege; end if;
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
    'priorityDisplayStyle', private.event_priority_display_style_json(e.team_id, e.priority_display_preset, e.priority_display_style_id),
    'eventStatus', case when e.status = 'settling' then 'active' else e.status end,
    'eventStartsAt', private.customer_portal_event_start_at(p_team_id, p_event_id),
    'eventEndsAt', private.customer_portal_event_end_at(p_team_id, p_event_id),
    'eventDays', coalesce((
      select jsonb_agg(to_char(d.day, 'YYYY-MM-DD') order by d.day)
      from public.event_days d
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    ), '[]'::jsonb),
    'eventHalls', (
      with hall_ids as (
        select hall_id from private.event_map_halls where (team_id, event_id) = (p_team_id, p_event_id)
        union
        select hall_id from public.event_maps where (team_id, event_id) = (p_team_id, p_event_id)
      ), ordered_halls as (
        select h.id, h.name, v.id as venue_id, v.name as venue_name,
          (row_number() over (order by av.sort_order nulls last, v.name, v.id,
            ho.sort_order nulls last, h.name, h.id) - 1)::integer as sort_order,
          array(
            select distinct to_char(m.event_day, 'YYYY-MM-DD') from public.event_maps m
            where (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id)
              and m.event_day is not null order by 1
          ) as mapped_days
        from hall_ids ids
        join public.halls h on (h.team_id, h.id) = (p_team_id, ids.hall_id) and h.archived_at is null
        join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id) and v.archived_at is null
        left join private.activity_map_venues av
          on (av.team_id, av.event_id, av.venue_id) = (p_team_id, p_event_id, v.id)
        left join private.activity_map_hall_orders ho
          on (ho.team_id, ho.event_id, ho.hall_id) = (p_team_id, p_event_id, h.id)
      )
      select coalesce(jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'venueId', venue_id, 'venueName', venue_name,
        'sortOrder', sort_order, 'mappedDays', mapped_days
      ) order by sort_order), '[]'::jsonb) from ordered_halls
    ),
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
                or private.can_manage_event(p_team_id, p.event_id)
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
end;
$$;
revoke all on function private.list_customer_portal_links(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function private.list_customer_portal_links(uuid,uuid) to authenticated;

-- Restrict the catalog and dictionary, but retain the customer's existing tasks.
drop function if exists private.customer_portal_catalog_mode(uuid,uuid,jsonb,boolean,boolean);
create or replace function private.customer_portal_catalog_mode(
  p_team uuid, p_event uuid, p_days jsonb, p_include_prices boolean, p_sparse boolean,
  p_allowed_days date[] default null, p_allowed_halls uuid[] default null
)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with locations as (
    select event_day,hall_id from private.event_map_halls where (team_id,event_id)=(p_team,p_event)
    union select event_day,hall_id from public.event_maps where (team_id,event_id)=(p_team,p_event)
  ), halls as materialized (
    select h.id,h.name,v.name venue,l.event_day,m.id map_id,m.template_version_id,
      coalesce(m.published_booth_count,0) booth_count,
      case when m.id is not null then jsonb_strip_nulls(jsonb_build_object('format',m.numbering_rules->'format',
        'numberWidth',m.numbering_rules->'numberWidth','splitNumbering',m.numbering_rules->'splitNumbering')) end numbering,
      coalesce(m.published_booth_count,0)>0 and private.task_entry_day_open(p_team,p_event,l.event_day) can_add
    from locations l join public.halls h on (h.team_id,h.id)=(p_team,l.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(p_team,h.venue_id) and v.archived_at is null
    left join public.event_maps m on (m.team_id,m.event_id,m.hall_id)=(p_team,p_event,h.id)
      and m.event_day is not distinct from l.event_day
    where private.customer_portal_location_in_scope(p_allowed_days, p_allowed_halls, l.event_day, h.id)
  ), metadata as materialized (
    select * from private.catalog_booth_metadata(p_team,p_event,
      array(select map_id from halls where map_id is not null),true,p_include_prices,null)
  ), by_map as materialized (
    select map_id,jsonb_agg(payload order by booth_id) items from metadata where p_sparse group by map_id
    union all
    select h.map_id,jsonb_agg(
      jsonb_build_object('id',b.id,'code',b.normalized_booth_code,'prefix',b.unit_prefix,'number',b.unit_number,
        'suffix',b.unit_suffix,'cellId',b.cell_key)
      || coalesce(x.payload,'{"hasIndependentTasks":false,"hasCatalogImages":false,"existingProducts":[],"boothName":null,"boothInfoUrl":null}'::jsonb)
      order by b.unit_prefix,b.unit_number,b.unit_suffix,b.id)
    from halls h cross join lateral private.catalog_map_units(p_team,p_event,h.map_id) b
    left join metadata x on (x.map_id,x.booth_id)=(h.map_id,b.id)
    where not p_sparse and h.map_id is not null
    group by h.map_id
  )
  select jsonb_build_object('days', case when p_allowed_days is null then p_days else (
    select coalesce(jsonb_agg(day order by ord), '[]'::jsonb)
    from jsonb_array_elements_text(p_days) with ordinality d(day, ord)
    where day is not null and day::date = any(p_allowed_days)
  ) end, 'canAdd',coalesce(bool_or(h.can_add),false),'halls',coalesce(jsonb_agg(
    jsonb_build_object('id',h.id,'day',h.event_day,'name',h.name,'venueName',h.venue,'mapId',h.map_id,'canAdd',h.can_add)
    || case when h.numbering is null then '{}'::jsonb else jsonb_build_object('numbering',h.numbering) end
    || case when p_sparse then jsonb_build_object('templateVersionId',h.template_version_id,'boothCount',h.booth_count,
         'activeBooths',coalesce(b.items,'[]'::jsonb)) else jsonb_build_object('booths',coalesce(b.items,'[]'::jsonb)) end
    order by h.event_day,h.venue,h.name,h.id),'[]'::jsonb))
  from halls h left join by_map b on b.map_id=h.map_id;
$$;
revoke all on function private.customer_portal_catalog_mode(uuid,uuid,jsonb,boolean,boolean,date[],uuid[]) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_task_lock_reason(
  p_link private.customer_portal_links, p_task public.booth_tasks, p_day date
)
returns text language sql stable security invoker set search_path = '' as $$
  select coalesce(
    private.customer_portal_link_write_lock_reason(p_link),
    private.customer_portal_task_lock_reason(p_link.team_id, p_link.event_id, p_task, p_day),
    (select 'out_of_portal_scope'::text
     from private.customer_portal_effective_scope(p_link) s
     where not private.customer_portal_location_in_scope(
       s.allowed_event_days, s.allowed_hall_ids, p_day,
       coalesce(p_task.field_location_hall_id, (
         select m.hall_id from public.event_booths b
         join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
         where (b.team_id, b.event_id, b.id) = (p_task.team_id, p_task.event_id, p_task.event_booth_id)
       ))
     ))
  );
$$;
revoke all on function private.customer_portal_task_lock_reason(private.customer_portal_links,public.booth_tasks,date) from public, anon, authenticated, service_role;

create or replace function public.customer_portal_snapshot(p_token text, p_catalog_mode text default 'full')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve(p_token, false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_allowed_days date[]; v_allowed_halls uuid[];
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_allow_realtime boolean; v_cutoff_locked boolean; v_show_quick_presets boolean;
  v_show_event_name boolean := true;
  v_quick_presets jsonb;
  v_write_lock text; v_has_valid_name boolean;
  identity jsonb;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb; v_chat_rooms jsonb;
begin
  if auth.uid() is null and nullif(btrim(p_token),'') is null then raise insufficient_privilege; end if;
  if p_catalog_mode is null or p_catalog_mode not in ('full','sparse') then
    raise exception 'Unknown catalog mode.' using errcode='22023';
  end if;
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
  select allowed_event_days, allowed_hall_ids into v_allowed_days, v_allowed_halls
  from private.customer_portal_effective_scope(v_link);
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_days
  from public.event_days where (team_id, event_id) = (v_link.team_id, v_link.event_id)
    and (v_allowed_days is null or day = any(v_allowed_days));
  -- Only an unrestricted, unscheduled event has an undated catalog day.
  v_catalog_days := case when v_allowed_days is null and v_days = '[]'::jsonb
    then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id, v_link.event_id, day::date);

  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId', r.id, 'kind', r.kind, 'eventDay', r.event_day, 'venueId', r.venue_id,
    'hallId', r.hall_id, 'hallName', h.name, 'sortOrder', r.sort_order,
    'label', private.field_chat_room_json(r, v.name, h.name) ->> 'label',
    'permission', cp.permission,
    'canSend', (cp.permission = 'write' and v_has_valid_name and not v_closed)
  ) order by r.sort_order, case r.kind when 'main' then 0 when 'day' then 1 when 'venue' then 2 else 3 end,
    r.event_day nulls first, coalesce(h.name, v.name) nulls first, r.id), '[]'::jsonb)
  into v_chat_rooms
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id, r.event_id, r.id) = (v_link.team_id, v_link.event_id, cp.room_id)
  left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id)
  left join public.halls h on (h.team_id, h.id) = (r.team_id, r.hall_id);

  with customer_items as materialized (
    select t, r, q.item_name, q.quantity_requested, q.reference_unit_price_minor, q.max_unit_price_minor, q.priority, q.note
    from public.booth_tasks t join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id, q.event_id, q.id) = (r.team_id, r.event_id, r.id)
    where (t.team_id, t.event_id, q.customer_id) = (v_link.team_id, v_link.event_id, v_link.customer_id) and t.archived_at is null
  ), customer_tasks as materialized (
    select item.*,loc.l from customer_items item
    cross join lateral (
      select l from private.field_task_locations l
      where (l.team_id,l.event_id,l.task_id)=(v_link.team_id,v_link.event_id,(item.t).id) offset 0
    ) loc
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
  cross join lateral (select coalesce(
    private.customer_portal_task_lock_reason((ct.t).team_id, (ct.t).event_id, ct.t, (ct.l).event_day),
    case when not private.customer_portal_location_in_scope(
      v_allowed_days, v_allowed_halls, (ct.l).event_day, (ct.l).hall_id
    ) then 'out_of_portal_scope' end
  ) value) reason;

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
    ) || case when v_link.source_intake_id is not null or v_allowed_days is not null or v_allowed_halls is not null
      then jsonb_build_object(
        'allowedEventDays', private.customer_portal_scope_days_json(v_allowed_days),
        'allowedHalls', private.customer_portal_scope_halls_json(v_link.team_id, v_allowed_halls)
      ) else '{}'::jsonb end
      || case when v_event.ai_booth_note_enabled then jsonb_build_object('aiBoothNoteEnabled',true) else '{}'::jsonb end
      || case when v_event.priority_display_preset <> 'standard' and (private.event_priority_display_style_json(v_event.team_id, v_event.priority_display_preset, v_event.priority_display_style_id)->>'preset') <> 'standard' then jsonb_build_object('priorityDisplayStyle', private.event_priority_display_style_json(v_event.team_id, v_event.priority_display_preset, v_event.priority_display_style_id)) else '{}'::jsonb end,
    'tasks', v_tasks,
    'catalog', case when v_edit and coalesce((v_policy->>'allowAdd')::boolean, true) then
      private.customer_portal_catalog_mode(
        v_link.team_id, v_link.event_id, v_catalog_days,
        coalesce((v_policy->>'referenceUnitPriceMinor') is distinct from 'hidden', true), p_catalog_mode='sparse',
        v_allowed_days, v_allowed_halls
      ) end
  );
end;
$$;
revoke all on function public.customer_portal_snapshot(text,text) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_snapshot(text,text) to anon, authenticated;

create or replace function public.customer_portal_map_booth_dictionary(p_token text, p_map_ids uuid[])
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare l private.customer_portal_links := private.customer_portal_resolve(p_token,false);
  v_allowed_days date[]; v_allowed_halls uuid[];
begin
  -- Same catalog capability as the snapshot, including inherited policy and locks.
  if l.access_mode is distinct from 'editable' or private.customer_portal_link_write_lock_reason(l) is not null
    or not coalesce((private.customer_portal_effective_field_policy(l)->>'allowAdd')::boolean,true) then
    raise exception 'Catalog is unavailable.' using errcode='42501';
  end if;
  select allowed_event_days, allowed_hall_ids into v_allowed_days, v_allowed_halls
  from private.customer_portal_effective_scope(l);
  if p_map_ids is null or exists (
    select from unnest(p_map_ids) requested(id)
    where not exists (
      select from public.event_maps m
      join public.halls h on (h.team_id, h.id) = (m.team_id, m.hall_id) and h.archived_at is null
      join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id) and v.archived_at is null
      where (m.team_id, m.event_id, m.id) = (l.team_id, l.event_id, requested.id)
        and private.customer_portal_location_in_scope(v_allowed_days, v_allowed_halls, m.event_day, m.hall_id)
    )
  ) then
    raise exception 'Map is unavailable.' using errcode = '42501';
  end if;
  return private.map_booth_dictionary(l.team_id, l.event_id, p_map_ids, v_allowed_days is null, v_allowed_days);
end;
$$;
revoke all on function public.customer_portal_map_booth_dictionary(text,uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_map_booth_dictionary(text,uuid[]) to anon, authenticated;

-- Authorize the actual booth even for requests made without a catalog snapshot.
create or replace function private.customer_portal_check_upload_scope(
  p_link private.customer_portal_links, p_status text, p_mode text, p_task_id uuid, p_booth_id uuid,
  p_check_capacity boolean
)
returns void language plpgsql stable security invoker set search_path = '' as $$
declare v_day date; v_row record; v_write_lock text;
  v_allowed_days date[]; v_allowed_halls uuid[]; v_hall_id uuid;
begin
  v_write_lock:=private.customer_portal_link_write_lock_reason(p_link);
  if v_write_lock='cutoff_locked' then
    raise exception 'This share link is cutoff locked.' using errcode='23514';
  elsif v_write_lock='realtime_import_disabled' then
    raise exception 'Realtime import is disabled while the event is active.' using errcode='23514';
  end if;
  if p_mode='add' then
    if not coalesce((private.customer_portal_effective_field_policy(p_link)->>'allowAdd')::boolean,true) then
      raise exception 'Adding new demands is disabled for this share link.' using errcode='23514';
    end if;
    if p_task_id is not null then raise exception 'Task ID is not allowed when adding demands.' using errcode='22023'; end if;
    if p_status not in ('draft','prepared','active') then raise exception 'This activity no longer accepts requests.' using errcode='23514'; end if;
    select allowed_event_days, allowed_hall_ids into v_allowed_days, v_allowed_halls
    from private.customer_portal_effective_scope(p_link);
    if p_booth_id is not null then
      select m.event_day, m.hall_id into v_day, v_hall_id from public.event_booths b
        join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
        join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
        join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
        where (b.team_id,b.event_id,b.id)=(p_link.team_id,p_link.event_id,p_booth_id) and private.task_entry_current_booth(b,m);
      if not found then raise exception 'Choose a booth from the current activity map.' using errcode='PT409'; end if;
      if not private.customer_portal_location_in_scope(v_allowed_days, v_allowed_halls, v_day, v_hall_id) then
        raise exception 'This booth is outside the allowed scope of this share link.' using errcode = '23514';
      end if;
      if not private.task_entry_day_open(p_link.team_id,p_link.event_id,v_day) then
        raise exception 'This activity day no longer accepts requests.' using errcode='23514';
      end if;
    else
      if exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(p_link.team_id,p_link.event_id)) then
        if not exists(select 1 from public.event_days d
          where (d.team_id,d.event_id)=(p_link.team_id,p_link.event_id)
            and (v_allowed_days is null or d.day = any(v_allowed_days))
            and private.task_entry_day_open(p_link.team_id,p_link.event_id,d.day)) then
          raise exception 'This activity no longer accepts requests.' using errcode='23514';
        end if;
      elsif v_allowed_days is not null or not private.task_entry_day_open(p_link.team_id,p_link.event_id,null) then
        raise exception 'This activity no longer accepts requests.' using errcode='23514';
      end if;
    end if;
  elsif p_mode='catalog' then
    if p_task_id is not null then raise exception 'Task ID is not allowed when uploading catalog images.' using errcode='22023'; end if;
    perform private.customer_portal_check_catalog_upload_scope(p_link,p_status,p_booth_id,null,p_check_capacity);
  elsif p_mode='edit' then
    if p_task_id is null or p_booth_id is not null then raise exception 'Provide a task ID when editing demand images.' using errcode='22023'; end if;
    select t as task,r as request,l.event_day into v_row from public.booth_tasks t
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
      join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (t.team_id,t.event_id,q.customer_id,t.id)=(p_link.team_id,p_link.event_id,p_link.customer_id,p_task_id)
        and t.archived_at is null;
    if not found then raise exception 'This task is unavailable.' using errcode='42501'; end if;
    if private.customer_portal_task_lock_reason(p_link, v_row.task, v_row.event_day) is not null then
      raise exception 'This task is locked.' using errcode='23514';
    end if;
    if p_check_capacity and (select count(*) from jsonb_array_elements(private.task_product_images(v_row.task,v_row.request)) i
      where not ((select private.customer_portal_task_demand_images(v_row.task,p_link)) ? coalesce(i->>'path',i->>'url')))>=10 then
      raise exception 'This task already has the maximum number of product images.' using errcode='23514';
    end if;
  else
    raise exception 'Invalid upload scope.' using errcode='22023';
  end if;
end;
$$;
revoke all on function private.customer_portal_check_upload_scope(private.customer_portal_links,text,text,uuid,uuid,boolean) from public, anon, authenticated, service_role;

create or replace function private.customer_portal_metadata_target(
  p_link private.customer_portal_links, p_booth_id uuid, p_other uuid
)
returns public.event_booths language plpgsql stable security invoker set search_path = '' as $$
declare v_a public.event_booths; v_b public.event_booths; v_map public.event_maps; v_ua jsonb; v_ub jsonb;
  v_allowed_days date[]; v_allowed_halls uuid[];
begin
  if p_booth_id is null then raise exception 'Provide a booth ID.' using errcode='22023'; end if;
  select b.* into v_a from public.event_booths b join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
    where (b.team_id,b.event_id,b.id)=(p_link.team_id,p_link.event_id,p_booth_id) and private.task_entry_current_booth(b,m);
  if not found then raise exception 'Choose a booth from the current activity map.' using errcode='PT409'; end if;
  select * into strict v_map from public.event_maps where id=v_a.event_map_id;
  select allowed_event_days, allowed_hall_ids into v_allowed_days, v_allowed_halls
  from private.customer_portal_effective_scope(p_link);
  if not private.customer_portal_location_in_scope(v_allowed_days, v_allowed_halls, v_map.event_day, v_map.hall_id) then
    raise exception 'This booth is outside the allowed scope of this share link.' using errcode = '23514';
  end if;
  if not private.task_entry_day_open(p_link.team_id,p_link.event_id,v_map.event_day) then
    raise exception 'This activity day no longer accepts requests.' using errcode='23514';
  end if;
  if p_other is null then return v_a; end if;
  select b.* into v_b from public.event_booths b
    where (b.team_id,b.event_id,b.event_map_id,b.id)=(p_link.team_id,p_link.event_id,v_map.id,p_other)
      and private.task_entry_current_booth(b,v_map);
  if not found then raise exception 'Choose a booth from the current activity map.' using errcode='PT409'; end if;
  if v_a.id=v_b.id or v_a.cell_key is distinct from v_b.cell_key then
    raise exception 'Select the two halves of the same booth.' using errcode='22023';
  end if;
  select u into strict v_ua from jsonb_array_elements(v_map.template_snapshot->'units') u
    where (u->>'cellId',u->>'suffix',u->>'code')=(v_a.cell_key,v_a.unit_suffix,v_a.normalized_booth_code);
  select u into strict v_ub from jsonb_array_elements(v_map.template_snapshot->'units') u
    where (u->>'cellId',u->>'suffix',u->>'code')=(v_b.cell_key,v_b.unit_suffix,v_b.normalized_booth_code);
  if (v_a.unit_suffix='a' and v_b.unit_suffix='b' and left(v_a.normalized_booth_code,-1)=left(v_b.normalized_booth_code,-1)
    or v_a.unit_suffix='' and v_b.unit_suffix='' and v_ua->>'prefix'=v_ub->>'prefix'
      and (v_ua->>'number')::bigint+1=(v_ub->>'number')::bigint) is not true then
    raise exception 'Select the two halves of the same booth.' using errcode='22023';
  end if;
  return v_a;
end;
$$;
revoke all on function private.customer_portal_metadata_target(private.customer_portal_links,uuid,uuid) from public, anon, authenticated, service_role;

create or replace function public.customer_portal_add_demand(p_token text, p_operation_id uuid, p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,true);
  v_hash text:=private.customer_portal_payload_hash(p_command);
  v_result jsonb:=private.customer_portal_replay('portal:'||v_link.id,p_operation_id,'customer_portal_add',v_hash);
  v_event_op_id uuid:=gen_random_uuid();
  v_booth public.event_booths; v_day date; v_booth_id uuid; v_other uuid; v_joined uuid;
  v_item jsonb; v_name text; v_note text; v_priority text; v_allowed jsonb; v_policy jsonb; v_field text; v_write_lock text;
  v_metadata jsonb;
  v_request uuid; v_task_id uuid; v_ids uuid[]:='{}'; v_changes jsonb:='[]';
  v_allowed_days date[]; v_allowed_halls uuid[]; v_hall_id uuid;
begin
  if v_result is not null then return v_result; end if;
  v_write_lock:=private.customer_portal_link_write_lock_reason(v_link);
  if v_write_lock='cutoff_locked' then
    raise exception 'This share link is cutoff locked.' using errcode='23514';
  elsif v_write_lock='realtime_import_disabled' then
    raise exception 'Realtime import is disabled while the event is active.' using errcode='23514';
  end if;
  v_policy:=private.customer_portal_effective_field_policy(v_link);
  if not coalesce((v_policy->>'allowAdd')::boolean,true) then
    raise exception 'Adding new demands is disabled for this share link.' using errcode='23514';
  end if;
  if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072 or
    p_command-array['boothId','joinedBoothId','priority','note','items','boothName','boothInfoUrl','catalogImages']<>'{}'::jsonb or
    jsonb_typeof(p_command->'items') is distinct from 'array' then
    raise exception 'Provide a booth and products.' using errcode='22023';
  end if;
  if jsonb_array_length(p_command->'items') not between 1 and 50 then raise exception 'Enter 1 to 50 products.' using errcode='22023'; end if;
  select private.customer_portal_effective_allowed_priorities(e.priority_mode,v_policy) into strict v_allowed
    from public.events e where (e.team_id,e.id)=(v_link.team_id,v_link.event_id);
  if v_allowed='[]'::jsonb then
    if p_command ? 'priority' then raise exception 'Field "priority" is disabled for this share link.' using errcode='23514'; end if;
    v_priority:='normal';
  elsif v_policy->>'priority'='required' and p_command->>'priority' is null then
    raise exception 'Field "priority" is required for this share link.' using errcode='22023';
  elsif p_command->>'priority' is not null then
    v_priority:=p_command->>'priority';
    if not (v_allowed ? v_priority) then
      raise exception 'Selected priority tier is disabled for this share link.' using errcode='22023';
    end if;
  else
    v_priority:=case when v_allowed ? 'normal' then 'normal' else v_allowed ->> (jsonb_array_length(v_allowed) / 2) end;
  end if;
  if v_policy->>'note'='hidden' and p_command ? 'note' then
    raise exception 'Field "note" is disabled for this share link.' using errcode='23514';
  end if;
  for v_item in select value from jsonb_array_elements(p_command->'items') loop
    if jsonb_typeof(v_item) is distinct from 'object' or
      v_item-array['taskId','name','quantity','referenceUnitPriceMinor','maxUnitPriceMinor','images']<>'{}'::jsonb then
      raise exception 'Provide only product fields and prices.' using errcode='22023';
    end if;
    if v_item ? 'images' then perform private.customer_portal_validate_demand_images(v_item->'images',v_link); end if;
    foreach v_field in array array['referenceUnitPriceMinor','maxUnitPriceMinor'] loop
      if v_policy->>v_field='hidden' and v_item ? v_field then
        raise exception 'Field "%" is disabled for this share link.',v_field using errcode='23514';
      elsif v_policy->>v_field='required' and v_item->>v_field is null then
        raise exception 'Field "%" is required for this share link.',v_field using errcode='22023';
      elsif v_item->>v_field is not null then
        perform private.field_integer(v_item->v_field,0,9007199254740991);
      end if;
    end loop;
    v_task_id:=private.customer_portal_uuid(v_item->'taskId');
    if v_task_id=any(v_ids) then raise exception 'Each item needs its own task ID.' using errcode='22023'; end if;
    v_ids:=array_append(v_ids,v_task_id);
  end loop;
  if p_command ? 'note' and p_command->'note'<>'null'::jsonb then
    v_note:=private.demand_text(p_command->'note',0,2000,'note');
    if private.task_entry_customer_name(v_note)='' then v_note:=null; end if;
  end if;
  if v_policy->>'note'='required' and v_note is null then
    raise exception 'Field "note" is required for this share link.' using errcode='22023';
  end if;
  v_booth_id:=private.customer_portal_uuid(p_command->'boothId');
  select b.* into v_booth from public.event_booths b
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
    where (b.team_id,b.event_id,b.id)=(v_link.team_id,v_link.event_id,v_booth_id) and private.task_entry_current_booth(b,m);
  if not found then raise exception 'Choose a booth from the current activity map.' using errcode='PT409'; end if;
  select event_day, hall_id into strict v_day, v_hall_id from public.event_maps where id = v_booth.event_map_id;
  select allowed_event_days, allowed_hall_ids into v_allowed_days, v_allowed_halls
  from private.customer_portal_effective_scope(v_link);
  if not private.customer_portal_location_in_scope(v_allowed_days, v_allowed_halls, v_day, v_hall_id) then
    raise exception 'This booth is outside the allowed scope of this share link.' using errcode = '23514';
  end if;
  if not private.task_entry_day_open(v_link.team_id,v_link.event_id,v_day) then
    raise exception 'This activity day no longer accepts requests.' using errcode='23514';
  end if;
  if p_command ? 'joinedBoothId' and p_command->'joinedBoothId'<>'null'::jsonb then
    v_other:=private.customer_portal_uuid(p_command->'joinedBoothId');
    if not exists(select from public.event_booths b join public.event_maps m on m.id=b.event_map_id
      where (b.team_id,b.event_id,b.event_map_id,b.id)=(v_link.team_id,v_link.event_id,v_booth.event_map_id,v_other)
        and private.task_entry_current_booth(b,m)) then
      raise exception 'Choose a booth from the current activity map.' using errcode='PT409';
    end if;
    v_joined:=private.ensure_task_joined_booth(v_booth,v_other);
  end if;
  perform private.check_task_booth_overlap(v_link.team_id,v_link.event_id,v_booth.id,v_joined,null);
  insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
    values(v_link.team_id,v_link.event_id,v_event_op_id,v_booth.id,v_link.customer_id,v_priority);
  for v_item in select value from jsonb_array_elements(p_command->'items') loop
    v_task_id:=(v_item->>'taskId')::uuid;
    v_name:=private.task_entry_customer_name(private.demand_text(v_item->'name',1,300,'item name'));
    if v_name='' then raise exception 'Enter the product name.' using errcode='22023'; end if;
    insert into public.source_requests(team_id,event_id,source_system,source_type,external_request_id,raw_payload,payload_hash,requested_booth_code,
      item_name,quantity_requested,reference_unit_price_minor,max_unit_price_minor,priority,note,event_booth_id,resolved_at,
      customer_id,customer_demand_id,unit_label,joined_booth_id)
      values(v_link.team_id,v_link.event_id,'stallrun.customer-portal','portal',v_task_id::text,v_item,private.customer_portal_payload_hash(v_item),
        v_booth.normalized_booth_code,v_name,private.field_integer(v_item->'quantity',1,1000000),
        case when v_item ? 'referenceUnitPriceMinor' and v_item->'referenceUnitPriceMinor'<>'null'::jsonb then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end,
        case when v_item ? 'maxUnitPriceMinor' and v_item->'maxUnitPriceMinor'<>'null'::jsonb then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end,
        v_priority,v_note,v_booth.id,clock_timestamp(),v_link.customer_id,v_event_op_id,null,v_joined) returning id into v_request;
    insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,field_product_images)
      values(v_task_id,v_link.team_id,v_link.event_id,v_request,v_booth.id,nullif(v_item->'images','[]'::jsonb));
    v_changes:=v_changes||jsonb_build_array(jsonb_build_object('entity','source_request','entityId',v_request,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert','taskLabel',v_name,'eventDay',v_day,'taskVersion','1'));
  end loop;
  v_result:=jsonb_build_object('taskIds',v_ids);
  if p_command ?| array['boothName','boothInfoUrl','catalogImages'] then
    v_metadata:=private.customer_portal_apply_booth_metadata_fill(v_link,v_booth,v_other,v_joined,v_policy,p_command);
    v_changes:=v_changes||private.customer_portal_metadata_changes(v_metadata,v_day);
    v_result:=v_result||jsonb_build_object('boothMetadata',v_metadata);
  end if;
  return private.customer_portal_finish(v_link,p_operation_id,v_event_op_id,'customer_portal_add','demand_added',v_hash,v_changes,v_result);
end;
$$;
revoke all on function public.customer_portal_add_demand(text,uuid,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.customer_portal_add_demand(text,uuid,jsonb) to anon, authenticated;

-- Seek once per distinct prefix using event_booths_current_catalog_idx.
-- Only older maps without any current units need to read the cells fallback.
create or replace function public.tweet_ai_resolve_context(
  p_actor_kind text, p_actor_user_id uuid default null, p_team_id uuid default null,
  p_event_id uuid default null, p_portal_token text default null
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  ctx jsonb:=private.tweet_ai_access(p_actor_kind,p_actor_user_id,p_team_id,p_event_id,p_portal_token,false);
  t uuid:=(ctx->>'teamId')::uuid; e uuid:=(ctx->>'eventId')::uuid;
  days jsonb; halls jsonb; v_context_hash text; q private.team_ai_quotas; stamp timestamptz:=clock_timestamp();
  v_link private.customer_portal_links;
  v_allowed_days date[]; v_allowed_halls uuid[];
  v_member_full boolean := false; v_member_days date[];
  v_hash_input jsonb;
begin
  if p_actor_kind = 'customer_portal' then
    select * into strict v_link from private.customer_portal_links
    where (team_id, event_id, id) = (t, e, (ctx->>'portalLinkId')::uuid);
    select allowed_event_days, allowed_hall_ids into v_allowed_days, v_allowed_halls
    from private.customer_portal_effective_scope(v_link);
  else
    select sc.has_full, sc.allowed_days into v_member_full, v_member_days
    from private.event_user_day_scope(t, e, p_actor_user_id) sc;
  end if;
  select coalesce(jsonb_agg(d.day order by d.day),'[]') into days from public.event_days d
    where (d.team_id,d.event_id)=(t,e)
      and case when p_actor_kind = 'customer_portal' then (v_allowed_days is null or d.day = any(v_allowed_days))
        else (v_member_full or d.day = any(v_member_days)) end;
  select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'venueName',v.name,'day',m.event_day,
    'numbering', jsonb_strip_nulls(jsonb_build_object(
      'format', rules->'format', 'numberWidth', rules->'numberWidth', 'splitNumbering', rules->'splitNumbering')),
    'prefixes', coalesce(nullif(array(
      with recursive prefix_scan as (
        (
          select b.unit_prefix from public.event_booths b
          where b.team_id = m.team_id and b.event_id = m.event_id and b.event_map_id = m.id
            and b.is_current_unit and b.unit_prefix is not null
          order by b.unit_prefix asc limit 1
        )
        union all
        select next_row.unit_prefix from prefix_scan ps
        cross join lateral (
          select b.unit_prefix from public.event_booths b
          where b.team_id = m.team_id and b.event_id = m.event_id and b.event_map_id = m.id
            and b.is_current_unit and b.unit_prefix is not null and b.unit_prefix > ps.unit_prefix
          order by b.unit_prefix asc limit 1
        ) next_row
      )
      select unit_prefix from prefix_scan where nullif(btrim(unit_prefix), '') is not null order by unit_prefix
    ), '{}'::text[]), case when not exists (
      -- Keep the ordered first-row probe inside EXISTS; only reached when prefix_scan returned empty.
      select 1 from public.event_booths b
      where b.team_id = m.team_id and b.event_id = m.event_id and b.event_map_id = m.id and b.is_current_unit
      order by b.unit_prefix asc limit 1 offset 0
    ) then array(
      select distinct cell->>'prefix'
      from jsonb_array_elements(coalesce(m.template_snapshot->'cells', '[]'::jsonb)) cell
      where nullif(btrim(cell->>'prefix'), '') is not null order by 1
    ) else '{}'::text[] end)) order by m.event_day,v.name,h.name,h.id),'[]') into halls
    from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
    cross join lateral (select coalesce(m.numbering_rules, m.template_snapshot->'rules') as rules) numbering
    where (m.team_id,m.event_id)=(t,e)
      and case when p_actor_kind = 'customer_portal'
        then private.customer_portal_location_in_scope(v_allowed_days, v_allowed_halls, m.event_day, m.hall_id)
        else (v_member_full or m.event_day = any(v_member_days)) end;
  v_hash_input := jsonb_build_object('days', days, 'halls', halls);
  if v_allowed_days is not null or v_allowed_halls is not null then
    v_hash_input := v_hash_input || jsonb_build_object(
      'allowedEventDays', v_allowed_days, 'allowedHallIds', v_allowed_halls);
  end if;
  v_context_hash := encode(sha256(convert_to(v_hash_input::text, 'UTF8')), 'hex');
  if exists(select from private.tweet_ai_usage_events where team_id=t and status='reserved'
    and created_at<=stamp-interval '3 minutes') then
    perform 1 from private.team_ai_quotas where team_id=t for update;
    perform private.tweet_ai_reclaim_stale_reservations(t);
  end if;
  select * into q from private.team_ai_quotas where team_id=t;
  return ctx||jsonb_build_object('days',days,'halls',halls,'contextHash',v_context_hash,'quota',private.tweet_ai_month_usage(q,stamp)
    ||private.tweet_ai_rate_usage(p_actor_user_id,(ctx->>'portalLinkId')::uuid,stamp));
end;
$$;
revoke all on function public.tweet_ai_resolve_context(text,uuid,uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.tweet_ai_resolve_context(text,uuid,uuid,uuid,text) to service_role;

drop function if exists private.resolve_booth_lookup(uuid,uuid,uuid,text,date,text,text,text,uuid);
create or replace function private.resolve_booth_lookup(
  p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_hall_name text, p_event_day date, p_booth_code text,
  p_circle_name text, p_actor_kind text, p_actor_user_id uuid, p_allowed_days date[] default null,
  p_allowed_halls uuid[] default null
)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  miss constant jsonb := jsonb_build_object('matched',false,'boothId',null,'joinedBoothId',null,
    'hallId',null,'hallName',null,'eventDay',null,'boothCode',null,'existingBoothName',null,
    'existingBoothInfoUrl',null,'hasCatalogImages',false,'candidates','[]'::jsonb);
  raw_code text := nullif(btrim(p_booth_code),'');
  circle text := lower(nullif(btrim(p_circle_name),''));
  lookup jsonb := private.clean_booth_lookup_input(raw_code);
  stripped text := lookup->>'strippedCode';
  v_day_ordinal integer := (lookup->>'dayOrdinal')::integer;
  v_target_day date := p_event_day;
  hint text := nullif(regexp_replace(replace(lower(normalize(coalesce(nullif(btrim(p_hall_name),''),
    lookup->>'hallHint'),NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),'');
  map_ids uuid[];
  preferred_ids uuid[];
  codes text[];
  hits jsonb := '[]';
  hit jsonb;
  result jsonb;
  parts text[];
  v_prefix text;
  v_number bigint;
  v_suffix text;
  pair boolean := false;
  alternatives text[];
begin
  if raw_code is null and circle is null then return miss; end if;

  if v_target_day is null and v_day_ordinal is not null then
    select d.day into v_target_day from public.event_days d
      where (d.team_id,d.event_id)=(p_team_id,p_event_id)
      order by d.day asc offset v_day_ordinal - 1 limit 1;
    if not found then return miss; end if;
  end if;

  select array_agg(m.id), coalesce(array_agg(m.id) filter (where
    hint is not null and (
      strpos(regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),hint)>0
      or (hint ~ '^[東西南][1-8]$'
        and strpos(regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),left(hint,1))>0
        and strpos(regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),right(hint,1))>0)
    )
  ),'{}'::uuid[])
  into map_ids,preferred_ids
  from public.event_maps m
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
  where (m.team_id,m.event_id)=(p_team_id,p_event_id) and (p_hall_id is null or m.hall_id=p_hall_id)
    and (v_target_day is null or m.event_day=v_target_day)
    and private.customer_portal_location_in_scope(p_allowed_days, p_allowed_halls, m.event_day, m.hall_id)
    and (p_actor_kind is distinct from 'member' or private.can_operate_event_day(p_team_id,p_event_id,p_actor_user_id,m.event_day));
  if map_ids is null then return miss; end if;

  -- Never discard a literal prefix to disambiguate existing matches. Each map needs
  -- only its own compact/hyphenated spelling, computed before the catalog seek.
  for tier in 1..2 loop
    exit when raw_code is null or (tier=2 and stripped is null);
    codes := case when tier=1 then array[translate(private.event_map_prefix(raw_code),'‐‑‒–—―−﹣－','---------'),
      lookup->>'cleanedCode'] else array[stripped] end;
    with inputs as materialized (
      select distinct m.id, m.numbering_rules rules,
        regexp_replace(c.code collate "C",'^('||private.map_prefix_pattern()||')-?([0-9])',
          case when m.numbering_rules->>'format'='hyphenated' then '\1-\2' else '\1\2' end) code
      from public.event_maps m cross join unnest(codes) c(code)
      where (m.team_id,m.event_id)=(p_team_id,p_event_id)
        and m.id=any(case when tier=2 and cardinality(preferred_ids)>0 then preferred_ids else map_ids end)
        and c.code<>''
    ), singles as materialized (
      select i.id, coalesce(private.demand_booth_code(i.code,i.rules),
        private.match_map_single_code(p_team_id,p_event_id,i.id,i.rules,i.code)) code from inputs i
    ), physical as (
      select s.id map_id,b.id first_id,null::uuid second_id,b.normalized_booth_code code
      from singles s join public.event_booths b
        on (b.team_id,b.event_id,b.event_map_id,b.normalized_booth_code)=(p_team_id,p_event_id,s.id,s.code)
        and b.is_current_unit
      union
      select i.id,j.booth_a_id,j.booth_b_id,j.joined_code
      from inputs i cross join lateral private.match_map_joined_booth(p_team_id,p_event_id,i.id,i.rules,i.code) j
    ), ranked as (
      select p.*, p.map_id=any(preferred_ids) preferred,
        case when tier=2 then 'hall_stripped' when p.code=raw_code then 'exact' else 'tolerant' end reason
      from physical p order by preferred desc,p.map_id,p.first_id,p.second_id limit 3
    )
    select coalesce(jsonb_agg(r order by preferred desc,map_id,first_id,second_id),'[]') into hits from ranked r;
    exit when jsonb_array_length(hits)>0;
  end loop;

  if (jsonb_array_length(hits)=1 and (hint is null or (hits->0->>'preferred')::boolean))
    or ((hits->0->>'preferred')::boolean and not (hits->1->>'preferred')::boolean) then
    hit := hits->0;
    select jsonb_build_object('matched',true,'boothId',b.id,'joinedBoothId',hit->'second_id','boothCode',hit->>'code',
      'hallId',h.id,'hallName',h.name,'eventDay',m.event_day,'existingBoothName',c.booth_name,'candidates','[]'::jsonb,
      'existingBoothInfoUrl',case when hit->>'second_id' is null or j.id is not null
        then private.booth_group_info_url(p_team_id,p_event_id,coalesce(j.id,b.id)) end,
      'hasCatalogImages',case when hit->>'second_id' is null then jsonb_array_length(private.activity_booth_catalog_images(
        p_team_id,p_event_id,b.id,null,n.image_paths))>0 when j.id is not null then jsonb_array_length(
        private.activity_booth_catalog_images(p_team_id,p_event_id,b.id,j.id,j.image_paths))>0 else false end)
    into strict result from public.event_booths b
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)
      =(p_team_id,p_event_id,b.id,(hit->>'second_id')::uuid)
    left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,b.id)
      and ((hit->>'second_id' is null and c.joined_booth_id is null) or c.joined_booth_id=j.id)
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,b.id)
    where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(hit->>'first_id')::uuid) and b.is_current_unit;
    return result;
  end if;

  -- Rescue paths never authorize a match, even with a single result.
  parts := regexp_match(coalesce(stripped,lookup->>'cleanedCode') collate "C",
    '^('||private.map_prefix_pattern()||'|[ΛΔ〇01825⊂×])-?([0-9]+)([A-Za-z]?)$');
  if parts is null then
    parts := coalesce(private.explicit_joined_parts(coalesce(stripped,lookup->>'cleanedCode')),
      regexp_match(coalesce(stripped,lookup->>'cleanedCode') collate "C",
        '^([ΛΔ〇01825⊂×])-?([0-9]+)[aA](?:[+.·・/,、&-](?:(?:\1-?)?\2)?)?[bB]$'));
    pair := coalesce(cardinality(parts)=2,false);
    if pair then v_suffix := 'a'; end if;
  else
    v_suffix := nullif(lower(parts[3]),'');
  end if;
  if parts is not null and length(parts[2])<=16 then
    v_prefix := parts[1];
    v_number := parts[2]::bigint;
    alternatives := private.booth_homoglyph_prefixes(v_prefix);
  end if;

  with maps as materialized (
    select m.id,m.event_day,h.id hall_id,h.name hall_name,m.id=any(preferred_ids) preferred
    from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    where (m.team_id,m.event_id)=(p_team_id,p_event_id) and m.id=any(map_ids)
  ), visual as (
    select m.id map_id,b.id first_id,d.id second_id,
      case when pair then private.joined_booth_code(b.normalized_booth_code,b.unit_suffix,d.normalized_booth_code,d.unit_suffix)
        else b.normalized_booth_code end code, 'homoglyph' reason, 1 priority, 0::bigint distance
    from maps m
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,m.id)
      and b.is_current_unit and b.unit_prefix=any(alternatives) and b.unit_number=v_number
      and (v_suffix is null or b.unit_suffix=v_suffix)
    left join public.event_booths d on pair and d.is_current_unit
      and (d.team_id,d.event_id,d.event_map_id,d.unit_prefix,d.unit_number,d.cell_key,d.unit_suffix)
        =(p_team_id,p_event_id,m.id,b.unit_prefix,v_number,b.cell_key,'b')
    where jsonb_array_length(hits)=0 and cardinality(alternatives)>0 and (not pair or d.id is not null)
    order by m.preferred desc,m.event_day,m.id,b.unit_prefix,b.unit_suffix,b.id limit 3
  ), circles as (
    select m.id map_id,b.id first_id,d.id second_id,
      case when d.id is null then b.normalized_booth_code else
        private.joined_booth_code(b.normalized_booth_code,b.unit_suffix,d.normalized_booth_code,d.unit_suffix) end code,
      'circle_lookup' reason, 2 priority, case when lower(c.booth_name)=circle then 0 else 1 end distance
    from private.activity_booth_circles c
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(c.team_id,c.event_id,c.event_booth_id) and b.is_current_unit
    join maps m on m.id=b.event_map_id
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id,j.id,j.booth_a_id)
      =(p_team_id,p_event_id,m.id,c.joined_booth_id,b.id)
    left join public.event_booths d on (d.team_id,d.event_id,d.event_map_id,d.id)
      =(p_team_id,p_event_id,m.id,j.booth_b_id) and d.is_current_unit
    where jsonb_array_length(hits)<3 and circle is not null and (c.team_id,c.event_id)=(p_team_id,p_event_id)
      and (c.joined_booth_id is null or d.id is not null)
      and (lower(c.booth_name)=circle or (length(circle)>=2 and length(c.booth_name)>=2
        and (strpos(lower(c.booth_name),circle)>0 or strpos(circle,lower(c.booth_name))>0)))
    order by m.preferred desc,distance,m.event_day,m.id,b.id,d.id limit 3
  ), primary_choices as materialized (
    select x.map_id,x.first_id,x.second_id,x.code,x.reason,0 priority,0::bigint distance
    from jsonb_to_recordset(hits) x(map_id uuid,first_id uuid,second_id uuid,code text,reason text)
    union all select * from visual
    union all select * from circles
  ), nearby as (
    select m.id map_id,b.id first_id,null::uuid second_id,b.normalized_booth_code code,
      'nearby' reason, 3 priority,abs(b.unit_number-v_number) distance
    from maps m cross join lateral (
      select u.id,u.normalized_booth_code,u.unit_number,u.unit_suffix from public.event_booths u
      where (u.team_id,u.event_id,u.event_map_id)=(p_team_id,p_event_id,m.id)
        and u.is_current_unit and u.unit_prefix=v_prefix
        and u.unit_number between greatest(0,v_number-1) and v_number+1
      order by abs(u.unit_number-v_number),u.unit_number,u.unit_suffix,u.id limit 3
    ) b
    where jsonb_array_length(hits)=0 and v_number is not null and (select count(distinct (first_id,second_id)) from primary_choices)<3
    order by m.preferred desc,distance,m.event_day,m.id,b.unit_number,b.unit_suffix,b.id limit 3
  ), choices as (
    select * from primary_choices
    union all select * from nearby
  ), unique_choices as (
    select distinct on (first_id,second_id) * from choices
    order by first_id,second_id,priority
  ), top_three as (
    select u.*,m.hall_id,m.hall_name,m.event_day,m.preferred
    from unique_choices u join maps m on m.id=u.map_id
    order by priority,preferred desc,distance,event_day,hall_name,code,first_id,second_id limit 3
  )
  select coalesce(jsonb_agg(jsonb_build_object('boothId',t.first_id,'joinedBoothId',t.second_id,
    'hallId',t.hall_id,'hallName',t.hall_name,'eventDay',t.event_day,'boothCode',t.code,
    'existingBoothName',c.booth_name,'reason',t.reason)
    order by t.priority,t.preferred desc,t.distance,t.event_day,t.hall_name,t.code,t.first_id,t.second_id),'[]')
  into result from top_three t
  left join private.task_joined_booths j on (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)
    =(p_team_id,p_event_id,t.first_id,t.second_id)
  left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)
    =(p_team_id,p_event_id,t.first_id) and ((t.second_id is null and c.joined_booth_id is null) or c.joined_booth_id=j.id);
  return miss || jsonb_build_object('candidates',result);
end;
$$;
revoke all on function private.resolve_booth_lookup(uuid,uuid,uuid,text,date,text,text,text,uuid,date[],uuid[]) from public, anon, authenticated, service_role;

drop function if exists public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text);
create or replace function public.tweet_ai_match_booth(
  p_team_id uuid, p_event_id uuid, p_hall_id uuid default null, p_event_day date default null,
  p_booth_code text default null, p_actor_kind text default null, p_actor_user_id uuid default null,
  p_circle_name text default null, p_portal_link_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links;
  v_allowed_days date[]; v_allowed_halls uuid[];
  miss constant jsonb := jsonb_build_object('matched',false,'boothId',null,'joinedBoothId',null,
    'hallId',null,'hallName',null,'eventDay',null,'boothCode',null,'existingBoothName',null,
    'existingBoothInfoUrl',null,'hasCatalogImages',false,'candidates','[]'::jsonb);
begin
  if p_team_id is null or p_event_id is null then raise exception 'Missing team or activity.' using errcode='22023'; end if;
  if p_actor_kind not in ('member','customer_portal') then
    raise exception 'Invalid AI actor kind.' using errcode='22023';
  end if;
  if p_actor_kind='member' then
    if p_actor_user_id is null then raise exception 'Provide the member.' using errcode='22023'; end if;
    if not exists(select from public.events where (team_id,id)=(p_team_id,p_event_id))
      or not exists(select from public.team_members where (team_id,user_id)=(p_team_id,p_actor_user_id) and status='active')
      or not (private.has_full_event_access(p_team_id,p_event_id,p_actor_user_id)
        or private.has_day_event_access(p_team_id,p_event_id,p_actor_user_id)) then
      raise exception 'This activity is unavailable.' using errcode='42501';
    end if;
  elsif p_actor_kind = 'customer_portal' and p_portal_link_id is not null then
    select * into v_link from private.customer_portal_links
    where (team_id, event_id, id) = (p_team_id, p_event_id, p_portal_link_id)
      and revoked_at is null and (expires_at is null or expires_at > clock_timestamp());
    if not found then return miss; end if;
    select allowed_event_days, allowed_hall_ids into v_allowed_days, v_allowed_halls
    from private.customer_portal_effective_scope(v_link);
  end if;
  return private.resolve_booth_lookup(p_team_id,p_event_id,p_hall_id,null,p_event_day,
    p_booth_code,p_circle_name,p_actor_kind,p_actor_user_id,v_allowed_days,v_allowed_halls);
end;
$$;
revoke all on function public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text,uuid) to service_role;

notify pgrst, 'reload schema';
commit;
