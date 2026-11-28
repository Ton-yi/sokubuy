begin;
set local lock_timeout='5s';
set local statement_timeout='90s';

create function pg_temp.require(ok boolean,label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Customer rename verification failed: %',label; end if;
end $$;

do $$
declare
  team uuid:=gen_random_uuid(); current_event uuid:=gen_random_uuid(); past uuid:=gen_random_uuid();
  manager uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
  venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template uuid:=gen_random_uuid();
  m uuid; b uuid; b2 uuid; joined_id uuid; past_booth uuid;
  mapfile jsonb:='{"format":"stallrun.map-template.v1","name":"Tag test","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"a","prefix":"A","number":1,"split":"double","splitDirection":"vertical","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]}';
  src uuid; renamed uuid; dest uuid; source_link uuid; dest_link uuid;
  token_a text; token_b text; past_token text;
  task_a uuid:=gen_random_uuid(); task_b uuid:=gen_random_uuid(); historical uuid:=gen_random_uuid();
  req uuid; room uuid; day_room uuid; msg uuid:=gen_random_uuid(); upload uuid;
  rename_op uuid:=gen_random_uuid(); merge_op uuid:=gen_random_uuid(); noop_op uuid:=gen_random_uuid();
  plan jsonb; result jsonb; saved jsonb; past_snapshot jsonb; e uuid;
  legacy_sig text:='public.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text)';
begin
  perform pg_temp.require(not has_function_privilege('anon',legacy_sig,'execute')
    and not has_function_privilege('service_role',legacy_sig,'execute')
    and has_function_privilege('authenticated',legacy_sig,'execute')
    and not has_function_privilege('authenticated','private.event_customer_rename_plan(uuid,uuid,uuid,text)','execute'),'RPC ACL');
  insert into auth.users(id) values(manager),(outsider);
  insert into public.teams(id,name,created_by) values(team,'Rename rollback fixture',manager);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values(team,manager,'owner','member','Manager');
  insert into public.events(team_id,id,name) values(team,current_event,'Tag current'),(team,past,'Tag historical');
  insert into public.venues(team_id,id,name) values(team,venue,'Tag venue');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'Tag hall');
  perform set_config('request.jwt.claim.sub',manager::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',manager,'role','authenticated','is_anonymous',false)::text,true);
  perform public.save_map_draft(team,null,template,0,mapfile,jsonb_build_object('venueId',venue,'venueName','Tag venue',
    'hallId',hall,'hallName','Tag hall'),null,gen_random_uuid());
  foreach e in array array[current_event,past] loop
    perform public.set_event_days(team,e,array[date '2099-12-01'],0);
    m:=(public.apply_activity_map_for_day(team,e,hall,template,1,0,gen_random_uuid(),date '2099-12-01')->>'published_map_id')::uuid;
    if e=current_event then
      select id into strict b from public.event_booths where event_map_id=m and unit_suffix='a';
      select id into strict b2 from public.event_booths where event_map_id=m and unit_suffix='b';
      select private.ensure_task_joined_booth(booth,b2) into joined_id from public.event_booths booth where id=b;
    else
      select id into strict past_booth from public.event_booths where event_map_id=m and unit_suffix='a';
    end if;
  end loop;
  set local role authenticated;
  result:=public.create_customer_portal_link(team,current_event,gen_random_uuid(),null,'Source','editable');
  src:=(result#>>'{link,customerId}')::uuid; source_link:=(result#>>'{link,linkId}')::uuid; token_a:=result->>'token';
  result:=public.create_customer_portal_link(team,past,gen_random_uuid(),src,null,'editable');
  past_token:=result->>'token';
  result:=public.create_customer_portal_link(team,current_event,gen_random_uuid(),null,'Target','editable');
  dest:=(result#>>'{link,customerId}')::uuid; dest_link:=(result#>>'{link,linkId}')::uuid; token_b:=result->>'token';
  set local role anon;
  perform public.customer_portal_add_demand(token_a,gen_random_uuid(),jsonb_build_object('boothId',b,'items',
    jsonb_build_array(jsonb_build_object('taskId',task_a,'name','Original','quantity',2,'referenceUnitPriceMinor',500))));
  perform public.customer_portal_add_demand(token_b,gen_random_uuid(),jsonb_build_object('boothId',b,'items',
    jsonb_build_array(jsonb_build_object('taskId',task_b,'name','Target item','quantity',1))));
  perform public.customer_portal_add_demand(past_token,gen_random_uuid(),jsonb_build_object('boothId',past_booth,'items',
    jsonb_build_array(jsonb_build_object('taskId',historical,'name','Historical','quantity',1))));
  past_snapshot:=public.customer_portal_snapshot(past_token);
  set local role service_role;
  upload:=(public.customer_portal_prepare_demand_image_upload(token_a,'add','image/png',8,null,b)->>'uploadId')::uuid;
  reset role;
  select source_request_id into strict req from public.booth_tasks where id=task_a;
  insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,item_name,quantity_requested,
    has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
    values(team,current_event,req,src,'Edited',3,true,null,null,'high',null);
  insert into private.demand_booth_customer_notes values(team,current_event,b,src,'Source note'),(team,current_event,b,dest,'Target note');
  insert into private.demand_joined_booth_customer_notes values(team,current_event,joined_id,b,src,'Joined note');
  select id into strict room from private.field_chat_rooms where event_id=current_event and kind='main';
  select id into strict day_room from private.field_chat_rooms where event_id=current_event and kind='day';
  insert into private.customer_portal_chat_permissions(team_id,event_id,link_id,room_id,permission,updated_by)
    values(team,current_event,source_link,room,'write',manager),(team,current_event,source_link,day_room,'write',manager),
      (team,current_event,dest_link,day_room,'read',manager);
  perform public.customer_portal_send_chat_message(token_a,msg,room,'Original message');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',outsider::text,true);
  begin
    perform public.preview_event_customer_rename_merge(team,current_event,src,'Denied');
    raise exception 'Unauthorized preview succeeded';
  exception when insufficient_privilege then null; end;
  begin
    perform public.execute_event_customer_rename_merge(team,current_event,src,'Denied',gen_random_uuid());
    raise exception 'Unauthorized write succeeded';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',manager::text,true);
  begin
    perform public.preview_event_customer_rename_merge(team,past,dest,'Unavailable');
    raise exception 'Customer from another event accepted';
  exception when insufficient_privilege then null; end;
  result:=public.execute_event_customer_rename_merge(team,current_event,src,'　Source ',noop_op);
  perform pg_temp.require(result @> '{"mode":"noop","changedTaskCount":0}' and
    public.execute_event_customer_rename_merge(team,current_event,src,'Source',noop_op)=result,'normalized no-op');
  plan:=public.preview_event_customer_rename_merge(team,current_event,src,'Renamed');
  perform pg_temp.require(plan @> '{"mode":"rename","targetCustomerId":null,"sourceTaskCount":1,"linkAction":"transfer"}','rename preview');
  reset role;
  perform pg_temp.require(not exists(select from private.demand_customers where team_id=team and display_name='Renamed')
    and not exists(select from public.event_changes where op_id=noop_op),'preview has no writes; no-op has no changeset');
  set local role authenticated;
  saved:=public.execute_event_customer_rename_merge(team,current_event,src,'Renamed',rename_op,false,plan->>'previewKey');
  renamed:=(saved->>'targetCustomerId')::uuid;
  perform pg_temp.require(saved @> '{"changedTaskCount":1}' and src<>renamed and
    public.execute_event_customer_rename_merge(team,current_event,src,'Renamed',rename_op,false,plan->>'previewKey')=saved,'rename replay');
  begin
    perform public.execute_event_customer_rename_merge(team,current_event,src,'different',rename_op);
    raise exception 'Mismatched replay accepted';
  exception when unique_violation then null; end;
  perform pg_temp.require(exists(select from public.list_demand_tasks(team,current_event) t where t->>'taskId'=task_a::text
    and t->>'customerName'='Renamed' and t#>>'{importedOrderNote,text}'='Source note'
    and t#>>'{importedOrderNote,customerId}'=renamed::text),'staff notes after rename');
  set local role anon;
  result:=public.customer_portal_snapshot(token_a);
  perform pg_temp.require(result#>>'{portal,customerName}'='Renamed' and result#>>'{tasks,0,itemName}'='Edited','same bearer after rename');
  reset role;
  perform pg_temp.require((select token_hash=private.customer_portal_digest(token_a) and revoked_at is null and customer_id=renamed
    from private.customer_portal_links where id=source_link),'original link retained');
  perform pg_temp.require((select customer_id=src from public.source_requests where id=req) and
    (select display_name='Source' from private.demand_customers where id=src) and
    (select version=2 from public.booth_tasks where id=task_a),'immutable input and version increment');
  perform pg_temp.require((select customer_id=renamed and quantity_requested=3 and reference_unit_price_minor is null
    and has_reference_price and priority='high' and note is null from private.task_booth_request_edits where source_request_id=req),'edited overlay preserved');
  set local role authenticated;
  plan:=public.preview_event_customer_rename_merge(team,current_event,renamed,'Target');
  perform pg_temp.require(plan @> '{"mode":"merge","sourceTaskCount":1,"targetTaskCount":1,"linkAction":"revoke"}','merge preview');
  begin
    perform public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op);
    raise exception 'Implicit merge accepted';
  exception when unique_violation then perform pg_temp.require(sqlerrm='TARGET_EXISTS_REQUIRES_MERGE_CONFIRM','confirmation required'); end;
  begin
    perform public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,'stale');
    raise exception 'Stale preview accepted';
  exception when serialization_failure then null; end;
  -- Roll back a successful write mid-fixture, then retry with the same operation ID.
  begin
    perform public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,plan->>'previewKey');
    raise exception 'rollback probe' using errcode='P0002';
  exception when no_data_found then if sqlerrm<>'rollback probe' then raise; end if; end;
  reset role;
  perform pg_temp.require((select revoked_at is null and customer_id=renamed from private.customer_portal_links where id=source_link)
    and not exists(select from private.customer_portal_receipts where operation_id=merge_op)
    and not exists(select from public.event_changes where op_id=merge_op),'rollback restores capability and receipts');
  set local role authenticated;
  saved:=public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,plan->>'previewKey');
  perform pg_temp.require(public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,plan->>'previewKey')=saved,'merge replay');
  set local role anon;
  begin
    perform public.customer_portal_snapshot(token_a); raise exception 'Revoked bearer still accepted';
  exception when insufficient_privilege then null; end;
  result:=public.customer_portal_snapshot(token_b);
  perform pg_temp.require(jsonb_array_length(result->'tasks')=2 and result#>>'{portal,customerName}'='Target','surviving bearer');
  result:=public.customer_portal_snapshot(past_token);
  perform pg_temp.require(result->'tasks'=past_snapshot->'tasks' and result#>>'{portal,customerName}'='Source','past event isolation');
  reset role;
  -- A name in the team dictionary alone is a rename. Historical links in this event
  -- count as a collision even when the target has no live token.
  declare
    team_only uuid; scratch_link uuid; scratch_token text; scratch_customer uuid;
  begin
    team_only:=private.task_booth_edit_customer(team,'Team only');
    plan:=public.preview_event_customer_rename_merge(team,current_event,dest,'Team only');
    perform pg_temp.require(plan->>'mode'='rename' and plan->>'targetCustomerId' is null,'team-only target preview');
    result:=public.execute_event_customer_rename_merge(team,current_event,dest,'Team only',gen_random_uuid());
    perform pg_temp.require((result->>'targetCustomerId')::uuid=team_only and result->>'linkAction'='transfer','reuse team customer');
    result:=public.create_customer_portal_link(team,current_event,gen_random_uuid(),null,'Link only','editable');
    scratch_link:=(result#>>'{link,linkId}')::uuid; scratch_customer:=(result#>>'{link,customerId}')::uuid;
    scratch_token:=result->>'token';
    perform public.revoke_customer_portal_link(team,current_event,gen_random_uuid(),dest_link,
      (select revision from private.customer_portal_links where id=dest_link));
    result:=public.execute_event_customer_rename_merge(team,current_event,scratch_customer,'Team only',gen_random_uuid(),true);
    perform pg_temp.require(result @> '{"mode":"merge","linkAction":"transfer","changedTaskCount":0}' and
      (public.customer_portal_snapshot(scratch_token)#>>'{portal,customerName}')='Team only','link-only source keeps token');
    perform public.revoke_customer_portal_link(team,current_event,gen_random_uuid(),scratch_link,
      (select revision from private.customer_portal_links where id=scratch_link));
    result:=public.create_customer_portal_link(team,current_event,gen_random_uuid(),scratch_customer,null,'editable');
    perform public.revoke_customer_portal_link(team,current_event,gen_random_uuid(),(result#>>'{link,linkId}')::uuid,1);
    plan:=public.preview_event_customer_rename_merge(team,current_event,team_only,'Link only');
    perform pg_temp.require(plan @> '{"mode":"merge","targetTaskCount":0}','revoked-link-only collision');
    raise exception 'rollback probe' using errcode='P0002';
  exception when no_data_found then if sqlerrm<>'rollback probe' then raise; end if; end;
  perform pg_temp.require((select version=3 from public.booth_tasks where id=task_a) and
    (select version=1 from public.booth_tasks where id=task_b) and
    (select version=1 from public.booth_tasks where id=historical),'only affected tasks increment');
  perform pg_temp.require((select note='Target note' from private.demand_booth_customer_notes where customer_id=dest and event_id=current_event)
    and (select note='Joined note' from private.demand_joined_booth_customer_notes where customer_id=dest and event_id=current_event),'note collisions and joined note');
  perform pg_temp.require((select customer_id=dest and token_ciphertext is null and revoked_by=manager from private.customer_portal_links where id=source_link)
    and (select permission='write' from private.customer_portal_chat_permissions where link_id=dest_link and room_id=room)
    and (select permission='read' from private.customer_portal_chat_permissions where link_id=dest_link and room_id=day_room),'revoke and merge only missing grants');
  perform pg_temp.require((select customer_id=dest from private.customer_portal_demand_uploads where id=upload)
    and (select bool_and(customer_id=dest) from private.customer_portal_events where link_id=source_link)
    and (select portal_customer_id=dest and body='Original message' from public.field_chat_messages where id=msg),'attachment, audit and chat attribution');
  begin
    update public.field_chat_messages set body='changed' where id=msg; raise exception 'Mutable chat body';
  exception when check_violation then null; end;
  begin
    delete from private.customer_portal_events where link_id=source_link; raise exception 'Mutable audit history';
  exception when check_violation then null; end;
  perform pg_temp.require((select count(*)=2 from public.event_changes where op_id in (rename_op,merge_op) and command_type='customer_rename_merge'),'single changeset per operation');

  -- Single-item edits can already point away from the immutable original customer.
  update private.task_booth_request_edits set customer_id=renamed where source_request_id=req;
  result:=public.execute_event_customer_rename_merge(team,current_event,dest,'New target',gen_random_uuid());
  perform pg_temp.require(result @> '{"changedTaskCount":1}' and (select version=3 from public.booth_tasks where id=task_a)
    and (select customer_id=renamed from private.task_booth_request_edits where source_request_id=req),'exclude reassigned item');

  -- Build a historical finalized event with the original financial guards active.
  insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
    select team,past,historical,source_request_id,1,100,'purchased',manager from public.booth_tasks where id=historical;
  alter table public.settlement_versions disable trigger field_legacy_settlement_creation_guard;
  perform public.field_command(team,past,gen_random_uuid(),jsonb_build_object('type','finalize',
    'expectedRevision',public.field_settlement_report(team,past)->>'revision'));
  alter table public.settlement_versions enable trigger field_legacy_settlement_creation_guard;
  begin
    perform public.execute_event_customer_rename_merge(team,past,src,'Forbidden',gen_random_uuid());
    raise exception 'Finalized event accepted rename';
  exception when check_violation then perform pg_temp.require(sqlerrm='活动已最终结算，无法修改或合并客户','finalized rejection'); end;
end $$;
set constraints all immediate;
select 'Event customer rename, merge, authorization, links, replay, rollback and isolation verified.' as verification;
rollback;
