-- Per-feature AI model & channel overrides in platform_ai_settings
-- Supports independent routing/model selection for:
--   - copilot (sokubuy-copilot): any of agnes / gemini / openai / kimi
--   - catalog_finder_vision (booth-catalog-finder Vision judge): any of agnes / gemini / openai / kimi
--   - catalog_finder_grounding (booth-catalog-finder Google Search grounding): gemini direct only
--   - map_ai_draft (map-ai-draft Vision): gemini direct / tokenrouter
begin;

-- ============================================================================
-- 1. Pure Validator for feature_overrides JSONB
-- ============================================================================

create function private.tweet_ai_valid_feature_overrides(p_map jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select p_map is not null
    and jsonb_typeof(p_map) = 'object'
    and not exists (
      select 1
      from jsonb_each(p_map) as entry(k, v)
      where k not in ('copilot', 'catalog_finder_vision', 'catalog_finder_grounding', 'map_ai_draft')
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
              and not exists (
                select 1
                from jsonb_array_elements_text(v->'channelOrder') as ch
                where ch = 'direct'
              )
            )
            or (v ? 'tokenRouterModel')
          )
        )
    );
$$;

-- ============================================================================
-- 2. Extend private.platform_ai_settings, Serializer, and Audit Trigger
-- ============================================================================

alter table private.platform_ai_settings
  add column feature_overrides jsonb not null default '{}'::jsonb
    check (private.tweet_ai_valid_feature_overrides(feature_overrides));

create or replace function private.platform_ai_settings_json(p_row private.platform_ai_settings) returns jsonb
language sql immutable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'modelOrder', to_jsonb(coalesce(p_row.model_order, array['agnes', 'gemini', 'openai', 'kimi'])),
    'enabledModels', to_jsonb(coalesce(p_row.enabled_models, array['agnes', 'gemini', 'openai', 'kimi'])),
    'defaultChannelOrder', to_jsonb(coalesce(p_row.default_channel_order, array['direct', 'tokenrouter'])),
    'inheritsEnvironmentChannelOrder', p_row.version = 1,
    'channelOrderByModel', coalesce(p_row.channel_order_by_model, '{}'::jsonb),
    'modelOverrides', coalesce(p_row.model_overrides, '{}'::jsonb),
    'featureOverrides', coalesce(p_row.feature_overrides, '{}'::jsonb),
    'version', coalesce(p_row.version, 1),
    'updatedAt', p_row.updated_at,
    'updatedBy', p_row.updated_by
  );
$$;

create or replace function private.record_platform_ai_config_revision() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_table_name = 'platform_ai_settings' then
    insert into private.platform_ai_governance_audit(actor_id, version, settings)
    values (new.updated_by, new.version, jsonb_build_object(
      'model_order', new.model_order,
      'enabled_models', new.enabled_models,
      'default_channel_order', new.default_channel_order,
      'channel_order_by_model', new.channel_order_by_model,
      'model_overrides', new.model_overrides,
      'feature_overrides', new.feature_overrides
    ));
  else
    insert into private.platform_ai_governance_audit(actor_id, team_id, version, settings)
    values (auth.uid(), new.team_id, new.version, jsonb_build_object(
      'ai_enabled', new.ai_enabled,
      'allowed_models', new.allowed_models,
      'allow_vision', new.allow_vision,
      'monthly_call_limit', new.monthly_call_limit
    ));
  end if;
  return null;
end $$;

-- ============================================================================
-- 3. Replace public.platform_admin_update_ai_settings with Optional 7th Arg
--    (Passing NULL / omitting p_feature_overrides preserves existing overrides)
-- ============================================================================

drop function public.platform_admin_update_ai_settings(integer, text[], text[], text[], jsonb, jsonb);

create function public.platform_admin_update_ai_settings(
  p_expected_version integer,
  p_model_order text[],
  p_enabled_models text[],
  p_default_channel_order text[],
  p_channel_order_by_model jsonb default '{}'::jsonb,
  p_model_overrides jsonb default '{}'::jsonb,
  p_feature_overrides jsonb default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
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
      if v_key not in ('copilot', 'catalog_finder_vision', 'catalog_finder_grounding', 'map_ai_draft') then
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
          and not exists (
            select 1
            from jsonb_array_elements_text(v_slot_obj->'channelOrder') as ch
            where ch = 'direct'
          )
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
end $$;

-- ============================================================================
-- 4. Least-Privilege Function Grants
-- ============================================================================

revoke all on function
  private.tweet_ai_valid_feature_overrides(jsonb),
  private.platform_ai_settings_json(private.platform_ai_settings),
  private.record_platform_ai_config_revision()
  from public, anon, authenticated, service_role;

revoke all on function
  public.platform_admin_update_ai_settings(integer, text[], text[], text[], jsonb, jsonb, jsonb)
  from public, anon, authenticated, service_role;

grant execute on function
  public.platform_admin_update_ai_settings(integer, text[], text[], text[], jsonb, jsonb, jsonb)
  to authenticated;

notify pgrst, 'reload schema';
commit;
