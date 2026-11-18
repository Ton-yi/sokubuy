-- Project the original whole-product requirement from immutable receipt members,
-- including members later superseded. Current customer rows or allocations can differ.
begin;

create or replace function private.field_booth_purchase_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  expense_known numeric; expense_count int; expense_unknown int; expense_rows jsonb;
  base jsonb:=private.field_shared_snapshot(p_team_id,p_event_id); tasks jsonb; pending_count int; pending_price int;
  pending_known numeric; updated_known numeric; remaining int; unknowns int;
begin
  select coalesce(jsonb_agg(case when r.id is null then task else task||jsonb_build_object('boothPurchase',jsonb_build_object(
    'id',r.id,'outcome',r.outcome,'note',r.note,'amountMinor',r.amount_minor,'amountSource',r.amount_source,'products',pending.products,'memberProductKey',m.product_key,'pendingAllocation',pending.n>0,'memberPendingAllocation',m.quantity is null,'unallocatedAmountMinor',pending.known,'unpricedProductCount',pending.unknown)||case when r.has_booth_expense then jsonb_build_object('boothExpenseMinor',r.amount_minor) else '{}'::jsonb end) end order by ord),'[]'::jsonb),
    count(*) filter(where r.id is not null and m.quantity is null) into tasks,pending_count
    from jsonb_array_elements(base->'tasks') with ordinality entries(task,ord)
    left join private.field_booth_purchase_members m on m.task_id=(task->>'taskId')::uuid and m.active
    left join private.field_booth_purchase_receipts r on r.id=m.receipt_id and private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),r.event_day)
      and (m.quantity is null or m.purchase_id=(task#>>'{purchase,id}')::uuid)
    left join lateral (
      select jsonb_agg(p || jsonb_build_object('requestedQuantity',members.requested) order by position) products,
        count(*) filter(where members.pending) n,
        coalesce(sum((p->>'amountMinor')::numeric) filter(where members.pending),0) known,
        count(*) filter(where members.pending and p->>'amountMinor' is null) unknown
      from jsonb_array_elements(r.products) with ordinality products(p,position)
      cross join lateral (
        select sum(x.requested) requested, bool_or(x.active and x.quantity is null) pending
        from private.field_booth_purchase_members x where x.receipt_id=r.id and x.product_key=p->>'key'
      ) members
    ) pending on true;
  select coalesce(sum((p->>'amountMinor')::numeric),0),count(*) filter(where p->>'amountMinor' is null) into pending_known,pending_price
    from private.field_booth_purchase_receipts r,jsonb_array_elements(r.products) p
    where (r.team_id,r.event_id)=(p_team_id,p_event_id) and private.can_operate_event_day(r.team_id,r.event_id,private.member_actor(),r.event_day)
      and exists(select 1 from private.field_booth_purchase_members m where m.receipt_id=r.id and m.active and m.quantity is null and m.product_key=p->>'key');
  select coalesce(sum(r.amount_minor),0),count(*),count(*) filter(where r.amount_minor is null),
    coalesce(jsonb_agg(jsonb_build_object('receiptId',r.id,'eventDay',r.event_day,'amountMinor',r.amount_minor) order by r.id),'[]'::jsonb)
    into expense_known,expense_count,expense_unknown,expense_rows
    from private.field_booth_purchase_receipts r where r.has_booth_expense and (r.team_id,r.event_id)=(p_team_id,p_event_id)
      and private.can_operate_event_day(r.team_id,r.event_id,private.member_actor(),r.event_day)
      and exists(select 1 from private.field_booth_purchase_members m where m.receipt_id=r.id and m.active);
  updated_known:=(base->>'knownTotalMinor')::numeric+pending_known+expense_known;
  remaining:=(base->>'remainingCount')::int-pending_count;
  unknowns:=(base->>'pendingPriceCount')::int+pending_price+expense_unknown;
  return base||jsonb_build_object('tasks',tasks,'boothExpenses',expense_rows,'knownTotalMinor',case when updated_known<=9007199254740991 then updated_known end,
    'remainingCount',remaining,'pendingPriceCount',unknowns,'totalMinor',case when pending_count=0 and expense_count=0 then base->'totalMinor'
      when remaining=0 and unknowns=0 and updated_known<=9007199254740991 then to_jsonb(updated_known) end);
end $$;

create or replace function private.field_reconciliation_report(p_team_id uuid,p_event_id uuid,p_event_day date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); base jsonb:=private.field_reconciliation_request_report(p_team_id,p_event_id,p_event_day); merchandise jsonb; expenses jsonb;
begin
  select coalesce(jsonb_agg(case when r.id is null then line else line||jsonb_build_object('boothPricing',jsonb_build_object(
      'receiptId',r.id,'amountSource',r.amount_source,'productKey',m.product_key,'productRequestedQuantity',members.requested,
      'pendingRequestCount',case when m.quantity is null then members.pending else 0 end,'receiptAmountMinor',r.amount_minor,'productQuantity',p->'quantity',
      'productAmountMinor',p->'amountMinor','pendingAllocation',m.quantity is null,
      'referenceUnitPriceMinor',(p->>'key')::jsonb->1)||case when r.amount_source is not null then
        jsonb_build_object('actualUnitPriceMinor',p->'actualUnitPriceMinor') else '{}'::jsonb end) end order by ord),'[]'::jsonb) into merchandise
    from jsonb_array_elements(base->'lines') with ordinality entries(line,ord)
    left join private.field_booth_purchase_members m on m.task_id=(line->>'taskId')::uuid and m.active
      and (m.quantity is null or m.purchase_id=(line->>'purchaseId')::uuid)
    left join private.field_booth_purchase_receipts r on r.id=m.receipt_id and private.can_operate_event_day(r.team_id,r.event_id,actor,r.event_day)
    left join lateral (
      select sum(other.requested) requested, count(*) filter(where other.active and other.quantity is null) pending
      from private.field_booth_purchase_members other where other.receipt_id=r.id and other.product_key=m.product_key
    ) members on true
    left join lateral(select product from jsonb_array_elements(r.products) product where product->>'key'=m.product_key) item(p) on true;
  select coalesce(jsonb_agg(jsonb_build_object('requestId',r.id,'taskId',r.id,'boothExpenseId',r.id,'boothId',r.booth_group_id,'boothCode',r.booth_code,
    'eventDay',r.event_day,'dayNumber',case when r.event_day is not null then (select count(*) from public.event_days d
      where (d.team_id,d.event_id)=(r.team_id,r.event_id) and d.day<=r.event_day) end,
    'venueName',v.name,'hallName',h.name,'itemName','摊位费用','unitLabel','笔','quantityRequested',0,'referencePriceMinor',0,'plannedMinor','0',
    'actualMinor',a.amount::text,'correctionMinor',a.amount::text,'unitPriceMinor',a.amount,'quantity',1,'resultStatus','purchased',
    'customerName',null,'customerRef',null,'customerSource',null,'purchaseId',r.id,'buyerId',r.actor_id,'buyerName',buyer.display_name,'boughtAt',r.created_at,
    'recorderId',confirmed.actor_id,'recorderName',recorder.display_name,'reconciledAt',confirmed.created_at,'reviewRevision',head.revision::text,
    'originalReceiptAmountMinor',r.amount_minor,'note',coalesce(confirmed.note,r.note),'proposal',case when head.action='propose' then jsonb_build_object(
      'quantity',1,'unitPriceMinor',head.amount_minor,'amountMinor',head.amount_minor::text,'resultStatus','purchased','note',head.note,
      'actorName',proposer.display_name,'proposedAt',head.created_at) end) order by r.event_day,r.created_at,r.id),'[]'::jsonb) into expenses
    from private.field_booth_purchase_receipts r join public.halls h on (h.team_id,h.id)=(r.team_id,r.hall_id)
    join public.venues v on (v.team_id,v.id)=(r.team_id,h.venue_id) join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,r.actor_id)
    left join lateral(select x.* from private.field_booth_expense_reviews x where x.receipt_id=r.id order by revision desc limit 1) head on true
    left join lateral(select x.* from private.field_booth_expense_reviews x where x.receipt_id=r.id and x.action='confirm' order by revision desc limit 1) confirmed on true
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    cross join lateral(select case when confirmed.revision is not null then confirmed.amount_minor else r.amount_minor end amount) a
    where r.has_booth_expense and (r.team_id,r.event_id)=(p_team_id,p_event_id) and private.can_operate_event_day(r.team_id,r.event_id,actor,r.event_day)
      and (p_event_day is null or r.event_day=p_event_day) and exists(select 1 from private.field_booth_purchase_members m where m.receipt_id=r.id and m.active);
  return base||jsonb_build_object('lines',merchandise||expenses);
end $$;

commit;
