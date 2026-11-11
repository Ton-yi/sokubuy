-- Create a venue room with its explicit name and existing venue in one transaction.
-- Keep the prior RPC for clients opened before this release.
begin;

create function private.create_named_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,
  p_venue_id uuid,p_name text,p_expected_user_id uuid)
returns uuid language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_room private.field_chat_rooms%rowtype;
  v_name text:=nullif(btrim(p_name,U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF'),'');
begin
  if v_actor is distinct from p_expected_user_id then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only activity managers can create venue chat rooms.' using errcode='42501';
  end if;
  if p_event_day is null or not private.field_chat_venue_in_day(p_team_id,p_event_id,p_event_day,p_venue_id) then
    raise exception 'Choose a venue configured for this activity day.' using errcode='22023';
  end if;
  if v_name is null or length(v_name)>80 or v_name collate "C" ~ '[[:cntrl:]]' then
    raise exception 'A chat room name of 1 to 80 characters is required.' using errcode='22023';
  end if;
  insert into private.field_chat_rooms(team_id,event_id,kind,event_day,venue_id,custom_name)
    values(p_team_id,p_event_id,'venue',p_event_day,p_venue_id,v_name) on conflict do nothing;
  select r.* into strict v_room from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.kind,r.event_day,r.venue_id)=(p_team_id,p_event_id,'venue',p_event_day,p_venue_id)
    for update;
  -- An uncertain result can be retried, but creating must never rename an existing room.
  if v_room.custom_name is distinct from v_name then
    raise exception 'The venue chat room already exists with a different name.' using errcode='40001';
  end if;
  return v_room.id;
end;
$$;

create function public.create_named_field_chat_venue_room(p_team_id uuid,p_event_id uuid,p_event_day date,
  p_venue_id uuid,p_name text,p_expected_user_id uuid)
returns uuid language sql volatile security invoker set search_path='' as $$
  select private.create_named_field_chat_venue_room(p_team_id,p_event_id,p_event_day,p_venue_id,p_name,p_expected_user_id);
$$;

revoke all on function private.create_named_field_chat_venue_room(uuid,uuid,date,uuid,text,uuid),
  public.create_named_field_chat_venue_room(uuid,uuid,date,uuid,text,uuid) from public,anon,authenticated;
grant execute on function private.create_named_field_chat_venue_room(uuid,uuid,date,uuid,text,uuid),
  public.create_named_field_chat_venue_room(uuid,uuid,date,uuid,text,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
