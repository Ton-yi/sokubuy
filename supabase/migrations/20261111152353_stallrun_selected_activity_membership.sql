begin;

-- Explicit activity membership for newly selected workspaces. Existing activity
-- rows and legacy creation RPCs retain their historical team-inherited scope.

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

-- Explicit activity grants and joins; legacy activities retain team inheritance.
-- Apply after activity-membership.sql.

create or replace function private.join_by_passphrase(p_kind text,p_passphrase text,p_display_name text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor(); v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_name text:=btrim(normalize(p_display_name,NFKC)); v_row private.access_passphrases%rowtype;
  v_team_member public.team_members%rowtype; v_event_member public.event_members%rowtype;
  v_receipt private.access_command_receipts%rowtype; v_attempt private.access_join_attempts%rowtype;
  v_digest text; v_result jsonb; v_lookup text; v_duplicate boolean:=false; v_team_name text; v_event_name text;
  v_event_role text; v_selected boolean:=false;
begin
  if p_operation_id is null or p_kind is null or p_kind not in ('team','event') or v_name is null or length(v_name) not between 1 and 80 or v_name ~ '[[:cntrl:]]' then
    raise exception 'Provide the joining type, display name and operation.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.access-command/'||v_user::text||'/'||p_operation_id::text,0));
  v_digest:=private.access_phrase_digest(jsonb_build_array(p_kind,v_phrase,v_name)::text);
  select * into v_receipt from private.access_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command<>'join_by_passphrase' or v_receipt.request_digest<>v_digest then raise exception 'The operation was already used.' using errcode='22023'; end if;
    if not (v_receipt.result->>'ok')::boolean then return v_receipt.result; end if;
    select * into v_team_member from public.team_members m where m.team_id=(v_receipt.result->>'teamId')::uuid and m.user_id=v_user;
    if v_team_member.status is distinct from 'active' or (p_kind='team' and v_team_member.membership_kind<>'member')
      or (p_kind='event' and not private.can_read_event(v_team_member.team_id,(v_receipt.result->>'eventId')::uuid)) then
      return jsonb_build_object('ok',false,'reason','unavailable'); end if;
    return v_receipt.result||jsonb_build_object('duplicate',true,'membershipKind',v_team_member.membership_kind);
  end if;
  -- Counts are persisted even on failure: do not raise after recording an attempt.
  insert into private.access_join_attempts(user_id,window_started_at,attempts) values(v_user,clock_timestamp(),0) on conflict do nothing;
  select * into strict v_attempt from private.access_join_attempts a where a.user_id=v_user for update;
  if v_attempt.window_started_at<=clock_timestamp()-interval '15 minutes' then
    update private.access_join_attempts set window_started_at=clock_timestamp(),attempts=0 where user_id=v_user returning * into v_attempt;
  end if;
  if v_attempt.attempts>=10 then
    v_result:=jsonb_build_object('ok',false,'reason','rate_limited','retryAfterSeconds',greatest(1,ceil(extract(epoch from v_attempt.window_started_at+interval '15 minutes'-clock_timestamp()))::integer));
  else
    update private.access_join_attempts set attempts=attempts+1 where user_id=v_user;
    v_result:=jsonb_build_object('ok',false,'reason','unavailable');
    if private.access_phrase_valid(v_phrase) then
      v_lookup:=private.access_phrase_digest(p_kind||'/'||v_phrase);
      select * into v_row from private.access_passphrases p where p.scope_kind=p_kind and p.enabled and p.lookup_digest=v_lookup;
      if found then
        perform pg_advisory_xact_lock(hashtextextended('stallrun.access-scope/'||p_kind||'/'||v_row.scope_id::text,0));
        perform 1 from public.teams t where t.id=v_row.team_id for key share;
        if p_kind='event' then perform private.lock_member_scope(v_row.team_id,v_row.event_id,array[v_user]);
        else perform 1 from public.team_members m where m.team_id=v_row.team_id and m.user_id=v_user for update; end if;
        select * into v_row from private.access_passphrases p where p.scope_kind=p_kind and p.scope_id=v_row.scope_id for update;
        if v_row.enabled and v_row.lookup_digest=v_lookup and private.access_phrase_hash(v_phrase,v_row.verifier)=v_row.verifier
          and (p_kind='team' or exists(select 1 from public.events e where e.team_id=v_row.team_id and e.id=v_row.event_id and e.status in ('draft','prepared','active'))) then
          if p_kind='event' then
            select e.membership_mode='selected' into v_selected from public.events e
              where (e.team_id,e.id)=(v_row.team_id,v_row.event_id);
          end if;
          select * into v_team_member from public.team_members m where m.team_id=v_row.team_id and m.user_id=v_user;
          if (v_team_member.user_id is null or v_team_member.status='active') then
            select * into v_event_member from public.event_members em where em.team_id=v_row.team_id and em.event_id=v_row.event_id and em.user_id=v_user;
            if p_kind='team' or (not v_selected and v_team_member.membership_kind='member') or v_event_member.user_id is null or
              (v_event_member.status='active' and v_event_member.absorbed_at is null) then
              v_duplicate:=case when p_kind='team' then v_team_member.membership_kind='member'
                else (not v_selected and v_team_member.membership_kind='member') or v_event_member.user_id is not null end;
              insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
                values(v_row.team_id,v_user,case when p_kind='team' then v_row.join_role else 'member' end,
                  'active',v_name,case when p_kind='team' then 'member' else 'event_guest' end)
                on conflict(team_id,user_id) do nothing;
              select * into strict v_team_member from public.team_members m where m.team_id=v_row.team_id and m.user_id=v_user for update;
              if v_team_member.status='active' then
                if p_kind='team' and v_team_member.membership_kind='event_guest' then
                  update public.team_members set membership_kind='member',role=v_row.join_role
                    where team_id=v_row.team_id and user_id=v_user;
                  -- A team join replaces inherited grants only. Explicit
                  -- activity roles survive promotion into formal membership.
                  update public.event_members em set absorbed_at=statement_timestamp()
                    from public.events e
                    where em.team_id=v_row.team_id and em.user_id=v_user and em.status='active' and em.absorbed_at is null
                      and (e.team_id,e.id)=(em.team_id,em.event_id) and e.membership_mode='legacy';
                  v_team_member.membership_kind:='member';
                end if;
                if p_kind='event' and (v_selected or v_team_member.membership_kind='event_guest') then
                  v_event_role:=case v_row.join_role when 'admin' then 'lead' when 'guest' then 'viewer' else 'runner' end;
                  insert into public.event_members(team_id,event_id,user_id,role,status)
                    values(v_row.team_id,v_row.event_id,v_user,v_event_role,'active') on conflict do nothing;
                  select * into strict v_event_member from public.event_members em where em.team_id=v_row.team_id and em.event_id=v_row.event_id and em.user_id=v_user for update;
                end if;
                if p_kind='team' or (not v_selected and v_team_member.membership_kind='member') or
                  (v_event_member.status='active' and v_event_member.absorbed_at is null) then
                  select t.name into v_team_name from public.teams t where t.id=v_row.team_id;
                  select e.name into v_event_name from public.events e where e.team_id=v_row.team_id and e.id=v_row.event_id;
                  v_result:=jsonb_build_object('ok',true,'teamId',v_row.team_id,'eventId',v_row.event_id,'teamName',v_team_name,'eventName',v_event_name,
                    'membershipKind',v_team_member.membership_kind,'duplicate',coalesce(v_duplicate,false));
                end if;
              end if;
            end if;
          end if;
        end if;
      end if;
    end if;
  end if;
  insert into private.access_command_receipts(user_id,operation_id,command,request_digest,result)
    values(v_user,p_operation_id,'join_by_passphrase',v_digest,v_result);
  return v_result;
end $$;

create or replace function private.accept_event_invitation(p_token text,p_display_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_invite private.event_invitations%rowtype;
  v_team_member public.team_members%rowtype;
  v_event_member public.event_members%rowtype;
  v_effective_role text;
  v_selected boolean;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$'
    or p_display_name is null or length(p_display_name)>80 or length(btrim(p_display_name))=0 then
    raise exception 'Provide the invitation and display name.' using errcode='22023';
  end if;
  -- This unlocked lookup discovers the scope only. Every decision is repeated
  -- after the shared activity/membership locks and the invitation row lock.
  select * into v_invite from private.event_invitations i
    where i.token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  if not found then raise exception 'The invitation is unavailable.' using errcode='42501'; end if;
  perform private.lock_member_scope(v_invite.team_id,v_invite.event_id,array[v_user,v_invite.invited_by]);
  select e.membership_mode='selected' into v_selected from public.events e
    where (e.team_id,e.id)=(v_invite.team_id,v_invite.event_id);
  select * into v_invite from private.event_invitations i where i.id=v_invite.id for update;
  select * into v_team_member from public.team_members tm where tm.team_id=v_invite.team_id and tm.user_id=v_user;
  if found and v_team_member.status<>'active' then
    raise exception 'Team access was revoked; an invitation cannot restore it.' using errcode='42501';
  end if;
  select * into v_event_member from public.event_members em
    where em.team_id=v_invite.team_id and em.event_id=v_invite.event_id and em.user_id=v_user;
  select role into v_effective_role from private.event_participants(v_invite.team_id,v_invite.event_id) where user_id=v_user;
  if v_invite.status='accepted' then
    if v_invite.accepted_by is distinct from v_user or v_team_member.status is distinct from 'active'
      or v_effective_role is null then
      raise exception 'The invitation is unavailable.' using errcode='42501';
    end if;
    return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,
      'role',v_effective_role,'duplicate',true);
  end if;
  if v_invite.status<>'pending' or v_invite.expires_at<=clock_timestamp()
    or coalesce((private.member_access(v_invite.team_id,v_invite.event_id,v_invite.invited_by)->>'canManage')::boolean,false) is not true then
    raise exception 'The invitation is unavailable.' using errcode='42501';
  end if;
  if (not v_selected and v_team_member.membership_kind='member') or (v_selected and v_effective_role is not null) then
    return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,'role',v_effective_role,'duplicate',true);
  end if;
  if v_event_member.user_id is not null then
    if v_event_member.status='revoked' then
      raise exception 'Activity access was revoked; an invitation cannot restore it.' using errcode='42501';
    end if;
    raise exception 'The account already belongs to this activity.' using errcode='22023';
  end if;
  -- Different activities can invite the same new teammate concurrently. The
  -- unique member key serializes the insert; recheck any winner's status/role.
  insert into public.team_members(team_id,user_id,role,status,display_name,membership_kind)
    values(v_invite.team_id,v_user,'member','active',btrim(p_display_name),'event_guest') on conflict(team_id,user_id) do nothing;
  select * into v_team_member from public.team_members tm
    where tm.team_id=v_invite.team_id and tm.user_id=v_user for update;
  if v_team_member.status<>'active' then
    raise exception 'Team access was revoked; an invitation cannot restore it.' using errcode='42501';
  end if;
  if not v_selected and v_team_member.membership_kind='member' then
    select role into strict v_effective_role from private.event_participants(v_invite.team_id,v_invite.event_id) where user_id=v_user;
    return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,'role',v_effective_role,'duplicate',true);
  end if;
  -- A concurrent join to another activity can make the membership insert wait.
  -- Check the deadline again before consuming the invitation.
  if v_invite.expires_at<=clock_timestamp() then
    raise exception 'The invitation expired before acceptance completed.' using errcode='42501';
  end if;
  insert into public.event_members(team_id,event_id,user_id,role,status)
    values(v_invite.team_id,v_invite.event_id,v_user,v_invite.role,'active');
  update private.event_invitations set status='accepted',accepted_by=v_user,accepted_at=clock_timestamp() where id=v_invite.id;
  return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,'role',v_invite.role,'duplicate',false);
end;
$$;

create or replace function private.update_event_member(
  p_operation_id uuid,p_team_id uuid,p_event_id uuid,p_user_id uuid,
  p_expected_role text,p_expected_status text,p_role text,p_status text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_access jsonb;
  v_payload jsonb;
  v_receipt private.member_command_receipts%rowtype;
  v_target public.event_members%rowtype;
  v_result jsonb;
  v_selected boolean;
begin
  if p_operation_id is null or p_team_id is null or p_event_id is null or p_user_id is null
    or p_expected_role is null or p_expected_role not in ('lead','runner','viewer')
    or p_expected_status is null or p_expected_status not in ('active','revoked')
    or p_role is null or p_role not in ('lead','runner','viewer')
    or p_status is null or p_status not in ('active','revoked') then
    raise exception 'Provide the operation and expected membership values.' using errcode='22023';
  end if;
  if p_user_id=v_user then raise exception 'Self role changes are not available.' using errcode='42501'; end if;
  v_payload := jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'userId',p_user_id,
    'expectedRole',p_expected_role,'expectedStatus',p_expected_status,'role',p_role,'status',p_status);
  perform pg_advisory_xact_lock(hashtextextended('stallrun.members/'||v_user::text||'/'||p_operation_id::text,0));
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user,p_user_id]);
  select e.membership_mode='selected' into v_selected from public.events e
    where (e.team_id,e.id)=(p_team_id,p_event_id);
  v_access := private.member_access(p_team_id,p_event_id,v_user);
  if coalesce((v_access->>'canManage')::boolean,false) is not true then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_target from public.event_members em
    where em.team_id=p_team_id and em.event_id=p_event_id and em.user_id=p_user_id and em.absorbed_at is null;
  if not found or not exists(select 1 from public.team_members tm
    where tm.team_id=p_team_id and tm.user_id=p_user_id and tm.status='active'
      and (v_selected or tm.membership_kind='event_guest')) then
    raise exception 'The member is unavailable.' using errcode='42501';
  end if;
  if not (v_access->>'canManageLeads')::boolean and
    (v_target.role='lead' or p_role='lead' or (v_target.status='revoked' and p_status='active')) then
    raise exception 'Only a team owner or admin can perform this membership change.' using errcode='42501';
  end if;
  select * into v_receipt from private.member_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command_type<>'update_member' or v_receipt.payload is distinct from v_payload then
      raise exception 'The operation ID was used with different content.' using errcode='22023';
    end if;
    if v_target.role is distinct from v_receipt.result->>'role' or v_target.status is distinct from v_receipt.result->>'status' then
      raise exception 'The member changed after the original operation.' using errcode='40001';
    end if;
    return v_receipt.result||jsonb_build_object('duplicate',true);
  end if;
  if v_target.role<>p_expected_role or v_target.status<>p_expected_status then
    raise exception 'The member changed; refresh before applying another change.' using errcode='40001';
  end if;
  if v_target.role='lead' and v_target.status='active' and (p_role<>'lead' or p_status<>'active')
    and not exists(select 1 from private.event_participants(p_team_id,p_event_id) m
      where m.user_id<>p_user_id and m.role='lead') then
    raise exception 'The last active activity lead cannot be removed.' using errcode='23514';
  end if;
  update public.event_members set role=p_role,status=p_status
    where team_id=p_team_id and event_id=p_event_id and user_id=p_user_id;
  v_result := jsonb_build_object('userId',p_user_id,'role',p_role,'status',p_status,'duplicate',false);
  insert into private.member_command_receipts(user_id,operation_id,command_type,team_id,event_id,payload,result)
    values(v_user,p_operation_id,'update_member',p_team_id,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;


notify pgrst,'reload schema';

-- Preserve independently assigned activity roles during team administration.

create or replace function private.update_team_member(
  p_team_id uuid,p_target_user_id uuid,p_operation_id uuid,p_action text,p_expected_revision bigint,
  p_role text,p_display_name text
) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_actor_role text;
  v_target public.team_members%rowtype;
  v_revision bigint;
  v_name text:=nullif(btrim(p_display_name),'');
  v_request jsonb;
  v_receipt private.team_member_command_receipts%rowtype;
  v_result jsonb;
begin
  if p_team_id is null or p_target_user_id is null or p_operation_id is null
    or p_expected_revision is null or p_expected_revision<0 or p_action is null
    or p_action not in ('set_role','remove','transfer_ownership')
    or (p_action='set_role' and (p_role is null or p_role not in ('admin','member')))
    or (p_action<>'set_role' and p_role is not null)
    or (p_action<>'transfer_ownership' and v_name is not null)
    or length(v_name)>80 then
    raise exception '团队成员操作参数无效。' using errcode='22023';
  end if;
  v_request:=jsonb_build_object('teamId',p_team_id,'targetUserId',p_target_user_id,'action',p_action,
    'revision',p_expected_revision::text,'role',p_role,'displayName',v_name);
  perform pg_advisory_xact_lock(hashtextextended('stallrun.team-members/'||v_actor||'/'||p_operation_id,0));

  -- Serialize administration for a team while leaving foreign key checks and
  -- ordinary joins free to take key-share locks on the team.
  select t.membership_revision into v_revision from public.teams t where t.id=p_team_id for no key update;
  if not found then raise exception '团队不可用。' using errcode='42501'; end if;
  -- Activity membership commands lock the activity before its member rows.
  -- Lock affected selected activities in the same order before team revocation.
  perform 1 from public.events e where e.team_id=p_team_id and e.membership_mode='selected'
    and exists(select 1 from public.event_members em where (em.team_id,em.event_id,em.user_id)=(e.team_id,e.id,p_target_user_id)
      and em.role='lead' and em.status='active' and em.absorbed_at is null)
    order by e.id for update;
  perform 1 from public.team_members m where m.team_id=p_team_id and m.user_id in (v_actor,p_target_user_id)
    order by m.user_id for update;
  select m.role into v_actor_role from public.team_members m
  where m.team_id=p_team_id and m.user_id=v_actor and m.status='active' and m.membership_kind='member';
  if not found then raise exception '团队不可用。' using errcode='42501'; end if;

  select * into v_receipt from private.team_member_command_receipts
  where user_id=v_actor and operation_id=p_operation_id;
  if found then
    if v_receipt.request is distinct from v_request then
      raise exception '此操作已用于其他请求，请刷新成员名单。' using errcode='22023';
    end if;
    return v_receipt.result||jsonb_build_object('duplicate',true);
  end if;
  if v_actor_role not in ('owner','admin') then
    raise exception '只有拥有者和管理者可以调整团队成员。' using errcode='42501';
  end if;
  if p_expected_revision<>v_revision then
    raise exception '团队成员已有变更，请刷新后重试。' using errcode='40001';
  end if;
  select * into v_target from public.team_members m where m.team_id=p_team_id and m.user_id=p_target_user_id;

  if p_action='transfer_ownership' then
    if v_actor_role<>'owner' then
      raise exception '只有当前拥有者可以交接团队。' using errcode='42501';
    end if;
    if p_target_user_id=v_actor or (v_target.role='owner' and v_target.status='active') then
      raise exception '请选择另一位账号接任。' using errcode='22023';
    end if;
    perform 1 from auth.users u where u.id=p_target_user_id and u.is_anonymous is false for key share;
    if not found then raise exception '找不到这个已注册账号，请核对账号 ID。' using errcode='22023'; end if;
    update public.team_members set role='admin',former_owner=true
    where team_id=p_team_id and user_id=v_actor;
    insert into public.team_members(team_id,user_id,role,status,membership_kind,display_name)
    values(p_team_id,p_target_user_id,'owner','active','member',coalesce(v_name,'新拥有者'))
    on conflict (team_id,user_id) do update
      set role='owner',status='active',membership_kind='member',former_owner=false;
    update public.event_members set absorbed_at=statement_timestamp()
    where team_id=p_team_id and user_id=p_target_user_id and status='active' and absorbed_at is null
      and exists(select 1 from public.events e where (e.team_id,e.id)=(event_members.team_id,event_members.event_id)
        and e.membership_mode='legacy');
  else
    if v_target.user_id is null or v_target.status<>'active' or v_target.membership_kind<>'member' then
      raise exception '该成员的团队权限已有变更，请刷新后重试。' using errcode='40001';
    end if;
    if v_target.role='owner' then
      raise exception '拥有者的角色只能通过交接调整。' using errcode='42501';
    end if;
    if p_action='remove' then
      if v_target.role='admin' then
        raise exception '请先将该管理者调整为一般者，再移出团队。' using errcode='42501';
      end if;
      if exists(select 1 from public.events e join public.event_members em
        on (em.team_id,em.event_id,em.user_id)=(e.team_id,e.id,p_target_user_id)
        where e.team_id=p_team_id and e.membership_mode='selected'
          and em.role='lead' and em.status='active' and em.absorbed_at is null
          and not exists(select 1 from private.event_participants(e.team_id,e.id) other
            where other.user_id<>p_target_user_id and other.role='lead')) then
        raise exception '该成员是活动的最后一位管理者。请先在活动中指定另一位管理者。' using errcode='23514';
      end if;
      update public.team_members set status='revoked' where team_id=p_team_id and user_id=p_target_user_id;
    else
      update public.team_members set role=p_role where team_id=p_team_id and user_id=p_target_user_id;
    end if;
  end if;
  if not exists(select 1 from public.team_members m where m.team_id=p_team_id and m.status='active'
    and m.membership_kind='member' and m.role in ('owner','admin')) then
    raise exception '团队至少要保留一位拥有者或管理者。请先晋升另一位成员。' using errcode='23514';
  end if;

  update public.teams set membership_revision=membership_revision+1 where id=p_team_id
  returning membership_revision into v_revision;
  v_result:=jsonb_build_object('teamId',p_team_id,'revision',v_revision::text,'duplicate',false);
  insert into private.team_member_command_receipts(user_id,operation_id,request,result)
  values(v_actor,p_operation_id,v_request,v_result);
  return v_result;
end;
$$;

commit;
