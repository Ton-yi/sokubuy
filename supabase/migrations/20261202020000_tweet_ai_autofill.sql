begin;

create function private.tweet_ai_valid_models(p_models text[]) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select p_models is not null and coalesce(array_ndims(p_models),1)=1 and cardinality(p_models) between 0 and 4
    and (select count(*)=count(distinct m) and coalesce(bool_and(m in ('agnes','gemini','openai','kimi')),true)
         from unnest(p_models) m);
$$;

create function private.tweet_ai_canonical_models(p_models text[]) returns text[]
language sql immutable security invoker set search_path = '' as $$
  select array(select m from unnest(array['agnes','gemini','openai','kimi']) with ordinality a(m,i)
               where m=any(p_models) order by i);
$$;

create table private.team_ai_quotas (
  team_id uuid primary key references public.teams(id) on delete cascade,
  ai_enabled boolean not null default true,
  allowed_models text[] not null default array['agnes','gemini','openai','kimi'] check (private.tweet_ai_valid_models(allowed_models)),
  allow_vision boolean not null default true,
  monthly_call_limit integer not null default 500 check (monthly_call_limit>=0),
  usage_ym char(7) not null default to_char(now() at time zone 'Asia/Tokyo','YYYY-MM') check (usage_ym ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  used_calls integer not null default 0 check (used_calls>=0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table private.tweet_ai_scrape_cache (
  tweet_status_id text primary key check (tweet_status_id ~ '^[0-9]{1,30}$'),
  source_tier text not null check (source_tier in ('fxtwitter','syndication','vxtwitter','x_api_v2')),
  payload jsonb not null check (jsonb_typeof(payload)='object' and octet_length(payload::text)<=131072),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index tweet_ai_scrape_cache_expiry on private.tweet_ai_scrape_cache(expires_at);

create table private.tweet_ai_parse_cache (
  team_id uuid not null,
  event_id uuid not null,
  tweet_status_id text not null check (tweet_status_id ~ '^[0-9]{1,30}$'),
  model_id text not null check (model_id in ('agnes','gemini','openai','kimi')),
  include_vision boolean not null,
  has_user_note boolean not null default false check (has_user_note=false),
  context_hash text not null default 'default' check (char_length(context_hash) between 1 and 64),
  has_custom_images boolean not null default false check (has_custom_images=false),
  payload jsonb not null check (jsonb_typeof(payload)='object' and octet_length(payload::text)<=131072),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (team_id,event_id,tweet_status_id,model_id,include_vision,context_hash),
  foreign key (team_id,event_id) references public.events(team_id,id) on delete cascade
);
create index tweet_ai_parse_cache_expiry on private.tweet_ai_parse_cache(expires_at);

create table private.tweet_ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  event_id uuid not null,
  actor_kind text not null check (actor_kind in ('member','customer_portal')),
  actor_user_id uuid references auth.users(id) on delete cascade,
  portal_link_id uuid references private.customer_portal_links(id) on delete cascade,
  model_id text not null check (model_id in ('agnes','gemini','openai','kimi')),
  include_vision boolean not null,
  usage_ym char(7) not null check (usage_ym ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  status text not null check (status in ('reserved','committed','refunded')),
  quota_charged boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (team_id,event_id) references public.events(team_id,id) on delete cascade,
  check ((actor_kind='member' and actor_user_id is not null and portal_link_id is null)
      or (actor_kind='customer_portal' and portal_link_id is not null and actor_user_id is null))
);
create index tweet_ai_usage_events_member_created on private.tweet_ai_usage_events(actor_user_id,created_at desc) where actor_kind='member';
create index tweet_ai_usage_events_portal_created on private.tweet_ai_usage_events(portal_link_id,created_at desc) where actor_kind='customer_portal';
create index tweet_ai_usage_events_team_created on private.tweet_ai_usage_events(team_id,created_at desc);
create index tweet_ai_usage_events_reserved on private.tweet_ai_usage_events(team_id,created_at) where status='reserved';

alter table private.team_ai_quotas enable row level security;
revoke all on private.team_ai_quotas from public, anon, authenticated, service_role;
create policy deny_clients on private.team_ai_quotas for all to anon, authenticated using (false) with check (false);

alter table private.tweet_ai_scrape_cache enable row level security;
revoke all on private.tweet_ai_scrape_cache from public, anon, authenticated, service_role;
create policy deny_clients on private.tweet_ai_scrape_cache for all to anon, authenticated using (false) with check (false);

alter table private.tweet_ai_parse_cache enable row level security;
revoke all on private.tweet_ai_parse_cache from public, anon, authenticated, service_role;
create policy deny_clients on private.tweet_ai_parse_cache for all to anon, authenticated using (false) with check (false);

alter table private.tweet_ai_usage_events enable row level security;
revoke all on private.tweet_ai_usage_events from public, anon, authenticated, service_role;
create policy deny_clients on private.tweet_ai_usage_events for all to anon, authenticated using (false) with check (false);

create or replace function private.customer_portal_valid_field_policy(p_policy jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select case when jsonb_typeof(p_policy) is distinct from 'object' then false else
    p_policy ?& array['allowAdd','allowRemove','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note']
    and p_policy - array['allowAdd','allowRemove','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note','allowedPriorities',
      'aiAutofillEnabled','allowedAiModels','allowAiVision','allowCatalogImageUpload'] = '{}'::jsonb
    and jsonb_typeof(p_policy->'allowAdd') = 'boolean' and jsonb_typeof(p_policy->'allowRemove') = 'boolean'
    and not exists (select from unnest(array['referenceUnitPriceMinor','maxUnitPriceMinor','priority','note']) k
      where jsonb_typeof(p_policy->k) is distinct from 'string' or p_policy->>k not in ('hidden','optional','required'))
    and not exists (select from unnest(array['aiAutofillEnabled','allowAiVision','allowCatalogImageUpload']) k
      where p_policy ? k and jsonb_typeof(p_policy->k) <> 'boolean')
    and case when not (p_policy ? 'allowedAiModels') then true
      when jsonb_typeof(p_policy->'allowedAiModels') <> 'array' then false
      else private.tweet_ai_valid_models(array(select jsonb_array_elements_text(p_policy->'allowedAiModels'))) end
    and case when not (p_policy ? 'allowedPriorities') then true
      when jsonb_typeof(p_policy->'allowedPriorities') <> 'array' then false
      else jsonb_array_length(p_policy->'allowedPriorities') between (case when p_policy->>'priority'='hidden' then 0 else 1 end) and 5
        and (select count(*)=count(distinct value) and coalesce(bool_and(jsonb_typeof(value)='string'
          and private.valid_priority(value #>> '{}')),true) from jsonb_array_elements(p_policy->'allowedPriorities'))
      end
  end;
$$;

create function public.tweet_ai_upsert_team_quota(p_team_id uuid, p_ai_enabled boolean default null,
  p_allowed_models text[] default null, p_allow_vision boolean default null, p_monthly_call_limit integer default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  q private.team_ai_quotas;
  ym text := to_char(clock_timestamp() at time zone 'Asia/Tokyo','YYYY-MM');
begin
  if not exists(select from public.teams where id=p_team_id) then
    raise exception 'Team does not exist.' using errcode='23503';
  end if;
  if (p_allowed_models is not null and not private.tweet_ai_valid_models(p_allowed_models)) or p_monthly_call_limit<0 then
    raise exception 'Invalid team AI quota settings.' using errcode='22023';
  end if;
  insert into private.team_ai_quotas as old(team_id,ai_enabled,allowed_models,allow_vision,monthly_call_limit,usage_ym)
    values(p_team_id,coalesce(p_ai_enabled,true),
      private.tweet_ai_canonical_models(coalesce(p_allowed_models,array['agnes','gemini','openai','kimi'])),
      coalesce(p_allow_vision,true),coalesce(p_monthly_call_limit,500),ym)
    on conflict(team_id) do update set ai_enabled=coalesce(p_ai_enabled,old.ai_enabled),
      allowed_models=case when p_allowed_models is null then old.allowed_models else excluded.allowed_models end,
      allow_vision=coalesce(p_allow_vision,old.allow_vision),monthly_call_limit=coalesce(p_monthly_call_limit,old.monthly_call_limit),
      used_calls=case when old.usage_ym=ym then old.used_calls else 0 end,usage_ym=ym,updated_at=clock_timestamp()
    returning * into q;
  return jsonb_build_object('teamId',q.team_id,'aiEnabled',q.ai_enabled,'allowedModels',q.allowed_models,
    'allowVision',q.allow_vision,'monthlyCallLimit',q.monthly_call_limit,'usageYm',q.usage_ym,'usedCalls',q.used_calls,
    'remainingCalls',greatest(0,q.monthly_call_limit-q.used_calls),'updatedAt',q.updated_at);
end $$;

-- Both actor tracks share one authorization decision. Reservations lock the event and link
-- before the team quota, then evaluate the effective policy against the locked quota row.
create function private.tweet_ai_access(p_actor_kind text,p_actor_user_id uuid,p_team_id uuid,p_event_id uuid,
  p_portal_token text,p_reserve boolean) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  e public.events; l private.customer_portal_links; q private.team_ai_quotas;
  policy jsonb := '{}'; reason text; models text[]; enabled boolean; catalog boolean := true;
begin
  if p_actor_kind='customer_portal' then
    if p_actor_user_id is not null or p_portal_token is null then
      raise exception 'Provide a portal token.' using errcode='22023';
    end if;
    l:=private.customer_portal_resolve(p_portal_token,p_reserve);
    if (p_team_id is not null and p_team_id<>l.team_id) or (p_event_id is not null and p_event_id<>l.event_id) then
      raise exception 'This activity is unavailable.' using errcode='42501';
    end if;
    select * into strict e from public.events where (team_id,id)=(l.team_id,l.event_id);
  elsif p_actor_kind='member' then
    if p_actor_user_id is null or p_team_id is null or p_event_id is null or p_portal_token is not null then
      raise exception 'Provide the member, team and activity.' using errcode='22023';
    end if;
    if p_reserve then
      perform 1 from public.events where (team_id,id)=(p_team_id,p_event_id) for share;
      perform 1 from public.team_members where (team_id,user_id)=(p_team_id,p_actor_user_id) for share;
      -- A direct event or day grant can be the member's only authorization.
      perform 1 from public.event_members where (team_id,event_id,user_id)=(p_team_id,p_event_id,p_actor_user_id) for share;
      perform 1 from private.event_day_members where (team_id,event_id,user_id)=(p_team_id,p_event_id,p_actor_user_id)
        and active order by day for share;
    end if;
    select * into e from public.events where (team_id,id)=(p_team_id,p_event_id);
    if not found or not exists(select from public.team_members where (team_id,user_id)=(p_team_id,p_actor_user_id)
      and status='active') or not (private.has_full_event_access(p_team_id,p_event_id,p_actor_user_id)
        or private.has_day_event_access(p_team_id,p_event_id,p_actor_user_id)) then
      raise exception 'This activity is unavailable.' using errcode='42501';
    end if;
  else
    raise exception 'Invalid AI actor kind.' using errcode='22023';
  end if;

  if p_reserve then
    insert into private.team_ai_quotas(team_id) values(e.team_id) on conflict(team_id) do nothing;
    select * into strict q from private.team_ai_quotas where team_id=e.team_id for update;
  else
    select * into q from private.team_ai_quotas where team_id=e.team_id;
  end if;
  models:=private.tweet_ai_canonical_models(coalesce(q.allowed_models,array['agnes','gemini','openai','kimi']));
  if p_actor_kind='customer_portal' then
    policy:=private.customer_portal_effective_field_policy(l);
    if policy ? 'allowedAiModels' then
      models:=array(select m from unnest(models) with ordinality a(m,i) where policy->'allowedAiModels' ? m order by i);
    end if;
    reason:=case when l.access_mode<>'editable' then 'read_only' else private.customer_portal_link_write_lock_reason(l) end;
    if reason is null and not coalesce((policy->>'allowAdd')::boolean,true) then reason:='allow_add_disabled'; end if;
    catalog:=reason is null and coalesce((policy->>'allowCatalogImageUpload')::boolean,true);
  elsif e.status in ('closed','archived') then
    reason:='event_closed';
  elsif exists(select from public.settlement_versions where (team_id,event_id)=(e.team_id,e.id) and status='finalized') then
    reason:='event_finalized';
  end if;
  enabled:=coalesce(q.ai_enabled,true) and coalesce((policy->>'aiAutofillEnabled')::boolean,true);
  reason:=coalesce(reason,case when not coalesce(q.ai_enabled,true) then 'team_ai_disabled'
    when not enabled then 'ai_disabled_for_link' when cardinality(models)=0 then 'no_models_allowed' end);
  return jsonb_build_object('actorKind',p_actor_kind,'teamId',e.team_id,'eventId',e.id,'eventName',e.name,
    'eventStatus',case when e.status='settling' then 'active' else e.status end,'portalLinkId',l.id,
    'canUseAi',reason is null,'denyReason',reason,'aiEnabled',enabled,'allowedModels',models,
    'allowVision',coalesce(q.allow_vision,true) and coalesce((policy->>'allowAiVision')::boolean,true),
    'allowCatalogImageUpload',catalog);
end $$;

-- The caller locks the team quota before changing ledger rows.
create function private.tweet_ai_reclaim_stale_reservations(p_team_id uuid) returns void
language sql volatile security invoker set search_path = '' as $$
  with reclaimed as (
    update private.tweet_ai_usage_events set status='refunded',quota_charged=false,updated_at=clock_timestamp()
    where team_id=p_team_id and status='reserved' and created_at<=clock_timestamp()-interval '3 minutes'
    returning usage_ym
  ), counts as (
    select usage_ym,count(*) n from reclaimed group by usage_ym
  )
  update private.team_ai_quotas q set used_calls=greatest(0,q.used_calls-counts.n),updated_at=clock_timestamp()
    from counts where q.team_id=p_team_id and q.usage_ym=counts.usage_ym;
$$;

create function private.tweet_ai_rate_usage(p_member uuid,p_link uuid,p_now timestamptz) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare hourly bigint; total bigint;
begin
  if p_link is null then
    select count(*) into hourly from private.tweet_ai_usage_events
      where actor_kind='member' and actor_user_id=p_member and status in ('reserved','committed')
        -- Member rates span teams, including teams whose ledger has not yet been reclaimed.
        and (status='committed' or created_at>p_now-interval '3 minutes')
        and created_at>=p_now-interval '1 hour';
  else
    select count(*) filter(where created_at>=p_now-interval '1 hour'),count(*) into hourly,total
      from private.tweet_ai_usage_events where actor_kind='customer_portal' and portal_link_id=p_link
        and status in ('reserved','committed');
  end if;
  return jsonb_build_object('hourlyLimit',case when p_link is null then 60 else 15 end,'hourlyUsed',hourly,
    'totalLimit',case when p_link is not null then 60 end,'totalUsed',total);
end $$;

create function private.tweet_ai_month_usage(q private.team_ai_quotas,p_now timestamptz) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('usageYm',ym,'monthlyLimit',lim,'usedCalls',used,'remainingCalls',greatest(0,lim-used))
  from (select to_char(p_now at time zone 'Asia/Tokyo','YYYY-MM') ym,coalesce(q.monthly_call_limit,500) lim) month
  cross join lateral (select case when q.usage_ym=ym then q.used_calls else 0 end used) usage;
$$;

create function public.tweet_ai_resolve_context(p_actor_kind text,p_actor_user_id uuid default null,p_team_id uuid default null,
  p_event_id uuid default null,p_portal_token text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  ctx jsonb:=private.tweet_ai_access(p_actor_kind,p_actor_user_id,p_team_id,p_event_id,p_portal_token,false);
  t uuid:=(ctx->>'teamId')::uuid; e uuid:=(ctx->>'eventId')::uuid;
  days jsonb; halls jsonb; v_context_hash text; q private.team_ai_quotas; stamp timestamptz:=clock_timestamp();
begin
  select coalesce(jsonb_agg(d.day order by d.day),'[]') into days from public.event_days d
    where (d.team_id,d.event_id)=(t,e) and (p_actor_kind='customer_portal' or private.can_operate_event_day(t,e,p_actor_user_id,d.day));
  select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'name',h.name,'venueName',v.name,'day',m.event_day,
    'numbering',jsonb_strip_nulls(jsonb_build_object('format',m.template_snapshot#>'{rules,format}',
      'numberWidth',m.template_snapshot#>'{rules,numberWidth}','splitNumbering',m.template_snapshot#>'{rules,splitNumbering}')),
    'prefixes',array(select distinct u->>'prefix' from jsonb_array_elements(m.template_snapshot->'units') u
      where nullif(btrim(u->>'prefix'),'') is not null order by 1)) order by m.event_day,v.name,h.name,h.id),'[]') into halls
    from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
    where (m.team_id,m.event_id)=(t,e) and (p_actor_kind='customer_portal' or private.can_operate_event_day(t,e,p_actor_user_id,m.event_day));
  v_context_hash:=encode(sha256(convert_to(jsonb_build_object('days',days,'halls',halls)::text,'UTF8')),'hex');
  if exists(select from private.tweet_ai_usage_events where team_id=t and status='reserved'
    and created_at<=stamp-interval '3 minutes') then
    perform 1 from private.team_ai_quotas where team_id=t for update;
    perform private.tweet_ai_reclaim_stale_reservations(t);
  end if;
  select * into q from private.team_ai_quotas where team_id=t;
  return ctx||jsonb_build_object('days',days,'halls',halls,'contextHash',v_context_hash,'quota',private.tweet_ai_month_usage(q,stamp)
    ||private.tweet_ai_rate_usage(p_actor_user_id,(ctx->>'portalLinkId')::uuid,stamp));
end $$;

create function public.tweet_ai_get_scrape_cache(p_tweet_status_id text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if (p_tweet_status_id ~ '^[0-9]{1,30}$') is not true then raise exception 'Invalid tweet status ID.' using errcode='22023'; end if;
  return (select jsonb_build_object('tweetStatusId',tweet_status_id,'sourceTier',source_tier,'payload',payload,
    'expiresAt',expires_at,'updatedAt',updated_at) from private.tweet_ai_scrape_cache
    where tweet_status_id=p_tweet_status_id and expires_at>clock_timestamp());
end $$;

create function public.tweet_ai_put_scrape_cache(p_tweet_status_id text,p_source_tier text,p_payload jsonb,
  p_ttl_seconds integer default 86400) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare expiry timestamptz;
begin
  if (p_tweet_status_id ~ '^[0-9]{1,30}$' and p_source_tier in ('fxtwitter','syndication','vxtwitter','x_api_v2')
    and jsonb_typeof(p_payload)='object' and octet_length(p_payload::text)<=131072 and p_ttl_seconds between 60 and 604800) is not true then
    raise exception 'Invalid tweet scrape cache entry.' using errcode='22023';
  end if;
  delete from private.tweet_ai_scrape_cache where tweet_status_id in (
    select tweet_status_id from private.tweet_ai_scrape_cache where expires_at<=clock_timestamp() order by expires_at limit 100 for update skip locked);
  insert into private.tweet_ai_scrape_cache(tweet_status_id,source_tier,payload,expires_at)
    values(p_tweet_status_id,p_source_tier,p_payload,clock_timestamp()+make_interval(secs=>p_ttl_seconds))
    on conflict(tweet_status_id) do update set source_tier=excluded.source_tier,payload=excluded.payload,
      expires_at=excluded.expires_at,updated_at=clock_timestamp() returning expires_at into expiry;
  return jsonb_build_object('tweetStatusId',p_tweet_status_id,'sourceTier',p_source_tier,'expiresAt',expiry);
end $$;

create function public.tweet_ai_get_parse_cache(p_team_id uuid,p_event_id uuid,p_tweet_status_id text,p_model_id text,
  p_include_vision boolean,p_has_user_note boolean default false,p_has_custom_images boolean default false,
  p_context_hash text default 'default') returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_context_hash is null or char_length(btrim(p_context_hash)) not between 1 and 64 then
    raise exception 'Invalid parse context hash.' using errcode='22023';
  end if;
  if coalesce(p_has_user_note,true) or coalesce(p_has_custom_images,true) then return null; end if;
  if (p_team_id is not null and p_event_id is not null and p_tweet_status_id ~ '^[0-9]{1,30}$'
    and p_model_id in ('agnes','gemini','openai','kimi') and p_include_vision is not null) is not true then
    raise exception 'Invalid tweet parse cache key.' using errcode='22023';
  end if;
  return (select jsonb_build_object('tweetStatusId',tweet_status_id,'modelId',model_id,'includeVision',include_vision,
    'payload',payload,'expiresAt',expires_at,'updatedAt',updated_at) from private.tweet_ai_parse_cache
    where (team_id,event_id,tweet_status_id,model_id,include_vision)=(p_team_id,p_event_id,p_tweet_status_id,p_model_id,p_include_vision)
      and context_hash=btrim(p_context_hash) and not has_user_note and not has_custom_images and expires_at>clock_timestamp());
end $$;

create function public.tweet_ai_reserve_quota(p_actor_kind text,p_actor_user_id uuid default null,p_team_id uuid default null,
  p_event_id uuid default null,p_portal_token text default null,p_model_id text default null,p_include_vision boolean default false)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  ctx jsonb; rates jsonb; ym text; q private.team_ai_quotas; t uuid; e uuid; link uuid; reservation uuid; stamp timestamptz;
begin
  if (p_model_id in ('agnes','gemini','openai','kimi') and p_include_vision is not null) is not true then
    raise exception 'Invalid AI model or vision flag.' using errcode='22023';
  end if;
  ctx:=private.tweet_ai_access(p_actor_kind,p_actor_user_id,p_team_id,p_event_id,p_portal_token,true);
  if not (ctx->>'canUseAi')::boolean or not ((ctx->'allowedModels') ? p_model_id)
    or (p_include_vision and not (ctx->>'allowVision')::boolean) then
    raise exception 'AI use is unavailable for this activity.' using errcode='42501';
  end if;
  t:=(ctx->>'teamId')::uuid; e:=(ctx->>'eventId')::uuid; link:=(ctx->>'portalLinkId')::uuid;
  perform pg_advisory_xact_lock(hashtextextended('tweet_ai:'||p_actor_kind||':'||coalesce(p_actor_user_id,link)::text,7));
  stamp:=clock_timestamp();
  ym:=to_char(stamp at time zone 'Asia/Tokyo','YYYY-MM');
  update private.team_ai_quotas set usage_ym=ym,used_calls=0,updated_at=stamp where team_id=t and usage_ym<>ym;
  perform private.tweet_ai_reclaim_stale_reservations(t);
  select * into strict q from private.team_ai_quotas where team_id=t;
  if q.used_calls>=q.monthly_call_limit then
    raise exception 'Team monthly AI quota exceeded.' using errcode='23514';
  end if;
  rates:=private.tweet_ai_rate_usage(p_actor_user_id,link,stamp);
  if (rates->>'hourlyUsed')::bigint>=(rates->>'hourlyLimit')::integer then
    if link is null then raise exception 'Member hourly AI rate limit exceeded.' using errcode='23514'; end if;
    raise exception 'Portal link hourly AI rate limit exceeded.' using errcode='23514';
  elsif (rates->>'totalUsed')::bigint>=60 then
    raise exception 'Portal link total AI quota exceeded.' using errcode='23514';
  end if;
  update private.team_ai_quotas set used_calls=used_calls+1,updated_at=stamp
    where team_id=t returning * into q;
  insert into private.tweet_ai_usage_events(team_id,event_id,actor_kind,actor_user_id,portal_link_id,model_id,
    include_vision,usage_ym,status,quota_charged,created_at,updated_at)
    values(t,e,p_actor_kind,p_actor_user_id,link,p_model_id,p_include_vision,q.usage_ym,'reserved',true,stamp,stamp) returning id into reservation;
  return jsonb_build_object('reservationId',reservation,'teamId',t,'eventId',e,'portalLinkId',link)
    ||private.tweet_ai_month_usage(q,stamp)||rates||jsonb_build_object('hourlyUsed',(rates->>'hourlyUsed')::bigint+1,
      'totalUsed',(rates->>'totalUsed')::bigint+1);
end $$;

create function public.tweet_ai_finalize_quota(p_reservation_id uuid,p_tweet_status_id text default null,
  p_has_user_note boolean default false,p_has_custom_images boolean default false,p_parse_payload jsonb default null,
  p_cache_ttl_seconds integer default 86400,p_context_hash text default 'default') returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare u private.tweet_ai_usage_events; q private.team_ai_quotas; written boolean:=false; stamp timestamptz;
begin
  if p_reservation_id is null then raise exception 'Missing AI reservation ID.' using errcode='22023'; end if;
  select * into u from private.tweet_ai_usage_events where id=p_reservation_id for update;
  if not found then raise exception 'AI reservation unavailable.' using errcode='42501'; end if;
  stamp:=clock_timestamp();
  if u.status<>'reserved' or u.created_at<=stamp-interval '3 minutes' then
    raise exception 'AI quota reservation expired or already closed.' using errcode='40001';
  end if;
  if p_context_hash is null or char_length(btrim(p_context_hash)) not between 1 and 64 then
    raise exception 'Invalid parse context hash.' using errcode='22023';
  end if;
  update private.tweet_ai_usage_events set status='committed',updated_at=stamp where id=u.id;
  if p_tweet_status_id is not null and p_parse_payload is not null and not coalesce(p_has_user_note,true)
    and not coalesce(p_has_custom_images,true) then
    if (p_tweet_status_id ~ '^[0-9]{1,30}$' and jsonb_typeof(p_parse_payload)='object'
      and octet_length(p_parse_payload::text)<=131072 and p_cache_ttl_seconds between 60 and 604800) is not true then
      raise exception 'Invalid tweet parse cache entry.' using errcode='22023';
    end if;
    delete from private.tweet_ai_parse_cache where ctid in (
      select ctid from private.tweet_ai_parse_cache where expires_at<=clock_timestamp() order by expires_at limit 100 for update skip locked);
    insert into private.tweet_ai_parse_cache(team_id,event_id,tweet_status_id,model_id,include_vision,context_hash,payload,expires_at)
      values(u.team_id,u.event_id,p_tweet_status_id,u.model_id,u.include_vision,btrim(p_context_hash),p_parse_payload,stamp+make_interval(secs=>p_cache_ttl_seconds))
      on conflict(team_id,event_id,tweet_status_id,model_id,include_vision,context_hash) do update
        set payload=excluded.payload,expires_at=excluded.expires_at,updated_at=stamp;
    written:=true;
  end if;
  select * into strict q from private.team_ai_quotas where team_id=u.team_id;
  return jsonb_build_object('reservationId',u.id,'status','committed','cacheWritten',written)
    ||private.tweet_ai_month_usage(q,stamp)||private.tweet_ai_rate_usage(u.actor_user_id,u.portal_link_id,stamp);
end $$;

create function public.tweet_ai_refund_quota(p_reservation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare u private.tweet_ai_usage_events; q private.team_ai_quotas;
begin
  if p_reservation_id is null then raise exception 'Missing AI reservation ID.' using errcode='22023'; end if;
  -- Match the reclaimer's quota-then-ledger lock order.
  select quota.* into q from private.team_ai_quotas quota join private.tweet_ai_usage_events usage on usage.team_id=quota.team_id
    where usage.id=p_reservation_id for update of quota;
  select * into u from private.tweet_ai_usage_events where id=p_reservation_id for update;
  if not found then raise exception 'AI reservation unavailable.' using errcode='42501'; end if;
  if u.status='committed' then raise exception 'AI quota reservation has already been committed.' using errcode='23514'; end if;
  if u.status='reserved' then
    if u.quota_charged and q.usage_ym=u.usage_ym then
      update private.team_ai_quotas set used_calls=greatest(0,used_calls-1),updated_at=clock_timestamp()
        where team_id=u.team_id returning * into q;
    end if;
    update private.tweet_ai_usage_events set status='refunded',quota_charged=false,updated_at=clock_timestamp() where id=u.id;
  end if;
  return jsonb_build_object('reservationId',u.id,'status','refunded','refunded',u.status='reserved')
    ||private.tweet_ai_month_usage(q,clock_timestamp());
end $$;

create function public.tweet_ai_match_booth(p_team_id uuid,p_event_id uuid,p_hall_id uuid default null,
  p_event_day date default null,p_booth_code text default null,p_actor_kind text default null,p_actor_user_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  miss constant jsonb:=jsonb_build_object('matched',false,'boothId',null,'joinedBoothId',null,'hallId',null,
    'hallName',null,'eventDay',null,'boothCode',null,'existingBoothName',null,'existingBoothInfoUrl',null,'hasCatalogImages',false);
  hit record; result jsonb;
begin
  if p_team_id is null or p_event_id is null then raise exception 'Missing team or activity.' using errcode='22023'; end if;
  if p_actor_kind not in ('member','customer_portal') then raise exception 'Invalid AI actor kind.' using errcode='22023'; end if;
  if p_actor_kind='member' then
    if p_actor_user_id is null then raise exception 'Provide the member.' using errcode='22023'; end if;
    if not exists(select from public.events where (team_id,id)=(p_team_id,p_event_id))
      or not exists(select from public.team_members where (team_id,user_id)=(p_team_id,p_actor_user_id) and status='active')
      or not (private.has_full_event_access(p_team_id,p_event_id,p_actor_user_id)
        or private.has_day_event_access(p_team_id,p_event_id,p_actor_user_id)) then
      raise exception 'This activity is unavailable.' using errcode='42501';
    end if;
  end if;
  if nullif(btrim(p_booth_code),'') is null then return miss; end if;
  with inputs(code) as (
    values (btrim(p_booth_code)),
      (translate(regexp_replace(normalize(p_booth_code,NFKC),'[[:space:]　]+','','g'),'‐‑‒–—―−﹣－','---------'))
  ), candidates(code) as (
    select code from inputs
    union select regexp_replace(code collate "C",'^('||private.map_prefix_pattern()||')(-?)([0-9])',
      case when code collate "C" ~ ('^'||private.map_prefix_pattern()||'-') then '\1\3' else '\1-\3' end)
      from inputs
  ), maps as materialized (
    select m as map,m.template_snapshot->'rules' rules,h.name hall_name from public.event_maps m
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
    where (m.team_id,m.event_id)=(p_team_id,p_event_id) and (p_hall_id is null or m.hall_id=p_hall_id)
      and (p_event_day is null or m.event_day=p_event_day)
      and (p_actor_kind is distinct from 'member' or private.can_operate_event_day(p_team_id,p_event_id,p_actor_user_id,m.event_day))
  ), matches as (
    select b.id first_id,null::uuid second_id,b.normalized_booth_code code,(map).hall_id,hall_name,(map).event_day
    from maps cross join candidates c join public.event_booths b on true
    where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,(map).id)
      and b.normalized_booth_code in (private.demand_booth_code(c.code,rules),private.match_map_single_code(p_team_id,p_event_id,(map).id,rules,c.code))
      and private.task_entry_current_booth(b,map)
    union
    select j.booth_a_id,j.booth_b_id,j.joined_code,(map).hall_id,hall_name,(map).event_day from maps cross join candidates c
    cross join lateral private.match_map_joined_booth(p_team_id,p_event_id,(map).id,rules,c.code) j
  )
  select *,count(*) over() hits into hit from matches limit 1;
  if not found or hit.hits<>1 then return miss; end if;
  select jsonb_build_object('matched',true,'boothId',hit.first_id,'joinedBoothId',hit.second_id,'boothCode',hit.code,
    'hallId',hit.hall_id,'hallName',hit.hall_name,'eventDay',hit.event_day,'existingBoothName',c.booth_name,
    'existingBoothInfoUrl',case when hit.second_id is null or j.id is not null
      then private.booth_group_info_url(p_team_id,p_event_id,coalesce(j.id,b.id)) end,
    'hasCatalogImages',case when hit.second_id is null then jsonb_array_length(private.activity_booth_catalog_images(
      p_team_id,p_event_id,b.id,null,n.image_paths))>0 when j.id is not null then jsonb_array_length(
      private.activity_booth_catalog_images(p_team_id,p_event_id,b.id,j.id,j.image_paths))>0 else false end)
    into strict result from public.event_booths b
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)=(p_team_id,p_event_id,b.id,hit.second_id)
    left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,b.id)
      and ((hit.second_id is null and c.joined_booth_id is null) or c.joined_booth_id=j.id)
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,b.id)
    where b.id=hit.first_id;
  return result;
end $$;

alter table private.customer_portal_demand_uploads add column target_joined_booth_id uuid;

do $$
declare constraint_name text;
begin
  for constraint_name in select conname from pg_constraint
    where conrelid='private.customer_portal_demand_uploads'::regclass and contype='c'
      and pg_get_constraintdef(oid) ilike '%scope_mode%'
  loop
    execute format('alter table private.customer_portal_demand_uploads drop constraint %I',constraint_name);
  end loop;
end $$;

alter table private.customer_portal_demand_uploads
  add constraint customer_portal_demand_uploads_scope_mode_check check (scope_mode in ('add','edit','catalog')),
  add constraint customer_portal_demand_uploads_scope_target_check check (
    (scope_mode='add' and target_task_id is null and target_joined_booth_id is null)
    or (scope_mode='edit' and target_task_id is not null and target_booth_id is null and target_joined_booth_id is null)
    or (scope_mode='catalog' and target_task_id is null and target_booth_id is not null
      and (target_joined_booth_id is null or target_joined_booth_id<>target_booth_id)));

alter table private.customer_portal_events drop constraint customer_portal_events_event_kind_check,
  add constraint customer_portal_events_event_kind_check check (event_kind in (
    'link_created','link_rotated','link_updated','link_revoked','portal_accessed','demand_added','demand_edited','demand_removed',
    'chat_permissions_updated','chat_message_sent','intake_claimed','intake_pin_set','intake_pin_cleared','intake_pin_recovered',
    'customer_identity_updated','booth_metadata_filled'));

create or replace function private.list_customer_portal_links(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_team_member boolean;
  v_result jsonb;
begin
  v_team_member:=exists(select from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_actor)
    and m.membership_kind='member' and m.status='active');
  with links as materialized (
    select l.customer_id,l.created_at,l.id,l.revoked_at,private.customer_portal_link_summary(l,true) summary
    from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team_id,p_event_id)
  ), intake_links as materialized (
    select i.created_at,i.id,i.child_expiry_mode,private.customer_portal_intake_summary(i) summary
    from private.customer_portal_intake_links i where (i.team_id,i.event_id)=(p_team_id,p_event_id)
  ), counts as (
    select r.customer_id,count(*) tasks,count(*) filter (where t.result_status<>'not_recorded' or exists(
      select from public.purchase_records p where (p.team_id,p.event_id,p.task_id)=(t.team_id,t.event_id,t.id))) recorded
    from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null group by r.customer_id
  ), recent as (
    select a.*,n.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(n.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id,a.event_id,a.customer_id) n
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id)
      and a.event_kind in ('link_created','link_rotated','link_updated','link_revoked',
        'portal_accessed','demand_added','demand_edited','demand_removed')
    order by a.occurred_at desc,a.id limit 50
  ), extended_recent as (
    select a.*,n.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(n.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id,a.event_id,a.customer_id) n
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id)
      -- The deployed manager client strictly decodes these ten event kinds.
      and a.event_kind in ('link_created','link_rotated','link_updated','link_revoked','portal_accessed',
        'demand_added','demand_edited','demand_removed','chat_permissions_updated','chat_message_sent')
    order by a.occurred_at desc,a.id limit 50
  ), intake_recent as (
    select a.*,n.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(n.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id,a.event_id,a.customer_id) n
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id)
      and a.event_kind in ('intake_claimed','intake_pin_set','intake_pin_cleared','intake_pin_recovered','customer_identity_updated')
    order by a.occurred_at desc,a.id limit 50
  ), booth_metadata_recent as (
    select a.*,n.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(n.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    cross join lateral private.event_customer_identity_info(a.team_id,a.event_id,a.customer_id) n
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id)
      and a.event_kind='booth_metadata_filled'
    order by a.occurred_at desc,a.id limit 50
  )
  select jsonb_build_object('eventId',e.id,'eventName',e.name,'eventPriorityMode',e.priority_mode,'eventStatus',case when e.status='settling' then 'active' else e.status end,
    'eventEndsAt',private.customer_portal_event_end_at(p_team_id,p_event_id),
    'isTeamMember',v_team_member,
    'eventSettings',private.customer_portal_event_settings_json(p_team_id,p_event_id),
    'profiles',coalesce((select jsonb_agg(private.customer_portal_profile_json(p)
      order by p.is_default desc,p.updated_at desc,p.id) from private.customer_portal_profiles p
      where (p.team_id,p.event_id)=(p_team_id,p_event_id) and p.archived_at is null),'[]'::jsonb),
    'chatRooms',coalesce((select jsonb_agg(private.field_chat_room_json(r,v.name)
      order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id)
      from private.field_chat_rooms r
      left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id)
      where (r.team_id,r.event_id)=(p_team_id,p_event_id)
        and private.customer_portal_chat_room_active(r)),'[]'::jsonb),
    'intakeLinks',coalesce((select jsonb_agg(case when child_expiry_mode='until_event_end'
      then summary || '{"childExpiryMode":"never"}'::jsonb else summary end order by created_at desc,id) from intake_links),'[]'),
    'extendedIntakeLinks',coalesce((select jsonb_agg(summary order by created_at desc,id) from intake_links),'[]'),
    'links',coalesce((select jsonb_agg(summary order by created_at desc,id) from links),'[]'::jsonb),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('customerId',c.id,'customerName',identity->>'displayName','customerIdentity',identity,
      'sourceSystem',case when c.source_system='stallrun.field.temporary' then 'stallrun.task-entry' else c.source_system end,
      'taskCount',coalesce(n.tasks,0),'recordedCount',coalesce(n.recorded,0),
      'activeLink',(select summary from links l where l.customer_id=c.id and l.revoked_at is null))
      order by scope.in_event desc,identity->>'displayName',c.id) from private.demand_customers c left join counts n on n.customer_id=c.id
      cross join lateral (select coalesce(n.tasks,0)>0 or exists(select from links l where l.customer_id=c.id) as in_event) scope
      cross join lateral private.event_customer_identity_json(p_team_id,p_event_id,c.id) identity
      where c.team_id=p_team_id and not private.customer_portal_is_temporary_customer(p_team_id,c.id,c.source_system)
        and (v_team_member or scope.in_event)),'[]'::jsonb),
    'recentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from recent),'[]'::jsonb),
    'intakeRecentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from intake_recent),'[]'::jsonb),
    'boothMetadataRecentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from booth_metadata_recent),'[]'::jsonb),
    'extendedRecentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from extended_recent),'[]'::jsonb))
    into strict v_result from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  return v_result;
end $$;
revoke all on function private.list_customer_portal_links(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function private.list_customer_portal_links(uuid,uuid) to authenticated;

create or replace function private.customer_portal_demand_image_in_use(p_team_id uuid, p_event_id uuid, p_path text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists(select from public.booth_tasks t
    where (t.team_id,t.event_id) = (p_team_id,p_event_id)
      and (t.field_product_images ? p_path or t.field_request_images ? p_path or t.field_order_note_images ? p_path))
    or exists(select from private.booth_task_notes n where (n.team_id,n.event_id)=(p_team_id,p_event_id) and n.image_paths ? p_path)
    or exists(select from private.task_joined_booths j where (j.team_id,j.event_id)=(p_team_id,p_event_id) and j.image_paths ? p_path);
$$;

create or replace function private.customer_portal_validate_demand_images(p_images jsonb, p_link private.customer_portal_links,
  p_task public.booth_tasks default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare v_path text; v_saved jsonb := '[]';
begin
  perform private.customer_portal_check_image_list(p_images,6);
  if (select count(distinct value) from jsonb_array_elements_text(p_images))<>jsonb_array_length(p_images) then
    raise exception 'Provide distinct image paths.' using errcode='22023';
  end if;
  if p_task.id is not null then v_saved:=private.customer_portal_task_demand_images(p_task,p_link); end if;
  for v_path in select value from jsonb_array_elements_text(p_images) loop
    if private.customer_portal_demand_image_path(v_path) is null then
      raise exception 'Invalid image path.' using errcode='22023';
    end if;
    if v_saved ? v_path then continue; end if;
    if not private.customer_portal_demand_object_exists(v_path) or not exists(
      select from private.customer_portal_demand_uploads u where
        (u.team_id,u.event_id,u.link_id,u.customer_id,u.storage_path)=(p_link.team_id,p_link.event_id,p_link.id,p_link.customer_id,v_path)
        and u.scope_mode in ('add','edit') and u.uploaded_at is not null and u.deleted_at is null) then
      raise exception 'This demand image is unavailable or expired.' using errcode='23503';
    end if;
  end loop;
  return p_images;
end $$;

create or replace function private.field_demand_image_allowed(p_path text,p_write boolean) returns boolean
language sql stable security definer set search_path='' as $$
  with portal as (select private.customer_portal_demand_image_path(p_path) parts),
  staged as (select private.task_entry_image_path(p_path) parts),
  task_path as (select private.field_demand_image_path(p_path) parts)
  select case
    when (select parts from portal) is not null then
      not p_write and (exists(
        select 1 from portal
        join public.booth_tasks t on t.team_id::text = parts[1] and t.event_id::text = parts[2]
        join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
        where t.archived_at is null and l.archived_at is null
          and t.field_product_images <> '[]'::jsonb and t.field_product_images ? p_path
          and private.my_event_day_operation(l.team_id, l.event_id, l.event_day))
        or exists(select from portal join private.booth_task_notes n on (n.team_id::text,n.event_id::text)=(parts[1],parts[2])
          where n.image_paths ? p_path and private.my_event_day_operation(n.team_id,n.event_id,
            private.event_booth_day(n.team_id,n.event_id,n.event_booth_id)))
        or exists(select from portal join private.task_joined_booths j on (j.team_id::text,j.event_id::text)=(parts[1],parts[2])
          where j.image_paths ? p_path and private.my_event_day_operation(j.team_id,j.event_id,
            private.event_booth_day(j.team_id,j.event_id,j.booth_a_id))))
    when p_write and (select parts from staged) is not null then exists(
      select 1 from staged
      join public.event_booths b on b.team_id::text=parts[1] and b.event_id::text=parts[2] and b.id::text=parts[3]
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
      join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
      where parts[5]=(select auth.uid())::text and private.my_event_day_operation(b.team_id,b.event_id,m.event_day)
        and private.can_manage_event(b.team_id,b.event_id) and private.task_entry_day_open(b.team_id,b.event_id,m.event_day)
        and private.task_entry_current_booth(b,m))
    when not p_write and (select parts[4] from staged)='note' then exists(
      select 1 from staged
      join private.booth_task_notes n on n.team_id::text=parts[1] and n.event_id::text=parts[2] and n.event_booth_id::text=parts[3]
      where n.image_paths ? p_path
        and private.my_event_day_operation(n.team_id,n.event_id,private.event_booth_day(n.team_id,n.event_id,n.event_booth_id)))
      or exists(select 1 from staged
        join private.task_joined_booths j on j.team_id::text=parts[1] and j.event_id::text=parts[2] and j.booth_a_id::text=parts[3]
        where j.image_paths ? p_path
          and private.my_event_day_operation(j.team_id,j.event_id,private.event_booth_day(j.team_id,j.event_id,j.booth_a_id)))
    when p_write then exists(select 1 from task_path
      join private.field_task_locations l on l.team_id::text=parts[1] and l.event_id::text=parts[2] and l.task_id::text=parts[3]
      where l.archived_at is null and parts[4]=(select auth.uid())::text
        and private.my_event_day_operation(l.team_id,l.event_id,l.event_day))
    else exists(select 1 from task_path
      join public.booth_tasks t on t.id::text=parts[3] and t.team_id::text=parts[1] and t.event_id::text=parts[2]
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      left join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (l.archived_at is null and l.task_id is not null
        and private.my_event_day_operation(l.team_id,l.event_id,l.event_day)
        and coalesce(t.field_product_images,case when r.customer_demand_id is not null then t.field_request_images end) ? p_path)
      or (r.customer_demand_id is null and t.field_request_images ? p_path
        and private.my_event_day_operation(t.team_id,t.event_id,private.event_booth_day(t.team_id,t.event_id,t.event_booth_id))
        and not exists(select 1 from private.activity_booth_catalog_exclusions e
          where (e.team_id,e.event_id,e.event_booth_id)=(t.team_id,t.event_id,t.event_booth_id)
            and e.joined_booth_id is not distinct from r.joined_booth_id and e.image_refs ? p_path)))
  end;
$$;

-- Resolve the same ordered halves as ensure_task_joined_booth without creating a group for a draft upload.
create function private.customer_portal_metadata_target(p_link private.customer_portal_links,p_booth_id uuid,p_other uuid)
returns public.event_booths language plpgsql stable security invoker set search_path = '' as $$
declare v_a public.event_booths; v_b public.event_booths; v_map public.event_maps; v_ua jsonb; v_ub jsonb;
begin
  if p_booth_id is null then raise exception 'Provide a booth ID.' using errcode='22023'; end if;
  select b.* into v_a from public.event_booths b join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
    where (b.team_id,b.event_id,b.id)=(p_link.team_id,p_link.event_id,p_booth_id) and private.task_entry_current_booth(b,m);
  if not found then raise exception 'Choose a booth from the current activity map.' using errcode='40001'; end if;
  select * into strict v_map from public.event_maps where id=v_a.event_map_id;
  if not private.task_entry_day_open(p_link.team_id,p_link.event_id,v_map.event_day) then
    raise exception 'This activity day no longer accepts requests.' using errcode='23514';
  end if;
  if p_other is null then return v_a; end if;
  select b.* into v_b from public.event_booths b
    where (b.team_id,b.event_id,b.event_map_id,b.id)=(p_link.team_id,p_link.event_id,v_map.id,p_other)
      and private.task_entry_current_booth(b,v_map);
  if not found then raise exception 'Choose a booth from the current activity map.' using errcode='40001'; end if;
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
end $$;

create function private.customer_portal_check_catalog_upload_scope(p_link private.customer_portal_links,p_status text,
  p_booth_id uuid,p_joined_booth_id uuid,p_check_capacity boolean) returns void
language plpgsql stable security invoker set search_path = '' as $$
declare
  policy jsonb:=private.customer_portal_effective_field_policy(p_link);
  write_lock text:=private.customer_portal_link_write_lock_reason(p_link);
  a public.event_booths; joined uuid; paths jsonb;
begin
  if write_lock='cutoff_locked' then
    raise exception 'This share link is cutoff locked.' using errcode='23514';
  elsif write_lock='realtime_import_disabled' then
    raise exception 'Realtime import is disabled while the event is active.' using errcode='23514';
  end if;
  if not coalesce((policy->>'allowAdd')::boolean,true) then
    raise exception 'Adding new demands is disabled for this share link.' using errcode='23514';
  end if;
  if not coalesce((policy->>'allowCatalogImageUpload')::boolean,true) then
    raise exception 'Catalog image upload is disabled for this share link.' using errcode='23514';
  end if;
  if (p_status in ('draft','prepared','active')) is not true then
    raise exception 'This activity no longer accepts requests.' using errcode='23514';
  end if;
  a:=private.customer_portal_metadata_target(p_link,p_booth_id,p_joined_booth_id);
  if not p_check_capacity then return; end if;
  if p_joined_booth_id is null then
    select n.image_paths into paths from private.booth_task_notes n
      where (n.team_id,n.event_id,n.event_booth_id)=(p_link.team_id,p_link.event_id,a.id);
  else
    select j.id,j.image_paths into joined,paths from private.task_joined_booths j
      where (j.team_id,j.event_id,j.event_map_id,j.booth_a_id,j.booth_b_id)=(p_link.team_id,p_link.event_id,a.event_map_id,a.id,p_joined_booth_id);
    if not found then return; end if;
  end if;
  if jsonb_array_length(private.activity_booth_catalog_images(p_link.team_id,p_link.event_id,a.id,joined,paths))>0 then
    raise exception 'This booth already has catalog images.' using errcode='23514';
  end if;
end $$;

create or replace function private.customer_portal_check_upload_scope(p_link private.customer_portal_links, p_status text, p_mode text,
  p_task_id uuid, p_booth_id uuid, p_check_capacity boolean)
returns void language plpgsql stable security invoker set search_path = '' as $$
declare v_day date; v_row record; v_write_lock text;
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
    if p_booth_id is not null then
      select m.event_day into v_day from public.event_booths b
        join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
        join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
        join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
        where (b.team_id,b.event_id,b.id)=(p_link.team_id,p_link.event_id,p_booth_id) and private.task_entry_current_booth(b,m);
      if not found then raise exception 'Choose a booth from the current activity map.' using errcode='40001'; end if;
      if not private.task_entry_day_open(p_link.team_id,p_link.event_id,v_day) then
        raise exception 'This activity day no longer accepts requests.' using errcode='23514';
      end if;
    else
      if exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(p_link.team_id,p_link.event_id)) then
        if not exists(select 1 from public.event_days d
          where (d.team_id,d.event_id)=(p_link.team_id,p_link.event_id)
            and private.task_entry_day_open(p_link.team_id,p_link.event_id,d.day)) then
          raise exception 'This activity no longer accepts requests.' using errcode='23514';
        end if;
      elsif not private.task_entry_day_open(p_link.team_id,p_link.event_id,null) then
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
    if private.customer_portal_task_lock_reason(p_link.team_id,p_link.event_id,v_row.task,v_row.event_day) is not null then
      raise exception 'This task is locked.' using errcode='23514';
    end if;
    if p_check_capacity and (select count(*) from jsonb_array_elements(private.task_product_images(v_row.task,v_row.request)) i
      where not ((select private.customer_portal_task_demand_images(v_row.task,p_link)) ? coalesce(i->>'path',i->>'url')))>=10 then
      raise exception 'This task already has the maximum number of product images.' using errcode='23514';
    end if;
  else
    raise exception 'Invalid upload scope.' using errcode='22023';
  end if;
end $$;

create or replace function public.customer_portal_finalize_demand_image_upload(p_token text, p_upload_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve(p_token,true);
  v_status text := private.customer_portal_image_event_status(v_link);
  u private.customer_portal_demand_uploads;
begin
  if p_upload_id is null then raise exception 'Missing upload ID.' using errcode='22023'; end if;
  select * into u from private.customer_portal_demand_uploads where id=p_upload_id and link_id=v_link.id and deleted_at is null for update;
  if not found then raise exception 'This upload is unavailable.' using errcode='42501'; end if;
  if u.scope_mode='catalog' then
    perform private.customer_portal_check_catalog_upload_scope(v_link,v_status,u.target_booth_id,u.target_joined_booth_id,false);
  else
    perform private.customer_portal_check_upload_scope(v_link,v_status,u.scope_mode,u.target_task_id,u.target_booth_id,false);
  end if;
  if not private.customer_portal_demand_object_exists(u.storage_path) then
    raise exception 'Uploaded image object was not found in storage.' using errcode='23503';
  end if;
  update private.customer_portal_demand_uploads set uploaded_at=coalesce(uploaded_at,clock_timestamp()) where id=u.id;
  return jsonb_build_object('storagePath',u.storage_path);
end $$;

create or replace function public.customer_portal_authorize_demand_image_reads(p_token text, p_paths jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_link private.customer_portal_links := private.customer_portal_resolve(p_token,false); v_drafts boolean; v_paths jsonb;
begin
  perform private.customer_portal_check_image_list(p_paths,50);
  v_drafts := (v_link.access_mode='editable' and private.customer_portal_link_write_lock_reason(v_link) is null);
  select coalesce(jsonb_agg(path order by pos),'[]') into v_paths
  from (select path,min(ord) pos from jsonb_array_elements_text(p_paths) with ordinality as i(path,ord) group by path) paths
  join private.customer_portal_demand_uploads u on (u.team_id,u.event_id,u.customer_id,u.storage_path)
    =(v_link.team_id,v_link.event_id,v_link.customer_id,path)
  where u.uploaded_at is not null and u.deleted_at is null and private.customer_portal_demand_image_path(path) is not null
    and private.customer_portal_demand_object_exists(path) and ((v_drafts and u.link_id=v_link.id) or exists(
      select from public.booth_tasks t join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
      where (t.team_id,t.event_id,q.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id) and t.archived_at is null
        and t.field_product_images <> '[]'::jsonb and t.field_product_images ? path)
      or (u.scope_mode='catalog' and (exists(select from private.booth_task_notes n
        where (n.team_id,n.event_id)=(v_link.team_id,v_link.event_id) and n.image_paths ? path)
        or exists(select from private.task_joined_booths j where (j.team_id,j.event_id)=(v_link.team_id,v_link.event_id) and j.image_paths ? path))));
  return jsonb_build_object('paths',v_paths);
end $$;

-- All upload modes share stale-draft recovery and the same per-link quotas.
create function private.customer_portal_reserve_image_upload(v_link private.customer_portal_links,p_scope_mode text,
  p_mime_type text,p_byte_size integer,p_task_id uuid,p_booth_id uuid,p_joined_booth_id uuid)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_status text := private.customer_portal_image_event_status(v_link);
  v_id uuid := gen_random_uuid(); v_path text; v_ext text; v_now timestamptz := clock_timestamp();
  v_cleanup_paths jsonb; v_link_has_cleanup boolean;
begin
  v_ext:=case p_mime_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
    when 'image/webp' then 'webp' when 'image/gif' then 'gif' end;
  if v_ext is null or p_byte_size is null or p_byte_size not between 1 and 8388608 then
    raise exception 'Invalid image type or byte size.' using errcode='22023';
  end if;
  if p_scope_mode='catalog' and p_task_id is null then
    perform private.customer_portal_check_catalog_upload_scope(v_link,v_status,p_booth_id,p_joined_booth_id,true);
  else
    perform private.customer_portal_check_upload_scope(v_link,v_status,p_scope_mode,p_task_id,p_booth_id,true);
  end if;
  update private.customer_portal_demand_uploads u set deleted_at=v_now
    where (u.team_id,u.event_id,u.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id) and u.deleted_at is null
      and coalesce(u.uploaded_at,u.created_at)<v_now-interval '24 hours'
      and not private.customer_portal_demand_image_in_use(u.team_id,u.event_id,u.storage_path);
  select coalesce(jsonb_agg(path order by ordinality),'[]'),coalesce(bool_or(current_link),false)
    into v_cleanup_paths,v_link_has_cleanup
    from private.customer_portal_pending_demand_image_cleanup(v_link,'[]') with ordinality;
  if (select count(*) from private.customer_portal_demand_uploads u where u.link_id=v_link.id and u.storage_deleted_at is null
    and (u.uploaded_at is not null or u.deleted_at is not null or u.created_at>=v_now-interval '5 minutes')
    and not private.customer_portal_demand_image_in_use(u.team_id,u.event_id,u.storage_path))>=20 then
    if v_link_has_cleanup then return jsonb_build_object('status','cleanup_required','cleanupPaths',v_cleanup_paths); end if;
    raise exception 'Portal demand image draft quota exceeded.' using errcode='23514';
  end if;
  if (select count(*) from private.customer_portal_demand_uploads u where u.link_id=v_link.id and u.created_at>=v_now-interval '1 hour'
    and not (u.uploaded_at is null and u.deleted_at is not null and u.storage_deleted_at is not null))>=60 then
    raise exception 'Portal demand image hourly upload quota exceeded.' using errcode='23514';
  end if;
  if (select count(*) from private.customer_portal_demand_uploads where link_id=v_link.id and storage_deleted_at is null)>=200 then
    if v_link_has_cleanup then return jsonb_build_object('status','cleanup_required','cleanupPaths',v_cleanup_paths); end if;
    raise exception 'Portal demand image total quota exceeded.' using errcode='23514';
  end if;
  v_path:=format('portal/%s/%s/%s/%s.%s',v_link.team_id,v_link.event_id,v_link.id,v_id,v_ext);
  insert into private.customer_portal_demand_uploads(id,team_id,event_id,link_id,customer_id,storage_path,mime_type,byte_size,
    scope_mode,target_task_id,target_booth_id,target_joined_booth_id,created_at)
    values(v_id,v_link.team_id,v_link.event_id,v_link.id,v_link.customer_id,v_path,p_mime_type,p_byte_size,p_scope_mode,p_task_id,p_booth_id,p_joined_booth_id,v_now);
  return jsonb_build_object('status','ready','uploadId',v_id,'storagePath',v_path,'bucket','stallrun-demand-images',
    'cleanupPaths',v_cleanup_paths);
end $$;

create or replace function public.customer_portal_prepare_demand_image_upload(p_token text, p_scope_mode text, p_mime_type text,
  p_byte_size integer, p_task_id uuid default null, p_booth_id uuid default null)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select private.customer_portal_reserve_image_upload(private.customer_portal_resolve(p_token,true),p_scope_mode,
    p_mime_type,p_byte_size,p_task_id,p_booth_id,null);
$$;

create function public.portal_catalog_image_prepare_upload(p_token text,p_mime_type text,p_byte_size integer,
  p_booth_id uuid,p_joined_booth_id uuid default null) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select private.customer_portal_reserve_image_upload(private.customer_portal_resolve(p_token,true),'catalog',
    p_mime_type,p_byte_size,null,p_booth_id,p_joined_booth_id);
$$;

-- The callers hold the event write lock acquired by customer_portal_resolve.
create function private.customer_portal_apply_booth_metadata_fill(v_link private.customer_portal_links,v_booth public.event_booths,
  v_other uuid,v_joined uuid,v_policy jsonb,p_command jsonb,p_standalone boolean default false) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_name text; v_url text; v_images jsonb:=p_command->'catalogImages'; v_path text; v_existing_paths jsonb;
  name_filled boolean:=false; url_filled boolean:=false; image_count integer:=0;
begin
  if p_command ? 'boothName' and p_command->'boothName'<>'null'::jsonb then
    v_name:=private.task_entry_customer_name(private.demand_text(p_command->'boothName',0,200,'booth circle name'));
  end if;
  v_url:=private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
  if v_images is not null then
    perform private.customer_portal_check_image_list(v_images,4);
    if (select count(distinct path)<>count(*) or count(private.customer_portal_demand_image_path(path))<>count(*)
      from jsonb_array_elements_text(v_images) paths(path)) then
      raise exception 'Provide distinct portal catalog image paths.' using errcode='22023';
    end if;
    if jsonb_array_length(v_images)>0 then
      if not coalesce((v_policy->>'allowCatalogImageUpload')::boolean,true) then
        raise exception 'Catalog image upload is disabled for this share link.' using errcode='23514';
      end if;
      for v_path in select jsonb_array_elements_text(v_images) loop
        perform 1 from private.customer_portal_demand_uploads u
          where (u.team_id,u.event_id,u.link_id,u.customer_id,u.storage_path)=(v_link.team_id,v_link.event_id,v_link.id,v_link.customer_id,v_path)
            and u.scope_mode='catalog' and u.target_booth_id=v_booth.id and u.target_joined_booth_id is not distinct from v_other
            and u.uploaded_at is not null and u.deleted_at is null for share;
        if not found or not private.customer_portal_demand_object_exists(v_path) then
          raise exception 'This catalog image is unavailable or expired.' using errcode='23503';
        end if;
      end loop;
    end if;
  end if;
  if p_standalone then
    if v_other is not null and v_joined is null and (v_name<>'' or v_url is not null or jsonb_array_length(v_images)>0) then
      v_joined:=private.ensure_task_joined_booth(v_booth,v_other);
    end if;
    if v_other is null or v_joined is not null then
      perform private.check_task_booth_overlap(v_link.team_id,v_link.event_id,v_booth.id,v_joined,null);
    end if;
  end if;
  if v_name<>'' then
    insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
      values(v_link.team_id,v_link.event_id,v_booth.id,v_joined,v_name)
      on conflict(team_id,event_id,event_booth_id,joined_booth_id) do nothing returning true into name_filled;
  end if;
  if v_url is not null then
    -- Re-read the effective URL after any concurrent writer of the same booth finishes.
    if v_joined is null then
      perform 1 from public.event_booths where id=v_booth.id for no key update;
    else
      perform 1 from private.task_joined_booths where (team_id,event_id,id)=(v_link.team_id,v_link.event_id,v_joined) for no key update;
    end if;
  end if;
  if v_url is not null and nullif(btrim(private.booth_group_info_url(v_link.team_id,v_link.event_id,coalesce(v_joined,v_booth.id))),'') is null then
    if v_joined is null then
      update public.event_booths set info_url=v_url,info_url_cleared=false where id=v_booth.id;
    else
      update private.task_joined_booths set info_url=v_url,info_url_cleared=false
        where (team_id,event_id,id)=(v_link.team_id,v_link.event_id,v_joined);
    end if;
    url_filled:=found;
  end if;
  if jsonb_array_length(v_images)>0 then
    if v_joined is null then
      select n.image_paths into v_existing_paths from private.booth_task_notes n
        where (n.team_id,n.event_id,n.event_booth_id)=(v_link.team_id,v_link.event_id,v_booth.id) for update;
    else
      select j.image_paths into strict v_existing_paths from private.task_joined_booths j
        where (j.team_id,j.event_id,j.id)=(v_link.team_id,v_link.event_id,v_joined) for update;
    end if;
    if jsonb_array_length(private.activity_booth_catalog_images(v_link.team_id,v_link.event_id,v_booth.id,v_joined,v_existing_paths))=0 then
      if v_joined is null then
        insert into private.booth_task_notes as n(team_id,event_id,event_booth_id,note,image_paths,version)
          values(v_link.team_id,v_link.event_id,v_booth.id,'',v_images,1)
          on conflict(team_id,event_id,event_booth_id) do update set image_paths=excluded.image_paths,version=n.version+1
            where jsonb_array_length(private.activity_booth_catalog_images(n.team_id,n.event_id,n.event_booth_id,null,n.image_paths))=0;
      else
        update private.task_joined_booths set image_paths=v_images,version=coalesce(version,0)+1
          where (team_id,event_id,id)=(v_link.team_id,v_link.event_id,v_joined);
      end if;
      if found then image_count:=jsonb_array_length(v_images); end if;
    end if;
  end if;
  return jsonb_build_object('boothId',v_booth.id,'joinedBoothId',v_other,'boothNameFilled',coalesce(name_filled,false),
    'boothInfoUrlFilled',url_filled,'catalogImagesFilled',image_count>0,'catalogImageCount',image_count);
end $$;

-- A skipped fill produces neither a revision nor an audit event.
create function private.customer_portal_metadata_changes(p_fill jsonb,p_day date) returns jsonb
language sql immutable security invoker set search_path = '' as $$
  select case when (p_fill->>'boothNameFilled')::boolean or (p_fill->>'boothInfoUrlFilled')::boolean
    or (p_fill->>'catalogImagesFilled')::boolean then jsonb_build_array(jsonb_build_object(
    'entity','event_booth','entityId',p_fill->'boothId','joinedBoothId',p_fill->'joinedBoothId','action','upsert','eventDay',p_day))
    else '[]'::jsonb end;
$$;

create function public.customer_portal_fill_booth_metadata(p_token text,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  l private.customer_portal_links:=private.customer_portal_resolve(p_token,true);
  hash text:=private.customer_portal_payload_hash(p_command);
  cmd constant text:='customer_portal_fill_booth_metadata';
  result jsonb:=private.customer_portal_replay('portal:'||l.id,p_operation_id,cmd,hash);
  reason text; policy jsonb; b public.event_booths; other uuid; joined uuid; changes jsonb; day date; revision bigint;
begin
  if result is not null then return result; end if;
  reason:=private.customer_portal_link_write_lock_reason(l);
  if reason is not null then
    raise exception using errcode='23514', message=case reason
      when 'cutoff_locked' then 'This share link is cutoff locked.'
      when 'realtime_import_disabled' then 'Realtime import is disabled while the event is active.'
      when 'event_closed' then 'This activity is closed.'
      when 'event_finalized' then 'This activity has been finalized.'
      else format('Activity write lock: %s.',reason) end;
  end if;
  policy:=private.customer_portal_effective_field_policy(l);
  if not coalesce((policy->>'allowAdd')::boolean,true) then
    raise exception 'Adding new demands is disabled for this share link.' using errcode='23514';
  end if;
  if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072
    or p_command-array['boothId','joinedBoothId','boothName','boothInfoUrl','catalogImages']<>'{}'::jsonb
    or not (p_command ? 'boothId' and p_command ?| array['boothName','boothInfoUrl','catalogImages']) then
    raise exception 'Provide a booth and its metadata.' using errcode='22023';
  end if;
  if p_command->>'joinedBoothId' is not null then other:=private.customer_portal_uuid(p_command->'joinedBoothId'); end if;
  b:=private.customer_portal_metadata_target(l,private.customer_portal_uuid(p_command->'boothId'),other);
  if other is not null then
    select j.id into joined from private.task_joined_booths j
      where (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)=(l.team_id,l.event_id,b.id,other);
  end if;
  select event_day into strict day from public.event_maps where id=b.event_map_id;
  result:=private.customer_portal_apply_booth_metadata_fill(l,b,other,joined,policy,p_command,true);
  changes:=private.customer_portal_metadata_changes(result,day);
  if changes<>'[]'::jsonb then
    return private.customer_portal_finish(l,p_operation_id,gen_random_uuid(),cmd,'booth_metadata_filled',hash,changes,result);
  end if;
  select last_revision into strict revision from public.events where (team_id,id)=(l.team_id,l.event_id);
  result:=result||jsonb_build_object('revision',revision::text);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values('portal:'||l.id,p_operation_id,cmd,hash,result);
  return result;
end $$;

create or replace function private.customer_portal_finish(v_link private.customer_portal_links,p_op uuid,p_event_op uuid,
  p_command text,p_kind text,p_hash text,p_changes jsonb,p_result jsonb) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare v_revision bigint; v_customer_name text; v_changes jsonb; v_response jsonb;
begin
  select display_name into strict v_customer_name from private.demand_customers where (team_id,id)=(v_link.team_id,v_link.customer_id);
  select jsonb_agg(item||jsonb_build_object('actorKind','customer_portal','customerName',v_customer_name) order by ordinality)
    into v_changes from jsonb_array_elements(p_changes) with ordinality c(item,ordinality);
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(v_link.team_id,v_link.event_id,p_event_op,p_command,v_changes) returning revision into v_revision;
  v_response:=p_result||jsonb_build_object('revision',v_revision::text);
  if jsonb_typeof(v_response->'boothMetadata')='object' then
    v_response:=jsonb_set(v_response,'{boothMetadata,revision}',to_jsonb(v_revision::text),true);
  end if;
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(v_link.team_id,v_link.event_id,p_event_op,v_link.created_by,p_command,p_hash,'accepted',v_revision,v_response);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values('portal:'||v_link.id,p_op,p_command,p_hash,v_response);
  perform private.customer_portal_audit(v_link,p_kind,null,v_response);
  update private.customer_portal_links set last_edited_at=clock_timestamp() where id=v_link.id;
  return v_response;
end $$;

create or replace function public.customer_portal_add_demand(p_token text,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,true);
  v_hash text:=private.customer_portal_payload_hash(p_command);
  v_result jsonb:=private.customer_portal_replay('portal:'||v_link.id,p_operation_id,'customer_portal_add',v_hash);
  v_event_op_id uuid:=gen_random_uuid();
  v_booth public.event_booths; v_day date; v_booth_id uuid; v_other uuid; v_joined uuid;
  v_item jsonb; v_name text; v_note text; v_priority text; v_allowed jsonb; v_policy jsonb; v_field text; v_write_lock text;
  v_metadata jsonb;
  v_request uuid; v_task_id uuid; v_ids uuid[]:='{}'; v_changes jsonb:='[]';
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
  if not found then raise exception 'Choose a booth from the current activity map.' using errcode='40001'; end if;
  select event_day into strict v_day from public.event_maps where id=v_booth.event_map_id;
  if not private.task_entry_day_open(v_link.team_id,v_link.event_id,v_day) then
    raise exception 'This activity day no longer accepts requests.' using errcode='23514';
  end if;
  if p_command ? 'joinedBoothId' and p_command->'joinedBoothId'<>'null'::jsonb then
    v_other:=private.customer_portal_uuid(p_command->'joinedBoothId');
    if not exists(select from public.event_booths b join public.event_maps m on m.id=b.event_map_id
      where (b.team_id,b.event_id,b.event_map_id,b.id)=(v_link.team_id,v_link.event_id,v_booth.event_map_id,v_other)
        and private.task_entry_current_booth(b,m)) then
      raise exception 'Choose a booth from the current activity map.' using errcode='40001';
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
end $$;

create or replace function private.customer_portal_catalog_with_prices(p_team uuid,p_event uuid,p_days jsonb,p_include_prices boolean) returns jsonb
language sql stable security invoker set search_path='' as $$
  with locations as (
    select event_day,hall_id from private.event_map_halls where (team_id,event_id)=(p_team,p_event)
    union select event_day,hall_id from public.event_maps where (team_id,event_id)=(p_team,p_event)
  ), occupied as materialized (
    select distinct booth_group_id from private.field_task_locations where (team_id,event_id)=(p_team,p_event) and archived_at is null
  ), booth_products as materialized (
    select booth_group_id,items from private.event_booth_existing_products(p_team,p_event,p_include_prices,false)
  ), halls as (
    select h.id,h.name,v.name venue,l.event_day,m.id map_id,
      case when m.id is not null then jsonb_strip_nulls(jsonb_build_object('format',m.template_snapshot#>'{rules,format}',
        'numberWidth',m.template_snapshot#>'{rules,numberWidth}','splitNumbering',m.template_snapshot#>'{rules,splitNumbering}')) end numbering,
      coalesce(booths.items,'[]'::jsonb) booths,
      booths.items is not null and private.task_entry_day_open(p_team,p_event,l.event_day) can_add
    from locations l join public.halls h on (h.team_id,h.id)=(p_team,l.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(p_team,h.venue_id) and v.archived_at is null
    left join public.event_maps m on (m.team_id,m.event_id,m.hall_id)=(p_team,p_event,h.id) and m.event_day is not distinct from l.event_day
    left join lateral (
      select jsonb_agg(jsonb_build_object('id',b.id,'code',b.normalized_booth_code,'prefix',u->>'prefix','number',u->'number',
        'suffix',b.unit_suffix,'cellId',b.cell_key,'hasIndependentTasks',exists(select from occupied where booth_group_id=b.id),
        'hasCatalogImages',jsonb_array_length(private.activity_booth_catalog_images(p_team,p_event,b.id,null,n.image_paths))>0,
        'existingProducts',coalesce(single_products.items,'[]'::jsonb),
        'boothName',c.booth_name,'boothInfoUrl',private.booth_group_info_url(p_team,p_event,b.id))
        || case when j.id is null then '{}'::jsonb else jsonb_build_object('joinedBooth',jsonb_build_object(
          'id',j.id,'code',private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,z.normalized_booth_code,z.unit_suffix),
          'boothIds',array[a.id,z.id],'boothCodes',array[a.normalized_booth_code,z.normalized_booth_code],
          'hasCatalogImages',jsonb_array_length(private.activity_booth_catalog_images(p_team,p_event,j.booth_a_id,j.id,j.image_paths))>0,
          'existingProducts',coalesce(joined_products.items,'[]'::jsonb),
          'hasTasks',exists(select from occupied where booth_group_id=j.id),'boothName',jc.booth_name,
          'boothInfoUrl',private.booth_group_info_url(p_team,p_event,j.id))) end
        order by u->>'prefix',(u->>'number')::bigint,b.unit_suffix,b.id) items
      from jsonb_array_elements(m.template_snapshot->'units') u
      join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team,p_event,m.id)
        and (b.cell_key,b.unit_suffix,b.normalized_booth_code)=(u->>'cellId',u->>'suffix',u->>'code')
      left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(p_team,p_event,b.id)
      left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=(p_team,p_event,b.id) and c.joined_booth_id is null
      left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id)=(p_team,p_event,m.id) and b.id in (j.booth_a_id,j.booth_b_id)
      left join booth_products single_products on single_products.booth_group_id=b.id
      left join booth_products joined_products on joined_products.booth_group_id=j.id
      left join public.event_booths a on a.id=j.booth_a_id left join public.event_booths z on z.id=j.booth_b_id
      left join private.activity_booth_circles jc on (jc.team_id,jc.event_id,jc.joined_booth_id)=(p_team,p_event,j.id)
    ) booths on true
  )
  select jsonb_build_object('days',p_days,'canAdd',coalesce(bool_or(can_add),false),'halls',coalesce(jsonb_agg(
    jsonb_build_object('id',id,'day',event_day,'name',name,'venueName',venue,'mapId',map_id,'canAdd',can_add,'booths',booths)
    || case when numbering is null then '{}'::jsonb else jsonb_build_object('numbering',numbering) end
    order by event_day,venue,name,id),'[]'::jsonb)) from halls;
$$;

revoke all on function
  private.tweet_ai_valid_models(text[]),
  private.tweet_ai_canonical_models(text[]),
  private.customer_portal_valid_field_policy(jsonb),
  private.tweet_ai_access(text,uuid,uuid,uuid,text,boolean),
  private.tweet_ai_rate_usage(uuid,uuid,timestamptz),
  private.tweet_ai_reclaim_stale_reservations(uuid),
  private.tweet_ai_month_usage(private.team_ai_quotas,timestamptz),
  private.customer_portal_demand_image_in_use(uuid,uuid,text),
  private.customer_portal_validate_demand_images(jsonb,private.customer_portal_links,public.booth_tasks),
  private.customer_portal_metadata_target(private.customer_portal_links,uuid,uuid),
  private.customer_portal_check_catalog_upload_scope(private.customer_portal_links,text,uuid,uuid,boolean),
  private.customer_portal_check_upload_scope(private.customer_portal_links,text,text,uuid,uuid,boolean),
  private.customer_portal_reserve_image_upload(private.customer_portal_links,text,text,integer,uuid,uuid,uuid),
  private.customer_portal_apply_booth_metadata_fill(private.customer_portal_links,public.event_booths,uuid,uuid,jsonb,jsonb,boolean),
  private.customer_portal_metadata_changes(jsonb,date),
  private.customer_portal_finish(private.customer_portal_links,uuid,uuid,text,text,text,jsonb,jsonb),
  private.customer_portal_catalog_with_prices(uuid,uuid,jsonb,boolean)
  from public, anon, authenticated, service_role;

revoke all on function
  private.field_demand_image_allowed(text,boolean)
  from public, anon, authenticated, service_role;

grant execute on function
  private.field_demand_image_allowed(text,boolean)
  to authenticated;

revoke all on function
  public.tweet_ai_upsert_team_quota(uuid,boolean,text[],boolean,integer),
  public.tweet_ai_resolve_context(text,uuid,uuid,uuid,text),
  public.tweet_ai_get_scrape_cache(text),
  public.tweet_ai_put_scrape_cache(text,text,jsonb,integer),
  public.tweet_ai_get_parse_cache(uuid,uuid,text,text,boolean,boolean,boolean,text),
  public.tweet_ai_reserve_quota(text,uuid,uuid,uuid,text,text,boolean),
  public.tweet_ai_finalize_quota(uuid,text,boolean,boolean,jsonb,integer,text),
  public.tweet_ai_refund_quota(uuid),
  public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid),
  public.customer_portal_finalize_demand_image_upload(text,uuid),
  public.customer_portal_authorize_demand_image_reads(text,jsonb),
  public.customer_portal_prepare_demand_image_upload(text,text,text,integer,uuid,uuid),
  public.portal_catalog_image_prepare_upload(text,text,integer,uuid,uuid)
  from public, anon, authenticated, service_role;

grant execute on function
  public.tweet_ai_upsert_team_quota(uuid,boolean,text[],boolean,integer),
  public.tweet_ai_resolve_context(text,uuid,uuid,uuid,text),
  public.tweet_ai_get_scrape_cache(text),
  public.tweet_ai_put_scrape_cache(text,text,jsonb,integer),
  public.tweet_ai_get_parse_cache(uuid,uuid,text,text,boolean,boolean,boolean,text),
  public.tweet_ai_reserve_quota(text,uuid,uuid,uuid,text,text,boolean),
  public.tweet_ai_finalize_quota(uuid,text,boolean,boolean,jsonb,integer,text),
  public.tweet_ai_refund_quota(uuid),
  public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid),
  public.customer_portal_finalize_demand_image_upload(text,uuid),
  public.customer_portal_authorize_demand_image_reads(text,jsonb),
  public.customer_portal_prepare_demand_image_upload(text,text,text,integer,uuid,uuid),
  public.portal_catalog_image_prepare_upload(text,text,integer,uuid,uuid)
  to service_role;

revoke all on function
  public.customer_portal_fill_booth_metadata(text,uuid,jsonb),
  public.customer_portal_add_demand(text,uuid,jsonb)
  from public, anon, authenticated, service_role;

grant execute on function
  public.customer_portal_fill_booth_metadata(text,uuid,jsonb),
  public.customer_portal_add_demand(text,uuid,jsonb)
  to anon, authenticated;

notify pgrst, 'reload schema';
commit;
