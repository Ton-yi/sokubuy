-- Share a sender's current profile avatar with readers of their chat room.
-- Storage remains private and previously uploaded avatars stay owner-only.
begin;

create index field_chat_author_room on public.field_chat_messages(author_id,team_id,event_id,room_id);

create function private.current_field_chat_avatar_path(p_author uuid) returns text
language sql stable security invoker set search_path='' as $$
  select u.raw_user_meta_data->>'avatar_storage_path'
  from auth.users u
  where u.id=p_author and not u.is_anonymous
    and split_part(u.raw_user_meta_data->>'avatar_storage_path','/',1)=u.id::text
    and u.raw_user_meta_data->>'avatar_storage_path' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$';
$$;

create function private.can_read_field_chat_avatar(p_path text,p_owner text) returns boolean
language plpgsql stable security definer set search_path='' as $$
declare
  v_reader uuid:=(select auth.uid());
  v_author uuid;
begin
  if v_reader is null or (select auth.jwt())->'is_anonymous' is distinct from 'false'::jsonb
    or p_owner is null or p_owner !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  v_author:=p_owner::uuid;
  if p_path is null or p_path is distinct from private.current_field_chat_avatar_path(v_author) then return false; end if;
  return exists(
    select 1 from (
      select distinct m.team_id,m.event_id,m.room_id from public.field_chat_messages m where m.author_id=v_author
    ) r
    where private.can_access_field_chat_room(r.team_id,r.event_id,r.room_id,v_reader)
      and private.can_access_field_chat_room(r.team_id,r.event_id,r.room_id,v_author)
  );
end;
$$;

create function private.list_field_chat_author_avatars(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_author_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_reader uuid:=private.member_actor();
begin
  if p_author_ids is null or cardinality(p_author_ids)>100 then
    raise exception 'Too many chat authors.' using errcode='22023';
  end if;
  if not private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,v_reader) then
    raise exception 'The activity chat is unavailable.' using errcode='42501';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object('authorId',a.id,'path',a.path))
    from (
      select author.id,private.current_field_chat_avatar_path(author.id) as path
      from (select distinct id from unnest(p_author_ids) as authors(id) where id is not null) author
      where private.can_access_field_chat_room(p_team_id,p_event_id,p_room_id,author.id)
        and exists(
          select 1 from public.field_chat_messages m
          where (m.author_id,m.team_id,m.event_id,m.room_id)=(author.id,p_team_id,p_event_id,p_room_id)
        )
    ) a
    join storage.objects s on s.bucket_id='stallrun-account-avatars' and s.name=a.path and s.owner_id=a.id::text
  ),'[]'::jsonb);
end;
$$;

create function public.list_field_chat_author_avatars(p_team_id uuid,p_event_id uuid,p_room_id uuid,p_author_ids uuid[])
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_field_chat_author_avatars(p_team_id,p_event_id,p_room_id,p_author_ids);
$$;

revoke all on function private.current_field_chat_avatar_path(uuid),
  private.can_read_field_chat_avatar(text,text),
  private.list_field_chat_author_avatars(uuid,uuid,uuid,uuid[]),
  public.list_field_chat_author_avatars(uuid,uuid,uuid,uuid[])
  from public,anon,authenticated,service_role;
grant execute on function private.can_read_field_chat_avatar(text,text),
  private.list_field_chat_author_avatars(uuid,uuid,uuid,uuid[]),
  public.list_field_chat_author_avatars(uuid,uuid,uuid,uuid[]) to authenticated;

create policy field_chat_author_avatar_select on storage.objects for select to authenticated
  using (bucket_id='stallrun-account-avatars' and private.can_read_field_chat_avatar(name,owner_id));

notify pgrst,'reload schema';
commit;
