-- Last explicitly marked venue per member and activity.
-- Apply after members.sql and event-maps.sql.
create table private.field_presence (
  team_id uuid not null,
  event_id uuid not null,
  user_id uuid not null,
  venue_id uuid not null,
  marked_at timestamptz not null,
  primary key (team_id,event_id,user_id),
  foreign key (team_id,event_id) references public.events(team_id,id),
  foreign key (team_id,venue_id) references public.venues(team_id,id),
  foreign key (team_id,user_id) references public.team_members(team_id,user_id)
);
alter table private.field_presence enable row level security;
revoke all on private.field_presence from public,anon,authenticated;
create index field_presence_venue on private.field_presence(team_id,venue_id,event_id);
create index field_presence_member on private.field_presence(team_id,user_id);

-- The enclosing chat or notification command authorizes the caller. Marked
-- venues are scoped to the activity, never inferred from a selected map.
create function private.field_venue_members(p_team_id uuid,p_event_id uuid,p_venue_id uuid)
returns uuid[] language sql stable security invoker set search_path='' as $$
  select coalesce(array_agg(p.user_id order by p.user_id),array[]::uuid[])
  from private.field_presence p
  join public.team_members tm on (tm.team_id,tm.user_id)=(p.team_id,p.user_id) and tm.status='active'
  left join public.event_members em on (em.team_id,em.event_id,em.user_id)=(p.team_id,p.event_id,p.user_id)
  where (p.team_id,p.event_id,p.venue_id)=(p_team_id,p_event_id,p_venue_id)
    and (tm.role in ('owner','admin') or em.status='active');
$$;
revoke all on function private.field_venue_members(uuid,uuid,uuid) from public,anon,authenticated;

create function private.get_field_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_marks jsonb;
begin
  if v_user is distinct from p_expected_user_id or not private.can_read_event(p_team_id,p_event_id) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'userId',p.user_id,'displayName',tm.display_name,'venueId',v.id,'venueName',v.name,'markedAt',p.marked_at
  ) order by p.marked_at desc,p.user_id),'[]'::jsonb) into v_marks
  from private.field_presence p
  join public.venues v on (v.team_id,v.id)=(p.team_id,p.venue_id)
  join public.team_members tm on (tm.team_id,tm.user_id)=(p.team_id,p.user_id) and tm.status='active'
  left join public.event_members em on (em.team_id,em.event_id,em.user_id)=(p.team_id,p.event_id,p.user_id)
  where (p.team_id,p.event_id)=(p_team_id,p_event_id)
    and (tm.role in ('owner','admin') or em.status='active');
  return v_marks;
end;
$$;

create function private.save_field_presence(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_venue_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
begin
  if v_user is distinct from p_expected_user_id or not private.can_read_event(p_team_id,p_event_id) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not private.can_read_event(p_team_id,p_event_id) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if p_venue_id is null then
    delete from private.field_presence where (team_id,event_id,user_id)=(p_team_id,p_event_id,v_user);
    return private.get_field_presence(p_team_id,p_event_id,v_user);
  end if;
  if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id) and e.status not in ('closed','archived')) then
    raise exception 'Venue marking is closed for this activity.' using errcode='42501';
  end if;
  if not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,p_venue_id)) then
    raise exception 'Choose a published venue in this activity.' using errcode='22023';
  end if;
  insert into private.field_presence (team_id,event_id,user_id,venue_id,marked_at)
    values (p_team_id,p_event_id,v_user,p_venue_id,clock_timestamp())
  on conflict (team_id,event_id,user_id) do update set venue_id=excluded.venue_id,marked_at=excluded.marked_at;
  return private.get_field_presence(p_team_id,p_event_id,v_user);
end;
$$;

create function public.get_field_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.get_field_presence(p_team_id,p_event_id,p_expected_user_id);
$$;

create function public.save_field_presence(p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_venue_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.save_field_presence(p_team_id,p_event_id,p_expected_user_id,p_venue_id);
$$;

revoke all on function private.get_field_presence(uuid,uuid,uuid),public.get_field_presence(uuid,uuid,uuid),
  private.save_field_presence(uuid,uuid,uuid,uuid),public.save_field_presence(uuid,uuid,uuid,uuid)
  from public,anon,authenticated;
grant execute on function private.get_field_presence(uuid,uuid,uuid),public.get_field_presence(uuid,uuid,uuid),
  private.save_field_presence(uuid,uuid,uuid,uuid),public.save_field_presence(uuid,uuid,uuid,uuid)
  to authenticated;
