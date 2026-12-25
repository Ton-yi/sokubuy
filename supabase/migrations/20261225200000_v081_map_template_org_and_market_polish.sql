-- Wave F2 (v0.8.1): Team Map Template Organization side-table, team marketplace listing RPC,
-- and optional background-free marketplace publishing.
-- Purely additive side-table + SECURITY DEFINER RPCs.
-- Zero modifications to C109 field hot tables (booth_tasks, purchase_records, event_booths, field_snapshot).
begin;

-- ============================================================================
-- 1. Private Map Template Organization Side-Table (RLS deny_clients)
-- ============================================================================

create table private.map_template_organization (
  team_id uuid not null,
  draft_id uuid not null,
  series text check (
    series is null
    or (length(btrim(series)) between 1 and 60 and series collate "C" !~ '[[:cntrl:]]')
  ),
  pinned_at timestamptz,
  archived_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key (team_id, draft_id),
  foreign key (team_id, draft_id) references private.map_drafts(team_id, id) on delete cascade
);

alter table private.map_template_organization enable row level security;
revoke all on private.map_template_organization from public, anon, authenticated;
create policy map_template_organization_deny_clients
  on private.map_template_organization
  for all to anon, authenticated
  using (false) with check (false);

create index map_marketplace_listings_source_team_published_idx
  on private.map_marketplace_listings(source_team_id, updated_at desc, id)
  where status = 'published' and source_team_id is not null;

-- ============================================================================
-- 2. Team Template Organization RPCs (authenticated only)
-- ============================================================================

create or replace function public.list_team_map_template_organization(
  p_team_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_items jsonb;
begin
  perform private.member_actor();
  if p_team_id is null then
    raise exception 'Invalid team ID.' using errcode = '22023';
  end if;
  if not private.map_asset_capability(p_team_id, null, 'read') then
    raise exception 'Not authorized to view team map template organization.' using errcode = '42501';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'draftId', o.draft_id,
        'series', o.series,
        'pinnedAt', o.pinned_at,
        'archivedAt', o.archived_at,
        'updatedAt', o.updated_at
      )
      order by o.draft_id
    ),
    '[]'::jsonb
  )
  into v_items
  from private.map_template_organization o
  join private.map_drafts d on (d.team_id, d.id) = (o.team_id, o.draft_id)
  where o.team_id = p_team_id
    and d.event_id is null
    and d.archived_at is null;

  return coalesce(v_items, '[]'::jsonb);
end;
$$;

create or replace function public.update_team_map_template_organization(
  p_team_id uuid,
  p_draft_ids uuid[],
  p_patch jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_now timestamptz := clock_timestamp();
  v_ids uuid[];
  v_found_count integer;
  v_has_series boolean := false;
  v_series text := null;
  v_has_pinned boolean := false;
  v_pinned boolean := false;
  v_has_archived boolean := false;
  v_archived boolean := false;
  v_result jsonb;
begin
  if p_team_id is null then
    raise exception 'Invalid team ID.' using errcode = '22023';
  end if;
  if not private.map_asset_capability(p_team_id, null, 'write') then
    raise exception 'Not authorized to organize team map templates.' using errcode = '42501';
  end if;

  if p_draft_ids is null or cardinality(p_draft_ids) = 0 then
    raise exception 'At least one template ID is required.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(p_draft_ids) as t(id) where t.id is null) then
    raise exception 'Template IDs cannot contain null values.' using errcode = '22023';
  end if;
  select array_agg(distinct id order by id) into v_ids from unnest(p_draft_ids) as t(id);
  if cardinality(v_ids) not between 1 and 200 then
    raise exception 'Between 1 and 200 templates may be updated at once.' using errcode = '22023';
  end if;

  if p_patch is null or jsonb_typeof(p_patch) <> 'object' then
    raise exception 'Organization patch must be a JSON object.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_object_keys(p_patch) as k
    where k not in ('series', 'pinned', 'archived')
  ) then
    raise exception 'Organization patch contains unsupported fields.' using errcode = '22023';
  end if;

  v_has_series := p_patch ? 'series';
  v_has_pinned := p_patch ? 'pinned';
  v_has_archived := p_patch ? 'archived';
  if not (v_has_series or v_has_pinned or v_has_archived) then
    raise exception 'Organization patch must include at least one field.' using errcode = '22023';
  end if;

  if v_has_series then
    if jsonb_typeof(p_patch->'series') = 'null' then
      v_series := null;
    elsif jsonb_typeof(p_patch->'series') = 'string' then
      v_series := regexp_replace(p_patch->>'series', '^[[:space:]]+|[[:space:]]+$', '', 'g');
      if v_series = '' then
        v_series := null;
      elsif length(v_series) > 60 or v_series collate "C" ~ '[[:cntrl:]]' then
        raise exception 'Template series label must be at most 60 characters without control characters.' using errcode = '22023';
      end if;
    else
      raise exception 'Template series must be a string or null.' using errcode = '22023';
    end if;
  end if;

  if v_has_pinned then
    if jsonb_typeof(p_patch->'pinned') <> 'boolean' then
      raise exception 'Template pinned flag must be a boolean.' using errcode = '22023';
    end if;
    v_pinned := (p_patch->>'pinned')::boolean;
  end if;

  if v_has_archived then
    if jsonb_typeof(p_patch->'archived') <> 'boolean' then
      raise exception 'Template archived flag must be a boolean.' using errcode = '22023';
    end if;
    v_archived := (p_patch->>'archived')::boolean;
  end if;

  select count(*)::integer into v_found_count
  from private.map_drafts d
  where d.team_id = p_team_id
    and d.id = any(v_ids)
    and d.event_id is null
    and d.archived_at is null;
  if v_found_count <> cardinality(v_ids) then
    raise exception 'One or more team map templates were not found.' using errcode = 'P0002';
  end if;

  with target_ids as (
    select id from unnest(v_ids) as t(id) order by id
  ),
  upserted as (
    insert into private.map_template_organization (
      team_id, draft_id, series, pinned_at, archived_at, updated_by, updated_at
    )
    select
      p_team_id,
      ti.id,
      case when v_has_series then v_series else null end,
      case when v_has_pinned and v_pinned then v_now else null end,
      case when v_has_archived and v_archived then v_now else null end,
      v_actor,
      v_now
    from target_ids ti
    on conflict (team_id, draft_id) do update set
      series = case
        when v_has_series then excluded.series
        else private.map_template_organization.series
      end,
      pinned_at = case
        when v_has_pinned then (
          case when v_pinned then coalesce(private.map_template_organization.pinned_at, v_now) else null end
        )
        else private.map_template_organization.pinned_at
      end,
      archived_at = case
        when v_has_archived then (
          case when v_archived then coalesce(private.map_template_organization.archived_at, v_now) else null end
        )
        else private.map_template_organization.archived_at
      end,
      updated_by = v_actor,
      updated_at = v_now
    returning *
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'draftId', u.draft_id,
        'series', u.series,
        'pinnedAt', u.pinned_at,
        'archivedAt', u.archived_at,
        'updatedAt', u.updated_at
      )
      order by u.draft_id
    ),
    '[]'::jsonb
  )
  into v_result
  from upserted u;

  return coalesce(v_result, '[]'::jsonb);
end;
$$;

-- ============================================================================
-- 3. Team Marketplace Direct Listing RPC & Optional Background Publishing
-- ============================================================================

create or replace function public.list_my_team_marketplace_maps(
  p_team_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_can_unpublish boolean;
  v_items jsonb;
begin
  if p_team_id is null then
    raise exception 'Invalid team ID.' using errcode = '22023';
  end if;
  if not private.map_asset_capability(p_team_id, null, 'read') then
    raise exception 'Not authorized to view team marketplace listings.' using errcode = '42501';
  end if;

  v_can_unpublish := private.is_platform_super_admin_user(v_actor)
    or private.is_team_owner_or_admin(p_team_id, v_actor);

  -- Strictly select lightweight scalar columns only (never touch template_payload TOAST).
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', ml.id,
        'sourceTeamId', ml.source_team_id,
        'sourceDraftId', ml.source_draft_id,
        'publisherTeamName', ml.publisher_team_name,
        'title', ml.title,
        'description', ml.description,
        'venueName', ml.venue_name,
        'hallName', ml.hall_name,
        'seriesTag', ml.series_tag,
        'boothCount', ml.booth_count,
        'mapBoothHyphenated', ml.map_booth_hyphenated,
        'backgroundBucket', ml.background_bucket,
        'backgroundPath', ml.background_path,
        'backgroundMeta', ml.background_meta,
        'version', ml.version,
        'importsCount', ml.imports_count,
        'status', ml.status,
        'createdAt', ml.created_at,
        'updatedAt', ml.updated_at,
        'canUnpublish', v_can_unpublish
      )
      order by ml.updated_at desc, ml.id
    ),
    '[]'::jsonb
  )
  into v_items
  from private.map_marketplace_listings ml
  where ml.source_team_id = p_team_id
    and ml.status = 'published';

  return jsonb_build_object('items', coalesce(v_items, '[]'::jsonb));
end;
$$;

-- Replace 7-arg signature in-place with backward-compatible 8-arg signature (p_include_background default true).
drop function if exists public.publish_team_map_to_marketplace(uuid, uuid, text, text, text, text, text);

create or replace function public.publish_team_map_to_marketplace(
  p_team_id uuid,
  p_draft_id uuid,
  p_title text,
  p_description text default '',
  p_venue_name text default '',
  p_hall_name text default '',
  p_series_tag text default 'other',
  p_include_background boolean default true
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_team_name text;
  v_draft private.map_drafts%rowtype;
  v_version private.map_draft_versions%rowtype;
  v_title text := regexp_replace(coalesce(p_title, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_description text := regexp_replace(coalesce(p_description, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_venue_name text := regexp_replace(coalesce(p_venue_name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_hall_name text := regexp_replace(coalesce(p_hall_name, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_series_tag text := lower(btrim(coalesce(p_series_tag, 'other')));
  v_include_background boolean := coalesce(p_include_background, true);
  v_payload jsonb;
  v_booth_count integer;
  v_hyphenated boolean;
  v_bg_bucket text;
  v_bg_path text;
  v_bg_meta jsonb;
  v_listing private.map_marketplace_listings%rowtype;
  v_existing private.map_marketplace_listings%rowtype;
  v_is_super_admin boolean;
begin
  if p_team_id is null or p_draft_id is null then
    raise exception 'Invalid team or draft ID.' using errcode = '22023';
  end if;
  if not private.is_team_owner_or_admin(p_team_id, v_actor) then
    raise exception 'Only team owners or admins may publish map templates to the marketplace.' using errcode = '42501';
  end if;

  if length(v_title) not between 1 and 200 or v_title collate "C" ~ '[[:cntrl:]]' then
    raise exception 'Marketplace listing title must be 1 to 200 characters without control characters.' using errcode = '22023';
  end if;
  if length(v_description) > 1000 then
    raise exception 'Marketplace listing description must be at most 1000 characters.' using errcode = '22023';
  end if;
  if length(v_venue_name) > 200 or v_venue_name collate "C" ~ '[[:cntrl:]]'
    or length(v_hall_name) > 120 or v_hall_name collate "C" ~ '[[:cntrl:]]' then
    raise exception 'Invalid venue or hall label.' using errcode = '22023';
  end if;
  if v_series_tag not in ('comiket', 'comitia', 'other') then
    raise exception 'Invalid marketplace series tag.' using errcode = '22023';
  end if;

  select t.name into v_team_name from public.teams t where t.id = p_team_id;
  if not found then
    raise exception 'Team not found.' using errcode = 'P0002';
  end if;

  select * into v_draft
  from private.map_drafts d
  where d.team_id = p_team_id
    and d.id = p_draft_id
    and d.event_id is null
    and d.archived_at is null
    and d.revision > 0;
  if not found then
    raise exception 'Saved team map template not found.' using errcode = 'P0002';
  end if;

  select * into v_version
  from private.map_draft_versions v
  where (v.team_id, v.draft_id, v.revision) = (v_draft.team_id, v_draft.id, v_draft.revision);
  if not found then
    raise exception 'Saved map template revision not found.' using errcode = 'P0002';
  end if;

  perform private.validate_map_draft_file(v_version.file, null);
  if jsonb_array_length(v_version.file->'cells') < 1 then
    raise exception 'Cannot publish an empty map template without booths.' using errcode = '22023';
  end if;

  -- Strictly verify background image belongs to the publishing team when sharing background.
  -- When p_include_background is false, omit background path and strip background metadata cleanly.
  if v_include_background and v_version.image_path is not null then
    if v_version.image_path !~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}template/[0-9a-f]{64}$'
      or split_part(v_version.image_path, '/', 2) <> p_team_id::text
      or v_version.image_hash is distinct from split_part(v_version.image_path, '/', 4) then
      raise exception 'Only templates with backgrounds owned by this team may be published.' using errcode = '42501';
    end if;
    if not (v_version.file ? 'background')
      or not private.map_library_image_available('stallrun-map-drafts', v_version.image_path) then
      raise exception 'The template background image is unavailable.' using errcode = '23503';
    end if;
    v_bg_bucket := 'stallrun-map-drafts';
    v_bg_path := v_version.image_path;
    v_bg_meta := (v_version.file->'background') || jsonb_build_object('imageHash', v_version.image_hash);
  else
    v_bg_bucket := null;
    v_bg_path := null;
    v_bg_meta := null;
  end if;

  if v_venue_name = '' and v_version.location is not null then
    v_venue_name := coalesce(v_version.location->>'venueName', '');
  end if;
  if v_hall_name = '' and v_version.location is not null then
    v_hall_name := coalesce(v_version.location->>'hallName', '');
  end if;

  v_payload := jsonb_set(v_version.file, '{name}', to_jsonb(v_title), true);
  if v_bg_path is null then
    v_payload := v_payload - 'background';
  end if;

  v_booth_count := coalesce(
    v_version.booth_count,
    (select s.booth_count from private.compute_map_draft_summary(v_payload) s),
    0
  );
  v_hyphenated := coalesce((v_payload#>>'{numbering,format}') <> 'compact', true);

  v_is_super_admin := private.is_platform_super_admin_user(v_actor);
  select * into v_existing
  from private.map_marketplace_listings ml
  where ml.source_team_id = p_team_id
    and ml.source_draft_id = p_draft_id
  for update;
  if found and v_existing.moderated_at is not null and not v_is_super_admin then
    raise exception 'This marketplace listing was removed by a platform administrator.' using errcode = '42501';
  end if;

  insert into private.map_marketplace_listings (
    source_team_id, source_draft_id, publisher_team_name,
    title, description, venue_name, hall_name, series_tag,
    booth_count, map_booth_hyphenated, template_payload,
    background_bucket, background_path, background_meta,
    version, imports_count, status, published_by, created_at, updated_at
  ) values (
    p_team_id, p_draft_id, btrim(v_team_name),
    v_title, v_description, v_venue_name, v_hall_name, v_series_tag,
    v_booth_count, v_hyphenated, v_payload,
    v_bg_bucket, v_bg_path, v_bg_meta,
    1, 0, 'published', v_actor, clock_timestamp(), clock_timestamp()
  )
  on conflict (source_team_id, source_draft_id)
    where source_team_id is not null and source_draft_id is not null
  do update set
    publisher_team_name = excluded.publisher_team_name,
    title = excluded.title,
    description = excluded.description,
    venue_name = excluded.venue_name,
    hall_name = excluded.hall_name,
    series_tag = excluded.series_tag,
    booth_count = excluded.booth_count,
    map_booth_hyphenated = excluded.map_booth_hyphenated,
    template_payload = excluded.template_payload,
    background_bucket = excluded.background_bucket,
    background_path = excluded.background_path,
    background_meta = excluded.background_meta,
    version = private.map_marketplace_listings.version + 1,
    status = 'published',
    published_by = v_actor,
    moderated_by = null,
    moderated_at = null,
    updated_at = clock_timestamp()
  returning * into v_listing;

  return jsonb_build_object(
    'id', v_listing.id,
    'sourceTeamId', v_listing.source_team_id,
    'sourceDraftId', v_listing.source_draft_id,
    'publisherTeamName', v_listing.publisher_team_name,
    'title', v_listing.title,
    'description', v_listing.description,
    'venueName', v_listing.venue_name,
    'hallName', v_listing.hall_name,
    'seriesTag', v_listing.series_tag,
    'boothCount', v_listing.booth_count,
    'mapBoothHyphenated', v_listing.map_booth_hyphenated,
    'backgroundBucket', v_listing.background_bucket,
    'backgroundPath', v_listing.background_path,
    'backgroundMeta', v_listing.background_meta,
    'version', v_listing.version,
    'importsCount', v_listing.imports_count,
    'status', v_listing.status,
    'createdAt', v_listing.created_at,
    'updatedAt', v_listing.updated_at,
    'canUnpublish', true
  );
end;
$$;

revoke all on function
  public.list_team_map_template_organization(uuid),
  public.update_team_map_template_organization(uuid, uuid[], jsonb),
  public.list_my_team_marketplace_maps(uuid),
  public.publish_team_map_to_marketplace(uuid, uuid, text, text, text, text, text, boolean)
from public, anon, authenticated;

grant execute on function
  public.list_team_map_template_organization(uuid),
  public.update_team_map_template_organization(uuid, uuid[], jsonb),
  public.list_my_team_marketplace_maps(uuid),
  public.publish_team_map_to_marketplace(uuid, uuid, text, text, text, text, text, boolean)
to authenticated;

notify pgrst, 'reload schema';

commit;
