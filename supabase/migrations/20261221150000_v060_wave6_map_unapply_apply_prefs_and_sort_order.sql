begin;
set local lock_timeout = '5s';
set local search_path = '';

-- A task may outlive its original booth. Its source request must still exist
-- even when the four-column foreign key no longer participates in validation.
alter table public.booth_tasks
  alter column event_booth_id drop not null,
  add constraint booth_tasks_location_present check (
    event_booth_id is not null or (field_location_hall_id is not null and field_location_code is not null)
  ),
  add constraint booth_tasks_retained_request_fk foreign key (team_id, event_id, source_request_id)
    references public.source_requests(team_id, event_id, id);
alter table private.customer_demands alter column event_booth_id drop not null;

create or replace function private.guard_source_request()
returns trigger language plpgsql set search_path = '' as $$
declare
  mutable text[] := array['event_booth_id','resolution_note','resolved_at'];
begin
  if tg_op = 'DELETE' then
    if private.is_purging_event(old.event_id) then return old; end if;
    raise exception 'source request cannot be deleted' using errcode = '23514';
  end if;
  if new.event_booth_id is null and new.joined_booth_id is null then
    mutable := array_append(mutable, 'joined_booth_id');
  end if;
  if (to_jsonb(new) - mutable) is distinct from (to_jsonb(old) - mutable) then
    raise exception 'original request is immutable; only explicit booth resolution may change' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_source_request() from public, anon, authenticated, service_role;

create function private.guard_customer_demand()
returns trigger language plpgsql set search_path = '' as $$
begin
  if private.is_purging_event(old.event_id) then
    if tg_op = 'DELETE' then return old; end if;
    if tg_op = 'UPDATE' and new.event_booth_id is null
      and (to_jsonb(new) - 'event_booth_id') = (to_jsonb(old) - 'event_booth_id') then
      return new;
    end if;
  end if;
  raise exception 'customer_demands is append-only / immutable' using errcode = '23514';
end;
$$;
revoke all on function private.guard_customer_demand() from public, anon, authenticated, service_role;
drop trigger customer_demand_immutable on private.customer_demands;
create trigger customer_demand_immutable before update or delete on private.customer_demands
  for each row execute function private.guard_customer_demand();

create or replace function private.clear_relocated_booth_anchor() returns trigger language plpgsql set search_path = '' as $$
begin
  -- Unapplying an old source map only clears event_booth_id while preserving unaffected target anchors.
  if (old.field_location_day, old.field_location_hall_id, old.field_location_code, old.field_joined_booth_id)
    is not distinct from (new.field_location_day, new.field_location_hall_id, new.field_location_code, new.field_joined_booth_id)
    and old.event_booth_id is not null and new.event_booth_id is null
    and private.is_purging_event(old.event_id) then
    return new;
  end if;
  new.field_location_booth_id := null;
  return new;
end;
$$;
revoke all on function private.clear_relocated_booth_anchor() from public, anon, authenticated, service_role;

create table private.retained_imported_order_notes (
  team_id uuid not null,
  event_id uuid not null,
  source_request_id uuid not null,
  note text,
  images jsonb,
  retained_at timestamptz not null default clock_timestamp(),
  primary key (team_id, event_id, source_request_id),
  foreign key (team_id, event_id, source_request_id) references public.source_requests(team_id, event_id, id) on delete cascade
);
alter table private.retained_imported_order_notes enable row level security;
revoke all on table private.retained_imported_order_notes from public, anon, authenticated, service_role;
create policy retained_imported_order_notes_deny_clients on private.retained_imported_order_notes
  for all to anon, authenticated using (false) with check (false);

create or replace view private.field_task_locations as
 SELECT t.team_id,
    t.event_id,
    t.id AS task_id,
    t.source_request_id,
    t.archived_at,
    COALESCE(t.field_location_day, original_map.event_day) AS event_day,
    COALESCE(t.field_location_hall_id, original_map.hall_id) AS hall_id,
        CASE
            WHEN j.id IS NOT NULL THEN j.booth_a_id
            WHEN t.field_location_code IS NULL THEN original.id
            ELSE matched.id
        END AS mapped_booth_id,
        CASE
            WHEN t.field_location_code IS NULL THEN original_map.id
            ELSE target_map.id
        END AS map_id,
    original.id AS source_booth_id,
        CASE
            WHEN j.id IS NOT NULL THEN j.id
            WHEN t.field_location_code IS NULL THEN original.id
            ELSE COALESCE(matched.id, md5(concat_ws('/'::text, t.team_id, t.event_id, COALESCE(t.field_location_day, original_map.event_day), COALESCE(t.field_location_hall_id, original_map.hall_id), t.field_location_code))::uuid)
        END AS booth_group_id,
    COALESCE(private.joined_booth_code(joined_a.normalized_booth_code, joined_a.unit_suffix, joined_b.normalized_booth_code, joined_b.unit_suffix), matched.normalized_booth_code, t.field_location_code, original.normalized_booth_code) AS booth_code,
    j.id AS joined_booth_id,
        CASE
            WHEN j.id IS NOT NULL THEN ARRAY[j.booth_a_id, j.booth_b_id]
            ELSE NULL::uuid[]
        END AS joined_booth_ids,
        CASE
            WHEN j.id IS NOT NULL THEN ARRAY[joined_a.normalized_booth_code, joined_b.normalized_booth_code]
            ELSE NULL::text[]
        END AS joined_booth_codes
   FROM public.booth_tasks t
     JOIN public.source_requests r ON r.team_id = t.team_id AND r.event_id = t.event_id AND r.id = t.source_request_id
     LEFT JOIN LATERAL ( SELECT b.id,
            b.normalized_booth_code,
            b.event_map_id
           FROM public.event_booths b
          WHERE b.team_id = t.team_id AND b.event_id = t.event_id AND b.id = t.event_booth_id
         OFFSET 0) original ON true
     LEFT JOIN LATERAL ( SELECT m.id,
            m.event_day,
            m.hall_id
           FROM public.event_maps m
          WHERE m.team_id = t.team_id AND m.event_id = t.event_id AND m.id = original.event_map_id
         OFFSET 0) original_map ON true
     LEFT JOIN public.event_maps target_map ON t.field_location_code IS NOT NULL AND target_map.team_id = t.team_id AND target_map.event_id = t.event_id AND target_map.hall_id = COALESCE(t.field_location_hall_id, original_map.hall_id) AND NOT target_map.event_day IS DISTINCT FROM COALESCE(t.field_location_day, original_map.event_day)
     LEFT JOIN LATERAL ( SELECT b.id,
            b.normalized_booth_code
           FROM public.event_booths b
          WHERE t.field_location_code IS NOT NULL AND target_map.id IS NOT NULL AND b.team_id = t.team_id AND b.event_id = t.event_id AND b.event_map_id = target_map.id AND b.normalized_booth_code = COALESCE(( SELECT pinned.normalized_booth_code
                   FROM public.event_booths pinned
                  WHERE t.field_location_booth_id IS NOT NULL AND pinned.id = t.field_location_booth_id AND pinned.event_map_id = target_map.id), private.demand_booth_code(t.field_location_code, target_map.numbering_rules), t.field_location_code)
         OFFSET 0) matched ON true
     LEFT JOIN private.task_joined_booths j ON j.team_id = t.team_id AND j.event_id = t.event_id AND j.id =
        CASE
            WHEN t.field_location_code IS NULL THEN r.joined_booth_id
            ELSE t.field_joined_booth_id
        END AND j.event_map_id =
        CASE
            WHEN t.field_location_code IS NULL THEN original_map.id
            ELSE target_map.id
        END
     LEFT JOIN public.event_booths joined_a ON joined_a.team_id = j.team_id AND joined_a.event_id = j.event_id AND joined_a.id = j.booth_a_id
     LEFT JOIN public.event_booths joined_b ON joined_b.team_id = j.team_id AND joined_b.event_id = j.event_id AND joined_b.id = j.booth_b_id;

alter table private.activity_map_venues add column if not exists sort_order integer
  check (sort_order is null or sort_order >= 0);
alter table public.events add column if not exists map_location_order_revision integer not null default 0
  check (map_location_order_revision >= 0);

create table private.activity_map_hall_orders (
  team_id uuid not null,
  event_id uuid not null,
  hall_id uuid not null,
  sort_order integer not null check (sort_order >= 0),
  updated_by uuid not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (team_id, event_id, hall_id),
  foreign key (team_id, event_id) references public.events(team_id, id) on delete cascade,
  foreign key (team_id, hall_id) references public.halls(team_id, id),
  foreign key (team_id, updated_by) references public.team_members(team_id, user_id)
);
create index activity_map_hall_orders_hall_idx on private.activity_map_hall_orders(team_id, hall_id);
create index activity_map_hall_orders_actor_idx on private.activity_map_hall_orders(team_id, updated_by);
alter table private.activity_map_hall_orders enable row level security;
revoke all on table private.activity_map_hall_orders from public, anon, authenticated, service_role;
create policy activity_map_hall_orders_deny_clients on private.activity_map_hall_orders
  for all to anon, authenticated using (false) with check (false);

-- Patch only the original-booth lookups. The other joins include authorization
-- and source-image checks. CREATE OR REPLACE retains the existing ACLs.
do $patch$
declare
  fn regprocedure;
  body text;
begin
  foreach fn in array array[
    'private.list_demand_tasks(uuid,uuid,uuid)'::regprocedure,
    'private.field_snapshot(uuid,uuid)'::regprocedure,
    'private.field_edits_snapshot(uuid,uuid)'::regprocedure,
    'public.task_entry_catalog_sparse(uuid,uuid)'::regprocedure,
    'private.task_entry_catalog(uuid,uuid)'::regprocedure,
    'public.media_authorize_reads(text,text[])'::regprocedure
  ] loop
    body := pg_get_functiondef(fn);
    if body not like '%join public.event_booths orig_b%' or body not like '%join public.event_maps orig_m%' then
      raise exception 'Unexpected original booth lookup in %', fn;
    end if;
    body := regexp_replace(body, '^( +)join public.event_(booths orig_b|maps orig_m) ', '\1left join public.event_\2 ', 'gn');
    if fn = 'private.list_demand_tasks(uuid,uuid,uuid)'::regprocedure then
      body := replace(body, 'orig_m.event_day as source_event_day',
        'coalesce(orig_m.event_day, t.field_location_day) as source_event_day');
      body := replace(body, 'cross join lateral (select coalesce(jn.note, n.note) as text) note',
        $sql$left join private.retained_imported_order_notes rn
      on (rn.team_id, rn.event_id, rn.source_request_id) = (r.team_id, r.event_id, r.id)
    cross join lateral (select coalesce(jn.note, n.note, rn.note) as text) note$sql$);
      body := replace(body, 'coalesce(ji.images, i.images) is not null',
        'coalesce(ji.images, i.images, rn.images) is not null');
      body := replace(body, $sql$coalesce(ji.images, i.images, '[]')$sql$,
        $sql$coalesce(ji.images, i.images, rn.images, '[]')$sql$);
    elsif fn = 'public.media_authorize_reads(text,text[])'::regprocedure then
      body := replace(body, 'p.has_full or orig_m.event_day = any(p.allowed_days)',
        'p.has_full or coalesce(orig_m.event_day, t.field_location_day) = any(p.allowed_days)');
    elsif fn in ('private.field_snapshot(uuid,uuid)'::regprocedure, 'private.field_edits_snapshot(uuid,uuid)'::regprocedure) then
      -- Resolve only relocated or unbound tasks through the full location view.
      body := replace(body, 'with active_tasks as materialized (' || chr(10) || '    select t.id, t.', $sql$with active_tasks as materialized (
    select t.id,
      case when t.field_location_code is null then orig_b.id is not null
        else exists (select from private.field_task_locations loc
          where (loc.team_id,loc.event_id,loc.task_id) = (t.team_id,t.event_id,t.id)
            and loc.mapped_booth_id is not null) end as is_mapped, t.$sql$);
      body := replace(body, $sql$'taskId', t.id, 'version'$sql$,
        $sql$'taskId', t.id, 'boothIsMapped', t.is_mapped, 'version'$sql$);
    else
      body := replace(body, 'from halls h', $sql$from halls h
  left join private.activity_map_venues av
    on (av.team_id,av.event_id,av.venue_id) = (p_team_id,p_event_id,h.venue_id)
  left join private.activity_map_hall_orders ho
    on (ho.team_id,ho.event_id,ho.hall_id) = (p_team_id,p_event_id,h.id)$sql$);
      body := replace(body, $sql$'venueId', h.venue_id,$sql$,
        $sql$'venueSortOrder', av.sort_order, 'hallSortOrder', ho.sort_order, 'venueId', h.venue_id,$sql$);
      body := replace(body, 'order by h.event_day, h.venue_name, h.name, h.id',
        'order by h.event_day, av.sort_order nulls last, h.venue_name, h.venue_id, ho.sort_order nulls last, h.name, h.id');
    end if;
    if body = pg_get_functiondef(fn) then raise exception 'No Wave 6 changes applied to %', fn; end if;
    execute body;
  end loop;

  -- Preserve per-day separators on ordinary draft saves: align event-wide formats only when
  -- the user explicitly changes the draft's numbering.format relative to its previous revision.
  fn := 'private.save_map_draft(uuid,uuid,uuid,integer,jsonb,jsonb,text,uuid,text)'::regprocedure;
  body := pg_get_functiondef(fn);
  if strpos(body, 'perform private.record_activity_map_format(p_team_id,p_event_id,p_file#>>''{numbering,format}'',v_user);') = 0 then
    raise exception 'Unexpected map separator hook in %', fn;
  end if;
  body := replace(
    body,
    'perform private.record_activity_map_format(p_team_id,p_event_id,p_file#>>''{numbering,format}'',v_user);',
    $sql$if p_event_id is not null and p_expected_revision > 0 and exists (
    select from private.map_draft_versions prev
    where (prev.team_id, prev.draft_id, prev.revision) = (p_team_id, p_draft_id, p_expected_revision)
      and prev.file#>>'{numbering,format}' is distinct from (p_file#>>'{numbering,format}')
  ) then
    perform private.record_activity_map_format(p_team_id,p_event_id,p_file#>>'{numbering,format}',v_user);
  end if;$sql$
  );
  execute body;
end;
$patch$;

-- All three writes publish one event revision. Insert the mutually referencing
-- change and receipt in one statement, even with immediate FK checks.
create function private.finish_map_lifecycle_command(
  p_team uuid, p_event uuid, p_operation uuid, p_actor uuid, p_command text,
  p_payload jsonb, p_changes jsonb, p_response jsonb
) returns jsonb language plpgsql set search_path = '' as $$
declare v_result jsonb;
begin
  with change as (
    insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
      values (p_team,p_event,p_operation,p_command,p_changes) returning revision
  )
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    select p_team,p_event,p_operation,p_actor,p_command,encode(sha256(convert_to(p_payload::text,'UTF8')),'hex'),
      'accepted',change.revision,p_response || jsonb_build_object('revision',change.revision::text)
    from change returning response into v_result;
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values (p_team,p_operation,p_actor,p_command,p_event,p_payload,v_result);
  return v_result;
end;
$$;
revoke all on function private.finish_map_lifecycle_command(uuid,uuid,uuid,uuid,text,jsonb,jsonb,jsonb)
  from public, anon, authenticated, service_role;

create function private.unapply_activity_map(
  p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_event_days date[], p_operation_id uuid,
  p_confirm_unmap_tasks boolean default false, p_expected_task_count integer default null,
  p_expected_targets jsonb default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_command constant text := 'unapply_activity_map';
  v_actor uuid;
  v_now timestamptz := clock_timestamp();
  v_undated boolean;
  v_target_days date[];
  v_payload jsonb;
  v_result jsonb;
  v_maps uuid[];
  v_booths uuid[];
  v_joined uuid[];
  v_groups uuid[];
  v_tasks uuid[];
  v_requests uuid[];
  v_receipts uuid[];
  v_drafts uuid[];
  v_template_ids uuid[];
  v_active_count integer;
  v_configurations jsonb;
  v_changes jsonb;
  v_exp jsonb;
  v_exp_day date;
  v_exp_rev integer;
  v_exp_map_id uuid;
  v_exp_ver_id uuid;
  v_cfg_rev integer;
  v_live_map_id uuid;
  v_live_ver_id uuid;
begin
  if p_team_id is null or p_event_id is null or p_hall_id is null or p_operation_id is null
    or p_confirm_unmap_tasks is null or p_expected_task_count < 0
    or (p_expected_targets is not null and (jsonb_typeof(p_expected_targets) <> 'array' or p_expected_targets = '[]'::jsonb)) then
    raise exception 'Invalid map removal.' using errcode = '22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id, p_event_id, 'write');
  if not exists (select from public.events e where (e.team_id,e.id) = (p_team_id,p_event_id)
                 and e.status in ('draft','prepared','active')) then
    raise exception 'The activity no longer accepts maps.' using errcode = '42501';
  end if;
  v_undated := not exists (select from public.event_days where (team_id,event_id) = (p_team_id,p_event_id));
  if coalesce(cardinality(p_event_days),0) = 0 then
    if not v_undated then raise exception 'Choose at least one activity day.' using errcode = '22023'; end if;
    v_target_days := array[null::date];
  else
    if array_ndims(p_event_days) <> 1 or exists (
      select from unnest(p_event_days) d group by d
      having count(*) > 1 or (d is null and not v_undated)
    ) then raise exception 'Invalid or duplicate activity day.' using errcode = '22023'; end if;
    v_target_days := array(select private.event_effective_day(p_team_id,p_event_id,d)
                           from unnest(p_event_days) d order by d);
  end if;
  v_payload := jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'eventDays',v_target_days);
  if p_confirm_unmap_tasks or p_expected_task_count is not null then
    v_payload := v_payload || jsonb_build_object('confirmUnmapTasks',p_confirm_unmap_tasks,'expectedTaskCount',p_expected_task_count);
  end if;
  if p_expected_targets is not null then
    v_payload := v_payload || jsonb_build_object('expectedTargets',p_expected_targets);
  end if;
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_actor,v_command,v_payload);
  if v_result is not null then return v_result; end if;
  if not exists (select from public.halls where (team_id,id) = (p_team_id,p_hall_id)) then
    raise exception 'The hall is unavailable.' using errcode = '23503';
  end if;

  -- Lock configuration rows first, then live maps, and verify optimistic target identities if provided.
  perform 1 from private.event_map_halls c
    where (c.team_id,c.event_id,c.hall_id) = (p_team_id,p_event_id,p_hall_id)
      and ((v_undated and c.event_day is null) or c.event_day = any(v_target_days))
    for update;
  v_maps := array(select m.id from public.event_maps m
    where (m.team_id,m.event_id,m.hall_id) = (p_team_id,p_event_id,p_hall_id)
      and ((v_undated and m.event_day is null) or m.event_day = any(v_target_days)) for update);

  if p_expected_targets is not null then
    if jsonb_array_length(p_expected_targets) <> cardinality(v_target_days)
      or exists (select from jsonb_array_elements(p_expected_targets) x group by x->>'eventDay' having count(*) > 1) then
      raise exception 'Invalid expected targets.' using errcode = '22023';
    end if;
    for v_exp in select value from jsonb_array_elements(p_expected_targets) loop
      if jsonb_typeof(v_exp) <> 'object' or not (v_exp ? 'eventDay')
        or (v_exp->>'eventDay') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or ((v_exp ? 'expectedConfigurationRevision') and v_exp->'expectedConfigurationRevision' <> 'null'::jsonb
          and (jsonb_typeof(v_exp->'expectedConfigurationRevision') <> 'number'
            or (v_exp->>'expectedConfigurationRevision') !~ '^[0-9]{1,10}$')) then
        raise exception 'Invalid expected target payload.' using errcode = '22023';
      end if;
      begin
        v_exp_day := (v_exp->>'eventDay')::date;
        v_exp_rev := (v_exp->>'expectedConfigurationRevision')::integer;
        v_exp_map_id := (v_exp->>'expectedMapId')::uuid;
        v_exp_ver_id := (v_exp->>'expectedVersionId')::uuid;
      exception when data_exception then
        raise exception 'Invalid expected target identifiers.' using errcode = '22023';
      end;
      if not ((v_undated and v_exp_day is null) or v_exp_day = any(v_target_days)) then
        raise exception 'Expected target day does not match removal days.' using errcode = '22023';
      end if;
      select c.revision into v_cfg_rev from private.event_map_halls c
        where (c.team_id,c.event_id,c.hall_id) = (p_team_id,p_event_id,p_hall_id)
          and c.event_day is not distinct from v_exp_day;
      select m.id, m.template_version_id into v_live_map_id, v_live_ver_id from public.event_maps m
        where (m.team_id,m.event_id,m.hall_id) = (p_team_id,p_event_id,p_hall_id)
          and m.event_day is not distinct from v_exp_day;
      if (v_exp_rev is not null and coalesce(v_cfg_rev, 0) <> v_exp_rev)
        or (v_exp ? 'expectedMapId' and v_live_map_id is distinct from v_exp_map_id)
        or (v_exp ? 'expectedVersionId' and v_live_ver_id is distinct from v_exp_ver_id) then
        raise exception 'The activity map was updated elsewhere.' using errcode = 'PT409';
      end if;
    end loop;
  end if;

  v_booths := array(select id from public.event_booths
    where (team_id,event_id) = (p_team_id,p_event_id) and event_map_id = any(v_maps));
  v_joined := array(select id from private.task_joined_booths
    where (team_id,event_id) = (p_team_id,p_event_id) and event_map_id = any(v_maps));
  v_groups := v_booths || v_joined;
  v_tasks := array(select t.id from public.booth_tasks t where (t.team_id,t.event_id) = (p_team_id,p_event_id)
    and (t.event_booth_id = any(v_booths) or t.field_joined_booth_id = any(v_joined)
      or t.field_location_booth_id = any(v_booths)
      or exists (select from private.field_task_locations l
        where (l.team_id,l.event_id,l.task_id) = (t.team_id,t.event_id,t.id)
          and (l.map_id = any(v_maps) or l.mapped_booth_id = any(v_booths)))) for update);
  v_requests := array(select id from public.source_requests where (team_id,event_id) = (p_team_id,p_event_id)
    and (event_booth_id = any(v_booths) or joined_booth_id = any(v_joined)
      or id in (select source_request_id from public.booth_tasks where id = any(v_tasks))));
  select count(*) into v_active_count from public.booth_tasks where id = any(v_tasks) and archived_at is null;
  v_drafts := array(select d.id from private.map_drafts d
    where (d.team_id,d.event_id) = (p_team_id,p_event_id) and d.archived_at is null
      and ((d.hall_id = p_hall_id and ((v_undated and d.event_day is null) or d.event_day = any(v_target_days)))
        or d.id in (select c.draft_id from private.event_map_halls c
          where (c.team_id,c.event_id,c.hall_id) = (p_team_id,p_event_id,p_hall_id)
            and c.draft_id is not null and ((v_undated and c.event_day is null) or c.event_day = any(v_target_days)))));
  v_receipts := array(select r.id from private.field_booth_purchase_receipts r
    where (r.team_id,r.event_id) = (p_team_id,p_event_id)
      and (r.booth_group_id = any(v_groups) or (r.hall_id = p_hall_id and ((v_undated and r.event_day is null) or r.event_day = any(v_target_days)))));

  v_result := jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'hallId',p_hall_id,
    'eventDays',v_target_days,'unapplied',false,'activeTaskCount',v_active_count);
  if exists (select from unnest(v_target_days) d where private.field_settlement_day_frozen(p_team_id,p_event_id,d))
    or exists (select from public.settlement_versions s
      where (s.team_id,s.event_id) = (p_team_id,p_event_id) and s.status = 'finalized')
    or exists (select from public.settlement_lines l join public.settlement_versions s
      on (s.team_id,s.event_id,s.id) = (l.team_id,l.event_id,l.settlement_version_id)
      where (l.team_id,l.event_id) = (p_team_id,p_event_id) and l.source_request_id = any(v_requests) and s.status = 'finalized')
    or exists (select from public.booth_tasks t where t.id = any(v_tasks)
      and private.field_settlement_day_frozen(p_team_id,p_event_id,
        coalesce(t.field_location_day,private.event_booth_day(p_team_id,p_event_id,t.event_booth_id))))
    or exists (select from private.field_settlement_versions s cross join lateral jsonb_array_elements(s.lines) l
      where (s.team_id,s.event_id) = (p_team_id,p_event_id) and l->>'taskId' = any(v_tasks::text[]))
    or exists (select from private.field_booth_purchase_receipts r where r.id = any(v_receipts)
      and private.field_settlement_day_frozen(p_team_id,p_event_id,r.event_day))
    or exists (select from private.field_settlement_proposals p where (p.team_id,p.event_id) = (p_team_id,p_event_id)
      and (p.task_id = any(v_tasks) or p.demand_task_id = any(v_tasks) or p.expense_receipt_id = any(v_receipts)
        or p.unallocated_item_id in (select id from private.field_booth_unallocated_items where receipt_id = any(v_receipts)))) then
    return v_result || jsonb_build_object('reason','settled_day');
  end if;
  if cardinality(v_receipts) > 0
    or exists (select from public.booth_tasks where id = any(v_tasks)
      and (result_status <> 'not_recorded' or provisional_result is not null))
    or exists (select from public.purchase_records where task_id = any(v_tasks))
    or exists (select from private.field_booth_purchase_members where task_id = any(v_tasks))
    or exists (select from private.field_reconciliation_entries where task_id = any(v_tasks)) then
    return v_result || jsonb_build_object('reason','purchased_tasks');
  end if;
  if v_active_count > 0 and (not p_confirm_unmap_tasks or p_expected_task_count <> v_active_count) then
    return v_result || jsonb_build_object('reason','active_tasks');
  end if;

  insert into private.event_purge_locks(team_id,event_id) values (p_team_id,p_event_id);
  v_template_ids := array(
    select v.template_id from public.template_versions v join public.event_maps m on m.template_version_id = v.id
      where m.id = any(v_maps)
    union
    select v.template_id from private.event_map_replacements r
      join public.template_versions v on v.team_id = r.team_id and v.id in (r.previous_version_id,r.replacement_version_id)
      where (r.team_id,r.event_id) = (p_team_id,p_event_id) and r.map_id = any(v_maps)
  );
  -- Preserve imported customer order notes and order-note images before removing booth-keyed tables.
  insert into private.retained_imported_order_notes(team_id, event_id, source_request_id, note, images, retained_at)
  select r.team_id, r.event_id, r.id,
    coalesce(jn.note, n.note),
    coalesce(ji.images, i.images),
    v_now
  from public.source_requests r
  left join private.task_booth_request_edits edit
    on (edit.team_id, edit.event_id, edit.source_request_id) = (r.team_id, r.event_id, r.id)
  left join private.demand_booth_customer_notes n
    on r.joined_booth_id is null
    and (n.team_id, n.event_id, n.event_booth_id, n.customer_id) = (r.team_id, r.event_id, r.event_booth_id, coalesce(edit.imported_note_customer_id, r.customer_id))
  left join private.demand_joined_booth_customer_notes jn
    on (jn.team_id, jn.event_id, jn.joined_booth_id, jn.customer_id) = (r.team_id, r.event_id, r.joined_booth_id, coalesce(edit.imported_note_customer_id, r.customer_id))
  left join private.demand_order_note_images i
    on r.joined_booth_id is null
    and (i.team_id, i.event_id, i.booth_id, i.customer_id) = (r.team_id, r.event_id, r.event_booth_id, r.customer_id)
  left join private.demand_joined_order_note_images ji
    on (ji.team_id, ji.event_id, ji.joined_booth_id, ji.customer_id) = (r.team_id, r.event_id, r.joined_booth_id, r.customer_id)
  where (r.team_id, r.event_id) = (p_team_id, p_event_id) and r.id = any(v_requests)
    and (coalesce(jn.note, n.note) is not null or coalesce(ji.images, i.images) is not null)
  on conflict (team_id, event_id, source_request_id) do update set
    note = coalesce(excluded.note, private.retained_imported_order_notes.note),
    images = coalesce(excluded.images, private.retained_imported_order_notes.images),
    retained_at = excluded.retained_at;

  -- Resolve the source code while the original pair of booth halves still exists.
  -- Clear only anchors belonging to the maps being removed so tasks relocated to other days stay bound.
  update public.booth_tasks t set
    field_location_hall_id = coalesce(t.field_location_hall_id,orig_m.hall_id),
    field_location_day = coalesce(t.field_location_day,orig_m.event_day),
    field_location_code = coalesce(t.field_location_code,
      private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix),
      orig_b.normalized_booth_code,r.requested_booth_code),
    event_booth_id = null,
    field_joined_booth_id = case when t.field_joined_booth_id = any(v_joined) then null else t.field_joined_booth_id end,
    field_location_booth_id = case when t.field_location_booth_id = any(v_booths) then null else t.field_location_booth_id end,
    version = t.version + 1, updated_at = v_now
  from public.source_requests r
  join public.event_booths orig_b on orig_b.id = r.event_booth_id
  join public.event_maps orig_m on orig_m.id = orig_b.event_map_id
  left join private.task_joined_booths j on (j.team_id,j.event_id,j.id) = (r.team_id,r.event_id,r.joined_booth_id)
  left join public.event_booths a on a.id = j.booth_a_id
  left join public.event_booths b on b.id = j.booth_b_id
  where t.id = any(v_tasks) and t.event_booth_id = any(v_booths) and t.source_request_id = r.id;
  -- A relocated task can still have its original booth on another map.
  update public.booth_tasks t set
    field_joined_booth_id = case when t.field_joined_booth_id = any(v_joined) then null else t.field_joined_booth_id end,
    field_location_booth_id = case when t.field_location_booth_id = any(v_booths) then null else t.field_location_booth_id end,
    version = t.version + 1, updated_at = v_now
  where t.id = any(v_tasks) and (t.field_joined_booth_id = any(v_joined) or t.field_location_booth_id = any(v_booths));
  update public.source_requests set event_booth_id = null, joined_booth_id = null
    where (team_id,event_id) = (p_team_id,p_event_id) and id = any(v_requests)
      and (event_booth_id = any(v_booths) or joined_booth_id = any(v_joined));
  update private.customer_demands set event_booth_id = null
    where (team_id,event_id) = (p_team_id,p_event_id) and event_booth_id = any(v_booths);

  insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
    select team_id,event_id,hall_id,event_day,v_actor from public.event_maps where id = any(v_maps)
    on conflict do nothing;
  delete from private.field_push_deliveries where (team_id,event_id) = (p_team_id,p_event_id)
    and subject_id in (select id from public.field_booth_deferrals where (team_id,event_id) = (p_team_id,p_event_id)
      and (map_id = any(v_maps) or booth_id = any(v_groups)));
  delete from public.field_booth_deferrals where (team_id,event_id) = (p_team_id,p_event_id)
    and (map_id = any(v_maps) or booth_id = any(v_groups));
  delete from public.field_location_marks where (team_id,event_id) = (p_team_id,p_event_id) and map_id = any(v_maps);
  delete from private.field_booth_product_edits where (team_id,event_id) = (p_team_id,p_event_id) and booth_id = any(v_groups);
  delete from private.field_route_migration_items where (team_id,event_id) = (p_team_id,p_event_id)
    and route_id in (select id from public.field_routes where event_map_id = any(v_maps));
  delete from private.activity_booth_catalog_exclusions where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(v_booths);
  delete from private.activity_booth_circles where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(v_booths);
  delete from private.booth_task_notes where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(v_booths);
  delete from private.demand_joined_booth_customer_notes where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(v_booths);
  delete from private.demand_joined_booth_details where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(v_booths);
  delete from private.demand_joined_order_note_images where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(v_booths);
  delete from private.demand_booth_customer_notes where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(v_booths);
  delete from private.demand_booth_details where team_id = p_team_id and event_id = p_event_id and event_booth_id = any(v_booths);
  delete from private.demand_order_note_images where team_id = p_team_id and event_id = p_event_id and booth_id = any(v_booths);
  delete from private.task_joined_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(v_maps);
  delete from public.event_booths where team_id = p_team_id and event_id = p_event_id and event_map_id = any(v_maps);
  delete from private.event_map_replacements where team_id = p_team_id and event_id = p_event_id and map_id = any(v_maps);
  delete from public.event_maps where team_id = p_team_id and event_id = p_event_id and id = any(v_maps);

  update private.map_drafts set archived_at = v_now where team_id = p_team_id and event_id = p_event_id
    and archived_at is null and id = any(v_drafts);
  update private.event_map_halls c set draft_id = null, published_draft_revision = null, published_version_id = null,
    applied_template_id = null, applied_template_revision = null, applied_template_at = null,
    revision = revision + 1, updated_at = v_now, updated_by = v_actor
  where (c.team_id,c.event_id,c.hall_id) = (p_team_id,p_event_id,p_hall_id) and ((v_undated and c.event_day is null) or c.event_day = any(v_target_days));

  delete from public.template_versions v using public.map_templates t
    where (t.team_id,t.event_id,t.hall_id) = (p_team_id,p_event_id,p_hall_id) and t.id = any(v_template_ids)
      and (v.team_id,v.template_id) = (t.team_id,t.id)
      and not exists (select from public.event_maps m where m.template_version_id = v.id)
      and not exists (select from private.event_map_replacements r where r.previous_version_id = v.id or r.replacement_version_id = v.id);
  delete from public.map_templates t
    where (t.team_id,t.event_id,t.hall_id) = (p_team_id,p_event_id,p_hall_id) and t.id = any(v_template_ids)
      and not exists (select from public.template_versions v where v.template_id = t.id);
  delete from private.event_purge_locks where team_id = p_team_id and event_id = p_event_id and transaction_id = txid_current();

  select coalesce(jsonb_agg(private.event_map_configuration_row(c) order by c.event_day),'[]'::jsonb)
    into v_configurations from private.event_map_halls c
    where (c.team_id,c.event_id,c.hall_id) = (p_team_id,p_event_id,p_hall_id) and ((v_undated and c.event_day is null) or c.event_day = any(v_target_days));
  select coalesce(jsonb_agg(jsonb_build_object('entity','event_map','entityId',m,'action','remove')),'[]'::jsonb)
    into v_changes from unnest(v_maps) m;
  v_changes := v_changes || jsonb_build_object('entity','activity_map_location','entityId',p_hall_id,
    'kind','hall','action','upsert','eventDays',v_target_days);
  return private.finish_map_lifecycle_command(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_payload,v_changes,
    v_result || jsonb_build_object('unapplied',true,'unappliedMapCount',cardinality(v_maps),
      'unmappedTaskCount',v_active_count,'configurations',v_configurations));
end;
$$;
revoke all on function private.unapply_activity_map(uuid, uuid, uuid, date[], uuid, boolean, integer, jsonb) from public, anon, authenticated, service_role;
grant execute on function private.unapply_activity_map(uuid, uuid, uuid, date[], uuid, boolean, integer, jsonb) to authenticated;

create function public.unapply_activity_map(
  p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_event_days date[], p_operation_id uuid,
  p_confirm_unmap_tasks boolean default false, p_expected_task_count integer default null,
  p_expected_targets jsonb default null
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.unapply_activity_map(p_team_id, p_event_id, p_hall_id, p_event_days, p_operation_id, p_confirm_unmap_tasks, p_expected_task_count, p_expected_targets);
$$;
revoke all on function public.unapply_activity_map(uuid, uuid, uuid, date[], uuid, boolean, integer, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.unapply_activity_map(uuid, uuid, uuid, date[], uuid, boolean, integer, jsonb) to authenticated;

-- Opt in only during preference replacement. Existing preview and replacement
-- callers continue to use the strict original spelling rules.
CREATE OR REPLACE FUNCTION private.event_map_replacement_plan(p_map public.event_maps, p_units jsonb, p_rules jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 set search_path = ''
AS $function$
  with new_units as materialized (
    select u->>'code' code,u->>'cellId' cell_key,u->>'prefix' prefix,u->>'number' booth_number,u->>'suffix' suffix
    from jsonb_array_elements(p_units) u
  ), new_by_identity as materialized (
    select prefix,booth_number,suffix,
      case when count(*)=1 then min(code) end as unique_code
    from new_units
    group by prefix,booth_number,suffix
  ), prev_units as materialized (
    select u->>'cellId' cell_key,u->>'suffix' suffix,u->>'code' code,u->>'prefix' prefix,u->>'number' booth_number
    from jsonb_array_elements(p_map.template_snapshot->'units') u
  ), prev_mapped as materialized (
    select prev.cell_key,prev.suffix,prev.prefix,prev.booth_number,prev.code as old_code,n.unique_code
    from prev_units prev
    left join new_by_identity n
      on n.prefix=prev.prefix and n.booth_number=prev.booth_number and n.suffix=prev.suffix
  ), joined_rows as materialized (
    select j.id,j.team_id,j.event_id,j.booth_a_id,j.booth_b_id
    from private.task_joined_booths j
    where j.team_id=p_map.team_id and j.event_id=p_map.event_id and j.event_map_id=p_map.id
  ), joined_old as materialized (
    select j.id,j.booth_a_id,j.booth_b_id,
      old_a.cell_key as a_cell_key,old_a.unit_suffix as a_suffix,old_a.normalized_booth_code as a_old_code,
      old_b.cell_key as b_cell_key,old_b.unit_suffix as b_suffix,old_b.normalized_booth_code as b_old_code
    from joined_rows j
    join public.event_booths old_a on old_a.team_id=j.team_id and old_a.event_id=j.event_id and old_a.id=j.booth_a_id
    join public.event_booths old_b on old_b.team_id=j.team_id and old_b.event_id=j.event_id and old_b.id=j.booth_b_id
  ), joined_pairs as materialized (
    select j.id,j.booth_a_id,j.booth_b_id,a.code a_code,b.code b_code
    from joined_old j
    join prev_units prev_a on
      prev_a.cell_key=j.a_cell_key and prev_a.suffix=j.a_suffix and prev_a.code=j.a_old_code
    join prev_units prev_b on
      prev_b.cell_key=j.b_cell_key and prev_b.suffix=j.b_suffix and prev_b.code=j.b_old_code
    left join new_units a on a.prefix=prev_a.prefix and a.booth_number=prev_a.booth_number and a.suffix=prev_a.suffix
    left join new_units b on b.cell_key=a.cell_key and b.prefix=prev_b.prefix and b.booth_number=prev_b.booth_number and b.suffix=prev_b.suffix
  ), joined_halves as materialized (
    select booth_a_id id,case when b_code is not null then a_code end code from joined_pairs
    union all
    select booth_b_id,b_code from joined_pairs
  ), effective_conflicts as (
    select distinct old_a.normalized_booth_code code
    from joined_pairs pair
    join public.event_booths old_a on old_a.id=pair.booth_a_id
    join private.field_task_locations l on l.team_id=p_map.team_id and l.event_id=p_map.event_id and l.map_id=p_map.id
      and l.joined_booth_id is null and l.archived_at is null
    join public.booth_tasks t on t.team_id=l.team_id and t.event_id=l.event_id and t.id=l.task_id
    where t.field_location_code is not null
      and coalesce(private.demand_booth_code(t.field_location_code,p_rules),t.field_location_code) in (pair.a_code,pair.b_code)
      and exists(select 1 from private.field_task_locations j where j.team_id=p_map.team_id and j.event_id=p_map.event_id
        and j.joined_booth_id=pair.id and j.archived_at is null)
  ), booth_base as materialized (
    -- Drive from prev_mapped (estimated >=100 rows) into the unique index event_booths_map_code_key
    -- so un-analyzed newly inserted event_booths never trigger a CTE Nested Loop.
    select b.id,b.team_id,b.event_id,b.cell_key,b.unit_suffix,b.normalized_booth_code as old_code,
      b.info_url,b.info_url_cleared,p.unique_code,
      p.prefix || case when p_map.numbering_rules->>'format' = 'hyphenated' then '' when p.prefix <> '' then '-' else '' end ||
        substr(p.old_code, length(p.prefix) + case when p_map.numbering_rules->>'format' = 'hyphenated' and p.prefix <> '' then 2 else 1 end) as alt_code,
      jsonb_set(p_map.numbering_rules, '{format}', to_jsonb(case when p_map.numbering_rules->>'format' = 'hyphenated' then 'compact' else 'hyphenated' end)) as alt_rules
    from prev_mapped p
    join public.event_booths b
      on b.team_id=p_map.team_id and b.event_id=p_map.event_id and b.event_map_id=p_map.id
      and b.normalized_booth_code=p.old_code
      and b.cell_key=p.cell_key and b.unit_suffix=p.suffix
  ), request_resolutions as materialized (
    select s.id,s.event_booth_id,s.requested_booth_code,b.old_code,
      coalesce(
        private.demand_booth_code(s.requested_booth_code,p_rules),
        -- The preferences RPC may change the separator across repeated replacements.
        -- Retain established physical identity when the immutable request matches either
        -- the current map's separator format or its alternate separator spelling.
        case when p_rules @> '{"preserveIdentity":true}' and (
          private.demand_booth_code(s.requested_booth_code,p_map.numbering_rules)=b.old_code
          or private.demand_booth_code(s.requested_booth_code,b.alt_rules)=b.alt_code
        ) then b.unique_code end,
        -- A concatenated spelling may have resolved to a real single booth (A0102 -> A-0102).
        -- Retain that physical identity when the replacement changes padding or the separator.
        case when private.demand_booth_code(s.requested_booth_code,p_map.template_snapshot->'rules') is null
          and private.match_map_single_code(p_map.team_id,p_map.event_id,p_map.id,p_map.template_snapshot->'rules',
            s.requested_booth_code)=b.old_code then b.unique_code end
      ) as target_code
    from public.source_requests s
    join booth_base b on b.id=s.event_booth_id
    where s.team_id=p_map.team_id and s.event_id=p_map.event_id
      and s.joined_booth_id is null
  ), request_booth_agg as materialized (
    select r.event_booth_id,
      count(*) as req_count,
      count(c.code) as matched_req_count,
      count(distinct c.code) as distinct_matched_count,
      min(c.code) as single_matched_code,
      count(*) filter(where
        private.demand_booth_code(r.requested_booth_code,p_map.template_snapshot->'rules') is distinct from r.old_code
        and c.code is distinct from j.code) as joined_mismatch_count
    from request_resolutions r
    left join new_units c on c.code=r.target_code
    left join joined_halves j on j.id=r.event_booth_id
    group by r.event_booth_id
  ), old_booths as materialized (
    select b.id,b.old_code,
      j.id is not null or coalesce(ra.req_count,0)>0 or b.info_url is not null or b.info_url_cleared
        or exists(select 1 from private.demand_booth_details d
          where d.team_id=b.team_id and d.event_id=b.event_id and d.event_booth_id=b.id)
        or exists(select 1 from private.demand_booth_customer_notes d
          where d.team_id=b.team_id and d.event_id=b.event_id and d.event_booth_id=b.id) as required,
      case
        when j.id is not null then case when coalesce(ra.joined_mismatch_count,0)=0 then j.code end
        when coalesce(ra.req_count,0)=0 then coalesce(b.unique_code,b.old_code)
        when ra.distinct_matched_count=1 and ra.matched_req_count=ra.req_count then ra.single_matched_code end as proposed_code
    from booth_base b
    left join joined_halves j on j.id=b.id
    left join request_booth_agg ra on ra.event_booth_id=b.id
  ), required as materialized (
    select b.*,count(*) over(partition by b.proposed_code) as proposals
    from old_booths b where b.required
  ), bindings as materialized (
    select r.id,r.proposed_code as code from required r join new_units c on c.code=r.proposed_code
    where r.proposals=1
    union all
    select b.id,c.code from old_booths b join new_units c
      on c.code=case when p_rules @> '{"preserveIdentity":true}' then b.proposed_code else b.old_code end
    where not b.required and not exists(select 1 from required r where r.proposed_code=c.code)
  )
  select jsonb_build_object(
    'blocked',coalesce((select jsonb_agg(blocked.code order by blocked.code) from (
      select r.old_code code from required r where not exists(select 1 from bindings b where b.id=r.id)
      union select code from effective_conflicts
    ) blocked),'[]'::jsonb),
    'matched_count',(select count(*) from required r join bindings b on b.id=r.id),
    'booth_count',jsonb_array_length(p_units),
    'bindings',coalesce((select jsonb_object_agg(b.code,b.id) from bindings b),'{}'::jsonb));
$function$
;
revoke all on function private.event_map_replacement_plan(public.event_maps,jsonb,jsonb)
  from public, anon, authenticated, service_role;

create function private.preview_activity_map_replacement_with_preferences(
  p_team_id uuid, p_event_id uuid, p_map_id uuid, p_source_id uuid,
  p_source_revision integer, p_booth_hyphenated boolean default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_map public.event_maps%rowtype;
  v_source_draft private.map_drafts%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_fmt text;
  v_rules jsonb;
  v_units jsonb;
  v_plan jsonb;
begin
  set local statement_timeout = '25s';
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'write') then
    raise exception 'An active activity manager is required.' using errcode = '42501';
  end if;
  if p_map_id is null or p_source_id is null or p_source_revision is null or p_source_revision < 1 then
    raise exception 'Choose a published map and saved template revision.' using errcode = '22023';
  end if;
  select * into v_map from public.event_maps m where (m.team_id,m.event_id,m.id) = (p_team_id,p_event_id,p_map_id);
  if not found then raise exception 'The published map is unavailable.' using errcode = '23503'; end if;
  select * into v_source_draft from private.map_drafts d
    where (d.team_id,d.id) = (p_team_id,p_source_id) and d.archived_at is null
      and (d.event_id is null or d.event_id = p_event_id);
  if not found then raise exception 'The saved map is unavailable.' using errcode = '23503'; end if;
  select * into v_source from private.map_draft_versions s
    where (s.team_id,s.draft_id,s.revision) = (p_team_id,p_source_id,p_source_revision);
  if not found or v_source_draft.hall_id is distinct from v_map.hall_id or v_source.hall_id is distinct from v_map.hall_id then
    raise exception 'Choose an available template revision for this hall.' using errcode = '23503';
  end if;
  v_fmt := case p_booth_hyphenated when true then 'hyphenated' when false then 'compact' else v_source.file#>>'{numbering,format}' end;
  v_rules := jsonb_set(v_source.file->'numbering', '{format}', to_jsonb(v_fmt));
  v_units := private.derive_event_map_units(v_source.file->'cells', v_rules);
  v_plan := private.event_map_replacement_plan(v_map, v_units, v_rules || '{"preserveIdentity":true}'::jsonb);
  return (v_plan - 'bindings') || jsonb_build_object('template_version_id', v_map.template_version_id);
end;
$$;
revoke all on function private.preview_activity_map_replacement_with_preferences(uuid, uuid, uuid, uuid, integer, boolean)
  from public, anon, authenticated, service_role;
grant execute on function private.preview_activity_map_replacement_with_preferences(uuid, uuid, uuid, uuid, integer, boolean)
  to authenticated;

create function public.preview_activity_map_replacement_with_preferences(
  p_team_id uuid, p_event_id uuid, p_map_id uuid, p_source_id uuid,
  p_source_revision integer, p_booth_hyphenated boolean default null
) returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.preview_activity_map_replacement_with_preferences(
    p_team_id, p_event_id, p_map_id, p_source_id, p_source_revision, p_booth_hyphenated);
$$;
revoke all on function public.preview_activity_map_replacement_with_preferences(uuid, uuid, uuid, uuid, integer, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.preview_activity_map_replacement_with_preferences(uuid, uuid, uuid, uuid, integer, boolean)
  to authenticated;

create function private.apply_activity_map_with_preferences(
  p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_source_id uuid,
  p_source_revision integer, p_day_plans jsonb, p_operation_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_command constant text := 'apply_activity_map_with_preferences';
  v_payload jsonb := jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'sourceId',p_source_id,
    'sourceRevision',p_source_revision,'dayPlans',p_day_plans);
  v_actor uuid;
  v_now timestamptz := clock_timestamp();
  v_source_draft private.map_drafts%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_copy private.map_draft_versions%rowtype;
  v_cfg private.event_map_halls%rowtype;
  v_map public.event_maps%rowtype;
  v_location jsonb;
  v_item jsonb;
  v_plan_day date;
  v_day date;
  v_expected integer;
  v_replace_map_id uuid;
  v_expected_version_id uuid;
  v_name text;
  v_fmt text;
  v_effective_file jsonb;
  v_effective_id uuid;
  v_effective_revision integer;
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_zoom_rule jsonb;
  v_label_style jsonb;
  v_units jsonb;
  v_content_hash text;
  v_version_id uuid;
  v_map_id uuid;
  v_plan jsonb;
  v_bindings jsonb;
  v_result jsonb;
  v_results jsonb := '[]';
  v_changes jsonb := '[]';
begin
  set local statement_timeout = '25s';
  if p_team_id is null or p_event_id is null or p_hall_id is null or p_operation_id is null
    or p_source_id is null or p_source_revision is null or p_source_revision < 1
    or jsonb_typeof(p_day_plans) is distinct from 'array' or p_day_plans = '[]'::jsonb then
    raise exception 'Choose a saved map and at least one activity day.' using errcode = '22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  if not exists (select from public.events e where (e.team_id,e.id) = (p_team_id,p_event_id)
                 and e.status in ('draft','prepared','active')) then
    raise exception 'The activity no longer accepts maps.' using errcode = '42501';
  end if;
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_actor,v_command,v_payload);
  if v_result is not null then return v_result; end if;
  if exists (select from jsonb_array_elements(p_day_plans) x group by x->>'eventDay' having count(*) > 1) then
    raise exception 'Duplicate activity day.' using errcode = '22023';
  end if;
  v_location := private.map_library_hall_location(p_team_id,p_hall_id,true);
  select * into v_source_draft from private.map_drafts d
    where (d.team_id,d.id) = (p_team_id,p_source_id) and d.archived_at is null
      and (d.event_id is null or d.event_id = p_event_id) for share;
  if not found then raise exception 'The saved map is unavailable.' using errcode = '23503'; end if;
  select * into v_source from private.map_draft_versions s
    where (s.team_id,s.draft_id,s.revision) = (p_team_id,p_source_id,p_source_revision);
  if not found then raise exception 'The saved map revision is unavailable.' using errcode = '23503'; end if;
  if v_source_draft.hall_id is distinct from p_hall_id or v_source.hall_id is distinct from p_hall_id
    or (v_source.location->>'venueId')::uuid is distinct from (v_location->>'venueId')::uuid then
    raise exception 'Choose a map revision assigned to this hall.' using errcode = '22023';
  end if;
  v_cells := v_source.file->'cells';
  v_groups := coalesce(v_source.file->'groups','[]'::jsonb);
  v_zoom_rule := v_source.file->'zoomRule';
  v_label_style := v_source.file->'labelStyle';
  v_background := coalesce(v_source.file->'background','{}'::jsonb);
  if v_source.image_hash is not null then
    if v_background = '{}'::jsonb or not private.map_asset_image_matches(v_source.image_path,p_team_id,v_source_draft.event_id,v_source.image_hash)
      or not private.map_library_image_available('stallrun-map-drafts',v_source.image_path) then
      raise exception 'The saved map background is unavailable.' using errcode = '23503';
    end if;
    v_background := v_background || jsonb_build_object('bucket','stallrun-map-drafts','path',v_source.image_path);
  end if;
  perform private.validate_event_map_groups(v_cells,v_groups);

  for v_item in select value from jsonb_array_elements(p_day_plans) loop
    if jsonb_typeof(v_item) <> 'object' or not (v_item ? 'eventDay')
      or (v_item->>'eventDay') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or jsonb_typeof(v_item->'expectedConfigurationRevision') is distinct from 'number'
      or (v_item->>'expectedConfigurationRevision') !~ '^[0-9]{1,10}$'
      or (v_item ? 'mapName' and jsonb_typeof(v_item->'mapName') <> 'string')
      or (v_item ? 'boothHyphenated' and jsonb_typeof(v_item->'boothHyphenated') <> 'boolean')
      or ((v_item->>'replaceMapId' is null) <> (v_item->>'expectedVersionId' is null)) then
      raise exception 'Invalid activity map day plan.' using errcode = '22023';
    end if;
    begin
      v_plan_day := (v_item->>'eventDay')::date;
      v_expected := (v_item->>'expectedConfigurationRevision')::integer;
      v_replace_map_id := (v_item->>'replaceMapId')::uuid;
      v_expected_version_id := (v_item->>'expectedVersionId')::uuid;
    exception when data_exception then
      raise exception 'Invalid day, revision or map identifier.' using errcode = '22023';
    end;
    v_day := private.event_effective_day(p_team_id,p_event_id,v_plan_day);
    if v_day is distinct from v_plan_day then
      raise exception 'The activity day was updated elsewhere.' using errcode = 'PT409';
    end if;
    v_name := coalesce(v_item->>'mapName',v_source.file->>'name');
    if v_name collate "C" ~ '[[:cntrl:]]' then
      raise exception 'Map names cannot contain control characters.' using errcode = '22023';
    end if;
    v_name := regexp_replace(v_name,'^[[:space:]　]+|[[:space:]　]+$','','g');
    if v_name is null or length(v_name) not between 1 and 200 then
      raise exception 'Invalid map name.' using errcode = '22023';
    end if;
    v_fmt := case (v_item->>'boothHyphenated')::boolean when true then 'hyphenated'
      when false then 'compact' else v_source.file#>>'{numbering,format}' end;
    v_effective_file := jsonb_set(jsonb_set(v_source.file,'{name}',to_jsonb(v_name)),'{numbering,format}',to_jsonb(v_fmt));
    v_rules := v_effective_file->'numbering';
    v_units := private.derive_event_map_units(v_cells,v_rules);
    v_content_hash := encode(sha256(convert_to(private.event_map_snapshot_json(
      1,v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style)::text,'UTF8')),'hex');

    if v_replace_map_id is not null then
      select * into v_map from public.event_maps m
        where (m.team_id,m.event_id,m.id,m.hall_id) = (p_team_id,p_event_id,v_replace_map_id,p_hall_id)
          and m.event_day is not distinct from v_day for update;
      if not found then raise exception 'The published map is unavailable.' using errcode = '23503'; end if;
      if v_map.template_version_id <> v_expected_version_id then
        raise exception 'The published map changed.' using errcode = 'PT409';
      end if;
      -- This planning hint is never part of the published numbering or hash.
      v_plan := private.event_map_replacement_plan(v_map,v_units,v_rules || '{"preserveIdentity":true}'::jsonb);
      if v_plan->'blocked' <> '[]'::jsonb then
        raise exception 'Existing requests cannot be uniquely matched to the replacement map.' using errcode = '23514';
      end if;
    end if;
    select * into v_cfg from private.event_map_halls c
      where (c.team_id,c.event_id,c.hall_id) = (p_team_id,p_event_id,p_hall_id)
        and c.event_day is not distinct from v_day for update;
    if coalesce(v_cfg.revision,0) <> v_expected or v_cfg.revision >= 2147483647 then
      raise exception 'The activity hall configuration was updated elsewhere.' using errcode = 'PT409';
    end if;
    if v_replace_map_id is null and exists (select from public.event_maps m
      where (m.team_id,m.event_id,m.hall_id) = (p_team_id,p_event_id,p_hall_id)
        and m.event_day is not distinct from v_day) then
      raise exception 'The hall already has an applied map for this day.' using errcode = '23505';
    end if;
    if v_expected = 0 then
      insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
        values (p_team_id,p_event_id,p_hall_id,v_day,v_actor) returning * into v_cfg;
    end if;

    if v_source_draft.event_id is not null and (v_source_draft.event_day is distinct from v_day
      or v_cfg.draft_id is distinct from p_source_id or v_source_draft.revision <> p_source_revision) then
      raise exception 'The selected activity draft or its revision changed.' using errcode = 'PT409';
    end if;
    if v_source_draft.event_id is null or v_effective_file is distinct from v_source.file then
      v_copy := private.copy_activity_map_version_impl(p_team_id,p_event_id,p_hall_id,v_day,
        case when v_source_draft.event_id is not null then p_source_id
             when v_replace_map_id is not null then v_cfg.draft_id end,
        v_effective_file,v_location,v_source.image_hash,v_source.image_path,gen_random_uuid(),v_actor,v_now,true);
      v_effective_id := v_copy.draft_id;
      v_effective_revision := v_copy.revision;
    else
      v_effective_id := p_source_id;
      v_effective_revision := p_source_revision;
      if v_source_draft.source_template_id is not null then
        update private.map_drafts set source_template_id = null, source_template_revision = null, source_applied_at = null
          where (team_id,event_id,id) = (p_team_id,p_event_id,p_source_id);
      end if;
    end if;
    v_version_id := private.find_or_publish_event_template_version(p_team_id,p_event_id,p_hall_id,v_name,1,
      v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style,v_content_hash);
    update private.event_map_halls c set draft_id = v_effective_id, published_draft_revision = v_effective_revision,
      published_version_id = v_version_id, applied_template_id = null, applied_template_revision = null,
      applied_template_at = null, revision = c.revision + 1, updated_at = v_now, updated_by = v_actor
    where (c.team_id,c.event_id,c.hall_id) = (p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day
    returning * into strict v_cfg;

    if v_replace_map_id is null then
      insert into public.event_maps(team_id, event_id, hall_id, event_day, template_version_id, name)
        values (p_team_id, p_event_id, p_hall_id, v_day, v_version_id, v_name) returning id into v_map_id;
      perform set_config('sokubuy.skip_booth_snapshot_validation', 'on', true);
      insert into public.event_booths(team_id, event_id, event_map_id, cell_key, unit_suffix, normalized_booth_code, geometry,
          unit_order, unit_prefix, unit_number)
        select p_team_id, p_event_id, v_map_id, u.val->>'cellId', u.val->>'suffix', u.val->>'code', u.val->'hitArea',
          u.ord::integer, u.val->>'prefix', (u.val->>'number')::bigint
        from jsonb_array_elements(v_units) with ordinality as u(val, ord);
      perform set_config('sokubuy.skip_booth_snapshot_validation', '', true);

      -- Single codes resolve through field_task_locations. A saved combined code
      -- needs a new pair ID. Only recreate exact, unoccupied split cells.
      if exists (select from public.booth_tasks t where (t.team_id,t.event_id,t.field_location_hall_id)
          = (p_team_id,p_event_id,p_hall_id) and t.field_location_day is not distinct from v_day
          and t.event_booth_id is null and t.field_location_code ~ '(ab$|·)') then
        with pairs as materialized (
          select a.id as a_id, b.id as b_id,
            private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix) as code
          from public.event_booths a join public.event_booths b
            on b.event_map_id = a.event_map_id and b.cell_key = a.cell_key and b.unit_order = a.unit_order + 1
          where a.event_map_id = v_map_id
        ), targets as materialized (
          select p.*,t.id as task_id from pairs p join public.booth_tasks t on t.field_location_code = p.code
          where (t.team_id,t.event_id,t.field_location_hall_id) = (p_team_id,p_event_id,p_hall_id)
            and t.field_location_day is not distinct from v_day and t.event_booth_id is null
            and not exists (select from private.field_task_locations l where l.map_id = v_map_id
              and l.archived_at is null and l.mapped_booth_id in (p.a_id,p.b_id))
        )
        insert into private.task_joined_booths(team_id,event_id,event_map_id,booth_a_id,booth_b_id)
          select distinct p_team_id,p_event_id,v_map_id,a_id,b_id from targets;
        if found then
          update public.booth_tasks t set field_joined_booth_id = j.id, version = t.version + 1, updated_at = v_now
          from private.task_joined_booths j join public.event_booths a on a.id = j.booth_a_id
          join public.event_booths b on b.id = j.booth_b_id
          where j.event_map_id = v_map_id and (t.team_id,t.event_id,t.field_location_hall_id) = (p_team_id,p_event_id,p_hall_id)
            and t.field_location_day is not distinct from v_day and t.event_booth_id is null
            and t.field_location_code = private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix);
        end if;
      end if;
    else
      v_map_id := v_map.id;
      -- Pin relocated single-booth tasks resolving by field_location_code before changing booth codes.
      with relocated as materialized (
        select l.task_id, l.mapped_booth_id
        from public.booth_tasks t
        join private.field_task_locations l
          on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
        where (t.team_id, t.event_id) = (p_team_id, p_event_id)
          and l.map_id = v_map.id
          and t.field_location_code is not null
          and t.field_location_booth_id is null
          and t.field_joined_booth_id is null
          and l.mapped_booth_id is not null
          and exists (select from jsonb_each_text(v_plan->'bindings') b where b.value::uuid = l.mapped_booth_id)
      )
      update public.booth_tasks t set field_location_booth_id = r.mapped_booth_id
      from relocated r where t.id = r.task_id;
      insert into private.event_map_replacements(team_id, event_id, map_id, previous_version_id, replacement_version_id,
          source_template_id, source_template_revision, previous_map, previous_booths, replaced_by)
        select p_team_id, p_event_id, v_map.id, v_map.template_version_id, v_version_id, v_effective_id, v_effective_revision,
          to_jsonb(v_map), coalesce(jsonb_agg(to_jsonb(b) order by b.normalized_booth_code), '[]'::jsonb), v_actor
        from public.event_booths b where (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, v_map.id);
      perform set_config('stallrun.map_replacement', v_version_id::text, true);
      update public.event_maps m set template_version_id = v_version_id, name = v_name where m.id = v_map.id;

      set constraints public.event_booths_map_code_key, public.event_booths_map_cell_suffix_key deferred;
      v_bindings := v_plan->'bindings';
      -- DML CTEs share a snapshot. Bound, obsolete and new rows are disjoint,
      -- and the existing deferred uniqueness checks cover swaps of cells/codes.
      perform set_config('sokubuy.skip_booth_snapshot_validation', 'on', true);
      with bound_map as materialized (
        select key as code, value::uuid as booth_id from jsonb_each_text(v_bindings)
      ), units as materialized (
        select bm.booth_id, u.val->>'cellId' as cell_key, u.val->>'suffix' as unit_suffix,
          u.val->>'code' as code, u.val->'hitArea' as geometry, u.ord::integer as unit_order,
          u.val->>'prefix' as unit_prefix, (u.val->>'number')::bigint as unit_number
        from jsonb_array_elements(v_units) with ordinality as u(val, ord)
        left join bound_map bm on bm.code = u.val->>'code'
      ), obsolete as (
        delete from public.event_booths b
        where (b.team_id,b.event_id,b.event_map_id) = (p_team_id,p_event_id,v_map.id)
          and not exists(select from bound_map bm where bm.booth_id=b.id)
      ), rebound as (
        update public.event_booths b
        set cell_key = u.cell_key, unit_suffix = u.unit_suffix, normalized_booth_code = u.code,
          geometry = u.geometry, is_current_unit = true, unit_order = u.unit_order,
          unit_prefix = u.unit_prefix, unit_number = u.unit_number
        from units u
        where (b.team_id,b.event_id,b.event_map_id,b.id) = (p_team_id,p_event_id,v_map.id,u.booth_id)
          and (b.cell_key,b.unit_suffix,b.normalized_booth_code,b.geometry,b.is_current_unit,b.unit_order,b.unit_prefix,b.unit_number)
            is distinct from (u.cell_key,u.unit_suffix,u.code,u.geometry,true,u.unit_order,u.unit_prefix,u.unit_number)
      )
      insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry,
        unit_order,unit_prefix,unit_number)
        select p_team_id,p_event_id,v_map.id,cell_key,unit_suffix,code,geometry,unit_order,unit_prefix,unit_number
        from units where booth_id is null;
      perform set_config('sokubuy.skip_booth_snapshot_validation', '', true);
      set constraints public.event_booths_map_code_key, public.event_booths_map_cell_suffix_key immediate;
      perform set_config('stallrun.map_replacement', '', true);


      with refreshed as (
        select r.id, jsonb_agg(case when b.id is null then s.stop else
          jsonb_set(s.stop,'{boothCode}',to_jsonb(b.normalized_booth_code)) end order by s.ord) as stops
        from public.field_routes r cross join lateral jsonb_array_elements(r.stops) with ordinality s(stop,ord)
        left join public.event_booths b on b.event_map_id = r.event_map_id and b.id::text = s.stop->>'boothId'
        where (r.team_id,r.event_id,r.event_map_id) = (p_team_id,p_event_id,v_map_id)
        group by r.id
      )
      update public.field_routes r set stops = f.stops, version = r.version + 1, updated_by = v_actor, updated_at = v_now
        from refreshed f where r.id = f.id and r.stops is distinct from f.stops;
    end if;
    v_changes := v_changes || jsonb_build_object('entity','event_map','entityId',v_map_id,'action','upsert');
    v_results := v_results || jsonb_build_object('eventDay',v_day,
      'action',case when v_replace_map_id is null then 'apply' else 'replace' end,
      'mapId',v_map_id,'mapName',v_name,'boothHyphenated',v_fmt = 'hyphenated',
      'boothCount',jsonb_array_length(v_units),'configuration',private.event_map_configuration_row(v_cfg));
  end loop;
  return private.finish_map_lifecycle_command(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_payload,v_changes,
    jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'hallId',p_hall_id,'results',v_results));
end;
$$;
revoke all on function private.apply_activity_map_with_preferences(uuid, uuid, uuid, uuid, integer, jsonb, uuid) from public, anon, authenticated, service_role;
grant execute on function private.apply_activity_map_with_preferences(uuid, uuid, uuid, uuid, integer, jsonb, uuid) to authenticated;

create function public.apply_activity_map_with_preferences(
  p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_source_id uuid,
  p_source_revision integer, p_day_plans jsonb, p_operation_id uuid
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.apply_activity_map_with_preferences(p_team_id, p_event_id, p_hall_id, p_source_id, p_source_revision, p_day_plans, p_operation_id);
$$;
revoke all on function public.apply_activity_map_with_preferences(uuid, uuid, uuid, uuid, integer, jsonb, uuid) from public, anon, authenticated, service_role;
grant execute on function public.apply_activity_map_with_preferences(uuid, uuid, uuid, uuid, integer, jsonb, uuid) to authenticated;

create function private.reorder_activity_map_locations(
  p_team_id uuid, p_event_id uuid, p_kind text, p_ordered_ids uuid[], p_venue_id uuid default null,
  p_expected_revision integer default null, p_operation_id uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_command constant text := 'reorder_activity_map_locations';
  v_payload jsonb := jsonb_build_object('eventId',p_event_id,'kind',p_kind,'orderedIds',p_ordered_ids,
    'venueId',p_venue_id,'expectedRevision',p_expected_revision);
  v_actor uuid;
  v_result jsonb;
  v_now timestamptz := clock_timestamp();
  v_order_rev integer;
  v_next_order_rev integer;
  v_count integer := cardinality(p_ordered_ids);
begin
  if p_team_id is null or p_event_id is null or p_operation_id is null or p_kind is null
    or p_kind not in ('venue','hall') or p_expected_revision < 0 or coalesce(v_count,0) = 0
    or array_ndims(p_ordered_ids) <> 1 or (select count(distinct id) from unnest(p_ordered_ids) id) <> v_count then
    raise exception 'Invalid activity location order.' using errcode = '22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_actor,v_command,v_payload);
  if v_result is not null then return v_result; end if;
  select map_location_order_revision into strict v_order_rev from public.events
    where (team_id,id) = (p_team_id,p_event_id) for update;
  if p_expected_revision <> v_order_rev or v_order_rev = 2147483647 then
    raise exception 'The location order changed.' using errcode = 'PT409';
  end if;
  if p_kind = 'venue' then
    if (select count(*) from public.venues where team_id = p_team_id and archived_at is null
      and id = any(p_ordered_ids)) <> v_count then
      raise exception 'A venue is unavailable.' using errcode = '23503';
    end if;
    insert into private.activity_map_venues(team_id,event_id,venue_id,attached_by,sort_order)
      select p_team_id,p_event_id,x.id,v_actor,x.ord-1 from unnest(p_ordered_ids) with ordinality x(id,ord)
      on conflict (team_id,event_id,venue_id) do update set sort_order = excluded.sort_order;
    with remaining as (
      select venue_id,v_count + row_number() over (order by sort_order nulls last, venue_id) - 1 as pos
      from private.activity_map_venues
      where (team_id,event_id) = (p_team_id,p_event_id) and not (venue_id = any(p_ordered_ids))
    )
    update private.activity_map_venues a set sort_order = r.pos from remaining r
      where (a.team_id,a.event_id,a.venue_id) = (p_team_id,p_event_id,r.venue_id);
  else
    if (p_venue_id is not null and not exists (select from public.venues
          where (team_id,id) = (p_team_id,p_venue_id) and archived_at is null))
      or (select count(*) from public.halls where team_id = p_team_id and archived_at is null
          and (p_venue_id is null or venue_id = p_venue_id) and id = any(p_ordered_ids)) <> v_count then
      raise exception 'A hall or its venue is unavailable.' using errcode = '23503';
    end if;
    insert into private.activity_map_hall_orders(team_id,event_id,hall_id,sort_order,updated_by,updated_at)
      select p_team_id,p_event_id,x.id,x.ord-1,v_actor,v_now from unnest(p_ordered_ids) with ordinality x(id,ord)
      on conflict (team_id,event_id,hall_id) do update set sort_order = excluded.sort_order,
        updated_by = excluded.updated_by, updated_at = excluded.updated_at;
    with remaining as (
      select ho.hall_id,v_count + row_number() over (partition by h.venue_id order by ho.sort_order,ho.hall_id) - 1 as pos
      from private.activity_map_hall_orders ho join public.halls h on (h.team_id,h.id) = (ho.team_id,ho.hall_id)
      where (ho.team_id,ho.event_id) = (p_team_id,p_event_id) and not (ho.hall_id = any(p_ordered_ids))
        and h.venue_id in (select venue_id from public.halls where team_id = p_team_id and id = any(p_ordered_ids))
    )
    update private.activity_map_hall_orders ho set sort_order = r.pos, updated_at = v_now, updated_by = v_actor
      from remaining r where (ho.team_id,ho.event_id,ho.hall_id) = (p_team_id,p_event_id,r.hall_id);
  end if;
  update public.events set map_location_order_revision = map_location_order_revision + 1
    where (team_id,id) = (p_team_id,p_event_id) returning map_location_order_revision into v_next_order_rev;
  return private.finish_map_lifecycle_command(p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_payload,
    jsonb_build_array(jsonb_build_object('entity','activity_map_location','entityId',p_event_id,'kind',p_kind,'action','reorder')),
    (v_payload - 'expectedRevision') || jsonb_build_object('teamId',p_team_id,'orderRevision',v_next_order_rev));
end;
$$;
revoke all on function private.reorder_activity_map_locations(uuid, uuid, text, uuid[], uuid, integer, uuid) from public, anon, authenticated, service_role;
grant execute on function private.reorder_activity_map_locations(uuid, uuid, text, uuid[], uuid, integer, uuid) to authenticated;

create function public.reorder_activity_map_locations(
  p_team_id uuid, p_event_id uuid, p_kind text, p_ordered_ids uuid[], p_venue_id uuid default null,
  p_expected_revision integer default null, p_operation_id uuid default null
) returns jsonb language sql security invoker set search_path = '' as $$
  select private.reorder_activity_map_locations(p_team_id, p_event_id, p_kind, p_ordered_ids, p_venue_id, p_expected_revision, p_operation_id);
$$;
revoke all on function public.reorder_activity_map_locations(uuid, uuid, text, uuid[], uuid, integer, uuid) from public, anon, authenticated, service_role;
grant execute on function public.reorder_activity_map_locations(uuid, uuid, text, uuid[], uuid, integer, uuid) to authenticated;

create or replace function private.list_activity_map_venues(p_team_id uuid, p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_venues jsonb := '[]';
  v_orders jsonb := '{}';
  v_revision integer;
begin
  perform private.member_actor();
  if p_event_id is not null and private.map_asset_capability(p_team_id,p_event_id,'read') then
    select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',v.name) ||
      case when a.sort_order is not null then jsonb_build_object('sortOrder',a.sort_order) else '{}'::jsonb end
      order by a.sort_order nulls last,v.name,v.id),'[]'::jsonb) into v_venues
    from private.activity_map_venues a join public.venues v on (v.team_id,v.id) = (a.team_id,a.venue_id)
      where (a.team_id,a.event_id) = (p_team_id,p_event_id) and v.archived_at is null;
    select coalesce(jsonb_object_agg(ho.hall_id::text,ho.sort_order),'{}'::jsonb) into v_orders
      from private.activity_map_hall_orders ho where (ho.team_id,ho.event_id) = (p_team_id,p_event_id);
  elsif not private.my_event_day_access(p_team_id,p_event_id) then
    raise exception 'Activity map venues are unavailable.' using errcode = '42501';
  end if;
  select map_location_order_revision into v_revision from public.events where (team_id,id) = (p_team_id,p_event_id);
  return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'venues',v_venues,
    'orderRevision',v_revision,'hallOrders',v_orders);
end;
$$;

CREATE OR REPLACE FUNCTION private.list_event_map_configuration(p_team_id uuid, p_event_id uuid)
 RETURNS TABLE(team_id uuid, event_id uuid, venue_id uuid, venue_name text, hall_id uuid, hall_name text, configuration_revision integer, draft_id uuid, draft_revision integer, draft_name text, source_template_id uuid, source_template_revision integer, source_template_name text, source_applied_at timestamp with time zone, published_map_id uuid, updated_at timestamp with time zone, updated_by uuid, draft jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 set search_path = ''
AS $function$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'read') then
    raise exception 'The activity map configuration is unavailable.' using errcode='42501'; end if;
  return query select row.* from private.event_map_halls c cross join lateral
    jsonb_to_record(private.event_map_configuration_row(c)) as row(team_id uuid,event_id uuid,venue_id uuid,venue_name text,
      hall_id uuid,hall_name text,configuration_revision integer,draft_id uuid,draft_revision integer,draft_name text,
      source_template_id uuid,source_template_revision integer,source_template_name text,source_applied_at timestamptz,
      published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb)
    left join private.activity_map_venues av
      on (av.team_id,av.event_id,av.venue_id) = (c.team_id,c.event_id,row.venue_id)
    left join private.activity_map_hall_orders ho
      on (ho.team_id,ho.event_id,ho.hall_id) = (c.team_id,c.event_id,c.hall_id)
    where c.team_id=p_team_id and c.event_id=p_event_id
      and private.show_activity_map_hall(c,row.published_map_id)
      and c.event_day is not distinct from private.event_effective_day(p_team_id,p_event_id,null)
    order by av.sort_order nulls last, row.venue_name, row.venue_id,
      ho.sort_order nulls last, row.hall_name, row.hall_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION private.list_event_map_configuration_for_days(p_team_id uuid, p_event_id uuid)
 RETURNS TABLE(team_id uuid, event_id uuid, venue_id uuid, venue_name text, hall_id uuid, hall_name text, configuration_revision integer, draft_id uuid, draft_revision integer, draft_name text, source_template_id uuid, source_template_revision integer, source_template_name text, source_applied_at timestamp with time zone, published_map_id uuid, updated_at timestamp with time zone, updated_by uuid, draft jsonb, event_day date, published_draft_revision integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 set search_path = ''
AS $function$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'read') then
    raise exception 'The activity map configuration is unavailable.' using errcode='42501'; end if;
  return query select row.* from private.event_map_halls c cross join lateral
    jsonb_to_record(private.event_map_configuration_row(c)) as row(team_id uuid,event_id uuid,venue_id uuid,venue_name text,
      hall_id uuid,hall_name text,configuration_revision integer,draft_id uuid,draft_revision integer,draft_name text,
      source_template_id uuid,source_template_revision integer,source_template_name text,source_applied_at timestamptz,
      published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb,event_day date,published_draft_revision integer)
    left join private.activity_map_venues av
      on (av.team_id,av.event_id,av.venue_id) = (c.team_id,c.event_id,row.venue_id)
    left join private.activity_map_hall_orders ho
      on (ho.team_id,ho.event_id,ho.hall_id) = (c.team_id,c.event_id,c.hall_id)
    where c.team_id=p_team_id and c.event_id=p_event_id and private.show_activity_map_hall(c,row.published_map_id)
    order by row.event_day, av.sort_order nulls last, row.venue_name, row.venue_id,
      ho.sort_order nulls last, row.hall_name, row.hall_id;
end;
$function$
;

CREATE OR REPLACE FUNCTION private.list_event_map_configuration_summaries(p_team_id uuid, p_event_id uuid)
 RETURNS TABLE(team_id uuid, event_id uuid, venue_id uuid, venue_name text, hall_id uuid, hall_name text, configuration_revision integer, draft_id uuid, draft_revision integer, draft_name text, source_template_id uuid, source_template_revision integer, source_template_name text, source_applied_at timestamp with time zone, published_map_id uuid, updated_at timestamp with time zone, updated_by uuid, draft jsonb, event_day date, published_draft_revision integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 set search_path = ''
AS $function$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id, p_event_id, 'read') then
    raise exception 'The activity map configuration is unavailable.' using errcode = '42501';
  end if;
  return query
    select row.*
    from private.event_map_halls c
    cross join lateral jsonb_to_record(private.event_map_configuration_summary_row(c)) as row(
      team_id uuid, event_id uuid, venue_id uuid, venue_name text, hall_id uuid, hall_name text,
      configuration_revision integer, draft_id uuid, draft_revision integer, draft_name text,
      source_template_id uuid, source_template_revision integer, source_template_name text,
      source_applied_at timestamptz, published_map_id uuid, updated_at timestamptz, updated_by uuid,
      draft jsonb, event_day date, published_draft_revision integer
    )
    left join private.activity_map_venues av
      on (av.team_id,av.event_id,av.venue_id) = (c.team_id,c.event_id,row.venue_id)
    left join private.activity_map_hall_orders ho
      on (ho.team_id,ho.event_id,ho.hall_id) = (c.team_id,c.event_id,c.hall_id)
    where c.team_id = p_team_id and c.event_id = p_event_id and private.show_activity_map_hall(c, row.published_map_id)
    order by row.event_day, av.sort_order nulls last, row.venue_name, row.venue_id,
      ho.sort_order nulls last, row.hall_name, row.hall_id;
end;
$function$
;

create function private.list_event_maps_ordered(
  p_team_id uuid, p_event_id uuid
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_full boolean;
  v_result jsonb;
begin
  perform private.member_actor();
  v_full := private.can_read_event(p_team_id,p_event_id);
  if not (v_full or private.my_event_day_access(p_team_id,p_event_id)) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',m.id,'name',m.name,'event_day',m.event_day,'template_version_id',m.template_version_id,
    'template_content_hash',m.template_content_hash,'created_at',m.created_at,'published_booth_count',m.published_booth_count,
    'venue_sort_order',av.sort_order,'hall_sort_order',ho.sort_order,
    'event',jsonb_build_object('name',e.name),
    'hall',jsonb_build_object('id',h.id,'name',h.name,'sort_order',ho.sort_order,
      'venue',jsonb_build_object('id',v.id,'name',v.name,'sort_order',av.sort_order)),
    'template',jsonb_build_object('version',tv.version,'template_id',tv.template_id)
  ) order by m.event_day nulls last, av.sort_order nulls last, v.name, v.id,
      ho.sort_order nulls last, h.name, h.id, m.name, m.id),'[]'::jsonb) into v_result
  from public.event_maps m
  join public.events e on (e.team_id,e.id) = (m.team_id,m.event_id)
  join public.halls h on (h.team_id,h.id) = (m.team_id,m.hall_id)
  join public.venues v on (v.team_id,v.id) = (h.team_id,h.venue_id)
  join public.template_versions tv on (tv.team_id,tv.id) = (m.team_id,m.template_version_id)
  left join private.activity_map_venues av on (av.team_id,av.event_id,av.venue_id) = (m.team_id,m.event_id,v.id)
  left join private.activity_map_hall_orders ho on (ho.team_id,ho.event_id,ho.hall_id) = (m.team_id,m.event_id,h.id)
  where (m.team_id,m.event_id) = (p_team_id,p_event_id)
    and (v_full or private.my_event_day_operation(p_team_id,p_event_id,m.event_day));
  return v_result;
end;
$$;
revoke all on function private.list_event_maps_ordered(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.list_event_maps_ordered(uuid, uuid) to authenticated;

create function public.list_event_maps_ordered(
  p_team_id uuid, p_event_id uuid
) returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.list_event_maps_ordered(p_team_id, p_event_id);
$$;
revoke all on function public.list_event_maps_ordered(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_event_maps_ordered(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
