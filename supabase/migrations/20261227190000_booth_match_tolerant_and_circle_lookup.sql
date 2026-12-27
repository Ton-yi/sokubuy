begin;
set local lock_timeout = '5s';

-- Keep map formatting, padding and literal prefixes strict. Only a suffix may fold.
create or replace function private.demand_booth_code(p_value text,p_rules jsonb)
returns text language plpgsql immutable strict security invoker set search_path='' as $$
declare
  v_parts text[] := regexp_match(translate(private.event_map_prefix(p_value),'‐‑‒–—―−﹣－','---------')
    collate "C",'^('||private.map_prefix_pattern()||')(-?)([0-9]+)([A-Za-z]?)$');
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
  return v_parts[1]||v_parts[2]||v_canonical||lower(v_parts[4]);
end;
$$;

create or replace function private.explicit_joined_parts(p_normalized text) returns text[]
language sql immutable strict security invoker set search_path='' as $$
  select coalesce(
    regexp_match(p_normalized collate "C",stem||'[aA][bB]$'),
    regexp_match(p_normalized collate "C",stem||'[aA][+.·・/,、&-][bB]$'),
    regexp_match(p_normalized collate "C",stem||'[aA][+.·・/,、&-](?:\1-?)?\2[bB]$'),
    regexp_match(p_normalized collate "C",stem||'[+.·・/-]\1-?([0-9]+)$'),
    regexp_match(p_normalized collate "C",stem||'[+.·・/-]([0-9]+)$'),
    regexp_match(p_normalized collate "C",stem||'\1-?([0-9]+)$'))
  from (select '^('||private.map_prefix_pattern()||')-?([0-9]+)' stem) patterns;
$$;

create or replace function private.clean_booth_lookup_input(p_raw text) returns jsonb
language sql immutable security invoker set search_path='' as $$
  with compact as (
    select translate(private.event_map_prefix(coalesce(p_raw,'')),'‐‑‒–—―−﹣－','---------') code
  ), day_tag as (
    select code,
      regexp_match(code collate "C",'(?:([1-4])日目|day([1-4]))','i') day_parts
    from compact
  ), cleaned as (
    select coalesce(day_parts[1],day_parts[2])::integer day_ordinal,
      regexp_replace(regexp_replace(code collate "C",
        '\([月火水木金土日]\)|[月火水木金土日]曜日|[1-4]日目|day[1-4]','','gi'),
        '[“”"「」『』()【】\[\]〈〉《》]|ブロック|ホール|スペース|地区|館|馆|エリア','','g') code
    from day_tag
  )
  select jsonb_build_object('cleanedCode',code,'hallHint',parts[1],'strippedCode',parts[2],'dayOrdinal',day_ordinal)
  from cleaned cross join lateral (select regexp_match(code collate "C",
    '^([東东][1-8]?|[西南][1-4]?)[-·・/]?('||private.map_prefix_pattern()||'-?[0-9]+.*)$') parts) hall;
$$;

create or replace function private.booth_homoglyph_prefixes(p_prefix text) returns text[]
language sql immutable strict security invoker set search_path='' as $$
  select case
    when p_prefix in ('人','入','Λ','Δ') then array['A']
    when p_prefix in ('ロ','口','〇','0') then array_remove(array['O','D','ロ','口'],p_prefix)
    when p_prefix in ('Ｉ','丨','l','1') then array['I']
    when p_prefix in ('Ｂ','8') then array['B']
    when p_prefix in ('Ｃ','⊂') then array['C']
    when p_prefix in ('Ｅ','ヨ') then array['E']
    when p_prefix='Ｈ' then array['H']
    when p_prefix='エ' then array['工','H']
    when p_prefix='工' then array['エ']
    when p_prefix='Ｋ' then array['K']
    when p_prefix='Ｍ' then array['M']
    when p_prefix='Ｎ' then array['N']
    when p_prefix='Ｐ' then array['P']
    when p_prefix in ('Ｓ','5') then array['S']
    when p_prefix in ('Ｔ','丁') then array['T']
    when p_prefix='Ｖ' then array['V']
    when p_prefix='Ｗ' then array['W']
    when p_prefix in ('Ｘ','×') then array['X']
    when p_prefix='Ｙ' then array['Y']
    when p_prefix in ('Ｚ','2') then array['Z']
    when p_prefix in ('わ','ね','れ') then array_remove(array['わ','ね','れ'],p_prefix)
    else coalesce((select array[case when a=p_prefix then b else a end] from (values
      ('シ','ツ'),('ソ','ン'),('カ','力'),('タ','夕'),('ハ','八'),('ニ','二'),('ト','卜'),
      ('チ','千'),('ヌ','又'),('マ','ア'),('め','ぬ'),('る','ろ'),('さ','ち'),('は','ほ'),('い','り')
    ) pairs(a,b) where p_prefix in (a,b)),'{}'::text[])
  end;
$$;

-- The RPCs authorize the actor. Every lookup path is restricted to the same current, accessible maps.
create or replace function private.resolve_booth_lookup(
  p_team_id uuid, p_event_id uuid, p_hall_id uuid, p_hall_name text, p_event_day date,
  p_booth_code text, p_circle_name text, p_actor_kind text, p_actor_user_id uuid
) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  miss constant jsonb := jsonb_build_object('matched',false,'boothId',null,'joinedBoothId',null,
    'hallId',null,'hallName',null,'eventDay',null,'boothCode',null,'existingBoothName',null,
    'existingBoothInfoUrl',null,'hasCatalogImages',false,'candidates','[]'::jsonb);
  raw_code text := nullif(btrim(p_booth_code),'');
  circle text := lower(nullif(btrim(p_circle_name),''));
  lookup jsonb := private.clean_booth_lookup_input(raw_code);
  stripped text := lookup->>'strippedCode';
  v_day_ordinal integer := (lookup->>'dayOrdinal')::integer;
  v_target_day date := p_event_day;
  hint text := nullif(regexp_replace(replace(lower(normalize(coalesce(nullif(btrim(p_hall_name),''),
    lookup->>'hallHint'),NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),'');
  map_ids uuid[];
  preferred_ids uuid[];
  codes text[];
  hits jsonb := '[]';
  hit jsonb;
  result jsonb;
  parts text[];
  v_prefix text;
  v_number bigint;
  v_suffix text;
  pair boolean := false;
  alternatives text[];
begin
  if raw_code is null and circle is null then return miss; end if;

  if v_target_day is null and v_day_ordinal is not null then
    select d.day into v_target_day from public.event_days d
      where (d.team_id,d.event_id)=(p_team_id,p_event_id)
      order by d.day asc offset v_day_ordinal - 1 limit 1;
    if not found then return miss; end if;
  end if;

  select array_agg(m.id), coalesce(array_agg(m.id) filter (where
    hint is not null and (
      strpos(regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),hint)>0
      or (hint ~ '^[東西南][1-8]$'
        and strpos(regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),left(hint,1))>0
        and strpos(regexp_replace(replace(lower(normalize(h.name,NFKC)),'东','東'),'ホール|[館馆[:space:]]','','g'),right(hint,1))>0)
    )
  ),'{}'::uuid[])
  into map_ids,preferred_ids
  from public.event_maps m
  join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
  join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
  where (m.team_id,m.event_id)=(p_team_id,p_event_id) and (p_hall_id is null or m.hall_id=p_hall_id)
    and (v_target_day is null or m.event_day=v_target_day)
    and (p_actor_kind is distinct from 'member' or private.can_operate_event_day(p_team_id,p_event_id,p_actor_user_id,m.event_day));
  if map_ids is null then return miss; end if;

  -- Never discard a literal prefix to disambiguate existing matches. Each map needs
  -- only its own compact/hyphenated spelling, computed before the catalog seek.
  for tier in 1..2 loop
    exit when raw_code is null or (tier=2 and stripped is null);
    codes := case when tier=1 then array[translate(private.event_map_prefix(raw_code),'‐‑‒–—―−﹣－','---------'),
      lookup->>'cleanedCode'] else array[stripped] end;
    with inputs as materialized (
      select distinct m.id, m.numbering_rules rules,
        regexp_replace(c.code collate "C",'^('||private.map_prefix_pattern()||')-?([0-9])',
          case when m.numbering_rules->>'format'='hyphenated' then '\1-\2' else '\1\2' end) code
      from public.event_maps m cross join unnest(codes) c(code)
      where (m.team_id,m.event_id)=(p_team_id,p_event_id)
        and m.id=any(case when tier=2 and cardinality(preferred_ids)>0 then preferred_ids else map_ids end)
        and c.code<>''
    ), singles as materialized (
      select i.id, coalesce(private.demand_booth_code(i.code,i.rules),
        private.match_map_single_code(p_team_id,p_event_id,i.id,i.rules,i.code)) code from inputs i
    ), physical as (
      select s.id map_id,b.id first_id,null::uuid second_id,b.normalized_booth_code code
      from singles s join public.event_booths b
        on (b.team_id,b.event_id,b.event_map_id,b.normalized_booth_code)=(p_team_id,p_event_id,s.id,s.code)
        and b.is_current_unit
      union
      select i.id,j.booth_a_id,j.booth_b_id,j.joined_code
      from inputs i cross join lateral private.match_map_joined_booth(p_team_id,p_event_id,i.id,i.rules,i.code) j
    ), ranked as (
      select p.*, p.map_id=any(preferred_ids) preferred,
        case when tier=2 then 'hall_stripped' when p.code=raw_code then 'exact' else 'tolerant' end reason
      from physical p order by preferred desc,p.map_id,p.first_id,p.second_id limit 3
    )
    select coalesce(jsonb_agg(r order by preferred desc,map_id,first_id,second_id),'[]') into hits from ranked r;
    exit when jsonb_array_length(hits)>0;
  end loop;

  if (jsonb_array_length(hits)=1 and (hint is null or (hits->0->>'preferred')::boolean))
    or ((hits->0->>'preferred')::boolean and not (hits->1->>'preferred')::boolean) then
    hit := hits->0;
    select jsonb_build_object('matched',true,'boothId',b.id,'joinedBoothId',hit->'second_id','boothCode',hit->>'code',
      'hallId',h.id,'hallName',h.name,'eventDay',m.event_day,'existingBoothName',c.booth_name,'candidates','[]'::jsonb,
      'existingBoothInfoUrl',case when hit->>'second_id' is null or j.id is not null
        then private.booth_group_info_url(p_team_id,p_event_id,coalesce(j.id,b.id)) end,
      'hasCatalogImages',case when hit->>'second_id' is null then jsonb_array_length(private.activity_booth_catalog_images(
        p_team_id,p_event_id,b.id,null,n.image_paths))>0 when j.id is not null then jsonb_array_length(
        private.activity_booth_catalog_images(p_team_id,p_event_id,b.id,j.id,j.image_paths))>0 else false end)
    into strict result from public.event_booths b
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)
      =(p_team_id,p_event_id,b.id,(hit->>'second_id')::uuid)
    left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,b.id)
      and ((hit->>'second_id' is null and c.joined_booth_id is null) or c.joined_booth_id=j.id)
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,b.id)
    where (b.team_id,b.event_id,b.id)=(p_team_id,p_event_id,(hit->>'first_id')::uuid) and b.is_current_unit;
    return result;
  end if;

  -- Rescue paths never authorize a match, even with a single result.
  parts := regexp_match(coalesce(stripped,lookup->>'cleanedCode') collate "C",
    '^('||private.map_prefix_pattern()||'|[ΛΔ〇01825⊂×])-?([0-9]+)([A-Za-z]?)$');
  if parts is null then
    parts := coalesce(private.explicit_joined_parts(coalesce(stripped,lookup->>'cleanedCode')),
      regexp_match(coalesce(stripped,lookup->>'cleanedCode') collate "C",
        '^([ΛΔ〇01825⊂×])-?([0-9]+)[aA](?:[+.·・/,、&-](?:(?:\1-?)?\2)?)?[bB]$'));
    pair := coalesce(cardinality(parts)=2,false);
    if pair then v_suffix := 'a'; end if;
  else
    v_suffix := nullif(lower(parts[3]),'');
  end if;
  if parts is not null and length(parts[2])<=16 then
    v_prefix := parts[1];
    v_number := parts[2]::bigint;
    alternatives := private.booth_homoglyph_prefixes(v_prefix);
  end if;

  with maps as materialized (
    select m.id,m.event_day,h.id hall_id,h.name hall_name,m.id=any(preferred_ids) preferred
    from public.event_maps m join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    where (m.team_id,m.event_id)=(p_team_id,p_event_id) and m.id=any(map_ids)
  ), visual as (
    select m.id map_id,b.id first_id,d.id second_id,
      case when pair then private.joined_booth_code(b.normalized_booth_code,b.unit_suffix,d.normalized_booth_code,d.unit_suffix)
        else b.normalized_booth_code end code, 'homoglyph' reason, 1 priority, 0::bigint distance
    from maps m
    join public.event_booths b on (b.team_id,b.event_id,b.event_map_id)=(p_team_id,p_event_id,m.id)
      and b.is_current_unit and b.unit_prefix=any(alternatives) and b.unit_number=v_number
      and (v_suffix is null or b.unit_suffix=v_suffix)
    left join public.event_booths d on pair and d.is_current_unit
      and (d.team_id,d.event_id,d.event_map_id,d.unit_prefix,d.unit_number,d.cell_key,d.unit_suffix)
        =(p_team_id,p_event_id,m.id,b.unit_prefix,v_number,b.cell_key,'b')
    where jsonb_array_length(hits)=0 and cardinality(alternatives)>0 and (not pair or d.id is not null)
    order by m.preferred desc,m.event_day,m.id,b.unit_prefix,b.unit_suffix,b.id limit 3
  ), circles as (
    select m.id map_id,b.id first_id,d.id second_id,
      case when d.id is null then b.normalized_booth_code else
        private.joined_booth_code(b.normalized_booth_code,b.unit_suffix,d.normalized_booth_code,d.unit_suffix) end code,
      'circle_lookup' reason, 2 priority, case when lower(c.booth_name)=circle then 0 else 1 end distance
    from private.activity_booth_circles c
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(c.team_id,c.event_id,c.event_booth_id) and b.is_current_unit
    join maps m on m.id=b.event_map_id
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.event_map_id,j.id,j.booth_a_id)
      =(p_team_id,p_event_id,m.id,c.joined_booth_id,b.id)
    left join public.event_booths d on (d.team_id,d.event_id,d.event_map_id,d.id)
      =(p_team_id,p_event_id,m.id,j.booth_b_id) and d.is_current_unit
    where jsonb_array_length(hits)<3 and circle is not null and (c.team_id,c.event_id)=(p_team_id,p_event_id)
      and (c.joined_booth_id is null or d.id is not null)
      and (lower(c.booth_name)=circle or (length(circle)>=2 and length(c.booth_name)>=2
        and (strpos(lower(c.booth_name),circle)>0 or strpos(circle,lower(c.booth_name))>0)))
    order by m.preferred desc,distance,m.event_day,m.id,b.id,d.id limit 3
  ), primary_choices as materialized (
    select x.map_id,x.first_id,x.second_id,x.code,x.reason,0 priority,0::bigint distance
    from jsonb_to_recordset(hits) x(map_id uuid,first_id uuid,second_id uuid,code text,reason text)
    union all select * from visual
    union all select * from circles
  ), nearby as (
    select m.id map_id,b.id first_id,null::uuid second_id,b.normalized_booth_code code,
      'nearby' reason, 3 priority,abs(b.unit_number-v_number) distance
    from maps m cross join lateral (
      select u.id,u.normalized_booth_code,u.unit_number,u.unit_suffix from public.event_booths u
      where (u.team_id,u.event_id,u.event_map_id)=(p_team_id,p_event_id,m.id)
        and u.is_current_unit and u.unit_prefix=v_prefix
        and u.unit_number between greatest(0,v_number-1) and v_number+1
      order by abs(u.unit_number-v_number),u.unit_number,u.unit_suffix,u.id limit 3
    ) b
    where jsonb_array_length(hits)=0 and v_number is not null and (select count(distinct (first_id,second_id)) from primary_choices)<3
    order by m.preferred desc,distance,m.event_day,m.id,b.unit_number,b.unit_suffix,b.id limit 3
  ), choices as (
    select * from primary_choices
    union all select * from nearby
  ), unique_choices as (
    select distinct on (first_id,second_id) * from choices
    order by first_id,second_id,priority
  ), top_three as (
    select u.*,m.hall_id,m.hall_name,m.event_day,m.preferred
    from unique_choices u join maps m on m.id=u.map_id
    order by priority,preferred desc,distance,event_day,hall_name,code,first_id,second_id limit 3
  )
  select coalesce(jsonb_agg(jsonb_build_object('boothId',t.first_id,'joinedBoothId',t.second_id,
    'hallId',t.hall_id,'hallName',t.hall_name,'eventDay',t.event_day,'boothCode',t.code,
    'existingBoothName',c.booth_name,'reason',t.reason)
    order by t.priority,t.preferred desc,t.distance,t.event_day,t.hall_name,t.code,t.first_id,t.second_id),'[]')
  into result from top_three t
  left join private.task_joined_booths j on (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)
    =(p_team_id,p_event_id,t.first_id,t.second_id)
  left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)
    =(p_team_id,p_event_id,t.first_id) and ((t.second_id is null and c.joined_booth_id is null) or c.joined_booth_id=j.id);
  return miss || jsonb_build_object('candidates',result);
end;
$$;

revoke all on function private.demand_booth_code(text,jsonb) from public, anon, authenticated, service_role;
revoke all on function private.explicit_joined_parts(text) from public, anon, authenticated, service_role;
revoke all on function private.clean_booth_lookup_input(text) from public, anon, authenticated, service_role;
revoke all on function private.booth_homoglyph_prefixes(text) from public, anon, authenticated, service_role;
revoke all on function private.resolve_booth_lookup(uuid,uuid,uuid,text,date,text,text,text,uuid) from public, anon, authenticated, service_role;

drop function if exists public.tweet_ai_match_booth(uuid, uuid, uuid, date, text, text, uuid);
create or replace function public.tweet_ai_match_booth(
  p_team_id uuid, p_event_id uuid, p_hall_id uuid default null, p_event_day date default null,
  p_booth_code text default null, p_actor_kind text default null, p_actor_user_id uuid default null,
  p_circle_name text default null
) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if p_team_id is null or p_event_id is null then raise exception 'Missing team or activity.' using errcode='22023'; end if;
  if p_actor_kind not in ('member','customer_portal') then
    raise exception 'Invalid AI actor kind.' using errcode='22023';
  end if;
  if p_actor_kind='member' then
    if p_actor_user_id is null then raise exception 'Provide the member.' using errcode='22023'; end if;
    if not exists(select from public.events where (team_id,id)=(p_team_id,p_event_id))
      or not exists(select from public.team_members where (team_id,user_id)=(p_team_id,p_actor_user_id) and status='active')
      or not (private.has_full_event_access(p_team_id,p_event_id,p_actor_user_id)
        or private.has_day_event_access(p_team_id,p_event_id,p_actor_user_id)) then
      raise exception 'This activity is unavailable.' using errcode='42501';
    end if;
  end if;
  return private.resolve_booth_lookup(p_team_id,p_event_id,p_hall_id,null,p_event_day,
    p_booth_code,p_circle_name,p_actor_kind,p_actor_user_id);
end;
$$;
revoke all on function public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.tweet_ai_match_booth(uuid,uuid,uuid,date,text,text,uuid,text) to service_role;

create or replace function public.ai_copilot_lookup_booth(
  p_team_id uuid, p_event_id uuid, p_event_day date default null, p_hall_name text default null,
  p_booth_code text default null, p_circle_name text default null
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  v_actor uuid := private.member_actor();
  result jsonb;
begin
  if p_team_id is null or p_event_id is null then raise exception 'Missing team or activity.' using errcode='22023'; end if;
  if not exists(select from public.events where (team_id,id)=(p_team_id,p_event_id))
    or not exists(select from public.team_members where (team_id,user_id)=(p_team_id,v_actor) and status='active')
    or not (private.has_full_event_access(p_team_id,p_event_id,v_actor)
      or private.has_day_event_access(p_team_id,p_event_id,v_actor)) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  result := private.resolve_booth_lookup(p_team_id,p_event_id,null,p_hall_name,p_event_day,
    p_booth_code,p_circle_name,'member',v_actor);
  return jsonb_build_object('matched',result->'matched','candidates',result->'candidates',
    'match',case when (result->>'matched')::boolean then result - 'candidates' - 'existingBoothInfoUrl' - 'hasCatalogImages' end);
end;
$$;
revoke all on function public.ai_copilot_lookup_booth(uuid,uuid,date,text,text,text) from public, anon, authenticated, service_role;
grant execute on function public.ai_copilot_lookup_booth(uuid,uuid,date,text,text,text) to authenticated;

notify pgrst, 'reload schema';
commit;
