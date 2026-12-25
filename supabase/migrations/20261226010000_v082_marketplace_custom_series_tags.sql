-- v0.8.2: Allow custom event series tags in Map Template Marketplace
-- and expose distinct published series tags for list-style filtering.
-- Zero modifications to C109 field hot tables or hot RPCs.
begin;

-- ============================================================================
-- 1. Relax private.map_marketplace_listings.series_tag constraint (1..40 chars)
-- ============================================================================

do $$
declare
  v_conname text;
begin
  for v_conname in
    select c.conname
    from pg_catalog.pg_constraint c
    where c.conrelid = 'private.map_marketplace_listings'::regclass
      and c.contype = 'c'
      and pg_catalog.pg_get_constraintdef(c.oid) ilike '%series_tag%'
  loop
    execute format('alter table private.map_marketplace_listings drop constraint %I', v_conname);
  end loop;
end;
$$;

alter table private.map_marketplace_listings
  add constraint map_marketplace_listings_series_tag_valid
  check (
    char_length(series_tag) between 1 and 40
    and btrim(series_tag) = series_tag
    and lower(series_tag) <> 'all'
    and series_tag collate "C" !~ U&'[\0001-\001F\007F-\00A0\1680\2000-\200B\2028\2029\202F\205F\2060\3000\FEFF]'
  );

create index if not exists map_marketplace_listings_series_lower_idx
  on private.map_marketplace_listings(lower(series_tag), imports_count desc, updated_at desc)
  where status = 'published';

-- ============================================================================
-- 2. Private series tag normalization helper
-- ============================================================================

create or replace function private.normalize_marketplace_series_tag(
  p_raw text,
  p_allow_all boolean default false
) returns text
language plpgsql immutable set search_path = '' as $$
declare
  v_clean text;
begin
  if p_raw is null then
    return case when p_allow_all then 'all' else 'other' end;
  end if;
  if p_raw collate "C" ~ U&'[\0001-\001F\007F-\009F]' then
    raise exception 'Invalid marketplace series tag.' using errcode = '22023';
  end if;
  v_clean := btrim(regexp_replace(
    p_raw,
    U&'[\0020\00A0\1680\2000-\200B\2028\2029\202F\205F\2060\3000\FEFF]+',
    ' ',
    'g'
  ));
  if v_clean = '' then
    if p_allow_all then
      return 'all';
    end if;
    raise exception 'Invalid marketplace series tag.' using errcode = '22023';
  end if;
  if lower(v_clean) = 'all' then
    if p_allow_all then
      return 'all';
    end if;
    raise exception 'Invalid marketplace series tag.' using errcode = '22023';
  end if;
  if char_length(v_clean) > 40 then
    raise exception 'Invalid marketplace series tag.' using errcode = '22023';
  end if;
  if lower(v_clean) in ('comiket', 'comitia', 'other') then
    return lower(v_clean);
  end if;
  return v_clean;
end;
$$;

revoke all on function private.normalize_marketplace_series_tag(text, boolean) from public, anon, authenticated;

-- ============================================================================
-- 3. Update publish_team_map_to_marketplace to accept custom series tags
-- ============================================================================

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
  v_series_tag text;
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
  v_series_tag := private.normalize_marketplace_series_tag(p_series_tag, false);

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

revoke all on function public.publish_team_map_to_marketplace(uuid, uuid, text, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.publish_team_map_to_marketplace(uuid, uuid, text, text, text, text, text, boolean) to authenticated;

-- ============================================================================
-- 4. Update list_map_marketplace to support custom series filter + seriesTags
-- ============================================================================

create or replace function public.list_map_marketplace(
  p_search text default '',
  p_series_tag text default 'all',
  p_limit integer default 24,
  p_offset integer default 0
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_is_super_admin boolean := private.is_platform_super_admin_user(v_actor);
  v_limit integer := greatest(1, least(coalesce(p_limit, 24), 100));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_series text;
  v_search text := btrim(coalesce(p_search, ''));
  v_pattern text;
  v_total integer;
  v_items jsonb;
  v_series_tags jsonb;
begin
  v_series := private.normalize_marketplace_series_tag(p_series_tag, true);
  if length(v_search) > 120 then
    v_search := left(v_search, 120);
  end if;
  v_pattern := case when v_search = '' then null else '%' || private.marketplace_escape_like(v_search) || '%' end;

  -- Strictly select lightweight scalar columns only (never touch template_payload TOAST).
  with filtered as (
    select
      ml.id,
      ml.source_team_id,
      ml.source_draft_id,
      ml.publisher_team_name,
      ml.title,
      ml.description,
      ml.venue_name,
      ml.hall_name,
      ml.series_tag,
      ml.booth_count,
      ml.map_booth_hyphenated,
      ml.background_bucket,
      ml.background_path,
      ml.background_meta,
      ml.version,
      ml.imports_count,
      ml.status,
      ml.created_at,
      ml.updated_at
    from private.map_marketplace_listings ml
    where ml.status = 'published'
      and (v_series = 'all' or lower(ml.series_tag) = lower(v_series))
      and (
        v_pattern is null
        or ml.title ilike v_pattern escape '\'
        or ml.venue_name ilike v_pattern escape '\'
        or ml.hall_name ilike v_pattern escape '\'
        or ml.series_tag ilike v_pattern escape '\'
        or ml.publisher_team_name ilike v_pattern escape '\'
        or ml.description ilike v_pattern escape '\'
      )
  ),
  counted as (
    select count(*)::integer as total_count from filtered
  ),
  paged as (
    select f.*
    from filtered f
    order by f.imports_count desc, f.updated_at desc, f.id
    limit v_limit offset v_offset
  )
  select
    c.total_count,
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', p.id,
          'sourceTeamId', p.source_team_id,
          'sourceDraftId', p.source_draft_id,
          'publisherTeamName', p.publisher_team_name,
          'title', p.title,
          'description', p.description,
          'venueName', p.venue_name,
          'hallName', p.hall_name,
          'seriesTag', p.series_tag,
          'boothCount', p.booth_count,
          'mapBoothHyphenated', p.map_booth_hyphenated,
          'backgroundBucket', p.background_bucket,
          'backgroundPath', p.background_path,
          'backgroundMeta', p.background_meta,
          'version', p.version,
          'importsCount', p.imports_count,
          'status', p.status,
          'createdAt', p.created_at,
          'updatedAt', p.updated_at,
          'canUnpublish', (v_is_super_admin or (p.source_team_id is not null and private.is_team_owner_or_admin(p.source_team_id, v_actor)))
        )
        order by p.imports_count desc, p.updated_at desc, p.id
      ) filter (where p.id is not null),
      '[]'::jsonb
    )
  into v_total, v_items
  from counted c
  left join paged p on true
  group by c.total_count;

  with tag_counts as (
    select
      lower(ml.series_tag) as series_key,
      count(*) as cnt,
      max(ml.updated_at) as latest_at
    from private.map_marketplace_listings ml
    where ml.status = 'published'
    group by lower(ml.series_tag)
  ),
  canonical_tags as (
    select distinct on (lower(ml.series_tag))
      lower(ml.series_tag) as series_key,
      ml.series_tag as display_tag
    from private.map_marketplace_listings ml
    where ml.status = 'published'
    order by lower(ml.series_tag), ml.imports_count desc, ml.updated_at desc, ml.series_tag asc
  )
  select coalesce(
    jsonb_agg(
      ct.display_tag
      order by
        case ct.series_key
          when 'comiket' then 1
          when 'comitia' then 2
          when 'other' then 999
          else 10
        end,
        tc.cnt desc,
        tc.latest_at desc,
        ct.display_tag asc
    ),
    '[]'::jsonb
  )
  into v_series_tags
  from tag_counts tc
  join canonical_tags ct on ct.series_key = tc.series_key;

  return jsonb_build_object(
    'items', coalesce(v_items, '[]'::jsonb),
    'totalCount', coalesce(v_total, 0),
    'limit', v_limit,
    'offset', v_offset,
    'seriesTags', coalesce(v_series_tags, '[]'::jsonb)
  );
end;
$$;

revoke all on function public.list_map_marketplace(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.list_map_marketplace(text, text, integer, integer) to authenticated;

notify pgrst, 'reload schema';

commit;
