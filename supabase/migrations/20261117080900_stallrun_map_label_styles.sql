-- Freeze map label preferences and cell overrides with each applied map revision.
begin;

create function private.valid_map_label_style(p_style jsonb,p_template boolean) returns boolean
language sql immutable security invoker set search_path='' as $$
  select case
    when jsonb_typeof(p_style) is distinct from 'object' then false
    when p_template and not (p_style ?& array['showPrefix','fontScale','mode','splitZoom']) then false
    when p_style - case when p_template then array['showPrefix','fontScale','mode','splitZoom']
      else array['showPrefix','fontScale','mode'] end <> '{}'::jsonb then false
    when p_style ? 'showPrefix' and jsonb_typeof(p_style->'showPrefix') is distinct from 'boolean' then false
    when p_style ? 'fontScale' and jsonb_typeof(p_style->'fontScale') is distinct from 'number' then false
    when p_style ? 'mode' and coalesce(p_style->>'mode' not in ('auto','merged','split'),true) then false
    when p_style ? 'splitZoom' and jsonb_typeof(p_style->'splitZoom') is distinct from 'number' then false
    else coalesce((p_style->>'fontScale')::numeric between 0.5 and 2,true)
      and coalesce((p_style->>'splitZoom')::numeric between 0.25 and 4,true)
  end;
$$;

alter table public.template_versions add column label_style jsonb
  check (label_style is null or private.valid_map_label_style(label_style,true));

create function private.event_map_snapshot_json(p_schema_version integer,p_cells jsonb,p_units jsonb,
  p_rules jsonb,p_background jsonb,p_groups jsonb,p_zoom_rule jsonb,p_label_style jsonb) returns jsonb
language sql immutable security invoker set search_path='' as $$
  select private.event_map_snapshot_json(p_schema_version,p_cells,p_units,p_rules,p_background,p_groups,p_zoom_rule)
    || case when p_label_style is null then '{}'::jsonb else jsonb_build_object('labelStyle',p_label_style) end
    || coalesce((select jsonb_build_object('cellLabelStyles',jsonb_object_agg(c->>'id',c->'labelStyle'))
      from jsonb_array_elements(p_cells) c where c ? 'labelStyle' having count(*)>0),'{}'::jsonb);
$$;

revoke all on function private.valid_map_label_style(jsonb,boolean),
  private.event_map_snapshot_json(integer,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) from public,anon,authenticated;

create or replace function private.derive_event_map_units(p_cells jsonb,p_rules jsonb) returns jsonb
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
    if v_cell - array['id','prefix','number','split','splitDirection','splitReversed','geometry','labelStyle'] <> '{}'::jsonb
      or (v_cell ? 'labelStyle' and not private.valid_map_label_style(v_cell->'labelStyle',false))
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

create or replace function private.copy_map_snapshot() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare v public.template_versions%rowtype; template_hall uuid;
begin
  select tv.* into v from public.template_versions tv where tv.team_id=new.team_id and tv.id=new.template_version_id for share;
  if not found or v.status<>'published' then raise exception 'event map requires a published template version' using errcode='23514'; end if;
  select t.hall_id into template_hall from public.map_templates t where t.team_id=new.team_id and t.id=v.template_id;
  if template_hall is distinct from new.hall_id then raise exception 'template hall mismatch' using errcode='23514'; end if;
  perform private.validate_event_map_groups(v.cells,v.groups);
  new.template_snapshot := private.event_map_snapshot_json(v.schema_version,v.cells,v.units,v.rules,v.background,v.groups,v.zoom_rule,v.label_style);
  new.template_content_hash := v.content_hash;
  return new;
end;
$$;

create or replace function private.apply_activity_map_for_day(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
  p_source_revision integer,p_expected_configuration_revision integer,p_operation_id uuid,p_event_day date) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  v_command constant text:='apply_activity_map';
  v_payload jsonb:=jsonb_build_object('eventId',p_event_id,'hallId',p_hall_id,'sourceId',p_source_id,
    'sourceRevision',p_source_revision,'expectedConfigurationRevision',p_expected_configuration_revision,'eventDay',p_event_day);
  v_actor uuid;
  v_day date;
  v_hall public.halls%rowtype;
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
  select h.* into v_hall from public.halls h join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    where (h.team_id,h.id)=(p_team_id,p_hall_id) and h.archived_at is null and v.archived_at is null
    for share of v,h;
  if not found then raise exception 'The cloud venue or hall is unavailable.' using errcode='23503'; end if;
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
  if v_source.hall_id is distinct from p_hall_id or (v_source.location->>'venueId')::uuid is distinct from v_hall.venue_id then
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
      or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-map-drafts' and o.name=v_source.image_path
        and o.archived_at is null and not coalesce(o.is_delete_marker,false)
        and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when jsonb_typeof(o.metadata->'size')='number'
          then (o.metadata->>'size')::numeric between 1 and 8388608 else false end) then
      raise exception 'The saved map background is unavailable.' using errcode='23503';
    end if;
    v_background:=v_background||jsonb_build_object('bucket','stallrun-map-drafts','path',v_source.image_path);
  end if;

  if p_expected_configuration_revision=0 then
    insert into private.event_map_halls(team_id,event_id,hall_id,event_day,updated_by)
      values(p_team_id,p_event_id,p_hall_id,v_day,v_actor);
  end if;
  if v_source_draft.event_id is null then
    insert into private.activity_map_templates as pin(team_id,event_id,template_id,template_revision,added_at)
      values(p_team_id,p_event_id,p_source_id,p_source_revision,v_now)
      on conflict (team_id,event_id,template_id,template_revision) do update set removed_at=null where pin.removed_at is not null;
  end if;
  update private.event_map_halls c set
    draft_id=case when v_source_draft.event_id is not null then p_source_id end,
    applied_template_id=case when v_source_draft.event_id is null then p_source_id end,
    applied_template_revision=case when v_source_draft.event_id is null then p_source_revision end,
    applied_template_at=case when v_source_draft.event_id is null then v_now end,
    revision=c.revision+1,updated_at=v_now,updated_by=v_actor
    where (c.team_id,c.event_id,c.hall_id)=(p_team_id,p_event_id,p_hall_id) and c.event_day is not distinct from v_day
    returning * into strict v_configuration;

  v_content_hash:=encode(sha256(convert_to(private.event_map_snapshot_json(1,v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style)::text,'UTF8')),'hex');
  insert into public.map_templates(team_id,hall_id,name,event_id) values(p_team_id,p_hall_id,v_name,p_event_id)
    returning id into v_template_id;
  insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,background,groups,zoom_rule,label_style,content_hash,published_at)
    values(p_team_id,v_template_id,1,'published',v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style,v_content_hash,v_now)
    returning id into v_version_id;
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
  v_path text;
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
    v_path := p_team_id::text||'/'||p_event_id::text||'/'||p_operation_id::text;
    if not exists (select 1 from storage.objects o where o.bucket_id='stallrun-event-maps' and o.name=v_path
      and o.owner_id=v_actor::text and o.archived_at is null and not coalesce(o.is_delete_marker,false)
      and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
      and case when jsonb_typeof(o.metadata->'size')='number'
        then (o.metadata->>'size')::numeric between 1 and 8388608 else false end) then
      raise exception 'The map image has not been uploaded.' using errcode='23503';
    end if;
    v_background := v_background||jsonb_build_object('path',v_path);
  end if;
  select * into strict v_version from public.template_versions v where (v.team_id,v.id)=(p_team_id,v_map.template_version_id);
  v_content_hash := encode(sha256(convert_to(private.event_map_snapshot_json(1,v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style)::text,'UTF8')),'hex');
  insert into public.template_versions(team_id,template_id,version,status,cells,units,rules,background,groups,zoom_rule,label_style,content_hash,published_at)
    values (p_team_id,v_version.template_id,
      (select max(v.version)+1 from public.template_versions v where (v.team_id,v.template_id)=(p_team_id,v_version.template_id)),
      'published',v_cells,v_units,v_rules,v_background,v_groups,v_zoom_rule,v_label_style,v_content_hash,now()) returning id into v_version_id;
  insert into private.event_map_replacements(team_id,event_id,map_id,previous_version_id,replacement_version_id,
      source_template_id,source_template_revision,previous_map,previous_booths,replaced_by)
    select p_team_id,p_event_id,v_map.id,v_map.template_version_id,v_version_id,p_template_id,p_template_revision,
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
    'booth_count',jsonb_array_length(v_units),'revision',v_revision::text);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values (p_team_id,p_event_id,p_operation_id,v_actor,v_command,v_payload_hash,'accepted',v_revision,v_result);
  return v_result;
end;
$$;

notify pgrst,'reload schema';
commit;
