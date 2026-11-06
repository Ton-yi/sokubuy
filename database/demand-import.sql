-- Additive v2 demand import, published-map matching and shared task reads.
begin;

create table private.demand_customers (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.teams(id),
  source_system text not null check (length(source_system) between 1 and 80),
  customer_ref text not null check (length(customer_ref) between 1 and 200),
  display_name text not null check (length(display_name) between 1 and 200),
  unique (team_id,id),
  unique (team_id,source_system,customer_ref)
);
create table private.demand_booth_details (
  team_id uuid not null,
  event_id uuid not null,
  event_booth_id uuid not null,
  images jsonb not null check (jsonb_typeof(images)='array'),
  booth_url text,
  primary key (team_id,event_id,event_booth_id),
  foreign key (team_id,event_id,event_booth_id) references public.event_booths(team_id,event_id,id)
);
create table private.demand_booth_customer_notes (
  team_id uuid not null,
  event_id uuid not null,
  event_booth_id uuid not null,
  customer_id uuid not null,
  note text not null check (length(note) between 1 and 2000),
  primary key (team_id,event_id,event_booth_id,customer_id),
  foreign key (team_id,event_id,event_booth_id) references public.event_booths(team_id,event_id,id),
  foreign key (team_id,customer_id) references private.demand_customers(team_id,id)
);
create index demand_booth_customer_notes_customer on private.demand_booth_customer_notes(team_id,customer_id);

alter table private.demand_customers enable row level security;
alter table private.demand_booth_details enable row level security;
alter table private.demand_booth_customer_notes enable row level security;
revoke all on private.demand_customers, private.demand_booth_details, private.demand_booth_customer_notes
  from public, anon, authenticated;

alter table public.source_requests
  add column customer_id uuid,
  add column unit_label text check (length(unit_label) between 1 and 24),
  add column request_images jsonb not null default '[]'::jsonb check (jsonb_typeof(request_images)='array'),
  add constraint source_requests_customer_fk foreign key (team_id,customer_id) references private.demand_customers(team_id,id),
  add constraint source_requests_customer_unit_check check ((customer_id is null)=(unit_label is null));
create index source_requests_customer on public.source_requests(team_id,customer_id) where customer_id is not null;

create function private.demand_text(p_value jsonb,p_min integer,p_max integer,p_field text)
returns text language plpgsql immutable security invoker set search_path='' as $$
declare v_text text;
begin
  if jsonb_typeof(p_value) is distinct from 'string' then
    raise exception 'Invalid demand field: %.',p_field using errcode='22023';
  end if;
  v_text := p_value #>> '{}';
  if length(v_text)>p_max or length(regexp_replace(v_text,'^[[:space:]　]+|[[:space:]　]+$','','g'))<p_min
    or translate(v_text,E'\t\n\r','') collate "C" ~ '[[:cntrl:]]'
    or (p_min>0 and p_field<>'customer booth note' and v_text collate "C" ~ '[[:cntrl:]]') then
    raise exception 'Invalid demand field: %.',p_field using errcode='22023';
  end if;
  return v_text;
end;
$$;

create function private.demand_ref(p_value jsonb,p_max integer,p_field text)
returns text language plpgsql immutable security invoker set search_path='' as $$
declare v_text text := private.demand_text(p_value,1,p_max,p_field);
begin
  if v_text <> regexp_replace(v_text,'^[[:space:]　]+|[[:space:]　]+$','','g') then
    raise exception 'Invalid demand reference: %.',p_field using errcode='22023';
  end if;
  return v_text;
end;
$$;

create function private.demand_link(p_value jsonb)
returns text language plpgsql immutable security invoker set search_path='' as $$
declare v_url text := private.demand_text(p_value,1,2048,'url');
begin
  if v_url !~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?([/?#]|$)'
    or v_url ~ '[[:space:]　]' or strpos(v_url,chr(92))>0 then
    raise exception 'Demand links must be HTTPS URLs without credentials.' using errcode='22023';
  end if;
  return v_url;
end;
$$;

create function private.demand_images(p_value jsonb)
returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare v_result jsonb := '[]'; v_image jsonb;
begin
  if p_value is null then return v_result; end if;
  if jsonb_typeof(p_value) is distinct from 'array' then
    raise exception 'Demand images must be an array.' using errcode='22023';
  end if;
  if jsonb_array_length(p_value)>10 then
    raise exception 'At most ten images are allowed for each demand or booth.' using errcode='22023';
  end if;
  for v_image in select value from jsonb_array_elements(p_value) loop
    if jsonb_typeof(v_image) is distinct from 'object' then
      raise exception 'Invalid demand image.' using errcode='22023';
    end if;
    v_result := v_result || jsonb_build_array(jsonb_build_object('url',private.demand_link(v_image->'url'),
      'alt',private.demand_text(coalesce(v_image->'alt','""'::jsonb),0,200,'image alt')));
  end loop;
  return v_result;
end;
$$;

create function private.demand_location_key(p_value text)
returns text language sql immutable strict security invoker set search_path='' as $$
  select translate(regexp_replace(normalize(p_value,NFC),'^[[:space:]　]+|[[:space:]　]+$','','g'),
    '０１２３４５６７８９ＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ',
    '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
$$;

create function private.demand_booth_code(p_value text,p_rules jsonb)
returns text language plpgsql immutable strict security invoker set search_path='' as $$
declare
  v_parts text[] := regexp_match(translate(private.event_map_prefix(p_value),'‐‑‒–—―−','-------')
    collate "C",'^([A-Za-zぁ-ゖァ-ヺー]+)(-?)([0-9]+)([a-z]?)$');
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

create function private.demand_resolve_booth(p_team uuid,p_event uuid,p_venue text,p_hall text,p_code text,p_override uuid)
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
  ), candidates as (
    select b.id,b.normalized_booth_code,m.venue,m.hall
    from preferred_maps m join public.event_booths b
      on (b.team_id,b.event_id,b.event_map_id)=(p_team,p_event,m.id)
    where b.normalized_booth_code=private.demand_booth_code(p_code,m.rules)
    union all
    select b.id,b.normalized_booth_code,m.venue,m.hall
    from public.event_booths b join maps m on m.id=b.event_map_id
    where (b.team_id,b.event_id,b.id)=(p_team,p_event,p_override)
  ), summary as (
    select count(*) as count,
      coalesce(jsonb_agg(jsonb_build_object('eventBoothId',id,'venueName',venue,
        'hallName',hall,'boothCode',normalized_booth_code) order by venue,hall,id),'[]'::jsonb) as options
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

-- Canonical per-row material lives only in the manager preview snapshot.
-- Rebuilding the plan while holding the event lock checks every resolution and duplicate again.
create function private.demand_import_plan(p_team uuid,p_event uuid,p_document jsonb,p_overrides jsonb)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  v_source text;
  v_customers jsonb := '{}';
  v_booths jsonb := '{}';
  v_seen_targets jsonb := '{}';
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
  v_booth jsonb;
  v_resolved jsonb;
  v_target uuid;
  v_override_text text;
  v_booth_images jsonb;
  v_booth_url text;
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
    v_booth_images := private.demand_images(v_row->'boothImage');
    v_booth_url := case when v_row->>'boothURL' is not null then private.demand_link(v_row->'boothURL') end;
    v_override_text := p_overrides->>v_ref;
    if p_overrides ? v_ref and (jsonb_typeof(p_overrides->v_ref) is distinct from 'string'
      or v_override_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
      raise exception 'Invalid booth override.' using errcode='22023';
    end if;
    v_resolved := private.demand_resolve_booth(p_team,p_event,v_venue,v_hall,v_code,v_override_text::uuid);
    if v_resolved->>'status'='invalid_override' then
      raise exception 'The selected booth is unavailable in this activity.' using errcode='22023';
    end if;
    v_target := (v_resolved->'target'->>'eventBoothId')::uuid;
    if v_target is not null then
      if v_seen_targets ? v_target::text then
        raise exception 'Multiple booth references resolve to the same booth.' using errcode='22023';
      end if;
      v_seen_targets := v_seen_targets || jsonb_build_object(v_target::text,true);
    end if;
    v_booths := v_booths || jsonb_build_object(v_ref,v_resolved||jsonb_build_object(
      'boothCode',v_code,'venueName',v_venue,'hallName',v_hall,'boothImage',v_booth_images,'boothURL',v_booth_url));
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
    v_target := (v_booth->'target'->>'eventBoothId')::uuid;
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
      'priority',v_priority,'note',v_note,'requestImage',v_request_images);
    v_hash := encode(sha256(convert_to(v_normalized::text,'UTF8')),'hex');
    v_status := v_booth->>'status';
    if v_status='ready' then
      select c.id into v_customer_id from private.demand_customers c where
        (c.team_id,c.source_system,c.customer_ref)=(p_team,v_source,v_customer_ref);
      select * into v_existing from public.source_requests r where
        (r.team_id,r.event_id,r.source_system,r.external_request_id)=(p_team,p_event,v_source,v_ref);
      if exists (select 1 from private.demand_customers c where c.id=v_customer_id and c.display_name<>v_name)
        or exists (select 1 from private.demand_booth_details d
          where (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,v_target)
            and ((v_booth->'boothImage'<>'[]'::jsonb and d.images is distinct from v_booth->'boothImage')
              or (v_booth->>'boothURL' is not null and d.booth_url is distinct from v_booth->>'boothURL')))
        or (v_booth_note is not null and exists (select 1 from private.demand_booth_customer_notes n
          where (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(p_team,p_event,v_target,v_customer_id)
            and n.note<>v_booth_note)) then
        v_status := 'conflict';
      elsif v_existing.id is not null then
        v_status := case when v_existing.payload_hash=v_hash and v_existing.event_booth_id=v_target
          and exists (select 1 from public.booth_tasks t where
            (t.team_id,t.event_id,t.source_request_id)=(p_team,p_event,v_existing.id))
          and ((v_booth->'boothImage'='[]'::jsonb and v_booth->>'boothURL' is null) or exists (
            select 1 from private.demand_booth_details d
            where (d.team_id,d.event_id,d.event_booth_id)=(p_team,p_event,v_target)))
          and (v_booth_note is null or exists (
            select 1 from private.demand_booth_customer_notes n
            where (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(p_team,p_event,v_target,v_customer_id)))
          then 'duplicate' else 'conflict' end;
      end if;
    end if;
    v_can_commit := v_can_commit and v_status in ('ready','duplicate');
    v_rows := v_rows || jsonb_build_array(v_normalized||jsonb_build_object(
      'externalRequestId',v_ref,'boothRef',v_booth_ref,'venueName',v_booth->>'venueName',
      'hallName',v_booth->>'hallName','boothCode',v_booth->>'boothCode','status',v_status,
      'candidates',v_booth->'candidates','payloadHash',v_hash,'boothCustomerNote',v_booth_note,
      'boothImage',v_booth->'boothImage','boothURL',v_booth->>'boothURL','original',v_row));
  end loop;
  if exists (select 1 from jsonb_object_keys(v_notes) k where not v_seen_pairs ? k) then
    raise exception 'A booth customer note has no matching request.' using errcode='22023';
  end if;

  return jsonb_build_object('canCommit',v_can_commit,'rows',v_rows);
end;
$$;

create function private.preview_demand_import(p_team_id uuid,p_event_id uuid,p_document jsonb,p_overrides jsonb)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_revision bigint;
  v_plan jsonb;
  v_rows jsonb;
  v_batch uuid;
  v_expires timestamptz := now()+interval '30 minutes';
begin
  perform private.lock_member_scope(p_team_id,p_event_id,array[v_user]);
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canManage')::boolean,false) then
    raise exception 'An active activity manager is required.' using errcode='42501';
  end if;
  select last_revision into v_revision from public.events
    where (team_id,id)=(p_team_id,p_event_id) and status in ('draft','prepared','active');
  if not found then raise exception 'This activity no longer accepts imports.' using errcode='42501'; end if;

  v_plan := private.demand_import_plan(p_team_id,p_event_id,p_document,p_overrides);
  select jsonb_agg(r.value - array['payloadHash','original','requestImage','priority','note','boothImage','boothURL','boothCustomerNote']
    order by r.position) into v_rows from jsonb_array_elements(v_plan->'rows') with ordinality r(value,position);
  insert into public.import_batches (team_id,event_id,adapter_key,payload_hash,input_snapshot,validation_report,
    based_on_revision,row_count,created_by,expires_at)
  values (p_team_id,p_event_id,'stallrun.demand-import.v2',
    encode(sha256(convert_to(jsonb_build_array(p_document,p_overrides)::text,'UTF8')),'hex'),
    jsonb_build_object('document',p_document,'overrides',p_overrides),
    jsonb_build_object('canCommit',v_plan->'canCommit','rows',v_rows),
    v_revision,jsonb_array_length(v_rows),v_user,v_expires) returning id into v_batch;

  return jsonb_build_object('batchId',v_batch,'basedOnRevision',v_revision::text,'expiresAt',v_expires,
    'canCommit',v_plan->'canCommit','rows',v_rows);
end;
$$;

create function private.commit_demand_import(p_team_id uuid,p_event_id uuid,p_batch_id uuid)
returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare
  v_user uuid := private.member_actor();
  v_batch public.import_batches%rowtype;
  v_plan jsonb;
  v_row jsonb;
  v_source text;
  v_customer uuid;
  v_booth uuid;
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
  if v_plan->'canCommit' is distinct from 'true'::jsonb or exists (
    select 1 from jsonb_array_elements(v_plan->'rows') with ordinality fresh(value,position)
    join jsonb_array_elements(v_batch.validation_report->'rows') with ordinality old(value,position) using(position)
    where fresh.value->'eventBoothId' is distinct from old.value->'eventBoothId'
  ) then raise exception 'The event changed. Generate a new import preview.' using errcode='40001'; end if;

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
    if v_row->'boothImage'<>'[]'::jsonb or v_row->>'boothURL' is not null then
      insert into private.demand_booth_details (team_id,event_id,event_booth_id,images,booth_url)
      values (p_team_id,p_event_id,v_booth,v_row->'boothImage',v_row->>'boothURL') on conflict do nothing;
    end if;
    if v_row->>'boothCustomerNote' is not null then
      insert into private.demand_booth_customer_notes (team_id,event_id,event_booth_id,customer_id,note)
      values (p_team_id,p_event_id,v_booth,v_customer,v_row->>'boothCustomerNote') on conflict do nothing;
    end if;
    insert into public.source_requests (team_id,event_id,import_batch_id,source_system,external_request_id,raw_payload,
      payload_hash,requested_booth_code,item_name,item_image_url,note,quantity_requested,max_unit_price_minor,currency,
      priority,event_booth_id,resolved_at,customer_id,unit_label,request_images)
    values (p_team_id,p_event_id,p_batch_id,v_source,v_row->>'externalRequestId',v_row->'original',v_row->>'payloadHash',
      v_row->>'boothCode',v_row->>'itemName',v_row->'requestImage'->0->>'url',v_row->>'note',
      (v_row->>'quantityRequested')::integer,(v_row->>'maxUnitPriceMinor')::bigint,'JPY',v_row->>'priority',v_booth,now(),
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

create function private.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid)
returns setof jsonb language plpgsql stable security definer set search_path='' as $$
declare v_user uuid := private.member_actor();
begin
  if not coalesce((private.member_access(p_team_id,p_event_id,v_user)->>'canRead')::boolean,false) then
    raise exception 'This activity is unavailable.' using errcode='42501';
  end if;
  return query
    select jsonb_build_object(
      'taskId',t.id,'requestId',r.id,'eventBoothId',b.id,'eventMapId',m.id,'venueName',v.name,'hallName',h.name,
      'boothCode',b.normalized_booth_code,'sourceSystem',c.source_system,'customerRef',c.customer_ref,
      'customerName',c.display_name,'itemName',r.item_name,'quantityRequested',r.quantity_requested,'unitLabel',r.unit_label,
      'maxUnitPriceMinor',r.max_unit_price_minor,'priority',r.priority,'requestImage',r.request_images,'note',r.note,
      'boothCustomerNote',n.note,'boothImage',coalesce(d.images,'[]'::jsonb),'boothURL',d.booth_url,
      'assignedTo',t.assigned_to,'executionStatus',t.execution_status,'resultStatus',t.result_status)
    from public.booth_tasks t
    join public.source_requests r on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    join private.demand_customers c on (c.team_id,c.id)=(r.team_id,r.customer_id)
    join public.event_booths b on (b.team_id,b.event_id,b.id)=(t.team_id,t.event_id,t.event_booth_id)
    join public.event_maps m on (m.team_id,m.event_id,m.id)=(b.team_id,b.event_id,b.event_map_id)
    join public.halls h on (h.team_id,h.id)=(m.team_id,m.hall_id)
    join public.venues v on (v.team_id,v.id)=(h.team_id,h.venue_id)
    left join private.demand_booth_details d on (d.team_id,d.event_id,d.event_booth_id)=(b.team_id,b.event_id,b.id)
    left join private.demand_booth_customer_notes n on (n.team_id,n.event_id,n.event_booth_id,n.customer_id)=(b.team_id,b.event_id,b.id,c.id)
    where (t.team_id,t.event_id)=(p_team_id,p_event_id) and (p_after is null or t.id>p_after)
    order by t.id limit 100;
end;
$$;

create function public.preview_demand_import(p_team_id uuid,p_event_id uuid,p_document jsonb,p_overrides jsonb default '{}')
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.preview_demand_import(p_team_id,p_event_id,p_document,p_overrides);
$$;

create function public.commit_demand_import(p_team_id uuid,p_event_id uuid,p_batch_id uuid)
returns jsonb language sql volatile security invoker set search_path='' as $$
  select private.commit_demand_import(p_team_id,p_event_id,p_batch_id);
$$;

create function public.list_demand_tasks(p_team_id uuid,p_event_id uuid,p_after uuid default null)
returns setof jsonb language sql stable security invoker set search_path='' as $$
  select * from private.list_demand_tasks(p_team_id,p_event_id,p_after);
$$;

revoke all on function private.demand_text(jsonb,integer,integer,text),private.demand_ref(jsonb,integer,text),
  private.demand_link(jsonb),private.demand_images(jsonb),private.demand_location_key(text),
  private.demand_booth_code(text,jsonb),private.demand_resolve_booth(uuid,uuid,text,text,text,uuid),
  private.demand_import_plan(uuid,uuid,jsonb,jsonb),private.preview_demand_import(uuid,uuid,jsonb,jsonb),
  private.commit_demand_import(uuid,uuid,uuid),private.list_demand_tasks(uuid,uuid,uuid),
  public.preview_demand_import(uuid,uuid,jsonb,jsonb),public.commit_demand_import(uuid,uuid,uuid),
  public.list_demand_tasks(uuid,uuid,uuid) from public, anon, authenticated;
grant execute on function private.preview_demand_import(uuid,uuid,jsonb,jsonb),private.commit_demand_import(uuid,uuid,uuid),
  private.list_demand_tasks(uuid,uuid,uuid),public.preview_demand_import(uuid,uuid,jsonb,jsonb),
  public.commit_demand_import(uuid,uuid,uuid),public.list_demand_tasks(uuid,uuid,uuid) to authenticated;

notify pgrst,'reload schema';
commit;
