-- Derive small, indexed values at publication time. The existing statement-level
-- event_booth_snapshot and event_booth_snapshot_update checks already require each
-- new/changed booth to match the published unit (including its geometry).
alter table public.event_maps add column numbering_rules jsonb;
alter table public.event_booths add column is_current_unit boolean not null default true;

-- Both tables are locked for the whole migration. Only the one-time backfill
-- bypasses immutability; do not run per-row snapshot validation on historical rows.
alter table public.event_maps disable trigger event_map_immutable;
update public.event_maps set numbering_rules = template_snapshot->'rules';
alter table public.event_maps enable trigger event_map_immutable;

alter table public.event_booths disable trigger event_booth_immutable;
alter table public.event_booths disable trigger event_booth_snapshot_update;
with units as materialized (
  select m.team_id, m.event_id, m.id map_id, u->>'cellId' cell_key, u->>'suffix' suffix, u->>'code' code
  from public.event_maps m cross join lateral jsonb_array_elements(m.template_snapshot->'units') u
)
update public.event_booths b set is_current_unit = false
where not exists (
  select from units u where (u.team_id,u.event_id,u.map_id,u.cell_key,u.suffix,u.code) =
    (b.team_id,b.event_id,b.event_map_id,b.cell_key,b.unit_suffix,b.normalized_booth_code)
);
alter table public.event_booths enable trigger event_booth_snapshot_update;
alter table public.event_booths enable trigger event_booth_immutable;

-- Trigger names sort after event_map_copy and event_map_replace_copy. A replacement
-- writes template_version_id; the copy trigger supplies the actual snapshot.
create function private.sync_event_map_numbering_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.numbering_rules := new.template_snapshot->'rules';
  return new;
end;
$$;
revoke all on function private.sync_event_map_numbering_rules() from public, anon, authenticated, service_role;
create trigger event_map_sync_numbering_rules
  before insert or update of template_snapshot, template_version_id on public.event_maps
  for each row execute function private.sync_event_map_numbering_rules();

create or replace function private.task_entry_current_booth(p_booth public.event_booths, p_map public.event_maps)
returns boolean language sql stable strict set search_path = '' as $$
  select p_booth.is_current_unit
    and (p_booth.team_id,p_booth.event_id,p_booth.event_map_id) = (p_map.team_id,p_map.event_id,p_map.id);
$$;

-- event_map_replacement_plan binds only units present in the previous snapshot.
-- replace_event_map deletes unbound rows (including legacy non-units), updates
-- bound current rows and inserts new current units. Detach deletes the rows
-- themselves. No extra per-row snapshot scan or second sync table is needed.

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
  and matched.normalized_booth_code=coalesce(private.demand_booth_code(t.field_location_code,target_map.numbering_rules),t.field_location_code)
left join private.task_joined_booths j on (j.team_id,j.event_id,j.id,j.event_map_id)=(t.team_id,t.event_id,
  case when t.field_location_code is null then r.joined_booth_id else t.field_joined_booth_id end,
  case when t.field_location_code is null then original_map.id else target_map.id end)
left join public.event_booths joined_a on (joined_a.team_id,joined_a.event_id,joined_a.id)=(j.team_id,j.event_id,j.booth_a_id)
left join public.event_booths joined_b on (joined_b.team_id,joined_b.event_id,joined_b.id)=(j.team_id,j.event_id,j.booth_b_id);

-- Only cast canonical UUID captures on the parameter side. Invalid paths produce NULL.

CREATE OR REPLACE FUNCTION private.task_entry_image_path(p_path text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
  select regexp_match(p_path collate "C",'^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/(?:field/)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|note)/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(jpg|jpeg|png|webp|heic|heif)$');
$function$;

CREATE OR REPLACE FUNCTION private.field_demand_image_path(p_path text)
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
  select coalesce(regexp_match(p_path collate "C",'^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.(jpg|jpeg|png|webp|heic|heif)$'),
    case when parts[4]<>'note' then array[parts[1],parts[2],parts[4],parts[5],parts[6],parts[7]] end)
  from private.task_entry_image_path(p_path) as staged(parts);
$function$;

CREATE OR REPLACE FUNCTION private.field_demand_image_allowed(p_path text, p_write boolean)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with portal as (select private.customer_portal_demand_image_path(p_path) parts),
  staged as (select private.task_entry_image_path(p_path) parts),
  task_path as (select private.field_demand_image_path(p_path) parts)
  select case
    when (select parts from portal) is not null then
      not p_write and (exists(
        select 1 from portal
        join public.booth_tasks t on t.team_id = parts[1]::uuid and t.event_id = parts[2]::uuid
        join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
        where t.archived_at is null and l.archived_at is null
          and t.field_product_images <> '[]'::jsonb and t.field_product_images ? p_path
          and private.my_event_day_operation(l.team_id, l.event_id, l.event_day))
        or exists(select from portal join private.booth_task_notes n on (n.team_id,n.event_id)=(parts[1]::uuid,parts[2]::uuid)
          where n.image_paths ? p_path and private.my_event_day_operation(n.team_id,n.event_id,
            private.event_booth_day(n.team_id,n.event_id,n.event_booth_id)))
        or exists(select from portal join private.task_joined_booths j on (j.team_id,j.event_id)=(parts[1]::uuid,parts[2]::uuid)
          where j.image_paths ? p_path and private.my_event_day_operation(j.team_id,j.event_id,
            private.event_booth_day(j.team_id,j.event_id,j.booth_a_id))))
    when p_write and (select parts from staged) is not null then exists(
      select 1 from staged
      join public.event_booths b on b.team_id=parts[1]::uuid and b.event_id=parts[2]::uuid and b.id=parts[3]::uuid
      join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
      join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
      join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
      where parts[5]=(select auth.uid())::text and private.my_event_day_operation(b.team_id,b.event_id,m.event_day)
        and private.can_manage_event(b.team_id,b.event_id) and private.task_entry_day_open(b.team_id,b.event_id,m.event_day)
        and b.is_current_unit)
    when not p_write and (select parts[4] from staged)='note' then exists(
      select 1 from staged
      join private.booth_task_notes n on n.team_id=parts[1]::uuid and n.event_id=parts[2]::uuid and n.event_booth_id=parts[3]::uuid
      where n.image_paths ? p_path
        and private.my_event_day_operation(n.team_id,n.event_id,private.event_booth_day(n.team_id,n.event_id,n.event_booth_id)))
      or exists(select 1 from staged
        join private.task_joined_booths j on j.team_id=parts[1]::uuid and j.event_id=parts[2]::uuid and j.booth_a_id=parts[3]::uuid
        where j.image_paths ? p_path
          and private.my_event_day_operation(j.team_id,j.event_id,private.event_booth_day(j.team_id,j.event_id,j.booth_a_id)))
    when p_write then exists(select 1 from task_path
      join private.field_task_locations l on l.team_id=parts[1]::uuid and l.event_id=parts[2]::uuid and l.task_id=parts[3]::uuid
      where l.archived_at is null and parts[4]=(select auth.uid())::text
        and private.my_event_day_operation(l.team_id,l.event_id,l.event_day))
    else exists(select 1 from task_path
      join public.booth_tasks t on t.id=parts[3]::uuid and t.team_id=parts[1]::uuid and t.event_id=parts[2]::uuid
      join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
      left join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
      where (l.archived_at is null and l.task_id is not null
        and private.my_event_day_operation(l.team_id,l.event_id,l.event_day)
        and coalesce(t.field_product_images,case when r.customer_demand_id is not null then t.field_request_images end) ? p_path)
      or (r.customer_demand_id is null and t.field_request_images ? p_path
        and private.my_event_day_operation(t.team_id,t.event_id,private.event_booth_day(t.team_id,t.event_id,t.event_booth_id))
        and not exists(select 1 from private.activity_booth_catalog_exclusions e
          where (e.team_id,e.event_id,e.event_booth_id)=(t.team_id,t.event_id,t.event_booth_id)
            and e.joined_booth_id is not distinct from r.joined_booth_id and e.image_refs ? p_path)))
  end;
$function$;

CREATE OR REPLACE FUNCTION private.can_upload_temporary_product_image(p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists(select 1 from private.task_entry_image_path(p_path) staged(parts)
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(parts[1]::uuid,parts[2]::uuid,parts[3]::uuid)
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    where split_part(p_path,'/',4)='field' and parts[4]<>'note' and parts[5]=(select auth.uid())::text and private.my_event_day_operation(b.team_id,b.event_id,m.event_day)
      and private.task_entry_day_open(b.team_id,b.event_id,m.event_day) and b.is_current_unit)
$function$;

CREATE OR REPLACE FUNCTION private.can_read_order_note_image(p_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with image as (select coalesce(private.customer_portal_demand_image_path(p_path),
    regexp_match(p_path collate "C", '^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/')) as parts)
  select exists(
    select 1 from image cross join public.booth_tasks t
    join private.field_task_locations l on (l.team_id, l.event_id, l.task_id) = (t.team_id, t.event_id, t.id)
    where (t.team_id,t.event_id) = (parts[1]::uuid,parts[2]::uuid)
      and t.field_order_note_images <> '[]'::jsonb and t.field_order_note_images ? p_path
      and t.archived_at is null and private.my_event_day_operation(t.team_id, t.event_id, l.event_day)
  );
$function$;

CREATE OR REPLACE FUNCTION private.match_map_single_code(p_team uuid, p_event uuid, p_map_id uuid, p_rules jsonb, p_code text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE STRICT
 SET search_path TO ''
AS $function$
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
      and b.is_current_unit and b.normalized_booth_code in (v_parts[1]||v_sep||v_parts[2],
        v_parts[1]||v_sep||lpad(v_number,greatest(length(v_number),v_width),'0'))
    order by (b.normalized_booth_code=v_parts[1]||v_sep||v_parts[2]) desc limit 1);
end;
$function$;

CREATE OR REPLACE FUNCTION private.match_map_joined_booth(p_team uuid, p_event uuid, p_map_id uuid, p_rules jsonb, p_code text)
 RETURNS TABLE(booth_a_id uuid, booth_b_id uuid, joined_code text)
 LANGUAGE plpgsql
 STABLE STRICT
 SET search_path TO ''
AS $function$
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
    where b.is_current_unit and (b.team_id,b.event_id,b.event_map_id,b.normalized_booth_code)=(p_team,p_event,p_map_id,v_single)) then return; end if;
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
      and a.is_current_unit and b.is_current_unit;
end;
$function$;

CREATE OR REPLACE FUNCTION public.tweet_ai_match_booth(p_team_id uuid, p_event_id uuid, p_hall_id uuid DEFAULT NULL::uuid, p_event_day date DEFAULT NULL::date, p_booth_code text DEFAULT NULL::text, p_actor_kind text DEFAULT NULL::text, p_actor_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  miss constant jsonb:=jsonb_build_object('matched',false,'boothId',null,'joinedBoothId',null,'hallId',null,
    'hallName',null,'eventDay',null,'boothCode',null,'existingBoothName',null,'existingBoothInfoUrl',null,'hasCatalogImages',false);
  hit record; result jsonb;
begin
  if p_team_id is null or p_event_id is null then raise exception 'Missing team or activity.' using errcode='22023'; end if;
  if p_actor_kind not in ('member','customer_portal') then raise exception 'Invalid AI actor kind.' using errcode='22023'; end if;
  if p_actor_kind='member' then
    if p_actor_user_id is null then raise exception 'Provide the member.' using errcode='22023'; end if;
    if not exists(select from public.events where (team_id,id)=(p_team_id,p_event_id))
      or not exists(select from public.team_members where (team_id,user_id)=(p_team_id,p_actor_user_id) and status='active')
      or not (private.has_full_event_access(p_team_id,p_event_id,p_actor_user_id)
        or private.has_day_event_access(p_team_id,p_event_id,p_actor_user_id)) then
      raise exception 'This activity is unavailable.' using errcode='42501';
    end if;
  end if;
  if nullif(btrim(p_booth_code),'') is null then return miss; end if;
  with inputs(code) as (
    values (btrim(p_booth_code)),
      (translate(regexp_replace(normalize(p_booth_code,NFKC),'[[:space:]　]+','','g'),'‐‑‒–—―−﹣－','---------'))
  ), candidates(code) as (
    select code from inputs
    union select regexp_replace(code collate "C",'^('||private.map_prefix_pattern()||')(-?)([0-9])',
      case when code collate "C" ~ ('^'||private.map_prefix_pattern()||'-') then '\1\3' else '\1-\3' end)
      from inputs
  ), maps as materialized (
    select m.id,m.hall_id,m.event_day,m.numbering_rules rules,h.name hall_name from public.event_maps m
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id) and h.archived_at is null
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id) and v.archived_at is null
    where (m.team_id,m.event_id)=(p_team_id,p_event_id) and (p_hall_id is null or m.hall_id=p_hall_id)
      and (p_event_day is null or m.event_day=p_event_day)
      and (p_actor_kind is distinct from 'member' or private.can_operate_event_day(p_team_id,p_event_id,p_actor_user_id,m.event_day))
  ), singles as materialized (
    -- Compute at most two keys per map/input BEFORE joining any booths.
    select m.id, m.hall_id, m.hall_name, m.event_day, candidate.code
    from maps m cross join candidates c cross join lateral (values
      (private.demand_booth_code(c.code,m.rules)),
      (private.match_map_single_code(p_team_id,p_event_id,m.id,m.rules,c.code))
    ) candidate(code)
  ), matches as (
    select b.id first_id,null::uuid second_id,b.normalized_booth_code code,s.hall_id,s.hall_name,s.event_day
    from singles s join public.event_booths b
      on (b.team_id,b.event_id,b.event_map_id,b.normalized_booth_code)=(p_team_id,p_event_id,s.id,s.code)
      and b.is_current_unit
    union
    select j.booth_a_id,j.booth_b_id,j.joined_code,maps.hall_id,hall_name,maps.event_day from maps cross join candidates c
    cross join lateral private.match_map_joined_booth(p_team_id,p_event_id,maps.id,rules,c.code) j
  )
  select *,count(*) over() hits into hit from matches limit 1;
  if not found or hit.hits<>1 then return miss; end if;
  select jsonb_build_object('matched',true,'boothId',hit.first_id,'joinedBoothId',hit.second_id,'boothCode',hit.code,
    'hallId',hit.hall_id,'hallName',hit.hall_name,'eventDay',hit.event_day,'existingBoothName',c.booth_name,
    'existingBoothInfoUrl',case when hit.second_id is null or j.id is not null
      then private.booth_group_info_url(p_team_id,p_event_id,coalesce(j.id,b.id)) end,
    'hasCatalogImages',case when hit.second_id is null then jsonb_array_length(private.activity_booth_catalog_images(
      p_team_id,p_event_id,b.id,null,n.image_paths))>0 when j.id is not null then jsonb_array_length(
      private.activity_booth_catalog_images(p_team_id,p_event_id,b.id,j.id,j.image_paths))>0 else false end)
    into strict result from public.event_booths b
    left join private.task_joined_booths j on (j.team_id,j.event_id,j.booth_a_id,j.booth_b_id)=(p_team_id,p_event_id,b.id,hit.second_id)
    left join private.activity_booth_circles c on (c.team_id,c.event_id,c.event_booth_id)=(p_team_id,p_event_id,b.id)
      and ((hit.second_id is null and c.joined_booth_id is null) or c.joined_booth_id=j.id)
    left join private.booth_task_notes n on (n.team_id,n.event_id,n.event_booth_id)=(p_team_id,p_event_id,b.id)
    where b.id=hit.first_id;
  return result;
end $function$;

CREATE OR REPLACE FUNCTION private.list_hall_map_backgrounds(p_team_id uuid, p_hall_id uuid)
 RETURNS TABLE(image_hash text, image_path text, background jsonb, saved_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform private.member_actor();
  if not private.map_asset_capability(p_team_id,null,'read') or not exists(
    select 1 from public.halls h where (h.team_id,h.id)=(p_team_id,p_hall_id) and h.archived_at is null
  ) then
    raise exception 'The hall background library is unavailable.' using errcode='42501';
  end if;
  return query
    select distinct on (v.image_hash) v.image_hash,v.image_path,
      case when n.name is null then coalesce(v.file_summary,v.file)->'background'
        else jsonb_set(coalesce(v.file_summary,v.file)->'background','{name}',to_jsonb(n.name)) end, v.saved_at
      from private.map_draft_versions v
      join private.map_drafts d on (d.team_id,d.id)=(v.team_id,v.draft_id)
      join private.media_storage_objects o on o.bucket_id='stallrun-map-drafts' and o.name=v.image_path
      left join private.hall_map_background_names n
        on (n.team_id,n.hall_id,n.image_hash)=(v.team_id,v.hall_id,v.image_hash)
      where (v.team_id,v.hall_id)=(p_team_id,p_hall_id) and d.event_id is null
        and v.image_hash is not null and coalesce(v.file_summary,v.file) ? 'background'
        and private.map_asset_image_matches(v.image_path,p_team_id,null,v.image_hash)
        and o.archived_at is null and not coalesce(o.is_delete_marker,false)
        and o.metadata->>'mimetype' in ('image/png','image/jpeg','image/webp')
        and case when jsonb_typeof(o.metadata->'size')='number' then (o.metadata->>'size')::numeric between 1 and 20971520 else false end
        and not exists(select 1 from private.hall_map_background_removals r
          where (r.team_id,r.hall_id,r.image_hash)=(v.team_id,v.hall_id,v.image_hash))
      order by v.image_hash,v.saved_at desc,v.draft_id,v.revision desc;
end;
$function$;

-- Page and deduplicate task catalogs, resolve active customer names as a set,
-- and avoid repeating the receipt scans for each member of a shared purchase.
CREATE OR REPLACE FUNCTION private.list_demand_tasks_before_order_notes(p_team_id uuid, p_event_id uuid, p_after uuid)
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid := private.member_actor();
begin
  if not private.has_full_event_access(p_team_id,p_event_id,v_user)
    and not private.has_day_event_access(p_team_id,p_event_id,v_user) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return query
    -- Filter and paginate before the image joins. An inaccessible/archived task
    -- must not consume a page slot, even when the cursor points into another day.
    with page as materialized (
      select l.*, private.can_operate_event_day(l.team_id,l.event_id,v_user,
        private.event_booth_day(l.team_id,l.event_id,l.source_booth_id)) as can_read_source
      from private.field_task_locations l
      where (l.team_id,l.event_id)=(p_team_id,p_event_id)
        and (p_after is null or l.task_id > p_after) and l.archived_at is null
        and private.can_operate_event_day(l.team_id,l.event_id,v_user,l.event_day)
      order by l.task_id limit 100
    ), catalogs as materialized (
      select k.mapped_booth_id,k.joined_booth_id,
        private.activity_booth_catalog_images(p_team_id,p_event_id,k.mapped_booth_id,k.joined_booth_id,
          case when k.joined_booth_id is not null then j.image_paths else b.image_paths end) as images
      from (select distinct mapped_booth_id,joined_booth_id from page) k
      left join private.task_joined_booths j on (j.team_id,j.event_id,j.id)=(p_team_id,p_event_id,k.joined_booth_id)
      left join private.booth_task_notes b on k.joined_booth_id is null
        and (b.team_id,b.event_id,b.event_booth_id)=(p_team_id,p_event_id,k.mapped_booth_id)
    ), labels as materialized (select * from private.event_customer_identities_map(p_team_id,p_event_id))
    select jsonb_build_object(
      'taskId',t.id,'taskVersion',t.version::text,'requestId',r.id,'eventBoothId',l.booth_group_id,'eventMapId',coalesce(l.map_id::text,''),
      'boothIsMapped',l.mapped_booth_id is not null,'eventDay',l.event_day,'venueName',v.name,'hallName',h.name,
      'boothCode',l.booth_code,'boothName',circle.booth_name,'sourceSystem',coalesce(c.source_system,r.source_system),
      'sourceType',r.source_type,'externalOrderId',r.external_order_id,'externalItemId',r.external_item_id,
      'customerRef',coalesce(c.customer_ref,r.id::text),
      'customerName',coalesce(labels.display_name,'未指定客户'),'itemName',effective.item_name,'quantityRequested',effective.quantity_requested,'unitLabel',coalesce(r.unit_label,'件'),
      'maxUnitPriceMinor',effective.max_unit_price_minor,'priority',effective.priority,'note',effective.note,
      'requestImage',case when r.customer_demand_id is not null then private.task_product_images(t,r)
        when l.can_read_source
        then private.field_demand_image_projection(r.request_images,t.field_request_images) else '[]'::jsonb end,
      'productImages',private.task_product_images(t,r),
      'catalogImages',catalog.images,
      'boothPhoto',null,
      'boothCustomerNote',coalesce(jn.note,n.note),'boothImage',case when l.can_read_source then coalesce(jd.images,d.images,'[]'::jsonb) else '[]'::jsonb end,
      'boothURL',effective_url.value,
      'boothInfoUrl',effective_url.value,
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
    left join labels on labels.customer_id=effective.customer_id
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
    join page l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    join catalogs catalog on catalog.mapped_booth_id is not distinct from l.mapped_booth_id
      and catalog.joined_booth_id is not distinct from l.joined_booth_id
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
    left join public.event_booths mapped_booth on l.joined_booth_id is null
      and (mapped_booth.team_id,mapped_booth.event_id,mapped_booth.id)=(l.team_id,l.event_id,l.mapped_booth_id)
    left join private.demand_booth_details mapped_d on l.joined_booth_id is null
      and (mapped_d.team_id,mapped_d.event_id,mapped_d.event_booth_id)=(l.team_id,l.event_id,l.mapped_booth_id)
    left join private.demand_joined_booth_details mapped_jd on (mapped_jd.team_id,mapped_jd.event_id,mapped_jd.joined_booth_id)
      =(l.team_id,l.event_id,l.joined_booth_id)
    cross join lateral (
      select case
        when l.joined_booth_id is not null then
          private.effective_booth_info_url(joined_note.info_url,joined_note.info_url_cleared,mapped_jd.booth_url)
        when l.mapped_booth_id is not null then
          private.effective_booth_info_url(mapped_booth.info_url,mapped_booth.info_url_cleared,mapped_d.booth_url)
        else null
      end value
    ) effective_url
    where (t.team_id,t.event_id)=(p_team_id,p_event_id)
    order by t.id;
end;
$function$;

CREATE OR REPLACE FUNCTION private.list_demand_tasks(p_team_id uuid, p_event_id uuid, p_after uuid)
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- An imported note can still belong to an inactive customer. Only active
  -- customers inherit collision suffixes; retain the event-specific base name for others.
  with labels as materialized (
    select customer_id, display_name from private.event_customer_identities_map(p_team_id,p_event_id)
  )
  select row.value || jsonb_build_object('boothCustomerNote',note.text,
      'orderNoteImages',private.field_demand_image_projection('[]',t.field_order_note_images))
    || jsonb_strip_nulls(jsonb_build_object('orderNoteCustomerId',
      case when edit.source_request_id is null then r.customer_id else edit.customer_id end))
    || case when owner.id is not null and (note.text is not null or coalesce(ji.images,i.images) is not null) then
      jsonb_build_object('importedOrderNote',jsonb_build_object('customerId',owner.id,'customerName',coalesce(labels.display_name,identity_name.base_name,owner.display_name),
        'text',coalesce(note.text,''),'images',case when private.can_operate_event_day(p_team_id,p_event_id,
          private.member_actor(),private.event_booth_day(p_team_id,p_event_id,r.event_booth_id))
          then coalesce(ji.images,i.images,'[]') else '[]'::jsonb end)) else '{}'::jsonb end
  from private.list_demand_tasks_before_order_notes(p_team_id,p_event_id,p_after) with ordinality row(value,position)
  join public.booth_tasks t on (t.team_id,t.event_id,t.id)=(p_team_id,p_event_id,(row.value->>'taskId')::uuid)
  join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
  left join private.task_booth_request_edits edit on (edit.team_id,edit.event_id,edit.source_request_id)=(r.team_id,r.event_id,r.id)
  left join private.demand_customers owner on (owner.team_id,owner.id)=(r.team_id,coalesce(edit.imported_note_customer_id,r.customer_id))
  left join labels on labels.customer_id=owner.id
  left join private.event_customer_identities identity_name on (identity_name.team_id,identity_name.event_id,identity_name.customer_id)
    =(p_team_id,p_event_id,owner.id)
  left join private.demand_booth_customer_notes n on r.joined_booth_id is null
    and (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(r.team_id,r.event_id,r.event_booth_id,edit.imported_note_customer_id)
  left join private.demand_joined_booth_customer_notes jn on (jn.team_id,jn.event_id,jn.joined_booth_id,jn.customer_id)
    =(r.team_id,r.event_id,r.joined_booth_id,edit.imported_note_customer_id)
  cross join lateral (select case when edit.imported_note_customer_id is null then row.value->>'boothCustomerNote'
    else coalesce(jn.note,n.note) end as text) note
  left join private.demand_order_note_images i on r.joined_booth_id is null
    and (i.team_id,i.event_id,i.booth_id,i.customer_id)=(r.team_id,r.event_id,r.event_booth_id,r.customer_id)
  left join private.demand_joined_order_note_images ji on (ji.team_id,ji.event_id,ji.joined_booth_id,ji.customer_id)
    =(r.team_id,r.event_id,r.joined_booth_id,r.customer_id)
  order by row.position;
$function$;

CREATE OR REPLACE FUNCTION private.field_reconciliation_request_report(p_team_id uuid, p_event_id uuid, p_event_day date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := private.member_actor();
  v_event public.events%rowtype;
  v_full boolean := private.has_full_event_access(p_team_id,p_event_id,v_user);
  v_lines jsonb;
begin
  if (v_full is not true and private.has_day_event_access(p_team_id,p_event_id,v_user) is not true)
    or (p_event_day is not null and private.can_operate_event_day(p_team_id,p_event_id,v_user,p_event_day) is not true) then
    raise exception 'The activity day is unavailable.' using errcode='42501';
  end if;
  select * into strict v_event from public.events e where (e.team_id,e.id)=(p_team_id,p_event_id);

  with labels as materialized (
    select customer_id, display_name from private.event_customer_identities_map(p_team_id,p_event_id)
  ), day_numbers as materialized (
    select d.day,row_number() over (order by d.day)::integer as day_number,
      v_full or private.can_operate_event_day(p_team_id,p_event_id,v_user,d.day) as can_read
      from public.event_days d where (d.team_id,d.event_id)=(p_team_id,p_event_id)
  ), ledger_lines as (
    select r.id,t.id task_id,coalesce(l.booth_group_id,b.id) booth_id,case when l.task_id is not null then l.event_day else m.event_day end event_day,d.day_number,v.name venue,h.name hall,
      coalesce(l.booth_code,b.normalized_booth_code,r.requested_booth_code) booth_code,circle.booth_name,
      case
        when eff_joined.id is not null then
          private.effective_booth_info_url(eff_joined.info_url,eff_joined.info_url_cleared,eff_jd.booth_url)
        when eff_booth.id is not null then
          private.effective_booth_info_url(eff_booth.info_url,eff_booth.info_url_cleared,eff_d.booth_url)
        else null
      end booth_info_url,
      effective.item_name,r.unit_label,effective.quantity_requested,prices.reference_price_minor,
      case when effective.quantity_requested=0 then 0 else effective.quantity_requested::numeric*prices.reference_price_minor end planned,
      coalesce(labels.display_name,identity_name.base_name,c.display_name) customer_name,c.customer_ref,c.source_system,p.id purchase_id,head.revision review_revision,
      coalesce(root.recorded_by,p.recorded_by) buyer_id,buyer.display_name buyer_name,
      coalesce(root.recorded_at,p.recorded_at) bought_at,
      confirmed.actor_id recorder_id,recorder.display_name recorder_name,confirmed.created_at reconciled_at,
      coalesce(confirmed.quantity,p.quantity) quantity,
      case when confirmed.revision is not null then confirmed.unit_price_minor else p.unit_price_minor end unit_price,
      case when confirmed.revision is not null then confirmed.amount_minor else p.amount_minor end actual,
      coalesce(confirmed.result_status,p.result_status) result_status,coalesce(confirmed.note,p.note) note,
      case when head.action='propose' then jsonb_build_object(
        'quantity',head.quantity,'unitPriceMinor',head.unit_price_minor,'amountMinor',head.amount_minor::text,
        'resultStatus',head.result_status,'note',head.note,'actorName',proposer.display_name,
        'proposedAt',head.created_at) end proposal
    from public.source_requests r
    join private.task_booth_effective_requests effective on (effective.team_id,effective.event_id,effective.id)=(r.team_id,r.event_id,r.id)
    cross join lateral (select case when effective.has_reference_price then effective.reference_unit_price_minor
      else effective.max_unit_price_minor end reference_price_minor) prices
    left join public.booth_tasks t on (t.team_id,t.event_id,t.source_request_id)=(r.team_id,r.event_id,r.id)
    left join private.field_task_locations l on (l.team_id,l.event_id,l.task_id)=(t.team_id,t.event_id,t.id)
    left join public.event_booths b on (b.team_id,b.event_id,b.id)=(r.team_id,r.event_id,r.event_booth_id)
    left join private.activity_booth_circles circle
      on (circle.team_id,circle.event_id,circle.event_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
      and circle.joined_booth_id is not distinct from
        (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join public.event_booths eff_booth
      on (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end) is null
      and (eff_booth.team_id,eff_booth.event_id,eff_booth.id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
    left join private.demand_booth_details eff_d
      on (case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end) is null
      and (eff_d.team_id,eff_d.event_id,eff_d.event_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.mapped_booth_id else b.id end)
    left join private.task_joined_booths eff_joined
      on (eff_joined.team_id,eff_joined.event_id,eff_joined.id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join private.demand_joined_booth_details eff_jd
      on (eff_jd.team_id,eff_jd.event_id,eff_jd.joined_booth_id)
        =(r.team_id,r.event_id,case when l.task_id is not null then l.joined_booth_id else r.joined_booth_id end)
    left join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    left join day_numbers d on d.day=(case when l.task_id is not null then l.event_day else m.event_day end)
    left join public.halls h on (h.team_id,h.id)=(r.team_id,coalesce(l.hall_id,m.hall_id))
    left join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_customers c on (c.team_id,c.id)=(r.team_id,effective.customer_id)
    left join labels on labels.customer_id=c.id
    left join private.event_customer_identities identity_name on (identity_name.team_id,identity_name.event_id,identity_name.customer_id)
      =(p_team_id,p_event_id,c.id)
    left join private.field_latest_purchases(p_team_id,p_event_id) p on p.task_id=t.id
    left join public.purchase_records root on (root.team_id,root.event_id,root.source_request_id)=(r.team_id,r.event_id,r.id)
      and root.supersedes_record_id is null
    left join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,coalesce(root.recorded_by,p.recorded_by))
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
      order by x.revision desc limit 1
    ) head on true
    left join lateral (
      select x.* from private.field_reconciliation_entries x
      where (x.team_id,x.event_id,x.task_id,x.purchase_record_id)=(r.team_id,r.event_id,t.id,p.id)
        and x.action='confirm'
      order by x.revision desc limit 1
    ) confirmed on true
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    where (r.team_id,r.event_id)=(p_team_id,p_event_id)
      and l.archived_at is null
      and (p_event_day is null or d.day=p_event_day)
      and (v_full or d.can_read)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'requestId',l.id,'taskId',l.task_id,'boothId',l.booth_id,'boothCode',l.booth_code,'boothName',l.booth_name,'boothInfoUrl',l.booth_info_url,
    'eventDay',l.event_day,'dayNumber',l.day_number,'venueName',l.venue,'hallName',l.hall,
    'itemName',l.item_name,'unitLabel',l.unit_label,'quantityRequested',l.quantity_requested,
    'referencePriceMinor',l.reference_price_minor,'plannedMinor',l.planned::text,
    'actualMinor',l.actual::text,'correctionMinor',(l.actual-l.planned)::text,
    'quantity',l.quantity,'unitPriceMinor',l.unit_price,'resultStatus',l.result_status,'note',l.note,
    'customerName',l.customer_name,'customerRef',l.customer_ref,'customerSource',l.source_system,
    'purchaseId',l.purchase_id,'buyerId',l.buyer_id,'buyerName',l.buyer_name,'boughtAt',l.bought_at,
    'recorderId',l.recorder_id,'recorderName',l.recorder_name,'reconciledAt',l.reconciled_at,
    'reviewRevision',l.review_revision::text,'proposal',l.proposal
  ) order by l.event_day,l.venue,l.hall,l.booth_code,l.booth_id,l.item_name,l.id),'[]'::jsonb)
  into v_lines from ledger_lines l;
  return jsonb_build_object('eventName',v_event.name,'revision',v_event.last_revision::text,'lines',v_lines);
end;
$function$;

CREATE OR REPLACE FUNCTION private.field_reconciliation_report(p_team_id uuid, p_event_id uuid, p_event_day date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid:=private.member_actor(); base jsonb:=private.field_reconciliation_request_report(p_team_id,p_event_id,p_event_day); merchandise jsonb; expenses jsonb; unallocated_lines jsonb;
begin
  -- Resolve each visible receipt once, even when several lines share its products.
  with entries as materialized (
    select line,ord,m.receipt_id,m.product_key,m.quantity
    from jsonb_array_elements(base->'lines') with ordinality x(line,ord)
    left join private.field_booth_purchase_members m on m.task_id=(line->>'taskId')::uuid and m.active
      and (m.quantity is null or m.purchase_id=(line->>'purchaseId')::uuid)
  ), receipts as materialized (
    select r.id,r.amount_source,r.amount_minor,r.products
    from (select distinct receipt_id from entries where receipt_id is not null) requested
    join private.field_booth_purchase_receipts r on r.id=requested.receipt_id
    where (r.team_id,r.event_id)=(p_team_id,p_event_id) and private.can_operate_event_day(r.team_id,r.event_id,actor,r.event_day)
  ), totals as (
    select other.receipt_id,other.product_key,sum(other.requested) requested,
      count(*) filter(where other.active and other.quantity is null) pending
    from receipts r join private.field_booth_purchase_members other on other.receipt_id=r.id
    group by other.receipt_id,other.product_key
  ), products as materialized (
    select r.id,product->>'key' as product_key,product as p
    from receipts r cross join lateral jsonb_array_elements(r.products) product
  )
  select coalesce(jsonb_agg(case when r.id is null then line else line||jsonb_build_object('boothPricing',jsonb_build_object(
      'receiptId',r.id,'amountSource',r.amount_source,'productKey',m.product_key,'productRequestedQuantity',members.requested,
      'pendingRequestCount',case when m.quantity is null then members.pending else 0 end,'receiptAmountMinor',r.amount_minor,'productQuantity',p->'quantity',
      'productAmountMinor',p->'amountMinor','pendingAllocation',m.quantity is null,
      'referenceUnitPriceMinor',(p->>'key')::jsonb->1)||case when r.amount_source is not null then
        jsonb_build_object('actualUnitPriceMinor',p->'actualUnitPriceMinor') else '{}'::jsonb end) end order by ord),'[]'::jsonb) into merchandise
    from entries m
    left join receipts r on r.id=m.receipt_id
    left join totals members on (members.receipt_id,members.product_key)=(r.id,m.product_key)
    left join products item on (item.id,item.product_key)=(r.id,m.product_key);
  select coalesce(jsonb_agg(jsonb_build_object('requestId',r.id,'taskId',r.id,'boothExpenseId',r.id,'boothId',r.booth_group_id,'boothCode',r.booth_code,
    'boothInfoUrl',private.booth_group_info_url(r.team_id,r.event_id,r.booth_group_id),
    'eventDay',r.event_day,'dayNumber',case when r.event_day is not null then (select count(*) from public.event_days d
      where (d.team_id,d.event_id)=(r.team_id,r.event_id) and d.day<=r.event_day) end,
    'venueName',v.name,'hallName',h.name,'itemName','摊位费用','unitLabel','笔','quantityRequested',0,'referencePriceMinor',0,'plannedMinor','0',
    'actualMinor',a.amount::text,'correctionMinor',a.amount::text,'unitPriceMinor',a.amount,'quantity',1,'resultStatus','purchased',
    'customerName',null,'customerRef',null,'customerSource',null,'purchaseId',r.id,'buyerId',r.actor_id,'buyerName',buyer.display_name,'boughtAt',r.created_at,
    'recorderId',confirmed.actor_id,'recorderName',recorder.display_name,'reconciledAt',confirmed.created_at,'reviewRevision',head.revision::text,
    'originalReceiptAmountMinor',r.amount_minor,'note',coalesce(confirmed.note,r.note),'proposal',case when head.action='propose' then jsonb_build_object(
      'quantity',1,'unitPriceMinor',head.amount_minor,'amountMinor',head.amount_minor::text,'resultStatus','purchased','note',head.note,
      'actorName',proposer.display_name,'proposedAt',head.created_at) end) order by r.event_day,r.created_at,r.id),'[]'::jsonb) into expenses
    from private.field_booth_purchase_receipts r join public.halls h on (h.team_id,h.id)=(r.team_id,r.hall_id)
    join public.venues v on (v.team_id,v.id)=(r.team_id,h.venue_id) join public.team_members buyer on (buyer.team_id,buyer.user_id)=(r.team_id,r.actor_id)
    left join lateral(select x.* from private.field_booth_expense_reviews x where x.receipt_id=r.id order by revision desc limit 1) head on true
    left join lateral(select x.* from private.field_booth_expense_reviews x where x.receipt_id=r.id and x.action='confirm' order by revision desc limit 1) confirmed on true
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(r.team_id,head.actor_id)
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(r.team_id,confirmed.actor_id)
    cross join lateral(select case when confirmed.revision is not null then confirmed.amount_minor else r.amount_minor end amount) a
    where r.has_booth_expense and (r.team_id,r.event_id)=(p_team_id,p_event_id) and private.can_operate_event_day(r.team_id,r.event_id,actor,r.event_day)
      and (p_event_day is null or r.event_day=p_event_day) and exists(select 1 from private.field_booth_purchase_members m where m.receipt_id=r.id and m.active);
  select coalesce(jsonb_agg(jsonb_build_object(
    'taskId',u.id,'requestId',u.id,'unallocatedItemId',u.id,'purchaseId',u.receipt_id,
    'boothId',u.booth_group_id,'boothCode',u.booth_code,'boothName',u.booth_name,
    'boothInfoUrl',private.booth_group_info_url(u.team_id,u.event_id,u.booth_group_id),
    'venueName',u.venue_name,'hallName',u.hall_name,
    'eventDay',u.event_day,'dayNumber',case when u.event_day is not null then
      (select count(*) from public.event_days d where (d.team_id,d.event_id)=(u.team_id,u.event_id) and d.day<=u.event_day) end,
    'itemName',u.product_key::jsonb->>0,'unitLabel',u.product_key::jsonb->>2,'quantityRequested',0,
    'referencePriceMinor',u.product_key::jsonb->1,'plannedMinor','0','actualMinor',u.amount_minor::text,'correctionMinor',u.amount_minor::text,
    'quantity',u.quantity,'unitPriceMinor',u.unit_price_minor,
    'resultStatus',case when u.cancelled then 'cancelled' when u.quantity=0 then 'unavailable' else 'purchased' end,
    'customerName','未分配','customerRef',null,'customerSource',null,'note',u.note,
    'buyerId',u.actor_id,'buyerName',buyer.display_name,'boughtAt',u.created_at,
    'recorderId',u.recorder_id,'recorderName',recorder.display_name,'reconciledAt',u.reconciled_at,'reviewRevision',head.revision::text,
    'proposal',case when head.action='propose' then jsonb_build_object(
      'quantity',head.quantity,'unitPriceMinor',head.unit_price_minor,'amountMinor',head.amount_minor::text,
      'resultStatus',case when head.cancelled then 'cancelled' when head.quantity=0 then 'unavailable' else 'purchased' end,
      'note',head.note,'actorName',proposer.display_name,'proposedAt',head.created_at) end,
    'boothPricing',jsonb_build_object('receiptId',u.receipt_id,'productKey',u.product_key,'amountSource',u.amount_source,
      'receiptAmountMinor',u.receipt_amount_minor,'productQuantity',p->'quantity','productAmountMinor',p->'amountMinor',
      'productRequestedQuantity',(select sum(m.requested) from private.field_booth_purchase_members m
        where m.receipt_id=u.receipt_id and m.product_key=u.product_key),
      'referenceUnitPriceMinor',u.product_key::jsonb->1,'pendingRequestCount',0,'pendingAllocation',false)
      ||case when p?'actualUnitPriceMinor' then jsonb_build_object('actualUnitPriceMinor',p->'actualUnitPriceMinor') else '{}'::jsonb end
    ) order by u.event_day,u.created_at,u.id),'[]'::jsonb) into unallocated_lines
    from private.field_current_unallocated_items u
    join private.field_booth_purchase_receipts r on r.id=u.receipt_id
    cross join lateral jsonb_array_elements(r.products) products(p)
    join public.team_members buyer on (buyer.team_id,buyer.user_id)=(u.team_id,u.actor_id)
    left join public.team_members recorder on (recorder.team_id,recorder.user_id)=(u.team_id,u.recorder_id)
    left join lateral (select x.* from private.field_booth_unallocated_reviews x
      where x.unallocated_id=u.id order by x.revision desc limit 1) head on true
    left join public.team_members proposer on (proposer.team_id,proposer.user_id)=(u.team_id,head.actor_id)
    where (u.team_id,u.event_id)=(p_team_id,p_event_id) and p->>'key'=u.product_key
      and (p_event_day is null or u.event_day=p_event_day) and private.can_operate_event_day(u.team_id,u.event_id,actor,u.event_day);
  return base||jsonb_build_object('lines',merchandise||expenses||unallocated_lines);
end $function$;
