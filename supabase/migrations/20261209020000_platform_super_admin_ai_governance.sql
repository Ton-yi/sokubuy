-- Item 12: Platform Super Admin Panel & AI Governance.
-- Introduces backend-granted platform super admins, singleton global AI routing/model settings,
-- optimistic-locked (PT409) team AI quota governance, and runtime enforcement inside tweet_ai_access.
begin;

-- ============================================================================
-- 1. Pure Validation Helpers
-- ============================================================================

create function private.tweet_ai_valid_model_order(p_models text[]) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select p_models is not null
    and coalesce(array_ndims(p_models), 1) = 1
    and cardinality(p_models) = 4
    and (
      select count(*) = 4
        and count(distinct m) = 4
        and coalesce(bool_and(m in ('agnes', 'gemini', 'openai', 'kimi')), false)
      from unnest(p_models) as m
    );
$$;

create function private.tweet_ai_valid_channel_order(p_channels text[]) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select p_channels is not null
    and coalesce(array_ndims(p_channels), 1) = 1
    and cardinality(p_channels) between 1 and 2
    and (
      select count(*) = count(distinct c)
        and coalesce(bool_and(c in ('direct', 'tokenrouter')), false)
      from unnest(p_channels) as c
    );
$$;

create function private.tweet_ai_valid_model_override_name(p_value text) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select p_value is not null
    and char_length(p_value) between 1 and 120
    and p_value ~ '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,119}$'
    and p_value !~ '//'
    and right(p_value, 1) <> '/'
    and not exists (
      select 1
      from unnest(string_to_array(p_value, '/')) as seg
      where seg in ('', '.', '..')
    );
$$;

create function private.tweet_ai_valid_channel_order_by_model(p_map jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select p_map is not null
    and jsonb_typeof(p_map) = 'object'
    and not exists (
      select 1
      from jsonb_each(p_map) as entry(k, v)
      where k not in ('agnes', 'gemini', 'openai', 'kimi')
        or jsonb_typeof(v) <> 'array'
        or jsonb_array_length(v) not between 1 and 2
        or exists (
          select 1
          from jsonb_array_elements(v) as elem
          where jsonb_typeof(elem) <> 'string'
            or (elem #>> '{}') not in ('direct', 'tokenrouter')
        )
        or (
          select count(distinct elem #>> '{}')
          from jsonb_array_elements(v) as elem
        ) <> jsonb_array_length(v)
    );
$$;

create function private.tweet_ai_valid_model_overrides(p_map jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select p_map is not null
    and jsonb_typeof(p_map) = 'object'
    and not exists (
      select 1
      from jsonb_each(p_map) as entry(k, v)
      where k not in ('agnes', 'gemini', 'openai', 'kimi')
        or jsonb_typeof(v) <> 'object'
        or exists (
          select 1
          from jsonb_each(v) as sub(sk, sv)
          where sk not in ('directModel', 'tokenRouterModel')
            or jsonb_typeof(sv) <> 'string'
            or not private.tweet_ai_valid_model_override_name(sv #>> '{}')
        )
    );
$$;

-- ============================================================================
-- 2. Private Governance Tables & Optimistic Lock Version Column
-- ============================================================================

create table private.platform_super_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  note text not null default '' check (char_length(note) <= 200),
  granted_at timestamptz not null default now()
);

alter table private.platform_super_admins enable row level security;
revoke all on private.platform_super_admins from public, anon, authenticated, service_role;
create policy deny_clients on private.platform_super_admins
  for all to anon, authenticated using (false) with check (false);

create table private.platform_ai_settings (
  id smallint primary key default 1 check (id = 1),
  model_order text[] not null default array['agnes', 'gemini', 'openai', 'kimi']
    check (private.tweet_ai_valid_model_order(model_order)),
  enabled_models text[] not null default array['agnes', 'gemini', 'openai', 'kimi']
    check (private.tweet_ai_valid_models(enabled_models)),
  default_channel_order text[] not null default array['direct', 'tokenrouter']
    check (private.tweet_ai_valid_channel_order(default_channel_order)),
  channel_order_by_model jsonb not null default '{}'::jsonb
    check (private.tweet_ai_valid_channel_order_by_model(channel_order_by_model)),
  model_overrides jsonb not null default '{}'::jsonb
    check (private.tweet_ai_valid_model_overrides(model_overrides)),
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

alter table private.platform_ai_settings enable row level security;
revoke all on private.platform_ai_settings from public, anon, authenticated, service_role;
create policy deny_clients on private.platform_ai_settings
  for all to anon, authenticated using (false) with check (false);

insert into private.platform_ai_settings (id)
values (1)
on conflict (id) do nothing;

alter table private.team_ai_quotas
  add column version integer not null default 1 check (version >= 1);

-- ============================================================================
-- 3. Internal Super-Admin Guard, Serializer, and Runtime Enforcement
-- ============================================================================

create function private.require_platform_super_admin() returns uuid
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
begin
  if not exists (
    select 1
    from private.platform_super_admins psa
    join auth.users u on u.id = psa.user_id
    where psa.user_id = v_user
      and coalesce(u.is_anonymous, false) = false
  ) then
    raise exception 'Platform super admin access required.' using errcode = '42501';
  end if;
  return v_user;
end $$;

create function private.platform_ai_settings_json(p_row private.platform_ai_settings) returns jsonb
language sql immutable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'modelOrder', to_jsonb(coalesce(p_row.model_order, array['agnes', 'gemini', 'openai', 'kimi'])),
    'enabledModels', to_jsonb(coalesce(p_row.enabled_models, array['agnes', 'gemini', 'openai', 'kimi'])),
    'defaultChannelOrder', to_jsonb(coalesce(p_row.default_channel_order, array['direct', 'tokenrouter'])),
    'channelOrderByModel', coalesce(p_row.channel_order_by_model, '{}'::jsonb),
    'modelOverrides', coalesce(p_row.model_overrides, '{}'::jsonb),
    'version', coalesce(p_row.version, 1),
    'updatedAt', p_row.updated_at,
    'updatedBy', p_row.updated_by
  );
$$;

-- Enforce global platform_ai_settings enabled_models intersection and model_order ordering
-- inside the shared authorization function used by both tweet_ai_resolve_context and tweet_ai_reserve_quota.
create or replace function private.tweet_ai_access(
  p_actor_kind text,
  p_actor_user_id uuid,
  p_team_id uuid,
  p_event_id uuid,
  p_portal_token text,
  p_reserve boolean
) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  e public.events;
  l private.customer_portal_links;
  q private.team_ai_quotas;
  s private.platform_ai_settings;
  policy jsonb := '{}';
  reason text;
  platform_order text[];
  platform_enabled text[];
  team_models text[];
  models text[];
  enabled boolean;
  catalog boolean := true;
begin
  if p_actor_kind = 'customer_portal' then
    if p_actor_user_id is not null or p_portal_token is null then
      raise exception 'Provide a portal token.' using errcode = '22023';
    end if;
    l := private.customer_portal_resolve(p_portal_token, p_reserve);
    if (p_team_id is not null and p_team_id <> l.team_id) or (p_event_id is not null and p_event_id <> l.event_id) then
      raise exception 'This activity is unavailable.' using errcode = '42501';
    end if;
    select * into strict e from public.events where (team_id, id) = (l.team_id, l.event_id);
  elsif p_actor_kind = 'member' then
    if p_actor_user_id is null or p_team_id is null or p_event_id is null or p_portal_token is not null then
      raise exception 'Provide the member, team and activity.' using errcode = '22023';
    end if;
    if p_reserve then
      perform 1 from public.events where (team_id, id) = (p_team_id, p_event_id) for share;
      perform 1 from public.team_members where (team_id, user_id) = (p_team_id, p_actor_user_id) for share;
      -- A direct event or day grant can be the member's only authorization.
      perform 1 from public.event_members where (team_id, event_id, user_id) = (p_team_id, p_event_id, p_actor_user_id) for share;
      perform 1 from private.event_day_members where (team_id, event_id, user_id) = (p_team_id, p_event_id, p_actor_user_id)
        and active order by day for share;
    end if;
    select * into e from public.events where (team_id, id) = (p_team_id, p_event_id);
    if not found or not exists (
      select from public.team_members where (team_id, user_id) = (p_team_id, p_actor_user_id) and status = 'active'
    ) or not (
      private.has_full_event_access(p_team_id, p_event_id, p_actor_user_id)
      or private.has_day_event_access(p_team_id, p_event_id, p_actor_user_id)
    ) then
      raise exception 'This activity is unavailable.' using errcode = '42501';
    end if;
  else
    raise exception 'Invalid AI actor kind.' using errcode = '22023';
  end if;

  if p_reserve then
    insert into private.team_ai_quotas(team_id) values (e.team_id) on conflict(team_id) do nothing;
    select * into strict q from private.team_ai_quotas where team_id = e.team_id for update;
  else
    select * into q from private.team_ai_quotas where team_id = e.team_id;
  end if;

  select * into s from private.platform_ai_settings where id = 1;
  platform_order := coalesce(s.model_order, array['agnes', 'gemini', 'openai', 'kimi']);
  platform_enabled := coalesce(s.enabled_models, array['agnes', 'gemini', 'openai', 'kimi']);
  team_models := coalesce(q.allowed_models, array['agnes', 'gemini', 'openai', 'kimi']);

  models := array(
    select m
    from unnest(platform_order) with ordinality as ord(m, i)
    where m = any(platform_enabled)
      and m = any(team_models)
    order by i
  );

  if p_actor_kind = 'customer_portal' then
    policy := private.customer_portal_effective_field_policy(l);
    if policy ? 'allowedAiModels' then
      models := array(
        select m
        from unnest(models) with ordinality as a(m, i)
        where policy->'allowedAiModels' ? m
        order by i
      );
    end if;
    reason := case
      when l.access_mode <> 'editable' then 'read_only'
      else private.customer_portal_link_write_lock_reason(l)
    end;
    if reason is null and not coalesce((policy->>'allowAdd')::boolean, true) then
      reason := 'allow_add_disabled';
    end if;
    catalog := reason is null and coalesce((policy->>'allowCatalogImageUpload')::boolean, true);
  elsif e.status in ('closed', 'archived') then
    reason := 'event_closed';
  elsif exists (
    select from public.settlement_versions where (team_id, event_id) = (e.team_id, e.id) and status = 'finalized'
  ) then
    reason := 'event_finalized';
  end if;

  enabled := coalesce(q.ai_enabled, true) and coalesce((policy->>'aiAutofillEnabled')::boolean, true);
  reason := coalesce(
    reason,
    case
      when not coalesce(q.ai_enabled, true) then 'team_ai_disabled'
      when not enabled then 'ai_disabled_for_link'
      when cardinality(models) = 0 then 'no_models_allowed'
    end
  );

  return jsonb_build_object(
    'actorKind', p_actor_kind,
    'teamId', e.team_id,
    'eventId', e.id,
    'eventName', e.name,
    'eventStatus', case when e.status = 'settling' then 'active' else e.status end,
    'portalLinkId', l.id,
    'canUseAi', reason is null,
    'denyReason', reason,
    'aiEnabled', enabled,
    'allowedModels', models,
    'allowVision', coalesce(q.allow_vision, true) and coalesce((policy->>'allowAiVision')::boolean, true),
    'allowCatalogImageUpload', catalog
  );
end $$;

-- Keep service-role quota upsert synchronized with optimistic-lock version bumps.
create or replace function public.tweet_ai_upsert_team_quota(
  p_team_id uuid,
  p_ai_enabled boolean default null,
  p_allowed_models text[] default null,
  p_allow_vision boolean default null,
  p_monthly_call_limit integer default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  q private.team_ai_quotas;
  ym text := to_char(clock_timestamp() at time zone 'Asia/Tokyo', 'YYYY-MM');
begin
  if not exists (select from public.teams where id = p_team_id) then
    raise exception 'Team does not exist.' using errcode = '23503';
  end if;
  if (p_allowed_models is not null and not private.tweet_ai_valid_models(p_allowed_models)) or p_monthly_call_limit < 0 then
    raise exception 'Invalid team AI quota settings.' using errcode = '22023';
  end if;
  insert into private.team_ai_quotas as old(
    team_id, ai_enabled, allowed_models, allow_vision, monthly_call_limit, usage_ym, version
  )
    values (
      p_team_id,
      coalesce(p_ai_enabled, true),
      private.tweet_ai_canonical_models(coalesce(p_allowed_models, array['agnes', 'gemini', 'openai', 'kimi'])),
      coalesce(p_allow_vision, true),
      coalesce(p_monthly_call_limit, 500),
      ym,
      1
    )
    on conflict(team_id) do update set
      ai_enabled = coalesce(p_ai_enabled, old.ai_enabled),
      allowed_models = case when p_allowed_models is null then old.allowed_models else excluded.allowed_models end,
      allow_vision = coalesce(p_allow_vision, old.allow_vision),
      monthly_call_limit = coalesce(p_monthly_call_limit, old.monthly_call_limit),
      used_calls = case when old.usage_ym = ym then old.used_calls else 0 end,
      usage_ym = ym,
      version = old.version + 1,
      updated_at = clock_timestamp()
    returning * into q;
  return jsonb_build_object(
    'teamId', q.team_id,
    'version', q.version,
    'aiEnabled', q.ai_enabled,
    'allowedModels', q.allowed_models,
    'allowVision', q.allow_vision,
    'monthlyCallLimit', q.monthly_call_limit,
    'usageYm', q.usage_ym,
    'usedCalls', q.used_calls,
    'remainingCalls', greatest(0, q.monthly_call_limit - q.used_calls),
    'updatedAt', q.updated_at
  );
end $$;

-- ============================================================================
-- 4. Public Super-Admin RPCs (authenticated only)
-- ============================================================================

create function public.is_platform_super_admin() returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb then
    return false;
  end if;
  return exists (
    select 1
    from private.platform_super_admins psa
    join auth.users u on u.id = psa.user_id
    where psa.user_id = v_user
      and coalesce(u.is_anonymous, false) = false
  );
end $$;

create function public.platform_admin_get_ai_settings() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_row private.platform_ai_settings;
begin
  perform private.require_platform_super_admin();
  select * into v_row from private.platform_ai_settings where id = 1;
  return private.platform_ai_settings_json(v_row);
end $$;

create function public.platform_admin_update_ai_settings(
  p_expected_version integer,
  p_model_order text[],
  p_enabled_models text[],
  p_default_channel_order text[],
  p_channel_order_by_model jsonb default '{}'::jsonb,
  p_model_overrides jsonb default '{}'::jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.require_platform_super_admin();
  v_row private.platform_ai_settings;
  v_enabled text[];
  v_channel_map jsonb := '{}'::jsonb;
  v_override_map jsonb := '{}'::jsonb;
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
        version = version + 1,
        updated_at = clock_timestamp(),
        updated_by = v_actor
    where id = 1
    returning * into strict v_row;

  return private.platform_ai_settings_json(v_row);
end $$;

create function public.platform_admin_list_team_ai_quotas(
  p_search text default null,
  p_limit integer default 50,
  p_offset integer default 0
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_limit integer := coalesce(p_limit, 50);
  v_offset integer := coalesce(p_offset, 0);
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_pattern text;
  v_ym text := to_char(now() at time zone 'Asia/Tokyo', 'YYYY-MM');
  v_total bigint;
  v_items jsonb;
begin
  perform private.require_platform_super_admin();

  if v_limit < 1 or v_limit > 200 or v_offset < 0 then
    raise exception 'Invalid pagination arguments.' using errcode = '22023';
  end if;

  if v_search is not null then
    v_pattern := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select count(*)
    into v_total
    from public.teams t
    where v_pattern is null
       or t.name ilike v_pattern escape '\'
       or t.id::text ilike v_pattern escape '\';

  with page as (
    select t.id, t.name, t.created_at
    from public.teams t
    where v_pattern is null
       or t.name ilike v_pattern escape '\'
       or t.id::text ilike v_pattern escape '\'
    order by t.created_at desc, t.id desc
    limit v_limit offset v_offset
  ),
  member_counts as (
    select m.team_id, count(*)::integer as cnt
    from public.team_members m
    join page p on p.id = m.team_id
    where m.status = 'active' and m.membership_kind = 'member'
    group by m.team_id
  ),
  event_counts as (
    select e.team_id, count(*)::integer as cnt
    from public.events e
    join page p on p.id = e.team_id
    group by e.team_id
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'teamId', p.id,
        'teamName', p.name,
        'createdAt', p.created_at,
        'memberCount', coalesce(mc.cnt, 0),
        'eventCount', coalesce(ec.cnt, 0),
        'hasCustomQuota', q.team_id is not null,
        'version', coalesce(q.version, 0),
        'aiEnabled', coalesce(q.ai_enabled, true),
        'allowedModels', to_jsonb(coalesce(q.allowed_models, array['agnes', 'gemini', 'openai', 'kimi'])),
        'allowVision', coalesce(q.allow_vision, true),
        'monthlyCallLimit', coalesce(q.monthly_call_limit, 500),
        'usageYm', v_ym,
        'usedCalls', case when q.team_id is not null and q.usage_ym = v_ym then q.used_calls else 0 end,
        'remainingCalls', greatest(
          0,
          coalesce(q.monthly_call_limit, 500)
            - case when q.team_id is not null and q.usage_ym = v_ym then q.used_calls else 0 end
        ),
        'updatedAt', q.updated_at
      )
      order by p.created_at desc, p.id desc
    ),
    '[]'::jsonb
  )
    into v_items
    from page p
    left join private.team_ai_quotas q on q.team_id = p.id
    left join member_counts mc on mc.team_id = p.id
    left join event_counts ec on ec.team_id = p.id;

  return jsonb_build_object(
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'usageYm', v_ym,
    'items', v_items
  );
end $$;

create function public.platform_admin_update_team_ai_quota(
  p_team_id uuid,
  p_expected_version integer,
  p_ai_enabled boolean,
  p_allowed_models text[],
  p_allow_vision boolean,
  p_monthly_call_limit integer
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  t public.teams;
  q private.team_ai_quotas;
  v_stamp timestamptz;
  v_ym text;
  v_models text[];
  v_member_count integer;
  v_event_count integer;
begin
  perform private.require_platform_super_admin();

  if p_team_id is null then
    raise exception 'Team ID is required.' using errcode = '22023';
  end if;
  if p_expected_version is null or p_expected_version < 0 then
    raise exception 'Invalid expected quota version.' using errcode = '22023';
  end if;
  if p_ai_enabled is null or p_allow_vision is null
    or not private.tweet_ai_valid_models(p_allowed_models)
    or p_monthly_call_limit is null or p_monthly_call_limit < 0 then
    raise exception 'Invalid team AI quota settings.' using errcode = '22023';
  end if;

  select * into t from public.teams where id = p_team_id for share;
  if not found then
    raise exception 'Team does not exist.' using errcode = '23503';
  end if;

  v_stamp := clock_timestamp();
  v_ym := to_char(v_stamp at time zone 'Asia/Tokyo', 'YYYY-MM');
  v_models := private.tweet_ai_canonical_models(p_allowed_models);

  select * into q from private.team_ai_quotas where team_id = p_team_id for update;
  if not found then
    if p_expected_version <> 0 then
      raise exception 'Team AI quota has changed. Reload and try again.' using errcode = 'PT409';
    end if;
    insert into private.team_ai_quotas (
      team_id, ai_enabled, allowed_models, allow_vision, monthly_call_limit,
      usage_ym, used_calls, version, created_at, updated_at
    )
    values (
      p_team_id, p_ai_enabled, v_models, p_allow_vision, p_monthly_call_limit,
      v_ym, 0, 1, v_stamp, v_stamp
    )
    on conflict (team_id) do nothing
    returning * into q;

    if not found then
      raise exception 'Team AI quota has changed. Reload and try again.' using errcode = 'PT409';
    end if;
  else
    if q.version <> p_expected_version then
      raise exception 'Team AI quota has changed. Reload and try again.' using errcode = 'PT409';
    end if;
    update private.team_ai_quotas
      set ai_enabled = p_ai_enabled,
          allowed_models = v_models,
          allow_vision = p_allow_vision,
          monthly_call_limit = p_monthly_call_limit,
          used_calls = case when usage_ym = v_ym then used_calls else 0 end,
          usage_ym = v_ym,
          version = version + 1,
          updated_at = v_stamp
      where team_id = p_team_id
      returning * into strict q;
  end if;

  select count(*)::integer into v_member_count
    from public.team_members
    where team_id = p_team_id and status = 'active' and membership_kind = 'member';
  select count(*)::integer into v_event_count
    from public.events
    where team_id = p_team_id;

  return jsonb_build_object(
    'teamId', t.id,
    'teamName', t.name,
    'createdAt', t.created_at,
    'memberCount', v_member_count,
    'eventCount', v_event_count,
    'hasCustomQuota', true,
    'version', q.version,
    'aiEnabled', q.ai_enabled,
    'allowedModels', to_jsonb(q.allowed_models),
    'allowVision', q.allow_vision,
    'monthlyCallLimit', q.monthly_call_limit,
    'usageYm', q.usage_ym,
    'usedCalls', q.used_calls,
    'remainingCalls', greatest(0, q.monthly_call_limit - q.used_calls),
    'updatedAt', q.updated_at
  );
end $$;

-- ============================================================================
-- 5. Service-Role Runtime Helpers (Edge Functions only)
-- ============================================================================

create function public.tweet_ai_get_platform_settings() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_row private.platform_ai_settings;
begin
  select * into v_row from private.platform_ai_settings where id = 1;
  return private.platform_ai_settings_json(v_row);
end $$;

create function public.tweet_ai_check_platform_super_admin(p_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user_id is not null and exists (
    select 1
    from private.platform_super_admins psa
    join auth.users u on u.id = psa.user_id
    where psa.user_id = p_user_id
      and coalesce(u.is_anonymous, false) = false
  );
$$;

-- ============================================================================
-- 6. Explicit Least-Privilege Function Grants
-- ============================================================================

revoke all on function
  private.tweet_ai_valid_model_order(text[]),
  private.tweet_ai_valid_channel_order(text[]),
  private.tweet_ai_valid_model_override_name(text),
  private.tweet_ai_valid_channel_order_by_model(jsonb),
  private.tweet_ai_valid_model_overrides(jsonb),
  private.require_platform_super_admin(),
  private.platform_ai_settings_json(private.platform_ai_settings),
  private.tweet_ai_access(text, uuid, uuid, uuid, text, boolean)
  from public, anon, authenticated, service_role;

revoke all on function
  public.is_platform_super_admin(),
  public.platform_admin_get_ai_settings(),
  public.platform_admin_update_ai_settings(integer, text[], text[], text[], jsonb, jsonb),
  public.platform_admin_list_team_ai_quotas(text, integer, integer),
  public.platform_admin_update_team_ai_quota(uuid, integer, boolean, text[], boolean, integer)
  from public, anon, authenticated, service_role;

grant execute on function
  public.is_platform_super_admin(),
  public.platform_admin_get_ai_settings(),
  public.platform_admin_update_ai_settings(integer, text[], text[], text[], jsonb, jsonb),
  public.platform_admin_list_team_ai_quotas(text, integer, integer),
  public.platform_admin_update_team_ai_quota(uuid, integer, boolean, text[], boolean, integer)
  to authenticated;

revoke all on function
  public.tweet_ai_upsert_team_quota(uuid, boolean, text[], boolean, integer),
  public.tweet_ai_get_platform_settings(),
  public.tweet_ai_check_platform_super_admin(uuid)
  from public, anon, authenticated, service_role;

grant execute on function
  public.tweet_ai_upsert_team_quota(uuid, boolean, text[], boolean, integer),
  public.tweet_ai_get_platform_settings(),
  public.tweet_ai_check_platform_super_admin(uuid)
  to service_role;

notify pgrst, 'reload schema';
commit;
