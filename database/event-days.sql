-- Explicit Tokyo calendar days and separate hall configurations within the same activity.
begin;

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
commit;
