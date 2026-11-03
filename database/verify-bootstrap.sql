-- Hosted PostgreSQL verification. All fixture accounts and business rows roll back.
-- Run as the database administration connection after schema.sql and bootstrap.sql.
begin;

select set_config('stallrun_verify.user_a', gen_random_uuid()::text, true),
       set_config('stallrun_verify.user_b', gen_random_uuid()::text, true),
       set_config('stallrun_verify.operation', gen_random_uuid()::text, true);
insert into auth.users(id) values
  (current_setting('stallrun_verify.user_a')::uuid),
  (current_setting('stallrun_verify.user_b')::uuid);

do $$ begin
  if (select count(*) from pg_tables where schemaname='public' and rowsecurity) <> 18 then
    raise exception 'Expected 18 public tables with RLS.';
  end if;
  if has_function_privilege('anon','public.create_team_and_event(uuid,text,text,text)','EXECUTE')
     or has_table_privilege('authenticated','private.bootstrap_receipts','SELECT') then
    raise exception 'Unexpected anonymous function or private receipt access.';
  end if;
end; $$;

select set_config('request.jwt.claims', jsonb_build_object(
  'sub',current_setting('stallrun_verify.user_a'),'role','authenticated','is_anonymous',false)::text, true),
  set_config('request.jwt.claim.sub',current_setting('stallrun_verify.user_a'),true);
set local role authenticated;
select set_config('stallrun_verify.result_a', public.create_team_and_event(
  current_setting('stallrun_verify.operation')::uuid,'StallRun temporary check A','Temporary event A','Temporary A')::text,true);

do $$ declare repeated jsonb; begin
  repeated := public.create_team_and_event(current_setting('stallrun_verify.operation')::uuid,
    'StallRun temporary check A','Temporary event A','Temporary A');
  if repeated->>'duplicate' <> 'true'
    or repeated->>'eventId' <> current_setting('stallrun_verify.result_a')::jsonb->>'eventId' then
    raise exception 'Bootstrap retry did not return the same event.';
  end if;
  begin
    perform public.create_team_and_event(current_setting('stallrun_verify.operation')::uuid,'Changed name','Temporary event A','Temporary A');
    raise exception 'Expected changed-payload rejection.';
  exception when invalid_parameter_value then null; end;
  begin
    insert into public.teams(name,created_by) values ('Unauthorized direct write',auth.uid());
    raise exception 'Expected direct-write rejection.';
  exception when insufficient_privilege then null; end;
  if (select count(*) from public.teams) <> 1 or (select count(*) from public.events) <> 1 then
    raise exception 'First account could not read exactly its own created team and event.';
  end if;
end; $$;

reset role;
select set_config('request.jwt.claims', jsonb_build_object(
  'sub',current_setting('stallrun_verify.user_b'),'role','authenticated','is_anonymous',false)::text, true),
  set_config('request.jwt.claim.sub',current_setting('stallrun_verify.user_b'),true);
set local role authenticated;
select set_config('stallrun_verify.result_b', public.create_team_and_event(
  current_setting('stallrun_verify.operation')::uuid,'StallRun temporary check B','Temporary event B','Temporary B')::text,true);

do $$ begin
  if (select count(*) from public.teams) <> 1 or (select count(*) from public.events) <> 1
    or exists (select 1 from public.events where id=(current_setting('stallrun_verify.result_a')::jsonb->>'eventId')::uuid)
    or current_setting('stallrun_verify.result_a')::jsonb->>'eventId' = current_setting('stallrun_verify.result_b')::jsonb->>'eventId' then
    raise exception 'Cross-account isolation failed.';
  end if;
end; $$;

reset role;
update public.team_members set status='revoked'
  where team_id=(current_setting('stallrun_verify.result_a')::jsonb->>'teamId')::uuid
    and user_id=current_setting('stallrun_verify.user_a')::uuid;
select set_config('request.jwt.claims', jsonb_build_object(
  'sub',current_setting('stallrun_verify.user_a'),'role','authenticated','is_anonymous',false)::text, true),
  set_config('request.jwt.claim.sub',current_setting('stallrun_verify.user_a'),true);
set local role authenticated;

do $$ begin
  if exists (select 1 from public.teams) or exists (select 1 from public.events) then
    raise exception 'Revoked account retained access.';
  end if;
  begin
    perform public.create_team_and_event(current_setting('stallrun_verify.operation')::uuid,
      'StallRun temporary check A','Temporary event A','Temporary A');
    raise exception 'Expected revoked-membership replay rejection.';
  exception when insufficient_privilege then null; end;
end; $$;

reset role;
rollback;
select 'Passed hosted PostgreSQL RLS, atomic bootstrap, user-scoped retry, changed-payload rejection, direct-write rejection, cross-account isolation and revocation. All fixtures rolled back.' as verification;
