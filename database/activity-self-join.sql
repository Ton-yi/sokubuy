-- Let formal team members preview and opt into selected activities.
begin;

create function private.can_join_team_activity(p_team_id uuid,p_event_id uuid,p_user_id uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(
    select 1 from public.events e
    join public.team_members m on (m.team_id,m.user_id)=(e.team_id,p_user_id)
    where (e.team_id,e.id)=(p_team_id,p_event_id)
      and e.membership_mode='selected' and e.status in ('draft','prepared','active')
      and m.status='active' and m.membership_kind='member'
      and not exists(select 1 from public.event_members em
        where (em.team_id,em.event_id,em.user_id)=(p_team_id,p_event_id,p_user_id))
      and not exists(select 1 from private.event_day_members d
        where (d.team_id,d.event_id,d.user_id)=(p_team_id,p_event_id,p_user_id) and not d.active)
  );
$$;
revoke all on function private.can_join_team_activity(uuid,uuid,uuid) from public,anon,authenticated;

create or replace function private.list_team_activity_directory(p_team_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_name text; v_role text; v_events jsonb;
begin
  select t.name,m.role into v_name,v_role
  from public.teams t join public.team_members m on (m.team_id,m.user_id)=(t.id,v_user)
  where t.id=p_team_id and m.status='active' and m.membership_kind='member';
  if not found then raise exception 'The team directory is unavailable.' using errcode='42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'name',e.name,'status',e.status,'startsAt',e.starts_at,
    'days',coalesce((select jsonb_agg(d.day order by d.day) from public.event_days d
      where (d.team_id,d.event_id)=(e.team_id,e.id)),'[]'::jsonb),
    'locations',coalesce((
      select jsonb_agg(jsonb_build_object('venueName',v.name,'hallNames',location.halls) order by v.name,v.id)
      from public.venues v join (
        select place.venue_id,coalesce(jsonb_agg(distinct place.hall_name order by place.hall_name)
          filter (where place.hall_name is not null),'[]'::jsonb) as halls
        from (
          select a.venue_id,null::text as hall_name from private.activity_map_venues a
            where (a.team_id,a.event_id)=(e.team_id,e.id)
          union all
          select h.venue_id,h.name from public.halls h join (
            select c.hall_id from private.event_map_halls c where (c.team_id,c.event_id)=(e.team_id,e.id)
            union
            select m.hall_id from public.event_maps m where (m.team_id,m.event_id)=(e.team_id,e.id)
          ) linked on linked.hall_id=h.id
          where h.team_id=e.team_id and h.archived_at is null
        ) place group by place.venue_id
      ) location on location.venue_id=v.id
      where v.team_id=e.team_id and v.archived_at is null
    ),'[]'::jsonb),
    'canEnter',private.has_full_event_access(e.team_id,e.id,v_user) or private.has_day_event_access(e.team_id,e.id,v_user),
    'canManage',private.can_manage_event(e.team_id,e.id),'membershipMode',e.membership_mode,
    'canJoin',private.can_join_team_activity(e.team_id,e.id,v_user))
    order by e.starts_at nulls last,e.name,e.id),'[]'::jsonb) into v_events
  from public.events e where e.team_id=p_team_id;
  return jsonb_build_object('teamId',p_team_id,'teamName',v_name,'teamRole',v_role,
    'canManage',v_role in ('owner','admin'),'events',v_events);
end $$;

create function private.join_team_activity(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid:=private.member_actor(); v_team_role text;
begin
  -- Check membership before locking a caller-provided activity, then check it
  -- again under the same locks used by membership changes and revocations.
  if not exists(select 1 from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_user)
    and m.status='active' and m.membership_kind='member') then
    raise exception 'The activity is unavailable for joining.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  select m.role into v_team_role from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_user)
    and m.status='active' and m.membership_kind='member';
  if not found then raise exception 'The activity is unavailable for joining.' using errcode='42501'; end if;

  if not private.has_full_event_access(p_team_id,p_event_id,v_user) then
    if not private.can_join_team_activity(p_team_id,p_event_id,v_user) then
      raise exception 'The activity is unavailable for joining.' using errcode='42501';
    end if;
    insert into public.event_members(team_id,event_id,user_id,role,status)
      values(p_team_id,p_event_id,v_user,case when v_team_role='guest' then 'viewer' else 'runner' end,'active');
  end if;
  return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id);
end $$;

create function public.join_team_activity(p_team_id uuid,p_event_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.join_team_activity(p_team_id,p_event_id);
$$;
revoke all on function private.join_team_activity(uuid,uuid),public.join_team_activity(uuid,uuid)
  from public,anon,authenticated;
grant execute on function private.join_team_activity(uuid,uuid),public.join_team_activity(uuid,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
