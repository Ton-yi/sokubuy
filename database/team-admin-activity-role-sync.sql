-- Align formal team owner/admin roles on activity join, add optional activity
-- lead sync during team promotion, and expose formal team role / join metadata
-- without changing legacy teamRole semantics or pre-migration client contracts.
begin;

create or replace function private.list_team_activity_directory(p_team_id uuid) returns jsonb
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
    'locations',coalesce((
      select jsonb_agg(jsonb_build_object('venueName',v.name,'hallNames',location.halls) order by v.name,v.id)
      from public.venues v join (
        select place.venue_id,coalesce(jsonb_agg(distinct place.hall_name order by place.hall_name)
          filter (where place.hall_name is not null),'[]'::jsonb) as halls
        from (
          select a.venue_id,null::text as hall_name from private.activity_map_venues a
            where (a.team_id,a.event_id)=(e.team_id,e.id)
          union all
          select h.venue_id,h.name from public.halls h join (
            select c.hall_id from private.event_map_halls c where (c.team_id,c.event_id)=(e.team_id,e.id)
            union
            select m.hall_id from public.event_maps m where (m.team_id,m.event_id)=(e.team_id,e.id)
          ) linked on linked.hall_id=h.id
          where h.team_id=e.team_id and h.archived_at is null
        ) place group by place.venue_id
      ) location on location.venue_id=v.id
      where v.team_id=e.team_id and v.archived_at is null
    ),'[]'::jsonb),
    'canEnter',private.has_full_event_access(e.team_id,e.id,v_user) or private.has_day_event_access(e.team_id,e.id,v_user),
    'hasFullAccess',private.has_full_event_access(e.team_id,e.id,v_user),
    'canManage',private.can_manage_event(e.team_id,e.id),'membershipMode',e.membership_mode,
    'canJoin',private.can_join_team_activity(e.team_id,e.id,v_user))
    || case when private.can_join_team_activity(e.team_id,e.id,v_user) then
      jsonb_build_object('joinRole',case v_role
        when 'owner' then 'owner'
        when 'admin' then 'lead'
        when 'guest' then 'viewer'
        else 'runner'
      end)
      else '{}'::jsonb end
    order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb) into v_events
  from public.events e where e.team_id=p_team_id;
  return jsonb_build_object('teamId',p_team_id,'teamName',v_name,'teamRole',v_role,
    'canManage',v_role in ('owner','admin'),'events',v_events);
end $$;

create or replace function private.join_team_activity(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_team_role text;
begin
  -- Check membership before locking a caller-provided activity, then check it
  -- again under the same locks used by membership changes and revocations.
  if not exists(select 1 from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_user)
    and m.status='active' and m.membership_kind='member') then
    raise exception 'The activity is unavailable for joining.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  select m.role into v_team_role from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_user)
    and m.status='active' and m.membership_kind='member';
  if not found then raise exception 'The activity is unavailable for joining.' using errcode='42501'; end if;

  if not private.has_full_event_access(p_team_id,p_event_id,v_user) then
    if not private.can_join_team_activity(p_team_id,p_event_id,v_user) then
      raise exception 'The activity is unavailable for joining.' using errcode='42501';
    end if;
    insert into public.event_members(team_id,event_id,user_id,role,status)
      values(
        p_team_id,
        p_event_id,
        v_user,
        case v_team_role
          when 'owner' then 'owner'
          when 'admin' then 'lead'
          when 'guest' then 'viewer'
          else 'runner'
        end,
        'active'
      );
  end if;
  return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id);
end $$;

create or replace function private.join_by_passphrase(p_kind text,p_passphrase text,p_display_name text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor(); v_phrase text:=private.normalize_access_passphrase(p_passphrase);
  v_name text:=btrim(normalize(p_display_name,NFKC)); v_row private.access_passphrases%rowtype;
  v_team_member public.team_members%rowtype; v_event_member public.event_members%rowtype;
  v_receipt private.access_command_receipts%rowtype; v_attempt private.access_join_attempts%rowtype;
  v_digest text; v_result jsonb; v_lookup text; v_duplicate boolean:=false; v_team_name text; v_event_name text;
  v_event_role text; v_selected boolean:=false; v_can_inherit_team_role boolean:=false;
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
                  -- Honor inactive day revocations before inheriting elevated
                  -- management roles from formal team membership, matching directory self-join.
                  v_can_inherit_team_role:=v_team_member.membership_kind='member'
                    and not exists(
                      select 1 from private.event_day_members d
                      where (d.team_id,d.event_id,d.user_id)=(v_row.team_id,v_row.event_id,v_user) and not d.active
                    );
                  v_event_role:=case
                    when v_can_inherit_team_role and v_team_member.role='owner' then 'owner'
                    when v_can_inherit_team_role and v_team_member.role='admin' then 'lead'
                    when v_row.join_role='admin' then 'lead'
                    when v_row.join_role='guest' then 'viewer'
                    else 'runner'
                  end;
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

-- One optional tail argument keeps all seven-argument callers and receipts valid
-- while allowing an explicit opt-in sync of joined activities on admin promotion.
drop function public.update_team_member(uuid,uuid,uuid,text,bigint,text,text);
drop function private.update_team_member(uuid,uuid,uuid,text,bigint,text,text);

create function private.update_team_member(
  p_team_id uuid,p_target_user_id uuid,p_operation_id uuid,p_action text,p_expected_revision bigint,
  p_role text,p_display_name text,p_sync_event_lead boolean default false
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
  v_sync_event_ids uuid[];
  v_synced_count integer:=0;
  v_result jsonb;
begin
  if p_team_id is null or p_target_user_id is null or p_operation_id is null
    or p_expected_revision is null or p_expected_revision<0 or p_action is null
    or p_action not in ('set_role','remove','transfer_ownership')
    or (p_action='set_role' and (p_role is null or p_role not in ('admin','member')))
    or (p_action<>'set_role' and p_role is not null)
    or (p_action<>'transfer_ownership' and v_name is not null)
    or p_sync_event_lead is null
    or (p_sync_event_lead and (p_action<>'set_role' or p_role<>'admin'))
    or length(v_name)>80 then
    raise exception '团队成员操作参数无效。' using errcode='22023';
  end if;
  v_request:=jsonb_build_object('teamId',p_team_id,'targetUserId',p_target_user_id,'action',p_action,
    'revision',p_expected_revision::text,'role',p_role,'displayName',v_name)
    || case when p_sync_event_lead then jsonb_build_object('syncEventLead',true) else '{}'::jsonb end;
  perform pg_advisory_xact_lock(hashtextextended('stallrun.team-members/'||v_actor||'/'||p_operation_id,0));

  -- Serialize administration for a team while leaving foreign key checks and
  -- ordinary joins free to take key-share locks on the team.
  select t.membership_revision into v_revision from public.teams t where t.id=p_team_id for no key update;
  if not found then raise exception '团队不可用。' using errcode='42501'; end if;
  -- Serialize team removal with all selected activities; for optional promotion
  -- sync, lock only candidate activities where the target currently holds an
  -- active ordinary grant so unrelated live activities are not stalled.
  if p_action='remove' then
    perform 1 from public.events e
    where e.team_id=p_team_id and e.membership_mode='selected'
    order by e.id for update;
  elsif p_action='set_role' and p_role='admin' and p_sync_event_lead then
    select coalesce(array_agg(locked.id order by locked.id),'{}'::uuid[]) into v_sync_event_ids
    from (
      select e.id from public.events e
      where e.team_id=p_team_id and e.membership_mode='selected' and e.status<>'archived'
        and exists(
          select 1 from public.event_members em
          where (em.team_id,em.event_id,em.user_id)=(e.team_id,e.id,p_target_user_id)
            and em.role in ('runner','viewer') and em.status='active' and em.absorbed_at is null
        )
      order by e.id for update
    ) locked;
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
      if p_role='admin' and p_sync_event_lead and v_target.role<>'admin' and cardinality(v_sync_event_ids)>0 then
        -- Recheck eligibility under the held activity and team locks.
        update public.event_members em
        set role='lead'
        from public.events e
        where em.team_id=p_team_id
          and em.event_id=any(v_sync_event_ids)
          and em.user_id=p_target_user_id
          and em.role in ('runner','viewer')
          and em.status='active'
          and em.absorbed_at is null
          and e.team_id=em.team_id
          and e.id=em.event_id
          and e.membership_mode='selected'
          and e.status<>'archived'
          and exists(
            select 1 from private.event_participants(e.team_id,e.id) actor_ep
            where actor_ep.user_id=v_actor and actor_ep.role in ('owner','lead')
          );
        get diagnostics v_synced_count = row_count;
      end if;
    end if;
  end if;
  if not exists(select 1 from public.team_members m where m.team_id=p_team_id and m.status='active'
    and m.membership_kind='member' and m.role in ('owner','admin')) then
    raise exception '团队至少要保留一位拥有者或管理者。请先晋升另一位成员。' using errcode='23514';
  end if;

  update public.teams set membership_revision=membership_revision+1 where id=p_team_id
  returning membership_revision into v_revision;
  v_result:=jsonb_build_object('teamId',p_team_id,'revision',v_revision::text,'duplicate',false)
    || case when p_sync_event_lead then jsonb_build_object('syncedEventCount',v_synced_count) else '{}'::jsonb end;
  insert into private.team_member_command_receipts(user_id,operation_id,request,result)
  values(v_actor,p_operation_id,v_request,v_result);
  return v_result;
end;
$$;

create function public.update_team_member(
  p_team_id uuid,p_target_user_id uuid,p_operation_id uuid,p_action text,p_expected_revision bigint,
  p_role text default null,p_display_name text default null,p_sync_event_lead boolean default false
) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.update_team_member(
    p_team_id,p_target_user_id,p_operation_id,p_action,p_expected_revision,
    p_role,p_display_name,p_sync_event_lead
  );
$$;
revoke all on function
  public.update_team_member(uuid,uuid,uuid,text,bigint,text,text,boolean),
  private.update_team_member(uuid,uuid,uuid,text,bigint,text,text,boolean)
  from public,anon,authenticated,service_role;
grant execute on function
  public.update_team_member(uuid,uuid,uuid,text,bigint,text,text,boolean),
  private.update_team_member(uuid,uuid,uuid,text,bigint,text,text,boolean)
  to authenticated;

create or replace function private.get_event_members(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_access jsonb:=private.member_access(p_team_id,p_event_id,v_user);
  v_is_team_member boolean;
  v_members jsonb;
  v_invitations jsonb:='[]'::jsonb;
begin
  if coalesce((v_access->>'canRead')::boolean,false) is not true then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select exists(
    select 1 from public.team_members tm
    where (tm.team_id,tm.user_id)=(p_team_id,v_user)
      and tm.status='active' and tm.membership_kind='member'
  ) into v_is_team_member;
  select coalesce(jsonb_agg(jsonb_build_object('userId',m.user_id,'displayName',m.display_name,
    'role',case when m.role='owner' then 'lead' else m.role end,
    'teamRole',m.team_role,'status',m.status)
    || case when m.role='owner' or m.team_role='owner'
      then jsonb_build_object('activityRole','owner') else '{}'::jsonb end
    || case when v_is_team_member and m.member_team_role is not null
      then jsonb_build_object('memberTeamRole',m.member_team_role) else '{}'::jsonb end
    order by m.display_name,m.user_id),'[]'::jsonb)
  into v_members from (
    select p.user_id,p.display_name,p.role,p.team_role,'active'::text as status,
      case when tm.membership_kind='member' then tm.role end as member_team_role
      from private.event_participants(p_team_id,p_event_id) p
      join public.team_members tm on (tm.team_id,tm.user_id)=(p_team_id,p.user_id)
    union all
    select em.user_id,tm.display_name,em.role,null,'revoked',
      case when tm.membership_kind='member' then tm.role end as member_team_role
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

notify pgrst,'reload schema';
commit;
