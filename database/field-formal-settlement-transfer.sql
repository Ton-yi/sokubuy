-- One reviewed transfer changes both ledgers and the working task in the same event transaction.
begin;

create table private.field_settlement_transfer_permissions (
  proposal_id uuid primary key references private.field_settlement_proposals(id),
  transaction_id bigint not null,
  actor_id uuid not null
);
alter table private.field_settlement_transfer_permissions enable row level security;
revoke all on table private.field_settlement_transfer_permissions from public,anon,authenticated;
create index field_settlement_transfer_targets on private.field_settlement_proposals(team_id,event_id,target_day,task_id)
  where kind='transfer';

create function private.field_settlement_transfer_authorized(t uuid,e uuid,task uuid,p_from date,p_to date)
returns boolean language sql volatile security definer set search_path='' as $$
  select exists(
    select 1 from private.field_settlement_transfer_permissions a
    join private.field_settlement_proposals p on p.id=a.proposal_id
    where (p.team_id,p.event_id,p.task_id)=(t,e,task)
      and p.day is not distinct from p_from and p.target_day=p_to
      and p.kind='transfer'
      and a.transaction_id=txid_current() and a.actor_id=(select auth.uid())
  );
$$;

create function private.field_settlement_pending_arrival(t uuid,e uuid,task uuid,d date)
returns boolean language sql stable security invoker set search_path='' as $$
  select d is not null and not exists(
    select 1 from private.field_settlement_versions v
    where (v.team_id,v.event_id,v.day)=(t,e,d)
  ) and exists(
    select 1 from private.field_settlement_proposals p
    join private.field_settlement_resolutions r on r.proposal_id=p.id
    where (p.team_id,p.event_id,p.task_id,p.target_day)=(t,e,task,d)
      and p.kind='transfer' and r.action='approve'
  );
$$;

create function private.field_settlement_transfer_adjustment(
  p_id uuid,p_task uuid,p_source date,p_target date,p_amount numeric,p_arrival boolean
) returns jsonb language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object(
    'taskId',p_task,'previousActualMinor',case when p_arrival then '0' else p_amount::text end,
    'nextActualMinor',case when p_arrival then p_amount::text else '0' end,
    'deltaMinor',(case when p_arrival then p_amount else -p_amount end)::text,
    'kind',case when p_arrival then 'transfer_in' else 'transfer_out' end,
    'sourceDay',p_source,'targetDay',p_target,'transferId',p_id
  );
$$;

create or replace function private.field_settlement_initial_adjustments(t uuid,e uuid,d date)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(private.field_settlement_transfer_adjustment(
    p.id,p.task_id,p.day,p.target_day,(p.previous_line->>'actualMinor')::numeric,true
  ) order by r.resolved_at,p.id),'[]'::jsonb)
  from private.field_settlement_proposals p
  join private.field_settlement_resolutions r on r.proposal_id=p.id
  where (p.team_id,p.event_id,p.target_day)=(t,e,d)
    and p.kind='transfer' and r.action='approve';
$$;

create or replace function private.propose_field_settlement_transfer(t uuid,e uuid,op uuid,actor uuid,command jsonb)
returns uuid language plpgsql volatile security invoker set search_path='' as $$
declare
  v_source date := (command->>'day')::date;
  v_target date;
  v_task uuid := (command->>'taskId')::uuid;
  v_base uuid := (command->>'baseVersionId')::uuid;
  v_from private.field_settlement_versions%rowtype;
  v_to private.field_settlement_versions%rowtype;
  v_line jsonb;
  v_next jsonb;
  v_booth text;
  v_reason text;
  v_name text;
begin
  if jsonb_typeof(command->'targetDay') is distinct from 'string'
    or command->>'targetDay' !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Choose a target activity day.' using errcode='22023';
  end if;
  v_target:=(command->>'targetDay')::date;
  if v_source is not distinct from v_target or not exists(
    select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(t,e,v_target)
  ) then
    raise exception 'Choose a different day of this activity.' using errcode='22023';
  end if;
  if private.can_operate_event_day(t,e,actor,v_source) is not true then
    raise exception 'The source activity day is unavailable.' using errcode='42501';
  end if;
  v_reason:=btrim(private.demand_text(command->'reason',1,1000,'transfer reason'));
  if v_reason='' then
    raise exception 'Explain the reason for the transfer.' using errcode='22023';
  end if;
  v_from:=private.field_settlement_head(t,e,v_source);
  if v_from.id is null or v_from.id is distinct from v_base then
    raise exception 'The source settlement version changed.' using errcode='40001';
  end if;
  select item into v_line from jsonb_array_elements(v_from.lines) item where item->>'taskId'=v_task::text;
  if v_line is null then
    raise exception 'The task is unavailable in the source settlement.' using errcode='40001';
  end if;
  if command ? 'boothCode' and command->'boothCode' <> 'null'::jsonb then
    v_booth:=translate(private.demand_location_key(private.demand_text(command->'boothCode',1,80,'booth code')),'－‐‑‒–—―−','--------');
    if v_booth='' or v_booth ~ '[[:cntrl:]]' then
      raise exception 'Enter a valid destination booth code.' using errcode='22023';
    end if;
  end if;
  v_to:=private.field_settlement_head(t,e,v_target);
  select m.display_name into strict v_name from public.team_members m where (m.team_id,m.user_id)=(t,actor);
  v_next:=v_line||jsonb_build_object('eventDay',v_target,'boothCode',coalesce(v_booth,v_line->>'boothCode'));
  insert into private.field_settlement_proposals(
    id,team_id,event_id,day,task_id,base_version_id,kind,reason,previous_line,next_line,target_day,target_version_id,created_by,created_by_name
  ) values (op,t,e,v_source,v_task,v_from.id,'transfer',v_reason,v_line,v_next,v_target,v_to.id,actor,v_name);
  return op;
end;
$$;

create or replace function private.approve_field_settlement_transfer(
  t uuid,e uuid,op uuid,actor uuid,p_proposal private.field_settlement_proposals
) returns uuid language plpgsql volatile security invoker set search_path='' as $$
declare
  v_from private.field_settlement_versions%rowtype;
  v_to private.field_settlement_versions%rowtype;
  v_task public.booth_tasks%rowtype;
  v_source_line jsonb;
  v_target_line jsonb;
  v_draft_line jsonb;
  v_source_lines jsonb;
  v_move jsonb;
  v_source_version uuid;
  v_amount numeric;
begin
  v_from:=private.field_settlement_head(t,e,p_proposal.day);
  v_to:=private.field_settlement_head(t,e,p_proposal.target_day);
  if v_from.id is null or v_from.id is distinct from p_proposal.base_version_id
    or v_to.id is distinct from p_proposal.target_version_id then
    raise exception 'A settlement version changed. Review the transfer again.' using errcode='40001';
  end if;
  select item into v_source_line from jsonb_array_elements(v_from.lines) item
  where item->>'taskId'=p_proposal.task_id::text;
  if v_source_line is null or v_source_line is distinct from p_proposal.previous_line
    or exists(select 1 from jsonb_array_elements(v_to.lines) item where item->>'taskId'=p_proposal.task_id::text) then
    raise exception 'The task is no longer available to transfer between these ledgers.' using errcode='40001';
  end if;
  select * into v_task from public.booth_tasks b
  where (b.team_id,b.event_id,b.id)=(t,e,p_proposal.task_id) and b.archived_at is null;
  if v_task.id is null or private.field_task_day(t,e,v_task.id) is distinct from p_proposal.day then
    raise exception 'The task no longer belongs to the source day.' using errcode='40001';
  end if;

  insert into private.field_settlement_transfer_permissions(proposal_id,transaction_id,actor_id)
  values(p_proposal.id,txid_current(),actor);
  v_move:=private.field_task_location_command(t,e,gen_random_uuid(),jsonb_build_object(
    'type','relocate','targetDay',p_proposal.target_day,'boothCode',p_proposal.next_line->>'boothCode',
    'items',jsonb_build_array(jsonb_build_object('taskId',v_task.id,'version',v_task.version::text))
  ));
  delete from private.field_settlement_transfer_permissions a where a.proposal_id=p_proposal.id;

  select item into v_draft_line
  from jsonb_array_elements(private.field_reconciliation_report(t,e,p_proposal.target_day)->'lines') item
  where item->>'taskId'=v_task.id::text;
  if v_draft_line is null or v_draft_line->>'purchaseId' is distinct from v_source_line->>'purchaseId' then
    raise exception 'The transferred purchase no longer matches the source settlement.' using errcode='40001';
  end if;
  v_target_line:=v_source_line||jsonb_build_object(
    'eventDay',v_draft_line->'eventDay','dayNumber',v_draft_line->'dayNumber',
    'boothId',v_draft_line->'boothId','boothCode',v_draft_line->'boothCode',
    'venueName',v_draft_line->'venueName','hallName',v_draft_line->'hallName'
  );
  v_amount:=(v_source_line->>'actualMinor')::numeric;

  if v_to.id is not null then
    perform private.write_field_settlement_version(t,e,p_proposal.target_day,'transfer',p_proposal.reason,actor,v_to.id,
      v_to.lines||jsonb_build_array(v_target_line),
      jsonb_build_array(private.field_settlement_transfer_adjustment(
        p_proposal.id,v_task.id,p_proposal.day,p_proposal.target_day,v_amount,true)));
  elsif row(v_source_line->>'quantity',v_source_line->>'unitPriceMinor',v_source_line->>'resultStatus',v_source_line->>'note')
    is distinct from row(v_draft_line->>'quantity',v_draft_line->>'unitPriceMinor',v_draft_line->>'resultStatus',v_draft_line->>'note') then
    -- Carry any formally corrected figures into the open day's ordinary ledger.
    insert into private.field_reconciliation_entries(
      team_id,event_id,revision,previous_revision,task_id,source_request_id,purchase_record_id,
      action,quantity,unit_price_minor,result_status,note,actor_id
    ) values (t,e,(v_move->>'revision')::bigint,(v_draft_line->>'reviewRevision')::bigint,v_task.id,v_task.source_request_id,
      (v_source_line->>'purchaseId')::uuid,'confirm',(v_source_line->>'quantity')::integer,
      (v_source_line->>'unitPriceMinor')::bigint,v_source_line->>'resultStatus',coalesce(v_source_line->>'note',''),actor);
  end if;

  select coalesce(jsonb_agg(item order by position),'[]'::jsonb) into v_source_lines
  from jsonb_array_elements(v_from.lines) with ordinality lines(item,position)
  where item->>'taskId' is distinct from v_task.id::text;
  v_source_version:=private.write_field_settlement_version(t,e,p_proposal.day,'transfer',p_proposal.reason,actor,v_from.id,
    v_source_lines,jsonb_build_array(private.field_settlement_transfer_adjustment(
      p_proposal.id,v_task.id,p_proposal.day,p_proposal.target_day,v_amount,false)));
  return v_source_version;
end;
$$;

revoke all on function private.field_settlement_transfer_authorized(uuid,uuid,uuid,date,date),
  private.field_settlement_pending_arrival(uuid,uuid,uuid,date),
  private.field_settlement_transfer_adjustment(uuid,uuid,date,date,numeric,boolean)
from public,anon,authenticated;

commit;
