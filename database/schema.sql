-- StallRun design baseline, PostgreSQL 17 target. NOT a Supabase CLI migration.
-- Nullable actual prices require the optional_purchase_prices incremental upgrade on older databases.
-- Hosted application/verification state is recorded in docs/implementation-status.md.
-- Existing databases require a reviewed incremental migration, never this file.
-- Apply once to a NEW, isolated database after review. Requires Supabase auth.users,
-- auth.uid(), anon/authenticated/service_role roles. Test doubles live in tests only.
-- No connection to, migration of, or dependency on any existing main system.
begin;

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated, service_role;

create function private.valid_geometry(g jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select case when jsonb_typeof(g) = 'object'
    and jsonb_typeof(g->'x') = 'number' and jsonb_typeof(g->'y') = 'number'
    and jsonb_typeof(g->'width') = 'number' and jsonb_typeof(g->'height') = 'number'
    and (not (g ? 'rotation') or jsonb_typeof(g->'rotation') = 'number')
  then (g->>'x')::numeric between 0 and 1 and (g->>'y')::numeric between 0 and 1
    and (g->>'width')::numeric > 0 and (g->>'width')::numeric <= 1
    and (g->>'height')::numeric > 0 and (g->>'height')::numeric <= 1
    and (g->>'x')::numeric + (g->>'width')::numeric <= 1.000000001
    and (g->>'y')::numeric + (g->>'height')::numeric <= 1.000000001
  else false end;
$$;

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create table public.team_members (
  team_id uuid not null references public.teams(id),
  user_id uuid not null references auth.users(id),
  role text not null check (role in ('owner','admin','member')),
  status text not null default 'active' check (status in ('active','revoked')),
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  joined_at timestamptz not null default now(),
  primary key (team_id,user_id)
);
create index team_members_user_active on public.team_members(user_id,team_id) where status = 'active';

create table public.events (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id),
  name text not null check (length(btrim(name)) between 1 and 200),
  priority_mode text not null default 'three_tier' check (priority_mode in ('three_tier','five_tier','off')),
  assignment_enabled boolean not null default true,
  ai_booth_note_enabled boolean not null default false,
  dual_deferral_enabled boolean not null default false,
  require_task_products boolean not null default true,
  starts_at timestamptz,
  timezone text not null default 'Asia/Tokyo' check (timezone = 'Asia/Tokyo'),
  status text not null default 'draft' check (status in ('draft','prepared','active','settling','closed','archived')),
  last_revision bigint not null default 0 check (last_revision >= 0),
  retained_from_revision bigint not null default 1 check (retained_from_revision >= 1),
  created_at timestamptz not null default now(),
  unique (team_id,id),
  check (retained_from_revision <= last_revision + 1)
);
create table public.event_members (
  team_id uuid not null,
  event_id uuid not null,
  user_id uuid not null,
  role text not null check (role in ('lead','runner','viewer')),
  status text not null default 'active' check (status in ('active','revoked')),
  joined_at timestamptz not null default now(),
  primary key (team_id,event_id,user_id),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,user_id) references public.team_members(team_id,user_id)
);
create index event_members_user_active on public.event_members(user_id,team_id,event_id) where status = 'active';

create table public.venues (
  id uuid primary key default gen_random_uuid(), team_id uuid not null references public.teams(id),
  name text not null check (length(btrim(name)) between 1 and 200),
  address text, created_at timestamptz not null default now(), unique (team_id,id)
);
create table public.halls (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, venue_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 120),
  unique (team_id,id), foreign key (team_id,venue_id) references public.venues(team_id,id)
);
create index halls_venue on public.halls(team_id,venue_id);
create table public.map_templates (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, hall_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 200),
  created_at timestamptz not null default now(), unique (team_id,id),
  foreign key (team_id,hall_id) references public.halls(team_id,id)
);
create index map_templates_hall on public.map_templates(team_id,hall_id);
create table public.template_versions (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, template_id uuid not null,
  version integer not null check (version > 0),
  status text not null default 'draft' check (status in ('draft','published')),
  schema_version integer not null default 1 check (schema_version = 1),
  cells jsonb not null default '[]'::jsonb check (jsonb_typeof(cells) = 'array'),
  units jsonb not null default '[]'::jsonb check (jsonb_typeof(units) = 'array'),
  rules jsonb not null default '{}'::jsonb check (jsonb_typeof(rules) = 'object'),
  background jsonb not null default '{}'::jsonb check (jsonb_typeof(background) = 'object'),
  content_hash text check (content_hash ~ '^[0-9a-f]{64}$'),
  published_at timestamptz, created_at timestamptz not null default now(),
  unique (team_id,id), unique (team_id,template_id,version),
  foreign key (team_id,template_id) references public.map_templates(team_id,id),
  check ((status='draft' and published_at is null) or
         (status='published' and published_at is not null and content_hash is not null and jsonb_array_length(cells)>0 and jsonb_array_length(units)>0))
);
create table public.event_maps (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, event_id uuid not null,
  hall_id uuid not null, template_version_id uuid not null,
  name text not null check (length(btrim(name)) between 1 and 200),
  template_snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(template_snapshot)='object'),
  template_content_hash text not null check (template_content_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  unique (team_id,event_id,id), unique (team_id,event_id,hall_id),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,hall_id) references public.halls(team_id,id),
  foreign key (team_id,template_version_id) references public.template_versions(team_id,id)
);
create index event_maps_template_version on public.event_maps(team_id,template_version_id);
create table public.event_booths (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, event_id uuid not null,
  event_map_id uuid not null,
  cell_key text not null check (length(btrim(cell_key)) between 1 and 100),
  unit_suffix text not null default '' check (unit_suffix ~ '^[a-z]?$'),
  normalized_booth_code text not null check (length(btrim(normalized_booth_code)) between 1 and 80),
  geometry jsonb not null check (private.valid_geometry(geometry)),
  unique (team_id,event_id,id),
  unique (team_id,event_id,event_map_id,normalized_booth_code),
  unique (team_id,event_id,event_map_id,cell_key,unit_suffix),
  foreign key (team_id,event_id,event_map_id) references public.event_maps(team_id,event_id,id)
);

create table public.import_batches (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, event_id uuid not null,
  adapter_key text not null check (length(btrim(adapter_key)) between 1 and 80),
  status text not null default 'preview' check (status in ('preview','committed','expired','rejected')),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  input_snapshot jsonb not null check (jsonb_typeof(input_snapshot)='object'),
  validation_report jsonb not null default '{}'::jsonb check (jsonb_typeof(validation_report)='object'),
  based_on_revision bigint not null check (based_on_revision >= 0),
  row_count integer not null check (row_count between 1 and 2000),
  created_by uuid not null, created_at timestamptz not null default now(),
  expires_at timestamptz not null, committed_at timestamptz,
  unique (team_id,event_id,id),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,created_by) references public.team_members(team_id,user_id),
  check (expires_at > created_at),
  check ((status='committed' and committed_at is not null) or (status<>'committed' and committed_at is null))
);
create table public.source_requests (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, event_id uuid not null,
  import_batch_id uuid, source_system text, external_request_id text,
  raw_payload jsonb not null default '{}'::jsonb check (jsonb_typeof(raw_payload)='object'),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  requested_booth_code text not null check (length(btrim(requested_booth_code)) between 1 and 80),
  item_name text not null check (length(btrim(item_name)) between 1 and 300),
  item_image_url text, note text check (length(note)<=2000),
  quantity_requested integer not null check (quantity_requested between 0 and 1000000),
  max_unit_price_minor bigint check (max_unit_price_minor between 0 and 9007199254740991),
  currency text not null default 'JPY' check (currency='JPY'),
  priority text not null default 'normal' check (priority in ('must','high','normal','low','casual')),
  event_booth_id uuid, resolution_note text, resolved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (team_id,event_id,id), unique (team_id,event_id,id,event_booth_id),
  unique (team_id,event_id,source_system,external_request_id),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,event_id,import_batch_id) references public.import_batches(team_id,event_id,id),
  foreign key (team_id,event_id,event_booth_id) references public.event_booths(team_id,event_id,id),
  check ((source_system is null and external_request_id is null) or
         (source_system is not null and external_request_id is not null and
          length(btrim(source_system)) between 1 and 80 and length(btrim(external_request_id)) between 1 and 200))
);
create index source_requests_batch on public.source_requests(team_id,event_id,import_batch_id);
create index source_requests_booth on public.source_requests(team_id,event_id,event_booth_id);

create table public.booth_tasks (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, event_id uuid not null,
  source_request_id uuid not null, event_booth_id uuid not null,
  assigned_to uuid,
  execution_status text not null default 'assigned' check (execution_status in ('assigned','en_route','queuing','buying','done')),
  result_status text not null default 'not_recorded' check (result_status in ('not_recorded','purchased','partial','unavailable','cancelled')),
  exception_flags text[] not null default '{}'::text[] check
    (exception_flags <@ array['partial_purchase','over_purchase','price_exceeds_limit']::text[]),
  version bigint not null default 1 check (version > 0),
  updated_at timestamptz not null default now(),
  unique (team_id,event_id,id), unique (team_id,event_id,source_request_id),
  unique (team_id,event_id,id,source_request_id),
  foreign key (team_id,event_id,source_request_id,event_booth_id)
    references public.source_requests(team_id,event_id,id,event_booth_id),
  foreign key (team_id,event_id,assigned_to) references public.event_members(team_id,event_id,user_id),
  check (assigned_to is not null or execution_status = 'assigned')
);
create index booth_tasks_assignee on public.booth_tasks(team_id,event_id,assigned_to,execution_status);
create index booth_tasks_booth on public.booth_tasks(team_id,event_id,event_booth_id);
create table public.purchase_records (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, event_id uuid not null,
  task_id uuid not null, source_request_id uuid not null,
  quantity integer not null check (quantity between 0 and 1000000),
  -- LOCAL v0.1.5 baseline: null means unknown, while 0 is an explicitly free item.
  -- The deployed v0.1.3 staging schema requires a reviewed incremental migration.
  unit_price_minor bigint check (unit_price_minor between 0 and 9007199254740991),
  amount_minor bigint generated always as (case when quantity=0 then 0
    when unit_price_minor is null then null else quantity::bigint * unit_price_minor end) stored
    check (amount_minor between 0 and 9007199254740991),
  currency text not null default 'JPY' check (currency='JPY'),
  result_status text not null check (result_status in ('purchased','partial','unavailable','cancelled')),
  exception_reason text check (length(btrim(exception_reason)) between 1 and 1000),
  note text not null default '' check (length(note)<=2000),
  supersedes_record_id uuid,
  recorded_by uuid not null, recorded_at timestamptz not null default now(),
  device_occurred_at timestamptz,
  unique (team_id,event_id,id), unique (team_id,event_id,id,source_request_id),
  unique (team_id,event_id,supersedes_record_id),
  foreign key (team_id,event_id,task_id,source_request_id)
    references public.booth_tasks(team_id,event_id,id,source_request_id),
  foreign key (team_id,event_id,supersedes_record_id,source_request_id)
    references public.purchase_records(team_id,event_id,id,source_request_id),
  foreign key (team_id,recorded_by) references public.team_members(team_id,user_id),
  check (supersedes_record_id is null or supersedes_record_id <> id),
  check ((result_status in ('unavailable','cancelled') and quantity=0) or
         (result_status in ('purchased','partial') and quantity>0))
);
create index purchase_records_task on public.purchase_records(team_id,event_id,task_id,recorded_at);
create index purchase_records_request on public.purchase_records(team_id,event_id,source_request_id);
-- P0 records are complete result observations, never quantity deltas. One root
-- plus one successor per record gives each request a single non-branching chain.
create unique index purchase_records_one_root on public.purchase_records(team_id,event_id,source_request_id)
  where supersedes_record_id is null;

create table public.settlement_versions (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, event_id uuid not null,
  version integer not null check (version > 0),
  status text not null default 'draft' check (status in ('draft','finalized')),
  based_on_revision bigint not null check (based_on_revision >= 0),
  total_minor bigint check (total_minor between 0 and 9007199254740991),
  currency text not null default 'JPY' check (currency='JPY'),
  snapshot_hash text check (snapshot_hash ~ '^[0-9a-f]{64}$'),
  finalized_by uuid, finalized_at timestamptz, created_at timestamptz not null default now(),
  unique (team_id,event_id,id), unique (team_id,event_id,version),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,finalized_by) references public.team_members(team_id,user_id),
  check ((status='draft' and finalized_at is null and finalized_by is null) or
         (status='finalized' and finalized_at is not null and finalized_by is not null and snapshot_hash is not null and total_minor is not null))
);
create table public.settlement_lines (
  id uuid primary key default gen_random_uuid(), team_id uuid not null, event_id uuid not null,
  settlement_version_id uuid not null, purchase_record_id uuid not null, source_request_id uuid not null,
  quantity integer not null default 0 check (quantity between 0 and 1000000),
  unit_price_minor bigint check (unit_price_minor between 0 and 9007199254740991),
  amount_minor bigint generated always as (case when quantity=0 then 0
    when unit_price_minor is null then null else quantity::bigint * unit_price_minor end) stored
    check (amount_minor between 0 and 9007199254740991),
  request_snapshot jsonb not null default '{}'::jsonb check (jsonb_typeof(request_snapshot)='object'),
  unique (team_id,event_id,settlement_version_id,purchase_record_id),
  foreign key (team_id,event_id,settlement_version_id) references public.settlement_versions(team_id,event_id,id),
  foreign key (team_id,event_id,purchase_record_id,source_request_id)
    references public.purchase_records(team_id,event_id,id,source_request_id)
);
create index settlement_lines_record on public.settlement_lines(team_id,event_id,purchase_record_id);

create table public.operation_receipts (
  team_id uuid not null, event_id uuid not null, op_id uuid not null,
  actor_id uuid not null,
  command_type text not null check (length(command_type) between 1 and 80),
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  outcome text not null check (outcome in ('accepted','rejected')),
  revision bigint,
  response jsonb not null check (jsonb_typeof(response)='object'),
  completed_at timestamptz not null default now(),
  primary key (team_id,event_id,op_id),
  unique (team_id,event_id,revision,op_id),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,actor_id) references public.team_members(team_id,user_id),
  check ((outcome='accepted' and revision is not null and revision > 0) or (outcome='rejected' and revision is null))
);
create table public.event_changes (
  team_id uuid not null, event_id uuid not null, revision bigint not null default 0 check (revision > 0),
  op_id uuid not null, command_type text not null check (length(command_type) between 1 and 80),
  changes jsonb not null check (jsonb_typeof(changes)='array' and jsonb_array_length(changes)>0),
  created_at timestamptz not null default now(),
  primary key (team_id,event_id,revision), unique (team_id,event_id,op_id),
  unique (team_id,event_id,revision,op_id),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,event_id,revision,op_id) references public.operation_receipts(team_id,event_id,revision,op_id)
    deferrable initially deferred
);
alter table public.operation_receipts add constraint receipt_change_pair
  foreign key (team_id,event_id,revision,op_id) references public.event_changes(team_id,event_id,revision,op_id)
  deferrable initially deferred;

-- No SECURITY DEFINER: membership lookups use SELECT policies exposing only one's
-- own active membership rows. This avoids RLS recursion and user-editable JWT roles.
create function private.is_team_member(t uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select (select auth.uid()) is not null and exists (
    select 1 from public.team_members m where m.team_id=t and m.user_id=(select auth.uid()) and m.status='active');
$$;
create function private.can_read_event(t uuid,e uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select (select auth.uid()) is not null and exists (
    select 1 from public.team_members m where m.team_id=t and m.user_id=(select auth.uid()) and m.status='active'
      and (m.role in ('owner','admin') or exists (
        select 1 from public.event_members em where em.team_id=t and em.event_id=e
          and em.user_id=(select auth.uid()) and em.status='active')));
$$;
create function private.can_manage_event(t uuid,e uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select (select auth.uid()) is not null and exists (
    select 1 from public.team_members m where m.team_id=t and m.user_id=(select auth.uid()) and m.status='active'
      and (m.role in ('owner','admin') or exists (
        select 1 from public.event_members em where em.team_id=t and em.event_id=e
          and em.user_id=(select auth.uid()) and em.role='lead' and em.status='active')));
$$;

create function private.reject_mutation() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin raise exception '% is append-only / immutable', tg_table_name using errcode='23514'; end;
$$;
create function private.guard_template_version() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if old.status='published' then raise exception 'published template version is immutable' using errcode='23514'; end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;
create trigger template_version_immutable before update or delete on public.template_versions
  for each row execute function private.guard_template_version();
create function private.copy_map_snapshot() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare v public.template_versions%rowtype; template_hall uuid;
begin
  select tv.* into v from public.template_versions tv where tv.team_id=new.team_id and tv.id=new.template_version_id for share;
  if not found or v.status<>'published' then raise exception 'event map requires a published template version' using errcode='23514'; end if;
  select t.hall_id into template_hall from public.map_templates t where t.team_id=new.team_id and t.id=v.template_id;
  if template_hall is distinct from new.hall_id then raise exception 'template hall mismatch' using errcode='23514'; end if;
  new.template_snapshot := jsonb_build_object('schemaVersion',v.schema_version,'cells',v.cells,'units',v.units,'rules',v.rules,'background',v.background);
  new.template_content_hash := v.content_hash;
  return new;
end;
$$;
create trigger event_map_copy before insert on public.event_maps for each row execute function private.copy_map_snapshot();
create trigger event_map_immutable before update or delete on public.event_maps for each row execute function private.reject_mutation();
create trigger event_booth_immutable before update or delete on public.event_booths for each row execute function private.reject_mutation();
create function private.validate_booth_snapshot() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if not exists (
    select 1 from public.event_maps m cross join lateral jsonb_array_elements(m.template_snapshot->'units') u
    where m.team_id=new.team_id and m.event_id=new.event_id and m.id=new.event_map_id
      and u->>'cellId'=new.cell_key and u->>'suffix'=new.unit_suffix
      and u->>'code'=new.normalized_booth_code and u->'hitArea'=new.geometry
  ) then raise exception 'booth must exactly match a published snapshot unit' using errcode='23514'; end if;
  return new;
end;
$$;
create trigger event_booth_snapshot before insert on public.event_booths for each row execute function private.validate_booth_snapshot();
create function private.require_complete_map_snapshot() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare actual bigint;
begin
  select count(*) into actual from public.event_booths b where b.team_id=new.team_id and b.event_id=new.event_id and b.event_map_id=new.id;
  if actual<>jsonb_array_length(new.template_snapshot->'units') then
    raise exception 'create event map and all published booth units in the same transaction' using errcode='23514';
  end if;
  return null;
end;
$$;
create constraint trigger event_map_complete after insert on public.event_maps deferrable initially deferred
  for each row execute function private.require_complete_map_snapshot();

create function private.guard_source_request() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op='DELETE' then raise exception 'source request cannot be deleted' using errcode='23514'; end if;
  if (to_jsonb(new) - array['event_booth_id','resolution_note','resolved_at'])
      is distinct from (to_jsonb(old) - array['event_booth_id','resolution_note','resolved_at']) then
    raise exception 'original request is immutable; only explicit booth resolution may change' using errcode='23514';
  end if;
  return new;
end;
$$;
create trigger source_request_immutable before update or delete on public.source_requests for each row execute function private.guard_source_request();
create function private.validate_purchase() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare q integer;
begin
  -- Same event lock as the command protocol serializes aggregate validation.
  perform 1 from public.events e where e.team_id=new.team_id and e.id=new.event_id for update;
  if exists (select 1 from public.settlement_versions v where v.team_id=new.team_id
    and v.event_id=new.event_id and v.status='finalized') then
    raise exception 'event is finalized; P0 has no reopen/correction-after-finalization command' using errcode='23514';
  end if;
  if new.supersedes_record_id is not null then
    -- Checking an existing predecessor before INSERT also rejects multi-row
    -- forward references that could otherwise create a rootless correction cycle.
    if not exists (select 1 from public.purchase_records p where p.team_id=new.team_id
      and p.event_id=new.event_id and p.source_request_id=new.source_request_id and p.id=new.supersedes_record_id) then
      raise exception 'correction predecessor must already exist in this request' using errcode='23503';
    end if;
    if exists (select 1 from public.purchase_records p where p.team_id=new.team_id
      and p.event_id=new.event_id and p.supersedes_record_id=new.supersedes_record_id) then
      raise exception 'correction predecessor is not the current result' using errcode='23514';
    end if;
  end if;
  select r.quantity_requested into q from public.source_requests r
    where r.team_id=new.team_id and r.event_id=new.event_id and r.id=new.source_request_id;
  new.exception_reason := nullif(btrim(new.exception_reason), '');
  if new.result_status in ('purchased','partial','unavailable','cancelled') then
    new.result_status := case
      when new.quantity=0 and new.result_status='cancelled' then 'cancelled'
      when new.quantity=0 then 'unavailable'
      when new.quantity < q then 'partial'
      else 'purchased'
    end;
  end if;
  return new;
end;
$$;
create trigger purchase_validate before insert on public.purchase_records for each row execute function private.validate_purchase();
create trigger purchase_immutable before update or delete on public.purchase_records for each row execute function private.reject_mutation();

create function private.guard_settlement_line() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare parent_status text; r public.purchase_records%rowtype; s public.source_requests%rowtype;
begin
  if tg_op='UPDATE' and (new.team_id,new.event_id,new.settlement_version_id,new.id)
    is distinct from (old.team_id,old.event_id,old.settlement_version_id,old.id) then
    raise exception 'settlement line identity cannot change' using errcode='23514';
  end if;
  if tg_op='DELETE' then
    select v.status into parent_status from public.settlement_versions v where v.team_id=old.team_id
      and v.event_id=old.event_id and v.id=old.settlement_version_id for update;
  else
    select v.status into parent_status from public.settlement_versions v where v.team_id=new.team_id
      and v.event_id=new.event_id and v.id=new.settlement_version_id for update;
  end if;
  if parent_status='finalized' then raise exception 'finalized settlement lines are immutable' using errcode='23514'; end if;
  if tg_op='DELETE' then return old; end if;
  select p.* into r from public.purchase_records p where p.team_id=new.team_id and p.event_id=new.event_id
    and p.id=new.purchase_record_id and p.source_request_id=new.source_request_id;
  if not found then raise exception 'settlement purchase record mismatch' using errcode='23503'; end if;
  select sr.* into s from public.source_requests sr where sr.team_id=new.team_id and sr.event_id=new.event_id and sr.id=new.source_request_id;
  new.quantity := r.quantity; new.unit_price_minor := r.unit_price_minor;
  new.request_snapshot := jsonb_build_object('requestId',s.id,'sourceSystem',s.source_system,
    'externalRequestId',s.external_request_id,'itemName',s.item_name,'quantityRequested',s.quantity_requested,
    'requestedBoothCode',s.requested_booth_code,'eventBoothId',s.event_booth_id,'resultStatus',r.result_status,
    'exceptionReason',r.exception_reason);
  return new;
end;
$$;
create trigger settlement_line_guard before insert or update or delete on public.settlement_lines
  for each row execute function private.guard_settlement_line();
create function private.guard_settlement_version() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare calculated_total numeric; line_count bigint;
begin
  if tg_op in ('UPDATE','DELETE') and old.status='finalized' then
    raise exception 'finalized settlement version is immutable' using errcode='23514';
  end if;
  if tg_op='DELETE' then return old; end if;
  if tg_op='INSERT' and new.status='finalized' then
    raise exception 'create a draft before finalizing' using errcode='23514';
  end if;
  if new.status='finalized' then
    -- The same lock used by validate_purchase closes the finalize-vs-record race.
    perform 1 from public.events e where e.team_id=new.team_id and e.id=new.event_id for update;
    if exists (select 1 from public.settlement_lines l where l.team_id=new.team_id
      and l.event_id=new.event_id and l.settlement_version_id=new.id
      and l.quantity>0 and (l.unit_price_minor is null or l.amount_minor is null)) then
      raise exception 'positive purchase amounts must be confirmed before finalization' using errcode='23514';
    end if;
    select coalesce(sum(l.amount_minor),0),count(*) into calculated_total,line_count
      from public.settlement_lines l where l.team_id=new.team_id and l.event_id=new.event_id and l.settlement_version_id=new.id;
    if line_count=0 then raise exception 'cannot finalize an empty settlement' using errcode='23514'; end if;
    if calculated_total>9007199254740991 then raise exception 'settlement total exceeds safe integer range' using errcode='23514'; end if;
    if exists (select 1 from public.settlement_lines l join public.purchase_records p
      on p.team_id=l.team_id and p.event_id=l.event_id and p.supersedes_record_id=l.purchase_record_id
      where l.team_id=new.team_id and l.event_id=new.event_id and l.settlement_version_id=new.id) then
      raise exception 'settlement contains a superseded purchase record' using errcode='23514';
    end if;
    if exists (
      select 1 from public.source_requests r where r.team_id=new.team_id and r.event_id=new.event_id
      and not exists (select 1 from public.purchase_records p where p.team_id=r.team_id and p.event_id=r.event_id
        and p.source_request_id=r.id and not exists (select 1 from public.purchase_records c
          where c.team_id=p.team_id and c.event_id=p.event_id and c.supersedes_record_id=p.id))
    ) then raise exception 'every original request needs an explicit current result before finalization' using errcode='23514'; end if;
    if exists (
      select 1 from public.purchase_records p where p.team_id=new.team_id and p.event_id=new.event_id
      and not exists (select 1 from public.purchase_records c where c.team_id=p.team_id and c.event_id=p.event_id and c.supersedes_record_id=p.id)
      and not exists (select 1 from public.settlement_lines l where l.team_id=p.team_id and l.event_id=p.event_id
        and l.settlement_version_id=new.id and l.purchase_record_id=p.id)
    ) then raise exception 'settlement must include every current purchase result exactly once' using errcode='23514'; end if;
    new.total_minor := calculated_total::bigint;
  end if;
  return new;
end;
$$;
create trigger settlement_version_guard before insert or update or delete on public.settlement_versions
  for each row execute function private.guard_settlement_version();

create function private.assign_event_revision() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  -- UPDATE takes an event row lock held to COMMIT. A later writer cannot allocate
  -- a higher revision until this transaction commits (or rolls back). No sequence.
  update public.events set last_revision=last_revision+1
    where team_id=new.team_id and id=new.event_id returning last_revision into new.revision;
  if not found then raise exception 'unknown event' using errcode='23503'; end if;
  return new;
end;
$$;
create trigger event_revision before insert on public.event_changes for each row execute function private.assign_event_revision();
create trigger changes_immutable before update or delete on public.event_changes for each row execute function private.reject_mutation();
create trigger receipts_immutable before update or delete on public.operation_receipts for each row execute function private.reject_mutation();

-- Explicit grants + RLS, including private helper execution. Browser roles receive
-- SELECT only. All commands remain a planned server authorization boundary.
do $$ declare n text; begin
  foreach n in array array['teams','team_members','events','event_members','venues','halls','map_templates',
    'template_versions','event_maps','event_booths','import_batches','source_requests','booth_tasks',
    'purchase_records','settlement_versions','settlement_lines','operation_receipts','event_changes'] loop
    execute format('alter table public.%I enable row level security',n);
    execute format('revoke all on table public.%I from public, anon, authenticated',n);
    execute format('grant select, insert, update, delete on table public.%I to service_role',n);
    if n<>'source_requests' then execute format('grant select on table public.%I to authenticated',n); end if;
  end loop;
end; $$;
grant select (id,team_id,event_id,import_batch_id,requested_booth_code,item_name,item_image_url,note,
  quantity_requested,max_unit_price_minor,currency,priority,event_booth_id,resolution_note,resolved_at,created_at)
  on public.source_requests to authenticated;

create policy team_self on public.team_members for select to authenticated
  using (user_id=(select auth.uid()) and status='active');
create policy event_member_self on public.event_members for select to authenticated
  using (user_id=(select auth.uid()) and status='active' and private.is_team_member(team_id));
create policy team_read on public.teams for select to authenticated using (private.is_team_member(id));
create policy event_read on public.events for select to authenticated using (private.can_read_event(team_id,id));
do $$ declare n text; begin
  foreach n in array array['venues','halls','map_templates','template_versions'] loop
    execute format('create policy member_read on public.%I for select to authenticated using (private.is_team_member(team_id))',n);
  end loop;
  foreach n in array array['event_maps','event_booths','source_requests','booth_tasks','purchase_records','event_changes'] loop
    execute format('create policy event_member_read on public.%I for select to authenticated using (private.can_read_event(team_id,event_id))',n);
  end loop;
  foreach n in array array['import_batches','settlement_versions','settlement_lines'] loop
    execute format('create policy event_manager_read on public.%I for select to authenticated using (private.can_manage_event(team_id,event_id))',n);
  end loop;
end; $$;
create policy receipt_read on public.operation_receipts for select to authenticated
  using (private.can_read_event(team_id,event_id) and (actor_id=(select auth.uid()) or private.can_manage_event(team_id,event_id)));

revoke all on all functions in schema private from public, anon, authenticated;
grant execute on function private.is_team_member(uuid), private.can_read_event(uuid,uuid), private.can_manage_event(uuid,uuid) to authenticated;
grant execute on all functions in schema private to service_role;
comment on schema private is 'Non-exposed internal functions; all SECURITY INVOKER. Do not add to Data API exposed schemas.';
comment on table public.event_changes is 'One atomic changeset per accepted operation; per-event transaction row lock provides commit-ordered revisions.';
comment on table public.source_requests is 'Immutable imported/onsite original. Only explicit booth resolution metadata may change. raw_payload is not browser-readable.';
comment on table public.template_versions is 'Draft cells represent editable BoothCell objects. Published rows are immutable; event_booths represent BoothUnit snapshots.';
commit;
