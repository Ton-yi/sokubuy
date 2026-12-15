begin;
set local lock_timeout = '5s';

alter table public.events
  add column if not exists assignment_enabled boolean not null default true,
  add column if not exists ai_booth_note_enabled boolean not null default false,
  add column if not exists dual_deferral_enabled boolean not null default false,
  add column if not exists require_task_products boolean not null default true;

alter table public.field_booth_deferrals
  add column deferral_kind text not null default 'general' check (deferral_kind in ('general','signing')),
  drop constraint field_booth_deferrals_pkey,
  add primary key (team_id,event_id,booth_id,deferral_kind);
grant select(team_id,event_id,booth_id,deferral_kind) on public.field_booth_deferrals to authenticated;

create function public.update_event_preferences(p_team_id uuid,p_event_id uuid,p_preferences jsonb)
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
  if exists(select from jsonb_each(p_preferences) kv
      where key not in ('assignmentEnabled','aiBoothNoteEnabled','dualDeferralEnabled','requireTaskProducts')
        or jsonb_typeof(value)<>'boolean') then
    raise exception 'Invalid event preference.' using errcode='22023';
  end if;
  update public.events e set
    assignment_enabled=coalesce((p_preferences->>'assignmentEnabled')::boolean,e.assignment_enabled),
    ai_booth_note_enabled=coalesce((p_preferences->>'aiBoothNoteEnabled')::boolean,e.ai_booth_note_enabled),
    dual_deferral_enabled=coalesce((p_preferences->>'dualDeferralEnabled')::boolean,e.dual_deferral_enabled),
    require_task_products=coalesce((p_preferences->>'requireTaskProducts')::boolean,e.require_task_products)
    where (e.team_id,e.id)=(p_team_id,p_event_id)
    returning jsonb_build_object('assignmentEnabled', e.assignment_enabled, 'aiBoothNoteEnabled', e.ai_booth_note_enabled,
      'dualDeferralEnabled', e.dual_deferral_enabled, 'requireTaskProducts', e.require_task_products) into strict prefs;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,gen_random_uuid(),'update_event_preferences',
      jsonb_build_array(jsonb_build_object('entity','event','entityId',p_event_id,'action','upsert')||prefs));
  return prefs;
end $$;
revoke all on function public.update_event_preferences(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.update_event_preferences(uuid,uuid,jsonb) to authenticated;

create or replace function public.field_snapshot(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select private.field_edits_snapshot(p_team_id,p_event_id) || (select jsonb_build_object('priorityMode',e.priority_mode,
    'assignmentEnabled', e.assignment_enabled, 'aiBoothNoteEnabled', e.ai_booth_note_enabled,
      'dualDeferralEnabled', e.dual_deferral_enabled, 'requireTaskProducts', e.require_task_products) from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id))
$$;

CREATE OR REPLACE FUNCTION private.list_my_access_spaces()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.member_actor();
  v_teams jsonb;
  v_events jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'name', t.name, 'role', m.role, 'membershipKind', m.membership_kind,
    'isMine', m.role in ('owner', 'admin'), 'canManage', m.role in ('owner', 'admin')
  ) order by t.name, t.id), '[]'::jsonb)
  into v_teams
  from public.teams t
  join public.team_members m on m.team_id = t.id and m.user_id = v_user
  where m.status = 'active' and m.membership_kind = 'member';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id, 'teamId', e.team_id, 'priorityMode', e.priority_mode,
      'assignmentEnabled', e.assignment_enabled, 'aiBoothNoteEnabled', e.ai_booth_note_enabled,
      'dualDeferralEnabled', e.dual_deferral_enabled, 'requireTaskProducts', e.require_task_products, 'name', e.name, 'teamName', t.name,
    'bannerPath', e.banner_path,
    'teamRole', m.role,
    'role', case when participant.role = 'owner' then 'lead' else coalesce(participant.role, 'runner') end,
    'status', private.compute_effective_event_status(e.status, bounds.starts_at, bounds.ends_at),
    'storedStatus', e.status,
    'startsAt', e.starts_at,
    'effectiveStartsAt', bounds.starts_at,
    'effectiveEndsAt', bounds.ends_at,
    'isMine', private.can_manage_event(e.team_id, e.id),
    'canManage', private.can_manage_event(e.team_id, e.id),
    'isGuest', m.membership_kind = 'event_guest',
    'membershipKind', m.membership_kind,
    'privacy', e.outsider_privacy,
    'canViewMemberProfiles', private.can_view_event_member_profiles(e.team_id, e.id)
  ) || case when participant.role = 'owner' or participant.team_role = 'owner'
    then jsonb_build_object('activityRole', 'owner') else '{}'::jsonb end
    order by coalesce(bounds.starts_at, e.starts_at) nulls last, e.name, e.id), '[]'::jsonb)
  into v_events
  from public.team_members m
  join public.events e on e.team_id = m.team_id
  join public.teams t on t.id = e.team_id
  left join lateral (
    select private.event_effective_start_at(e.team_id, e.id) as starts_at,
           private.event_effective_end_at(e.team_id, e.id) as ends_at
  ) bounds on true
  left join lateral (
    select p.role, p.team_role from private.event_participants(e.team_id, e.id) p
    where p.user_id = v_user
  ) participant on true
  where m.user_id = v_user and m.status = 'active' and
    (participant.role is not null or private.has_day_event_access(e.team_id, e.id, v_user));

  return jsonb_build_object('teams', v_teams, 'events', v_events);
end;
$function$;

CREATE OR REPLACE FUNCTION private.list_team_activity_directory(p_team_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.member_actor();
  v_name text;
  v_role text;
  v_events jsonb;
begin
  select t.name, m.role into v_name, v_role
  from public.teams t join public.team_members m on (m.team_id, m.user_id) = (t.id, v_user)
  where t.id = p_team_id and m.status = 'active' and m.membership_kind = 'member';
  if not found then raise exception 'The team directory is unavailable.' using errcode = '42501'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e.id,
    'name', e.name,
    'bannerPath', e.banner_path,
    'status', private.compute_effective_event_status(e.status, bounds.starts_at, bounds.ends_at),
    'storedStatus', e.status,
    'startsAt', e.starts_at,
    'effectiveStartsAt', bounds.starts_at,
    'effectiveEndsAt', bounds.ends_at,
    'priorityMode', e.priority_mode,
      'assignmentEnabled', e.assignment_enabled, 'aiBoothNoteEnabled', e.ai_booth_note_enabled,
      'dualDeferralEnabled', e.dual_deferral_enabled, 'requireTaskProducts', e.require_task_products,
    'days', coalesce((
      select jsonb_agg(d.day order by d.day) from public.event_days d
      where (d.team_id, d.event_id) = (e.team_id, e.id)
    ), '[]'::jsonb),
    'daySchedules', coalesce((
      select jsonb_agg(jsonb_build_object(
        'date', d.day,
        'openTime', case when d.open_time is not null then left(d.open_time::text, 5) else null end,
        'closeTime', case when d.close_time is not null then left(d.close_time::text, 5) else null end,
        'revision', d.hours_revision::text
      ) order by d.day)
      from public.event_days d
      where (d.team_id, d.event_id) = (e.team_id, e.id)
    ), '[]'::jsonb),
    'locations', coalesce((
      select jsonb_agg(jsonb_build_object('venueName', v.name, 'hallNames', location.halls) order by v.name, v.id)
      from public.venues v join (
        select place.venue_id, coalesce(jsonb_agg(distinct place.hall_name order by place.hall_name)
          filter (where place.hall_name is not null), '[]'::jsonb) as halls
        from (
          select a.venue_id, null::text as hall_name from private.activity_map_venues a
            where (a.team_id, a.event_id) = (e.team_id, e.id)
          union all
          select h.venue_id, h.name from public.halls h join (
            select c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (e.team_id, e.id)
            union
            select m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (e.team_id, e.id)
          ) linked on linked.hall_id = h.id
          where h.team_id = e.team_id and h.archived_at is null
        ) place group by place.venue_id
      ) location on location.venue_id = v.id
      where v.team_id = e.team_id and v.archived_at is null
    ), '[]'::jsonb),
    'canEnter', private.has_full_event_access(e.team_id, e.id, v_user) or private.has_day_event_access(e.team_id, e.id, v_user),
    'hasFullAccess', private.has_full_event_access(e.team_id, e.id, v_user),
    'canManage', private.can_manage_event(e.team_id, e.id),
    'canManageLifecycle', private.can_manage_event_lifecycle(e.team_id, e.id),
    'membershipMode', e.membership_mode,
    'canJoin', private.can_join_team_activity(e.team_id, e.id, v_user),
    'recordCounts', case when private.can_manage_event_lifecycle(e.team_id, e.id)
      then private.event_record_counts(e.team_id, e.id) else null end
  ) || case when private.can_join_team_activity(e.team_id, e.id, v_user) then
    jsonb_build_object('joinRole', case v_role
      when 'owner' then 'owner'
      when 'admin' then 'lead'
      when 'guest' then 'viewer'
      else 'runner'
    end)
    else '{}'::jsonb end
    order by coalesce(bounds.starts_at, e.starts_at) nulls last, e.name, e.id), '[]'::jsonb)
  into v_events
  from public.events e
  left join lateral (
    select private.event_effective_start_at(e.team_id, e.id) as starts_at,
           private.event_effective_end_at(e.team_id, e.id) as ends_at
  ) bounds on true
  where e.team_id = p_team_id;

  return jsonb_build_object(
    'teamId', p_team_id,
    'teamName', v_name,
    'teamRole', v_role,
    'canManage', v_role in ('owner', 'admin'),
    'events', v_events
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.customer_portal_snapshot(p_token text, p_catalog_mode text DEFAULT 'full'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_link private.customer_portal_links := private.customer_portal_resolve(p_token, false);
  v_policy jsonb; v_notice jsonb;
  v_event public.events;
  v_closed boolean; v_finalized boolean; v_edit boolean;
  v_allow_realtime boolean; v_cutoff_locked boolean; v_show_quick_presets boolean;
  v_show_event_name boolean := true;
  v_quick_presets jsonb;
  v_write_lock text; v_has_valid_name boolean;
  identity jsonb;
  v_customer text; v_days jsonb; v_catalog_days jsonb; v_frozen jsonb; v_tasks jsonb; v_chat_rooms jsonb;
begin
  if p_catalog_mode is null or p_catalog_mode not in ('full','sparse') then
    raise exception 'Unknown catalog mode.' using errcode='22023';
  end if;
  if v_link.last_accessed_at is null or v_link.last_accessed_at < clock_timestamp() - interval '60 seconds'
    or not exists(select from private.customer_portal_events where link_id = v_link.id and event_kind = 'portal_accessed'
    and occurred_at >= clock_timestamp() - interval '5 minutes') then
    v_link := private.customer_portal_lock_for_access(v_link);
    if v_link.last_accessed_at is null or v_link.last_accessed_at < clock_timestamp() - interval '60 seconds' then
      update private.customer_portal_links set last_accessed_at = clock_timestamp() where id = v_link.id and revoked_at is null;
    end if;
    if not exists(select from private.customer_portal_events where link_id = v_link.id and event_kind = 'portal_accessed'
      and occurred_at >= clock_timestamp() - interval '5 minutes') then
      perform private.customer_portal_audit(v_link, 'portal_accessed', null, '{}');
    end if;
  end if;
  v_policy := private.customer_portal_effective_field_policy(v_link);
  v_notice := private.customer_portal_effective_notice(v_link);
  select * into strict v_event from public.events where (team_id, id) = (v_link.team_id, v_link.event_id);
  if v_link.source_intake_id is not null then
    select coalesce(i.show_event_name, true) into v_show_event_name
    from private.customer_portal_intake_links i
    where (i.team_id, i.event_id, i.id) = (v_link.team_id, v_link.event_id, v_link.source_intake_id);
    v_show_event_name := coalesce(v_show_event_name, true);
  end if;
  identity := private.event_customer_identity_json(v_link.team_id, v_link.event_id, v_link.customer_id);
  v_customer := identity->>'displayName';
  v_closed := v_event.status in ('closed', 'archived');
  v_finalized := exists(select from public.settlement_versions where (team_id, event_id) = (v_link.team_id, v_link.event_id) and status = 'finalized');
  v_allow_realtime := private.customer_portal_effective_allow_realtime_import(v_link);
  v_cutoff_locked := private.customer_portal_effective_cutoff_locked(v_link);
  v_show_quick_presets := private.customer_portal_effective_show_product_quick_presets(v_link);
  v_write_lock := case
    when v_closed then 'event_closed'
    when v_finalized then 'event_finalized'
    when v_cutoff_locked then 'cutoff_locked'
    when v_event.status in ('active', 'settling') and not v_allow_realtime then 'realtime_import_disabled'
  end;
  v_has_valid_name := private.customer_portal_valid_customer_name(v_customer) is not null;
  v_edit := v_link.access_mode = 'editable' and v_write_lock is null;
  v_quick_presets := case when v_edit and v_show_quick_presets
    then private.team_product_quick_presets_public_json(v_link.team_id)
    else '[]'::jsonb
  end;
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_days from public.event_days where (team_id, event_id) = (v_link.team_id, v_link.event_id);
  v_catalog_days := case when v_days = '[]'::jsonb then '[null]'::jsonb else v_days end;
  select coalesce(jsonb_agg(day order by day), '[]'::jsonb) into v_frozen from jsonb_array_elements_text(v_catalog_days) d(day)
    where private.field_settlement_day_frozen(v_link.team_id, v_link.event_id, day::date);

  select coalesce(jsonb_agg(jsonb_build_object(
    'roomId', r.id, 'kind', r.kind, 'eventDay', r.event_day, 'venueId', r.venue_id,
    'label', coalesce(r.custom_name, case r.kind when 'main' then '主聊天室' when 'day' then '当天聊天室' else v.name end),
    'permission', cp.permission,
    'canSend', (cp.permission = 'write' and v_has_valid_name and not v_closed)
  ) order by case r.kind when 'main' then 0 when 'day' then 1 else 2 end, r.event_day nulls first, v.name nulls first, r.id), '[]'::jsonb)
  into v_chat_rooms
  from private.customer_portal_effective_chat_permissions(v_link) cp
  join private.field_chat_rooms r on (r.team_id, r.event_id, r.id) = (v_link.team_id, v_link.event_id, cp.room_id)
  left join public.venues v on (v.team_id, v.id) = (r.team_id, r.venue_id);

  with customer_items as materialized (
    select t, r, q.item_name, q.quantity_requested, q.reference_unit_price_minor, q.max_unit_price_minor, q.priority, q.note
    from public.booth_tasks t join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    join private.task_booth_effective_requests q on (q.team_id, q.event_id, q.id) = (r.team_id, r.event_id, r.id)
    where (t.team_id, t.event_id, q.customer_id) = (v_link.team_id, v_link.event_id, v_link.customer_id) and t.archived_at is null
  ), customer_tasks as materialized (
    select item.*,loc.l from customer_items item
    cross join lateral (
      select l from private.field_task_locations l
      where (l.team_id,l.event_id,l.task_id)=(v_link.team_id,v_link.event_id,(item.t).id) offset 0
    ) loc
  ), settled_days as (
    select distinct (ct.l).event_day from customer_tasks ct
  ), settled_heads as materialized (
    select d.event_day, h.lines, h.created_at from settled_days d
    cross join lateral private.field_settlement_head(v_link.team_id, v_link.event_id, d.event_day) h
  ), settled_lines as materialized (
    select h.event_day, h.created_at, (line->>'taskId')::uuid task_id, (line->>'requestId')::uuid request_id, line
    from settled_heads h cross join lateral jsonb_array_elements(h.lines) as entries(line)
    where not (line ?| array['boothExpenseId', 'unallocatedItemId'])
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId', (ct.t).id, 'taskVersion', (ct.t).version::text, 'requestId', (ct.r).id, 'eventBoothId', (ct.l).booth_group_id, 'eventMapId', coalesce((ct.l).map_id::text, ''),
    'boothIsMapped', (ct.l).mapped_booth_id is not null, 'eventDay', (ct.l).event_day, 'venueName', v.name, 'hallName', h.name,
    'boothCode', (ct.l).booth_code, 'boothName', c.booth_name, 'boothInfoUrl', case when (ct.l).mapped_booth_id is not null then
      private.booth_group_info_url((ct.l).team_id, (ct.l).event_id, (ct.l).booth_group_id) end,
    'sourceType', (ct.r).source_type, 'externalOrderId', (ct.r).external_order_id, 'externalItemId', (ct.r).external_item_id,
    'itemName', ct.item_name, 'quantityRequested', ct.quantity_requested, 'unitLabel', coalesce((ct.r).unit_label, '件'),
    'referenceUnitPriceMinor', ct.reference_unit_price_minor, 'maxUnitPriceMinor', ct.max_unit_price_minor, 'priority', ct.priority, 'note', ct.note,
    'demandImages', private.customer_portal_task_demand_images(ct.t, v_link),
    'externalImages', private.customer_portal_images(ct.t, ct.r, ct.l), 'executionStatus', (ct.t).execution_status,
    'resultStatus', case when sl.line is not null then sl.line->>'resultStatus' else (ct.t).result_status end, 'provisional', (ct.t).provisional_result,
    'purchase', case when sl.line is not null then jsonb_build_object('quantity', (sl.line->>'quantity')::integer,
      'unitPriceMinor', (sl.line->>'unitPriceMinor')::bigint, 'amountMinor', (sl.line->>'actualMinor')::bigint,
      'resultStatus', sl.line->>'resultStatus', 'recordedAt', coalesce(p.recorded_at, (sl.line->>'boughtAt')::timestamptz, sl.created_at))
    when p.id is not null then jsonb_build_object('quantity', coalesce(x.quantity, p.quantity),
      'unitPriceMinor', case when x.revision is not null then x.unit_price_minor else p.unit_price_minor end,
      'amountMinor', case when x.revision is not null then x.amount_minor else p.amount_minor end,
      'resultStatus', coalesce(x.result_status, p.result_status), 'recordedAt', p.recorded_at) end,
    'pendingAllocation', exists(select from private.field_booth_purchase_members m join private.field_booth_purchase_receipts b on b.id = m.receipt_id
      where (b.team_id, b.event_id, m.task_id) = ((ct.t).team_id, (ct.t).event_id, (ct.t).id) and m.active and m.quantity is null),
    'settlementFrozen', private.field_settlement_day_frozen((ct.t).team_id, (ct.t).event_id, (ct.l).event_day),
    'settlementLocationLocked', private.field_settlement_pending_arrival((ct.t).team_id, (ct.t).event_id, (ct.t).id, (ct.l).event_day),
    'locked', reason.value is not null, 'lockReason', reason.value,
    'priorityLocked', reason.value is not null or ((ct.r).customer_demand_id is not null
      and private.customer_portal_demand_priority_locked(v_link, (ct.r).customer_demand_id)))
    || case when (ct.l).joined_booth_id is null then '{}'::jsonb else jsonb_build_object('joinedBoothIds', (ct.l).joined_booth_ids,
      'joinedBoothCodes', (ct.l).joined_booth_codes) end order by (ct.l).event_day, h.name, (ct.l).booth_code, (ct.t).id), '[]'::jsonb) into v_tasks
  from customer_tasks ct
  join public.halls h on (h.team_id, h.id) = ((ct.l).team_id, (ct.l).hall_id) join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
  left join private.activity_booth_circles c on (c.team_id, c.event_id, c.event_booth_id) = ((ct.l).team_id, (ct.l).event_id, (ct.l).mapped_booth_id)
    and c.joined_booth_id is not distinct from (ct.l).joined_booth_id
  left join private.field_latest_purchases(v_link.team_id, v_link.event_id) p on p.task_id = (ct.t).id
  left join settled_lines sl on sl.event_day is not distinct from (ct.l).event_day and sl.task_id = (ct.t).id and sl.request_id = (ct.r).id
  left join lateral (select e.* from private.field_reconciliation_entries e where
    (e.team_id, e.event_id, e.task_id, e.purchase_record_id) = ((ct.t).team_id, (ct.t).event_id, (ct.t).id, p.id) and e.action = 'confirm'
    order by e.revision desc limit 1) x on true
  cross join lateral (select private.customer_portal_task_lock_reason((ct.t).team_id, (ct.t).event_id, ct.t, (ct.l).event_day) value) reason;

  return jsonb_build_object(
    'portal', jsonb_build_object(
      'chatImagesSupported', true,
      'linkId', v_link.id,
      'showEventName', v_show_event_name,
      'eventName', case when v_show_event_name then v_event.name else '' end,
      'eventStatus', case when v_event.status = 'settling' then 'active' else v_event.status end,
      'identity', identity || jsonb_build_object(
        'canEditIdentity', not v_closed and not v_finalized
          and not private.event_customer_has_frozen_tasks(v_link.team_id, v_link.event_id, v_link.customer_id)
      ),
      'recoveryPin', jsonb_build_object(
        'enabled', v_link.recovery_pin_hash is not null,
        'updatedAt', v_link.recovery_pin_updated_at,
        'locked', v_link.recovery_pin_locked_at is not null,
        'fromPublicIntake', v_link.source_intake_id is not null
      ),
      'eventClosed', v_closed,
      'eventFinalized', v_finalized,
      'customerName', v_customer,
      'accessMode', v_link.access_mode,
      'effectiveCanEdit', v_edit,
      'allowRealtimeImport', v_allow_realtime,
      'cutoffLocked', v_cutoff_locked,
      'showProductQuickPresets', v_show_quick_presets,
      'productQuickPresets', v_quick_presets,
      'writeLockReason', v_write_lock,
      'hasValidCustomerName', v_has_valid_name,
      'chatRooms', v_chat_rooms,
      'priorityMode', v_event.priority_mode,
      'allowedPriorities', private.customer_portal_effective_allowed_priorities(v_event.priority_mode, v_policy),
      'fieldPolicy', v_policy,
      'notice', v_notice,
      'expiresAt', v_link.expires_at,
      'tokenHint', v_link.token_hint,
      'revision', v_event.last_revision::text,
      'days', v_days,
      'frozenDays', v_frozen
    ) || case when v_event.ai_booth_note_enabled then jsonb_build_object('aiBoothNoteEnabled',true) else '{}'::jsonb end,
    'tasks', v_tasks,
    'catalog', case when v_edit and coalesce((v_policy->>'allowAdd')::boolean, true) then
      private.customer_portal_catalog_mode(
        v_link.team_id, v_link.event_id, v_catalog_days,
        coalesce((v_policy->>'referenceUnitPriceMinor') is distinct from 'hidden', true), p_catalog_mode='sparse'
      ) end
  );
end $function$;

create or replace view private.field_booth_deferral_entries as
select d.team_id,d.event_id,d.id as delivery_id,coalesce(l.task_id,d.id) as task_id,
  d.booth_id,d.event_day,coalesce(l.map_id,d.map_id) as map_id,coalesce(l.booth_code,d.booth_code) as booth_code,
  d.recipient_id,d.due_at,d.lead_minutes,d.message_template,d.signing_note,
  d.audience_kind,d.audience_user_id,d.audience_venue_id,d.revision,d.resolution,d.resolved_at,false as legacy,d.deferral_kind
from public.field_booth_deferrals d
left join lateral (
  -- As in the snapshot reader, anchor uncorrected tasks by their physical
  -- booth and use the partial index on corrected tasks for relocated entries.
  with anchors(source_id) as (
    select d.booth_id union
    select j.booth_a_id from private.task_joined_booths j
    where (j.team_id,j.event_id,j.id)=(d.team_id,d.event_id,d.booth_id)
  ), candidates as materialized (
    select t.id from anchors a join public.booth_tasks t
      on (t.team_id,t.event_id,t.event_booth_id)=(d.team_id,d.event_id,a.source_id)
    where t.archived_at is null and t.field_location_code is null
    union all
    select t.id from public.booth_tasks t
    where (t.team_id,t.event_id)=(d.team_id,d.event_id) and t.archived_at is null
      and t.field_location_code is not null and (t.field_location_day is null or t.field_location_day=d.event_day)
  )
  select l.task_id,l.map_id,l.booth_code
  from candidates c join private.field_task_locations l
    on (l.team_id,l.event_id,l.task_id)=(d.team_id,d.event_id,c.id)
  where l.booth_group_id=d.booth_id and l.event_day is not distinct from d.event_day
  order by l.task_id limit 1
) l on true
union all
select d.team_id,d.event_id,
  case when exists(select 1 from public.field_booth_deferrals n where n.id=d.task_id)
    then md5('legacy-field-reminder/'||d.task_id::text)::uuid else d.task_id end,
  d.task_id,l.booth_group_id,l.event_day,l.map_id,l.booth_code,
  d.recipient_id,d.due_at,d.lead_minutes,d.message_template,d.signing_note,
  d.audience_kind,d.audience_user_id,d.audience_venue_id,d.revision,o.resolution,o.resolved_at,true,'general'::text
from public.field_deferrals d
join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(d.team_id,d.event_id,d.task_id)
left join private.field_deferral_outcomes o on (o.team_id,o.event_id,o.task_id,o.terminal_revision)=(d.team_id,d.event_id,d.task_id,d.revision)
where l.archived_at is null and (d.removed_at is null or o.task_id is not null);

CREATE OR REPLACE FUNCTION private.get_field_booth_deferrals(p_team_id uuid, p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid := private.member_actor();
  v_manage boolean;
  v_full boolean;
  v_allowed_days date[];
  v_reminder_days date[];
begin
  if not private.can_write_field_deferrals(p_team_id, p_event_id, v_actor) then
    raise exception 'Activity unavailable.' using errcode = '42501';
  end if;
  v_manage := coalesce((private.member_access(p_team_id, p_event_id, v_actor)->>'canManage')::boolean, false);
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_actor) sc;
  if v_full then
    v_reminder_days := null;
  elsif coalesce(cardinality(v_allowed_days), 0) > 0 then
    select coalesce(array_agg(distinct day_val), '{}'::date[]) into v_reminder_days
    from (
      select unnest(v_allowed_days) as day_val
      union
      select calendar.day
      from private.event_day_visibility v
      join public.event_days calendar on (calendar.team_id, calendar.event_id) = (v.team_id, v.event_id)
      where (v.team_id, v.event_id, v.user_id) = (p_team_id, p_event_id, v_actor)
        and (v.all_days or calendar.day = any(v.days))
    ) d;
  else
    v_reminder_days := '{}'::date[];
  end if;

  return (
    with booth_raw as materialized (
      select d.*
      from public.field_booth_deferrals d
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)
        and (v_full or d.event_day = any(v_reminder_days))
    ),
    -- An uncorrected joined task is anchored on booth_a by the request FK.
    -- A correction may inherit its original day or hall and may normalize its
    -- code under the target map's rules. Resolve those candidates in the view.
    anchors as materialized (
      select booth_id as source_id from booth_raw
      union
      select j.booth_a_id from booth_raw d join private.task_joined_booths j
        on (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, d.booth_id)
    ),
    candidate_tasks as materialized (
      select t.id from anchors a join public.booth_tasks t
        on (t.team_id, t.event_id, t.event_booth_id) = (p_team_id, p_event_id, a.source_id)
      where t.archived_at is null and t.field_location_code is null
      union all
      select t.id from public.booth_tasks t
      where (t.team_id, t.event_id) = (p_team_id, p_event_id) and t.archived_at is null
        and t.field_location_code is not null and exists (select from booth_raw d
          where t.field_location_day is null or d.event_day = t.field_location_day)
    ),
    booth_locs as materialized (
      select distinct on (d.booth_id, d.event_day)
        d.booth_id as booth_group_id, d.event_day, l.task_id, l.map_id, l.booth_code
      from candidate_tasks t join private.field_task_locations l
        on (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, t.id)
      join booth_raw d on d.booth_id = l.booth_group_id and l.event_day is not distinct from d.event_day
      order by d.booth_id, d.event_day, l.task_id
    ),
    legacy_raw as materialized (
      select d.team_id, d.event_id, d.task_id, d.recipient_id, d.due_at, d.lead_minutes,
        d.message_template, d.signing_note, d.audience_kind, d.audience_user_id, d.audience_venue_id,
        d.revision, o.resolution, o.resolved_at
      from public.field_deferrals d
      left join private.field_deferral_outcomes o
        on (o.team_id, o.event_id, o.task_id, o.terminal_revision) = (d.team_id, d.event_id, d.task_id, d.revision)
      where (d.team_id, d.event_id) = (p_team_id, p_event_id)
        and (d.removed_at is null or o.task_id is not null)
    ),
    entries as materialized (
      select d.team_id, d.event_id, d.id as delivery_id, coalesce(l.task_id, d.id) as task_id,
        d.booth_id, d.event_day, coalesce(l.map_id, d.map_id) as map_id, coalesce(l.booth_code, d.booth_code) as booth_code,
        d.recipient_id, d.due_at, d.lead_minutes, d.message_template, d.signing_note,
        d.audience_kind, d.audience_user_id, d.audience_venue_id, d.revision, d.resolution, d.resolved_at,
        false as legacy, d.deferral_kind
      from booth_raw d
      left join booth_locs l on l.booth_group_id = d.booth_id and l.event_day is not distinct from d.event_day
      union all
      select d.team_id, d.event_id,
        case when exists (select 1 from public.field_booth_deferrals n where n.id = d.task_id)
          then md5('legacy-field-reminder/' || d.task_id::text)::uuid else d.task_id end as delivery_id,
        d.task_id, l.booth_group_id as booth_id, l.event_day, l.map_id, l.booth_code,
        d.recipient_id, d.due_at, d.lead_minutes, d.message_template, d.signing_note,
        d.audience_kind, d.audience_user_id, d.audience_venue_id, d.revision, d.resolution, d.resolved_at,
        true as legacy, 'general'::text as deferral_kind
      from legacy_raw d
      join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (d.team_id, d.event_id, d.task_id)
      where l.archived_at is null
        and (v_full or l.event_day = any(v_reminder_days))
    ),
    venue_checks as materialized (
      select vs.event_day, vs.audience_venue_id,
        coalesce(v_actor = any(private.event_day_venue_members(p_team_id, p_event_id, vs.event_day, vs.audience_venue_id)), false) as in_venue
      from (select distinct event_day, audience_venue_id from entries where audience_kind = 'venue') vs
    ),
    records as (
      select
        jsonb_agg(jsonb_build_object(
          'taskId', d.task_id, 'deferralId', d.delivery_id, 'boothId', d.booth_id, 'eventDay', d.event_day, 'legacy', d.legacy, 'deferralKind', d.deferral_kind,
          'dueAt', d.due_at, 'leadMinutes', d.lead_minutes, 'messageTemplate', d.message_template, 'signingNote', d.signing_note,
          'recipientId', d.recipient_id, 'recipientName', tm.display_name, 'revision', d.revision::text, 'boothCode', d.booth_code, 'itemName', '返摊',
          'audience', jsonb_strip_nulls(jsonb_build_object('kind', d.audience_kind, 'userId', d.audience_user_id, 'venueId', d.audience_venue_id)),
          'audienceLabel', case d.audience_kind when 'all' then '全体成员' when 'person' then target.display_name when 'venue' then v.name else tm.display_name end,
          'notifyMe', case d.audience_kind
            when 'all' then true
            when 'person' then d.audience_user_id = v_actor
            when 'venue' then coalesce(vc.in_venue, false)
            else d.recipient_id = v_actor end,
          'canEdit', (v_full or coalesce(d.event_day = any(v_allowed_days), false)) and (d.recipient_id = v_actor or v_manage)
        ) order by d.due_at, d.delivery_id) filter (where d.resolution is null) as rows,
        jsonb_agg(jsonb_build_object(
          'taskId', d.task_id, 'deferralId', d.delivery_id, 'boothId', d.booth_id, 'eventDay', d.event_day, 'legacy', d.legacy, 'deferralKind', d.deferral_kind,
          'resolution', d.resolution, 'resolvedAt', d.resolved_at, 'signingNote', d.signing_note
        ) order by d.resolved_at desc)
          filter (where d.resolution is not null and (v_full or coalesce(d.event_day = any(v_allowed_days), false))) as outcomes
      from entries d
      join public.team_members tm on (tm.team_id, tm.user_id) = (d.team_id, d.recipient_id)
      left join public.team_members target on (target.team_id, target.user_id) = (d.team_id, d.audience_user_id)
      left join public.venues v on (v.team_id, v.id) = (d.team_id, d.audience_venue_id)
      left join venue_checks vc on d.audience_kind = 'venue'
        and vc.event_day is not distinct from d.event_day and vc.audience_venue_id = d.audience_venue_id
    )
    select jsonb_build_object(
      'teamId', e.team_id, 'eventId', e.id, 'userId', v_actor, 'startsAt', e.starts_at, 'endsAt', e.ends_at,
      'scheduleRevision', e.field_schedule_revision::text, 'canManage', v_manage, 'canWrite', true,
      'serverNow', statement_timestamp(),
      'rows', coalesce(records.rows, '[]'::jsonb), 'outcomes', coalesce(records.outcomes, '[]'::jsonb)
    )
    from public.events e cross join records
    where (e.team_id, e.id) = (p_team_id, p_event_id)
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.get_field_sync_watermarks(p_team_id uuid, p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := private.member_actor();
  result jsonb;
begin
  select jsonb_build_object(
    'event_revision', e.last_revision, 'schedule_revision', e.field_schedule_revision,
    'field_data_watermark', md5(jsonb_build_array(coalesce(v.field_data, 0), coalesce(t.field_data, 0),
      e.last_revision, e.name, e.status, e.priority_mode, e.membership_mode,
      e.assignment_enabled, e.ai_booth_note_enabled, e.dual_deferral_enabled, e.require_task_products,
      extract(epoch from e.starts_at), extract(epoch from e.ends_at))::text),
    'marks_watermark', md5(jsonb_build_array(coalesce(v.marks, 0), coalesce(t.marks, 0), e.membership_mode)::text),
    'routes_watermark', md5(jsonb_build_array(coalesce(v.routes, 0), coalesce(t.routes, 0), e.membership_mode,
      team.members_can_manage_route_visibility, team.members_can_delete_routes, pref.style)::text),
    'deferrals_watermark', md5(jsonb_build_array(coalesce(v.deferrals, 0), coalesce(t.deferrals, 0), e.membership_mode,
      e.dual_deferral_enabled, e.field_schedule_revision, extract(epoch from e.starts_at), extract(epoch from e.ends_at))::text)
  ) into result
  from public.events e
  join public.teams team on team.id = e.team_id
  cross join private.event_user_day_scope(p_team_id, p_event_id, actor) access
  left join public.user_field_route_style_defaults pref on pref.user_id = actor
  left join private.field_sync_versions v on (v.team_id, v.event_id) = (e.team_id, e.id)
  left join private.field_sync_versions t on t.team_id = e.team_id and t.event_id is null
  where (e.team_id, e.id) = (p_team_id, p_event_id)
    and (access.has_full or cardinality(access.allowed_days) > 0);
  if not found then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  return result;
end;
$function$;

-- Completion callers resolve reminders after all receipt writes succeed. A nested
-- purchase must not auto-resolve the sibling slot during resolve_complete.
CREATE OR REPLACE FUNCTION private.complete_field_booth_tasks(p_team_id uuid, p_event_id uuid, p_actor uuid, p_operation_id uuid, p_booth_id uuid, p_event_day date, p_digest text, p_skip_completed_edits boolean DEFAULT false)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_open_recorded_ids uuid[]; v_unrecorded_ids uuid[]; v_unrecorded_done_ids uuid[];
  v_staged_ids uuid[]; v_staged_count integer:=0; v_ambiguous boolean;
  v_staged_purchase jsonb; v_purchase_record jsonb; v_op uuid;
  v_changes jsonb; v_revision bigint; v_task_id uuid;
begin
  with roster as materialized (
    select t.id, t.execution_status,
      (p.task_id is not null or exists(select 1 from private.field_booth_purchase_members m
        where m.task_id=t.id and m.active and m.quantity is null)) as has_purchase_fact
    from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
    left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id)
      and l.event_day is not distinct from p_event_day and l.archived_at is null
  )
  select array_agg(id) filter(where execution_status<>'done' and has_purchase_fact),
    array_agg(id) filter(where not has_purchase_fact),
    array_agg(id) filter(where execution_status='done' and not has_purchase_fact)
  into v_open_recorded_ids,v_unrecorded_ids,v_unrecorded_done_ids
  from roster having count(*)>0;
  if not found then return 0; end if;

  if exists(select 1 from private.field_booth_product_edits ed
      where (ed.team_id,ed.event_id,ed.booth_id)=(p_team_id,p_event_id,p_booth_id)
        and ed.event_day is not distinct from p_event_day) then
    if exists (
      select from private.field_edit_products(p_team_id,p_event_id,p_booth_id,p_event_day) g
      join private.field_booth_product_edits ed on (ed.team_id,ed.event_id,ed.booth_id)=(p_team_id,p_event_id,p_booth_id)
        and ed.event_day is not distinct from p_event_day and ed.roster <> '{}'::jsonb and ed.roster <@ g.roster
        and (ed.product_key,ed.roster) is distinct from (g.product_key,g.roster)
    ) then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    select array_agg(id) into v_staged_ids
    from private.field_edit_products(p_team_id,p_event_id,p_booth_id,p_event_day) g
    join private.field_booth_product_edits ed on (ed.team_id,ed.event_id,ed.booth_id,ed.product_key,ed.roster)
      =(p_team_id,p_event_id,p_booth_id,g.product_key,g.roster) and ed.event_day is not distinct from p_event_day
    cross join lateral unnest(g.task_ids) ids(id);
  end if;
  if p_skip_completed_edits and v_open_recorded_ids is null and v_unrecorded_ids is null then return 0; end if;
  if v_staged_ids is null and v_open_recorded_ids is null and v_unrecorded_ids is null then return 0; end if;
  if exists(select 1 from public.events where (team_id,id)=(p_team_id,p_event_id) and status in ('closed','archived'))
    or exists(select 1 from public.settlement_versions where (team_id,event_id)=(p_team_id,p_event_id) and status='finalized')
    or private.field_settlement_day_frozen(p_team_id,p_event_id,p_event_day) then
    raise exception 'Event or settlement closed.' using errcode='23514';
  end if;
  if v_staged_ids is not null then
    select array_agg(id) into v_open_recorded_ids from unnest(v_open_recorded_ids) ids(id)
      where not (id=any(v_staged_ids));
  end if;

  -- Reopened purchases and pending allocations already own their quantities and amounts.
  if v_open_recorded_ids is not null then
    v_op:=coalesce(case when v_unrecorded_ids is null and v_staged_ids is null then p_operation_id end,gen_random_uuid());
    update public.booth_tasks set execution_status='done', version=version+1, updated_at=now()
      where id=any(v_open_recorded_ids);
    select jsonb_agg(jsonb_build_object('entity','booth_task','entityId',id,'action','upsert','eventDay',p_event_day) order by id)
      into v_changes from unnest(v_open_recorded_ids) ids(id);
    insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
      values(p_team_id,p_event_id,v_op,'field_booth_complete',v_changes) returning revision into v_revision;
    insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
      values(p_team_id,p_event_id,v_op,p_actor,'field_booth_complete',
        coalesce(p_digest,encode(sha256(convert_to(v_changes::text,'UTF8')),'hex')),'accepted',v_revision,
        jsonb_build_object('operationId',v_op,'boothId',p_booth_id,'changedCount',cardinality(v_open_recorded_ids)));
    foreach v_task_id in array v_open_recorded_ids loop
      perform private.enqueue_field_task_notifications(p_team_id,p_event_id,v_task_id,v_op,p_actor,
        private.field_task_assignees_for_notification(p_team_id,p_event_id,v_task_id),'progress','指派给你的摊位任务已完成。');
    end loop;
  end if;

  if v_staged_ids is not null then
    -- On an already-done booth the writer would otherwise replace every product. Restrict
    -- the editable roster to the matched groups, keeping their fingerprint and versions.
    update public.booth_tasks set execution_status='assigned' where id=any(v_staged_ids) and execution_status='done';
    v_staged_purchase:=private.field_product_edit_receipt(p_team_id,p_event_id,p_booth_id,p_event_day);
    if v_staged_purchase is null then raise exception 'Staged product roster changed.' using errcode='PT409'; end if;
    if v_staged_purchase->'needsQuantity'='true'::jsonb then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    v_staged_purchase:=v_staged_purchase-'needsQuantity';
    perform private.record_field_booth_purchase_before_deferral_sync(p_team_id,p_event_id,p_actor,coalesce(p_operation_id,gen_random_uuid()),
      (v_staged_purchase#>>'{lines,0,taskId}')::uuid,v_staged_purchase);
    v_staged_count:=jsonb_array_length(v_staged_purchase->'lines');
    -- Staged receipts cover outstanding members. Repair historical done siblings separately.
    select array_agg(id) into v_unrecorded_ids from unnest(v_unrecorded_done_ids) ids(id)
      where not exists(select 1 from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=ids.id)
        and not exists(select 1 from private.field_booth_purchase_members m where m.task_id=ids.id and m.active and m.quantity is null);
    v_unrecorded_done_ids:=v_unrecorded_ids;
  end if;
  if v_unrecorded_ids is not null then
    if exists(select 1 from public.booth_tasks where id=any(v_unrecorded_ids) and provisional_result='partial') then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    -- The receipt writer selects outstanding rows. Include historical done rows with missing facts
    -- in that roster without consuming a version before it validates and materializes the receipt.
    update public.booth_tasks set execution_status='assigned' where id=any(v_unrecorded_done_ids);
    with lines as (
      select bt.id,bt.version,d.quantity_requested,coalesce(bt.provisional_result='unavailable',false) unavailable,
        g.wire_key,g.consensus_price as price
      from private.field_booth_product_groups_for_tasks(p_team_id,p_event_id,v_unrecorded_ids) g
      join public.booth_tasks bt on bt.id=g.task_id
      join private.task_booth_effective_requests d on (d.team_id,d.event_id,d.id)=(bt.team_id,bt.event_id,bt.source_request_id)
    ), products as (
      select wire_key,price,sum(quantity_requested) requested,case when bool_and(unavailable) then 0 else sum(quantity_requested) end qty,
        bool_or(unavailable) and not bool_and(unavailable) ambiguous
      from lines group by wire_key,price
    )
    select bool_or(ambiguous),jsonb_build_object('outcome',case when sum(qty)=0 then 'unavailable'
        when bool_and(qty>=requested) then 'purchased' else 'partial' end,
      'amountSource','products','amountMinor',case when bool_and(qty=0 or price is not null)
        then sum(case when qty=0 then 0 else qty::numeric*price end) end,
      'note','','imagePaths','[]'::jsonb,
      'products',jsonb_agg(jsonb_build_object('key',wire_key,'quantity',qty,'actualUnitPriceMinor',price) order by wire_key),
      'lines',(select jsonb_agg(jsonb_build_object('taskId',id,'version',version::text,'key',wire_key) order by id) from lines))
    into v_ambiguous,v_purchase_record from products;
    if v_ambiguous then
      raise exception 'Confirm the purchased quantities for a partially available booth.' using errcode='SR101';
    end if;
    v_op:=coalesce(case when v_open_recorded_ids is null and v_staged_count=0 then p_operation_id end,gen_random_uuid());
    perform private.record_field_booth_purchase_before_deferral_sync(p_team_id,p_event_id,p_actor,v_op,
      (v_purchase_record#>>'{lines,0,taskId}')::uuid,v_purchase_record);
  end if;
  return v_staged_count+coalesce(cardinality(v_open_recorded_ids),0)+coalesce(cardinality(v_unrecorded_ids),0);
end $function$;

create function private.resolve_open_booth_deferrals(p_team_id uuid, p_event_id uuid, p_booth_id uuid,
  p_event_day date, p_actor uuid, p_resolution text, p_slot text) returns void
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_now timestamptz := clock_timestamp();
begin
  if p_resolution is null or p_resolution not in ('signed', 'cancelled') then
    raise exception 'Invalid follow-up outcome.' using errcode='22023';
  end if;
  update public.field_booth_deferrals set resolution=p_resolution, resolved_at=v_now, revision=revision+1
    where (team_id,event_id,booth_id)=(p_team_id,p_event_id,p_booth_id)
      and event_day is not distinct from p_event_day and resolution is null
      and (p_slot is null or deferral_kind=p_slot);

  if p_slot='signing' then return; end if;
  with resolved as (
    update public.field_deferrals d set removed_at=v_now, updated_at=v_now, revision=d.revision+1
    from private.field_task_locations l
    where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,p_booth_id)
      and l.event_day is not distinct from p_event_day
      and (d.team_id,d.event_id,d.task_id)=(l.team_id,l.event_id,l.task_id) and d.removed_at is null
    returning d.team_id,d.event_id,d.task_id,d.revision,d.signing_note
  )
  insert into private.field_deferral_outcomes(team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note)
    select team_id,event_id,task_id,revision,p_resolution,v_now,p_actor,signing_note from resolved;
end $$;
revoke all on function private.resolve_open_booth_deferrals(uuid,uuid,uuid,date,uuid,text,text) from public,anon,authenticated,service_role;

create or replace function private.resolve_open_booth_deferrals(p_team_id uuid,p_event_id uuid,p_booth_id uuid,
  p_event_day date,p_actor uuid,p_resolution text) returns void language sql volatile security invoker set search_path='' as $$
  select private.resolve_open_booth_deferrals(p_team_id,p_event_id,p_booth_id,p_event_day,p_actor,p_resolution,null);
$$;

CREATE OR REPLACE FUNCTION private.write_field_booth_deferral(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_actor uuid:=private.member_actor(); v_manage boolean; v_event public.events%rowtype;
  v_slot text:=coalesce(p_command->>'deferralKind','general');
  v_kind text:=p_command->>'kind'; v_receipt private.field_deferral_receipts%rowtype;
  v_current public.field_booth_deferrals%rowtype; v_old public.field_deferrals%rowtype; v_loc private.field_task_locations%rowtype;
  v_task uuid:=(p_command->>'taskId')::uuid; v_booth uuid:=(p_command->>'boothId')::uuid;
  v_legacy uuid:=(p_command->>'legacyTaskId')::uuid; v_revision bigint:=(p_command->>'revision')::bigint;
  v_due timestamptz; v_lead integer; v_template text; v_note text; v_resolution text;
  v_audience text; v_user uuid; v_venue uuid; v_owner uuid; v_existing_revision bigint; v_versions jsonb;
begin
  if jsonb_typeof(p_command) is distinct from 'object' or p_operation_id is null
    or pg_column_size(case when v_kind='resolve_complete' then p_command-'taskVersions' else p_command end)>8192
    or v_slot not in ('general','signing') or (v_slot='signing' and v_legacy is not null)
    or v_kind is null or v_kind not in ('save','resolve','resolve_complete','schedule')
    or v_kind='resolve_complete' and (p_command->>'resolution' is distinct from 'signed'
      or jsonb_typeof(p_command->'taskVersions') is distinct from 'object') then
    raise exception 'Invalid booth follow-up.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor) then raise exception 'Activity unavailable.' using errcode='42501'; end if;
  select * into strict v_event from public.events where (team_id,id)=(p_team_id,p_event_id);
  v_manage:=coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
  select * into v_receipt from private.field_deferral_receipts where (team_id,event_id,operation_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_receipt.actor_id<>v_actor or v_receipt.command is distinct from p_command then
      raise exception 'Follow-up operation already used.' using errcode='22023';
    end if;
    return private.get_field_booth_deferrals(p_team_id,p_event_id);
  end if;
  if v_kind='schedule' then
    -- The existing schedule writer validates legacy follow-ups and all event-level permissions.
    perform private.write_field_deferral(p_team_id,p_event_id,p_operation_id,p_command);
    select * into strict v_event from public.events where (team_id,id)=(p_team_id,p_event_id);
    if exists(select 1 from public.field_booth_deferrals d where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.resolution is null
      and not private.field_deferral_time_allowed(v_event,d.event_day,d.due_at)) then
      raise exception 'A booth follow-up falls outside the new schedule.' using errcode='22023';
    end if;
    return private.get_field_booth_deferrals(p_team_id,p_event_id);
  end if;
  select * into v_current from public.field_booth_deferrals d where (d.team_id,d.event_id,d.booth_id)=(p_team_id,p_event_id,v_booth) and d.deferral_kind=v_slot;
  select * into v_loc from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task)
    and l.archived_at is null;
  if not found and v_current.id=v_task then
    v_loc.event_day:=v_current.event_day; v_loc.booth_group_id:=v_current.booth_id;
    v_loc.hall_id:=v_current.hall_id; v_loc.map_id:=v_current.map_id; v_loc.booth_code:=v_current.booth_code;
  end if;
  if v_loc.booth_group_id is null or v_booth is distinct from v_loc.booth_group_id or not (p_command ? 'eventDay')
    or (p_command->>'eventDay')::date is distinct from v_loc.event_day
    or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_loc.event_day) then
    raise exception 'Booth unavailable.' using errcode='42501';
  end if;
  if v_legacy is not null then
    select d.* into v_old from public.field_deferrals d join private.field_task_locations l
      on (l.team_id,l.event_id,l.task_id)=(d.team_id,d.event_id,d.task_id)
      where (d.team_id,d.event_id,d.task_id,l.booth_group_id)=(p_team_id,p_event_id,v_legacy,v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null and d.removed_at is null;
    if not found then raise exception 'Follow-up changed.' using errcode='PT409'; end if;
    v_owner:=v_old.recipient_id; v_existing_revision:=v_old.revision;
  elsif v_current.id is not null and v_current.resolution is null then
    v_owner:=v_current.recipient_id; v_existing_revision:=v_current.revision;
  elsif v_slot='general' and exists(select 1 from private.field_booth_deferral_entries d where
      (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth) and d.legacy and d.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='PT409';
  end if;
  if v_owner is not null and v_owner<>v_actor and not v_manage then
    raise exception 'Follow-up belongs to another participant.' using errcode='42501';
  end if;
  if v_revision is distinct from v_existing_revision or (v_kind in ('resolve','resolve_complete') and v_existing_revision is null)
    or (v_kind='save' and v_legacy is not null and v_current.id is not null and v_current.resolution is null) then
    raise exception 'Follow-up changed.' using errcode='PT409';
  end if;
  if v_kind in ('resolve','resolve_complete') then
    v_resolution:=p_command->>'resolution';
    if v_resolution is null or v_resolution not in ('signed','cancelled') then raise exception 'Invalid follow-up outcome.' using errcode='22023'; end if;
    if v_kind='resolve_complete' then
      select coalesce(jsonb_object_agg(t.id::text,t.version::text),'{}'::jsonb) into v_versions
      from private.field_task_locations l join public.booth_tasks t on t.id=l.task_id
      where (l.team_id,l.event_id,l.booth_group_id)=(p_team_id,p_event_id,v_booth)
        and l.event_day is not distinct from v_loc.event_day and l.archived_at is null;
      if v_versions is distinct from p_command->'taskVersions' then
        raise exception 'Booth membership or tasks changed.' using errcode='PT409';
      end if;
      perform private.complete_field_booth_tasks(p_team_id,p_event_id,v_actor,null,v_booth,v_loc.event_day,null,true);
      perform private.resolve_open_booth_deferrals(p_team_id,p_event_id,v_booth,v_loc.event_day,v_actor,'signed',v_slot);
    elsif v_legacy is not null then
      perform private.write_field_deferral(p_team_id,p_event_id,gen_random_uuid(),jsonb_build_object('kind','resolve','taskId',v_legacy,
        'revision',v_revision,'resolution',v_resolution));
    else
      update public.field_booth_deferrals set revision=revision+1,resolution=v_resolution,resolved_at=clock_timestamp()
        where (team_id,event_id,booth_id)=(p_team_id,p_event_id,v_booth) and deferral_kind=v_slot;
    end if;
  else
    v_due:=(p_command->>'dueAt')::timestamptz; v_lead:=(p_command->>'leadMinutes')::integer;
    v_template:=btrim(p_command->>'messageTemplate'); v_note:=coalesce(btrim(p_command->>'signingNote'),'');
    v_audience:=p_command->'audience'->>'kind'; v_user:=(p_command->'audience'->>'userId')::uuid; v_venue:=(p_command->'audience'->>'venueId')::uuid;
    if not private.field_deferral_time_allowed(v_event,v_loc.event_day,v_due) or v_lead is null or v_lead not between 0 and 45 or v_lead%5<>0
      or v_template is null or length(v_template) not between 1 and 300 or length(v_note)>500 or v_audience is null or v_audience not in ('self','all','person','venue')
      or (v_audience='person') is distinct from (v_user is not null) or (v_audience='venue') is distinct from (v_venue is not null) then
      raise exception 'Invalid follow-up time or audience.' using errcode='22023';
    end if;
    if v_user is not null and not private.can_view_event_day_reminders(p_team_id,p_event_id,v_user,v_loc.event_day)
      or v_venue is not null and not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
        where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,v_venue) and m.event_day is not distinct from v_loc.event_day) then
      raise exception 'Reminder audience unavailable.' using errcode='22023';
    end if;
    if v_legacy is not null then
      update public.field_deferrals set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
        where (team_id,event_id,task_id)=(p_team_id,p_event_id,v_legacy);
    end if;
    insert into public.field_booth_deferrals as d(team_id,event_id,booth_id,deferral_kind,id,event_day,map_id,hall_id,booth_code,recipient_id,due_at,lead_minutes,
      message_template,signing_note,audience_kind,audience_user_id,audience_venue_id,revision)
    values(p_team_id,p_event_id,v_booth,v_slot,case when v_legacy is not null and not exists(select 1 from public.field_booth_deferrals prior where prior.id=v_legacy)
        then v_legacy else gen_random_uuid() end,v_loc.event_day,v_loc.map_id,v_loc.hall_id,v_loc.booth_code,
      case when v_audience='self' then v_actor else coalesce(v_owner,v_actor) end,v_due,v_lead,v_template,v_note,v_audience,v_user,v_venue,coalesce(v_revision,0)+1)
    on conflict(team_id,event_id,booth_id,deferral_kind) do update set revision=greatest(d.revision+1,excluded.revision),resolution=null,resolved_at=null,
      event_day=excluded.event_day,map_id=excluded.map_id,hall_id=excluded.hall_id,booth_code=excluded.booth_code,recipient_id=excluded.recipient_id,
      due_at=excluded.due_at,lead_minutes=excluded.lead_minutes,message_template=excluded.message_template,signing_note=excluded.signing_note,
      audience_kind=excluded.audience_kind,audience_user_id=excluded.audience_user_id,audience_venue_id=excluded.audience_venue_id;
  end if;
  insert into private.field_deferral_receipts(team_id,event_id,operation_id,actor_id,command) values(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
  return private.get_field_booth_deferrals(p_team_id,p_event_id);
end $function$;

create or replace function private.prepare_field_push_job(p_token text,p_job_id uuid,p_lease_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_delivery jsonb;
begin
  perform private.require_field_push_worker(p_token);
  select jsonb_build_object(
    'endpoint',s.endpoint,'p256dh',s.p256dh,'auth',s.auth_secret,'userId',s.user_id,'subscriptionId',s.id,
    'teamId',c.team_id,'eventId',c.event_id,'mapId',c.map_id,'taskId',c.task_id,
    'kind',c.kind,'title',c.title,'body',c.body
  ) || case when reminder.deferral_kind='signing' then jsonb_build_object('deferralKind','signing') else '{}'::jsonb end into v_delivery
  from private.field_push_deliveries d
  join private.field_push_subscriptions s on s.id=d.subscription_id
  join lateral private.field_push_candidates(d.subscription_id,d.kind,d.team_id,d.event_id,d.subject_id) c
    on c.occurrence=d.occurrence
  left join public.field_booth_deferrals reminder on d.kind='deferral'
    and (reminder.team_id,reminder.event_id,reminder.id)=(d.team_id,d.event_id,d.subject_id)
  where d.id=p_job_id and d.lease_id=p_lease_id and d.lease_until>now() and d.finished_at is null;
  return v_delivery;
end;
$$;

notify pgrst, 'reload schema';
commit;
