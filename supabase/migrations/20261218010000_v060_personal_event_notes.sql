begin;
set local lock_timeout = '5s';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('stallrun-personal-note-images', 'stallrun-personal-note-images', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set name = excluded.name,
      public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

do $$
declare
  v_constraint name;
begin
  for v_constraint in select conname from pg_constraint
    where conrelid = 'private.media_objects'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ~ '\mlogical_bucket\M'
  loop
    execute format('alter table private.media_objects drop constraint %I', v_constraint);
  end loop;
  alter table private.media_objects add constraint media_objects_logical_bucket_check
    check (logical_bucket in ('stallrun-account-avatars', 'stallrun-booth-notes', 'stallrun-demand-images',
      'stallrun-event-banners', 'stallrun-event-maps', 'stallrun-field-chat', 'stallrun-field-photos',
      'stallrun-field-task-comments', 'stallrun-map-drafts', 'stallrun-personal-note-images', 'stallrun-portal-notice-images'));
end;
$$;

-- Keep path validation identical for note contents and Storage authorization.
create or replace function private.personal_event_note_image_path(
  p_owner_id uuid, p_team_id uuid, p_event_id uuid, p_path text
) returns boolean language sql immutable strict set search_path = '' as $$
  select p_path collate "C" ~ '^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/){3}[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$'
    and split_part(p_path, '/', 1) = p_owner_id::text
    and split_part(p_path, '/', 2) = p_team_id::text
    and split_part(p_path, '/', 3) = p_event_id::text
$$;

create or replace function private.personal_event_note_images_valid(
  p_owner_id uuid, p_team_id uuid, p_event_id uuid, p_images jsonb
) returns boolean language sql immutable set search_path = '' as $$
  select case
    when jsonb_typeof(p_images) is distinct from 'array' then false
    when jsonb_array_length(p_images) > 9 then false
    else (
      select count(distinct item) filter (
        where jsonb_typeof(item) = 'string'
          and private.personal_event_note_image_path(p_owner_id, p_team_id, p_event_id, item #>> '{}')
      ) = jsonb_array_length(p_images)
      from jsonb_array_elements(p_images) as images(item)
    )
  end
$$;

create or replace function private.personal_event_note_has_content(p_markdown text, p_images jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select btrim(coalesce(p_markdown, ''),
    U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> ''
    or case when jsonb_typeof(p_images) = 'array' then jsonb_array_length(p_images) > 0 else false end
$$;

create table private.personal_event_notes (
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  team_id uuid not null,
  event_id uuid not null,
  markdown text not null default '' check (char_length(markdown) <= 1000),
  images jsonb not null default '[]'::jsonb
    check (private.personal_event_note_images_valid(owner_user_id, team_id, event_id, images)),
  revision integer not null default 1 check (revision >= 1),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (owner_user_id, event_id),
  foreign key (team_id, event_id) references public.events(team_id, id) on delete cascade,
  check (private.personal_event_note_has_content(markdown, images))
);
create index personal_event_notes_event_idx on private.personal_event_notes(team_id, event_id);
create index personal_event_notes_updated_idx on private.personal_event_notes(owner_user_id, updated_at desc, event_id);
alter table private.personal_event_notes enable row level security;
revoke all on private.personal_event_notes from public, anon, authenticated, service_role;
create policy deny_clients on private.personal_event_notes for all to anon, authenticated
  using (false) with check (false);

create or replace function private.can_access_personal_event_note_image(
  p_path text, p_write boolean, p_owner text default null
) returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_path_owner uuid;
  v_team_id uuid;
  v_event_id uuid;
begin
  if v_user is null or (select auth.jwt()) -> 'is_anonymous' is distinct from 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id = v_user and not u.is_anonymous)
    or private.media_safe_path(p_path) is not true
    or p_path collate "C" !~ '^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/){3}[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(jpg|png|webp)$' then
    return false;
  end if;
  v_path_owner := split_part(p_path, '/', 1)::uuid;
  v_team_id := split_part(p_path, '/', 2)::uuid;
  v_event_id := split_part(p_path, '/', 3)::uuid;
  if v_path_owner <> v_user or private.can_enter_activity(v_team_id, v_event_id, v_user) is not true then
    return false;
  end if;
  if coalesce(p_write, false) then
    return p_owner is null or p_owner = v_user::text;
  end if;
  return p_owner is not null and p_owner = v_user::text and exists (
    select 1 from private.personal_event_notes n
    where (n.owner_user_id, n.team_id, n.event_id) = (v_user, v_team_id, v_event_id)
      and n.images ? p_path
  );
end;
$$;

create policy personal_event_note_image_select on storage.objects for select to authenticated
  using (bucket_id = 'stallrun-personal-note-images' and owner_id = (select auth.uid())::text
    and private.can_access_personal_event_note_image(name, false, owner_id));
create policy personal_event_note_image_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'stallrun-personal-note-images' and owner_id = (select auth.uid())::text
    and private.can_access_personal_event_note_image(name, true, owner_id));
create policy personal_event_note_image_delete on storage.objects for delete to authenticated
  using (bucket_id = 'stallrun-personal-note-images' and owner_id = (select auth.uid())::text
    and private.can_access_personal_event_note_image(name, true, owner_id));

create or replace function private.media_allowed(p_bucket text, p_path text, p_write boolean, p_owner text)
returns boolean language sql stable set search_path = '' as $$
  select auth.uid() is not null and private.media_safe_path(p_path) and case p_bucket
    when 'stallrun-account-avatars' then
      ((auth.jwt() ->> 'is_anonymous') = 'false' and split_part(p_path, '/', 1) = auth.uid()::text and
        case when p_write then private.account_avatar_bucket_write_path(auth.uid(), p_path)
          else p_owner = auth.uid()::text end)
      or (not p_write and (private.can_read_field_chat_avatar(p_path, p_owner) or private.can_read_account_profile_media(p_path, p_owner)))
    when 'stallrun-booth-notes' then case when p_write then private.field_photo_allowed(p_path, true) else private.can_read_booth_purchase_image(p_path) end
    when 'stallrun-demand-images' then private.field_demand_image_allowed(p_path, p_write) or
      case when p_write then private.can_upload_temporary_product_image(p_path) else private.can_read_order_note_image(p_path) end
    when 'stallrun-event-banners' then private.can_access_event_banner(p_path, p_write)
    when 'stallrun-event-maps' then ((p_write or p_owner = auth.uid()::text) and private.can_access_event_map_image(p_path, true, true))
      or (not p_write and p_path ~ '^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/){2}[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        and exists(select from public.event_maps m where m.team_id::text = split_part(p_path, '/', 1)
        and m.event_id::text = split_part(p_path, '/', 2) and m.template_snapshot #>> '{background,path}' = p_path
        and (private.can_read_event(m.team_id, m.event_id) or private.my_event_day_operation(m.team_id, m.event_id, m.event_day))))
    when 'stallrun-field-chat' then private.can_access_field_chat_image(p_path, p_write)
    when 'stallrun-field-photos' then private.field_photo_allowed(p_path, p_write)
    when 'stallrun-field-task-comments' then private.can_access_field_task_comment_image(p_path, p_write)
    when 'stallrun-map-drafts' then case when p_write then private.can_upload_map_draft_image(p_path) else
      private.can_access_map_draft_image(p_path) or exists(select from public.event_maps m
        where m.template_snapshot #>> '{background,bucket}' = p_bucket and m.template_snapshot #>> '{background,path}' = p_path
          and (private.can_read_event(m.team_id, m.event_id) or private.my_event_day_operation(m.team_id, m.event_id, m.event_day))) end
    when 'stallrun-portal-notice-images' then private.can_manage_portal_notice_image(p_path, p_write)
    when 'stallrun-personal-note-images' then private.can_access_personal_event_note_image(p_path, p_write, p_owner)
    else false end
$$;

create or replace function public.media_authorize_reads(p_bucket text, p_paths text[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_non_anon boolean := coalesce((select auth.jwt())->'is_anonymous' = 'false'::jsonb, false);
  v_result jsonb;
  v_empty constant jsonb := jsonb_build_object('objects', '[]'::jsonb, 'fallbackPaths', '[]'::jsonb);
  v_needs_owner boolean := p_bucket in ('stallrun-account-avatars', 'stallrun-event-maps', 'stallrun-personal-note-images', 'stallrun-team-assets');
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

create or replace function private.personal_event_note_actor()
returns uuid language plpgsql stable set search_path = '' as $$
declare
  v_actor uuid := private.member_actor();
begin
  if not exists (select 1 from auth.users u where u.id = v_actor and not u.is_anonymous) then
    raise insufficient_privilege;
  end if;
  return v_actor;
end;
$$;

create or replace function private.personal_event_note_json(n private.personal_event_notes)
returns jsonb language sql stable strict set search_path = '' as $$
  select jsonb_build_object(
    'teamId', n.team_id, 'eventId', n.event_id, 'markdown', n.markdown, 'images', n.images,
    'revision', n.revision, 'createdAt', n.created_at, 'updatedAt', n.updated_at
  )
$$;

create or replace function public.list_my_personal_event_notes(p_event_ids uuid[] default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor uuid := private.personal_event_note_actor();
  v_notes jsonb;
begin
  select coalesce(jsonb_agg(private.personal_event_note_json(n) order by n.updated_at desc, n.event_id), '[]'::jsonb)
  into v_notes
  from private.personal_event_notes n
  where n.owner_user_id = v_actor
    and (p_event_ids is null or n.event_id = any(p_event_ids))
    and private.can_enter_activity(n.team_id, n.event_id, v_actor);
  return jsonb_build_object('notes', v_notes);
end;
$$;

-- All mutations serialize even when the note does not exist yet. Stage 2 locks
-- events -> team_members -> event_members -> event_day_members, then rechecks
-- can_enter_activity in a separate statement. Also bind the supplied team.
create or replace function private.lock_personal_event_note(p_actor uuid, p_team_id uuid, p_event_id uuid)
returns private.personal_event_notes language plpgsql volatile set search_path = '' as $$
declare
  v_note private.personal_event_notes;
begin
  if p_team_id is null or p_event_id is null then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock(hashtextextended(
    'sokubuy.personal-event-notes/' || p_actor::text || '/' || p_event_id::text, 0));
  perform private.lock_and_verify_personal_activity_access(p_actor, array[p_event_id]);
  if not exists (select 1 from public.events e where (e.team_id, e.id) = (p_team_id, p_event_id)) then
    raise insufficient_privilege;
  end if;
  select n.* into v_note from private.personal_event_notes n
  where (n.owner_user_id, n.team_id, n.event_id) = (p_actor, p_team_id, p_event_id)
  for update;
  return v_note;
end;
$$;

-- Called under the note lock, after any change to the saved image list.
create or replace function private.discard_personal_note_images(
  p_actor uuid, p_team_id uuid, p_event_id uuid, p_paths text[]
) returns integer language plpgsql volatile set search_path = '' as $$
declare
  v_count integer;
begin
  if coalesce(cardinality(p_paths), 0) = 0 then return 0; end if;
  update private.media_objects m
    set status = 'discarded', discarded_at = coalesce(m.discarded_at, clock_timestamp())
    where m.logical_bucket = 'stallrun-personal-note-images'
      and m.owner_id = p_actor and m.status in ('pending', 'ready')
      and m.logical_path = any(p_paths)
      and private.personal_event_note_image_path(p_actor, p_team_id, p_event_id, m.logical_path)
      and not exists (
        select 1 from private.personal_event_notes n
        where (n.owner_user_id, n.team_id, n.event_id) = (p_actor, p_team_id, p_event_id)
          and n.images ? m.logical_path
      );
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.upsert_personal_event_note(
  p_team_id uuid, p_event_id uuid, p_markdown text,
  p_images jsonb default '[]'::jsonb, p_expected_revision integer default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.personal_event_note_actor();
  v_old private.personal_event_notes;
  v_saved private.personal_event_notes;
  v_removed text[];
  v_path text;
  v_deleted boolean := false;
  v_note jsonb;
begin
  if p_markdown is null or char_length(p_markdown) > 1000 or p_expected_revision < 0
    or not private.personal_event_note_images_valid(v_actor, p_team_id, p_event_id, p_images) then
    raise invalid_parameter_value;
  end if;

  v_old := private.lock_personal_event_note(v_actor, p_team_id, p_event_id);
  if p_expected_revision is not null and p_expected_revision <> coalesce(v_old.revision, 0) then
    raise exception 'Personal event note has changed.' using errcode = 'PT409';
  end if;

  -- Include legacy Storage paths in the result even when only S3 has registry rows.
  v_removed := array(
    select path from jsonb_array_elements_text(v_old.images) with ordinality as old_image(path, pos)
    where not (p_images ? path) order by pos
  );
  if not private.personal_event_note_has_content(p_markdown, p_images) then
    delete from private.personal_event_notes
    where (owner_user_id, team_id, event_id) = (v_actor, p_team_id, p_event_id);
    v_deleted := found;
  else
    for v_path in select jsonb_array_elements_text(p_images) loop
      if not private.media_object_exists('stallrun-personal-note-images', v_path, v_actor) then
        raise exception 'Personal note image has not been uploaded.' using errcode = '22023';
      end if;
    end loop;
    insert into private.personal_event_notes as n (owner_user_id, team_id, event_id, markdown, images)
      values (v_actor, p_team_id, p_event_id, p_markdown, p_images)
    on conflict (owner_user_id, event_id) do update
      set markdown = excluded.markdown, images = excluded.images,
          revision = n.revision + 1, updated_at = clock_timestamp()
    returning * into v_saved;
    v_note := private.personal_event_note_json(v_saved);
  end if;
  perform private.discard_personal_note_images(v_actor, p_team_id, p_event_id, v_removed);
  return jsonb_build_object('note', v_note, 'deleted', v_deleted, 'discardedImagePaths', v_removed);
end;
$$;

create or replace function public.delete_personal_event_note(
  p_team_id uuid, p_event_id uuid, p_expected_revision integer default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_result jsonb;
begin
  if p_expected_revision < 1 then raise invalid_parameter_value; end if;
  -- Empty save shares the same locking, revision check and image removal.
  v_result := public.upsert_personal_event_note(p_team_id, p_event_id, '', '[]'::jsonb, p_expected_revision);
  return (v_result - 'note') || jsonb_build_object('teamId', p_team_id, 'eventId', p_event_id);
end;
$$;

create or replace function public.discard_unattached_personal_note_images(
  p_team_id uuid, p_event_id uuid, p_paths text[]
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_actor uuid := private.personal_event_note_actor();
  v_count integer;
begin
  perform private.lock_personal_event_note(v_actor, p_team_id, p_event_id);
  v_count := private.discard_personal_note_images(v_actor, p_team_id, p_event_id, p_paths);
  return jsonb_build_object('discardedCount', v_count);
end;
$$;

create or replace function private.purge_team_event(p_team_id uuid, p_event_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  insert into private.event_purge_locks(team_id, event_id, transaction_id)
    values (p_team_id, p_event_id, txid_current())
    on conflict do nothing;

  -- Group 1: Settlement, reconciliation, booth receipts, purchases
  delete from private.field_settlement_transfer_permissions
    where proposal_id in (select id from private.field_settlement_proposals where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_settlement_resolutions
    where proposal_id in (select id from private.field_settlement_proposals where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_settlement_proposals where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_settlement_versions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_expense_reviews
    where receipt_id in (select id from private.field_booth_purchase_receipts where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_booth_unallocated_reviews
    where unallocated_id in (select id from private.field_booth_unallocated_items where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_booth_unallocated_items where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_purchase_members
    where receipt_id in (select id from private.field_booth_purchase_receipts where (team_id, event_id) = (p_team_id, p_event_id))
       or task_id in (select id from public.booth_tasks where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.field_booth_purchase_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_reconciliation_entries where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.settlement_lines where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.settlement_versions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.purchase_records where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 2: Notifications, comments, deferrals, chat, marks, routes, presence, assignments
  delete from private.field_push_deliveries where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_task_notifications where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_task_comment_history where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_task_comments where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_deferral_outcomes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_deferrals where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_booth_deferrals where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_deferral_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_location_marks where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_hall_mentions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_mentions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_chat_messages where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_presence where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_chat_main_grants where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_marks where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_product_edits where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_booth_action_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_presence where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.shared_field_mark_commands where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_route_command_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_route_migration_items where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_route_changes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.field_route_user_preferences
    where route_id in (select id from public.field_routes where (team_id, event_id) = (p_team_id, p_event_id));
  delete from public.field_routes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.field_task_assignments where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 3: Customer portal, AI cache/usage, event-scoped media metadata
  delete from private.tweet_ai_usage_events where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.tweet_ai_parse_cache where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_chat_permissions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_chat_uploads where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_demand_uploads where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_events where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_links where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_intake_visits
    where intake_id in (select id from private.customer_portal_intake_links where (team_id, event_id) = (p_team_id, p_event_id));
  delete from private.customer_portal_intake_links where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_event_settings where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_portal_profiles where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_customer_identities where (team_id, event_id) = (p_team_id, p_event_id);
  -- Mark event-scoped media objects as discarded so object keys stay available
  -- for asynchronous S3/Storage cleanup while immediately hiding them from views.
  update private.media_objects
    set status = 'discarded',
        discarded_at = coalesce(discarded_at, now())
    where status in ('pending', 'ready') and (
      (team_id, event_id) = (p_team_id, p_event_id)
      or (logical_bucket = 'stallrun-event-banners' and logical_path like p_team_id::text || '/' || p_event_id::text || '/%')
      or (logical_bucket = 'stallrun-personal-note-images' and (
        logical_path like '%/' || p_team_id::text || '/' || p_event_id::text || '/%'
        or logical_path in (
          select jsonb_array_elements_text(n.images) from private.personal_event_notes n
          where (n.team_id, n.event_id) = (p_team_id, p_event_id)
        )
      ))
      or id in (select e.banner_media_id from public.events e
        where (e.team_id, e.id) = (p_team_id, p_event_id) and e.banner_media_id is not null)
    );
  delete from private.personal_event_notes where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 4: Tasks, source requests, demands, booth details/notes, joined booths
  delete from private.task_booth_request_edits where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.booth_tasks where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.source_requests where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.import_batches where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.customer_demands where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_booth_catalog_exclusions where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_booth_circles where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.booth_task_notes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_joined_order_note_images where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_joined_booth_customer_notes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_joined_booth_details where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_order_note_images where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_booth_customer_notes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.demand_booth_details where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.task_joined_booths where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 5: Maps, booths, event-scoped drafts & detached templates (team templates untouched)
  delete from public.event_booths where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_map_replacements where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_maps where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_map_halls where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_map_templates where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_map_venues where (team_id, event_id) = (p_team_id, p_event_id);

  delete from private.map_draft_publications
    where (team_id, draft_id) in (
      select team_id, id from private.map_drafts where (team_id, event_id) = (p_team_id, p_event_id)
    );
  update private.map_drafts
    set source_template_id = null, source_template_revision = null, source_applied_at = null
    where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.map_draft_versions
    where (team_id, draft_id) in (
      select team_id, id from private.map_drafts where (team_id, event_id) = (p_team_id, p_event_id)
    );
  delete from private.map_drafts where (team_id, event_id) = (p_team_id, p_event_id);

  delete from public.template_versions
    where (team_id, template_id) in (
      select team_id, id from public.map_templates where (team_id, event_id) = (p_team_id, p_event_id)
    );
  delete from public.map_templates where (team_id, event_id) = (p_team_id, p_event_id);

  -- Group 6: Chat rooms, days, members, access, receipts, event row
  delete from private.field_chat_rooms where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_day_visibility where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_day_members where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_day_invites where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_days where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_members where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_invitations where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.access_passphrases where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_creation_passphrases where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.activity_initial_days where event_id = p_event_id;
  delete from private.activity_initial_hours where event_id = p_event_id;
  delete from private.activity_initial_members where event_id = p_event_id;
  delete from private.activity_initial_hall_plans where event_id = p_event_id;
  delete from private.event_priority_mode_inits where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_initial_status_inits where (team_id, event_id) = (p_team_id, p_event_id);
  insert into private.deleted_event_operation_tombstones(user_id, operation_id, kind, deleted_team_id, deleted_event_id)
    select r.user_id, r.operation_id, 'bootstrap', r.team_id, r.event_id
    from private.bootstrap_receipts r
    where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    on conflict do nothing;
  insert into private.deleted_event_operation_tombstones(user_id, operation_id, kind, deleted_team_id, deleted_event_id)
    select r.user_id, r.operation_id, 'event_create', r.team_id, r.event_id
    from private.event_creation_receipts r
    where (r.team_id, r.event_id) = (p_team_id, p_event_id)
    on conflict do nothing;
  delete from private.bootstrap_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.event_creation_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.map_asset_command_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from private.member_command_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.operation_receipts where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.event_changes where (team_id, event_id) = (p_team_id, p_event_id);
  delete from public.events where (team_id, id) = (p_team_id, p_event_id);

  delete from private.event_purge_locks
    where (team_id, event_id, transaction_id) = (p_team_id, p_event_id, txid_current());
end;
$$;

revoke all on function
  private.personal_event_note_image_path(uuid, uuid, uuid, text),
  private.personal_event_note_images_valid(uuid, uuid, uuid, jsonb),
  private.personal_event_note_has_content(text, jsonb),
  private.personal_event_note_actor(),
  private.personal_event_note_json(private.personal_event_notes),
  private.lock_personal_event_note(uuid, uuid, uuid),
  private.discard_personal_note_images(uuid, uuid, uuid, text[]),
  private.can_access_personal_event_note_image(text, boolean, text),
  private.media_allowed(text, text, boolean, text),
  private.purge_team_event(uuid, uuid),
  public.list_my_personal_event_notes(uuid[]),
  public.upsert_personal_event_note(uuid, uuid, text, jsonb, integer),
  public.delete_personal_event_note(uuid, uuid, integer),
  public.discard_unattached_personal_note_images(uuid, uuid, text[]),
  public.media_authorize_reads(text, text[])
from public, anon, authenticated, service_role;

grant execute on function
  private.can_access_personal_event_note_image(text, boolean, text),
  public.list_my_personal_event_notes(uuid[]),
  public.upsert_personal_event_note(uuid, uuid, text, jsonb, integer),
  public.delete_personal_event_note(uuid, uuid, integer),
  public.discard_unattached_personal_note_images(uuid, uuid, text[]),
  public.media_authorize_reads(text, text[])
to authenticated;

notify pgrst, 'reload schema';
commit;
