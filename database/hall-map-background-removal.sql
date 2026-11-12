-- Removing a hall library entry preserves the image and every map reference.
begin;

create table private.hall_map_background_removals (
  team_id uuid not null,
  hall_id uuid not null,
  image_hash text not null check (image_hash ~ '^[0-9a-f]{64}$'),
  primary key(team_id,hall_id,image_hash),
  foreign key(team_id,hall_id) references public.halls(team_id,id)
);
alter table private.hall_map_background_removals enable row level security;
revoke all on private.hall_map_background_removals from public,anon,authenticated;

create or replace function private.list_hall_map_backgrounds(p_team_id uuid,p_hall_id uuid)
returns table(image_hash text,image_path text,background jsonb,saved_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,null,'read') or not exists(
    select 1 from public.halls h where (h.team_id,h.id)=(p_team_id,p_hall_id) and h.archived_at is null
  ) then
    raise exception 'The hall background library is unavailable.' using errcode='42501';
  end if;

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
        and not exists(select 1 from private.hall_map_background_removals r
          where (r.team_id,r.hall_id,r.image_hash)=(v.team_id,v.hall_id,v.image_hash))
      order by v.image_hash,v.saved_at desc,v.draft_id,v.revision desc;
end;
$$;

create function private.delete_hall_map_background(p_team_id uuid,p_hall_id uuid,p_image_hash text,p_operation_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.lock_map_asset_scope(p_team_id,null,'catalogue');
  v_payload jsonb:=jsonb_build_object('hallId',p_hall_id,'imageHash',p_image_hash);
  v_result jsonb;
begin
  if p_hall_id is null or p_image_hash is null or p_image_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Choose a hall and a library image.' using errcode='22023';
  end if;
  v_result:=private.map_asset_replay(p_team_id,p_operation_id,v_actor,'delete_hall_map_background',v_payload);
  if v_result is not null then return v_result; end if;

  perform 1 from public.halls h where (h.team_id,h.id)=(p_team_id,p_hall_id) and h.archived_at is null for key share;
  if not found then raise exception 'The team hall is unavailable.' using errcode='42501'; end if;
  if not exists(select 1 from private.hall_map_background_removals r
      where (r.team_id,r.hall_id,r.image_hash)=(p_team_id,p_hall_id,p_image_hash))
    and not exists(select 1 from private.list_hall_map_backgrounds(p_team_id,p_hall_id) b where b.image_hash=p_image_hash) then
    raise exception 'The hall background is no longer available.' using errcode='23503';
  end if;

  insert into private.hall_map_background_removals(team_id,hall_id,image_hash) values(p_team_id,p_hall_id,p_image_hash)
    on conflict do nothing;
  v_result:=v_payload||jsonb_build_object('teamId',p_team_id,'removed',true);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,payload,result)
    values(p_team_id,p_operation_id,v_actor,'delete_hall_map_background',v_payload,v_result);
  return v_result;
end;
$$;

create function public.delete_hall_map_background(p_team_id uuid,p_hall_id uuid,p_image_hash text,p_operation_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.delete_hall_map_background(p_team_id,p_hall_id,p_image_hash,p_operation_id);
$$;

revoke all on function private.delete_hall_map_background(uuid,uuid,text,uuid),public.delete_hall_map_background(uuid,uuid,text,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.delete_hall_map_background(uuid,uuid,text,uuid),public.delete_hall_map_background(uuid,uuid,text,uuid)
  to authenticated;

notify pgrst,'reload schema';
commit;
