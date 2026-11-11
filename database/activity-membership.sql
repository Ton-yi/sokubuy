-- Explicit activity membership for newly selected workspaces. Existing activity
-- rows and legacy creation RPCs retain their historical team-inherited scope.
begin;

alter table public.events add column membership_mode text not null default 'legacy'
  check (membership_mode in ('legacy','selected'));

create table private.activity_initial_members (
  event_id uuid primary key references public.events(id),
  user_ids uuid[] not null check (cardinality(user_ids)>0)
);
alter table private.activity_initial_members enable row level security;
revoke all on table private.activity_initial_members from public,anon,authenticated;
create trigger activity_initial_members_immutable before update or delete on private.activity_initial_members
  for each row execute function private.reject_mutation();

create or replace function private.event_participants(p_team uuid,p_event uuid)
returns table(user_id uuid,role text,display_name text,team_role text)
language sql stable security invoker set search_path='' as $$
  select tm.user_id,
    case when e.membership_mode='selected' or tm.membership_kind='event_guest' then em.role
      when tm.role in ('owner','admin') then 'lead'
      when tm.role='guest' then 'viewer' else 'runner' end,
    tm.display_name,
    case when e.membership_mode='legacy' and tm.membership_kind='member' then tm.role end
  from public.team_members tm
  join public.events e on e.team_id=tm.team_id and e.id=p_event
  left join public.event_members em on (em.team_id,em.event_id,em.user_id)=(e.team_id,e.id,tm.user_id)
  where tm.team_id=p_team and tm.status='active' and
    ((e.membership_mode='legacy' and tm.membership_kind='member')
      or (em.status='active' and em.absorbed_at is null));
$$;

-- These predicates read the event mode under a fixed, private boundary to avoid
-- recursively invoking events.event_read. Identity is always the current JWT.
create or replace function private.can_read_event(t uuid,e uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.event_participants(t,e) m where m.user_id=(select auth.uid()));
$$;
create or replace function private.can_manage_event(t uuid,e uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.event_participants(t,e) m
    where m.user_id=(select auth.uid()) and m.role='lead');
$$;
revoke all on function private.can_read_event(uuid,uuid),private.can_manage_event(uuid,uuid) from public,anon;
grant execute on function private.can_read_event(uuid,uuid),private.can_manage_event(uuid,uuid) to authenticated;

create or replace function private.member_access(p_team uuid,p_event uuid,p_user uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('canRead',member.user_id is not null,
    'canManage',coalesce(member.role='lead',false),
    'canManageLeads',coalesce(case when e.membership_mode='selected' then member.role='lead'
      else member.team_role in ('owner','admin') end,false))
  from public.events e
  left join private.event_participants(p_team,p_event) member on member.user_id=p_user
  where (e.team_id,e.id)=(p_team,p_event);
$$;

create or replace function private.get_event_members(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_access jsonb:=private.member_access(p_team_id,p_event_id,v_user);
  v_members jsonb;
  v_invitations jsonb:='[]'::jsonb;
begin
  if coalesce((v_access->>'canRead')::boolean,false) is not true then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,
    'role',m.role,'teamRole',m.team_role,'status',m.status) order by m.display_name,m.user_id),'[]'::jsonb)
  into v_members from (
    select user_id,display_name,role,team_role,'active'::text as status
      from private.event_participants(p_team_id,p_event_id)
    union all
    select em.user_id,tm.display_name,em.role,null,'revoked'
      from public.event_members em
      join public.team_members tm on (tm.team_id,tm.user_id)=(em.team_id,em.user_id)
      join public.events e on (e.team_id,e.id)=(em.team_id,em.event_id)
      where (em.team_id,em.event_id)=(p_team_id,p_event_id) and em.status='revoked'
        and em.absorbed_at is null and tm.status='active'
        and (e.membership_mode='selected' or tm.membership_kind='event_guest')
        and (v_access->>'canManage')::boolean
  ) m;
  if (v_access->>'canManage')::boolean then
    select coalesce(jsonb_agg(jsonb_build_object('invitationId',i.id,'role',i.role,
      'status',case when i.status='pending' and i.expires_at<=now() then 'expired' else i.status end,
      'expiresAt',i.expires_at) order by i.created_at desc,i.id),'[]'::jsonb)
    into v_invitations from private.event_invitations i where (i.team_id,i.event_id)=(p_team_id,p_event_id);
  end if;
  return jsonb_build_object('canManage',(v_access->>'canManage')::boolean,
    'canManageLeads',(v_access->>'canManageLeads')::boolean,'members',v_members,'invitations',v_invitations);
end $$;

-- Keep the existing account/workspace contract limited to enterable activities.
create or replace function private.list_my_access_spaces() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_teams jsonb; v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'role',m.role,'membershipKind',m.membership_kind,
    'isMine',m.role in ('owner','admin'),'canManage',m.role in ('owner','admin')) order by t.name,t.id),'[]'::jsonb)
    into v_teams from public.teams t join public.team_members m on m.team_id=t.id and m.user_id=v_user
    where m.status='active' and m.membership_kind='member';
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'teamId',e.team_id,'name',e.name,'teamName',t.name,
    'teamRole',m.role,'role',coalesce(participant.role,'runner'),'status',e.status,'startsAt',e.starts_at,
    'isMine',private.can_manage_event(e.team_id,e.id),'canManage',private.can_manage_event(e.team_id,e.id),
    'isGuest',m.membership_kind='event_guest','membershipKind',m.membership_kind,'privacy',e.outsider_privacy,
    'canViewMemberProfiles',private.can_view_event_member_profiles(e.team_id,e.id)) order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb)
    into v_events from public.team_members m
    join public.events e on e.team_id=m.team_id join public.teams t on t.id=e.team_id
    left join lateral (select p.role from private.event_participants(e.team_id,e.id) p where p.user_id=v_user) participant on true
    where m.user_id=v_user and m.status='active' and
      (participant.role is not null or private.has_day_event_access(e.team_id,e.id,v_user));
  return jsonb_build_object('teams',v_teams,'events',v_events);
end $$;

create function private.list_team_activity_directory(p_team_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_name text; v_role text; v_events jsonb;
begin
  select t.name,m.role into v_name,v_role
  from public.teams t join public.team_members m on (m.team_id,m.user_id)=(t.id,v_user)
  where t.id=p_team_id and m.status='active' and m.membership_kind='member';
  if not found then raise exception 'The team directory is unavailable.' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',e.name,'status',e.status,'startsAt',e.starts_at,
    'days',coalesce((select jsonb_agg(d.day order by d.day) from public.event_days d
      where (d.team_id,d.event_id)=(e.team_id,e.id)),'[]'::jsonb),
    'canEnter',private.has_full_event_access(e.team_id,e.id,v_user) or private.has_day_event_access(e.team_id,e.id,v_user),
    'canManage',private.can_manage_event(e.team_id,e.id),'membershipMode',e.membership_mode)
    order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb) into v_events
  from public.events e where e.team_id=p_team_id;
  return jsonb_build_object('teamId',p_team_id,'teamName',v_name,'teamRole',v_role,
    'canManage',v_role in ('owner','admin'),'events',v_events);
end $$;

create function private.rename_team(p_team_id uuid,p_name text,p_expected_name text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_name text:=btrim(p_name); v_current text;
begin
  if p_team_id is null or v_name is null or length(v_name) not between 1 and 120 or v_name ~ '[[:cntrl:]]'
    or p_expected_name is null then raise exception 'Provide a valid team name and its previous value.' using errcode='22023'; end if;
  select t.name into v_current from public.teams t where t.id=p_team_id for no key update;
  if not found then raise exception 'The team is unavailable.' using errcode='42501'; end if;
  perform 1 from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_user)
    and m.status='active' and m.membership_kind='member' and m.role in ('owner','admin') for update;
  if not found then raise exception 'A team owner or administrator is required.' using errcode='42501'; end if;
  if v_current<>v_name then
    if v_current<>p_expected_name then raise exception 'The team name changed; reload before saving.' using errcode='40001'; end if;
    update public.teams set name=v_name where id=p_team_id;
  end if;
  return jsonb_build_object('teamId',p_team_id,'name',v_name);
end $$;

create function private.create_team_event_with_members(p_operation_id uuid,p_team_id uuid,p_event_name text,
  p_days date[],p_hours jsonb,p_member_ids uuid[]) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor(); v_ids uuid[]; v_created jsonb; v_event uuid; v_initial uuid[];
begin
  if p_operation_id is null or p_team_id is null or p_member_ids is null or cardinality(p_member_ids)>1000
    or (cardinality(p_member_ids)>0 and (array_ndims(p_member_ids)<>1 or array_lower(p_member_ids,1)<>1))
    or exists(select 1 from unnest(p_member_ids) u(id) where u.id is null) then
    raise exception 'Provide the activity operation and selected team members.' using errcode='22023'; end if;
  select array_agg(distinct id order by id) into v_ids from unnest(p_member_ids||array[v_user]) u(id);
  perform pg_advisory_xact_lock(hashtextextended('stallrun.event-create/'||v_user::text||'/'||p_operation_id::text,0));
  -- Match team administration's order: team first, then members in UUID order.
  perform 1 from public.teams t where t.id=p_team_id for no key update;
  if not found then raise exception 'The team is unavailable.' using errcode='42501'; end if;
  if exists(select 1 from private.event_creation_receipts r where (r.user_id,r.operation_id)=(v_user,p_operation_id)) then
    v_created:=private.create_activity_with_schedule(false,p_operation_id,p_team_id,null,p_event_name,null,p_days,p_hours);
    v_event:=(v_created->>'eventId')::uuid;
    select i.user_ids into v_initial from private.activity_initial_members i where i.event_id=v_event;
    if v_initial is distinct from v_ids then raise exception 'The operation was used with different selected members.' using errcode='22023'; end if;
    return v_created;
  end if;
  perform 1 from public.team_members m where m.team_id=p_team_id and m.user_id=any(v_ids) order by m.user_id for update;
  if not exists(select 1 from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_user)
    and m.status='active' and m.membership_kind='member' and m.role in ('owner','admin')) then
    raise exception 'An active team owner or administrator is required.' using errcode='42501'; end if;
  if (select count(*) from public.team_members m where m.team_id=p_team_id and m.user_id=any(v_ids)
    and m.status='active' and m.membership_kind='member')<>cardinality(v_ids) then
    raise exception 'One or more selected team members are no longer available.' using errcode='40001'; end if;
  v_created:=private.create_activity_with_schedule(false,p_operation_id,p_team_id,null,p_event_name,null,p_days,p_hours);
  v_event:=(v_created->>'eventId')::uuid;
  update public.events set membership_mode='selected' where (team_id,id)=(p_team_id,v_event);
  insert into public.event_members(team_id,event_id,user_id,role,status)
    select p_team_id,v_event,m.user_id,case when m.role in ('owner','admin') then 'lead' else 'runner' end,'active'
    from public.team_members m where m.team_id=p_team_id and m.user_id=any(v_ids) and m.user_id<>v_user;
  insert into private.activity_initial_members(event_id,user_ids) values(v_event,v_ids);
  return v_created;
end $$;

create function private.create_team_and_event_selected(p_operation_id uuid,p_team_name text,p_event_name text,
  p_display_name text,p_days date[],p_hours jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_created jsonb; v_event uuid; v_initial uuid[];
begin
  v_created:=private.create_activity_with_schedule(true,p_operation_id,null,p_team_name,p_event_name,p_display_name,p_days,p_hours);
  v_event:=(v_created->>'eventId')::uuid;
  if (v_created->>'duplicate')::boolean then
    select i.user_ids into v_initial from private.activity_initial_members i where i.event_id=v_event;
    if v_initial is distinct from array[v_user] then raise exception 'The operation was used for a different creation mode.' using errcode='22023'; end if;
  else
    update public.events set membership_mode='selected' where id=v_event;
    insert into private.activity_initial_members(event_id,user_ids) values(v_event,array[v_user]);
  end if;
  return v_created;
end $$;

create function public.list_team_activity_directory(p_team_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$select private.list_team_activity_directory(p_team_id);$$;
create function public.rename_team(p_team_id uuid,p_name text,p_expected_name text) returns jsonb
language sql volatile security invoker set search_path='' as $$select private.rename_team(p_team_id,p_name,p_expected_name);$$;
create function public.create_team_event_with_members(p_operation_id uuid,p_team_id uuid,p_event_name text,
  p_days date[],p_hours jsonb,p_member_ids uuid[]) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_team_event_with_members(p_operation_id,p_team_id,p_event_name,p_days,p_hours,p_member_ids);
$$;
create function public.create_team_and_event_selected(p_operation_id uuid,p_team_name text,p_event_name text,
  p_display_name text,p_days date[],p_hours jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.create_team_and_event_selected(p_operation_id,p_team_name,p_event_name,p_display_name,p_days,p_hours);
$$;
revoke all on function private.list_team_activity_directory(uuid),public.list_team_activity_directory(uuid),
  private.rename_team(uuid,text,text),public.rename_team(uuid,text,text),
  private.create_team_event_with_members(uuid,uuid,text,date[],jsonb,uuid[]),public.create_team_event_with_members(uuid,uuid,text,date[],jsonb,uuid[]),
  private.create_team_and_event_selected(uuid,text,text,text,date[],jsonb),public.create_team_and_event_selected(uuid,text,text,text,date[],jsonb)
  from public,anon,authenticated;
grant execute on function private.list_team_activity_directory(uuid),public.list_team_activity_directory(uuid),
  private.rename_team(uuid,text,text),public.rename_team(uuid,text,text),
  private.create_team_event_with_members(uuid,uuid,text,date[],jsonb,uuid[]),public.create_team_event_with_members(uuid,uuid,text,date[],jsonb,uuid[]),
  private.create_team_and_event_selected(uuid,text,text,text,date[],jsonb),public.create_team_and_event_selected(uuid,text,text,text,date[],jsonb)
  to authenticated;

comment on column public.events.membership_mode is 'legacy preserves historical team-inherited activity access; selected uses independent explicit activity grants.';
notify pgrst,'reload schema';
commit;
