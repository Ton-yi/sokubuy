-- Edit the display names of existing daily and venue chat rooms.
begin;

alter table private.field_chat_rooms add column custom_name text,
  add constraint field_chat_room_custom_name check (custom_name is null or (
    kind in ('day','venue') and length(custom_name) between 1 and 80
    and custom_name collate "C" !~ '[[:cntrl:]]'
  ));

create function private.field_chat_room_json(r private.field_chat_rooms,p_venue_name text) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select jsonb_build_object('id',r.id,'kind',r.kind,'eventDay',r.event_day,'venueId',r.venue_id,
    'defaultLabel',labels.default_label,'customName',r.custom_name,'label',coalesce(r.custom_name,labels.default_label))
  from (select case r.kind when 'main' then '主聊天室' when 'day' then '当天聊天室' else p_venue_name end as default_label) labels;
$$;

create or replace function private.list_field_chat_rooms(p_team_id uuid,p_event_id uuid,p_event_day date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_manage boolean:=private.can_manage_event(p_team_id,p_event_id);
begin
  if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,p_event_day)
    or not exists(select 1 from private.field_chat_rooms room
      where (room.team_id,room.event_id,room.kind)=(p_team_id,p_event_id,'day')
        and room.event_day is not distinct from p_event_day
        and private.can_access_field_chat_room(p_team_id,p_event_id,room.id,v_actor)) then
    raise exception 'This activity day chat is unavailable.' using errcode='42501';
  end if;
  return jsonb_build_object(
    'rooms',(select coalesce(jsonb_agg(private.field_chat_room_json(r,v.name)
      order by case r.kind when 'day' then 0 when 'venue' then 1 else 2 end,v.name,r.id),'[]'::jsonb)
      from private.field_chat_rooms r left join public.venues v on (v.team_id,v.id)=(r.team_id,r.venue_id)
      where (r.team_id,r.event_id)=(p_team_id,p_event_id)
        and (r.kind='main' or r.event_day is not distinct from p_event_day)
        and private.can_access_field_chat_room(p_team_id,p_event_id,r.id,v_actor)),
    'canManage',v_manage,
    'venueOptions',case when v_manage and p_event_day is not null then
      (select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',v.name) order by v.name,v.id),'[]'::jsonb)
      from public.venues v where v.team_id=p_team_id and private.field_chat_venue_in_day(p_team_id,p_event_id,p_event_day,v.id))
      else '[]'::jsonb end
  );
end;
$$;

create function private.set_field_chat_room_name(p_team_id uuid,p_event_id uuid,p_room_id uuid,
  p_name text,p_expected_name text,p_expected_user_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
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
    raise exception 'Only activity managers can edit chat room names.' using errcode='42501';
  end if;
  select r.* into v_room from private.field_chat_rooms r
    where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_room_id) and r.kind in ('day','venue')
      and private.can_access_field_chat_room(p_team_id,p_event_id,r.id,v_actor);
  if not found then
    raise exception 'This chat room cannot be edited.' using errcode='42501';
  end if;
  if length(v_name)>80 or v_name collate "C" ~ '[[:cntrl:]]' then
    raise exception 'Invalid chat room name.' using errcode='22023';
  end if;
  if v_room.custom_name is distinct from v_name then
    if v_room.custom_name is distinct from p_expected_name then
      raise exception 'The chat room name changed.' using errcode='40001';
    end if;
    update private.field_chat_rooms r set custom_name=v_name
      where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_room_id) returning r.* into v_room;
  end if;
  return private.field_chat_room_json(v_room,(select v.name from public.venues v
    where (v.team_id,v.id)=(v_room.team_id,v_room.venue_id)));
end;
$$;

create function public.set_field_chat_room_name(p_team_id uuid,p_event_id uuid,p_room_id uuid,
  p_name text,p_expected_name text,p_expected_user_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_field_chat_room_name(p_team_id,p_event_id,p_room_id,p_name,p_expected_name,p_expected_user_id);
$$;

revoke all on function private.field_chat_room_json(private.field_chat_rooms,text),
  private.set_field_chat_room_name(uuid,uuid,uuid,text,text,uuid),
  public.set_field_chat_room_name(uuid,uuid,uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function private.set_field_chat_room_name(uuid,uuid,uuid,text,text,uuid),
  public.set_field_chat_room_name(uuid,uuid,uuid,text,text,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
