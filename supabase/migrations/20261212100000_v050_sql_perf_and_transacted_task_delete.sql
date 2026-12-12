-- v0.5.0:
--   1. Set-based O(active_tasks + receipts + paths) SQL paths for 7,576-booth maps:
--      - public.media_authorize_reads (demand images, field photos, booth notes, field chat, task comments)
--      - private.task_entry_catalog (zero template_snapshot reads via event_booths unit_order/unit_prefix/unit_number)
--      - private.list_demand_tasks_before_order_notes & private.list_demand_tasks (single identity map, materialized day scope)
--      - private.field_snapshot & private.field_edits_snapshot (unified set-based O(active_tasks + receipts))
--      - private.get_field_booth_deferrals (deferral-first set join with materialized day & reminder scopes)
--   2. Plan B unsettled transacted task deletion ledger closure:
--      - field_task_location_command ('remove') with strict allowTransacted & purchaseHandling ('void' | 'to_unallocated')
--      - Safe pending shortage settlement before archive while preserving field_booth_pending_move_guard on relocate/edit
--      - Active flag on field_booth_unallocated_items so fully-removed receipts & legacy purchases remain visible/reviewable
--      - Preserve booth expenses in reconciliation & snapshot when active unallocated items remain
--      - Full purchase snapshot in event_changes and passthrough in list_field_task_activity
begin;
set local lock_timeout = '5s';

-- ============================================================================
-- 1. Schema additions, backfills, triggers & indexes
-- ============================================================================

alter table public.event_booths
  add column if not exists unit_order integer,
  add column if not exists unit_prefix text,
  add column if not exists unit_number bigint;

alter table public.event_booths disable trigger event_booth_immutable;
alter table public.event_booths disable trigger event_booth_snapshot_update;
with units as materialized (
  select m.team_id, m.event_id, m.id as map_id,
    u.val->>'cellId' as cell_key,
    u.val->>'suffix' as suffix,
    u.val->>'code' as code,
    u.val->>'prefix' as unit_prefix,
    (u.val->>'number')::bigint as unit_number,
    u.ord::integer as unit_order
  from public.event_maps m
  cross join lateral jsonb_array_elements(m.template_snapshot->'units') with ordinality as u(val, ord)
)
update public.event_booths b
set unit_order = u.unit_order,
    unit_prefix = u.unit_prefix,
    unit_number = u.unit_number
from units u
where (u.team_id, u.event_id, u.map_id, u.cell_key, u.suffix, u.code)
    = (b.team_id, b.event_id, b.event_map_id, b.cell_key, b.unit_suffix, b.normalized_booth_code);
alter table public.event_booths enable trigger event_booth_snapshot_update;
alter table public.event_booths enable trigger event_booth_immutable;

create or replace function private.sync_event_booth_unit_fields() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_base text;
  v_parts text[];
begin
  if new.unit_prefix is null or new.unit_number is null then
    v_base := case
      when new.unit_suffix <> '' and right(new.normalized_booth_code, length(new.unit_suffix)) = new.unit_suffix
        then left(new.normalized_booth_code, -length(new.unit_suffix))
      else new.normalized_booth_code
    end;
    v_parts := regexp_match(v_base collate "C", '^(.+?)-?([0-9]+)$');
    if v_parts is not null then
      if new.unit_prefix is null then new.unit_prefix := v_parts[1]; end if;
      if new.unit_number is null then new.unit_number := v_parts[2]::bigint; end if;
    end if;
  end if;
  if new.unit_order is null and new.is_current_unit then
    new.unit_order := 0;
  end if;
  return new;
end;
$$;
revoke all on function private.sync_event_booth_unit_fields() from public, anon, authenticated, service_role;

drop trigger if exists event_booth_sync_unit_fields on public.event_booths;
create trigger event_booth_sync_unit_fields
  before insert or update of normalized_booth_code, unit_suffix on public.event_booths
  for each row execute function private.sync_event_booth_unit_fields();

create index if not exists event_booths_current_catalog_idx
  on public.event_booths (team_id, event_id, event_map_id, unit_prefix, unit_number, unit_suffix, id)
  where is_current_unit;

create index if not exists booth_tasks_active_page_idx
  on public.booth_tasks (team_id, event_id, id)
  where archived_at is null;

alter table private.field_booth_purchase_receipts
  add column if not exists expense_retained boolean not null default false;

alter table private.field_booth_unallocated_items
  add column if not exists active boolean not null default true;

update private.field_booth_unallocated_items u
set active = false
where u.active
  and not exists (
    select 1 from private.field_booth_purchase_members m
    where m.receipt_id = u.receipt_id and m.product_key = u.product_key and m.active
  );

create index if not exists field_booth_unallocated_active_idx
  on private.field_booth_unallocated_items (team_id, event_id, receipt_id)
  where active;

create index if not exists field_booth_members_receipt_active_idx
  on private.field_booth_purchase_members (receipt_id, product_key)
  where active;

-- Shared set-based helper: resolve a user's event day access once per (team_id, event_id).
create or replace function private.event_user_day_scope(p_team_id uuid, p_event_id uuid, p_user_id uuid)
returns table(has_full boolean, allowed_days date[])
language sql stable security definer set search_path = '' as $$
  with full_access as (
    select private.has_full_event_access(p_team_id, p_event_id, p_user_id) as has_full
  )
  select f.has_full,
    case when f.has_full then null::date[]
    else coalesce((
      select array_agg(distinct member.day)
      from private.event_day_members member
      join public.team_members m on (m.team_id, m.user_id) = (member.team_id, member.user_id)
      where (member.team_id, member.event_id, member.user_id) = (p_team_id, p_event_id, p_user_id)
        and member.active and m.status = 'active'
    ), '{}'::date[]) end
  from full_access f;
$$;
revoke all on function private.event_user_day_scope(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- ============================================================================
-- 2. Maintain unit_order / unit_prefix / unit_number on map publish & replace
-- ============================================================================

create or replace function private.apply_activity_map_for_day_impl(
  p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_source_id uuid,
  p_source_revision integer, p_expected_configuration_revision integer,
  p_operation_id uuid, p_event_day date, p_detach_team_template boolean
) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_command constant text := case when p_detach_team_template then 'apply_activity_map_copy_for_day' else 'apply_activity_map_for_day' end;
  v_existing_command text;
  v_payload jsonb := jsonb_build_object('eventId', p_event_id, 'hallId', p_hall_id, 'sourceId', p_source_id,
    'sourceRevision', p_source_revision, 'expectedConfigurationRevision', p_expected_configuration_revision, 'eventDay', p_event_day);
  v_actor uuid;
  v_day date;
  v_location jsonb;
  v_copy private.map_draft_versions%rowtype;
  v_effective_id uuid;
  v_effective_revision integer;
  v_configuration private.event_map_halls%rowtype;
  v_source_draft private.map_drafts%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_name text;
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_zoom_rule jsonb;
  v_label_style jsonb;
  v_units jsonb;
  v_content_hash text;
  v_template_id uuid;
  v_version_id uuid;
  v_map_id uuid;
  v_revision bigint;
  v_result jsonb;
  v_now timestamptz := clock_timestamp();
begin
  if p_team_id is null or p_event_id is null or p_hall_id is null or p_source_id is null
    or p_source_revision is null or p_source_revision < 1
    or p_expected_configuration_revision is null or p_expected_configuration_revision < 0 then
    raise exception 'Choose a saved map revision and the current activity hall configuration.' using errcode = '22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id, p_event_id, 'write');
  select cr.command_type into v_existing_command from private.map_asset_command_receipts cr
    where (cr.team_id, cr.operation_id) = (p_team_id, p_operation_id)
      and cr.command_type in ('apply_activity_map', 'apply_activity_map_for_day');
  if found then
    return private.map_asset_replay(p_team_id, p_operation_id, v_actor, v_existing_command, v_payload);
  end if;
  v_result := private.map_asset_replay(p_team_id, p_operation_id, v_actor, v_command, v_payload);
  if v_result is not null then return v_result; end if;
  if not exists(select 1 from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id)
    and e.status in ('draft', 'prepared', 'active')) then
    raise exception 'The activity no longer accepts maps.' using errcode = '42501';
  end if;

  v_day := private.event_effective_day(p_team_id, p_event_id, p_event_day);
  if v_day is distinct from p_event_day then
    raise exception 'The activity day was updated elsewhere.' using errcode = 'PT409';
  end if;
  v_location := private.map_library_hall_location(p_team_id, p_hall_id, true);
  select * into v_configuration from private.event_map_halls c
    where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, p_hall_id) and c.event_day is not distinct from v_day
    for update;
  if coalesce(v_configuration.revision, 0) <> p_expected_configuration_revision or v_configuration.revision >= 2147483647 then
    raise exception 'The activity hall configuration was updated elsewhere.' using errcode = 'PT409';
  end if;
  if exists(select 1 from public.event_maps m where (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, p_hall_id)
    and m.event_day is not distinct from v_day) then
    raise exception 'The hall already has an applied map for this day.' using errcode = '23505';
  end if;

  select * into v_source_draft from private.map_drafts d where (d.team_id, d.id) = (p_team_id, p_source_id)
    and (d.event_id is null or d.event_id = p_event_id) and d.archived_at is null for share;
  if not found then raise exception 'The saved map is unavailable.' using errcode = '23503'; end if;
  if v_source_draft.event_id is not null and (v_source_draft.event_day is distinct from v_day
    or v_source_draft.hall_id is distinct from p_hall_id or v_configuration.draft_id is distinct from p_source_id
    or v_source_draft.revision <> p_source_revision) then
    raise exception 'The selected activity draft or its revision changed.' using errcode = 'PT409';
  end if;
  select * into v_source from private.map_draft_versions v
    where (v.team_id, v.draft_id, v.revision) = (p_team_id, p_source_id, p_source_revision);
  if not found then raise exception 'The saved map revision is unavailable.' using errcode = '23503'; end if;
  if v_source.hall_id is distinct from p_hall_id or (v_source.location->>'venueId')::uuid is distinct from (v_location->>'venueId')::uuid then
    raise exception 'Choose a map revision assigned to this hall.' using errcode = '22023';
  end if;

  v_name := regexp_replace(v_source.file->>'name', '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_cells := v_source.file->'cells';
  v_rules := v_source.file->'numbering';
  v_groups := coalesce(v_source.file->'groups', '[]'::jsonb);
  v_background := coalesce(v_source.file->'background', '{}'::jsonb);
  v_zoom_rule := v_source.file->'zoomRule';
  v_label_style := v_source.file->'labelStyle';
  v_units := private.derive_event_map_units(v_cells, v_rules);
  perform private.validate_event_map_groups(v_cells, v_groups);
  if v_source.image_hash is not null then
    if v_background = '{}'::jsonb or not private.map_asset_image_matches(v_source.image_path, p_team_id, v_source_draft.event_id, v_source.image_hash)
      or not private.map_library_image_available('stallrun-map-drafts', v_source.image_path) then
      raise exception 'The saved map background is unavailable.' using errcode = '23503';
    end if;
    v_background := v_background || jsonb_build_object('bucket', 'stallrun-map-drafts', 'path', v_source.image_path);
  end if;

  if p_expected_configuration_revision = 0 then
    insert into private.event_map_halls(team_id, event_id, hall_id, event_day, updated_by)
      values (p_team_id, p_event_id, p_hall_id, v_day, v_actor);
  end if;
  if v_source_draft.event_id is null and p_detach_team_template then
    v_copy := private.copy_activity_map_version_impl(p_team_id, p_event_id, p_hall_id, v_day, null, v_source.file, v_location,
      v_source.image_hash, v_source.image_path, p_operation_id, v_actor, v_now, true);
    v_effective_id := v_copy.draft_id;
    v_effective_revision := v_copy.revision;
  elsif v_source_draft.event_id is not null then
    v_effective_id := p_source_id;
    v_effective_revision := p_source_revision;
    if v_source_draft.source_template_id is not null then
      update private.map_drafts set source_template_id = null, source_template_revision = null, source_applied_at = null
        where (team_id, id) = (p_team_id, p_source_id);
    end if;
  else
    perform private.validate_map_draft_file_core(v_source.file, v_source.location, false);
    insert into private.activity_map_templates as pin(team_id, event_id, template_id, template_revision, added_at)
      values (p_team_id, p_event_id, p_source_id, p_source_revision, v_now)
      on conflict (team_id, event_id, template_id, template_revision) do update set removed_at = null where pin.removed_at is not null;
  end if;
  v_content_hash := encode(sha256(convert_to(private.event_map_snapshot_json(1, v_cells, v_units, v_rules, v_background, v_groups, v_zoom_rule, v_label_style)::text, 'UTF8')), 'hex');
  insert into public.map_templates(team_id, hall_id, name, event_id) values (p_team_id, p_hall_id, v_name, p_event_id)
    returning id into v_template_id;
  insert into public.template_versions(team_id, template_id, version, status, cells, units, rules, background, groups, zoom_rule, label_style, content_hash, published_at)
    values (p_team_id, v_template_id, 1, 'published', v_cells, v_units, v_rules, v_background, v_groups, v_zoom_rule, v_label_style, v_content_hash, v_now)
    returning id into v_version_id;
  update private.event_map_halls c set draft_id = v_effective_id, published_draft_revision = v_effective_revision,
    published_version_id = case when v_effective_id is not null then v_version_id end,
    applied_template_id = case when v_effective_id is null then p_source_id end,
    applied_template_revision = case when v_effective_id is null then p_source_revision end,
    applied_template_at = case when v_effective_id is null then v_now end,
    revision = c.revision + 1, updated_at = v_now, updated_by = v_actor
    where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, p_hall_id) and c.event_day is not distinct from v_day
    returning * into strict v_configuration;

  insert into public.event_maps(team_id, event_id, hall_id, event_day, template_version_id, name)
    values (p_team_id, p_event_id, p_hall_id, v_day, v_version_id, v_name) returning id into v_map_id;
  insert into public.event_booths(team_id, event_id, event_map_id, cell_key, unit_suffix, normalized_booth_code, geometry,
      unit_order, unit_prefix, unit_number)
    select p_team_id, p_event_id, v_map_id, u.val->>'cellId', u.val->>'suffix', u.val->>'code', u.val->'hitArea',
      u.ord::integer, u.val->>'prefix', (u.val->>'number')::bigint
    from jsonb_array_elements(v_units) with ordinality as u(val, ord);
  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command,
      jsonb_build_array(jsonb_build_object('entity', 'event_map', 'entityId', v_map_id, 'action', 'upsert')))
    returning revision into v_revision;
  v_result := private.event_map_configuration_row(v_configuration) || jsonb_build_object('booth_count', jsonb_array_length(v_units),
    'map_revision', v_revision::text);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command, encode(sha256(convert_to(v_payload::text, 'UTF8')), 'hex'),
      'accepted', v_revision, v_result);
  insert into private.map_asset_command_receipts(team_id, operation_id, actor_id, command_type, event_id, payload, result)
    values (p_team_id, p_operation_id, v_actor, v_command, p_event_id, v_payload, v_result);
  return v_result;
end;
$$;

create or replace function private.replace_event_map(
  p_team_id uuid, p_event_id uuid, p_map_id uuid, p_expected_version_id uuid,
  p_template_id uuid, p_template_revision integer, p_operation_id uuid
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid;
  v_command constant text := 'replace_event_map';
  v_receipt public.operation_receipts%rowtype;
  v_map public.event_maps%rowtype;
  v_version public.template_versions%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_name text;
  v_event_path text;
  v_source_draft private.map_drafts%rowtype;
  v_configuration private.event_map_halls%rowtype;
  v_copy private.map_draft_versions%rowtype;
  v_location jsonb;
  v_effective_id uuid;
  v_effective_revision integer;
  v_now timestamptz := clock_timestamp();
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_zoom_rule jsonb;
  v_label_style jsonb;
  v_units jsonb;
  v_plan jsonb;
  v_bindings jsonb;
  v_payload_hash text;
  v_content_hash text;
  v_version_id uuid;
  v_revision bigint;
  v_result jsonb;
begin
  if p_event_id is null or p_map_id is null or p_expected_version_id is null or p_template_id is null
    or p_template_revision is null or p_operation_id is null then
    raise exception 'The map, expected version, template and operation are required.' using errcode = '22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id, p_event_id, 'write');
  v_payload_hash := encode(sha256(convert_to(jsonb_build_array(
    p_map_id, p_expected_version_id, p_template_id, p_template_revision)::text, 'UTF8')), 'hex');
  select * into v_receipt from public.operation_receipts r
    where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_receipt.actor_id, v_receipt.command_type, v_receipt.payload_hash) is distinct from (v_actor, v_command, v_payload_hash) then
      raise exception 'The operation ID was used with different content.' using errcode = '22023';
    end if;
    return v_receipt.response;
  end if;
  if not exists (select 1 from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id)
    and e.status in ('draft', 'prepared', 'active')) then
    raise exception 'The activity no longer accepts maps.' using errcode = '42501';
  end if;
  select * into v_map from public.event_maps m where (m.team_id, m.event_id, m.id) = (p_team_id, p_event_id, p_map_id) for update;
  if not found then raise exception 'The published map is unavailable.' using errcode = '23503'; end if;
  if v_map.template_version_id <> p_expected_version_id then
    raise exception 'The published map changed. Preview again.' using errcode = 'PT409';
  end if;
  select * into v_source_draft from private.map_drafts d where (d.team_id, d.id) = (p_team_id, p_template_id)
    and d.archived_at is null for share;
  if not found then raise exception 'The selected template is unavailable.' using errcode = '23503'; end if;
  v_source := private.event_map_replacement_source(v_map, p_template_id, p_template_revision);
  v_name := btrim(v_source.file->>'name');
  v_cells := v_source.file->'cells';
  v_rules := v_source.file->'numbering';
  v_groups := coalesce(v_source.file->'groups', '[]'::jsonb);
  v_background := coalesce(v_source.file->'background', '{}'::jsonb);
  v_zoom_rule := v_source.file->'zoomRule';
  v_label_style := v_source.file->'labelStyle';
  v_units := private.derive_event_map_units(v_cells, v_rules);
  perform private.validate_event_map_groups(v_cells, v_groups);
  v_plan := private.event_map_replacement_plan(v_map, v_units, v_rules);
  if v_plan->'blocked' <> '[]'::jsonb then
    raise exception 'Existing requests cannot be uniquely matched to the replacement map.' using errcode = '23514';
  end if;
  if v_source.image_hash is not null then
    v_event_path := p_team_id::text || '/' || p_event_id::text || '/' || p_operation_id::text;
    if private.map_library_image_available('stallrun-event-maps', v_event_path, v_actor) then
      v_background := v_background || jsonb_build_object('path', v_event_path);
    elsif private.map_asset_image_matches(v_source.image_path, p_team_id, v_source_draft.event_id, v_source.image_hash)
      and private.map_library_image_available('stallrun-map-drafts', v_source.image_path) then
      v_background := v_background || jsonb_build_object('bucket', 'stallrun-map-drafts', 'path', v_source.image_path);
    else
      raise exception 'The map image has not been uploaded.' using errcode = '23503';
    end if;
  end if;
  insert into private.event_map_halls(team_id, event_id, hall_id, event_day, updated_by)
    values (p_team_id, p_event_id, v_map.hall_id, v_map.event_day, v_actor) on conflict do nothing;
  select * into strict v_configuration from private.event_map_halls c
    where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, v_map.hall_id)
      and c.event_day is not distinct from v_map.event_day for update;
  if v_configuration.revision >= 2147483647 then raise exception 'The hall revision limit was reached.' using errcode = 'PT409'; end if;
  v_location := private.map_library_hall_location(p_team_id, v_map.hall_id, false);
  if v_source_draft.event_id is null then
    v_copy := private.copy_activity_map_version_impl(p_team_id, p_event_id, v_map.hall_id, v_map.event_day, v_configuration.draft_id,
      v_source.file, v_location, v_source.image_hash, v_source.image_path, p_operation_id, v_actor, v_now, true);
    v_effective_id := v_copy.draft_id;
    v_effective_revision := v_copy.revision;
  else
    v_effective_id := p_template_id;
    v_effective_revision := p_template_revision;
    if v_source_draft.source_template_id is not null then
      update private.map_drafts set source_template_id = null, source_template_revision = null, source_applied_at = null
        where (team_id, id) = (p_team_id, p_template_id);
    end if;
  end if;
  select * into strict v_version from public.template_versions v where (v.team_id, v.id) = (p_team_id, v_map.template_version_id);
  v_content_hash := encode(sha256(convert_to(private.event_map_snapshot_json(1, v_cells, v_units, v_rules, v_background, v_groups, v_zoom_rule, v_label_style)::text, 'UTF8')), 'hex');
  insert into public.template_versions(team_id, template_id, version, status, cells, units, rules, background, groups, zoom_rule, label_style, content_hash, published_at)
    values (p_team_id, v_version.template_id,
      (select max(v.version) + 1 from public.template_versions v where (v.team_id, v.template_id) = (p_team_id, v_version.template_id)),
      'published', v_cells, v_units, v_rules, v_background, v_groups, v_zoom_rule, v_label_style, v_content_hash, now()) returning id into v_version_id;
  update private.event_map_halls c set draft_id = v_effective_id, published_draft_revision = v_effective_revision,
    published_version_id = v_version_id, applied_template_id = null, applied_template_revision = null, applied_template_at = null,
    revision = c.revision + 1, updated_at = v_now, updated_by = v_actor
    where (c.team_id, c.event_id, c.hall_id) = (p_team_id, p_event_id, v_map.hall_id)
      and c.event_day is not distinct from v_map.event_day;
  insert into private.event_map_replacements(team_id, event_id, map_id, previous_version_id, replacement_version_id,
      source_template_id, source_template_revision, previous_map, previous_booths, replaced_by)
    select p_team_id, p_event_id, v_map.id, v_map.template_version_id, v_version_id, v_effective_id, v_effective_revision,
      to_jsonb(v_map), coalesce(jsonb_agg(to_jsonb(b) order by b.normalized_booth_code), '[]'::jsonb), v_actor
    from public.event_booths b where (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, v_map.id);
  perform set_config('stallrun.map_replacement', v_version_id::text, true);
  update public.event_maps m set template_version_id = v_version_id, name = v_name where m.id = v_map.id;

  set constraints public.event_booths_map_code_key, public.event_booths_map_cell_suffix_key deferred;
  v_bindings := v_plan->'bindings';
  delete from public.event_booths b
  where b.team_id = p_team_id and b.event_id = p_event_id and b.event_map_id = v_map.id
    and not exists(select 1 from jsonb_each_text(v_bindings) x where x.value = b.id::text);
  with bound_units as materialized (
    select (bind.value)::uuid as booth_id,
      u.val->>'cellId' as cell_key, u.val->>'suffix' as unit_suffix,
      u.val->>'code' as code, u.val->'hitArea' as geometry,
      u.ord::integer as unit_order, u.val->>'prefix' as unit_prefix,
      (u.val->>'number')::bigint as unit_number
    from jsonb_array_elements(v_units) with ordinality as u(val, ord)
    join jsonb_each_text(v_bindings) bind on bind.key = u.val->>'code'
  )
  update public.event_booths b
  set cell_key = bu.cell_key, unit_suffix = bu.unit_suffix,
    normalized_booth_code = bu.code, geometry = bu.geometry,
    is_current_unit = true, unit_order = bu.unit_order,
    unit_prefix = bu.unit_prefix, unit_number = bu.unit_number
  from bound_units bu
  where b.team_id = p_team_id and b.event_id = p_event_id and b.event_map_id = v_map.id
    and b.id = bu.booth_id
    and (b.cell_key, b.unit_suffix, b.normalized_booth_code, b.geometry, b.is_current_unit, b.unit_order, b.unit_prefix, b.unit_number)
      is distinct from (bu.cell_key, bu.unit_suffix, bu.code, bu.geometry, true, bu.unit_order, bu.unit_prefix, bu.unit_number);
  insert into public.event_booths(team_id, event_id, event_map_id, cell_key, unit_suffix, normalized_booth_code, geometry,
      unit_order, unit_prefix, unit_number)
    select p_team_id, p_event_id, v_map.id, u.val->>'cellId', u.val->>'suffix', u.val->>'code', u.val->'hitArea',
      u.ord::integer, u.val->>'prefix', (u.val->>'number')::bigint
    from jsonb_array_elements(v_units) with ordinality as u(val, ord)
    left join jsonb_each_text(v_bindings) bind on bind.key = u.val->>'code'
    where bind.key is null;
  set constraints public.event_booths_map_code_key, public.event_booths_map_cell_suffix_key immediate;
  perform set_config('stallrun.map_replacement', '', true);

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command,
      jsonb_build_array(jsonb_build_object('entity', 'event_map', 'entityId', v_map.id, 'action', 'upsert')))
    returning revision into v_revision;
  v_result := jsonb_build_object('id', v_map.id, 'hall_id', v_map.hall_id, 'event_day', v_map.event_day,
    'booth_count', jsonb_array_length(v_units), 'revision', v_revision::text, 'draft_id', v_effective_id, 'draft_revision', v_effective_revision);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command, v_payload_hash, 'accepted', v_revision, v_result);
  return v_result;
end;
$$;

-- ============================================================================
-- 3. Set-based batch authorization for public.media_authorize_reads
-- ============================================================================

create or replace function public.media_authorize_reads(p_bucket text, p_paths text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_non_anon boolean := coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false);
  v_result jsonb;
  v_empty constant jsonb := jsonb_build_object('objects', '[]'::jsonb, 'fallbackPaths', '[]'::jsonb);
  v_needs_owner boolean := p_bucket in ('stallrun-account-avatars', 'stallrun-event-maps');
begin
  perform private.media_check_paths(p_paths);
  if cardinality(p_paths) = 0 or v_user is null then
    return v_empty;
  end if;

  if p_bucket = 'stallrun-demand-images' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path)
      group by path
    ),
    parsed as materialized (
      select
        i.path,
        i.first_pos,
        prefix.parts[1]::uuid as team_id,
        prefix.parts[2]::uuid as event_id,
        (portal.parts is not null) as is_portal,
        (portal.parts is null and staged.parts is not null and staged.parts[4] = 'note') as is_staged_note,
        case when portal.parts is null and staged.parts is not null and staged.parts[4] = 'note'
          then staged.parts[3]::uuid end as note_booth_id,
        case when portal.parts is null and not (staged.parts is not null and staged.parts[4] = 'note')
          and taskp.parts is not null then taskp.parts[3]::uuid end as task_id
      from input_paths i
      cross join lateral (select private.customer_portal_demand_image_path(i.path) as parts) portal
      cross join lateral (select case when portal.parts is null then private.task_entry_image_path(i.path) end as parts) staged
      cross join lateral (select case when portal.parts is null and not (staged.parts is not null and staged.parts[4] = 'note')
        then private.field_demand_image_path(i.path) end as parts) taskp
      cross join lateral (select coalesce(portal.parts,
        regexp_match(i.path collate "C", '^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/')) as parts) prefix
      where prefix.parts is not null
    ),
    event_scopes as materialized (
      select s.team_id, s.event_id, sc.has_full, sc.allowed_days
      from (select distinct team_id, event_id from parsed) s
      cross join lateral private.event_user_day_scope(s.team_id, s.event_id, v_user) sc
      where sc.has_full or cardinality(sc.allowed_days) > 0
    ),
    scoped as materialized (
      select p.*, es.has_full, es.allowed_days
      from parsed p
      join event_scopes es using (team_id, event_id)
    ),
    portal_batches as materialized (
      select team_id, event_id, has_full, allowed_days, array_agg(path) as paths
      from scoped
      where is_portal
      group by team_id, event_id, has_full, allowed_days
    ),
    all_batches as materialized (
      select team_id, event_id, has_full, allowed_days, array_agg(path) as paths
      from scoped
      group by team_id, event_id, has_full, allowed_days
    ),
    allowed_paths as (
      -- Task product images & imported catalog images (with catalog exclusions enforced)
      select p.path
      from scoped p
      join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (p.team_id, p.event_id, p.task_id)
      join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
      join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      where p.task_id is not null and (
        (
          t.archived_at is null
          and (p.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(p.allowed_days))
          and coalesce(t.field_product_images, case when r.customer_demand_id is not null then t.field_request_images end) ? p.path
        )
        or (
          r.customer_demand_id is null
          and t.field_request_images ? p.path
          and (p.has_full or orig_m.event_day = any(p.allowed_days))
          and not exists (
            select 1 from private.activity_booth_catalog_exclusions e
            where (e.team_id, e.event_id, e.event_booth_id) = (t.team_id, t.event_id, t.event_booth_id)
              and e.joined_booth_id is not distinct from r.joined_booth_id
              and e.image_refs ? p.path
          )
        )
      )
      union
      -- Staged booth note & joined booth catalog images
      select p.path
      from scoped p
      join public.event_booths b on (b.team_id, b.event_id, b.id) = (p.team_id, p.event_id, p.note_booth_id)
      join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
      where p.is_staged_note
        and (p.has_full or m.event_day = any(p.allowed_days))
        and (
          exists (
            select 1 from private.booth_task_notes n
            where (n.team_id, n.event_id, n.event_booth_id) = (p.team_id, p.event_id, p.note_booth_id)
              and n.image_paths ? p.path
          )
          or exists (
            select 1 from private.task_joined_booths j
            where (j.team_id, j.event_id, j.booth_a_id) = (p.team_id, p.event_id, p.note_booth_id)
              and j.image_paths ? p.path
          )
        )
      union
      -- #portal bound task product images (single GIN ?| scan per event)
      select img.path
      from portal_batches pb
      join public.booth_tasks t on (t.team_id, t.event_id) = (pb.team_id, pb.event_id)
        and t.archived_at is null
        and t.field_product_images is not null
        and t.field_product_images <> '[]'::jsonb
        and t.field_product_images ?| pb.paths
      join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      cross join lateral jsonb_array_elements_text(t.field_product_images) img(path)
      where (pb.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(pb.allowed_days))
        and img.path = any(pb.paths)
      union
      -- #portal bound booth note catalog images
      select img.path
      from portal_batches pb
      join private.booth_task_notes n on (n.team_id, n.event_id) = (pb.team_id, pb.event_id)
        and n.image_paths is not null and n.image_paths <> '[]'::jsonb and n.image_paths ?| pb.paths
      join public.event_booths b on (b.team_id, b.event_id, b.id) = (n.team_id, n.event_id, n.event_booth_id)
      join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
      cross join lateral jsonb_array_elements_text(n.image_paths) img(path)
      where (pb.has_full or m.event_day = any(pb.allowed_days))
        and img.path = any(pb.paths)
      union
      -- #portal bound joined booth catalog images
      select img.path
      from portal_batches pb
      join private.task_joined_booths j on (j.team_id, j.event_id) = (pb.team_id, pb.event_id)
        and j.image_paths is not null and j.image_paths <> '[]'::jsonb and j.image_paths ?| pb.paths
      join public.event_booths b on (b.team_id, b.event_id, b.id) = (j.team_id, j.event_id, j.booth_a_id)
      join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
      cross join lateral jsonb_array_elements_text(j.image_paths) img(path)
      where (pb.has_full or m.event_day = any(pb.allowed_days))
        and img.path = any(pb.paths)
      union
      -- Order note images (single GIN ?| scan per event)
      select img.path
      from all_batches eb
      join public.booth_tasks t on (t.team_id, t.event_id) = (eb.team_id, eb.event_id)
        and t.archived_at is null
        and t.field_order_note_images is not null
        and t.field_order_note_images <> '[]'::jsonb
        and t.field_order_note_images ?| eb.paths
      join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      cross join lateral jsonb_array_elements_text(t.field_order_note_images) img(path)
      where (eb.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(eb.allowed_days))
        and img.path = any(eb.paths)
    ),
    authorized as (
      select i.path, i.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from allowed_paths a
      join input_paths i on i.path = a.path
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = i.path and m.status = 'ready'
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  if p_bucket = 'stallrun-field-photos' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path)
      group by path
    ),
    parsed as materialized (
      select i.path, i.first_pos,
        parts[1]::uuid as team_id, parts[2]::uuid as event_id, parts[3]::uuid as task_id
      from input_paths i
      cross join lateral regexp_match(i.path collate "C",
        '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') as parts
      where parts is not null
    ),
    event_scopes as materialized (
      select s.team_id, s.event_id, sc.has_full, sc.allowed_days
      from (select distinct team_id, event_id from parsed) s
      cross join lateral private.event_user_day_scope(s.team_id, s.event_id, v_user) sc
      where sc.has_full or cardinality(sc.allowed_days) > 0
    ),
    authorized as (
      select p.path, p.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from parsed p
      join event_scopes es using (team_id, event_id)
      join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (p.team_id, p.event_id, p.task_id) and t.archived_at is null
      join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = p.path and m.status = 'ready'
      where es.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(es.allowed_days)
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  if p_bucket = 'stallrun-booth-notes' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path)
      group by path
    ),
    path_list as materialized (
      select coalesce(array_agg(path), '{}'::text[]) as paths from input_paths
    ),
    matching_receipts as materialized (
      select r.id, r.team_id, r.event_id, r.event_day, r.image_paths
      from private.field_booth_purchase_receipts r, path_list pl
      where cardinality(pl.paths) > 0 and r.image_paths && pl.paths
    ),
    event_scopes as materialized (
      select s.team_id, s.event_id, sc.has_full, sc.allowed_days
      from (select distinct team_id, event_id from matching_receipts) s
      cross join lateral private.event_user_day_scope(s.team_id, s.event_id, v_user) sc
      where sc.has_full or cardinality(sc.allowed_days) > 0
    ),
    allowed_paths as (
      select distinct img.path
      from matching_receipts r
      join event_scopes es using (team_id, event_id)
      cross join lateral unnest(r.image_paths) img(path)
      join input_paths i on i.path = img.path
      where (es.has_full or r.event_day = any(es.allowed_days))
        and exists (
          select 1
          from private.field_booth_purchase_members bm
          join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (r.team_id, r.event_id, bm.task_id) and t.archived_at is null
          join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
          join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
          where bm.receipt_id = r.id and bm.active
            and (es.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(es.allowed_days))
        )
    ),
    authorized as (
      select i.path, i.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from allowed_paths a
      join input_paths i on i.path = a.path
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = i.path and m.status = 'ready'
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  if p_bucket = 'stallrun-field-chat' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path)
      group by path
    ),
    parsed_raw as materialized (
      select i.path, i.first_pos,
        case
          when portal.parts is not null then 'portal'
          when private.field_chat_image_path(i.path) then 'member'
        end as kind,
        case
          when portal.parts is not null then portal.parts[1]::uuid
          when private.field_chat_image_path(i.path) then split_part(i.path, '/', 1)::uuid
        end as team_id,
        case
          when portal.parts is not null then portal.parts[2]::uuid
          when private.field_chat_image_path(i.path) then split_part(i.path, '/', 2)::uuid
        end as event_id,
        case
          when portal.parts is not null then portal.parts[3]::uuid
          when private.field_chat_image_path(i.path) and cardinality(string_to_array(i.path, '/')) = 6 then split_part(i.path, '/', 4)::uuid
        end as explicit_room_id,
        case
          when portal.parts is null and private.field_chat_image_path(i.path) then
            case when cardinality(string_to_array(i.path, '/')) = 6 then split_part(i.path, '/', 5)::uuid
              else split_part(i.path, '/', 4)::uuid end
        end as message_id
      from input_paths i
      cross join lateral (select private.customer_portal_chat_image_path(i.path) as parts) portal
      where portal.parts is not null or private.field_chat_image_path(i.path)
    ),
    parsed as materialized (
      select pr.path, pr.first_pos, pr.kind, pr.team_id, pr.event_id,
        coalesce(pr.explicit_room_id, main_room.id) as room_id, pr.message_id
      from parsed_raw pr
      left join private.field_chat_rooms main_room
        on pr.explicit_room_id is null
        and (main_room.team_id, main_room.event_id, main_room.kind) = (pr.team_id, pr.event_id, 'main')
      where coalesce(pr.explicit_room_id, main_room.id) is not null
    ),
    allowed_rooms as materialized (
      select r.team_id, r.event_id, r.room_id
      from (select distinct team_id, event_id, room_id from parsed) r
      where private.can_access_field_chat_room(r.team_id, r.event_id, r.room_id, v_user)
    ),
    portal_batches as materialized (
      select p.team_id, p.event_id, p.room_id, array_agg(p.path) as paths
      from parsed p
      join allowed_rooms ar using (team_id, event_id, room_id)
      where p.kind = 'portal'
      group by p.team_id, p.event_id, p.room_id
    ),
    allowed_paths as (
      select p.path
      from parsed p
      join allowed_rooms ar using (team_id, event_id, room_id)
      join public.field_chat_messages m
        on (m.team_id, m.event_id, m.room_id, m.id) = (p.team_id, p.event_id, p.room_id, p.message_id)
      where p.kind = 'member' and p.path = any(m.image_paths)
      union
      select img.path
      from portal_batches pb
      join public.field_chat_messages m
        on (m.team_id, m.event_id, m.room_id) = (pb.team_id, pb.event_id, pb.room_id)
        and m.author_kind = 'customer_portal'
        and cardinality(m.image_paths) > 0
        and m.image_paths && pb.paths
      cross join lateral unnest(m.image_paths) img(path)
      where img.path = any(pb.paths)
    ),
    authorized as (
      select i.path, i.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from allowed_paths a
      join input_paths i on i.path = a.path
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = i.path and m.status = 'ready'
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  if p_bucket = 'stallrun-field-task-comments' then
    if not v_non_anon then return v_empty; end if;
    with input_paths as materialized (
      select path, min(pos) as first_pos
      from unnest(p_paths) with ordinality as u(path, pos)
      where private.media_safe_path(path) and private.field_task_comment_image_path(path)
      group by path
    ),
    parsed as materialized (
      select i.path, i.first_pos,
        split_part(i.path, '/', 1)::uuid as team_id,
        split_part(i.path, '/', 2)::uuid as event_id,
        split_part(i.path, '/', 4)::uuid as task_id
      from input_paths i
    ),
    event_scopes as materialized (
      select s.team_id, s.event_id, sc.has_full, sc.allowed_days
      from (select distinct team_id, event_id from parsed) s
      cross join lateral private.event_user_day_scope(s.team_id, s.event_id, v_user) sc
      where sc.has_full or cardinality(sc.allowed_days) > 0
    ),
    authorized as (
      select p.path, p.first_pos,
        case when m.provider = 's3' then m.object_key end as object_key,
        case when m.provider = 's3' then m.storage_bucket end as storage_bucket
      from parsed p
      join event_scopes es using (team_id, event_id)
      join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (p.team_id, p.event_id, p.task_id) and t.archived_at is null
      join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      left join private.media_objects m
        on m.logical_bucket = p_bucket and m.logical_path = p.path and m.status = 'ready'
      where (es.has_full or coalesce(t.field_location_day, orig_m.event_day) = any(es.allowed_days))
        and exists (
          select 1 from public.field_task_comments c
          where (c.team_id, c.event_id, c.task_id) = (p.team_id, p.event_id, p.task_id)
            and p.path = any(c.image_paths)
        )
    )
    select jsonb_build_object(
      'objects', coalesce(
        jsonb_agg(jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
          order by a.first_pos) filter (where a.object_key is not null),
        '[]'::jsonb),
      'fallbackPaths', coalesce(
        jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
        '[]'::jsonb)
    ) into v_result
    from authorized a;
    return coalesce(v_result, v_empty);
  end if;

  -- Remaining non-hot buckets preserve exact parity via private.media_allowed
  with input_paths as (
    select path, min(pos) as first_pos
    from unnest(p_paths) with ordinality as u(path, pos)
    group by path
  ),
  ready_media as (
    select m.logical_path, m.provider, m.object_key, m.storage_bucket, m.owner_id::text as owner_id
    from private.media_objects m
    join input_paths i on i.path = m.logical_path
    where m.logical_bucket = p_bucket
      and m.status = 'ready'
  ),
  legacy_objects as (
    select distinct on (s.name)
      s.name,
      true as row_exists,
      case when s.archived_at is null and not coalesce(s.is_delete_marker, false) then s.owner_id end as active_owner_id
    from storage.objects s
    join input_paths i on i.path = s.name
    where v_needs_owner and s.bucket_id = p_bucket
    order by s.name, (s.archived_at is not null or coalesce(s.is_delete_marker, false))
  ),
  candidates as (
    select
      i.path,
      i.first_pos,
      case when m.provider = 's3' then m.object_key end as object_key,
      case when m.provider = 's3' then m.storage_bucket end as storage_bucket,
      case
        when not v_needs_owner then null::text
        when m.provider = 's3' then m.owner_id
        when l.row_exists then l.active_owner_id
        else m.owner_id
      end as resolved_owner_id
    from input_paths i
    left join ready_media m on m.logical_path = i.path
    left join legacy_objects l on l.name = i.path
  ),
  authorized as (
    select c.path, c.first_pos, c.object_key, c.storage_bucket
    from candidates c
    where private.media_allowed(p_bucket, c.path, false, c.resolved_owner_id) is true
  )
  select jsonb_build_object(
    'objects', coalesce(
      jsonb_agg(
        jsonb_build_object('logical_path', a.path, 'object_key', a.object_key, 'storage_bucket', a.storage_bucket)
        order by a.first_pos
      ) filter (where a.object_key is not null),
      '[]'::jsonb
    ),
    'fallbackPaths', coalesce(
      jsonb_agg(a.path order by a.first_pos) filter (where a.object_key is null),
      '[]'::jsonb
    )
  )
  into v_result
  from authorized a;
  return coalesce(v_result, v_empty);
end;
$$;

-- ============================================================================
-- 4. private.task_entry_catalog (zero snapshot JSONB reads, materialized access)
-- ============================================================================

create or replace function private.task_entry_catalog(p_team_id uuid, p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
  v_can_manage boolean;
  v_team_member boolean;
  v_event_open boolean;
  v_frozen_days date[];
  v_null_day_frozen boolean;
  v_days jsonb;
  v_halls jsonb;
  v_customers jsonb;
  v_can_add boolean;
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_actor) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  v_can_manage := private.can_manage_event(p_team_id, p_event_id);
  v_team_member := exists(select 1 from public.team_members member
    where (member.team_id, member.user_id) = (p_team_id, v_actor)
      and member.membership_kind = 'member' and member.status = 'active');
  v_event_open := exists(select 1 from public.events e
      where (e.team_id, e.id) = (p_team_id, p_event_id) and e.status in ('draft', 'prepared', 'active'))
    and not exists(select 1 from public.settlement_versions s
      where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized');
  select coalesce(array_agg(distinct v.day) filter (where v.day is not null), '{}'::date[]),
    coalesce(bool_or(v.day is null), false)
  into v_frozen_days, v_null_day_frozen
  from private.field_settlement_versions v
  where (v.team_id, v.event_id) = (p_team_id, p_event_id);

  select coalesce(jsonb_agg(d.day order by d.day), '[]'::jsonb) into v_days
  from public.event_days d
  where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    and (v_full or d.day = any(v_allowed_days));
  if v_days = '[]'::jsonb and v_full
    and not exists(select 1 from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id)) then
    v_days := '[null]'::jsonb;
  end if;

  with locations as (
    select c.event_day, c.hall_id from private.event_map_halls c where (c.team_id, c.event_id) = (p_team_id, p_event_id)
    union
    select m.event_day, m.hall_id from public.event_maps m where (m.team_id, m.event_id) = (p_team_id, p_event_id)
  ), halls as materialized (
    select l.event_day, h.id, h.name, v.id as venue_id, v.name as venue_name,
      m.id as map_id, m.numbering_rules,
      (v_event_open and not case when l.event_day is null then v_null_day_frozen
        else coalesce(l.event_day = any(v_frozen_days), false) end) as day_open
    from locations l
    join public.halls h on (h.team_id, h.id) = (p_team_id, l.hall_id)
    join public.venues v on (v.team_id, v.id) = (p_team_id, h.venue_id)
    left join public.event_maps m on (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, h.id)
      and m.event_day is not distinct from l.event_day
    where h.archived_at is null and v.archived_at is null
      and (v_full or l.event_day = any(v_allowed_days))
  ), visible_maps as materialized (
    select distinct map_id from halls where map_id is not null
  ), booth_usage as materialized (
    select l.booth_group_id from private.field_task_locations l
    where (l.team_id, l.event_id) = (p_team_id, p_event_id) and l.archived_at is null
    group by l.booth_group_id
  ), booth_products as materialized (
    select booth_group_id, items from private.event_booth_existing_products(p_team_id, p_event_id, true, true)
  ), booth_catalog_images as materialized (
    select event_booth_id, joined_booth_id, images from private.event_booth_catalog_images(p_team_id, p_event_id)
  ), joined_booths as materialized (
    select
      j.event_map_id,
      j.booth_a_id,
      j.booth_b_id,
      jsonb_build_object(
        'id', j.id,
        'code', private.joined_booth_code(a.normalized_booth_code, a.unit_suffix, other_half.normalized_booth_code, other_half.unit_suffix),
        'boothIds', jsonb_build_array(a.id, other_half.id),
        'boothCodes', jsonb_build_array(a.normalized_booth_code, other_half.normalized_booth_code),
        'hasTasks', combined.booth_group_id is not null,
        'boothName', joined_circle.booth_name,
        'existingProducts', coalesce(joined_products.items, '[]'::jsonb),
        'boothInfoUrl', case when coalesce(j.info_url_cleared, false) then null else coalesce(j.info_url, joined_details.booth_url) end,
        'boothURL', case when coalesce(j.info_url_cleared, false) then null else coalesce(j.info_url, joined_details.booth_url) end,
        'catalogImages', coalesce(joined_catalog_images.images, '[]'::jsonb)
      )
      || case when j.version is not null then jsonb_build_object('note', private.joined_booth_note(j)) else '{}'::jsonb end as payload
    from private.task_joined_booths j
    join visible_maps vm on vm.map_id = j.event_map_id
    join public.event_booths a on (a.team_id, a.event_id, a.id) = (j.team_id, j.event_id, j.booth_a_id)
    join public.event_booths other_half on (other_half.team_id, other_half.event_id, other_half.id) = (j.team_id, j.event_id, j.booth_b_id)
    left join private.demand_joined_booth_details joined_details
      on (joined_details.team_id, joined_details.event_id, joined_details.joined_booth_id) = (j.team_id, j.event_id, j.id)
    left join private.activity_booth_circles joined_circle
      on (joined_circle.team_id, joined_circle.event_id, joined_circle.event_booth_id, joined_circle.joined_booth_id)
      = (j.team_id, j.event_id, j.booth_a_id, j.id)
    left join booth_products joined_products on joined_products.booth_group_id = j.id
    left join booth_usage combined on combined.booth_group_id = j.id
    left join booth_catalog_images joined_catalog_images
      on joined_catalog_images.event_booth_id = j.booth_a_id and joined_catalog_images.joined_booth_id = j.id
    where (j.team_id, j.event_id) = (p_team_id, p_event_id)
  ), joined_booth_links as materialized (
    select event_map_id, booth_a_id as event_booth_id, payload from joined_booths
    union all
    select event_map_id, booth_b_id as event_booth_id, payload from joined_booths
  ), booths_by_map as materialized (
    select b.event_map_id,
      jsonb_agg(
        jsonb_build_object(
          'id', b.id,
          'code', b.normalized_booth_code,
          'prefix', b.unit_prefix,
          'number', b.unit_number,
          'suffix', b.unit_suffix,
          'cellId', b.cell_key,
          'hasIndependentTasks', independent.booth_group_id is not null,
          'boothName', circle.booth_name,
          'existingProducts', coalesce(single_products.items, '[]'::jsonb),
          'boothInfoUrl', case when coalesce(b.info_url_cleared, false) then null else coalesce(b.info_url, details.booth_url) end,
          'boothURL', case when coalesce(b.info_url_cleared, false) then null else coalesce(b.info_url, details.booth_url) end,
          'catalogImages', coalesce(single_catalog_images.images, '[]'::jsonb)
        )
        || case when n.version is not null then jsonb_build_object('note', private.task_entry_booth_note(n)) else '{}'::jsonb end
        || case when jb.payload is not null then jsonb_build_object('joinedBooth', jb.payload) else '{}'::jsonb end
        order by b.unit_prefix, b.unit_number, b.unit_suffix, b.id
      ) as items
    from public.event_booths b
    join visible_maps vm on vm.map_id = b.event_map_id
    left join private.booth_task_notes n on (n.team_id, n.event_id, n.event_booth_id) = (b.team_id, b.event_id, b.id)
    left join private.demand_booth_details details on (details.team_id, details.event_id, details.event_booth_id) = (b.team_id, b.event_id, b.id)
    left join private.activity_booth_circles circle on (circle.team_id, circle.event_id, circle.event_booth_id) = (b.team_id, b.event_id, b.id)
      and circle.joined_booth_id is null
    left join booth_usage independent on independent.booth_group_id = b.id
    left join booth_products single_products on single_products.booth_group_id = b.id
    left join booth_catalog_images single_catalog_images
      on single_catalog_images.event_booth_id = b.id and single_catalog_images.joined_booth_id is null
    left join joined_booth_links jb on jb.event_map_id = b.event_map_id and jb.event_booth_id = b.id
    where (b.team_id, b.event_id) = (p_team_id, p_event_id) and b.is_current_unit
    group by b.event_map_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id, 'day', h.event_day, 'name', h.name,
      'venueId', h.venue_id, 'venueName', h.venue_name, 'mapId', h.map_id, 'numbering', h.numbering_rules,
      'canAdd', v_can_manage and booths.items is not null and h.day_open,
      'booths', coalesce(booths.items, '[]'::jsonb)
    ) order by h.event_day, h.venue_name, h.name, h.id), '[]'::jsonb),
    v_can_manage and coalesce(bool_or(booths.items is not null and h.day_open), false)
  into v_halls, v_can_add
  from halls h
  left join booths_by_map booths on booths.event_map_id = h.map_id;

  if v_team_member and v_can_manage then
    select coalesce(jsonb_agg(c.name order by c.name), '[]'::jsonb) into v_customers from (
      select distinct private.task_entry_customer_name(c.display_name) as name
      from private.demand_customers c
      where c.team_id = p_team_id
    ) c where c.name <> '';
  else
    select coalesce(jsonb_agg(c.name order by c.name), '[]'::jsonb) into v_customers from (
      select distinct private.task_entry_customer_name(c.display_name) as name
      from public.booth_tasks t
      join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
      join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
      join private.task_booth_effective_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
      join private.demand_customers c on (c.team_id, c.id) = (p_team_id, r.customer_id)
      where (t.team_id, t.event_id) = (p_team_id, p_event_id)
        and t.archived_at is null
        and (v_full or coalesce(t.field_location_day, orig_m.event_day) = any(v_allowed_days))
    ) c where c.name <> '';
  end if;
  return jsonb_build_object('days', v_days, 'halls', v_halls, 'customers', v_customers, 'canAdd', v_can_add);
end;
$$;

-- ============================================================================
-- 5. private.list_demand_tasks_before_order_notes & private.list_demand_tasks
-- ============================================================================

create or replace function private.list_demand_tasks_before_order_notes(p_team_id uuid, p_event_id uuid, p_after uuid)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_user) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  return query
    with page as materialized (
      select l.*,
        (v_full or coalesce(picked.source_event_day = any(v_allowed_days), false)) as can_read_source
      from (
        select t.id as task_id, orig_m.event_day as source_event_day
        from public.booth_tasks t
        join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
        join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
        where (t.team_id, t.event_id) = (p_team_id, p_event_id)
          and t.archived_at is null
          and (p_after is null or t.id > p_after)
          and (v_full or coalesce(t.field_location_day, orig_m.event_day) = any(v_allowed_days))
        order by t.id limit 100
      ) picked
      join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, picked.task_id)
    ), catalogs as materialized (
      select k.mapped_booth_id, k.joined_booth_id,
        private.activity_booth_catalog_images(p_team_id, p_event_id, k.mapped_booth_id, k.joined_booth_id,
          case when k.joined_booth_id is not null then j.image_paths else b.image_paths end) as images
      from (select distinct mapped_booth_id, joined_booth_id from page) k
      left join private.task_joined_booths j on (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, k.joined_booth_id)
      left join private.booth_task_notes b on k.joined_booth_id is null
        and (b.team_id, b.event_id, b.event_booth_id) = (p_team_id, p_event_id, k.mapped_booth_id)
    ), labels as materialized (
      select customer_id, display_name from private.event_customer_identities_map(p_team_id, p_event_id)
    )
    select jsonb_build_object(
      'taskId', t.id, 'taskVersion', t.version::text, 'requestId', r.id, 'eventBoothId', l.booth_group_id,
      'eventMapId', coalesce(l.map_id::text, ''), 'boothIsMapped', l.mapped_booth_id is not null,
      'eventDay', l.event_day, 'venueName', v.name, 'hallName', h.name,
      'boothCode', l.booth_code, 'boothName', circle.booth_name,
      'sourceSystem', coalesce(c.source_system, r.source_system),
      'sourceType', r.source_type, 'externalOrderId', r.external_order_id, 'externalItemId', r.external_item_id,
      'customerRef', coalesce(c.customer_ref, r.id::text),
      'customerName', coalesce(labels.display_name, '未指定客户'),
      'itemName', effective.item_name, 'quantityRequested', effective.quantity_requested,
      'unitLabel', coalesce(r.unit_label, '件'),
      'maxUnitPriceMinor', effective.max_unit_price_minor, 'priority', effective.priority, 'note', effective.note,
      'requestImage', case when r.customer_demand_id is not null then private.task_product_images(t, r)
        when l.can_read_source then private.field_demand_image_projection(r.request_images, t.field_request_images)
        else '[]'::jsonb end,
      'productImages', private.task_product_images(t, r),
      'catalogImages', catalog.images,
      'boothPhoto', null,
      'boothCustomerNote', coalesce(jn.note, n.note),
      'boothImage', case when l.can_read_source then coalesce(jd.images, d.images, '[]'::jsonb) else '[]'::jsonb end,
      'boothURL', effective_url.value,
      'boothInfoUrl', effective_url.value,
      'assignedTo', null, 'executionStatus', t.execution_status, 'resultStatus', t.result_status)
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId', r.customer_demand_id) else '{}'::jsonb end
      || case when effective.has_reference_price then jsonb_build_object('referenceUnitPriceMinor', effective.reference_unit_price_minor) else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds', l.joined_booth_ids, 'joinedBoothCodes', l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote', private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote', private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
    from page l
    join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (l.team_id, l.event_id, l.task_id)
    join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id, effective.event_id, effective.id) = (r.team_id, r.event_id, r.id)
    left join labels on labels.customer_id = effective.customer_id
    left join private.demand_customers c on (c.team_id, c.id) = (r.team_id, effective.customer_id)
    join catalogs catalog on catalog.mapped_booth_id is not distinct from l.mapped_booth_id
      and catalog.joined_booth_id is not distinct from l.joined_booth_id
    join public.halls h on (h.team_id, h.id) = (l.team_id, l.hall_id)
    join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
    left join private.demand_booth_details d on r.joined_booth_id is null
      and (d.team_id, d.event_id, d.event_booth_id) = (r.team_id, r.event_id, r.event_booth_id)
    left join private.demand_joined_booth_details jd on (jd.team_id, jd.event_id, jd.joined_booth_id) = (r.team_id, r.event_id, r.joined_booth_id)
    left join private.demand_booth_customer_notes n on r.joined_booth_id is null
      and (n.team_id, n.event_id, n.event_booth_id, n.customer_id) = (r.team_id, r.event_id, r.event_booth_id, r.customer_id)
    left join private.demand_joined_booth_customer_notes jn on (jn.team_id, jn.event_id, jn.joined_booth_id, jn.customer_id) = (r.team_id, r.event_id, r.joined_booth_id, r.customer_id)
    left join private.activity_booth_circles circle
      on (circle.team_id, circle.event_id, circle.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    left join private.task_joined_booths joined_note on (joined_note.team_id, joined_note.event_id, joined_note.id) = (l.team_id, l.event_id, l.joined_booth_id)
    left join private.booth_task_notes booth_note on (booth_note.team_id, booth_note.event_id, booth_note.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join public.event_booths mapped_booth on l.joined_booth_id is null
      and (mapped_booth.team_id, mapped_booth.event_id, mapped_booth.id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join private.demand_booth_details mapped_d on l.joined_booth_id is null
      and (mapped_d.team_id, mapped_d.event_id, mapped_d.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join private.demand_joined_booth_details mapped_jd on (mapped_jd.team_id, mapped_jd.event_id, mapped_jd.joined_booth_id) = (l.team_id, l.event_id, l.joined_booth_id)
    cross join lateral (
      select case
        when l.joined_booth_id is not null then
          case when coalesce(joined_note.info_url_cleared, false) then null else coalesce(joined_note.info_url, mapped_jd.booth_url) end
        when l.mapped_booth_id is not null then
          case when coalesce(mapped_booth.info_url_cleared, false) then null else coalesce(mapped_booth.info_url, mapped_d.booth_url) end
        else null
      end as value
    ) effective_url
    order by t.id;
end;
$$;

-- Single-pass projection: resolve day scope and customer identity map once per page.
create or replace function private.list_demand_tasks(p_team_id uuid, p_event_id uuid, p_after uuid)
returns setof jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_user) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;
  return query
    with page as materialized (
      select l.*,
        (v_full or coalesce(picked.source_event_day = any(v_allowed_days), false)) as can_read_source
      from (
        select t.id as task_id, orig_m.event_day as source_event_day
        from public.booth_tasks t
        join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
        join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
        where (t.team_id, t.event_id) = (p_team_id, p_event_id)
          and t.archived_at is null
          and (p_after is null or t.id > p_after)
          and (v_full or coalesce(t.field_location_day, orig_m.event_day) = any(v_allowed_days))
        order by t.id limit 100
      ) picked
      join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, picked.task_id)
    ), catalogs as materialized (
      select k.mapped_booth_id, k.joined_booth_id,
        private.activity_booth_catalog_images(p_team_id, p_event_id, k.mapped_booth_id, k.joined_booth_id,
          case when k.joined_booth_id is not null then j.image_paths else b.image_paths end) as images
      from (select distinct mapped_booth_id, joined_booth_id from page) k
      left join private.task_joined_booths j on (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, k.joined_booth_id)
      left join private.booth_task_notes b on k.joined_booth_id is null
        and (b.team_id, b.event_id, b.event_booth_id) = (p_team_id, p_event_id, k.mapped_booth_id)
    ), labels as materialized (
      select customer_id, display_name from private.event_customer_identities_map(p_team_id, p_event_id)
    )
    select jsonb_build_object(
      'taskId', t.id, 'taskVersion', t.version::text, 'requestId', r.id, 'eventBoothId', l.booth_group_id,
      'eventMapId', coalesce(l.map_id::text, ''), 'boothIsMapped', l.mapped_booth_id is not null,
      'eventDay', l.event_day, 'venueName', v.name, 'hallName', h.name,
      'boothCode', l.booth_code, 'boothName', circle.booth_name,
      'sourceSystem', coalesce(c.source_system, r.source_system),
      'sourceType', r.source_type, 'externalOrderId', r.external_order_id, 'externalItemId', r.external_item_id,
      'customerRef', coalesce(c.customer_ref, r.id::text),
      'customerName', coalesce(eff_labels.display_name, '未指定客户'),
      'itemName', effective.item_name, 'quantityRequested', effective.quantity_requested,
      'unitLabel', coalesce(r.unit_label, '件'),
      'maxUnitPriceMinor', effective.max_unit_price_minor, 'priority', effective.priority, 'note', effective.note,
      'requestImage', case when r.customer_demand_id is not null then private.task_product_images(t, r)
        when l.can_read_source then private.field_demand_image_projection(r.request_images, t.field_request_images)
        else '[]'::jsonb end,
      'productImages', private.task_product_images(t, r),
      'catalogImages', catalog.images,
      'boothPhoto', null,
      'boothCustomerNote', note.text,
      'boothImage', case when l.can_read_source then coalesce(jd.images, d.images, '[]'::jsonb) else '[]'::jsonb end,
      'boothURL', effective_url.value,
      'boothInfoUrl', effective_url.value,
      'assignedTo', null, 'executionStatus', t.execution_status, 'resultStatus', t.result_status,
      'orderNoteImages', private.field_demand_image_projection('[]', t.field_order_note_images))
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId', r.customer_demand_id) else '{}'::jsonb end
      || case when effective.has_reference_price then jsonb_build_object('referenceUnitPriceMinor', effective.reference_unit_price_minor) else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds', l.joined_booth_ids, 'joinedBoothCodes', l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote', private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote', private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
      || jsonb_strip_nulls(jsonb_build_object('orderNoteCustomerId',
        case when edit.source_request_id is null then r.customer_id else edit.customer_id end))
      || case when owner.id is not null and (note.text is not null or coalesce(ji.images, i.images) is not null) then
        jsonb_build_object('importedOrderNote', jsonb_build_object(
          'customerId', owner.id,
          'customerName', coalesce(owner_labels.display_name, identity_name.base_name, owner.display_name),
          'text', coalesce(note.text, ''),
          'images', case when l.can_read_source then coalesce(ji.images, i.images, '[]') else '[]'::jsonb end))
        else '{}'::jsonb end
    from page l
    join public.booth_tasks t on (t.team_id, t.event_id, t.id) = (l.team_id, l.event_id, l.task_id)
    join public.source_requests r on (r.team_id, r.event_id, r.id) = (t.team_id, t.event_id, t.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id, effective.event_id, effective.id) = (r.team_id, r.event_id, r.id)
    left join private.task_booth_request_edits edit on (edit.team_id, edit.event_id, edit.source_request_id) = (r.team_id, r.event_id, r.id)
    left join labels eff_labels on eff_labels.customer_id = effective.customer_id
    left join private.demand_customers c on (c.team_id, c.id) = (r.team_id, effective.customer_id)
    left join private.demand_customers owner on (owner.team_id, owner.id) = (r.team_id, coalesce(edit.imported_note_customer_id, r.customer_id))
    left join labels owner_labels on owner_labels.customer_id = owner.id
    left join private.event_customer_identities identity_name on (identity_name.team_id, identity_name.event_id, identity_name.customer_id) = (p_team_id, p_event_id, owner.id)
    join catalogs catalog on catalog.mapped_booth_id is not distinct from l.mapped_booth_id
      and catalog.joined_booth_id is not distinct from l.joined_booth_id
    join public.halls h on (h.team_id, h.id) = (l.team_id, l.hall_id)
    join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
    left join private.demand_booth_details d on r.joined_booth_id is null
      and (d.team_id, d.event_id, d.event_booth_id) = (r.team_id, r.event_id, r.event_booth_id)
    left join private.demand_joined_booth_details jd on (jd.team_id, jd.event_id, jd.joined_booth_id) = (r.team_id, r.event_id, r.joined_booth_id)
    left join private.demand_booth_customer_notes n on r.joined_booth_id is null
      and (n.team_id, n.event_id, n.event_booth_id, n.customer_id) = (r.team_id, r.event_id, r.event_booth_id, coalesce(edit.imported_note_customer_id, r.customer_id))
    left join private.demand_joined_booth_customer_notes jn on (jn.team_id, jn.event_id, jn.joined_booth_id, jn.customer_id)
      = (r.team_id, r.event_id, r.joined_booth_id, coalesce(edit.imported_note_customer_id, r.customer_id))
    cross join lateral (select coalesce(jn.note, n.note) as text) note
    left join private.demand_order_note_images i on r.joined_booth_id is null
      and (i.team_id, i.event_id, i.booth_id, i.customer_id) = (r.team_id, r.event_id, r.event_booth_id, r.customer_id)
    left join private.demand_joined_order_note_images ji on (ji.team_id, ji.event_id, ji.joined_booth_id, ji.customer_id)
      = (r.team_id, r.event_id, r.joined_booth_id, r.customer_id)
    left join private.activity_booth_circles circle
      on (circle.team_id, circle.event_id, circle.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    left join private.task_joined_booths joined_note on (joined_note.team_id, joined_note.event_id, joined_note.id) = (l.team_id, l.event_id, l.joined_booth_id)
    left join private.booth_task_notes booth_note on (booth_note.team_id, booth_note.event_id, booth_note.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join public.event_booths mapped_booth on l.joined_booth_id is null
      and (mapped_booth.team_id, mapped_booth.event_id, mapped_booth.id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join private.demand_booth_details mapped_d on l.joined_booth_id is null
      and (mapped_d.team_id, mapped_d.event_id, mapped_d.event_booth_id) = (l.team_id, l.event_id, l.mapped_booth_id)
    left join private.demand_joined_booth_details mapped_jd on (mapped_jd.team_id, mapped_jd.event_id, mapped_jd.joined_booth_id) = (l.team_id, l.event_id, l.joined_booth_id)
    cross join lateral (
      select case
        when l.joined_booth_id is not null then
          case when coalesce(joined_note.info_url_cleared, false) then null else coalesce(joined_note.info_url, mapped_jd.booth_url) end
        when l.mapped_booth_id is not null then
          case when coalesce(mapped_booth.info_url_cleared, false) then null else coalesce(mapped_booth.info_url, mapped_d.booth_url) end
        else null
      end as value
    ) effective_url
    order by t.id;
end;
$$;

-- ============================================================================
-- 6. Unallocated items view, receipt replacement & reconciliation/snapshot perf
-- ============================================================================

create or replace view private.field_current_unallocated_items with (security_invoker = true) as
select u.id, u.team_id, u.event_id, u.receipt_id, u.product_key, r.event_day,
  r.booth_group_id, r.booth_code, c.booth_name, h.name as hall_name, v.name as venue_name,
  r.actor_id, r.created_at, r.amount_minor as receipt_amount_minor, r.amount_source,
  case when confirmed.revision is null then u.quantity else confirmed.quantity end as quantity,
  case when confirmed.revision is null then u.unit_price_minor else confirmed.unit_price_minor end as unit_price_minor,
  case when confirmed.revision is null then u.amount_minor else confirmed.amount_minor end as amount_minor,
  coalesce(confirmed.cancelled, false) as cancelled, coalesce(confirmed.note, r.note) as note,
  confirmed.actor_id as recorder_id, confirmed.created_at as reconciled_at
from private.field_booth_unallocated_items u
join private.field_booth_purchase_receipts r on r.id = u.receipt_id
join public.halls h on (h.team_id, h.id) = (r.team_id, r.hall_id)
join public.venues v on (v.team_id, v.id) = (r.team_id, h.venue_id)
left join lateral (
  select circle.booth_name from private.activity_booth_circles circle
  where (circle.team_id, circle.event_id) = (r.team_id, r.event_id) and
    (circle.joined_booth_id = r.booth_group_id or (circle.joined_booth_id is null and circle.event_booth_id = r.booth_group_id))
  order by circle.joined_booth_id nulls last, circle.event_booth_id limit 1
) c on true
left join lateral (
  select x.* from private.field_booth_unallocated_reviews x
  where x.unallocated_id = u.id and x.action = 'confirm' order by x.revision desc limit 1
) confirmed on true
where u.active;

create or replace function private.record_field_booth_purchase_base(
  p_team_id uuid, p_event_id uuid, p_expected_user_id uuid, p_operation_id uuid, p_anchor_task_id uuid, p_record jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor(); anchor private.field_task_locations%rowtype; receipt private.field_booth_purchase_receipts%rowtype;
  task public.booth_tasks%rowtype; demand record; line jsonb; product jsonb; expected_ids uuid[]; submitted_ids uuid[];
  expected_keys jsonb; expected_product_key jsonb;
  new_paths text[]; saved_paths text[]; bought bigint; requested bigint; customers integer; amount bigint;
  priced_products jsonb := p_record->'products'; source text := p_record->>'amountSource';
  qty_sum bigint := 0; has_shortage boolean := false; amount_sum numeric := 0; all_known boolean := true;
  mode text := p_record->>'outcome'; total bigint; note text;
  kind constant text := 'field_booth_purchase';
  digest text := encode(sha256(convert_to(jsonb_build_array(p_anchor_task_id, p_record)::text, 'UTF8')), 'hex');
  replay jsonb;
begin
  if actor is distinct from p_expected_user_id then raise exception 'Account changed.' using errcode = '42501'; end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[actor]);
  select * into anchor from private.field_task_locations where (team_id, event_id, task_id) = (p_team_id, p_event_id, p_anchor_task_id);
  if anchor.task_id is null or private.can_operate_event_day(p_team_id, p_event_id, actor, anchor.event_day) is not true then
    raise exception 'Activity day unavailable.' using errcode = '42501';
  end if;
  replay := private.booth_operation_replay(p_team_id, p_event_id, p_operation_id, actor, kind, digest);
  if replay is not null then return replay; end if;
  if anchor.archived_at is not null then raise exception 'Task archived.' using errcode = 'PT409'; end if;
  if exists(select 1 from public.events where (team_id, id) = (p_team_id, p_event_id) and status in ('closed', 'archived'))
    or exists(select 1 from public.settlement_versions where (team_id, event_id) = (p_team_id, p_event_id) and status = 'finalized')
    or private.field_settlement_day_frozen(p_team_id, p_event_id, anchor.event_day) then
    raise exception 'Event or settlement closed.' using errcode = '23514';
  end if;
  if mode is null or mode not in ('purchased', 'partial', 'unavailable') or not (p_record ? 'amountMinor')
    or jsonb_typeof(p_record->'products') is distinct from 'array' or jsonb_typeof(p_record->'lines') is distinct from 'array'
    or jsonb_typeof(p_record->'imagePaths') is distinct from 'array' or jsonb_typeof(p_record->'note') is distinct from 'string' then
    raise exception 'Invalid booth receipt.' using errcode = '22023';
  end if;
  note := p_record->>'note';
  if length(note) > 2000 then raise exception 'Note too long.' using errcode = '22023'; end if;
  if p_record->'amountMinor' <> 'null'::jsonb then total := private.field_integer(p_record->'amountMinor', 0, 9007199254740991); end if;
  if p_record ? 'amountSource' then
    priced_products := private.field_booth_priced_products(priced_products, source, total);
  elsif exists(select 1 from jsonb_array_elements(priced_products) x where x ?| array['actualUnitPriceMinor', 'referenceUnitPriceMinor']) then
    raise exception 'Product prices require a total source.' using errcode = '22023';
  end if;
  with group_rows as (
    select l.task_id, t.execution_status from private.field_task_locations l join public.booth_tasks t on t.id = l.task_id
    where (l.team_id, l.event_id, l.booth_group_id) = (p_team_id, p_event_id, anchor.booth_group_id)
      and l.event_day is not distinct from anchor.event_day and l.archived_at is null
  ) select coalesce(array_agg(task_id order by task_id) filter(where execution_status <> 'done'), array_agg(task_id order by task_id))
    into expected_ids from group_rows;
  select array_agg((x->>'taskId')::uuid order by (x->>'taskId')::uuid) into submitted_ids from jsonb_array_elements(p_record->'lines') x;
  if expected_ids is null or submitted_ids is distinct from expected_ids or not (p_anchor_task_id = any(expected_ids)) then
    raise exception 'Booth requests changed.' using errcode = 'PT409';
  end if;

  select jsonb_object_agg(g.task_id::text, g.product_key) into expected_keys
    from private.field_booth_product_groups_for_tasks(p_team_id, p_event_id, expected_ids) g;

  select coalesce(array_agg(path order by ordinal), '{}'::text[]) into new_paths
    from jsonb_array_elements_text(p_record->'imagePaths') with ordinality as paths(path, ordinal);
  if exists(select 1 from unnest(new_paths) path where path is null or
    split_part(path, '/', 1) <> p_team_id::text or split_part(path, '/', 2) <> p_event_id::text or split_part(path, '/', 3) <> p_anchor_task_id::text
    or private.field_photo_allowed(path, true) is not true or not exists(select 1 from private.media_storage_objects o
      where o.bucket_id = 'stallrun-booth-notes' and o.name = path and o.owner_id = actor::text)) then
    raise exception 'Invalid note image.' using errcode = '22023';
  end if;
  select coalesce(array_agg(path order by first_seen, ord, path), '{}'::text[]) into saved_paths from (
    select distinct on (path) path, first_seen, ord from (
      select path, r.created_at first_seen, ord from private.field_booth_purchase_members m
      join private.field_booth_purchase_receipts r on r.id = m.receipt_id,
        unnest(r.image_paths) with ordinality images(path, ord) where m.task_id = any(expected_ids) and m.active
      union all select path, clock_timestamp(), ord from unnest(new_paths) with ordinality images(path, ord)
    ) images order by path, first_seen, ord
  ) dedup;
  if exists(select 1 from private.field_booth_purchase_members touched
    join private.field_booth_purchase_members other using(receipt_id, product_key)
    where touched.active and other.active and touched.quantity is null and touched.task_id = any(expected_ids) and not (other.task_id = any(expected_ids))) then
    raise exception 'Reconcile the previous booth receipt first.' using errcode = '23514';
  end if;
  with deactivated as (
    update private.field_booth_purchase_members set active = false
    where active and task_id = any(expected_ids)
    returning receipt_id, product_key
  ),
  clear_unalloc as (
    update private.field_booth_unallocated_items u set active = false
    where u.active
      and (u.receipt_id, u.product_key) in (select distinct receipt_id, product_key from deactivated)
      and not exists (
        select 1 from private.field_booth_purchase_members m
        where m.receipt_id = u.receipt_id and m.product_key = u.product_key and m.active
      )
  )
  update private.field_booth_purchase_receipts r set expense_retained = false
  where r.expense_retained
    and r.id in (select distinct receipt_id from deactivated);
  insert into private.field_booth_purchase_receipts(team_id, event_id, event_day, booth_group_id, hall_id, booth_code, actor_id, outcome, amount_minor, note, products, image_paths, amount_source)
    values (p_team_id, p_event_id, anchor.event_day, anchor.booth_group_id, anchor.hall_id, anchor.booth_code, actor, mode, total, note, priced_products, saved_paths, source) returning * into receipt;

  for line in select value from jsonb_array_elements(p_record->'lines') loop
    task := private.field_task_for_write(p_team_id, p_event_id, line, null);
    select d.customer_id, d.quantity_requested, c.display_name into strict demand from private.task_booth_effective_requests d
      left join private.demand_customers c on c.id = d.customer_id
      where (d.team_id, d.event_id, d.id) = (task.team_id, task.event_id, task.source_request_id);
    expected_product_key := expected_keys->(task.id::text);
    if (line->>'key')::jsonb is distinct from expected_product_key then
      raise exception 'Item changed.' using errcode = 'PT409';
    end if;
    insert into private.field_booth_purchase_members(receipt_id, task_id, product_key, customer_id, customer_name, requested)
      values (receipt.id, task.id, line->>'key', demand.customer_id, coalesce(nullif(demand.display_name, ''), '未填写客户'), demand.quantity_requested);
  end loop;
  if jsonb_array_length(p_record->'products') <> (select count(distinct product_key) from private.field_booth_purchase_members where receipt_id = receipt.id)
    or (select count(distinct (x->>'key')::jsonb) from jsonb_array_elements(p_record->'products') x) <> jsonb_array_length(p_record->'products') then
    raise exception 'Product list mismatch.' using errcode = '22023';
  end if;
  for product in select value from jsonb_array_elements(receipt.products) loop
    select sum(m.requested), count(distinct coalesce(m.customer_id, m.task_id)) into requested, customers
      from private.field_booth_purchase_members m where m.receipt_id = receipt.id and m.product_key = product->>'key';
    if requested is null or not (product ? 'amountMinor') then raise exception 'Unknown product.' using errcode = '22023'; end if;
    bought := private.field_integer(product->'quantity', 0, 1000000);
    amount := case when product->'amountMinor' <> 'null'::jsonb then private.field_integer(product->'amountMinor', 0, 9007199254740991) end;
    if bought = 0 and amount is distinct from 0 then raise exception 'Unpurchased item has a charge.' using errcode = '22023'; end if;
    qty_sum := qty_sum + bought; has_shortage := has_shortage or bought < requested;
    all_known := all_known and amount is not null; amount_sum := amount_sum + coalesce(amount, 0);
    if bought > 0 and bought <> requested and customers > 1 then
      update public.booth_tasks set execution_status = 'done', result_status = 'not_recorded', provisional_result = null,
        exception_flags = '{}', version = version + 1, updated_at = now() where id in (select task_id from private.field_booth_purchase_members
        where receipt_id = receipt.id and product_key = product->>'key');
    else
      if bought = 0 or bought = requested then
        update private.field_booth_purchase_members m set quantity = case when bought = 0 then 0 else m.requested end
          where m.receipt_id = receipt.id and m.product_key = product->>'key' and m.active;
      else
        with requests as (
          select m.task_id, m.requested,
            sum(m.requested) over (order by m.task_id) - m.requested as already_requested,
            lead(m.task_id) over (order by m.task_id) is null as last_request
          from private.field_booth_purchase_members m
          where m.receipt_id = receipt.id and m.product_key = product->>'key' and m.active
        ) update private.field_booth_purchase_members m set quantity = case
          when q.last_request then greatest(0, bought - q.already_requested)
          else least(q.requested, greatest(0, bought - q.already_requested)) end
          from requests q where (m.receipt_id, m.task_id) = (receipt.id, q.task_id);
      end if;
      perform private.materialize_booth_product(receipt, product);
    end if;
  end loop;
  if (mode = 'purchased' and has_shortage) or (mode = 'unavailable' and qty_sum <> 0)
    or (mode = 'partial' and (qty_sum = 0 or not has_shortage))
    or (not (coalesce(source = 'manual', false) and qty_sum = 0) and total is distinct from (case when all_known then amount_sum end)) then
    raise exception 'Outcome or receipt total conflicts with product counts.' using errcode = '22023';
  end if;
  if source = 'manual' and qty_sum = 0 and total is distinct from 0 then
    update private.field_booth_purchase_receipts set has_booth_expense = true where id = receipt.id;
  end if;
  return private.finish_booth_purchase_operation(receipt, p_operation_id, actor, kind, digest, expected_ids);
end;
$$;

create or replace function private.field_product_edit_receipt(t uuid, e uuid, b uuid, day date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with groups as materialized (
    select g.*, ed.fields from private.field_edit_products(t, e, b, day) g left join private.field_booth_product_edits ed on
      (ed.team_id, ed.event_id, ed.booth_id, ed.product_key, ed.roster) = (t, e, b, g.product_key, g.roster) and ed.event_day is not distinct from day
  ), lines as materialized (
    select g.wire_key, id.task_id, bt.version, bt.provisional_result, p.id purchase_id, p.quantity, p.unit_price_minor,
      r.id receipt_id, member.product_key as member_product_key, coalesce(r.note, p.note) note, member.quantity is null and r.id is not null pending, rp.product
    from groups g cross join lateral unnest(g.task_ids) id(task_id)
    join public.booth_tasks bt on bt.id = id.task_id left join private.field_latest_purchases(t, e) p on p.task_id = id.task_id
    left join private.field_booth_purchase_members member on member.task_id = id.task_id and member.active and (member.quantity is null or member.purchase_id = p.id)
    left join private.field_booth_purchase_receipts r on r.id = member.receipt_id
    left join lateral (select product from jsonb_array_elements(r.products) product where product->>'key' = member.product_key) rp on true
  ), defaults as (
    select wire_key, bool_and(purchase_id is not null or pending) recorded,
      bool_or(provisional_result = 'partial') filter(where purchase_id is null and not pending) partial,
      bool_or(coalesce(provisional_result = 'unavailable', false)) filter(where purchase_id is null and not pending) any_unavailable,
      bool_and(coalesce(provisional_result = 'unavailable', false)) filter(where purchase_id is null and not pending) all_unavailable
    from lines group by wire_key
  ), submitted as (
    select g.wire_key, g.requested,
      not coalesce(g.fields ? 'quantity', false) and (d.partial is true or (d.any_unavailable and not d.all_unavailable) is true) needs_quantity,
      coalesce((g.fields->>'quantity')::bigint, case when d.recorded or d.all_unavailable or d.partial then
        coalesce((select sum(l.quantity) from lines l where l.wire_key = g.wire_key and not l.pending), 0) +
        coalesce((select sum(x.qty) from (select distinct l.receipt_id, l.member_product_key, (l.product->>'quantity')::bigint qty from lines l
          where l.wire_key = g.wire_key and l.pending) x), 0) +
        coalesce((select sum(u.quantity) from private.field_booth_unallocated_items u
          where u.active
            and exists (select 1 from lines l where l.wire_key = g.wire_key and l.receipt_id = u.receipt_id and l.member_product_key = u.product_key)
            and not exists (
              select 1 from private.field_booth_purchase_members m where m.receipt_id = u.receipt_id
                and m.product_key = u.product_key and m.active and not (m.task_id = any(g.task_ids))
            )), 0)
        else g.requested end) qty,
      case when g.fields ? 'actualUnitPriceMinor' then (g.fields->>'actualUnitPriceMinor')::bigint
        when obs.n = 1 then obs.price when obs.n > 1 then null else (g.product_key->>1)::bigint end price
    from groups g join defaults d using(wire_key) cross join lateral (
      select count(*) n, min(v.price) price from (select distinct case when l.receipt_id is not null then (l.product->>'actualUnitPriceMinor')::bigint
        else l.unit_price_minor end price from lines l where l.wire_key = g.wire_key and
        ((l.receipt_id is not null and l.product ? 'actualUnitPriceMinor') or (l.receipt_id is null and l.purchase_id is not null))) v
    ) obs
  )
  select case when exists (
    select from groups g join private.field_booth_product_edits ed on (ed.team_id, ed.event_id, ed.booth_id) = (t, e, b)
      and ed.event_day is not distinct from day and ed.roster <> '{}'::jsonb and ed.roster <@ g.roster
      and (ed.product_key, ed.roster) is distinct from (g.product_key, g.roster)
  ) then jsonb_build_object('needsQuantity', true)
  when exists(select 1 from groups where fields is not null) then
    jsonb_build_object('needsQuantity', bool_or(needs_quantity),
      'note', coalesce((select string_agg(distinct nullif(note, ''), E'\n' order by nullif(note, '')) from lines), ''),
      'imagePaths', '[]'::jsonb, 'amountSource', 'products', 'outcome', case when sum(qty) = 0 then 'unavailable' when bool_and(qty >= requested) then 'purchased' else 'partial' end,
      'amountMinor', case when bool_and(qty = 0 or price is not null) then sum(case when qty = 0 then 0 else qty::numeric * price end) end,
      'products', jsonb_agg(jsonb_build_object('key', wire_key, 'quantity', qty, 'actualUnitPriceMinor', price) order by wire_key),
      'lines', (select jsonb_agg(jsonb_build_object('taskId', task_id, 'version', version::text, 'key', wire_key) order by task_id) from lines))
    end from submitted;
$$;

create or replace function private.field_booth_expense_review(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  r private.field_booth_purchase_receipts%rowtype;
  last_review private.field_booth_expense_reviews%rowtype;
  action text := p_command->>'type';
  kind text := 'field_reconciliation_' || action;
  digest text := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  v_status text;
  response jsonb;
  rev bigint;
  amount bigint;
  note text;
begin
  perform private.lock_member_scope(p_team_id, p_event_id, array[actor]);
  select * into r from private.field_booth_purchase_receipts
    where (team_id, event_id, id) = (p_team_id, p_event_id, (p_command->>'taskId')::uuid) and has_booth_expense;
  if not found or private.can_operate_event_day(p_team_id, p_event_id, actor, r.event_day) is not true then
    raise exception 'Day unavailable.' using errcode = '42501';
  end if;
  response := private.booth_operation_replay(p_team_id, p_event_id, p_operation_id, actor, kind, digest);
  if response is not null then return response; end if;
  if not (r.has_booth_expense and r.expense_retained)
    and not exists (select 1 from private.field_booth_purchase_members m where m.receipt_id = r.id and m.active)
    and not exists (select 1 from private.field_booth_unallocated_items u where u.receipt_id = r.id and u.active) then
    raise exception 'Receipt replaced.' using errcode = 'PT409';
  end if;
  v_status := private.event_effective_status(p_team_id, p_event_id);
  if private.field_settlement_day_frozen(p_team_id, p_event_id, r.event_day)
    or v_status = 'archived' then
    raise exception 'Ledger is closed.' using errcode = '23514';
  end if;
  if action is null or action not in ('confirm', 'propose') or (p_command->>'purchaseId')::uuid is distinct from r.id then
    raise exception 'Invalid booth expense command.' using errcode = '22023';
  end if;
  select * into last_review from private.field_booth_expense_reviews where receipt_id = r.id order by revision desc limit 1;
  if last_review.revision::text is distinct from p_command->>'reviewRevision' or (action = 'confirm' and last_review.action = 'confirm') then
    raise exception 'Ledger changed.' using errcode = 'PT409';
  end if;
  if action = 'propose' then
    if private.field_integer(p_command->'quantity', 1, 1) <> 1 or p_command->'cancelled' is distinct from 'false'::jsonb or not (p_command ? 'unitPriceMinor') then
      raise exception 'A booth expense is one payment.' using errcode = '22023';
    end if;
    amount := case when p_command->'unitPriceMinor' <> 'null'::jsonb then private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991) end;
    note := private.demand_text(p_command->'note', 0, 2000, 'expense note');
  elsif last_review.action = 'propose' then
    amount := last_review.amount_minor; note := last_review.note;
  else
    amount := r.amount_minor; note := r.note;
  end if;
  insert into public.event_changes(team_id, event_id, op_id, command_type, changes) values (p_team_id, p_event_id, p_operation_id, kind,
    jsonb_build_array(jsonb_build_object('entity', 'booth_expense', 'entityId', r.id, 'action', 'upsert', 'eventDay', r.event_day))) returning revision into rev;
  insert into private.field_booth_expense_reviews(receipt_id, revision, action, amount_minor, note, actor_id) values (r.id, rev, action, amount, note, actor);
  response := jsonb_build_object('revision', rev::text, 'taskId', r.id);
  insert into public.operation_receipts(team_id, event_id, actor_id, op_id, command_type, outcome, revision, response, payload_hash)
    values (p_team_id, p_event_id, actor, p_operation_id, kind, 'accepted', rev, response, digest);
  return response;
end;
$$;

create or replace function private.field_booth_unallocated_review(
  p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  u private.field_booth_unallocated_items%rowtype;
  r private.field_booth_purchase_receipts%rowtype;
  head private.field_booth_unallocated_reviews%rowtype;
  action text := p_command->>'type';
  kind text := 'field_reconciliation_' || action;
  digest text := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  v_status text;
  quantity integer;
  price bigint;
  amount numeric;
  cancelled boolean := false;
  note text;
  rev bigint;
  response jsonb;
begin
  if p_operation_id is null or action is null or action not in ('confirm', 'propose')
    or not (p_command ? 'reviewRevision') or jsonb_typeof(p_command->'reviewRevision') not in ('string', 'null') then
    raise exception 'Invalid unallocated item review.' using errcode = '22023';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[actor]);
  select item.* into u from private.field_booth_unallocated_items item
    where (item.team_id, item.event_id, item.id) = (p_team_id, p_event_id, (p_command->>'taskId')::uuid);
  select receipt.* into r from private.field_booth_purchase_receipts receipt where receipt.id = u.receipt_id;
  if r.id is null or private.can_operate_event_day(p_team_id, p_event_id, actor, r.event_day) is not true then
    raise exception 'Day unavailable.' using errcode = '42501';
  end if;
  response := private.booth_operation_replay(p_team_id, p_event_id, p_operation_id, actor, kind, digest);
  if response is not null then return response; end if;
  if (p_command->>'purchaseId')::uuid is distinct from r.id or not u.active then
    raise exception 'Receipt replaced.' using errcode = 'PT409';
  end if;
  v_status := private.event_effective_status(p_team_id, p_event_id);
  if private.field_settlement_day_frozen(p_team_id, p_event_id, r.event_day)
    or v_status = 'archived' then
    raise exception 'Ledger is closed.' using errcode = '23514';
  end if;
  select * into head from private.field_booth_unallocated_reviews x
    where x.unallocated_id = u.id order by x.revision desc limit 1;
  if head.revision::text is distinct from p_command->>'reviewRevision' or (action = 'confirm' and head.action = 'confirm') then
    raise exception 'Ledger changed.' using errcode = 'PT409';
  end if;
  if action = 'propose' then
    quantity := private.field_integer(p_command->'quantity', 0, 1000000);
    if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean'
      or (quantity > 0 and p_command->'cancelled' <> 'false'::jsonb) then
      raise exception 'Invalid price or cancellation state.' using errcode = '22023';
    end if;
    price := case when p_command->'unitPriceMinor' <> 'null'::jsonb then private.field_integer(p_command->'unitPriceMinor', 0, 9007199254740991) end;
    cancelled := (p_command->>'cancelled')::boolean;
    note := private.demand_text(p_command->'note', 0, 2000, 'reconciliation note');
  elsif head.action = 'propose' then
    quantity := head.quantity; price := head.unit_price_minor; amount := head.amount_minor;
    cancelled := head.cancelled; note := head.note;
  else
    quantity := u.quantity; price := u.unit_price_minor; amount := u.amount_minor; note := r.note;
  end if;
  amount := case when quantity = 0 then 0 when action = 'confirm' and amount is not null then amount
    when price is not null then quantity::numeric * price end;
  if amount > 9007199254740991 then raise exception 'Purchase amount is outside the accepted range.' using errcode = '22023'; end if;
  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, kind, jsonb_build_array(jsonb_build_object(
      'entity', 'booth_unallocated_item', 'entityId', u.id, 'action', 'upsert', 'eventDay', r.event_day))) returning revision into rev;
  insert into private.field_booth_unallocated_reviews(unallocated_id, revision, action, quantity, unit_price_minor, amount_minor, cancelled, note, actor_id)
    values (u.id, rev, action, quantity, price, amount, cancelled, note, actor);
  response := jsonb_build_object('revision', rev::text, 'taskId', u.id);
  insert into public.operation_receipts(team_id, event_id, actor_id, op_id, command_type, outcome, revision, response, payload_hash)
    values (p_team_id, p_event_id, actor, p_operation_id, kind, 'accepted', rev, response, digest);
  return response;
end;
$$;

create or replace function private.field_reconciliation_report(p_team_id uuid, p_event_id uuid, p_event_day date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
  base jsonb := private.field_reconciliation_request_report(p_team_id, p_event_id, p_event_day);
  merchandise jsonb;
  expenses jsonb;
  unallocated_lines jsonb;
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, actor) sc;

  with entries as materialized (
    select line, ord, m.receipt_id, m.product_key, m.quantity
    from jsonb_array_elements(base->'lines') with ordinality x(line, ord)
    left join private.field_booth_purchase_members m on m.task_id = (line->>'taskId')::uuid and m.active
      and (m.quantity is null or m.purchase_id = (line->>'purchaseId')::uuid)
  ), receipts as materialized (
    select r.id, r.amount_source, r.amount_minor, r.products
    from (select distinct receipt_id from entries where receipt_id is not null) requested
    join private.field_booth_purchase_receipts r on r.id = requested.receipt_id
    where (r.team_id, r.event_id) = (p_team_id, p_event_id)
      and (v_full or r.event_day = any(v_allowed_days))
  ), totals as (
    select other.receipt_id, other.product_key,
      coalesce(sum(other.requested) filter (where other.active), 0) as requested,
      count(*) filter (where other.active and other.quantity is null) as pending
    from receipts r join private.field_booth_purchase_members other on other.receipt_id = r.id
    group by other.receipt_id, other.product_key
  ), products as materialized (
    select r.id, product->>'key' as product_key, product as p
    from receipts r cross join lateral jsonb_array_elements(r.products) product
  )
  select coalesce(jsonb_agg(case when r.id is null then line else line || jsonb_build_object('boothPricing', jsonb_build_object(
      'receiptId', r.id, 'amountSource', r.amount_source, 'productKey', m.product_key, 'productRequestedQuantity', members.requested,
      'pendingRequestCount', case when m.quantity is null then members.pending else 0 end, 'receiptAmountMinor', r.amount_minor, 'productQuantity', p->'quantity',
      'productAmountMinor', p->'amountMinor', 'pendingAllocation', m.quantity is null,
      'referenceUnitPriceMinor', (p->>'key')::jsonb->1) || case when r.amount_source is not null then
        jsonb_build_object('actualUnitPriceMinor', p->'actualUnitPriceMinor') else '{}'::jsonb end) end order by ord), '[]'::jsonb) into merchandise
    from entries m
    left join receipts r on r.id = m.receipt_id
    left join totals members on (members.receipt_id, members.product_key) = (r.id, m.product_key)
    left join products item on (item.id, item.product_key) = (r.id, m.product_key);

  select coalesce(jsonb_agg(jsonb_build_object('requestId', r.id, 'taskId', r.id, 'boothExpenseId', r.id, 'boothId', r.booth_group_id, 'boothCode', r.booth_code,
    'boothInfoUrl', private.booth_group_info_url(r.team_id, r.event_id, r.booth_group_id),
    'eventDay', r.event_day, 'dayNumber', case when r.event_day is not null then (select count(*) from public.event_days d
      where (d.team_id, d.event_id) = (r.team_id, r.event_id) and d.day <= r.event_day) end,
    'venueName', v.name, 'hallName', h.name, 'itemName', '摊位费用', 'unitLabel', '笔', 'quantityRequested', 0, 'referencePriceMinor', 0, 'plannedMinor', '0',
    'actualMinor', a.amount::text, 'correctionMinor', a.amount::text, 'unitPriceMinor', a.amount, 'quantity', 1, 'resultStatus', 'purchased',
    'customerName', null, 'customerRef', null, 'customerSource', null, 'purchaseId', r.id, 'buyerId', r.actor_id, 'buyerName', buyer.display_name, 'boughtAt', r.created_at,
    'recorderId', confirmed.actor_id, 'recorderName', recorder.display_name, 'reconciledAt', confirmed.created_at, 'reviewRevision', head.revision::text,
    'originalReceiptAmountMinor', r.amount_minor, 'note', coalesce(confirmed.note, r.note), 'proposal', case when head.action = 'propose' then jsonb_build_object(
      'quantity', 1, 'unitPriceMinor', head.amount_minor, 'amountMinor', head.amount_minor::text, 'resultStatus', 'purchased', 'note', head.note,
      'actorName', proposer.display_name, 'proposedAt', head.created_at) end) order by r.event_day, r.created_at, r.id), '[]'::jsonb) into expenses
    from private.field_booth_purchase_receipts r
    join public.halls h on (h.team_id, h.id) = (r.team_id, r.hall_id)
    join public.venues v on (v.team_id, v.id) = (r.team_id, h.venue_id)
    join public.team_members buyer on (buyer.team_id, buyer.user_id) = (r.team_id, r.actor_id)
    left join lateral (select x.* from private.field_booth_expense_reviews x where x.receipt_id = r.id order by revision desc limit 1) head on true
    left join lateral (select x.* from private.field_booth_expense_reviews x where x.receipt_id = r.id and x.action = 'confirm' order by revision desc limit 1) confirmed on true
    left join public.team_members proposer on (proposer.team_id, proposer.user_id) = (r.team_id, head.actor_id)
    left join public.team_members recorder on (recorder.team_id, recorder.user_id) = (r.team_id, confirmed.actor_id)
    cross join lateral (select case when confirmed.revision is not null then confirmed.amount_minor else r.amount_minor end amount) a
    where r.has_booth_expense and (r.team_id, r.event_id) = (p_team_id, p_event_id)
      and (v_full or r.event_day = any(v_allowed_days))
      and (p_event_day is null or r.event_day = p_event_day)
      and (
        (r.has_booth_expense and r.expense_retained)
        or exists (select 1 from private.field_booth_purchase_members m where m.receipt_id = r.id and m.active)
        or exists (select 1 from private.field_booth_unallocated_items u where u.receipt_id = r.id and u.active)
      );

  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId', u.id, 'requestId', u.id, 'unallocatedItemId', u.id, 'purchaseId', u.receipt_id,
    'boothId', u.booth_group_id, 'boothCode', u.booth_code, 'boothName', u.booth_name,
    'boothInfoUrl', private.booth_group_info_url(u.team_id, u.event_id, u.booth_group_id),
    'venueName', u.venue_name, 'hallName', u.hall_name,
    'eventDay', u.event_day, 'dayNumber', case when u.event_day is not null then
      (select count(*) from public.event_days d where (d.team_id, d.event_id) = (u.team_id, u.event_id) and d.day <= u.event_day) end,
    'itemName', u.product_key::jsonb->>0, 'unitLabel', u.product_key::jsonb->>2, 'quantityRequested', 0,
    'referencePriceMinor', u.product_key::jsonb->1, 'plannedMinor', '0', 'actualMinor', u.amount_minor::text, 'correctionMinor', u.amount_minor::text,
    'quantity', u.quantity, 'unitPriceMinor', u.unit_price_minor,
    'resultStatus', case when u.cancelled then 'cancelled' when u.quantity = 0 then 'unavailable' else 'purchased' end,
    'customerName', '未分配', 'customerRef', null, 'customerSource', null, 'note', u.note,
    'buyerId', u.actor_id, 'buyerName', buyer.display_name, 'boughtAt', u.created_at,
    'recorderId', u.recorder_id, 'recorderName', recorder.display_name, 'reconciledAt', u.reconciled_at, 'reviewRevision', head.revision::text,
    'proposal', case when head.action = 'propose' then jsonb_build_object(
      'quantity', head.quantity, 'unitPriceMinor', head.unit_price_minor, 'amountMinor', head.amount_minor::text,
      'resultStatus', case when head.cancelled then 'cancelled' when head.quantity = 0 then 'unavailable' else 'purchased' end,
      'note', head.note, 'actorName', proposer.display_name, 'proposedAt', head.created_at) end,
    'boothPricing', jsonb_build_object('receiptId', u.receipt_id, 'productKey', u.product_key, 'amountSource', u.amount_source,
      'receiptAmountMinor', u.receipt_amount_minor, 'productQuantity', p->'quantity', 'productAmountMinor', p->'amountMinor',
      'productRequestedQuantity', coalesce((select sum(m.requested) from private.field_booth_purchase_members m
        where m.receipt_id = u.receipt_id and m.product_key = u.product_key and m.active), 0),
      'referenceUnitPriceMinor', u.product_key::jsonb->1, 'pendingRequestCount', 0, 'pendingAllocation', false)
      || case when p ? 'actualUnitPriceMinor' then jsonb_build_object('actualUnitPriceMinor', p->'actualUnitPriceMinor') else '{}'::jsonb end
    ) order by u.event_day, u.created_at, u.id), '[]'::jsonb) into unallocated_lines
    from private.field_current_unallocated_items u
    join private.field_booth_purchase_receipts r on r.id = u.receipt_id
    cross join lateral jsonb_array_elements(r.products) products(p)
    join public.team_members buyer on (buyer.team_id, buyer.user_id) = (u.team_id, u.actor_id)
    left join public.team_members recorder on (recorder.team_id, recorder.user_id) = (u.team_id, u.recorder_id)
    left join lateral (select x.* from private.field_booth_unallocated_reviews x
      where x.unallocated_id = u.id order by x.revision desc limit 1) head on true
    left join public.team_members proposer on (proposer.team_id, proposer.user_id) = (u.team_id, head.actor_id)
    where (u.team_id, u.event_id) = (p_team_id, p_event_id) and p->>'key' = u.product_key
      and (p_event_day is null or u.event_day = p_event_day)
      and (v_full or u.event_day = any(v_allowed_days));

  return base || jsonb_build_object('lines', merchandise || expenses || unallocated_lines);
end;
$$;

-- ============================================================================
-- 7. private.field_snapshot & private.field_edits_snapshot (O(tasks + receipts))
-- ============================================================================

create or replace function private.field_snapshot(p_team_id uuid, p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_final public.settlement_versions%rowtype;
  v_open boolean;
  v_full boolean;
  v_allowed_days date[];
  v_tasks jsonb;
  v_remaining integer;
  v_pending_prices integer;
  v_known numeric;
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_user) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id);
  select * into v_final from public.settlement_versions s
  where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized'
  order by s.version desc limit 1;
  v_open := v_event.status not in ('closed', 'archived') and v_final.id is null;

  with active_tasks as materialized (
    select t.id, t.version, t.execution_status, t.result_status, t.provisional_result
    from public.booth_tasks t
    join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
    join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
    where (t.team_id, t.event_id) = (p_team_id, p_event_id)
      and t.archived_at is null
      and (v_full or coalesce(t.field_location_day, orig_m.event_day) = any(v_allowed_days))
  ),
  latest_purchases as materialized (
    select p.id, p.task_id, p.quantity, p.unit_price_minor, p.amount_minor, p.note,
      p.result_status, p.recorded_by, p.recorded_at
    from public.purchase_records p
    join active_tasks at on at.id = p.task_id
    where (p.team_id, p.event_id) = (p_team_id, p_event_id)
      and not exists (
        select 1 from public.purchase_records nxt
        where (nxt.team_id, nxt.event_id, nxt.supersedes_record_id) = (p.team_id, p.event_id, p.id)
      )
      and not exists (
        select 1 from private.field_booth_purchase_members m
        where m.task_id = p.task_id and m.active and m.quantity is null
      )
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'taskId', t.id, 'version', t.version::text, 'assignedTo', null,
      'executionStatus', t.execution_status, 'resultStatus', t.result_status, 'provisional', t.provisional_result,
      'purchase', case when p.id is not null then jsonb_build_object(
        'id', p.id, 'quantity', p.quantity, 'unitPriceMinor', p.unit_price_minor,
        'amountMinor', p.amount_minor, 'note', p.note, 'resultStatus', p.result_status,
        'recordedBy', p.recorded_by, 'recordedAt', p.recorded_at
      ) else null end
    ) order by t.id), '[]'::jsonb),
    count(*) filter (where p.id is null)::integer,
    count(*) filter (where p.id is not null and p.amount_minor is null)::integer,
    coalesce(sum(p.amount_minor), 0)
  into v_tasks, v_remaining, v_pending_prices, v_known
  from active_tasks t
  left join latest_purchases p on p.task_id = t.id;

  select v_remaining + count(*)::integer into v_remaining
  from public.source_requests r
  left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (r.team_id, r.event_id, r.event_booth_id)
  left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
  where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    and (v_full or orig_m.event_day = any(v_allowed_days))
    and not exists (
      select 1 from public.booth_tasks t
      where (t.team_id, t.event_id, t.source_request_id) = (r.team_id, r.event_id, r.id)
    );

  return jsonb_build_object(
    'tasks', v_tasks, 'revision', v_event.last_revision::text, 'startsAt', v_event.starts_at,
    'canWrite', v_open,
    'canFinalize', v_open and private.can_manage_event(p_team_id, p_event_id),
    'finalized', v_final.id is not null, 'settlementId', case when v_full then v_final.id end,
    'remainingCount', v_remaining, 'pendingPriceCount', v_pending_prices,
    'knownTotalMinor', case when v_known <= 9007199254740991 then v_known end,
    'totalMinor', case when v_full and v_final.id is not null then v_final.total_minor
      when jsonb_array_length(v_tasks) > 0 and v_remaining = 0 and v_pending_prices = 0
        and v_known <= 9007199254740991 then v_known end
  );
end;
$$;

create or replace function private.field_edits_snapshot(p_team_id uuid, p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_full boolean;
  v_allowed_days date[];
  v_event public.events%rowtype;
  v_final public.settlement_versions%rowtype;
  v_open boolean;
  v_can_manage boolean;
  v_frozen_days_arr date[];
  v_null_day_frozen boolean;
  v_frozen_json jsonb;
  v_tasks jsonb;
  v_task_count integer;
  v_remaining_base integer;
  v_orphan_count integer;
  v_pending_prices_base integer;
  v_known_base numeric;
  v_pending_count integer;
  v_pending_known numeric;
  v_pending_price integer;
  v_expense_known numeric;
  v_expense_count integer;
  v_expense_unknown integer;
  v_expense_rows jsonb;
  v_unalloc_known numeric;
  v_unalloc_count integer;
  v_unalloc_unknown integer;
  v_unalloc_rows jsonb;
  v_updated_known numeric;
  v_remaining integer;
  v_unknowns integer;
  v_base_total numeric;
begin
  select sc.has_full, sc.allowed_days into v_full, v_allowed_days
  from private.event_user_day_scope(p_team_id, p_event_id, v_user) sc;
  if not coalesce(v_full, false) and coalesce(cardinality(v_allowed_days), 0) = 0 then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;

  select * into strict v_event from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id);
  select * into v_final from public.settlement_versions s
    where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized'
    order by s.version desc limit 1;
  v_open := v_event.status not in ('closed', 'archived') and v_final.id is null;
  v_can_manage := private.can_manage_event(p_team_id, p_event_id);

  select coalesce(array_agg(distinct v.day) filter (where v.day is not null), '{}'::date[]),
    coalesce(bool_or(v.day is null), false)
  into v_frozen_days_arr, v_null_day_frozen
  from private.field_settlement_versions v
  where (v.team_id, v.event_id) = (p_team_id, p_event_id);

  select coalesce(jsonb_agg(days.day order by days.day), '[]'::jsonb) into v_frozen_json
  from (
    select d.day from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id)
    union all select null::date
  ) days
  where (v_full or days.day = any(v_allowed_days))
    and case when days.day is null then v_null_day_frozen else coalesce(days.day = any(v_frozen_days_arr), false) end;

  with active_tasks as materialized (
    select t.id, t.source_request_id, t.version, t.execution_status, t.result_status, t.provisional_result,
      coalesce(t.field_location_day, orig_m.event_day) as event_day
    from public.booth_tasks t
    join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (t.team_id, t.event_id, t.event_booth_id)
    join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
    where (t.team_id, t.event_id) = (p_team_id, p_event_id)
      and t.archived_at is null
      and (v_full or coalesce(t.field_location_day, orig_m.event_day) = any(v_allowed_days))
  ),
  active_members as materialized (
    select m.task_id, m.receipt_id, m.product_key, m.quantity, m.purchase_id
    from private.field_booth_purchase_members m
    join active_tasks at on at.id = m.task_id
    where m.active
  ),
  latest_purchases as materialized (
    select p.id, p.task_id, p.quantity, p.unit_price_minor, p.amount_minor, p.note,
      p.result_status, p.recorded_by, p.recorded_at
    from public.purchase_records p
    join active_tasks at on at.id = p.task_id
    where (p.team_id, p.event_id) = (p_team_id, p_event_id)
      and not exists (
        select 1 from public.purchase_records nxt
        where (nxt.team_id, nxt.event_id, nxt.supersedes_record_id) = (p.team_id, p.event_id, p.id)
      )
      and not exists (
        select 1 from active_members am where am.task_id = p.task_id and am.quantity is null
      )
  ),
  full_participants as materialized (
    select user_id from private.event_participants(p_team_id, p_event_id)
  ),
  day_participants as materialized (
    select member.user_id, member.day
    from private.event_day_members member
    join public.team_members tm on (tm.team_id, tm.user_id) = (member.team_id, member.user_id)
    where (member.team_id, member.event_id) = (p_team_id, p_event_id)
      and member.active and tm.status = 'active'
  ),
  task_assignees as materialized (
    select a.task_id, coalesce(array_agg(a.assignee_id order by a.assignee_id), '{}'::uuid[]) as assignee_ids
    from private.field_task_assignments a
    join active_tasks at on at.id = a.task_id
    where (a.team_id, a.event_id) = (p_team_id, p_event_id)
      and (
        exists (select 1 from full_participants fp where fp.user_id = a.assignee_id)
        or (at.event_day is not null and exists (
          select 1 from day_participants dp where dp.user_id = a.assignee_id and dp.day = at.event_day
        ))
      )
    group by a.task_id
  ),
  pending_arrivals as materialized (
    select distinct p.task_id, p.target_day
    from private.field_settlement_proposals p
    join private.field_settlement_resolutions r on r.proposal_id = p.id
    where (p.team_id, p.event_id) = (p_team_id, p_event_id)
      and p.kind = 'transfer' and r.action = 'approve'
      and p.target_day is not null
      and not coalesce(p.target_day = any(v_frozen_days_arr), false)
  ),
  needed_receipts as materialized (
    select distinct receipt_id from active_members
  ),
  receipt_member_stats as materialized (
    select x.receipt_id, x.product_key,
      coalesce(sum(x.requested) filter (where x.active), 0) as requested,
      coalesce(bool_or(x.active and x.quantity is null), false) as pending
    from private.field_booth_purchase_members x
    join needed_receipts nr on nr.receipt_id = x.receipt_id
    group by x.receipt_id, x.product_key
  ),
  visible_receipts as materialized (
    select r.id, r.outcome, r.note, r.amount_minor, r.amount_source, r.has_booth_expense,
      agg.products, agg.pending_n, agg.pending_known, agg.pending_unknown
    from private.field_booth_purchase_receipts r
    join needed_receipts nr on nr.receipt_id = r.id
    left join lateral (
      select
        coalesce(jsonb_agg(p || jsonb_build_object('requestedQuantity', coalesce(ms.requested, 0)) order by position), '[]'::jsonb) as products,
        count(*) filter (where coalesce(ms.pending, false)) as pending_n,
        coalesce(sum((p->>'amountMinor')::numeric) filter (where coalesce(ms.pending, false)), 0) as pending_known,
        count(*) filter (where coalesce(ms.pending, false) and p->>'amountMinor' is null) as pending_unknown
      from jsonb_array_elements(r.products) with ordinality as products(p, position)
      left join receipt_member_stats ms on (ms.receipt_id, ms.product_key) = (r.id, p->>'key')
    ) agg on true
    where (r.team_id, r.event_id) = (p_team_id, p_event_id)
      and (v_full or r.event_day = any(v_allowed_days))
  ),
  labels as materialized (
    select customer_id, display_name from private.event_customer_identities_map(p_team_id, p_event_id)
  ),
  edit_scopes as materialized (
    select distinct ed.booth_id, ed.event_day
    from private.field_booth_product_edits ed
    where (ed.team_id, ed.event_id) = (p_team_id, p_event_id)
      and (v_full or ed.event_day = any(v_allowed_days))
  ),
  edits as materialized (
    select unnest(g.task_ids) as id, ed.fields
    from edit_scopes s
    cross join lateral private.field_edit_products(p_team_id, p_event_id, s.booth_id, s.event_day) g
    join private.field_booth_product_edits ed
      on (ed.team_id, ed.event_id, ed.booth_id, ed.product_key, ed.roster)
       = (p_team_id, p_event_id, s.booth_id, g.product_key, g.roster)
      and ed.event_day is not distinct from s.event_day
  ),
  projected as (
    select
      t.id,
      p.id as purchase_id,
      p.amount_minor as purchase_amount_minor,
      (vr.id is not null and am.quantity is null) as is_member_pending,
      jsonb_build_object(
        'taskId', t.id, 'version', t.version::text, 'assignedTo', null,
        'executionStatus', t.execution_status, 'resultStatus', t.result_status, 'provisional', t.provisional_result,
        'purchase', case when p.id is not null then jsonb_build_object(
          'id', p.id, 'quantity', p.quantity, 'unitPriceMinor', p.unit_price_minor,
          'amountMinor', p.amount_minor, 'note', p.note, 'resultStatus', p.result_status,
          'recordedBy', p.recorded_by, 'recordedAt', p.recorded_at
        ) else null end,
        'assigneeIds', coalesce(ta.assignee_ids, '{}'::uuid[]),
        'settlementFrozen', case when t.event_day is null then v_null_day_frozen else coalesce(t.event_day = any(v_frozen_days_arr), false) end,
        'settlementLocationLocked', (pa.task_id is not null),
        'customerName', labels.display_name
      )
      || case when vr.id is not null then jsonb_build_object('boothPurchase',
        jsonb_build_object(
          'id', vr.id, 'outcome', vr.outcome, 'note', vr.note,
          'amountMinor', vr.amount_minor, 'amountSource', vr.amount_source,
          'products', vr.products, 'memberProductKey', am.product_key,
          'pendingAllocation', vr.pending_n > 0,
          'memberPendingAllocation', am.quantity is null,
          'unallocatedAmountMinor', vr.pending_known,
          'unpricedProductCount', vr.pending_unknown
        ) || case when vr.has_booth_expense then jsonb_build_object('boothExpenseMinor', vr.amount_minor) else '{}'::jsonb end)
        else '{}'::jsonb end
      || case when ed.id is not null then jsonb_build_object('boothProductEdit', ed.fields) else '{}'::jsonb end
      as payload
    from active_tasks t
    left join latest_purchases p on p.task_id = t.id
    left join task_assignees ta on ta.task_id = t.id
    left join pending_arrivals pa on pa.task_id = t.id and pa.target_day = t.event_day
    left join active_members am on am.task_id = t.id
    left join visible_receipts vr on vr.id = am.receipt_id and (am.quantity is null or am.purchase_id = p.id)
    left join private.task_booth_effective_requests r on (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, t.source_request_id)
    left join labels on labels.customer_id = r.customer_id
    left join edits ed on ed.id = t.id
  )
  select
    coalesce(jsonb_agg(payload order by id), '[]'::jsonb),
    count(*)::integer,
    count(*) filter (where purchase_id is null)::integer,
    count(*) filter (where purchase_id is not null and purchase_amount_minor is null)::integer,
    coalesce(sum(purchase_amount_minor), 0),
    count(*) filter (where is_member_pending)::integer
  into v_tasks, v_task_count, v_remaining_base, v_pending_prices_base, v_known_base, v_pending_count
  from projected;

  select count(*)::integer into v_orphan_count
  from public.source_requests r
  left join public.event_booths orig_b on (orig_b.team_id, orig_b.event_id, orig_b.id) = (r.team_id, r.event_id, r.event_booth_id)
  left join public.event_maps orig_m on (orig_m.team_id, orig_m.event_id, orig_m.id) = (orig_b.team_id, orig_b.event_id, orig_b.event_map_id)
  where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    and (v_full or orig_m.event_day = any(v_allowed_days))
    and not exists (
      select 1 from public.booth_tasks t
      where (t.team_id, t.event_id, t.source_request_id) = (r.team_id, r.event_id, r.id)
    );
  v_remaining_base := v_remaining_base + v_orphan_count;

  select coalesce(sum((p->>'amountMinor')::numeric), 0), count(*) filter (where p->>'amountMinor' is null)
  into v_pending_known, v_pending_price
  from private.field_booth_purchase_receipts r
  cross join lateral jsonb_array_elements(r.products) p
  where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    and (v_full or r.event_day = any(v_allowed_days))
    and exists (
      select 1 from private.field_booth_purchase_members m
      where m.receipt_id = r.id and m.active and m.quantity is null and m.product_key = p->>'key'
    );

  select coalesce(sum(r.amount_minor), 0), count(*), count(*) filter (where r.amount_minor is null),
    coalesce(jsonb_agg(jsonb_build_object('receiptId', r.id, 'eventDay', r.event_day, 'amountMinor', r.amount_minor) order by r.id), '[]'::jsonb)
  into v_expense_known, v_expense_count, v_expense_unknown, v_expense_rows
  from private.field_booth_purchase_receipts r
  where r.has_booth_expense and (r.team_id, r.event_id) = (p_team_id, p_event_id)
    and (v_full or r.event_day = any(v_allowed_days))
    and (
      (r.has_booth_expense and r.expense_retained)
      or exists (select 1 from private.field_booth_purchase_members m where m.receipt_id = r.id and m.active)
      or exists (select 1 from private.field_booth_unallocated_items u where u.receipt_id = r.id and u.active)
    );

  select coalesce(sum(u.amount_minor), 0), count(*), count(*) filter (where u.amount_minor is null),
    coalesce(jsonb_agg(jsonb_build_object(
      'id', u.id, 'receiptId', u.receipt_id, 'eventDay', u.event_day, 'hallName', u.hall_name,
      'boothCode', u.booth_code, 'boothName', u.booth_name, 'itemName', u.product_key::jsonb->>0,
      'unitLabel', u.product_key::jsonb->>2, 'quantity', u.quantity, 'unitPriceMinor', u.unit_price_minor, 'amountMinor', u.amount_minor
    ) order by u.event_day, u.created_at, u.id), '[]'::jsonb)
  into v_unalloc_known, v_unalloc_count, v_unalloc_unknown, v_unalloc_rows
  from private.field_current_unallocated_items u
  where (u.team_id, u.event_id) = (p_team_id, p_event_id)
    and (v_full or u.event_day = any(v_allowed_days));

  v_base_total := case
    when v_full and v_final.id is not null then v_final.total_minor
    when v_task_count > 0 and v_remaining_base = 0 and v_pending_prices_base = 0 and v_known_base <= 9007199254740991 then v_known_base
  end;
  v_updated_known := v_known_base + v_pending_known + v_expense_known + v_unalloc_known;
  v_remaining := v_remaining_base - v_pending_count;
  v_unknowns := v_pending_prices_base + v_pending_price + v_expense_unknown + v_unalloc_unknown;

  return jsonb_build_object(
    'tasks', v_tasks,
    'revision', v_event.last_revision::text,
    'startsAt', v_event.starts_at,
    'canWrite', v_open,
    'canFinalize', v_open and v_can_manage,
    'finalized', v_final.id is not null,
    'settlementId', case when v_full then v_final.id end,
    'canManageEvent', v_can_manage,
    'frozenDays', v_frozen_json,
    'boothExpenses', v_expense_rows,
    'unallocatedItems', v_unalloc_rows,
    'knownTotalMinor', case when v_updated_known <= 9007199254740991 then v_updated_known end,
    'remainingCount', v_remaining,
    'pendingPriceCount', v_unknowns,
    'totalMinor', case
      when v_pending_count = 0 and v_expense_count = 0 and v_unalloc_count = 0 then to_jsonb(v_base_total)
      when v_remaining = 0 and v_unknowns = 0 and v_updated_known <= 9007199254740991 then to_jsonb(v_updated_known)
      else null::jsonb
    end
  );
end;
$$;

-- ============================================================================
-- 8. private.get_field_booth_deferrals (deferral-first set join)
-- ============================================================================

create or replace function private.get_field_booth_deferrals(p_team_id uuid, p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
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
    booth_locs as materialized (
      select distinct on (l.booth_group_id, l.event_day)
        l.booth_group_id, l.event_day, l.task_id, l.map_id, l.booth_code
      from private.field_task_locations l
      where exists (select 1 from booth_raw)
        and (l.team_id, l.event_id) = (p_team_id, p_event_id)
        and l.archived_at is null
        and l.booth_group_id in (select booth_id from booth_raw)
      order by l.booth_group_id, l.event_day, l.task_id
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
        false as legacy
      from booth_raw d
      left join booth_locs l on l.booth_group_id = d.booth_id and l.event_day is not distinct from d.event_day
      union all
      select d.team_id, d.event_id,
        case when exists (select 1 from public.field_booth_deferrals n where n.id = d.task_id)
          then md5('legacy-field-reminder/' || d.task_id::text)::uuid else d.task_id end as delivery_id,
        d.task_id, l.booth_group_id as booth_id, l.event_day, l.map_id, l.booth_code,
        d.recipient_id, d.due_at, d.lead_minutes, d.message_template, d.signing_note,
        d.audience_kind, d.audience_user_id, d.audience_venue_id, d.revision, d.resolution, d.resolved_at,
        true as legacy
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
          'taskId', d.task_id, 'deferralId', d.delivery_id, 'boothId', d.booth_id, 'eventDay', d.event_day, 'legacy', d.legacy,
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
          'taskId', d.task_id, 'deferralId', d.delivery_id, 'boothId', d.booth_id, 'eventDay', d.event_day, 'legacy', d.legacy,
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
$$;

-- ============================================================================
-- 9. Plan B: Transacted task deletion helpers, command & activity log passthrough
-- ============================================================================

create or replace function private.upsert_removed_unallocated_item(
  p_team_id uuid, p_event_id uuid, p_receipt_id uuid, p_product_key text,
  p_qty integer, p_unit_price bigint, p_amount bigint, p_fallback_unit_price bigint
) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_existing private.field_booth_unallocated_items%rowtype;
  v_new_qty integer;
  v_new_amount bigint;
  v_new_unit bigint;
  v_id uuid;
  v_was_active boolean := false;
begin
  select * into v_existing
  from private.field_booth_unallocated_items u
  where u.receipt_id = p_receipt_id and u.product_key = p_product_key
  for update;

  if found and v_existing.active then
    if (
      select x.action
      from private.field_booth_unallocated_reviews x
      where x.unallocated_id = v_existing.id
      order by x.revision desc
      limit 1
    ) = 'propose' then
      raise exception 'Resolve the pending unallocated item correction proposal before transferring more copies.' using errcode = '23514';
    end if;
    v_was_active := true;
    v_new_qty := v_existing.quantity + p_qty;
    v_new_amount := case
      when v_existing.amount_minor is not null and p_amount is not null then v_existing.amount_minor + p_amount
      else null
    end;
    v_new_unit := case
      when v_new_amount is not null and mod(v_new_amount, v_new_qty) = 0 then v_new_amount / v_new_qty
      when v_existing.unit_price_minor is not distinct from p_unit_price then v_existing.unit_price_minor
      else coalesce(p_fallback_unit_price, v_existing.unit_price_minor)
    end;
    update private.field_booth_unallocated_items
    set quantity = v_new_qty, unit_price_minor = v_new_unit, amount_minor = v_new_amount, active = true
    where id = v_existing.id
    returning id into v_id;
  elsif found then
    v_new_unit := case
      when p_amount is not null and mod(p_amount, p_qty) = 0 then p_amount / p_qty
      else coalesce(p_unit_price, p_fallback_unit_price)
    end;
    update private.field_booth_unallocated_items
    set quantity = p_qty, unit_price_minor = v_new_unit, amount_minor = p_amount, active = true
    where id = v_existing.id
    returning id into v_id;
  else
    v_new_unit := case
      when p_amount is not null and mod(p_amount, p_qty) = 0 then p_amount / p_qty
      else coalesce(p_unit_price, p_fallback_unit_price)
    end;
    insert into private.field_booth_unallocated_items(
      team_id, event_id, receipt_id, product_key, quantity, unit_price_minor, amount_minor, active
    ) values (
      p_team_id, p_event_id, p_receipt_id, p_product_key, p_qty, v_new_unit, p_amount, true
    ) returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id, 'wasActive', v_was_active);
end;
$$;
revoke all on function private.upsert_removed_unallocated_item(uuid, uuid, uuid, text, integer, bigint, bigint, bigint)
  from public, anon, authenticated, service_role;

create or replace function private.adjust_receipt_product_for_removal(
  p_receipt_id uuid, p_product_key text, p_delta_qty bigint, p_delta_amount bigint
) returns void
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_receipt private.field_booth_purchase_receipts%rowtype;
  v_new_products jsonb;
  v_new_total bigint;
begin
  select * into strict v_receipt
  from private.field_booth_purchase_receipts r
  where r.id = p_receipt_id
  for update;

  select coalesce(jsonb_agg(
    case when p->>'key' = p_product_key then
      jsonb_set(
        jsonb_set(p, '{quantity}', to_jsonb(calc.new_qty), true),
        '{amountMinor}', coalesce(to_jsonb(calc.new_amount), 'null'::jsonb), true
      )
    else p end order by ord
  ), '[]'::jsonb)
  into v_new_products
  from jsonb_array_elements(v_receipt.products) with ordinality as items(p, ord)
  cross join lateral (
    select greatest(0::bigint, coalesce((p->>'quantity')::bigint, 0) + coalesce(p_delta_qty, 0)) as new_qty
  ) q
  cross join lateral (
    select q.new_qty,
      case
        when q.new_qty = 0 then 0::bigint
        when p->>'amountMinor' is null or p_delta_amount is null then null::bigint
        else greatest(0::bigint, (p->>'amountMinor')::bigint + p_delta_amount)
      end as new_amount
  ) calc;

  if v_receipt.has_booth_expense then
    v_new_total := v_receipt.amount_minor;
  else
    select case
      when bool_and(coalesce((elem->>'quantity')::bigint, 0) = 0 or elem->>'amountMinor' is not null)
        then coalesce(sum(case when coalesce((elem->>'quantity')::bigint, 0) = 0 then 0::bigint else (elem->>'amountMinor')::bigint end), 0::bigint)
      else null::bigint
    end into v_new_total
    from jsonb_array_elements(v_new_products) elem;
  end if;

  update private.field_booth_purchase_receipts
  set products = v_new_products,
      amount_minor = v_new_total,
      revision = revision + 1
  where id = p_receipt_id;
end;
$$;
revoke all on function private.adjust_receipt_product_for_removal(uuid, text, bigint, bigint)
  from public, anon, authenticated, service_role;

create or replace function private.field_task_location_command(p_team_id uuid, p_event_id uuid, p_operation_id uuid, p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_previous public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_task public.booth_tasks%rowtype;
  v_before private.field_task_locations%rowtype;
  v_after private.field_task_locations%rowtype;
  v_target_day date;
  v_target_hall uuid;
  v_target_code text;
  v_mapped_code text;
  v_storage_code text;
  v_long_input boolean := false;
  v_explicit_day date;
  v_explicit_hall uuid;
  v_explicit_code text;
  v_target_joined_id uuid;
  v_explicit_booth public.event_booths%rowtype;
  v_explicit_joined_code text;
  v_canonical_joined text;
  v_second_booth public.event_booths%rowtype;
  v_target_map public.event_maps%rowtype;
  v_match record;
  v_item jsonb;
  v_product jsonb := p_command->'product';
  v_item_name text;
  v_booth_name text;
  v_expected_booth_name text;
  v_changed_booth_name boolean;
  v_info_url text;
  v_info_url_cleared boolean;
  v_previous_info_url text;
  v_request public.source_requests%rowtype;
  v_eff_req private.task_booth_effective_requests%rowtype;
  v_original_images jsonb;
  v_product_images boolean;
  v_current_images jsonb;
  v_images jsonb;
  v_image text;
  v_path text[];
  v_changes jsonb := '[]'::jsonb;
  v_change jsonb;
  v_revision bigint;
  v_response jsonb;
  v_count integer;
  v_reminder_change text;
  v_reminder_due timestamptz;
  v_reminder_fits boolean;
  -- Plan B transacted task deletion state
  v_allow_transacted boolean := false;
  v_purchase_handling text;
  v_active_member private.field_booth_purchase_members%rowtype;
  v_latest_purchase public.purchase_records%rowtype;
  v_confirmed_rec private.field_reconciliation_entries%rowtype;
  v_receipt private.field_booth_purchase_receipts%rowtype;
  v_prod jsonb;
  v_had_purchase boolean;
  v_removed_qty integer;
  v_removed_amount bigint;
  v_removed_status text;
  v_transferred_to_unallocated boolean;
  v_remaining_pending bigint;
  v_prod_qty bigint;
  v_prod_amount bigint;
  v_prod_unit_price bigint;
  v_other_alloc_qty bigint;
  v_other_alloc_amount bigint;
  v_existing_unalloc_qty bigint;
  v_existing_unalloc_amount bigint;
  v_released_qty bigint;
  v_released_amount bigint;
  v_released_unit_price bigint;
  v_eff_qty integer;
  v_eff_amount bigint;
  v_eff_unit_price bigint;
  v_ref_price bigint;
  v_unit_label text;
  v_product_key text;
  v_receipt_id uuid;
  v_unalloc_res jsonb;
  v_unalloc_deltas jsonb := '[]'::jsonb;
  v_delta jsonb;
  v_prev_unalloc_confirm private.field_booth_unallocated_reviews%rowtype;
  v_acc_qty integer;
  v_acc_amount bigint;
  v_acc_unit bigint;
  v_has_other_receipt_members boolean;
  v_expense_amount bigint;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('relocate', 'remove', 'images', 'edit')
    or jsonb_typeof(p_command->'items') is distinct from 'array' or octet_length(p_command::text) > 32768 then
    raise exception 'Invalid task correction.' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_command->'items');
  if v_count not between 1 and 100 or (select count(distinct item->>'taskId') from jsonb_array_elements(p_command->'items') item) <> v_count
    or (p_command ?& array['requestImages', 'productImages'])
    or (v_type <> 'remove' and p_command ?| array['allowTransacted', 'purchaseHandling'])
    or (v_type <> 'edit' and p_command ?| array['product', 'targetJoinedBoothId', 'boothName', 'expectedBoothName', 'boothInfoUrl'])
    or (v_type = 'edit' and (v_count <> 1
      or (p_command - array['type', 'items', 'product', 'productImages', 'targetDay', 'boothCode', 'targetBoothId',
        'targetJoinedBoothId', 'boothName', 'expectedBoothName', 'boothInfoUrl']) <> '{}'::jsonb
      or not (p_command ?| array['product', 'productImages', 'targetDay', 'boothCode', 'targetBoothId', 'boothName', 'boothInfoUrl'])
      or (p_command ? 'targetJoinedBoothId' and not (p_command ? 'targetBoothId'))
      or (p_command ? 'boothName') <> (p_command ? 'expectedBoothName')))
    or (v_type = 'remove' and (p_command - array['type', 'items', 'allowTransacted', 'purchaseHandling']) <> '{}'::jsonb)
    or (v_type = 'images' and (not (p_command ?| array['requestImages', 'productImages']) or p_command ?| array['targetDay', 'boothCode', 'targetBoothId']))
    or (v_type = 'relocate' and not (p_command ?| array['targetDay', 'boothCode', 'targetBoothId', 'requestImages', 'productImages'])) then
    raise exception 'Choose tasks and specify a valid correction.' using errcode = '22023';
  end if;
  if v_type = 'remove' then
    if (p_command ? 'allowTransacted' and jsonb_typeof(p_command->'allowTransacted') is distinct from 'boolean')
      or (p_command ? 'purchaseHandling' and (jsonb_typeof(p_command->'purchaseHandling') is distinct from 'string'
        or p_command->>'purchaseHandling' not in ('void', 'to_unallocated'))) then
      raise exception 'Invalid transacted task removal options.' using errcode = '22023';
    end if;
    v_allow_transacted := coalesce((p_command->>'allowTransacted')::boolean, false);
    v_purchase_handling := p_command->>'purchaseHandling';
    if (v_allow_transacted and v_purchase_handling is null)
      or (not v_allow_transacted and p_command ? 'purchaseHandling') then
      raise exception 'Provide both allowTransacted and purchaseHandling together.' using errcode = '22023';
    end if;
  end if;
  if v_type = 'edit' then
    if (p_command ? 'product' and (jsonb_typeof(v_product) is distinct from 'object' or v_product = '{}'::jsonb
        or (v_product - array['itemName', 'quantityRequested', 'referenceUnitPriceMinor', 'maxUnitPriceMinor']) <> '{}'::jsonb))
      or (p_command ? 'targetBoothId' and jsonb_typeof(p_command->'targetBoothId') is distinct from 'string')
      or (p_command ? 'targetJoinedBoothId' and jsonb_typeof(p_command->'targetJoinedBoothId') is distinct from 'string') then
      raise exception 'Choose a map booth or provide valid product fields.' using errcode = '22023';
    end if;
    if p_command ? 'boothName' then
      v_booth_name := private.demand_text(p_command->'boothName', 1, 200, 'booth circle name');
      if private.task_entry_customer_name(v_booth_name) = '' then
        raise exception 'Enter a booth circle name.' using errcode = '22023';
      end if;
      if p_command->'expectedBoothName' <> 'null'::jsonb then
        v_expected_booth_name := private.demand_text(p_command->'expectedBoothName', 1, 200, 'expected booth circle name');
      end if;
    end if;
    if p_command ? 'boothInfoUrl' then
      v_info_url := private.parse_booth_info_url_patch(p_command->'boothInfoUrl');
      v_info_url_cleared := v_info_url is null;
    end if;
  end if;
  if p_command ? 'targetDay' then
    if jsonb_typeof(p_command->'targetDay') not in ('string', 'null')
      or (p_command->>'targetDay' is not null and p_command->>'targetDay' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Choose an activity day.' using errcode = '22023';
    end if;
    v_explicit_day := (p_command->>'targetDay')::date;
  end if;
  if p_command ? 'boothCode' then
    v_explicit_code := private.normalize_field_booth_text(private.demand_text(p_command->'boothCode', 1, 97, 'booth code'));
    v_long_input := length(p_command->>'boothCode') > 80;
    if v_explicit_code = '' or v_explicit_code ~ '[[:cntrl:]]' then
      raise exception 'Enter a booth code.' using errcode = '22023';
    end if;
  end if;
  if p_command ?| array['requestImages', 'productImages'] then
    v_images := coalesce(p_command->'productImages', p_command->'requestImages');
    if v_count <> 1 or jsonb_typeof(v_images) is distinct from 'array' then
      raise exception 'Edit images for one task at a time.' using errcode = '22023';
    end if;
    if jsonb_array_length(v_images) > 10 or exists (select 1 from jsonb_array_elements(v_images) i where jsonb_typeof(i) <> 'string')
      or (select count(distinct value) from jsonb_array_elements_text(v_images)) <> jsonb_array_length(v_images) then
      raise exception 'Up to ten distinct task images are supported.' using errcode = '22023';
    end if;
  end if;
  if not private.has_full_event_access(p_team_id, p_event_id, v_actor) and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;
  perform private.lock_member_scope(p_team_id, p_event_id, array[v_actor]);
  if not private.has_full_event_access(p_team_id, p_event_id, v_actor) and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;

  if v_type = 'edit' and not private.can_manage_event(p_team_id, p_event_id) then
    raise exception 'An activity manager is required.' using errcode = '42501';
  end if;

  v_command_type := 'field_task_' || v_type;
  v_hash := encode(sha256(convert_to(p_command::text, 'UTF8')), 'hex');
  select * into v_previous from public.operation_receipts r where (r.team_id, r.event_id, r.op_id) = (p_team_id, p_event_id, p_operation_id);
  if found then
    if (v_previous.actor_id, v_previous.command_type, v_previous.payload_hash) is distinct from (v_actor, v_command_type, v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode = '23505';
    end if;
    return v_previous.response;
  end if;
  select * into strict v_event from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id);
  if v_event.status in ('closed', 'archived') or exists(select 1 from public.settlement_versions s where (s.team_id, s.event_id) = (p_team_id, p_event_id) and s.status = 'finalized') then
    raise exception 'The activity has already closed or settled.' using errcode = '23514';
  end if;
  if p_command ? 'targetDay' then
    if (v_explicit_day is not null and not exists(select 1 from public.event_days d where (d.team_id, d.event_id, d.day) = (p_team_id, p_event_id, v_explicit_day)))
      or (v_explicit_day is null and exists(select 1 from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id))) then
      raise exception 'Choose an existing activity day.' using errcode = '22023';
    end if;
  end if;
  if p_command ? 'targetBoothId' then
    v_explicit_joined_code := case when p_command ? 'targetJoinedBoothId' then v_explicit_code end;
    select m.event_day, m.hall_id, b.normalized_booth_code into v_explicit_day, v_explicit_hall, v_explicit_code
    from public.event_booths b join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
    where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, (p_command->>'targetBoothId')::uuid)
      and (not (p_command ? 'targetDay') or m.event_day is not distinct from v_explicit_day)
      and (v_type <> 'edit' or private.task_entry_current_booth(b, m))
      and (not (p_command ? 'boothCode') or p_command ? 'targetJoinedBoothId'
        or b.normalized_booth_code = coalesce(private.demand_booth_code(v_explicit_code, m.numbering_rules),
          private.match_map_single_code(p_team_id, p_event_id, m.id, m.numbering_rules, v_explicit_code), v_explicit_code));
    if not found or not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_explicit_day) then
      raise exception 'The selected map booth is unavailable.' using errcode = '42501';
    end if;
    if p_command ? 'targetJoinedBoothId' then
      select b.* into strict v_explicit_booth from public.event_booths b
        where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, (p_command->>'targetBoothId')::uuid);
      select b.* into v_second_booth from public.event_booths b
        where (b.team_id, b.event_id, b.event_map_id, b.id) = (p_team_id, p_event_id, v_explicit_booth.event_map_id, (p_command->>'targetJoinedBoothId')::uuid);
      select * into strict v_target_map from public.event_maps m
        where (m.team_id, m.event_id, m.id) = (p_team_id, p_event_id, v_explicit_booth.event_map_id);
      v_canonical_joined := private.joined_booth_code(v_explicit_booth.normalized_booth_code, v_explicit_booth.unit_suffix,
        v_second_booth.normalized_booth_code, v_second_booth.unit_suffix);
      if v_second_booth.id is null or (v_explicit_joined_code is not null
        and v_explicit_joined_code is distinct from v_canonical_joined and not exists (
          select 1 from private.match_map_joined_booth(p_team_id, p_event_id, v_target_map.id, v_target_map.numbering_rules, v_explicit_joined_code) m
          where (m.booth_a_id, m.booth_b_id) = (v_explicit_booth.id, v_second_booth.id))) then
        raise exception 'Select the two halves of the same booth.' using errcode = '22023';
      end if;
      v_explicit_code := v_canonical_joined;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(p_command->'items') order by value->>'taskId' loop
    if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or jsonb_typeof(v_item->'version') is distinct from 'string' or coalesce(v_item->>'version', '') !~ '^[1-9][0-9]{0,18}$' then
      raise exception 'A task and its current version are required.' using errcode = '22023';
    end if;
    select * into v_task from public.booth_tasks t where (t.team_id, t.event_id, t.id) = (p_team_id, p_event_id, (v_item->>'taskId')::uuid);
    select * into v_before from private.field_task_locations l where (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, v_task.id);
    if not found or not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_before.event_day) then
      raise exception 'The activity task is unavailable.' using errcode = '42501';
    end if;
    if v_task.archived_at is not null or v_task.version::text is distinct from v_item->>'version' then
      raise exception 'The task changed. Refresh before retrying.' using errcode = 'PT409';
    end if;
    v_target_day := v_before.event_day;
    v_target_hall := v_before.hall_id;
    v_target_code := v_before.booth_code;
    if p_command ?| array['targetDay', 'targetBoothId'] then v_target_day := v_explicit_day; end if;
    if p_command ? 'targetBoothId' then v_target_hall := v_explicit_hall; end if;
    if p_command ?| array['boothCode', 'targetBoothId'] then v_target_code := v_explicit_code; end if;
    if not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_target_day) then
      raise exception 'The destination activity day is unavailable.' using errcode = '42501';
    end if;
    if v_type = 'edit' and (not private.task_entry_day_open(p_team_id, p_event_id, v_before.event_day)
      or not private.task_entry_day_open(p_team_id, p_event_id, v_target_day)) then
      raise exception 'This activity day no longer accepts task edits.' using errcode = '23514';
    end if;
    v_target_joined_id := v_task.field_joined_booth_id;
    if p_command ?| array['targetDay', 'boothCode', 'targetBoothId'] then
      v_target_joined_id := null;
      if p_command ? 'targetJoinedBoothId' then
        v_target_joined_id := private.ensure_task_joined_booth(v_explicit_booth, (p_command->>'targetJoinedBoothId')::uuid);
      elsif not (p_command ? 'targetBoothId') and (p_command ? 'boothCode' or v_before.joined_booth_id is not null) then
        select m.* into v_target_map from public.event_maps m
          where (m.team_id, m.event_id, m.hall_id) = (p_team_id, p_event_id, v_target_hall)
            and m.event_day is not distinct from v_target_day;
        if not (p_command ? 'boothCode') or private.is_joined_booth_label(v_target_code) then
          v_target_joined_id := private.resolve_task_joined_booth(p_team_id, p_event_id, v_target_day, v_target_hall, v_target_code);
          select resolved.booth_number into strict v_target_code
            from private.field_location_booth(p_team_id, p_event_id, v_target_map.id, v_target_joined_id) resolved;
        elsif v_target_map.id is not null then
          select * into v_match from private.match_map_joined_booth(p_team_id, p_event_id, v_target_map.id, v_target_map.numbering_rules, v_target_code);
          if found then
            select * into strict v_explicit_booth from public.event_booths b
              where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_match.booth_a_id);
            v_target_joined_id := private.ensure_task_joined_booth(v_explicit_booth, v_match.booth_b_id);
            v_target_code := v_match.joined_code;
          else
            select b.normalized_booth_code into v_mapped_code from public.event_booths b
              where (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, v_target_map.id)
                and b.normalized_booth_code = coalesce(private.demand_booth_code(v_target_code, v_target_map.numbering_rules),
                  private.match_map_single_code(p_team_id, p_event_id, v_target_map.id, v_target_map.numbering_rules, v_target_code))
                and private.task_entry_current_booth(b, v_target_map);
            if found then v_target_code := v_mapped_code; end if;
          end if;
        end if;
      end if;
    end if;
    if v_long_input and (v_target_joined_id is null or (p_command->>'boothCode') is distinct from v_target_code) then
      raise exception 'Only a mapped joined booth can have a display label longer than 80 characters.' using errcode = '22023';
    end if;
    v_change := jsonb_build_object('entity', 'booth_task', 'entityId', v_task.id, 'taskId', v_task.id,
      'action', case when v_type = 'remove' then 'archive' else 'upsert' end,
      'eventDay', v_before.event_day, 'fromEventDay', v_before.event_day, 'toEventDay', v_target_day,
      'fromBoothCode', v_before.booth_code, 'toBoothCode', v_target_code, 'taskVersion', (v_task.version + 1)::text);

    if v_type = 'remove' then
      -- Settlement freeze & pending-arrival locks always override allowTransacted.
      if private.field_settlement_day_frozen(p_team_id, p_event_id, v_before.event_day)
        or private.field_settlement_pending_arrival(p_team_id, p_event_id, v_task.id, v_before.event_day) then
        raise exception 'This activity day has an immutable settlement. Submit a formal correction.' using errcode = '23514';
      end if;
      select * into strict v_request from public.source_requests r
        where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
      select * into strict v_eff_req from private.task_booth_effective_requests r
        where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
      v_change := v_change || jsonb_build_object('taskLabel', v_eff_req.item_name);

      v_active_member := null;
      select m.* into v_active_member
      from private.field_booth_purchase_members m
      where m.task_id = v_task.id and m.active
      for update;

      v_receipt := null;
      if v_active_member.receipt_id is not null then
        select * into strict v_receipt
        from private.field_booth_purchase_receipts r
        where r.id = v_active_member.receipt_id
        for update;
        if not private.can_operate_event_day(p_team_id, p_event_id, v_actor, v_receipt.event_day) then
          raise exception 'The activity day of the purchase receipt is unavailable.' using errcode = '42501';
        end if;
        if private.field_settlement_day_frozen(p_team_id, p_event_id, v_receipt.event_day)
          or private.field_settlement_pending_arrival(p_team_id, p_event_id, v_task.id, v_receipt.event_day) then
          raise exception 'This activity day has an immutable settlement. Submit a formal correction.' using errcode = '23514';
        end if;
      end if;

      v_latest_purchase := null;
      select p.* into v_latest_purchase
      from public.purchase_records p
      where (p.team_id, p.event_id, p.task_id) = (p_team_id, p_event_id, v_task.id)
        and not exists (
          select 1 from public.purchase_records nxt
          where (nxt.team_id, nxt.event_id, nxt.supersedes_record_id) = (p.team_id, p.event_id, p.id)
        );

      v_had_purchase := (v_active_member.receipt_id is not null)
        or (v_latest_purchase.id is not null)
        or (v_task.result_status <> 'not_recorded')
        or (v_task.execution_status = 'done');

      if v_had_purchase and not v_allow_transacted then
        raise exception 'Purchased or completed tasks require explicit confirmation before removal.' using errcode = '23514';
      end if;

      if v_had_purchase then
        v_removed_qty := null;
        v_removed_amount := null;
        v_removed_status := null;
        v_transferred_to_unallocated := false;
        v_confirmed_rec := null;
        if v_latest_purchase.id is not null then
          select x.* into v_confirmed_rec
          from private.field_reconciliation_entries x
          where (x.team_id, x.event_id, x.task_id, x.purchase_record_id) = (p_team_id, p_event_id, v_task.id, v_latest_purchase.id)
            and x.action = 'confirm'
          order by x.revision desc limit 1;
        end if;

        if v_active_member.receipt_id is not null and v_active_member.quantity is null then
          -- Pending shortage booth receipt member: settle before archiving so pending move guard stays intact for relocate/edit.
          update private.field_booth_purchase_members
          set active = false
          where receipt_id = v_receipt.id and task_id = v_task.id;

          select elem into v_prod
          from jsonb_array_elements(v_receipt.products) elem
          where elem->>'key' = v_active_member.product_key
          limit 1;

          select count(*) into v_remaining_pending
          from private.field_booth_purchase_members x
          where x.receipt_id = v_receipt.id and x.product_key = v_active_member.product_key
            and x.active and x.quantity is null;

          v_removed_status := coalesce(nullif(v_task.result_status, 'not_recorded'), v_receipt.outcome, 'done');

          if v_remaining_pending > 0 then
            update private.field_booth_purchase_receipts set revision = revision + 1 where id = v_receipt.id;
          else
            v_prod_qty := coalesce((v_prod->>'quantity')::bigint, 0);
            v_prod_amount := (v_prod->>'amountMinor')::bigint;
            v_prod_unit_price := (v_prod->>'actualUnitPriceMinor')::bigint;
            select coalesce(sum(x.quantity), 0),
              case when bool_and(x.quantity = 0 or pr.amount_minor is not null)
                then coalesce(sum(case when x.quantity = 0 then 0::bigint else pr.amount_minor end), 0::bigint)
                else null::bigint end
            into v_other_alloc_qty, v_other_alloc_amount
            from private.field_booth_purchase_members x
            left join public.purchase_records pr on pr.id = x.purchase_id
            where x.receipt_id = v_receipt.id and x.product_key = v_active_member.product_key
              and x.active and x.quantity is not null;
            select coalesce(u.quantity, 0), u.amount_minor into v_existing_unalloc_qty, v_existing_unalloc_amount
            from private.field_booth_unallocated_items u
            where u.receipt_id = v_receipt.id and u.product_key = v_active_member.product_key and u.active;
            v_released_qty := greatest(0::bigint, v_prod_qty - coalesce(v_other_alloc_qty, 0) - coalesce(v_existing_unalloc_qty, 0));
            if v_released_qty = 0 then
              v_released_amount := 0;
            elsif v_prod_amount is not null and coalesce(v_other_alloc_qty, 0) = 0 and coalesce(v_existing_unalloc_qty, 0) = 0 then
              v_released_amount := v_prod_amount;
            elsif v_prod_amount is not null
              and (coalesce(v_other_alloc_qty, 0) = 0 or v_other_alloc_amount is not null)
              and (coalesce(v_existing_unalloc_qty, 0) = 0 or v_existing_unalloc_amount is not null) then
              v_released_amount := greatest(0::bigint, v_prod_amount - coalesce(v_other_alloc_amount, 0) - coalesce(v_existing_unalloc_amount, 0));
            else
              v_released_amount := null;
            end if;
            v_released_unit_price := case
              when v_released_qty > 0 and v_released_amount is not null and mod(v_released_amount, v_released_qty) = 0
                then v_released_amount / v_released_qty
              else v_prod_unit_price
            end;
            if v_released_qty > 0 then
              v_removed_qty := v_released_qty::integer;
              v_removed_amount := v_released_amount;
            end if;
            if v_purchase_handling = 'to_unallocated' and v_released_qty > 0 then
              v_unalloc_res := private.upsert_removed_unallocated_item(
                p_team_id, p_event_id, v_receipt.id, v_active_member.product_key,
                v_released_qty::integer, v_released_unit_price, v_released_amount, v_prod_unit_price
              );
              v_unalloc_deltas := v_unalloc_deltas || jsonb_build_array(jsonb_build_object(
                'id', v_unalloc_res->>'id', 'wasActive', (v_unalloc_res->>'wasActive')::boolean,
                'qty', v_released_qty, 'amount', v_released_amount, 'unit', v_released_unit_price));
              update private.field_booth_purchase_receipts set revision = revision + 1 where id = v_receipt.id;
              v_transferred_to_unallocated := true;
            else
              perform private.adjust_receipt_product_for_removal(
                v_receipt.id, v_active_member.product_key, -v_released_qty,
                case when v_released_amount is not null then -v_released_amount end
              );
            end if;
          end if;

        elsif v_active_member.receipt_id is not null
          and (v_latest_purchase.id is null or v_active_member.purchase_id = v_latest_purchase.id) then
          -- Allocated booth receipt member
          update private.field_booth_purchase_members
          set active = false
          where receipt_id = v_receipt.id and task_id = v_task.id;

          select elem into v_prod
          from jsonb_array_elements(v_receipt.products) elem
          where elem->>'key' = v_active_member.product_key
          limit 1;
          v_prod_unit_price := (v_prod->>'actualUnitPriceMinor')::bigint;

          v_eff_qty := coalesce(v_confirmed_rec.quantity, v_latest_purchase.quantity, v_active_member.quantity, 0);
          v_eff_amount := case
            when v_confirmed_rec.revision is not null then v_confirmed_rec.amount_minor
            when v_latest_purchase.id is not null then v_latest_purchase.amount_minor
            when v_eff_qty = 0 then 0::bigint
            else null::bigint
          end;
          v_eff_unit_price := case
            when v_confirmed_rec.revision is not null then v_confirmed_rec.unit_price_minor
            when v_latest_purchase.id is not null then v_latest_purchase.unit_price_minor
            else v_prod_unit_price
          end;
          v_removed_qty := v_eff_qty;
          v_removed_amount := v_eff_amount;
          v_removed_status := coalesce(
            v_confirmed_rec.result_status,
            v_latest_purchase.result_status,
            nullif(v_task.result_status, 'not_recorded'),
            case when v_eff_qty = 0 then 'unavailable' else 'purchased' end
          );

          if v_purchase_handling = 'to_unallocated' and v_eff_qty > 0 then
            v_unalloc_res := private.upsert_removed_unallocated_item(
              p_team_id, p_event_id, v_receipt.id, v_active_member.product_key,
              v_eff_qty, v_eff_unit_price, v_eff_amount, v_prod_unit_price
            );
            v_unalloc_deltas := v_unalloc_deltas || jsonb_build_array(jsonb_build_object(
              'id', v_unalloc_res->>'id', 'wasActive', (v_unalloc_res->>'wasActive')::boolean,
              'qty', v_eff_qty, 'amount', v_eff_amount, 'unit', v_eff_unit_price));
            if v_eff_qty <> coalesce(v_active_member.quantity, 0)
              or (v_latest_purchase.id is not null and v_eff_amount is distinct from v_latest_purchase.amount_minor) then
              perform private.adjust_receipt_product_for_removal(
                v_receipt.id, v_active_member.product_key,
                (v_eff_qty - coalesce(v_active_member.quantity, 0))::bigint,
                case when v_eff_amount is not null and v_latest_purchase.amount_minor is not null
                  then v_eff_amount - v_latest_purchase.amount_minor end
              );
            else
              update private.field_booth_purchase_receipts set revision = revision + 1 where id = v_receipt.id;
            end if;
            v_transferred_to_unallocated := true;
          else
            if coalesce(v_active_member.quantity, 0) > 0 then
              perform private.adjust_receipt_product_for_removal(
                v_receipt.id, v_active_member.product_key,
                -v_active_member.quantity::bigint,
                case when coalesce(v_latest_purchase.amount_minor, v_eff_amount) is not null
                  then -coalesce(v_latest_purchase.amount_minor, v_eff_amount) end
              );
            else
              update private.field_booth_purchase_receipts set revision = revision + 1 where id = v_receipt.id;
            end if;
          end if;

        elsif v_latest_purchase.id is not null then
          -- Legacy standalone purchase record (or member superseded by a direct purchase record)
          if v_active_member.receipt_id is not null then
            update private.field_booth_purchase_members
            set active = false
            where receipt_id = v_active_member.receipt_id and task_id = v_task.id;
          end if;
          v_eff_qty := coalesce(v_confirmed_rec.quantity, v_latest_purchase.quantity, 0);
          v_eff_amount := case when v_confirmed_rec.revision is not null then v_confirmed_rec.amount_minor else v_latest_purchase.amount_minor end;
          v_eff_unit_price := case when v_confirmed_rec.revision is not null then v_confirmed_rec.unit_price_minor else v_latest_purchase.unit_price_minor end;
          v_removed_qty := v_eff_qty;
          v_removed_amount := v_eff_amount;
          v_removed_status := coalesce(
            v_confirmed_rec.result_status,
            v_latest_purchase.result_status,
            nullif(v_task.result_status, 'not_recorded'),
            'done'
          );

          if v_purchase_handling = 'to_unallocated' and v_eff_qty > 0 and v_removed_status in ('purchased', 'partial', 'over') then
            v_ref_price := case
              when v_eff_req.has_reference_price then v_eff_req.reference_unit_price_minor
              when v_request.customer_demand_id is null then v_eff_req.max_unit_price_minor
              else null
            end;
            v_unit_label := coalesce(v_request.unit_label, '件');
            v_product_key := jsonb_build_array(v_eff_req.item_name, v_ref_price, v_unit_label)::text;
            insert into private.field_booth_purchase_receipts(
              team_id, event_id, event_day, booth_group_id, hall_id, booth_code,
              actor_id, created_at, outcome, amount_minor, amount_source, note,
              products, image_paths, revision, has_booth_expense
            ) values (
              p_team_id, p_event_id, v_before.event_day, v_before.booth_group_id, v_before.hall_id, v_before.booth_code,
              coalesce(v_latest_purchase.recorded_by, v_actor), coalesce(v_latest_purchase.recorded_at, clock_timestamp()),
              case when v_removed_status = 'partial' then 'partial' else 'purchased' end,
              v_eff_amount,
              case when v_eff_unit_price is not null or v_eff_amount is null then 'products' else 'manual' end,
              coalesce(v_confirmed_rec.note, v_latest_purchase.note, ''),
              jsonb_build_array(jsonb_build_object(
                'key', v_product_key,
                'quantity', v_eff_qty,
                'amountMinor', v_eff_amount,
                'referenceUnitPriceMinor', v_ref_price,
                'actualUnitPriceMinor', v_eff_unit_price
              )),
              '{}'::text[], 1, false
            ) returning id into v_receipt_id;

            insert into private.field_booth_unallocated_items(
              team_id, event_id, receipt_id, product_key, quantity, unit_price_minor, amount_minor, active
            ) values (
              p_team_id, p_event_id, v_receipt_id, v_product_key, v_eff_qty, v_eff_unit_price, v_eff_amount, true
            );
            v_transferred_to_unallocated := true;
          end if;

        else
          -- Marked done or recorded result without any purchase record / receipt member
          v_removed_status := coalesce(nullif(v_task.result_status, 'not_recorded'), 'done');
        end if;

        if v_active_member.receipt_id is not null and v_receipt.has_booth_expense then
          select exists (
            select 1 from private.field_booth_purchase_members x
            where x.receipt_id = v_receipt.id and x.active
          ) into v_has_other_receipt_members;
          if not v_has_other_receipt_members then
            select coalesce(
              (select x.amount_minor from private.field_booth_expense_reviews x
               where x.receipt_id = v_receipt.id and x.action = 'confirm'
               order by x.revision desc limit 1),
              v_receipt.amount_minor
            ) into v_expense_amount;
            if v_purchase_handling = 'to_unallocated' then
              update private.field_booth_purchase_receipts
              set expense_retained = true, revision = revision + 1
              where id = v_receipt.id;
            end if;
            if v_expense_amount is not null then
              v_removed_amount := case
                when coalesce(v_removed_qty, 0) = 0 then v_expense_amount
                else coalesce(v_removed_amount, 0) + v_expense_amount
              end;
            end if;
          end if;
        end if;

        v_change := v_change || jsonb_build_object(
          'hadPurchase', true,
          'purchaseHandling', v_purchase_handling,
          'removedQuantity', v_removed_qty,
          'removedAmountMinor', v_removed_amount,
          'removedResultStatus', v_removed_status,
          'transferredToUnallocated', v_transferred_to_unallocated
        );
      end if;
    end if;

    if v_product is not null then
      v_item_name := private.edit_field_task_product(v_task, v_before.event_day, v_product);
      v_change := v_change || jsonb_build_object('taskLabel', v_item_name,
        'changedFields', (select jsonb_agg(key order by key) from jsonb_object_keys(v_product) key));
    end if;
    if v_images is not null then
      select * into strict v_request from public.source_requests r
        where (r.team_id, r.event_id, r.id) = (p_team_id, p_event_id, v_task.source_request_id);
      v_product_images := p_command ? 'productImages' or v_request.customer_demand_id is not null;
      if v_product_images then
        select coalesce(jsonb_agg(coalesce(nullif(i->>'path', ''), nullif(i->>'url', ''))), '[]'::jsonb) into v_current_images
          from jsonb_array_elements(private.task_product_images(v_task, v_request)) i;
        begin
          perform private.validate_task_product_images(v_images, v_task, v_request, v_actor);
        exception when foreign_key_violation then
          raise exception 'The product image is unavailable.' using errcode = '42501';
        end;
      else
        if v_before.event_day is distinct from private.event_booth_day(p_team_id, p_event_id, v_task.event_booth_id)
          or not private.can_operate_event_day(p_team_id, p_event_id, v_actor,
            private.event_booth_day(p_team_id, p_event_id, v_task.event_booth_id))
          or exists(select 1 from jsonb_array_elements_text(v_task.field_product_images) i(value) where v_images ? i.value) then
          raise exception 'Edit the catalog at the original activity booth.' using errcode = '42501';
        end if;
        v_original_images := v_request.request_images;
        for v_image in select value from jsonb_array_elements_text(v_images) loop
          if coalesce(v_task.field_request_images ? v_image, false) then
            continue;
          elsif v_image like 'https://%' then
            perform private.demand_link(to_jsonb(v_image));
          else
            v_path := private.field_demand_image_path(v_image);
            if v_path is null or (v_path[1], v_path[2], v_path[3]) is distinct from (p_team_id::text, p_event_id::text, v_task.id::text)
              or v_path[4] <> v_actor::text
              or not exists(select 1 from private.media_storage_objects o
                where o.bucket_id = 'stallrun-demand-images' and o.name = v_image
                  and o.owner_id = v_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker, false)) then
              raise exception 'The demand image is unavailable.' using errcode = '42501';
            end if;
          end if;
        end loop;
        v_current_images := coalesce(v_task.field_request_images, v_original_images);
      end if;
      v_change := v_change || jsonb_build_object('beforeImageCount', jsonb_array_length(v_current_images),
        'afterImageCount', jsonb_array_length(v_images));
    end if;
    v_storage_code := v_target_code;
    if v_target_joined_id is not null and length(v_target_code) > 80 then
      select a.normalized_booth_code into strict v_storage_code
        from private.task_joined_booths j join public.event_booths a
          on (a.team_id, a.event_id, a.id) = (j.team_id, j.event_id, j.booth_a_id)
        where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_target_joined_id);
    end if;
    update public.booth_tasks t set
      field_location_day = case when p_command ?| array['targetDay', 'boothCode', 'targetBoothId'] then v_target_day else t.field_location_day end,
      field_location_code = case when p_command ?| array['targetDay', 'boothCode', 'targetBoothId'] then v_storage_code else t.field_location_code end,
      field_location_hall_id = case when p_command ?| array['targetDay', 'boothCode', 'targetBoothId'] then v_target_hall else t.field_location_hall_id end,
      field_joined_booth_id = v_target_joined_id,
      field_request_images = case when not v_product_images then coalesce(v_images, t.field_request_images) else t.field_request_images end,
      field_product_images = case when v_product_images then coalesce(v_images, t.field_product_images) else t.field_product_images end,
      archived_at = case when v_type = 'remove' then clock_timestamp() else null end,
      version = version + 1, updated_at = clock_timestamp()
    where t.id = v_task.id;
    select * into strict v_after from private.field_task_locations l where (l.team_id, l.event_id, l.task_id) = (p_team_id, p_event_id, v_task.id);
    if v_type = 'edit' and p_command ?| array['boothCode', 'targetBoothId', 'boothName', 'boothInfoUrl']
      and not exists(select 1 from public.event_booths b
        join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
        join public.halls h on (h.team_id, h.id) = (m.team_id, m.hall_id) and h.archived_at is null
        join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id) and v.archived_at is null
        where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_after.mapped_booth_id)
          and private.task_entry_current_booth(b, m)) then
      raise exception 'Choose a booth on the current activity map.' using errcode = '22023';
    end if;
    v_change := v_change || jsonb_build_object('toBoothCode', v_after.booth_code);
    if p_command ? 'boothName' then
      v_changed_booth_name := private.edit_field_task_booth_name(v_after, v_booth_name, v_expected_booth_name);
      if v_changed_booth_name then
        v_change := v_change || jsonb_build_object('changedFields',
          coalesce(v_change->'changedFields', '[]'::jsonb) || jsonb_build_array('boothName'));
      end if;
    end if;
    if p_command ? 'boothInfoUrl' then
      if v_after.joined_booth_id is null then
        select private.effective_booth_info_url(b.info_url, b.info_url_cleared, d.booth_url)
          into v_previous_info_url
          from public.event_booths b
          left join private.demand_booth_details d
            on (d.team_id, d.event_id, d.event_booth_id) = (b.team_id, b.event_id, b.id)
          where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_after.mapped_booth_id);
        update public.event_booths b
          set info_url = v_info_url, info_url_cleared = v_info_url_cleared
          where (b.team_id, b.event_id, b.id) = (p_team_id, p_event_id, v_after.mapped_booth_id)
            and (b.info_url, b.info_url_cleared) is distinct from (v_info_url, v_info_url_cleared);
      else
        select private.effective_booth_info_url(j.info_url, j.info_url_cleared, jd.booth_url)
          into v_previous_info_url
          from private.task_joined_booths j
          left join private.demand_joined_booth_details jd
            on (jd.team_id, jd.event_id, jd.joined_booth_id) = (j.team_id, j.event_id, j.id)
          where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_after.joined_booth_id);
        update private.task_joined_booths j
          set info_url = v_info_url, info_url_cleared = v_info_url_cleared
          where (j.team_id, j.event_id, j.id) = (p_team_id, p_event_id, v_after.joined_booth_id)
            and (j.info_url, j.info_url_cleared) is distinct from (v_info_url, v_info_url_cleared);
      end if;
      if v_info_url collate "C" is distinct from v_previous_info_url then
        v_change := v_change || jsonb_build_object('changedFields',
          coalesce(v_change->'changedFields', '[]'::jsonb) || jsonb_build_array('boothInfoUrl'));
      end if;
    end if;
    if v_type = 'edit' and (v_before.event_day, v_before.hall_id, v_before.booth_group_id) is distinct from
      (v_after.event_day, v_after.hall_id, v_after.booth_group_id) then
      v_change := v_change || jsonb_build_object('locationChanged', true);
    end if;
    v_reminder_change := null;
    if v_type = 'remove' then
      update public.field_deferrals d set removed_at = clock_timestamp(), updated_at = clock_timestamp(), revision = revision + 1
      where (d.team_id, d.event_id, d.task_id) = (p_team_id, p_event_id, v_task.id) and d.removed_at is null;
      if found then v_reminder_change := 'removed'; end if;
    elsif v_target_day is distinct from v_before.event_day then
      select ((d.due_at at time zone 'Asia/Tokyo') +
        (v_target_day - coalesce(v_before.event_day, (d.due_at at time zone 'Asia/Tokyo')::date)) * interval '1 day') at time zone 'Asia/Tokyo'
      into v_reminder_due from public.field_deferrals d
      where (d.team_id, d.event_id, d.task_id) = (p_team_id, p_event_id, v_task.id) and d.removed_at is null;
      if found then
        v_reminder_fits := private.field_deferral_time_allowed(v_event, v_target_day, v_reminder_due);
        update public.field_deferrals d set due_at = case when v_reminder_fits then v_reminder_due else d.due_at end,
          removed_at = case when not v_reminder_fits then clock_timestamp() end,
          updated_at = clock_timestamp(), revision = revision + 1
        where (d.team_id, d.event_id, d.task_id) = (p_team_id, p_event_id, v_task.id);
        v_reminder_change := case when v_reminder_fits then 'moved' else 'removed_outside_hours' end;
      end if;
    end if;
    if v_reminder_change is not null then v_change := v_change || jsonb_build_object('reminder', v_reminder_change); end if;
    v_changes := v_changes || jsonb_build_array(v_change);
  end loop;

  insert into public.event_changes(team_id, event_id, op_id, command_type, changes)
    values (p_team_id, p_event_id, p_operation_id, v_command_type, v_changes) returning revision into v_revision;

  -- If an already-confirmed unallocated item received additional transferred copies,
  -- append an updated confirmation review at the new revision so confirmed reads stay accurate.
  for v_delta in
    select jsonb_build_object(
      'id', (d->>'id')::uuid,
      'wasActive', bool_and((d->>'wasActive')::boolean),
      'qty', sum((d->>'qty')::integer),
      'amount', case when bool_and(d->'amount' <> 'null'::jsonb) then sum((d->>'amount')::bigint) end,
      'unit', min((d->>'unit')::bigint)
    )
    from jsonb_array_elements(v_unalloc_deltas) d
    group by (d->>'id')::uuid
  loop
    select x.* into v_prev_unalloc_confirm
    from private.field_booth_unallocated_reviews x
    where x.unallocated_id = (v_delta->>'id')::uuid and x.action = 'confirm'
    order by x.revision desc limit 1;
    if found then
      if (v_delta->>'wasActive')::boolean then
        v_acc_qty := (case when v_prev_unalloc_confirm.cancelled then 0 else v_prev_unalloc_confirm.quantity end)
          + (v_delta->>'qty')::integer;
        v_acc_amount := case
          when (v_prev_unalloc_confirm.cancelled or v_prev_unalloc_confirm.amount_minor is not null)
            and v_delta->'amount' <> 'null'::jsonb
          then (case when v_prev_unalloc_confirm.cancelled then 0::bigint else v_prev_unalloc_confirm.amount_minor end)
            + (v_delta->>'amount')::bigint
          else null::bigint
        end;
        v_acc_unit := case
          when v_acc_amount is not null and v_acc_qty > 0 and mod(v_acc_amount, v_acc_qty) = 0 then v_acc_amount / v_acc_qty
          else coalesce(v_prev_unalloc_confirm.unit_price_minor, (v_delta->>'unit')::bigint)
        end;
      else
        v_acc_qty := (v_delta->>'qty')::integer;
        v_acc_amount := case when v_delta->'amount' <> 'null'::jsonb then (v_delta->>'amount')::bigint end;
        v_acc_unit := case
          when v_acc_amount is not null and v_acc_qty > 0 and mod(v_acc_amount, v_acc_qty) = 0 then v_acc_amount / v_acc_qty
          else (v_delta->>'unit')::bigint
        end;
      end if;
      insert into private.field_booth_unallocated_reviews(
        unallocated_id, revision, action, quantity, unit_price_minor, amount_minor, cancelled, note, actor_id
      ) values (
        (v_delta->>'id')::uuid, v_revision, 'confirm', v_acc_qty, v_acc_unit, v_acc_amount,
        false, case when (v_delta->>'wasActive')::boolean then v_prev_unalloc_confirm.note else '' end, v_actor
      );
    end if;
  end loop;

  v_response := jsonb_build_object('revision', v_revision::text, 'updatedCount', v_count);
  insert into public.operation_receipts(team_id, event_id, op_id, actor_id, command_type, payload_hash, outcome, revision, response)
    values (p_team_id, p_event_id, p_operation_id, v_actor, v_command_type, v_hash, 'accepted', v_revision, v_response);
  return v_response;
end;
$$;

create or replace function private.list_field_task_activity(
  p_team_id uuid, p_event_id uuid, p_event_day date, p_kind text, p_before text, p_limit integer
) returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_full boolean := private.has_full_event_access(p_team_id, p_event_id, v_actor);
  v_days text[];
  v_before_at timestamptz;
  v_before_revision bigint;
  v_result jsonb;
begin
  if not v_full and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'The activity is unavailable.' using errcode = '42501';
  end if;
  if p_event_day is not null and not private.can_operate_event_day(p_team_id, p_event_id, v_actor, p_event_day) then
    raise exception 'The activity day is unavailable.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 100 or
      (p_kind is not null and p_kind not in ('created', 'assignment', 'purchase', 'mark', 'location', 'images', 'removed', 'comment', 'settlement')) then
    raise exception 'Invalid activity history filter.' using errcode = '22023';
  end if;
  select coalesce(array_agg(d.day::text), '{}'::text[]) into v_days
    from public.event_days d where (d.team_id, d.event_id) = (p_team_id, p_event_id)
      and private.can_operate_event_day(p_team_id, p_event_id, v_actor, d.day);
  if p_before is not null then
    if p_before !~ '^[0-9]{4}(-[0-9]{2}){2}T[0-9]{2}(:[0-9]{2}){2}[.][0-9]{6}Z[|][1-9][0-9]{0,18}$' then
      raise exception 'Invalid activity history cursor.' using errcode = '22023';
    end if;
    begin
      v_before_at := split_part(p_before, '|', 1)::timestamptz;
      v_before_revision := split_part(p_before, '|', 2)::bigint;
    exception when datetime_field_overflow or invalid_datetime_format or numeric_value_out_of_range then
      raise exception 'Invalid activity history cursor.' using errcode = '22023';
    end;
  end if;

  with page as materialized (
    select c.revision, c.command_type, c.created_at, kind.value,
      case when c.command_type in ('customer_portal_add', 'customer_portal_edit', 'customer_portal_remove')
        then '客户自主维护（' || coalesce(nullif(c.changes->0->>'customerName', ''), '客户') || '）'
        else coalesce(nullif(actor.display_name, ''), '成员') end as actor_name,
      coalesce(details.items, '[]'::jsonb) as items, details.item_count
    from public.event_changes c
    join public.operation_receipts receipt on (receipt.team_id, receipt.event_id, receipt.revision, receipt.op_id)
      = (c.team_id, c.event_id, c.revision, c.op_id) and receipt.outcome = 'accepted'
    left join public.team_members actor on (actor.team_id, actor.user_id) = (receipt.team_id, receipt.actor_id)
    cross join lateral (select private.field_task_activity_kind(c.command_type) value) kind
    left join lateral (
      select coalesce(jsonb_agg(item.safe order by item.position) filter (where item.position <= 12), '[]'::jsonb) items,
        count(*) item_count
      from (
        select row_number() over (order by j.position) position,
          jsonb_strip_nulls(jsonb_build_object(
            'taskId', case when location.task_id is not null and location.archived_at is null
              and (v_full or location.event_day::text = any(v_days)) then task.id end,
            'taskLabel', coalesce(j.item->>'taskLabel', case when j.item->>'entity' = 'field_settlement_version' then '当日账单'
              when v_full or location.event_day::text = dates.source_day then request.item_name end),
            'eventDay', case when scope.source_visible then dates.source_day end,
            'boothCode', case when scope.source_visible then coalesce(j.item->>'boothCode', j.item->>'fromBoothCode') end,
            'toEventDay', case when scope.destination_visible then dates.destination_day end,
            'toBoothCode', case when scope.destination_visible then j.item->>'toBoothCode' end,
            'resultStatus', case when kind.value = 'mark' then j.item->>'provisional'
              else coalesce(j.item->>'resultStatus', purchase.result_status) end,
            'markCleared', case when kind.value = 'mark' and j.item ? 'provisional' and j.item->>'provisional' is null then true end,
            'quantity', purchase.quantity,
            'assigneeCount', case when kind.value = 'assignment' and jsonb_typeof(j.item->'after'->'assigneeIds') = 'array'
              then jsonb_array_length(j.item->'after'->'assigneeIds') end,
            'imageCount', case when kind.value in ('images', 'location') and jsonb_typeof(j.item->'afterImageCount') = 'number'
              then j.item->'afterImageCount' end,
            'hadPurchase', case when c.command_type = 'field_task_remove' and jsonb_typeof(j.item->'hadPurchase') = 'boolean'
              then j.item->'hadPurchase' end,
            'purchaseHandling', case when c.command_type = 'field_task_remove' and jsonb_typeof(j.item->'purchaseHandling') = 'string'
              then j.item->'purchaseHandling' end,
            'removedQuantity', case when c.command_type = 'field_task_remove' and jsonb_typeof(j.item->'removedQuantity') = 'number'
              then j.item->'removedQuantity' end,
            'removedAmountMinor', case when c.command_type = 'field_task_remove' and jsonb_typeof(j.item->'removedAmountMinor') = 'number'
              then j.item->'removedAmountMinor' end,
            'removedResultStatus', case when c.command_type = 'field_task_remove' and jsonb_typeof(j.item->'removedResultStatus') = 'string'
              then j.item->'removedResultStatus' end,
            'transferredToUnallocated', case when c.command_type = 'field_task_remove' and jsonb_typeof(j.item->'transferredToUnallocated') = 'boolean'
              then j.item->'transferredToUnallocated' end
          )) safe
        from jsonb_array_elements(c.changes) with ordinality j(item, position)
        cross join lateral (select coalesce(j.item->>'taskId', case when j.item->>'entity' in ('booth_task', 'field_reconciliation')
          then j.item->>'entityId' end) id, receipt.response->>'purchaseId' purchase_id) raw
        cross join lateral (select case when raw.id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.id::uuid end id,
          case when raw.purchase_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then raw.purchase_id::uuid end purchase_id) task
        cross join lateral (select coalesce(j.item->>'eventDay', j.item->>'fromEventDay') source_day,
          j.item->>'toEventDay' destination_day) dates
        cross join lateral (select v_full or coalesce(dates.source_day = any(v_days), false) source_visible,
          kind.value in ('location', 'images', 'removed') and (j.item ? 'toBoothCode')
            and (v_full or coalesce(dates.destination_day = any(v_days), false)) destination_visible) scope
        left join private.field_task_locations location on (location.team_id, location.event_id, location.task_id) = (c.team_id, c.event_id, task.id)
        left join public.source_requests request on (request.team_id, request.event_id, request.id)
          = (location.team_id, location.event_id, location.source_request_id)
        left join public.purchase_records purchase on (purchase.team_id, purchase.event_id, purchase.task_id, purchase.id)
          = (c.team_id, c.event_id, task.id, task.purchase_id) and kind.value = 'purchase'
        where (task.id is not null and j.item->>'entity' in ('booth_task', 'field_reconciliation', 'task_comment')
          or c.command_type = 'field_formal_settlement_freeze' and j.item->>'entity' = 'field_settlement_version')
          and (scope.source_visible or scope.destination_visible)
          and (p_kind is distinct from 'images' or kind.value = 'images' or jsonb_typeof(j.item->'afterImageCount') = 'number')
          and (p_event_day is null or (scope.source_visible and dates.source_day = p_event_day::text)
            or (scope.destination_visible and dates.destination_day = p_event_day::text))
      ) item
    ) details on true
    where (c.team_id, c.event_id) = (p_team_id, p_event_id)
      and (p_before is null or (c.created_at, c.revision) < (v_before_at, v_before_revision))
      and kind.value is not null and (p_kind is null or p_kind = kind.value or (p_kind = 'images' and kind.value = 'location'))
      and (details.item_count > 0 or (v_full and p_event_day is null and c.command_type = 'field_finalize'))
    order by c.created_at desc, c.revision desc limit (p_limit + 1)
  ), output as (
    select page.*, row_number() over (order by created_at desc, revision desc) position from page
  )
  select jsonb_build_object('nextBefore', case when count(*) > p_limit then max(
    to_char(o.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || o.revision::text
  ) filter (where o.position = p_limit) end,
    'entries', coalesce(jsonb_agg(jsonb_build_object('revision', o.revision::text, 'command', o.command_type,
      'kind', o.value, 'occurredAt', o.created_at, 'actorName', o.actor_name, 'tasks', o.items, 'taskCount', o.item_count)
      order by o.position) filter (where o.position <= p_limit), '[]'::jsonb)) into v_result
  from output o;
  return v_result;
end;
$$;

-- ============================================================================
-- 10. Explicit least-privilege grants
-- ============================================================================

revoke all on function
  private.sync_event_booth_unit_fields(),
  private.event_user_day_scope(uuid, uuid, uuid),
  private.apply_activity_map_for_day_impl(uuid, uuid, uuid, uuid, integer, integer, uuid, date, boolean),
  private.replace_event_map(uuid, uuid, uuid, uuid, uuid, integer, uuid),
  public.media_authorize_reads(text, text[]),
  private.task_entry_catalog(uuid, uuid),
  private.list_demand_tasks_before_order_notes(uuid, uuid, uuid),
  private.list_demand_tasks(uuid, uuid, uuid),
  private.record_field_booth_purchase_base(uuid, uuid, uuid, uuid, uuid, jsonb),
  private.field_product_edit_receipt(uuid, uuid, uuid, date),
  private.field_booth_expense_review(uuid, uuid, uuid, jsonb),
  private.field_booth_unallocated_review(uuid, uuid, uuid, jsonb),
  private.field_reconciliation_report(uuid, uuid, date),
  private.field_snapshot(uuid, uuid),
  private.field_edits_snapshot(uuid, uuid),
  private.get_field_booth_deferrals(uuid, uuid),
  private.upsert_removed_unallocated_item(uuid, uuid, uuid, text, integer, bigint, bigint, bigint),
  private.adjust_receipt_product_for_removal(uuid, text, bigint, bigint),
  private.field_task_location_command(uuid, uuid, uuid, jsonb),
  private.list_field_task_activity(uuid, uuid, date, text, text, integer)
  from public, anon, authenticated, service_role;

grant execute on function
  private.replace_event_map(uuid, uuid, uuid, uuid, uuid, integer, uuid),
  public.media_authorize_reads(text, text[]),
  private.task_entry_catalog(uuid, uuid),
  private.list_demand_tasks_before_order_notes(uuid, uuid, uuid),
  private.list_demand_tasks(uuid, uuid, uuid),
  private.field_reconciliation_report(uuid, uuid, date),
  private.field_snapshot(uuid, uuid),
  private.field_edits_snapshot(uuid, uuid),
  private.get_field_booth_deferrals(uuid, uuid),
  private.field_task_location_command(uuid, uuid, uuid, jsonb),
  private.list_field_task_activity(uuid, uuid, date, text, text, integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;
