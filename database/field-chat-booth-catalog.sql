-- Read only the booth labels needed by chat, including booths with no requests.
begin;

create function private.list_field_chat_booths(p_team_id uuid,p_event_id uuid,p_after uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_full_access boolean:=private.has_full_event_access(p_team_id,p_event_id,v_actor);
  v_page_size constant integer:=1000;
  v_result jsonb;
begin
  if not v_full_access and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;

  -- Restrict maps first so the cursor and neighboring rows cannot expose other dates.
  with maps as materialized (
    select m.id,m.event_day,h.name hall_name
    from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    where (m.team_id,m.event_id)=(p_team_id,p_event_id)
      and (v_full_access or private.can_operate_event_day(p_team_id,p_event_id,v_actor,m.event_day))
  ), page as materialized (
    select b.id,b.normalized_booth_code code,m.id map_id,m.event_day,m.hall_name,j.id joined_id,
      other.normalized_booth_code other_code
    from maps m
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,m.id)
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id,j.booth_a_id)=(p_team_id,p_event_id,m.id,b.id)
    left join public.event_booths other on (other.team_id,other.event_id,other.event_map_id,other.id)=(p_team_id,p_event_id,m.id,j.booth_b_id)
    where (p_after is null or b.id>p_after) and not exists (
      select 1 from private.task_joined_booths pair
      where (pair.team_id,pair.event_id,pair.event_map_id,pair.booth_b_id)=(p_team_id,p_event_id,m.id,b.id))
    order by b.id limit v_page_size+1
  ), batch as materialized (
    select * from page order by id limit v_page_size
  )
  select jsonb_build_object(
    'booths',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'code',case when batch.other_code is null then batch.code else batch.code||'b' end,
        'mapId',batch.map_id,'hallName',batch.hall_name,'name',c.booth_name,
        'aliases',case when batch.other_code is not null then jsonb_build_array(batch.code,batch.other_code) end
      ))||jsonb_build_object('eventDay',batch.event_day) order by batch.id)
      from batch left join private.activity_booth_circles c
        on (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,batch.id)
        and c.joined_booth_id is not distinct from batch.joined_id),'[]'::jsonb),
    'next',case when (select count(*) from page)>v_page_size then (select id from batch order by id desc limit 1) end
  ) into v_result;
  return v_result;
end;
$$;

create function public.list_field_chat_booths(p_team_id uuid,p_event_id uuid,p_after uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_booths(p_team_id,p_event_id,p_after);
$$;

revoke all on function private.list_field_chat_booths(uuid,uuid,uuid),public.list_field_chat_booths(uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.list_field_chat_booths(uuid,uuid,uuid),public.list_field_chat_booths(uuid,uuid,uuid)
  to authenticated;

notify pgrst,'reload schema';
commit;
