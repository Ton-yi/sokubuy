begin;

create table private.field_chat_presence (
  team_id uuid not null,
  event_id uuid not null,
  room_id uuid not null,
  user_id uuid not null,
  seen_at timestamptz not null,
  primary key (team_id,event_id,room_id,user_id),
  foreign key (team_id,event_id,room_id) references private.field_chat_rooms(team_id,event_id,id) on delete cascade,
  foreign key (team_id,user_id) references public.team_members(team_id,user_id) on delete cascade
);
create index field_chat_presence_member on private.field_chat_presence(team_id,user_id);
alter table private.field_chat_presence enable row level security;
revoke all on private.field_chat_presence from public,anon,authenticated,service_role;

create function private.pulse_field_chat_presence(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_expected_user_id uuid)
returns void language plpgsql volatile security definer set search_path='' as $$
declare v_actor uuid:=private.member_actor();
begin
  if v_actor is distinct from p_expected_user_id or not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_actor) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;

  insert into private.field_chat_presence as prior(team_id,event_id,room_id,user_id,seen_at)
  values(p_team_id,p_event_id,p_room_id,v_actor,clock_timestamp())
  on conflict (team_id,event_id,room_id,user_id) do update set seen_at=excluded.seen_at
    where prior.seen_at < excluded.seen_at - interval '5 seconds';
end;
$$;

create function private.list_field_chat_presence(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_expected_user_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if private.member_actor() is distinct from p_expected_user_id then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;

  return (
    select coalesce(jsonb_agg(member.value || jsonb_build_object(
      'online',coalesce(presence.seen_at > statement_timestamp() - interval '55 seconds',false)) order by member.position),'[]'::jsonb)
    from jsonb_array_elements(private.list_field_chat_room_members(p_team_id,p_event_id,p_room_id))
      with ordinality as member(value,position)
    left join private.field_chat_presence presence on (presence.team_id,presence.event_id,presence.room_id,presence.user_id)
      =(p_team_id,p_event_id,p_room_id,(member.value->>'userId')::uuid)
  );
end;
$$;

create function public.pulse_field_chat_presence(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_expected_user_id uuid)
returns void language sql volatile security invoker set search_path='' as $$
  select private.pulse_field_chat_presence(p_team_id,p_event_id,p_room_id,p_expected_user_id);
$$;

create function public.list_field_chat_presence(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_expected_user_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_presence(p_team_id,p_event_id,p_room_id,p_expected_user_id);
$$;

revoke all on function private.pulse_field_chat_presence(uuid,uuid,uuid,uuid),private.list_field_chat_presence(uuid,uuid,uuid,uuid),
  public.pulse_field_chat_presence(uuid,uuid,uuid,uuid),public.list_field_chat_presence(uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.pulse_field_chat_presence(uuid,uuid,uuid,uuid),private.list_field_chat_presence(uuid,uuid,uuid,uuid),
  public.pulse_field_chat_presence(uuid,uuid,uuid,uuid),public.list_field_chat_presence(uuid,uuid,uuid,uuid)
  to authenticated;

notify pgrst,'reload schema';
commit;
