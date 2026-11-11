-- Activity-day ledger review. Purchase observations and historical settlement snapshots stay immutable.
begin;

create table private.field_reconciliation_entries (
  team_id uuid not null,
  event_id uuid not null,
  revision bigint not null check (revision > 0),
  previous_revision bigint,
  task_id uuid not null,
  source_request_id uuid not null,
  purchase_record_id uuid not null,
  action text not null check (action in ('propose','confirm')),
  quantity integer not null check (quantity between 0 and 1000000),
  unit_price_minor bigint check (unit_price_minor between 0 and 9007199254740991),
  amount_minor bigint generated always as (case when quantity=0 then 0
    when unit_price_minor is null then null else quantity::bigint * unit_price_minor end) stored
    check (amount_minor between 0 and 9007199254740991),
  result_status text not null check (result_status in ('purchased','partial','unavailable','cancelled')),
  note text not null check (length(note)<=2000),
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (team_id,event_id,revision),
  foreign key (team_id,event_id,previous_revision) references private.field_reconciliation_entries(team_id,event_id,revision),
  foreign key (team_id,event_id,task_id,source_request_id) references public.booth_tasks(team_id,event_id,id,source_request_id),
  foreign key (team_id,event_id,purchase_record_id,source_request_id) references public.purchase_records(team_id,event_id,id,source_request_id),
  foreign key (team_id,actor_id) references public.team_members(team_id,user_id),
  check (previous_revision is null or previous_revision<revision),
  check ((result_status in ('unavailable','cancelled') and quantity=0)
    or (result_status in ('purchased','partial') and quantity>0))
);
create index field_reconciliation_latest on private.field_reconciliation_entries
  (team_id,event_id,task_id,purchase_record_id,revision desc);
create index field_reconciliation_confirmed on private.field_reconciliation_entries
  (team_id,event_id,task_id,purchase_record_id,revision desc) where action='confirm';
alter table private.field_reconciliation_entries enable row level security;
revoke all on private.field_reconciliation_entries from public,anon,authenticated;
create trigger field_reconciliation_immutable before update or delete on private.field_reconciliation_entries
  for each row execute function private.reject_mutation();

create function private.field_reconciliation_report(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_lines jsonb;
begin
  if (v_full is not true and private.has_day_event_access(p_team_id,p_event_id,v_user) is not true)
    or (p_event_day is not null and private.can_operate_event_day(p_team_id,p_event_id,v_user,p_event_day) is not true) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);

  with day_numbers as materialized (
    select d.day,row_number() over (order by d.day)::integer as day_number,
      v_full or private.can_operate_event_day(p_team_id,p_event_id,v_user,d.day) as can_read
      from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
  ), ledger_lines as (
    select r.id,t.id task_id,b.id booth_id,m.event_day,d.day_number,v.name venue,h.name hall,
      coalesce(b.normalized_booth_code,r.requested_booth_code) booth_code,
      r.item_name,r.unit_label,r.quantity_requested,r.max_unit_price_minor,
      case when r.quantity_requested=0 then 0 else r.quantity_requested::numeric*r.max_unit_price_minor end planned,
      c.display_name customer_name,c.customer_ref,c.source_system,p.id purchase_id,head.revision review_revision,
      coalesce(root.recorded_by,p.recorded_by) buyer_id,buyer.display_name buyer_name,
      coalesce(root.recorded_at,p.recorded_at) bought_at,
      confirmed.actor_id recorder_id,recorder.display_name recorder_name,confirmed.created_at reconciled_at,
      coalesce(confirmed.quantity,p.quantity) quantity,
      case when confirmed.revision is not null then confirmed.unit_price_minor else p.unit_price_minor end unit_price,
      case when confirmed.revision is not null then confirmed.amount_minor else p.amount_minor end actual,
      coalesce(confirmed.result_status,p.result_status) result_status,coalesce(confirmed.note,p.note) note,
      case when head.action='propose' then jsonb_build_object(
        'quantity',head.quantity,'unitPriceMinor',head.unit_price_minor,'amountMinor',head.amount_minor::text,
        'resultStatus',head.result_status,'note',head.note,'actorName',proposer.display_name,
        'proposedAt',head.created_at) end proposal
    from public.source_requests r
    left join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join day_numbers d on d.day=m.event_day
    left join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
    left join public.purchase_records root on (root.team_id,root.event_id,root.source_request_id)=(r.team_id,r.event_id,r.id)
      and root.supersedes_record_id is null
    left join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,coalesce(root.recorded_by,p.recorded_by))
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
      order by x.revision desc limit 1
    ) head on true
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
        and x.action='confirm'
      order by x.revision desc limit 1
    ) confirmed on true
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    where (r.team_id,r.event_id)=(p_team_id,p_event_id)
      and (p_event_day is null or m.event_day=p_event_day)
      and (v_full or d.can_read)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'requestId',l.id,'taskId',l.task_id,'boothId',l.booth_id,'boothCode',l.booth_code,
    'eventDay',l.event_day,'dayNumber',l.day_number,'venueName',l.venue,'hallName',l.hall,
    'itemName',l.item_name,'unitLabel',l.unit_label,'quantityRequested',l.quantity_requested,
    'referencePriceMinor',l.max_unit_price_minor,'plannedMinor',l.planned::text,
    'actualMinor',l.actual::text,'correctionMinor',(l.actual-l.planned)::text,
    'quantity',l.quantity,'unitPriceMinor',l.unit_price,'resultStatus',l.result_status,'note',l.note,
    'customerName',l.customer_name,'customerRef',l.customer_ref,'customerSource',l.source_system,
    'purchaseId',l.purchase_id,'buyerId',l.buyer_id,'buyerName',l.buyer_name,'boughtAt',l.bought_at,
    'recorderId',l.recorder_id,'recorderName',l.recorder_name,'reconciledAt',l.reconciled_at,
    'reviewRevision',l.review_revision::text,'proposal',l.proposal
  ) order by l.event_day,l.venue,l.hall,l.booth_code,l.booth_id,l.item_name,l.id),'[]'::jsonb)
  into v_lines from ledger_lines l;
  return jsonb_build_object('eventName',v_event.name,'revision',v_event.last_revision::text,'lines',v_lines);
end;
$$;

create function private.field_reconciliation_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_action text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_task public.booth_tasks%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_head private.field_reconciliation_entries%rowtype;
  v_event_day date;
  v_requested integer;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_action is null or v_action not in ('propose','confirm')
    or jsonb_typeof(p_command->'taskId') is distinct from 'string'
    or jsonb_typeof(p_command->'purchaseId') is distinct from 'string'
    or not (p_command ? 'reviewRevision') or jsonb_typeof(p_command->'reviewRevision') not in ('string','null')
    or coalesce(p_command->>'reviewRevision','1') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'Invalid reconciliation operation.' using errcode='22023';
  end if;
  if private.has_full_event_access(p_team_id,p_event_id,v_user) is not true
    and private.has_day_event_access(p_team_id,p_event_id,v_user) is not true then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  select t.* into v_task from public.booth_tasks t
    where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_command->>'taskId')::uuid);
  v_event_day := private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id);
  if v_task.id is null or private.can_operate_event_day(p_team_id,p_event_id,v_user,v_event_day) is not true then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;

  v_command_type := 'field_reconciliation_'||v_action;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_existing.actor_id,v_existing.command_type,v_existing.payload_hash)<>(v_user,v_command_type,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;

  select p.* into v_purchase from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=v_task.id;
  if v_purchase.id is distinct from (p_command->>'purchaseId')::uuid then
    raise exception 'The purchase record changed. Review the latest ledger line.' using errcode='40001';
  end if;
  select x.* into v_head from private.field_reconciliation_entries x
    where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(p_team_id,p_event_id,v_task.id,v_purchase.id)
    order by x.revision desc limit 1;
  if v_head.revision::text is distinct from p_command->>'reviewRevision'
    or (v_action='confirm' and v_head.action='confirm') then
    raise exception 'The reconciliation changed. Review the latest ledger line.' using errcode='40001';
  end if;

  if v_action='propose' then
    v_quantity := private.field_integer(p_command->'quantity',0,1000000);
    if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
      raise exception 'Provide the unit price or an explicit null and the cancellation state.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      if v_price::numeric*v_quantity>9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode='22023';
      end if;
    end if;
    select r.quantity_requested into strict v_requested from public.source_requests r
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
    v_status := case when v_quantity=0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
      when v_quantity<v_requested then 'partial' else 'purchased' end;
    v_note := private.demand_text(p_command->'note',0,2000,'reconciliation note');
  elsif v_head.action='propose' then
    v_quantity := v_head.quantity;
    v_price := v_head.unit_price_minor;
    v_status := v_head.result_status;
    v_note := v_head.note;
  else
    v_quantity := v_purchase.quantity;
    v_price := v_purchase.unit_price_minor;
    v_status := v_purchase.result_status;
    v_note := v_purchase.note;
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,jsonb_build_array(jsonb_build_object(
      'entity','field_reconciliation','entityId',v_task.id,'eventDay',v_event_day,'action','upsert')))
    returning revision into v_revision;
  insert into private.field_reconciliation_entries(team_id,event_id,revision,previous_revision,task_id,source_request_id,
    purchase_record_id,action,quantity,unit_price_minor,result_status,note,actor_id)
    values(p_team_id,p_event_id,v_revision,v_head.revision,v_task.id,v_task.source_request_id,
      v_purchase.id,v_action,v_quantity,v_price,v_status,v_note,v_user);
  v_response := jsonb_build_object('revision',v_revision::text,'taskId',v_task.id);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_user,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create function public.field_reconciliation_report(p_team_id uuid,p_event_id uuid,p_event_day date default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_reconciliation_report(p_team_id,p_event_id,p_event_day);
$$;

create function public.field_reconciliation_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.field_reconciliation_command(p_team_id,p_event_id,p_operation_id,p_command);
$$;

revoke all on function private.field_reconciliation_report(uuid,uuid,date),public.field_reconciliation_report(uuid,uuid,date),
  private.field_reconciliation_command(uuid,uuid,uuid,jsonb),public.field_reconciliation_command(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated;
grant execute on function private.field_reconciliation_report(uuid,uuid,date),public.field_reconciliation_report(uuid,uuid,date),
  private.field_reconciliation_command(uuid,uuid,uuid,jsonb),public.field_reconciliation_command(uuid,uuid,uuid,jsonb)
  to authenticated;
notify pgrst,'reload schema';
commit;
