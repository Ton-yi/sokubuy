-- Explicit activity grants and joins; legacy activities retain team inheritance.
-- Apply after activity-membership.sql.
begin;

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
commit;
