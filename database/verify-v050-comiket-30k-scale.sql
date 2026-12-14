begin;
set local plpgsql.check_asserts = on;
set local lock_timeout = '3s';

create temporary table comiket (
  team uuid default gen_random_uuid(), ev uuid default gen_random_uuid(), sibling uuid default gen_random_uuid(),
  other_team uuid default gen_random_uuid(), other_event uuid default gen_random_uuid(),
  manager uuid default gen_random_uuid(), runner uuid default gen_random_uuid(), outsider uuid default gen_random_uuid(),
  venue uuid default gen_random_uuid(), hall uuid, d date default '2099-08-11',
  first_map uuid, hidden_map uuid, sibling_map uuid, first_booth uuid, hidden_booth uuid,
  buyer uuid default gen_random_uuid(), link uuid default gen_random_uuid(),
  token text default encode(sha256(convert_to(gen_random_uuid()::text,'UTF8')),'hex')
) on commit drop;
insert into comiket default values;
create temporary table active (
  map_id uuid, n int, booth uuid primary key, code text, joined_id uuid, primary_half boolean,
  unique(map_id,n)
) on commit drop;
create temporary table metrics(metric text, value text) on commit drop;
grant select on comiket,active to authenticated,anon;

create function pg_temp.actor(who uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',who::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',who,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.draft(s pg_temp.comiket, cells int, incremental boolean, revised boolean default false)
returns uuid language plpgsql as $$
declare draft uuid := gen_random_uuid(); file jsonb;
begin
  select jsonb_build_object('format','stallrun.map-template.v1','name','Scale',
    'numbering',jsonb_build_object('format','hyphenated','numberWidth',2,
      'splitNumbering',case when incremental then 'increment' else 'suffix' end),
    'cells',jsonb_agg(jsonb_build_object('id',case when revised then 'new-' else 'cell-' end||i,
      'prefix',chr(65+i/100/26)||chr(65+i/100%26),'number',(i%100)*(case when incremental then 2 else 1 end)+1,
      'geometry',jsonb_build_object('x',(i%60)/60.0,'y',(i/60)/60.0,'width',0.015,'height',0.015),
      'split','double','splitDirection','vertical') order by i desc))
  into file from generate_series(0,cells-1) i;
  perform public.save_map_draft(s.team,null,draft,0,file,jsonb_build_object('venueId',s.venue,
    'venueName','Venue','hallId',s.hall,'hallName','Hall '||s.hall),null,gen_random_uuid());
  return draft;
end $$;

do $fixture$
declare s pg_temp.comiket; draft uuid; map uuid; pair uuid; i int; j int;
begin
  select * into strict s from pg_temp.comiket;
  insert into auth.users(id) select unnest(array[s.manager,s.runner,s.outsider]);
  insert into public.teams(id,name,created_by) values(s.team,'Comiket',s.manager),(s.other_team,'Control',s.outsider);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (s.team,s.manager,'owner','member','Manager'),(s.team,s.runner,'member','event_guest','Day guest'),
    (s.other_team,s.outsider,'owner','member','Other');
  insert into public.events(team_id,id,name,membership_mode) values
    (s.team,s.ev,'Scale','selected'),(s.team,s.sibling,'Separate','selected'),(s.other_team,s.other_event,'Other','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (s.team,s.ev,s.manager,'owner'),(s.team,s.sibling,s.manager,'owner'),(s.other_team,s.other_event,s.outsider,'owner');
  insert into public.venues(team_id,id,name) values(s.team,s.venue,'Venue');
  perform pg_temp.actor(s.manager);
  set local role authenticated;
  perform public.set_event_days(s.team,s.ev,array[s.d,s.d+1,s.d+2],0);
  perform public.set_event_days(s.team,s.sibling,array[s.d],0);
  reset role;
  for i in 1..5 loop
    s.hall := gen_random_uuid();
    insert into public.halls(team_id,id,venue_id,name) values(s.team,s.hall,s.venue,'Hall '||s.hall);
    set local role authenticated;
    draft := pg_temp.draft(s,1000,i=5);
    for j in 0..2 loop
      map := (public.apply_activity_map_copy_for_day(s.team,s.ev,s.hall,draft,1,0,gen_random_uuid(),s.d+j)->>'published_map_id')::uuid;
      if i=1 and j=0 then s.first_map:=map; end if;
      if i=1 and j=1 then s.hidden_map:=map; end if;
      reset role;
      pair := case when i<>5 then gen_random_uuid() end;
      insert into pg_temp.active
        select map,n,id,normalized_booth_code,case when n<=2 then pair end,n=1 and pair is not null
        from (select row_number() over (order by unit_prefix,unit_number,unit_suffix) n,id,normalized_booth_code
          from public.event_booths where event_map_id=map order by unit_prefix,unit_number,unit_suffix limit 20) chosen;
      set local role authenticated;
    end loop;
    reset role;
  end loop;
  set local role authenticated;
  s.sibling_map := (public.apply_activity_map_for_day(s.team,s.sibling,s.hall,pg_temp.draft(s,2,false),
    1,0,gen_random_uuid(),s.d)->>'published_map_id')::uuid;
  reset role;
  assert (select count(*)=30000 and count(distinct event_map_id)=15 from public.event_booths where event_id=s.ev);
  assert (select count(*)=300 from pg_temp.active);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(s.team,s.ev,s.runner,s.d);
  select booth into strict s.first_booth from pg_temp.active where map_id=s.first_map and n=1;
  select booth into strict s.hidden_booth from pg_temp.active where map_id=s.hidden_map and n=1;
  insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name)
    values(s.buyer,s.team,'scale','buyer','Alice');
  insert into private.customer_portal_links(id,team_id,event_id,customer_id,created_by,updated_by,access_mode,token_hash,token_hint)
    values(s.link,s.team,s.ev,s.buyer,s.manager,s.manager,'editable',private.customer_portal_digest(s.token),right(s.token,4));

  insert into private.task_joined_booths(team_id,event_id,id,event_map_id,booth_a_id,booth_b_id,note,image_paths,version,info_url)
    select s.team,s.ev,a.joined_id,a.map_id,a.booth,b.booth,'Joined note','["joined-img"]',1,'https://example.test/j'
    from pg_temp.active a join pg_temp.active b using(map_id) where a.primary_half and b.n=2;
  insert into private.activity_booth_circles(team_id,event_id,event_booth_id,joined_booth_id,booth_name)
    select s.team,s.ev,booth,joined_id,case when primary_half then 'Joined' else 'Circle' end
    from pg_temp.active where n in (3,8) or primary_half;
  insert into private.booth_task_notes(team_id,event_id,event_booth_id,note,image_paths,version)
    select s.team,s.ev,booth,'Single note','["single-img"]',1 from pg_temp.active where n in (3,4);
  insert into private.demand_booth_details(team_id,event_id,event_booth_id,images,booth_url)
    select s.team,s.ev,booth,'[{"path":"detail"}]','https://example.test/import' from pg_temp.active where n in (5,7);
  update public.event_booths b set info_url=case when a.n<>7 then 'https://example.test/direct' end,info_url_cleared=a.n=7
    from pg_temp.active a where a.booth=b.id and a.n in (3,6,7,9);
  with requests as (
    insert into public.source_requests(team_id,event_id,event_booth_id,joined_booth_id,customer_id,payload_hash,
      requested_booth_code,item_name,quantity_requested,unit_label,max_unit_price_minor)
    select s.team,s.ev,booth,joined_id,case when map_id=s.first_map and n in (1,3) then s.buyer end,repeat('e',64),
      code,'Book '||n,1,case when map_id=s.first_map and n in (1,3) then 'pcs' end,600 from pg_temp.active where primary_half or (n<=2 and joined_id is null) or n=3 or n>=10
    returning id,event_booth_id
  ) insert into public.booth_tasks(team_id,event_id,event_booth_id,source_request_id)
    select s.team,s.ev,event_booth_id,id from requests;
  update pg_temp.comiket set hall=s.hall,first_map=s.first_map,hidden_map=s.hidden_map,sibling_map=s.sibling_map,
    first_booth=s.first_booth,hidden_booth=s.hidden_booth;
end $fixture$;

create function pg_temp.denied(stmt text) returns void language plpgsql as $$
begin
  execute stmt;
  raise exception 'Expected permission denial';
exception when insufficient_privilege then null;
end $$;

-- Check physical reads inside definer functions, including indirect helper calls.
create function pg_temp.reads() returns bigint language sql volatile as $$
  select seq_tup_read+idx_tup_fetch from pg_catalog.pg_stat_xact_user_tables where relid='public.event_booths'::regclass
$$;

-- Check the new paths with fresh, unanalyzed rows before gathering the
-- local statistics needed by the original full-catalog reference query.
do $fresh$
declare s pg_temp.comiket; reads bigint;
begin
  if version() like '%wasm32%' then perform set_config('comiket.local_pglite','yes',true); end if;
  if current_setting('comiket.local_pglite',true)='yes' then
    select * into strict s from pg_temp.comiket;
    set local role authenticated;
    reads:=pg_temp.reads();
    perform public.task_entry_catalog_sparse(s.team,s.ev);
    assert pg_temp.reads()-reads<5000,'fresh member query scanned empty units';
    reads:=pg_temp.reads();
    perform public.task_entry_booth_meta(s.team,s.ev,s.first_booth);
    assert pg_temp.reads()-reads<50,'fresh point query scanned unrelated booths';
    reset role;
    set local role anon;
    reads:=pg_temp.reads();
    perform public.customer_portal_snapshot(s.token,'sparse');
    assert pg_temp.reads()-reads<5000,'fresh portal query scanned empty units';
    reset role;
    analyze public.event_maps,public.event_booths,public.booth_tasks,public.source_requests;
  end if;
end $fresh$;

-- Reconstruct exactly as a client would, including inactive defaults and dictionary order.
create function pg_temp.verify_catalog(sparse jsonb, dictionary jsonb, legacy jsonb, portal boolean)
returns void language plpgsql as $$
declare h jsonb; m jsonb; hydrated jsonb; complete jsonb; total int:=0; live int:=0; pos int:=0;
begin
  assert sparse-'halls'=legacy-'halls' and jsonb_array_length(sparse->'halls')=15;
  assert jsonb_array_length(dictionary)=15;
  for h in select * from jsonb_array_elements(sparse->'halls') loop
    complete := legacy->'halls'->pos;
    assert h-array['activeBooths','boothCount','templateVersionId']=complete-'booths';
    assert not h?'booths' and h->'boothCount'='2000' and jsonb_array_length(h->'activeBooths')=20;
    select x into strict m from jsonb_array_elements(dictionary) x where x->'mapId'=h->'mapId';
    assert m->'templateVersionId'=h->'templateVersionId' and jsonb_array_length(m->'booths')=2000;
    assert exists(select from public.event_maps where id=(m->>'mapId')::uuid and template_version_id=(m->>'templateVersionId')::uuid);
    assert not exists(select from jsonb_array_elements(m->'booths') b where jsonb_array_length(b)<>6);
    assert (select count(distinct a->>'id')=20 from jsonb_array_elements(h->'activeBooths') a
      join pg_temp.active x on x.booth=(a->>'id')::uuid and x.map_id=(m->>'mapId')::uuid);
    select jsonb_agg(jsonb_build_object('id',u->0,'code',u->1,'prefix',u->2,'number',u->3,'suffix',u->4,'cellId',u->5,
        'hasIndependentTasks',false,'existingProducts','[]'::jsonb,'boothName',null,'boothInfoUrl',null)
      || case when portal then '{"hasCatalogImages":false}' else '{"catalogImages":[],"boothURL":null}' end::jsonb
      || coalesce(a,'{}'::jsonb) order by ord)
    into hydrated from jsonb_array_elements(m->'booths') with ordinality as t(u,ord)
    left join jsonb_array_elements(h->'activeBooths') a on a->>'id'=u->>0;
    assert hydrated=complete->'booths',format('dictionary parity failed for hall %s',pos);
    total:=total+jsonb_array_length(hydrated);
    live:=live+jsonb_array_length(h->'activeBooths');
    pos:=pos+1;
  end loop;
  assert total=30000 and live=300;
end $$;

-- case: published counts, snapshot-free dictionaries, definer grants and map timeouts
do $$
declare fn regprocedure; p pg_proc; label text;
begin
  assert (select count(*)=15 and bool_and(published_booth_count=2000 and
    published_booth_count=jsonb_array_length(template_snapshot->'units')) from public.event_maps where event_id=(select ev from comiket));
  assert not exists(select from public.event_maps where published_booth_count is distinct from jsonb_array_length(template_snapshot->'units'));
  assert to_regclass('public.event_booths_current_info_url_idx') is not null;
  assert to_regprocedure('public.customer_portal_snapshot(text)') is null;
  foreach label in array array['get_event_map_booth_dictionary(uuid,uuid,uuid[])','task_entry_catalog_sparse(uuid,uuid)',
    'task_entry_booth_meta(uuid,uuid,uuid)','customer_portal_map_booth_dictionary(text,uuid[])','customer_portal_snapshot(text,text)'] loop
    fn:=('public.'||label)::regprocedure;
    select * into strict p from pg_proc where oid=fn;
    assert p.prosecdef and p.proconfig @> array['search_path=""'];
    assert has_function_privilege('authenticated',fn,'execute');
    assert has_function_privilege('anon',fn,'execute')=(label like 'customer_portal%');
    assert not exists(select from aclexplode(p.proacl) where grantee=0 and privilege_type='EXECUTE');
    if label like '%dictionary%' then
      assert p.prosrc !~* 'template_snapshot|left[[:space:]]+(outer[[:space:]]+)?join';
    end if;
  end loop;
  assert (select count(*)=2 and bool_and(prosrc !~* 'template_snapshot|left[[:space:]]+(outer[[:space:]]+)?join')
    from pg_proc where pronamespace='private'::regnamespace and proname in ('map_booth_dictionary','catalog_map_units'));
  assert (select count(*)=2 and bool_and(prosrc !~* 'template_snapshot|booth_group_info_url')
    from pg_proc where pronamespace='private'::regnamespace and proname in ('customer_portal_catalog_mode','catalog_booth_metadata'));
  assert (select prosrc !~* 'template_snapshot|booth_group_info_url' from pg_proc
    where oid='private.customer_portal_catalog_with_prices(uuid,uuid,jsonb,boolean)'::regprocedure);
  assert (select count(*)=4 and bool_and(prosrc ~* 'set local statement_timeout[[:space:]]*=[[:space:]]*''25s''')
    from pg_proc where pronamespace='private'::regnamespace and prosecdef
      and proname in ('apply_activity_map_for_day','apply_activity_map_copy_for_day','replace_event_map','preview_event_map_replacement'));
end $$;

-- case: member sparse <120000 bytes and exact 30000-booth rehydration
do $$
declare s comiket; res jsonb; legacy jsonb; dict jsonb; ids uuid[]; reads bigint; scans bigint;
begin
  select * into strict s from comiket;
  select array_agg(id order by id) into ids from public.event_maps where event_id=s.ev;
  perform pg_temp.actor(s.manager);
  set local role authenticated;
  reads:=pg_temp.reads();
  res:=public.task_entry_catalog_sparse(s.team,s.ev);
  reads:=pg_temp.reads()-reads;
  assert reads<5000,format('sparse read %s booth rows',reads);
  assert octet_length(res::text)<120000,octet_length(res::text)::text;
  scans:=pg_stat_get_xact_numscans('public.event_booths_current_catalog_idx'::regclass);
  dict:=public.get_event_map_booth_dictionary(s.team,s.ev,ids);
  if current_setting('comiket.local_pglite',true)='yes' then
    assert pg_stat_get_xact_numscans('public.event_booths_current_catalog_idx'::regclass)-scans=15;
  end if;
  legacy:=public.task_entry_catalog(s.team,s.ev);
  reset role;
  perform pg_temp.verify_catalog(res,dict,legacy,false);
  insert into metrics values ('member sparse',octet_length(res::text)||' bytes, '||reads||' booth rows'),
    ('member full',octet_length(legacy::text)||' bytes'),('member dictionary',octet_length(dict::text)||' bytes');
end $$;
select * from metrics where metric like 'member%';

-- case: point meta matches field revision, single, joined (both halves and group), cleared URL and empty booth
do $$
declare s comiket; b uuid; j uuid; r jsonb; expected jsonb; rev text; item record; blank uuid; reads bigint;
begin
  select * into strict s from comiket;
  select joined_id into strict j from active where booth=s.first_booth;
  select last_revision::text into strict rev from public.events where id=s.ev;
  select id into strict blank from public.event_booths where event_map_id=s.first_map and cell_key='cell-99' and unit_suffix='a';
  perform pg_temp.actor(s.manager);
  set local role authenticated;
  expected:=public.task_entry_catalog(s.team,s.ev);
  reset role;
  for item in select n,booth from active where map_id=s.first_map and n<=7
    union all select 0,j union all select 99,blank loop
    b:=case when item.n=0 then s.first_booth else item.booth end;
    set local role authenticated;
    reads:=pg_temp.reads();
    r:=public.task_entry_booth_meta(s.team,s.ev,item.booth);
    reads:=pg_temp.reads()-reads;
    assert reads<50,format('point read fetched %s booth rows',reads);
    reset role;
    assert octet_length(r::text)<2048;
    assert r->'revision'=to_jsonb(rev) and r->>'mapId'=s.first_map::text and r->>'day'=s.d::text;
    assert r->'booth'=(select x from jsonb_array_elements(expected->'halls') h
      cross join lateral jsonb_array_elements(h->'booths') x where h->>'mapId'=s.first_map::text and x->>'id'=b::text);
    if item.n in (0,1,2) then
      assert r#>>'{booth,joinedBooth,boothName}'='Joined' and r#>>'{booth,joinedBooth,note,text}'='Joined note'
        and r#>>'{booth,joinedBooth,existingProducts,0,name}'='Book 1';
    elsif item.n=3 then
      assert r#>>'{booth,boothName}'='Circle' and r#>>'{booth,boothInfoUrl}'='https://example.test/direct'
        and r#>>'{booth,note,text}'='Single note' and r#>>'{booth,existingProducts,0,referenceUnitPriceMinor}'='600';
    elsif item.n=7 then assert r#>'{booth,boothInfoUrl}'='null'; end if;
    insert into metrics values('meta '||item.n,octet_length(r::text)||' bytes, '||reads||' booth rows');
  end loop;
end $$;
select * from metrics where metric like 'meta %';

-- case: day guest, sibling map, other team and wrong team/event pairs fail closed
do $$
declare s comiket; r jsonb; hidden_group uuid;
begin
  select * into strict s from comiket;
  select joined_id into strict hidden_group from active where booth=s.hidden_booth;
  set local role authenticated;
  perform pg_temp.actor(s.runner);
  r:=public.task_entry_catalog_sparse(s.team,s.ev);
  assert r->'days'=jsonb_build_array(s.d) and jsonb_array_length(r->'halls')=5;
  assert not exists(select from jsonb_array_elements(r->'halls') h where h->>'day'<>s.d::text);
  assert position(s.hidden_booth::text in r::text)=0 and position(hidden_group::text in r::text)=0;
  assert jsonb_array_length(public.get_event_map_booth_dictionary(s.team,s.ev,array[s.first_map]))=1;
  assert public.task_entry_booth_meta(s.team,s.ev,s.first_booth)->>'day'=s.d::text;
  perform pg_temp.denied('select public.get_event_map_booth_dictionary(team,ev,array[first_map,hidden_map]) from comiket');
  perform pg_temp.denied('select public.task_entry_booth_meta(team,ev,hidden_booth) from comiket');
  perform pg_temp.denied(format('select public.task_entry_booth_meta(team,ev,%L) from comiket',hidden_group));
  perform pg_temp.denied('select public.task_entry_catalog_sparse(team,sibling) from comiket');
  perform pg_temp.actor(s.manager);
  perform pg_temp.denied('select public.get_event_map_booth_dictionary(team,ev,array[sibling_map]) from comiket');
  perform pg_temp.denied('select public.task_entry_booth_meta(team,sibling,first_booth) from comiket');
  perform pg_temp.denied('select public.task_entry_catalog_sparse(team,other_event) from comiket');
  perform pg_temp.denied('select public.task_entry_catalog_sparse(other_team,other_event) from comiket');
  perform pg_temp.actor(s.outsider);
  perform pg_temp.denied('select public.task_entry_catalog_sparse(team,ev) from comiket');
  perform pg_temp.denied('select public.get_event_map_booth_dictionary(team,ev,array[first_map]) from comiket');
  perform pg_temp.denied('select public.task_entry_booth_meta(team,ev,first_booth) from comiket');
  reset role;
end $$;

-- case: anonymous portal default = full, sparse <120000 bytes, no private fields, exact rehydration
do $$
declare s comiket; r jsonb; legacy jsonb; dict jsonb; ids uuid[]; reads bigint; a jsonb; scans bigint;
begin
  select * into strict s from comiket;
  select array_agg(id order by id) into ids from public.event_maps where event_id=s.ev;
  set local role anon;
  reads:=pg_temp.reads();
  r:=public.customer_portal_snapshot(s.token,'sparse');
  reads:=pg_temp.reads()-reads;
  assert reads<5000,format('portal sparse read %s booth rows',reads);
  assert octet_length((r->'catalog')::text)<120000;
  assert jsonb_array_length(r->'tasks')=2;
  scans:=pg_stat_get_xact_numscans('public.event_booths_current_catalog_idx'::regclass);
  dict:=public.customer_portal_map_booth_dictionary(s.token,ids);
  if current_setting('comiket.local_pglite',true)='yes' then
    assert pg_stat_get_xact_numscans('public.event_booths_current_catalog_idx'::regclass)-scans=15;
  end if;
  legacy:=public.customer_portal_snapshot(s.token,'full');
  assert legacy=public.customer_portal_snapshot(s.token);
  assert legacy-'catalog'=r-'catalog';
  reset role;
  perform pg_temp.verify_catalog(r->'catalog',dict,legacy->'catalog',true);
  perform pg_temp.actor(s.manager);
  assert dict=public.get_event_map_booth_dictionary(s.team,s.ev,ids);
  assert (r->'catalog')::text !~ '"(customers|boothURL|catalogImages|note|image_paths|venueId)"';
  select x into strict a from jsonb_array_elements(legacy#>'{catalog,halls}') h
    cross join lateral jsonb_array_elements(h->'booths') x where x->>'id'=s.first_booth::text;
  assert a->'joinedBooth' @> '{"boothName":"Joined","hasTasks":true,"hasCatalogImages":true,
    "boothInfoUrl":"https://example.test/j","existingProducts":[{"name":"Book 1","referenceUnitPriceMinor":null}]}';
  assert exists(select from jsonb_array_elements(legacy#>'{catalog,halls}') h
    cross join lateral jsonb_array_elements(h->'booths') b where b->>'boothName'='Circle'
      and b @> '{"hasIndependentTasks":true,"boothInfoUrl":"https://example.test/direct","hasCatalogImages":true}');
  insert into metrics values('portal sparse',octet_length((r->'catalog')::text)||' bytes, '||reads||' booth rows'),
    ('portal full',octet_length((legacy->'catalog')::text)||' bytes'),('portal dictionary',octet_length(dict::text)||' bytes');
end $$;
select * from metrics where metric like 'portal%';

-- case: token capability, cutoff, event locks, expiry, revocation and mixed event batches
savepoint portal_locks;
do $$
declare s comiket; r jsonb; mode text;
begin
  select * into strict s from comiket;
  set local role anon;
  perform pg_temp.denied('select public.customer_portal_map_booth_dictionary(token,array[first_map,sibling_map]) from comiket');
  perform pg_temp.denied('select public.customer_portal_map_booth_dictionary(''invalid'',array[first_map]) from comiket');
  reset role;
  foreach mode in array array['read_only','no_add','cutoff','active','closed','expired','revoked'] loop
    update private.customer_portal_links set access_mode=case when mode='read_only' then mode else 'editable' end,
      field_policy_override=case when mode='no_add' then private.customer_portal_default_field_policy()||'{"allowAdd":false}' end,
      cutoff_locked=mode='cutoff',allow_realtime_import_override=false,
      expires_at=case when mode='expired' then now()-interval '1 hour' end,
      revoked_at=case when mode='revoked' then now() end,revoked_by=case when mode='revoked' then s.manager end
    where id=s.link;
    update public.events set status=case when mode in ('active','closed') then mode else 'draft' end where id=s.ev;
    set local role anon;
    perform pg_temp.denied('select public.customer_portal_map_booth_dictionary(token,array[first_map]) from comiket');
    if mode in ('expired','revoked') then
      perform pg_temp.denied('select public.customer_portal_snapshot(token,''sparse'') from comiket');
    else
      r:=public.customer_portal_snapshot(s.token,'sparse');
      assert r->'catalog'='null' and jsonb_array_length(r->'tasks')=2 and r=public.customer_portal_snapshot(s.token),mode;
    end if;
    reset role;
  end loop;
end $$;
rollback to portal_locks;
release portal_locks;

-- case: 5600 -> 5602 applied and replaced under 25s with immutable history and strict external DML
do $$
declare s comiket; old_map public.event_maps; old_booths jsonb; mid uuid; draft uuid; next_version uuid;
  op uuid:=gen_random_uuid(); joined uuid:=gen_random_uuid(); a uuid; b uuid; solo uuid; url_only uuid;
  started timestamptz; elapsed numeric; result jsonb; before_tasks jsonb; before_join jsonb; guard text;
begin
  select * into strict s from comiket;
  s.hall:=gen_random_uuid();
  insert into public.halls(team_id,id,venue_id,name) values(s.team,s.hall,s.venue,'Hall '||s.hall);
  perform pg_temp.actor(s.manager);
  set local role authenticated;
  draft:=pg_temp.draft(s,2800,false);
  started:=clock_timestamp();
  result:=public.apply_activity_map_for_day(s.team,s.sibling,s.hall,draft,1,0,gen_random_uuid(),s.d);
  elapsed:=extract(epoch from clock_timestamp()-started)*1000;
  assert elapsed<25000 and result->>'booth_count'='5600';
  assert coalesce(current_setting('sokubuy.skip_booth_snapshot_validation',true),'')='';
  mid:=(result->>'published_map_id')::uuid;
  reset role;
  insert into metrics values('large apply',round(elapsed,2)||' ms');
  select * into strict old_map from public.event_maps where id=mid;
  assert old_map.published_booth_count=5600;
  select id into strict a from public.event_booths where event_map_id=mid and normalized_booth_code='AA-01a';
  select id into strict b from public.event_booths where event_map_id=mid and normalized_booth_code='AA-01b';
  select id into strict solo from public.event_booths where event_map_id=mid and normalized_booth_code='AA-02a';
  select id into strict url_only from public.event_booths where event_map_id=mid and normalized_booth_code='AA-03b';
  update public.event_booths set info_url='https://example.test/keep' where id in (solo,url_only);
  insert into private.task_joined_booths(team_id,event_id,id,event_map_id,booth_a_id,booth_b_id,note,image_paths,version,info_url)
    values(s.team,s.sibling,joined,mid,a,b,'Keep','["keep"]',1,'https://example.test/j');
  with requests as (
    insert into public.source_requests(team_id,event_id,event_booth_id,joined_booth_id,payload_hash,
      requested_booth_code,item_name,quantity_requested)
    select s.team,s.sibling,id,case when id=a then joined end,repeat('f',64),normalized_booth_code,'Book',1
    from public.event_booths where id in (a,solo) returning id,event_booth_id
  ) insert into public.booth_tasks(team_id,event_id,event_booth_id,source_request_id)
    select s.team,s.sibling,event_booth_id,id from requests;
  select jsonb_agg(to_jsonb(x) order by normalized_booth_code) into old_booths from public.event_booths x where event_map_id=mid;
  select jsonb_agg(jsonb_build_array(to_jsonb(t),to_jsonb(r)) order by t.id) into before_tasks
    from public.booth_tasks t join public.source_requests r on r.id=t.source_request_id where t.event_id=s.sibling;
  select to_jsonb(j) into strict before_join from private.task_joined_booths j where id=joined;
  set local role authenticated;
  draft:=pg_temp.draft(s,2801,false,true);
  perform public.add_event_map_template(s.team,s.sibling,draft,1);
  started:=clock_timestamp();
  result:=public.preview_event_map_replacement(s.team,s.sibling,mid,draft,1);
  elapsed:=extract(epoch from clock_timestamp()-started)*1000;
  assert elapsed<25000 and result @> '{"blocked":[],"matched_count":4,"booth_count":5602}';
  reset role;
  insert into metrics values('large preview',round(elapsed,2)||' ms');
  set local role authenticated;
  started:=clock_timestamp();
  result:=public.replace_event_map(s.team,s.sibling,mid,old_map.template_version_id,draft,1,op);
  elapsed:=extract(epoch from clock_timestamp()-started)*1000;
  assert elapsed<25000 and result->>'booth_count'='5602';
  assert coalesce(current_setting('sokubuy.skip_booth_snapshot_validation',true),'')='';
  assert current_setting('stallrun.map_replacement',true)='';
  assert result=public.replace_event_map(s.team,s.sibling,mid,old_map.template_version_id,draft,1,op);
  reset role;
  insert into metrics values('large replace',round(elapsed,2)||' ms');
  select template_version_id into strict next_version from public.event_maps where id=mid and published_booth_count=5602;
  assert next_version<>old_map.template_version_id;
  assert (select count(*)=5602 and bool_and(cell_key like 'new-%' and is_current_unit) from public.event_booths where event_map_id=mid);
  assert (select count(*)=2 from public.event_booths where id in (solo,url_only) and info_url='https://example.test/keep'
    and ((id=solo and normalized_booth_code='AA-02a') or (id=url_only and normalized_booth_code='AA-03b')));
  assert (select count(*)=2 from public.event_booths where (id=a and normalized_booth_code='AA-01a') or (id=b and normalized_booth_code='AA-01b'));
  assert (select to_jsonb(j)=before_join from private.task_joined_booths j where id=joined);
  assert jsonb_array_length(before_tasks)=2 and before_tasks=(select jsonb_agg(jsonb_build_array(to_jsonb(t),to_jsonb(r)) order by t.id)
    from public.booth_tasks t join public.source_requests r on r.id=t.source_request_id where t.event_id=s.sibling);
  assert (select jsonb_array_length(previous_booths)=5600 and previous_booths=old_booths and previous_map=to_jsonb(old_map)
    from private.event_map_replacements where map_id=mid and replacement_version_id=next_version);

  -- An ordinary update must first hit the BEFORE immutability guard.
  begin
    update public.event_booths set cell_key='forged' where id=solo;
    raise exception 'direct update accepted';
  exception when sqlstate '55000' then null; end;
  -- Admit the row to the AFTER UPDATE validator via this transaction's real history
  -- receipt. Test both validators again with a forged client-side custom setting.
  foreach guard in array array['','on'] loop
    if guard='on' then perform set_config('sokubuy.skip_booth_snapshot_validation',guard,true); end if;
    begin
      insert into public.event_booths(team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry,
        unit_order,unit_prefix,unit_number)
        select team_id,event_id,event_map_id,'forged','a','ZZ-99a',geometry,1,'ZZ',99 from public.event_booths where id=solo;
      raise exception 'invalid insert accepted';
    exception when check_violation then assert sqlerrm='booth must exactly match a published snapshot unit'; end;
    begin
      perform set_config('stallrun.map_replacement',next_version::text,true);
      update public.event_booths set cell_key='forged' where id=solo;
      raise exception 'invalid update accepted';
    exception when check_violation then assert sqlerrm='booth must exactly match a published snapshot unit'; end;
  end loop;
  perform set_config('sokubuy.skip_booth_snapshot_validation','',true);
end $$;
select * from metrics where metric like 'large%';
rollback;
