begin;

-- Explicit Tokyo calendar days and separate hall configurations within the same activity.

alter table public.events add column event_days_revision bigint not null default 0 check(event_days_revision>=0);
create table public.event_days (
  team_id uuid not null,event_id uuid not null,day date not null check(day between date '0001-01-01' and date '9999-12-31'),
  primary key(team_id,event_id,day),
  foreign key(team_id,event_id) references public.events(team_id,id)
);
alter table public.event_days enable row level security;
revoke all on table public.event_days from public,anon,authenticated;
grant select on table public.event_days to authenticated;
create policy event_days_read on public.event_days for select to authenticated using (private.can_read_event(team_id,event_id));

alter table public.event_maps add column event_day date,
  drop constraint event_maps_team_id_event_id_hall_id_key,
  add constraint event_maps_hall_day_key unique nulls not distinct(team_id,event_id,hall_id,event_day),
  add foreign key(team_id,event_id,event_day) references public.event_days(team_id,event_id,day);
alter table private.event_map_halls add column event_day date,
  drop constraint event_map_halls_pkey,
  add constraint event_map_halls_hall_day_key unique nulls not distinct(team_id,event_id,hall_id,event_day),
  add foreign key(team_id,event_id,event_day) references public.event_days(team_id,event_id,day);
alter table private.map_drafts add column event_day date,
  add check(event_day is null or event_id is not null),
  add foreign key(team_id,event_id,event_day) references public.event_days(team_id,event_id,day);
create index event_maps_calendar_day on public.event_maps(team_id,event_id,event_day);
create index event_map_halls_calendar_day on private.event_map_halls(team_id,event_id,event_day);
create index map_drafts_calendar_day on private.map_drafts(team_id,event_id,event_day) where event_day is not null;

-- A published map can be classified once into an activity's first explicit date.
-- Its identity, geometry, snapshot, and every other previously frozen value remain immutable.
create function private.guard_event_map_calendar() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' and old.event_day is null and new.event_day is not null
    and (to_jsonb(new)-'event_day')=(to_jsonb(old)-'event_day')
    and new.event_day=(select min(d.day) from public.event_days d where (d.team_id,d.event_id)=(old.team_id,old.event_id)) then
    return new;
  end if;
  raise exception 'Immutable row in %.',tg_table_name using errcode='55000';
end;
$$;
drop trigger event_map_immutable on public.event_maps;
create trigger event_map_immutable before update or delete on public.event_maps
  for each row execute function private.guard_event_map_calendar();

create function private.event_effective_day(p_team uuid,p_event uuid,p_day date) returns date
language plpgsql stable security invoker set search_path='' as $$
begin
  if p_day is null then
    return (select min(d.day) from public.event_days d where (d.team_id,d.event_id)=(p_team,p_event));
  end if;
  if not exists(select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(p_team,p_event,p_day)) then
    raise exception 'Choose a date listed for this activity.' using errcode='22023';
  end if;
  return p_day;
end;
$$;

create function private.adopt_undated_event_maps(p_team uuid,p_event uuid,p_day date) returns void
language plpgsql volatile security invoker set search_path='' as $$
begin
  if p_day is null then return; end if;
  update private.map_drafts d set event_day=p_day where (d.team_id,d.event_id)=(p_team,p_event) and d.event_day is null;
  update private.event_map_halls c set event_day=p_day where (c.team_id,c.event_id)=(p_team,p_event) and c.event_day is null;
  update public.event_maps m set event_day=p_day where (m.team_id,m.event_id)=(p_team,p_event) and m.event_day is null;
end;
$$;

-- The previously recorded start is reliable; intervening dates are never inferred from a range.
insert into public.event_days(team_id,event_id,day)
select e.team_id,e.id,(e.starts_at at time zone 'Asia/Tokyo')::date
from public.events e where (e.starts_at at time zone 'Asia/Tokyo')::date between date '0001-01-01' and date '9999-12-31';
do $$ declare v_day public.event_days%rowtype; begin
  for v_day in select * from public.event_days loop
    perform private.adopt_undated_event_maps(v_day.team_id,v_day.event_id,v_day.day);
  end loop;
end $$;

create function private.event_days_row(p_team_id uuid,p_event_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('days',coalesce((select jsonb_agg(d.day order by d.day) from public.event_days d
    where (d.team_id,d.event_id)=(e.team_id,e.id)),'[]'::jsonb),'revision',e.event_days_revision::text)
  from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
$$;

create function public.get_event_days(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare v_calendar jsonb;
begin
  v_calendar:=private.event_days_row(p_team_id,p_event_id);
  if v_calendar is null then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  return v_calendar;
end;
$$;

create function private.set_event_days(p_team_id uuid,p_event_id uuid,p_days date[],p_expected_revision bigint) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_event public.events%rowtype;
  v_previous date[];
  v_days date[];
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if p_days is null or cardinality(p_days)>366 or coalesce(array_ndims(p_days),1)>1
    or exists(select 1 from unnest(p_days) d(day) where d.day is null or d.day not between date '0001-01-01' and date '9999-12-31') then
    raise exception 'Provide up to 366 valid activity dates.' using errcode='22023';
  end if;
  select coalesce(array_agg(distinct d.day order by d.day),'{}') into v_days from unnest(p_days) d(day);
  select coalesce(array_agg(d.day order by d.day),'{}') into v_previous from public.event_days d
    where (d.team_id,d.event_id)=(p_team_id,p_event_id);
  if v_days=v_previous then return private.event_days_row(p_team_id,p_event_id); end if;
  if p_expected_revision is distinct from v_event.event_days_revision then
    raise exception 'Activity dates changed.' using errcode='40001';
  end if;
  if exists(select 1 from private.event_map_halls c where (c.team_id,c.event_id)=(p_team_id,p_event_id)
      and c.event_day is not null and not(c.event_day=any(v_days)))
    or exists(select 1 from private.map_drafts d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
      and d.event_day is not null and not(d.event_day=any(v_days))) then
    raise exception 'An activity date in use by a map cannot be removed.' using errcode='23503';
  end if;
  insert into public.event_days(team_id,event_id,day) select p_team_id,p_event_id,d.day from unnest(v_days) d(day)
    on conflict do nothing;
  delete from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id) and not(d.day=any(v_days));
  if cardinality(v_previous)=0 then perform private.adopt_undated_event_maps(p_team_id,p_event_id,v_days[1]); end if;
  update public.events e set event_days_revision=e.event_days_revision+1 where (e.team_id,e.id)=(p_team_id,p_event_id);
  return private.event_days_row(p_team_id,p_event_id);
end;
$$;

create function public.set_event_days(p_team_id uuid,p_event_id uuid,p_days date[],p_expected_revision bigint) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.set_event_days(p_team_id,p_event_id,p_days,p_expected_revision);
$$;


create or replace function private.ensure_event_map_hall_configuration() returns trigger
language plpgsql volatile security invoker set search_path='' as $$
begin
  insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
    values(new.team_id,new.event_id,new.hall_id,new.event_day,(select auth.uid())) on conflict do nothing;
  return new;
end;
$$;

create or replace function private.save_map_draft(p_team_id uuid,p_event_id uuid,p_draft_id uuid,p_expected_revision integer,
  p_file jsonb,p_location jsonb,p_image_hash text,p_operation_id uuid,p_image_path text default null) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_draft private.map_drafts%rowtype;v_version private.map_draft_versions%rowtype;
  v_path text;v_hall uuid;v_previous_location jsonb;v_day date;
begin
  if p_draft_id is null or p_expected_revision is null or p_expected_revision<0 or p_operation_id is null
    or (p_image_hash is not null and p_image_hash !~ '^[0-9a-f]{64}$') or (p_image_hash is null and p_image_path is not null) then
    raise exception 'Invalid map asset identity, revision or image.' using errcode='22023'; end if;
  if p_expected_revision=0 then
    v_day := private.event_effective_day(p_team_id,p_event_id,null);
    insert into private.map_drafts(owner_id,team_id,id,event_id,event_day) values(v_user,p_team_id,p_draft_id,p_event_id,v_day)
      on conflict(team_id,id) do nothing;
  end if;
  select * into v_draft from private.map_drafts d where d.team_id=p_team_id and d.id=p_draft_id for update;
  if not found or v_draft.event_id is distinct from p_event_id then raise exception 'The map asset scope or revision changed.' using errcode='40001'; end if;
  select * into v_version from private.map_draft_versions v where v.team_id=p_team_id and v.draft_id=p_draft_id and v.operation_id=p_operation_id;
  if found then
    if v_version.revision<>p_expected_revision::bigint+1 or v_version.file is distinct from p_file
      or v_version.location is distinct from p_location or v_version.image_hash is distinct from p_image_hash
      or (p_image_path is not null and v_version.image_path is distinct from p_image_path) then
      raise exception 'The draft operation was reused with different content.' using errcode='22023'; end if;
    return private.map_draft_row(v_version);
  end if;
  if v_draft.revision<>p_expected_revision or v_draft.revision>=2147483647 then raise exception 'A newer map asset revision exists.' using errcode='40001'; end if;
  perform private.validate_map_draft_file(p_file,p_location);
  if p_location is not null then
    select h.id into v_hall from public.halls h where h.team_id=p_team_id and h.id=(p_location->>'hallId')::uuid
      and h.venue_id=(p_location->>'venueId')::uuid and (h.name=p_location->>'hallName' or h.id=v_draft.hall_id) for key share;
    if not found then
      select v.location into v_previous_location from private.map_draft_versions v
        where v.team_id=p_team_id and v.draft_id=p_draft_id and v.revision=v_draft.revision;
      if not found or v_previous_location is distinct from p_location then
        raise exception 'Choose a cloud venue and hall from this team.' using errcode='23503'; end if;
    end if;
  end if;
  if exists(select 1 from private.event_map_halls c where c.team_id=p_team_id and c.event_id=p_event_id
    and c.draft_id=p_draft_id and c.hall_id is distinct from v_hall) then
    raise exception 'An activity draft cannot move away from its configured hall.' using errcode='22023'; end if;
  if p_image_hash is not null then
    v_path := coalesce(p_image_path,p_team_id::text||'/'||p_team_id::text||'/'||coalesce(p_event_id::text,'template')||'/'||p_image_hash);
    if p_image_path is null and not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_path) then
      select v.image_path into v_path from private.map_draft_versions v where v.team_id=p_team_id and v.draft_id=p_draft_id and v.image_hash=p_image_hash
        order by v.revision desc limit 1;
      v_path := coalesce(v_path,v_draft.owner_id::text||'/'||p_team_id::text||'/'||coalesce(p_event_id::text,'template')||'/'||p_image_hash);
    end if;
    if not (p_file ? 'background') or not private.map_asset_image_matches(v_path,p_team_id,p_event_id,p_image_hash)
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_path
        and o.archived_at is null and not coalesce(o.is_delete_marker,false) and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when jsonb_typeof(o.metadata->'size')='number' then (o.metadata->>'size')::numeric between 1 and 8388608 else false end) then
      raise exception 'The private map image is unavailable.' using errcode='23503'; end if;
  end if;
  insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,image_hash,image_path,saved_by,hall_id)
    values(v_draft.owner_id,p_team_id,p_draft_id,v_draft.revision+1,p_operation_id,p_file,p_location,p_image_hash,v_path,v_user,v_hall) returning * into v_version;
  update private.map_drafts d set revision=v_version.revision,publication_id=null,hall_id=v_hall where d.team_id=p_team_id and d.id=p_draft_id;
  if p_event_id is not null and v_hall is not null then
    insert into private.event_map_halls(team_id,event_id,hall_id,event_day,draft_id,updated_at,updated_by)
      values(p_team_id,p_event_id,v_hall,v_draft.event_day,p_draft_id,v_version.saved_at,v_user)
      on conflict on constraint event_map_halls_hall_day_key do update set draft_id=excluded.draft_id,
        revision=event_map_halls.revision+1,updated_at=excluded.updated_at,updated_by=excluded.updated_by
      where event_map_halls.draft_id is null or event_map_halls.draft_id=excluded.draft_id;
  end if;
  return private.map_draft_row(v_version);
end;
$$;

create or replace function private.reserve_map_draft_publication(p_team_id uuid,p_event_id uuid,p_draft_id uuid,p_expected_revision integer) returns uuid
language plpgsql volatile security definer set search_path='' as $$
declare v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');v_draft private.map_drafts%rowtype;v_publication uuid;
begin
  if p_event_id is null or p_draft_id is null or p_expected_revision is null or p_expected_revision<1 then
    raise exception 'Provide a saved activity map revision.' using errcode='22023'; end if;
  select * into v_draft from private.map_drafts d where d.team_id=p_team_id and d.event_id=p_event_id and d.id=p_draft_id for update;
  if not found or v_draft.revision<>p_expected_revision then raise exception 'A newer map asset revision exists.' using errcode='40001'; end if;
  if exists(select 1 from private.event_map_halls c where c.team_id=p_team_id and c.event_id=p_event_id
    and c.hall_id=v_draft.hall_id and c.event_day is not distinct from v_draft.event_day
    and c.draft_id is distinct from p_draft_id) then
    raise exception 'Open the activity hall selected draft before publishing.' using errcode='22023'; end if;
  insert into private.map_draft_publications(team_id,draft_id,revision,actor_id,publication_id)
    values(p_team_id,p_draft_id,p_expected_revision,v_user,gen_random_uuid()) on conflict do nothing;
  select p.publication_id into strict v_publication from private.map_draft_publications p
    where (p.team_id,p.draft_id,p.revision,p.actor_id)=(p_team_id,p_draft_id,p_expected_revision,v_user);
  return v_publication;
end;
$$;

create or replace function private.event_map_configuration_row(p_configuration private.event_map_halls) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('team_id',c.team_id,'event_id',c.event_id,'venue_id',venue.id,'venue_name',venue.name,
    'hall_id',h.id,'hall_name',h.name,'event_day',c.event_day,'configuration_revision',c.revision,
    'draft_id',d.id,'draft_revision',v.revision,'draft_name',v.file->>'name',
    'source_template_id',d.source_template_id,'source_template_revision',d.source_template_revision,
    'source_template_name',source.file->>'name','source_applied_at',d.source_applied_at,
    'published_map_id',published.id,'updated_at',c.updated_at,'updated_by',c.updated_by,
    'draft',case when v.draft_id is null then null else private.map_draft_row(v) end)
  from private.event_map_halls c join public.halls h on (h.team_id,h.id)=(c.team_id,c.hall_id)
  join public.venues venue on (venue.team_id,venue.id)=(h.team_id,h.venue_id)
  left join private.map_drafts d on (d.team_id,d.event_id,d.id)=(c.team_id,c.event_id,c.draft_id)
  left join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
  left join private.map_draft_versions source on (source.team_id,source.draft_id,source.revision)=(d.team_id,d.source_template_id,d.source_template_revision)
  left join public.event_maps published on (published.team_id,published.event_id,published.hall_id)=(c.team_id,c.event_id,c.hall_id)
    and published.event_day is not distinct from c.event_day
  where (c.team_id,c.event_id,c.hall_id)=(p_configuration.team_id,p_configuration.event_id,p_configuration.hall_id)
    and c.event_day is not distinct from p_configuration.event_day;
$$;

create function private.attach_event_map_hall_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_operation_id uuid,p_event_day date) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_day date;
  v_payload jsonb := jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id)
    || case when p_event_day is null then '{}'::jsonb else jsonb_build_object('eventDay',p_event_day) end;
  v_result jsonb;v_configuration private.event_map_halls%rowtype;
begin
  if p_event_id is null or p_hall_id is null then raise exception 'Provide an activity and cloud hall.' using errcode='22023'; end if;
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'attach_event_map_hall',v_payload);
  if v_result is not null then return v_result; end if;
  v_day := private.event_effective_day(p_team_id,p_event_id,p_event_day);
  perform 1 from public.halls h where h.team_id=p_team_id and h.id=p_hall_id for key share;
  if not found then raise exception 'The cloud hall is unavailable.' using errcode='23503'; end if;
  insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by) values(p_team_id,p_event_id,p_hall_id,v_day,v_user)
    on conflict do nothing;
  select * into v_configuration from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and c.event_day is not distinct from v_day for update;
  v_result := private.event_map_configuration_row(v_configuration);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_user,'attach_event_map_hall',p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function private.apply_event_map_template_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_template_id uuid,
  p_template_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_payload jsonb := jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'templateId',p_template_id,
    'templateRevision',p_template_revision,'expectedConfigurationRevision',p_expected_configuration_revision)
    || case when p_event_day is null then '{}'::jsonb else jsonb_build_object('eventDay',p_event_day) end;
  v_day date;
  v_result jsonb;v_configuration private.event_map_halls%rowtype;v_source private.map_draft_versions%rowtype;
  v_hall public.halls%rowtype;v_location jsonb;v_draft uuid;v_now timestamptz := clock_timestamp();
begin
  if p_event_id is null or p_hall_id is null or p_template_id is null or p_template_revision is null or p_template_revision<1
    or p_expected_configuration_revision is null or p_expected_configuration_revision<1 then
    raise exception 'Choose a saved template version and the current activity hall configuration.' using errcode='22023'; end if;
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'apply_event_map_template',v_payload);
  if v_result is not null then return v_result; end if;
  v_day := private.event_effective_day(p_team_id,p_event_id,p_event_day);
  select * into v_configuration from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and c.event_day is not distinct from v_day for update;
  if not found then raise exception 'Add this hall to the activity first.' using errcode='23503'; end if;
  if v_configuration.revision<>p_expected_configuration_revision or v_configuration.revision>=2147483647 then
    raise exception 'The activity hall configuration was updated elsewhere.' using errcode='40001'; end if;
  if exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and m.event_day is not distinct from v_day) then
    raise exception 'A published activity map cannot be replaced.' using errcode='23505'; end if;
  select v.* into v_source from private.map_drafts d join private.map_draft_versions v
    on (v.team_id,v.draft_id)=(d.team_id,d.id)
    where d.team_id=p_team_id and d.id=p_template_id and d.event_id is null and v.revision=p_template_revision;
  if not found then raise exception 'The team template version is unavailable.' using errcode='23503'; end if;
  if v_source.hall_id is distinct from p_hall_id then
    raise exception 'Choose a team template version assigned to this cloud hall.' using errcode='22023'; end if;
  select * into v_hall from public.halls h where h.team_id=p_team_id and h.id=p_hall_id
    and h.venue_id=(v_source.location->>'venueId')::uuid for key share;
  if not found then raise exception 'The cloud hall is unavailable.' using errcode='23503'; end if;
  select jsonb_build_object('venueId',venue.id,'venueName',venue.name,'hallId',v_hall.id,'hallName',v_hall.name)
    into v_location from public.venues venue where venue.team_id=p_team_id and venue.id=v_hall.venue_id;
  if v_source.image_hash is not null and (not private.map_asset_image_matches(v_source.image_path,p_team_id,null,v_source.image_hash)
    or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_source.image_path
      and o.archived_at is null and not coalesce(o.is_delete_marker,false))) then
    raise exception 'The source template image is unavailable.' using errcode='23503'; end if;
  perform private.validate_map_draft_file(v_source.file,v_location);
  v_draft := gen_random_uuid();
  insert into private.map_drafts(owner_id,team_id,id,event_id,event_day,revision,created_at,hall_id,source_template_id,source_template_revision,source_applied_at)
    values(v_user,p_team_id,v_draft,p_event_id,v_day,1,v_now,p_hall_id,p_template_id,p_template_revision,v_now);
  insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,image_hash,image_path,saved_by,saved_at,hall_id)
    values(v_user,p_team_id,v_draft,1,p_operation_id,v_source.file,v_location,v_source.image_hash,v_source.image_path,v_user,v_now,p_hall_id);
  update private.event_map_halls c set draft_id=v_draft,revision=c.revision+1,updated_at=v_now,updated_by=v_user
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day returning * into v_configuration;
  v_result := private.event_map_configuration_row(v_configuration);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_user,'apply_event_map_template',p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create or replace function private.list_event_map_configuration(p_team_id uuid,p_event_id uuid)
returns table(team_id uuid,event_id uuid,venue_id uuid,venue_name text,hall_id uuid,hall_name text,configuration_revision integer,
  draft_id uuid,draft_revision integer,draft_name text,source_template_id uuid,source_template_revision integer,source_template_name text,
  source_applied_at timestamptz,published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'read') then
    raise exception 'The activity map configuration is unavailable.' using errcode='42501'; end if;
  return query select row.* from private.event_map_halls c cross join lateral
    jsonb_to_record(private.event_map_configuration_row(c)) as row(team_id uuid,event_id uuid,venue_id uuid,venue_name text,
      hall_id uuid,hall_name text,configuration_revision integer,draft_id uuid,draft_revision integer,draft_name text,
      source_template_id uuid,source_template_revision integer,source_template_name text,source_applied_at timestamptz,
      published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb)
    where c.team_id=p_team_id and c.event_id=p_event_id
      and c.event_day is not distinct from private.event_effective_day(p_team_id,p_event_id,null)
    order by row.venue_name,row.hall_name,row.hall_id;
end;
$$;

create function private.list_event_map_configuration_for_days(p_team_id uuid,p_event_id uuid)
returns table(team_id uuid,event_id uuid,venue_id uuid,venue_name text,hall_id uuid,hall_name text,configuration_revision integer,
  draft_id uuid,draft_revision integer,draft_name text,source_template_id uuid,source_template_revision integer,source_template_name text,
  source_applied_at timestamptz,published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb,event_day date)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'read') then
    raise exception 'The activity map configuration is unavailable.' using errcode='42501'; end if;
  return query select row.* from private.event_map_halls c cross join lateral
    jsonb_to_record(private.event_map_configuration_row(c)) as row(team_id uuid,event_id uuid,venue_id uuid,venue_name text,
      hall_id uuid,hall_name text,configuration_revision integer,draft_id uuid,draft_revision integer,draft_name text,
      source_template_id uuid,source_template_revision integer,source_template_name text,source_applied_at timestamptz,
      published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb,event_day date)
    where c.team_id=p_team_id and c.event_id=p_event_id order by row.event_day,row.venue_name,row.hall_name,row.hall_id;
end;
$$;

create function private.publish_event_map_for_day(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_venue_id uuid,p_hall_id uuid,
  p_hall_name text,p_name text,p_cells jsonb,p_rules jsonb,p_background jsonb,p_groups jsonb,p_event_day date
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := private.member_actor();
  v_command constant text := 'publish_event_map';
  v_name text := regexp_replace(p_name,'^[[:space:]]+|[[:space:]]+$','','g');
  v_hall_name text := regexp_replace(p_hall_name,'^[[:space:]]+|[[:space:]]+$','','g');
  v_path text;
  v_width numeric;
  v_height numeric;
  v_hall public.halls%rowtype;
  v_receipt public.operation_receipts%rowtype;
  v_payload_hash text;
  v_units jsonb;
  v_content_hash text;
  v_template_id uuid;
  v_template_version_id uuid;
  v_map_id uuid;
  v_day date;
  v_reserved_draft private.map_drafts%rowtype;
  v_revision bigint;
  v_result jsonb;
begin
  if p_team_id is null or p_event_id is null or p_operation_id is null or p_venue_id is null
    or p_hall_id is null or v_name is null or length(v_name) not between 1 and 200
    or v_hall_name is null or length(v_hall_name) not between 1 and 120
    or v_name collate "C" ~ '[[:cntrl:]]' or v_hall_name collate "C" ~ '[[:cntrl:]]'
    or jsonb_typeof(p_background) is distinct from 'object'
    or jsonb_typeof(p_cells) is distinct from 'array' or octet_length(p_cells::text)>2097152
    or jsonb_typeof(p_rules) is distinct from 'object' or octet_length(p_rules::text)>256 then
    raise exception 'Provide a valid activity, hall and map.' using errcode='22023';
  end if;
  if p_background <> '{}'::jsonb then
    if p_background - array['name','width','height','opacity','path'] <> '{}'::jsonb
      or jsonb_typeof(p_background->'name') is distinct from 'string'
      or length(btrim(p_background->>'name')) not between 1 and 200
      or (p_background->>'name') collate "C" ~ '[[:cntrl:]]'
      or jsonb_typeof(p_background->'width') is distinct from 'number'
      or jsonb_typeof(p_background->'height') is distinct from 'number'
      or jsonb_typeof(p_background->'opacity') is distinct from 'number'
      or (p_background ? 'path' and jsonb_typeof(p_background->'path')<>'string') then
      raise exception 'Invalid map background.' using errcode='22023';
    end if;
    v_width := (p_background->>'width')::numeric;
    v_height := (p_background->>'height')::numeric;
    if v_width not between 1 and 16384 or v_height not between 1 and 16384
      or trunc(v_width)<>v_width or trunc(v_height)<>v_height or v_width*v_height>33554432
      or (p_background->>'opacity')::numeric not between 0 and 1 then
      raise exception 'Invalid map background dimensions or opacity.' using errcode='22023';
    end if;
    v_path := p_background->>'path';
    if v_path is not null and v_path<>p_team_id::text||'/'||p_event_id::text||'/'||p_operation_id::text then
      raise exception 'Invalid map image path.' using errcode='22023';
    end if;
  end if;

  -- Reuse the activity lock order for commits and membership revocations.
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canManage')::boolean,false) then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  v_payload_hash := encode(sha256(convert_to((jsonb_build_object('venueId',p_venue_id,'hallId',p_hall_id,'hallName',v_hall_name,
    'name',v_name,'cells',p_cells,'rules',p_rules,'background',p_background)
    || case when p_groups='[]'::jsonb then '{}'::jsonb else jsonb_build_object('groups',p_groups) end
    || case when p_event_day is null then '{}'::jsonb else jsonb_build_object('eventDay',p_event_day) end)::text,'UTF8')),'hex');
  select * into v_receipt from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_receipt.actor_id<>v_user or v_receipt.command_type<>v_command or v_receipt.payload_hash<>v_payload_hash then
      raise exception 'The operation ID was used with different content.' using errcode='22023';
    end if;
    return v_receipt.response;
  end if;
  if not exists (select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
    and e.status in ('draft','prepared','active')) then
    raise exception 'The activity no longer accepts new maps.' using errcode='42501';
  end if;

  select d.* into v_reserved_draft from private.map_draft_publications r join private.map_drafts d
    on (d.team_id,d.id)=(r.team_id,r.draft_id)
    where r.team_id=p_team_id and r.publication_id=p_operation_id and r.actor_id=v_user and d.event_id=p_event_id;
  if found and (v_reserved_draft.hall_id is distinct from p_hall_id
      or (p_event_day is not null and p_event_day is distinct from v_reserved_draft.event_day)) then
    raise exception 'The reserved map belongs to another activity date or hall.' using errcode='22023';
  end if;
  v_day := private.event_effective_day(p_team_id,p_event_id,coalesce(p_event_day,v_reserved_draft.event_day));

  perform 1 from public.venues v where (v.team_id,v.id)=(p_team_id,p_venue_id) for key share;
  if not found then raise exception 'The venue is unavailable.' using errcode='23503'; end if;
  select * into v_hall from public.halls h where h.id=p_hall_id;
  if found and (v_hall.team_id,v_hall.venue_id,v_hall.name) is distinct from (p_team_id,p_venue_id,v_hall_name) then
    raise exception 'The hall ID does not match this venue and name.' using errcode='22023';
  end if;
  if not found then
    -- Local editor hall IDs may differ across browsers. Resolve the same
    -- (team, venue, name) to one cloud identity even during concurrent publishes.
    insert into public.halls(id,team_id,venue_id,name) values (p_hall_id,p_team_id,p_venue_id,v_hall_name)
      on conflict do nothing returning * into v_hall;
    if not found then
      select * into v_hall from public.halls h
        where (h.team_id,h.venue_id,h.name)=(p_team_id,p_venue_id,v_hall_name);
      if not found then raise exception 'The hall ID is already in use.' using errcode='22023'; end if;
    end if;
  end if;
  if exists (select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,v_hall.id)
    and m.event_day is not distinct from v_day) then
    raise exception 'This activity hall already has a published map.' using errcode='23505';
  end if;
  if v_path is not null and not exists (
    select 1 from storage.objects o where o.bucket_id='stallrun-event-maps' and o.name=v_path
      and o.owner_id=v_user::text and o.archived_at is null and not coalesce(o.is_delete_marker,false)
      and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
      and case when jsonb_typeof(o.metadata->'size')='number'
        then (o.metadata->>'size')::numeric between 1 and 8388608 else false end
  ) then raise exception 'The map image has not been uploaded.' using errcode='23503'; end if;

  v_units := private.derive_event_map_units(p_cells,p_rules);
  perform private.validate_event_map_groups(p_cells,p_groups);
  v_content_hash := encode(sha256(convert_to((jsonb_build_object('schemaVersion',1,'cells',p_cells,
    'units',v_units,'rules',p_rules,'background',p_background)
    || case when p_groups='[]'::jsonb then '{}'::jsonb else jsonb_build_object('groups',p_groups) end)::text,'UTF8')),'hex');
  insert into public.map_templates(team_id,hall_id,name,event_id) values (p_team_id,v_hall.id,v_name,p_event_id)
    returning id into v_template_id;
  insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,background,groups,content_hash,published_at)
    values (p_team_id,v_template_id,1,'published',p_cells,v_units,p_rules,p_background,p_groups,v_content_hash,now())
    returning id into v_template_version_id;
  insert into public.event_maps(team_id,event_id,hall_id,event_day,template_version_id,name)
    values (p_team_id,p_event_id,v_hall.id,v_day,v_template_version_id,v_name)
    returning id into v_map_id;
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    select p_team_id,p_event_id,v_map_id,u->>'cellId',u->>'suffix',u->>'code',u->'hitArea'
    from jsonb_array_elements(v_units) u;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values (p_team_id,p_event_id,p_operation_id,v_command,
      jsonb_build_array(jsonb_build_object('entity','event_map','entityId',v_map_id,'action','upsert')))
    returning revision into v_revision;
  v_result := jsonb_build_object('id',v_map_id,'hall_id',v_hall.id,'event_day',v_day,'booth_count',jsonb_array_length(v_units),'revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values (p_team_id,p_event_id,p_operation_id,v_user,v_command,v_payload_hash,'accepted',v_revision,v_result);
  return v_result;
end;
$$;

-- Existing callers and receipts keep their original signatures and payload hashes.
create or replace function private.attach_event_map_hall(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.attach_event_map_hall_for_day(p_team_id,p_event_id,p_hall_id,p_operation_id,null);
$$;
create function public.attach_event_map_hall_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_operation_id uuid,p_event_day date) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.attach_event_map_hall_for_day(p_team_id,p_event_id,p_hall_id,p_operation_id,p_event_day);
$$;
create or replace function private.apply_event_map_template(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_template_id uuid,
  p_template_revision integer,p_expected_configuration_revision integer,p_operation_id uuid) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.apply_event_map_template_for_day(p_team_id,p_event_id,p_hall_id,p_template_id,p_template_revision,
    p_expected_configuration_revision,p_operation_id,null);
$$;
create function public.apply_event_map_template_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_template_id uuid,
  p_template_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.apply_event_map_template_for_day(p_team_id,p_event_id,p_hall_id,p_template_id,p_template_revision,
    p_expected_configuration_revision,p_operation_id,p_event_day);
$$;
create function public.list_event_map_configuration_for_days(p_team_id uuid,p_event_id uuid)
returns table(team_id uuid,event_id uuid,venue_id uuid,venue_name text,hall_id uuid,hall_name text,configuration_revision integer,
  draft_id uuid,draft_revision integer,draft_name text,source_template_id uuid,source_template_revision integer,source_template_name text,
  source_applied_at timestamptz,published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb,event_day date)
language sql stable security invoker set search_path='' as $$
  select * from private.list_event_map_configuration_for_days(p_team_id,p_event_id);
$$;
create or replace function private.publish_event_map(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_venue_id uuid,p_hall_id uuid,
  p_hall_name text,p_name text,p_cells jsonb,p_rules jsonb,p_background jsonb,p_groups jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.publish_event_map_for_day(p_team_id,p_event_id,p_operation_id,p_venue_id,p_hall_id,
    p_hall_name,p_name,p_cells,p_rules,p_background,p_groups,null);
$$;
create function public.publish_event_map_for_day(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_venue_id uuid,p_hall_id uuid,
  p_hall_name text,p_name text,p_cells jsonb,p_rules jsonb,p_event_day date,p_background jsonb default '{}'::jsonb,
  p_groups jsonb default '[]'::jsonb) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.publish_event_map_for_day(p_team_id,p_event_id,p_operation_id,p_venue_id,p_hall_id,
    p_hall_name,p_name,p_cells,p_rules,p_background,p_groups,p_event_day);
$$;

revoke all on function private.guard_event_map_calendar(),private.event_effective_day(uuid,uuid,date),
  private.adopt_undated_event_maps(uuid,uuid,date),private.event_days_row(uuid,uuid),public.get_event_days(uuid,uuid),
  private.set_event_days(uuid,uuid,date[],bigint),public.set_event_days(uuid,uuid,date[],bigint),
  private.attach_event_map_hall_for_day(uuid,uuid,uuid,uuid,date),public.attach_event_map_hall_for_day(uuid,uuid,uuid,uuid,date),
  private.apply_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date),
  public.apply_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date),
  private.list_event_map_configuration_for_days(uuid,uuid),public.list_event_map_configuration_for_days(uuid,uuid),
  private.publish_event_map_for_day(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb,date),
  public.publish_event_map_for_day(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,date,jsonb,jsonb) from public,anon,authenticated;
grant execute on function private.event_days_row(uuid,uuid),public.get_event_days(uuid,uuid),
  private.set_event_days(uuid,uuid,date[],bigint),public.set_event_days(uuid,uuid,date[],bigint),
  private.attach_event_map_hall_for_day(uuid,uuid,uuid,uuid,date),public.attach_event_map_hall_for_day(uuid,uuid,uuid,uuid,date),
  private.apply_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date),
  public.apply_event_map_template_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date),
  private.list_event_map_configuration_for_days(uuid,uuid),public.list_event_map_configuration_for_days(uuid,uuid),
  private.publish_event_map_for_day(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb,date),
  public.publish_event_map_for_day(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,date,jsonb,jsonb) to authenticated;
notify pgrst,'reload schema';

-- Scope demands and follow-ups to the Tokyo calendar day of each published map.
-- Apply after event-days.sql and the activity access migration.

create or replace function private.demand_resolve_booth(p_team uuid,p_event uuid,p_venue text,p_hall text,p_code text,p_override uuid,p_event_day date)
returns jsonb language sql stable security invoker set search_path='' as $$
  with maps as (
    select m.id,m.template_snapshot->'rules' as rules,v.name as venue,h.name as hall,m.event_day
    from public.event_maps m
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    where (m.team_id,m.event_id)=(p_team,p_event) and (p_event_day is null or m.event_day=p_event_day)
  ), matched_maps as (
    select *, (venue=p_venue and hall=p_hall) as exact
    from maps
    where p_override is null
      and private.demand_location_key(venue)=private.demand_location_key(p_venue)
      and private.demand_location_key(hall)=private.demand_location_key(p_hall)
  ), preferred_maps as (
    select * from matched_maps where exact or not exists (select 1 from matched_maps where exact)
  ), candidates as (
    select b.id,b.normalized_booth_code,m.venue,m.hall,m.event_day
    from preferred_maps m join public.event_booths b
      on (b.team_id,b.event_id,b.event_map_id)=(p_team,p_event,m.id)
    where b.normalized_booth_code=private.demand_booth_code(p_code,m.rules)
    union all
    select b.id,b.normalized_booth_code,m.venue,m.hall,m.event_day
    from public.event_booths b join maps m on m.id=b.event_map_id
    where (b.team_id,b.event_id,b.id)=(p_team,p_event,p_override)
  ), summary as (
    select count(*) as count,
      coalesce(jsonb_agg(jsonb_build_object('eventBoothId',id,'venueName',venue,
        'hallName',hall,'boothCode',normalized_booth_code,'eventDay',event_day) order by event_day,venue,hall,id),'[]'::jsonb) as options
    from (select * from candidates order by event_day,venue,hall,id limit 20) c
  )
  select jsonb_build_object('status',
    case when p_override is not null and summary.count=0 then 'invalid_override'
      when (select count(*) from preferred_maps)>1 or summary.count>1 then 'ambiguous'
      when summary.count=1 then 'ready' else 'unmatched' end,
    'target',case when summary.count=1 and (select count(*) from preferred_maps)<=1 then options->0 else null end,
    'candidates',options)
  from summary;
$$;

revoke all on function private.demand_resolve_booth(uuid,uuid,text,text,text,uuid,date) from public,anon,authenticated;

create or replace function private.demand_import_plan(p_team uuid,p_event uuid,p_document jsonb,p_overrides jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_source text;
  v_customers jsonb := '{}';
  v_booths jsonb := '{}';
  v_seen_targets jsonb := '{}';
  v_notes jsonb := '{}';
  v_seen_pairs jsonb := '{}';
  v_seen_ids jsonb := '{}';
  v_rows jsonb := '[]';
  v_row jsonb;
  v_ref text;
  v_customer_ref text;
  v_name text;
  v_customer_id uuid;
  v_booth_ref text;
  v_code text;
  v_venue text;
  v_hall text;
  v_event_day date;
  v_booth jsonb;
  v_resolved jsonb;
  v_target uuid;
  v_override_text text;
  v_booth_images jsonb;
  v_booth_url text;
  v_note_key text;
  v_booth_note text;
  v_item text;
  v_unit text;
  v_priority text;
  v_note text;
  v_request_images jsonb;
  v_quantity numeric;
  v_price numeric;
  v_normalized jsonb;
  v_hash text;
  v_existing public.source_requests%rowtype;
  v_status text;
  v_can_commit boolean := true;
begin
  if jsonb_typeof(p_document) is distinct from 'object' or octet_length(p_document::text)>524288
    or p_document->>'format' is distinct from 'stallrun.demand-import.v2'
    or p_document->>'currency' is distinct from 'JPY'
    or jsonb_typeof(p_overrides) is distinct from 'object' or octet_length(p_overrides::text)>65536 then
    raise exception 'Provide a valid v2 demand file and booth overrides.' using errcode='22023';
  end if;
  v_source := private.demand_ref(p_document->'sourceSystem',80,'sourceSystem');
  if jsonb_typeof(p_document->'customers') is distinct from 'array'
    or jsonb_typeof(p_document->'booths') is distinct from 'array'
    or jsonb_typeof(p_document->'requests') is distinct from 'array'
    or jsonb_typeof(coalesce(p_document->'boothCustomerNotes','[]')) is distinct from 'array' then
    raise exception 'Demand lists must be JSON arrays.' using errcode='22023';
  end if;
  if jsonb_array_length(p_document->'customers') not between 1 and 200
    or jsonb_array_length(p_document->'booths') not between 1 and 200
    or jsonb_array_length(p_document->'requests') not between 1 and 200
    or jsonb_array_length(coalesce(p_document->'boothCustomerNotes','[]'))>200 then
    raise exception 'The demand file exceeds the permitted row counts.' using errcode='22023';
  end if;

  for v_row in select value from jsonb_array_elements(p_document->'customers') loop
    v_ref := private.demand_ref(v_row->'customerRef',200,'customerRef');
    v_name := private.demand_text(v_row->'displayName',1,200,'displayName');
    if v_customers ? v_ref then raise exception 'Duplicate customer reference.' using errcode='22023'; end if;
    v_customers := v_customers || jsonb_build_object(v_ref,v_name);
  end loop;

  for v_row in select value from jsonb_array_elements(p_document->'booths') loop
    v_ref := private.demand_ref(v_row->'boothRef',200,'boothRef');
    if v_booths ? v_ref then raise exception 'Duplicate booth reference.' using errcode='22023'; end if;
    v_venue := private.demand_text(v_row->'venueName',1,200,'venueName');
    v_hall := private.demand_text(v_row->'hallName',1,120,'hallName');
    v_code := private.demand_text(v_row->'boothCode',1,80,'boothCode');
    v_event_day := null;
    if v_row ? 'eventDay' then
      if jsonb_typeof(v_row->'eventDay') is distinct from 'string' or v_row->>'eventDay' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception 'Provide a valid activity date.' using errcode='22023';
      end if;
      begin
        v_event_day := private.event_effective_day(p_team,p_event,(v_row->>'eventDay')::date);
      exception when invalid_datetime_format or datetime_field_overflow then
        raise exception 'Provide a valid activity date.' using errcode='22023';
      end;
    end if;
    v_booth_images := private.demand_images(v_row->'boothImage');
    v_booth_url := case when v_row->>'boothURL' is not null then private.demand_link(v_row->'boothURL') end;
    v_override_text := p_overrides->>v_ref;
    if p_overrides ? v_ref and (jsonb_typeof(p_overrides->v_ref) is distinct from 'string'
      or v_override_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
      raise exception 'Invalid booth override.' using errcode='22023';
    end if;
    v_resolved := private.demand_resolve_booth(p_team,p_event,v_venue,v_hall,v_code,v_override_text::uuid,v_event_day);
    if v_resolved->>'status'='invalid_override' then
      raise exception 'The selected booth is unavailable in this activity.' using errcode='22023';
    end if;
    v_target := (v_resolved->'target'->>'eventBoothId')::uuid;
    if v_target is not null then
      if v_seen_targets ? v_target::text then
        raise exception 'Multiple booth references resolve to the same booth.' using errcode='22023';
      end if;
      v_seen_targets := v_seen_targets || jsonb_build_object(v_target::text,true);
    end if;
    v_booths := v_booths || jsonb_build_object(v_ref,v_resolved||jsonb_build_object(
      'boothCode',v_code,'eventDay',coalesce(v_resolved->'target'->>'eventDay',v_event_day::text),'venueName',v_venue,'hallName',v_hall,'boothImage',v_booth_images,'boothURL',v_booth_url));
  end loop;
  if exists (select 1 from jsonb_object_keys(p_overrides) k where not v_booths ? k) then
    raise exception 'The file does not contain an overridden booth reference.' using errcode='22023';
  end if;

  for v_row in select value from jsonb_array_elements(coalesce(p_document->'boothCustomerNotes','[]')) loop
    v_booth_ref := private.demand_ref(v_row->'boothRef',200,'boothRef');
    v_customer_ref := private.demand_ref(v_row->'customerRef',200,'customerRef');
    v_note_key := jsonb_build_array(v_booth_ref,v_customer_ref)::text;
    if not v_booths ? v_booth_ref or not v_customers ? v_customer_ref or v_notes ? v_note_key then
      raise exception 'Invalid or duplicate customer booth note.' using errcode='22023';
    end if;
    v_notes := v_notes || jsonb_build_object(v_note_key,private.demand_text(v_row->'note',1,2000,'customer booth note'));
  end loop;

  for v_row in select value from jsonb_array_elements(p_document->'requests') loop
    v_ref := private.demand_ref(v_row->'externalRequestId',200,'externalRequestId');
    v_booth_ref := private.demand_ref(v_row->'boothRef',200,'boothRef');
    v_customer_ref := private.demand_ref(v_row->'customerRef',200,'customerRef');
    if v_seen_ids ? v_ref or not v_booths ? v_booth_ref or not v_customers ? v_customer_ref then
      raise exception 'Invalid or duplicate demand reference.' using errcode='22023';
    end if;
    v_seen_ids := v_seen_ids || jsonb_build_object(v_ref,true);
    v_booth := v_booths->v_booth_ref;
    v_name := v_customers->>v_customer_ref;
    v_target := (v_booth->'target'->>'eventBoothId')::uuid;
    v_item := private.demand_text(v_row->'itemName',1,300,'itemName');
    v_unit := private.demand_text(v_row->'unitLabel',1,24,'unitLabel');
    v_priority := private.demand_text(coalesce(v_row->'priority','"normal"'::jsonb),1,10,'priority');
    v_note := private.demand_text(coalesce(v_row->'note','""'::jsonb),0,2000,'note');
    v_request_images := private.demand_images(v_row->'requestImage');
    v_note_key := jsonb_build_array(v_booth_ref,v_customer_ref)::text;
    v_seen_pairs := v_seen_pairs || jsonb_build_object(v_note_key,true);
    v_booth_note := v_notes->>v_note_key;

    if jsonb_typeof(v_row->'quantityRequested') is distinct from 'number'
      or coalesce(jsonb_typeof(v_row->'maxUnitPriceMinor'),'absent') not in ('number','null')
      or v_priority not in ('high','normal','low') then
      raise exception 'Invalid quantity, price or priority.' using errcode='22023';
    end if;
    v_quantity := (v_row->>'quantityRequested')::numeric;
    v_price := (v_row->>'maxUnitPriceMinor')::numeric;
    if v_quantity not between 1 and 1000000 or trunc(v_quantity)<>v_quantity
      or (v_price is not null and (v_price not between 0 and 9007199254740991 or trunc(v_price)<>v_price)) then
      raise exception 'Demand quantities and prices must be bounded integers.' using errcode='22023';
    end if;

    v_normalized := jsonb_build_object('customerRef',v_customer_ref,'customerName',v_name,'eventBoothId',v_target,
      'itemName',v_item,'unitLabel',v_unit,'quantityRequested',v_quantity::integer,'maxUnitPriceMinor',v_price::bigint,
      'priority',v_priority,'note',v_note,'requestImage',v_request_images);
    v_hash := encode(sha256(convert_to(v_normalized::text,'UTF8')),'hex');
    v_status := v_booth->>'status';
    if v_status='ready' then
      select c.id into v_customer_id from private.demand_customers c where
        (c.team_id,c.source_system,c.customer_ref)=(p_team,v_source,v_customer_ref);
      select * into v_existing from public.source_requests r where
        (r.team_id,r.event_id,r.source_system,r.external_request_id)=(p_team,p_event,v_source,v_ref);
      if exists (select 1 from private.demand_customers c where c.id=v_customer_id and c.display_name<>v_name)
        or exists (select 1 from private.demand_booth_details d
          where (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,v_target)
            and ((v_booth->'boothImage'<>'[]'::jsonb and d.images is distinct from v_booth->'boothImage')
              or (v_booth->>'boothURL' is not null and d.booth_url is distinct from v_booth->>'boothURL')))
        or (v_booth_note is not null and exists (select 1 from private.demand_booth_customer_notes n
          where (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(p_team,p_event,v_target,v_customer_id)
            and n.note<>v_booth_note)) then
        v_status := 'conflict';
      elsif v_existing.id is not null then
        v_status := case when v_existing.payload_hash=v_hash and v_existing.event_booth_id=v_target
          and exists (select 1 from public.booth_tasks t where
            (t.team_id,t.event_id,t.source_request_id)=(p_team,p_event,v_existing.id))
          and ((v_booth->'boothImage'='[]'::jsonb and v_booth->>'boothURL' is null) or exists (
            select 1 from private.demand_booth_details d
            where (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,v_target)))
          and (v_booth_note is null or exists (
            select 1 from private.demand_booth_customer_notes n
            where (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(p_team,p_event,v_target,v_customer_id)))
          then 'duplicate' else 'conflict' end;
      end if;
    end if;
    v_can_commit := v_can_commit and v_status in ('ready','duplicate');
    v_rows := v_rows || jsonb_build_array(v_normalized||jsonb_build_object(
      'externalRequestId',v_ref,'boothRef',v_booth_ref,'venueName',v_booth->>'venueName',
      'hallName',v_booth->>'hallName','boothCode',v_booth->>'boothCode','eventDay',v_booth->>'eventDay','status',v_status,
      'candidates',v_booth->'candidates','payloadHash',v_hash,'boothCustomerNote',v_booth_note,
      'boothImage',v_booth->'boothImage','boothURL',v_booth->>'boothURL','original',v_row));
  end loop;
  if exists (select 1 from jsonb_object_keys(v_notes) k where not v_seen_pairs ? k) then
    raise exception 'A booth customer note has no matching request.' using errcode='22023';
  end if;

  return jsonb_build_object('canCommit',v_can_commit,'rows',v_rows);
end;
$$;

create or replace function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language plpgsql stable security definer set search_path='' as $$
declare v_user uuid := private.member_actor();
begin
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canRead')::boolean,false) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return query
    select jsonb_build_object(
      'taskId',t.id,'requestId',r.id,'eventBoothId',b.id,'eventMapId',m.id,'eventDay',m.event_day,'venueName',v.name,'hallName',h.name,
      'boothCode',b.normalized_booth_code,'sourceSystem',coalesce(c.source_system,r.source_system),'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',r.item_name,'quantityRequested',r.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',r.max_unit_price_minor,'priority',r.priority,'requestImage',r.request_images,'note',r.note,
      'boothCustomerNote',n.note,'boothImage',coalesce(d.images,'[]'::jsonb),'boothURL',d.booth_url,
      'assignedTo',t.assigned_to,'executionStatus',t.execution_status,'resultStatus',t.result_status)
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(b.team_id,b.event_id,b.id,c.id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
    order by t.id limit 100;
end;
$$;

create or replace function private.can_write_field_deferrals(p_team_id uuid,p_event_id uuid,p_actor uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select private.can_write_field(p_team_id,p_event_id,p_actor);
$$;

create or replace function private.get_field_deferrals(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_access jsonb := private.member_access(p_team_id,p_event_id,v_actor);
  v_manage boolean := coalesce((v_access->>'canManage')::boolean,false);
  v_can_write boolean := private.can_write_field_deferrals(p_team_id,p_event_id,v_actor);
  v_is_participant boolean := private.can_write_field(p_team_id,p_event_id,v_actor);
  v_result jsonb;
begin
  if v_access->>'canRead' is distinct from 'true' then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  select jsonb_build_object(
    'teamId',e.team_id,'eventId',e.id,'userId',v_actor,
    'startsAt',e.starts_at,'endsAt',e.ends_at,'scheduleRevision',e.field_schedule_revision::text,
    'canManage',v_manage,'canWrite',v_can_write,'serverNow',statement_timestamp(),
    'outcomes',coalesce((select jsonb_agg(jsonb_build_object(
      'taskId',o.task_id,'resolution',o.resolution,'resolvedAt',o.resolved_at,'signingNote',o.signing_note
    ) order by o.resolved_at desc,o.task_id)
      from private.field_deferral_outcomes o
      join public.field_deferrals d on (d.team_id,d.event_id,d.task_id)=(o.team_id,o.event_id,o.task_id)
        and d.removed_at is not null and d.revision=o.terminal_revision
      where o.team_id=e.team_id and o.event_id=e.id),'[]'::jsonb),
    'rows',coalesce((select jsonb_agg(jsonb_build_object(
      'taskId',d.task_id,'dueAt',d.due_at,'leadMinutes',d.lead_minutes,'messageTemplate',d.message_template,
      'signingNote',d.signing_note,'recipientId',d.recipient_id,'revision',d.revision::text,
      'boothCode',b.normalized_booth_code,'itemName',r.item_name,'recipientName',tm.display_name,
      'audience',jsonb_strip_nulls(jsonb_build_object('kind',d.audience_kind,'userId',d.audience_user_id,'venueId',d.audience_venue_id)),
      'audienceLabel',case d.audience_kind when 'all' then '全体成员' when 'person' then target.display_name
        when 'venue' then venue.name else tm.display_name end,
      'notifyMe',case d.audience_kind
        when 'all' then v_is_participant
        when 'person' then v_is_participant and d.audience_user_id=v_actor
        when 'venue' then coalesce(v_actor=any(private.field_venue_members(d.team_id,d.event_id,d.audience_venue_id)),false)
        else d.recipient_id=v_actor end,
      'canEdit',v_can_write and (d.recipient_id=v_actor or v_manage)
    ) order by d.due_at,d.task_id)
      from public.field_deferrals d
      join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
      join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      join public.team_members tm on (tm.team_id,tm.user_id)=(d.team_id,d.recipient_id)
      left join public.team_members target on (target.team_id,target.user_id)=(d.team_id,d.audience_user_id)
      left join public.venues venue on (venue.team_id,venue.id)=(d.team_id,d.audience_venue_id)
      where d.team_id=e.team_id and d.event_id=e.id and d.removed_at is null),'[]'::jsonb)
  ) into v_result from public.events e where e.team_id=p_team_id and e.id=p_event_id;
  return v_result;
end $$;

create or replace function private.write_field_deferral(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_manage boolean;
  v_event public.events%rowtype;
  v_previous private.field_deferral_receipts%rowtype;
  v_existing public.field_deferrals%rowtype;
  v_kind text := p_command->>'kind';
  v_task_id uuid;
  v_revision bigint;
  v_due timestamptz;
  v_event_day date;
  v_start timestamptz;
  v_end timestamptz;
  v_lead integer;
  v_template text;
  v_note text;
  v_audience text;
  v_audience_user uuid;
  v_audience_venue uuid;
  v_resolution text;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or pg_column_size(p_command) > 8192 or v_kind is null or v_kind not in ('schedule','save','remove','resolve') then
    raise exception 'Invalid deferral command.' using errcode='22023';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  select * into strict v_event from public.events where team_id=p_team_id and id=p_event_id;
  v_manage := coalesce((private.member_access(p_team_id,p_event_id,v_actor)->>'canManage')::boolean,false);
  if (v_kind='schedule' and not v_manage)
    or (v_kind<>'schedule' and not private.can_write_field_deferrals(p_team_id,p_event_id,v_actor)) then
    raise exception 'The activity does not permit this follow-up action.' using errcode='42501';
  end if;

  select * into v_previous from private.field_deferral_receipts
    where team_id=p_team_id and event_id=p_event_id and operation_id=p_operation_id;
  if found then
    if v_previous.actor_id<>v_actor or v_previous.command is distinct from p_command then
      raise exception 'Operation identifier already used.' using errcode='22023';
    end if;
    return private.get_field_deferrals(p_team_id,p_event_id);
  end if;

  v_revision := (p_command->>'revision')::bigint;
  if v_kind='schedule' then
    v_start := (p_command->>'startsAt')::timestamptz;
    v_end := (p_command->>'endsAt')::timestamptz;
    if v_revision is distinct from v_event.field_schedule_revision then
      raise exception 'Activity schedule changed.' using errcode='40001';
    end if;
    if v_start is null or v_end is null or not isfinite(v_start) or not isfinite(v_end) or v_start>=v_end then
      raise exception 'Activity start and end times are required.' using errcode='22023';
    end if;
    if exists (select 1 from public.field_deferrals d
        join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(d.team_id,d.event_id,d.task_id)
        join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
        join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
        where (d.team_id,d.event_id)=(p_team_id,p_event_id) and d.removed_at is null
          and (m.event_day is null or m.event_day between (v_start at time zone 'Asia/Tokyo')::date and (v_end at time zone 'Asia/Tokyo')::date)
          and d.due_at not between v_start+interval '1 hour' and v_end+interval '1 hour') then
      raise exception 'A scheduled follow-up is outside the new activity time range.' using errcode='22023';
    end if;
    update public.events set starts_at=v_start,ends_at=v_end,field_schedule_revision=field_schedule_revision+1
      where team_id=p_team_id and id=p_event_id;
  else
    v_task_id := (p_command->>'taskId')::uuid;
    select m.event_day into v_event_day from public.booth_tasks t
      join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,v_task_id);
    if not found then
      raise exception 'The activity task is unavailable.' using errcode='42501';
    end if;
    select * into v_existing from public.field_deferrals d where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task_id);
    if v_existing.task_id is not null and v_existing.removed_at is null then
      if v_existing.recipient_id<>v_actor and not v_manage then
        raise exception 'Only the follow-up recipient or an activity manager can edit it.' using errcode='42501';
      end if;
      if v_revision is distinct from v_existing.revision then
        raise exception 'Follow-up changed.' using errcode='40001';
      end if;
    elsif v_revision is not null or v_kind in ('remove','resolve') then
      raise exception 'Follow-up changed.' using errcode='40001';
    end if;

    if v_kind in ('remove','resolve') then
      if v_kind='resolve' then
        v_resolution := p_command->>'resolution';
        if v_resolution is null or v_resolution not in ('signed','cancelled') then
          raise exception 'Invalid follow-up resolution.' using errcode='22023';
        end if;
        insert into private.field_deferral_outcomes(
          team_id,event_id,task_id,terminal_revision,resolution,resolved_at,resolved_by,signing_note
        ) values(p_team_id,p_event_id,v_task_id,v_existing.revision+1,v_resolution,now(),v_actor,v_existing.signing_note);
      end if;
      update public.field_deferrals set removed_at=now(),updated_at=now(),revision=revision+1
        where (team_id,event_id,task_id)=(p_team_id,p_event_id,v_task_id);
    else
      v_due := (p_command->>'dueAt')::timestamptz;
      v_lead := (p_command->>'leadMinutes')::integer;
      v_template := btrim(p_command->>'messageTemplate');
      v_note := coalesce(btrim(p_command->>'signingNote'),'');
      v_audience := p_command->'audience'->>'kind';
      v_audience_user := (p_command->'audience'->>'userId')::uuid;
      v_audience_venue := (p_command->'audience'->>'venueId')::uuid;
      if v_due is null or not isfinite(v_due)
        or (v_event_day is not null and (v_due at time zone 'Asia/Tokyo')::date is distinct from v_event_day)
        or (v_event.starts_at is not null and v_event.ends_at is not null
          and (v_event_day is null or v_event_day between (v_event.starts_at at time zone 'Asia/Tokyo')::date and (v_event.ends_at at time zone 'Asia/Tokyo')::date)
          and v_due not between v_event.starts_at+interval '1 hour' and v_event.ends_at+interval '1 hour')
        or v_lead is null or v_lead not between 0 and 45 or v_lead % 5 <> 0
        or v_template is null or length(v_template) not between 1 and 300 or length(v_note)>500
        or v_audience is null or v_audience not in ('self','all','person','venue')
        or (v_audience='person') is distinct from (v_audience_user is not null)
        or (v_audience='venue') is distinct from (v_audience_venue is not null) then
        raise exception 'Invalid follow-up time or reminder.' using errcode='22023';
      end if;
      if v_audience='person' and not private.can_write_field(p_team_id,p_event_id,v_audience_user) then
        raise exception 'The reminder participant is unavailable.' using errcode='22023';
      end if;
      if v_audience='venue' and not exists(select 1 from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
          where (m.team_id,m.event_id,h.venue_id)=(p_team_id,p_event_id,v_audience_venue)) then
        raise exception 'The reminder venue is unavailable.' using errcode='22023';
      end if;
      insert into public.field_deferrals as d(team_id,event_id,task_id,recipient_id,due_at,lead_minutes,message_template,signing_note,
          audience_kind,audience_user_id,audience_venue_id)
      values(p_team_id,p_event_id,v_task_id,v_actor,v_due,v_lead,v_template,v_note,v_audience,v_audience_user,v_audience_venue)
      on conflict (team_id,event_id,task_id) do update set
        recipient_id=case when d.removed_at is null and v_audience<>'self' then d.recipient_id else excluded.recipient_id end,
        due_at=excluded.due_at,lead_minutes=excluded.lead_minutes,message_template=excluded.message_template,
        audience_kind=excluded.audience_kind,audience_user_id=excluded.audience_user_id,audience_venue_id=excluded.audience_venue_id,
        signing_note=excluded.signing_note,revision=d.revision+1,updated_at=now(),removed_at=null;
    end if;
  end if;
  insert into private.field_deferral_receipts(team_id,event_id,operation_id,actor_id,command)
    values(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
  return private.get_field_deferrals(p_team_id,p_event_id);
end $$;

notify pgrst,'reload schema';

-- Add versioned field handoff and a read-only draft/final settlement report.
-- Existing purchase facts, write receipts and finalized lines remain unchanged.

create or replace function private.field_task_for_write(p_team_id uuid,p_event_id uuid,p_item jsonb,p_user uuid)
returns public.booth_tasks language plpgsql volatile security invoker set search_path='' as $$
declare v_task public.booth_tasks%rowtype;
begin
  if jsonb_typeof(p_item) is distinct from 'object'
    or jsonb_typeof(p_item->'version') is distinct from 'string'
    or coalesce(p_item->>'version','') !~ '^[1-9][0-9]{0,18}$' then
    raise exception 'A task and its current version are required.' using errcode='22023';
  end if;
  select * into v_task from public.booth_tasks t
  where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(p_item->>'taskId')::uuid);
  if not found or v_task.version::text is distinct from p_item->>'version'
    or (p_user is not null and v_task.assigned_to is not null and v_task.assigned_to<>p_user) then
    raise exception 'The task is no longer available at this version.' using errcode='40001';
  end if;
  return v_task;
end;
$$;

create or replace function private.field_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_existing public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_task public.booth_tasks%rowtype;
  v_request public.source_requests%rowtype;
  v_purchase public.purchase_records%rowtype;
  v_prev uuid;
  v_task_id uuid;
  v_assignee uuid;
  v_task_version bigint;
  v_booth public.event_booths%rowtype;
  v_customer uuid;
  v_settlement uuid;
  v_version integer;
  v_total bigint;
  v_snapshot_hash text;
  v_quantity integer;
  v_price bigint;
  v_status text;
  v_note text;
  v_item_name text;
  v_customer_name text;
  v_changes jsonb := '[]'::jsonb;
  v_response jsonb;
  v_entry jsonb;
  v_revision bigint;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('claim','handoff','record','mark','add','finalize') then
    raise exception 'Invalid field operation.' using errcode='22023';
  end if;
  v_command_type := 'field_'||v_type;
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canRead')::boolean,false) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  if v_type='handoff' then
    if not (p_command ? 'assigneeId')
      or jsonb_typeof(p_command->'assigneeId') not in ('null','string') then
      raise exception 'Choose an eligible assignee or release the task.' using errcode='22023';
    end if;
    v_assignee := (p_command->>'assigneeId')::uuid;
  end if;
  -- Serialize assignment, membership and purchase writes in the same event.
  perform private.lock_member_scope(p_team_id,p_event_id,array_remove(array[v_user,v_assignee],null));
  if (v_type='finalize' and not private.can_manage_event(p_team_id,p_event_id))
    or (v_type<>'finalize' and not private.can_write_field(p_team_id,p_event_id,v_user)) then
    raise exception 'The account cannot perform this operation.' using errcode='42501';
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if v_existing.actor_id<>v_user or v_existing.command_type<>v_command_type or v_existing.payload_hash<>v_hash then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;

  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event.status in ('closed','archived') or exists(
    select 1 from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
  ) then raise exception 'The activity has finished.' using errcode='23514'; end if;

  if v_type='claim' then
    if jsonb_typeof(p_command->'items') is distinct from 'array' then
      raise exception 'Task selections are required.' using errcode='22023';
    end if;
    if jsonb_array_length(p_command->'items') not between 1 and 100 then
      raise exception 'Select between one and one hundred tasks.' using errcode='22023';
    end if;
    for v_entry in select value from jsonb_array_elements(p_command->'items') loop
      v_task := private.field_task_for_write(p_team_id,p_event_id,v_entry,v_user);
      if v_task.execution_status='done' then
        raise exception 'A completed task cannot be claimed.' using errcode='40001';
      end if;
      update public.booth_tasks set assigned_to=v_user,version=version+1,updated_at=now()
        where id=v_task.id;
      v_changes := v_changes||jsonb_build_array(
        jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert')
      );
    end loop;
  elsif v_type='handoff' then
    -- A manager can recover tasks assigned to a participant who has lost access.
    -- All other actors are still limited to their own current assignment.
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,
      case when private.can_manage_event(p_team_id,p_event_id) then null else v_user end);
    if v_task.assigned_to is null or v_task.execution_status='done' then
      raise exception 'Only a claimed, unfinished task can be handed off.' using errcode='40001';
    end if;
    if v_task.assigned_to is not distinct from v_assignee then
      raise exception 'Choose a different assignee.' using errcode='22023';
    end if;
    if v_assignee is not null and not private.can_write_field(p_team_id,p_event_id,v_assignee) then
      raise exception 'The new assignee cannot work on this activity.' using errcode='42501';
    end if;
    v_task_id := v_task.id;
    update public.booth_tasks set assigned_to=v_assignee,execution_status='assigned',
      version=version+1,updated_at=now() where id=v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.id,
      'action','upsert','assignedFrom',v_task.assigned_to,'assignedTo',v_assignee));
  elsif v_type='record' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,v_user);
    v_task_id := v_task.id;
    v_quantity := private.field_integer(p_command->'quantity',0,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      if v_price::numeric*v_quantity>9007199254740991 then
        raise exception 'Purchase amount is outside the accepted range.' using errcode='22023';
      end if;
    end if;
    v_note := private.demand_text(p_command->'note',0,2000,'purchase note');
    v_status := p_command->>'resultStatus';
    if v_status is null or v_status not in ('purchased','partial','unavailable','cancelled') then
      raise exception 'Choose a purchase result.' using errcode='22023';
    end if;
    select * into strict v_request from public.source_requests r where r.id=v_task.source_request_id;
    select p.id into v_prev from private.field_latest_purchases(p_team_id,p_event_id) p where p.task_id=v_task.id;
    insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,
      unit_price_minor,result_status,note,supersedes_record_id,recorded_by)
    values(p_team_id,p_event_id,v_task.id,v_task.source_request_id,v_quantity,v_price,v_status,v_note,v_prev,v_user)
    returning * into v_purchase;
    update public.booth_tasks set assigned_to=v_user,execution_status='done',result_status=v_purchase.result_status,
      provisional_result=null,version=version+1,updated_at=now(),
      exception_flags=array_remove(array[
        case when v_purchase.result_status='partial' then 'partial_purchase' end,
        case when v_quantity>v_request.quantity_requested then 'over_purchase' end,
        case when v_quantity>0 and v_price>v_request.max_unit_price_minor then 'price_exceeds_limit' end
      ],null)
    where id=v_task.id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'),
      jsonb_build_object('entity','purchase_record','entityId',v_purchase.id,'action','upsert')
    );
  elsif v_type='mark' then
    v_task := private.field_task_for_write(p_team_id,p_event_id,p_command,v_user);
    v_task_id := v_task.id;
    if v_task.execution_status='done' then
      raise exception 'A completed task cannot receive a provisional result.' using errcode='40001';
    end if;
    v_status := p_command->>'mark';
    if not (p_command ? 'mark') or (v_status is not null and v_status not in ('partial','unavailable')) then
      raise exception 'Choose a provisional result.' using errcode='22023';
    end if;
    update public.booth_tasks set provisional_result=v_status,version=version+1,updated_at=now()
      where id=v_task.id returning version into v_task_version;
    v_changes := jsonb_build_array(jsonb_build_object('entity','booth_task','entityId',v_task.id,'action','upsert'));
  elsif v_type='add' then
    if v_event.status='settling' then
      raise exception 'The activity no longer accepts new requests.' using errcode='23514';
    end if;
    select * into v_booth from public.event_booths b
      where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'boothId')::uuid);
    if not found then raise exception 'Select a booth from the published activity map.' using errcode='22023'; end if;
    v_item_name := btrim(private.demand_text(p_command->'itemName',1,300,'item name'));
    v_customer_name := btrim(private.demand_text(p_command->'customerName',1,200,'customer name'));
    v_note := private.demand_text(p_command->'note',0,2000,'request note');
    v_quantity := private.field_integer(p_command->'quantity',1,1000000);
    if not (p_command ? 'unitPriceMinor') then
      raise exception 'Provide the unit price or an explicit null.' using errcode='22023';
    end if;
    if p_command->'unitPriceMinor'<>'null'::jsonb then
      v_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
    end if;
    insert into private.demand_customers(team_id,source_system,customer_ref,display_name)
      values(p_team_id,'stallrun.field.temporary',p_event_id::text||':'||p_operation_id::text,v_customer_name) returning id into v_customer;
    insert into public.source_requests(team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
      requested_booth_code,item_name,note,quantity_requested,max_unit_price_minor,event_booth_id,resolved_at,customer_id,unit_label)
    values(p_team_id,p_event_id,'stallrun.field.temporary',p_operation_id::text,p_command,v_hash,v_booth.normalized_booth_code,
      v_item_name,nullif(v_note,''),v_quantity,v_price,v_booth.id,now(),v_customer,'件')
    returning * into v_request;
    insert into public.booth_tasks(team_id,event_id,source_request_id,event_booth_id)
      values(p_team_id,p_event_id,v_request.id,v_booth.id) returning id into v_task_id;
    v_changes := jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request.id,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task_id,'action','upsert')
    );
  else
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' then
      raise exception 'The activity changed. Review the latest settlement before confirming.' using errcode='40001';
    end if;
    select coalesce(max(s.version),0)+1 into v_version from public.settlement_versions s
      where (s.team_id,s.event_id)=(p_team_id,p_event_id);
    insert into public.settlement_versions(team_id,event_id,version,based_on_revision)
      values(p_team_id,p_event_id,v_version,v_event.last_revision) returning id into v_settlement;
    insert into public.settlement_lines(team_id,event_id,settlement_version_id,purchase_record_id,source_request_id)
      select p_team_id,p_event_id,v_settlement,p.id,p.source_request_id
      from private.field_latest_purchases(p_team_id,p_event_id) p;
    select encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_object(
      'purchaseRecordId',l.purchase_record_id,'sourceRequestId',l.source_request_id,'quantity',l.quantity,
      'unitPriceMinor',l.unit_price_minor,'request',l.request_snapshot
    ) order by l.source_request_id),'[]'::jsonb)::text,'UTF8')),'hex')
      into v_snapshot_hash from public.settlement_lines l where l.settlement_version_id=v_settlement;
    -- The existing guard recomputes the total and rejects missing or unpriced facts.
    update public.settlement_versions set status='finalized',finalized_by=v_user,finalized_at=now(),
      snapshot_hash=v_snapshot_hash,total_minor=0 where id=v_settlement returning total_minor into v_total;
    v_changes := jsonb_build_array(jsonb_build_object('entity','settlement_version','entityId',v_settlement,'action','upsert'));
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,v_changes) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision',v_revision::text,'taskId',v_task_id,'taskVersion',v_task_version::text,'purchaseId',v_purchase.id,
    'settlementId',v_settlement,'totalMinor',v_total
  ));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_user,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function public.field_snapshot(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_snapshot(p_team_id,p_event_id)||jsonb_build_object(
    'canManageEvent',private.can_manage_event(p_team_id,p_event_id));
$$;

create function private.field_settlement_request_details(p_team_id uuid,p_event_id uuid,p_request_id uuid,p_recorder_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object(
    'boothCode',coalesce(b.normalized_booth_code,r.requested_booth_code),
    'venueName',v.name,'hallName',h.name,'eventDay',to_jsonb(m)->>'event_day',
    'unitLabel',r.unit_label,'customerId',r.customer_id,'customerName',c.display_name,
    'recorderName',tm.display_name)
    from public.source_requests r
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    left join public.team_members tm on (tm.team_id,tm.user_id)=(p_team_id,p_recorder_id)
    where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p_request_id);
$$;
revoke all on function private.field_settlement_request_details(uuid,uuid,uuid,uuid) from public,anon,authenticated;

create or replace function private.guard_settlement_line() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare parent_status text; r public.purchase_records%rowtype; s public.source_requests%rowtype;
begin
  if tg_op='UPDATE' and (new.team_id,new.event_id,new.settlement_version_id,new.id)
    is distinct from (old.team_id,old.event_id,old.settlement_version_id,old.id) then
    raise exception 'settlement line identity cannot change' using errcode='23514';
  end if;
  if tg_op='DELETE' then
    select v.status into parent_status from public.settlement_versions v where v.team_id=old.team_id
      and v.event_id=old.event_id and v.id=old.settlement_version_id for update;
  else
    select v.status into parent_status from public.settlement_versions v where v.team_id=new.team_id
      and v.event_id=new.event_id and v.id=new.settlement_version_id for update;
  end if;
  if parent_status='finalized' then raise exception 'finalized settlement lines are immutable' using errcode='23514'; end if;
  if tg_op='DELETE' then return old; end if;
  select p.* into r from public.purchase_records p where p.team_id=new.team_id and p.event_id=new.event_id
    and p.id=new.purchase_record_id and p.source_request_id=new.source_request_id;
  if not found then raise exception 'settlement purchase record mismatch' using errcode='23503'; end if;
  select sr.* into s from public.source_requests sr where sr.team_id=new.team_id and sr.event_id=new.event_id and sr.id=new.source_request_id;
  new.quantity := r.quantity; new.unit_price_minor := r.unit_price_minor;
  new.request_snapshot := jsonb_build_object('requestId',s.id,'sourceSystem',s.source_system,
    'externalRequestId',s.external_request_id,'itemName',s.item_name,'quantityRequested',s.quantity_requested,
    'requestedBoothCode',s.requested_booth_code,'eventBoothId',s.event_booth_id,'resultStatus',r.result_status,
    'exceptionReason',r.exception_reason)
    ||private.field_settlement_request_details(r.team_id,r.event_id,r.source_request_id,r.recorded_by);
  return new;
end;
$$;
create function private.field_settlement_report(p_team_id uuid,p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_final public.settlement_versions%rowtype;
  v_revision bigint;
  v_lines jsonb;
begin
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canManage')::boolean,false) then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select last_revision into strict v_revision from public.events
    where (team_id,id)=(p_team_id,p_event_id);
  select * into v_final from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized'
    order by s.version desc limit 1;

  with selected_purchases as (
    select p.id,p.quantity,p.unit_price_minor,p.amount_minor,null::jsonb request_snapshot
      from private.field_latest_purchases(p_team_id,p_event_id) p where v_final.id is null
    union all
    select l.purchase_record_id,l.quantity,l.unit_price_minor,l.amount_minor,l.request_snapshot
      from public.settlement_lines l
      where (l.team_id,l.event_id,l.settlement_version_id)=(p_team_id,p_event_id,v_final.id)
  )
  select coalesce(jsonb_agg(
    (case when s.request_snapshot ? 'recorderName' then s.request_snapshot
      else private.field_settlement_request_details(p_team_id,p_event_id,r.id,p.recorded_by) end)
    ||jsonb_build_object(
      'requestId',r.id,'itemName',r.item_name,'quantityRequested',r.quantity_requested,
      'quantity',s.quantity,'unitPriceMinor',s.unit_price_minor,'amountMinor',s.amount_minor,
      'resultStatus',p.result_status,'note',p.note,'recordedBy',p.recorded_by,'recordedAt',p.recorded_at
    ) order by r.id),'[]'::jsonb)
    into v_lines
    from selected_purchases s
    join public.purchase_records p on (p.team_id,p.event_id,p.id)=(p_team_id,p_event_id,s.id)
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,p.source_request_id);

  return jsonb_build_object('revision',v_revision::text,'settlementId',v_final.id,
    'version',v_final.version,'basedOnRevision',v_final.based_on_revision::text,
    'totalMinor',v_final.total_minor,'lines',v_lines);
end;
$$;

create function public.field_settlement_report(p_team_id uuid,p_event_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  select private.field_settlement_report(p_team_id,p_event_id);
$$;

revoke all on function private.field_settlement_report(uuid,uuid),public.field_settlement_report(uuid,uuid)
  from public,anon,authenticated;
grant execute on function private.field_settlement_report(uuid,uuid),public.field_settlement_report(uuid,uuid) to authenticated;

notify pgrst,'reload schema';

commit;
