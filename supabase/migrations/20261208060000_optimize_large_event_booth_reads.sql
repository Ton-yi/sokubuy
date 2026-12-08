begin;

-- The composite FK on event_booths pins each booth to exactly one map. event_maps
-- already restricts SELECT to full-event members and authorized operating days.
alter policy event_member_read on public.event_booths using (
  event_map_id in (select m.id from public.event_maps m)
);

create function public.list_event_map_booths(p_team_id uuid, p_event_id uuid, p_map_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  map_day date;
begin
  perform private.member_actor();
  select m.event_day into map_day from public.event_maps m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id);
  if not found or not coalesce(private.can_read_event(p_team_id,p_event_id)
      or private.my_event_day_operation(p_team_id,p_event_id,map_day),false) then
    raise exception 'Map is unavailable.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'code',b.normalized_booth_code,'geometry',b.geometry)
    order by b.normalized_booth_code,b.id),'[]'::jsonb)
    from public.event_booths b where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,p_map_id));
end;
$$;
revoke all on function public.list_event_map_booths(uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.list_event_map_booths(uuid,uuid,uuid) to authenticated;
commit;
