-- Stage 8E. Bearer capabilities are scoped to one customer in one event.
begin;

create table private.customer_portal_secret (
  singleton boolean primary key default true check (singleton),
  pepper text not null check (length(pepper) >= 64)
);

create table private.customer_portal_links (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  event_id uuid not null,
  customer_id uuid not null,
  access_mode text not null check (access_mode in ('read_only','editable')),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_hint text not null check (token_hint ~ '^[0-9a-f]{4}$'),
  expires_at timestamptz check (expires_at is null or isfinite(expires_at)),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  last_accessed_at timestamptz,
  last_edited_at timestamptz,
  revision integer not null default 1 check (revision > 0),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,customer_id) references private.demand_customers(team_id,id),
  foreign key (team_id,created_by) references public.team_members(team_id,user_id),
  check ((revoked_at is null) = (revoked_by is null))
);
create unique index customer_portal_links_one_active on private.customer_portal_links(team_id,event_id,customer_id)
  where revoked_at is null;

create table private.customer_portal_events (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null, event_id uuid not null,
  link_id uuid not null references private.customer_portal_links(id),
  customer_id uuid not null,
  event_kind text not null check (event_kind in ('link_created','link_rotated','link_updated','link_revoked',
    'portal_accessed','demand_added','demand_edited','demand_removed')),
  actor_kind text not null check (actor_kind in ('manager','customer_portal')),
  actor_user_id uuid references auth.users(id),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details)='object'),
  occurred_at timestamptz not null default now(),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,customer_id) references private.demand_customers(team_id,id),
  check ((actor_kind='manager') = (actor_user_id is not null))
);
create index customer_portal_events_recent on private.customer_portal_events(team_id,event_id,occurred_at desc);
create index customer_portal_accesses on private.customer_portal_events(link_id,occurred_at desc)
  where event_kind='portal_accessed';

create table private.customer_portal_receipts (
  scope_key text not null, operation_id uuid not null, command_type text not null,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  response jsonb not null check (jsonb_typeof(response)='object'),
  created_at timestamptz not null default now(),
  primary key (scope_key,operation_id)
);

alter table private.customer_portal_secret enable row level security;
revoke all on private.customer_portal_secret from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_secret for all to anon, authenticated using (false) with check (false);
alter table private.customer_portal_links enable row level security;
revoke all on private.customer_portal_links from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_links for all to anon, authenticated using (false) with check (false);
alter table private.customer_portal_events enable row level security;
revoke all on private.customer_portal_events from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_events for all to anon, authenticated using (false) with check (false);
alter table private.customer_portal_receipts enable row level security;
revoke all on private.customer_portal_receipts from public, anon, authenticated, service_role;
create policy deny_clients on private.customer_portal_receipts for all to anon, authenticated using (false) with check (false);
create trigger customer_portal_events_immutable before update or delete on private.customer_portal_events
  for each row execute function private.reject_mutation();
create trigger customer_portal_receipts_immutable before update or delete on private.customer_portal_receipts
  for each row execute function private.reject_mutation();

create function private.customer_portal_random() returns text
language plpgsql volatile set search_path='' as $$
declare v_schema name; v_random text;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  execute format('select encode(%I.gen_random_bytes(32),''hex'')',v_schema) into v_random;
  return v_random;
end $$;
insert into private.customer_portal_secret(pepper) values(private.customer_portal_random());

create function private.customer_portal_digest(p_token text) returns text
language plpgsql stable strict set search_path='' as $$
declare v_schema name; v_pepper text; v_digest text;
begin
  select n.nspname into strict v_schema from pg_catalog.pg_extension e
    join pg_catalog.pg_namespace n on n.oid=e.extnamespace where e.extname='pgcrypto';
  select pepper into strict v_pepper from private.customer_portal_secret where singleton;
  execute format('select encode(%I.hmac($1,$2,''sha256''),''hex'')',v_schema) into v_digest using p_token,v_pepper;
  return v_digest;
end $$;

-- Snapshots read the capability directly. Writers recheck it under the event-then-link
-- lock order shared with membership, settlement, task and link-management commands.
create function private.customer_portal_resolve(p_token text,p_write boolean) returns private.customer_portal_links
language plpgsql volatile set search_path='' as $$
declare v_link private.customer_portal_links; v_hash text;
begin
  if length(p_token)=64 and p_token collate "C" ~ '^[0-9a-f]{64}$' then
    v_hash:=private.customer_portal_digest(p_token);
    if p_write then
      perform 1 from public.events e join private.customer_portal_links l on (e.team_id,e.id)=(l.team_id,l.event_id)
        where l.token_hash=v_hash and l.revoked_at is null and (l.expires_at is null or l.expires_at>clock_timestamp())
        for update of e;
      if found then
        select * into v_link from private.customer_portal_links l where l.token_hash=v_hash and l.revoked_at is null
          and (l.expires_at is null or l.expires_at>clock_timestamp()) for update;
      end if;
    else
      select * into v_link from private.customer_portal_links l where l.token_hash=v_hash and l.revoked_at is null
        and (l.expires_at is null or l.expires_at>clock_timestamp());
    end if;
  end if;
  if v_link.id is null then
    raise exception 'This share link is invalid, expired, or has been revoked.' using errcode='42501';
  end if;
  if p_write and v_link.access_mode<>'editable' then
    raise exception 'This share link is read-only.' using errcode='42501';
  end if;
  return v_link;
end $$;

create function private.customer_portal_manager(p_team uuid,p_event uuid) returns uuid
language plpgsql volatile set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  perform private.lock_member_scope(p_team,p_event,array[v_actor]);
  if private.can_manage_event(p_team,p_event) is not true then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  return v_actor;
end $$;

create function private.customer_portal_audit(p_link private.customer_portal_links,p_kind text,p_actor uuid,p_details jsonb)
returns void language sql volatile set search_path='' as $$
  insert into private.customer_portal_events(team_id,event_id,link_id,customer_id,event_kind,actor_kind,actor_user_id,details,occurred_at)
    values(p_link.team_id,p_link.event_id,p_link.id,p_link.customer_id,p_kind,
      case when p_actor is null then 'customer_portal' else 'manager' end,p_actor,p_details,clock_timestamp());
$$;

create function private.customer_portal_payload_hash(p_payload jsonb) returns text language sql immutable set search_path='' as $$
  select encode(sha256(convert_to(p_payload::text,'UTF8')),'hex');
$$;

create function private.customer_portal_replay(p_scope text,p_op uuid,p_type text,p_hash text) returns jsonb
language plpgsql volatile set search_path='' as $$
declare v_receipt private.customer_portal_receipts;
begin
  if p_op is null then raise exception 'An operation ID is required.' using errcode='22023'; end if;
  select * into v_receipt from private.customer_portal_receipts where (scope_key,operation_id)=(p_scope,p_op);
  if found and (v_receipt.command_type,v_receipt.payload_hash) is distinct from (p_type,p_hash) then
    raise exception 'This operation identifier has already been used.' using errcode='23505';
  end if;
  return v_receipt.response;
end $$;

create function private.customer_portal_link_summary(l private.customer_portal_links) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_build_object('linkId',l.id,'customerId',l.customer_id,'customerName',c.display_name,'accessMode',l.access_mode,
    'status',case when l.revoked_at is not null then 'revoked' when l.expires_at<=clock_timestamp() then 'expired' else 'active' end,
    'tokenHint',l.token_hint,'expiresAt',l.expires_at,'revokedAt',l.revoked_at,'createdAt',l.created_at,'updatedAt',l.updated_at,
    'lastAccessedAt',l.last_accessed_at,'lastEditedAt',l.last_edited_at,'revision',l.revision)
  from private.demand_customers c where (c.team_id,c.id)=(l.team_id,l.customer_id);
$$;

create function private.customer_portal_task_lock_reason(p_team_id uuid,p_event_id uuid,p_task public.booth_tasks,p_day date)
returns text language sql stable set search_path='' as $$
  select case
    when exists(select from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived')) then 'event_closed'
    when exists(select from public.settlement_versions where (team_id,event_id)=(p_team_id,p_event_id) and status='finalized') then 'event_finalized'
    when private.field_settlement_day_frozen(p_team_id,p_event_id,p_day) then 'day_frozen'
    when p_task.execution_status='done' then 'task_done'
    when p_task.result_status<>'not_recorded' or exists(select from public.purchase_records
      where (team_id,event_id,task_id)=(p_team_id,p_event_id,p_task.id)) then 'purchase_recorded'
    when p_task.provisional_result is not null then 'provisional_marked'
    when exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts r on r.id=m.receipt_id
      where (r.team_id,r.event_id,m.task_id)=(p_team_id,p_event_id,p_task.id) and m.active) then 'pending_allocation'
    when private.field_settlement_pending_arrival(p_team_id,p_event_id,p_task.id,p_day) then 'settlement_transfer_locked'
  end;
$$;

create function private.list_customer_portal_links(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_team_member boolean;
  v_result jsonb;
begin
  v_team_member:=exists(select from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_actor)
    and m.membership_kind='member' and m.status='active');
  with links as materialized (
    select l.customer_id,l.created_at,l.id,l.revoked_at,private.customer_portal_link_summary(l) summary
    from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team_id,p_event_id)
  ), counts as (
    select r.customer_id,count(*) tasks,count(*) filter (where t.result_status<>'not_recorded' or exists(
      select from public.purchase_records p where (p.team_id,p.event_id,p.task_id)=(t.team_id,t.event_id,t.id))) recorded
    from public.booth_tasks t join private.task_booth_effective_requests r
      on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null group by r.customer_id
  ), recent as (
    select a.*,c.display_name customer_name,case when a.actor_kind='manager' then coalesce(nullif(tm.display_name,''),'成员')
      else '客户自主维护（'||coalesce(nullif(c.display_name,''),'客户')||'）' end actor_name
    from private.customer_portal_events a
    join private.demand_customers c on (c.team_id,c.id)=(a.team_id,a.customer_id)
    left join public.team_members tm on (tm.team_id,tm.user_id)=(a.team_id,a.actor_user_id)
    where (a.team_id,a.event_id)=(p_team_id,p_event_id) order by a.occurred_at desc,a.id limit 50
  )
  -- The five-state portal API presents a still-open legacy settling event as active.
  select jsonb_build_object('eventId',e.id,'eventName',e.name,'eventStatus',case when e.status='settling' then 'active' else e.status end,
    'links',coalesce((select jsonb_agg(summary order by created_at desc,id) from links),'[]'::jsonb),
    'customers',coalesce((select jsonb_agg(jsonb_build_object('customerId',c.id,'customerName',c.display_name,
      'sourceSystem',c.source_system,'taskCount',coalesce(n.tasks,0),'recordedCount',coalesce(n.recorded,0),
      'activeLink',(select summary from links l where l.customer_id=c.id and l.revoked_at is null))
      order by scope.in_event desc,c.display_name,c.id) from private.demand_customers c left join counts n on n.customer_id=c.id
      cross join lateral (select coalesce(n.tasks,0)>0 or exists(select from links l where l.customer_id=c.id) as in_event) scope
      where c.team_id=p_team_id and (v_team_member or scope.in_event)),'[]'::jsonb),
    'recentEvents',coalesce((select jsonb_agg(jsonb_build_object('id',id,'linkId',link_id,'customerId',customer_id,
      'customerName',customer_name,'eventKind',event_kind,'actorKind',actor_kind,'actorName',actor_name,
      'details',details,'occurredAt',occurred_at) order by occurred_at desc,id) from recent),'[]'::jsonb))
    into strict v_result from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  return v_result;
end $$;

create function private.customer_portal_settings(p_mode text,p_expires timestamptz) returns void
language plpgsql volatile set search_path='' as $$
begin
  if p_mode is null or p_mode not in ('editable','read_only') or
    (p_expires is not null and (not isfinite(p_expires) or p_expires<=clock_timestamp())) then
    raise exception 'Choose a valid access mode and future expiry.' using errcode='22023';
  end if;
end $$;

create function private.create_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_customer_id uuid default null,p_customer_name text default null,p_access_mode text default 'read_only',
  p_expires_at timestamptz default null,p_rotate boolean default false,
  p_expected_link_id uuid default null,p_expected_revision integer default null) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team_id,p_event_id);
  v_scope text:='manager:'||v_actor;
  v_name text:=nullif(private.task_entry_customer_name(p_customer_name),'');
  v_duplicate_name constant text:='A customer with this name already exists. Select the customer from the list.';
  v_team_member boolean;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team_id,p_event_id,p_customer_id,p_customer_name,
    p_access_mode,p_expires_at at time zone 'UTC',p_rotate,p_expected_link_id,p_expected_revision));
  v_result jsonb;
  v_customer uuid:=p_customer_id;
  v_existing private.customer_portal_links;
  v_token text;
  v_link private.customer_portal_links;
begin
  v_result:=private.customer_portal_replay(v_scope,p_operation_id,'link_created',v_hash);
  if v_result is not null then return v_result; end if;
  perform private.customer_portal_settings(p_access_mode,p_expires_at);
  if (p_customer_id is null)=(v_name is null) or p_rotate is null then
    raise exception 'Choose one customer or enter one name.' using errcode='22023';
  end if;
  if p_rotate and (p_expected_link_id is null or p_expected_revision is null or p_expected_revision<=0) then
    raise exception 'Choose the current link and revision before rotating.' using errcode='22023';
  elsif not p_rotate and (p_expected_link_id is not null or p_expected_revision is not null) then
    raise exception 'Link expectations apply only to rotation.' using errcode='22023';
  end if;
  v_team_member:=exists(select from public.team_members tm where (tm.team_id,tm.user_id)=(p_team_id,v_actor)
    and tm.membership_kind='member' and tm.status='active');
  if p_customer_id is null then
    v_name:=nullif(private.task_entry_customer_name(private.demand_text(to_jsonb(p_customer_name),1,200,'customer name')),'');
  end if;
  if not v_team_member then
    with event_customers as (
      select q.customer_id from public.booth_tasks t join private.task_booth_effective_requests q
        on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
      where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.archived_at is null
      union
      select l.customer_id from private.customer_portal_links l where (l.team_id,l.event_id)=(p_team_id,p_event_id)
    )
    select c.id into v_customer from event_customers ec join private.demand_customers c on (c.team_id,c.id)=(p_team_id,ec.customer_id)
    where c.id=p_customer_id or (p_customer_id is null and private.task_entry_customer_name(c.display_name)=v_name)
    limit 1;
    if p_customer_id is null then
      if found then raise exception using errcode='23505',message=v_duplicate_name; end if;
      raise exception 'Only team members can create new customer records.' using errcode='42501';
    elsif not found then
      raise exception 'This customer is unavailable.' using errcode='42501';
    end if;
  elsif p_customer_id is null then
    if exists(select from private.demand_customers c where c.team_id=p_team_id
      and private.task_entry_customer_name(c.display_name)=v_name) then
      raise exception using errcode='23505',message=v_duplicate_name;
    end if;
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(p_team_id,'stallrun.task-entry',encode(sha256(convert_to(v_name,'UTF8')),'hex'),v_name)
      on conflict (team_id,source_system,customer_ref) do nothing returning id into v_customer;
    if v_customer is null then raise exception using errcode='23505',message=v_duplicate_name; end if;
  elsif not exists(select from private.demand_customers where (team_id,id)=(p_team_id,p_customer_id)) then
    raise exception 'This customer is unavailable.' using errcode='42501';
  end if;
  select * into v_existing from private.customer_portal_links where (team_id,event_id,customer_id)=(p_team_id,p_event_id,v_customer)
    and revoked_at is null for update;
  if p_rotate then
    if not found or (v_existing.id,v_existing.revision) is distinct from (p_expected_link_id,p_expected_revision) then
      raise exception 'The share link changed. Refresh before rotating.' using errcode='40001';
    end if;
    update private.customer_portal_links set revoked_at=clock_timestamp(),revoked_by=v_actor,updated_at=clock_timestamp(),
      updated_by=v_actor,revision=revision+1 where id=v_existing.id;
  elsif found then
    raise exception 'A link already exists for this customer.' using errcode='23505';
  end if;
  v_token:=private.customer_portal_random();
  insert into private.customer_portal_links(team_id,event_id,customer_id,access_mode,expires_at,token_hash,token_hint,created_by,updated_by)
    values(p_team_id,p_event_id,v_customer,p_access_mode,p_expires_at,private.customer_portal_digest(v_token),right(v_token,4),v_actor,v_actor)
    returning * into v_link;
  perform private.customer_portal_audit(v_link,case when p_rotate then 'link_rotated' else 'link_created' end,v_actor,
    jsonb_strip_nulls(jsonb_build_object('replacedLinkId',v_existing.id,'accessMode',p_access_mode,'expiresAt',p_expires_at)));
  v_result:=jsonb_build_object('link',private.customer_portal_link_summary(v_link),'token',null,'duplicate',true);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_operation_id,'link_created',v_hash,v_result);
  return v_result||jsonb_build_object('token',v_token,'duplicate',false);
end $$;

create function private.customer_portal_change_link(p_team uuid,p_event uuid,p_op uuid,p_id uuid,p_version integer,
  p_kind text,p_mode text,p_expires timestamptz) returns jsonb
language plpgsql volatile set search_path='' as $$
declare
  v_actor uuid:=private.customer_portal_manager(p_team,p_event);
  v_scope text:='manager:'||v_actor;
  v_hash text:=private.customer_portal_payload_hash(jsonb_build_array(p_team,p_event,p_id,p_version,p_mode,p_expires at time zone 'UTC'));
  v_link private.customer_portal_links;
  v_result jsonb;
begin
  v_result:=private.customer_portal_replay(v_scope,p_op,p_kind,v_hash);
  if v_result is not null then return v_result; end if;
  select * into v_link from private.customer_portal_links where (team_id,event_id,id)=(p_team,p_event,p_id) for update;
  if not found then raise exception 'This link is unavailable.' using errcode='42501'; end if;
  if v_link.revoked_at is not null then raise exception 'This link has been revoked.' using errcode='23514'; end if;
  if v_link.revision is distinct from p_version then raise exception 'Refresh this link before saving.' using errcode='40001'; end if;
  if p_kind='link_revoked' then
    v_link.revoked_at:=clock_timestamp();
    v_link.revoked_by:=v_actor;
  else
    perform private.customer_portal_settings(p_mode,p_expires);
    v_link.access_mode:=p_mode;
    v_link.expires_at:=p_expires;
  end if;
  update private.customer_portal_links set revoked_at=v_link.revoked_at,revoked_by=v_link.revoked_by,
    access_mode=v_link.access_mode,expires_at=v_link.expires_at,updated_at=clock_timestamp(),updated_by=v_actor,revision=revision+1
    where id=p_id returning * into v_link;
  perform private.customer_portal_audit(v_link,p_kind,v_actor,jsonb_build_object('accessMode',v_link.access_mode,'expiresAt',v_link.expires_at));
  v_result:=jsonb_build_object('link',private.customer_portal_link_summary(v_link));
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values(v_scope,p_op,p_kind,v_hash,v_result);
  return v_result;
end $$;

create function private.update_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer,p_access_mode text,p_expires_at timestamptz default null) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.customer_portal_change_link($1,$2,$3,$4,$5,'link_updated',$6,$7);
$$;

create function private.revoke_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.customer_portal_change_link($1,$2,$3,$4,$5,'link_revoked',null,null);
$$;

-- Project the public catalog directly. Only booth occupancy is shared across customers.
create function private.customer_portal_catalog(p_team uuid,p_event uuid,p_days jsonb) returns jsonb
language sql stable set search_path='' as $$
  with locations as (
    select event_day,hall_id from private.event_map_halls where (team_id,event_id)=(p_team,p_event)
    union select event_day,hall_id from public.event_maps where (team_id,event_id)=(p_team,p_event)
  ), occupied as materialized (
    select distinct booth_group_id from private.field_task_locations where (team_id,event_id)=(p_team,p_event) and archived_at is null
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
        'boothName',c.booth_name,'boothInfoUrl',private.booth_group_info_url(p_team,p_event,b.id))
        || case when j.id is null then '{}'::jsonb else jsonb_build_object('joinedBooth',jsonb_build_object(
          'id',j.id,'code',private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,z.normalized_booth_code,z.unit_suffix),
          'boothIds',array[a.id,z.id],'boothCodes',array[a.normalized_booth_code,z.normalized_booth_code],
          'hasTasks',exists(select from occupied where booth_group_id=j.id),'boothName',jc.booth_name,
          'boothInfoUrl',private.booth_group_info_url(p_team,p_event,j.id))) end
        order by u->>'prefix',(u->>'number')::bigint,b.unit_suffix,b.id) items
      from jsonb_array_elements(m.template_snapshot->'units') u
      join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team,p_event,m.id)
        and (b.cell_key,b.unit_suffix,b.normalized_booth_code)=(u->>'cellId',u->>'suffix',u->>'code')
      left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=(p_team,p_event,b.id) and c.joined_booth_id is null
      left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id)=(p_team,p_event,m.id) and b.id in (j.booth_a_id,j.booth_b_id)
      left join public.event_booths a on a.id=j.booth_a_id left join public.event_booths z on z.id=j.booth_b_id
      left join private.activity_booth_circles jc on (jc.team_id,jc.event_id,jc.joined_booth_id)=(p_team,p_event,j.id)
    ) booths on true
  )
  select jsonb_build_object('days',p_days,'canAdd',coalesce(bool_or(can_add),false),'halls',coalesce(jsonb_agg(
    jsonb_build_object('id',id,'day',event_day,'name',name,'venueName',venue,'mapId',map_id,'canAdd',can_add,'booths',booths)
    || case when numbering is null then '{}'::jsonb else jsonb_build_object('numbering',numbering) end
    order by event_day,venue,name,id),'[]'::jsonb)) from halls;
$$;

create function private.customer_portal_image_url(p_image jsonb) returns text
language plpgsql immutable set search_path='' as $$
declare v_url text:=p_image->>'url'; v_path text; v_query text; v_name text;
begin
  if p_image ? 'path' or v_url is null or v_url not like 'https://%' or
    v_url ~ '^https://[^/?#]*@' or v_url ~* '/object/sign/' then return null; end if;
  if v_url ~* '/storage/v1/' then
    if v_url !~* '^https://[^/?#]+/storage/v1/(object|render/image)/public/[^/?#]+/[^?#]+$' then return null; end if;
    v_path:=substring(v_url from '^https://[^/?#]+(/.*)$');
    v_path:=replace(replace(lower(v_path),'%2e','.'),'%2f','/');
    if v_path ~ '/\.{1,2}(/|$)|//' then return null; end if;
  end if;
  v_url:=private.booth_info_url_value(p_image->'url');
  v_query:=substring(split_part(v_url,'#',1) from '[?](.*)$');
  for v_name in select split_part(param,'=',1) from unnest(string_to_array(v_query,'&')) param loop
    -- URLSearchParams decodes names before checking them. Decode once, without
    -- treating an encoded ampersand or equals sign as a parameter separator.
    if strpos(v_name,'%')>0 then
      select convert_from(decode(string_agg(case when length(piece[1])=3 then right(piece[1],2)
        else encode(convert_to(piece[1],'UTF8'),'hex') end,'' order by pos),'hex'),'UTF8') into v_name
      from regexp_matches(v_name,'(%[[:xdigit:]]{2}|.)','g') with ordinality as parts(piece,pos);
    end if;
    if v_name ~* '(token|signature|credential|expires|secret|apikey|auth|^sig$|^x-amz-|^x-goog-|^key$)' then return null; end if;
  end loop;
  return v_url;
exception when invalid_parameter_value or character_not_in_repertoire then return null;
end $$;

create function private.customer_portal_images(t public.booth_tasks,r public.source_requests,l private.field_task_locations)
returns jsonb language sql stable set search_path='' as $$
  with candidates as (
    select 1 as rank,i.image,i.pos from jsonb_array_elements(private.field_demand_image_projection(r.request_images,t.field_request_images))
      with ordinality i(image,pos) where r.customer_demand_id is null
    union all select 1,i.image,i.pos from jsonb_array_elements(private.task_product_images(t,r)) with ordinality i(image,pos)
    union all select 2,i.image,i.pos from private.demand_booth_details d cross join lateral jsonb_array_elements(d.images) with ordinality i(image,pos)
      where (d.team_id,d.event_id,d.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id) and l.joined_booth_id is null
    union all select 2,i.image,i.pos from private.demand_joined_booth_details d cross join lateral jsonb_array_elements(d.images) with ordinality i(image,pos)
      where (d.team_id,d.event_id,d.joined_booth_id)=(l.team_id,l.event_id,l.joined_booth_id)
  ), urls as materialized (
    select private.customer_portal_image_url(image) url,rank,pos from candidates
  ), visible as (
    select distinct on (url) url,rank,pos from urls where url is not null and not exists(
      select from private.activity_booth_catalog_exclusions x where (x.team_id,x.event_id)=(l.team_id,l.event_id) and x.image_refs ? url
        and (x.event_booth_id=l.mapped_booth_id and x.joined_booth_id is not distinct from l.joined_booth_id or
          rank=1 and x.event_booth_id=r.event_booth_id and x.joined_booth_id is not distinct from r.joined_booth_id))
    order by url,rank,pos
  )
  select coalesce(jsonb_agg(jsonb_build_object('url',url,'source',case rank when 1 then 'request' else 'booth' end)
    order by rank,pos,url),'[]'::jsonb) from visible;
$$;

-- Access telemetry writes a link row and an event FK. Lock the parent first,
-- then authorize against the current link rather than the earlier unlocked read.
create function private.customer_portal_lock_for_access(v_link private.customer_portal_links)
returns private.customer_portal_links language plpgsql volatile set search_path='' as $$
begin
  perform 1 from public.events e where (e.team_id,e.id)=(v_link.team_id,v_link.event_id) for key share;
  select l.* into v_link from private.customer_portal_links l where l.id=v_link.id and l.revoked_at is null
    and (l.expires_at is null or l.expires_at>clock_timestamp()) for no key update;
  if not found or v_link.expires_at<=clock_timestamp() then
    raise exception 'This share link is invalid, expired, or has been revoked.' using errcode='42501';
  end if;
  return v_link;
end $$;

create function public.customer_portal_snapshot(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,false);
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb;
begin
  if v_link.last_accessed_at is null or v_link.last_accessed_at<clock_timestamp()-interval '60 seconds'
    or not exists(select from private.customer_portal_events where link_id=v_link.id and event_kind='portal_accessed'
    and occurred_at>=clock_timestamp()-interval '5 minutes') then
    v_link:=private.customer_portal_lock_for_access(v_link);
    if v_link.last_accessed_at is null or v_link.last_accessed_at<clock_timestamp()-interval '60 seconds' then
      update private.customer_portal_links set last_accessed_at=clock_timestamp() where id=v_link.id and revoked_at is null;
    end if;
    if not exists(select from private.customer_portal_events where link_id=v_link.id and event_kind='portal_accessed'
      and occurred_at>=clock_timestamp()-interval '5 minutes') then
      perform private.customer_portal_audit(v_link,'portal_accessed',null,'{}');
    end if;
  end if;
  select * into strict v_event from public.events where (team_id,id)=(v_link.team_id,v_link.event_id);
  select display_name into strict v_customer from private.demand_customers where (team_id,id)=(v_link.team_id,v_link.customer_id);
  v_closed:=v_event.status in ('closed','archived');
  v_finalized:=exists(select from public.settlement_versions where (team_id,event_id)=(v_link.team_id,v_link.event_id) and status='finalized');
  v_edit:=v_link.access_mode='editable' and not v_closed and not v_finalized;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_days from public.event_days where (team_id,event_id)=(v_link.team_id,v_link.event_id);
  v_catalog_days:=case when v_days='[]'::jsonb then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day),'[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id,v_link.event_id,day::date);

  with customer_tasks as materialized (
    select t,r,l,q.item_name,q.quantity_requested,q.reference_unit_price_minor,q.max_unit_price_minor,q.priority,q.note
    from public.booth_tasks t join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    where (t.team_id,t.event_id,q.customer_id)=(v_link.team_id,v_link.event_id,v_link.customer_id) and t.archived_at is null
  ), settled_days as (
    select distinct (ct.l).event_day from customer_tasks ct
  ), settled_heads as materialized (
    select d.event_day,h.lines,h.created_at from settled_days d
    cross join lateral private.field_settlement_head(v_link.team_id,v_link.event_id,d.event_day) h
  ), settled_lines as materialized (
    select h.event_day,h.created_at,(line->>'taskId')::uuid task_id,(line->>'requestId')::uuid request_id,line
    from settled_heads h cross join lateral jsonb_array_elements(h.lines) as entries(line)
    where not (line ?| array['boothExpenseId','unallocatedItemId'])
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',(ct.t).id,'taskVersion',(ct.t).version::text,'requestId',(ct.r).id,'eventBoothId',(ct.l).booth_group_id,'eventMapId',coalesce((ct.l).map_id::text,''),
    'boothIsMapped',(ct.l).mapped_booth_id is not null,'eventDay',(ct.l).event_day,'venueName',v.name,'hallName',h.name,
    'boothCode',(ct.l).booth_code,'boothName',c.booth_name,'boothInfoUrl',case when (ct.l).mapped_booth_id is not null then
      private.booth_group_info_url((ct.l).team_id,(ct.l).event_id,(ct.l).booth_group_id) end,
    'itemName',ct.item_name,'quantityRequested',ct.quantity_requested,'unitLabel',coalesce((ct.r).unit_label,'件'),
    'referenceUnitPriceMinor',ct.reference_unit_price_minor,'maxUnitPriceMinor',ct.max_unit_price_minor,'priority',ct.priority,'note',ct.note,
    'externalImages',private.customer_portal_images(ct.t,ct.r,ct.l),'executionStatus',(ct.t).execution_status,
    'resultStatus',case when sl.line is not null then sl.line->>'resultStatus' else (ct.t).result_status end,'provisional',(ct.t).provisional_result,
    'purchase',case when sl.line is not null then jsonb_build_object('quantity',(sl.line->>'quantity')::integer,
      'unitPriceMinor',(sl.line->>'unitPriceMinor')::bigint,'amountMinor',(sl.line->>'actualMinor')::bigint,
      'resultStatus',sl.line->>'resultStatus','recordedAt',coalesce(p.recorded_at,(sl.line->>'boughtAt')::timestamptz,sl.created_at))
    when p.id is not null then jsonb_build_object('quantity',coalesce(x.quantity,p.quantity),
      'unitPriceMinor',case when x.revision is not null then x.unit_price_minor else p.unit_price_minor end,
      'amountMinor',case when x.revision is not null then x.amount_minor else p.amount_minor end,
      'resultStatus',coalesce(x.result_status,p.result_status),'recordedAt',p.recorded_at) end,
    'pendingAllocation',exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts b on b.id=m.receipt_id
      where (b.team_id,b.event_id,m.task_id)=((ct.t).team_id,(ct.t).event_id,(ct.t).id) and m.active and m.quantity is null),
    'settlementFrozen',private.field_settlement_day_frozen((ct.t).team_id,(ct.t).event_id,(ct.l).event_day),
    'settlementLocationLocked',private.field_settlement_pending_arrival((ct.t).team_id,(ct.t).event_id,(ct.t).id,(ct.l).event_day),
    'locked',reason.value is not null,'lockReason',reason.value)
    || case when (ct.l).joined_booth_id is null then '{}'::jsonb else jsonb_build_object('joinedBoothIds',(ct.l).joined_booth_ids,
      'joinedBoothCodes',(ct.l).joined_booth_codes) end order by (ct.l).event_day,h.name,(ct.l).booth_code,(ct.t).id),'[]'::jsonb) into v_tasks
  from customer_tasks ct
  join public.halls h on (h.team_id,h.id)=((ct.l).team_id,(ct.l).hall_id) join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
  left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=((ct.l).team_id,(ct.l).event_id,(ct.l).mapped_booth_id)
    and c.joined_booth_id is not distinct from (ct.l).joined_booth_id
  left join private.field_latest_purchases(v_link.team_id,v_link.event_id) p on p.task_id=(ct.t).id
  left join settled_lines sl on sl.event_day is not distinct from (ct.l).event_day and sl.task_id=(ct.t).id and sl.request_id=(ct.r).id
  left join lateral (select e.* from private.field_reconciliation_entries e where
    (e.team_id,e.event_id,e.task_id,e.purchase_record_id)=((ct.t).team_id,(ct.t).event_id,(ct.t).id,p.id) and e.action='confirm'
    order by e.revision desc limit 1) x on true
  cross join lateral (select private.customer_portal_task_lock_reason((ct.t).team_id,(ct.t).event_id,ct.t,(ct.l).event_day) value) reason;

  return jsonb_build_object('portal',jsonb_build_object('linkId',v_link.id,'eventName',v_event.name,
    'eventStatus',case when v_event.status='settling' then 'active' else v_event.status end,
    'eventClosed',v_closed,'eventFinalized',v_finalized,'customerName',v_customer,'accessMode',v_link.access_mode,'effectiveCanEdit',v_edit,
    'expiresAt',v_link.expires_at,'tokenHint',v_link.token_hint,'revision',v_event.last_revision::text,'days',v_days,'frozenDays',v_frozen),
    'tasks',v_tasks,'catalog',case when v_edit then private.customer_portal_catalog(v_link.team_id,v_link.event_id,v_catalog_days) end);
end $$;

create function private.customer_portal_uuid(p_value jsonb) returns uuid
language plpgsql immutable set search_path='' as $$
begin
  if jsonb_typeof(p_value) is distinct from 'string' or (p_value #>> '{}') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception 'A valid identifier is required.' using errcode='22023';
  end if;
  return (p_value #>> '{}')::uuid;
end $$;

create function private.customer_portal_finish(v_link private.customer_portal_links,p_op uuid,p_event_op uuid,
  p_command text,p_kind text,p_hash text,p_changes jsonb,p_result jsonb) returns jsonb
language plpgsql volatile set search_path='' as $$
declare v_revision bigint; v_customer_name text; v_changes jsonb; v_response jsonb;
begin
  select display_name into strict v_customer_name from private.demand_customers where (team_id,id)=(v_link.team_id,v_link.customer_id);
  select jsonb_agg(item||jsonb_build_object('actorKind','customer_portal','customerName',v_customer_name) order by ordinality)
    into v_changes from jsonb_array_elements(p_changes) with ordinality c(item,ordinality);
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(v_link.team_id,v_link.event_id,p_event_op,p_command,v_changes) returning revision into v_revision;
  v_response:=p_result||jsonb_build_object('revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(v_link.team_id,v_link.event_id,p_event_op,v_link.created_by,p_command,p_hash,'accepted',v_revision,v_response);
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    values('portal:'||v_link.id,p_op,p_command,p_hash,v_response);
  perform private.customer_portal_audit(v_link,p_kind,null,v_response);
  update private.customer_portal_links set last_edited_at=clock_timestamp() where id=v_link.id;
  return v_response;
end $$;

create function public.customer_portal_add_demand(p_token text,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_link private.customer_portal_links:=private.customer_portal_resolve(p_token,true);
  v_hash text:=private.customer_portal_payload_hash(p_command);
  v_result jsonb:=private.customer_portal_replay('portal:'||v_link.id,p_operation_id,'customer_portal_add',v_hash);
  v_event_op_id uuid:=gen_random_uuid();
  v_booth public.event_booths; v_day date; v_booth_id uuid; v_other uuid; v_joined uuid;
  v_item jsonb; v_name text; v_note text; v_priority text:=p_command->>'priority';
  v_request uuid; v_task_id uuid; v_ids uuid[]:='{}'; v_changes jsonb:='[]';
begin
  if v_result is not null then return v_result; end if;
  if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072 or
    p_command-array['boothId','joinedBoothId','priority','note','items']<>'{}'::jsonb or
    jsonb_typeof(p_command->'items') is distinct from 'array' or v_priority is null or v_priority not in ('high','normal','low') then
    raise exception 'Provide a booth, priority and products.' using errcode='22023';
  end if;
  if jsonb_array_length(p_command->'items') not between 1 and 50 then raise exception 'Enter 1 to 50 products.' using errcode='22023'; end if;
  for v_item in select value from jsonb_array_elements(p_command->'items') loop
    if jsonb_typeof(v_item) is distinct from 'object' or
      v_item-array['taskId','name','quantity','referenceUnitPriceMinor','maxUnitPriceMinor']<>'{}'::jsonb or
      not (v_item ?& array['referenceUnitPriceMinor','maxUnitPriceMinor']) then
      raise exception 'Provide only product fields and prices.' using errcode='22023';
    end if;
    v_task_id:=private.customer_portal_uuid(v_item->'taskId');
    if v_task_id=any(v_ids) then raise exception 'Each item needs its own task ID.' using errcode='22023'; end if;
    v_ids:=array_append(v_ids,v_task_id);
  end loop;
  if p_command ? 'note' and p_command->'note'<>'null'::jsonb then
    v_note:=nullif(regexp_replace(private.demand_text(p_command->'note',0,2000,'note'),'^[[:space:]　]+$',''),'');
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
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,requested_booth_code,
      item_name,quantity_requested,reference_unit_price_minor,max_unit_price_minor,priority,note,event_booth_id,resolved_at,
      customer_id,customer_demand_id,unit_label,joined_booth_id)
      values(v_link.team_id,v_link.event_id,'stallrun.customer-portal',v_task_id::text,v_item,private.customer_portal_payload_hash(v_item),
        v_booth.normalized_booth_code,v_name,private.field_integer(v_item->'quantity',1,1000000),
        case when v_item->'referenceUnitPriceMinor'<>'null'::jsonb then private.field_integer(v_item->'referenceUnitPriceMinor',0,9007199254740991) end,
        case when v_item->'maxUnitPriceMinor'<>'null'::jsonb then private.field_integer(v_item->'maxUnitPriceMinor',0,9007199254740991) end,
        v_priority,v_note,v_booth.id,clock_timestamp(),v_link.customer_id,v_event_op_id,null,v_joined) returning id into v_request;
    insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id)
      values(v_task_id,v_link.team_id,v_link.event_id,v_request,v_booth.id);
    v_changes:=v_changes||jsonb_build_array(jsonb_build_object('entity','source_request','entityId',v_request,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert','taskLabel',v_name,'eventDay',v_day,'taskVersion','1'));
  end loop;
  return private.customer_portal_finish(v_link,p_operation_id,v_event_op_id,'customer_portal_add','demand_added',v_hash,v_changes,
    jsonb_build_object('taskIds',v_ids));
end $$;

-- A product patch uses the same effective-request overlay as staff edits. For a group
-- priority change, every active sibling participates in this single event transaction.
create function private.customer_portal_change_task(v_link private.customer_portal_links,p_operation_id uuid,p_command jsonb,p_remove boolean)
returns jsonb language plpgsql volatile set search_path='' as $$
declare
  v_type text:=case when p_remove then 'customer_portal_remove' else 'customer_portal_edit' end;
  v_hash text:=private.customer_portal_payload_hash(p_command);
  v_response jsonb:=private.customer_portal_replay('portal:'||v_link.id,p_operation_id,v_type,v_hash);
  v_event_op_id uuid:=gen_random_uuid();
  v_task_id uuid; v_task public.booth_tasks; v_task_label text; v_day date; v_group uuid; v_priority text;
  v_patch jsonb; v_version bigint; v_changes jsonb:='[]';
  v_row record; v_effective private.task_booth_effective_requests;
begin
  if v_response is not null then return v_response; end if;
  if jsonb_typeof(p_command) is distinct from 'object' or octet_length(p_command::text)>131072 or
    jsonb_typeof(p_command->'expectedVersion') is distinct from 'string' or p_command->>'expectedVersion' !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'Provide a task and current version.' using errcode='22023';
  end if;
  v_task_id:=private.customer_portal_uuid(p_command->'taskId');
  v_patch:=p_command-array['taskId','expectedVersion'];
  if (p_remove and v_patch<>'{}'::jsonb) or (not p_remove and (v_patch='{}'::jsonb or
    v_patch-array['itemName','quantityRequested','referenceUnitPriceMinor','maxUnitPriceMinor','priority','note']<>'{}'::jsonb)) then
    raise exception 'Invalid task fields.' using errcode='22023';
  end if;
  select t as task,q.item_name as task_label into v_row from public.booth_tasks t join private.task_booth_effective_requests q
    on (q.team_id,q.event_id,q.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id,q.customer_id,t.id)=(v_link.team_id,v_link.event_id,v_link.customer_id,v_task_id)
      and t.archived_at is null for update of t;
  if not found then raise exception 'This task is unavailable.' using errcode='42501'; end if;
  v_task:=v_row.task;
  v_task_label:=v_row.task_label;
  if v_task.version::text<>p_command->>'expectedVersion' then raise exception 'Refresh this task before saving.' using errcode='40001'; end if;
  select event_day into strict v_day from private.field_task_locations where task_id=v_task_id;
  if private.customer_portal_task_lock_reason(v_link.team_id,v_link.event_id,v_task,v_day) is not null then
    raise exception 'This task is locked.' using errcode='23514';
  end if;
  if p_remove then
    update public.booth_tasks set archived_at=clock_timestamp(),updated_at=clock_timestamp(),version=version+1 where id=v_task_id returning version into v_version;
    update public.field_deferrals set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
      where (team_id,event_id,task_id)=(v_link.team_id,v_link.event_id,v_task_id) and removed_at is null;
    v_changes:=jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','archive',
      'taskVersion',v_version::text,'eventDay',v_day,'taskLabel',v_task_label));
  else
    if v_patch ? 'priority' then
      v_priority:=v_patch->>'priority';
      if v_priority is null or v_priority not in ('high','normal','low') then raise exception 'Invalid priority.' using errcode='22023'; end if;
      select r.customer_demand_id into v_group from public.source_requests r join private.task_booth_effective_requests q
        on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id) where r.id=v_task.source_request_id and q.priority<>v_priority;
    end if;
    perform private.edit_field_task_product(v_task,v_day,v_patch);
    for v_row in select t as task,q as effective,l.event_day from public.booth_tasks t
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join private.task_booth_effective_requests q on (q.team_id,q.event_id,q.id)=(r.team_id,r.event_id,r.id)
      join private.field_task_locations l on l.task_id=t.id
      where (t.team_id,t.event_id)=(v_link.team_id,v_link.event_id) and t.archived_at is null
        and (t.id=v_task_id or r.customer_demand_id=v_group) order by t.id for update of t
    loop
      v_effective:=v_row.effective;
      if v_effective.customer_id is distinct from v_link.customer_id or
        private.customer_portal_task_lock_reason(v_link.team_id,v_link.event_id,v_row.task,v_row.event_day) is not null then
        raise exception 'This demand includes a locked task.' using errcode='23514';
      end if;
      if (v_row.task).id=v_task_id and v_patch ? 'note' then
        v_effective.note:=case when v_patch->'note'<>'null'::jsonb then
          nullif(regexp_replace(private.demand_text(v_patch->'note',0,2000,'note'),'^[[:space:]　]+$',''),'') end;
      end if;
      insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,
        has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
        values(v_effective.team_id,v_effective.event_id,v_effective.id,v_effective.customer_id,v_effective.item_name,v_effective.quantity_requested,
          v_effective.has_reference_price,v_effective.reference_unit_price_minor,v_effective.max_unit_price_minor,
          coalesce(v_priority,v_effective.priority),v_effective.note)
        on conflict (team_id,event_id,source_request_id) do update set priority=excluded.priority,note=excluded.note;
      update public.booth_tasks set version=version+1,updated_at=clock_timestamp() where id=(v_row.task).id returning version into v_version;
      if (v_row.task).id=v_task_id then v_response:=jsonb_build_object('taskVersion',v_version::text); end if;
      v_changes:=v_changes||jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',(v_row.task).id,
        'action','upsert','taskVersion',v_version::text,'eventDay',v_row.event_day,'taskLabel',v_effective.item_name));
    end loop;
  end if;
  return private.customer_portal_finish(v_link,p_operation_id,v_event_op_id,v_type,case when p_remove then 'demand_removed' else 'demand_edited' end,
    v_hash,v_changes,jsonb_build_object('taskId',v_task_id)||coalesce(v_response,'{}'::jsonb));
end $$;

create function public.customer_portal_edit_task(p_token text,p_operation_id uuid,p_command jsonb) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.customer_portal_change_task(private.customer_portal_resolve(p_token,true),p_operation_id,p_command,false);
$$;

create function public.customer_portal_remove_task(p_token text,p_operation_id uuid,p_command jsonb) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.customer_portal_change_task(private.customer_portal_resolve(p_token,true),p_operation_id,p_command,true);
$$;

create function public.list_customer_portal_links(p_team_id uuid,p_event_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.list_customer_portal_links($1,$2);
$$;

create function public.create_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,
  p_customer_id uuid default null,p_customer_name text default null,p_access_mode text default 'read_only',
  p_expires_at timestamptz default null,p_rotate boolean default false,
  p_expected_link_id uuid default null,p_expected_revision integer default null) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_customer_portal_link($1,$2,$3,$4,$5,$6,$7,$8,$9,$10);
$$;

create function public.update_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer,p_access_mode text,p_expires_at timestamptz default null) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.update_customer_portal_link($1,$2,$3,$4,$5,$6,$7);
$$;

create function public.revoke_customer_portal_link(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_link_id uuid,
  p_expected_revision integer) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.revoke_customer_portal_link($1,$2,$3,$4,$5);
$$;

create or replace function private.field_task_activity_kind(p_command_type text) returns text
language sql immutable security invoker set search_path='' as $$
  select case
    when p_command_type in ('customer_portal_add','field_add','task_entry_add','commit_demand_import') then 'created'
    when p_command_type in ('field_claim','field_handoff','field_task_assign') then 'assignment'
    when p_command_type in ('field_record','field_booth_purchase') then 'purchase'
    when p_command_type in ('field_mark','field_booth_complete','field_booth_reopen') then 'mark'
    when p_command_type in ('customer_portal_edit','field_task_relocate','field_task_edit','task_booth_edit') then 'location'
    when p_command_type='field_task_images' then 'images'
    when p_command_type in ('customer_portal_remove','field_task_remove') then 'removed'
    when p_command_type in ('field_comment_add','field_comment_edit','field_comment_remove') then 'comment'
    when p_command_type in ('field_booth_allocate','field_reconciliation_propose','field_reconciliation_confirm','field_finalize',
      'field_formal_settlement_freeze','field_formal_settlement_propose','field_formal_settlement_propose_transfer',
      'field_formal_settlement_approve','field_formal_settlement_reject') then 'settlement'
    else null
  end;
$$;

create or replace function private.list_field_task_activity(
  p_team_id uuid,p_event_id uuid,p_event_day date,p_kind text,p_before text,p_limit integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_actor);
  v_days text[];
  v_before_at timestamptz;
  v_before_revision bigint;
  v_result jsonb;
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if p_event_day is not null and not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 or
      (p_kind is not null and p_kind not in ('created','assignment','purchase','mark','location','images','removed','comment','settlement')) then
    raise exception 'Invalid activity history filter.' using errcode='22023';
  end if;
  select coalesce(array_agg(d.day::text),'{}'::text[]) into v_days
    from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,d.day);
  if p_before is not null then
    if p_before !~ '^[0-9]{4}(-[0-9]{2}){2}T[0-9]{2}(:[0-9]{2}){2}[.][0-9]{6}Z[|][1-9][0-9]{0,18}$' then
      raise exception 'Invalid activity history cursor.' using errcode='22023';
    end if;
    begin
      v_before_at := split_part(p_before,'|',1)::timestamptz;
      v_before_revision := split_part(p_before,'|',2)::bigint;
    exception when datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
      raise exception 'Invalid activity history cursor.' using errcode='22023';
    end;
  end if;

  with page as materialized (
    select c.revision,c.command_type,c.created_at,kind.value,
      case when c.command_type in ('customer_portal_add','customer_portal_edit','customer_portal_remove')
        then '客户自主维护（'||coalesce(nullif(c.changes->0->>'customerName',''),'客户')||'）'
        else coalesce(nullif(actor.display_name,''),'成员') end as actor_name,
      coalesce(details.items,'[]'::jsonb) as items,details.item_count
    from public.event_changes c
    join public.operation_receipts receipt on (receipt.team_id,receipt.event_id,receipt.revision,receipt.op_id)
      =(c.team_id,c.event_id,c.revision,c.op_id) and receipt.outcome='accepted'
    left join public.team_members actor on (actor.team_id,actor.user_id)=(receipt.team_id,receipt.actor_id)
    cross join lateral (select private.field_task_activity_kind(c.command_type) value) kind
    left join lateral (
      select coalesce(jsonb_agg(item.safe order by item.position) filter(where item.position<=12),'[]'::jsonb) items,
        count(*) item_count
      from (
        select row_number() over(order by j.position) position,
          jsonb_strip_nulls(jsonb_build_object(
            'taskId',case when location.task_id is not null and location.archived_at is null
              and (v_full or location.event_day::text=any(v_days)) then task.id end,
            'taskLabel',coalesce(j.item->>'taskLabel',case when j.item->>'entity'='field_settlement_version' then '当日账单'
              when v_full or location.event_day::text=dates.source_day then request.item_name end),
            'eventDay',case when scope.source_visible then dates.source_day end,
            'boothCode',case when scope.source_visible then coalesce(j.item->>'boothCode',j.item->>'fromBoothCode') end,
            'toEventDay',case when scope.destination_visible then dates.destination_day end,
            'toBoothCode',case when scope.destination_visible then j.item->>'toBoothCode' end,
            'resultStatus',case when kind.value='mark' then j.item->>'provisional'
              else coalesce(j.item->>'resultStatus',purchase.result_status) end,
            'markCleared',case when kind.value='mark' and j.item ? 'provisional' and j.item->>'provisional' is null then true end,
            'quantity',purchase.quantity,
            'assigneeCount',case when kind.value='assignment' and jsonb_typeof(j.item->'after'->'assigneeIds')='array'
              then jsonb_array_length(j.item->'after'->'assigneeIds') end,
            'imageCount',case when kind.value in ('images','location') and jsonb_typeof(j.item->'afterImageCount')='number'
              then j.item->'afterImageCount' end
          )) safe
        from jsonb_array_elements(c.changes) with ordinality j(item,position)
        cross join lateral (select coalesce(j.item->>'taskId',case when j.item->>'entity' in ('booth_task','field_reconciliation')
          then j.item->>'entityId' end) id,receipt.response->>'purchaseId' purchase_id) raw
        cross join lateral (select case when raw.id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.id::uuid end id,
          case when raw.purchase_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.purchase_id::uuid end purchase_id) task
        cross join lateral (select coalesce(j.item->>'eventDay',j.item->>'fromEventDay') source_day,
          j.item->>'toEventDay' destination_day) dates
        cross join lateral (select v_full or coalesce(dates.source_day=any(v_days),false) source_visible,
          kind.value in ('location','images','removed') and (j.item ? 'toBoothCode')
            and (v_full or coalesce(dates.destination_day=any(v_days),false)) destination_visible) scope
        left join private.field_task_locations location on (location.team_id,location.event_id,location.task_id)=(c.team_id,c.event_id,task.id)
        left join public.source_requests request on (request.team_id,request.event_id,request.id)
          =(location.team_id,location.event_id,location.source_request_id)
        left join public.purchase_records purchase on (purchase.team_id,purchase.event_id,purchase.task_id,purchase.id)
          =(c.team_id,c.event_id,task.id,task.purchase_id) and kind.value='purchase'
        where (task.id is not null and j.item->>'entity' in ('booth_task','field_reconciliation','task_comment')
          or c.command_type='field_formal_settlement_freeze' and j.item->>'entity'='field_settlement_version')
          and (scope.source_visible or scope.destination_visible)
          and (p_kind is distinct from 'images' or kind.value='images' or jsonb_typeof(j.item->'afterImageCount')='number')
          and (p_event_day is null or (scope.source_visible and dates.source_day=p_event_day::text)
            or (scope.destination_visible and dates.destination_day=p_event_day::text))
      ) item
    ) details on true
    where (c.team_id,c.event_id)=(p_team_id,p_event_id)
      and (p_before is null or (c.created_at,c.revision)<(v_before_at,v_before_revision))
      and kind.value is not null and (p_kind is null or p_kind=kind.value or (p_kind='images' and kind.value='location'))
      and (details.item_count>0 or (v_full and p_event_day is null and c.command_type='field_finalize'))
    order by c.created_at desc,c.revision desc limit (p_limit+1)
  ), output as (
    select page.*,row_number() over(order by created_at desc,revision desc) position from page
  )
  select jsonb_build_object('nextBefore',case when count(*)>p_limit then max(
    to_char(o.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')||'|'||o.revision::text
  ) filter(where o.position=p_limit) end,
    'entries',coalesce(jsonb_agg(jsonb_build_object('revision',o.revision::text,'command',o.command_type,
      'kind',o.value,'occurredAt',o.created_at,'actorName',o.actor_name,'tasks',o.items,'taskCount',o.item_count)
      order by o.position) filter(where o.position<=p_limit),'[]'::jsonb)) into v_result
  from output o;
  return v_result;
end;
$$;

revoke all on function
  private.customer_portal_random(),
  private.customer_portal_digest(text),
  private.customer_portal_resolve(text,boolean),
  private.customer_portal_lock_for_access(private.customer_portal_links),
  private.customer_portal_manager(uuid,uuid),
  private.customer_portal_audit(private.customer_portal_links,text,uuid,jsonb),
  private.customer_portal_payload_hash(jsonb),
  private.customer_portal_replay(text,uuid,text,text),
  private.customer_portal_link_summary(private.customer_portal_links),
  private.customer_portal_task_lock_reason(uuid,uuid,public.booth_tasks,date),
  private.customer_portal_settings(text,timestamptz),
  private.customer_portal_change_link(uuid,uuid,uuid,uuid,integer,text,text,timestamptz),
  private.customer_portal_catalog(uuid,uuid,jsonb),
  private.customer_portal_image_url(jsonb),
  private.customer_portal_images(public.booth_tasks,public.source_requests,private.field_task_locations),
  private.customer_portal_uuid(jsonb),
  private.customer_portal_finish(private.customer_portal_links,uuid,uuid,text,text,text,jsonb,jsonb),
  private.customer_portal_change_task(private.customer_portal_links,uuid,jsonb,boolean)
  from public, anon, authenticated, service_role;

revoke all on function
  private.list_customer_portal_links(uuid,uuid),
  public.list_customer_portal_links(uuid,uuid),
  private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer),
  public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer),
  private.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz),
  public.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz),
  private.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  public.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer)
  from public, anon, authenticated, service_role;
grant execute on function
  private.list_customer_portal_links(uuid,uuid),
  public.list_customer_portal_links(uuid,uuid),
  private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer),
  public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean,uuid,integer),
  private.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz),
  public.update_customer_portal_link(uuid,uuid,uuid,uuid,integer,text,timestamptz),
  private.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer),
  public.revoke_customer_portal_link(uuid,uuid,uuid,uuid,integer)
  to authenticated;

revoke all on function
  public.customer_portal_snapshot(text),
  public.customer_portal_add_demand(text,uuid,jsonb),
  public.customer_portal_edit_task(text,uuid,jsonb),
  public.customer_portal_remove_task(text,uuid,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function
  public.customer_portal_snapshot(text),
  public.customer_portal_add_demand(text,uuid,jsonb),
  public.customer_portal_edit_task(text,uuid,jsonb),
  public.customer_portal_remove_task(text,uuid,jsonb)
  to anon, authenticated;

notify pgrst, 'reload schema';
commit;
