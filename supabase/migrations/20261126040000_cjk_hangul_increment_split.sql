-- CJK and Hangul booth codes, consecutive split units, and same-cell task pairs.
begin;

alter table public.event_booths
  drop constraint event_booths_map_cell_suffix_key,
  add constraint event_booths_map_cell_suffix_key unique
    (team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code) deferrable;

create table private.demand_joined_booth_details (
  team_id uuid not null,
  event_id uuid not null,
  joined_booth_id uuid not null,
  event_booth_id uuid not null,
  images jsonb not null default '[]'::jsonb check (jsonb_typeof(images)='array'),
  booth_url text,
  primary key (team_id,event_id,joined_booth_id),
  foreign key (team_id,event_id,joined_booth_id,event_booth_id)
    references private.task_joined_booths(team_id,event_id,id,booth_a_id)
);
alter table private.demand_joined_booth_details enable row level security;
revoke all on private.demand_joined_booth_details from public,anon,authenticated,service_role;

create table private.demand_joined_booth_customer_notes (
  team_id uuid not null, event_id uuid not null, joined_booth_id uuid not null,
  event_booth_id uuid not null, customer_id uuid not null,
  note text not null check (length(note) between 1 and 2000),
  primary key (team_id,event_id,joined_booth_id,customer_id),
  foreign key (team_id,event_id,joined_booth_id,event_booth_id)
    references private.task_joined_booths(team_id,event_id,id,booth_a_id),
  foreign key (team_id,customer_id) references private.demand_customers(team_id,id)
);
alter table private.demand_joined_booth_customer_notes enable row level security;
revoke all on private.demand_joined_booth_customer_notes from public,anon,authenticated,service_role;

create table private.demand_joined_order_note_images (
  team_id uuid not null, event_id uuid not null, joined_booth_id uuid not null,
  event_booth_id uuid not null, customer_id uuid not null,
  images jsonb not null check (jsonb_typeof(images)='array' and jsonb_array_length(images) between 1 and 10),
  primary key (team_id,event_id,joined_booth_id,customer_id),
  foreign key (team_id,event_id,joined_booth_id,event_booth_id)
    references private.task_joined_booths(team_id,event_id,id,booth_a_id),
  foreign key (team_id,customer_id) references private.demand_customers(team_id,id)
);
alter table private.demand_joined_order_note_images enable row level security;
revoke all on private.demand_joined_order_note_images from public,anon,authenticated,service_role;

-- Adjacent extension blocks C through F and I, and G through H, are contiguous.
create function private.map_han_ranges() returns text
language sql immutable parallel safe security invoker set search_path='' as $$
  select U&'\3005\3006\3400-\4DBF\4E00-\9FFF\F900-\FAFF\+020000-\+02A6DF\+02A700-\+02EE5F\+02F800-\+02FA1F\+030000-\+0323AF';
$$;

create function private.map_prefix_pattern() returns text
language sql immutable parallel safe security invoker set search_path='' as $$
  select U&'[A-Za-z\3041-\3096\30A1-\30FA\30FC\AC00-\D7A3\3131-\3163'||private.map_han_ranges()||']+';
$$;

create or replace function private.event_map_prefix(p_prefix text) returns text
language sql immutable strict security invoker set search_path='' as $$
  with alphabet as (
    select private.map_han_ranges() han, U&'\1100-\11FF\3131-\3163\AC00-\D7A3' hangul
  ), runs as (
    select m.part,m.ordinal
    from alphabet cross join lateral regexp_matches(
      translate(p_prefix,
        'ﾡﾢﾣﾤﾥﾦﾧﾨﾩﾪﾫﾬﾭﾮﾯﾰﾱﾲﾳﾴﾵﾶﾷﾸﾹﾺﾻﾼﾽﾾￂￃￄￅￆￇￊￋￌￍￎￏￒￓￔￕￖￗￚￛￜ',
        'ㄱㄲㄳㄴㄵㄶㄷㄸㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅃㅄㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ') collate "C",
      '(['||han||']+)|(['||hangul||']+)|([^'||han||hangul||']+)', 'g'
    ) with ordinality m(part,ordinal)
  ), normalized as (
    select coalesce(string_agg(coalesce(part[1],normalize(part[2],NFC),normalize(part[3],NFKC)),'' order by ordinal),'') value,
      U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF' whitespace
    from runs
  )
  select translate(value,whitespace,'')
  from normalized;
$$;

-- Field labels participate in historical group IDs. Keep Han verbatim and normalize
-- other runs with NFC, then apply the existing field translations for letters, digits and dashes.
create function private.normalize_field_booth_text(p_text text) returns text
language sql immutable strict security invoker set search_path='' as $$
  with runs as (
    select part,ordinal from private.map_han_ranges() han
    cross join lateral regexp_matches(regexp_replace(p_text,'^[[:space:]　]+|[[:space:]　]+$','','g') collate "C",
      '(['||han||']+)|([^'||han||']+)','g')
      with ordinality as m(part,ordinal)
  )
  select translate(coalesce(string_agg(coalesce(part[1],normalize(part[2],NFC)),'' order by ordinal),''),
    '０１２３４５６７８９ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ－‐‑‒–—―−',
    '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz--------')
  from runs;
$$;

create or replace function private.valid_booth_prefix(p_prefix text) returns boolean
language sql immutable strict security invoker set search_path='' as $$
  select p_prefix collate "C" ~ ('^'||private.map_prefix_pattern()||'$');
$$;

create or replace function private.joined_booth_code(p_a_code text,p_a_suffix text,p_b_code text,p_b_suffix text) returns text
language sql immutable strict security invoker set search_path='' as $$
  select case when p_a_suffix='a' and p_b_suffix='b' and left(p_a_code,-1)=left(p_b_code,-1)
    then p_a_code||'b' else p_a_code||'·'||substring(p_b_code from '([0-9]+)$') end;
$$;

revoke all on function private.map_han_ranges(),private.map_prefix_pattern(),private.normalize_field_booth_text(text),private.valid_booth_prefix(text),
  private.joined_booth_code(text,text,text,text) from public,anon,authenticated,service_role;

create or replace function private.derive_event_map_units(p_cells jsonb,p_rules jsonb) returns jsonb
language plpgsql immutable security invoker set search_path = '' as $$
declare
  v_cell jsonb;
  v_geometry jsonb;
  v_number numeric;
  v_width numeric;
  v_split_numbering text := coalesce(p_rules->>'splitNumbering','suffix');
  v_prefix text;
  v_units jsonb;
begin
  if jsonb_typeof(p_rules) is distinct from 'object'
    or jsonb_typeof(p_cells) is distinct from 'array' then
    raise exception 'Invalid map cells or numbering.' using errcode='22023';
  end if;
  if p_rules - array['format','numberWidth','splitNumbering'] <> '{}'::jsonb
    or (p_rules ? 'splitNumbering' and (jsonb_typeof(p_rules->'splitNumbering')<>'string'
      or v_split_numbering not in ('increment','suffix')))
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
    if not private.valid_booth_prefix(v_prefix)
      -- Older map files allowed longer Latin/Kana prefixes up to the booth-code limit.
      or (length(v_prefix)>16 and v_prefix collate "C" !~ '^[A-Za-zぁ-ゖァ-ヺー]+$')
      or v_number not between 0 and 9007199254740991 or v_number<>trunc(v_number) then
      raise exception 'Invalid booth prefix or number.' using errcode='22023';
    end if;
    if v_split_numbering='increment' and v_cell->>'split'='double' and v_number>=9007199254740991 then
      raise exception 'Booth numbers must be safe nonnegative integers.' using errcode='22023';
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
      (value->>'number')::numeric::bigint + case when v_split_numbering='increment' then suffix_index else 0 end as number,value->'geometry' as geometry,
      value->>'splitDirection' as direction,
      case when value->>'split'='single' or v_split_numbering='increment' then '' when suffix_index=0 then 'a' else 'b' end as suffix,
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
  select jsonb_agg(jsonb_build_object('id',cell_id||':'||case when direction is null then 'single'
      when v_split_numbering='increment' then (suffix_index+1)::text else suffix end,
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

-- This pure predicate is called by the authenticated preset CHECK. Only the
-- boolean result is exposed; the private map helpers retain their original ACLs.
create function private.valid_draw_prefix(p_prefix text) returns boolean
language sql immutable strict security definer set search_path='' as $$
  select prefix collate "C" ~ '^[A-Za-zぁ-ゖァ-ヺー]+$'
    or (length(prefix) between 1 and 16 and private.valid_booth_prefix(prefix))
  from private.event_map_prefix(p_prefix) as normalized(prefix);
$$;
revoke all on function private.valid_draw_prefix(text) from public,anon,authenticated,service_role;
grant execute on function private.valid_draw_prefix(text) to authenticated;

create or replace function private.valid_map_draw_preset(p_preset jsonb) returns boolean
language sql immutable security invoker set search_path = '' as $$
  select case when jsonb_typeof(p_preset)='object' and octet_length(p_preset::text)<=1024
    and p_preset - array['prefix','shape','width','height']='{}'::jsonb
    and jsonb_typeof(p_preset->'prefix')='string'
    and length(btrim(p_preset->>'prefix',U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) between 1 and 40
    and jsonb_typeof(p_preset->'shape')='string'
    and p_preset->>'shape' in ('single','vertical','vertical-reversed','horizontal','horizontal-reversed',
      'diagonal','diagonal-reversed','anti-diagonal','anti-diagonal-reversed')
    and jsonb_typeof(p_preset->'width')='number' and jsonb_typeof(p_preset->'height')='number'
  then (p_preset->>'width')::numeric between 0.001 and 1
    and (p_preset->>'height')::numeric between 0.001 and 1
    and private.valid_draw_prefix(p_preset->>'prefix')
  else false end;
$$;

create or replace function private.demand_booth_code(p_value text,p_rules jsonb)
returns text language plpgsql immutable strict security invoker set search_path='' as $$
declare
  v_parts text[] := regexp_match(translate(private.event_map_prefix(p_value),'‐‑‒–—―−﹣－','---------')
    collate "C",'^('||private.map_prefix_pattern()||')(-?)([0-9]+)([a-z]?)$');
  v_digits text;
  v_canonical text;
  v_width integer;
begin
  if v_parts is null or p_rules->>'format' not in ('hyphenated','compact')
    or (p_rules->>'numberWidth') !~ '^[1-8]$'
    or (v_parts[2]='-') is distinct from (p_rules->>'format'='hyphenated') then return null; end if;
  v_width := (p_rules->>'numberWidth')::integer;
  v_digits := coalesce(nullif(ltrim(v_parts[3],'0'),''),'0');
  if length(v_digits)>16 or v_digits::numeric>9007199254740991 then return null; end if;
  v_canonical := lpad(v_digits,greatest(length(v_digits),v_width),'0');
  if v_parts[3] not in (v_digits,v_canonical) then return null; end if;
  return v_parts[1]||v_parts[2]||v_canonical||v_parts[4];
end;
$$;

create or replace function private.ensure_task_joined_booth(p_a public.event_booths,p_b_id uuid) returns uuid
language plpgsql volatile strict security invoker set search_path='' as $$
declare
  v_b public.event_booths%rowtype;
  v_map public.event_maps%rowtype;
  v_id uuid;
  v_ua jsonb;
  v_ub jsonb;
begin
  select * into v_b from public.event_booths b
    where (b.team_id,b.event_id,b.id)=(p_a.team_id,p_a.event_id,p_b_id);
  select * into strict v_map from public.event_maps m
    where (m.team_id,m.event_id,m.id)=(p_a.team_id,p_a.event_id,p_a.event_map_id);
  if v_b.id is null or (v_b.event_map_id,v_b.cell_key) is distinct from (p_a.event_map_id,p_a.cell_key)
    or p_a.id=v_b.id or not private.task_entry_current_booth(p_a,v_map) or not private.task_entry_current_booth(v_b,v_map) then
    raise exception 'Select the two halves of the same booth.' using errcode='22023';
  end if;
  select u into strict v_ua from jsonb_array_elements(v_map.template_snapshot->'units') u
    where (u->>'cellId',u->>'suffix',u->>'code')=(p_a.cell_key,p_a.unit_suffix,p_a.normalized_booth_code);
  select u into strict v_ub from jsonb_array_elements(v_map.template_snapshot->'units') u
    where (u->>'cellId',u->>'suffix',u->>'code')=(v_b.cell_key,v_b.unit_suffix,v_b.normalized_booth_code);
  if (p_a.unit_suffix='a' and v_b.unit_suffix='b' and left(p_a.normalized_booth_code,-1)=left(v_b.normalized_booth_code,-1)
    or p_a.unit_suffix='' and v_b.unit_suffix='' and v_ua->>'prefix'=v_ub->>'prefix'
      and (v_ua->>'number')::bigint+1=(v_ub->>'number')::bigint) is not true then
    raise exception 'Select the two halves of the same booth.' using errcode='22023';
  end if;
  insert into private.task_joined_booths(team_id,event_id,event_map_id,booth_a_id,booth_b_id)
    values(p_a.team_id,p_a.event_id,p_a.event_map_id,p_a.id,v_b.id)
    on conflict (team_id,event_id,booth_a_id) do nothing returning id into v_id;
  if v_id is null then
    select j.id into strict v_id from private.task_joined_booths j
      where (j.team_id,j.event_id,j.event_map_id,j.booth_a_id,j.booth_b_id)=(p_a.team_id,p_a.event_id,p_a.event_map_id,p_a.id,v_b.id);
  end if;
  return v_id;
end;
$$;

-- Patterns with explicit joining syntax do not depend on the destination map.
-- A two-element result denotes a legacy suffix pair; three elements give both numbers.
create function private.explicit_joined_parts(p_normalized text) returns text[]
language sql immutable strict security invoker set search_path='' as $$
  select coalesce(
    regexp_match(p_normalized collate "C",stem||'ab$'),
    regexp_match(p_normalized collate "C",stem||'[+.·・/-]\1-?([0-9]+)$'),
    regexp_match(p_normalized collate "C",stem||'[+.·・/-]([0-9]+)$'),
    regexp_match(p_normalized collate "C",stem||'\1-?([0-9]+)$'))
  from (select '^('||private.map_prefix_pattern()||')-?([0-9]+)' stem) patterns;
$$;

-- Consecutive numbers have equal digit lengths or differ by one at a power of ten.
create function private.increment_digit_splits(p_digits text,p_width integer)
returns table(first_number bigint,second_number bigint,canonical_halves boolean)
language plpgsql immutable strict security invoker set search_path='' as $$
declare
  k integer;
  first_digits text;
  second_digits text;
begin
  if p_digits !~ '^[0-9]{2,32}$' then return; end if;
  for k in length(p_digits)/2..(length(p_digits)+1)/2 loop
    first_digits:=left(p_digits,k);
    second_digits:=substr(p_digits,k+1);
    first_number:=first_digits::bigint;
    second_number:=second_digits::bigint;
    if greatest(first_number,second_number)<=9007199254740991 and abs(first_number-second_number)=1 then
      canonical_halves:=first_digits=lpad(first_number::text,greatest(length(first_number::text),p_width),'0')
        and second_digits=lpad(second_number::text,greatest(length(second_number::text),p_width),'0');
      return next;
    end if;
  end loop;
end;
$$;

-- A compact input such as A0102 may spell a single unit (A-0102, or A-102
-- under two-digit numbering). Preserve the strict import rules for ordinary codes.
create function private.match_map_single_code(p_team uuid,p_event uuid,p_map_id uuid,p_rules jsonb,p_code text)
returns text language plpgsql stable strict security invoker set search_path='' as $$
declare
  v_parts text[];
  v_number text;
  v_sep text;
  v_width integer;
begin
  if coalesce(p_rules->>'format','') not in ('compact','hyphenated')
    or coalesce(p_rules->>'numberWidth','') !~ '^[1-8]$' then return null; end if;
  v_width:=(p_rules->>'numberWidth')::integer;
  v_sep:=case when p_rules->>'format'='hyphenated' then '-' else '' end;
  v_parts:=regexp_match(translate(private.event_map_prefix(p_code),'‐‑‒–—―−﹣－','---------') collate "C",
    '^('||private.map_prefix_pattern()||')-?([0-9]+)$');
  if v_parts is null or (length(v_parts[2])<4 and length(v_parts[2])/2<v_width) then return null; end if;
  v_number:=coalesce(nullif(ltrim(v_parts[2],'0'),''),'0');
  if length(v_number)>16 or v_number::numeric>9007199254740991 then return null; end if;
  if not exists (select 1 from private.increment_digit_splits(v_parts[2],v_width) s
    where s.canonical_halves or (length(v_parts[2])%2=0
      and v_parts[2]=lpad(v_number,greatest(length(v_number),v_width),'0'))) then
    return null;
  end if;
  return (select b.normalized_booth_code from public.event_booths b
    where (b.team_id,b.event_id,b.event_map_id,b.unit_suffix)=(p_team,p_event,p_map_id,'')
      and b.normalized_booth_code in (v_parts[1]||v_sep||v_parts[2],
        v_parts[1]||v_sep||lpad(v_number,greatest(length(v_number),v_width),'0'))
    order by (b.normalized_booth_code=v_parts[1]||v_sep||v_parts[2]) desc limit 1);
end;
$$;

create or replace function private.match_map_joined_booth(p_team uuid,p_event uuid,p_map_id uuid,p_rules jsonb,p_code text)
returns table(booth_a_id uuid,booth_b_id uuid,joined_code text)
language plpgsql stable strict security invoker set search_path='' as $$
declare
  v_single text;
  v_normalized text;
  v_parts text[];
  v_width integer;
  v_stem text;
  v_first text;
  v_second text;
  n1 bigint;
  n2 bigint;
  v_a_code text;
  v_b_code text;
  v_a_suffix text:='';
  v_b_suffix text:='';
begin
  if coalesce(p_rules->>'format','') not in ('compact','hyphenated')
    or coalesce(p_rules->>'numberWidth','') !~ '^[1-8]$' then return; end if;
  v_single:=coalesce(private.demand_booth_code(p_code,p_rules),
    private.match_map_single_code(p_team,p_event,p_map_id,p_rules,p_code));
  if v_single is not null and exists(select 1 from public.event_booths b
    where (b.team_id,b.event_id,b.event_map_id,b.normalized_booth_code)=(p_team,p_event,p_map_id,v_single)) then return; end if;
  v_width:=(p_rules->>'numberWidth')::integer;
  v_normalized:=translate(private.event_map_prefix(p_code),'‐‑‒–—―−﹣－','---------');
  v_parts:=private.explicit_joined_parts(v_normalized);
  if v_parts is null then
    v_parts:=regexp_match(v_normalized collate "C",'^('||private.map_prefix_pattern()||')-?([0-9]+)$');
    if v_parts is null then return; end if;
    select array[v_parts[1],min(s.first_number)::text,min(s.second_number)::text] into v_parts
    from private.increment_digit_splits(v_parts[2],v_width) s where s.canonical_halves having count(*)=1;
    if not found then return; end if;
  end if;
  v_stem:=v_parts[1]||case when p_rules->>'format'='hyphenated' then '-' else '' end;
  v_first:=coalesce(nullif(ltrim(v_parts[2],'0'),''),'0');
  if length(v_first)>16 then return; end if;
  n1:=v_first::bigint;
  if n1>9007199254740991 then return; end if;
  if cardinality(v_parts)=2 then
    v_a_suffix:='a';
    v_b_suffix:='b';
    v_a_code:=v_stem||lpad(v_first,greatest(length(v_first),v_width),'0')||'a';
    v_b_code:=left(v_a_code,-1)||'b';
  else
    v_second:=coalesce(nullif(ltrim(v_parts[3],'0'),''),'0');
    if length(v_second)>16 then return; end if;
    n2:=v_second::bigint;
    if n2>9007199254740991 or abs(n2-n1)<>1 then return; end if;
    v_first:=least(n1,n2)::text;
    v_second:=greatest(n1,n2)::text;
    v_a_code:=v_stem||lpad(v_first,greatest(length(v_first),v_width),'0');
    v_b_code:=v_stem||lpad(v_second,greatest(length(v_second),v_width),'0');
  end if;
  return query
    select a.id,b.id,private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix)
    from public.event_maps m
    join public.event_booths a on (a.team_id,a.event_id,a.event_map_id)=(m.team_id,m.event_id,m.id)
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id,b.cell_key)=(a.team_id,a.event_id,a.event_map_id,a.cell_key)
    where (m.team_id,m.event_id,m.id)=(p_team,p_event,p_map_id) and a.id<>b.id
      and (a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix)=(v_a_code,v_a_suffix,v_b_code,v_b_suffix)
      and private.task_entry_current_booth(a,m) and private.task_entry_current_booth(b,m);
end;
$$;

revoke all on function private.increment_digit_splits(text,integer),private.explicit_joined_parts(text),private.match_map_single_code(uuid,uuid,uuid,jsonb,text),
  private.match_map_joined_booth(uuid,uuid,uuid,jsonb,text) from public,anon,authenticated,service_role;

create or replace function private.is_joined_booth_label(p_code text) returns boolean
language sql immutable strict security invoker set search_path='' as $$
  select case when cardinality(parts)=2 then true
    when cardinality(parts)=3 and greatest(length(parts[2]),length(parts[3]))<=80
      then abs(parts[2]::numeric-parts[3]::numeric)=1
    else false end
  from private.explicit_joined_parts(translate(private.event_map_prefix(p_code),'‐‑‒–—―−﹣－','---------')) parts;
$$;

create or replace function private.resolve_task_joined_booth(p_team uuid,p_event uuid,p_day date,p_hall uuid,p_code text) returns uuid
language plpgsql volatile security invoker set search_path='' as $$
declare
  v_map public.event_maps%rowtype;
  v_a public.event_booths%rowtype;
  v_match record;
begin
  select * into v_map from public.event_maps m
    where (m.team_id,m.event_id,m.hall_id)=(p_team,p_event,p_hall) and m.event_day is not distinct from p_day;
  select * into v_match from private.match_map_joined_booth(p_team,p_event,v_map.id,v_map.template_snapshot->'rules',p_code);
  if not found then
    raise exception 'The destination map does not contain both booth halves.' using errcode='22023';
  end if;
  select * into strict v_a from public.event_booths a where (a.team_id,a.event_id,a.id)=(p_team,p_event,v_match.booth_a_id);
  return private.ensure_task_joined_booth(v_a,v_match.booth_b_id);
end;
$$;

create or replace view private.field_task_locations as
select t.team_id,t.event_id,t.id task_id,t.source_request_id,t.archived_at,
  coalesce(t.field_location_day,original_map.event_day) event_day,
  coalesce(t.field_location_hall_id,original_map.hall_id) hall_id,
  case when j.id is not null then j.booth_a_id when t.field_location_code is null then original.id else matched.id end mapped_booth_id,
  case when t.field_location_code is null then original_map.id else target_map.id end map_id,
  original.id source_booth_id,
  case when j.id is not null then j.id when t.field_location_code is null then original.id else coalesce(matched.id,
    md5(concat_ws('/',t.team_id,t.event_id,coalesce(t.field_location_day,original_map.event_day),
      coalesce(t.field_location_hall_id,original_map.hall_id),t.field_location_code))::uuid) end booth_group_id,
  coalesce(private.joined_booth_code(joined_a.normalized_booth_code,joined_a.unit_suffix,
    joined_b.normalized_booth_code,joined_b.unit_suffix),matched.normalized_booth_code,t.field_location_code,original.normalized_booth_code) booth_code,
  j.id joined_booth_id,
  case when j.id is not null then array[j.booth_a_id,j.booth_b_id] end joined_booth_ids,
  case when j.id is not null then array[joined_a.normalized_booth_code,joined_b.normalized_booth_code] end joined_booth_codes
from public.booth_tasks t
join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
join public.event_booths original on (original.team_id,original.event_id,original.id)=(t.team_id,t.event_id,t.event_booth_id)
join public.event_maps original_map on (original_map.team_id,original_map.event_id,original_map.id)=(original.team_id,original.event_id,original.event_map_id)
left join public.event_maps target_map on t.field_location_code is not null
  and (target_map.team_id,target_map.event_id,target_map.hall_id)=(t.team_id,t.event_id,coalesce(t.field_location_hall_id,original_map.hall_id))
  and target_map.event_day is not distinct from coalesce(t.field_location_day,original_map.event_day)
left join public.event_booths matched on (matched.team_id,matched.event_id,matched.event_map_id)=(t.team_id,t.event_id,target_map.id)
  and matched.normalized_booth_code=coalesce(private.demand_booth_code(t.field_location_code,target_map.template_snapshot->'rules'),t.field_location_code)
left join private.task_joined_booths j on (j.team_id,j.event_id,j.id,j.event_map_id)=(t.team_id,t.event_id,
  case when t.field_location_code is null then r.joined_booth_id else t.field_joined_booth_id end,
  case when t.field_location_code is null then original_map.id else target_map.id end)
left join public.event_booths joined_a on (joined_a.team_id,joined_a.event_id,joined_a.id)=(j.team_id,j.event_id,j.booth_a_id)
left join public.event_booths joined_b on (joined_b.team_id,joined_b.event_id,joined_b.id)=(j.team_id,j.event_id,j.booth_b_id);

create or replace function private.activity_booth_catalog_images(
  p_team uuid,p_event uuid,p_booth uuid,p_joined uuid,p_booth_paths jsonb
) returns jsonb
language sql stable security invoker set search_path='' as $$
  with candidates as (
    select image,1 as source,'' as owner,position
    from jsonb_array_elements(private.field_demand_image_projection('[]'::jsonb,coalesce(p_booth_paths,'[]'::jsonb)))
      with ordinality as i(image,position)
    union all
    select image,2,'',position from private.demand_booth_details d
    cross join lateral jsonb_array_elements(d.images) with ordinality as i(image,position)
    where (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,p_booth) and p_joined is null
    union all
    select image,2,'',position from private.demand_joined_booth_details d
    cross join lateral jsonb_array_elements(d.images) with ordinality as i(image,position)
    where (d.team_id,d.event_id,d.joined_booth_id,d.event_booth_id)=(p_team,p_event,p_joined,p_booth)
    union all
    select image,3,t.id::text,position from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    cross join lateral jsonb_array_elements(private.field_demand_image_projection(r.request_images,t.field_request_images))
      with ordinality as i(image,position)
    where (t.team_id,t.event_id,t.event_booth_id)=(p_team,p_event,p_booth)
      and r.customer_demand_id is null and r.joined_booth_id is not distinct from p_joined
  ), distinct_images as (
    select distinct on (ref) image,source,owner,position
    from candidates c cross join lateral (select coalesce(c.image->>'path',c.image->>'url') as ref) image_ref
    where ref is not null and not exists(
      select 1 from private.activity_booth_catalog_exclusions e
      where (e.team_id,e.event_id,e.event_booth_id)=(p_team,p_event,p_booth)
        and e.joined_booth_id is not distinct from p_joined and e.image_refs ? ref)
    order by ref,source,owner,position
  )
  select coalesce(jsonb_agg(image order by source,owner,position),'[]'::jsonb) from distinct_images;
$$;

-- The order-note wrapper adds attachments to this permission-filtered task projection.
create or replace function private.list_demand_tasks_before_order_notes(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language plpgsql stable security definer set search_path='' as $$
declare v_user uuid := private.member_actor();
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return query
    select jsonb_build_object(
      'taskId',t.id,'taskVersion',t.version::text,'requestId',r.id,'eventBoothId',l.booth_group_id,'eventMapId',coalesce(l.map_id::text,''),
      'boothIsMapped',l.mapped_booth_id is not null,'eventDay',l.event_day,'venueName',v.name,'hallName',h.name,
      'boothCode',l.booth_code,'boothName',circle.booth_name,'sourceSystem',coalesce(c.source_system,r.source_system),'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(c.display_name,'未指定客户'),'itemName',effective.item_name,'quantityRequested',effective.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',effective.max_unit_price_minor,'priority',effective.priority,'note',effective.note,
      'requestImage',case when r.customer_demand_id is not null then private.task_product_images(t,r)
        when private.can_operate_event_day(l.team_id,l.event_id,v_user,private.event_booth_day(l.team_id,l.event_id,l.source_booth_id))
        then private.field_demand_image_projection(r.request_images,t.field_request_images) else '[]'::jsonb end,
      'productImages',private.task_product_images(t,r),
      'catalogImages',private.activity_booth_catalog_images(l.team_id,l.event_id,l.mapped_booth_id,l.joined_booth_id,
        case when l.joined_booth_id is not null then joined_note.image_paths else booth_note.image_paths end),
      'boothPhoto',null,
      'boothCustomerNote',coalesce(jn.note,n.note),'boothImage',case when private.can_operate_event_day(l.team_id,l.event_id,v_user,
        private.event_booth_day(l.team_id,l.event_id,l.source_booth_id)) then coalesce(jd.images,d.images,'[]'::jsonb) else '[]'::jsonb end,
      'boothURL',coalesce(jd.booth_url,d.booth_url),
      'assignedTo',null,'executionStatus',t.execution_status,'resultStatus',t.result_status)
      || case when r.customer_demand_id is not null then jsonb_build_object('customerDemandId',r.customer_demand_id) else '{}'::jsonb end
      || case when effective.has_reference_price then jsonb_build_object('referenceUnitPriceMinor',effective.reference_unit_price_minor)
        else '{}'::jsonb end
      || case when l.joined_booth_id is not null then jsonb_build_object(
        'joinedBoothIds',l.joined_booth_ids,'joinedBoothCodes',l.joined_booth_codes)
        || case when joined_note.version is not null then jsonb_build_object('boothTaskNote',private.joined_booth_note(joined_note))
          else '{}'::jsonb end
        when booth_note.version is not null then jsonb_build_object('boothTaskNote',private.task_entry_booth_note(booth_note))
        else '{}'::jsonb end
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
    join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join public.halls h on (h.team_id,h.id)=(l.team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on r.joined_booth_id is null
      and (d.team_id,d.event_id,d.event_booth_id)=(r.team_id,r.event_id,r.event_booth_id)
    left join private.demand_joined_booth_details jd on (jd.team_id,jd.event_id,jd.joined_booth_id)
      =(r.team_id,r.event_id,r.joined_booth_id)
    left join private.demand_booth_customer_notes n on r.joined_booth_id is null
      and (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(r.team_id,r.event_id,r.event_booth_id,r.customer_id)
    left join private.demand_joined_booth_customer_notes jn on (jn.team_id,jn.event_id,jn.joined_booth_id,jn.customer_id)
      =(r.team_id,r.event_id,r.joined_booth_id,r.customer_id)
    left join private.activity_booth_circles circle
      on (circle.team_id,circle.event_id,circle.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
      and circle.joined_booth_id is not distinct from l.joined_booth_id
    left join private.task_joined_booths joined_note on (joined_note.team_id,joined_note.event_id,joined_note.id)
      =(l.team_id,l.event_id,l.joined_booth_id)
    left join private.booth_task_notes booth_note on (booth_note.team_id,booth_note.event_id,booth_note.event_booth_id)
      =(l.team_id,l.event_id,l.mapped_booth_id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
      and l.archived_at is null
      and private.can_operate_event_day(t.team_id,t.event_id,v_user,l.event_day)
    order by t.id limit 100;
end;
$$;

create or replace function private.task_entry_catalog(p_team_id uuid,p_event_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_can_manage boolean;
  v_team_member boolean;
  v_days jsonb;
  v_halls jsonb;
  v_customers jsonb;
  v_can_add boolean;
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor)
    and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  v_can_manage:=private.can_manage_event(p_team_id,p_event_id);
  v_team_member:=exists(select 1 from public.team_members member
    where (member.team_id,member.user_id)=(p_team_id,v_actor) and member.membership_kind='member' and member.status='active');
  select coalesce(jsonb_agg(d.day order by d.day),'[]'::jsonb) into v_days
  from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
    and private.can_operate_event_day(p_team_id,p_event_id,v_actor,d.day);
  if v_days='[]'::jsonb and private.can_operate_event_day(p_team_id,p_event_id,v_actor,null)
    and not exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)) then
    v_days:='[null]'::jsonb;
  end if;
  with locations as (
    select c.event_day,c.hall_id from private.event_map_halls c where (c.team_id,c.event_id)=(p_team_id,p_event_id)
    union
    select m.event_day,m.hall_id from public.event_maps m where (m.team_id,m.event_id)=(p_team_id,p_event_id)
  ), booth_usage as materialized (
    select l.booth_group_id from private.field_task_locations l
    where (l.team_id,l.event_id)=(p_team_id,p_event_id) and l.archived_at is null
    group by l.booth_group_id
  ), halls as (
    select l.event_day,h.id,h.name,v.id venue_id,v.name venue_name,m.id map_id,m.template_snapshot
    from locations l
    join public.halls h on (h.team_id,h.id)=(p_team_id,l.hall_id)
    join public.venues v on (v.team_id,v.id)=(p_team_id,h.venue_id)
    left join public.event_maps m on (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,h.id)
      and m.event_day is not distinct from l.event_day
    where h.archived_at is null and v.archived_at is null
      and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'day',h.event_day,'name',h.name,
    'venueId',h.venue_id,'venueName',h.venue_name,'mapId',h.map_id,'numbering',h.template_snapshot->'rules',
    'canAdd',v_can_manage and booths.items is not null and private.task_entry_day_open(p_team_id,p_event_id,h.event_day),
    'booths',coalesce(booths.items,'[]'::jsonb)) order by h.event_day,h.venue_name,h.name,h.id),'[]'::jsonb),
    v_can_manage and coalesce(bool_or(booths.items is not null and private.task_entry_day_open(p_team_id,p_event_id,h.event_day)),false)
  into v_halls,v_can_add
  from halls h
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',b.id,'code',b.normalized_booth_code,
      'prefix',u.value->>'prefix','number',u.value->'number','suffix',b.unit_suffix,'cellId',b.cell_key,
      'hasIndependentTasks',independent.booth_group_id is not null,'boothName',circle.booth_name,'boothURL',details.booth_url,
      'catalogImages',private.activity_booth_catalog_images(b.team_id,b.event_id,b.id,null,n.image_paths))
      || case when n.version is not null then jsonb_build_object('note',private.task_entry_booth_note(n)) else '{}'::jsonb end
      || case when j.id is not null then jsonb_build_object('joinedBooth',jsonb_build_object(
        'id',j.id,'code',private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,other_half.normalized_booth_code,other_half.unit_suffix),'boothIds',jsonb_build_array(a.id,other_half.id),
        'boothCodes',jsonb_build_array(a.normalized_booth_code,other_half.normalized_booth_code),
        'hasTasks',combined.booth_group_id is not null,'boothName',joined_circle.booth_name,'boothURL',joined_details.booth_url,
        'catalogImages',private.activity_booth_catalog_images(j.team_id,j.event_id,j.booth_a_id,j.id,j.image_paths))
        || case when j.version is not null then jsonb_build_object('note',private.joined_booth_note(j)) else '{}'::jsonb end)
        else '{}'::jsonb end
      order by u.value->>'prefix',(u.value->>'number')::bigint,b.unit_suffix,b.id) items
    from jsonb_array_elements(h.template_snapshot->'units') u(value)
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,h.map_id)
      and (b.cell_key,b.unit_suffix,b.normalized_booth_code)=(u.value->>'cellId',u.value->>'suffix',u.value->>'code')
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join private.demand_booth_details details on (details.team_id,details.event_id,details.event_booth_id)
      =(b.team_id,b.event_id,b.id)
    left join private.activity_booth_circles circle on (circle.team_id,circle.event_id,circle.event_booth_id)
      =(b.team_id,b.event_id,b.id) and circle.joined_booth_id is null
    left join booth_usage independent on independent.booth_group_id=b.id
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id)=(b.team_id,b.event_id,b.event_map_id)
      and (j.booth_a_id=b.id or j.booth_b_id=b.id)
    left join public.event_booths a on (a.team_id,a.event_id,a.id)=(j.team_id,j.event_id,j.booth_a_id)
    left join public.event_booths other_half on (other_half.team_id,other_half.event_id,other_half.id)=(j.team_id,j.event_id,j.booth_b_id)
    left join private.demand_joined_booth_details joined_details on (joined_details.team_id,joined_details.event_id,joined_details.joined_booth_id)
      =(j.team_id,j.event_id,j.id)
    left join private.activity_booth_circles joined_circle
      on (joined_circle.team_id,joined_circle.event_id,joined_circle.event_booth_id,joined_circle.joined_booth_id)
      =(j.team_id,j.event_id,j.booth_a_id,j.id)
    left join booth_usage combined on combined.booth_group_id=j.id
  ) booths on true;
  select coalesce(jsonb_agg(c.name order by c.name),'[]'::jsonb) into v_customers from (
    select distinct private.task_entry_customer_name(c.display_name) name from private.demand_customers c
    where c.team_id=p_team_id and (v_team_member and v_can_manage or exists(
      select 1 from private.task_booth_effective_requests r join private.field_task_locations l
        on (l.team_id,l.event_id,l.source_request_id)=(r.team_id,r.event_id,r.id)
      where (r.team_id,r.event_id,r.customer_id)=(p_team_id,p_event_id,c.id) and l.archived_at is null
        and private.can_operate_event_day(p_team_id,p_event_id,v_actor,l.event_day)))
  ) c where c.name<>'';
  return jsonb_build_object('days',v_days,'halls',v_halls,'customers',v_customers,'canAdd',v_can_add);
end;
$$;

create or replace function private.field_location_booth(p_team_id uuid,p_event_id uuid,p_map_id uuid,p_booth_id uuid)
returns table(booth_id uuid,booth_number text,anchor_booth_id uuid)
language sql stable security invoker set search_path='' as $$
  select j.id,private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix),a.id
  from private.task_joined_booths j
  join public.event_booths a on (a.team_id,a.event_id,a.id)=(j.team_id,j.event_id,j.booth_a_id)
  join public.event_booths b on (b.team_id,b.event_id,b.id)=(j.team_id,j.event_id,j.booth_b_id)
  where (j.team_id,j.event_id,j.event_map_id)=(p_team_id,p_event_id,p_map_id)
    and p_booth_id in (j.id,j.booth_a_id,j.booth_b_id)
  union all
  select b.id,b.normalized_booth_code,b.id from public.event_booths b
  where (b.team_id,b.event_id,b.event_map_id,b.id)=(p_team_id,p_event_id,p_map_id,p_booth_id)
    and not exists(select 1 from private.task_joined_booths j
      where (j.team_id,j.event_id,j.event_map_id)=(b.team_id,b.event_id,b.event_map_id) and b.id in (j.booth_a_id,j.booth_b_id));
$$;

create or replace function private.list_field_chat_booths(p_team_id uuid,p_event_id uuid,p_after uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid:=private.member_actor();
  v_full_access boolean:=private.has_full_event_access(p_team_id,p_event_id,v_actor);
  v_page_size constant integer:=1000;
  v_result jsonb;
begin
  if not v_full_access and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;

  -- Restrict maps first so the cursor and neighboring rows cannot expose other dates.
  with maps as materialized (
    select m.id,m.event_day,h.id hall_id,h.name hall_name
    from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    where (m.team_id,m.event_id)=(p_team_id,p_event_id)
      and (v_full_access or private.can_operate_event_day(p_team_id,p_event_id,v_actor,m.event_day))
  ), page as materialized (
    select b.id,b.normalized_booth_code code,m.id map_id,m.event_day,m.hall_id,m.hall_name,j.id joined_id,
      other.normalized_booth_code other_code,b.unit_suffix a_suffix,other.unit_suffix other_suffix
    from maps m
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,m.id)
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id,j.booth_a_id)=(p_team_id,p_event_id,m.id,b.id)
    left join public.event_booths other on (other.team_id,other.event_id,other.event_map_id,other.id)=(p_team_id,p_event_id,m.id,j.booth_b_id)
    where (p_after is null or b.id>p_after) and not exists (
      select 1 from private.task_joined_booths pair
      where (pair.team_id,pair.event_id,pair.event_map_id,pair.booth_b_id)=(p_team_id,p_event_id,m.id,b.id))
    order by b.id limit v_page_size+1
  ), batch as materialized (
    select * from page order by id limit v_page_size
  )
  select jsonb_build_object(
    'booths',coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'code',case when batch.other_code is null then batch.code else
          private.joined_booth_code(batch.code,batch.a_suffix,batch.other_code,batch.other_suffix) end,
        'mapId',batch.map_id,'hallId',batch.hall_id,'hallName',batch.hall_name,'name',c.booth_name,
        'boothId',coalesce(batch.joined_id,batch.id),
        'aliases',case when batch.other_code is not null then jsonb_build_array(batch.code,batch.other_code) end
      ))||jsonb_build_object('eventDay',batch.event_day) order by batch.id)
      from batch left join private.activity_booth_circles c
        on (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,batch.id)
        and c.joined_booth_id is not distinct from batch.joined_id),'[]'::jsonb),
    'next',case when (select count(*) from page)>v_page_size then (select id from batch order by id desc limit 1) end
  ) into v_result;
  return v_result;
end;
$$;

create or replace function private.field_task_location_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_type text := p_command->>'type';
  v_command_type text;
  v_hash text;
  v_previous public.operation_receipts%rowtype;
  v_event public.events%rowtype;
  v_task public.booth_tasks%rowtype;
  v_before private.field_task_locations%rowtype;
  v_after private.field_task_locations%rowtype;
  v_target_day date;
  v_target_hall uuid;
  v_target_code text;
  v_mapped_code text;
  v_storage_code text;
  v_long_input boolean:=false;
  v_explicit_day date;
  v_explicit_hall uuid;
  v_explicit_code text;
  v_target_joined_id uuid;
  v_explicit_booth public.event_booths%rowtype;
  v_explicit_joined_code text;
  v_canonical_joined text;
  v_second_booth public.event_booths%rowtype;
  v_target_map public.event_maps%rowtype;
  v_match record;
  v_item jsonb;
  v_product jsonb:=p_command->'product';
  v_item_name text;
  v_booth_name text;
  v_expected_booth_name text;
  v_changed_booth_name boolean;
  v_request public.source_requests%rowtype;
  v_original_images jsonb;
  v_product_images boolean;
  v_current_images jsonb;
  v_images jsonb;
  v_image text;
  v_path text[];
  v_changes jsonb := '[]'::jsonb;
  v_change jsonb;
  v_revision bigint;
  v_response jsonb;
  v_count integer;
  v_reminder_change text;
  v_reminder_due timestamptz;
  v_reminder_fits boolean;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object'
    or v_type is null or v_type not in ('relocate','remove','images','edit')
    or jsonb_typeof(p_command->'items') is distinct from 'array' or octet_length(p_command::text)>32768 then
    raise exception 'Invalid task correction.' using errcode='22023';
  end if;
  v_count := jsonb_array_length(p_command->'items');
  if v_count not between 1 and 100 or (select count(distinct item->>'taskId') from jsonb_array_elements(p_command->'items') item)<>v_count
    or (p_command ?& array['requestImages','productImages'])
    or (v_type<>'edit' and p_command ?| array['product','targetJoinedBoothId','boothName','expectedBoothName'])
    or (v_type='edit' and (v_count<>1
      or (p_command-array['type','items','product','productImages','targetDay','boothCode','targetBoothId',
        'targetJoinedBoothId','boothName','expectedBoothName'])<>'{}'::jsonb
      or not (p_command ?| array['product','productImages','targetDay','boothCode','targetBoothId','boothName'])
      or (p_command ? 'targetJoinedBoothId' and not (p_command ? 'targetBoothId'))
      or (p_command ? 'boothName')<>(p_command ? 'expectedBoothName')))
    or (v_type='remove' and p_command ?| array['targetDay','boothCode','targetBoothId','requestImages','productImages'])
    or (v_type='images' and (not (p_command ?| array['requestImages','productImages']) or p_command ?| array['targetDay','boothCode','targetBoothId']))
    or (v_type='relocate' and not (p_command ?| array['targetDay','boothCode','targetBoothId','requestImages','productImages'])) then
    raise exception 'Choose tasks and specify a valid correction.' using errcode='22023';
  end if;
  if v_type='edit' then
    if (p_command ? 'product' and (jsonb_typeof(v_product) is distinct from 'object' or v_product='{}'::jsonb
        or (v_product-array['itemName','quantityRequested','referenceUnitPriceMinor','maxUnitPriceMinor'])<>'{}'::jsonb))
      or (p_command ? 'targetBoothId' and jsonb_typeof(p_command->'targetBoothId') is distinct from 'string')
      or (p_command ? 'targetJoinedBoothId' and jsonb_typeof(p_command->'targetJoinedBoothId') is distinct from 'string') then
      raise exception 'Choose a map booth or provide valid product fields.' using errcode='22023';
    end if;
    if p_command ? 'boothName' then
      v_booth_name:=private.demand_text(p_command->'boothName',1,200,'booth circle name');
      if private.task_entry_customer_name(v_booth_name)='' then
        raise exception 'Enter a booth circle name.' using errcode='22023';
      end if;
      if p_command->'expectedBoothName'<>'null'::jsonb then
        v_expected_booth_name:=private.demand_text(p_command->'expectedBoothName',1,200,'expected booth circle name');
      end if;
    end if;
  end if;
  if p_command ? 'targetDay' then
    if jsonb_typeof(p_command->'targetDay') not in ('string','null')
      or (p_command->>'targetDay' is not null and p_command->>'targetDay' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Choose an activity day.' using errcode='22023';
    end if;
    v_explicit_day := (p_command->>'targetDay')::date;
  end if;
  if p_command ? 'boothCode' then
    -- A canonical pair can include an 80-character anchor, a separator and up to 16 digits.
    v_explicit_code := private.normalize_field_booth_text(private.demand_text(p_command->'boothCode',1,97,'booth code'));
    v_long_input := length(p_command->>'boothCode')>80;
    if v_explicit_code='' or v_explicit_code ~ '[[:cntrl:]]' then
      raise exception 'Enter a booth code.' using errcode='22023';
    end if;
  end if;
  if p_command ?| array['requestImages','productImages'] then
    v_images := coalesce(p_command->'productImages',p_command->'requestImages');
    if v_count<>1 or jsonb_typeof(v_images) is distinct from 'array' then
      raise exception 'Edit images for one task at a time.' using errcode='22023';
    end if;
    if jsonb_array_length(v_images)>10 or exists (select 1 from jsonb_array_elements(v_images) i where jsonb_typeof(i)<>'string')
      or (select count(distinct value) from jsonb_array_elements_text(v_images))<>jsonb_array_length(v_images) then
      raise exception 'Up to ten distinct task images are supported.' using errcode='22023';
    end if;
  end if;
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor) and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor) and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;

  if v_type='edit' and not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'An activity manager is required.' using errcode='42501';
  end if;

  v_command_type := 'field_task_'||v_type;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_previous from public.operation_receipts r where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_previous.actor_id,v_previous.command_type,v_previous.payload_hash) is distinct from (v_actor,v_command_type,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_previous.response;
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);
  if v_event.status in ('closed','archived') or exists(select 1 from public.settlement_versions s where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized') then
    raise exception 'The activity has already closed or settled.' using errcode='23514';
  end if;
  if p_command ? 'targetDay' then
    if (v_explicit_day is not null and not exists(select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,v_explicit_day)))
      or (v_explicit_day is null and exists(select 1 from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id))) then
      raise exception 'Choose an existing activity day.' using errcode='22023';
    end if;
  end if;
  if p_command ? 'targetBoothId' then
    v_explicit_joined_code:=case when p_command ? 'targetJoinedBoothId' then v_explicit_code end;
    select m.event_day,m.hall_id,b.normalized_booth_code into v_explicit_day,v_explicit_hall,v_explicit_code
    from public.event_booths b join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'targetBoothId')::uuid)
      and (not (p_command ? 'targetDay') or m.event_day is not distinct from v_explicit_day)
      and (v_type<>'edit' or private.task_entry_current_booth(b,m))
      and (not (p_command ? 'boothCode') or p_command ? 'targetJoinedBoothId'
        or b.normalized_booth_code=coalesce(private.demand_booth_code(v_explicit_code,m.template_snapshot->'rules'),
          private.match_map_single_code(p_team_id,p_event_id,m.id,m.template_snapshot->'rules',v_explicit_code),v_explicit_code));
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_explicit_day) then
      raise exception 'The selected map booth is unavailable.' using errcode='42501';
    end if;
    if p_command ? 'targetJoinedBoothId' then
      select b.* into strict v_explicit_booth from public.event_booths b
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(p_command->>'targetBoothId')::uuid);
      select b.* into v_second_booth from public.event_booths b
        where (b.team_id,b.event_id,b.event_map_id,b.id)=(p_team_id,p_event_id,v_explicit_booth.event_map_id,(p_command->>'targetJoinedBoothId')::uuid);
      select * into strict v_target_map from public.event_maps m
        where (m.team_id,m.event_id,m.id)=(p_team_id,p_event_id,v_explicit_booth.event_map_id);
      v_canonical_joined:=private.joined_booth_code(v_explicit_booth.normalized_booth_code,v_explicit_booth.unit_suffix,
        v_second_booth.normalized_booth_code,v_second_booth.unit_suffix);
      if v_second_booth.id is null or (v_explicit_joined_code is not null
        and v_explicit_joined_code is distinct from v_canonical_joined and not exists (
          select 1 from private.match_map_joined_booth(p_team_id,p_event_id,v_target_map.id,v_target_map.template_snapshot->'rules',v_explicit_joined_code) m
          where (m.booth_a_id,m.booth_b_id)=(v_explicit_booth.id,v_second_booth.id))) then
        raise exception 'Select the two halves of the same booth.' using errcode='22023';
      end if;
      v_explicit_code:=v_canonical_joined;
    end if;
  end if;

  for v_item in select value from jsonb_array_elements(p_command->'items') order by value->>'taskId' loop
    if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_item->'taskId') is distinct from 'string'
      or jsonb_typeof(v_item->'version') is distinct from 'string' or coalesce(v_item->>'version','') !~ '^[1-9][0-9]{0,18}$' then
      raise exception 'A task and its current version are required.' using errcode='22023';
    end if;
    select * into v_task from public.booth_tasks t where (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(v_item->>'taskId')::uuid);
    select * into v_before from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task.id);
    if not found or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_before.event_day) then
      raise exception 'The activity task is unavailable.' using errcode='42501';
    end if;
    if v_task.archived_at is not null or v_task.version::text is distinct from v_item->>'version' then
      raise exception 'The task changed. Refresh before retrying.' using errcode='40001';
    end if;
    v_target_day := v_before.event_day;
    v_target_hall := v_before.hall_id;
    v_target_code := v_before.booth_code;
    if p_command ?| array['targetDay','targetBoothId'] then v_target_day := v_explicit_day; end if;
    if p_command ? 'targetBoothId' then v_target_hall := v_explicit_hall; end if;
    if p_command ?| array['boothCode','targetBoothId'] then v_target_code := v_explicit_code; end if;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_target_day) then
      raise exception 'The destination activity day is unavailable.' using errcode='42501';
    end if;
    if v_type='edit' and (not private.task_entry_day_open(p_team_id,p_event_id,v_before.event_day)
      or not private.task_entry_day_open(p_team_id,p_event_id,v_target_day)) then
      raise exception 'This activity day no longer accepts task edits.' using errcode='23514';
    end if;
    v_target_joined_id:=v_task.field_joined_booth_id;
    if p_command ?| array['targetDay','boothCode','targetBoothId'] then
      v_target_joined_id:=null;
      if p_command ? 'targetJoinedBoothId' then
        v_target_joined_id:=private.ensure_task_joined_booth(v_explicit_booth,(p_command->>'targetJoinedBoothId')::uuid);
      elsif not (p_command ? 'targetBoothId') and (p_command ? 'boothCode' or v_before.joined_booth_id is not null) then
        select m.* into v_target_map from public.event_maps m
          where (m.team_id,m.event_id,m.hall_id)=(p_team_id,p_event_id,v_target_hall)
            and m.event_day is not distinct from v_target_day;
        if not (p_command ? 'boothCode') or private.is_joined_booth_label(v_target_code) then
          v_target_joined_id:=private.resolve_task_joined_booth(p_team_id,p_event_id,v_target_day,v_target_hall,v_target_code);
          select resolved.booth_number into strict v_target_code
            from private.field_location_booth(p_team_id,p_event_id,v_target_map.id,v_target_joined_id) resolved;
        elsif v_target_map.id is not null then
          select * into v_match from private.match_map_joined_booth(p_team_id,p_event_id,v_target_map.id,v_target_map.template_snapshot->'rules',v_target_code);
          if found then
            select * into strict v_explicit_booth from public.event_booths b
              where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_match.booth_a_id);
            v_target_joined_id:=private.ensure_task_joined_booth(v_explicit_booth,v_match.booth_b_id);
            v_target_code:=v_match.joined_code;
          else
            select b.normalized_booth_code into v_mapped_code from public.event_booths b
              where (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,v_target_map.id)
                and b.normalized_booth_code=coalesce(private.demand_booth_code(v_target_code,v_target_map.template_snapshot->'rules'),
                  private.match_map_single_code(p_team_id,p_event_id,v_target_map.id,v_target_map.template_snapshot->'rules',v_target_code))
                and private.task_entry_current_booth(b,v_target_map);
            if found then v_target_code:=v_mapped_code; end if;
          end if;
        end if;
      end if;
    end if;
    if v_long_input and (v_target_joined_id is null or (p_command->>'boothCode') is distinct from v_target_code) then
      raise exception 'Only a mapped joined booth can have a display label longer than 80 characters.' using errcode='22023';
    end if;
    v_change := jsonb_build_object('entity','booth_task','entityId',v_task.id,'taskId',v_task.id,
      'action',case when v_type='remove' then 'archive' else 'upsert' end,
      'eventDay',v_before.event_day,'fromEventDay',v_before.event_day,'toEventDay',v_target_day,
      'fromBoothCode',v_before.booth_code,'toBoothCode',v_target_code,'taskVersion',(v_task.version+1)::text);
    if v_product is not null then
      v_item_name:=private.edit_field_task_product(v_task,v_before.event_day,v_product);
      v_change:=v_change||jsonb_build_object('taskLabel',v_item_name,
        'changedFields',(select jsonb_agg(key order by key) from jsonb_object_keys(v_product) key));
    end if;
    if v_images is not null then
      select * into strict v_request from public.source_requests r
        where (r.team_id,r.event_id,r.id)=(p_team_id,p_event_id,v_task.source_request_id);
      v_product_images := p_command ? 'productImages' or v_request.customer_demand_id is not null;
      if v_product_images then
        select coalesce(jsonb_agg(coalesce(i->>'path',i->>'url')),'[]'::jsonb) into v_current_images
          from jsonb_array_elements(private.task_product_images(v_task,v_request)) i;
        begin
          perform private.validate_task_product_images(v_images,v_task,v_request,v_actor);
        exception when foreign_key_violation then
          raise exception 'The product image is unavailable.' using errcode='42501';
        end;
      else
        if v_before.event_day is distinct from private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id)
          or not private.can_operate_event_day(p_team_id,p_event_id,v_actor,
            private.event_booth_day(p_team_id,p_event_id,v_task.event_booth_id))
          or exists(select 1 from jsonb_array_elements_text(v_task.field_product_images) i(value) where v_images ? i.value) then
          raise exception 'Edit the catalog at the original activity booth.' using errcode='42501';
        end if;
        v_original_images:=v_request.request_images;
        for v_image in select value from jsonb_array_elements_text(v_images) loop
          if v_image like 'https://%' then
            perform private.demand_link(to_jsonb(v_image));
          else
            v_path := private.field_demand_image_path(v_image);
            if v_path is null or (v_path[1],v_path[2],v_path[3]) is distinct from (p_team_id::text,p_event_id::text,v_task.id::text)
              or (not coalesce(v_task.field_request_images ? v_image,false) and (v_path[4]<>v_actor::text
                or not exists(select 1 from storage.objects o where o.bucket_id='stallrun-demand-images' and o.name=v_image and o.owner_id=v_actor::text))) then
              raise exception 'The demand image is unavailable.' using errcode='42501';
            end if;
          end if;
        end loop;
        v_current_images:=coalesce(v_task.field_request_images,v_original_images);
      end if;
      v_change := v_change || jsonb_build_object('beforeImageCount',jsonb_array_length(v_current_images),
        'afterImageCount',jsonb_array_length(v_images));
    end if;
    v_storage_code:=v_target_code;
    if v_target_joined_id is not null and length(v_target_code)>80 then
      -- The pair ID supplies the full display label in field_task_locations.
      select a.normalized_booth_code into strict v_storage_code
        from private.task_joined_booths j join public.event_booths a
          on (a.team_id,a.event_id,a.id)=(j.team_id,j.event_id,j.booth_a_id)
        where (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,v_target_joined_id);
    end if;
    update public.booth_tasks t set
      field_location_day=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_day else t.field_location_day end,
      field_location_code=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_storage_code else t.field_location_code end,
      field_location_hall_id=case when p_command ?| array['targetDay','boothCode','targetBoothId'] then v_target_hall else t.field_location_hall_id end,
      field_joined_booth_id=v_target_joined_id,
      field_request_images=case when not v_product_images then coalesce(v_images,t.field_request_images) else t.field_request_images end,
      field_product_images=case when v_product_images then coalesce(v_images,t.field_product_images) else t.field_product_images end,
      archived_at=case when v_type='remove' then clock_timestamp() else null end,
      version=version+1,updated_at=clock_timestamp()
    where t.id=v_task.id;
    select * into strict v_after from private.field_task_locations l where (l.team_id,l.event_id,l.task_id)=(p_team_id,p_event_id,v_task.id);
    if v_type='edit' and p_command ?| array['boothCode','targetBoothId','boothName']
      and not exists(select 1 from public.event_booths b
        join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
        join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
        join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_after.mapped_booth_id)
          and private.task_entry_current_booth(b,m)) then
      raise exception 'Choose a booth on the current activity map.' using errcode='22023';
    end if;
    v_change := v_change || jsonb_build_object('toBoothCode',v_after.booth_code);
    if p_command ? 'boothName' then
      v_changed_booth_name:=private.edit_field_task_booth_name(v_after,v_booth_name,v_expected_booth_name);
      if v_changed_booth_name then
        v_change:=v_change||jsonb_build_object('changedFields',
          coalesce(v_change->'changedFields','[]'::jsonb)||jsonb_build_array('boothName'));
      end if;
    end if;
    if v_type='edit' and (v_before.event_day,v_before.hall_id,v_before.booth_group_id) is distinct from
      (v_after.event_day,v_after.hall_id,v_after.booth_group_id) then
      v_change:=v_change||jsonb_build_object('locationChanged',true);
    end if;
    v_reminder_change := null;
    if v_type='remove' then
      update public.field_deferrals d set removed_at=clock_timestamp(),updated_at=clock_timestamp(),revision=revision+1
      where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task.id) and d.removed_at is null;
      if found then v_reminder_change := 'removed'; end if;
    elsif v_target_day is distinct from v_before.event_day then
      select ((d.due_at at time zone 'Asia/Tokyo') +
        (v_target_day-coalesce(v_before.event_day,(d.due_at at time zone 'Asia/Tokyo')::date))*interval '1 day') at time zone 'Asia/Tokyo'
      into v_reminder_due from public.field_deferrals d
      where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task.id) and d.removed_at is null;
      if found then
        v_reminder_fits := private.field_deferral_time_allowed(v_event,v_target_day,v_reminder_due);
        update public.field_deferrals d set due_at=case when v_reminder_fits then v_reminder_due else d.due_at end,
          removed_at=case when not v_reminder_fits then clock_timestamp() end,
          updated_at=clock_timestamp(),revision=revision+1
        where (d.team_id,d.event_id,d.task_id)=(p_team_id,p_event_id,v_task.id);
        v_reminder_change := case when v_reminder_fits then 'moved' else 'removed_outside_hours' end;
      end if;
    end if;
    if v_reminder_change is not null then v_change := v_change || jsonb_build_object('reminder',v_reminder_change); end if;
    v_changes := v_changes||jsonb_build_array(v_change);
  end loop;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,v_changes) returning revision into v_revision;
  v_response := jsonb_build_object('revision',v_revision::text,'updatedCount',v_count);
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.field_formal_settlement_command(p_team_id uuid,p_event_id uuid,p_operation_id uuid,p_command jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  v_action text := p_command->>'type';
  v_command_type text := 'field_formal_settlement_'||v_action;
  v_event public.events%rowtype;
  v_existing public.operation_receipts%rowtype;
  v_hash text;
  v_day date;
  v_head private.field_settlement_versions%rowtype;
  v_proposal private.field_settlement_proposals%rowtype;
  v_proposal_id uuid;
  v_version_id uuid;
  v_lines jsonb;
  v_adjustments jsonb;
  v_blockers jsonb;
  v_task uuid;
  v_before jsonb;
  v_after jsonb;
  v_quantity bigint;
  v_unit_price bigint;
  v_actual numeric;
  v_planned numeric;
  v_result text;
  v_reason text;
  v_booth_code text;
  v_actor_name text;
  v_revision bigint;
  v_response jsonb;
begin
  if p_operation_id is null or jsonb_typeof(p_command) is distinct from 'object' or
    v_action is null or v_action not in ('freeze','propose','propose_transfer','approve','reject') then
    raise exception 'Invalid formal settlement operation.' using errcode='22023';
  end if;
  if not private.has_full_event_access(p_team_id,p_event_id,v_actor)
    and not private.has_day_event_access(p_team_id,p_event_id,v_actor) then
    raise exception 'The activity is unavailable.' using errcode='42501';
  end if;
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_actor]);
  if v_action in ('freeze','approve','reject') and not private.can_manage_event(p_team_id,p_event_id) then
    raise exception 'Only an activity manager can confirm a formal settlement.' using errcode='42501';
  end if;
  select * into strict v_event from public.events a where (a.team_id,a.id)=(p_team_id,p_event_id);

  if v_action in ('freeze','propose','propose_transfer') then
    if not (p_command ? 'day') or jsonb_typeof(p_command->'day') not in ('string','null')
      or (p_command->>'day' is not null and p_command->>'day' !~ '^\d{4}-\d{2}-\d{2}$') then
      raise exception 'Select an activity day.' using errcode='22023';
    end if;
    v_day := (p_command->>'day')::date;
    if not private.can_operate_event_day(p_team_id,p_event_id,v_actor,v_day) then
      raise exception 'The activity day is unavailable.' using errcode='42501';
    end if;
  else
    select * into v_proposal from private.field_settlement_proposals p
    where (p.team_id,p.event_id,p.id)=(p_team_id,p_event_id,(p_command->>'proposalId')::uuid);
    if not found then raise exception 'The settlement proposal is unavailable.' using errcode='42501'; end if;
    v_proposal_id := v_proposal.id;
    v_day := v_proposal.day;
    v_task := v_proposal.task_id;
  end if;
  v_hash := encode(sha256(convert_to(p_command::text,'UTF8')),'hex');
  select * into v_existing from public.operation_receipts r
    where (r.team_id,r.event_id,r.op_id)=(p_team_id,p_event_id,p_operation_id);
  if found then
    if (v_existing.actor_id,v_existing.command_type,v_existing.payload_hash)<>(v_actor,v_command_type,v_hash) then
      raise exception 'This operation identifier has already been used.' using errcode='23505';
    end if;
    return v_existing.response;
  end if;

  v_head := private.field_settlement_head(p_team_id,p_event_id,v_day);
  if v_action='freeze' then
    if exists(select 1 from public.settlement_versions s where (s.team_id,s.event_id,s.status)=(p_team_id,p_event_id,'finalized')) then
      raise exception 'This event already has an immutable event-wide settlement.' using errcode='23514';
    end if;
    if jsonb_typeof(p_command->'expectedRevision') is distinct from 'string'
      or v_event.last_revision::text is distinct from p_command->>'expectedRevision' or v_head.id is not null then
      raise exception 'The daily ledger has changed or already been frozen.' using errcode='40001';
    end if;
    if v_day is not null and not exists(select 1 from public.event_days d
      where (d.team_id,d.event_id,d.day)=(p_team_id,p_event_id,v_day)) then
      raise exception 'Select an existing activity day.' using errcode='22023';
    end if;
    v_lines := private.field_settlement_day_lines(v_day,
      private.field_reconciliation_report(p_team_id,p_event_id,v_day)->'lines');
    if v_day is null and jsonb_array_length(v_lines)=0 and exists(select 1 from public.event_days d
      where (d.team_id,d.event_id)=(p_team_id,p_event_id)) then
      raise exception 'This activity does not have an undated ledger.' using errcode='22023';
    end if;
    v_blockers := private.field_settlement_blockers(v_lines);
    if (v_blockers->>'unrecorded')::integer + (v_blockers->>'unpriced')::integer + (v_blockers->>'unconfirmed')::integer > 0 then
      raise exception 'Complete missing purchases, prices and confirmations first.' using errcode='23514';
    end if;
    v_version_id := private.write_field_settlement_version(p_team_id,p_event_id,v_day,'freeze',null,v_actor,null,
      private.field_settlement_snapshot_lines(p_team_id,p_event_id,v_lines),
      private.field_settlement_initial_adjustments(p_team_id,p_event_id,v_day));
  elsif v_action in ('propose','propose_transfer') then
    if v_head.id is null or v_head.id::text is distinct from p_command->>'baseVersionId' then
      raise exception 'The settlement version is no longer current.' using errcode='40001';
    end if;
    v_task := (p_command->>'taskId')::uuid;
    select l into v_before from jsonb_array_elements(v_head.lines) l where l->>'taskId'=v_task::text;
    if v_before is null then raise exception 'This task is outside the daily settlement.' using errcode='42501'; end if;
    v_reason := btrim(private.demand_text(p_command->'reason',1,1000,'reason'));
    if v_reason='' then raise exception 'Explain why the formal ledger should change.' using errcode='22023'; end if;
    if v_action='propose_transfer' then
      v_proposal_id := private.propose_field_settlement_transfer(p_team_id,p_event_id,p_operation_id,v_actor,p_command);
    else
      v_quantity := private.field_integer(p_command->'quantity',0,1000000);
      if not (p_command ? 'unitPriceMinor') or jsonb_typeof(p_command->'cancelled') is distinct from 'boolean' then
        raise exception 'Provide quantity, unit price and cancellation state.' using errcode='22023';
      end if;
      if p_command->'unitPriceMinor'<>'null'::jsonb then
        v_unit_price := private.field_integer(p_command->'unitPriceMinor',0,9007199254740991);
      end if;
      if v_quantity>0 and v_unit_price is null then raise exception 'Provide the actual unit price.' using errcode='22023'; end if;
      v_actual := case when v_quantity=0 then 0 else v_quantity::numeric*v_unit_price end;
      if v_actual>9007199254740991 then raise exception 'Purchase amount is outside the accepted range.' using errcode='22023'; end if;
      v_result := case when v_quantity=0 then case when (p_command->>'cancelled')::boolean then 'cancelled' else 'unavailable' end
        when v_quantity<(v_before->>'quantityRequested')::integer then 'partial' else 'purchased' end;
      v_booth_code := v_before->>'boothCode';
      if p_command ? 'boothCode' then
        v_booth_code := private.normalize_field_booth_text(private.demand_text(p_command->'boothCode',1,80,'booth code'));
        if v_booth_code='' or v_booth_code ~ '[[:cntrl:]]' then
          raise exception 'Enter a booth code.' using errcode='22023';
        end if;
      end if;
      if (v_before->>'quantity')::bigint=v_quantity and (v_before->>'unitPriceMinor')::bigint is not distinct from v_unit_price
        and v_before->>'resultStatus'=v_result and v_booth_code is not distinct from v_before->>'boothCode' then
        raise exception 'At least one ledger value must change.' using errcode='22023';
      end if;
      v_planned := (v_before->>'plannedMinor')::numeric;
      v_after := v_before||jsonb_build_object('quantity',v_quantity,'unitPriceMinor',v_unit_price,'actualMinor',v_actual::text,
        'correctionMinor',(v_actual-v_planned)::text,'resultStatus',v_result);
      if v_booth_code is distinct from v_before->>'boothCode' then
        v_after := v_after||jsonb_build_object('boothCode',v_booth_code,'boothId',null,'boothName',null);
      end if;
      select coalesce(nullif(m.display_name,''),'成员') into strict v_actor_name
      from public.team_members m where (m.team_id,m.user_id)=(p_team_id,v_actor);
      insert into private.field_settlement_proposals(
        team_id,event_id,day,task_id,base_version_id,kind,reason,previous_line,next_line,created_by,created_by_name
      ) values(p_team_id,p_event_id,v_day,v_task,v_head.id,'correction',v_reason,v_before,v_after,v_actor,v_actor_name)
      returning id into v_proposal_id;
    end if;
  else
    if exists(select 1 from private.field_settlement_resolutions r where r.proposal_id=v_proposal_id) then
      raise exception 'The proposal is already resolved.' using errcode='40001';
    end if;
    if v_action='approve' then
      if v_head.id is distinct from v_proposal.base_version_id then
        raise exception 'The proposal refers to an older settlement version.' using errcode='40001';
      end if;
      if v_proposal.kind='transfer' then
        v_version_id := private.approve_field_settlement_transfer(p_team_id,p_event_id,p_operation_id,v_actor,v_proposal);
      else
        select jsonb_agg(case when l->>'taskId'=v_task::text then v_proposal.next_line else l end order by ordinal)
          into v_lines from jsonb_array_elements(v_head.lines) with ordinality as entries(l,ordinal);
        v_adjustments := jsonb_build_array(jsonb_build_object(
          'taskId',v_task,'kind','correction','previousActualMinor',v_proposal.previous_line->>'actualMinor',
          'nextActualMinor',v_proposal.next_line->>'actualMinor',
          'previousBoothCode',v_proposal.previous_line->>'boothCode','nextBoothCode',v_proposal.next_line->>'boothCode',
          'deltaMinor',((v_proposal.next_line->>'actualMinor')::numeric-(v_proposal.previous_line->>'actualMinor')::numeric)::text));
        v_version_id := private.write_field_settlement_version(p_team_id,p_event_id,v_day,'correction',v_proposal.reason,
          v_actor,v_head.id,v_lines,v_adjustments);
      end if;
    end if;
    insert into private.field_settlement_resolutions(proposal_id,resolved_by,action,version_id)
      values(v_proposal_id,v_actor,v_action,v_version_id);
  end if;

  insert into public.event_changes(team_id,event_id,op_id,command_type,changes,created_at)
    values(p_team_id,p_event_id,p_operation_id,v_command_type,jsonb_build_array(jsonb_build_object(
      'entity',case when v_task is null then 'field_settlement_version' else 'field_reconciliation' end,
      'entityId',coalesce(v_task,v_version_id),'taskId',v_task,'eventDay',v_day,'action','upsert',
      'boothCode',coalesce(v_before->>'boothCode',v_proposal.previous_line->>'boothCode'),
      'settlementVersionId',v_version_id,'proposalId',v_proposal_id)),clock_timestamp()) returning revision into v_revision;
  v_response := jsonb_strip_nulls(jsonb_build_object(
    'revision',v_revision::text,'versionId',v_version_id,'proposalId',v_proposal_id));
  insert into public.operation_receipts(team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values(p_team_id,p_event_id,p_operation_id,v_actor,v_command_type,v_hash,'accepted',v_revision,v_response);
  return v_response;
end;
$$;

create or replace function private.propose_field_settlement_transfer(t uuid,e uuid,op uuid,actor uuid,command jsonb)
returns uuid language plpgsql volatile security invoker set search_path='' as $$
declare
  v_source date := (command->>'day')::date;
  v_target date;
  v_task uuid := (command->>'taskId')::uuid;
  v_base uuid := (command->>'baseVersionId')::uuid;
  v_from private.field_settlement_versions%rowtype;
  v_to private.field_settlement_versions%rowtype;
  v_line jsonb;
  v_next jsonb;
  v_booth text;
  v_reason text;
  v_name text;
begin
  if jsonb_typeof(command->'targetDay') is distinct from 'string'
    or command->>'targetDay' !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Choose a target activity day.' using errcode='22023';
  end if;
  v_target:=(command->>'targetDay')::date;
  if v_source is not distinct from v_target or not exists(
    select 1 from public.event_days d where (d.team_id,d.event_id,d.day)=(t,e,v_target)
  ) then
    raise exception 'Choose a different day of this activity.' using errcode='22023';
  end if;
  if private.can_operate_event_day(t,e,actor,v_source) is not true then
    raise exception 'The source activity day is unavailable.' using errcode='42501';
  end if;
  v_reason:=btrim(private.demand_text(command->'reason',1,1000,'transfer reason'));
  if v_reason='' then
    raise exception 'Explain the reason for the transfer.' using errcode='22023';
  end if;
  v_from:=private.field_settlement_head(t,e,v_source);
  if v_from.id is null or v_from.id is distinct from v_base then
    raise exception 'The source settlement version changed.' using errcode='40001';
  end if;
  select item into v_line from jsonb_array_elements(v_from.lines) item where item->>'taskId'=v_task::text;
  if v_line is null then
    raise exception 'The task is unavailable in the source settlement.' using errcode='40001';
  end if;
  if command ? 'boothCode' and command->'boothCode' <> 'null'::jsonb then
    v_booth:=private.normalize_field_booth_text(private.demand_text(command->'boothCode',1,80,'booth code'));
    if v_booth='' or v_booth ~ '[[:cntrl:]]' then
      raise exception 'Enter a valid destination booth code.' using errcode='22023';
    end if;
  end if;
  v_to:=private.field_settlement_head(t,e,v_target);
  select m.display_name into strict v_name from public.team_members m where (m.team_id,m.user_id)=(t,actor);
  v_next:=v_line||jsonb_build_object('eventDay',v_target,'boothCode',coalesce(v_booth,v_line->>'boothCode'));
  insert into private.field_settlement_proposals(
    id,team_id,event_id,day,task_id,base_version_id,kind,reason,previous_line,next_line,target_day,target_version_id,created_by,created_by_name
  ) values (op,t,e,v_source,v_task,v_from.id,'transfer',v_reason,v_line,v_next,v_target,v_to.id,actor,v_name);
  return op;
end;
$$;

create or replace function private.event_map_replacement_plan(p_map public.event_maps,p_units jsonb,p_rules jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  with new_units as (
    select u->>'code' code,u->>'cellId' cell_key,u->>'prefix' prefix,u->>'number' booth_number,u->>'suffix' suffix
    from jsonb_array_elements(p_units) u
  ), joined_pairs as (
    select j.id,j.booth_a_id,j.booth_b_id,a.code a_code,b.code b_code
    from private.task_joined_booths j
    join public.event_booths old_a on (old_a.team_id,old_a.event_id,old_a.id)=(j.team_id,j.event_id,j.booth_a_id)
    join public.event_booths old_b on (old_b.team_id,old_b.event_id,old_b.id)=(j.team_id,j.event_id,j.booth_b_id)
    join lateral jsonb_array_elements(p_map.template_snapshot->'units') prev_a on
      (prev_a->>'cellId',prev_a->>'suffix',prev_a->>'code')=(old_a.cell_key,old_a.unit_suffix,old_a.normalized_booth_code)
    join lateral jsonb_array_elements(p_map.template_snapshot->'units') prev_b on
      (prev_b->>'cellId',prev_b->>'suffix',prev_b->>'code')=(old_b.cell_key,old_b.unit_suffix,old_b.normalized_booth_code)
    left join new_units a on (a.prefix,a.booth_number,a.suffix)=(prev_a->>'prefix',prev_a->>'number',prev_a->>'suffix')
    left join new_units b on (b.cell_key,b.prefix,b.booth_number,b.suffix)=(a.cell_key,prev_b->>'prefix',prev_b->>'number',prev_b->>'suffix')
    where (j.team_id,j.event_id,j.event_map_id)=(p_map.team_id,p_map.event_id,p_map.id)
  ), joined_halves as (
    select booth_a_id id,case when b_code is not null then a_code end code from joined_pairs
    union all
    select booth_b_id,b_code from joined_pairs
  ), effective_conflicts as (
    select distinct old_a.normalized_booth_code code
    from joined_pairs pair
    join public.event_booths old_a on old_a.id=pair.booth_a_id
    join private.field_task_locations l on (l.team_id,l.event_id,l.map_id)=(p_map.team_id,p_map.event_id,p_map.id)
      and l.joined_booth_id is null and l.archived_at is null
    join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(l.team_id,l.event_id,l.task_id)
    where t.field_location_code is not null
      and coalesce(private.demand_booth_code(t.field_location_code,p_rules),t.field_location_code) in (pair.a_code,pair.b_code)
      and exists(select 1 from private.field_task_locations j where (j.team_id,j.event_id,j.joined_booth_id)
        =(p_map.team_id,p_map.event_id,pair.id) and j.archived_at is null)
  ), old_booths as (
    select b.id,b.normalized_booth_code as old_code,
      j.id is not null or count(s.id)>0 or exists(select 1 from private.demand_booth_details d
        where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id))
        or exists(select 1 from private.demand_booth_customer_notes d
        where (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)) as required,
      case
        when j.id is not null then case when count(s.id) filter(where
          private.demand_booth_code(s.requested_booth_code,p_map.template_snapshot->'rules') is distinct from b.normalized_booth_code
          and c.code is distinct from j.code)=0 then j.code end
        when count(s.id)=0 then b.normalized_booth_code
        when count(distinct c.code)=1 and count(c.code)=count(s.id) then min(c.code) end as proposed_code
    from public.event_booths b
    left join joined_halves j on j.id=b.id
    left join public.source_requests s on (s.team_id,s.event_id,s.event_booth_id)=(b.team_id,b.event_id,b.id)
      and s.joined_booth_id is null
    left join new_units c on c.code=coalesce(private.demand_booth_code(s.requested_booth_code,p_rules),
      -- A concatenated spelling may have resolved to a real single booth (A0102 -> A-0102).
      -- Retain that physical identity when the replacement changes padding or the separator.
      case when private.demand_booth_code(s.requested_booth_code,p_map.template_snapshot->'rules') is null
        and private.match_map_single_code(p_map.team_id,p_map.event_id,p_map.id,p_map.template_snapshot->'rules',
          s.requested_booth_code)=b.normalized_booth_code then (
        select n.code from jsonb_array_elements(p_map.template_snapshot->'units') prev
        join new_units n on (n.prefix,n.booth_number,n.suffix)=(prev->>'prefix',prev->>'number',prev->>'suffix')
        where (prev->>'cellId',prev->>'suffix',prev->>'code')=(b.cell_key,b.unit_suffix,b.normalized_booth_code)
      ) end)
    where (b.team_id,b.event_id,b.event_map_id)=(p_map.team_id,p_map.event_id,p_map.id)
    group by b.id,j.id,j.code
  ), required as (
    select b.*,count(*) over(partition by b.proposed_code) as proposals
    from old_booths b where b.required
  ), bindings as (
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

create or replace function private.demand_resolve_booth(p_team uuid,p_event uuid,p_venue text,p_hall text,p_code text,p_override uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  with maps as (
    select m.id,m.template_snapshot->'rules' as rules,v.name as venue,h.name as hall
    from public.event_maps m
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    where (m.team_id,m.event_id)=(p_team,p_event)
  ), matched_maps as (
    select *, (venue=p_venue and hall=p_hall) as exact
    from maps
    where p_override is null
      and private.demand_location_key(venue)=private.demand_location_key(p_venue)
      and private.demand_location_key(hall)=private.demand_location_key(p_hall)
  ), preferred_maps as (
    select * from matched_maps where exact or not exists (select 1 from matched_maps where exact)
  ), single_candidates as (
    select b.id,b.normalized_booth_code,m.venue,m.hall,null::uuid as joined_b
    from preferred_maps m join public.event_booths b
      on (b.team_id,b.event_id,b.event_map_id)=(p_team,p_event,m.id)
    where b.normalized_booth_code=coalesce(private.demand_booth_code(p_code,m.rules),
      private.match_map_single_code(p_team,p_event,m.id,m.rules,p_code))
  ), joined_candidates as (
    select j.booth_a_id,j.joined_code,m.venue,m.hall,j.booth_b_id
    from preferred_maps m
    cross join lateral private.match_map_joined_booth(p_team,p_event,m.id,m.rules,p_code) j
  ), candidates as (
    select * from single_candidates
    union all select * from joined_candidates
    union all
    select b.id,b.normalized_booth_code,m.venue,m.hall,null::uuid as joined_b
    from public.event_booths b join maps m on m.id=b.event_map_id
    where (b.team_id,b.event_id,b.id)=(p_team,p_event,p_override)
  ), summary as (
    select count(*) as count,
      coalesce(jsonb_agg(jsonb_build_object('eventBoothId',id,'venueName',venue,
        'hallName',hall,'boothCode',normalized_booth_code) || case when joined_b is null then '{}'::jsonb else jsonb_build_object('joinedBoothBId',joined_b) end order by venue,hall,id),'[]'::jsonb) as options
    from (select * from candidates order by venue,hall,id limit 20) c
  )
  select jsonb_build_object('status',
    case when p_override is not null and summary.count=0 then 'invalid_override'
      when (select count(*) from preferred_maps)>1 or summary.count>1 then 'ambiguous'
      when summary.count=1 then 'ready' else 'unmatched' end,
    'target',case when summary.count=1 and (select count(*) from preferred_maps)<=1 then options->0 else null end,
    'candidates',options)
  from summary;
$$;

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
  ), single_candidates as (
    select b.id,b.normalized_booth_code,m.venue,m.hall,m.event_day,null::uuid as joined_b
    from preferred_maps m join public.event_booths b
      on (b.team_id,b.event_id,b.event_map_id)=(p_team,p_event,m.id)
    where b.normalized_booth_code=coalesce(private.demand_booth_code(p_code,m.rules),
      private.match_map_single_code(p_team,p_event,m.id,m.rules,p_code))
  ), joined_candidates as (
    select j.booth_a_id,j.joined_code,m.venue,m.hall,m.event_day,j.booth_b_id
    from preferred_maps m
    cross join lateral private.match_map_joined_booth(p_team,p_event,m.id,m.rules,p_code) j
  ), candidates as (
    select * from single_candidates
    union all select * from joined_candidates
    union all
    select b.id,b.normalized_booth_code,m.venue,m.hall,m.event_day,null::uuid as joined_b
    from public.event_booths b join maps m on m.id=b.event_map_id
    where (b.team_id,b.event_id,b.id)=(p_team,p_event,p_override)
  ), summary as (
    select count(*) as count,
      coalesce(jsonb_agg(jsonb_build_object('eventBoothId',id,'venueName',venue,
        'hallName',hall,'boothCode',normalized_booth_code,'eventDay',event_day) || case when joined_b is null then '{}'::jsonb else jsonb_build_object('joinedBoothBId',joined_b) end order by event_day,venue,hall,id),'[]'::jsonb) as options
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

create or replace function private.demand_import_plan_by_date(p_team uuid,p_event uuid,p_document jsonb,p_overrides jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_source text;
  v_customers jsonb := '{}';
  v_booths jsonb := '{}';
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
  v_joined_b uuid;
  v_override_text text;
  v_booth_images jsonb;
  v_booth_url text;
  v_stored_images jsonb;
  v_stored_url text;
  v_stored_note text;
  v_pair_id uuid;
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
    -- A selected joined suggestion must identify both halves of a candidate from this map search.
    -- Existing manual overrides are still a single physical booth UUID.
    if jsonb_typeof(p_overrides->v_ref)='object' then
      v_resolved := private.demand_resolve_booth(p_team,p_event,v_venue,v_hall,v_code,null,v_event_day);
      select candidate into v_booth from jsonb_array_elements(v_resolved->'candidates') candidate
        where p_overrides->v_ref = jsonb_build_object('eventBoothId',candidate->'eventBoothId',
          'joinedBoothBId',candidate->'joinedBoothBId') and candidate ? 'joinedBoothBId';
      if not found then raise exception 'Invalid joined booth override.' using errcode='22023'; end if;
      v_resolved := jsonb_build_object('status','ready','target',v_booth,'candidates',jsonb_build_array(v_booth));
    else
      v_override_text := p_overrides->>v_ref;
      if p_overrides ? v_ref and (jsonb_typeof(p_overrides->v_ref) is distinct from 'string'
        or v_override_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
        raise exception 'Invalid booth override.' using errcode='22023';
      end if;
      v_resolved := private.demand_resolve_booth(p_team,p_event,v_venue,v_hall,v_code,v_override_text::uuid,v_event_day);
    end if;
    if v_resolved->>'status'='invalid_override' then
      raise exception 'The selected booth is unavailable in this activity.' using errcode='22023';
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
    select * into v_existing from public.source_requests r where
      (r.team_id,r.event_id,r.source_system,r.external_request_id)=(p_team,p_event,v_source,v_ref);

    -- After a numbering change, only this previously imported request owns its preserved target.
    -- New requests at the same boothRef use the current map's own match.
    if not (p_overrides ? v_booth_ref) and v_existing.requested_booth_code=v_booth->>'boothCode' then
      select jsonb_build_object('eventBoothId',a.id,'eventDay',m.event_day,'venueName',v.name,'hallName',h.name)
        || case when v_existing.joined_booth_id is null then jsonb_build_object('boothCode',a.normalized_booth_code)
          else jsonb_build_object('joinedBoothBId',b.id,'boothCode',
            private.joined_booth_code(a.normalized_booth_code,a.unit_suffix,b.normalized_booth_code,b.unit_suffix)) end
      into v_resolved
      from public.event_booths a
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(a.team_id,a.event_id,a.event_map_id)
      left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id,j.booth_a_id,j.id)
        =(a.team_id,a.event_id,m.id,a.id,v_existing.joined_booth_id)
      left join public.event_booths b on (b.team_id,b.event_id,b.event_map_id,b.id)=(j.team_id,j.event_id,m.id,j.booth_b_id)
      join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
      join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
      where (a.team_id,a.event_id,a.id)=(p_team,p_event,v_existing.event_booth_id)
        and m.event_day is not distinct from (v_booth->>'eventDay')::date
        and private.demand_location_key(v.name)=private.demand_location_key(v_booth->>'venueName')
        and private.demand_location_key(h.name)=private.demand_location_key(v_booth->>'hallName')
        and private.task_entry_current_booth(a,m)
        and (v_existing.joined_booth_id is null or (b.id is not null and private.task_entry_current_booth(b,m)));
      if found then
        v_booth := v_booth || jsonb_build_object('status','ready','target',v_resolved,'candidates',jsonb_build_array(v_resolved));
      end if;
    end if;
    v_target := (v_booth->'target'->>'eventBoothId')::uuid;
    v_joined_b := (v_booth#>>'{target,joinedBoothBId}')::uuid;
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
      'priority',v_priority,'note',v_note,'requestImage',v_request_images)
      || case when v_joined_b is not null then jsonb_build_object('joinedBoothBId',v_joined_b) else '{}'::jsonb end;
    v_hash := encode(sha256(convert_to(v_normalized::text,'UTF8')),'hex');
    v_status := v_booth->>'status';
    if v_status='ready' then
      select c.id into v_customer_id from private.demand_customers c where
        (c.team_id,c.source_system,c.customer_ref)=(p_team,v_source,v_customer_ref);
      if v_joined_b is null then
        select d.images,d.booth_url into v_stored_images,v_stored_url from private.demand_booth_details d
        where (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,v_target);
        select n.note into v_stored_note from private.demand_booth_customer_notes n
        where (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(p_team,p_event,v_target,v_customer_id);
      else
        select j.id into v_pair_id from private.task_joined_booths j
        where (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)=(p_team,p_event,v_target,v_joined_b);
        select d.images,d.booth_url into v_stored_images,v_stored_url from private.demand_joined_booth_details d
        where (d.team_id,d.event_id,d.joined_booth_id)=(p_team,p_event,v_pair_id);
        select n.note into v_stored_note from private.demand_joined_booth_customer_notes n
        where (n.team_id,n.event_id,n.joined_booth_id,n.customer_id)=(p_team,p_event,v_pair_id,v_customer_id);
      end if;
      if exists (select 1 from private.demand_customers c where c.id=v_customer_id and c.display_name<>v_name)
        or (v_stored_images is not null and (
          (v_booth->'boothImage'<>'[]'::jsonb and v_stored_images is distinct from v_booth->'boothImage')
          or (v_booth->>'boothURL' is not null and v_stored_url is distinct from v_booth->>'boothURL')))
        or v_booth_note<>v_stored_note then
        v_status := 'conflict';
      elsif v_existing.id is not null then
        v_status := case when v_existing.payload_hash=v_hash and v_existing.event_booth_id=v_target
          and ((v_joined_b is null and v_existing.joined_booth_id is null) or exists (
            select 1 from private.task_joined_booths j where (j.team_id,j.event_id,j.id,j.booth_a_id,j.booth_b_id)
              = (p_team,p_event,v_existing.joined_booth_id,v_target,v_joined_b)))
          and exists (select 1 from public.booth_tasks t where
            (t.team_id,t.event_id,t.source_request_id)=(p_team,p_event,v_existing.id))
          and ((v_booth->'boothImage'='[]'::jsonb and v_booth->>'boothURL' is null) or v_stored_images is not null)
          and (v_booth_note is null or v_stored_note is not null)
          then 'duplicate' else 'conflict' end;
      elsif v_joined_b is not null and exists (
        select 1 from private.field_task_locations l where (l.team_id,l.event_id)=(p_team,p_event)
          and l.archived_at is null and l.joined_booth_id is null and l.mapped_booth_id in (v_target,v_joined_b)
      ) or v_joined_b is null and exists (
        select 1 from private.task_joined_booths j join private.field_task_locations l
          on (l.team_id,l.event_id,l.joined_booth_id)=(j.team_id,j.event_id,j.id)
        where (j.team_id,j.event_id)=(p_team,p_event) and v_target in (j.booth_a_id,j.booth_b_id) and l.archived_at is null
      ) then
        v_status := 'conflict';
        v_normalized := v_normalized || '{"conflictReason":"occupied_half"}'::jsonb;
      end if;
    end if;
    v_can_commit := v_can_commit and v_status in ('ready','duplicate');
    v_rows := v_rows || jsonb_build_array(v_normalized||jsonb_build_object(
      'externalRequestId',v_ref,'boothRef',v_booth_ref,'venueName',v_booth->>'venueName',
      'hallName',v_booth->>'hallName','requestedBoothCode',v_booth->>'boothCode',
      'boothCode',v_booth->>'boothCode',
      'eventDay',v_booth->>'eventDay','status',v_status,
      'candidates',v_booth->'candidates','payloadHash',v_hash,'boothCustomerNote',v_booth_note,
      'boothImage',v_booth->'boothImage','boothURL',v_booth->>'boothURL','original',v_row));
  end loop;
  -- Compare actual request targets after replay resolution. Unused booth definitions
  -- still reserve their map targets; different references may never share a half.
  if exists (
    with targets as (
      select r->>'boothRef' ref,r target from jsonb_array_elements(v_rows) r
      union all
      select b.key,b.value->'target' from jsonb_each(v_booths) b
      where not exists (select 1 from jsonb_array_elements(v_rows) r where r->>'boothRef'=b.key)
    )
    select 1 from targets cross join lateral (values (target->>'eventBoothId'),(target->>'joinedBoothBId')) halves(id)
    where id is not null group by id having min(ref)<>max(ref)
  ) then raise exception 'Multiple booth references resolve to the same booth.' using errcode='22023'; end if;
  if exists (select 1 from jsonb_object_keys(v_notes) k where not v_seen_pairs ? k) then
    raise exception 'A booth customer note has no matching request.' using errcode='22023';
  end if;

  return jsonb_build_object('canCommit',v_can_commit,'rows',v_rows);
end;
$$;

create or replace function private.commit_demand_import(p_team_id uuid,p_event_id uuid,p_batch_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_batch public.import_batches%rowtype;
  v_plan jsonb;
  v_row jsonb;
  v_source text;
  v_customer uuid;
  v_booth uuid;
  v_booth_row public.event_booths%rowtype;
  v_joined_id uuid;
  v_request uuid;
  v_task uuid;
  v_revision bigint;
  v_added integer := 0;
  v_changes jsonb := '[]';
  v_operation uuid := gen_random_uuid();
  v_result jsonb;
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canManage')::boolean,false) then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select * into v_batch from public.import_batches
    where (team_id,event_id,id)=(p_team_id,p_event_id,p_batch_id)
      and created_by=v_user and adapter_key='stallrun.demand-import.v2' for update;
  if not found then raise exception 'This import preview is unavailable.' using errcode='42501'; end if;
  if v_batch.status='committed' then return v_batch.validation_report->'commitResult'; end if;
  if v_batch.status<>'preview' or v_batch.expires_at<=clock_timestamp() then
    raise exception 'The import preview expired.' using errcode='40001';
  end if;
  if v_batch.validation_report->'canCommit' is distinct from 'true'::jsonb then
    raise exception 'Resolve all unmatched or conflicting rows before importing.' using errcode='22023';
  end if;
  select last_revision into v_revision from public.events
    where (team_id,id)=(p_team_id,p_event_id) and status in ('draft','prepared','active');
  if not found or exists (select 1 from public.settlement_versions s
    where (s.team_id,s.event_id)=(p_team_id,p_event_id) and s.status='finalized') then
    raise exception 'This activity no longer accepts imports.' using errcode='42501';
  end if;

  v_plan := private.demand_import_plan(p_team_id,p_event_id,v_batch.input_snapshot->'document',v_batch.input_snapshot->'overrides');
  if exists (
    select 1 from jsonb_array_elements(v_plan->'rows') with ordinality fresh(value,position)
    join jsonb_array_elements(v_batch.validation_report->'rows') with ordinality old(value,position) using(position)
    where fresh.value->'eventBoothId' is distinct from old.value->'eventBoothId'
       or fresh.value->'joinedBoothBId' is distinct from old.value->'joinedBoothBId'
  ) then raise exception 'The event changed. Generate a new import preview.' using errcode='40001'; end if;
  if v_plan->'canCommit' is distinct from 'true'::jsonb then
    if exists (select 1 from jsonb_array_elements(v_plan->'rows') r where r->>'conflictReason'='occupied_half') then
      raise exception 'A joined booth and an independent task cannot occupy the same half.' using errcode='23P01';
    end if;
    raise exception 'The event changed. Generate a new import preview.' using errcode='40001';
  end if;

  v_source := v_batch.input_snapshot->'document'->>'sourceSystem';
  -- A stable order avoids opposite lock orders if two activities import the same customers.
  insert into private.demand_customers (team_id,source_system,customer_ref,display_name)
  select distinct p_team_id,v_source,r->>'customerRef',r->>'customerName'
  from jsonb_array_elements(v_plan->'rows') r where r->>'status'='ready' order by 3
  on conflict (team_id,source_system,customer_ref) do nothing;

  for v_row in select value from jsonb_array_elements(v_plan->'rows') where value->>'status'='ready' loop
    select id into v_customer from private.demand_customers
      where (team_id,source_system,customer_ref,display_name)=(p_team_id,v_source,v_row->>'customerRef',v_row->>'customerName');
    if not found then raise exception 'A customer changed. Generate a new import preview.' using errcode='40001'; end if;
    v_booth := (v_row->>'eventBoothId')::uuid;
    v_joined_id := null;
    if v_row->>'joinedBoothBId' is not null then
      select b.* into strict v_booth_row from public.event_booths b
        where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,v_booth);
      v_joined_id := private.ensure_task_joined_booth(v_booth_row,(v_row->>'joinedBoothBId')::uuid);
    end if;
    if v_row->'boothImage'<>'[]'::jsonb or v_row->>'boothURL' is not null then
      if v_joined_id is null then
        insert into private.demand_booth_details (team_id,event_id,event_booth_id,images,booth_url)
        values (p_team_id,p_event_id,v_booth,v_row->'boothImage',v_row->>'boothURL') on conflict do nothing;
      else
        insert into private.demand_joined_booth_details (team_id,event_id,joined_booth_id,event_booth_id,images,booth_url)
        values (p_team_id,p_event_id,v_joined_id,v_booth,v_row->'boothImage',v_row->>'boothURL') on conflict do nothing;
      end if;
    end if;
    if v_row->>'boothCustomerNote' is not null then
      if v_joined_id is null then
        insert into private.demand_booth_customer_notes (team_id,event_id,event_booth_id,customer_id,note)
        values (p_team_id,p_event_id,v_booth,v_customer,v_row->>'boothCustomerNote') on conflict do nothing;
      else
        insert into private.demand_joined_booth_customer_notes (team_id,event_id,joined_booth_id,event_booth_id,customer_id,note)
        values (p_team_id,p_event_id,v_joined_id,v_booth,v_customer,v_row->>'boothCustomerNote') on conflict do nothing;
      end if;
    end if;
    insert into public.source_requests (team_id,event_id,import_batch_id,source_system,external_request_id,raw_payload,
      payload_hash,requested_booth_code,item_name,item_image_url,note,quantity_requested,max_unit_price_minor,currency,
      priority,event_booth_id,joined_booth_id,resolved_at,customer_id,unit_label,request_images)
    values (p_team_id,p_event_id,p_batch_id,v_source,v_row->>'externalRequestId',v_row->'original',v_row->>'payloadHash',
      v_row->>'requestedBoothCode',v_row->>'itemName',v_row->'requestImage'->0->>'url',v_row->>'note',
      (v_row->>'quantityRequested')::integer,(v_row->>'maxUnitPriceMinor')::bigint,'JPY',v_row->>'priority',v_booth,v_joined_id,now(),
      v_customer,v_row->>'unitLabel',v_row->'requestImage') returning id into v_request;
    insert into public.booth_tasks (team_id,event_id,source_request_id,event_booth_id)
    values (p_team_id,p_event_id,v_request,v_booth) returning id into v_task;
    v_changes := v_changes || jsonb_build_array(
      jsonb_build_object('entity','source_request','entityId',v_request,'action','upsert'),
      jsonb_build_object('entity','booth_task','entityId',v_task,'action','upsert'));
    v_added := v_added+1;
  end loop;
  if v_added>0 then
    insert into public.event_changes (team_id,event_id,op_id,command_type,changes)
    values (p_team_id,p_event_id,v_operation,'commit_demand_import',v_changes) returning revision into v_revision;
  end if;
  v_result := jsonb_build_object('batchId',p_batch_id,'added',v_added,'duplicates',v_batch.row_count-v_added,
    'revision',v_revision::text);
  if v_added>0 then
    insert into public.operation_receipts (team_id,event_id,op_id,actor_id,command_type,payload_hash,outcome,revision,response)
    values (p_team_id,p_event_id,v_operation,v_user,'commit_demand_import',v_batch.payload_hash,'accepted',v_revision,v_result);
  end if;
  update public.import_batches set status='committed',committed_at=now(),
    validation_report=validation_report||jsonb_build_object('commitResult',v_result)
  where (team_id,event_id,id)=(p_team_id,p_event_id,p_batch_id);
  return v_result;
end;
$$;

create or replace function private.demand_import_plan(p_team uuid,p_event uuid,p_document jsonb,p_overrides jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  note jsonb; notes jsonb:='[]'; attached jsonb:='{}'; seen jsonb:='{}'; pair text; images jsonb; plan jsonb; item jsonb;
  rows jsonb:='[]'; stored jsonb; can_commit boolean;
begin
  if jsonb_typeof(p_document->'boothCustomerNotes') is distinct from 'array' or
    not exists(select 1 from jsonb_array_elements(p_document->'boothCustomerNotes') n where n ? 'images') then
    return private.demand_import_plan_before_note_images(p_team,p_event,p_document,p_overrides);
  end if;
  if octet_length(p_document::text)>524288 or jsonb_array_length(p_document->'boothCustomerNotes')>200 then
    raise exception 'Import exceeds the size limit.' using errcode='22023';
  end if;
  for note in select value from jsonb_array_elements(p_document->'boothCustomerNotes') loop
    pair:=jsonb_build_array(private.demand_ref(note->'boothRef',200,'boothRef'),private.demand_ref(note->'customerRef',200,'customerRef'))::text;
    if seen ? pair then raise exception 'Duplicate customer booth note.' using errcode='22023'; end if;
    seen:=seen||jsonb_build_object(pair,true);
    images:=private.demand_images(note->'images');
    if images<>'[]' then attached:=attached||jsonb_build_object(pair,images); end if;
    if images='[]' or nullif(btrim(coalesce(note->>'note','')),'') is not null then
      notes:=notes||jsonb_build_array(note-'images');
    elsif note ? 'note' then perform private.demand_text(note->'note',0,2000,'customer booth note'); end if;
  end loop;
  plan:=private.demand_import_plan_before_note_images(p_team,p_event,jsonb_set(p_document,'{boothCustomerNotes}',notes),p_overrides);
  can_commit:=(plan->>'canCommit')::boolean;
  for item in select value from jsonb_array_elements(plan->'rows') loop
    pair:=jsonb_build_array(item->>'boothRef',item->>'customerRef')::text;
    seen:=seen-pair;
    images:=attached->pair;
    if images is not null and item->>'status' in ('ready','duplicate') then
      if item->>'joinedBoothBId' is null then
        select n.images into stored from private.demand_order_note_images n join private.demand_customers c
          on (c.team_id,c.id)=(n.team_id,n.customer_id) where (n.team_id,n.event_id,n.booth_id)=(p_team,p_event,(item->>'eventBoothId')::uuid)
          and (c.source_system,c.customer_ref)=(p_document->>'sourceSystem',item->>'customerRef');
      else
        select n.images into stored from private.task_joined_booths j
        join private.demand_joined_order_note_images n on (n.team_id,n.event_id,n.joined_booth_id)=(j.team_id,j.event_id,j.id)
        join private.demand_customers c on (c.team_id,c.id)=(n.team_id,n.customer_id)
        where (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)=(p_team,p_event,(item->>'eventBoothId')::uuid,(item->>'joinedBoothBId')::uuid)
          and (c.source_system,c.customer_ref)=(p_document->>'sourceSystem',item->>'customerRef');
      end if;
      if (stored is not null or item->>'status'='duplicate') and stored is distinct from images then
        item:=item||'{"status":"conflict"}'::jsonb; can_commit:=false;
      end if;
    end if;
    rows:=rows||jsonb_build_array(item);
  end loop;
  if seen<>'{}' then raise exception 'A customer booth note has no matching request.' using errcode='22023'; end if;
  return jsonb_build_object('rows',rows,'canCommit',can_commit);
end $$;

create or replace function private.capture_order_note() returns trigger language plpgsql volatile security definer set search_path='' as $$
declare pictures jsonb;
begin
  if new.source_system='stallrun.task-entry' and new.customer_demand_id is not null and new.raw_payload ? 'orderNote' then
    new.note:=nullif(private.demand_text(new.raw_payload#>'{orderNote,text}',0,2000,'customer booth note'),'');
  elsif new.import_batch_id is not null and new.customer_id is not null then
    select private.demand_images(n->'images') into pictures from public.import_batches b
      cross join lateral jsonb_array_elements(b.input_snapshot#>'{document,boothCustomerNotes}') n
      where (b.team_id,b.event_id,b.id)=(new.team_id,new.event_id,new.import_batch_id) and n ? 'images'
        and (n->>'boothRef',n->>'customerRef')=(new.raw_payload->>'boothRef',new.raw_payload->>'customerRef');
    if pictures is not null and pictures<>'[]' then
      if new.joined_booth_id is null then
        insert into private.demand_order_note_images (team_id,event_id,booth_id,customer_id,images)
        values(new.team_id,new.event_id,new.event_booth_id,new.customer_id,pictures) on conflict do nothing;
      else
        insert into private.demand_joined_order_note_images (team_id,event_id,joined_booth_id,event_booth_id,customer_id,images)
        values(new.team_id,new.event_id,new.joined_booth_id,new.event_booth_id,new.customer_id,pictures) on conflict do nothing;
      end if;
    end if;
  end if;
  return new;
end $$;

create or replace function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language sql stable security definer set search_path='' as $$
  select row.value||jsonb_strip_nulls(jsonb_build_object('orderNoteCustomerId',e.customer_id))
    ||jsonb_build_object('orderNoteImages',private.field_demand_image_projection('[]',t.field_order_note_images))
    ||case when original.id is not null and (row.value->>'boothCustomerNote' is not null or coalesce(ji.images,i.images) is not null) then
      jsonb_build_object('importedOrderNote',jsonb_build_object('customerId',original.id,'customerName',original.display_name,
        'text',coalesce(row.value->>'boothCustomerNote',''),'images',case when private.can_operate_event_day(p_team_id,p_event_id,
          private.member_actor(),private.event_booth_day(p_team_id,p_event_id,r.event_booth_id)) then coalesce(ji.images,i.images,'[]') else '[]'::jsonb end))
      else '{}'::jsonb end
  from private.list_demand_tasks_before_order_notes(p_team_id,p_event_id,p_after) with ordinality row(value,position)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(row.value->>'taskId')::uuid)
  join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
  join private.task_booth_effective_requests e on (e.team_id,e.event_id,e.id)=(t.team_id,t.event_id,t.source_request_id)
  left join private.demand_customers original on (original.team_id,original.id)=(r.team_id,r.customer_id)
  left join private.demand_order_note_images i on r.joined_booth_id is null
    and (i.team_id,i.event_id,i.booth_id,i.customer_id)=(r.team_id,r.event_id,r.event_booth_id,r.customer_id)
  left join private.demand_joined_order_note_images ji on (ji.team_id,ji.event_id,ji.joined_booth_id,ji.customer_id)
    =(r.team_id,r.event_id,r.joined_booth_id,r.customer_id)
  order by row.position;
$$;

notify pgrst,'reload schema';
commit;
