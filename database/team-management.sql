-- Team-wide member administration. Event-only grants cannot administer a team.
begin;

alter table public.teams add column membership_revision bigint not null default 0
  check (membership_revision >= 0);
alter table public.team_members add column former_owner boolean not null default false;

create table private.team_member_command_receipts (
  user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  request jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id,operation_id)
);
alter table private.team_member_command_receipts enable row level security;
revoke all on table private.team_member_command_receipts from public,anon,authenticated;
create trigger team_member_command_receipt_immutable before update or delete on private.team_member_command_receipts
  for each row execute function private.reject_mutation();

create function private.get_team_members(p_team_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_role text;
  v_revision bigint;
  v_members jsonb;
begin
  select m.role,t.membership_revision into v_role,v_revision
  from public.team_members m join public.teams t on t.id=m.team_id
  where m.team_id=p_team_id and m.user_id=v_user and m.status='active' and m.membership_kind='member';
  if not found then raise exception '团队成员名单仅对团队成员开放。' using errcode='42501'; end if;

  select jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,
    'role',m.role,'formerOwner',m.former_owner)
    order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end,m.display_name,m.user_id)
  into v_members
  from public.team_members m
  where m.team_id=p_team_id and m.status='active' and m.membership_kind='member';
  return jsonb_build_object('teamId',p_team_id,'revision',v_revision::text,'canManage',v_role in ('owner','admin'),
    'canTransferOwnership',v_role='owner','members',v_members);
end;
$$;

create function private.update_team_member(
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
    where team_id=p_team_id and user_id=p_target_user_id and status='active' and absorbed_at is null;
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

create function public.get_team_members(p_team_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.get_team_members(p_team_id);
$$;
create function public.update_team_member(
  p_team_id uuid,p_target_user_id uuid,p_operation_id uuid,p_action text,p_expected_revision bigint,
  p_role text default null,p_display_name text default null
) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.update_team_member(p_team_id,p_target_user_id,p_operation_id,p_action,p_expected_revision,p_role,p_display_name);
$$;
revoke all on function public.get_team_members(uuid),private.get_team_members(uuid),
  public.update_team_member(uuid,uuid,uuid,text,bigint,text,text),
  private.update_team_member(uuid,uuid,uuid,text,bigint,text,text) from public,anon,authenticated;
grant execute on function public.get_team_members(uuid),private.get_team_members(uuid),
  public.update_team_member(uuid,uuid,uuid,text,bigint,text,text),
  private.update_team_member(uuid,uuid,uuid,text,bigint,text,text) to authenticated;

notify pgrst,'reload schema';
commit;
