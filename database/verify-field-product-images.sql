-- Verify atomic product gallery edits, source row ownership and booth/day scoping.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.product_image_actor(p_actor uuid) returns void
language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub',p_actor::text,true);
  perform set_config('request.jwt.claims',jsonb_build_object('sub',p_actor,'role','authenticated','is_anonymous',false)::text,true);
end $$;

do $$
declare
  v_owner uuid:=gen_random_uuid(); v_writer uuid:=gen_random_uuid();
  v_reader uuid:=gen_random_uuid(); v_other_day uuid:=gen_random_uuid();
  v_team uuid:=gen_random_uuid(); v_event uuid:=gen_random_uuid();
  v_venue uuid:=gen_random_uuid(); v_hall uuid:=gen_random_uuid();
  v_day1 date:='2026-12-20'; v_day2 date:='2026-12-22';
  v_template uuid:=gen_random_uuid(); v_version uuid:=gen_random_uuid();
  v_map1 uuid:=gen_random_uuid(); v_map2 uuid:=gen_random_uuid(); v_booth1 uuid:=gen_random_uuid(); v_booth2 uuid:=gen_random_uuid();
  v_next_booth uuid:=gen_random_uuid(); v_next_task uuid; v_task1 uuid; v_task2 uuid;
  v_sibling uuid;
  v_cells constant jsonb:='[{"id":"one","prefix":"A","number":1,"split":"single","geometry":{"x":0.1,"y":0.1,"width":0.2,"height":0.2}},{"id":"two","prefix":"A","number":2,"split":"single","geometry":{"x":0.4,"y":0.4,"width":0.2,"height":0.2}}]';
  v_new_image text; v_versions jsonb; v_changes jsonb; v_product jsonb; v_operation uuid:=gen_random_uuid(); v_changed jsonb;
  v_other_product uuid;
  v_rules constant jsonb:='{"format":"hyphenated","numberWidth":2}';
  v_add constant jsonb:='{"type":"add","itemName":"Task comments fixture","customerName":"Customer","quantity":1,"unitPriceMinor":500,"note":""}';
begin
  insert into auth.users(id) values(v_owner),(v_writer),(v_reader),(v_other_day);
  insert into public.teams(id,name,created_by) values(v_team,'Task comment verification',v_owner);
  insert into public.team_members(team_id,user_id,role,display_name,membership_kind) values
    (v_team,v_owner,'owner','Owner','member'),(v_team,v_writer,'member','Comment author','event_guest'),
    (v_team,v_reader,'member','Mentioned runner','event_guest'),(v_team,v_other_day,'member','Other day','event_guest');
  insert into public.events(id,team_id,name,membership_mode) values(v_event,v_team,'Two-day booth comments','selected');
  insert into public.event_members(team_id,event_id,user_id,role) values(v_team,v_event,v_owner,'owner');
  insert into public.venues(id,team_id,name) values(v_venue,v_team,'Venue');
  insert into public.halls(id,team_id,venue_id,name) values(v_hall,v_team,v_venue,'East Hall');
  insert into public.event_days(team_id,event_id,day) values(v_team,v_event,v_day1),(v_team,v_event,v_day2);
  insert into public.map_templates(id,team_id,hall_id,name) values(v_template,v_team,v_hall,'Booth comments');
  insert into public.template_versions(id,team_id,template_id,version,status,cells,units,rules,content_hash,published_at)
    values(v_version,v_team,v_template,1,'published',v_cells,jsonb_build_array(
      jsonb_build_object('id','one:single','cellId','one','prefix','A','number',1,'suffix','','code','A-01','hitArea',v_cells->0->'geometry'),
      jsonb_build_object('id','two:single','cellId','two','prefix','A','number',2,'suffix','','code','A-02','hitArea',v_cells->1->'geometry')
    ),v_rules,repeat('a',64),now());
  insert into public.event_maps(id,team_id,event_id,hall_id,template_version_id,name,event_day) values
    (v_map1,v_team,v_event,v_hall,v_version,'Day one',v_day1),(v_map2,v_team,v_event,v_hall,v_version,'Day two',v_day2);
  insert into public.event_booths(id,team_id,event_id,event_map_id,cell_key,unit_suffix,normalized_booth_code,geometry) values
    (v_booth1,v_team,v_event,v_map1,'one','','A-01',v_cells->0->'geometry'),
    (v_next_booth,v_team,v_event,v_map1,'two','','A-02',v_cells->1->'geometry'),
    (v_booth2,v_team,v_event,v_map2,'one','','A-01',v_cells->0->'geometry');
  set local role authenticated;
  perform pg_temp.product_image_actor(v_owner);
  v_task1:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1))->>'taskId')::uuid;
  v_task2:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth2))->>'taskId')::uuid;
  v_sibling:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1,'customerName','Second customer'))->>'taskId')::uuid;
  v_next_task:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_next_booth))->>'taskId')::uuid;
  v_other_product:=(public.field_command(v_team,v_event,gen_random_uuid(),v_add||jsonb_build_object('boothId',v_booth1,'itemName','Different item'))->>'taskId')::uuid;
  reset role;
  insert into private.event_day_members(team_id,event_id,user_id,day) values
    (v_team,v_event,v_writer,v_day1),(v_team,v_event,v_reader,v_day1),
    (v_team,v_event,v_other_day,v_day2);


  update public.booth_tasks set field_product_images='["https://example.test/shared","https://example.test/first"]' where id=v_task1;
  update public.booth_tasks set field_product_images='["https://example.test/shared","https://example.test/second"]' where id=v_sibling;
  select jsonb_object_agg(id::text,version::text) into v_versions from public.booth_tasks where id in (v_task1,v_sibling,v_other_product);
  select jsonb_build_array(d.item_name,case when d.has_reference_price then d.reference_unit_price_minor when r.customer_demand_id is null then d.max_unit_price_minor end,coalesce(r.unit_label,'件'))
    into strict v_product from public.booth_tasks t join private.task_booth_effective_requests d on d.id=t.source_request_id
    join public.source_requests r on r.id=d.id where t.id=v_task1;
  set local role authenticated;
  perform pg_temp.product_image_actor(v_reader);
  v_new_image:=concat_ws('/',v_team,v_event,v_task1,v_reader||'-'||gen_random_uuid()||'.png');
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',v_new_image,v_reader::text);
  v_changes:=jsonb_build_object(v_task1,jsonb_build_array('https://example.test/first',v_new_image),v_sibling,'["https://example.test/second"]'::jsonb);
  begin perform public.save_field_product_images(v_team,v_event,v_reader,v_operation,v_booth1,v_day1,v_product,v_versions,v_changes||jsonb_build_object(v_other_product,'[]'::jsonb));
    raise exception 'Wrong product images accepted.'; exception when serialization_failure then null; end;
  begin perform public.save_field_product_images(v_team,v_event,v_reader,v_operation,v_booth1,v_day1,v_product,v_versions,v_changes||jsonb_build_object(v_next_task,'[]'::jsonb));
    raise exception 'Adjacent booth accepted.'; exception when invalid_parameter_value then null; end;
  begin perform public.save_field_product_images(v_team,v_event,v_reader,v_operation,v_booth1,v_day1,v_product,v_versions,
    v_changes||jsonb_build_object(v_sibling,'["https://example.test/first"]'::jsonb));
    raise exception 'Cross-source image reference accepted.'; exception when insufficient_privilege or foreign_key_violation then null; end;
  v_changed:=public.save_field_product_images(v_team,v_event,v_reader,v_operation,v_booth1,v_day1,v_product,v_versions,v_changes);
  if v_changed<>public.save_field_product_images(v_team,v_event,v_reader,v_operation,v_booth1,v_day1,v_product,v_versions,v_changes) then raise exception 'Edited image retry duplicated changes.'; end if;
  begin perform public.save_field_product_images(v_team,v_event,v_reader,gen_random_uuid(),v_booth1,v_day1,v_product,v_versions,v_changes);
    raise exception 'Stale edits accepted.'; exception when serialization_failure then null; end;
  perform pg_temp.product_image_actor(v_other_day);
  begin perform public.save_field_product_images(v_team,v_event,v_other_day,gen_random_uuid(),v_booth1,v_day1,v_product,v_versions,v_changes);
    raise exception 'Wrong day access allowed.'; exception when insufficient_privilege then null; end;
  reset role;
  if not exists(select 1 from public.booth_tasks t where t.id=v_task1 and t.field_product_images=v_changes->v_task1::text)
    or not exists(select 1 from public.booth_tasks t where t.id=v_sibling and t.field_product_images=v_changes->v_sibling::text)
    or exists(select 1 from private.field_task_locations l where l.task_id in (v_task1,v_sibling)
      and (l.event_day,l.booth_group_id) is distinct from (v_day1,v_booth1)) then
    raise exception 'Original per-task image references or booth location changed incorrectly.';
  end if;
end $$;
select 'Product image edits retain original rows, preserve booth and day, and roll back and replay together.' as verification;
rollback;
