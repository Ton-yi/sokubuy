-- Wave G2 follow-up: Atomic cross-device execution claim lease + receipt reconciliation for Copilot proposals.
-- Prevents two devices confirming the same cloud-synced proposal concurrently from issuing duplicate task writes,
-- and reconciles committed task_entry_add receipts if a response drops before proposal_status is saved.
begin;
set local lock_timeout = '5s';

alter table private.ai_copilot_messages
  add column if not exists execution_claim_token uuid null,
  add column if not exists execution_claimed_at timestamptz null,
  add column if not exists execution_team_id uuid null,
  add column if not exists execution_event_id uuid null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'private.ai_copilot_messages'::regclass
      and conname = 'ai_copilot_messages_execution_claim_pair_check'
  ) then
    alter table private.ai_copilot_messages
      add constraint ai_copilot_messages_execution_claim_pair_check
      check ((execution_claim_token is null) = (execution_claimed_at is null));
  end if;
end;
$$;

create or replace function private.ai_copilot_reconcile_receipt(
  p_msg private.ai_copilot_messages,
  p_actor uuid,
  p_team_id uuid default null,
  p_event_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_prop_team uuid := case when (p_msg.proposal->>'teamId') ~* '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then (p_msg.proposal->>'teamId')::uuid else null end;
  v_prop_event uuid := case when (p_msg.proposal->>'eventId') ~* '^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then (p_msg.proposal->>'eventId')::uuid else null end;
  v_receipt record;
  v_task_ids jsonb;
  v_result jsonb;
begin
  select r.team_id, r.event_id, r.response into v_receipt
  from public.operation_receipts r
  where r.op_id = p_msg.id
    and r.actor_id = p_actor
    and r.command_type = 'task_entry_add'
    and r.outcome = 'accepted'
    and (
      (p_msg.execution_team_id is not null and p_msg.execution_event_id is not null
        and (r.team_id, r.event_id) = (p_msg.execution_team_id, p_msg.execution_event_id))
      or (p_team_id is not null and p_event_id is not null
        and (r.team_id, r.event_id) = (p_team_id, p_event_id))
      or (v_prop_team is not null and v_prop_event is not null
        and (r.team_id, r.event_id) = (v_prop_team, v_prop_event))
    )
  limit 1;
  if not found then
    return null;
  end if;
  v_task_ids := case when jsonb_typeof(v_receipt.response->'taskIds') = 'array' then v_receipt.response->'taskIds' else '[]'::jsonb end;
  v_result := jsonb_build_object(
    'taskIds', v_task_ids,
    'eventId', v_receipt.event_id,
    'boothCode', coalesce(p_msg.proposal->>'boothCode', ''),
    'itemCount', jsonb_array_length(v_task_ids),
    'customerName', coalesce(p_msg.proposal->>'customerName', ''),
    'executedAt', v_now
  );
  update private.ai_copilot_messages
    set proposal_status = 'executed',
        executed_result = v_result,
        execution_claim_token = null,
        execution_claimed_at = null,
        execution_team_id = v_receipt.team_id,
        execution_event_id = v_receipt.event_id,
        updated_at = v_now
    where id = p_msg.id;
  update private.ai_copilot_threads
    set updated_at = v_now
    where id = p_msg.thread_id;
  return v_result;
end;
$$;

create or replace function public.ai_copilot_claim_proposal_execution(
  p_message_id uuid,
  p_claim_token uuid,
  p_lease_seconds integer default 90,
  p_team_id uuid default null,
  p_event_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_lease integer := greatest(15, least(coalesce(p_lease_seconds, 90), 300));
  v_now timestamptz := clock_timestamp();
  v_msg private.ai_copilot_messages%rowtype;
  v_reconciled jsonb;
begin
  if p_message_id is null or p_claim_token is null then
    raise exception 'Invalid proposal execution claim.' using errcode = '22023';
  end if;
  select * into v_msg from private.ai_copilot_messages
    where id = p_message_id and user_id = v_actor for update;
  if not found then
    raise exception 'Copilot message unavailable.' using errcode = '42501';
  end if;
  if v_msg.proposal is null then
    raise exception 'This message does not contain an executable proposal.' using errcode = '22023';
  end if;
  if v_msg.proposal_status <> 'pending' then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'already_resolved',
      'operationId', v_msg.id,
      'proposalStatus', v_msg.proposal_status,
      'executedResult', v_msg.executed_result
    );
  end if;
  v_reconciled := private.ai_copilot_reconcile_receipt(v_msg, v_actor, p_team_id, p_event_id);
  if v_reconciled is not null then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'already_resolved',
      'operationId', v_msg.id,
      'proposalStatus', 'executed',
      'executedResult', v_reconciled
    );
  end if;
  if v_msg.execution_claim_token is not null
    and v_msg.execution_claim_token <> p_claim_token
    and v_msg.execution_claimed_at > v_now - make_interval(secs => v_lease) then
    return jsonb_build_object(
      'claimed', false,
      'reason', 'in_progress',
      'operationId', v_msg.id,
      'proposalStatus', v_msg.proposal_status,
      'executedResult', null
    );
  end if;
  update private.ai_copilot_messages
    set execution_claim_token = p_claim_token,
        execution_claimed_at = v_now,
        execution_team_id = coalesce(p_team_id, execution_team_id),
        execution_event_id = coalesce(p_event_id, execution_event_id),
        updated_at = v_now
    where id = p_message_id;
  return jsonb_build_object(
    'claimed', true,
    'claimToken', p_claim_token,
    'operationId', v_msg.id,
    'proposalStatus', v_msg.proposal_status,
    'executedResult', null
  );
end;
$$;

create or replace function public.ai_copilot_release_proposal_claim(
  p_message_id uuid,
  p_claim_token uuid
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_msg private.ai_copilot_messages%rowtype;
  v_released boolean := false;
begin
  if p_message_id is null or p_claim_token is null then
    raise exception 'Invalid proposal claim release.' using errcode = '22023';
  end if;
  select * into v_msg from private.ai_copilot_messages
    where id = p_message_id and user_id = v_actor for update;
  if not found then
    raise exception 'Copilot message unavailable.' using errcode = '42501';
  end if;
  if v_msg.proposal_status = 'pending' and v_msg.execution_claim_token = p_claim_token then
    update private.ai_copilot_messages
      set execution_claim_token = null,
          execution_claimed_at = null,
          updated_at = clock_timestamp()
      where id = p_message_id;
    v_released := true;
  end if;
  return jsonb_build_object('released', v_released, 'proposalStatus', v_msg.proposal_status);
end;
$$;

create or replace function public.ai_copilot_update_proposal_status(
  p_message_id uuid,
  p_status text,
  p_executed_result jsonb default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_now timestamptz := clock_timestamp();
  v_msg private.ai_copilot_messages%rowtype;
  v_reconciled jsonb;
  v_result jsonb := case when p_executed_result is null or p_executed_result = 'null'::jsonb then null else p_executed_result end;
begin
  if p_message_id is null or p_status not in ('executed', 'dismissed') then
    raise exception 'Invalid proposal status update.' using errcode = '22023';
  end if;
  if v_result is not null and (jsonb_typeof(v_result) <> 'object' or octet_length(v_result::text) > 32768) then
    raise exception 'Invalid proposal execution result.' using errcode = '22023';
  end if;
  select * into v_msg from private.ai_copilot_messages
    where id = p_message_id and user_id = v_actor for update;
  if not found then
    raise exception 'Copilot message unavailable.' using errcode = '42501';
  end if;
  if v_msg.proposal is null then
    raise exception 'This message does not contain an executable proposal.' using errcode = '22023';
  end if;
  if v_msg.proposal_status <> 'pending' then
    raise exception 'This proposal has already been resolved.' using errcode = 'PT409';
  end if;
  if p_status = 'dismissed' then
    v_reconciled := private.ai_copilot_reconcile_receipt(v_msg, v_actor, null, null);
    if v_reconciled is not null then
      return jsonb_build_object(
        'id', v_msg.id,
        'threadId', v_msg.thread_id,
        'proposalStatus', 'executed',
        'executedResult', v_reconciled,
        'updatedAt', v_now
      );
    end if;
    if v_msg.execution_claim_token is not null
      and v_msg.execution_claimed_at > v_now - interval '90 seconds' then
      raise exception 'This proposal is currently being executed on another device.' using errcode = 'PT409';
    end if;
  end if;
  update private.ai_copilot_messages
    set proposal_status = p_status,
        executed_result = v_result,
        execution_claim_token = null,
        execution_claimed_at = null,
        updated_at = v_now
    where id = p_message_id
    returning * into v_msg;
  update private.ai_copilot_threads
    set updated_at = v_msg.updated_at
    where id = v_msg.thread_id;
  return jsonb_build_object(
    'id', v_msg.id,
    'threadId', v_msg.thread_id,
    'proposalStatus', v_msg.proposal_status,
    'executedResult', v_msg.executed_result,
    'updatedAt', v_msg.updated_at
  );
end;
$$;

revoke all on function
  private.ai_copilot_reconcile_receipt(private.ai_copilot_messages, uuid, uuid, uuid),
  public.ai_copilot_claim_proposal_execution(uuid, uuid, integer, uuid, uuid),
  public.ai_copilot_release_proposal_claim(uuid, uuid),
  public.ai_copilot_update_proposal_status(uuid, text, jsonb)
  from public, anon, authenticated, service_role;

grant execute on function
  public.ai_copilot_claim_proposal_execution(uuid, uuid, integer, uuid, uuid),
  public.ai_copilot_release_proposal_claim(uuid, uuid),
  public.ai_copilot_update_proposal_status(uuid, text, jsonb)
  to authenticated;

notify pgrst, 'reload schema';
commit;
