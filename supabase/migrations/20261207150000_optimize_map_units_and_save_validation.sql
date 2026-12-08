-- Optimize large-scale map unit derivation, snapshot validation, replacement planning,
-- and eliminate duplicate derive_event_map_units validation during map apply/replace.
begin;

create or replace function private.derive_event_map_units(p_cells jsonb,p_rules jsonb) returns jsonb
language plpgsql immutable security invoker set search_path = '' as $$
declare
  v_width numeric;
  v_split_numbering text := coalesce(p_rules->>'splitNumbering','suffix');
  v_cell_count integer;
  v_units jsonb;
  v_code_invalid boolean;
  -- Spatial grid + per-bucket axis-sweep buffers
  v_bk integer[];
  v_p0 double precision[];
  v_p1 double precision[];
  v_s0 double precision[];
  v_s1 double precision[];
  v_m integer;
  v_large_count integer;
  v_large_ord bigint[];
  v_large_x0 double precision[];
  v_large_x1 double precision[];
  v_large_y0 double precision[];
  v_large_y1 double precision[];
  v_all_ord bigint[];
  v_all_x0 double precision[];
  v_all_x1 double precision[];
  v_all_y0 double precision[];
  v_all_y1 double precision[];
  v_i integer;
  v_j integer;
  v_bk_i integer;
  v_p1_i double precision;
  v_p1_limit double precision;
  v_s0_i double precision;
  v_s1_i double precision;
  v_ord_i bigint;
  v_x0_i double precision;
  v_x1_i double precision;
  v_y0_i double precision;
  v_y1_i double precision;
begin
  if jsonb_typeof(p_rules) is distinct from 'object'
    or jsonb_typeof(p_cells) is distinct from 'array' then
    raise exception 'Invalid map cells or numbering.' using errcode='22023';
  end if;
  v_cell_count := jsonb_array_length(p_cells);
  if p_rules - array['format','numberWidth','splitNumbering'] <> '{}'::jsonb
    or (p_rules ? 'splitNumbering' and (jsonb_typeof(p_rules->'splitNumbering')<>'string'
      or v_split_numbering not in ('increment','suffix')))
    or jsonb_typeof(p_rules->'format') is distinct from 'string'
    or p_rules->>'format' not in ('hyphenated','compact')
    or jsonb_typeof(p_rules->'numberWidth') is distinct from 'number'
    or v_cell_count not between 1 and 5000
    or octet_length(p_cells::text) > 2097152 then
    raise exception 'Invalid map cells or numbering.' using errcode='22023';
  end if;
  v_width := (p_rules->>'numberWidth')::numeric;
  if v_width not between 1 and 8 or v_width<>trunc(v_width) then
    raise exception 'Invalid numbering width.' using errcode='22023';
  end if;

  -- Guard every numeric cast with CASE WHEN because PostgreSQL does not guarantee OR short-circuiting.
  if exists (
    select 1 from jsonb_array_elements(p_cells) as c(v)
    cross join lateral (select v->'geometry' as g) geo
    where jsonb_typeof(v) is distinct from 'object'
      or v - array['id','prefix','number','split','splitDirection','splitReversed','geometry','labelStyle'] <> '{}'::jsonb
      or (v ? 'labelStyle' and not private.valid_map_label_style(v->'labelStyle',false))
      or jsonb_typeof(v->'id') is distinct from 'string'
      or length(v->>'id') not between 1 and 100
      or v->>'id' !~ '[^[:space:]]'
      or (v->>'id') collate "C" ~ '[[:cntrl:]]'
      or jsonb_typeof(v->'prefix') is distinct from 'string'
      or length(v->>'prefix') not between 1 and 500
      or jsonb_typeof(v->'number') is distinct from 'number'
      or not (
        case when jsonb_typeof(g)='object'
          and g - array['x','y','width','height'] = '{}'::jsonb
          and jsonb_typeof(g->'x')='number' and jsonb_typeof(g->'y')='number'
          and jsonb_typeof(g->'width')='number' and jsonb_typeof(g->'height')='number'
        then (g->>'x')::numeric between 0 and 1
          and (g->>'y')::numeric between 0 and 1
          and (g->>'width')::numeric > 0 and (g->>'width')::numeric <= 1
          and (g->>'height')::numeric > 0 and (g->>'height')::numeric <= 1
          and (g->>'x')::numeric + (g->>'width')::numeric <= 1.000000001
          and (g->>'y')::numeric + (g->>'height')::numeric <= 1.000000001
        else false end
      )
      or jsonb_typeof(v->'split') is distinct from 'string'
      or v->>'split' not in ('single','double')
      or (v->>'split'='single' and v ?| array['splitDirection','splitReversed'])
      or (v->>'split'='double' and (
        coalesce(v->>'splitDirection','') not in ('vertical','horizontal','diagonal','anti-diagonal')
        or (v ? 'splitReversed' and jsonb_typeof(v->'splitReversed')<>'boolean')
      ))
  ) then
    raise exception 'Invalid booth cell.' using errcode='22023';
  end if;

  if exists (
    select 1
    from (select distinct v->>'prefix' as raw_prefix from jsonb_array_elements(p_cells) c(v)) dp
    cross join lateral (select private.event_map_prefix(dp.raw_prefix) as prefix) np
    where not private.valid_booth_prefix(np.prefix)
      -- Older map files allowed longer Latin/Kana prefixes up to the booth-code limit.
      or (length(np.prefix)>16 and np.prefix collate "C" !~ '^[A-Za-zぁ-ゖァ-ヺー]+$')
  ) or exists (
    select 1 from jsonb_array_elements(p_cells) c(v)
    where (v->>'number')::numeric not between 0 and 9007199254740991
      or (v->>'number')::numeric <> trunc((v->>'number')::numeric)
  ) then
    raise exception 'Invalid booth prefix or number.' using errcode='22023';
  end if;

  if v_split_numbering='increment' and exists (
    select 1 from jsonb_array_elements(p_cells) c(v)
    where v->>'split'='double' and (v->>'number')::numeric>=9007199254740991
  ) then
    raise exception 'Booth numbers must be safe nonnegative integers.' using errcode='22023';
  end if;

  -- Overlap detection: 2D adaptive spatial grid + per-bucket axis sweep with early exit.
  -- Exact equivalence with:
  --   greatest(a.x,b.x) < least(a.x+a.width,b.x+b.width) - 1e-9
  --   and greatest(a.y,b.y) < least(a.y+a.height,b.y+b.height) - 1e-9
  -- Boundary touching (difference <= 1e-9) remains permitted.
  if v_cell_count > 1 then
    with bounds as materialized (
      select ordinal,
        (value->'geometry'->>'x')::double precision as x0,
        (value->'geometry'->>'y')::double precision as y0,
        (value->'geometry'->>'width')::double precision as w,
        (value->'geometry'->>'height')::double precision as h,
        (value->'geometry'->>'x')::double precision + (value->'geometry'->>'width')::double precision as x1,
        (value->'geometry'->>'y')::double precision + (value->'geometry'->>'height')::double precision as y1
      from jsonb_array_elements(p_cells) with ordinality as cells(value,ordinal)
    ), stats as materialized (
      select
        min(x0) as min_x, greatest(max(x1)-min(x0),1e-9) as span_x,
        min(y0) as min_y, greatest(max(y1)-min(y0),1e-9) as span_y,
        greatest(avg(w),1e-9) as avg_w, greatest(avg(h),1e-9) as avg_h,
        sum(w)<=sum(h) as sweep_x
      from bounds
    ), grid as materialized (
      select min_x,span_x,min_y,span_y,sweep_x,
        least(64,greatest(1,floor(span_x/greatest(avg_w,span_x/64.0))::integer)) as gx,
        least(64,greatest(1,floor(span_y/greatest(avg_h,span_y/64.0))::integer)) as gy
      from stats
    ), boxed as materialized (
      select b.ordinal,b.x0,b.y0,b.x1,b.y1,g.sweep_x,
        least(g.gx-1,greatest(0,floor(((b.x0-g.min_x)/g.span_x)*g.gx)::bigint))::integer as bx0,
        least(g.gx-1,greatest(0,floor(((b.x1-g.min_x)/g.span_x)*g.gx)::bigint))::integer as bx1,
        least(g.gy-1,greatest(0,floor(((b.y0-g.min_y)/g.span_y)*g.gy)::bigint))::integer as by0,
        least(g.gy-1,greatest(0,floor(((b.y1-g.min_y)/g.span_y)*g.gy)::bigint))::integer as by1
      from bounds b cross join grid g
    ), normal_buckets as materialized (
      select (bx*64+by) as bk,
        case when sweep_x then x0 else y0 end as p0,
        case when sweep_x then x1 else y1 end as p1,
        case when sweep_x then y0 else x0 end as s0,
        case when sweep_x then y1 else x1 end as s1,
        ordinal
      from boxed
      cross join lateral generate_series(bx0,bx1) as bx
      cross join lateral generate_series(by0,by1) as by
      where (bx1-bx0+1)*(by1-by0+1) <= 64
      order by 1,2,6
    ), normal_agg as (
      select array_agg(bk) as bk,array_agg(p0) as p0,array_agg(p1) as p1,
        array_agg(s0) as s0,array_agg(s1) as s1,count(*)::integer as cnt
      from normal_buckets
    ), large_ordered as materialized (
      select ordinal,x0,x1,y0,y1
      from boxed
      where (bx1-bx0+1)*(by1-by0+1) > 64
      order by x0,ordinal
    ), large_agg as (
      select count(*)::integer as cnt,array_agg(ordinal) as ord,
        array_agg(x0) as x0,array_agg(x1) as x1,array_agg(y0) as y0,array_agg(y1) as y1
      from large_ordered
    )
    select n.bk,n.p0,n.p1,n.s0,n.s1,n.cnt,
      l.cnt,l.ord,l.x0,l.x1,l.y0,l.y1
    into v_bk,v_p0,v_p1,v_s0,v_s1,v_m,
      v_large_count,v_large_ord,v_large_x0,v_large_x1,v_large_y0,v_large_y1
    from normal_agg n cross join large_agg l;

    for v_i in 1 .. coalesce(v_m,0)-1 loop
      v_bk_i := v_bk[v_i];
      v_p1_i := v_p1[v_i];
      v_p1_limit := v_p1_i - 1e-9;
      v_s0_i := v_s0[v_i];
      v_s1_i := v_s1[v_i];
      for v_j in v_i+1 .. v_m loop
        exit when v_bk[v_j] <> v_bk_i or v_p0[v_j] >= v_p1_limit;
        if v_p0[v_j] < least(v_p1_i,v_p1[v_j]) - 1e-9
          and greatest(v_s0_i,v_s0[v_j]) < least(v_s1_i,v_s1[v_j]) - 1e-9 then
          raise exception 'Booth cells overlap.' using errcode='22023';
        end if;
      end loop;
    end loop;

    if coalesce(v_large_count,0) > 0 then
      -- First check oversized cells against each other (fast exit on invalid overlapping blobs).
      for v_i in 1 .. v_large_count-1 loop
        v_x1_i := v_large_x1[v_i];
        v_p1_limit := v_x1_i - 1e-9;
        v_y0_i := v_large_y0[v_i];
        v_y1_i := v_large_y1[v_i];
        for v_j in v_i+1 .. v_large_count loop
          exit when v_large_x0[v_j] >= v_p1_limit;
          if v_large_x0[v_j] < least(v_x1_i,v_large_x1[v_j]) - 1e-9
            and greatest(v_y0_i,v_large_y0[v_j]) < least(v_y1_i,v_large_y1[v_j]) - 1e-9 then
            raise exception 'Booth cells overlap.' using errcode='22023';
          end if;
        end loop;
      end loop;

      -- Then sweep each oversized cell against all cells ordered by x0.
      with all_ordered as (
        select ordinal,
          (value->'geometry'->>'x')::double precision as x0,
          (value->'geometry'->>'x')::double precision + (value->'geometry'->>'width')::double precision as x1,
          (value->'geometry'->>'y')::double precision as y0,
          (value->'geometry'->>'y')::double precision + (value->'geometry'->>'height')::double precision as y1
        from jsonb_array_elements(p_cells) with ordinality as cells(value,ordinal)
        order by 2,1
      )
      select array_agg(ordinal),array_agg(x0),array_agg(x1),array_agg(y0),array_agg(y1)
        into v_all_ord,v_all_x0,v_all_x1,v_all_y0,v_all_y1
      from all_ordered;

      for v_i in 1 .. v_large_count loop
        v_ord_i := v_large_ord[v_i];
        v_x0_i := v_large_x0[v_i];
        v_x1_i := v_large_x1[v_i];
        v_p1_limit := v_x1_i - 1e-9;
        v_y0_i := v_large_y0[v_i];
        v_y1_i := v_large_y1[v_i];
        for v_j in 1 .. v_cell_count loop
          exit when v_all_x0[v_j] >= v_p1_limit;
          if v_all_ord[v_j] <> v_ord_i
            and greatest(v_x0_i,v_all_x0[v_j]) < least(v_x1_i,v_all_x1[v_j]) - 1e-9
            and greatest(v_y0_i,v_all_y0[v_j]) < least(v_y1_i,v_all_y1[v_j]) - 1e-9 then
            raise exception 'Booth cells overlap.' using errcode='22023';
          end if;
        end loop;
      end loop;
    end if;
  end if;

  if exists (select 1 from jsonb_array_elements(p_cells) c group by c->>'id' having count(*)>1) then
    raise exception 'Booth cell IDs are repeated.' using errcode='22023';
  end if;

  with raw_cells as materialized (
    select ordinal,value,value->>'id' as cell_id,value->>'prefix' as raw_prefix
    from jsonb_array_elements(p_cells) with ordinality as cells(value,ordinal)
  ), norm_prefixes as materialized (
    select distinct raw_prefix,private.event_map_prefix(raw_prefix) as prefix
    from raw_cells
  ), parts as (
    select c.ordinal,c.cell_id,p.prefix,
      (c.value->>'number')::numeric::bigint + case when v_split_numbering='increment' then suffix_index else 0 end as number,
      c.value->'geometry' as geometry,
      c.value->>'splitDirection' as direction,
      case when c.value->>'split'='single' or v_split_numbering='increment' then '' when suffix_index=0 then 'a' else 'b' end as suffix,
      case when (c.value->>'splitReversed')::boolean then 1-suffix_index else suffix_index end as physical_part,
      suffix_index
    from raw_cells c
    join norm_prefixes p on p.raw_prefix=c.raw_prefix
    cross join lateral generate_series(0,case when c.value->>'split'='double' then 1 else 0 end) as part(suffix_index)
  ), shaped as materialized (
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
  select
    jsonb_agg(jsonb_build_object('id',cell_id||':'||case when direction is null then 'single'
        when v_split_numbering='increment' then (suffix_index+1)::text else suffix end,
      'cellId',cell_id,'prefix',prefix,'number',number,'suffix',suffix,'code',code,'hitArea',hit_area)
      order by ordinal,suffix_index),
    exists(select 1 from shaped s group by s.code having count(*)>1 or length(s.code)>80)
  into v_units,v_code_invalid
  from shaped;

  if v_code_invalid then
    raise exception 'Booth codes are repeated or exceed 80 characters.' using errcode='22023';
  end if;
  return v_units;
end;
$$;
revoke all on function private.derive_event_map_units(jsonb,jsonb) from public,anon,authenticated,service_role;

-- Shared validator core allowing callers that already ran derive_event_map_units and
-- validate_event_map_groups on the same unmodified p_file in the same transaction to
-- avoid redundant cell/group passes while preserving every file/background/location check.
create or replace function private.validate_map_draft_file_core(
  p_file jsonb,p_location jsonb,p_validate_cells_and_groups boolean
) returns void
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
    if p_validate_cells_and_groups then
      perform private.derive_event_map_units(p_file->'cells',v_numbering);
    end if;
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

  if p_validate_cells_and_groups and p_file ? 'groups' then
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
revoke all on function private.validate_map_draft_file_core(jsonb,jsonb,boolean) from public,anon,authenticated,service_role;

create or replace function private.validate_map_draft_file(p_file jsonb,p_location jsonb) returns void
language sql immutable security invoker set search_path = '' as $$
  select private.validate_map_draft_file_core(p_file,p_location,true);
$$;
revoke all on function private.validate_map_draft_file(jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function private.copy_activity_map_version_impl(
  p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_day date,
  p_existing_id uuid,p_file jsonb,p_location jsonb,p_hash text,p_path text,
  p_operation_id uuid,p_actor uuid,p_now timestamptz,p_skip_cells_and_groups_validation boolean
) returns private.map_draft_versions language plpgsql volatile security invoker set search_path='' as $$
declare v_draft private.map_drafts%rowtype; v_version private.map_draft_versions%rowtype;
begin
  perform private.validate_map_draft_file_core(p_file,p_location,not p_skip_cells_and_groups_validation);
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
revoke all on function private.copy_activity_map_version_impl(uuid,uuid,uuid,date,uuid,jsonb,jsonb,text,text,uuid,uuid,timestamptz,boolean)
  from public,anon,authenticated,service_role;

-- Keep the 12-argument internal helper signature intact for callers that have not
-- pre-validated cells/groups (such as ensure_activity_map_template).
create or replace function private.copy_activity_map_version(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_day date,
  p_existing_id uuid,p_file jsonb,p_location jsonb,p_hash text,p_path text,p_operation_id uuid,p_actor uuid,p_now timestamptz)
returns private.map_draft_versions language sql volatile security invoker set search_path='' as $$
  select private.copy_activity_map_version_impl(p_team_id,p_event_id,p_hall_id,p_day,p_existing_id,
    p_file,p_location,p_hash,p_path,p_operation_id,p_actor,p_now,false);
$$;
revoke all on function private.copy_activity_map_version(uuid,uuid,uuid,date,uuid,jsonb,jsonb,text,text,uuid,uuid,timestamptz)
  from public,anon,authenticated,service_role;

create or replace function private.apply_activity_map_for_day_impl(p_team_id uuid,p_event_id uuid,p_hall_id uuid,p_source_id uuid,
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
    v_copy:=private.copy_activity_map_version_impl(p_team_id,p_event_id,p_hall_id,v_day,null,v_source.file,v_location,
      v_source.image_hash,v_source.image_path,p_operation_id,v_actor,v_now,true);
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
    perform private.validate_map_draft_file_core(v_source.file,v_source.location,false);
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
  v_bindings jsonb;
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
    v_copy:=private.copy_activity_map_version_impl(p_team_id,p_event_id,v_map.hall_id,v_map.event_day,v_configuration.draft_id,
      v_source.file,v_location,v_source.image_hash,v_source.image_path,p_operation_id,v_actor,v_now,true);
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
  v_bindings := v_plan->'bindings';
  delete from public.event_booths b
  where b.team_id=p_team_id and b.event_id=p_event_id and b.event_map_id=v_map.id
    and not exists(select 1 from jsonb_each_text(v_bindings) x where x.value=b.id::text);
  with bound_units as materialized (
    select (bind.value)::uuid as booth_id,
      u->>'cellId' as cell_key,u->>'suffix' as unit_suffix,
      u->>'code' as code,u->'hitArea' as geometry
    from jsonb_array_elements(v_units) u
    join jsonb_each_text(v_bindings) bind on bind.key=u->>'code'
  )
  update public.event_booths b
  set cell_key=bu.cell_key,unit_suffix=bu.unit_suffix,
    normalized_booth_code=bu.code,geometry=bu.geometry
  from bound_units bu
  where b.team_id=p_team_id and b.event_id=p_event_id and b.event_map_id=v_map.id
    and b.id=bu.booth_id
    and (b.cell_key,b.unit_suffix,b.normalized_booth_code,b.geometry)
      is distinct from (bu.cell_key,bu.unit_suffix,bu.code,bu.geometry);
  insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry)
    select p_team_id,p_event_id,v_map.id,u->>'cellId',u->>'suffix',u->>'code',u->'hitArea'
    from jsonb_array_elements(v_units) u
    left join jsonb_each_text(v_bindings) bind on bind.key=u->>'code'
    where bind.key is null;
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

-- Restore O(N) statement-level snapshot validation on public.event_booths for both
-- INSERT and UPDATE so applying or replacing 5,000+ booths expands each map snapshot once.
create or replace function private.validate_booth_snapshot_batch() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_mismatch_count bigint;
begin
  with scopes as materialized (
    select distinct team_id,event_id,event_map_id from inserted_booths
  ), units as materialized (
    select s.team_id,s.event_id,s.event_map_id,
      u->>'cellId' as cell_key,u->>'suffix' as suffix,
      u->>'code' as code,u->'hitArea' as geometry
    from scopes s join public.event_maps m
      on (m.team_id,m.event_id,m.id)=(s.team_id,s.event_id,s.event_map_id)
    cross join lateral jsonb_array_elements(m.template_snapshot->'units') u
  )
  select count(*) into v_mismatch_count
  from inserted_booths b
  left join units u
    on u.team_id=b.team_id and u.event_id=b.event_id and u.event_map_id=b.event_map_id
    and u.cell_key=b.cell_key and u.suffix=b.unit_suffix
    and u.code=b.normalized_booth_code and u.geometry=b.geometry
  where u.event_map_id is null;
  if v_mismatch_count > 0 then
    raise exception 'booth must exactly match a published snapshot unit' using errcode='23514';
  end if;
  return null;
end;
$$;

create or replace function private.validate_booth_snapshot_update_batch() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_mismatch_count bigint;
begin
  -- Pure info_url/info_url_cleared updates do not alter published booth identity or geometry.
  with changed as materialized (
    select n.team_id,n.event_id,n.event_map_id,
      n.cell_key,n.unit_suffix,n.normalized_booth_code,n.geometry
    from inserted_booths n
    left join old_booths o on o.id=n.id
    where o.id is null
      or (n.team_id,n.event_id,n.event_map_id,n.cell_key,n.unit_suffix,n.normalized_booth_code,n.geometry)
        is distinct from (o.team_id,o.event_id,o.event_map_id,o.cell_key,o.unit_suffix,o.normalized_booth_code,o.geometry)
      or (n.info_url,n.info_url_cleared) is not distinct from (o.info_url,o.info_url_cleared)
  ), scopes as materialized (
    select distinct team_id,event_id,event_map_id from changed
  ), units as materialized (
    select s.team_id,s.event_id,s.event_map_id,
      u->>'cellId' as cell_key,u->>'suffix' as suffix,
      u->>'code' as code,u->'hitArea' as geometry
    from scopes s join public.event_maps m
      on (m.team_id,m.event_id,m.id)=(s.team_id,s.event_id,s.event_map_id)
    cross join lateral jsonb_array_elements(m.template_snapshot->'units') u
  )
  select count(*) into v_mismatch_count
  from changed b
  left join units u
    on u.team_id=b.team_id and u.event_id=b.event_id and u.event_map_id=b.event_map_id
    and u.cell_key=b.cell_key and u.suffix=b.unit_suffix
    and u.code=b.normalized_booth_code and u.geometry=b.geometry
  where u.event_map_id is null;
  if v_mismatch_count > 0 then
    raise exception 'booth must exactly match a published snapshot unit' using errcode='23514';
  end if;
  return null;
end;
$$;

revoke all on function private.validate_booth_snapshot_batch(),private.validate_booth_snapshot_update_batch()
  from public,anon,authenticated,service_role;

drop trigger if exists event_booth_snapshot on public.event_booths;
drop trigger if exists event_booth_snapshot_update on public.event_booths;

create trigger event_booth_snapshot
  after insert on public.event_booths
  referencing new table as inserted_booths
  for each statement execute function private.validate_booth_snapshot_batch();

create trigger event_booth_snapshot_update
  after update on public.event_booths
  referencing old table as old_booths new table as inserted_booths
  for each statement execute function private.validate_booth_snapshot_update_batch();

-- Eliminate per-booth correlated jsonb_array_elements scans and Nested Loop traps in replacement planning.
create or replace function private.event_map_replacement_plan(p_map public.event_maps,p_units jsonb,p_rules jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  with new_units as materialized (
    select u->>'code' code,u->>'cellId' cell_key,u->>'prefix' prefix,u->>'number' booth_number,u->>'suffix' suffix
    from jsonb_array_elements(p_units) u
  ), new_by_identity as materialized (
    select prefix,booth_number,suffix,
      case when count(*)=1 then min(code) end as unique_code
    from new_units
    group by prefix,booth_number,suffix
  ), prev_units as materialized (
    select u->>'cellId' cell_key,u->>'suffix' suffix,u->>'code' code,u->>'prefix' prefix,u->>'number' booth_number
    from jsonb_array_elements(p_map.template_snapshot->'units') u
  ), prev_mapped as materialized (
    select prev.cell_key,prev.suffix,prev.code as old_code,n.unique_code
    from prev_units prev
    left join new_by_identity n
      on n.prefix=prev.prefix and n.booth_number=prev.booth_number and n.suffix=prev.suffix
  ), joined_rows as materialized (
    select j.id,j.team_id,j.event_id,j.booth_a_id,j.booth_b_id
    from private.task_joined_booths j
    where j.team_id=p_map.team_id and j.event_id=p_map.event_id and j.event_map_id=p_map.id
  ), joined_old as materialized (
    select j.id,j.booth_a_id,j.booth_b_id,
      old_a.cell_key as a_cell_key,old_a.unit_suffix as a_suffix,old_a.normalized_booth_code as a_old_code,
      old_b.cell_key as b_cell_key,old_b.unit_suffix as b_suffix,old_b.normalized_booth_code as b_old_code
    from joined_rows j
    join public.event_booths old_a on old_a.team_id=j.team_id and old_a.event_id=j.event_id and old_a.id=j.booth_a_id
    join public.event_booths old_b on old_b.team_id=j.team_id and old_b.event_id=j.event_id and old_b.id=j.booth_b_id
  ), joined_pairs as materialized (
    select j.id,j.booth_a_id,j.booth_b_id,a.code a_code,b.code b_code
    from joined_old j
    join prev_units prev_a on
      prev_a.cell_key=j.a_cell_key and prev_a.suffix=j.a_suffix and prev_a.code=j.a_old_code
    join prev_units prev_b on
      prev_b.cell_key=j.b_cell_key and prev_b.suffix=j.b_suffix and prev_b.code=j.b_old_code
    left join new_units a on a.prefix=prev_a.prefix and a.booth_number=prev_a.booth_number and a.suffix=prev_a.suffix
    left join new_units b on b.cell_key=a.cell_key and b.prefix=prev_b.prefix and b.booth_number=prev_b.booth_number and b.suffix=prev_b.suffix
  ), joined_halves as materialized (
    select booth_a_id id,case when b_code is not null then a_code end code from joined_pairs
    union all
    select booth_b_id,b_code from joined_pairs
  ), effective_conflicts as (
    select distinct old_a.normalized_booth_code code
    from joined_pairs pair
    join public.event_booths old_a on old_a.id=pair.booth_a_id
    join private.field_task_locations l on l.team_id=p_map.team_id and l.event_id=p_map.event_id and l.map_id=p_map.id
      and l.joined_booth_id is null and l.archived_at is null
    join public.booth_tasks t on t.team_id=l.team_id and t.event_id=l.event_id and t.id=l.task_id
    where t.field_location_code is not null
      and coalesce(private.demand_booth_code(t.field_location_code,p_rules),t.field_location_code) in (pair.a_code,pair.b_code)
      and exists(select 1 from private.field_task_locations j where j.team_id=p_map.team_id and j.event_id=p_map.event_id
        and j.joined_booth_id=pair.id and j.archived_at is null)
  ), booth_base as materialized (
    -- Drive from prev_mapped (estimated >=100 rows) into the unique index event_booths_map_code_key
    -- so un-analyzed newly inserted event_booths never trigger a CTE Nested Loop.
    select b.id,b.team_id,b.event_id,b.cell_key,b.unit_suffix,b.normalized_booth_code as old_code,
      b.info_url,b.info_url_cleared,p.unique_code
    from prev_mapped p
    join public.event_booths b
      on b.team_id=p_map.team_id and b.event_id=p_map.event_id and b.event_map_id=p_map.id
      and b.normalized_booth_code=p.old_code
      and b.cell_key=p.cell_key and b.unit_suffix=p.suffix
  ), request_resolutions as materialized (
    select s.id,s.event_booth_id,s.requested_booth_code,b.old_code,
      coalesce(
        private.demand_booth_code(s.requested_booth_code,p_rules),
        -- A concatenated spelling may have resolved to a real single booth (A0102 -> A-0102).
        -- Retain that physical identity when the replacement changes padding or the separator.
        case when private.demand_booth_code(s.requested_booth_code,p_map.template_snapshot->'rules') is null
          and private.match_map_single_code(p_map.team_id,p_map.event_id,p_map.id,p_map.template_snapshot->'rules',
            s.requested_booth_code)=b.old_code then b.unique_code end
      ) as target_code
    from public.source_requests s
    join booth_base b on b.id=s.event_booth_id
    where s.team_id=p_map.team_id and s.event_id=p_map.event_id
      and s.joined_booth_id is null
  ), request_booth_agg as materialized (
    select r.event_booth_id,
      count(*) as req_count,
      count(c.code) as matched_req_count,
      count(distinct c.code) as distinct_matched_count,
      min(c.code) as single_matched_code,
      count(*) filter(where
        private.demand_booth_code(r.requested_booth_code,p_map.template_snapshot->'rules') is distinct from r.old_code
        and c.code is distinct from j.code) as joined_mismatch_count
    from request_resolutions r
    left join new_units c on c.code=r.target_code
    left join joined_halves j on j.id=r.event_booth_id
    group by r.event_booth_id
  ), old_booths as materialized (
    select b.id,b.old_code,
      j.id is not null or coalesce(ra.req_count,0)>0 or b.info_url is not null or b.info_url_cleared
        or exists(select 1 from private.demand_booth_details d
          where d.team_id=b.team_id and d.event_id=b.event_id and d.event_booth_id=b.id)
        or exists(select 1 from private.demand_booth_customer_notes d
          where d.team_id=b.team_id and d.event_id=b.event_id and d.event_booth_id=b.id) as required,
      case
        when j.id is not null then case when coalesce(ra.joined_mismatch_count,0)=0 then j.code end
        when coalesce(ra.req_count,0)=0 then coalesce(b.unique_code,b.old_code)
        when ra.distinct_matched_count=1 and ra.matched_req_count=ra.req_count then ra.single_matched_code end as proposed_code
    from booth_base b
    left join joined_halves j on j.id=b.id
    left join request_booth_agg ra on ra.event_booth_id=b.id
  ), required as materialized (
    select b.*,count(*) over(partition by b.proposed_code) as proposals
    from old_booths b where b.required
  ), bindings as materialized (
    select r.id,r.proposed_code as code from required r join new_units c on c.code=r.proposed_code
    where r.proposals=1
    union all
    select b.id,b.old_code from old_booths b join new_units c on c.code=b.old_code
    where not b.required and not exists(select 1 from required r where r.proposed_code=b.old_code)
  )
  select jsonb_build_object(
    'blocked',coalesce((select jsonb_agg(blocked.code order by blocked.code) from (
      select r.old_code code from required r where not exists(select 1 from bindings b where b.id=r.id)
      union select code from effective_conflicts
    ) blocked),'[]'::jsonb),
    'matched_count',(select count(*) from required r join bindings b on b.id=r.id),
    'booth_count',jsonb_array_length(p_units),
    'bindings',coalesce((select jsonb_object_agg(b.code,b.id) from bindings b),'{}'::jsonb));
$$;
revoke all on function private.event_map_replacement_plan(public.event_maps,jsonb,jsonb)
  from public,anon,authenticated,service_role;

notify pgrst,'reload schema';
commit;
