begin;
set local plpgsql.check_asserts = on;

-- A shared team template is published independently into three events. They exercise
-- empty-hall removal, confirmed venue removal and protection of finalized accounts.
do $detach$
declare
  owner_id uuid := gen_random_uuid();
  team_id_ uuid := gen_random_uuid();
  venue uuid := gen_random_uuid();
  hall uuid := gen_random_uuid();
  adjacent_hall uuid := gen_random_uuid();
  sibling_booth uuid;
  sibling_template uuid := gen_random_uuid();
  kept_task uuid;
  moved_task uuid;
  moved_purchase uuid;
  customer uuid := gen_random_uuid();
  moved_demand uuid := gen_random_uuid();
  sibling_venue uuid := gen_random_uuid();
  sibling_hall uuid := gen_random_uuid();
  empty_event uuid := gen_random_uuid();
  busy_event uuid := gen_random_uuid();
  settled_event uuid := gen_random_uuid();
  template uuid := gen_random_uuid();
  hash text := repeat('a',64);
  image_path_ text := team_id_||'/'||team_id_||'/template/'||hash;
  location jsonb := jsonb_build_object('venueId',venue,'venueName','Venue','hallId',hall,'hallName','Hall');
  shared_file jsonb := '{"format":"stallrun.map-template.v1","name":"Shared template","numbering":{"format":"compact","numberWidth":2},
    "cells":[{"id":"a","prefix":"A","number":1,"split":"single","geometry":{"x":0,"y":0,"width":0.1,"height":0.1}}],
    "background":{"name":"plan.webp","width":1000,"height":1000,"opacity":1}}';
  day_ date := date '2099-05-01';
  event_ uuid;
  snapshot uuid;
  booth uuid;
  room uuid;
  task uuid;
  request_ uuid;
  purchase uuid;
  frozen_version uuid;
  apply_result jsonb;
  result jsonb;
  accepted jsonb;
  op uuid := gen_random_uuid();
  before_revision bigint;
begin
  insert into auth.users(id) values(owner_id);
  insert into public.teams(id,name,created_by) values(team_id_,'Detach test',owner_id);
  insert into public.team_members(team_id,user_id,role,display_name) values(team_id_,owner_id,'owner','Owner');
  insert into public.events(id,team_id,name) values
    (empty_event,team_id_,'Empty'),(busy_event,team_id_,'Busy'),(settled_event,team_id_,'Settled');
  insert into public.venues(id,team_id,name) values(venue,team_id_,'Venue'),(sibling_venue,team_id_,'Venue 2');
  insert into public.halls(id,team_id,venue_id,name) values(hall,team_id_,venue,'Hall'),(adjacent_hall,team_id_,venue,'Adjacent'),(sibling_hall,team_id_,sibling_venue,'Other');
  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,
    owner_id,team_id,mime_type,byte_size,sha256,status)
    values('stallrun-map-drafts',image_path_,'s3','fixture',image_path_,owner_id,team_id_,'image/webp',15728640,hash,'ready');

  set local role authenticated;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','is_anonymous',false)::text,true);
  perform public.save_map_draft(team_id_,null,template,0,shared_file,location,hash,gen_random_uuid(),image_path_);
  foreach event_ in array array[empty_event,busy_event,settled_event] loop
    perform public.set_event_days(team_id_,event_,array[day_],0);
    perform public.attach_activity_map_venue(team_id_,event_,venue,gen_random_uuid());
    apply_result := public.apply_activity_map_copy_for_day(team_id_,event_,hall,template,1,0,gen_random_uuid(),day_);
    snapshot := (apply_result->>'published_map_id')::uuid;
    select id into strict booth from public.event_booths where event_map_id=snapshot;
    room := public.create_named_field_chat_venue_room(team_id_,event_,day_,venue,'Venue room',owner_id);
    if event_=empty_event then
      perform public.attach_event_map_hall_for_day(team_id_,empty_event,adjacent_hall,gen_random_uuid(),day_);
      -- Keep one hall on sibling_venue so detaching adjacent_hall and hall exercises venue-room teardown
      -- and zero-task hall removal without violating the activity's last-hall deletion guard.
      perform public.attach_event_map_hall_for_day(team_id_,empty_event,sibling_hall,gen_random_uuid(),day_);
    elsif event_=busy_event then
      perform public.save_map_draft(team_id_,null,sibling_template,0,shared_file-'background',
        jsonb_build_object('venueId',sibling_venue,'venueName','Venue 2','hallId',sibling_hall,'hallName','Other'),null,gen_random_uuid());
      apply_result := public.apply_activity_map_copy_for_day(team_id_,busy_event,sibling_hall,sibling_template,1,0,gen_random_uuid(),day_);
      select id into strict sibling_booth from public.event_booths where event_map_id=(apply_result->>'published_map_id')::uuid;
    end if;
    reset role;
    assert exists(select from private.map_drafts where team_id=team_id_ and event_id=event_ and hall_id=hall and archived_at is null);
    if event_=busy_event then
      -- These two tasks originated in the surviving hall. Only one was moved to the target hall.
      insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name)
        values(customer,team_id_,'fixture','reader','Reader');
      insert into private.customer_demands(team_id,event_id,id,event_booth_id,customer_id,priority)
        values(team_id_,event_,moved_demand,sibling_booth,customer,'normal');
      insert into public.source_requests(team_id,event_id,event_booth_id,payload_hash,requested_booth_code,item_name,quantity_requested,
        customer_demand_id,customer_id) values(team_id_,event_,sibling_booth,repeat('b',64),'A01','Moved',1,moved_demand,customer)
        returning id into request_;
      insert into public.booth_tasks(team_id,event_id,event_booth_id,source_request_id,field_location_hall_id,field_location_code)
        values(team_id_,event_,sibling_booth,request_,hall,'A01') returning id into moved_task;
      insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
        values(team_id_,event_,moved_task,request_,1,150,'purchased',owner_id) returning id into moved_purchase;
      insert into public.source_requests(team_id,event_id,event_booth_id,payload_hash,requested_booth_code,item_name,quantity_requested)
        values(team_id_,event_,sibling_booth,repeat('b',64),'A01','Keep me',1) returning id into request_;
      insert into public.booth_tasks(team_id,event_id,event_booth_id,source_request_id)
        values(team_id_,event_,sibling_booth,request_) returning id into kept_task;
    end if;
    if event_<>empty_event then
      for i in 1..(case when event_=busy_event then 2 else 1 end) loop
        insert into public.source_requests(team_id,event_id,event_booth_id,payload_hash,requested_booth_code,item_name,quantity_requested)
          values(team_id_,event_,booth,repeat('b',64),'A01','Book '||i,1) returning id into request_;
        insert into public.booth_tasks(team_id,event_id,event_booth_id,source_request_id)
          values(team_id_,event_,booth,request_) returning id into task;
      end loop;
      insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
        values(team_id_,event_,task,request_,1,100,'purchased',owner_id) returning id into purchase;
      if event_=settled_event then
        insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
          values(team_id_,event_,day_,1,'freeze',owner_id,'Owner','Settled',jsonb_build_array(jsonb_build_object('taskId',task,'recordId',purchase)),
            '[]'::jsonb,100) returning id into frozen_version;
      end if;
    end if;
    set local role authenticated;
  end loop;
  -- Flush deferred setup constraints before making the independent detach calls.
  reset role;
  set constraints all immediate;
  set constraints all deferred;
  set local role authenticated;

  result := public.detach_activity_map_location(team_id_,empty_event,'hall',adjacent_hall,gen_random_uuid());
  assert result->'removed' = 'true'::jsonb, 'one empty hall can be removed while its sibling supports the room';
  reset role;
  assert exists(select from private.field_chat_rooms where event_id=empty_event and venue_id=venue and kind='venue');
  set local role authenticated;
  result := public.detach_activity_map_location(team_id_,empty_event,'hall',hall,gen_random_uuid());
  assert result->'removed' = 'true'::jsonb, 'zero-task hall with a publication, draft and room must detach';
  reset role;
  assert not exists(select from public.event_maps where event_id=empty_event and hall_id=hall);
  assert not exists(select from public.event_booths where event_id=empty_event);
  assert not exists(select from private.map_drafts where event_id=empty_event and hall_id=hall and archived_at is null);
  assert not exists(select from private.event_map_halls where event_id=empty_event and hall_id=hall);
  assert not exists(select from private.field_chat_rooms where event_id=empty_event and venue_id=venue and kind='venue');
  assert exists(select from private.field_chat_rooms where event_id=busy_event and venue_id=venue);
  select last_revision into strict before_revision from public.events where id=busy_event;

  set local role authenticated;
  -- The sibling is the *original* hall of a task now worked in the target hall.
  -- A confirmation to remove that original hall must never delete work in its destination.
  result := public.detach_activity_map_location(team_id_,busy_event,'hall',sibling_hall,gen_random_uuid(),true);
  assert result @> '{"removed":false,"reason":"relocated_tasks"}', 'an original booth still backs work in another hall';
  reset role;
  assert exists(select from public.booth_tasks where id=moved_task and field_location_hall_id=hall and archived_at is null);
  assert exists(select from public.purchase_records where id=moved_purchase and task_id=moved_task);
  assert exists(select from private.customer_demands where id=moved_demand);
  assert exists(select from public.event_booths where id=sibling_booth);
  assert (select last_revision=before_revision from public.events where id=busy_event);
  set local role authenticated;
  result := public.detach_activity_map_location(team_id_,busy_event,'venue',venue,gen_random_uuid());
  assert result @> '{"removed":false,"reason":"active_tasks","activeTaskCount":3}', 'first click must count original and relocated tasks without deleting';
  result := public.detach_activity_map_location(team_id_,busy_event,'venue',venue,gen_random_uuid(),true,1);
  assert result @> '{"removed":false,"reason":"active_tasks","activeTaskCount":3}', 'stale count must renew confirmation';
  reset role;
  assert (select count(*)=4 from public.booth_tasks where event_id=busy_event and archived_at is null);
  assert exists(select from public.event_maps where event_id=busy_event and hall_id=hall);
  assert exists(select from private.event_map_halls where event_id=busy_event and hall_id=hall);
  assert (select last_revision=before_revision from public.events where id=busy_event);
  set local role authenticated;
  accepted := public.detach_activity_map_location(team_id_,busy_event,'venue',venue,op,true,3);
  assert accepted->'removed' = 'true'::jsonb, 'confirmed venue with unfrozen tasks must detach';
  reset role;
  assert not exists(select from public.event_maps where event_id=busy_event and hall_id=hall);
  assert (select array_agg(id)=array[sibling_booth] from public.event_booths where event_id=busy_event);
  assert not exists(select from private.map_drafts where event_id=busy_event and hall_id=hall and archived_at is null);
  assert not exists(select from private.event_map_halls where event_id=busy_event and hall_id=hall);
  assert not exists(select from private.activity_map_venues where event_id=busy_event and venue_id=venue);
  assert (select array_agg(id)=array[kept_task] from public.booth_tasks where event_id=busy_event);
  assert (select array_agg(item_name)=array['Keep me'] from public.source_requests where event_id=busy_event);
  assert not exists(select from private.customer_demands where id=moved_demand), 'removed task left an orphaned demand';
  assert not exists(select from public.purchase_records where event_id=busy_event);
  assert not exists(select from public.settlement_lines where event_id=busy_event);
  assert exists(select from public.events e join public.event_changes c on (c.team_id,c.event_id,c.revision)=(e.team_id,e.id,e.last_revision)
    where e.id=busy_event and c.revision>before_revision);
  assert exists(select from private.event_map_halls where event_id=busy_event and hall_id=sibling_hall);
  assert exists(select from private.map_asset_command_receipts where team_id=team_id_ and operation_id=op);
  set local role authenticated;
  perform public.attach_activity_map_venue(team_id_,busy_event,venue,gen_random_uuid());
  assert public.detach_activity_map_location(team_id_,busy_event,'venue',venue,op,true,3) = accepted;
  reset role;
  assert exists(select from private.activity_map_venues where event_id=busy_event and venue_id=venue), 'replay removed a later attachment';

  set local role authenticated;
  result := public.detach_activity_map_location(team_id_,settled_event,'hall',hall,gen_random_uuid(),true);
  assert result @> '{"removed":false,"reason":"settled_tasks"}', 'finalized settlement must veto confirmed removal';
  assert exists(select from public.list_hall_map_backgrounds(team_id_,hall) b where b.image_path=image_path_ and b.image_hash=hash);
  reset role;
  assert exists(select from private.field_settlement_versions where id=frozen_version);
  assert exists(select from public.purchase_records where id=purchase);
  assert exists(select from private.event_map_halls where event_id=settled_event and hall_id=hall);
  assert exists(select from public.event_maps where id=snapshot and event_id=settled_event);
  assert exists(select from public.booth_tasks where id=task and archived_at is null);
  assert exists(select from private.field_chat_rooms where id=room);
  assert exists(select from public.halls where id=hall and archived_at is null);
  assert exists(select from public.venues where id=venue and archived_at is null);
  assert exists(select from private.map_drafts d join private.map_draft_versions v on v.draft_id=d.id and v.team_id=d.team_id
    where d.id=template and d.archived_at is null and d.event_id is null and v.revision=1 and v.file=shared_file and v.image_path=image_path_);
end;
$detach$;

-- Run inside the enclosing rollback verification.
do $verify_background_rename$
declare
  owner_id uuid := gen_random_uuid(); member_id uuid := gen_random_uuid(); team uuid := gen_random_uuid();
  venue uuid := gen_random_uuid(); hall uuid := gen_random_uuid(); other_hall uuid := gen_random_uuid();
  draft uuid := gen_random_uuid(); op uuid := gen_random_uuid(); hash text := repeat('c',64);
  path text := owner_id||'/'||team||'/template/'||hash;
  file jsonb := '{"format":"stallrun.map-template.v1","name":"Gallery","numbering":{"format":"compact","numberWidth":2},"cells":[],"background":{"name":"original.png","width":800,"height":600,"opacity":1}}';
  loc jsonb := jsonb_build_object('venueId',venue,'venueName','V','hallId',hall,'hallName','H');
  receipt jsonb; invalid_name text;
begin
  if has_function_privilege('anon','public.rename_hall_map_background(uuid,uuid,text,text,uuid)','execute')
    or has_table_privilege('authenticated','private.hall_map_background_names','select,update')
    or not (select relrowsecurity from pg_class where oid='private.hall_map_background_names'::regclass) then
    raise exception 'Background name overrides must be accessed through the RPC';
  end if;
  insert into auth.users(id) values(owner_id),(member_id);
  insert into public.teams(id,name,created_by) values(team,'Rename verification',owner_id);
  insert into public.team_members(team_id,user_id,role,display_name) values(team,owner_id,'owner','O'),(team,member_id,'member','M');
  insert into public.venues(id,team_id,name) values(venue,team,'V');
  insert into public.halls(id,team_id,venue_id,name) values(hall,team,venue,'H'),(other_hall,team,venue,'H2');
  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,owner_id,team_id,
    mime_type,byte_size,sha256,status) values('stallrun-map-drafts',path,'s3','bucket',path,owner_id,team,'image/png',20971520,hash,'ready');
  set local role authenticated;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','is_anonymous',false)::text,true);
  perform public.save_map_draft(team,null,draft,0,file,loc,hash,gen_random_uuid(),path);
  begin
    perform public.rename_hall_map_background(team,other_hall,hash,'foreign',gen_random_uuid());
    raise exception 'Rename accepted an image absent from the selected hall'; exception when foreign_key_violation then null;
  end;
  perform public.save_map_draft(team,null,gen_random_uuid(),0,file,loc||jsonb_build_object('hallId',other_hall,'hallName','H2'),hash,gen_random_uuid(),path);
  foreach invalid_name in array array[' ',repeat('x',201),E'ab\ncd',E'\tname'] loop
    begin
      perform public.rename_hall_map_background(team,hall,hash,invalid_name,gen_random_uuid());
      raise exception 'Invalid background name accepted'; exception when invalid_parameter_value then null;
    end;
  end loop;
  perform set_config('request.jwt.claim.sub',member_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',member_id,'role','authenticated','is_anonymous',false)::text,true);
  begin
    perform public.rename_hall_map_background(team,hall,hash,'denied',gen_random_uuid());
    raise exception 'Reader renamed a catalog entry'; exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id,'role','authenticated','is_anonymous',false)::text,true);
  receipt := public.rename_hall_map_background(team,hall,hash,' New name ',op);
  perform public.rename_hall_map_background(team,hall,hash,'Newest',gen_random_uuid());
  if receipt is distinct from jsonb_build_object('teamId',team,'hallId',hall,'imageHash',hash,'name','New name')
    or public.rename_hall_map_background(team,hall,hash,'New name',op) is distinct from receipt then
    raise exception 'Background name receipt or replay mismatch';
  end if;
  begin
    perform public.rename_hall_map_background(team,hall,hash,'Different',op);
    raise exception 'Rename accepted replay with a different name'; exception when invalid_parameter_value then null;
  end;
  if (select background->>'name' from public.list_hall_map_backgrounds(team,hall) where image_path=path) is distinct from 'Newest'
    or (select background->>'name' from public.list_hall_map_backgrounds(team,other_hall) where image_hash=hash) is distinct from 'original.png'
    or (select v.file#>>'{background,name}' from public.list_map_draft_versions(team,null,draft) v) is distinct from 'original.png' then
    raise exception 'Rename must change only the selected hall catalog entry and preserve draft history';
  end if;
  reset role;
end;
$verify_background_rename$;

set constraints all immediate;
select 'Scoped activity hall and venue detach, settlement protection, and catalogue preservation verified.' as verification;
rollback;
