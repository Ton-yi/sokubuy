-- Task history is a scoped projection of accepted activity operations.
begin;

create function private.field_task_activity_kind(p_command_type text) returns text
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
    when p_command_type in ('field_reconciliation_propose','field_reconciliation_confirm','field_finalize') then 'settlement'
    else null
  end;
$$;

-- Capture labels and dates when the operation occurs, so moving a task never
-- reclassifies its old operations as belonging to the destination day.
create function private.stamp_field_task_activity() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if private.field_task_activity_kind(new.command_type) is null or new.command_type='field_finalize' then
    return new;
  end if;
  new.created_at := clock_timestamp();
  select jsonb_agg(j.item || jsonb_strip_nulls(jsonb_build_object(
    'taskId',t.id,
    'eventDay',case when not (j.item ? 'eventDay') then location.event_day end,
    'taskLabel',coalesce(j.item->>'taskLabel',r.item_name),
    'boothCode',coalesce(j.item->>'boothCode',j.item->>'fromBoothCode',location.booth_code),
    'resultStatus',case when new.command_type='field_record' and not (j.item ? 'resultStatus') then t.result_status end
  )) || case when new.command_type='field_mark' and t.id is not null and not (j.item ? 'provisional')
    then jsonb_build_object('provisional',t.provisional_result) else '{}'::jsonb end order by j.position) into new.changes
  from jsonb_array_elements(new.changes) with ordinality j(item,position)
  left join lateral (
    select case when raw.id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.id::uuid end id
    from (select coalesce(j.item->>'taskId',case when j.item->>'entity' in ('booth_task','field_reconciliation')
      then j.item->>'entityId' end) id) raw
  ) task on true
  left join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(new.team_id,new.event_id,task.id)
  left join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
  left join private.field_task_locations location on (location.team_id,location.event_id,location.task_id)=(t.team_id,t.event_id,t.id);
  return new;
end;
$$;

create trigger stamp_field_task_activity before insert on public.event_changes
for each row execute function private.stamp_field_task_activity();

create index event_changes_timeline on public.event_changes(team_id,event_id,created_at desc,revision desc);

create function private.list_field_task_activity(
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
            'taskLabel',coalesce(j.item->>'taskLabel',case when v_full or location.event_day::text=dates.source_day
              then request.item_name end),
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
        where task.id is not null and j.item->>'entity' in ('booth_task','field_reconciliation','task_comment')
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

create function public.list_field_task_activity(
  p_team_id uuid,p_event_id uuid,p_event_day date default null,p_kind text default null,
  p_before text default null,p_limit integer default 40
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_task_activity(p_team_id,p_event_id,p_event_day,p_kind,p_before,p_limit);
$$;

revoke all on function private.field_task_activity_kind(text),private.stamp_field_task_activity(),
  private.list_field_task_activity(uuid,uuid,date,text,text,integer),
  public.list_field_task_activity(uuid,uuid,date,text,text,integer) from public,anon,authenticated;
grant execute on function private.list_field_task_activity(uuid,uuid,date,text,text,integer),
  public.list_field_task_activity(uuid,uuid,date,text,text,integer) to authenticated;

notify pgrst,'reload schema';
commit;
