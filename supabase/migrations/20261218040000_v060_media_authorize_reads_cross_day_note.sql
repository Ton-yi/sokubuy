begin;
set local lock_timeout = '5s';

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
    -- The upload booth may be gone. Check each current reference's day within the path's team and event.
    note_batches as materialized (
      select team_id, event_id, has_full, allowed_days, array_agg(path) as paths
      from scoped
      where is_portal or is_staged_note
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
      -- Portal and staged booth note catalog images
      select img.path
      from note_batches nb
      join private.booth_task_notes n on (n.team_id, n.event_id) = (nb.team_id, nb.event_id)
        and n.image_paths is not null and n.image_paths <> '[]'::jsonb and n.image_paths ?| nb.paths
      join public.event_booths b on (b.team_id, b.event_id, b.id) = (n.team_id, n.event_id, n.event_booth_id)
      join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
      cross join lateral jsonb_array_elements_text(n.image_paths) img(path)
      where (nb.has_full or m.event_day = any(nb.allowed_days))
        and img.path = any(nb.paths)
      union
      -- Portal and staged joined booth catalog images
      select img.path
      from note_batches nb
      join private.task_joined_booths j on (j.team_id, j.event_id) = (nb.team_id, nb.event_id)
        and j.image_paths is not null and j.image_paths <> '[]'::jsonb and j.image_paths ?| nb.paths
      join public.event_booths b on (b.team_id, b.event_id, b.id) = (j.team_id, j.event_id, j.booth_a_id)
      join public.event_maps m on (m.team_id, m.event_id, m.id) = (b.team_id, b.event_id, b.event_map_id)
      cross join lateral jsonb_array_elements_text(j.image_paths) img(path)
      where (nb.has_full or m.event_day = any(nb.allowed_days))
        and img.path = any(nb.paths)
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

revoke all on function public.media_authorize_reads(text, text[]) from public, anon, authenticated, service_role;
grant execute on function public.media_authorize_reads(text, text[]) to authenticated;

notify pgrst, 'reload schema';
commit;
