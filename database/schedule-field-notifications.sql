-- Hosted StallRun staging bootstrap. Apply after deploying stallrun-field-push.
-- The SQL-only cron job creates a Vault credential in the database and never
-- emits it to the caller, stores it in cron.job, or includes it in responses.
begin;
create extension if not exists pg_net;
create extension if not exists pg_cron;
revoke select on net.http_request_queue from public,anon,authenticated;

do $$
begin
  if not exists(select 1 from vault.secrets where name='stallrun_field_push_worker') then
    perform vault.create_secret(encode(sha256(convert_to(gen_random_uuid()::text||gen_random_uuid()::text,'UTF8')),'hex'),
      'stallrun_field_push_worker');
  end if;
end;
$$;

create or replace function private.kick_field_push()
returns bigint language plpgsql volatile security invoker set search_path='' as $$
declare v_token text;
begin
  if exists(select 1 from private.field_push_config) and (
    not exists(select 1 from private.field_push_subscriptions) or not exists(
      select 1 from private.field_push_candidates() c
      left join private.field_push_deliveries d using(subscription_id,kind,team_id,event_id,subject_id,occurrence)
      where d.id is null or (d.finished_at is null and coalesce(d.lease_until,d.retry_at)<=now())
    )
  ) then return null; end if;
  select decrypted_secret into strict v_token from vault.decrypted_secrets where name='stallrun_field_push_worker';
  return net.http_post(
    url:='https://muatxhjhpynhkpogkbog.supabase.co/functions/v1/stallrun-field-push',
    headers:=jsonb_build_object('Content-Type','application/json','x-stallrun-worker-token',v_token),
    body:='{}'::jsonb,timeout_milliseconds:=45000
  );
end;
$$;
revoke all on function private.kick_field_push() from public,anon,authenticated,service_role;
select cron.schedule('stallrun-field-push','20 seconds','select private.kick_field_push();');
select private.kick_field_push();
commit;
