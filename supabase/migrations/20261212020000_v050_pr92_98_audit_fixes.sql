-- Keep committed routing and quota configuration revisions, without logging AI requests or credentials.
create table private.platform_ai_governance_audit (
  id bigint generated always as identity primary key,
  changed_at timestamptz not null default clock_timestamp(),
  actor_id uuid, -- Null for service-side configuration without a user JWT.
  team_id uuid,  -- Null denotes the platform-wide routing settings.
  version integer not null,
  settings jsonb not null
);
alter table private.platform_ai_governance_audit enable row level security;
revoke all on private.platform_ai_governance_audit from public, anon, authenticated, service_role;

create function private.record_platform_ai_config_revision() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_table_name = 'platform_ai_settings' then
    insert into private.platform_ai_governance_audit(actor_id, version, settings)
    values (new.updated_by, new.version, jsonb_build_object(
      'model_order', new.model_order, 'enabled_models', new.enabled_models,
      'default_channel_order', new.default_channel_order, 'channel_order_by_model', new.channel_order_by_model,
      'model_overrides', new.model_overrides));
  else
    insert into private.platform_ai_governance_audit(actor_id, team_id, version, settings)
    values (auth.uid(), new.team_id, new.version, jsonb_build_object(
      'ai_enabled', new.ai_enabled, 'allowed_models', new.allowed_models,
      'allow_vision', new.allow_vision, 'monthly_call_limit', new.monthly_call_limit));
  end if;
  return null;
end $$;
revoke all on function private.record_platform_ai_config_revision() from public, anon, authenticated, service_role;

create trigger record_platform_ai_settings_update after update of version on private.platform_ai_settings
  for each row when (new.version <> old.version) execute function private.record_platform_ai_config_revision();
create trigger record_team_ai_quota_insert after insert on private.team_ai_quotas
  for each row when (new.version > 0) execute function private.record_platform_ai_config_revision();
create trigger record_team_ai_quota_update after update of version on private.team_ai_quotas
  for each row when (new.version <> old.version) execute function private.record_platform_ai_config_revision();

-- Keep the existing detach permissions, replay and scoped cleanup; replace its location counts.
create or replace function private.detach_activity_map_location(
  p_team_id uuid, p_event_id uuid, p_kind text, p_location_id uuid, p_operation_id uuid,
  p_confirm_cascade boolean default false, p_expected_task_count integer default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $detach$
declare
  actor uuid;
  payload jsonb := jsonb_build_object('eventId', p_event_id, 'kind', p_kind, 'locationId', p_location_id);
  result jsonb;
  venue uuid;
  halls uuid[];
  maps uuid[];
  booths uuid[];
  groups_ uuid[];
  tasks uuid[];
  requests uuid[];
  demands uuid[];
  receipts uuid[];
  rooms uuid[];
  messages uuid[];
  active_count integer;
  guard_reason text;
  rev bigint;
  cmd constant text := 'detach_activity_map_location';
begin
  if p_event_id is null or p_location_id is null or p_kind is null or p_kind not in ('venue', 'hall')
     or p_confirm_cascade is null or p_expected_task_count < 0 then
    raise exception 'Invalid activity location removal.' using errcode = '22023';
  end if;
  actor := private.lock_map_asset_scope(p_team_id, p_event_id, 'write');
  if p_confirm_cascade or p_expected_task_count is not null then
    payload := payload || jsonb_build_object('confirmCascade', p_confirm_cascade, 'expectedTaskCount', p_expected_task_count);
  end if;
  result := private.map_asset_replay(p_team_id, p_operation_id, actor, cmd, payload);
  if result is not null then return result; end if;

  if p_kind = 'hall' then
    select h.venue_id into venue from public.halls h where (h.team_id, h.id) = (p_team_id, p_location_id);
    halls := array[p_location_id];
  else
    select v.id into venue from public.venues v where (v.team_id, v.id) = (p_team_id, p_location_id);
    halls := array(select h.id from public.halls h where (h.team_id, h.venue_id) = (p_team_id, venue));
  end if;
  if venue is null then raise exception 'The activity location is unavailable.' using errcode = '23503'; end if;
  maps := array(select id from public.event_maps where team_id = p_team_id and event_id = p_event_id and hall_id = any(halls));
  booths := array(select id from public.event_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps));
  groups_ := booths || array(select id from private.task_joined_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(maps));
  tasks := array(select id from public.booth_tasks where team_id = p_team_id and event_id = p_event_id
                 and (field_location_hall_id = any(halls) or event_booth_id = any(booths) or field_joined_booth_id = any(groups_)));
  requests := array(select id from public.source_requests where team_id = p_team_id and event_id = p_event_id
                    and (event_booth_id = any(booths) or id in (select source_request_id from public.booth_tasks where id = any(tasks))));
  demands := array(select distinct customer_demand_id from public.source_requests
                   where id = any(requests) and customer_demand_id is not null);
  receipts := array(select id from private.field_booth_purchase_receipts where team_id = p_team_id and event_id = p_event_id
                    and (hall_id = any(halls) or booth_group_id = any(groups_) or id in
                      (select m.receipt_id from private.field_booth_purchase_members m where m.task_id = any(tasks))));
  select count(*) into active_count from public.booth_tasks where id = any(tasks) and archived_at is null;
  result := jsonb_build_object('teamId', p_team_id, 'eventId', p_event_id, 'kind', p_kind, 'locationId', p_location_id,
                               'removed', false, 'activeTaskCount', active_count);
  if exists(select from public.settlement_lines l join public.settlement_versions v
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
  if exists(select from private.field_task_locations l where (l.team_id, l.event_id) = (p_team_id, p_event_id)
            and l.task_id = any(tasks) and l.archived_at is null and not (l.hall_id = any(halls)))
     or exists(select from private.field_booth_purchase_members m where m.receipt_id = any(receipts) and not (m.task_id = any(tasks)))
     or exists(select from private.field_booth_purchase_receipts r where r.id = any(receipts)
               and not coalesce(r.hall_id = any(halls) or r.booth_group_id = any(groups_), false)
               and (r.has_booth_expense or exists(select from private.field_booth_unallocated_items u where u.receipt_id = r.id)))
     or exists(select from private.customer_demands d join public.source_requests s
               on (s.team_id, s.event_id, s.customer_demand_id) = (d.team_id, d.event_id, d.id)
               where (d.team_id, d.event_id) = (p_team_id, p_event_id) and d.event_booth_id = any(booths) and not (s.id = any(requests))) then
    return result || jsonb_build_object('reason', 'relocated_tasks');
  end if;

  -- Count distinct usable locations across all of the event's days. Historical
  -- attachments still participate in cleanup, but cannot stand in for a live hall.
  with associated_halls as (
    select c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
    union
    select m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (p_team_id, p_event_id)
    union
    select d.hall_id from private.map_drafts d where (d.team_id, d.event_id) = (p_team_id, p_event_id)
      and d.archived_at is null and d.source_template_id is null
  ), active_halls as (
    select h.id, h.venue_id from associated_halls a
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
    when (select bool_and(h.id = any(halls)) from active_halls h) then 'last_hall'
  end into guard_reason;
  if guard_reason is not null then
    return result || jsonb_build_object('reason', guard_reason);
  end if;

  if active_count > 0 and (not p_confirm_cascade or (p_expected_task_count is not null and p_expected_task_count <> active_count)) then
    return result || jsonb_build_object('reason', 'active_tasks');
  end if;

  if p_kind = 'venue' or (
    (cardinality(maps) > 0 or exists(select from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id) and c.hall_id = any(halls))
     or exists(select from private.map_drafts d where (d.team_id, d.event_id) = (p_team_id, p_event_id) and d.hall_id = any(halls) and d.archived_at is null))
    and not exists(select from public.halls h where (h.team_id, h.venue_id) = (p_team_id, venue) and h.id <> p_location_id and
        (exists(select from private.event_map_halls c where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, h.id))
         or exists(select from public.event_maps m where (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id))
         or exists(select from private.map_drafts d where (d.team_id, d.event_id, d.hall_id) = (p_team_id, p_event_id, h.id) and d.archived_at is null)))) then
    rooms := array(select id from private.field_chat_rooms where team_id = p_team_id and event_id = p_event_id and venue_id = venue and kind = 'venue');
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
                       and (map_id = any(maps) or hall_id = any(halls) or booth_id = any(groups_))));
  delete from public.field_task_notifications where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from private.field_task_comment_history where team_id = p_team_id and event_id = p_event_id and comment_id in
    (select id from public.field_task_comments where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks));
  delete from public.field_task_comments where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from private.field_task_assignments where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from private.field_deferral_outcomes where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from public.field_deferrals where team_id = p_team_id and event_id = p_event_id and task_id = any(tasks);
  delete from public.field_booth_deferrals where team_id = p_team_id and event_id = p_event_id
    and (map_id = any(maps) or hall_id = any(halls) or booth_id = any(groups_));
  delete from public.field_location_marks where team_id = p_team_id and event_id = p_event_id and (map_id = any(maps) or hall_id = any(halls) or message_id = any(messages));
  delete from private.field_chat_hall_mentions where team_id = p_team_id and event_id = p_event_id and (message_id = any(messages) or hall_id = any(halls));
  delete from private.field_chat_mentions where team_id = p_team_id and event_id = p_event_id and message_id = any(messages);
  delete from public.field_chat_messages where team_id = p_team_id and event_id = p_event_id and id = any(messages);
  delete from private.field_chat_rooms where team_id = p_team_id and event_id = p_event_id and id = any(rooms);
  delete from private.field_presence where team_id = p_team_id and event_id = p_event_id
    and (hall_id = any(halls) or (p_kind = 'venue' and venue_id = venue));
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
          where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, p_location_id)) on conflict do nothing;
  end if;
  update private.map_drafts d set archived_at = now() where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and d.archived_at is null and (d.hall_id = any(halls) or d.id in
      (select c.draft_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id) and c.hall_id = any(halls)));
  delete from private.event_map_halls where team_id = p_team_id and event_id = p_event_id and hall_id = any(halls);
  update private.activity_map_templates p set removed_at = now() from private.map_draft_versions v
    where (p.team_id, p.event_id) = (p_team_id, p_event_id) and p.removed_at is null
      and (v.team_id, v.draft_id, v.revision) = (p.team_id, p.template_id, p.template_revision) and v.hall_id = any(halls)
      and not exists(select from private.event_map_halls c where (c.team_id, c.event_id, c.applied_template_id, c.applied_template_revision)
        = (p.team_id, p.event_id, p.template_id, p.template_revision));
  delete from public.template_versions v using public.map_templates t
    where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.hall_id = any(halls)
      and (v.team_id, v.template_id) = (t.team_id, t.id)
      and not exists(select from public.event_maps m where m.template_version_id = v.id)
      and not exists(select from private.event_map_replacements r where r.previous_version_id = v.id or r.replacement_version_id = v.id);
  delete from public.map_templates t where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.hall_id = any(halls)
      and not exists(select from public.template_versions v where v.template_id = t.id);
  if p_kind = 'venue' then
    delete from private.activity_map_venues where team_id = p_team_id and event_id = p_event_id and venue_id = venue;
  end if;
  delete from private.event_purge_locks where team_id = p_team_id and event_id = p_event_id and transaction_id = txid_current();

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, cmd,
      jsonb_build_array(jsonb_build_object('entity', 'activity_map_location', 'entityId', p_location_id, 'kind', p_kind, 'action', 'remove')))
    returning revision into rev;
  result := result || jsonb_build_object('removed', true, 'revision', rev::text);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, actor, cmd, encode(sha256(convert_to(payload::text, 'UTF8')), 'hex'), 'accepted', rev, result);
  insert into private.map_asset_command_receipts(team_id, operation_id, actor_id, command_type, event_id, payload, result)
    values (p_team_id, p_operation_id, actor, cmd, p_event_id, payload, result);
  return result;
end;
$detach$;

-- Compare effective collinear settings before changing the shared route revision.
-- Keep the original command payload for receipt verification, and validate it before comparing.
create or replace function private.save_field_route(
  p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_operation_id uuid, p_route_id uuid,
  p_event_map_id uuid, p_name text, p_stops jsonb, p_style jsonb, p_visibility text,
  p_expected_version bigint, p_use_personal_style boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_actor uuid := private.field_route_actor(p_expected_user_id);
  v_hash text;
  v_result jsonb;
  v_route public.field_routes%rowtype;
  v_previous_shared_map uuid;
  v_content_changed boolean := true;
  v_manage boolean;
  curve_defaults constant jsonb := '{"collinearCurveDirection":"auto","collinearCurveAmount":35}'::jsonb;
begin
  if p_operation_id is null or p_route_id is null or p_event_map_id is null or p_name is null
    or length(btrim(p_name)) not between 1 and 80 or p_name collate "C" ~ '[[:cntrl:]]'
    or not private.valid_field_route_stops(p_event_map_id,p_stops) or not private.valid_field_route_style(p_style)
    or p_visibility is null or p_visibility not in ('shared','private') or p_expected_version < 1 then
    raise exception '路线名称、站点、样式或版本无效。' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  select private.is_team_route_admin(p_team_id,v_actor) or members_can_manage_route_visibility into v_manage
    from public.teams where id=p_team_id;
  v_hash := encode(sha256(convert_to(jsonb_build_array(p_route_id,p_event_map_id,p_name,p_stops,p_style,
    p_visibility,p_expected_version,p_use_personal_style)::text,'UTF8')),'hex');
  if not exists (select from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_event_map_id)
    and private.can_operate_event_day(p_team_id,p_event_id,v_actor,m.event_day)) then
    raise exception '无权访问目标地图。' using errcode='42501';
  end if;
  v_result := private.field_route_replay(p_team_id,p_event_id,v_actor,p_operation_id,'save',v_hash);
  if v_result is not null then
    if not exists (select from public.field_routes r where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_route_id)
      and private.can_read_field_route(p_team_id,p_event_id,r.event_map_id,r.visibility,r.owner_user_id)) then
      raise exception '当前路线已删除或无权访问。' using errcode='42501';
    end if;
    return v_result;
  end if;
  if p_expected_version is null then
    if not v_manage and p_visibility <> 'shared' then
      raise exception '当前团队设置不允许一般成员创建仅自己可见的路线，请切换为他人可见后再保存。' using errcode='42501';
    end if;
    insert into public.field_routes(id,team_id,event_id,event_map_id,name,stops,style,visibility,owner_user_id,created_by,updated_by)
      values(p_route_id,p_team_id,p_event_id,p_event_map_id,btrim(p_name),p_stops,p_style,p_visibility,v_actor,v_actor,v_actor)
      returning * into v_route;
  else
    select * into v_route from public.field_routes where id=p_route_id and (team_id,event_id)=(p_team_id,p_event_id) for update;
    if not found then raise exception '这条路线已被删除，无法保存修改。' using errcode='PT409'; end if;
    if not private.can_read_field_route(p_team_id,p_event_id,v_route.event_map_id,v_route.visibility,v_route.owner_user_id) then
      raise exception '当前路线已设为仅创建者可见或无权访问。' using errcode='42501';
    end if;
    if v_route.version <> p_expected_version then
      raise exception '这条路线已被其他成员修改，请重新读取后再保存。' using errcode='PT409';
    end if;
    v_content_changed := (btrim(p_name),p_event_map_id,p_stops,curve_defaults || p_style,p_visibility)
      is distinct from (v_route.name,v_route.event_map_id,v_route.stops,curve_defaults || v_route.style,v_route.visibility);
    if v_content_changed then
      if v_route.visibility='shared' then v_previous_shared_map := v_route.event_map_id; end if;
      if p_visibility <> v_route.visibility then
        if not v_manage then raise exception '当前团队设置不允许一般成员更改路线可见性。' using errcode='42501'; end if;
        if p_visibility='private' then v_route.owner_user_id := v_actor; end if;
      end if;
      update public.field_routes set name=btrim(p_name),event_map_id=p_event_map_id,stops=p_stops,style=p_style,
        visibility=p_visibility,owner_user_id=v_route.owner_user_id,updated_by=v_actor,version=v_route.version+1,
        updated_at=clock_timestamp() where id=p_route_id returning * into v_route;
    end if;
  end if;
  if v_content_changed and (v_route.visibility='shared' or v_previous_shared_map is not null) then
    insert into public.field_route_changes(team_id,event_id,event_map_id) values(p_team_id,p_event_id,v_route.event_map_id);
    if v_previous_shared_map <> v_route.event_map_id then
      insert into public.field_route_changes(team_id,event_id,event_map_id) values(p_team_id,p_event_id,v_previous_shared_map);
    end if;
  end if;
  if p_use_personal_style is not null then
    insert into public.field_route_user_preferences(user_id,route_id,use_personal_style) values(v_actor,p_route_id,p_use_personal_style)
      on conflict (user_id,route_id) do update set use_personal_style=excluded.use_personal_style,updated_at=excluded.updated_at;
  end if;
  v_result := jsonb_build_object('route',private.field_route_json(v_route,
    (select display_name from public.team_members where team_id=p_team_id and user_id=v_route.owner_user_id),
    (select use_personal_style from public.field_route_user_preferences where user_id=v_actor and route_id=p_route_id)));
  insert into private.field_route_command_receipts(team_id,event_id,user_id,operation_id,command_type,payload_hash,response)
    values(p_team_id,p_event_id,v_actor,p_operation_id,'save',v_hash,v_result);
  return v_result;
end $$;
