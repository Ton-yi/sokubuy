-- Additive venue catalogue commands for the existing StallRun schema.
begin;

alter table public.venues
  add column description text check (length(description) <= 2000);

create index event_maps_hall on public.event_maps(team_id,hall_id);

create function private.create_team_venue(
  p_venue_id uuid,
  p_team_id uuid,
  p_venue_name text,
  p_address text,
  p_description text
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user_id uuid := auth.uid();
  v_name text := regexp_replace(p_venue_name, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  v_address text := nullif(regexp_replace(p_address, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  v_description text := nullif(regexp_replace(p_description, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  v_venue public.venues%rowtype;
begin
  if v_user_id is null
    or auth.jwt()->'is_anonymous' is distinct from 'false'::jsonb
    or not exists (select 1 from auth.users u where u.id=v_user_id) then
    raise exception 'A permanent signed-in account is required.' using errcode='42501';
  end if;
  if p_venue_id is null or p_team_id is null or v_name is null
    or length(v_name) not between 1 and 200
    or length(v_address) > 300 or length(v_description) > 2000 then
    raise exception 'Provide a venue ID, team and venue details within their limits.' using errcode='22023';
  end if;

  -- Keep membership valid through creation or replay, including concurrent revocation.
  perform 1 from public.team_members m
    where m.team_id=p_team_id and m.user_id=v_user_id
      and m.status='active' and m.role in ('owner','admin') for share;
  if not found then
    raise exception 'An active team owner or admin is required.' using errcode='42501';
  end if;

  insert into public.venues(id,team_id,name,address,description)
    values (p_venue_id,p_team_id,v_name,v_address,v_description)
    on conflict (id) do nothing returning * into v_venue;
  if not found then
    select v.* into v_venue from public.venues v where v.team_id=p_team_id and v.id=p_venue_id;
    if not found or v_venue.name is distinct from v_name
      or v_venue.address is distinct from v_address
      or v_venue.description is distinct from v_description then
      raise exception 'The venue ID was already used.' using errcode='22023';
    end if;
  end if;
  return jsonb_build_object('id',v_venue.id,'name',v_venue.name,'address',v_venue.address,
    'description',v_venue.description,'created_at',v_venue.created_at);
end;
$$;

create function public.create_team_venue(
  p_venue_id uuid,
  p_team_id uuid,
  p_venue_name text,
  p_address text,
  p_description text
) returns jsonb
language sql volatile security invoker set search_path = '' as $$
  select private.create_team_venue(p_venue_id,p_team_id,p_venue_name,p_address,p_description);
$$;

create function public.get_venue_event_history(p_team_id uuid,p_venue_id uuid)
returns table (id uuid,name text,status text,starts_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select e.id,e.name,e.status,e.starts_at
  from public.events e
  where e.team_id=p_team_id and exists (
    select 1
    from public.halls h
    join public.event_maps m on m.team_id=h.team_id and m.hall_id=h.id
    where h.team_id=p_team_id and h.venue_id=p_venue_id and m.event_id=e.id
  )
  order by e.starts_at desc nulls last,e.id;
$$;

revoke all on function private.create_team_venue(uuid,uuid,text,text,text),
  public.create_team_venue(uuid,uuid,text,text,text), public.get_venue_event_history(uuid,uuid)
  from public, anon, authenticated;
grant execute on function private.create_team_venue(uuid,uuid,text,text,text),
  public.create_team_venue(uuid,uuid,text,text,text), public.get_venue_event_history(uuid,uuid)
  to authenticated;

comment on function public.create_team_venue(uuid,uuid,text,text,text) is
  'Creates a venue for an active team owner/admin. Retry the same venue ID with identical normalized details.';
comment on function public.get_venue_event_history(uuid,uuid) is
  'Lists events with snapshots in the selected venue. Event and map visibility follow caller RLS.';

notify pgrst, 'reload schema';
commit;
