-- Isolated event with ordinary receipts, paired booths and pre-merge receipt keys.
begin;
set local plpgsql.check_asserts = on;
set local lock_timeout = '5s';
set local statement_timeout = '90s';

create function pg_temp.seed_product(b uuid, task uuid, customer uuid, name text, price bigint, unit text, is_reference boolean default false)
returns void language plpgsql as $$
declare req uuid;
begin
  insert into public.source_requests(team_id,event_id,event_booth_id,requested_booth_code,payload_hash,
    item_name,quantity_requested,max_unit_price_minor,unit_label,customer_id,note,source_system,external_request_id,reference_unit_price_minor)
  select team_id,event_id,id,normalized_booth_code,repeat('a',64),name,1,case when not is_reference then price end,
    coalesce(unit,'件'),customer,'private order note',case when is_reference then 'stallrun.field.temporary' else 'legacy-import' end,
    task::text,case when is_reference then price end
    from public.event_booths where id=b returning id into strict req;
  insert into public.booth_tasks(id,team_id,event_id,event_booth_id,source_request_id)
    select task,team_id,event_id,id,req from public.event_booths where id=b;
end $$;

create function pg_temp.catalog_booth(catalog jsonb, booth uuid) returns jsonb language sql as $$
  select b from jsonb_array_elements(catalog->'halls') h, jsonb_array_elements(h->'booths') b where b->>'id'=booth::text;
$$;
create function pg_temp.versions(b uuid) returns jsonb language sql stable as $$
  select jsonb_object_agg(id::text,version::text) from public.booth_tasks where event_booth_id=b and archived_at is null;
$$;

do $$
declare
  team uuid:=gen_random_uuid(); ev uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid();
  venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template uuid:=gen_random_uuid();
  day1 date:='2099-12-11'; map1 uuid; map2 uuid; single_b uuid; half_a uuid; half_b uuid; other_day uuid; historic uuid;
  c1 uuid:=gen_random_uuid(); c2 uuid:=gen_random_uuid(); ids uuid[]; pin uuid:=gen_random_uuid(); archived uuid:=gen_random_uuid();
  joined1 uuid:=gen_random_uuid(); joined2 uuid:=gen_random_uuid(); joined_id uuid;
  mapfile jsonb:='{"format":"stallrun.map-template.v1","name":"Product fixture","numbering":{"format":"compact","numberWidth":2},
    "cells":[{"id":"single","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}},
    {"id":"joined","prefix":"A","number":2,"split":"double","splitDirection":"vertical","geometry":{"x":0.3,"y":0.1,"width":0.1,"height":0.1}},
    {"id":"legacy","prefix":"A","number":3,"split":"single","geometry":{"x":0.5,"y":0.1,"width":0.1,"height":0.1}}]}';
  role_name text; fn regprocedure; tok text; readonly_tok text; link_id uuid;
  policy jsonb:=private.customer_portal_default_field_policy(); catalog jsonb; snap jsonb; g record;
  single_items jsonb:='[{"name":"book","referenceUnitPriceMinor":null,"priceConflict":true},{"name":"\"Pin\"","referenceUnitPriceMinor":0}]';
  portal_items jsonb:=jsonb_set(single_items,'{1,referenceUnitPriceMinor}','null');
  joined_items jsonb:='[{"name":"Art","referenceUnitPriceMinor":850}]';
  hidden_joined jsonb:=jsonb_set(joined_items,'{0,referenceUnitPriceMinor}','null');
  merged_key text:='["book",null,"冊"]'; wire text; lines jsonb; products jsonb; payload jsonb;
  prior_versions jsonb; result jsonb; receipt uuid; report jsonb; pending jsonb; qty jsonb;
  old_a text:=jsonb_build_array('Edition A',100,'件')::text; old_b text:=jsonb_build_array('Edition B',200,'件')::text;
  extra_key text:=jsonb_build_array('Sticker',0,'件')::text; old_tasks uuid[]; sticker uuid:=gen_random_uuid();
begin
  foreach fn in array array['private.normalize_product_name(text)'::regprocedure,
    'private.trim_product_name(text)'::regprocedure,
    'private.field_booth_product_groups_for_tasks(uuid,uuid,uuid[])'::regprocedure,
    'private.event_booth_existing_products(uuid,uuid,boolean,boolean)'::regprocedure,
    'private.customer_portal_catalog_with_prices(uuid,uuid,jsonb,boolean)'::regprocedure,
    'private.customer_portal_catalog(uuid,uuid,jsonb)'::regprocedure] loop
    foreach role_name in array array['anon','authenticated','service_role'] loop
      assert not has_function_privilege(role_name,fn,'execute'), 'Unexpected direct helper access';
    end loop;
  end loop;
  assert private.normalize_product_name(E'  ＡＲＴ　\tBook  ')='art book';
  assert private.normalize_product_name(U&'\FEFF\0009Ｂook\000D\2028')='book';
  assert private.trim_product_name(U&'\00A0\1680\000Abook\3000Book\2029\FEFF')=U&'book\3000Book';
  assert private.normalize_product_name('   ')='   ' and private.normalize_product_name(null)='';

  insert into auth.users(id) values(actor);
  insert into public.teams(id,name,created_by) values(team,'Product presets fixture',actor);
  insert into public.team_members(team_id,user_id,role,display_name) values(team,actor,'owner','Buyer');
  insert into public.events(team_id,id,name) values(team,ev,'Product presets fixture');
  insert into public.venues(team_id,id,name) values(team,venue,'Venue');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'Hall');
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(team,ev,array[day1,day1+1],0);
  perform public.save_map_draft(team,null,template,0,mapfile,jsonb_build_object('venueId',venue,'venueName','Venue','hallId',hall,'hallName','Hall'),null,gen_random_uuid());
  map1:=(public.apply_activity_map_for_day(team,ev,hall,template,1,0,gen_random_uuid(),day1)->>'published_map_id')::uuid;
  map2:=(public.apply_activity_map_for_day(team,ev,hall,template,1,0,gen_random_uuid(),day1+1)->>'published_map_id')::uuid;
  select id into strict single_b from public.event_booths where (event_map_id,cell_key)=(map1,'single');
  select id into strict historic from public.event_booths where (event_map_id,cell_key)=(map1,'legacy');
  select id into strict half_a from public.event_booths where (event_map_id,cell_key,unit_suffix)=(map1,'joined','a');
  select id into strict half_b from public.event_booths where (event_map_id,cell_key,unit_suffix)=(map1,'joined','b');
  select id into strict other_day from public.event_booths where (event_map_id,cell_key)=(map2,'single');
  insert into private.demand_customers(team_id,id,source_system,customer_ref,display_name) values
    (team,c1,'fixture','one','Private first customer'),(team,c2,'fixture','two','Private second customer');
  select array_agg(id order by id) into ids from (select gen_random_uuid() id from generate_series(1,4)) s;
  perform pg_temp.seed_product(single_b,ids[1],c1,'Book',null,null);
  perform pg_temp.seed_product(single_b,ids[2],c2,'ＢＯＯＫ',500,'冊',true);
  perform pg_temp.seed_product(single_b,ids[3],c1,U&'\0009book\FEFF',700,'件',true);
  perform pg_temp.seed_product(single_b,ids[4],c2,'book',null,'冊');
  perform pg_temp.seed_product(single_b,pin,c1,'  "Pin"  ',0,null);
  perform pg_temp.seed_product(single_b,archived,c1,'Archived',99,null);
  update public.booth_tasks set archived_at=now() where id=archived;
  perform pg_temp.seed_product(other_day,gen_random_uuid(),c1,'Book',3000,null);

  -- Trimmed-name popularity, deterministic task-ID ties, and preference for a specific unit.
  select * into strict g from private.field_edit_products(team,ev,single_b,day1) where wire_key=merged_key;
  assert g.product_key=merged_key::jsonb and g.task_ids=ids and g.requested=4;
  assert g.roster=(select jsonb_object_agg(id::text,'[1,null,null]'::jsonb) from unnest(ids) id);
  select * into strict g from private.field_booth_product_groups_for_tasks(team,ev,ids[1:2]) where task_id=ids[2];
  assert (g.canonical_name,g.consensus_price,g.canonical_unit)=('Book',500,'冊');
  select * into strict g from private.field_booth_product_groups_for_tasks(team,ev,array[pin]);
  assert g.product_key=jsonb_build_array('  "Pin"  ',0,'件') and g.wire_key='["  \"Pin\"  ",0,"件"]';
  assert not exists(select from private.field_booth_product_groups_for_tasks(team,gen_random_uuid(),ids));
  assert not exists(select from private.field_booth_product_groups_for_tasks(gen_random_uuid(),ev,ids));

  -- Completed siblings cannot vote on the name, reference price or unit of an outstanding edit.
  update public.booth_tasks set execution_status='done' where id in (ids[2],ids[4]);
  select * into strict g from private.field_edit_products(team,ev,single_b,day1) where ids[1]=any(task_ids);
  assert g.wire_key='["Book",700,"件"]' and g.requested=2 and g.task_ids=array[ids[1],ids[3]];
  update public.booth_tasks set execution_status='assigned' where id in (ids[2],ids[4]);

  set local role authenticated;
  perform public.task_entry_add(team,ev,gen_random_uuid(),jsonb_build_object('boothId',half_a,'joinedBoothId',half_b,
    'customerName','Private joined customer','priority','normal','items',jsonb_build_array(
      jsonb_build_object('taskId',joined1,'name','Art','quantity',1,'referenceUnitPriceMinor',850,'maxUnitPriceMinor',1100,'images','[]'::jsonb),
      jsonb_build_object('taskId',joined2,'name','Art','quantity',1,'referenceUnitPriceMinor',null,'maxUnitPriceMinor',1200,'images','[]'::jsonb))));
  catalog:=public.task_entry_catalog(team,ev);
  assert pg_temp.catalog_booth(catalog,single_b)->'existingProducts'=single_items;
  assert pg_temp.catalog_booth(catalog,half_a)->'existingProducts'='[]';
  assert pg_temp.catalog_booth(catalog,half_a)#>'{joinedBooth,existingProducts}'=joined_items;
  assert pg_temp.catalog_booth(catalog,half_b)#>'{joinedBooth,existingProducts}'=joined_items;
  assert pg_temp.catalog_booth(catalog,historic)->'existingProducts'='[]';
  assert pg_temp.catalog_booth(catalog,other_day)->'existingProducts'='[{"name":"Book","referenceUnitPriceMinor":3000}]';
  joined_id:=(pg_temp.catalog_booth(catalog,half_a)#>>'{joinedBooth,id}')::uuid;
  result:=public.create_customer_portal_link(team,ev,gen_random_uuid(),null,'Portal reader','editable');
  tok:=result->>'token'; link_id:=(result#>>'{link,linkId}')::uuid;
  readonly_tok:=public.create_customer_portal_link(team,ev,gen_random_uuid(),null,'Read only','read_only')->>'token';
  reset role;
  assert pg_temp.catalog_booth(private.customer_portal_catalog(team,ev,'[]'),single_b)->'existingProducts'=portal_items;
  update private.customer_portal_links set field_policy_override=policy||'{"maxUnitPriceMinor":"hidden"}' where id=link_id;
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims','{"role":"anon"}',true);
  set local role anon;
  snap:=public.customer_portal_snapshot(tok);
  assert snap->'tasks'='[]' and pg_temp.catalog_booth(snap->'catalog',single_b)->'existingProducts'=portal_items;
  assert pg_temp.catalog_booth(snap->'catalog',other_day)->'existingProducts'='[{"name":"Book","referenceUnitPriceMinor":null}]';
  assert pg_temp.catalog_booth(snap->'catalog',half_a)->'existingProducts'='[]';
  assert pg_temp.catalog_booth(snap->'catalog',half_b)#>'{joinedBooth,existingProducts}'=joined_items;
  assert public.customer_portal_snapshot(readonly_tok)->'catalog'='null';
  reset role;
  update private.customer_portal_links set field_policy_override=policy||'{"referenceUnitPriceMinor":"hidden"}' where id=link_id;
  set local role anon;
  catalog:=public.customer_portal_snapshot(tok)->'catalog';
  assert pg_temp.catalog_booth(catalog,single_b)->'existingProducts'=(portal_items #- '{0,priceConflict}');
  assert pg_temp.catalog_booth(catalog,half_b)#>'{joinedBooth,existingProducts}'=hidden_joined;
  reset role;
  update private.customer_portal_links set field_policy_override=policy||'{"allowAdd":false}' where id=link_id;
  set local role anon;
  assert public.customer_portal_snapshot(tok)->'catalog'='null';
  reset role;

  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  prior_versions:=pg_temp.versions(single_b);
  result:=public.execute_field_booth_action(team,ev,actor,gen_random_uuid(),single_b,day1,prior_versions,'{"type":"complete_purchase","completed":true}');
  assert result->>'changedCount'='5';
  reset role;
  select r.id,r.products into strict receipt,products from private.field_booth_purchase_receipts r where r.booth_group_id=single_b;
  assert jsonb_array_length(products)=2 and products @> jsonb_build_array(jsonb_build_object('key',merged_key,'quantity',4,'actualUnitPriceMinor',null));
  assert (select count(*)=4 from private.field_booth_purchase_members m where m.receipt_id=receipt and m.product_key=merged_key and m.quantity=1);

  -- A new shortage pools both customers under the merged key. A stale key must fail atomically.
  select jsonb_agg(jsonb_build_object('taskId',t.id,'version',t.version::text,'key',grp.wire_key)),
    jsonb_agg(distinct jsonb_build_object('key',grp.wire_key,'quantity',case when t.id=pin then 1 else 2 end,
      'actualUnitPriceMinor',case when t.id=pin then 0 else 100 end)) into lines,products
    from private.field_booth_product_groups_for_tasks(team,ev,array_append(ids,pin)) grp join public.booth_tasks t on t.id=grp.task_id;
  payload:=jsonb_build_object('lines',lines,'products',products,'amountSource','products','amountMinor',200,'outcome','partial','imagePaths','[]'::jsonb,'note','');
  set local role authenticated;
  begin
    perform public.record_field_booth_purchase(team,ev,actor,gen_random_uuid(),ids[1],jsonb_set(payload,'{lines,0,key}',to_jsonb(old_a)));
    raise exception 'Accepted stale product key';
  exception when serialization_failure then assert sqlerrm='Item changed.'; end;
  perform public.record_field_booth_purchase(team,ev,actor,gen_random_uuid(),ids[1],payload);
  pending:=public.list_field_booth_purchase_allocations(team,ev,actor,day1,false)->0;
  reset role;
  assert (select count(*)=4 from private.field_booth_purchase_members m
    where m.receipt_id=(pending->>'id')::uuid and m.product_key=merged_key and m.quantity is null and m.active);

  -- The same customer can own several requests, even when only one provided a reference price.
  select wire_key into strict wire from private.field_edit_products(team,ev,joined_id,day1);
  assert wire='["Art",850,"件"]';
  set local role authenticated;
  perform public.record_field_booth_purchase(team,ev,actor,gen_random_uuid(),joined1,jsonb_build_object(
    'lines',jsonb_build_array(jsonb_build_object('taskId',joined1,'version','1','key',wire),jsonb_build_object('taskId',joined2,'version','1','key',wire)),
    'products',jsonb_build_array(jsonb_build_object('key',wire,'quantity',3,'actualUnitPriceMinor',850)),
    'amountSource','products','amountMinor',2550,'outcome','purchased','imagePaths','[]'::jsonb,'note',''));
  reset role;
  assert (select array_agg(m.quantity order by m.task_id)=array[1,2] from private.field_booth_purchase_members m
    where m.task_id in (joined1,joined2) and m.active);

  -- Write two separate product lines, then change their effective names. This reproduces
  -- pre-upgrade member keys without modifying the immutable demands or stored receipt.
  select array_agg(id order by id) into old_tasks from (select gen_random_uuid() id from generate_series(1,4)) s;
  perform pg_temp.seed_product(historic,old_tasks[1],c1,'Edition A',100,null);
  perform pg_temp.seed_product(historic,old_tasks[2],c2,'Edition A',100,null);
  perform pg_temp.seed_product(historic,old_tasks[3],c1,'Edition B',200,null);
  perform pg_temp.seed_product(historic,old_tasks[4],c2,'Edition B',200,null);
  perform pg_temp.seed_product(historic,sticker,c1,'Sticker',0,null);
  select jsonb_agg(jsonb_build_object('taskId',id,'version','1','key',
    case when id=sticker then extra_key when id=any(old_tasks[1:2]) then old_a else old_b end)) into lines
    from unnest(array_append(old_tasks,sticker)) id;
  select jsonb_agg(jsonb_build_object('key',k,'quantity',case when k=extra_key then 1 else 3 end,
    'actualUnitPriceMinor',case when k=extra_key then 0 else 125 end)) into products from unnest(array[old_a,old_b,extra_key]) k;
  set local role authenticated;
  perform public.record_field_booth_purchase(team,ev,actor,gen_random_uuid(),sticker,jsonb_build_object('lines',lines,'products',products,
    'amountSource','products','amountMinor',750,'outcome','purchased','imagePaths','[]'::jsonb,'note','historic receipt'));
  reset role;
  select r.id into strict receipt from private.field_booth_purchase_receipts r where r.booth_group_id=historic;
  insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,
    has_reference_price,max_unit_price_minor,priority)
  select team,ev,r.id,r.customer_id,case when t.id=any(old_tasks[1:2]) then 'Print' else 'ＰＲＩＮＴ' end,
    r.quantity_requested,false,r.max_unit_price_minor,r.priority
    from public.booth_tasks t join public.source_requests r on r.id=t.source_request_id where t.id=any(old_tasks);
  -- Stage another product, leaving the merged product's price and quantity entirely receipt-derived.
  set local role authenticated;
  perform public.save_field_booth_product_edit(team,ev,actor,gen_random_uuid(),sticker,pg_temp.versions(historic),extra_key,'price',0,null);
  reset role;
  wire:='["Print",null,"件"]';
  result:=private.field_product_edit_receipt(team,ev,historic,day1);
  assert jsonb_array_length(result->'products')=2 and result->>'amountMinor'='750' and result->>'note'='historic receipt';
  assert result->'products' @> jsonb_build_array(jsonb_build_object('key',wire,'quantity',6,'actualUnitPriceMinor',125)),
    'Two pending products with equal quantities on one historic receipt must count separately';
  set local role authenticated;
  select p into strict pending from jsonb_array_elements(public.list_field_booth_purchase_allocations(team,ev,actor,day1,false)) p
    where p->>'id'=receipt::text;
  select jsonb_object_agg(id::text,1) into qty from unnest(old_tasks) id;
  perform public.allocate_field_booth_purchase(team,ev,actor,gen_random_uuid(),receipt,pending->>'revision',qty,jsonb_build_object(old_a,1,old_b,1));
  report:=public.field_reconciliation_report(team,ev,day1);
  assert (select count(*)=2 and sum((l->>'actualMinor')::int)=250 from jsonb_array_elements(report->'lines') l
    where l?'unallocatedItemId' and l->>'purchaseId'=receipt::text);
  reset role;
  result:=private.field_product_edit_receipt(team,ev,historic,day1);
  assert result->>'amountMinor'='750' and result->'products' @> jsonb_build_array(jsonb_build_object('key',wire,'quantity',6,'actualUnitPriceMinor',125)),
    'Four allocated copies and two historic surplus copies must survive the merge';
end $$;

select 'verify-booth-product-presets-and-merge.sql ok' as verification;
rollback;
