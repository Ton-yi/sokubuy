begin;

-- Daily hall removal shares the event-level cascade, with map and dependency sets scoped before writes.
create function private.detach_activity_map_location(
  p_team_id uuid, p_event_id uuid, p_kind text, p_location_id uuid, p_operation_id uuid,
  p_confirm_cascade boolean, p_expected_task_count integer, p_event_day date
) returns jsonb language plpgsql volatile security definer set search_path = '' as $detach$
declare
  actor uuid;
  payload jsonb := jsonb_build_object('eventId', p_event_id, 'kind', p_kind, 'locationId', p_location_id);
  result jsonb;
  venue uuid;
  halls uuid[];
  maps uuid[];
  booths uuid[];
  templates uuid[];
  groups_ uuid[];
  tasks uuid[];
  requests uuid[];
  demands uuid[];
  receipts uuid[];
  rooms uuid[];
  messages uuid[];
  active_count integer;
  guard_reason text;
  cmd constant text := 'detach_activity_map_location';
begin
  if p_event_id is null or p_location_id is null or p_kind is null or p_kind not in ('venue', 'hall')
     or p_confirm_cascade is null or p_expected_task_count < 0 then
    raise exception 'Invalid activity location removal.' using errcode = '22023';
  end if;
  actor := private.lock_map_asset_scope(p_team_id, p_event_id, 'write');
  if p_event_day is not null then
    if p_kind <> 'hall' then raise exception 'Select a hall for a single-day removal.' using errcode='22023'; end if;
    payload := payload || jsonb_build_object('eventDay', p_event_day);
  end if;
  if p_confirm_cascade or p_expected_task_count is not null then
    payload := payload || jsonb_build_object('confirmCascade', p_confirm_cascade, 'expectedTaskCount', p_expected_task_count);
  end if;
  result := private.map_asset_replay(p_team_id, p_operation_id, actor, cmd, payload);
  if result is not null then return result; end if;

  if p_event_day is not null then perform private.event_effective_day(p_team_id,p_event_id,p_event_day); end if;
  if p_kind = 'hall' then
    select h.venue_id into venue from public.halls h where (h.team_id, h.id) = (p_team_id, p_location_id);
    halls := array[p_location_id];
  else
    select v.id into venue from public.venues v where (v.team_id, v.id) = (p_team_id, p_location_id);
    halls := array(select h.id from public.halls h where (h.team_id, h.venue_id) = (p_team_id, venue));
  end if;
  if venue is null then raise exception 'The activity location is unavailable.' using errcode = '23503'; end if;
  maps := array(select id from public.event_maps where team_id = p_team_id and event_id = p_event_id
                and hall_id = any(halls) and (p_event_day is null or event_day = p_event_day));
  templates := array(select v.template_id from public.template_versions v join public.event_maps m on v.id=m.template_version_id
                     where m.id=any(maps));
  booths := array(select id from public.event_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps));
  groups_ := booths || array(select id from private.task_joined_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps));
  tasks := array(select id from public.booth_tasks where team_id = p_team_id and event_id = p_event_id
                 and ((field_location_hall_id = any(halls) and (p_event_day is null or
                   coalesce(field_location_day, private.event_booth_day(p_team_id,p_event_id,event_booth_id)) = p_event_day)) or event_booth_id = any(booths) or field_joined_booth_id = any(groups_)));
  requests := array(select id from public.source_requests where team_id = p_team_id and event_id = p_event_id
                    and (event_booth_id = any(booths) or id in (select source_request_id from public.booth_tasks where id = any(tasks))));
  demands := array(select distinct customer_demand_id from public.source_requests
                   where id = any(requests) and customer_demand_id is not null);
  receipts := array(select id from private.field_booth_purchase_receipts where team_id = p_team_id and event_id = p_event_id
                    and ((hall_id = any(halls) and (p_event_day is null or event_day = p_event_day)) or booth_group_id = any(groups_) or id in
                      (select m.receipt_id from private.field_booth_purchase_members m where m.task_id = any(tasks))));
  select count(*) into active_count from public.booth_tasks where id = any(tasks) and archived_at is null;
  result := jsonb_build_object('teamId', p_team_id, 'eventId', p_event_id, 'kind', p_kind, 'locationId', p_location_id,
                               'removed', false, 'activeTaskCount', active_count);
  if p_event_day is not null then result := result || jsonb_build_object('eventDay', p_event_day); end if;
  if (p_event_day is not null and private.field_settlement_day_frozen(p_team_id,p_event_id,p_event_day))
     or (p_event_day is null and exists (
       select from private.field_settlement_versions frozen
       where (frozen.team_id, frozen.event_id) = (p_team_id, p_event_id)
         and exists (
           select from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
             and c.hall_id = any(halls) and c.event_day is not distinct from frozen.day
           union all
           select from public.event_maps m where m.id = any(maps) and m.event_day is not distinct from frozen.day
           union all
           select from private.map_drafts d where (d.team_id, d.event_id) = (p_team_id, p_event_id)
             and d.hall_id = any(halls) and d.archived_at is null and d.event_day is not distinct from frozen.day
         )))
     or exists(select from public.settlement_lines l join public.settlement_versions v
              on (v.team_id, v.event_id, v.id) = (l.team_id, l.event_id, l.settlement_version_id)
            where (l.team_id, l.event_id) = (p_team_id, p_event_id) and l.source_request_id = any(requests) and v.status = 'finalized')
     or exists(select from public.booth_tasks t where t.id = any(tasks)
               and private.field_settlement_day_frozen(p_team_id, p_event_id, coalesce(t.field_location_day, private.event_booth_day(p_team_id, p_event_id, t.event_booth_id))))
     or exists(select from private.field_booth_purchase_receipts r where r.id = any(receipts)
               and private.field_settlement_day_frozen(p_team_id, p_event_id, r.event_day))
     or exists(select from private.field_settlement_versions v cross join lateral jsonb_array_elements(v.lines) l
               where (v.team_id, v.event_id) = (p_team_id, p_event_id) and l->>'taskId' = any(tasks::text[]))
     or exists(select from private.field_settlement_proposals p where (p.team_id, p.event_id) = (p_team_id, p_event_id)
               and (p.task_id = any(tasks) or p.demand_task_id = any(tasks) or p.expense_receipt_id = any(receipts)
                 or p.unallocated_item_id in (select id from private.field_booth_unallocated_items where receipt_id = any(receipts)))) then
    return result || jsonb_build_object('reason', 'settled_tasks');
  end if;
  -- A task can be filed on one day and relocated to another. Neither side of a
  -- cross-day link may be removed by a single-day cascade.
  if (p_event_day is not null and exists(select from public.booth_tasks t where t.id=any(tasks)
       and (private.event_booth_day(p_team_id,p_event_id,t.event_booth_id) is distinct from p_event_day
         or coalesce(t.field_location_day,p_event_day) <> p_event_day)))
     or exists(select from private.field_task_locations l where (l.team_id, l.event_id) = (p_team_id, p_event_id)
            and l.task_id = any(tasks) and l.archived_at is null and not (l.hall_id = any(halls)))
     or exists(select from private.field_booth_purchase_members m where m.receipt_id = any(receipts) and not (m.task_id = any(tasks)))
     or exists(select from private.field_booth_purchase_receipts r where r.id = any(receipts)
               and not coalesce((r.hall_id = any(halls) and (p_event_day is null or r.event_day=p_event_day)) or r.booth_group_id = any(groups_), false)
               and (r.has_booth_expense or exists(select from private.field_booth_unallocated_items u where u.receipt_id = r.id)))
     or exists(select from private.customer_demands d join public.source_requests s
               on (s.team_id, s.event_id, s.customer_demand_id) = (d.team_id, d.event_id, d.id)
               where (d.team_id, d.event_id) = (p_team_id, p_event_id) and d.event_booth_id = any(booths) and not (s.id = any(requests))) then
    return result || jsonb_build_object('reason', 'relocated_tasks');
  end if;

  -- Count distinct usable locations across all of the event's days. Historical
  -- attachments still participate in cleanup, but cannot stand in for a live hall.
  with associated_halls as (
    select c.hall_id,c.event_day from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
    union
    select m.hall_id,m.event_day from public.event_maps m where (m.team_id, m.event_id) = (p_team_id, p_event_id)
    union
    select d.hall_id,d.event_day from private.map_drafts d where (d.team_id, d.event_id) = (p_team_id, p_event_id)
      and d.archived_at is null and d.source_template_id is null
  ), active_halls as (
    select h.id, h.venue_id, a.event_day from associated_halls a
    join public.halls h on (h.team_id, h.id) = (p_team_id, a.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id) and v.archived_at is null
  ), active_venues as (
    select a.venue_id from private.activity_map_venues a
    join public.venues v on (v.team_id, v.id) = (a.team_id, a.venue_id) and v.archived_at is null
    where (a.team_id, a.event_id) = (p_team_id, p_event_id)
    union
    select h.venue_id from active_halls h
  )
  select case
    when p_kind = 'venue' and (select bool_and(a.venue_id = venue) from active_venues a) then 'last_venue'
    when (select bool_and(h.id = any(halls) and (p_event_day is null or h.event_day is not distinct from p_event_day)) from active_halls h) then 'last_hall'
  end into guard_reason;
  if guard_reason is not null then
    return result || jsonb_build_object('reason', guard_reason);
  end if;

  if active_count > 0 and (not p_confirm_cascade or (p_event_day is not null and p_expected_task_count is null) or (p_expected_task_count is not null and p_expected_task_count <> active_count)) then
    return result || jsonb_build_object('reason', 'active_tasks');
  end if;

  if p_kind = 'venue' or (
    (cardinality(maps) > 0 or exists(select from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id) and c.hall_id = any(halls) and (p_event_day is null or c.event_day=p_event_day))
     or exists(select from private.map_drafts d where (d.team_id, d.event_id) = (p_team_id, p_event_id) and d.hall_id = any(halls) and (p_event_day is null or d.event_day=p_event_day) and d.archived_at is null))
    and not exists(select from public.halls h where (h.team_id, h.venue_id) = (p_team_id, venue) and h.id <> p_location_id and
        (exists(select from private.event_map_halls c where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, h.id) and (p_event_day is null or c.event_day=p_event_day))
         or exists(select from public.event_maps m where (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id) and (p_event_day is null or m.event_day=p_event_day))
         or exists(select from private.map_drafts d where (d.team_id, d.event_id, d.hall_id) = (p_team_id, p_event_id, h.id) and (p_event_day is null or d.event_day=p_event_day) and d.archived_at is null)))) then
    rooms := array(select id from private.field_chat_rooms where team_id = p_team_id and event_id = p_event_id and venue_id = venue and kind = 'venue' and (p_event_day is null or event_day=p_event_day));
  end if;
  messages := array(select id from public.field_chat_messages where (team_id, event_id) = (p_team_id, p_event_id)
                    and (room_id = any(rooms) or task_id = any(tasks)));
  insert into private.event_purge_locks(team_id, event_id) values (p_team_id, p_event_id);

  delete from private.field_booth_expense_reviews where receipt_id = any(receipts);
  delete from private.field_booth_purchase_members where receipt_id = any(receipts) or task_id = any(tasks);
  delete from private.field_booth_purchase_receipts where team_id = p_team_id and event_id = p_event_id and id = any(receipts);
  delete from private.field_reconciliation_entries where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from public.settlement_lines where team_id = p_team_id and event_id = p_event_id and source_request_id = any(requests);
  delete from public.purchase_records where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);

  delete from private.field_push_deliveries where team_id = p_team_id and event_id = p_event_id and
    (subject_id = any(messages) or subject_id = any(tasks) or subject_id in
      (select id from public.field_task_notifications where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks))
     or subject_id in (select id from public.field_booth_deferrals where team_id = p_team_id and event_id = p_event_id
                       and (map_id = any(maps) or (hall_id = any(halls) and (p_event_day is null or event_day=p_event_day)) or booth_id = any(groups_))));
  delete from public.field_task_notifications where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from private.field_task_comment_history where team_id = p_team_id and event_id = p_event_id and comment_id in
    (select id from public.field_task_comments where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks));
  delete from public.field_task_comments where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from private.field_task_assignments where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from private.field_deferral_outcomes where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from public.field_deferrals where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from public.field_booth_deferrals where team_id = p_team_id and event_id = p_event_id
    and (map_id = any(maps) or (hall_id = any(halls) and (p_event_day is null or event_day=p_event_day)) or booth_id = any(groups_));
  delete from public.field_location_marks where team_id = p_team_id and event_id = p_event_id and (map_id = any(maps) or (hall_id = any(halls) and (p_event_day is null or event_day=p_event_day)) or message_id = any(messages));
  delete from private.field_chat_hall_mentions where team_id = p_team_id and event_id = p_event_id and (message_id = any(messages) or (hall_id = any(halls) and (p_event_day is null or event_day=p_event_day)));
  delete from private.field_chat_mentions where team_id = p_team_id and event_id = p_event_id and message_id = any(messages);
  delete from public.field_chat_messages where team_id = p_team_id and event_id = p_event_id and id = any(messages);
  delete from private.field_chat_rooms where team_id = p_team_id and event_id = p_event_id and id = any(rooms);
  delete from private.field_presence where team_id = p_team_id and event_id = p_event_id
    and ((hall_id = any(halls) and (p_event_day is null or event_day=p_event_day)) or (p_kind = 'venue' and venue_id = venue));
  delete from private.field_booth_product_edits where team_id = p_team_id and event_id = p_event_id and booth_id = any(groups_);
  delete from private.field_route_migration_items where team_id = p_team_id and event_id = p_event_id and route_id in
    (select id from public.field_routes where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps));

  update private.customer_portal_demand_uploads set deleted_at = coalesce(deleted_at, now())
    where team_id = p_team_id and event_id = p_event_id and (target_task_id = any(tasks) or target_booth_id = any(booths) or target_joined_booth_id = any(groups_));
  delete from private.task_booth_request_edits where team_id = p_team_id and event_id = p_event_id and source_request_id = any(requests);
  delete from public.booth_tasks where team_id = p_team_id and event_id = p_event_id and id = any(tasks);
  delete from public.source_requests where team_id = p_team_id and event_id = p_event_id and id = any(requests);
  delete from private.customer_demands d where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and (d.event_booth_id = any(booths) or d.id = any(demands))
    and not exists(select from public.source_requests s where (s.team_id, s.event_id, s.customer_demand_id) = (d.team_id, d.event_id, d.id));
  delete from private.activity_booth_catalog_exclusions where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.activity_booth_circles where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.booth_task_notes where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_joined_booth_customer_notes where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_joined_booth_details where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_joined_order_note_images where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_booth_customer_notes where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_booth_details where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(booths);
  delete from private.demand_order_note_images where team_id = p_team_id and event_id = p_event_id and booth_id = any(booths);
  delete from private.task_joined_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps);
  delete from public.event_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps);
  delete from private.event_map_replacements where team_id = p_team_id and event_id = p_event_id and map_id = any(maps);
  delete from public.event_maps where team_id = p_team_id and event_id = p_event_id and id = any(maps);

  if p_kind = 'hall' then
    insert into private.activity_map_venues(team_id, event_id, venue_id, attached_by)
      select p_team_id, p_event_id, venue, actor from public.venues v where (v.team_id, v.id) = (p_team_id, venue)
        and v.archived_at is null and exists(select from private.event_map_halls c
          where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, p_location_id)
            and (p_event_day is null or c.event_day=p_event_day)) on conflict do nothing;
  end if;
  update private.map_drafts d set archived_at = now() where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and d.archived_at is null and (p_event_day is null or d.event_day=p_event_day) and (d.hall_id = any(halls) or d.id in
      (select c.draft_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
        and c.hall_id = any(halls) and (p_event_day is null or c.event_day=p_event_day)));
  delete from private.event_map_halls where team_id = p_team_id and event_id = p_event_id and hall_id = any(halls)
    and (p_event_day is null or event_day=p_event_day);
  update private.activity_map_templates p set removed_at = now() from private.map_draft_versions v
    where (p.team_id, p.event_id) = (p_team_id, p_event_id) and p.removed_at is null and p_event_day is null
      and (v.team_id, v.draft_id, v.revision) = (p.team_id, p.template_id, p.template_revision) and v.hall_id = any(halls)
      and not exists(select from private.event_map_halls c where (c.team_id, c.event_id, c.applied_template_id, c.applied_template_revision)
        = (p.team_id, p.event_id, p.template_id, p.template_revision));
  delete from public.template_versions v using public.map_templates t
    where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.hall_id = any(halls) and (p_event_day is null or t.id=any(templates))
      and (v.team_id, v.template_id) = (t.team_id, t.id)
      and not exists(select from public.event_maps m where m.template_version_id = v.id)
      and not exists(select from private.event_map_replacements r where r.previous_version_id = v.id or r.replacement_version_id = v.id);
  delete from public.map_templates t where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.hall_id = any(halls) and (p_event_day is null or t.id=any(templates))
      and not exists(select from public.template_versions v where v.template_id = t.id);
  if p_kind = 'venue' then
    delete from private.activity_map_venues where team_id = p_team_id and event_id = p_event_id and venue_id = venue;
  end if;
  delete from private.event_purge_locks where team_id = p_team_id and event_id = p_event_id and transaction_id = txid_current();

  -- The change and receipt reference one another, including when constraints are immediate.
  with change as (
    insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
      values (p_team_id, p_event_id, p_operation_id, cmd,
        jsonb_build_array(jsonb_build_object('entity', 'activity_map_location', 'entityId', p_location_id, 'kind', p_kind, 'action', 'remove')
          || case when p_event_day is null then '{}'::jsonb else jsonb_build_object('eventDay',p_event_day) end))
      returning revision
  )
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    select p_team_id, p_event_id, p_operation_id, actor, cmd, encode(sha256(convert_to(payload::text, 'UTF8')), 'hex'), 'accepted',
      change.revision, result || jsonb_build_object('removed', true, 'revision', change.revision::text) from change
    returning response into result;
  insert into private.map_asset_command_receipts(team_id, operation_id, actor_id, command_type, event_id, payload, result)
    values (p_team_id, p_operation_id, actor, cmd, p_event_id, payload, result);
  return result;
end;
$detach$;

-- Keep the original PostgREST signature, defaults, ACL and replay payload for older clients.
create or replace function private.detach_activity_map_location(
  p_team_id uuid, p_event_id uuid, p_kind text, p_location_id uuid, p_operation_id uuid,
  p_confirm_cascade boolean default false, p_expected_task_count integer default null
) returns jsonb language sql volatile security definer set search_path='' as $$
  select private.detach_activity_map_location(p_team_id,p_event_id,p_kind,p_location_id,p_operation_id,
    p_confirm_cascade,p_expected_task_count,null);
$$;
create function public.detach_activity_map_location(
  p_team_id uuid, p_event_id uuid, p_kind text, p_location_id uuid, p_operation_id uuid,
  p_confirm_cascade boolean, p_expected_task_count integer, p_event_day date
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.detach_activity_map_location(p_team_id,p_event_id,p_kind,p_location_id,p_operation_id,
    p_confirm_cascade,p_expected_task_count,p_event_day);
$$;

create function private.attach_event_map_hall_all_days(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_operation_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  cmd constant text:='attach_event_map_hall_all_days';
  payload jsonb:=jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id);
  result jsonb; d date; cfg jsonb;
begin
  result:=private.map_asset_replay(p_team_id,p_operation_id,actor,cmd,payload);
  if result is not null then return result; end if;
  result:='[]';
  for d in select day from public.event_days where team_id=p_team_id and event_id=p_event_id order by day loop
    cfg:=private.attach_event_map_hall_for_day(p_team_id,p_event_id,p_hall_id,gen_random_uuid(),d);
    result:=result||jsonb_build_array(cfg);
  end loop;
  if result='[]'::jsonb then
    result:=jsonb_build_array(private.attach_event_map_hall_for_day(p_team_id,p_event_id,p_hall_id,gen_random_uuid(),null));
  end if;
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,actor,cmd,p_event_id,payload,result);
  return result;
end $$;
create function public.attach_event_map_hall_all_days(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_operation_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.attach_event_map_hall_all_days(p_team_id,p_event_id,p_hall_id,p_operation_id);
$$;

-- A pending target can receive another day's activity draft without writing to the team library.
-- Stage and publish under the existing event/scope lock. Either both take effect or neither does.
create function private.copy_activity_draft_to_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
  p_source_revision integer,p_event_day date,p_operation_id uuid,p_expected_configuration_revision integer)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  actor uuid:=private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  cmd constant text:='copy_activity_draft_to_day';
  payload jsonb:=jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'sourceId',p_source_id,
    'sourceRevision',p_source_revision,'eventDay',p_event_day,'configurationRevision',p_expected_configuration_revision);
  result jsonb; source private.map_draft_versions%rowtype; cfg private.event_map_halls%rowtype;
  copied private.map_draft_versions%rowtype;
begin
  result:=private.map_asset_replay(p_team_id,p_operation_id,actor,cmd,payload);
  if result is not null then return result; end if;
  if p_event_day is null or p_expected_configuration_revision is null then
    raise exception 'Choose a target day and expected hall revision.' using errcode='22023';
  end if;
  perform private.event_effective_day(p_team_id,p_event_id,p_event_day);
  select v.* into source from private.map_drafts d join private.map_draft_versions v
    on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
    where (d.team_id,d.event_id,d.hall_id,d.id,d.revision)=(p_team_id,p_event_id,p_hall_id,p_source_id,p_source_revision)
      and d.event_day is distinct from p_event_day and d.archived_at is null for share of d;
  if not found then raise exception 'Source activity hall draft changed.' using errcode='PT409'; end if;
  select * into cfg from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id,c.event_day)
    =(p_team_id,p_event_id,p_hall_id,p_event_day) for update;
  if coalesce(cfg.revision,0)<>p_expected_configuration_revision then
    raise exception 'Target activity hall configuration changed.' using errcode='PT409';
  end if;
  if cfg.revision is null then
    insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
      values(p_team_id,p_event_id,p_hall_id,p_event_day,actor) returning * into cfg;
  end if;
  copied:=private.copy_activity_map_version(p_team_id,p_event_id,p_hall_id,p_event_day,cfg.draft_id,source.file,
    private.map_library_hall_location(p_team_id,p_hall_id,true),source.image_hash,source.image_path,
    gen_random_uuid(),actor,clock_timestamp());
  update private.event_map_halls c set draft_id=copied.draft_id
    where (c.team_id,c.event_id,c.hall_id,c.event_day)=(p_team_id,p_event_id,p_hall_id,p_event_day);
  result:=private.apply_activity_map_for_day(p_team_id,p_event_id,p_hall_id,copied.draft_id,copied.revision,
    cfg.revision,gen_random_uuid(),p_event_day);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,actor,cmd,p_event_id,payload,result);
  return result;
end $$;
create function public.copy_activity_draft_to_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
  p_source_revision integer,p_event_day date,p_operation_id uuid,p_expected_configuration_revision integer)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.copy_activity_draft_to_day(p_team_id,p_event_id,p_hall_id,p_source_id,p_source_revision,
    p_event_day,p_operation_id,p_expected_configuration_revision);
$$;

revoke all on function
  private.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer,date),
  public.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer,date),
  private.attach_event_map_hall_all_days(uuid,uuid,uuid,uuid),public.attach_event_map_hall_all_days(uuid,uuid,uuid,uuid),
  private.copy_activity_draft_to_day(uuid,uuid,uuid,uuid,integer,date,uuid,integer),
  public.copy_activity_draft_to_day(uuid,uuid,uuid,uuid,integer,date,uuid,integer)
  from public,anon,authenticated,service_role;
grant execute on function
  private.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer,date),
  public.detach_activity_map_location(uuid,uuid,text,uuid,uuid,boolean,integer,date),
  private.attach_event_map_hall_all_days(uuid,uuid,uuid,uuid),public.attach_event_map_hall_all_days(uuid,uuid,uuid,uuid),
  private.copy_activity_draft_to_day(uuid,uuid,uuid,uuid,integer,date,uuid,integer),
  public.copy_activity_draft_to_day(uuid,uuid,uuid,uuid,integer,date,uuid,integer)
  to authenticated;


alter table public.events add column if not exists map_booth_hyphenated boolean not null default false;

-- A format-only publication can also originate from an old event map with no draft.
alter table private.event_map_replacements
  alter column source_template_id drop not null,
  alter column source_template_revision drop not null,
  add constraint replacement_source_pair check ((source_template_id is null) = (source_template_revision is null));
drop trigger event_map_replacement_active_template on private.event_map_replacements;
create trigger event_map_replacement_active_template before insert on private.event_map_replacements
  for each row when (new.source_template_id is not null) execute function private.guard_active_replacement_template();

-- A relocated task can point to a different hall/day by a typed code. Pin only destinations
-- that actually resolve before recoding. This also preserves frozen-day and free-text locations.
alter table public.booth_tasks add column field_location_booth_id uuid references public.event_booths(id) on delete set null;
create index field_task_relocated_booth on public.booth_tasks(field_location_booth_id) where field_location_booth_id is not null;
create function private.clear_relocated_booth_anchor() returns trigger language plpgsql set search_path='' as $$
begin
  new.field_location_booth_id:=null;
  return new;
end $$;
revoke all on function private.clear_relocated_booth_anchor() from public,anon,authenticated,service_role;
create trigger clear_relocated_booth_anchor before update of field_location_day,field_location_hall_id,
  field_location_code,event_booth_id,field_joined_booth_id on public.booth_tasks for each row
  when ((old.field_location_day,old.field_location_hall_id,old.field_location_code,old.event_booth_id,old.field_joined_booth_id)
    is distinct from (new.field_location_day,new.field_location_hall_id,new.field_location_code,new.event_booth_id,new.field_joined_booth_id))
  execute function private.clear_relocated_booth_anchor();

-- Retain the 30k-booth view's indexed, pointwise lookups for both original and relocated tasks.
do $locations$
declare ddl text:=pg_get_viewdef('private.field_task_locations'::regclass);
  needle text:='private.demand_booth_code(t.field_location_code, target_map.numbering_rules)';
begin
  if strpos(ddl,needle)=0 then raise exception 'Unexpected field task location view'; end if;
  execute 'create or replace view private.field_task_locations as '||replace(ddl,needle,
    '(select pinned.normalized_booth_code from public.event_booths pinned where t.field_location_booth_id is not null
       and pinned.id=t.field_location_booth_id and pinned.event_map_id=target_map.id), '||needle);
end $locations$;

-- Changes and receipts reference each other. Insert both in one statement, including when
-- a client has already requested immediate constraint checking for the surrounding transaction.
create function private.record_map_preference_change(team uuid,ev uuid,actor uuid,cmd text,change jsonb,result jsonb)
returns void language sql volatile set search_path='' as $$
  with logged as (
    insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
      values(team,ev,gen_random_uuid(),cmd,jsonb_build_array(change)) returning op_id,revision
  )
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    select team,ev,l.op_id,actor,cmd,encode(sha256(convert_to(change::text,'UTF8')),'hex'),'accepted',l.revision,result
    from logged l;
$$;
revoke all on function private.record_map_preference_change(uuid,uuid,uuid,text,jsonb,jsonb) from public,anon,authenticated,service_role;

-- The caller holds the event lock. Publish a new immutable snapshot and recode the original
-- booth rows in one transaction. Historical snapshots, drafts and source requests stay intact.
create function private.reformat_event_map(m public.event_maps, fmt text, actor uuid) returns void
language plpgsql volatile security invoker set search_path='' as $$
declare
  v public.template_versions; target_template uuid; next_version uuid; rules jsonb; units jsonb;
  next_hash text; previous_setting text:=current_setting('stallrun.map_replacement',true); changed integer;
begin
  select * into strict v from public.template_versions where (team_id,id)=(m.team_id,m.template_version_id);
  rules:=jsonb_set(v.rules,'{format}',to_jsonb(fmt));
  select jsonb_agg(jsonb_set(u,'{code}',to_jsonb(
    (u->>'prefix') || case fmt when 'hyphenated' then '-' else '' end ||
    substr(u->>'code', length(u->>'prefix') + case v.rules->>'format' when 'hyphenated' then 2 else 1 end)
  )) order by ord) into units from jsonb_array_elements(v.units) with ordinality item(u,ord);
  next_hash:=encode(sha256(convert_to(private.event_map_snapshot_json(v.schema_version,v.cells,units,rules,
    v.background,v.groups,v.zoom_rule,v.label_style)::text,'UTF8')),'hex');
  select id into target_template from public.map_templates where id=v.template_id and event_id=m.event_id for update;
  if not found then
    insert into public.map_templates(team_id,hall_id,name,event_id) values(m.team_id,m.hall_id,m.name,m.event_id)
      returning id into target_template;
  end if;
  insert into public.template_versions(team_id,template_id,version,status,schema_version,cells,units,rules,
    background,groups,zoom_rule,label_style,content_hash,published_at)
  values(m.team_id,target_template,(select coalesce(max(tv.version),0)+1 from public.template_versions tv
    where tv.template_id=target_template),'published',v.schema_version,v.cells,units,rules,
    v.background,v.groups,v.zoom_rule,v.label_style,next_hash,now()) returning id into next_version;
  insert into private.event_map_replacements(team_id,event_id,map_id,previous_version_id,replacement_version_id,
    previous_map,previous_booths,replaced_by) select m.team_id,m.event_id,m.id,m.template_version_id,next_version,
      to_jsonb(m),coalesce(jsonb_agg(to_jsonb(b) order by b.id),'[]'::jsonb),actor
    from public.event_booths b where (b.team_id,b.event_id,b.event_map_id)=(m.team_id,m.event_id,m.id);
  perform set_config('stallrun.map_replacement',next_version::text,true);
  update public.event_maps set template_version_id=next_version where id=m.id;
  -- Match old and new units by their immutable snapshot order, then recode rows by their old code.
  with codes as materialized (
    select old.u->>'code' old_code, fresh.u->>'code' new_code
    from jsonb_array_elements(v.units) with ordinality old(u,i)
    join jsonb_array_elements(units) with ordinality fresh(u,i) using(i)
  )
  update public.event_booths b set normalized_booth_code=c.new_code from codes c
    where (b.team_id,b.event_id,b.event_map_id)=(m.team_id,m.event_id,m.id)
      and b.is_current_unit and b.normalized_booth_code=c.old_code;
  get diagnostics changed=row_count;
  if changed<>jsonb_array_length(units) then raise exception 'Published booth identities changed.' using errcode='PT409'; end if;
  perform set_config('stallrun.map_replacement',coalesce(previous_setting,''),true);
  update private.event_map_halls set published_version_id=next_version
    where (team_id,event_id,hall_id)=(m.team_id,m.event_id,m.hall_id) and event_day is not distinct from m.event_day
      and published_version_id=m.template_version_id;

  -- Routes keep an ID and a display label per stop. Preserve the stop order and any legacy free-form stops.
  with revised as (
    select r.id,jsonb_agg(case when b.id is null then s.stop
      else jsonb_set(s.stop,'{boothCode}',to_jsonb(b.normalized_booth_code)) end order by s.ord) stops
    from public.field_routes r cross join lateral jsonb_array_elements(r.stops) with ordinality s(stop,ord)
    left join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(m.team_id,m.event_id,m.id)
      and b.id::text=s.stop->>'boothId'
    where (r.team_id,r.event_id,r.event_map_id)=(m.team_id,m.event_id,m.id) group by r.id
  )
  update public.field_routes r set stops=x.stops,version=r.version+1,updated_by=actor,updated_at=clock_timestamp()
    from revised x where r.id=x.id and r.stops<>x.stops;
  if found then insert into public.field_route_changes(team_id,event_id,event_map_id) values(m.team_id,m.event_id,m.id); end if;
  perform private.record_map_preference_change(m.team_id,m.event_id,actor,'reformat_event_map',
    jsonb_build_object('entity','event_map','entityId',m.id,'action','upsert'),
    jsonb_build_object('mapId',m.id,'templateVersionId',next_version));
end $$;
revoke all on function private.reformat_event_map(public.event_maps,text,uuid) from public,anon,authenticated,service_role;

create function private.align_event_map_formats(team uuid, ev uuid, actor uuid, enabled boolean) returns void
language plpgsql volatile security invoker set search_path='' as $$
declare fmt text:=case when enabled then 'hyphenated' else 'compact' end; m public.event_maps;
begin
  with relocated as materialized (
    select l.task_id,l.mapped_booth_id from public.booth_tasks t join private.field_task_locations l
      on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.event_maps target on (target.team_id,target.event_id,target.id)=(team,ev,l.map_id)
    where (t.team_id,t.event_id)=(team,ev) and t.field_location_code is not null and t.field_location_booth_id is null
      and t.field_joined_booth_id is null and l.mapped_booth_id is not null and target.numbering_rules->>'format'<>fmt
  )
  update public.booth_tasks t set field_location_booth_id=r.mapped_booth_id from relocated r where t.id=r.task_id;

  -- Append to draft history. Advancing only a previously synchronized publication avoids
  -- presenting unrelated, unpublished edits as already live.
  with added as (
    insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,
      image_hash,image_path,saved_by,hall_id)
    select d.owner_id,team,d.id,d.revision+1,gen_random_uuid(),jsonb_set(v.file,'{numbering,format}',to_jsonb(fmt)),
      v.location,v.image_hash,v.image_path,actor,v.hall_id
    from private.map_drafts d join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
    where (d.team_id,d.event_id)=(team,ev) and d.archived_at is null and v.file#>>'{numbering,format}'<>fmt
    returning draft_id,revision
  ), advanced as (
    update private.map_drafts d set revision=a.revision,publication_id=null from added a
      where (d.team_id,d.event_id,d.id)=(team,ev,a.draft_id) returning d.id,d.revision
  )
  update private.event_map_halls c set published_draft_revision=a.revision
    from advanced a where (c.team_id,c.event_id,c.draft_id)=(team,ev,a.id) and c.published_draft_revision=a.revision-1;

  for m in select * from public.event_maps where (team_id,event_id)=(team,ev) and numbering_rules->>'format'<>fmt
    order by id for update loop
    perform private.reformat_event_map(m,fmt,actor);
  end loop;
end $$;
revoke all on function private.align_event_map_formats(uuid,uuid,uuid,boolean) from public,anon,authenticated,service_role;

create function private.record_activity_map_format(team uuid, ev uuid, fmt text, actor uuid) returns void
language plpgsql volatile security invoker set search_path='' as $$
declare enabled boolean:=fmt='hyphenated';
begin
  if ev is null then return; end if;
  update public.events set map_booth_hyphenated=enabled where (team_id,id)=(team,ev) and map_booth_hyphenated<>enabled;
  if not found then return; end if;
  perform private.align_event_map_formats(team,ev,actor,enabled);
  perform private.record_map_preference_change(team,ev,actor,'update_event_preferences',
    jsonb_build_object('entity','event','entityId',ev,'action','upsert','mapBoothHyphenated',enabled),
    jsonb_build_object('mapBoothHyphenated',enabled));
end $$;
revoke all on function private.record_activity_map_format(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;

-- Preserve legacy publication formats where possible. For a mixed event normalize to compact
-- while retaining every published booth ID. Events without maps or activity drafts keep the default.
do $existing$
declare x record; actor uuid;
begin
  for x in
    select team_id,event_id,bool_and(fmt='hyphenated') enabled,count(distinct fmt)>1 mixed from (
      select m.team_id,m.event_id,m.numbering_rules->>'format' fmt from public.event_maps m
      union all
      select d.team_id,d.event_id,v.file#>>'{numbering,format}' from private.map_drafts d join private.map_draft_versions v
        on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision) where d.event_id is not null and d.archived_at is null
    ) formats where fmt in ('compact','hyphenated') group by team_id,event_id
  loop
    update public.events set map_booth_hyphenated=x.enabled where (team_id,id)=(x.team_id,x.event_id);
    if x.mixed then
      select user_id into strict actor from public.team_members where team_id=x.team_id
        order by (role='owner') desc,(status='active') desc,user_id limit 1;
      perform private.align_event_map_formats(x.team_id,x.event_id,actor,x.enabled);
    end if;
  end loop;
end $existing$;

-- Extend the established five preference/read paths and insert hooks only at the success returns of
-- the existing save/publish commands. Receipt replays return earlier, without reapplying old settings.
do $integrate$
declare patch record; ddl text; body text;
begin
  for patch in select * from (values
    ('public.field_snapshot(uuid,uuid)'::regprocedure,
      '''assignmentEnabled'', e.assignment_enabled','''mapBoothHyphenated'', e.map_booth_hyphenated, ''assignmentEnabled'', e.assignment_enabled'),
    ('private.list_my_access_spaces()'::regprocedure,
      '''assignmentEnabled'', e.assignment_enabled','''mapBoothHyphenated'', e.map_booth_hyphenated, ''assignmentEnabled'', e.assignment_enabled'),
    ('private.list_team_activity_directory(uuid)'::regprocedure,
      '''assignmentEnabled'', e.assignment_enabled','''mapBoothHyphenated'', e.map_booth_hyphenated, ''assignmentEnabled'', e.assignment_enabled'),
    ('private.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text)'::regprocedure,
      'v_file:=coalesce(v_source.file,private.reconstruct_map_template_file(v_map.name,v_version));',
      'v_file:=jsonb_set(coalesce(v_source.file,private.reconstruct_map_template_file(v_map.name,v_version)),
        ''{numbering,format}'',v_map.numbering_rules->''format'');'),
    ('private.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid,text)'::regprocedure,
      E'  return private.map_draft_row(v_version);\nend;',
      E'  perform private.record_activity_map_format(p_team_id,p_event_id,p_file#>>''{numbering,format}'',v_user);\n  return private.map_draft_row(v_version);\nend;'),
    ('private.apply_activity_map_for_day_impl(uuid,uuid,uuid,uuid,integer,integer,uuid,date,boolean)'::regprocedure,
      E'  return v_result;\nend;',E'  perform private.record_activity_map_format(p_team_id,p_event_id,v_rules->>''format'',v_actor);\n  return v_result;\nend;'),
    ('private.replace_event_map(uuid,uuid,uuid,uuid,uuid,integer,uuid)'::regprocedure,
      E'  return v_result;\nend;',E'  perform private.record_activity_map_format(p_team_id,p_event_id,v_rules->>''format'',v_actor);\n  return v_result;\nend;')
  ) hooks(fn,needle,replacement) loop
    select prosrc,pg_get_functiondef(oid) into strict body,ddl from pg_proc where oid=patch.fn;
    if strpos(body,patch.needle)=0 or strpos(substr(body,strpos(body,patch.needle)+1),patch.needle)>0 then
      raise exception 'Unexpected map separator integration point in %',patch.fn;
    end if;
    execute replace(ddl,patch.needle,patch.replacement);
  end loop;
end $integrate$;

create or replace function public.update_event_preferences(p_team_id uuid,p_event_id uuid,p_preferences jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=private.member_actor(); prefs jsonb;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[actor]);
  if private.can_manage_event(p_team_id,p_event_id) is not true then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  if jsonb_typeof(p_preferences) is distinct from 'object' or p_preferences='{}'::jsonb then
    raise exception 'Expected event preferences.' using errcode='22023';
  end if;
  if exists(select from jsonb_each(p_preferences) kv where key not in
    ('assignmentEnabled','aiBoothNoteEnabled','dualDeferralEnabled','requireTaskProducts','mapBoothHyphenated')
    or jsonb_typeof(value)<>'boolean') then
    raise exception 'Invalid event preference.' using errcode='22023';
  end if;
  update public.events e set
    assignment_enabled=coalesce((p_preferences->>'assignmentEnabled')::boolean,e.assignment_enabled),
    ai_booth_note_enabled=coalesce((p_preferences->>'aiBoothNoteEnabled')::boolean,e.ai_booth_note_enabled),
    dual_deferral_enabled=coalesce((p_preferences->>'dualDeferralEnabled')::boolean,e.dual_deferral_enabled),
    require_task_products=coalesce((p_preferences->>'requireTaskProducts')::boolean,e.require_task_products),
    map_booth_hyphenated=coalesce((p_preferences->>'mapBoothHyphenated')::boolean,e.map_booth_hyphenated)
    where (e.team_id,e.id)=(p_team_id,p_event_id)
    returning jsonb_build_object('assignmentEnabled',e.assignment_enabled,'aiBoothNoteEnabled',e.ai_booth_note_enabled,
      'dualDeferralEnabled',e.dual_deferral_enabled,'requireTaskProducts',e.require_task_products,
      'mapBoothHyphenated',e.map_booth_hyphenated) into strict prefs;
  if p_preferences ? 'mapBoothHyphenated' then
    perform private.align_event_map_formats(p_team_id,p_event_id,actor,(prefs->>'mapBoothHyphenated')::boolean);
  end if;
  perform private.record_map_preference_change(p_team_id,p_event_id,actor,'update_event_preferences',
    jsonb_build_object('entity','event','entityId',p_event_id,'action','upsert')||prefs,prefs);
  return prefs;
end $$;

commit;
