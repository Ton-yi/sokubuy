begin;
set local lock_timeout='5s';
set local statement_timeout='90s';

do $$
declare r record;
begin
  if has_schema_privilege('anon','private','usage') then raise exception 'anon can use private'; end if;
  if to_regprocedure('public.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean)') is not null
    or to_regprocedure('private.create_customer_portal_link(uuid,uuid,uuid,uuid,text,text,timestamptz,boolean)') is not null then
    raise exception 'Unchecked rotation overload is still available';
  end if;
  for r in select c.oid,c.relname,n.nspname,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('private','public') and c.relkind in ('r','p','v','m','f')
  loop
    if has_table_privilege('anon',r.oid,'select,insert,update,delete') or has_any_column_privilege('anon',r.oid,'select,insert,update') then
      raise exception 'Unexpected anon ACL on %',r.relname;
    end if;
    if r.nspname='private' and r.relname in ('customer_portal_links','customer_portal_secret','customer_portal_events','customer_portal_receipts') then
      if has_table_privilege('authenticated',r.oid,'select,insert,update,delete,truncate,references,trigger') or not r.relrowsecurity
        or not exists(select from pg_policies where (schemaname,tablename,policyname)=(r.nspname,r.relname,'deny_clients')
          and cmd='ALL' and roles @> array['anon','authenticated']::name[] and qual='false' and with_check='false') then
        raise exception 'Private table protection failed for %',r.relname;
      end if;
    end if;
  end loop;
  for r in select p.oid,p.proname,p.prosecdef,n.nspname,p.proconfig,p.proacl,p.proowner from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='private' or (n.nspname='public' and p.proname like '%customer_portal%')
  loop
    if r.nspname='private' and has_function_privilege('anon',r.oid,'execute') then
      raise exception 'Unexpected anon function ACL on %',r.proname;
    end if;
    if strpos(r.proname,'customer_portal')=0 then continue; end if;
    if r.nspname='public' and r.oid=any(array[
      to_regprocedure('public.customer_portal_authorize_notice_image_reads(text,text,text[])'),
      to_regprocedure('public.customer_portal_prepare_demand_image_upload(text,text,text,integer,uuid,uuid)'),
      to_regprocedure('public.customer_portal_finalize_demand_image_upload(text,uuid)'),
      to_regprocedure('public.customer_portal_abort_demand_image_upload(uuid,boolean)'),
      to_regprocedure('public.customer_portal_complete_demand_image_cleanup(jsonb)'),
      to_regprocedure('public.customer_portal_authorize_demand_image_reads(text,jsonb)'),
      to_regprocedure('public.customer_portal_claim_demand_image_discard(text,jsonb)'),
      to_regprocedure('public.customer_portal_prepare_chat_image_upload(text,uuid,text,integer,text)'),
      to_regprocedure('public.customer_portal_finalize_chat_image_upload(text,uuid)'),
      to_regprocedure('public.customer_portal_abort_chat_image_upload(uuid,boolean)'),
      to_regprocedure('public.customer_portal_complete_chat_image_cleanup(jsonb)'),
      to_regprocedure('public.customer_portal_authorize_chat_image_reads(text,uuid,jsonb)'),
      to_regprocedure('public.customer_portal_claim_chat_image_discard(text,uuid,jsonb)')]) then
      if not r.prosecdef or r.proconfig is distinct from array['search_path=""']
        or not has_function_privilege('service_role',r.oid,'execute')
        or has_function_privilege('anon',r.oid,'execute') or has_function_privilege('authenticated',r.oid,'execute')
        or exists(select from aclexplode(coalesce(r.proacl,acldefault('f',r.proowner))) where grantee=0) then
        raise exception 'Invalid service RPC configuration on %',r.proname;
      end if;
      continue;
    end if;
    if r.nspname='private' and r.proname like 'customer_portal_%'
      and r.oid is distinct from to_regprocedure('private.customer_portal_notice_image_in_use(text)') then
      if has_function_privilege('authenticated',r.oid,'execute') then raise exception 'Exposed internal helper %',r.proname; end if;
    elsif r.nspname='public' and r.proname like 'customer_portal_%' then
      if not r.prosecdef or not has_function_privilege('anon',r.oid,'execute') or not has_function_privilege('authenticated',r.oid,'execute')
        or r.proconfig is distinct from array['search_path=""'] then raise exception 'Portal ACL or definer configuration on %',r.proname; end if;
    elsif has_function_privilege('anon',r.oid,'execute') or not has_function_privilege('authenticated',r.oid,'execute')
      or r.prosecdef<>(r.nspname='private') then raise exception 'Manager ACL on %',r.proname;
    end if;
  end loop;
end $$;

create function pg_temp.check_portal(ok boolean,label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Customer portal verification failed: %',label; end if;
end $$;

create function pg_temp.portal_actor(actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(actor::text,''),true);
  perform set_config('request.jwt.claims',case when actor is null then '{"role":"anon"}'
    else jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text end,true);
end $$;

create function pg_temp.manager_error(stmt text,expected text,t uuid,e uuid,id uuid,op uuid default gen_random_uuid(),
  expected_message text default null,link uuid default null,revision integer default null)
returns void language plpgsql as $$
begin
  begin
    execute stmt using t,e,id,op,link,revision;
  exception when others then
    if sqlstate<>expected or (expected_message is not null and sqlerrm<>expected_message) then raise; end if;
    return;
  end;
  raise exception 'Expected manager SQLSTATE % for %',expected,stmt;
end $$;

create function pg_temp.portal_error(token text,action text,command jsonb,expected text,message text default null,op uuid default gen_random_uuid())
returns void language plpgsql as $$
begin
  begin
    case action
      when 'snapshot' then perform public.customer_portal_snapshot(token);
      when 'add' then perform public.customer_portal_add_demand(token,op,command);
      when 'edit' then perform public.customer_portal_edit_task(token,op,command);
      when 'remove' then perform public.customer_portal_remove_task(token,op,command);
      else raise exception 'Unknown fixture action';
    end case;
  exception when others then
    if sqlstate<>expected or (message is not null and sqlerrm<>message) then raise; end if;
    return;
  end;
  raise exception 'Expected % to raise %',action,expected;
end $$;

create function pg_temp.invalid_token(token text) returns void language plpgsql as $$
declare action text;
begin
  foreach action in array array['snapshot','add','edit','remove'] loop
    perform pg_temp.portal_error(token,action,null,'42501','This share link is invalid, expired, or has been revoked.');
  end loop;
end $$;

create function pg_temp.portal_item(task uuid,name text) returns jsonb language sql as $$
  select jsonb_build_object('taskId',task,'name',name,'quantity',1,'referenceUnitPriceMinor',100,'maxUnitPriceMinor',200);
$$;

create function pg_temp.add_command(booth uuid,task uuid,name text) returns jsonb language sql as $$
  select jsonb_build_object('boothId',booth,'items',jsonb_build_array(pg_temp.portal_item(task,name)),'priority','normal');
$$;

create function pg_temp.check_lock(token text,task uuid,reason text) returns jsonb language plpgsql as $$
declare item jsonb; command jsonb;
begin
  select j into strict item from jsonb_array_elements(public.customer_portal_snapshot(token)->'tasks') j where j->>'taskId'=task::text;
  perform pg_temp.check_portal(item->'locked'='true' and item->>'lockReason'=reason,reason||' snapshot');
  command:=jsonb_build_object('taskId',task,'expectedVersion',item->>'taskVersion');
  perform pg_temp.portal_error(token,'edit',command||'{"note":"locked edit"}','23514');
  perform pg_temp.portal_error(token,'remove',command,'23514');
  return item;
end $$;

do $$
declare
  owner_id uuid:=gen_random_uuid(); runner uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
  team uuid:=gen_random_uuid(); event1 uuid:=gen_random_uuid(); event2 uuid:=gen_random_uuid();
  other_team uuid:=gen_random_uuid(); other_customer uuid:=gen_random_uuid();
  customer uuid:=gen_random_uuid(); customer_b uuid; venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid();
  team_customer uuid:=gen_random_uuid(); event2_customer uuid; guest_lead uuid:=gen_random_uuid();
  duplicate_name constant text:='A customer with this name already exists. Select the customer from the list.';
  stale_rotation constant text:='The share link changed. Refresh before rotating.';
  rotate_sql constant text:='select public.create_customer_portal_link($1,$2,$4,$3,null,''editable'',null,true,$5,$6)';
  create_sql constant text:='select public.create_customer_portal_link($1,$2,$4,$3,null,''editable'',null,false,$5,$6)';
  stale_link private.customer_portal_links;
  lock_context text;
  template uuid:=gen_random_uuid(); map1 uuid; map2 uuid; map_other uuid;
  booth uuid; split_a uuid; split_b uuid; booth_day2 uuid; booth_other uuid;
  day1 date:='2099-11-27'; day2 date:='2099-11-28';
  mapfile constant jsonb:='{"format":"stallrun.map-template.v1","name":"Portal map","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"c1","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
             {"id":"c2","prefix":"A","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.4,"y":0.1,"width":0.1,"height":0.1}}]}';
  op uuid:=gen_random_uuid(); edit_op uuid:=gen_random_uuid(); remove_op uuid:=gen_random_uuid(); add_op uuid:=gen_random_uuid();
  token text; old_token text; b_token text; other_token text; expired_token text; signed_tokens text[]; bad text; action text;
  link uuid; link_b uuid; other_link uuid; current_link uuid; last_access timestamptz;
  task uuid:=gen_random_uuid(); sibling uuid:=gen_random_uuid(); joined_task uuid:=gen_random_uuid();
  foreign_task uuid:=gen_random_uuid(); other_task uuid:=gen_random_uuid(); imported uuid:=gen_random_uuid(); req uuid:=gen_random_uuid();
  command jsonb; patch jsonb; removed jsonb; added jsonb; edited jsonb; item jsonb; snap jsonb; data jsonb; saved jsonb; listing jsonb;
  version_id uuid; receipt uuid; proposal uuid; record_id uuid; before_source jsonb; rel text; reason text; leaked boolean; scopes text[];
  expiry timestamptz:=clock_timestamp()+interval '30 days';
begin
  insert into auth.users(id) values(owner_id),(runner),(outsider),(guest_lead);
  insert into public.teams(id,name,created_by) values(team,'Portal verification',owner_id),(other_team,'Independent team',outsider);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Manager display','member'),(team,runner,'member','Runner display','event_guest'),
    (team,guest_lead,'member','Guest manager','event_guest'),
    (other_team,outsider,'owner','Outsider','member');
  insert into public.events(team_id,id,name) values(team,event1,'Portal first'),(team,event2,'Portal second');
  insert into public.event_members(team_id,event_id,user_id,role) values(team,event1,guest_lead,'lead');
  insert into public.venues(team_id,id,name) values(team,venue,'Tokyo');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'East');
  insert into private.demand_customers(team_id,id,source_system,customer_ref,display_name) values
    (team,customer,'external','a','Alice'),(team,team_customer,'external','team-only','  A reusable customer  '),
    (other_team,other_customer,'external','x','Foreign customer');

  set local role authenticated;
  perform pg_temp.portal_actor(owner_id);
  perform public.set_event_days(team,event1,array[day1,day2],0);
  perform public.set_event_days(team,event2,array[day1],0);
  perform public.save_map_draft(team,null,template,0,mapfile,jsonb_build_object('venueId',venue,'venueName','Tokyo','hallId',hall,'hallName','East'),null,gen_random_uuid());
  map1:=(public.apply_activity_map_for_day(team,event1,hall,template,1,0,gen_random_uuid(),day1)->>'published_map_id')::uuid;
  map2:=(public.apply_activity_map_for_day(team,event1,hall,template,1,0,gen_random_uuid(),day2)->>'published_map_id')::uuid;
  map_other:=(public.apply_activity_map_for_day(team,event2,hall,template,1,0,gen_random_uuid(),day1)->>'published_map_id')::uuid;
  select id into strict booth from public.event_booths where event_map_id=map1 and normalized_booth_code='A-01';
  select id into strict split_a from public.event_booths where event_map_id=map1 and normalized_booth_code='A-02a';
  select id into strict split_b from public.event_booths where event_map_id=map1 and normalized_booth_code='A-02b';
  select id into strict booth_day2 from public.event_booths where event_map_id=map2 and normalized_booth_code='A-01';
  select id into strict booth_other from public.event_booths where event_map_id=map_other and normalized_booth_code='A-01';
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(team,event1,runner,day1);
  -- Immutable imported row carries both public images and deliberately unsuitable references.
  insert into public.source_requests(id,team_id,event_id,source_system,external_request_id,raw_payload,payload_hash,
    requested_booth_code,item_name,quantity_requested,priority,event_booth_id,customer_id,unit_label,request_images)
    values(req,team,event1,'external','import','{"internal":"raw-payload-marker"}',repeat('a',64),
      'A-01','Imported item',1,'normal',booth,customer,'件',
      '[{"url":"https://example.test/request?width=800&design=1"},{"url":"http://unsafe.test"},{"url":"javascript:bad"},{"url":"data:text/plain,bad"},
        {"url":"https://example.test:99999/bad"},{"path":"private-storage-path"},{"url":"https://excluded.test/image"},
        {"url":"https://cdn.test/img?width=800&X-Amz-Signature=test"},{"url":"https://cdn.test/img?token=test"},
        {"url":"https://cdn.test/img?sig=test"},{"url":"https://cdn.test/img?X-Goog-Credential=test"},
        {"url":"https://cdn.test/img?apikey=test"},{"url":"https://cdn.test/img?key=test"},{"url":"https://cdn.test/Object/Sign/image"},
        {"url":"https://user:pass@cdn.test/img.png"},{"url":"https://cdn.test/img?%74oken=test"},
        {"url":"https://cdn.test/img?design=a?b&sIg=test"},{"url":"https://cdn.test/img?authorization=test"},
        {"url":"https://media.test/storage/v1/object/sign/private/image?token=private-storage-path"},
        {"url":"https://cdn.test/media/storage/v1/object/public/catalog/cover.jpg"},
        {"url":"https://media.test/storage/v1/object/public/catalog/../cover.jpg"},
        {"url":"https://media.test/storage/v1/render/image/public/catalog/./cover.jpg"},
        {"url":"https://media.test/storage/v1/object/public/catalog//cover.jpg"},
        {"url":"https://media.test/storage/v1/object/public/catalog/%2e%2e/cover.jpg"},
        {"url":"https://media.test/storage/v1/object/public/catalog/cover.jpg?width=100"},
        {"url":"https://media.test/storage/v1/object/public/catalog/cover.jpg"}]');
  insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id,assigned_to) values(imported,team,event1,req,booth,owner_id);
  insert into private.demand_booth_details(team_id,event_id,event_booth_id,images,booth_url)
    values(team,event1,booth,'[{"url":"https://example.test/request?width=800&design=1"},{"url":"https://example.test/booth"}]','https://example.test/circle');
  insert into private.booth_task_notes(team_id,event_id,event_booth_id,note,image_paths,version)
    values(team,event1,booth,'staff-only-note','["https://example.test/private-staff-image"]',1);
  insert into private.demand_booth_customer_notes(team_id,event_id,event_booth_id,customer_id,note) values(team,event1,booth,customer,'staff-customer-note');
  insert into private.activity_booth_catalog_exclusions(team_id,event_id,event_booth_id,image_refs) values(team,event1,booth,'["https://excluded.test/image"]');

  set local role authenticated;
  data:=public.create_customer_portal_link(team,event2,gen_random_uuid(),null,'Second event only');
  event2_customer:=(data#>>'{link,customerId}')::uuid;
  listing:=public.list_customer_portal_links(team,event1);
  perform pg_temp.check_portal(listing#>>'{customers,0,customerId}'=customer::text and
    listing->'customers' @> jsonb_build_array(jsonb_build_object('customerId',team_customer,'taskCount',0,'activeLink',null))
    and not (listing->'customers' @> jsonb_build_array(jsonb_build_object('customerId',other_customer))),'ordered team customer selection');
  perform pg_temp.portal_actor(guest_lead);
  listing:=public.list_customer_portal_links(team,event1);
  perform pg_temp.check_portal(jsonb_array_length(listing->'customers')=1 and listing#>>'{customers,0,customerId}'=customer::text,
    'event-only manager sees only event customers');
  foreach bad in array array['Second event only','New guest customer'] loop
    perform pg_temp.manager_error(format('select public.create_customer_portal_link($1,$2,$4,null,%L)',bad),'42501',
      team,event1,null,expected_message=>'Only team members can create new customer records.');
  end loop;
  perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4,$3)','42501',
    team,event1,event2_customer,expected_message=>'This customer is unavailable.');
  perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4,null,'' Alice '')','23505',
    team,event1,null,expected_message=>duplicate_name);
  perform pg_temp.portal_actor(owner_id);
  foreach bad in array array['Alice','　Alice  ','A reusable customer','  A reusable customer　'] loop
    perform pg_temp.manager_error(format('select public.create_customer_portal_link($1,$2,$4,null,%L)',bad),'23505',
      team,event1,null,expected_message=>duplicate_name);
  end loop;
  foreach bad in array array[E'Invalid\nname',repeat('n',201)] loop
    perform pg_temp.manager_error(format('select public.create_customer_portal_link($1,$2,$4,null,%L)',bad),'22023',team,event1,null);
  end loop;
  data:=public.create_customer_portal_link(team,event1,op,customer);
  old_token:=data->>'token'; link:=(data#>>'{link,linkId}')::uuid;
  perform pg_temp.check_portal(old_token ~ '^[0-9a-f]{64}$' and data#>>'{link,tokenHint}'=right(old_token,4)
    and data->'duplicate'='false' and data#>>'{link,status}'='active','issued secret and hint');
  saved:=public.create_customer_portal_link(team,event1,op,customer);
  perform pg_temp.check_portal(saved=jsonb_build_object('token',null,'duplicate',true,'link',data->'link'),'create replay redaction');
  perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4,$3,null,''editable'')','23505',team,event1,customer,op);
  perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4,$3)','23505',team,event1,customer);
  perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4,$3)','42501',team,event1,other_customer);
  perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4,$3,''also named'')','22023',team,event1,customer);
  perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4)','22023',team,event1,customer);
  perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4,$3,null,''editable'',now()-interval ''1 day'')','22023',team,event1,customer);
  perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4,$3,null,''editable'',''infinity'')','22023',team,event1,customer);
  data:=public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Bob private','editable');
  customer_b:=(data#>>'{link,customerId}')::uuid; link_b:=(data#>>'{link,linkId}')::uuid; b_token:=data->>'token';
  data:=public.create_customer_portal_link(team,event2,gen_random_uuid(),customer,null,'editable');
  other_link:=(data#>>'{link,linkId}')::uuid; other_token:=data->>'token';
  data:=public.create_customer_portal_link(team,event1,gen_random_uuid(),team_customer,null,'editable',expiry);
  expired_token:=data->>'token'; current_link:=(data#>>'{link,linkId}')::uuid;
  reset role;
  perform pg_temp.check_portal((select source_system='stallrun.task-entry'
    and customer_ref=encode(sha256(convert_to('Bob private','UTF8')),'hex') from private.demand_customers where id=customer_b),
    'new portal customer shares the staff task-entry source and reference');
  -- A read-only transaction rejects SELECT FOR UPDATE. Roll back just this
  -- subtransaction to restore read-write mode for the remaining fixtures.
  begin
    set local transaction_read_only=on;
    perform pg_temp.check_portal((private.customer_portal_resolve(b_token,false)).id=link_b,'unlocked snapshot lookup');
    begin
      perform private.customer_portal_resolve(b_token,true);
      raise exception 'Portal writer resolved without taking its locks';
    exception when read_only_sql_transaction then null; end;
    begin
      perform public.customer_portal_snapshot(b_token);
      raise exception 'First access skipped telemetry';
    exception when read_only_sql_transaction then
      get stacked diagnostics lock_context=pg_exception_context;
      perform pg_temp.check_portal(strpos(lower(lock_context),'for key share')>0,'telemetry locks the event before the link');
    end;
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  stale_link:=private.customer_portal_resolve(expired_token,false);
  update private.customer_portal_links set expires_at=clock_timestamp()-interval '1 second' where id=current_link;
  begin
    perform private.customer_portal_lock_for_access(stale_link);
    raise exception 'Expired link authorized from a stale read';
  exception when insufficient_privilege then
    perform pg_temp.check_portal(sqlerrm='This share link is invalid, expired, or has been revoked.','expired locked refresh');
  end;
  insert into private.customer_portal_events(team_id,event_id,link_id,customer_id,event_kind,actor_kind,occurred_at)
    values(team,event1,link,customer,'portal_accessed','customer_portal',clock_timestamp()-interval '6 minutes');
  set local role anon;
  perform pg_temp.portal_actor(null);
  foreach bad in array array[null::text,'','bad',repeat('0',64),repeat('A',64),expired_token] loop perform pg_temp.invalid_token(bad); end loop;
  foreach rel in array array['public.booth_tasks','public.source_requests','public.events','private.customer_portal_links',
    'private.customer_portal_secret','private.customer_portal_events','private.customer_portal_receipts'] loop
    begin execute format('select 1 from %s limit 1',rel); raise exception 'Direct read on %',rel;
    exception when insufficient_privilege then null; end;
  end loop;
  snap:=public.customer_portal_snapshot(old_token);
  perform pg_temp.check_portal(snap->'catalog'='null' and snap#>'{portal,effectiveCanEdit}'='false','read-only projection');
  foreach action in array array['add','edit','remove'] loop
    perform pg_temp.portal_error(old_token,action,'{}','42501','This share link is read-only.');
  end loop;
  perform pg_temp.manager_error('select public.list_customer_portal_links($1,$2)','42501',team,event1,null);
  perform public.customer_portal_add_demand(b_token,add_op,pg_temp.add_command(booth,foreign_task,'Screen print'));
  perform public.customer_portal_add_demand(other_token,add_op,pg_temp.add_command(booth_other,other_task,'Other event item'));
  set local role authenticated;
  perform pg_temp.portal_actor(owner_id);
  op:=gen_random_uuid();
  saved:=public.update_customer_portal_link(team,event1,op,link,1,'editable',expiry);
  perform pg_temp.check_portal(saved#>>'{link,accessMode}'='editable' and (saved#>>'{link,expiresAt}')::timestamptz=expiry
    and saved#>>'{link,revision}'='2' and public.update_customer_portal_link(team,event1,op,link,1,'editable',expiry)=saved,'update replay');
  perform pg_temp.manager_error('select public.update_customer_portal_link($1,$2,$4,$3,1,''read_only'')','23505',team,event1,link,op);
  perform pg_temp.manager_error('select public.update_customer_portal_link($1,$2,$4,$3,1,''editable'')','PT409',team,event1,link);
  perform pg_temp.manager_error('select public.update_customer_portal_link($1,$2,$4,$3,2,''editable'',now())','22023',team,event1,link);
  perform pg_temp.manager_error('select public.update_customer_portal_link($1,$2,$4,$3,2,''editable'',''-infinity'')','22023',team,event1,link);
  perform pg_temp.manager_error('select public.update_customer_portal_link($1,$2,$4,$3,1,''editable'')','42501',team,event1,other_link);
  perform pg_temp.manager_error('select public.revoke_customer_portal_link($1,$2,$4,$3,1)','42501',team,event1,other_link);
  perform pg_temp.manager_error('select public.revoke_customer_portal_link($1,$2,$4,$3,1)','PT409',team,event1,link);
  perform pg_temp.manager_error(rotate_sql,'22023',team,event1,customer);
  perform pg_temp.manager_error(rotate_sql,'22023',team,event1,customer,link=>link);
  perform pg_temp.manager_error(rotate_sql,'22023',team,event1,customer,revision=>2);
  perform pg_temp.manager_error(rotate_sql,'22023',team,event1,customer,link=>link,revision=>0);
  perform pg_temp.manager_error(create_sql,'22023',team,event1,customer,link=>link);
  perform pg_temp.manager_error(create_sql,'22023',team,event1,customer,revision=>2);
  perform pg_temp.manager_error(rotate_sql,'PT409',team,event1,customer,expected_message=>stale_rotation,link=>link,revision=>1);
  perform pg_temp.manager_error(rotate_sql,'PT409',team,event1,customer,expected_message=>stale_rotation,link=>link_b,revision=>2);
  op:=gen_random_uuid();
  data:=public.create_customer_portal_link(team,event1,op,customer,null,'editable',null,true,link,2);
  token:=data->>'token'; current_link:=(data#>>'{link,linkId}')::uuid;
  perform pg_temp.check_portal(token<>old_token and current_link<>link,'rotation issued a new capability');
  saved:=public.create_customer_portal_link(team,event1,op,customer,null,'editable',null,true,link,2);
  perform pg_temp.check_portal(saved->'duplicate'='true' and saved->'token'='null' and saved->'link'=data->'link','rotation retry');
  perform pg_temp.manager_error(rotate_sql,'23505',team,event1,customer,op,link=>link_b,revision=>2);
  perform pg_temp.manager_error(rotate_sql,'23505',team,event1,customer,op,link=>link,revision=>1);
  perform pg_temp.manager_error(rotate_sql,'PT409',team,event1,customer,expected_message=>stale_rotation,link=>link,revision=>2);
  perform pg_temp.manager_error('select public.update_customer_portal_link($1,$2,$4,$3,3,''editable'')','23514',team,event1,link);
  perform pg_temp.manager_error('select public.revoke_customer_portal_link($1,$2,$4,$3,3)','23514',team,event1,link);
  foreach bad in array array[runner::text,outsider::text] loop
    perform pg_temp.portal_actor(bad::uuid);
    perform pg_temp.manager_error('select public.list_customer_portal_links($1,$2)','42501',team,event1,null);
    perform pg_temp.manager_error('select public.create_customer_portal_link($1,$2,$4,$3)','42501',team,event1,customer);
    perform pg_temp.manager_error('select public.update_customer_portal_link($1,$2,$4,$3,1,''editable'')','42501',team,event1,current_link);
    perform pg_temp.manager_error('select public.revoke_customer_portal_link($1,$2,$4,$3,1)','42501',team,event1,current_link);
  end loop;
  -- The outsider can use Alice's bearer but has no membership in the team.
  snap:=public.customer_portal_snapshot(token);
  perform pg_temp.check_portal(snap#>>'{portal,customerName}'='Alice' and snap#>'{portal,effectiveCanEdit}'='true'
    and jsonb_array_length(snap->'tasks')=1 and snap#>'{catalog,canAdd}'='true'
    and snap#>'{portal,days}'=to_jsonb(array[day1,day2]) and snap#>'{portal,frozenDays}'='[]','authenticated bearer scope');
  perform pg_temp.check_portal((snap-array['portal','tasks','catalog'])='{}' and (snap->'portal') ?& array['linkId','eventName','eventStatus',
    'eventClosed','eventFinalized','customerName','accessMode','effectiveCanEdit','expiresAt','tokenHint','revision','days','frozenDays']
    and (snap->'catalog')-array['days','canAdd','halls']='{}' and (snap#>'{catalog,halls,0}')-array['id','day','name','venueName','mapId','numbering','canAdd','booths']='{}'
    and (snap#>'{catalog,halls,0,booths,0}')-array['id','code','prefix','number','suffix','cellId','hasIndependentTasks','boothName','boothInfoUrl','existingProducts','hasCatalogImages','joinedBooth']='{}',
    'portal and catalog property names');
  item:=snap#>'{tasks,0}';
  perform pg_temp.check_portal(item ?& array['taskId','taskVersion','requestId','eventBoothId','eventMapId','boothIsMapped','eventDay',
    'venueName','hallName','boothCode','boothName','boothInfoUrl','itemName','quantityRequested','unitLabel','referenceUnitPriceMinor',
    'maxUnitPriceMinor','priority','note','externalImages','executionStatus','resultStatus','provisional','purchase','pendingAllocation',
    'settlementFrozen','settlementLocationLocked','locked','lockReason'],'task property names');
  perform pg_temp.check_portal(item->>'taskId'=imported::text and item->>'boothInfoUrl'='https://example.test/circle'
    and item->'externalImages'='[{"url":"https://example.test/request?width=800&design=1","source":"request"},
      {"url":"https://media.test/storage/v1/object/public/catalog/cover.jpg","source":"request"},{"url":"https://example.test/booth","source":"booth"}]'
    and item->'locked'='false' and item->'purchase'='null','scoped images, mapping and purchase');
  foreach bad in array array['Bob private',foreign_task::text,other_task::text,owner_id::text,'assignedTo','assigneeIds','boothTaskNote',
    'boothCustomerNote','staff-only-note','staff-customer-note','private-storage-path','http://','javascript:','data:text','excluded.test',
    'raw_payload','raw-payload-marker','catalogImages','"customers"'] loop
    perform pg_temp.check_portal(strpos(snap::text,bad)=0,'prohibited projection field or value');
  end loop;
  foreach bad in array array[foreign_task::text,other_task::text] loop
    command:=jsonb_build_object('taskId',bad,'expectedVersion','1');
    perform pg_temp.portal_error(token,'edit',command||'{"note":"test"}','42501');
    perform pg_temp.portal_error(token,'remove',command,'42501');
  end loop;
  set local role anon;
  perform pg_temp.portal_actor(null);
  perform pg_temp.invalid_token(old_token);
  begin
    set local transaction_read_only=on;
    perform pg_temp.check_portal(public.customer_portal_snapshot(token)=snap,'throttled anon snapshot requires no locks or writes');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  reset role;
  select last_accessed_at into strict last_access from private.customer_portal_links where id=current_link;
  perform pg_temp.check_portal((select count(*)=2 from private.customer_portal_events where link_id=link and event_kind='portal_accessed'),
    'a later access after five minutes is audited');
  update private.customer_portal_links set last_accessed_at=last_access-interval '10 seconds' where id=current_link;
  set local role anon;
  perform public.customer_portal_snapshot(token);
  reset role;
  perform pg_temp.check_portal((select last_accessed_at=last_access-interval '10 seconds' from private.customer_portal_links where id=current_link)
    and (select count(*)=1 from private.customer_portal_events where link_id=current_link and event_kind='portal_accessed'),'access throttles');
  update private.customer_portal_links set last_accessed_at=last_access-interval '70 seconds' where id=current_link;

  set local role anon;
  perform public.customer_portal_snapshot(token);
  command:=pg_temp.add_command(booth,task,'First')||jsonb_build_object('note','Original note','items',
    jsonb_build_array(pg_temp.portal_item(task,'First'),pg_temp.portal_item(sibling,'Sibling')));
  added:=public.customer_portal_add_demand(token,add_op,command);
  perform pg_temp.check_portal(added->'taskIds'=to_jsonb(array[task,sibling]) and jsonb_typeof(added->'revision')='string'
    and public.customer_portal_add_demand(token,add_op,command)=added,'multi-product add and replay');
  perform pg_temp.portal_error(token,'add',command||'{"priority":"low"}','23505',null,add_op);
  perform pg_temp.portal_error(token,'add',command||'{"customerId":null}','22023');
  perform pg_temp.portal_error(token,'add',jsonb_set(command,'{items,1,extra}','true'),'22023');
  perform pg_temp.portal_error(token,'add',jsonb_set(command,'{items,1,taskId}','"invalid-uuid"'),'22023');
  perform pg_temp.portal_error(token,'add',command||jsonb_build_object('items',jsonb_build_array(pg_temp.portal_item(gen_random_uuid(),'Atomic'),
    pg_temp.portal_item(gen_random_uuid(),'Bad')||'{"quantity":0}')),'22023');
  perform pg_temp.portal_error(token,'add',command||'{"boothId":"bad"}','22023');
  perform pg_temp.portal_error(token,'add',command||'{"items":[]}','22023');
  perform pg_temp.portal_error(token,'add',command||jsonb_build_object('items',
    (select jsonb_agg(pg_temp.portal_item(gen_random_uuid(),'Many')) from generate_series(1,51))),'22023');
  perform pg_temp.portal_error(token,'add',command||jsonb_build_object('boothId',gen_random_uuid()),'PT409');
  perform pg_temp.portal_error(token,'add',command||jsonb_build_object('boothId',booth_other),'PT409');
  perform pg_temp.portal_error(token,'add',command||jsonb_build_object('joinedBoothId',gen_random_uuid()),'PT409');
  perform public.customer_portal_add_demand(token,gen_random_uuid(),
    pg_temp.add_command(split_a,joined_task,'Joined')||jsonb_build_object('joinedBoothId',split_b));
  reset role;
  update private.task_joined_booths set image_paths='["https://example.test/private-joined-image"]'
    where (team_id,event_id,booth_a_id,booth_b_id)=(team,event1,split_a,split_b);
  perform pg_temp.check_portal(found,'joined staff image fixture');
  set local role anon;
  perform pg_temp.portal_error(token,'add',pg_temp.add_command(split_b,gen_random_uuid(),'Overlapping half'),'23P01');
  snap:=public.customer_portal_snapshot(token);
  select j into strict item from jsonb_array_elements(snap->'tasks') j where j->>'taskId'=joined_task::text;
  perform pg_temp.check_portal(item->'joinedBoothIds'=to_jsonb(array[split_a,split_b]) and
    item->'joinedBoothCodes'='["A-02a","A-02b"]' and jsonb_array_length(snap->'tasks')=4,'joined booth and atomic invalid batch');
  perform pg_temp.check_portal(item->'externalImages'='[]' and strpos(snap::text,'private-joined-image')=0
    and strpos(snap::text,'private-staff-image')=0,'staff booth and joined-booth pictures stay private');
  reset role;
  select to_jsonb(r) into strict before_source from public.source_requests r join public.booth_tasks t on t.source_request_id=r.id where t.id=task;
  perform pg_temp.check_portal(before_source->>'source_system'='stallrun.customer-portal' and before_source->>'external_request_id'=task::text
    and before_source->>'customer_demand_id'<>add_op::text and before_source->>'customer_id'=customer::text and before_source->'unit_label'='null'
    and exists(select from public.operation_receipts p join public.event_changes c using(team_id,event_id,op_id,revision)
      where p.op_id=(before_source->>'customer_demand_id')::uuid and p.actor_id=owner_id and p.command_type='customer_portal_add'
        and c.changes @> jsonb_build_array(jsonb_build_object('entityId',task,'customerName','Alice','actorKind','customer_portal'))),'receipt actor, demand ID and source lineage');
  update public.halls set archived_at=now() where id=hall;
  set local role anon;
  perform pg_temp.portal_error(token,'add',command,'PT409');
  reset role;
  update public.halls set archived_at=null where id=hall;

  set local role anon;
  patch:=jsonb_build_object('taskId',task,'expectedVersion','1','itemName','Changed','quantityRequested',3,
    'referenceUnitPriceMinor',125,'maxUnitPriceMinor',250,'priority','high','note','Edited note');
  edited:=public.customer_portal_edit_task(token,edit_op,patch);
  perform pg_temp.check_portal(edited->>'taskVersion'='2' and edited->>'taskId'=task::text and
    public.customer_portal_edit_task(token,edit_op,patch)=edited,'edit response and replay');
  perform pg_temp.portal_error(token,'edit',patch||'{"note":"different"}','23505',null,edit_op);
  perform pg_temp.portal_error(token,'edit',patch,'PT409');
  perform pg_temp.portal_error(token,'edit',patch||'{"expectedVersion":"2","customerId":null}','22023');
  perform pg_temp.portal_error(token,'edit',jsonb_build_object('taskId',task,'expectedVersion','2'),'22023');
  perform pg_temp.portal_error(token,'edit',patch||'{"taskId":"bad"}','22023');
  perform pg_temp.portal_error(token,'remove',jsonb_build_object('taskId',task,'expectedVersion','1'),'PT409');
  perform pg_temp.portal_error(token,'remove',patch,'22023');
  perform pg_temp.portal_error(token,'remove','{"taskId":"bad","expectedVersion":"1"}','22023');
  snap:=public.customer_portal_snapshot(token);
  select j into strict item from jsonb_array_elements(snap->'tasks') j where j->>'taskId'=task::text;
  perform pg_temp.check_portal(item @> (patch-'expectedVersion') and item->>'taskVersion'='2','effective product, price, priority and note');
  select j into strict item from jsonb_array_elements(snap->'tasks') j where j->>'taskId'=sibling::text;
  perform pg_temp.check_portal(item @> '{"priority":"high","taskVersion":"2","itemName":"Sibling","note":"Original note"}','priority-only sibling update');
  reset role;
  perform pg_temp.check_portal((select to_jsonb(r)=before_source from public.source_requests r where r.id=(before_source->>'id')::uuid)
    and exists(select from public.event_changes c where c.team_id=team and c.event_id=event1 and c.revision=(edited->>'revision')::bigint
      and jsonb_array_length(c.changes)=2 and c.changes @> jsonb_build_array(jsonb_build_object('entityId',sibling,'taskVersion','2'))),
    'immutable source and sibling change notification');
  update public.booth_tasks set provisional_result='partial' where id=sibling;
  set local role anon;
  perform pg_temp.check_lock(token,sibling,'provisional_marked');
  perform pg_temp.portal_error(token,'edit',patch||'{"expectedVersion":"2","priority":"low","itemName":"must roll back"}','23514');
  reset role;
  update public.booth_tasks set provisional_result=null where id=sibling;
  update private.task_booth_request_edits set customer_id=customer_b where source_request_id=(select source_request_id from public.booth_tasks where id=sibling);
  set local role anon;
  perform pg_temp.portal_error(token,'edit',patch||'{"expectedVersion":"2","priority":"low"}','23514');
  reset role;
  update private.task_booth_request_edits set customer_id=customer where source_request_id=(select source_request_id from public.booth_tasks where id=sibling);
  perform pg_temp.check_portal((select version=2 from public.booth_tasks where id=task) and
    (select item_name='Changed' and priority='high' from private.task_booth_effective_requests where id=(before_source->>'id')::uuid),'locked sibling rollback');

  insert into public.field_deferrals(team_id,event_id,task_id,recipient_id,audience_kind,due_at,lead_minutes,message_template)
    values(team,event1,sibling,owner_id,'self',now()+interval '1 hour',5,'Reminder');
  set local role anon;
  command:=jsonb_build_object('taskId',sibling,'expectedVersion','2');
  removed:=public.customer_portal_remove_task(token,remove_op,command);
  perform pg_temp.check_portal(removed->>'taskId'=sibling::text and public.customer_portal_remove_task(token,remove_op,command)=removed,'remove replay');
  perform pg_temp.portal_error(token,'remove',command||'{"expectedVersion":"3"}','23505',null,remove_op);
  perform pg_temp.portal_error(token,'remove',command,'42501');
  perform pg_temp.portal_error(token,'edit',command||'{"note":"archived"}','42501');
  set local role authenticated;
  perform pg_temp.portal_actor(outsider);
  perform pg_temp.check_portal(public.customer_portal_remove_task(token,remove_op,command)=removed and
    public.customer_portal_edit_task(token,edit_op,patch)=edited,'authenticated outsider writes use the same portal receipt scope');
  declare outsider_task uuid:=gen_random_uuid();
  begin
    data:=public.customer_portal_add_demand(token,gen_random_uuid(),pg_temp.add_command(booth,outsider_task,'Bearer task')
      ||'{"joinedBoothId":null,"note":"   "}');
    perform pg_temp.check_portal(data->'taskIds'=to_jsonb(array[outsider_task]),'outsider adds through bearer');
    select j into strict item from jsonb_array_elements(public.customer_portal_snapshot(token)->'tasks') j where j->>'taskId'=outsider_task::text;
    perform pg_temp.check_portal(item->'note'='null' and item->>'eventBoothId'=booth::text and not (item ? 'joinedBoothIds'),
      'explicit null joined booth selects a single booth and blank add note becomes null');
    data:=public.customer_portal_edit_task(token,gen_random_uuid(),jsonb_build_object('taskId',outsider_task,'expectedVersion','1',
      'note','  Bearer note  ','itemName','Renamed bearer task'));
    select j into strict item from jsonb_array_elements(public.customer_portal_snapshot(token)->'tasks') j where j->>'taskId'=outsider_task::text;
    perform pg_temp.check_portal(data->>'taskVersion'='2' and item->>'note'='  Bearer note  ','nonblank note retains its formatting');
    data:=public.customer_portal_edit_task(token,gen_random_uuid(),jsonb_build_object('taskId',outsider_task,'expectedVersion','2','note','   '));
    select j into strict item from jsonb_array_elements(public.customer_portal_snapshot(token)->'tasks') j where j->>'taskId'=outsider_task::text;
    perform pg_temp.check_portal(data->>'taskVersion'='3' and item->'note'='null','blank edit clears existing note');
    data:=public.customer_portal_remove_task(token,gen_random_uuid(),jsonb_build_object('taskId',outsider_task,'expectedVersion',data->>'taskVersion'));
    perform pg_temp.portal_actor(owner_id);
    listing:=public.list_field_task_activity(team,event1,day1,'removed',null,100);
    select j into strict item from jsonb_array_elements(listing->'entries') j where j->>'revision'=data->>'revision';
    perform pg_temp.check_portal(item->>'command'='customer_portal_remove' and item#>>'{tasks,0,taskLabel}'='Renamed bearer task',
      'removed task history uses its effective name');
  end;
  perform pg_temp.portal_actor(owner_id);
  listing:=public.list_customer_portal_links(team,event1);
  perform pg_temp.check_portal(listing->>'eventId'=event1::text and listing->>'eventName'='Portal first'
    and listing->'customers' @> jsonb_build_array(jsonb_build_object('customerId',customer,'taskCount',3,'activeLink',
      jsonb_build_object('linkId',current_link),'recordedCount',0)) and jsonb_array_length(listing->'links')=4
    and listing->'recentEvents' @> jsonb_build_array(jsonb_build_object('eventKind','link_rotated','actorName','Manager display',
      'details',jsonb_build_object('replacedLinkId',link)),jsonb_build_object('eventKind','demand_removed','actorName','客户自主维护（Alice）')),
    'manager list summaries and scoped audit');
  listing:=public.list_field_task_activity(team,event1,day1,null,null,100);
  foreach action in array array['add','edit','remove'] loop
    perform pg_temp.check_portal(listing->'entries' @> jsonb_build_array(jsonb_build_object('command','customer_portal_'||action,
      'kind',case action when 'add' then 'created' when 'edit' then 'location' else 'removed' end,
      'actorName','客户自主维护（Alice）')),'staff history attribution: '||action);
  end loop;
  reset role;
  perform pg_temp.check_portal((select archived_at is not null and version=3 from public.booth_tasks where id=sibling) and
    (select removed_at is not null from public.field_deferrals where task_id=sibling) and
    (select last_edited_at is not null and last_accessed_at>=last_access from private.customer_portal_links where id=current_link),
    'archived task, removed deferral and timestamp updates');

  foreach reason in array array['closed','archived'] loop
    update public.events set status=reason where id=event1;
    set local role anon;
    perform pg_temp.check_lock(token,task,'event_closed');
    perform pg_temp.portal_error(token,'add',pg_temp.add_command(booth,gen_random_uuid(),'Closed'),'23514');
    snap:=public.customer_portal_snapshot(token);
    perform pg_temp.check_portal(snap->'catalog'='null' and snap#>'{portal,eventClosed}'='true' and snap#>'{portal,effectiveCanEdit}'='false','closed catalog');
    reset role;
  end loop;
  update public.events set status='settling' where id=event1;
  set local role anon;
  snap:=public.customer_portal_snapshot(token);
  perform pg_temp.check_portal(snap#>>'{portal,eventStatus}'='active' and snap#>'{portal,eventClosed}'='false'
    and snap#>'{catalog,canAdd}'='false','legacy settling status and day-entry rule');
  reset role;
  update public.events set status='active' where id=event1;
  update public.booth_tasks set execution_status='done',assigned_to=owner_id where id=task;
  set local role anon;
  perform pg_temp.check_lock(token,task,'task_done');
  reset role;
  update public.booth_tasks set execution_status='assigned',result_status='unavailable' where id=task;
  set local role anon;
  perform pg_temp.check_lock(token,task,'purchase_recorded');
  reset role;
  update public.booth_tasks set result_status='not_recorded' where id=task;
  insert into private.field_booth_purchase_receipts(team_id,event_id,event_day,booth_group_id,hall_id,booth_code,actor_id,outcome,note,products,image_paths)
    values(team,event1,day1,booth,hall,'A-01',owner_id,'partial','','[]','{}') returning id into receipt;
  insert into private.field_booth_purchase_members(receipt_id,task_id,product_key,customer_id,customer_name,requested)
    values(receipt,task,'test',customer,'Alice',3);
  set local role anon;
  item:=pg_temp.check_lock(token,task,'pending_allocation');
  perform pg_temp.check_portal(item->'pendingAllocation'='true' and item->'purchase'='null','unallocated purchase');
  reset role;
  update private.field_booth_purchase_members set active=false where receipt_id=receipt;

  -- A physical receipt by itself locks the task, even before its working status changes.
  insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
    values(team,event2,other_task,(select source_request_id from public.booth_tasks where id=other_task),1,100,'purchased',owner_id)
    returning id into record_id;
  set local role anon;
  item:=pg_temp.check_lock(other_token,other_task,'purchase_recorded');
  perform pg_temp.check_portal(item->'purchase' @> '{"quantity":1,"unitPriceMinor":100,"amountMinor":100,"resultStatus":"purchased"}'
    and jsonb_typeof(item#>'{purchase,recordedAt}')='string','purchase projection');
  set local role authenticated;
  perform pg_temp.portal_actor(owner_id);
  data:=public.field_reconciliation_command(team,event2,gen_random_uuid(),jsonb_build_object('type','propose','taskId',other_task,
    'purchaseId',record_id,'reviewRevision',null,'quantity',1,'unitPriceMinor',75,'cancelled',false,'note','Corrected price'));
  perform public.field_reconciliation_command(team,event2,gen_random_uuid(),jsonb_build_object('type','confirm','taskId',other_task,
    'purchaseId',record_id,'reviewRevision',data->>'revision'));
  set local role anon;
  perform pg_temp.portal_actor(null);
  item:=pg_temp.check_lock(other_token,other_task,'purchase_recorded');
  perform pg_temp.check_portal(item->'purchase' @> '{"quantity":1,"unitPriceMinor":75,"amountMinor":75,"resultStatus":"purchased"}','confirmed amount');
  -- Reconstruct a pre-daily-settlement event. This retired entry point ordinarily
  -- rejects every new legacy draft. Keep its financial and FK guards active.
  reset role;
  alter table public.settlement_versions disable trigger field_legacy_settlement_creation_guard;
  set local role authenticated;
  perform pg_temp.portal_actor(owner_id);
  perform public.field_command(team,event2,gen_random_uuid(),jsonb_build_object('type','finalize',
    'expectedRevision',public.field_settlement_report(team,event2)->>'revision'));
  reset role;
  alter table public.settlement_versions enable trigger field_legacy_settlement_creation_guard;
  set local role anon;
  perform pg_temp.portal_actor(null);
  perform pg_temp.check_lock(other_token,other_task,'event_finalized');
  perform pg_temp.portal_error(other_token,'add',pg_temp.add_command(booth_other,gen_random_uuid(),'Finalized'),'23514');
  snap:=public.customer_portal_snapshot(other_token);
  perform pg_temp.check_portal(snap->'catalog'='null' and snap#>'{portal,eventFinalized}'='true'
    and snap#>'{portal,effectiveCanEdit}'='false','event-wide settlement');

  -- Freeze a confirmed second-day purchase and transfer it into the still-open first day.
  declare
    day_task uuid:=gen_random_uuid();
    open_task uuid:=gen_random_uuid();
  begin
    perform public.customer_portal_add_demand(token,gen_random_uuid(),pg_temp.add_command(booth_day2,day_task,'Day two'));
    set local role authenticated;
    perform pg_temp.portal_actor(owner_id);
    data:=public.field_command(team,event1,gen_random_uuid(),jsonb_build_object('type','record','taskId',day_task,
      'version','1','quantity',1,'unitPriceMinor',100,'resultStatus','purchased','note',''));
    data:=public.field_reconciliation_command(team,event1,gen_random_uuid(),jsonb_build_object('type','confirm','taskId',day_task,
      'purchaseId',data->>'purchaseId','reviewRevision',null));
    data:=public.field_formal_settlement_command(team,event1,gen_random_uuid(),jsonb_build_object('type','freeze','day',day2,'expectedRevision',data->>'revision'));
    version_id:=(data->>'versionId')::uuid;
    set local role anon;
    perform pg_temp.portal_actor(null);
    item:=pg_temp.check_lock(token,day_task,'day_frozen');
    perform pg_temp.check_portal(item->'settlementFrozen'='true','frozen task');
    perform pg_temp.portal_error(token,'add',pg_temp.add_command(booth_day2,gen_random_uuid(),'Frozen'),'23514');
    snap:=public.customer_portal_snapshot(token);
    perform pg_temp.check_portal(snap#>'{portal,frozenDays}'=to_jsonb(array[day2]) and snap#>'{catalog,canAdd}'='true'
      and snap#>'{catalog,halls}' @> jsonb_build_array(jsonb_build_object('day',day2,'canAdd',false),
        jsonb_build_object('day',day1,'canAdd',true)),'frozen day is independent');
    perform public.customer_portal_add_demand(token,gen_random_uuid(),pg_temp.add_command(booth,open_task,'Still open'));
    set local role authenticated;
    perform pg_temp.portal_actor(owner_id);
    data:=public.field_formal_settlement_command(team,event1,gen_random_uuid(),jsonb_build_object('type','propose','day',day2,'taskId',day_task,
      'baseVersionId',version_id,'quantity',0,'unitPriceMinor',null,'cancelled',true,'reason','Cancel the frozen purchase'));
    proposal:=(data->>'proposalId')::uuid;
    set local role anon;
    perform pg_temp.portal_actor(null);
    item:=pg_temp.check_lock(token,day_task,'day_frozen');
    perform pg_temp.check_portal(item->>'resultStatus'='purchased' and item->'purchase' @>
      '{"quantity":1,"unitPriceMinor":100,"amountMinor":100,"resultStatus":"purchased"}','unapproved correction is private');
    saved:=item#>'{purchase,recordedAt}';
    set local role authenticated;
    perform pg_temp.portal_actor(owner_id);
    data:=public.field_formal_settlement_command(team,event1,gen_random_uuid(),jsonb_build_object('type','approve','proposalId',proposal));
    version_id:=(data->>'versionId')::uuid;
    set local role anon;
    perform pg_temp.portal_actor(null);
    item:=pg_temp.check_lock(token,day_task,'day_frozen');
    perform pg_temp.check_portal(item->>'resultStatus'='cancelled' and item->'purchase'=jsonb_build_object(
      'quantity',0,'unitPriceMinor',null,'amountMinor',0,'resultStatus','cancelled','recordedAt',saved),
      'approved daily correction immediately replaces live purchase amounts and status');
    set local role authenticated;
    perform pg_temp.portal_actor(owner_id);
    data:=public.field_formal_settlement_command(team,event1,gen_random_uuid(),jsonb_build_object('type','propose_transfer',
      'day',day2,'taskId',day_task,'baseVersionId',version_id,'targetDay',day1,'boothCode','A-01','reason','Correct activity day'));
    data:=public.field_formal_settlement_command(team,event1,gen_random_uuid(),jsonb_build_object('type','approve','proposalId',data->>'proposalId'));
    set local role anon;
    perform pg_temp.portal_actor(null);
    item:=pg_temp.check_lock(token,day_task,'task_done');
    perform pg_temp.check_portal(item->>'eventDay'=day1::text and item->'settlementLocationLocked'='true','approved transfer plus earlier completion lock');
    reset role;
    -- Isolate the last precedence branch on an open task with no purchase/completion lock.
    insert into private.field_settlement_proposals(team_id,event_id,day,task_id,base_version_id,kind,reason,previous_line,next_line,
      target_day,created_by,created_by_name) values(team,event1,day2,open_task,version_id,'transfer','Pending arrival','{}','{}',
      day1,owner_id,'Manager display') returning id into proposal;
    insert into private.field_settlement_resolutions(proposal_id,resolved_by,action,version_id)
      values(proposal,owner_id,'approve',(data->>'versionId')::uuid);
    set local role anon;
    item:=pg_temp.check_lock(token,open_task,'settlement_transfer_locked');
    perform pg_temp.check_portal(item->'settlementLocationLocked'='true','independent pending-arrival lock');
  end;

  reset role;
  -- Capture the result of an initial read, apply a manager change, and exercise
  -- the same locked recheck used by a snapshot that waited behind that change.
  stale_link:=private.customer_portal_resolve(b_token,false);
  set local role authenticated;
  perform pg_temp.portal_actor(owner_id);
  perform public.update_customer_portal_link(team,event1,gen_random_uuid(),link_b,1,'read_only');
  reset role;
  perform pg_temp.check_portal(stale_link.access_mode='editable' and
    (private.customer_portal_lock_for_access(stale_link)).access_mode='read_only','locked refresh sees the downgrade');
  set local role anon;
  perform pg_temp.portal_actor(null);
  snap:=public.customer_portal_snapshot(b_token);
  perform pg_temp.check_portal(snap#>'{portal,effectiveCanEdit}'='false' and snap->'catalog'='null','downgraded access payload');
  reset role;
  stale_link:=private.customer_portal_resolve(token,false);
  set local role authenticated;
  perform pg_temp.portal_actor(owner_id);
  op:=gen_random_uuid();
  saved:=public.revoke_customer_portal_link(team,event1,op,current_link,1);
  perform pg_temp.check_portal(saved#>>'{link,status}'='revoked' and saved#>>'{link,revision}'='2'
    and public.revoke_customer_portal_link(team,event1,op,current_link,1)=saved,'revoke replay');
  perform pg_temp.manager_error('select public.revoke_customer_portal_link($1,$2,$4,$3,2)','23505',team,event1,current_link,op);
  perform pg_temp.manager_error('select public.revoke_customer_portal_link($1,$2,$4,$3,2)','23514',team,event1,current_link);
  perform pg_temp.manager_error('select public.update_customer_portal_link($1,$2,$4,$3,2,''editable'')','23514',team,event1,current_link);
  perform pg_temp.manager_error(rotate_sql,'PT409',team,event1,customer,expected_message=>stale_rotation,link=>current_link,revision=>2);
  set local role anon;
  perform pg_temp.portal_actor(null);
  perform pg_temp.invalid_token(token);
  reset role;
  begin
    perform private.customer_portal_lock_for_access(stale_link);
    raise exception 'Revoked link authorized from a stale read';
  exception when insufficient_privilege then
    perform pg_temp.check_portal(sqlerrm='This share link is invalid, expired, or has been revoked.','revoked locked refresh');
  end;
  signed_tokens:=array[token,old_token,b_token,other_token,expired_token];
  select array_append(array_agg('portal:'||l.id),'manager:'||owner_id) into scopes from private.customer_portal_links l where l.team_id=team;
  perform pg_temp.check_portal(not exists(select from private.customer_portal_receipts r cross join unnest(signed_tokens) secret
    where r.scope_key=any(scopes) and strpos(to_jsonb(r)::text,secret)>0),'plaintext in scoped receipts');
  foreach rel in array array['private.customer_portal_links','private.customer_portal_events',
    'public.event_changes','public.operation_receipts','public.source_requests'] loop
    execute format('select exists(select from %s row_data cross join unnest($1) secret where row_data.team_id=$2 and strpos(to_jsonb(row_data)::text,secret)>0)',rel)
      into leaked using signed_tokens,team;
    perform pg_temp.check_portal(not leaked,'plaintext persisted in '||rel);
  end loop;
  perform pg_temp.check_portal(not exists(select from private.customer_portal_events a join private.customer_portal_links l on l.id=a.link_id
    where a.team_id=team and strpos(a.details::text,l.token_hash)>0),'token digest in audit details');
  begin
    update private.customer_portal_events set details='{}' where link_id=current_link;
    raise exception 'Mutable portal audit';
  exception when check_violation then null; end;
  begin
    delete from private.customer_portal_receipts where scope_key='portal:'||current_link;
    raise exception 'Mutable portal receipt';
  exception when check_violation then null; end;

  -- A legacy event has one NULL day. Two tasks on it share the same head,
  -- while only the task and request named on a merchandise line receive its purchase.
  declare
    undated_event uuid:=gen_random_uuid(); undated_map uuid; undated_booth uuid;
    settled_task uuid:=gen_random_uuid(); unsettled_task uuid:=gen_random_uuid(); undated_token text;
  begin
    insert into public.events(team_id,id,name) values(team,undated_event,'Undated portal');
    set local role authenticated;
    perform pg_temp.portal_actor(owner_id);
    undated_map:=(public.apply_activity_map_for_day(team,undated_event,hall,template,1,0,gen_random_uuid(),null)->>'published_map_id')::uuid;
    select id into strict undated_booth from public.event_booths where event_map_id=undated_map and normalized_booth_code='A-01';
    undated_token:=public.create_customer_portal_link(team,undated_event,gen_random_uuid(),customer,null,'editable')->>'token';
    set local role anon;
    perform pg_temp.portal_actor(null);
    perform public.customer_portal_add_demand(undated_token,gen_random_uuid(),jsonb_build_object('boothId',undated_booth,'priority','normal',
      'items',jsonb_build_array(pg_temp.portal_item(settled_task,'Settled'),pg_temp.portal_item(unsettled_task,'Unsettled'))));
    reset role;
    insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
      select team,undated_event,null,1,'freeze',owner_id,'Manager','Undated portal',jsonb_build_array(jsonb_build_object(
        'taskId',t.id,'requestId',t.source_request_id,'quantity',1,'unitPriceMinor',90,'actualMinor','90','resultStatus','purchased')),'[]',90
      from public.booth_tasks t where t.id=settled_task;
    set local role anon;
    snap:=public.customer_portal_snapshot(undated_token);
    perform pg_temp.check_portal(jsonb_array_length(snap->'tasks')=2 and snap->'tasks' @> jsonb_build_array(
      jsonb_build_object('taskId',settled_task,'eventDay',null,'resultStatus','purchased','purchase',jsonb_build_object('amountMinor',90)),
      jsonb_build_object('taskId',unsettled_task,'eventDay',null,'resultStatus','not_recorded','purchase',null)),'undated settlement line matching');
    reset role;
  end;
end $$;

set constraints all immediate;
select 'customer portal verified' as verification;
rollback;
