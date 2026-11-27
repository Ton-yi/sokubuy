begin;
set local lock_timeout = '5s';
set local statement_timeout = '90s';

create function pg_temp.check_link(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Customer portal reversible links verification failed: %', label; end if;
end $$;

do $$
declare
  helper regprocedure;
  role_name text;
begin
  perform pg_temp.check_link((select length(pepper) >= 64 and length(cipher_key) >= 64 and pepper <> cipher_key
    from private.customer_portal_secret where singleton), 'independent digest and cipher keys');
  perform pg_temp.check_link((select relrowsecurity from pg_class where oid='private.customer_portal_secret'::regclass)
    and exists(select from pg_policies where (schemaname,tablename,policyname)=('private','customer_portal_secret','deny_clients')
      and cmd='ALL' and roles @> array['anon','authenticated']::name[] and qual='false' and with_check='false'), 'secret RLS');
  foreach role_name in array array['anon','authenticated','service_role'] loop
    perform pg_temp.check_link(not has_table_privilege(role_name,'private.customer_portal_secret',
      'select,insert,update,delete,truncate,references,trigger')
      and not has_any_column_privilege(role_name,'private.customer_portal_secret','select,insert,update,references'), 'secret ACL');
  end loop;
  perform pg_temp.check_link(exists(select from pg_attribute where attrelid='private.customer_portal_links'::regclass
    and attname='token_ciphertext' and atttypid='bytea'::regtype and not attnotnull and not attisdropped), 'nullable bytea ciphertext');
  perform pg_temp.check_link(to_regprocedure('private.customer_portal_link_summary(private.customer_portal_links)') is null,
    'obsolete summary overload removed');
  foreach helper in array array[
    'private.customer_portal_encrypt(text)'::regprocedure, 'private.customer_portal_decrypt(bytea)'::regprocedure,
    'private.customer_portal_link_summary(private.customer_portal_links,boolean)'::regprocedure,
    'private.customer_portal_is_temporary_customer(uuid,uuid,text)'::regprocedure
  ] loop
    perform pg_temp.check_link((select not prosecdef and proconfig=array['search_path=""']
      and not exists(select from aclexplode(coalesce(proacl,acldefault('f',proowner)))
        where grantee=0 and privilege_type='EXECUTE') from pg_proc where oid=helper), 'internal helper configuration and PUBLIC ACL');
    foreach role_name in array array['anon','authenticated','service_role'] loop
      perform pg_temp.check_link(not has_function_privilege(role_name,helper,'execute'), 'internal helper role ACL');
    end loop;
  end loop;
end $$;

create function pg_temp.set_actor(actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(actor::text,''),true);
  perform set_config('request.jwt.claims',case when actor is null then '{"role":"anon"}'
    else jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text end,true);
end $$;

-- All queries here execute as the caller after SET LOCAL ROLE.
create function pg_temp.expect_error(stmt text, expected_code text, expected_message text,
  team uuid, event uuid, customer uuid, link uuid) returns void language plpgsql as $$
begin
  begin
    execute stmt using team,event,customer,link;
  exception when others then
    if sqlstate <> expected_code or (expected_message is not null and sqlerrm <> expected_message) then raise; end if;
    return;
  end;
  raise exception 'Expected SQLSTATE % for %',expected_code,stmt;
end $$;

create function pg_temp.listed_link(listing jsonb, link uuid) returns jsonb language sql as $$
  select item from jsonb_array_elements(listing->'links') item where item->>'linkId'=link::text;
$$;
create function pg_temp.listed_customer(listing jsonb, customer uuid) returns jsonb language sql as $$
  select item from jsonb_array_elements(listing->'customers') item where item->>'customerId'=customer::text;
$$;

do $$
declare
  owner_id uuid := gen_random_uuid(); guest_lead uuid := gen_random_uuid(); runner uuid := gen_random_uuid();
  outsider uuid := gen_random_uuid(); other_lead uuid := gen_random_uuid(); actor uuid;
  team uuid := gen_random_uuid(); other_team uuid := gen_random_uuid();
  event1 uuid := gen_random_uuid(); event2 uuid := gen_random_uuid();
  temp_customer uuid; namesake uuid := gen_random_uuid(); other_temp uuid := gen_random_uuid(); foreign_temp uuid := gen_random_uuid();
  venue uuid := gen_random_uuid(); hall uuid := gen_random_uuid(); template uuid := gen_random_uuid();
  event_day date := '2099-12-02'; published_map uuid; booth uuid; field_task uuid; formal_task uuid := gen_random_uuid();
  map_file constant jsonb := '{"format":"stallrun.map-template.v1","name":"Portal fixture","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]}';
  legacy_customer uuid := gen_random_uuid(); real_customer uuid;
  historical_id uuid := gen_random_uuid(); legacy_id uuid := gen_random_uuid(); link_id1 uuid; link_id2 uuid;
  create_op uuid := gen_random_uuid(); update_op uuid := gen_random_uuid(); rotate_op uuid := gen_random_uuid();
  revoke_op uuid := gen_random_uuid(); legacy_op uuid := gen_random_uuid(); cleanup_op uuid := gen_random_uuid();
  historical_token text := private.customer_portal_random(); legacy_token text := private.customer_portal_random();
  token1 text; token2 text; promoted_token text; ciphertext bytea; constraint_name_seen text;
  created jsonb; replay jsonb; updated jsonb; listing jsonb; snapshot jsonb; revoked jsonb;
  create_id_sql constant text := 'select public.create_customer_portal_link($1,$2,gen_random_uuid(),$3)';
  create_name_sql constant text := 'select public.create_customer_portal_link($1,$2,gen_random_uuid(),null,''Returning buyer'')';
  rotate_sql constant text := 'select public.create_customer_portal_link($1,$2,gen_random_uuid(),$3,null,''read_only'',null,true,$4,1)';
  update_sql constant text := 'select public.update_customer_portal_link($1,$2,gen_random_uuid(),$4,1,''editable'')';
  reject_temp constant text := 'Temporary field additions cannot use share links.';
  unavailable constant text := 'This customer is unavailable.';
begin
  insert into auth.users(id) values(owner_id),(guest_lead),(runner),(outsider),(other_lead);
  insert into public.teams(id,name,created_by) values(team,'Reversible links fixture',owner_id),(other_team,'Separate team',outsider);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Manager','member'),(team,guest_lead,'member','Event lead','event_guest'),
    (team,runner,'member','Runner','event_guest'),(team,other_lead,'member','Other event lead','event_guest'),
    (other_team,outsider,'owner','Other owner','member');
  insert into public.events(team_id,id,name) values(team,event1,'First event'),(team,event2,'Other event');
  insert into public.event_members(team_id,event_id,user_id,role) values
    (team,event1,guest_lead,'lead'),(team,event1,runner,'runner'),(team,event2,other_lead,'lead');
  insert into private.demand_customers(team_id,id,source_system,customer_ref,display_name) values
    (team,namesake,'stallrun.field.temporary','temp','Temp buyer'),
    (team,other_temp,'stallrun.field.temporary','other','Other event buyer'),
    (other_team,foreign_temp,'stallrun.field.temporary','foreign','Other team buyer'),
    (team,legacy_customer,'external','legacy','Legacy buyer');
  insert into public.venues(team_id,id,name) values(team,venue,'Venue');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'Hall');
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  perform public.set_event_days(team,event1,array[event_day],0);
  perform public.save_map_draft(team,null,template,0,map_file,
    jsonb_build_object('venueId',venue,'venueName','Venue','hallId',hall,'hallName','Hall'),null,gen_random_uuid());
  published_map := (public.apply_activity_map_for_day(team,event1,hall,template,1,0,gen_random_uuid(),event_day)->>'published_map_id')::uuid;
  select id into strict booth from public.event_booths where event_map_id=published_map;
  field_task := (public.field_command(team,event1,gen_random_uuid(),jsonb_build_object('type','add','boothId',booth,
    'itemName','Field item','quantity',1,'unitPriceMinor',100,'customerName','Returning buyer','note',''))->>'taskId')::uuid;
  reset role;
  select r.customer_id into strict temp_customer from public.booth_tasks t join public.source_requests r
    on (r.team_id,r.event_id,r.id)=(t.team_id,t.event_id,t.source_request_id)
    where (t.team_id,t.event_id,t.id)=(team,event1,field_task) and r.source_system='stallrun.field.temporary';
  set local role authenticated;
  listing := public.list_customer_portal_links(team,event1);
  perform pg_temp.check_link(pg_temp.listed_customer(listing,temp_customer) is null, 'unedited field addition hidden');
  perform pg_temp.expect_error(create_id_sql,'22023',reject_temp,team,event1,temp_customer,null);
  perform public.field_task_location_command(team,event1,gen_random_uuid(),jsonb_build_object('type','edit',
    'items',jsonb_build_array(jsonb_build_object('taskId',field_task,'version','1')),
    'product',jsonb_build_object('itemName','Edited field item','referenceUnitPriceMinor',120)));
  reset role;

  insert into private.customer_portal_links(id,team_id,event_id,customer_id,access_mode,token_hash,token_hint,
    token_ciphertext,created_by,updated_by) values
    (historical_id,team,event1,temp_customer,'read_only',private.customer_portal_digest(historical_token),right(historical_token,4),
      private.customer_portal_encrypt(historical_token),owner_id,owner_id),
    (gen_random_uuid(),team,event2,other_temp,'read_only',private.customer_portal_digest(private.customer_portal_random()),'0000',
      null,owner_id,owner_id),
    (legacy_id,team,event1,legacy_customer,'read_only',private.customer_portal_digest(legacy_token),right(legacy_token,4),
      null,owner_id,owner_id);
  -- An immutable pre-upgrade creation receipt omits the nested token key completely.
  insert into private.customer_portal_receipts(scope_key,operation_id,command_type,payload_hash,response)
    select 'manager:'||owner_id,legacy_op,'link_created',
      private.customer_portal_payload_hash(jsonb_build_array(team,event1,legacy_customer,null,'read_only',null,false,null,null)),
      jsonb_build_object('link',private.customer_portal_link_summary(l,false)-'token','token',null,'duplicate',true)
    from private.customer_portal_links l where id=legacy_id;

  begin
    update private.customer_portal_links set revoked_at=now(),revoked_by=owner_id where id=historical_id;
    raise exception 'Revoked ciphertext was accepted';
  exception when check_violation then
    get stacked diagnostics constraint_name_seen = constraint_name;
    perform pg_temp.check_link(constraint_name_seen='customer_portal_links_revoked_ciphertext_check', 'revocation check');
  end;
  begin
    update private.customer_portal_links set token_ciphertext=''::bytea where id=legacy_id;
    raise exception 'Empty ciphertext was accepted';
  exception when check_violation then
    get stacked diagnostics constraint_name_seen = constraint_name;
    perform pg_temp.check_link(constraint_name_seen='customer_portal_links_ciphertext_nonempty_check', 'empty ciphertext check');
  end;

  foreach actor in array array[null::uuid,runner,outsider,other_lead] loop
    if actor is null then set local role anon; else set local role authenticated; end if;
    perform pg_temp.set_actor(actor);
    perform pg_temp.expect_error('select public.list_customer_portal_links($1,$2)','42501',null,team,event1,null,null);
    perform pg_temp.expect_error(create_id_sql,'42501',null,team,event1,temp_customer,null);
    perform pg_temp.expect_error(update_sql,'42501',null,team,event1,null,historical_id);
    perform pg_temp.expect_error('select public.revoke_customer_portal_link($1,$2,gen_random_uuid(),$4,1)',
      '42501',null,team,event1,null,historical_id);
    perform pg_temp.expect_error('select token_ciphertext from private.customer_portal_links','42501',null,team,event1,null,null);
    perform pg_temp.expect_error('select cipher_key from private.customer_portal_secret','42501',null,team,event1,null,null);
    reset role;
  end loop;

  set local role authenticated;
  foreach actor in array array[guest_lead,owner_id] loop
    perform pg_temp.set_actor(actor);
    listing := public.list_customer_portal_links(team,event1);
    perform pg_temp.check_link(pg_temp.listed_customer(listing,temp_customer) is null and
      pg_temp.listed_link(listing,historical_id)->>'status'='active', 'temporary customer hidden but link available for cleanup');
    perform pg_temp.expect_error(create_id_sql,'22023',reject_temp,team,event1,temp_customer,null);
    perform pg_temp.expect_error(rotate_sql,'22023',reject_temp,team,event1,temp_customer,historical_id);
    perform pg_temp.expect_error(update_sql,'22023',reject_temp,team,event1,null,historical_id);
    perform pg_temp.expect_error(create_id_sql,'42501',unavailable,team,event1,foreign_temp,null);
    if actor=guest_lead then
      perform pg_temp.expect_error(create_id_sql,'42501',unavailable,team,event1,other_temp,null);
      perform pg_temp.expect_error(create_name_sql,'42501','Only team members can create new customer records.',team,event1,null,null);
    end if;
  end loop;

  created := public.create_customer_portal_link(team,event1,create_op,null,'Temp buyer');
  token1 := created->>'token';
  link_id1 := (created#>>'{link,linkId}')::uuid;
  real_customer := (created#>>'{link,customerId}')::uuid;
  perform pg_temp.check_link(created->'duplicate'='false' and length(token1)=64 and token1 collate "C" ~ '^[0-9a-f]{64}$'
    and created#>>'{link,token}'=token1 and created#>>'{link,tokenHint}'=right(token1,4), 'fresh reversible token');
  listing := public.list_customer_portal_links(team,event1);
  perform pg_temp.check_link(pg_temp.listed_link(listing,link_id1)=created->'link'
    and pg_temp.listed_customer(listing,real_customer)->'activeLink'=created->'link'
    and pg_temp.listed_customer(listing,real_customer)->>'sourceSystem'='stallrun.task-entry'
    and pg_temp.listed_customer(listing,real_customer)->>'customerName'='Temp buyer'
    and real_customer<>namesake and pg_temp.listed_customer(listing,namesake) is null, 'same-name real customer');
  replay := public.create_customer_portal_link(team,event1,create_op,null,'Temp buyer');
  perform pg_temp.check_link(replay=jsonb_build_object('duplicate',true,'token',null,'link',created->'link'), 'hydrated create replay');
  perform pg_temp.check_link(pg_temp.listed_link(listing,legacy_id)->'token'='null'
    and pg_temp.listed_customer(listing,legacy_customer)#>'{activeLink,token}'='null', 'legacy listing');
  updated := public.update_customer_portal_link(team,event1,gen_random_uuid(),legacy_id,1,'read_only');
  perform pg_temp.check_link(updated#>'{link,token}'='null', 'legacy update');
  replay := public.create_customer_portal_link(team,event1,legacy_op,legacy_customer);
  perform pg_temp.check_link(replay#>'{link,token}'='null' and replay#>>'{link,revision}'='1', 'pre-upgrade receipt replay');

  set local role anon;
  perform pg_temp.set_actor(null);
  snapshot := public.customer_portal_snapshot(legacy_token);
  perform pg_temp.check_link(snapshot#>>'{portal,linkId}'=legacy_id::text
    and strpos(snapshot::text,legacy_token)=0 and strpos(snapshot::text,'token_ciphertext')=0, 'legacy bearer snapshot');
  snapshot := public.customer_portal_snapshot(token1);
  perform pg_temp.check_link(snapshot#>>'{portal,linkId}'=link_id1::text
    and strpos(snapshot::text,token1)=0 and strpos(snapshot::text,'token_ciphertext')=0, 'new bearer snapshot');

  reset role;
  select token_ciphertext into strict ciphertext from private.customer_portal_links where id=link_id1;
  perform pg_temp.check_link(private.customer_portal_decrypt(ciphertext)=token1
    and position(convert_to(token1,'UTF8') in ciphertext)=0, 'encrypted token at rest');
  update private.customer_portal_links set expires_at=now()-interval '1 day' where id=link_id1;
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  listing := public.list_customer_portal_links(team,event1);
  perform pg_temp.check_link(pg_temp.listed_link(listing,link_id1)->>'status'='expired'
    and pg_temp.listed_link(listing,link_id1)->>'token'=token1
    and pg_temp.listed_customer(listing,real_customer)->'activeLink'=pg_temp.listed_link(listing,link_id1), 'expired unrevoked token');
  updated := public.update_customer_portal_link(team,event1,update_op,link_id1,1,'editable');
  perform pg_temp.check_link(updated#>>'{link,token}'=token1 and updated#>>'{link,revision}'='2'
    and public.update_customer_portal_link(team,event1,update_op,link_id1,1,'editable')=updated, 'hydrated update and replay');
  reset role;
  perform pg_temp.check_link((select token_ciphertext=ciphertext from private.customer_portal_links where id=link_id1),
    'update preserved ciphertext bytes');

  set local role authenticated;
  created := public.create_customer_portal_link(team,event1,rotate_op,real_customer,null,'editable',null,true,link_id1,2);
  token2 := created->>'token';
  link_id2 := (created#>>'{link,linkId}')::uuid;
  listing := public.list_customer_portal_links(team,event1);
  perform pg_temp.check_link(link_id2<>link_id1 and token1<>token2 and created#>>'{link,token}'=token2
    and pg_temp.listed_link(listing,link_id1)->'token'='null' and pg_temp.listed_link(listing,link_id1)->>'status'='revoked'
    and pg_temp.listed_customer(listing,real_customer)->'activeLink'=created->'link', 'rotation listing');
  replay := public.create_customer_portal_link(team,event1,create_op,null,'Temp buyer');
  perform pg_temp.check_link(replay#>'{link,token}'='null' and replay->'duplicate'='true' and replay->'token'='null',
    'replaced create replay redacted');
  replay := public.update_customer_portal_link(team,event1,update_op,link_id1,1,'editable');
  perform pg_temp.check_link(replay#>'{link,token}'='null', 'replaced update replay redacted');
  reset role;
  perform pg_temp.check_link((select token_ciphertext is null from private.customer_portal_links where id=link_id1)
    and (select private.customer_portal_decrypt(token_ciphertext)=token2 and position(convert_to(token2,'UTF8') in token_ciphertext)=0
      from private.customer_portal_links where id=link_id2), 'rotated ciphertext');

  set local role authenticated;
  revoked := public.revoke_customer_portal_link(team,event1,revoke_op,link_id2,1);
  listing := public.list_customer_portal_links(team,event1);
  perform pg_temp.check_link(revoked#>>'{link,status}'='revoked' and revoked#>'{link,token}'='null'
    and revoked=public.revoke_customer_portal_link(team,event1,revoke_op,link_id2,1)
    and revoked->'link'=pg_temp.listed_link(listing,link_id2)
    and pg_temp.listed_customer(listing,real_customer)->'activeLink'='null', 'revocation response, replay and listing');
  replay := public.create_customer_portal_link(team,event1,rotate_op,real_customer,null,'editable',null,true,link_id1,2);
  perform pg_temp.check_link(replay->'duplicate'='true' and replay->'token'='null' and replay#>'{link,token}'='null',
    'revoked rotation replay redacted');
  perform pg_temp.set_actor(guest_lead);
  revoked := public.revoke_customer_portal_link(team,event1,cleanup_op,historical_id,1);
  perform pg_temp.check_link(revoked#>>'{link,status}'='revoked' and revoked#>'{link,token}'='null'
    and revoked=public.revoke_customer_portal_link(team,event1,cleanup_op,historical_id,1), 'historical temporary link revoked');

  perform pg_temp.set_actor(owner_id);
  perform public.task_entry_add(team,event1,gen_random_uuid(),jsonb_build_object('boothId',booth,'customerName','Returning buyer',
    'priority','normal','items',jsonb_build_array(jsonb_build_object('taskId',formal_task,'name','Desktop item','quantity',1,
      'referenceUnitPriceMinor',150,'maxUnitPriceMinor',200,'images','[]'::jsonb))));
  foreach actor in array array[owner_id,guest_lead] loop
    perform pg_temp.set_actor(actor);
    listing := public.list_customer_portal_links(team,event1);
    perform pg_temp.check_link(pg_temp.listed_customer(listing,temp_customer) @>
      '{"customerName":"Returning buyer","sourceSystem":"stallrun.task-entry","taskCount":2}', 'formal entry reused field customer');
    perform pg_temp.expect_error(create_name_sql,'23505','A customer with this name already exists. Select the customer from the list.',
      team,event1,null,null);
  end loop;
  created := public.create_customer_portal_link(team,event1,gen_random_uuid(),temp_customer);
  promoted_token := created->>'token';
  perform pg_temp.check_link(promoted_token collate "C" ~ '^[0-9a-f]{64}$' and created#>>'{link,token}'=promoted_token
    and created#>>'{link,customerId}'=temp_customer::text, 'reversible link for reused field customer');
  set local role anon;
  perform pg_temp.set_actor(null);
  snapshot := public.customer_portal_snapshot(promoted_token);
  perform pg_temp.check_link(snapshot#>>'{portal,customerName}'='Returning buyer' and jsonb_array_length(snapshot->'tasks')=2
    and snapshot->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',field_task,'itemName','Edited field item'),
      jsonb_build_object('taskId',formal_task,'itemName','Desktop item')), 'promoted customer bearer snapshot');

  -- A desktop reassignment can also promote its destination without a customer_demands row.
  set local role authenticated;
  perform pg_temp.set_actor(owner_id);
  perform public.task_booth_edit(team,event1,gen_random_uuid(),jsonb_build_object('boothId',booth,
    'expectedEventRevision',public.field_snapshot(team,event1)->>'revision',
    'items',jsonb_build_array(jsonb_build_object('taskId',field_task,'version','2','customerName','Other event buyer'))));
  listing := public.list_customer_portal_links(team,event1);
  perform pg_temp.check_link(pg_temp.listed_customer(listing,other_temp) @> '{"sourceSystem":"stallrun.task-entry","taskCount":1}'
    and pg_temp.listed_customer(listing,temp_customer)->>'taskCount'='1', 'desktop reassignment counts the effective customer');

  reset role;
  perform pg_temp.check_link((select source_system='stallrun.field.temporary' from private.demand_customers
    where (team_id,id)=(team,temp_customer)), 'promotion preserved original customer source');
  perform pg_temp.check_link(not exists(select from private.customer_portal_links where id in (link_id2,historical_id)
    and (revoked_at is null or token_ciphertext is not null)), 'revoked ciphertext cleared');
  perform pg_temp.check_link(not exists(select from private.customer_portal_receipts
    where scope_key in ('manager:'||owner_id,'manager:'||guest_lead)
      and operation_id<>legacy_op and response#>'{link,token}' is distinct from 'null'::jsonb), 'stored summaries redacted');
  perform pg_temp.check_link(not exists(
    select from private.customer_portal_receipts r cross join unnest(array[token1,token2,legacy_token,historical_token,promoted_token]) t(value)
    where r.scope_key in ('manager:'||owner_id,'manager:'||guest_lead) and strpos(r.response::text,t.value)>0),
    'no plaintext in receipts');
end $$;

select 'customer portal reversible links verified' as verification;
rollback;
