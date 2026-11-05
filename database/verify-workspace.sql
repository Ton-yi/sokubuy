-- Hosted PostgreSQL verification after bootstrap.sql and workspace.sql.
-- Run as the database administration connection. Every fixture rolls back.
begin;

select set_config('stallrun_workspace.owner', gen_random_uuid()::text, true),
       set_config('stallrun_workspace.admin', gen_random_uuid()::text, true),
       set_config('stallrun_workspace.member', gen_random_uuid()::text, true),
       set_config('stallrun_workspace.other', gen_random_uuid()::text, true),
       set_config('stallrun_workspace.operation', gen_random_uuid()::text, true),
       set_config('stallrun_workspace.rollback_operation', gen_random_uuid()::text, true);
insert into auth.users(id) values
  (current_setting('stallrun_workspace.owner')::uuid),
  (current_setting('stallrun_workspace.admin')::uuid),
  (current_setting('stallrun_workspace.member')::uuid),
  (current_setting('stallrun_workspace.other')::uuid);

do $$ begin
  if has_function_privilege('anon','public.create_team_event(uuid,uuid,text)','EXECUTE')
    or has_table_privilege('authenticated','private.event_creation_receipts','SELECT,INSERT,UPDATE,DELETE')
    or not (select rowsecurity from pg_tables where schemaname='private' and tablename='event_creation_receipts') then
    raise exception 'Unexpected event-creation grants or missing receipt RLS.';
  end if;
end; $$;

select set_config('request.jwt.claims', jsonb_build_object(
  'sub',current_setting('stallrun_workspace.owner'),'role','authenticated','is_anonymous',false)::text, true),
  set_config('request.jwt.claim.sub',current_setting('stallrun_workspace.owner'),true);
set local role authenticated;
select set_config('stallrun_workspace.team_a', public.create_team_and_event(
  gen_random_uuid(),'StallRun temporary workspace A','Temporary initial A','Temporary owner')::text,true);
select set_config('stallrun_workspace.result_owner', public.create_team_event(
  current_setting('stallrun_workspace.operation')::uuid,
  (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'  Temporary next event  ')::text,true);

do $$ declare repeated jsonb; before_count bigint; begin
  repeated := public.create_team_event(current_setting('stallrun_workspace.operation')::uuid,
    (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'  Temporary next event  ');
  if repeated->>'duplicate' <> 'true'
    or repeated->>'eventId' <> current_setting('stallrun_workspace.result_owner')::jsonb->>'eventId' then
    raise exception 'Event retry did not return the same ID.';
  end if;
  if not exists (select 1 from public.events
    where id=(repeated->>'eventId')::uuid and name='Temporary next event' and status='draft')
    or not exists (select 1 from public.event_members
      where event_id=(repeated->>'eventId')::uuid and user_id=auth.uid() and role='lead' and status='active') then
    raise exception 'Missing event or own lead membership.';
  end if;
  begin
    perform public.create_team_event(current_setting('stallrun_workspace.operation')::uuid,
      (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'Changed');
    raise exception 'Expected changed-payload rejection.';
  exception when invalid_parameter_value then null; end;
  begin
    insert into public.events(team_id,name)
      values ((current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'Direct');
    raise exception 'Expected direct-write rejection.';
  exception when insufficient_privilege then null; end;
  select count(*) into before_count from public.events;
  begin
    perform public.create_team_event(current_setting('stallrun_workspace.rollback_operation')::uuid,
      (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'Must roll back');
    raise exception 'Force subtransaction rollback after command.' using errcode='22003';
  exception when numeric_value_out_of_range then null; end;
  if (select count(*) from public.events) <> before_count then
    raise exception 'Failed transaction retained a created event.';
  end if;
end; $$;

reset role;
insert into public.team_members(team_id,user_id,role,display_name) values
  ((current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,current_setting('stallrun_workspace.admin')::uuid,'admin','Temporary admin'),
  ((current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,current_setting('stallrun_workspace.member')::uuid,'member','Temporary member');
do $$ begin
  if exists (select 1 from private.event_creation_receipts
    where user_id=current_setting('stallrun_workspace.owner')::uuid
      and operation_id=current_setting('stallrun_workspace.rollback_operation')::uuid) then
    raise exception 'Failed transaction retained a receipt.';
  end if;
end; $$;

select set_config('request.jwt.claims', jsonb_build_object(
  'sub',current_setting('stallrun_workspace.admin'),'role','authenticated','is_anonymous',false)::text, true),
  set_config('request.jwt.claim.sub',current_setting('stallrun_workspace.admin'),true);
set local role authenticated;
select set_config('stallrun_workspace.result_admin', public.create_team_event(
  current_setting('stallrun_workspace.operation')::uuid,
  (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'  Temporary next event  ')::text,true);
do $$ begin
  if current_setting('stallrun_workspace.result_admin')::jsonb->>'duplicate' <> 'false'
    or current_setting('stallrun_workspace.result_admin')::jsonb->>'eventId'
      = current_setting('stallrun_workspace.result_owner')::jsonb->>'eventId' then
    raise exception 'Admin create or account-scoped operation ID failed.';
  end if;
end; $$;

reset role;
select set_config('request.jwt.claims', jsonb_build_object(
  'sub',current_setting('stallrun_workspace.member'),'role','authenticated','is_anonymous',false)::text, true),
  set_config('request.jwt.claim.sub',current_setting('stallrun_workspace.member'),true);
set local role authenticated;
do $$ begin
  begin
    perform public.create_team_event(gen_random_uuid(),
      (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'Denied member event');
    raise exception 'Expected ordinary-member rejection.';
  exception when insufficient_privilege then null; end;
end; $$;

reset role;
select set_config('request.jwt.claims', jsonb_build_object(
  'sub',current_setting('stallrun_workspace.other'),'role','authenticated','is_anonymous',false)::text, true),
  set_config('request.jwt.claim.sub',current_setting('stallrun_workspace.other'),true);
set local role authenticated;
select set_config('stallrun_workspace.team_b', public.create_team_and_event(
  gen_random_uuid(),'StallRun temporary workspace B','Temporary initial B','Temporary other owner')::text,true);
do $$ begin
  if exists (select 1 from public.events
    where team_id=(current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid) then
    raise exception 'Another team owner could read Team A events.';
  end if;
  begin
    perform public.create_team_event(gen_random_uuid(),
      (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'Denied cross-team event');
    raise exception 'Expected cross-team rejection.';
  exception when insufficient_privilege then null; end;
end; $$;

reset role;
update public.team_members set status='revoked'
  where team_id=(current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid
    and user_id=current_setting('stallrun_workspace.owner')::uuid;
select set_config('request.jwt.claims', jsonb_build_object(
  'sub',current_setting('stallrun_workspace.owner'),'role','authenticated','is_anonymous',false)::text, true),
  set_config('request.jwt.claim.sub',current_setting('stallrun_workspace.owner'),true);
set local role authenticated;
do $$ begin
  if exists (select 1 from public.events) then
    raise exception 'Revoked account retained event access.';
  end if;
  begin
    perform public.create_team_event(current_setting('stallrun_workspace.operation')::uuid,
      (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'  Temporary next event  ');
    raise exception 'Expected revoked-membership replay rejection.';
  exception when insufficient_privilege then null; end;
  begin
    perform public.create_team_event(gen_random_uuid(),
      (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'Denied revoked event');
    raise exception 'Expected revoked-account create rejection.';
  exception when insufficient_privilege then null; end;
end; $$;

reset role;
update public.team_members set status='active'
  where team_id=(current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid
    and user_id=current_setting('stallrun_workspace.owner')::uuid;
update public.event_members set status='revoked'
  where event_id=(current_setting('stallrun_workspace.result_owner')::jsonb->>'eventId')::uuid
    and user_id=current_setting('stallrun_workspace.owner')::uuid;
set local role authenticated;
do $$ begin
  begin
    perform public.create_team_event(current_setting('stallrun_workspace.operation')::uuid,
      (current_setting('stallrun_workspace.team_a')::jsonb->>'teamId')::uuid,'  Temporary next event  ');
    raise exception 'Expected revoked-event replay rejection.';
  exception when insufficient_privilege then null; end;
end; $$;

reset role;
do $$ begin
  if (select count(*) from private.event_creation_receipts
    where user_id in (current_setting('stallrun_workspace.owner')::uuid,current_setting('stallrun_workspace.admin')::uuid)) <> 2 then
    raise exception 'Unexpected creation receipt count.';
  end if;
end; $$;
rollback;
select 'Passed hosted workspace owner/admin create, exact retry, payload rejection, direct-write denial, transaction rollback, cross-team isolation and revocation. All fixtures rolled back. Auth claims were simulated; this is not a real Auth-session or concurrent-connection test.' as verification;
