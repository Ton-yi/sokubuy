begin;
set local lock_timeout='5s';
set local statement_timeout='90s';

create function pg_temp.require(ok boolean,label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Customer rename verification failed: %',label; end if;
end $$;

create function pg_temp.actor(user_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',user_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',user_id,'role','authenticated','is_anonymous',false)::text,true);
end $$;

create function pg_temp.expect_rejection(team uuid, ev uuid, customer uuid, target text, expected text)
returns void language plpgsql as $$
begin
  begin
    perform public.preview_event_customer_rename_merge(team,ev,customer,target);
    raise exception 'Preview unexpectedly accepted %',target;
  exception when others then if sqlstate<>expected then raise; end if; end;
  begin
    perform public.execute_event_customer_rename_merge(team,ev,customer,target,gen_random_uuid(),true);
    raise exception 'Execution unexpectedly accepted %',target;
  exception when others then if sqlstate<>expected then raise; end if; end;
end $$;

do $$
declare
  team uuid:=gen_random_uuid(); current_event uuid:=gen_random_uuid(); past uuid:=gen_random_uuid();
  manager uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid(); runner uuid:=gen_random_uuid();
  other_team uuid:=gen_random_uuid(); other_event uuid:=gen_random_uuid(); other_customer uuid; other_token text;
  archived_task uuid:=gen_random_uuid(); archived_req uuid; imported uuid:=gen_random_uuid(); appended uuid:=gen_random_uuid();
  entry jsonb; allocation uuid; allocation_revision bigint; sig text; ev_status text;
  past_buyer uuid;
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
begin
  foreach sig in array array['public.preview_event_customer_rename_merge(uuid,uuid,uuid,text)',
    'private.preview_event_customer_rename_merge(uuid,uuid,uuid,text)',
    'public.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text)',
    'private.execute_event_customer_rename_merge(uuid,uuid,uuid,text,uuid,boolean,text)',
    'private.task_entry_add(uuid,uuid,uuid,jsonb)','private.list_demand_tasks(uuid,uuid,uuid)',
    'private.guard_portal_customer_reassignment()','private.event_customer_rename_plan(uuid,uuid,uuid,text)'] loop
    perform pg_temp.require(not has_function_privilege('anon',sig,'execute')
      and not has_function_privilege('service_role',sig,'execute')
      and has_function_privilege('authenticated',sig,'execute') =
        (sig not in ('private.guard_portal_customer_reassignment()','private.event_customer_rename_plan(uuid,uuid,uuid,text)')),sig);
  end loop;
  insert into auth.users(id) values(manager),(runner),(outsider);
  insert into public.teams(id,name,created_by) values(team,'Rename rollback fixture',manager),(other_team,'Other team',outsider);
  insert into public.team_members(team_id,user_id,role,membership_kind,display_name) values
    (team,manager,'owner','member','Manager'),(team,runner,'member','member','Runner'),(other_team,outsider,'owner','member','Other manager');
  insert into public.events(team_id,id,name) values(team,current_event,'Tag current'),(team,past,'Tag historical'),(other_team,other_event,'Other event');
  insert into public.event_members(team_id,event_id,user_id,role) values(team,current_event,runner,'runner');
  perform pg_temp.actor(outsider);
  result:=public.create_customer_portal_link(other_team,other_event,gen_random_uuid(),null,'Source','editable');
  other_customer:=(result#>>'{link,customerId}')::uuid; other_token:=result->>'token';
  insert into public.venues(team_id,id,name) values(team,venue,'Tag venue');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'Tag hall');
  perform pg_temp.actor(manager);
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
  -- Two distinct customers named Source. Explicit append must bypass legacy name preference.
  insert into private.demand_customers(team_id,id,source_system,customer_ref,display_name)
    values(team,imported,'external','imported-source','Source');
  entry:=jsonb_build_object('boothId',b,'customerName','　Source ','priority','normal','items',
    jsonb_build_array(jsonb_build_object('taskId',appended,'name','Appended','quantity',1,
      'referenceUnitPriceMinor',null,'maxUnitPriceMinor',null,'images','[]'::jsonb)));
  set local role authenticated;
  begin
    perform public.task_entry_add(team,current_event,gen_random_uuid(),entry||jsonb_build_object('customerId',other_customer));
    raise exception 'Cross-team customerId accepted';
  exception when serialization_failure then null; end;
  begin
    perform public.task_entry_add(team,current_event,gen_random_uuid(),entry||jsonb_build_object('customerId',dest));
    raise exception 'Mismatched customer name accepted';
  exception when serialization_failure then null; end;
  begin
    perform public.task_entry_add(team,current_event,gen_random_uuid(),entry||'{"customerId":"invalid"}');
    raise exception 'Malformed customerId accepted';
  exception when invalid_parameter_value then null; end;
  perform public.task_entry_add(team,current_event,gen_random_uuid(),entry||jsonb_build_object('customerId',imported));
  perform public.task_entry_add(team,current_event,gen_random_uuid(),jsonb_set(entry,'{items,0,taskId}',to_jsonb(archived_task)));
  entry:=jsonb_set(entry,'{items,0,taskId}',to_jsonb(gen_random_uuid()))||jsonb_build_object('anchorTaskId',appended,'customerId',imported);
  -- Same-named customer IDs are distinct even while both tasks are active.
  begin
    perform public.task_entry_add(team,current_event,gen_random_uuid(),entry||jsonb_build_object('customerId',src));
    raise exception 'Wrong same-named anchor customer accepted';
  exception when serialization_failure then
    perform pg_temp.require(sqlerrm='The task customer changed. Refresh before saving.','anchor identity conflict');
  end;
  begin
    perform public.task_entry_add(team,current_event,gen_random_uuid(),entry);
    raise exception 'rollback probe' using errcode='P0002';
  exception when no_data_found then if sqlerrm<>'rollback probe' then raise; end if; end;
  reset role;
  select source_request_id into strict archived_req from public.booth_tasks where id=archived_task;
  perform pg_temp.require((select e.customer_id=imported from private.task_booth_effective_requests e join public.booth_tasks t
    on t.source_request_id=e.id where t.id=appended) and
    (select customer_id=src from public.source_requests where id=archived_req),'exact append and legacy name resolution');
  update public.booth_tasks set archived_at=clock_timestamp() where id in (archived_task,appended);
  begin
    perform public.task_entry_add(team,current_event,gen_random_uuid(),entry);
    raise exception 'Archived anchor accepted';
  exception when serialization_failure then
    perform pg_temp.require(sqlerrm='The task customer changed. Refresh before saving.','archived anchor conflict');
  end;
  perform pg_temp.expect_rejection(team,current_event,imported,'Archived only','42501');
  insert into private.field_booth_purchase_receipts(team_id,event_id,event_day,booth_group_id,hall_id,booth_code,actor_id,
    outcome,note,products,image_paths) values(team,current_event,date '2099-12-01',b,hall,'A-01a',manager,'partial','','[]','{}')
    returning id into allocation;
  insert into private.field_booth_purchase_members(receipt_id,task_id,product_key,customer_id,customer_name,requested,quantity)
    values(allocation,task_a,'book',src,'Source',2,null),(allocation,task_b,'badge',dest,'Target',1,1);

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
  perform pg_temp.actor(runner);
  perform pg_temp.expect_rejection(team,current_event,src,'Denied to runner','42501');
  perform pg_temp.actor(outsider);
  perform pg_temp.expect_rejection(team,current_event,src,'Denied to other manager','42501');
  perform pg_temp.actor(manager);
  perform pg_temp.expect_rejection(other_team,other_event,other_customer,'Denied across teams','42501');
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
  -- Simulate expiration after preview. Reconfirm using the updated plan.
  reset role;
  begin
    update private.customer_portal_links set expires_at=now() where id=dest_link;
    begin
      perform public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,plan->>'previewKey');
      raise exception 'Expired target accepted old confirmation';
    exception when serialization_failure then null; end;
    result:=public.preview_event_customer_rename_merge(team,current_event,renamed,'Target');
    perform pg_temp.require(result->>'linkAction'='replace_expired','expired target replacement preview');
    perform public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,result->>'previewKey');
    perform pg_temp.require(public.customer_portal_snapshot(token_a)#>>'{portal,customerName}'='Target'
      and jsonb_array_length(public.customer_portal_snapshot(token_a)->'tasks')=2
      and (select revoked_by=manager and token_ciphertext is null and revoked_at is not null from private.customer_portal_links where id=dest_link)
      and exists(select from private.customer_portal_events where link_id=dest_link and event_kind='link_revoked' and actor_user_id=manager),
      'working source bearer survives expired target with audited revocation');
    begin
      perform public.customer_portal_snapshot(token_b);
      raise exception 'Expired target bearer became usable';
    exception when insufficient_privilege then null; end;
    raise exception 'rollback probe' using errcode='P0002';
  exception when no_data_found then if sqlerrm<>'rollback probe' then raise; end if; end;

  begin
    update private.customer_portal_links set expires_at=now() where id in (source_link,dest_link);
    result:=public.preview_event_customer_rename_merge(team,current_event,renamed,'Target');
    perform pg_temp.require(result->>'linkAction'='unavailable','both expired preview');
    perform public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,result->>'previewKey');
    perform pg_temp.require(not exists(select from private.customer_portal_links where (team_id,event_id,customer_id)=(team,current_event,dest)
      and revoked_at is null and (expires_at is null or expires_at>now())),'expired merge has no usable bearer');
    raise exception 'rollback probe' using errcode='P0002';
  exception when no_data_found then if sqlerrm<>'rollback probe' then raise; end if; end;

  set local role authenticated;
  -- Roll back a successful write mid-fixture, then retry with the same operation ID.
  begin
    perform public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,plan->>'previewKey');
    raise exception 'rollback probe' using errcode='P0002';
  exception when no_data_found then if sqlerrm<>'rollback probe' then raise; end if; end;
  reset role;
  perform pg_temp.require((select revoked_at is null and customer_id=renamed from private.customer_portal_links where id=source_link)
    and not exists(select from private.customer_portal_receipts where operation_id=merge_op)
    and not exists(select from public.event_changes where op_id=merge_op),'rollback restores capability and receipts');
  select revision into strict allocation_revision from private.field_booth_purchase_receipts where id=allocation;
  perform pg_temp.require(allocation_revision=(select revision from public.event_changes where op_id=rename_op),
    'renamed pending allocation uses the event revision');
  set local role authenticated;
  saved:=public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,plan->>'previewKey');
  perform pg_temp.require(public.execute_event_customer_rename_merge(team,current_event,renamed,'Target',merge_op,true,plan->>'previewKey')=saved,'merge replay');
  begin
    perform public.allocate_field_booth_purchase(team,current_event,manager,gen_random_uuid(),allocation,allocation_revision::text,
      jsonb_build_object(task_a,1));
    raise exception 'Allocation based on the previous customer accepted';
  exception when serialization_failure then perform pg_temp.require(sqlerrm='Allocation changed.','stale receipt revision'); end;
  begin
    perform public.task_entry_add(team,current_event,gen_random_uuid(),entry||
      jsonb_build_object('customerId',renamed,'customerName','Renamed','anchorTaskId',task_a));
    raise exception 'Pre-merge anchor customer accepted';
  exception when serialization_failure then
    perform pg_temp.require(sqlerrm='The task customer changed. Refresh before saving.','stale anchor after merge');
  end;
  begin
    result:=public.task_entry_add(team,current_event,gen_random_uuid(),entry||
      jsonb_build_object('customerId',dest,'customerName','Target','anchorTaskId',task_a));
    perform pg_temp.require(exists(select from public.list_demand_tasks(team,current_event) t
      where t->>'taskId'=result#>>'{taskIds,0}' and t->>'orderNoteCustomerId'=dest::text),'append using current merged anchor');
    raise exception 'rollback probe' using errcode='P0002';
  exception when no_data_found then if sqlerrm<>'rollback probe' then raise; end if; end;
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

  perform pg_temp.require((select count(*)=1 from private.customer_portal_events where link_id=dest_link and event_kind='chat_permissions_updated'
    and actor_user_id=manager and details->>'operationId'=merge_op::text) and (select count(*)=1 from private.customer_portal_events
    where link_id=source_link and event_kind='link_revoked' and actor_user_id=manager and details->>'operationId'=merge_op::text),'merge audit');
  perform pg_temp.require((select version=1 from public.booth_tasks where id=archived_task) and
    not exists(select from private.task_booth_request_edits where source_request_id=archived_req),'archived task retained original identity and version');
  perform pg_temp.require((select customer_id=dest and customer_name='Target' from private.field_booth_purchase_members
    where receipt_id=allocation and task_id=task_a),'pending allocation follows moved task');
  perform pg_temp.require((select revision from private.field_booth_purchase_receipts where id=allocation)=
    (select revision from public.event_changes where op_id=merge_op),'merged pending allocation uses merge revision');

  -- Single-item edits can already point away from the immutable original customer.
  update private.task_booth_request_edits set customer_id=renamed where source_request_id=req;
  result:=public.execute_event_customer_rename_merge(team,current_event,dest,'New target',gen_random_uuid());
  perform pg_temp.require(result @> '{"changedTaskCount":1}' and (select version=3 from public.booth_tasks where id=task_a)
    and (select customer_id=renamed from private.task_booth_request_edits where source_request_id=req),'exclude reassigned item');

  perform pg_temp.require((select customer_id=dest and customer_name='Target' and quantity=1 from private.field_booth_purchase_members
    where receipt_id=allocation and task_id=task_b),'allocated purchase keeps its historical customer');
  perform pg_temp.require((select revision from private.field_booth_purchase_receipts where id=allocation)=
    (select revision from public.event_changes where op_id=merge_op),'moving an allocated task preserves the receipt revision');
  foreach ev_status in array array['closed','archived'] loop
    update public.events set status=ev_status where (team_id,id)=(team,current_event);
    perform pg_temp.expect_rejection(team,current_event,renamed,'Closed activity','23514');
  end loop;

  -- Record the historical purchase and freeze its day through the current public workflow.
  perform public.create_customer_portal_link(team,past,gen_random_uuid(),dest,null,'editable');
  perform public.create_customer_portal_link(team,past,gen_random_uuid(),renamed,null,'editable');
  past_buyer:=private.task_booth_edit_customer(team,'Historical buyer');
  -- Keep the original customer, the reassigned buyer, and the imported note owner distinct.
  insert into private.task_booth_request_edits(team_id,event_id,source_request_id,customer_id,imported_note_customer_id,
    item_name,quantity_requested,has_reference_price,reference_unit_price_minor,max_unit_price_minor,priority,note)
    select team,past,r.id,past_buyer,renamed,r.item_name,r.quantity_requested,true,r.reference_unit_price_minor,
      r.max_unit_price_minor,r.priority,r.note from public.source_requests r join public.booth_tasks t on t.source_request_id=r.id
      where t.id=historical;
  insert into private.demand_booth_customer_notes values(team,past,past_booth,dest,'Target booth note');
  begin
    perform public.execute_event_customer_rename_merge(team,past,dest,'Renamed',gen_random_uuid(),true);
    perform pg_temp.require(exists(select from public.list_demand_tasks(team,past) t where t->>'taskId'=historical::text
      and t->>'orderNoteCustomerId'=past_buyer::text and t#>>'{importedOrderNote,customerId}'=renamed::text
      and t#>>'{importedOrderNote,text}'='Target booth note'),'merge would add a visible imported note to a reassigned task');
    raise exception 'rollback probe' using errcode='P0002';
  exception when no_data_found then if sqlerrm<>'rollback probe' then raise; end if; end;
  result:=public.field_command(team,past,gen_random_uuid(),jsonb_build_object('type','record','taskId',historical,
    'version','1','quantity',1,'unitPriceMinor',100,'resultStatus','purchased','note','Daily settlement fixture'));
  perform public.field_reconciliation_command(team,past,gen_random_uuid(),jsonb_build_object('type','confirm','taskId',historical,
    'purchaseId',result->>'purchaseId','reviewRevision',null));
  result:=public.field_formal_settlement_report(team,past,date '2099-12-01');
  perform public.field_formal_settlement_command(team,past,gen_random_uuid(),jsonb_build_object('type','freeze',
    'day','2099-12-01','expectedRevision',result->>'revision'));
  perform pg_temp.require(private.field_settlement_day_frozen(team,past,date '2099-12-01') and
    not exists(select from public.settlement_versions where (team_id,event_id,status)=(team,past,'finalized')),'formal day freeze only');
  perform pg_temp.expect_rejection(team,past,past_buyer,'Forbidden rename','23514');
  perform pg_temp.expect_rejection(team,past,past_buyer,'Target','23514');
  perform pg_temp.expect_rejection(team,past,renamed,'Forbidden imported note rename','23514');
  perform pg_temp.expect_rejection(team,past,dest,'Renamed','23514'); -- Only the target's imported note is affected.
  perform pg_temp.require((select customer_id=other_customer and revoked_at is null and revision=1 from private.customer_portal_links
    where (team_id,event_id)=(other_team,other_event)) and public.customer_portal_snapshot(other_token)#>>'{portal,customerName}'='Source',
    'other team portal isolated');
end $$;
set constraints all immediate;
select 'Event customer rename, merge, authorization, links, replay, rollback and isolation verified.' as verification;
rollback;
