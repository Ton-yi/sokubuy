-- Remove a location from one activity while keeping the reusable team directory.
begin;

create function private.detach_activity_map_location(p_team_id uuid,p_event_id uuid,p_kind text,p_location_id uuid,p_operation_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid;
  v_payload jsonb:=jsonb_build_object('eventId',p_event_id,'kind',p_kind,'locationId',p_location_id);
  v_result jsonb;
  v_venue_id uuid;
  v_hall_ids uuid[];
  v_reason text;
  v_day date;
begin
  if p_event_id is null or p_location_id is null or p_kind is null or p_kind not in ('venue','hall') then
    raise exception 'Choose an activity location.' using errcode='22023';
  end if;
  -- The activity lock is shared with map publication, attachment, draft saves,
  -- venue-room creation and task location writes.
  v_actor:=private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_result:=private.map_asset_replay(p_team_id,p_operation_id,v_actor,'detach_activity_map_location',v_payload);
  if v_result is not null then return v_result; end if;

  if p_kind='hall' then
    select h.venue_id into v_venue_id from public.halls h where (h.team_id,h.id)=(p_team_id,p_location_id);
    v_hall_ids:=array[p_location_id];
  else
    select v.id into v_venue_id from public.venues v where (v.team_id,v.id)=(p_team_id,p_location_id);
    select coalesce(array_agg(h.id),array[]::uuid[]) into v_hall_ids
      from public.halls h where (h.team_id,h.venue_id)=(p_team_id,v_venue_id);
  end if;
  if v_venue_id is null then raise exception 'The activity location is unavailable.' using errcode='23503'; end if;

  select dependencies.reason,dependencies.dependency_day into v_reason,v_day from (
    select 'published_map'::text as reason,m.event_day as dependency_day,1 as priority from public.event_maps m
      where (m.team_id,m.event_id)=(p_team_id,p_event_id) and m.hall_id=any(v_hall_ids)
    union all
    select 'active_tasks',t.field_location_day,2 from public.booth_tasks t
      where (t.team_id,t.event_id)=(p_team_id,p_event_id) and t.field_location_hall_id=any(v_hall_ids) and t.archived_at is null
    union all
    select 'unpublished_draft',c.event_day,3 from private.event_map_halls c
      join private.map_drafts d on (d.team_id,d.event_id,d.id)=(c.team_id,c.event_id,c.draft_id)
      where (c.team_id,c.event_id)=(p_team_id,p_event_id) and c.hall_id=any(v_hall_ids) and d.archived_at is null
    union all
    select 'unpublished_draft',d.event_day,3 from private.map_drafts d
      where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.hall_id=any(v_hall_ids)
        and d.archived_at is null and d.source_template_id is null
    union all
    select 'venue_chat',r.event_day,4 from private.field_chat_rooms r
      where (r.team_id,r.event_id,r.venue_id)=(p_team_id,p_event_id,v_venue_id) and r.kind='venue'
        and (p_kind='venue' or (
          exists(select 1 from private.event_map_halls c
            where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_location_id)
              and c.event_day is not distinct from r.event_day)
          and not exists(select 1 from public.halls h
            where (h.team_id,h.venue_id)=(p_team_id,v_venue_id) and h.id<>p_location_id and h.archived_at is null
              and (exists(select 1 from private.event_map_halls c
                where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,h.id)
                  and c.event_day is not distinct from r.event_day)
              or exists(select 1 from public.event_maps m
                where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,h.id)
                  and m.event_day is not distinct from r.event_day)))))
  ) dependencies order by dependencies.priority,dependencies.dependency_day nulls last limit 1;

  v_result:=jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'kind',p_kind,'locationId',p_location_id,
    'removed',v_reason is null);
  if v_reason is not null then return v_result||jsonb_build_object('reason',v_reason,'eventDay',v_day); end if;

  if p_kind='hall' then
    -- Older activities may represent the venue only through its halls.
    insert into private.activity_map_venues(team_id,event_id,venue_id,attached_by)
      select p_team_id,p_event_id,v.id,v_actor from public.venues v
      where (v.team_id,v.id)=(p_team_id,v_venue_id) and v.archived_at is null
        and exists(select 1 from private.event_map_halls c
          where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_location_id))
      on conflict do nothing;
  end if;
  delete from private.event_map_halls c
    where (c.team_id,c.event_id)=(p_team_id,p_event_id) and c.hall_id=any(v_hall_ids);
  if p_kind='venue' then
    delete from private.activity_map_venues v
      where (v.team_id,v.event_id,v.venue_id)=(p_team_id,p_event_id,p_location_id);
  end if;
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_actor,'detach_activity_map_location',p_event_id,v_payload,v_result);
  return v_result;
end $$;

create function public.detach_activity_map_location(p_team_id uuid,p_event_id uuid,p_kind text,p_location_id uuid,p_operation_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.detach_activity_map_location(p_team_id,p_event_id,p_kind,p_location_id,p_operation_id);
$$;

revoke all on function private.detach_activity_map_location(uuid,uuid,text,uuid,uuid),
  public.detach_activity_map_location(uuid,uuid,text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.detach_activity_map_location(uuid,uuid,text,uuid,uuid),
  public.detach_activity_map_location(uuid,uuid,text,uuid,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
