begin;

-- Append-only versions of an activity day's confirmed ledger.

create table private.field_settlement_versions (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  event_id uuid not null,
  day date,
  version integer not null check (version>0),
  kind text not null check (kind in ('freeze','correction','transfer')),
  previous_id uuid references private.field_settlement_versions(id),
  reason text,
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid not null,
  created_by_name text not null,
  event_name text not null,
  lines jsonb not null check (jsonb_typeof(lines)='array'),
  adjustments jsonb not null check (jsonb_typeof(adjustments)='array'),
  planned_minor numeric,
  actual_minor numeric not null check (actual_minor>=0),
  correction_minor numeric,
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,event_id,day) references public.event_days(team_id,event_id,day),
  foreign key (team_id,created_by) references public.team_members(team_id,user_id),
  unique nulls not distinct (team_id,event_id,day,version),
  check ((version=1 and previous_id is null and kind='freeze') or
    (version>1 and previous_id is not null and kind in ('correction','transfer'))),
  check (planned_minor is null or planned_minor>=0)
);

create table private.field_settlement_proposals (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null,
  event_id uuid not null,
  day date,
  task_id uuid not null,
  base_version_id uuid not null references private.field_settlement_versions(id),
  kind text not null check (kind in ('correction','transfer')),
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  previous_line jsonb not null check (jsonb_typeof(previous_line)='object'),
  next_line jsonb not null check (jsonb_typeof(next_line)='object'),
  target_day date,
  target_version_id uuid references private.field_settlement_versions(id),
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid not null,
  created_by_name text not null,
  foreign key (team_id,event_id,task_id) references public.booth_tasks(team_id,event_id,id),
  foreign key (team_id,created_by) references public.team_members(team_id,user_id),
  check ((kind='correction' and target_day is null and target_version_id is null)
    or (kind='transfer' and target_day is not null and target_day is distinct from day))
);
create index field_settlement_proposals_by_day on private.field_settlement_proposals(team_id,event_id,day,created_at);

create table private.field_settlement_resolutions (
  proposal_id uuid primary key references private.field_settlement_proposals(id),
  resolved_at timestamptz not null default clock_timestamp(),
  resolved_by uuid not null references auth.users(id),
  action text not null check (action in ('approve','reject')),
  version_id uuid references private.field_settlement_versions(id),
  check ((action='approve')=(version_id is not null))
);

alter table private.field_settlement_versions enable row level security;
alter table private.field_settlement_proposals enable row level security;
alter table private.field_settlement_resolutions enable row level security;
revoke all on private.field_settlement_versions,private.field_settlement_proposals,private.field_settlement_resolutions
  from public,anon,authenticated;
create trigger field_settlement_versions_immutable before update or delete on private.field_settlement_versions
  for each row execute function private.reject_mutation();
create trigger field_settlement_proposals_immutable before update or delete on private.field_settlement_proposals
  for each row execute function private.reject_mutation();
create trigger field_settlement_resolutions_immutable before update or delete on private.field_settlement_resolutions
  for each row execute function private.reject_mutation();

create function private.field_settlement_head(t uuid,e uuid,d date)
returns private.field_settlement_versions language sql stable security invoker set search_path='' as $$
  select v from private.field_settlement_versions v
  where (v.team_id,v.event_id)=(t,e) and v.day is not distinct from d
  order by v.version desc limit 1;
$$;

create function private.field_settlement_day_frozen(t uuid,e uuid,d date)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select 1 from private.field_settlement_versions v
    where (v.team_id,v.event_id)=(t,e) and v.day is not distinct from d);
$$;

-- Transfer support extends these private hooks. The outer command owns the
-- lock, access checks, accepted event revision and idempotency receipt.
create function private.field_settlement_initial_adjustments(t uuid,e uuid,d date)
returns jsonb language sql stable security invoker set search_path='' as $$ select '[]'::jsonb $$;

create function private.propose_field_settlement_transfer(t uuid,e uuid,op uuid,actor uuid,command jsonb)
returns uuid language plpgsql volatile security invoker set search_path='' as $$
begin
  raise exception 'The settlement transfer feature is unavailable.' using errcode='0A000';
end;
$$;

create function private.approve_field_settlement_transfer(t uuid,e uuid,op uuid,actor uuid,p_proposal private.field_settlement_proposals)
returns uuid language plpgsql volatile security invoker set search_path='' as $$
begin
  raise exception 'The settlement transfer feature is unavailable.' using errcode='0A000';
end;
$$;

create function private.field_settlement_blockers(p_lines jsonb)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object(
    'unrecorded',count(*) filter(where l->>'purchaseId' is null),
    'unpriced',count(*) filter(where l->>'purchaseId' is not null and (
      l->>'actualMinor' is null or (jsonb_typeof(l->'proposal')='object' and l->'proposal'->>'amountMinor' is null))),
    'unconfirmed',count(*) filter(where l->>'purchaseId' is not null and (
      l->>'recorderId' is null or jsonb_typeof(l->'proposal')='object')))
  from jsonb_array_elements(p_lines) l;
$$;

create function private.field_settlement_day_lines(d date,p_lines jsonb)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(l order by ordinal),'[]'::jsonb)
  from jsonb_array_elements(p_lines) with ordinality as entries(l,ordinal)
  where (l->>'eventDay')::date is not distinct from d;
$$;

create function private.write_field_settlement_version(t uuid,e uuid,d date,p_kind text,p_reason text,p_actor uuid,
  p_prior uuid,p_lines jsonb,p_adjustments jsonb)
returns uuid language plpgsql volatile security invoker set search_path='' as $$
declare
  v_head private.field_settlement_versions%rowtype := private.field_settlement_head(t,e,d);
  v_version_id uuid;
  v_actor_name text;
  v_event_name text;
  v_actual numeric;
  v_planned numeric;
begin
  if v_head.id is distinct from p_prior then
    raise exception 'The settlement version is no longer current.' using errcode='40001';
  end if;
  if exists(select 1 from jsonb_array_elements(p_lines) l where l->>'actualMinor' is null) then
    raise exception 'A formal settlement cannot contain an unpriced row.' using errcode='23514';
  end if;
  select coalesce(sum((l->>'actualMinor')::numeric),0),
    case when count(*) filter(where l->>'plannedMinor' is null)=0 then coalesce(sum((l->>'plannedMinor')::numeric),0) end
  into v_actual,v_planned from jsonb_array_elements(p_lines) l;
  select coalesce(nullif(m.display_name,''),'成员') into strict v_actor_name
  from public.team_members m where (m.team_id,m.user_id)=(t,p_actor);
  select coalesce(v_head.event_name,a.name) into strict v_event_name from public.events a where (a.team_id,a.id)=(t,e);
  insert into private.field_settlement_versions(
    team_id,event_id,day,version,kind,previous_id,reason,created_by,created_by_name,event_name,lines,adjustments,
    planned_minor,actual_minor,correction_minor
  ) values (
    t,e,d,coalesce(v_head.version,0)+1,p_kind,p_prior,p_reason,p_actor,v_actor_name,v_event_name,p_lines,p_adjustments,
    v_planned,v_actual,v_actual-v_planned
  ) returning id into v_version_id;
  return v_version_id;
end;
$$;

create function private.field_settlement_version_summary(v private.field_settlement_versions)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select case when v.id is not null then jsonb_build_object(
    'id',v.id,'version',v.version,'day',v.day,'kind',v.kind,'createdAt',v.created_at,'createdByName',v.created_by_name,
    'reason',v.reason,'previousId',v.previous_id,'plannedMinor',v.planned_minor::text,'actualMinor',v.actual_minor::text,
    'correctionMinor',v.correction_minor::text) end;
$$;

create function private.field_settlement_snapshot_lines(t uuid,e uuid,p_lines jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(l||jsonb_build_object(
    'originalActualMinor',p.amount_minor::text,'originalQuantity',p.quantity,
    'originalUnitPriceMinor',p.unit_price_minor,'originalResultStatus',p.result_status
  ) order by ordinal),'[]'::jsonb)
  from jsonb_array_elements(p_lines) with ordinality as entries(l,ordinal)
  left join public.purchase_records p on (p.team_id,p.event_id,p.id)=(t,e,(l->>'purchaseId')::uuid);
$$;

create function private.field_settlement_visible_adjustments(t uuid,e uuid,actor uuid,p_adjustments jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(
    (case when not (entry ? 'sourceDay') or private.can_operate_event_day(t,e,actor,(entry->>'sourceDay')::date)
      then entry else entry-'sourceDay' end) -
    (case when not (entry ? 'targetDay') or private.can_operate_event_day(t,e,actor,(entry->>'targetDay')::date)
      then array[]::text[] else array['targetDay'] end) order by ordinal),'[]'::jsonb)
  from jsonb_array_elements(p_adjustments) with ordinality as entries(entry,ordinal);
$$;

create function private.field_formal_settlement_report(p_team_id uuid,p_event_id uuid,p_event_day date,p_version_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_actor);
  v_event public.events%rowtype;
  v_live_lines jsonb;
  v_days jsonb;
  v_day date := p_event_day;
  v_selected boolean := p_event_day is not null or p_version_id is not null;
  v_version private.field_settlement_versions%rowtype;
  v_head private.field_settlement_versions%rowtype;
  v_versions jsonb := '[]'::jsonb;
  v_proposals jsonb := '[]'::jsonb;
  v_included boolean;
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events a where (a.team_id,a.id)=(p_team_id,p_event_id);
  if p_version_id is not null then
    select * into v_version from private.field_settlement_versions s where (s.team_id,s.event_id,s.id)=(p_team_id,p_event_id,p_version_id);
    if not found or (p_event_day is not null and p_event_day is distinct from v_version.day)
      or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_version.day) then
      raise exception 'The settlement version is unavailable.' using errcode='42501';
    end if;
    v_day := v_version.day;
  elsif p_event_day is not null and (not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day)
      or not exists(select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p_event_day))) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;

  v_live_lines := private.field_reconciliation_report(p_team_id,p_event_id,null)->'lines';
  with calendar as (
    select d.day,row_number() over(order by d.day)::integer day_number
    from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
  ), days as (
    select c.day,c.day_number from calendar c where private.can_operate_event_day(p_team_id,p_event_id,v_actor,c.day)
    union all select null::date,null::integer where v_full and (
      not exists(select 1 from calendar) or exists(select 1 from jsonb_array_elements(v_live_lines) l where l->>'eventDay' is null)
      or private.field_settlement_day_frozen(p_team_id,p_event_id,null))
  )
  select coalesce(jsonb_agg(jsonb_build_object('day',d.day,'dayNumber',d.day_number,
    'latestVersion',private.field_settlement_version_summary(h),
    'blockers',case when h.id is null then
      private.field_settlement_blockers(private.field_settlement_day_lines(d.day,v_live_lines))
      else jsonb_build_object('unrecorded',0,'unpriced',0,'unconfirmed',0) end) order by d.day nulls last),'[]'::jsonb)
  into v_days from days d left join lateral private.field_settlement_head(p_team_id,p_event_id,d.day) h on true;

  -- A null day is the undated legacy scope. Prefer the all-day summary when
  -- dated days exist; an exact undated version can always be fetched by ID.
  v_included := v_selected or (v_full and jsonb_array_length(v_days)=1 and v_days->0->>'day' is null);
  if v_included then
    v_head := private.field_settlement_head(p_team_id,p_event_id,v_day);
    if v_version.id is null then v_version := v_head; end if;
    select coalesce(jsonb_agg(private.field_settlement_version_summary(s) order by s.version desc),'[]'::jsonb)
    into v_versions from private.field_settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.day is not distinct from v_day;

    if v_version.id is not distinct from v_head.id then
      select coalesce(jsonb_agg(jsonb_build_object(
        'id',p.id,'day',p.day,'taskId',p.task_id,'baseVersionId',p.base_version_id,'kind',p.kind,'reason',p.reason,
        'createdAt',p.created_at,'createdByName',p.created_by_name,'quantity',p.next_line->'quantity',
        'unitPriceMinor',p.next_line->'unitPriceMinor','resultStatus',p.next_line->'resultStatus',
        'previousActualMinor',p.previous_line->>'actualMinor',
        'nextActualMinor',p.next_line->>'actualMinor',
        'deltaMinor',((p.next_line->>'actualMinor')::numeric-(p.previous_line->>'actualMinor')::numeric)::text,
        'previousBoothCode',p.previous_line->>'boothCode',
        'nextBoothCode',case when p.target_day is null or private.can_operate_event_day(p_team_id,p_event_id,v_actor,p.target_day)
          then p.next_line->>'boothCode' end,
        'targetDay',case when p.target_day is not null and private.can_operate_event_day(p_team_id,p_event_id,v_actor,p.target_day)
          then p.target_day end,
        'status',case when p.base_version_id is distinct from v_head.id or (p.kind='transfer' and
          (p.target_version_id is distinct from (private.field_settlement_head(p_team_id,p_event_id,p.target_day)).id
          or not exists(select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,p.target_day))))
          then 'stale' else 'pending' end
      ) order by p.created_at,p.id),'[]'::jsonb) into v_proposals
      from private.field_settlement_proposals p
      where (p.team_id,p.event_id)=(p_team_id,p_event_id) and p.day is not distinct from v_day
        and not exists(select 1 from private.field_settlement_resolutions r where r.proposal_id=p.id);
    end if;
  end if;

  return jsonb_build_object('eventName',v_event.name,'revision',v_event.last_revision::text,
    'canManage',private.can_manage_event(p_team_id,p_event_id),'days',v_days,'versions',v_versions,'proposals',v_proposals,
    'legacyFinalized',exists(select 1 from public.settlement_versions s
      where (s.team_id,s.event_id,s.status)=(p_team_id,p_event_id,'finalized')),
    'version',case when v_version.id is not null then private.field_settlement_version_summary(v_version)||
      jsonb_build_object('eventName',v_version.event_name,'lines',v_version.lines,
        'adjustments',private.field_settlement_visible_adjustments(p_team_id,p_event_id,v_actor,v_version.adjustments)) end);
end;
$$;

create function public.field_formal_settlement_report(p_team_id uuid,p_event_id uuid,p_event_day date default null,p_version_id uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_formal_settlement_report(p_team_id,p_event_id,p_event_day,p_version_id);
$$;

create function private.field_formal_settlement_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_action text := p_command->>'type';
  v_command_type text := 'field_formal_settlement_'||v_action;
  v_event public.events%rowtype;
  v_existing public.operation_receipts%rowtype;
  v_hash text;
  v_day date;
  v_head private.field_settlement_versions%rowtype;
  v_proposal private.field_settlement_proposals%rowtype;
  v_proposal_id uuid;
  v_version_id uuid;
  v_lines jsonb;
  v_adjustments jsonb;
  v_blockers jsonb;
  v_task uuid;
  v_before jsonb;
  v_after jsonb;
  v_quantity bigint;
  v_unit_price bigint;
  v_actual numeric;
  v_planned numeric;
  v_result text;
  v_reason text;
  v_booth_code text;
  v_actor_name text;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or
    v_action is null or v_action not in ('freeze','propose','propose_transfer','approve','reject') then
    raise exception 'Invalid formal settlement operation.' using errcode='22023';
  end if;
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor)
    and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if v_action in ('freeze','approve','reject') and not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only an activity manager can confirm a formal settlement.' using errcode='42501';
  end if;
  select * into strict v_event from public.events a where (a.team_id,a.id)=(p_team_id,p_event_id);

  if v_action in ('freeze','propose','propose_transfer') then
    if not (p_command ? 'day') or jsonb_typeof(p_command->'day') not in ('string','null')
      or (p_command->>'day' is not null and p_command->>'day' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Select an activity day.' using errcode='22023';
    end if;
    v_day := (p_command->>'day')::date;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_day) then
      raise exception 'The activity day is unavailable.' using errcode='42501';
    end if;
  else
    select * into v_proposal from private.field_settlement_proposals p
    where (p.team_id,p.event_id,p.id)=(p_team_id,p_event_id,(p_command->>'proposalId')::uuid);
    if not found then raise exception 'The settlement proposal is unavailable.' using errcode='42501'; end if;
    v_proposal_id := v_proposal.id;
    v_day := v_proposal.day;
    v_task := v_proposal.task_id;
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_existing.actor_id,v_existing.command_type,v_existing.payload_hash)<>(v_actor,v_command_type,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;

  v_head := private.field_settlement_head(p_team_id,p_event_id,v_day);
  if v_action='freeze' then
    if exists(select 1 from public.settlement_versions s where (s.team_id,s.event_id,s.status)=(p_team_id,p_event_id,'finalized')) then
      raise exception 'This event already has an immutable event-wide settlement.' using errcode='23514';
    end if;
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' or v_head.id is not null then
      raise exception 'The daily ledger has changed or already been frozen.' using errcode='40001';
    end if;
    if v_day is not null and not exists(select 1 from public.event_days d
      where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,v_day)) then
      raise exception 'Select an existing activity day.' using errcode='22023';
    end if;
    v_lines := private.field_settlement_day_lines(v_day,
      private.field_reconciliation_report(p_team_id,p_event_id,v_day)->'lines');
    if v_day is null and jsonb_array_length(v_lines)=0 and exists(select 1 from public.event_days d
      where (d.team_id,d.event_id)=(p_team_id,p_event_id)) then
      raise exception 'This activity does not have an undated ledger.' using errcode='22023';
    end if;
    v_blockers := private.field_settlement_blockers(v_lines);
    if (v_blockers->>'unrecorded')::integer + (v_blockers->>'unpriced')::integer + (v_blockers->>'unconfirmed')::integer > 0 then
      raise exception 'Complete missing purchases, prices and confirmations first.' using errcode='23514';
    end if;
    v_version_id := private.write_field_settlement_version(p_team_id,p_event_id,v_day,'freeze',null,v_actor,null,
      private.field_settlement_snapshot_lines(p_team_id,p_event_id,v_lines),
      private.field_settlement_initial_adjustments(p_team_id,p_event_id,v_day));
  elsif v_action in ('propose','propose_transfer') then
    if v_head.id is null or v_head.id::text is distinct from p_command->>'baseVersionId' then
      raise exception 'The settlement version is no longer current.' using errcode='40001';
    end if;
    v_task := (p_command->>'taskId')::uuid;
    select l into v_before from jsonb_array_elements(v_head.lines) l where l->>'taskId'=v_task::text;
    if v_before is null then raise exception 'This task is outside the daily settlement.' using errcode='42501'; end if;
    v_reason := btrim(private.demand_text(p_command->'reason',1,1000,'reason'));
    if v_reason='' then raise exception 'Explain why the formal ledger should change.' using errcode='22023'; end if;
    if v_action='propose_transfer' then
      v_proposal_id := private.propose_field_settlement_transfer(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
    else
      v_quantity := private.field_integer(p_command->'quantity',0,1000000);
      if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
        raise exception 'Provide quantity, unit price and cancellation state.' using errcode='22023';
      end if;
      if p_command->'unitPriceMinor'<>'null'::jsonb then
        v_unit_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      end if;
      if v_quantity>0 and v_unit_price is null then raise exception 'Provide the actual unit price.' using errcode='22023'; end if;
      v_actual := case when v_quantity=0 then 0 else v_quantity::numeric*v_unit_price end;
      if v_actual>9007199254740991 then raise exception 'Purchase amount is outside the accepted range.' using errcode='22023'; end if;
      v_result := case when v_quantity=0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
        when v_quantity<(v_before->>'quantityRequested')::integer then 'partial' else 'purchased' end;
      v_booth_code := v_before->>'boothCode';
      if p_command ? 'boothCode' then
        v_booth_code := translate(private.demand_location_key(private.demand_text(p_command->'boothCode',1,80,'booth code')),
          '－‐‑‒–—―−','--------');
        if v_booth_code='' or v_booth_code ~ '[[:cntrl:]]' then
          raise exception 'Enter a booth code.' using errcode='22023';
        end if;
      end if;
      if (v_before->>'quantity')::bigint=v_quantity and (v_before->>'unitPriceMinor')::bigint is not distinct from v_unit_price
        and v_before->>'resultStatus'=v_result and v_booth_code is not distinct from v_before->>'boothCode' then
        raise exception 'At least one ledger value must change.' using errcode='22023';
      end if;
      v_planned := (v_before->>'plannedMinor')::numeric;
      v_after := v_before||jsonb_build_object('quantity',v_quantity,'unitPriceMinor',v_unit_price,'actualMinor',v_actual::text,
        'correctionMinor',(v_actual-v_planned)::text,'resultStatus',v_result);
      if v_booth_code is distinct from v_before->>'boothCode' then
        v_after := v_after||jsonb_build_object('boothCode',v_booth_code,'boothId',null);
      end if;
      select coalesce(nullif(m.display_name,''),'成员') into strict v_actor_name
      from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_actor);
      insert into private.field_settlement_proposals(
        team_id,event_id,day,task_id,base_version_id,kind,reason,previous_line,next_line,created_by,created_by_name
      ) values(p_team_id,p_event_id,v_day,v_task,v_head.id,'correction',v_reason,v_before,v_after,v_actor,v_actor_name)
      returning id into v_proposal_id;
    end if;
  else
    if exists(select 1 from private.field_settlement_resolutions r where r.proposal_id=v_proposal_id) then
      raise exception 'The proposal is already resolved.' using errcode='40001';
    end if;
    if v_action='approve' then
      if v_head.id is distinct from v_proposal.base_version_id then
        raise exception 'The proposal refers to an older settlement version.' using errcode='40001';
      end if;
      if v_proposal.kind='transfer' then
        v_version_id := private.approve_field_settlement_transfer(p_team_id,p_event_id,p_operation_id,v_actor,v_proposal);
      else
        select jsonb_agg(case when l->>'taskId'=v_task::text then v_proposal.next_line else l end order by ordinal)
          into v_lines from jsonb_array_elements(v_head.lines) with ordinality as entries(l,ordinal);
        v_adjustments := jsonb_build_array(jsonb_build_object(
          'taskId',v_task,'kind','correction','previousActualMinor',v_proposal.previous_line->>'actualMinor',
          'nextActualMinor',v_proposal.next_line->>'actualMinor',
          'previousBoothCode',v_proposal.previous_line->>'boothCode','nextBoothCode',v_proposal.next_line->>'boothCode',
          'deltaMinor',((v_proposal.next_line->>'actualMinor')::numeric-(v_proposal.previous_line->>'actualMinor')::numeric)::text));
        v_version_id := private.write_field_settlement_version(p_team_id,p_event_id,v_day,'correction',v_proposal.reason,
          v_actor,v_head.id,v_lines,v_adjustments);
      end if;
    end if;
    insert into private.field_settlement_resolutions(proposal_id,resolved_by,action,version_id)
      values(v_proposal_id,v_actor,v_action,v_version_id);
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes,created_at)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,jsonb_build_array(jsonb_build_object(
      'entity',case when v_task is null then 'field_settlement_version' else 'field_reconciliation' end,
      'entityId',coalesce(v_task,v_version_id),'taskId',v_task,'eventDay',v_day,'action','upsert',
      'boothCode',coalesce(v_before->>'boothCode',v_proposal.previous_line->>'boothCode'),
      'settlementVersionId',v_version_id,'proposalId',v_proposal_id)),clock_timestamp()) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision',v_revision::text,'versionId',v_version_id,'proposalId',v_proposal_id));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create function public.field_formal_settlement_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.field_formal_settlement_command(p_team_id,p_event_id,p_operation_id,p_command);
$$;

revoke all on function private.field_settlement_head(uuid,uuid,date),private.field_settlement_day_frozen(uuid,uuid,date),
  private.field_settlement_initial_adjustments(uuid,uuid,date),
  private.propose_field_settlement_transfer(uuid,uuid,uuid,uuid,jsonb),
  private.approve_field_settlement_transfer(uuid,uuid,uuid,uuid,private.field_settlement_proposals),
  private.field_settlement_blockers(jsonb),private.field_settlement_day_lines(date,jsonb),
  private.write_field_settlement_version(uuid,uuid,date,text,text,uuid,uuid,jsonb,jsonb),
  private.field_settlement_version_summary(private.field_settlement_versions),
  private.field_settlement_snapshot_lines(uuid,uuid,jsonb),private.field_settlement_visible_adjustments(uuid,uuid,uuid,jsonb),
  private.field_formal_settlement_report(uuid,uuid,date,uuid),public.field_formal_settlement_report(uuid,uuid,date,uuid),
  private.field_formal_settlement_command(uuid,uuid,uuid,jsonb),public.field_formal_settlement_command(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated;
grant execute on function private.field_formal_settlement_report(uuid,uuid,date,uuid),
  public.field_formal_settlement_report(uuid,uuid,date,uuid),private.field_formal_settlement_command(uuid,uuid,uuid,jsonb),
  public.field_formal_settlement_command(uuid,uuid,uuid,jsonb) to authenticated;

-- Include daily version actions in the existing chronological task audit.
create or replace function private.field_task_activity_kind(p_command_type text) returns text
language sql immutable security invoker set search_path='' as $$
  select case
    when p_command_type in ('field_add','commit_demand_import') then 'created'
    when p_command_type in ('field_claim','field_handoff','field_task_assign') then 'assignment'
    when p_command_type='field_record' then 'purchase'
    when p_command_type='field_mark' then 'mark'
    when p_command_type='field_task_relocate' then 'location'
    when p_command_type='field_task_images' then 'images'
    when p_command_type='field_task_remove' then 'removed'
    when p_command_type in ('field_comment_add','field_comment_edit','field_comment_remove') then 'comment'
    when p_command_type in ('field_reconciliation_propose','field_reconciliation_confirm','field_finalize',
      'field_formal_settlement_freeze','field_formal_settlement_propose','field_formal_settlement_propose_transfer',
      'field_formal_settlement_approve','field_formal_settlement_reject') then 'settlement'
    else null
  end;
$$;

create or replace function private.list_field_task_activity(
  p_team_id uuid,p_event_id uuid,p_event_day date,p_kind text,p_before text,p_limit integer
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_actor);
  v_days text[];
  v_before_at timestamptz;
  v_before_revision bigint;
  v_result jsonb;
begin
  if not v_full and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if p_event_day is not null and not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 or
      (p_kind is not null and p_kind not in ('created','assignment','purchase','mark','location','images','removed','comment','settlement')) then
    raise exception 'Invalid activity history filter.' using errcode='22023';
  end if;
  select coalesce(array_agg(d.day::text),'{}'::text[]) into v_days
    from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,d.day);
  if p_before is not null then
    if p_before !~ '^[0-9]{4}(-[0-9]{2}){2}T[0-9]{2}(:[0-9]{2}){2}[.][0-9]{6}Z[|][1-9][0-9]{0,18}$' then
      raise exception 'Invalid activity history cursor.' using errcode='22023';
    end if;
    begin
      v_before_at := split_part(p_before,'|',1)::timestamptz;
      v_before_revision := split_part(p_before,'|',2)::bigint;
    exception when datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
      raise exception 'Invalid activity history cursor.' using errcode='22023';
    end;
  end if;

  with page as materialized (
    select c.revision,c.command_type,c.created_at,kind.value,
      coalesce(nullif(actor.display_name,''),'成员') as actor_name,
      coalesce(details.items,'[]'::jsonb) as items,details.item_count
    from public.event_changes c
    join public.operation_receipts receipt on (receipt.team_id,receipt.event_id,receipt.revision,receipt.op_id)
      =(c.team_id,c.event_id,c.revision,c.op_id) and receipt.outcome='accepted'
    left join public.team_members actor on (actor.team_id,actor.user_id)=(receipt.team_id,receipt.actor_id)
    cross join lateral (select private.field_task_activity_kind(c.command_type) value) kind
    left join lateral (
      select coalesce(jsonb_agg(item.safe order by item.position) filter(where item.position<=12),'[]'::jsonb) items,
        count(*) item_count
      from (
        select row_number() over(order by j.position) position,
          jsonb_strip_nulls(jsonb_build_object(
            'taskId',case when location.task_id is not null and location.archived_at is null
              and (v_full or location.event_day::text=any(v_days)) then task.id end,
            'taskLabel',coalesce(j.item->>'taskLabel',case when j.item->>'entity'='field_settlement_version' then '当日账单'
              when v_full or location.event_day::text=dates.source_day then request.item_name end),
            'eventDay',case when scope.source_visible then dates.source_day end,
            'boothCode',case when scope.source_visible then coalesce(j.item->>'boothCode',j.item->>'fromBoothCode') end,
            'toEventDay',case when scope.destination_visible then dates.destination_day end,
            'toBoothCode',case when scope.destination_visible then j.item->>'toBoothCode' end,
            'resultStatus',case when kind.value='mark' then j.item->>'provisional'
              else coalesce(j.item->>'resultStatus',purchase.result_status) end,
            'markCleared',case when kind.value='mark' and j.item ? 'provisional' and j.item->>'provisional' is null then true end,
            'quantity',purchase.quantity,
            'assigneeCount',case when kind.value='assignment' and jsonb_typeof(j.item->'after'->'assigneeIds')='array'
              then jsonb_array_length(j.item->'after'->'assigneeIds') end,
            'imageCount',case when kind.value in ('images','location') and jsonb_typeof(j.item->'afterImageCount')='number'
              then j.item->'afterImageCount' end
          )) safe
        from jsonb_array_elements(c.changes) with ordinality j(item,position)
        cross join lateral (select coalesce(j.item->>'taskId',case when j.item->>'entity' in ('booth_task','field_reconciliation')
          then j.item->>'entityId' end) id,receipt.response->>'purchaseId' purchase_id) raw
        cross join lateral (select case when raw.id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.id::uuid end id,
          case when raw.purchase_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.purchase_id::uuid end purchase_id) task
        cross join lateral (select coalesce(j.item->>'eventDay',j.item->>'fromEventDay') source_day,
          j.item->>'toEventDay' destination_day) dates
        cross join lateral (select v_full or coalesce(dates.source_day=any(v_days),false) source_visible,
          kind.value in ('location','images','removed') and (j.item ? 'toBoothCode')
            and (v_full or coalesce(dates.destination_day=any(v_days),false)) destination_visible) scope
        left join private.field_task_locations location on (location.team_id,location.event_id,location.task_id)=(c.team_id,c.event_id,task.id)
        left join public.source_requests request on (request.team_id,request.event_id,request.id)
          =(location.team_id,location.event_id,location.source_request_id)
        left join public.purchase_records purchase on (purchase.team_id,purchase.event_id,purchase.task_id,purchase.id)
          =(c.team_id,c.event_id,task.id,task.purchase_id) and kind.value='purchase'
        where (task.id is not null and j.item->>'entity' in ('booth_task','field_reconciliation','task_comment')
          or c.command_type='field_formal_settlement_freeze' and j.item->>'entity'='field_settlement_version')
          and (scope.source_visible or scope.destination_visible)
          and (p_kind is distinct from 'images' or kind.value='images' or jsonb_typeof(j.item->'afterImageCount')='number')
          and (p_event_day is null or (scope.source_visible and dates.source_day=p_event_day::text)
            or (scope.destination_visible and dates.destination_day=p_event_day::text))
      ) item
    ) details on true
    where (c.team_id,c.event_id)=(p_team_id,p_event_id)
      and (p_before is null or (c.created_at,c.revision)<(v_before_at,v_before_revision))
      and kind.value is not null and (p_kind is null or p_kind=kind.value or (p_kind='images' and kind.value='location'))
      and (details.item_count>0 or (v_full and p_event_day is null and c.command_type='field_finalize'))
    order by c.created_at desc,c.revision desc limit (p_limit+1)
  ), output as (
    select page.*,row_number() over(order by created_at desc,revision desc) position from page
  )
  select jsonb_build_object('nextBefore',case when count(*)>p_limit then max(
    to_char(o.created_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')||'|'||o.revision::text
  ) filter(where o.position=p_limit) end,
    'entries',coalesce(jsonb_agg(jsonb_build_object('revision',o.revision::text,'command',o.command_type,
      'kind',o.value,'occurredAt',o.created_at,'actorName',o.actor_name,'tasks',o.items,'taskCount',o.item_count)
      order by o.position) filter(where o.position<=p_limit),'[]'::jsonb)) into v_result
  from output o;
  return v_result;
end;
$$;

-- One reviewed transfer changes both ledgers and the working task in the same event transaction.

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

-- Keep live financial writes out of frozen activity days. Formal corrections
-- produce new immutable versions; the transfer command alone can move a locked row.

create function private.guard_formal_settlement_task() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v_team uuid;
  v_event uuid;
  v_old_day date;
  v_new_day date;
  v_changes_location boolean:=false;
begin
  if tg_op='INSERT' then
    v_team:=new.team_id;
    v_event:=new.event_id;
  else
    v_team:=old.team_id;
    v_event:=old.event_id;
    if tg_op='UPDATE' then
      v_changes_location:=(old.event_booth_id,old.field_location_day,old.field_location_code,old.field_location_hall_id,old.archived_at)
        is distinct from (new.event_booth_id,new.field_location_day,new.field_location_code,new.field_location_hall_id,new.archived_at);
      if not v_changes_location and (old.execution_status,old.result_status,old.provisional_result,old.exception_flags)
        is not distinct from (new.execution_status,new.result_status,new.provisional_result,new.exception_flags) then return new; end if;
    end if;
  end if;
  perform 1 from public.events where (team_id,id)=(v_team,v_event) for update;
  if tg_op<>'INSERT' then
    v_old_day:=coalesce(old.field_location_day,private.event_booth_day(v_team,v_event,old.event_booth_id));
  end if;
  if tg_op<>'DELETE' then
    v_new_day:=coalesce(new.field_location_day,private.event_booth_day(v_team,v_event,new.event_booth_id));
  end if;
  if tg_op='UPDATE' and v_changes_location and v_old_day is distinct from v_new_day
    and old.archived_at is null and new.archived_at is null and old.event_booth_id=new.event_booth_id
    and (old.execution_status,old.result_status,old.provisional_result,old.exception_flags)
      is not distinct from (new.execution_status,new.result_status,new.provisional_result,new.exception_flags)
    and private.field_settlement_transfer_authorized(v_team,v_event,old.id,v_old_day,v_new_day) then
    return new;
  end if;
  if (tg_op<>'INSERT' and private.field_settlement_day_frozen(v_team,v_event,v_old_day))
    or (tg_op<>'DELETE' and private.field_settlement_day_frozen(v_team,v_event,v_new_day))
    or (tg_op<>'INSERT' and (v_changes_location or tg_op='DELETE')
      and private.field_settlement_pending_arrival(v_team,v_event,old.id,v_old_day)) then
    raise exception 'This activity day has an immutable settlement. Submit a formal correction.' using errcode='23514';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end;
$$;

create trigger field_formal_settlement_task_guard before insert or update or delete on public.booth_tasks
  for each row execute function private.guard_formal_settlement_task();

create function private.guard_formal_settlement_amount() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.events where (team_id,id)=(new.team_id,new.event_id) for update;
  if private.field_settlement_day_frozen(new.team_id,new.event_id,private.field_task_day(new.team_id,new.event_id,new.task_id)) then
    raise exception 'This activity day has an immutable settlement. Submit a formal correction.' using errcode='23514';
  end if;
  return new;
end;
$$;

create trigger field_formal_settlement_purchase_guard before insert on public.purchase_records
  for each row execute function private.guard_formal_settlement_amount();
create trigger field_formal_settlement_reconciliation_guard before insert on private.field_reconciliation_entries
  for each row execute function private.guard_formal_settlement_amount();

create function private.guard_legacy_settlement_creation() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  raise exception 'Confirm each activity day in the formal settlement view.' using errcode='23514';
end;
$$;

-- Previously created versions and retries of their original command remain readable.
create trigger field_legacy_settlement_creation_guard before insert on public.settlement_versions
  for each row execute function private.guard_legacy_settlement_creation();

create or replace function private.field_shared_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_snapshot jsonb := private.field_snapshot(p_team_id,p_event_id);
  v_tasks jsonb;
  v_frozen jsonb;
begin
  select coalesce(jsonb_agg(item||jsonb_build_object(
    'assignedTo',null,'assigneeIds',private.field_task_assignees_for_notification(p_team_id,p_event_id,location.task_id),
    'settlementFrozen',private.field_settlement_day_frozen(p_team_id,p_event_id,location.event_day),
    'settlementLocationLocked',private.field_settlement_pending_arrival(p_team_id,p_event_id,location.task_id,location.event_day)
  ) order by ordinal),'[]'::jsonb) into v_tasks
  from jsonb_array_elements(v_snapshot->'tasks') with ordinality task(item,ordinal)
  join private.field_task_locations location on (location.team_id,location.event_id,location.task_id)
    =(p_team_id,p_event_id,(item->>'taskId')::uuid);
  select coalesce(jsonb_agg(days.day order by days.day),'[]'::jsonb) into v_frozen from (
    select d.day from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
    union all select null::date
  ) days
  where private.can_operate_event_day(p_team_id,p_event_id,private.member_actor(),days.day)
    and private.field_settlement_day_frozen(p_team_id,p_event_id,days.day);
  return v_snapshot||jsonb_build_object('tasks',v_tasks,'canManageEvent',private.can_manage_event(p_team_id,p_event_id),'frozenDays',v_frozen);
end;
$$;

revoke all on function private.guard_formal_settlement_task(), private.guard_formal_settlement_amount(),
  private.guard_legacy_settlement_creation() from public,anon,authenticated;

commit;
