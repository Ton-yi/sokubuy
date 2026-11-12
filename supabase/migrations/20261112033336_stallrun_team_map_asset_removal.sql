-- Retire individual team catalogue entries without deleting their historical
-- foreign keys, immutable template versions, activity maps or receipts.
begin;

alter table public.venues add column archived_at timestamptz;
alter table public.halls add column archived_at timestamptz;
alter table private.map_drafts add column archived_at timestamptz;
drop index public.halls_venue_name;
create unique index halls_venue_name on public.halls(team_id,venue_id,name) where archived_at is null;

create function private.delete_team_map_asset(
  p_team_id uuid,p_kind text,p_asset_id uuid,p_expected_revision integer,p_operation_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid:=private.lock_map_asset_scope(p_team_id,null,'catalogue');
  v_payload jsonb:=jsonb_build_object('kind',p_kind,'id',p_asset_id,'expectedRevision',p_expected_revision);
  v_result jsonb;
  v_revision integer;
  v_archived timestamptz;
  v_venue uuid;
  v_reason text;
  v_detached integer:=0;
begin
  if p_kind is null or p_kind not in ('venue','hall','template') or p_asset_id is null
    or p_expected_revision is null or p_expected_revision<1 then
    raise exception 'Choose a team catalogue item and its current revision.' using errcode='22023';
  end if;
  v_result:=private.map_asset_replay(p_team_id,p_operation_id,v_actor,'delete_team_map_asset',v_payload);
  if v_result is not null then return v_result; end if;

  case p_kind
    when 'venue' then
      select v.revision,v.archived_at into v_revision,v_archived from public.venues v
        where (v.team_id,v.id)=(p_team_id,p_asset_id) for update;
    when 'hall' then
      select h.revision,h.archived_at,h.venue_id into v_revision,v_archived,v_venue from public.halls h
        where (h.team_id,h.id)=(p_team_id,p_asset_id) for update;
    when 'template' then
      select d.revision,d.archived_at into v_revision,v_archived from private.map_drafts d
        where (d.team_id,d.id)=(p_team_id,p_asset_id) and d.event_id is null for update;
  end case;
  if v_revision is null then raise exception 'The team catalogue item is unavailable.' using errcode='42501'; end if;
  if v_archived is not null or v_revision<>p_expected_revision then
    raise exception 'The team catalogue item changed. Refresh before trying again.' using errcode='40001';
  end if;

  if p_kind='venue' and exists(select 1 from public.halls h
      where (h.team_id,h.venue_id)=(p_team_id,p_asset_id) and h.archived_at is null) then
    v_reason:='venue_has_halls';
  elsif p_kind='hall' then
    if exists(select 1 from private.map_drafts d where (d.team_id,d.hall_id)=(p_team_id,p_asset_id)
        and d.event_id is null and d.archived_at is null) then
      v_reason:='hall_has_templates';
    elsif exists(
      select 1 from public.event_maps m join public.events e on (e.team_id,e.id)=(m.team_id,m.event_id)
        where (m.team_id,m.hall_id)=(p_team_id,p_asset_id) and e.status not in ('closed','archived')
      union all
      select 1 from private.map_drafts d join public.events e on (e.team_id,e.id)=(d.team_id,d.event_id)
        where (d.team_id,d.hall_id)=(p_team_id,p_asset_id) and d.archived_at is null
          and d.source_template_id is null and e.status not in ('closed','archived')
      union all
      select 1 from private.event_map_halls c join public.events e on (e.team_id,e.id)=(c.team_id,c.event_id)
        where (c.team_id,c.hall_id)=(p_team_id,p_asset_id) and c.draft_id is not null
          and e.status not in ('closed','archived')
      union all
      select 1 from public.booth_tasks t join public.events e on (e.team_id,e.id)=(t.team_id,t.event_id)
        where (t.team_id,t.field_location_hall_id)=(p_team_id,p_asset_id) and t.archived_at is null
          and e.status not in ('closed','archived')
      union all
      select 1 from private.event_map_halls c join public.events e on (e.team_id,e.id)=(c.team_id,c.event_id)
        join private.field_chat_rooms r on (r.team_id,r.event_id,r.venue_id)=(c.team_id,c.event_id,v_venue)
          and r.event_day is not distinct from c.event_day
        where (c.team_id,c.hall_id)=(p_team_id,p_asset_id) and e.status not in ('closed','archived')
    ) then
      v_reason:='hall_used_by_activity';
    end if;
  end if;
  if v_reason is not null then
    return jsonb_build_object('kind',p_kind,'id',p_asset_id,'removed',false,'reason',v_reason);
  end if;

  case p_kind
    when 'venue' then
      update public.venues v set archived_at=clock_timestamp() where (v.team_id,v.id)=(p_team_id,p_asset_id);
    when 'hall' then
      -- New attachments and uses take a key-share lock on the hall first.
      -- Detach only the unused open configurations checked above. Their
      -- original operation receipts and completed activity history remain.
      delete from private.event_map_halls c using public.events e
        where (c.team_id,c.event_id)=(e.team_id,e.id) and (c.team_id,c.hall_id)=(p_team_id,p_asset_id)
          and c.draft_id is null and e.status not in ('closed','archived');
      get diagnostics v_detached=row_count;
      update public.halls h set archived_at=clock_timestamp() where (h.team_id,h.id)=(p_team_id,p_asset_id);
    when 'template' then
      update private.map_drafts d set archived_at=clock_timestamp() where (d.team_id,d.id)=(p_team_id,p_asset_id);
  end case;
  v_result:=jsonb_build_object('kind',p_kind,'id',p_asset_id,'removed',true)
    || case when p_kind='hall' then jsonb_build_object('detachedEmptyDays',v_detached) else '{}'::jsonb end;
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,payload,result)
    values(p_team_id,p_operation_id,v_actor,'delete_team_map_asset',v_payload,v_result);
  return v_result;
end $$;

create function public.delete_team_map_asset(
  p_team_id uuid,p_kind text,p_asset_id uuid,p_expected_revision integer,p_operation_id uuid
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.delete_team_map_asset(p_team_id,p_kind,p_asset_id,p_expected_revision,p_operation_id);
$$;
revoke all on function private.delete_team_map_asset(uuid,text,uuid,integer,uuid),
  public.delete_team_map_asset(uuid,text,uuid,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function private.delete_team_map_asset(uuid,text,uuid,integer,uuid),
  public.delete_team_map_asset(uuid,text,uuid,integer,uuid) to authenticated;

create or replace function private.save_map_venue(p_team_id uuid,p_venue_id uuid,p_expected_revision integer,p_name text,p_address text,p_description text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,null,'catalogue');
  v_name text := regexp_replace(p_name,'^[[:space:]]+|[[:space:]]+$','','g');
  v_address text := nullif(regexp_replace(p_address,'^[[:space:]]+|[[:space:]]+$','','g'),'');
  v_description text := nullif(regexp_replace(p_description,'^[[:space:]]+|[[:space:]]+$','','g'),'');
  v_payload jsonb;v_result jsonb;v_venue public.venues%rowtype;
begin
  if p_venue_id is null or p_expected_revision is null or p_expected_revision<0 or v_name is null
    or length(v_name) not between 1 and 200 or v_name collate "C" ~ '[[:cntrl:]]'
    or length(v_address)>300 or length(v_description)>2000 then raise exception 'Invalid venue details.' using errcode='22023'; end if;
  v_payload := jsonb_build_object('venueId',p_venue_id,'expectedRevision',p_expected_revision,'name',v_name,'address',v_address,'description',v_description);
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'save_map_venue',v_payload);
  if v_result is not null then return v_result; end if;
  select * into v_venue from public.venues v where v.id=p_venue_id for update;
  if found then
    if v_venue.archived_at is not null and v_venue.team_id=p_team_id then
      raise exception 'The venue was removed from the team catalogue.' using errcode='40001'; end if;
    if v_venue.team_id<>p_team_id then raise exception 'The venue ID is unavailable.' using errcode='22023'; end if;
    if p_expected_revision=0 then
      if (v_venue.name,v_venue.address,v_venue.description) is distinct from (v_name,v_address,v_description) then
        raise exception 'The venue ID was already used.' using errcode='22023'; end if;
    else
      if v_venue.revision<>p_expected_revision or v_venue.revision>=2147483647 then raise exception 'The venue was updated elsewhere.' using errcode='40001'; end if;
      update public.venues v set name=v_name,address=v_address,description=v_description,revision=v.revision+1,
        saved_by=v_user,updated_at=clock_timestamp() where v.id=p_venue_id returning * into v_venue;
    end if;
  elsif p_expected_revision=0 then
    insert into public.venues(id,team_id,name,address,description,created_by,saved_by)
      values(p_venue_id,p_team_id,v_name,v_address,v_description,v_user,v_user) returning * into v_venue;
  else raise exception 'The venue was updated elsewhere.' using errcode='40001'; end if;
  v_result := private.map_venue_row(v_venue);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,payload,result)
    values(p_team_id,p_operation_id,v_user,'save_map_venue',v_payload,v_result);
  return v_result;
end;
$$;

create or replace function private.save_map_hall(p_team_id uuid,p_venue_id uuid,p_hall_id uuid,p_expected_revision integer,p_name text,p_operation_id uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.lock_map_asset_scope(p_team_id,null,'catalogue');
  v_name text := regexp_replace(p_name,'^[[:space:]]+|[[:space:]]+$','','g');
  v_payload jsonb;v_result jsonb;v_hall public.halls%rowtype;
begin
  if p_hall_id is null or p_venue_id is null or p_expected_revision is null or p_expected_revision<0
    or v_name is null or length(v_name) not between 1 and 120 or v_name collate "C" ~ '[[:cntrl:]]' then
    raise exception 'Invalid hall details.' using errcode='22023'; end if;
  v_payload := jsonb_build_object('venueId',p_venue_id,'hallId',p_hall_id,'expectedRevision',p_expected_revision,'name',v_name);
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'save_map_hall',v_payload);
  if v_result is not null then return v_result; end if;
  perform 1 from public.venues v where v.team_id=p_team_id and v.id=p_venue_id and v.archived_at is null for key share;
  if not found then raise exception 'The venue is unavailable.' using errcode='23503'; end if;
  select * into v_hall from public.halls h where h.id=p_hall_id for update;
  if found then
    if v_hall.archived_at is not null and v_hall.team_id=p_team_id then
      raise exception 'The hall was removed from the team catalogue.' using errcode='40001'; end if;
    if (v_hall.team_id,v_hall.venue_id) is distinct from (p_team_id,p_venue_id) then
      raise exception 'The hall ID belongs to another venue.' using errcode='22023'; end if;
    if p_expected_revision=0 then
      if v_hall.name is distinct from v_name then raise exception 'The hall ID was already used.' using errcode='22023'; end if;
    else
      if v_hall.revision<>p_expected_revision or v_hall.revision>=2147483647 then raise exception 'The hall was updated elsewhere.' using errcode='40001'; end if;
      update public.halls h set name=v_name,revision=h.revision+1,saved_by=v_user,updated_at=clock_timestamp()
        where h.id=p_hall_id returning * into v_hall;
    end if;
  elsif p_expected_revision=0 then
    insert into public.halls(id,team_id,venue_id,name,created_by,saved_by)
      values(p_hall_id,p_team_id,p_venue_id,v_name,v_user,v_user) returning * into v_hall;
  else raise exception 'The hall was updated elsewhere.' using errcode='40001'; end if;
  v_result := private.map_hall_row(v_hall);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,payload,result)
    values(p_team_id,p_operation_id,v_user,'save_map_hall',v_payload,v_result);
  return v_result;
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
  if v_draft.archived_at is not null or (v_draft.source_template_id is not null and not exists(
      select 1 from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id,c.draft_id)
        =(v_draft.team_id,v_draft.event_id,v_draft.hall_id,v_draft.id)
        and c.event_day is not distinct from v_draft.event_day)) then
    raise exception 'The map draft was removed or superseded.' using errcode='40001'; end if;
  if v_draft.revision<>p_expected_revision or v_draft.revision>=2147483647 then raise exception 'A newer map asset revision exists.' using errcode='40001'; end if;
  perform private.validate_map_draft_file(p_file,p_location);
  if p_location is not null then
    select h.id into v_hall from public.halls h where h.team_id=p_team_id and h.id=(p_location->>'hallId')::uuid
      and h.archived_at is null and h.venue_id=(p_location->>'venueId')::uuid and (h.name=p_location->>'hallName' or h.id=v_draft.hall_id) for key share;
    if not found then
      select v.location into v_previous_location from private.map_draft_versions v
        where v.team_id=p_team_id and v.draft_id=p_draft_id and v.revision=v_draft.revision;
      if not found or v_draft.hall_id is not null or v_previous_location is distinct from p_location then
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

create or replace function private.attach_event_map_hall_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_operation_id uuid,p_event_day date) returns jsonb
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
  perform 1 from public.halls h where h.team_id=p_team_id and h.id=p_hall_id and h.archived_at is null for key share;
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

create or replace function private.apply_event_map_template_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_template_id uuid,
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
    or p_expected_configuration_revision is null or p_expected_configuration_revision<0 then
    raise exception 'Choose a saved template version and the current activity hall configuration.' using errcode='22023'; end if;
  v_result := private.map_asset_replay(p_team_id,p_operation_id,v_user,'apply_event_map_template',v_payload);
  if v_result is not null then return v_result; end if;
  v_day := private.event_effective_day(p_team_id,p_event_id,p_event_day);
  select * into v_hall from public.halls h where (h.team_id,h.id)=(p_team_id,p_hall_id)
    and h.archived_at is null for key share;
  if not found then raise exception 'The cloud hall is unavailable.' using errcode='23503'; end if;
  select * into v_configuration from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and c.event_day is not distinct from v_day for update;
  -- The event write lock serializes hall attachment, apply and publication.
  -- Revision zero represents the absence of a configuration.
  if not found and p_expected_configuration_revision<>0 then
    raise exception 'Add this hall to the activity first.' using errcode='23503'; end if;
  if coalesce(v_configuration.revision,0)<>p_expected_configuration_revision or v_configuration.revision>=2147483647 then
    raise exception 'The activity hall configuration was updated elsewhere.' using errcode='40001'; end if;
  if exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and m.event_day is not distinct from v_day) then
    raise exception 'A published activity map cannot be replaced.' using errcode='23505'; end if;
  select v.* into v_source from private.map_drafts d join private.map_draft_versions v
    on (v.team_id,v.draft_id)=(d.team_id,d.id)
    where d.team_id=p_team_id and d.id=p_template_id and d.event_id is null and d.archived_at is null and v.revision=p_template_revision for key share of d;
  if not found then raise exception 'The team template version is unavailable.' using errcode='23503'; end if;
  if v_source.hall_id is distinct from p_hall_id then
    raise exception 'Choose a team template version assigned to this cloud hall.' using errcode='22023'; end if;
  if v_hall.venue_id is distinct from (v_source.location->>'venueId')::uuid then
    raise exception 'The cloud hall is unavailable.' using errcode='23503'; end if;
  select jsonb_build_object('venueId',venue.id,'venueName',venue.name,'hallId',v_hall.id,'hallName',v_hall.name)
    into v_location from public.venues venue where venue.team_id=p_team_id and venue.id=v_hall.venue_id;
  if v_source.image_hash is not null and (not private.map_asset_image_matches(v_source.image_path,p_team_id,null,v_source.image_hash)
    or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_source.image_path
      and o.archived_at is null and not coalesce(o.is_delete_marker,false))) then
    raise exception 'The source template image is unavailable.' using errcode='23503'; end if;
  perform private.validate_map_draft_file(v_source.file,v_location);
  if p_expected_configuration_revision=0 then
    insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
      values(p_team_id,p_event_id,p_hall_id,v_day,v_user)
      on conflict on constraint event_map_halls_hall_day_key do nothing;
    if not found then
      raise exception 'The activity hall configuration was updated elsewhere.' using errcode='40001'; end if;
  end if;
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

create or replace function private.publish_event_map_for_day(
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

  perform 1 from public.venues v where (v.team_id,v.id)=(p_team_id,p_venue_id) and v.archived_at is null for key share;
  if not found then raise exception 'The venue is unavailable.' using errcode='23503'; end if;
  select * into v_hall from public.halls h where h.id=p_hall_id for key share;
  if found and (v_hall.team_id,v_hall.venue_id,v_hall.name) is distinct from (p_team_id,p_venue_id,v_hall_name) then
    raise exception 'The hall ID does not match this venue and name.' using errcode='22023';
  end if;
  if found and v_hall.archived_at is not null then
    raise exception 'The hall was removed from the team catalogue.' using errcode='23503';
  end if;
  if not found then
    -- Local editor hall IDs may differ across browsers. Resolve the same
    -- (team, venue, name) to one cloud identity even during concurrent publishes.
    insert into public.halls(id,team_id,venue_id,name) values (p_hall_id,p_team_id,p_venue_id,v_hall_name)
      on conflict do nothing returning * into v_hall;
    if not found then
      select * into v_hall from public.halls h
        where (h.team_id,h.venue_id,h.name)=(p_team_id,p_venue_id,v_hall_name) and h.archived_at is null for key share;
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

create or replace function private.list_map_drafts(p_team_id uuid,p_event_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz,
  team_id uuid,event_id uuid,image_path text,created_by uuid,created_at timestamptz,saved_by uuid,
  source_template_id uuid,source_template_revision integer,source_applied_at timestamptz,venue_id uuid,hall_id uuid)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,p_event_id,'read') then raise exception 'Map assets are unavailable.' using errcode='42501'; end if;
  return query select v.draft_id,v.revision,v.file,v.location,v.image_hash,v.saved_at,v.team_id,d.event_id,v.image_path,
    d.owner_id,d.created_at,v.saved_by,d.source_template_id,d.source_template_revision,d.source_applied_at,h.venue_id,h.id
  from private.map_drafts d join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
  left join public.halls h on h.team_id=d.team_id and h.id=d.hall_id
  where d.team_id=p_team_id and d.event_id is not distinct from p_event_id and d.archived_at is null
    and (d.source_template_id is null or exists(select 1 from private.event_map_halls c
      where (c.team_id,c.event_id,c.hall_id,c.draft_id)=(d.team_id,d.event_id,d.hall_id,d.id)
        and c.event_day is not distinct from d.event_day))
  order by v.saved_at desc,d.id;
end;
$$;

create or replace function private.list_map_draft_versions(p_team_id uuid,p_event_id uuid,p_draft_id uuid)
returns table(id uuid,revision integer,file jsonb,location jsonb,image_hash text,saved_at timestamptz,
  team_id uuid,event_id uuid,image_path text,created_by uuid,created_at timestamptz,saved_by uuid,
  source_template_id uuid,source_template_revision integer,source_applied_at timestamptz,venue_id uuid,hall_id uuid)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,p_event_id,'read') then raise exception 'Map history is unavailable.' using errcode='42501'; end if;
  return query select v.draft_id,v.revision,v.file,v.location,v.image_hash,v.saved_at,v.team_id,d.event_id,v.image_path,
    d.owner_id,d.created_at,v.saved_by,d.source_template_id,d.source_template_revision,d.source_applied_at,h.venue_id,h.id
  from private.map_drafts d join private.map_draft_versions v on (v.team_id,v.draft_id)=(d.team_id,d.id)
  left join public.halls h on h.team_id=d.team_id and h.id=v.hall_id
  where d.team_id=p_team_id and d.id=p_draft_id and d.event_id is not distinct from p_event_id and d.archived_at is null order by v.revision desc;
end;
$$;

create or replace function private.list_map_halls(p_team_id uuid,p_venue_id uuid default null)
returns table(id uuid,team_id uuid,venue_id uuid,name text,revision integer,created_by uuid,saved_by uuid,created_at timestamptz,updated_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,null,'read') then raise exception 'The team catalogue is unavailable.' using errcode='42501'; end if;
  return query select h.id,h.team_id,h.venue_id,h.name,h.revision,h.created_by,h.saved_by,h.created_at,h.updated_at
    from public.halls h where h.team_id=p_team_id and h.archived_at is null and (p_venue_id is null or h.venue_id=p_venue_id) order by h.name,h.id;
end;
$$;

create or replace function private.list_activity_map_assets(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_venues jsonb; v_halls jsonb; v_templates jsonb;
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'write') then
    raise exception 'Activity map assets are unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(to_jsonb(v) order by v.name,v.id),'[]'::jsonb) into v_venues
    from public.venues v where v.team_id=p_team_id and v.archived_at is null;
  select coalesce(jsonb_agg(to_jsonb(h) order by h.name,h.id),'[]'::jsonb) into v_halls
    from public.halls h where h.team_id=p_team_id and h.archived_at is null;
  select coalesce(jsonb_agg(private.map_draft_row(v) order by v.saved_at desc,d.id),'[]'::jsonb) into v_templates
    from private.map_drafts d join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
    where d.team_id=p_team_id and d.event_id is null and d.archived_at is null and d.hall_id is not null;
  return jsonb_build_object('venues',v_venues,'halls',v_halls,'templates',v_templates);
end $$;

create or replace function private.list_event_map_templates(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_templates jsonb;
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'write') then
    raise exception 'Activity map templates are unavailable.' using errcode='42501';
  end if;
  select coalesce(jsonb_agg(private.map_draft_row(v) order by p.added_at desc,p.template_id,p.template_revision desc),'[]'::jsonb)
    into v_templates
  from private.activity_map_templates p
  join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision)
  join private.map_drafts d on (d.team_id,d.id)=(p.team_id,p.template_id)
  where (p.team_id,p.event_id)=(p_team_id,p_event_id) and d.archived_at is null;
  return v_templates;
end;
$$;

create or replace function private.add_event_map_template(p_team_id uuid,p_event_id uuid,p_template_id uuid,p_template_revision integer)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare v_version private.map_draft_versions%rowtype;
begin
  if p_event_id is null or p_template_id is null or p_template_revision is null or p_template_revision<1 then
    raise exception 'Choose an activity and a saved template version.' using errcode='22023';
  end if;
  perform private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  select v.* into v_version from private.map_draft_versions v
  join private.map_drafts d on (d.team_id,d.id)=(v.team_id,v.draft_id)
  where (v.team_id,v.draft_id,v.revision)=(p_team_id,p_template_id,p_template_revision)
    and d.event_id is null and d.archived_at is null and v.hall_id is not null for key share of d;
  if not found then raise exception 'Choose an available team template version assigned to a hall.' using errcode='23503'; end if;
  insert into private.activity_map_templates(team_id,event_id,template_id,template_revision)
  values(p_team_id,p_event_id,p_template_id,p_template_revision) on conflict do nothing;
  return private.map_draft_row(v_version);
end;
$$;

-- Keep old empty attachment receipts. Active activity map pickers omit those
-- tombstones, while completed activities still show their original configuration.
create function private.show_activity_map_hall(p_config private.event_map_halls,p_published_map_id uuid)
returns boolean language sql stable security invoker set search_path='' as $$
  select p_config.draft_id is not null or p_published_map_id is not null or exists (
    select 1 from public.halls h where (h.team_id,h.id)=(p_config.team_id,p_config.hall_id) and h.archived_at is null
  ) or exists (
    select 1 from public.events e where (e.team_id,e.id)=(p_config.team_id,p_config.event_id) and e.status in ('closed','archived')
  );
$$;

-- Map replacement preview is read-only. The write's history insert locks the
-- source revision owner row and rejects a concurrent archive.
create function private.guard_active_replacement_template() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from private.map_drafts d where (d.team_id,d.id)=(new.team_id,new.source_template_id)
    and d.event_id is null and d.archived_at is null for key share;
  if not found then raise exception 'The team template version is unavailable.' using errcode='23503'; end if;
  return new;
end $$;
create trigger event_map_replacement_active_template before insert on private.event_map_replacements
  for each row execute function private.guard_active_replacement_template();

-- Serialize venue-room creation with retirement of the last hall that could
-- host the room. Existing rooms and their messages keep the original venue.
create function private.guard_active_chat_venue_hall() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from public.halls h where (h.team_id,h.venue_id)=(new.team_id,new.venue_id) and h.archived_at is null
    and (exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(new.team_id,new.event_id,h.id)
      and m.event_day is not distinct from new.event_day)
      or exists(select 1 from private.event_map_halls c where (c.team_id,c.event_id,c.hall_id)=(new.team_id,new.event_id,h.id)
        and c.event_day is not distinct from new.event_day))
    order by h.id limit 1 for key share;
  if not found then raise exception 'Choose a venue configured for this activity day.' using errcode='22023'; end if;
  return new;
end $$;
create trigger field_chat_room_active_hall before insert on private.field_chat_rooms
  for each row when (new.kind='venue') execute function private.guard_active_chat_venue_hall();

revoke all on function private.show_activity_map_hall(private.event_map_halls,uuid),
  private.guard_active_replacement_template(),private.guard_active_chat_venue_hall() from public,anon,authenticated,service_role;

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
      and private.show_activity_map_hall(c,row.published_map_id)
      and c.event_day is not distinct from private.event_effective_day(p_team_id,p_event_id,null)
    order by row.venue_name,row.hall_name,row.hall_id;
end;
$$;

create or replace function private.list_event_map_configuration_for_days(p_team_id uuid,p_event_id uuid)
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
    where c.team_id=p_team_id and c.event_id=p_event_id and private.show_activity_map_hall(c,row.published_map_id) order by row.event_day,row.venue_name,row.hall_name,row.hall_id;
end;
$$;

create or replace function private.event_map_replacement_source(p_map public.event_maps,p_template_id uuid,p_template_revision integer)
returns private.map_draft_versions
language plpgsql stable security invoker set search_path='' as $$
declare v_source private.map_draft_versions%rowtype;
begin
  select v.* into v_source from private.activity_map_templates p join private.map_draft_versions v
    on (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision)
    join private.map_drafts d on (d.team_id,d.id)=(p.team_id,p.template_id)
    where d.archived_at is null and (p.team_id,p.event_id,p.template_id,p.template_revision)
      =(p_map.team_id,p_map.event_id,p_template_id,p_template_revision)
      and v.hall_id=p_map.hall_id;
  if not found then raise exception 'Choose a pinned template revision for this hall.' using errcode='23503'; end if;
  return v_source;
end;
$$;

create or replace function private.field_chat_venue_in_day(t uuid,e uuid,d date,v uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select 1 from public.halls h where (h.team_id,h.venue_id)=(t,v) and h.archived_at is null
    and (exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(t,e,h.id)
      and m.event_day is not distinct from d)
      or exists(select 1 from private.event_map_halls eh where (eh.team_id,eh.event_id,eh.hall_id)=(t,e,h.id)
        and eh.event_day is not distinct from d)));
$$;

notify pgrst,'reload schema';
commit;
