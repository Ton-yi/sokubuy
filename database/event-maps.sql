-- Publish the saved layout of one hall as an immutable activity snapshot.
-- Apply after members.sql and venues.sql.
begin;

create unique index halls_venue_name on public.halls(team_id,venue_id,name);

-- A template version backing an activity-specific draft is only visible inside
-- that activity. Reusable catalogue templates keep their existing team scope.
alter table public.map_templates
  add column event_id uuid,
  add foreign key (team_id,event_id) references public.events(team_id,id);
create index map_templates_event on public.map_templates(team_id,event_id) where event_id is not null;

alter policy member_read on public.map_templates
  using (private.is_team_member(team_id) and (event_id is null or private.can_read_event(team_id,event_id)));
alter policy member_read on public.template_versions using (exists (
  select 1 from public.map_templates t where t.team_id=template_versions.team_id and t.id=template_versions.template_id
));

-- Validate a batch against the frozen units once per map instead of expanding
-- the same JSON array for each inserted booth. The deferred completeness check
-- in schema.sql still requires every unit and only those units at commit.
create function private.validate_booth_snapshot_batch() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if exists (
    with scopes as (
      select distinct team_id,event_id,event_map_id from inserted_booths
    ), units as (
      select s.team_id,s.event_id,s.event_map_id,u->>'cellId' as cell_key,
        u->>'suffix' as suffix,u->>'code' as code,u->'hitArea' as geometry
      from scopes s join public.event_maps m
        on (m.team_id,m.event_id,m.id)=(s.team_id,s.event_id,s.event_map_id)
      cross join lateral jsonb_array_elements(m.template_snapshot->'units') u
    )
    select 1 from inserted_booths b
    where not exists (
      select 1 from units u where (u.team_id,u.event_id,u.event_map_id)=(b.team_id,b.event_id,b.event_map_id)
        and u.cell_key=b.cell_key and u.suffix=b.unit_suffix and u.code=b.normalized_booth_code and u.geometry=b.geometry
    )
  ) then raise exception 'booth must exactly match a published snapshot unit' using errcode='23514'; end if;
  return null;
end;
$$;

create or replace trigger event_booth_snapshot after insert on public.event_booths
  referencing new table as inserted_booths for each statement execute function private.validate_booth_snapshot_batch();

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values ('stallrun-event-maps','stallrun-event-maps',false,8388608,array['image/png','image/jpeg','image/webp']);

-- All image paths are team/event/operation UUIDs. Assets can only be uploaded
-- by event managers and are immutable through the browser Storage API.
create function private.can_access_event_map_image(p_path text,p_owned_upload boolean,p_upload boolean)
returns boolean language sql stable security invoker set search_path = '' as $$
  select case
    when p_path ~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then case when p_upload or p_owned_upload then
      ((select auth.jwt())->'is_anonymous' = 'false'::jsonb and exists (
        select 1 from public.events e
        where e.team_id=split_part(p_path,'/',1)::uuid and e.id=split_part(p_path,'/',2)::uuid
          and e.status in ('draft','prepared','active')
          and private.can_manage_event(e.team_id,e.id)
      ))
      or (not p_upload and exists (
        select 1 from public.event_maps m
        where m.team_id=split_part(p_path,'/',1)::uuid and m.event_id=split_part(p_path,'/',2)::uuid
          and m.template_snapshot #>> '{background,path}'=p_path
      ))
    else exists (
      select 1 from public.event_maps m
      where m.team_id=split_part(p_path,'/',1)::uuid and m.event_id=split_part(p_path,'/',2)::uuid
        and m.template_snapshot #>> '{background,path}'=p_path
    ) end
    else false
  end;
$$;

create policy stallrun_event_map_image_insert on storage.objects for insert to authenticated
  with check (bucket_id='stallrun-event-maps' and owner_id=(select auth.uid())::text
    and private.can_access_event_map_image(name,true,true));
create policy stallrun_event_map_image_read on storage.objects for select to authenticated
  using (bucket_id='stallrun-event-maps'
    and private.can_access_event_map_image(name,owner_id=(select auth.uid())::text,false));

-- Validate the editor format and build authoritative units. Clients never
-- supply unit IDs, normalized labels, split geometry or the content hash.
create function private.derive_event_map_units(p_cells jsonb,p_rules jsonb) returns jsonb
language plpgsql immutable security invoker set search_path = '' as $$
declare
  v_cell jsonb;
  v_geometry jsonb;
  v_number numeric;
  v_width numeric;
  v_prefix text;
  v_units jsonb;
begin
  if jsonb_typeof(p_rules) is distinct from 'object'
    or jsonb_typeof(p_cells) is distinct from 'array' then
    raise exception 'Invalid map cells or numbering.' using errcode='22023';
  end if;
  if p_rules - array['format','numberWidth'] <> '{}'::jsonb
    or jsonb_typeof(p_rules->'format') is distinct from 'string'
    or p_rules->>'format' not in ('hyphenated','compact')
    or jsonb_typeof(p_rules->'numberWidth') is distinct from 'number'
    or jsonb_array_length(p_cells) not between 1 and 5000
    or octet_length(p_cells::text) > 2097152 then
    raise exception 'Invalid map cells or numbering.' using errcode='22023';
  end if;
  v_width := (p_rules->>'numberWidth')::numeric;
  if v_width not between 1 and 8 or v_width<>trunc(v_width) then
    raise exception 'Invalid numbering width.' using errcode='22023';
  end if;

  for v_cell in select value from jsonb_array_elements(p_cells) loop
    if jsonb_typeof(v_cell) is distinct from 'object' then
      raise exception 'Invalid booth cell.' using errcode='22023';
    end if;
    v_geometry := v_cell->'geometry';
    if v_cell - array['id','prefix','number','split','splitDirection','splitReversed','geometry'] <> '{}'::jsonb
      or jsonb_typeof(v_cell->'id') is distinct from 'string'
      or length(v_cell->>'id') not between 1 and 100
      or v_cell->>'id' !~ '[^[:space:]]'
      or (v_cell->>'id') collate "C" ~ '[[:cntrl:]]'
      or jsonb_typeof(v_cell->'prefix') is distinct from 'string'
      or length(v_cell->>'prefix') not between 1 and 500
      or jsonb_typeof(v_cell->'number') is distinct from 'number'
      or not coalesce(private.valid_geometry(v_geometry),false)
      or v_geometry - array['x','y','width','height'] <> '{}'::jsonb
      or jsonb_typeof(v_cell->'split') is distinct from 'string'
      or v_cell->>'split' not in ('single','double')
      or (v_cell->>'split'='single' and v_cell ?| array['splitDirection','splitReversed'])
      or (v_cell->>'split'='double' and (
        coalesce(v_cell->>'splitDirection','') not in ('vertical','horizontal','diagonal','anti-diagonal')
        or (v_cell ? 'splitReversed' and jsonb_typeof(v_cell->'splitReversed')<>'boolean')
      )) then
      raise exception 'Invalid booth cell.' using errcode='22023';
    end if;
    v_prefix := private.event_map_prefix(v_cell->>'prefix');
    v_number := (v_cell->>'number')::numeric;
    if v_prefix collate "C" !~ '^[A-Za-zぁ-ゖァ-ヺー]+$'
      or v_number not between 0 and 9007199254740991 or v_number<>trunc(v_number) then
      raise exception 'Invalid booth prefix or number.' using errcode='22023';
    end if;
  end loop;

  if exists (
    with bounds as materialized (
      select ordinal,(value->'geometry'->>'x')::double precision as x,(value->'geometry'->>'y')::double precision as y,
        (value->'geometry'->>'width')::double precision as width,(value->'geometry'->>'height')::double precision as height
      from jsonb_array_elements(p_cells) with ordinality as cells(value,ordinal)
    )
    select 1 from bounds a join bounds b on a.ordinal<b.ordinal
      and greatest(a.x,b.x)<least(a.x+a.width,b.x+b.width)-1e-9
      and greatest(a.y,b.y)<least(a.y+a.height,b.y+b.height)-1e-9
  ) then raise exception 'Booth cells overlap.' using errcode='22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_cells) c group by c->>'id' having count(*)>1) then
    raise exception 'Booth cell IDs are repeated.' using errcode='22023';
  end if;

  with parts as (
    select ordinal,value->>'id' as cell_id,private.event_map_prefix(value->>'prefix') as prefix,
      (value->>'number')::numeric::bigint as number,value->'geometry' as geometry,
      value->>'splitDirection' as direction,
      case when value->>'split'='single' then '' when suffix_index=0 then 'a' else 'b' end as suffix,
      case when (value->>'splitReversed')::boolean then 1-suffix_index else suffix_index end as physical_part,
      suffix_index
    from jsonb_array_elements(p_cells) with ordinality as cells(value,ordinal)
    cross join lateral generate_series(0,case when value->>'split'='double' then 1 else 0 end) as part(suffix_index)
  ), shaped as (
    select *,prefix||case when p_rules->>'format'='hyphenated' then '-' else '' end
      ||lpad(number::text,greatest(length(number::text),v_width::integer),'0')||suffix as code,
      case direction
        when 'vertical' then geometry||jsonb_build_object('width',(geometry->>'width')::double precision/2,
          'x',(geometry->>'x')::double precision + physical_part*(geometry->>'width')::double precision/2)
        when 'horizontal' then geometry||jsonb_build_object('height',(geometry->>'height')::double precision/2,
          'y',(geometry->>'y')::double precision + physical_part*(geometry->>'height')::double precision/2)
        when 'diagonal' then geometry||jsonb_build_object('diagonal',jsonb_build_object('direction',direction,'part',physical_part))
        when 'anti-diagonal' then geometry||jsonb_build_object('diagonal',jsonb_build_object('direction',direction,'part',physical_part))
        else geometry
      end as hit_area
    from parts
  )
  select jsonb_agg(jsonb_build_object('id',cell_id||':'||coalesce(nullif(suffix,''),'single'),
    'cellId',cell_id,'prefix',prefix,'number',number,'suffix',suffix,'code',code,'hitArea',hit_area)
    order by ordinal,suffix_index) into v_units from shaped;
  if exists (select 1 from jsonb_array_elements(v_units) u group by u->>'code' having count(*)>1 or length(u->>'code')>80) then
    raise exception 'Booth codes are repeated or exceed 80 characters.' using errcode='22023';
  end if;
  return v_units;
end;
$$;

create function private.event_map_prefix(p_prefix text) returns text
language sql immutable strict security invoker set search_path = '' as $$
  select translate(normalize(p_prefix,NFKC),U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF','');
$$;

-- Groups are editor metadata. Members refer to whole cells; booth units stay unchanged.
alter table public.template_versions add column groups jsonb not null default '[]'::jsonb
  check (jsonb_typeof(groups)='array');

create function private.validate_event_map_groups(p_cells jsonb,p_groups jsonb) returns void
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

create function private.publish_event_map(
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

create function public.publish_event_map(
  p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_venue_id uuid,p_hall_id uuid,
  p_hall_name text,p_name text,p_cells jsonb,p_rules jsonb,p_background jsonb default '{}'::jsonb,p_groups jsonb default '[]'::jsonb
) returns jsonb language sql volatile security invoker set search_path = '' as $$
  select private.publish_event_map(p_team_id,p_event_id,p_operation_id,p_venue_id,p_hall_id,
    p_hall_name,p_name,p_cells,p_rules,p_background,p_groups);
$$;

revoke all on function private.validate_booth_snapshot_batch(), private.event_map_prefix(text),
  private.derive_event_map_units(jsonb,jsonb), private.validate_event_map_groups(jsonb,jsonb), private.can_access_event_map_image(text,boolean,boolean),
  private.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb),
  public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function private.can_access_event_map_image(text,boolean,boolean),
  private.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb),
  public.publish_event_map(uuid,uuid,uuid,uuid,uuid,text,text,jsonb,jsonb,jsonb,jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
