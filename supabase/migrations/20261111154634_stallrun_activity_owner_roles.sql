-- Activity owners share the permissions of activity managers and have their
-- own role. Apply after the selected activity membership migration.
begin;

alter table public.event_members drop constraint event_members_role_check;
alter table public.event_members add constraint event_members_role_check
  check (role in ('owner','lead','runner','viewer'));

create or replace function private.can_manage_event(t uuid,e uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private.event_participants(t,e) m
    where m.user_id=(select auth.uid()) and m.role in ('owner','lead'));
$$;

create or replace function private.member_access(p_team uuid,p_event uuid,p_user uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('canRead',member.user_id is not null,
    'canManage',coalesce(member.role in ('owner','lead'),false),
    'canManageLeads',coalesce(case when e.membership_mode='selected' then member.role in ('owner','lead')
      else member.team_role in ('owner','admin') end,false))
  from public.events e
  left join private.event_participants(p_team,p_event) member on member.user_id=p_user
  where (e.team_id,e.id)=(p_team,p_event);
$$;

-- Installed clients still recognize the original role field. The additive
-- activityRole identifies owners without changing the existing role vocabulary.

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
    'role',case when m.role='owner' then 'lead' else m.role end,
    'teamRole',m.team_role,'status',m.status)
    || case when m.role='owner' or m.team_role='owner'
      then jsonb_build_object('activityRole','owner') else '{}'::jsonb end
    order by m.display_name,m.user_id),'[]'::jsonb)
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

create or replace function private.list_my_access_spaces() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_teams jsonb; v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('id',t.id,'name',t.name,'role',m.role,'membershipKind',m.membership_kind,
    'isMine',m.role in ('owner','admin'),'canManage',m.role in ('owner','admin')) order by t.name,t.id),'[]'::jsonb)
    into v_teams from public.teams t join public.team_members m on m.team_id=t.id and m.user_id=v_user
    where m.status='active' and m.membership_kind='member';
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'teamId',e.team_id,'name',e.name,'teamName',t.name,
    'teamRole',m.role,'role',case when participant.role='owner' then 'lead'
      else coalesce(participant.role,'runner') end,'status',e.status,'startsAt',e.starts_at,
    'isMine',private.can_manage_event(e.team_id,e.id),'canManage',private.can_manage_event(e.team_id,e.id),
    'isGuest',m.membership_kind='event_guest','membershipKind',m.membership_kind,'privacy',e.outsider_privacy,
    'canViewMemberProfiles',private.can_view_event_member_profiles(e.team_id,e.id))
    || case when participant.role='owner' or participant.team_role='owner'
      then jsonb_build_object('activityRole','owner') else '{}'::jsonb end
    order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb)
    into v_events from public.team_members m
    join public.events e on e.team_id=m.team_id join public.teams t on t.id=e.team_id
    left join lateral (select p.role,p.team_role from private.event_participants(e.team_id,e.id) p
      where p.user_id=v_user) participant on true
    where m.user_id=v_user and m.status='active' and
      (participant.role is not null or private.has_day_event_access(e.team_id,e.id,v_user));
  return jsonb_build_object('teams',v_teams,'events',v_events);
end $$;

create or replace function private.get_event_day_roster(p_team_id uuid,p_event_id uuid,p_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor();
begin
  if not private.can_view_event_day_people(p_team_id,p_event_id,v_user,p_day) then
    raise exception 'The activity day roster is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'userId',m.user_id,'displayName',m.display_name,
    'role',case when m.role='owner' then 'lead' else m.role end,'teamRole',m.team_role)
    || case when m.role='owner' or m.team_role='owner'
      then jsonb_build_object('activityRole','owner') else '{}'::jsonb end
    order by m.display_name,m.user_id),'[]'::jsonb)
    from private.event_day_participants(p_team_id,p_event_id,p_day) m);
end $$;

-- An already joined owner can open a still-valid invitation. Preserve the
-- original role vocabulary for installed clients in that duplicate response.
create or replace function public.accept_event_invitation(p_token text,p_display_name text) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare v_result jsonb:=private.accept_event_invitation(p_token,p_display_name);
begin
  if v_result->>'role'='owner' then
    return v_result||jsonb_build_object('role','lead','activityRole','owner');
  end if;
  return v_result;
end $$;

-- The existing creation commands still create a legacy lead grant. Accept
-- owners on replay after a selected creation command has assigned its roles.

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
    or not exists (select 1 from auth.users u where u.id=v_user_id) then
    raise exception 'A permanent signed-in account is required.' using errcode='42501';
  end if;

  if p_operation_id is null
    or p_team_name is null or length(p_team_name)>120 or length(btrim(p_team_name))=0
    or p_event_name is null or length(p_event_name)>200 or length(btrim(p_event_name))=0
    or p_display_name is null or length(p_display_name)>80 or length(btrim(p_display_name))=0 then
    raise exception 'Provide an operation ID, team name, event name and display name within their limits.' using errcode='22023';
  end if;

  -- Retain the submitted values for exact-payload idempotency. A retry reuses the
  -- operation ID and all arguments. Trim only the names written to business rows.
  v_payload := jsonb_build_object(
    'teamName',p_team_name,'eventName',p_event_name,'displayName',p_display_name
  );

  -- A lock collision only serializes unrelated requests. It cannot merge their
  -- identities, because the receipt lookup and key still use both full UUIDs.
  -- The transaction lock spans creation, receipt insertion and commit/rollback.
  perform pg_advisory_xact_lock(hashtextextended(
    'stallrun.bootstrap/' || v_user_id::text || '/' || p_operation_id::text, 0
  ));

  select r.* into v_receipt from private.bootstrap_receipts r
    where r.user_id=v_user_id and r.operation_id=p_operation_id;
  if found then
    if v_receipt.payload is distinct from v_payload then
      raise exception 'The operation ID was already used with different content.' using errcode='22023';
    end if;
    if not exists (
      select 1 from public.team_members tm
      join public.event_members em on em.team_id=tm.team_id and em.user_id=tm.user_id
      where tm.team_id=v_receipt.team_id and tm.user_id=v_user_id
        and tm.status='active' and tm.role='owner'
        and em.event_id=v_receipt.event_id and em.status='active' and em.role in ('owner','lead')
    ) then
      raise exception 'The account no longer manages this team and event.' using errcode='42501';
    end if;
    return jsonb_build_object('teamId',v_receipt.team_id,'eventId',v_receipt.event_id,'duplicate',true);
  end if;

  insert into public.teams(name,created_by)
    values (btrim(p_team_name),v_user_id) returning id into v_team_id;
  insert into public.team_members(team_id,user_id,role,status,display_name)
    values (v_team_id,v_user_id,'owner','active',btrim(p_display_name));
  insert into public.events(team_id,name)
    values (v_team_id,btrim(p_event_name)) returning id into v_event_id;
  insert into public.event_members(team_id,event_id,user_id,role,status)
    values (v_team_id,v_event_id,v_user_id,'lead','active');
  insert into private.bootstrap_receipts(user_id,operation_id,payload,team_id,event_id)
    values (v_user_id,p_operation_id,v_payload,v_team_id,v_event_id);

  return jsonb_build_object('teamId',v_team_id,'eventId',v_event_id,'duplicate',false);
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
    or not exists (select 1 from auth.users u where u.id=v_user_id) then
    raise exception 'A permanent signed-in account is required.' using errcode='42501';
  end if;
  if p_operation_id is null or p_team_id is null
    or p_event_name is null or length(p_event_name)>200 or length(btrim(p_event_name))=0 then
    raise exception 'Provide an operation ID, team and event name within their limits.' using errcode='22023';
  end if;
  v_payload := jsonb_build_object('teamId',p_team_id,'eventName',p_event_name);
  perform pg_advisory_xact_lock(hashtextextended(
    'stallrun.event-create/' || v_user_id::text || '/' || p_operation_id::text, 0
  ));

  -- Lock the authorization row until commit. A simultaneous revocation or role
  -- change must serialize with this command, including receipt replay.
  perform 1 from public.team_members tm
    where tm.team_id=p_team_id and tm.user_id=v_user_id
      and tm.status='active' and tm.role in ('owner','admin') for update;
  if not found then
    raise exception 'An active team owner or admin is required.' using errcode='42501';
  end if;

  select r.* into v_receipt from private.event_creation_receipts r
    where r.user_id=v_user_id and r.operation_id=p_operation_id;
  if found then
    if v_receipt.payload is distinct from v_payload then
      raise exception 'The operation ID was already used with different content.' using errcode='22023';
    end if;
    perform 1 from public.event_members em
      where em.team_id=v_receipt.team_id and em.event_id=v_receipt.event_id
        and em.user_id=v_user_id and em.status='active' and em.role in ('owner','lead') for update;
    if not found then
      raise exception 'The account no longer manages this event.' using errcode='42501';
    end if;
    return jsonb_build_object('teamId',v_receipt.team_id,'eventId',v_receipt.event_id,'duplicate',true);
  end if;

  insert into public.events(team_id,name)
    values (p_team_id,btrim(p_event_name)) returning id into v_event_id;
  insert into public.event_members(team_id,event_id,user_id,role,status)
    values (p_team_id,v_event_id,v_user_id,'lead','active');
  insert into private.event_creation_receipts(user_id,operation_id,payload,team_id,event_id)
    values (v_user_id,p_operation_id,v_payload,p_team_id,v_event_id);
  return jsonb_build_object('teamId',p_team_id,'eventId',v_event_id,'duplicate',false);
end;
$$;

create or replace function private.create_team_event_with_members(p_operation_id uuid,p_team_id uuid,p_event_name text,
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
    select p_team_id,v_event,m.user_id,
      case m.role when 'owner' then 'owner' when 'admin' then 'lead' else 'runner' end,'active'
    from public.team_members m where m.team_id=p_team_id and m.user_id=any(v_ids)
    on conflict (team_id,event_id,user_id) do update set role=excluded.role;
  insert into private.activity_initial_members(event_id,user_ids) values(v_event,v_ids);
  return v_created;
end $$;

create or replace function private.create_team_and_event_selected(p_operation_id uuid,p_team_name text,p_event_name text,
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
    update public.event_members set role='owner' where event_id=v_event and user_id=v_user;
    insert into private.activity_initial_members(event_id,user_ids) values(v_event,array[v_user]);
  end if;
  return v_created;
end $$;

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
    or p_expected_role is null or p_expected_role not in ('owner','lead','runner','viewer')
    or p_expected_status is null or p_expected_status not in ('active','revoked')
    or p_role is null or p_role not in ('owner','lead','runner','viewer')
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
    (v_target.role in ('owner','lead') or p_role in ('owner','lead') or (v_target.status='revoked' and p_status='active')) then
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
  if v_target.role in ('owner','lead') and v_target.status='active' and (p_role not in ('owner','lead') or p_status<>'active')
    and not exists(select 1 from private.event_participants(p_team_id,p_event_id) m
      where m.user_id<>p_user_id and m.role in ('owner','lead')) then
    raise exception 'The last active activity owner or manager cannot be removed.' using errcode='23514';
  end if;
  update public.event_members set role=p_role,status=p_status
    where team_id=p_team_id and event_id=p_event_id and user_id=p_user_id;
  v_result := jsonb_build_object('userId',p_user_id,'role',p_role,'status',p_status,'duplicate',false);
  insert into private.member_command_receipts(user_id,operation_id,command_type,team_id,event_id,payload,result)
    values(v_user,p_operation_id,'update_member',p_team_id,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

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
  -- Serialize team removal with membership changes in selected activities,
  -- including a concurrent join or promotion that could make the target the
  -- last manager. Activity commands take these locks before member rows.
  if p_action='remove' then
    perform 1 from public.events e where e.team_id=p_team_id and e.membership_mode='selected'
      order by e.id for update;
  end if;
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
          and em.role in ('owner','lead') and em.status='active' and em.absorbed_at is null
          and not exists(select 1 from private.event_participants(e.team_id,e.id) other
            where other.user_id<>p_target_user_id and other.role in ('owner','lead'))) then
        raise exception '该成员是活动最后一位拥有者或管理者。请先在活动中指定另一位拥有者或管理者。' using errcode='23514';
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

comment on function public.update_event_member(uuid,uuid,uuid,uuid,text,text,text,text) is
  'Changes activity roles and status with expected-state checks and protection for the last active owner or manager.';

notify pgrst,'reload schema';
commit;
