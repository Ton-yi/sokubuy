-- Serialize proposal execution, dismissal, recovery and archiving with the actual task write.
begin;
set local lock_timeout = '5s';

-- The acquiring device chooses the lease. Later callers cannot shorten an existing lease.
alter table private.ai_copilot_messages
  add column execution_lease_seconds integer not null default 90 check (execution_lease_seconds between 15 and 300);

-- Both newly committed entries and old interrupted confirmations use the actual accepted
-- task IDs, in receipt order. Never substitute the original, possibly unedited proposal.
create or replace function private.ai_copilot_reconcile_receipt(
  p_msg private.ai_copilot_messages, p_actor uuid, p_team_id uuid default null, p_event_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uuid_pattern constant text := '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$';
  v_proposed_team uuid := case when p_msg.proposal->>'teamId' ~* v_uuid_pattern then (p_msg.proposal->>'teamId')::uuid end;
  v_proposed_event uuid := case when p_msg.proposal->>'eventId' ~* v_uuid_pattern then (p_msg.proposal->>'eventId')::uuid end;
  v_receipt public.operation_receipts%rowtype;
  v_task_ids jsonb;
  v_items jsonb;
  v_booth text;
  v_customer text;
  v_result jsonb;
  v_now timestamptz := clock_timestamp();
begin
  select r.* into v_receipt from public.operation_receipts r
  where r.op_id = p_msg.id and r.actor_id = p_actor
    and r.command_type = 'task_entry_add' and r.outcome = 'accepted'
    and (
      (r.team_id,r.event_id) = (p_msg.execution_team_id,p_msg.execution_event_id)
      or (r.team_id,r.event_id) = (p_team_id,p_event_id)
      or (r.team_id,r.event_id) = (v_proposed_team,v_proposed_event)
    )
  order by r.completed_at limit 1;
  if not found then return null; end if;

  v_task_ids := case when jsonb_typeof(v_receipt.response->'taskIds') = 'array'
    then v_receipt.response->'taskIds' else '[]'::jsonb end;
  if private.can_manage_event(v_receipt.team_id,v_receipt.event_id) then
    select (array_agg(coalesce(private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,
              b.normalized_booth_code,b.unit_suffix),sr.requested_booth_code) order by line.pos))[1],
           (array_agg(c.display_name order by line.pos))[1],
           jsonb_agg(jsonb_build_object('itemName',sr.item_name,'quantity',sr.quantity_requested,
             'unitPriceMinor',sr.reference_unit_price_minor) order by line.pos)
      into v_booth,v_customer,v_items
      from jsonb_array_elements_text(v_task_ids) with ordinality line(id,pos)
      join public.booth_tasks t on (t.team_id,t.event_id,t.id) = (v_receipt.team_id,v_receipt.event_id,line.id::uuid)
      join public.source_requests sr on (sr.team_id,sr.event_id,sr.id) = (t.team_id,t.event_id,t.source_request_id)
      left join private.demand_customers c on (c.team_id,c.id) = (sr.team_id,sr.customer_id)
      left join private.task_joined_booths j on (j.team_id,j.event_id,j.id) = (sr.team_id,sr.event_id,sr.joined_booth_id)
      left join public.event_booths a on (a.team_id,a.event_id,a.id) = (j.team_id,j.event_id,j.booth_a_id)
      left join public.event_booths b on (b.team_id,b.event_id,b.id) = (j.team_id,j.event_id,j.booth_b_id);
  end if;
  v_result := jsonb_build_object(
    'taskIds',v_task_ids,'eventId',v_receipt.event_id,'executedAt',v_receipt.completed_at,
    'itemCount',jsonb_array_length(v_task_ids),'items',coalesce(v_items,'[]'::jsonb),
    'boothCode',coalesce(v_booth,''),'customerName',coalesce(v_customer,'')
  );
  update private.ai_copilot_messages
     set proposal_status = 'executed', executed_result = v_result, updated_at = v_now,
         execution_claim_token = null, execution_claimed_at = null,
         execution_team_id = v_receipt.team_id, execution_event_id = v_receipt.event_id
   where id = p_msg.id and user_id = p_actor and proposal_status = 'pending';
  if not found then raise exception 'Proposal already resolved.' using errcode = 'PT409'; end if;
  update private.ai_copilot_threads set updated_at = v_now where id = p_msg.thread_id;
  return v_result;
end $$;

-- Always lock messages before their thread. Multi-card writes take all message locks first.
create function private.ai_copilot_lock_message(p_message_id uuid,p_actor uuid)
returns private.ai_copilot_messages language plpgsql volatile security definer set search_path = '' as $$
declare
  v_msg private.ai_copilot_messages%rowtype;
begin
  select * into v_msg from private.ai_copilot_messages
  where id = p_message_id and user_id = p_actor for update;
  if not found then raise exception 'Copilot message unavailable.' using errcode = '42501'; end if;
  perform 1 from private.ai_copilot_threads
    where id = v_msg.thread_id and user_id = p_actor and archived_at is null for update;
  if not found then raise exception 'Copilot thread unavailable.' using errcode = '42501'; end if;
  if v_msg.role <> 'assistant' or v_msg.proposal is null then
    raise exception 'Message does not contain a proposal.' using errcode = '22023';
  end if;
  return v_msg;
end $$;

create or replace function public.ai_copilot_claim_proposal_execution(
  p_message_id uuid, p_claim_token uuid, p_lease_seconds integer default 90,
  p_team_id uuid default null, p_event_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_msg private.ai_copilot_messages%rowtype;
  v_result jsonb;
  v_now timestamptz;
begin
  if p_message_id is null or p_claim_token is null then
    raise exception 'Invalid proposal execution claim.' using errcode = '22023';
  end if;
  v_msg := private.ai_copilot_lock_message(p_message_id,v_actor);
  if v_msg.proposal_status = 'pending' then
    v_result := private.ai_copilot_reconcile_receipt(v_msg,v_actor,p_team_id,p_event_id);
  end if;
  if v_msg.proposal_status <> 'pending' or v_result is not null then
    return jsonb_build_object(
      'claimed',false,'reason','already_resolved','operationId',v_msg.id,
      'proposalStatus',case when v_result is not null then 'executed' else v_msg.proposal_status end,
      'executedResult',coalesce(v_result,v_msg.executed_result)
    );
  end if;
  v_now := clock_timestamp();
  if v_msg.execution_claim_token <> p_claim_token
    and v_msg.execution_claimed_at > v_now - make_interval(secs => v_msg.execution_lease_seconds) then
    return jsonb_build_object('claimed',false,'reason','in_progress','operationId',v_msg.id,
      'proposalStatus','pending','executedResult',null);
  end if;
  update private.ai_copilot_messages
     set execution_claim_token = p_claim_token, execution_claimed_at = v_now,
         execution_lease_seconds = greatest(15,least(coalesce(p_lease_seconds,90),300)),
         execution_team_id = coalesce(p_team_id,execution_team_id),
         execution_event_id = coalesce(p_event_id,execution_event_id), updated_at = v_now
   where id = p_message_id;
  return jsonb_build_object('claimed',true,'claimToken',p_claim_token,
    'operationId',v_msg.id,'proposalStatus','pending','executedResult',null);
end $$;

create or replace function public.ai_copilot_update_proposal_status(
  p_message_id uuid, p_status text, p_executed_result jsonb default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_msg private.ai_copilot_messages%rowtype;
  v_result jsonb := nullif(p_executed_result,'null'::jsonb);
  v_now timestamptz;
begin
  if p_message_id is null or p_status is null or p_status not in ('executed','dismissed') then
    raise exception 'Invalid proposal status update.' using errcode = '22023';
  end if;
  if v_result is not null and (jsonb_typeof(v_result) <> 'object' or octet_length(v_result::text) > 32768) then
    raise exception 'Invalid execution result.' using errcode = '22023';
  end if;
  v_msg := private.ai_copilot_lock_message(p_message_id,v_actor);
  if v_msg.proposal_status <> 'pending' then
    raise exception 'Proposal already resolved.' using errcode = 'PT409';
  end if;
  if private.ai_copilot_reconcile_receipt(v_msg,v_actor) is null then
    v_now := clock_timestamp();
    if p_status = 'dismissed' then
      if v_msg.execution_claimed_at > v_now - make_interval(secs => v_msg.execution_lease_seconds) then
        raise exception 'Proposal execution in progress.' using errcode = 'PT409';
      end if;
      v_result := null;
    elsif v_msg.source_message_id is not null or v_msg.execution_claim_token is null
      or v_msg.execution_claimed_at <= v_now - make_interval(secs => v_msg.execution_lease_seconds) then
      -- Only legacy unlinked proposals with a live lease accept a separate client status update.
      raise exception 'Missing proposal task receipt.' using errcode = 'PT409';
    end if;
    update private.ai_copilot_messages
       set proposal_status = p_status, executed_result = v_result, updated_at = v_now,
           execution_claim_token = null, execution_claimed_at = null
     where id = p_message_id returning * into v_msg;
    update private.ai_copilot_threads set updated_at = v_now where id = v_msg.thread_id;
  else
    select * into strict v_msg from private.ai_copilot_messages where id = p_message_id;
  end if;
  return jsonb_build_object('id',v_msg.id,'threadId',v_msg.thread_id,'proposalStatus',v_msg.proposal_status,
    'executedResult',v_msg.executed_result,'updatedAt',v_msg.updated_at);
end $$;

-- Preserve the task writer's existing permission checks, receipt hash and operation IDs.
-- The original public invoker delegates to private.task_entry_add. Both paths now use the guard.
alter function private.task_entry_add(uuid,uuid,uuid,jsonb) rename to task_entry_add_core;
revoke all on function private.task_entry_add_core(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;

create function private.task_entry_add(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_msg private.ai_copilot_messages%rowtype;
  v_meta jsonb := p_command->'copilot';
  v_receipt jsonb;
  v_result jsonb;
begin
  -- A different manager cannot consume an existing proposal's operation ID via the legacy RPC.
  if v_meta is null and not exists (
    select 1 from private.ai_copilot_messages where id = p_operation_id and proposal is not null
  ) then
    return private.task_entry_add_core(p_team_id,p_event_id,p_operation_id,p_command);
  end if;
  v_msg := private.ai_copilot_lock_message(p_operation_id,v_actor);
  if (v_msg.execution_team_id,v_msg.execution_event_id) is distinct from (p_team_id,p_event_id) then
    raise exception 'Proposal target changed.' using errcode = 'PT409';
  end if;
  -- Permit only exact replays. The original writer verifies actor, scope and payload hash.
  if v_msg.proposal_status = 'executed' and exists (
    select 1 from public.operation_receipts r
      where (r.team_id,r.event_id,r.op_id) = (p_team_id,p_event_id,p_operation_id)
        and r.actor_id = v_actor and r.command_type = 'task_entry_add' and r.outcome = 'accepted'
  ) then
    v_receipt := private.task_entry_add_core(p_team_id,p_event_id,p_operation_id,p_command-'copilot');
    return v_receipt || jsonb_build_object('executedResult',v_msg.executed_result);
  end if;
  if v_msg.proposal_status <> 'pending' or v_msg.execution_claim_token is null
    or v_msg.execution_claim_token::text is distinct from v_meta->>'claimToken'
    or v_msg.execution_claimed_at <= clock_timestamp() - make_interval(secs => v_msg.execution_lease_seconds) then
    raise exception 'Proposal claim is no longer valid.' using errcode = 'PT409';
  end if;
  if p_command ? 'customers' or jsonb_typeof(p_command->'items') is distinct from 'array'
    or jsonb_array_length(p_command->'items') not between 1 and 30 then
    raise exception 'A card must contain one customer and 1 to 30 items.' using errcode = '22023';
  end if;
  v_receipt := private.task_entry_add_core(p_team_id,p_event_id,p_operation_id,p_command-'copilot');
  v_result := private.ai_copilot_reconcile_receipt(v_msg,v_actor,p_team_id,p_event_id);
  if v_result is null or jsonb_array_length(v_result->'items') <> jsonb_array_length(v_receipt->'taskIds') then
    raise exception 'Could not reconcile proposal task receipt.' using errcode = 'PT409';
  end if;
  return v_receipt || jsonb_build_object('executedResult',v_result);
end $$;

create function public.ai_copilot_commit_batch(p_entries jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_source uuid;
  v_thread uuid;
  v_msg record;
  v_count integer := 0;
  v_entry jsonb;
  v_receipt jsonb;
  v_results jsonb := '{}'::jsonb;
begin
  if jsonb_typeof(p_entries) is distinct from 'array' or jsonb_array_length(p_entries) not between 2 and 8 then
    raise exception 'Expected 2 to 8 proposals.' using errcode = '22023';
  end if;
  for v_msg in
    select m.id,m.thread_id,m.source_message_id from private.ai_copilot_messages m
    where m.id in (select (entry->>'operationId')::uuid from jsonb_array_elements(p_entries) entry)
      and m.user_id = v_actor and m.role = 'assistant' and m.proposal is not null
    order by m.id for update
  loop
    v_source := coalesce(v_source,v_msg.source_message_id);
    v_thread := coalesce(v_thread,v_msg.thread_id);
    if v_source is null or (v_thread,v_source) is distinct from (v_msg.thread_id,v_msg.source_message_id) then
      raise exception 'Proposals must belong to the same request.' using errcode = '22023';
    end if;
    v_count := v_count + 1;
  end loop;
  if v_count <> jsonb_array_length(p_entries) then
    raise exception 'Invalid or duplicate proposal.' using errcode = '22023';
  end if;
  -- Acquire activity locks in the same order for concurrent batches. Return in caller order.
  for v_entry in select entry from jsonb_array_elements(p_entries) with ordinality batch(entry,pos)
    order by (entry->>'teamId')::uuid,(entry->>'eventId')::uuid,pos loop
    v_receipt := private.task_entry_add((v_entry->>'teamId')::uuid,(v_entry->>'eventId')::uuid,
      (v_entry->>'operationId')::uuid,v_entry->'command');
    v_results := v_results || jsonb_build_object(v_entry->>'operationId',v_receipt->'executedResult');
  end loop;
  return jsonb_build_object('results',(
    select jsonb_agg(jsonb_build_object('id',item->>'operationId','executedResult',v_results->(item->>'operationId')) order by pos)
      from jsonb_array_elements(p_entries) with ordinality entries(item,pos)
  ));
end $$;

revoke all on function
  private.ai_copilot_lock_message(uuid,uuid),
  private.ai_copilot_reconcile_receipt(private.ai_copilot_messages,uuid,uuid,uuid),
  private.task_entry_add(uuid,uuid,uuid,jsonb),
  public.ai_copilot_claim_proposal_execution(uuid,uuid,integer,uuid,uuid),
  public.ai_copilot_update_proposal_status(uuid,text,jsonb),
  public.ai_copilot_commit_batch(jsonb)
  from public,anon,authenticated,service_role;
grant execute on function
  private.task_entry_add(uuid,uuid,uuid,jsonb),
  public.ai_copilot_claim_proposal_execution(uuid,uuid,integer,uuid,uuid),
  public.ai_copilot_update_proposal_status(uuid,text,jsonb),
  public.ai_copilot_commit_batch(jsonb)
  to authenticated;

notify pgrst, 'reload schema';
commit;
