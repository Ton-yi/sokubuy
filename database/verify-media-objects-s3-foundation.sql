begin;
do $$
declare actor uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid(); bucket text:='stallrun-account-avatars';
  path text:=actor::text||'/'||gen_random_uuid()::text||'.png'; upload uuid; result jsonb;
begin
  if (select count(*) from storage.buckets where id in ('stallrun-event-maps','stallrun-map-drafts') and file_size_limit=20971520)<>2
    or has_table_privilege('authenticated','private.media_objects','select')
    or has_function_privilege('anon','public.media_authorize_reads(text,text[])','execute')
    or has_function_privilege('authenticated','public.media_lookup_objects(text,text[])','execute')
    or has_function_privilege('service_role','public.media_authorize_upload(text,text,text,bigint,text)','execute') then
    raise exception 'Media roles or limits differ'; end if;
  if (select provolatile from pg_proc where oid='public.media_authorize_draft_discard(text,text[])'::regprocedure)<>'v'
    or has_function_privilege('anon','public.media_list_event_field_photos(uuid,uuid,text,integer)','execute') then
    raise exception 'Incorrect discard volatility or inventory permission'; end if;
  if exists(select from pg_proc where pronamespace='private'::regnamespace and prosrc like '%storage.objects%') then
    raise exception 'Business functions still depend directly on legacy storage'; end if;
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
  perform public.media_authorize_upload(bucket,path,'image/png',128);
  begin perform public.media_authorize_upload(bucket,path,'image/gif',128); raise exception 'Bad avatar MIME accepted';
    exception when invalid_parameter_value then null; end;
  upload:=(public.media_register_pending_upload(bucket,path,bucket,path,null,actor,null,null,'image/png',128)->>'id')::uuid;
  if private.media_object_exists(bucket,path) then raise exception 'Pending upload visible'; end if;
  begin perform public.media_register_pending_upload(bucket,path,bucket,path,null,stranger,null,null,'image/png',128);
    raise exception 'Concurrent owner accepted'; exception when insufficient_privilege then null; end;
  begin perform public.media_finalize_upload(upload,actor,127); raise exception 'Wrong length accepted'; exception when serialization_failure then null; end;
  perform public.media_finalize_upload(upload,actor,128);
  if not private.media_object_exists(bucket,path,actor,true) then raise exception 'Ready object missing'; end if;
  result:=public.media_authorize_reads(bucket,array[path]);
  if jsonb_array_length(result->'objects')<>1 or result->'fallbackPaths'<>'[]'::jsonb then raise exception 'Owner read failed'; end if;
  if public.media_authorize_upload(bucket,path,'image/png',128)->>'status'<>'already_exists' then raise exception 'Replay failed'; end if;
  begin perform public.media_abort_pending_upload(upload,actor); raise exception 'Ready upload aborted'; exception when serialization_failure then null; end;
  declare other_path text:=actor::text||'/'||gen_random_uuid()||'.png'; other_id uuid;
  begin
    other_id:=(public.media_register_pending_upload(bucket,other_path,bucket,other_path,null,actor,null,null,'image/png',128)->>'id')::uuid;
    perform public.media_abort_pending_upload(other_id,actor);
    if public.media_get_upload(other_id,actor)->>'status' is distinct from 'aborted' or public.media_get_upload(other_id,stranger) is not null
      then raise exception 'Incorrect cleanup retry access'; end if;
    perform public.media_abort_pending_upload(other_id,actor);
    perform public.media_abort_pending_upload(other_id,actor,true);
    if public.media_get_upload(other_id,actor) is not null then raise exception 'Completed cleanup still visible'; end if;
  end;
  begin perform public.media_mark_discarded(bucket,array[path]); raise exception 'Avatar discarded'; exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub',stranger::text,true);
  if public.media_authorize_reads(bucket,array[path])<>'{"objects":[],"fallbackPaths":[]}'::jsonb then raise exception 'Avatar disclosed'; end if;
  begin perform public.customer_portal_authorize_notice_image_reads(repeat('0',64),'intake',array[path]); raise exception 'Unknown token accepted';
    exception when insufficient_privilege then null; end;
end $$;

-- Exercise the installed business and ACL functions with real test records. No object data is read or uploaded.
do $$
declare actor uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid(); team uuid:=gen_random_uuid(); ev uuid:=gen_random_uuid();
  venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template uuid:=gen_random_uuid(); customer uuid:=gen_random_uuid();
  hash text:=repeat('b',64); map_path text:=format('%s/%s/template/%s',team,team,hash);
  bucket text:='stallrun-portal-notice-images'; prefix text:=format('%s/%s/%s/',team,ev,actor);
  current_image text:=prefix||gen_random_uuid()||'.png'; legacy text:=prefix||gen_random_uuid()||'.png'; draft text:=prefix||gen_random_uuid()||'.png';
  portal text:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
  intake text:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
  kind text; result jsonb; token text; empty_result constant jsonb:='{"objects":[],"fallbackPaths":[]}';
begin
  insert into auth.users(id) values(actor),(stranger);
  insert into public.teams(id,name,created_by) values(team,'Media rollback fixture',actor);
  insert into public.team_members(team_id,user_id,role,display_name) values(team,actor,'owner','Owner');
  insert into public.events(id,team_id,name) values(ev,team,'Media rollback fixture');
  insert into public.venues(id,team_id,name) values(venue,team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(hall,team,venue,'Hall');
  perform set_config('request.jwt.claim.sub',actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
  perform public.set_event_days(team,ev,array[date '2099-03-21'],0);
  perform public.media_authorize_upload('stallrun-map-drafts',map_path,'image/png',20971520);
  perform public.media_register_ready_object('stallrun-map-drafts',map_path,team::text,map_path,null,actor,team,null,'image/png',20971520,hash);
  declare manager uuid:=gen_random_uuid(); legacy_map text:=replace(map_path,hash,repeat('c',64));
    event_map text:=format('%s/%s/%s',team,ev,gen_random_uuid());
    pending_map text:=replace(map_path,hash,repeat('d',64)); map_bucket text:='stallrun-map-drafts';
  begin
    insert into auth.users(id) values(manager);
    insert into public.team_members(team_id,user_id,role,display_name) values(team,manager,'admin','Manager');
    perform set_config('request.jwt.claim.sub',manager::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',manager,'role','authenticated','is_anonymous',false)::text,true);
    insert into storage.objects(bucket_id,name,owner_id,metadata) values(map_bucket,legacy_map,null,'{"size":128,"mimetype":"image/webp"}');
    if public.media_authorize_upload(map_bucket,map_path,'image/png',20971520)->>'status' is distinct from 'already_exists'
      or public.media_authorize_upload(map_bucket,legacy_map,'image/webp',128)->>'status' is distinct from 'already_exists'
      or public.media_register_pending_upload(map_bucket,map_path,team::text,map_path,null,manager,team,null,'image/png',20971520)->>'status'
        is distinct from 'already_exists' then raise exception 'Shared manager background reuse failed'; end if;
    update storage.objects set metadata='{"size":"invalid","mimetype":"image/png"}' where bucket_id=map_bucket and name=legacy_map;
    begin perform public.media_authorize_upload(map_bucket,legacy_map,'image/png',1); raise exception 'Invalid map metadata accepted';
      exception when serialization_failure then null; end;
    update storage.objects set archived_at=now() where bucket_id=map_bucket and name=legacy_map;
    if public.media_authorize_upload(map_bucket,legacy_map,'image/png',1)->>'status' is distinct from 'authorized'
      then raise exception 'Archived map reused'; end if;
    perform public.media_register_ready_object('stallrun-event-maps',event_map,team::text,event_map,null,actor,team,ev,'image/png',128);
    begin perform public.media_authorize_upload('stallrun-event-maps',event_map,'image/png',128);
      raise exception 'Event map owner bypass'; exception when insufficient_privilege then null; end;
    begin perform public.media_register_pending_upload('stallrun-event-maps',event_map,team::text,event_map,null,manager,team,ev,'image/png',128);
      raise exception 'Event map reservation owner bypass'; exception when insufficient_privilege then null; end;
    perform public.media_register_pending_upload(map_bucket,pending_map,team::text,pending_map,null,actor,team,null,'image/png',128);
    begin perform public.media_register_pending_upload(map_bucket,pending_map,team::text,pending_map,null,manager,team,null,'image/png',128);
      raise exception 'Overlapping manager reservation accepted'; exception when serialization_failure then null; end;
    declare stale_id uuid; stale_retry jsonb; stale_cleanup jsonb;
    begin
      select id into strict stale_id from private.media_objects where logical_bucket=map_bucket and logical_path=pending_map;
      update private.media_objects set created_at=clock_timestamp()-interval '15 minutes' where id=stale_id;
      stale_retry:=public.media_register_pending_upload(map_bucket,pending_map,team::text,pending_map,null,actor,team,null,'image/png',128);
      if stale_retry->>'status'<>'pending' or (stale_retry->>'id')::uuid is distinct from stale_id then
        raise exception 'Stale same-owner pending reservation lost upload identity'; end if;
      update private.media_objects set created_at=clock_timestamp()-interval '15 minutes' where id=stale_id;
      stale_cleanup:=public.media_register_pending_upload(map_bucket,pending_map,team::text,pending_map,null,manager,team,null,'image/png',128);
      if stale_cleanup->>'status'<>'cleanup_required' or (stale_cleanup->>'id')::uuid is distinct from stale_id
        or (stale_cleanup->>'owner_id')::uuid is distinct from actor then
        raise exception 'Stale cross-owner pending reservation skipped cleanup'; end if;
      perform public.media_abort_pending_upload(stale_id,actor,false);
      perform public.media_abort_pending_upload(stale_id,actor,true);
      if public.media_register_pending_upload(map_bucket,pending_map,team::text,pending_map,null,manager,team,null,'image/png',128)->>'status'<>'pending' then
        raise exception 'Manager reservation failed after stale cleanup'; end if;
    end;
    perform set_config('request.jwt.claim.sub',actor::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text,true);
  end;
  perform public.save_map_draft(team,null,template,0,
    '{"format":"stallrun.map-template.v1","name":"Map","numbering":{"format":"compact","numberWidth":2},
      "cells":[{"id":"1","number":1,"prefix":"A","split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}],
      "background":{"name":"map.png","width":800,"height":600,"opacity":1}}',
    jsonb_build_object('venueId',venue,'venueName','Venue','hallId',hall,'hallName','Hall'),hash,gen_random_uuid(),map_path);
  if not exists(select from public.list_hall_map_backgrounds(team,hall) where image_path=map_path) then raise exception '20 MiB S3 map missing'; end if;
  perform public.apply_activity_map_for_day(team,ev,hall,template,1,0,gen_random_uuid(),date '2099-03-21');
  declare task uuid:=gen_random_uuid(); request_id uuid:=gen_random_uuid(); booth uuid;
    photo_prefix text:=format('%s/%s/%s/%s-',team,ev,task,actor); first_page jsonb; second_page jsonb;
  begin
    select id into strict booth from public.event_booths where (team_id,event_id)=(team,ev) limit 1;
    insert into public.source_requests(id,team_id,event_id,payload_hash,requested_booth_code,item_name,quantity_requested,event_booth_id)
      values(request_id,team,ev,hash,'A01','Photo fixture',1,booth);
    insert into public.booth_tasks(id,team_id,event_id,source_request_id,event_booth_id) values(task,team,ev,request_id,booth);
    insert into public.event_members(team_id,event_id,user_id,role) values(team,ev,actor,'lead') on conflict do nothing;
    insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,mime_type,byte_size,status)
      select 'stallrun-field-photos',photo_prefix||gen_random_uuid(),'s3',team::text,gen_random_uuid()::text,'image/jpeg',42,'ready'
      from generate_series(1,101);
    first_page:=public.media_list_event_field_photos(team,ev,null,500);
    second_page:=public.media_list_event_field_photos(team,ev,first_page->>'nextCursor',0);
    if jsonb_array_length(first_page->'items')<>100 or first_page->'hasMore'<>'true'::jsonb
      or first_page->>'nextCursor' is distinct from first_page#>>'{items,99,logical_path}'
      or jsonb_array_length(second_page->'items')<>1 or second_page->'hasMore'<>'false'::jsonb
      or (second_page#>>'{items,0,logical_path}') collate "C" <= first_page->>'nextCursor' then
      raise exception 'Event photo pagination failed'; end if;
  end;
  insert into storage.objects(bucket_id,name,owner_id) values(bucket,legacy,actor::text);
  insert into private.media_objects(logical_bucket,logical_path,provider,storage_bucket,object_key,owner_id,mime_type,byte_size,status)
    values(bucket,legacy,'supabase',bucket,legacy,actor,'image/png',42,'ready');
  if (select count(*) from private.media_storage_objects where bucket_id=bucket and name=legacy)<>1 then
    raise exception 'Duplicated legacy registration'; end if;
  perform public.media_register_ready_object(bucket,current_image,team::text,current_image,null,actor,team,ev,'image/png',42);
  perform public.media_register_ready_object(bucket,draft,team::text,draft,null,actor,team,ev,'image/png',42);
  perform private.customer_portal_check_image_access(jsonb_build_array(current_image,legacy),team,ev,actor);
  insert into private.demand_customers(id,team_id,source_system,customer_ref,display_name) values(customer,team,'fixture',customer::text,'Fixture');
  insert into private.customer_portal_event_settings(team_id,event_id,updated_by,field_policy,notice_enabled,notice_title,notice_images,notice_version)
    values(team,ev,actor,private.customer_portal_default_field_policy(),true,'Welcome',jsonb_build_array(current_image,legacy),1);
  insert into private.customer_portal_links(team_id,event_id,customer_id,created_by,updated_by,access_mode,token_hash,token_hint)
    values(team,ev,customer,actor,actor,'read_only',private.customer_portal_digest(portal),right(portal,4));
  insert into private.customer_portal_intake_links(team_id,event_id,created_by,updated_by,token_hash,token_hint)
    values(team,ev,actor,actor,private.customer_portal_digest(intake),right(intake,4));
  declare link uuid; room uuid; reservation uuid; p text; logical text; other_event uuid:=gen_random_uuid(); other_path text;
  begin
    insert into public.events(id,team_id,name) values(other_event,team,'Cleanup scope fixture');
    select id into strict link from private.customer_portal_links where team_id=team and event_id=ev;
    select id into strict room from private.field_chat_rooms r where r.team_id=team and r.event_id=ev and r.kind='main';
    foreach logical in array array['stallrun-demand-images','stallrun-field-chat'] loop
      if public.media_mark_discarded(logical,array['portal/invalid/invalid/x'])<>empty_result then raise exception 'Malformed cleanup path accepted'; end if;
      reservation:=gen_random_uuid();
      if logical='stallrun-field-chat' then
        p:=format('portal/%s/%s/%s/%s-%s.png',team,ev,room,reservation,hash);
        insert into private.customer_portal_chat_uploads(id,team_id,event_id,room_id,link_id,customer_id,storage_path,sha256,mime_type,byte_size)
          values(reservation,team,ev,room,link,customer,p,hash,'image/png',42);
      else
        p:=format('portal/%s/%s/%s/%s.png',team,ev,link,reservation);
        insert into private.customer_portal_demand_uploads(id,team_id,event_id,link_id,customer_id,storage_path,mime_type,byte_size,scope_mode)
          values(reservation,team,ev,link,customer,p,'image/png',42,'add');
      end if;
      perform public.media_register_pending_upload(logical,p,team::text,p,null,null,team,ev,'image/png',42,hash);
      if private.media_object_exists(logical,p) then raise exception 'Unverified portal body exposed'; end if;
      perform public.media_register_ready_object(logical,p,team::text,p,null,null,team,ev,'image/png',42,hash);
      if public.media_mark_discarded(logical,array[p])<>empty_result then raise exception 'Unclaimed portal upload discarded'; end if;
      if logical='stallrun-field-chat' then
        if not private.customer_portal_chat_object_exists(p) then raise exception 'Chat registration missing'; end if;
        perform public.customer_portal_abort_chat_image_upload(reservation,false);
      else
        if not private.customer_portal_demand_object_exists(p) then raise exception 'Demand registration missing'; end if;
        perform public.customer_portal_abort_demand_image_upload(reservation,false);
      end if;
      other_path:=replace(p,ev::text,other_event::text);
      if logical='stallrun-field-chat' then
        update private.customer_portal_chat_uploads set storage_path=other_path where id=reservation;
      else
        update private.customer_portal_demand_uploads set storage_path=other_path where id=reservation;
      end if;
      if public.media_mark_discarded(logical,array[other_path])<>empty_result then raise exception 'Cross-event cleanup accepted'; end if;
      if logical='stallrun-field-chat' then
        update private.customer_portal_chat_uploads set storage_path=p where id=reservation;
      else
        update private.customer_portal_demand_uploads set storage_path=p where id=reservation;
      end if;
      if public.media_mark_discarded(logical,array[p])#>>'{objects,0,logical_path}' is distinct from p then raise exception 'Portal cleanup failed'; end if;
      perform public.media_mark_discarded(logical,array[p],true);
      if private.media_object_exists(logical,p) then raise exception 'Discarded portal body exposed'; end if;
    end loop;
  end;
  result:=public.media_authorize_draft_discard(bucket,array[draft,current_image,legacy]);
  if jsonb_array_length(result->'objects')<>1 or result#>>'{objects,0,logical_path}'<>draft or result->'fallbackPaths'<>'[]'::jsonb
    then raise exception 'Manager discard includes referenced notices'; end if;
  perform set_config('request.jwt.claim.sub',stranger::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',stranger,'role','authenticated','is_anonymous',false)::text,true);
  set local role authenticated;
  if public.media_list_event_field_photos(team,ev)->'items'<>'[]'::jsonb then raise exception 'Event inventory leaked'; end if;
  if public.media_authorize_reads('stallrun-map-drafts',array[map_path])<>empty_result then raise exception 'Published map crossed teams'; end if;
  if public.media_authorize_reads(bucket,array[current_image,legacy])<>empty_result then raise exception 'Private notice crossed teams'; end if;
  reset role;
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims','{"role":"service_role"}',true);
  set local role service_role;
  foreach kind in array array['portal','intake'] loop
    token:=case kind when 'portal' then portal else intake end;
    result:=public.customer_portal_authorize_notice_image_reads(token,kind,array[current_image,legacy,draft]);
    if jsonb_array_length(result->'objects')<>1 or result#>>'{objects,0,logical_path}'<>current_image
       or result->'fallbackPaths'<>jsonb_build_array(legacy) then raise exception 'Notice grants differ for %',kind; end if;
  end loop;
  if public.media_mark_discarded(bucket,array[current_image,legacy])<>empty_result then raise exception 'Service discarded referenced notice'; end if;
  result:=public.media_mark_discarded(bucket,array[draft]);
  if result#>>'{objects,0,logical_path}' is distinct from draft then raise exception 'Draft claim failed'; end if;
  perform public.media_mark_discarded(bucket,array[draft],true);
  reset role;
  update private.customer_portal_intake_links set notice_override_enabled=false,notice_override_title='',notice_override_body='',
    notice_override_images='[]' where team_id=team and event_id=ev;
  if public.customer_portal_authorize_notice_image_reads(intake,'intake',array[current_image,legacy])<>empty_result then raise exception 'Disabled override granted access'; end if;
  update private.customer_portal_links set revoked_at=now(),revoked_by=actor where team_id=team and event_id=ev;
  begin perform public.customer_portal_authorize_notice_image_reads(portal,'portal',array[current_image]);
    raise exception 'Revoked link accepted'; exception when insufficient_privilege then null; end;
end $$;

select 'Media registry, upload lifecycle, permissions and read isolation verified.' as verification;
rollback;
