-- Reuse a hall's uploaded template backgrounds without copying private files.
begin;

create function private.list_hall_map_backgrounds(p_team_id uuid,p_hall_id uuid)
returns table(image_hash text,image_path text,background jsonb,saved_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,null,'read') or not exists(
    select 1 from public.halls h where (h.team_id,h.id)=(p_team_id,p_hall_id) and h.archived_at is null
  ) then
    raise exception 'The hall background library is unavailable.' using errcode='42501';
  end if;

  -- Revision hall IDs retain the association when a template moves or is archived.
  return query
    select distinct on (v.image_hash) v.image_hash,v.image_path,v.file->'background',v.saved_at
      from private.map_draft_versions v
      join private.map_drafts d on (d.team_id,d.id)=(v.team_id,v.draft_id)
      join storage.objects o on o.bucket_id='stallrun-map-drafts' and o.name=v.image_path
      where (v.team_id,v.hall_id)=(p_team_id,p_hall_id) and d.event_id is null
        and v.image_hash is not null and v.file ? 'background'
        and private.map_asset_image_matches(v.image_path,p_team_id,null,v.image_hash)
        and o.archived_at is null and not coalesce(o.is_delete_marker,false)
        and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when jsonb_typeof(o.metadata->'size')='number' then (o.metadata->>'size')::numeric between 1 and 8388608 else false end
      order by v.image_hash,v.saved_at desc,v.draft_id,v.revision desc;
end;
$$;

create function public.list_hall_map_backgrounds(p_team_id uuid,p_hall_id uuid)
returns table(image_hash text,image_path text,background jsonb,saved_at timestamptz)
language sql stable security invoker set search_path='' as $$
  select * from private.list_hall_map_backgrounds(p_team_id,p_hall_id);
$$;

revoke all on function private.list_hall_map_backgrounds(uuid,uuid),public.list_hall_map_backgrounds(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.list_hall_map_backgrounds(uuid,uuid),public.list_hall_map_backgrounds(uuid,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
