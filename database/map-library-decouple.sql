-- Keep each activity's editable version separate from its immutable live publication.
begin;

alter table private.event_map_halls
  add column if not exists published_draft_revision integer
    check (published_draft_revision is null or published_draft_revision > 0),
  add column if not exists published_version_id uuid;

-- Compare the receipt text to a stored integer so malformed or oversized values cannot be cast.
create function private.activity_map_receipt_revision(p_team_id uuid,p_event_id uuid,p_map_id uuid,p_draft_id uuid)
returns integer language sql stable strict security invoker set search_path='' as $$
  select v.revision
  from private.map_asset_command_receipts cr
  join private.map_draft_versions v on (v.team_id,v.draft_id)=(cr.team_id,p_draft_id)
    and v.revision::text=cr.payload->>'sourceRevision'
  where (cr.team_id,cr.event_id)=(p_team_id,p_event_id)
    and cr.command_type in ('apply_activity_map','apply_activity_map_for_day','apply_activity_map_copy_for_day')
    and cr.result->>'published_map_id'=p_map_id::text and cr.payload->>'sourceId'=p_draft_id::text
    and (cr.payload->>'sourceRevision') ~ '^[1-9][0-9]*$'
  order by cr.created_at desc,cr.operation_id limit 1;
$$;
revoke all on function private.activity_map_receipt_revision(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;

with live as (
  select c.team_id,c.event_id,c.hall_id,c.event_day,m.template_version_id,
    case when r.source_template_id=c.draft_id then r.source_template_revision
      when r.map_id is null then private.activity_map_receipt_revision(c.team_id,c.event_id,m.id,c.draft_id) end as revision
  from private.event_map_halls c
  join private.map_drafts d on (d.team_id,d.event_id,d.id)=(c.team_id,c.event_id,c.draft_id)
  join public.event_maps m on (m.team_id,m.event_id,m.hall_id)=(c.team_id,c.event_id,c.hall_id)
    and m.event_day is not distinct from c.event_day
  left join private.event_map_replacements r on (r.team_id,r.event_id,r.map_id,r.replacement_version_id)
    =(m.team_id,m.event_id,m.id,m.template_version_id)
  where c.draft_id is not null and c.published_draft_revision is null
)
update private.event_map_halls c set published_draft_revision=live.revision,published_version_id=live.template_version_id from live
where (c.team_id,c.event_id,c.hall_id)=(live.team_id,live.event_id,live.hall_id)
  and c.event_day is not distinct from live.event_day and live.revision is not null;

do $$
declare old_fk name;
begin
  select conname into strict old_fk from pg_constraint
    where contype='f' and conrelid='private.event_map_replacements'::regclass
      and confrelid='private.activity_map_templates'::regclass;
  execute format('alter table private.event_map_replacements drop constraint %I',old_fk);
end;
$$;
alter table private.event_map_replacements
  add constraint event_map_replacements_source_version_fkey
  foreign key (team_id,source_template_id,source_template_revision)
  references private.map_draft_versions(team_id,draft_id,revision);

create or replace function private.validate_map_draft_file(p_file jsonb,p_location jsonb) returns void
language plpgsql immutable security invoker set search_path = '' as $$
declare
  v_background jsonb := p_file->'background';
  v_numbering jsonb := p_file->'numbering';
  v_width numeric;
  v_height numeric;
begin
  if jsonb_typeof(p_file) is distinct from 'object' or octet_length(p_file::text)>2101248
    or p_file - array['format','name','numbering','cells','background','groups','zoomRule','labelStyle'] <> '{}'::jsonb
    or p_file->>'format' is distinct from 'stallrun.map-template.v1'
    or jsonb_typeof(p_file->'name') is distinct from 'string' or length(p_file->>'name') not between 1 and 200
    or p_file->>'name' !~ '[^[:space:]]' or (p_file->>'name') collate "C" ~ '[[:cntrl:]]'
    or jsonb_typeof(v_numbering) is distinct from 'object'
    or jsonb_typeof(p_file->'cells') is distinct from 'array' then
    raise exception 'Invalid map draft file.' using errcode='22023';
  end if;
  if p_file ? 'zoomRule' and not private.valid_map_zoom_rule(p_file->'zoomRule') then
    raise exception 'Invalid default map zoom rule.' using errcode='22023';
  end if;
  if p_file ? 'labelStyle' and not private.valid_map_label_style(p_file->'labelStyle',true) then
    raise exception 'Invalid map label style.' using errcode='22023';
  end if;
  if jsonb_array_length(p_file->'cells')>0 then
    perform private.derive_event_map_units(p_file->'cells',v_numbering);
  elsif v_numbering - array['format','numberWidth','splitNumbering'] <> '{}'::jsonb
    or (v_numbering ? 'splitNumbering' and (jsonb_typeof(v_numbering->'splitNumbering')<>'string'
      or v_numbering->>'splitNumbering' not in ('increment','suffix')))
    or jsonb_typeof(v_numbering->'format') is distinct from 'string'
    or v_numbering->>'format' not in ('hyphenated','compact')
    or jsonb_typeof(v_numbering->'numberWidth') is distinct from 'number' then
    raise exception 'Invalid draft numbering.' using errcode='22023';
  else
    v_width := (v_numbering->>'numberWidth')::numeric;
    if v_width not between 1 and 8 or trunc(v_width)<>v_width then
      raise exception 'Invalid draft numbering width.' using errcode='22023';
    end if;
  end if;

  if p_file ? 'groups' then
    perform private.validate_event_map_groups(p_file->'cells',p_file->'groups');
  end if;

  if v_background is not null then
    if jsonb_typeof(v_background) is distinct from 'object'
      or v_background - array['name','width','height','opacity'] <> '{}'::jsonb
      or jsonb_typeof(v_background->'name') is distinct from 'string'
      or length(v_background->>'name') not between 1 and 200 or v_background->>'name' !~ '[^[:space:]]'
      or (v_background->>'name') collate "C" ~ '[[:cntrl:]]'
      or jsonb_typeof(v_background->'width') is distinct from 'number'
      or jsonb_typeof(v_background->'height') is distinct from 'number'
      or jsonb_typeof(v_background->'opacity') is distinct from 'number' then
      raise exception 'Invalid draft background.' using errcode='22023';
    end if;
    v_width := (v_background->>'width')::numeric;
    v_height := (v_background->>'height')::numeric;
    if v_width not between 1 and 16384 or v_height not between 1 and 16384
      or trunc(v_width)<>v_width or trunc(v_height)<>v_height or v_width*v_height>134217728
      or (v_background->>'opacity')::numeric not between 0 and 1 then
      raise exception 'Invalid draft background dimensions or opacity.' using errcode='22023';
    end if;
  end if;

  if p_location is not null and (
    jsonb_typeof(p_location) is distinct from 'object'
    or p_location - array['venueId','venueName','hallId','hallName'] <> '{}'::jsonb
    or jsonb_typeof(p_location->'venueId') is distinct from 'string'
    or jsonb_typeof(p_location->'hallId') is distinct from 'string'
    or p_location->>'venueId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    or p_location->>'hallId' !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    or jsonb_typeof(p_location->'venueName') is distinct from 'string'
    or length(p_location->>'venueName') not between 1 and 200 or p_location->>'venueName' !~ '[^[:space:]]'
    or (p_location->>'venueName') collate "C" ~ '[[:cntrl:]]'
    or jsonb_typeof(p_location->'hallName') is distinct from 'string'
    or length(p_location->>'hallName') not between 1 and 120 or p_location->>'hallName' !~ '[^[:space:]]'
    or (p_location->>'hallName') collate "C" ~ '[[:cntrl:]]'
  ) then raise exception 'Invalid draft venue or hall.' using errcode='22023'; end if;
end;
$$;

-- Share the same media checks across legacy Storage and ready S3 objects.
create function private.map_library_image_available(p_bucket text,p_path text,p_owner uuid default null)
returns boolean language sql stable security invoker set search_path='' as $$
  select exists(select 1 from private.media_storage_objects o where (o.bucket_id,o.name)=(p_bucket,p_path)
    and (p_owner is null or o.owner_id=p_owner::text)
    and o.archived_at is null and not coalesce(o.is_delete_marker,false)
    and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
    and case when jsonb_typeof(o.metadata->'size')='number'
      then (o.metadata->>'size')::numeric between 1 and 20971520 else false end);
$$;

create function private.reconstruct_map_template_file(p_name text,p_version public.template_versions)
returns jsonb language sql immutable strict security invoker set search_path='' as $$
  select jsonb_build_object('format','stallrun.map-template.v1','name',btrim(p_name),
    'numbering',p_version.rules,'cells',p_version.cells)
    || case when p_version.groups<>'[]'::jsonb then jsonb_build_object('groups',p_version.groups) else '{}'::jsonb end
    || case when p_version.zoom_rule is not null then jsonb_build_object('zoomRule',p_version.zoom_rule) else '{}'::jsonb end
    || case when p_version.label_style is not null then jsonb_build_object('labelStyle',p_version.label_style) else '{}'::jsonb end
    || case when p_version.background<>'{}'::jsonb
      then jsonb_build_object('background',p_version.background-array['path','bucket']) else '{}'::jsonb end;
$$;

create function private.map_library_hall_location(p_team_id uuid,p_hall_id uuid,p_require_active boolean)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare v_location jsonb;
begin
  select jsonb_build_object('venueId',v.id,'venueName',v.name,'hallId',h.id,'hallName',h.name)
    into v_location from public.halls h join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    where (h.team_id,h.id)=(p_team_id,p_hall_id)
      and (not p_require_active or (h.archived_at is null and v.archived_at is null)) for share of v,h;
  if not found then raise exception 'The cloud venue or hall is unavailable.' using errcode='23503'; end if;
  return v_location;
end;
$$;

-- Append to the configured activity draft when replacing from the library. The owner is
-- part of the immutable version FK; saved_by records the actor performing this copy.
create function private.copy_activity_map_version(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_day date,
  p_existing_id uuid,p_file jsonb,p_location jsonb,p_hash text,p_path text,p_operation_id uuid,p_actor uuid,p_now timestamptz)
returns private.map_draft_versions language plpgsql volatile security invoker set search_path='' as $$
declare v_draft private.map_drafts%rowtype; v_version private.map_draft_versions%rowtype;
begin
  perform private.validate_map_draft_file(p_file,p_location);
  select * into v_draft from private.map_drafts d
    where (d.team_id,d.event_id,d.id)=(p_team_id,p_event_id,p_existing_id)
      and d.event_day is not distinct from p_day and d.archived_at is null for update;
  if found then
    if v_draft.revision>=2147483647 then raise exception 'The map revision limit was reached.' using errcode='40001'; end if;
    v_draft.revision:=v_draft.revision+1;
  else
    insert into private.map_drafts(owner_id,team_id,id,event_id,event_day,revision,created_at,hall_id)
      values(p_actor,p_team_id,gen_random_uuid(),p_event_id,p_day,1,p_now,p_hall_id) returning * into v_draft;
  end if;
  insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,
      image_hash,image_path,saved_by,saved_at,hall_id)
    values(v_draft.owner_id,p_team_id,v_draft.id,v_draft.revision,p_operation_id,p_file,p_location,
      p_hash,p_path,p_actor,p_now,p_hall_id) returning * into v_version;
  if v_draft.id=p_existing_id then
    update private.map_drafts d set revision=v_version.revision,publication_id=null,hall_id=p_hall_id,
      source_template_id=null,source_template_revision=null,source_applied_at=null
      where (d.team_id,d.id)=(p_team_id,v_draft.id);
  end if;
  return v_version;
end;
$$;

revoke all on function private.map_library_image_available(text,text,uuid),
  private.reconstruct_map_template_file(text,public.template_versions),private.map_library_hall_location(uuid,uuid,boolean),
  private.copy_activity_map_version(uuid,uuid,uuid,date,uuid,jsonb,jsonb,text,text,uuid,uuid,timestamptz)
  from public,anon,authenticated,service_role;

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
    if p_image_path is null and not exists(select 1 from private.media_storage_objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_path) then
      select v.image_path into v_path from private.map_draft_versions v where v.team_id=p_team_id and v.draft_id=p_draft_id and v.image_hash=p_image_hash
        order by v.revision desc limit 1;
      v_path := coalesce(v_path,v_draft.owner_id::text||'/'||p_team_id::text||'/'||coalesce(p_event_id::text,'template')||'/'||p_image_hash);
    end if;
    if not (p_file ? 'background') or not private.map_asset_image_matches(v_path,p_team_id,p_event_id,p_image_hash)
      or not exists(select 1 from private.media_storage_objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_path
        and o.archived_at is null and not coalesce(o.is_delete_marker,false) and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when jsonb_typeof(o.metadata->'size')='number' then (o.metadata->>'size')::numeric between 1 and 20971520 else false end) then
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
      where (event_map_halls.draft_id is null and event_map_halls.applied_template_id is null)
         or event_map_halls.draft_id=excluded.draft_id;
  end if;
  return private.map_draft_row(v_version);
end;
$$;

create or replace function private.event_map_configuration_row(p_configuration private.event_map_halls) returns jsonb
language sql stable strict security invoker set search_path='' as $$
  select jsonb_build_object('team_id',c.team_id,'event_id',c.event_id,'venue_id',venue.id,'venue_name',venue.name,
    'hall_id',h.id,'hall_name',h.name,'event_day',c.event_day,'configuration_revision',c.revision,
    'draft_id',d.id,'draft_revision',v.revision,'draft_name',v.file->>'name',
    'source_template_id',origin.id,'source_template_revision',origin.revision,
    'source_template_name',source.file->>'name',
    'source_applied_at',case when d.id is not null then d.source_applied_at else coalesce(r.replaced_at,c.applied_template_at) end,
    'published_map_id',published.id,'updated_at',c.updated_at,'updated_by',c.updated_by,
    'draft',case when v.draft_id is not null then private.map_draft_row(v) end,
    'published_draft_revision',case when published.id is not null and d.id is not null then
      coalesce(case when r.source_template_id=d.id then r.source_template_revision end,c.published_draft_revision) end)
  from private.event_map_halls c join public.halls h on (h.team_id,h.id)=(c.team_id,c.hall_id)
  join public.venues venue on (venue.team_id,venue.id)=(h.team_id,h.venue_id)
  left join private.map_drafts d on (d.team_id,d.event_id,d.id)=(c.team_id,c.event_id,c.draft_id) and d.archived_at is null
  left join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(d.team_id,d.id,d.revision)
  left join public.event_maps published on (published.team_id,published.event_id,published.hall_id)=(c.team_id,c.event_id,c.hall_id)
    and published.event_day is not distinct from c.event_day
  left join private.event_map_replacements r on (r.team_id,r.event_id,r.map_id,r.replacement_version_id)
    =(c.team_id,c.event_id,published.id,published.template_version_id)
  cross join lateral (values (
    case when d.id is not null then d.source_template_id else coalesce(r.source_template_id,c.applied_template_id) end,
    case when d.id is not null then d.source_template_revision else coalesce(r.source_template_revision,c.applied_template_revision) end
  )) origin(id,revision)
  left join private.map_draft_versions source on (source.team_id,source.draft_id,source.revision)=(c.team_id,origin.id,origin.revision)
  where (c.team_id,c.event_id,c.hall_id)=(p_configuration.team_id,p_configuration.event_id,p_configuration.hall_id)
    and c.event_day is not distinct from p_configuration.event_day;
$$;

drop function public.list_event_map_configuration_for_days(uuid,uuid);
drop function private.list_event_map_configuration_for_days(uuid,uuid);

create or replace function private.list_event_map_configuration_for_days(p_team_id uuid,p_event_id uuid)
returns table(team_id uuid,event_id uuid,venue_id uuid,venue_name text,hall_id uuid,hall_name text,configuration_revision integer,
  draft_id uuid,draft_revision integer,draft_name text,source_template_id uuid,source_template_revision integer,source_template_name text,
  source_applied_at timestamptz,published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb,event_day date,published_draft_revision integer)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'read') then
    raise exception 'The activity map configuration is unavailable.' using errcode='42501'; end if;
  return query select row.* from private.event_map_halls c cross join lateral
    jsonb_to_record(private.event_map_configuration_row(c)) as row(team_id uuid,event_id uuid,venue_id uuid,venue_name text,
      hall_id uuid,hall_name text,configuration_revision integer,draft_id uuid,draft_revision integer,draft_name text,
      source_template_id uuid,source_template_revision integer,source_template_name text,source_applied_at timestamptz,
      published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb,event_day date,published_draft_revision integer)
    where c.team_id=p_team_id and c.event_id=p_event_id and private.show_activity_map_hall(c,row.published_map_id) order by row.event_day,row.venue_name,row.hall_name,row.hall_id;
end;
$$;

create function public.list_event_map_configuration_for_days(p_team_id uuid,p_event_id uuid)
returns table(team_id uuid,event_id uuid,venue_id uuid,venue_name text,hall_id uuid,hall_name text,configuration_revision integer,
  draft_id uuid,draft_revision integer,draft_name text,source_template_id uuid,source_template_revision integer,source_template_name text,
  source_applied_at timestamptz,published_map_id uuid,updated_at timestamptz,updated_by uuid,draft jsonb,event_day date,published_draft_revision integer)
language sql stable security invoker set search_path='' as $$
  select * from private.list_event_map_configuration_for_days(p_team_id,p_event_id);
$$;

revoke all on function private.list_event_map_configuration_for_days(uuid,uuid),public.list_event_map_configuration_for_days(uuid,uuid)
  from public,anon,authenticated,service_role;
grant execute on function private.list_event_map_configuration_for_days(uuid,uuid),public.list_event_map_configuration_for_days(uuid,uuid)
  to authenticated;

create or replace function private.current_activity_map_sources(p_team_id uuid,p_event_id uuid)
returns table(event_day date,hall_id uuid,published boolean,source_template_id uuid,source_template_revision integer)
language sql stable security invoker set search_path='' as $$
  with configurations as (
    select c.event_day,c.hall_id,c.draft_id,c.applied_template_id,c.applied_template_revision from private.event_map_halls c
      where (c.team_id,c.event_id)=(p_team_id,p_event_id)
  ), publications as (
    select m.id,m.event_day,m.hall_id,m.template_version_id from public.event_maps m
      where (m.team_id,m.event_id)=(p_team_id,p_event_id)
  )
  select coalesce(m.event_day,c.event_day),coalesce(m.hall_id,c.hall_id),m.id is not null,
    case when d.id is null or d.archived_at is not null then coalesce(r.source_template_id,c.applied_template_id)
      when d.source_template_id is null then d.id else coalesce(r.source_template_id,d.source_template_id) end,
    case when d.id is null or d.archived_at is not null then coalesce(r.source_template_revision,c.applied_template_revision)
      when d.source_template_id is null then d.revision else coalesce(r.source_template_revision,d.source_template_revision) end
  from configurations c full join publications m on m.hall_id=c.hall_id and m.event_day is not distinct from c.event_day
  left join private.map_drafts d on (d.team_id,d.event_id,d.id)=(p_team_id,p_event_id,c.draft_id)
  left join private.event_map_replacements r on (r.team_id,r.event_id,r.map_id,r.replacement_version_id)
    =(p_team_id,p_event_id,m.id,m.template_version_id)
  where m.id is not null or d.archived_at is null;
$$;

create or replace function private.list_applied_activity_map_templates(p_team_id uuid,p_event_id uuid)
returns table(event_day date,hall_id uuid,published boolean,template jsonb)
language plpgsql stable security definer set search_path='' as $$
begin
  perform private.member_actor();
  if p_event_id is null or not private.map_asset_capability(p_team_id,p_event_id,'read') then
    raise exception 'The applied activity templates are unavailable.' using errcode='42501';
  end if;
  return query select e.event_day,e.hall_id,e.published,private.map_draft_row(v)
  from private.current_activity_map_sources(p_team_id,p_event_id) e join private.map_draft_versions v
    on (v.team_id,v.draft_id,v.revision,v.hall_id)=(p_team_id,e.source_template_id,e.source_template_revision,e.hall_id)
  order by e.event_day,e.hall_id;
end;
$$;

create function private.apply_activity_map_for_day_impl(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
  p_source_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date,
  p_detach_team_template boolean) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_command constant text:=case when p_detach_team_template then 'apply_activity_map_copy_for_day' else 'apply_activity_map_for_day' end;
  v_existing_command text;
  v_payload jsonb:=jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'sourceId',p_source_id,
    'sourceRevision',p_source_revision,'expectedConfigurationRevision',p_expected_configuration_revision,'eventDay',p_event_day);
  v_actor uuid;
  v_day date;
  v_location jsonb;
  v_copy private.map_draft_versions%rowtype;
  v_effective_id uuid;
  v_effective_revision integer;
  v_configuration private.event_map_halls%rowtype;
  v_source_draft private.map_drafts%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_name text;
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_zoom_rule jsonb;
  v_label_style jsonb;
  v_units jsonb;
  v_content_hash text;
  v_template_id uuid;
  v_version_id uuid;
  v_map_id uuid;
  v_revision bigint;
  v_result jsonb;
  v_now timestamptz:=clock_timestamp();
begin
  if p_team_id is null or p_event_id is null or p_hall_id is null or p_source_id is null
    or p_source_revision is null or p_source_revision<1
    or p_expected_configuration_revision is null or p_expected_configuration_revision<0 then
    raise exception 'Choose a saved map revision and the current activity hall configuration.' using errcode='22023';
  end if;
  v_actor:=private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  -- A copy request can retry an apply committed through the fallback RPC.
  select cr.command_type into v_existing_command from private.map_asset_command_receipts cr
    where (cr.team_id,cr.operation_id)=(p_team_id,p_operation_id)
      and cr.command_type in ('apply_activity_map','apply_activity_map_for_day');
  if found then
    return private.map_asset_replay(p_team_id,p_operation_id,v_actor,v_existing_command,v_payload);
  end if;
  v_result:=private.map_asset_replay(p_team_id,p_operation_id,v_actor,v_command,v_payload);
  if v_result is not null then return v_result; end if;
  if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
    and e.status in ('draft','prepared','active')) then
    raise exception 'The activity no longer accepts maps.' using errcode='42501';
  end if;

  v_day:=private.event_effective_day(p_team_id,p_event_id,p_event_day);
  if v_day is distinct from p_event_day then
    raise exception 'The activity day was updated elsewhere.' using errcode='40001';
  end if;
  v_location:=private.map_library_hall_location(p_team_id,p_hall_id,true);
  select * into v_configuration from private.event_map_halls c
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day
    for update;
  if coalesce(v_configuration.revision,0)<>p_expected_configuration_revision or v_configuration.revision>=2147483647 then
    raise exception 'The activity hall configuration was updated elsewhere.' using errcode='40001';
  end if;
  if exists(select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,p_hall_id)
    and m.event_day is not distinct from v_day) then
    raise exception 'The hall already has an applied map for this day.' using errcode='23505';
  end if;

  select * into v_source_draft from private.map_drafts d where (d.team_id,d.id)=(p_team_id,p_source_id)
    and (d.event_id is null or d.event_id=p_event_id) and d.archived_at is null for share;
  if not found then raise exception 'The saved map is unavailable.' using errcode='23503'; end if;
  if v_source_draft.event_id is not null and (v_source_draft.event_day is distinct from v_day
    or v_source_draft.hall_id is distinct from p_hall_id or v_configuration.draft_id is distinct from p_source_id
    or v_source_draft.revision<>p_source_revision) then
    raise exception 'The selected activity draft or its revision changed.' using errcode='40001';
  end if;
  select * into v_source from private.map_draft_versions v
    where (v.team_id,v.draft_id,v.revision)=(p_team_id,p_source_id,p_source_revision);
  if not found then raise exception 'The saved map revision is unavailable.' using errcode='23503'; end if;
  if v_source.hall_id is distinct from p_hall_id or (v_source.location->>'venueId')::uuid is distinct from (v_location->>'venueId')::uuid then
    raise exception 'Choose a map revision assigned to this hall.' using errcode='22023';
  end if;

  v_name:=regexp_replace(v_source.file->>'name','^[[:space:]]+|[[:space:]]+$','','g');
  v_cells:=v_source.file->'cells';
  v_rules:=v_source.file->'numbering';
  v_groups:=coalesce(v_source.file->'groups','[]'::jsonb);
  v_background:=coalesce(v_source.file->'background','{}'::jsonb);
  v_zoom_rule := v_source.file->'zoomRule';
  v_label_style := v_source.file->'labelStyle';
  v_units:=private.derive_event_map_units(v_cells,v_rules);
  perform private.validate_event_map_groups(v_cells,v_groups);
  if v_source.image_hash is not null then
    if v_background='{}'::jsonb or not private.map_asset_image_matches(v_source.image_path,p_team_id,v_source_draft.event_id,v_source.image_hash)
      or not private.map_library_image_available('stallrun-map-drafts',v_source.image_path) then
      raise exception 'The saved map background is unavailable.' using errcode='23503';
    end if;
    v_background:=v_background||jsonb_build_object('bucket','stallrun-map-drafts','path',v_source.image_path);
  end if;

  if p_expected_configuration_revision=0 then
    insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
      values(p_team_id,p_event_id,p_hall_id,v_day,v_actor);
  end if;
  if v_source_draft.event_id is null and p_detach_team_template then
    v_copy:=private.copy_activity_map_version(p_team_id,p_event_id,p_hall_id,v_day,null,v_source.file,v_location,
      v_source.image_hash,v_source.image_path,p_operation_id,v_actor,v_now);
    v_effective_id:=v_copy.draft_id;
    v_effective_revision:=v_copy.revision;
  elsif v_source_draft.event_id is not null then
    v_effective_id:=p_source_id;
    v_effective_revision:=p_source_revision;
    if v_source_draft.source_template_id is not null then
      update private.map_drafts set source_template_id=null,source_template_revision=null,source_applied_at=null
        where (team_id,id)=(p_team_id,p_source_id);
    end if;
  else
    perform private.validate_map_draft_file(v_source.file,v_source.location);
    insert into private.activity_map_templates as pin(team_id,event_id,template_id,template_revision,added_at)
      values(p_team_id,p_event_id,p_source_id,p_source_revision,v_now)
      on conflict (team_id,event_id,template_id,template_revision) do update set removed_at=null where pin.removed_at is not null;
  end if;
  v_content_hash:=encode(sha256(convert_to(private.event_map_snapshot_json(1,v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style)::text,'UTF8')),'hex');
  insert into public.map_templates(team_id,hall_id,name,event_id) values(p_team_id,p_hall_id,v_name,p_event_id)
    returning id into v_template_id;
  insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,background,groups,zoom_rule,label_style,content_hash,published_at)
    values(p_team_id,v_template_id,1,'published',v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style,v_content_hash,v_now)
    returning id into v_version_id;
  update private.event_map_halls c set draft_id=v_effective_id,published_draft_revision=v_effective_revision,
    published_version_id=case when v_effective_id is not null then v_version_id end,
    applied_template_id=case when v_effective_id is null then p_source_id end,
    applied_template_revision=case when v_effective_id is null then p_source_revision end,
    applied_template_at=case when v_effective_id is null then v_now end,
    revision=c.revision+1,updated_at=v_now,updated_by=v_actor
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day
    returning * into strict v_configuration;

  insert into public.event_maps(team_id,event_id,hall_id,event_day,template_version_id,name)
    values(p_team_id,p_event_id,p_hall_id,v_day,v_version_id,v_name) returning id into v_map_id;
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    select p_team_id,p_event_id,v_map_id,u->>'cellId',u->>'suffix',u->>'code',u->'hitArea'
    from jsonb_array_elements(v_units) u;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command,
      jsonb_build_array(jsonb_build_object('entity','event_map','entityId',v_map_id,'action','upsert')))
    returning revision into v_revision;
  v_result:=private.event_map_configuration_row(v_configuration)||jsonb_build_object('booth_count',jsonb_array_length(v_units),
    'map_revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command,encode(sha256(convert_to(v_payload::text,'UTF8')),'hex'),
      'accepted',v_revision,v_result);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_actor,v_command,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

revoke all on function private.apply_activity_map_for_day_impl(uuid,uuid,uuid,uuid,integer,integer,uuid,date,boolean)
  from public,anon,authenticated,service_role;

create or replace function private.apply_activity_map_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
  p_source_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.apply_activity_map_for_day_impl(p_team_id,p_event_id,p_hall_id,p_source_id,p_source_revision,
    p_expected_configuration_revision,p_operation_id,p_event_day,false);
$$;

create function private.apply_activity_map_copy_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
  p_source_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language sql volatile security definer set search_path='' as $$
  select private.apply_activity_map_for_day_impl(p_team_id,p_event_id,p_hall_id,p_source_id,p_source_revision,
    p_expected_configuration_revision,p_operation_id,p_event_day,true);
$$;

create function public.apply_activity_map_copy_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
  p_source_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language sql volatile security invoker set search_path='' as $$
  select private.apply_activity_map_copy_for_day(p_team_id,p_event_id,p_hall_id,p_source_id,p_source_revision,
    p_expected_configuration_revision,p_operation_id,p_event_day);
$$;
revoke all on function private.apply_activity_map_copy_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date),
  public.apply_activity_map_copy_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date) from public,anon,authenticated,service_role;
grant execute on function private.apply_activity_map_copy_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date),
  public.apply_activity_map_copy_for_day(uuid,uuid,uuid,uuid,integer,integer,uuid,date) to authenticated;

create or replace function private.guard_active_replacement_template() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  perform 1 from private.map_drafts d where (d.team_id,d.id)=(new.team_id,new.source_template_id)
    and (d.event_id is null or d.event_id=new.event_id) and d.archived_at is null for key share;
  if not found then raise exception 'The map template version is unavailable.' using errcode='23503'; end if;
  return new;
end $$;

create or replace function private.event_map_replacement_source(p_map public.event_maps,p_template_id uuid,p_template_revision integer)
returns private.map_draft_versions language plpgsql stable security invoker set search_path='' as $$
declare v_source private.map_draft_versions%rowtype;
begin
  select v.* into v_source from private.map_drafts d join private.map_draft_versions v
    on (v.team_id,v.draft_id)=(d.team_id,d.id)
    where (d.team_id,d.id)=(p_map.team_id,p_template_id) and d.archived_at is null
      and (d.event_id is null or (d.event_id=p_map.event_id and d.event_day is not distinct from p_map.event_day))
      and v.revision=p_template_revision and v.hall_id=p_map.hall_id;
  if not found then raise exception 'Choose an available template revision for this hall and day.' using errcode='23503'; end if;
  return v_source;
end;
$$;

create or replace function private.replace_event_map(
  p_team_id uuid,p_event_id uuid,p_map_id uuid,p_expected_version_id uuid,
  p_template_id uuid,p_template_revision integer,p_operation_id uuid
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid;
  v_command constant text := 'replace_event_map';
  v_receipt public.operation_receipts%rowtype;
  v_map public.event_maps%rowtype;
  v_version public.template_versions%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_name text;
  v_event_path text;
  v_source_draft private.map_drafts%rowtype;
  v_configuration private.event_map_halls%rowtype;
  v_copy private.map_draft_versions%rowtype;
  v_location jsonb;
  v_effective_id uuid;
  v_effective_revision integer;
  v_now timestamptz:=clock_timestamp();
  v_cells jsonb;
  v_rules jsonb;
  v_groups jsonb;
  v_background jsonb;
  v_zoom_rule jsonb;
  v_label_style jsonb;
  v_units jsonb;
  v_plan jsonb;
  v_payload_hash text;
  v_content_hash text;
  v_version_id uuid;
  v_revision bigint;
  v_result jsonb;
begin
  if p_event_id is null or p_map_id is null or p_expected_version_id is null or p_template_id is null
    or p_template_revision is null or p_operation_id is null then
    raise exception 'The map, expected version, template and operation are required.' using errcode='22023';
  end if;
  v_actor := private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_payload_hash := encode(sha256(convert_to(jsonb_build_array(
    p_map_id,p_expected_version_id,p_template_id,p_template_revision)::text,'UTF8')),'hex');
  select * into v_receipt from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_receipt.actor_id,v_receipt.command_type,v_receipt.payload_hash) is distinct from (v_actor,v_command,v_payload_hash) then
      raise exception 'The operation ID was used with different content.' using errcode='22023';
    end if;
    return v_receipt.response;
  end if;
  if not exists (select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
    and e.status in ('draft','prepared','active')) then
    raise exception 'The activity no longer accepts maps.' using errcode='42501';
  end if;
  select * into v_map from public.event_maps m where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_map_id) for update;
  if not found then raise exception 'The published map is unavailable.' using errcode='23503'; end if;
  if v_map.template_version_id<>p_expected_version_id then
    raise exception 'The published map changed. Preview again.' using errcode='40001';
  end if;
  select * into v_source_draft from private.map_drafts d where (d.team_id,d.id)=(p_team_id,p_template_id)
    and d.archived_at is null for share;
  if not found then raise exception 'The selected template is unavailable.' using errcode='23503'; end if;
  v_source := private.event_map_replacement_source(v_map,p_template_id,p_template_revision);
  v_name := btrim(v_source.file->>'name');
  v_cells := v_source.file->'cells';
  v_rules := v_source.file->'numbering';
  v_groups := coalesce(v_source.file->'groups','[]'::jsonb);
  v_background := coalesce(v_source.file->'background','{}'::jsonb);
  v_zoom_rule := v_source.file->'zoomRule';
  v_label_style := v_source.file->'labelStyle';
  v_units := private.derive_event_map_units(v_cells,v_rules);
  perform private.validate_event_map_groups(v_cells,v_groups);
  v_plan := private.event_map_replacement_plan(v_map,v_units,v_rules);
  if v_plan->'blocked'<>'[]'::jsonb then
    raise exception 'Existing requests cannot be uniquely matched to the replacement map.' using errcode='23514';
  end if;
  if v_source.image_hash is not null then
    v_event_path:=p_team_id::text||'/'||p_event_id::text||'/'||p_operation_id::text;
    if private.map_library_image_available('stallrun-event-maps',v_event_path,v_actor) then
      v_background:=v_background||jsonb_build_object('path',v_event_path);
    elsif private.map_asset_image_matches(v_source.image_path,p_team_id,v_source_draft.event_id,v_source.image_hash)
      and private.map_library_image_available('stallrun-map-drafts',v_source.image_path) then
      v_background:=v_background||jsonb_build_object('bucket','stallrun-map-drafts','path',v_source.image_path);
    else
      raise exception 'The map image has not been uploaded.' using errcode='23503';
    end if;
  end if;
  insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
    values(p_team_id,p_event_id,v_map.hall_id,v_map.event_day,v_actor) on conflict do nothing;
  select * into strict v_configuration from private.event_map_halls c
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,v_map.hall_id)
      and c.event_day is not distinct from v_map.event_day for update;
  if v_configuration.revision>=2147483647 then raise exception 'The hall revision limit was reached.' using errcode='40001'; end if;
  v_location:=private.map_library_hall_location(p_team_id,v_map.hall_id,false);
  if v_source_draft.event_id is null then
    v_copy:=private.copy_activity_map_version(p_team_id,p_event_id,v_map.hall_id,v_map.event_day,v_configuration.draft_id,
      v_source.file,v_location,v_source.image_hash,v_source.image_path,p_operation_id,v_actor,v_now);
    v_effective_id:=v_copy.draft_id;
    v_effective_revision:=v_copy.revision;
  else
    v_effective_id:=p_template_id;
    v_effective_revision:=p_template_revision;
    if v_source_draft.source_template_id is not null then
      update private.map_drafts set source_template_id=null,source_template_revision=null,source_applied_at=null
        where (team_id,id)=(p_team_id,p_template_id);
    end if;
  end if;
  select * into strict v_version from public.template_versions v where (v.team_id,v.id)=(p_team_id,v_map.template_version_id);
  v_content_hash := encode(sha256(convert_to(private.event_map_snapshot_json(1,v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style)::text,'UTF8')),'hex');
  insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,background,groups,zoom_rule,label_style,content_hash,published_at)
    values (p_team_id,v_version.template_id,
      (select max(v.version)+1 from public.template_versions v where (v.team_id,v.template_id)=(p_team_id,v_version.template_id)),
      'published',v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style,v_content_hash,now()) returning id into v_version_id;
  update private.event_map_halls c set draft_id=v_effective_id,published_draft_revision=v_effective_revision,
    published_version_id=v_version_id,applied_template_id=null,applied_template_revision=null,applied_template_at=null,
    revision=c.revision+1,updated_at=v_now,updated_by=v_actor
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,v_map.hall_id)
      and c.event_day is not distinct from v_map.event_day;
  insert into private.event_map_replacements(team_id,event_id,map_id,previous_version_id,replacement_version_id,
      source_template_id,source_template_revision,previous_map,previous_booths,replaced_by)
    select p_team_id,p_event_id,v_map.id,v_map.template_version_id,v_version_id,v_effective_id,v_effective_revision,
      to_jsonb(v_map),coalesce(jsonb_agg(to_jsonb(b) order by b.normalized_booth_code),'[]'::jsonb),v_actor
    from public.event_booths b where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_map.id);
  perform set_config('stallrun.map_replacement',v_version_id::text,true);
  update public.event_maps m set template_version_id=v_version_id,name=v_name where m.id=v_map.id;

  set constraints public.event_booths_map_code_key,public.event_booths_map_cell_suffix_key deferred;
  delete from public.event_booths b where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_map.id)
    and not exists(select 1 from jsonb_each_text(v_plan->'bindings') x where x.value=b.id::text);
  update public.event_booths b set cell_key=u->>'cellId',unit_suffix=u->>'suffix',normalized_booth_code=u->>'code',geometry=u->'hitArea'
    from jsonb_array_elements(v_units) u
    where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_map.id)
      and b.id=(v_plan->'bindings'->>(u->>'code'))::uuid;
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    select p_team_id,p_event_id,v_map.id,u->>'cellId',u->>'suffix',u->>'code',u->'hitArea'
    from jsonb_array_elements(v_units) u where not (v_plan->'bindings' ? (u->>'code'));
  set constraints public.event_booths_map_code_key,public.event_booths_map_cell_suffix_key immediate;
  perform set_config('stallrun.map_replacement','',true);

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values (p_team_id,p_event_id,p_operation_id,v_command,
      jsonb_build_array(jsonb_build_object('entity','event_map','entityId',v_map.id,'action','upsert')))
    returning revision into v_revision;
  v_result := jsonb_build_object('id',v_map.id,'hall_id',v_map.hall_id,'event_day',v_map.event_day,
    'booth_count',jsonb_array_length(v_units),'revision',v_revision::text,'draft_id',v_effective_id,'draft_revision',v_effective_revision);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values (p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_payload_hash,'accepted',v_revision,v_result);
  return v_result;
end;
$$;

create or replace function private.can_access_map_draft_image(p_path text) returns boolean
language sql stable security definer set search_path='' as $$
  select case when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}(?:template|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/[0-9a-f]{64}$'
    then private.map_asset_capability(split_part(p_path,'/',2)::uuid,nullif(split_part(p_path,'/',3),'template')::uuid,'read')
      or (split_part(p_path,'/',3)='template' and exists(
        select 1 from private.map_draft_versions v join private.map_drafts d on (d.team_id,d.id)=(v.team_id,v.draft_id)
        where v.team_id=split_part(p_path,'/',2)::uuid and v.image_path=p_path and d.event_id is not null and d.archived_at is null
          and (d.source_template_id is null or exists(select 1 from private.event_map_halls c
            where (c.team_id,c.event_id,c.hall_id,c.draft_id)=(d.team_id,d.event_id,d.hall_id,d.id)
              and c.event_day is not distinct from d.event_day))
          and private.map_asset_capability(d.team_id,d.event_id,'read')
      ))
      or (split_part(p_path,'/',3)='template' and exists(
        select 1 from private.activity_map_templates p
        join private.map_draft_versions v on (v.team_id,v.draft_id,v.revision)=(p.team_id,p.template_id,p.template_revision)
        where p.team_id=split_part(p_path,'/',2)::uuid and v.image_path=p_path and p.removed_at is null
          and private.map_asset_capability(p.team_id,p.event_id,'write')
      ))
    else false end;
$$;

create function private.ensure_activity_map_template(
  p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_event_day date,p_operation_id uuid,
  p_migrated_image_hash text default null,p_migrated_image_path text default null
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid;
  v_day date;
  v_command constant text:='ensure_activity_map_template';
  v_payload jsonb:=jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'day',p_event_day,
    'imageHash',p_migrated_image_hash,'imagePath',p_migrated_image_path);
  v_now timestamptz:=clock_timestamp();
  v_configuration private.event_map_halls%rowtype;
  v_draft private.map_drafts%rowtype;
  v_map public.event_maps%rowtype;
  v_replacement private.event_map_replacements%rowtype;
  v_proven_rev integer;
  v_version public.template_versions%rowtype;
  v_source private.map_draft_versions%rowtype;
  v_copy private.map_draft_versions%rowtype;
  v_location jsonb;
  v_file jsonb;
  v_hash text;
  v_path text;
  v_result jsonb;
begin
  if p_team_id is null or p_event_id is null or p_hall_id is null or p_operation_id is null
    or (p_migrated_image_hash is null)<>(p_migrated_image_path is null)
    or p_migrated_image_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid activity, hall, operation or migrated image.' using errcode='22023';
  end if;
  v_actor:=private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  v_result:=private.map_asset_replay(p_team_id,p_operation_id,v_actor,v_command,v_payload);
  if v_result is not null then return v_result; end if;
  v_day:=private.event_effective_day(p_team_id,p_event_id,p_event_day);
  if v_day is distinct from p_event_day then raise exception 'The activity day was updated elsewhere.' using errcode='40001'; end if;

  select * into v_configuration from private.event_map_halls c
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day for update;
  select * into v_map from public.event_maps m
    where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,p_hall_id) and m.event_day is not distinct from v_day for share;
  if v_map.id is not null then
    select * into v_replacement from private.event_map_replacements r
      where (r.team_id,r.event_id,r.map_id,r.replacement_version_id)=(p_team_id,p_event_id,v_map.id,v_map.template_version_id);
  end if;
  select * into v_draft from private.map_drafts d
    where (d.team_id,d.event_id,d.id)=(p_team_id,p_event_id,v_configuration.draft_id) and d.archived_at is null for update;
  if found and (v_map.id is null or v_configuration.published_version_id=v_map.template_version_id
    or (v_replacement.map_id is null and v_configuration.applied_template_id is null)
    or v_replacement.source_template_id=v_draft.id) then
    if v_replacement.source_template_id=v_draft.id then
      v_proven_rev:=v_replacement.source_template_revision;
    elsif v_map.id is not null and v_replacement.map_id is null and v_configuration.published_draft_revision is null then
      v_proven_rev:=private.activity_map_receipt_revision(p_team_id,p_event_id,v_map.id,v_draft.id);
    end if;
    if v_draft.source_template_id is not null then
      update private.map_drafts set source_template_id=null,source_template_revision=null,source_applied_at=null
        where (team_id,id)=(p_team_id,v_draft.id);
    end if;
    if v_draft.source_template_id is not null or (v_configuration.published_draft_revision is null and v_proven_rev is not null)
      or (v_map.id is not null and v_configuration.published_version_id is distinct from v_map.template_version_id) then
      if v_configuration.revision>=2147483647 then raise exception 'The hall revision limit was reached.' using errcode='40001'; end if;
      update private.event_map_halls c set revision=c.revision+1,updated_at=v_now,updated_by=v_actor,
        published_draft_revision=coalesce(v_proven_rev,c.published_draft_revision),published_version_id=v_map.template_version_id
        where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day
        returning * into strict v_configuration;
    end if;
  elsif v_map.id is not null then
    if not exists(select 1 from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id)
      and e.status in ('draft','prepared','active')) then
      raise exception 'The activity no longer accepts maps.' using errcode='42501';
    end if;
    v_location:=private.map_library_hall_location(p_team_id,p_hall_id,false);
    select * into strict v_version from public.template_versions tv where (tv.team_id,tv.id)=(p_team_id,v_map.template_version_id);
    select v.* into v_source from private.map_draft_versions v where (v.team_id,v.draft_id,v.revision)=
      (p_team_id,coalesce(v_replacement.source_template_id,v_configuration.applied_template_id),
       coalesce(v_replacement.source_template_revision,v_configuration.applied_template_revision));
    v_file:=coalesce(v_source.file,private.reconstruct_map_template_file(v_map.name,v_version));
    if v_source.image_hash is not null and private.map_asset_image_matches(v_source.image_path,p_team_id,p_event_id,v_source.image_hash)
      and private.map_library_image_available('stallrun-map-drafts',v_source.image_path) then
      v_hash:=v_source.image_hash;
      v_path:=v_source.image_path;
    elsif v_version.background->>'bucket'='stallrun-map-drafts'
      and private.map_asset_image_matches(v_version.background->>'path',p_team_id,p_event_id,split_part(v_version.background->>'path','/',4))
      and private.map_library_image_available('stallrun-map-drafts',v_version.background->>'path') then
      v_path:=v_version.background->>'path';
      v_hash:=split_part(v_path,'/',4);
    elsif v_source.image_hash is not null or v_version.background ? 'path' then
      if p_migrated_image_hash is null or not private.map_asset_image_matches(p_migrated_image_path,p_team_id,p_event_id,p_migrated_image_hash)
        or not private.map_library_image_available('stallrun-map-drafts',p_migrated_image_path) then
        raise exception 'Migrate the legacy event map background before detaching.' using errcode='23503';
      end if;
      v_hash:=p_migrated_image_hash;
      v_path:=p_migrated_image_path;
    elsif p_migrated_image_hash is not null then
      raise exception 'This map has no image to migrate.' using errcode='22023';
    end if;

    v_copy:=private.copy_activity_map_version(p_team_id,p_event_id,p_hall_id,v_day,null,v_file,v_location,
      v_hash,v_path,p_operation_id,v_actor,v_now);
    if v_configuration.team_id is null then
      insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
        values(p_team_id,p_event_id,p_hall_id,v_day,v_actor);
    elsif v_configuration.revision>=2147483647 then
      raise exception 'The hall revision limit was reached.' using errcode='40001';
    end if;
    update private.event_map_halls c set draft_id=v_copy.draft_id,published_draft_revision=1,published_version_id=v_map.template_version_id,
      applied_template_id=null,applied_template_revision=null,applied_template_at=null,
      revision=c.revision+1,updated_at=v_now,updated_by=v_actor
      where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day
      returning * into strict v_configuration;
  else
    raise exception 'The hall has no activity map to detach.' using errcode='23503';
  end if;
  v_result:=private.event_map_configuration_row(v_configuration);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_actor,v_command,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function public.ensure_activity_map_template(
  p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_event_day date,p_operation_id uuid,
  p_migrated_image_hash text default null,p_migrated_image_path text default null
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.ensure_activity_map_template(p_team_id,p_event_id,p_hall_id,p_event_day,p_operation_id,
    p_migrated_image_hash,p_migrated_image_path);
$$;

revoke all on function private.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text),
  public.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function private.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text),
  public.ensure_activity_map_template(uuid,uuid,uuid,date,uuid,text,text) to authenticated;

create function private.save_activity_map_to_team_library(
  p_team_id uuid,p_event_id uuid,p_source_kind text,p_source_id uuid,p_source_revision integer,
  p_mode text,p_target_template_id uuid,p_expected_target_revision integer,p_target_name text,p_operation_id uuid,
  p_team_image_hash text default null,p_team_image_path text default null,p_expected_source_version_id uuid default null
) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid;
  v_command constant text:='save_activity_map_to_team_library';
  v_payload jsonb:=jsonb_build_object('eventId',p_event_id,'kind',p_source_kind,'sourceId',p_source_id,
    'sourceRevision',p_source_revision,'mode',p_mode,'targetId',p_target_template_id,
    'expectedRevision',p_expected_target_revision,'name',p_target_name,'imageHash',p_team_image_hash,'imagePath',p_team_image_path,
    'expectedSourceVersionId',p_expected_source_version_id);
  v_target_name text:=regexp_replace(coalesce(p_target_name,''),'^[[:space:]]+|[[:space:]]+$','','g');
  v_target private.map_drafts%rowtype;
  v_version private.map_draft_versions%rowtype;
  v_hall_id uuid;
  v_location jsonb;
  v_file jsonb;
  v_background jsonb;
  v_source_image_hash text;
  v_source_image_path text;
  v_source_version_id uuid;
  v_external_image boolean:=false;
  v_team_hash text;
  v_team_path text;
  v_result jsonb;
  v_now timestamptz:=clock_timestamp();
begin
  if p_team_id is null or p_event_id is null then
    raise exception 'Choose a team and an activity.' using errcode='22023';
  end if;
  v_actor:=private.lock_map_asset_scope(p_team_id,p_event_id,'write');
  if not private.map_asset_capability(p_team_id,null,'write') then
    raise exception 'Team map library write permission is required.' using errcode='42501';
  end if;
  v_result:=private.map_asset_replay(p_team_id,p_operation_id,v_actor,v_command,v_payload);
  if v_result is not null then return v_result; end if;

  if p_source_id is null or p_source_kind is null or p_source_kind not in ('activity_draft','event_map')
    or p_mode is null or p_mode not in ('create_new','overwrite_existing')
    or length(v_target_name) not between 1 and 200 or v_target_name collate "C" ~ '[[:cntrl:]]'
    or (p_source_kind='activity_draft' and coalesce(p_source_revision,0)<1)
    or (p_source_kind='event_map')<>(p_expected_source_version_id is not null)
    or (p_mode='create_new' and p_expected_target_revision is distinct from 0)
    or (p_mode='overwrite_existing' and (p_target_template_id is null or coalesce(p_expected_target_revision,0)<1))
    or (p_team_image_hash is null)<>(p_team_image_path is null) or p_team_image_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid map library source, target, name or image.' using errcode='22023';
  end if;

  if p_source_kind='activity_draft' then
    select v.file,v.hall_id,v.image_hash,v.image_path into v_file,v_hall_id,v_source_image_hash,v_source_image_path
      from private.map_drafts d join private.map_draft_versions v on (v.team_id,v.draft_id)=(d.team_id,d.id)
      where (d.team_id,d.event_id,d.id)=(p_team_id,p_event_id,p_source_id) and d.archived_at is null
        and v.revision=p_source_revision and v.hall_id is not null for share of d;
  else
    select private.reconstruct_map_template_file(m.name,tv),m.hall_id,tv.background,m.template_version_id
      into v_file,v_hall_id,v_background,v_source_version_id
      from public.event_maps m join public.template_versions tv on (tv.team_id,tv.id)=(m.team_id,m.template_version_id)
      where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,p_source_id) for share of m;
    if found and v_source_version_id is distinct from p_expected_source_version_id then
      raise exception 'The published activity map changed before saving.' using errcode='40001';
    end if;
    if v_background ? 'path' then
      if v_background->>'bucket'='stallrun-map-drafts' then
        v_source_image_path:=v_background->>'path';
        v_source_image_hash:=split_part(v_source_image_path,'/',4);
        if not private.map_asset_image_matches(v_source_image_path,p_team_id,p_event_id,v_source_image_hash) then
          raise exception 'The published map image path is invalid.' using errcode='22023';
        end if;
      else
        v_external_image:=true;
      end if;
    end if;
  end if;
  if v_file is null then raise exception 'The activity map source is unavailable.' using errcode='23503'; end if;
  v_location:=private.map_library_hall_location(p_team_id,v_hall_id,true);
  v_file:=jsonb_set(v_file,'{name}',to_jsonb(v_target_name));
  perform private.validate_map_draft_file(v_file,v_location);

  if v_source_image_hash is not null or v_external_image or p_team_image_hash is not null then
    if not (v_file ? 'background') then
      raise exception 'This map has no background image to copy.' using errcode='22023';
    end if;
    if p_team_image_hash is not null then
      if v_source_image_hash is not null and v_source_image_hash<>p_team_image_hash then
        raise exception 'The uploaded background differs from the source image.' using errcode='22023';
      end if;
      v_team_hash:=p_team_image_hash;
      v_team_path:=p_team_image_path;
    elsif v_source_image_hash is not null then
      v_team_hash:=v_source_image_hash;
      if private.map_asset_image_matches(v_source_image_path,p_team_id,null,v_team_hash) then
        v_team_path:=v_source_image_path;
      else
        v_team_path:=p_team_id::text||'/'||p_team_id::text||'/template/'||v_team_hash;
      end if;
    end if;
    if v_team_hash is null or not private.map_asset_image_matches(v_team_path,p_team_id,null,v_team_hash)
      or not private.map_library_image_available('stallrun-map-drafts',v_team_path) then
      raise exception 'Upload the background image to the team map library first.' using errcode='23503';
    end if;
    delete from private.hall_map_background_removals
      where (team_id,hall_id,image_hash)=(p_team_id,v_hall_id,v_team_hash);
  end if;

  if p_mode='create_new' then
    insert into private.map_drafts(owner_id,team_id,id,event_id,event_day,revision,created_at,hall_id)
      values(v_actor,p_team_id,coalesce(p_target_template_id,gen_random_uuid()),null,null,1,v_now,v_hall_id)
      on conflict(team_id,id) do nothing returning * into v_target;
    if not found then raise exception 'The target template ID already exists.' using errcode='22023'; end if;
  else
    select * into v_target from private.map_drafts d
      where (d.team_id,d.id)=(p_team_id,p_target_template_id) and d.event_id is null for update;
    if not found then raise exception 'The target team template is unavailable.' using errcode='23503'; end if;
    if v_target.archived_at is not null or v_target.revision<>p_expected_target_revision or v_target.revision>=2147483647 then
      raise exception 'The target team template changed.' using errcode='40001';
    end if;
    if v_target.hall_id is distinct from v_hall_id then raise exception 'Choose a team template for the same hall.' using errcode='22023'; end if;
    v_target.revision:=v_target.revision+1;
  end if;
  insert into private.map_draft_versions(owner_id,team_id,draft_id,revision,operation_id,file,location,image_hash,image_path,saved_by,saved_at,hall_id)
    values(v_target.owner_id,p_team_id,v_target.id,v_target.revision,p_operation_id,v_file,v_location,
      v_team_hash,v_team_path,v_actor,v_now,v_hall_id) returning * into v_version;
  if p_mode='overwrite_existing' then
    update private.map_drafts d set revision=v_version.revision,publication_id=null
      where (d.team_id,d.id)=(p_team_id,v_target.id);
  end if;
  v_result:=private.map_draft_row(v_version);
  insert into private.map_asset_command_receipts(team_id,operation_id,actor_id,command_type,event_id,payload,result)
    values(p_team_id,p_operation_id,v_actor,v_command,p_event_id,v_payload,v_result);
  return v_result;
end;
$$;

create function public.save_activity_map_to_team_library(
  p_team_id uuid,p_event_id uuid,p_source_kind text,p_source_id uuid,p_source_revision integer,
  p_mode text,p_target_template_id uuid,p_expected_target_revision integer,p_target_name text,p_operation_id uuid,
  p_team_image_hash text default null,p_team_image_path text default null,p_expected_source_version_id uuid default null
) returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.save_activity_map_to_team_library(p_team_id,p_event_id,p_source_kind,p_source_id,p_source_revision,
    p_mode,p_target_template_id,p_expected_target_revision,p_target_name,p_operation_id,p_team_image_hash,p_team_image_path,
    p_expected_source_version_id);
$$;

revoke all on function private.save_activity_map_to_team_library(uuid,uuid,text,uuid,integer,text,uuid,integer,text,uuid,text,text,uuid),
  public.save_activity_map_to_team_library(uuid,uuid,text,uuid,integer,text,uuid,integer,text,uuid,text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function private.save_activity_map_to_team_library(uuid,uuid,text,uuid,integer,text,uuid,integer,text,uuid,text,text,uuid),
  public.save_activity_map_to_team_library(uuid,uuid,text,uuid,integer,text,uuid,integer,text,uuid,text,text,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
