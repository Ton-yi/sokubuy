-- Incremental M1 workspace command. Compatible with the deployed v0.1.3 baseline.
-- Apply after schema.sql and bootstrap.sql. Does not change purchase-price fields.
begin;

create table private.event_creation_receipts (
  user_id uuid not null references auth.users(id),
  operation_id uuid not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  team_id uuid not null,
  event_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id,operation_id),
  foreign key (team_id,user_id) references public.team_members(team_id,user_id),
  foreign key (team_id,event_id) references public.events(team_id,id)
);
create index event_creation_receipts_team_member on private.event_creation_receipts(team_id,user_id);
create index event_creation_receipts_event on private.event_creation_receipts(team_id,event_id);
alter table private.event_creation_receipts enable row level security;
revoke all on table private.event_creation_receipts from public, anon, authenticated;
create policy event_creation_receipts_deny_clients on private.event_creation_receipts
  for all to anon, authenticated using (false) with check (false);
create trigger event_creation_receipts_immutable before update or delete on private.event_creation_receipts
  for each row execute function private.reject_mutation();

-- Narrow command boundary: existing browser roles retain SELECT-only business
-- access. Authorization uses live membership rows, never user-editable metadata.
create function private.create_team_event(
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
        and em.user_id=v_user_id and em.status='active' and em.role='lead' for update;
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

create function public.create_team_event(
  p_operation_id uuid,
  p_team_id uuid,
  p_event_name text
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.create_team_event(p_operation_id,p_team_id,p_event_name);
$$;
revoke all on function private.create_team_event(uuid,uuid,text) from public, anon, authenticated;
revoke all on function public.create_team_event(uuid,uuid,text) from public, anon, authenticated;
grant execute on function private.create_team_event(uuid,uuid,text) to authenticated;
grant execute on function public.create_team_event(uuid,uuid,text) to authenticated;

comment on table private.event_creation_receipts is 'Immutable, account-scoped idempotency receipts for creating an event in an existing team. Not exposed through Data API.';
comment on function public.create_team_event(uuid,uuid,text) is 'Active owner/admin creates an event and their own lead membership atomically. Retry with the same operation UUID and exact input.';
comment on function private.create_team_event(uuid,uuid,text) is 'Private SECURITY DEFINER command boundary. Checks permanent account and current membership, locks authorization through commit, and grants no direct table writes.';
commit;
