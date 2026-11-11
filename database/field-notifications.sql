-- Private opt-in subscriptions and durable delivery leases for activity Web Push.
-- Apply after field-operations, field-presence, field-deferrals and field-chat.
begin;

create table private.field_push_config (
  singleton boolean primary key default true check (singleton),
  public_key text not null
);
create table private.field_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth_secret text not null,
  enrolled_at timestamptz not null default now()
);
create index field_push_subscription_user on private.field_push_subscriptions(user_id);
create table private.field_push_deliveries (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references private.field_push_subscriptions(id) on delete cascade,
  kind text not null check(kind in ('deferral','chat')),
  team_id uuid not null,
  event_id uuid not null,
  subject_id uuid not null,
  occurrence text not null,
  attempts integer not null default 1 check(attempts>0),
  lease_id uuid,
  lease_until timestamptz,
  retry_at timestamptz not null default now(),
  finished_at timestamptz,
  unique(subscription_id,kind,team_id,event_id,subject_id,occurrence)
);
alter table private.field_push_config enable row level security;
alter table private.field_push_subscriptions enable row level security;
alter table private.field_push_deliveries enable row level security;
revoke all on private.field_push_config,private.field_push_subscriptions,private.field_push_deliveries from public,anon,authenticated,service_role;

-- Only known provider hosts may receive requests from the privileged worker.
create function private.valid_field_push_endpoint(p_value text) returns boolean
language sql immutable security invoker set search_path='' as $$
  select p_value is not null and length(p_value) between 20 and 2048 and
    p_value collate "C" ~ '^https://(fcm[.]googleapis[.]com|android[.]googleapis[.]com|[a-z0-9-]+[.]push[.]apple[.]com|updates[.]push[.]services[.]mozilla[.]com|push[.]services[.]mozilla[.]com|[a-z0-9-]+[.]notify[.]windows[.]com)/[!-~]+$'
    and position('#' in p_value)=0 and position(chr(92) in p_value)=0;
$$;

create function private.field_push_browser(p_expected_user_id uuid,p_action text,p_subscription jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_endpoint text := p_subscription->>'endpoint';
  v_dh text := p_subscription->>'p256dh';
  v_auth text := p_subscription->>'auth';
  v_key text;
  v_existing private.field_push_subscriptions%rowtype;
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception 'The account changed.' using errcode='42501';
  end if;
  select c.public_key into v_key from private.field_push_config c where c.singleton;
  if p_action='enable' then
    if v_key is null or p_subscription->>'applicationServerKey' is distinct from v_key then
      raise exception 'The push key is not available.' using errcode='22023';
    end if;
    if not private.valid_field_push_endpoint(v_endpoint)
      or coalesce(v_dh,'') !~ '^[A-Za-z0-9_-]{87}$'
      or coalesce(v_auth,'') !~ '^[A-Za-z0-9_-]{22}$' then
      raise exception 'This push subscription is not supported.' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(v_endpoint,0));
    select * into v_existing from private.field_push_subscriptions s where s.endpoint=v_endpoint;
    if v_existing.id is not null and (v_existing.p256dh,v_existing.auth_secret) is distinct from (v_dh,v_auth) then
      raise exception 'The push subscription credentials changed.' using errcode='42501';
    end if;
    if v_existing.id is not null and v_existing.user_id<>v_actor then
      -- The same browser can change accounts. Proof of both subscription keys
      -- is required to transfer its endpoint, and old deliveries are removed.
      delete from private.field_push_subscriptions where id=v_existing.id;
      v_existing.id := null;
    end if;
    if v_existing.id is null then
      insert into private.field_push_subscriptions(user_id,endpoint,p256dh,auth_secret)
        values(v_actor,v_endpoint,v_dh,v_auth);
    end if;
  elsif p_action='disable' then
    delete from private.field_push_subscriptions where user_id=v_actor and endpoint=v_endpoint;
  elsif p_action is distinct from 'state' then
    raise exception 'Unsupported push action.' using errcode='22023';
  end if;
  select * into v_existing from private.field_push_subscriptions s where s.user_id=v_actor and s.endpoint=v_endpoint;
  return jsonb_build_object('publicKey',v_key,'subscribed',v_existing.id is not null,'subscriptionId',v_existing.id);
end;
$$;

create function private.field_push_candidates(
  p_subscription_id uuid default null,p_kind text default null,p_team_id uuid default null,
  p_event_id uuid default null,p_subject_id uuid default null
) returns table (
  subscription_id uuid,kind text,team_id uuid,event_id uuid,subject_id uuid,occurrence text,
  map_id uuid,task_id uuid,title text,body text,due_at timestamptz
) language sql stable security invoker set search_path='' as $$
  with eligible_subscribers as (
    select s.id,s.user_id,s.enrolled_at from private.field_push_subscriptions s
    where p_subscription_id is null or s.id=p_subscription_id
  )
  select s.id,'deferral'::text,d.team_id,d.event_id,d.task_id,
    extract(epoch from d.due_at)::text||':'||d.lead_minutes::text,
    b.event_map_id,d.task_id,'StallRun · 滞后提醒'::text,
    replace(replace(replace(d.message_template,'{booth}',b.normalized_booth_code),
      '{time}',to_char(d.due_at at time zone 'Asia/Tokyo','HH24:MI')),'{lead}',d.lead_minutes::text),
    d.due_at - make_interval(mins=>d.lead_minutes)
  from public.field_deferrals d
  join public.events e on (e.team_id,e.id)=(d.team_id,d.event_id)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
  join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join eligible_subscribers s on s.enrolled_at<=d.due_at
  where (p_kind is null or p_kind='deferral')
    and (p_team_id is null or d.team_id=p_team_id) and (p_event_id is null or d.event_id=p_event_id)
    and (p_subject_id is null or d.task_id=p_subject_id)
    and d.removed_at is null and e.status<>'archived'
    and statement_timestamp()>=d.due_at - make_interval(mins=>d.lead_minutes)
    and statement_timestamp()<=greatest(d.due_at,e.ends_at+interval '1 hour')+interval '1 hour'
    and private.member_access(d.team_id,d.event_id,s.user_id)->>'canRead'='true'
    and case d.audience_kind
      when 'self' then d.recipient_id=s.user_id
      when 'venue' then s.user_id=any(private.field_venue_members(d.team_id,d.event_id,d.audience_venue_id))
      else (d.audience_kind='all' or d.audience_user_id=s.user_id) and exists(
        select 1 from public.event_members em where (em.team_id,em.event_id,em.user_id)=(d.team_id,d.event_id,s.user_id)
          and em.status='active'
      )
    end
  union all
  select s.id,'chat'::text,m.team_id,m.event_id,m.id,''::text,
    coalesce(b.event_map_id,first_map.id),null::uuid,
    case when m.kind='rescue' then 'StallRun · 活动救援呼叫' else 'StallRun · 聊天提及' end,
    case when m.kind='rescue' then '有人在活动聊天发出了救援呼叫。' else '你在活动聊天中被提及。' end,
    m.created_at
  from public.events e
  join lateral (
    select recent.* from public.field_chat_messages recent where (recent.team_id,recent.event_id)=(e.team_id,e.id)
    order by recent.sequence desc limit 50
  ) m on true
  join lateral (
    select em.id from public.event_maps em where (em.team_id,em.event_id)=(e.team_id,e.id)
    order by em.created_at,em.id limit 1
  ) first_map on true
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(m.team_id,m.event_id,m.task_id)
  left join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
  join eligible_subscribers s on s.enrolled_at<=m.created_at and s.user_id<>m.author_id
  where (p_kind is null or p_kind='chat')
    and (p_team_id is null or m.team_id=p_team_id) and (p_event_id is null or m.event_id=p_event_id)
    and (p_subject_id is null or m.id=p_subject_id)
    and e.status not in ('closed','archived')
    and private.member_access(m.team_id,m.event_id,s.user_id)->>'canRead'='true'
    and (exists(select 1 from private.field_chat_mentions n
      where (n.team_id,n.event_id,n.message_id,n.user_id)=(m.team_id,m.event_id,m.id,s.user_id))
      or s.user_id=any(private.field_venue_members(m.team_id,m.event_id,m.mention_venue_id)));
$$;

create function private.require_field_push_worker(p_token text) returns void
language plpgsql stable security invoker set search_path='' as $$
begin
  if p_token is null or length(p_token)<>64 or not exists(
    select 1 from vault.decrypted_secrets
    where name='stallrun_field_push_worker' and decrypted_secret=p_token
  ) then raise exception 'Worker authorization failed.' using errcode='42501'; end if;
end;
$$;

create function private.claim_field_push_jobs(p_token text,p_public_key text,p_private_key text)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_public text;
  v_private text;
  v_jobs jsonb;
begin
  perform private.require_field_push_worker(p_token);
  select public_key into v_public from private.field_push_config where singleton;
  if v_public is null then
    perform pg_advisory_xact_lock(hashtextextended('stallrun-field-push-vapid',0));
    select public_key into v_public from private.field_push_config where singleton;
    if v_public is null then
      if coalesce(p_public_key,'') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_private_key,'') !~ '^[A-Za-z0-9_-]{43}$' then
        raise exception 'Invalid VAPID key.' using errcode='22023';
      end if;
      perform vault.create_secret(p_private_key,'stallrun_field_push_vapid_private');
      insert into private.field_push_config(public_key) values(p_public_key);
      v_public := p_public_key;
    end if;
  end if;
  select decrypted_secret into strict v_private from vault.decrypted_secrets where name='stallrun_field_push_vapid_private';

  with next_jobs as (
    select c.subscription_id,c.kind,c.team_id,c.event_id,c.subject_id,c.occurrence
    from private.field_push_candidates() c
    left join private.field_push_deliveries d using(subscription_id,kind,team_id,event_id,subject_id,occurrence)
    where d.id is null or (d.finished_at is null and coalesce(d.lease_until,d.retry_at)<=now())
    order by c.due_at,c.subscription_id,c.subject_id
    limit 24
  ), leased as (
    insert into private.field_push_deliveries(subscription_id,kind,team_id,event_id,subject_id,occurrence,lease_id,lease_until)
    select subscription_id,kind,team_id,event_id,subject_id,occurrence,gen_random_uuid(),now()+interval '2 minutes' from next_jobs
    on conflict(subscription_id,kind,team_id,event_id,subject_id,occurrence) do update
      set lease_id=excluded.lease_id,lease_until=excluded.lease_until,attempts=field_push_deliveries.attempts+1
      where field_push_deliveries.finished_at is null and coalesce(field_push_deliveries.lease_until,field_push_deliveries.retry_at)<=now()
    returning id,lease_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'leaseId',lease_id)),'[]'::jsonb) into v_jobs from leased;
  return jsonb_build_object('publicKey',v_public,'privateKey',v_private,'jobs',v_jobs);
end;
$$;

create function private.prepare_field_push_job(p_token text,p_job_id uuid,p_lease_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_delivery jsonb;
begin
  perform private.require_field_push_worker(p_token);
  select jsonb_build_object(
    'endpoint',s.endpoint,'p256dh',s.p256dh,'auth',s.auth_secret,'userId',s.user_id,'subscriptionId',s.id,
    'teamId',c.team_id,'eventId',c.event_id,'mapId',c.map_id,'taskId',c.task_id,
    'kind',c.kind,'title',c.title,'body',c.body
  ) into v_delivery
  from private.field_push_deliveries d
  join private.field_push_subscriptions s on s.id=d.subscription_id
  join lateral private.field_push_candidates(d.subscription_id,d.kind,d.team_id,d.event_id,d.subject_id) c
    on c.occurrence=d.occurrence
  where d.id=p_job_id and d.lease_id=p_lease_id and d.lease_until>now() and d.finished_at is null;
  return v_delivery;
end;
$$;

create function private.finish_field_push_job(p_token text,p_job_id uuid,p_lease_id uuid,p_result text)
returns void language plpgsql volatile security definer set search_path='' as $$
declare v_job private.field_push_deliveries%rowtype;
begin
  perform private.require_field_push_worker(p_token);
  if p_result not in ('sent','retry','skip','expired','invalid') or p_result is null then
    raise exception 'Invalid delivery result.' using errcode='22023';
  end if;
  select * into v_job from private.field_push_deliveries
    where id=p_job_id and lease_id=p_lease_id and finished_at is null for update;
  if not found then return; end if;
  if p_result='expired' then
    delete from private.field_push_subscriptions where id=v_job.subscription_id;
  elsif p_result='skip' then
    -- Membership, venue or schedule changed after claim. Keep the occurrence
    -- available if the recipient later becomes eligible again.
    update private.field_push_deliveries set lease_id=null,lease_until=null,retry_at=now()+interval '20 seconds',
      attempts=greatest(1,attempts-1) where id=v_job.id;
  elsif p_result='retry' and v_job.attempts<8 then
    update private.field_push_deliveries set lease_id=null,lease_until=null,
      retry_at=now()+make_interval(secs=>least(1200,20*power(2,v_job.attempts-1))) where id=v_job.id;
  else
    update private.field_push_deliveries set lease_id=null,lease_until=null,finished_at=now() where id=v_job.id;
  end if;
end;
$$;

create function public.field_push_browser(p_expected_user_id uuid,p_action text,p_subscription jsonb default null)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.field_push_browser(p_expected_user_id,p_action,p_subscription);
$$;
create function public.claim_field_push_jobs(p_token text,p_public_key text,p_private_key text)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.claim_field_push_jobs(p_token,p_public_key,p_private_key);
$$;
create function public.prepare_field_push_job(p_token text,p_job_id uuid,p_lease_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.prepare_field_push_job(p_token,p_job_id,p_lease_id);
$$;
create function public.finish_field_push_job(p_token text,p_job_id uuid,p_lease_id uuid,p_result text)
returns void language sql volatile security invoker set search_path='' as $$
  select private.finish_field_push_job(p_token,p_job_id,p_lease_id,p_result);
$$;

revoke all on function private.valid_field_push_endpoint(text),
  private.field_push_browser(uuid,text,jsonb),public.field_push_browser(uuid,text,jsonb),
  private.field_push_candidates(uuid,text,uuid,uuid,uuid),private.require_field_push_worker(text),
  private.claim_field_push_jobs(text,text,text),public.claim_field_push_jobs(text,text,text),
  private.prepare_field_push_job(text,uuid,uuid),public.prepare_field_push_job(text,uuid,uuid),
  private.finish_field_push_job(text,uuid,uuid,text),public.finish_field_push_job(text,uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function private.field_push_browser(uuid,text,jsonb),public.field_push_browser(uuid,text,jsonb) to authenticated;
grant execute on function private.claim_field_push_jobs(text,text,text),public.claim_field_push_jobs(text,text,text),
  private.prepare_field_push_job(text,uuid,uuid),public.prepare_field_push_job(text,uuid,uuid),
  private.finish_field_push_job(text,uuid,uuid,text),public.finish_field_push_job(text,uuid,uuid,text) to service_role;

notify pgrst,'reload schema';
commit;
