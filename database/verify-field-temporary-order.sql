-- Rollback-only field order fixture using normal operator, storage and SQL entry points.
begin;
create function pg_temp.task_entry_test_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid();
  v_day_guest uuid:=gen_random_uuid();
  v_other_guest uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid();
  v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid();
  v_hall uuid:=gen_random_uuid();
  v_empty_hall uuid:=gen_random_uuid();
  v_template uuid:=gen_random_uuid();
  v_map uuid;
  v_other_map uuid;
  v_booth uuid;
  v_other_booth uuid;
  v_item uuid:=gen_random_uuid();
  v_day date:=date '2099-12-02';
  v_other_day date:=v_day+1;
  v_location jsonb:=jsonb_build_object('venueId',v_venue,'venueName','Tokyo','hallId',v_hall,'hallName','East');
  v_file constant jsonb:='{"format":"stallrun.map-template.v1","name":"Entry fixture","numbering":{"format":"hyphenated","numberWidth":2},"cells":[{"id":"single","prefix":"F","number":8,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}}]}';
  v_op uuid:=gen_random_uuid(); v_bad_op uuid:=gen_random_uuid();
  v_photo text; v_bad text; v_note text; v_command jsonb; v_receipt jsonb; v_task jsonb; v_old uuid;
begin
  insert into auth.users(id) values(v_owner),(v_day_guest),(v_other_guest);
  insert into public.teams(id,name,created_by) values(v_team,'Task entry verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),
    (v_team,v_day_guest,'member','Day guest','event_guest'),
    (v_team,v_other_guest,'member','Other day guest','event_guest');
  insert into public.events(id,team_id,name) values(v_event,v_team,'Task entry fixture');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Tokyo');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East'),(v_empty_hall,v_team,v_venue,'North');
  set local role authenticated;
  perform pg_temp.task_entry_test_actor(v_owner);
  perform public.set_event_days(v_team,v_event,array[v_day,v_other_day],0);
  perform public.attach_event_map_hall_for_day(v_team,v_event,v_empty_hall,gen_random_uuid(),v_day);
  perform public.save_map_draft(v_team,null,v_template,0,v_file,v_location,null,gen_random_uuid());
  v_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_day)->>'published_map_id')::uuid;
  v_other_map:=(public.apply_activity_map_for_day(v_team,v_event,v_hall,v_template,1,0,gen_random_uuid(),v_other_day)->>'published_map_id')::uuid;
  select id into strict v_booth from public.event_booths where event_map_id=v_map;
  select id into strict v_other_booth from public.event_booths where event_map_id=v_other_map;
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_day_guest,v_day),(v_team,v_event,v_other_guest,v_other_day);


  v_photo:=concat_ws('/',v_team,v_event,v_booth,'field',v_item,v_day_guest||'-'||gen_random_uuid()||'.png');
  v_bad:=concat_ws('/',v_team,v_event,v_other_booth,'field',v_item,v_day_guest||'-'||gen_random_uuid()||'.png');
  v_note:=replace(v_photo,'/field/'||v_item::text||'/','/field/note/');
  set local role authenticated;
  perform pg_temp.task_entry_test_actor(v_day_guest);
  begin insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_bad,v_day_guest::text);
    raise exception 'Runner staged a product on an inaccessible day.'; exception when insufficient_privilege then null; end;
  begin insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_note,v_day_guest::text);
    raise exception 'Runner staged a booth catalog image.'; exception when insufficient_privilege then null; end;
  v_command:=jsonb_build_object('type','add','boothId',v_booth,'temporaryTaskId',v_item,'itemName','Snack','quantity',2,
    'unitPriceMinor',450,'referenceUnitPriceMinor',300,'customerName','Runner','note','For pickup','productImages',jsonb_build_array(v_photo));
  begin perform public.field_command(v_team,v_event,v_bad_op,v_command);
    raise exception 'An order with a missing image was committed.'; exception when foreign_key_violation then null; end;
  reset role;
  if exists(select 1 from public.source_requests where team_id=v_team and external_request_id=v_bad_op::text)
    or exists(select 1 from public.operation_receipts where team_id=v_team and op_id=v_bad_op) then
    raise exception 'A failed image save left a partial order.'; end if;
  set local role authenticated;
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_photo,v_day_guest::text);
  if exists(select 1 from storage.objects where name=v_photo) then raise exception 'Unsubmitted attachment was publicly readable.'; end if;
  v_receipt:=public.field_command(v_team,v_event,v_op,v_command);
  if v_receipt->>'taskId' is distinct from v_item::text or public.field_command(v_team,v_event,v_op,v_command) is distinct from v_receipt
    or not exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_photo) then
    raise exception 'Image order did not persist or replay through the original field command.'; end if;
  select t into strict v_task from public.list_demand_tasks(v_team,v_event,null) t where t->>'taskId'=v_item::text;
  if (v_task->>'referenceUnitPriceMinor',v_task->>'maxUnitPriceMinor',v_task->>'quantityRequested',v_task->>'note')
    is distinct from ('300','450','2','For pickup') or v_task#>>'{productImages,0,path}' is distinct from v_photo
    or jsonb_array_length(v_task->'catalogImages')<>0 then raise exception 'Incorrect product image, price, cap or note projection.'; end if;
  v_old:=(public.field_command(v_team,v_event,gen_random_uuid(),v_command-array['temporaryTaskId','productImages','referenceUnitPriceMinor'])->>'taskId')::uuid;
  if v_old is null or v_old=v_item then raise exception 'Legacy order without an image changed.'; end if;
  perform pg_temp.task_entry_test_actor(v_other_guest);
  if exists(select 1 from storage.objects where bucket_id='stallrun-demand-images' and name=v_photo) then raise exception 'Another activity day disclosed an image.'; end if;
  reset role;
end $$;
select 'Temporary field orders preserve independent reference and maximum prices, atomically attach product photos, replay and isolate days.' as verification;
rollback;
