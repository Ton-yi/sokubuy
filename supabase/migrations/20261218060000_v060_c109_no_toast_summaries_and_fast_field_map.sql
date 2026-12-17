begin;
set local lock_timeout = '5s';

-- Keep the large file out of function arguments, even when its summary is present.
-- Missing metadata on older revisions is resolved lazily by the version key.
create function private.map_draft_summary_json(
  p_draft_id uuid, p_team_id uuid, p_event_id uuid, p_revision integer,
  p_file_summary jsonb, p_cell_count integer, p_booth_count integer, p_location jsonb,
  p_image_hash text, p_image_path text, p_saved_at timestamptz, p_saved_by uuid,
  p_owner_id uuid, p_created_at timestamptz, p_source_template_id uuid,
  p_source_template_revision integer, p_source_applied_at timestamptz, p_venue_id uuid, p_hall_id uuid
)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', p_draft_id,
    'team_id', p_team_id,
    'event_id', p_event_id,
    'revision', p_revision,
    'file', coalesce(p_file_summary, (
      select s.file_summary
      from private.map_draft_versions fv
      cross join lateral private.compute_map_draft_summary(fv.file) s
      where (fv.team_id, fv.draft_id, fv.revision) = (p_team_id, p_draft_id, p_revision)
    )),
    'cell_count', coalesce(p_cell_count, 0),
    'booth_count', coalesce(p_booth_count, 0),
    'location', p_location,
    'image_hash', p_image_hash,
    'image_path', p_image_path,
    'saved_at', p_saved_at,
    'saved_by', p_saved_by,
    'created_by', p_owner_id,
    'created_at', p_created_at,
    'source_template_id', p_source_template_id,
    'source_template_revision', p_source_template_revision,
    'source_applied_at', p_source_applied_at,
    'venue_id', p_venue_id,
    'hall_id', p_hall_id
  );
$$;
revoke all on function private.map_draft_summary_json(
  uuid, uuid, uuid, integer, jsonb, integer, integer, jsonb, text, text, timestamptz, uuid,
  uuid, timestamptz, uuid, integer, timestamptz, uuid, uuid
) from public, anon, authenticated, service_role;

create or replace function private.list_applied_activity_map_template_summaries(p_team_id uuid, p_event_id uuid)
returns table(event_day date, hall_id uuid, published boolean, template jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id, p_event_id, 'read') then
    raise exception 'The applied activity templates are unavailable.' using errcode = '42501';
  end if;
  return query
    select e.event_day, e.hall_id, e.published, private.map_draft_summary_json(
      v.draft_id, v.team_id, d.event_id, v.revision, v.file_summary, v.cell_count, v.booth_count,
      v.location, v.image_hash, v.image_path, v.saved_at, v.saved_by, d.owner_id, d.created_at,
      d.source_template_id, d.source_template_revision, d.source_applied_at, h.venue_id, h.id
    )
    from private.current_activity_map_sources(p_team_id, p_event_id) e
    join private.map_draft_versions v
      on (v.team_id, v.draft_id, v.revision, v.hall_id) = (p_team_id, e.source_template_id, e.source_template_revision, e.hall_id)
    join private.map_drafts d on (d.team_id, d.id) = (v.team_id, v.draft_id)
    left join public.halls h on (h.team_id, h.id) = (v.team_id, v.hall_id)
    order by e.event_day, e.hall_id;
end;
$$;
revoke all on function private.list_applied_activity_map_template_summaries(uuid, uuid) from public, anon, service_role;
grant execute on function private.list_applied_activity_map_template_summaries(uuid, uuid) to authenticated;

create or replace function private.list_activity_map_asset_summaries(p_team_id uuid, p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_venues jsonb;
  v_halls jsonb;
  v_templates jsonb;
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id, p_event_id, 'write') then
    raise exception 'Activity map assets are unavailable.' using errcode = '42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(v) order by v.name, v.id), '[]'::jsonb) into v_venues
    from public.venues v where v.team_id = p_team_id and v.archived_at is null;
  select coalesce(jsonb_agg(to_jsonb(h) order by h.name, h.id), '[]'::jsonb) into v_halls
    from public.halls h where h.team_id = p_team_id and h.archived_at is null;
  select coalesce(jsonb_agg(private.map_draft_summary_json(
      v.draft_id, v.team_id, d.event_id, v.revision, v.file_summary, v.cell_count, v.booth_count,
      v.location, v.image_hash, v.image_path, v.saved_at, v.saved_by, d.owner_id, d.created_at,
      d.source_template_id, d.source_template_revision, d.source_applied_at, h.venue_id, h.id
    ) order by v.saved_at desc, d.id), '[]'::jsonb) into v_templates
    from private.map_drafts d
    join private.map_draft_versions v on (v.team_id, v.draft_id, v.revision) = (d.team_id, d.id, d.revision)
    left join public.halls h on (h.team_id, h.id) = (v.team_id, v.hall_id)
    where d.team_id = p_team_id and d.event_id is null and d.archived_at is null and d.hall_id is not null;
  return jsonb_build_object('venues', v_venues, 'halls', v_halls, 'templates', v_templates);
end;
$$;
revoke all on function private.list_activity_map_asset_summaries(uuid, uuid) from public, anon, service_role;
grant execute on function private.list_activity_map_asset_summaries(uuid, uuid) to authenticated;

create or replace function private.event_map_configuration_summary_row(p_configuration private.event_map_halls)
returns jsonb language sql stable strict security invoker set search_path = '' as $$
  select jsonb_build_object(
    'team_id', c.team_id,
    'event_id', c.event_id,
    'venue_id', venue.id,
    'venue_name', venue.name,
    'hall_id', h.id,
    'hall_name', h.name,
    'event_day', c.event_day,
    'configuration_revision', c.revision,
    'draft_id', d.id,
    'draft_revision', v.revision,
    'draft_name', summary.draft->'file'->>'name',
    'source_template_id', origin.id,
    'source_template_revision', origin.revision,
    'source_template_name', coalesce(source.file_summary, (
      select sf.file from private.map_draft_versions sf
      where (sf.team_id, sf.draft_id, sf.revision) = (source.team_id, source.draft_id, source.revision)
    ))->>'name',
    'source_applied_at', case when d.id is not null then d.source_applied_at else coalesce(r.replaced_at, c.applied_template_at) end,
    'published_map_id', published.id,
    'updated_at', c.updated_at,
    'updated_by', c.updated_by,
    'draft', summary.draft,
    'published_draft_revision', case when published.id is not null and d.id is not null then
      coalesce(case when r.source_template_id = d.id then r.source_template_revision end, c.published_draft_revision) end
  )
  from private.event_map_halls c
  join public.halls h on (h.team_id, h.id) = (c.team_id, c.hall_id)
  join public.venues venue on (venue.team_id, venue.id) = (h.team_id, h.venue_id)
  left join private.map_drafts d on (d.team_id, d.event_id, d.id) = (c.team_id, c.event_id, c.draft_id) and d.archived_at is null
  left join private.map_draft_versions v on (v.team_id, v.draft_id, v.revision) = (d.team_id, d.id, d.revision)
  left join public.halls draft_hall on (draft_hall.team_id, draft_hall.id) = (v.team_id, v.hall_id)
  -- Compute the draft once for both the payload and its name, including the legacy fallback.
  cross join lateral (
    select case when v.draft_id is not null then private.map_draft_summary_json(
      v.draft_id, v.team_id, d.event_id, v.revision, v.file_summary, v.cell_count, v.booth_count,
      v.location, v.image_hash, v.image_path, v.saved_at, v.saved_by, d.owner_id, d.created_at,
      d.source_template_id, d.source_template_revision, d.source_applied_at, draft_hall.venue_id, draft_hall.id
    ) end as draft
    offset 0
  ) summary
  left join public.event_maps published on (published.team_id, published.event_id, published.hall_id) = (c.team_id, c.event_id, c.hall_id)
    and published.event_day is not distinct from c.event_day
  left join private.latest_event_map_replacements r on (r.team_id, r.event_id, r.map_id, r.replacement_version_id)
    = (c.team_id, c.event_id, published.id, published.template_version_id)
  cross join lateral (values (
    case when d.id is not null then d.source_template_id else coalesce(r.source_template_id, c.applied_template_id) end,
    case when d.id is not null then d.source_template_revision else coalesce(r.source_template_revision, c.applied_template_revision) end
  )) origin(id, revision)
  left join private.map_draft_versions source on (source.team_id, source.draft_id, source.revision) = (c.team_id, origin.id, origin.revision)
  where (c.team_id, c.event_id, c.hall_id) = (p_configuration.team_id, p_configuration.event_id, p_configuration.hall_id)
    and c.event_day is not distinct from p_configuration.event_day;
$$;
revoke all on function private.event_map_configuration_summary_row(private.event_map_halls)
  from public, anon, authenticated, service_role;

create or replace function public.get_event_field_map(p_team_id uuid, p_event_id uuid, p_map_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
set plan_cache_mode = force_generic_plan as $$
declare
  v_row record;
  v_units jsonb;
  v_expected_count integer;
  v_published_units jsonb;
  v_matched_count integer;
begin
  perform private.member_actor();
  select
    m.id, m.hall_id, m.name, m.event_day, m.created_at, m.template_version_id,
    m.template_snapshot,
    tv.template_id,
    e.name as event_name,
    h.name as hall_name,
    v.name as venue_name
  into v_row
  from public.event_maps m
  join public.events e on (e.team_id, e.id) = (m.team_id, m.event_id)
  join public.halls h on (h.team_id, h.id) = (m.team_id, m.hall_id)
  left join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
  join public.template_versions tv on (tv.team_id, tv.id) = (m.team_id, m.template_version_id)
  where (m.team_id, m.event_id, m.id) = (p_team_id, p_event_id, p_map_id);

  if not found or not coalesce(
    private.can_read_event(p_team_id, p_event_id)
    or private.my_event_day_operation(p_team_id, p_event_id, v_row.event_day),
    false
  ) then
    raise exception 'Map is unavailable.' using errcode = '42501';
  end if;

  -- Match the published array's one-based ordinal to the immutable booth order.
  v_published_units := v_row.template_snapshot->'units';
  if jsonb_typeof(v_published_units) = 'array' then
    v_expected_count := jsonb_array_length(v_published_units);
    select count(*)::integer, coalesce(jsonb_agg(
      u.unit || jsonb_build_object('id', b.id, 'hitArea', b.geometry)
      order by b.unit_order, b.id), '[]'::jsonb)
      into v_matched_count, v_units
    from jsonb_array_elements(v_published_units) with ordinality as u(unit, ord)
    join public.event_booths b
      on (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, p_map_id)
     and b.is_current_unit and b.unit_order = u.ord::integer;
  else
    v_expected_count := 0;
    v_matched_count := 0;
    v_units := '[]'::jsonb;
  end if;

  return jsonb_build_object(
    'id', v_row.id,
    'hall_id', v_row.hall_id,
    'name', v_row.name,
    'event_day', v_row.event_day,
    'created_at', v_row.created_at,
    'template_id', v_row.template_id,
    'template_version_id', v_row.template_version_id,
    'event_name', v_row.event_name,
    'venue_name', v_row.venue_name,
    'hall_name', v_row.hall_name,
    'schema_version', v_row.template_snapshot->'schemaVersion',
    'rules', v_row.template_snapshot->'rules',
    'background', coalesce(v_row.template_snapshot->'background', '{}'::jsonb),
    'zoom_rule', v_row.template_snapshot->'zoomRule',
    'label_style', v_row.template_snapshot->'labelStyle',
    'cell_label_styles', v_row.template_snapshot->'cellLabelStyles',
    'units', v_units,
    'units_complete', (v_expected_count > 0 and v_matched_count = v_expected_count
      and not exists (select from public.event_booths b where (b.team_id, b.event_id, b.event_map_id)
        = (p_team_id, p_event_id, p_map_id) and not b.is_current_unit))
  );
end;
$$;
revoke all on function public.get_event_field_map(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function public.get_event_field_map(uuid, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
