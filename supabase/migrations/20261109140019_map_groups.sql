-- Optional named editor groups for saved drafts and immutable publication snapshots.
-- Existing files, snapshots, booth identities and empty-group publication receipts remain valid.
-- Apply after map-drafts.sql. This migration replaces the RPC signature with a final optional argument.
begin;

drop function if exists public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb);
drop function if exists private.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb);

-- Groups are editor metadata. Members refer to whole cells; booth units stay unchanged.
alter table public.template_versions add column if not exists groups jsonb not null default '[]'::jsonb
  check (jsonb_typeof(groups)='array');

create or replace function private.validate_event_map_groups(p_cells jsonb,p_groups jsonb) returns void
language plpgsql immutable security invoker set search_path = '' as $$
declare v_group jsonb;
begin
  if jsonb_typeof(p_cells) is distinct from 'array' or jsonb_typeof(p_groups) is distinct from 'array' then
    raise exception 'Invalid map groups.' using errcode='22023';
  end if;
  if jsonb_array_length(p_groups)>jsonb_array_length(p_cells)/2 or octet_length(p_groups::text)>1048576 then
    raise exception 'Map groups exceed their member cells or size limit.' using errcode='22023';
  end if;
  for v_group in select value from jsonb_array_elements(p_groups) loop
    if jsonb_typeof(v_group) is distinct from 'object'
      or v_group - array['id','name','cellIds'] <> '{}'::jsonb
      or jsonb_typeof(v_group->'id') is distinct from 'string'
      or length(v_group->>'id') not between 1 and 100 or v_group->>'id' !~ '[^[:space:]]'
      or (v_group->>'id') collate "C" ~ '[[:cntrl:]]'
      or jsonb_typeof(v_group->'name') is distinct from 'string'
      or length(v_group->>'name') not between 1 and 200 or v_group->>'name' !~ '[^[:space:]]'
      or (v_group->>'name') collate "C" ~ '[[:cntrl:]]'
      or jsonb_typeof(v_group->'cellIds') is distinct from 'array' then
      raise exception 'Invalid map group metadata.' using errcode='22023';
    end if;
    if jsonb_array_length(v_group->'cellIds')<2 then
      raise exception 'A map group requires at least two distinct cells.' using errcode='22023';
    end if;
  end loop;
  if exists (select 1 from jsonb_array_elements(p_groups) g group by g->>'id' having count(*)>1) then
    raise exception 'Map group IDs are repeated.' using errcode='22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_groups) g
    cross join lateral jsonb_array_elements(g->'cellIds') m
    left join jsonb_array_elements(p_cells) c on c->>'id'=m#>>'{}'
    where jsonb_typeof(m) is distinct from 'string' or c is null
  ) then raise exception 'Map group members must be existing cell IDs.' using errcode='22023'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_groups) g
    cross join lateral jsonb_array_elements(g->'cellIds') m group by m having count(*)>1
  ) then raise exception 'A cell may occur in only one map group, once.' using errcode='22023'; end if;
end;
$$;

create or replace function private.copy_map_snapshot() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare v public.template_versions%rowtype; template_hall uuid;
begin
  select tv.* into v from public.template_versions tv where tv.team_id=new.team_id and tv.id=new.template_version_id for share;
  if not found or v.status<>'published' then raise exception 'event map requires a published template version' using errcode='23514'; end if;
  select t.hall_id into template_hall from public.map_templates t where t.team_id=new.team_id and t.id=v.template_id;
  if template_hall is distinct from new.hall_id then raise exception 'template hall mismatch' using errcode='23514'; end if;
  perform private.validate_event_map_groups(v.cells,v.groups);
  new.template_snapshot := jsonb_build_object('schemaVersion',v.schema_version,'cells',v.cells,'units',v.units,'rules',v.rules,'background',v.background)
    || case when v.groups='[]'::jsonb then '{}'::jsonb else jsonb_build_object('groups',v.groups) end;
  new.template_content_hash := v.content_hash;
  return new;
end;
$$;

create or replace function private.publish_event_map(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_venue_id uuid,p_hall_id uuid,
  p_hall_name text,p_name text,p_cells jsonb,p_rules jsonb,p_background jsonb,p_groups jsonb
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
    || case when p_groups='[]'::jsonb then '{}'::jsonb else jsonb_build_object('groups',p_groups) end)::text,'UTF8')),'hex');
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
  if exists (select 1 from public.event_maps m where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,v_hall.id)) then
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
  insert into public.event_maps(team_id,event_id,hall_id,template_version_id,name)
    values (p_team_id,p_event_id,v_hall.id,v_template_version_id,v_name)
    returning id into v_map_id;
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    select p_team_id,p_event_id,v_map_id,u->>'cellId',u->>'suffix',u->>'code',u->'hitArea'
    from jsonb_array_elements(v_units) u;
  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values (p_team_id,p_event_id,p_operation_id,v_command,
      jsonb_build_array(jsonb_build_object('entity','event_map','entityId',v_map_id,'action','upsert')))
    returning revision into v_revision;
  v_result := jsonb_build_object('id',v_map_id,'hall_id',v_hall.id,'booth_count',jsonb_array_length(v_units),'revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values (p_team_id,p_event_id,p_operation_id,v_user,v_command,v_payload_hash,'accepted',v_revision,v_result);
  return v_result;
end;
$$;

create or replace function public.publish_event_map(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_venue_id uuid,p_hall_id uuid,
  p_hall_name text,p_name text,p_cells jsonb,p_rules jsonb,p_background jsonb default '{}'::jsonb,p_groups jsonb default '[]'::jsonb
) returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.publish_event_map(p_team_id,p_event_id,p_operation_id,p_venue_id,p_hall_id,
    p_hall_name,p_name,p_cells,p_rules,p_background,p_groups);
$$;

revoke all on function private.validate_event_map_groups(jsonb,jsonb),
  private.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb),
  public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function private.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb),
  public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb) to authenticated;

create or replace function private.validate_map_draft_file(p_file jsonb,p_location jsonb) returns void
language plpgsql immutable security invoker set search_path = '' as $$
declare
  v_background jsonb := p_file->'background';
  v_numbering jsonb := p_file->'numbering';
  v_width numeric;
  v_height numeric;
begin
  if jsonb_typeof(p_file) is distinct from 'object' or octet_length(p_file::text)>2101248
    or p_file - array['format','name','numbering','cells','background','groups'] <> '{}'::jsonb
    or p_file->>'format' is distinct from 'stallrun.map-template.v1'
    or jsonb_typeof(p_file->'name') is distinct from 'string' or length(p_file->>'name') not between 1 and 200
    or p_file->>'name' !~ '[^[:space:]]' or (p_file->>'name') collate "C" ~ '[[:cntrl:]]'
    or jsonb_typeof(v_numbering) is distinct from 'object'
    or jsonb_typeof(p_file->'cells') is distinct from 'array' then
    raise exception 'Invalid map draft file.' using errcode='22023';
  end if;
  if jsonb_array_length(p_file->'cells')>0 then
    perform private.derive_event_map_units(p_file->'cells',v_numbering);
  elsif v_numbering - array['format','numberWidth'] <> '{}'::jsonb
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
      or trunc(v_width)<>v_width or trunc(v_height)<>v_height or v_width*v_height>33554432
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

notify pgrst,'reload schema';
commit;
