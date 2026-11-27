begin;
set local statement_timeout = '90s';
set local lock_timeout = '5s';

create function pg_temp.check_image(ok boolean, label text) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'Demand image verification failed: %',label; end if;
end $$;

create function pg_temp.expect_failure(stmt text, expected text, message text default null) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlstate=expected and (message is null or message=sqlerrm) then return; end if;
    raise exception 'Expected % (%), received % (%)',expected,message,sqlstate,sqlerrm;
  end;
  raise exception 'Expected SQLSTATE % (%)',expected,message;
end $$;

create function pg_temp.actor(actor uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub',coalesce(actor::text,''),true);
  perform set_config('request.jwt.claims',case when actor is null then '{"role":"anon"}'
    else jsonb_build_object('sub',actor,'role','authenticated','is_anonymous',false)::text end,true);
end $$;

do $$
declare
  uploads regclass := 'private.customer_portal_demand_uploads'::regclass;
  r record; who text; f regprocedure; statement text;
  services regprocedure[] := array[
    'public.customer_portal_prepare_demand_image_upload(text,text,text,integer,uuid,uuid)'::regprocedure,
    'public.customer_portal_finalize_demand_image_upload(text,uuid)'::regprocedure,
    'public.customer_portal_abort_demand_image_upload(uuid,boolean)'::regprocedure,
    'public.customer_portal_complete_demand_image_cleanup(jsonb)'::regprocedure,
    'public.customer_portal_authorize_demand_image_reads(text,jsonb)'::regprocedure,
    'public.customer_portal_claim_demand_image_discard(text,jsonb)'::regprocedure];
begin
  perform pg_temp.check_image((select not public and file_size_limit=10485760 and
    allowed_mime_types @> array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif']
    from storage.buckets where id='stallrun-demand-images'),'private bucket limits');
  perform pg_temp.check_image(not exists(select from pg_policies where schemaname='storage' and tablename='objects'
    and roles && array['public','anon']::name[]),'no anonymous object policies');
  perform pg_temp.check_image((select relrowsecurity from pg_class where oid=uploads) and exists(select from pg_policies
    where (schemaname,tablename,policyname,cmd)=('private','customer_portal_demand_uploads','deny_clients','ALL')
      and roles @> array['authenticated','anon']::name[] and qual='false' and with_check='false'),'tracking RLS');
  perform pg_temp.check_image(to_regprocedure('public.customer_portal_abort_demand_image_upload(uuid)') is null,
    'single abort signature with optional confirmation');
  foreach who in array array['anon','authenticated','service_role'] loop
    perform pg_temp.check_image(not has_table_privilege(who,uploads,'select,insert,update,delete,truncate,references,trigger')
      and not has_any_column_privilege(who,uploads,'select,insert,update,references'),'tracking ACL '||who);
  end loop;
  for r in select p.*,n.nspname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where p.oid=any(services) or (n.nspname='private' and p.proname in (
      'customer_portal_demand_image_path','customer_portal_demand_image_in_use','customer_portal_task_demand_images',
      'customer_portal_validate_demand_images','customer_portal_demand_object_exists','customer_portal_check_image_list',
      'customer_portal_image_event_status','customer_portal_check_upload_scope','customer_portal_pending_demand_image_cleanup',
      'field_demand_image_allowed'))
  loop
    perform pg_temp.check_image(r.proconfig=array['search_path=""'] and not exists(
      select from aclexplode(coalesce(r.proacl,acldefault('f',r.proowner))) where grantee=0)
      and not has_function_privilege('anon',r.oid,'execute')
      and has_function_privilege('authenticated',r.oid,'execute')=(r.proname='field_demand_image_allowed')
      and has_function_privilege('service_role',r.oid,'execute')=(r.nspname='public')
      and r.prosecdef=(r.nspname='public' or r.proname='field_demand_image_allowed'),r.proname||' ACL');
  end loop;
  -- Invoke the real signatures under each denied role, independently of catalog inspection.
  foreach who in array array['anon','authenticated'] loop
    foreach f in array services loop
      select format('select public.%I(%s)',p.proname,string_agg('null::'||t::regtype::text,',' order by ord))
        into statement from pg_proc p,unnest(p.proargtypes) with ordinality args(t,ord) where p.oid=f group by p.proname;
      execute format('set local role %I',who);
      perform pg_temp.expect_failure(statement,'42501');
      reset role;
    end loop;
  end loop;
end $$;

create function pg_temp.upload(token text, booth uuid default null, task uuid default null) returns text language plpgsql as $$
declare prepared jsonb; finished jsonb;
begin
  prepared:=public.customer_portal_prepare_demand_image_upload(token,case when task is null then 'add' else 'edit' end,
    'image/png',8,task,booth);
  perform pg_temp.check_image(prepared->>'status'='ready' and jsonb_typeof(prepared->'cleanupPaths')='array','ready upload reservation');
  insert into storage.objects(bucket_id,name) values(prepared->>'bucket',prepared->>'storagePath');
  finished:=public.customer_portal_finalize_demand_image_upload(token,(prepared->>'uploadId')::uuid);
  perform pg_temp.check_image(finished->>'storagePath'=prepared->>'storagePath','finalize returns allocated path');
  return finished->>'storagePath';
end $$;

create function pg_temp.item(task uuid, images jsonb) returns jsonb language sql as $$
  select jsonb_build_object('taskId',task,'name','Book','quantity',1,'images',images);
$$;

create function pg_temp.edit_images(token text, task uuid, images jsonb, extra jsonb default '{}') returns jsonb language sql as $$
  select public.customer_portal_edit_task(token,gen_random_uuid(),jsonb_build_object(
    'taskId',task,'expectedVersion',(select version::text from public.booth_tasks where id=task),'demandImages',images)||extra);
$$;

create function pg_temp.reads(token text, paths jsonb) returns jsonb language sql as $$
  select public.customer_portal_authorize_demand_image_reads(token,paths)->'paths';
$$;

create function pg_temp.discard(token text, paths jsonb) returns jsonb language sql as $$
  select public.customer_portal_claim_demand_image_discard(token,paths)->'discardPaths';
$$;

create function pg_temp.block_writes(token text, upload_id uuid, paths jsonb, state text, message text default null)
returns void language plpgsql as $$
begin
  perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',8)',token),state,message);
  perform pg_temp.expect_failure(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',token,upload_id),state,message);
  perform pg_temp.expect_failure(format('select pg_temp.discard(%L,%L)',token,paths),state,message);
end $$;

create function pg_temp.staff_images(team uuid, event_id uuid, booth uuid, task_id uuid, mode text, paths jsonb)
returns void language plpgsql as $$
declare item jsonb;
begin
  select jsonb_build_object('taskId',task_id,'version',row->>'taskVersion') into strict item
    from public.list_demand_tasks(team,event_id) row where row->>'taskId'=task_id::text;
  if mode='manager' then
    perform public.task_booth_edit(team,event_id,gen_random_uuid(),jsonb_build_object('boothId',booth,
      'expectedEventRevision',public.field_snapshot(team,event_id)->>'revision',
      'items',jsonb_build_array(item||jsonb_build_object('productImages',paths))));
  else
    perform public.field_task_location_command(team,event_id,gen_random_uuid(),jsonb_build_object('type',mode,
      'items',jsonb_build_array(item),'productImages',paths));
  end if;
end $$;

create function pg_temp.map_booth(team uuid, event_id uuid, day date) returns uuid language plpgsql as $$
declare venue uuid:=gen_random_uuid(); hall uuid:=gen_random_uuid(); template uuid:=gen_random_uuid(); map_id uuid;
  mapfile jsonb:='{"format":"stallrun.map-template.v1","name":"Image verification","numbering":{"format":"hyphenated","numberWidth":2},
    "cells":[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.1,"height":0.1}}]}';
begin
  insert into public.venues(team_id,id,name) values(team,venue,'Venue');
  insert into public.halls(team_id,id,venue_id,name) values(team,hall,venue,'Hall');
  perform public.set_event_days(team,event_id,array[day,day+1],0);
  perform public.save_map_draft(team,null,template,0,mapfile,jsonb_build_object('venueId',venue,'venueName','Venue','hallId',hall,'hallName','Hall'),null,gen_random_uuid());
  map_id:=(public.apply_activity_map_for_day(team,event_id,hall,template,1,0,gen_random_uuid(),day)->>'published_map_id')::uuid;
  return (select id from public.event_booths where event_map_id=map_id);
end $$;

do $$
declare
  team uuid:=gen_random_uuid(); other_team uuid:=gen_random_uuid(); event1 uuid:=gen_random_uuid(); event2 uuid:=gen_random_uuid();
  owner_id uuid:=gen_random_uuid(); other_owner uuid:=gen_random_uuid(); runner uuid:=gen_random_uuid(); outsider uuid:=gen_random_uuid();
  day1 date:='2099-11-27'; booth uuid; other_booth uuid; link uuid; customer uuid;
  a text; b text; c text; old_token text; foreign_token text; foreign_booth uuid; foreign_task uuid;
  task uuid:=gen_random_uuid(); sibling uuid:=gen_random_uuid(); single_task uuid:=gen_random_uuid();
  first_path text; second_path text; single_path text; draft text; candidate text; staff_path text;
  external_url constant text:='https://example.test/catalog.jpg'; paths jsonb; preserved jsonb; external_before jsonb;
  result jsonb; row_data jsonb; cmd jsonb; edit_result jsonb; pending_id uuid; lock_state text; mode text; bad jsonb;
  quota_token text; quota_link uuid; quota_path text; quota_id uuid; n integer; role_id uuid;
begin
  insert into auth.users(id) values(owner_id),(other_owner),(runner),(outsider);
  insert into public.teams(id,name,created_by) values(team,'Image team',owner_id),(other_team,'Other image team',other_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (team,owner_id,'owner','Owner','member'),(team,runner,'member','Day participant','event_guest'),
    (other_team,other_owner,'owner','Other owner','member');
  insert into public.events(team_id,id,name) values(team,event1,'Image event'),(other_team,event2,'Other image event');
  perform pg_temp.actor(other_owner);
  other_booth:=pg_temp.map_booth(other_team,event2,day1);
  c:=public.create_customer_portal_link(other_team,event2,gen_random_uuid(),null,'Customer C','editable')->>'token';
  perform pg_temp.actor(owner_id);
  booth:=pg_temp.map_booth(team,event1,day1);
  insert into private.event_day_members(team_id,event_id,user_id,day) values(team,event1,runner,day1+1);
  result:=public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Customer A','editable');
  a:=result->>'token'; link:=(result#>>'{link,linkId}')::uuid; customer:=(result#>>'{link,customerId}')::uuid;
  b:=public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Customer B','editable')->>'token';

  set local role service_role;
  result:=public.customer_portal_prepare_demand_image_upload(a,'add','image/png',8,null,booth);
  reset role;
  insert into storage.objects(bucket_id,name) values(result->>'bucket',result->>'storagePath');
  set local role service_role;
  first_path:=public.customer_portal_finalize_demand_image_upload(a,(result->>'uploadId')::uuid)->>'storagePath';
  reset role;
  second_path:=pg_temp.upload(a);
  single_path:=pg_temp.upload(a,booth);
  draft:=pg_temp.upload(a);
  paths:=jsonb_build_array(second_path,first_path);
  perform pg_temp.check_image(pg_temp.reads(a,paths||paths)=paths,'ordered deduplicated draft reads');
  set local role anon;
  perform pg_temp.actor(null);
  perform pg_temp.check_image((select count(*)=0 from storage.objects where bucket_id='stallrun-demand-images'),'anon sees no objects');
  perform pg_temp.expect_failure(format('insert into storage.objects(bucket_id,name) values(''stallrun-demand-images'',%L)',draft||'.png'),'42501');
  perform pg_temp.expect_failure('select storage_path from private.customer_portal_demand_uploads','42501');
  perform public.customer_portal_add_demand(a,gen_random_uuid(),jsonb_build_object('boothId',booth,
    'items',jsonb_build_array(pg_temp.item(task,paths),pg_temp.item(sibling,paths))));
  perform public.customer_portal_add_demand(a,gen_random_uuid(),jsonb_build_object('boothId',booth,
    'items',jsonb_build_array(pg_temp.item(single_task,jsonb_build_array(single_path)))));
  result:=public.customer_portal_snapshot(a);
  perform pg_temp.check_image((select count(*)=3 and bool_and(i->'externalImages'='[]'::jsonb and
    i->'demandImages'=case when i->>'taskId'=single_task::text then jsonb_build_array(single_path) else paths end)
    from jsonb_array_elements(result->'tasks') i),'single and shared multi-item snapshots');
  reset role;
  staff_path:=concat_ws('/',team,event1,task,owner_id||'-'||gen_random_uuid()||'.png');
  preserved:=jsonb_build_array(staff_path,external_url);
  update public.booth_tasks set field_product_images=preserved||paths where id=task;
  select i->'externalImages' into strict external_before from jsonb_array_elements(public.customer_portal_snapshot(a)->'tasks') i where i->>'taskId'=task::text;
  perform pg_temp.check_image(external_before=jsonb_build_array(jsonb_build_object('url',external_url,'source','request')),'existing external product URL');
  edit_result:=pg_temp.edit_images(a,task,jsonb_build_array(first_path,second_path,draft),'{"priority":"high"}');
  perform pg_temp.check_image((select field_product_images=preserved||jsonb_build_array(first_path,second_path,draft)
    from public.booth_tasks where id=task),'ordered staff and customer images after edit');
  perform pg_temp.check_image((select field_product_images=paths from public.booth_tasks where id=sibling),'sibling images unchanged');
  select changes into strict result from public.event_changes where (team_id,event_id,revision)=(team,event1,(edit_result->>'revision')::bigint);
  perform pg_temp.check_image(exists(select from jsonb_array_elements(result) i where i->>'entityId'=task::text and i->>'afterImageCount'='5')
    and exists(select from jsonb_array_elements(result) i where i->>'entityId'=sibling::text and not (i ? 'afterImageCount')),'target-only image audit');
  set local role authenticated;
  perform pg_temp.actor(owner_id);
  result:=public.list_field_task_activity(team,event1,day1,'images',null,100);
  perform pg_temp.check_image(exists(select from jsonb_array_elements(result->'entries') e where e->>'revision'=edit_result->>'revision'
    and e->'tasks' @> jsonb_build_array(jsonb_build_object('taskId',task,'imageCount',5)) and e->>'taskCount'='1'),'staff image activity');
  perform pg_temp.check_image(exists(select from public.list_demand_tasks(team,event1) i where i->>'taskId'=task::text
    and i->'productImages' @> jsonb_build_array(jsonb_build_object('path',draft))),'management product projection');
  reset role;
  perform pg_temp.edit_images(a,task,jsonb_build_array(first_path));
  select i into strict row_data from jsonb_array_elements(public.customer_portal_snapshot(a)->'tasks') i where i->>'taskId'=task::text;
  perform pg_temp.check_image(row_data->'externalImages'=external_before and row_data->'demandImages'=jsonb_build_array(first_path)
    and (select field_product_images=preserved||jsonb_build_array(first_path) from public.booth_tasks where id=task),'remove retains other sources');

  foreach bad in array array['null'::jsonb,'{}','[3]','["invalid"]',paths||paths,(select jsonb_agg(gen_random_uuid()) from generate_series(1,7))] loop
    cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(pg_temp.item(gen_random_uuid(),bad)));
    perform pg_temp.expect_failure(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',a,cmd),'22023');
    perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',a,task,bad),'22023');
  end loop;
  update public.booth_tasks set field_product_images=(select jsonb_agg('https://example.test/'||i) from generate_series(1,10) i) where id=task;
  perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',a,task,paths),'22023','Up to ten product images are allowed per task.');
  perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''edit'',''image/png'',1,%L)',a,task),
    '23514','This task already has the maximum number of product images.');
  update public.booth_tasks set field_product_images=preserved||paths where id=task;

  -- Check the six-image boundary with seven valid, finalized objects.
  begin
    select jsonb_agg(pg_temp.upload(a,null,task)) into result from generate_series(1,7);
    perform pg_temp.edit_images(a,task,result-6);
    perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',a,task,result),'22023');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;

  -- Reassign a single-item demand through the staff editor. The previous customer's
  -- image still belongs to the task for staff viewing and for the column limit.
  begin
    perform pg_temp.actor(owner_id);
    perform public.task_booth_edit(team,event1,gen_random_uuid(),jsonb_build_object('boothId',booth,
      'expectedEventRevision',public.field_snapshot(team,event1)->>'revision',
      'items',jsonb_build_array(jsonb_build_object('taskId',single_task,'customerName','Customer B',
        'version',(select version::text from public.booth_tasks where id=single_task)))));
    select i into strict row_data from jsonb_array_elements(public.customer_portal_snapshot(b)->'tasks') i
      where i->>'taskId'=single_task::text;
    perform pg_temp.check_image(row_data->'demandImages'='[]' and row_data->'externalImages'='[]'
      and pg_temp.reads(b,jsonb_build_array(single_path))='[]','reassigned task hides previous customer image');
    candidate:=pg_temp.upload(b,null,single_task);
    perform pg_temp.edit_images(b,single_task,jsonb_build_array(candidate));
    perform pg_temp.check_image((select field_product_images=jsonb_build_array(single_path,candidate)
      from public.booth_tasks where id=single_task),'reassignment preserves hidden image on edit');
    perform pg_temp.check_image(pg_temp.reads(b,jsonb_build_array(single_path,candidate))=jsonb_build_array(candidate)
      and private.field_demand_image_allowed(single_path,false),'only staff retain access to the previous customer image through this task');
    update public.booth_tasks set field_product_images=jsonb_build_array(single_path) ||
      (select jsonb_agg('https://example.test/'||i order by i) from generate_series(1,9) i) where id=single_task;
    perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''edit'',''image/png'',1,%L)',b,single_task),
      '23514','This task already has the maximum number of product images.');
    perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',b,single_task,jsonb_build_array(candidate)),
      '22023','Up to ten product images are allowed per task.');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;

  -- Each outsider has a valid booth and an independently editable task as a positive control.
  foreach foreign_token in array array[b,c] loop
    foreign_booth:=case when foreign_token=b then booth else other_booth end;
    foreign_task:=gen_random_uuid();
    perform public.customer_portal_add_demand(foreign_token,gen_random_uuid(),jsonb_build_object('boothId',foreign_booth,
      'items',jsonb_build_array(pg_temp.item(foreign_task,'[]'))));
    foreach candidate in array array[first_path,draft] loop
      perform pg_temp.check_image(pg_temp.reads(foreign_token,jsonb_build_array(candidate))='[]','foreign read');
      perform pg_temp.check_image(pg_temp.discard(foreign_token,jsonb_build_array(candidate))='[]','foreign discard');
      cmd:=jsonb_build_object('boothId',foreign_booth,'items',jsonb_build_array(pg_temp.item(gen_random_uuid(),jsonb_build_array(candidate))));
      perform pg_temp.expect_failure(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',foreign_token,cmd),'23503');
      perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',foreign_token,foreign_task,jsonb_build_array(candidate)),'23503');
      select id into strict pending_id from private.customer_portal_demand_uploads where storage_path=candidate;
      perform pg_temp.expect_failure(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',foreign_token,pending_id),'42501');
    end loop;
    perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',foreign_token,task,paths),'42501');
  end loop;

  set local role authenticated;
  foreach role_id in array array[runner,other_owner,outsider,owner_id] loop
    perform pg_temp.actor(role_id);
    perform pg_temp.check_image(private.field_demand_image_allowed(single_path,false)=(role_id=owner_id)
      and not private.field_demand_image_allowed(single_path,true),'staff day and team scope');
  end loop;
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values(team,event1,runner,day1);
  set local role authenticated;
  perform pg_temp.actor(runner);
  perform pg_temp.check_image(private.field_demand_image_allowed(single_path,false)
    and not private.field_demand_image_allowed(single_path,true)
    and exists(select from storage.objects where bucket_id='stallrun-demand-images' and name=single_path),'same-day participant Storage read');
  reset role;
  perform pg_temp.actor(owner_id);
  update public.booth_tasks set archived_at=now() where id=single_task;
  perform pg_temp.check_image(not private.field_demand_image_allowed(single_path,false),'archived task staff read');
  perform pg_temp.check_image(pg_temp.discard(a,jsonb_build_array(single_path))='[]','archived product reference protected');
  update public.booth_tasks set archived_at=null where id=single_task;
  foreach mode in array array['manager','images','edit'] loop
    perform pg_temp.edit_images(a,task,paths);
    set local role authenticated;
    foreach candidate in array array[single_path,draft] loop
      perform pg_temp.expect_failure(format('select pg_temp.staff_images(%L,%L,%L,%L,%L,%L)',
        team,event1,booth,task,mode,jsonb_build_array(candidate)),case when mode='manager' then '23503' else '42501' end);
    end loop;
    perform pg_temp.staff_images(team,event1,booth,task,mode,preserved||jsonb_build_array(first_path));
    reset role;
    perform pg_temp.check_image((select field_product_images=preserved||jsonb_build_array(first_path)
      from public.booth_tasks where id=task),'staff retain and remove via '||mode);
  end loop;

  candidate:=pg_temp.upload(a);
  update public.booth_tasks set field_order_note_images=jsonb_build_array(candidate),field_request_images=jsonb_build_array(draft) where id=single_task;
  perform pg_temp.check_image(pg_temp.discard(a,jsonb_build_array(candidate,draft,first_path))='[]','all three reference columns protected');
  perform public.customer_portal_abort_demand_image_upload((select id from private.customer_portal_demand_uploads where storage_path=candidate));
  perform pg_temp.check_image((select deleted_at is null from private.customer_portal_demand_uploads where storage_path=candidate),'in-use abort protected');
  update public.booth_tasks set field_order_note_images='[]',field_request_images=null where id=single_task;
  perform pg_temp.check_image(pg_temp.discard(a,jsonb_build_array(candidate,candidate))=jsonb_build_array(candidate)
    and (select count(*)=1 from storage.objects where name=candidate),'discard claim before storage removal');
  perform pg_temp.check_image(pg_temp.reads(a,jsonb_build_array(candidate))='[]' and pg_temp.discard(a,jsonb_build_array(candidate))='[]','claimed draft unavailable');
  cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(pg_temp.item(gen_random_uuid(),jsonb_build_array(candidate))));
  perform pg_temp.expect_failure(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',a,cmd),'23503');
  perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',a,task,jsonb_build_array(candidate)),'23503');

  -- A missing, archived, or tombstoned Storage object is never a usable new attachment.
  foreach mode in array array['archived','tombstone'] loop
    begin
      update storage.objects set archived_at=case when mode='archived' then now() end,is_delete_marker=mode='tombstone'
        where bucket_id='stallrun-demand-images' and name=draft;
      perform pg_temp.check_image(pg_temp.reads(a,jsonb_build_array(draft))='[]','unavailable Storage object');
      perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',a,task,jsonb_build_array(draft)),'23503');
      raise sqlstate 'ZX001';
    exception when sqlstate 'ZX001' then null; end;
  end loop;
  foreach bad in array array['null'::jsonb,'{}','[1]'] loop
    perform pg_temp.expect_failure(format('select pg_temp.reads(%L,%L)',a,bad),'22023');
    perform pg_temp.expect_failure(format('select pg_temp.discard(%L,%L)',a,bad),'22023');
    perform pg_temp.expect_failure(format('select public.customer_portal_complete_demand_image_cleanup(%L)',bad),'22023');
  end loop;
  select jsonb_agg(draft) into bad from generate_series(1,51);
  perform pg_temp.expect_failure(format('select pg_temp.reads(%L,%L)',a,bad),'22023');
  select jsonb_agg(draft) into bad from generate_series(1,21);
  perform pg_temp.expect_failure(format('select pg_temp.discard(%L,%L)',a,bad),'22023');
  perform pg_temp.expect_failure(format('select public.customer_portal_complete_demand_image_cleanup(%L)',bad),'22023');

  -- Prepare before every state transition so finalize has a real reservation to recheck.
  result:=public.customer_portal_prepare_demand_image_upload(a,'edit','image/jpeg',1,task);
  pending_id:=(result->>'uploadId')::uuid;
  perform pg_temp.expect_failure(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',a,pending_id),'23503');
  perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',a,task,jsonb_build_array(result->>'storagePath')),'23503');
  insert into storage.objects(bucket_id,name) values(result->>'bucket',result->>'storagePath');
  foreach lock_state in array array['task_done','purchase_recorded','provisional_marked','day_frozen'] loop
    begin
      case lock_state
        when 'task_done' then update public.booth_tasks set execution_status='done',assigned_to=owner_id where id=task;
        when 'purchase_recorded' then update public.booth_tasks set result_status='unavailable' where id=task;
        when 'provisional_marked' then update public.booth_tasks set provisional_result='partial' where id=task;
        else insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
          values(team,event1,day1,1,'freeze',owner_id,'Owner','Image event','[]','[]',0);
      end case;
      perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''edit'',''image/jpeg'',1,%L)',a,task),
        '23514','This task is locked.');
      perform pg_temp.expect_failure(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',a,pending_id),'23514','This task is locked.');
      raise sqlstate 'ZX001'; -- Roll back just this fixture transition.
    exception when sqlstate 'ZX001' then null; end;
  end loop;
  perform public.customer_portal_abort_demand_image_upload(pending_id);
  result:=public.customer_portal_prepare_demand_image_upload(a,'add','image/png',1,null,booth);
  pending_id:=(result->>'uploadId')::uuid;
  insert into storage.objects(bucket_id,name) values(result->>'bucket',result->>'storagePath');
  begin
    insert into private.field_settlement_versions(team_id,event_id,day,version,kind,created_by,created_by_name,event_name,lines,adjustments,actual_minor)
      values(team,event1,day1,1,'freeze',owner_id,'Owner','Image event','[]','[]',0);
    perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',1,null,%L)',a,booth),
      '23514','This activity day no longer accepts requests.');
    perform pg_temp.expect_failure(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',a,pending_id),
      '23514','This activity day no longer accepts requests.');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',1,null,%L)',a,other_booth),'40001');
  update private.customer_portal_links set field_policy_override=private.customer_portal_default_field_policy()||'{"allowAdd":false}' where id=link;
  perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',1)',a),'23514','Adding new demands is disabled for this share link.');
  perform pg_temp.expect_failure(format('select public.customer_portal_finalize_demand_image_upload(%L,%L)',a,pending_id),'23514','Adding new demands is disabled for this share link.');
  update private.customer_portal_links set field_policy_override=null,access_mode='read_only' where id=link;
  perform pg_temp.block_writes(a,pending_id,paths,'42501','This share link is read-only.');
  perform pg_temp.check_image(pg_temp.reads(a,jsonb_build_array(draft,first_path))=jsonb_build_array(first_path),'read-only saved images only');
  update private.customer_portal_links set access_mode='editable',expires_at=clock_timestamp()-interval '1 second' where id=link;
  perform pg_temp.block_writes(a,pending_id,paths,'42501');
  perform pg_temp.expect_failure(format('select pg_temp.reads(%L,%L)',a,paths),'42501');
  update private.customer_portal_links set expires_at=null where id=link;

  foreach lock_state in array array['closed','archived','finalized'] loop
    begin
      if lock_state='finalized' then
        -- Reproduce a legacy event-wide settlement through its normal financial guards.
        insert into public.purchase_records(team_id,event_id,task_id,source_request_id,quantity,unit_price_minor,result_status,recorded_by)
          select team,event1,t.id,t.source_request_id,1,100,'purchased',owner_id from public.booth_tasks t
          where (t.team_id,t.event_id)=(team,event1);
        alter table public.settlement_versions disable trigger field_legacy_settlement_creation_guard;
        perform public.field_command(team,event1,gen_random_uuid(),jsonb_build_object('type','finalize',
          'expectedRevision',public.field_settlement_report(team,event1)->>'revision'));
        alter table public.settlement_versions enable trigger field_legacy_settlement_creation_guard;
      else
        update public.events set status=lock_state where id=event1;
      end if;
      perform pg_temp.block_writes(a,pending_id,paths,'23514');
      perform pg_temp.check_image(pg_temp.reads(a,jsonb_build_array(draft,first_path))=jsonb_build_array(first_path),lock_state||' saved reads only');
      raise sqlstate 'ZX001';
    exception when sqlstate 'ZX001' then null; end;
  end loop;
  old_token:=a;
  result:=public.create_customer_portal_link(team,event1,gen_random_uuid(),customer,null,'editable',null,true,link,
    (select revision from private.customer_portal_links where id=link));
  a:=result->>'token';
  perform pg_temp.block_writes(old_token,pending_id,paths,'42501');
  perform pg_temp.expect_failure(format('select pg_temp.reads(%L,%L)',old_token,paths),'42501');
  perform pg_temp.check_image(pg_temp.reads(a,jsonb_build_array(draft,first_path))=jsonb_build_array(first_path),'rotation read');
  perform pg_temp.check_image(exists(select from jsonb_array_elements(public.customer_portal_snapshot(a)->'tasks') i
    where i->>'taskId'=task::text and i->'demandImages'=jsonb_build_array(first_path)),'rotation snapshot');
  candidate:=pg_temp.upload(a,null,task);
  perform pg_temp.edit_images(a,task,jsonb_build_array(candidate,first_path));
  perform pg_temp.expect_failure(format('select pg_temp.edit_images(%L,%L,%L)',a,task,jsonb_build_array(draft)),'23503');
  cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(pg_temp.item(gen_random_uuid(),jsonb_build_array(draft))));
  perform pg_temp.expect_failure(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',a,cmd),'23503');

  -- Rotation preserves ownership of detached files, but still checks references and tenant scope.
  perform pg_temp.edit_images(a,single_task,'[]');
  declare
    same_event_foreign text:=pg_temp.upload(b);
    other_event_foreign text:=pg_temp.upload(c);
  begin
    perform pg_temp.check_image(pg_temp.discard(a,jsonb_build_array(first_path,same_event_foreign,single_path,other_event_foreign))
      =jsonb_build_array(single_path),'rotated link claims only its detached predecessor image');
    perform pg_temp.check_image((select deleted_at is not null from private.customer_portal_demand_uploads where storage_path=single_path)
      and (select count(*)=3 from private.customer_portal_demand_uploads where deleted_at is null and
        storage_path in (first_path,same_event_foreign,other_event_foreign)),'in-use and foreign uploads survive rotated discard');
  end;

  -- Exercise each threshold with a fresh link.
  result:=public.create_customer_portal_link(team,event1,gen_random_uuid(),null,'Quota customer','editable');
  quota_token:=result->>'token'; quota_link:=(result#>>'{link,linkId}')::uuid;
  declare saved text; stale text; preparation jsonb;
  begin
    saved:=pg_temp.upload(quota_token);
    perform public.customer_portal_add_demand(quota_token,gen_random_uuid(),jsonb_build_object('boothId',booth,
      'items',jsonb_build_array(pg_temp.item(gen_random_uuid(),jsonb_build_array(saved)))));
    stale:=pg_temp.upload(quota_token);
    for n in 2..20 loop perform pg_temp.upload(quota_token); end loop;
    perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',1)',quota_token),
      '23514','Portal demand image draft quota exceeded.');
    update private.customer_portal_demand_uploads set created_at=now()-interval '26 hours', uploaded_at=now()-interval '25 hours'
      where storage_path in (saved,stale);
    preparation:=public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/png',1);
    perform pg_temp.check_image(preparation=jsonb_build_object('status','cleanup_required','cleanupPaths',jsonb_build_array(stale))
      and (select deleted_at is not null and storage_deleted_at is null from private.customer_portal_demand_uploads where storage_path=stale)
      and pg_temp.reads(quota_token,jsonb_build_array(stale,saved))=jsonb_build_array(saved),'stale draft access revoked before quota release');
    cmd:=jsonb_build_object('boothId',booth,'items',jsonb_build_array(pg_temp.item(gen_random_uuid(),jsonb_build_array(stale))));
    perform pg_temp.expect_failure(format('select public.customer_portal_add_demand(%L,gen_random_uuid(),%L)',quota_token,cmd),'23503');
    perform pg_temp.check_image(public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/png',1)=preparation,
      'pending stale draft still occupies the last slot');
    -- Even a previously claimed path is protected if a historical task references it.
    update public.booth_tasks set field_order_note_images=jsonb_build_array(stale) where id=single_task;
    perform pg_temp.check_image(public.customer_portal_complete_demand_image_cleanup(jsonb_build_array(saved,stale))=0,
      'cleanup ignores live and referenced paths');
    update public.booth_tasks set field_order_note_images='[]' where id=single_task;
    set local role service_role;
    perform pg_temp.check_image(public.customer_portal_complete_demand_image_cleanup(jsonb_build_array(stale,stale,saved))=1,
      'Storage acknowledgement counts only a distinct claimed path');
    reset role;
    perform pg_temp.check_image((select storage_deleted_at is not null from private.customer_portal_demand_uploads where storage_path=stale)
      and (select deleted_at is null and storage_deleted_at is null from private.customer_portal_demand_uploads where storage_path=saved)
      and public.customer_portal_complete_demand_image_cleanup(jsonb_build_array(stale))=0,'idempotent Storage acknowledgement');
    preparation:=public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/png',1);
    perform pg_temp.check_image(preparation->>'status'='ready' and preparation->>'uploadId' is not null
      and preparation->'cleanupPaths'='[]','acknowledged stale draft releases one slot');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  -- A predecessor's cleanup can ride along on a ready reservation. It cannot
  -- unblock a full current link, or displace its own pending work from a batch.
  declare predecessor text; rotated_token text; current_paths jsonb:='[]'; reservation jsonb;
  begin
    predecessor:=pg_temp.upload(quota_token);
    update private.customer_portal_demand_uploads set created_at=now()-interval '26 hours',uploaded_at=now()-interval '25 hours'
      where storage_path=predecessor;
    rotated_token:=public.create_customer_portal_link(team,event1,gen_random_uuid(),
      (select customer_id from private.customer_portal_links where id=quota_link),null,'editable',null,true,quota_link,
      (select revision from private.customer_portal_links where id=quota_link))->>'token';
    for n in 1..20 loop
      reservation:=public.customer_portal_prepare_demand_image_upload(rotated_token,'add','image/png',1);
      perform pg_temp.check_image(reservation->>'status'='ready' and reservation->'cleanupPaths'=jsonb_build_array(predecessor),
        'ready with stale predecessor cleanup');
      current_paths:=current_paths||jsonb_build_array(reservation->>'storagePath');
    end loop;
    perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',1)',rotated_token),
      '23514','Portal demand image draft quota exceeded.');
    result:=public.customer_portal_claim_demand_image_discard(rotated_token,current_paths);
    perform pg_temp.check_image(result=jsonb_build_object('discardPaths',current_paths,'cleanupPaths',current_paths),
      'twenty new claims fill the cleanup batch');
    reservation:=public.customer_portal_prepare_demand_image_upload(rotated_token,'add','image/png',1);
    perform pg_temp.check_image(reservation->>'status'='cleanup_required' and jsonb_array_length(reservation->'cleanupPaths')=20
      and reservation->'cleanupPaths' @> current_paths,'current link takes priority over older pending work');
    raise sqlstate 'ZX001';
  exception when sqlstate 'ZX001' then null; end;
  foreach candidate in array array['image/svg+xml','image/heic','image/heif','application/pdf','','text/html'] loop
    perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',%L,8)',quota_token,candidate),'22023');
  end loop;
  foreach n in array array[0,8388609] loop
    perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',%s)',quota_token,n),'22023');
  end loop;
  foreach n in array array[1,8388608] loop
    result:=public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/webp',n);
    perform public.customer_portal_abort_demand_image_upload((result->>'uploadId')::uuid,true);
    perform pg_temp.check_image((select deleted_at is not null and storage_deleted_at is not null
      from private.customer_portal_demand_uploads where id=(result->>'uploadId')::uuid),'confirmed abort releases quota immediately');
  end loop;
  for n in 1..20 loop
    result:=public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/gif',1);
  end loop;
  perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',1)',quota_token),
    '23514','Portal demand image draft quota exceeded.');
  candidate:=result->>'storagePath';
  perform public.customer_portal_abort_demand_image_upload((result->>'uploadId')::uuid,false);
  perform pg_temp.check_image((select deleted_at is not null and storage_deleted_at is null
    from private.customer_portal_demand_uploads where storage_path=candidate),'unconfirmed abort stays pending');
  result:=public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/png',1);
  perform pg_temp.check_image(result=jsonb_build_object('status','cleanup_required','cleanupPaths',jsonb_build_array(candidate)),
    'unconfirmed abort still consumes draft quota');
  result:=public.customer_portal_claim_demand_image_discard(quota_token,jsonb_build_array(candidate));
  perform pg_temp.check_image(result=jsonb_build_object('discardPaths','[]'::jsonb,'cleanupPaths',jsonb_build_array(candidate)),
    'discard retries pending removal without reporting a new claim');
  perform public.customer_portal_complete_demand_image_cleanup(result->'cleanupPaths');
  quota_path:=pg_temp.upload(quota_token);
  result:=public.customer_portal_claim_demand_image_discard(quota_token,jsonb_build_array(quota_path));
  perform pg_temp.check_image(result=jsonb_build_object('discardPaths',jsonb_build_array(quota_path),'cleanupPaths',jsonb_build_array(quota_path)),
    'discard returns new claim for removal');
  result:=public.customer_portal_claim_demand_image_discard(quota_token,'[]');
  perform pg_temp.check_image(result=jsonb_build_object('discardPaths','[]'::jsonb,'cleanupPaths',jsonb_build_array(quota_path)),
    'failed Storage removal is retried on an empty discard');
  perform public.customer_portal_complete_demand_image_cleanup(result->'cleanupPaths');
  for quota_id in select id from private.customer_portal_demand_uploads where link_id=quota_link and deleted_at is null loop
    perform public.customer_portal_abort_demand_image_upload(quota_id,true);
  end loop;
  for n in 2..59 loop
    quota_path:=pg_temp.upload(quota_token);
    result:=public.customer_portal_claim_demand_image_discard(quota_token,jsonb_build_array(quota_path));
    perform public.customer_portal_complete_demand_image_cleanup(result->'cleanupPaths');
  end loop;
  result:=public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/png',1);
  candidate:=result->>'storagePath';
  perform public.customer_portal_abort_demand_image_upload((result->>'uploadId')::uuid,false);
  perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',1)',quota_token),
    '23514','Portal demand image hourly upload quota exceeded.');
  perform public.customer_portal_complete_demand_image_cleanup(jsonb_build_array(candidate));
  quota_path:=pg_temp.upload(quota_token);
  result:=public.customer_portal_claim_demand_image_discard(quota_token,jsonb_build_array(quota_path));
  perform public.customer_portal_complete_demand_image_cleanup(result->'cleanupPaths');
  perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',1)',quota_token),
    '23514','Portal demand image hourly upload quota exceeded.');
  update private.customer_portal_demand_uploads set created_at=now()-interval '2 hours' where link_id=quota_link;
  for n in 1..200 loop
    result:=public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/png',1);
    update private.customer_portal_demand_uploads set created_at=now()-interval '2 hours' where id=(result->>'uploadId')::uuid;
  end loop;
  perform pg_temp.expect_failure(format('select public.customer_portal_prepare_demand_image_upload(%L,''add'',''image/png'',1)',quota_token),
    '23514','Portal demand image total quota exceeded.');
  candidate:=result->>'storagePath';
  perform public.customer_portal_abort_demand_image_upload((result->>'uploadId')::uuid,false);
  result:=public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/png',1);
  perform pg_temp.check_image(result=jsonb_build_object('status','cleanup_required','cleanupPaths',jsonb_build_array(candidate)),
    'total quota remains full until Storage confirms removal');
  perform public.customer_portal_complete_demand_image_cleanup(result->'cleanupPaths');
  perform pg_temp.check_image(public.customer_portal_prepare_demand_image_upload(quota_token,'add','image/png',1)->>'status'='ready',
    'confirmed removal releases a total quota slot');
end $$;

select 'customer portal demand images verified' as verification;
rollback;
