-- D1+: expand the keys in place. Assignment metadata and foreign keys survive.
begin;
set local lock_timeout = '5s';

alter table public.team_activity_folder_items
  drop constraint team_activity_folder_items_pkey,
  add primary key (team_id, event_id, folder_id);
alter table public.personal_activity_folder_items
  drop constraint personal_activity_folder_items_pkey,
  add primary key (user_id, event_id, folder_id);

-- Direct writes take the same transaction lock as the RPCs before counting.
create or replace function private.guard_team_activity_folder_item_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.team-activity-folders/' || new.team_id::text, 0));
  if (select count(*) from public.team_activity_folder_items i
    where (i.team_id, i.event_id) = (new.team_id, new.event_id)) > 5 then
    raise exception 'An activity can belong to at most 5 team folders.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger team_activity_folder_item_limit
  after insert or update on public.team_activity_folder_items
  for each row execute function private.guard_team_activity_folder_item_limit();

create or replace function private.guard_personal_activity_folder_item_limit()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.personal-activity-folders/' || new.user_id::text, 0));
  if (select count(*) from public.personal_activity_folder_items i
    where (i.user_id, i.event_id) = (new.user_id, new.event_id)) > 5 then
    raise exception 'An activity can belong to at most 5 personal folders.' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger personal_activity_folder_item_limit
  after insert or update on public.personal_activity_folder_items
  for each row execute function private.guard_personal_activity_folder_item_limit();

-- Team snapshots include both directions. Legacy create/set still move exclusively.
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
    'folders', v_folders,
    'maxFoldersPerEvent', 5,
    'eventFolderIds', (select coalesce(jsonb_object_agg(tags.event_id, tags.folder_ids), '{}'::jsonb)
      from (
        select i.event_id, jsonb_agg(f.id order by f.sort_order, f.created_at, f.id) as folder_ids
        from public.team_activity_folder_items i
        join public.team_activity_folders f on (f.team_id, f.id) = (i.team_id, i.folder_id)
        where i.team_id = p_team_id
        group by i.event_id
      ) tags)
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

  return public.list_team_activity_folders(p_team_id);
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
    delete from public.team_activity_folder_items
      where team_id = p_team_id and event_id = any(v_event_ids)
        and folder_id <> v_folder.id;

    insert into public.team_activity_folder_items (team_id, event_id, folder_id, assigned_by, assigned_at)
    select p_team_id, eid, v_folder.id, v_actor, clock_timestamp()
    from unnest(v_event_ids) as eid
    on conflict (team_id, event_id, folder_id) do update set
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

    delete from public.team_activity_folder_items
      where team_id = p_team_id and event_id = any(v_event_ids)
        and folder_id <> p_folder_id;

    insert into public.team_activity_folder_items (team_id, event_id, folder_id, assigned_by, assigned_at)
    select p_team_id, eid, p_folder_id, v_actor, clock_timestamp()
    from unnest(v_event_ids) as eid
    on conflict (team_id, event_id, folder_id) do update set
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
  where (i.team_id, i.folder_id) = (p_team_id, p_folder_id)
    and not exists (select 1 from public.team_activity_folder_items other
      where (other.team_id, other.event_id) = (i.team_id, i.event_id)
        and other.folder_id <> p_folder_id);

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

-- Personal snapshots include both directions. Legacy create/set still move exclusively.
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

  return jsonb_build_object(
    'folders', v_folders,
    'maxFoldersPerEvent', 5,
    'eventFolderIds', (select coalesce(jsonb_object_agg(tags.event_id, tags.folder_ids), '{}'::jsonb)
      from (
        select i.event_id, jsonb_agg(f.id order by f.sort_order, f.created_at, f.id) as folder_ids
        from public.personal_activity_folder_items i
        join public.personal_activity_folders f on (f.user_id, f.id) = (i.user_id, i.folder_id)
        where i.user_id = v_actor and private.can_enter_activity(i.team_id, i.event_id, v_actor)
        group by i.event_id
      ) tags)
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

  return public.list_personal_activity_folders();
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
    delete from public.personal_activity_folder_items
      where user_id = v_actor and event_id = any(v_event_ids)
        and folder_id <> v_folder.id;

    insert into public.personal_activity_folder_items (user_id, team_id, event_id, folder_id, assigned_at)
    select v_actor, e.team_id, e.id, v_folder.id, clock_timestamp()
    from public.events e
    where e.id = any(v_event_ids)
      and private.can_enter_activity(e.team_id, e.id, v_actor)
    on conflict (user_id, event_id, folder_id) do update set
      team_id = excluded.team_id,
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

    delete from public.personal_activity_folder_items
      where user_id = v_actor and event_id = any(v_event_ids)
        and folder_id <> p_folder_id;

    insert into public.personal_activity_folder_items (user_id, team_id, event_id, folder_id, assigned_at)
    select v_actor, e.team_id, e.id, p_folder_id, clock_timestamp()
    from public.events e
    where e.id = any(v_event_ids)
      and private.can_enter_activity(e.team_id, e.id, v_actor)
    on conflict (user_id, event_id, folder_id) do update set
      team_id = excluded.team_id,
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
    and not exists (select 1 from public.personal_activity_folder_items other
      where (other.user_id, other.event_id) = (i.user_id, i.event_id)
        and other.folder_id <> p_folder_id)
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

-- Validate JSON types before casting. A revision must fit the integer column.
create or replace function private.validate_activity_folder_assignment(
  p_event_ids uuid[], p_folder_ids uuid[], p_mode text, p_expected_folder_revisions jsonb
) returns void language plpgsql immutable security invoker set search_path = '' as $$
begin
  if p_event_ids is null or cardinality(p_event_ids) not between 1 and 500
    or exists (select 1 from unnest(p_event_ids) x where x is null)
    or p_folder_ids is null or exists (select 1 from unnest(p_folder_ids) x where x is null)
    or p_mode is null or p_mode not in ('set', 'add', 'remove')
    or (p_mode <> 'set' and cardinality(p_folder_ids) = 0) then
    raise exception 'Invalid folder assignment.' using errcode = '22023';
  end if;
  if p_expected_folder_revisions is null then return; end if;
  if jsonb_typeof(p_expected_folder_revisions) <> 'object' then
    raise exception 'Expected a folder revision object.' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_each(p_expected_folder_revisions) x
    where x.key collate "C" !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      or case when jsonb_typeof(x.value) = 'number' then
        x.value::text !~ '^[1-9][0-9]*$' or x.value::numeric > 2147483647
      else true end) then
    raise exception 'Invalid expected folder revision.' using errcode = '22023';
  end if;
end;
$$;

create or replace function public.assign_team_activity_folder_items(
  p_team_id uuid,
  p_event_ids uuid[],
  p_folder_ids uuid[],
  p_mode text default 'set',
  p_expected_folder_revisions jsonb default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event_ids uuid[];
  v_folder_ids uuid[];
  v_valid_count integer;
  v_affected integer;
  v_updated_revisions jsonb;
begin
  if p_team_id is null then
    raise exception 'Team ID is required.' using errcode = '22023';
  end if;
  perform private.validate_activity_folder_assignment(p_event_ids, p_folder_ids, p_mode, p_expected_folder_revisions);
  v_event_ids := array(select distinct x from unnest(p_event_ids) x order by x);
  v_folder_ids := array(select distinct x from unnest(p_folder_ids) x order by x);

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

  perform 1 from public.team_activity_folders f
    where f.team_id = p_team_id and (
      f.id = any(v_folder_ids)
      or f.id in (select i.folder_id from public.team_activity_folder_items i
        where i.team_id = p_team_id and i.event_id = any(v_event_ids))
      or f.id in (select k::uuid from jsonb_object_keys(p_expected_folder_revisions) k)
    )
    order by f.id for update;

  if (select count(*) from public.team_activity_folders f
    where f.team_id = p_team_id and f.id = any(v_folder_ids)) <> cardinality(v_folder_ids) then
    raise exception 'One or more team folders are unavailable.' using errcode = '42501';
  end if;
  if exists (
    select 1 from jsonb_each_text(p_expected_folder_revisions) x
    left join public.team_activity_folders f on (f.team_id, f.id) = (p_team_id, x.key::uuid)
    where f.revision is distinct from x.value::integer
  ) then
    raise exception 'A team folder changed. Refresh before assigning activities.' using errcode = 'PT409';
  end if;
  -- Guarded replacements must cover every existing membership that `set` would remove.
  if p_mode = 'set' and p_expected_folder_revisions is not null and exists (
    select 1 from public.team_activity_folder_items i
    where i.team_id = p_team_id
      and i.event_id = any(v_event_ids)
      and i.folder_id <> all(v_folder_ids)
      and not (p_expected_folder_revisions ? i.folder_id::text)
  ) then
    raise exception 'Team folder memberships changed. Refresh before replacing folders.' using errcode = 'PT409';
  end if;

  -- Count only existing tags outside the requested set to avoid double counting.
  if (p_mode in ('set', 'add') and cardinality(v_folder_ids) > 5)
    or (p_mode = 'add' and exists (
      select 1 from public.team_activity_folder_items i
      where i.team_id = p_team_id and i.event_id = any(v_event_ids) and i.folder_id <> all(v_folder_ids)
      group by i.event_id having count(*) + cardinality(v_folder_ids) > 5
    )) then
    raise exception 'An activity can belong to at most 5 team folders.' using errcode = '23514';
  end if;

  -- The two writes target disjoint keys. Count changed events once and bump
  -- each changed folder once, even when a batch touches it multiple times.
  with removed as (
    delete from public.team_activity_folder_items i
    where i.team_id = p_team_id and i.event_id = any(v_event_ids)
      and ((p_mode = 'set' and i.folder_id <> all(v_folder_ids))
        or (p_mode = 'remove' and i.folder_id = any(v_folder_ids)))
    returning event_id, folder_id
  ), added as (
    insert into public.team_activity_folder_items (team_id, event_id, folder_id, assigned_by)
    select p_team_id, e.id, tag.id, v_actor
    from public.events e cross join unnest(v_folder_ids) tag(id)
    where p_mode in ('set', 'add') and e.id = any(v_event_ids) and e.team_id = p_team_id
    on conflict (team_id, event_id, folder_id) do nothing
    returning event_id, folder_id
  ), changed as (
    select * from removed union all select * from added
  ), bumped as (
    update public.team_activity_folders f
      set revision = f.revision + 1, updated_by = v_actor, updated_at = clock_timestamp()
    where f.team_id = p_team_id and f.id in (select folder_id from changed)
    returning f.id, f.revision
  )
  select (select count(distinct event_id)::integer from changed),
    coalesce(jsonb_object_agg(id, revision), '{}'::jsonb)
    into v_affected, v_updated_revisions from bumped;

  return jsonb_build_object(
    'teamId', p_team_id, 'mode', p_mode, 'eventIds', v_event_ids, 'folderIds', v_folder_ids,
    'affectedCount', v_affected, 'updatedFolderRevisions', v_updated_revisions,
    'items', (select jsonb_agg(jsonb_build_object(
      'eventId', eid, 'folderIds', array(
        select f.id from public.team_activity_folder_items i
        join public.team_activity_folders f on (f.team_id, f.id) = (i.team_id, i.folder_id)
        where i.team_id = p_team_id and i.event_id = eid
        order by f.sort_order, f.created_at, f.id)
    ) order by eid) from unnest(v_event_ids) eid)
  );
end;
$$;

create or replace function public.assign_personal_activity_folder_items(
  p_event_ids uuid[],
  p_folder_ids uuid[],
  p_mode text default 'set',
  p_expected_folder_revisions jsonb default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_event_ids uuid[];
  v_folder_ids uuid[];
  v_affected integer;
  v_updated_revisions jsonb;
begin
  perform private.validate_activity_folder_assignment(p_event_ids, p_folder_ids, p_mode, p_expected_folder_revisions);
  v_event_ids := array(select distinct x from unnest(p_event_ids) x order by x);
  v_folder_ids := array(select distinct x from unnest(p_folder_ids) x order by x);

  -- Standardized lock order: advisory lock -> events/memberships -> folders (by id).
  perform pg_advisory_xact_lock(hashtextextended('sokubuy.personal-activity-folders/' || v_actor::text, 0));
  perform private.lock_and_verify_personal_activity_access(v_actor, v_event_ids);

  perform 1 from public.personal_activity_folders f
    where f.user_id = v_actor and (
      f.id = any(v_folder_ids)
      or f.id in (select i.folder_id from public.personal_activity_folder_items i
        where i.user_id = v_actor and i.event_id = any(v_event_ids))
      or f.id in (select k::uuid from jsonb_object_keys(p_expected_folder_revisions) k)
    )
    order by f.id for update;

  if (select count(*) from public.personal_activity_folders f
    where f.user_id = v_actor and f.id = any(v_folder_ids)) <> cardinality(v_folder_ids) then
    raise exception 'One or more personal folders are unavailable.' using errcode = '42501';
  end if;
  if exists (
    select 1 from jsonb_each_text(p_expected_folder_revisions) x
    left join public.personal_activity_folders f on (f.user_id, f.id) = (v_actor, x.key::uuid)
    where f.revision is distinct from x.value::integer
  ) then
    raise exception 'A personal folder changed. Refresh before assigning activities.' using errcode = 'PT409';
  end if;
  -- Guarded replacements must cover every existing membership that `set` would remove.
  if p_mode = 'set' and p_expected_folder_revisions is not null and exists (
    select 1 from public.personal_activity_folder_items i
    where i.user_id = v_actor
      and i.event_id = any(v_event_ids)
      and i.folder_id <> all(v_folder_ids)
      and not (p_expected_folder_revisions ? i.folder_id::text)
  ) then
    raise exception 'Personal folder memberships changed. Refresh before replacing folders.' using errcode = 'PT409';
  end if;

  -- Count only existing tags outside the requested set to avoid double counting.
  if (p_mode in ('set', 'add') and cardinality(v_folder_ids) > 5)
    or (p_mode = 'add' and exists (
      select 1 from public.personal_activity_folder_items i
      where i.user_id = v_actor and i.event_id = any(v_event_ids) and i.folder_id <> all(v_folder_ids)
      group by i.event_id having count(*) + cardinality(v_folder_ids) > 5
    )) then
    raise exception 'An activity can belong to at most 5 personal folders.' using errcode = '23514';
  end if;

  -- The two writes target disjoint keys. Count changed events once and bump
  -- each changed folder once, even when a batch touches it multiple times.
  with removed as (
    delete from public.personal_activity_folder_items i
    where i.user_id = v_actor and i.event_id = any(v_event_ids)
      and ((p_mode = 'set' and i.folder_id <> all(v_folder_ids))
        or (p_mode = 'remove' and i.folder_id = any(v_folder_ids)))
    returning event_id, folder_id
  ), added as (
    insert into public.personal_activity_folder_items (user_id, team_id, event_id, folder_id)
    select v_actor, e.team_id, e.id, tag.id
    from public.events e cross join unnest(v_folder_ids) tag(id)
    where p_mode in ('set', 'add') and e.id = any(v_event_ids)
    on conflict (user_id, event_id, folder_id) do nothing
    returning event_id, folder_id
  ), changed as (
    select * from removed union all select * from added
  ), bumped as (
    update public.personal_activity_folders f
      set revision = f.revision + 1, updated_at = clock_timestamp()
    where f.user_id = v_actor and f.id in (select folder_id from changed)
    returning f.id, f.revision
  )
  select (select count(distinct event_id)::integer from changed),
    coalesce(jsonb_object_agg(id, revision), '{}'::jsonb)
    into v_affected, v_updated_revisions from bumped;

  return jsonb_build_object(
    'mode', p_mode, 'eventIds', v_event_ids, 'folderIds', v_folder_ids,
    'affectedCount', v_affected, 'updatedFolderRevisions', v_updated_revisions,
    'items', (select jsonb_agg(jsonb_build_object(
      'eventId', eid, 'folderIds', array(
        select f.id from public.personal_activity_folder_items i
        join public.personal_activity_folders f on (f.user_id, f.id) = (i.user_id, i.folder_id)
        where i.user_id = v_actor and i.event_id = eid
        order by f.sort_order, f.created_at, f.id)
    ) order by eid) from unnest(v_event_ids) eid)
  );
end;
$$;

revoke all on function
  private.guard_team_activity_folder_item_limit(),
  private.guard_personal_activity_folder_item_limit(),
  private.validate_activity_folder_assignment(uuid[], uuid[], text, jsonb),
  public.list_team_activity_folders(uuid),
  public.reorder_team_activity_folders(uuid, uuid[], uuid[]),
  public.create_team_activity_folder(uuid, text, text, text, text, uuid[]),
  public.set_team_activity_folder_items(uuid, uuid[], uuid, integer),
  public.delete_team_activity_folder(uuid, uuid, integer),
  public.list_personal_activity_folders(),
  public.reorder_personal_activity_folders(uuid[], uuid[]),
  public.create_personal_activity_folder(text, text, text, text, uuid, uuid[]),
  public.set_personal_activity_folder_items(uuid[], uuid, integer),
  public.delete_personal_activity_folder(uuid, integer),
  public.assign_team_activity_folder_items(uuid, uuid[], uuid[], text, jsonb),
  public.assign_personal_activity_folder_items(uuid[], uuid[], text, jsonb)
  from public, anon, authenticated, service_role;

grant execute on function
  public.list_team_activity_folders(uuid),
  public.reorder_team_activity_folders(uuid, uuid[], uuid[]),
  public.create_team_activity_folder(uuid, text, text, text, text, uuid[]),
  public.set_team_activity_folder_items(uuid, uuid[], uuid, integer),
  public.delete_team_activity_folder(uuid, uuid, integer),
  public.list_personal_activity_folders(),
  public.reorder_personal_activity_folders(uuid[], uuid[]),
  public.create_personal_activity_folder(text, text, text, text, uuid, uuid[]),
  public.set_personal_activity_folder_items(uuid[], uuid, integer),
  public.delete_personal_activity_folder(uuid, integer),
  public.assign_team_activity_folder_items(uuid, uuid[], uuid[], text, jsonb),
  public.assign_personal_activity_folder_items(uuid[], uuid[], text, jsonb)
  to authenticated;

notify pgrst, 'reload schema';
commit;
