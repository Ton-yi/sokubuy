-- Keep live financial writes out of frozen activity days. Formal corrections
-- produce new immutable versions; the transfer command alone can move a locked row.
begin;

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
