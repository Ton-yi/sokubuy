-- An activity can select a venue before it selects any halls.
begin;

create table private.activity_map_venues (
  team_id uuid not null,
  event_id uuid not null,
  venue_id uuid not null,
  attached_by uuid not null,
  attached_at timestamptz not null default now(),
  primary key (team_id,event_id,venue_id),
  foreign key (team_id,event_id) references public.events(team_id,id) on delete cascade,
  foreign key (team_id,venue_id) references public.venues(team_id,id),
  foreign key (team_id,attached_by) references public.team_members(team_id,user_id)
);
create index activity_map_venues_venue_idx on private.activity_map_venues(team_id,venue_id);
create index activity_map_venues_actor_idx on private.activity_map_venues(team_id,attached_by);

alter table private.activity_map_venues enable row level security;
revoke all on table private.activity_map_venues from public,anon,authenticated,service_role;

create function private.list_activity_map_venues(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_venues jsonb:='[]'::jsonb;
begin
  perform private.member_actor();
  if p_event_id is not null and private.map_asset_capability(p_team_id,p_event_id,'read') then
    select coalesce(jsonb_agg(jsonb_build_object('id',v.id,'name',v.name) order by v.name,v.id),'[]'::jsonb) into v_venues
      from private.activity_map_venues a join public.venues v on (v.team_id,v.id)=(a.team_id,a.venue_id)
      where (a.team_id,a.event_id)=(p_team_id,p_event_id) and v.archived_at is null;
  elsif not private.my_event_day_access(p_team_id,p_event_id) then
    raise exception 'Activity map venues are unavailable.' using errcode='42501';
  end if;
  return jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'venues',v_venues);
end $$;

create function private.attach_activity_map_venue(p_team_id uuid,p_event_id uuid,p_venue_id uuid,p_operation_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid;
  v_payload jsonb:=jsonb_build_object('eventId',p_event_id,'venueId',p_venue_id);
  v_result jsonb;
begin
  if p_event_id is null or p_venue_id is null then
    raise exception 'Choose an activity and a team venue.' using errcode='22023';
  end if;
  v_user:=private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_result:=private.map_asset_replay(p_team_id,p_operation_id,v_user,'attach_activity_map_venue',v_payload);
  if v_result is not null then return v_result; end if;
  perform 1 from public.venues v
    where (v.team_id,v.id)=(p_team_id,p_venue_id) and v.archived_at is null for key share;
  if not found then raise exception 'The team venue is unavailable.' using errcode='23503'; end if;
  insert into private.activity_map_venues(team_id,event_id,venue_id,attached_by)
    values(p_team_id,p_event_id,p_venue_id,v_user) on conflict do nothing;
  v_result:=jsonb_build_object('teamId',p_team_id,'eventId',p_event_id,'venueId',p_venue_id);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_user,'attach_activity_map_venue',p_event_id,v_payload,v_result);
  return v_result;
end $$;

create function public.list_activity_map_venues(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.list_activity_map_venues(p_team_id,p_event_id);
$$;

create function public.attach_activity_map_venue(p_team_id uuid,p_event_id uuid,p_venue_id uuid,p_operation_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.attach_activity_map_venue(p_team_id,p_event_id,p_venue_id,p_operation_id);
$$;

revoke all on function private.list_activity_map_venues(uuid,uuid),
  private.attach_activity_map_venue(uuid,uuid,uuid,uuid),public.list_activity_map_venues(uuid,uuid),
  public.attach_activity_map_venue(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function private.list_activity_map_venues(uuid,uuid),
  private.attach_activity_map_venue(uuid,uuid,uuid,uuid),public.list_activity_map_venues(uuid,uuid),
  public.attach_activity_map_venue(uuid,uuid,uuid,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
