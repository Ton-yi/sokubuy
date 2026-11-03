-- Apply after database/schema.sql in an isolated StallRun database.
-- This is the authenticated bootstrap command only. It does not grant browser
-- roles direct business-table writes or expose the private schema to Data API.
begin;

create table private.bootstrap_receipts (
  user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  team_id uuid not null,
  event_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id,operation_id),
  foreign key (team_id,event_id) references public.events(team_id,id)
);
alter table private.bootstrap_receipts enable row level security;
revoke all on table private.bootstrap_receipts from public, anon, authenticated;
create policy bootstrap_receipts_deny_clients on private.bootstrap_receipts
  for all to anon, authenticated using (false) with check (false);

-- Creating the first owner requires a narrow privileged boundary, because the
-- caller cannot yet pass the existing team-membership RLS policy. The identity
-- comes only from the verified request JWT, never from function arguments.
create function private.bootstrap_team_and_event(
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
        and em.event_id=v_receipt.event_id and em.status='active' and em.role='lead'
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

create function public.create_team_and_event(
  p_operation_id uuid,
  p_team_name text,
  p_event_name text,
  p_display_name text
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.bootstrap_team_and_event(p_operation_id,p_team_name,p_event_name,p_display_name);
$$;

revoke all on function private.bootstrap_team_and_event(uuid,text,text,text) from public, anon, authenticated;
revoke all on function public.create_team_and_event(uuid,text,text,text) from public, anon, authenticated;
grant execute on function private.bootstrap_team_and_event(uuid,text,text,text) to authenticated;
grant execute on function public.create_team_and_event(uuid,text,text,text) to authenticated;

comment on table private.bootstrap_receipts is 'Immutable bootstrap idempotency receipts, scoped to the authenticated user. Not exposed through Data API.';
comment on function public.create_team_and_event(uuid,text,text,text) is 'Atomically creates a team, owner membership, first event and lead membership. Retry with the same operation UUID and exact arguments.';
comment on function private.bootstrap_team_and_event(uuid,text,text,text) is 'Narrow SECURITY DEFINER bootstrap boundary. Verifies the permanent account and receipt ownership, pins search_path, and grants no direct table writes.';
commit;
