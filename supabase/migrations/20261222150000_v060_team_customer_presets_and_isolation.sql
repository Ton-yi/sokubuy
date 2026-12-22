begin;
set local lock_timeout = '5s';

-- ============================================================================
-- 1. Team Global Customer Presets Table, Constraints, Triggers & RLS
-- ============================================================================

create table if not exists public.team_customer_presets (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  display_name text not null,
  normalized_key text generated always as (lower(btrim(
    display_name,
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
  ))) stored,
  sort_order integer not null default 0 check (sort_order >= 0),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint team_customer_presets_display_name_check check (
    display_name is not null
    and display_name = btrim(
      display_name,
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
    )
    and char_length(display_name) between 1 and 200
    and display_name collate "C" !~ U&'[\0001-\001F\007F-\009F]'
  ),
  unique (team_id, id),
  constraint team_customer_presets_team_key_unique unique (team_id, normalized_key) deferrable initially immediate
);

create index if not exists team_customer_presets_team_order_idx
  on public.team_customer_presets (team_id, sort_order, created_at, id);
create index if not exists team_customer_presets_created_by_idx
  on public.team_customer_presets (created_by) where created_by is not null;
create index if not exists team_customer_presets_updated_by_idx
  on public.team_customer_presets (updated_by) where updated_by is not null;

create table if not exists private.team_customer_preset_states (
  team_id uuid primary key references public.teams(id) on delete cascade,
  revision integer not null default 1 check (revision >= 1),
  last_operation_id uuid,
  last_payload_hash text,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table private.team_customer_preset_states enable row level security;
revoke all on table private.team_customer_preset_states from public, anon, authenticated, service_role;
drop policy if exists deny_clients on private.team_customer_preset_states;
create policy deny_clients on private.team_customer_preset_states
  for all to anon, authenticated using (false) with check (false);

-- Serialize direct inserts with RPC saves via the shared per-team advisory lock,
-- enforce the 200-preset cap before row insertion, keep team_id/id immutable on UPDATE,
-- and refresh updated_at when editable columns change.
create or replace function private.team_customer_presets_before_write()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-customer-presets/' || new.team_id::text, 0));
    if (select count(*) from public.team_customer_presets p where p.team_id = new.team_id) >= 200 then
      raise exception 'A team can have up to 200 customer presets.' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.id is distinct from old.id or new.team_id is distinct from old.team_id then
    raise exception 'Preset identity and team cannot be changed.' using errcode = '42501';
  end if;

  if new.display_name is distinct from old.display_name
    or new.sort_order is distinct from old.sort_order then
    new.updated_at := clock_timestamp();
  end if;
  return new;
end $$;
revoke all on function private.team_customer_presets_before_write()
  from public, anon, authenticated, service_role;

drop trigger if exists team_customer_presets_before_write on public.team_customer_presets;
create trigger team_customer_presets_before_write
  before insert or update on public.team_customer_presets
  for each row execute function private.team_customer_presets_before_write();

-- Keep optimistic revision state in sync on every direct RLS write.
-- Global lock order across both direct DML and RPC saves:
--   advisory_lock (INSERT & RPC) -> preset rows (ORDER BY id in RPC) -> preset state row.
create or replace function private.team_customer_presets_sync_state()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_team_id uuid := case when tg_op = 'DELETE' then old.team_id else new.team_id end;
  v_actor uuid := auth.uid();
begin
  if pg_trigger_depth() > 1 then
    return null;
  end if;
  if exists (select 1 from public.teams t where t.id = v_team_id) then
    insert into private.team_customer_preset_states (
      team_id, revision, last_operation_id, last_payload_hash, updated_by, updated_at
    ) values (
      v_team_id, 1, null, null, v_actor, clock_timestamp()
    )
    on conflict (team_id) do update set
      revision = private.team_customer_preset_states.revision + 1,
      last_operation_id = null,
      last_payload_hash = null,
      updated_by = coalesce(excluded.updated_by, private.team_customer_preset_states.updated_by),
      updated_at = clock_timestamp();
  end if;
  return null;
end $$;
revoke all on function private.team_customer_presets_sync_state()
  from public, anon, authenticated, service_role;

drop trigger if exists team_customer_presets_sync_state on public.team_customer_presets;
create trigger team_customer_presets_sync_state
  after insert or update or delete on public.team_customer_presets
  for each row execute function private.team_customer_presets_sync_state();

-- Direct table RLS & least-privilege grants:
-- Explicitly revoke hosted default privileges (TRUNCATE/REFERENCES/TRIGGER/MAINTAIN) from
-- authenticated before granting scoped CRUD (and restrict direct UPDATE to editable columns).
alter table public.team_customer_presets enable row level security;
revoke all on table public.team_customer_presets from public, anon, authenticated, service_role;
grant select, delete on table public.team_customer_presets to authenticated;
grant insert (team_id, display_name, sort_order, created_by, updated_by)
  on table public.team_customer_presets to authenticated;
grant update (display_name, sort_order, updated_by)
  on table public.team_customer_presets to authenticated;

drop policy if exists team_customer_presets_select on public.team_customer_presets;
create policy team_customer_presets_select on public.team_customer_presets for select to authenticated
using (
  coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
  and exists (
    select 1 from public.team_members m
    where m.team_id = team_customer_presets.team_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and m.membership_kind = 'member'
  )
);

drop policy if exists team_customer_presets_insert on public.team_customer_presets;
create policy team_customer_presets_insert on public.team_customer_presets for insert to authenticated
with check (
  coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
  and exists (
    select 1 from public.team_members m
    where m.team_id = team_customer_presets.team_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and m.membership_kind = 'member'
      and m.role in ('owner', 'admin')
  )
);

drop policy if exists team_customer_presets_update on public.team_customer_presets;
create policy team_customer_presets_update on public.team_customer_presets for update to authenticated
using (
  coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
  and exists (
    select 1 from public.team_members m
    where m.team_id = team_customer_presets.team_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and m.membership_kind = 'member'
      and m.role in ('owner', 'admin')
  )
)
with check (
  coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
  and exists (
    select 1 from public.team_members m
    where m.team_id = team_customer_presets.team_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and m.membership_kind = 'member'
      and m.role in ('owner', 'admin')
  )
);

drop policy if exists team_customer_presets_delete on public.team_customer_presets;
create policy team_customer_presets_delete on public.team_customer_presets for delete to authenticated
using (
  coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
  and exists (
    select 1 from public.team_members m
    where m.team_id = team_customer_presets.team_id
      and m.user_id = (select auth.uid())
      and m.status = 'active'
      and m.membership_kind = 'member'
      and m.role in ('owner', 'admin')
  )
);

-- ============================================================================
-- 2. Team Customer Presets RPCs (List & Atomic Batch Save)
-- ============================================================================

create or replace function private.team_customer_presets_json(p_team_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select coalesce(
    (
      select jsonb_agg(
        jsonb_build_object(
          'id', p.id,
          'displayName', p.display_name,
          'sortOrder', p.sort_order,
          'createdAt', p.created_at,
          'updatedAt', p.updated_at
        )
        order by p.sort_order, p.created_at, p.id
      )
      from public.team_customer_presets p
      where p.team_id = p_team_id
    ),
    '[]'::jsonb
  );
$$;
revoke all on function private.team_customer_presets_json(uuid)
  from public, anon, authenticated, service_role;

create or replace function public.list_team_customer_presets(p_team_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_role text;
  v_revision integer;
begin
  if p_team_id is null then
    raise exception 'Team ID is required.' using errcode = '22023';
  end if;
  select m.role into v_role
    from public.team_members m
    where (m.team_id, m.user_id) = (p_team_id, v_actor)
      and m.status = 'active'
      and m.membership_kind = 'member';
  if not found then
    raise exception 'Team customer presets are unavailable.' using errcode = '42501';
  end if;
  select s.revision into v_revision
    from private.team_customer_preset_states s
    where s.team_id = p_team_id;
  return jsonb_build_object(
    'teamId', p_team_id,
    'revision', coalesce(v_revision, 0),
    'canManage', v_role in ('owner', 'admin'),
    'presets', private.team_customer_presets_json(p_team_id)
  );
end $$;
revoke all on function public.list_team_customer_presets(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.list_team_customer_presets(uuid) to authenticated;

create or replace function public.save_team_customer_presets(
  p_team_id uuid, p_operation_id uuid, p_expected_revision integer, p_presets jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_state private.team_customer_preset_states%rowtype;
  v_item jsonb;
  v_idx integer := 0;
  v_id uuid;
  v_name text;
  v_norm text;
  v_canonical jsonb := '[]'::jsonb;
  v_seen_ids uuid[] := array[]::uuid[];
  v_seen_keys text[] := array[]::text[];
  v_kept_ids uuid[] := array[]::uuid[];
  v_payload_hash text;
  v_new_revision integer;
begin
  -- 262,144 bytes comfortably holds 200 presets with 200-char UTF-8 names + UUIDs.
  if p_team_id is null or p_operation_id is null
    or p_expected_revision is null or p_expected_revision < 0
    or p_presets is null or jsonb_typeof(p_presets) is distinct from 'array'
    or octet_length(p_presets::text) > 262144 then
    raise exception 'Invalid customer presets payload.' using errcode = '22023';
  end if;

  if jsonb_array_length(p_presets) > 200 then
    raise exception 'A team can have up to 200 customer presets.' using errcode = '23514';
  end if;

  -- Lock order: advisory_lock -> team/member -> existing preset rows (ORDER BY id) -> state row.
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-customer-presets/' || p_team_id::text, 0));
  perform 1 from public.teams t where t.id = p_team_id for key share;
  perform 1 from public.team_members m
    where (m.team_id, m.user_id) = (p_team_id, v_actor)
      and m.status = 'active'
      and m.membership_kind = 'member'
      and m.role in ('owner', 'admin')
    for share;
  if not found then
    raise exception 'Only team owners and admins can manage customer presets.' using errcode = '42501';
  end if;

  for v_item in select value from jsonb_array_elements(p_presets) loop
    if jsonb_typeof(v_item) is distinct from 'object'
      or not (v_item ? 'displayName')
      or (v_item - array['id', 'displayName']) <> '{}'::jsonb
      or jsonb_typeof(v_item->'displayName') is distinct from 'string' then
      raise exception 'Invalid customer preset entry.' using errcode = '22023';
    end if;

    v_id := null;
    if v_item ? 'id' and v_item->'id' <> 'null'::jsonb then
      if jsonb_typeof(v_item->'id') is distinct from 'string' then
        raise exception 'Invalid customer preset ID.' using errcode = '22023';
      end if;
      begin
        v_id := (v_item->>'id')::uuid;
      exception when invalid_text_representation then
        raise exception 'Invalid customer preset ID.' using errcode = '22023';
      end;
      if v_id = any(v_seen_ids) then
        raise exception 'Duplicate customer preset ID.' using errcode = '22023';
      end if;
      v_seen_ids := array_append(v_seen_ids, v_id);
    end if;

    v_name := private.customer_portal_valid_customer_name(v_item->>'displayName');
    if v_name is null or char_length(v_name) not between 1 and 200 then
      raise exception 'Customer preset name must be 1 to 200 non-control characters.' using errcode = '22023';
    end if;

    v_norm := lower(v_name);
    if v_norm = any(v_seen_keys) then
      raise exception 'Duplicate customer preset name in list.' using errcode = '23505';
    end if;
    v_seen_keys := array_append(v_seen_keys, v_norm);

    v_canonical := v_canonical || jsonb_build_array(jsonb_build_object(
      'id', v_id,
      'sortOrder', v_idx,
      'displayName', v_name
    ));
    v_idx := v_idx + 1;
  end loop;

  v_payload_hash := encode(
    sha256(convert_to(jsonb_build_array(p_team_id, p_expected_revision, v_canonical)::text, 'UTF8')),
    'hex'
  );

  -- Lock existing preset rows in deterministic order BEFORE reading/locking state so
  -- direct UPDATE/DELETE transactions (preset row -> state row) can never deadlock with RPC saves.
  perform 1
    from public.team_customer_presets p
    where p.team_id = p_team_id
    order by p.id
    for update;

  select * into v_state
    from private.team_customer_preset_states s
    where s.team_id = p_team_id
    for update;

  if found and v_state.last_operation_id = p_operation_id then
    if v_state.last_payload_hash is distinct from v_payload_hash then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return jsonb_build_object(
      'teamId', p_team_id,
      'revision', v_state.revision,
      'canManage', true,
      'presets', private.team_customer_presets_json(p_team_id)
    );
  end if;

  if coalesce(v_state.revision, 0) is distinct from p_expected_revision then
    raise exception 'Team customer presets changed. Refresh before saving.' using errcode = 'PT409';
  end if;

  -- Reject any caller-supplied preset ID that belongs to another team.
  if cardinality(v_seen_ids) > 0 and exists (
    select 1 from public.team_customer_presets p
    where p.id = any(v_seen_ids) and p.team_id <> p_team_id
  ) then
    raise exception 'Invalid customer preset ID.' using errcode = '22023';
  end if;

  select coalesce(array_agg(p.id), array[]::uuid[]) into v_kept_ids
    from public.team_customer_presets p
    where p.team_id = p_team_id and p.id = any(v_seen_ids);

  -- Defer unique check within this atomic batch so swaps (A <-> B) succeed cleanly.
  set constraints public.team_customer_presets_team_key_unique deferred;

  delete from public.team_customer_presets p
    where p.team_id = p_team_id and not (p.id = any(v_kept_ids));

  for v_item in select value from jsonb_array_elements(v_canonical) loop
    v_idx := (v_item->>'sortOrder')::integer;
    v_id := nullif(v_item->>'id', '')::uuid;
    v_name := v_item->>'displayName';

    if v_id is not null and v_id = any(v_kept_ids) then
      update public.team_customer_presets
        set display_name = v_name,
            sort_order = v_idx,
            updated_by = v_actor,
            updated_at = clock_timestamp()
        where (team_id, id) = (p_team_id, v_id);
    else
      insert into public.team_customer_presets (
        id, team_id, display_name, sort_order, created_by, updated_by
      ) values (
        gen_random_uuid(), p_team_id, v_name, v_idx, v_actor, v_actor
      );
    end if;
  end loop;

  set constraints public.team_customer_presets_team_key_unique immediate;

  v_new_revision := coalesce(v_state.revision, 0) + 1;
  insert into private.team_customer_preset_states (
    team_id, revision, last_operation_id, last_payload_hash, updated_by, updated_at
  ) values (
    p_team_id, v_new_revision, p_operation_id, v_payload_hash, v_actor, clock_timestamp()
  )
  on conflict (team_id) do update set
    revision = excluded.revision,
    last_operation_id = excluded.last_operation_id,
    last_payload_hash = excluded.last_payload_hash,
    updated_by = excluded.updated_by,
    updated_at = excluded.updated_at;

  return jsonb_build_object(
    'teamId', p_team_id,
    'revision', v_new_revision,
    'canManage', true,
    'presets', private.team_customer_presets_json(p_team_id)
  );
end $$;
revoke all on function public.save_team_customer_presets(uuid, uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_team_customer_presets(uuid, uuid, integer, jsonb) to authenticated;

-- ============================================================================
-- 3. Strict Event-Scoped Catalog Customer Projection (Team Presets U Event)
-- ============================================================================

-- Uses separate full-access vs day-restricted PL/pgSQL branches so the full-access
-- branch never references public.event_booths or public.event_maps (zero booth reads
-- even under PostgreSQL generic plans on 30k-booth Comiket events).
create or replace function private.task_entry_catalog_customers(
  p_team_id uuid,
  p_event_id uuid,
  p_team_member boolean,
  p_can_manage boolean,
  p_full boolean,
  p_allowed_days date[]
) returns table(customers jsonb, team_customers jsonb)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_full then
    return query
    with preset_names as (
      select p.display_name as name, p.sort_order, p.created_at, p.id
      from public.team_customer_presets p
      where p_team_member and p_can_manage and p.team_id = p_team_id
    ),
    event_names as (
      select private.task_entry_customer_name(c.display_name) as name
      from public.booth_tasks t
      join private.task_booth_effective_requests r
        on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
      join private.demand_customers c
        on (c.team_id, c.id) = (p_team_id, r.customer_id)
      where (t.team_id, t.event_id) = (p_team_id, p_event_id)
        and t.archived_at is null
      union
      -- Active, non-expired portal links in this event (full-event managers only).
      select private.task_entry_customer_name(c.display_name) as name
      from private.customer_portal_links l
      join private.demand_customers c
        on (c.team_id, c.id) = (p_team_id, l.customer_id)
      where p_can_manage
        and (l.team_id, l.event_id) = (p_team_id, p_event_id)
        and l.revoked_at is null
        and (l.expires_at is null or l.expires_at > clock_timestamp())
    ),
    combined as (
      select name from preset_names
      union
      select name from event_names where name <> ''
    )
    select
      coalesce((select jsonb_agg(c.name order by c.name) from combined c), '[]'::jsonb),
      coalesce((select jsonb_agg(p.name order by p.sort_order, p.created_at, p.id) from preset_names p), '[]'::jsonb);
  else
    return query
    with event_names as (
      -- Day-restricted participants see only active tasks on allowed days
      -- (left joins preserve Wave 6 unapplied-map tasks whose day lives on field_location_day).
      select distinct private.task_entry_customer_name(c.display_name) as name
      from public.booth_tasks t
      join private.task_booth_effective_requests r
        on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
      join private.demand_customers c
        on (c.team_id, c.id) = (p_team_id, r.customer_id)
      left join public.event_booths orig_b
        on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      left join public.event_maps orig_m
        on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      where (t.team_id, t.event_id) = (p_team_id, p_event_id)
        and t.archived_at is null
        and coalesce(t.field_location_day, orig_m.event_day) = any(p_allowed_days)
    )
    select
      coalesce((select jsonb_agg(e.name order by e.name) from event_names e where e.name <> ''), '[]'::jsonb),
      '[]'::jsonb;
  end if;
end $$;
revoke all on function private.task_entry_catalog_customers(uuid, uuid, boolean, boolean, boolean, date[])
  from public, anon, authenticated, service_role;

-- Update private.task_entry_catalog while preserving all Wave 6 venue/hall sort order fields.
create or replace function private.task_entry_catalog(p_team_id uuid, p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
  v_can_manage boolean;
  v_team_member boolean;
  v_event_open boolean;
  v_frozen_days date[];
  v_null_day_frozen boolean;
  v_days jsonb;
  v_halls jsonb;
  v_customers jsonb;
  v_team_customers jsonb;
  v_can_add boolean;
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_actor) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  v_can_manage := private.can_manage_event(p_team_id, p_event_id);
  v_team_member := exists(select 1 from public.team_members member
    where (member.team_id, member.user_id) = (p_team_id, v_actor)
      and member.membership_kind = 'member' and member.status = 'active');
  v_event_open := exists(select 1 from public.events e
      where (e.team_id, e.id) = (p_team_id, p_event_id) and e.status in ('draft', 'prepared', 'active'))
    and not exists(select 1 from public.settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized');
  select coalesce(array_agg(distinct v.day) filter (where v.day is not null), '{}'::date[]),
    coalesce(bool_or(v.day is null), false)
  into v_frozen_days, v_null_day_frozen
  from private.field_settlement_versions v
  where (v.team_id, v.event_id) = (p_team_id, p_event_id);

  select coalesce(jsonb_agg(d.day order by d.day), '[]'::jsonb) into v_days
  from public.event_days d
  where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and (v_full or d.day = any(v_allowed_days));
  if v_days = '[]'::jsonb and v_full
    and not exists(select 1 from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id)) then
    v_days := '[null]'::jsonb;
  end if;

  with locations as (
    select c.event_day, c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
    union
    select m.event_day, m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (p_team_id, p_event_id)
  ), halls as materialized (
    select l.event_day, h.id, h.name, v.id as venue_id, v.name as venue_name,
      m.id as map_id, m.numbering_rules,
      (v_event_open and not case when l.event_day is null then v_null_day_frozen
        else coalesce(l.event_day = any(v_frozen_days), false) end) as day_open
    from locations l
    join public.halls h on (h.team_id, h.id) = (p_team_id, l.hall_id)
    join public.venues v on (v.team_id, v.id) = (p_team_id, h.venue_id)
    left join public.event_maps m on (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id)
      and m.event_day is not distinct from l.event_day
    where h.archived_at is null and v.archived_at is null
      and (v_full or l.event_day = any(v_allowed_days))
  ), visible_maps as materialized (
    select distinct map_id from halls where map_id is not null
  ), booth_usage as materialized (
    select l.booth_group_id from private.field_task_locations l
    where (l.team_id, l.event_id) = (p_team_id, p_event_id) and l.archived_at is null
    group by l.booth_group_id
  ), booth_products as materialized (
    select booth_group_id, items from private.event_booth_existing_products(p_team_id, p_event_id, true, true)
  ), booth_catalog_images as materialized (
    select event_booth_id, joined_booth_id, images from private.event_booth_catalog_images(p_team_id, p_event_id)
  ), joined_booths as materialized (
    select
      j.event_map_id,
      j.booth_a_id,
      j.booth_b_id,
      jsonb_build_object(
        'id', j.id,
        'code', private.joined_booth_code(a.normalized_booth_code, a.unit_suffix, other_half.normalized_booth_code, other_half.unit_suffix),
        'boothIds', jsonb_build_array(a.id, other_half.id),
        'boothCodes', jsonb_build_array(a.normalized_booth_code, other_half.normalized_booth_code),
        'hasTasks', combined.booth_group_id is not null,
        'boothName', joined_circle.booth_name,
        'existingProducts', coalesce(joined_products.items, '[]'::jsonb),
        'boothInfoUrl', case when coalesce(j.info_url_cleared, false) then null else coalesce(j.info_url, joined_details.booth_url) end,
        'boothURL', case when coalesce(j.info_url_cleared, false) then null else coalesce(j.info_url, joined_details.booth_url) end,
        'catalogImages', coalesce(joined_catalog_images.images, '[]'::jsonb)
      )
      || case when j.version is not null then jsonb_build_object('note', private.joined_booth_note(j)) else '{}'::jsonb end as payload
    from private.task_joined_booths j
    join visible_maps vm on vm.map_id = j.event_map_id
    join public.event_booths a on (a.team_id, a.event_id, a.id) = (j.team_id, j.event_id, j.booth_a_id)
    join public.event_booths other_half on (other_half.team_id, other_half.event_id, other_half.id) = (j.team_id, j.event_id, j.booth_b_id)
    left join private.demand_joined_booth_details joined_details
      on (joined_details.team_id, joined_details.event_id, joined_details.joined_booth_id) = (j.team_id, j.event_id, j.id)
    left join private.activity_booth_circles joined_circle
      on (joined_circle.team_id, joined_circle.event_id, joined_circle.event_booth_id, joined_circle.joined_booth_id)
      = (j.team_id, j.event_id, j.booth_a_id, j.id)
    left join booth_products joined_products on joined_products.booth_group_id = j.id
    left join booth_usage combined on combined.booth_group_id = j.id
    left join booth_catalog_images joined_catalog_images
      on joined_catalog_images.event_booth_id = j.booth_a_id and joined_catalog_images.joined_booth_id = j.id
    where (j.team_id, j.event_id) = (p_team_id, p_event_id)
  ), joined_booth_links as materialized (
    select event_map_id, booth_a_id as event_booth_id, payload from joined_booths
    union all
    select event_map_id, booth_b_id as event_booth_id, payload from joined_booths
  ), booths_by_map as materialized (
    select b.event_map_id,
      jsonb_agg(
        jsonb_build_object(
          'id', b.id,
          'code', b.normalized_booth_code,
          'prefix', b.unit_prefix,
          'number', b.unit_number,
          'suffix', b.unit_suffix,
          'cellId', b.cell_key,
          'hasIndependentTasks', independent.booth_group_id is not null,
          'boothName', circle.booth_name,
          'existingProducts', coalesce(single_products.items, '[]'::jsonb),
          'boothInfoUrl', case when coalesce(b.info_url_cleared, false) then null else coalesce(b.info_url, details.booth_url) end,
          'boothURL', case when coalesce(b.info_url_cleared, false) then null else coalesce(b.info_url, details.booth_url) end,
          'catalogImages', coalesce(single_catalog_images.images, '[]'::jsonb)
        )
        || case when n.version is not null then jsonb_build_object('note', private.task_entry_booth_note(n)) else '{}'::jsonb end
        || case when jb.payload is not null then jsonb_build_object('joinedBooth', jb.payload) else '{}'::jsonb end
        order by b.unit_prefix, b.unit_number, b.unit_suffix, b.id
      ) as items
    from public.event_booths b
    join visible_maps vm on vm.map_id = b.event_map_id
    left join private.booth_task_notes n on (n.team_id, n.event_id, n.event_booth_id) = (b.team_id, b.event_id, b.id)
    left join private.demand_booth_details details on (details.team_id, details.event_id, details.event_booth_id) = (b.team_id, b.event_id, b.id)
    left join private.activity_booth_circles circle on (circle.team_id, circle.event_id, circle.event_booth_id) = (b.team_id, b.event_id, b.id)
      and circle.joined_booth_id is null
    left join booth_usage independent on independent.booth_group_id = b.id
    left join booth_products single_products on single_products.booth_group_id = b.id
    left join booth_catalog_images single_catalog_images
      on single_catalog_images.event_booth_id = b.id and single_catalog_images.joined_booth_id is null
    left join joined_booth_links jb on jb.event_map_id = b.event_map_id and jb.event_booth_id = b.id
    where (b.team_id, b.event_id) = (p_team_id, p_event_id) and b.is_current_unit
    group by b.event_map_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id, 'day', h.event_day, 'name', h.name,
      'venueSortOrder', av.sort_order, 'hallSortOrder', ho.sort_order,
      'venueId', h.venue_id, 'venueName', h.venue_name, 'mapId', h.map_id, 'numbering', h.numbering_rules,
      'canAdd', v_can_manage and booths.items is not null and h.day_open,
      'booths', coalesce(booths.items, '[]'::jsonb)
    ) order by h.event_day, av.sort_order nulls last, h.venue_name, h.venue_id, ho.sort_order nulls last, h.name, h.id), '[]'::jsonb),
    v_can_manage and coalesce(bool_or(booths.items is not null and h.day_open), false)
  into v_halls, v_can_add
  from halls h
  left join private.activity_map_venues av
    on (av.team_id, av.event_id, av.venue_id) = (p_team_id, p_event_id, h.venue_id)
  left join private.activity_map_hall_orders ho
    on (ho.team_id, ho.event_id, ho.hall_id) = (p_team_id, p_event_id, h.id)
  left join booths_by_map booths on booths.event_map_id = h.map_id;

  select cc.customers, cc.team_customers
    into v_customers, v_team_customers
  from private.task_entry_catalog_customers(
    p_team_id, p_event_id, v_team_member, v_can_manage, v_full, v_allowed_days
  ) cc;

  return jsonb_build_object(
    'days', v_days,
    'halls', v_halls,
    'customers', v_customers,
    'teamCustomers', v_team_customers,
    'canAdd', v_can_add
  );
end;
$$;

-- Update public.task_entry_catalog_sparse with exact parity on non-halls fields.
create or replace function public.task_entry_catalog_sparse(p_team_id uuid, p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
  v_can_manage boolean;
  v_team_member boolean;
  v_event_open boolean;
  v_frozen_days date[];
  v_null_day_frozen boolean;
  v_days jsonb;
  v_halls jsonb;
  v_customers jsonb;
  v_team_customers jsonb;
  v_can_add boolean;
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_actor) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  v_can_manage := private.can_manage_event(p_team_id, p_event_id);
  v_team_member := exists(select 1 from public.team_members member
    where (member.team_id, member.user_id) = (p_team_id, v_actor)
      and member.membership_kind = 'member' and member.status = 'active');
  v_event_open := exists(select 1 from public.events e
      where (e.team_id, e.id) = (p_team_id, p_event_id) and e.status in ('draft', 'prepared', 'active'))
    and not exists(select 1 from public.settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized');
  select coalesce(array_agg(distinct v.day) filter (where v.day is not null), '{}'::date[]),
    coalesce(bool_or(v.day is null), false)
  into v_frozen_days, v_null_day_frozen
  from private.field_settlement_versions v
  where (v.team_id, v.event_id) = (p_team_id, p_event_id);

  select coalesce(jsonb_agg(d.day order by d.day), '[]'::jsonb) into v_days
  from public.event_days d
  where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and (v_full or d.day = any(v_allowed_days));
  if v_days = '[]'::jsonb and v_full
    and not exists(select 1 from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id)) then
    v_days := '[null]'::jsonb;
  end if;

  with locations as (
    select c.event_day, c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
    union
    select m.event_day, m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (p_team_id, p_event_id)
  ), halls as materialized (
    select l.event_day, h.id, h.name, v.id as venue_id, v.name as venue_name,
      m.id as map_id, m.numbering_rules, m.template_version_id, coalesce(m.published_booth_count, 0) as booth_count,
      (v_event_open and not case when l.event_day is null then v_null_day_frozen
        else coalesce(l.event_day = any(v_frozen_days), false) end) as day_open
    from locations l
    join public.halls h on (h.team_id, h.id) = (p_team_id, l.hall_id)
    join public.venues v on (v.team_id, v.id) = (p_team_id, h.venue_id)
    left join public.event_maps m on (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id)
      and m.event_day is not distinct from l.event_day
    where h.archived_at is null and v.archived_at is null
      and (v_full or l.event_day = any(v_allowed_days))
  ), booths_by_map as (
    select map_id, jsonb_agg(payload order by booth_id) as items
    from private.catalog_booth_metadata(p_team_id, p_event_id,
      array(select map_id from halls where map_id is not null), false, true, null)
    group by map_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id, 'day', h.event_day, 'name', h.name,
      'venueSortOrder', av.sort_order, 'hallSortOrder', ho.sort_order,
      'venueId', h.venue_id, 'venueName', h.venue_name, 'mapId', h.map_id, 'numbering', h.numbering_rules,
      'canAdd', v_can_manage and h.booth_count > 0 and h.day_open,
      'templateVersionId', h.template_version_id, 'boothCount', h.booth_count,
      'activeBooths', coalesce(booths.items, '[]'::jsonb)
    ) order by h.event_day, av.sort_order nulls last, h.venue_name, h.venue_id, ho.sort_order nulls last, h.name, h.id), '[]'::jsonb),
    v_can_manage and coalesce(bool_or(h.booth_count > 0 and h.day_open), false)
  into v_halls, v_can_add
  from halls h
  left join private.activity_map_venues av
    on (av.team_id, av.event_id, av.venue_id) = (p_team_id, p_event_id, h.venue_id)
  left join private.activity_map_hall_orders ho
    on (ho.team_id, ho.event_id, ho.hall_id) = (p_team_id, p_event_id, h.id)
  left join booths_by_map booths on booths.map_id = h.map_id;

  select cc.customers, cc.team_customers
    into v_customers, v_team_customers
  from private.task_entry_catalog_customers(
    p_team_id, p_event_id, v_team_member, v_can_manage, v_full, v_allowed_days
  ) cc;

  return jsonb_build_object(
    'days', v_days,
    'halls', v_halls,
    'customers', v_customers,
    'teamCustomers', v_team_customers,
    'canAdd', v_can_add
  );
end;
$$;

commit;
