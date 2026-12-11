-- Large-map metadata summaries, single-RPC atomic field map load, and bounded on-demand chat booth search.
begin;

-- 1. Precomputed lightweight summary metadata on immutable map_draft_versions rows
-- so list endpoints never detoast multi-megabyte `file` JSONB cells arrays.
alter table private.map_draft_versions
  add column if not exists file_summary jsonb,
  add column if not exists cell_count integer,
  add column if not exists booth_count integer;

create or replace function private.compute_map_draft_summary(p_file jsonb)
returns table(file_summary jsonb, cell_count integer, booth_count integer)
language sql immutable strict security invoker set search_path = '' as $$
  select
    -- Omit `groups` from summary files because summary files set `cells` to `[]`,
    -- and client full-file validation rejects groups referencing missing cell IDs.
    jsonb_strip_nulls(jsonb_build_object(
      'format', p_file->'format',
      'name', p_file->'name',
      'numbering', p_file->'numbering',
      'background', p_file->'background',
      'zoomRule', p_file->'zoomRule',
      'labelStyle', p_file->'labelStyle'
    )) || jsonb_build_object('cells', '[]'::jsonb),
    case
      when jsonb_typeof(p_file->'cells') = 'array' then jsonb_array_length(p_file->'cells')
      else 0
    end,
    case
      when jsonb_typeof(p_file->'cells') = 'array' then coalesce((
        select sum(case when c->>'split' = 'double' then 2 else 1 end)::integer
        from jsonb_array_elements(p_file->'cells') c
      ), 0)
      else 0
    end;
$$;

create or replace function private.populate_map_draft_version_summary()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  v_summary record;
begin
  select s.file_summary, s.cell_count, s.booth_count
    into v_summary
  from private.compute_map_draft_summary(new.file) s;
  new.file_summary := v_summary.file_summary;
  new.cell_count := v_summary.cell_count;
  new.booth_count := v_summary.booth_count;
  return new;
end;
$$;

drop trigger if exists map_draft_versions_populate_summary on private.map_draft_versions;
create trigger map_draft_versions_populate_summary
  before insert or update of file on private.map_draft_versions
  for each row execute function private.populate_map_draft_version_summary();

-- Temporarily disable the append-only immutability trigger within this transaction
-- so pre-existing draft revisions can be backfilled safely on populated databases.
alter table private.map_draft_versions disable trigger map_draft_versions_immutable;
with computed as (
  select v.ctid as row_ctid, s.file_summary, s.cell_count, s.booth_count
  from private.map_draft_versions v
  cross join lateral private.compute_map_draft_summary(v.file) s
  where v.file_summary is null or v.cell_count is null or v.booth_count is null
)
update private.map_draft_versions v
set
  file_summary = computed.file_summary,
  cell_count = computed.cell_count,
  booth_count = computed.booth_count
from computed
where v.ctid = computed.row_ctid;
alter table private.map_draft_versions enable trigger map_draft_versions_immutable;

create or replace function private.map_draft_summary_row(p_version private.map_draft_versions)
returns jsonb language sql stable strict security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', p_version.draft_id,
    'team_id', p_version.team_id,
    'event_id', d.event_id,
    'revision', p_version.revision,
    'file', coalesce(p_version.file_summary, (select s.file_summary from private.compute_map_draft_summary(p_version.file) s)),
    'cell_count', coalesce(p_version.cell_count, 0),
    'booth_count', coalesce(p_version.booth_count, 0),
    'location', p_version.location,
    'image_hash', p_version.image_hash,
    'image_path', p_version.image_path,
    'saved_at', p_version.saved_at,
    'saved_by', p_version.saved_by,
    'created_by', d.owner_id,
    'created_at', d.created_at,
    'source_template_id', d.source_template_id,
    'source_template_revision', d.source_template_revision,
    'source_applied_at', d.source_applied_at,
    'venue_id', h.venue_id,
    'hall_id', h.id
  )
  from private.map_drafts d
  left join public.halls h on h.team_id = d.team_id and h.id = p_version.hall_id
  where d.team_id = p_version.team_id and d.id = p_version.draft_id;
$$;

-- 2. Lightweight list RPCs (omit cells array, include cell_count & booth_count).
create or replace function private.list_map_draft_summaries(p_team_id uuid, p_event_id uuid)
returns table(
  id uuid, revision integer, file jsonb, cell_count integer, booth_count integer,
  location jsonb, image_hash text, saved_at timestamptz, team_id uuid, event_id uuid,
  image_path text, created_by uuid, created_at timestamptz, saved_by uuid,
  source_template_id uuid, source_template_revision integer, source_applied_at timestamptz,
  venue_id uuid, hall_id uuid
)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id, p_event_id, 'read') then
    raise exception 'Map assets are unavailable.' using errcode = '42501';
  end if;
  return query
    select
      v.draft_id, v.revision, v.file_summary, coalesce(v.cell_count, 0), coalesce(v.booth_count, 0),
      v.location, v.image_hash, v.saved_at, v.team_id, d.event_id,
      v.image_path, d.owner_id, d.created_at, v.saved_by,
      d.source_template_id, d.source_template_revision, d.source_applied_at,
      h.venue_id, h.id
    from private.map_drafts d
    join private.map_draft_versions v on (v.team_id, v.draft_id, v.revision) = (d.team_id, d.id, d.revision)
    left join public.halls h on h.team_id = d.team_id and h.id = d.hall_id
    where d.team_id = p_team_id
      and d.event_id is not distinct from p_event_id
      and d.archived_at is null
      and (d.source_template_id is null or exists(
        select 1 from private.event_map_halls c
        where (c.team_id, c.event_id, c.hall_id, c.draft_id) = (d.team_id, d.event_id, d.hall_id, d.id)
          and c.event_day is not distinct from d.event_day
      ))
    order by v.saved_at desc, d.id;
end;
$$;

create or replace function public.list_map_draft_summaries(p_team_id uuid, p_event_id uuid)
returns table(
  id uuid, revision integer, file jsonb, cell_count integer, booth_count integer,
  location jsonb, image_hash text, saved_at timestamptz, team_id uuid, event_id uuid,
  image_path text, created_by uuid, created_at timestamptz, saved_by uuid,
  source_template_id uuid, source_template_revision integer, source_applied_at timestamptz,
  venue_id uuid, hall_id uuid
)
language sql stable security invoker set search_path = '' as $$
  select * from private.list_map_draft_summaries(p_team_id, p_event_id);
$$;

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
  select coalesce(jsonb_agg(private.map_draft_summary_row(v) order by v.saved_at desc, d.id), '[]'::jsonb) into v_templates
    from private.map_drafts d
    join private.map_draft_versions v on (v.team_id, v.draft_id, v.revision) = (d.team_id, d.id, d.revision)
    where d.team_id = p_team_id and d.event_id is null and d.archived_at is null and d.hall_id is not null;
  return jsonb_build_object('venues', v_venues, 'halls', v_halls, 'templates', v_templates);
end;
$$;

create or replace function public.list_activity_map_asset_summaries(p_team_id uuid, p_event_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.list_activity_map_asset_summaries(p_team_id, p_event_id);
$$;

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
    'draft_name', v.file_summary->>'name',
    'source_template_id', origin.id,
    'source_template_revision', origin.revision,
    'source_template_name', source.file_summary->>'name',
    'source_applied_at', case when d.id is not null then d.source_applied_at else coalesce(r.replaced_at, c.applied_template_at) end,
    'published_map_id', published.id,
    'updated_at', c.updated_at,
    'updated_by', c.updated_by,
    'draft', case when v.draft_id is not null then private.map_draft_summary_row(v) end,
    'published_draft_revision', case when published.id is not null and d.id is not null then
      coalesce(case when r.source_template_id = d.id then r.source_template_revision end, c.published_draft_revision) end
  )
  from private.event_map_halls c
  join public.halls h on (h.team_id, h.id) = (c.team_id, c.hall_id)
  join public.venues venue on (venue.team_id, venue.id) = (h.team_id, h.venue_id)
  left join private.map_drafts d on (d.team_id, d.event_id, d.id) = (c.team_id, c.event_id, c.draft_id) and d.archived_at is null
  left join private.map_draft_versions v on (v.team_id, v.draft_id, v.revision) = (d.team_id, d.id, d.revision)
  left join public.event_maps published on (published.team_id, published.event_id, published.hall_id) = (c.team_id, c.event_id, c.hall_id)
    and published.event_day is not distinct from c.event_day
  left join private.event_map_replacements r on (r.team_id, r.event_id, r.map_id, r.replacement_version_id)
    = (c.team_id, c.event_id, published.id, published.template_version_id)
  cross join lateral (values (
    case when d.id is not null then d.source_template_id else coalesce(r.source_template_id, c.applied_template_id) end,
    case when d.id is not null then d.source_template_revision else coalesce(r.source_template_revision, c.applied_template_revision) end
  )) origin(id, revision)
  left join private.map_draft_versions source on (source.team_id, source.draft_id, source.revision) = (c.team_id, origin.id, origin.revision)
  where (c.team_id, c.event_id, c.hall_id) = (p_configuration.team_id, p_configuration.event_id, p_configuration.hall_id)
    and c.event_day is not distinct from p_configuration.event_day;
$$;

create or replace function private.list_event_map_configuration_summaries(p_team_id uuid, p_event_id uuid)
returns table(
  team_id uuid, event_id uuid, venue_id uuid, venue_name text, hall_id uuid, hall_name text,
  configuration_revision integer, draft_id uuid, draft_revision integer, draft_name text,
  source_template_id uuid, source_template_revision integer, source_template_name text,
  source_applied_at timestamptz, published_map_id uuid, updated_at timestamptz, updated_by uuid,
  draft jsonb, event_day date, published_draft_revision integer
)
language plpgsql stable security definer set search_path = '' as $$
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
    where c.team_id = p_team_id and c.event_id = p_event_id and private.show_activity_map_hall(c, row.published_map_id)
    order by row.event_day, row.venue_name, row.hall_name, row.hall_id;
end;
$$;

create or replace function public.list_event_map_configuration_summaries(p_team_id uuid, p_event_id uuid)
returns table(
  team_id uuid, event_id uuid, venue_id uuid, venue_name text, hall_id uuid, hall_name text,
  configuration_revision integer, draft_id uuid, draft_revision integer, draft_name text,
  source_template_id uuid, source_template_revision integer, source_template_name text,
  source_applied_at timestamptz, published_map_id uuid, updated_at timestamptz, updated_by uuid,
  draft jsonb, event_day date, published_draft_revision integer
)
language sql stable security invoker set search_path = '' as $$
  select * from private.list_event_map_configuration_summaries(p_team_id, p_event_id);
$$;

create or replace function private.list_applied_activity_map_template_summaries(p_team_id uuid, p_event_id uuid)
returns table(event_day date, hall_id uuid, published boolean, template jsonb)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id, p_event_id, 'read') then
    raise exception 'The applied activity templates are unavailable.' using errcode = '42501';
  end if;
  return query
    select e.event_day, e.hall_id, e.published, private.map_draft_summary_row(v)
    from private.current_activity_map_sources(p_team_id, p_event_id) e
    join private.map_draft_versions v
      on (v.team_id, v.draft_id, v.revision, v.hall_id) = (p_team_id, e.source_template_id, e.source_template_revision, e.hall_id)
    order by e.event_day, e.hall_id;
end;
$$;

create or replace function public.list_applied_activity_map_template_summaries(p_team_id uuid, p_event_id uuid)
returns table(event_day date, hall_id uuid, published boolean, template jsonb)
language sql stable security invoker set search_path = '' as $$
  select * from private.list_applied_activity_map_template_summaries(p_team_id, p_event_id);
$$;

-- 3. On-demand single draft full file fetch.
create or replace function private.get_map_draft_file(
  p_team_id uuid,
  p_event_id uuid,
  p_draft_id uuid,
  p_revision integer default null,
  p_context_event_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_draft private.map_drafts%rowtype;
  v_version private.map_draft_versions%rowtype;
  v_target_revision integer;
  v_allowed boolean := false;
begin
  perform private.member_actor();
  if p_team_id is null or p_draft_id is null or (p_revision is not null and p_revision < 1) then
    raise exception 'Map draft is unavailable.' using errcode = '42501';
  end if;

  select d.* into v_draft
  from private.map_drafts d
  where d.team_id = p_team_id and d.id = p_draft_id and d.event_id is not distinct from p_event_id;
  if not found then
    raise exception 'Map draft is unavailable.' using errcode = '42501';
  end if;

  -- Resolve the exact revision first so authorization is checked strictly against that row.
  v_target_revision := coalesce(p_revision, v_draft.revision);

  if p_event_id is not null then
    v_allowed := v_draft.archived_at is null and private.map_asset_capability(p_team_id, p_event_id, 'read');
  else
    if v_draft.archived_at is null and private.map_asset_capability(p_team_id, null, 'read') then
      v_allowed := true;
    elsif p_context_event_id is not null and private.map_asset_capability(p_team_id, p_context_event_id, 'read') then
      if v_draft.archived_at is null
        and v_draft.hall_id is not null
        and v_target_revision = v_draft.revision
        and private.map_asset_capability(p_team_id, p_context_event_id, 'write') then
        v_allowed := true;
      elsif exists(
        select 1 from private.current_activity_map_sources(p_team_id, p_context_event_id) e
        where e.source_template_id = p_draft_id
          and e.source_template_revision = v_target_revision
      ) then
        v_allowed := true;
      end if;
    end if;
  end if;

  if not v_allowed then
    raise exception 'Map draft is unavailable.' using errcode = '42501';
  end if;

  select v.* into v_version
  from private.map_draft_versions v
  where (v.team_id, v.draft_id, v.revision) = (p_team_id, p_draft_id, v_target_revision);
  if not found then
    raise exception 'Map draft revision is unavailable.' using errcode = '42501';
  end if;

  return private.map_draft_row(v_version) || jsonb_build_object(
    'cell_count', coalesce(v_version.cell_count, 0),
    'booth_count', coalesce(v_version.booth_count, 0)
  );
end;
$$;

create or replace function public.get_map_draft_file(
  p_team_id uuid,
  p_event_id uuid,
  p_draft_id uuid,
  p_revision integer default null,
  p_context_event_id uuid default null
)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.get_map_draft_file(p_team_id, p_event_id, p_draft_id, p_revision, p_context_event_id);
$$;

-- 4. Single-RPC atomic field map load (eliminates duplicate 5,330-unit fetch and single-day template_versions RLS gaps).
create or replace function public.get_event_field_map(p_team_id uuid, p_event_id uuid, p_map_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_row record;
  v_units jsonb;
  v_expected_count integer;
  v_booth_count integer;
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

  if jsonb_typeof(v_row.template_snapshot->'units') <> 'array' then
    v_expected_count := 0;
    v_matched_count := 0;
    v_units := '[]'::jsonb;
  else
    v_expected_count := jsonb_array_length(v_row.template_snapshot->'units');
    select count(*)::integer into v_booth_count
    from public.event_booths b
    where (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, p_map_id);

    with snap as (
      select u.elem, u.ord
      from jsonb_array_elements(v_row.template_snapshot->'units') with ordinality as u(elem, ord)
    ), joined as (
      select
        snap.ord,
        snap.elem || jsonb_build_object('id', b.id, 'hitArea', b.geometry) as merged
      from snap
      join public.event_booths b
        on (b.team_id, b.event_id, b.event_map_id, b.normalized_booth_code)
         = (p_team_id, p_event_id, p_map_id, snap.elem->>'code')
    )
    select count(*)::integer, coalesce(jsonb_agg(j.merged order by j.ord), '[]'::jsonb)
      into v_matched_count, v_units
    from joined j;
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
    'units_complete', (v_expected_count > 0 and v_booth_count = v_expected_count and v_matched_count = v_expected_count)
  );
end;
$$;

-- 5. On-demand bounded prefix/substring search for cross-hall @@ chat/comment booth mentions.
create or replace function private.search_field_chat_booths(
  p_team_id uuid,
  p_event_id uuid,
  p_query text,
  p_limit integer default 40
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_full_access boolean := private.has_full_event_access(p_team_id, p_event_id, v_actor);
  v_raw text := btrim(coalesce(p_query, ''));
  v_lower text;
  v_compact text;
  v_compact_num text;
  v_like_lower text;
  v_like_compact text;
  v_like_compact_num text;
  v_limit integer := greatest(1, least(coalesce(p_limit, 40), 60));
  v_result jsonb;
begin
  if not v_full_access and not private.has_day_event_access(p_team_id, p_event_id, v_actor) then
    raise exception 'This activity is unavailable.' using errcode = '42501';
  end if;

  if v_raw = '' then
    return jsonb_build_object('booths', '[]'::jsonb);
  end if;

  v_lower := lower(v_raw);
  v_compact := replace(v_lower, '-', '');
  v_compact_num := regexp_replace(v_compact, '([^0-9])0+([0-9])', '\1\2', 'g');
  v_like_lower := replace(replace(replace(v_lower, '\', '\\'), '%', '\%'), '_', '\_');
  v_like_compact := replace(replace(replace(v_compact, '\', '\\'), '%', '\%'), '_', '\_');
  v_like_compact_num := replace(replace(replace(v_compact_num, '\', '\\'), '%', '\%'), '_', '\_');

  with maps as materialized (
    select m.id, m.event_day, h.id as hall_id, h.name as hall_name, v.name as venue_name
    from public.event_maps m
    join public.halls h on (h.team_id, h.id) = (m.team_id, m.hall_id)
    left join public.venues v on (v.team_id, v.id) = (h.team_id, h.venue_id)
    where (m.team_id, m.event_id) = (p_team_id, p_event_id)
      and (v_full_access or private.can_operate_event_day(p_team_id, p_event_id, v_actor, m.event_day))
  ), base as (
    select
      b.id,
      b.normalized_booth_code as raw_code,
      m.id as map_id,
      m.event_day,
      m.hall_id,
      m.hall_name,
      m.venue_name,
      j.id as joined_id,
      other.normalized_booth_code as other_code,
      case when other.normalized_booth_code is null then b.normalized_booth_code
        else private.joined_booth_code(b.normalized_booth_code, b.unit_suffix, other.normalized_booth_code, other.unit_suffix)
      end as display_code,
      c.booth_name
    from maps m
    join public.event_booths b on (b.team_id, b.event_id, b.event_map_id) = (p_team_id, p_event_id, m.id)
    left join private.task_joined_booths j on (j.team_id, j.event_id, j.event_map_id, j.booth_a_id) = (p_team_id, p_event_id, m.id, b.id)
    left join public.event_booths other on (other.team_id, other.event_id, other.event_map_id, other.id) = (p_team_id, p_event_id, m.id, j.booth_b_id)
    left join private.activity_booth_circles c
      on (c.team_id, c.event_id, c.event_booth_id) = (p_team_id, p_event_id, b.id)
      and c.joined_booth_id is not distinct from j.id
    where not exists (
      select 1 from private.task_joined_booths pair
      where (pair.team_id, pair.event_id, pair.event_map_id, pair.booth_b_id) = (p_team_id, p_event_id, m.id, b.id)
    )
  ), scored as (
    select
      base.*,
      case
        when replace(lower(base.display_code), '-', '') like v_like_compact || '%' escape '\'
          or replace(lower(base.raw_code), '-', '') like v_like_compact || '%' escape '\'
          or (base.other_code is not null and replace(lower(base.other_code), '-', '') like v_like_compact || '%' escape '\')
          or regexp_replace(replace(lower(base.display_code), '-', ''), '([^0-9])0+([0-9])', '\1\2', 'g')
            in (v_compact_num, v_compact_num || 'a', v_compact_num || 'b', v_compact_num || 'ab')
          or regexp_replace(replace(lower(base.raw_code), '-', ''), '([^0-9])0+([0-9])', '\1\2', 'g')
            in (v_compact_num, v_compact_num || 'a', v_compact_num || 'b')
          then 0
        when replace(lower(base.display_code), '-', '') like '%' || v_like_compact || '%' escape '\'
          or replace(lower(base.raw_code), '-', '') like '%' || v_like_compact || '%' escape '\'
          or (base.other_code is not null and replace(lower(base.other_code), '-', '') like '%' || v_like_compact || '%' escape '\')
          then 1
        when (base.booth_name is not null and lower(base.booth_name) like '%' || v_like_lower || '%' escape '\')
          or lower(base.hall_name) like '%' || v_like_lower || '%' escape '\'
          or (base.venue_name is not null and lower(base.venue_name) like '%' || v_like_lower || '%' escape '\')
          then 2
        else null
      end as match_rank
    from base
  ), candidates as (
    select * from scored
    where match_rank is not null
    order by match_rank, display_code, id
    limit v_limit
  )
  select jsonb_build_object(
    'booths', coalesce((
      select jsonb_agg(
        jsonb_strip_nulls(jsonb_build_object(
          'code', cand.display_code,
          'mapId', cand.map_id,
          'boothId', coalesce(cand.joined_id, cand.id),
          'hallId', cand.hall_id,
          'hallName', cand.hall_name,
          'name', cand.booth_name,
          'aliases', case when cand.other_code is not null then jsonb_build_array(cand.raw_code, cand.other_code) end
        )) || jsonb_build_object('eventDay', cand.event_day)
        order by cand.match_rank, cand.display_code, cand.id
      )
      from candidates cand
    ), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function public.search_field_chat_booths(
  p_team_id uuid,
  p_event_id uuid,
  p_query text,
  p_limit integer default 40
)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select private.search_field_chat_booths(p_team_id, p_event_id, p_query, p_limit);
$$;

-- 6. Explicit privileges (least-privilege grants).
revoke all on function
  private.compute_map_draft_summary(jsonb),
  private.populate_map_draft_version_summary(),
  private.map_draft_summary_row(private.map_draft_versions),
  private.event_map_configuration_summary_row(private.event_map_halls)
  from public, anon, authenticated, service_role;

revoke all on function
  private.list_map_draft_summaries(uuid, uuid),
  public.list_map_draft_summaries(uuid, uuid),
  private.list_activity_map_asset_summaries(uuid, uuid),
  public.list_activity_map_asset_summaries(uuid, uuid),
  private.list_event_map_configuration_summaries(uuid, uuid),
  public.list_event_map_configuration_summaries(uuid, uuid),
  private.list_applied_activity_map_template_summaries(uuid, uuid),
  public.list_applied_activity_map_template_summaries(uuid, uuid),
  private.get_map_draft_file(uuid, uuid, uuid, integer, uuid),
  public.get_map_draft_file(uuid, uuid, uuid, integer, uuid),
  public.get_event_field_map(uuid, uuid, uuid),
  private.search_field_chat_booths(uuid, uuid, text, integer),
  public.search_field_chat_booths(uuid, uuid, text, integer)
  from public, anon, authenticated, service_role;

grant execute on function
  private.list_map_draft_summaries(uuid, uuid),
  public.list_map_draft_summaries(uuid, uuid),
  private.list_activity_map_asset_summaries(uuid, uuid),
  public.list_activity_map_asset_summaries(uuid, uuid),
  private.list_event_map_configuration_summaries(uuid, uuid),
  public.list_event_map_configuration_summaries(uuid, uuid),
  private.list_applied_activity_map_template_summaries(uuid, uuid),
  public.list_applied_activity_map_template_summaries(uuid, uuid),
  private.get_map_draft_file(uuid, uuid, uuid, integer, uuid),
  public.get_map_draft_file(uuid, uuid, uuid, integer, uuid),
  public.get_event_field_map(uuid, uuid, uuid),
  private.search_field_chat_booths(uuid, uuid, text, integer),
  public.search_field_chat_booths(uuid, uuid, text, integer)
  to authenticated;

notify pgrst, 'reload schema';
commit;
