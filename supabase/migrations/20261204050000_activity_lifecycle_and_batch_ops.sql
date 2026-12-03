-- v0.5.0 Item 3: Team-only creation, activity lifecycle auto-transitions,
-- closed-event manager reconciliation/settlement continuity, and event
-- management / batch archive / safe batch delete / single force delete RPCs.
begin;

-- ============================================================================
-- 1. Supporting Private Tables (Idempotent Team Creation & Unforgeable Purge Lock)
-- ============================================================================

create table if not exists private.team_creation_receipts (
  user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  payload jsonb not null,
  team_id uuid not null references public.teams(id),
  created_at timestamptz not null default now(),
  primary key (user_id, operation_id)
);
alter table private.team_creation_receipts enable row level security;
revoke all on table private.team_creation_receipts from public, anon, authenticated, service_role;

drop trigger if exists team_creation_receipts_immutable on private.team_creation_receipts;
create trigger team_creation_receipts_immutable
  before update or delete on private.team_creation_receipts
  for each row execute function private.reject_mutation();

create table if not exists private.event_purge_locks (
  team_id uuid not null,
  event_id uuid not null,
  transaction_id bigint not null default txid_current(),
  primary key (team_id, event_id, transaction_id)
);
alter table private.event_purge_locks enable row level security;
revoke all on table private.event_purge_locks from public, anon, authenticated, service_role;

create or replace function private.is_purging_event(p_event_id uuid default null) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from private.event_purge_locks l
    where l.transaction_id = txid_current()
      and (p_event_id is null or l.event_id = p_event_id)
  );
$$;
revoke all on function private.is_purging_event(uuid) from public, anon, authenticated, service_role;

-- Update immutability / delete guard triggers to permit DELETE strictly while
-- private.purge_team_event holds an unforgeable transaction-local row in
-- private.event_purge_locks. All UPDATEs and all non-purge DELETEs remain blocked.

create or replace function private.reject_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and private.is_purging_event() then
    return old;
  end if;
  raise exception '% is append-only / immutable', tg_table_name using errcode = '23514';
end;
$$;

create or replace function private.guard_activity_map_template_pin() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and private.is_purging_event(old.event_id) then
    return old;
  end if;
  if tg_op = 'UPDATE' and to_jsonb(new) - 'removed_at' = to_jsonb(old) - 'removed_at' then
    return new;
  end if;
  raise exception 'Immutable row in %.', tg_table_name using errcode = '55000';
end;
$$;

create or replace function private.guard_portal_customer_reassignment() returns trigger
language plpgsql set search_path = '' as $$
declare
  before_row jsonb := to_jsonb(old);
  after_row jsonb := to_jsonb(new);
begin
  if tg_op = 'DELETE' and private.is_purging_event(old.event_id) then
    return old;
  end if;
  if tg_op = 'UPDATE' and (after_row - tg_argv[0]) = (before_row - tg_argv[0])
    and (after_row -> tg_argv[0]) is distinct from (before_row -> tg_argv[0])
    and exists (
      select from private.customer_portal_links l
      where (l.team_id, l.event_id, l.id, l.customer_id) =
        (old.team_id, old.event_id, (after_row ->> tg_argv[1])::uuid, (after_row ->> tg_argv[0])::uuid)
    ) then
    return new;
  end if;
  raise exception '% is append-only / immutable', tg_table_name using errcode = '23514';
end;
$$;

create or replace function private.guard_formal_settlement_task() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_team uuid;
  v_event uuid;
  v_old_day date;
  v_new_day date;
  v_changes_location boolean := false;
begin
  if tg_op = 'DELETE' and private.is_purging_event(old.event_id) then
    return old;
  end if;
  if tg_op = 'INSERT' then
    v_team := new.team_id;
    v_event := new.event_id;
  else
    v_team := old.team_id;
    v_event := old.event_id;
    if tg_op = 'UPDATE' then
      v_changes_location := (old.event_booth_id, old.field_location_day, old.field_location_code, old.field_location_hall_id, old.field_joined_booth_id, old.archived_at)
        is distinct from (new.event_booth_id, new.field_location_day, new.field_location_code, new.field_location_hall_id, new.field_joined_booth_id, new.archived_at);
      if not v_changes_location and (old.execution_status, old.result_status, old.provisional_result, old.exception_flags)
        is not distinct from (new.execution_status, new.result_status, new.provisional_result, new.exception_flags) then
        return new;
      end if;
    end if;
  end if;
  perform 1 from public.events where (team_id, id) = (v_team, v_event) for update;
  if tg_op <> 'INSERT' then
    v_old_day := coalesce(old.field_location_day, private.event_booth_day(v_team, v_event, old.event_booth_id));
  end if;
  if tg_op <> 'DELETE' then
    v_new_day := coalesce(new.field_location_day, private.event_booth_day(v_team, v_event, new.event_booth_id));
  end if;
  if tg_op = 'UPDATE' and v_changes_location and v_old_day is distinct from v_new_day
    and old.archived_at is null and new.archived_at is null and old.event_booth_id = new.event_booth_id
    and (old.execution_status, old.result_status, old.provisional_result, old.exception_flags)
      is not distinct from (new.execution_status, new.result_status, new.provisional_result, new.exception_flags)
    and private.field_settlement_transfer_authorized(v_team, v_event, old.id, v_old_day, v_new_day) then
    return new;
  end if;
  if (tg_op <> 'INSERT' and private.field_settlement_day_frozen(v_team, v_event, v_old_day))
    or (tg_op <> 'DELETE' and private.field_settlement_day_frozen(v_team, v_event, v_new_day))
    or (tg_op <> 'INSERT' and (v_changes_location or tg_op = 'DELETE')
      and private.field_settlement_pending_arrival(v_team, v_event, old.id, v_old_day)) then
    raise exception 'This activity day has an immutable settlement. Submit a formal correction.' using errcode = '23514';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create or replace function private.guard_event_booth_replacement() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and private.is_purging_event(old.event_id) then
    return old;
  end if;
  if tg_op = 'UPDATE'
    and (to_jsonb(new) - array['info_url', 'info_url_cleared']) = (to_jsonb(old) - array['info_url', 'info_url_cleared'])
    and (new.info_url, new.info_url_cleared) is distinct from (old.info_url, old.info_url_cleared) then
    return new;
  end if;
  if exists (
    select 1 from private.event_map_replacements r join public.event_maps m
      on (m.team_id, m.event_id, m.id, m.template_version_id) = (r.team_id, r.event_id, r.map_id, r.replacement_version_id)
    where (r.team_id, r.event_id, r.map_id) = (old.team_id, old.event_id, old.event_map_id)
      and r.transaction_id = txid_current()
      and r.replacement_version_id::text = current_setting('stallrun.map_replacement', true)
  ) then
    if tg_op = 'DELETE' then return old; end if;
    if (new.id, new.team_id, new.event_id, new.event_map_id) = (old.id, old.team_id, old.event_id, old.event_map_id) then return new; end if;
  end if;
  raise exception 'Immutable row in %.', tg_table_name using errcode = '55000';
end;
$$;

create or replace function private.guard_event_map_calendar() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and private.is_purging_event(old.event_id) then
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if old.event_day is null and new.event_day is not null
      and (to_jsonb(new) - 'event_day') = (to_jsonb(old) - 'event_day')
      and new.event_day = (select min(d.day) from public.event_days d where (d.team_id, d.event_id) = (old.team_id, old.event_id)) then
      return new;
    end if;
    if (to_jsonb(new) - array['template_version_id', 'name', 'template_snapshot', 'template_content_hash'])
        = (to_jsonb(old) - array['template_version_id', 'name', 'template_snapshot', 'template_content_hash'])
      and exists (
        select 1 from private.event_map_replacements r
        where (r.team_id, r.event_id, r.map_id, r.previous_version_id, r.replacement_version_id)
          = (old.team_id, old.event_id, old.id, old.template_version_id, new.template_version_id)
          and r.transaction_id = txid_current()
          and r.replacement_version_id::text = current_setting('stallrun.map_replacement', true)
      ) then
      return new;
    end if;
  end if;
  raise exception 'Immutable row in %.', tg_table_name using errcode = '55000';
end;
$$;

create or replace function private.guard_settlement_line() returns trigger
language plpgsql set search_path = '' as $$
declare
  parent_status text;
  r public.purchase_records%rowtype;
  s public.source_requests%rowtype;
begin
  if tg_op = 'DELETE' and private.is_purging_event(old.event_id) then
    return old;
  end if;
  if tg_op = 'UPDATE' and (new.team_id, new.event_id, new.settlement_version_id, new.id)
    is distinct from (old.team_id, old.event_id, old.settlement_version_id, old.id) then
    raise exception 'settlement line identity cannot change' using errcode = '23514';
  end if;
  if tg_op = 'DELETE' then
    select v.status into parent_status from public.settlement_versions v where v.team_id = old.team_id
      and v.event_id = old.event_id and v.id = old.settlement_version_id for update;
  else
    select v.status into parent_status from public.settlement_versions v where v.team_id = new.team_id
      and v.event_id = new.event_id and v.id = new.settlement_version_id for update;
  end if;
  if parent_status = 'finalized' then raise exception 'finalized settlement lines are immutable' using errcode = '23514'; end if;
  if tg_op = 'DELETE' then return old; end if;
  select p.* into r from public.purchase_records p where p.team_id = new.team_id and p.event_id = new.event_id
    and p.id = new.purchase_record_id and p.source_request_id = new.source_request_id;
  if not found or exists (
    select 1 from public.booth_tasks t
    where (t.team_id, t.event_id, t.id) = (r.team_id, r.event_id, r.task_id) and t.archived_at is not null
  ) then
    raise exception 'settlement purchase record mismatch' using errcode = '23503';
  end if;
  select sr.* into s from public.source_requests sr where sr.team_id = new.team_id and sr.event_id = new.event_id and sr.id = new.source_request_id;
  new.quantity := r.quantity;
  new.unit_price_minor := r.unit_price_minor;
  new.request_snapshot := jsonb_build_object(
    'requestId', s.id, 'sourceSystem', s.source_system, 'externalRequestId', s.external_request_id,
    'itemName', s.item_name, 'quantityRequested', s.quantity_requested, 'requestedBoothCode', s.requested_booth_code,
    'eventBoothId', s.event_booth_id, 'resultStatus', r.result_status, 'exceptionReason', r.exception_reason
  ) || private.field_settlement_request_details(r.team_id, r.event_id, r.source_request_id, r.recorded_by);
  return new;
end;
$$;

create or replace function private.guard_settlement_version() returns trigger
language plpgsql set search_path = '' as $$
declare
  calculated_total numeric;
  line_count bigint;
begin
  if tg_op = 'DELETE' and private.is_purging_event(old.event_id) then
    return old;
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.status = 'finalized' then
    raise exception 'finalized settlement version is immutable' using errcode = '23514';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'INSERT' and new.status = 'finalized' then
    raise exception 'create a draft before finalizing' using errcode = '23514';
  end if;
  if new.status = 'finalized' then
    perform 1 from public.events e where e.team_id = new.team_id and e.id = new.event_id for update;
    if exists (
      select 1 from public.settlement_lines l
      where l.team_id = new.team_id and l.event_id = new.event_id and l.settlement_version_id = new.id
        and l.quantity > 0 and (l.unit_price_minor is null or l.amount_minor is null)
    ) then
      raise exception 'positive purchase amounts must be confirmed before finalization' using errcode = '23514';
    end if;
    select coalesce(sum(l.amount_minor), 0), count(*) into calculated_total, line_count
      from public.settlement_lines l where l.team_id = new.team_id and l.event_id = new.event_id and l.settlement_version_id = new.id;
    if line_count = 0 then raise exception 'cannot finalize an empty settlement' using errcode = '23514'; end if;
    if calculated_total > 9007199254740991 then raise exception 'settlement total exceeds safe integer range' using errcode = '23514'; end if;
    if exists (
      select 1 from public.settlement_lines l join public.purchase_records p
        on p.team_id = l.team_id and p.event_id = l.event_id and p.supersedes_record_id = l.purchase_record_id
      where l.team_id = new.team_id and l.event_id = new.event_id and l.settlement_version_id = new.id
    ) then
      raise exception 'settlement contains a superseded purchase record' using errcode = '23514';
    end if;
    if exists (
      select 1 from public.source_requests r where r.team_id = new.team_id and r.event_id = new.event_id
      and not exists (select 1 from public.booth_tasks t where (t.team_id, t.event_id, t.source_request_id) = (r.team_id, r.event_id, r.id) and t.archived_at is not null)
      and not exists (
        select 1 from public.purchase_records p where p.team_id = r.team_id and p.event_id = r.event_id
          and p.source_request_id = r.id and not exists (
            select 1 from public.purchase_records c
            where c.team_id = p.team_id and c.event_id = p.event_id and c.supersedes_record_id = p.id
          )
      )
    ) then
      raise exception 'every original request needs an explicit current result before finalization' using errcode = '23514';
    end if;
    if exists (
      select 1 from public.purchase_records p where p.team_id = new.team_id and p.event_id = new.event_id
      and not exists (select 1 from public.booth_tasks t where (t.team_id, t.event_id, t.id) = (p.team_id, p.event_id, p.task_id) and t.archived_at is not null)
      and not exists (select 1 from public.purchase_records c where c.team_id = p.team_id and c.event_id = p.event_id and c.supersedes_record_id = p.id)
      and not exists (
        select 1 from public.settlement_lines l where l.team_id = p.team_id and l.event_id = p.event_id
          and l.settlement_version_id = new.id and l.purchase_record_id = p.id
      )
    ) then
      raise exception 'settlement must include every current purchase result exactly once' using errcode = '23514';
    end if;
    new.total_minor := calculated_total::bigint;
  end if;
  return new;
end;
$$;

create or replace function private.guard_source_request() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if private.is_purging_event(old.event_id) then
      return old;
    end if;
    raise exception 'source request cannot be deleted' using errcode = '23514';
  end if;
  if (to_jsonb(new) - array['event_booth_id', 'resolution_note', 'resolved_at'])
      is distinct from (to_jsonb(old) - array['event_booth_id', 'resolution_note', 'resolved_at']) then
    raise exception 'original request is immutable; only explicit booth resolution may change' using errcode = '23514';
  end if;
  return new;
end;
$$;

create or replace function private.guard_template_version() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' and private.is_purging_event() then
    return old;
  end if;
  if old.status = 'published' then
    raise exception 'published template version is immutable' using errcode = '23514';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

create or replace function private.restore_undated_field_chat_room() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.is_purging_event(old.event_id) then
    return old;
  end if;
  if not exists (select 1 from public.event_days d where (d.team_id, d.event_id) = (old.team_id, old.event_id)) then
    insert into private.field_chat_rooms(team_id, event_id, kind) values (old.team_id, old.event_id, 'day')
      on conflict do nothing;
  end if;
  return old;
end;
$$;

-- ============================================================================
-- 2. Activity Lifecycle Schedule Evaluation & Automatic Status Transitions
-- ============================================================================

create or replace function private.event_effective_start_at(p_team_id uuid, p_event_id uuid) returns timestamptz
language plpgsql stable set search_path = '' as $$
declare
  v_starts_at timestamptz;
  v_day record;
begin
  select e.starts_at into v_starts_at
  from public.events e
  where (e.team_id, e.id) = (p_team_id, p_event_id);

  select d.day, d.open_time into v_day
  from public.event_days d
  where (d.team_id, d.event_id) = (p_team_id, p_event_id)
  order by d.day asc
  limit 1;

  if found then
    if v_day.open_time is not null then
      return (v_day.day + v_day.open_time) at time zone 'Asia/Tokyo';
    end if;
    if v_starts_at is not null and (v_starts_at at time zone 'Asia/Tokyo')::date <= v_day.day then
      return v_starts_at;
    end if;
    return (v_day.day + time '00:00:00') at time zone 'Asia/Tokyo';
  end if;
  return v_starts_at;
end;
$$;
revoke all on function private.event_effective_start_at(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function private.event_effective_end_at(p_team_id uuid, p_event_id uuid) returns timestamptz
language sql stable set search_path = '' as $$
  select private.customer_portal_event_end_at(p_team_id, p_event_id);
$$;
revoke all on function private.event_effective_end_at(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function private.compute_effective_event_status(
  p_status text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_now timestamptz default clock_timestamp()
) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_status in ('settling', 'archived') then p_status
    when p_ends_at is not null and p_now >= p_ends_at and p_status in ('draft', 'prepared', 'active') then 'closed'
    when p_starts_at is not null and p_now >= p_starts_at and p_status in ('draft', 'prepared') then 'active'
    else p_status
  end;
$$;
revoke all on function private.compute_effective_event_status(text, timestamptz, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;

create or replace function private.event_effective_status(
  p_team_id uuid,
  p_event_id uuid,
  p_now timestamptz default clock_timestamp()
) returns text
language sql stable set search_path = '' as $$
  select private.compute_effective_event_status(
    e.status,
    private.event_effective_start_at(e.team_id, e.id),
    private.event_effective_end_at(e.team_id, e.id),
    p_now
  )
  from public.events e
  where (e.team_id, e.id) = (p_team_id, p_event_id);
$$;
revoke all on function private.event_effective_status(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;

create or replace function private.sync_event_status(
  p_team_id uuid,
  p_event_id uuid,
  p_now timestamptz default clock_timestamp()
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_status text;
  v_next text;
begin
  select e.status into v_status
  from public.events e
  where (e.team_id, e.id) = (p_team_id, p_event_id)
  for update;
  if not found then return null; end if;

  v_next := private.compute_effective_event_status(
    v_status,
    private.event_effective_start_at(p_team_id, p_event_id),
    private.event_effective_end_at(p_team_id, p_event_id),
    p_now
  );
  if v_next is distinct from v_status then
    update public.events
    set status = v_next
    where (team_id, id) = (p_team_id, p_event_id);
  end if;
  return v_next;
end;
$$;
revoke all on function private.sync_event_status(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;

create or replace function private.sync_due_event_statuses(
  p_now timestamptz default clock_timestamp()
) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row record;
  v_next text;
  v_updated integer := 0;
begin
  for v_row in
    select e.team_id, e.id, e.status
    from public.events e
    where e.status in ('draft', 'prepared', 'active')
    order by e.id
    for update skip locked
  loop
    v_next := private.compute_effective_event_status(
      v_row.status,
      private.event_effective_start_at(v_row.team_id, v_row.id),
      private.event_effective_end_at(v_row.team_id, v_row.id),
      p_now
    );
    if v_next is distinct from v_row.status then
      update public.events
      set status = v_next
      where (team_id, id) = (v_row.team_id, v_row.id);
      v_updated := v_updated + 1;
    end if;
  end loop;
  return v_updated;
end;
$$;
revoke all on function private.sync_due_event_statuses(timestamptz)
  from public, anon, authenticated, service_role;

create index if not exists events_lifecycle_sync_idx
  on public.events (team_id, id)
  where status in ('draft', 'prepared', 'active');

-- Register minute-level background lifecycle sync job when pg_cron is present.
do $$
declare
  v_job record;
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    for v_job in select jobid from cron.job where jobname = 'sokubuy-event-lifecycle-sync' loop
      perform cron.unschedule(v_job.jobid);
    end loop;
    perform cron.schedule(
      'sokubuy-event-lifecycle-sync',
      '* * * * *',
      'select private.sync_due_event_statuses();'
    );
  end if;
end $$;

-- Sync status immediately after schedule / day-hour mutations.
create or replace function private.set_event_days(
  p_team_id uuid, p_event_id uuid, p_days date[], p_expected_revision bigint
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_previous date[];
  v_days date[];
begin
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id);
  if p_days is null or cardinality(p_days) > 366 or coalesce(array_ndims(p_days), 1) > 1
    or exists (select 1 from unnest(p_days) d(day) where d.day is null or d.day not between date '0001-01-01' and date '9999-12-31') then
    raise exception 'Provide up to 366 valid activity dates.' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct d.day order by d.day), '{}') into v_days from unnest(p_days) d(day);
  select coalesce(array_agg(d.day order by d.day), '{}') into v_previous from public.event_days d
    where (d.team_id, d.event_id) = (p_team_id, p_event_id);
  if v_days = v_previous then return private.event_days_row(p_team_id, p_event_id); end if;
  if p_expected_revision is distinct from v_event.event_days_revision then
    raise exception 'Activity dates changed.' using errcode = '40001';
  end if;
  if exists (select 1 from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
      and c.event_day is not null and not (c.event_day = any(v_days)))
    or exists (select 1 from private.map_drafts d where (d.team_id, d.event_id) = (p_team_id, p_event_id)
      and d.event_day is not null and not (d.event_day = any(v_days))) then
    raise exception 'An activity date in use by a map cannot be removed.' using errcode = '23503';
  end if;
  insert into public.event_days(team_id, event_id, day)
    select p_team_id, p_event_id, d.day from unnest(v_days) d(day)
    on conflict do nothing;
  delete from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id) and not (d.day = any(v_days));
  if cardinality(v_previous) = 0 then perform private.adopt_undated_event_maps(p_team_id, p_event_id, v_days[1]); end if;
  update public.events e set event_days_revision = e.event_days_revision + 1 where (e.team_id, e.id) = (p_team_id, p_event_id);
  if coalesce(current_setting('sokubuy.defer_lifecycle_sync', true), '') <> '1' then
    perform private.sync_event_status(p_team_id, p_event_id);
  end if;
  return private.event_days_row(p_team_id, p_event_id);
end;
$$;

create or replace function private.set_event_day_hours(
  p_team_id uuid, p_event_id uuid, p_day date, p_open_time text, p_close_time text, p_expected_revision bigint
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_day public.event_days%rowtype;
begin
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  if not private.valid_event_day_hours(p_open_time, p_close_time) then
    raise exception 'Provide two distinct local clock times or leave both blank.' using errcode = '22023';
  end if;
  select * into v_day from public.event_days d where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, p_day);
  if not found then raise exception 'The activity day is unavailable.' using errcode = '40001'; end if;
  if v_day.hours_revision > 0 and v_day.open_time is not distinct from p_open_time::time
    and v_day.close_time is not distinct from p_close_time::time then
    return private.event_day_hours_json(v_day);
  end if;
  if v_day.hours_revision is distinct from p_expected_revision then
    raise exception 'Activity day hours changed.' using errcode = '40001';
  end if;
  update public.event_days d set open_time = p_open_time::time, close_time = p_close_time::time, hours_revision = d.hours_revision + 1
    where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, p_day) returning * into v_day;
  perform private.sync_event_status(p_team_id, p_event_id);
  return private.event_day_hours_json(v_day);
end;
$$;

create or replace function private.set_event_schedule(
  p_team_id uuid, p_event_id uuid, p_days date[], p_hours jsonb, p_expected_revision bigint, p_expected_hour_revisions jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_previous_days date[];
  v_previous_hours jsonb;
  v_hour_revisions jsonb;
  v_prev_defer text := coalesce(current_setting('sokubuy.defer_lifecycle_sync', true), '');
begin
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;
  if p_days is null or cardinality(p_days) not between 1 and 366 or array_ndims(p_days) <> 1 or array_lower(p_days, 1) <> 1
    or exists (select 1 from unnest(p_days) with ordinality d(day, position)
      where d.day is null or d.day not between date '0001-01-01' and date '9999-12-31'
        or (d.position > 1 and d.day <= p_days[d.position::integer - 1]))
    or jsonb_typeof(p_hours) is distinct from 'array' or pg_column_size(p_hours) > 65536
    or jsonb_typeof(p_expected_hour_revisions) is distinct from 'object' or pg_column_size(p_expected_hour_revisions) > 65536
    or p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Provide ascending activity dates with their hours and revisions.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_hours) <> cardinality(p_days)
    or exists (select 1 from jsonb_array_elements(p_hours) h(value) where case jsonb_typeof(h.value)
      when 'null' then false
      when 'object' then jsonb_typeof(h.value->'openTime') is distinct from 'string'
        or jsonb_typeof(h.value->'closeTime') is distinct from 'string'
        or (h.value - 'openTime' - 'closeTime') <> '{}'::jsonb
        or not private.valid_event_day_hours(h.value->>'openTime', h.value->>'closeTime')
      else true end) then
    raise exception 'Provide two distinct local clock times or null per activity day.' using errcode = '22023';
  end if;
  select coalesce(array_agg(d.day order by d.day), '{}'),
    coalesce(jsonb_agg(case when d.open_time is null then 'null'::jsonb else
      jsonb_build_object('openTime', left(d.open_time::text, 5), 'closeTime', left(d.close_time::text, 5)) end order by d.day), '[]'),
    coalesce(jsonb_object_agg(to_char(d.day, 'YYYY-MM-DD'), d.hours_revision::text), '{}')
  into v_previous_days, v_previous_hours, v_hour_revisions
  from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id);

  if p_days = v_previous_days and p_hours = v_previous_hours then
    perform private.sync_event_status(p_team_id, p_event_id);
    return private.event_days_row(p_team_id, p_event_id);
  end if;
  if v_hour_revisions is distinct from p_expected_hour_revisions
    or not exists (select 1 from public.events e where (e.team_id, e.id, e.event_days_revision) = (p_team_id, p_event_id, p_expected_revision)) then
    raise exception 'The activity dates or hours changed.' using errcode = '40001';
  end if;

  perform set_config('sokubuy.defer_lifecycle_sync', '1', true);
  perform private.set_event_days(p_team_id, p_event_id, p_days, p_expected_revision);
  update public.event_days d set open_time = (h.value->>'openTime')::time,
    close_time = (h.value->>'closeTime')::time, hours_revision = d.hours_revision + 1
  from jsonb_array_elements(p_hours) with ordinality h(value, position)
  where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, p_days[h.position::integer])
    and (not (d.day = any(v_previous_days)) or (d.open_time, d.close_time) is distinct from
      ((h.value->>'openTime')::time, (h.value->>'closeTime')::time));
  perform set_config('sokubuy.defer_lifecycle_sync', v_prev_defer, true);
  if v_prev_defer <> '1' then
    perform private.sync_event_status(p_team_id, p_event_id);
  end if;
  return private.event_days_row(p_team_id, p_event_id);
end;
$$;

create or replace function private.create_activity_with_schedule(
  p_create_team boolean, p_operation_id uuid, p_team_id uuid,
  p_team_name text, p_event_name text, p_display_name text, p_days date[], p_hours jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_created jsonb;
  v_team uuid;
  v_event uuid;
  v_initial_hours jsonb;
  v_prev_defer text := coalesce(current_setting('sokubuy.defer_lifecycle_sync', true), '');
begin
  if jsonb_typeof(p_hours) is distinct from 'array' or pg_column_size(p_hours) > 65536 then
    raise exception 'Provide one pair of hours or null for each activity day.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_hours) is distinct from cardinality(p_days) then
    raise exception 'Provide one pair of hours or null for each activity day.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_array_elements(p_hours) h(value) where case jsonb_typeof(h.value)
    when 'null' then false
    when 'object' then jsonb_typeof(h.value->'openTime') is distinct from 'string'
      or jsonb_typeof(h.value->'closeTime') is distinct from 'string'
      or (h.value - 'openTime' - 'closeTime') <> '{}'::jsonb
      or not private.valid_event_day_hours(h.value->>'openTime', h.value->>'closeTime')
    else true end) then
    raise exception 'Provide two distinct local clock times per scheduled day.' using errcode = '22023';
  end if;

  perform set_config('sokubuy.defer_lifecycle_sync', '1', true);
  v_created := private.create_activity_with_days(
    p_create_team, p_operation_id, p_team_id, p_team_name, p_event_name, p_display_name, p_days
  );
  v_team := (v_created->>'teamId')::uuid;
  v_event := (v_created->>'eventId')::uuid;
  if (v_created->>'duplicate')::boolean then
    perform set_config('sokubuy.defer_lifecycle_sync', v_prev_defer, true);
    select i.hours into v_initial_hours from private.activity_initial_hours i where i.event_id = v_event;
    if v_initial_hours is distinct from p_hours then
      raise exception 'The operation ID was already used with different activity hours.' using errcode = '22023';
    end if;
    return v_created;
  end if;
  update public.event_days d set open_time = (h.value->>'openTime')::time, close_time = (h.value->>'closeTime')::time, hours_revision = 1
  from jsonb_array_elements(p_hours) with ordinality h(value, ordinal)
  where (d.team_id, d.event_id, d.day) = (v_team, v_event, p_days[h.ordinal::integer]);
  insert into private.activity_initial_hours(event_id, hours) values (v_event, p_hours);
  perform set_config('sokubuy.defer_lifecycle_sync', v_prev_defer, true);
  if v_prev_defer <> '1' then
    perform private.sync_event_status(v_team, v_event);
  end if;
  return v_created;
end;
$$;

-- ============================================================================
-- 3. Closed-Event Manager Continuity for Reconciliation & Settlement
-- ============================================================================
-- Once an event automatically (or manually) reaches 'closed', field runners
-- stop recording floor actions, while activity managers may continue recording
-- missing purchases, allocating pending booth receipts, reviewing/confirming
-- reconciliation lines, freezing daily ledgers, and finalizing settlement.
-- 'archived' blocks all ledger mutations for everyone.

create or replace function private.field_command_before_deferral_sync(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_effective_status text;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_demand private.task_booth_effective_requests%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_prev uuid;
  v_task_id uuid;
  v_task_version bigint;
  v_booth public.event_booths%rowtype;
  v_joined_id uuid;
  v_booth_id uuid;
  v_customer uuid;
  v_settlement uuid;
  v_version integer;
  v_total bigint;
  v_snapshot_hash text;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_item_name text;
  v_customer_name text;
  v_changes jsonb := '[]'::jsonb;
  v_response jsonb;
  v_revision bigint;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('record', 'mark', 'add', 'finalize') then
    raise exception 'Invalid field operation.' using errcode = '22023';
  end if;
  v_command_type := 'field_' || v_type;
  if not private.has_full_event_access(p_team_id, p_event_id, v_user)
    and not private.has_day_event_access(p_team_id, p_event_id, v_user) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_user]);
  if (v_type = 'finalize' and not private.can_manage_event(p_team_id, p_event_id))
    or (v_type <> 'finalize' and not private.has_full_event_access(p_team_id, p_event_id, v_user)
      and not private.has_day_event_access(p_team_id, p_event_id, v_user)) then
    raise exception 'The account cannot perform this operation.' using errcode = '42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if v_existing.actor_id <> v_user or v_existing.command_type <> v_command_type or v_existing.payload_hash <> v_hash then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    if not private.has_full_event_access(p_team_id, p_event_id, v_user) and (
      (v_type = 'add' and not private.can_operate_event_day(p_team_id, p_event_id, v_user,
        private.event_booth_day(p_team_id, p_event_id, coalesce((
          select j.booth_a_id from private.task_joined_booths j
          where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, (p_command->>'boothId')::uuid)
        ), (p_command->>'boothId')::uuid))))
      or (v_type in ('record', 'mark') and not private.can_operate_event_day(p_team_id, p_event_id, v_user,
        private.field_task_day(p_team_id, p_event_id, (p_command->>'taskId')::uuid)))
    ) then
      raise exception 'The activity day is unavailable.' using errcode = '42501';
    end if;
    if v_type = 'record' and v_existing.outcome = 'accepted' and not (v_existing.response ? 'taskVersion')
      and v_existing.response->>'taskId' = p_command->>'taskId' and v_existing.response->>'purchaseId' is not null then
      return v_existing.response || jsonb_build_object('taskVersion', ((p_command->>'version')::bigint + 1)::text);
    end if;
    return v_existing.response;
  end if;

  select * into strict v_event from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id);
  v_effective_status := private.compute_effective_event_status(
    v_event.status,
    private.event_effective_start_at(p_team_id, p_event_id),
    private.event_effective_end_at(p_team_id, p_event_id)
  );
  if v_effective_status = 'archived'
    or (v_effective_status = 'closed' and not (v_type in ('record', 'finalize') and private.can_manage_event(p_team_id, p_event_id)))
    or exists (
      select 1 from public.settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized'
    ) then
    raise exception 'The activity has finished.' using errcode = '23514';
  end if;

  if v_type = 'record' then
    v_task := private.field_task_for_write(p_team_id, p_event_id, p_command, null);
    v_task_id := v_task.id;
    v_quantity := private.field_integer(p_command->'quantity', 0, 1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode = '22023';
    end if;
    if p_command->'unitPriceMinor' <> 'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991);
      if v_price::numeric * v_quantity > 9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode = '22023';
      end if;
    end if;
    v_note := private.demand_text(p_command->'note', 0, 2000, 'purchase note');
    v_status := p_command->>'resultStatus';
    if v_status is null or v_status not in ('purchased', 'partial', 'unavailable', 'cancelled') then
      raise exception 'Choose a purchase result.' using errcode = '22023';
    end if;
    select * into strict v_demand from private.task_booth_effective_requests r
      where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
    select p.id into v_prev from private.field_latest_purchases(p_team_id, p_event_id) p where p.task_id = v_task.id;
    insert into public.purchase_records(team_id, event_id, task_id, source_request_id, quantity,
      unit_price_minor, result_status, note, supersedes_record_id, recorded_by)
    values (p_team_id, p_event_id, v_task.id, v_task.source_request_id, v_quantity, v_price, v_status, v_note, v_prev, v_user)
    returning * into v_purchase;
    update public.booth_tasks set execution_status = 'done', result_status = v_purchase.result_status,
      provisional_result = null, version = version + 1, updated_at = now(),
      exception_flags = array_remove(array[
        case when v_purchase.result_status = 'partial' then 'partial_purchase' end,
        case when v_quantity > v_demand.quantity_requested then 'over_purchase' end,
        case when v_quantity > 0 and v_price > v_demand.max_unit_price_minor then 'price_exceeds_limit' end
      ], null)
    where id = v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity', 'booth_task', 'entityId', v_task.id, 'action', 'upsert'),
      jsonb_build_object('entity', 'purchase_record', 'entityId', v_purchase.id, 'action', 'upsert')
    );
  elsif v_type = 'mark' then
    v_task := private.field_task_for_write(p_team_id, p_event_id, p_command, null);
    v_task_id := v_task.id;
    if v_task.execution_status = 'done' then
      raise exception 'A completed task cannot receive a provisional result.' using errcode = '40001';
    end if;
    v_status := p_command->>'mark';
    if not (p_command ? 'mark') or (v_status is not null and v_status not in ('partial', 'unavailable')) then
      raise exception 'Choose a provisional result.' using errcode = '22023';
    end if;
    update public.booth_tasks set provisional_result = v_status, version = version + 1, updated_at = now()
      where id = v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity', 'booth_task', 'entityId', v_task.id, 'action', 'upsert'));
  elsif v_type = 'add' then
    if v_effective_status = 'settling' then
      raise exception 'The activity no longer accepts new requests.' using errcode = '23514';
    end if;
    v_booth_id := (p_command->>'boothId')::uuid;
    select j.id, j.booth_a_id into v_joined_id, v_booth_id from private.task_joined_booths j
      where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_booth_id);
    if not found then v_booth_id := (p_command->>'boothId')::uuid; end if;
    select * into v_booth from public.event_booths b
      where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_booth_id);
    if not found then raise exception 'Select a booth from the published activity map.' using errcode = '22023'; end if;
    if not private.can_operate_event_day(p_team_id, p_event_id, v_user,
      private.event_booth_day(p_team_id, p_event_id, v_booth.id)) then
      raise exception 'The activity booth is unavailable.' using errcode = '42501';
    end if;
    if p_command ? 'joinedBoothId' then
      if v_joined_id is not null or jsonb_typeof(p_command->'joinedBoothId') is distinct from 'string' then
        raise exception 'Select the two halves of the same booth.' using errcode = '22023';
      end if;
      v_joined_id := private.ensure_task_joined_booth(v_booth, (p_command->>'joinedBoothId')::uuid);
    end if;
    perform private.check_task_booth_overlap(p_team_id, p_event_id, v_booth.id, v_joined_id, null);
    v_item_name := btrim(private.demand_text(p_command->'itemName', 1, 300, 'item name'));
    v_customer_name := btrim(private.demand_text(p_command->'customerName', 1, 200, 'customer name'));
    v_note := private.demand_text(p_command->'note', 0, 2000, 'request note');
    v_quantity := private.field_integer(p_command->'quantity', 1, 1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode = '22023';
    end if;
    if p_command->'unitPriceMinor' <> 'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991);
    end if;
    insert into private.demand_customers(team_id, source_system, customer_ref, display_name)
      values (p_team_id, 'stallrun.field.temporary', p_event_id::text || ':' || p_operation_id::text, v_customer_name) returning id into v_customer;
    insert into public.source_requests(team_id, event_id, source_system, external_request_id, raw_payload, payload_hash,
      requested_booth_code, item_name, note, quantity_requested, max_unit_price_minor, event_booth_id, resolved_at, customer_id, unit_label, joined_booth_id)
    values (p_team_id, p_event_id, 'stallrun.field.temporary', p_operation_id::text, p_command, v_hash, v_booth.normalized_booth_code,
      v_item_name, nullif(v_note, ''), v_quantity, v_price, v_booth.id, now(), v_customer, '件', v_joined_id)
    returning * into v_request;
    insert into public.booth_tasks(team_id, event_id, source_request_id, event_booth_id)
      values (p_team_id, p_event_id, v_request.id, v_booth.id) returning id into v_task_id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity', 'source_request', 'entityId', v_request.id, 'action', 'upsert'),
      jsonb_build_object('entity', 'booth_task', 'entityId', v_task_id, 'action', 'upsert')
    );
  else
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' then
      raise exception 'The activity changed. Review the latest settlement before confirming.' using errcode = '40001';
    end if;
    select coalesce(max(s.version), 0) + 1 into v_version from public.settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id);
    insert into public.settlement_versions(team_id, event_id, version, based_on_revision)
      values (p_team_id, p_event_id, v_version, v_event.last_revision) returning id into v_settlement;
    insert into public.settlement_lines(team_id, event_id, settlement_version_id, purchase_record_id, source_request_id)
      select p_team_id, p_event_id, v_settlement, p.id, p.source_request_id
      from private.field_latest_purchases(p_team_id, p_event_id) p;
    select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_object(
      'purchaseRecordId', l.purchase_record_id, 'sourceRequestId', l.source_request_id, 'quantity', l.quantity,
      'unitPriceMinor', l.unit_price_minor, 'request', l.request_snapshot
    ) order by l.source_request_id), '[]'::jsonb)::text, 'UTF8')), 'hex')
      into v_snapshot_hash from public.settlement_lines l where l.settlement_version_id = v_settlement;
    update public.settlement_versions set status = 'finalized', finalized_by = v_user, finalized_at = now(),
      snapshot_hash = v_snapshot_hash, total_minor = 0 where id = v_settlement returning total_minor into v_total;
    v_changes := jsonb_build_array(jsonb_build_object('entity', 'settlement_version', 'entityId', v_settlement, 'action', 'upsert'));
  end if;

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command_type, v_changes) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision', v_revision::text, 'taskId', v_task_id, 'taskVersion', v_task_version::text, 'purchaseId', v_purchase.id,
    'settlementId', v_settlement, 'totalMinor', v_total
  ));
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_user, v_command_type, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$$;

create or replace function private.allocate_field_booth_purchase(
  p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_operation_id uuid,
  p_receipt_id uuid, p_expected_revision text, p_quantities jsonb, p_unallocated jsonb default '{}'::jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  r private.field_booth_purchase_receipts%rowtype;
  expected_ids uuid[];
  submitted_ids uuid[];
  m private.field_booth_purchase_members%rowtype;
  product jsonb;
  replay jsonb;
  v_unalloc bigint;
  v_status text;
  kind constant text := 'field_booth_allocate';
  digest text := encode(sha256(convert_to(
    (case when coalesce(p_unallocated, '{}'::jsonb) = '{}'::jsonb then jsonb_build_array(p_receipt_id, p_expected_revision, p_quantities)
      else jsonb_build_array(p_receipt_id, p_expected_revision, p_quantities, p_unallocated) end)::text, 'UTF8')), 'hex');
begin
  if actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode = '42501'; end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[actor]);
  select * into r from private.field_booth_purchase_receipts where (team_id, event_id, id) = (p_team_id, p_event_id, p_receipt_id);
  if not found or private.can_operate_event_day(p_team_id, p_event_id, actor, r.event_day) is not true then
    raise exception 'Activity day unavailable.' using errcode = '42501';
  end if;
  replay := private.booth_operation_replay(p_team_id, p_event_id, p_operation_id, actor, kind, digest);
  if replay is not null then return replay; end if;
  select array_agg(task_id order by task_id) into expected_ids from private.field_booth_purchase_members
    where receipt_id = r.id and active and quantity is null;
  if r.revision::text is distinct from p_expected_revision or expected_ids is null then
    raise exception 'Allocation changed.' using errcode = '40001';
  end if;
  v_status := private.event_effective_status(p_team_id, p_event_id);
  if v_status = 'archived'
    or (v_status = 'closed' and not private.can_manage_event(p_team_id, p_event_id))
    or private.field_settlement_day_frozen(p_team_id, p_event_id, r.event_day) then
    raise exception 'Activity closed.' using errcode = '23514';
  end if;
  if jsonb_typeof(p_quantities) is distinct from 'object' then raise exception 'Allocation required.' using errcode = '22023'; end if;
  select array_agg(key::uuid order by key::uuid) into submitted_ids from jsonb_object_keys(p_quantities) key;
  if submitted_ids is distinct from expected_ids then raise exception 'Provide all pending quantities.' using errcode = '22023'; end if;
  if jsonb_typeof(coalesce(p_unallocated, '{}'::jsonb)) <> 'object' then
    raise exception 'Unallocated quantities must be an object.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_unallocated) k where not exists (
    select 1 from private.field_booth_purchase_members member where member.receipt_id = r.id
      and member.task_id = any(expected_ids) and member.product_key = k)) then
    raise exception 'Unknown pending product.' using errcode = '22023';
  end if;
  for m in select * from private.field_booth_purchase_members where receipt_id = r.id and task_id = any(expected_ids) loop
    update private.field_booth_purchase_members set quantity = private.field_integer(p_quantities->m.task_id::text, 0, 1000000)
      where receipt_id = r.id and task_id = m.task_id;
  end loop;
  for product in select p from jsonb_array_elements(r.products) p where exists (
    select 1 from private.field_booth_purchase_members member
    where member.receipt_id = r.id and member.product_key = p->>'key' and member.task_id = any(expected_ids)
  ) loop
    v_unalloc := case when p_unallocated ? (product->>'key') then
      private.field_integer(p_unallocated->(product->>'key'), 0, 1000000) else 0 end;
    if v_unalloc + (select sum(quantity) from private.field_booth_purchase_members where receipt_id = r.id and product_key = product->>'key' and active)
       is distinct from (product->>'quantity')::bigint then
      raise exception 'Allocated quantity differs from purchase.' using errcode = '22023';
    end if;
    perform private.materialize_booth_product(r, product);
  end loop;
  return private.finish_booth_purchase_operation(r, p_operation_id, actor, kind, digest, expected_ids);
end;
$$;

create or replace function private.field_booth_expense_review(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  r private.field_booth_purchase_receipts%rowtype;
  last_review private.field_booth_expense_reviews%rowtype;
  action text := p_command->>'type';
  kind text := 'field_reconciliation_' || action;
  digest text := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  v_status text;
  response jsonb;
  rev bigint;
  amount bigint;
  note text;
begin
  perform private.lock_member_scope(p_team_id, p_event_id, array[actor]);
  select * into r from private.field_booth_purchase_receipts where (team_id, event_id, id) = (p_team_id, p_event_id, (p_command->>'taskId')::uuid) and has_booth_expense;
  if not found or private.can_operate_event_day(p_team_id, p_event_id, actor, r.event_day) is not true then
    raise exception 'Day unavailable.' using errcode = '42501';
  end if;
  response := private.booth_operation_replay(p_team_id, p_event_id, p_operation_id, actor, kind, digest);
  if response is not null then return response; end if;
  if not exists (select 1 from private.field_booth_purchase_members m where m.receipt_id = r.id and m.active) then
    raise exception 'Receipt replaced.' using errcode = '40001';
  end if;
  v_status := private.event_effective_status(p_team_id, p_event_id);
  if private.field_settlement_day_frozen(p_team_id, p_event_id, r.event_day)
    or v_status = 'archived' then
    raise exception 'Ledger is closed.' using errcode = '23514';
  end if;
  if action is null or action not in ('confirm', 'propose') or (p_command->>'purchaseId')::uuid is distinct from r.id then
    raise exception 'Invalid booth expense command.' using errcode = '22023';
  end if;
  select * into last_review from private.field_booth_expense_reviews where receipt_id = r.id order by revision desc limit 1;
  if last_review.revision::text is distinct from p_command->>'reviewRevision' or (action = 'confirm' and last_review.action = 'confirm') then
    raise exception 'Ledger changed.' using errcode = '40001';
  end if;
  if action = 'propose' then
    if private.field_integer(p_command->'quantity', 1, 1) <> 1 or p_command->'cancelled' is distinct from 'false'::jsonb or not (p_command ? 'unitPriceMinor') then
      raise exception 'A booth expense is one payment.' using errcode = '22023';
    end if;
    amount := case when p_command->'unitPriceMinor' <> 'null'::jsonb then private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991) end;
    note := private.demand_text(p_command->'note', 0, 2000, 'expense note');
  elsif last_review.action = 'propose' then
    amount := last_review.amount_minor; note := last_review.note;
  else
    amount := r.amount_minor; note := r.note;
  end if;
  insert into public.event_changes(team_id, event_id, op_id, command_type, changes) values (p_team_id, p_event_id, p_operation_id, kind,
    jsonb_build_array(jsonb_build_object('entity', 'booth_expense', 'entityId', r.id, 'action', 'upsert', 'eventDay', r.event_day))) returning revision into rev;
  insert into private.field_booth_expense_reviews(receipt_id, revision, action, amount_minor, note, actor_id) values (r.id, rev, action, amount, note, actor);
  response := jsonb_build_object('revision', rev::text, 'taskId', r.id);
  insert into public.operation_receipts(team_id, event_id, actor_id, op_id, command_type, outcome, revision, response, payload_hash)
    values (p_team_id, p_event_id, actor, p_operation_id, kind, 'accepted', rev, response, digest);
  return response;
end;
$$;

create or replace function private.field_booth_unallocated_review(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  u private.field_booth_unallocated_items%rowtype;
  r private.field_booth_purchase_receipts%rowtype;
  head private.field_booth_unallocated_reviews%rowtype;
  action text := p_command->>'type';
  kind text := 'field_reconciliation_' || action;
  digest text := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  v_status text;
  quantity integer;
  price bigint;
  amount numeric;
  cancelled boolean := false;
  note text;
  rev bigint;
  response jsonb;
begin
  if p_operation_id is null or action is null or action not in ('confirm', 'propose')
    or not (p_command ? 'reviewRevision') or jsonb_typeof(p_command->'reviewRevision') not in ('string', 'null') then
    raise exception 'Invalid unallocated item review.' using errcode = '22023';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[actor]);
  select item.* into u from private.field_booth_unallocated_items item
    where (item.team_id, item.event_id, item.id) = (p_team_id, p_event_id, (p_command->>'taskId')::uuid);
  select receipt.* into r from private.field_booth_purchase_receipts receipt where receipt.id = u.receipt_id;
  if r.id is null or private.can_operate_event_day(p_team_id, p_event_id, actor, r.event_day) is not true then
    raise exception 'Day unavailable.' using errcode = '42501';
  end if;
  response := private.booth_operation_replay(p_team_id, p_event_id, p_operation_id, actor, kind, digest);
  if response is not null then return response; end if;
  if (p_command->>'purchaseId')::uuid is distinct from r.id or not exists (
    select 1 from private.field_booth_purchase_members m
    where m.receipt_id = r.id and m.product_key = u.product_key and m.active
  ) then
    raise exception 'Receipt replaced.' using errcode = '40001';
  end if;
  v_status := private.event_effective_status(p_team_id, p_event_id);
  if private.field_settlement_day_frozen(p_team_id, p_event_id, r.event_day)
    or v_status = 'archived' then
    raise exception 'Ledger is closed.' using errcode = '23514';
  end if;
  select * into head from private.field_booth_unallocated_reviews x
    where x.unallocated_id = u.id order by x.revision desc limit 1;
  if head.revision::text is distinct from p_command->>'reviewRevision' or (action = 'confirm' and head.action = 'confirm') then
    raise exception 'Ledger changed.' using errcode = '40001';
  end if;
  if action = 'propose' then
    quantity := private.field_integer(p_command->'quantity', 0, 1000000);
    if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean'
      or (quantity > 0 and p_command->'cancelled' <> 'false'::jsonb) then
      raise exception 'Invalid price or cancellation state.' using errcode = '22023';
    end if;
    price := case when p_command->'unitPriceMinor' <> 'null'::jsonb then private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991) end;
    cancelled := (p_command->>'cancelled')::boolean;
    note := private.demand_text(p_command->'note', 0, 2000, 'reconciliation note');
  elsif head.action = 'propose' then
    quantity := head.quantity; price := head.unit_price_minor; amount := head.amount_minor;
    cancelled := head.cancelled; note := head.note;
  else
    quantity := u.quantity; price := u.unit_price_minor; amount := u.amount_minor; note := r.note;
  end if;
  amount := case when quantity = 0 then 0 when action = 'confirm' and amount is not null then amount
    when price is not null then quantity::numeric * price end;
  if amount > 9007199254740991 then raise exception 'Purchase amount is outside the accepted range.' using errcode = '22023'; end if;
  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, kind, jsonb_build_array(jsonb_build_object(
      'entity', 'booth_unallocated_item', 'entityId', u.id, 'action', 'upsert', 'eventDay', r.event_day))) returning revision into rev;
  insert into private.field_booth_unallocated_reviews(unallocated_id, revision, action, quantity, unit_price_minor, amount_minor, cancelled, note, actor_id)
    values (u.id, rev, action, quantity, price, amount, cancelled, note, actor);
  response := jsonb_build_object('revision', rev::text, 'taskId', u.id);
  insert into public.operation_receipts(team_id, event_id, actor_id, op_id, command_type, outcome, revision, response, payload_hash)
    values (p_team_id, p_event_id, actor, p_operation_id, kind, 'accepted', rev, response, digest);
  return response;
end;
$$;

create or replace function private.field_reconciliation_command(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_action text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_task public.booth_tasks%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_head private.field_reconciliation_entries%rowtype;
  v_event_day date;
  v_effective_status text;
  v_requested integer;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_action is null or v_action not in ('propose', 'confirm')
    or jsonb_typeof(p_command->'taskId') is distinct from 'string'
    or jsonb_typeof(p_command->'purchaseId') is distinct from 'string'
    or not (p_command ? 'reviewRevision') or jsonb_typeof(p_command->'reviewRevision') not in ('string', 'null')
    or coalesce(p_command->>'reviewRevision', '1') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'Invalid reconciliation operation.' using errcode = '22023';
  end if;
  if private.has_full_event_access(p_team_id, p_event_id, v_user) is not true
    and private.has_day_event_access(p_team_id, p_event_id, v_user) is not true then
    raise exception 'The activity day is unavailable.' using errcode = '42501';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_user]);
  select t.* into v_task from public.booth_tasks t
    where (t.team_id, t.event_id, t.id) = (p_team_id, p_event_id, (p_command->>'taskId')::uuid);
  v_event_day := private.field_task_day(p_team_id, p_event_id, v_task.id);
  if v_task.id is null or v_task.archived_at is not null or private.can_operate_event_day(p_team_id, p_event_id, v_user, v_event_day) is not true then
    raise exception 'The activity day is unavailable.' using errcode = '42501';
  end if;

  v_command_type := 'field_reconciliation_' || v_action;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_existing.actor_id, v_existing.command_type, v_existing.payload_hash) <> (v_user, v_command_type, v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return v_existing.response;
  end if;

  v_effective_status := private.event_effective_status(p_team_id, p_event_id);
  if v_effective_status = 'archived' then
    raise exception 'Ledger is closed.' using errcode = '23514';
  end if;

  select p.* into v_purchase from private.field_latest_purchases(p_team_id, p_event_id) p where p.task_id = v_task.id;
  if v_purchase.id is distinct from (p_command->>'purchaseId')::uuid then
    raise exception 'The purchase record changed. Review the latest ledger line.' using errcode = '40001';
  end if;
  select x.* into v_head from private.field_reconciliation_entries x
    where (x.team_id, x.event_id, x.task_id, x.purchase_record_id) = (p_team_id, p_event_id, v_task.id, v_purchase.id)
    order by x.revision desc limit 1;
  if v_head.revision::text is distinct from p_command->>'reviewRevision'
    or (v_action = 'confirm' and v_head.action = 'confirm') then
    raise exception 'The reconciliation changed. Review the latest ledger line.' using errcode = '40001';
  end if;

  if v_action = 'propose' then
    v_quantity := private.field_integer(p_command->'quantity', 0, 1000000);
    if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
      raise exception 'Provide the unit price or an explicit null and the cancellation state.' using errcode = '22023';
    end if;
    if p_command->'unitPriceMinor' <> 'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991);
      if v_price::numeric * v_quantity > 9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode = '22023';
      end if;
    end if;
    select r.quantity_requested into strict v_requested from private.task_booth_effective_requests r
      where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
    v_status := case when v_quantity = 0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
      when v_quantity < v_requested then 'partial' else 'purchased' end;
    v_note := private.demand_text(p_command->'note', 0, 2000, 'reconciliation note');
  elsif v_head.action = 'propose' then
    v_quantity := v_head.quantity;
    v_price := v_head.unit_price_minor;
    v_status := v_head.result_status;
    v_note := v_head.note;
  else
    v_quantity := v_purchase.quantity;
    v_price := v_purchase.unit_price_minor;
    v_status := v_purchase.result_status;
    v_note := v_purchase.note;
  end if;

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command_type, jsonb_build_array(jsonb_build_object(
      'entity', 'field_reconciliation', 'entityId', v_task.id, 'eventDay', v_event_day, 'action', 'upsert')))
    returning revision into v_revision;
  insert into private.field_reconciliation_entries(team_id, event_id, revision, previous_revision, task_id, source_request_id,
    purchase_record_id, action, quantity, unit_price_minor, result_status, note, actor_id)
    values (p_team_id, p_event_id, v_revision, v_head.revision, v_task.id, v_task.source_request_id,
      v_purchase.id, v_action, v_quantity, v_price, v_status, v_note, v_user);
  v_response := jsonb_build_object('revision', v_revision::text, 'taskId', v_task.id);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_user, v_command_type, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$$;

create or replace function private.field_formal_settlement_command(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_action text := p_command->>'type';
  v_command_type text := 'field_formal_settlement_' || v_action;
  v_event public.events%rowtype;
  v_effective_status text;
  v_existing public.operation_receipts%rowtype;
  v_hash text;
  v_day date;
  v_head private.field_settlement_versions%rowtype;
  v_proposal private.field_settlement_proposals%rowtype;
  v_proposal_id uuid;
  v_version_id uuid;
  v_lines jsonb;
  v_adjustments jsonb;
  v_blockers jsonb;
  v_task uuid;
  v_before jsonb;
  v_after jsonb;
  v_quantity bigint;
  v_unit_price bigint;
  v_actual numeric;
  v_planned numeric;
  v_result text;
  v_reason text;
  v_booth_code text;
  v_actor_name text;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or
    v_action is null or v_action not in ('freeze', 'propose', 'propose_transfer', 'approve', 'reject') then
    raise exception 'Invalid formal settlement operation.' using errcode = '22023';
  end if;
  if not private.has_full_event_access(p_team_id, p_event_id, v_actor)
    and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if v_action in ('freeze', 'approve', 'reject') and not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'Only an activity manager can confirm a formal settlement.' using errcode = '42501';
  end if;
  select * into strict v_event from public.events a where (a.team_id, a.id) = (p_team_id, p_event_id);

  if v_action in ('freeze', 'propose', 'propose_transfer') then
    if not (p_command ? 'day') or jsonb_typeof(p_command->'day') not in ('string', 'null')
      or (p_command->>'day' is not null and p_command->>'day' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Select an activity day.' using errcode = '22023';
    end if;
    v_day := (p_command->>'day')::date;
    if not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_day) then
      raise exception 'The activity day is unavailable.' using errcode = '42501';
    end if;
  else
    select * into v_proposal from private.field_settlement_proposals p
    where (p.team_id, p.event_id, p.id) = (p_team_id, p_event_id, (p_command->>'proposalId')::uuid);
    if not found then raise exception 'The settlement proposal is unavailable.' using errcode = '42501'; end if;
    v_proposal_id := v_proposal.id;
    v_day := v_proposal.day;
    v_task := v_proposal.task_id;
  end if;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_existing.actor_id, v_existing.command_type, v_existing.payload_hash) <> (v_actor, v_command_type, v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return v_existing.response;
  end if;

  v_effective_status := private.compute_effective_event_status(
    v_event.status,
    private.event_effective_start_at(p_team_id, p_event_id),
    private.event_effective_end_at(p_team_id, p_event_id)
  );
  if v_effective_status = 'archived' then
    raise exception 'Ledger is closed.' using errcode = '23514';
  end if;

  v_head := private.field_settlement_head(p_team_id, p_event_id, v_day);
  if v_action = 'freeze' then
    if exists (select 1 from public.settlement_versions s where (s.team_id, s.event_id, s.status) = (p_team_id, p_event_id, 'finalized')) then
      raise exception 'This event already has an immutable event-wide settlement.' using errcode = '23514';
    end if;
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' or v_head.id is not null then
      raise exception 'The daily ledger has changed or already been frozen.' using errcode = '40001';
    end if;
    if v_day is not null and not exists (select 1 from public.event_days d
      where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, v_day)) then
      raise exception 'Select an existing activity day.' using errcode = '22023';
    end if;
    v_lines := private.field_settlement_day_lines(v_day,
      private.field_reconciliation_report(p_team_id, p_event_id, v_day)->'lines');
    if v_day is null and jsonb_array_length(v_lines) = 0 and exists (select 1 from public.event_days d
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)) then
      raise exception 'This activity does not have an undated ledger.' using errcode = '22023';
    end if;
    v_blockers := private.field_settlement_blockers(v_lines);
    if (v_blockers->>'unrecorded')::integer + (v_blockers->>'unpriced')::integer + (v_blockers->>'unconfirmed')::integer > 0 then
      raise exception 'Complete missing purchases, prices and confirmations first.' using errcode = '23514';
    end if;
    v_version_id := private.write_field_settlement_version(p_team_id, p_event_id, v_day, 'freeze', null, v_actor, null,
      private.field_settlement_snapshot_lines(p_team_id, p_event_id, v_lines),
      private.field_settlement_initial_adjustments(p_team_id, p_event_id, v_day));
  elsif v_action in ('propose', 'propose_transfer') then
    if v_head.id is null or v_head.id::text is distinct from p_command->>'baseVersionId' then
      raise exception 'The settlement version is no longer current.' using errcode = '40001';
    end if;
    v_task := (p_command->>'taskId')::uuid;
    select l into v_before from jsonb_array_elements(v_head.lines) l where l->>'taskId' = v_task::text;
    if v_before is null then raise exception 'This task is outside the daily settlement.' using errcode = '42501'; end if;
    v_reason := btrim(private.demand_text(p_command->'reason', 1, 1000, 'reason'));
    if v_reason = '' then raise exception 'Explain why the formal ledger should change.' using errcode = '22023'; end if;
    if v_action = 'propose_transfer' then
      v_proposal_id := private.propose_field_settlement_transfer(p_team_id, p_event_id, p_operation_id, v_actor, p_command);
    else
      v_quantity := private.field_integer(p_command->'quantity', 0, 1000000);
      if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
        raise exception 'Provide quantity, unit price and cancellation state.' using errcode = '22023';
      end if;
      if p_command->'unitPriceMinor' <> 'null'::jsonb then
        v_unit_price := private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991);
      end if;
      if v_quantity > 0 and v_unit_price is null then raise exception 'Provide the actual unit price.' using errcode = '22023'; end if;
      v_actual := case when v_quantity = 0 then 0 else v_quantity::numeric * v_unit_price end;
      if v_actual > 9007199254740991 then raise exception 'Purchase amount is outside the accepted range.' using errcode = '22023'; end if;
      v_result := case when v_quantity = 0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
        when v_quantity < (v_before->>'quantityRequested')::integer then 'partial' else 'purchased' end;
      v_booth_code := v_before->>'boothCode';
      if p_command ? 'boothCode' then
        v_booth_code := private.normalize_field_booth_text(private.demand_text(p_command->'boothCode', 1, 80, 'booth code'));
        if v_booth_code = '' or v_booth_code ~ '[[:cntrl:]]' then
          raise exception 'Enter a booth code.' using errcode = '22023';
        end if;
      end if;
      if (v_before->>'quantity')::bigint = v_quantity and (v_before->>'unitPriceMinor')::bigint is not distinct from v_unit_price
        and v_before->>'resultStatus' = v_result and v_booth_code is not distinct from v_before->>'boothCode' then
        raise exception 'At least one ledger value must change.' using errcode = '22023';
      end if;
      v_planned := (v_before->>'plannedMinor')::numeric;
      v_after := v_before || jsonb_build_object('quantity', v_quantity, 'unitPriceMinor', v_unit_price, 'actualMinor', v_actual::text,
        'correctionMinor', (v_actual - v_planned)::text, 'resultStatus', v_result);
      if v_booth_code is distinct from v_before->>'boothCode' then
        v_after := v_after || jsonb_build_object('boothCode', v_booth_code, 'boothId', null, 'boothName', null);
      end if;
      select coalesce(nullif(m.display_name, ''), '成员') into strict v_actor_name
      from public.team_members m where (m.team_id, m.user_id) = (p_team_id, v_actor);
      insert into private.field_settlement_proposals(
        team_id, event_id, day, task_id, base_version_id, kind, reason, previous_line, next_line, created_by, created_by_name
      ) values (p_team_id, p_event_id, v_day, v_task, v_head.id, 'correction', v_reason, v_before, v_after, v_actor, v_actor_name)
      returning id into v_proposal_id;
    end if;
  else
    if exists (select 1 from private.field_settlement_resolutions r where r.proposal_id = v_proposal_id) then
      raise exception 'The proposal is already resolved.' using errcode = '40001';
    end if;
    if v_action = 'approve' then
      if v_head.id is distinct from v_proposal.base_version_id then
        raise exception 'The proposal refers to an older settlement version.' using errcode = '40001';
      end if;
      if v_proposal.kind = 'transfer' then
        v_version_id := private.approve_field_settlement_transfer(p_team_id, p_event_id, p_operation_id, v_actor, v_proposal);
      else
        select jsonb_agg(case when l->>'taskId' = v_task::text then v_proposal.next_line else l end order by ordinal)
          into v_lines from jsonb_array_elements(v_head.lines) with ordinality as entries(l, ordinal);
        v_adjustments := jsonb_build_array(jsonb_build_object(
          'taskId', v_task, 'kind', 'correction', 'previousActualMinor', v_proposal.previous_line->>'actualMinor',
          'nextActualMinor', v_proposal.next_line->>'actualMinor',
          'previousBoothCode', v_proposal.previous_line->>'boothCode', 'nextBoothCode', v_proposal.next_line->>'boothCode',
          'deltaMinor', ((v_proposal.next_line->>'actualMinor')::numeric - (v_proposal.previous_line->>'actualMinor')::numeric)::text));
        v_version_id := private.write_field_settlement_version(p_team_id, p_event_id, v_day, 'correction', v_proposal.reason,
          v_actor, v_head.id, v_lines, v_adjustments);
      end if;
    end if;
    insert into private.field_settlement_resolutions(proposal_id, resolved_by, action, version_id)
      values (v_proposal_id, v_actor, v_action, v_version_id);
  end if;

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes, created_at)
    values (p_team_id, p_event_id, p_operation_id, v_command_type, jsonb_build_array(jsonb_build_object(
      'entity', case when v_task is null then 'field_settlement_version' else 'field_reconciliation' end,
      'entityId', coalesce(v_task, v_version_id), 'taskId', v_task, 'eventDay', v_day, 'action', 'upsert',
      'boothCode', coalesce(v_before->>'boothCode', v_proposal.previous_line->>'boothCode'),
      'settlementVersionId', v_version_id, 'proposalId', v_proposal_id)), clock_timestamp()) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision', v_revision::text, 'versionId', v_version_id, 'proposalId', v_proposal_id));
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command_type, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$$;

-- ============================================================================
-- 4. Standalone Team Creation RPC (Replaces Simultaneous Team+Event Flow)
-- ============================================================================

create or replace function private.create_team(
  p_operation_id uuid, p_team_name text, p_display_name text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_team_name text := btrim(p_team_name);
  v_display_name text := btrim(p_display_name);
  v_payload jsonb;
  v_receipt private.team_creation_receipts%rowtype;
  v_team_id uuid;
  v_current_name text;
begin
  if p_operation_id is null
    or v_team_name is null or length(v_team_name) not between 1 and 120 or v_team_name ~ '[[:cntrl:]]'
    or v_display_name is null or length(v_display_name) not between 1 and 80 or v_display_name ~ '[[:cntrl:]]' then
    raise exception 'Provide a valid operation ID, team name and display name.' using errcode = '22023';
  end if;

  v_payload := jsonb_build_object('teamName', v_team_name, 'displayName', v_display_name);
  perform pg_advisory_xact_lock(hashtextextended('stallrun.team-create/' || v_user::text || '/' || p_operation_id::text, 0));

  select * into v_receipt
  from private.team_creation_receipts r
  where (r.user_id, r.operation_id) = (v_user, p_operation_id);
  if found then
    if v_receipt.payload is distinct from v_payload then
      raise exception 'The operation ID was already used with different team content.' using errcode = '22023';
    end if;
    select t.name into v_current_name
    from public.teams t
    join public.team_members m on (m.team_id, m.user_id) = (t.id, v_user)
    where t.id = v_receipt.team_id and m.status = 'active' and m.membership_kind = 'member';
    if not found then
      raise exception 'The account no longer has access to this team.' using errcode = '42501';
    end if;
    return jsonb_build_object('teamId', v_receipt.team_id, 'teamName', v_current_name, 'duplicate', true);
  end if;

  insert into public.teams(name, created_by)
    values (v_team_name, v_user)
    returning id into v_team_id;
  insert into public.team_members(team_id, user_id, role, status, display_name, membership_kind)
    values (v_team_id, v_user, 'owner', 'active', v_display_name, 'member');
  insert into private.team_creation_receipts(user_id, operation_id, payload, team_id)
    values (v_user, p_operation_id, v_payload, v_team_id);

  return jsonb_build_object('teamId', v_team_id, 'teamName', v_team_name, 'duplicate', false);
end;
$$;

create or replace function public.create_team(
  p_operation_id uuid, p_team_name text, p_display_name text
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.create_team(p_operation_id, p_team_name, p_display_name);
$$;

-- ============================================================================
-- 5. Activity Record Inspection, Lifecycle Permission, Management & Purge RPCs
-- ============================================================================

create or replace function private.event_record_counts(p_team_id uuid, p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tasks integer := 0;
  v_purchases integer := 0;
  v_settlements integer := 0;
begin
  select (
    coalesce((
      select count(*)::integer from public.booth_tasks t
      where (t.team_id, t.event_id) = (p_team_id, p_event_id)
    ), 0)
    + coalesce((
      select count(*)::integer from public.source_requests r
      where (r.team_id, r.event_id) = (p_team_id, p_event_id)
        and not exists (
          select 1 from public.booth_tasks t
          where (t.team_id, t.event_id, t.source_request_id) = (r.team_id, r.event_id, r.id)
        )
    ), 0)
  ) into v_tasks;

  select (
    coalesce((
      select count(*)::integer from public.purchase_records p
      where (p.team_id, p.event_id) = (p_team_id, p_event_id)
    ), 0)
    + coalesce((
      select count(*)::integer from private.field_booth_purchase_receipts r
      where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    ), 0)
  ) into v_purchases;

  select (
    coalesce((
      select count(*)::integer from public.settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id)
    ), 0)
    + coalesce((
      select count(*)::integer from private.field_settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id)
    ), 0)
    + coalesce((
      select count(*)::integer from private.field_reconciliation_entries e
      where (e.team_id, e.event_id) = (p_team_id, p_event_id)
    ), 0)
    + coalesce((
      select count(*)::integer from private.field_settlement_proposals p
      where (p.team_id, p.event_id) = (p_team_id, p_event_id)
    ), 0)
    + coalesce((
      select count(*)::integer from private.field_booth_expense_reviews rev
      join private.field_booth_purchase_receipts r on r.id = rev.receipt_id
      where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    ), 0)
    + coalesce((
      select count(*)::integer from private.field_booth_unallocated_reviews rev
      join private.field_booth_unallocated_items u on u.id = rev.unallocated_id
      where (u.team_id, u.event_id) = (p_team_id, p_event_id)
    ), 0)
  ) into v_settlements;

  return jsonb_build_object(
    'tasks', v_tasks,
    'purchases', v_purchases,
    'settlements', v_settlements,
    'hasRecords', (v_tasks > 0 or v_purchases > 0 or v_settlements > 0)
  );
end;
$$;
revoke all on function private.event_record_counts(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function private.can_manage_event_lifecycle(p_team_id uuid, p_event_id uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_team_role text;
begin
  if v_user is null then return false; end if;
  if private.can_manage_event(p_team_id, p_event_id) then
    return true;
  end if;
  select m.role into v_team_role
  from public.team_members m
  where (m.team_id, m.user_id) = (p_team_id, v_user)
    and m.status = 'active' and m.membership_kind = 'member';
  if v_team_role = 'owner' then
    return exists (select 1 from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id));
  end if;
  if v_team_role = 'admin' then
    return exists (select 1 from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id))
      and not exists (
        select 1 from public.event_members em
        where (em.team_id, em.event_id, em.user_id) = (p_team_id, p_event_id, v_user)
          and (em.status <> 'active' or em.role not in ('owner', 'lead'))
      );
  end if;
  return false;
end;
$$;
revoke all on function private.can_manage_event_lifecycle(uuid, uuid) from public, anon, authenticated, service_role;

create table if not exists private.event_initial_status_inits (
  team_id uuid not null,
  event_id uuid not null,
  operation_id uuid not null,
  initial_status text not null check (initial_status in ('draft', 'prepared')),
  created_at timestamptz not null default now(),
  primary key (team_id, event_id),
  foreign key (team_id, event_id) references public.events(team_id, id) on delete cascade
);
alter table private.event_initial_status_inits enable row level security;
revoke all on private.event_initial_status_inits from public, anon, authenticated, service_role;

create table if not exists private.deleted_event_operation_tombstones (
  user_id uuid not null,
  operation_id uuid not null,
  kind text not null check (kind in ('event_create', 'bootstrap')),
  deleted_team_id uuid not null,
  deleted_event_id uuid not null,
  deleted_at timestamptz not null default now(),
  primary key (user_id, operation_id, kind)
);
alter table private.deleted_event_operation_tombstones enable row level security;
revoke all on private.deleted_event_operation_tombstones from public, anon, authenticated, service_role;

create or replace function private.bootstrap_team_and_event(
  p_operation_id uuid,
  p_team_name text,
  p_event_name text,
  p_display_name text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user_id uuid := auth.uid();
  v_payload jsonb;
  v_receipt private.bootstrap_receipts%rowtype;
  v_team_id uuid;
  v_event_id uuid;
begin
  if v_user_id is null
    or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id = v_user_id) then
    raise exception 'A permanent signed-in account is required.' using errcode = '42501';
  end if;

  if p_operation_id is null
    or p_team_name is null or length(p_team_name) > 120 or length(btrim(p_team_name)) = 0
    or p_event_name is null or length(p_event_name) > 200 or length(btrim(p_event_name)) = 0
    or p_display_name is null or length(p_display_name) > 80 or length(btrim(p_display_name)) = 0 then
    raise exception 'Provide an operation ID, team name, event name and display name within their limits.' using errcode = '22023';
  end if;

  v_payload := jsonb_build_object(
    'teamName', p_team_name, 'eventName', p_event_name, 'displayName', p_display_name
  );

  perform pg_advisory_xact_lock(hashtextextended(
    'stallrun.bootstrap/' || v_user_id::text || '/' || p_operation_id::text, 0
  ));

  select r.* into v_receipt from private.bootstrap_receipts r
    where r.user_id = v_user_id and r.operation_id = p_operation_id;
  if found then
    if v_receipt.payload is distinct from v_payload then
      raise exception 'The operation ID was already used with different content.' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.team_members tm
      join public.event_members em on em.team_id = tm.team_id and em.user_id = tm.user_id
      where tm.team_id = v_receipt.team_id and tm.user_id = v_user_id
        and tm.status = 'active' and tm.role = 'owner'
        and em.event_id = v_receipt.event_id and em.status = 'active' and em.role in ('owner', 'lead')
    ) then
      raise exception 'The account no longer manages this team and event.' using errcode = '42501';
    end if;
    return jsonb_build_object('teamId', v_receipt.team_id, 'eventId', v_receipt.event_id, 'duplicate', true);
  end if;

  if exists (
    select 1 from private.deleted_event_operation_tombstones t
    where t.user_id = v_user_id and t.operation_id = p_operation_id and t.kind = 'bootstrap'
  ) then
    raise exception 'This activity was already deleted.' using errcode = '23514';
  end if;

  insert into public.teams(name, created_by)
    values (btrim(p_team_name), v_user_id) returning id into v_team_id;
  insert into public.team_members(team_id, user_id, role, status, display_name)
    values (v_team_id, v_user_id, 'owner', 'active', btrim(p_display_name));
  insert into public.events(team_id, name)
    values (v_team_id, btrim(p_event_name)) returning id into v_event_id;
  insert into public.event_members(team_id, event_id, user_id, role, status)
    values (v_team_id, v_event_id, v_user_id, 'lead', 'active');
  insert into private.bootstrap_receipts(user_id, operation_id, payload, team_id, event_id)
    values (v_user_id, p_operation_id, v_payload, v_team_id, v_event_id);

  return jsonb_build_object('teamId', v_team_id, 'eventId', v_event_id, 'duplicate', false);
end;
$$;

create or replace function private.create_team_event(
  p_operation_id uuid,
  p_team_id uuid,
  p_event_name text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user_id uuid := auth.uid();
  v_payload jsonb;
  v_receipt private.event_creation_receipts%rowtype;
  v_event_id uuid;
begin
  if v_user_id is null
    or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id = v_user_id) then
    raise exception 'A permanent signed-in account is required.' using errcode = '42501';
  end if;
  if p_operation_id is null or p_team_id is null
    or p_event_name is null or length(p_event_name) > 200 or length(btrim(p_event_name)) = 0 then
    raise exception 'Provide an operation ID, team and event name within their limits.' using errcode = '22023';
  end if;
  v_payload := jsonb_build_object('teamId', p_team_id, 'eventName', p_event_name);
  perform pg_advisory_xact_lock(hashtextextended(
    'stallrun.event-create/' || v_user_id::text || '/' || p_operation_id::text, 0
  ));

  perform 1 from public.team_members tm
    where tm.team_id = p_team_id and tm.user_id = v_user_id
      and tm.status = 'active' and tm.role in ('owner', 'admin') for update;
  if not found then
    raise exception 'An active team owner or admin is required.' using errcode = '42501';
  end if;

  select r.* into v_receipt from private.event_creation_receipts r
    where r.user_id = v_user_id and r.operation_id = p_operation_id;
  if found then
    if v_receipt.payload is distinct from v_payload then
      raise exception 'The operation ID was already used with different content.' using errcode = '22023';
    end if;
    perform 1 from public.event_members em
      where em.team_id = v_receipt.team_id and em.event_id = v_receipt.event_id
        and em.user_id = v_user_id and em.status = 'active' and em.role in ('owner', 'lead') for update;
    if not found then
      raise exception 'The account no longer manages this event.' using errcode = '42501';
    end if;
    return jsonb_build_object('teamId', v_receipt.team_id, 'eventId', v_receipt.event_id, 'duplicate', true);
  end if;

  if exists (
    select 1 from private.deleted_event_operation_tombstones t
    where t.user_id = v_user_id and t.operation_id = p_operation_id and t.kind = 'event_create'
  ) then
    raise exception 'This activity was already deleted.' using errcode = '23514';
  end if;

  insert into public.events(team_id, name)
    values (p_team_id, btrim(p_event_name)) returning id into v_event_id;
  insert into public.event_members(team_id, event_id, user_id, role, status)
    values (p_team_id, v_event_id, v_user_id, 'lead', 'active');
  insert into private.event_creation_receipts(user_id, operation_id, payload, team_id, event_id)
    values (v_user_id, p_operation_id, v_payload, p_team_id, v_event_id);
  return jsonb_build_object('teamId', p_team_id, 'eventId', v_event_id, 'duplicate', false);
end;
$$;

create or replace function private.purge_team_event(p_team_id uuid, p_event_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  insert into private.event_purge_locks(team_id, event_id, transaction_id)
    values (p_team_id, p_event_id, txid_current())
    on conflict do nothing;

  -- Group 1: Settlement, reconciliation, booth receipts, purchases
  delete from private.field_settlement_transfer_permissions
    where proposal_id in (select id from private.field_settlement_proposals where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_settlement_resolutions
    where proposal_id in (select id from private.field_settlement_proposals where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_settlement_proposals where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_settlement_versions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_expense_reviews
    where receipt_id in (select id from private.field_booth_purchase_receipts where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_booth_unallocated_reviews
    where unallocated_id in (select id from private.field_booth_unallocated_items where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_booth_unallocated_items where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_purchase_members
    where receipt_id in (select id from private.field_booth_purchase_receipts where (team_id, event_id) = (p_team_id, p_event_id))
       or task_id in (select id from public.booth_tasks where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_booth_purchase_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_reconciliation_entries where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.settlement_lines where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.settlement_versions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.purchase_records where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 2: Notifications, comments, deferrals, chat, marks, routes, presence, assignments
  delete from private.field_push_deliveries where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_task_notifications where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_task_comment_history where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_task_comments where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_deferral_outcomes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_deferrals where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_booth_deferrals where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_deferral_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_location_marks where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_hall_mentions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_mentions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_chat_messages where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_presence where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_main_grants where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_marks where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_product_edits where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_action_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_presence where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.shared_field_mark_commands where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_route_command_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_route_migration_items where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_route_changes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_route_user_preferences
    where route_id in (select id from public.field_routes where (team_id, event_id) = (p_team_id, p_event_id));
  delete from public.field_routes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_task_assignments where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 3: Customer portal, AI cache/usage, event-scoped media metadata
  delete from private.tweet_ai_usage_events where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.tweet_ai_parse_cache where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_chat_permissions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_chat_uploads where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_demand_uploads where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_events where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_links where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_intake_visits
    where intake_id in (select id from private.customer_portal_intake_links where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.customer_portal_intake_links where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_event_settings where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_profiles where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_customer_identities where (team_id, event_id) = (p_team_id, p_event_id);
  -- Mark event-scoped media objects as discarded so object keys stay available
  -- for asynchronous S3/Storage cleanup while immediately hiding them from views.
  update private.media_objects
    set status = 'discarded',
        discarded_at = coalesce(discarded_at, now())
    where (team_id, event_id) = (p_team_id, p_event_id)
      and status in ('pending', 'ready');

  -- Group 4: Tasks, source requests, demands, booth details/notes, joined booths
  delete from private.task_booth_request_edits where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.booth_tasks where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.source_requests where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.import_batches where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_demands where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_booth_catalog_exclusions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_booth_circles where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.booth_task_notes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_joined_order_note_images where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_joined_booth_customer_notes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_joined_booth_details where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_order_note_images where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_booth_customer_notes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_booth_details where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.task_joined_booths where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 5: Maps, booths, event-scoped drafts & detached templates (team templates untouched)
  delete from public.event_booths where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_map_replacements where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_maps where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_map_halls where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_map_templates where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_map_venues where (team_id, event_id) = (p_team_id, p_event_id);

  delete from private.map_draft_publications
    where (team_id, draft_id) in (
      select team_id, id from private.map_drafts where (team_id, event_id) = (p_team_id, p_event_id)
    );
  update private.map_drafts
    set source_template_id = null, source_template_revision = null, source_applied_at = null
    where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.map_draft_versions
    where (team_id, draft_id) in (
      select team_id, id from private.map_drafts where (team_id, event_id) = (p_team_id, p_event_id)
    );
  delete from private.map_drafts where (team_id, event_id) = (p_team_id, p_event_id);

  delete from public.template_versions
    where (team_id, template_id) in (
      select team_id, id from public.map_templates where (team_id, event_id) = (p_team_id, p_event_id)
    );
  delete from public.map_templates where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 6: Chat rooms, days, members, access, receipts, event row
  delete from private.field_chat_rooms where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_day_visibility where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_day_members where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_day_invites where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_days where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_members where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_invitations where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.access_passphrases where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_creation_passphrases where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_initial_days where event_id = p_event_id;
  delete from private.activity_initial_hours where event_id = p_event_id;
  delete from private.activity_initial_members where event_id = p_event_id;
  delete from private.activity_initial_hall_plans where event_id = p_event_id;
  delete from private.event_priority_mode_inits where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_initial_status_inits where (team_id, event_id) = (p_team_id, p_event_id);
  insert into private.deleted_event_operation_tombstones(user_id, operation_id, kind, deleted_team_id, deleted_event_id)
    select r.user_id, r.operation_id, 'bootstrap', r.team_id, r.event_id
    from private.bootstrap_receipts r
    where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    on conflict do nothing;
  insert into private.deleted_event_operation_tombstones(user_id, operation_id, kind, deleted_team_id, deleted_event_id)
    select r.user_id, r.operation_id, 'event_create', r.team_id, r.event_id
    from private.event_creation_receipts r
    where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    on conflict do nothing;
  delete from private.bootstrap_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_creation_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.map_asset_command_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.member_command_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.operation_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_changes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.events where (team_id, id) = (p_team_id, p_event_id);

  delete from private.event_purge_locks
    where (team_id, event_id, transaction_id) = (p_team_id, p_event_id, txid_current());
end;
$$;
revoke all on function private.purge_team_event(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function private.initialize_event_status(
  p_team_id uuid,
  p_event_id uuid,
  p_operation_id uuid,
  p_initial_status text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_effective_status text;
begin
  if p_team_id is null or p_event_id is null or p_operation_id is null
    or p_initial_status is null or p_initial_status not in ('draft', 'prepared') then
    raise exception 'Provide a valid team, activity, operation ID and initial status.' using errcode = '22023';
  end if;
  perform 1 from public.teams t where t.id = p_team_id for no key update;
  if not found then
    raise exception 'The team is unavailable.' using errcode = '42501';
  end if;
  select * into v_event from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id) for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;

  -- Serialize creation-time status initialization with later manual lifecycle edits.
  -- If an initialization or manual status update already occurred, return current status unchanged.
  insert into private.event_initial_status_inits(team_id, event_id, operation_id, initial_status)
    values (p_team_id, p_event_id, p_operation_id, p_initial_status)
    on conflict (team_id, event_id) do nothing;
  if not found or v_event.status not in ('draft', 'prepared') then
    v_effective_status := private.compute_effective_event_status(
      v_event.status,
      private.event_effective_start_at(p_team_id, p_event_id),
      private.event_effective_end_at(p_team_id, p_event_id)
    );
    return jsonb_build_object(
      'teamId', v_event.team_id,
      'eventId', v_event.id,
      'storedStatus', v_event.status,
      'status', v_effective_status,
      'applied', false
    );
  end if;

  v_effective_status := private.compute_effective_event_status(
    p_initial_status,
    private.event_effective_start_at(p_team_id, p_event_id),
    private.event_effective_end_at(p_team_id, p_event_id)
  );
  update public.events
    set status = v_effective_status
    where (team_id, id) = (p_team_id, p_event_id)
    returning * into v_event;

  return jsonb_build_object(
    'teamId', v_event.team_id,
    'eventId', v_event.id,
    'storedStatus', v_event.status,
    'status', v_effective_status,
    'applied', true
  );
end;
$$;

create or replace function public.initialize_event_status(
  p_team_id uuid,
  p_event_id uuid,
  p_operation_id uuid,
  p_initial_status text
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.initialize_event_status(p_team_id, p_event_id, p_operation_id, p_initial_status);
$$;

create or replace function private.update_event_management(
  p_team_id uuid,
  p_event_id uuid,
  p_name text default null,
  p_status text default null,
  p_priority_mode text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_prev_priority text;
  v_name text;
  v_status text;
  v_priority text;
  v_effective_status text;
  v_op uuid;
  v_revision bigint;
  v_priority_response jsonb;
begin
  if p_team_id is null or p_event_id is null then
    raise exception 'Select a valid team and activity.' using errcode = '22023';
  end if;
  perform 1 from public.teams t where t.id = p_team_id for no key update;
  if not found then
    raise exception 'The team is unavailable.' using errcode = '42501';
  end if;
  select * into v_event from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id) for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;

  v_prev_priority := v_event.priority_mode;
  v_name := case when p_name is null then v_event.name else btrim(p_name) end;
  if length(v_name) not between 1 and 200 or v_name ~ '[[:cntrl:]]' then
    raise exception 'Provide an activity name between 1 and 200 characters without control characters.' using errcode = '22023';
  end if;

  v_status := coalesce(p_status, v_event.status);
  if v_status not in ('draft', 'prepared', 'active', 'settling', 'closed', 'archived') then
    raise exception 'Invalid activity status.' using errcode = '22023';
  end if;

  v_priority := coalesce(p_priority_mode, v_event.priority_mode);
  if v_priority not in ('three_tier', 'five_tier', 'off') then
    raise exception 'Invalid event priority mode.' using errcode = '22023';
  end if;

  -- Persist the computed effective status immediately in the same transaction
  -- so stored status never diverges from directory/effective status between cron ticks.
  v_effective_status := private.compute_effective_event_status(
    v_status,
    private.event_effective_start_at(p_team_id, p_event_id),
    private.event_effective_end_at(p_team_id, p_event_id)
  );

  update public.events
    set name = v_name,
        status = v_effective_status,
        priority_mode = v_priority
    where (team_id, id) = (p_team_id, p_event_id)
    returning * into v_event;

  if p_status is not null then
    insert into private.event_initial_status_inits(team_id, event_id, operation_id, initial_status)
      values (p_team_id, p_event_id, gen_random_uuid(), case when v_effective_status = 'prepared' then 'prepared' else 'draft' end)
      on conflict (team_id, event_id) do nothing;
  end if;

  v_revision := v_event.last_revision;
  if p_priority_mode is not null and v_priority is distinct from v_prev_priority then
    v_op := gen_random_uuid();
    insert into private.event_priority_mode_inits(team_id, event_id, operation_id, priority_mode)
      values (p_team_id, p_event_id, v_op, v_priority)
      on conflict (team_id, event_id) do nothing;
    insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
      values (p_team_id, p_event_id, v_op, 'update_event_priority_mode', jsonb_build_array(jsonb_build_object(
        'entity', 'event', 'entityId', p_event_id, 'action', 'upsert', 'priorityMode', v_priority)))
      returning revision into v_revision;
    v_priority_response := jsonb_build_object(
      'teamId', p_team_id, 'eventId', p_event_id, 'priorityMode', v_priority, 'revision', v_revision::text
    );
    insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
      values (p_team_id, p_event_id, v_op, v_actor, 'update_event_priority_mode',
        encode(sha256(convert_to(jsonb_build_array(v_priority, null)::text, 'UTF8')), 'hex'),
        'accepted', v_revision, v_priority_response);
  end if;

  return jsonb_build_object(
    'teamId', v_event.team_id,
    'eventId', v_event.id,
    'name', v_event.name,
    'storedStatus', v_event.status,
    'status', v_effective_status,
    'priorityMode', v_event.priority_mode,
    'revision', v_revision::text
  );
end;
$$;

create or replace function public.update_event_management(
  p_team_id uuid,
  p_event_id uuid,
  p_name text default null,
  p_status text default null,
  p_priority_mode text default null
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.update_event_management(p_team_id, p_event_id, p_name, p_status, p_priority_mode);
$$;

create or replace function private.batch_archive_team_events(
  p_team_id uuid, p_event_ids uuid[]
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_ids uuid[];
  v_event record;
  v_count integer := 0;
  v_archived_ids uuid[] := array[]::uuid[];
begin
  if p_team_id is null or p_event_ids is null or cardinality(p_event_ids) not between 1 and 100
    or array_ndims(p_event_ids) <> 1 or exists (select 1 from unnest(p_event_ids) u(id) where u.id is null) then
    raise exception 'Select between 1 and 100 valid activities to archive.' using errcode = '22023';
  end if;

  select array_agg(distinct id order by id) into v_ids from unnest(p_event_ids) u(id);
  perform 1 from public.teams t where t.id = p_team_id for no key update;
  if not found then
    raise exception 'The team is unavailable.' using errcode = '42501';
  end if;

  for v_event in
    select e.id from public.events e
    where e.team_id = p_team_id and e.id = any(v_ids)
    order by e.id
    for update
  loop
    if not private.can_manage_event_lifecycle(p_team_id, v_event.id) then
      raise exception 'An activity manager is required to archive activities.' using errcode = '42501';
    end if;
    v_count := v_count + 1;
  end loop;

  if v_count <> cardinality(v_ids) then
    raise exception 'One or more selected activities are unavailable.' using errcode = '42501';
  end if;

  update public.events
    set status = 'archived'
    where team_id = p_team_id and id = any(v_ids);
  v_archived_ids := v_ids;

  return jsonb_build_object(
    'teamId', p_team_id,
    'archivedIds', to_jsonb(v_archived_ids),
    'archivedCount', cardinality(v_archived_ids)
  );
end;
$$;

create or replace function public.batch_archive_team_events(
  p_team_id uuid, p_event_ids uuid[]
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.batch_archive_team_events(p_team_id, p_event_ids);
$$;

create or replace function private.batch_delete_team_events(
  p_team_id uuid, p_event_ids uuid[]
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_ids uuid[];
  v_event record;
  v_counts jsonb;
  v_count integer := 0;
  v_blocked_names text[] := array[]::text[];
begin
  if p_team_id is null or p_event_ids is null or cardinality(p_event_ids) not between 1 and 100
    or array_ndims(p_event_ids) <> 1 or exists (select 1 from unnest(p_event_ids) u(id) where u.id is null) then
    raise exception 'Select between 1 and 100 valid activities to delete.' using errcode = '22023';
  end if;

  select array_agg(distinct id order by id) into v_ids from unnest(p_event_ids) u(id);
  perform 1 from public.teams t where t.id = p_team_id for no key update;
  if not found then
    raise exception 'The team is unavailable.' using errcode = '42501';
  end if;

  for v_event in
    select e.id, e.name from public.events e
    where e.team_id = p_team_id and e.id = any(v_ids)
    order by e.id
    for update
  loop
    if not private.can_manage_event_lifecycle(p_team_id, v_event.id) then
      raise exception 'An activity manager is required to delete activities.' using errcode = '42501';
    end if;
    v_count := v_count + 1;
    v_counts := private.event_record_counts(p_team_id, v_event.id);
    if (v_counts->>'hasRecords')::boolean then
      v_blocked_names := array_append(v_blocked_names, v_event.name);
    end if;
  end loop;

  if v_count <> cardinality(v_ids) then
    raise exception 'One or more selected activities are unavailable.' using errcode = '42501';
  end if;

  if cardinality(v_blocked_names) > 0 then
    raise exception 'Activities with tasks, purchase receipts, or settlement records cannot be batch-deleted (%). Archive them or use single force delete.',
      array_to_string(v_blocked_names, ', ') using errcode = '23514';
  end if;

  for v_event in select unnest(v_ids) as id loop
    perform private.purge_team_event(p_team_id, v_event.id);
  end loop;

  return jsonb_build_object(
    'teamId', p_team_id,
    'deletedIds', to_jsonb(v_ids),
    'deletedCount', cardinality(v_ids)
  );
end;
$$;

create or replace function public.batch_delete_team_events(
  p_team_id uuid, p_event_ids uuid[]
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.batch_delete_team_events(p_team_id, p_event_ids);
$$;

create or replace function private.delete_team_event(
  p_team_id uuid, p_event_id uuid, p_confirm_name text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event public.events%rowtype;
  v_counts jsonb;
  v_has_records boolean;
begin
  if p_team_id is null or p_event_id is null then
    raise exception 'Select a valid team and activity to delete.' using errcode = '22023';
  end if;

  perform 1 from public.teams t where t.id = p_team_id for no key update;
  if not found then
    raise exception 'The team is unavailable.' using errcode = '42501';
  end if;

  select * into v_event from public.events e
    where (e.team_id, e.id) = (p_team_id, p_event_id)
    for update;
  if not found or not private.can_manage_event_lifecycle(p_team_id, p_event_id) then
    raise exception 'An activity manager is required to delete this activity.' using errcode = '42501';
  end if;

  v_counts := private.event_record_counts(p_team_id, p_event_id);
  v_has_records := (v_counts->>'hasRecords')::boolean;

  if v_has_records then
    if p_confirm_name is null or btrim(p_confirm_name) <> v_event.name then
      raise exception 'Enter the exact activity name to force-delete an activity with tasks, purchase receipts, or settlement records.' using errcode = '22023';
    end if;
  elsif p_confirm_name is not null and btrim(p_confirm_name) <> v_event.name then
    raise exception 'The confirmation name does not match this activity.' using errcode = '22023';
  end if;

  perform private.purge_team_event(p_team_id, p_event_id);

  return jsonb_build_object(
    'teamId', p_team_id,
    'eventId', p_event_id,
    'name', v_event.name,
    'forced', v_has_records
  );
end;
$$;

create or replace function public.delete_team_event(
  p_team_id uuid, p_event_id uuid, p_confirm_name text default null
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.delete_team_event(p_team_id, p_event_id, p_confirm_name);
$$;

-- ============================================================================
-- 6. Directory, Access Spaces & Join Eligibility Using Effective Lifecycle Status
-- ============================================================================

create or replace function private.can_join_team_activity(p_team_id uuid, p_event_id uuid, p_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.events e
    join public.team_members m on (m.team_id, m.user_id) = (e.team_id, p_user_id)
    where (e.team_id, e.id) = (p_team_id, p_event_id)
      and e.membership_mode = 'selected'
      and private.compute_effective_event_status(
            e.status,
            private.event_effective_start_at(e.team_id, e.id),
            private.event_effective_end_at(e.team_id, e.id)
          ) in ('draft', 'prepared', 'active')
      and m.status = 'active' and m.membership_kind = 'member'
      and not exists (select 1 from public.event_members em
        where (em.team_id, em.event_id, em.user_id) = (p_team_id, p_event_id, p_user_id))
      and not exists (select 1 from private.event_day_members d
        where (d.team_id, d.event_id, d.user_id) = (p_team_id, p_event_id, p_user_id) and not d.active)
  );
$$;

create or replace function private.list_my_access_spaces() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_teams jsonb;
  v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'name', t.name, 'role', m.role, 'membershipKind', m.membership_kind,
    'isMine', m.role in ('owner', 'admin'), 'canManage', m.role in ('owner', 'admin')
  ) order by t.name, t.id), '[]'::jsonb)
  into v_teams
  from public.teams t
  join public.team_members m on m.team_id = t.id and m.user_id = v_user
  where m.status = 'active' and m.membership_kind = 'member';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id, 'teamId', e.team_id, 'priorityMode', e.priority_mode, 'name', e.name, 'teamName', t.name,
    'teamRole', m.role,
    'role', case when participant.role = 'owner' then 'lead' else coalesce(participant.role, 'runner') end,
    'status', private.compute_effective_event_status(e.status, bounds.starts_at, bounds.ends_at),
    'storedStatus', e.status,
    'startsAt', e.starts_at,
    'effectiveStartsAt', bounds.starts_at,
    'effectiveEndsAt', bounds.ends_at,
    'isMine', private.can_manage_event(e.team_id, e.id),
    'canManage', private.can_manage_event(e.team_id, e.id),
    'isGuest', m.membership_kind = 'event_guest',
    'membershipKind', m.membership_kind,
    'privacy', e.outsider_privacy,
    'canViewMemberProfiles', private.can_view_event_member_profiles(e.team_id, e.id)
  ) || case when participant.role = 'owner' or participant.team_role = 'owner'
    then jsonb_build_object('activityRole', 'owner') else '{}'::jsonb end
    order by coalesce(bounds.starts_at, e.starts_at) nulls last, e.name, e.id), '[]'::jsonb)
  into v_events
  from public.team_members m
  join public.events e on e.team_id = m.team_id
  join public.teams t on t.id = e.team_id
  left join lateral (
    select private.event_effective_start_at(e.team_id, e.id) as starts_at,
           private.event_effective_end_at(e.team_id, e.id) as ends_at
  ) bounds on true
  left join lateral (
    select p.role, p.team_role from private.event_participants(e.team_id, e.id) p
    where p.user_id = v_user
  ) participant on true
  where m.user_id = v_user and m.status = 'active' and
    (participant.role is not null or private.has_day_event_access(e.team_id, e.id, v_user));

  return jsonb_build_object('teams', v_teams, 'events', v_events);
end;
$$;

create or replace function private.list_team_activity_directory(p_team_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_name text;
  v_role text;
  v_events jsonb;
begin
  select t.name, m.role into v_name, v_role
  from public.teams t join public.team_members m on (m.team_id, m.user_id) = (t.id, v_user)
  where t.id = p_team_id and m.status = 'active' and m.membership_kind = 'member';
  if not found then raise exception 'The team directory is unavailable.' using errcode = '42501'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id,
    'name', e.name,
    'status', private.compute_effective_event_status(e.status, bounds.starts_at, bounds.ends_at),
    'storedStatus', e.status,
    'startsAt', e.starts_at,
    'effectiveStartsAt', bounds.starts_at,
    'effectiveEndsAt', bounds.ends_at,
    'priorityMode', e.priority_mode,
    'days', coalesce((
      select jsonb_agg(d.day order by d.day) from public.event_days d
      where (d.team_id, d.event_id) = (e.team_id, e.id)
    ), '[]'::jsonb),
    'daySchedules', coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', d.day,
        'openTime', case when d.open_time is not null then left(d.open_time::text, 5) else null end,
        'closeTime', case when d.close_time is not null then left(d.close_time::text, 5) else null end,
        'revision', d.hours_revision::text
      ) order by d.day)
      from public.event_days d
      where (d.team_id, d.event_id) = (e.team_id, e.id)
    ), '[]'::jsonb),
    'locations', coalesce((
      select jsonb_agg(jsonb_build_object('venueName', v.name, 'hallNames', location.halls) order by v.name, v.id)
      from public.venues v join (
        select place.venue_id, coalesce(jsonb_agg(distinct place.hall_name order by place.hall_name)
          filter (where place.hall_name is not null), '[]'::jsonb) as halls
        from (
          select a.venue_id, null::text as hall_name from private.activity_map_venues a
            where (a.team_id, a.event_id) = (e.team_id, e.id)
          union all
          select h.venue_id, h.name from public.halls h join (
            select c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (e.team_id, e.id)
            union
            select m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (e.team_id, e.id)
          ) linked on linked.hall_id = h.id
          where h.team_id = e.team_id and h.archived_at is null
        ) place group by place.venue_id
      ) location on location.venue_id = v.id
      where v.team_id = e.team_id and v.archived_at is null
    ), '[]'::jsonb),
    'canEnter', private.has_full_event_access(e.team_id, e.id, v_user) or private.has_day_event_access(e.team_id, e.id, v_user),
    'hasFullAccess', private.has_full_event_access(e.team_id, e.id, v_user),
    'canManage', private.can_manage_event(e.team_id, e.id),
    'canManageLifecycle', private.can_manage_event_lifecycle(e.team_id, e.id),
    'membershipMode', e.membership_mode,
    'canJoin', private.can_join_team_activity(e.team_id, e.id, v_user),
    'recordCounts', case when private.can_manage_event_lifecycle(e.team_id, e.id)
      then private.event_record_counts(e.team_id, e.id) else null end
  ) || case when private.can_join_team_activity(e.team_id, e.id, v_user) then
    jsonb_build_object('joinRole', case v_role
      when 'owner' then 'owner'
      when 'admin' then 'lead'
      when 'guest' then 'viewer'
      else 'runner'
    end)
    else '{}'::jsonb end
    order by coalesce(bounds.starts_at, e.starts_at) nulls last, e.name, e.id), '[]'::jsonb)
  into v_events
  from public.events e
  left join lateral (
    select private.event_effective_start_at(e.team_id, e.id) as starts_at,
           private.event_effective_end_at(e.team_id, e.id) as ends_at
  ) bounds on true
  where e.team_id = p_team_id;

  return jsonb_build_object(
    'teamId', p_team_id,
    'teamName', v_name,
    'teamRole', v_role,
    'canManage', v_role in ('owner', 'admin'),
    'events', v_events
  );
end;
$$;

-- ============================================================================
-- 7. Least-Privilege Function Grants
-- ============================================================================

revoke all on function
  private.create_team(uuid, text, text),
  public.create_team(uuid, text, text),
  private.initialize_event_status(uuid, uuid, uuid, text),
  public.initialize_event_status(uuid, uuid, uuid, text),
  private.update_event_management(uuid, uuid, text, text, text),
  public.update_event_management(uuid, uuid, text, text, text),
  private.batch_archive_team_events(uuid, uuid[]),
  public.batch_archive_team_events(uuid, uuid[]),
  private.batch_delete_team_events(uuid, uuid[]),
  public.batch_delete_team_events(uuid, uuid[]),
  private.delete_team_event(uuid, uuid, text),
  public.delete_team_event(uuid, uuid, text)
from public, anon, authenticated, service_role;

grant execute on function
  private.create_team(uuid, text, text),
  public.create_team(uuid, text, text),
  private.initialize_event_status(uuid, uuid, uuid, text),
  public.initialize_event_status(uuid, uuid, uuid, text),
  private.update_event_management(uuid, uuid, text, text, text),
  public.update_event_management(uuid, uuid, text, text, text),
  private.batch_archive_team_events(uuid, uuid[]),
  public.batch_archive_team_events(uuid, uuid[]),
  private.batch_delete_team_events(uuid, uuid[]),
  public.batch_delete_team_events(uuid, uuid[]),
  private.delete_team_event(uuid, uuid, text),
  public.delete_team_event(uuid, uuid, text)
to authenticated;

notify pgrst, 'reload schema';
commit;
