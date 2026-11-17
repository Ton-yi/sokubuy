-- Shared map pins are independent of purchase status and hall presence.
begin;

create table private.field_booth_marks (
  team_id uuid not null,
  event_id uuid not null,
  booth_id uuid not null,
  user_id uuid not null,
  marked_at timestamptz not null default clock_timestamp(),
  primary key (team_id,event_id,booth_id,user_id),
  foreign key (team_id,event_id,booth_id) references public.event_booths(team_id,event_id,id) on delete cascade,
  foreign key (team_id,user_id) references public.team_members(team_id,user_id) on delete cascade
);
alter table private.field_booth_marks enable row level security;
revoke all on private.field_booth_marks from public,anon,authenticated,service_role;
create index field_booth_marks_member on private.field_booth_marks(team_id,user_id);

create function private.get_field_booth_marks(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_map_id uuid
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_day date;
begin
  select m.event_day into v_day from public.event_maps m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id);
  if not found or v_user is distinct from p_expected_user_id
    or not private.can_operate_event_day(p_team_id,p_event_id,v_user,v_day) then
    raise exception 'The activity map is unavailable.' using errcode='42501';
  end if;

  -- If two marked halves later become a joined booth, treat them as one pin.
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'boothId',visible.booth_id,'userId',visible.user_id,'markedAt',visible.marked_at)
      order by visible.marked_at desc,visible.booth_id,visible.user_id),'[]'::jsonb)
    from (
      select coalesce(joined.booth_a_id,b.id) booth_id,pin.user_id,max(pin.marked_at) marked_at
      from public.event_booths b
      join private.field_booth_marks pin on (pin.team_id,pin.event_id,pin.booth_id)=(b.team_id,b.event_id,b.id)
      join private.event_day_participants(p_team_id,p_event_id,v_day) m on m.user_id=pin.user_id
      left join private.task_joined_booths joined
        on (joined.team_id,joined.event_id,joined.event_map_id,joined.booth_b_id)=(b.team_id,b.event_id,b.event_map_id,b.id)
      where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,p_map_id)
      group by coalesce(joined.booth_a_id,b.id),pin.user_id
    ) visible);
end;
$$;

create function private.set_field_booth_mark(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_map_id uuid,p_booth_id uuid,p_marked boolean
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid:=private.member_actor();
  v_day date;
  v_booth uuid;
  v_other uuid;
begin
  if v_user is distinct from p_expected_user_id then
    raise exception 'The activity map is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  select m.event_day into v_day from public.event_maps m
    where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id) for share;
  if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_user,v_day) then
    raise exception 'The activity map is unavailable.' using errcode='42501';
  end if;
  if p_marked is null or not exists(select 1 from public.event_booths b
    where (b.team_id,b.event_id,b.event_map_id,b.id)=(p_team_id,p_event_id,p_map_id,p_booth_id)) then
    raise exception 'Choose a booth on this map.' using errcode='22023';
  end if;

  select joined.booth_a_id,joined.booth_b_id into v_booth,v_other from private.task_joined_booths joined
    where (joined.team_id,joined.event_id,joined.event_map_id)=(p_team_id,p_event_id,p_map_id)
      and p_booth_id in (joined.booth_a_id,joined.booth_b_id);
  v_booth:=coalesce(v_booth,p_booth_id);
  if p_marked then
    if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
      and e.status not in ('closed','archived')) then
      raise exception 'Booth marking is closed for this activity.' using errcode='42501';
    end if;
    if not exists(select 1 from private.field_booth_marks pin
      where (pin.team_id,pin.event_id,pin.user_id)=(p_team_id,p_event_id,v_user) and pin.booth_id in (v_booth,v_other)) then
      insert into private.field_booth_marks(team_id,event_id,booth_id,user_id)
        values(p_team_id,p_event_id,v_booth,v_user) on conflict do nothing;
    end if;
  else
    delete from private.field_booth_marks pin
      where (pin.team_id,pin.event_id,pin.user_id)=(p_team_id,p_event_id,v_user) and pin.booth_id in (v_booth,v_other);
  end if;
  return private.get_field_booth_marks(p_team_id,p_event_id,v_user,p_map_id);
end;
$$;

create function public.get_field_booth_marks(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_map_id uuid
) returns jsonb language sql stable security invoker set search_path='' as $$
  select private.get_field_booth_marks(p_team_id,p_event_id,p_expected_user_id,p_map_id);
$$;

create function public.set_field_booth_mark(
  p_team_id uuid,p_event_id uuid,p_expected_user_id uuid,p_map_id uuid,p_booth_id uuid,p_marked boolean
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.set_field_booth_mark(p_team_id,p_event_id,p_expected_user_id,p_map_id,p_booth_id,p_marked);
$$;

revoke all on function private.get_field_booth_marks(uuid,uuid,uuid,uuid),public.get_field_booth_marks(uuid,uuid,uuid,uuid),
  private.set_field_booth_mark(uuid,uuid,uuid,uuid,uuid,boolean),public.set_field_booth_mark(uuid,uuid,uuid,uuid,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function private.get_field_booth_marks(uuid,uuid,uuid,uuid),public.get_field_booth_marks(uuid,uuid,uuid,uuid),
  private.set_field_booth_mark(uuid,uuid,uuid,uuid,uuid,boolean),public.set_field_booth_mark(uuid,uuid,uuid,uuid,uuid,boolean)
  to authenticated;

notify pgrst,'reload schema';
commit;
