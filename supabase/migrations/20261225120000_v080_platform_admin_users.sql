-- Wave E2: Platform Super Admin User Directory & Account Governance.
-- Purely incremental: adds private.platform_user_governance, suspension guards on
-- authenticated workspace entrypoints (without altering auth.users or C109 field hot tables),
-- and strict super-admin SECURITY DEFINER RPCs with PT409 optimistic locking and anti-self-lock.
begin;

-- ============================================================================
-- 1. Private User Governance Table (RLS deny_clients, zero direct privileges)
-- ============================================================================

create table private.platform_user_governance (
  user_id uuid primary key references auth.users(id) on delete cascade,
  is_suspended boolean not null default false,
  suspend_reason text not null default '' check (char_length(suspend_reason) <= 300),
  admin_note text not null default '' check (char_length(admin_note) <= 1000),
  version integer not null default 1 check (version >= 1),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

create index platform_user_governance_suspended_idx
  on private.platform_user_governance (updated_at desc)
  where is_suspended = true;

alter table private.platform_user_governance enable row level security;
revoke all on private.platform_user_governance from public, anon, authenticated, service_role;
create policy deny_clients on private.platform_user_governance
  for all to anon, authenticated using (false) with check (false);

-- ============================================================================
-- 2. Private Governance & Suspension Helpers
-- ============================================================================

create function private.is_platform_super_admin_user(p_user_id uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select p_user_id is not null and exists (
    select 1
    from private.platform_super_admins psa
    where psa.user_id = p_user_id
  );
$$;

revoke all on function private.is_platform_super_admin_user(uuid) from public, anon, authenticated, service_role;

create function private.is_current_user_platform_suspended() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and exists (
      select 1
      from private.platform_user_governance g
      where g.user_id = auth.uid()
        and g.is_suspended = true
    )
    and not private.is_platform_super_admin_user(auth.uid());
$$;

revoke all on function private.is_current_user_platform_suspended() from public, anon, authenticated, service_role;

create function private.current_user_platform_suspension() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := auth.uid();
  v_reason text;
begin
  if v_user is null or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb then
    return null;
  end if;
  if private.is_platform_super_admin_user(v_user) then
    return null;
  end if;
  select g.suspend_reason
    into v_reason
    from private.platform_user_governance g
    join auth.users u on u.id = g.user_id
    where g.user_id = v_user
      and coalesce(u.is_anonymous, false) = false
      and g.is_suspended = true;
  if not found then
    return null;
  end if;
  return jsonb_build_object(
    'teams', '[]'::jsonb,
    'events', '[]'::jsonb,
    'platformSuspended', true,
    'suspendReason', coalesce(v_reason, '')
  );
end;
$$;

revoke all on function private.current_user_platform_suspension() from public, anon, authenticated, service_role;
grant execute on function private.current_user_platform_suspension() to authenticated;

-- ============================================================================
-- 3. Unified Authenticated Actor & Workspace Entrypoint Suspension Guards
-- ============================================================================

create or replace function private.member_actor() returns uuid
language plpgsql stable security invoker set search_path = '' as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id = v_user) then
    raise exception 'A permanent signed-in account is required.' using errcode = '42501';
  end if;
  if private.is_current_user_platform_suspended() then
    raise exception 'This account has been suspended by a platform administrator.' using errcode = '42501';
  end if;
  return v_user;
end;
$$;

-- Return a structured suspended payload on workspace load before delegating to private.list_my_access_spaces().
create or replace function public.list_my_access_spaces() returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_suspended jsonb := private.current_user_platform_suspension();
begin
  if v_suspended is not null then
    return v_suspended;
  end if;
  return private.list_my_access_spaces();
end;
$$;

revoke all on function public.list_my_access_spaces() from public, anon, authenticated;
grant execute on function public.list_my_access_spaces() to authenticated;

-- Guard legacy direct-auth.uid() workspace creation entrypoints without overwriting tombstone logic.
do $$
declare
  v_sig text;
  v_src text;
  v_needle text := $n$raise exception 'A permanent signed-in account is required.' using errcode = '42501';$n$ || E'\n' || '  end if;';
  v_patch text := $p$raise exception 'A permanent signed-in account is required.' using errcode = '42501';$p$ || E'\n' || '  end if;' || E'\n'
    || $p$  if private.is_current_user_platform_suspended() then$p$ || E'\n'
    || $p$    raise exception 'This account has been suspended by a platform administrator.' using errcode = '42501';$p$ || E'\n'
    || $p$  end if;$p$;
begin
  foreach v_sig in array array[
    'private.bootstrap_team_and_event(uuid,text,text,text)',
    'private.create_team_event(uuid,uuid,text)'
  ] loop
    v_src := replace(pg_get_functiondef(v_sig::regprocedure), E'\r\n', E'\n');
    if position('is_current_user_platform_suspended()' in v_src) = 0 then
      if position(v_needle in v_src) = 0 then
        raise exception 'Unexpected guard block in %', v_sig;
      end if;
      v_src := replace(v_src, v_needle, v_patch);
      execute v_src;
    end if;
  end loop;
end $$;

-- ============================================================================
-- 4. Platform Super Admin User Directory & Account Governance RPCs
-- ============================================================================

create function public.platform_admin_list_users(
  p_search text default null,
  p_filter text default 'all',
  p_limit integer default 20,
  p_offset integer default 0
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_filter text := lower(btrim(coalesce(p_filter, 'all')));
  v_search text := btrim(coalesce(p_search, ''));
  v_pattern text;
  v_limit integer := least(greatest(coalesce(p_limit, 20), 1), 100);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_total integer := 0;
  v_stats jsonb;
  v_items jsonb := '[]'::jsonb;
begin
  perform private.require_platform_super_admin();

  if v_filter not in ('all', 'active', 'suspended', 'super_admin') then
    raise exception 'Invalid user directory filter.' using errcode = '22023';
  end if;

  if v_search <> '' then
    v_pattern := '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select jsonb_build_object(
    'totalUsers', count(*)::integer,
    'activeLast7Days', count(*) filter (where u.last_sign_in_at >= now() - interval '7 days')::integer,
    'suspendedUsers', count(*) filter (where coalesce(g.is_suspended, false) and not private.is_platform_super_admin_user(u.id))::integer,
    'superAdminUsers', count(*) filter (where private.is_platform_super_admin_user(u.id))::integer
  )
    into v_stats
    from auth.users u
    left join private.platform_user_governance g on g.user_id = u.id
    where coalesce(u.is_anonymous, false) = false;

  with base as (
    select
      u.id as user_id,
      coalesce(
        nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''),
        nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
        nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
        (
          select nullif(btrim(tm.display_name), '')
          from public.team_members tm
          where tm.user_id = u.id and tm.status = 'active'
          order by tm.joined_at desc nulls last
          limit 1
        ),
        nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
        'User'
      ) as display_name,
      coalesce(u.email, '') as email,
      private.current_account_avatar_path(u.id) as avatar_path,
      private.current_account_fallback_avatar_url(u.id) as fallback_avatar_url,
      coalesce(nullif(btrim(u.raw_app_meta_data ->> 'provider'), ''), 'email') as auth_provider,
      u.created_at,
      u.last_sign_in_at,
      private.is_platform_super_admin_user(u.id) as is_super_admin,
      (coalesce(g.is_suspended, false) and not private.is_platform_super_admin_user(u.id)) as is_suspended,
      coalesce(g.suspend_reason, '') as suspend_reason,
      coalesce(g.admin_note, '') as admin_note,
      coalesce(g.version, 0) as version
    from auth.users u
    left join private.platform_user_governance g on g.user_id = u.id
    where coalesce(u.is_anonymous, false) = false
  ),
  filtered as (
    select b.*
    from base b
    where (
      v_filter = 'all'
      or (v_filter = 'active' and not b.is_suspended)
      or (v_filter = 'suspended' and b.is_suspended)
      or (v_filter = 'super_admin' and b.is_super_admin)
    )
    and (
      v_pattern is null
      or b.display_name ilike v_pattern escape '\'
      or b.email ilike v_pattern escape '\'
      or b.user_id::text ilike v_pattern escape '\'
      or b.admin_note ilike v_pattern escape '\'
    )
  ),
  paged as (
    select
      f.*,
      (
        select count(*)::integer
        from public.team_members tm
        where tm.user_id = f.user_id
          and tm.status = 'active'
          and tm.membership_kind = 'member'
          and tm.role = 'owner'
      ) as owned_team_count,
      (
        select count(*)::integer
        from public.team_members tm
        where tm.user_id = f.user_id
          and tm.status = 'active'
          and tm.membership_kind = 'member'
      ) as joined_team_count,
      (
        select count(distinct ev_id)::integer
        from (
          select em.event_id as ev_id
          from public.event_members em
          where em.user_id = f.user_id and em.status = 'active'
          union
          select edm.event_id as ev_id
          from private.event_day_members edm
          where edm.user_id = f.user_id and edm.active = true
        ) evs
      ) as event_count
    from filtered f
    order by f.last_sign_in_at desc nulls last, f.created_at desc nulls last, f.user_id asc
    limit v_limit
    offset v_offset
  )
  select
    (select count(*)::integer from filtered),
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'userId', p.user_id,
          'displayName', p.display_name,
          'email', p.email,
          'avatarPath', p.avatar_path,
          'fallbackAvatarUrl', p.fallback_avatar_url,
          'authProvider', p.auth_provider,
          'createdAt', p.created_at,
          'lastSignInAt', p.last_sign_in_at,
          'isSuperAdmin', p.is_super_admin,
          'isSuspended', p.is_suspended,
          'suspendReason', p.suspend_reason,
          'adminNotePreview', left(p.admin_note, 120),
          'version', p.version,
          'ownedTeamCount', p.owned_team_count,
          'joinedTeamCount', p.joined_team_count,
          'eventCount', p.event_count
        )
        order by p.last_sign_in_at desc nulls last, p.created_at desc nulls last, p.user_id asc
      )
      from paged p
    ), '[]'::jsonb)
    into v_total, v_items;

  return jsonb_build_object(
    'total', v_total,
    'limit', v_limit,
    'offset', v_offset,
    'stats', v_stats,
    'items', v_items
  );
end;
$$;

create function public.platform_admin_get_user_detail(p_user_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user record;
  v_teams jsonb := '[]'::jsonb;
  v_events jsonb := '[]'::jsonb;
  v_owned_teams integer := 0;
  v_joined_teams integer := 0;
  v_event_count integer := 0;
begin
  perform private.require_platform_super_admin();

  if p_user_id is null then
    raise exception 'A valid user ID is required.' using errcode = '22023';
  end if;

  select
    u.id as user_id,
    coalesce(
      nullif(btrim(u.raw_user_meta_data ->> 'display_name'), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
      nullif(btrim(u.raw_user_meta_data ->> 'name'), ''),
      (
        select nullif(btrim(tm.display_name), '')
        from public.team_members tm
        where tm.user_id = u.id and tm.status = 'active'
        order by tm.joined_at desc nulls last
        limit 1
      ),
      nullif(split_part(coalesce(u.email, ''), '@', 1), ''),
      'User'
    ) as display_name,
    coalesce(u.email, '') as email,
    private.current_account_avatar_path(u.id) as avatar_path,
    private.current_account_fallback_avatar_url(u.id) as fallback_avatar_url,
    coalesce(nullif(btrim(u.raw_app_meta_data ->> 'provider'), ''), 'email') as auth_provider,
    u.created_at,
    u.last_sign_in_at,
    u.banned_until,
    private.is_platform_super_admin_user(u.id) as is_super_admin,
    (coalesce(g.is_suspended, false) and not private.is_platform_super_admin_user(u.id)) as is_suspended,
    coalesce(g.suspend_reason, '') as suspend_reason,
    coalesce(g.admin_note, '') as admin_note,
    coalesce(g.version, 0) as version,
    g.updated_at,
    g.updated_by
    into v_user
    from auth.users u
    left join private.platform_user_governance g on g.user_id = u.id
    where u.id = p_user_id
      and coalesce(u.is_anonymous, false) = false;

  if not found then
    raise exception 'User not found.' using errcode = '22023';
  end if;

  select
    count(*) filter (where tm.membership_kind = 'member' and tm.role = 'owner')::integer,
    count(*) filter (where tm.membership_kind = 'member')::integer,
    coalesce(jsonb_agg(
      jsonb_build_object(
        'teamId', t.id,
        'teamName', t.name,
        'role', tm.role,
        'membershipKind', tm.membership_kind,
        'joinedAt', tm.joined_at
      )
      order by
        case tm.role when 'owner' then 0 when 'admin' then 1 when 'member' then 2 else 3 end,
        tm.joined_at desc nulls last,
        t.name asc
    ), '[]'::jsonb)
    into v_owned_teams, v_joined_teams, v_teams
    from public.team_members tm
    join public.teams t on t.id = tm.team_id
    where tm.user_id = p_user_id
      and tm.status = 'active';

  with user_events as (
    select distinct on (e.id)
      e.id as event_id,
      e.team_id,
      t.name as team_name,
      e.name as event_name,
      e.status,
      coalesce(em.role, edm.role, 'viewer') as role,
      e.starts_at
    from public.events e
    join public.teams t on t.id = e.team_id
    left join public.event_members em
      on em.team_id = e.team_id and em.event_id = e.id and em.user_id = p_user_id and em.status = 'active'
    left join lateral (
      select d.role
      from private.event_day_members d
      where d.team_id = e.team_id and d.event_id = e.id and d.user_id = p_user_id and d.active = true
      order by case d.role when 'runner' then 0 else 1 end
      limit 1
    ) edm on true
    where em.user_id is not null or edm.role is not null
    order by e.id
  ),
  recent as (
    select *
    from user_events
    order by starts_at desc nulls last, event_name asc
    limit 20
  )
  select
    (select count(*)::integer from user_events),
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'eventId', r.event_id,
          'teamId', r.team_id,
          'teamName', r.team_name,
          'eventName', r.event_name,
          'status', r.status,
          'role', r.role,
          'startsAt', r.starts_at
        )
        order by r.starts_at desc nulls last, r.event_name asc
      )
      from recent r
    ), '[]'::jsonb)
    into v_event_count, v_events;

  return jsonb_build_object(
    'userId', v_user.user_id,
    'displayName', v_user.display_name,
    'email', v_user.email,
    'avatarPath', v_user.avatar_path,
    'fallbackAvatarUrl', v_user.fallback_avatar_url,
    'authProvider', v_user.auth_provider,
    'createdAt', v_user.created_at,
    'lastSignInAt', v_user.last_sign_in_at,
    'bannedUntil', v_user.banned_until,
    'isSuperAdmin', v_user.is_super_admin,
    'isSuspended', v_user.is_suspended,
    'suspendReason', v_user.suspend_reason,
    'adminNote', v_user.admin_note,
    'adminNotePreview', left(v_user.admin_note, 120),
    'version', v_user.version,
    'updatedAt', v_user.updated_at,
    'updatedBy', v_user.updated_by,
    'ownedTeamCount', v_owned_teams,
    'joinedTeamCount', v_joined_teams,
    'eventCount', v_event_count,
    'teams', v_teams,
    'recentEvents', v_events
  );
end;
$$;

create function public.platform_admin_update_user_governance(
  p_user_id uuid,
  p_expected_version integer,
  p_is_suspended boolean,
  p_suspend_reason text,
  p_admin_note text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.require_platform_super_admin();
  v_reason text := btrim(coalesce(p_suspend_reason, ''));
  v_note text := btrim(coalesce(p_admin_note, ''));
  v_existing private.platform_user_governance%rowtype;
  v_saved private.platform_user_governance%rowtype;
begin
  if p_user_id is null or p_expected_version is null or p_expected_version < 0 or p_is_suspended is null then
    raise exception 'Invalid governance update parameters.' using errcode = '22023';
  end if;

  if char_length(v_reason) > 300 or char_length(v_note) > 1000 then
    raise exception 'Suspend reason or admin note exceeds character limit.' using errcode = '22023';
  end if;

  if not exists (
    select 1 from auth.users u where u.id = p_user_id and coalesce(u.is_anonymous, false) = false
  ) then
    raise exception 'Target registered user not found.' using errcode = '22023';
  end if;

  -- Anti-self-lock & peer super-admin protection redline.
  if p_is_suspended and (p_user_id = v_actor or private.is_platform_super_admin_user(p_user_id)) then
    raise exception 'Cannot suspend yourself or any platform super admin.' using errcode = '42501';
  end if;

  if not p_is_suspended then
    v_reason := '';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('sokubuy.platform-user-gov/' || p_user_id::text, 0));

  select g.* into v_existing
    from private.platform_user_governance g
    where g.user_id = p_user_id
    for update;

  if not found then
    if p_expected_version <> 0 then
      raise exception 'Governance record version conflict.' using errcode = 'PT409';
    end if;
    insert into private.platform_user_governance (
      user_id, is_suspended, suspend_reason, admin_note, version, updated_at, updated_by
    )
    values (
      p_user_id, p_is_suspended, v_reason, v_note, 1, now(), v_actor
    )
    returning * into v_saved;
  else
    if v_existing.version <> p_expected_version then
      raise exception 'Governance record version conflict.' using errcode = 'PT409';
    end if;
    update private.platform_user_governance
      set is_suspended = p_is_suspended,
          suspend_reason = v_reason,
          admin_note = v_note,
          version = v_existing.version + 1,
          updated_at = now(),
          updated_by = v_actor
      where user_id = p_user_id
      returning * into v_saved;
  end if;

  return jsonb_build_object(
    'userId', v_saved.user_id,
    'isSuspended', v_saved.is_suspended,
    'suspendReason', v_saved.suspend_reason,
    'adminNote', v_saved.admin_note,
    'adminNotePreview', left(v_saved.admin_note, 120),
    'version', v_saved.version,
    'updatedAt', v_saved.updated_at,
    'updatedBy', v_saved.updated_by
  );
end;
$$;

revoke all on function public.platform_admin_list_users(text,text,integer,integer) from public, anon, authenticated, service_role;
revoke all on function public.platform_admin_get_user_detail(uuid) from public, anon, authenticated, service_role;
revoke all on function public.platform_admin_update_user_governance(uuid,integer,boolean,text,text) from public, anon, authenticated, service_role;

grant execute on function public.platform_admin_list_users(text,text,integer,integer) to authenticated;
grant execute on function public.platform_admin_get_user_detail(uuid) to authenticated;
grant execute on function public.platform_admin_update_user_governance(uuid,integer,boolean,text,text) to authenticated;

comment on table private.platform_user_governance is 'Platform-level user suspension state and super-admin internal notes; never exposed via Data API.';

commit;
