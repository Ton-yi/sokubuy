-- v0.6.0 Stage 2:
--   - Team shared activity folders (public.team_activity_folders / public.team_activity_folder_items)
--     with strict RLS: owner/admin write, formal team member read-only, event_guest denied.
--   - Personal cross-team activity folders (public.personal_activity_folders / public.personal_activity_folder_items)
--     with strict RLS: owner-only access, optional nesting up to depth 6, and verified activity entry access.
--   - 9x9 color tone + icon kind validation (9 tones, 9 icon kinds, latin <= 3 ASCII alnum, kana = 1 NFC Hiragana/Katakana).
--   - Optimistic concurrency (PT409), deadlock-free lock order (team -> events -> team_members -> event_members -> folders),
--     and single-folder-per-event exclusivity (unfiled is derived).
begin;
set local lock_timeout = '5s';

-- ============================================================================
-- 1. Pure Validation Helpers (9x9 Color Tones, Icon Kinds & Folder Names)
-- ============================================================================

create or replace function private.activity_folder_name_valid(p_name text)
returns boolean language sql immutable set search_path = '' as $$
  select
    p_name is not null
    and char_length(p_name) between 1 and 40
    and p_name = btrim(
      p_name,
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'
    )
    and p_name collate "C" !~ U&'[\0001-\001F\007F-\009F]';
$$;

create or replace function private.activity_folder_tone_valid(p_tone text)
returns boolean language sql immutable set search_path = '' as $$
  select
    p_tone is not null
    and p_tone in (
      'pine', 'sky', 'terracotta', 'indigo', 'sakura', 'amber', 'jade', 'violet', 'slate'
    );
$$;

create or replace function private.activity_folder_icon_valid(p_kind text, p_badge_text text)
returns boolean language sql immutable set search_path = '' as $$
  select case
    when p_kind in ('music', 'artbook', 'circle', 'square', 'triangle', 'folder', 'torii') then
      p_badge_text is null
    when p_kind = 'latin' then
      p_badge_text is not null
      and p_badge_text collate "C" ~ '^[A-Za-z0-9]{1,3}$'
    when p_kind = 'kana' then
      p_badge_text is not null
      and p_badge_text = normalize(p_badge_text, NFC)
      and char_length(p_badge_text) = 1
      and p_badge_text ~ U&'^[\3041-\3096\30A1-\30FA]$'
    else
      false
  end;
$$;

-- ============================================================================
-- 2. Access Helpers (Team Folder Permissions & Verified Activity Entry)
-- ============================================================================

create or replace function private.can_manage_team_activity_folders(
  p_team_id uuid,
  p_user_id uuid
) returns boolean
language sql stable security invoker set search_path = '' as $$
  select
    p_team_id is not null
    and p_user_id is not null
    and exists (
      select 1 from public.team_members m
      where (m.team_id, m.user_id) = (p_team_id, p_user_id)
        and m.status = 'active'
        and m.membership_kind = 'member'
        and m.role in ('owner', 'admin')
    );
$$;

create or replace function private.can_enter_activity(
  p_team_id uuid,
  p_event_id uuid,
  p_user_id uuid
) returns boolean
language sql stable security definer set search_path = '' as $$
  select
    p_team_id is not null
    and p_event_id is not null
    and p_user_id is not null
    and exists (
      select 1
      from public.team_members m
      join public.events e on e.team_id = m.team_id and e.id = p_event_id
      where m.team_id = p_team_id
        and m.user_id = p_user_id
        and m.status = 'active'
    )
    and (
      private.has_full_event_access(p_team_id, p_event_id, p_user_id)
      or private.has_day_event_access(p_team_id, p_event_id, p_user_id)
    );
$$;

-- RLS-safe helpers: always derive identity from JWT (never accept caller-supplied user_id).
create or replace function private.can_read_team_activity_folders(p_team_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select
    p_team_id is not null
    and (select auth.uid()) is not null
    and coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
    and exists (
      select 1 from auth.users u where u.id = (select auth.uid())
    )
    and exists (
      select 1 from public.team_members m
      where (m.team_id, m.user_id) = (p_team_id, (select auth.uid()))
        and m.status = 'active'
        and m.membership_kind = 'member'
    );
$$;

create or replace function private.can_enter_my_activity(p_team_id uuid, p_event_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select
    (select auth.uid()) is not null
    and coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
    and exists (
      select 1 from auth.users u where u.id = (select auth.uid())
    )
    and private.can_enter_activity(p_team_id, p_event_id, (select auth.uid()));
$$;

-- ============================================================================
-- 3. Schema Tables, Constraints, Indexes, Hierarchy Guard & RLS
-- ============================================================================

create table public.team_activity_folders (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id) on delete cascade,
  name text not null check (private.activity_folder_name_valid(name)),
  color_tone text not null default 'pine' check (private.activity_folder_tone_valid(color_tone)),
  icon_kind text not null default 'folder' check (private.activity_folder_icon_valid(icon_kind, icon_badge_text)),
  icon_badge_text text,
  sort_order integer not null default 0 check (sort_order >= 0),
  revision integer not null default 1 check (revision >= 1),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (team_id, id)
);

create unique index team_activity_folders_team_name_ci_idx
  on public.team_activity_folders (team_id, lower(name));
create index team_activity_folders_team_sort_idx
  on public.team_activity_folders (team_id, sort_order, created_at, id);
create index team_activity_folders_created_by_idx
  on public.team_activity_folders (created_by) where created_by is not null;
create index team_activity_folders_updated_by_idx
  on public.team_activity_folders (updated_by) where updated_by is not null;

create table public.team_activity_folder_items (
  team_id uuid not null,
  event_id uuid not null,
  folder_id uuid not null,
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default clock_timestamp(),
  primary key (team_id, event_id),
  foreign key (team_id, event_id) references public.events(team_id, id) on delete cascade,
  foreign key (team_id, folder_id) references public.team_activity_folders(team_id, id) on delete cascade
);

create index team_activity_folder_items_folder_idx
  on public.team_activity_folder_items (team_id, folder_id, assigned_at, event_id);
create index team_activity_folder_items_assigned_by_idx
  on public.team_activity_folder_items (assigned_by) where assigned_by is not null;

create table public.personal_activity_folders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  parent_id uuid,
  name text not null check (private.activity_folder_name_valid(name)),
  color_tone text not null default 'pine' check (private.activity_folder_tone_valid(color_tone)),
  icon_kind text not null default 'folder' check (private.activity_folder_icon_valid(icon_kind, icon_badge_text)),
  icon_badge_text text,
  sort_order integer not null default 0 check (sort_order >= 0),
  revision integer not null default 1 check (revision >= 1),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (user_id, id),
  check (parent_id is null or parent_id <> id),
  foreign key (user_id, parent_id) references public.personal_activity_folders(user_id, id) on delete set null (parent_id)
);

create unique index personal_activity_folders_user_name_ci_idx
  on public.personal_activity_folders (user_id, lower(name));
create index personal_activity_folders_user_sort_idx
  on public.personal_activity_folders (user_id, sort_order, created_at, id);
create index personal_activity_folders_user_parent_idx
  on public.personal_activity_folders (user_id, parent_id) where parent_id is not null;

create table public.personal_activity_folder_items (
  user_id uuid not null references auth.users(id) on delete cascade,
  team_id uuid not null,
  event_id uuid not null,
  folder_id uuid not null,
  assigned_at timestamptz not null default clock_timestamp(),
  primary key (user_id, event_id),
  foreign key (team_id, event_id) references public.events(team_id, id) on delete cascade,
  foreign key (user_id, folder_id) references public.personal_activity_folders(user_id, id) on delete cascade
);

create index personal_activity_folder_items_folder_idx
  on public.personal_activity_folder_items (user_id, folder_id, assigned_at, event_id);
create index personal_activity_folder_items_event_idx
  on public.personal_activity_folder_items (team_id, event_id);

-- Enforce acyclic personal folder hierarchy and max depth 6 (0 = root, 6 = deepest leaf).
create or replace function private.guard_personal_activity_folder_hierarchy()
returns trigger
language plpgsql set search_path = '' as $$
declare
  v_cursor uuid;
  v_ancestors integer := 0;
  v_subtree_height integer := 0;
begin
  if new.parent_id is null then
    return new;
  end if;
  if new.parent_id = new.id then
    raise exception 'A personal folder cannot be its own parent.' using errcode = '22023';
  end if;

  v_cursor := new.parent_id;
  while v_cursor is not null loop
    if v_cursor = new.id then
      raise exception 'Personal folder hierarchy cannot contain a cycle.' using errcode = '22023';
    end if;
    v_ancestors := v_ancestors + 1;
    if v_ancestors > 6 then
      raise exception 'Personal folder nesting cannot exceed depth 6.' using errcode = '23514';
    end if;
    select f.parent_id into v_cursor
    from public.personal_activity_folders f
    where (f.user_id, f.id) = (new.user_id, v_cursor);
    if not found then
      exit;
    end if;
  end loop;

  if tg_op = 'UPDATE' then
    with recursive sub(id, depth) as (
      select f.id, 0
      from public.personal_activity_folders f
      where (f.user_id, f.id) = (new.user_id, new.id)
      union all
      select c.id, s.depth + 1
      from public.personal_activity_folders c
      join sub s on c.parent_id = s.id
      where c.user_id = new.user_id and s.depth <= 7
    )
    select coalesce(max(depth), 0) into v_subtree_height from sub;

    if v_ancestors + v_subtree_height > 6 then
      raise exception 'Personal folder nesting cannot exceed depth 6.' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists personal_activity_folders_hierarchy_guard on public.personal_activity_folders;
create trigger personal_activity_folders_hierarchy_guard
  before insert or update of parent_id, user_id on public.personal_activity_folders
  for each row execute function private.guard_personal_activity_folder_hierarchy();

-- Enable RLS & SELECT-only grants for authenticated (all mutations go through validated RPCs).
alter table public.team_activity_folders enable row level security;
alter table public.team_activity_folder_items enable row level security;
alter table public.personal_activity_folders enable row level security;
alter table public.personal_activity_folder_items enable row level security;

revoke all on
  public.team_activity_folders,
  public.team_activity_folder_items,
  public.personal_activity_folders,
  public.personal_activity_folder_items
  from public, anon, authenticated, service_role;

grant select on
  public.team_activity_folders,
  public.team_activity_folder_items,
  public.personal_activity_folders,
  public.personal_activity_folder_items
  to authenticated;

create policy team_activity_folders_read on public.team_activity_folders
  for select to authenticated
  using (private.can_read_team_activity_folders(team_id));

create policy team_activity_folder_items_read on public.team_activity_folder_items
  for select to authenticated
  using (private.can_read_team_activity_folders(team_id));

create policy personal_activity_folders_read on public.personal_activity_folders
  for select to authenticated
  using (
    (select auth.uid()) is not null
    and coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
    and user_id = (select auth.uid())
  );

create policy personal_activity_folder_items_read on public.personal_activity_folder_items
  for select to authenticated
  using (
    (select auth.uid()) is not null
    and coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
    and user_id = (select auth.uid())
    and private.can_enter_my_activity(team_id, event_id)
  );

-- ============================================================================
-- 4. Normalization & JSON Projection Helpers (Internal)
-- ============================================================================

create or replace function private.activity_folder_parse_fields(
  p_name text,
  p_color_tone text,
  p_icon_kind text,
  p_icon_badge_text text
) returns table(name text, color_tone text, icon_kind text, icon_badge_text text)
language plpgsql immutable set search_path = '' as $$
declare
  v_trim constant text := U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  v_name text;
  v_tone text;
  v_kind text;
  v_badge text;
begin
  v_name := btrim(coalesce(p_name, ''), v_trim);
  if not private.activity_folder_name_valid(v_name) then
    raise exception 'Folder name must be 1 to 40 non-control characters.' using errcode = '22023';
  end if;

  v_tone := p_color_tone;
  if not private.activity_folder_tone_valid(v_tone) then
    raise exception 'Invalid folder color tone.' using errcode = '22023';
  end if;

  v_kind := p_icon_kind;
  if v_kind in ('music', 'artbook', 'circle', 'square', 'triangle', 'folder', 'torii') then
    if p_icon_badge_text is not null and btrim(p_icon_badge_text, v_trim) <> '' then
      raise exception 'Badge text is only allowed for latin or kana folder icons.' using errcode = '22023';
    end if;
    v_badge := null;
  elsif v_kind = 'latin' then
    v_badge := btrim(coalesce(p_icon_badge_text, ''), v_trim);
  elsif v_kind = 'kana' then
    v_badge := btrim(normalize(coalesce(p_icon_badge_text, ''), NFC), v_trim);
  else
    raise exception 'Invalid folder icon kind.' using errcode = '22023';
  end if;

  if not private.activity_folder_icon_valid(v_kind, v_badge) then
    raise exception 'Invalid folder icon badge.' using errcode = '22023';
  end if;

  return query select v_name, v_tone, v_kind, v_badge;
end;
$$;

create or replace function private.activity_folder_icon_json(p_kind text, p_badge_text text)
returns jsonb language sql immutable set search_path = '' as $$
  select case
    when p_kind in ('latin', 'kana') then
      jsonb_build_object('kind', p_kind, 'badgeText', p_badge_text)
    else
      jsonb_build_object('kind', p_kind)
  end;
$$;

create or replace function private.team_activity_folder_json(f public.team_activity_folders)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', f.id,
    'scope', 'team',
    'teamId', f.team_id,
    'parentId', null,
    'name', f.name,
    'colorTone', f.color_tone,
    'icon', private.activity_folder_icon_json(f.icon_kind, f.icon_badge_text),
    'sortOrder', f.sort_order,
    'revision', f.revision,
    'eventIds', coalesce((
      select jsonb_agg(i.event_id order by i.assigned_at, i.event_id)
      from public.team_activity_folder_items i
      where (i.team_id, i.folder_id) = (f.team_id, f.id)
    ), '[]'::jsonb),
    'createdAt', f.created_at,
    'updatedAt', f.updated_at
  );
$$;

create or replace function private.personal_activity_folder_json(
  f public.personal_activity_folders,
  p_actor uuid
) returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', f.id,
    'scope', 'personal',
    'parentId', f.parent_id,
    'name', f.name,
    'colorTone', f.color_tone,
    'icon', private.activity_folder_icon_json(f.icon_kind, f.icon_badge_text),
    'sortOrder', f.sort_order,
    'revision', f.revision,
    'eventIds', coalesce((
      select jsonb_agg(i.event_id order by i.assigned_at, i.event_id)
      from public.personal_activity_folder_items i
      where (i.user_id, i.folder_id) = (f.user_id, f.id)
        and private.can_enter_activity(i.team_id, i.event_id, p_actor)
    ), '[]'::jsonb),
    'createdAt', f.created_at,
    'updatedAt', f.updated_at
  );
$$;

-- Acquire standardized lock order (events -> team_members -> event_members -> event_day_members)
-- before checking personal activity access in a separate statement under READ COMMITTED.
create or replace function private.lock_and_verify_personal_activity_access(
  p_actor uuid,
  p_event_ids uuid[]
) returns void
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_valid_count integer;
begin
  if p_event_ids is null or cardinality(p_event_ids) = 0 then
    return;
  end if;

  -- Statement 1: lock events ordered by UUID.
  perform 1
  from public.events e
  where e.id = any(p_event_ids)
  order by e.id
  for key share;

  -- Statement 2: lock relevant team_members ordered by (team_id, user_id).
  perform 1
  from public.team_members m
  where m.user_id = p_actor
    and m.team_id in (select e.team_id from public.events e where e.id = any(p_event_ids))
  order by m.team_id, m.user_id
  for share;

  -- Statement 3: lock relevant event_members ordered by (team_id, event_id, user_id).
  perform 1
  from public.event_members em
  where em.user_id = p_actor
    and em.event_id = any(p_event_ids)
  order by em.team_id, em.event_id, em.user_id
  for share;

  -- Statement 4: lock relevant event_day_members ordered by (team_id, event_id, day).
  perform 1
  from private.event_day_members dm
  where dm.user_id = p_actor
    and dm.event_id = any(p_event_ids)
  order by dm.team_id, dm.event_id, dm.day
  for share;

  -- Statement 5: separate fresh READ COMMITTED snapshot revalidation after all locks are held.
  select count(*) into v_valid_count
  from public.events e
  where e.id = any(p_event_ids)
    and private.can_enter_activity(e.team_id, e.id, p_actor);

  if v_valid_count <> cardinality(p_event_ids) then
    raise exception 'One or more activities are not accessible to this account.' using errcode = '42501';
  end if;
end;
$$;

-- ============================================================================
-- 5. Team Activity Folders RPCs
-- ============================================================================

create or replace function public.list_team_activity_folders(p_team_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_role text;
  v_folders jsonb;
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
    raise exception 'Team folders are unavailable.' using errcode = '42501';
  end if;

  select coalesce(
    jsonb_agg(private.team_activity_folder_json(f) order by f.sort_order, f.created_at, f.id),
    '[]'::jsonb
  )
  into v_folders
  from public.team_activity_folders f
  where f.team_id = p_team_id;

  return jsonb_build_object(
    'teamId', p_team_id,
    'canManage', v_role in ('owner', 'admin'),
    'folders', v_folders
  );
end;
$$;

create or replace function public.create_team_activity_folder(
  p_team_id uuid,
  p_name text,
  p_color_tone text default 'pine',
  p_icon_kind text default 'folder',
  p_icon_badge_text text default null,
  p_assign_event_ids uuid[] default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_parsed record;
  v_event_ids uuid[];
  v_valid_count integer;
  v_folder_count integer;
  v_next_sort integer;
  v_source_folder_ids uuid[] := array[]::uuid[];
  v_affected integer := 0;
  v_updated_revisions jsonb := '{}'::jsonb;
  v_folder public.team_activity_folders%rowtype;
begin
  if p_team_id is null then
    raise exception 'Team ID is required.' using errcode = '22023';
  end if;

  select * into strict v_parsed
  from private.activity_folder_parse_fields(p_name, p_color_tone, p_icon_kind, p_icon_badge_text);

  if p_assign_event_ids is not null then
    if cardinality(p_assign_event_ids) > 500
      or exists (select 1 from unnest(p_assign_event_ids) as x where x is null) then
      raise exception 'Invalid event list for folder assignment.' using errcode = '22023';
    end if;
    select coalesce(array_agg(distinct x order by x), array[]::uuid[])
      into v_event_ids
      from unnest(p_assign_event_ids) as x;
  end if;

  -- Standardized lock order: advisory lock -> team -> events (by id) -> team_members -> folders.
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-activity-folders/' || p_team_id::text, 0));
  perform 1 from public.teams t where t.id = p_team_id for no key update;
  if v_event_ids is not null and cardinality(v_event_ids) > 0 then
    perform 1 from public.events e
      where e.team_id = p_team_id and e.id = any(v_event_ids)
      order by e.id
      for key share;
  end if;
  perform 1 from public.team_members m where (m.team_id, m.user_id) = (p_team_id, v_actor) for share;

  if not private.can_manage_team_activity_folders(p_team_id, v_actor) then
    raise exception 'Only team owners and admins can manage team folders.' using errcode = '42501';
  end if;

  if v_event_ids is not null and cardinality(v_event_ids) > 0 then
    select count(*) into v_valid_count
    from public.events e
    where e.team_id = p_team_id and e.id = any(v_event_ids);
    if v_valid_count <> cardinality(v_event_ids) then
      raise exception 'One or more activities do not belong to this team.' using errcode = '42501';
    end if;

    select coalesce(array_agg(distinct i.folder_id order by i.folder_id), array[]::uuid[])
      into v_source_folder_ids
      from public.team_activity_folder_items i
      where i.team_id = p_team_id and i.event_id = any(v_event_ids);

    if cardinality(v_source_folder_ids) > 0 then
      perform 1 from public.team_activity_folders f
        where f.team_id = p_team_id and f.id = any(v_source_folder_ids)
        order by f.id
        for update;
    end if;
  end if;

  select count(*), coalesce(max(sort_order) + 1, 0)
    into v_folder_count, v_next_sort
    from public.team_activity_folders
    where team_id = p_team_id;

  if v_folder_count >= 100 then
    raise exception 'A team can have at most 100 activity folders.' using errcode = '23514';
  end if;

  if exists (
    select 1 from public.team_activity_folders f
    where f.team_id = p_team_id and lower(f.name) = lower(v_parsed.name)
  ) then
    raise exception 'A team folder with this name already exists.' using errcode = '23505';
  end if;

  insert into public.team_activity_folders (
    team_id, name, color_tone, icon_kind, icon_badge_text, sort_order, created_by, updated_by
  ) values (
    p_team_id, v_parsed.name, v_parsed.color_tone, v_parsed.icon_kind, v_parsed.icon_badge_text,
    v_next_sort, v_actor, v_actor
  )
  returning * into v_folder;

  if v_event_ids is not null and cardinality(v_event_ids) > 0 then
    insert into public.team_activity_folder_items (team_id, event_id, folder_id, assigned_by, assigned_at)
    select p_team_id, eid, v_folder.id, v_actor, clock_timestamp()
    from unnest(v_event_ids) as eid
    on conflict (team_id, event_id) do update set
      folder_id = excluded.folder_id,
      assigned_by = excluded.assigned_by,
      assigned_at = excluded.assigned_at;
    get diagnostics v_affected = row_count;
    if v_affected <> cardinality(v_event_ids) then
      raise exception 'One or more activities could not be assigned.' using errcode = '42501';
    end if;

    if cardinality(v_source_folder_ids) > 0 then
      with bumped as (
        update public.team_activity_folders
          set revision = revision + 1,
              updated_by = v_actor,
              updated_at = clock_timestamp()
          where team_id = p_team_id and id = any(v_source_folder_ids)
          returning id, revision
      )
      select coalesce(jsonb_object_agg(id::text, revision), '{}'::jsonb)
        into v_updated_revisions
        from bumped;
    end if;
  end if;

  return jsonb_build_object(
    'folder', private.team_activity_folder_json(v_folder),
    'updatedFolderRevisions', v_updated_revisions
  );
end;
$$;

create or replace function public.update_team_activity_folder(
  p_team_id uuid,
  p_folder_id uuid,
  p_expected_revision integer,
  p_name text,
  p_color_tone text,
  p_icon_kind text,
  p_icon_badge_text text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_parsed record;
  v_folder public.team_activity_folders%rowtype;
begin
  if p_team_id is null or p_folder_id is null or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Select a valid team folder and revision.' using errcode = '22023';
  end if;

  select * into strict v_parsed
  from private.activity_folder_parse_fields(p_name, p_color_tone, p_icon_kind, p_icon_badge_text);

  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-activity-folders/' || p_team_id::text, 0));
  perform 1 from public.teams t where t.id = p_team_id for no key update;
  perform 1 from public.team_members m where (m.team_id, m.user_id) = (p_team_id, v_actor) for share;

  if not private.can_manage_team_activity_folders(p_team_id, v_actor) then
    raise exception 'Only team owners and admins can manage team folders.' using errcode = '42501';
  end if;

  select * into v_folder
  from public.team_activity_folders f
  where (f.team_id, f.id) = (p_team_id, p_folder_id)
  for update;

  if not found then
    raise exception 'This team folder is unavailable.' using errcode = '42501';
  end if;

  if v_folder.revision is distinct from p_expected_revision then
    raise exception 'This team folder changed. Refresh before saving.' using errcode = 'PT409';
  end if;

  if exists (
    select 1 from public.team_activity_folders f
    where f.team_id = p_team_id
      and f.id <> p_folder_id
      and lower(f.name) = lower(v_parsed.name)
  ) then
    raise exception 'A team folder with this name already exists.' using errcode = '23505';
  end if;

  update public.team_activity_folders
    set name = v_parsed.name,
        color_tone = v_parsed.color_tone,
        icon_kind = v_parsed.icon_kind,
        icon_badge_text = v_parsed.icon_badge_text,
        revision = revision + 1,
        updated_by = v_actor,
        updated_at = clock_timestamp()
    where (team_id, id) = (p_team_id, p_folder_id)
    returning * into v_folder;

  return jsonb_build_object('folder', private.team_activity_folder_json(v_folder));
end;
$$;

create or replace function public.delete_team_activity_folder(
  p_team_id uuid,
  p_folder_id uuid,
  p_expected_revision integer
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_folder public.team_activity_folders%rowtype;
  v_unfiled_count integer;
begin
  if p_team_id is null or p_folder_id is null or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Select a valid team folder and revision.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-activity-folders/' || p_team_id::text, 0));
  perform 1 from public.teams t where t.id = p_team_id for no key update;
  perform 1 from public.team_members m where (m.team_id, m.user_id) = (p_team_id, v_actor) for share;

  if not private.can_manage_team_activity_folders(p_team_id, v_actor) then
    raise exception 'Only team owners and admins can manage team folders.' using errcode = '42501';
  end if;

  select * into v_folder
  from public.team_activity_folders f
  where (f.team_id, f.id) = (p_team_id, p_folder_id)
  for update;

  if not found then
    raise exception 'This team folder is unavailable.' using errcode = '42501';
  end if;

  if v_folder.revision is distinct from p_expected_revision then
    raise exception 'This team folder changed. Refresh before deleting.' using errcode = 'PT409';
  end if;

  select count(*)::integer into v_unfiled_count
  from public.team_activity_folder_items i
  where (i.team_id, i.folder_id) = (p_team_id, p_folder_id);

  delete from public.team_activity_folders
  where (team_id, id) = (p_team_id, p_folder_id);

  return jsonb_build_object(
    'teamId', p_team_id,
    'folderId', p_folder_id,
    'deleted', true,
    'unfiledEventCount', v_unfiled_count
  );
end;
$$;

create or replace function public.reorder_team_activity_folders(
  p_team_id uuid,
  p_folder_ids uuid[],
  p_expected_folder_ids uuid[]
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_current_ordered_ids uuid[];
  v_input_sorted uuid[];
  v_expected_sorted uuid[];
  v_folders jsonb;
begin
  if p_team_id is null
    or p_folder_ids is null
    or p_expected_folder_ids is null
    or exists (select 1 from unnest(p_folder_ids) as x where x is null)
    or exists (select 1 from unnest(p_expected_folder_ids) as x where x is null) then
    raise exception 'Invalid folder order payload.' using errcode = '22023';
  end if;

  if (select count(distinct x) from unnest(p_folder_ids) as x) <> cardinality(p_folder_ids)
    or (select count(distinct x) from unnest(p_expected_folder_ids) as x) <> cardinality(p_expected_folder_ids) then
    raise exception 'Folder order cannot contain duplicate IDs.' using errcode = '22023';
  end if;

  select coalesce(array_agg(x order by x), array[]::uuid[]) into v_input_sorted from unnest(p_folder_ids) as x;
  select coalesce(array_agg(x order by x), array[]::uuid[]) into v_expected_sorted from unnest(p_expected_folder_ids) as x;
  if v_input_sorted is distinct from v_expected_sorted then
    raise exception 'Target folder order must be a permutation of expected folder IDs.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-activity-folders/' || p_team_id::text, 0));
  perform 1 from public.teams t where t.id = p_team_id for no key update;
  perform 1 from public.team_members m where (m.team_id, m.user_id) = (p_team_id, v_actor) for share;

  if not private.can_manage_team_activity_folders(p_team_id, v_actor) then
    raise exception 'Only team owners and admins can reorder team folders.' using errcode = '42501';
  end if;

  -- Lock all team folders in deterministic UUID order, then compare exact current display order.
  perform 1 from public.team_activity_folders where team_id = p_team_id order by id for update;

  select coalesce(array_agg(f.id order by f.sort_order, f.created_at, f.id), array[]::uuid[])
    into v_current_ordered_ids
    from public.team_activity_folders f
    where f.team_id = p_team_id;

  if v_current_ordered_ids is distinct from p_expected_folder_ids then
    raise exception 'Team folder order changed. Refresh before reordering.' using errcode = 'PT409';
  end if;

  update public.team_activity_folders f
    set sort_order = (ord.pos - 1)::integer,
        revision = f.revision + 1,
        updated_by = v_actor,
        updated_at = clock_timestamp()
    from unnest(p_folder_ids) with ordinality as ord(folder_id, pos)
    where (f.team_id, f.id) = (p_team_id, ord.folder_id)
      and f.sort_order is distinct from (ord.pos - 1)::integer;

  select coalesce(
    jsonb_agg(private.team_activity_folder_json(f) order by f.sort_order, f.created_at, f.id),
    '[]'::jsonb
  )
  into v_folders
  from public.team_activity_folders f
  where f.team_id = p_team_id;

  return jsonb_build_object(
    'teamId', p_team_id,
    'canManage', true,
    'folders', v_folders
  );
end;
$$;

create or replace function public.set_team_activity_folder_items(
  p_team_id uuid,
  p_event_ids uuid[],
  p_folder_id uuid default null,
  p_expected_folder_revision integer default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event_ids uuid[];
  v_valid_count integer;
  v_folder public.team_activity_folders%rowtype;
  v_lock_folder_ids uuid[] := array[]::uuid[];
  v_bumped_ids uuid[] := array[]::uuid[];
  v_dest_changed boolean := false;
  v_affected integer := 0;
  v_updated_revisions jsonb := '{}'::jsonb;
begin
  if p_team_id is null
    or p_event_ids is null
    or cardinality(p_event_ids) = 0
    or cardinality(p_event_ids) > 500
    or exists (select 1 from unnest(p_event_ids) as x where x is null) then
    raise exception 'Select 1 to 500 valid activities.' using errcode = '22023';
  end if;

  if (p_folder_id is null and p_expected_folder_revision is not null)
    or (p_expected_folder_revision is not null and p_expected_folder_revision < 1) then
    raise exception 'Invalid expected folder revision.' using errcode = '22023';
  end if;

  select array_agg(distinct x order by x) into v_event_ids from unnest(p_event_ids) as x;

  -- Standardized lock order: advisory lock -> team -> events (by id) -> team_members -> folders (by id).
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-activity-folders/' || p_team_id::text, 0));
  perform 1 from public.teams t where t.id = p_team_id for no key update;
  perform 1 from public.events e
    where e.team_id = p_team_id and e.id = any(v_event_ids)
    order by e.id
    for key share;
  perform 1 from public.team_members m where (m.team_id, m.user_id) = (p_team_id, v_actor) for share;

  if not private.can_manage_team_activity_folders(p_team_id, v_actor) then
    raise exception 'Only team owners and admins can assign team folders.' using errcode = '42501';
  end if;

  select count(*) into v_valid_count
  from public.events e
  where e.team_id = p_team_id and e.id = any(v_event_ids);

  if v_valid_count <> cardinality(v_event_ids) then
    raise exception 'One or more activities do not belong to this team.' using errcode = '42501';
  end if;

  -- Collect and lock all involved folders in deterministic UUID order.
  select coalesce(array_agg(distinct fid order by fid), array[]::uuid[])
    into v_lock_folder_ids
    from (
      select i.folder_id as fid
      from public.team_activity_folder_items i
      where i.team_id = p_team_id and i.event_id = any(v_event_ids)
      union
      select p_folder_id as fid where p_folder_id is not null
    ) all_fids;

  if cardinality(v_lock_folder_ids) > 0 then
    perform 1 from public.team_activity_folders f
      where f.team_id = p_team_id and f.id = any(v_lock_folder_ids)
      order by f.id
      for update;
  end if;

  if p_folder_id is not null then
    select * into v_folder
    from public.team_activity_folders f
    where (f.team_id, f.id) = (p_team_id, p_folder_id);

    if not found then
      raise exception 'This team folder is unavailable.' using errcode = '42501';
    end if;

    if p_expected_folder_revision is not null and v_folder.revision is distinct from p_expected_folder_revision then
      raise exception 'This team folder changed. Refresh before assigning activities.' using errcode = 'PT409';
    end if;

    select coalesce(array_agg(distinct i.folder_id order by i.folder_id), array[]::uuid[])
      into v_bumped_ids
      from public.team_activity_folder_items i
      where i.team_id = p_team_id
        and i.event_id = any(v_event_ids)
        and i.folder_id <> p_folder_id;

    v_dest_changed := exists (
      select 1 from unnest(v_event_ids) as eid
      where not exists (
        select 1 from public.team_activity_folder_items i
        where (i.team_id, i.event_id, i.folder_id) = (p_team_id, eid, p_folder_id)
      )
    );
    if v_dest_changed then
      v_bumped_ids := array_append(v_bumped_ids, p_folder_id);
    end if;

    insert into public.team_activity_folder_items (team_id, event_id, folder_id, assigned_by, assigned_at)
    select p_team_id, eid, p_folder_id, v_actor, clock_timestamp()
    from unnest(v_event_ids) as eid
    on conflict (team_id, event_id) do update set
      folder_id = excluded.folder_id,
      assigned_by = excluded.assigned_by,
      assigned_at = excluded.assigned_at;
    get diagnostics v_affected = row_count;
    if v_affected <> cardinality(v_event_ids) then
      raise exception 'One or more activities could not be assigned.' using errcode = '42501';
    end if;
  else
    with removed as (
      delete from public.team_activity_folder_items
      where team_id = p_team_id and event_id = any(v_event_ids)
      returning folder_id
    )
    select count(*)::integer, coalesce(array_agg(distinct folder_id order by folder_id), array[]::uuid[])
      into v_affected, v_bumped_ids
      from removed;
  end if;

  if cardinality(v_bumped_ids) > 0 then
    with bumped as (
      update public.team_activity_folders
        set revision = revision + 1,
            updated_by = v_actor,
            updated_at = clock_timestamp()
        where team_id = p_team_id and id = any(v_bumped_ids)
        returning id, revision
    )
    select coalesce(jsonb_object_agg(id::text, revision), '{}'::jsonb)
      into v_updated_revisions
      from bumped;
  end if;

  return jsonb_build_object(
    'teamId', p_team_id,
    'folderId', p_folder_id,
    'eventIds', to_jsonb(v_event_ids),
    'affectedCount', v_affected,
    'updatedFolderRevisions', v_updated_revisions
  );
end;
$$;

-- ============================================================================
-- 6. Personal Cross-Team Activity Folders RPCs
-- ============================================================================

create or replace function public.list_personal_activity_folders()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_folders jsonb;
begin
  select coalesce(
    jsonb_agg(private.personal_activity_folder_json(f, v_actor) order by f.sort_order, f.created_at, f.id),
    '[]'::jsonb
  )
  into v_folders
  from public.personal_activity_folders f
  where f.user_id = v_actor;

  return jsonb_build_object('folders', v_folders);
end;
$$;

create or replace function public.create_personal_activity_folder(
  p_name text,
  p_color_tone text default 'pine',
  p_icon_kind text default 'folder',
  p_icon_badge_text text default null,
  p_parent_id uuid default null,
  p_assign_event_ids uuid[] default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_parsed record;
  v_event_ids uuid[];
  v_folder_count integer;
  v_next_sort integer;
  v_source_folder_ids uuid[] := array[]::uuid[];
  v_affected integer := 0;
  v_updated_revisions jsonb := '{}'::jsonb;
  v_folder public.personal_activity_folders%rowtype;
begin
  select * into strict v_parsed
  from private.activity_folder_parse_fields(p_name, p_color_tone, p_icon_kind, p_icon_badge_text);

  if p_assign_event_ids is not null then
    if cardinality(p_assign_event_ids) > 500
      or exists (select 1 from unnest(p_assign_event_ids) as x where x is null) then
      raise exception 'Invalid event list for personal folder assignment.' using errcode = '22023';
    end if;
    select coalesce(array_agg(distinct x order by x), array[]::uuid[])
      into v_event_ids
      from unnest(p_assign_event_ids) as x;
  end if;

  -- Standardized lock order: advisory lock -> events/memberships -> folders.
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.personal-activity-folders/' || v_actor::text, 0));

  if v_event_ids is not null and cardinality(v_event_ids) > 0 then
    perform private.lock_and_verify_personal_activity_access(v_actor, v_event_ids);

    select coalesce(array_agg(distinct i.folder_id order by i.folder_id), array[]::uuid[])
      into v_source_folder_ids
      from public.personal_activity_folder_items i
      where i.user_id = v_actor and i.event_id = any(v_event_ids);

    if cardinality(v_source_folder_ids) > 0 then
      perform 1 from public.personal_activity_folders f
        where f.user_id = v_actor and f.id = any(v_source_folder_ids)
        order by f.id
        for update;
    end if;
  end if;

  select count(*), coalesce(max(sort_order) + 1, 0)
    into v_folder_count, v_next_sort
    from public.personal_activity_folders
    where user_id = v_actor;

  if v_folder_count >= 100 then
    raise exception 'You can create at most 100 personal activity folders.' using errcode = '23514';
  end if;

  if exists (
    select 1 from public.personal_activity_folders f
    where f.user_id = v_actor and lower(f.name) = lower(v_parsed.name)
  ) then
    raise exception 'A personal folder with this name already exists.' using errcode = '23505';
  end if;

  if p_parent_id is not null then
    perform 1 from public.personal_activity_folders f
    where (f.user_id, f.id) = (v_actor, p_parent_id)
    for share;
    if not found then
      raise exception 'Parent personal folder is unavailable.' using errcode = '42501';
    end if;
  end if;

  insert into public.personal_activity_folders (
    user_id, parent_id, name, color_tone, icon_kind, icon_badge_text, sort_order
  ) values (
    v_actor, p_parent_id, v_parsed.name, v_parsed.color_tone, v_parsed.icon_kind, v_parsed.icon_badge_text,
    v_next_sort
  )
  returning * into v_folder;

  if v_event_ids is not null and cardinality(v_event_ids) > 0 then
    insert into public.personal_activity_folder_items (user_id, team_id, event_id, folder_id, assigned_at)
    select v_actor, e.team_id, e.id, v_folder.id, clock_timestamp()
    from public.events e
    where e.id = any(v_event_ids)
      and private.can_enter_activity(e.team_id, e.id, v_actor)
    on conflict (user_id, event_id) do update set
      team_id = excluded.team_id,
      folder_id = excluded.folder_id,
      assigned_at = excluded.assigned_at;
    get diagnostics v_affected = row_count;
    if v_affected <> cardinality(v_event_ids) then
      raise exception 'One or more activities are no longer accessible to this account.' using errcode = '42501';
    end if;

    if cardinality(v_source_folder_ids) > 0 then
      with bumped as (
        update public.personal_activity_folders
          set revision = revision + 1,
              updated_at = clock_timestamp()
          where user_id = v_actor and id = any(v_source_folder_ids)
          returning id, revision
      )
      select coalesce(jsonb_object_agg(id::text, revision), '{}'::jsonb)
        into v_updated_revisions
        from bumped;
    end if;
  end if;

  return jsonb_build_object(
    'folder', private.personal_activity_folder_json(v_folder, v_actor),
    'updatedFolderRevisions', v_updated_revisions
  );
end;
$$;

create or replace function public.update_personal_activity_folder(
  p_folder_id uuid,
  p_expected_revision integer,
  p_name text,
  p_color_tone text,
  p_icon_kind text,
  p_icon_badge_text text default null,
  p_parent_id uuid default null,
  p_update_parent boolean default false
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_parsed record;
  v_folder public.personal_activity_folders%rowtype;
  v_next_parent uuid;
begin
  if p_folder_id is null or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Select a valid personal folder and revision.' using errcode = '22023';
  end if;

  select * into strict v_parsed
  from private.activity_folder_parse_fields(p_name, p_color_tone, p_icon_kind, p_icon_badge_text);

  perform pg_advisory_xact_lock(hashtextextended('sokubuy.personal-activity-folders/' || v_actor::text, 0));

  select * into v_folder
  from public.personal_activity_folders f
  where (f.user_id, f.id) = (v_actor, p_folder_id)
  for update;

  if not found then
    raise exception 'This personal folder is unavailable.' using errcode = '42501';
  end if;

  if v_folder.revision is distinct from p_expected_revision then
    raise exception 'This personal folder changed. Refresh before saving.' using errcode = 'PT409';
  end if;

  if exists (
    select 1 from public.personal_activity_folders f
    where f.user_id = v_actor
      and f.id <> p_folder_id
      and lower(f.name) = lower(v_parsed.name)
  ) then
    raise exception 'A personal folder with this name already exists.' using errcode = '23505';
  end if;

  if coalesce(p_update_parent, false) then
    v_next_parent := p_parent_id;
    if v_next_parent = p_folder_id then
      raise exception 'A personal folder cannot be its own parent.' using errcode = '22023';
    end if;
    if v_next_parent is not null then
      perform 1 from public.personal_activity_folders f
      where (f.user_id, f.id) = (v_actor, v_next_parent)
      for share;
      if not found then
        raise exception 'Parent personal folder is unavailable.' using errcode = '42501';
      end if;
    end if;
  else
    v_next_parent := v_folder.parent_id;
  end if;

  update public.personal_activity_folders
    set name = v_parsed.name,
        color_tone = v_parsed.color_tone,
        icon_kind = v_parsed.icon_kind,
        icon_badge_text = v_parsed.icon_badge_text,
        parent_id = v_next_parent,
        revision = revision + 1,
        updated_at = clock_timestamp()
    where (user_id, id) = (v_actor, p_folder_id)
    returning * into v_folder;

  return jsonb_build_object('folder', private.personal_activity_folder_json(v_folder, v_actor));
end;
$$;

create or replace function public.delete_personal_activity_folder(
  p_folder_id uuid,
  p_expected_revision integer
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_folder public.personal_activity_folders%rowtype;
  v_unfiled_count integer;
  v_reparented_count integer := 0;
begin
  if p_folder_id is null or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Select a valid personal folder and revision.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sokubuy.personal-activity-folders/' || v_actor::text, 0));

  select * into v_folder
  from public.personal_activity_folders f
  where (f.user_id, f.id) = (v_actor, p_folder_id)
  for update;

  if not found then
    raise exception 'This personal folder is unavailable.' using errcode = '42501';
  end if;

  if v_folder.revision is distinct from p_expected_revision then
    raise exception 'This personal folder changed. Refresh before deleting.' using errcode = 'PT409';
  end if;

  select count(*)::integer into v_unfiled_count
  from public.personal_activity_folder_items i
  where (i.user_id, i.folder_id) = (v_actor, p_folder_id)
    and private.can_enter_activity(i.team_id, i.event_id, v_actor);

  -- Lift direct children to the deleted folder's parent before deleting.
  update public.personal_activity_folders
    set parent_id = v_folder.parent_id,
        revision = revision + 1,
        updated_at = clock_timestamp()
    where user_id = v_actor and parent_id = p_folder_id;
  get diagnostics v_reparented_count = row_count;

  delete from public.personal_activity_folders
  where (user_id, id) = (v_actor, p_folder_id);

  return jsonb_build_object(
    'folderId', p_folder_id,
    'deleted', true,
    'unfiledEventCount', v_unfiled_count,
    'reparentedChildCount', v_reparented_count
  );
end;
$$;

create or replace function public.reorder_personal_activity_folders(
  p_folder_ids uuid[],
  p_expected_folder_ids uuid[]
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_current_ordered_ids uuid[];
  v_input_sorted uuid[];
  v_expected_sorted uuid[];
  v_folders jsonb;
begin
  if p_folder_ids is null
    or p_expected_folder_ids is null
    or exists (select 1 from unnest(p_folder_ids) as x where x is null)
    or exists (select 1 from unnest(p_expected_folder_ids) as x where x is null) then
    raise exception 'Invalid folder order payload.' using errcode = '22023';
  end if;

  if (select count(distinct x) from unnest(p_folder_ids) as x) <> cardinality(p_folder_ids)
    or (select count(distinct x) from unnest(p_expected_folder_ids) as x) <> cardinality(p_expected_folder_ids) then
    raise exception 'Folder order cannot contain duplicate IDs.' using errcode = '22023';
  end if;

  select coalesce(array_agg(x order by x), array[]::uuid[]) into v_input_sorted from unnest(p_folder_ids) as x;
  select coalesce(array_agg(x order by x), array[]::uuid[]) into v_expected_sorted from unnest(p_expected_folder_ids) as x;
  if v_input_sorted is distinct from v_expected_sorted then
    raise exception 'Target folder order must be a permutation of expected folder IDs.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sokubuy.personal-activity-folders/' || v_actor::text, 0));

  perform 1 from public.personal_activity_folders where user_id = v_actor order by id for update;

  select coalesce(array_agg(f.id order by f.sort_order, f.created_at, f.id), array[]::uuid[])
    into v_current_ordered_ids
    from public.personal_activity_folders f
    where f.user_id = v_actor;

  if v_current_ordered_ids is distinct from p_expected_folder_ids then
    raise exception 'Personal folder order changed. Refresh before reordering.' using errcode = 'PT409';
  end if;

  update public.personal_activity_folders f
    set sort_order = (ord.pos - 1)::integer,
        revision = f.revision + 1,
        updated_at = clock_timestamp()
    from unnest(p_folder_ids) with ordinality as ord(folder_id, pos)
    where (f.user_id, f.id) = (v_actor, ord.folder_id)
      and f.sort_order is distinct from (ord.pos - 1)::integer;

  select coalesce(
    jsonb_agg(private.personal_activity_folder_json(f, v_actor) order by f.sort_order, f.created_at, f.id),
    '[]'::jsonb
  )
  into v_folders
  from public.personal_activity_folders f
  where f.user_id = v_actor;

  return jsonb_build_object('folders', v_folders);
end;
$$;

create or replace function public.set_personal_activity_folder_items(
  p_event_ids uuid[],
  p_folder_id uuid default null,
  p_expected_folder_revision integer default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event_ids uuid[];
  v_folder public.personal_activity_folders%rowtype;
  v_lock_folder_ids uuid[] := array[]::uuid[];
  v_bumped_ids uuid[] := array[]::uuid[];
  v_dest_changed boolean := false;
  v_affected integer := 0;
  v_updated_revisions jsonb := '{}'::jsonb;
begin
  if p_event_ids is null
    or cardinality(p_event_ids) = 0
    or cardinality(p_event_ids) > 500
    or exists (select 1 from unnest(p_event_ids) as x where x is null) then
    raise exception 'Select 1 to 500 valid activities.' using errcode = '22023';
  end if;

  if (p_folder_id is null and p_expected_folder_revision is not null)
    or (p_expected_folder_revision is not null and p_expected_folder_revision < 1) then
    raise exception 'Invalid expected folder revision.' using errcode = '22023';
  end if;

  select array_agg(distinct x order by x) into v_event_ids from unnest(p_event_ids) as x;

  -- Standardized lock order: advisory lock -> events/memberships -> folders (by id).
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.personal-activity-folders/' || v_actor::text, 0));
  perform private.lock_and_verify_personal_activity_access(v_actor, v_event_ids);

  select coalesce(array_agg(distinct fid order by fid), array[]::uuid[])
    into v_lock_folder_ids
    from (
      select i.folder_id as fid
      from public.personal_activity_folder_items i
      where i.user_id = v_actor and i.event_id = any(v_event_ids)
      union
      select p_folder_id as fid where p_folder_id is not null
    ) all_fids;

  if cardinality(v_lock_folder_ids) > 0 then
    perform 1 from public.personal_activity_folders f
      where f.user_id = v_actor and f.id = any(v_lock_folder_ids)
      order by f.id
      for update;
  end if;

  if p_folder_id is not null then
    select * into v_folder
    from public.personal_activity_folders f
    where (f.user_id, f.id) = (v_actor, p_folder_id);

    if not found then
      raise exception 'This personal folder is unavailable.' using errcode = '42501';
    end if;

    if p_expected_folder_revision is not null and v_folder.revision is distinct from p_expected_folder_revision then
      raise exception 'This personal folder changed. Refresh before assigning activities.' using errcode = 'PT409';
    end if;

    select coalesce(array_agg(distinct i.folder_id order by i.folder_id), array[]::uuid[])
      into v_bumped_ids
      from public.personal_activity_folder_items i
      where i.user_id = v_actor
        and i.event_id = any(v_event_ids)
        and i.folder_id <> p_folder_id;

    v_dest_changed := exists (
      select 1 from unnest(v_event_ids) as eid
      where not exists (
        select 1 from public.personal_activity_folder_items i
        where (i.user_id, i.event_id, i.folder_id) = (v_actor, eid, p_folder_id)
      )
    );
    if v_dest_changed then
      v_bumped_ids := array_append(v_bumped_ids, p_folder_id);
    end if;

    insert into public.personal_activity_folder_items (user_id, team_id, event_id, folder_id, assigned_at)
    select v_actor, e.team_id, e.id, p_folder_id, clock_timestamp()
    from public.events e
    where e.id = any(v_event_ids)
      and private.can_enter_activity(e.team_id, e.id, v_actor)
    on conflict (user_id, event_id) do update set
      team_id = excluded.team_id,
      folder_id = excluded.folder_id,
      assigned_at = excluded.assigned_at;
    get diagnostics v_affected = row_count;
    if v_affected <> cardinality(v_event_ids) then
      raise exception 'One or more activities are no longer accessible to this account.' using errcode = '42501';
    end if;
  else
    with removed as (
      delete from public.personal_activity_folder_items i
      where i.user_id = v_actor
        and i.event_id = any(v_event_ids)
        and private.can_enter_activity(i.team_id, i.event_id, v_actor)
      returning folder_id
    )
    select count(*)::integer, coalesce(array_agg(distinct folder_id order by folder_id), array[]::uuid[])
      into v_affected, v_bumped_ids
      from removed;
  end if;

  if cardinality(v_bumped_ids) > 0 then
    with bumped as (
      update public.personal_activity_folders
        set revision = revision + 1,
            updated_at = clock_timestamp()
        where user_id = v_actor and id = any(v_bumped_ids)
        returning id, revision
    )
    select coalesce(jsonb_object_agg(id::text, revision), '{}'::jsonb)
      into v_updated_revisions
      from bumped;
  end if;

  return jsonb_build_object(
    'folderId', p_folder_id,
    'eventIds', to_jsonb(v_event_ids),
    'affectedCount', v_affected,
    'updatedFolderRevisions', v_updated_revisions
  );
end;
$$;

-- ============================================================================
-- 7. Explicit Function Execute Grants & Schema Reload
-- ============================================================================

revoke all on function
  private.activity_folder_name_valid(text),
  private.activity_folder_tone_valid(text),
  private.activity_folder_icon_valid(text, text),
  private.can_manage_team_activity_folders(uuid, uuid),
  private.can_enter_activity(uuid, uuid, uuid),
  private.can_read_team_activity_folders(uuid),
  private.can_enter_my_activity(uuid, uuid),
  private.guard_personal_activity_folder_hierarchy(),
  private.activity_folder_parse_fields(text, text, text, text),
  private.activity_folder_icon_json(text, text),
  private.team_activity_folder_json(public.team_activity_folders),
  private.personal_activity_folder_json(public.personal_activity_folders, uuid),
  private.lock_and_verify_personal_activity_access(uuid, uuid[]),
  public.list_team_activity_folders(uuid),
  public.create_team_activity_folder(uuid, text, text, text, text, uuid[]),
  public.update_team_activity_folder(uuid, uuid, integer, text, text, text, text),
  public.delete_team_activity_folder(uuid, uuid, integer),
  public.reorder_team_activity_folders(uuid, uuid[], uuid[]),
  public.set_team_activity_folder_items(uuid, uuid[], uuid, integer),
  public.list_personal_activity_folders(),
  public.create_personal_activity_folder(text, text, text, text, uuid, uuid[]),
  public.update_personal_activity_folder(uuid, integer, text, text, text, text, uuid, boolean),
  public.delete_personal_activity_folder(uuid, integer),
  public.reorder_personal_activity_folders(uuid[], uuid[]),
  public.set_personal_activity_folder_items(uuid[], uuid, integer)
  from public, anon, authenticated, service_role;

grant execute on function
  private.activity_folder_name_valid(text),
  private.activity_folder_tone_valid(text),
  private.activity_folder_icon_valid(text, text),
  private.can_read_team_activity_folders(uuid),
  private.can_enter_my_activity(uuid, uuid),
  public.list_team_activity_folders(uuid),
  public.create_team_activity_folder(uuid, text, text, text, text, uuid[]),
  public.update_team_activity_folder(uuid, uuid, integer, text, text, text, text),
  public.delete_team_activity_folder(uuid, uuid, integer),
  public.reorder_team_activity_folders(uuid, uuid[], uuid[]),
  public.set_team_activity_folder_items(uuid, uuid[], uuid, integer),
  public.list_personal_activity_folders(),
  public.create_personal_activity_folder(text, text, text, text, uuid, uuid[]),
  public.update_personal_activity_folder(uuid, integer, text, text, text, text, uuid, boolean),
  public.delete_personal_activity_folder(uuid, integer),
  public.reorder_personal_activity_folders(uuid[], uuid[]),
  public.set_personal_activity_folder_items(uuid[], uuid, integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;
