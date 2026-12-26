-- Keep visible previews separate from joined events used for AI quota and tasks.
begin;
set local lock_timeout = '5s';

create or replace function public.ai_copilot_read_workspace_summary(
  p_team_id uuid default null,
  p_event_id uuid default null
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_spaces jsonb := private.list_my_access_spaces();
  v_events jsonb := '[]'::jsonb;
  v_preview_events jsonb;
  v_active_event jsonb := null;
  v_event_row record;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', e->>'id',
    'teamId', e->>'teamId',
    'teamName', e->>'teamName',
    'name', e->>'name',
    'searchKeywords', e->>'searchKeywords',
    'status', e->>'status',
    'canManage', (e->>'canManage')::boolean,
    'days', coalesce(e->'days', '[]'::jsonb),
    'taskCount', coalesce((e->>'taskCount')::integer, 0),
    'priorityMode', e->>'priorityMode'
  ) order by scope_rank, status_rank, e->>'name', e->>'id'), '[]'::jsonb)
  into v_events
  from (
    select item as e,
      case when item->>'id' = p_event_id::text and (p_team_id is null or item->>'teamId' = p_team_id::text) then 0
           when item->>'teamId' = p_team_id::text then 1
           else 2 end as scope_rank,
      case when item->>'status' = 'active' then 0
           when item->>'status' in ('prepared', 'draft') then 1
           else 2 end as status_rank
    from jsonb_array_elements(v_spaces->'events') item
    order by scope_rank, status_rank, item->>'name', item->>'id'
    limit 25
  ) ranked;

  -- Match list_team_activity_directory's membership boundary without loading its
  -- schedules, record counts or other management data for every team. Exclude
  -- the full joined/day set, including entries beyond the 25-row summary.
  with candidates as (
    select e.id, e.team_id, e.name, e.search_keywords, e.priority_mode, m.role,
      private.event_effective_status(e.team_id, e.id) as status,
      case when e.id = p_event_id and (p_team_id is null or e.team_id = p_team_id) then 0
           when e.team_id = p_team_id then 1
           else 2 end as scope_rank
    from public.team_members m
    join public.events e on e.team_id = m.team_id
    where m.user_id = v_actor and m.status = 'active' and m.membership_kind = 'member'
      and not exists (
        select from jsonb_array_elements(v_spaces->'events') joined
        where joined->>'id' = e.id::text and joined->>'teamId' = e.team_id::text
      )
  ), ranked as materialized (
    select c.*,
      case when status = 'active' then 0 when status in ('prepared', 'draft') then 1 else 2 end as status_rank,
      private.can_join_team_activity(team_id, id, v_actor) as can_join
    from candidates c
    order by scope_rank, status_rank, name, id
    limit 25
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'teamId', team_id, 'name', name, 'searchKeywords', search_keywords,
    'priorityMode', priority_mode, 'status', status, 'canJoin', can_join,
    'joinRole', case when can_join then case role
      when 'owner' then 'owner' when 'admin' then 'lead' when 'guest' then 'viewer' else 'runner'
    end end
  ) order by scope_rank, status_rank, name, id), '[]'::jsonb)
  into v_preview_events
  from ranked;

  if p_event_id is not null then
    select e.team_id, e.id, e.name, e.search_keywords, e.status, e.priority_mode, e.require_task_products
    into v_event_row
    from public.events e
    where e.id = p_event_id
      and (p_team_id is null or e.team_id = p_team_id)
      and (private.has_full_event_access(e.team_id, e.id, v_actor)
        or private.has_day_event_access(e.team_id, e.id, v_actor));

    if found then
      v_active_event := jsonb_build_object(
        'teamId', v_event_row.team_id,
        'eventId', v_event_row.id,
        'name', v_event_row.name,
        'searchKeywords', v_event_row.search_keywords,
        'status', v_event_row.status,
        'priorityMode', v_event_row.priority_mode,
        'requireTaskProducts', v_event_row.require_task_products,
        'canManage', private.can_manage_event(v_event_row.team_id, v_event_row.id),
        'days', coalesce((
          select jsonb_agg(d.day order by d.day)
          from public.event_days d
          where (d.team_id, d.event_id) = (v_event_row.team_id, v_event_row.id)
            and private.can_operate_event_day(v_event_row.team_id, v_event_row.id, v_actor, d.day)
        ), '[]'::jsonb),
        'halls', coalesce((
          select jsonb_agg(jsonb_build_object(
            'hallId', h.id,
            'name', h.name,
            'venueName', v.name,
            'day', m.event_day,
            'prefixes', coalesce((
              select jsonb_agg(distinct u->>'prefix' order by u->>'prefix')
              from jsonb_array_elements(coalesce(m.template_snapshot->'units', '[]'::jsonb)) u
              where nullif(btrim(u->>'prefix'), '') is not null
            ), '[]'::jsonb)
          ) order by m.event_day, v.name, h.name)
          from public.event_maps m
          join public.halls h on (h.team_id, h.id) = (m.team_id, m.hall_id) and h.archived_at is null
          join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id) and v.archived_at is null
          where (m.team_id, m.event_id) = (v_event_row.team_id, v_event_row.id)
            and private.can_operate_event_day(v_event_row.team_id, v_event_row.id, v_actor, m.event_day)
        ), '[]'::jsonb),
        'customers', coalesce((
          select jsonb_agg(c_name order by c_cnt desc, c_name)
          from (
            select c.display_name as c_name, count(*) as c_cnt
            from public.booth_tasks bt
            join public.source_requests sr on (sr.team_id, sr.event_id, sr.id) = (bt.team_id, bt.event_id, bt.source_request_id)
            join private.demand_customers c on (c.team_id, c.id) = (sr.team_id, sr.customer_id)
            where (bt.team_id, bt.event_id) = (v_event_row.team_id, v_event_row.id)
              and bt.archived_at is null
              and (private.has_full_event_access(v_event_row.team_id, v_event_row.id, v_actor)
                or private.can_operate_event_day(v_event_row.team_id, v_event_row.id, v_actor,
                  coalesce(bt.field_location_day, private.event_booth_day(bt.team_id, bt.event_id, bt.event_booth_id))))
            group by c.display_name
            order by c_cnt desc, c.display_name
            limit 40
          ) top_c
        ), '[]'::jsonb),
        'stats', (
          select jsonb_build_object(
            'totalTasks', count(*)::integer,
            'purchasedTasks', count(*) filter (where bt.result_status = 'purchased')::integer,
            'partialTasks', count(*) filter (where bt.result_status = 'partial')::integer,
            'unavailableTasks', count(*) filter (where bt.result_status = 'unavailable')::integer,
            'pendingTasks', count(*) filter (where bt.result_status = 'not_recorded')::integer
          )
          from public.booth_tasks bt
          where (bt.team_id, bt.event_id) = (v_event_row.team_id, v_event_row.id)
            and bt.archived_at is null
            and (private.has_full_event_access(v_event_row.team_id, v_event_row.id, v_actor)
              or private.can_operate_event_day(v_event_row.team_id, v_event_row.id, v_actor,
                coalesce(bt.field_location_day, private.event_booth_day(bt.team_id, bt.event_id, bt.event_booth_id))))
        )
      );
    end if;
  end if;

  return jsonb_build_object(
    'teams', coalesce(v_spaces->'teams', '[]'::jsonb),
    'events', v_events,
    'previewEvents', v_preview_events,
    'activeEvent', v_active_event
  );
end;
$$;

revoke all on function public.ai_copilot_read_workspace_summary(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.ai_copilot_read_workspace_summary(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
