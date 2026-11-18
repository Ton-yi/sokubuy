-- Verify customer-specific imported and managed order notes, attachment roles and day-scoped access.
begin;
set local lock_timeout='5s';
set local statement_timeout='60s';

create function pg_temp.order_note_actor(p_actor uuid) returns void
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
  v_entry uuid:=gen_random_uuid(); note_path text; product_path text; catalog_path text; edited_path text;
  document jsonb; preview jsonb; delivered jsonb; moved jsonb; command jsonb; edit_op uuid:=gen_random_uuid(); receipt jsonb;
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

  insert into private.event_day_members(team_id,event_id,user_id,day) values (v_team,v_event,v_reader,v_day1),(v_team,v_event,v_other_day,v_day2);
  set local role authenticated;
  perform pg_temp.order_note_actor(v_owner);
  document:=jsonb_build_object('format','stallrun.demand-import.v2','sourceSystem','order-note-test','currency','JPY',
    'customers','[{"customerRef":"A","displayName":"Alpha"},{"customerRef":"B","displayName":"Beta"}]'::jsonb,
    'booths','[{"boothRef":"stand","day":1,"venueName":"Venue","hallName":"East Hall","boothCode":"A-01","boothImage":[{"url":"https://example.test/catalog.png"}]}]'::jsonb,
    'boothCustomerNotes','[{"boothRef":"stand","customerRef":"A","note":"Alpha note","images":[{"url":"https://example.test/alpha.png"}]},
      {"boothRef":"stand","customerRef":"B","images":[{"url":"https://example.test/beta.png"}]}]'::jsonb,
    'requests','[{"externalRequestId":"one","customerRef":"A","boothRef":"stand","itemName":"Book","quantityRequested":1,"unitLabel":"本","maxUnitPriceMinor":null},
      {"externalRequestId":"two","customerRef":"B","boothRef":"stand","itemName":"Book","quantityRequested":1,"unitLabel":"本","maxUnitPriceMinor":null}]'::jsonb);
  preview:=public.preview_demand_import(v_team,v_event,document);
  if preview->>'canCommit'<>'true' then raise exception 'Note import did not match source booths: %',preview; end if;
  perform public.commit_demand_import(v_team,v_event,(preview->>'batchId')::uuid);
  select jsonb_object_agg(task->>'customerName',task) into delivered from public.list_demand_tasks(v_team,v_event) task;
  if delivered#>>'{Alpha,importedOrderNote,text}' is distinct from 'Alpha note'
    or delivered#>>'{Alpha,importedOrderNote,images,0,url}' is distinct from 'https://example.test/alpha.png'
    or delivered#>>'{Beta,importedOrderNote,images,0,url}' is distinct from 'https://example.test/beta.png'
    or (delivered#>'{Alpha,catalogImages}') @> '[{"url":"https://example.test/alpha.png"}]'::jsonb
    or delivered#>>'{Beta,importedOrderNote,text}' is distinct from '' then raise exception 'Imported note ownership or role changed.'; end if;
  if public.preview_demand_import(v_team,v_event,document)->>'canCommit'<>'true'
    or public.preview_demand_import(v_team,v_event,jsonb_set(document,'{boothCustomerNotes,0,images,0,url}','"https://example.test/conflict.png"'))->>'canCommit'<>'false' then
    raise exception 'Duplicate imports and conflicting note references must be distinguished.'; end if;
  note_path:=concat_ws('/',v_team,v_event,v_booth1,v_entry,v_owner||'-'||gen_random_uuid()||'.png');
  product_path:=concat_ws('/',v_team,v_event,v_booth1,v_entry,v_owner||'-'||gen_random_uuid()||'.png');
  catalog_path:=concat_ws('/',v_team,v_event,v_booth1,'note',v_owner||'-'||gen_random_uuid()||'.png');
  insert into storage.objects(bucket_id,name,owner_id) values
    ('stallrun-demand-images',note_path,v_owner::text),('stallrun-demand-images',product_path,v_owner::text),('stallrun-demand-images',catalog_path,v_owner::text);
  perform public.task_entry_add(v_team,v_event,gen_random_uuid(),jsonb_build_object('boothId',v_booth1,'customerName','Gamma','priority','normal',
    'boothNote',jsonb_build_object('text','Shared booth note','images',jsonb_build_array(catalog_path),'version',null),
    'items',jsonb_build_array(jsonb_build_object('taskId',v_entry,'name','Book','referenceUnitPriceMinor',null,'maxUnitPriceMinor',null,'quantity',1,
    'images',jsonb_build_array(product_path),'orderNote',jsonb_build_object('text','Gamma note','images',jsonb_build_array(note_path))))));
  select task into strict delivered from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_entry::text;
  if delivered->>'note' is distinct from 'Gamma note' or delivered#>>'{orderNoteImages,0,path}' is distinct from note_path
    or delivered#>>'{productImages,0,path}' is distinct from product_path or (delivered->'catalogImages') @> jsonb_build_array(jsonb_build_object('path',note_path))
    or delivered#>>'{boothTaskNote,text}' is distinct from 'Shared booth note' then raise exception 'Desktop order note mistaken for a different image role.'; end if;
  edited_path:=concat_ws('/',v_team,v_event,v_entry,v_owner||'-'||gen_random_uuid()||'.png');
  insert into storage.objects(bucket_id,name,owner_id) values('stallrun-demand-images',edited_path,v_owner::text);
  command:=jsonb_build_object('boothId',v_booth1,'expectedEventRevision',(select last_revision::text from public.events where id=v_event),
    'items',jsonb_build_array(jsonb_build_object('taskId',v_entry,'version',delivered->>'taskVersion','note','Updated note','noteImages',jsonb_build_array(edited_path))));
  receipt:=public.task_booth_edit_with_order_images(v_team,v_event,edit_op,command);
  if receipt is distinct from public.task_booth_edit_with_order_images(v_team,v_event,edit_op,command) then raise exception 'Order-note retry failed.'; end if;
  perform pg_temp.order_note_actor(v_reader);
  select task into strict delivered from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_entry::text;
  if delivered->>'note' is distinct from 'Updated note' or delivered#>>'{orderNoteImages,0,path}' is distinct from edited_path
    or not exists(select 1 from storage.objects where name=edited_path)
    or exists(select 1 from storage.objects where name=note_path) then raise exception 'Current viewer cannot read exactly the current attachment.'; end if;
  perform pg_temp.order_note_actor(v_other_day);
  if exists(select 1 from storage.objects where name=edited_path) or exists(select 1 from public.list_demand_tasks(v_team,v_event) task where task->>'taskId'=v_entry::text)
    then raise exception 'Another day read order attachments.'; end if;
  reset role;
end $$;
select 'Customer note import, order entry, edits, distinct catalogs, exact replay and day-scoped image reads verified.' as verification;
rollback;
