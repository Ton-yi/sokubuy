-- Hosted PostgreSQL verification after members.sql. All synthetic fixtures roll back.
-- Auth roles and claims are simulated; this does not create real login sessions.
begin;
select set_config('stallrun_members.owner',gen_random_uuid()::text,true),
       set_config('stallrun_members.admin',gen_random_uuid()::text,true),
       set_config('stallrun_members.lead',gen_random_uuid()::text,true),
       set_config('stallrun_members.runner',gen_random_uuid()::text,true),
       set_config('stallrun_members.viewer',gen_random_uuid()::text,true),
       set_config('stallrun_members.guest',gen_random_uuid()::text,true),
       set_config('stallrun_members.other',gen_random_uuid()::text,true),
       set_config('stallrun_members.revoked',gen_random_uuid()::text,true),
       set_config('stallrun_members.operation',gen_random_uuid()::text,true),
       set_config('stallrun_members.role_operation',gen_random_uuid()::text,true),
       set_config('stallrun_members.token',replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''),true),
       set_config('stallrun_members.token_two',replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''),true),
       set_config('stallrun_members.token_three',replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-',''),true);
insert into auth.users(id) values
  (current_setting('stallrun_members.owner')::uuid),(current_setting('stallrun_members.admin')::uuid),
  (current_setting('stallrun_members.lead')::uuid),(current_setting('stallrun_members.runner')::uuid),
  (current_setting('stallrun_members.viewer')::uuid),(current_setting('stallrun_members.guest')::uuid),
  (current_setting('stallrun_members.other')::uuid),(current_setting('stallrun_members.revoked')::uuid);
do $$ begin
  if exists(select 1 from pg_tables where schemaname='private' and tablename in('event_invitations','member_command_receipts') and not rowsecurity)
    or has_table_privilege('authenticated','private.event_invitations','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated','private.member_command_receipts','SELECT,INSERT,UPDATE,DELETE')
    or has_function_privilege('anon','public.accept_event_invitation(text,text)','EXECUTE') then
    raise exception 'Unexpected membership grants or missing RLS.';
  end if;
end; $$;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.owner'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.owner'),true);
set local role authenticated;
select set_config('stallrun_members.team',public.create_team_and_event(gen_random_uuid(),'Temporary member verification','Temporary activity','Temporary owner')::text,true);
reset role;
insert into public.team_members(team_id,user_id,role,status,display_name) values
  ((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,current_setting('stallrun_members.admin')::uuid,'admin','active','Temporary admin'),
  ((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,current_setting('stallrun_members.lead')::uuid,'member','active','Temporary lead'),
  ((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,current_setting('stallrun_members.runner')::uuid,'member','active','Temporary runner'),
  ((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,current_setting('stallrun_members.viewer')::uuid,'member','active','Temporary viewer'),
  ((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,current_setting('stallrun_members.revoked')::uuid,'member','revoked','Temporary revoked');
insert into public.event_members(team_id,event_id,user_id,role,status) values
  ((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,current_setting('stallrun_members.lead')::uuid,'lead','active'),
  ((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,current_setting('stallrun_members.runner')::uuid,'runner','active'),
  ((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,current_setting('stallrun_members.viewer')::uuid,'viewer','active');
set local role authenticated;
select set_config('stallrun_members.invite',public.create_event_invitation(current_setting('stallrun_members.operation')::uuid,
  (current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,
  'runner',current_setting('stallrun_members.token'))::text,true);
do $$ declare r jsonb; m jsonb; begin
  r:=public.create_event_invitation(current_setting('stallrun_members.operation')::uuid,
    (current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,'runner',current_setting('stallrun_members.token'));
  if r->>'duplicate'<>'true' or r->>'invitationId'<>current_setting('stallrun_members.invite')::jsonb->>'invitationId'
    or abs(extract(epoch from ((r->>'expiresAt')::timestamptz-now()))-86400)>10 then
    raise exception 'Create retry or server expiry failed.';
  end if;
  r:=public.get_event_members((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid);
  if not (r->>'canManage')::boolean or not (r->>'canManageLeads')::boolean then raise exception 'Owner permissions missing.'; end if;
  for m in select value from jsonb_array_elements(r->'members') loop
    if m-'userId'-'displayName'-'role'-'status'<>'{}'::jsonb then raise exception 'Roster leaked non-whitelist fields.'; end if;
  end loop;
  for m in select value from jsonb_array_elements(r->'invitations') loop
    if m-'invitationId'-'role'-'status'-'expiresAt'<>'{}'::jsonb then raise exception 'Invitation projection leaked private fields.'; end if;
  end loop;
  begin
    perform public.create_event_invitation(current_setting('stallrun_members.operation')::uuid,
      (current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,'viewer',current_setting('stallrun_members.token'));
    raise exception 'Expected changed-payload rejection.';
  exception when invalid_parameter_value then null; end;
  begin
    update public.event_members set role='lead' where user_id=current_setting('stallrun_members.runner')::uuid;
    raise exception 'Expected direct-write denial.';
  exception when insufficient_privilege then null; end;
end; $$;
reset role;
do $$ begin
  if not exists(select 1 from private.event_invitations where id=(current_setting('stallrun_members.invite')::jsonb->>'invitationId')::uuid
    and token_hash=encode(sha256(convert_to(current_setting('stallrun_members.token'),'UTF8')),'hex')
    and token_hash<>current_setting('stallrun_members.token')) then raise exception 'Token was not stored as a digest.'; end if;
end; $$;

-- A new permanent account receives exactly the invitation role and only team member.
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.guest'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.guest'),true);
set local role authenticated;
select set_config('stallrun_members.accepted',public.accept_event_invitation(current_setting('stallrun_members.token'),'  Temporary guest  ')::text,true);
do $$ declare r jsonb; begin
  r:=public.accept_event_invitation(current_setting('stallrun_members.token'),'  Temporary guest  ');
  if r->>'duplicate'<>'true' or r->>'role'<>'runner' or r->>'eventId'<>current_setting('stallrun_members.accepted')::jsonb->>'eventId' then raise exception 'Accept replay failed.'; end if;
  if not exists(select 1 from public.team_members where user_id=auth.uid() and role='member' and display_name='Temporary guest') then raise exception 'Accept changed team privilege or display name incorrectly.'; end if;
  r:=public.get_event_members((r->>'teamId')::uuid,(r->>'eventId')::uuid);
  if (r->>'canManage')::boolean or jsonb_array_length(r->'invitations')<>0 then raise exception 'Runner retained manager capabilities.'; end if;
  begin
    perform public.create_event_invitation(gen_random_uuid(),(current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,'runner',current_setting('stallrun_members.token_two'));
    raise exception 'Expected runner invitation denial.';
  exception when insufficient_privilege then null; end;
end; $$;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.other'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.other'),true);
set local role authenticated;
do $$ begin
  begin
    perform public.accept_event_invitation(current_setting('stallrun_members.token'),'Other');
    raise exception 'Expected consumed token denial.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.get_event_members((current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid);
    raise exception 'Expected foreign roster denial.';
  exception when insufficient_privilege then null; end;
end; $$;

-- Lead role management is limited to runner/viewer and uses expected-state CAS.
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.lead'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.lead'),true);
set local role authenticated;
do $$ declare r jsonb; begin
  r:=public.update_event_member(current_setting('stallrun_members.role_operation')::uuid,
    (current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,
    current_setting('stallrun_members.guest')::uuid,'runner','active','viewer','active');
  if r->>'role'<>'viewer' then raise exception 'Lead role update failed.'; end if;
  r:=public.update_event_member(current_setting('stallrun_members.role_operation')::uuid,
    (current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,
    current_setting('stallrun_members.guest')::uuid,'runner','active','viewer','active');
  if r->>'duplicate'<>'true' then raise exception 'Role retry failed.'; end if;
  begin
    perform public.update_event_member(gen_random_uuid(),(current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,
      current_setting('stallrun_members.guest')::uuid,'runner','active','runner','active');
    raise exception 'Expected stale role rejection.';
  exception when serialization_failure then null; end;
  begin
    perform public.update_event_member(gen_random_uuid(),(current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,
      current_setting('stallrun_members.guest')::uuid,'viewer','active','lead','active');
    raise exception 'Expected lead escalation denial.';
  exception when insufficient_privilege then null; end;
  perform public.update_event_member(gen_random_uuid(),(current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,
    current_setting('stallrun_members.guest')::uuid,'viewer','active','viewer','revoked');
end; $$;
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.guest'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.guest'),true);
set local role authenticated;
do $$ begin
  begin
    perform public.accept_event_invitation(current_setting('stallrun_members.token'),'Guest');
    raise exception 'Expected replay resurrection denial.';
  exception when insufficient_privilege then null; end;
end; $$;

-- Only team management can explicitly restore an event member. No team role changes.
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.admin'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.admin'),true);
set local role authenticated;
do $$ begin
  perform public.update_event_member(gen_random_uuid(),(current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,
    current_setting('stallrun_members.guest')::uuid,'viewer','revoked','runner','active');
  perform public.update_event_member(gen_random_uuid(),(current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,
    current_setting('stallrun_members.lead')::uuid,'lead','active','runner','active');
  begin
    perform public.update_event_member(gen_random_uuid(),(current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,
      current_setting('stallrun_members.owner')::uuid,'lead','active','lead','revoked');
    raise exception 'Expected last-lead protection.';
  exception when check_violation then null; end;
end; $$;

-- A subtransaction failure after a successful join rolls all writes back.
select set_config('stallrun_members.invite_two',public.create_event_invitation(gen_random_uuid(),
  (current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,'viewer',current_setting('stallrun_members.token_two'))::text,true);
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.other'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.other'),true);
set local role authenticated;
do $$ begin
  begin
    perform public.accept_event_invitation(current_setting('stallrun_members.token_two'),'Rollback guest');
    raise exception 'Force rollback after acceptance.' using errcode='22003';
  exception when numeric_value_out_of_range then null; end;
  if exists(select 1 from public.team_members where user_id=auth.uid()) then raise exception 'Acceptance failure retained membership.'; end if;
end; $$;
reset role;
do $$ begin
  if not exists(select 1 from private.event_invitations where id=(current_setting('stallrun_members.invite_two')::jsonb->>'invitationId')::uuid and status='pending') then raise exception 'Rolled-back acceptance consumed invitation.'; end if;
end; $$;

-- Revocation and expiry stop new acceptance; revoked team membership cannot rejoin.
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.owner'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.owner'),true);
set local role authenticated;
select public.revoke_event_invitation(gen_random_uuid(),(current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,
  (current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,(current_setting('stallrun_members.invite_two')::jsonb->>'invitationId')::uuid);
select set_config('stallrun_members.invite_three',public.create_event_invitation(gen_random_uuid(),
  (current_setting('stallrun_members.team')::jsonb->>'teamId')::uuid,(current_setting('stallrun_members.team')::jsonb->>'eventId')::uuid,'viewer',current_setting('stallrun_members.token_three'))::text,true);
reset role;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.revoked'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.revoked'),true);
set local role authenticated;
do $$ begin
  begin
    perform public.accept_event_invitation(current_setting('stallrun_members.token_three'),'Revoked guest');
    raise exception 'Expected revoked-team denial.';
  exception when insufficient_privilege then null; end;
end; $$;
reset role;
update private.event_invitations set expires_at=now()-interval '1 second' where id=(current_setting('stallrun_members.invite_three')::jsonb->>'invitationId')::uuid;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('stallrun_members.other'),'role','authenticated','is_anonymous',false)::text,true),
       set_config('request.jwt.claim.sub',current_setting('stallrun_members.other'),true);
set local role authenticated;
do $$ begin
  begin
    perform public.accept_event_invitation(current_setting('stallrun_members.token_two'),'Revoked invite guest');
    raise exception 'Expected revoked-invitation denial.';
  exception when insufficient_privilege or invalid_parameter_value then null; end;
  begin
    perform public.accept_event_invitation(current_setting('stallrun_members.token_three'),'Expired invite guest');
    raise exception 'Expected expired-invitation denial.';
  exception when insufficient_privilege or invalid_parameter_value then null; end;
end; $$;
reset role;
rollback;
select 'Passed hosted member whitelist, owner/admin/lead boundaries, single-use invitation and exact retry, SHA-256-only storage, role CAS, revocation, last-lead protection and atomic rollback. All fixtures rolled back. Auth claims were simulated; real Auth sessions and concurrent connections remain separate checks.' as verification;
