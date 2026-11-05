-- Additive M1 activity membership commands, after the v0.1.3 baseline and workspace.sql.
-- This migration never changes team roles, team revocation, or purchase fields.
begin;

create table private.event_invitations (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  event_id uuid not null,
  invited_by uuid not null,
  role text not null check (role in ('runner','viewer')),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'pending' check (status in ('pending','accepted','revoked')),
  expires_at timestamptz not null,
  accepted_by uuid,
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,invited_by) references public.team_members(team_id,user_id),
  foreign key (team_id,accepted_by) references public.team_members(team_id,user_id),
  check ((status='accepted' and accepted_by is not null and accepted_at is not null)
    or (status<>'accepted' and accepted_by is null and accepted_at is null))
);
create index event_invitations_event on private.event_invitations(team_id,event_id,created_at,id);
create index event_invitations_inviter on private.event_invitations(team_id,invited_by);
create index event_invitations_acceptor on private.event_invitations(team_id,accepted_by) where accepted_by is not null;

create table private.member_command_receipts (
  user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  command_type text not null check (command_type in ('create_invitation','revoke_invitation','update_member')),
  team_id uuid not null,
  event_id uuid not null,
  payload jsonb not null check (jsonb_typeof(payload)='object'),
  result jsonb not null check (jsonb_typeof(result)='object'),
  created_at timestamptz not null default now(),
  primary key (user_id,operation_id),
  foreign key (team_id,event_id) references public.events(team_id,id)
);
create index member_command_receipts_event on private.member_command_receipts(team_id,event_id);
alter table private.event_invitations enable row level security;
alter table private.member_command_receipts enable row level security;
revoke all on private.event_invitations, private.member_command_receipts from public,anon,authenticated;
create policy event_invitations_deny_clients on private.event_invitations
  for all to anon,authenticated using (false) with check (false);
create policy member_command_receipts_deny_clients on private.member_command_receipts
  for all to anon,authenticated using (false) with check (false);
create trigger member_command_receipts_immutable before update or delete on private.member_command_receipts
  for each row execute function private.reject_mutation();
create trigger event_invitations_no_delete before delete on private.event_invitations
  for each row execute function private.reject_mutation();

-- These helpers are not executable by browser roles. They run only inside a
-- narrow, authenticated command boundary below, with the caller's verified JWT.
create function private.member_actor() returns uuid
language plpgsql stable security invoker set search_path = '' as $$
declare v_user uuid := auth.uid();
begin
  if v_user is null or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id=v_user) then
    raise exception 'A permanent signed-in account is required.' using errcode='42501';
  end if;
  return v_user;
end;
$$;

create function private.member_access(p_team uuid,p_event uuid,p_user uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'canRead',coalesce(tm.status='active' and (tm.role in ('owner','admin') or em.status='active'),false),
    'canManage',coalesce(tm.status='active' and (tm.role in ('owner','admin') or (em.status='active' and em.role='lead')),false),
    'canManageLeads',coalesce(tm.status='active' and tm.role in ('owner','admin'),false)
  ) from public.events e
  left join public.team_members tm on tm.team_id=e.team_id and tm.user_id=p_user
  left join public.event_members em on em.team_id=e.team_id and em.event_id=e.id and em.user_id=p_user
  where e.team_id=p_team and e.id=p_event;
$$;

create function private.lock_member_scope(p_team uuid,p_event uuid,p_users uuid[]) returns void
language plpgsql volatile security invoker set search_path = '' as $$
begin
  -- All membership commands serialize on their activity before taking any
  -- membership or invitation lock. User rows are locked in UUID order.
  perform 1 from public.events e where e.team_id=p_team and e.id=p_event for update;
  if not found then raise exception 'The activity is unavailable.' using errcode='42501'; end if;
  perform 1 from public.team_members tm where tm.team_id=p_team and tm.user_id=any(p_users)
    order by tm.user_id for update;
  perform 1 from public.event_members em where em.team_id=p_team and em.event_id=p_event and em.user_id=any(p_users)
    order by em.user_id for update;
end;
$$;

create function private.get_event_members(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_access jsonb := private.member_access(p_team_id,p_event_id,v_user);
  v_members jsonb;
  v_invitations jsonb := '[]'::jsonb;
begin
  if coalesce((v_access->>'canRead')::boolean,false) is not true then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('userId',em.user_id,'displayName',tm.display_name,
    'role',em.role,'status',em.status) order by em.joined_at,em.user_id),'[]'::jsonb)
    into v_members from public.event_members em
    join public.team_members tm on tm.team_id=em.team_id and tm.user_id=em.user_id
    where em.team_id=p_team_id and em.event_id=p_event_id and tm.status='active'
      and ((v_access->>'canManage')::boolean or em.status='active');
  if (v_access->>'canManage')::boolean then
    select coalesce(jsonb_agg(jsonb_build_object('invitationId',i.id,'role',i.role,
      'status',case when i.status='pending' and i.expires_at<=now() then 'expired' else i.status end,
      'expiresAt',i.expires_at) order by i.created_at desc,i.id),'[]'::jsonb)
      into v_invitations from private.event_invitations i where i.team_id=p_team_id and i.event_id=p_event_id;
  end if;
  return jsonb_build_object('canManage',(v_access->>'canManage')::boolean,
    'canManageLeads',(v_access->>'canManageLeads')::boolean,'members',v_members,'invitations',v_invitations);
end;
$$;

create function private.create_event_invitation(
  p_operation_id uuid,p_team_id uuid,p_event_id uuid,p_role text,p_token text
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_hash text;
  v_payload jsonb;
  v_receipt private.member_command_receipts%rowtype;
  v_invite private.event_invitations%rowtype;
  v_result jsonb;
begin
  if p_operation_id is null or p_team_id is null or p_event_id is null
    or p_role is null or p_role not in ('runner','viewer')
    or p_token is null or p_token !~ '^[0-9a-f]{64}$' then
    raise exception 'Provide the operation, activity, role and secure token.' using errcode='22023';
  end if;
  v_hash := encode(sha256(convert_to(p_token,'UTF8')),'hex');
  v_payload := jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'role',p_role,'tokenHash',v_hash);
  perform pg_advisory_xact_lock(hashtextextended('stallrun.members/'||v_user::text||'/'||p_operation_id::text,0));
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canManage')::boolean,false) is not true then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_receipt from private.member_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command_type<>'create_invitation' or v_receipt.payload is distinct from v_payload then
      raise exception 'The operation ID was used with different content.' using errcode='22023';
    end if;
    select * into v_invite from private.event_invitations i where i.id=(v_receipt.result->>'invitationId')::uuid for update;
    if not found then raise exception 'The original invitation is unavailable.' using errcode='40001'; end if;
    -- Confirm the original creation even if the invitation was later consumed,
    -- revoked or expired. Returning its metadata never changes its validity.
    return v_receipt.result||jsonb_build_object('duplicate',true);
  end if;
  insert into private.event_invitations(team_id,event_id,invited_by,role,token_hash,expires_at)
    values(p_team_id,p_event_id,v_user,p_role,v_hash,clock_timestamp()+interval '24 hours') returning * into v_invite;
  v_result := jsonb_build_object('invitationId',v_invite.id,'teamId',p_team_id,'eventId',p_event_id,
    'role',p_role,'expiresAt',v_invite.expires_at,'duplicate',false);
  insert into private.member_command_receipts(user_id,operation_id,command_type,team_id,event_id,payload,result)
    values(v_user,p_operation_id,'create_invitation',p_team_id,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function private.accept_event_invitation(p_token text,p_display_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_invite private.event_invitations%rowtype;
  v_team_member public.team_members%rowtype;
  v_event_member public.event_members%rowtype;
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
  select * into v_invite from private.event_invitations i where i.id=v_invite.id for update;
  select * into v_team_member from public.team_members tm where tm.team_id=v_invite.team_id and tm.user_id=v_user;
  if found and v_team_member.status<>'active' then
    raise exception 'Team access was revoked; an invitation cannot restore it.' using errcode='42501';
  end if;
  select * into v_event_member from public.event_members em
    where em.team_id=v_invite.team_id and em.event_id=v_invite.event_id and em.user_id=v_user;
  if v_invite.status='accepted' then
    if v_invite.accepted_by is distinct from v_user or v_team_member.status is distinct from 'active'
      or v_event_member.status is distinct from 'active' then
      raise exception 'The invitation is unavailable.' using errcode='42501';
    end if;
    return jsonb_build_object('teamId',v_invite.team_id,'eventId',v_invite.event_id,
      'role',v_event_member.role,'duplicate',true);
  end if;
  if v_invite.status<>'pending' or v_invite.expires_at<=clock_timestamp()
    or coalesce((private.member_access(v_invite.team_id,v_invite.event_id,v_invite.invited_by)->>'canManage')::boolean,false) is not true then
    raise exception 'The invitation is unavailable.' using errcode='42501';
  end if;
  if v_event_member.user_id is not null then
    if v_event_member.status='revoked' then
      raise exception 'Activity access was revoked; an invitation cannot restore it.' using errcode='42501';
    end if;
    raise exception 'The account already belongs to this activity.' using errcode='22023';
  end if;
  -- Different activities can invite the same new teammate concurrently. The
  -- unique member key serializes the insert; recheck any winner's status/role.
  insert into public.team_members(team_id,user_id,role,status,display_name)
    values(v_invite.team_id,v_user,'member','active',btrim(p_display_name)) on conflict(team_id,user_id) do nothing;
  select * into v_team_member from public.team_members tm
    where tm.team_id=v_invite.team_id and tm.user_id=v_user for update;
  if v_team_member.status<>'active' then
    raise exception 'Team access was revoked; an invitation cannot restore it.' using errcode='42501';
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

create function private.revoke_event_invitation(
  p_operation_id uuid,p_team_id uuid,p_event_id uuid,p_invitation_id uuid
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_payload jsonb := jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'invitationId',p_invitation_id);
  v_receipt private.member_command_receipts%rowtype;
  v_invite private.event_invitations%rowtype;
  v_result jsonb;
begin
  if p_operation_id is null or p_team_id is null or p_event_id is null or p_invitation_id is null then
    raise exception 'Provide the operation, activity and invitation.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.members/'||v_user::text||'/'||p_operation_id::text,0));
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canManage')::boolean,false) is not true then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_invite from private.event_invitations i
    where i.id=p_invitation_id and i.team_id=p_team_id and i.event_id=p_event_id for update;
  if not found then raise exception 'The invitation is unavailable.' using errcode='42501'; end if;
  select * into v_receipt from private.member_command_receipts r where r.user_id=v_user and r.operation_id=p_operation_id;
  if found then
    if v_receipt.command_type<>'revoke_invitation' or v_receipt.payload is distinct from v_payload then
      raise exception 'The operation ID was used with different content.' using errcode='22023';
    end if;
    if v_invite.status<>'revoked' then raise exception 'The invitation changed since this operation.' using errcode='40001'; end if;
    return v_receipt.result||jsonb_build_object('duplicate',true);
  end if;
  if v_invite.status<>'pending' then raise exception 'Only pending invitations can be revoked.' using errcode='40001'; end if;
  update private.event_invitations set status='revoked' where id=p_invitation_id;
  v_result := jsonb_build_object('invitationId',p_invitation_id,'duplicate',false);
  insert into private.member_command_receipts(user_id,operation_id,command_type,team_id,event_id,payload,result)
    values(v_user,p_operation_id,'revoke_invitation',p_team_id,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function private.update_event_member(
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
  v_access := private.member_access(p_team_id,p_event_id,v_user);
  if coalesce((v_access->>'canManage')::boolean,false) is not true then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_target from public.event_members em
    where em.team_id=p_team_id and em.event_id=p_event_id and em.user_id=p_user_id;
  if not found or not exists(select 1 from public.team_members tm
    where tm.team_id=p_team_id and tm.user_id=p_user_id and tm.status='active') then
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
    and not exists(select 1 from public.event_members em join public.team_members tm
      on tm.team_id=em.team_id and tm.user_id=em.user_id
      where em.team_id=p_team_id and em.event_id=p_event_id and em.user_id<>p_user_id
        and em.role='lead' and em.status='active' and tm.status='active') then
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

create function public.get_event_members(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$ select private.get_event_members(p_team_id,p_event_id); $$;
create function public.create_event_invitation(p_operation_id uuid,p_team_id uuid,p_event_id uuid,p_role text,p_token text) returns jsonb
language sql volatile security invoker set search_path = '' as $$ select private.create_event_invitation(p_operation_id,p_team_id,p_event_id,p_role,p_token); $$;
create function public.accept_event_invitation(p_token text,p_display_name text) returns jsonb
language sql volatile security invoker set search_path = '' as $$ select private.accept_event_invitation(p_token,p_display_name); $$;
create function public.revoke_event_invitation(p_operation_id uuid,p_team_id uuid,p_event_id uuid,p_invitation_id uuid) returns jsonb
language sql volatile security invoker set search_path = '' as $$ select private.revoke_event_invitation(p_operation_id,p_team_id,p_event_id,p_invitation_id); $$;
create function public.update_event_member(p_operation_id uuid,p_team_id uuid,p_event_id uuid,p_user_id uuid,p_expected_role text,p_expected_status text,p_role text,p_status text) returns jsonb
language sql volatile security invoker set search_path = '' as $$ select private.update_event_member(p_operation_id,p_team_id,p_event_id,p_user_id,p_expected_role,p_expected_status,p_role,p_status); $$;

revoke all on function private.member_actor(), private.member_access(uuid,uuid,uuid), private.lock_member_scope(uuid,uuid,uuid[]) from public,anon,authenticated;
revoke all on function private.get_event_members(uuid,uuid), private.create_event_invitation(uuid,uuid,uuid,text,text),
  private.accept_event_invitation(text,text), private.revoke_event_invitation(uuid,uuid,uuid,uuid),
  private.update_event_member(uuid,uuid,uuid,uuid,text,text,text,text) from public,anon,authenticated;
revoke all on function public.get_event_members(uuid,uuid), public.create_event_invitation(uuid,uuid,uuid,text,text),
  public.accept_event_invitation(text,text), public.revoke_event_invitation(uuid,uuid,uuid,uuid),
  public.update_event_member(uuid,uuid,uuid,uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function private.get_event_members(uuid,uuid), private.create_event_invitation(uuid,uuid,uuid,text,text),
  private.accept_event_invitation(text,text), private.revoke_event_invitation(uuid,uuid,uuid,uuid),
  private.update_event_member(uuid,uuid,uuid,uuid,text,text,text,text) to authenticated;
grant execute on function public.get_event_members(uuid,uuid), public.create_event_invitation(uuid,uuid,uuid,text,text),
  public.accept_event_invitation(text,text), public.revoke_event_invitation(uuid,uuid,uuid,uuid),
  public.update_event_member(uuid,uuid,uuid,uuid,text,text,text,text) to authenticated;

comment on table private.event_invitations is 'Single-use activity invitations. Only SHA-256 token digests are stored; raw tokens are never returned by roster RPCs.';
comment on table private.member_command_receipts is 'Immutable, account-scoped command receipts. They never grant access or restore a later revoked membership.';
comment on function public.accept_event_invitation(text,text) is 'Permanent account accepts a pending invitation atomically. Existing revoked memberships cannot be restored by a link.';
comment on function public.update_event_member(uuid,uuid,uuid,uuid,text,text,text,text) is 'Current activity managers change activity roles/status only, with expected-state checks, current authorization and last-lead protection.';
commit;
