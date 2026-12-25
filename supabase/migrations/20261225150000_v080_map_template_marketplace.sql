-- Wave E3 (v0.8.0): Cross-team Map Template Marketplace.
-- Purely additive table + SECURITY DEFINER RPCs + media read authorization extension.
-- Zero modifications to C109 field hot tables (booth_tasks, purchase_records, event_booths, field_snapshot).
begin;

-- ============================================================================
-- 1. Private Marketplace Listings Table (RLS deny_clients)
-- ============================================================================

create table private.map_marketplace_listings (
  id uuid primary key default gen_random_uuid(),
  source_team_id uuid references public.teams(id) on delete set null,
  source_draft_id uuid,
  publisher_team_name text not null check (length(btrim(publisher_team_name)) between 1 and 200),
  title text not null check (length(btrim(title)) between 1 and 200),
  description text not null default '' check (length(description) <= 1000),
  venue_name text not null default '' check (length(venue_name) <= 200),
  hall_name text not null default '' check (length(hall_name) <= 120),
  series_tag text not null default 'other' check (series_tag in ('comiket', 'comitia', 'other')),
  booth_count integer not null default 0 check (booth_count >= 0),
  map_booth_hyphenated boolean not null default true,
  template_payload jsonb not null,
  background_bucket text check (background_bucket is null or background_bucket = 'stallrun-map-drafts'),
  background_path text,
  background_meta jsonb,
  version integer not null default 1 check (version > 0),
  imports_count integer not null default 0 check (imports_count >= 0),
  status text not null default 'published' check (status in ('published', 'unpublished')),
  published_by uuid references auth.users(id) on delete set null,
  moderated_by uuid references auth.users(id) on delete set null,
  moderated_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check ((background_bucket is null) = (background_path is null)),
  check ((background_path is null and background_meta is null) or (background_path is not null and background_meta is not null))
);

create unique index map_marketplace_listings_source_key
  on private.map_marketplace_listings(source_team_id, source_draft_id)
  where source_team_id is not null and source_draft_id is not null;

create index map_marketplace_listings_published_idx
  on private.map_marketplace_listings(series_tag, imports_count desc, updated_at desc)
  where status = 'published';

create index map_marketplace_listings_bg_path_idx
  on private.map_marketplace_listings(background_path)
  where status = 'published' and background_path is not null;

create index if not exists map_draft_versions_image_path_idx
  on private.map_draft_versions(image_path)
  where image_path is not null;

alter table private.map_marketplace_listings enable row level security;
revoke all on private.map_marketplace_listings from public, anon, authenticated;
create policy map_marketplace_listings_deny_clients
  on private.map_marketplace_listings
  for all to anon, authenticated
  using (false) with check (false);

-- ============================================================================
-- 2. Private Helpers & Media Authorization Extensions
-- ============================================================================

create or replace function private.is_platform_super_admin_user(p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_user_id is not null
    and exists (
      select 1 from private.platform_super_admins psa where psa.user_id = p_user_id
    );
$$;

create or replace function private.is_team_owner_or_admin(p_team_id uuid, p_user_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_team_id is not null
    and p_user_id is not null
    and exists (
      select 1
      from public.team_members tm
      where tm.team_id = p_team_id
        and tm.user_id = p_user_id
        and tm.status = 'active'
        and tm.membership_kind = 'member'
        and tm.role in ('owner', 'admin')
    );
$$;

create or replace function private.marketplace_escape_like(p_input text)
returns text language sql immutable strict set search_path = '' as $$
  select replace(replace(replace(p_input, '\', '\\'), '%', '\%'), '_', '\_');
$$;

-- Allow cross-team template image paths ONLY when p_team already holds an authorized
-- map_draft_versions row pointing to that exact (image_path, image_hash) via marketplace import.
create or replace function private.map_asset_image_matches(p_path text, p_team uuid, p_event uuid, p_hash text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case
    when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
      and split_part(p_path, '/', 4) = p_hash
    then (
      split_part(p_path, '/', 2) = p_team::text
      and (split_part(p_path, '/', 3) = 'template' or (p_event is not null and split_part(p_path, '/', 3) = p_event::text))
    ) or (
      split_part(p_path, '/', 3) = 'template'
      and exists (
        select 1
        from private.map_draft_versions v
        where v.team_id = p_team
          and v.image_path = p_path
          and v.image_hash = p_hash
      )
    )
    else false
  end;
$$;

-- Extend stallrun-map-drafts read authorization (used by BOTH media_authorize_reads & Storage RLS):
--   1. Original team/event ownership & activity read rules;
--   2. Any signed-in non-anonymous user reading a currently published marketplace listing's background;
--   3. Cross-team imported templates & activity maps reading their referenced background even after unpublish.
create or replace function private.can_access_map_draft_image(p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select case
    when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
    then private.map_asset_capability(split_part(p_path, '/', 2)::uuid, nullif(split_part(p_path, '/', 3), 'template')::uuid, 'read')
      or (
        split_part(p_path, '/', 3) = 'template'
        and coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false)
        and exists (
          select 1
          from private.map_marketplace_listings ml
          where ml.status = 'published'
            and ml.background_bucket = 'stallrun-map-drafts'
            and ml.background_path = p_path
        )
      )
      or (
        split_part(p_path, '/', 3) = 'template'
        and exists (
          select 1
          from private.map_draft_versions v
          join private.map_drafts d on (d.team_id, d.id) = (v.team_id, v.draft_id)
          where v.image_path = p_path
            and d.archived_at is null
            and (
              d.event_id is null
              or d.source_template_id is null
              or exists (
                select 1
                from private.event_map_halls c
                where (c.team_id, c.event_id, c.hall_id, c.draft_id) = (d.team_id, d.event_id, d.hall_id, d.id)
                  and c.event_day is not distinct from d.event_day
              )
            )
            and private.map_asset_capability(d.team_id, d.event_id, 'read')
        )
      )
      or (
        split_part(p_path, '/', 3) = 'template'
        and exists (
          select 1
          from private.activity_map_templates p
          join private.map_draft_versions v on (v.team_id, v.draft_id, v.revision) = (p.team_id, p.template_id, p.template_revision)
          where v.image_path = p_path
            and p.removed_at is null
            and private.map_asset_capability(p.team_id, p.event_id, 'write')
        )
      )
    else false
  end;
$$;

revoke all on function
  private.is_platform_super_admin_user(uuid),
  private.is_team_owner_or_admin(uuid, uuid),
  private.marketplace_escape_like(text),
  private.map_asset_image_matches(text, uuid, uuid, text)
from public, anon, authenticated;

-- ============================================================================
-- 3. Public SECURITY DEFINER Marketplace RPCs (authenticated only)
-- ============================================================================

create or replace function public.publish_team_map_to_marketplace(
  p_team_id uuid,
  p_draft_id uuid,
  p_title text,
  p_description text default '',
  p_venue_name text default '',
  p_hall_name text default '',
  p_series_tag text default 'other'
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

  -- Strictly verify background image belongs to the publishing team's stallrun-map-drafts prefix.
  if v_version.image_path is not null then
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
    'canUnpublish', (v_is_super_admin or true)
  );
end;
$$;

create or replace function public.unpublish_marketplace_map(p_listing_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_listing private.map_marketplace_listings%rowtype;
  v_is_super_admin boolean;
  v_is_team_manager boolean;
begin
  if p_listing_id is null then
    raise exception 'Invalid marketplace listing ID.' using errcode = '22023';
  end if;

  select * into v_listing
  from private.map_marketplace_listings ml
  where ml.id = p_listing_id
  for update;

  if not found then
    raise exception 'Marketplace listing not found.' using errcode = 'P0002';
  end if;

  v_is_super_admin := private.is_platform_super_admin_user(v_actor);
  v_is_team_manager := v_listing.source_team_id is not null and private.is_team_owner_or_admin(v_listing.source_team_id, v_actor);
  if not (v_is_super_admin or v_is_team_manager) then
    raise exception 'Not authorized to unpublish this marketplace map.' using errcode = '42501';
  end if;

  update private.map_marketplace_listings ml
  set status = 'unpublished',
      moderated_by = case when v_is_super_admin and not v_is_team_manager then v_actor else ml.moderated_by end,
      moderated_at = case when v_is_super_admin and not v_is_team_manager then clock_timestamp() else ml.moderated_at end,
      updated_at = clock_timestamp()
  where ml.id = p_listing_id
  returning * into v_listing;

  return jsonb_build_object(
    'id', v_listing.id,
    'status', v_listing.status,
    'updatedAt', v_listing.updated_at
  );
end;
$$;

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
  v_series text := lower(btrim(coalesce(p_series_tag, 'all')));
  v_search text := btrim(coalesce(p_search, ''));
  v_pattern text;
  v_total integer;
  v_items jsonb;
begin
  if v_series not in ('all', 'comiket', 'comitia', 'other') then
    raise exception 'Invalid series filter.' using errcode = '22023';
  end if;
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
      and (v_series = 'all' or ml.series_tag = v_series)
      and (
        v_pattern is null
        or ml.title ilike v_pattern escape '\'
        or ml.venue_name ilike v_pattern escape '\'
        or ml.hall_name ilike v_pattern escape '\'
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

  return jsonb_build_object(
    'items', coalesce(v_items, '[]'::jsonb),
    'totalCount', coalesce(v_total, 0),
    'limit', v_limit,
    'offset', v_offset
  );
end;
$$;

create or replace function public.get_map_marketplace_detail(p_listing_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
  v_is_super_admin boolean := private.is_platform_super_admin_user(v_actor);
  v_listing private.map_marketplace_listings%rowtype;
  v_can_unpublish boolean;
begin
  if p_listing_id is null then
    raise exception 'Invalid marketplace listing ID.' using errcode = '22023';
  end if;

  select * into v_listing
  from private.map_marketplace_listings ml
  where ml.id = p_listing_id;

  if not found then
    raise exception 'Marketplace listing not found.' using errcode = 'P0002';
  end if;

  v_can_unpublish := v_is_super_admin
    or (v_listing.source_team_id is not null and private.is_team_owner_or_admin(v_listing.source_team_id, v_actor));
  if v_listing.status <> 'published' and not v_can_unpublish then
    raise exception 'Marketplace listing not found.' using errcode = 'P0002';
  end if;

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
    'canUnpublish', v_can_unpublish,
    'templatePayload', v_listing.template_payload
  );
end;
$$;

create or replace function public.import_marketplace_map_to_team(
  p_listing_id uuid,
  p_target_team_id uuid,
  p_venue_id uuid default null,
  p_hall_id uuid default null,
  p_custom_name text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid;
  v_listing private.map_marketplace_listings%rowtype;
  v_location jsonb := null;
  v_name text;
  v_file jsonb;
  v_image_path text := null;
  v_image_hash text := null;
  v_target_image_path text := null;
  v_s3_media private.media_objects%rowtype;
  v_draft_id uuid := gen_random_uuid();
  v_op_id uuid := gen_random_uuid();
  v_now timestamptz := clock_timestamp();
  v_version private.map_draft_versions%rowtype;
  v_imports_count integer;
begin
  if p_listing_id is null or p_target_team_id is null then
    raise exception 'Invalid listing or target team ID.' using errcode = '22023';
  end if;

  v_actor := private.lock_map_asset_scope(p_target_team_id, null, 'write');

  select * into v_listing
  from private.map_marketplace_listings ml
  where ml.id = p_listing_id
    and ml.status = 'published'
  for update;
  if not found then
    raise exception 'Marketplace listing is unavailable.' using errcode = 'P0002';
  end if;

  if p_hall_id is not null then
    v_location := private.map_library_hall_location(p_target_team_id, p_hall_id, true);
    if p_venue_id is not null and (v_location->>'venueId')::uuid <> p_venue_id then
      raise exception 'Selected hall does not belong to the selected venue.' using errcode = '22023';
    end if;
  elsif p_venue_id is not null then
    raise exception 'Choose a hall within the selected venue or leave both empty.' using errcode = '22023';
  end if;

  v_name := regexp_replace(coalesce(nullif(btrim(coalesce(p_custom_name, '')), ''), v_listing.title), '^[[:space:]]+|[[:space:]]+$', '', 'g');
  if length(v_name) not between 1 and 200 or v_name collate "C" ~ '[[:cntrl:]]' then
    raise exception 'Invalid custom template name.' using errcode = '22023';
  end if;

  v_file := jsonb_set(v_listing.template_payload, '{name}', to_jsonb(v_name), true);
  if v_listing.background_path is not null
    and v_listing.background_bucket = 'stallrun-map-drafts' then
    v_image_hash := split_part(v_listing.background_path, '/', 4);
    v_target_image_path := p_target_team_id::text || '/' || p_target_team_id::text || '/template/' || v_image_hash;
    if private.map_library_image_available('stallrun-map-drafts', v_target_image_path) then
      v_image_path := v_target_image_path;
    elsif private.map_library_image_available('stallrun-map-drafts', v_listing.background_path) then
      select * into v_s3_media
      from private.media_objects m
      where m.logical_bucket = 'stallrun-map-drafts'
        and m.logical_path = v_listing.background_path
        and m.provider = 's3'
        and m.status = 'ready'
      limit 1;
      if found then
        insert into private.media_objects (
          logical_bucket, logical_path, provider, storage_bucket, object_key,
          region, storage_class, owner_id, team_id, mime_type, byte_size,
          sha256, etag, status, verified_at
        ) values (
          'stallrun-map-drafts', v_target_image_path, v_s3_media.provider, v_s3_media.storage_bucket, v_s3_media.object_key,
          v_s3_media.region, v_s3_media.storage_class, v_actor, p_target_team_id, v_s3_media.mime_type, v_s3_media.byte_size,
          v_s3_media.sha256, v_s3_media.etag, 'ready', v_now
        ) on conflict (logical_bucket, logical_path) do nothing;
        v_image_path := v_target_image_path;
      else
        raise exception 'Target team background copy is required before importing this marketplace map.' using errcode = '23503';
      end if;
    else
      v_file := v_file - 'background';
      v_image_path := null;
      v_image_hash := null;
    end if;
  else
    v_file := v_file - 'background';
    v_image_path := null;
    v_image_hash := null;
  end if;

  perform private.validate_map_draft_file(v_file, v_location);

  insert into private.map_drafts (
    owner_id, team_id, id, event_id, revision, created_at, hall_id
  ) values (
    v_actor, p_target_team_id, v_draft_id, null, 1, v_now, p_hall_id
  );

  insert into private.map_draft_versions (
    owner_id, team_id, draft_id, revision, operation_id,
    file, location, image_hash, image_path, saved_by, saved_at, hall_id
  ) values (
    v_actor, p_target_team_id, v_draft_id, 1, v_op_id,
    v_file, v_location, v_image_hash, v_image_path, v_actor, v_now, p_hall_id
  )
  returning * into v_version;

  if v_listing.source_team_id is distinct from p_target_team_id then
    update private.map_marketplace_listings ml
    set imports_count = ml.imports_count + 1
    where ml.id = v_listing.id
    returning ml.imports_count into v_imports_count;
  else
    v_imports_count := v_listing.imports_count;
  end if;

  return jsonb_build_object(
    'draft', private.map_draft_row(v_version),
    'listingId', v_listing.id,
    'importsCount', v_imports_count
  );
end;
$$;

revoke all on function
  public.publish_team_map_to_marketplace(uuid, uuid, text, text, text, text, text),
  public.unpublish_marketplace_map(uuid),
  public.list_map_marketplace(text, text, integer, integer),
  public.get_map_marketplace_detail(uuid),
  public.import_marketplace_map_to_team(uuid, uuid, uuid, uuid, text)
from public, anon, authenticated;

grant execute on function
  public.publish_team_map_to_marketplace(uuid, uuid, text, text, text, text, text),
  public.unpublish_marketplace_map(uuid),
  public.list_map_marketplace(text, text, integer, integer),
  public.get_map_marketplace_detail(uuid),
  public.import_marketplace_map_to_team(uuid, uuid, uuid, uuid, text)
to authenticated;

commit;
